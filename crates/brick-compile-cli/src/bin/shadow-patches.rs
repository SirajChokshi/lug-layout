use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_compile::moves::moved_target;
use brick_compile_cli::{
    library_parts, patch_path, read_section_vocabulary, verified_patch_paths, DirectoryLibrary,
    LazyLibrary,
};
use brick_connect::{
    mating_faces, same_connector, Bounding, Caps, Connector, Gender, GenericMatch, MatingFace,
    SectionShape, Shape, Source, Status, NO_PIECE,
};
use brick_extract::bands::{end_faces, outward_round_bands, EndFace};
use brick_extract::bore::{bore_sections, BoreAxis, BoreSection, BoreShape};
use brick_extract::ends::{cylinder_ends, read_end, Reading};
use brick_extract::grouped_balls::grouped_sphere;
use brick_extract::seats::{seat_boxes, seat_surface};
use brick_extract::spheres::{shell_at, shells, Shell};
use brick_extract::technic::is_circular_primitive;
use brick_extract::{
    faces_path, parse_metas, published_faces, ConnectorExtractor, DrawnReceptor, Extraction,
    GeometryCopy, IncludeRefusal, InferredFeatures, Meta, Openness, PrimitiveConnectors,
    PrimitiveTable, PublishedFace, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::flatten::{Flattener, Triangle};
use brick_ldraw::ldraw::{parse, Line};
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_ldraw::pieces::PieceNumbering;
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::{identifies, sixteenth, IDENTIFY_LDU};
use brick_math::units::SIXTEENTHS_PER_LDU;
use serde_json::{json, Value};

const PATCH_FOLDERS: [&str; 2] = ["parts", "p"];
const WIDEST_BAND_END_FACES: &str = "widestOutwardRoundBandEndFaces";
const MEASURED_SECTIONS: &str = "measuredSections";
const UNGROUPED_TWIN: &str = "ungroupedTwin";
const MEASURED_CAPS: &str = "measuredCaps";
const MEASURED_GENDER: &str = "measuredGender";
const MEASURED_POSITION: &str = "measuredPosition";
const DRAWN_RECEPTORS: &str = "drawnReceptors";
const MEASURED_SPHERES: &str = "measuredSpheres";
const OPEN_SLOTS: &str = "openSlots";
const CORNER_POCKETS: &str = "cornerPockets";
const AXLE_BANDS: &str = "axleBands";
const SAME_SEATS: &str = "sameSeats";
const PRINT_MARK: char = 'p';
const REFUSALS: &str = "refusals";
const PART_FOLDER: &str = "parts";
const PART_EXTENSION: &str = ".dat";
const MALE_GENDER_KEY: &str = "[gender=M]";
const FEMALE_GENDER_KEY: &str = "[gender=F]";
const CAPS_KEY: &str = "[caps=";
const GROUP_KEY: &str = " [group=";
const SNAP_PREFIX: &str = "0 !LDCAD SNAP_";
const CLEAR_PREFIX: &str = "0 !LDCAD SNAP_CLEAR";
const SECS_KEY: &str = "[secs=";
const POS_KEY: &str = "[pos=";
const AXIS_NAMES: [&str; 3] = ["x", "y", "z"];
const SECTION_GAP: &str = "   ";
const LDRAW_LIBRARY: &str = "ldraw-library";
const DECIMALS: usize = 4;
const VERIFIED: &str = "verified";
const UNVERIFIED: &str = "unverified";

enum Feature {
    CouplingFaces { id: String, group: String },
    MeasuredSections { snap: usize, twin: bool },
    MeasuredCaps { snap: usize },
    MeasuredGender { snap: usize },
    MeasuredPosition { snap: usize },
    DrawnReceptors,
    OpenSlots,
    CornerPockets,
    AxleBands,
    MeasuredSpheres,
    SameSeats { from: String },
}

struct DeclaredSphere {
    part: String,
    line: String,
    group: String,
    radius: f64,
    matching: Option<GenericMatch>,
}

struct SpherePatch {
    title: String,
    spheres: Vec<(Shell, usize, String)>,
    reported: Vec<Shell>,
    text: String,
}

type Extractor<'a> = ConnectorExtractor<'a, LazyLibrary, LazyLibrary>;

struct DrawnPatch {
    title: String,
    receptors: Vec<DrawnReceptor>,
    text: String,
}

struct Entry {
    part: String,
    feature: Feature,
    status: String,
    added: String,
}

struct Sections {
    title: String,
    replaced: String,
    measured: Vec<BoreSection>,
    twin: bool,
    text: String,
}

struct CapsPatch {
    title: String,
    replaced: String,
    caps: Caps,
    ends: [Reading; 2],
    text: String,
}

struct PositionPatch {
    title: String,
    replaced: String,
    corrected: String,
    position: Vec3,
    walls: Vec<(usize, [f64; 2])>,
    text: String,
}

struct GenderPatch {
    title: String,
    replaced: String,
    positions: usize,
    text: String,
}

enum GenderMeasurement {
    Contradicted(GenderPatch),
    MatchesMale(String),
}

struct Measured {
    title: String,
    band: Value,
    faces: [EndFace; 2],
    clears: Vec<String>,
}

struct MemoryLibrary(HashMap<String, String>);

impl Library for MemoryLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

enum ShadowFiles<'a> {
    Directory(&'a LazyLibrary),
    Generated(&'a MemoryLibrary),
}

impl Library for ShadowFiles<'_> {
    fn source(&self, path: &str) -> Option<&str> {
        match self {
            ShadowFiles::Directory(files) => files.source(path),
            ShadowFiles::Generated(files) => files.source(path),
        }
    }
}

fn text(value: &Value, key: &str) -> Result<String, String> {
    value[key]
        .as_str()
        .map(str::to_string)
        .ok_or(format!("manifest entry needs a string {key}"))
}

fn entries(manifest: &Value) -> Result<Vec<Entry>, String> {
    manifest["patches"]
        .as_array()
        .ok_or("manifest needs a patches array")?
        .iter()
        .map(|entry| {
            let status = text(entry, "status")?;
            if status != VERIFIED && status != UNVERIFIED {
                return Err(format!(
                    "status must be {VERIFIED} or {UNVERIFIED}, not {status}"
                ));
            }
            let feature = match text(entry, "feature")?.as_str() {
                WIDEST_BAND_END_FACES => Feature::CouplingFaces {
                    id: text(entry, "id")?,
                    group: text(entry, "group")?,
                },
                name @ (MEASURED_SECTIONS | UNGROUPED_TWIN) => Feature::MeasuredSections {
                    snap: entry["snap"]
                        .as_u64()
                        .and_then(|i| usize::try_from(i).ok())
                        .ok_or(format!("a {name} entry needs a snap index"))?,
                    twin: name == UNGROUPED_TWIN,
                },
                MEASURED_CAPS => Feature::MeasuredCaps {
                    snap: entry["snap"]
                        .as_u64()
                        .and_then(|i| usize::try_from(i).ok())
                        .ok_or(format!("a {MEASURED_CAPS} entry needs a snap index"))?,
                },
                MEASURED_GENDER => Feature::MeasuredGender {
                    snap: entry["snap"]
                        .as_u64()
                        .and_then(|i| usize::try_from(i).ok())
                        .ok_or(format!("a {MEASURED_GENDER} entry needs a snap index"))?,
                },
                MEASURED_POSITION => Feature::MeasuredPosition {
                    snap: entry["snap"]
                        .as_u64()
                        .and_then(|i| usize::try_from(i).ok())
                        .ok_or(format!("a {MEASURED_POSITION} entry needs a snap index"))?,
                },
                DRAWN_RECEPTORS => Feature::DrawnReceptors,
                MEASURED_SPHERES => Feature::MeasuredSpheres,
                OPEN_SLOTS => Feature::OpenSlots,
                CORNER_POCKETS => Feature::CornerPockets,
                AXLE_BANDS => Feature::AxleBands,
                SAME_SEATS => Feature::SameSeats {
                    from: text(entry, "from")?,
                },
                other => return Err(format!("unknown feature {other}")),
            };
            Ok(Entry {
                part: text(entry, "part")?,
                feature,
                status,
                added: text(entry, "added")?,
            })
        })
        .collect()
}

fn refusals(manifest: &Value) -> Result<Vec<Entry>, String> {
    manifest[REFUSALS]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|entry| {
            let feature = text(entry, "feature")?;
            if feature != MEASURED_GENDER {
                return Err(format!(
                    "a refusal records a {MEASURED_GENDER} measurement, not {feature}"
                ));
            }
            Ok(Entry {
                part: text(entry, "part")?,
                feature: Feature::MeasuredGender {
                    snap: entry["snap"]
                        .as_u64()
                        .and_then(|i| usize::try_from(i).ok())
                        .ok_or("a refusal needs a snap index")?,
                },
                status: UNVERIFIED.to_string(),
                added: text(entry, "added")?,
            })
        })
        .collect()
}

fn without_group(line: &str) -> Option<String> {
    let start = line.find(GROUP_KEY)?;
    let length = line[start + 1..].find(']')? + 2;
    Some(format!("{}{}", &line[..start], &line[start + length..]))
}

