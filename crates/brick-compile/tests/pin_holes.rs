mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{sink, Read};
use std::path::{Path, PathBuf};
#[cfg(not(target_os = "wasi"))]
use std::sync::mpsc;
#[cfg(not(target_os = "wasi"))]
use std::thread;
use std::time::Duration;

use brick_connect::{
    mating_faces, Caps, Connector, Gender, Mate, MatingFace, Section, SectionShape, Shape,
    SnapShape, Source, Status,
};
use brick_extract::{
    ConnectorExtractor, Extraction, InferredFeatures, Issue, PrimitiveConnectors, PrimitiveTable,
    SectionVocabulary, ShadowSnaps, Uninferred,
};
use brick_ldraw::library::{resolve_reference, Lod};
use brick_ldraw::model::bake_model;
use brick_math::affine::Affine;
use brick_math::identify::{identifies, sixteenths};
use brick_math::trig::{cos, sin};
use common::{fixture_library, restored_library, MemoryLibrary};
use miniz_oxide::inflate::stream::{inflate, InflateState};
use miniz_oxide::{DataFormat, MZFlush, MZStatus};
use serde_json::Value;

const SEATED: i32 = 0;
const TOWARD_PLUS_Z: &str = "1 0 0 0 0 -1 0 1 0";
const TOWARD_MINUS_Z: &str = "1 0 0 0 0 1 0 -1 0";
const SIX_ALONG_PLUS_Z: &str = "6 0 0 0 0 -6 0 6 0";
const SIX_ALONG_MINUS_Z: &str = "6 0 0 0 0 6 0 -6 0";
const STEERING_ARM: &str = "parts/32069.dat";
const A_HAIR: &str = "1 0 0.000001 0 1 0.000001 -0.000001 -0.000001 1";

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
    .and_then(|features| features.with_axle_config(&pipeline_json("inferred-connectors.json")))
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

type Hole = ([f64; 3], Source, Status, Caps, Vec<Section>);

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
                Some((
                    [m[3], m[7], m[11]],
                    c.source,
                    c.status,
                    *caps,
                    sections.clone(),
                ))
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

fn fork(near_bore: f64) -> String {
    format!(
        "0 A user's fork: two peg hole ends facing each other, each bore drawn short of the other\n\
         0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 -16 6 0 0 0 0 -6 0 {near_bore} 0 4-4cyli.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 10 {SIX_ALONG_PLUS_Z} 4-4cyli.dat\n"
    )
}

fn extract(part: String) -> Extraction {
    let mut files = fixture_library().0;
    files.insert("parts/fork.dat".to_string(), part);
    let library = MemoryLibrary(files);
    let shadow = restored_library("ldcad-shadow-bundle");
    extractor(&library, &shadow).extract("parts/fork.dat")
}

type ForkCase = (&'static str, String, Vec<Hole>, Vec<[f64; 3]>);

#[test]
fn paired_hole_ends_read_their_bores_from_the_cylinders_drawn_and_the_geometry_past_them() {
    let drawn = fork(6.0);
    let floors_at = |z: f64| {
        format!(
            "1 16 0 0 {} {SIX_ALONG_PLUS_Z} 4-4disc.dat\n1 16 0 0 {z} {SIX_ALONG_MINUS_Z} 4-4disc.dat\n",
            -z
        )
    };
    let counterbore = |from: f64, length: f64| {
        format!("0 BFC INVERTNEXT\n1 16 0 0 {from} 8 0 0 0 0 -8 0 {length} 0 4-4cyli.dat\n")
    };
    let wall_off_the_grid = "4 16 -10 -10 0.03 -10 10 0.03 10 10 0.03 10 -10 0.03\n";
    let split = |caps: Caps, sections: Vec<Section>| -> Vec<Hole> {
        [-18.0, 18.0]
            .map(|z| {
                (
                    [0.0, 0.0, z],
                    Source::Inferred,
                    Status::Unverified,
                    caps,
                    sections.clone(),
                )
            })
            .to_vec()
    };
    let through = |status: Status, bore: Vec<Section>| -> Vec<Hole> {
        let sections = [vec![round(8.0, 2.0)], bore, vec![round(8.0, 2.0)]].concat();
        vec![(
            [0.0, 0.0, 0.0],
            Source::Primitive,
            status,
            Caps::None,
            sections,
        )]
    };
    let bore_all_the_way = "0 BFC INVERTNEXT\n1 16 0 0 -10 6 0 0 0 0 -6 0 20 0 4-4cyli.dat\n";
    let ends_only = format!(
        "0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n"
    );
    let cases: [ForkCase; 9] = [
        (
            "open into a free gap",
            drawn.clone(),
            split(Caps::None, vec![round(8.0, 2.0), round(6.0, 6.0)]),
            Vec::new(),
        ),
        (
            "closed by a floor where each bore stops",
            drawn.clone() + &floors_at(10.0),
            split(Caps::One, vec![round(8.0, 2.0), round(6.0, 6.0)]),
            Vec::new(),
        ),
        (
            "closed by a floor 2 past where each bore stops",
            drawn.clone() + &floors_at(8.0),
            split(Caps::One, vec![round(8.0, 2.0), round(6.0, 8.0)]),
            Vec::new(),
        ),
        (
            "open past a counterbore drawn on each inner end",
            drawn.clone() + &counterbore(-10.0, 2.0) + &counterbore(8.0, 2.0),
            split(
                Caps::None,
                vec![round(8.0, 2.0), round(6.0, 6.0), round(8.0, 2.0)],
            ),
            Vec::new(),
        ),
        (
            "one verified through hole where the bore is drawn at R 6 all the way",
            drawn.clone() + bore_all_the_way,
            through(Status::Verified, vec![round(6.0, 32.0)]),
            Vec::new(),
        ),
        (
            "one unverified through hole where a wider middle is drawn all the way",
            drawn.clone() + &counterbore(-10.0, 20.0),
            through(
                Status::Unverified,
                vec![round(6.0, 6.0), round(8.0, 20.0), round(6.0, 6.0)],
            ),
            Vec::new(),
        ),
        (
            "refused where a wider middle is drawn off the 1/16-LDU grid",
            fork(6.03) + &counterbore(-9.97, 19.97),
            Vec::new(),
            vec![[0.0, 0.0, -18.0]],
        ),
        (
            "refused where only the counterbore radius is drawn between the ends",
            ends_only.clone() + &counterbore(-16.0, 32.0),
            Vec::new(),
            vec![[0.0, 0.0, -18.0]],
        ),
        (
            "closed off the 1/16-LDU grid",
            drawn.clone() + wall_off_the_grid,
            Vec::new(),
            vec![[0.0, 0.0, -18.0], [0.0, 0.0, 18.0]],
        ),
    ];
    for (name, part, holes, refused) in cases {
        let extraction = extract(part);
        assert_eq!(pin_holes(&extraction.connectors), holes, "{name}");
        assert_eq!(refused_mouths(&extraction.issues), refused, "{name}");
    }
}

#[test]
fn a_split_hole_whose_drawn_bore_is_off_the_1_16_grid_is_reported_not_published() {
    let extraction = extract(fork(6.03));
    assert_eq!(
        pin_holes(&extraction.connectors),
        vec![(
            [0.0, 0.0, -18.0],
            Source::Inferred,
            Status::Unverified,
            Caps::None,
            vec![round(8.0, 2.0), round(6.0, 6.0)],
        )]
    );
    let unidentified: Vec<(f64, f64)> = extraction
        .issues
        .iter()
        .filter_map(|issue| match issue {
            Issue::Uninferred {
                reason: Uninferred::UnidentifiedSize { size, length },
                ..
            } => Some((*size, *length)),
            _ => None,
        })
        .collect();
    let [(size, length)] = unidentified[..] else {
        panic!("exactly one unidentified section: {unidentified:?}");
    };
    assert_eq!(size, 6.0);
    assert!((length - 6.03).abs() < 1e-9, "{length}");
}

#[cfg(not(target_os = "wasi"))]
fn within<T: Send + 'static>(limit: Duration, run: impl FnOnce() -> T + Send + 'static) -> T {
    let (sent, received) = mpsc::channel();
    thread::spawn(move || sent.send(run()));
    received
        .recv_timeout(limit)
        .unwrap_or_else(|_| panic!("returns within {limit:?}"))
}

#[cfg(target_os = "wasi")]
fn within<T>(_limit: Duration, run: impl FnOnce() -> T) -> T {
    run()
}

#[test]
fn a_counterbore_cylinder_clipped_to_a_sliver_still_returns_promptly() {
    let sliver = format!(
        "0 A user's part: a full R 8 cylinder that reaches 0.0005 past one counterbore\n\
         0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 10 {SIX_ALONG_PLUS_Z} 4-4cyli.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 -20 8 0 0 0 0 -8 0 4.0005 0 4-4cyli.dat\n"
    );
    let (holes, refused) = within(Duration::from_secs(10), move || {
        let extraction = extract(sliver);
        (
            pin_holes(&extraction.connectors),
            refused_mouths(&extraction.issues),
        )
    });
    assert!(holes.is_empty());
    assert_eq!(refused, [[0.0, 0.0, -18.0]]);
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
    let holes = primitives(&library).unresolved_pairs(STEERING_ARM);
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
    seated_pairs_with(fixture_library(), source)
}

