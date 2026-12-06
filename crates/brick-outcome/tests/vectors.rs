use std::fs;
use std::path::Path;

use brick_outcome::Outcome;
use serde_json::Value;

fn vectors(set: &str) -> Vec<(String, Value)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/outcome-vectors.json");
    let file: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("the shared vectors exist"))
            .expect("the shared vectors are JSON");
    file[set]
        .as_array()
        .expect("a list of vectors")
        .iter()
        .map(|vector| {
            (
                vector["name"].as_str().expect("a name").to_string(),
                vector["outcome"].clone(),
            )
        })
        .collect()
}

#[test]
fn every_valid_vector_reads_and_writes_back_unchanged() {
    let valid = vectors("valid");
    assert!(!valid.is_empty());
    for (name, json) in valid {
        let outcome: Outcome =
            serde_json::from_value(json.clone()).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(
            serde_json::to_value(&outcome).expect("an outcome serializes"),
            json,
            "{name}"
        );
    }
}

#[test]
fn every_invalid_vector_is_refused() {
    let invalid = vectors("invalid");
    assert!(!invalid.is_empty());
    for (name, json) in invalid {
        assert!(
            serde_json::from_value::<Outcome>(json).is_err(),
            "{name} was accepted"
        );
    }
}
