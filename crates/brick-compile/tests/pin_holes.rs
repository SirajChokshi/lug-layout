mod common;

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::connect::{
    mating_faces, Caps, Connector, ConnectorExtractor, Gender, InferredFeatures, Issue, Mate,
    MatingFace, PrimitiveConnectors, PrimitiveTable, Section, SectionShape, SectionVocabulary,
    ShadowSnaps, Shape, SnapShape, Source,
};
use brick_compile::library::{resolve_reference, Lod};
use brick_compile::model::bake_model;
use brick_math::affine::Affine;
use brick_math::identify::{identifies, sixteenths};
use common::{fixture_library, restored_library, MemoryLibrary};
use serde_json::Value;

const SEATED: i32 = 0;
const TOWARD_PLUS_Z: &str = "1 0 0 0 0 -1 0 1 0";
const TOWARD_MINUS_Z: &str = "1 0 0 0 0 1 0 -1 0";
const SIX_ALONG_PLUS_Z: &str = "6 0 0 0 0 -6 0 6 0";
const SIX_ALONG_MINUS_Z: &str = "6 0 0 0 0 6 0 -6 0";
const STEERING_ARM: &str = "parts/32069.dat";

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn pipeline_json(file: &str) -> Value {
    serde_json::from_slice(&fs::read(repo("tools/asset-pipeline").join(file)).expect("readable"))
        .expect("pipeline input is JSON")
}

fn primitives(library: &MemoryLibrary) -> PrimitiveConnectors<'_, MemoryLibrary> {
    PrimitiveConnectors::new(
        library,
        PrimitiveTable::from_json(&pipeline_json("primitive-connectors.json"))
            .expect("the primitive table parses"),
    )
}

fn inferred(library: &MemoryLibrary) -> InferredFeatures<'_, MemoryLibrary> {
    let probe = pipeline_json("inferred-connectors.json")["cavityProbe"]
        .as_str()
        .expect("a cavity probe")
        .to_string();
    InferredFeatures::new(
        library,
        SectionVocabulary::from_json(&pipeline_json("section-vocabulary.json"))
            .expect("the vocabulary parses"),
        &probe,
    )
    .expect("the probe measures")
}

fn extractor<'a>(
    library: &'a MemoryLibrary,
    shadow: &'a MemoryLibrary,
) -> ConnectorExtractor<'a, MemoryLibrary, MemoryLibrary> {
    ConnectorExtractor::new(
        ShadowSnaps::new(library, shadow),
        primitives(library),
        inferred(library),
    )
}

fn round(radius: f64, length: f64) -> Section {
    Section {
        shape: SectionShape::Round,
        radius,
        length,
    }
}

type Hole = ([f64; 3], Source, Caps, Vec<Section>);

fn pin_holes(connectors: &[Connector]) -> Vec<Hole> {
    let mut holes: Vec<Hole> = connectors
        .iter()
        .filter_map(|c| match &c.shape {
            Shape::Cylinder {
                gender: Gender::Female,
                sections,
                caps,
                ..
            } if sections.first().is_some_and(|s| s.radius == 8.0) => {
                let m = &c.placement.m;
                Some(([m[3], m[7], m[11]], c.source, *caps, sections.clone()))
            }
            _ => None,
        })
        .collect();
    holes.sort_by(|a, b| a.0.partial_cmp(&b.0).expect("finite origins"));
    holes
}

fn refused_mouths(issues: &[Issue]) -> Vec<[f64; 3]> {
    issues
        .iter()
        .filter_map(|issue| match issue {
            Issue::UndrawnHoleInterior { origin, .. } => Some(*origin),
            _ => None,
        })
        .collect()
}

