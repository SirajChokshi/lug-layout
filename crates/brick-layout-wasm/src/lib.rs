mod state;

use std::cell::RefCell;

use brick_layout::LayoutPlugins;
use brick_layout::Region;
use state::{lattice_pose, part_key, Aim, State};

pub use state::{
    BAD_ID, CANDIDATE_WORDS, CLEAR, CONNECTOR_WORDS, CROSSES, FORMAT_MISMATCH, LOADED, NOT_LOADED,
    NOT_PLACED, NO_ANCHOR, NO_SUCH_PLUGIN, NO_TARGET, PLACED, PROTOCOL, REFUSED, REGISTRY_BROKEN,
    UNKNOWN_KIND, UNKNOWN_LATTICE, UNKNOWN_PLUGIN,
};

thread_local! {
    static STATE: RefCell<State> =
        RefCell::new(State::from_plugins(lug_engine::layout_plugins().ok().map(LayoutPlugins::new)));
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
pub extern "C" fn brr_layout_out() -> usize {
    STATE.with_borrow_mut(State::out)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_kind(name_length: usize) -> i32 {
    STATE.with_borrow(|state| state.kind(name_length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_part_load(part_low: u32, part_high: u32, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.part_load(part_low, part_high, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_lattice(name_length: usize) -> i32 {
    STATE.with_borrow(|state| state.lattice(name_length))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_part_unload(part_low: u32, part_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.part_unload(part_low, part_high))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_place_part(
    placement: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.place_part(
            placement,
            part_key(part_low, part_high),
            lattice_pose(x, z, y_plates, turn),
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_unplace_part(placement: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.unplace_part(placement))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_place(placement: u32, count: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.place(placement, count))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_unplace(placement: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.unplace(placement))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_propose_held(
    placement: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    min_x: i32,
    min_y: i32,
    min_z: i32,
    max_x: i32,
    max_y: i32,
    max_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.propose_held(
            placement,
            part_key(part_low, part_high),
            lattice_pose(x, z, y_plates, turn),
            Region {
                min: [min_x, min_y, min_z],
                max: [max_x, max_y, max_z],
            },
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_count_held(
    placement: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    min_x: i32,
    min_y: i32,
    min_z: i32,
    max_x: i32,
    max_y: i32,
    max_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.count_held(
            placement,
            part_key(part_low, part_high),
            lattice_pose(x, z, y_plates, turn),
            Region {
                min: [min_x, min_y, min_z],
                max: [max_x, max_y, max_z],
            },
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_count_held_poses(
    placement: u32,
    part_low: u32,
    part_high: u32,
    poses: usize,
    min_x: i32,
    min_y: i32,
    min_z: i32,
    max_x: i32,
    max_y: i32,
    max_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.count_held_poses(
            placement,
            part_key(part_low, part_high),
            poses,
            Region {
                min: [min_x, min_y, min_z],
                max: [max_x, max_y, max_z],
            },
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clear() -> i32 {
    STATE.with_borrow_mut(State::clear)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_propose(
    min_x: i32,
    min_y: i32,
    min_z: i32,
    max_x: i32,
    max_y: i32,
    max_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.propose(Region {
            min: [min_x, min_y, min_z],
            max: [max_x, max_y, max_z],
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_hold(lattice: u32, count: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.hold(lattice, count))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_release() -> i32 {
    STATE.with_borrow_mut(State::release)
}

#[allow(unsafe_code)]
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn brr_layout_snap(
    x: i32,
    z: i32,
    height: i32,
    heading: i32,
    anchor: i32,
    reach: f64,
    reach_behind: f64,
    rise: i32,
    target_placement: i32,
    target: i32,
) -> i32 {
    let aim = Aim {
        x,
        z,
        height,
        heading,
        anchor,
        reach,
        reach_behind,
        rise,
        target_placement,
        target,
    };
    STATE.with_borrow_mut(|state| state.snap(&aim))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_candidates() -> usize {
    STATE.with_borrow_mut(State::candidates)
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
