use super::*;
use crate::pose::proofs::any_along_in_reach;

#[kani::proof]
fn a_partner_phase_is_the_one_phase_that_centres_a_stud() {
    let phase: i32 = kani::any();
    let other: i32 = kani::any();
    kani::assume((0..STUD_SIXTEENTHS).contains(&phase));
    kani::assume((0..STUD_SIXTEENTHS).contains(&other));
    let centred = stud_phase(phase + other) == STUD_CENTRE_SIXTEENTHS;
    assert!((partner_phase(phase) == other) == centred);
}

#[kani::proof]
fn a_connector_lies_its_partner_phase_short_of_the_centre_of_its_cell() {
    let local = any_along_in_reach();
    let centre = i64::from(centred_cell(local)) * i64::from(STUD_SIXTEENTHS)
        + i64::from(STUD_CENTRE_SIXTEENTHS);
    assert!(i64::from(local) + i64::from(partner_phase(stud_phase(local))) == centre);
}
