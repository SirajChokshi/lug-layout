use brick_layout::solid_contact::{
    compose_affine, Bounds, Matrix, SolidTable, BOX_FLOATS, MATRIX_FLOATS,
};

use crate::gear::{rigid_frame, VEHICLE_POSE_FLOATS};

const CELL_LDU: f64 = 160.0;
const MAX_GRID_CELLS: usize = 1 << 16;
const FINE_STEP_LDU: f64 = 0.125;
const STRETCH_MARGIN: f64 = 1.25;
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
        let mut columns = ((high[0] - low[0]) / CELL_LDU).floor() as usize + 1;
        let mut rows = ((high[1] - low[1]) / CELL_LDU).floor() as usize + 1;
        if columns * rows > MAX_GRID_CELLS {
            columns = 1;
            rows = 1;
        }
        let mut grid = Self {
            low_x: low[0],
            low_z: low[1],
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
        (((x - self.low_x) / CELL_LDU).floor().max(0.0) as usize).min(self.columns - 1)
    }

    fn row(&self, z: f64) -> usize {
        if self.rows == 1 {
            return 0;
        }
        (((z - self.low_z) / CELL_LDU).floor().max(0.0) as usize).min(self.rows - 1)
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

fn overlap(a: &Bounds, b: &Bounds) -> f64 {
    (0..3)
        .map(|axis| (a[3 + axis].min(b[3 + axis]) - a[axis].max(b[axis])).max(0.0))
        .product()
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
    last: Option<Contact>,
    held: Vec<Contact>,
    probe: Vec<Contact>,
}

#[derive(Clone, Copy)]
struct Contact {
    part: usize,
    obstacle: usize,
    depth: f64,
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
            last: None,
            held: Vec::with_capacity(parts),
            probe: Vec::with_capacity(parts),
        }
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
            for e in start..last {
                let frame = rigid_frame(poses, base, o.vehicle_rigid[e].min(2), o.vehicle_lift[e]);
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

    fn crosses(&mut self, e: usize, m: usize) -> bool {
        let o = &mut self.obstacles;
        o.solids
            .cross(
                o.model_solid[m],
                &o.model_matrices[m],
                o.vehicle_solid[e],
                &self.matrices[e],
            )
            .unwrap_or(false)
    }

    fn collect_contacts(&mut self, from: usize, to: usize) {
        self.probe.clear();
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
                    let depth = overlap(&self.obstacles.model_boxes[m], &self.boxes[e]);
                    self.probe.push(Contact {
                        part: e,
                        obstacle: m,
                        depth,
                    });
                }
            }
        }
    }

    pub fn begin_tick(&mut self, poses: &[f64], first: usize, vehicles: usize) {
        let (from, to) = self.pose_parts(poses, first, vehicles);
        if to == from || self.obstacles.model_owner.is_empty() {
            self.probe.clear();
        } else {
            self.collect_contacts(from, to);
        }
        self.accept();
    }

    pub fn accept(&mut self) {
        self.held.clear();
        self.held.extend_from_slice(&self.probe);
    }

    pub fn first_owner_met(&mut self, poses: &[f64], first: usize, vehicles: usize) -> i32 {
        let (from, to) = self.pose_parts(poses, first, vehicles);
        if to == from || self.obstacles.model_owner.is_empty() {
            self.probe.clear();
            return NO_OWNER;
        }
        if self.held.is_empty() {
            if let Some(contact) = self.last {
                if contact.part >= from
                    && contact.part < to
                    && meets(
                        &self.obstacles.model_boxes[contact.obstacle],
                        &self.boxes[contact.part],
                    )
                    && self.crosses(contact.part, contact.obstacle)
                {
                    return self.obstacles.model_owner[contact.obstacle];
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
                        self.last = Some(Contact {
                            part: e,
                            obstacle: m,
                            depth: 0.0,
                        });
                        return self.obstacles.model_owner[m];
                    }
                }
            }
            self.probe.clear();
            return NO_OWNER;
        }
        self.collect_contacts(from, to);
        for contact in &self.probe {
            let kept = self
                .held
                .iter()
                .find(|h| h.part == contact.part && h.obstacle == contact.obstacle);
            match kept {
                Some(h) if contact.depth < h.depth => {}
                _ => return self.obstacles.model_owner[contact.obstacle],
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
            for part in &self.boxes[from..to] {
                nearest = nearest.min(gap(&model, part));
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
