use brick_math::trig::{atan, atan2, cos, sin};

use crate::motion::{Trail, TrailOwner};

pub const VEHICLE_POSE_FLOATS: usize = 15;
pub const PIVOT_POINT_FLOATS: usize = 4;
pub const GEOMETRY_FIELDS: usize = 19;
const VEHICLE_LIFT_START: usize = 9;
const RIGID_POSE_FLOATS: usize = 3;
const RIGID_LIFT_FLOATS: usize = 2;
const G_PIVOT_X: usize = 0;
const G_PIVOT_Z: usize = 1;
const G_LEAD: usize = 2;
const G_TRAIL: usize = 3;
const G_AXLE_Z: usize = 4;
const G_PIVOTS: usize = 5;
const GUIDE_FIELDS: usize = 6;
const C_X: usize = 0;
const C_Z: usize = 1;
const C_MOUNT: usize = 2;
const COUPLER_FIELDS: usize = 3;
const FRONT_GUIDE: usize = 0;
const REAR_GUIDE: usize = GUIDE_FIELDS;
const FRONT_COUPLER: usize = 2 * GUIDE_FIELDS;
const REAR_COUPLER: usize = FRONT_COUPLER + COUPLER_FIELDS;
const COUPLED: usize = REAR_COUPLER + COUPLER_FIELDS;
const MOUNT_BODY: f64 = 0.0;
const MOUNT_FRONT: f64 = 1.0;
const MOUNT_REAR: f64 = 2.0;
const NEWTON_ITERATIONS: usize = 12;
const NEWTON_TOLERANCE_LDU: f64 = 1e-10;
const CHORD_SLOPE_FACTOR: f64 = 3.0;
const HALF: f64 = 0.5;

type Point2 = [f64; 2];

#[derive(Clone, Copy, Debug, Default)]
struct GuideSample {
    lead_at: f64,
    trail_at: f64,
    chord: f64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Rig {
    front_pivot: Point2,
    rear_pivot: Point2,
    body: Point2,
    front_bogie_yaw: f64,
    rear_bogie_yaw: f64,
    body_yaw: f64,
    front_coupler: Point2,
    rear_coupler: Point2,
    front_coupler_yaw: f64,
    rear_coupler_yaw: f64,
    guides: [GuideSample; 2],
    guide_lifts: [[f64; 2]; 2],
    body_lift: [f64; 2],
}

pub struct Poser {
    geometry: [f64; GEOMETRY_FIELDS],
    rig: Rig,
    half_ratio: [f64; 2],
    ahead: [f64; 3],
    ahead_coupled: bool,
    front_coupler_distance: f64,
    guide_spread: f64,
    joint: usize,
    joint_distance: f64,
}

impl Default for Poser {
    fn default() -> Self {
        Self {
            geometry: [0.0; GEOMETRY_FIELDS],
            rig: Rig::default(),
            half_ratio: [HALF, HALF],
            ahead: [0.0; 3],
            ahead_coupled: false,
            front_coupler_distance: 0.0,
            guide_spread: 0.0,
            joint: 0,
            joint_distance: 0.0,
        }
    }
}

fn length(dx: f64, dz: f64) -> f64 {
    (dx * dx + dz * dz).sqrt()
}

pub fn vehicle_length(geometry: &[f64; GEOMETRY_FIELDS]) -> f64 {
    geometry[FRONT_COUPLER + C_X] - geometry[REAR_COUPLER + C_X]
}

pub fn turned_geometry(geometry: &[f64; GEOMETRY_FIELDS]) -> [f64; GEOMETRY_FIELDS] {
    let mut poser = Poser::default();
    poser.load(geometry, true);
    poser.geometry
}

impl Poser {
    fn load(&mut self, source: &[f64], mirrored: bool) {
        let sign = if mirrored { -1.0 } else { 1.0 };
        let g = &mut self.geometry;
        for side in 0..2 {
            let from = if mirrored { 1 - side } else { side } * GUIDE_FIELDS;
            let to = side * GUIDE_FIELDS;
            g[to + G_PIVOT_X] = sign * source[from + G_PIVOT_X];
            g[to + G_PIVOT_Z] = sign * source[from + G_PIVOT_Z];
            g[to + G_LEAD] = sign * source[from + if mirrored { G_TRAIL } else { G_LEAD }];
            g[to + G_TRAIL] = sign * source[from + if mirrored { G_LEAD } else { G_TRAIL }];
            g[to + G_AXLE_Z] = sign * source[from + G_AXLE_Z];
            g[to + G_PIVOTS] = source[from + G_PIVOTS];
        }
        for end in 0..2 {
            let from = FRONT_COUPLER + if mirrored { 1 - end } else { end } * COUPLER_FIELDS;
            let to = FRONT_COUPLER + end * COUPLER_FIELDS;
            let mount = source[from + C_MOUNT];
            g[to + C_X] = sign * source[from + C_X];
            g[to + C_Z] = sign * source[from + C_Z];
            g[to + C_MOUNT] = if mirrored && mount != MOUNT_BODY {
                MOUNT_FRONT + MOUNT_REAR - mount
            } else {
                mount
            };
        }
        g[COUPLED] = source[COUPLED];
    }

