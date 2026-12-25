use rustc_hash::FxHashMap;

use super::ray::cross;
use super::{CoverInstance, PartSolid, PLATE_LDU};
use crate::mesh::WELD_EPSILON_LDU;
use brick_geom::clip::{clip_to_box, polygon_area};
use brick_math::affine::Vec3;
use brick_math::units::{self, SIXTEENTHS_PER_LDU};
use brick_math::vec3::{dot, sub};

const STUD_LDU: f64 = units::STUD_LDU as f64;

pub const PART_BOX_INTS: usize = 6;
pub const BOX_X0: usize = 0;
pub const BOX_Z0: usize = 1;
pub const BOX_BOTTOM: usize = 2;
pub const BOX_X1: usize = 3;
pub const BOX_Z1: usize = 4;
pub const BOX_TOP: usize = 5;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PartCells {
    pub cell: Vec<u32>,
    pub instance: Vec<u32>,
    pub boxes: Vec<i32>,
}

impl PartCells {
    pub fn len(&self) -> usize {
        self.cell.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cell.is_empty()
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Facing {
    up: bool,
    down: bool,
}

impl Facing {
    const UNKNOWN: Facing = Facing {
        up: false,
        down: false,
    };
    const UP: Facing = Facing {
        up: true,
        down: false,
    };
    const DOWN: Facing = Facing {
        up: false,
        down: true,
    };

    fn of(triangle: &[Vec3; 3], mirrored: bool) -> Facing {
        let normal = cross(sub(triangle[1], triangle[0]), sub(triangle[2], triangle[0]));
        let rise = if mirrored { -normal[1] } else { normal[1] };
        Facing {
            up: rise > 0.0,
            down: rise < 0.0,
        }
    }

    fn and(self, other: Facing) -> Facing {
        Facing {
            up: self.up || other.up,
            down: self.down || other.down,
        }
    }
}

fn outermost(own: Facing, other: Facing, other_is_further_by: f64) -> Facing {
    if other_is_further_by > WELD_EPSILON_LDU {
        other
    } else if other_is_further_by < -WELD_EPSILON_LDU {
        own
    } else {
        own.and(other)
    }
}

#[derive(Clone, Copy)]
struct Extent {
    low: Vec3,
    high: Vec3,
    cut_low: [bool; 2],
    cut_high: [bool; 2],
    underside: Facing,
    topside: Facing,
}

impl Extent {
    const EMPTY: Extent = Extent {
        low: [f64::INFINITY; 3],
        high: [f64::NEG_INFINITY; 3],
        cut_low: [false; 2],
        cut_high: [false; 2],
        underside: Facing::UNKNOWN,
        topside: Facing::UNKNOWN,
    };

    fn opens_below(&self, above: &Extent) -> bool {
        above.low[1] - self.high[1] > WELD_EPSILON_LDU
            && self.topside == Facing::UP
            && above.underside == Facing::DOWN
    }

    fn grow(&mut self, point: Vec3) {
        for axis in 0..3 {
            self.low[axis] = self.low[axis].min(point[axis]);
            self.high[axis] = self.high[axis].max(point[axis]);
        }
    }

    fn plan_low(&self, plan: usize, axis: usize) -> i32 {
        if self.cut_low[plan] {
            0
        } else {
            low_sixteenths(self.low[axis])
        }
    }

    fn plan_high(&self, plan: usize, axis: usize) -> i32 {
        if self.cut_high[plan] {
            CELL_SIXTEENTHS
        } else {
            high_sixteenths(self.high[axis])
        }
    }

    fn plan(&self) -> [i32; 4] {
        [
            self.plan_low(0, 0),
            self.plan_low(1, 2),
            self.plan_high(0, 0),
            self.plan_high(1, 2),
        ]
    }

    fn boxes_nothing(&self, plate_phase: f64) -> bool {
        let [x0, z0, x1, z1] = self.plan();
        x1 <= x0
            || z1 <= z0
            || high_sixteenths(self.high[1] + plate_phase)
                <= low_sixteenths(self.low[1] + plate_phase)
    }

    fn merge(&mut self, other: &Extent) {
        self.underside = outermost(self.underside, other.underside, self.low[1] - other.low[1]);
        self.topside = outermost(self.topside, other.topside, other.high[1] - self.high[1]);
        for axis in 0..3 {
            self.low[axis] = self.low[axis].min(other.low[axis]);
            self.high[axis] = self.high[axis].max(other.high[axis]);
        }
        for plan in 0..2 {
            self.cut_low[plan] |= other.cut_low[plan];
            self.cut_high[plan] |= other.cut_high[plan];
        }
    }
}

const CELL_SIXTEENTHS: i32 = STUD_LDU as i32 * SIXTEENTHS_PER_LDU;

type CellExtents = Vec<(i64, i64, Extent)>;

#[derive(PartialEq, Eq, Hash)]
struct ShapeKey {
    part: usize,
    linear: [u64; 9],
    phase: [u64; 2],
    plate_phase: u64,
}

pub struct PartCellGrid {
    pub origin: [f64; 2],
    pub width: usize,
    pub depth: usize,
    pub bottom_y: f64,
}

fn sixteenths() -> f64 {
    f64::from(SIXTEENTHS_PER_LDU)
}

fn low_sixteenths(ldu: f64) -> i32 {
    (ldu * sixteenths() + WELD_EPSILON_LDU * sixteenths()).floor() as i32
}

fn high_sixteenths(ldu: f64) -> i32 {
    (ldu * sixteenths() - WELD_EPSILON_LDU * sixteenths()).ceil() as i32
}

fn cell_of(ldu: f64) -> i64 {
    (ldu / STUD_LDU).floor() as i64
}

fn plate_phase(rest: f64) -> f64 {
    rest - PLATE_LDU * ((rest + WELD_EPSILON_LDU) / PLATE_LDU).floor()
}

fn plate_slabs(low: f64, high: f64, plate_phase: f64) -> (i64, i64) {
    let first = ((low + plate_phase + WELD_EPSILON_LDU) / PLATE_LDU).floor() as i64;
    let last = ((high + plate_phase - WELD_EPSILON_LDU) / PLATE_LDU).ceil() as i64 - 1;
    (first, last.max(first))
}

struct EdgeTouch {
    cell: (i64, i64),
    slab: i64,
    plan: usize,
    high_side: bool,
}

struct EdgeFace {
    across: usize,
    plan: usize,
    low: f64,
    high: f64,
    along: (f64, f64),
    slabs: (i64, i64),
}

fn touch_edges(touches: &mut Vec<EdgeTouch>, face: EdgeFace) {
    if face.high - face.low > WELD_EPSILON_LDU {
        return;
    }
    let edge = (face.low / STUD_LDU).round();
    if (face.low - edge * STUD_LDU).abs() > WELD_EPSILON_LDU {
        return;
    }
    let edge = edge as i64;
    let (first, last) = (
        cell_of(face.along.0 + WELD_EPSILON_LDU),
        cell_of(face.along.1 - WELD_EPSILON_LDU),
    );
    for other in first..=last {
        for slab in face.slabs.0..=face.slabs.1 {
            for (side, high_side) in [(edge, false), (edge - 1, true)] {
                let cell = if face.across == 0 {
                    (side, other)
                } else {
                    (other, side)
                };
                touches.push(EdgeTouch {
                    cell,
                    slab,
                    plan: face.plan,
                    high_side,
                });
            }
        }
    }
}

fn reach_edges(cells: &mut FxHashMap<(i64, i64, i64), Extent>, touches: &[EdgeTouch]) {
    let mut whole: FxHashMap<(i64, i64), ([bool; 2], [bool; 2])> = FxHashMap::default();
    for (&(i, j, _), extent) in cells.iter() {
        let reach = whole.entry((i, j)).or_default();
        for plan in 0..2 {
            reach.0[plan] |= extent.cut_low[plan];
            reach.1[plan] |= extent.cut_high[plan];
        }
    }
    for touch in touches {
        let Some(&(low, high)) = whole.get(&touch.cell) else {
            continue;
        };
        let reached = if touch.high_side {
            high[touch.plan]
        } else {
            low[touch.plan]
        };
        if !reached {
            continue;
        }
        let Some(extent) = cells.get_mut(&(touch.cell.0, touch.cell.1, touch.slab)) else {
            continue;
        };
        if touch.high_side {
            extent.cut_high[touch.plan] = true;
        } else {
            extent.cut_low[touch.plan] = true;
        }
    }
}

fn merged_slabs(mut slabs: Vec<(i64, i64, i64, Extent)>, plate_phase: f64) -> CellExtents {
    slabs.sort_by_key(|&(i, j, slab, _)| (j, i, slab));
    let mut extents: CellExtents = Vec::with_capacity(slabs.len());
    let mut previous: Option<(i64, i64, i64)> = None;
    for (i, j, slab, extent) in slabs {
        let column = previous.filter(|&(pi, pj, _)| (pi, pj) == (i, j));
        previous = Some((i, j, slab));
        if let (Some((_, _, below_slab)), Some((_, _, below))) = (column, extents.last_mut()) {
            let next_plate_alike = below_slab + 1 == slab && below.plan() == extent.plan();
            let too_thin = below.boxes_nothing(plate_phase) || extent.boxes_nothing(plate_phase);
            if next_plate_alike || (too_thin && !below.opens_below(&extent)) {
                below.merge(&extent);
                continue;
            }
        }
        extents.push((i, j, extent));
    }
    extents
}

fn local_extents(
    solid: &PartSolid,
    linear: &[f64; 9],
    phase: [f64; 2],
    plate_phase: f64,
) -> CellExtents {
    let place = |p: &Vec3| -> Vec3 {
        [
            linear[0] * p[0] + linear[1] * p[1] + linear[2] * p[2] + phase[0],
            linear[3] * p[0] + linear[4] * p[1] + linear[5] * p[2],
            linear[6] * p[0] + linear[7] * p[1] + linear[8] * p[2] + phase[1],
        ]
    };
    let mirrored = dot(
        [linear[0], linear[1], linear[2]],
        cross(
            [linear[3], linear[4], linear[5]],
            [linear[6], linear[7], linear[8]],
        ),
    ) < 0.0;
    let mut cells: FxHashMap<(i64, i64, i64), Extent> = FxHashMap::default();
    let mut on_edges: Vec<EdgeTouch> = Vec::new();
    for triangle in &solid.triangles {
        let placed = triangle.map(|p| place(&p));
        let facing = Facing::of(&placed, mirrored);
        let span = |axis: usize| {
            placed
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
                    (lo.min(p[axis]), hi.max(p[axis]))
                })
        };
        let (lo_x, hi_x) = span(0);
        let (lo_y, hi_y) = span(1);
        let (lo_z, hi_z) = span(2);
        let (first_i, last_i) = (
            cell_of(lo_x + WELD_EPSILON_LDU),
            cell_of(hi_x - WELD_EPSILON_LDU),
        );
        let (first_j, last_j) = (
            cell_of(lo_z + WELD_EPSILON_LDU),
            cell_of(hi_z - WELD_EPSILON_LDU),
        );
        let (first_slab, last_slab) = plate_slabs(lo_y, hi_y, plate_phase);
        if polygon_area(&clip_to_box(
            &placed,
            [f64::NEG_INFINITY; 3],
            [f64::INFINITY; 3],
        )) > 0.0
        {
            for (across, plan) in [(0, 0), (2, 1)] {
                let (low, high) = span(across);
                let along = span(2 - across);
                touch_edges(
                    &mut on_edges,
                    EdgeFace {
                        across,
                        plan,
                        low,
                        high,
                        along,
                        slabs: (first_slab, last_slab),
                    },
                );
            }
        }
        for j in first_j..=last_j {
            for i in first_i..=last_i {
                let edge_x = STUD_LDU * i as f64;
                let edge_z = STUD_LDU * j as f64;
                for slab in first_slab..=last_slab {
                    let floor = PLATE_LDU * slab as f64 - plate_phase;
                    let inside = clip_to_box(
                        &placed,
                        [
                            edge_x + WELD_EPSILON_LDU,
                            if slab == first_slab {
                                f64::NEG_INFINITY
                            } else {
                                floor
                            },
                            edge_z + WELD_EPSILON_LDU,
                        ],
                        [
                            edge_x + STUD_LDU - WELD_EPSILON_LDU,
                            if slab == last_slab {
                                f64::INFINITY
                            } else {
                                floor + PLATE_LDU
                            },
                            edge_z + STUD_LDU - WELD_EPSILON_LDU,
                        ],
                    );
                    if polygon_area(&inside) <= 0.0 {
                        continue;
                    }
                    let mut piece = Extent {
                        underside: facing,
                        topside: facing,
                        ..Extent::EMPTY
                    };
                    let (points, len) = inside;
                    for point in &points[..len] {
                        piece.grow([point[0] - edge_x, point[1], point[2] - edge_z]);
                    }
                    let extent = cells.entry((i, j, slab)).or_insert(Extent::EMPTY);
                    extent.merge(&piece);
                    extent.cut_low[0] |= lo_x < edge_x + WELD_EPSILON_LDU;
                    extent.cut_high[0] |= hi_x > edge_x + STUD_LDU - WELD_EPSILON_LDU;
                    extent.cut_low[1] |= lo_z < edge_z + WELD_EPSILON_LDU;
                    extent.cut_high[1] |= hi_z > edge_z + STUD_LDU - WELD_EPSILON_LDU;
                }
            }
        }
    }
    reach_edges(&mut cells, &on_edges);
    merged_slabs(
        cells
            .into_iter()
            .map(|((i, j, slab), extent)| (i, j, slab, extent))
            .collect(),
        plate_phase,
    )
}

