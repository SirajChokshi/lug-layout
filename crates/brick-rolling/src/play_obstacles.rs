use std::f64::consts::{FRAC_PI_2, PI, TAU};

use brick_math::trig::{atan2, cos, planar_length, sin};
use brick_math::units::CHUNK_LDU;

pub const SEGMENT_FLOATS: usize = 5;
pub const END_FLOATS: usize = 2;
pub const BOX_FLOATS: usize = 6;
const ROUNDING_FACTOR: f64 = 1.0 / 4_294_967_296.0;
const CELLS_PER_MEMBER: usize = 16;
const LEAST_CELLS: usize = 4096;

#[derive(Clone, Copy)]
struct Segment {
    x: f64,
    z: f64,
    heading: f64,
    along_x: f64,
    along_z: f64,
    curvature: f64,
    length: f64,
    arc_x: f64,
    arc_z: f64,
    arc_start: f64,
    centre_x: f64,
    centre_z: f64,
    radius: f64,
}

fn wrap(angle: f64) -> f64 {
    (((angle + PI) % TAU) + TAU) % TAU - PI
}

impl Segment {
    fn read(values: &[f64; SEGMENT_FLOATS]) -> Self {
        let [x, z, heading, curvature, length] = *values;
        let along_x = cos(heading);
        let along_z = sin(heading);
        let (arc_x, arc_z, arc_start) = if curvature == 0.0 {
            (x, z, 0.0)
        } else {
            let arc_x = x - along_z / curvature;
            let arc_z = z + along_x / curvature;
            (arc_x, arc_z, atan2(z - arc_z, x - arc_x))
        };
        let (centre_x, centre_z, radius) =
            if curvature != 0.0 && (curvature * length).abs() > FRAC_PI_2 {
                (arc_x, arc_z, 1.0 / curvature.abs())
            } else {
                let (end_x, end_z) = if curvature == 0.0 {
                    (x + length * along_x, z + length * along_z)
                } else {
                    let turned = heading + curvature * length;
                    (
                        x + (sin(turned) - along_z) / curvature,
                        z - (cos(turned) - along_x) / curvature,
                    )
                };
                (
                    (x + end_x) / 2.0,
                    (z + end_z) / 2.0,
                    planar_length(end_x - x, end_z - z) / 2.0,
                )
            };
        Self {
            x,
            z,
            heading,
            along_x,
            along_z,
            curvature,
            length,
            arc_x,
            arc_z,
            arc_start,
            centre_x,
            centre_z,
            radius,
        }
    }

    fn error_scale(&self) -> f64 {
        let turning = if self.curvature == 0.0 {
            0.0
        } else {
            (self.heading.abs() + (self.curvature * self.length).abs() + 1.0) / self.curvature.abs()
        };
        self.x.abs() + self.z.abs() + self.length + turning + 1.0
    }

    fn distance(&self, x: f64, z: f64) -> f64 {
        let Self {
            x: x0,
            z: z0,
            heading,
            along_x,
            along_z,
            curvature,
            length,
            arc_x,
            arc_z,
            arc_start,
            ..
        } = *self;
        if curvature == 0.0 {
            let along = (x - x0) * along_x + (z - z0) * along_z;
            let s = along.max(0.0).min(length);
            return planar_length(x0 + s * along_x - x, z0 + s * along_z - z);
        }
        let turn = wrap(atan2(z - arc_z, x - arc_x) - arc_start);
        let sweep = if curvature > 0.0 {
            (turn + TAU) % TAU
        } else {
            -((TAU - turn) % TAU)
        };
        let mut s = sweep / curvature;
        if s > length {
            let past_end = s - length;
            let before_start = TAU / curvature.abs() - s;
            s = if past_end < before_start { length } else { 0.0 };
        }
        let turned = heading + curvature * s;
        let px = x0 + (sin(turned) - along_z) / curvature;
        let pz = z0 - (cos(turned) - along_x) / curvature;
        planar_length(px - x, pz - z)
    }
}

