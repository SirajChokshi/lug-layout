use std::fs;
use std::path::Path;

use brick_compile::connect::{
    engagement, Engagement, FacePose, FaceSection, Gender, Mate, PosedFace, SnapShape, AXLE,
    CAP_ROOT, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS, ROUND,
};
use serde_json::Value;

fn vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/snap-mating-vectors.json");
    serde_json::from_str(&fs::read_to_string(path).expect("the shared vectors exist"))
        .expect("the shared vectors are JSON")
}

fn number(value: &Value) -> f64 {
    value.as_f64().expect("a number")
}

fn shape(value: &Value) -> SnapShape {
    let sections: Vec<FaceSection> = value["sections"]
        .as_array()
        .expect("sections")
        .iter()
        .map(|section| FaceSection {
            code: u8::try_from(section[0].as_u64().expect("a section code")).expect("a byte"),
            size: number(&section[1]),
            length: number(&section[2]),
        })
        .collect();
    SnapShape::new(
        u8::try_from(value["caps"].as_u64().expect("caps")).expect("a byte"),
        value["slide"].as_bool().expect("slide"),
        value["group"].as_str(),
        &sections,
    )
    .expect("the vector's shape reads")
}

fn ranges(value: &Value) -> Vec<[i32; 2]> {
    value
        .as_array()
        .expect("engaged ranges")
        .iter()
        .map(|range| {
            [0, 1].map(|end| {
                i32::try_from(range[end].as_i64().expect("an offset")).expect("in range")
            })
        })
        .collect()
}

#[test]
fn the_bake_engages_every_shared_pair_over_exactly_the_offsets_e6_engages_it() {
    let vectors = vectors();
    let pairs = vectors["pairs"].as_array().expect("pairs");
    for pair in pairs {
        let (male, female) = (shape(&pair["male"]), shape(&pair["female"]));
        assert_eq!(
            Mate::new(&male, &female).offsets().ranges(),
            ranges(&pair["engaged"]).as_slice(),
            "{}",
            pair["name"]
        );
    }
}

fn sectioned(caps: u8, slide: bool, sections: &[(u8, f64, f64)]) -> SnapShape {
    let sections: Vec<FaceSection> = sections
        .iter()
        .map(|&(code, size, length)| FaceSection { code, size, length })
        .collect();
    SnapShape::new(caps, slide, None, &sections).expect("the shape reads")
}

const PER_LDU: i64 = 16;

#[test]
fn a_flare_squeezes_only_once_it_has_passed_a_section_too_narrow_for_it_relaxed() {
    let bore = sectioned(
        0,
        true,
        &[(ROUND, 8.0, 2.0), (ROUND, 6.0, 16.0), (ROUND, 8.0, 2.0)],
    );
    let friction = sectioned(
        0,
        true,
        &[
            (FLARE_JOINS_NEXT, 6.25, 2.0),
            (ROUND, 6.0, 16.0),
            (ROUND, 8.0, 4.0),
            (ROUND, 6.0, 16.0),
            (FLARE_JOINS_PREVIOUS, 6.25, 2.0),
        ],
    );
    let frictionless = sectioned(
        CAP_ROOT,
        false,
        &[(ROUND, 8.0, 2.0), (ROUND, 6.0, 16.0), (FLARE_JOINS_PREVIOUS, 6.0, 2.0)],
    );
    let axle = sectioned(0, true, &[(AXLE, 6.0, 40.0)]);
    let axle_hole = sectioned(0, true, &[(AXLE, 6.0, 20.0)]);
    let pin = Mate::new(&friction, &bore);
    assert!(!pin.squeezes_at(0));
    assert!(!pin.squeezes_at(18 * PER_LDU));
    assert!(pin.squeezes_at(18 * PER_LDU + 1));
    assert!(pin.squeezes_at(20 * PER_LDU));
    assert!(!Mate::new(&frictionless, &bore).squeezes_at(0));
    assert!(!Mate::new(&axle, &axle_hole).squeezes_at(10 * PER_LDU));
}

#[test]
fn a_clip_squeezes_a_flare_it_closes_over_but_never_a_plain_bar() {
    let clip = sectioned(0, false, &[(ROUND, 6.0, 2.0)]);
    let bar = sectioned(0, true, &[(ROUND, 4.0, 16.0)]);
    let bar_clip = sectioned(0, false, &[(ROUND, 4.0, 8.0)]);
    let flared = sectioned(
        CAP_ROOT,
        false,
        &[(ROUND, 6.0, 4.0), (FLARE_JOINS_PREVIOUS, 6.25, 2.0)],
    );
    let held = Mate::new(&flared, &clip);
    assert!(!held.squeezes_at(0));
    assert!(held.squeezes_at(4 * PER_LDU));
    assert!((0..=8 * PER_LDU).all(|offset| !Mate::new(&bar, &bar_clip).squeezes_at(offset)));
}

type Vector = [i32; 3];
type Rotation = [[i32; 3]; 3];

fn unit(direction: u8) -> Vector {
    let mut unit = [0; 3];
    unit[usize::from(direction >> 1)] = if direction & 1 == 0 { 1 } else { -1 };
    unit
}

fn direction_of(unit: Vector) -> u8 {
    let dimension = unit.iter().position(|&c| c != 0).expect("a unit vector");
    2 * dimension as u8 + u8::from(unit[dimension] < 0)
}

