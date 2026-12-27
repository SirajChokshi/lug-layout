use std::cell::RefCell;

use brick_layout::solid_contact::{
    Bounds, Matrix, PartSolid, SolidTable, StudSolid, BOX_FLOATS, MATRIX_FLOATS, PROBE_RAYS,
    TRIANGLE_FLOATS,
};
use lug_engine::rolling::gear::GEOMETRY_FIELDS;
use lug_engine::rolling::motion::{HeldEdge, MotionError, Railway, Track, AXLES_PER_VEHICLE};
use lug_engine::rolling::play_clearance::{Obstacles, PlayClearance};

pub const PROTOCOL: u32 = 8;
const LIFT_FLOATS: usize = 5;
const REFUSED: i32 = -1;
const PATH_SHORT: i32 = -2;

const VIEW_SWITCHES: u32 = 0;
const VIEW_EDGE: u32 = 1;
const VIEW_OFFSET: u32 = 2;
const VIEW_SPEED: u32 = 3;
const VIEW_THROTTLE: u32 = 4;
const VIEW_BODY_LENGTH: u32 = 5;
const VIEW_BRAKING: u32 = 6;
const VIEW_DERAIL_SPEED: u32 = 7;
const VIEW_BLOCKED_BY: u32 = 8;
const VIEW_PIVOTS: u32 = 9;
const VIEW_POSES: u32 = 10;
const VIEW_BOGIES_OFF: u32 = 11;
const VIEW_SEPARATION: u32 = 12;
const VIEW_VEHICLE_EDGES: u32 = 13;
const VIEW_VEHICLE_ORDER: u32 = 14;
const VIEW_COUPLING: u32 = 15;
const VIEW_TRAIL: u32 = 16;
const VIEW_TRAIN_LIMITS: u32 = 17;

struct Cursor<'a> {
    ints: &'a [i32],
    floats: &'a [f64],
    at_int: usize,
    at_float: usize,
}

impl<'a> Cursor<'a> {
    fn int(&mut self) -> i32 {
        let value = self.ints[self.at_int];
        self.at_int += 1;
        value
    }

    fn count(&mut self) -> usize {
        self.int().max(0) as usize
    }

    fn ints(&mut self, length: usize) -> Vec<i32> {
        let out = self.ints[self.at_int..self.at_int + length].to_vec();
        self.at_int += length;
        out
    }

    fn float(&mut self) -> f64 {
        let value = self.floats[self.at_float];
        self.at_float += 1;
        value
    }

    fn floats(&mut self, length: usize) -> Vec<f64> {
        let out = self.floats[self.at_float..self.at_float + length].to_vec();
        self.at_float += length;
        out
    }

    fn chunk_slice<const N: usize>(&mut self, count: usize) -> &'a [[f64; N]] {
        let length = count * N;
        let out = &self.floats[self.at_float..self.at_float + length];
        self.at_float += length;
        out.as_chunks::<N>().0
    }

    fn chunks<const N: usize>(&mut self, count: usize) -> Vec<[f64; N]> {
        self.chunk_slice::<N>(count).to_vec()
    }
}

#[derive(Default)]
struct Host {
    ints: Vec<i32>,
    floats: Vec<f64>,
    railway: Option<Railway>,
    held: Vec<HeldEdge>,
    coupling: [i32; 3],
    trail: Vec<i32>,
}

