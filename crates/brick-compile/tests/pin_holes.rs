mod common;

use std::collections::{BTreeSet, HashMap};
use std::fs;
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
    assert_eq!(
        seated_pairs_with(library, model),
        [(near_pin, shell), (far_pin, shell)].into()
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
            (Caps::One, vec![round(8.0, 2.0), round(6.0, 5.0)]),
            (Caps::One, vec![round(8.0, 2.0), round(6.0, 2.0)]),
        ],
        "each hole's bore runs past its shoulder to a far floor"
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
    let library = restored_library("ldraw-library");
    let holes = primitives(&library).unresolved_pairs("parts/41894.dat");
    let measured = inferred(&library).hole_inner_ends("parts/41894.dat", holes);
    let holes = pin_holes(&measured.connectors);
    assert_eq!(holes.len(), 2, "{holes:?}");
    assert!(holes.iter().all(|hole| hole.0[0] == 0.0), "{holes:?}");
}

#[test]
fn a_raw_bore_cut_by_a_notch_keeps_its_pin_holes_without_its_shadow_file() {
    let library = restored_library("ldraw-library");
    let pairs = primitives(&library).unresolved_pairs("parts/2607.dat");
    let measured = inferred(&library).hole_inner_ends("parts/2607.dat", pairs);
    let holes = pin_holes(&measured.connectors);
    assert_eq!(holes.len(), 2, "{holes:?}");
    assert!(
        holes.iter().all(|hole| hole
            .4
            .iter()
            .all(|section| section.shape == SectionShape::Round)),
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
fn the_connector_blocks_counterbored_holes_keep_their_own_bores() {
    let library = restored_library("ldraw-library");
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
