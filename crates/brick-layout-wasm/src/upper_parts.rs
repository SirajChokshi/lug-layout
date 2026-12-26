use brick_layout::upper_parts::{upper_parts, Part};

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

fn count(value: f64) -> Option<usize> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= u32::MAX as f64 {
        Some(value as usize)
    } else {
        None
    }
}

fn decode(input: &[f64]) -> Option<Vec<bool>> {
    let n = count(*input.first()?)?;
    let m = count(*input.get(1)?)?;
    let scope = count(*input.get(2)?)?;
    let parts_at = 3usize.checked_add(n.checked_mul(2)?)?;
    let end = parts_at.checked_add(m.checked_mul(7)?)?;
    if input.len() != end {
        return None;
    }
    let mut parents = Vec::with_capacity(n);
    let mut loose = Vec::with_capacity(n);
    for node in input[3..parts_at].as_chunks::<2>().0 {
        parents.push(if node[0] == -1.0 {
            None
        } else {
            Some(count(node[0])?)
        });
        loose.push(node[1] == 1.0);
    }
    let mut parts = Vec::with_capacity(m);
    for p in input[parts_at..].as_chunks::<7>().0 {
        parts.push(Part {
            min: [p[0], p[1], p[2]],
            max: [p[3], p[4], p[5]],
            node: count(p[6])?,
        });
    }
    upper_parts(&parents, &loose, &parts, scope)
}

impl State {
    fn upper_parts(&mut self, length: usize) -> i32 {
        let Some(hidden) = self.floats.get(..length).and_then(decode) else {
            return BAD_STAGING;
        };
        let Ok(len) = i32::try_from(hidden.len()) else {
            return BAD_STAGING;
        };
        for (slot, hidden) in self.floats.iter_mut().zip(hidden) {
            *slot = if hidden { 1.0 } else { 0.0 };
        }
        len
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_upper_parts(length: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.upper_parts(length))
}
