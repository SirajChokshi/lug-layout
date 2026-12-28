use std::cell::RefCell;

use brick_math::units::CHUNK_LDU;
use rustc_hash::FxHashMap;

use crate::polygon::{
    boxes_overlap, contains, edge_normals, outline_box, overlaps_outside, polygons_overlap, Polygon,
};

pub const NO_OBSTACLE: i32 = -1;
pub const RUN_CROSSING: i32 = -2;
const FIRST_STUDLESS_TOP: i32 = -3;
const CELL_LDU: f64 = CHUNK_LDU as f64;
const MIN_CELL: f64 = -3_355_444.0;
const MAX_CELL: f64 = 3_355_443.0;

pub fn studless_top_blocker(id: i32) -> i32 {
    FIRST_STUDLESS_TOP - id
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ClearanceError {
    CellOutOfRange { x: f64, z: f64 },
}

#[derive(Clone, Copy)]
struct CellRange {
    x0: i32,
    z0: i32,
    x1: i32,
    z1: i32,
}

fn cell_of(ldu: f64) -> Option<i32> {
    let cell = (ldu / CELL_LDU).floor();
    (MIN_CELL..=MAX_CELL).contains(&cell).then_some(cell as i32)
}

fn cell_range(bounds: &[f64; 4], x: f64, z: f64) -> Result<CellRange, ClearanceError> {
    let (min_x, min_z, max_x, max_z) = (bounds[0] + x, bounds[1] + z, bounds[2] + x, bounds[3] + z);
    match (
        cell_of(min_x),
        cell_of(min_z),
        cell_of(max_x),
        cell_of(max_z),
    ) {
        (Some(x0), Some(z0), Some(x1), Some(z1)) => Ok(CellRange { x0, z0, x1, z1 }),
        _ => Err(ClearanceError::CellOutOfRange { x: min_x, z: min_z }),
    }
}

#[derive(Clone, Copy)]
pub struct Placed<'a> {
    pub outline: Polygon<'a>,
    pub bounds: &'a [f64; 4],
    pub x: f64,
    pub z: f64,
}

#[derive(Default)]
struct Scratch {
    visit: Vec<u32>,
    generation: u32,
    placed: Vec<f64>,
    beyond: Vec<f64>,
    shifted: Vec<f64>,
}

#[derive(Default)]
pub struct Clearance {
    points: Vec<f64>,
    normals: Vec<f64>,
    starts: Vec<usize>,
    boxes: Vec<[f64; 4]>,
    cells: FxHashMap<(i32, i32), Vec<u32>>,
    scratch: RefCell<Scratch>,
}

#[derive(Default)]
pub struct ClearanceTail {
    points: Vec<f64>,
    lengths: Vec<usize>,
}

impl Clearance {
    pub fn with_room() -> Self {
        const ROOM: usize = 1 << 8;
        Clearance {
            points: Vec::with_capacity(ROOM * 8),
            normals: Vec::with_capacity(ROOM * 8),
            starts: Vec::with_capacity(ROOM),
            boxes: Vec::with_capacity(ROOM),
            cells: FxHashMap::default(),
            scratch: RefCell::new(Scratch {
                visit: Vec::with_capacity(ROOM),
                generation: 0,
                placed: Vec::with_capacity(ROOM),
                beyond: Vec::with_capacity(ROOM),
                shifted: Vec::with_capacity(ROOM),
            }),
        }
    }

    pub fn count(&self) -> usize {
        self.boxes.len()
    }