impl Host {
    fn cursor(&self) -> Cursor<'_> {
        Cursor {
            ints: &self.ints,
            floats: &self.floats,
            at_int: 0,
            at_float: 0,
        }
    }

    fn railway(&mut self) -> &mut Railway {
        self.railway
            .as_mut()
            .expect("the sim module has no railway")
    }

    fn open(
        &mut self,
        edges: usize,
        switches: usize,
        trains: usize,
        vehicles: usize,
        derail: bool,
    ) {
        let mut c = self.cursor();
        let successors = c.count();
        let segments = c.count();
        let track = Track {
            reverse_edge: c.ints(edges),
            successor_start: c.ints(edges + 1),
            successors: c.ints(successors),
            switch_of_edge: c.ints(edges),
            segment_start: c.ints(edges + 1),
            edge_length: c.floats(edges),
            segment_x: c.floats(segments),
            segment_z: c.floats(segments),
            segment_heading: c.floats(segments),
            segment_curvature: c.floats(segments),
            segment_length: c.floats(segments),
            edge_lift: c.floats(edges * LIFT_FLOATS),
            switches,
        };
        let mut railway = Railway::new(track, trains, vehicles, derail);
        railway.set_motion_plugins(
            lug_engine::motion_plugins().expect("the motion plugins match the engine profile"),
        );
        self.railway = Some(railway);
    }

    fn place(&mut self, placements: usize) {
        let edges = self.railway().track.edges();
        let edge_placement = self.ints[..edges].to_vec();
        self.railway().place_on(edge_placement, placements);
    }

    fn obstacles(&mut self) {
        let mut c = self.cursor();
        let primitives = c.count();
        let solids = c.count();
        let models = c.count();
        let parts = c.count();
        let vehicles = c.count();
        let primitive_start = c.ints(primitives + 1);
        let triangle_start = c.ints(solids + 1);
        let body_triangles = c.ints(solids);
        let stud_start = c.ints(solids + 1);
        let stud_primitive: Vec<u32> = c
            .ints(stud_start[solids].max(0) as usize)
            .into_iter()
            .map(|p| p as u32)
            .collect();
        let model_solid = c.ints(models);
        let model_owner = c.ints(models);
        let vehicle_part_start = c.ints(vehicles + 1);
        let vehicle_solid = c.ints(parts);
        let vehicle_rigid = c.ints(parts);
        let primitive_boxes: Vec<Bounds> = c.chunks::<BOX_FLOATS>(primitives);
        let primitive_triangles =
            c.chunk_slice::<TRIANGLE_FLOATS>(primitive_start[primitives].max(0) as usize);
        let boxes: Vec<Bounds> = c.chunks::<BOX_FLOATS>(solids);
        let triangles = c.chunk_slice::<TRIANGLE_FLOATS>(triangle_start[solids].max(0) as usize);
        let stud_frames: &[Matrix] =
            c.chunk_slice::<MATRIX_FLOATS>(stud_start[solids].max(0) as usize);
        let model_matrices: Vec<Matrix> = c.chunks::<MATRIX_FLOATS>(models);
        let model_boxes: Vec<Bounds> = c.chunks::<BOX_FLOATS>(models);
        let vehicle_local: Vec<Matrix> = c.chunks::<MATRIX_FLOATS>(parts);
        let vehicle_lift = c.floats(parts);
        let studs = (0..primitives)
            .map(|p| StudSolid {
                bounds: primitive_boxes[p],
                triangles: primitive_triangles
                    [primitive_start[p] as usize..primitive_start[p + 1] as usize]
                    .to_vec(),
            })
            .collect();
        let mut table = SolidTable::new(PROBE_RAYS, studs);
        for s in 0..solids {
            let from = triangle_start[s] as usize;
            let to = triangle_start[s + 1] as usize;
            let stud_from = stud_start[s] as usize;
            let stud_to = stud_start[s + 1] as usize;
            table.load(
                s,
                PartSolid {
                    bounds: boxes[s],
                    triangles: triangles[from..to].to_vec(),
                    body_triangles: (body_triangles[s].max(0) as usize).min(to - from),
                    stud_frames: stud_frames[stud_from..stud_to].to_vec(),
                    stud_primitive: stud_primitive[stud_from..stud_to].to_vec(),
                },
            );
        }
        let obstacles = Obstacles {
            solids: table,
            model_matrices,
            model_boxes,
            model_solid: model_solid.into_iter().map(|s| s.max(0) as usize).collect(),
            model_owner,
            vehicle_part_start: vehicle_part_start
                .into_iter()
                .map(|s| s.max(0) as usize)
                .collect(),
            vehicle_local,
            vehicle_solid: vehicle_solid
                .into_iter()
                .map(|s| s.max(0) as usize)
                .collect(),
            vehicle_rigid: vehicle_rigid
                .into_iter()
                .map(|s| s.max(0) as usize)
                .collect(),
            vehicle_lift,
            solid_boxes: boxes,
        };
        let railway = self.railway();
        let radius = railway.track.smallest_radius();
        railway.set_clearance(PlayClearance::new(obstacles, radius));
    }

    fn add_train(&mut self, edge: i32, offset: f64, vehicles: usize) -> i32 {
        let mut c = self.cursor();
        let speeds = [c.float(), c.float(), c.float()];
        let length = c.float();
        let axles = c.chunks::<AXLES_PER_VEHICLE>(vehicles);
        let geometry = c.chunks::<GEOMETRY_FIELDS>(vehicles);
        match self
            .railway()
            .add_train(edge, offset, speeds, &axles, &geometry, length)
        {
            Ok(train) => train as i32,
            Err(MotionError::TrackShort) => REFUSED,
            Err(MotionError::PathShort) => PATH_SHORT,
        }
    }

    fn advance(&mut self, train: usize) {
        let mut held = std::mem::take(&mut self.held);
        let mut c = self.cursor();
        let keeper = c.int() == 1;
        let runs_off = c.int() == 1;
        let count = c.count();
        held.clear();
        for _ in 0..count {
            held.push(HeldEdge {
                edge: c.int(),
                switch: c.int(),
                setting: c.int(),
            });
        }
        let clear = c.float();
        let stop_ahead = c.float();
        self.held = held;
        let railway = self
            .railway
            .as_mut()
            .expect("the sim module has no railway");
        std::mem::swap(&mut railway.drive_chain.held, &mut self.held);
        let drive = &mut railway.drive_chain;
        drive.keeper = keeper;
        drive.runs_off_held_end = runs_off;
        drive.clear = clear;
        drive.stop_ahead = stop_ahead;
        railway.advance(train);
    }

    fn view(&mut self, which: u32) -> usize {
        let r = self.railway();
        match which {
            VIEW_SWITCHES => r.state.switch_states.as_mut_ptr() as usize,
            VIEW_EDGE => r.state.train_edge.as_mut_ptr() as usize,
            VIEW_OFFSET => r.state.train_offset.as_mut_ptr() as usize,
            VIEW_SPEED => r.state.train_speed.as_mut_ptr() as usize,
            VIEW_THROTTLE => r.state.train_throttle.as_mut_ptr() as usize,
            VIEW_BODY_LENGTH => r.state.train_body_length.as_mut_ptr() as usize,
            VIEW_BRAKING => r.state.train_braking.as_mut_ptr() as usize,
            VIEW_DERAIL_SPEED => r.state.train_derail_speed.as_mut_ptr() as usize,
            VIEW_BLOCKED_BY => r.state.train_blocked_by.as_mut_ptr() as usize,
            VIEW_PIVOTS => r.pivots.as_mut_ptr() as usize,
            VIEW_POSES => r.poses.as_mut_ptr() as usize,
            VIEW_BOGIES_OFF => r.bogies_off.as_mut_ptr() as usize,
            VIEW_SEPARATION => r.separation.as_mut_ptr() as usize,
            VIEW_VEHICLE_EDGES => r.vehicle_edges.as_mut_ptr() as usize,
            VIEW_VEHICLE_ORDER => r.vehicle_order.as_mut_ptr() as usize,
            VIEW_COUPLING => self.coupling.as_mut_ptr() as usize,
            VIEW_TRAIL => self.trail.as_mut_ptr() as usize,
            VIEW_TRAIN_LIMITS => r.train_limits.as_mut_ptr() as usize,
            _ => 0,
        }
    }
}