fn seated_pairs_with(library: MemoryLibrary, source: &str) -> BTreeSet<(usize, usize)> {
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

#[test]
fn a_users_own_housing_seats_a_pin_in_each_side_hole_past_whose_bore_a_relief_opens() {
    let source = fs::read_to_string(repo("packages/test-fixtures/user-files/my-pin-housing.mpd"))
        .expect("the user's file is readable");
    let housing = source
        .split("0 FILE my-pin-housing.dat\n")
        .nth(1)
        .and_then(|rest| rest.split("0 NOFILE").next())
        .expect("the user's file embeds its housing");
    let mut files = fixture_library().0;
    files.insert("parts/my-pin-housing.dat".to_string(), housing.to_string());
    let library = MemoryLibrary(files);
    let shadow = restored_library("ldcad-shadow-bundle");
    let extraction = extractor(&library, &shadow).extract("parts/my-pin-housing.dat");
    assert!(refused_mouths(&extraction.issues).is_empty());
    let holes = pin_holes(&extraction.connectors);
    assert_eq!(holes.len(), 2, "{holes:?}");
    assert!(
        holes.iter().all(|hole| hole.3 == Caps::One),
        "each side hole is blind: {holes:?}"
    );
    let model = source
        .split("0 NOFILE")
        .next()
        .expect("the user's file has its model");
    let (shell, near_pin, far_pin) = (0, 2, 3);
    let mut blocked_files = library.0.clone();
    assert_eq!(
        seated_pairs_with(library, model),
        [(near_pin, shell), (far_pin, shell)].into()
    );
    blocked_files
        .get_mut("parts/my-pin-housing.dat")
        .expect("the user's housing")
        .push_str("4 16 10 -10 -28 10 10 -28 3 10 -12 3 -10 -12\n");
    let blocked = MemoryLibrary(blocked_files);
    let extraction = extractor(&blocked, &shadow).extract("parts/my-pin-housing.dat");
    let remaining = pin_holes(&extraction.connectors);
    assert_eq!(remaining, vec![holes[0].clone()], "{:?}", extraction.issues);
    assert_eq!(
        seated_pairs_with(blocked, model),
        [(near_pin, shell)].into()
    );
}

const PLAIN_BEAM: &str = "0 A user's beam drawn from plain cylinders\n0 BFC CERTIFY CCW\n";
const LONGER_RAILS: &str = "1 16 0 20 0 20 0 0 0 4 0 0 0 30 box.dat\n\
                            1 16 0 -20 0 20 0 0 0 4 0 0 0 30 box.dat\n";
const PIN_ALONG_Z: &str = "0 0 1 0 1 0 -1 0 0";

fn plain_counterbore(mouth: i32, inward: i32) -> String {
    let (narrow, wide, shoulder) = (-2 * inward, -8 * inward, mouth + 2 * inward);
    format!(
        "1 16 0 0 {mouth} 8 0 0 0 0 {wide} 0 {inward} 0 4-4ndis.dat\n\
         1 16 0 0 {shoulder} 2 0 0 0 0 {narrow} 0 {inward} 0 4-4ring3.dat\n\
         0 BFC INVERTNEXT\n\
         1 16 0 0 {mouth} 8 0 0 0 0 {wide} 0 {} 0 4-4cyli.dat\n",
        2 * inward
    )
}

fn plain_mouth(at: i32, inward: i32) -> String {
    format!(
        "1 16 0 0 {at} 6 0 0 0 0 {} 0 {inward} 0 4-4ndis.dat\n",
        -6 * inward
    )
}

fn plain_bore(from: i32, to: i32) -> String {
    format!(
        "0 BFC INVERTNEXT\n1 16 0 0 {from} 6 0 0 0 0 -6 0 {} 0 4-4cyli.dat\n",
        to - from
    )
}

fn mouth_on_the_axis(z: i64, facing: i64, sections: &[(i64, i64)], caps: u8) -> FaceKey {
    (
        [Some(0), Some(0), Some(-16 * z)],
        [0, 0, -facing],
        sections.iter().map(|&(r, l)| (16 * r, 16 * l)).collect(),
        caps,
    )
}

#[test]
fn a_pin_hole_keeps_the_counterbores_drawn_from_plain_cylinders() {
    let shoulders_both_sides = PLAIN_BEAM.to_string()
        + &plain_counterbore(-10, 1)
        + &plain_counterbore(10, -1)
        + &plain_bore(-8, 8);
    let one_shoulder = PLAIN_BEAM.to_string() + &plain_counterbore(-10, 1) + &plain_bore(-8, 10);
    let floor = format!("1 16 0 0 10 {SIX_ALONG_PLUS_Z} 4-4disc.dat\n");
    let cases = [
        (
            "both sides",
            shoulders_both_sides,
            vec![
                mouth_on_the_axis(10, 1, &[(8, 2), (6, 16), (8, 2)], 0),
                mouth_on_the_axis(-10, -1, &[(8, 2), (6, 16), (8, 2)], 0),
            ],
        ),
        (
            "one side",
            one_shoulder.clone() + &plain_mouth(10, -1),
            vec![
                mouth_on_the_axis(10, 1, &[(6, 18), (8, 2)], 0),
                mouth_on_the_axis(-10, -1, &[(8, 2), (6, 18)], 0),
            ],
        ),
        (
            "closed at the far side",
            one_shoulder.clone() + &floor,
            vec![mouth_on_the_axis(-10, -1, &[(8, 2), (6, 18)], 2)],
        ),
        (
            "closed at the far side, between longer rails",
            one_shoulder + &floor + LONGER_RAILS,
            vec![mouth_on_the_axis(-10, -1, &[(8, 2), (6, 18)], 2)],
        ),
    ];
    for (name, part, mouths) in cases {
        assert_eq!(face_keys(&extract(part).connectors), mouths, "{name}");
    }
}

#[test]
fn a_hole_read_without_the_other_tiers_keeps_its_counterbores() {
    let beam = PLAIN_BEAM.to_string()
        + &plain_counterbore(-10, 1)
        + &plain_counterbore(10, -1)
        + &plain_bore(-8, 8);
    let mut files = fixture_library().0;
    files.insert("parts/beam.dat".to_string(), beam);
    let library = MemoryLibrary(files);
    let table = PrimitiveTable::from_json(&pipeline_json("primitive-connectors.json"))
        .expect("the primitive table parses");
    let alone = inferred(&library)
        .with_hole_ends(&table)
        .infer("parts/beam.dat");
    assert_eq!(
        face_keys(&alone.connectors),
        [(10, 1), (-10, -1)].map(|(z, facing)| mouth_on_the_axis(
            z,
            facing,
            &[(8, 2), (6, 16), (8, 2)],
            0
        ))
    );
}

#[test]
fn a_pin_pushed_home_between_two_plain_beams_seats_in_both() {
    let beam = PLAIN_BEAM.to_string()
        + &plain_counterbore(-10, 1)
        + &plain_counterbore(10, -1)
        + &plain_bore(-8, 8);
    let mut files = fixture_library().0;
    files.insert("parts/beam.dat".to_string(), beam);
    let model = format!(
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 beam.dat\n\
         1 4 0 0 20 1 0 0 0 1 0 0 0 1 beam.dat\n\
         1 0 0 0 10 {PIN_ALONG_Z} 2780.dat\n"
    );
    assert_eq!(
        seated_pairs_with(MemoryLibrary(files), &model),
        [(2, 0), (2, 1)].into()
    );
}

const EARS: [(i32, i32); 2] = [(-40, -20), (20, 40)];

fn plain_fork(ears: [(i32, i32); 2], between_the_ears: &str) -> String {
    let ears = ears
        .map(|(near, far)| plain_mouth(near, 1) + &plain_mouth(far, -1) + &plain_bore(near, far));
    PLAIN_BEAM.to_string() + &ears.concat() + between_the_ears
}

#[test]
fn a_fork_with_plain_holes_reads_a_hole_in_each_ear() {
    let bridge = "1 16 0 20 0 10 0 0 0 4 0 0 0 40 box.dat\n";
    let pads_beside_the_inner_mouths = [(12, -18.5), (-12, -18.5), (12, 18.5), (-12, 18.5)]
        .map(|(y, z)| format!("1 16 0 {y} {z} 6 0 0 0 4 0 0 0 1.5 box.dat\n"))
        .concat();
    let ear_holes: Vec<FaceKey> = [(40, 1), (20, -1), (-20, 1), (-40, -1)]
        .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, 20)], 0))
        .into();
    for between in [bridge, &pads_beside_the_inner_mouths] {
        let fork = extract(plain_fork(EARS, between));
        assert_eq!(face_keys(&fork.connectors), ear_holes, "{between}");
    }
}

#[test]
fn an_ear_whose_hole_the_curated_data_already_covers_gets_no_second_hole() {
    let curated = |middle: i64, length: i64| {
        format!(
            "0 !LDCAD SNAP_CYL [group=hip] [gender=F] [caps=none] [secs=R 6 {length}] \
             [center=true] [slide=true] [pos=0 0 {middle}] [ori=1 0 0 0 0 -1 0 1 0]\n"
        )
    };
    let ends = |near: i64, far: i64| {
        [(far, 1), (near, -1)]
            .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, far - near)], 0))
    };
    let mut files = fixture_library().0;
    files.insert("parts/fork.dat".to_string(), plain_fork(EARS, ""));
    let library = MemoryLibrary(files);
    for (snap, holes) in [
        (curated(0, 84), ends(-42, 42).to_vec()),
        (curated(31, 26), [ends(18, 44), ends(-40, -20)].concat()),
    ] {
        let mut shadow = restored_library("ldcad-shadow-bundle").0;
        shadow.insert("parts/fork.dat".to_string(), snap.clone());
        let shadow = MemoryLibrary(shadow);
        let fork = extractor(&library, &shadow).extract("parts/fork.dat");
        assert_eq!(face_keys(&fork.connectors), holes, "{snap}");
    }
}

#[test]
fn forks_side_by_side_each_keep_their_own_holes() {
    let mut files = fixture_library().0;
    let mut row = PLAIN_BEAM.to_string();
    let forks = [
        [(-40, -20), (20, 40)],
        [(-28, -12), (12, 28)],
        [(-40, -20), (20, 40)],
        [(-30, -6), (6, 30)],
    ];
    let mut holes = Vec::new();
    for (index, ears) in (0..).zip(forks) {
        files.insert(format!("parts/fork-{index}.dat"), plain_fork(ears, ""));
        let x = 40 * index;
        row += &format!("1 16 {x} 0 0 1 0 0 0 1 0 0 0 1 fork-{index}.dat\n");
        let [(outer, near), (far, last)] = ears.map(|(from, to)| (i64::from(from), i64::from(to)));
        let bores = if far - near > 12 {
            vec![(outer, near), (far, last)]
        } else {
            vec![(outer, last)]
        };
        for (from, to) in bores {
            for (z, facing) in [(from, -1), (to, 1)] {
                let (mut at, axis, sections, caps) =
                    mouth_on_the_axis(z, facing, &[(6, to - from)], 0);
                at[0] = Some(16 * i64::from(x));
                holes.push((at, axis, sections, caps));
            }
        }
    }
    files.insert("parts/row.dat".to_string(), row);
    let library = MemoryLibrary(files);
    let shadow = restored_library("ldcad-shadow-bundle");
    let found = extractor(&library, &shadow).extract("parts/row.dat");
    let sorted = |mut keys: Vec<FaceKey>| {
        keys.sort();
        keys
    };
    assert_eq!(sorted(face_keys(&found.connectors)), sorted(holes));
}

fn counterbored_fork() -> String {
    let ears = EARS.map(|(near, far)| {
        plain_counterbore(near, 1) + &plain_counterbore(far, -1) + &plain_bore(near + 2, far - 2)
    });
    PLAIN_BEAM.to_string() + &ears.concat()
}

#[test]
fn a_fork_with_plain_counterbored_holes_reads_a_hole_in_each_ear() {
    let ear_holes: Vec<FaceKey> = [(40, 1), (20, -1), (-20, 1), (-40, -1)]
        .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(8, 2), (6, 16), (8, 2)], 0))
        .into();
    assert_eq!(
        face_keys(&extract(counterbored_fork()).connectors),
        ear_holes
    );
}

fn peg_mouth(at: i32, inward: i32) -> String {
    format!(
        "1 16 0 0 {at} 1 0 0 0 0 {} 0 {inward} 0 peghole.dat\n\
         1 16 0 0 {at} 2 0 0 0 0 {} 0 {inward} 0 4-4ring4.dat\n",
        -inward,
        -2 * inward
    )
}

#[test]
fn a_fork_with_one_ear_closed_behind_its_hole_reads_a_hole_in_each_ear() {
    let ear_holes: Vec<FaceKey> = vec![
        mouth_on_the_axis(20, -1, &[(8, 2), (6, 18)], 2),
        mouth_on_the_axis(-20, 1, &[(8, 2), (6, 16), (8, 2)], 0),
        mouth_on_the_axis(-40, -1, &[(8, 2), (6, 16), (8, 2)], 0),
    ];
    let floor = format!("1 16 0 0 40 {SIX_ALONG_PLUS_Z} 4-4disc.dat\n");
    for mouth in [plain_counterbore, peg_mouth] {
        let fork = PLAIN_BEAM.to_string()
            + &mouth(-40, 1)
            + &mouth(-20, -1)
            + &plain_bore(-38, -22)
            + &mouth(20, 1)
            + &plain_bore(22, 40)
            + &floor;
        assert_eq!(face_keys(&extract(fork).connectors), ear_holes);
    }
    let reversed = PLAIN_BEAM.to_string()
        + &plain_counterbore(40, -1)
        + &plain_counterbore(20, 1)
        + &plain_bore(22, 38)
        + &plain_counterbore(-20, -1)
        + &plain_bore(-40, -22)
        + &format!("1 16 0 0 -40 {SIX_ALONG_MINUS_Z} 4-4disc.dat\n");
    assert_eq!(
        face_keys(&extract(reversed.clone()).connectors),
        vec![
            mouth_on_the_axis(40, 1, &[(8, 2), (6, 16), (8, 2)], 0),
            mouth_on_the_axis(20, -1, &[(8, 2), (6, 16), (8, 2)], 0),
            mouth_on_the_axis(-20, 1, &[(8, 2), (6, 18)], 2),
        ]
    );
    let mut files = fixture_library().0;
    files.insert("parts/fork.dat".to_string(), reversed);
    let library = MemoryLibrary(files);
    let mut shadow = restored_library("ldcad-shadow-bundle").0;
    shadow.insert(
        "parts/fork.dat".to_string(),
        "0 !LDCAD SNAP_FGR [group=door] [genderOfs=M] [seq=2 76 2] [radius=6] [ori=1 0 0 0 0 -1 0 1 0]\n"
            .to_string(),
    );
    let shadow = MemoryLibrary(shadow);
    let curated = extractor(&library, &shadow).extract("parts/fork.dat");
    assert_eq!(
        face_keys(&curated.connectors),
        [(40, 1), (-40, -1)]
            .map(|(z, facing)| { mouth_on_the_axis(z, facing, &[(6, 2), (6, 76), (6, 2)], 0) })
    );
    let shallow = PLAIN_BEAM.to_string()
        + &plain_mouth(-40, 1)
        + &plain_mouth(-20, -1)
        + &plain_bore(-40, -20)
        + &plain_mouth(20, 1)
        + &plain_bore(20, 22)
        + &format!("1 16 0 0 22 {SIX_ALONG_PLUS_Z} 4-4disc.dat\n");
    assert_eq!(
        face_keys(&extract(shallow).connectors),
        [(-20, 1), (-40, -1)].map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, 20)], 0))
    );
}

