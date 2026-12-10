mod envelope;
#[cfg(test)]
mod excuse_cases;
mod faces;
mod lattice;
mod mate;
mod network;
mod rest;
mod roads;
mod solver;
mod sparse;
mod state;
mod track;
mod volumes;

use std::cell::RefCell;

use brick_layout::LayoutPlugins;
use brick_layout::Region;
use lattice::At;
use network::{except_owner, Insert};
use roads::{road_key, RoadPose};
use state::{lattice_pose, part_key, Aim, State};
use track::Begin;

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
pub extern "C" fn brr_layout_shapes(
    first: u32,
    shapes: usize,
    sections: usize,
    group_units: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| state.shapes_load(first, shapes, sections, group_units))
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
pub extern "C" fn brr_layout_part_load(part_low: u32, part_high: u32, faces: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.part_load(part_low, part_high, faces))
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
pub extern "C" fn brr_layout_snap_joins(x: i32, z: i32, height: i32, heading: i32) -> i32 {
    STATE.with_borrow(|state| state.snap_joins(x, z, height, heading))
}

fn held_at(
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> Option<volumes::Held> {
    volumes::volume_pose(x, z, y_plates, rot).map(|pose| volumes::Held {
        key: part_key(key_low, key_high).0,
        pose,
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_new() -> i32 {
    STATE.with_borrow_mut(state::State::volumes_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.volumes_drop(handle));
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_load(
    handle: u32,
    key_low: u32,
    key_high: u32,
    cells: u32,
    groups: u32,
    entries: u32,
    turn: u32,
    sixteenths_up: i32,
) -> i32 {
    let load = volumes::LoadVolumes {
        key: part_key(key_low, key_high).0,
        cells: cells as usize,
        groups: groups as usize,
        entries: entries as usize,
        turn: (turn % 4) as u8,
        sixteenths_up,
    };
    STATE.with_borrow_mut(|state| state.volumes_load(handle, load))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_unload(handle, part_key(key_low, key_high).0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_add(
    handle: u32,
    owner: i32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    item: u32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_add(handle, owner, held, item))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_body(
    handle: u32,
    key_low: u32,
    key_high: u32,
    volumes_low: u32,
    volumes_high: u32,
    words: u32,
) -> i32 {
    let (key, volumes) = (
        part_key(key_low, key_high).0,
        part_key(volumes_low, volumes_high).0,
    );
    STATE.with_borrow_mut(|state| state.volumes_body(handle, key, volumes, words as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_body_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_body_unload(handle, part_key(key_low, key_high).0))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_item(handle: u32, item: u32, units: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_item(handle, item, units as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_remove(handle: u32, owner: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_remove(handle, owner))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_clear(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_clear(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_withhold(handle: u32, owners: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_withhold(handle, owners as usize))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_first_overlap(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    moving: i32,
    hints: u32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_first_overlap(handle, held, moving, hints as usize))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_overlap_at(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    cell_x: i32,
    cell_z: i32,
    held_cell: i32,
    moving: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| {
        state.volumes_overlap_at(handle, held, [cell_x, cell_z], held_cell, moving)
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_zones(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    rows: u32,
    joints: u32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_zones(handle, held, rows as usize, joints))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_blocking(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    moving: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_blocking(handle, held, moving))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_name_blocker(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    held_cell: i32,
    zoned: u32,
    moving: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| {
        state.volumes_name_blocker(handle, held, held_cell, zoned != 0, moving)
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_pushes_in(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    moving: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_pushes_in(handle, held, moving))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_resting_on(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    moving: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.volumes_resting_on(handle, held, moving))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_standing_cell(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    standing: i32,
    table_ldu: i32,
    from: u32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| {
        state.volumes_standing_cell(handle, held, standing, table_ldu, from as usize)
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_overlapping_parts(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    cell_x: i32,
    cell_z: i32,
    held_cell: i32,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| {
        state.volumes_overlapping_parts(handle, held, [cell_x, cell_z], held_cell)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_placed_parts(handle: u32, cell_x: i32, cell_z: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_placed_parts(handle, [cell_x, cell_z]))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_footprints_meeting(
    handle: u32,
    cell_x0: i32,
    cell_z0: i32,
    cell_x1: i32,
    cell_z1: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.volumes_footprints_meeting(handle, [cell_x0, cell_z0, cell_x1, cell_z1])
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_new() -> i32 {
    STATE.with_borrow_mut(State::rest_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.rest_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_load(
    handle: u32,
    part_low: u32,
    part_high: u32,
    tops: usize,
    blocks: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.rest_load(handle, part_key(part_low, part_high), tops, blocks)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_unload(handle: u32, part_low: u32, part_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.rest_unload(handle, part_key(part_low, part_high)))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_insert(
    handle: u32,
    placement: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
) -> i32 {
    let at = At::of(part_key(part_low, part_high), x, z, y_plates, turn);
    STATE.with_borrow_mut(|state| state.rest_insert(handle, placement, at))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_remove(handle: u32, placement: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.rest_remove(handle, placement))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_clear(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.rest_clear(handle))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_query(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    moving: i32,
) -> i32 {
    let at = At::of(part_key(part_low, part_high), x, z, y_plates, turn);
    STATE.with_borrow_mut(|state| state.rest_query(handle, at, moving))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_rest_levels(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    cells: i32,
    plates: i32,
    moving: i32,
) -> i32 {
    let window = At::of(part_key(part_low, part_high), x, z, y_plates, turn);
    STATE.with_borrow_mut(|state| state.rest_levels(handle, window, cells, plates, moving))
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
pub extern "C" fn brr_layout_clearance_new() -> i32 {
    STATE.with_borrow_mut(State::clearance_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.clearance_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_count(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.clearance_count(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_truncate(handle: u32, count: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.clearance_truncate(handle, count))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_add(handle: u32, outlines: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.clearance_add(handle, outlines, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_kit_new(frames: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_kit_new(frames, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_kit_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.track_kit_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_end_miss(
    held_heading: i32,
    held_plates: i32,
    open_heading: i32,
    open_plates: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.track_end_miss([held_heading, held_plates], [open_heading, open_plates])
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_fit_miss(
    anchor_heading: i32,
    entry_heading: i32,
    straight_studs: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.track_fit_miss(anchor_heading, entry_heading, straight_studs)
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_begin(
    kit: u32,
    clearance: u32,
    studless_tops: u32,
    start_heading: u32,
    final_heading: u32,
    start_owner: i32,
    goal_owner: i32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.closure_begin(Begin {
            kit,
            clearance,
            studless_tops,
            start_heading,
            final_heading,
            start_owner,
            goal_owner,
            words,
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solids_cross(a: u32, b: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solids_cross(a, b))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_advance(handle: u32, budget: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_advance(handle, budget))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_answer(handle: u32, supported: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_answer(handle, supported != 0))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.closure_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_out_floats() -> usize {
    STATE.with_borrow_mut(State::out_floats)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_new(routes: usize, successors: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_new(routes, successors))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_refused(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_refused(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.guideway_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_new(guideway: u32, trains: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_new(guideway, trains))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_size(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.envelope_size(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_check(
    handle: u32,
    boxes: usize,
    budget: u32,
    units: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_check(handle, boxes, budget, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_resume(handle: u32, units: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_resume(handle, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_outline(handle: u32, step: f64, pairs: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_outline(handle, step, pairs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.envelope_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_clear() {
    STATE.with_borrow_mut(State::network_clear);
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_insert(
    owner: u32,
    piece: u32,
    instance: u32,
    frame: u32,
    y_plates: i32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_insert(Insert {
            owner,
            piece,
            instance,
            frame,
            y_plates,
            words,
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_remove(owner: u32, piece: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_remove(owner, piece))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_remove_owner(owner: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_remove_owner(owner))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_hold(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.network_hold(words))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_network_propose(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    turns: u32,
    cells: i32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_propose(
            lattice_pose(x, z, y_plates, turn),
            turns,
            cells,
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_count(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow(|state| {
        state.network_count(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_mates(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_mates(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_network_joins_part(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
    instance: u32,
    partner: u32,
    partner_instance: u32,
) -> i32 {
    STATE.with_borrow(|state| {
        state.network_joins_part(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
            instance,
            partner,
            partner_instance,
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_open_ends() -> i32 {
    STATE.with_borrow_mut(State::network_open_ends)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_partner(owner: u32, piece: u32, end: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_partner(owner, piece, end))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_point(owner: u32, piece: u32, end: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_point(owner, piece, end))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_joins() -> i32 {
    STATE.with_borrow(State::network_joins)
}
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_members() -> i32 {
    STATE.with_borrow(State::network_members)
}
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_new(families: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_new(families as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_reach(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.solver_reach(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_load(
    handle: u32,
    part_low: u32,
    part_high: u32,
    count: u32,
    instances: u32,
    transient: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.solver_load(
            handle,
            part_key(part_low, part_high),
            count as usize,
            instances as usize,
            transient != 0,
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_unload(handle: u32, part_low: u32, part_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_unload(handle, part_key(part_low, part_high)))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_pin(handle: u32, count: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_pin(handle, count as usize))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_insert(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    owner: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_place(handle, aim, owner, true))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_remove(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    owner: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_place(handle, aim, owner, false))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_clear(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_clear(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_withdraw(handle: u32, count: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_withdraw(handle, count as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_withdrawn(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_withdrawn(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_restore(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_restore(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_revision(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_revision(handle))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_votes(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    which: u32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_votes(handle, aim, which))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_mates(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    family: i32,
    naming: u32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_mates(handle, aim, family, naming != 0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_joins(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    instance: u32,
    owner: i32,
    partner_instance: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    let partner = brick_layout::sparse::PartnerFilter::of(owner, partner_instance);
    STATE.with_borrow_mut(|state| state.solver_joins(handle, aim, instance, partner))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_propose(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    turns: u32,
    cells: i32,
    plates: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    let reach = solver::Reach {
        turns,
        cells,
        plates,
    };
    STATE.with_borrow_mut(|state| state.solver_propose(handle, aim, reach))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_rank(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    turns: u32,
    cells: i32,
    plates: i32,
    staged: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    let reach = solver::Reach {
        turns,
        cells,
        plates,
    };
    STATE.with_borrow_mut(|state| state.solver_rank(handle, aim, reach, staged))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_propose_from(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    turns: u32,
    cells: i32,
    plates: i32,
    budget: i32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    let reach = solver::Reach {
        turns,
        cells,
        plates,
    };
    STATE.with_borrow_mut(|state| state.solver_propose_from(handle, aim, reach, budget))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_new() -> i32 {
    STATE.with_borrow_mut(State::roads_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.roads_drop(handle));
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_surface(
    key_low: u32,
    key_high: u32,
    min_x: i32,
    min_z: i32,
    columns: u32,
    rows: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_surface(key, [min_x, min_z], columns as usize, rows as usize)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_surface_unload(key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_surface_unload(key))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_body(
    handle: u32,
    key_low: u32,
    key_high: u32,
    boxes: u32,
    road: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_body(handle, key, boxes as usize, road != 0))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_body_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_body_unload(handle, key))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_cells(
    handle: u32,
    key_low: u32,
    key_high: u32,
    count: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_cells(handle, key, count as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_cells_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_cells_unload(handle, key))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_place(
    handle: u32,
    id: i32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_plates,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_place(handle, id, key, &at))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_unplace(handle: u32, id: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_unplace(handle, id))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_unplace_all(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_unplace_all(handle))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_add(
    handle: u32,
    id: i32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_add(handle, id, key, &at))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_remove(handle: u32, id: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_remove(handle, id))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_clear(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_clear(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_touch(
    handle: u32,
    min_cell_x: i32,
    min_cell_z: i32,
    max_cell_x: i32,
    max_cell_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.roads_touch(handle, [min_cell_x, min_cell_z, max_cell_x, max_cell_z])
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_report(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_report(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_view(handle: u32, exempt: u32, carry: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_view(handle, exempt as usize, carry))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_view_drop(handle: u32, view: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_view_drop(handle, view))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_fit(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_fit(handle, view, key, &at))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_clean(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    contact: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_clean(handle, view, key, &at, contact != 0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_overlap(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    enough: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_overlap(handle, view, key, &at, enough))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_describe(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    surroundings: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_describe(handle, view, key, &at, surroundings != 0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_snaps(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    preferred_rot: u32,
    direction: i32,
    cursor_x: i32,
    cursor_z: i32,
    turns: u32,
    fixed: u32,
    height: i32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_snaps(
            handle,
            view,
            key,
            preferred_rot,
            direction,
            [cursor_x, cursor_z],
            turns,
            [fixed, height as u32],
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_resting(handle: u32, x: i32, z: i32, table_plates: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_resting(handle, x, z, table_plates))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_lift(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    rot: u32,
    footprints: u32,
    steps: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_lift(
            handle,
            key,
            [x, z],
            rot,
            [footprints as usize, steps as usize],
        )
    })
}
