mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_connect::{
    mating_faces, Caps, Gender, Mate, MatingFace, SectionShape, Shape, SnapShape, Source, Status,
};
use brick_extract::{
    ConnectorExtractor, GeometryCopy, InferredFeatures, PrimitiveConnectors, PrimitiveTable,
    SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::library::{resolve_reference, Lod};
use brick_ldraw::model::bake_model;
use brick_math::affine::Affine;
use brick_math::identify::{identifies, sixteenths};
use common::{fixture_library, library_at, restored_library, MemoryLibrary};
use serde_json::Value;

const ROCK: &str = "parts/70880.dat";
const SEATED: i32 = 0;
const DOWN: [f64; 3] = [0.0, -1.0, 0.0];
const ROCK_UNDERSIDE_Y: f64 = -48.0;
const ROCK_STUD_X: f64 = 30.0;
const INNER_WALL_AT_THE_MOUTH_X: f64 = -24.057;
const INNER_WALL_INNERMOST_X: f64 = -24.4305;

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn pipeline_json(file: &str) -> Value {
    let path = repo("tools/asset-pipeline").join(file);
    serde_json::from_slice(&fs::read(&path).expect("pipeline input is readable"))
        .expect("pipeline input is JSON")
}

struct Inputs {
    library: MemoryLibrary,
    shadow: MemoryLibrary,
    patches: MemoryLibrary,
    verified: HashSet<String>,
    copies: Vec<GeometryCopy>,
}

impl Inputs {
    fn committed() -> Inputs {
        Inputs {
            patches: library_at(&repo("tools/asset-pipeline/shadow-patches")),
            copies: GeometryCopy::of_manifest(&pipeline_json("shadow-patches/manifest.json")),
            ..Inputs::upstream()
        }
    }

    fn upstream() -> Inputs {
        Inputs {
            library: fixture_library(),
            shadow: restored_library("ldcad-shadow-bundle"),
            patches: MemoryLibrary(HashMap::new()),
            verified: HashSet::new(),
            copies: Vec::new(),
        }
    }

    fn extractor(&self) -> ConnectorExtractor<'_, MemoryLibrary, MemoryLibrary> {
        let probe = pipeline_json("inferred-connectors.json")["cavityProbe"]
            .as_str()
            .expect("a cavity probe")
            .to_string();
        ConnectorExtractor::new(
            ShadowSnaps::new(&self.library, &self.shadow).patched(ShadowPatches {
                files: &self.patches,
                verified: &self.verified,
                copies: &self.copies,
            }),
            PrimitiveConnectors::new(
                &self.library,
                PrimitiveTable::from_json(&pipeline_json("primitive-connectors.json"))
                    .expect("the primitive table parses"),
            ),
            InferredFeatures::new(
                &self.library,
                SectionVocabulary::from_json(&pipeline_json("section-vocabulary.json"))
                    .expect("the vocabulary parses"),
                &probe,
            )
            .expect("the probe measures"),
        )
    }

    fn faces(&self, path: &str) -> Vec<MatingFace> {
        self.extractor()
            .extract(path)
            .connectors
            .iter()
            .filter_map(|connector| mating_faces(connector).ok())
            .flatten()
            .collect()
    }
}

fn stud_receptors_under_the_rock(faces: &[MatingFace]) -> Vec<([f64; 3], Source, Status)> {
    let mut found: Vec<([f64; 3], Source, Status)> = faces
        .iter()
        .filter(|face| {
            face.gender == Gender::Female
                && face.axis == DOWN
                && identifies(face.origin[1] - ROCK_UNDERSIDE_Y)
                && face.sections.first().is_some_and(|s| s.size == 6.0)
        })
        .map(|face| (face.origin, face.source, face.status))
        .collect();
    found.sort_by(|a, b| a.0[0].total_cmp(&b.0[0]));
    found
}

