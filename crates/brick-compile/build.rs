use brick_tablegen::{generate, Group, Kind};

const TABLE: &str = "../../packages/schema/src/compiler-wire/wire-constants.json";
const GENERATED: &str = "wire.rs";
const REQUEST_SEGMENTS: [&str; 2] = ["segment", "faceSegment"];

const GROUPS: [Group; 6] = [
    Group::new("protocol", Kind::Version),
    Group::new("frame", Kind::Count),
    Group::new("namespace", Kind::Name),
    Group::new("segment", Kind::Name),
    Group::new("faceSegment", Kind::Name),
    Group::new("blob", Kind::Name).distinct(),
];

fn main() {
    generate(TABLE, GENERATED, &GROUPS, &[&REQUEST_SEGMENTS]);
}