fn number(v: f64) -> String {
    let fixed = format!("{:.*}", DECIMALS, v + 0.0);
    let trimmed = fixed.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

fn written(v: f64) -> Result<f64, String> {
    let shown: f64 = number(v).parse().map_err(|e| format!("{v}: {e}"))?;
    if !identifies(shown - v) {
        return Err(format!(
            "{v} has no {DECIMALS}-decimal form within {IDENTIFY_LDU} LDU"
        ));
    }
    Ok(shown)
}

fn identified_radius(r: f64) -> Result<f64, String> {
    sixteenth(r).ok_or(format!(
        "radius {r} is not within {IDENTIFY_LDU} LDU of a 1/{SIXTEENTHS_PER_LDU} LDU step"
    ))
}

fn vector(v: Vec3) -> Value {
    json!(v.map(|c| number(c).parse::<f64>().unwrap_or(c)))
}

fn title(library: &LazyLibrary, path: &str) -> Result<String, String> {
    let source = library
        .source(path)
        .ok_or(format!("{path} is not in the library"))?;
    source
        .lines()
        .next()
        .and_then(|line| line.trim().strip_prefix('0'))
        .map(|rest| rest.trim().to_string())
        .ok_or(format!("{path} has no title line"))
}

fn closure(library: &LazyLibrary, path: &str, seen: &mut BTreeSet<String>) {
    let Some(source) = library.source(path) else {
        return;
    };
    for line in parse(source).lines {
        if let Line::Subfile { reference, .. } = line {
            if let Some(child) = resolve_reference(library, Lod::Standard, &reference) {
                if seen.insert(child.clone()) {
                    closure(library, &child, seen);
                }
            }
        }
    }
}

fn measure(
    library: &LazyLibrary,
    part: &str,
    patched: &HashSet<String>,
) -> Result<Measured, String> {
    let path = patch_path(part);
    let records = |reference: &str| is_circular_primitive(reference);
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .recording_spans(&records)
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let bands = outward_round_bands(&flattened.spans, &flattened.triangles);
    let widest = bands
        .iter()
        .map(|band| band.radius)
        .fold(f64::NEG_INFINITY, f64::max);
    let candidates: Vec<_> = bands
        .iter()
        .filter(|band| identifies(band.radius - widest))
        .collect();
    let [band] = candidates.as_slice() else {
        return Err(format!(
            "{path}: {} outward round bands share the widest radius",
            candidates.len()
        ));
    };
    let faces = end_faces(band, &flattened.triangles)
        .ok_or(format!("{path}: the widest band has no planar end faces"))?;
    let mut inside = BTreeSet::new();
    closure(library, &path, &mut inside);
    Ok(Measured {
        title: title(library, &path)?,
        band: json!({
            "point": vector(band.point),
            "axis": vector(band.axis),
            "radius": identified_radius(band.radius)?,
            "from": written(band.from)?,
            "to": written(band.to)?,
        }),
        faces,
        clears: inside.into_iter().filter(|p| patched.contains(p)).collect(),
    })
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn unit(v: Vec3) -> Vec3 {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    v.map(|c| c / l + 0.0)
}

fn male_frame(normal: Vec3) -> [Vec3; 3] {
    let basis = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let across = basis
        .into_iter()
        .min_by(|a, b| {
            let along = |e: &Vec3| (e[0] * normal[0] + e[1] * normal[1] + e[2] * normal[2]).abs();
            along(a).total_cmp(&along(b))
        })
        .unwrap_or(basis[0]);
    let d = across[0] * normal[0] + across[1] * normal[1] + across[2] * normal[2];
    let x = unit([0, 1, 2].map(|k| across[k] - d * normal[k]));
    let y = normal.map(|c| -c + 0.0);
    [x, y, cross(x, y)]
}

fn ori(columns: [Vec3; 3]) -> String {
    (0..3)
        .flat_map(|row| columns.iter().map(move |column| number(column[row])))
        .collect::<Vec<_>>()
        .join(" ")
}

fn snap_line(id: &str, group: &str, gender: Gender, face: &EndFace) -> Result<String, String> {
    let [x, y, z] = male_frame(face.normal);
    let (letter, columns) = match gender {
        Gender::Male => ("M", [x, y, z]),
        Gender::Female => ("F", [x, y.map(|c| -c + 0.0), z.map(|c| -c + 0.0)]),
    };
    let pos: Vec<String> = face
        .origin
        .iter()
        .map(|&c| written(c).map(number))
        .collect::<Result<_, _>>()?;
    Ok(format!(
        "0 !LDCAD SNAP_GEN [id={}] [group={}] [gender={letter}] [bounding=cyl {} 0] [match=group] [pos={}] [ori={}]",
        id,
        group,
        number(identified_radius(face.radius)?),
        pos.join(" "),
        ori(columns),
    ))
}

fn header(title: &str, added: &str, source: &Value) -> Vec<String> {
    let commit = source["commit"].as_str().unwrap_or_default();
    vec![
        format!("0 LDCad shadow info for \"{title}\""),
        String::new(),
        "0 Author: Brick Railroad project additions".to_string(),
        "0 !LICENSE CC BY-SA 4.0, see LICENSE.md".to_string(),
        String::new(),
        format!(
            "0 !HISTORY {added} {{Brick Railroad}} Measured from {}@{} geometry",
            source["repo"].as_str().unwrap_or_default(),
            &commit[..commit.len().min(8)],
        ),
        String::new(),
    ]
}

fn patch_text(
    entry: &Entry,
    id: &str,
    group: &str,
    measured: &Measured,
    source: &Value,
) -> Result<String, String> {
    let mut lines = header(&measured.title, &entry.added, source);
    if !measured.clears.is_empty() {
        lines.push(format!("0 !LDCAD SNAP_CLEAR [id={id}]"));
    }
    for face in &measured.faces {
        lines.push(snap_line(id, group, Gender::Male, face)?);
        lines.push(snap_line(id, group, Gender::Female, face)?);
    }
    Ok(lines.join("\n") + "\n")
}

fn upstream_snaps(
    part: &str,
    row: &Value,
    shadow: Option<&LazyLibrary>,
) -> Result<Vec<String>, String> {
    if let Some(files) = shadow {
        let text = files
            .source(&patch_path(part))
            .ok_or(format!("{part} has no upstream shadow file"))?;
        return Ok(text
            .lines()
            .map(str::trim)
            .filter(|line| line.starts_with(SNAP_PREFIX))
            .map(str::to_string)
            .collect());
    }
    row["upstream"]["snaps"]
        .as_array()
        .map(|lines| {
            lines
                .iter()
                .filter_map(|line| line.as_str().map(str::to_string))
                .collect()
        })
        .ok_or(format!("{part}: no recorded upstream snaps; pass --shadow"))
}

fn secs_value(line: &str) -> Option<&str> {
    let start = line.find(SECS_KEY)? + SECS_KEY.len();
    let length = line[start..].find(']')?;
    Some(&line[start..start + length])
}

fn secs_text(sections: &[BoreSection]) -> String {
    sections
        .iter()
        .map(|section| {
            let (letter, size) = match section.shape {
                BoreShape::Round { radius } => ("R", radius),
                BoreShape::Axle { tip } => ("A", tip),
            };
            format!("{letter} {} {}", number(size), number(section.length))
        })
        .collect::<Vec<_>>()
        .join(SECTION_GAP)
}

fn measure_sections(
    library: &LazyLibrary,
    entry: &Entry,
    snap: usize,
    twin: bool,
    upstream: &[String],
    source: &Value,
) -> Result<Sections, String> {
    let path = patch_path(&entry.part);
    let target = upstream
        .get(snap)
        .ok_or(format!("{path}: no upstream snap {snap}"))?;
    let parsed = parse_metas(target)
        .into_iter()
        .next()
        .ok_or(format!("{path}: snap {snap} doesn't parse"))?
        .map_err(|e| format!("{path}: {e:?}"))?;
    let Meta::Snap(connector) = parsed.meta else {
        return Err(format!("{path}: snap {snap} isn't a snap"));
    };
    let Shape::Cylinder {
        gender: Gender::Female,
        sections,
        center,
        ..
    } = &connector.shape
    else {
        return Err(format!("{path}: snap {snap} isn't a female SNAP_CYL"));
    };
    let total: f64 = sections.iter().map(|s| s.length).sum();
    let m = &connector.placement.m;
    let local_y = [m[1], m[5], m[9]];
    let scale = local_y.iter().map(|c| c * c).sum::<f64>().sqrt();
    let from = if *center { -total / 2.0 } else { 0.0 };
    let axis = BoreAxis {
        point: [m[3], m[7], m[11]],
        direction: local_y.map(|c| -c / scale + 0.0),
        from,
        to: from + total,
    };
    let axle_tip = sections
        .iter()
        .find(|s| s.shape == SectionShape::Axle)
        .map(|s| s.radius);
    let records = |reference: &str| is_circular_primitive(reference);
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .recording_spans(&records)
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let measured = bore_sections(&flattened.triangles, &flattened.spans, &axis, axle_tip)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let replaced = secs_value(target)
        .ok_or(format!("{path}: snap {snap} has no secs"))?
        .to_string();
    let corrected = target.replacen(
        &format!("{SECS_KEY}{replaced}]"),
        &format!("{SECS_KEY}{}]", secs_text(&measured)),
        1,
    );
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    lines.push("0 !LDCAD SNAP_CLEAR".to_string());
    for (index, line) in upstream.iter().enumerate() {
        if index != snap {
            lines.push(line.clone());
        } else if twin {
            lines.push(line.clone());
            lines.push(
                without_group(&corrected).ok_or(format!("{path}: snap {snap} has no group"))?,
            );
        } else {
            lines.push(corrected.clone());
        }
    }
    Ok(Sections {
        title,
        replaced,
        measured,
        twin,
        text: lines.join("\n") + "\n",
    })
}

fn sections_round_trip(
    library: &LazyLibrary,
    upstream: &[String],
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    sections: &Sections,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let upstream_file = MemoryLibrary([(path.clone(), upstream.join("\n") + "\n")].into());
    let extraction = ShadowSnaps::new(library, &upstream_file)
        .patched(ShadowPatches {
            files: patches,
            verified,
            copies: &[],
        })
        .snaps(&path);
    let snaps = upstream
        .iter()
        .flat_map(|line| parse_metas(line))
        .filter(|parsed| matches!(parsed, Ok(p) if matches!(p.meta, Meta::Snap(_))))
        .count();
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let measured: Vec<(SectionShape, f64, f64)> = sections
        .measured
        .iter()
        .map(|s| match s.shape {
            BoreShape::Round { radius } => (SectionShape::Round, radius, s.length),
            BoreShape::Axle { tip } => (SectionShape::Axle, tip, s.length),
        })
        .collect();
    let corrected = extraction
        .connectors
        .iter()
        .filter(|c| !sections.twin || c.group.is_none())
        .filter(|c| match &c.shape {
            Shape::Cylinder { sections, .. } => {
                sections
                    .iter()
                    .map(|s| (s.shape, s.radius, s.length))
                    .collect::<Vec<_>>()
                    == measured
            }
            _ => false,
        })
        .count();
    let all_patched = extraction
        .connectors
        .iter()
        .all(|c| c.source == Source::Patch && c.status == status);
    let expected = snaps + usize::from(sections.twin);
    if extraction.connectors.len() != expected || corrected != 1 || !all_patched {
        return Err(format!(
            "{path}: the patch reads back as {} connectors, {corrected} with the measured sections",
            extraction.connectors.len()
        ));
    }
    Ok(())
}

fn caps_word(caps: Caps) -> &'static str {
    match caps {
        Caps::None => "none",
        Caps::One => "one",
        Caps::Two => "two",
        Caps::A => "A",
        Caps::B => "B",
    }
}

fn male_caps(closed: (bool, bool)) -> Caps {
    match closed {
        (false, false) => Caps::None,
        (true, false) => Caps::One,
        (false, true) => Caps::B,
        (true, true) => Caps::Two,
    }
}

fn reading_json(reading: Reading) -> Value {
    match reading {
        Reading::Free => json!("free"),
        Reading::Blocked(b) => json!({ "gap": number(b.gap), "radius": number(b.radius) }),
        Reading::WiderThanReach => json!("wider than a female's reach"),
    }
}

fn extracted(library: &LazyLibrary, path: &str, lines: &[String]) -> Vec<Connector> {
    let file = MemoryLibrary([(path.to_string(), lines.join("\n") + "\n")].into());
    ShadowSnaps::new(library, &file).snaps(path).connectors
}

fn y_up_triangles(library: &LazyLibrary, path: &str) -> Result<Vec<Triangle>, String> {
    let flat = Flattener::new(library, Lod::Standard, &[])
        .flatten(path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    Ok(flat
        .triangles
        .iter()
        .map(|t| Triangle {
            points: t.points.map(|p| Affine::LDRAW_TO_Y_UP.apply(p)),
            ..*t
        })
        .collect())
}

fn measure_caps(
    library: &LazyLibrary,
    entry: &Entry,
    snap: usize,
    upstream: &[String],
    source: &Value,
) -> Result<CapsPatch, String> {
    let path = patch_path(&entry.part);
    let target = upstream
        .get(snap)
        .ok_or(format!("{path}: no upstream snap {snap}"))?;
    let [connector] = extracted(library, &path, std::slice::from_ref(target))
        .try_into()
        .map_err(|_| format!("{path}: snap {snap} isn't one connector"))?;
    let Shape::Cylinder {
        gender: Gender::Male,
        caps: declared,
        ..
    } = connector.shape
    else {
        return Err(format!("{path}: snap {snap} isn't a male SNAP_CYL"));
    };
    let [ends] = cylinder_ends(&connector)
        .try_into()
        .map_err(|_| format!("{path}: snap {snap} isn't a single cylinder"))?;
    let triangles = y_up_triangles(library, &path)?;
    let readings = ends.map(|end| read_end(&triangles, &end));
    let blocked = |r: Reading| -> Result<bool, String> {
        match r {
            Reading::Free => Ok(false),
            Reading::Blocked(_) => Ok(true),
            Reading::WiderThanReach => Err(format!(
                "{path}: snap {snap} is wider than a female's reach"
            )),
        }
    };
    let caps = male_caps((blocked(readings[0])?, blocked(readings[1])?));
    if caps.closed_ends(Gender::Male) == declared.closed_ends(Gender::Male) {
        return Err(format!(
            "{path}: snap {snap}'s measured ends agree with its caps"
        ));
    }
    let replaced = target
        .split(CAPS_KEY)
        .nth(1)
        .and_then(|rest| rest.split(']').next())
        .ok_or(format!("{path}: snap {snap} has no caps"))?
        .to_string();
    let corrected = target.replacen(
        &format!("{CAPS_KEY}{replaced}]"),
        &format!("{CAPS_KEY}{}]", caps_word(caps)),
        1,
    );
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    lines.push("0 !LDCAD SNAP_CLEAR".to_string());
    for (index, line) in upstream.iter().enumerate() {
        lines.push(if index == snap {
            corrected.clone()
        } else {
            line.clone()
        });
    }
    Ok(CapsPatch {
        title,
        replaced,
        caps,
        ends: readings,
        text: lines.join("\n") + "\n",
    })
}

fn caps_round_trip(
    library: &LazyLibrary,
    upstream: &[String],
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    snap: usize,
    patch: &CapsPatch,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let target = extracted(library, &path, &upstream[snap..=snap]);
    let expected: Vec<Connector> = extracted(library, &path, upstream)
        .into_iter()
        .map(|mut c| {
            if target.contains(&c) {
                if let Shape::Cylinder { caps, .. } = &mut c.shape {
                    *caps = patch.caps;
                }
            }
            Connector {
                source: Source::Patch,
                status,
                ..c
            }
        })
        .collect();
    let upstream_file = MemoryLibrary([(path.clone(), upstream.join("\n") + "\n")].into());
    let patched = ShadowSnaps::new(library, &upstream_file)
        .patched(ShadowPatches {
            files: patches,
            verified,
            copies: &[],
        })
        .snaps(&path)
        .connectors;
    if patched != expected {
        return Err(format!(
            "{path}: the patch doesn't read back as upstream with snap {snap}'s caps {}",
            caps_word(patch.caps)
        ));
    }
    Ok(())
}

fn measure_axle_bands(
    library: &LazyLibrary,
    entry: &Entry,
    text: &str,
) -> Result<Vec<Value>, String> {
    let path = patch_path(&entry.part);
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let mut bands = Vec::new();
    for line in text.lines().filter(|line| line.starts_with(SNAP_PREFIX)) {
        let parsed = parse_metas(line)
            .into_iter()
            .next()
            .ok_or(format!("{path}: {line} doesn't parse"))?
            .map_err(|e| format!("{path}: {e:?}"))?;
        let Meta::Snap(connector) = parsed.meta else {
            return Err(format!("{path}: {line} isn't a snap"));
        };
        let Shape::Cylinder {
            sections, center, ..
        } = &connector.shape
        else {
            return Err(format!("{path}: {line} isn't a SNAP_CYL"));
        };
        let [section] = sections.as_slice() else {
            return Err(format!("{path}: an axle band has one section"));
        };
        let radius = section.radius;
        let m = &connector.placement.m;
        let origin = [m[3], m[7], m[11]];
        let local_y = [m[1], m[5], m[9]];
        let along = (0..3)
            .find(|&k| identifies(local_y[k].abs() - 1.0))
            .ok_or(format!("{path}: {line}'s axis isn't axis-aligned"))?;
        let inward = local_y[along];
        let (from, to) = if *center {
            (-section.length / 2.0, section.length / 2.0)
        } else {
            (0.0, section.length)
        };
        let walls: Vec<&Triangle> = flattened
            .triangles
            .iter()
            .filter(|t| {
                t.points.iter().all(|q| {
                    let radial = (0..3)
                        .filter(|&k| k != along)
                        .map(|k| (q[k] - origin[k]).powi(2))
                        .sum::<f64>()
                        .sqrt();
                    let deep = (q[along] - origin[along]) * inward;
                    identifies(radial - radius)
                        && deep >= from - IDENTIFY_LDU
                        && deep <= to + IDENTIFY_LDU
                })
            })
            .collect();
        let depths: Vec<f64> = walls
            .iter()
            .flat_map(|t| t.points.iter().map(|q| (q[along] - origin[along]) * inward))
            .collect();
        let covers = depths.iter().any(|&d| identifies(d - from))
            && depths.iter().any(|&d| identifies(d - to));
        if walls.is_empty() || !covers {
            return Err(format!("{path}: {line} isn't a drawn axle band"));
        }
        bands.push(json!({
            "snap": line,
            "radius": number(radius),
            "length": number(section.length),
        }));
    }
    if bands.is_empty() {
        return Err(format!("{path}: no axle bands"));
    }
    Ok(bands)
}

fn measure_open_slots(
    library: &LazyLibrary,
    entry: &Entry,
    text: &str,
) -> Result<Vec<Value>, String> {
    let path = patch_path(&entry.part);
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let mut slots = Vec::new();
    for line in text.lines().filter(|line| line.starts_with(SNAP_PREFIX)) {
        let parsed = parse_metas(line)
            .into_iter()
            .next()
            .ok_or(format!("{path}: {line} doesn't parse"))?
            .map_err(|e| format!("{path}: {e:?}"))?;
        let Meta::Snap(connector) = parsed.meta else {
            return Err(format!("{path}: {line} isn't a snap"));
        };
        let Shape::Cylinder {
            gender: Gender::Female,
            sections,
            center: false,
            ..
        } = &connector.shape
        else {
            return Err(format!("{path}: an open slot is one female SNAP_CYL"));
        };
        let [section] = sections.as_slice() else {
            return Err(format!("{path}: an open slot has one section"));
        };
        let radius = section.radius;
        let m = &connector.placement.m;
        let origin = [m[3], m[7], m[11]];
        let local_y = [m[1], m[5], m[9]];
        let along = (0..3)
            .find(|&k| identifies(local_y[k].abs() - 1.0))
            .ok_or(format!("{path}: {line}'s axis isn't axis-aligned"))?;
        let inward = -local_y[along];
        let depth = (0.0, section.length);
        let cheek: Vec<&Triangle> = flattened
            .triangles
            .iter()
            .filter(|t| {
                let deep = |q: &Vec3| (q[along] - origin[along]) * inward;
                t.points.iter().map(deep).fold(f64::INFINITY, f64::min) < depth.1 - IDENTIFY_LDU
                    && t.points.iter().map(deep).fold(f64::NEG_INFINITY, f64::max)
                        > depth.0 + IDENTIFY_LDU
                    && (0..3).filter(|&k| k != along).all(|k| {
                        t.points
                            .iter()
                            .any(|q| (q[k] - origin[k]).abs() <= 3.0 * radius)
                    })
            })
            .collect();
        let ends: Vec<f64> = cheek
            .iter()
            .flat_map(|t| t.points.iter().map(|q| (q[along] - origin[along]) * inward))
            .collect();
        let covers = ends.iter().any(|&d| identifies(d - depth.0))
            && ends.iter().any(|&d| identifies(d - depth.1));
        if !covers {
            return Err(format!("{path}: {line} doesn't run the depth of its slot"));
        }
        let mut side = None;
        let mut floor = None;
        for across in (0..3).filter(|&k| k != along) {
            if let Some(walls) = socket_walls(
                &flattened.triangles,
                origin,
                along,
                inward,
                depth,
                across,
                radius + 0.5,
            ) {
                side = Some((across, walls));
            } else {
                floor = Some(across);
            }
        }
        let (Some((side_axis, walls)), Some(open_axis)) = (side, floor) else {
            return Err(format!(
                "{path}: {line} has no slot of two facing walls open on one side"
            ));
        };
        let width = walls[1] - walls[0];
        if width < 2.0 * radius || !identifies((walls[0] + walls[1]) / 2.0) {
            return Err(format!(
                "{path}: {line}'s slot walls {} LDU apart don't hold it centred",
                number(width)
            ));
        }
        let low = origin[side_axis] + walls[0];
        let high = origin[side_axis] + walls[1];
        let floor_at = flattened
            .triangles
            .iter()
            .filter(|t| {
                let plane = t.points[0][open_axis];
                let reach = (plane - origin[open_axis]).abs();
                t.points.iter().all(|q| identifies(q[open_axis] - plane))
                    && reach >= radius
                    && reach <= 3.0 * radius
                    && t.points
                        .iter()
                        .map(|q| q[side_axis])
                        .fold(f64::INFINITY, f64::min)
                        <= low + IDENTIFY_LDU
                    && t.points
                        .iter()
                        .map(|q| q[side_axis])
                        .fold(f64::NEG_INFINITY, f64::max)
                        >= high - IDENTIFY_LDU
                    && t.points
                        .iter()
                        .map(|q| (q[along] - origin[along]) * inward)
                        .fold(f64::NEG_INFINITY, f64::max)
                        > depth.0 + IDENTIFY_LDU
                    && t.points
                        .iter()
                        .map(|q| (q[along] - origin[along]) * inward)
                        .fold(f64::INFINITY, f64::min)
                        < depth.1 - IDENTIFY_LDU
            })
            .map(|t| t.points[0][open_axis])
            .min_by(|a, b| {
                (a - origin[open_axis])
                    .abs()
                    .total_cmp(&(b - origin[open_axis]).abs())
            })
            .ok_or(format!("{path}: {line}'s slot has no floor"))?;
        slots.push(json!({
            "snap": line,
            "walls": {
                AXIS_NAMES[side_axis]: walls.map(|w| origin[side_axis] + w),
            },
            "floor": { AXIS_NAMES[open_axis]: floor_at },
        }));
    }
    if slots.is_empty() {
        return Err(format!("{path}: no open slots"));
    }
    Ok(slots)
}

fn pocket_slab(points: &[Vec3], along: usize, low: f64, high: f64) -> Vec<Vec3> {
    let clip = |input: &[Vec3], bound: f64, keep_above: bool| {
        let inside = |q: &Vec3| {
            if keep_above {
                q[along] >= bound
            } else {
                q[along] <= bound
            }
        };
        let mut out = Vec::new();
        for (k, a) in input.iter().enumerate() {
            let b = &input[(k + 1) % input.len()];
            if inside(a) {
                out.push(*a);
            }
            if inside(a) != inside(b) {
                let t = (bound - a[along]) / (b[along] - a[along]);
                out.push([0, 1, 2].map(|i| a[i] + (b[i] - a[i]) * t));
            }
        }
        out
    };
    clip(&clip(points, low, true), high, false)
}

fn segment_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    let d = [b[0] - a[0], b[1] - a[1]];
    let span = d[0] * d[0] + d[1] * d[1];
    let t = if span > 0.0 {
        (-(a[0] * d[0] + a[1] * d[1]) / span).clamp(0.0, 1.0)
    } else {
        0.0
    };
    brick_math::trig::planar_length(a[0] + d[0] * t, a[1] + d[1] * t)
}

fn pocket_clearance(polygon: &[[f64; 2]]) -> f64 {
    let n = polygon.len();
    let mut crosses = false;
    for k in 0..n {
        let a = polygon[k];
        let b = polygon[(k + 1) % n];
        if (a[1] > 0.0) != (b[1] > 0.0) {
            let x = a[0] + (b[0] - a[0]) * (-a[1]) / (b[1] - a[1]);
            if x > 0.0 {
                crosses = !crosses;
            }
        }
    }
    if crosses {
        return 0.0;
    }
    (0..n)
        .map(|k| segment_distance(polygon[k], polygon[(k + 1) % n]))
        .fold(f64::INFINITY, f64::min)
}

fn through_bore(
    triangles: &[Triangle],
    line: &str,
    origin: Vec3,
    along: usize,
    radius: f64,
    length: f64,
) -> Result<Value, String> {
    let low = origin[along] - length / 2.0;
    let high = origin[along] + length / 2.0;
    let across: Vec<usize> = (0..3).filter(|&k| k != along).collect();
    let radial = |q: &Vec3| {
        brick_math::trig::planar_length(
            q[across[0]] - origin[across[0]],
            q[across[1]] - origin[across[1]],
        )
    };
    let mut wall_low = f64::INFINITY;
    let mut wall_high = f64::NEG_INFINITY;
    let mut quarters = [false; 4];
    for triangle in triangles {
        let points = triangle.points;
        let on_wall = points
            .iter()
            .all(|q| (radial(q) - radius).abs() <= IDENTIFY_LDU);
        let inside = points
            .iter()
            .all(|q| q[along] >= low - IDENTIFY_LDU && q[along] <= high + IDENTIFY_LDU);
        if !on_wall || !inside {
            let slab = pocket_slab(&points, along, low + IDENTIFY_LDU, high - IDENTIFY_LDU);
            if slab.iter().any(|q| {
                radial(q)
                    < radius
                        - radius * (1.0 - brick_math::trig::cos(std::f64::consts::PI / 16.0))
                        - IDENTIFY_LDU
            }) {
                return Err(format!("{line}'s bore is filled"));
            }
            continue;
        }
        for q in points {
            wall_low = wall_low.min(q[along]);
            wall_high = wall_high.max(q[along]);
            quarters[usize::from(q[across[0]] < origin[across[0]])
                + 2 * usize::from(q[across[1]] < origin[across[1]])] = true;
        }
    }
    if !identifies(wall_low - low) || !identifies(wall_high - high) || quarters.contains(&false) {
        return Err(format!("{line} isn't a round bore through its length"));
    }
    Ok(json!({
        "snap": line,
        "bore": {
            AXIS_NAMES[along]: [wall_low, wall_high],
        },
    }))
}

fn measure_corner_pockets(
    library: &LazyLibrary,
    entry: &Entry,
    text: &str,
) -> Result<Vec<Value>, String> {
    let path = patch_path(&entry.part);
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let mut pockets = Vec::new();
    for line in text.lines().filter(|line| line.starts_with(SNAP_PREFIX)) {
        let parsed = parse_metas(line)
            .into_iter()
            .next()
            .ok_or(format!("{path}: {line} doesn't parse"))?
            .map_err(|e| format!("{path}: {e:?}"))?;
        let Meta::Snap(connector) = parsed.meta else {
            return Err(format!("{path}: {line} isn't a snap"));
        };
        let Shape::Cylinder {
            gender: Gender::Female,
            sections,
            center,
            ..
        } = &connector.shape
        else {
            return Err(format!("{path}: a corner pocket is one female SNAP_CYL"));
        };
        let [section] = sections.as_slice() else {
            return Err(format!("{path}: a corner pocket has one section"));
        };
        let radius = section.radius;
        let m = &connector.placement.m;
        let origin = [m[3], m[7], m[11]];
        let local_y = [m[1], m[5], m[9]];
        let along = (0..3)
            .find(|&k| identifies(local_y[k].abs() - 1.0))
            .ok_or(format!("{path}: {line}'s axis isn't axis-aligned"))?;
        if *center {
            pockets.push(
                through_bore(
                    &flattened.triangles,
                    line,
                    origin,
                    along,
                    radius,
                    section.length,
                )
                .map_err(|e| format!("{path}: {e}"))?,
            );
            continue;
        }
        let inward = -local_y[along];
        let far = origin[along] + inward * section.length;
        let (low, high) = (origin[along].min(far), origin[along].max(far));
        let across: Vec<usize> = (0..3).filter(|&k| k != along).collect();
        let flat = |q: &Vec3| {
            [
                q[across[0]] - origin[across[0]],
                q[across[1]] - origin[across[1]],
            ]
        };
        let mut clearance = f64::INFINITY;
        let mut sides = [false; 4];
        let mut closed = false;
        for triangle in &flattened.triangles {
            let points = triangle.points;
            let at_far = points.iter().all(|q| identifies(q[along] - far));
            if at_far {
                let polygon: Vec<[f64; 2]> = points.iter().map(flat).collect();
                if pocket_clearance(&polygon) == 0.0 {
                    closed = true;
                }
                continue;
            }
            let slab = pocket_slab(&points, along, low + IDENTIFY_LDU, high - IDENTIFY_LDU);
            if slab.is_empty() {
                continue;
            }
            let polygon: Vec<[f64; 2]> = slab.iter().map(flat).collect();
            let distance = pocket_clearance(&polygon);
            clearance = clearance.min(distance);
            if distance <= radius + 2.0 {
                let centre = polygon
                    .iter()
                    .fold([0.0, 0.0], |s, p| [s[0] + p[0], s[1] + p[1]])
                    .map(|v| v / polygon.len() as f64);
                let quadrant = usize::from(centre[0] < 0.0) + 2 * usize::from(centre[1] < 0.0);
                sides[quadrant] = true;
            }
        }
        let sag = radius * (1.0 - brick_math::trig::cos(std::f64::consts::PI / 16.0));
        if clearance < radius - sag - IDENTIFY_LDU {
            return Err(format!(
                "{path}: {line}'s pocket clears only {} LDU",
                number(clearance)
            ));
        }
        if sides.iter().filter(|&&s| s).count() < 3 {
            return Err(format!("{path}: {line} isn't enclosed as a pocket"));
        }
        pockets.push(json!({
            "snap": line,
            "clearance": number(clearance).parse::<f64>().unwrap_or(clearance),
            "closedEnd": closed,
        }));
    }
    if pockets.is_empty() {
        return Err(format!("{path}: no corner pockets"));
    }
    Ok(pockets)
}

fn socket_walls(
    triangles: &[Triangle],
    origin: Vec3,
    along: usize,
    inward: f64,
    depth: (f64, f64),
    across: usize,
    half: f64,
) -> Option<[f64; 2]> {
    let reach = half / 2.0;
    let mut low: Option<f64> = None;
    let mut high: Option<f64> = None;
    for triangle in triangles {
        let points = triangle.points;
        let plane = points[0][across];
        if !points.iter().all(|q| identifies(q[across] - plane)) {
            continue;
        }
        let deep = |q: &Vec3| (q[along] - origin[along]) * inward;
        let near = points.iter().map(deep).fold(f64::INFINITY, f64::min);
        let far = points.iter().map(deep).fold(f64::NEG_INFINITY, f64::max);
        if far <= depth.0 + IDENTIFY_LDU || near >= depth.1 - IDENTIFY_LDU {
            continue;
        }
        let offset = plane - origin[across];
        if (offset + half).abs() <= reach
            && low.is_none_or(|w| (offset + half).abs() < (w + half).abs())
        {
            low = Some(offset);
        }
        if (offset - half).abs() <= reach
            && high.is_none_or(|w| (offset - half).abs() < (w - half).abs())
        {
            high = Some(offset);
        }
    }
    Some([low?, high?])
}

fn measure_position(
    library: &LazyLibrary,
    entry: &Entry,
    snap: usize,
    upstream: &[String],
    source: &Value,
) -> Result<PositionPatch, String> {
    let path = patch_path(&entry.part);
    let target = upstream
        .get(snap)
        .ok_or(format!("{path}: no upstream snap {snap}"))?;
    let parsed = parse_metas(target)
        .into_iter()
        .next()
        .ok_or(format!("{path}: snap {snap} doesn't parse"))?
        .map_err(|e| format!("{path}: {e:?}"))?;
    let Meta::Snap(connector) = parsed.meta else {
        return Err(format!("{path}: snap {snap} isn't a snap"));
    };
    let Shape::Cylinder {
        gender: Gender::Female,
        sections,
        center,
        ..
    } = &connector.shape
    else {
        return Err(format!("{path}: snap {snap} isn't a female SNAP_CYL"));
    };
    let half = sections.first().map_or(0.0, |s| s.radius);
    if sections.is_empty()
        || !sections
            .iter()
            .all(|s| s.shape == SectionShape::Square && identifies(s.radius - half))
    {
        return Err(format!(
            "{path}: snap {snap} isn't a socket of one square section size"
        ));
    }
    let total: f64 = sections.iter().map(|s| s.length).sum();
    let m = &connector.placement.m;
    let origin = [m[3], m[7], m[11]];
    let local_y = [m[1], m[5], m[9]];
    let scale = local_y.iter().map(|c| c * c).sum::<f64>().sqrt();
    let direction = local_y.map(|c| -c / scale + 0.0);
    let along = (0..3)
        .find(|&k| identifies(direction[k].abs() - 1.0))
        .ok_or(format!("{path}: snap {snap}'s axis isn't axis-aligned"))?;
    let from = if *center { -total / 2.0 } else { 0.0 };
    let flattened = Flattener::new(library, Lod::Standard, &[])
        .flatten(&path)
        .map_err(|e| format!("{path}: {e:?}"))?;
    let mut position = origin;
    let mut walls = Vec::new();
    for across in (0..3).filter(|&k| k != along) {
        let found = socket_walls(
            &flattened.triangles,
            origin,
            along,
            direction[along],
            (from, from + total),
            across,
            half,
        )
        .ok_or(format!(
            "{path}: snap {snap}'s socket has no walls facing each other along {}",
            AXIS_NAMES[across]
        ))?;
        let width = found[1] - found[0];
        if !identifies(width - 2.0 * half) {
            return Err(format!(
                "{path}: snap {snap}'s socket is {} LDU wide along {}, not {}",
                number(width),
                AXIS_NAMES[across],
                number(2.0 * half)
            ));
        }
        let centre = origin[across] + (found[0] + found[1]) / 2.0;
        position[across] = sixteenth(centre).ok_or(format!(
            "{path}: snap {snap}'s socket centre {} isn't on the 1/{SIXTEENTHS_PER_LDU} LDU grid",
            number(centre)
        ))?;
        walls.push((across, found.map(|w| origin[across] + w)));
    }
    position[along] = sixteenth(origin[along]).ok_or(format!(
        "{path}: snap {snap}'s position {} along {} isn't on the 1/{SIXTEENTHS_PER_LDU} LDU grid, and its walls measure it only across",
        number(origin[along]),
        AXIS_NAMES[along]
    ))?;
    if (0..3).all(|k| identifies(position[k] - origin[k]) && sixteenth(origin[k]).is_some()) {
        return Err(format!(
            "{path}: snap {snap}'s socket is centred where its position says"
        ));
    }
    let replaced = target
        .split(POS_KEY)
        .nth(1)
        .and_then(|rest| rest.split(']').next())
        .ok_or(format!("{path}: snap {snap} has no pos"))?
        .to_string();
    let corrected = target.replacen(
        &format!("{POS_KEY}{replaced}]"),
        &format!("{POS_KEY}{}]", position.map(number).join(" ")),
        1,
    );
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    lines.push("0 !LDCAD SNAP_CLEAR".to_string());
    for (index, line) in upstream.iter().enumerate() {
        lines.push(if index == snap {
            corrected.clone()
        } else {
            line.clone()
        });
    }
    Ok(PositionPatch {
        title,
        replaced,
        corrected,
        position,
        walls,
        text: lines.join("\n") + "\n",
    })
}

fn position_round_trip(
    library: &LazyLibrary,
    upstream: &[String],
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    snap: usize,
    patch: &PositionPatch,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let mut corrected = upstream.to_vec();
    corrected[snap] = patch.corrected.clone();
    let expected: Vec<Connector> = extracted(library, &path, &corrected)
        .into_iter()
        .map(|c| Connector {
            source: Source::Patch,
            status,
            ..c
        })
        .collect();
    let upstream_file = MemoryLibrary([(path.clone(), upstream.join("\n") + "\n")].into());
    let patched = ShadowSnaps::new(library, &upstream_file)
        .patched(ShadowPatches {
            files: patches,
            verified,
            copies: &[],
        })
        .snaps(&path)
        .connectors;
    if patched != expected {
        return Err(format!(
            "{path}: the patch doesn't read back as upstream with snap {snap} at {}",
            patch.position.map(number).join(" ")
        ));
    }
    Ok(())
}

fn measure_gender(
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    features: &mut InferredFeatures<LazyLibrary>,
    entry: &Entry,
    snap: usize,
    upstream: &[String],
    source: &Value,
) -> Result<GenderMeasurement, String> {
    let path = patch_path(&entry.part);
    let target = upstream
        .get(snap)
        .ok_or(format!("{path}: no upstream snap {snap}"))?;
    let declared = extracted(library, &path, std::slice::from_ref(target));
    let all_male_cylinders = !declared.is_empty()
        && declared.iter().all(|c| {
            matches!(
                c.shape,
                Shape::Cylinder {
                    gender: Gender::Male,
                    ..
                }
            )
        });
    if !all_male_cylinders || target.matches(MALE_GENDER_KEY).count() != 1 {
        return Err(format!("{path}: snap {snap} isn't one male SNAP_CYL"));
    }
    let corrected = target.replacen(MALE_GENDER_KEY, FEMALE_GENDER_KEY, 1);
    let candidates = extracted(library, &path, std::slice::from_ref(&corrected));
    let mut positions = 0;
    for candidate in &candidates {
        positions += mating_faces(candidate)
            .map_err(|e| format!("{path}: {e:?}"))?
            .len();
    }
    let readings: Vec<Openness> = candidates
        .iter()
        .map(|candidate| features.openness(&path, candidate))
        .collect();
    if candidates.is_empty() || readings.contains(&Openness::Unmeasurable) {
        return Err(format!(
            "{path}: snap {snap}'s female counterpart can't be probed in the part's geometry"
        ));
    }
    if readings.contains(&Openness::NotOpen) {
        return Ok(GenderMeasurement::MatchesMale(format!(
            "{path}: snap {snap}'s female counterpart isn't an open receptor, so its geometry doesn't contradict the male"
        )));
    }
    if features.open(&path, candidates.clone()).connectors.len() != candidates.len() {
        return Err(format!(
            "{path}: snap {snap}'s open receptors don't identify on the 1/16-LDU grid"
        ));
    }
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    lines.push("0 !LDCAD SNAP_CLEAR".to_string());
    lines.extend(
        ShadowSnaps::new(library, shadow)
            .inheritance_includes(&path)
            .map_err(|refusal| match refusal {
                IncludeRefusal::NotInLibrary => format!("{path}: not in the library"),
                IncludeRefusal::PiecesWouldBeLost => format!(
                    "{path}: re-including its inherited snaps after SNAP_CLEAR would drop their piece numbers"
                ),
            })?,
    );
    for (index, line) in upstream.iter().enumerate() {
        lines.push(if index == snap {
            corrected.clone()
        } else {
            line.clone()
        });
    }
    Ok(GenderMeasurement::Contradicted(GenderPatch {
        title,
        replaced: target.clone(),
        positions,
        text: lines.join("\n") + "\n",
    }))
}

fn gender_round_trip(
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    upstream: &[String],
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    snap: usize,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let target = extracted(library, &path, &upstream[snap..=snap]);
    let own = extracted(library, &path, upstream);
    let whole = ShadowSnaps::new(library, shadow).snaps(&path).connectors;
    let inherited = whole
        .len()
        .checked_sub(own.len())
        .filter(|&count| whole[count..] == own[..])
        .ok_or(format!(
            "{path}: the pinned shadow doesn't read as inherited snaps followed by the recorded upstream lines"
        ))?;
    let expected: Vec<Connector> = whole[..inherited]
        .iter()
        .cloned()
        .chain(own.into_iter().map(|mut c| {
            if target.contains(&c) {
                if let Shape::Cylinder { gender, .. } = &mut c.shape {
                    *gender = Gender::Female;
                }
            }
            Connector {
                source: Source::Patch,
                status,
                ..c
            }
        }))
        .collect();
    let upstream_files = ShadowFiles::Directory(shadow);
    let generated = ShadowFiles::Generated(patches);
    let patched = ShadowSnaps::new(library, &upstream_files)
        .patched(ShadowPatches {
            files: &generated,
            verified,
            copies: &[],
        })
        .snaps(&path)
        .connectors;
    if patched != expected {
        return Err(format!(
            "{path}: the patch doesn't read back as its inherited snaps and upstream with snap {snap} female"
        ));
    }
    Ok(())
}

fn decimal(v: f64) -> Value {
    json!(number(v).parse::<f64>().unwrap_or(v))
}

fn receptor_radius(receptor: &Connector) -> Result<f64, String> {
    match &receptor.shape {
        Shape::Cylinder {
            gender: Gender::Female,
            sections,
            center: false,
            ..
        } if sections.len() == 1 && sections[0].shape == SectionShape::Round => {
            Ok(sections[0].radius)
        }
        _ => Err("a drawn receptor is a female SNAP_CYL with one round section".to_string()),
    }
}

fn drawn_snap_line(receptor: &Connector) -> Result<String, String> {
    receptor_radius(receptor)?;
    let Shape::Cylinder { sections, caps, .. } = &receptor.shape else {
        return Err("a drawn receptor is a SNAP_CYL".to_string());
    };
    let m = &receptor.placement.m;
    let pos: Vec<String> = [m[3], m[7], m[11]]
        .iter()
        .map(|&c| written(c).map(number))
        .collect::<Result<_, _>>()?;
    Ok(format!(
        "0 !LDCAD SNAP_CYL [gender=F] [caps={}] [secs=R {} {}] [pos={}] [ori={}]",
        caps_word(*caps),
        number(sections[0].radius),
        number(sections[0].length),
        pos.join(" "),
        ori([0, 1, 2].map(|c| [m[c], m[4 + c], m[8 + c]])),
    ))
}

fn drawn_receptor_json(drawn: &DrawnReceptor) -> Result<Value, String> {
    let walls: Vec<Value> = drawn
        .walls
        .iter()
        .map(|wall| {
            let m = &wall.placement.m;
            let matrix = [
                m[3], m[7], m[11], m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10],
            ];
            json!({ "primitive": wall.primitive, "matrix": matrix.map(decimal) })
        })
        .collect();
    Ok(json!({
        "snap": drawn_snap_line(&drawn.receptor)?,
        "clearance": decimal(drawn.clearance),
        "intrusion": decimal(receptor_radius(&drawn.receptor)? - drawn.clearance),
        "walls": walls,
    }))
}