    #[allow(clippy::too_many_arguments)]
    pub fn write_train<T: TrailOwner>(
        &mut self,
        owner: &T,
        trail: &Trail,
        mirrored: bool,
        geometry: &[[f64; GEOMETRY_FIELDS]],
        first: usize,
        count: usize,
        pivots: Option<&mut [f64]>,
        poses: Option<&mut [f64]>,
        edges: Option<&mut [i32]>,
    ) -> f64 {
        let mut pivots = pivots;
        let mut poses = poses;
        let mut edges = edges;
        self.front_coupler_distance = 0.0;
        for k in 0..count {
            let v = if mirrored {
                first + count - 1 - k
            } else {
                first + k
            };
            self.load(&geometry[v], mirrored);
            let coupled = self.geometry[COUPLED] == 1.0;
            if k > 0 && coupled && self.ahead_coupled {
                self.couple_behind(owner, trail);
            } else {
                self.pose(owner, trail);
            }
            if k == self.joint {
                self.joint_distance = self.front_coupler_distance;
            }
            if poses.is_some() {
                self.lift(owner, trail);
            }
            if let Some(edges) = edges.as_deref_mut() {
                let [front, rear] = self.rig.guides;
                edges[v] = owner.edge_behind(trail, (front.lead_at + rear.trail_at) / 2.0);
            }
            self.emit(v, mirrored, pivots.as_deref_mut(), poses.as_deref_mut());
            self.ahead = [
                self.rig.rear_coupler[0],
                self.rig.rear_coupler[1],
                self.rig.rear_coupler_yaw,
            ];
            self.ahead_coupled = coupled;
            self.front_coupler_distance +=
                self.geometry[FRONT_COUPLER + C_X] - self.geometry[REAR_COUPLER + C_X];
        }
        self.front_coupler_distance
    }

    pub fn distance_to_vehicle<T: TrailOwner>(
        &mut self,
        owner: &T,
        trail: &Trail,
        geometry: &[[f64; GEOMETRY_FIELDS]],
        first: usize,
        cut: usize,
    ) -> f64 {
        self.joint = cut;
        self.write_train(
            owner,
            trail,
            false,
            geometry,
            first,
            cut + 1,
            None,
            None,
            None,
        );
        self.joint_distance
    }