#[test]
fn a_hole_that_widens_into_a_chamber_inside_a_wall_stays_one_hole() {
    let chamber = "1 16 0 0 -20 6 0 0 0 0 -6 0 1 0 4-4ring1.dat\n\
                   1 16 0 0 20 6 0 0 0 0 6 0 -1 0 4-4ring1.dat\n\
                   0 BFC INVERTNEXT\n1 16 0 0 -20 12 0 0 0 0 -12 0 40 0 4-4cyli.dat\n";
    let ends: Vec<FaceKey> = [(40, 1), (-40, -1)]
        .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, 80)], 0))
        .into();
    assert_eq!(
        face_keys(&extract(plain_fork(EARS, chamber)).connectors),
        ends
    );
}

#[test]
fn a_hole_cut_by_a_groove_or_by_a_crossing_hole_no_wider_than_itself_stays_one_hole() {
    let ends: Vec<FaceKey> = [(40, 1), (-40, -1)]
        .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, 80)], 0))
        .into();
    for edge in [2, 6] {
        let cut = extract(plain_fork([(-40, -edge), (edge, 40)], ""));
        assert_eq!(face_keys(&cut.connectors), ends, "{edge}");
    }
}

#[test]
fn a_frame_whose_walls_have_no_known_thickness_keeps_the_holes_in_its_outer_faces() {
    let walls = [(-40.0, 1), (40.0, -1)].map(|(outer, inward)| {
        let [wide, inner] = [-6.0, 9.6].map(|measure| measure * f64::from(inward));
        format!(
            "1 16 0 0 {outer} 6 0 0 0 0 {wide} 0 {inward} 0 4-4ndis.dat\n\
             1 16 0 0 {} 6 0 0 0 0 {} 0 {} 0 4-4ndis.dat\n\
             0 BFC INVERTNEXT\n\
             1 16 0 0 {outer} 6 0 0 0 0 {wide} 0 {inner} 0 4-4cyli.dat\n",
            outer + inner,
            -wide,
            -inward
        )
    });
    let outer_faces: Vec<FaceKey> = [(40, 1), (-40, -1)]
        .map(|(z, facing)| mouth_on_the_axis(z, facing, &[(6, 80)], 0))
        .into();
    let frame = extract(PLAIN_BEAM.to_string() + &walls.concat());
    assert_eq!(face_keys(&frame.connectors), outer_faces);
}

#[test]
fn a_pin_pushed_into_a_forks_ear_from_between_the_ears_seats() {
    let mut files = fixture_library().0;
    files.insert("parts/fork.dat".to_string(), counterbored_fork());
    let model = format!(
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 fork.dat\n\
         1 0 0 0 20 {PIN_ALONG_Z} 2780.dat\n"
    );
    assert_eq!(
        seated_pairs_with(MemoryLibrary(files), &model),
        [(1, 0)].into()
    );
}

#[test]
fn a_users_bore_drawn_as_raw_quads_is_a_round_pin_hole() {
    let part = format!(
        "0 A user's part: two peg hole ends joined by a bore drawn as raw quads\n\
         0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n\
         4 16 6 0 -16 6 0 16 5.5434 2.2962 16 5.5434 2.2962 -16\n4 16 5.5434 2.2962 -16 5.5434 2.2962 16 4.2426 4.2426 16 4.2426 4.2426 -16\n4 16 4.2426 4.2426 -16 4.2426 4.2426 16 2.2962 5.5434 16 2.2962 5.5434 -16\n4 16 2.2962 5.5434 -16 2.2962 5.5434 16 0 6 16 0 6 -16\n4 16 0 6 -16 0 6 16 -2.2962 5.5434 16 -2.2962 5.5434 -16\n4 16 -2.2962 5.5434 -16 -2.2962 5.5434 16 -4.2426 4.2426 16 -4.2426 4.2426 -16\n4 16 -4.2426 4.2426 -16 -4.2426 4.2426 16 -5.5434 2.2962 16 -5.5434 2.2962 -16\n4 16 -5.5434 2.2962 -16 -5.5434 2.2962 16 -6 0 16 -6 0 -16\n4 16 -6 0 -16 -6 0 16 -5.5434 -2.2962 16 -5.5434 -2.2962 -16\n4 16 -5.5434 -2.2962 -16 -5.5434 -2.2962 16 -4.2426 -4.2426 16 -4.2426 -4.2426 -16\n4 16 -4.2426 -4.2426 -16 -4.2426 -4.2426 16 -2.2962 -5.5434 16 -2.2962 -5.5434 -16\n4 16 -2.2962 -5.5434 -16 -2.2962 -5.5434 16 0 -6 16 0 -6 -16\n4 16 0 -6 -16 0 -6 16 2.2962 -5.5434 16 2.2962 -5.5434 -16\n4 16 2.2962 -5.5434 -16 2.2962 -5.5434 16 4.2426 -4.2426 16 4.2426 -4.2426 -16\n4 16 4.2426 -4.2426 -16 4.2426 -4.2426 16 5.5434 -2.2962 16 5.5434 -2.2962 -16\n4 16 5.5434 -2.2962 -16 5.5434 -2.2962 16 6 0 16 6 0 -16\n"
    );
    let extraction = extract(part);
    let holes = pin_holes(&extraction.connectors);
    assert!(!holes.is_empty(), "{:?}", extraction.issues);
    assert!(
        holes.iter().all(|hole| hole
            .4
            .iter()
            .all(|section| section.shape == SectionShape::Round)),
        "{holes:?}"
    );
}

fn ends_only() -> String {
    format!(
        "0 A user's part: two peg hole ends facing each other\n\
         0 BFC CERTIFY CCW\n\
         1 16 0 0 -18 {TOWARD_PLUS_Z} peghole.dat\n\
         1 16 0 0 18 {TOWARD_MINUS_Z} peghole.dat\n"
    )
}

#[test]
fn a_pin_hole_between_two_lugs_that_stand_proud_opens_only_at_its_own_rim() {
    let mut part = "0 A user's pin joiner with a lug on each side, between two longer rails\n\
                    0 BFC CERTIFY CCW\n\
                    1 16 0 20 0 20 0 0 0 4 0 0 0 30 box.dat\n\
                    1 16 0 -20 0 20 0 0 0 4 0 0 0 30 box.dat\n"
        .to_string();
    for side in [-1, 1] {
        let (mouth, turned) = (10 * side, -side);
        part += &format!(
            "1 16 0 0 {mouth} 1 0 0 0 0 {side} 0 {turned} 0 peghole.dat\n\
             1 16 0 0 {mouth} 2 0 0 0 0 {} 0 {turned} 0 4-4ring4.dat\n\
             1 16 {} 0 0 6 0 0 0 10 0 0 0 12 box.dat\n",
            2 * side,
            16 * side
        );
    }
    part += "0 BFC INVERTNEXT\n1 16 0 0 -8 6 0 0 0 0 -6 0 16 0 4-4cyli.dat\n\
         1 16 0 0 -10 10 0 0 0 0 -10 0 20 0 4-4cyli.dat\n";
    let mouths: Vec<([f64; 3], f64)> = extract(part)
        .connectors
        .iter()
        .filter_map(|connector| mating_faces(connector).ok())
        .flatten()
        .filter(|face| face.gender == Gender::Female)
        .map(|face| (face.origin, face.sections[0].size))
        .collect();
    assert_eq!(mouths, [([0.0, 0.0, 10.0], 8.0), ([0.0, 0.0, -10.0], 8.0)]);
}

#[test]
fn a_floor_at_the_far_counterbore_ends_the_hole_blind() {
    let floor = format!("1 16 0 0 16 {SIX_ALONG_PLUS_Z} 4-4disc.dat\n");
    let extraction = extract(ends_only() + "4 16 6 0 -16 6 0 16 5.5434 2.2962 16 5.5434 2.2962 -16\n4 16 5.5434 2.2962 -16 5.5434 2.2962 16 4.2426 4.2426 16 4.2426 4.2426 -16\n4 16 4.2426 4.2426 -16 4.2426 4.2426 16 2.2962 5.5434 16 2.2962 5.5434 -16\n4 16 2.2962 5.5434 -16 2.2962 5.5434 16 0 6 16 0 6 -16\n4 16 0 6 -16 0 6 16 -2.2962 5.5434 16 -2.2962 5.5434 -16\n4 16 -2.2962 5.5434 -16 -2.2962 5.5434 16 -4.2426 4.2426 16 -4.2426 4.2426 -16\n4 16 -4.2426 4.2426 -16 -4.2426 4.2426 16 -5.5434 2.2962 16 -5.5434 2.2962 -16\n4 16 -5.5434 2.2962 -16 -5.5434 2.2962 16 -6 0 16 -6 0 -16\n4 16 -6 0 -16 -6 0 16 -5.5434 -2.2962 16 -5.5434 -2.2962 -16\n4 16 -5.5434 -2.2962 -16 -5.5434 -2.2962 16 -4.2426 -4.2426 16 -4.2426 -4.2426 -16\n4 16 -4.2426 -4.2426 -16 -4.2426 -4.2426 16 -2.2962 -5.5434 16 -2.2962 -5.5434 -16\n4 16 -2.2962 -5.5434 -16 -2.2962 -5.5434 16 0 -6 16 0 -6 -16\n4 16 0 -6 -16 0 -6 16 2.2962 -5.5434 16 2.2962 -5.5434 -16\n4 16 2.2962 -5.5434 -16 2.2962 -5.5434 16 4.2426 -4.2426 16 4.2426 -4.2426 -16\n4 16 4.2426 -4.2426 -16 4.2426 -4.2426 16 5.5434 -2.2962 16 5.5434 -2.2962 -16\n4 16 5.5434 -2.2962 -16 5.5434 -2.2962 16 6 0 16 6 0 -16\n" + &floor);
    let holes = pin_holes(&extraction.connectors);
    assert!(
        !holes.is_empty() && holes.iter().all(|hole| hole.3 == Caps::One),
        "a floor closes the hole: {holes:?}"
    );
}

#[test]
fn a_through_hole_keeps_a_counterbore_wide_stretch_after_its_mouth() {
    let part = ends_only()
        + "0 BFC INVERTNEXT\n1 16 0 0 -16 8 0 0 0 0 -8 0 4 0 4-4cyli.dat\n"
        + "0 BFC INVERTNEXT\n1 16 0 0 -12 6 0 0 0 0 -6 0 28 0 4-4cyli.dat\n";
    let extraction = extract(part);
    let holes = pin_holes(&extraction.connectors);
    assert_eq!(holes.len(), 1, "{holes:?}");
    let total: f64 = holes[0].4.iter().map(|section| section.length).sum();
    assert_eq!((holes[0].0, total), ([0.0, 0.0, 0.0], 36.0), "{holes:?}");
}

#[test]
fn a_raw_bore_turned_half_a_segment_is_a_round_pin_hole() {
    let extraction = extract(ends_only() + "4 16 5.88471 1.17054 -16 5.88471 1.17054 16 4.98892 3.33354 16 4.98892 3.33354 -16\n4 16 4.98892 3.33354 -16 4.98892 3.33354 16 3.33339 4.98877 16 3.33339 4.98877 -16\n4 16 3.33339 4.98877 -16 3.33339 4.98877 16 1.17061 5.88485 16 1.17061 5.88485 -16\n4 16 1.17061 5.88485 -16 1.17061 5.88485 16 -1.17054 5.88471 16 -1.17054 5.88471 -16\n4 16 -1.17054 5.88471 -16 -1.17054 5.88471 16 -3.33354 4.98892 16 -3.33354 4.98892 -16\n4 16 -3.33354 4.98892 -16 -3.33354 4.98892 16 -4.98877 3.33339 16 -4.98877 3.33339 -16\n4 16 -4.98877 3.33339 -16 -4.98877 3.33339 16 -5.88485 1.17061 16 -5.88485 1.17061 -16\n4 16 -5.88485 1.17061 -16 -5.88485 1.17061 16 -5.88471 -1.17054 16 -5.88471 -1.17054 -16\n4 16 -5.88471 -1.17054 -16 -5.88471 -1.17054 16 -4.98892 -3.33354 16 -4.98892 -3.33354 -16\n4 16 -4.98892 -3.33354 -16 -4.98892 -3.33354 16 -3.33339 -4.98877 16 -3.33339 -4.98877 -16\n4 16 -3.33339 -4.98877 -16 -3.33339 -4.98877 16 -1.17061 -5.88485 16 -1.17061 -5.88485 -16\n4 16 -1.17061 -5.88485 -16 -1.17061 -5.88485 16 1.17054 -5.88471 16 1.17054 -5.88471 -16\n4 16 1.17054 -5.88471 -16 1.17054 -5.88471 16 3.33354 -4.98892 16 3.33354 -4.98892 -16\n4 16 3.33354 -4.98892 -16 3.33354 -4.98892 16 4.98877 -3.33339 16 4.98877 -3.33339 -16\n4 16 4.98877 -3.33339 -16 4.98877 -3.33339 16 5.88485 -1.17061 16 5.88485 -1.17061 -16\n4 16 5.88485 -1.17061 -16 5.88485 -1.17061 16 5.88471 1.17054 16 5.88471 1.17054 -16\n");
    let holes = pin_holes(&extraction.connectors);
    assert!(!holes.is_empty(), "{:?}", extraction.issues);
    assert!(
        holes.iter().all(|hole| hole
            .4
            .iter()
            .all(|section| section.shape == SectionShape::Round)),
        "{holes:?}"
    );
}

