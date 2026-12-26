use rustc_hash::FxHashMap;
use std::cell::Cell;

use crate::surface::Stamp;

const BLOCK_SHIFT: i32 = 5;
const BLOCK_SIZE: i32 = 1 << BLOCK_SHIFT;
const BLOCK_MASK: i32 = BLOCK_SIZE - 1;
const BLOCK_SLOTS: usize = (BLOCK_SIZE * BLOCK_SIZE) as usize;
const FIRST_OVERFLOW_RECORDS: usize = 64;
pub(crate) const NO_OWNER: i32 = -1;
const NO_RECORD: i32 = -1;

fn slot_of(cell_x: i32, cell_z: i32) -> usize {
    (((cell_z & BLOCK_MASK) << BLOCK_SHIFT) | (cell_x & BLOCK_MASK)) as usize
}

struct CellBlock {
    claimed: u32,
    owner: Vec<i32>,
    top: Vec<i64>,
    phase: Vec<u16>,
    stud: Vec<i64>,
    road: Vec<u8>,
    next: Vec<i32>,
    next_overflow: usize,
    free_records: Vec<i32>,
    levels: Vec<(i64, u32)>,
    claimed_rows: [u32; BLOCK_SIZE as usize],
}

impl CellBlock {
    fn new() -> CellBlock {
        CellBlock {
            claimed: 0,
            owner: vec![NO_OWNER; BLOCK_SLOTS],
            top: vec![0; BLOCK_SLOTS],
            phase: vec![0; BLOCK_SLOTS],
            stud: vec![0; BLOCK_SLOTS],
            road: vec![0; BLOCK_SLOTS],
            next: vec![NO_RECORD; BLOCK_SLOTS],
            next_overflow: BLOCK_SLOTS,
            free_records: Vec::new(),
            levels: Vec::new(),
            claimed_rows: [0; BLOCK_SIZE as usize],
        }
    }

    fn first(&self, slot: usize) -> i32 {
        if self.owner[slot] == NO_OWNER {
            NO_RECORD
        } else {
            slot as i32
        }
    }

    fn next_of(&self, record: i32) -> i32 {
        self.next[record as usize]
    }

    fn matching(&self, record: i32, top: i64, phase: u16) -> i32 {
        let mut r = record;
        while r != NO_RECORD && (self.top[r as usize] != top || self.phase[r as usize] != phase) {
            r = self.next[r as usize];
        }
        r
    }

    fn holds_level(&self, top: i64) -> bool {
        self.levels.iter().any(|&(level, _)| level == top)
    }

    fn claim(&mut self, slot: usize, owner: i32, top: i64, phase: u16, stud: i64, road: u8) {
        let mut record = slot;
        if self.owner[slot] != NO_OWNER {
            record = self.overflow_record();
            self.next[record] = self.next[slot];
            self.next[slot] = record as i32;
        }
        self.owner[record] = owner;
        self.top[record] = top;
        self.phase[record] = phase;
        self.stud[record] = stud;
        self.road[record] = road;
        self.claimed += 1;
        self.claimed_rows[slot >> BLOCK_SHIFT] |= 1 << (slot & BLOCK_MASK as usize);
        match self.levels.iter_mut().find(|(level, _)| *level == top) {
            Some((_, claims)) => *claims += 1,
            None => self.levels.push((top, 1)),
        }
    }

    fn unclaim(&mut self, slot: usize, owner: i32) -> bool {
        let mut before = NO_RECORD;
        let mut record = self.first(slot);
        while record != NO_RECORD && self.owner[record as usize] != owner {
            before = record;
            record = self.next[record as usize];
        }
        if record == NO_RECORD {
            return false;
        }
        let top = self.top[record as usize];
        if record as usize == slot {
            self.unlink_head(slot);
        } else {
            self.next[before as usize] = self.next[record as usize];
            self.free_record(record as usize);
        }
        self.claimed -= 1;
        if self.owner[slot] == NO_OWNER {
            self.claimed_rows[slot >> BLOCK_SHIFT] &= !(1 << (slot & BLOCK_MASK as usize));
        }
        if let Some(at) = self.levels.iter().position(|&(level, _)| level == top) {
            self.levels[at].1 -= 1;
            if self.levels[at].1 == 0 {
                self.levels.swap_remove(at);
            }
        }
        true
    }

    fn clear(&mut self) {
        self.owner[..BLOCK_SLOTS].fill(NO_OWNER);
        self.next[..BLOCK_SLOTS].fill(NO_RECORD);
        self.next_overflow = BLOCK_SLOTS;
        self.free_records.clear();
        self.claimed = 0;
        self.levels.clear();
        self.claimed_rows = [0; BLOCK_SIZE as usize];
    }