struct Grid {
    cell: f64,
    from_x: i64,
    from_z: i64,
    width: i64,
    depth: i64,
    starts: Vec<u32>,
    members: Vec<u32>,
}

fn cell_of(ldu: f64, cell: f64) -> i64 {
    i64::from((ldu / cell).floor() as i32)
}

impl Grid {
    fn new(disks: &[[f64; 3]]) -> Self {
        let mut low = [f64::INFINITY; 2];
        let mut high = [f64::NEG_INFINITY; 2];
        for &[x, z, extent] in disks {
            low = [low[0].min(x - extent), low[1].min(z - extent)];
            high = [high[0].max(x + extent), high[1].max(z + extent)];
        }
        let mut grid = Self {
            cell: f64::from(CHUNK_LDU),
            from_x: 0,
            from_z: 0,
            width: 0,
            depth: 0,
            starts: vec![0],
            members: Vec::new(),
        };
        if disks.is_empty() {
            return grid;
        }
        let most = (disks.len() * CELLS_PER_MEMBER).max(LEAST_CELLS) as i64;
        loop {
            grid.from_x = cell_of(low[0], grid.cell);
            grid.from_z = cell_of(low[1], grid.cell);
            grid.width = cell_of(high[0], grid.cell) - grid.from_x + 1;
            grid.depth = cell_of(high[1], grid.cell) - grid.from_z + 1;
            if grid.width * grid.depth <= most {
                break;
            }
            grid.cell *= 2.0;
        }
        let cells = (grid.width * grid.depth) as usize;
        let mut counts = vec![0u32; cells + 1];
        for disk in disks {
            grid.each_cell(disk, |at| counts[at + 1] += 1);
        }
        for at in 0..cells {
            counts[at + 1] += counts[at];
        }
        let mut next = counts.clone();
        let mut members = vec![0u32; counts[cells] as usize];
        for (i, disk) in disks.iter().enumerate() {
            grid.each_cell(disk, |at| {
                members[next[at] as usize] = i as u32;
                next[at] += 1;
            });
        }
        grid.starts = counts;
        grid.members = members;
        grid
    }

    fn span(&self, x: f64, z: f64, extent: f64) -> [i64; 4] {
        [
            (cell_of(x - extent, self.cell) - self.from_x).max(0),
            (cell_of(x + extent, self.cell) - self.from_x).min(self.width - 1),
            (cell_of(z - extent, self.cell) - self.from_z).max(0),
            (cell_of(z + extent, self.cell) - self.from_z).min(self.depth - 1),
        ]
    }

    fn each_cell(&self, &[x, z, extent]: &[f64; 3], mut visit: impl FnMut(usize)) {
        let [left, right, near, far] = self.span(x, z, extent);
        for cx in left..=right {
            for cz in near..=far {
                visit((cx * self.depth + cz) as usize);
            }
        }
    }

    fn any(&self, x: f64, z: f64, extent: f64, mut test: impl FnMut(usize) -> bool) -> bool {
        let [left, right, near, far] = self.span(x, z, extent);
        if near > far {
            return false;
        }
        for cx in left..=right {
            let column = (cx * self.depth) as usize;
            let from = self.starts[column + near as usize] as usize;
            let to = self.starts[column + far as usize + 1] as usize;
            for &member in &self.members[from..to] {
                if test(member as usize) {
                    return true;
                }
            }
        }
        false
    }
}

pub struct Index {
    segments: Vec<Segment>,
    track: Grid,
    error_scale: f64,
    visited: Vec<u32>,
    visit: u32,
    ends: Vec<[f64; END_FLOATS]>,
    open: Grid,
}