#[test]
fn the_rock_receives_a_stud_under_each_of_its_open_studs() {
    let faces = Inputs::committed().faces(ROCK);
    assert_eq!(
        stud_receptors_under_the_rock(&faces),
        [
            (
                [-ROCK_STUD_X, ROCK_UNDERSIDE_Y, 0.0],
                Source::Patch,
                Status::Unverified
            ),
            (
                [ROCK_STUD_X, ROCK_UNDERSIDE_Y, 0.0],
                Source::Inferred,
                Status::Unverified
            ),
        ]
    );
}

fn world(matrix: &Affine, face: &MatingFace) -> ([Option<i64>; 3], [f64; 3]) {
    (
        matrix.apply(face.origin).map(sixteenths),
        matrix.rotate(face.axis),
    )
}

fn seated_pairs(source: &str) -> BTreeSet<(usize, usize, [Option<i64>; 3])> {
    let inputs = Inputs::committed();
    let model = bake_model(source).expect("the user's model bakes");
    let mut by_part: HashMap<String, Vec<MatingFace>> = HashMap::new();
    let placed: Vec<Vec<MatingFace>> = model
        .instances
        .iter()
        .map(|instance| {
            let path = resolve_reference(&inputs.library, Lod::Standard, &instance.part)
                .expect("the part is pinned");
            by_part
                .entry(path.clone())
                .or_insert_with(|| inputs.faces(&path))
                .clone()
        })
        .collect();
    let mut pairs = BTreeSet::new();
    for (m, males) in placed.iter().enumerate() {
        for (f, females) in placed.iter().enumerate().filter(|(f, _)| *f != m) {
            for male in males.iter().filter(|face| face.gender == Gender::Male) {
                for female in females.iter().filter(|face| face.gender == Gender::Female) {
                    let (male_at, male_axis) = world(&model.instances[m].matrix, male);
                    let (female_at, female_axis) = world(&model.instances[f].matrix, female);
                    let opposed = (0..3).all(|k| identifies(male_axis[k] + female_axis[k]));
                    let fits = || {
                        let male = SnapShape::of_face(male).expect("the stud reads");
                        let female = SnapShape::of_face(female).expect("the receptor reads");
                        Mate::new(&male, &female).offsets().contains(SEATED)
                    };
                    if male_at == female_at && opposed && fits() {
                        pairs.insert((m, f, male_at));
                    }
                }
            }
        }
    }
    pairs
}

#[test]
fn a_users_rock_bridge_seats_both_rocks_on_both_bricks_and_both_plates_on_both_rocks() {
    let source = fs::read_to_string(repo("packages/test-fixtures/user-files/my-rock-bridge.ldr"))
        .expect("the user's file is readable");
    let joined: BTreeSet<(usize, usize)> = seated_pairs(&source)
        .into_iter()
        .map(|(male, female, _)| (male, female))
        .collect();
    let rock = 0;
    let turned_rock = 5;
    let expected: BTreeSet<(usize, usize)> = [
        (1, rock),
        (2, rock),
        (rock, 3),
        (rock, 4),
        (6, turned_rock),
        (7, turned_rock),
        (turned_rock, 8),
        (turned_rock, 9),
    ]
    .into();
    assert_eq!(joined, expected);
}

#[test]
fn a_brick_one_stud_off_the_rocks_end_seats_nothing() {
    let off = "0 my-rock-off-by-a-stud.ldr\n\
               1 72 0 0 0 1 0 0 0 1 0 0 0 1 70880.dat\n\
               1 4 -10 48 0 1 0 0 0 1 0 0 0 1 3005.dat\n\
               1 4 30 49 0 1 0 0 0 1 0 0 0 1 3005.dat\n";
    assert!(seated_pairs(off).is_empty());
}