    fn unlink_head(&mut self, slot: usize) {
        let mut before_tail = NO_RECORD;
        let mut tail = slot;
        while self.next[tail] != NO_RECORD {
            before_tail = tail as i32;
            tail = self.next[tail] as usize;
        }
        if tail == slot {
            self.owner[slot] = NO_OWNER;
            return;
        }
        self.owner[slot] = self.owner[tail];
        self.top[slot] = self.top[tail];
        self.phase[slot] = self.phase[tail];
        self.stud[slot] = self.stud[tail];
        self.road[slot] = self.road[tail];
        self.next[before_tail as usize] = NO_RECORD;
        self.free_record(tail);
    }

    fn overflow_record(&mut self) -> usize {
        if let Some(record) = self.free_records.pop() {
            return record as usize;
        }
        let record = self.next_overflow;
        self.next_overflow += 1;
        if record >= self.owner.len() {
            let overflow = self.owner.len() - BLOCK_SLOTS;
            let capacity = BLOCK_SLOTS + FIRST_OVERFLOW_RECORDS.max(2 * overflow);
            self.owner.resize(capacity, NO_OWNER);
            self.top.resize(capacity, 0);
            self.phase.resize(capacity, 0);
            self.stud.resize(capacity, 0);
            self.road.resize(capacity, 0);
            self.next.resize(capacity, NO_RECORD);
        }
        record
    }

    fn free_record(&mut self, record: usize) {
        self.next[record] = NO_RECORD;
        self.free_records.push(record as i32);
    }
}

const NO_BLOCK: i32 = i32::MIN;

pub(crate) struct CellGrid {
    blocks: Vec<CellBlock>,
    at: FxHashMap<(i32, i32), u32>,
    free: Vec<u32>,
    last: Cell<((i32, i32), u32)>,
}

