use super::*;

fn any_pose() -> FacePose {
    FacePose {
        sixteenths: kani::any(),
        direction: kani::any(),
    }
}

#[kani::proof]
#[kani::unwind(4)]
fn faces_share_an_axis_exactly_when_they_oppose_on_one_line() {
    let (male, female) = (any_pose(), any_pose());
    let along = usize::from(male.direction / 2);
    let opposed = male.direction < 6 && female.direction == male.direction ^ 1;
    let in_line = |k: usize| k == along || male.sixteenths[k] == female.sixteenths[k];
    let coaxial = opposed && in_line(0) && in_line(1) && in_line(2);
    let offset = axial_offset(male, female);
    assert!(offset.is_some() == coaxial);
    assert!(offset == axial_offset(female, male));
}

#[kani::proof]
#[kani::unwind(5)]
fn engaged_ranges_hold_exactly_the_offsets_added_to_them() {
    let reach = 2 * i64::from(REACH_SIXTEENTHS) - 1;
    let ranges: [[i64; 2]; 3] = kani::any();
    let mut from = -reach;
    let mut engaged = EngagedOffsets::default();
    for [low, high] in ranges {
        kani::assume(from <= low && low <= high && high <= reach);
        engaged.add(low, high);
        from = high;
    }
    let offset: i32 = kani::any();
    let added = ranges
        .iter()
        .any(|&[low, high]| (low..=high).contains(&i64::from(offset)));
    assert!(engaged.contains(offset) == added);
}
