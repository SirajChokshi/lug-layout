use rustc_hash::FxHashMap;

use crate::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};

const MALE: u8 = 0;
const FREE: i32 = -1;
const COS: [f64; 4] = [1.0, 0.0, -1.0, 0.0];

#[derive(Clone, Copy, Debug)]
pub struct RayConnector {
    pub origin: [i32; 3],
    pub shape: u16,
    pub gender: u8,
    pub axis: i32,
}

#[derive(Clone, Debug, Default)]
pub struct RayModel {
    pub connectors: Vec<RayConnector>,
    lines: Vec<([i32; 3], usize)>,
}

impl RayModel {
    pub fn new(connectors: Vec<RayConnector>) -> Self {
        let mut lines = Vec::new();
        for (i, c) in connectors.iter().enumerate() {
            if c.axis == FREE {
                continue;
            }
            let d = dimension(c.axis);
            if (0..3).contains(&d) {
                let d = d as usize;
                lines.push(([d as i32, c.origin[(d + 1) % 3], c.origin[(d + 2) % 3]], i));
            }
        }
        lines.sort_by_key(|&(key, i)| {
            let d = key[0] as usize;
            (key, connectors[i].origin[d])
        });
        Self { connectors, lines }
    }

    fn line(&self, dimension: i32, u: f64, v: f64) -> impl Iterator<Item = usize> + '_ {
        let exact = u.fract() == 0.0
            && v.fract() == 0.0
            && u >= f64::from(i32::MIN)
            && u <= f64::from(i32::MAX)
            && v >= f64::from(i32::MIN)
            && v <= f64::from(i32::MAX);
        let range = if exact {
            let key = [dimension, u as i32, v as i32];
            let start = self.lines.partition_point(|(k, _)| *k < key);
            let end = start + self.lines[start..].partition_point(|(k, _)| *k == key);
            start..end
        } else {
            0..0
        };
        self.lines[range].iter().map(|&(_, i)| i)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct RayPose {
    pub x: f64,
    pub z: f64,
    pub y_plates: f64,
    pub rot: i32,
}

pub struct RayTarget<'a> {
    pub model: &'a RayModel,
    pub pose: RayPose,
}

pub struct RayQuery {
    pub rot: i32,
    pub ray: [f64; 6],
    pub front_depth: f64,
    pub reach: f64,
    pub table_y_plates: f64,
    pub skip: Option<Vec<u16>>,
}

#[derive(Clone, Copy, Debug)]
pub struct RaySeat {
    pub pass: u8,
    pub target: usize,
    pub at: [f64; 3],
    pub offset: [f64; 3],
    pub seat: [f64; 3],
}

pub trait RayMating {
    fn offset(&mut self, male: u16, female: u16) -> Option<f64>;
}

pub fn seated_offset(ranges: &[[i32; 2]]) -> Option<f64> {
    let mut best: Option<f64> = None;
    for &[low, high] in ranges {
        let nearest = if low > 0 {
            low
        } else if high < 0 {
            high
        } else {
            0
        };
        let nearest = f64::from(nearest);
        if best.is_none_or(|b| nearest.abs() < b.abs()) {
            best = Some(nearest);
        }
    }
    best
}

fn dimension(axis: i32) -> i32 {
    (axis >> 1) % 3
}

fn sign(axis: i32) -> f64 {
    if axis & 1 == 0 {
        1.0
    } else {
        -1.0
    }
}

fn step(axis: i32, d: i32) -> f64 {
    if dimension(axis) == d {
        sign(axis)
    } else {
        0.0
    }
}

fn cos(rot: i32) -> f64 {
    usize::try_from(rot)
        .ok()
        .and_then(|r| COS.get(r))
        .copied()
        .unwrap_or(1.0)
}

fn sin(rot: i32) -> f64 {
    match rot {
        1 => 1.0,
        3 => -1.0,
        _ => 0.0,
    }
}