#[test]
fn a_raw_bore_vertex_off_its_circle_position_on_one_axis_is_not_a_bore_wall() {
    let extraction = extract(ends_only() + "4 16 5.925942 0.939792 -16 5.925942 0.939792 16 5.346039 2.723943 16 5.346039 2.723943 -16\n4 16 5.346039 2.723943 -16 5.346039 2.723943 16 4.242641 4.242641 16 4.242641 4.242641 -16\n4 16 4.242641 4.242641 -16 4.242641 4.242641 16 2.723943 5.346039 16 2.723943 5.346039 -16\n4 16 2.723943 5.346039 -16 2.723943 5.346039 16 0.938607 5.926130 16 0.938607 5.926130 -16\n4 16 0.938607 5.926130 -16 0.938607 5.926130 16 -0.938607 5.926130 16 -0.938607 5.926130 -16\n4 16 -0.938607 5.926130 -16 -0.938607 5.926130 16 -2.723943 5.346039 16 -2.723943 5.346039 -16\n4 16 -2.723943 5.346039 -16 -2.723943 5.346039 16 -4.242641 4.242641 16 -4.242641 4.242641 -16\n4 16 -4.242641 4.242641 -16 -4.242641 4.242641 16 -5.346039 2.723943 16 -5.346039 2.723943 -16\n4 16 -5.346039 2.723943 -16 -5.346039 2.723943 16 -5.926130 0.938607 16 -5.926130 0.938607 -16\n4 16 -5.926130 0.938607 -16 -5.926130 0.938607 16 -5.926130 -0.938607 16 -5.926130 -0.938607 -16\n4 16 -5.926130 -0.938607 -16 -5.926130 -0.938607 16 -5.346039 -2.723943 16 -5.346039 -2.723943 -16\n4 16 -5.346039 -2.723943 -16 -5.346039 -2.723943 16 -4.242641 -4.242641 16 -4.242641 -4.242641 -16\n4 16 -4.242641 -4.242641 -16 -4.242641 -4.242641 16 -2.723943 -5.346039 16 -2.723943 -5.346039 -16\n4 16 -2.723943 -5.346039 -16 -2.723943 -5.346039 16 -0.938607 -5.926130 16 -0.938607 -5.926130 -16\n4 16 -0.938607 -5.926130 -16 -0.938607 -5.926130 16 0.938607 -5.926130 16 0.938607 -5.926130 -16\n4 16 0.938607 -5.926130 -16 0.938607 -5.926130 16 2.723943 -5.346039 16 2.723943 -5.346039 -16\n4 16 2.723943 -5.346039 -16 2.723943 -5.346039 16 4.242641 -4.242641 16 4.242641 -4.242641 -16\n4 16 4.242641 -4.242641 -16 4.242641 -4.242641 16 5.346039 -2.723943 16 5.346039 -2.723943 -16\n4 16 5.346039 -2.723943 -16 5.346039 -2.723943 16 5.926130 -0.938607 16 5.926130 -0.938607 -16\n4 16 5.926130 -0.938607 -16 5.926130 -0.938607 16 5.925942 0.939792 16 5.925942 0.939792 -16\n");
    let half = std::f64::consts::PI / 20.0;
    let (exact_x, exact_y) = (6.0 * cos(half), 6.0 * sin(half));
    let (x, y): (f64, f64) = (5.925942, 0.939792);
    assert!(identifies((x * x + y * y).sqrt() - 6.0));
    assert!(identifies(x - exact_x) && !identifies(y - exact_y));
    let holes = pin_holes(&extraction.connectors);
    assert!(
        holes.is_empty(),
        "a vertex off its circle position on one axis draws no bore: {holes:?}"
    );
}

