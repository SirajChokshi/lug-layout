use brick_tablegen::{generate, group, Group, Kind};

const TABLE: &str = "constants.json";
const GENERATED: &str = "constants.rs";
const AXIS_GROUP: &str = "axis";
const AXIS_DIMENSIONS: [char; 3] = ['X', 'Y', 'Z'];

const GROUPS: [Group; 8] = [
    Group::new("gender", Kind::Code),
    Group::new("source", Kind::Code),
    Group::new("status", Kind::Code),
    Group::new(AXIS_GROUP, Kind::Code),
    Group::new("free", Kind::Sentinel),
    Group::new("section", Kind::Code),
    Group::new("sectionSize", Kind::Ldu),
    Group::new("cap", Kind::Code),
];

fn axis_code(key: &str) -> Option<u64> {
    let (sign, dimension) = key.split_at_checked(3)?;
    let negative = match sign {
        "pos" => 0,
        "neg" => 1,
        _ => return None,
    };
    let mut letters = dimension.chars();
    let letter = letters.next().filter(|_| letters.next().is_none())?;
    let dimension = AXIS_DIMENSIONS.iter().position(|&d| d == letter)?;
    Some(2 * dimension as u64 + negative)
}

fn main() {
    let table = generate(TABLE, GENERATED, &GROUPS, &[]);
    let axis = group(&table, AXIS_GROUP);
    assert_eq!(
        axis.len(),
        2 * AXIS_DIMENSIONS.len(),
        "the axis codes name each direction of x, y and z once"
    );
    for (key, value) in axis {
        assert_eq!(
            axis_code(key),
            value.as_u64(),
            "axis code {key} must be 2 × its dimension, plus 1 when negative"
        );
    }
}