#[test]
fn circle_primitives_draw_one_stud_receptor_on_the_rock_that_no_tier_holds_until_it_is_patched() {
    let upstream = Inputs::upstream();
    let mut extractor = upstream.extractor();
    let extraction = extractor.extract(ROCK);
    let [drawn] = extractor
        .missing_drawn_receptors(ROCK, &extraction)
        .try_into()
        .expect("exactly one receptor, the end whose inner wall the body mesh draws inside it");
    let m = &drawn.receptor.placement.m;
    assert_eq!([m[3], m[7], m[11]], [-ROCK_STUD_X, -ROCK_UNDERSIDE_Y, 0.0]);
    let Shape::Cylinder {
        gender: Gender::Female,
        sections,
        caps: Caps::One,
        ..
    } = &drawn.receptor.shape
    else {
        panic!("a blind female receptor");
    };
    assert_eq!(
        sections
            .iter()
            .map(|s| (s.shape, s.radius, s.length))
            .collect::<Vec<_>>(),
        [(SectionShape::Round, 6.0, 28.0)]
    );
    let clearance_at_the_mouth = INNER_WALL_AT_THE_MOUTH_X + ROCK_STUD_X;
    let innermost = INNER_WALL_INNERMOST_X + ROCK_STUD_X;
    assert!(drawn.clearance < clearance_at_the_mouth && drawn.clearance > innermost);
    assert_eq!(
        drawn
            .walls
            .iter()
            .map(|wall| (
                wall.primitive.as_str(),
                [
                    wall.placement.m[3],
                    wall.placement.m[7],
                    wall.placement.m[11]
                ]
            ))
            .collect::<Vec<_>>(),
        [("p/1-4cyli.dat", [-ROCK_STUD_X, 48.0, 0.0]); 2]
    );

    let committed = Inputs::committed();
    let mut patched = committed.extractor();
    let extraction = patched.extract(ROCK);
    assert!(patched
        .missing_drawn_receptors(ROCK, &extraction)
        .is_empty());
}

fn drawn_length(drawn: &brick_extract::DrawnReceptor) -> f64 {
    match &drawn.receptor.shape {
        Shape::Cylinder { sections, .. } => sections.iter().map(|s| s.length).sum(),
        _ => panic!("a round drawn receptor"),
    }
}

#[test]
fn patched_drawn_bores_keep_the_whole_drawn_walls_depth() {
    let bores: [(&str, [f64; 3], f64); 4] = [
        (ROCK, [-ROCK_STUD_X, ROCK_UNDERSIDE_Y, 0.0], 28.0),
        ("parts/6017.dat", [0.0, 0.0, 0.0], 5.0),
        ("parts/95347.dat", [0.0, -240.0, 0.0], 4.0),
        ("parts/41749.dat", [-30.0, -24.0, 0.0], 4.0),
    ];
    let upstream = Inputs::upstream();
    let committed = Inputs::committed();
    for (path, origin, depth) in bores {
        let mut extractor = upstream.extractor();
        let extraction = extractor.extract(path);
        let measured: Vec<f64> = extractor
            .missing_drawn_receptors(path, &extraction)
            .iter()
            .filter(|drawn| {
                let m = &drawn.receptor.placement.m;
                identifies(m[3] - origin[0])
                    && identifies(-m[7] - origin[1])
                    && identifies(-m[11] - origin[2])
            })
            .map(drawn_length)
            .collect();
        assert_eq!(measured, [depth], "{path} measured");
        let patched: Vec<(f64, Source)> = committed
            .faces(path)
            .iter()
            .filter(|face| {
                face.gender == Gender::Female
                    && face.axis == DOWN
                    && (0..3).all(|k| identifies(face.origin[k] - origin[k]))
            })
            .map(|face| (face.sections.iter().map(|s| s.length).sum(), face.source))
            .collect();
        assert_eq!(patched, [(depth, Source::Patch)], "{path} patched");
    }
}

#[test]
fn a_drawn_bore_stacked_from_two_walls_is_measured_to_its_whole_depth() {
    let plate = "parts/69958.dat";
    let upstream = Inputs::upstream();
    let mut extractor = upstream.extractor();
    let extraction = extractor.extract(plate);
    let measured: Vec<f64> = extractor
        .missing_drawn_receptors(plate, &extraction)
        .iter()
        .filter(|drawn| {
            let m = &drawn.receptor.placement.m;
            identifies(m[3] + 120.0) && identifies(m[7] - 4.0) && identifies(m[11] + 140.0)
        })
        .map(drawn_length)
        .collect();
    assert_eq!(measured, [12.0]);
}

