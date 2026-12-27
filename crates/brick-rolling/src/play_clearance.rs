use std::collections::HashMap;

use brick_layout::solid_contact::{
    compose_affine, Bounds, Matrix, SolidTable, BOX_FLOATS, MATRIX_FLOATS,
};

use crate::gear::{rigid_frame, VEHICLE_POSE_FLOATS};

const CELL_LDU: f64 = 160.0;
const MAX_GRID_CELLS: f64 = 65_536.0;
const FINE_STEP_LDU: f64 = 1.0;
const STRETCH_MARGIN: f64 = 1.25;
const GAP_REACH_LDU: f64 = 32.0;
const GAP_SLACK_LDU: f64 = 1e-6;
const MAX_KNOWN_GAPS: usize = 1 << 13;
const NO_OWNER: i32 = -1;

pub struct Obstacles {
    pub solids: SolidTable,
    pub model_matrices: Vec<Matrix>,
    pub model_boxes: Vec<Bounds>,
    pub model_solid: Vec<usize>,
    pub model_owner: Vec<i32>,
    pub vehicle_part_start: Vec<usize>,
    pub vehicle_local: Vec<Matrix>,
    pub vehicle_solid: Vec<usize>,
    pub vehicle_rigid: Vec<usize>,
    pub vehicle_lift: Vec<f64>,
    pub solid_boxes: Vec<Bounds>,
}

struct Grid {
    low_x: f64,
    low_z: f64,
    cell: f64,
    columns: usize,
    rows: usize,
    start: Vec<u32>,
    items: Vec<u32>,
}

impl Grid {
    fn new(boxes: &[Bounds]) -> Self {
        if boxes.is_empty() {
            return Self {
                low_x: 0.0,
                low_z: 0.0,
                cell: CELL_LDU,
                columns: 1,
                rows: 1,
                start: vec![0, 0],
                items: Vec::new(),
            };
        }
        let mut low = [f64::INFINITY; 2];
        let mut high = [f64::NEG_INFINITY; 2];
        for b in boxes {
            low[0] = low[0].min(b[0]);
            low[1] = low[1].min(b[2]);
            high[0] = high[0].max(b[3]);
            high[1] = high[1].max(b[5]);
        }
        let mut cell = CELL_LDU;
        let across =
            |axis: usize, cell: f64| (((high[axis] - low[axis]) / cell).floor() + 1.0).max(1.0);
        while across(0, cell) * across(1, cell) > MAX_GRID_CELLS {
            cell *= 2.0;
        }
        let columns = across(0, cell) as usize;
        let rows = across(1, cell) as usize;
        let mut grid = Self {
            low_x: low[0],
            low_z: low[1],
            cell,
            columns,
            rows,
            start: vec![0; columns * rows + 1],
            items: Vec::new(),
        };
        let mut counts = vec![0u32; columns * rows];
        for b in boxes {
            for (c, r) in grid.cells(b) {
                counts[r * columns + c] += 1;
            }
        }
        for i in 0..columns * rows {
            grid.start[i + 1] = grid.start[i] + counts[i];
        }
        grid.items = vec![0; grid.start[columns * rows] as usize];
        let mut fill = grid.start.clone();
        for (m, b) in boxes.iter().enumerate() {
            let cells: Vec<(usize, usize)> = grid.cells(b).collect();
            for (c, r) in cells {
                let slot = &mut fill[r * columns + c];
                grid.items[*slot as usize] = m as u32;
                *slot += 1;
            }
        }
        grid
    }

    fn column(&self, x: f64) -> usize {
        if self.columns == 1 {
            return 0;
        }
        (((x - self.low_x) / self.cell).floor().max(0.0) as usize).min(self.columns - 1)
    }

    fn row(&self, z: f64) -> usize {
        if self.rows == 1 {
            return 0;
        }
        (((z - self.low_z) / self.cell).floor().max(0.0) as usize).min(self.rows - 1)
    }

