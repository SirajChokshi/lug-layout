use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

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
