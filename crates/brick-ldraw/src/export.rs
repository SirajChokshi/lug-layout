use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write;

use brick_math::affine::{Affine, Vec3};
use brick_math::trig::{cos, sin};
use brick_math::units::{PLATE_LDU, STUD_LDU};
use brick_math::zeta16;

use crate::colors::{parse_colour_definition, Finish, Material, MaterialKind};
use crate::ldcad_path::{cap_places, donor_key, placed_part, same_place, CapPlace};
use crate::ldraw::{
    normalize_file_name, normalize_reference, parse, parse_color, parsed_subfile_reference,
    rereferenced_subfile_line, Line,
};
use crate::model::{declared_as_model, part_names};

const DIRECT_COLOURS: std::ops::RangeInclusive<u32> = 0x0200_0000..=0x02ff_ffff;
const FIRST_HEX_COLOUR: u32 = 0x0100_0000;
const FIRST_EXPORTED_COLOUR: u32 = 5000;
const OPAQUE: u8 = 255;
const UNRESOLVED_LIBRARY_ID: &str = "ldraw:";
const SUBDIRECTORIES: [&str; 3] = ["s", "48", "8"];

pub const INHERITED_COLOR: u32 = 16;
const LINE_END: &str = "\r\n";
const LIBRARY_PART_DIRECTORY: &str = "parts/";
const PRIMITIVE_DIRECTORY: &str = "p/";
const PART_EXTENSION: &str = ".dat";
const SET_SEPARATOR: &str = " - ";
const LAYOUT_TAG: &str = "layout";
const REPRESENTATION_NOISE: f64 = 1e-12;
const META_WORDS: [&str; 5] = ["FILE", "NOFILE", "Name:", "Author:", "BFC"];
const QUARTER_TURNS: [(f64, f64); 4] = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)];

#[derive(Clone, Debug, PartialEq)]
pub struct LatticePose {
    pub x: f64,
    pub z: f64,
    pub y_plates: f64,
    pub turn: u8,
    pub shift: Vec3,
}