fn rotated(axis: i32, rot: i32) -> i32 {
    if !(0..4).contains(&rot) {
        return axis;
    }
    let index = rot * 6 + axis;
    if !(0..24).contains(&index) {
        return axis;
    }
    let turn = index / 6;
    let code = index % 6;
    let d = dimension(code);
    if d != 0 && d != 2 {
        return code;
    }
    let s = sign(code);
    let x = if d == 0 { s } else { 0.0 };
    let z = if d == 2 { s } else { 0.0 };
    let tx = cos(turn) * x + sin(turn) * z;
    let tz = -sin(turn) * x + cos(turn) * z;
    if tx != 0.0 {
        i32::from(tx < 0.0)
    } else {
        4 + i32::from(tz < 0.0)
    }
}

fn nearest_to_zero(value: f64, step: f64) -> f64 {
    let remainder = ((value % step) + step) % step;
    if remainder > step / 2.0 {
        remainder - step
    } else {
        remainder
    }
}

fn turned(c: &RayConnector, rot: i32) -> [f64; 3] {
    let x = f64::from(c.origin[0]);
    let z = f64::from(c.origin[2]);
    [
        cos(rot) * x + sin(rot) * z,
        f64::from(c.origin[1]),
        -sin(rot) * x + cos(rot) * z,
    ]
}

fn world(c: &RayConnector, pose: RayPose) -> [f64; 3] {
    let per = f64::from(brick_math::units::SIXTEENTHS_PER_LDU);
    let t = turned(c, pose.rot);
    [
        t[0] + pose.x * per,
        t[1] + pose.y_plates * f64::from(PLATE_SIXTEENTHS),
        t[2] + pose.z * per,
    ]
}

struct Search<'a, M: RayMating> {
    held: &'a RayModel,
    query: &'a RayQuery,
    mating: &'a mut M,
    offsets: FxHashMap<(u16, u16), Option<f64>>,
    engagements: FxHashMap<(usize, [u64; 3], bool), usize>,
}

