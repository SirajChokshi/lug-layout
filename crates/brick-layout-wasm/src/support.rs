use std::borrow::Cow;

use brick_layout::bodies::BodyWorld;
use brick_layout::support::LooseNode;

use crate::lattice::BAD_STAGING;
use crate::rest::UNKNOWN_RESTS;
use crate::state::State;
use crate::STATE;

const FILTER_HOLDERS: u32 = u32::MAX;
const BOX_VALUES: usize = 5;

fn loose_nodes<'a>(
    mut words: &'a [u32],
    worlds: &[Option<BodyWorld>],
) -> Option<Vec<LooseNode<'a>>> {
    let mut nodes = Vec::new();
    while let Some((&[node, count], mut rest)) = words.split_first_chunk() {
        let mut area = None;
        let mut count = count;
        if count == FILTER_HOLDERS {
            let (values, after) = rest.split_first_chunk::<{ BOX_VALUES * 2 }>()?;
            let mut decoded = [0.0; BOX_VALUES];
            for (value, pair) in decoded.iter_mut().zip(values.as_chunks::<2>().0) {
                *value = f64::from_bits(u64::from(pair[0]) | (u64::from(pair[1]) << 32));
            }
            let (&next, after) = after.split_first()?;
            area = Some(decoded);
            count = next;
            rest = after;
        }
        let (holders, after) = rest.split_at_checked(count as usize)?;
        let holders = match area {
            Some(area) => Cow::Owned(
                holders
                    .iter()
                    .copied()
                    .filter(|&holder| {
                        worlds
                            .iter()
                            .flatten()
                            .any(|world| world.ends_under(holder as i32, area))
                    })
                    .collect(),
            ),
            None => Cow::Borrowed(holders),
        };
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
        let mut all = staged.to_vec();
        if anchored == 0 {
            let shapes = self.shapes.all();
            for world in self.volumes.worlds.iter().flatten() {
                for owner in world.slanted_holders(node as i32, shapes) {
                    let owner = owner as u32;
                    if !all.contains(&owner) {
                        all.push(owner);
                    }
                }
            }
        }
        self.support.set(node, anchored != 0, &all);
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
        let Some(loose) = loose_nodes(loose, &self.volumes.worlds) else {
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
