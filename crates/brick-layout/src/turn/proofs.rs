use super::*;

pub(crate) fn any_turn() -> QuarterTurn {
    let index: u8 = kani::any();
    kani::assume(index < 4);
    QuarterTurn::ALL[usize::from(index)]
}

fn any_point() -> (i32, i32) {
    let (x, z): (i32, i32) = kani::any();
    kani::assume(x != i32::MIN && z != i32::MIN);
    (x, z)
}

#[kani::proof]
fn turning_twice_is_turning_once_by_both() {
    let (a, b) = (any_turn(), any_turn());
    let (x, z) = any_point();
    let (ax, az) = a.rotate(x, z);
    assert!(a.then(b).rotate(x, z) == b.rotate(ax, az));
}

#[kani::proof]
fn a_turn_and_its_inverse_restore_every_point() {
    let turn = any_turn();
    let (x, z) = any_point();
    let (tx, tz) = turn.rotate(x, z);
    assert!(turn.inverse().rotate(tx, tz) == (x, z));
    assert!(turn.then(turn.inverse()) == QuarterTurn::R0);
}