fn measure_drawn_receptors(
    library: &LazyLibrary,
    extractor: &mut Extractor,
    entry: &Entry,
    source: &Value,
) -> Result<DrawnPatch, String> {
    let path = patch_path(&entry.part);
    let extraction = extractor.extract(&path);
    let receptors = extractor.missing_drawn_receptors(&path, &extraction);
    if receptors.is_empty() {
        return Err(format!(
            "{path}: circle primitives draw no stud receptor that every tier leaves empty"
        ));
    }
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    for drawn in &receptors {
        lines.push(drawn_snap_line(&drawn.receptor)?);
    }
    Ok(DrawnPatch {
        title,
        receptors,
        text: lines.join("\n") + "\n",
    })
}

fn same_seats_text(
    library: &LazyLibrary,
    shadow: Option<&LazyLibrary>,
    entry: &Entry,
    from: &str,
    source: &Value,
) -> Result<String, String> {
    let mut lines = header(
        &title(library, &patch_path(&entry.part))?,
        &entry.added,
        source,
    );
    let path = patch_path(from);
    let reference = path.strip_prefix("parts/").unwrap_or(&path);
    let curated = shadow.and_then(|files| files.source(&path)).unwrap_or("");
    let clears = curated.lines().map(str::trim);
    lines.extend(
        clears
            .filter(|line| line.starts_with(CLEAR_PREFIX))
            .map(str::to_string),
    );
    lines.push(format!("0 !LDCAD SNAP_INCL [ref={reference}]"));
    Ok(lines.join("\n") + "\n")
}