impl Index {
    pub fn new(values: &[[f64; SEGMENT_FLOATS]], ends: &[[f64; END_FLOATS]]) -> Self {
        let segments: Vec<Segment> = values.iter().map(Segment::read).collect();
        let error_scale = segments
            .iter()
            .map(Segment::error_scale)
            .fold(0.0, f64::max);
        let allowance = ROUNDING_FACTOR * error_scale;
        let disks: Vec<[f64; 3]> = segments
            .iter()
            .map(|s| [s.centre_x, s.centre_z, s.radius + allowance])
            .collect();
        let points: Vec<[f64; 3]> = ends.iter().map(|&[x, z]| [x, z, 0.0]).collect();
        Self {
            track: Grid::new(&disks),
            visited: vec![0; segments.len()],
            visit: 0,
            segments,
            error_scale,
            open: Grid::new(&points),
            ends: ends.to_vec(),
        }
    }

    fn near(&mut self, x: f64, z: f64, radius: f64, gap: f64) -> bool {
        let extent = radius
            + gap
            + ROUNDING_FACTOR * (self.error_scale + x.abs() + z.abs() + radius + gap + 1.0);
        self.visit = self.visit.wrapping_add(1);
        if self.visit == 0 {
            self.visited.fill(0);
            self.visit = 1;
        }
        let Self {
            segments,
            track,
            visited,
            visit,
            ..
        } = self;
        track.any(x, z, extent, |i| {
            if visited[i] == *visit {
                return false;
            }
            visited[i] = *visit;
            let segment = &segments[i];
            planar_length(x - segment.centre_x, z - segment.centre_z) < segment.radius + extent
                && segment.distance(x, z) - radius < gap
        })
    }

    fn beyond_end(&self, x: f64, z: f64, within: f64) -> bool {
        let extent = within + ROUNDING_FACTOR * (x.abs() + z.abs() + within + 1.0);
        self.open.any(x, z, extent, |i| {
            let dx = x - self.ends[i][0];
            let dz = z - self.ends[i][1];
            dx * dx + dz * dz < within * within
        })
    }