#[test]
fn raw_bores_drawn_as_regular_polygons_at_any_turn_are_round_pin_holes() {
    let cases = [
        ("24-gon", "4 16 6.000000 0.000000 -16 6.000000 0.000000 16 5.795555 1.552914 16 5.795555 1.552914 -16\n4 16 5.795555 1.552914 -16 5.795555 1.552914 16 5.196152 3.000000 16 5.196152 3.000000 -16\n4 16 5.196152 3.000000 -16 5.196152 3.000000 16 4.242641 4.242641 16 4.242641 4.242641 -16\n4 16 4.242641 4.242641 -16 4.242641 4.242641 16 3.000000 5.196152 16 3.000000 5.196152 -16\n4 16 3.000000 5.196152 -16 3.000000 5.196152 16 1.552914 5.795555 16 1.552914 5.795555 -16\n4 16 1.552914 5.795555 -16 1.552914 5.795555 16 0.000000 6.000000 16 0.000000 6.000000 -16\n4 16 0.000000 6.000000 -16 0.000000 6.000000 16 -1.552914 5.795555 16 -1.552914 5.795555 -16\n4 16 -1.552914 5.795555 -16 -1.552914 5.795555 16 -3.000000 5.196152 16 -3.000000 5.196152 -16\n4 16 -3.000000 5.196152 -16 -3.000000 5.196152 16 -4.242641 4.242641 16 -4.242641 4.242641 -16\n4 16 -4.242641 4.242641 -16 -4.242641 4.242641 16 -5.196152 3.000000 16 -5.196152 3.000000 -16\n4 16 -5.196152 3.000000 -16 -5.196152 3.000000 16 -5.795555 1.552914 16 -5.795555 1.552914 -16\n4 16 -5.795555 1.552914 -16 -5.795555 1.552914 16 -6.000000 0.000000 16 -6.000000 0.000000 -16\n4 16 -6.000000 0.000000 -16 -6.000000 0.000000 16 -5.795555 -1.552914 16 -5.795555 -1.552914 -16\n4 16 -5.795555 -1.552914 -16 -5.795555 -1.552914 16 -5.196152 -3.000000 16 -5.196152 -3.000000 -16\n4 16 -5.196152 -3.000000 -16 -5.196152 -3.000000 16 -4.242641 -4.242641 16 -4.242641 -4.242641 -16\n4 16 -4.242641 -4.242641 -16 -4.242641 -4.242641 16 -3.000000 -5.196152 16 -3.000000 -5.196152 -16\n4 16 -3.000000 -5.196152 -16 -3.000000 -5.196152 16 -1.552914 -5.795555 16 -1.552914 -5.795555 -16\n4 16 -1.552914 -5.795555 -16 -1.552914 -5.795555 16 -0.000000 -6.000000 16 -0.000000 -6.000000 -16\n4 16 -0.000000 -6.000000 -16 -0.000000 -6.000000 16 1.552914 -5.795555 16 1.552914 -5.795555 -16\n4 16 1.552914 -5.795555 -16 1.552914 -5.795555 16 3.000000 -5.196152 16 3.000000 -5.196152 -16\n4 16 3.000000 -5.196152 -16 3.000000 -5.196152 16 4.242641 -4.242641 16 4.242641 -4.242641 -16\n4 16 4.242641 -4.242641 -16 4.242641 -4.242641 16 5.196152 -3.000000 16 5.196152 -3.000000 -16\n4 16 5.196152 -3.000000 -16 5.196152 -3.000000 16 5.795555 -1.552914 16 5.795555 -1.552914 -16\n4 16 5.795555 -1.552914 -16 5.795555 -1.552914 16 6.000000 0.000000 16 6.000000 0.000000 -16\n"),
        ("20-gon", "4 16 6.000000 0.000000 -16 6.000000 0.000000 16 5.706339 1.854102 16 5.706339 1.854102 -16\n4 16 5.706339 1.854102 -16 5.706339 1.854102 16 4.854102 3.526712 16 4.854102 3.526712 -16\n4 16 4.854102 3.526712 -16 4.854102 3.526712 16 3.526712 4.854102 16 3.526712 4.854102 -16\n4 16 3.526712 4.854102 -16 3.526712 4.854102 16 1.854102 5.706339 16 1.854102 5.706339 -16\n4 16 1.854102 5.706339 -16 1.854102 5.706339 16 0.000000 6.000000 16 0.000000 6.000000 -16\n4 16 0.000000 6.000000 -16 0.000000 6.000000 16 -1.854102 5.706339 16 -1.854102 5.706339 -16\n4 16 -1.854102 5.706339 -16 -1.854102 5.706339 16 -3.526712 4.854102 16 -3.526712 4.854102 -16\n4 16 -3.526712 4.854102 -16 -3.526712 4.854102 16 -4.854102 3.526712 16 -4.854102 3.526712 -16\n4 16 -4.854102 3.526712 -16 -4.854102 3.526712 16 -5.706339 1.854102 16 -5.706339 1.854102 -16\n4 16 -5.706339 1.854102 -16 -5.706339 1.854102 16 -6.000000 0.000000 16 -6.000000 0.000000 -16\n4 16 -6.000000 0.000000 -16 -6.000000 0.000000 16 -5.706339 -1.854102 16 -5.706339 -1.854102 -16\n4 16 -5.706339 -1.854102 -16 -5.706339 -1.854102 16 -4.854102 -3.526712 16 -4.854102 -3.526712 -16\n4 16 -4.854102 -3.526712 -16 -4.854102 -3.526712 16 -3.526712 -4.854102 16 -3.526712 -4.854102 -16\n4 16 -3.526712 -4.854102 -16 -3.526712 -4.854102 16 -1.854102 -5.706339 16 -1.854102 -5.706339 -16\n4 16 -1.854102 -5.706339 -16 -1.854102 -5.706339 16 -0.000000 -6.000000 16 -0.000000 -6.000000 -16\n4 16 -0.000000 -6.000000 -16 -0.000000 -6.000000 16 1.854102 -5.706339 16 1.854102 -5.706339 -16\n4 16 1.854102 -5.706339 -16 1.854102 -5.706339 16 3.526712 -4.854102 16 3.526712 -4.854102 -16\n4 16 3.526712 -4.854102 -16 3.526712 -4.854102 16 4.854102 -3.526712 16 4.854102 -3.526712 -16\n4 16 4.854102 -3.526712 -16 4.854102 -3.526712 16 5.706339 -1.854102 16 5.706339 -1.854102 -16\n4 16 5.706339 -1.854102 -16 5.706339 -1.854102 16 6.000000 0.000000 16 6.000000 0.000000 -16\n"),
        ("16-gon turned 5 degrees", "4 16 5.977168 0.522934 -16 5.977168 0.522934 16 5.322065 2.770492 16 5.322065 2.770492 -16\n4 16 5.322065 2.770492 -16 5.322065 2.770492 16 3.856726 4.596267 16 3.856726 4.596267 -16\n4 16 3.856726 4.596267 -16 3.856726 4.596267 16 1.804235 5.722302 16 1.804235 5.722302 -16\n4 16 1.804235 5.722302 -16 1.804235 5.722302 16 -0.522934 5.977168 16 -0.522934 5.977168 -16\n4 16 -0.522934 5.977168 -16 -0.522934 5.977168 16 -2.770492 5.322065 16 -2.770492 5.322065 -16\n4 16 -2.770492 5.322065 -16 -2.770492 5.322065 16 -4.596267 3.856726 16 -4.596267 3.856726 -16\n4 16 -4.596267 3.856726 -16 -4.596267 3.856726 16 -5.722302 1.804235 16 -5.722302 1.804235 -16\n4 16 -5.722302 1.804235 -16 -5.722302 1.804235 16 -5.977168 -0.522934 16 -5.977168 -0.522934 -16\n4 16 -5.977168 -0.522934 -16 -5.977168 -0.522934 16 -5.322065 -2.770492 16 -5.322065 -2.770492 -16\n4 16 -5.322065 -2.770492 -16 -5.322065 -2.770492 16 -3.856726 -4.596267 16 -3.856726 -4.596267 -16\n4 16 -3.856726 -4.596267 -16 -3.856726 -4.596267 16 -1.804235 -5.722302 16 -1.804235 -5.722302 -16\n4 16 -1.804235 -5.722302 -16 -1.804235 -5.722302 16 0.522934 -5.977168 16 0.522934 -5.977168 -16\n4 16 0.522934 -5.977168 -16 0.522934 -5.977168 16 2.770492 -5.322065 16 2.770492 -5.322065 -16\n4 16 2.770492 -5.322065 -16 2.770492 -5.322065 16 4.596267 -3.856726 16 4.596267 -3.856726 -16\n4 16 4.596267 -3.856726 -16 4.596267 -3.856726 16 5.722302 -1.804235 16 5.722302 -1.804235 -16\n4 16 5.722302 -1.804235 -16 5.722302 -1.804235 16 5.977168 0.522934 16 5.977168 0.522934 -16\n"),
        ("3-decimal 16-gon turned 2.8 degrees", "4 16 5.993 0.293 -16 5.993 0.293 16 5.424 2.564 16 5.424 2.564 -16\n4 16 5.424 2.564 -16 5.424 2.564 16 4.030 4.445 16 4.030 4.445 -16\n4 16 4.030 4.445 -16 4.030 4.445 16 2.023 5.649 16 2.023 5.649 -16\n4 16 2.023 5.649 -16 2.023 5.649 16 -0.293 5.993 16 -0.293 5.993 -16\n4 16 -0.293 5.993 -16 -0.293 5.993 16 -2.564 5.424 16 -2.564 5.424 -16\n4 16 -2.564 5.424 -16 -2.564 5.424 16 -4.445 4.030 16 -4.445 4.030 -16\n4 16 -4.445 4.030 -16 -4.445 4.030 16 -5.649 2.023 16 -5.649 2.023 -16\n4 16 -5.649 2.023 -16 -5.649 2.023 16 -5.993 -0.293 16 -5.993 -0.293 -16\n4 16 -5.993 -0.293 -16 -5.993 -0.293 16 -5.424 -2.564 16 -5.424 -2.564 -16\n4 16 -5.424 -2.564 -16 -5.424 -2.564 16 -4.030 -4.445 16 -4.030 -4.445 -16\n4 16 -4.030 -4.445 -16 -4.030 -4.445 16 -2.023 -5.649 16 -2.023 -5.649 -16\n4 16 -2.023 -5.649 -16 -2.023 -5.649 16 0.293 -5.993 16 0.293 -5.993 -16\n4 16 0.293 -5.993 -16 0.293 -5.993 16 2.564 -5.424 16 2.564 -5.424 -16\n4 16 2.564 -5.424 -16 2.564 -5.424 16 4.445 -4.030 16 4.445 -4.030 -16\n4 16 4.445 -4.030 -16 4.445 -4.030 16 5.649 -2.023 16 5.649 -2.023 -16\n4 16 5.649 -2.023 -16 5.649 -2.023 16 5.993 0.293 16 5.993 0.293 -16\n"),
        ("3-decimal 16-gon listed from its second corner", "4 16 5.543 2.296 -16 6.000 0.000 -16 6.000 0.000 16 5.543 2.296 16\n4 16 4.243 4.243 -16 5.543 2.296 -16 5.543 2.296 16 4.243 4.243 16\n4 16 2.296 5.543 -16 4.243 4.243 -16 4.243 4.243 16 2.296 5.543 16\n4 16 0.000 6.000 -16 2.296 5.543 -16 2.296 5.543 16 0.000 6.000 16\n4 16 -2.296 5.543 -16 0.000 6.000 -16 0.000 6.000 16 -2.296 5.543 16\n4 16 -4.243 4.243 -16 -2.296 5.543 -16 -2.296 5.543 16 -4.243 4.243 16\n4 16 -5.543 2.296 -16 -4.243 4.243 -16 -4.243 4.243 16 -5.543 2.296 16\n4 16 -6.000 0.000 -16 -5.543 2.296 -16 -5.543 2.296 16 -6.000 0.000 16\n4 16 -5.543 -2.296 -16 -6.000 0.000 -16 -6.000 0.000 16 -5.543 -2.296 16\n4 16 -4.243 -4.243 -16 -5.543 -2.296 -16 -5.543 -2.296 16 -4.243 -4.243 16\n4 16 -2.296 -5.543 -16 -4.243 -4.243 -16 -4.243 -4.243 16 -2.296 -5.543 16\n4 16 -0.000 -6.000 -16 -2.296 -5.543 -16 -2.296 -5.543 16 -0.000 -6.000 16\n4 16 2.296 -5.543 -16 -0.000 -6.000 -16 -0.000 -6.000 16 2.296 -5.543 16\n4 16 4.243 -4.243 -16 2.296 -5.543 -16 2.296 -5.543 16 4.243 -4.243 16\n4 16 5.543 -2.296 -16 4.243 -4.243 -16 4.243 -4.243 16 5.543 -2.296 16\n4 16 6.000 0.000 -16 5.543 -2.296 -16 5.543 -2.296 16 6.000 0.000 16\n"),
        ("3-decimal 16-gon turned 2.8 degrees and reversed", "4 16 5.993 0.293 16 5.424 2.564 16 5.424 2.564 -16 5.993 0.293 -16\n4 16 5.424 2.564 16 4.030 4.445 16 4.030 4.445 -16 5.424 2.564 -16\n4 16 4.030 4.445 16 2.023 5.649 16 2.023 5.649 -16 4.030 4.445 -16\n4 16 2.023 5.649 16 -0.293 5.993 16 -0.293 5.993 -16 2.023 5.649 -16\n4 16 -0.293 5.993 16 -2.564 5.424 16 -2.564 5.424 -16 -0.293 5.993 -16\n4 16 -2.564 5.424 16 -4.445 4.030 16 -4.445 4.030 -16 -2.564 5.424 -16\n4 16 -4.445 4.030 16 -5.649 2.023 16 -5.649 2.023 -16 -4.445 4.030 -16\n4 16 -5.649 2.023 16 -5.993 -0.293 16 -5.993 -0.293 -16 -5.649 2.023 -16\n4 16 -5.993 -0.293 16 -5.424 -2.564 16 -5.424 -2.564 -16 -5.993 -0.293 -16\n4 16 -5.424 -2.564 16 -4.030 -4.445 16 -4.030 -4.445 -16 -5.424 -2.564 -16\n4 16 -4.030 -4.445 16 -2.023 -5.649 16 -2.023 -5.649 -16 -4.030 -4.445 -16\n4 16 -2.023 -5.649 16 0.293 -5.993 16 0.293 -5.993 -16 -2.023 -5.649 -16\n4 16 0.293 -5.993 16 2.564 -5.424 16 2.564 -5.424 -16 0.293 -5.993 -16\n4 16 2.564 -5.424 16 4.445 -4.030 16 4.445 -4.030 -16 2.564 -5.424 -16\n4 16 4.445 -4.030 16 5.649 -2.023 16 5.649 -2.023 -16 4.445 -4.030 -16\n4 16 5.649 -2.023 16 5.993 0.293 16 5.993 0.293 -16 5.649 -2.023 -16\n"),
        ("20-gon listed from its second corner", "4 16 5.706339097771 1.854101966250 -16 6.000000000000 0.000000000000 -16 6.000000000000 0.000000000000 16 5.706339097771 1.854101966250 16\n4 16 4.854101966250 3.526711513755 -16 5.706339097771 1.854101966250 -16 5.706339097771 1.854101966250 16 4.854101966250 3.526711513755 16\n4 16 3.526711513755 4.854101966250 -16 4.854101966250 3.526711513755 -16 4.854101966250 3.526711513755 16 3.526711513755 4.854101966250 16\n4 16 1.854101966250 5.706339097771 -16 3.526711513755 4.854101966250 -16 3.526711513755 4.854101966250 16 1.854101966250 5.706339097771 16\n4 16 0.000000000000 6.000000000000 -16 1.854101966250 5.706339097771 -16 1.854101966250 5.706339097771 16 0.000000000000 6.000000000000 16\n4 16 -1.854101966250 5.706339097771 -16 0.000000000000 6.000000000000 -16 0.000000000000 6.000000000000 16 -1.854101966250 5.706339097771 16\n4 16 -3.526711513755 4.854101966250 -16 -1.854101966250 5.706339097771 -16 -1.854101966250 5.706339097771 16 -3.526711513755 4.854101966250 16\n4 16 -4.854101966250 3.526711513755 -16 -3.526711513755 4.854101966250 -16 -3.526711513755 4.854101966250 16 -4.854101966250 3.526711513755 16\n4 16 -5.706339097771 1.854101966250 -16 -4.854101966250 3.526711513755 -16 -4.854101966250 3.526711513755 16 -5.706339097771 1.854101966250 16\n4 16 -6.000000000000 0.000000000000 -16 -5.706339097771 1.854101966250 -16 -5.706339097771 1.854101966250 16 -6.000000000000 0.000000000000 16\n4 16 -5.706339097771 -1.854101966250 -16 -6.000000000000 0.000000000000 -16 -6.000000000000 0.000000000000 16 -5.706339097771 -1.854101966250 16\n4 16 -4.854101966250 -3.526711513755 -16 -5.706339097771 -1.854101966250 -16 -5.706339097771 -1.854101966250 16 -4.854101966250 -3.526711513755 16\n4 16 -3.526711513755 -4.854101966250 -16 -4.854101966250 -3.526711513755 -16 -4.854101966250 -3.526711513755 16 -3.526711513755 -4.854101966250 16\n4 16 -1.854101966250 -5.706339097771 -16 -3.526711513755 -4.854101966250 -16 -3.526711513755 -4.854101966250 16 -1.854101966250 -5.706339097771 16\n4 16 -0.000000000000 -6.000000000000 -16 -1.854101966250 -5.706339097771 -16 -1.854101966250 -5.706339097771 16 -0.000000000000 -6.000000000000 16\n4 16 1.854101966250 -5.706339097771 -16 -0.000000000000 -6.000000000000 -16 -0.000000000000 -6.000000000000 16 1.854101966250 -5.706339097771 16\n4 16 3.526711513755 -4.854101966250 -16 1.854101966250 -5.706339097771 -16 1.854101966250 -5.706339097771 16 3.526711513755 -4.854101966250 16\n4 16 4.854101966250 -3.526711513755 -16 3.526711513755 -4.854101966250 -16 3.526711513755 -4.854101966250 16 4.854101966250 -3.526711513755 16\n4 16 5.706339097771 -1.854101966250 -16 4.854101966250 -3.526711513755 -16 4.854101966250 -3.526711513755 16 5.706339097771 -1.854101966250 16\n4 16 6.000000000000 0.000000000000 -16 5.706339097771 -1.854101966250 -16 5.706339097771 -1.854101966250 16 6.000000000000 0.000000000000 16\n"),
        ("24-gon listed from its second corner", "4 16 5.795554957734 1.552914270615 -16 6.000000000000 0.000000000000 -16 6.000000000000 0.000000000000 16 5.795554957734 1.552914270615 16\n4 16 5.196152422707 3.000000000000 -16 5.795554957734 1.552914270615 -16 5.795554957734 1.552914270615 16 5.196152422707 3.000000000000 16\n4 16 4.242640687119 4.242640687119 -16 5.196152422707 3.000000000000 -16 5.196152422707 3.000000000000 16 4.242640687119 4.242640687119 16\n4 16 3.000000000000 5.196152422707 -16 4.242640687119 4.242640687119 -16 4.242640687119 4.242640687119 16 3.000000000000 5.196152422707 16\n4 16 1.552914270615 5.795554957734 -16 3.000000000000 5.196152422707 -16 3.000000000000 5.196152422707 16 1.552914270615 5.795554957734 16\n4 16 0.000000000000 6.000000000000 -16 1.552914270615 5.795554957734 -16 1.552914270615 5.795554957734 16 0.000000000000 6.000000000000 16\n4 16 -1.552914270615 5.795554957734 -16 0.000000000000 6.000000000000 -16 0.000000000000 6.000000000000 16 -1.552914270615 5.795554957734 16\n4 16 -3.000000000000 5.196152422707 -16 -1.552914270615 5.795554957734 -16 -1.552914270615 5.795554957734 16 -3.000000000000 5.196152422707 16\n4 16 -4.242640687119 4.242640687119 -16 -3.000000000000 5.196152422707 -16 -3.000000000000 5.196152422707 16 -4.242640687119 4.242640687119 16\n4 16 -5.196152422707 3.000000000000 -16 -4.242640687119 4.242640687119 -16 -4.242640687119 4.242640687119 16 -5.196152422707 3.000000000000 16\n4 16 -5.795554957734 1.552914270615 -16 -5.196152422707 3.000000000000 -16 -5.196152422707 3.000000000000 16 -5.795554957734 1.552914270615 16\n4 16 -6.000000000000 0.000000000000 -16 -5.795554957734 1.552914270615 -16 -5.795554957734 1.552914270615 16 -6.000000000000 0.000000000000 16\n4 16 -5.795554957734 -1.552914270615 -16 -6.000000000000 0.000000000000 -16 -6.000000000000 0.000000000000 16 -5.795554957734 -1.552914270615 16\n4 16 -5.196152422707 -3.000000000000 -16 -5.795554957734 -1.552914270615 -16 -5.795554957734 -1.552914270615 16 -5.196152422707 -3.000000000000 16\n4 16 -4.242640687119 -4.242640687119 -16 -5.196152422707 -3.000000000000 -16 -5.196152422707 -3.000000000000 16 -4.242640687119 -4.242640687119 16\n4 16 -3.000000000000 -5.196152422707 -16 -4.242640687119 -4.242640687119 -16 -4.242640687119 -4.242640687119 16 -3.000000000000 -5.196152422707 16\n4 16 -1.552914270615 -5.795554957734 -16 -3.000000000000 -5.196152422707 -16 -3.000000000000 -5.196152422707 16 -1.552914270615 -5.795554957734 16\n4 16 -0.000000000000 -6.000000000000 -16 -1.552914270615 -5.795554957734 -16 -1.552914270615 -5.795554957734 16 -0.000000000000 -6.000000000000 16\n4 16 1.552914270615 -5.795554957734 -16 -0.000000000000 -6.000000000000 -16 -0.000000000000 -6.000000000000 16 1.552914270615 -5.795554957734 16\n4 16 3.000000000000 -5.196152422707 -16 1.552914270615 -5.795554957734 -16 1.552914270615 -5.795554957734 16 3.000000000000 -5.196152422707 16\n4 16 4.242640687119 -4.242640687119 -16 3.000000000000 -5.196152422707 -16 3.000000000000 -5.196152422707 16 4.242640687119 -4.242640687119 16\n4 16 5.196152422707 -3.000000000000 -16 4.242640687119 -4.242640687119 -16 4.242640687119 -4.242640687119 16 5.196152422707 -3.000000000000 16\n4 16 5.795554957734 -1.552914270615 -16 5.196152422707 -3.000000000000 -16 5.196152422707 -3.000000000000 16 5.795554957734 -1.552914270615 16\n4 16 6.000000000000 0.000000000000 -16 5.795554957734 -1.552914270615 -16 5.795554957734 -1.552914270615 16 6.000000000000 0.000000000000 16\n"),
    ];
    for (name, bore) in cases {
        let extraction = extract(ends_only() + bore);
        let holes = pin_holes(&extraction.connectors);
        assert!(!holes.is_empty(), "{name}: {:?}", extraction.issues);
        assert!(
            holes.iter().all(|hole| hole
                .4
                .iter()
                .all(|section| section.shape == SectionShape::Round)),
            "{name}: {holes:?}"
        );
    }
}

