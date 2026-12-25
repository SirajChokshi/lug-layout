use std::ops::RangeInclusive;

use rustc_hash::FxHashMap;

const TILE_SHIFT: i32 = 6;
const TILE: i32 = 1 << TILE_SHIFT;
const TILE_MASK: i32 = TILE - 1;
const TILE_CELLS: usize = (TILE * TILE) as usize;
const WORD_BITS: i32 = 64;
const MAX_STACKED: u8 = u8::MAX;
const GROWTH_MARGIN_TILES: i32 = 2;
const MAX_GRID_TILES: i64 = 1 << 20;
const NO_TILE: u32 = u32::MAX;
const NO_OWNER: i32 = -1;
const STACKED: i32 = -2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CellOwner {
    Nobody,
    Sole(i32),
    Stacked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaneError {
    TooManyStacked { cell_x: i32, cell_z: i32 },
    NothingToRemove { cell_x: i32, cell_z: i32 },
    NotInTile { owner: i32 },
    NotInCell { owner: i32 },
}

enum TileOwners {
    Empty,
    Sole(i32),
    Mixed(Box<[i32]>),
}

#[derive(Clone, Copy)]
struct Reach {
    min_x: i32,
    min_z: i32,
    max_x: i32,
    max_z: i32,
}

pub struct StudPlane {
    tile_x0: i32,
    tile_z0: i32,
    tiles_w: i32,
    tiles_d: i32,
    slot_of: Vec<u32>,
    outlying: FxHashMap<(i32, i32), u32>,
    rows: Vec<u64>,
    counts: Vec<u8>,
    fill: Vec<u32>,
    owners: Vec<TileOwners>,
    spare_cells: Vec<Box<[i32]>>,
    stacks: FxHashMap<u32, Vec<i32>>,
    reach: Option<Reach>,
}

impl Default for StudPlane {
    fn default() -> Self {
        Self::new()
    }
}

impl StudPlane {
    pub fn new() -> Self {
        Self {
            tile_x0: 0,
            tile_z0: 0,
            tiles_w: 0,
            tiles_d: 0,
            slot_of: Vec::new(),
            outlying: FxHashMap::default(),
            rows: Vec::new(),
            counts: Vec::new(),
            fill: Vec::new(),
            owners: Vec::new(),
            spare_cells: Vec::new(),
            stacks: FxHashMap::default(),
            reach: None,
        }
    }

    pub fn add(&mut self, cell_x: i32, cell_z: i32, owner: i32) -> Result<(), PlaneError> {
        let slot = self.ensure_tile(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        let local = local_cell(cell_x, cell_z);
        let at = slot as usize * TILE_CELLS + local;
        let stacked = self.counts[at];
        if stacked == MAX_STACKED {
            return Err(PlaneError::TooManyStacked { cell_x, cell_z });
        }
        self.own(slot, local, stacked, owner);
        self.counts[at] = stacked + 1;
        self.rows[slot as usize * TILE as usize + (cell_z & TILE_MASK) as usize] |=
            1u64 << (cell_x & TILE_MASK);
        self.reach = Some(match self.reach {
            None => Reach {
                min_x: cell_x,
                min_z: cell_z,
                max_x: cell_x,
                max_z: cell_z,
            },
            Some(reach) => Reach {
                min_x: reach.min_x.min(cell_x),
                min_z: reach.min_z.min(cell_z),
                max_x: reach.max_x.max(cell_x),
                max_z: reach.max_z.max(cell_z),
            },
        });
        Ok(())
    }

    pub fn remove(&mut self, cell_x: i32, cell_z: i32, owner: i32) -> Result<(), PlaneError> {
        let slot = self.slot_at(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        let local = local_cell(cell_x, cell_z);
        let stacked = if slot == NO_TILE {
            0
        } else {
            self.counts[slot as usize * TILE_CELLS + local]
        };
        if stacked == 0 {
            return Err(PlaneError::NothingToRemove { cell_x, cell_z });
        }
        self.disown(slot, local, stacked, owner)?;
        self.counts[slot as usize * TILE_CELLS + local] = stacked - 1;
        if stacked == 1 {
            self.rows[slot as usize * TILE as usize + (cell_z & TILE_MASK) as usize] &=
                !(1u64 << (cell_x & TILE_MASK));
        }
        Ok(())
    }

    pub fn clear(&mut self) {
        self.rows.fill(0);
        self.counts.fill(0);
        self.fill.fill(0);
        for tile in 0..self.owners.len() {
            self.vacate(tile);
        }
        for stack in self.stacks.values_mut() {
            stack.clear();
        }
    }

    pub fn owner_at(&self, cell_x: i32, cell_z: i32) -> CellOwner {
        let slot = self.slot_at(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        if slot == NO_TILE {
            return CellOwner::Nobody;
        }
        let row = self.rows[slot as usize * TILE as usize + (cell_z & TILE_MASK) as usize];
        if (row >> (cell_x & TILE_MASK)) & 1 == 0 {
            return CellOwner::Nobody;
        }
        match &self.owners[slot as usize] {
            TileOwners::Empty => CellOwner::Nobody,
            TileOwners::Sole(owner) => CellOwner::Sole(*owner),
            TileOwners::Mixed(cells) => match cells[local_cell(cell_x, cell_z)] {
                NO_OWNER => CellOwner::Nobody,
                STACKED => CellOwner::Stacked,
                owner => CellOwner::Sole(owner),
            },
        }
    }

    pub fn stacked_owners(&self, cell_x: i32, cell_z: i32, out: &mut Vec<i32>) {
        out.clear();
        let slot = self.slot_at(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        if slot == NO_TILE {
            return;
        }
        let Some(stack) = self
            .stacks
            .get(&stack_key(slot, local_cell(cell_x, cell_z)))
        else {
            return;
        };
        for &owner in stack.iter().rev() {
            if !out.contains(&owner) {
                out.push(owner);
            }
        }
    }

    pub fn count_under(
        &self,
        raster: &[u64],
        rows: i32,
        words: i32,
        cell_x: i32,
        cell_z: i32,
    ) -> u32 {
        let Some(reach) = self.reach else {
            return 0;
        };
        let first_row = 0.max(reach.min_z - cell_z);
        let last_row = (rows - 1).min(reach.max_z - cell_z);
        let first_word = 0.max((reach.min_x - cell_x) >> TILE_SHIFT);
        let last_word = (words - 1).min((reach.max_x - cell_x) >> TILE_SHIFT);
        if first_row > last_row || first_word > last_word {
            return 0;
        }
        let shift = cell_x & TILE_MASK;
        let column = (cell_x >> TILE_SHIFT) - self.tile_x0;
        let mut n = 0;
        for j in first_row..=last_row {
            let row = cell_z + j;
            let tile_row = (row >> TILE_SHIFT) - self.tile_z0;
            if tile_row < 0 || tile_row >= self.tiles_d {
                continue;
            }
            let slot_row = tile_row * self.tiles_w;
            let r = (row & TILE_MASK) as usize;
            let raster_row = &raster[(j * words) as usize..((j + 1) * words) as usize];
            let mut current = self.word(slot_row, column + first_word, r);
            for w in first_word..=last_word {
                let next = self.word(slot_row, column + w + 1, r);
                let window = shifted_window(current, next, shift);
                n += (window & raster_row[w as usize]).count_ones();
                current = next;
            }
        }
        if self.outlying.is_empty() {
            return n;
        }
        n + self.count_outlying(
            raster,
            words,
            [cell_x, cell_z],
            first_row..=last_row,
            first_word..=last_word,
        )
    }

    #[cold]
    fn count_outlying(
        &self,
        raster: &[u64],
        words: i32,
        [cell_x, cell_z]: [i32; 2],
        rows: RangeInclusive<i32>,
        columns: RangeInclusive<i32>,
    ) -> u32 {
        rows.flat_map(|j| columns.clone().map(move |w| (j, w)))
            .map(|(j, w)| {
                let at = self.outlying_window(cell_x + w * TILE, cell_z + j);
                (at & raster[(j * words + w) as usize]).count_ones()
            })
            .sum()
    }

    fn outlying_window(&self, cell_x: i32, cell_z: i32) -> u64 {
        let word = |tile_x: i32| {
            let slot = self.outlying_slot(tile_x, cell_z >> TILE_SHIFT);
            u128::from(self.row_of(slot, (cell_z & TILE_MASK) as usize))
        };
        let tile_x = cell_x >> TILE_SHIFT;
        let both = word(tile_x + 1) << WORD_BITS | word(tile_x);
        (both >> (cell_x & TILE_MASK)) as u64
    }

    fn word(&self, slot_row: i32, column: i32, row: usize) -> u64 {
        if column < 0 || column >= self.tiles_w {
            return 0;
        }
        self.row_of(self.slot_of[(slot_row + column) as usize], row)
    }

    fn row_of(&self, slot: u32, row: usize) -> u64 {
        match slot {
            NO_TILE => 0,
            slot => self.rows[slot as usize * TILE as usize + row],
        }
    }

    fn own(&mut self, slot: u32, local: usize, stacked: u8, owner: i32) {
        let s = slot as usize;
        let fill = self.fill[s];
        self.fill[s] = fill + 1;
        if fill == 0 {
            self.owners[s] = TileOwners::Sole(owner);
            return;
        }
        if let TileOwners::Sole(sole) = self.owners[s] {
            if sole == owner {
                return;
            }
            let first = s * TILE_CELLS;
            let mut cells = self
                .spare_cells
                .pop()
                .unwrap_or_else(|| vec![NO_OWNER; TILE_CELLS].into_boxed_slice());
            for (cell, &count) in cells
                .iter_mut()
                .zip(&self.counts[first..first + TILE_CELLS])
            {
                *cell = if count > 0 { sole } else { NO_OWNER };
            }
            self.owners[s] = TileOwners::Mixed(cells);
        }
        let TileOwners::Mixed(cells) = &mut self.owners[s] else {
            return;
        };
        let at = cells[local];
        if stacked == 0 {
            cells[local] = owner;
            return;
        }
        if at == owner {
            return;
        }
        let stack = self.stacks.entry(stack_key(slot, local)).or_default();
        if at != STACKED {
            stack.extend(std::iter::repeat_n(at, usize::from(stacked)));
            cells[local] = STACKED;
        }
        stack.push(owner);
    }

    fn disown(
        &mut self,
        slot: u32,
        local: usize,
        stacked: u8,
        owner: i32,
    ) -> Result<(), PlaneError> {
        let s = slot as usize;
        self.fill[s] -= 1;
        let fill = self.fill[s];
        match &mut self.owners[s] {
            TileOwners::Empty => return Err(PlaneError::NotInTile { owner }),
            TileOwners::Sole(sole) => {
                if *sole != owner {
                    return Err(PlaneError::NotInTile { owner });
                }
            }
            TileOwners::Mixed(cells) => {
                let at = cells[local];
                if at == STACKED {
                    cells[local] = pop_stacked(&mut self.stacks, stack_key(slot, local), owner)?;
                } else if at != owner {
                    return Err(PlaneError::NotInCell { owner });
                } else if stacked == 1 {
                    cells[local] = NO_OWNER;
                }
            }
        }
        if fill == 0 {
            self.vacate(s);
        }
        Ok(())
    }

    fn vacate(&mut self, tile: usize) {
        if let TileOwners::Mixed(cells) =
            std::mem::replace(&mut self.owners[tile], TileOwners::Empty)
        {
            self.spare_cells.push(cells);
        }
    }

    fn slot_at(&self, tile_x: i32, tile_z: i32) -> u32 {
        let x = tile_x - self.tile_x0;
        let z = tile_z - self.tile_z0;
        if x < 0 || z < 0 || x >= self.tiles_w || z >= self.tiles_d {
            return self.outlying_slot(tile_x, tile_z);
        }
        self.slot_of[(z * self.tiles_w + x) as usize]
    }

    fn outlying_slot(&self, tile_x: i32, tile_z: i32) -> u32 {
        if self.outlying.is_empty() {
            return NO_TILE;
        }
        self.outlying
            .get(&(tile_x, tile_z))
            .copied()
            .unwrap_or(NO_TILE)
    }

    fn in_grid(&self, tile_x: i32, tile_z: i32) -> bool {
        (self.tile_x0..self.tile_x0 + self.tiles_w).contains(&tile_x)
            && (self.tile_z0..self.tile_z0 + self.tiles_d).contains(&tile_z)
    }

    fn ensure_tile(&mut self, tile_x: i32, tile_z: i32) -> u32 {
        let existing = self.slot_at(tile_x, tile_z);
        if existing != NO_TILE {
            return existing;
        }
        if !self.in_grid(tile_x, tile_z) {
            self.grow_grid(tile_x, tile_z);
        }
        let slot = self.fill.len() as u32;
        self.rows.resize(self.rows.len() + TILE as usize, 0);
        self.counts.resize(self.counts.len() + TILE_CELLS, 0);
        self.fill.push(0);
        self.owners.push(TileOwners::Empty);
        self.index_tile(tile_x, tile_z, slot);
        slot
    }

    fn index_tile(&mut self, tile_x: i32, tile_z: i32, slot: u32) {
        if self.in_grid(tile_x, tile_z) {
            let index = (tile_z - self.tile_z0) * self.tiles_w + (tile_x - self.tile_x0);
            self.slot_of[index as usize] = slot;
        } else {
            self.outlying.insert((tile_x, tile_z), slot);
        }
    }

    fn grow_grid(&mut self, tile_x: i32, tile_z: i32) {
        let empty = self.tiles_w == 0;
        let (x0, z0, x1, z1) = if empty {
            (tile_x, tile_z, tile_x + 1, tile_z + 1)
        } else {
            (
                self.tile_x0,
                self.tile_z0,
                self.tile_x0 + self.tiles_w,
                self.tile_z0 + self.tiles_d,
            )
        };
        let x0 = x0.min(tile_x - GROWTH_MARGIN_TILES);
        let z0 = z0.min(tile_z - GROWTH_MARGIN_TILES);
        let x1 = x1.max(tile_x + GROWTH_MARGIN_TILES + 1);
        let z1 = z1.max(tile_z + GROWTH_MARGIN_TILES + 1);
        if i64::from(x1 - x0) * i64::from(z1 - z0) > MAX_GRID_TILES {
            return;
        }
        let width = x1 - x0;
        let mut slot_of = vec![NO_TILE; (width * (z1 - z0)) as usize];
        for z in 0..self.tiles_d {
            let to = ((z + self.tile_z0 - z0) * width + (self.tile_x0 - x0)) as usize;
            let from = (z * self.tiles_w) as usize;
            let len = self.tiles_w as usize;
            slot_of[to..to + len].copy_from_slice(&self.slot_of[from..from + len]);
        }
        self.slot_of = slot_of;
        self.tile_x0 = x0;
        self.tile_z0 = z0;
        self.tiles_w = width;
        self.tiles_d = z1 - z0;
        for ((x, z), slot) in std::mem::take(&mut self.outlying) {
            self.index_tile(x, z, slot);
        }
    }
}

fn shifted_window(current: u64, next: u64, shift: i32) -> u64 {
    if shift == 0 {
        current
    } else {
        (current >> shift) | (next << (WORD_BITS - shift))
    }
}

fn local_cell(cell_x: i32, cell_z: i32) -> usize {
    ((cell_z & TILE_MASK) * TILE + (cell_x & TILE_MASK)) as usize
}

fn stack_key(slot: u32, local: usize) -> u32 {
    slot * TILE_CELLS as u32 + local as u32
}

fn pop_stacked(
    stacks: &mut FxHashMap<u32, Vec<i32>>,
    key: u32,
    owner: i32,
) -> Result<i32, PlaneError> {
    let stack = stacks
        .get_mut(&key)
        .ok_or(PlaneError::NotInCell { owner })?;
    let at = stack
        .iter()
        .rposition(|&entry| entry == owner)
        .ok_or(PlaneError::NotInCell { owner })?;
    stack.remove(at);
    let Some(&only) = stack.first() else {
        return Ok(NO_OWNER);
    };
    if stack.iter().any(|&entry| entry != only) {
        return Ok(STACKED);
    }
    stack.clear();
    Ok(only)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raster(bits: &[i32]) -> Vec<u64> {
        vec![bits.iter().fold(0u64, |word, &bit| word | 1 << bit)]
    }

    #[test]
    fn counts_occupied_cells_under_a_raster_shifted_across_tile_edges() {
        let mut plane = StudPlane::new();
        for x in [-3, -1, 62, 63, 64, 125] {
            plane.add(x, 7, 1).unwrap();
        }
        let under = raster(&[0, 2, 63]);
        assert_eq!(plane.count_under(&under, 1, 1, -3, 7), 2);
        assert_eq!(plane.count_under(&under, 1, 1, 62, 7), 3);
        assert_eq!(plane.count_under(&under, 1, 1, 63, 7), 1);
        assert_eq!(plane.count_under(&under, 1, 1, 62, 8), 0);
    }

    #[test]
    fn cells_a_world_apart_are_counted_and_owned_without_a_grid_between_them() {
        let mut plane = StudPlane::new();
        let far = 3_000_000;
        let cells = [
            (0, 0),
            (far, far),
            (far + 63, far),
            (far + 64, far),
            (-far, 5),
        ];
        for (owner, (x, z)) in (0..).zip(cells) {
            plane.add(x, z, owner).unwrap();
        }
        assert!(plane.slot_of.len() <= MAX_GRID_TILES as usize);
        for (owner, (x, z)) in (0..).zip(cells) {
            assert_eq!(plane.owner_at(x, z), CellOwner::Sole(owner));
            assert_eq!(plane.count_under(&raster(&[0]), 1, 1, x, z), 1);
        }
        assert_eq!(plane.count_under(&raster(&[1, 2]), 1, 1, far + 62, far), 2);
        for (owner, (x, z)) in (0..).zip(cells) {
            plane.remove(x, z, owner).unwrap();
            assert_eq!(plane.owner_at(x, z), CellOwner::Nobody);
        }
    }

    #[test]
    fn an_outlying_tile_joins_the_grid_that_grows_over_it() {
        let mut plane = StudPlane::new();
        let far = 1020 * TILE;
        plane.add(0, 0, 0).unwrap();
        plane.add(far, far, 1).unwrap();
        assert_eq!(plane.outlying.len(), 1);
        plane.add(far - 2 * TILE, far - 2 * TILE, 2).unwrap();
        assert!(plane.outlying.is_empty());
        assert_eq!(plane.owner_at(far, far), CellOwner::Sole(1));
        assert_eq!(plane.count_under(&raster(&[0]), 1, 1, far, far), 1);
    }

    #[test]
    fn names_the_sole_owner_then_every_stacked_owner_newest_first_until_one_is_left() {
        let mut plane = StudPlane::new();
        plane.add(4, 4, 7).unwrap();
        plane.add(5, 4, 9).unwrap();
        assert_eq!(plane.owner_at(4, 4), CellOwner::Sole(7));
        assert_eq!(plane.owner_at(5, 4), CellOwner::Sole(9));
        plane.add(4, 4, 9).unwrap();
        plane.add(4, 4, 11).unwrap();
        assert_eq!(plane.owner_at(4, 4), CellOwner::Stacked);
        let mut owners = Vec::new();
        plane.stacked_owners(4, 4, &mut owners);
        assert_eq!(owners, [11, 9, 7]);
        plane.remove(4, 4, 9).unwrap();
        plane.remove(4, 4, 11).unwrap();
        assert_eq!(plane.owner_at(4, 4), CellOwner::Sole(7));
        assert_eq!(
            plane.remove(4, 4, 3),
            Err(PlaneError::NotInCell { owner: 3 })
        );
    }

    #[test]
    fn refuses_to_remove_a_connector_that_was_never_added_or_belongs_to_another_owner() {
        let mut plane = StudPlane::new();
        assert_eq!(
            plane.remove(1, 2, 0),
            Err(PlaneError::NothingToRemove {
                cell_x: 1,
                cell_z: 2
            })
        );
        plane.add(1, 2, 0).unwrap();
        assert_eq!(
            plane.remove(1, 2, 5),
            Err(PlaneError::NotInTile { owner: 5 })
        );
    }
}

#[cfg(kani)]
mod proofs;