    pub fn select(
        &mut self,
        boxes: &[[f64; BOX_FLOATS]],
        reach: f64,
        past_ends: f64,
        expand: f64,
        out: &mut Vec<u32>,
    ) {
        out.clear();
        for b in boxes {
            let min_x = b[0] - expand;
            let min_z = b[2] - expand;
            let half_x = (b[3] + expand - min_x) / 2.0;
            let half_z = (b[5] + expand - min_z) / 2.0;
            let x = min_x + half_x;
            let z = min_z + half_z;
            let radius = planar_length(half_x, half_z);
            let near =
                self.near(x, z, radius, reach) || self.beyond_end(x, z, radius + reach + past_ends);
            out.push(u32::from(near));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TIGHT: f64 = 1.0 / 1_048_576.0;

    fn around(x: f64, z: f64) -> [f64; BOX_FLOATS] {
        [x - 10.0, 0.0, z - 10.0, x + 10.0, 24.0, z + 10.0]
    }

    #[test]
    fn selects_boxes_beside_straight_and_curved_track_and_beyond_open_ends() {
        let segments = [
            [0.0, 0.0, 0.0, 0.0, 320.0],
            [2000.0, 0.0, 0.0, 1.0 / 800.0, 800.0 * FRAC_PI_2],
        ];
        let ends = [[0.0, 0.0], [320.0, 0.0]];
        let boxes = [
            around(160.0, 60.0),
            around(160.0, 300.0),
            around(560.0, 0.0),
            around(900.0, 0.0),
            around(-200.0, 0.0),
            around(
                2000.0 + 800.0 * sin(FRAC_PI_2 / 2.0),
                800.0 - 800.0 * cos(FRAC_PI_2 / 2.0),
            ),
            around(2800.0, 800.0),
        ];
        let mut selected = Vec::new();
        Index::new(&segments, &ends).select(&boxes, 80.0, 200.0, 0.0, &mut selected);
        assert_eq!(selected, vec![1, 0, 1, 0, 1, 1, 1]);
    }

    #[test]
    fn excludes_boxes_without_track_or_open_ends() {
        let boxes = [around(0.0, 0.0)];
        let mut selected = Vec::new();
        Index::new(&[], &[]).select(&boxes, 80.0, 200.0, 0.0, &mut selected);
        assert_eq!(selected, vec![0]);
    }

    #[test]
    fn finds_track_just_inside_and_not_just_outside_the_gap_across_chunk_edges() {
        let origin = 3.0 * f64::from(CHUNK_LDU);
        for (heading, along) in [(0.0, [1.0, 0.0]), (FRAC_PI_2, [0.0, 1.0])] {
            let x = origin + 200.0;
            let z = origin + 200.0;
            let mut index = Index::new(&[[x, z, heading, 0.0, 40.0]], &[]);
            for (tip, sign, gap) in [(0.0, -1.0, 300.0), (40.0, 1.0, 500.0)] {
                for (side, expected) in [(-TIGHT, true), (TIGHT, false)] {
                    let at = tip + sign * (gap + side);
                    assert_eq!(
                        index.near(x + along[0] * at, z + along[1] * at, 0.0, gap),
                        expected
                    );
                }
            }
            assert!(index.near(
                x - along[0] * (920.0 - TIGHT),
                z - along[1] * (920.0 - TIGHT),
                900.0,
                20.0
            ));
        }
    }

    #[test]
    fn measures_curves_both_ways_and_past_a_half_turn() {
        for k in [1.0 / 800.0, -1.0 / 800.0] {
            for sweep in [PI / 8.0, 1.25 * PI] {
                let length = sweep / f64::abs(k);
                let mut index = Index::new(&[[100.0, -40.0, 0.3, k, length]], &[]);
                let middle = 0.3 + k * length / 2.0;
                let mx = 100.0 + (sin(middle) - sin(0.3)) / k;
                let mz = -40.0 - (cos(middle) - cos(0.3)) / k;
                let out = [k.signum() * sin(middle), -k.signum() * cos(middle)];
                for (side, expected) in [(-TIGHT, true), (TIGHT, false)] {
                    let at = 300.0 + side;
                    assert_eq!(
                        index.near(mx + out[0] * at, mz + out[1] * at, 0.0, 300.0),
                        expected
                    );
                }
            }
        }
    }

    #[test]
    fn the_index_agrees_with_scanning_every_segment() {
        let segments = [
            [100.0, -40.0, 0.3, 0.0, 320.0],
            [400.0, 50.0, 0.3, 1.0 / 800.0, 800.0 * PI / 8.0],
            [700.0, 200.0, 0.7, -1.0 / 800.0, 800.0 * PI / 8.0],
            [-900.0, 600.0, 2.0, 1.0 / 400.0, 400.0 * 1.25 * PI],
        ];
        let ends = [[100.0, -40.0], [-900.0, 600.0], [1500.0, 1500.0]];
        let mut index = Index::new(&segments, &ends);
        let mut state = 0x7a1d_u32;
        let mut random = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from(state) / 4_294_967_296.0
        };
        let mut near = 0;
        for _ in 0..4000 {
            let x = -2200.0 + random() * 4400.0;
            let z = -1400.0 + random() * 3600.0;
            let radius = random() * 600.0;
            let gap = random() * 600.0;
            let scanned = index
                .segments
                .iter()
                .any(|segment| segment.distance(x, z) - radius < gap);
            assert_eq!(index.near(x, z, radius, gap), scanned);
            let within = radius + gap;
            let beyond = ends
                .iter()
                .any(|end| (x - end[0]).powi(2) + (z - end[1]).powi(2) < within * within);
            assert_eq!(index.beyond_end(x, z, within), beyond);
            near += usize::from(scanned);
        }
        assert!(near > 400 && near < 3600);
    }
}