fn at_the_same_place(face: &MatingFace, seat: &MatingFace) -> bool {
    face.gender == seat.gender
        && (0..3).all(|k| {
            identifies(face.origin[k] - seat.origin[k]) && identifies(face.axis[k] - seat.axis[k])
        })
}

fn has_every_seat(held: &[Connector], seats: &[Connector]) -> bool {
    let [held, seats] = [held, seats].map(|connectors| {
        connectors
            .iter()
            .filter_map(|connector| mating_faces(connector).ok())
            .flatten()
            .collect::<Vec<MatingFace>>()
    });
    seats.iter().all(|seat| {
        held.iter().any(|face| {
            face.sections == seat.sections
                && face.caps == seat.caps
                && face.slide == seat.slide
                && face.group == seat.group
                && at_the_same_place(face, seat)
        })
    })
}

fn measure_same_seats(
    library: &LazyLibrary,
    path: &str,
    from: &str,
    own: &[Connector],
    seats: &[Connector],
) -> Result<Value, String> {
    if has_every_seat(own, seats) {
        return Err(format!("{path}: already has every seat of {from}"));
    }
    let belong_to_pieces = seats.iter().any(|seat| seat.piece() != NO_PIECE);
    if belong_to_pieces && !PieceNumbering::new(library).map(path).is_empty() {
        return Err(format!(
            "{path}: including {from}'s seats would drop their piece numbers"
        ));
    }
    let drawn = |part: &str| -> Result<Vec<[Vec3; 3]>, String> {
        let triangles = y_up_triangles(library, part)?;
        Ok(triangles.iter().map(|t| t.points).collect())
    };
    let (there, here) = (drawn(from)?, drawn(path)?);
    let mut count = 0;
    for connector in seats {
        let boxes = seat_boxes(connector).ok_or(format!(
            "{from}: a seat states no size, or its frame is skewed"
        ))?;
        for seat in boxes {
            let surface = seat_surface(&seat, &there, &here);
            if !surface.is_same() {
                return Err(format!(
                    "{path} doesn't draw {from}'s seat at {:?} the same: {:.4} of {:.4} square LDU differ",
                    seat.at, surface.apart, surface.drawn,
                ));
            }
            count += 1;
        }
    }
    if count == 0 {
        return Err(format!("{from} declares no seat"));
    }
    Ok(json!({
        "title": title(library, path)?,
        "seats": count,
    }))
}

