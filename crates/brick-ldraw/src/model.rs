use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::authored::{identified_quarter_turn, identify_authored, Authored, Rational};
use crate::buffer_exchange::without_step_previews;
use crate::colors::{Colour, FINISHED_FILE_COLOURS, TRANSLUCENT_FILE_COLOURS};
use crate::flatten::{INHERIT_COLOR, MAX_TRIANGLES};
use crate::ldcad_path::{
    DonorIndex, FlexibleDonors, LdcadPath, PathContent, PathPiece, PathRebuild, PathReference,
    PathRefusal, MAX_FILE_PATH_PIECES,
};
pub const PATH_PART_META: &str = "0 !LDCAD CONTENT [type=path]";
use crate::ldraw::{self, ColourDefinition, Header, Line, LsynthMeta, PrintedDecimal, SynthMark};
use crate::lsynth::{self, LsynthGroups, LsynthWalk, SectionSynth, SynthInstance};
use crate::malformed::unplaceable;
use brick_math::affine::{Affine, Vec3, ROTATION_ENTRIES, TRANSLATION_ENTRIES};
use brick_math::identify::{decimal_sixteenths, sixteenths};

pub const MAX_SUBMODEL_DEPTH: usize = 32;
pub const MAX_PLACEMENTS: usize = 2_000_000;
const NO_FLEXIBLE_DONORS: FlexibleDonors = FlexibleDonors {
    donors: Vec::new(),
    fallback_primitives: Vec::new(),
    private_donor_prefixes: Vec::new(),
};
const EDGE_COLOR: u32 = 24;
const RESERVED_COLOR_CODES: [u32; 2] = [INHERIT_COLOR, EDGE_COLOR];
pub const MODEL_ROOT: i64 = -1;
const MODEL_ORG: &str = "model";
const UNOFFICIAL_PREFIX: &str = "unofficial_";
pub(crate) const PART_FILE_EXTENSION: &str = ".dat";
const MODEL_LINE: &str = "0 !LDRAW_ORG Model\n";
const SUBPART_DIRECTORY: &str = "s/";
const OMR_SET_SEPARATOR: &str = " - ";
const EXACT_PRINT_DECIMALS: u32 = 2;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BakeOptions<'a> {
    pub omr_authoring_identification: bool,
    pub authored_pose_parts: BTreeSet<String>,
    pub kept_authored: BTreeSet<AuthoredCoordinate>,
    pub carried: Vec<Carry>,
    pub recorded: Option<&'a RecordedIdentification>,
}