impl<M: RayMating> Search<'_, M> {
    fn skips(&self, shape: u16, enabled: bool) -> bool {
        enabled
            && self
                .query
                .skip
                .as_ref()
                .is_some_and(|skip| skip.contains(&shape))
    }

    fn offset(&mut self, held: RayConnector, placed: RayConnector, enabled: bool) -> Option<f64> {
        let (male, female) = if held.gender == MALE {
            (held.shape, placed.shape)
        } else {
            (placed.shape, held.shape)
        };
        if self.skips(male, enabled) {
            return None;
        }
        if let Some(&known) = self.offsets.get(&(male, female)) {
            return known;
        }
        let found = self.mating.offset(male, female);
        self.offsets.insert((male, female), found);
        found
    }

    fn engaged(
        &mut self,
        index: usize,
        target: &RayTarget<'_>,
        at: [f64; 3],
        enabled: bool,
    ) -> usize {
        let enabled = enabled && self.query.skip.is_some();
        let bits = at.map(|v| if v == 0.0 { 0 } else { v.to_bits() });
        let key = (index, bits, enabled);
        if let Some(&known) = self.engagements.get(&key) {
            return known;
        }
        let count = self.count_engaged(target, at, enabled);
        self.engagements.insert(key, count);
        count
    }

    fn count_engaged(&mut self, target: &RayTarget<'_>, at: [f64; 3], enabled: bool) -> usize {
        let per = f64::from(brick_math::units::SIXTEENTHS_PER_LDU);
        let pose = target.pose;
        let pc = cos(pose.rot);
        let ps = sin(pose.rot);
        let to_placed = (4 - pose.rot) % 4;
        let base = [
            pose.x * per,
            pose.y_plates * f64::from(PLATE_SIXTEENTHS),
            pose.z * per,
        ];
        let mut engaged = 0;
        for &h in &self.held.connectors {
            let t = turned(&h, self.query.rot);
            let p = [at[0] + t[0], at[1] + t[1], at[2] + t[2]];
            let wanted = rotated(h.axis, self.query.rot);
            let axis = rotated(wanted ^ 1, to_placed);
            let d = dimension(axis);
            let local = [
                pc * (p[0] - base[0]) - ps * (p[2] - base[2]),
                p[1] - base[1],
                ps * (p[0] - base[0]) + pc * (p[2] - base[2]),
            ];
            let read = |i: i32| {
                usize::try_from(i)
                    .ok()
                    .and_then(|i| local.get(i))
                    .copied()
                    .unwrap_or(0.0)
            };
            let u = read((d + 1) % 3);
            let v = read((d + 2) % 3);
            let model = target.model;
            for m in model.line(d, u, v) {
                let c = model.connectors[m];
                if h.gender == c.gender || c.axis != axis {
                    continue;
                }
                let Some(offset) = self.offset(h, c, enabled) else {
                    continue;
                };
                let placed = world(&c, pose);
                if placed[0] == p[0] + step(wanted, 0) * offset
                    && placed[1] == p[1] + step(wanted, 1) * offset
                    && placed[2] == p[2] + step(wanted, 2) * offset
                {
                    engaged += 1;
                    break;
                }
            }
        }
        engaged
    }

    fn stud_seat_engages_more(
        &mut self,
        index: usize,
        target: &RayTarget<'_>,
        anchor: usize,
        candidate: [f64; 3],
    ) -> bool {
        if self.query.skip.is_none() {
            return false;
        }
        let model = target.model;
        let c = model.connectors[anchor];
        let axis = c.axis;
        let wanted = rotated(axis, target.pose.rot) ^ 1;
        let d = dimension(axis);
        let read = |i: i32| {
            usize::try_from(i)
                .ok()
                .and_then(|i| c.origin.get(i))
                .copied()
                .unwrap_or(0)
        };
        let u = f64::from(read((d + 1) % 3));
        let v = f64::from(read((d + 2) % 3));
        let mut seat_engaged = None;
        for m in model.line(d, u, v) {
            let placed = model.connectors[m];
            if placed.axis != axis {
                continue;
            }
            let at = world(&placed, target.pose);
            for &h in &self.held.connectors {
                if h.gender == placed.gender || rotated(h.axis, self.query.rot) != wanted {
                    continue;
                }
                let male = if placed.gender == MALE {
                    placed.shape
                } else {
                    h.shape
                };
                if !self.skips(male, true) {
                    continue;
                }
                let Some(offset) = self.offset(h, placed, false) else {
                    continue;
                };
                let current = *seat_engaged
                    .get_or_insert_with(|| self.engaged(index, target, candidate, false));
                let t = turned(&h, self.query.rot);
                let next = [
                    at[0] - step(wanted, 0) * offset - t[0],
                    at[1] - step(wanted, 1) * offset - t[1],
                    at[2] - step(wanted, 2) * offset - t[2],
                ];
                if self.engaged(index, target, next, false) > current {
                    return true;
                }
            }
        }
        false
    }
}

struct Near {
    target: usize,
    connector: usize,
    at: [f64; 3],
    squared: f64,
    front: bool,
}