    fn outline(&self, id: usize) -> Polygon<'_> {
        let end = self
            .starts
            .get(id + 1)
            .copied()
            .unwrap_or(self.points.len());
        let start = self.starts[id];
        Polygon {
            points: &self.points[start..end],
            normals: &self.normals[start..end],
        }
    }

    pub fn add_shifted(
        &mut self,
        outline: &[f64],
        x: f64,
        z: f64,
    ) -> Result<usize, ClearanceError> {
        let mut shifted = std::mem::take(&mut self.scratch.borrow_mut().shifted);
        shifted.clear();
        for &[px, pz] in outline.as_chunks::<2>().0 {
            shifted.push(x + px);
            shifted.push(z + pz);
        }
        let added = self.add(&shifted);
        self.scratch.borrow_mut().shifted = shifted;
        added
    }

    pub fn add(&mut self, outline: &[f64]) -> Result<usize, ClearanceError> {
        let id = self.boxes.len();
        let bounds = outline_box(outline);
        let range = cell_range(&bounds, 0.0, 0.0)?;
        self.starts.push(self.points.len());
        self.points.extend_from_slice(outline);
        edge_normals(outline, &mut self.normals);
        self.boxes.push(bounds);
        for cx in range.x0..=range.x1 {
            for cz in range.z0..=range.z1 {
                self.cells.entry((cx, cz)).or_default().push(id as u32);
            }
        }
        Ok(id)
    }

    pub fn detach_tail(&mut self, count: usize, tail: &mut ClearanceTail) {
        tail.points.clear();
        tail.lengths.clear();
        for id in count..self.boxes.len() {
            let outline = self.outline(id).points;
            tail.points.extend_from_slice(outline);
            tail.lengths.push(outline.len());
        }
        self.truncate(count);
    }

    pub fn attach_tail(
        &mut self,
        count: usize,
        tail: &ClearanceTail,
    ) -> Result<(), ClearanceError> {
        self.truncate(count);
        let mut start = 0;
        for &length in &tail.lengths {
            self.add(&tail.points[start..start + length])?;
            start += length;
        }
        Ok(())
    }

    pub fn truncate(&mut self, count: usize) {
        while self.boxes.len() > count {
            let id = self.boxes.len() - 1;
            if let Ok(range) = cell_range(&self.boxes[id], 0.0, 0.0) {
                for cx in range.x0..=range.x1 {
                    for cz in range.z0..=range.z1 {
                        if let Some(members) = self.cells.get_mut(&(cx, cz)) {
                            if members.last() == Some(&(id as u32)) {
                                members.pop();
                            }
                        }
                    }
                }
            }
            self.boxes.pop();
            let start = self.starts.pop().unwrap_or(0);
            self.points.truncate(start);
            self.normals.truncate(start);
        }
    }

    pub fn blocker(&self, placed: Placed<'_>, joined: [i32; 2]) -> Result<i32, ClearanceError> {
        self.blocker_except(placed, &joined, &[])
    }

    pub fn blocker_except(
        &self,
        placed: Placed<'_>,
        joined: &[i32],
        skipped: &[i32],
    ) -> Result<i32, ClearanceError> {
        self.first_overlap(placed, self, joined, skipped, true)
    }

    pub fn blocker_beside_joins(
        &self,
        placed: Placed<'_>,
        joined_in: &Clearance,
        joined: [i32; 2],
    ) -> Result<i32, ClearanceError> {
        self.first_overlap(placed, joined_in, &joined, &[], false)
    }

    pub fn overlaps_into(
        &self,
        placed: Placed<'_>,
        out: &mut Vec<i32>,
    ) -> Result<(), ClearanceError> {
        out.clear();
        let Placed {
            outline,
            bounds,
            x,
            z,
        } = placed;
        let range = cell_range(bounds, x, z)?;
        let mut scratch = self.scratch.borrow_mut();
        if scratch.visit.len() < self.boxes.len() {
            scratch.visit.resize(self.boxes.len(), 0);
        }
        scratch.generation = scratch.generation.wrapping_add(1);
        if scratch.generation == u32::MAX {
            scratch.visit.fill(0);
            scratch.generation = 1;
        }
        let generation = scratch.generation;
        for cx in range.x0..=range.x1 {
            for cz in range.z0..=range.z1 {
                let Some(members) = self.cells.get(&(cx, cz)) else {
                    continue;
                };
                for &member in members {
                    let id = member as usize;
                    if scratch.visit[id] == generation {
                        continue;
                    }
                    scratch.visit[id] = generation;
                    if boxes_overlap(bounds, x, z, &self.boxes[id])
                        && polygons_overlap(outline, x, z, self.outline(id), 0.0, 0.0)
                    {
                        out.push(id as i32);
                    }
                }
            }
        }
        out.sort_unstable();
        Ok(())
    }

    pub fn covering(&self, x: f64, z: f64, out: &mut Vec<i32>) -> Result<(), ClearanceError> {
        out.clear();
        let range = cell_range(&[x, z, x, z], 0.0, 0.0)?;
        for cx in range.x0..=range.x1 {
            for cz in range.z0..=range.z1 {
                let Some(members) = self.cells.get(&(cx, cz)) else {
                    continue;
                };
                for &member in members {
                    let id = member as i32;
                    if contains(self.outline(member as usize).points, x, z) && !out.contains(&id) {
                        out.push(id);
                    }
                }
            }
        }
        Ok(())
    }

    pub fn covers(&self, x: f64, z: f64) -> Result<bool, ClearanceError> {
        let range = cell_range(&[x, z, x, z], 0.0, 0.0)?;
        Ok((range.x0..=range.x1)
            .flat_map(|cx| (range.z0..=range.z1).map(move |cz| (cx, cz)))
            .filter_map(|cell| self.cells.get(&cell))
            .flatten()
            .any(|&member| contains(self.outline(member as usize).points, x, z)))
    }

    fn first_overlap(
        &self,
        placed: Placed<'_>,
        joined_in: &Clearance,
        joined: &[i32],
        skipped: &[i32],
        joined_here: bool,
    ) -> Result<i32, ClearanceError> {
        let Placed {
            outline,
            bounds,
            x,
            z,
        } = placed;
        let range = cell_range(bounds, x, z)?;
        let generation = {
            let mut scratch = self.scratch.borrow_mut();
            if scratch.visit.len() < self.boxes.len() {
                scratch.visit.resize(self.boxes.len(), 0);
            }
            scratch.generation = scratch.generation.wrapping_add(1);
            if scratch.generation == u32::MAX {
                scratch.visit.fill(0);
                scratch.generation = 1;
            }
            let generation = scratch.generation;
            let here: &[i32] = if joined_here { joined } else { &[] };
            for &id in here.iter().chain(skipped) {
                if id >= 0 && (id as usize) < self.boxes.len() {
                    scratch.visit[id as usize] = generation;
                }
            }
            generation
        };
        let mut found = NO_OBSTACLE;
        for cx in range.x0..=range.x1 {
            for cz in range.z0..=range.z1 {
                let Some(members) = self.cells.get(&(cx, cz)) else {
                    continue;
                };
                for &member in members {
                    let id = member as i32;
                    if found != NO_OBSTACLE && id >= found {
                        break;
                    }
                    {
                        let mut scratch = self.scratch.borrow_mut();
                        if scratch.visit[member as usize] == generation {
                            continue;
                        }
                        scratch.visit[member as usize] = generation;
                    }
                    if !boxes_overlap(bounds, x, z, &self.boxes[member as usize]) {
                        continue;
                    }
                    let other = self.outline(member as usize);
                    if !polygons_overlap(outline, x, z, other, 0.0, 0.0) {
                        continue;
                    }
                    if !joined_in.inside_joined(placed, other, joined) {
                        found = id;
                    }
                }
                if found == 0 {
                    return Ok(found);
                }
            }
        }
        Ok(found)
    }

    fn inside_joined(&self, placed_piece: Placed<'_>, other: Polygon<'_>, joined: &[i32]) -> bool {
        let Placed { outline, x, z, .. } = placed_piece;
        let mut scratch = self.scratch.borrow_mut();
        let Scratch { placed, beyond, .. } = &mut *scratch;
        let mut is_placed = false;
        for &id in joined {
            if id < 0 || id as usize >= self.boxes.len() {
                continue;
            }
            if !is_placed {
                placed.clear();
                for &[px, pz] in outline.points.as_chunks::<2>().0 {
                    placed.push(px + x);
                    placed.push(pz + z);
                }
                is_placed = true;
            }
            if !overlaps_outside(placed, other, self.outline(id as usize).points, beyond) {
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIDE: f64 = 20.0;

    fn square(x: f64, z: f64) -> [f64; 8] {
        [x, z, x + SIDE, z, x + SIDE, z + SIDE, x, z + SIDE]
    }

    fn blocker_at(clearance: &Clearance, x: f64, z: f64, joined: [i32; 2]) -> i32 {
        let outline = square(0.0, 0.0);
        let mut normals = Vec::new();
        edge_normals(&outline, &mut normals);
        let bounds = outline_box(&outline);
        let placed = Placed {
            outline: Polygon {
                points: &outline,
                normals: &normals,
            },
            bounds: &bounds,
            x,
            z,
        };
        clearance.blocker(placed, joined).unwrap()
    }

    #[test]
    fn names_the_lowest_overlapping_outline_whichever_cell_it_is_met_in() {
        let mut clearance = Clearance::default();
        let seam = CELL_LDU;
        assert_eq!(clearance.add(&square(seam + 1.0, 0.0)), Ok(0));
        assert_eq!(clearance.add(&square(seam - 25.0, 0.0)), Ok(1));
        assert_eq!(clearance.add(&square(seam - 8.0, 0.0)), Ok(2));
        assert_eq!(
            blocker_at(&clearance, seam - 10.0, 0.0, [NO_OBSTACLE; 2]),
            0
        );
        assert_eq!(
            blocker_at(&clearance, seam - 40.0, 0.0, [NO_OBSTACLE; 2]),
            1
        );
        assert_eq!(
            blocker_at(&clearance, seam - 30.0, 0.0, [NO_OBSTACLE; 2]),
            1
        );
        assert_eq!(
            blocker_at(&clearance, 2.0 * seam, 0.0, [NO_OBSTACLE; 2]),
            NO_OBSTACLE
        );
    }

    #[test]
    fn a_joined_outline_never_blocks_and_an_outline_inside_it_neither() {
        let mut clearance = Clearance::default();
        let joined = clearance.add(&square(0.0, 0.0)).unwrap() as i32;
        let wide = [
            -SIDE,
            -SIDE,
            3.0 * SIDE,
            -SIDE,
            3.0 * SIDE,
            3.0 * SIDE,
            -SIDE,
            3.0 * SIDE,
        ];
        let inside = clearance.add(&wide).unwrap() as i32;
        assert_eq!(blocker_at(&clearance, 5.0, 5.0, [NO_OBSTACLE; 2]), joined);
        assert_eq!(
            blocker_at(&clearance, 5.0, 5.0, [joined, NO_OBSTACLE]),
            inside
        );
        assert_eq!(
            blocker_at(&clearance, 5.0, 5.0, [joined, inside]),
            NO_OBSTACLE
        );
    }

    #[test]
    fn a_skipped_outline_lets_the_next_one_block() {
        let mut clearance = Clearance::default();
        clearance.add(&square(0.0, 0.0)).unwrap();
        clearance.add(&square(5.0, 5.0)).unwrap();
        let outline = square(0.0, 0.0);
        let mut normals = Vec::new();
        edge_normals(&outline, &mut normals);
        let bounds = outline_box(&outline);
        let placed = Placed {
            outline: Polygon {
                points: &outline,
                normals: &normals,
            },
            bounds: &bounds,
            x: 2.0,
            z: 2.0,
        };
        let joined = [NO_OBSTACLE; 2];
        assert_eq!(clearance.blocker_except(placed, &joined, &[]), Ok(0));
        assert_eq!(clearance.blocker_except(placed, &joined, &[0]), Ok(1));
        assert_eq!(
            clearance.blocker_except(placed, &joined, &[0, 1]),
            Ok(NO_OBSTACLE)
        );
        assert_eq!(clearance.blocker_except(placed, &joined, &[1]), Ok(0));
    }

    #[test]
    fn truncating_forgets_the_outlines_added_since() {
        let mut clearance = Clearance::default();
        clearance.add(&square(0.0, 0.0)).unwrap();
        clearance.add(&square(5.0 * SIDE, 0.0)).unwrap();
        assert_eq!(blocker_at(&clearance, 5.0 * SIDE, 0.0, [NO_OBSTACLE; 2]), 1);
        clearance.truncate(1);
        assert_eq!(clearance.count(), 1);
        assert_eq!(
            blocker_at(&clearance, 5.0 * SIDE, 0.0, [NO_OBSTACLE; 2]),
            NO_OBSTACLE
        );
        assert_eq!(clearance.add(&square(5.0 * SIDE, 0.0)), Ok(1));
        assert_eq!(blocker_at(&clearance, 5.0 * SIDE, 0.0, [NO_OBSTACLE; 2]), 1);
    }

    #[test]
    fn refuses_an_outline_past_the_cell_range_and_keeps_the_rest() {
        let mut clearance = Clearance::default();
        clearance.add(&square(0.0, 0.0)).unwrap();
        let beyond = (MAX_CELL + 1.0) * CELL_LDU;
        assert!(matches!(
            clearance.add(&square(beyond, 0.0)),
            Err(ClearanceError::CellOutOfRange { .. })
        ));
        assert_eq!(clearance.count(), 1);
        assert_eq!(blocker_at(&clearance, 0.0, 0.0, [NO_OBSTACLE; 2]), 0);
    }

    #[test]
    fn studless_tops_are_named_below_the_run_crossing() {
        assert_eq!(studless_top_blocker(0), RUN_CROSSING - 1);
        assert!(studless_top_blocker(7) < studless_top_blocker(0));
    }
}
