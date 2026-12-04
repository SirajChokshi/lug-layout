use std::collections::{BTreeMap, BTreeSet, HashMap};

use brick_outcome::{Code, Reason, Subject, CORE};

use crate::affine::Affine;
use crate::authored::{identify_authored, is_signed_permutation, Authored, Rational};
use crate::flatten::INHERIT_COLOR;
use crate::ldraw::{self, Header, Line, PrintedDecimal};

const MAX_SUBMODEL_DEPTH: usize = 32;
pub const MODEL_ROOT: i64 = -1;
const MODEL_ORG: &str = "model";
const UNOFFICIAL_PREFIX: &str = "unofficial_";
const PART_FILE_EXTENSION: &str = ".dat";
const SUBPART_DIRECTORY: &str = "s/";
const OMR_SET_SEPARATOR: &str = " - ";
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];
const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];

pub const EMPTY_FILE: Code = Code::new(CORE, "empty-file");
pub const NOT_LDRAW: Code = Code::new(CORE, "not-ldraw");
pub const DAMAGED_LINES: Code = Code::new(CORE, "damaged-lines");
pub const NO_PARTS: Code = Code::new(CORE, "no-parts");
pub const SUBMODEL_LOOP: Code = Code::new(CORE, "submodel-loop");
pub const SUBMODEL_TOO_DEEP: Code = Code::new(CORE, "submodel-too-deep");

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BakeOptions {
    pub omr_authoring_identification: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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
}

#[derive(Clone, Debug, PartialEq)]
pub struct BakedModel {
    pub sections: Vec<Header>,
    pub instances: Vec<ModelInstance>,
    pub submodels: Vec<SubmodelInstance>,
    pub inline_parts: Vec<InlinePart>,
    pub loose_geometry: Vec<LooseGeometry>,
    pub authored_identification: Option<AuthoredIdentification>,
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
    NotLdraw { count: usize },
    DamagedLines { count: usize },
    NoParts,
    SubmodelLoop { files: Vec<String> },
    SubmodelTooDeep { file: String },
}

impl ModelError {
    pub fn reason(&self) -> Reason {
        match self {
            ModelError::Empty => Reason::new(EMPTY_FILE),
            ModelError::NotLdraw { count } => Reason::new(NOT_LDRAW).counted(line_count(*count)),
            ModelError::DamagedLines { count } => {
                Reason::new(DAMAGED_LINES).counted(line_count(*count))
            }
            ModelError::NoParts => Reason::new(NO_PARTS),
            ModelError::SubmodelLoop { files } => {
                sections_reason(SUBMODEL_LOOP, loop_members(files))
            }
            ModelError::SubmodelTooDeep { file } => {
                sections_reason(SUBMODEL_TOO_DEEP, std::slice::from_ref(file))
                    .counted(MAX_SUBMODEL_DEPTH as u32)
            }
        }
    }
}

fn loop_members(files: &[String]) -> &[String] {
    files.split_last().map_or(files, |(_, members)| members)
}

fn line_count(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}

fn sections_reason(code: Code, names: &[String]) -> Reason {
    names
        .iter()
        .filter_map(|name| Subject::section(name).ok())
        .map(|subject| {
            let name = subject.id().to_string();
            subject.named(name)
        })
        .fold(Reason::new(code), Reason::about)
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
        }
    }
}

struct Section {
    name: String,
    header: Header,
    lines: Vec<Line>,
    foreign: usize,
    damaged: usize,
    source_lines: Vec<usize>,
    first_line: usize,
}