fn is_declared(source: Source) -> bool {
    matches!(source, Source::Shadow | Source::Patch)
}

fn lacks_a_declared_seat(print: &Extraction, plain: &Extraction) -> bool {
    let held = published_faces(print);
    published_faces(plain)
        .iter()
        .map(|published| &published.face)
        .filter(|seat| is_declared(seat.source))
        .any(|seat| {
            !held
                .iter()
                .any(|PublishedFace { face, .. }| at_the_same_place(face, seat))
        })
}

fn plain_part<'a>(name: &'a str, parts: &HashSet<&str>) -> Option<&'a str> {
    let stem = name.strip_suffix(PART_EXTENSION)?;
    stem.match_indices(PRINT_MARK)
        .map(|(at, _)| &stem[..at])
        .find(|plain| parts.contains(format!("{plain}{PART_EXTENSION}").as_str()))
}

struct ExtractionInputs<'a> {
    table: &'a PrimitiveTable,
    vocabulary: &'a SectionVocabulary,
    probe: &'a str,
    axle: &'a str,
}

fn drawn_round_trip(
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    inputs: &ExtractionInputs,
    entry: &Entry,
    patch: &DrawnPatch,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let upstream = ShadowFiles::Directory(shadow);
    let generated = ShadowFiles::Generated(patches);
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(library, &upstream).patched(ShadowPatches {
            files: &generated,
            verified,
            copies: &[],
        }),
        PrimitiveConnectors::new(library, inputs.table.clone()),
        InferredFeatures::new(library, inputs.vocabulary.clone(), inputs.probe)?
            .with_axle_section(inputs.axle),
    );
    let extraction = extractor.extract(&path);
    let lines: Vec<String> = patch.text.lines().map(str::to_string).collect();
    let own = extracted(library, &path, &lines);
    let read_as_patches = own.iter().all(|connector| {
        let patched = Connector {
            source: Source::Patch,
            status,
            ..connector.clone()
        };
        extraction
            .connectors
            .iter()
            .any(|kept| same_connector(kept, &patched))
    });
    let left = extractor.missing_drawn_receptors(&path, &extraction);
    if own.len() != patch.receptors.len() || !read_as_patches || !left.is_empty() {
        return Err(format!(
            "{path}: the patch doesn't read back as exactly its {} measured receptors",
            patch.receptors.len()
        ));
    }
    Ok(())
}