#[test]
fn a_counterbore_whose_shoulder_is_a_ring_keeps_its_bore_past_it() {
    let part = concat!(
        "0 A user's part: two peg hole ends, each bore drawn past a ring-primitive shoulder\n",
        "0 BFC CERTIFY CCW\n",
        "1 16 0 0 -19 -8 0 0 0 0 8 0 1 0 4-4ndis.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 -17 -6 0 0 0 0 6 0 2 0 4-4cyli.dat\n",
        "1 16 0 0 -19 -1 0 0 0 0 1 0 1 0 peghole.dat\n",
        "1 16 0 0 -15 -7.5 0 0 0 0 7.5 0 -1 0 2-4ndis.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 -15 -4.2426 0 -4.2426 -4.2426 0 4.2426 0 3 0 3-4cyli.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 -15 -7.5 0 0 0 0 7.5 0 3 0 2-4cyli.dat\n",
        "1 16 0 0 -12 -1.5 0 0 0 0 1.5 0 -1 0 2-4ring4.dat\n",
        "1 16 0 0 -8 -6 0 0 0 0 6 0 1 0 4-4ndis.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 -3 -6 0 0 0 0 6 0 -5 0 4-4cyli.dat\n",
        "1 16 0 0 -3 -6 0 0 0 0 -6 0 -5 0 2-4ndis.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 3 -6 0 0 0 0 6 0 5 0 4-4cyli.dat\n",
        "1 16 0 0 10 1 0 0 0 0 1 0 -1 0 peghole.dat\n",
        "1 16 0 0 10 8 0 0 0 0 8 0 -1 0 4-4ndis.dat\n",
        "1 16 0 0 3 -6 0 0 0 0 -6 0 5 0 2-4ndis.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 3 5.3033 0 -5.3033 5.3033 0 5.3033 0 3 0 1-4cyli.dat\n",
        "0 BFC INVERTNEXT\n1 16 0 0 -6 5.3033 0 -5.3033 5.3033 0 5.3033 0 3 0 1-4cyli.dat\n",
        "1 16 0 0 3 2 0 0 0 0 2 0 -1 0 4-4ring3.dat\n",
        "4 16 51 10 -15 -11 10 -15 -14 14 -15 54 14 -15\n",
        "4 16 -11 -6 -15 51 -6 -15 54 -10 -15 -14 -10 -15\n",
        "4 16 -11 -6 -15 -11 -5.543 -15 -2.296 -5.543 -15 0 -6 -15\n",
        "4 16 -11 -5.543 -15 -11 -5 -15 -3.109 -5 -15 -2.296 -5.543 -15\n",
        "4 16 0 -6 -15 2.296 -5.543 -15 17.704 -5.543 -15 20 -6 -15\n",
        "4 16 2.296 -5.543 -15 3.109 -5 -15 16.891 -5 -15 17.704 -5.543 -15\n",
        "4 16 7.5 0 -15 7.5 7.5 -15 9 10 -15 9 0 -15\n",
        "4 16 -7.5 7.5 -15 -7.5 0 -15 -9 0 -15 -9 10 -15\n",
        "4 16 7.5 7.5 -15 -7.5 7.5 -15 -9 10 -15 9 10 -15\n",
        "4 16 6 0 3 6 -6 3 7 -8 3 7 2.513 3\n",
        "4 16 6 -6 3 -6 -6 3 -7 -8 3 7 -8 3\n",
        "4 16 -6 -6 3 -6 0 3 -7 2.513 3 -7 -8 3\n",
        "4 16 -6 0 3 -5.543 2.296 3 -6.929 2.87 3 -7 2.513 3\n",
        "4 16 -5.543 2.296 3 -4.243 4.243 3 -5.303 5.303 3 -6.929 2.87 3\n",
        "4 16 -4.243 4.243 3 -2.296 5.543 3 -2.87 6.929 3 -5.303 5.303 3\n",
        "4 16 -2.296 5.543 3 0 6 3 0 7.5 3 -2.87 6.929 3\n",
        "4 16 0 6 3 2.296 5.543 3 2.87 6.929 3 0 7.5 3\n",
        "4 16 2.296 5.543 3 4.243 4.243 3 5.303 5.303 3 2.87 6.929 3\n",
        "4 16 4.243 4.243 3 5.543 2.296 3 6.929 2.87 3 5.303 5.303 3\n",
        "4 16 5.543 2.296 3 6 0 3 7 2.513 3 6.929 2.87 3\n",
    );
    let extraction = extract(part.to_string());
    assert!(
        refused_mouths(&extraction.issues).is_empty(),
        "{:?}",
        extraction.issues
    );
    let holes = pin_holes(&extraction.connectors);
    assert_eq!(
        holes
            .iter()
            .map(|hole| (hole.3, hole.4.clone()))
            .collect::<Vec<_>>(),
        vec![
            (Caps::None, vec![round(8.0, 2.0), round(6.0, 5.0)]),
            (Caps::None, vec![round(8.0, 2.0), round(6.0, 2.0)]),
        ],
        "each hole's bore runs past its shoulder and opens where its walls end"
    );
}

#[test]
fn a_3_decimal_bore_off_the_circle_is_not_a_round_pin_hole() {
    let cases = [
        ("one corner 0.001 off on one axis", "4 16 6.000 0.001 -16 6.000 0.001 16 5.543 2.296 16 5.543 2.296 -16\n4 16 5.543 2.296 -16 5.543 2.296 16 4.243 4.243 16 4.243 4.243 -16\n4 16 4.243 4.243 -16 4.243 4.243 16 2.296 5.543 16 2.296 5.543 -16\n4 16 2.296 5.543 -16 2.296 5.543 16 0.000 6.000 16 0.000 6.000 -16\n4 16 0.000 6.000 -16 0.000 6.000 16 -2.296 5.543 16 -2.296 5.543 -16\n4 16 -2.296 5.543 -16 -2.296 5.543 16 -4.243 4.243 16 -4.243 4.243 -16\n4 16 -4.243 4.243 -16 -4.243 4.243 16 -5.543 2.296 16 -5.543 2.296 -16\n4 16 -5.543 2.296 -16 -5.543 2.296 16 -6.000 0.000 16 -6.000 0.000 -16\n4 16 -6.000 0.000 -16 -6.000 0.000 16 -5.543 -2.296 16 -5.543 -2.296 -16\n4 16 -5.543 -2.296 -16 -5.543 -2.296 16 -4.243 -4.243 16 -4.243 -4.243 -16\n4 16 -4.243 -4.243 -16 -4.243 -4.243 16 -2.296 -5.543 16 -2.296 -5.543 -16\n4 16 -2.296 -5.543 -16 -2.296 -5.543 16 -0.000 -6.000 16 -0.000 -6.000 -16\n4 16 -0.000 -6.000 -16 -0.000 -6.000 16 2.296 -5.543 16 2.296 -5.543 -16\n4 16 2.296 -5.543 -16 2.296 -5.543 16 4.243 -4.243 16 4.243 -4.243 -16\n4 16 4.243 -4.243 -16 4.243 -4.243 16 5.543 -2.296 16 5.543 -2.296 -16\n4 16 5.543 -2.296 -16 5.543 -2.296 16 6.000 0.001 16 6.000 0.001 -16\n"),
        ("ellipse of radii 6 and 6.01", "4 16 6.000 0.000 -16 6.000 0.000 16 5.543 2.300 16 5.543 2.300 -16\n4 16 5.543 2.300 -16 5.543 2.300 16 4.243 4.250 16 4.243 4.250 -16\n4 16 4.243 4.250 -16 4.243 4.250 16 2.296 5.553 16 2.296 5.553 -16\n4 16 2.296 5.553 -16 2.296 5.553 16 0.000 6.010 16 0.000 6.010 -16\n4 16 0.000 6.010 -16 0.000 6.010 16 -2.296 5.553 16 -2.296 5.553 -16\n4 16 -2.296 5.553 -16 -2.296 5.553 16 -4.243 4.250 16 -4.243 4.250 -16\n4 16 -4.243 4.250 -16 -4.243 4.250 16 -5.543 2.300 16 -5.543 2.300 -16\n4 16 -5.543 2.300 -16 -5.543 2.300 16 -6.000 0.000 16 -6.000 0.000 -16\n4 16 -6.000 0.000 -16 -6.000 0.000 16 -5.543 -2.300 16 -5.543 -2.300 -16\n4 16 -5.543 -2.300 -16 -5.543 -2.300 16 -4.243 -4.250 16 -4.243 -4.250 -16\n4 16 -4.243 -4.250 -16 -4.243 -4.250 16 -2.296 -5.553 16 -2.296 -5.553 -16\n4 16 -2.296 -5.553 -16 -2.296 -5.553 16 -0.000 -6.010 16 -0.000 -6.010 -16\n4 16 -0.000 -6.010 -16 -0.000 -6.010 16 2.296 -5.553 16 2.296 -5.553 -16\n4 16 2.296 -5.553 -16 2.296 -5.553 16 4.243 -4.250 16 4.243 -4.250 -16\n4 16 4.243 -4.250 -16 4.243 -4.250 16 5.543 -2.300 16 5.543 -2.300 -16\n4 16 5.543 -2.300 -16 5.543 -2.300 16 6.000 0.000 16 6.000 0.000 -16\n"),
    ];
    for (name, bore) in cases {
        let extraction = extract(ends_only() + bore);
        let holes = pin_holes(&extraction.connectors);
        assert!(
            holes.iter().all(|hole| hole
                .4
                .iter()
                .any(|section| section.shape != SectionShape::Round)),
            "{name}: {holes:?}"
        );
    }
}

