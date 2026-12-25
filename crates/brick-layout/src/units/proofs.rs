use super::*;

#[kani::proof]
fn every_coordinate_is_one_stud_cell_and_one_phase_inside_it() {
    let along: i32 = kani::any();
    let (cell, phase) = (stud_cell(along), stud_phase(along));
    assert!((0..STUD_SIXTEENTHS).contains(&phase));
    assert!(i64::from(cell) * i64::from(STUD_SIXTEENTHS) + i64::from(phase) == i64::from(along));
}

#[kani::proof]
fn converting_to_sixteenths_is_exact_or_refused() {
    let units: i32 = kani::any();
    for per_unit in [SIXTEENTHS_PER_LDU, PLATE_SIXTEENTHS] {
        let exact = i64::from(units) * i64::from(per_unit);
        let within = exact.abs() <= i64::from(REACH_SIXTEENTHS);
        assert!(sixteenths_within_reach(units, per_unit).map(i64::from) == within.then_some(exact));
    }
}