fn survey_shard(
    roots: [&Path; 3],
    verified: &HashSet<String>,
    inputs: &ExtractionInputs,
    parts: &[String],
    (shard, shards): (usize, usize),
) -> Result<Vec<(usize, Value)>, String> {
    let [ldraw, shadow, patches] = roots.map(|root| LazyLibrary::new(root.to_path_buf()));
    let reader = || {
        ShadowSnaps::new(&ldraw, &shadow).patched(ShadowPatches {
            files: &patches,
            verified,
            copies: &[],
        })
    };
    let mut snaps = reader();
    let mut extractor = ConnectorExtractor::new(
        reader(),
        PrimitiveConnectors::new(&ldraw, inputs.table.clone()),
        InferredFeatures::new(&ldraw, inputs.vocabulary.clone(), inputs.probe)?
            .with_axle_section(inputs.axle),
    );
    let names: HashSet<&str> = parts.iter().map(String::as_str).collect();
    let mut found = Vec::new();
    for (index, name) in parts.iter().enumerate().skip(shard).step_by(shards) {
        let path = format!("{PART_FOLDER}/{name}");
        let plain = plain_part(name, &names).filter(|_| moved_target(&ldraw, name).is_none());
        let extraction = extractor.extract(&path);
        if let Some(plain) = plain {
            let from = patch_path(plain);
            if lacks_a_declared_seat(&extraction, &extractor.extract(&from)) {
                let [own, seats] = [&path, &from].map(|part| snaps.snaps(part).connectors);
                if let Ok(measured) = measure_same_seats(&ldraw, &path, &from, &own, &seats) {
                    found.push((
                        index,
                        json!({
                            "part": name.trim_end_matches(PART_EXTENSION),
                            "from": plain,
                            "sameSeats": measured,
                        }),
                    ));
                }
            }
        }
        let receptors = extractor.missing_drawn_receptors(&path, &extraction);
        if receptors.is_empty() {
            continue;
        }
        let rows = receptors
            .iter()
            .map(drawn_receptor_json)
            .collect::<Result<Vec<_>, _>>()?;
        found.push((
            index,
            json!({
                "part": name.trim_end_matches(PART_EXTENSION),
                "title": title(&ldraw, &path)?,
                "receptors": rows,
            }),
        ));
    }
    Ok(found)
}

fn survey(
    roots: [&Path; 3],
    verified: &HashSet<String>,
    inputs: &ExtractionInputs,
    out: &str,
) -> Result<usize, String> {
    let parts = library_parts(&DirectoryLibrary::new(roots[0])?);
    let shards = std::thread::available_parallelism().map_or(1, usize::from);
    let mut rows: Vec<(usize, Value)> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..shards)
            .map(|shard| {
                let parts = &parts;
                scope.spawn(move || survey_shard(roots, verified, inputs, parts, (shard, shards)))
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .map_err(|_| "a survey shard panicked".to_string())?
            })
            .collect::<Result<Vec<_>, String>>()
    })?
    .into_iter()
    .flatten()
    .collect();
    rows.sort_by_key(|(index, _)| *index);
    let listed: Vec<Value> = rows.into_iter().map(|(_, row)| row).collect();
    let pretty = serde_json::to_string_pretty(&listed).map_err(|e| e.to_string())? + "\n";
    fs::write(out, pretty).map_err(|e| format!("{out}: {e}"))?;
    Ok(listed.len())
}

fn y_up(v: Vec3) -> Vec3 {
    [v[0], -v[1], -v[2]].map(|c| c + 0.0)
}

fn round_trip(
    library: &LazyLibrary,
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    group: &str,
    measured: &Measured,
) -> Result<(), String> {
    let shadow = MemoryLibrary(HashMap::new());
    let path = patch_path(&entry.part);
    let extraction = ShadowSnaps::new(library, &shadow)
        .patched(ShadowPatches {
            files: patches,
            verified,
            copies: &[],
        })
        .snaps(&path);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let mut faces = Vec::new();
    for connector in extraction
        .connectors
        .iter()
        .filter(|c| c.source == Source::Patch)
    {
        faces.extend(mating_faces(connector).map_err(|e| format!("{path}: {e:?}"))?);
    }
    for face in &measured.faces {
        for gender in [Gender::Male, Gender::Female] {
            let found = faces.iter().filter(|f| {
                f.gender == gender
                    && f.status == status
                    && f.group.as_deref() == Some(group)
                    && (0..3).all(|k| {
                        identifies(f.origin[k] - y_up(face.origin)[k])
                            && identifies(f.axis[k] - y_up(face.normal)[k])
                    })
                    && f.sections.len() == 1
                    && identified_radius(face.radius).is_ok_and(|r| f.sections[0].size == r)
                    && f.sections[0].length == 0.0
                    && f.caps == 0
                    && !f.slide
            });
            if found.count() != 1 {
                return Err(format!(
                    "{path}: the patch does not read back as one {gender:?} face at {:?}",
                    face.origin
                ));
            }
        }
    }
    if faces.len() != 2 * measured.faces.len() {
        return Err(format!(
            "{path}: the patch reads back as {} faces",
            faces.len()
        ));
    }
    Ok(())
}

fn referrers(root: &Path) -> Result<HashMap<String, BTreeSet<String>>, String> {
    let mut by_child: HashMap<String, BTreeSet<String>> = HashMap::new();
    for folder in ["parts", "parts/s"] {
        let listing = fs::read_dir(root.join(folder)).map_err(|e| format!("{folder}: {e}"))?;
        for entry in listing.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.ends_with(".dat") {
                continue;
            }
            let path = format!("{folder}/{name}");
            let Ok(source) = fs::read_to_string(entry.path()) else {
                continue;
            };
            for line in parse(&source).lines {
                if let Line::Subfile { reference, .. } = line {
                    let child = reference.replace('\\', "/").to_lowercase();
                    for candidate in [format!("parts/{child}"), format!("p/{child}")] {
                        by_child.entry(candidate).or_default().insert(path.clone());
                    }
                }
            }
        }
    }
    Ok(by_child)
}

fn shadow_files(root: &Path) -> Vec<String> {
    let mut files = Vec::new();
    for folder in ["parts", "parts/s", "p"] {
        let Ok(listing) = fs::read_dir(root.join(folder)) else {
            continue;
        };
        for entry in listing.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(PART_EXTENSION) {
                files.push(format!("{folder}/{name}"));
            }
        }
    }
    files.sort();
    files
}

fn sphere_geometry(
    library: &LazyLibrary,
    path: &str,
) -> Result<brick_ldraw::flatten::Flattened, String> {
    let every = |_: &str| true;
    Flattener::new(library, Lod::Standard, &[])
        .recording_spans(&every)
        .flatten(path)
        .map_err(|e| format!("{path}: {e:?}"))
}

fn declared_spheres(
    library: &LazyLibrary,
    shadow_root: &Path,
    vocabulary: &SectionVocabulary,
) -> Result<Vec<DeclaredSphere>, String> {
    let mut declared = Vec::new();
    for path in shadow_files(shadow_root) {
        let text =
            fs::read_to_string(shadow_root.join(&path)).map_err(|e| format!("{path}: {e}"))?;
        if !text.contains("bounding=sph") {
            continue;
        }
        let mut flat = None;
        for line in text.lines().map(str::trim) {
            if !line.starts_with(SNAP_PREFIX) {
                continue;
            }
            let Some(Ok(parsed)) = parse_metas(line).into_iter().next() else {
                continue;
            };
            let Meta::Snap(connector) = parsed.meta else {
                continue;
            };
            let Some((group, Gender::Male, radius)) = grouped_sphere(&connector) else {
                continue;
            };
            let Shape::Generic { matching, .. } = connector.shape else {
                continue;
            };
            if vocabulary.sphere_size(Gender::Male, radius) != Some(radius) {
                continue;
            }
            if flat.is_none() {
                flat = sphere_geometry(library, &path).ok();
            }
            let Some(flat) = flat.as_ref() else {
                break;
            };
            let centre = connector.placement.apply([0.0; 3]);
            let ball = shell_at(flat, centre, vocabulary)
                .is_some_and(|shell| shell.gender == Gender::Male && shell.size == Some(radius));
            if !ball {
                continue;
            }
            declared.push(DeclaredSphere {
                part: path.clone(),
                line: line.to_string(),
                group: group.to_string(),
                radius,
                matching,
            });
        }
    }
    Ok(declared)
}

fn sphere_snap_line(shell: &Shell, family: &DeclaredSphere) -> Result<String, String> {
    let gender = match shell.gender {
        Gender::Male => "M",
        Gender::Female => "F",
    };
    let matching = match family.matching {
        None => "",
        Some(GenericMatch::Size) => " [match=size]",
        Some(GenericMatch::Group) => " [match=group]",
    };
    let pos: Vec<String> = shell
        .centre
        .iter()
        .map(|&c| written(c).map(number))
        .collect::<Result<_, _>>()?;
    Ok(format!(
        "0 !LDCAD SNAP_GEN [group={}] [gender={gender}] [bounding=sph {}]{matching} [pos={}] [ori=1 0 0 0 1 0 0 0 1]",
        family.group,
        number(family.radius),
        pos.join(" "),
    ))
}

fn measure_spheres(
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    declared: &[DeclaredSphere],
    vocabulary: &SectionVocabulary,
    entry: &Entry,
    source: &Value,
) -> Result<SpherePatch, String> {
    let path = patch_path(&entry.part);
    let flat = sphere_geometry(library, &path)?;
    let found = shells(&flat, vocabulary);
    if found.is_empty() {
        return Err(format!("{path}: no spherical shell surrounds a centre"));
    }
    let held: Vec<Vec3> = ShadowSnaps::new(library, shadow)
        .snaps(&path)
        .connectors
        .iter()
        .filter(|c| {
            matches!(
                c.shape,
                Shape::Generic {
                    bounding: Bounding::Sphere { .. },
                    ..
                }
            )
        })
        .map(|c| Affine::LDRAW_TO_Y_UP.apply(c.placement.apply([0.0; 3])))
        .collect();
    let mut spheres = Vec::new();
    let mut reported = Vec::new();
    for shell in found {
        if held
            .iter()
            .any(|&at| (0..3).all(|k| identifies(at[k] - shell.centre[k])))
        {
            return Err(format!(
                "{path}: the shadow library already holds a sphere at {:?}",
                shell.centre
            ));
        }
        let Some(size) = shell.size else {
            reported.push(shell);
            continue;
        };
        let families: Vec<usize> = declared
            .iter()
            .enumerate()
            .filter(|(_, family)| family.radius == size)
            .map(|(index, _)| index)
            .collect();
        let kinds: BTreeSet<&str> = families
            .iter()
            .map(|&index| declared[index].group.as_str())
            .collect();
        match families.first() {
            Some(&family) if kinds.len() == 1 => {
                let line = sphere_snap_line(&shell, &declared[family])?;
                spheres.push((shell, family, line));
            }
            _ => reported.push(shell),
        }
    }
    if spheres.is_empty() {
        return Err(format!(
            "{path}: no shell identifies to a declared grouped sphere of a SNAP section size"
        ));
    }
    let title = title(library, &path)?;
    let mut lines = header(&title, &entry.added, source);
    lines.extend(spheres.iter().map(|(_, _, line)| line.clone()));
    Ok(SpherePatch {
        title,
        spheres,
        reported,
        text: lines.join("\n") + "\n",
    })
}

fn gender_letter(gender: Gender) -> &'static str {
    match gender {
        Gender::Male => "M",
        Gender::Female => "F",
    }
}

fn sphere_json(shell: &Shell, family: &DeclaredSphere, line: &str) -> Value {
    json!({
        "snap": line,
        "centre": vector(shell.centre),
        "size": family.radius,
        "inner": decimal(shell.inner),
        "outer": decimal(shell.outer),
        "gender": gender_letter(shell.gender),
        "outward": decimal(shell.outward),
        "area": decimal(shell.area),
        "declared": {
            "part": family.part,
            "snap": family.line,
        },
    })
}

fn reported_json(shell: &Shell) -> Value {
    json!({
        "centre": vector(shell.centre),
        "inner": decimal(shell.inner),
        "outer": decimal(shell.outer),
        "gender": gender_letter(shell.gender),
        "reason": "no single declared grouped sphere of a SNAP section size identifies this shell",
    })
}

