mod state;

use std::cell::RefCell;

use brick_layout::LayoutPlugins;
use state::State;

pub use state::{
    BAD_ID, CLEAR, CROSSES, FORMAT_MISMATCH, LOADED, NOT_LOADED, NO_SUCH_PLUGIN, PROTOCOL, REFUSED,
    REGISTRY_BROKEN, UNKNOWN_PLUGIN,
};

thread_local! {
    static STATE: RefCell<State> =
        RefCell::new(State::new(lug_engine::layout_plugins().ok().map(LayoutPlugins::new)));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_protocol() -> u32 {
    PROTOCOL
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_words(length: usize) -> usize {
    STATE.with_borrow_mut(|state| state.words(length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_text(length: usize) -> usize {
    STATE.with_borrow_mut(|state| state.text(length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_floats(length: usize) -> usize {
    STATE.with_borrow_mut(|state| state.floats(length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_detail() -> u32 {
    STATE.with_borrow(State::detail)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_plugins() -> i32 {
    STATE.with_borrow(State::plugins)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_plugin_id(index: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.plugin_id(index))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_plugin_format(index: u32) -> i32 {
    STATE.with_borrow(|state| state.plugin_format(index))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_plugin_load(
    id_length: usize,
    part_low: u32,
    part_high: u32,
    words: usize,
    format: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.plugin_load(id_length, part_low, part_high, words, format))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_plugin_unload(id_length: usize, part_low: u32, part_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.plugin_unload(id_length, part_low, part_high))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solids_reset(primitives: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.solids_reset(primitives))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_part_solid(
    part: u32,
    triangles: usize,
    body_triangles: usize,
    studs: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| state.part_solid(part, triangles, body_triangles, studs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solids_cross(a: u32, b: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solids_cross(a, b))
}
