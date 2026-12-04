use std::fs;
use std::path::Path;

use brick_layout::exact_pose::COEFFICIENTS;
use brick_layout::{LatticePose, Pose, QuarterTurn};
use serde_json::Value;

fn vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/exact-pose-vectors.json");
    serde_json::from_str(&fs::read_to_string(path).expect("the shared vectors exist"))
        .expect("the shared vectors are JSON")
}

fn cases<'v>(vectors: &'v Value, name: &str) -> &'v Vec<Value> {
    vectors[name].as_array().expect("a case list")
}

fn integer(value: &Value) -> i64 {
    value.as_i64().expect("an integer")
}

fn pose(vector: &Value) -> Pose {
    let mut position = [0; COEFFICIENTS];
    let written = vector["position"].as_array().expect("eight coefficients");
    assert_eq!(written.len(), COEFFICIENTS);
    for (coefficient, text) in position.iter_mut().zip(written) {
        *coefficient = text
            .as_str()
            .and_then(|text| text.parse().ok())
            .expect("a decimal coefficient");
    }
    Pose::new(
        position,
        integer(&vector["heading"]),
        integer(&vector["height"]),
    )
}

fn lattice(vector: &Value) -> LatticePose {
    let narrow = |field: &str| i32::try_from(integer(&vector[field])).expect("an i32");
    let turn = u8::try_from(integer(&vector["rot"]))
        .ok()
        .and_then(QuarterTurn::from_index)
        .expect("a quarter turn");
    LatticePose::new(narrow("x"), narrow("z"), narrow("yPlates"), turn)
}

#[test]
fn exact_poses_hold_and_compose_lattice_poses_as_the_shared_vectors_say() {
    let vectors = vectors();
    for case in cases(&vectors, "lattice") {
        let expected = pose(&case["pose"]);
        assert_eq!(Pose::from(lattice(&case["lattice"])), expected, "{case}");
        assert_eq!(
            expected.lattice(),
            Some(lattice(&case["lattice"])),
            "{case}"
        );
    }
    for case in cases(&vectors, "offLattice") {
        assert_eq!(pose(case).lattice(), None, "{case}");
    }
    for case in cases(&vectors, "compose") {
        assert_eq!(
            pose(&case["frame"]).then(pose(&case["local"])),
            pose(&case["pose"]),
            "{case}"
        );
    }
}