fn rotate(rotation: &Rotation, v: Vector) -> Vector {
    rotation.map(|row| row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
}

fn determinant(m: &Rotation) -> i32 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
        - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

fn proper_rotations() -> Vec<Rotation> {
    let permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    let mut rotations = Vec::new();
    for permutation in permutations {
        for signs in 0..8 {
            let mut m = [[0; 3]; 3];
            for (row, &column) in permutation.iter().enumerate() {
                m[row][column] = if signs >> row & 1 == 0 { 1 } else { -1 };
            }
            if determinant(&m) == 1 {
                rotations.push(m);
            }
        }
    }
    rotations
}

fn moved(pose: FacePose, rotation: &Rotation, by: Vector) -> FacePose {
    let turned = rotate(rotation, pose.sixteenths);
    FacePose {
        sixteenths: [0, 1, 2].map(|k| turned[k] + by[k]),
        direction: direction_of(rotate(rotation, unit(pose.direction))),
    }
}

fn sampled_offsets(engaged: &[[i32; 2]]) -> Vec<i32> {
    let mut offsets = vec![0, 1, 16];
    for &[from, to] in engaged {
        offsets.extend([from - 1, from, from + (to - from) / 2, to, to + 1]);
    }
    offsets
}

const ORIGINS: [Vector; 3] = [[0, 0, 0], [37, -5, 1290], [-160, 128, 3]];
const TRANSLATIONS: [Vector; 2] = [[320, -128, 640], [-7, 13, 1]];

fn posed_pairs(pair: &Value) -> Vec<(FacePose, FacePose, i32)> {
    let mut posed = Vec::new();
    for offset in sampled_offsets(&ranges(&pair["engaged"])) {
        for origin in ORIGINS {
            for direction in 0..6 {
                let u = unit(direction);
                posed.push((
                    FacePose {
                        sixteenths: origin,
                        direction,
                    },
                    FacePose {
                        sixteenths: [0, 1, 2].map(|k| origin[k] + offset * u[k]),
                        direction: direction ^ 1,
                    },
                    offset,
                ));
            }
        }
    }
    posed
}

#[test]
fn posed_engagement_is_the_shapes_own_engagement_at_the_offset_along_the_shared_axis() {
    for pair in vectors()["pairs"].as_array().expect("pairs") {
        let (male, female) = (shape(&pair["male"]), shape(&pair["female"]));
        let mate = Mate::new(&male, &female);
        for (male_pose, female_pose, offset) in posed_pairs(pair) {
            let expected = mate.offsets().contains(offset).then(|| Engagement {
                offset_sixteenths: i64::from(offset),
                squeezed: mate.squeezes_at(i64::from(offset)),
            });
            let found = engagement(
                PosedFace {
                    gender: Gender::Male,
                    pose: male_pose,
                    shape: &male,
                },
                PosedFace {
                    gender: Gender::Female,
                    pose: female_pose,
                    shape: &female,
                },
            );
            assert_eq!(found, expected, "{} at {offset}", pair["name"]);
        }
    }
}

#[test]
fn posed_engagement_and_its_squeeze_do_not_depend_on_which_face_is_asked_first() {
    for pair in vectors()["pairs"].as_array().expect("pairs") {
        let (male, female) = (shape(&pair["male"]), shape(&pair["female"]));
        for (male_pose, female_pose, _) in posed_pairs(pair) {
            let a = PosedFace {
                gender: Gender::Male,
                pose: male_pose,
                shape: &male,
            };
            let b = PosedFace {
                gender: Gender::Female,
                pose: female_pose,
                shape: &female,
            };
            assert_eq!(engagement(a, b), engagement(b, a), "{}", pair["name"]);
        }
    }
}

#[test]
fn posed_engagement_and_its_squeeze_survive_every_lattice_rotation_and_any_shared_move() {
    let rotations = proper_rotations();
    assert_eq!(rotations.len(), 24);
    for pair in vectors()["pairs"].as_array().expect("pairs") {
        let (male, female) = (shape(&pair["male"]), shape(&pair["female"]));
        for (male_pose, female_pose, _) in posed_pairs(pair) {
            let posed = |male_pose, female_pose| {
                engagement(
                    PosedFace {
                        gender: Gender::Male,
                        pose: male_pose,
                        shape: &male,
                    },
                    PosedFace {
                        gender: Gender::Female,
                        pose: female_pose,
                        shape: &female,
                    },
                )
            };
            let before = posed(male_pose, female_pose);
            for rotation in &rotations {
                for by in TRANSLATIONS {
                    assert_eq!(
                        posed(
                            moved(male_pose, rotation, by),
                            moved(female_pose, rotation, by)
                        ),
                        before,
                        "{}",
                        pair["name"]
                    );
                }
            }
        }
    }
}

#[test]
fn faces_off_the_shared_axis_or_not_facing_each_other_never_engage() {
    let pin = sectioned(0, true, &[(ROUND, 6.0, 20.0)]);
    let hole = sectioned(0, true, &[(ROUND, 6.0, 20.0)]);
    let male = |sixteenths, direction| PosedFace {
        gender: Gender::Male,
        pose: FacePose {
            sixteenths,
            direction,
        },
        shape: &pin,
    };
    let female = |sixteenths, direction| PosedFace {
        gender: Gender::Female,
        pose: FacePose {
            sixteenths,
            direction,
        },
        shape: &hole,
    };
    assert!(engagement(male([0, 0, 0], 0), female([0, 0, 0], 1)).is_some());
    assert!(engagement(male([0, 0, 0], 0), female([0, 1, 0], 1)).is_none());
    assert!(engagement(male([0, 0, 0], 0), female([0, 0, 0], 0)).is_none());
    assert!(engagement(male([0, 0, 0], 0), female([0, 0, 0], 3)).is_none());
    assert!(engagement(male([0, 0, 0], 0), male([0, 0, 0], 1)).is_none());
}
