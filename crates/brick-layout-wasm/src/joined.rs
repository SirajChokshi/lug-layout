use brick_layout::joined::{JoinedComponents, JoinedItem, JoinedStep};

use crate::edits::BAD_EDITS_STAGING;
use crate::STATE;

const ITEM_FLOATS: usize = 8;

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_joined_begin(count: usize) -> i32 {
    STATE.with_borrow_mut(|state| {
        let Some(floats) = count
            .checked_mul(ITEM_FLOATS)
            .and_then(|length| state.floats.get(..length))
        else {
            return BAD_EDITS_STAGING;
        };
        let items = floats
            .as_chunks::<ITEM_FLOATS>()
            .0
            .iter()
            .map(|f| JoinedItem {
                placement: (f[0] != 0.0).then_some(f[1] as i32),
                bounds: [f[2], f[3], f[4], f[5], f[6], f[7]],
            })
            .collect();
        state.joined = JoinedComponents::new(items);
        0
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_joined_step(count: u32, partners: i32) -> i32 {
    STATE.with_borrow_mut(|state| {
        let partners: Option<Vec<i32>> = if partners < 0 {
            None
        } else {
            let Some(words) = state.words.get(..partners as usize) else {
                return BAD_EDITS_STAGING;
            };
            Some(words.iter().map(|&word| word as i32).collect())
        };
        let step = state.joined.step(count, partners.as_deref());
        state.out.clear();
        match step {
            JoinedStep::Evaluate { item, without } => {
                state.out.push(item as u32);
                state
                    .out
                    .push(without.map_or(u32::MAX, |carrier| carrier as u32));
                1
            }
            JoinedStep::Done => {
                state.out.extend(state.joined.components());
                0
            }
        }
    })
}
