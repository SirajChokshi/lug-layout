use brick_math::trig::{cos, sin};

use crate::gear::{Poser, GEOMETRY_FIELDS, PIVOT_POINT_FLOATS, VEHICLE_POSE_FLOATS};
use crate::motion_plugin::{MotionLimit, MotionPlugin, PathAhead, MODEL_FLOATS};
use crate::play_clearance::PlayClearance;

pub const SIM_TICK_HZ: f64 = 60.0;
pub const SIM_TICK_SECONDS: f64 = 1.0 / SIM_TICK_HZ;
pub const PATH_CAPACITY: usize = 64;
const PATH_MARGIN_EDGES: usize = 2;
pub const AXLES_PER_VEHICLE: usize = 4;
const FRONT_LEAD_AXLE: usize = 0;
const FRONT_TRAIL_AXLE: usize = 1;
const REAR_LEAD_AXLE: usize = 2;
const REAR_TRAIL_AXLE: usize = 3;
pub const NO_EDGE: i32 = -1;
pub const NO_SWITCH: i32 = -1;
pub const NOT_BLOCKED: i32 = 0;
const NOT_SOLVED: i64 = -1;
const CONTACT_BISECTIONS: usize = 9;
const NOBODY: i32 = -1;

#[derive(Default)]
pub struct Track {
    pub edge_length: Vec<f64>,
    pub reverse_edge: Vec<i32>,
    pub successor_start: Vec<i32>,
    pub successors: Vec<i32>,
    pub switch_of_edge: Vec<i32>,
    pub segment_start: Vec<i32>,
    pub segment_x: Vec<f64>,
    pub segment_z: Vec<f64>,
    pub segment_heading: Vec<f64>,
    pub segment_curvature: Vec<f64>,
    pub segment_length: Vec<f64>,
    pub edge_lift: Vec<f64>,
    pub switches: usize,
}

impl Track {
    pub fn edges(&self) -> usize {
        self.edge_length.len()
    }

    pub fn point(&self, edge: usize, s: f64) -> [f64; 2] {
        let first = self.segment_start[edge] as usize;
        let last = self.segment_start[edge + 1] as usize - 1;
        let mut s = s;
        let mut i = first;
        while i < last && s > self.segment_length[i] {
            s -= self.segment_length[i];
            i += 1;
        }
        let (x, z) = (self.segment_x[i], self.segment_z[i]);
        let (h, k) = (self.segment_heading[i], self.segment_curvature[i]);
        let length = self.segment_length[i];
        if s > length && k != 0.0 {
            let end_heading = h + k * length;
            let beyond = s - length;
            return [
                x + (sin(end_heading) - sin(h)) / k + beyond * cos(end_heading),
                z - (cos(end_heading) - cos(h)) / k + beyond * sin(end_heading),
            ];
        }
        if k == 0.0 {
            return [x + s * cos(h), z + s * sin(h)];
        }
        let turned = h + k * s;
        [
            x + (sin(turned) - sin(h)) / k,
            z - (cos(turned) - cos(h)) / k,
        ]
    }

    pub fn lift(&self, edge: usize, s: f64) -> f64 {
        let l = edge * 5;
        let base = self.edge_lift[l];
        let (gx, gz) = (self.edge_lift[l + 1], self.edge_lift[l + 2]);
        if gx == 0.0 && gz == 0.0 {
            return base;
        }
        let [x, z] = self.point(edge, s);
        base + gx * (x - self.edge_lift[l + 3]) + gz * (z - self.edge_lift[l + 4])
    }

    pub fn smallest_radius(&self) -> f64 {
        self.segment_curvature
            .iter()
            .filter(|k| **k != 0.0)
            .fold(f64::INFINITY, |least, k| least.min(1.0 / k.abs()))
    }

    pub fn successor(&self, edge: usize, switches: &[u8]) -> i32 {
        let start = self.successor_start[edge] as usize;
        let count = self.successor_start[edge + 1] as usize - start;
        if count == 0 {
            return NO_EDGE;
        }
        if count == 1 {
            return self.successors[start];
        }
        let switch = self.switch_of_edge[edge] as usize;
        let choice = (switches[switch] as usize).min(count - 1);
        self.successors[start + choice]
    }
}

#[derive(Clone, Copy)]
pub struct Trail {
    pub edges: [i32; PATH_CAPACITY],
    pub top: usize,
    pub count: usize,
    pub edge: i32,
    pub offset: f64,
}