    fn emit(
        &self,
        v: usize,
        mirrored: bool,
        pivots: Option<&mut [f64]>,
        poses: Option<&mut [f64]>,
    ) {
        let r = &self.rig;
        let (own_front, own_rear) = if mirrored {
            (r.rear_pivot, r.front_pivot)
        } else {
            (r.front_pivot, r.rear_pivot)
        };
        if let Some(out) = pivots {
            let o = v * PIVOT_POINT_FLOATS;
            out[o] = own_front[0];
            out[o + 1] = own_front[1];
            out[o + 2] = own_rear[0];
            out[o + 3] = own_rear[1];
        }
        let Some(out) = poses else {
            return;
        };
        let o = v * VEHICLE_POSE_FLOATS;
        let turn = if mirrored { core::f64::consts::PI } else { 0.0 };
        let (own_front_yaw, own_rear_yaw) = if mirrored {
            (r.rear_bogie_yaw, r.front_bogie_yaw)
        } else {
            (r.front_bogie_yaw, r.rear_bogie_yaw)
        };
        out[o] = r.body[0];
        out[o + 1] = r.body[1];
        out[o + 2] = r.body_yaw + turn;
        let front = o + RIGID_POSE_FLOATS;
        let rear = o + 2 * RIGID_POSE_FLOATS;
        out[front] = own_front[0];
        out[front + 1] = own_front[1];
        out[front + 2] = own_front_yaw + turn;
        out[rear] = own_rear[0];
        out[rear + 1] = own_rear[1];
        out[rear + 2] = own_rear_yaw + turn;
        let pitch_sign = if mirrored { -1.0 } else { 1.0 };
        let (own_front_lift, own_rear_lift) = if mirrored { (1, 0) } else { (0, 1) };
        let lifts = o + VEHICLE_LIFT_START;
        out[lifts] = r.body_lift[0];
        out[lifts + 1] = pitch_sign * r.body_lift[1];
        out[lifts + 2] = r.guide_lifts[own_front_lift][0];
        out[lifts + 3] = pitch_sign * r.guide_lifts[own_front_lift][1];
        out[lifts + 4] = r.guide_lifts[own_rear_lift][0];
        out[lifts + 5] = pitch_sign * r.guide_lifts[own_rear_lift][1];
    }

    fn lift<T: TrailOwner>(&mut self, owner: &T, trail: &Trail) {
        let g = self.geometry;
        for side in 0..2 {
            let at = side * GUIDE_FIELDS;
            let sample = self.rig.guides[side];
            if g[at + G_PIVOTS] == 0.0 {
                self.rig.guide_lifts[side][0] = owner.lift_behind(trail, sample.lead_at);
                continue;
            }
            let lead = owner.lift_behind(trail, sample.lead_at);
            let trail_lift = owner.lift_behind(trail, sample.trail_at);
            let slope = if sample.chord == 0.0 {
                0.0
            } else {
                (lead - trail_lift) / sample.chord
            };
            let u = g[at + G_PIVOT_X] - (g[at + G_LEAD] + g[at + G_TRAIL]) / 2.0;
            self.rig.guide_lifts[side] = [(lead + trail_lift) / 2.0 + slope * u, atan(slope)];
        }
        let front = self.rig.guide_lifts[0][0];
        let rear = self.rig.guide_lifts[1][0];
        let apart_x = self.rig.front_pivot[0] - self.rig.rear_pivot[0];
        let apart_z = self.rig.front_pivot[1] - self.rig.rear_pivot[1];
        let spacing = length(apart_x, apart_z);
        let slope = if spacing == 0.0 {
            0.0
        } else {
            (front - rear) / spacing
        };
        let mid_x = (g[FRONT_GUIDE + G_PIVOT_X] + g[REAR_GUIDE + G_PIVOT_X]) / 2.0;
        self.rig.body_lift = [(front + rear) / 2.0 - mid_x * slope, atan(slope)];
        for side in 0..2 {
            if g[side * GUIDE_FIELDS + G_PIVOTS] == 0.0 {
                self.rig.guide_lifts[side][1] = self.rig.body_lift[1];
            }
        }
    }

    fn couple_behind<T: TrailOwner>(&mut self, owner: &T, trail: &Trail) {
        let nominal = self.front_coupler_distance;
        let mut shift = 0.0;
        for _ in 0..NEWTON_ITERATIONS {
            self.front_coupler_distance = nominal + shift;
            self.pose(owner, trail);
            let front_yaw = self.rig.front_coupler_yaw;
            let rear_yaw = self.ahead[2];
            let nx = cos(front_yaw) - cos(rear_yaw);
            let nz = sin(front_yaw) - sin(rear_yaw);
            let gap = ((self.ahead[0] - self.rig.front_coupler[0]) * nx
                + (self.ahead[1] - self.rig.front_coupler[1]) * nz)
                / length(nx, nz);
            if gap.abs() < NEWTON_TOLERANCE_LDU {
                return;
            }
            shift -= gap;
        }
        self.front_coupler_distance = nominal + shift;
        self.pose(owner, trail);
    }