#[test]
fn a_hollow_studs_hole_that_narrows_inside_the_brick_stays_one_hole() {
    let part = [
        "0 A user's round plate with a bar hole that narrows",
        "0 BFC CERTIFY CCW",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud2.dat",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 4-4ring3.dat",
        "1 16 0 0 0 2 0 0 0 1 0 0 0 2 4-4ring3.dat",
        "1 16 0 0 0 8 0 0 0 8 0 0 0 8 4-4cyli.dat",
        "1 16 0 8 0 8 0 0 0 -1 0 0 0 8 4-4disc.dat",
        "0 BFC INVERTNEXT",
        "1 16 0 0 0 3 0 0 0 6 0 0 0 3 4-4cyli.dat",
        "1 16 0 6 0 3 0 0 0 1 0 0 0 3 4-4disc.dat",
    ]
    .join("\n");
    let mut inputs = Inputs::upstream();
    inputs
        .library
        .0
        .insert("parts/my-round-plate.dat".to_string(), part);
    let holes: Vec<([f64; 3], f64)> = inputs
        .faces("parts/my-round-plate.dat")
        .iter()
        .filter(|face| face.gender == Gender::Female)
        .map(|face| (face.origin, face.sections[0].size))
        .collect();
    assert_eq!(holes, [([0.0, 4.0, 0.0], 4.0)]);
}

#[test]
fn a_hollow_peg_whose_tip_is_slotted_has_no_hole_starting_at_the_foot_of_the_slots() {
    let mut part = [
        "0 A user's post with a slotted hollow peg on it",
        "0 BFC CERTIFY CCW",
        "1 16 0 0 0 6 0 0 0 20 0 0 0 6 box5.dat",
        "1 16 0 0 0 6 0 0 0 1 0 0 0 6 4-4ndis.dat",
        "1 16 0 0 0 2 0 0 0 1 0 0 0 2 4-4ring2.dat",
        "0 BFC INVERTNEXT",
        "1 16 0 0 0 4 0 0 0 16 0 0 0 4 4-4cyli.dat",
        "1 16 0 16 0 4 0 0 0 1 0 0 0 4 4-4disc.dat",
    ]
    .join("\n");
    for side in [-1, 1] {
        let (rim, outer, inner) = (2 * side, 6 * side, 4 * side);
        part += &format!(
            "\n1 16 0 -10 0 {rim} 0 0 0 1 0 0 0 {rim} 1-4ring2.dat\n\
             1 16 0 -10 0 {outer} 0 0 0 10 0 0 0 {outer} 1-4cyli.dat\n\
             0 BFC INVERTNEXT\n\
             1 16 0 -10 0 {inner} 0 0 0 10 0 0 0 {inner} 1-4cyli.dat\n\
             4 16 {inner} -10 0 {outer} -10 0 {outer} 0 0 {inner} 0 0\n\
             4 16 0 -10 {inner} 0 0 {inner} 0 0 {outer} 0 -10 {outer}"
        );
    }
    let mut inputs = Inputs::upstream();
    inputs
        .library
        .0
        .insert("parts/my-peg.dat".to_string(), part);
    assert_eq!(inputs.faces("parts/my-peg.dat"), []);
}

fn embedded_rock(inputs: &mut Inputs, placement: &str) -> String {
    let rock = inputs.library.0[ROCK]
        .lines()
        .map(|line| line.replace("s\\70880s01.dat", "my-rock-half.dat"))
        .collect::<Vec<_>>()
        .join("\n");
    let half = inputs.library.0["parts/s/70880s01.dat"].clone();
    inputs
        .library
        .0
        .insert("parts/my-rock-half.dat".to_string(), half);
    inputs
        .library
        .0
        .insert("parts/my-rock-body.dat".to_string(), format!("{rock}\n"));
    let path = "parts/my-rock.dat".to_string();
    inputs.library.0.insert(
        path.clone(),
        format!("0 My rock\n0 BFC CERTIFY CCW\n1 16 {placement} my-rock-body.dat\n"),
    );
    path
}