pub type WideZeta16 = [i128; zeta16::COEFFICIENTS];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FieldPose {
    pub position: WideZeta16,
    pub heading: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FieldPlacement {
    pub pose: FieldPose,
    pub frame: [f64; 2],
    pub frame_half_steps: i64,
    pub y: f64,
    pub shear: Option<FieldShear>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FieldShear {
    pub low: FieldPose,
    pub high: FieldPose,
    pub rise_plates: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Pose {
    Lattice(LatticePose),
    Field(Box<FieldPlacement>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Target {
    Part(String),
    Model(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Placement {
    pub color: u32,
    pub target: Target,
    pub pose: Pose,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub name: String,
    pub notes: Vec<String>,
    pub placements: Vec<Placement>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnPart {
    pub color: u32,
    pub reference: String,
    pub matrix: Affine,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ModelBody {
    Original {
        text: String,
    },
    Drawn {
        notes: Vec<String>,
        parts: Vec<DrawnPart>,
        source: Option<String>,
        inline: Vec<String>,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Model {
    pub key: String,
    pub name: String,
    pub body: ModelBody,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LayoutFile {
    pub name: String,
    pub title: String,
    pub notes: Vec<String>,
    pub groups: Vec<Group>,
    pub models: Vec<Model>,
    pub colours: Vec<DefinedColour>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DefinedColour {
    pub code: u32,
    pub name: String,
    pub rgb: [u8; 3],
    pub alpha: u8,
    pub edge: [u8; 3],
    pub finish: Option<Finish>,
    pub luminance: Option<u8>,
    pub material: Option<Material>,
}

pub fn lattice_matrix(pose: &LatticePose) -> Result<Affine, String> {
    let &(c, s) = QUARTER_TURNS
        .get(usize::from(pose.turn))
        .ok_or_else(|| format!("turn {} is not a quarter turn 0-3", pose.turn))?;
    let [sx, sy, sz] = pose.shift;
    Ok(Affine {
        m: [
            c,
            0.0,
            s,
            pose.x + c * sx + s * sz,
            0.0,
            1.0,
            0.0,
            pose.y_plates * f64::from(PLATE_LDU) + sy,
            -s,
            0.0,
            c,
            pose.z - s * sx + c * sz,
        ],
    })
}

fn field_point(position: &WideZeta16) -> [f64; 2] {
    let [c0, c1, c2, c3, c4, c5, c6, c7] = position.map(|value| value as f64);
    let eighth = zeta16::direction(1);
    let half = std::f64::consts::FRAC_1_SQRT_2;
    let x = c0 + (c1 - c7) * eighth.x + (c2 - c6) * half + (c3 - c5) * eighth.z;
    let z = c4 + (c3 + c5) * eighth.x + (c2 + c6) * half + (c1 + c7) * eighth.z;
    [x * f64::from(STUD_LDU), z * f64::from(STUD_LDU)]
}

fn compose_field(frame: &FieldPose, local: &FieldPose) -> FieldPose {
    FieldPose {
        position: zeta16::add(
            &frame.position,
            &zeta16::rotate(&local.position, frame.heading),
        ),
        heading: zeta16::normalize_heading(frame.heading + local.heading),
    }
}

struct Shear {
    gx: f64,
    gz: f64,
    low: [f64; 2],
}

fn shear_of(placement: &FieldPlacement) -> Option<Shear> {
    let shear = placement.shear?;
    if shear.rise_plates == 0.0 {
        return None;
    }
    let low = compose_field(&placement.pose, &shear.low);
    let high = compose_field(&placement.pose, &shear.high);
    let from = field_point(&low.position);
    let to = field_point(&high.position);
    let dx = to[0] - from[0];
    let dz = to[1] - from[1];
    let scale = (shear.rise_plates * f64::from(PLATE_LDU)) / (dx * dx + dz * dz);
    Some(Shear {
        gx: dx * scale,
        gz: dz * scale,
        low: from,
    })
}

pub fn field_matrix(placement: &FieldPlacement) -> Affine {
    let [px, pz] = field_point(&placement.pose.position);
    let heading = zeta16::direction(placement.pose.heading);
    let offset = placement.frame_half_steps as f64 * (zeta16::step_radians() / 2.0);
    let (cos_half, sin_half) = (cos(offset), sin(offset));
    let c = heading.x * cos_half - heading.z * sin_half;
    let s = heading.z * cos_half + heading.x * sin_half;
    let [fx, fz] = placement.frame;
    let x = px + heading.x * fx - heading.z * fz;
    let z = pz + heading.z * fx + heading.x * fz;
    let shear = shear_of(placement);
    let (gx, gz, lift) = match &shear {
        Some(shear) => (
            shear.gx,
            shear.gz,
            shear.gx * (x - shear.low[0]) + shear.gz * (z - shear.low[1]),
        ),
        None => (0.0, 0.0, 0.0),
    };
    Affine {
        m: [
            c,
            0.0,
            -s,
            x,
            gx * c + gz * s,
            1.0,
            gz * c - gx * s,
            placement.y + lift,
            s,
            0.0,
            c,
            z,
        ],
    }
}

fn y_up_matrix(pose: &Pose) -> Result<Affine, String> {
    match pose {
        Pose::Lattice(pose) => lattice_matrix(pose),
        Pose::Field(pose) => Ok(field_matrix(pose)),
    }
}

pub fn ldraw_number(value: f64) -> Result<String, String> {
    if !value.is_finite() {
        return Err(format!("{value} can't be written in an LDraw file"));
    }
    if value.abs() <= REPRESENTATION_NOISE {
        return Ok("0".to_owned());
    }
    Ok(value.to_string())
}

fn colour_text(code: u32) -> String {
    if code >= FIRST_HEX_COLOUR {
        format!("0x{code:X}")
    } else {
        code.to_string()
    }
}

fn hex(rgb: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2])
}

fn colour_name(name: &str) -> String {
    let joined = name.split_whitespace().collect::<Vec<_>>().join("_");
    if joined.is_empty() {
        "Layout_Colour".to_owned()
    } else {
        joined
    }
}

fn colour_definition(colour: &DefinedColour, code: u32) -> Result<String, String> {
    let mut line = format!(
        "0 !COLOUR {} CODE {} VALUE {} EDGE {}",
        colour_name(&colour.name),
        code,
        hex(colour.rgb),
        hex(colour.edge)
    );
    if colour.alpha != OPAQUE {
        line.push_str(&format!(" ALPHA {}", colour.alpha));
    }
    if let Some(finish) = colour.finish {
        let keyword = match finish {
            Finish::Chrome => "CHROME",
            Finish::Pearlescent => "PEARLESCENT",
            Finish::Rubber => "RUBBER",
            Finish::MatteMetallic => "MATTE_METALLIC",
            Finish::Metal => "METAL",
        };
        line.push(' ');
        line.push_str(keyword);
    }
    if let Some(luminance) = colour.luminance {
        line.push_str(&format!(" LUMINANCE {luminance}"));
    }
    if let Some(material) = &colour.material {
        line.push_str(" MATERIAL ");
        match &material.kind {
            MaterialKind::Fabric(fabric) => {
                line.push_str(&format!("FABRIC {}", colour_name(fabric)))
            }
            MaterialKind::Glitter | MaterialKind::Speckle => {
                line.push_str(if material.kind == MaterialKind::Glitter {
                    "GLITTER"
                } else {
                    "SPECKLE"
                });
                if let Some(rgb) = material.rgb {
                    line.push_str(&format!(" VALUE {}", hex(rgb)));
                }
                if let Some(alpha) = material.alpha {
                    line.push_str(&format!(" ALPHA {alpha}"));
                }
                if let Some(luminance) = material.luminance {
                    line.push_str(&format!(" LUMINANCE {luminance}"));
                }
                for (key, value) in [
                    ("FRACTION", material.fraction),
                    ("VFRACTION", material.vfraction),
                    ("SIZE", material.size),
                    ("MINSIZE", material.min_size),
                    ("MAXSIZE", material.max_size),
                ] {
                    if let Some(value) = value {
                        line.push_str(&format!(" {key} {}", ldraw_number(value)?));
                    }
                }
            }
        }
    }
    Ok(line)
}

struct Colours {
    exported: HashMap<u32, u32>,
    definitions: HashMap<u32, String>,
}

fn distinct_sources(layout: &LayoutFile) -> Vec<&str> {
    let mut seen: HashSet<&str> = HashSet::new();
    layout
        .models
        .iter()
        .filter_map(|model| match &model.body {
            ModelBody::Original { text } => Some(text.as_str()),
            ModelBody::Drawn { source, .. } => source.as_deref(),
        })
        .filter(|source| seen.insert(source))
        .collect()
}

fn used_colour_codes(layout: &LayoutFile) -> HashSet<u32> {
    let mut used: HashSet<u32> = HashSet::new();
    for line in distinct_sources(layout).into_iter().flat_map(source_lines) {
        if let Some(colour) = parse_colour_definition(line) {
            used.insert(colour.code);
        }
        used.extend(line_colour(line));
    }
    for model in &layout.models {
        if let ModelBody::Drawn { parts, .. } = &model.body {
            used.extend(parts.iter().map(|part| part.color));
        }
    }
    for group in &layout.groups {
        used.extend(group.placements.iter().map(|placement| placement.color));
    }
    used
}

impl Colours {
    fn of(layout: &LayoutFile) -> Result<Colours, String> {
        let used = used_colour_codes(layout);
        let mut next = FIRST_EXPORTED_COLOUR;
        let mut exported = HashMap::new();
        let mut definitions = HashMap::new();
        let mut names = HashSet::new();
        let mut tried: HashMap<String, usize> = HashMap::new();
        for colour in &layout.colours {
            while used.contains(&next) {
                next += 1;
            }
            let code = next;
            next += 1;
            let mut named = colour.clone();
            let base = colour_name(&colour.name);
            let n = tried.entry(base.clone()).or_default();
            while !names.insert(colour_name(&named.name)) {
                *n += 1;
                named.name = format!("{base}_{n}");
            }
            definitions.insert(code, colour_definition(&named, code)?);
            exported.insert(colour.code, code);
        }
        Ok(Colours {
            exported,
            definitions,
        })
    }

    fn code(&self, code: u32) -> Result<u32, String> {
        if let Some(&exported) = self.exported.get(&code) {
            return Ok(exported);
        }
        if code >= FIRST_HEX_COLOUR && !DIRECT_COLOURS.contains(&code) {
            return Err(format!("colour {code} has no LDraw definition"));
        }
        Ok(code)
    }

    fn definitions_for(&self, codes: impl IntoIterator<Item = u32>) -> Vec<String> {
        let wanted: BTreeSet<u32> = codes
            .into_iter()
            .filter_map(|code| self.exported.get(&code).copied())
            .collect();
        wanted
            .into_iter()
            .filter_map(|code| self.definitions.get(&code).cloned())
            .collect()
    }
}

fn part_line(color: u32, y_up: &Affine, reference: &str) -> Result<String, String> {
    let m = y_up.ldraw_to_y_up().m;
    let numbers = [
        m[3], m[7], m[11], m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10],
    ];
    let mut line = String::with_capacity(64 + reference.len());
    line.push_str("1 ");
    if color >= FIRST_HEX_COLOUR {
        let _ = write!(line, "0x{color:X}");
    } else {
        let _ = write!(line, "{color}");
    }
    for value in numbers {
        line.push(' ');
        if !value.is_finite() {
            return Err(format!("{value} can't be written in an LDraw file"));
        }
        if value.abs() <= REPRESENTATION_NOISE {
            line.push('0');
        } else if value == 1.0 {
            line.push('1');
        } else if value == -1.0 {
            line.push_str("-1");
        } else {
            let _ = write!(line, "{value}");
        }
    }
    let mut words = reference.split_whitespace();
    let Some(first) = words.next() else {
        return Err("an LDraw placement names no file".to_owned());
    };
    line.push(' ');
    line.push_str(first);
    for word in words {
        line.push(' ');
        line.push_str(word);
    }
    Ok(line)
}

pub fn library_reference(path: &str) -> String {
    let path = path.trim().replace('\\', "/");
    let inside = [LIBRARY_PART_DIRECTORY, PRIMITIVE_DIRECTORY]
        .iter()
        .find_map(|directory| path.strip_prefix(directory))
        .unwrap_or(&path);
    inside.replace('/', "\\")
}

fn library_id(reference: &str) -> String {
    let normal = normalize_file_name(reference);
    let inside = normal.strip_prefix(PRIMITIVE_DIRECTORY).unwrap_or(&normal);
    inside
        .strip_suffix(PART_EXTENSION)
        .unwrap_or(inside)
        .replace('/', "-")
}

struct LibraryIds {
    known: HashMap<String, String>,
}

impl LibraryIds {
    fn of(layout: &LayoutFile, library: &[String]) -> LibraryIds {
        let mut known = HashMap::new();
        let mut note = |reference: &str| {
            let resolved = library_reference(reference);
            let id = library_id(&resolved);
            if !id.is_empty() {
                known.entry(id).or_insert(resolved);
            }
        };
        for path in library {
            note(path);
        }
        for line in distinct_sources(layout).into_iter().flat_map(source_lines) {
            if let Some(reference) = line_reference(line) {
                note(&reference);
            }
        }
        LibraryIds { known }
    }

    fn reference(&self, reference: &str) -> String {
        let Some(id) = reference.strip_prefix(UNRESOLVED_LIBRARY_ID) else {
            return library_reference(reference);
        };
        if let Some(known) = self.known.get(id) {
            return known.clone();
        }
        for directory in SUBDIRECTORIES {
            if let Some(rest) = id.strip_prefix(&format!("{directory}-")) {
                return library_reference(&format!("{directory}/{rest}{PART_EXTENSION}"));
            }
        }
        library_reference(&format!("{id}{PART_EXTENSION}"))
    }
}

fn flat_name(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn title_text(title: &str) -> String {
    let flat = flat_name(title);
    let first = flat.split(' ').next().unwrap_or_default();
    let reads_as_meta = first.starts_with('!')
        || first.starts_with("//")
        || META_WORDS
            .iter()
            .any(|word| word.eq_ignore_ascii_case(first));
    if reads_as_meta {
        format!("\"{flat}\"")
    } else {
        flat
    }
}

fn comment_lines(text: &str) -> Vec<String> {
    text.lines()
        .map(|line| {
            let line = line.trim();
            if line.is_empty() {
                "0 //".to_owned()
            } else {
                format!("0 // {line}")
            }
        })
        .collect()
}

const FRAME_ORIGIN: &str = "0 !BRR FRAME ORIGIN";

fn header(name: &str, title: &str) -> Vec<String> {
    vec![
        format!("0 FILE {name}"),
        format!("0 {}", title_text(title)),
        format!("0 Name: {name}"),
        FRAME_ORIGIN.to_owned(),
    ]
}

pub(crate) fn file_meta_name(line: &str) -> Option<String> {
    let mut tokens = line.split_whitespace();
    if tokens.next() != Some("0") || !tokens.next()?.eq_ignore_ascii_case("FILE") {
        return None;
    }
    let name = tokens.collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then_some(name)
}

fn is_end_meta(line: &str) -> bool {
    let mut tokens = line.split_whitespace();
    tokens.next() == Some("0")
        && tokens
            .next()
            .is_some_and(|token| token.eq_ignore_ascii_case("NOFILE"))
        && tokens.next().is_none()
}

fn line_reference(line: &str) -> Option<String> {
    match placed_part(line) {
        Some(part) => Some(normalize_reference(&line[part])),
        None => parsed_subfile_reference(line),
    }
}

fn name_meta_value(line: &str) -> Option<String> {
    let mut tokens = line.split_whitespace();
    if tokens.next() != Some("0") || tokens.next()? != "Name:" {
        return None;
    }
    Some(tokens.collect::<Vec<_>>().join(" "))
}

fn source_lines(text: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    if lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines
}

#[derive(Clone, Debug)]
struct Section {
    name: String,
    lines: Vec<String>,
    unnamed: bool,
    part: bool,
}

fn split(text: &str, fallback: &str) -> Vec<Section> {
    let mut sections: Vec<Section> = Vec::new();
    for line in source_lines(text) {
        if let Some(name) = file_meta_name(line) {
            sections.push(Section {
                name,
                lines: Vec::new(),
                unnamed: false,
                part: false,
            });
            continue;
        }
        if sections.is_empty() {
            if line.trim().is_empty() {
                continue;
            }
            sections.push(Section {
                name: fallback.to_owned(),
                lines: Vec::new(),
                unnamed: true,
                part: false,
            });
        }
        if let Some(section) = sections.last_mut() {
            let repeats_end = is_end_meta(line)
                && section
                    .lines
                    .iter()
                    .rev()
                    .find(|earlier| !earlier.trim().is_empty())
                    .is_some_and(|earlier| is_end_meta(earlier));
            if !repeats_end {
                section.lines.push(line.to_owned());
            }
        }
    }
    let preamble_only = sections.len() > 1
        && sections.first().is_some_and(|first| {
            first.unnamed && !first.lines.iter().any(|line| draws_anything(line))
        });
    if preamble_only {
        sections.remove(0);
    }
    sections
}

fn draws_anything(line: &str) -> bool {
    parse(line).lines.iter().any(|line| {
        matches!(
            line,
            Line::Subfile { .. } | Line::Edge { .. } | Line::Triangle { .. } | Line::Quad { .. }
        )
    })
}

fn is_part_section(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(PART_EXTENSION)
}

fn is_set_prefixed(name: &str) -> bool {
    name.split_once(SET_SEPARATOR).is_some_and(|(prefix, _)| {
        let mut halves = prefix.splitn(2, '-');
        let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        halves.next().is_some_and(digits) && halves.next().is_none_or(digits)
    })
}

fn clash_free_name(name: &str, tag: Option<&str>, n: usize) -> String {
    if let Some(tag) = tag {
        return if n == 1 {
            format!("{tag}-{name}")
        } else {
            format!("{tag}-{n}-{name}")
        };
    }
    let folder = name.rfind(['/', '\\']).map_or(0, |at| at + 1);
    let (directory, part) = name.split_at(folder);
    let part = if is_set_prefixed(part) {
        part.split_once(SET_SEPARATOR)
            .map_or(part, |(_, rest)| rest)
    } else {
        part
    };
    format!("{directory}{n}{SET_SEPARATOR}{part}")
}

#[derive(Default)]
struct Names {
    taken: HashSet<String>,
    tried: HashMap<String, usize>,
}

impl Names {
    fn reserve(&mut self, name: &str) {
        self.taken.insert(normalize_file_name(&flat_name(name)));
    }

    fn claim_isolated(&mut self, name: &str) -> String {
        self.numbered(&flat_name(name), None)
    }

    fn claim(&mut self, name: &str, tag: Option<&str>) -> String {
        let base = flat_name(name);
        if self.taken.insert(normalize_file_name(&base)) {
            return base;
        }
        self.numbered(&base, tag)
    }

    fn numbered(&mut self, base: &str, tag: Option<&str>) -> String {
        let first = normalize_file_name(&clash_free_name(base, tag, 1));
        let tried = self.tried.entry(first).or_default();
        loop {
            *tried += 1;
            let claimed = clash_free_name(base, tag, *tried);
            if self.taken.insert(normalize_file_name(&claimed)) {
                return claimed;
            }
        }
    }
}

struct Embedded {
    key: String,
    tag: String,
    sections: Vec<Section>,
    outside: Vec<String>,
}

fn model_tag(key: &str) -> String {
    let cleaned: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    if cleaned.is_empty() {
        LAYOUT_TAG.to_owned()
    } else {
        cleaned
    }
}

fn embedded_original(model: &Model, text: &str) -> Result<Embedded, String> {
    let name = flat_name(&model.name);
    let declared = declared_as_model(text, &name);
    let mut sections = split(&declared, &name);
    if sections.is_empty() {
        return Err(format!("{name} has no LDraw lines"));
    }
    let inferred = match declared {
        Cow::Borrowed(_) => BTreeSet::new(),
        Cow::Owned(_) => crate::model::inferred_models(text),
    };
    let parts = part_names(&declared);
    for section in &mut sections {
        section.part = parts.contains(&if section.unnamed {
            String::new()
        } else {
            normalize_file_name(&section.name)
        });
        if inferred.contains(&normalize_file_name(&section.name)) {
            let end = section
                .lines
                .iter()
                .position(|line| is_end_meta(line))
                .unwrap_or(section.lines.len());
            let declaration = "0 !LDRAW_ORG Model".to_owned();
            match section.lines[..end]
                .iter()
                .rposition(|line| line.split_whitespace().take(2).eq(["0", "!LDRAW_ORG"]))
            {
                Some(at) => section.lines[at] = declaration,
                None => section.lines.insert(0, declaration),
            }
        }
    }
    Ok(classify(model, sections))
}

fn classify(model: &Model, sections: Vec<Section>) -> Embedded {
    let own: HashSet<String> = sections
        .iter()
        .filter(|section| !section.unnamed)
        .map(|section| normalize_file_name(&section.name))
        .collect();
    let outside = sections
        .iter()
        .flat_map(|section| section.lines.iter().filter_map(|line| line_reference(line)))
        .filter(|reference| !own.contains(reference))
        .collect();
    Embedded {
        key: model.key.clone(),
        tag: model_tag(&model.key),
        sections,
        outside,
    }
}

struct SourceFile {
    sections: Vec<Section>,
    by_name: HashMap<String, usize>,
    inherited_colours: HashMap<usize, BTreeMap<u32, String>>,
}

impl SourceFile {
    fn read(text: &str) -> SourceFile {
        let sections = split(text, "");
        let by_name = sections
            .iter()
            .enumerate()
            .filter(|(_, section)| !section.unnamed)
            .map(|(index, section)| (normalize_file_name(&section.name), index))
            .collect();
        let mut source = SourceFile {
            sections,
            by_name,
            inherited_colours: HashMap::new(),
        };
        if text.contains("!COLOUR") {
            source.inherited_colours = source.colours_passed_down();
        }
        source
    }

    fn placed_by(&self, line: &str) -> Option<usize> {
        self.by_name.get(&line_reference(line)?).copied()
    }

    fn colours_passed_down(&self) -> HashMap<usize, BTreeMap<u32, String>> {
        let mut inherited: HashMap<usize, BTreeMap<u32, String>> = HashMap::new();
        let mut seen: HashSet<(usize, BTreeMap<u32, String>)> = HashSet::new();
        let mut pending = vec![(0, BTreeMap::<u32, String>::new())];
        while let Some((index, mut scope)) = pending.pop() {
            let Some(section) = self.sections.get(index) else {
                continue;
            };
            if !seen.insert((index, scope.clone())) {
                continue;
            }
            inherited.entry(index).or_insert_with(|| scope.clone());
            let mut children = Vec::new();
            for line in &section.lines {
                if let Some(colour) = parse_colour_definition(line) {
                    if colour.code != INHERITED_COLOR && colour.code != EDGE_COLOR {
                        scope.insert(colour.code, line.trim().to_owned());
                    }
                } else if let Some(child) = self.placed_by(line) {
                    children.push((child, scope.clone()));
                }
            }
            pending.extend(children.into_iter().rev());
        }
        inherited
    }

    fn custom_closure(&self, roots: &[String]) -> Vec<Section> {
        let whole_model = self
            .sections
            .first()
            .is_some_and(|main| !is_part_section(&main.name));
        let mut pending: Vec<usize> = roots
            .iter()
            .filter_map(|root| self.by_name.get(&normalize_file_name(root)).copied())
            .collect();
        let mut kept: BTreeSet<usize> = BTreeSet::new();
        while let Some(index) = pending.pop() {
            if !kept.insert(index) {
                continue;
            }
            pending.extend(
                self.sections[index]
                    .lines
                    .iter()
                    .filter_map(|line| self.placed_by(line))
                    .filter(|&placed| placed != 0 || !whole_model),
            );
        }
        kept.into_iter()
            .map(|index| {
                let mut section = Section {
                    part: true,
                    ..self.sections[index].clone()
                };
                if let Some(scope) = self.inherited_colours.get(&index) {
                    let at = usize::from(section.lines.first().is_some_and(|line| {
                        line.split_whitespace().next() == Some("0")
                            && parse_colour_definition(line).is_none()
                    }));
                    section.lines.splice(at..at, scope.values().cloned());
                }
                section
            })
            .collect()
    }
}

fn line_colour(line: &str) -> Option<u32> {
    let mut tokens = line.split_whitespace();
    matches!(tokens.next(), Some("1" | "2" | "3" | "4" | "5"))
        .then(|| tokens.next().and_then(parse_color))
        .flatten()
}

fn without_redrawn_caps(mut parts: Vec<DrawnPart>, carried: &[Section]) -> Vec<DrawnPart> {
    let capped: HashMap<String, Vec<Vec<CapPlace>>> = carried
        .iter()
        .map(|section| {
            let places = cap_places(&section.lines.join(PIECE_LINE_END));
            (normalize_file_name(&section.name), places)
        })
        .filter(|(_, places)| !places.is_empty())
        .collect();
    if capped.is_empty() {
        return parts;
    }
    let poses: Vec<Affine> = parts
        .iter()
        .map(|part| part.matrix.ldraw_to_y_up())
        .collect();
    let mut keyed: HashMap<String, Vec<usize>> = HashMap::new();
    for (at, part) in parts.iter().enumerate() {
        keyed
            .entry(donor_key(&part.reference))
            .or_default()
            .push(at);
    }
    let mut redrawn: HashSet<usize> = HashSet::new();
    for path in 0..parts.len() {
        let Some(caps) = capped.get(&normalize_file_name(&parts[path].reference)) else {
            continue;
        };
        for places in caps {
            let drawn = places.iter().find_map(|place| {
                let pose = poses[path].then(&place.matrix);
                place
                    .keys
                    .iter()
                    .filter_map(|key| keyed.get(key))
                    .flat_map(|at| {
                        let (before, after) = at.split_at(at.partition_point(|&at| at < path));
                        after.iter().chain(before)
                    })
                    .find(|&at| same_place(&pose, &poses[*at]) && !redrawn.contains(at))
                    .map(|&at| (at, place.color))
            });
            let Some((at, color)) = drawn else {
                continue;
            };
            redrawn.insert(at);
            if color == INHERITED_COLOR {
                parts[path].color = parts[at].color;
            }
        }
    }
    parts
        .into_iter()
        .enumerate()
        .filter(|(at, _)| !redrawn.contains(at))
        .map(|(_, part)| part)
        .collect()
}

fn embedded_drawn(
    model: &Model,
    notes: &[String],
    parts: &[DrawnPart],
    source: Option<&SourceFile>,
    inline: &[String],
    colours: &Colours,
    ids: &LibraryIds,
) -> Result<Embedded, String> {
    let name = flat_name(&model.name);
    let mut lines: Vec<String> = vec![
        format!("0 {}", title_text(&name)),
        format!("0 Name: {name}"),
        FRAME_ORIGIN.to_owned(),
    ];
    for note in notes {
        lines.extend(comment_lines(note));
    }
    let carried = source.map_or_else(Vec::new, |source| source.custom_closure(inline));
    lines.extend(colours.definitions_for(parts.iter().map(|part| part.color)));
    let own: HashSet<&String> = inline.iter().collect();
    let mut parts = parts.to_vec();
    for part in &mut parts {
        part.reference = if own.contains(&part.reference) {
            part.reference.replace('/', "\\")
        } else {
            ids.reference(&part.reference)
        };
    }
    for part in without_redrawn_caps(parts, &carried) {
        lines.push(part_line(
            colours.code(part.color)?,
            &part.matrix,
            &part.reference,
        )?);
    }
    let mut sections = vec![Section {
        name,
        lines,
        unnamed: true,
        part: false,
    }];
    sections.extend(carried);
    Ok(classify(model, sections))
}

fn without_parts_folder(name: &str) -> &str {
    name.split_at_checked(LIBRARY_PART_DIRECTORY.len())
        .filter(|(folder, _)| normalize_reference(folder) == LIBRARY_PART_DIRECTORY)
        .map_or(name, |(_, file)| file)
}

fn renamed_line(line: &str, own: &str, claimed: &str, renames: &HashMap<String, String>) -> String {
    if let Some(reference) = line_reference(line) {
        return renames
            .get(&reference)
            .and_then(|renamed| match placed_part(line) {
                Some(part) => Some(format!(
                    "{}{}{}",
                    &line[..part.start],
                    without_parts_folder(renamed),
                    &line[part.end..]
                )),
                None => rereferenced_subfile_line(line, renamed),
            })
            .unwrap_or_else(|| line.to_owned());
    }
    if let Some(named) = name_meta_value(line) {
        if own != claimed && normalize_file_name(&named) == normalize_file_name(own) {
            return format!("0 Name: {claimed}");
        }
    }
    line.to_owned()
}

fn ensure_extension(name: &str, fallback: &str) -> String {
    let name = flat_name(name);
    let name = if name.is_empty() {
        fallback.to_owned()
    } else {
        name
    };
    let lower = name.to_ascii_lowercase();
    if [".ldr", ".dat", ".mpd"]
        .iter()
        .any(|extension| lower.ends_with(extension))
    {
        name
    } else {
        format!("{name}.ldr")
    }
}

const EDGE_COLOR: u32 = 24;
const SUBFILE_NUMBERS: usize = 12;
const SUBFILE_REFERENCE_TOKEN: usize = 14;
const PIECE_LINE_END: &str = "\n";

struct PieceSection {
    name: Option<String>,
    lines: Vec<String>,
}

pub(crate) fn carries_frame_origin<L: AsRef<str>>(lines: &[L]) -> bool {
    lines.iter().any(|line| {
        let mut tokens = line.as_ref().split_whitespace();
        tokens.next() == Some("0")
            && ["!BRR", "FRAME", "ORIGIN"]
                .iter()
                .all(|word| tokens.next() == Some(*word))
            && tokens.next().is_none()
    })
}

fn piece_sections(text: &str) -> Vec<PieceSection> {
    let mut sections: Vec<PieceSection> = Vec::new();
    for line in source_lines(text) {
        let name = file_meta_name(line);
        if name.is_some() || sections.is_empty() {
            sections.push(PieceSection {
                name,
                lines: Vec::new(),
            });
        }
        if let Some(section) = sections.last_mut() {
            section.lines.push(line.to_owned());
        }
    }
    sections
}

fn body_of(section: &PieceSection) -> &[String] {
    if section.name.is_some() {
        section.lines.get(1..).unwrap_or_default()
    } else {
        &section.lines
    }
}

fn raw_reference(line: &str) -> Option<&str> {
    let mut seen = 0;
    let mut in_token = false;
    for (at, character) in line.char_indices() {
        if character.is_whitespace() {
            in_token = false;
        } else if !in_token {
            in_token = true;
            if seen == SUBFILE_REFERENCE_TOKEN {
                return Some(line[at..].trim_end());
            }
            seen += 1;
        }
    }
    None
}

fn inherited_colour(child: u32, parent: u32) -> u32 {
    if child == INHERITED_COLOR {
        parent
    } else {
        child
    }
}

fn moved_geometry(line: &str, parent: &Affine, colour: u32) -> Result<String, String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let [kind, own, points @ ..] = tokens.as_slice() else {
        return Ok(line.to_owned());
    };
    let own_colour = parse_color(own).unwrap_or(INHERITED_COLOR);
    let own_colour = if own_colour == EDGE_COLOR {
        own_colour
    } else {
        inherited_colour(own_colour, colour)
    };
    let mut out = vec![(*kind).to_owned(), colour_text(own_colour)];
    for point in points.chunks(3) {
        let [x, y, z] = point else {
            return Ok(line.to_owned());
        };
        let (Ok(x), Ok(y), Ok(z)) = (x.parse::<f64>(), y.parse::<f64>(), z.parse::<f64>()) else {
            return Ok(line.to_owned());
        };
        for value in parent.apply([x, y, z]) {
            out.push(ldraw_number(value)?);
        }
    }
    Ok(out.join(" "))
}

fn moved_subfile(line: &str, parent: &Affine, colour: u32) -> Result<String, String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let Some(reference) = raw_reference(line) else {
        return Ok(line.to_owned());
    };
    let own = tokens
        .get(1)
        .and_then(|token| parse_color(token))
        .unwrap_or(INHERITED_COLOR);
    let own = inherited_colour(own, colour);
    if *parent == Affine::IDENTITY {
        let mut out: Vec<String> = tokens[..SUBFILE_REFERENCE_TOKEN]
            .iter()
            .map(|token| (*token).to_owned())
            .collect();
        if let Some(slot) = out.get_mut(1) {
            *slot = colour_text(own);
        }
        return Ok(format!("{} {reference}", out.join(" ")));
    }
    let numbers = tokens
        .iter()
        .skip(2)
        .take(SUBFILE_NUMBERS)
        .map(|token| token.parse::<f64>())
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| format!("{line} has no LDraw matrix"))?;
    let mut rotation = [0.0; 9];
    rotation.copy_from_slice(&numbers[3..]);
    let child = Affine::from_ldraw([numbers[0], numbers[1], numbers[2]], rotation);
    let m = parent.then(&child).m;
    let written = [
        m[3], m[7], m[11], m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10],
    ]
    .into_iter()
    .map(ldraw_number)
    .collect::<Result<Vec<_>, _>>()?;
    Ok(format!(
        "1 {} {} {reference}",
        colour_text(own),
        written.join(" ")
    ))
}

fn subfile_matrix(line: &str) -> Option<(Affine, u32, String)> {
    match parse(line).lines.as_slice() {
        [Line::Subfile {
            color,
            matrix,
            reference,
            ..
        }] => Some((*matrix, *color, reference.clone())),
        _ => None,
    }
}

pub(crate) fn draws_line(line: &str) -> bool {
    matches!(
        line.split_whitespace().next(),
        Some("1" | "2" | "3" | "4" | "5")
    )
}

struct PieceFrames<'a> {
    sections: &'a [PieceSection],
    index: HashMap<String, usize>,
}

impl PieceFrames<'_> {
    fn framed(&self, reference: &str) -> Option<usize> {
        let at = *self.index.get(reference)?;
        let section = &self.sections[at];
        let name = section.name.as_deref()?;
        (!is_part_section(name) && carries_frame_origin(body_of(section))).then_some(at)
    }

    fn lifted_lines(
        &self,
        lines: &[String],
        parent: &Affine,
        colour: u32,
        path: &mut Vec<usize>,
    ) -> Result<Vec<String>, String> {
        let mut out = Vec::new();
        for line in lines {
            let child = subfile_matrix(line)
                .and_then(|(matrix, own, reference)| Some((matrix, own, self.framed(&reference)?)));
            match child {
                Some((matrix, own, child)) if !path.contains(&child) => {
                    path.push(child);
                    out.extend(self.lifted_lines(
                        body_of(&self.sections[child]),
                        &parent.then(&matrix),
                        inherited_colour(own, colour),
                        path,
                    )?);
                    path.pop();
                }
                _ => match line.split_whitespace().next() {
                    Some("1") => out.push(moved_subfile(line, parent, colour)?),
                    Some("2" | "3" | "4" | "5") => out.push(moved_geometry(line, parent, colour)?),
                    _ if line.split_whitespace().nth(1) == Some("!COLOUR") => {
                        out.push(line.clone())
                    }
                    _ => {}
                },
            }
        }
        Ok(out)
    }
}

pub fn lift_layout_frames(text: &str) -> Result<String, String> {
    let sections = piece_sections(text);
    let Some(main) = sections.first() else {
        return Ok(text.to_owned());
    };
    let mut index = HashMap::new();
    for (at, section) in sections.iter().enumerate().skip(1) {
        if let Some(name) = &section.name {
            index.entry(normalize_file_name(name)).or_insert(at);
        }
    }
    let frames = PieceFrames {
        sections: &sections,
        index,
    };
    let body = body_of(main);
    let drawing: Vec<&String> = body.iter().filter(|line| draws_line(line)).collect();
    let only_framed = match drawing.as_slice() {
        [only] => subfile_matrix(only).and_then(|(_, _, reference)| frames.framed(&reference)),
        _ => None,
    };
    let main_framed = carries_frame_origin(body);
    if only_framed.is_none() && !main_framed {
        return Ok(text.to_owned());
    }
    let mut out: Vec<String> = Vec::new();
    if let Some(name) = &main.name {
        out.push(format!("0 FILE {name}"));
    }
    if !main_framed {
        out.push(FRAME_ORIGIN.to_owned());
    }
    let mut path: Vec<usize> = Vec::new();
    for line in body {
        if draws_line(line) {
            out.extend(frames.lifted_lines(
                std::slice::from_ref(line),
                &Affine::IDENTITY,
                INHERITED_COLOR,
                &mut path,
            )?);
        } else {
            out.push(line.clone());
        }
    }
    for section in sections.iter().skip(1) {
        out.extend(section.lines.iter().cloned());
    }
    Ok(out.join(PIECE_LINE_END))
}

pub fn write_layout(layout: &LayoutFile, library: &[String]) -> Result<String, String> {
    let colours = Colours::of(layout)?;
    let ids = LibraryIds::of(layout, library);
    let mut models: BTreeMap<&str, &Model> = BTreeMap::new();
    for model in &layout.models {
        if let Some(known) = models.insert(model.key.as_str(), model) {
            if known != model {
                return Err(format!("two different models share the key {}", model.key));
            }
        }
    }
    let mut sources: HashMap<&str, SourceFile> = HashMap::new();
    for model in models.values() {
        if let ModelBody::Drawn {
            source: Some(source),
            inline,
            ..
        } = &model.body
        {
            if !inline.is_empty() {
                sources
                    .entry(source)
                    .or_insert_with(|| SourceFile::read(source));
            }
        }
    }
    let embedded = models
        .values()
        .map(|model| match &model.body {
            ModelBody::Original { text } => embedded_original(model, text),
            ModelBody::Drawn {
                notes,
                parts,
                source,
                inline,
            } => embedded_drawn(
                model,
                notes,
                parts,
                source.as_deref().and_then(|source| sources.get(source)),
                inline,
                &colours,
                &ids,
            ),
        })
        .collect::<Result<Vec<_>, _>>()?;

    let mut names = Names::default();
    for group in &layout.groups {
        for placement in &group.placements {
            if let Target::Part(reference) = &placement.target {
                names.reserve(&ids.reference(reference));
            }
        }
    }
    for model in &embedded {
        for outside in &model.outside {
            names.reserve(outside);
        }
    }

    let main = names.claim(&ensure_extension(&layout.name, "World"), Some(LAYOUT_TAG));
    let groups = layout
        .groups
        .iter()
        .map(|group| names.claim(&ensure_extension(&group.name, "Layout"), Some(LAYOUT_TAG)))
        .collect::<Vec<_>>();

    let mut mains: HashMap<&str, String> = HashMap::new();
    let mut model_lines: Vec<String> = Vec::new();
    for model in &embedded {
        let claimed = model
            .sections
            .iter()
            .map(|section| {
                let name = ensure_extension(&section.name, "model");
                if is_part_section(&name) {
                    names.claim_isolated(&name)
                } else {
                    names.claim(&name, (!section.part).then_some(model.tag.as_str()))
                }
            })
            .collect::<Vec<_>>();
        let mut renames: HashMap<String, String> = HashMap::new();
        for (section, claimed) in model.sections.iter().zip(&claimed) {
            if section.unnamed {
                continue;
            }
            let name = normalize_file_name(&section.name);
            if section.name == *claimed {
                renames.remove(&name);
            } else {
                renames.insert(name, claimed.clone());
            }
        }
        mains.insert(
            model.key.as_str(),
            claimed.first().cloned().unwrap_or_default(),
        );
        for (section, name) in model.sections.iter().zip(&claimed) {
            model_lines.push(format!("0 FILE {name}"));
            if renames.is_empty() {
                model_lines.extend(section.lines.iter().cloned());
            } else {
                model_lines.extend(
                    section
                        .lines
                        .iter()
                        .map(|line| renamed_line(line, &section.name, name, &renames)),
                );
            }
        }
    }

    let mut lines = header(&main, &layout.title);
    for note in &layout.notes {
        lines.extend(comment_lines(note));
    }
    for group in &groups {
        lines.push(part_line(INHERITED_COLOR, &Affine::IDENTITY, group)?);
    }
    for (group, name) in layout.groups.iter().zip(&groups) {
        lines.extend(header(name, &group.name));
        for note in &group.notes {
            lines.extend(comment_lines(note));
        }
        lines.extend(
            colours.definitions_for(group.placements.iter().map(|placement| placement.color)),
        );
        for placement in &group.placements {
            let reference = match &placement.target {
                Target::Part(reference) => ids.reference(reference),
                Target::Model(key) => mains
                    .get(key.as_str())
                    .cloned()
                    .ok_or_else(|| format!("no model {key} is in this layout"))?,
            };
            lines.push(part_line(
                colours.code(placement.color)?,
                &y_up_matrix(&placement.pose)?,
                &reference,
            )?);
        }
    }
    lines.extend(model_lines);
    let mut text = lines.join(LINE_END);
    text.push_str(LINE_END);
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ldcad_path::FlexibleDonors;
    use crate::model::{
        bake_model, bake_model_with, mpd_sections, official_reference, path_sources, BakeOptions,
    };

    const AT_ORIGIN: LatticePose = LatticePose {
        x: 0.0,
        z: 0.0,
        y_plates: 0.0,
        turn: 0,
        shift: [0.0; 3],
    };
    const BRICK: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
    const PLATE: &str = "1 2 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat";
    const TILE: &str = "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10";
    const SEGMENT: &str = "4 16 -4 0 0 4 0 0 4 20 0 -4 20 0";
    const HOSE: &str = "0 !LDCAD CONTENT [type=path] [looped=false]
0 !LDCAD PATH_POINT [type=normal] [posOri=0 0 0 1 0 0 0 1 0 0 0 1]
0 !LDCAD PATH_POINT [type=normal] [posOri=0 60 0 1 0 0 0 1 0 0 0 1]";

    fn original(name: &str, text: &str) -> Model {
        Model {
            key: name.to_owned(),
            name: name.to_owned(),
            body: ModelBody::Original {
                text: text.to_owned(),
            },
        }
    }

    fn cut_from(name: &str, source: &str) -> Model {
        let mut inline: Vec<String> = Vec::new();
        let parts = bake_model(source)
            .unwrap()
            .instances
            .into_iter()
            .map(|instance| {
                inline.extend(instance.inline.clone());
                DrawnPart {
                    color: instance.color,
                    reference: instance.inline.unwrap_or(instance.part),
                    matrix: instance.matrix,
                }
            })
            .collect();
        Model {
            key: name.to_owned(),
            name: name.to_owned(),
            body: ModelBody::Drawn {
                notes: vec!["Taken from my file.".to_owned()],
                parts,
                source: Some(source.to_owned()),
                inline,
            },
        }
    }

    fn laid_out(layer: &str, models: Vec<Model>, shift: Vec3) -> LayoutFile {
        LayoutFile {
            name: "yard.ldr".to_owned(),
            title: "Yard".to_owned(),
            notes: Vec::new(),
            groups: vec![Group {
                name: layer.to_owned(),
                notes: Vec::new(),
                placements: models
                    .iter()
                    .map(|model| Placement {
                        color: INHERITED_COLOR,
                        target: Target::Model(model.key.clone()),
                        pose: Pose::Lattice(LatticePose { shift, ..AT_ORIGIN }),
                    })
                    .collect(),
            }],
            models,
            colours: Vec::new(),
        }
    }

    fn exported_with(models: Vec<Model>) -> String {
        write_layout(&laid_out("Ground.ldr", models, [0.0; 3]), &[]).unwrap()
    }

    fn drawing_of(name: &str, files: &HashMap<String, String>) -> String {
        let Some(body) = files.get(name) else {
            return official_reference(name);
        };
        parse(body)
            .lines
            .into_iter()
            .map(|line| match line {
                Line::Subfile {
                    color,
                    matrix,
                    reference,
                    ..
                } => format!("({color} {:?} {})", matrix.m, drawing_of(&reference, files)),
                other => format!("{other:?}"),
            })
            .collect()
    }

    fn drawn_by(text: &str) -> Vec<(String, u32, [f64; 12])> {
        let mut files = mpd_sections(text);
        files.extend(path_sources(text, &FlexibleDonors::default()));
        bake_model(text)
            .unwrap_or_else(|error| panic!("{error}\n{text}"))
            .instances
            .into_iter()
            .map(|instance| {
                let drawn = instance
                    .inline
                    .map_or(instance.part, |inline| drawing_of(&inline, &files));
                (drawn, instance.color, instance.matrix.m)
            })
            .collect()
    }

    fn assert_reopens(models: Vec<(Model, &str)>) {
        let expected: Vec<_> = models.iter().flat_map(|(_, text)| drawn_by(text)).collect();
        let text = exported_with(models.into_iter().map(|(model, _)| model).collect());
        assert_eq!(drawn_by(&text), expected, "{text}");
    }

    #[test]
    fn a_part_kept_in_a_parts_folder_is_found_by_the_name_without_it() {
        let shed = format!(
            "0 FILE shed.ldr\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 door.dat\n\
             1 1 0 0 0 1 0 0 0 1 0 0 0 1 parts\\wall.ldr\n\
             0 FILE parts\\door.dat\n{TILE}\n0 FILE wall.ldr\n{BRICK}\n"
        );
        let barn = format!(
            "0 FILE barn.ldr\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 wall.ldr\n\
             0 FILE parts\\wall.ldr\n{PLATE}\n"
        );
        assert_reopens(vec![
            (original("shed.ldr", &shed), &shed),
            (original("barn.ldr", &barn), &barn),
            (cut_from("door.ldr", &shed), &shed),
        ]);
    }

    #[test]
    fn the_last_of_two_parts_with_one_name_is_drawn_as_the_reader_draws_it() {
        for (placed, first, last) in [
            ("door.dat", "door.dat", "Door.dat"),
            ("2 - door.dat", "2 - door.dat", "2 - door.dat"),
        ] {
            let shed = format!(
                "0 FILE shed.ldr\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 {placed}\n\
                 0 FILE {first}\n{TILE}\n0 FILE {last}\n{TILE}\n{TILE}\n"
            );
            assert_reopens(vec![
                (original("shed.ldr", &shed), &shed),
                (cut_from("door.ldr", &shed), &shed),
            ]);
            assert_reopens(vec![(original("shed.ldr", &shed), &shed)]);
        }
    }

    #[test]
    fn a_file_named_like_a_part_it_places_does_not_place_itself() {
        let shed =
            format!("0 My shed\n0 Name: shed.ldr\n{BRICK}\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 shed.ldr\n");
        assert_reopens(vec![
            (original("shed.ldr", &shed), &shed),
            (cut_from("Shed.ldr", &shed), &shed),
        ]);
        let brick = format!("0 My brick\n{BRICK}\n");
        assert_reopens(vec![(original("3001.dat", &brick), &brick)]);
    }

    #[test]
    fn a_cut_piece_labelled_with_a_word_the_format_uses_keeps_its_bricks() {
        let office = format!("0 FILE office.ldr\n{BRICK}\n{PLATE}\n");
        for label in ["File cabinet (Office).ldr", "NoFile box (Office).ldr"] {
            assert_reopens(vec![(cut_from(label, &office), &office)]);
        }
    }

    #[test]
    fn a_cut_piece_draws_the_end_cap_of_a_hose_once() {
        let caps = "0 !LDCAD PATH_CAP [group=start] [color=16] [posOri=0 0 0 1 0 0 0 1 0 0 0 1] [part=3005.dat]
0 !LDCAD PATH_CAP [group=end] [color=14] [posOri=0 60 0 1 0 0 0 1 0 0 0 1] [part=3005.dat]";
        let generated = "0 !LDCAD GENERATED [generator=LDCad 1.6c]
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat";
        let crane = format!(
            "0 FILE crane.ldr\n{BRICK}\n1 1 40 0 0 0 0 1 0 1 0 -1 0 0 hose.ldr\n1 7 40 0 0 0 0 1 0 1 0 -1 0 0 3005.dat
0 FILE hose.ldr\n{HOSE}\n0 !LDCAD PATH_SKIN [donCol=2] [donPart=seg.dat]\n{caps}\n{generated}\n{TILE}"
        );
        let own_brick_first = crane.replacen(BRICK, "1 7 40 0 0 0 0 1 0 1 0 -1 0 0 3005.dat", 1);
        let other_part_at_the_cap = crane.replacen(generated, BRICK, 1);
        for crane in [crane, own_brick_first, other_part_at_the_cap] {
            assert_eq!(drawn_by(&crane).len(), 5);
            assert_reopens(vec![(cut_from("crane.ldr", &crane), &crane)]);
        }
    }

    #[test]
    fn a_cut_piece_keeps_a_part_beside_a_hose_with_too_many_caps() {
        let cap = "0 !LDCAD PATH_CAP [part=3005.dat] [posOri=0 0 0 1 0 0 0 1 0 0 0 1]\n";
        let crane = format!(
            "0 FILE crane.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 hose.ldr\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat
0 FILE hose.ldr\n{HOSE}\n0 !LDCAD PATH_SKIN [donPart=seg.dat]\n{}0 !LDCAD GENERATED [generator=LDCad 1.6c]\n{TILE}",
            cap.repeat(crate::ldcad_path::MAX_PATH_CAPS + 1)
        );
        assert_eq!(drawn_by(&crane).len(), 2);
        assert_reopens(vec![(cut_from("crane.ldr", &crane), &crane)]);
    }

    #[test]
    fn a_hose_keeps_the_parts_its_file_draws_it_with() {
        for folder in ["", "Parts\\"] {
            let boat = format!(
                "0 FILE boat.ldr\n{BRICK}\n1 1 40 0 0 1 0 0 0 1 0 0 0 1 hose.ldr
0 FILE hose.ldr\n{HOSE}\n0 !LDCAD PATH_SKIN [donPart=My seg.dat] [donCol=2] [donYSize=100%]
0 !LDCAD PATH_CAP [group=end] [posOri=0 60 0 1 0 0 0 1 0 0 0 1] [part=end.dat]
0 FILE {folder}My seg.dat\n{SEGMENT}\n0 FILE {folder}end.dat\n{TILE}"
            );
            let hose = drawn_by(&boat);
            assert_eq!(hose.len(), 3);
            assert!(hose[1].0.contains("Quad") && hose[2].0.contains("Quad"));
            assert_reopens(vec![(original("boat.ldr", &boat), &boat)]);
            assert_reopens(vec![(cut_from("boat.ldr", &boat), &boat)]);
        }
    }

    #[test]
    fn a_shape_from_the_primitive_folder_is_placed_by_its_own_name() {
        let turret = Model {
            key: "turret".to_owned(),
            name: "turret.ldr".to_owned(),
            body: ModelBody::Drawn {
                notes: Vec::new(),
                parts: ["ldraw:stud", "ldraw:48-4-4cyli", "p/box.dat"]
                    .map(|reference| DrawnPart {
                        color: 4,
                        reference: reference.to_owned(),
                        matrix: Affine::IDENTITY,
                    })
                    .to_vec(),
                source: Some("1 4 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat".to_owned()),
                inline: Vec::new(),
            },
        };
        let library = ["p/stud.dat", "p/48/4-4cyli.dat"].map(str::to_owned);
        let layout = laid_out("Ground.ldr", vec![turret], [0.0; 3]);
        let placed: Vec<String> = bake_model(&write_layout(&layout, &library).unwrap())
            .unwrap()
            .instances
            .into_iter()
            .map(|instance| instance.part)
            .collect();
        assert_eq!(placed, ["stud.dat", "48/4-4cyli.dat", "box.dat"]);
        let tank = format!(
            "0 FILE tank.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 p\\ring.dat\n0 FILE p\\ring.dat\n{TILE}"
        );
        assert_reopens(vec![(cut_from("tank.ldr", &tank), &tank)]);
        let van = format!(
            "0 FILE van.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 own\\door.ldr\n0 FILE own\\door.ldr\n{TILE}"
        );
        let text = exported_with(vec![cut_from("van.ldr", &van)]);
        assert_eq!(text.matches(" own\\door.ldr").count(), 2, "{text}");
    }

    #[test]
    fn a_hose_that_is_a_file_of_its_own_is_kept_by_a_cut_piece() {
        for file in ["hose.ldr", "hose.dat"] {
            let hose = format!(
                "0 FILE {file}\n{HOSE}\n0 !LDCAD PATH_SKIN [donPart=seg.dat]
0 !LDCAD PATH_CAP [group=end] [posOri=0 60 0 1 0 0 0 1 0 0 0 1] [part=3005.dat]
1 16 0 60 0 1 0 0 0 1 0 0 0 1 3005.dat
0 FILE seg.dat\n{SEGMENT}"
            );
            assert_eq!(drawn_by(&hose).len(), 2, "{hose}");
            assert_reopens(vec![(cut_from("piece.ldr", &hose), &hose)]);
            assert_reopens(vec![(original("piece.ldr", &hose), &hose)]);
        }
    }

    #[test]
    fn a_reopened_layout_leaves_every_piece_at_the_fraction_of_an_ldu_it_was_exported_at() {
        let poses = |text: &str| -> Vec<[f64; 12]> {
            let options = BakeOptions {
                omr_authoring_identification: true,
                ..BakeOptions::default()
            };
            let baked = bake_model_with(text, options).unwrap();
            baked.instances.iter().map(|part| part.matrix.m).collect()
        };
        let seat = format!(
            "0 FILE seat.ldr\n0 !BRR FRAME ORIGIN\n1 16 0.27 0 1.2 1 0 0 0 1 0 0 0 1 legs.ldr\n0 FILE legs.ldr\n{BRICK}"
        );
        let tilted = "0 FILE ramp.ldr\n1 16 0 0 0 0.8 0 0.6 0 1 0 -0.6 0 0.8 car.ldr
0 FILE car.ldr\n1 4 10.3 0 20.1 0.8 0 -0.6 0 1 0 0.6 0 0.8 3001.dat";
        let shift = [0.27, -0.08, -0.3];
        let models = vec![original("seat.ldr", &seat), cut_from("ramp.ldr", tilted)];
        let layout = laid_out("Ground.ldr", models, shift);
        let laid = lattice_matrix(&LatticePose { shift, ..AT_ORIGIN }).unwrap();
        let expected: Vec<[f64; 12]> = [seat.as_str(), tilted]
            .into_iter()
            .flat_map(poses)
            .map(|m| laid.then(&Affine { m }).m)
            .collect();
        assert_eq!(poses(&write_layout(&layout, &[]).unwrap()), expected);
    }

    #[test]
    fn a_part_of_two_models_with_one_name_keeps_that_name_in_both() {
        let hose = |shape: &str| {
            format!("0 !LDRAW_ORG Model\n{HOSE}\n0 !LDCAD PATH_SKIN [donPart=seg.dat]\n0 !LDCAD GENERATED\n{shape}")
        };
        let car = |shape: &str| {
            format!("0 FILE car.ldr\n{BRICK}\n1 4 0 0 40 1 0 0 0 1 0 0 0 1 bonnet.ldr\n0 FILE bonnet.ldr\n{shape}")
        };
        for (first, second, part) in [
            (car(TILE), car(SEGMENT), "bonnet.ldr"),
            (car(&hose(TILE)), car(&hose(SEGMENT)), "bonnet.ldr"),
            (hose(TILE), hose(SEGMENT), "mine.ldr"),
        ] {
            let models = [("a", &first), ("b", &second)].map(|(key, text)| Model {
                key: key.to_owned(),
                ..original("mine.ldr", text)
            });
            let text = exported_with(models.into());
            let customs: Vec<String> = bake_model(&text)
                .unwrap()
                .instances
                .into_iter()
                .filter(|instance| instance.inline.is_some())
                .map(|instance| instance.part)
                .collect();
            assert_eq!(customs, [part, part]);
            assert_eq!(
                drawn_by(&text),
                [drawn_by(&first), drawn_by(&second)].concat()
            );
        }
    }

    #[test]
    fn pieces_cut_from_one_file_each_carry_only_the_parts_they_draw() {
        let market = format!(
            "0 FILE market.ldr\n1 1 0 0 0 1 0 0 0 1 0 0 0 1 sign.dat\n1 1 80 0 0 1 0 0 0 1 0 0 0 1 door.dat\n\
             0 FILE sign.dat\n{TILE}\n0 FILE door.dat\n{SEGMENT}\n0 FILE unused.dat\n{TILE}\n"
        );
        let pieces = ["sign.dat", "door.dat"].map(|kept| {
            let mut piece = cut_from(&format!("{kept} stall.ldr"), &market);
            if let ModelBody::Drawn { parts, inline, .. } = &mut piece.body {
                parts.retain(|part| part.reference == kept);
                inline.retain(|name| name == kept);
            }
            piece
        });
        let text = exported_with(pieces.into());
        assert_eq!(drawn_by(&text), drawn_by(&market));
        assert_eq!(text.matches("0 FILE").count(), 6, "{text}");
    }

    #[test]
    fn parts_of_one_name_are_numbered_in_order_past_the_numbers_in_use() {
        let house = |placed: &str, own: &str| {
            let line = format!("1 1 0 0 0 1 0 0 0 1 0 0 0 1 {placed}");
            format!("0 FILE house.ldr\n{BRICK}\n{line}\n0 FILE {own}\n{TILE}\n")
        };
        let models = [
            ("a", house("door.dat", "door.dat")),
            ("b", house("Door.dat", "Door.dat")),
            ("c", house("3 - door.dat", "unused.ldr")),
            ("d", house("7 - door.dat", "7 - door.dat")),
            ("e", house("door.dat", "door.dat")),
        ]
        .map(|(key, text)| original(key, &text));
        let text = exported_with(models.into());
        let files: Vec<String> = text.lines().filter_map(file_meta_name).collect();
        assert_eq!(
            files[2..],
            [
                "house.ldr",
                "1 - door.dat",
                "b-house.ldr",
                "2 - Door.dat",
                "c-house.ldr",
                "unused.ldr",
                "d-house.ldr",
                "4 - door.dat",
                "e-house.ldr",
                "5 - door.dat",
            ]
        );
    }

    #[test]
    fn colours_of_one_name_are_numbered_in_order_past_the_names_in_use() {
        let mut layout = laid_out("Ground.ldr", Vec::new(), [0.0; 3]);
        for (code, name) in (100..).zip(["Mine", "Mine", "Mine_2", "Mine", "Mine"]) {
            layout.colours.push(DefinedColour {
                code,
                name: name.to_owned(),
                rgb: [1, 2, 3],
                alpha: OPAQUE,
                edge: [0; 3],
                finish: None,
                luminance: None,
                material: None,
            });
            layout.groups[0].placements.push(Placement {
                color: code,
                target: Target::Part("parts/3001.dat".to_owned()),
                pose: Pose::Lattice(AT_ORIGIN),
            });
        }
        let text = write_layout(&layout, &[]).unwrap();
        let names: Vec<&str> = text
            .lines()
            .filter_map(|line| line.strip_prefix("0 !COLOUR ")?.split(' ').next())
            .collect();
        assert_eq!(names, ["Mine", "Mine_1", "Mine_2", "Mine_3", "Mine_4"]);
    }

    #[test]
    fn a_layer_named_like_a_parts_folder_is_lifted_as_any_other() {
        let shed = original("shed.ldr", &format!("0 FILE shed.ldr\n{BRICK}\n"));
        let layout = laid_out("Parts/Spares.ldr", vec![shed], [0.0; 3]);
        let lifted = lift_layout_frames(&write_layout(&layout, &[]).unwrap()).unwrap();
        let main = lifted.split("0 FILE").nth(1).unwrap();
        assert!(main.contains(" shed.ldr"), "{lifted}");
    }

    fn exported(name: &str, text: &str) -> String {
        let layout = LayoutFile {
            name: "world".to_owned(),
            title: "World".to_owned(),
            notes: Vec::new(),
            groups: vec![Group {
                name: "Layer".to_owned(),
                notes: Vec::new(),
                placements: vec![Placement {
                    color: INHERITED_COLOR,
                    target: Target::Model("file:0".to_owned()),
                    pose: Pose::Lattice(LatticePose {
                        x: 0.0,
                        z: 0.0,
                        y_plates: 0.0,
                        turn: 0,
                        shift: [0.0; 3],
                    }),
                }],
            }],
            models: vec![Model {
                key: "file:0".to_owned(),
                name: name.to_owned(),
                body: ModelBody::Original {
                    text: text.to_owned(),
                },
            }],
            colours: Vec::new(),
        };
        write_layout(&layout, &["parts/3001.dat".to_owned()]).unwrap()
    }

    #[test]
    fn an_exported_model_that_draws_shapes_or_is_named_as_a_part_keeps_its_parts() {
        let brick = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let decal = "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";
        for (name, text) in [
            ("shed.ldr", format!("0 Shed\n{brick}{decal}")),
            ("shed.dat", format!("0 FILE shed.dat\n0 Shed\n{brick}")),
            ("shed.dat", format!("0 Shed\n{brick}")),
            (
                "shed.dat",
                format!(
                    "0 FILE shed.dat\n0 Shed\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 inner.dat\n0 FILE inner.dat\n0 Inner\n{brick}"
                ),
            ),
            (
                "shed.mpd",
                format!("0 FILE shed.ldr\n0 !LDRAW_ORG Unofficial_Part\n{brick}{decal}"),
            ),
        ] {
            let file = exported(name, &text);
            let parts: Vec<_> = bake_model(&file)
                .unwrap()
                .instances
                .into_iter()
                .map(|instance| (instance.part, instance.inline))
                .collect();
            assert_eq!(parts, [("3001.dat".to_owned(), None)], "{file}");
        }
    }

    #[test]
    fn an_exported_model_already_read_as_one_keeps_every_line_as_written() {
        let text = "0 Shed\n0 !LDRAW_ORG Unofficial_Model\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";
        let file = exported("shed.ldr", text);
        assert!(file.ends_with(&text.replace('\n', "\r\n")), "{file}");
    }

    #[test]
    fn a_framed_layer_and_the_framed_models_in_it_become_the_pieces_main_file() {
        let piece = [
            "0 FILE yard.ldr",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 Upper.ldr",
            "0 FILE Upper.ldr",
            "0 !BRR FRAME ORIGIN",
            "1 16 100 0 -40 0 0 -1 0 1 0 1 0 0 my-frame.ldr",
            "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 plain.ldr",
            "0 FILE my-frame.ldr",
            "0 !BRR FRAME ORIGIN",
            "1 2 0.25 0 0.2 1 0 0 0 1 0 0 0 1 3001.dat",
            "0 FILE plain.ldr",
            "1 16 0.1 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        ]
        .join("\n");
        let lifted = lift_layout_frames(&piece).unwrap();
        let main: Vec<&str> = lifted.lines().take(4).collect();
        assert_eq!(
            main,
            [
                "0 FILE yard.ldr",
                "0 !BRR FRAME ORIGIN",
                "1 2 99.8 0 -39.75 0 0 -1 0 1 0 1 0 0 3001.dat",
                "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 plain.ldr",
            ]
        );
        assert!(lifted.contains("0 FILE plain.ldr\n1 16 0.1 0 0 1 0 0 0 1 0 0 0 1 3001.dat"));
    }

    #[test]
    fn a_piece_without_frames_is_left_as_it_was() {
        let piece = "0 FILE yard.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 Upper.ldr\n0 FILE Upper.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        assert_eq!(lift_layout_frames(piece).unwrap(), piece);
    }

    #[test]
    fn exported_legacy_models_keep_their_submodels_beside_ordinary_custom_parts() {
        let legacy = "0 preamble\n0 FILE building.dat\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 wing.dat\n1 4 80 0 0 1 0 0 0 1 0 0 0 1 decal.dat\n0 FILE wing.dat\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat\n0 NOFILE\n0 FILE decal.dat\n4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";
        let ordinary = "0 FILE ordinary.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 custom.dat\n0 FILE custom.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 4-4cyli.dat\n";
        let pose = || {
            Pose::Lattice(LatticePose {
                x: 0.0,
                z: 0.0,
                y_plates: 0.0,
                turn: 0,
                shift: [0.0; 3],
            })
        };
        let models: Vec<Model> = [("legacy", legacy), ("ordinary", ordinary)]
            .into_iter()
            .map(|(key, text)| Model {
                key: key.into(),
                name: format!("{key}.mpd"),
                body: ModelBody::Original { text: text.into() },
            })
            .collect();
        let layout = LayoutFile {
            name: "World.ldr".into(),
            title: "World".into(),
            notes: vec![],
            groups: vec![Group {
                name: "Layer.ldr".into(),
                notes: vec![],
                placements: models
                    .iter()
                    .map(|model| Placement {
                        color: 16,
                        target: Target::Model(model.key.clone()),
                        pose: pose(),
                    })
                    .collect(),
            }],
            models,
            colours: vec![],
        };
        let exported = write_layout(&layout, &[]).unwrap();
        let baked = crate::model::bake_model(&exported).unwrap();
        let parts: Vec<(&str, bool)> = baked
            .instances
            .iter()
            .map(|instance| (instance.part.as_str(), instance.inline.is_some()))
            .collect();
        assert_eq!(
            parts,
            [
                ("3001.dat", false),
                ("3003.dat", false),
                ("decal.dat", true),
                ("custom.dat", true),
            ]
        );
    }

    #[test]
    fn carried_custom_parts_keep_the_colours_of_their_parent_models() {
        let source = [
            "0 FILE figure.ldr",
            "0 !COLOUR Root_Orange CODE 500 VALUE #E8761B EDGE #333333",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 body.ldr",
            "0 FILE body.ldr",
            "0 !COLOUR Body_Green CODE 500 VALUE #237841 EDGE #333333",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 badge.dat",
            "0 FILE badge.dat",
            "0 Badge",
            "3 500 0 0 0 10 0 0 0 10 0",
            "0 FILE unused.ldr",
            "0 !COLOUR Unused CODE 600 VALUE #000000 EDGE #000000",
        ]
        .join("\n");
        let carried = SourceFile::read(&source).custom_closure(&["badge.dat".to_owned()]);
        assert_eq!(
            carried[0].lines,
            [
                "0 Badge",
                "0 !COLOUR Body_Green CODE 500 VALUE #237841 EDGE #333333",
                "3 500 0 0 0 10 0 0 0 10 0",
            ]
        );
    }
}
