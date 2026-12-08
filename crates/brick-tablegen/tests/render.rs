use brick_tablegen::{render, Group, Kind, Table};

fn table(json: &str) -> Table {
    serde_json::from_str(json).expect("the test table is JSON")
}

#[test]
#[should_panic(expected = "gives cap the value 1 twice")]
fn a_code_group_refuses_a_repeated_value() {
    render(
        &table(r#"{ "cap": { "root": 1, "far": 1 } }"#),
        &[Group::new("cap", Kind::Code)],
        &[],
    );
}

#[test]
#[should_panic(expected = "has a units group that its crate does not type")]
fn a_table_refuses_a_group_its_crate_does_not_type() {
    render(
        &table(r#"{ "cap": { "root": 1 }, "units": { "sixteenthsPerLdu": 16 } }"#),
        &[Group::new("cap", Kind::Code)],
        &[],
    );
}

#[test]
#[should_panic(expected = "constant identify.limitLdu is \"0.0005\", not a f64")]
fn a_constant_refuses_a_value_of_another_type() {
    render(
        &table(r#"{ "identify": { "limitLdu": "0.0005" } }"#),
        &[Group::new("identify", Kind::Ldu)],
        &[],
    );
}

#[test]
#[should_panic(expected = "gives segment and faceSegment the value \"io\" twice")]
fn groups_checked_together_refuse_a_name_either_already_uses() {
    let groups = [
        Group::new("segment", Kind::Name),
        Group::new("faceSegment", Kind::Name),
    ];
    let tables = r#"{ "segment": { "io": "io" }, "faceSegment": { "caps": "io" } }"#;
    render(&table(tables), &groups, &[&["segment", "faceSegment"]]);
}
