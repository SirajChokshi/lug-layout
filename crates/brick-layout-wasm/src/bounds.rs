use brick_layout::bounds::grow_axis;

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

const AXIS_FLOATS: usize = 4;
const AXES: usize = 2;

impl State {
    fn bounds_grow(&mut self, step: f64) -> i32 {
        let Some(staged) = self.floats.get_mut(..AXIS_FLOATS * AXES) else {
            return BAD_STAGING;
        };
        let mut out = [0.0; AXIS_FLOATS];
        for axis in 0..AXES {
            let at = axis * AXIS_FLOATS;
            let grown = grow_axis(
                staged[at],
                staged[at + 1],
                staged[at + 2],
                staged[at + 3],
                step,
            );
            out[axis * 2] = grown.low_steps;
            out[axis * 2 + 1] = if grown.far_past { 1.0 } else { 0.0 };
        }
        staged[..out.len()].copy_from_slice(&out);
        out.len() as i32
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_bounds_grow(step: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.bounds_grow(step))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_vertical_gaps(length: usize) -> i32 {
    STATE.with_borrow_mut(|state| {
        let Some(input) = state.floats.get(..length) else {
            return BAD_STAGING;
        };
        let Some(out) = brick_layout::vertical_gaps::vertical_gaps(input, missing_surface()) else {
            return BAD_STAGING;
        };
        let Ok(size) = i32::try_from(out.len()) else {
            return BAD_STAGING;
        };
        if state.floats.len() < out.len() {
            state.floats.resize(out.len(), 0.0);
        }
        state.floats[..out.len()].copy_from_slice(&out);
        size
    })
}

fn missing_surface() -> f64 {
    #[cfg(feature = "roads")]
    {
        f64::from(lug_engine::roads::NO_TOP)
    }
    #[cfg(not(feature = "roads"))]
    {
        f64::NAN
    }
}