impl Trail {
    fn new(edge: i32, offset: f64) -> Self {
        Self {
            edges: [0; PATH_CAPACITY],
            top: 0,
            count: 0,
            edge,
            offset,
        }
    }

    fn push(&mut self, edge: i32) {
        let top = (self.top + 1) % PATH_CAPACITY;
        self.edges[top] = edge;
        self.top = top;
        self.count = (self.count + 1).min(PATH_CAPACITY);
    }

    fn behind(&self, track: &Track, distance: f64) -> (usize, f64) {
        let mut slot = self.top;
        let mut edge = self.edges[slot];
        let mut offset = self.offset - distance;
        let mut used = 1;
        while offset < 0.0 && used < self.count {
            slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
            edge = self.edges[slot];
            offset += track.edge_length[edge as usize];
            used += 1;
        }
        (edge as usize, offset.max(0.0))
    }
}

pub trait TrailOwner {
    fn point_behind(&self, trail: &Trail, distance: f64) -> [f64; 2];
    fn lift_behind(&self, trail: &Trail, distance: f64) -> f64;
    fn edge_behind(&self, trail: &Trail, distance: f64) -> i32;
}

impl TrailOwner for Track {
    fn point_behind(&self, trail: &Trail, distance: f64) -> [f64; 2] {
        let (edge, s) = trail.behind(self, distance);
        self.point(edge, s)
    }

    fn lift_behind(&self, trail: &Trail, distance: f64) -> f64 {
        let (edge, s) = trail.behind(self, distance);
        self.lift(edge, s)
    }

    fn edge_behind(&self, trail: &Trail, distance: f64) -> i32 {
        trail.behind(self, distance).0 as i32
    }
}

#[derive(Clone, Copy)]
pub struct HeldEdge {
    pub edge: i32,
    pub switch: i32,
    pub setting: i32,
}

pub struct Drive {
    pub clear: f64,
    pub stop_ahead: f64,
    pub keeper: bool,
    pub runs_off_held_end: bool,
    pub held: Vec<HeldEdge>,
}