    fn cells(&self, b: &Bounds) -> impl Iterator<Item = (usize, usize)> + '_ {
        let (c0, c1) = (self.column(b[0]), self.column(b[3]));
        let (r0, r1) = (self.row(b[2]), self.row(b[5]));
        (r0..=r1).flat_map(move |r| (c0..=c1).map(move |c| (c, r)))
    }

    fn gather(&self, b: &Bounds, seen: &mut [u32], stamp: u32, out: &mut Vec<u32>) {
        for (c, r) in self.cells(b) {
            let cell = r * self.columns + c;
            for k in self.start[cell]..self.start[cell + 1] {
                let m = self.items[k as usize];
                if seen[m as usize] != stamp {
                    seen[m as usize] = stamp;
                    out.push(m);
                }
            }
        }
    }
}

fn meets(a: &Bounds, b: &Bounds) -> bool {
    (0..3).all(|axis| b[3 + axis] > a[axis] && a[3 + axis] > b[axis])
}

fn gap(a: &Bounds, b: &Bounds) -> f64 {
    let mut squared = 0.0;
    for axis in 0..3 {
        let apart = (b[axis] - a[3 + axis]).max(a[axis] - b[3 + axis]).max(0.0);
        squared += apart * apart;
    }
    squared.sqrt()
}

fn farthest_moved(from: &Matrix, to: &Matrix, bounds: &Bounds) -> f64 {
    let mut change = *to;
    for (value, was) in change.iter_mut().zip(from) {
        *value -= was;
    }
    let mut farthest: f64 = 0.0;
    for corner in 0..8 {
        let at = [0, 1, 2].map(|axis| bounds[axis + 3 * (corner >> axis & 1)]);
        let mut squared = 0.0;
        for row in change.as_chunks::<4>().0 {
            let moved = row[0] * at[0] + row[1] * at[1] + row[2] * at[2] + row[3];
            squared += moved * moved;
        }
        farthest = farthest.max(squared);
    }
    farthest.sqrt()
}

pub fn posed_bounds(m: &Matrix, b: &Bounds) -> Bounds {
    let mut out = [0.0; BOX_FLOATS];
    for row in 0..3 {
        let r = row * 4;
        let mut lo = m[r + 3];
        let mut hi = lo;
        for k in 0..3 {
            let a = m[r + k] * b[k];
            let c = m[r + k] * b[3 + k];
            lo += a.min(c);
            hi += a.max(c);
        }
        out[row] = lo;
        out[3 + row] = hi;
    }
    out
}

pub struct PlayClearance {
    obstacles: Obstacles,
    grid: Grid,
    matrices: Vec<Matrix>,
    boxes: Vec<Bounds>,
    bounds: Bounds,
    seen: Vec<u32>,
    stamp: u32,
    near: Vec<u32>,
    stretch: f64,
    contact: Option<(usize, usize)>,
    gaps: HashMap<(usize, usize), KnownGap>,
}

struct KnownGap {
    at: Matrix,
    wide: f64,
}

impl PlayClearance {
    pub fn new(obstacles: Obstacles, smallest_radius: f64) -> Self {
        let grid = Grid::new(&obstacles.model_boxes);
        let parts = obstacles.vehicle_solid.len();
        let mut reach: f64 = 0.0;
        for e in 0..parts {
            let local = posed_bounds(
                &obstacles.vehicle_local[e],
                &obstacles.solid_boxes[obstacles.vehicle_solid[e]],
            );
            for x in [local[0], local[3]] {
                for y in [local[1], local[4]] {
                    for z in [local[2], local[5]] {
                        reach = reach.max((x * x + y * y + z * z).sqrt());
                    }
                }
            }
        }
        let swing = if smallest_radius.is_finite() && smallest_radius > 0.0 {
            (2.0 * reach + CELL_LDU) / smallest_radius
        } else {
            1.0
        };
        let models = obstacles.model_owner.len();
        Self {
            obstacles,
            grid,
            matrices: vec![[0.0; MATRIX_FLOATS]; parts],
            boxes: vec![[0.0; BOX_FLOATS]; parts],
            bounds: [0.0; BOX_FLOATS],
            seen: vec![0; models],
            stamp: 0,
            near: Vec::with_capacity(models),
            stretch: (1.0 + swing) * STRETCH_MARGIN,
            contact: None,
            gaps: HashMap::new(),
        }
    }