fn sphere_round_trip(
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    entry: &Entry,
    patch: &SpherePatch,
) -> Result<(), String> {
    let path = patch_path(&entry.part);
    let status = if entry.status == VERIFIED {
        Status::Verified
    } else {
        Status::Unverified
    };
    let upstream = ShadowFiles::Directory(shadow);
    let generated = ShadowFiles::Generated(patches);
    let mut connectors = ShadowSnaps::new(library, &upstream)
        .patched(ShadowPatches {
            files: &generated,
            verified,
            copies: &[],
        })
        .snaps(&path)
        .connectors;
    brick_extract::grouped_balls::promote(library, &path, &mut connectors);
    for (shell, _, line) in &patch.spheres {
        let [expected] = extracted(library, &path, std::slice::from_ref(line))
            .try_into()
            .map_err(|_| format!("{path}: {line} isn't one connector"))?;
        let read = connectors.iter().filter(|kept| {
            kept.source == Source::Patch
                && kept.status == status
                && kept.group == expected.group
                && kept.placement == expected.placement
                && matches!(
                    (kept.shape.clone(), expected.shape.clone()),
                    (
                        Shape::Generic {
                            gender: kept_gender,
                            bounding: Bounding::Sphere { radius: kept_radius },
                            free_placement: true,
                            ..
                        },
                        Shape::Generic {
                            gender,
                            bounding: Bounding::Sphere { radius },
                            ..
                        },
                    ) if kept_gender == gender && kept_radius == radius
                )
        });
        if read.count() != 1 {
            return Err(format!(
                "{path}: the shell at {:?} doesn't read back as one ball joint",
                shell.centre
            ));
        }
    }
    Ok(())
}

fn coverage(
    ldraw: &Path,
    library: &LazyLibrary,
    shadow: &LazyLibrary,
    patches: &MemoryLibrary,
    verified: &HashSet<String>,
    patched: &HashSet<String>,
) -> Result<Value, String> {
    let by_child = referrers(ldraw)?;
    let mut reached: BTreeSet<String> = patched.iter().cloned().collect();
    let mut queue: Vec<String> = reached.iter().cloned().collect();
    while let Some(path) = queue.pop() {
        for parent in by_child.get(&path).into_iter().flatten() {
            if reached.insert(parent.clone()) {
                queue.push(parent.clone());
            }
        }
    }
    let upstream = ShadowFiles::Directory(shadow);
    let generated = ShadowFiles::Generated(patches);
    let mut snaps = ShadowSnaps::new(library, &upstream).patched(ShadowPatches {
        files: &generated,
        verified,
        copies: &[],
    });
    let mut rows = Vec::new();
    for path in reached {
        let extraction = snaps.snaps(&path);
        let mut faces = Vec::new();
        for connector in extraction
            .connectors
            .iter()
            .filter(|c| c.source == Source::Patch)
        {
            for face in mating_faces(connector).map_err(|e| format!("{path}: {e:?}"))? {
                faces.push(json!({
                    "gender": format!("{:?}", face.gender),
                    "origin": vector(face.origin),
                    "sixteenths": face.sixteenths,
                    "axis": vector(face.axis),
                    "radius": face.sections.first().map(|s| s.size),
                    "status": format!("{:?}", face.status),
                }));
            }
        }
        rows.push(json!({
            "part": path,
            "title": title(library, &path).unwrap_or_default(),
            "patched": patched.contains(&path),
            "faces": faces,
        }));
    }
    Ok(Value::Array(rows))
}

fn faces_json(measured: &Measured) -> Result<Value, String> {
    let faces: Vec<Value> = measured
        .faces
        .iter()
        .map(|face| {
            Ok(json!({
                "origin": face.origin.map(|c| written(c).unwrap_or(c)),
                "normal": vector(face.normal),
                "radius": identified_radius(face.radius)?,
            }))
        })
        .collect::<Result<_, String>>()?;
    Ok(json!({
        "title": measured.title,
        "band": measured.band,
        "faces": faces,
        "clearsInherited": measured.clears,
    }))
}

fn ldraw_shadow_source(lock: &Value) -> Value {
    lock["audit"]["connectivity"]["source"].clone()
}

fn ldraw_source(lock: &Value) -> Result<Value, String> {
    let entry = &lock["catalog"][LDRAW_LIBRARY];
    let files = entry["files"]
        .as_object()
        .ok_or("lock has no pinned LDraw archive")?;
    let (archive, sha256) = files
        .iter()
        .next()
        .ok_or("lock pins no LDraw archive file")?;
    Ok(json!({
        "repo": entry["source"]["repo"],
        "commit": entry["source"]["commit"],
        "archive": archive,
        "sha256": sha256,
    }))
}

