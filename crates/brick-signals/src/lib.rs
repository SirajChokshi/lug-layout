#![doc = include_str!("../README.md")]

use brick_math::trig::{atan2, cos, sin};
use brick_math::units::{BRICK_LDU, STUD_LDU};
use brick_plugin::{Described, Descriptor, PluginId};
use brick_rolling::motion::{Track, NO_EDGE};
use brick_rolling::motion_plugin::{
    MotionLimit, MotionPlugin, PathAhead, LOCATION_FLOATS, MODEL_FLOATS,
};

pub const DESCRIPTOR: Descriptor = Descriptor::new(PluginId::new("signals"), 1);

const BESIDE_LDU: f64 = 8.0 * STUD_LDU as f64;
const BELOW_LDU: f64 = 2.0 * BRICK_LDU as f64;
const ABOVE_LDU: f64 = 3.0 * BRICK_LDU as f64;
const STOP: f64 = 2.0;
const BOUNDARY_LDU: f64 = 1e-6;

#[derive(Clone, Copy)]
struct Stop {
    edge: usize,
    offset: f64,
    index: i32,
}

struct Segment {
    edge: usize,
    index: usize,
    start: f64,
    min_x: f64,
    min_z: f64,
    max_x: f64,
    max_z: f64,
}

#[derive(Default)]
pub struct Signals {
    locations: Vec<f64>,
    bounds: Vec<[f64; 6]>,
    controlled: Vec<Vec<(usize, f64)>>,
    stops: Vec<Stop>,
}

impl Described for Signals {
    fn descriptor(&self) -> Descriptor {
        DESCRIPTOR
    }
}

fn project(track: &Track, segment: &Segment, x: f64, z: f64) -> f64 {
    let i = segment.index;
    let length = track.segment_length[i];
    let dx = x - track.segment_x[i];
    let dz = z - track.segment_z[i];
    let h = track.segment_heading[i];
    let k = track.segment_curvature[i];
    if k == 0.0 {
        return (dx * cos(h) + dz * sin(h)).clamp(0.0, length);
    }
    let vx = dx + sin(h) / k;
    let vz = dz - cos(h) / k;
    let angle = if k > 0.0 {
        atan2(vx, -vz)
    } else {
        atan2(-vx, vz)
    };
    let mut turn = angle - h;
    while turn > std::f64::consts::PI {
        turn -= std::f64::consts::TAU;
    }
    while turn < -std::f64::consts::PI {
        turn += std::f64::consts::TAU;
    }
    let s = turn / k;
    if (0.0..=length).contains(&s) {
        return s;
    }
    let [ax, az] = track.point(segment.edge, segment.start);
    let [bx, bz] = track.point(segment.edge, segment.start + length);
    if (ax - x).powi(2) + (az - z).powi(2) <= (bx - x).powi(2) + (bz - z).powi(2) {
        0.0
    } else {
        length
    }
}

fn segments(track: &Track) -> Vec<Segment> {
    let mut out = Vec::new();
    for edge in (0..track.edges()).step_by(2) {
        let mut start = 0.0;
        for index in track.segment_start[edge] as usize..track.segment_start[edge + 1] as usize {
            let x = track.segment_x[index];
            let z = track.segment_z[index];
            let length = track.segment_length[index];
            let (min_x, min_z, max_x, max_z) = if track.segment_curvature[index] == 0.0 {
                let end_x = x + length * cos(track.segment_heading[index]);
                let end_z = z + length * sin(track.segment_heading[index]);
                (x.min(end_x), z.min(end_z), x.max(end_x), z.max(end_z))
            } else {
                (x - length, z - length, x + length, z + length)
            };
            out.push(Segment {
                edge,
                index,
                start,
                min_x,
                min_z,
                max_x,
                max_z,
            });
            start += length;
        }
    }
    out
}

fn locate(
    track: &Track,
    segments: &[Segment],
    model: &[f64; MODEL_FLOATS],
) -> Option<(usize, f64)> {
    let [min_x, min_y, min_z, max_x, max_y, max_z, _] = *model;
    let cx = (min_x + max_x) / 2.0;
    let cz = (min_z + max_z) / 2.0;
    let mut best: Option<(usize, f64)> = None;
    let mut best_gap = f64::INFINITY;
    let mut best_centre = f64::INFINITY;
    for segment in segments {
        if max_x + BESIDE_LDU < segment.min_x
            || min_x - BESIDE_LDU > segment.max_x
            || max_z + BESIDE_LDU < segment.min_z
            || min_z - BESIDE_LDU > segment.max_z
        {
            continue;
        }
        let offset = (segment.start + project(track, segment, cx, cz))
            .clamp(0.0, track.edge_length[segment.edge]);
        let base = track.lift(segment.edge, offset);
        if max_y < base || min_y < base - BELOW_LDU || min_y > base + ABOVE_LDU {
            continue;
        }
        let [x, z] = track.point(segment.edge, offset);
        let gx = (min_x - x).max(x - max_x).max(0.0);
        let gz = (min_z - z).max(z - max_z).max(0.0);
        let gap = gx * gx + gz * gz;
        if gap > BESIDE_LDU * BESIDE_LDU {
            continue;
        }
        let centre = (cx - x).powi(2) + (cz - z).powi(2);
        if gap < best_gap || (gap == best_gap && centre < best_centre) {
            best = Some((segment.edge, offset));
            best_gap = gap;
            best_centre = centre;
        }
    }
    best
}

