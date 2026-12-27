use super::MateClassTable;

const RANGES: usize = 3;

#[kani::proof]
#[kani::unwind(5)]
fn a_pair_engages_at_exactly_the_offsets_in_its_ranges() {
    let bounds: [[i32; 2]; RANGES] = kani::any();
    kani::assume(bounds.iter().all(|[low, high]| low <= high));
    kani::assume(bounds.windows(2).all(|pair| pair[0][1] < pair[1][0]));
    let table = MateClassTable {
        pair_start: vec![0, 1],
        pair_class: vec![0],
        pair_range_start: vec![0, RANGES as u32],
        range_low: bounds.iter().map(|range| range[0]).collect(),
        range_high: bounds.iter().map(|range| range[1]).collect(),
        ball: vec![kani::any()],
    };
    let offset: i32 = kani::any();
    let within = bounds
        .iter()
        .any(|&[low, high]| low <= offset && offset <= high);
    assert!(table.engages(0, offset) == within);
    let first = table.first_range_reaching(0, offset);
    let range: usize = kani::any();
    kani::assume(range < RANGES);
    assert!((range < first) == (bounds[range][1] < offset));
}
