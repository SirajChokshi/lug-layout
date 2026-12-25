use super::*;

const TILES: i32 = 2;

#[kani::proof]
fn a_shifted_window_is_the_sixty_four_cells_from_the_shift_on() {
    let (current, next): (u64, u64) = kani::any();
    let shift: i32 = kani::any();
    kani::assume((0..WORD_BITS).contains(&shift));
    let both = u128::from(next) << WORD_BITS | u128::from(current);
    assert!(shifted_window(current, next, shift) == (both >> shift) as u64);
}

#[kani::proof]
#[kani::unwind(3)]
fn counting_under_a_raster_counts_exactly_the_studs_it_covers() {
    let (left, right): (u64, u64) = kani::any();
    let mut rows = vec![0; (TILES * TILE) as usize];
    rows[0] = left;
    rows[TILE as usize] = right;
    let cells = u128::from(right) << WORD_BITS | u128::from(left);
    kani::assume(cells != 0);
    let plane = StudPlane {
        tiles_w: TILES,
        tiles_d: 1,
        slot_of: vec![0, 1],
        rows,
        reach: Some(Reach {
            min_x: cells.trailing_zeros() as i32,
            min_z: 0,
            max_x: (u128::BITS - 1 - cells.leading_zeros()) as i32,
            max_z: 0,
        }),
        ..StudPlane::new()
    };
    let raster: u64 = kani::any();
    let cell_x: i32 = kani::any();
    kani::assume((-WORD_BITS..TILES * TILE).contains(&cell_x));
    let covered = if cell_x < 0 {
        cells << -cell_x
    } else {
        cells >> cell_x
    } as u64;
    let expected = (covered & raster).count_ones();
    assert!(plane.count_under(&[raster], 1, 1, cell_x, 0) == expected);
}