thread_local! {
    static HOST: RefCell<Host> = RefCell::new(Host::default());
}

fn with<R>(f: impl FnOnce(&mut Host) -> R) -> R {
    HOST.with_borrow_mut(f)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_protocol() -> u32 {
    PROTOCOL
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_ints(length: usize) -> usize {
    with(|h| {
        if h.ints.len() < length.max(3) {
            h.ints.resize(length.max(3), 0);
        }
        h.ints.as_mut_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_floats(length: usize) -> usize {
    with(|h| {
        if h.floats.len() < length.max(1) {
            h.floats.resize(length.max(1), 0.0);
        }
        h.floats.as_mut_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_open(
    edges: usize,
    switches: usize,
    trains: usize,
    vehicles: usize,
    derail: u32,
) {
    with(|h| h.open(edges, switches, trains, vehicles, derail == 1));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_placements(placements: usize) {
    with(|h| h.place(placements));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_obstacles() {
    with(Host::obstacles);
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_add_train(edge: i32, offset: f64, vehicles: usize) -> i32 {
    with(|h| h.add_train(edge, offset, vehicles))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_max_train_length() -> f64 {
    with(|h| h.railway().max_train_length())
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_view(which: u32) -> usize {
    with(|h| h.view(which))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_throttle(train: usize, speed: f64) {
    with(|h| h.railway().set_throttle(train, speed));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_drive(train: usize, signed: f64) {
    with(|h| h.railway().drive(train, signed));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_top_speed(train: usize) {
    with(|h| h.railway().top_speed(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_cancel_turn(train: usize) {
    with(|h| h.railway().cancel_turn(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_throttle_share(train: usize, share: f64) {
    with(|h| h.railway().set_throttle_share(train, share));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_unblock(train: usize) {
    with(|h| h.railway().unblock(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_turn_pending(train: usize) -> u32 {
    with(|h| u32::from(h.railway().turn_pending(train)))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_reversed(train: usize) -> u32 {
    with(|h| u32::from(h.railway().reversed(train)))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_rerail(train: usize) {
    with(|h| h.railway().rerail(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_reverse(train: usize) -> i32 {
    with(|h| match h.railway().reverse(train) {
        Ok(()) => 1,
        Err(_) => PATH_SHORT,
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_complete_turn(train: usize) -> i32 {
    with(|h| match h.railway().complete_turn(train) {
        Ok(true) => 1,
        Ok(false) => 0,
        Err(_) => PATH_SHORT,
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_solve_body(train: usize) {
    with(|h| h.railway().solve_body(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_advance(train: usize) {
    with(|h| h.advance(train));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_end_tick() -> u32 {
    with(|h| {
        let r = h.railway();
        r.end_tick();
        r.tick
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_poses() {
    with(|h| h.railway().write_poses());
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_hash() -> u32 {
    with(|h| h.railway().state_hash())
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_open_ends(derail: u32) {
    with(|h| h.railway().open_ends_derail = derail == 1);
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_couplers(vehicles: usize) {
    with(|h| {
        let ends = h.ints[..vehicles * 2].as_chunks::<2>().0.to_vec();
        h.railway().set_couplers(ends);
    });
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_coupling(train: usize) -> i32 {
    with(|h| match h.railway().coupling(train) {
        Some((other, ahead, turned)) => {
            h.coupling = [other as i32, i32::from(ahead), i32::from(turned)];
            other as i32
        }
        None => {
            h.coupling = [REFUSED, 0, 0];
            REFUSED
        }
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_couple(train: usize, other: usize) -> u32 {
    with(|h| u32::from(h.railway().couple(train, other)))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_uncouple(train: usize, cut: usize, keep_rear: u32) -> i32 {
    with(|h| {
        h.railway()
            .uncouple(train, cut, keep_rear != 0)
            .map_or(REFUSED, |added| added as i32)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_trail(train: usize) -> usize {
    with(|h| {
        h.trail = h.railway().trail_edges(train);
        h.trail.len()
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_trackside(count: usize) -> u32 {
    with(|h| {
        let models = h
            .cursor()
            .chunks::<{ lug_engine::rolling::motion_plugin::MODEL_FLOATS }>(count);
        u32::from(h.railway().set_trackside_models(&models))
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_trackside_locations() -> usize {
    with(|h| h.railway().trackside_locations().as_ptr() as usize)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_sim_trackside_count() -> usize {
    with(|h| h.railway().trackside_locations().len())
}
