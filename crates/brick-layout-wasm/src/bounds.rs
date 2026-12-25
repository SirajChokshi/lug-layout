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
