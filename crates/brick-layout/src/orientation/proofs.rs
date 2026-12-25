use super::*;

const REACH: i32 = 1 << 28;

fn any_orientation() -> Orientation {
    let index: u8 = kani::any();
    kani::assume(index < 24);
    Orientation::ALL[usize::from(index)]
}

fn any_vector() -> (i32, i32, i32) {
    let vector: (i32, i32, i32) = kani::any();
    for along in [vector.0, vector.1, vector.2] {
        kani::assume((-REACH..=REACH).contains(&along));
    }
    vector
}

#[kani::proof]
#[kani::unwind(7)]
fn turning_by_two_orientations_is_turning_by_one_then_the_other() {
    let (first, second) = (any_orientation(), any_orientation());
    let vector = any_vector();
    assert!(first.then(second).apply(vector) == second.apply(first.apply(vector)));
}

#[kani::proof]
#[kani::unwind(7)]
fn an_orientation_and_its_inverse_restore_every_vector() {
    let orientation = any_orientation();
    let vector = any_vector();
    assert!(orientation.inverse().apply(orientation.apply(vector)) == vector);
}
