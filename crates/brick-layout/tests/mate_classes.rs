use std::fs;
use std::path::Path;

use brick_connect::{FaceSection, SnapShape};
use brick_layout::stud_lattice::{MateClassTable, MateClasses, UnknownShape};
use brick_layout::Gender;
use serde_json::Value;

const BATCHES: usize = 3;

fn vectors() -> Vec<Value> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/snap-mating-vectors.json");
    let text = fs::read_to_string(path).expect("the shared vectors exist");
    let vectors: Value = serde_json::from_str(&text).expect("the shared vectors are JSON");
    vectors["pairs"].as_array().expect("pairs").clone()
}

fn shape(value: &Value) -> SnapShape {
    let sections: Vec<FaceSection> = value["sections"]
        .as_array()
        .expect("sections")
        .iter()
        .map(|section| FaceSection {
            code: u8::try_from(section[0].as_u64().expect("a section code")).expect("a byte"),
            size: section[1].as_f64().expect("a size"),
            length: section[2].as_f64().expect("a length"),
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

fn add(shapes: &mut Vec<SnapShape>, shape: SnapShape) -> u32 {
    shapes.push(shape);
    shapes.len() as u32 - 1
}

fn engaged(value: &Value) -> Vec<[i32; 2]> {
    value
        .as_array()
        .expect("engaged ranges")
        .iter()
        .map(|range| [0, 1].map(|end| range[end].as_i64().expect("an offset") as i32))
        .collect()
}

fn ranges(table: &MateClassTable, own: u32, partner: u32) -> Vec<[i32; 2]> {
    table
        .pairs_of(own)
        .find(|&pair| table.partner(pair) == partner)
        .map(|pair| {
            table
                .ranges_of(pair)
                .map(|r| [table.range_low(r), table.range_high(r)])
                .collect()
        })
        .unwrap_or_default()
}

struct Loaded {
    classes: MateClasses,
    table: MateClassTable,
    pairs: Vec<(u32, u32, Vec<[i32; 2]>, String)>,
}

fn load(pairs: &[Value], batches: usize) -> Loaded {
    let mut shapes = Vec::new();
    let mut classes = MateClasses::default();
    let mut table = MateClassTable::default();
    let mut loaded = Vec::new();
    let per_batch = pairs.len().div_ceil(batches);
    for batch in pairs.chunks(per_batch) {
        for pair in batch {
            let male = add(&mut shapes, shape(&pair["male"]));
            let female = add(&mut shapes, shape(&pair["female"]));
            loaded.push((
                classes
                    .class_of(&shapes, male, Gender::Male)
                    .expect("a staged shape"),
                classes
                    .class_of(&shapes, female, Gender::Female)
                    .expect("a staged shape"),
                engaged(&pair["engaged"]),
                pair["name"].as_str().unwrap_or_default().to_string(),
            ));
            classes
                .class_of(&shapes, male, Gender::Female)
                .expect("a staged shape");
            classes
                .class_of(&shapes, female, Gender::Male)
                .expect("a staged shape");
        }
        if let Some(grown) = classes.refresh(&shapes) {
            table = grown;
        }
    }
    Loaded {
        classes,
        table,
        pairs: loaded,
    }
}

#[test]
fn engages_every_shared_pair_over_exactly_its_offsets_from_either_side_and_never_one_gender_with_itself(
) {
    let pairs = vectors();
    let Loaded {
        classes,
        table,
        pairs: loaded,
    } = load(&pairs, BATCHES);
    for (male, female, expected, name) in &loaded {
        assert_eq!(&ranges(&table, *male, *female), expected, "{name}");
        assert_eq!(&ranges(&table, *female, *male), expected, "{name}");
    }
    for own in 0..table.classes() {
        let (_, gender) = classes.member(own).expect("a numbered class");
        for pair in table.pairs_of(own) {
            let (_, partner_gender) = classes.member(table.partner(pair)).expect("a class");
            assert_ne!(
                gender, partner_gender,
                "class {own} pairs with its own gender"
            );
        }
    }
}

#[test]
fn builds_the_same_table_whether_its_classes_arrive_at_once_or_in_batches() {
    let pairs = vectors();
    let at_once = load(&pairs, 1);
    let in_batches = load(&pairs, BATCHES);
    assert_eq!(in_batches.table, at_once.table);
    assert_eq!(in_batches.classes.reach(), at_once.classes.reach());
}

#[test]
fn reaches_as_far_as_the_farthest_offset_its_pair_engages_at() {
    for pair in vectors() {
        let farthest = engaged(&pair["engaged"])
            .into_iter()
            .flat_map(|[low, high]| [low.abs(), high.abs()])
            .max()
            .unwrap_or(0);
        let shapes = [shape(&pair["male"]), shape(&pair["female"])];
        let mut classes = MateClasses::default();
        classes
            .class_of(&shapes, 0, Gender::Male)
            .expect("a staged shape");
        classes
            .class_of(&shapes, 1, Gender::Female)
            .expect("a staged shape");
        classes.refresh(&shapes);
        assert_eq!(classes.reach(), farthest, "{}", pair["name"]);
    }
}

#[test]
fn numbers_classes_in_the_order_they_are_first_asked_for_and_refuses_a_shape_it_was_not_given() {
    let pairs = vectors();
    let shapes = [shape(&pairs[0]["male"]), shape(&pairs[0]["female"])];
    let (stud, receptor) = (0, 1);
    let mut classes = MateClasses::default();
    assert_eq!(classes.class_of(&shapes, receptor, Gender::Female), Ok(0));
    assert_eq!(classes.class_of(&shapes, stud, Gender::Male), Ok(1));
    assert_eq!(classes.class_of(&shapes, receptor, Gender::Female), Ok(0));
    assert_eq!(classes.member(1), Some((stud, Gender::Male)));
    assert_eq!(classes.member(2), None);
    assert_eq!(
        classes.class_of(&shapes, 2, Gender::Male),
        Err(UnknownShape {
            shape: 2,
            shapes: 2
        })
    );
    assert!(classes.refresh(&shapes).is_some());
    assert_eq!(classes.refresh(&shapes), None);
}
