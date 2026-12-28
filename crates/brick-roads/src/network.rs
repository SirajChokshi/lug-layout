use std::cmp::Ordering;
use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::contact::{contact, RoadPatch};
use crate::fit::{FitKey, FitMemo, Known, RoadFit};
use crate::grid::{CellGrid, Cursor};
use crate::meeting::{RoadMeeting, Surroundings};
use crate::placed::RoadPlacement;
use crate::surface::{
    across_x, cos_of, sin_of, PoseError, RoadSurface, Stamp, HALF_STUD, NO_STUD, SIDE_DX, SIDE_DZ,
    SIDE_LINE_OFFSET, STUD,
};
use crate::walkway::{Stretch, Walkways};

const NO_PARTNER: i32 = -1;
const OWN_ROAD: u8 = 1;
const PARTNER_ROAD: u8 = 2;
const BOTH_ROAD: u8 = OWN_ROAD | PARTNER_ROAD;
const UNEQUAL: u8 = 4;
const CERTAIN_MISMATCH: u8 = BOTH_ROAD | UNEQUAL;
const NO_STATUS: u8 = 0;
const JOINED: u8 = 1;
const MISMATCHED: u8 = 2;
const OPEN: u8 = 3;
const PLACEMENT_JOINED: usize = 0;
const PLACEMENT_MISMATCHED: usize = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    MinX,
    MaxX,
    MinZ,
    MaxZ,
}