type ForkCase = (&'static str, String, Vec<Hole>, Vec<[f64; 3]>);

#[test]
fn paired_hole_ends_read_their_bores_from_the_cylinders_drawn_and_the_geometry_past_them() {
    let fork = format!(
        "0 A user's fork: two peg hole ends facing each other, each bore drawn 6 deep\n\
         0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 -16 {SIX_ALONG_PLUS_Z} 4-4cyli.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 10 {SIX_ALONG_PLUS_Z} 4-4cyli.dat\n"
    );
    let floors_at = |z: f64| {
        format!(
            "1 16 0 0 {} {SIX_ALONG_PLUS_Z} 4-4disc.dat\n1 16 0 0 {z} {SIX_ALONG_MINUS_Z} 4-4disc.dat\n",
            -z
        )
    };
    let counterbore = |from: f64, length: f64| {
        format!("0 BFC INVERTNEXT\n1 16 0 0 {from} 8 0 0 0 0 -8 0 {length} 0 4-4cyli.dat\n")
    };
    let wall_off_the_grid = "4 16 -10 -10 0.03 10 -10 0.03 10 10 0.03 -10 10 0.03\n";
    let split = |caps: Caps, sections: Vec<Section>| -> Vec<Hole> {
        [-18.0, 18.0]
            .map(|z| ([0.0, 0.0, z], Source::Inferred, caps, sections.clone()))
            .to_vec()
    };
    let cases: [ForkCase; 6] = [
        (
            "open into a free gap",
            fork.clone(),
            split(Caps::None, vec![round(8.0, 2.0), round(6.0, 6.0)]),
            Vec::new(),
        ),
        (
            "closed by a floor where each bore stops",
            fork.clone() + &floors_at(10.0),
            split(Caps::One, vec![round(8.0, 2.0), round(6.0, 6.0)]),
            Vec::new(),
        ),
        (
            "closed by a floor 2 past where each bore stops",
            fork.clone() + &floors_at(8.0),
            split(Caps::One, vec![round(8.0, 2.0), round(6.0, 8.0)]),
            Vec::new(),
        ),
        (
            "open past a counterbore drawn on each inner end",
            fork.clone() + &counterbore(-10.0, 2.0) + &counterbore(8.0, 2.0),
            split(
                Caps::None,
                vec![round(8.0, 2.0), round(6.0, 6.0), round(8.0, 2.0)],
            ),
            Vec::new(),
        ),
        (
            "one through hole where a wider middle is drawn all the way",
            fork.clone() + &counterbore(-10.0, 20.0),
            vec![(
                [0.0, 0.0, 0.0],
                Source::Primitive,
                Caps::None,
                vec![
                    round(8.0, 2.0),
                    round(6.0, 6.0),
                    round(8.0, 20.0),
                    round(6.0, 6.0),
                    round(8.0, 2.0),
                ],
            )],
            Vec::new(),
        ),
        (
            "closed off the 1/16-LDU grid",
            fork.clone() + wall_off_the_grid,
            Vec::new(),
            vec![[0.0, 0.0, -18.0], [0.0, 0.0, 18.0]],
        ),
    ];
    let shadow = restored_library("ldcad-shadow-bundle");
    for (name, part, holes, refused) in cases {
        let mut files = fixture_library().0;
        files.insert("parts/fork.dat".to_string(), part);
        let library = MemoryLibrary(files);
        let extraction = extractor(&library, &shadow).extract("parts/fork.dat");
        assert_eq!(pin_holes(&extraction.connectors), holes, "{name}");
        assert_eq!(refused_mouths(&extraction.issues), refused, "{name}");
    }
}

type FaceKey = ([Option<i64>; 3], [i64; 3], Vec<(i64, i64)>, u8);

fn face_keys(connectors: &[Connector]) -> Vec<FaceKey> {
    let mut keys: Vec<FaceKey> = connectors
        .iter()
        .filter_map(|c| mating_faces(c).ok())
        .flatten()
        .filter(|face| face.gender == Gender::Female)
        .map(|face| {
            (
                face.origin.map(sixteenths),
                face.axis.map(|c| c.round() as i64),
                face.sections
                    .iter()
                    .map(|s| ((s.size * 16.0) as i64, (s.length * 16.0) as i64))
                    .collect(),
                face.caps,
            )
        })
        .collect();
    keys.sort();
    keys
}

#[test]
fn the_steering_arms_fork_holes_read_from_its_geometry_as_ldcad_curates_them() {
    let library = fixture_library();
    let shadow = restored_library("ldcad-shadow-bundle");
    let holes = primitives(&library).split_holes(STEERING_ARM);
    let measured = inferred(&library).hole_inner_ends(STEERING_ARM, holes);
    assert!(refused_mouths(&measured.issues).is_empty());
    let curated = ShadowSnaps::new(&library, &shadow).snaps(STEERING_ARM);
    assert_eq!(
        face_keys(&measured.connectors),
        face_keys(&curated.connectors)
    );
}

fn world(matrix: &Affine, face: &MatingFace) -> ([Option<i64>; 3], [f64; 3]) {
    (
        matrix.apply(face.origin).map(sixteenths),
        matrix.rotate(face.axis),
    )
}

fn seated_pairs(source: &str) -> BTreeSet<(usize, usize)> {
    let library = fixture_library();
    let shadow = restored_library("ldcad-shadow-bundle");
    let mut extractor = extractor(&library, &shadow);
    let model = bake_model(source).expect("the user's model bakes");
    let mut by_part: HashMap<String, Vec<MatingFace>> = HashMap::new();
    let placed: Vec<Vec<MatingFace>> = model
        .instances
        .iter()
        .map(|instance| {
            let path = resolve_reference(&library, Lod::Standard, &instance.part)
                .expect("the part is pinned");
            by_part
                .entry(path.clone())
                .or_insert_with(|| {
                    extractor
                        .extract(&path)
                        .connectors
                        .iter()
                        .filter_map(|c| mating_faces(c).ok())
                        .flatten()
                        .collect()
                })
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
                    let seats = || {
                        let male = SnapShape::of_face(male).expect("the male reads");
                        let female = SnapShape::of_face(female).expect("the female reads");
                        Mate::new(&male, &female).offsets().contains(SEATED)
                    };
                    if male_at == female_at && opposed && seats() {
                        pairs.insert((m, f));
                    }
                }
            }
        }
    }
    pairs
}

#[test]
fn a_users_bricks_pinned_to_a_steering_arm_and_a_steering_bearing_seat_each_pin_in_both() {
    let source = fs::read_to_string(repo(
        "packages/test-fixtures/user-files/my-steering-pins.ldr",
    ))
    .expect("the user's file is readable");
    let (arm, arm_brick, arm_pin) = (0, 1, 2);
    let (bearing, bearing_brick, bearing_pin) = (3, 4, 5);
    assert_eq!(
        seated_pairs(&source),
        [
            (arm_pin, arm),
            (arm_pin, arm_brick),
            (bearing_pin, bearing),
            (bearing_pin, bearing_brick),
        ]
        .into()
    );
}