fn raw_ring(sides: usize, radius: f64, turn: f64, decimals: usize, from: f64, to: f64) -> String {
    let corner = |k: usize| {
        let angle = 2.0 * std::f64::consts::PI * k as f64 / sides as f64 + turn;
        (
            format!("{:.*}", decimals, radius * cos(angle)),
            format!("{:.*}", decimals, radius * sin(angle)),
        )
    };
    (0..sides)
        .map(|k| {
            let (x1, y1) = corner(k);
            let (x2, y2) = corner(k + 1);
            format!("4 16 {x1} {y1} {from} {x1} {y1} {to} {x2} {y2} {to} {x2} {y2} {from}\n")
        })
        .collect()
}

fn with_a_turned_copy(own_part: &str, away: u32, turn: &str) -> MemoryLibrary {
    let mut files = fixture_library().0;
    files.insert("parts/my-own-part.dat".to_string(), own_part.to_string());
    files.insert(
        "parts/my-turned-part.dat".to_string(),
        format!(
            "0 A user's part: another of their parts, turned a little\n\
             0 BFC CERTIFY CCW\n\
             1 16 {away} 0 0 {turn} my-own-part.dat\n"
        ),
    );
    MemoryLibrary(files)
}

#[test]
fn a_users_beam_drawn_far_from_its_origin_and_tilted_by_a_hair_seats_a_pin_in_each_end() {
    let own_part = ends_only() + &raw_ring(16, 6.0, 0.0, 4, -16.0, 16.0);
    let (beam, near_pin, far_pin) = (0, 1, 2);
    for away in [4_000, 1_000_000] {
        let model = format!(
            "1 16 -{away} 0 0 1 0 0 0 1 0 0 0 1 my-turned-part.dat\n\
             1 0 0 0 -18 0 0 1 0 1 0 -1 0 0 2780.dat\n\
             1 0 0 0 18 0 0 1 0 1 0 -1 0 0 2780.dat\n"
        );
        assert_eq!(
            seated_pairs_with(with_a_turned_copy(&own_part, away, A_HAIR), &model),
            [(near_pin, beam), (far_pin, beam)].into(),
            "{away} LDU away"
        );
    }
}

#[test]
fn a_raw_relief_between_two_raw_bore_stretches_leaves_the_hole_open() {
    let bore = raw_ring(16, 6.0, 0.0, 3, -16.0, -6.0)
        + &raw_ring(16, 7.0, 0.0, 3, -6.0, 6.0)
        + &raw_ring(16, 6.0, 0.0, 3, 6.0, 16.0);
    let extraction = extract(ends_only() + &bore);
    let holes = pin_holes(&extraction.connectors);
    assert_eq!(holes.len(), 1, "{:?}", extraction.issues);
    assert_eq!(holes[0].3, Caps::None, "{holes:?}");
    assert!(
        holes[0]
            .4
            .iter()
            .all(|section| section.shape == SectionShape::Round),
        "{holes:?}"
    );
}

#[test]
fn a_raw_bore_whose_closing_corner_is_recomputed_is_a_round_pin_hole() {
    for sides in [16usize, 20, 24, 28, 32] {
        let mut bore = String::new();
        for k in 0..sides {
            let a = 2.0 * std::f64::consts::PI * k as f64 / sides as f64;
            let b = 2.0 * std::f64::consts::PI * (k + 1) as f64 / sides as f64;
            let (x1, y1) = (6.0 * cos(a), 6.0 * sin(a));
            let (mut x2, mut y2) = (6.0 * cos(b), 6.0 * sin(b));
            if k + 1 == sides {
                x2 = x2.next_up().next_up();
                y2 = y2.next_down();
            }
            bore += &format!("4 16 {x1} {y1} -16 {x1} {y1} 16 {x2} {y2} 16 {x2} {y2} -16\n");
        }
        let extraction = extract(ends_only() + &bore);
        let holes = pin_holes(&extraction.connectors);
        assert!(!holes.is_empty(), "{sides}: {:?}", extraction.issues);
        assert!(
            holes.iter().all(|hole| hole
                .4
                .iter()
                .all(|section| section.shape == SectionShape::Round)),
            "{sides}: {holes:?}"
        );
    }
}

#[test]
fn a_3_decimal_raw_32_gon_is_a_round_pin_hole() {
    for turn in [0.0, 0.02, 0.05, 0.1, 1.0] {
        let extraction = extract(ends_only() + &raw_ring(32, 6.0, turn, 3, -16.0, 16.0));
        let holes = pin_holes(&extraction.connectors);
        assert!(!holes.is_empty(), "{turn}: {:?}", extraction.issues);
        assert!(
            holes.iter().all(|hole| hole
                .4
                .iter()
                .all(|section| section.shape == SectionShape::Round)),
            "{turn}: {holes:?}"
        );
    }
}

#[test]
fn the_large_steering_arms_pin_holds_no_hole_without_its_shadow_file() {
    let library = with_library_closure(fixture_library(), &["41894.dat"]);
    let holes = primitives(&library).unresolved_pairs("parts/41894.dat");
    let measured = inferred(&library).hole_inner_ends("parts/41894.dat", holes);
    let holes = pin_holes(&measured.connectors);
    assert_eq!(holes.len(), 2, "{holes:?}");
    assert!(holes.iter().all(|hole| hole.0[0] == 0.0), "{holes:?}");
}

#[test]
fn a_raw_bore_cut_by_a_notch_keeps_its_pin_holes_without_its_shadow_file() {
    let library = with_library_closure(fixture_library(), &["2607.dat"]);
    let pairs = primitives(&library).unresolved_pairs("parts/2607.dat");
    let measured = inferred(&library).hole_inner_ends("parts/2607.dat", pairs);
    let holes = pin_holes(&measured.connectors);
    assert_eq!(
        holes
            .iter()
            .map(|hole| (hole.3, hole.4.clone()))
            .collect::<Vec<_>>(),
        vec![(
            Caps::None,
            vec![round(8.0, 2.0), round(6.0, 16.0), round(8.0, 2.0)]
        )],
        "{holes:?}"
    );
}

#[test]
fn raw_8_gon_and_12_gon_bores_are_not_axle_holes() {
    for sides in [8usize, 12] {
        let extraction = extract(ends_only() + &raw_ring(sides, 6.0, 0.0, 3, -16.0, 16.0));
        let holes = pin_holes(&extraction.connectors);
        assert!(holes.is_empty(), "{sides}: {holes:?}");
        assert!(
            extraction
                .issues
                .iter()
                .any(|issue| matches!(issue, Issue::UndrawnHoleInterior { .. })),
            "{sides}: {:?}",
            extraction.issues
        );
    }
}

#[test]
fn an_outward_raw_ring_between_two_mouths_is_not_a_pin_hole() {
    let outward = raw_ring(16, 6.0, 0.0, 3, 16.0, -16.0);
    let extraction = extract(ends_only() + &outward);
    let holes = pin_holes(&extraction.connectors);
    assert!(holes.is_empty(), "{holes:?}");
    assert!(
        extraction
            .issues
            .iter()
            .any(|issue| matches!(issue, Issue::UndrawnHoleInterior { .. })),
        "{:?}",
        extraction.issues
    );
}

#[test]
fn an_outward_primitive_cylinder_between_two_mouths_is_not_a_pin_hole() {
    let extraction = extract(ends_only() + "1 16 0 0 -16 6 0 0 0 0 -6 0 32 0 4-4cyli.dat\n");
    let holes = pin_holes(&extraction.connectors);
    assert!(holes.is_empty(), "{holes:?}");
    assert!(
        extraction
            .issues
            .iter()
            .any(|issue| matches!(issue, Issue::UndrawnHoleInterior { .. })),
        "{:?}",
        extraction.issues
    );
}

#[test]
fn a_mirrored_inverted_cylinder_between_two_mouths_is_a_pin_hole() {
    let extraction =
        extract(ends_only() + "0 BFC INVERTNEXT\n1 16 0 0 -16 6 0 0 0 0 6 0 32 0 4-4cyli.dat\n");
    let holes = pin_holes(&extraction.connectors);
    assert_eq!(holes.len(), 1, "{:?}", extraction.issues);
    assert_eq!(holes[0].1, Source::Primitive, "{holes:?}");
    assert!(
        holes[0]
            .4
            .iter()
            .any(|s| s.shape == SectionShape::Round && s.radius == 6.0),
        "{holes:?}"
    );
}

#[test]
fn a_mirrored_outward_cylinder_between_two_mouths_is_not_a_pin_hole() {
    let extraction = extract(ends_only() + "1 16 0 0 -16 6 0 0 0 0 6 0 32 0 4-4cyli.dat\n");
    let holes = pin_holes(&extraction.connectors);
    assert!(holes.is_empty(), "{holes:?}");
    assert!(
        extraction
            .issues
            .iter()
            .any(|issue| matches!(issue, Issue::UndrawnHoleInterior { .. })),
        "{:?}",
        extraction.issues
    );
}

#[test]
fn a_clipping_statement_in_a_cylinder_applies_its_winding_or_keeps_the_current_one() {
    let cases: [(&[&str], bool); 8] = [
        (&["0 BFC CLIP CW"], true),
        (&["0 BFC NOCLIP CW"], true),
        (&["0 BFC CW CLIP"], true),
        (&["0 BFC CLIP CCW"], false),
        (&["0 BFC CLIP"], false),
        (&["0 BFC NOCLIP"], false),
        (&["0 BFC CW", "0 BFC NOCLIP"], true),
        (&["0 BFC CLIP CW", "0 BFC NOCLIP CCW"], false),
    ];
    for (statements, inward) in cases {
        let mut files = fixture_library().0;
        let cylinder = files
            .get("p/4-4cyli.dat")
            .expect("the library has the cylinder")
            .clone();
        let at = cylinder
            .lines()
            .position(|line| line.starts_with("4 "))
            .expect("the cylinder draws faces");
        let mut lines: Vec<String> = cylinder.lines().map(str::to_string).collect();
        lines.splice(at..at, statements.iter().map(|s| s.to_string()));
        files.insert("p/8-8cyli.dat".to_string(), lines.join("\n") + "\n");
        files.insert(
            "parts/fork.dat".to_string(),
            ends_only() + "1 16 0 0 -16 6 0 0 0 0 -6 0 32 0 8-8cyli.dat\n",
        );
        let library = MemoryLibrary(files);
        let shadow = restored_library("ldcad-shadow-bundle");
        let extraction = extractor(&library, &shadow).extract("parts/fork.dat");
        let holes = pin_holes(&extraction.connectors);
        if inward {
            assert_eq!(holes.len(), 1, "{statements:?}: {:?}", extraction.issues);
            assert_eq!(holes[0].1, Source::Primitive, "{statements:?}: {holes:?}");
            assert_eq!(holes[0].3, Caps::None, "{statements:?}: {holes:?}");
        } else {
            assert!(holes.is_empty(), "{statements:?}: {holes:?}");
            assert!(
                !refused_mouths(&extraction.issues).is_empty(),
                "{statements:?}: {:?}",
                extraction.issues
            );
        }
    }
}

