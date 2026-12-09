use std::rc::Rc;

use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::units::{CHUNK_LDU, PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use rustc_hash::FxHashMap;

use crate::meeting::Surroundings;
use crate::surface::{cos_of, sin_of};

const TOP_GRID_LDU: f64 = STUD_LDU as f64;
const HALF_STUD: f64 = STUD_LDU as f64 / 2.0;
const SIXTEENTHS: f64 = SIXTEENTHS_PER_LDU as f64;
const IDENTIFIED_SIXTEENTHS: f64 = IDENTIFY_ACCEPTED_LDU * SIXTEENTHS;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TopBox {
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
    pub rest_top: f64,
}

pub struct TopsBody {
    boxes: Vec<TopBox>,
    road: bool,
    grid_x: i64,
    grid_z: i64,
    columns: i64,
    rows: i64,
    starts: Vec<u32>,
    members: Vec<u32>,
}

fn grid_cell(ldu: f64) -> i64 {
    (ldu / TOP_GRID_LDU).floor() as i64
}

impl TopsBody {
    pub fn new(boxes: Vec<TopBox>, road: bool) -> Option<TopsBody> {
        if boxes.iter().any(|b| {
            !(b.min_x.is_finite()
                && b.min_z.is_finite()
                && b.max_x.is_finite()
                && b.max_z.is_finite())
                || b.min_x > b.max_x
                || b.min_z > b.max_z
        }) {
            return None;
        }
        let grid_x = boxes.iter().map(|b| grid_cell(b.min_x)).min().unwrap_or(0);
        let grid_z = boxes.iter().map(|b| grid_cell(b.min_z)).min().unwrap_or(0);
        let columns = boxes
            .iter()
            .map(|b| grid_cell(b.max_x) - grid_x + 1)
            .max()
            .unwrap_or(0);
        let rows = boxes
            .iter()
            .map(|b| grid_cell(b.max_z) - grid_z + 1)
            .max()
            .unwrap_or(0);
        let cells = usize::try_from(columns.checked_mul(rows)?).ok()?;
        let mut counts = vec![0u32; cells + 1];
        let span = |b: &TopBox| {
            (
                grid_cell(b.min_x) - grid_x,
                grid_cell(b.max_x) - grid_x,
                grid_cell(b.min_z) - grid_z,
                grid_cell(b.max_z) - grid_z,
            )
        };
        for b in &boxes {
            let (x0, x1, z0, z1) = span(b);
            for row in z0..=z1 {
                for column in x0..=x1 {
                    counts[(row * columns + column) as usize + 1] += 1;
                }
            }
        }
        for cell in 1..counts.len() {
            counts[cell] += counts[cell - 1];
        }
        let mut members = vec![0u32; counts[cells] as usize];
        let mut fill = counts.clone();
        for (index, b) in boxes.iter().enumerate() {
            let (x0, x1, z0, z1) = span(b);
            for row in z0..=z1 {
                for column in x0..=x1 {
                    let cell = (row * columns + column) as usize;
                    members[fill[cell] as usize] = index as u32;
                    fill[cell] += 1;
                }
            }
        }
        Some(TopsBody {
            boxes,
            road,
            grid_x,
            grid_z,
            columns,
            rows,
            starts: counts,
            members,
        })
    }

    fn near(&self, local_x: f64, local_z: f64) -> &[u32] {
        let column = grid_cell(local_x) - self.grid_x;
        let row = grid_cell(local_z) - self.grid_z;
        if column < 0 || row < 0 || column >= self.columns || row >= self.rows {
            return &[];
        }
        let cell = (row * self.columns + column) as usize;
        &self.members[self.starts[cell] as usize..self.starts[cell + 1] as usize]
    }
}

#[derive(Clone)]
struct Placed {
    id: i32,
    body: Rc<TopsBody>,
    x: f64,
    z: f64,
    y_ldu: f64,
    cos: f64,
    sin: f64,
    min_x: f64,
    max_x: f64,
    min_z: f64,
    max_z: f64,
}

impl Placed {
    fn contains(&self, x: f64, z: f64) -> bool {
        x >= self.min_x && x <= self.max_x && z >= self.min_z && z <= self.max_z
    }

    fn top_over(&self, x: f64, z: f64) -> f64 {
        let mut top = f64::NEG_INFINITY;
        if !self.contains(x, z) {
            return top;
        }
        let local_x = self.cos * (x - self.x) - self.sin * (z - self.z);
        let local_z = self.sin * (x - self.x) + self.cos * (z - self.z);
        for &b in self.body.near(local_x, local_z) {
            let b = &self.body.boxes[b as usize];
            let ax = self.x + self.cos * b.min_x + self.sin * b.min_z;
            let az = self.z - self.sin * b.min_x + self.cos * b.min_z;
            let bx = self.x + self.cos * b.max_x + self.sin * b.max_z;
            let bz = self.z - self.sin * b.max_x + self.cos * b.max_z;
            let over = x >= ax.min(bx) && x <= ax.max(bx) && z >= az.min(bz) && z <= az.max(bz);
            if over {
                top = top.max(self.y_ldu + b.rest_top);
            }
        }
        top
    }
}

pub struct PlacedPose {
    pub x: i32,
    pub z: i32,
    pub y_plates: i32,
    pub rot: u8,
    pub min_x: f64,
    pub max_x: f64,
    pub min_z: f64,
    pub max_z: f64,
}

fn chunk_of(ldu: f64) -> i64 {
    (ldu / f64::from(CHUNK_LDU)).floor() as i64
}

#[derive(Default)]
pub(crate) struct PlacedTops {
    placed: FxHashMap<i32, Placed>,
    chunks: FxHashMap<(i64, i64), Vec<i32>>,
}

fn round_half_up(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn top_in_sixteenths(top_ldu: f64) -> f64 {
    let sixteenths = top_ldu * SIXTEENTHS;
    let whole = round_half_up(sixteenths);
    if (sixteenths - whole).abs() <= IDENTIFIED_SIXTEENTHS {
        whole
    } else {
        sixteenths
    }
}

impl PlacedTops {
    pub fn place(&mut self, id: i32, body: Rc<TopsBody>, pose: &PlacedPose) {
        self.remove(id);
        let placed = Placed {
            id,
            body,
            x: f64::from(pose.x),
            z: f64::from(pose.z),
            y_ldu: f64::from(pose.y_plates) * f64::from(PLATE_LDU),
            cos: cos_of(pose.rot) as f64,
            sin: sin_of(pose.rot) as f64,
            min_x: pose.min_x,
            max_x: pose.max_x,
            min_z: pose.min_z,
            max_z: pose.max_z,
        };
        for cz in chunk_of(placed.min_z)..=chunk_of(placed.max_z) {
            for cx in chunk_of(placed.min_x)..=chunk_of(placed.max_x) {
                self.chunks.entry((cx, cz)).or_default().push(id);
            }
        }
        self.placed.insert(id, placed);
    }

    pub fn remove(&mut self, id: i32) -> bool {
        let Some(placed) = self.placed.remove(&id) else {
            return false;
        };
        for cz in chunk_of(placed.min_z)..=chunk_of(placed.max_z) {
            for cx in chunk_of(placed.min_x)..=chunk_of(placed.max_x) {
                let Some(models) = self.chunks.get_mut(&(cx, cz)) else {
                    continue;
                };
                if let Some(at) = models.iter().position(|&model| model == id) {
                    models.remove(at);
                }
                if models.is_empty() {
                    self.chunks.remove(&(cx, cz));
                }
            }
        }
        true
    }

    pub fn clear(&mut self) {
        self.placed.clear();
        self.chunks.clear();
    }

    fn over(&self, x: f64, z: f64) -> impl Iterator<Item = &Placed> {
        self.chunks
            .get(&(chunk_of(x), chunk_of(z)))
            .into_iter()
            .flatten()
            .filter_map(move |id| self.placed.get(id).filter(|placed| placed.contains(x, z)))
    }

    pub fn resting_y_plates(&self, x: i32, z: i32, table_plates: i32) -> i32 {
        let (x, z) = (f64::from(x), f64::from(z));
        let top = self
            .over(x, z)
            .map(|placed| placed.top_over(x, z))
            .fold(f64::NEG_INFINITY, f64::max);
        if !top.is_finite() {
            return table_plates;
        }
        table_plates.max((top / f64::from(PLATE_LDU)).floor() as i32)
    }
}

impl Surroundings for PlacedTops {
    fn beside_at(&self, cell_x: i32, cell_z: i32, from_x: i32, from_z: i32) -> Option<(i32, f64)> {
        let x = f64::from(cell_x) * f64::from(STUD_LDU) + HALF_STUD;
        let z = f64::from(cell_z) * f64::from(STUD_LDU) + HALF_STUD;
        let from_centre_x = f64::from(from_x) * f64::from(STUD_LDU) + HALF_STUD;
        let from_centre_z = f64::from(from_z) * f64::from(STUD_LDU) + HALF_STUD;
        let mut beside: Option<(i32, f64)> = None;
        for placed in self.over(x, z) {
            if placed.body.road {
                continue;
            }
            let at = placed.top_over(x, z);
            let highest = beside.map_or(f64::NEG_INFINITY, |(_, top)| top);
            if at <= highest || placed.top_over(from_centre_x, from_centre_z) != f64::NEG_INFINITY {
                continue;
            }
            beside = Some((placed.id, at));
        }
        beside.map(|(id, top)| (id, top_in_sixteenths(top)))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CellVolumes {
    pub cell_x: Vec<i32>,
    pub cell_z: Vec<i32>,
    pub bottom_ldu: Vec<i32>,
    pub top_ldu: Vec<i32>,
}