fn rock_ends(faces: &[MatingFace]) -> Vec<([f64; 3], f64, Source)> {
    let mut found: Vec<([f64; 3], f64, Source)> = faces
        .iter()
        .filter(|face| {
            face.gender == Gender::Female && face.sections.first().is_some_and(|s| s.size == 6.0)
        })
        .map(|face| {
            (
                face.origin.map(|v| v + 0.0),
                face.sections.iter().map(|s| s.length).sum(),
                face.source,
            )
        })
        .collect();
    found.sort_by(|a, b| a.0.partial_cmp(&b.0).expect("finite origins"));
    found
}

#[test]
fn a_users_embedded_copy_of_the_rock_takes_its_patched_end_by_geometry() {
    let mut inputs = Inputs::committed();
    let path = embedded_rock(&mut inputs, "0 0 0 1 0 0 0 1 0 0 0 1");
    let ends = rock_ends(&inputs.faces(&path));
    assert_eq!(
        ends,
        [
            ([-ROCK_STUD_X, ROCK_UNDERSIDE_Y, 0.0], 28.0, Source::Patch),
            ([ROCK_STUD_X, ROCK_UNDERSIDE_Y, 0.0], 29.0, Source::Inferred),
        ]
    );
    let mut unpatched = Inputs::upstream();
    let path = embedded_rock(&mut unpatched, "0 0 0 1 0 0 0 1 0 0 0 1");
    assert_eq!(rock_ends(&unpatched.faces(&path)).len(), 1);
}

#[test]
fn a_turned_and_moved_embedded_copy_of_the_rock_takes_its_patched_end_where_it_lies() {
    let mut inputs = Inputs::committed();
    let path = embedded_rock(&mut inputs, "100 0 40 0 0 1 0 1 0 -1 0 0");
    let ends = rock_ends(&inputs.faces(&path));
    let mut depths: Vec<(f64, Source)> = ends
        .iter()
        .map(|(_, depth, source)| (*depth, *source))
        .collect();
    depths.sort_by(|a, b| a.0.total_cmp(&b.0));
    assert_eq!(depths, [(28.0, Source::Patch), (29.0, Source::Inferred)]);
    let patched = ends
        .iter()
        .find(|(_, _, source)| *source == Source::Patch)
        .expect("the patched end")
        .0;
    assert_eq!(patched, [100.0, ROCK_UNDERSIDE_Y, -40.0 - ROCK_STUD_X]);
}

#[test]
fn a_changed_embedded_rock_takes_no_patch() {
    let mut inputs = Inputs::committed();
    let path = embedded_rock(&mut inputs, "0 0 0 1 0 0 0 1 0 0 0 1");
    let body = inputs.library.0["parts/my-rock-body.dat"].clone();
    inputs.library.0.insert(
        "parts/my-rock-body.dat".to_string(),
        format!("{body}4 16 -10 -20 -10 -10 -20 10 10 -20 10 10 -20 -10\n"),
    );
    assert!(rock_ends(&inputs.faces(&path))
        .iter()
        .all(|(_, _, source)| *source != Source::Patch));
}

const FLOWER: &str = "parts/6017.dat";

fn embedded_copy(inputs: &mut Inputs, path: &str, copies: &mut HashMap<String, String>) -> String {
    if let Some(copy) = copies.get(path) {
        return copy.clone();
    }
    let copy = format!("parts/my-copy-{}.dat", copies.len());
    copies.insert(path.to_string(), copy.clone());
    let text = inputs.library.0[path].clone();
    let mut lines = Vec::new();
    for line in text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.first() == Some(&"1") && tokens.len() > 14 {
            let reference = tokens[14..].join(" ");
            if let Some(child) = resolve_reference(&inputs.library, Lod::Standard, &reference)
                .filter(|child| child.starts_with("parts/"))
            {
                let renamed = embedded_copy(inputs, &child, copies);
                let name = renamed.strip_prefix("parts/").unwrap_or(&renamed);
                lines.push(format!("{} {name}", tokens[..14].join(" ")));
                continue;
            }
        }
        lines.push(line.to_string());
    }
    inputs
        .library
        .0
        .insert(copy.clone(), lines.join("\n") + "\n");
    copy
}

