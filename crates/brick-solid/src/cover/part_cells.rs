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
    pub surface_start: Vec<u32>,
    pub surfaces: Vec<f32>,
    pub aims: Vec<i32>,
    pub surface_meshes: SurfaceMeshes,
}

pub const SURFACE_MESH_WORDS: usize = 4;
pub const NO_MESH: u32 = u32::MAX;
const LOOSE_SLANT: f64 = 0.25;
const LOOSE_FILL: f64 = 0.625;
const SLANT_LIMIT: f64 = 1e-3;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SurfaceMeshes {
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    pub meshes: Vec<u32>,
    pub instance_mesh: Vec<u32>,
    pub instance_matrix: Vec<f32>,
}

impl SurfaceMeshes {
    fn push_mesh(&mut self, solid: &PartSolid) -> u32 {
        let mesh = (self.meshes.len() / SURFACE_MESH_WORDS) as u32;
        let vertex_start = (self.vertices.len() / 3) as u32;
        let index_start = self.indices.len() as u32;
        let mut welded: FxHashMap<[u32; 3], u32> = FxHashMap::default();
        for triangle in &solid.triangles {
            for point in triangle {
                let bits = point.map(|v| (v as f32).to_bits());
                let next = (self.vertices.len() / 3) as u32 - vertex_start;
                let index = *welded.entry(bits).or_insert_with(|| {
                    self.vertices.extend(point.map(|v| v as f32));
                    next
                });
                self.indices.push(index);
            }
        }
        self.meshes.extend([
            vertex_start,
            (self.vertices.len() / 3) as u32,
            index_start,
            self.indices.len() as u32,
        ]);
        mesh
    }

    fn push_instance(&mut self, mesh: u32, m: &[f64; 12], grid: &PartCellGrid) {
        let mut placed = *m;
        placed[3] -= grid.origin[0];
        placed[7] -= grid.bottom_y;
        placed[11] -= grid.origin[1];
        self.instance_mesh.push(mesh);
        self.instance_matrix.extend(placed.map(|v| v as f32));
    }
}

pub const SURFACE_FLOATS: usize = 9;

fn instance_surfaces(
    solid: &PartSolid,
    matrix: &[f64; 12],
    grid: &PartCellGrid,
    out: &mut Vec<f32>,
) {
    let m = matrix;
    let place = |p: &Vec3| -> Vec3 {
        [
            m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3] - grid.origin[0],
            m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7] - grid.bottom_y,
            m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11] - grid.origin[1],
        ]
    };
    let placed: Vec<[Vec3; 3]> = solid
        .triangles
        .iter()
        .map(|triangle| triangle.map(|p| place(&p)))
        .collect();
    for triangle in placed {
        for point in triangle {
            out.extend(point.map(|v| v as f32));
        }
    }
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
    pub stud_rise: f64,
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
    brick_math::sort_by_key(&mut slabs, |&(i, j, slab, _)| (j, i, slab));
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
                    let clipped = &points[..len];
                    let reaches = |axis: usize, edge: f64, low_side: bool| {
                        clipped.iter().any(|p| {
                            if low_side {
                                p[axis] <= edge + WELD_EPSILON_LDU
                            } else {
                                p[axis] >= edge - WELD_EPSILON_LDU
                            }
                        })
                    };
                    extent.merge(&piece);
                    extent.cut_low[0] |= lo_x < edge_x + WELD_EPSILON_LDU
                        && reaches(0, edge_x + WELD_EPSILON_LDU, true);
                    extent.cut_high[0] |= hi_x > edge_x + STUD_LDU - WELD_EPSILON_LDU
                        && reaches(0, edge_x + STUD_LDU - WELD_EPSILON_LDU, false);
                    extent.cut_low[1] |= lo_z < edge_z + WELD_EPSILON_LDU
                        && reaches(2, edge_z + WELD_EPSILON_LDU, true);
                    extent.cut_high[1] |= hi_z > edge_z + STUD_LDU - WELD_EPSILON_LDU
                        && reaches(2, edge_z + STUD_LDU - WELD_EPSILON_LDU, false);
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