fn run() -> Result<bool, String> {
    let mut values = HashMap::new();
    let mut check = false;
    let mut raw = std::env::args().skip(1);
    while let Some(flag) = raw.next() {
        if flag == "--check" {
            check = true;
        } else {
            values.insert(flag, raw.next().unwrap_or_default());
        }
    }
    let take = |k: &str| values.get(k).cloned().ok_or(format!("missing {k}"));
    let ldraw_root = PathBuf::from(take("--ldraw")?);
    let library = LazyLibrary::new(ldraw_root.clone());
    let patches_root = PathBuf::from(take("--patches")?);
    let manifest_path = patches_root.join("manifest.json");
    let read_json = |path: &Path| -> Result<Value, String> {
        serde_json::from_slice(&fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?)
            .map_err(|e| format!("{}: {e}", path.display()))
    };
    let mut manifest = read_json(&manifest_path)?;
    let source = ldraw_source(&read_json(Path::new(&take("--lock")?))?)?;
    let list = entries(&manifest)?;
    let patched: HashSet<String> = list.iter().map(|e| patch_path(&e.part)).collect();
    let verified = verified_patch_paths(&manifest);
    let shadow = values
        .get("--shadow")
        .map(|root| LazyLibrary::new(PathBuf::from(root)));
    let shadow_source = ldraw_shadow_source(&read_json(Path::new(&take("--lock")?))?);
    let rows: Vec<Value> = manifest["patches"].as_array().cloned().unwrap_or_default();
    let mut texts = HashMap::new();
    let mut measured_rows: Vec<(Value, Option<Value>)> = Vec::new();
    let mut faces_checks = Vec::new();
    let mut sections_checks = Vec::new();
    let mut caps_checks = Vec::new();
    let mut gender_checks = Vec::new();
    let mut position_checks = Vec::new();
    let mut drawn_checks = Vec::new();
    let mut sphere_checks = Vec::new();
    let mut declared: Option<Vec<DeclaredSphere>> = None;
    let vocabulary = values
        .get("--vocabulary")
        .map(|path| read_section_vocabulary(Path::new(path)))
        .transpose()?;
    let probe = values
        .get("--inferred")
        .map(|inferred| {
            read_json(Path::new(inferred))?["cavityProbe"]
                .as_str()
                .map(str::to_string)
                .ok_or(format!("{inferred}: cavityProbe must be a part path"))
        })
        .transpose()?;
    let axle = values
        .get("--inferred")
        .map(|inferred| {
            read_json(Path::new(inferred))?["axleProbe"]
                .as_str()
                .map(str::to_string)
                .ok_or(format!("{inferred}: axleProbe must be a part path"))
        })
        .transpose()?
        .unwrap_or_default();
    let table = values
        .get("--primitives")
        .map(|path| PrimitiveTable::from_json(&read_json(Path::new(path))?))
        .transpose()?;
    let mut features = match (&vocabulary, &probe) {
        (Some(vocabulary), Some(probe)) => Some(
            InferredFeatures::new(&library, vocabulary.clone(), probe)?.with_axle_section(&axle),
        ),
        _ => None,
    };
    let inputs = match (&table, &vocabulary, &probe) {
        (Some(table), Some(vocabulary), Some(probe)) => Some(ExtractionInputs {
            table,
            vocabulary,
            probe,
            axle: &axle,
        }),
        _ => None,
    };
    if let Some(out) = values.get("--survey") {
        let (Some(inputs), Some(shadow_root)) = (inputs.as_ref(), values.get("--shadow")) else {
            return Err(
                "--survey needs --shadow, --primitives, --vocabulary and --inferred".to_string(),
            );
        };
        let roots = [
            ldraw_root.as_path(),
            Path::new(shadow_root),
            patches_root.as_path(),
        ];
        let count = survey(roots, &verified, inputs, out)?;
        println!("shadow-patches: {count} findings listed in {out}: a drawn stud receptor that no tier holds, or a print that lacks a seat of the plain part it is drawn like");
        return Ok(true);
    }
    let mut drawn: Option<Extractor> = match (&inputs, shadow.as_ref()) {
        (Some(inputs), Some(shadow)) => Some(ConnectorExtractor::new(
            ShadowSnaps::new(&library, shadow),
            PrimitiveConnectors::new(&library, inputs.table.clone()),
            InferredFeatures::new(&library, inputs.vocabulary.clone(), inputs.probe)?
                .with_axle_section(inputs.axle),
        )),
        _ => None,
    };
    let mut seat_checks = Vec::new();
    for (entry, row) in list.iter().zip(&rows) {
        match &entry.feature {
            Feature::SameSeats { from } => {
                texts.insert(
                    patch_path(&entry.part),
                    same_seats_text(&library, shadow.as_ref(), entry, from, &source)?,
                );
                seat_checks.push((measured_rows.len(), entry, patch_path(from)));
                measured_rows.push((Value::Null, None));
            }
            Feature::CouplingFaces { id, group } => {
                let measured = measure(&library, &entry.part, &patched)?;
                texts.insert(
                    patch_path(&entry.part),
                    patch_text(entry, id, group, &measured, &source)?,
                );
                measured_rows.push((faces_json(&measured)?, None));
                faces_checks.push((entry, group, measured));
            }
            Feature::MeasuredSections { snap, twin } => {
                let upstream = upstream_snaps(&entry.part, row, shadow.as_ref())?;
                let sections = measure_sections(&library, entry, *snap, *twin, &upstream, &source)?;
                texts.insert(patch_path(&entry.part), sections.text.clone());
                measured_rows.push((
                    json!({
                        "title": sections.title,
                        "replacedSecs": sections.replaced,
                        "secs": secs_text(&sections.measured),
                    }),
                    Some(json!({ "source": shadow_source, "snaps": upstream })),
                ));
                sections_checks.push((entry, upstream, sections));
            }
            Feature::MeasuredCaps { snap } => {
                let upstream = upstream_snaps(&entry.part, row, shadow.as_ref())?;
                let patch = measure_caps(&library, entry, *snap, &upstream, &source)?;
                texts.insert(patch_path(&entry.part), patch.text.clone());
                measured_rows.push((
                    json!({
                        "title": patch.title,
                        "replacedCaps": patch.replaced,
                        "caps": caps_word(patch.caps),
                        "ends": { "start": reading_json(patch.ends[0]), "far": reading_json(patch.ends[1]) },
                    }),
                    Some(json!({ "source": shadow_source, "snaps": upstream })),
                ));
                caps_checks.push((entry, upstream, *snap, patch));
            }
            Feature::MeasuredGender { snap } => {
                let features = features.as_mut().ok_or(format!(
                    "a {MEASURED_GENDER} entry needs --vocabulary and --inferred"
                ))?;
                let shadow_files = shadow
                    .as_ref()
                    .ok_or(format!("a {MEASURED_GENDER} entry needs --shadow"))?;
                let upstream = upstream_snaps(&entry.part, row, shadow.as_ref())?;
                let patch = match measure_gender(
                    &library,
                    shadow_files,
                    features,
                    entry,
                    *snap,
                    &upstream,
                    &source,
                )? {
                    GenderMeasurement::Contradicted(patch) => patch,
                    GenderMeasurement::MatchesMale(reason) => return Err(reason),
                };
                texts.insert(patch_path(&entry.part), patch.text.clone());
                measured_rows.push((
                    json!({
                        "title": patch.title,
                        "replacedSnap": patch.replaced,
                        "gender": "F",
                        "openReceptors": patch.positions,
                    }),
                    Some(json!({ "source": shadow_source, "snaps": upstream })),
                ));
                gender_checks.push((entry, upstream, *snap));
            }
            Feature::MeasuredPosition { snap } => {
                let upstream = upstream_snaps(&entry.part, row, shadow.as_ref())?;
                let patch = measure_position(&library, entry, *snap, &upstream, &source)?;
                texts.insert(patch_path(&entry.part), patch.text.clone());
                let walls: serde_json::Map<String, Value> = patch
                    .walls
                    .iter()
                    .map(|(axis, found)| {
                        (
                            AXIS_NAMES[*axis].to_string(),
                            json!(found.map(|w| number(w).parse::<f64>().unwrap_or(w))),
                        )
                    })
                    .collect();
                measured_rows.push((
                    json!({
                        "title": patch.title,
                        "replacedPos": patch.replaced,
                        "pos": patch.position.map(number).join(" "),
                        "walls": walls,
                    }),
                    Some(json!({ "source": shadow_source, "snaps": upstream })),
                ));
                position_checks.push((entry, upstream, *snap, patch));
            }
            Feature::OpenSlots => {
                let text = fs::read_to_string(patches_root.join(patch_path(&entry.part)))
                    .map_err(|e| format!("{}: {e}", entry.part))?;
                let slots = measure_open_slots(&library, entry, &text)?;
                texts.insert(patch_path(&entry.part), text);
                measured_rows.push((
                    json!({
                        "title": title(&library, &patch_path(&entry.part))?,
                        "slots": slots,
                    }),
                    None,
                ));
            }
            Feature::AxleBands => {
                let text = fs::read_to_string(patches_root.join(patch_path(&entry.part)))
                    .map_err(|e| format!("{}: {e}", entry.part))?;
                let bands = measure_axle_bands(&library, entry, &text)?;
                texts.insert(patch_path(&entry.part), text);
                measured_rows.push((
                    json!({
                        "title": title(&library, &patch_path(&entry.part))?,
                        "bands": bands,
                    }),
                    None,
                ));
            }
            Feature::CornerPockets => {
                let text = fs::read_to_string(patches_root.join(patch_path(&entry.part)))
                    .map_err(|e| format!("{}: {e}", entry.part))?;
                let pockets = measure_corner_pockets(&library, entry, &text)?;
                texts.insert(patch_path(&entry.part), text);
                measured_rows.push((
                    json!({
                        "title": title(&library, &patch_path(&entry.part))?,
                        "pockets": pockets,
                    }),
                    None,
                ));
            }
            Feature::DrawnReceptors => {
                let extractor = drawn.as_mut().ok_or(format!(
                    "a {DRAWN_RECEPTORS} entry needs --shadow, --primitives, --vocabulary and --inferred"
                ))?;
                let patch = measure_drawn_receptors(&library, extractor, entry, &source)?;
                texts.insert(patch_path(&entry.part), patch.text.clone());
                let receptors = patch
                    .receptors
                    .iter()
                    .map(drawn_receptor_json)
                    .collect::<Result<Vec<_>, _>>()?;
                let measured_copy = GeometryCopy::measured(&library, &entry.part)
                    .ok_or(format!("{} draws no geometry", entry.part))?;
                texts.insert(
                    faces_path(&entry.part),
                    format!("{}\n", measured_copy.faces),
                );
                let geometry = measured_copy.json();
                measured_rows.push((
                    json!({ "title": patch.title, "receptors": receptors, "geometry": geometry }),
                    None,
                ));
                drawn_checks.push((entry, patch));
            }
            Feature::MeasuredSpheres => {
                let shadow_files = shadow
                    .as_ref()
                    .ok_or(format!("a {MEASURED_SPHERES} entry needs --shadow"))?;
                if declared.is_none() {
                    let root = values
                        .get("--shadow")
                        .ok_or(format!("a {MEASURED_SPHERES} entry needs --shadow"))?;
                    let vocabulary = vocabulary
                        .as_ref()
                        .ok_or(format!("a {MEASURED_SPHERES} entry needs --vocabulary"))?;
                    declared = Some(declared_spheres(&library, Path::new(root), vocabulary)?);
                }
                let vocabulary = vocabulary
                    .as_ref()
                    .ok_or(format!("a {MEASURED_SPHERES} entry needs --vocabulary"))?;
                let families = declared.as_deref().unwrap_or_default();
                let patch =
                    measure_spheres(&library, shadow_files, families, vocabulary, entry, &source)?;
                texts.insert(patch_path(&entry.part), patch.text.clone());
                let spheres: Vec<Value> = patch
                    .spheres
                    .iter()
                    .map(|(shell, family, line)| sphere_json(shell, &families[*family], line))
                    .collect();
                let reported: Vec<Value> = patch.reported.iter().map(reported_json).collect();
                measured_rows.push((
                    json!({ "title": patch.title, "spheres": spheres, "reported": reported }),
                    None,
                ));
                sphere_checks.push((entry, patch));
            }
        }
    }
    let refusal_rows: Vec<Value> = manifest[REFUSALS].as_array().cloned().unwrap_or_default();
    let mut refused_rows = Vec::new();
    for (entry, row) in refusals(&manifest)?.iter().zip(&refusal_rows) {
        let Feature::MeasuredGender { snap } = entry.feature else {
            return Err(format!(
                "{}: a refusal must be {MEASURED_GENDER}",
                entry.part
            ));
        };
        let features = features.as_mut().ok_or(format!(
            "a {MEASURED_GENDER} refusal needs --vocabulary and --inferred"
        ))?;
        let shadow_files = shadow
            .as_ref()
            .ok_or(format!("a {MEASURED_GENDER} refusal needs --shadow"))?;
        let upstream = upstream_snaps(&entry.part, row, shadow.as_ref())?;
        let reason = match measure_gender(
            &library,
            shadow_files,
            features,
            entry,
            snap,
            &upstream,
            &source,
        )? {
            GenderMeasurement::MatchesMale(reason) => reason,
            GenderMeasurement::Contradicted(_) => {
                return Err(format!(
                    "{}: snap {snap} now measures as a male its geometry contradicts; patch it instead of refusing it",
                    entry.part
                ))
            }
        };
        refused_rows.push((
            json!({ "reason": reason }),
            json!({ "source": shadow_source, "snaps": upstream }),
        ));
    }
    let patch_library = MemoryLibrary(texts.clone());
    for (entry, group, measured) in &faces_checks {
        round_trip(&library, &patch_library, &verified, entry, group, measured)?;
    }
    for (entry, upstream, sections) in &sections_checks {
        sections_round_trip(
            &library,
            upstream,
            &patch_library,
            &verified,
            entry,
            sections,
        )?;
    }
    for (entry, upstream, snap, patch) in &caps_checks {
        caps_round_trip(
            &library,
            upstream,
            &patch_library,
            &verified,
            entry,
            *snap,
            patch,
        )?;
    }
    for (entry, upstream, snap, patch) in &position_checks {
        position_round_trip(
            &library,
            upstream,
            &patch_library,
            &verified,
            entry,
            *snap,
            patch,
        )?;
    }
    if let (Some(shadow_files), Some(inputs)) = (shadow.as_ref(), inputs.as_ref()) {
        for (entry, patch) in &drawn_checks {
            drawn_round_trip(
                &library,
                shadow_files,
                &patch_library,
                &verified,
                inputs,
                entry,
                patch,
            )?;
        }
    }
    if let Some(shadow_files) = shadow.as_ref() {
        for (entry, upstream, snap) in &gender_checks {
            gender_round_trip(
                &library,
                shadow_files,
                upstream,
                &patch_library,
                &verified,
                entry,
                *snap,
            )?;
        }
    }
    if !seat_checks.is_empty() {
        let shadow_files = shadow
            .as_ref()
            .ok_or(format!("a {SAME_SEATS} entry needs --shadow"))?;
        let upstream = ShadowFiles::Directory(shadow_files);
        let generated = ShadowFiles::Generated(&patch_library);
        let mut unpatched = ShadowSnaps::new(&library, &upstream);
        let mut patched = ShadowSnaps::new(&library, &upstream).patched(ShadowPatches {
            files: &generated,
            verified: &verified,
            copies: &[],
        });
        for (row, entry, from) in seat_checks {
            let path = patch_path(&entry.part);
            let seats = patched.snaps(&from).connectors;
            let own = unpatched.snaps(&path).connectors;
            measured_rows[row].0 = measure_same_seats(&library, &path, &from, &own, &seats)?;
            let read_back = patched.snaps(&path).connectors;
            if !has_every_seat(&read_back, &seats) {
                return Err(format!(
                    "{path}: the patch doesn't read back as every seat of {from}"
                ));
            }
        }
    }
    if let Some(report) = values.get("--report") {
        let shadow = shadow.as_ref().ok_or("--report needs --shadow")?;
        let rows = coverage(
            &ldraw_root,
            &library,
            shadow,
            &patch_library,
            &verified,
            &patched,
        )?;
        let pretty = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())? + "\n";
        fs::write(report, pretty).map_err(|e| format!("{report}: {e}"))?;
    }
    let mut updated = manifest.clone();
    updated["ldraw"] = source;
    if let Some(shadow_files) = shadow.as_ref() {
        for (entry, patch) in &sphere_checks {
            sphere_round_trip(
                &library,
                shadow_files,
                &patch_library,
                &verified,
                entry,
                patch,
            )?;
        }
    }
    if let Some(rows) = updated["patches"].as_array_mut() {
        for (row, (measured, upstream)) in rows.iter_mut().zip(measured_rows) {
            row["measured"] = measured;
            if let Some(upstream) = upstream {
                row["upstream"] = upstream;
            }
        }
    }
    if let Some(rows) = updated[REFUSALS].as_array_mut() {
        for (row, (measured, upstream)) in rows.iter_mut().zip(refused_rows) {
            row["measured"] = measured;
            row["upstream"] = upstream;
        }
    }
    let unlisted: Vec<String> = patch_files(&patches_root)?
        .into_iter()
        .filter(|path| !texts.contains_key(path))
        .collect();
    if !unlisted.is_empty() {
        return Err(format!(
            "{} has no manifest entry for {}: add the entry or delete the file",
            manifest_path.display(),
            unlisted.join(", ")
        ));
    }
    let mut drift = Vec::new();
    if updated != manifest {
        drift.push(manifest_path.display().to_string());
    }
    let mut paths: Vec<&String> = texts.keys().collect();
    paths.sort();
    for path in paths {
        let file = patches_root.join(path);
        if fs::read_to_string(&file).ok().as_ref() != texts.get(path) {
            drift.push(file.display().to_string());
        }
    }
    if check {
        for file in &drift {
            eprintln!("shadow-patches: {file} differs from its measurement");
        }
        return Ok(drift.is_empty());
    }
    manifest = updated;
    for (path, text) in &texts {
        let file = patches_root.join(path);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        fs::write(&file, text).map_err(|e| format!("{}: {e}", file.display()))?;
    }
    let pretty = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())? + "\n";
    fs::write(&manifest_path, pretty).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    for file in drift {
        println!("wrote {file}");
    }
    Ok(true)
}

fn patch_files(patches_root: &Path) -> Result<BTreeSet<String>, String> {
    let mut files = BTreeSet::new();
    let mut folders: Vec<PathBuf> = PATCH_FOLDERS
        .iter()
        .map(|folder| patches_root.join(folder))
        .filter(|folder| folder.is_dir())
        .collect();
    while let Some(folder) = folders.pop() {
        let entries = fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        for entry in entries {
            let path = entry
                .map_err(|e| format!("{}: {e}", folder.display()))?
                .path();
            if path.is_dir() {
                folders.push(path);
            } else if let Ok(inside) = path.strip_prefix(patches_root) {
                files.insert(inside.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    Ok(files)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("shadow-patches: {error}");
            ExitCode::FAILURE
        }
    }
}