    fn pose<T: TrailOwner>(&mut self, owner: &T, trail: &Trail) {
        let g = self.geometry;
        self.guide_spread = 0.0;
        if g[COUPLED] == 1.0 {
            self.spread_guides(owner, trail);
        } else {
            self.guide(owner, trail, 0, 0.0);
            self.guide(owner, trail, 1, 0.0);
        }
        let [fx, fz] = self.rig.front_pivot;
        let [rx, rz] = self.rig.rear_pivot;
        let yaw = atan2(fz - rz, fx - rx);
        let (c, s) = (cos(yaw), sin(yaw));
        let mid_x = (g[FRONT_GUIDE + G_PIVOT_X] + g[REAR_GUIDE + G_PIVOT_X]) / 2.0;
        let mid_z = (g[FRONT_GUIDE + G_PIVOT_Z] + g[REAR_GUIDE + G_PIVOT_Z]) / 2.0;
        self.rig.body_yaw = yaw;
        self.rig.body = [
            (fx + rx) / 2.0 - (mid_x * c - mid_z * s),
            (fz + rz) / 2.0 - (mid_x * s + mid_z * c),
        ];
        if g[FRONT_GUIDE + G_PIVOTS] == 0.0 {
            self.rig.front_bogie_yaw = yaw;
        }
        if g[REAR_GUIDE + G_PIVOTS] == 0.0 {
            self.rig.rear_bogie_yaw = yaw;
        }
        let (point, angle) = self.coupler(FRONT_COUPLER, 0.0);
        self.rig.front_coupler = point;
        self.rig.front_coupler_yaw = angle;
        let (point, angle) = self.coupler(REAR_COUPLER, core::f64::consts::PI);
        self.rig.rear_coupler = point;
        self.rig.rear_coupler_yaw = angle;
    }

    fn spread_guides<T: TrailOwner>(&mut self, owner: &T, trail: &Trail) {
        let g = self.geometry;
        let span_x = g[FRONT_GUIDE + G_PIVOT_X] - g[REAR_GUIDE + G_PIVOT_X];
        let span_z = g[FRONT_GUIDE + G_PIVOT_Z] - g[REAR_GUIDE + G_PIVOT_Z];
        let spacing = length(span_x, span_z);
        for _ in 0..NEWTON_ITERATIONS {
            self.guide(owner, trail, 0, -0.5);
            self.guide(owner, trail, 1, 0.5);
            let apart_x = self.rig.front_pivot[0] - self.rig.rear_pivot[0];
            let apart_z = self.rig.front_pivot[1] - self.rig.rear_pivot[1];
            let error = length(apart_x, apart_z) - spacing;
            if error.abs() < NEWTON_TOLERANCE_LDU {
                return;
            }
            self.guide_spread -= error;
        }
        self.guide(owner, trail, 0, -0.5);
        self.guide(owner, trail, 1, 0.5);
    }

    fn guide<T: TrailOwner>(&mut self, owner: &T, trail: &Trail, side: usize, spread: f64) {
        let g = self.geometry;
        let at = side * GUIDE_FIELDS;
        let front = self.front_coupler_distance + g[FRONT_COUPLER + C_X];
        let spread_shift = spread * self.guide_spread;
        let pivot_x = g[at + G_PIVOT_X];
        let (pivot, yaw) = if g[at + G_PIVOTS] == 0.0 {
            let behind = front - pivot_x + spread_shift;
            self.rig.guides[side].lead_at = behind;
            self.rig.guides[side].trail_at = behind;
            (owner.point_behind(trail, behind), None)
        } else {
            let lead = g[at + G_LEAD];
            let trail_axle = g[at + G_TRAIL];
            let [a, b] = self.axles_about(
                owner,
                trail,
                front - (lead + trail_axle) / 2.0 + spread_shift,
                lead - trail_axle,
                side,
            );
            self.rig.guides[side].chord = length(a[0] - b[0], a[1] - b[1]);
            let yaw = atan2(a[1] - b[1], a[0] - b[0]);
            let u = pivot_x - (lead + trail_axle) / 2.0;
            let w = pivot_x_z(&g, at);
            let pivot = [
                (a[0] + b[0]) / 2.0 + u * cos(yaw) - w * sin(yaw),
                (a[1] + b[1]) / 2.0 + u * sin(yaw) + w * cos(yaw),
            ];
            (pivot, Some(yaw))
        };
        if side == 0 {
            self.rig.front_pivot = pivot;
            if let Some(yaw) = yaw {
                self.rig.front_bogie_yaw = yaw;
            }
        } else {
            self.rig.rear_pivot = pivot;
            if let Some(yaw) = yaw {
                self.rig.rear_bogie_yaw = yaw;
            }
        }
    }