pub fn part_cells(
    instances: &[CoverInstance],
    solids: &[PartSolid],
    grid: &PartCellGrid,
) -> PartCells {
    let mut shapes: FxHashMap<ShapeKey, CellExtents> = FxHashMap::default();
    let mut entries: Vec<(u32, u32, [i32; PART_BOX_INTS])> = Vec::new();
    for (index, instance) in instances.iter().enumerate() {
        let m = &instance.matrix.m;
        let linear = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
        let cell_x = cell_of(m[3] - grid.origin[0]);
        let cell_z = cell_of(m[11] - grid.origin[1]);
        let phase = [
            m[3] - grid.origin[0] - STUD_LDU * cell_x as f64,
            m[11] - grid.origin[1] - STUD_LDU * cell_z as f64,
        ];
        let rest = m[7] - grid.bottom_y;
        let plates = plate_phase(rest);
        let key = ShapeKey {
            part: instance.part,
            linear: linear.map(f64::to_bits),
            phase: phase.map(f64::to_bits),
            plate_phase: plates.to_bits(),
        };
        let extents = shapes
            .entry(key)
            .or_insert_with(|| local_extents(&solids[instance.part], &linear, phase, plates));
        for &(i, j, extent) in extents.iter() {
            let (ci, cj) = (cell_x + i, cell_z + j);
            if ci < 0 || cj < 0 || ci >= grid.width as i64 || cj >= grid.depth as i64 {
                continue;
            }
            let part_box = [
                extent.plan_low(0, 0),
                extent.plan_low(1, 2),
                low_sixteenths(extent.low[1] + rest),
                extent.plan_high(0, 0),
                extent.plan_high(1, 2),
                high_sixteenths(extent.high[1] + rest),
            ];
            if part_box[BOX_X1] <= part_box[BOX_X0]
                || part_box[BOX_Z1] <= part_box[BOX_Z0]
                || part_box[BOX_TOP] <= part_box[BOX_BOTTOM]
            {
                continue;
            }
            let cell = cj as usize * grid.width + ci as usize;
            entries.push((cell as u32, index as u32, part_box));
        }
    }
    entries.sort_by_key(|&(cell, instance, _)| (cell, instance));
    let mut cells = PartCells {
        cell: Vec::with_capacity(entries.len()),
        instance: Vec::with_capacity(entries.len()),
        boxes: Vec::with_capacity(entries.len() * PART_BOX_INTS),
    };
    for (cell, instance, part_box) in entries {
        cells.cell.push(cell);
        cells.instance.push(instance);
        cells.boxes.extend_from_slice(&part_box);
    }
    cells
}
