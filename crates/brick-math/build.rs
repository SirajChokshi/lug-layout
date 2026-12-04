use brick_tablegen::{generate, Group, Kind};

const TABLE: &str = "constants.json";
const GENERATED: &str = "constants.rs";

const GROUPS: [Group; 2] = [
    Group::new("units", Kind::Sixteenths),
    Group::new("identify", Kind::Ldu),
];

fn main() {
    generate(TABLE, GENERATED, &GROUPS, &[]);
}
