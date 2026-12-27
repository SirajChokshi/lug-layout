use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::surface_contact::{box_meets_part, parts_cross, Frame, Surfaces};
use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};

const CHUNK_STUDS: i32 = 32;
const BUCKET_CELLS: i32 = 4;
const BUCKETS_PER_SIDE: i32 = CHUNK_STUDS / BUCKET_CELLS;
const BUCKETS: usize = (BUCKETS_PER_SIDE * BUCKETS_PER_SIDE) as usize;
const NONE: i32 = -1;
const CELL_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
const HALF_CELL_SIXTEENTHS: i32 = CELL_SIXTEENTHS / 2;
const HALF_STUD_LDU: i32 = STUD_LDU / 2;
const TURNS: u8 = 4;
pub const NO_PARTS: i32 = -1;
pub const NO_PART_INSTANCE: i32 = -1;
pub const NO_OVERLAP: i32 = -1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeError {
    UnknownVolumes(u64),
    NotIndexed(u32),
    OutsideFootprint { cell_x: i32, cell_z: i32 },
    ShapeChanged,
    MissingFromBucket { row: u32 },
    BadParts,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CellParts {
    pub start: Vec<u32>,
    pub instance: Vec<i32>,
    pub cell_box: Vec<[i32; 4]>,
    pub height_box: Vec<[i32; 2]>,
    pub surfaces: Rc<Surfaces>,
    pub owners: Rc<[i32]>,
}

impl CellParts {
    pub fn check(&self) -> Result<(), VolumeError> {
        let entries = self.instance.len();
        let fits = self.cell_box.len() == entries
            && self.height_box.len() == entries
            && self.start.windows(2).all(|w| w[0] <= w[1])
            && self
                .start
                .last()
                .is_none_or(|&last| last as usize <= entries);
        if fits {
            Ok(())
        } else {
            Err(VolumeError::BadParts)
        }
    }

    fn owner_of(&self, instance: i32) -> i32 {
        if self.owners.is_empty() {
            return instance;
        }
        usize::try_from(instance)
            .ok()
            .and_then(|i| self.owners.get(i).copied())
            .unwrap_or(NO_PART_INSTANCE)
    }

    pub(crate) fn range(&self, at: i32) -> std::ops::Range<usize> {
        if at == NO_PARTS {
            return 0..0;
        }
        let at = at as usize;
        match (self.start.get(at), self.start.get(at + 1)) {
            (Some(&from), Some(&to)) => from as usize..to as usize,
            _ => 0..0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalVolumes {
    pub cell_x: Vec<i32>,
    pub cell_z: Vec<i32>,
    pub bottom_ldu: Vec<i32>,
    pub top_ldu: Vec<i32>,
    pub parts_at: Vec<i32>,
    pub parts: Rc<CellParts>,
    pub turn: u8,
    pub sixteenths_up: i32,
}

impl LocalVolumes {
    pub fn count(&self) -> usize {
        self.cell_x.len()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VolumePose {
    pub x: i32,
    pub z: i32,
    pub y_plates: i32,
    pub rot: u8,
}

#[derive(Debug, Clone, Default)]
pub struct PosedCells {
    pub cell_x: Vec<i32>,
    pub cell_z: Vec<i32>,
    pub bottom_ldu: Vec<i32>,
    pub top_ldu: Vec<i32>,
    pub parts_at: Vec<i32>,
    pub parts: Rc<CellParts>,
    pub turn: u8,
    pub sixteenths_up: i32,
    pub frame: Frame,
}

fn surface_frame(local: &LocalVolumes, pose: VolumePose) -> Frame {
    let rot = if pose.rot < TURNS { pose.rot } else { 0 };
    let (lc, ls) = (
        f64::from(turn_cos(local.turn % TURNS)),
        f64::from(turn_sin(local.turn % TURNS)),
    );
    let (pc, ps) = (f64::from(turn_cos(rot)), f64::from(turn_sin(rot)));
    Frame {
        cos: pc * lc - ps * ls,
        sin: pc * ls + ps * lc,
        x: f64::from(pose.x),
        y: f64::from(pose.y_plates * PLATE_LDU)
            + f64::from(local.sixteenths_up) / f64::from(SIXTEENTHS_PER_LDU),
        z: f64::from(pose.z),
    }
}

pub(crate) fn turn_cos(rot: u8) -> i32 {
    [1, 0, -1, 0][usize::from(rot % TURNS)]
}

pub(crate) fn turn_sin(rot: u8) -> i32 {
    [0, 1, 0, -1][usize::from(rot % TURNS)]
}

fn turning(pose: VolumePose) -> (i32, i32) {
    let rot = if pose.rot < TURNS { pose.rot } else { 0 };
    (turn_cos(rot), turn_sin(rot))
}

pub fn posed_cell(cell_x: i32, cell_z: i32, pose: VolumePose) -> (i32, i32) {
    let (cos, sin) = turning(pose);
    let (origin_x, origin_z) = posed_origin(pose);
    (
        origin_x + cos * cell_x + sin * cell_z,
        origin_z - sin * cell_x + cos * cell_z,
    )
}

fn posed_origin(pose: VolumePose) -> (i32, i32) {
    let (cos, sin) = turning(pose);
    (
        ((cos + sin) * HALF_STUD_LDU + pose.x).div_euclid(STUD_LDU),
        ((cos - sin) * HALF_STUD_LDU + pose.z).div_euclid(STUD_LDU),
    )
}

pub fn unposed_cell(cell_x: i32, cell_z: i32, pose: VolumePose) -> (i32, i32) {
    let (cos, sin) = turning(pose);
    let (origin_x, origin_z) = posed_cell(0, 0, pose);
    let (dx, dz) = (cell_x - origin_x, cell_z - origin_z);
    (cos * dx - sin * dz, sin * dx + cos * dz)
}

impl PosedCells {
    pub fn count(&self) -> usize {
        self.cell_x.len()
    }

    pub fn place(&mut self, local: &LocalVolumes, pose: VolumePose) {
        let rot = if pose.rot < TURNS { pose.rot } else { 0 };
        let (cos, sin) = (turn_cos(rot), turn_sin(rot));
        let (origin_x, origin_z) = posed_origin(pose);
        let y_ldu = pose.y_plates * PLATE_LDU;
        self.cell_x.clear();
        self.cell_z.clear();
        self.bottom_ldu.clear();
        self.top_ldu.clear();
        self.parts_at.clear();
        for c in 0..local.count() {
            let (cell_x, cell_z) = (local.cell_x[c], local.cell_z[c]);
            self.cell_x.push(origin_x + cos * cell_x + sin * cell_z);
            self.cell_z.push(origin_z - sin * cell_x + cos * cell_z);
            self.bottom_ldu.push(local.bottom_ldu[c] + y_ldu);
            self.top_ldu.push(local.top_ldu[c] + y_ldu);
            self.parts_at.push(local.parts_at[c]);
        }
        self.parts = Rc::clone(&local.parts);
        self.turn = (local.turn + rot) % TURNS;
        self.sixteenths_up = local.sixteenths_up + y_ldu * SIXTEENTHS_PER_LDU;
        self.frame = surface_frame(local, pose);
    }

    pub fn cell_boxes(&self, cell: usize, mut visit: impl FnMut(CellBox)) {
        if self.parts.range(self.parts_at[cell]).is_empty() {
            let (x, z) = self.corner(cell);
            visit(CellBox {
                plan: [x, z, x + CELL_SIXTEENTHS, z + CELL_SIXTEENTHS],
                bottom: self.bottom_ldu[cell] * SIXTEENTHS_PER_LDU,
                top: self.top_ldu[cell] * SIXTEENTHS_PER_LDU,
            });
            return;
        }
        self.part_boxes(cell, |_, b| visit(b));
    }

    pub fn part_boxes(&self, cell: usize, mut visit: impl FnMut(i32, CellBox)) {
        let (x, z) = self.corner(cell);
        for h in self.parts.range(self.parts_at[cell]) {
            let b = turned_cell_box(self.parts.cell_box[h], self.turn);
            let own = CellBox {
                plan: [x + b[0], z + b[1], x + b[2], z + b[3]],
                bottom: self.parts.height_box[h][0] + self.sixteenths_up,
                top: self.parts.height_box[h][1] + self.sixteenths_up,
            };
            visit(self.parts.instance[h], own);
        }
    }

    fn corner(&self, cell: usize) -> (i32, i32) {
        (
            self.cell_x[cell] * CELL_SIXTEENTHS,
            self.cell_z[cell] * CELL_SIXTEENTHS,
        )
    }

    pub fn slab_under(&mut self, cell_x: i32, cell_z: i32, bottom_ldu: i32) {
        self.cell_x = vec![cell_x];
        self.cell_z = vec![cell_z];
        self.bottom_ldu = vec![bottom_ldu - 1];
        self.top_ldu = vec![bottom_ldu];
        self.parts_at = vec![0];
        self.parts = Rc::new(CellParts {
            start: vec![0, 1],
            instance: vec![NO_PART_INSTANCE],
            cell_box: vec![[0, 0, CELL_SIXTEENTHS, CELL_SIXTEENTHS]],
            height_box: vec![[
                (bottom_ldu - 1) * SIXTEENTHS_PER_LDU,
                bottom_ldu * SIXTEENTHS_PER_LDU,
            ]],
            surfaces: Rc::default(),
            owners: Rc::from([]),
        });
        self.turn = 0;
        self.sixteenths_up = 0;
        self.frame = Frame::default();
    }

    fn bounds(&self) -> (i32, i32, i32, i32) {
        let mut x0 = 0;
        let mut z0 = 0;
        let mut x1 = -1;
        let mut z1 = -1;
        for c in 0..self.count() {
            let (x, z) = (self.cell_x[c], self.cell_z[c]);
            if c == 0 || x < x0 {
                x0 = x;
            }
            if c == 0 || z < z0 {
                z0 = z;
            }
            if c == 0 || x > x1 {
                x1 = x;
            }
            if c == 0 || z > z1 {
                z1 = z;
            }
        }
        (x0, z0, x1 - x0 + 1, z1 - z0 + 1)
    }
}

#[derive(Debug)]
pub struct FootprintGrid {
    width: i32,
    depth: i32,
    bottom_ldu: Vec<i32>,
    top_ldu: Vec<i32>,
    parts_at: Vec<i32>,
    parts: Rc<CellParts>,
    turn: u8,
    sixteenths_up: i32,
    frame: Frame,
    lowest: i32,
}

impl FootprintGrid {
    fn of(
        world: &PosedCells,
        cell_x0: i32,
        cell_z0: i32,
        width: i32,
        depth: i32,
        y_ldu: i32,
    ) -> Result<Self, VolumeError> {
        let cells = (width.max(0) * depth.max(0)) as usize;
        let mut bottom_ldu = vec![0; cells];
        let mut top_ldu = vec![0; cells];
        let mut parts_at = vec![NO_PARTS; cells];
        let mut lowest = i32::MAX;
        for c in 0..world.count() {
            let (bottom, top) = (world.bottom_ldu[c], world.top_ldu[c]);
            if top <= bottom {
                continue;
            }
            world.cell_boxes(c, |b| {
                lowest = lowest.min(b.bottom - y_ldu * SIXTEENTHS_PER_LDU)
            });
            let i = world.cell_x[c] - cell_x0;
            let j = world.cell_z[c] - cell_z0;
            if i < 0 || j < 0 || i >= width || j >= depth {
                return Err(VolumeError::OutsideFootprint {
                    cell_x: cell_x0 + i,
                    cell_z: cell_z0 + j,
                });
            }
            let k = (j * width + i) as usize;
            bottom_ldu[k] = bottom - y_ldu;
            top_ldu[k] = top - y_ldu;
            parts_at[k] = world.parts_at[c];
        }
        Ok(Self {
            width,
            depth,
            bottom_ldu,
            top_ldu,
            parts_at,
            parts: Rc::clone(&world.parts),
            turn: world.turn,
            sixteenths_up: world.sixteenths_up - y_ldu * SIXTEENTHS_PER_LDU,
            frame: Frame {
                x: world.frame.x - f64::from(cell_x0 * STUD_LDU),
                y: world.frame.y - f64::from(y_ldu),
                z: world.frame.z - f64::from(cell_z0 * STUD_LDU),
                ..world.frame
            },
            lowest,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CellBox {
    pub plan: [i32; 4],
    pub bottom: i32,
    pub top: i32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OverlapHit {
    pub owner: i32,
    pub instance: i32,
    pub bottom_sixteenths: i32,
    pub top_sixteenths: i32,
    pub cell_x: i32,
    pub cell_z: i32,
    pub candidate_instance: i32,
    pub candidate_bottom_sixteenths: i32,
    pub candidate_top_sixteenths: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ZoneCover {
    pub owner: i32,
    pub cell_x0: i32,
    pub cell_z0: i32,
    pub cell_x1: i32,
    pub cell_z1: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Deferred {
    pub owner: i32,
    pub cell_x: i32,
    pub cell_z: i32,
    pub held_cell: i32,
}

#[derive(Debug, Default)]
pub struct Exemptions {
    pub moving: Option<i32>,
    pub withheld: FxHashSet<i32>,
    pub zones: Vec<ZoneCover>,
    pub deferred: Vec<Deferred>,
}

impl Exemptions {
    pub fn bystands(&self, owner: i32) -> bool {
        self.moving == Some(owner) || (!self.withheld.is_empty() && self.withheld.contains(&owner))
    }

    fn covers(&self, owner: i32, cell_x: i32, cell_z: i32) -> bool {
        self.zones.iter().any(|zone| {
            zone.owner == owner
                && cell_x >= zone.cell_x0
                && cell_x < zone.cell_x1
                && cell_z >= zone.cell_z0
                && cell_z < zone.cell_z1
        })
    }

    fn defer(&mut self, owner: i32, cell_x: i32, cell_z: i32, held_cell: i32) {
        let known = self
            .deferred
            .iter()
            .any(|d| d.owner == owner && d.cell_x == cell_x && d.cell_z == cell_z);
        if !known {
            self.deferred.push(Deferred {
                owner,
                cell_x,
                cell_z,
                held_cell,
            });
        }
    }

    fn exempts(&mut self, owner: i32, cell_x: i32, cell_z: i32, held_cell: i32) -> bool {
        if self.bystands(owner) {
            return true;
        }
        if !self.covers(owner, cell_x, cell_z) {
            return false;
        }
        self.defer(owner, cell_x, cell_z, held_cell);
        true
    }
}

#[derive(Debug)]
pub enum Ignore<'a> {
    Exempt(&'a mut Exemptions),
    Bystanders(&'a Exemptions),
    Owner(i32),
    Owners(&'a [i32]),
}

impl Ignore<'_> {
    fn skips(&mut self, owner: i32, cell_x: i32, cell_z: i32, held_cell: usize) -> bool {
        match self {
            Ignore::Exempt(exemptions) => {
                exemptions.exempts(owner, cell_x, cell_z, held_cell as i32)
            }
            Ignore::Bystanders(exemptions) => exemptions.bystands(owner),
            Ignore::Owner(skipped) => owner == *skipped,
            Ignore::Owners(skipped) => skipped.contains(&owner),
        }
    }
}

struct FootprintChunk {
    heads: Vec<i32>,
    nodes: Vec<[i32; 2]>,
    used: usize,
    free: i32,
}

impl Default for FootprintChunk {
    fn default() -> Self {
        Self {
            heads: vec![NONE; BUCKETS],
            nodes: Vec::new(),
            used: 0,
            free: NONE,
        }
    }
}

impl FootprintChunk {
    fn link(&mut self, bucket: usize, row: i32) {
        let n = if self.free != NONE {
            let n = self.free;
            self.free = self.nodes[n as usize][1];
            n
        } else {
            if self.used == self.nodes.len() {
                self.nodes.push([0, NONE]);
            }
            self.used += 1;
            (self.used - 1) as i32
        };
        self.nodes[n as usize] = [row, self.heads[bucket]];
        self.heads[bucket] = n;
    }

    fn clear(&mut self) {
        self.heads.fill(NONE);
        self.used = 0;
        self.free = NONE;
    }

    fn unlink(&mut self, bucket: usize, row: i32) -> bool {
        let mut previous = NONE;
        let mut n = self.heads[bucket];
        while n != NONE {
            let [here, next] = self.nodes[n as usize];
            if here != row {
                previous = n;
                n = next;
                continue;
            }
            if previous == NONE {
                self.heads[bucket] = next;
            } else {
                self.nodes[previous as usize][1] = next;
            }
            self.nodes[n as usize][1] = self.free;
            self.free = n;
            return true;
        }
        false
    }
}

fn chunk_of_cell(cell: i32) -> i32 {
    cell.div_euclid(CHUNK_STUDS)
}

fn bucket_of(cell_x: i32, cell_z: i32) -> usize {
    let x = cell_x - chunk_of_cell(cell_x) * CHUNK_STUDS;
    let z = cell_z - chunk_of_cell(cell_z) * CHUNK_STUDS;
    ((z / BUCKET_CELLS) * BUCKETS_PER_SIDE + x / BUCKET_CELLS) as usize
}

pub fn turned_cell_box(cell_box: [i32; 4], turn: u8) -> [i32; 4] {
    let rot = if turn < TURNS { turn } else { 0 };
    let (cos, sin) = (turn_cos(rot), turn_sin(rot));
    let u0 = cell_box[0] - HALF_CELL_SIXTEENTHS;
    let v0 = cell_box[1] - HALF_CELL_SIXTEENTHS;
    let u1 = cell_box[2] - HALF_CELL_SIXTEENTHS;
    let v1 = cell_box[3] - HALF_CELL_SIXTEENTHS;
    let (xa, za) = (cos * u0 + sin * v0, -sin * u0 + cos * v0);
    let (xb, zb) = (cos * u1 + sin * v1, -sin * u1 + cos * v1);
    [
        xa.min(xb) + HALF_CELL_SIXTEENTHS,
        za.min(zb) + HALF_CELL_SIXTEENTHS,
        xa.max(xb) + HALF_CELL_SIXTEENTHS,
        za.max(zb) + HALF_CELL_SIXTEENTHS,
    ]
}

fn across_overlap(a: [i32; 4], b: [i32; 4]) -> bool {
    a[0].max(b[0]) < a[2].min(b[2]) && a[1].max(b[1]) < a[3].min(b[3])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartVisit {
    Row(i32),
    Pair(i32, i32),
    Part(i32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartPair {
    pub owner: i32,
    pub held_instance: i32,
    pub placed_instance: i32,
    pub held_box: [i32; 4],
    pub placed_box: [i32; 4],
    pub bottom_sixteenths: i32,
    pub top_sixteenths: i32,
    pub hit: OverlapHit,
}

fn part_pairs(
    held: &PosedCells,
    held_cell: usize,
    grid: &FootprintGrid,
    k: usize,
    placed_up: i32,
    row_cell: (i32, i32),
    mut visit: impl FnMut(PartPair) -> bool,
) -> bool {
    let held_parts = &held.parts;
    let placed_parts = &grid.parts;
    for h in held_parts.range(held.parts_at[held_cell]) {
        let held_bottom = held_parts.height_box[h][0] + held.sixteenths_up;
        let held_top = held_parts.height_box[h][1] + held.sixteenths_up;
        let held_box = turned_cell_box(held_parts.cell_box[h], held.turn);
        for p in placed_parts.range(grid.parts_at[k]) {
            let placed_bottom = placed_parts.height_box[p][0] + placed_up;
            let placed_top = placed_parts.height_box[p][1] + placed_up;
            let bottom = held_bottom.max(placed_bottom);
            let top = held_top.min(placed_top);
            if bottom >= top {
                continue;
            }
            let placed_box = turned_cell_box(placed_parts.cell_box[p], grid.turn);
            if !across_overlap(held_box, placed_box) {
                continue;
            }
            let held_instance = held_parts.instance[h];
            let placed_instance = placed_parts.instance[p];
            let placed_frame = Frame {
                x: grid.frame.x + f64::from(row_cell.0 * STUD_LDU),
                y: grid.frame.y
                    + f64::from(placed_up - grid.sixteenths_up) / f64::from(SIXTEENTHS_PER_LDU),
                z: grid.frame.z + f64::from(row_cell.1 * STUD_LDU),
                ..grid.frame
            };
            let scale = f64::from(SIXTEENTHS_PER_LDU);
            let cell = [
                f64::from(held.cell_x[held_cell] * STUD_LDU),
                f64::from(held.cell_z[held_cell] * STUD_LDU),
            ];
            let world_box = |plan: [i32; 4], low: i32, high: i32| -> ([f64; 3], [f64; 3]) {
                (
                    [
                        cell[0] + f64::from(plan[0]) / scale,
                        f64::from(low) / scale,
                        cell[1] + f64::from(plan[1]) / scale,
                    ],
                    [
                        cell[0] + f64::from(plan[2]) / scale,
                        f64::from(high) / scale,
                        cell[1] + f64::from(plan[3]) / scale,
                    ],
                )
            };
            let crosses = if !held_parts.owners.is_empty() {
                let (low, high) = world_box(held_box, held_bottom, held_top);
                box_meets_part(
                    low,
                    high,
                    &placed_parts.surfaces,
                    &placed_frame,
                    placed_parts.owner_of(placed_instance),
                )
            } else if !placed_parts.owners.is_empty() {
                let (low, high) = world_box(placed_box, placed_bottom, placed_top);
                box_meets_part(
                    low,
                    high,
                    &held_parts.surfaces,
                    &held.frame,
                    held_parts.owner_of(held_instance),
                )
            } else {
                let held_owner = held_parts.owner_of(held_instance);
                let placed_owner = placed_parts.owner_of(placed_instance);
                match (
                    held_parts.surfaces.has(held_owner),
                    placed_parts.surfaces.has(placed_owner),
                ) {
                    (true, true) => parts_cross(
                        &held_parts.surfaces,
                        &held.frame,
                        held_owner,
                        &placed_parts.surfaces,
                        &placed_frame,
                        placed_owner,
                    ),
                    (true, false) => {
                        let (low, high) = world_box(placed_box, placed_bottom, placed_top);
                        box_meets_part(low, high, &held_parts.surfaces, &held.frame, held_owner)
                    }
                    (false, true) => {
                        let (low, high) = world_box(held_box, held_bottom, held_top);
                        box_meets_part(
                            low,
                            high,
                            &placed_parts.surfaces,
                            &placed_frame,
                            placed_owner,
                        )
                    }
                    (false, false) => None,
                }
            };
            if crosses == Some(false) {
                continue;
            }
            let pair = PartPair {
                owner: 0,
                held_instance,
                placed_instance,
                held_box,
                placed_box,
                bottom_sixteenths: bottom,
                top_sixteenths: top,
                hit: OverlapHit {
                    instance: placed_instance,
                    bottom_sixteenths: placed_bottom,
                    top_sixteenths: placed_top,
                    candidate_instance: held_instance,
                    candidate_bottom_sixteenths: held_bottom,
                    candidate_top_sixteenths: held_top,
                    ..OverlapHit::default()
                },
            };
            if visit(pair) {
                return true;
            }
        }
    }
    false
}

fn first_part_contact(
    held: &PosedCells,
    held_cell: usize,
    grid: &FootprintGrid,
    k: usize,
    placed_up: i32,
    out: &mut OverlapHit,
) -> bool {
    let held_parts = &held.parts;
    let placed_parts = &grid.parts;
    for h in held_parts.range(held.parts_at[held_cell]) {
        let held_bottom = held_parts.height_box[h][0] + held.sixteenths_up;
        let held_box = turned_cell_box(held_parts.cell_box[h], held.turn);
        for p in placed_parts.range(grid.parts_at[k]) {
            let placed_top = placed_parts.height_box[p][1] + placed_up;
            if placed_top != held_bottom {
                continue;
            }
            let placed_box = turned_cell_box(placed_parts.cell_box[p], grid.turn);
            if !across_overlap(held_box, placed_box) {
                continue;
            }
            out.instance = placed_parts.instance[p];
            out.bottom_sixteenths = placed_parts.height_box[p][0] + placed_up;
            out.top_sixteenths = placed_top;
            return true;
        }
    }
    false
}

struct Row {
    owner: i32,
    grid: Option<Rc<FootprintGrid>>,
    cell_x0: i32,
    cell_z0: i32,
    y_ldu: i32,
}

#[derive(Default)]
pub struct VolumeIndex {
    chunks: FxHashMap<(i32, i32), FootprintChunk>,
    rows: Vec<Row>,
    used: usize,
    free_rows: Vec<u32>,
    near_stamps: Vec<u32>,
    near_stamp: u32,
    owners: FxHashMap<i32, OwnerRows>,
}

#[derive(Default)]
struct OwnerRows {
    rows: Vec<u32>,
    lowest: Option<i32>,
}

impl VolumeIndex {
    pub fn add(
        &mut self,
        owner: i32,
        grid: Rc<FootprintGrid>,
        cell_x0: i32,
        cell_z0: i32,
        y_ldu: i32,
    ) -> Result<u32, VolumeError> {
        let row = match self.free_rows.pop() {
            Some(row) => row,
            None => {
                if self.used == self.rows.len() {
                    self.rows.push(Row {
                        owner: 0,
                        grid: None,
                        cell_x0: 0,
                        cell_z0: 0,
                        y_ldu: 0,
                    });
                }
                self.used += 1;
                (self.used - 1) as u32
            }
        };
        let (width, depth) = (grid.width, grid.depth);
        self.rows[row as usize] = Row {
            owner,
            grid: Some(grid),
            cell_x0,
            cell_z0,
            y_ldu,
        };
        self.link_buckets(row, cell_x0, cell_z0, width, depth, true)?;
        self.owners.entry(owner).or_default().rows.push(row);
        self.settle_lowest(owner);
        Ok(row)
    }

    fn settle_lowest(&mut self, owner: i32) {
        let Some(entry) = self.owners.get_mut(&owner) else {
            return;
        };
        entry.lowest = entry
            .rows
            .iter()
            .filter_map(|&row| {
                let row = &self.rows[row as usize];
                row.grid
                    .as_ref()
                    .filter(|grid| grid.lowest != i32::MAX)
                    .map(|grid| grid.lowest + row.y_ldu * SIXTEENTHS_PER_LDU)
            })
            .min();
    }

    pub fn remove(&mut self, row: u32) -> Result<(), VolumeError> {
        let Some(Row {
            grid: Some(grid),
            cell_x0,
            cell_z0,
            ..
        }) = self.rows.get(row as usize)
        else {
            return Err(VolumeError::NotIndexed(row));
        };
        let (width, depth, x0, z0) = (grid.width, grid.depth, *cell_x0, *cell_z0);
        self.link_buckets(row, x0, z0, width, depth, false)?;
        self.rows[row as usize].grid = None;
        self.free_rows.push(row);
        let owner = self.rows[row as usize].owner;
        if let Some(entry) = self.owners.get_mut(&owner) {
            entry.rows.retain(|&r| r != row);
            if entry.rows.is_empty() {
                self.owners.remove(&owner);
            } else {
                self.settle_lowest(owner);
            }
        }
        Ok(())
    }

    pub fn clear(&mut self) {
        for chunk in self.chunks.values_mut() {
            chunk.clear();
        }
        self.rows.clear();
        self.used = 0;
        self.free_rows.clear();
        self.owners.clear();
    }

    fn link_buckets(
        &mut self,
        row: u32,
        x0: i32,
        z0: i32,
        width: i32,
        depth: i32,
        link: bool,
    ) -> Result<(), VolumeError> {
        if width == 0 || depth == 0 {
            return Ok(());
        }
        let bx0 = x0.div_euclid(BUCKET_CELLS);
        let bx1 = (x0 + width - 1).div_euclid(BUCKET_CELLS);
        let bz0 = z0.div_euclid(BUCKET_CELLS);
        let bz1 = (z0 + depth - 1).div_euclid(BUCKET_CELLS);
        for bz in bz0..=bz1 {
            for bx in bx0..=bx1 {
                let (cell_x, cell_z) = (bx * BUCKET_CELLS, bz * BUCKET_CELLS);
                let chunk = self
                    .chunks
                    .entry((chunk_of_cell(cell_x), chunk_of_cell(cell_z)))
                    .or_default();
                let bucket = bucket_of(cell_x, cell_z);
                if link {
                    chunk.link(bucket, row as i32);
                } else if !chunk.unlink(bucket, row as i32) {
                    return Err(VolumeError::MissingFromBucket { row });
                }
            }
        }
        Ok(())
    }

    fn rows_at(&self, cell_x: i32, cell_z: i32) -> RowsAt<'_> {
        let chunk = self
            .chunks
            .get(&(chunk_of_cell(cell_x), chunk_of_cell(cell_z)));
        RowsAt {
            chunk,
            next: chunk.map_or(NONE, |chunk| chunk.heads[bucket_of(cell_x, cell_z)]),
        }
    }

    fn cell_of(&self, row: usize, cell_x: i32, cell_z: i32) -> Option<(&FootprintGrid, usize)> {
        let here = self.rows.get(row)?;
        let grid = here.grid.as_deref()?;
        let i = cell_x - here.cell_x0;
        let j = cell_z - here.cell_z0;
        if i < 0 || j < 0 || i >= grid.width || j >= grid.depth {
            return None;
        }
        Some((grid, (j * grid.width + i) as usize))
    }

    fn row_meets(
        &self,
        row: usize,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
    ) -> Option<(&FootprintGrid, usize, i32)> {
        let (grid, k) = self.cell_of(row, cell_x, cell_z)?;
        let (grid_bottom, grid_top) = (grid.bottom_ldu[k], grid.top_ldu[k]);
        if grid_top <= grid_bottom {
            return None;
        }
        let y = self.rows[row].y_ldu;
        let (bottom, top) = (held.bottom_ldu[held_cell], held.top_ldu[held_cell]);
        if (grid_bottom + y).max(bottom) >= (grid_top + y).min(top) {
            return None;
        }
        Some((grid, k, grid.sixteenths_up + y * SIXTEENTHS_PER_LDU))
    }

    pub fn first_overlap(
        &self,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
        ignore: &mut Ignore<'_>,
        out: &mut OverlapHit,
    ) -> bool {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k, placed_up)) = self.row_meets(row, cell_x, cell_z, held, held_cell)
            else {
                continue;
            };
            let mut found = None;
            part_pairs(
                held,
                held_cell,
                grid,
                k,
                placed_up,
                (self.rows[row].cell_x0, self.rows[row].cell_z0),
                |pair| {
                    found = Some(pair.hit);
                    true
                },
            );
            let Some(hit) = found else {
                continue;
            };
            out.instance = hit.instance;
            out.bottom_sixteenths = hit.bottom_sixteenths;
            out.top_sixteenths = hit.top_sixteenths;
            out.candidate_instance = hit.candidate_instance;
            out.candidate_bottom_sixteenths = hit.candidate_bottom_sixteenths;
            out.candidate_top_sixteenths = hit.candidate_top_sixteenths;
            let owner = self.rows[row].owner;
            if ignore.skips(owner, cell_x, cell_z, held_cell) {
                continue;
            }
            out.owner = owner;
            return true;
        }
        false
    }

    pub fn first_unexcused(
        &self,
        [cell_x, cell_z]: [i32; 2],
        held: &PosedCells,
        held_cell: usize,
        mut skips: impl FnMut(i32) -> bool,
        mut excused: impl FnMut(&PartPair) -> bool,
        out: &mut OverlapHit,
    ) -> bool {
        for row in self.rows_at(cell_x, cell_z) {
            let owner = self.rows[row].owner;
            if skips(owner) {
                continue;
            }
            let Some((grid, k, placed_up)) = self.row_meets(row, cell_x, cell_z, held, held_cell)
            else {
                continue;
            };
            let mut found = None;
            part_pairs(
                held,
                held_cell,
                grid,
                k,
                placed_up,
                (self.rows[row].cell_x0, self.rows[row].cell_z0),
                |mut pair| {
                    pair.owner = owner;
                    if excused(&pair) {
                        return false;
                    }
                    found = Some(pair.hit);
                    true
                },
            );
            if let Some(hit) = found {
                *out = OverlapHit {
                    owner,
                    cell_x: out.cell_x,
                    cell_z: out.cell_z,
                    ..hit
                };
                return true;
            }
        }
        false
    }

    pub fn each_first_pair(
        &self,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
        mut visit: impl FnMut(i32, &OverlapHit),
    ) {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k, placed_up)) = self.row_meets(row, cell_x, cell_z, held, held_cell)
            else {
                continue;
            };
            let mut found = None;
            part_pairs(
                held,
                held_cell,
                grid,
                k,
                placed_up,
                (self.rows[row].cell_x0, self.rows[row].cell_z0),
                |pair| {
                    found = Some(pair.hit);
                    true
                },
            );
            if let Some(hit) = found {
                visit(self.rows[row].owner, &hit);
            }
        }
    }

    pub fn first_contact_below(
        &self,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
        passed: &[i32],
        out: &mut OverlapHit,
    ) -> bool {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k)) = self.cell_of(row, cell_x, cell_z) else {
                continue;
            };
            let owner = self.rows[row].owner;
            if passed.contains(&owner) {
                continue;
            }
            let placed_up = grid.sixteenths_up + self.rows[row].y_ldu * SIXTEENTHS_PER_LDU;
            if !first_part_contact(held, held_cell, grid, k, placed_up, out) {
                continue;
            }
            out.owner = owner;
            return true;
        }
        false
    }

    pub fn overlaps_at(
        &self,
        held: &PosedCells,
        c: usize,
        ignore: &mut Ignore<'_>,
        out: &mut OverlapHit,
    ) -> bool {
        let (x, z) = (held.cell_x[c], held.cell_z[c]);
        if held.top_ldu[c] <= held.bottom_ldu[c] {
            return false;
        }
        if !self.first_overlap(x, z, held, c, ignore, out) {
            return false;
        }
        out.cell_x = x;
        out.cell_z = z;
        true
    }

    pub fn first_overlap_from(
        &self,
        held: &PosedCells,
        ignore: &mut Ignore<'_>,
        out: &mut OverlapHit,
        hint: i32,
    ) -> i32 {
        let count = held.count() as i32;
        if hint >= 0 && hint < count && self.overlaps_at(held, hint as usize, ignore, out) {
            return hint;
        }
        for c in 0..count {
            if c != hint && self.overlaps_at(held, c as usize, ignore, out) {
                return c;
            }
        }
        NO_OVERLAP
    }

    pub fn pairs_at(
        &self,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
        mut visit: impl FnMut(PartPair) -> bool,
    ) {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k, placed_up)) = self.row_meets(row, cell_x, cell_z, held, held_cell)
            else {
                continue;
            };
            let owner = self.rows[row].owner;
            let stop = part_pairs(
                held,
                held_cell,
                grid,
                k,
                placed_up,
                (self.rows[row].cell_x0, self.rows[row].cell_z0),
                |mut pair| {
                    pair.owner = owner;
                    pair.hit.owner = owner;
                    visit(pair)
                },
            );
            if stop {
                return;
            }
        }
    }

    pub fn footprints_meeting(
        &mut self,
        cell_x0: i32,
        cell_z0: i32,
        cell_x1: i32,
        cell_z1: i32,
        mut visit: impl FnMut(i32, [i32; 4]),
    ) {
        if cell_x1 < cell_x0 || cell_z1 < cell_z0 {
            return;
        }
        let VolumeIndex {
            chunks,
            rows,
            near_stamps,
            near_stamp,
            ..
        } = self;
        if near_stamps.len() < rows.len() {
            *near_stamps = vec![0; rows.len().max(near_stamps.len() * 2)];
            *near_stamp = 0;
        } else if *near_stamp == u32::MAX {
            near_stamps.fill(0);
            *near_stamp = 0;
        }
        *near_stamp += 1;
        let stamp = *near_stamp;
        for chunk_x in chunk_of_cell(cell_x0)..=chunk_of_cell(cell_x1) {
            let left = chunk_x * CHUNK_STUDS;
            let bx0 = (cell_x0.max(left) - left) / BUCKET_CELLS;
            let bx1 = (cell_x1.min(left + CHUNK_STUDS - 1) - left) / BUCKET_CELLS;
            for chunk_z in chunk_of_cell(cell_z0)..=chunk_of_cell(cell_z1) {
                let Some(chunk) = chunks.get(&(chunk_x, chunk_z)) else {
                    continue;
                };
                let top = chunk_z * CHUNK_STUDS;
                let bz0 = (cell_z0.max(top) - top) / BUCKET_CELLS;
                let bz1 = (cell_z1.min(top + CHUNK_STUDS - 1) - top) / BUCKET_CELLS;
                for bz in bz0..=bz1 {
                    for bx in bx0..=bx1 {
                        let mut n = chunk.heads[(bz * BUCKETS_PER_SIDE + bx) as usize];
                        while n != NONE {
                            let [row, next] = chunk.nodes[n as usize];
                            n = next;
                            let row = row as usize;
                            if near_stamps[row] == stamp {
                                continue;
                            }
                            near_stamps[row] = stamp;
                            let here = &rows[row];
                            let Some(grid) = here.grid.as_deref() else {
                                continue;
                            };
                            let (x0, z0) = (here.cell_x0, here.cell_z0);
                            let (x1, z1) = (x0 + grid.width - 1, z0 + grid.depth - 1);
                            if x1 < cell_x0 || x0 > cell_x1 || z1 < cell_z0 || z0 > cell_z1 {
                                continue;
                            }
                            visit(here.owner, [x0, z0, x1, z1]);
                        }
                    }
                }
            }
        }
    }

    pub fn overlapping_parts(
        &self,
        cell_x: i32,
        cell_z: i32,
        held: &PosedCells,
        held_cell: usize,
        mut visit: impl FnMut(PartVisit),
    ) {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k, placed_up)) = self.row_meets(row, cell_x, cell_z, held, held_cell)
            else {
                continue;
            };
            visit(PartVisit::Row(self.rows[row].owner));
            part_pairs(
                held,
                held_cell,
                grid,
                k,
                placed_up,
                (self.rows[row].cell_x0, self.rows[row].cell_z0),
                |pair| {
                    visit(PartVisit::Pair(pair.held_instance, pair.placed_instance));
                    false
                },
            );
        }
    }

    pub fn lowest_of(&self, owner: i32) -> Option<i32> {
        self.owners.get(&owner).and_then(|entry| entry.lowest)
    }

    pub fn cell_boxes_at(&self, cell_x: i32, cell_z: i32, mut visit: impl FnMut(i32, CellBox)) {
        let (x, z) = (cell_x * CELL_SIXTEENTHS, cell_z * CELL_SIXTEENTHS);
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k)) = self.cell_of(row, cell_x, cell_z) else {
                continue;
            };
            let (grid_bottom, grid_top) = (grid.bottom_ldu[k], grid.top_ldu[k]);
            if grid_top <= grid_bottom {
                continue;
            }
            let owner = self.rows[row].owner;
            let y = self.rows[row].y_ldu;
            let placed_up = grid.sixteenths_up + y * SIXTEENTHS_PER_LDU;
            let parts = grid.parts.range(grid.parts_at[k]);
            if parts.is_empty() {
                visit(
                    owner,
                    CellBox {
                        plan: [x, z, x + CELL_SIXTEENTHS, z + CELL_SIXTEENTHS],
                        bottom: (grid_bottom + y) * SIXTEENTHS_PER_LDU,
                        top: (grid_top + y) * SIXTEENTHS_PER_LDU,
                    },
                );
                continue;
            }
            for p in parts {
                let b = turned_cell_box(grid.parts.cell_box[p], grid.turn);
                visit(
                    owner,
                    CellBox {
                        plan: [x + b[0], z + b[1], x + b[2], z + b[3]],
                        bottom: grid.parts.height_box[p][0] + placed_up,
                        top: grid.parts.height_box[p][1] + placed_up,
                    },
                );
            }
        }
    }

    pub fn placed_parts_at(&self, cell_x: i32, cell_z: i32, mut visit: impl FnMut(PartVisit)) {
        for row in self.rows_at(cell_x, cell_z) {
            let Some((grid, k)) = self.cell_of(row, cell_x, cell_z) else {
                continue;
            };
            if grid.top_ldu[k] <= grid.bottom_ldu[k] {
                continue;
            }
            visit(PartVisit::Row(self.rows[row].owner));
            for p in grid.parts.range(grid.parts_at[k]) {
                visit(PartVisit::Part(grid.parts.instance[p]));
            }
        }
    }
}