#[test]
fn imported_bores_refuse_faces_that_enter_anywhere_along_the_hole() {
    let bore = ends_only() + &raw_ring(16, 6.0, 0.0, 4, -16.0, 16.0);
    let clear = extract(bore.clone());
    assert_eq!(
        pin_holes(&clear.connectors)
            .into_iter()
            .map(|hole| (hole.3, hole.4))
            .collect::<Vec<_>>(),
        vec![(
            Caps::None,
            vec![round(8.0, 2.0), round(6.0, 32.0), round(8.0, 2.0)]
        )],
        "{:?}",
        clear.issues
    );
    let obstructions: [(&str, Vec<[f64; 3]>); 3] = [
        (
            "wide slanted face",
            vec![
                [20.0, -20.0, 16.0],
                [20.0, 20.0, 16.0],
                [3.0, 20.0, -16.0],
                [3.0, -20.0, -16.0],
            ],
        ),
        (
            "triangle with one corner inside",
            vec![[12.0, 0.0, 16.0], [12.0, 1.0, 16.0], [2.0, 0.2, -16.0]],
        ),
        (
            "single tilted facet",
            vec![
                [6.0, 0.0, -16.0],
                [5.8, 0.0, 16.0],
                [5.3585, 2.2197, 16.0],
                [5.5434, 2.2962, -16.0],
            ],
        ),
    ];
    for (name, points) in obstructions {
        for quarter in 0..4 {
            let mut face = format!("{} 16", points.len());
            for &[x, y, z] in &points {
                let (x, y) = match quarter {
                    0 => (x, y),
                    1 => (-y, x),
                    2 => (-x, -y),
                    _ => (y, -x),
                };
                face += &format!(" {x} {y} {z}");
            }
            face.push('\n');
            let extraction = extract(bore.clone() + &face);
            assert!(
                pin_holes(&extraction.connectors).is_empty(),
                "{name}, quarter {quarter}: {:?}",
                pin_holes(&extraction.connectors)
            );
        }
    }
    let cone =
        extract(ends_only() + "0 BFC INVERTNEXT\n1 16 0 0 -16 5 0 0 0 0 -5 0 32 0 4-4con1.dat\n");
    assert!(
        pin_holes(&cone.connectors).is_empty(),
        "{:?}",
        pin_holes(&cone.connectors)
    );
}

#[test]
fn imported_axle_holes_between_peg_holes_hold_an_axle_until_something_blocks_it() {
    for primitive in ["axlehole.dat", "axl5hol8.dat"] {
        let part = ends_only() + &format!("1 16 0 0 -16 1 0 0 0 0 -1 0 32 0 {primitive}\n");
        let extraction = extract(part.clone());
        let holes = pin_holes(&extraction.connectors);
        assert_eq!(holes.len(), 1, "{primitive}: {:?}", extraction.issues);
        assert_eq!(holes[0].3, Caps::None, "{primitive}: {holes:?}");
        assert_eq!(
            holes[0].4,
            vec![
                round(8.0, 2.0),
                Section {
                    shape: SectionShape::Axle,
                    radius: 6.0,
                    length: 32.0,
                },
                round(8.0, 2.0),
            ],
            "{primitive}"
        );
        let capped =
            extract(part.clone() + &format!("1 16 0 0 16 {SIX_ALONG_PLUS_Z} 4-4disc.dat\n"));
        let capped_holes = pin_holes(&capped.connectors);
        assert!(
            !capped_holes.is_empty() && capped_holes.iter().all(|hole| hole.3 == Caps::One),
            "{primitive}: {capped_holes:?} {:?}",
            capped.issues
        );
        let blocked = extract(part + "4 16 20 -20 16 20 20 16 0 20 -16 0 -20 -16\n");
        assert!(
            pin_holes(&blocked.connectors)
                .iter()
                .all(|hole| hole.3 == Caps::One),
            "{primitive}: {:?}",
            pin_holes(&blocked.connectors)
        );
        assert!(
            pin_holes(&blocked.connectors).iter().all(|hole| {
                hole.4
                    .iter()
                    .filter(|section| section.shape == SectionShape::Axle)
                    .map(|section| section.length)
                    .sum::<f64>()
                    < 32.0
            }),
            "{primitive}: {:?}",
            pin_holes(&blocked.connectors)
        );
    }
}

#[test]
fn imported_reliefs_are_published_only_at_sizes_in_the_section_vocabulary() {
    for (radius, published) in [(7.0, true), (6.125, false)] {
        let bore = raw_ring(16, 6.0, 0.0, 3, -16.0, -6.0)
            + &raw_ring(16, radius, 0.0, 3, -6.0, 6.0)
            + &raw_ring(16, 6.0, 0.0, 3, 6.0, 16.0);
        let extraction = extract(ends_only() + &bore);
        let holes = pin_holes(&extraction.connectors);
        if published {
            assert_eq!(holes.len(), 1, "{radius}: {:?}", extraction.issues);
            assert!(holes[0].4.contains(&round(radius, 12.0)), "{holes:?}");
        } else {
            assert!(holes.is_empty(), "{radius}: {holes:?}");
            assert!(
                extraction.issues.iter().any(|issue| matches!(
                    issue,
                    Issue::Uninferred {
                        reason: Uninferred::UnidentifiedSize { size, .. },
                        ..
                    } if *size == radius
                )),
                "{:?}",
                extraction.issues
            );
        }
    }
}

#[test]
fn the_connector_blocks_counterbored_holes_keep_their_own_bores() {
    let library = with_library_closure(fixture_library(), &["32305.dat"]);
    let extraction =
        extractor(&library, &restored_library("ldcad-shadow-bundle")).extract("parts/32305.dat");
    let long: Vec<_> = extraction
        .connectors
        .iter()
        .filter_map(|c| match &c.shape {
            Shape::Cylinder { sections, .. } => Some(sections),
            _ => None,
        })
        .filter(|sections| sections.iter().any(|s| s.length > 100.0))
        .collect();
    assert!(long.is_empty(), "{long:?}");
    let holes = pin_holes(&extraction.connectors);
    assert!(
        holes
            .iter()
            .any(|h| h.4.first().is_some_and(|s| s.radius == 8.0) && h.4.len() >= 2),
        "{holes:?}"
    );
}

const TAR_BLOCK: usize = 512;
const GZIP_MAGIC: [u8; 3] = [0x1f, 0x8b, 8];
const GZIP_HEADER_LEN: usize = 10;
const GZIP_HEADER_CRC: u8 = 2;
const GZIP_EXTRA: u8 = 4;
const GZIP_NAME: u8 = 8;
const GZIP_COMMENT: u8 = 16;
const INFLATE_CHUNK: usize = 1 << 20;

struct Gunzip {
    compressed: Vec<u8>,
    at: usize,
    state: Box<InflateState>,
    out: Vec<u8>,
    start: usize,
    end: usize,
    done: bool,
}

impl Gunzip {
    fn open(path: &Path) -> Gunzip {
        let compressed = fs::read(path).unwrap_or_else(|e| {
            panic!(
                "{} is a pinned input; run `pnpm --filter @brr/asset-pipeline restore-ldraw`: {e}",
                path.display()
            )
        });
        let at = gzip_body_start(&compressed);
        Gunzip {
            compressed,
            at,
            state: InflateState::new_boxed(DataFormat::Raw),
            out: vec![0; INFLATE_CHUNK],
            start: 0,
            end: 0,
            done: false,
        }
    }
}

fn gzip_body_start(bytes: &[u8]) -> usize {
    assert!(bytes.starts_with(&GZIP_MAGIC), "a gzip stream");
    let flags = bytes[3];
    let mut at = GZIP_HEADER_LEN;
    if flags & GZIP_EXTRA != 0 {
        at += 2 + usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    }
    for field in [GZIP_NAME, GZIP_COMMENT] {
        if flags & field != 0 {
            at += bytes[at..]
                .iter()
                .position(|byte| *byte == 0)
                .expect("a terminated field")
                + 1;
        }
    }
    if flags & GZIP_HEADER_CRC != 0 {
        at += 2;
    }
    at
}

impl Read for Gunzip {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        while self.start == self.end && !self.done {
            let result = inflate(
                &mut self.state,
                &self.compressed[self.at..],
                &mut self.out,
                MZFlush::None,
            );
            self.at += result.bytes_consumed;
            self.start = 0;
            self.end = result.bytes_written;
            match result.status {
                Ok(MZStatus::StreamEnd) => self.done = true,
                Ok(_) => {}
                Err(error) => return Err(std::io::Error::other(format!("{error:?}"))),
            }
            if result.bytes_consumed == 0 && result.bytes_written == 0 {
                self.done = true;
            }
        }
        let count = buffer.len().min(self.end - self.start);
        buffer[..count].copy_from_slice(&self.out[self.start..self.start + count]);
        self.start += count;
        Ok(count)
    }
}

fn tar_text(field: &[u8]) -> String {
    let end = field
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

fn tar_size(header: &[u8; TAR_BLOCK]) -> usize {
    let digits = tar_text(&header[124..136]);
    usize::from_str_radix(digits.trim(), 8).expect("an octal tar size")
}

fn tar_name(header: &[u8; TAR_BLOCK]) -> String {
    let name = tar_text(&header[0..100]);
    let prefix = tar_text(&header[345..500]);
    if prefix.is_empty() {
        name
    } else {
        format!("{prefix}/{name}")
    }
}

fn pax_path(records: &[u8]) -> Option<String> {
    String::from_utf8_lossy(records).lines().find_map(|record| {
        record
            .split_once(" path=")
            .map(|(_, path)| path.to_string())
    })
}

fn each_archive_file(archive: &Path, mut visit: impl FnMut(&str, Option<String>) -> bool) {
    let mut reader = Gunzip::open(archive);
    let mut header = [0u8; TAR_BLOCK];
    let mut long_name: Option<String> = None;
    while reader.read_exact(&mut header).is_ok() && header.iter().any(|byte| *byte != 0) {
        let size = tar_size(&header);
        let padded = size.div_ceil(TAR_BLOCK) * TAR_BLOCK;
        let kind = header[156];
        let name = long_name.take().unwrap_or_else(|| tar_name(&header));
        let regular = kind == b'0' || kind == 0;
        if kind == b'x' || (regular && visit(&name, None)) {
            let mut body = vec![0; padded];
            reader.read_exact(&mut body).expect("a whole tar member");
            body.truncate(size);
            if kind == b'x' {
                long_name = pax_path(&body);
            } else {
                visit(&name, Some(String::from_utf8_lossy(&body).into_owned()));
            }
        } else {
            let skipped = std::io::copy(&mut (&mut reader).take(padded as u64), &mut sink())
                .expect("a skippable tar member");
            assert_eq!(skipped, padded as u64, "{name} is whole");
        }
    }
}

fn references(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            (fields.first() == Some(&"1") && fields.len() >= 15)
                .then(|| fields[14..].join(" ").replace('\\', "/").to_lowercase())
        })
        .collect()
}

fn search_paths(name: &str) -> [String; 2] {
    [format!("parts/{name}"), format!("p/{name}")]
}

fn with_library_closure(mut library: MemoryLibrary, parts: &[&str]) -> MemoryLibrary {
    let lock: Value = serde_json::from_slice(
        &fs::read(repo("tools/asset-pipeline/ldraw.lock.json")).expect("readable lock"),
    )
    .expect("JSON");
    let pinned = &lock["catalog"]["ldraw-library"];
    let root = format!(
        "{}/",
        pinned["source"]["root"].as_str().expect("the library root")
    );
    let file = pinned["files"]
        .as_object()
        .and_then(|files| files.keys().next())
        .expect("the pinned library archive");
    let archive = repo(".cache/catalog/ldraw-library").join(file);
    let mut names: Vec<String> = parts.iter().map(|part| part.to_lowercase()).collect();
    loop {
        let unresolved: Vec<String> = names
            .iter()
            .filter(|name| {
                !search_paths(name)
                    .iter()
                    .any(|path| library.0.contains_key(path))
            })
            .cloned()
            .collect();
        if unresolved.is_empty() {
            return library;
        }
        let mut wanted: HashSet<String> = unresolved
            .iter()
            .flat_map(|name| search_paths(name))
            .collect();
        let mut fetched = 0;
        each_archive_file(&archive, |member, text| {
            let Some(path) = member
                .split_once('/')
                .and_then(|(_, inside)| inside.strip_prefix(root.as_str()))
                .map(str::to_lowercase)
            else {
                return false;
            };
            let Some(text) = text else {
                return wanted.contains(&path) && !library.0.contains_key(&path);
            };
            for name in references(&text) {
                if !search_paths(&name)
                    .iter()
                    .any(|path| library.0.contains_key(path))
                {
                    wanted.extend(search_paths(&name));
                    names.push(name);
                }
            }
            library.0.insert(path, text);
            fetched += 1;
            true
        });
        assert!(
            fetched > 0,
            "the pinned library has none of {unresolved:?}, which {parts:?} refer to"
        );
    }
}
