use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::affine::Affine;
use crate::authored::{identify_authored, is_signed_permutation, Authored, Rational};
use crate::colors::Colour;
use crate::flatten::INHERIT_COLOR;
use crate::ldraw::{self, ColourDefinition, Header, Line, PrintedDecimal};

const MAX_SUBMODEL_DEPTH: usize = 32;
const EDGE_COLOR: u32 = 24;
const RESERVED_COLOR_CODES: [u32; 2] = [INHERIT_COLOR, EDGE_COLOR];
pub const MODEL_ROOT: i64 = -1;
const MODEL_ORG: &str = "model";
const UNOFFICIAL_PREFIX: &str = "unofficial_";
const PART_FILE_EXTENSION: &str = ".dat";
const SUBPART_DIRECTORY: &str = "s/";
const OMR_SET_SEPARATOR: &str = " - ";
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];
const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];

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
    pub file_colours: Vec<FileColour>,
    pub authored_identification: Option<AuthoredIdentification>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileColour {
    pub section: String,
    pub colour: Colour,
    pub drawn_as: Option<u32>,
    pub instances: usize,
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
    SubmodelCycle { name: String },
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
            ModelError::SubmodelCycle { name } => write!(f, "submodel nesting too deep at {name}"),
        }
    }
}

struct Section {
    name: String,
    header: Header,
    lines: Vec<Line>,
    colours: Vec<ColourDefinition>,
}