    pub fn regroup(&mut self, order: &[(usize, bool)]) {
        let o = &mut self.obstacles;
        let mut starts = Vec::with_capacity(order.len() + 1);
        let mut local = Vec::with_capacity(o.vehicle_local.len());
        let mut solid = Vec::with_capacity(o.vehicle_solid.len());
        let mut rigid = Vec::with_capacity(o.vehicle_rigid.len());
        let mut lift = Vec::with_capacity(o.vehicle_lift.len());
        for &(v, turned) in order {
            starts.push(solid.len());
            let from = o.vehicle_part_start.get(v).copied().unwrap_or(0);
            let to = o.vehicle_part_start.get(v + 1).copied().unwrap_or(from);
            for e in from..to {
                let mut matrix = o.vehicle_local[e];
                let mut body = o.vehicle_rigid[e];
                if turned {
                    for k in (0..4).chain(8..12) {
                        matrix[k] = -matrix[k];
                    }
                    body = match body {
                        1 => 2,
                        2 => 1,
                        other => other,
                    };
                }
                local.push(matrix);
                solid.push(o.vehicle_solid[e]);
                rigid.push(body);
                lift.push(o.vehicle_lift[e]);
            }
        }
        starts.push(solid.len());
        o.vehicle_part_start = starts;
        o.vehicle_local = local;
        o.vehicle_solid = solid;
        o.vehicle_rigid = rigid;
        o.vehicle_lift = lift;
        self.contact = None;
    }

    fn pose_parts(&mut self, poses: &[f64], first: usize, vehicles: usize) -> (usize, usize) {
        let o = &self.obstacles;
        let from = o.vehicle_part_start.get(first).copied().unwrap_or(0);
        let to = o
            .vehicle_part_start
            .get(first + vehicles)
            .copied()
            .unwrap_or(from);
        self.bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for v in first..first + vehicles {
            let base = v * VEHICLE_POSE_FLOATS;
            let start = o.vehicle_part_start.get(v).copied().unwrap_or(0);
            let last = o.vehicle_part_start.get(v + 1).copied().unwrap_or(0);
            let mut frames: [Option<(f64, Matrix)>; 3] = [None; 3];
            for e in start..last {
                let rigid = o.vehicle_rigid[e].min(2);
                let lift = o.vehicle_lift[e];
                let cached = &mut frames[rigid];
                let frame = match cached {
                    Some((cached_lift, frame)) if cached_lift.to_bits() == lift.to_bits() => *frame,
                    _ => {
                        let frame = rigid_frame(poses, base, rigid, lift);
                        *cached = Some((lift, frame));
                        frame
                    }
                };
                let m = compose_affine(&frame, &o.vehicle_local[e]);
                let b = posed_bounds(&m, &o.solid_boxes[o.vehicle_solid[e]]);
                self.matrices[e] = m;
                self.boxes[e] = b;
                for axis in 0..3 {
                    self.bounds[axis] = self.bounds[axis].min(b[axis]);
                    self.bounds[3 + axis] = self.bounds[3 + axis].max(b[3 + axis]);
                }
            }
        }
        (from, to)
    }

    fn gather(&mut self, around: &Bounds) {
        self.stamp = self.stamp.wrapping_add(1);
        if self.stamp == 0 {
            self.seen.fill(0);
            self.stamp = 1;
        }
        self.near.clear();
        self.grid
            .gather(around, &mut self.seen, self.stamp, &mut self.near);
        self.near.sort_unstable();
    }

    fn room_left(&self, e: usize, m: usize) -> f64 {
        let Some(gap) = self.gaps.get(&(e, m)) else {
            return 0.0;
        };
        let bounds = &self.obstacles.solid_boxes[self.obstacles.vehicle_solid[e]];
        gap.wide - farthest_moved(&gap.at, &self.matrices[e], bounds) - GAP_SLACK_LDU
    }

    fn crosses(&mut self, e: usize, m: usize) -> bool {
        if self.room_left(e, m) > 0.0 {
            return false;
        }
        let o = &mut self.obstacles;
        let (model, at) = (o.model_solid[m], &o.model_matrices[m]);
        let (part, posed) = (o.vehicle_solid[e], &self.matrices[e]);
        if o.solids.cross(model, at, part, posed).unwrap_or(false) {
            return true;
        }
        if self.gaps.len() >= MAX_KNOWN_GAPS {
            self.gaps.clear();
        }
        let wide = o.solids.gap(model, at, part, posed, GAP_REACH_LDU);
        self.gaps.insert((e, m), KnownGap { at: *posed, wide });
        false
    }