impl Default for CellGrid {
    fn default() -> CellGrid {
        CellGrid {
            blocks: Vec::new(),
            at: FxHashMap::default(),
            free: Vec::new(),
            last: Cell::new(((NO_BLOCK, NO_BLOCK), 0)),
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Cursor {
    block: u32,
    record: i32,
    top: i64,
    phase: u16,
}

impl Default for Cursor {
    fn default() -> Cursor {
        Cursor {
            block: 0,
            record: NO_RECORD,
            top: 0,
            phase: 0,
        }
    }
}

impl Cursor {
    pub fn seek(
        &mut self,
        grid: &CellGrid,
        cell_x: i32,
        cell_z: i32,
        top: i64,
        phase: u16,
    ) -> bool {
        self.top = top;
        self.phase = phase;
        self.record = NO_RECORD;
        let Some(block) = grid.block_index(cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT) else {
            return false;
        };
        self.block = block;
        let cells = &grid.blocks[block as usize];
        self.record = cells.matching(cells.first(slot_of(cell_x, cell_z)), top, phase);
        self.record != NO_RECORD
    }

    pub fn advance(&mut self, grid: &CellGrid) -> bool {
        let cells = &grid.blocks[self.block as usize];
        self.record = cells.matching(cells.next_of(self.record), self.top, self.phase);
        self.record != NO_RECORD
    }

    pub fn owner(&self, grid: &CellGrid) -> i32 {
        grid.blocks[self.block as usize].owner[self.record as usize]
    }

    pub fn stud(&self, grid: &CellGrid) -> i64 {
        grid.blocks[self.block as usize].stud[self.record as usize]
    }

    pub fn road(&self, grid: &CellGrid) -> u8 {
        grid.blocks[self.block as usize].road[self.record as usize]
    }
}

pub(crate) struct Beside {
    pub owner: i32,
    pub top: i64,
    pub stud: i64,
    pub road: u8,
}

impl CellGrid {
    fn block_index(&self, block_x: i32, block_z: i32) -> Option<u32> {
        let (key, index) = self.last.get();
        if key == (block_x, block_z) {
            return Some(index);
        }
        let index = self.at.get(&(block_x, block_z)).copied()?;
        self.last.set(((block_x, block_z), index));
        Some(index)
    }

    fn block(&self, block_x: i32, block_z: i32) -> Option<&CellBlock> {
        self.block_index(block_x, block_z)
            .map(|index| &self.blocks[index as usize])
    }

    #[allow(clippy::too_many_arguments)]
    pub fn claim(
        &mut self,
        cell_x: i32,
        cell_z: i32,
        owner: i32,
        top: i64,
        phase: u16,
        stud: i64,
        road: u8,
    ) {
        let key = (cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT);
        let index = match self.at.get(&key) {
            Some(&index) => index,
            None => {
                let index = match self.free.pop() {
                    Some(index) => index,
                    None => {
                        self.blocks.push(CellBlock::new());
                        self.blocks.len() as u32 - 1
                    }
                };
                self.at.insert(key, index);
                self.last.set(((NO_BLOCK, NO_BLOCK), 0));
                index
            }
        };
        self.blocks[index as usize].claim(slot_of(cell_x, cell_z), owner, top, phase, stud, road);
    }

    pub fn unclaim(&mut self, cell_x: i32, cell_z: i32, owner: i32) -> bool {
        let key = (cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT);
        let Some(&index) = self.at.get(&key) else {
            return false;
        };
        let block = &mut self.blocks[index as usize];
        if !block.unclaim(slot_of(cell_x, cell_z), owner) {
            return false;
        }
        if block.claimed == 0 {
            block.clear();
            self.at.remove(&key);
            self.last.set(((NO_BLOCK, NO_BLOCK), 0));
            self.free.push(index);
        }
        true
    }

    pub fn clear(&mut self) {
        for (_, index) in self.at.drain() {
            let block = &mut self.blocks[index as usize];
            if block.claimed > 0 {
                block.clear();
            }
            self.free.push(index);
        }
        self.last.set(((NO_BLOCK, NO_BLOCK), 0));
    }

    pub fn flag_owners_in(&self, min_x: i32, min_z: i32, max_x: i32, max_z: i32, flags: &mut [u8]) {
        for block_z in (min_z >> BLOCK_SHIFT)..=(max_z >> BLOCK_SHIFT) {
            for block_x in (min_x >> BLOCK_SHIFT)..=(max_x >> BLOCK_SHIFT) {
                let Some(block) = self.block(block_x, block_z) else {
                    continue;
                };
                let from_x = min_x.max(block_x << BLOCK_SHIFT);
                let to_x = max_x.min((block_x << BLOCK_SHIFT) | BLOCK_MASK);
                let from_z = min_z.max(block_z << BLOCK_SHIFT);
                let to_z = max_z.min((block_z << BLOCK_SHIFT) | BLOCK_MASK);
                for z in from_z..=to_z {
                    for x in from_x..=to_x {
                        let mut r = block.first(slot_of(x, z));
                        while r != NO_RECORD {
                            if let Some(flag) = flags.get_mut(block.owner[r as usize] as usize) {
                                *flag = 1;
                            }
                            r = block.next[r as usize];
                        }
                    }
                }
            }
        }
    }

    pub fn occupied_cells(
        &self,
        stamp: &Stamp,
        offset_x: i32,
        offset_z: i32,
        y_sixteenths: i64,
        phase: u16,
        stop_at_first: bool,
    ) -> u32 {
        let width = stamp.width as i32;
        let max_x = offset_x.wrapping_add(width - 1);
        let max_z = offset_z.wrapping_add(stamp.depth as i32 - 1);
        let mut occupied = 0;
        for block_z in (offset_z >> BLOCK_SHIFT)..=(max_z >> BLOCK_SHIFT) {
            for block_x in (offset_x >> BLOCK_SHIFT)..=(max_x >> BLOCK_SHIFT) {
                let Some(block) = self.block(block_x, block_z) else {
                    continue;
                };
                if block.claimed == 0 {
                    continue;
                }
                let from_x = offset_x.max(block_x << BLOCK_SHIFT);
                let to_x = max_x.min((block_x << BLOCK_SHIFT) | BLOCK_MASK);
                let from_z = offset_z.max(block_z << BLOCK_SHIFT);
                let to_z = max_z.min((block_z << BLOCK_SHIFT) | BLOCK_MASK);
                let first_slot = (from_x & BLOCK_MASK) as u32;
                let last_slot = (to_x & BLOCK_MASK) as u32;
                let span =
                    u32::MAX.checked_shr(31 - last_slot).unwrap_or(0) & (u32::MAX << first_slot);
                for z in from_z..=to_z {
                    let row_slot = ((z & BLOCK_MASK) << BLOCK_SHIFT) as usize;
                    let row_cell = i64::from(z - offset_z) * i64::from(width);
                    let start_cell = (row_cell + i64::from(from_x - offset_x)) as usize;
                    let present = stamp.present_run(start_cell).wrapping_shl(first_slot);
                    let mut met = block.claimed_rows[row_slot >> BLOCK_SHIFT] & present & span;
                    while met != 0 {
                        let slot = met.trailing_zeros() as usize;
                        met &= met - 1;
                        let x = (block_x << BLOCK_SHIFT) + slot as i32;
                        let mut r = block.first(row_slot | slot);
                        let cell = (row_cell + i64::from(x - offset_x)) as usize;
                        let top = stamp.top[cell] + y_sixteenths;
                        r = block.matching(r, top, phase);
                        if r == NO_RECORD {
                            continue;
                        }
                        occupied += 1;
                        if stop_at_first {
                            return occupied;
                        }
                    }
                }
            }
        }
        occupied
    }

    pub fn reaches_levels(
        &self,
        stamp: &Stamp,
        offset_x: i32,
        offset_z: i32,
        y_sixteenths: i64,
    ) -> bool {
        let max_x = offset_x.wrapping_add(stamp.width as i32);
        let max_z = offset_z.wrapping_add(stamp.depth as i32);
        for block_z in (offset_z.wrapping_sub(1) >> BLOCK_SHIFT)..=(max_z >> BLOCK_SHIFT) {
            for block_x in (offset_x.wrapping_sub(1) >> BLOCK_SHIFT)..=(max_x >> BLOCK_SHIFT) {
                let Some(block) = self.block(block_x, block_z) else {
                    continue;
                };
                if stamp
                    .levels
                    .iter()
                    .any(|&level| block.holds_level(level + y_sixteenths))
                {
                    return true;
                }
            }
        }
        false
    }

    pub fn highest_beside(
        &self,
        cell_x: i32,
        cell_z: i32,
        from_x: i32,
        from_z: i32,
        phase: u16,
    ) -> Option<Beside> {
        let block = self.block(cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT)?;
        let mut found: Option<Beside> = None;
        let mut r = block.first(slot_of(cell_x, cell_z));
        while r != NO_RECORD {
            let at = block.top[r as usize];
            let by = block.owner[r as usize];
            let higher = found.as_ref().is_none_or(|beside| at > beside.top);
            if block.phase[r as usize] == phase && higher && !self.holds_any(from_x, from_z, by) {
                found = Some(Beside {
                    owner: by,
                    top: at,
                    stud: block.stud[r as usize],
                    road: block.road[r as usize],
                });
            }
            r = block.next[r as usize];
        }
        found
    }

    pub fn carries_road(&self, cell_x: i32, cell_z: i32, top: i64, phase: u16, owner: i32) -> bool {
        let Some(block) = self.block(cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT) else {
            return false;
        };
        let mut r = block.matching(block.first(slot_of(cell_x, cell_z)), top, phase);
        while r != NO_RECORD {
            if block.owner[r as usize] == owner {
                return block.road[r as usize] != 0;
            }
            r = block.matching(block.next_of(r), top, phase);
        }
        false
    }

    pub fn holds_any(&self, cell_x: i32, cell_z: i32, owner: i32) -> bool {
        let Some(block) = self.block(cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT) else {
            return false;
        };
        let mut r = block.first(slot_of(cell_x, cell_z));
        while r != NO_RECORD {
            if block.owner[r as usize] == owner {
                return true;
            }
            r = block.next[r as usize];
        }
        false
    }

    pub fn holds(&self, cell_x: i32, cell_z: i32, top: i64, owner: i32) -> bool {
        let Some(block) = self.block(cell_x >> BLOCK_SHIFT, cell_z >> BLOCK_SHIFT) else {
            return false;
        };
        let mut r = block.first(slot_of(cell_x, cell_z));
        while r != NO_RECORD {
            if block.top[r as usize] == top && block.owner[r as usize] == owner {
                return true;
            }
            r = block.next[r as usize];
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{CellGrid, Cursor, BLOCK_SIZE};
    use crate::surface::{RoadSurface, Stamp, SurfaceCells, NO_STUD, NO_TOP};

    fn holed_stamp(width: usize, depth: usize) -> RoadSurface {
        let count = width * depth;
        let mut top = vec![0; count];
        for row in 0..depth {
            for column in 0..width {
                if (row + column) % 3 == 0 {
                    top[row * width + column] = NO_TOP;
                }
            }
        }
        RoadSurface::new(
            1,
            0,
            0,
            width,
            depth,
            SurfaceCells {
                top,
                stud: vec![NO_STUD; count],
                road: vec![1; count],
                occupied: vec![1; count],
            },
        )
        .expect("a surface of its own cell count")
    }

    fn occupied_by_cells(grid: &CellGrid, stamp: &Stamp, offset_x: i32, offset_z: i32) -> u32 {
        let mut occupied = 0;
        for row in 0..stamp.depth as i32 {
            for column in 0..stamp.width as i32 {
                let cell = (row as i64 * stamp.width + i64::from(column)) as usize;
                if !stamp.present[cell] {
                    continue;
                }
                let mut cursor = Cursor::default();
                if cursor.seek(grid, offset_x + column, offset_z + row, stamp.top[cell], 0) {
                    occupied += 1;
                }
            }
        }
        occupied
    }

    #[test]
    fn counts_overlap_with_a_holed_surface_at_every_offset_across_block_edges_after_claims_come_and_go(
    ) {
        let surface = holed_stamp(70, 45);
        let stamp = surface.stamp(0);
        let mut grid = CellGrid::default();
        for z in -40i32..60 {
            for x in -40i32..60 {
                if (x * 7 + z * 3).rem_euclid(5) < 3 {
                    grid.claim(x, z, 0, 0, 0, 0, 1);
                }
                if (x + z).rem_euclid(11) == 0 {
                    grid.claim(x, z, 1, 8, 0, 0, 1);
                }
            }
        }
        for round in 0..2 {
            for offset_z in [-45, -33, -1, 0, 7, 32] {
                for offset_x in [-70, -37, -32, -5, 0, 1, 31, 33] {
                    let counted = grid.occupied_cells(stamp, offset_x, offset_z, 0, 0, false);
                    assert_eq!(
                        counted,
                        occupied_by_cells(&grid, stamp, offset_x, offset_z),
                        "round {round} at {offset_x}, {offset_z}"
                    );
                    assert_eq!(
                        grid.occupied_cells(stamp, offset_x, offset_z, 0, 0, true) > 0,
                        counted > 0
                    );
                }
            }
            for z in -40i32..60 {
                for x in -40i32..60 {
                    if (x + 2 * z).rem_euclid(4) == 0 {
                        grid.unclaim(x, z, 0);
                        grid.unclaim(x, z, 1);
                    }
                }
            }
            grid.claim(100, 100, 2, 0, 0, 0, 1);
            grid.unclaim(100, 100, 2);
        }
    }

    const TOP: i64 = 128;
    const PHASE: u16 = 0;
    const STUD: i64 = 0;
    const ROAD: u8 = 1;

    fn owners_at(grid: &CellGrid, cell_x: i32, cell_z: i32) -> Vec<i32> {
        let mut cursor = Cursor::default();
        let mut owners = Vec::new();
        let mut found = cursor.seek(grid, cell_x, cell_z, TOP, PHASE);
        while found {
            owners.push(cursor.owner(grid));
            found = cursor.advance(grid);
        }
        owners
    }

    fn claimed(owners: &[i32]) -> CellGrid {
        let mut grid = CellGrid::default();
        for &owner in owners {
            grid.claim(3, 5, owner, TOP, PHASE, STUD, ROAD);
        }
        grid
    }

    #[test]
    fn keeps_a_cells_remaining_claims_in_the_order_a_grid_given_only_those_claims_holds_them() {
        let owners = [0, 1, 2, 3, 4];
        for gone in owners {
            let mut grid = claimed(&owners);
            assert!(grid.unclaim(3, 5, gone));
            let left: Vec<i32> = owners
                .iter()
                .copied()
                .filter(|&owner| owner != gone)
                .collect();
            assert_eq!(owners_at(&grid, 3, 5), owners_at(&claimed(&left), 3, 5));
        }
    }

    #[test]
    fn shows_a_cursor_nothing_on_a_block_whose_last_claim_went_even_once_its_slot_holds_claims_elsewhere(
    ) {
        let mut grid = CellGrid::default();
        grid.claim(3, 5, 0, TOP, PHASE, STUD, ROAD);
        grid.claim(3 + BLOCK_SIZE, 5, 1, TOP, PHASE, STUD, ROAD);
        let mut cursor = Cursor::default();
        assert!(cursor.seek(&grid, 3, 5, TOP, PHASE));
        assert!(grid.unclaim(3 + BLOCK_SIZE, 5, 1));
        assert!(grid.unclaim(3, 5, 0));
        grid.claim(3 + 4 * BLOCK_SIZE, 5, 2, TOP, PHASE, STUD, ROAD);
        assert!(!cursor.seek(&grid, 3, 5, TOP, PHASE));
        assert_eq!(owners_at(&grid, 3 + 4 * BLOCK_SIZE, 5), vec![2]);
    }

    #[test]
    fn refuses_to_unclaim_what_an_owner_never_claimed() {
        let mut grid = claimed(&[0]);
        assert!(!grid.unclaim(3, 5, 1));
        assert!(!grid.unclaim(4, 5, 0));
        assert_eq!(owners_at(&grid, 3, 5), vec![0]);
    }
}