pub const NO_AIM: i32 = i32::MIN;
const SEATING_SHARE: f64 = 0.25;

fn flat_height(face: &[[f64; 3]; 3]) -> Option<f64> {
    let y = face[0][1];
    face.iter()
        .all(|p| (p[1] - y).abs() <= WELD_EPSILON_LDU)
        .then_some(y)
}

fn rise(face: &[[f64; 3]; 3]) -> f64 {
    let [a, b, c] = *face;
    (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
}

fn corners(face: &[[f64; 3]; 3]) -> [[u64; 3]; 3] {
    let mut key = face.map(|p| p.map(|v| if v == 0.0 { 0 } else { v.to_bits() }));
    key.sort_unstable();
    key
}

fn volume_of(face: &[[f64; 3]; 3]) -> f64 {
    let [a, b, c] = *face;
    a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
}

fn entry_aims(cells: &PartCells, grid: &PartCellGrid, loose: &[bool], stud_rise: f64) -> Vec<i32> {
    let sixteenth = sixteenths();
    let face_at = |f: usize| -> [[f64; 3]; 3] {
        let at = f * SURFACE_FLOATS;
        [0, 1, 2].map(|k| [0, 1, 2].map(|axis| f64::from(cells.surfaces[at + k * 3 + axis])))
    };
    let mut aims = Vec::with_capacity(cells.cell.len());
    let mut sheets: rustc_hash::FxHashSet<[[u64; 3]; 3]> = rustc_hash::FxHashSet::default();
    let mut outward = 1.0;
    let mut distinct_of = usize::MAX;
    for (k, (&cell, &instance)) in cells.cell.iter().zip(&cells.instance).enumerate() {
        let b = &cells.boxes[k * PART_BOX_INTS..(k + 1) * PART_BOX_INTS];
        let top = b[BOX_TOP];
        let instance = instance as usize;
        if !loose[instance] {
            aims.push(NO_AIM);
            continue;
        }
        let (from, to) = match (
            cells.surface_start.get(instance),
            cells.surface_start.get(instance + 1),
        ) {
            (Some(&from), Some(&to)) if to > from => (from as usize, to as usize),
            _ => {
                aims.push(NO_AIM);
                continue;
            }
        };
        let cell_x = (cell as usize % grid.width) as f64 * STUD_LDU;
        let cell_z = (cell as usize / grid.width) as f64 * STUD_LDU;
        let low = [
            cell_x + f64::from(b[BOX_X0]) / sixteenth,
            f64::from(b[BOX_BOTTOM]) / sixteenth,
            cell_z + f64::from(b[BOX_Z0]) / sixteenth,
        ];
        let high = [
            cell_x + f64::from(b[BOX_X1]) / sixteenth,
            f64::from(top) / sixteenth,
            cell_z + f64::from(b[BOX_Z1]) / sixteenth,
        ];
        if distinct_of != instance {
            sheets.clear();
            let mut first: FxHashMap<[[u64; 3]; 3], [[f64; 3]; 3]> = FxHashMap::default();
            let mut volume = 0.0;
            for f in from..to {
                let face = face_at(f);
                let key = corners(&face);
                match first.get(&key) {
                    Some(known) => {
                        if rise(known) * rise(&face) < 0.0 {
                            sheets.insert(key);
                        }
                    }
                    None => {
                        volume += volume_of(&face);
                        first.insert(key, face);
                    }
                }
            }
            outward = if volume < 0.0 { -1.0 } else { 1.0 };
            distinct_of = instance;
        }
        let mut levels: Vec<(i32, f64)> = Vec::new();
        for f in from..to {
            let face = face_at(f);
            let Some(y) = flat_height(&face) else {
                continue;
            };
            if y < low[1] - WELD_EPSILON_LDU || y > high[1] + WELD_EPSILON_LDU {
                continue;
            }
            if rise(&face) * outward < 0.0 && !sheets.contains(&corners(&face)) {
                continue;
            }
            let area = polygon_area(&clip_to_box(&face, low, high));
            if area <= 0.0 {
                continue;
            }
            let level = high_sixteenths(y).min(top);
            match levels.iter_mut().find(|(known, _)| *known == level) {
                Some((_, total)) => *total += area,
                None => levels.push((level, area)),
            }
        }
        let widest = levels.iter().map(|&(_, area)| area).fold(0.0, f64::max);
        let seat = if widest < SEATING_SHARE * STUD_LDU * STUD_LDU {
            NO_AIM
        } else {
            levels
                .iter()
                .filter(|&&(level, area)| area * 2.0 >= widest && level > b[BOX_BOTTOM])
                .map(|&(level, _)| level)
                .max()
                .unwrap_or(NO_AIM)
        };
        aims.push(seat);
    }
    let mut carried: FxHashMap<(u32, u32), i32> = FxHashMap::default();
    for (k, (&cell, &instance)) in cells.cell.iter().zip(&cells.instance).enumerate() {
        let top = cells.boxes[k * PART_BOX_INTS + BOX_TOP];
        let seat = aims[k];
        let known = carried.get(&(cell, instance)).copied().unwrap_or(NO_AIM);
        let seat = seat.max(known);
        carried.insert((cell, instance), seat);
        aims[k] = if seat != NO_AIM && f64::from(top - seat) / sixteenth > stud_rise {
            seat
        } else {
            NO_AIM
        };
    }
    aims
}

const FILL_SAMPLES: usize = 4;
const NEAR_SURFACE_LDU: f64 = 2.0;

fn distance_to_face(face: &[[f64; 3]; 3], p: [f64; 3]) -> f64 {
    let [a, b, c] = *face;
    let sub = |x: [f64; 3], y: [f64; 3]| [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
    let dot = |x: [f64; 3], y: [f64; 3]| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    let at = |q: [f64; 3]| {
        let d = sub(p, q);
        dot(d, d).sqrt()
    };
    let along =
        |o: [f64; 3], d: [f64; 3], t: f64| [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
    if d1 <= 0.0 && d2 <= 0.0 {
        return at(a);
    }
    let bp = sub(p, b);
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0.0 && d4 <= d3 {
        return at(b);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return at(along(a, ab, d1 / (d1 - d3)));
    }
    let cp = sub(p, c);
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0.0 && d5 <= d6 {
        return at(c);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return at(along(a, ac, d2 / (d2 - d6)));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return at(along(b, sub(c, b), t));
    }
    let denom = 1.0 / (va + vb + vc);
    let (v, w) = (vb * denom, vc * denom);
    at(along(along(a, ab, v), ac, w))
}

fn filled(faces: &[[[f64; 3]; 3]], cells: &PartCells, entries: &[usize], width: usize) -> f64 {
    let sixteenth = sixteenths();
    let mut volume = 0.0;
    let n = FILL_SAMPLES as f64;
    for &k in entries {
        let b = &cells.boxes[k * PART_BOX_INTS..(k + 1) * PART_BOX_INTS];
        let cell = cells.cell[k] as usize;
        let low = [
            (cell % width) as f64 * STUD_LDU + f64::from(b[BOX_X0]) / sixteenth,
            f64::from(b[BOX_BOTTOM]) / sixteenth,
            (cell / width) as f64 * STUD_LDU + f64::from(b[BOX_Z0]) / sixteenth,
        ];
        let size = [
            f64::from(b[BOX_X1] - b[BOX_X0]) / sixteenth,
            f64::from(b[BOX_TOP] - b[BOX_BOTTOM]) / sixteenth,
            f64::from(b[BOX_Z1] - b[BOX_Z0]) / sixteenth,
        ];
        let share = size[0] * size[1] * size[2] / (n * n * n);
        let near: Vec<&[[f64; 3]; 3]> = faces
            .iter()
            .filter(|face| {
                (0..3).all(|axis| {
                    let lo = face.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
                    let hi = face
                        .iter()
                        .map(|p| p[axis])
                        .fold(f64::NEG_INFINITY, f64::max);
                    lo <= low[axis] + size[axis] + NEAR_SURFACE_LDU
                        && hi >= low[axis] - NEAR_SURFACE_LDU
                })
            })
            .collect();
        for i in 0..FILL_SAMPLES {
            for j in 0..FILL_SAMPLES {
                for m in 0..FILL_SAMPLES {
                    let p = [
                        low[0] + size[0] * (i as f64 + 0.5) / n,
                        low[1] + size[1] * (j as f64 + 0.5) / n,
                        low[2] + size[2] * (m as f64 + 0.5) / n,
                    ];
                    if near
                        .iter()
                        .any(|face| distance_to_face(face, p) <= NEAR_SURFACE_LDU)
                    {
                        volume += share;
                    }
                }
            }
        }
    }
    volume
}

fn loose_instances(cells: &PartCells, instances: usize, width: usize) -> Vec<bool> {
    let sixteenth = sixteenths();
    let mut boxed = vec![0.0; instances];
    for (k, &instance) in cells.instance.iter().enumerate() {
        let b = &cells.boxes[k * PART_BOX_INTS..(k + 1) * PART_BOX_INTS];
        let side = |from: usize, to: usize| f64::from(b[to] - b[from]) / sixteenth;
        boxed[instance as usize] +=
            side(BOX_X0, BOX_X1) * side(BOX_Z0, BOX_Z1) * side(BOX_BOTTOM, BOX_TOP);
    }
    let mut entries_of: Vec<Vec<usize>> = vec![Vec::new(); instances];
    for (k, &instance) in cells.instance.iter().enumerate() {
        entries_of[instance as usize].push(k);
    }
    (0..instances)
        .map(|instance| {
            let from = cells.surface_start[instance] as usize;
            let to = cells.surface_start[instance + 1] as usize;
            let mut seen = rustc_hash::FxHashSet::default();
            let mut distinct = Vec::new();
            let (mut total, mut slanted) = (0.0, 0.0);
            for f in from..to {
                let at = f * SURFACE_FLOATS;
                let face = [0, 1, 2]
                    .map(|k| [0, 1, 2].map(|axis| f64::from(cells.surfaces[at + k * 3 + axis])));
                if !seen.insert(corners(&face)) {
                    continue;
                }
                distinct.push(face);
                let [a, b, c] = face;
                let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                let n = [
                    u[1] * v[2] - u[2] * v[1],
                    u[2] * v[0] - u[0] * v[2],
                    u[0] * v[1] - u[1] * v[0],
                ];
                let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                if len <= 0.0 {
                    continue;
                }
                total += len / 2.0;
                let up = (n[1] / len).abs();
                if up > SLANT_LIMIT && up < 1.0 - SLANT_LIMIT {
                    slanted += len / 2.0;
                }
            }
            total > 0.0
                && slanted >= LOOSE_SLANT * total
                && filled(&distinct, cells, &entries_of[instance], width)
                    < LOOSE_FILL * boxed[instance]
        })
        .collect()
}

fn keep_loose_meshes(meshes: &mut SurfaceMeshes, loose: &[bool]) {
    let mut kept = SurfaceMeshes::default();
    let mut remap: FxHashMap<u32, u32> = FxHashMap::default();
    for (instance, &mesh) in meshes.instance_mesh.iter().enumerate() {
        if !loose[instance] {
            kept.instance_mesh.push(NO_MESH);
            continue;
        }
        let mapped = *remap.entry(mesh).or_insert_with(|| {
            let at = mesh as usize * SURFACE_MESH_WORDS;
            let [vs, ve, is, ie] = [0, 1, 2, 3].map(|k| meshes.meshes[at + k] as usize);
            let vertex_start = (kept.vertices.len() / 3) as u32;
            let index_start = kept.indices.len() as u32;
            kept.vertices
                .extend_from_slice(&meshes.vertices[vs * 3..ve * 3]);
            kept.indices.extend_from_slice(&meshes.indices[is..ie]);
            kept.meshes.extend([
                vertex_start,
                (kept.vertices.len() / 3) as u32,
                index_start,
                kept.indices.len() as u32,
            ]);
            (kept.meshes.len() / SURFACE_MESH_WORDS - 1) as u32
        });
        kept.instance_mesh.push(mapped);
        kept.instance_matrix
            .extend_from_slice(&meshes.instance_matrix[instance * 12..instance * 12 + 12]);
    }
    *meshes = kept;
}

pub fn part_cells(
    instances: &[CoverInstance],
    solids: &[PartSolid],
    grid: &PartCellGrid,
) -> PartCells {
    let mut shapes: FxHashMap<ShapeKey, CellExtents> = FxHashMap::default();
    let mut entries: Vec<(u32, u32, [i32; PART_BOX_INTS])> = Vec::new();
    let mut surface_start = Vec::with_capacity(instances.len() + 1);
    let mut surfaces = Vec::new();
    surface_start.push(0);
    let mut surface_meshes = SurfaceMeshes::default();
    let mut mesh_of_part: FxHashMap<usize, u32> = FxHashMap::default();
    for (index, instance) in instances.iter().enumerate() {
        let m = &instance.matrix.m;
        instance_surfaces(&solids[instance.part], m, grid, &mut surfaces);
        let mesh = *mesh_of_part
            .entry(instance.part)
            .or_insert_with(|| surface_meshes.push_mesh(&solids[instance.part]));
        surface_meshes.push_instance(mesh, m, grid);
        surface_start.push((surfaces.len() / SURFACE_FLOATS) as u32);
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
    brick_math::sort_by_key(&mut entries, |&(cell, instance, _)| (cell, instance));
    let mut cells = PartCells {
        cell: Vec::with_capacity(entries.len()),
        instance: Vec::with_capacity(entries.len()),
        boxes: Vec::with_capacity(entries.len() * PART_BOX_INTS),
        surface_start,
        surfaces,
        aims: Vec::new(),
        surface_meshes,
    };
    for (cell, instance, part_box) in entries {
        cells.cell.push(cell);
        cells.instance.push(instance);
        cells.boxes.extend_from_slice(&part_box);
    }
    let loose = loose_instances(&cells, instances.len(), grid.width);
    let aims = entry_aims(&cells, grid, &loose, grid.stud_rise);
    cells.aims = aims
        .iter()
        .enumerate()
        .filter(|&(_, &aim)| aim != NO_AIM)
        .flat_map(|(entry, &aim)| [entry as i32, aim])
        .collect();
    keep_loose_meshes(&mut cells.surface_meshes, &loose);
    cells.surface_start.clear();
    cells.surfaces.clear();
    cells
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_ldraw::flatten::{Triangle, INHERIT_COLOR};
    use brick_math::affine::Affine;

    const STUD_RISE: f64 = 4.0;

    fn face(out: &mut Vec<Triangle>, points: [Vec3; 3]) {
        out.push(Triangle {
            color: INHERIT_COLOR,
            points,
            double_sided: false,
            unclipped: false,
        });
    }

    fn quad(out: &mut Vec<Triangle>, [a, b, c, d]: [Vec3; 4]) {
        face(out, [a, b, c]);
        face(out, [a, c, d]);
    }

    fn block(out: &mut Vec<Triangle>, [x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3) {
        quad(
            out,
            [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
        );
        quad(
            out,
            [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
        );
        quad(
            out,
            [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
        );
        quad(
            out,
            [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
        );
        quad(
            out,
            [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
        );
        quad(
            out,
            [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        );
    }

    fn wedge(out: &mut Vec<Triangle>, low: f64, high: f64) {
        let (a, b, c, d) = (
            [0.0, low, 0.0],
            [20.0, low, 0.0],
            [20.0, low, 20.0],
            [0.0, low, 20.0],
        );
        let (e, f) = ([20.0, high, 20.0], [0.0, high, 20.0]);
        quad(out, [a, b, c, d]);
        quad(out, [a, f, e, b]);
        quad(out, [d, c, e, f]);
        face(out, [a, d, f]);
        face(out, [b, e, c]);
    }

    fn canopy(out: &mut Vec<Triangle>) {
        face(
            out,
            [[0.0, 10.0, 0.0], [20.0, 60.0, 20.0], [0.0, 60.0, 20.0]],
        );
        face(
            out,
            [[0.0, 10.0, 20.0], [20.0, 60.0, 0.0], [0.0, 60.0, 0.0]],
        );
    }

    fn aims_of(triangles: &[Triangle]) -> Vec<i32> {
        let cells = cells_of(triangles);
        assert_ne!(cells.surface_meshes.instance_mesh, vec![NO_MESH]);
        let mut aims = vec![NO_AIM; cells.cell.len()];
        for &[entry, aim] in cells.aims.as_chunks::<2>().0 {
            aims[entry as usize] = aim;
        }
        aims
    }

    fn cells_of(triangles: &[Triangle]) -> PartCells {
        let solid = PartSolid::from_mesh(&crate::mesh::build(triangles, &[]));
        let instance = CoverInstance {
            matrix: &Affine::IDENTITY,
            color: 0,
            part: 0,
            studs: &[],
        };
        let grid = PartCellGrid {
            origin: [0.0, 0.0],
            width: 1,
            depth: 1,
            bottom_y: 0.0,
            stud_rise: STUD_RISE,
        };
        part_cells(&[instance], &[solid], &grid)
    }

    #[test]
    fn an_underside_under_a_sloped_top_is_no_seat() {
        let mut triangles = Vec::new();
        block(&mut triangles, [9.0, 0.0, 9.0], [11.0, 8.0, 11.0]);
        wedge(&mut triangles, 8.0, 10.0);
        canopy(&mut triangles);
        assert!(aims_of(&triangles).iter().all(|&aim| aim == NO_AIM));
    }

    #[test]
    fn a_cell_whose_box_rises_no_more_than_a_stud_above_its_seat_keeps_its_box_top() {
        let mut triangles = Vec::new();
        block(&mut triangles, [4.0, 7.0, 4.0], [16.0, 8.0, 16.0]);
        face(
            &mut triangles,
            [[0.0, 8.0, 0.0], [20.0, 12.0, 20.0], [0.0, 12.0, 20.0]],
        );
        face(
            &mut triangles,
            [[0.0, 8.0, 20.0], [20.0, 12.0, 0.0], [0.0, 12.0, 0.0]],
        );
        let solid = PartSolid::from_mesh(&crate::mesh::build(&triangles, &[]));
        let grid = PartCellGrid {
            origin: [0.0, 0.0],
            width: 1,
            depth: 1,
            bottom_y: 0.0,
            stud_rise: STUD_RISE,
        };
        let mut cells = cells_of(&triangles);
        cells.surface_start = vec![0, solid.triangles.len() as u32];
        for triangle in &solid.triangles {
            for point in triangle {
                cells.surfaces.extend(point.map(|v| v as f32));
            }
        }
        let tops: Vec<i32> = cells
            .boxes
            .as_chunks::<PART_BOX_INTS>()
            .0
            .iter()
            .map(|b| b[BOX_TOP])
            .collect();
        assert_eq!(tops.iter().copied().max(), Some(12 * 16));
        let aims = entry_aims(&cells, &grid, &[true], STUD_RISE);
        assert!(aims.iter().all(|&aim| aim == NO_AIM));
        let lower = entry_aims(&cells, &grid, &[true], STUD_RISE / 2.0);
        assert!(lower.contains(&(8 * 16)));
    }

    #[test]
    fn a_flat_top_under_a_sloped_canopy_is_the_seat() {
        let mut triangles = Vec::new();
        block(&mut triangles, [4.0, 7.0, 4.0], [16.0, 8.0, 16.0]);
        canopy(&mut triangles);
        let aims = aims_of(&triangles);
        assert!(aims.contains(&(8 * 16)));
        assert!(aims.iter().all(|&aim| aim == NO_AIM || aim == 8 * 16));
    }
}
