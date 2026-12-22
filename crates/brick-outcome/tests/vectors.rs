use std::fs;
use std::path::Path;

use brick_outcome::{
    Code, Outcome, Place, Reason, Remedy, Status, Subject, CLEAR, COLLIDES, SIXTEENTHS_OF_A_TURN,
    TURN,
};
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

fn vector(name: &str) -> Value {
    vectors("valid")
        .into_iter()
        .find(|(listed, _)| listed == name)
        .unwrap_or_else(|| panic!("no valid vector is named {name:?}"))
        .1
}

#[test]
fn reasons_built_from_the_core_codes_write_the_shared_vectors() {
    let garage = Subject::placement(9).named("10264-1 Corner Garage");
    let collides = Reason::new(COLLIDES)
        .about(garage)
        .located(Place {
            x: 5280,
            y: 0,
            z: -2080,
        })
        .remedied(Remedy::new(TURN).turned(4).expect("a quarter turn"));
    let train = Subject::new(Code::parse("lug:train").expect("a code"), "1")
        .expect("an id")
        .named("10205-1 Locomotive (2002)");
    let cut = Reason::new(Code::parse("brick-rolling:cuts-train").expect("a code"))
        .about(train.clone())
        .remedied(Remedy::new(CLEAR).about(train))
        .remedied(Remedy::new(TURN).turned(12).expect("three quarter turns"));
    let road = Reason::new(Code::parse("brick-roads:overlap").expect("a code")).counted(12);
    let copy = Subject::placement(7)
        .named("custom-cottage.ldr")
        .standing_at(Place {
            x: 0,
            y: 0,
            z: 5120,
        });
    let hits_copy = Reason::new(COLLIDES).about(copy).located(Place {
        x: 2720,
        y: 384,
        z: 2720,
    });

    assert_eq!(
        serde_json::to_value(Outcome::refused(hits_copy)).expect("an outcome serializes"),
        vector("a refusal naming a copy of a model by where it stands")
    );
    assert_eq!(
        serde_json::to_value(Outcome::refused(collides)).expect("an outcome serializes"),
        vector("a refusal with what blocks it, where, and a turn that fits")
    );
    let counted = Outcome::new(Status::Refused, vec![], vec![road, cut]).expect("a refusal");
    assert_eq!(
        serde_json::to_value(counted).expect("an outcome serializes"),
        vector("a refusal counting what it meets, and a remedy naming what to clear first")
    );
}

#[test]
fn a_remedy_turns_by_part_of_a_turn_only() {
    assert_eq!(
        (0..=SIXTEENTHS_OF_A_TURN)
            .filter(|&turn| Remedy::new(TURN).turned(turn).is_ok())
            .collect::<Vec<_>>(),
        (1..SIXTEENTHS_OF_A_TURN).collect::<Vec<_>>()
    );
}