impl Section {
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

fn main_section(sections: &[Section]) -> usize {
    match sections {
        [preamble, _, ..] if preamble.name.is_empty() && !preamble.draws_anything() => 1,
        _ => 0,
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

fn split_sections(source: &str) -> (Vec<String>, Vec<String>) {
    let mut names = Vec::new();
    let mut bodies: Vec<String> = Vec::new();
    for line in source.lines() {
        if let Some(name) = file_meta_name(line) {
            names.push(name);
            bodies.push(String::new());
            continue;
        }
        if bodies.is_empty() {
            names.push(String::new());
            bodies.push(String::new());
        }
        if let Some(body) = bodies.last_mut() {
            body.push_str(line);
            body.push('\n');
        }
    }
    (names, bodies)
}

pub fn mpd_sections(source: &str) -> HashMap<String, String> {
    let (names, bodies) = split_sections(source);
    names.into_iter().zip(bodies).collect()
}

pub fn bake_model(source: &str) -> Result<BakedModel, ModelError> {
    bake_model_with(source, BakeOptions::default())
}

pub fn bake_model_with(source: &str, options: BakeOptions) -> Result<BakedModel, ModelError> {
    let (names, bodies) = split_sections(source);
    if names.is_empty() {
        return Err(ModelError::Empty);
    }
    let sections: Vec<Section> = names
        .iter()
        .zip(&bodies)
        .map(|(name, body)| {
            let file = ldraw::parse(body);
            Section {
                name: name.clone(),
                header: file.header,
                lines: file.lines,
                colours: ldraw::colour_definitions(body),
            }
        })
        .collect();
    let index: HashMap<&str, usize> = names
        .iter()
        .enumerate()
        .map(|(i, name)| (name.as_str(), i))
        .collect();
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
        main_section(&sections),
        &Affine::IDENTITY,
        Paint::INHERITED,
        None,
        0,
        &mut out,
    )?;
    let WalkOutput {
        mut instances,
        mut submodels,
        inline_parts,
        reached,
        loose,
        authored,
        colour_uses,
        scope: _,
    } = out;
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
            .map(|(_, section)| section.header.clone())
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
        file_colours: colour_uses
            .into_iter()
            .map(|((section, index), instances)| {
                let colour = sections[section].colours[index].colour.clone();
                FileColour {
                    section: names[section].clone(),
                    drawn_as: colour.is_opaque().then(|| colour.direct_code()),
                    colour,
                    instances,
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
struct WalkOutput {
    instances: Vec<ModelInstance>,
    submodels: Vec<SubmodelInstance>,
    inline_parts: BTreeMap<String, String>,
    reached: BTreeSet<usize>,
    loose: BTreeMap<usize, usize>,
    authored: Option<AuthoredIdentification>,
    colour_uses: BTreeMap<DefinitionAt, usize>,
    scope: Vec<ScopedColour>,
}

impl WalkOutput {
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
        let (section, index) = scoped.at;
        let colour = &model.sections[section].colours[index].colour;
        Paint {
            code: if colour.is_opaque() {
                colour.direct_code()
            } else {
                line_color
            },
            defined_at: Some(scoped.at),
        }
    }

    fn count_paint(&mut self, paint: Paint) {
        if let Some(at) = paint.defined_at {
            *self.colour_uses.entry(at).or_default() += 1;
        }
    }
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

fn walk(
    model: &Walk,
    section: usize,
    matrix: &Affine,
    inherited: Paint,
    holder: Option<usize>,
    depth: usize,
    out: &mut WalkOutput,
) -> Result<(), ModelError> {
    let Some(current) = model.sections.get(section) else {
        return Ok(());
    };
    out.reached.insert(section);
    if current.has_geometry() {
        *out.loose.entry(section).or_default() += 1;
    }
    if depth > MAX_SUBMODEL_DEPTH {
        return Err(ModelError::SubmodelCycle {
            name: current.header.name.clone(),
        });
    }
    let scope_outside = out.scope.len();
    let mut definitions = current.colours.iter().enumerate().peekable();
    let mut subfiles = 0;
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
        while let Some((index, definition)) =
            definitions.next_if(|(_, definition)| definition.subfiles_before <= subfiles)
        {
            out.define_colour((section, index), definition);
        }
        subfiles += 1;
        let paint = out.paint(model, *line_color, inherited);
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
                out.count_paint(paint);
                out.instances.push(ModelInstance {
                    part: official,
                    inline: Some(model.names[child].clone()),
                    color: paint.code,
                    matrix: child_matrix,
                    submodel: holder,
                });
            }
            Some(&child) => {
                out.submodels.push(SubmodelInstance {
                    parent: holder,
                    matrix: child_matrix,
                });
                let instance = Some(out.submodels.len() - 1);
                walk(model, child, &child_matrix, paint, instance, depth + 1, out)?;
            }
            None => {
                out.count_paint(paint);
                out.instances.push(ModelInstance {
                    part: reference.clone(),
                    inline: None,
                    color: paint.code,
                    matrix: child_matrix,
                    submodel: holder,
                });
            }
        }
    }
    out.scope.truncate(scope_outside);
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

    type ColourUse = (String, u32, Option<u32>, usize);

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
                ("shed.ldr:Shed_Orange".into(), 500, Some(0x2E8_761B), 3),
                ("porch.ldr:Porch_Green".into(), 600, Some(0x223_7841), 1),
                ("porch.ldr:Porch_Orange".into(), 500, Some(0x2F0_8F1C), 1),
            ]
        );
    }

    #[test]
    fn a_translucent_file_colour_keeps_its_code_and_the_reserved_codes_are_never_redefined() {
        let source = "0 FILE window.ldr
0 !COLOUR Window_Tint CODE 501 VALUE #9BC7E8 EDGE #333333 ALPHA 128
0 !COLOUR Not_Main CODE 16 VALUE #FF0000 EDGE #333333
1 501 0 0 0 1 0 0 0 1 0 0 0 1 3065.dat
1 4 0 0 0 1 0 0 0 1 0 0 0 1 sash.ldr
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE sash.ldr
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
";
        let (colours, used) = colours_of(source);
        assert_eq!(colours, vec![501, 4, INHERIT_COLOR]);
        assert_eq!(used, vec![("window.ldr:Window_Tint".into(), 501, None, 1)]);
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