fn same_point(track: &Track, a: usize, sa: f64, b: usize, sb: f64) -> bool {
    let [ax, az] = track.point(a, sa);
    let [bx, bz] = track.point(b, sb);
    (ax - bx).abs() < 1e-3
        && (az - bz).abs() < 1e-3
        && (track.lift(a, sa) - track.lift(b, sb)).abs() < 1e-3
}

fn controlled_tracks(
    track: &Track,
    segments: &[Segment],
    model: &[f64; MODEL_FLOATS],
    edge: usize,
    offset: f64,
) -> Vec<(usize, f64)> {
    let mut out = vec![(edge, offset)];
    let end = track.edge_length[edge];
    for other in (0..track.edges()).step_by(2) {
        if other == edge {
            continue;
        }
        let other_end = track.edge_length[other];
        let shared_start = same_point(track, edge, 0.0, other, 0.0);
        let shared_end = same_point(track, edge, end, other, other_end);
        if !shared_start && !shared_end {
            continue;
        }
        let [x, z] = track.point(edge, offset);
        let mut best: Option<(f64, f64)> = None;
        for segment in segments.iter().filter(|segment| segment.edge == other) {
            let at = (segment.start + project(track, segment, x, z)).clamp(0.0, other_end);
            let [px, pz] = track.point(other, at);
            let distance = (px - x).powi(2) + (pz - z).powi(2);
            if best.is_none_or(|(_, d)| distance < d) {
                best = Some((at, distance));
            }
        }
        if let Some((at, distance)) = best {
            let [px, pz] = track.point(other, at);
            let gx = (model[0] - px).max(px - model[3]).max(0.0);
            let gz = (model[2] - pz).max(pz - model[5]).max(0.0);
            if gx * gx + gz * gz <= BESIDE_LDU * BESIDE_LDU
                || distance <= (4.0 * STUD_LDU as f64).powi(2)
            {
                out.push((other, at));
            }
        }
    }
    out
}

impl Signals {
    fn add_stop(&mut self, track: &Track, edge: usize, offset: f64, index: i32) {
        self.stops.push(Stop {
            edge,
            offset,
            index,
        });
        let length = track.edge_length[edge];
        if offset >= length - BOUNDARY_LDU {
            let first = track.successor_start[edge] as usize;
            let last = track.successor_start[edge + 1] as usize;
            for &next in &track.successors[first..last] {
                if next != NO_EDGE {
                    self.stops.push(Stop {
                        edge: next as usize,
                        offset: 0.0,
                        index,
                    });
                }
            }
        }
        if offset <= BOUNDARY_LDU {
            let reverse = track.reverse_edge[edge] as usize;
            let first = track.successor_start[reverse] as usize;
            let last = track.successor_start[reverse + 1] as usize;
            for &next in &track.successors[first..last] {
                if next != NO_EDGE {
                    let previous = track.reverse_edge[next as usize] as usize;
                    self.stops.push(Stop {
                        edge: previous,
                        offset: track.edge_length[previous],
                        index,
                    });
                }
            }
        }
    }
}

impl MotionPlugin for Signals {
    fn set_models(&mut self, track: &Track, models: &[[f64; MODEL_FLOATS]]) {
        let bounds: Vec<[f64; 6]> = models
            .iter()
            .map(|m| [m[0], m[1], m[2], m[3], m[4], m[5]])
            .collect();
        if bounds != self.bounds || self.locations.len() != models.len() * LOCATION_FLOATS {
            self.locations.clear();
            self.controlled.clear();
            let segments = segments(track);
            for model in models {
                match locate(track, &segments, model) {
                    Some((edge, offset)) => {
                        self.locations.extend([edge as f64, offset]);
                        self.controlled
                            .push(controlled_tracks(track, &segments, model, edge, offset));
                    }
                    None => {
                        self.locations.extend([f64::from(NO_EDGE), 0.0]);
                        self.controlled.push(Vec::new());
                    }
                }
            }
            self.bounds = bounds;
        }
        self.stops.clear();
        for (index, model) in models.iter().enumerate() {
            if model[6] == STOP {
                for at in 0..self.controlled[index].len() {
                    let (edge, offset) = self.controlled[index][at];
                    self.add_stop(track, edge, offset, index as i32);
                    let reverse = track.reverse_edge[edge] as usize;
                    self.add_stop(
                        track,
                        reverse,
                        (track.edge_length[reverse] - offset).max(0.0),
                        index as i32,
                    );
                }
            }
        }
        self.stops
            .sort_by(|a, b| a.edge.cmp(&b.edge).then(a.offset.total_cmp(&b.offset)));
    }

    fn locations(&self) -> &[f64] {
        &self.locations
    }

    fn limit(&self, path: &PathAhead<'_>, edge: usize, offset: f64, lookahead: f64) -> MotionLimit {
        if self.stops.is_empty() {
            return MotionLimit::default();
        }
        let mut edge = edge;
        let mut offset = offset;
        let mut travelled = 0.0;
        for step in 0..=path.track.edges() {
            let first = self.stops.partition_point(|stop| {
                stop.edge < edge || (stop.edge == edge && stop.offset < offset - BOUNDARY_LDU)
            });
            if let Some(stop) = self.stops.get(first).filter(|stop| stop.edge == edge) {
                let distance = travelled + (stop.offset - offset).max(0.0);
                if distance <= lookahead {
                    return MotionLimit {
                        distance,
                        index: stop.index,
                    };
                }
                return MotionLimit::default();
            }
            travelled += (path.track.edge_length[edge] - offset).max(0.0);
            if travelled > lookahead {
                break;
            }
            let next = path.next(edge, step);
            if !path.valid(next) {
                break;
            }
            edge = next as usize;
            offset = 0.0;
        }
        MotionLimit::default()
    }
}
