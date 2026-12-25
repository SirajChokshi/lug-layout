use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_compile::vehicle::{parts_join, PartFace};
use brick_compile_cli::{read_json, read_section_vocabulary, verified_patch_paths, LazyLibrary};
use brick_connect::{Gender, Mate, MatingFace, Shape, SnapShape};
use brick_extract::{
    published_faces, ConnectorExtractor, GeometryCopy, InferredFeatures, Issue,
    PrimitiveConnectors, PrimitiveTable, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::ldraw::parse;
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_ldraw::model::{bake_model, official_reference, ModelInstance};
use brick_math::affine::{Affine, Vec3};
use brick_math::units::SIXTEENTHS_PER_LDU;
use serde_json::{json, Value};

const PATCH_MANIFEST: &str = "manifest.json";
const MODEL_EXTENSIONS: [&str; 2] = ["mpd", "ldr"];
const OPPOSED: f64 = 1e-6;
const COAXIAL_LDU: f64 = 0.02;
const LINE_CELL_LDU: f64 = 0.5;
const DIRECTION_STEPS: f64 = 1000.0;
const NEAR_REACH_LDU: f64 = 2.0;
const EXAMPLES: usize = 6;
const TOP_ROWS: usize = 60;
const NEIGHBOURS: usize = 4;
const CLASS_SAMPLES: usize = 4;

struct Args {
    ldraw: PathBuf,
    shadow: PathBuf,
    patches: PathBuf,
    primitives: PathBuf,
    inferred: PathBuf,
    vocabulary: PathBuf,
    models: PathBuf,
    out: PathBuf,
    faces: Vec<String>,
    samples: Option<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let take = |flag: &str| -> Result<PathBuf, String> {
        argv.iter()
            .position(|a| a == flag)
            .and_then(|i| argv.get(i + 1))
            .map(PathBuf::from)
            .ok_or(format!("missing {flag}"))
    };
    Ok(Args {
        ldraw: take("--ldraw")?,
        shadow: take("--shadow")?,
        patches: take("--patches")?,
        primitives: take("--primitives")?,
        inferred: take("--inferred")?,
        vocabulary: take("--vocabulary")?,
        models: take("--models")?,
        out: take("--out")?,
        samples: take("--samples").ok(),
        faces: argv
            .iter()
            .position(|a| a == "--faces")
            .and_then(|i| argv.get(i + 1))
            .map(|list| list.split(',').map(str::to_string).collect())
            .unwrap_or_default(),
    })
}

struct PartKind {
    title: String,
    faces: Vec<MatingFace>,
    exact: Vec<PartFace>,
    shapes: Vec<Option<SnapShape>>,
    generic: Vec<String>,
    disagreements: Vec<String>,
}

struct WorldFace {
    instance: usize,
    face: usize,
    origin: Vec3,
    axis: Vec3,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Held {
    Exact,
    OffLattice,
    Refused,
    Alone,
    GenericOnly,
    Faceless,
}

impl Held {
    fn name(self) -> &'static str {
        match self {
            Held::Exact => "held",
            Held::OffLattice => "heldOnlyOffTheLattice",
            Held::Refused => "linedUpButRefused",
            Held::Alone => "nothingLinedUp",
            Held::GenericOnly => "onlyGenericSnaps",
            Held::Faceless => "noConnectors",
        }
    }
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn unit(a: Vec3) -> Option<Vec3> {
    let length = dot(a, a).sqrt();
    (length > 0.0).then(|| a.map(|c| c / length))
}

fn world_face(
    matrix: &Affine,
    instance: usize,
    face: usize,
    local: &MatingFace,
) -> Option<WorldFace> {
    let origin = matrix.apply(local.origin);
    let tip = matrix.apply([0, 1, 2].map(|k| local.origin[k] + local.axis[k]));
    Some(WorldFace {
        instance,
        face,
        origin,
        axis: unit(sub(tip, origin))?,
    })
}

fn line_basis(axis: Vec3) -> (Vec3, [Vec3; 2]) {
    let quantized = axis.map(|c| (c * DIRECTION_STEPS).round() / DIRECTION_STEPS);
    let lead = quantized.iter().copied().find(|c| *c != 0.0).unwrap_or(1.0);
    let canonical = if lead < 0.0 {
        quantized.map(|c| -c + 0.0)
    } else {
        quantized
    };
    let seed = if canonical[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let along = dot(seed, canonical);
    let first = unit(sub(seed, canonical.map(|c| c * along))).unwrap_or([0.0, 0.0, 1.0]);
    let second = [
        canonical[1] * first[2] - canonical[2] * first[1],
        canonical[2] * first[0] - canonical[0] * first[2],
        canonical[0] * first[1] - canonical[1] * first[0],
    ];
    (canonical, [first, second])
}

type LineKey = ([i64; 3], [i64; 2]);

fn line_keys(face: &WorldFace) -> (LineKey, [f64; 2]) {
    let (canonical, basis) = line_basis(face.axis);
    let at = [dot(face.origin, basis[0]), dot(face.origin, basis[1])];
    (
        (
            canonical.map(|c| (c * DIRECTION_STEPS).round() as i64),
            at.map(|c| (c / LINE_CELL_LDU).floor() as i64),
        ),
        at,
    )
}

fn sections_text(shape: &SnapShape, gender: Gender) -> String {
    let codes = ["R", "A", "S", "_L", "L_", "mf", "ff"];
    let body: Vec<String> = shape
        .sections()
        .map(|section| {
            format!(
                "{} {} {}",
                codes.get(usize::from(section.code)).copied().unwrap_or("?"),
                section.size,
                section.length
            )
        })
        .collect();
    format!(
        "{} caps={} slide={} group={} [{}]",
        if gender == Gender::Male { "M" } else { "F" },
        shape.caps(),
        shape.slides(),
        shape.group().unwrap_or("-"),
        body.join(" · ")
    )
}

struct Pairing {
    engaged: bool,
    near: bool,
    signature: String,
    class: String,
}

fn pairing(
    male: &WorldFace,
    male_shape: &SnapShape,
    female: &WorldFace,
    female_shape: &SnapShape,
) -> Option<Pairing> {
    if dot(male.axis, female.axis) > -1.0 + OPPOSED {
        return None;
    }
    let between = sub(female.origin, male.origin);
    let along = dot(between, male.axis);
    let across = sub(between, male.axis.map(|c| c * along));
    if dot(across, across).sqrt() > COAXIAL_LDU {
        return None;
    }
    let steps = (along * f64::from(SIXTEENTHS_PER_LDU)).round();
    let engaged = Mate::new(male_shape, female_shape)
        .offsets()
        .contains(steps as i32);
    let near = along >= -female_shape.length() - NEAR_REACH_LDU
        && along <= male_shape.length() + NEAR_REACH_LDU;
    Some(Pairing {
        engaged,
        near,
        class: format!(
            "{} <- {}",
            sections_text(male_shape, Gender::Male),
            sections_text(female_shape, Gender::Female)
        ),
        signature: format!(
            "{} <- {} @ {}",
            sections_text(male_shape, Gender::Male),
            sections_text(female_shape, Gender::Female),
            steps / f64::from(SIXTEENTHS_PER_LDU)
        ),
    })
}

#[derive(Default)]
struct PartTally {
    title: String,
    uses: usize,
    by_held: BTreeMap<&'static str, usize>,
    examples: Vec<String>,
}

#[derive(Default)]
struct Census {
    models: usize,
    unread: Vec<String>,
    instances: usize,
    unresolved: usize,
    by_held: BTreeMap<&'static str, usize>,
    parts: BTreeMap<String, PartTally>,
    refused: BTreeMap<String, (usize, Vec<String>)>,
    off_lattice: BTreeMap<String, (usize, Vec<String>)>,
    part_pairs: [usize; 3],
    per_model: Vec<Value>,
    classes: BTreeMap<String, JointClass>,
}

#[derive(Default)]
struct JointClass {
    part_pairs: usize,
    turned_off_the_lattice: usize,
    samples: Vec<Value>,
    sampled_parts: BTreeSet<(String, String)>,
}

fn quarter_turned(matrix: &Affine) -> bool {
    (0..3).all(|row| {
        (0..3).all(|column| {
            let entry = matrix.m[row * 4 + column];
            entry == 0.0 || entry.abs() == 1.0
        })
    })
}

fn placed_line(instance: &ModelInstance, path: &str) -> Value {
    json!({
        "part": stem(path),
        "color": instance.color,
        "matrix": instance.matrix.m,
    })
}

fn stem(path: &str) -> String {
    path.rsplit('/')
        .next()
        .unwrap_or(path)
        .trim_end_matches(".dat")
        .to_string()
}

fn note(table: &mut BTreeMap<String, (usize, Vec<String>)>, key: String, example: String) {
    let entry = table.entry(key).or_default();
    entry.0 += 1;
    if entry.1.len() < EXAMPLES && !entry.1.contains(&example) {
        entry.1.push(example);
    }
}

fn model_files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let mut models: Vec<PathBuf> = fs::read_dir(root)
        .map_err(|e| format!("{}: {e}", root.display()))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|x| x.to_str())
                .is_some_and(|x| MODEL_EXTENSIONS.contains(&x.to_lowercase().as_str()))
        })
        .collect();
    models.sort();
    Ok(models)
}