pub type RecordedKey = (AuthoredLineKind, usize, u8);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordedRow {
    pub printed: String,
    pub identified: Option<Rational>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UndrawnSections(BTreeSet<String>);

impl UndrawnSections {
    pub fn new<S: AsRef<str>>(sections: impl IntoIterator<Item = S>) -> Self {
        UndrawnSections(
            sections
                .into_iter()
                .map(|section| ldraw::normalize_reference(section.as_ref()))
                .collect(),
        )
    }

    pub fn draws(&self, inline: Option<&str>) -> bool {
        inline.is_none_or(|section| !self.0.contains(section))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecordedIdentification {
    model: String,
    rows: BTreeMap<RecordedKey, RecordedRow>,
    undrawn: UndrawnSections,
    carried: Vec<Carry>,
}

impl RecordedIdentification {
    pub fn published_without(mut self, undrawn: UndrawnSections) -> Self {
        self.undrawn = undrawn;
        self
    }

    fn carried_in_walk(&self, published_walk: &[usize]) -> Result<Vec<Carry>, ModelError> {
        let walk_index = |instance: usize| {
            published_walk
                .get(instance)
                .copied()
                .ok_or(ModelError::CarriedInstanceMissing {
                    instance,
                    instances: published_walk.len(),
                })
        };
        self.carried
            .iter()
            .map(|group| {
                Ok(Carry {
                    parts: group
                        .parts
                        .iter()
                        .map(|&part| walk_index(part))
                        .collect::<Result<_, _>>()?,
                    via: walk_index(group.via)?,
                    onto: walk_index(group.onto)?,
                })
            })
            .collect()
    }

    pub fn new(
        model: &str,
        rows: impl IntoIterator<Item = (RecordedKey, RecordedRow)>,
        carried: Vec<Carry>,
    ) -> Result<Self, String> {
        let mut kept = BTreeMap::new();
        for ((kind, line, axis), row) in rows {
            if axis > 2 {
                return Err(format!(
                    "{model}'s recorded identification names axis {axis} of {} {line}",
                    kind.name()
                ));
            }
            if kept.insert((kind, line, axis), row).is_some() {
                return Err(format!(
                    "{model}'s recorded identification names {} {line}'s {} twice",
                    kind.name(),
                    axis_name(axis)
                ));
            }
        }
        Ok(RecordedIdentification {
            model: model.to_string(),
            rows: kept,
            undrawn: UndrawnSections::default(),
            carried,
        })
    }
}

pub fn axis_name(axis: u8) -> &'static str {
    match axis {
        0 => "x",
        1 => "y",
        _ => "z",
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Carry {
    pub parts: Vec<usize>,
    pub via: usize,
    pub onto: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct AuthoredCoordinate {
    pub kind: AuthoredLineKind,
    pub line: usize,
    pub axis: u8,
}

pub fn pose_part_key(reference: &str) -> String {
    let lower = reference.to_ascii_lowercase().replace('\\', "/");
    let in_parts = lower.strip_prefix("parts/").unwrap_or(&lower);
    in_parts
        .strip_suffix(PART_FILE_EXTENSION)
        .unwrap_or(in_parts)
        .to_owned()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AuthoredLineKind {
    Instance,
    Placement,
}

impl AuthoredLineKind {
    pub fn name(self) -> &'static str {
        match self {
            AuthoredLineKind::Instance => "instance",
            AuthoredLineKind::Placement => "placement",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AuthoredPrinted {
    Decimal(PrintedDecimal),
    Float(f64),
}

impl AuthoredPrinted {
    pub fn exact(&self) -> bool {
        match *self {
            AuthoredPrinted::Decimal(decimal) => {
                decimal.scale < EXACT_PRINT_DECIMALS
                    || decimal_sixteenths(decimal.units, decimal.scale)
                        .is_ok_and(|steps| steps.is_some())
            }
            AuthoredPrinted::Float(value) => sixteenths(value).is_some(),
        }
    }
}

impl std::fmt::Display for AuthoredPrinted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match *self {
            AuthoredPrinted::Float(value) => write!(f, "{value:?}"),
            AuthoredPrinted::Decimal(PrintedDecimal { units, scale }) => {
                let digits = units.unsigned_abs().to_string();
                let scale = scale as usize;
                let sign = if units < 0 { "-" } else { "" };
                if scale == 0 {
                    return write!(f, "{sign}{digits}");
                }
                let padded = format!("{digits:0>width$}", width = scale + 1);
                let (whole, fraction) = padded.split_at(padded.len() - scale);
                write!(f, "{sign}{whole}.{fraction}")
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AuthoredRow {
    pub kind: AuthoredLineKind,
    pub line: usize,
    pub axis: u8,
    pub printed: AuthoredPrinted,
    pub outcome: Authored,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AuthoredIdentification {
    pub rows: Vec<AuthoredRow>,
    pub excluded_rotated: Vec<(AuthoredLineKind, usize)>,
    pub excluded_kept_pose: Vec<(AuthoredLineKind, usize)>,
    pub levelled: Vec<AuthoredCoordinate>,
    pub carried: Vec<Carry>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuthoredColumns {
    pub line: Vec<usize>,
    pub line_kind: Vec<&'static str>,
    pub axis: Vec<u8>,
    pub printed: Vec<String>,
    pub grid: Vec<&'static str>,
    pub identified: Vec<Option<RationalText>>,
    pub residual: Vec<Option<RationalText>>,
    pub excluded_line: Vec<usize>,
    pub excluded_line_kind: Vec<&'static str>,
    pub excluded_kept_pose_line: Vec<usize>,
    pub excluded_kept_pose_line_kind: Vec<&'static str>,
    pub carried_part: Vec<usize>,
    pub carried_via: Vec<usize>,
    pub carried_onto: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RationalText {
    pub numerator: String,
    pub denominator: String,
}

impl From<Rational> for RationalText {
    fn from(value: Rational) -> Self {
        RationalText {
            numerator: value.numerator.to_string(),
            denominator: value.denominator.to_string(),
        }
    }
}

const UNIDENTIFIED_GRID: &str = "unidentified";

impl AuthoredIdentification {
    pub fn moved(&self) -> impl Iterator<Item = AuthoredCoordinate> + '_ {
        self.moved_rows().map(|(coordinate, _)| coordinate)
    }

    pub fn moved_rows(&self) -> impl Iterator<Item = (AuthoredCoordinate, &AuthoredRow)> + '_ {
        self.rows.iter().filter_map(|row| match row.outcome {
            Authored::Identified { residual, .. } if residual.numerator != 0 => Some((
                AuthoredCoordinate {
                    kind: row.kind,
                    line: row.line,
                    axis: row.axis,
                },
                row,
            )),
            _ => None,
        })
    }

    pub fn columns(&self, drawn_instance: impl Fn(usize) -> Option<usize>) -> AuthoredColumns {
        let line_of = |kind: AuthoredLineKind, line: usize| match kind {
            AuthoredLineKind::Instance => drawn_instance(line),
            AuthoredLineKind::Placement => Some(line),
        };
        let mut columns = AuthoredColumns::default();
        for row in &self.rows {
            let Some(line) = line_of(row.kind, row.line) else {
                continue;
            };
            columns.line.push(line);
            columns.line_kind.push(row.kind.name());
            columns.axis.push(row.axis);
            columns.printed.push(row.printed.to_string());
            match row.outcome {
                Authored::Identified {
                    grid,
                    value,
                    residual,
                } => {
                    columns.grid.push(grid.name());
                    columns.identified.push(Some(value.into()));
                    columns.residual.push(Some(residual.into()));
                }
                Authored::SixteenthStep(_) | Authored::Unidentified => {
                    columns.grid.push(UNIDENTIFIED_GRID);
                    columns.identified.push(None);
                    columns.residual.push(None);
                }
            }
        }
        for &(kind, line) in &self.excluded_rotated {
            if let Some(line) = line_of(kind, line) {
                columns.excluded_line.push(line);
                columns.excluded_line_kind.push(kind.name());
            }
        }
        for &(kind, line) in &self.excluded_kept_pose {
            if let Some(line) = line_of(kind, line) {
                columns.excluded_kept_pose_line.push(line);
                columns.excluded_kept_pose_line_kind.push(kind.name());
            }
        }
        for carry in &self.carried {
            let (Some(via), Some(onto)) = (drawn_instance(carry.via), drawn_instance(carry.onto))
            else {
                continue;
            };
            for part in carry.parts.iter().filter_map(|&part| drawn_instance(part)) {
                columns.carried_part.push(part);
                columns.carried_via.push(via);
                columns.carried_onto.push(onto);
            }
        }
        columns
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelInstance {
    pub part: String,
    pub inline: Option<String>,
    pub color: u32,
    pub matrix: Affine,
    pub submodel: Option<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SubmodelInstance {
    pub parent: Option<usize>,
    pub matrix: Affine,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BakedModel {
    pub sections: Vec<Header>,
    pub instances: Vec<ModelInstance>,
    pub submodels: Vec<SubmodelInstance>,
    pub inline_parts: Vec<InlinePart>,
    pub loose_geometry: Vec<LooseGeometry>,
    pub damaged_lines: Vec<usize>,
    pub loose_faces: Vec<LooseFace>,
    pub file_colours: Vec<FileColour>,
    pub authored_identification: Option<AuthoredIdentification>,
    pub lsynth: LsynthGroups,
    pub framed_by_origin: bool,
    pub origin_frame: Option<[f64; 3]>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FileColour {
    pub section: String,
    pub colour: Colour,
    pub drawn_as: u32,
    pub instances: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LooseFace {
    pub color: u32,
    pub points: Vec<Vec3>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LooseGeometry {
    pub section: String,
    pub triangles: usize,
    pub quads: usize,
    pub occurrences: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InlinePart {
    pub inline: String,
    pub official: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ModelError {
    Empty,
    NotLdraw {
        count: usize,
    },
    DamagedLines {
        count: usize,
    },
    NoParts,
    SubmodelLoop {
        files: Vec<String>,
    },
    SubmodelTooDeep {
        file: String,
    },
    TooManyPlacements,
    TooManyLooseTriangles,
    StaleIdentification {
        model: String,
        kind: AuthoredLineKind,
        line: usize,
        axis: u8,
        recorded: String,
        found: String,
    },
    CarriedInstanceMissing {
        instance: usize,
        instances: usize,
    },
    UnreachedIdentification {
        model: String,
        kind: AuthoredLineKind,
        line: usize,
        axis: u8,
    },
    TranslucentFileColoursExhausted,
    FinishedFileColoursExhausted,
}

pub fn submodel_index(instance: Option<usize>) -> i64 {
    instance.map_or(MODEL_ROOT, |i| i as i64)
}

impl BakedModel {
    pub fn submodel_parents(&self) -> Vec<i64> {
        self.submodels
            .iter()
            .map(|s| submodel_index(s.parent))
            .collect()
    }

    pub fn submodel_matrices(&self) -> Vec<f64> {
        self.submodels.iter().flat_map(|s| s.matrix.m).collect()
    }

    pub fn submodel_names(&self) -> Vec<String> {
        self.submodels.iter().map(|s| s.name.clone()).collect()
    }
}

impl std::fmt::Display for ModelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ModelError::Empty => write!(f, "model has no content"),
            ModelError::NotLdraw { count } => write!(f, "{count} lines of the file aren't LDraw"),
            ModelError::DamagedLines { count } => {
                write!(f, "{count} part or geometry lines are damaged LDraw lines")
            }
            ModelError::NoParts => write!(f, "the file has no part or geometry lines"),
            ModelError::SubmodelLoop { files } => write!(
                f,
                "submodels refer to each other in a loop: {}",
                files.join(" → ")
            ),
            ModelError::SubmodelTooDeep { file } => write!(
                f,
                "submodels nest more than {MAX_SUBMODEL_DEPTH} deep at {file}"
            ),
            ModelError::TooManyPlacements => write!(
                f,
                "the file places more than {MAX_PLACEMENTS} parts and submodels once its submodels are expanded"
            ),
            ModelError::TooManyLooseTriangles => write!(
                f,
                "the file draws more than {MAX_TRIANGLES} loose triangles once its submodels are expanded"
            ),
            ModelError::CarriedInstanceMissing {
                instance,
                instances,
            } => write!(
                f,
                "a carry names instance {instance}, but the model has {instances} instances"
            ),
            ModelError::StaleIdentification {
                model,
                kind,
                line,
                axis,
                recorded,
                found,
            } => write!(
                f,
                "{model}'s recorded identification of {} {line}'s {} was made from {recorded}, but the file has {found} there",
                kind.name(),
                axis_name(*axis)
            ),
            ModelError::UnreachedIdentification {
                model,
                kind,
                line,
                axis,
            } => write!(
                f,
                "{model}'s recorded identification names {} {line}'s {}, which the file doesn't reach",
                kind.name(),
                axis_name(*axis)
            ),
            ModelError::TranslucentFileColoursExhausted => write!(
                f,
                "the file's translucent colours and the colour codes its lines use fill every code a translucent file colour can be drawn under"
            ),
            ModelError::FinishedFileColoursExhausted => write!(
                f,
                "the file's opaque colours with a finish, glow or material and the colour codes its lines use fill every code such a file colour can be drawn under"
            ),
        }
    }
}

struct Section {
    name: String,
    header: Header,
    lines: Vec<Line>,
    foreign: usize,
    damaged: Vec<usize>,
    source_lines: Vec<usize>,
    first_line: usize,
    colours: Vec<ColourDefinition>,
    synth: Vec<SynthMark>,
    lsynth: LsynthMeta,
    frames_by_origin: bool,
    named_as_part: bool,
    ldcad_path: Option<Result<LdcadPath, PathRefusal>>,
    generated_master: bool,
    path: Option<PathRebuild>,
    category_lines: Vec<String>,
    flexible: bool,
    path_paint: Option<Paint>,
    path_notice: Option<String>,
}

impl Section {
    fn draws(&self) -> bool {
        if self
            .path
            .as_ref()
            .is_some_and(|path| !path.pieces.is_empty())
        {
            return true;
        }
        self.lines.iter().any(|line| {
            matches!(
                line,
                Line::Subfile { .. }
                    | Line::Edge { .. }
                    | Line::Triangle { .. }
                    | Line::Quad { .. }
            )
        })
    }

    fn has_geometry(&self) -> bool {
        self.lines
            .iter()
            .any(|line| matches!(line, Line::Triangle { .. } | Line::Quad { .. }))
    }

    fn draws_anything(&self) -> bool {
        self.lines.iter().any(|line| {
            matches!(
                line,
                Line::Subfile { .. }
                    | Line::Edge { .. }
                    | Line::Triangle { .. }
                    | Line::Quad { .. }
            )
        })
    }

    fn is_part(&self) -> bool {
        if self.flexible {
            return true;
        }
        match declares_model(&self.header) {
            Some(model) => !model,
            None => self.named_as_part || self.has_geometry(),
        }
    }

    fn loose_geometry(&self) -> (usize, usize) {
        self.lines
            .iter()
            .fold((0, 0), |(triangles, quads), line| match line {
                Line::Triangle { .. } => (triangles + 1, quads),
                Line::Quad { .. } => (triangles, quads + 1),
                _ => (triangles, quads),
            })
    }
}

pub(crate) fn declares_model(header: &Header) -> Option<bool> {
    header
        .ldraw_org
        .as_deref()
        .filter(|declared| !declared.trim().is_empty())
        .map(|declared| {
            declared.split_whitespace().any(|word| {
                word.to_ascii_lowercase()
                    .trim_start_matches(UNOFFICIAL_PREFIX)
                    == MODEL_ORG
            })
        })
}

fn main_section(sections: &[Section]) -> usize {
    match sections {
        [preamble, _, ..] if preamble.name.is_empty() && !preamble.draws_anything() => 1,
        _ => 0,
    }
}

fn names_its_model_as_a_part(sections: &[Section]) -> bool {
    sections.get(main_section(sections)).is_some_and(|main| {
        main.name.ends_with(PART_FILE_EXTENSION)
            && declares_model(&main.header) != Some(false)
            && !main.has_geometry()
    })
}

fn declares_kind(line: &str) -> bool {
    let mut tokens = line.split_whitespace();
    tokens.next() == Some("0") && tokens.next() == Some("!LDRAW_ORG")
}

pub fn declared_as_model<'a>(source: &'a str, unnamed: &str) -> Cow<'a, str> {
    let (_, mut sections) = parsed_sections(source);
    let main = main_section(&sections);
    let inferred = inferred_in(&sections);
    let Some(section) = sections.get_mut(main) else {
        return Cow::Borrowed(source);
    };
    if section.name.is_empty() {
        section.name = ldraw::normalize_file_name(unnamed);
    }
    section.named_as_part = section.name.ends_with(PART_FILE_EXTENSION);
    let lines: Vec<&str> = source.split_inclusive('\n').collect();
    let mut out = String::with_capacity(source.len());
    let mut changed = false;
    let mut cursor = 0;
    for (index, section) in sections.iter().enumerate() {
        let declare = if index == main {
            section.is_part()
        } else {
            inferred.contains(&section.name)
        };
        if !declare {
            continue;
        }
        let start = section.first_line;
        let end = sections
            .get(index + 1)
            .map_or(lines.len(), |next| next.first_line - 1);
        for line in &lines[cursor..start] {
            out.push_str(line);
        }
        out.push_str(MODEL_LINE);
        for line in lines[start..end].iter().filter(|line| !declares_kind(line)) {
            out.push_str(line);
        }
        cursor = end;
        changed = true;
    }
    if !changed {
        return Cow::Borrowed(source);
    }
    for line in &lines[cursor..] {
        out.push_str(line);
    }
    Cow::Owned(out)
}

fn is_omr_set_number(prefix: &str) -> bool {
    let mut halves = prefix.splitn(2, '-');
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    halves.next().is_some_and(digits) && halves.next().is_none_or(digits)
}

pub fn official_reference(inline_name: &str) -> String {
    let (directory, name) = match inline_name.strip_prefix(SUBPART_DIRECTORY) {
        Some(rest) => (SUBPART_DIRECTORY, rest),
        None => ("", inline_name),
    };
    match name.split_once(OMR_SET_SEPARATOR) {
        Some((prefix, part)) if is_omr_set_number(prefix) => format!("{directory}{part}"),
        _ => inline_name.to_string(),
    }
}

const FRAME_META: [&str; 3] = ["!BRR", "FRAME", "ORIGIN"];

fn frames_by_origin(body: &str) -> bool {
    body.lines().any(|line| {
        let mut tokens = line.split_whitespace();
        tokens.next() == Some("0")
            && FRAME_META.iter().all(|word| {
                tokens
                    .next()
                    .is_some_and(|token| token.eq_ignore_ascii_case(word))
            })
            && tokens.next().is_none()
    })
}

fn file_meta_name(line: &str) -> Option<String> {
    let mut tokens = line.split_whitespace();
    if tokens.next() != Some("0") || !tokens.next()?.eq_ignore_ascii_case("FILE") {
        return None;
    }
    let name = tokens.collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then(|| ldraw::normalize_file_name(&name))
}

fn ends_file(line: &str) -> bool {
    let mut tokens = line.split_whitespace();
    tokens.next() == Some("0")
        && tokens
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("NOFILE"))
}

pub(crate) struct SplitSections {
    pub(crate) names: Vec<String>,
    pub(crate) bodies: Vec<String>,
    first_lines: Vec<usize>,
}

pub(crate) fn split_sections(source: &str) -> SplitSections {
    let mut names = Vec::new();
    let mut bodies: Vec<String> = Vec::new();
    let mut first_lines = Vec::new();
    let mut in_file = true;
    for (index, line) in source.lines().enumerate() {
        if let Some(name) = file_meta_name(line) {
            names.push(name);
            bodies.push(String::new());
            first_lines.push(index + 1);
            in_file = true;
            continue;
        }
        if bodies.is_empty() {
            names.push(String::new());
            bodies.push(String::new());
            first_lines.push(index);
        }
        if let Some(body) = bodies.last_mut() {
            if in_file {
                body.push_str(line);
            }
            body.push('\n');
        }
        in_file &= !ends_file(line);
    }
    SplitSections {
        names,
        bodies: bodies.into_iter().map(without_step_previews).collect(),
        first_lines,
    }
}

pub fn mpd_sections(source: &str) -> HashMap<String, String> {
    let SplitSections { names, bodies, .. } = split_sections(source);
    names.into_iter().zip(bodies).collect()
}

fn parsed_sections(source: &str) -> (Vec<String>, Vec<Section>) {
    let SplitSections {
        names,
        bodies,
        first_lines,
    } = split_sections(source);
    let mut sections: Vec<Section> = names
        .iter()
        .zip(&bodies)
        .zip(first_lines)
        .map(|((name, body), first_line)| {
            let file = ldraw::parse_model(body);
            let ldcad_path = LdcadPath::read(body, |raw| {
                file.source_lines.partition_point(|&line| line < raw)
            });
            Section {
                name: name.clone(),
                header: file.header,
                lines: file.lines,
                foreign: file.foreign,
                damaged: file.unparsed,
                source_lines: file.source_lines,
                first_line,
                colours: ldraw::colour_definitions(body),
                synth: file.synth,
                lsynth: file.lsynth,
                frames_by_origin: frames_by_origin(body),
                named_as_part: name.ends_with(PART_FILE_EXTENSION),
                ldcad_path,
                generated_master: crate::ldcad_path::generated_master(body),
                path: None,
                category_lines: body
                    .lines()
                    .map(str::trim)
                    .filter(|line| {
                        line.starts_with("0 !CATEGORY ")
                            || line.starts_with("0 !KEYWORDS ")
                            || line.starts_with("0 !COLOUR ")
                    })
                    .map(str::to_owned)
                    .collect(),
                flexible: false,
                path_paint: None,
                path_notice: None,
            }
        })
        .collect();
    if names_its_model_as_a_part(&sections) {
        for section in &mut sections {
            section.named_as_part = false;
        }
    }
    (names, sections)
}

pub(crate) fn part_names(source: &str) -> BTreeSet<String> {
    let (_, sections) = parsed_sections(source);
    sections
        .into_iter()
        .filter(|section| section.is_part() || section.ldcad_path.is_some())
        .map(|section| section.name)
        .collect()
}

pub(crate) fn inferred_models(source: &str) -> BTreeSet<String> {
    let (_, sections) = parsed_sections(source);
    inferred_in(&sections)
}

fn inferred_in(sections: &[Section]) -> BTreeSet<String> {
    if !names_its_model_as_a_part(sections) {
        return BTreeSet::new();
    }
    let mut inferred = BTreeSet::new();
    for section in sections {
        if section.name.ends_with(PART_FILE_EXTENSION)
            && declares_model(&section.header).is_none()
            && !section.has_geometry()
        {
            inferred.insert(section.name.clone());
        } else {
            inferred.remove(&section.name);
        }
    }
    inferred
}

fn number_text(value: f64) -> String {
    let text = format!("{value:.6}");
    let trimmed = text.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

fn color_text(color: u32) -> String {
    if color > 0x00ff_ffff {
        format!("0x{color:X}")
    } else {
        color.to_string()
    }
}

fn line_text(line: &Line) -> String {
    let points = |points: &[brick_math::affine::Vec3]| {
        points
            .iter()
            .flat_map(|p| p.iter().map(|&v| number_text(v)))
            .collect::<Vec<_>>()
            .join(" ")
    };
    match line {
        Line::Certify(crate::ldraw::Winding::Ccw) => "0 BFC CERTIFY CCW".to_string(),
        Line::Certify(crate::ldraw::Winding::Cw) => "0 BFC CERTIFY CW".to_string(),
        Line::NoCertify => "0 BFC NOCERTIFY".to_string(),
        Line::SetWinding(crate::ldraw::Winding::Ccw) => "0 BFC CCW".to_string(),
        Line::SetWinding(crate::ldraw::Winding::Cw) => "0 BFC CW".to_string(),
        Line::SetClipping { clips, winding } => {
            let clip = if *clips { "0 BFC CLIP" } else { "0 BFC NOCLIP" };
            match winding {
                Some(crate::ldraw::Winding::Ccw) => format!("{clip} CCW"),
                Some(crate::ldraw::Winding::Cw) => format!("{clip} CW"),
                None => clip.to_string(),
            }
        }
        Line::InvertNext => "0 BFC INVERTNEXT".to_string(),
        Line::Subfile {
            color,
            matrix,
            reference,
            ..
        } => {
            let m = matrix.m;
            let values = [
                m[3], m[7], m[11], m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10],
            ];
            format!(
                "1 {} {} {}",
                color_text(*color),
                values.map(number_text).join(" "),
                reference.replace('/', "\\")
            )
        }
        Line::Edge { points: p } => format!("2 24 {}", points(p)),
        Line::Triangle { color, points: p } => format!("3 {} {}", color_text(*color), points(p)),
        Line::Quad { color, points: p } => format!("4 {} {}", color_text(*color), points(p)),
    }
}

fn piece_lines(piece: &PathPiece) -> Vec<Line> {
    let mut lines = Vec::new();
    if piece.inverted {
        lines.push(Line::InvertNext);
    }
    lines.push(Line::Subfile {
        color: piece.color,
        matrix: piece.matrix,
        printed_translation: [None; 3],
        reference: ldraw::normalize_reference(&piece.reference),
    });
    lines
}

#[derive(Clone, Copy)]
struct Extent {
    bounds: Option<(f64, f64)>,
    height: usize,
}

#[derive(Default)]
struct ExtentCache {
    whole: Vec<Option<Extent>>,
    limited: HashMap<(usize, usize), Extent>,
}

fn section_extent(
    sections: &[Section],
    index: &HashMap<String, usize>,
    donors: &DonorIndex,
    at: usize,
    depth: usize,
    cache: &mut ExtentCache,
) -> Extent {
    if let Some(known) = cache.whole[at] {
        if depth + known.height <= MAX_SUBMODEL_DEPTH {
            return known;
        }
    }
    if let Some(&known) = cache.limited.get(&(at, depth)) {
        return known;
    }
    let section = &sections[at];
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    let mut height = 0;
    let mut take = |y: f64| {
        low = low.min(y);
        high = high.max(y);
    };
    for line in &section.lines {
        match line {
            Line::Triangle { points, .. } => points.iter().for_each(|p| take(p[1])),
            Line::Quad { points, .. } => points.iter().for_each(|p| take(p[1])),
            Line::Subfile {
                matrix, reference, ..
            } => {
                let child = match index.get(&ldraw::normalize_reference(reference)) {
                    Some(&child) if depth < MAX_SUBMODEL_DEPTH => {
                        let extent =
                            section_extent(sections, index, donors, child, depth + 1, cache);
                        height = height.max(extent.height + 1);
                        extent.bounds
                    }
                    Some(_) => {
                        height = MAX_SUBMODEL_DEPTH + 1;
                        donors.extent(reference)
                    }
                    None => donors.extent(reference),
                };
                let Some((from, to)) = child else {
                    continue;
                };
                for y in [from, to] {
                    take(matrix.apply([0.0, y, 0.0])[1]);
                }
            }
            _ => {}
        }
    }
    let extent = Extent {
        bounds: (unplaceable(&[low, high]).is_none() && high > low).then_some((low, high)),
        height,
    };
    if depth + height <= MAX_SUBMODEL_DEPTH {
        cache.whole[at] = Some(extent);
    } else {
        cache.limited.insert((at, depth), extent);
    }
    extent
}

fn path_part_text(section: &Section) -> String {
    let mut out = String::new();
    out.push_str(&format!("0 {}\n", section.header.title));
    out.push_str(&format!("0 Name: {}\n", section.name));
    if !section.header.author.is_empty() {
        out.push_str(&format!("0 Author: {}\n", section.header.author));
    }
    out.push_str("0 !LDRAW_ORG Unofficial_Part\n");
    if let Some(license) = &section.header.license {
        out.push_str(&format!("0 !LICENSE {license}\n"));
    }
    for line in &section.category_lines {
        out.push_str(line);
        out.push('\n');
    }
    out.push_str(PATH_PART_META);
    out.push('\n');
    out.push_str("0 BFC CERTIFY CCW\n");
    let direct: HashMap<u32, u32> = section
        .colours
        .iter()
        .map(|definition| &definition.colour)
        .map(|colour| {
            let drawn_as = if colour.draws_as_direct_colour() {
                colour.direct_code()
            } else {
                colour.code
            };
            (colour.code, drawn_as)
        })
        .collect();
    for line in &section.lines {
        let mut line = line.clone();
        match &mut line {
            Line::Subfile { color, .. }
            | Line::Triangle { color, .. }
            | Line::Quad { color, .. } => {
                *color = direct.get(color).copied().unwrap_or(*color);
            }
            Line::Certify(_)
            | Line::NoCertify
            | Line::SetWinding(_)
            | Line::SetClipping { .. }
            | Line::InvertNext
            | Line::Edge { .. } => {}
        }
        out.push_str(&line_text(&line));
        out.push('\n');
    }
    out
}

fn rebuild_paths(names: &[String], sections: &mut [Section], donors: &FlexibleDonors) {
    if sections.iter().all(|section| section.ldcad_path.is_none()) {
        return;
    }
    let donors = &DonorIndex::new(donors);
    let index: HashMap<String, usize> = names
        .iter()
        .enumerate()
        .map(|(i, name)| (name.clone(), i))
        .collect();
    let generated: Vec<bool> = sections
        .iter()
        .map(|section| {
            section.generated_master
                && (section.has_geometry()
                    || section.lines.iter().any(|line| match line {
                        Line::Subfile { reference, .. } => donors.is_fallback_primitive(reference),
                        _ => false,
                    }))
        })
        .collect();
    let mut cache = ExtentCache {
        whole: vec![None; sections.len()],
        limited: HashMap::new(),
    };
    let extents: Vec<Option<(f64, f64)>> = (0..sections.len())
        .map(|at| section_extent(sections, &index, donors, at, 0, &mut cache).bounds)
        .collect();
    let embedded = |reference: &str| {
        let &at = index.get(&ldraw::normalize_reference(reference))?;
        extents[at].or_else(|| donors.extent(reference))
    };
    let fallback_section = |reference: &str| {
        index
            .get(&ldraw::normalize_reference(reference))
            .is_some_and(|&at| generated[at])
    };
    let mesh_section = |reference: &str| {
        index
            .get(&ldraw::normalize_reference(reference))
            .is_some_and(|&at| generated[at] && sections[at].has_geometry())
    };
    let mut pieces_left = MAX_FILE_PATH_PIECES;
    let mut rebuilds = Vec::new();
    for (at, section) in sections.iter().enumerate() {
        let path = match &section.ldcad_path {
            Some(Ok(path)) => path,
            Some(Err(refusal)) => {
                rebuilds.push((at, Err(refusal.clone())));
                continue;
            }
            None => continue,
        };
        let from = path.generated_at.unwrap_or(0);
        let loose = section.lines[from..]
            .iter()
            .any(|line| matches!(line, Line::Triangle { .. } | Line::Quad { .. }));
        let references = section
            .lines
            .iter()
            .enumerate()
            .skip(from)
            .filter_map(|(index, line)| match line {
                Line::Subfile {
                    color,
                    reference,
                    matrix,
                    ..
                } => Some(PathReference {
                    index,
                    reference: reference.as_str(),
                    color: *color,
                    matrix: *matrix,
                }),
                _ => None,
            })
            .collect();
        let content = PathContent { loose, references };
        let rebuilt = path.rebuild(
            &content,
            donors,
            &embedded,
            &fallback_section,
            &mesh_section,
            pieces_left,
        );
        if let Some(rebuilt) = rebuilt.transpose() {
            let taken = rebuilt.as_ref().map_or(0, |path| path.pieces.len());
            pieces_left = pieces_left.saturating_sub(taken);
            rebuilds.push((at, rebuilt));
        }
    }
    for (at, rebuilt) in rebuilds {
        let section = &mut sections[at];
        let rebuild = match rebuilt {
            Ok(rebuild) => rebuild,
            Err(refusal) => {
                section.path_notice = match section.draws_anything() {
                    false => Some(format!("left out: {refusal}")),
                    true if refusal.told_beside_saved_shapes() => {
                        Some(format!("drawn as saved in the file: {refusal}"))
                    }
                    true => None,
                };
                continue;
            }
        };
        let source_lines = std::mem::take(&mut section.source_lines);
        let mut kept = Vec::with_capacity(section.lines.len() + rebuild.pieces.len());
        let mut kept_sources = Vec::with_capacity(kept.capacity());
        for (i, line) in std::mem::take(&mut section.lines).into_iter().enumerate() {
            if rebuild.dropped_lines.binary_search(&i).is_ok() {
                continue;
            }
            kept.push(line);
            kept_sources.push(source_lines.get(i).copied().unwrap_or(i));
        }
        let last = kept_sources.last().copied().unwrap_or(0);
        for piece in &rebuild.pieces {
            for line in piece_lines(piece) {
                kept.push(line);
                kept_sources.push(last);
            }
        }
        section.lines = kept;
        section.source_lines = kept_sources;
        section.flexible = true;
        section.path_paint = path_paint(at, section, &rebuild);
        section.path = Some(rebuild);
    }
    let children: Vec<usize> = sections
        .iter()
        .filter(|section| section.path.is_some())
        .flat_map(|section| {
            section.lines.iter().filter_map(|line| match line {
                Line::Subfile { reference, .. } => {
                    index.get(&ldraw::normalize_reference(reference)).copied()
                }
                _ => None,
            })
        })
        .collect();
    for child in children {
        if sections[child].path.is_none() {
            sections[child].flexible = true;
        }
    }
}

pub fn path_sources(source: &str, donors: &FlexibleDonors) -> BTreeMap<String, String> {
    let (names, mut sections) = parsed_sections(source);
    rebuild_paths(&names, &mut sections, donors);
    sections
        .into_iter()
        .filter(|section| section.path.is_some())
        .map(|section| (section.name.clone(), path_part_text(&section)))
        .collect()
}

fn section_index(names: &[String]) -> HashMap<&str, usize> {
    names
        .iter()
        .enumerate()
        .map(|(i, name)| (name.as_str(), i))
        .collect()
}

pub fn bake_model(source: &str) -> Result<BakedModel, ModelError> {
    bake_model_with(source, BakeOptions::default())
}

pub fn bake_model_with(source: &str, options: BakeOptions) -> Result<BakedModel, ModelError> {
    ModelSource::read(source, None).bake(options)
}

pub struct ModelSource {
    names: Vec<String>,
    sections: Vec<Section>,
    blank: bool,
}

impl ModelSource {
    pub fn read(source: &str, flexible_donors: Option<&FlexibleDonors>) -> Self {
        let (names, mut sections) = parsed_sections(source);
        rebuild_paths(
            &names,
            &mut sections,
            flexible_donors.unwrap_or(&NO_FLEXIBLE_DONORS),
        );
        ModelSource {
            names,
            sections,
            blank: source.trim().is_empty(),
        }
    }

    pub fn bake(&self, options: BakeOptions) -> Result<BakedModel, ModelError> {
        let recorded = options.recorded;
        let authoring_carried = options.carried.clone();
        let (mut baked, published_walk) = bake_identified(self, options)?;
        let carried = match recorded {
            Some(recorded) => recorded.carried_in_walk(&published_walk)?,
            None => authoring_carried,
        };
        if !carried.is_empty() {
            let (unidentified, _) = bake_identified(self, BakeOptions::default())?;
            carry(&mut baked.instances, &unidentified.instances, &carried)?;
            if let Some(authored) = baked.authored_identification.as_mut() {
                authored.carried = carried;
            }
        }
        Ok(baked)
    }
}

fn carry(
    instances: &mut [ModelInstance],
    authored: &[ModelInstance],
    carried: &[Carry],
) -> Result<(), ModelError> {
    let translation =
        |instance: &ModelInstance| TRANSLATION_ENTRIES.map(|entry| instance.matrix.m[entry]);
    for group in carried {
        let missing = std::iter::once(group.via)
            .chain([group.onto])
            .chain(group.parts.iter().copied())
            .find(|&instance| instance >= instances.len());
        if let Some(instance) = missing {
            return Err(ModelError::CarriedInstanceMissing {
                instance,
                instances: instances.len(),
            });
        }
        let [via, onto] = [group.via, group.onto].map(|at| translation(&instances[at]));
        let [via_authored, onto_authored] =
            [group.via, group.onto].map(|at| translation(&authored[at]));
        let shift: [f64; 3] = std::array::from_fn(|axis| {
            onto[axis] + (via_authored[axis] - onto_authored[axis]) - via[axis]
        });
        for &part in &group.parts {
            for (&entry, delta) in TRANSLATION_ENTRIES.iter().zip(shift) {
                instances[part].matrix.m[entry] += delta;
            }
        }
    }
    Ok(())
}

fn damaged_lines(sections: &[Section], reached: &BTreeSet<usize>) -> Vec<usize> {
    reached
        .iter()
        .flat_map(|&index| {
            let section = &sections[index];
            section
                .damaged
                .iter()
                .map(|line| section.first_line + line + 1)
        })
        .collect()
}

fn bake_identified(
    source: &ModelSource,
    options: BakeOptions,
) -> Result<(BakedModel, Vec<usize>), ModelError> {
    let ModelSource {
        names,
        sections,
        blank,
    } = source;
    if names.is_empty() {
        return Err(ModelError::Empty);
    }
    let draws_nothing = |sections: &[Section]| {
        let damaged: usize = sections.iter().map(|section| section.damaged.len()).sum();
        let foreign: usize = sections.iter().map(|section| section.foreign).sum();
        if damaged > 0 {
            ModelError::DamagedLines { count: damaged }
        } else if foreign > 0 {
            ModelError::NotLdraw { count: foreign }
        } else if *blank {
            ModelError::Empty
        } else {
            ModelError::NoParts
        }
    };
    if !sections.iter().any(Section::draws) {
        return Err(draws_nothing(sections));
    }
    let index = section_index(names);
    let main = main_section(sections);
    let placed = Walk {
        sections,
        index: &index,
        names,
    }
    .placements(main, 0, &mut vec![None; sections.len()]);
    if placed.0 > MAX_PLACEMENTS {
        return Err(ModelError::TooManyPlacements);
    }
    if placed.1 > MAX_TRIANGLES {
        return Err(ModelError::TooManyLooseTriangles);
    }
    let mut out = WalkOutput {
        authored: options
            .omr_authoring_identification
            .then(AuthoredIdentification::default),
        authored_pose_parts: options
            .authored_pose_parts
            .iter()
            .map(|part| pose_part_key(part))
            .collect(),
        kept_authored: options.kept_authored,
        recorded: options.recorded,
        ..WalkOutput::default()
    };
    walk(
        &Walk {
            sections,
            index: &index,
            names,
        },
        main,
        &Affine::IDENTITY,
        Paint::INHERITED,
        None,
        &mut Vec::new(),
        &mut out,
    )?;
    let WalkOutput {
        mut instances,
        mut submodels,
        inline_parts,
        reached,
        loose,
        mut loose_faces,
        authored,
        colour_uses,
        session_paints,
        scope: _,
        applied,
        lsynth,
        published_walk,
        ..
    } = out;
    if instances.is_empty() && loose.is_empty() {
        return Err(draws_nothing(sections));
    }
    if let Some(recorded) = options.recorded {
        if let Some(&(kind, line, axis)) = recorded.rows.keys().find(|key| !applied.contains(key)) {
            return Err(ModelError::UnreachedIdentification {
                model: recorded.model.clone(),
                kind,
                line,
                axis,
            });
        }
    }
    let file_colours = drawn_file_colours(
        &Walk {
            sections,
            index: &index,
            names,
        },
        &colour_uses,
        &session_paints,
        &mut instances,
    )?;
    let lsynth = lsynth.finish(|name| {
        let section = &sections[*index.get(name)?];
        (section.is_part() && section.lsynth.keyword)
            .then(|| lsynth::label(section.lsynth.description.as_deref().unwrap_or(name)))
    });
    for instance in &mut instances {
        instance.matrix = y_up(&instance.matrix);
    }
    for face in &mut loose_faces {
        for point in &mut face.points {
            *point = Affine::LDRAW_TO_Y_UP.apply(*point).map(|v| v + 0.0);
        }
    }
    for submodel in &mut submodels {
        submodel.matrix = y_up(&submodel.matrix);
    }
    let mut baked = BakedModel {
        sections: sections
            .iter()
            .enumerate()
            .filter(|(index, section)| {
                reached.contains(index) && (*index == main || section.path.is_none())
            })
            .map(|(_, section)| section.header.with_shown_title(&section.name))
            .collect(),
        instances,
        submodels,
        inline_parts: inline_parts
            .into_iter()
            .map(|(inline, official)| InlinePart { inline, official })
            .collect(),
        damaged_lines: damaged_lines(sections, &reached),
        loose_geometry: loose
            .into_iter()
            .map(|(index, occurrences)| {
                let (triangles, quads) = sections[index].loose_geometry();
                LooseGeometry {
                    section: names[index].clone(),
                    triangles,
                    quads,
                    occurrences,
                }
            })
            .collect(),
        loose_faces,
        file_colours,
        authored_identification: authored,
        lsynth,
        framed_by_origin: sections.get(main).is_some_and(|main| main.frames_by_origin),
        origin_frame: None,
    };
    baked.origin_frame = origin_frame_of(&baked);
    Ok((baked, published_walk))
}

fn origin_frame_of(model: &BakedModel) -> Option<[f64; 3]> {
    if !model.framed_by_origin {
        return None;
    }
    let tops: Vec<&Affine> = model
        .submodels
        .iter()
        .filter(|submodel| submodel.parent.is_none())
        .map(|submodel| &submodel.matrix)
        .chain(
            model
                .instances
                .iter()
                .filter(|instance| instance.submodel.is_none())
                .map(|instance| &instance.matrix),
        )
        .collect();
    Some(match tops.as_slice() {
        [only] => [only.m[3], only.m[7], only.m[11]],
        _ => [0.0; 3],
    })
}

fn drawn_file_colours(
    model: &Walk,
    colour_uses: &BTreeMap<DefinitionAt, usize>,
    session_paints: &[(usize, DefinitionAt)],
    instances: &mut [ModelInstance],
) -> Result<Vec<FileColour>, ModelError> {
    let painted: BTreeSet<usize> = session_paints.iter().map(|&(i, _)| i).collect();
    let taken: BTreeSet<u32> = instances
        .iter()
        .enumerate()
        .filter(|(i, _)| !painted.contains(i))
        .map(|(_, instance)| instance.color)
        .collect();
    let mut translucent_free = TRANSLUCENT_FILE_COLOURS.filter(|code| !taken.contains(code));
    let mut finished_free = FINISHED_FILE_COLOURS.filter(|code| !taken.contains(code));
    let mut session_codes = BTreeMap::new();
    let mut file_colours = Vec::with_capacity(colour_uses.len());
    for (&at, &uses) in colour_uses {
        let colour = model.colour(at).clone();
        let drawn_as = if colour.draws_as_direct_colour() {
            colour.direct_code()
        } else {
            let code = if colour.is_opaque() {
                finished_free
                    .next()
                    .ok_or(ModelError::FinishedFileColoursExhausted)?
            } else {
                translucent_free
                    .next()
                    .ok_or(ModelError::TranslucentFileColoursExhausted)?
            };
            session_codes.insert(at, code);
            code
        };
        file_colours.push(FileColour {
            section: model.names[at.0].clone(),
            colour,
            drawn_as,
            instances: uses,
        });
    }
    for &(index, at) in session_paints {
        if let Some(&code) = session_codes.get(&at) {
            instances[index].color = code;
        }
    }
    Ok(file_colours)
}

fn y_up(matrix: &Affine) -> Affine {
    Affine {
        m: matrix.ldraw_to_y_up().m.map(|v| v + 0.0),
    }
}

type DefinitionAt = (usize, usize);

#[derive(Clone, Copy)]
struct Paint {
    code: u32,
    defined_at: Option<DefinitionAt>,
}

impl Paint {
    const INHERITED: Paint = Paint {
        code: INHERIT_COLOR,
        defined_at: None,
    };
}

struct ScopedColour {
    code: u32,
    at: DefinitionAt,
}

#[derive(Default)]
struct WalkOutput<'a> {
    instances: Vec<ModelInstance>,
    submodels: Vec<SubmodelInstance>,
    inline_parts: BTreeMap<String, String>,
    reached: BTreeSet<usize>,
    loose: BTreeMap<usize, usize>,
    loose_faces: Vec<LooseFace>,
    authored: Option<AuthoredIdentification>,
    colour_uses: BTreeMap<DefinitionAt, usize>,
    session_paints: Vec<(usize, DefinitionAt)>,
    scope: Vec<ScopedColour>,
    authored_pose_parts: BTreeSet<String>,
    kept_authored: BTreeSet<AuthoredCoordinate>,
    recorded: Option<&'a RecordedIdentification>,
    applied: BTreeSet<RecordedKey>,
    published_walk: Vec<usize>,
    lsynth: LsynthWalk,
}

impl WalkOutput<'_> {
    fn instance_line(&mut self, inline: Option<&str>) -> Option<usize> {
        let Some(recorded) = self.recorded else {
            return Some(self.instances.len());
        };
        if !recorded.undrawn.draws(inline) {
            return None;
        }
        self.published_walk.push(self.instances.len());
        Some(self.published_walk.len() - 1)
    }

    fn define_colour(&mut self, at: DefinitionAt, definition: &ColourDefinition) {
        if !RESERVED_COLOR_CODES.contains(&definition.colour.code) {
            self.scope.push(ScopedColour {
                code: definition.colour.code,
                at,
            });
        }
    }

    fn paint(&self, model: &Walk, line_color: u32, inherited: Paint) -> Paint {
        if line_color == INHERIT_COLOR {
            return inherited;
        }
        let Some(scoped) = self.scope.iter().rev().find(|s| s.code == line_color) else {
            return Paint {
                code: line_color,
                defined_at: None,
            };
        };
        let colour = model.colour(scoped.at);
        Paint {
            code: if colour.draws_as_direct_colour() {
                colour.direct_code()
            } else {
                line_color
            },
            defined_at: Some(scoped.at),
        }
    }

    fn place(&mut self, model: &Walk, paint: Paint, instance: ModelInstance) {
        if let Some(at) = paint.defined_at {
            *self.colour_uses.entry(at).or_default() += 1;
            if !model.colour(at).draws_as_direct_colour() {
                self.session_paints.push((self.instances.len(), at));
            }
        }
        self.instances.push(instance);
    }
}

impl WalkOutput<'_> {
    fn identified_line(
        &mut self,
        line_matrix: &Affine,
        printed: &[Option<PrintedDecimal>; 3],
        kind: AuthoredLineKind,
        line: usize,
        keeps_pose: bool,
        exact_frame: bool,
    ) -> Result<Affine, ModelError> {
        if let Some(recorded) = self.recorded {
            return self.recorded_line(recorded, line_matrix, printed, (kind, line), exact_frame);
        }
        let Some(authored) = self.authored.as_mut() else {
            return Ok(*line_matrix);
        };
        let Some(turn) = quarter_turn(line_matrix) else {
            authored.excluded_rotated.push((kind, line));
            return Ok(*line_matrix);
        };
        if keeps_pose {
            authored.excluded_kept_pose.push((kind, line));
            return Ok(*line_matrix);
        }
        let mut identified = *line_matrix;
        let mut every_axis = !exact_frame;
        for (axis, (&entry, &decimal)) in TRANSLATION_ENTRIES.iter().zip(printed).enumerate() {
            let authored_value = line_matrix.m[entry];
            let outcome = if self.kept_authored.contains(&AuthoredCoordinate {
                kind,
                line,
                axis: axis as u8,
            }) {
                Authored::Unidentified
            } else {
                identify_authored(decimal, authored_value)
            };
            let outcome = if exact_frame
                && outcome
                    .value()
                    .is_some_and(|value| value.to_f64() != authored_value)
            {
                Authored::Unidentified
            } else {
                outcome
            };
            match outcome.value() {
                Some(value) => identified.m[entry] = value.to_f64(),
                None => every_axis = false,
            }
            if !matches!(outcome, Authored::SixteenthStep(_)) {
                authored.rows.push(AuthoredRow {
                    kind,
                    line,
                    axis: axis as u8,
                    printed: decimal.map_or(
                        AuthoredPrinted::Float(authored_value),
                        AuthoredPrinted::Decimal,
                    ),
                    outcome,
                });
            }
        }
        if every_axis && turned(&identified, turn) != identified {
            identified = turned(&identified, turn);
            let unmoved = TRANSLATION_ENTRIES
                .iter()
                .position(|&entry| identified.m[entry] == line_matrix.m[entry]);
            authored
                .levelled
                .extend(unmoved.map(|axis| AuthoredCoordinate {
                    kind,
                    line,
                    axis: axis as u8,
                }));
        }
        Ok(identified)
    }

    fn recorded_line(
        &mut self,
        recorded: &RecordedIdentification,
        line_matrix: &Affine,
        printed: &[Option<PrintedDecimal>; 3],
        (kind, line): (AuthoredLineKind, usize),
        exact_frame: bool,
    ) -> Result<Affine, ModelError> {
        let turn = quarter_turn(line_matrix);
        let mut identified = *line_matrix;
        let mut every_axis = !exact_frame;
        for (axis, (&entry, &decimal)) in (0u8..).zip(TRANSLATION_ENTRIES.iter().zip(printed)) {
            let Some(row) = recorded.rows.get(&(kind, line, axis)) else {
                continue;
            };
            let found = if turn.is_none() {
                ROTATED_LINE.to_string()
            } else {
                decimal
                    .map_or(
                        AuthoredPrinted::Float(line_matrix.m[entry]),
                        AuthoredPrinted::Decimal,
                    )
                    .to_string()
            };
            if found != row.printed {
                return Err(ModelError::StaleIdentification {
                    model: recorded.model.clone(),
                    kind,
                    line,
                    axis,
                    recorded: row.printed.clone(),
                    found,
                });
            }
            match row.identified {
                Some(value) => identified.m[entry] = value.to_f64(),
                None => every_axis = false,
            }
            self.applied.insert((kind, line, axis));
        }
        if let Some(turn) = turn.filter(|_| every_axis) {
            identified = turned(&identified, turn);
        }
        Ok(identified)
    }
}

fn quarter_turn(line_matrix: &Affine) -> Option<[f64; 9]> {
    identified_quarter_turn(ROTATION_ENTRIES.map(|entry| line_matrix.m[entry]))
}

fn turned(line_matrix: &Affine, turn: [f64; 9]) -> Affine {
    let mut turned = *line_matrix;
    for (entry, value) in ROTATION_ENTRIES.into_iter().zip(turn) {
        turned.m[entry] = value;
    }
    turned
}

const ROTATED_LINE: &str = "a rotated line";

struct Walk<'a> {
    sections: &'a [Section],
    index: &'a HashMap<&'a str, usize>,
    names: &'a [String],
}

impl Walk<'_> {
    fn colour(&self, (section, index): DefinitionAt) -> &Colour {
        &self.sections[section].colours[index].colour
    }

    fn open(&self, open: &mut Vec<usize>, section: usize) -> Result<(), ModelError> {
        if open.len() > MAX_SUBMODEL_DEPTH {
            return Err(ModelError::SubmodelTooDeep {
                file: self.names[section].clone(),
            });
        }
        open.push(section);
        Ok(())
    }

    fn placements(
        &self,
        section: usize,
        depth: usize,
        known: &mut [Option<(usize, usize)>],
    ) -> (usize, usize) {
        let Some(current) = self.sections.get(section) else {
            return (0, 0);
        };
        if let Some(count) = known[section] {
            return count;
        }
        if depth > MAX_SUBMODEL_DEPTH {
            return (0, 0);
        }
        known[section] = Some((0, 0));
        let mut count = (0usize, 0usize);
        for line in &current.lines {
            match line {
                Line::Triangle { .. } if current.path.is_none() => {
                    count.1 = count.1.saturating_add(1)
                }
                Line::Quad { .. } if current.path.is_none() => count.1 = count.1.saturating_add(2),
                Line::Subfile { reference, .. } => {
                    let below = match self.index.get(reference.as_str()) {
                        Some(&child) if !self.sections[child].is_part() => {
                            self.placements(child, depth + 1, known)
                        }
                        _ => (0, 0),
                    };
                    count.0 = count.0.saturating_add(1).saturating_add(below.0);
                    count.1 = count.1.saturating_add(below.1);
                }
                _ => {}
            }
        }
        known[section] = Some(count);
        count
    }

    fn refuse_loop(&self, open: &[usize], child: usize) -> Result<(), ModelError> {
        let Some(start) = open.iter().position(|&opened| opened == child) else {
            return Ok(());
        };
        Err(ModelError::SubmodelLoop {
            files: open[start..]
                .iter()
                .chain([&child])
                .map(|&looped| self.names[looped].clone())
                .collect(),
        })
    }
}

fn path_paint(at: usize, section: &Section, path: &PathRebuild) -> Option<Paint> {
    let skin = section
        .ldcad_path
        .iter()
        .flatten()
        .flat_map(LdcadPath::skin_colors)
        .find(|&code| code != INHERIT_COLOR);
    if let Some(code) = skin {
        let defined_at = section
            .colours
            .iter()
            .rposition(|definition| definition.colour.code == code);
        return Some(match defined_at {
            Some(index) => {
                let colour = &section.colours[index].colour;
                Paint {
                    code: if colour.draws_as_direct_colour() {
                        colour.direct_code()
                    } else {
                        code
                    },
                    defined_at: Some((at, index)),
                }
            }
            None => Paint {
                code,
                defined_at: None,
            },
        });
    }
    let defined: HashSet<u32> = section
        .colours
        .iter()
        .map(|definition| definition.colour.code)
        .collect();
    path.pieces
        .iter()
        .map(|piece| piece.color)
        .find(|code| *code != INHERIT_COLOR && !defined.contains(code))
        .map(|code| Paint {
            code,
            defined_at: None,
        })
}

fn note_unbuilt_path(section: &Section, paint: Paint, out: &mut WalkOutput) {
    if let Some(notice) = &section.path_notice {
        out.lsynth
            .unbuilt_path(&section.header.title, paint.code, notice);
    }
}

fn place_caps(
    model: &Walk,
    path: &PathRebuild,
    matrix: &Affine,
    inherited: Paint,
    holder: Option<usize>,
    out: &mut WalkOutput,
) {
    for cap in &path.caps {
        let paint = out.paint(model, cap.color, inherited);
        let reference = ldraw::normalize_reference(&cap.reference);
        let (part, inline) = match model.index.get(reference.as_str()) {
            Some(&child) => {
                let official = official_reference(&model.names[child]);
                out.inline_parts
                    .insert(model.names[child].clone(), official.clone());
                (official, Some(model.names[child].clone()))
            }
            None => (reference, None),
        };
        out.place(
            model,
            paint,
            ModelInstance {
                part,
                inline,
                color: paint.code,
                matrix: matrix.then(&cap.matrix),
                submodel: holder,
            },
        );
        out.lsynth.skip();
    }
}

fn walk(
    model: &Walk,
    section: usize,
    matrix: &Affine,
    inherited: Paint,
    holder: Option<usize>,
    open: &mut Vec<usize>,
    out: &mut WalkOutput,
) -> Result<(), ModelError> {
    let Some(current) = model.sections.get(section) else {
        return Ok(());
    };
    out.reached.insert(section);
    if let Some(path) = &current.path {
        let official = official_reference(&model.names[section]);
        let paint = current.path_paint.unwrap_or(inherited);
        out.inline_parts
            .insert(model.names[section].clone(), official.clone());
        out.place(
            model,
            paint,
            ModelInstance {
                part: official.clone(),
                inline: Some(model.names[section].clone()),
                color: paint.code,
                matrix: *matrix,
                submodel: holder,
            },
        );
        out.lsynth.path_element(
            &current.header.title,
            paint.code,
            &official,
            path.unverified,
            &path.provenance,
        );
        place_caps(model, path, matrix, inherited, holder, out);
        return Ok(());
    }
    note_unbuilt_path(current, inherited, out);
    if current.has_geometry() {
        *out.loose.entry(section).or_default() += 1;
    }
    model.open(open, section)?;
    let scope_outside = out.scope.len();
    let mut definitions = current.colours.iter().enumerate().peekable();
    let mut subfiles = 0;
    let mut synth = SectionSynth::new(&current.synth);
    for (at, line) in current.lines.iter().enumerate() {
        let Line::Subfile {
            color: line_color,
            matrix: line_matrix,
            printed_translation,
            reference,
        } = line
        else {
            let face = match line {
                Line::Triangle { color, points } => Some((*color, points.to_vec())),
                Line::Quad { color, points } => Some((*color, points.to_vec())),
                _ => None,
            };
            if let Some((color, points)) = face {
                out.loose_faces.push(LooseFace {
                    color: out.paint(model, color, inherited).code,
                    points: points
                        .into_iter()
                        .map(|point| matrix.apply(point))
                        .collect(),
                });
            }
            continue;
        };
        while let Some((index, definition)) =
            definitions.next_if(|(_, definition)| definition.subfiles_before <= subfiles)
        {
            out.define_colour((section, index), definition);
        }
        subfiles += 1;
        let paint = out.paint(model, *line_color, inherited);
        let referenced = model.index.get(reference.as_str()).copied();
        let placement = referenced.is_some_and(|child| !model.sections[child].is_part());
        let (kind, line_index) = if placement {
            (AuthoredLineKind::Placement, Some(out.submodels.len()))
        } else {
            let inline = referenced.map(|child| model.names[child].as_str());
            (AuthoredLineKind::Instance, out.instance_line(inline))
        };
        let keeps_pose = !placement && out.authored_pose_parts.contains(&pose_part_key(reference));
        let line_matrix = match line_index {
            Some(line) => out.identified_line(
                line_matrix,
                printed_translation,
                kind,
                line,
                keeps_pose,
                current.frames_by_origin,
            )?,
            None => *line_matrix,
        };
        let child_matrix = matrix.then(&line_matrix);
        let part_instance = |lsynth_part: bool| SynthInstance {
            at,
            reference,
            lsynth_part,
            inherited: inherited.code,
            color: paint.code,
        };
        match model.index.get(reference.as_str()) {
            Some(&child) if model.sections[child].is_part() => {
                let official = official_reference(&model.names[child]);
                let placement = paint;
                let paint = model.sections[child].path_paint.unwrap_or(paint);
                out.inline_parts
                    .insert(model.names[child].clone(), official.clone());
                out.place(
                    model,
                    paint,
                    ModelInstance {
                        part: official.clone(),
                        inline: Some(model.names[child].clone()),
                        color: paint.code,
                        matrix: child_matrix,
                        submodel: holder,
                    },
                );
                if let Some(path) = &model.sections[child].path {
                    out.reached.insert(child);
                    synth.end_run();
                    let element = &model.sections[child];
                    out.lsynth.path_element(
                        &element.header.title,
                        paint.code,
                        &official,
                        path.unverified,
                        &path.provenance,
                    );
                    place_caps(model, path, &child_matrix, placement, holder, out);
                } else {
                    note_unbuilt_path(&model.sections[child], paint, out);
                    let lsynth_part = model.sections[child].lsynth.keyword;
                    synth.classify(&mut out.lsynth, &part_instance(lsynth_part));
                }
            }
            Some(&child) => {
                model.refuse_loop(open, child)?;
                synth.end_run();
                out.submodels.push(SubmodelInstance {
                    parent: holder,
                    matrix: child_matrix,
                    name: model.names[child].clone(),
                });
                let instance = Some(out.submodels.len() - 1);
                walk(model, child, &child_matrix, paint, instance, open, out)?;
            }
            None => {
                out.place(
                    model,
                    paint,
                    ModelInstance {
                        part: reference.clone(),
                        inline: None,
                        color: paint.code,
                        matrix: child_matrix,
                        submodel: holder,
                    },
                );
                synth.classify(&mut out.lsynth, &part_instance(false));
            }
        }
    }
    out.scope.truncate(scope_outside);
    open.pop();
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartUse {
    pub part: String,
    pub color: u32,
    pub quantity: usize,
    pub lines: Vec<usize>,
    pub inherited: bool,
}

#[derive(Default)]
struct PartUses {
    uses: Vec<PartUse>,
    index: HashMap<(String, u32), usize>,
}

impl PartUses {
    fn add(&mut self, part: &str, color: u32, line: usize, inherited: bool) {
        let uses = &mut self.uses;
        let at = *self
            .index
            .entry((part.to_string(), color))
            .or_insert_with(|| {
                uses.push(PartUse {
                    part: part.to_string(),
                    color,
                    quantity: 0,
                    lines: Vec::new(),
                    inherited: false,
                });
                uses.len() - 1
            });
        let found = &mut uses[at];
        found.quantity += 1;
        if inherited {
            found.inherited = true;
        } else if !found.lines.contains(&line) {
            found.lines.push(line);
        }
    }
}

pub fn model_part_uses(source: &str) -> Result<Vec<PartUse>, ModelError> {
    model_part_uses_with(source, &NO_FLEXIBLE_DONORS)
}

pub fn model_part_uses_with(
    source: &str,
    donors: &FlexibleDonors,
) -> Result<Vec<PartUse>, ModelError> {
    let (names, mut sections) = parsed_sections(source);
    rebuild_paths(&names, &mut sections, donors);
    if names.is_empty() {
        return Err(ModelError::Empty);
    }
    let index = section_index(&names);
    let mut out = PartUses::default();
    walk_uses(
        &Walk {
            sections: &sections,
            index: &index,
            names: &names,
        },
        main_section(&sections),
        INHERIT_COLOR,
        &mut Vec::new(),
        &mut out,
    )?;
    let mut uses = out.uses;
    for found in &mut uses {
        brick_math::sort(&mut found.lines);
    }
    Ok(uses)
}

fn walk_uses(
    model: &Walk,
    section: usize,
    color: u32,
    open: &mut Vec<usize>,
    out: &mut PartUses,
) -> Result<(), ModelError> {
    let Some(current) = model.sections.get(section) else {
        return Ok(());
    };
    model.open(open, section)?;
    let authored = current.path.as_ref().map_or(current.lines.len(), |path| {
        current.lines.len()
            - path
                .pieces
                .iter()
                .map(|piece| 1 + usize::from(piece.inverted))
                .sum::<usize>()
    });
    for (line, &source_line) in current
        .lines
        .iter()
        .zip(&current.source_lines)
        .take(authored)
    {
        let Line::Subfile {
            color: line_color,
            reference,
            ..
        } = line
        else {
            continue;
        };
        let inherited = *line_color == INHERIT_COLOR;
        let child_color = if inherited { color } else { *line_color };
        let file_line = current.first_line + source_line + 1;
        match model.index.get(reference.as_str()) {
            Some(&child) if model.sections[child].is_part() => out.add(
                &official_reference(&model.names[child]),
                child_color,
                file_line,
                inherited,
            ),
            Some(&child) => {
                model.refuse_loop(open, child)?;
                walk_uses(model, child, child_color, open, out)?;
            }
            None => out.add(reference, child_color, file_line, inherited),
        }
    }
    if let Some(path) = &current.path {
        for cap in &path.caps {
            let inherited = cap.color == INHERIT_COLOR;
            let child_color = if inherited { color } else { cap.color };
            let reference = ldraw::normalize_reference(&cap.reference);
            let file_line = current.first_line + 1;
            match model.index.get(reference.as_str()) {
                Some(&child) if model.sections[child].is_part() => out.add(
                    &official_reference(&model.names[child]),
                    child_color,
                    file_line,
                    inherited,
                ),
                Some(&child) => walk_uses(model, child, child_color, open, out)?,
                None => out.add(&reference, child_color, file_line, inherited),
            }
        }
    }
    open.pop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::colors::{Finish, MaterialKind};

    const CRITIC_GAP_PROBE: &str = "0 FILE critic-gap.ldr
0 Critic gap probe
0 Name: critic-gap.ldr
0 Author: critic
0 !LDRAW_ORG Model
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 2 120 0 0 1 0 0 0 1 0 0 0 1 mycustom.dat
1 14 240 0 0 1 0 0 0 1 0 0 0 1 mycustom2.dat
1 1 0 0 120 1 0 0 0 1 0 0 0 1 9999-1 - 3001.dat
4 2 -40 -40 60 40 -40 60 40 -40 120 -40 -40 120
0 NOFILE
0 FILE mycustom.dat
0 My custom part without LDRAW_ORG header
0 Name: mycustom.dat
1 16 0 0 0 10 0 0 0 1 0 0 0 10 4-4cyli.dat
3 16 0 -24 0 30 -60 0 -30 -60 0
0 NOFILE
0 FILE mycustom2.dat
0 My custom part with header
0 Name: mycustom2.dat
0 !LDRAW_ORG Unofficial_Part
1 16 0 0 0 10 0 0 0 1 0 0 0 10 4-4cyli.dat
3 16 0 -24 0 30 -60 0 -30 -60 0
0 NOFILE
0 FILE 9999-1 - 3001.dat
0 Recoloured copy
0 Name: 9999-1 - 3001.dat
0 !LDRAW_ORG Unofficial_Part
1 4 0 0 0 1 0 0 0 1 0 0 0 1 s\\3001s01.dat
4 14 -30 0 -10 -30 16 -10 30 16 -10 30 0 -10
0 NOFILE
";

    fn baked_probe() -> BakedModel {
        bake_model(CRITIC_GAP_PROBE).unwrap_or_else(|e| panic!("probe bakes: {e}"))
    }

    #[test]
    fn a_headerless_dat_section_is_an_inline_part_and_its_primitives_never_leak_as_parts() {
        let baked = baked_probe();
        let parts: Vec<(&str, Option<&str>)> = baked
            .instances
            .iter()
            .map(|i| (i.part.as_str(), i.inline.as_deref()))
            .collect();
        assert_eq!(
            parts,
            vec![
                ("3001.dat", None),
                ("mycustom.dat", Some("mycustom.dat")),
                ("mycustom2.dat", Some("mycustom2.dat")),
                ("3001.dat", Some("9999-1 - 3001.dat")),
            ]
        );
    }

    #[test]
    fn a_part_placed_at_a_number_that_is_not_finite_is_a_damaged_line() {
        for number in ["nan", "inf", "1e999"] {
            let lost = format!("1 4 {number} 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n");
            assert_eq!(
                bake_model(&lost).unwrap_err(),
                ModelError::DamagedLines { count: 1 }
            );
            let kept =
                bake_model(&format!("{lost}1 4 20 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n")).unwrap();
            let parts: Vec<&str> = kept.instances.iter().map(|i| i.part.as_str()).collect();
            assert_eq!(parts, ["3003.dat"]);
        }
    }

    #[test]
    fn text_after_the_end_of_a_file_is_not_part_of_it() {
        let source = "0 FILE hall.ldr
1 4 0 0 0 1 0 0 0 1 0 0 0 1 porch.ldr
0 NOFILE
-- 
1 4 900 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE porch.ldr
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
";
        let baked = bake_model(source).unwrap();
        let parts: Vec<&str> = baked.instances.iter().map(|i| i.part.as_str()).collect();
        assert_eq!(parts, ["3003.dat"]);
        assert_eq!(model_part_uses(source).unwrap()[0].lines, [7]);
    }

    #[test]
    fn a_reference_through_the_parts_directory_names_the_same_part_or_section() {
        let source = "0 FILE hall.ldr
1 4 0 0 0 1 0 0 0 1 0 0 0 1 Parts\\3001.DAT
1 4 0 0 0 1 0 0 0 1 0 0 0 1 parts/mine.dat
0 FILE mine.dat
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
";
        let parts: Vec<(String, Option<String>)> = bake_model(source)
            .unwrap()
            .instances
            .into_iter()
            .map(|i| (i.part, i.inline))
            .collect();
        assert_eq!(
            parts,
            [
                ("3001.dat".to_string(), None),
                ("mine.dat".to_string(), Some("mine.dat".to_string())),
            ]
        );
    }

    fn placed(source: &str) -> Vec<(String, Option<String>)> {
        bake_model(source)
            .unwrap_or_else(|e| panic!("bakes: {e}"))
            .instances
            .into_iter()
            .map(|i| (i.part, i.inline))
            .collect()
    }

    fn brick(part: &str) -> (String, Option<String>) {
        (part.to_string(), None)
    }

    fn inline_part(name: &str) -> (String, Option<String>) {
        (name.to_string(), Some(name.to_string()))
    }

    const WING: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n\
                        1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat\n";
    const DECAL: &str = "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";

    #[test]
    fn a_section_whose_org_line_names_model_after_another_word_is_walked_as_a_model() {
        for declared in [
            "Official Model",
            "Model0 !LDRAW_ORG Model",
            "Unofficial_Model",
            "MODEL",
        ] {
            let source = format!(
                "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
                 1 4 0 0 0 1 0 0 0 1 0 0 0 1 wing.ldr\n\
                 0 FILE wing.ldr\n0 !LDRAW_ORG {declared}\n{WING}"
            );
            assert_eq!(
                placed(&source),
                vec![brick("3001.dat"), brick("3003.dat")],
                "{declared}"
            );
        }
    }

    #[test]
    fn a_section_declared_as_a_part_stays_one_inline_part_whatever_follows_its_type() {
        for declared in [
            "Unofficial_Part",
            "Unofficial_Part Flexible_Section",
            "Unofficial_Shortcut",
            "Part UPDATE 2020-01",
        ] {
            let source = format!(
                "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
                 1 4 0 0 0 1 0 0 0 1 0 0 0 1 wing.ldr\n\
                 0 FILE wing.ldr\n0 !LDRAW_ORG {declared}\n{WING}"
            );
            assert_eq!(placed(&source), vec![inline_part("wing.ldr")], "{declared}");
        }
    }

    #[test]
    fn a_file_whose_own_model_is_named_dat_has_its_dat_sections_walked_as_models() {
        let source = format!(
            "0 FILE complete.dat\n\
             1 16 0 0 0 1 0 0 0 1 0 0 0 1 wing.dat\n\
             1 16 80 0 0 1 0 0 0 1 0 0 0 1 wing.dat\n\
             1 16 0 0 80 1 0 0 0 1 0 0 0 1 decal.dat\n\
             0 FILE wing.dat\n{WING}0 FILE decal.dat\n{DECAL}"
        );
        assert_eq!(
            placed(&source),
            vec![
                brick("3001.dat"),
                brick("3003.dat"),
                brick("3001.dat"),
                brick("3003.dat"),
                inline_part("decal.dat"),
            ]
        );
    }

    #[test]
    fn a_dat_section_stays_one_inline_part_under_a_model_named_ldr_or_a_part_named_dat() {
        for main in [
            "0 FILE complete.ldr\n",
            "0 FILE complete.dat\n0 !LDRAW_ORG Unofficial_Part\n",
            &format!("0 FILE complete.dat\n{DECAL}"),
        ] {
            let source =
                format!("{main}1 16 0 0 0 1 0 0 0 1 0 0 0 1 wing.dat\n0 FILE wing.dat\n{WING}");
            assert_eq!(placed(&source), vec![inline_part("wing.dat")], "{main}");
        }
    }

    #[test]
    fn part_uses_count_every_placement_and_name_only_the_lines_that_give_their_own_colour() {
        let source = "0 FILE main.ldr\r
0 !LDRAW_ORG Model\r
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\r
1 1 0 0 0 1 0 0 0 1 0 0 0 1 wing.ldr\r
1 1 40 0 0 1 0 0 0 1 0 0 0 1 wing.ldr\r
1 14 0 0 80 1 0 0 0 1 0 0 0 1 9999-1 - 3003.dat\r
0 NOFILE\r
0 FILE wing.ldr\r
0 !LDRAW_ORG Unofficial_Model\r
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat\r
1 16 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat\r
0 NOFILE\r
0 FILE 9999-1 - 3003.dat\r
0 Recoloured copy\r
0 !LDRAW_ORG Unofficial_Part\r
1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/3003s01.dat\r
";
        let found =
            |part: &str, color: u32, quantity: usize, lines: Vec<usize>, inherited| PartUse {
                part: part.into(),
                color,
                quantity,
                lines,
                inherited,
            };
        assert_eq!(
            model_part_uses(source),
            Ok(vec![
                found("3001.dat", 4, 3, vec![3, 10], false),
                found("3001.dat", 1, 2, vec![], true),
                found("3003.dat", 14, 1, vec![6], false),
            ])
        );
    }

    #[test]
    fn geometry_outside_parts_is_reported_per_model_section() {
        assert_eq!(
            baked_probe().loose_geometry,
            vec![LooseGeometry {
                section: "critic-gap.ldr".into(),
                triangles: 0,
                quads: 1,
                occurrences: 1,
            }]
        );
    }

    const OMR: BakeOptions = BakeOptions {
        omr_authoring_identification: true,
        authored_pose_parts: BTreeSet::new(),
        kept_authored: BTreeSet::new(),
        carried: Vec::new(),
        recorded: None,
    };

    fn part_line(x: &str, rotation: &str) -> String {
        format!("1 16 {x} 0 0 {rotation} 3001.dat\n")
    }

    fn rational(numerator: i128, denominator: i128) -> Option<RationalText> {
        Some(RationalText {
            numerator: numerator.to_string(),
            denominator: denominator.to_string(),
        })
    }

    type Provenance = Option<(&'static str, Option<RationalText>, Option<RationalText>)>;

    #[test]
    fn omr_identification_takes_whole_ldu_within_the_dust_bound_whatever_the_print_then_sixteenths_and_finer_grids_only_within_the_print_bound(
    ) {
        let identity = "1 0 0 0 1 0 0 0 1";
        let cases: [(&str, f64, Provenance); 16] = [
            (
                "10.02",
                10.0,
                Some(("whole", rational(10, 1), rational(-1, 50))),
            ),
            (
                "-7.05",
                -7.0,
                Some(("whole", rational(-7, 1), rational(1, 20))),
            ),
            (
                "10.06",
                10.0,
                Some(("whole", rational(10, 1), rational(-3, 50))),
            ),
            (
                "3.13",
                3.0,
                Some(("whole", rational(3, 1), rational(-13, 100))),
            ),
            (
                "0.185",
                0.0,
                Some(("whole", rational(0, 1), rational(-37, 200))),
            ),
            (
                "4.1",
                4.0,
                Some(("whole", rational(4, 1), rational(-1, 10))),
            ),
            (
                "0.25",
                0.0,
                Some(("whole", rational(0, 1), rational(-1, 4))),
            ),
            (
                "20.063",
                20.0,
                Some(("whole", rational(20, 1), rational(-63, 1000))),
            ),
            (
                "0.3",
                0.0,
                Some(("whole", rational(0, 1), rational(-3, 10))),
            ),
            ("0.3125", 0.3125, None),
            (
                "7.31",
                7.3125,
                Some(("sixteenth", rational(117, 16), rational(1, 400))),
            ),
            ("4.4", 4.4, Some(("unidentified", None, None))),
            ("5.5", 5.5, None),
            (
                "3.125e-2",
                0.0,
                Some(("whole", rational(0, 1), rational(-1, 32))),
            ),
            (
                "2.5e-1",
                0.0,
                Some(("whole", rational(0, 1), rational(-1, 4))),
            ),
            ("3.5e-1", 0.35, Some(("unidentified", None, None))),
        ];
        let source: String = std::iter::once("0 FILE main.ldr\n0 !LDRAW_ORG Model\n".to_string())
            .chain(cases.iter().map(|(x, _, _)| part_line(x, identity)))
            .collect();
        let baked = bake_model_with(&source, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let columns = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"))
            .columns(Some);
        let mut row = 0;
        for (line, (printed, value, provenance)) in cases.iter().enumerate() {
            assert_eq!(baked.instances[line].matrix.m[3], *value, "{printed}");
            let Some((grid, identified, residual)) = provenance else {
                continue;
            };
            assert_eq!(
                (
                    columns.line[row],
                    columns.line_kind[row],
                    columns.axis[row],
                    columns.grid[row],
                    &columns.identified[row],
                    &columns.residual[row],
                ),
                (line, "instance", 0, *grid, identified, residual),
                "{printed}"
            );
            row += 1;
        }
        assert_eq!(columns.line.len(), row);
        assert!(columns.excluded_line.is_empty());
    }

    #[test]
    fn omr_identification_leaves_turned_lines_as_authored_and_identifies_placements_in_their_parent_frame(
    ) {
        let source = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 16 40.02 0 0 1 0 0 0 1 0 0 0 1 sub.ldr\n1 16 10.02 0 0 0.866025 0 0.5 0 1 0 -0.5 0 0.866025 3001.dat\n0 FILE sub.ldr\n0 !LDRAW_ORG Model\n1 4 0.01 0 20 1 0 0 0 1 0 0 0 1 3003.dat\n";
        let baked = bake_model_with(source, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let columns = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"))
            .columns(Some);
        assert_eq!(baked.submodels[0].matrix.m[3], 40.0);
        assert_eq!(baked.instances[0].matrix.m[3], 40.0);
        assert_eq!(baked.instances[1].matrix.m[3], 10.02);
        assert_eq!(
            (columns.line, columns.line_kind, columns.printed),
            (
                vec![0, 0],
                vec!["placement", "instance"],
                vec!["40.02".to_string(), "0.01".to_string()]
            )
        );
        assert_eq!(
            (columns.excluded_line, columns.excluded_line_kind),
            (vec![1], vec!["instance"])
        );
    }

    #[test]
    fn a_damaged_line_is_named_by_its_place_in_the_file_when_the_rest_still_draws() {
        let source = "0 FILE main.ldr
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 4 40 0 0 1 0 0 0 1 0 0 0 1,0 3001.dat
1 16 0 0 0 1 0 0 0 1 0 0 0 1 roof.ldr
0 FILE roof.ldr
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat
1 4 0 -48 0 1 0 0 0 1 0 0 3001.dat
0 FILE unused.ldr
1 4 0 -48 0 1 0 0 3001.dat
";
        let baked = bake_model(source).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(baked.instances.len(), 2);
        assert_eq!(baked.damaged_lines, [3, 7]);
    }

    #[test]
    fn a_line_whose_turn_identifies_to_a_quarter_turn_is_identified_like_one_printed_exactly() {
        let source = "1 15 90.00052 -24 50 1.000005 0 0 0 1 0 0 0 1.000005 3024.dat
1 15 90.00052 -24 50 0 0 0.999999 0 1 0 -0.999999 0 0 3024.dat
1 15 90.00052 -24 50 1 0 0.0006 0 1 0 -0.0006 0 1 3024.dat
";
        let baked = bake_model_with(source, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let across: Vec<f64> = baked.instances.iter().map(|i| i.matrix.m[3]).collect();
        assert_eq!(across, [90.0, 90.0, 90.00052]);
        let turns: Vec<[f64; 9]> = baked
            .instances
            .iter()
            .map(|instance| ROTATION_ENTRIES.map(|entry| instance.matrix.m[entry]))
            .collect();
        assert_eq!(
            turns,
            [
                [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                [0.0, 0.0, -1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0],
                [1.0, 0.0, -0.0006, 0.0, 1.0, 0.0, 0.0006, 0.0, 1.0],
            ]
        );
    }

    #[test]
    fn a_line_with_a_coordinate_kept_as_authored_keeps_its_printed_turn_too() {
        let source = "1 15 90 -24 50 1.000005 0 0 0 1 0 0 0 1.000005 3024.dat\n";
        let options = BakeOptions {
            kept_authored: BTreeSet::from([AuthoredCoordinate {
                kind: AuthoredLineKind::Instance,
                line: 0,
                axis: 0,
            }]),
            ..OMR
        };
        let kept = bake_model_with(source, options).unwrap_or_else(|e| panic!("bakes: {e}"));
        let levelled = bake_model_with(source, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(kept.instances[0].matrix.m[0], 1.000005);
        assert_eq!(levelled.instances[0].matrix.m[0], 1.0);
        assert_eq!(
            levelled
                .authored_identification
                .map(|authored| authored.levelled),
            Some(vec![AuthoredCoordinate {
                kind: AuthoredLineKind::Instance,
                line: 0,
                axis: 0,
            }])
        );
    }

    #[test]
    fn a_line_whose_part_keeps_its_pose_is_left_as_authored_and_recorded_while_the_rest_are_identified(
    ) {
        let source = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 16 706.146652 0 -0.02 1 0 0 0 1 0 0 0 1 74746.dat\n1 4 40.02 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 16 0.03 0 0 0 0 1 0 1 0 -1 0 0 parts/74746.DAT\n";
        let options = BakeOptions {
            authored_pose_parts: BTreeSet::from(["74746".to_owned()]),
            ..OMR
        };
        let baked = bake_model_with(source, options).unwrap_or_else(|e| panic!("bakes: {e}"));
        let authored = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"));

        assert_eq!(
            baked
                .instances
                .iter()
                .map(|instance| instance.matrix.m[3])
                .collect::<Vec<_>>(),
            vec![706.146652, 40.0, 0.03]
        );
        assert_eq!(
            authored.excluded_kept_pose,
            vec![
                (AuthoredLineKind::Instance, 0),
                (AuthoredLineKind::Instance, 2)
            ]
        );
    }

    #[test]
    fn a_kept_coordinate_stays_as_authored_and_is_recorded_unidentified_while_its_line_s_other_axes_are_identified(
    ) {
        let source =
            "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 4 40.25 0 0.25 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let options = BakeOptions {
            kept_authored: BTreeSet::from([AuthoredCoordinate {
                kind: AuthoredLineKind::Instance,
                line: 0,
                axis: 2,
            }]),
            ..OMR
        };
        let baked = bake_model_with(source, options).unwrap_or_else(|e| panic!("bakes: {e}"));
        let authored = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"));
        let columns = authored.columns(Some);

        assert_eq!(
            [
                baked.instances[0].matrix.m[3],
                baked.instances[0].matrix.m[11]
            ],
            [40.0, -0.25]
        );
        assert_eq!(
            (columns.axis, columns.grid),
            (vec![0, 2], vec!["whole", "unidentified"])
        );
        assert_eq!(
            authored.moved().collect::<Vec<_>>(),
            vec![AuthoredCoordinate {
                kind: AuthoredLineKind::Instance,
                line: 0,
                axis: 0,
            }]
        );
    }

    #[test]
    fn a_carried_group_moves_so_its_via_part_keeps_its_authored_offset_from_onto_and_is_recorded() {
        let turned = "0.866025 0 0.5 0 1 0 -0.5 0 0.866025";
        let source = format!(
            "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 4 10.12 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 4 10.12 -24 0 {turned} 3001.dat\n1 4 50.12 -48 0 {turned} 3001.dat\n"
        );
        let carry = Carry {
            parts: vec![1, 2],
            via: 1,
            onto: 0,
        };
        let carrying =
            |carried: Vec<Carry>| bake_model_with(&source, BakeOptions { carried, ..OMR });
        let baked = carrying(vec![carry.clone()]).unwrap_or_else(|e| panic!("bakes: {e}"));
        let authored = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"));
        let columns = authored.columns(Some);

        assert_eq!(
            baked
                .instances
                .iter()
                .map(|instance| instance.matrix.m[3])
                .collect::<Vec<_>>(),
            vec![10.0, 10.0, 50.0]
        );
        assert_eq!(authored.carried, vec![carry]);
        assert_eq!(
            (
                columns.carried_part,
                columns.carried_via,
                columns.carried_onto
            ),
            (vec![1, 2], vec![1, 1], vec![0, 0])
        );
        assert_eq!(
            carrying(vec![Carry {
                parts: vec![3],
                via: 1,
                onto: 0,
            }])
            .err(),
            Some(ModelError::CarriedInstanceMissing {
                instance: 3,
                instances: 3,
            })
        );
    }

    #[test]
    fn without_the_option_the_bake_keeps_authored_positions_and_records_no_provenance() {
        let source = format!(
            "0 FILE main.ldr\n0 !LDRAW_ORG Model\n{}",
            part_line("10.02", "1 0 0 0 1 0 0 0 1")
        );
        let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(baked.instances[0].matrix.m[3], 10.02);
        assert!(baked.authored_identification.is_none());
    }

    type ColourUse = (String, u32, u32, usize);

    fn colours_of(source: &str) -> (Vec<u32>, Vec<ColourUse>) {
        let baked = bake_model(source).unwrap_or_else(|e| panic!("bakes: {e}"));
        let colours = baked.instances.iter().map(|i| i.color).collect();
        let used = baked
            .file_colours
            .into_iter()
            .map(|used| {
                (
                    format!("{}:{}", used.section, used.colour.name),
                    used.colour.code,
                    used.drawn_as,
                    used.instances,
                )
            })
            .collect();
        (colours, used)
    }

    #[test]
    fn a_files_own_colours_draw_from_their_definition_onwards_and_pass_into_its_submodels() {
        let source = "0 FILE shed.ldr
1 500 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 !COLOUR Shed_Orange CODE 500 VALUE #E8761B EDGE #333333
1 500 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 500 0 -24 0 1 0 0 0 1 0 0 0 1 roof.ldr
1 600 0 0 0 1 0 0 0 1 0 0 0 1 porch.ldr
1 600 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE roof.ldr
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat
1 500 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE porch.ldr
0 !COLOUR Porch_Green CODE 600 VALUE #237841 EDGE #333333
0 !COLOUR Porch_Orange CODE 500 VALUE #F08F1C EDGE #333333
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 600 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 500 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
";
        let (colours, used) = colours_of(source);
        assert_eq!(
            colours,
            vec![500, 0x2E8_761B, 0x2E8_761B, 0x2E8_761B, 600, 0x223_7841, 0x2F0_8F1C, 600]
        );
        assert_eq!(
            used,
            vec![
                ("shed.ldr:Shed_Orange".into(), 500, 0x2E8_761B, 3),
                ("porch.ldr:Porch_Green".into(), 600, 0x223_7841, 1),
                ("porch.ldr:Porch_Orange".into(), 500, 0x2F0_8F1C, 1),
            ]
        );
    }

    #[test]
    fn a_translucent_file_colour_draws_under_a_code_of_its_own_not_the_ldconfig_colour_it_redefines_and_16_is_never_redefined(
    ) {
        let taken = TRANSLUCENT_FILE_COLOURS.start;
        let source = format!(
            "0 FILE window.ldr
1 36 0 0 0 1 0 0 0 1 0 0 0 1 3065.dat
0 !COLOUR My_Trans CODE 36 VALUE #22AA22 EDGE #000000 ALPHA 128
0 !COLOUR Not_Main CODE 16 VALUE #FF0000 EDGE #333333
1 36 0 0 0 1 0 0 0 1 0 0 0 1 3065.dat
1 36 0 0 0 1 0 0 0 1 0 0 0 1 sash.ldr
1 {taken} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE sash.ldr
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
"
        );
        let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
        let drawn = taken + 1;
        assert_eq!(
            baked.instances.iter().map(|i| i.color).collect::<Vec<_>>(),
            vec![36, drawn, drawn, taken, INHERIT_COLOR]
        );
        let [used] = baked.file_colours.as_slice() else {
            panic!("one file colour colours parts: {:?}", baked.file_colours);
        };
        assert_eq!(
            (used.section.as_str(), used.drawn_as, used.instances),
            ("window.ldr", drawn, 2)
        );
        assert_eq!(
            (
                used.colour.code,
                used.colour.rgb,
                used.colour.alpha,
                used.colour.edge
            ),
            (36, [0x22, 0xAA, 0x22], 128, Some([0, 0, 0]))
        );
    }

    #[test]
    fn an_opaque_file_colour_with_a_finish_glow_or_material_draws_under_a_finished_code_of_its_own_a_translucent_one_stays_translucent_and_a_plain_one_or_one_whose_material_ldraw_does_not_define_stays_direct_keeping_that_material_to_report(
    ) {
        let taken = FINISHED_FILE_COLOURS.start;
        let source = format!(
            "0 FILE lamp.ldr
0 !COLOUR My_Chrome CODE 383 VALUE #E0E0E0 EDGE #333333 CHROME
0 !COLOUR My_Metal CODE 500 VALUE #A5A9B4 EDGE #333333 METAL
0 !COLOUR My_Glow CODE 501 VALUE #E0FFB0 EDGE #A4C374 LUMINANCE 15
0 !COLOUR My_Speckle CODE 502 VALUE #3F3F3F EDGE #595959 MATERIAL SPECKLE VALUE #595959 FRACTION 0.4 MINSIZE 1 MAXSIZE 3
0 !COLOUR My_Glitter CODE 503 VALUE #DF6695 EDGE #9A2A66 ALPHA 128 MATERIAL GLITTER VALUE #923978 FRACTION 0.17 VFRACTION 0.2 SIZE 1
0 !COLOUR My_Plain CODE 504 VALUE #E8761B EDGE #333333
0 !COLOUR My_Canvas CODE 505 VALUE #C9A97A EDGE #333333 MATERIAL FABRIC CANVAS
0 !COLOUR My_Sparkle CODE 506 VALUE #C0C0C0 EDGE #333333 MATERIAL SPARKLE VALUE #FFFFFF FRACTION 0.2
0 !COLOUR My_Half_Glitter CODE 507 VALUE #6B3FA0 EDGE #333333 MATERIAL GLITTER VALUE #E8E8E8 FRACTION 0.3
0 !COLOUR My_Over_Speckle CODE 508 VALUE #3F3F3F EDGE #333333 MATERIAL SPECKLE VALUE #AB6038 FRACTION 1.5
1 383 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 500 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 501 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 502 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 503 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 504 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 505 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 506 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 507 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 508 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 {taken} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
"
        );
        let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
        let translucent = TRANSLUCENT_FILE_COLOURS.start;
        assert_eq!(
            baked.instances.iter().map(|i| i.color).collect::<Vec<_>>(),
            vec![
                taken + 1,
                taken + 2,
                taken + 3,
                taken + 4,
                translucent,
                0x2E8_761B,
                taken + 5,
                0x2C0_C0C0,
                0x26B_3FA0,
                0x23F_3F3F,
                taken
            ]
        );
        let looks: Vec<_> = baked
            .file_colours
            .iter()
            .map(|used| {
                (
                    used.colour.name.as_str(),
                    used.drawn_as,
                    used.colour.finish,
                    used.colour.luminance,
                    used.colour.material.as_ref().map(|m| m.kind.clone()),
                    used.colour.unread_material.as_deref(),
                )
            })
            .collect();
        assert_eq!(
            looks,
            vec![
                (
                    "My_Chrome",
                    taken + 1,
                    Some(Finish::Chrome),
                    None,
                    None,
                    None
                ),
                ("My_Metal", taken + 2, Some(Finish::Metal), None, None, None),
                ("My_Glow", taken + 3, None, Some(15), None, None),
                (
                    "My_Speckle",
                    taken + 4,
                    None,
                    None,
                    Some(MaterialKind::Speckle),
                    None
                ),
                (
                    "My_Glitter",
                    translucent,
                    None,
                    None,
                    Some(MaterialKind::Glitter),
                    None
                ),
                ("My_Plain", 0x2E8_761B, None, None, None, None),
                (
                    "My_Canvas",
                    taken + 5,
                    None,
                    None,
                    Some(MaterialKind::Fabric("CANVAS".to_string())),
                    None
                ),
                (
                    "My_Sparkle",
                    0x2C0_C0C0,
                    None,
                    None,
                    None,
                    Some("SPARKLE VALUE #FFFFFF FRACTION 0.2")
                ),
                (
                    "My_Half_Glitter",
                    0x26B_3FA0,
                    None,
                    None,
                    None,
                    Some("GLITTER VALUE #E8E8E8 FRACTION 0.3")
                ),
                (
                    "My_Over_Speckle",
                    0x23F_3F3F,
                    None,
                    None,
                    None,
                    Some("SPECKLE VALUE #AB6038 FRACTION 1.5")
                ),
            ]
        );
    }

    #[test]
    fn an_mpd_with_lines_before_its_first_file_walks_that_file_as_the_main_model() {
        let titled = "0 My signal cabin, with a title line first\n0 // exported by hand\n0 FILE cabin.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 4 0 -24 0 1 0 0 0 1 0 0 0 1 roof.ldr\n0 FILE roof.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n";
        let drawn_first = "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat\n0 FILE cabin.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let parts = |source: &str| -> Vec<(String, u32)> {
            bake_model(source)
                .unwrap_or_else(|e| panic!("bakes: {e}"))
                .instances
                .into_iter()
                .map(|instance| (instance.part, instance.color))
                .collect()
        };
        assert_eq!(
            parts(titled),
            vec![("3001.dat".into(), 4), ("3003.dat".into(), 4)]
        );
        assert_eq!(parts(drawn_first), vec![("3005.dat".into(), 1)]);
    }

    const PLACED: &str = "1 0 0 0 1 0 0 0 1";

    fn placing(section: &str, children: &[&str]) -> String {
        let lines: String = children
            .iter()
            .map(|child| format!("1 16 0 -24 0 {PLACED} {child}\n"))
            .collect();
        format!("0 FILE {section}\n1 4 0 0 0 {PLACED} 3001.dat\n{lines}")
    }

    fn files_placing_each_other() -> String {
        [
            placing("Loop.mpd", &["left.ldr"]),
            placing("left.ldr", &["right.ldr"]),
            placing("right.ldr", &["left.ldr"]),
        ]
        .concat()
    }

    fn nested(depth: usize) -> String {
        (0..depth)
            .map(|level| {
                let children = [format!("level{}.ldr", level + 1)];
                let child: Vec<&str> = if level + 1 < depth {
                    children.iter().map(String::as_str).collect()
                } else {
                    Vec::new()
                };
                placing(&format!("level{level}.ldr"), &child)
            })
            .collect()
    }

    #[test]
    fn submodels_that_place_each_other_are_refused_naming_the_loop_by_file() {
        let refused = bake_model(&files_placing_each_other())
            .map(|_| ())
            .map_err(|e| e.to_string());
        assert_eq!(
            refused,
            Err("submodels refer to each other in a loop: left.ldr → right.ldr → left.ldr".into())
        );
    }

    #[test]
    fn a_submodel_placed_from_two_branches_is_no_loop() {
        let source = [
            placing("main.ldr", &["a.ldr", "b.ldr"]),
            placing("a.ldr", &["shared.ldr"]),
            placing("b.ldr", &["shared.ldr"]),
            placing("shared.ldr", &[]),
        ]
        .concat();
        let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(baked.instances.len(), 5);
    }

    #[test]
    fn nesting_deeper_than_the_limit_is_refused_naming_the_file_where_it_stops() {
        let refused = bake_model(&nested(MAX_SUBMODEL_DEPTH + 2))
            .map(|_| ())
            .map_err(|e| e.to_string());
        assert_eq!(
            refused,
            Err(format!(
                "submodels nest more than {MAX_SUBMODEL_DEPTH} deep at level{}.ldr",
                MAX_SUBMODEL_DEPTH + 1
            ))
        );
    }

    #[test]
    fn submodels_that_multiply_past_the_placement_limit_are_refused_before_they_are_expanded() {
        let levels = MAX_SUBMODEL_DEPTH;
        let source: String = (0..=levels)
            .map(|level| {
                let child = format!("level{}.ldr", level + 1);
                let children: &[&str] = if level < levels {
                    &[&child, &child]
                } else {
                    &[]
                };
                placing(&format!("level{level}.ldr"), children)
            })
            .collect();
        assert!(source.len() < 8192);
        let refused = bake_model(&source)
            .map(|baked| baked.instances.len())
            .map_err(|e| e.to_string());
        assert_eq!(
            refused,
            Err(format!(
                "the file places more than {MAX_PLACEMENTS} parts and submodels once its submodels are expanded"
            ))
        );
    }

    #[test]
    fn submodels_that_multiply_loose_faces_past_the_triangle_limit_are_refused() {
        let source = |copies: usize| {
            let mut source = String::from("0 FILE main.ldr\n");
            for _ in 0..copies {
                source.push_str(&format!("1 16 0 0 0 {PLACED} scenery.ldr\n"));
            }
            source.push_str("0 FILE scenery.ldr\n0 !LDRAW_ORG Model\n");
            source.push_str(&"4 4 0 0 0 20 0 0 20 0 20 0 0 20\n".repeat(100));
            source
        };
        assert_eq!(
            bake_model(&source(3)).map(|baked| baked.loose_faces.len()),
            Ok(300)
        );
        assert_eq!(
            bake_model(&source(MAX_TRIANGLES / 200 + 1))
                .map(|baked| baked.loose_faces.len())
                .map_err(|e| e.to_string()),
            Err(format!(
                "the file draws more than {MAX_TRIANGLES} loose triangles once its submodels are expanded"
            ))
        );
    }

    #[test]
    fn the_part_use_walk_refuses_submodels_that_place_each_other_naming_the_loop_as_the_bake_does()
    {
        let source = files_placing_each_other();
        assert_eq!(
            model_part_uses(&source).err(),
            Some(ModelError::SubmodelLoop {
                files: vec!["left.ldr".into(), "right.ldr".into(), "left.ldr".into()],
            })
        );
        assert_eq!(model_part_uses(&source).err(), bake_model(&source).err());
    }

    #[test]
    fn the_part_use_walk_refuses_nesting_deeper_than_the_limit_naming_the_file_as_the_bake_does() {
        let source = nested(MAX_SUBMODEL_DEPTH + 2);
        assert_eq!(
            model_part_uses(&source).err(),
            Some(ModelError::SubmodelTooDeep {
                file: format!("level{}.ldr", MAX_SUBMODEL_DEPTH + 1),
            })
        );
        assert_eq!(model_part_uses(&source).err(), bake_model(&source).err());
    }

    #[test]
    fn a_submodel_included_twice_on_different_branches_is_no_loop() {
        let source = "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n1 16 40 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n0 FILE b.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        assert_eq!(bake_model(source).map(|baked| baked.instances.len()), Ok(2));
    }

    #[test]
    fn each_submodel_instance_names_the_file_it_places_under_its_holder() {
        let source = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 Station.ldr\n1 16 40 0 0 1 0 0 0 1 0 0 0 1 figure.ldr\n1 16 80 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n0 FILE Station.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 figure.ldr\n1 16 0 0 20 1 0 0 0 1 0 0 0 1 3003.dat\n0 FILE figure.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat\n";
        let baked = bake_model(source).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(
            baked.submodel_names(),
            vec!["station.ldr", "figure.ldr", "figure.ldr"]
        );
        assert_eq!(baked.submodel_parents(), vec![MODEL_ROOT, 0, MODEL_ROOT]);
        let holders: Vec<Option<usize>> = baked.instances.iter().map(|i| i.submodel).collect();
        assert_eq!(holders, vec![Some(1), Some(0), Some(2), None]);
    }

    #[test]
    fn headerless_ldr_submodels_and_unofficial_models_are_walked_as_models() {
        for header in ["", "0 !LDRAW_ORG\n"] {
            let source = format!("0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 sub.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 draft.ldr\n0 FILE sub.ldr\n{header}1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n0 FILE draft.ldr\n0 !LDRAW_ORG Unofficial_Model\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n");
            let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
            let parts: Vec<&str> = baked.instances.iter().map(|i| i.part.as_str()).collect();
            assert_eq!(parts, vec!["3001.dat", "3003.dat"]);
            assert!(baked.inline_parts.is_empty());
            assert!(baked.loose_geometry.is_empty());
        }
    }

    fn recorded_row(row: &AuthoredRow) -> RecordedRow {
        let identified = match row.outcome {
            Authored::Identified { value, .. } => Some(value),
            Authored::SixteenthStep(_) | Authored::Unidentified => None,
        };
        RecordedRow {
            printed: row.printed.to_string(),
            identified,
        }
    }

    fn recorded_from(baked: &BakedModel) -> RecordedIdentification {
        let authored = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"));
        RecordedIdentification::new(
            "nested.mpd",
            authored
                .rows
                .iter()
                .map(|row| ((row.kind, row.line, row.axis), recorded_row(row))),
            authored.carried.clone(),
        )
        .unwrap_or_else(|e| panic!("records: {e}"))
    }

    fn published_without(baked: &BakedModel, undrawn: &UndrawnSections) -> RecordedIdentification {
        let mut drawn = 0;
        let drawn_index: Vec<Option<usize>> = baked
            .instances
            .iter()
            .map(|instance| {
                undrawn.draws(instance.inline.as_deref()).then(|| {
                    drawn += 1;
                    drawn - 1
                })
            })
            .collect();
        let authored = baked
            .authored_identification
            .as_ref()
            .unwrap_or_else(|| panic!("the option records provenance"));
        RecordedIdentification::new(
            "hosed.mpd",
            authored.rows.iter().filter_map(|row| {
                let line = match row.kind {
                    AuthoredLineKind::Instance => drawn_index[row.line]?,
                    AuthoredLineKind::Placement => row.line,
                };
                Some(((row.kind, line, row.axis), recorded_row(row)))
            }),
            authored
                .carried
                .iter()
                .filter_map(|group| {
                    Some(Carry {
                        parts: group
                            .parts
                            .iter()
                            .filter_map(|&part| drawn_index[part])
                            .collect(),
                        via: drawn_index[group.via]?,
                        onto: drawn_index[group.onto]?,
                    })
                })
                .collect(),
        )
        .unwrap_or_else(|e| panic!("records: {e}"))
        .published_without(undrawn.clone())
    }

    const HOSED: &str = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
        1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 hose.ldr\n\
        1 16 3.13 0 0.185 1 0 0 0 1 0 0 0 1 3001.dat\n\
        0 FILE hose.ldr\n\
        4 16 0 0 0 10 0 0 10 0 10 0 0 10\n";

    #[test]
    fn recorded_identification_replays_instance_rows_in_the_numbering_that_leaves_out_undrawn_sections(
    ) {
        let identified = bake_model_with(HOSED, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let undrawn = UndrawnSections::new(["Hose.ldr"]);
        let published = published_without(&identified, &undrawn);
        let replay = |recorded: &RecordedIdentification| {
            bake_model_with(
                HOSED,
                BakeOptions {
                    recorded: Some(recorded),
                    ..BakeOptions::default()
                },
            )
            .map(|model| {
                model
                    .instances
                    .iter()
                    .map(|i| i.matrix.m)
                    .collect::<Vec<_>>()
            })
            .map_err(|e| e.to_string())
        };
        let plain = bake_model(HOSED).unwrap_or_else(|e| panic!("bakes plain: {e}"));
        assert_eq!(
            replay(&published),
            Ok(vec![
                plain.instances[0].matrix.m,
                identified.instances[1].matrix.m
            ])
        );
        assert_eq!(
            replay(&published.clone().published_without(UndrawnSections::default())),
            Err("hosed.mpd's recorded identification of instance 0's x was made from 3.13, but the file has 10.02 there".to_string())
        );
    }

    const HOSED_CARRY: &str = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
        1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 hose.ldr\n\
        1 16 3.13 0 0.185 1 0 0 0 1 0 0 0 1 3001.dat\n\
        1 16 3.14 -24 0.185 1 0 0 0 1 0 0 0 1 3001.dat\n\
        0 FILE hose.ldr\n\
        4 16 0 0 0 10 0 0 10 0 10 0 0 10\n";

    #[test]
    fn recorded_carries_replay_their_parts_via_and_onto_in_the_numbering_that_leaves_out_undrawn_sections(
    ) {
        let carry = Carry {
            parts: vec![2],
            via: 2,
            onto: 1,
        };
        let authored = bake_model_with(
            HOSED_CARRY,
            BakeOptions {
                carried: vec![carry],
                ..OMR
            },
        )
        .unwrap_or_else(|e| panic!("bakes: {e}"));
        let published = published_without(&authored, &UndrawnSections::new(["hose.ldr"]));
        let replayed = bake_model_with(
            HOSED_CARRY,
            BakeOptions {
                recorded: Some(&published),
                ..BakeOptions::default()
            },
        )
        .unwrap_or_else(|e| panic!("replays: {e}"));
        let plain = bake_model(HOSED_CARRY).unwrap_or_else(|e| panic!("bakes plain: {e}"));
        let matrices = |model: &BakedModel| -> Vec<[f64; 12]> {
            model.instances.iter().map(|i| i.matrix.m).collect()
        };
        assert_eq!(
            matrices(&replayed),
            vec![
                plain.instances[0].matrix.m,
                authored.instances[1].matrix.m,
                authored.instances[2].matrix.m
            ]
        );
    }

    const HOSED_SUBMODEL: &str = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
        1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 hose.ldr\n\
        1 16 3.13 0 0.185 1 0 0 0 1 0 0 0 1 sub.ldr\n\
        0 FILE sub.ldr\n\
        1 16 10.02 24.03 4.1 1 0 0 0 1 0 0 0 1 3001.dat\n\
        0 FILE hose.ldr\n\
        4 16 0 0 0 10 0 0 10 0 10 0 0 10\n";

    #[test]
    fn a_framed_wrapper_of_the_file_replays_its_published_rows_with_each_placement_row_one_further_down(
    ) {
        let identified =
            bake_model_with(HOSED_SUBMODEL, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let published = published_without(&identified, &UndrawnSections::new(["hose.ldr"]));
        let wrapped = RecordedIdentification {
            rows: published
                .rows
                .iter()
                .map(|(&(kind, line, axis), row)| {
                    let line = match kind {
                        AuthoredLineKind::Placement => line + 1,
                        AuthoredLineKind::Instance => line,
                    };
                    ((kind, line, axis), row.clone())
                })
                .collect(),
            ..published.clone()
        };
        let wrapper = format!(
            "0 FILE wrapper.ldr\n0 !BRR FRAME ORIGIN\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 main.ldr\n{HOSED_SUBMODEL}"
        );
        let replayed = bake_model_with(
            &wrapper,
            BakeOptions {
                recorded: Some(&wrapped),
                ..BakeOptions::default()
            },
        )
        .unwrap_or_else(|e| panic!("replays: {e}"));
        let plain = bake_model(HOSED_SUBMODEL).unwrap_or_else(|e| panic!("bakes plain: {e}"));
        assert_eq!(
            replayed
                .instances
                .iter()
                .map(|i| i.matrix.m)
                .collect::<Vec<_>>(),
            vec![
                plain.instances[0].matrix.m,
                identified.instances[1].matrix.m
            ]
        );
    }

    const NESTED: &str = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n\
        1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 sub.ldr\n\
        1 16 3.13 0 0.185 1 0 0 0 1 0 0 0 1 3001.dat\n\
        0 FILE sub.ldr\n\
        1 16 10.02 24.03 4.1 1 0 0 0 1 0 0 0 1 3001.dat\n";

    #[test]
    fn recorded_identification_moves_each_line_where_the_identifying_walk_does() {
        let identified = bake_model_with(NESTED, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let recorded = recorded_from(&identified);
        let replayed = bake_model_with(
            NESTED,
            BakeOptions {
                recorded: Some(&recorded),
                ..BakeOptions::default()
            },
        )
        .unwrap_or_else(|e| panic!("replays: {e}"));
        let plain = bake_model(NESTED).unwrap_or_else(|e| panic!("bakes plain: {e}"));
        let matrices = |model: &BakedModel| -> Vec<[f64; 12]> {
            model.instances.iter().map(|i| i.matrix.m).collect()
        };
        assert_eq!(matrices(&replayed), matrices(&identified));
        assert_ne!(matrices(&plain), matrices(&identified));
        assert_eq!(replayed.submodel_matrices(), identified.submodel_matrices());
        assert!(replayed.authored_identification.is_none());
    }

    #[test]
    fn a_recorded_identification_replays_its_carries_too() {
        let carrying = BakeOptions {
            carried: vec![Carry {
                parts: vec![1],
                via: 1,
                onto: 0,
            }],
            ..OMR
        };
        let identified = bake_model_with(NESTED, carrying).unwrap_or_else(|e| panic!("bakes: {e}"));
        let recorded = recorded_from(&identified);
        let replayed = bake_model_with(
            NESTED,
            BakeOptions {
                recorded: Some(&recorded),
                ..BakeOptions::default()
            },
        )
        .unwrap_or_else(|e| panic!("replays: {e}"));
        let uncarried = bake_model_with(NESTED, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let matrices = |model: &BakedModel| -> Vec<[f64; 12]> {
            model.instances.iter().map(|i| i.matrix.m).collect()
        };

        assert_eq!(matrices(&replayed), matrices(&identified));
        assert_ne!(matrices(&identified), matrices(&uncarried));
    }

    #[test]
    fn recorded_identification_refuses_a_line_whose_authored_value_changed() {
        let identified = bake_model_with(NESTED, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let recorded = recorded_from(&identified);
        let edited = NESTED.replace("1 16 3.13 0", "1 16 3.14 0");
        let refused = bake_model_with(
            &edited,
            BakeOptions {
                recorded: Some(&recorded),
                ..BakeOptions::default()
            },
        );
        assert_eq!(
            refused.map(|_| ()).map_err(|e| e.to_string()),
            Err("nested.mpd's recorded identification of instance 1's x was made from 3.13, but the file has 3.14 there".to_string())
        );
    }

    #[test]
    fn recorded_identification_refuses_a_row_the_walk_never_reaches() {
        let identified = bake_model_with(NESTED, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
        let recorded = recorded_from(&identified);
        let shorter = NESTED.replace("1 16 3.13 0 0.185 1 0 0 0 1 0 0 0 1 3001.dat\n", "");
        let refused = bake_model_with(
            &shorter,
            BakeOptions {
                recorded: Some(&recorded),
                ..BakeOptions::default()
            },
        );
        assert!(
            matches!(refused, Err(ModelError::UnreachedIdentification { .. })),
            "{:?}",
            refused.map(|model| model.instances.len())
        );
    }

    #[test]
    fn a_frame_s_exact_offset_stays_as_printed_while_the_model_it_frames_is_identified_as_on_its_own(
    ) {
        let framed = "0 FILE brr-frame-legs.ldr\n0 !BRR FRAME ORIGIN\n1 16 0 0 1.25 1 0 0 0 1 0 0 0 1 legs.ldr\n0 FILE legs.ldr\n1 4 0 -40 0.27 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let plain = framed.replace("0 !BRR FRAME ORIGIN\n", "");
        let z = |text: &str| {
            let baked = bake_model_with(text, OMR).unwrap_or_else(|e| panic!("bakes: {e}"));
            [
                baked.submodels[0].matrix.m[11],
                baked.instances[0].matrix.m[11],
            ]
        };

        assert_eq!([z(framed), z(&plain)], [[-1.25, -1.25], [-1.0, -1.0]]);
    }

    #[test]
    fn a_model_is_framed_by_its_origin_only_when_its_main_file_carries_the_frame_meta() {
        let framed = |text: &str| bake_model(text).expect("bakes").framed_by_origin;
        let wrapper = "0 FILE head-at-1.ldr\n0 !BRR FRAME ORIGIN\n1 16 1 0 0 1 0 0 0 1 0 0 0 1 head.ldr\n0 FILE head.ldr\n1 14 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat\n";
        let in_a_submodel = "0 FILE outer.ldr\n1 16 1 0 0 1 0 0 0 1 0 0 0 1 head.ldr\n0 FILE head.ldr\n0 !BRR FRAME ORIGIN\n1 14 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat\n";
        let longer = "0 !BRR FRAME ORIGIN NOW\n1 14 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat\n";
        let plain = "1 14 0 0 0 1 0 0 0 1 0 0 0 1 3626b.dat\n";
        let titled = format!("0 My head, with a title line first\n{wrapper}");
        assert_eq!(
            [wrapper, in_a_submodel, longer, plain, &titled].map(framed),
            [true, false, false, false, true]
        );
    }
}
