use brick_connect::{FaceSection, SnapShape, AXLE, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::stud_lattice::{MateClassTable, MateClasses};
use brick_layout::Gender;

pub fn classes() -> MateClassTable {
    let shape = |caps, slide, code, length| {
        let section = FaceSection {
            code,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    let shapes = [
        (shape(CAP_ROOT, false, ROUND, 20.0), Gender::Male),
        (shape(0, true, ROUND, 40.0), Gender::Male),
        (shape(CAP_FAR, false, ROUND, 8.0), Gender::Female),
        (shape(0, false, ROUND, 10.0), Gender::Female),
        (shape(0, true, ROUND, 20.0), Gender::Female),
        (shape(0, false, AXLE, 20.0), Gender::Male),
    ];
    let genders = shapes.each_ref().map(|(_, gender)| *gender);
    let shapes = shapes.map(|(shape, _)| shape);
    let mut classes = MateClasses::default();
    for (shape, gender) in genders.into_iter().enumerate() {
        classes.class_of(&shapes, shape as u32, gender).unwrap();
    }
    classes.refresh(&shapes).unwrap()
}

pub fn engages(classes: &MateClassTable, held: u32, placed: u32, offset: i32) -> bool {
    classes
        .pairs_of(held)
        .filter(|&pair| classes.partner(pair) == placed)
        .flat_map(|pair| classes.ranges_of(pair))
        .any(|r| (classes.range_low(r)..=classes.range_high(r)).contains(&offset))
}
