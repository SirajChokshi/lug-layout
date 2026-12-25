use super::turned_by;
use crate::exact_pose::HEADINGS;

#[kani::proof]
#[kani::unwind(17)]
fn the_turn_between_two_headings_is_the_fewest_steps_either_way() {
    let (from, to): (u8, u8) = (kani::any(), kani::any());
    kani::assume(from < HEADINGS && to < HEADINGS);
    let turned = turned_by(from, to);
    let meets = |steps: u8| (from + steps) % HEADINGS == to || (to + steps) % HEADINGS == from;
    assert!(meets(turned));
    for fewer in 0..turned {
        assert!(!meets(fewer));
    }
}