    pub fn first_owner_met(&mut self, poses: &[f64], first: usize, vehicles: usize) -> i32 {
        let (from, to) = self.pose_parts(poses, first, vehicles);
        if to == from || self.obstacles.model_owner.is_empty() {
            return NO_OWNER;
        }
        if let Some((part, obstacle)) = self.contact {
            if part >= from
                && part < to
                && meets(&self.obstacles.model_boxes[obstacle], &self.boxes[part])
                && self.crosses(part, obstacle)
            {
                return self.obstacles.model_owner[obstacle];
            }
        }
        let bounds = self.bounds;
        self.gather(&bounds);
        for k in 0..self.near.len() {
            let m = self.near[k] as usize;
            if !meets(&self.obstacles.model_boxes[m], &bounds) {
                continue;
            }
            for e in from..to {
                if !meets(&self.obstacles.model_boxes[m], &self.boxes[e]) {
                    continue;
                }
                if self.crosses(e, m) {
                    self.contact = Some((e, m));
                    return self.obstacles.model_owner[m];
                }
            }
        }
        NO_OWNER
    }

    pub fn safe_travel(&mut self, poses: &[f64], first: usize, vehicles: usize) -> f64 {
        let (from, to) = self.pose_parts(poses, first, vehicles);
        if to == from || self.obstacles.model_owner.is_empty() {
            return f64::INFINITY;
        }
        let reach_l = CELL_LDU * self.stretch;
        let mut around = self.bounds;
        for axis in 0..3 {
            around[axis] -= reach_l;
            around[3 + axis] += reach_l;
        }
        self.gather(&around);
        let mut nearest = reach_l;
        for k in 0..self.near.len() {
            let m = self.near[k] as usize;
            let model = self.obstacles.model_boxes[m];
            if gap(&model, &self.bounds) >= nearest {
                continue;
            }
            for e in from..to {
                let mut room = gap(&model, &self.boxes[e]);
                if room <= 0.0 {
                    room = self.room_left(e, m).max(0.0);
                }
                nearest = nearest.min(room);
                if nearest <= 0.0 {
                    break;
                }
            }
            if nearest <= 0.0 {
                break;
            }
        }
        if nearest <= 0.0 {
            return FINE_STEP_LDU;
        }
        (nearest / self.stretch).max(FINE_STEP_LDU)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PART: f64 = 40.0;
    const APART: f64 = 1_000.0;

    fn parts_over_a_hall(across: usize, deep: usize) -> Vec<Bounds> {
        (0..across * deep)
            .map(|i| {
                let x = (i % across) as f64 * APART;
                let z = (i / across) as f64 * APART;
                [x, 0.0, z, x + PART, PART, z + PART]
            })
            .collect()
    }

    fn gathered(grid: &Grid, around: &Bounds, parts: usize) -> Vec<u32> {
        let mut out = Vec::new();
        grid.gather(around, &mut vec![0; parts], 1, &mut out);
        out.sort_unstable();
        out
    }

    #[test]
    fn a_part_is_looked_up_among_its_neighbours_however_large_the_hall() {
        for side in [10, 100, 300] {
            let boxes = parts_over_a_hall(side, side);
            let grid = Grid::new(&boxes);
            for index in [0, side + 1, side * side / 2, side * side - 1] {
                let near = gathered(&grid, &boxes[index], boxes.len());
                assert!(near.contains(&(index as u32)));
                assert!(near.len() <= 9, "{} parts for one of {side}", near.len());
            }
        }
    }

    #[test]
    fn every_part_meeting_a_box_is_gathered_from_a_hall_past_the_finest_grid() {
        let boxes = parts_over_a_hall(120, 90);
        let grid = Grid::new(&boxes);
        assert!(grid.cell > CELL_LDU);
        let around = [30_500.0, 0.0, 20_010.0, 36_020.0, PART, 27_000.0];
        let near = gathered(&grid, &around, boxes.len());
        for (index, part) in boxes.iter().enumerate() {
            if meets(part, &around) {
                assert!(near.contains(&(index as u32)));
            }
        }
    }
}