fn patched_faces(faces: Vec<MatingFace>) -> Vec<([f64; 3], f64, Status)> {
    let mut found: Vec<([f64; 3], f64, Status)> = faces
        .into_iter()
        .filter(|face| face.source == Source::Patch)
        .map(|face| {
            (
                face.origin.map(|v| v + 0.0),
                face.sections.iter().map(|s| s.length).sum(),
                face.status,
            )
        })
        .collect();
    found.sort_by(|a, b| a.0.partial_cmp(&b.0).expect("finite origins"));
    found
}

#[test]
fn a_copy_takes_its_patch_unverified_even_when_the_library_patch_is_verified() {
    let mut inputs = Inputs::committed();
    inputs.verified.insert(ROCK.to_string());
    let library = patched_faces(inputs.faces(ROCK));
    assert!(!library.is_empty());
    assert!(library
        .iter()
        .all(|(_, _, status)| *status == Status::Verified));
    let path = embedded_rock(&mut inputs, "0 0 0 1 0 0 0 1 0 0 0 1");
    let copied = patched_faces(inputs.faces(&path));
    assert_eq!(copied.len(), library.len());
    assert!(copied
        .iter()
        .all(|(_, _, status)| *status == Status::Unverified));
}

#[test]
fn an_embedded_copy_of_another_patched_part_takes_its_patch_by_geometry() {
    let mut inputs = Inputs::committed();
    let library = patched_faces(inputs.faces(FLOWER));
    assert!(!library.is_empty());
    let copy = embedded_copy(&mut inputs, FLOWER, &mut HashMap::new());
    assert_eq!(patched_faces(inputs.faces(&copy)), library);
    let faces = brick_extract::faces_path("6017");
    let recorded = inputs.patches.0[&faces].clone();
    inputs.patches.0.insert(
        faces,
        format!("{}\n", recorded.trim_end().replacen('0', "1", 1)),
    );
    assert!(patched_faces(inputs.faces(&copy)).is_empty());
}

#[test]
fn a_changed_embedded_copy_of_another_patched_part_takes_no_patch() {
    let mut inputs = Inputs::committed();
    let copy = embedded_copy(&mut inputs, FLOWER, &mut HashMap::new());
    let body = inputs.library.0[&copy].clone();
    inputs.library.0.insert(
        copy.clone(),
        format!("{body}4 16 -10 -20 -10 -10 -20 10 10 -20 10 10 -20 -10\n"),
    );
    assert!(patched_faces(inputs.faces(&copy)).is_empty());
}

#[test]
fn a_full_stud_wall_drawn_by_circle_primitives_that_no_tier_holds_is_reported_too() {
    let slope = "parts/41749.dat";
    let upstream = Inputs::upstream();
    let mut extractor = upstream.extractor();
    let extraction = extractor.extract(slope);
    let found: Vec<([f64; 3], bool)> = extractor
        .missing_drawn_receptors(slope, &extraction)
        .iter()
        .map(|drawn| {
            let m = &drawn.receptor.placement.m;
            let full_circle = drawn
                .walls
                .iter()
                .all(|wall| wall.primitive == "p/4-4cyli.dat");
            ([m[3], m[7], m[11]], full_circle)
        })
        .collect();
    assert_eq!(found, [([-30.0, 24.0, 0.0], true)]);
}

fn user_file(name: &str) -> String {
    fs::read_to_string(repo("packages/test-fixtures/user-files").join(name))
        .expect("the user's file is readable")
}