    fn axles_about<T: TrailOwner>(
        &mut self,
        owner: &T,
        trail: &Trail,
        middle: f64,
        spacing: f64,
        side: usize,
    ) -> [Point2; 2] {
        let mut half = spacing * self.half_ratio[side];
        let mut points = [[0.0; 2]; 2];
        for _ in 0..NEWTON_ITERATIONS {
            self.rig.guides[side].lead_at = middle - half;
            self.rig.guides[side].trail_at = middle + half;
            points = [
                owner.point_behind(trail, middle - half),
                owner.point_behind(trail, middle + half),
            ];
            let chord = length(points[0][0] - points[1][0], points[0][1] - points[1][1]);
            let error = spacing - chord;
            if error.abs() < NEWTON_TOLERANCE_LDU {
                if spacing > 0.0 {
                    self.half_ratio[side] = half / spacing;
                }
                return points;
            }
            let arc = 2.0 * half;
            half += error / (2.0 * (1.0 - (CHORD_SLOPE_FACTOR * (arc - chord)) / arc));
        }
        points
    }

    fn coupler(&self, at: usize, facing: f64) -> (Point2, f64) {
        let g = &self.geometry;
        let r = &self.rig;
        let x = g[at + C_X];
        let z = g[at + C_Z];
        let mount = g[at + C_MOUNT];
        if mount == MOUNT_BODY {
            let yaw = r.body_yaw;
            return (
                [
                    r.body[0] + x * cos(yaw) - z * sin(yaw),
                    r.body[1] + x * sin(yaw) + z * cos(yaw),
                ],
                yaw + facing,
            );
        }
        let front = mount == MOUNT_FRONT;
        let guide = if front { FRONT_GUIDE } else { REAR_GUIDE };
        let pivot = if front { r.front_pivot } else { r.rear_pivot };
        let yaw = if front {
            r.front_bogie_yaw
        } else {
            r.rear_bogie_yaw
        };
        let u = x - g[guide + G_PIVOT_X];
        let w = z - g[guide + G_PIVOT_Z];
        (
            [
                pivot[0] + u * cos(yaw) - w * sin(yaw),
                pivot[1] + u * sin(yaw) + w * cos(yaw),
            ],
            yaw + facing,
        )
    }
}

fn pivot_x_z(g: &[f64; GEOMETRY_FIELDS], at: usize) -> f64 {
    g[at + G_PIVOT_Z] - g[at + G_AXLE_Z]
}

pub fn rigid_frame(poses: &[f64], vehicle_at: usize, rigid: usize, lift: f64) -> [f64; 12] {
    let at = vehicle_at + rigid * RIGID_POSE_FLOATS;
    let lifted = vehicle_at + VEHICLE_LIFT_START + rigid * RIGID_LIFT_FLOATS;
    let yaw = poses[at + 2];
    let pitch = poses[lifted + 1];
    let (c, s) = (cos(yaw), sin(yaw));
    let (cp, sp) = (cos(pitch), sin(pitch));
    [
        c * cp,
        -c * sp,
        -s,
        poses[at],
        sp,
        cp,
        0.0,
        lift + poses[lifted],
        s * cp,
        -s * sp,
        c,
        poses[at + 1],
    ]
}