fn open_shape(shape: &Shape) -> Option<SnapShape> {
    let Shape::Cylinder { sections, .. } = shape else {
        return None;
    };
    let read: Vec<brick_connect::FaceSection> = sections
        .iter()
        .map(|section| brick_connect::FaceSection {
            code: match section.shape {
                brick_connect::SectionShape::Round => brick_connect::ROUND,
                brick_connect::SectionShape::Axle => brick_connect::AXLE,
                brick_connect::SectionShape::Square => brick_connect::SQUARE,
                brick_connect::SectionShape::FlexibleEnd => brick_connect::FLARE_JOINS_PREVIOUS,
                brick_connect::SectionShape::FlexibleStart => brick_connect::FLARE_JOINS_NEXT,
            },
            size: section.radius,
            length: section.length,
        })
        .collect();
    SnapShape::new(0, true, None, &read).ok()
}

fn plug_is_held(kept: &Shape, lower: &Shape) -> bool {
    let (Some(holder), Some(plug)) = (open_shape(kept), open_shape(lower)) else {
        return true;
    };
    Mate::new(&plug, &holder).offsets().contains(0)
}

fn shape_text(shape: &Shape) -> String {
    match shape {
        Shape::Cylinder {
            gender, sections, ..
        } => format!(
            "{} [{}]",
            if *gender == Gender::Male { "M" } else { "F" },
            sections
                .iter()
                .map(|section| format!("{:?} {} {}", section.shape, section.radius, section.length))
                .collect::<Vec<_>>()
                .join(" · ")
        ),
        Shape::Clip { radius, length, .. } => format!("clip {radius} {length}"),
        Shape::Finger { widths, .. } => format!("fingers {widths:?}"),
        Shape::Generic { .. } => "generic".to_string(),
    }
}

