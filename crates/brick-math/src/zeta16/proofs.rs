use super::*;

const REACH: i64 = 1 << 40;
const SMALL_REACH: i8 = i8::MAX / 2;

fn any_position() -> Zeta16 {
    let position: Zeta16 = kani::any();
    for coefficient in position {
        kani::assume((-REACH..=REACH).contains(&coefficient));
    }
    position
}

fn any_small_position() -> [i8; COEFFICIENTS] {
    let position: [i8; COEFFICIENTS] = kani::any();
    for coefficient in position {
        kani::assume((-SMALL_REACH..=SMALL_REACH).contains(&coefficient));
    }
    position
}

fn assert_same<T: PartialEq>(a: &[T; COEFFICIENTS], b: &[T; COEFFICIENTS]) {
    let power: usize = kani::any();
    kani::assume(power < COEFFICIENTS);
    assert!(a[power] == b[power]);
}

fn assert_same_pose(a: &Pose16, b: &Pose16) {
    assert_same(&a.position, &b.position);
    assert!(a.heading == b.heading);
}

fn any_steps() -> i64 {
    let steps = kani::any();
    kani::assume((0..ORDER).contains(&steps));
    steps
}

fn any_pose() -> Pose16 {
    Pose16::new(any_position(), any_steps())
}

#[kani::proof]
fn only_the_heading_within_one_turn_matters() {
    let steps: i64 = kani::any();
    let heading = normalize_heading(steps);
    assert!((0..ORDER).contains(&heading));
    assert!((i128::from(steps) - i128::from(heading)) % i128::from(ORDER) == 0);
    assert!(normalize_heading(heading) == heading);
}

#[kani::proof]
#[kani::unwind(9)]
fn one_step_multiplies_by_the_sixteenth_root_whose_eighth_power_is_minus_one() {
    let value = any_position();
    let [c0, c1, c2, c3, c4, c5, c6, c7] = value;
    assert_same(&rotate(&value, 1), &[-c7, c0, c1, c2, c3, c4, c5, c6]);
}

#[kani::proof]
#[kani::unwind(9)]
fn turning_twice_is_turning_once_by_the_sum() {
    let value = any_small_position();
    let (a, b) = (any_steps(), any_steps());
    assert_same(&rotate(&rotate(&value, a), b), &rotate(&value, a + b));
}

#[kani::proof]
#[kani::unwind(9)]
fn turning_keeps_sums_and_the_whole_turn_changes_nothing() {
    let (a, b) = (any_small_position(), any_small_position());
    let steps = any_steps();
    assert_same(
        &rotate(&add(&a, &b), steps),
        &add(&rotate(&a, steps), &rotate(&b, steps)),
    );
    assert_same(&rotate(&a, ORDER), &a);
}

#[kani::proof]
#[kani::unwind(9)]
fn mirroring_undoes_itself_and_reverses_every_turn() {
    let value = any_position();
    let steps = any_steps();
    assert_same(&conjugate(&conjugate(&value)), &value);
    assert_same(
        &conjugate(&rotate(&value, steps)),
        &rotate(&conjugate(&value), -steps),
    );
}

#[kani::proof]
#[kani::unwind(9)]
fn every_pose_has_an_exact_inverse_on_both_sides() {
    let pose = any_pose();
    let inverse = inverse_pose16(&pose);
    assert_same_pose(&compose_pose16(&pose, &inverse), &Pose16::IDENTITY);
    assert_same_pose(&compose_pose16(&inverse, &pose), &Pose16::IDENTITY);
    assert_same_pose(&compose_pose16(&pose, &Pose16::IDENTITY), &pose);
    assert_same_pose(&compose_pose16(&Pose16::IDENTITY, &pose), &pose);
}

#[kani::proof]
#[kani::unwind(65)]
fn an_attached_end_meets_its_target_exactly() {
    let (local_end, target) = (any_pose(), any_pose());
    let placement = attach_pose16(&local_end, &target);
    let end = connector_pose(&placement, &local_end);
    assert!(poses_join16(&end, &target));
    assert!(poses_join16(&target, &end));
}

#[kani::proof]
#[kani::unwind(65)]
fn only_the_attached_placement_makes_the_join() {
    let (local_end, target, placement) = (any_pose(), any_pose(), any_pose());
    if poses_join16(&connector_pose(&placement, &local_end), &target) {
        assert_same_pose(&placement, &attach_pose16(&local_end, &target));
    }
}
