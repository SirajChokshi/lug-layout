use super::*;

#[kani::proof]
#[kani::unwind(17)]
fn mirroring_any_turn_set_negates_exactly_its_headings() {
    let turns = Turns(kani::any());
    let heading: u8 = kani::any();
    kani::assume(heading < HEADINGS);
    let mirrored = turns.mirrored();
    assert!(mirrored.contains(heading) == turns.contains((HEADINGS - heading) % HEADINGS));
    assert!(mirrored.mirrored() == turns);
}
