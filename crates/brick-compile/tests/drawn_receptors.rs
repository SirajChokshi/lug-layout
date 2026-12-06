mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::connect::{
    ConnectorExtractor, InferredFeatures, PrimitiveConnectors, PrimitiveTable, SectionVocabulary,
    ShadowPatches, ShadowSnaps,
};
use brick_compile::library::{resolve_reference, Lod};
use brick_compile::model::bake_model;
use brick_connect::{
    mating_faces, Caps, Gender, Mate, MatingFace, SectionShape, Shape, SnapShape, Source, Status,
};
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
}

impl Inputs {
    fn committed() -> Inputs {
        Inputs {
            patches: library_at(&repo("tools/asset-pipeline/shadow-patches")),
            ..Inputs::upstream()
        }
    }

    fn upstream() -> Inputs {
        Inputs {
            library: fixture_library(),
            shadow: restored_library("ldcad-shadow-bundle"),
            patches: MemoryLibrary(HashMap::new()),
            verified: HashSet::new(),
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