struct RowsAt<'a> {
    chunk: Option<&'a FootprintChunk>,
    next: i32,
}

impl Iterator for RowsAt<'_> {
    type Item = usize;

    fn next(&mut self) -> Option<usize> {
        let chunk = self.chunk?;
        if self.next == NONE {
            return None;
        }
        let [row, next] = chunk.nodes[self.next as usize];
        self.next = next;
        Some(row as usize)
    }
}

#[derive(Default)]
pub struct VolumeWorld {
    volumes: FxHashMap<u64, LocalVolumes>,
    grids: FxHashMap<(u64, u8), (Rc<FootprintGrid>, usize)>,
    placed: FxHashMap<i32, (u64, VolumePose, u32)>,
    pub index: VolumeIndex,
    scratch: PosedCells,
}

impl VolumeWorld {
    pub fn load(&mut self, key: u64, volumes: LocalVolumes) -> Result<(), VolumeError> {
        volumes.parts.check()?;
        self.volumes.insert(key, volumes);
        Ok(())
    }

    pub fn unload(&mut self, key: u64) {
        self.volumes.remove(&key);
    }

    pub fn volumes(&self, key: u64) -> Option<&LocalVolumes> {
        self.volumes.get(&key)
    }

    pub fn add(&mut self, owner: i32, key: u64, pose: VolumePose) -> Result<u32, VolumeError> {
        let local = self
            .volumes
            .get(&key)
            .ok_or(VolumeError::UnknownVolumes(key))?;
        self.scratch.place(local, pose);
        let (cell_x0, cell_z0, width, depth) = self.scratch.bounds();
        let y_ldu = pose.y_plates * PLATE_LDU;
        let turn = if pose.rot < TURNS { pose.rot } else { 0 };
        let grid = match self.grids.get_mut(&(key, turn)) {
            Some((grid, uses)) => {
                if grid.width != width || grid.depth != depth {
                    return Err(VolumeError::ShapeChanged);
                }
                *uses += 1;
                Rc::clone(grid)
            }
            None => {
                let grid = Rc::new(FootprintGrid::of(
                    &self.scratch,
                    cell_x0,
                    cell_z0,
                    width,
                    depth,
                    y_ldu,
                )?);
                self.grids.insert((key, turn), (Rc::clone(&grid), 1));
                grid
            }
        };
        let row = self.index.add(owner, grid, cell_x0, cell_z0, y_ldu)?;
        self.placed.insert(owner, (key, pose, row));
        Ok(row)
    }