impl Default for Drive {
    fn default() -> Self {
        Self {
            clear: 0.0,
            stop_ahead: f64::INFINITY,
            keeper: false,
            runs_off_held_end: false,
            held: Vec::with_capacity(PATH_CAPACITY),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Train {
    pub edge: i32,
    pub offset: f64,
    pub speed: f64,
    pub throttle: f64,
    pub body_length: f64,
    pub derail_speed: f64,
    pub blocked_by: i32,
    pub braking: f64,
    max_speed: f64,
    acceleration: f64,
    reversed: bool,
    turn_pending: bool,
    turn_speed: f64,
    coupled_length: f64,
    vehicle_start: usize,
    vehicle_count: usize,
    solved_tick: i64,
    trail: Trail,
    active: bool,
}

pub struct State {
    pub switch_states: Vec<u8>,
    pub train_edge: Vec<i32>,
    pub train_offset: Vec<f64>,
    pub train_speed: Vec<f64>,
    pub train_throttle: Vec<f64>,
    pub train_body_length: Vec<f64>,
    pub train_braking: Vec<f64>,
    pub train_derail_speed: Vec<f64>,
    pub train_blocked_by: Vec<i32>,
}

pub enum MotionError {
    TrackShort,
    PathShort,
}

pub struct Railway {
    pub track: Track,
    pub trains: Vec<Train>,
    train_capacity: usize,
    vehicle_capacity: usize,
    axles: Vec<[f64; AXLES_PER_VEHICLE]>,
    geometry: Vec<[f64; GEOMETRY_FIELDS]>,
    pub state: State,
    poser: Poser,
    pub tick: u32,
    pub open_ends_derail: bool,
    pub drive_chain: Drive,
    max_train_length: f64,
    clearance: Option<PlayClearance>,
    edge_placement: Option<Vec<i32>>,
    placement_train: Vec<i32>,
    placement_tick: Vec<i64>,
    pub separation: [f64; 3],
    pub pivots: Vec<f64>,
    pub poses: Vec<f64>,
    pub bogies_off: Vec<f64>,
    pub vehicle_edges: Vec<i32>,
    upcoming: Vec<HeldEdge>,
    motion_plugins: Option<brick_plugin::Sealed<dyn MotionPlugin>>,
    pub train_limits: Vec<f64>,
    switches_before: Vec<u8>,
    switches_after: Vec<u8>,
    coupler_ends: Vec<[i32; 2]>,
    pub vehicle_order: Vec<i32>,
}

mod shunting;

impl Railway {
    pub fn new(track: Track, trains: usize, vehicles: usize, derail: bool) -> Self {
        let shortest = track
            .edge_length
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        let track_switches = track.switches;
        let state = State {
            switch_states: vec![0; track.switches],
            train_edge: vec![0; trains],
            train_offset: vec![0.0; trains],
            train_speed: vec![0.0; trains],
            train_throttle: vec![0.0; trains],
            train_body_length: vec![0.0; trains],
            train_braking: vec![0.0; trains],
            train_derail_speed: vec![0.0; trains],
            train_blocked_by: vec![0; trains],
        };
        Self {
            track,
            trains: Vec::with_capacity(trains),
            train_capacity: trains,
            vehicle_capacity: vehicles,
            axles: Vec::with_capacity(vehicles),
            geometry: Vec::with_capacity(vehicles),
            state,
            poser: Poser::default(),
            tick: 0,
            open_ends_derail: derail,
            drive_chain: Drive::default(),
            max_train_length: shortest * (PATH_CAPACITY - PATH_MARGIN_EDGES) as f64,
            clearance: None,
            edge_placement: None,
            placement_train: Vec::new(),
            placement_tick: Vec::new(),
            separation: [0.0, f64::INFINITY, 0.0],
            pivots: vec![0.0; vehicles * PIVOT_POINT_FLOATS],
            poses: vec![0.0; vehicles * VEHICLE_POSE_FLOATS],
            bogies_off: vec![0.0; vehicles],
            vehicle_edges: vec![0; vehicles],
            motion_plugins: None,
            train_limits: vec![-1.0; trains],
            switches_before: vec![0; track_switches],
            switches_after: vec![0; track_switches],
            upcoming: Vec::with_capacity(PATH_CAPACITY),
            coupler_ends: Vec::new(),
            vehicle_order: Vec::new(),
        }
    }

    pub fn vehicles(&self) -> usize {
        self.axles.len()
    }

    pub fn room_for(&self, vehicles: usize) -> bool {
        self.trains.len() < self.train_capacity
            && self.axles.len() + vehicles <= self.vehicle_capacity
    }

    pub fn max_train_length(&self) -> f64 {
        self.max_train_length
    }

    pub fn place_on(&mut self, edge_placement: Vec<i32>, placements: usize) {
        self.edge_placement = Some(edge_placement);
        self.placement_train = vec![NOBODY; placements];
        self.placement_tick = vec![-1; placements];
    }

    pub fn set_motion_plugins(&mut self, plugins: brick_plugin::Sealed<dyn MotionPlugin>) {
        self.motion_plugins = Some(plugins);
    }

    pub fn set_trackside_models(&mut self, models: &[[f64; MODEL_FLOATS]]) -> bool {
        let Some(plugins) = self.motion_plugins.as_mut() else {
            return false;
        };
        let mut any = false;
        for plugin in plugins.iter_mut() {
            plugin.set_models(&self.track, models);
            any = true;
        }
        self.train_limits.fill(-1.0);
        any
    }

    pub fn trackside_locations(&self) -> &[f64] {
        self.motion_plugins
            .as_ref()
            .and_then(|plugins| plugins.iter().next())
            .map_or(&[], |plugin| plugin.locations())
    }

    fn motion_limit(&self, t: usize) -> MotionLimit {
        let mut limit = MotionLimit::default();
        let Some(plugins) = self.motion_plugins.as_ref() else {
            return limit;
        };
        let train = &self.trains[t];
        let lookahead = train.max_speed * train.max_speed / (2.0 * train.braking)
            + train.max_speed * SIM_TICK_SECONDS * 2.0
            + 1.0;
        let path = PathAhead {
            track: &self.track,
            switches: &self.state.switch_states,
            drive: &self.drive_chain,
        };
        for plugin in plugins.iter() {
            let next = plugin.limit(&path, train.edge as usize, train.offset, lookahead);
            if next.distance < limit.distance {
                limit = next;
            }
        }
        limit
    }

    pub fn set_clearance(&mut self, clearance: PlayClearance) {
        self.clearance = Some(clearance);
    }

    fn sync_in(&mut self, t: usize) {
        let s = &self.state;
        let train = &mut self.trains[t];
        train.edge = s.train_edge[t];
        train.offset = s.train_offset[t];
        train.speed = s.train_speed[t];
        train.throttle = s.train_throttle[t];
        train.derail_speed = s.train_derail_speed[t];
        train.blocked_by = s.train_blocked_by[t];
        train.trail.edge = train.edge;
        train.trail.offset = train.offset;
    }

    fn sync_out(&mut self, t: usize) {
        let train = self.trains[t];
        let s = &mut self.state;
        s.train_edge[t] = train.edge;
        s.train_offset[t] = train.offset;
        s.train_speed[t] = train.speed;
        s.train_throttle[t] = train.throttle;
        s.train_body_length[t] = train.body_length;
        s.train_braking[t] = train.braking;
        s.train_derail_speed[t] = train.derail_speed;
        s.train_blocked_by[t] = train.blocked_by;
    }

    fn sync_all_in(&mut self) {
        for t in 0..self.trains.len() {
            self.sync_in(t);
        }
    }

    pub fn add_train(
        &mut self,
        edge: i32,
        offset: f64,
        speeds: [f64; 3],
        axles: &[[f64; AXLES_PER_VEHICLE]],
        geometry: &[[f64; GEOMETRY_FIELDS]],
        length: f64,
    ) -> Result<usize, MotionError> {
        let mut behind = [0i32; PATH_CAPACITY];
        let mut used = 0;
        let mut current = self.track.reverse_edge[edge as usize];
        let mut remaining = length - offset;
        behind[used] = current;
        used += 1;
        while remaining > 0.0 {
            let next = self
                .track
                .successor(current as usize, &self.state.switch_states);
            if next == NO_EDGE || used >= PATH_CAPACITY {
                return Err(MotionError::TrackShort);
            }
            current = next;
            behind[used] = current;
            used += 1;
            remaining -= self.track.edge_length[current as usize];
        }
        let mut trail = Trail::new(edge, offset);
        for i in 0..used {
            trail.edges[i] = self.track.reverse_edge[behind[used - 1 - i] as usize];
        }
        trail.top = used - 1;
        trail.count = used;
        let t = self.trains.len();
        let first = self.axles.len();
        self.axles.extend_from_slice(axles);
        self.geometry.extend_from_slice(geometry);
        self.trains.push(Train {
            edge,
            offset,
            speed: 0.0,
            throttle: 0.0,
            body_length: 0.0,
            derail_speed: 0.0,
            blocked_by: NOT_BLOCKED,
            braking: speeds[2],
            max_speed: speeds[0],
            acceleration: speeds[1],
            reversed: false,
            turn_pending: false,
            turn_speed: 0.0,
            coupled_length: length,
            vehicle_start: first,
            vehicle_count: axles.len(),
            solved_tick: NOT_SOLVED,
            trail,
            active: true,
        });
        for v in first..first + axles.len() {
            self.vehicle_order.extend([v as i32, 0, t as i32]);
        }
        self.sync_out(t);
        Ok(t)
    }

    pub fn set_throttle(&mut self, t: usize, speed: f64) {
        self.sync_in(t);
        let train = &mut self.trains[t];
        train.turn_pending = false;
        train.throttle = speed.clamp(0.0, train.max_speed);
        self.sync_out(t);
    }

    pub fn drive(&mut self, t: usize, signed: f64) {
        self.sync_in(t);
        let train = &mut self.trains[t];
        let wanted_backward = signed < 0.0;
        let speed = signed.abs();
        if wanted_backward == train.reversed || speed == 0.0 {
            train.turn_pending = false;
            train.throttle = speed.clamp(0.0, train.max_speed);
        } else {
            train.turn_pending = true;
            train.turn_speed = speed;
            train.throttle = 0.0;
        }
        self.sync_out(t);
    }

    pub fn top_speed(&mut self, t: usize) {
        self.sync_in(t);
        self.trains[t].throttle = self.trains[t].max_speed;
        self.sync_out(t);
    }

    pub fn cancel_turn(&mut self, t: usize) {
        self.trains[t].turn_pending = false;
    }

    pub fn set_throttle_share(&mut self, t: usize, share: f64) {
        let speed = self.trains[t].max_speed * share;
        self.set_throttle(t, speed);
    }

    pub fn unblock(&mut self, t: usize) {
        self.sync_in(t);
        self.trains[t].blocked_by = NOT_BLOCKED;
        self.sync_out(t);
    }

    pub fn turn_pending(&self, t: usize) -> bool {
        self.trains[t].turn_pending
    }

    pub fn reversed(&self, t: usize) -> bool {
        self.trains[t].reversed
    }

    pub fn rerail(&mut self, t: usize) {
        self.sync_in(t);
        let edge = self.trains[t].edge as usize;
        let length = self.track.edge_length[edge];
        let train = &mut self.trains[t];
        train.offset = train.offset.min(length);
        train.trail.offset = train.offset;
        train.speed = 0.0;
        train.throttle = 0.0;
        train.turn_pending = false;
        train.derail_speed = 0.0;
        train.solved_tick = NOT_SOLVED;
        self.sync_out(t);
    }

    pub fn overrun(&self, t: usize) -> f64 {
        let train = &self.trains[t];
        (train.offset - self.track.edge_length[train.edge as usize]).max(0.0)
    }

    fn axle_behind_head(&self, t: usize, vehicle: usize, axle: usize) -> f64 {
        let train = &self.trains[t];
        let at = self.axles[vehicle][axle];
        if train.reversed {
            train.coupled_length - at
        } else {
            at
        }
    }

    fn leading_axle(&self, t: usize) -> f64 {
        let train = self.trains[t];
        if !train.reversed {
            return self.axle_behind_head(t, train.vehicle_start, FRONT_LEAD_AXLE);
        }
        let last = train.vehicle_start + train.vehicle_count - 1;
        self.axle_behind_head(t, last, REAR_TRAIL_AXLE)
    }

    fn bogies_off_track(&self, vehicle: usize, t: usize) -> f64 {
        let overrun = self.overrun(t);
        if overrun == 0.0 {
            return 0.0;
        }
        let reversed = self.trains[t].reversed;
        let front = self.axle_behind_head(
            t,
            vehicle,
            if reversed {
                FRONT_TRAIL_AXLE
            } else {
                FRONT_LEAD_AXLE
            },
        );
        let rear = self.axle_behind_head(
            t,
            vehicle,
            if reversed {
                REAR_LEAD_AXLE
            } else {
                REAR_TRAIL_AXLE
            },
        );
        f64::from(u8::from(front <= overrun)) + f64::from(u8::from(rear <= overrun))
    }

    pub fn solve_body(&mut self, t: usize) {
        self.sync_in(t);
        if self.trains[t].solved_tick != i64::from(self.tick) {
            self.pose_train(t, false, false);
        }
        self.sync_out(t);
    }

    fn pose_train(&mut self, t: usize, pivots: bool, poses: bool) {
        let train = self.trains[t];
        let length = self.poser.write_train(
            &self.track,
            &train.trail,
            train.reversed,
            &self.geometry,
            train.vehicle_start,
            train.vehicle_count,
            if pivots {
                Some(&mut self.pivots[..])
            } else {
                None
            },
            if poses {
                Some(&mut self.poses[..])
            } else {
                None
            },
            if poses {
                Some(&mut self.vehicle_edges[..])
            } else {
                None
            },
        );
        self.trains[t].body_length = length;
        self.trains[t].solved_tick = i64::from(self.tick);
    }

    pub fn write_poses(&mut self) {
        self.sync_all_in();
        for t in 0..self.trains.len() {
            if !self.trains[t].active {
                continue;
            }
            self.pose_train(t, true, true);
            self.sync_out(t);
            let train = self.trains[t];
            for v in train.vehicle_start..train.vehicle_start + train.vehicle_count {
                self.bogies_off[v] = self.bogies_off_track(v, t);
            }
        }
    }

    pub fn reverse(&mut self, t: usize) -> Result<(), MotionError> {
        self.sync_in(t);
        self.pose_train(t, false, false);
        let train = self.trains[t];
        let length = train.body_length;
        let mut slot = train.trail.top;
        let mut remaining = length - train.offset;
        let mut used = 1;
        while remaining > 0.0 && used < train.trail.count {
            slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
            remaining -= self.track.edge_length[train.trail.edges[slot] as usize];
            used += 1;
        }
        if remaining > 0.0 {
            return Err(MotionError::PathShort);
        }
        let tail_edge = train.trail.edges[slot];
        let tail_offset = -remaining;
        let mut reversed_path = [0i32; PATH_CAPACITY];
        let mut read = train.trail.top;
        for slot in reversed_path.iter_mut().take(used) {
            *slot = self.track.reverse_edge[train.trail.edges[read] as usize];
            read = (read + PATH_CAPACITY - 1) % PATH_CAPACITY;
        }
        let new_edge = self.track.reverse_edge[tail_edge as usize];
        let new_offset = self.track.edge_length[tail_edge as usize] - tail_offset;
        let train = &mut self.trains[t];
        train.trail.edges[..used].copy_from_slice(&reversed_path[..used]);
        train.trail.top = used - 1;
        train.trail.count = used;
        train.edge = new_edge;
        train.offset = new_offset;
        train.trail.edge = new_edge;
        train.trail.offset = new_offset;
        train.reversed = !train.reversed;
        train.solved_tick = NOT_SOLVED;
        self.sync_out(t);
        Ok(())
    }

    pub fn complete_turn(&mut self, t: usize) -> Result<bool, MotionError> {
        self.sync_in(t);
        let train = self.trains[t];
        if train.speed != 0.0 || train.derail_speed > 0.0 {
            return Ok(false);
        }
        self.reverse(t)?;
        self.sync_in(t);
        let train = &mut self.trains[t];
        train.turn_pending = false;
        train.throttle = train.turn_speed.clamp(0.0, train.max_speed);
        self.sync_out(t);
        Ok(true)
    }

    fn free_clear_ahead(&self, t: usize, speed: f64, braking: f64) -> f64 {
        if self.open_ends_derail {
            return f64::INFINITY;
        }
        let limit = (speed * speed) / (2.0 * braking) + speed * SIM_TICK_SECONDS;
        let train = &self.trains[t];
        let mut edge = train.edge as usize;
        let mut clear = self.track.edge_length[edge] - train.offset;
        let mut looked = 0;
        while clear < limit || (clear <= 0.0 && looked < self.track.edges()) {
            looked += 1;
            let next = self.track.successor(edge, &self.state.switch_states);
            if next == NO_EDGE {
                return clear;
            }
            edge = next as usize;
            clear += self.track.edge_length[edge];
        }
        clear
    }

    fn move_train(&mut self, t: usize, crossed: &mut usize) {
        let train = self.trains[t];
        if train.derail_speed > 0.0 {
            let speed = (train.speed - train.braking * SIM_TICK_SECONDS).max(0.0);
            let train = &mut self.trains[t];
            train.speed = speed;
            train.offset += speed * SIM_TICK_SECONDS;
            train.trail.offset = train.offset;
            return;
        }
        let mut speed = train.speed;
        let keeper = self.drive_chain.keeper;
        let limit = self.motion_limit(t);
        let stop_ahead = self.drive_chain.stop_ahead.min(limit.distance);
        let clear = if keeper {
            if self.drive_chain.runs_off_held_end {
                f64::INFINITY
            } else {
                self.drive_chain.clear
            }
        } else {
            self.free_clear_ahead(t, speed, train.braking)
        }
        .min(stop_ahead);
        let stop_cap = (2.0 * train.braking * clear).sqrt();
        let target = train.throttle.min(stop_cap);
        if speed < target {
            speed = target.min(speed + train.acceleration * SIM_TICK_SECONDS);
        } else {
            speed = target.max(speed - train.braking * SIM_TICK_SECONDS);
        }
        let mut edge = train.edge;
        let travel = speed * SIM_TICK_SECONDS;
        let mut offset = train.offset
            + if (keeper || stop_ahead.is_finite()) && travel > clear {
                clear
            } else {
                travel
            };
        let mut length = self.track.edge_length[edge as usize];
        let mut trail = train.trail;
        let mut derail = None;
        self.upcoming.clear();
        *crossed = 0;
        while offset > length {
            let next = if keeper {
                if *crossed < self.drive_chain.held.len() {
                    let held = self.drive_chain.held[*crossed];
                    if held.switch != NO_SWITCH {
                        self.state.switch_states[held.switch as usize] = held.setting as u8;
                    }
                    held.edge
                } else {
                    NO_EDGE
                }
            } else {
                self.track
                    .successor(edge as usize, &self.state.switch_states)
            };
            if next == NO_EDGE {
                if self.open_ends_derail
                    && self
                        .track
                        .successor(edge as usize, &self.state.switch_states)
                        == NO_EDGE
                {
                    if offset - length >= self.leading_axle(t) {
                        derail = Some(speed);
                    }
                    break;
                }
                offset = length;
                speed = 0.0;
                break;
            }
            self.upcoming.push(HeldEdge {
                edge: next,
                switch: NO_SWITCH,
                setting: 0,
            });
            *crossed += 1;
            offset -= length;
            edge = next;
            length = self.track.edge_length[edge as usize];
            trail.push(edge);
        }
        let reached_limit =
            limit.distance.is_finite() && travel >= limit.distance && clear <= limit.distance;
        if reached_limit {
            speed = 0.0;
        }
        self.train_limits[t] = if reached_limit {
            f64::from(limit.index)
        } else {
            -1.0
        };
        let train = &mut self.trains[t];
        trail.edge = edge;
        trail.offset = offset;
        train.trail = trail;
        train.edge = edge;
        train.offset = offset;
        train.speed = speed;
        if let Some(speed) = derail {
            train.derail_speed = speed;
            train.throttle = 0.0;
            train.turn_pending = false;
        }
    }

    fn place_along(&mut self, t: usize, start: Trail, distance: f64) {
        let mut trail = start;
        let mut edge = start.edge;
        let mut offset = start.offset + distance;
        let mut k = 0;
        while offset > self.track.edge_length[edge as usize] && k < self.upcoming.len() {
            offset -= self.track.edge_length[edge as usize];
            edge = self.upcoming[k].edge;
            k += 1;
            trail.push(edge);
        }
        trail.edge = edge;
        trail.offset = offset;
        let train = &mut self.trains[t];
        train.trail = trail;
        train.edge = edge;
        train.offset = offset;
        train.solved_tick = NOT_SOLVED;
    }

    fn owner_met(&mut self, t: usize) -> i32 {
        self.pose_train(t, false, true);
        let train = self.trains[t];
        match self.clearance.as_mut() {
            Some(clearance) => {
                clearance.first_owner_met(&self.poses, train.vehicle_start, train.vehicle_count)
            }
            None => NOBODY,
        }
    }

    pub fn advance(&mut self, t: usize) {
        self.sync_in(t);
        let before = self.trains[t];
        let mut crossed = 0;
        if self.clearance.is_none() || before.derail_speed > 0.0 {
            self.move_train(t, &mut crossed);
            self.sync_out(t);
            return;
        }
        self.switches_before
            .copy_from_slice(&self.state.switch_states);
        self.move_train(t, &mut crossed);
        let after = self.trains[t];
        if (after.edge == before.edge && after.offset == before.offset) || after.derail_speed > 0.0
        {
            self.sync_out(t);
            return;
        }
        let total = travelled(
            &self.track,
            &before.trail,
            &after.trail,
            &self.upcoming[..crossed],
        );
        self.place_along(t, before.trail, 0.0);
        let mut clear_at = 0.0;
        let inside = self.owner_met(t);
        let mut hit: Option<(f64, i32)> = (inside != NOBODY).then_some((0.0, inside));
        self.switches_after
            .copy_from_slice(&self.state.switch_states);
        while hit.is_none() {
            let step = self.safe_step(t);
            let next = (clear_at + step).min(total);
            self.place_along(t, before.trail, next);
            let owner = self.owner_met(t);
            if owner != NOBODY {
                hit = Some((next, owner));
                break;
            }
            clear_at = next;
            if next >= total {
                break;
            }
        }
        match hit {
            None => {
                self.trains[t] = after;
                self.trains[t].blocked_by = NOT_BLOCKED;
                self.trains[t].solved_tick = NOT_SOLVED;
            }
            Some((mut high, owner)) => {
                let mut low = clear_at;
                for _ in 0..CONTACT_BISECTIONS {
                    let mid = (low + high) / 2.0;
                    self.place_along(t, before.trail, mid);
                    if self.owner_met(t) == NOBODY {
                        low = mid;
                    } else {
                        high = mid;
                    }
                }
                self.restore_switches(before.trail, low);
                self.place_along(t, before.trail, low);
                let train = &mut self.trains[t];
                train.speed = 0.0;
                train.throttle = 0.0;
                train.turn_pending = false;
                train.solved_tick = NOT_SOLVED;
                train.blocked_by = owner + 1;
            }
        }
        self.sync_out(t);
    }

    fn restore_switches(&mut self, start: Trail, distance: f64) {
        self.state
            .switch_states
            .copy_from_slice(&self.switches_before);
        let mut edge = start.edge;
        let mut offset = start.offset + distance;
        let mut k = 0;
        while offset > self.track.edge_length[edge as usize] && k < self.drive_chain.held.len() {
            offset -= self.track.edge_length[edge as usize];
            let held = self.drive_chain.held[k];
            if held.switch != NO_SWITCH {
                self.state.switch_states[held.switch as usize] = held.setting as u8;
            }
            edge = held.edge;
            k += 1;
        }
        if !self.drive_chain.keeper {
            self.state
                .switch_states
                .copy_from_slice(&self.switches_after);
        }
    }

    fn safe_step(&mut self, t: usize) -> f64 {
        self.pose_train(t, false, true);
        let train = self.trains[t];
        match self.clearance.as_mut() {
            Some(clearance) => {
                clearance.safe_travel(&self.poses, train.vehicle_start, train.vehicle_count)
            }
            None => f64::INFINITY,
        }
    }

    pub fn end_tick(&mut self) {
        self.tick += 1;
        if self.edge_placement.is_some() {
            self.measure_separation();
        }
    }

    fn measure_separation(&mut self) {
        let Some(edges) = self.edge_placement.take() else {
            return;
        };
        self.sync_all_in();
        for t in 0..self.trains.len() {
            if !self.trains[t].active {
                continue;
            }
            self.pose_train(t, true, false);
            self.sync_out(t);
        }
        let tick = i64::from(self.tick);
        let mut shared = false;
        for t in 0..self.trains.len() {
            let train = self.trains[t];
            if !self.trains[t].active {
                continue;
            }
            let mut slot = train.trail.top;
            let mut covered = train.offset;
            let mut used = 1;
            shared |= self.mark_piece(edges[train.trail.edges[slot] as usize], t as i32, tick);
            while covered < train.body_length && used < train.trail.count {
                slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
                let edge = train.trail.edges[slot] as usize;
                shared |= self.mark_piece(edges[edge], t as i32, tick);
                covered += self.track.edge_length[edge];
                used += 1;
            }
        }
        if shared {
            self.separation[0] += 1.0;
        }
        let mut nearest = f64::INFINITY;
        for a in 0..self.trains.len() {
            for b in a + 1..self.trains.len() {
                let ta = self.trains[a];
                let tb = self.trains[b];
                for pa in ta.vehicle_start..ta.vehicle_start + ta.vehicle_count {
                    for pb in tb.vehicle_start..tb.vehicle_start + tb.vehicle_count {
                        for ia in 0..2 {
                            for ib in 0..2 {
                                let oa = pa * PIVOT_POINT_FLOATS + ia * 2;
                                let ob = pb * PIVOT_POINT_FLOATS + ib * 2;
                                let dx = self.pivots[ob] - self.pivots[oa];
                                let dz = self.pivots[ob + 1] - self.pivots[oa + 1];
                                nearest = nearest.min(dx * dx + dz * dz);
                            }
                        }
                    }
                }
            }
        }
        let nearest = nearest.sqrt();
        if nearest < self.separation[1] {
            self.separation[1] = nearest;
        }
        self.separation[2] += 1.0;
        self.edge_placement = Some(edges);
    }

    fn mark_piece(&mut self, placement: i32, train: i32, tick: i64) -> bool {
        let p = placement as usize;
        let shared = self.placement_tick[p] == tick && self.placement_train[p] != train;
        self.placement_tick[p] = tick;
        self.placement_train[p] = train;
        shared
    }

    pub fn state_hash(&mut self) -> u32 {
        self.sync_all_in();
        let mut hash = 0x811c_9dc5_u32;
        hash = mix(hash, self.tick);
        for train in &self.trains {
            hash = mix(hash, train.edge as u32);
            hash = mix_float(hash, train.offset);
            hash = mix_float(hash, train.speed);
            hash = mix_float(hash, train.throttle);
            hash = mix(hash, u32::from(train.reversed));
            hash = mix(hash, u32::from(train.turn_pending));
            hash = mix_float(hash, train.turn_speed);
            hash = mix_float(hash, train.derail_speed);
            hash = mix(hash, train.trail.count as u32);
            let mut slot = train.trail.top;
            for _ in 0..train.trail.count {
                hash = mix(hash, train.trail.edges[slot] as u32);
                slot = (slot + PATH_CAPACITY - 1) % PATH_CAPACITY;
            }
        }
        for &s in &self.state.switch_states {
            hash = mix(hash, u32::from(s));
        }
        hash
    }
}

fn travelled(track: &Track, start: &Trail, end: &Trail, crossed: &[HeldEdge]) -> f64 {
    let mut total = track.edge_length[start.edge as usize] - start.offset;
    if crossed.is_empty() {
        return end.offset - start.offset;
    }
    for held in &crossed[..crossed.len() - 1] {
        total += track.edge_length[held.edge as usize];
    }
    total + end.offset
}

fn mix(hash: u32, word: u32) -> u32 {
    (hash ^ word).wrapping_mul(0x0100_0193)
}

fn mix_float(hash: u32, value: f64) -> u32 {
    let bits = value.to_bits();
    mix(mix(hash, bits as u32), (bits >> 32) as u32)
}