fn place(instance: &ModelInstance) -> Vec3 {
    instance.matrix.apply([0.0, 0.0, 0.0])
}

fn neighbours(instances: &[ModelInstance], paths: &[Option<String>], index: usize) -> String {
    let at = place(&instances[index]);
    let mut others: Vec<(f64, usize)> = instances
        .iter()
        .enumerate()
        .filter(|(other, _)| *other != index)
        .map(|(other, instance)| {
            let between = sub(place(instance), at);
            (dot(between, between).sqrt(), other)
        })
        .collect();
    others.sort_by(|a, b| a.0.total_cmp(&b.0));
    others
        .iter()
        .take(NEIGHBOURS)
        .map(|(distance, other)| {
            format!(
                "{}@{:.1}",
                stem(paths[*other].as_deref().unwrap_or("?")),
                distance
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn face_lines(kind: &PartKind) -> Vec<String> {
    kind.faces
        .iter()
        .zip(&kind.shapes)
        .map(|(face, shape)| {
            format!(
                "{:?} at {:?} along {:?} {} lattice={}",
                face.source,
                face.origin,
                face.axis,
                shape
                    .as_ref()
                    .map_or("unreadable".to_string(), |shape| sections_text(
                        shape,
                        face.gender
                    )),
                face.sixteenths.is_some() && face.direction.is_some()
            )
        })
        .collect()
}

fn census_model(
    name: &str,
    instances: &[ModelInstance],
    paths: &[Option<String>],
    kinds: &HashMap<String, PartKind>,
    census: &mut Census,
) {
    let kind_of = |instance: usize| paths[instance].as_ref().and_then(|path| kinds.get(path));
    let mut world: Vec<WorldFace> = Vec::new();
    for (index, instance) in instances.iter().enumerate() {
        let Some(kind) = kind_of(index) else {
            continue;
        };
        for (face, local) in kind.faces.iter().enumerate() {
            if kind.shapes[face].is_some() {
                world.extend(world_face(&instance.matrix, index, face, local));
            }
        }
    }
    let mut lines: HashMap<LineKey, Vec<usize>> = HashMap::new();
    for (index, face) in world.iter().enumerate() {
        lines.entry(line_keys(face).0).or_default().push(index);
    }
    let mut engaged_pairs: BTreeSet<(usize, usize)> = BTreeSet::new();
    let mut pair_classes: BTreeMap<(usize, usize), String> = BTreeMap::new();
    let mut refused_pairs: BTreeMap<(usize, usize), String> = BTreeMap::new();
    for (index, face) in world.iter().enumerate() {
        let Some(kind) = kind_of(face.instance) else {
            continue;
        };
        if kind.faces[face.face].gender != Gender::Male {
            continue;
        }
        let Some(male_shape) = kind.shapes[face.face].as_ref() else {
            continue;
        };
        let ((direction, cell), _) = line_keys(face);
        for dx in -1..=1 {
            for dz in -1..=1 {
                let Some(others) = lines.get(&(direction, [cell[0] + dx, cell[1] + dz])) else {
                    continue;
                };
                for &other in others {
                    let partner = &world[other];
                    if other == index || partner.instance == face.instance {
                        continue;
                    }
                    let Some(partner_kind) = kind_of(partner.instance) else {
                        continue;
                    };
                    if partner_kind.faces[partner.face].gender != Gender::Female {
                        continue;
                    }
                    let Some(female_shape) = partner_kind.shapes[partner.face].as_ref() else {
                        continue;
                    };
                    let Some(found) = pairing(face, male_shape, partner, female_shape) else {
                        continue;
                    };
                    let pair = (
                        face.instance.min(partner.instance),
                        face.instance.max(partner.instance),
                    );
                    if found.engaged {
                        engaged_pairs.insert(pair);
                        pair_classes.entry(pair).or_insert(found.class);
                    } else if found.near {
                        refused_pairs.entry(pair).or_insert(found.signature);
                    }
                }
            }
        }
    }
    let mut held = vec![Held::Alone; instances.len()];
    for (index, state) in held.iter_mut().enumerate() {
        match kind_of(index) {
            Some(kind) if !kind.faces.is_empty() => {}
            Some(kind) if !kind.generic.is_empty() => *state = Held::GenericOnly,
            _ => *state = Held::Faceless,
        }
    }
    let mut model_pairs = [0usize; 3];
    for &(a, b) in &engaged_pairs {
        let (Some(a_kind), Some(b_kind)) = (kind_of(a), kind_of(b)) else {
            continue;
        };
        let exact = parts_join(&instances[a], &a_kind.exact, &instances[b], &b_kind.exact);
        let state = if exact { Held::Exact } else { Held::OffLattice };
        model_pairs[usize::from(!exact)] += 1;
        held[a] = held[a].min(state);
        held[b] = held[b].min(state);
        if let (Some(class), Some(a_path), Some(b_path)) = (
            pair_classes.get(&(a, b)),
            paths[a].as_ref(),
            paths[b].as_ref(),
        ) {
            let entry = census.classes.entry(class.clone()).or_default();
            entry.part_pairs += 1;
            let lattice =
                quarter_turned(&instances[a].matrix) && quarter_turned(&instances[b].matrix);
            if !lattice {
                entry.turned_off_the_lattice += 1;
            }
            let parts = (stem(a_path), stem(b_path));
            if exact
                && lattice
                && entry.samples.len() < CLASS_SAMPLES
                && entry.sampled_parts.insert(parts)
            {
                entry.samples.push(json!({
                    "model": name,
                    "a": placed_line(&instances[a], a_path),
                    "b": placed_line(&instances[b], b_path),
                }));
            }
        }
        if !exact {
            let key = format!(
                "{} + {}",
                stem(paths[a].as_deref().unwrap_or("")),
                stem(paths[b].as_deref().unwrap_or(""))
            );
            note(&mut census.off_lattice, key, name.to_string());
        }
    }
    for (&(a, b), signature) in &refused_pairs {
        if engaged_pairs.contains(&(a, b)) {
            continue;
        }
        model_pairs[2] += 1;
        held[a] = held[a].min(Held::Refused);
        held[b] = held[b].min(Held::Refused);
        let example = format!(
            "{name}: {} + {}",
            stem(paths[a].as_deref().unwrap_or("")),
            stem(paths[b].as_deref().unwrap_or(""))
        );
        note(&mut census.refused, signature.clone(), example);
    }
    let mut model_held: BTreeMap<&'static str, usize> = BTreeMap::new();
    for (index, state) in held.iter().enumerate() {
        census.instances += 1;
        let Some(path) = paths[index].as_ref() else {
            census.unresolved += 1;
            continue;
        };
        *census.by_held.entry(state.name()).or_default() += 1;
        *model_held.entry(state.name()).or_default() += 1;
        let tally = census.parts.entry(stem(path)).or_default();
        tally.uses += 1;
        *tally.by_held.entry(state.name()).or_default() += 1;
        if let Some(kind) = kinds.get(path) {
            tally.title.clone_from(&kind.title);
        }
        if *state != Held::Exact && tally.examples.len() < EXAMPLES {
            tally.examples.push(format!(
                "{name} #{index} {} near {}",
                state.name(),
                neighbours(instances, paths, index)
            ));
        }
    }
    for k in 0..3 {
        census.part_pairs[k] += model_pairs[k];
    }
    census.per_model.push(json!({
        "model": name,
        "parts": instances.len(),
        "byHeld": model_held,
        "partPairs": { "exact": model_pairs[0], "offLattice": model_pairs[1], "refusedOnly": model_pairs[2] },
    }));
}

fn run(args: &Args) -> Result<String, String> {
    let library = LazyLibrary::new(args.ldraw.clone());
    let shadow = LazyLibrary::new(args.shadow.clone());
    let patch_files = LazyLibrary::new(args.patches.clone());
    let patch_manifest = read_json(&args.patches.join(PATCH_MANIFEST))?;
    let verified = verified_patch_paths(&patch_manifest);
    let copies = GeometryCopy::of_manifest(&patch_manifest);
    let inferred = read_json(&args.inferred)?;
    let probe_part = inferred["cavityProbe"].as_str().ok_or(format!(
        "{}: cavityProbe must be a part path",
        args.inferred.display()
    ))?;
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patch_files,
            verified: &verified,
            copies: &copies,
        }),
        PrimitiveConnectors::new(
            &library,
            PrimitiveTable::from_json(&read_json(&args.primitives)?)?,
        ),
        InferredFeatures::new(
            &library,
            read_section_vocabulary(&args.vocabulary)?,
            probe_part,
        )?,
    );
    let mut kinds: HashMap<String, PartKind> = HashMap::new();
    let mut census = Census::default();
    let mut kind_of = |path: &str, kinds: &mut HashMap<String, PartKind>| {
        if kinds.contains_key(path) {
            return;
        }
        let extraction = extractor.extract(path);
        let faces: Vec<MatingFace> = published_faces(&extraction)
            .into_iter()
            .map(|published| published.face)
            .collect();
        let generic = extraction
            .connectors
            .iter()
            .filter(|connector| matches!(connector.shape, Shape::Generic { .. }))
            .map(|connector| connector.group.clone().unwrap_or_default())
            .collect();
        let disagreements = extraction
            .issues
            .iter()
            .filter_map(|issue| match issue {
                Issue::SectionDisagreement { kept, lower, .. } => Some(format!(
                    "{}{:?} {} over {:?} {}",
                    if plug_is_held(&kept.1, &lower.1) {
                        ""
                    } else {
                        "SEPARATE "
                    },
                    kept.0,
                    shape_text(&kept.1),
                    lower.0,
                    shape_text(&lower.1)
                )),
                _ => None,
            })
            .collect();
        let kind = PartKind {
            generic,
            disagreements,
            title: library
                .source(path)
                .map(|text| parse(text).header.title)
                .unwrap_or_default(),
            exact: faces.iter().filter_map(PartFace::of).collect(),
            shapes: faces
                .iter()
                .map(|face| SnapShape::of_face(face).ok())
                .collect(),
            faces,
        };
        kinds.insert(path.to_string(), kind);
    };
    for part in &args.faces {
        let Some(path) = resolve_reference(&library, Lod::Standard, &format!("{part}.dat")) else {
            println!("{part}: not in the library");
            continue;
        };
        kind_of(&path, &mut kinds);
        println!("{part}: {}", kinds[&path].title);
        for line in face_lines(&kinds[&path]) {
            println!("  {line}");
        }
    }
    for model_path in model_files(&args.models)? {
        let name = model_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        let Ok(bytes) = fs::read(&model_path) else {
            census.unread.push(name);
            continue;
        };
        let source = String::from_utf8_lossy(&bytes).into_owned();
        let Ok(baked) = bake_model(&source) else {
            census.unread.push(name);
            continue;
        };
        census.models += 1;
        let paths: Vec<Option<String>> = baked
            .instances
            .iter()
            .map(|instance| {
                let reference = instance
                    .inline
                    .as_deref()
                    .map_or_else(|| instance.part.clone(), official_reference);
                resolve_reference(&library, Lod::Standard, &reference)
            })
            .collect();
        for path in paths.iter().flatten() {
            kind_of(path, &mut kinds);
        }
        census_model(&name, &baked.instances, &paths, &kinds, &mut census);
    }
    let mut unheld: Vec<(&String, &PartTally)> = census
        .parts
        .iter()
        .filter(|(_, tally)| {
            tally.by_held.get(Held::Exact.name()).copied().unwrap_or(0) < tally.uses
        })
        .collect();
    unheld.sort_by_key(|(part, tally)| {
        (
            std::cmp::Reverse(
                tally.uses - tally.by_held.get(Held::Exact.name()).copied().unwrap_or(0),
            ),
            (*part).clone(),
        )
    });
    let ranked = |table: &BTreeMap<String, (usize, Vec<String>)>| -> Vec<Value> {
        let mut rows: Vec<(&String, &(usize, Vec<String>))> = table.iter().collect();
        rows.sort_by_key(|(key, (count, _))| (std::cmp::Reverse(*count), (*key).clone()));
        rows.into_iter()
            .take(TOP_ROWS)
            .map(|(key, (count, examples))| json!({ "what": key, "count": count, "examples": examples }))
            .collect()
    };
    let summary = format!(
        "{} models, {} parts: {:?}; part pairs exact {} off-lattice {} refused-only {}",
        census.models,
        census.instances,
        census.by_held,
        census.part_pairs[0],
        census.part_pairs[1],
        census.part_pairs[2]
    );
    let mut disagreements: BTreeMap<String, (usize, Vec<String>)> = BTreeMap::new();
    let mut generic_groups: BTreeMap<String, (usize, Vec<String>)> = BTreeMap::new();
    for (path, kind) in &kinds {
        let uses = census.parts.get(&stem(path)).map_or(0, |tally| tally.uses);
        let mut seen: BTreeSet<&String> = BTreeSet::new();
        for signature in &kind.disagreements {
            if seen.insert(signature) {
                let entry = disagreements.entry(signature.clone()).or_default();
                entry.0 += uses;
                entry.1.push(stem(path));
            }
        }
        let mut groups: BTreeSet<&String> = BTreeSet::new();
        for group in &kind.generic {
            if groups.insert(group) {
                let entry = generic_groups.entry(group.clone()).or_default();
                entry.0 += uses;
                entry.1.push(stem(path));
            }
        }
    }
    let spread = |table: &BTreeMap<String, (usize, Vec<String>)>| -> Vec<Value> {
        let mut rows: Vec<(&String, &(usize, Vec<String>))> = table.iter().collect();
        rows.sort_by_key(|(key, (uses, _))| (std::cmp::Reverse(*uses), (*key).clone()));
        rows.into_iter()
            .map(|(key, (uses, parts))| json!({ "what": key, "uses": uses, "parts": parts.len(), "examples": parts.iter().take(EXAMPLES).collect::<Vec<_>>() }))
            .collect()
    };
    let report = json!({
        "tierDisagreements": spread(&disagreements),
        "genericSnapGroups": spread(&generic_groups),
        "models": census.models,
        "unread": census.unread,
        "parts": census.instances,
        "unresolvedParts": census.unresolved,
        "byHeld": census.by_held,
        "partPairs": { "exact": census.part_pairs[0], "offLattice": census.part_pairs[1], "refusedOnly": census.part_pairs[2] },
        "partsNotHeldExactly": unheld.iter().map(|(part, tally)| json!({
            "part": part,
            "title": tally.title,
            "uses": tally.uses,
            "byHeld": tally.by_held,
            "examples": tally.examples,
        })).collect::<Vec<_>>(),
        "refusedLinedUpPairs": ranked(&census.refused),
        "offLatticePairs": ranked(&census.off_lattice),
        "perModel": census.per_model,
    });
    if let Some(samples) = &args.samples {
        let mut classes: Vec<(&String, &JointClass)> = census.classes.iter().collect();
        classes
            .sort_by_key(|(class, found)| (std::cmp::Reverse(found.part_pairs), (*class).clone()));
        let listing: Vec<Value> = classes
            .into_iter()
            .map(|(class, found)| {
                json!({
                    "class": class,
                    "partPairs": found.part_pairs,
                    "turnedOffTheLattice": found.turned_off_the_lattice,
                    "samples": found.samples,
                })
            })
            .collect();
        fs::write(
            samples,
            serde_json::to_string_pretty(&listing).map_err(|e| e.to_string())? + "\n",
        )
        .map_err(|e| format!("{}: {e}", samples.display()))?;
    }
    fs::write(
        &args.out,
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())? + "\n",
    )
    .map_err(|e| format!("{}: {e}", args.out.display()))?;
    Ok(summary)
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(summary) => {
            println!("omr-joints: {summary}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("omr-joints: {message}");
            ExitCode::FAILURE
        }
    }
}
