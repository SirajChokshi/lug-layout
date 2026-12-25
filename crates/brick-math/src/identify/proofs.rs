use super::{sixteenths, IDENTIFY_ACCEPTED_LDU};
use crate::units::SIXTEENTHS_PER_LDU;

#[kani::proof]
fn an_identified_sixteenth_is_within_the_limit_of_the_value() {
    let value: f64 = kani::any();
    kani::assume(value.is_finite());
    if let Some(steps) = sixteenths(value) {
        let nearest = steps as f64 / f64::from(SIXTEENTHS_PER_LDU);
        assert!((value - nearest).abs() <= IDENTIFY_ACCEPTED_LDU);
    }
}

#[kani::proof]
fn every_sixteenth_identifies_as_itself() {
    let steps: i32 = kani::any();
    let value = f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    assert!(sixteenths(value) == Some(i64::from(steps)));
}
