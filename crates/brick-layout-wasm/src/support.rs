use brick_layout::support::{Anchor, LooseNode};

use crate::lattice::BAD_STAGING;
use crate::rest::UNKNOWN_RESTS;
use crate::state::State;
use crate::STATE;

const STANDING: u32 = 1;
const ASSUMED: u32 = 2;

fn loose_nodes(mut words: &[u32]) -> Option<Vec<LooseNode<'_>>> {
    let mut nodes = Vec::new();
    while let Some((&[node, count], rest)) = words.split_first_chunk() {
        let (holders, after) = rest.split_at_checked(count as usize)?;
        nodes.push(LooseNode { node, holders });
        words = after;
    }
    words.is_empty().then_some(nodes)
}

impl State {
    pub fn support_set(&mut self, node: u32, anchored: u32, holders: usize) -> i32 {
        let Some(staged) = self.words.get(..holders) else {
            return BAD_STAGING;
        };
        let anchor = match anchored {
            0 => Anchor::None,
            STANDING => Anchor::Standing,
            ASSUMED => Anchor::Assumed,
            _ => return BAD_STAGING,
        };
        self.support.set(node, anchor, staged);
        0
    }

    pub fn support_holdees(&mut self, node: u32) -> i32 {
        self.out.clear();
        self.out.extend_from_slice(self.support.holdees(node));
        i32::try_from(self.out.len()).unwrap_or(i32::MAX)
    }

    pub fn support_riders(
        &mut self,
        rests: u32,
        moving: usize,
        staying: usize,
        loose_words: usize,
    ) -> i32 {
        let Some(index) = self.rests.index_mut(rests) else {
            return UNKNOWN_RESTS;
        };
        let staged = moving
            .checked_add(staying)
            .and_then(|end| end.checked_add(loose_words))
            .and_then(|end| self.words.get(..end));
        let Some(staged) = staged else {
            return BAD_STAGING;
        };
        let (moving, rest) = staged.split_at(moving);
        let (staying, loose) = rest.split_at(staying);
        let Some(loose) = loose_nodes(loose) else {
            return BAD_STAGING;
        };
        self.support
            .riders(moving, staying, &loose, index, &mut self.out);
        i32::try_from(self.out.len()).unwrap_or(i32::MAX)
    }

    pub fn support_settle(&mut self) -> i32 {
        self.support.settle(&mut self.out);
        i32::try_from(self.out.len() / 2).unwrap_or(i32::MAX)
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_set(node: u32, anchored: u32, holders: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.support_set(node, anchored, holders))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_remove(node: u32) {
    STATE.with_borrow_mut(|state| state.support.remove(node));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_clear() {
    STATE.with_borrow_mut(|state| state.support.clear());
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_holdees(node: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.support_holdees(node))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_settle() -> i32 {
    STATE.with_borrow_mut(State::support_settle)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_support_riders(
    rests: u32,
    moving: usize,
    staying: usize,
    loose_words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| state.support_riders(rests, moving, staying, loose_words))
}
