use lug_engine::rolling::play_obstacles::{Index, BOX_FLOATS, END_FLOATS, SEGMENT_FLOATS};

use crate::lattice::BAD_STAGING;
use crate::STATE;

fn take<'a, const N: usize>(input: &mut &'a [f64], count: usize) -> Option<&'a [[f64; N]]> {
    let (taken, rest) = input.split_at_checked(count.checked_mul(N)?)?;
    *input = rest;
    Some(taken.as_chunks::<N>().0)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_obstacles_index(segments: usize, ends: usize) -> i32 {
    STATE.with_borrow_mut(|state| {
        let mut input = state.floats.as_slice();
        let (Some(segments), Some(ends)) = (
            take::<SEGMENT_FLOATS>(&mut input, segments),
            take::<END_FLOATS>(&mut input, ends),
        ) else {
            return BAD_STAGING;
        };
        state.obstacles = Some(Index::new(segments, ends));
        0
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_obstacles_select(
    boxes: usize,
    reach: f64,
    past_ends: f64,
    expand: f64,
    keep: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        let Some(mut index) = state.obstacles.take() else {
            return BAD_STAGING;
        };
        let Some(boxes) = take::<BOX_FLOATS>(&mut state.floats.as_slice(), boxes) else {
            return BAD_STAGING;
        };
        index.select(boxes, reach, past_ends, expand, &mut state.out);
        if keep != 0 {
            state.obstacles = Some(index);
        }
        0
    })
}
