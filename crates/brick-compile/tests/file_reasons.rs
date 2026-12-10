use std::fs;
use std::path::Path;

use brick_compile::file_reasons::model_reason;
use brick_ldraw::model::bake_model;
use brick_outcome::Outcome;
use brick_studio::StudioError;
use serde_json::Value;

fn refusal(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/outcome-vectors.json");
    let file: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("the shared vectors exist"))
            .expect("the shared vectors are JSON");
    file["valid"]
        .as_array()
        .expect("a list of vectors")
        .iter()
        .find(|vector| vector["name"] == name)
        .unwrap_or_else(|| panic!("no valid vector is named {name:?}"))["outcome"]
        .clone()
}

#[test]
fn the_model_and_studio_readers_refuse_with_the_reasons_the_shared_vectors_hold() {
    let looped = "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n0 FILE a.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr\n0 FILE b.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr\n";
    let loop_reason = bake_model(looped)
        .err()
        .and_then(|error| model_reason(&error))
        .expect("a loop is refused");
    let written = [
        serde_json::to_value(Outcome::refused(loop_reason)).expect("an outcome serializes"),
        serde_json::to_value(Outcome::refused(StudioError::Encrypted.reason()))
            .expect("an outcome serializes"),
    ];
    assert_eq!(
        written,
        [
            refusal("a model file refused because its submodels include each other"),
            refusal("a Studio file refused with what to do about it"),
        ]
    );
}