#[test]
fn a_users_garden_seats_every_reviewed_part_on_the_plates_under_its_stud_holes() {
    let seated_on: [(&str, usize, &[usize]); 10] = [
        ("11575 poodle", 0, &[1, 2]),
        ("11575p01 poodle", 3, &[4, 5]),
        ("93088 puppy", 6, &[7]),
        ("93088p01 puppy", 8, &[9]),
        ("93088p02 puppy", 10, &[11]),
        ("6017 bell flower", 12, &[13]),
        ("95347 girder hub", 14, &[15]),
        ("47715 pull-back motor tube", 16, &[17]),
        ("54562 flywheel housing tube", 18, &[19]),
        ("54802 flywheel, through 54562", 20, &[21]),
    ];
    let joined: BTreeSet<(usize, usize)> = seated_pairs(&user_file("my-friends-garden.ldr"))
        .into_iter()
        .map(|(male, female, _)| (male, female))
        .collect();
    for (part, on, plates) in seated_on {
        let under: Vec<usize> = joined
            .iter()
            .filter(|(_, female)| *female == on)
            .map(|(male, _)| *male)
            .collect();
        assert_eq!(under, plates, "{part}");
    }
    assert_eq!(joined.len(), 12);
}

#[test]
fn a_users_slope_dome_holds_each_half_at_its_tube_interior_on_a_jumper() {
    let joined: BTreeSet<(usize, usize)> = seated_pairs(&user_file("my-slope-dome.ldr"))
        .into_iter()
        .map(|(male, female, _)| (male, female))
        .collect();
    let (right, right_jumper, left, left_jumper, plate) = (0, 1, 2, 3, 4);
    let expected: BTreeSet<(usize, usize)> = [
        (right_jumper, right),
        (left_jumper, left),
        (plate, right_jumper),
        (plate, left_jumper),
    ]
    .into();
    assert_eq!(joined, expected);
}

fn reported_origins(inputs: &Inputs, part: &str) -> Vec<[f64; 3]> {
    let path = resolve_reference(&inputs.library, Lod::Standard, part).expect("the part is pinned");
    let mut extractor = inputs.extractor();
    let extraction = extractor.extract(&path);
    let mut origins: Vec<[f64; 3]> = extractor
        .missing_drawn_receptors(&path, &extraction)
        .iter()
        .map(|drawn| {
            let m = &drawn.receptor.placement.m;
            [m[3], m[7], m[11]]
        })
        .collect();
    origins.sort_by(|a, b| a.partial_cmp(b).expect("finite origins"));
    origins
}

#[test]
fn parts_the_review_leaves_out_keep_their_drawn_receptors_unpatched() {
    let left_out: [(&str, &[[f64; 3]]); 10] = [
        ("6377.dat", &[[-20.0, 11.0, 180.0], [20.0, 11.0, -180.0]]),
        ("35967.dat", &[[20.0, 11.0, -20.0]]),
        ("15793.dat", &[[0.0, -28.0, 0.0], [0.0, 29.0, 0.0]]),
        ("24599.dat", &[[40.0, 20.0, -60.0], [60.0, 20.0, -40.0]]),
        (
            "30489.dat",
            &[
                [-60.0, -4.0, 0.0],
                [-60.0, 4.0, 0.0],
                [60.0, -4.0, 0.0],
                [60.0, 4.0, 0.0],
            ],
        ),
        ("42073c01.dat", &[[16.0, 26.0, -40.0], [20.0, 26.0, -40.0]]),
        ("32069.dat", &[[-16.0, -30.0, 0.0], [16.0, -30.0, 0.0]]),
        ("11949.dat", &[[0.0, -28.0, 0.0]]),
        ("32221.dat", &[[0.0, 10.0, 0.0]]),
        ("58846.dat", &[[-100.0, 24.0, 20.0], [20.0, 24.0, -100.0]]),
    ];
    let corner = bake_model(&user_file("my-mixed-corner.ldr")).expect("the user's corner bakes");
    let parts: Vec<&str> = corner.instances.iter().map(|i| i.part.as_str()).collect();
    assert_eq!(parts, left_out.map(|(part, _)| part));
    let committed = Inputs::committed();
    for (part, origins) in left_out {
        assert_eq!(reported_origins(&committed, part), origins, "{part}");
    }
}