pub fn ray_seats<M: RayMating>(
    held: &RayModel,
    targets: &[RayTarget<'_>],
    query: &RayQuery,
    mating: &mut M,
) -> Vec<RaySeat> {
    let mut out = Vec::new();
    let mut search = Search {
        held,
        query,
        mating,
        offsets: FxHashMap::default(),
        engagements: FxHashMap::default(),
    };
    let held_male = held
        .connectors
        .iter()
        .any(|c| c.gender == MALE && !search.skips(c.shape, true));
    let held_female = held.connectors.iter().any(|c| c.gender != MALE);
    if !held_male && !held_female {
        return out;
    }
    let ray = query.ray;
    let length = (ray[3] * ray[3] + ray[4] * ray[4] + ray[5] * ray[5]).sqrt();
    if length == 0.0 {
        return out;
    }
    let unit = [ray[3] / length, ray[4] / length, ray[5] / length];
    let front_depth = query.front_depth * length;
    let reach_squared = query.reach * query.reach;
    let per = f64::from(brick_math::units::SIXTEENTHS_PER_LDU);
    let mut near = Vec::new();
    for (p, target) in targets.iter().enumerate() {
        for (j, c) in target.model.connectors.iter().enumerate() {
            let skip = if c.gender == MALE {
                !held_female || search.skips(c.shape, true)
            } else {
                !held_male
            };
            if skip {
                continue;
            }
            let at = world(c, target.pose);
            let d = [
                at[0] / per - ray[0],
                at[1] / per - ray[1],
                at[2] / per - ray[2],
            ];
            let along = d[0] * unit[0] + d[1] * unit[1] + d[2] * unit[2];
            let distance = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - along * along;
            let squared = if distance.is_nan() {
                distance
            } else {
                distance.max(0.0)
            };
            if squared >= reach_squared {
                continue;
            }
            let facing = rotated(c.axis, target.pose.rot);
            let facing_along =
                step(facing, 0) * ray[3] + step(facing, 1) * ray[4] + step(facing, 2) * ray[5];
            if facing_along > 0.0 {
                continue;
            }
            near.push(Near {
                target: p,
                connector: j,
                at,
                squared,
                front: along <= front_depth,
            });
        }
    }
    near.sort_by(|a, b| {
        b.front
            .cmp(&a.front)
            .then_with(|| a.squared.total_cmp(&b.squared))
    });

    let c = cos(query.rot);
    let s = sin(query.rot);
    let table = query.table_y_plates * f64::from(PLATE_SIXTEENTHS);
    for pass in 0..2u8 {
        for n in &near {
            let target = &targets[n.target];
            let placed = target.model.connectors[n.connector];
            let wanted = rotated(placed.axis, target.pose.rot) ^ 1;
            let mut best: Option<([f64; 3], Option<usize>)> = None;
            for &h in &held.connectors {
                if h.gender == placed.gender || rotated(h.axis, query.rot) != wanted {
                    continue;
                }
                let Some(offset) = search.offset(h, placed, true) else {
                    continue;
                };
                let t = turned(&h, query.rot);
                let at = [
                    n.at[0] - step(wanted, 0) * offset - t[0],
                    n.at[1] - step(wanted, 1) * offset - t[1],
                    n.at[2] - step(wanted, 2) * offset - t[2],
                ];
                if pass == 0 && at[1] < table {
                    continue;
                }
                match best {
                    None => best = Some((at, None)),
                    Some((previous, count)) => {
                        let current = count
                            .unwrap_or_else(|| search.engaged(n.target, target, previous, true));
                        let engaged = search.engaged(n.target, target, at, true);
                        if engaged > current {
                            best = Some((at, Some(engaged)));
                        } else {
                            best = Some((previous, Some(current)));
                        }
                    }
                }
            }
            let Some((at, _)) = best else {
                continue;
            };
            if search.stud_seat_engages_more(n.target, target, n.connector, at) {
                continue;
            }
            let offset = [
                nearest_to_zero(c * at[0] - s * at[2], f64::from(STUD_SIXTEENTHS)),
                nearest_to_zero(at[1], f64::from(PLATE_SIXTEENTHS)),
                nearest_to_zero(s * at[0] + c * at[2], f64::from(STUD_SIXTEENTHS)),
            ];
            let seat = [
                (at[0] - (c * offset[0] + s * offset[2])) / per,
                (at[1] - offset[1]) / f64::from(PLATE_SIXTEENTHS),
                (at[2] - (-s * offset[0] + c * offset[2])) / per,
            ];
            out.push(RaySeat {
                pass,
                target: n.target,
                at: n.at,
                offset,
                seat,
            });
        }
    }
    out
}