impl Section {
    fn draws(&self) -> bool {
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

    fn is_part(&self) -> bool {
        let declared = self
            .header
            .ldraw_org
            .as_deref()
            .and_then(|org| org.split_whitespace().next())
            .map(str::to_ascii_lowercase);
        match declared {
            Some(kind) => kind.trim_start_matches(UNOFFICIAL_PREFIX) != MODEL_ORG,
            None => self.name.ends_with(PART_FILE_EXTENSION) || self.has_geometry(),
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

fn file_meta_name(line: &str) -> Option<String> {
    let mut tokens = line.split_whitespace();
    if tokens.next() != Some("0") || !tokens.next()?.eq_ignore_ascii_case("FILE") {
        return None;
    }
    let name = tokens.collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then(|| ldraw::normalize_reference(&name))
}

struct SplitSections {
    names: Vec<String>,
    bodies: Vec<String>,
    first_lines: Vec<usize>,
}

fn split_sections(source: &str) -> SplitSections {
    let mut names = Vec::new();
    let mut bodies: Vec<String> = Vec::new();
    let mut first_lines = Vec::new();
    for (index, line) in source.lines().enumerate() {
        if let Some(name) = file_meta_name(line) {
            names.push(name);
            bodies.push(String::new());
            first_lines.push(index + 1);
            continue;
        }
        if bodies.is_empty() {
            names.push(String::new());
            bodies.push(String::new());
            first_lines.push(index);
        }
        if let Some(body) = bodies.last_mut() {
            body.push_str(line);
            body.push('\n');
        }
    }
    SplitSections {
        names,
        bodies,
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
    let sections = names
        .iter()
        .zip(&bodies)
        .zip(first_lines)
        .map(|((name, body), first_line)| {
            let file = ldraw::parse(body);
            Section {
                name: name.clone(),
                header: file.header,
                lines: file.lines,
                foreign: file.foreign,
                damaged: file.unparsed,
                source_lines: file.source_lines,
                first_line,
            }
        })
        .collect();
    (names, sections)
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
    let (names, sections) = parsed_sections(source);
    if names.is_empty() {
        return Err(ModelError::Empty);
    }
    let draws_nothing = |sections: &[Section]| {
        let damaged: usize = sections.iter().map(|section| section.damaged).sum();
        let foreign: usize = sections.iter().map(|section| section.foreign).sum();
        if damaged > 0 {
            ModelError::DamagedLines { count: damaged }
        } else if foreign > 0 {
            ModelError::NotLdraw { count: foreign }
        } else if source.trim().is_empty() {
            ModelError::Empty
        } else {
            ModelError::NoParts
        }
    };
    if !sections.iter().any(Section::draws) {
        return Err(draws_nothing(&sections));
    }
    let index = section_index(&names);
    let mut out = WalkOutput {
        authored: options
            .omr_authoring_identification
            .then(AuthoredIdentification::default),
        ..WalkOutput::default()
    };
    walk(
        &Walk {
            sections: &sections,
            index: &index,
            names: &names,
        },
        0,
        &Affine::IDENTITY,
        INHERIT_COLOR,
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
        authored,
    } = out;
    if instances.is_empty() && loose.is_empty() {
        return Err(draws_nothing(&sections));
    }
    for instance in &mut instances {
        instance.matrix = y_up(&instance.matrix);
    }
    for submodel in &mut submodels {
        submodel.matrix = y_up(&submodel.matrix);
    }
    Ok(BakedModel {
        sections: sections
            .iter()
            .enumerate()
            .filter(|(index, _)| reached.contains(index))
            .map(|(_, section)| section.header.with_shown_title(&section.name))
            .collect(),
        instances,
        submodels,
        inline_parts: inline_parts
            .into_iter()
            .map(|(inline, official)| InlinePart { inline, official })
            .collect(),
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
        authored_identification: authored,
    })
}

fn y_up(matrix: &Affine) -> Affine {
    Affine {
        m: matrix.ldraw_to_y_up().m.map(|v| v + 0.0),
    }
}

#[derive(Default)]
struct WalkOutput {
    instances: Vec<ModelInstance>,
    submodels: Vec<SubmodelInstance>,
    inline_parts: BTreeMap<String, String>,
    reached: BTreeSet<usize>,
    loose: BTreeMap<usize, usize>,
    authored: Option<AuthoredIdentification>,
}

impl WalkOutput {
    fn identified_line(
        &mut self,
        line_matrix: &Affine,
        printed: &[Option<PrintedDecimal>; 3],
        kind: AuthoredLineKind,
        line: usize,
    ) -> Affine {
        let Some(authored) = self.authored.as_mut() else {
            return *line_matrix;
        };
        if !is_signed_permutation(ROTATION_ENTRIES.map(|entry| line_matrix.m[entry])) {
            authored.excluded_rotated.push((kind, line));
            return *line_matrix;
        }
        let mut identified = *line_matrix;
        for (axis, (&entry, &decimal)) in TRANSLATION_ENTRIES.iter().zip(printed).enumerate() {
            let authored_value = line_matrix.m[entry];
            let outcome = identify_authored(decimal, authored_value);
            if let Some(value) = outcome.value() {
                identified.m[entry] = value.to_f64();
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
        identified
    }
}

struct Walk<'a> {
    sections: &'a [Section],
    index: &'a HashMap<&'a str, usize>,
    names: &'a [String],
}

impl Walk<'_> {
    fn open(&self, open: &mut Vec<usize>, section: usize) -> Result<(), ModelError> {
        if open.len() > MAX_SUBMODEL_DEPTH {
            return Err(ModelError::SubmodelTooDeep {
                file: self.names[section].clone(),
            });
        }
        open.push(section);
        Ok(())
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

fn walk(
    model: &Walk,
    section: usize,
    matrix: &Affine,
    color: u32,
    holder: Option<usize>,
    open: &mut Vec<usize>,
    out: &mut WalkOutput,
) -> Result<(), ModelError> {
    let Some(current) = model.sections.get(section) else {
        return Ok(());
    };
    out.reached.insert(section);
    if current.has_geometry() {
        *out.loose.entry(section).or_default() += 1;
    }
    model.open(open, section)?;
    for line in &current.lines {
        let Line::Subfile {
            color: line_color,
            matrix: line_matrix,
            printed_translation,
            reference,
        } = line
        else {
            continue;
        };
        let child_color = if *line_color == INHERIT_COLOR {
            color
        } else {
            *line_color
        };
        let placement = model
            .index
            .get(reference.as_str())
            .is_some_and(|&child| !model.sections[child].is_part());
        let (kind, line_index) = if placement {
            (AuthoredLineKind::Placement, out.submodels.len())
        } else {
            (AuthoredLineKind::Instance, out.instances.len())
        };
        let line_matrix = out.identified_line(line_matrix, printed_translation, kind, line_index);
        let child_matrix = matrix.then(&line_matrix);
        match model.index.get(reference.as_str()) {
            Some(&child) if model.sections[child].is_part() => {
                let official = official_reference(&model.names[child]);
                out.inline_parts
                    .insert(model.names[child].clone(), official.clone());
                out.instances.push(ModelInstance {
                    part: official,
                    inline: Some(model.names[child].clone()),
                    color: child_color,
                    matrix: child_matrix,
                    submodel: holder,
                });
            }
            Some(&child) => {
                model.refuse_loop(open, child)?;
                out.submodels.push(SubmodelInstance {
                    parent: holder,
                    matrix: child_matrix,
                });
                let instance = Some(out.submodels.len() - 1);
                walk(
                    model,
                    child,
                    &child_matrix,
                    child_color,
                    instance,
                    open,
                    out,
                )?;
            }
            None => out.instances.push(ModelInstance {
                part: reference.clone(),
                inline: None,
                color: child_color,
                matrix: child_matrix,
                submodel: holder,
            }),
        }
    }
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
    let (names, sections) = parsed_sections(source);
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
        0,
        INHERIT_COLOR,
        &mut Vec::new(),
        &mut out,
    )?;
    let mut uses = out.uses;
    for found in &mut uses {
        found.lines.sort_unstable();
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
    for (line, &source_line) in current.lines.iter().zip(&current.source_lines) {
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
    open.pop();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn omr_identification_takes_whole_ldu_within_r1_and_finer_grids_only_within_the_print_bound() {
        let identity = "1 0 0 0 1 0 0 0 1";
        let cases: [(&str, f64, Provenance); 12] = [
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
                10.0625,
                Some(("sixteenth", rational(161, 16), rational(1, 400))),
            ),
            (
                "3.13",
                3.125,
                Some(("eighth", rational(25, 8), rational(-1, 200))),
            ),
            ("0.185", 0.185, Some(("unidentified", None, None))),
            ("4.1", 4.1, Some(("unidentified", None, None))),
            ("20.063", 20.0625, None),
            ("5.5", 5.5, None),
            (
                "3.125e-2",
                0.0,
                Some(("whole", rational(0, 1), rational(-1, 32))),
            ),
            ("6.3e-2", 0.0625, None),
            ("1.3e-1", 0.13, Some(("unidentified", None, None))),
            ("5.8e-2", 0.058, Some(("unidentified", None, None))),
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
    fn without_the_option_the_bake_keeps_authored_positions_and_records_no_provenance() {
        let source = format!(
            "0 FILE main.ldr\n0 !LDRAW_ORG Model\n{}",
            part_line("10.02", "1 0 0 0 1 0 0 0 1")
        );
        let baked = bake_model(&source).unwrap_or_else(|e| panic!("bakes: {e}"));
        assert_eq!(baked.instances[0].matrix.m[3], 10.02);
        assert!(baked.authored_identification.is_none());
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
    fn a_file_that_draws_nothing_says_whether_it_is_empty_not_ldraw_or_only_comments() {
        let refused = [
            "",
            " \n\n",
            "Milk 2L\nEggs\n",
            "\u{1}\u{7f}garbage\n",
            "0 a model of nothing\n0 Author: me\n",
            "0 FILE main.ldr\n0 Name: main.ldr\n",
            "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 grid.ldr\n0 FILE grid.ldr\n0 // a layer not drawn yet\n",
        ]
        .map(|source| {
            bake_model(source)
                .err()
                .map(|error| error.reason().code().to_string())
        });
        assert_eq!(
            refused,
            [
                "core:empty-file",
                "core:empty-file",
                "core:not-ldraw",
                "core:not-ldraw",
                "core:no-parts",
                "core:no-parts",
                "core:no-parts",
            ]
            .map(|code| Some(code.to_string()))
        );
    }

    #[test]
    fn a_file_that_draws_nothing_is_refused_for_damaged_lines_first_then_for_lines_that_are_not_ldraw_then_as_comments_only(
    ) {
        let refused = [
            "0 my part\n1 16 0 0 0 1 0 0 0 1 0 0 0 1\n",
            "3 16 0 0 0 1 0 0 0 1\n",
            "0 my part\nshopping list\n2 24 0 0 0 1 1\n4 16 0 0 0\n",
            "0 Shopping\nMilk 2L\nEggs\n",
            "Milk 2L\nEggs\n",
            "0 a model of nothing\n0 Author: me\n",
        ]
        .map(|source| {
            bake_model(source)
                .err()
                .map(|error| (error.reason().code().to_string(), error.reason().count()))
        });
        assert_eq!(
            refused,
            [
                Some(("core:damaged-lines".to_string(), Some(1))),
                Some(("core:damaged-lines".to_string(), Some(1))),
                Some(("core:damaged-lines".to_string(), Some(2))),
                Some(("core:not-ldraw".to_string(), Some(2))),
                Some(("core:not-ldraw".to_string(), Some(2))),
                Some(("core:no-parts".to_string(), None)),
            ]
        );
    }

    #[test]
    fn submodels_that_include_each_other_are_named_in_the_order_they_loop() {
        let source = "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n0 FILE b.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n";
        let reason = bake_model(source).err().map(|error| error.reason());
        let named: Option<Vec<&str>> = reason
            .as_ref()
            .map(|reason| reason.subjects().iter().filter_map(Subject::name).collect());
        assert_eq!(
            (reason.as_ref().map(|r| r.code().to_string()), named),
            (
                Some("core:submodel-loop".to_string()),
                Some(vec!["a.ldr", "b.ldr"])
            )
        );
    }

    #[test]
    fn a_submodel_included_twice_on_different_branches_is_no_loop() {
        let source = "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n1 16 40 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n0 FILE b.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        assert_eq!(bake_model(source).map(|baked| baked.instances.len()), Ok(2));
    }

    #[test]
    fn headerless_ldr_submodels_and_unofficial_models_are_walked_as_models() {
        let source = "0 FILE main.ldr\n0 !LDRAW_ORG Model\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 sub.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 draft.ldr\n0 FILE sub.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n0 FILE draft.ldr\n0 !LDRAW_ORG Unofficial_Model\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n";
        let baked = bake_model(source).unwrap_or_else(|e| panic!("bakes: {e}"));
        let parts: Vec<&str> = baked.instances.iter().map(|i| i.part.as_str()).collect();
        assert_eq!(parts, vec!["3001.dat", "3003.dat"]);
        assert!(baked.inline_parts.is_empty());
        assert!(baked.loose_geometry.is_empty());
    }
}