    pub fn remove(&mut self, owner: i32) -> Result<(), VolumeError> {
        let (key, pose, row) = self
            .placed
            .remove(&owner)
            .ok_or(VolumeError::NotIndexed(owner as u32))?;
        self.index.remove(row)?;
        let turn = if pose.rot < TURNS { pose.rot } else { 0 };
        if let Some((_, uses)) = self.grids.get_mut(&(key, turn)) {
            *uses -= 1;
            if *uses == 0 {
                self.grids.remove(&(key, turn));
            }
        }
        Ok(())
    }

    pub fn clear(&mut self) {
        if !self.placed.is_empty() {
            self.index.clear();
            self.placed.clear();
            self.grids.clear();
        }
    }

    pub fn posed(&mut self, key: u64, pose: VolumePose) -> Result<&PosedCells, VolumeError> {
        let local = self
            .volumes
            .get(&key)
            .ok_or(VolumeError::UnknownVolumes(key))?;
        self.scratch.place(local, pose);
        Ok(&self.scratch)
    }

    pub fn split(&mut self) -> (&VolumeIndex, &mut PosedCells) {
        (&self.index, &mut self.scratch)
    }

    pub fn place_scratch(&mut self, key: u64, pose: VolumePose) -> Result<(), VolumeError> {
        let local = self
            .volumes
            .get(&key)
            .ok_or(VolumeError::UnknownVolumes(key))?;
        self.scratch.place(local, pose);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BRICK: u64 = 1;

    fn brick() -> LocalVolumes {
        let cells: Vec<(i32, i32)> = (0..2).flat_map(|x| (0..4).map(move |z| (x, z))).collect();
        let entries = cells.len();
        LocalVolumes {
            cell_x: cells.iter().map(|c| c.0).collect(),
            cell_z: cells.iter().map(|c| c.1).collect(),
            bottom_ldu: vec![0; entries],
            top_ldu: vec![24; entries],
            parts_at: (0..entries as i32).collect(),
            parts: Rc::new(CellParts {
                start: (0..=entries as u32).collect(),
                instance: vec![0; entries],
                cell_box: vec![[0, 0, CELL_SIXTEENTHS, CELL_SIXTEENTHS]; entries],
                height_box: vec![[0, 24 * SIXTEENTHS_PER_LDU]; entries],
                surfaces: Rc::default(),
                owners: Rc::from([]),
            }),
            turn: 0,
            sixteenths_up: 0,
        }
    }

    fn at(x: i32, z: i32, y_plates: i32) -> VolumePose {
        VolumePose {
            x,
            z,
            y_plates,
            rot: 0,
        }
    }

    fn world() -> VolumeWorld {
        let mut world = VolumeWorld::default();
        world.load(BRICK, brick()).unwrap();
        world
    }

    #[test]
    fn a_held_brick_overlaps_a_placed_one_only_where_both_its_cells_and_heights_meet() {
        let mut world = world();
        world.add(7, BRICK, at(0, 0, 0)).unwrap();
        let mut held = PosedCells::default();
        let mut out = OverlapHit::default();
        let mut none = Exemptions::default();
        held.place(world.volumes(BRICK).unwrap(), at(20, 0, 0));
        let cell = world.index.first_overlap_from(
            &held,
            &mut Ignore::Exempt(&mut none),
            &mut out,
            NO_OVERLAP,
        );
        assert_eq!((cell, out.owner, out.cell_x, out.cell_z), (0, 7, 1, 0));
        assert_eq!(
            (out.bottom_sixteenths, out.top_sixteenths),
            (0, 24 * SIXTEENTHS_PER_LDU)
        );
        held.place(world.volumes(BRICK).unwrap(), at(40, 0, 0));
        let mut none = Exemptions::default();
        assert_eq!(
            world.index.first_overlap_from(
                &held,
                &mut Ignore::Exempt(&mut none),
                &mut out,
                NO_OVERLAP
            ),
            NO_OVERLAP
        );
        held.place(world.volumes(BRICK).unwrap(), at(0, 0, 3));
        assert_eq!(
            world
                .index
                .first_overlap_from(&held, &mut Ignore::Owner(7), &mut out, NO_OVERLAP),
            NO_OVERLAP
        );
    }

    #[test]
    fn a_covering_zone_defers_each_cell_once_and_skips_its_owner() {
        let mut world = world();
        world.add(7, BRICK, at(0, 0, 0)).unwrap();
        let mut held = PosedCells::default();
        held.place(world.volumes(BRICK).unwrap(), at(0, 0, 0));
        let mut exemptions = Exemptions {
            zones: vec![ZoneCover {
                owner: 7,
                cell_x0: 0,
                cell_z0: 0,
                cell_x1: 1,
                cell_z1: 4,
            }],
            ..Exemptions::default()
        };
        let mut out = OverlapHit::default();
        let cell = world.index.first_overlap_from(
            &held,
            &mut Ignore::Exempt(&mut exemptions),
            &mut out,
            NO_OVERLAP,
        );
        assert_eq!((cell, out.cell_x, out.cell_z), (4, 1, 0));
        assert_eq!(
            exemptions
                .deferred
                .iter()
                .map(|d| (d.cell_x, d.cell_z, d.held_cell))
                .collect::<Vec<_>>(),
            vec![(0, 0, 0), (0, 1, 1), (0, 2, 2), (0, 3, 3)]
        );
    }

    #[test]
    fn contact_below_finds_a_flush_top_and_skips_owners_already_passed() {
        let mut world = world();
        world.add(7, BRICK, at(0, 0, 0)).unwrap();
        world.add(8, BRICK, at(20, 0, 0)).unwrap();
        let mut held = PosedCells::default();
        held.place(world.volumes(BRICK).unwrap(), at(0, 0, 3));
        let mut out = OverlapHit::default();
        assert!(world
            .index
            .first_contact_below(1, 0, &held, 4, &[], &mut out));
        assert_eq!(out.owner, 8);
        assert!(world
            .index
            .first_contact_below(1, 0, &held, 4, &[8], &mut out));
        assert_eq!(out.owner, 7);
        assert!(!world
            .index
            .first_contact_below(1, 0, &held, 4, &[7, 8], &mut out));
        held.place(world.volumes(BRICK).unwrap(), at(0, 0, 4));
        assert!(!world
            .index
            .first_contact_below(0, 0, &held, 0, &[], &mut out));
    }

    const LEFT_HALF: u64 = 2;
    const RIGHT_HALF: u64 = 3;

    fn one_cell(cell_box: [i32; 4], instance: i32) -> LocalVolumes {
        LocalVolumes {
            cell_x: vec![0],
            cell_z: vec![0],
            bottom_ldu: vec![0],
            top_ldu: vec![24],
            parts_at: vec![0],
            parts: Rc::new(CellParts {
                start: vec![0, 1],
                instance: vec![instance],
                cell_box: vec![cell_box],
                height_box: vec![[0, 24 * SIXTEENTHS_PER_LDU]],
                surfaces: Rc::default(),
                owners: Rc::from([]),
            }),
            turn: 0,
            sixteenths_up: 0,
        }
    }

    fn halves_world() -> VolumeWorld {
        let mut world = VolumeWorld::default();
        world
            .load(
                LEFT_HALF,
                one_cell([0, 0, HALF_CELL_SIXTEENTHS, CELL_SIXTEENTHS], 4),
            )
            .unwrap();
        world
            .load(
                RIGHT_HALF,
                one_cell(
                    [HALF_CELL_SIXTEENTHS, 0, CELL_SIXTEENTHS, CELL_SIXTEENTHS],
                    5,
                ),
            )
            .unwrap();
        world.add(7, LEFT_HALF, at(0, 0, 0)).unwrap();
        world.add(8, RIGHT_HALF, at(0, 0, 0)).unwrap();
        world.add(9, RIGHT_HALF, at(0, 0, 3)).unwrap();
        world
    }

    fn by_owner(visits: &[PartVisit]) -> Vec<(i32, Vec<PartVisit>)> {
        let mut rows: Vec<(i32, Vec<PartVisit>)> = Vec::new();
        for &visit in visits {
            match visit {
                PartVisit::Row(owner) => rows.push((owner, Vec::new())),
                other => rows.last_mut().expect("a row comes first").1.push(other),
            }
        }
        rows.sort_by_key(|row| row.0);
        rows
    }

    #[test]
    fn overlapping_parts_names_each_row_meeting_the_held_cell_then_only_its_crossing_part_pairs() {
        let world = halves_world();
        let mut held = PosedCells::default();
        held.place(world.volumes(RIGHT_HALF).unwrap(), at(0, 0, 0));
        let mut visits = Vec::new();
        world
            .index
            .overlapping_parts(0, 0, &held, 0, |visit| visits.push(visit));
        assert_eq!(
            by_owner(&visits),
            vec![(7, vec![]), (8, vec![PartVisit::Pair(5, 5)])]
        );
        let mut pairs = Vec::new();
        world.index.pairs_at(0, 0, &held, 0, |pair| {
            pairs.push(PartVisit::Pair(pair.held_instance, pair.placed_instance));
            false
        });
        assert_eq!(pairs, vec![PartVisit::Pair(5, 5)]);
        let mut elsewhere = Vec::new();
        world
            .index
            .overlapping_parts(1, 0, &held, 0, |visit| elsewhere.push(visit));
        assert_eq!(elsewhere, vec![]);
    }

    #[test]
    fn placed_parts_at_lists_every_part_of_every_row_filling_the_cell_whatever_its_height() {
        let mut world = halves_world();
        let mut visits = Vec::new();
        world
            .index
            .placed_parts_at(0, 0, |visit| visits.push(visit));
        assert_eq!(
            by_owner(&visits),
            vec![
                (7, vec![PartVisit::Part(4)]),
                (8, vec![PartVisit::Part(5)]),
                (9, vec![PartVisit::Part(5)]),
            ]
        );
        world.remove(8).unwrap();
        let mut after = Vec::new();
        world.index.placed_parts_at(0, 0, |visit| after.push(visit));
        assert_eq!(
            by_owner(&after),
            vec![(7, vec![PartVisit::Part(4)]), (9, vec![PartVisit::Part(5)])]
        );
    }

    #[test]
    fn footprints_meeting_names_each_footprint_crossing_a_window_once_even_across_chunks() {
        let mut world = world();
        world.add(7, BRICK, at(0, 0, 0)).unwrap();
        world
            .add(8, BRICK, at(31 * STUD_LDU, 30 * STUD_LDU, 0))
            .unwrap();
        world
            .add(9, BRICK, at(10 * STUD_LDU, 10 * STUD_LDU, 2))
            .unwrap();
        let mut met = Vec::new();
        world
            .index
            .footprints_meeting(-4, -4, 40, 40, |owner, rect| met.push((owner, rect)));
        met.sort();
        assert_eq!(
            met,
            vec![
                (7, [0, 0, 1, 3]),
                (8, [31, 30, 32, 33]),
                (9, [10, 10, 11, 13]),
            ]
        );
        let mut corner = Vec::new();
        world
            .index
            .footprints_meeting(32, 33, 32, 33, |owner, rect| corner.push((owner, rect)));
        assert_eq!(corner, vec![(8, [31, 30, 32, 33])]);
        let mut empty = Vec::new();
        world
            .index
            .footprints_meeting(2, 0, 9, 9, |owner, rect| empty.push((owner, rect)));
        assert_eq!(empty, vec![]);
        world
            .index
            .footprints_meeting(5, 5, 4, 4, |owner, rect| empty.push((owner, rect)));
        assert_eq!(empty, vec![]);
    }
}

#[cfg(kani)]
mod proofs;
