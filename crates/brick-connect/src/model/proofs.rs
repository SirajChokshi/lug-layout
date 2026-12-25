use super::direction_code;
use brick_math::identify::IDENTIFY_ACCEPTED_LDU;

const CODES: u8 = 6;

fn faces(axis: [f64; 3], code: u8) -> bool {
    let along = usize::from(code / 2);
    let ahead = if code % 2 == 0 { 1.0 } else { -1.0 };
    (0..3).all(|k| {
        let expected = if k == along { ahead } else { 0.0 };
        (axis[k] - expected).abs() <= IDENTIFY_ACCEPTED_LDU
    })
}

#[kani::proof]
#[kani::unwind(4)]
fn a_direction_reads_as_the_one_axis_it_is_within_the_limit_of() {
    let axis: [f64; 3] = kani::any();
    kani::assume(axis.iter().all(|part| part.is_finite()));
    let code: u8 = kani::any();
    kani::assume(code < CODES);
    assert!((direction_code(axis) == Some(code)) == faces(axis, code));
}
