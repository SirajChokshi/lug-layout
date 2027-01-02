mod bounds;
mod changes;
mod check;
mod cover;
#[cfg(feature = "track")]
mod drag;
mod edits;
#[cfg(feature = "rolling")]
mod envelope;
#[cfg(test)]
mod excuse_cases;
mod faces;
mod joined;
mod lattice;
mod mate;
mod model;
mod model_connectors;
#[cfg(feature = "track")]
mod model_track;
#[cfg(feature = "track")]
mod network;
#[cfg(feature = "rolling")]
mod play_obstacles;
mod ray_seats;
mod rest;
#[cfg(feature = "roads")]
mod roads;
#[cfg(feature = "rolling")]
mod routes;
mod seam;
mod slanted;
mod solver;
mod sparse;
mod state;
mod support;
mod tile_align;
mod tiling;
#[cfg(feature = "track")]
mod track;
mod upper_parts;
mod volumes;
mod walk;

use std::cell::RefCell;

use brick_layout::{LayoutPlugins, Region};
use lattice::At;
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

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_built_studs_up(part_low: u32, part_high: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.built_studs_up(part_key(part_low, part_high)))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_tip_held(
    part_low: u32,
    part_high: u32,
    onto: u32,
    min_x: i32,
    min_y: i32,
    min_z: i32,
    max_x: i32,
    max_y: i32,
    max_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.tip_held(
            part_key(part_low, part_high),
            onto,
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
pub extern "C" fn brr_layout_slanted_body(
    handle: u32,
    key_low: u32,
    key_high: u32,
    count: u32,
    staged: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.slanted_body(
            handle,
            part_key(key_low, key_high).0,
            count as usize,
            staged as usize,
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_wanted_shapes(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.wanted_shapes(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_ray_seats(load: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.ray_seats(load))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_slanted_seat() -> i32 {
    STATE.with_borrow_mut(State::slanted_seat)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_slanted_settle() -> i32 {
    STATE.with_borrow_mut(State::slanted_settle)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_slanted_joints(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.slanted_joints(handle, part_key(key_low, key_high).0, x, z, y_plates, rot)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_slanted_model() -> i32 {
    STATE.with_borrow_mut(State::slanted_model)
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
pub extern "C" fn brr_layout_volumes_recheck(handle: u32, owner: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_recheck(handle, owner))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_remove(handle: u32, owner: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_remove(handle, owner))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_volumes_footprints_meet(handle: u32, a: i32, b: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.volumes_footprints_meet(handle, a, b))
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
pub extern "C" fn brr_layout_volumes_standing(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    table_ldu: i32,
    word_count: usize,
) -> i32 {
    let held = held_at(key_low, key_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.standing_on_table(handle, held, table_ldu, word_count))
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
pub extern "C" fn brr_layout_rest_withhold(handle: u32, placements: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.rest_withhold(handle, placements as usize))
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
pub extern "C" fn brr_layout_solids_cross(a: u32, b: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.solids_cross(a, b))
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
pub extern "C" fn brr_layout_solver_load_rotated(
    handle: u32,
    part_low: u32,
    part_high: u32,
    count: u32,
    instances: u32,
    transient: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.solver_load_rotated(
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

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_box_seat(
    handle: u32,
    part_low: u32,
    part_high: u32,
    rot: u32,
    skip_owner: i32,
    skips: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.solver_box_seat(
            handle,
            part_key(part_low, part_high),
            rot as u8,
            (skips != 0).then_some(skip_owner),
        )
    })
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
pub extern "C" fn brr_layout_solver_reaching(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_reaching(handle, aim))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_stranded(
    solver: u32,
    volumes: u32,
    rests: u32,
    count: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.solver_stranded(solver, volumes, rests, count as usize))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_solver_holding(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    STATE.with_borrow_mut(|state| state.solver_holding_mates(handle, aim))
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
pub extern "C" fn brr_layout_solver_seam(
    handle: u32,
    part_low: u32,
    part_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
    except: u32,
    has_except: u32,
    held_track: u32,
) -> i32 {
    let aim = solver::Aim::of(part_low, part_high, x, z, y_plates, rot);
    let except = (has_except != 0).then_some(except);
    STATE.with_borrow_mut(|state| state.solver_seam(handle, aim, except, held_track != 0))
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
pub extern "C" fn brr_layout_curve_outline_crosses_seam(words: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.curve_outline_crosses_seam(words, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_check(op: u32, mates: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.check(op, mates as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_search_new() -> i32 {
    STATE.with_borrow_mut(state::State::search_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_search_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.search_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_search_aim(handle: u32, words: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.search_aim(handle, words as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_search_advance(handle: u32, budget: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.search_advance(handle, budget))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_rect_fit(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.fit_surfaces(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_turn_every(x: f64, z: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.every_turn(x, z))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_run_frame(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.run_frame(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_stroke_lines(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_stroke_lines(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_held_models(op: u32, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_held_models(op, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_crossing_check(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.crossing_check(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_model(op: u32, a: u32, b: u32, c: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.model(op, a, b, c))
}