impl Side {
    pub(crate) fn of(side: u8) -> Side {
        match side {
            0 => Side::MinX,
            1 => Side::MaxX,
            2 => Side::MinZ,
            _ => Side::MaxZ,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CellStatus {
    Joined,
    Open,
    Flush,
    Mismatch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Segment {
    pub placement: i32,
    pub side: Side,
    pub line: i64,
    pub from: i64,
    pub to: i64,
    pub top_sixteenths: i64,
    pub status: CellStatus,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RoadReport {
    pub placements: usize,
    pub joined_cells: u32,
    pub open_cells: u32,
    pub flush_cells: u32,
    pub mismatched_cells: u32,
    pub placement_cells: Vec<[u32; 2]>,
    pub overlaps: Vec<(i32, i32)>,
    pub segments: Vec<Segment>,
}

fn raised_stud(stud: i64, y_sixteenths: i64) -> i64 {
    if stud == i64::from(NO_STUD) {
        stud
    } else {
        stud + y_sixteenths
    }
}

#[derive(Clone)]
pub(crate) struct PlacedStamp {
    pub id: i32,
    pub surface: Rc<RoadSurface>,
    pub rot: u8,
    pub offset_x: i32,
    pub offset_z: i32,
    pub phase_x: i32,
    pub phase_z: i32,
    pub y_ldu: i32,
    pub y_sixteenths: i64,
    pub overlapping: bool,
}

impl PlacedStamp {
    pub fn at(placement: &RoadPlacement) -> Result<PlacedStamp, PoseError> {
        let y_sixteenths = placement
            .y_ldu
            .checked_mul(brick_math::units::SIXTEENTHS_PER_LDU)
            .ok_or(PoseError::Height)?;
        let stamp = placement.surface.stamp(placement.rot);
        let corner_x = i64::from(placement.x) + stamp.anchor_x;
        let corner_z = i64::from(placement.z) + stamp.anchor_z;
        let offset_x = corner_x.div_euclid(STUD) as i32;
        let offset_z = corner_z.div_euclid(STUD) as i32;
        Ok(PlacedStamp {
            id: placement.id,
            surface: Rc::clone(&placement.surface),
            rot: placement.rot,
            offset_x,
            offset_z,
            phase_x: (corner_x - i64::from(offset_x) * STUD) as i32,
            phase_z: (corner_z - i64::from(offset_z) * STUD) as i32,
            y_ldu: placement.y_ldu,
            y_sixteenths: i64::from(y_sixteenths),
            overlapping: false,
        })
    }

    pub fn stamp(&self) -> &Stamp {
        self.surface.stamp(self.rot)
    }

    pub fn phase(&self) -> u16 {
        (self.phase_x * STUD as i32 + self.phase_z) as u16
    }

    fn key(&self) -> FitKey {
        FitKey {
            stamp: self.stamp().id,
            offset_x: self.offset_x,
            offset_z: self.offset_z,
            phase: self.phase(),
            y_ldu: self.y_ldu,
        }
    }

    fn cell_x(&self, cell: usize) -> i32 {
        self.stamp().column[cell].wrapping_add(self.offset_x)
    }

    fn cell_z(&self, cell: usize) -> i32 {
        self.stamp().row[cell].wrapping_add(self.offset_z)
    }

    fn top(&self, cell: usize) -> i64 {
        self.stamp().top[cell] + self.y_sixteenths
    }

    fn corner(&self, x: i32, z: i32) -> [i64; 2] {
        [
            i64::from(x) * STUD + i64::from(self.phase_x),
            i64::from(z) * STUD + i64::from(self.phase_z),
        ]
    }

    fn built_beside(
        &self,
        surroundings: &dyn Surroundings,
        [x, z]: [i32; 2],
        [own_x, own_z]: [i32; 2],
    ) -> Option<(i32, f64)> {
        let [x, z] = self.corner(x, z).map(|ldu| (ldu + HALF_STUD) as f64);
        let [own_x, own_z] = self
            .corner(own_x, own_z)
            .map(|ldu| (ldu + HALF_STUD) as f64);
        surroundings.beside_at(x, z, own_x, own_z)
    }

    fn carries_road(&self, x: i32, z: i32, top: i64) -> bool {
        let stamp = self.stamp();
        let column = i64::from(x) - i64::from(self.offset_x);
        let row = i64::from(z) - i64::from(self.offset_z);
        if column < 0 || column >= stamp.width || row < 0 || row >= stamp.depth {
            return false;
        }
        let cell = (row * stamp.width + column) as usize;
        stamp.road[cell] != 0 && self.top(cell) == top
    }

    fn stretch_at(&self, edge: usize, partner: i32, top: i64) -> (Stretch, i32) {
        let stamp = self.stamp();
        let cell = stamp.seam_cell[edge] as usize;
        let side = stamp.seam_side[edge];
        let (x, z) = (self.cell_x(cell), self.cell_z(cell));
        let (line, along) = if across_x(side) { (x, z) } else { (z, x) };
        let stretch = Stretch {
            side,
            line,
            partner,
            top,
        };
        (stretch, along)
    }

    fn placed_patch(&self, patch: &RoadPatch) -> RoadPatch {
        let stamp = self.stamp();
        let x = i64::from(self.offset_x) * STUD + i64::from(self.phase_x) - stamp.anchor_x;
        let z = i64::from(self.offset_z) * STUD + i64::from(self.phase_z) - stamp.anchor_z;
        patch.placed(
            x as f64,
            z as f64,
            cos_of(self.rot) as f64,
            sin_of(self.rot) as f64,
            self.y_sixteenths as f64,
        )
    }

    fn cell_patch(&self, x: i32, z: i32, top: i64) -> RoadPatch {
        let [min_x, min_z] = self.corner(x, z).map(|ldu| ldu as f64);
        RoadPatch::rectangle(
            min_x,
            min_z,
            min_x + STUD as f64,
            min_z + STUD as f64,
            top as f64,
        )
    }

    fn lowest_road_top(&self) -> Option<i64> {
        self.stamp()
            .lowest_road_top
            .map(|lowest| lowest + self.y_sixteenths)
    }
}

#[derive(Default)]
struct SeamLine {
    open: Vec<u32>,
    separated: Vec<u32>,
    edge: Vec<u32>,
    along: Vec<i64>,
    partner: Vec<i32>,
    own_road: Vec<u8>,
    own_stud: Vec<i64>,
    partner_road: Vec<u8>,
    partner_stud: Vec<i64>,
    equal: Vec<bool>,
    run: Vec<i32>,
    carries: Vec<u8>,
    status: Vec<u8>,
    stretch_partner: i32,
    stretch_along: i64,
    stretch: u8,
}

fn carried(own_road: u8, partner_road: u8) -> u8 {
    (if own_road == 0 { 0 } else { OWN_ROAD }) | (if partner_road == 0 { 0 } else { PARTNER_ROAD })
}

impl SeamLine {
    fn pairs(&self) -> usize {
        self.edge.len()
    }

    fn mismatch_certain(&self) -> bool {
        self.stretch == CERTAIN_MISMATCH
    }

    fn reset(&mut self) {
        self.open.clear();
        self.separated.clear();
        self.edge.clear();
        self.along.clear();
        self.partner.clear();
        self.own_road.clear();
        self.own_stud.clear();
        self.partner_road.clear();
        self.partner_stud.clear();
        self.equal.clear();
        self.stretch_partner = NO_PARTNER;
        self.stretch = 0;
    }

    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        edge: u32,
        along: i64,
        partner: i32,
        own_road: u8,
        own_stud: i64,
        partner_road: u8,
        partner_stud: i64,
    ) {
        let equal = own_road == partner_road && own_stud == partner_stud;
        self.edge.push(edge);
        self.along.push(along);
        self.partner.push(partner);
        self.own_road.push(own_road);
        self.own_stud.push(own_stud);
        self.partner_road.push(partner_road);
        self.partner_stud.push(partner_stud);
        self.equal.push(equal);
        if partner != self.stretch_partner || along > self.stretch_along + 1 {
            self.stretch = 0;
        }
        self.stretch_partner = partner;
        self.stretch_along = along;
        self.stretch |= carried(own_road, partner_road) | if equal { 0 } else { UNEQUAL };
    }

    fn classify(&mut self) {
        let runs = self.group_runs();
        self.carries.clear();
        self.carries.resize(runs, 0);
        for i in 0..self.pairs() {
            self.carries[self.run[i] as usize] |= carried(self.own_road[i], self.partner_road[i]);
        }
        self.status.clear();
        for i in 0..self.pairs() {
            let status = if self.carries[self.run[i] as usize] == BOTH_ROAD {
                if self.equal[i] {
                    JOINED
                } else {
                    MISMATCHED
                }
            } else if self.own_road[i] == 0 {
                NO_STATUS
            } else {
                OPEN
            };
            self.status.push(status);
        }
    }

    fn group_runs(&mut self) -> usize {
        let pairs = self.pairs();
        self.run.clear();
        self.run.resize(pairs, -1);
        let mut runs = 0;
        for i in 0..pairs {
            if self.run[i] != -1 {
                continue;
            }
            let partner = self.partner[i];
            let run = runs;
            runs += 1;
            self.run[i] = run as i32;
            let mut last = self.along[i];
            let mut j = i + 1;
            while j < pairs && self.along[j] <= last + 1 {
                if self.run[j] == -1 && self.partner[j] == partner {
                    self.run[j] = run as i32;
                    last = self.along[j];
                }
                j += 1;
            }
        }
        runs
    }
}

struct EdgeCell {
    placement: i32,
    side: u8,
    line: i64,
    along: i64,
    along_phase: i64,
    top: i64,
    status: CellStatus,
}

struct EdgeRun {
    first: usize,
    along: Vec<i64>,
}

fn merge_segments(cells: &[EdgeCell]) -> Vec<Segment> {
    let mut runs: Vec<EdgeRun> = Vec::new();
    let mut by_placement: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
    for (c, cell) in cells.iter().enumerate() {
        let placement_runs = by_placement.entry(cell.placement).or_default();
        let found = placement_runs.iter().copied().find(|&r| {
            let first = &cells[runs[r].first];
            first.side == cell.side
                && first.line == cell.line
                && first.along_phase == cell.along_phase
                && first.status == cell.status
                && first.top == cell.top
        });
        let run = match found {
            Some(run) => run,
            None => {
                runs.push(EdgeRun {
                    first: c,
                    along: Vec::new(),
                });
                placement_runs.push(runs.len() - 1);
                runs.len() - 1
            }
        };
        runs[run].along.push(cell.along);
    }
    let mut segments = Vec::new();
    for EdgeRun { first, mut along } in runs {
        let first = &cells[first];
        along.sort_unstable();
        let mut from = along.first().copied().unwrap_or(0);
        for i in 1..=along.len() {
            let previous = along[i - 1];
            let next = along.get(i).copied();
            if next == Some(previous) || next == Some(previous + 1) {
                continue;
            }
            segments.push(Segment {
                placement: first.placement,
                side: Side::of(first.side),
                line: first.line,
                from: from * STUD + first.along_phase,
                to: (previous + 1) * STUD + first.along_phase,
                top_sixteenths: first.top,
                status: first.status,
            });
            from = next.unwrap_or(0);
        }
    }
    segments
}

struct EdgeTally {
    edge_cells: Vec<EdgeCell>,
    joined_cells: u32,
    open_cells: u32,
    flush_cells: u32,
    mismatched_cells: u32,
    placement_cells: Vec<[u32; 2]>,
}

impl EdgeTally {
    fn new(placements: usize) -> EdgeTally {
        EdgeTally {
            edge_cells: Vec::new(),
            joined_cells: 0,
            open_cells: 0,
            flush_cells: 0,
            mismatched_cells: 0,
            placement_cells: vec![[0; 2]; placements],
        }
    }
}

fn edge_cell_of(pose: &PlacedStamp, edge: usize, status: CellStatus) -> EdgeCell {
    let stamp = pose.stamp();
    let cell = stamp.seam_cell[edge] as usize;
    let side = stamp.seam_side[edge];
    let x = i64::from(pose.cell_x(cell));
    let z = i64::from(pose.cell_z(cell));
    let across = across_x(side);
    let line_cell = if across { x } else { z } + i64::from(SIDE_LINE_OFFSET[usize::from(side)]);
    EdgeCell {
        placement: pose.id,
        side,
        line: line_cell * STUD + i64::from(if across { pose.phase_x } else { pose.phase_z }),
        along: if across { z } else { x },
        along_phase: i64::from(if across { pose.phase_z } else { pose.phase_x }),
        top: pose.top(cell),
        status,
    }
}

#[derive(Default)]
struct Slots {
    stale: Vec<u8>,
    overlap_cells: Vec<i32>,
    joined: Vec<u32>,
    open: Vec<u32>,
    flush: Vec<u32>,
    mismatched: Vec<u32>,
    placement_cells: Vec<[u32; 2]>,
    segments: Vec<Vec<Segment>>,
}

struct SlotTally {
    joined: u32,
    open: u32,
    flush: u32,
    mismatched: u32,
    placement_cells: [u32; 2],
    segments: Vec<Segment>,
}

impl Slots {
    fn open(&mut self, slot: usize) {
        if slot >= self.stale.len() {
            let len = slot + 1;
            self.stale.resize(len, 0);
            self.overlap_cells.resize(len, 0);
            self.joined.resize(len, 0);
            self.open.resize(len, 0);
            self.flush.resize(len, 0);
            self.mismatched.resize(len, 0);
            self.placement_cells.resize(len, [0; 2]);
            self.segments.resize_with(len, Vec::new);
        }
        self.stale[slot] = 1;
        self.overlap_cells[slot] = 0;
        self.store(slot, None);
    }

    fn close(&mut self, slot: usize) {
        self.stale[slot] = 0;
        self.store(slot, None);
    }

    fn forget_segments(&mut self) {
        for segments in &mut self.segments {
            segments.clear();
        }
    }

    fn store(&mut self, slot: usize, tally: Option<SlotTally>) {
        let tally = tally.unwrap_or(SlotTally {
            joined: 0,
            open: 0,
            flush: 0,
            mismatched: 0,
            placement_cells: [0; 2],
            segments: Vec::new(),
        });
        self.joined[slot] = tally.joined;
        self.open[slot] = tally.open;
        self.flush[slot] = tally.flush;
        self.mismatched[slot] = tally.mismatched;
        self.placement_cells[slot] = tally.placement_cells;
        self.segments[slot] = tally.segments;
    }
}

#[derive(Default)]
pub struct RoadNetwork {
    grid: CellGrid,
    cursor: Cursor,
    seams: SeamLine,
    walkways: Walkways,
    poses: Vec<Option<PlacedStamp>>,
    vacant: Vec<u32>,
    slots: Slots,
    live: Vec<u32>,
    id_counts: FxHashMap<i32, u32>,
    shared_ids: u32,
    overlap_pairs: FxHashMap<(i32, i32), i32>,
    reported: bool,
    memo: Option<Box<FitMemo>>,
    owners: Vec<i32>,
}

impl RoadNetwork {
    pub fn new() -> RoadNetwork {
        RoadNetwork::default()
    }

    fn forget(&mut self) {
        if let Some(memo) = &mut self.memo {
            memo.forget();
        }
    }

    pub fn live(&self) -> usize {
        self.live.len()
    }

    pub fn touch(&mut self, min_cell_x: i32, min_cell_z: i32, max_cell_x: i32, max_cell_z: i32) {
        if !self.reported {
            return;
        }
        self.grid.flag_owners_in(
            min_cell_x.wrapping_sub(2),
            min_cell_z.wrapping_sub(2),
            max_cell_x.wrapping_add(1),
            max_cell_z.wrapping_add(1),
            &mut self.slots.stale,
        );
    }

    pub fn add(&mut self, placement: &RoadPlacement) -> Result<(), PoseError> {
        self.forget();
        let pose = PlacedStamp::at(placement)?;
        let owner = self.vacant.pop().map_or(self.poses.len(), |at| at as usize);
        self.slots.open(owner);
        if self.reported {
            self.flag_around(&pose);
        }
        if owner == self.poses.len() {
            self.poses.push(None);
        }
        self.poses[owner] = Some(pose.clone());
        self.live.push(owner as u32);
        self.count_id(pose.id, true);
        let stamp = pose.stamp();
        let phase = pose.phase();
        for c in 0..stamp.cells() {
            if !stamp.present[c] {
                continue;
            }
            let (x, z, top) = (pose.cell_x(c), pose.cell_z(c), pose.top(c));
            self.owners_at(x, z, top, phase, None);
            for o in 0..self.owners.len() {
                let other = self.owners[o];
                self.count_overlap(other as usize, owner, 1);
            }
            let stud = raised_stud(stamp.stud[c], pose.y_sixteenths);
            self.grid
                .claim(x, z, owner as i32, top, phase, stud, stamp.road[c]);
        }
        Ok(())
    }

    pub fn remove(&mut self, id: i32) -> bool {
        let Some(rank) = self.rank_of(id) else {
            return false;
        };
        let owner = self.live[rank] as usize;
        let Some(pose) = self.poses[owner].clone() else {
            return false;
        };
        self.forget();
        if self.reported {
            self.flag_around(&pose);
        }
        let stamp = pose.stamp();
        let phase = pose.phase();
        for (c, &present) in stamp.present.iter().enumerate() {
            if !present {
                continue;
            }
            let (x, z, top) = (pose.cell_x(c), pose.cell_z(c), pose.top(c));
            self.owners_at(x, z, top, phase, Some(owner as i32));
            for o in 0..self.owners.len() {
                let other = self.owners[o];
                self.count_overlap(other as usize, owner, -1);
            }
            self.grid.unclaim(x, z, owner as i32);
        }
        self.poses[owner] = None;
        self.vacant.push(owner as u32);
        self.live.remove(rank);
        self.count_id(id, false);
        self.slots.close(owner);
        true
    }

    pub fn clear(&mut self) {
        self.forget();
        self.poses.clear();
        self.vacant.clear();
        self.slots.forget_segments();
        self.live.clear();
        self.id_counts.clear();
        self.shared_ids = 0;
        self.overlap_pairs.clear();
        self.reported = false;
        self.grid.clear();
    }

    fn owners_at(&mut self, x: i32, z: i32, top: i64, phase: u16, except: Option<i32>) {
        self.owners.clear();
        let mut found = self.cursor.seek(&self.grid, x, z, top, phase);
        while found {
            let owner = self.cursor.owner(&self.grid);
            if Some(owner) != except {
                self.owners.push(owner);
            }
            found = self.cursor.advance(&self.grid);
        }
    }

    pub fn report(&mut self, surroundings: Option<&dyn Surroundings>) -> RoadReport {
        if self.shared_ids > 0 {
            return self.whole_report(surroundings);
        }
        self.reported = true;
        let mut report = RoadReport {
            placements: self.live.len(),
            ..RoadReport::default()
        };
        for rank in 0..self.live.len() {
            let owner = self.live[rank] as usize;
            if self.slots.stale[owner] == 1 {
                self.tally_slot(owner, surroundings);
            }
            let slots = &self.slots;
            report.joined_cells += slots.joined[owner];
            report.open_cells += slots.open[owner];
            report.flush_cells += slots.flush[owner];
            report.mismatched_cells += slots.mismatched[owner];
            report.placement_cells.push(slots.placement_cells[owner]);
            report.segments.extend_from_slice(&slots.segments[owner]);
        }
        report.overlaps = self.overlap_list();
        report
    }

    fn whole_report(&mut self, surroundings: Option<&dyn Surroundings>) -> RoadReport {
        let mut tally = EdgeTally::new(self.live.len());
        for rank in 0..self.live.len() {
            let owner = self.live[rank] as usize;
            self.tally_placement(owner, rank, &mut tally, surroundings);
        }
        RoadReport {
            placements: self.live.len(),
            joined_cells: tally.joined_cells,
            open_cells: tally.open_cells,
            flush_cells: tally.flush_cells,
            mismatched_cells: tally.mismatched_cells,
            placement_cells: tally.placement_cells.clone(),
            overlaps: self.overlap_list(),
            segments: merge_segments(&tally.edge_cells),
        }
    }

    fn tally_slot(&mut self, owner: usize, surroundings: Option<&dyn Surroundings>) {
        let mut tally = EdgeTally::new(1);
        self.tally_placement(owner, 0, &mut tally, surroundings);
        let segments = merge_segments(&tally.edge_cells);
        self.slots.store(
            owner,
            Some(SlotTally {
                joined: tally.joined_cells,
                open: tally.open_cells,
                flush: tally.flush_cells,
                mismatched: tally.mismatched_cells,
                placement_cells: tally.placement_cells[0],
                segments,
            }),
        );
        self.slots.stale[owner] = 0;
    }

    fn overlap_list(&self) -> Vec<(i32, i32)> {
        let mut pairs: Vec<(i32, i32)> = self.overlap_pairs.keys().copied().collect();
        brick_math::sort(&mut pairs);
        pairs
    }

    fn flag_around(&mut self, pose: &PlacedStamp) {
        let stamp = pose.stamp();
        self.grid.flag_owners_in(
            pose.offset_x.wrapping_sub(1),
            pose.offset_z.wrapping_sub(1),
            pose.offset_x.wrapping_add(stamp.width as i32),
            pose.offset_z.wrapping_add(stamp.depth as i32),
            &mut self.slots.stale,
        );
    }

    fn rank_of(&self, id: i32) -> Option<usize> {
        self.live.iter().position(|&owner| {
            self.poses[owner as usize]
                .as_ref()
                .is_some_and(|pose| pose.id == id)
        })
    }

    fn count_id(&mut self, id: i32, added: bool) {
        let before = self.id_counts.get(&id).copied().unwrap_or(0);
        let after = if added {
            before + 1
        } else {
            before.saturating_sub(1)
        };
        if after == 0 {
            self.id_counts.remove(&id);
        } else {
            self.id_counts.insert(id, after);
        }
        if before < 2 && after >= 2 {
            self.shared_ids += 1;
        }
        if before >= 2 && after < 2 {
            self.shared_ids -= 1;
        }
    }

    fn pose_id(&self, owner: usize) -> i32 {
        self.poses[owner]
            .as_ref()
            .map_or(NO_PARTNER, |pose| pose.id)
    }

    fn counts_pair(&self, owner: usize, partner: usize) -> bool {
        let place = |slot: usize| {
            self.poses[slot].as_ref().map(|pose| {
                (
                    pose.offset_x,
                    pose.offset_z,
                    pose.phase_x,
                    pose.phase_z,
                    pose.y_ldu,
                    pose.rot,
                )
            })
        };
        place(owner)
            .cmp(&place(partner))
            .then_with(|| match (&self.poses[owner], &self.poses[partner]) {
                (Some(own), Some(other)) if !Rc::ptr_eq(&own.surface, &other.surface) => {
                    let (a, b) = (own.stamp(), other.stamp());
                    (
                        a.width, a.depth, &a.column, &a.row, &a.top, &a.stud, &a.road, &a.covered,
                    )
                        .cmp(&(
                            b.width, b.depth, &b.column, &b.row, &b.top, &b.stud, &b.road,
                            &b.covered,
                        ))
                }
                _ => Ordering::Equal,
            })
            .then_with(|| (self.pose_id(owner), owner).cmp(&(self.pose_id(partner), partner)))
            .is_lt()
    }

    fn count_overlap(&mut self, owner: usize, partner: usize, change: i32) {
        let cells = &mut self.slots.overlap_cells;
        cells[owner] += change;
        cells[partner] += change;
        let (own_overlapping, other_overlapping) = (cells[owner] > 0, cells[partner] > 0);
        if let Some(pose) = &mut self.poses[owner] {
            pose.overlapping = own_overlapping;
        }
        if let Some(pose) = &mut self.poses[partner] {
            pose.overlapping = other_overlapping;
        }
        let (own, other) = (self.pose_id(owner), self.pose_id(partner));
        let key = (own.min(other), own.max(other));
        let counted = self.overlap_pairs.entry(key).or_insert(0);
        *counted += change;
        if *counted == 0 {
            self.overlap_pairs.remove(&key);
        }
    }

    fn tally_placement(
        &mut self,
        owner: usize,
        rank: usize,
        tally: &mut EdgeTally,
        surroundings: Option<&dyn Surroundings>,
    ) {
        let Some(pose) = self.poses[owner].clone() else {
            return;
        };
        for line in 0..pose.stamp().seam_line_end.len() {
            self.collect_line(&pose, line, false);
            self.seams.classify();
            for i in 0..self.seams.pairs() {
                let status = self.seams.status[i];
                let edge = self.seams.edge[i] as usize;
                if status == NO_STATUS {
                    continue;
                }
                if status == OPEN {
                    tally.flush_cells += 1;
                    tally
                        .edge_cells
                        .push(edge_cell_of(&pose, edge, CellStatus::Flush));
                    continue;
                }
                let joined = status == JOINED;
                let counted = self.counts_pair(owner, self.seams.partner[i] as usize);
                if joined && counted {
                    tally.joined_cells += 1;
                    tally.placement_cells[rank][PLACEMENT_JOINED] += 1;
                }
                if !joined {
                    if counted {
                        tally.mismatched_cells += 1;
                    }
                    tally.placement_cells[rank][PLACEMENT_MISMATCHED] += 1;
                }
                let status = if joined {
                    CellStatus::Joined
                } else {
                    CellStatus::Mismatch
                };
                tally.edge_cells.push(edge_cell_of(&pose, edge, status));
            }
            for i in 0..self.seams.open.len() {
                let edge = self.seams.open[i] as usize;
                if !self.seams.separated.contains(&(edge as u32))
                    && self.beside_anything(&pose, edge, surroundings)
                {
                    tally.flush_cells += 1;
                    tally
                        .edge_cells
                        .push(edge_cell_of(&pose, edge, CellStatus::Flush));
                } else {
                    tally.open_cells += 1;
                    tally
                        .edge_cells
                        .push(edge_cell_of(&pose, edge, CellStatus::Open));
                }
            }
        }
    }

    fn memo(&mut self) -> &mut FitMemo {
        self.memo.get_or_insert_with(|| Box::new(FitMemo::new()))
    }

    pub fn fit(&mut self, candidate: &RoadPlacement) -> Result<RoadFit, PoseError> {
        let mut pose = PlacedStamp::at(candidate)?;
        let key = pose.key();
        if let Some((Known::Complete, fit)) = self.memo().recall(&key) {
            return Ok(fit);
        }
        let mut into = RoadFit::default();
        if self.reaches(&pose) {
            into.overlapping_cells = self.occupied_cells(&pose, false);
            pose.overlapping = into.overlapping_cells > 0;
            self.count_seams(&pose, &mut into, false);
        }
        self.memo().remember(key, Known::Complete, into);
        Ok(into)
    }

    pub fn describe(
        &mut self,
        candidate: &RoadPlacement,
        surroundings: Option<&dyn Surroundings>,
        into: &mut RoadMeeting,
    ) -> Result<(), PoseError> {
        into.reset();
        let mut pose = PlacedStamp::at(candidate)?;
        pose.overlapping = self.occupied_cells(&pose, true) > 0;
        let mut walkways = std::mem::take(&mut self.walkways);
        walkways.reset();
        self.describe_level(&pose, &mut walkways, into);
        self.describe_beside(&pose, surroundings, &mut walkways, into);
        let phase = pose.phase();
        walkways.tally(
            |stretch, along| {
                let (x, z) = stretch.cell(along);
                let side = usize::from(stretch.side);
                let beside_x = x.wrapping_add(SIDE_DX[side]);
                let beside_z = z.wrapping_add(SIDE_DZ[side]);
                pose.carries_road(x, z, stretch.top)
                    || self.grid.carries_road(
                        beside_x,
                        beside_z,
                        stretch.top,
                        phase,
                        stretch.partner,
                    )
            },
            into,
        );
        self.walkways = walkways;
        Ok(())
    }

    fn describe_level(
        &mut self,
        pose: &PlacedStamp,
        walkways: &mut Walkways,
        into: &mut RoadMeeting,
    ) {
        let own_lowest = pose.lowest_road_top();
        for line in 0..pose.stamp().seam_line_end.len() {
            self.collect_line(pose, line, false);
            self.seams.classify();
            for i in 0..self.seams.pairs() {
                let partner = self.seams.partner[i];
                let row = into.row_of(self.pose_id(partner as usize));
                let status = self.seams.status[i];
                let edge = self.seams.edge[i] as usize;
                let top = pose.top(pose.stamp().seam_cell[edge] as usize);
                let (stretch, along) = pose.stretch_at(edge, partner, top);
                let roads = carried(self.seams.own_road[i], self.seams.partner_road[i]);
                if roads == BOTH_ROAD {
                    walkways.continues(stretch, along);
                }
                if status == JOINED {
                    if roads == BOTH_ROAD {
                        into.continues[row] += 1;
                    } else {
                        into.level[row] += 1;
                    }
                    continue;
                }
                if status == MISMATCHED {
                    into.mismatched[row] += 1;
                    continue;
                }
                let contact = walkways.contact(row, 0);
                if roads != 0 {
                    let stops = (status == OPEN && Some(top) == own_lowest)
                        || (roads == PARTNER_ROAD
                            && Some(top) == self.lowest_road_top_of(partner as usize));
                    walkways.meets(stretch, along, contact, stops);
                }
            }
        }
    }

    fn lowest_road_top_of(&self, owner: usize) -> Option<i64> {
        self.poses[owner]
            .as_ref()
            .and_then(PlacedStamp::lowest_road_top)
    }

    fn describe_beside(
        &mut self,
        pose: &PlacedStamp,
        surroundings: Option<&dyn Surroundings>,
        walkways: &mut Walkways,
        into: &mut RoadMeeting,
    ) {
        let stamp = pose.stamp();
        let phase = pose.phase();
        let own_lowest = pose.lowest_road_top();
        for e in 0..stamp.seam_cell.len() {
            let cell = stamp.seam_cell[e] as usize;
            let side = usize::from(stamp.seam_side[e]);
            let beside_column = i64::from(stamp.column[cell]) + i64::from(SIDE_DX[side]);
            let beside_row = i64::from(stamp.row[cell]) + i64::from(SIDE_DZ[side]);
            if stamp.owns_cell(beside_column, beside_row) {
                continue;
            }
            let x = (beside_column as i32).wrapping_add(pose.offset_x);
            let z = (beside_row as i32).wrapping_add(pose.offset_z);
            let top = pose.top(cell);
            if self.cursor.seek(&self.grid, x, z, top, phase) {
                continue;
            }
            let own_road = stamp.road[cell] != 0;
            let walkway = own_road && Some(top) == own_lowest;
            let (own_x, own_z) = (pose.cell_x(cell), pose.cell_z(cell));
            if let Some(beside) = self.grid.highest_beside(x, z, own_x, own_z, phase) {
                let row = into.row_of(self.pose_id(beside.owner as usize));
                let rise = beside.top - top;
                let contact = walkways.contact(row, rise);
                if own_road {
                    let stops = walkway && blocks_road(rise, beside.stud);
                    let (stretch, along) = pose.stretch_at(e, beside.owner, top);
                    walkways.meets(stretch, along, contact, stops);
                }
                if beside.road != 0 {
                    let stops = Some(beside.top) == self.lowest_road_top_of(beside.owner as usize)
                        && blocks_road(-rise, stamp.stud[cell]);
                    let (stretch, along) = pose.stretch_at(e, beside.owner, beside.top);
                    walkways.meets(stretch, along, contact, stops);
                }
                continue;
            }
            let Some(surroundings) = surroundings else {
                continue;
            };
            let Some((outside, beside_top)) =
                pose.built_beside(surroundings, [x, z], [own_x, own_z])
            else {
                continue;
            };
            let row = into.row_of(outside);
            let rise = beside_top - top as f64;
            let ends_road = walkway
                && (rise > 0.0 || (rise == 0.0 && surroundings.tallest_top(outside) > beside_top));
            if ends_road {
                into.ends[row] += 1;
            } else if rise == 0.0 {
                into.level[row] += 1;
            } else {
                into.step(row, rise);
            }
        }
    }

    fn beside_anything(
        &self,
        pose: &PlacedStamp,
        edge: usize,
        surroundings: Option<&dyn Surroundings>,
    ) -> bool {
        let stamp = pose.stamp();
        let cell = stamp.seam_cell[edge] as usize;
        let side = usize::from(stamp.seam_side[edge]);
        let beside_column = i64::from(stamp.column[cell]) + i64::from(SIDE_DX[side]);
        let beside_row = i64::from(stamp.row[cell]) + i64::from(SIDE_DZ[side]);
        if stamp.owns_cell(beside_column, beside_row) {
            return false;
        }
        let x = (beside_column as i32).wrapping_add(pose.offset_x);
        let z = (beside_row as i32).wrapping_add(pose.offset_z);
        let (own_x, own_z) = (pose.cell_x(cell), pose.cell_z(cell));
        if self
            .grid
            .highest_beside(x, z, own_x, own_z, pose.phase())
            .is_some()
        {
            return true;
        }
        surroundings.is_some_and(|surroundings| {
            pose.built_beside(surroundings, [x, z], [own_x, own_z])
                .is_some()
        })
    }

    pub fn clean_fit(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        let (clean, fit) = self.fits_cleanly(candidate)?;
        Ok((clean && fit.joined_cells > 0).then_some(fit))
    }

    pub fn clean_contact(
        &mut self,
        candidate: &RoadPlacement,
    ) -> Result<Option<RoadFit>, PoseError> {
        let (clean, fit) = self.fits_cleanly(candidate)?;
        Ok((clean && fit.met_cells > 0 && fit.equal_cells == fit.met_cells).then_some(fit))
    }

    fn fits_cleanly(&mut self, candidate: &RoadPlacement) -> Result<(bool, RoadFit), PoseError> {
        let pose = PlacedStamp::at(candidate)?;
        let key = pose.key();
        match self.memo().recall(&key) {
            Some((Known::Complete, fit)) => {
                return Ok((fit.mismatched_cells == 0 && fit.overlapping_cells == 0, fit));
            }
            Some((Known::Clashed, _)) => return Ok((false, RoadFit::default())),
            None => {}
        }
        let mut into = RoadFit::default();
        let clean = self.judge_cleanly(&pose, &mut into);
        let known = if clean {
            Known::Complete
        } else {
            Known::Clashed
        };
        self.memo().remember(key, known, into);
        Ok((clean, into))
    }

    fn judge_cleanly(&mut self, pose: &PlacedStamp, into: &mut RoadFit) -> bool {
        if !self.reaches(pose) {
            return true;
        }
        into.overlapping_cells = self.occupied_cells(pose, true);
        if into.overlapping_cells > 0 {
            return false;
        }
        self.count_seams(pose, into, true)
    }

    fn reaches(&self, pose: &PlacedStamp) -> bool {
        self.grid.reaches_levels(
            pose.stamp(),
            pose.offset_x,
            pose.offset_z,
            pose.y_sixteenths,
        )
    }

    fn occupied_cells(&self, pose: &PlacedStamp, stop_at_first: bool) -> u32 {
        self.grid.occupied_cells(
            pose.stamp(),
            pose.offset_x,
            pose.offset_z,
            pose.y_sixteenths,
            pose.phase(),
            stop_at_first,
        )
    }

    fn count_seams(
        &mut self,
        pose: &PlacedStamp,
        into: &mut RoadFit,
        stop_at_mismatch: bool,
    ) -> bool {
        for line in 0..pose.stamp().seam_line_end.len() {
            self.collect_line(pose, line, stop_at_mismatch);
            if stop_at_mismatch && self.seams.mismatch_certain() {
                return false;
            }
            self.seams.classify();
            into.met_cells += self.seams.pairs() as u32;
            for i in 0..self.seams.pairs() {
                if self.seams.equal[i] {
                    into.equal_cells += 1;
                }
                let status = self.seams.status[i];
                if status == MISMATCHED {
                    into.mismatched_cells += 1;
                }
                if status != JOINED {
                    continue;
                }
                into.joined_cells += 1;
                if self.seams.own_road[i] != 0 {
                    into.joined_road_cells += 1;
                }
            }
            if stop_at_mismatch && into.mismatched_cells > 0 {
                return false;
            }
        }
        into.mismatched_cells == 0
    }

    fn surfaces_touch(
        &self,
        pose: &PlacedStamp,
        partner: i32,
        cell: [i32; 2],
        neighbour: [i32; 2],
        top: i64,
    ) -> bool {
        let Some(Some(other)) = usize::try_from(partner)
            .ok()
            .and_then(|i| self.poses.get(i))
        else {
            return true;
        };
        if pose.surface.patches.is_empty() && other.surface.patches.is_empty() {
            return true;
        }
        let own_cell = pose.cell_patch(cell[0], cell[1], top);
        let other_cell = pose.cell_patch(neighbour[0], neighbour[1], top);
        let region = RoadPatch::rectangle(
            own_cell.origin[0].min(other_cell.origin[0]),
            own_cell.origin[1].min(other_cell.origin[1]),
            own_cell.origin[0].max(other_cell.origin[0]) + STUD as f64,
            own_cell.origin[1].max(other_cell.origin[1]) + STUD as f64,
            top as f64,
        );
        let own_count = pose.surface.patches.len().max(1);
        let other_count = other.surface.patches.len().max(1);
        for i in 0..own_count {
            let a = pose
                .surface
                .patches
                .get(i)
                .map_or(own_cell, |patch| pose.placed_patch(patch));
            if !a.meets_region(&region) {
                continue;
            }
            for j in 0..other_count {
                let b = other
                    .surface
                    .patches
                    .get(j)
                    .map_or(other_cell, |patch| other.placed_patch(patch));
                if contact(&a, &b, &region) {
                    return true;
                }
            }
        }
        false
    }

    fn collect_line(&mut self, pose: &PlacedStamp, line: usize, stop_at_mismatch: bool) {
        let stamp = pose.stamp();
        let phase = pose.phase();
        let from = if line == 0 {
            0
        } else {
            stamp.seam_line_end[line - 1] as usize
        };
        let to = stamp.seam_line_end[line] as usize;
        self.seams.reset();
        for e in from..to {
            let cell = stamp.seam_cell[e] as usize;
            let side = stamp.seam_side[e];
            let (x, z, top) = (pose.cell_x(cell), pose.cell_z(cell), pose.top(cell));
            let road = stamp.road[cell];
            let along = i64::from(if across_x(side) { z } else { x });
            let neighbour_x = x.wrapping_add(SIDE_DX[usize::from(side)]);
            let neighbour_z = z.wrapping_add(SIDE_DZ[usize::from(side)]);
            let mut met = false;
            let mut separated = false;
            let mut found = self
                .cursor
                .seek(&self.grid, neighbour_x, neighbour_z, top, phase);
            while found {
                let partner = self.cursor.owner(&self.grid);
                let touching =
                    self.surfaces_touch(pose, partner, [x, z], [neighbour_x, neighbour_z], top);
                separated |= !touching;
                if touching && !(pose.overlapping && self.grid.holds(x, z, top, partner)) {
                    let stud = raised_stud(stamp.stud[cell], pose.y_sixteenths);
                    let partner_road = self.cursor.road(&self.grid);
                    let partner_stud = self.cursor.stud(&self.grid);
                    self.seams.push(
                        e as u32,
                        along,
                        partner,
                        road,
                        stud,
                        partner_road,
                        partner_stud,
                    );
                    if stop_at_mismatch && self.seams.mismatch_certain() {
                        return;
                    }
                    met = true;
                }
                found = self.cursor.advance(&self.grid);
            }
            if !met && road != 0 && (!stamp.seam_closed[e] || separated) {
                self.seams.open.push(e as u32);
                if separated {
                    self.seams.separated.push(e as u32);
                }
            }
        }
    }
}

fn blocks_road(rise: i64, stud: i64) -> bool {
    rise > 0 || stud == i64::from(NO_STUD)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::{SurfaceCells, NO_TOP};

    const PLATE_STUDS: usize = 8;
    const PLATE_LDU: i32 = PLATE_STUDS as i32 * STUD as i32;

    fn road_plate() -> Rc<RoadSurface> {
        let count = PLATE_STUDS * PLATE_STUDS;
        let cells = SurfaceCells {
            top: vec![0; count],
            stud: vec![NO_STUD; count],
            road: vec![1; count],
            occupied: vec![1; count],
        };
        let corner = -PLATE_LDU / 2;
        Rc::new(RoadSurface::new(1, corner, corner, PLATE_STUDS, PLATE_STUDS, cells).unwrap())
    }

    #[test]
    fn a_road_added_after_others_were_removed_reuses_their_room_and_reports_as_if_they_never_were()
    {
        let surface = road_plate();
        let at = |id: i32, column: i32| RoadPlacement {
            id,
            x: column * PLATE_LDU,
            z: 0,
            y_ldu: 0,
            rot: 0,
            surface: Rc::clone(&surface),
        };
        let mut edited = RoadNetwork::new();
        edited.add(&at(1, 0)).unwrap();
        for id in 2..500 {
            edited.add(&at(id, id % 3)).unwrap();
            edited.report(None);
            assert!(edited.remove(id));
        }
        edited.add(&at(500, 1)).unwrap();
        edited.add(&at(501, 1)).unwrap();
        let mut fresh = RoadNetwork::new();
        for placement in [at(1, 0), at(500, 1), at(501, 1)] {
            fresh.add(&placement).unwrap();
        }

        assert_eq!(edited.poses.len(), 3);
        let report = edited.report(None);
        assert!(report.joined_cells > 0);
        assert_eq!(report.overlaps, [(500, 501)]);
        assert_eq!(report, fresh.report(None));
    }

    type Spot = (i32, i32, u8);
    type Held = (Spot, [u32; 2]);

    fn placed(surface: &Rc<RoadSurface>, id: i32, (column, row, rot): Spot) -> RoadPlacement {
        RoadPlacement {
            id,
            x: column * PLATE_LDU,
            z: row * PLATE_LDU,
            y_ldu: 0,
            rot,
            surface: Rc::clone(surface),
        }
    }

    fn held(network: &mut RoadNetwork, order: &[Spot]) -> Vec<Held> {
        let report = network.report(None);
        assert_eq!(report.placement_cells.len(), order.len());
        let joined: u32 = report
            .placement_cells
            .iter()
            .map(|cells| cells[PLACEMENT_JOINED])
            .sum();
        assert_eq!(joined, report.joined_cells);
        let mut held: Vec<Held> = order.iter().copied().zip(report.placement_cells).collect();
        held.sort_unstable();
        held
    }

    fn laid(surface: &Rc<RoadSurface>, order: &[Spot], ids: &[i32]) -> Vec<Held> {
        let mut network = RoadNetwork::new();
        for (&spot, &id) in order.iter().zip(ids) {
            network.add(&placed(surface, id, spot)).unwrap();
        }
        held(&mut network, order)
    }

    fn relaid(surface: &Rc<RoadSurface>, order: &[Spot], lifted: usize) -> Vec<Held> {
        let mut network = RoadNetwork::new();
        for (id, &spot) in order.iter().enumerate() {
            network.add(&placed(surface, id as i32, spot)).unwrap();
        }
        network.report(None);
        assert!(network.remove(lifted as i32));
        network.report(None);
        network
            .add(&placed(surface, order.len() as i32, order[lifted]))
            .unwrap();
        let mut now = order.to_vec();
        let back = now.remove(lifted);
        now.push(back);
        held(&mut network, &now)
    }

    fn orders(spots: &[Spot]) -> Vec<Vec<Spot>> {
        if spots.len() <= 1 {
            return vec![spots.to_vec()];
        }
        let mut all = Vec::new();
        for first in 0..spots.len() {
            let mut rest = spots.to_vec();
            let head = rest.remove(first);
            for mut tail in orders(&rest) {
                tail.insert(0, head);
                all.push(tail);
            }
        }
        all
    }

    #[test]
    fn which_plate_of_a_joined_pair_holds_its_cells_depends_only_on_where_the_plates_lie() {
        let surface = road_plate();
        let layouts: [&[Spot]; 5] = [
            &[(0, 0, 0), (1, 0, 0)],
            &[(0, 0, 0), (0, 1, 0)],
            &[(-2, 1, 2), (-2, -1, 2), (-2, 0, 2)],
            &[(0, 0, 1), (1, 0, 3), (1, 1, 0)],
            &[(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)],
        ];
        for spots in layouts {
            let ascending: Vec<i32> = (0..spots.len() as i32).collect();
            let descending: Vec<i32> = ascending.iter().rev().copied().collect();
            let shared = vec![7; spots.len()];
            let expected = laid(&surface, spots, &ascending);
            let joined: u32 = expected
                .iter()
                .map(|(_, cells)| cells[PLACEMENT_JOINED])
                .sum();
            assert!(joined >= PLATE_STUDS as u32);
            for order in orders(spots) {
                for ids in [&ascending, &descending, &shared] {
                    assert_eq!(
                        laid(&surface, &order, ids),
                        expected,
                        "{order:?} as {ids:?}"
                    );
                }
                for lifted in 0..order.len() {
                    assert_eq!(relaid(&surface, &order, lifted), expected, "{order:?}");
                }
            }
        }
    }

    #[test]
    fn interlocking_custom_roads_with_the_same_corner_keep_their_counts_when_ids_change() {
        let make = |id: u32, pattern: &[&str]| {
            let rows = pattern.len();
            let columns = pattern[0].len();
            let present: Vec<bool> = pattern
                .iter()
                .flat_map(|row| row.chars().map(|cell| cell == 'x'))
                .collect();
            Rc::new(
                RoadSurface::new(
                    id,
                    0,
                    0,
                    columns,
                    rows,
                    SurfaceCells {
                        top: present
                            .iter()
                            .map(|&cell| if cell { 0 } else { NO_TOP })
                            .collect(),
                        stud: vec![NO_STUD; present.len()],
                        road: present.iter().map(|&cell| u8::from(cell)).collect(),
                        occupied: present.iter().map(|&cell| u8::from(cell)).collect(),
                    },
                )
                .unwrap(),
            )
        };
        let first = make(1, &["xx.", "x..", "..."]);
        let second = make(2, &["..x", ".xx", "xxx"]);
        for rot in 0..4 {
            let mut results = Vec::new();
            for (ids, reverse) in [
                ([1, 2], false),
                ([2, 1], false),
                ([1, 2], true),
                ([2, 1], true),
            ] {
                let placements = [
                    RoadPlacement {
                        id: ids[0],
                        x: 0,
                        z: 0,
                        y_ldu: 0,
                        rot,
                        surface: Rc::clone(&first),
                    },
                    RoadPlacement {
                        id: ids[1],
                        x: 0,
                        z: 0,
                        y_ldu: 0,
                        rot,
                        surface: Rc::clone(&second),
                    },
                ];
                let mut network = RoadNetwork::new();
                let order = if reverse { [1, 0] } else { [0, 1] };
                for index in order {
                    network.add(&placements[index]).unwrap();
                }
                let report = network.report(None);
                assert_eq!(report.joined_cells, 4);
                let mut cells = [[0; 2]; 2];
                for (rank, index) in order.into_iter().enumerate() {
                    cells[index] = report.placement_cells[rank];
                }
                results.push(cells);
            }
            assert_eq!(results, vec![results[0]; 4]);
        }
    }
}
