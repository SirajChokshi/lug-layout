use std::ops::RangeInclusive;

use rustc_hash::FxHashMap;

use crate::live_keys::entry_reusing_dead;

const TILE_SHIFT: i32 = 6;
const TILE: i32 = 1 << TILE_SHIFT;
const TILE_MASK: i32 = TILE - 1;
const TILE_ROWS: usize = TILE as usize;
const TILE_CELLS: usize = TILE_ROWS * TILE_ROWS;
const WORD_BITS: i32 = 64;
const MAX_STACKED: usize = u8::MAX as usize;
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
    homes: Vec<[i32; 2]>,
    fill: Vec<u32>,
    empty_tiles: usize,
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
            homes: Vec::new(),
            fill: Vec::new(),
            empty_tiles: 0,
            owners: Vec::new(),
            spare_cells: Vec::new(),
            stacks: FxHashMap::default(),
            reach: None,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.empty_tiles == self.fill.len()
    }

    pub fn add(&mut self, cell_x: i32, cell_z: i32, owner: i32) -> Result<(), PlaneError> {
        let slot = self.ensure_tile(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        let local = local_cell(cell_x, cell_z);
        let stacked = self.stacked_at(slot, local);
        if stacked == MAX_STACKED {
            return Err(PlaneError::TooManyStacked { cell_x, cell_z });
        }
        self.own(slot, local, stacked, owner);
        self.rows[row_of(slot, local)] |= bit_of(local);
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
            self.stacked_at(slot, local)
        };
        if stacked == 0 {
            return Err(PlaneError::NothingToRemove { cell_x, cell_z });
        }
        self.disown(slot, local, stacked, owner)?;
        if stacked == 1 {
            self.rows[row_of(slot, local)] &= !bit_of(local);
        }
        if self.is_empty() {
            self.reach = None;
        }
        Ok(())
    }

    fn stacked_at(&self, slot: u32, local: usize) -> usize {
        if self.rows[row_of(slot, local)] & bit_of(local) == 0 {
            return 0;
        }
        self.stacks
            .get(&stack_key(slot, local))
            .map_or(1, |stack| stack.len().max(1))
    }

    pub fn owner_at(&self, cell_x: i32, cell_z: i32) -> CellOwner {
        let slot = self.slot_at(cell_x >> TILE_SHIFT, cell_z >> TILE_SHIFT);
        if slot == NO_TILE {
            return CellOwner::Nobody;
        }
        let local = local_cell(cell_x, cell_z);
        if self.rows[row_of(slot, local)] & bit_of(local) == 0 {
            return CellOwner::Nobody;
        }
        match &self.owners[slot as usize] {
            TileOwners::Empty => CellOwner::Nobody,
            TileOwners::Sole(owner) => CellOwner::Sole(*owner),
            TileOwners::Mixed(cells) => match cells[local] {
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
            u128::from(self.slot_word(slot, (cell_z & TILE_MASK) as usize))
        };
        let tile_x = cell_x >> TILE_SHIFT;
        let both = word(tile_x + 1) << WORD_BITS | word(tile_x);
        (both >> (cell_x & TILE_MASK)) as u64
    }

    fn word(&self, slot_row: i32, column: i32, row: usize) -> u64 {
        if column < 0 || column >= self.tiles_w {
            return 0;
        }
        self.slot_word(self.slot_of[(slot_row + column) as usize], row)
    }

    fn slot_word(&self, slot: u32, row: usize) -> u64 {
        match slot {
            NO_TILE => 0,
            slot => self.rows[slot as usize * TILE_ROWS + row],
        }
    }

    fn own(&mut self, slot: u32, local: usize, stacked: usize, owner: i32) {
        let s = slot as usize;
        let fill = self.fill[s];
        self.fill[s] = fill + 1;
        if fill == 0 {
            self.empty_tiles -= 1;
            self.owners[s] = TileOwners::Sole(owner);
            return;
        }
        if stacked > 0 {
            let below = match &self.owners[s] {
                TileOwners::Mixed(cells) => cells[local],
                TileOwners::Sole(sole) => *sole,
                TileOwners::Empty => return,
            };
            let stack = entry_reusing_dead(&mut self.stacks, stack_key(slot, local), Vec::new());
            if stack.is_empty() {
                stack.push(below);
            }
            stack.push(owner);
        }
        if let TileOwners::Sole(sole) = self.owners[s] {
            if sole == owner {
                return;
            }
            let first = s * TILE_ROWS;
            let mut cells = self
                .spare_cells
                .pop()
                .unwrap_or_else(|| vec![NO_OWNER; TILE_CELLS].into_boxed_slice());
            for (row, &bits) in cells
                .as_chunks_mut::<TILE_ROWS>()
                .0
                .iter_mut()
                .zip(&self.rows[first..first + TILE_ROWS])
            {
                for (x, cell) in row.iter_mut().enumerate() {
                    *cell = if (bits >> x) & 1 != 0 { sole } else { NO_OWNER };
                }
            }
            self.owners[s] = TileOwners::Mixed(cells);
        }
        let TileOwners::Mixed(cells) = &mut self.owners[s] else {
            return;
        };
        if stacked == 0 {
            cells[local] = owner;
        } else if cells[local] != owner {
            cells[local] = STACKED;
        }
    }

    fn disown(
        &mut self,
        slot: u32,
        local: usize,
        stacked: usize,
        owner: i32,
    ) -> Result<(), PlaneError> {
        let s = slot as usize;
        match &self.owners[s] {
            TileOwners::Empty => return Err(PlaneError::NotInTile { owner }),
            TileOwners::Sole(sole) if *sole != owner => {
                return Err(PlaneError::NotInTile { owner });
            }
            TileOwners::Mixed(cells) if cells[local] != STACKED && cells[local] != owner => {
                return Err(PlaneError::NotInCell { owner });
            }
            _ => {}
        }
        let left = if stacked == 1 {
            NO_OWNER
        } else {
            pop_stacked(&mut self.stacks, stack_key(slot, local), owner)?
        };
        if let TileOwners::Mixed(cells) = &mut self.owners[s] {
            cells[local] = left;
        }
        self.fill[s] -= 1;
        if self.fill[s] == 0 {
            self.vacate(s);
            self.empty_tiles += 1;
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
        if self.in_grid(tile_x, tile_z) {
            self.slot_of[self.grid_index(tile_x, tile_z)]
        } else {
            self.outlying_slot(tile_x, tile_z)
        }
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
        let x = tile_x - self.tile_x0;
        let z = tile_z - self.tile_z0;
        x >= 0 && z >= 0 && x < self.tiles_w && z < self.tiles_d
    }

    fn ensure_tile(&mut self, tile_x: i32, tile_z: i32) -> u32 {
        let existing = self.slot_at(tile_x, tile_z);
        if existing != NO_TILE {
            return existing;
        }
        let slot = self.empty_slot();
        if !self.in_grid(tile_x, tile_z) {
            self.lay_grid_around(tile_x, tile_z);
        }
        self.homes[slot as usize] = [tile_x, tile_z];
        self.index_tile(tile_x, tile_z, slot);
        slot
    }

    fn index_tile(&mut self, tile_x: i32, tile_z: i32, slot: u32) {
        if self.in_grid(tile_x, tile_z) {
            let index = self.grid_index(tile_x, tile_z);
            self.slot_of[index] = slot;
        } else {
            self.outlying.insert((tile_x, tile_z), slot);
        }
    }

    fn empty_slot(&mut self) -> u32 {
        if self.empty_tiles > 0 {
            if let Some(slot) = self.fill.iter().position(|&fill| fill == 0) {
                let [tile_x, tile_z] = self.homes[slot];
                if self.slot_at(tile_x, tile_z) == slot as u32 {
                    self.forget_tile(tile_x, tile_z);
                }
                return slot as u32;
            }
        }
        self.rows.resize(self.rows.len() + TILE_ROWS, 0);
        self.homes.push([0, 0]);
        self.fill.push(0);
        self.owners.push(TileOwners::Empty);
        self.empty_tiles += 1;
        self.fill.len() as u32 - 1
    }

    fn forget_tile(&mut self, tile_x: i32, tile_z: i32) {
        if self.in_grid(tile_x, tile_z) {
            let index = self.grid_index(tile_x, tile_z);
            self.slot_of[index] = NO_TILE;
        } else {
            self.outlying.remove(&(tile_x, tile_z));
        }
    }

    fn grid_index(&self, tile_x: i32, tile_z: i32) -> usize {
        ((tile_z - self.tile_z0) * self.tiles_w + (tile_x - self.tile_x0)) as usize
    }

    fn filled_tiles(&self) -> impl Iterator<Item = (u32, [i32; 2])> + '_ {
        self.fill
            .iter()
            .zip(&self.homes)
            .zip(0..)
            .filter_map(|((&fill, &home), slot)| (fill > 0).then_some((slot, home)))
    }

    fn lay_grid_around(&mut self, tile_x: i32, tile_z: i32) {
        let around = [
            tile_x - GROWTH_MARGIN_TILES,
            tile_z - GROWTH_MARGIN_TILES,
            tile_x + GROWTH_MARGIN_TILES,
            tile_z + GROWTH_MARGIN_TILES,
        ];
        let [x0, z0, x1, z1] = self
            .filled_tiles()
            .filter(|&(_, [x, z])| self.in_grid(x, z))
            .fold(around, |[x0, z0, x1, z1], (_, [x, z])| {
                [x0.min(x), z0.min(z), x1.max(x), z1.max(z)]
            });
        let (width, depth) = (x1 - x0 + 1, z1 - z0 + 1);
        if i64::from(width) * i64::from(depth) > MAX_GRID_TILES {
            return;
        }
        self.tile_x0 = x0;
        self.tile_z0 = z0;
        self.tiles_w = width;
        self.tiles_d = depth;
        self.slot_of = vec![NO_TILE; (width * depth) as usize];
        self.outlying.clear();
        let filled: Vec<(u32, [i32; 2])> = self.filled_tiles().collect();
        for (slot, [x, z]) in filled {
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

fn row_of(slot: u32, local: usize) -> usize {
    slot as usize * TILE_ROWS + local / TILE_ROWS
}

fn bit_of(local: usize) -> u64 {
    1 << (local % TILE_ROWS)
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
    if stack.len() == 1 {
        stack.clear();
    }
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
        let far = 1022 * TILE;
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

    #[test]
    fn answers_as_a_plain_list_of_connectors_does_however_they_come_and_go() {
        const SPAN: u32 = 200;
        const OWNERS: u32 = 4;
        const ISLANDS: [i32; 3] = [0, 1019 * TILE, 40_000 * TILE];
        let mut state = 7u64;
        let mut random = |below: u32| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 33) % u64::from(below)) as i32
        };
        let mut plane = StudPlane::new();
        let mut listed: Vec<(i32, i32, i32)> = Vec::new();
        let mut named = Vec::new();
        for step in 0..20_000 {
            let filling = step % 2_000 < 1_100;
            if listed.is_empty() || (filling && random(8) > 0) {
                let near = random(SPAN);
                let island = ISLANDS[random(3) as usize];
                let (x, z) = (island + near - 100, island + near / 2 + random(3) - 60);
                let owner = random(OWNERS);
                plane.add(x, z, owner).unwrap();
                listed.push((x, z, owner));
            } else {
                let (x, z, owner) = listed[random(listed.len() as u32) as usize];
                let newest = listed.iter().rposition(|&at| at == (x, z, owner));
                listed.remove(newest.unwrap());
                plane.remove(x, z, owner).unwrap();
            }
            let near = random(SPAN);
            let island = ISLANDS[random(3) as usize];
            let (x, z) = (island + near - 100, island + near / 2 + random(3) - 60);
            let mut expected = Vec::new();
            for &(_, _, owner) in listed.iter().rev().filter(|at| (at.0, at.1) == (x, z)) {
                if !expected.contains(&owner) {
                    expected.push(owner);
                }
            }
            match plane.owner_at(x, z) {
                CellOwner::Nobody => named.clear(),
                CellOwner::Sole(owner) => named = vec![owner],
                CellOwner::Stacked => plane.stacked_owners(x, z, &mut named),
            }
            assert_eq!(named, expected, "step {step}");
            let mut under: Vec<_> = listed
                .iter()
                .map(|&(cell_x, cell_z, _)| (cell_x, cell_z))
                .filter(|&(cell_x, cell_z)| {
                    (x..x + WORD_BITS).contains(&cell_x) && (z..z + 2).contains(&cell_z)
                })
                .collect();
            under.sort_unstable();
            under.dedup();
            assert_eq!(
                plane.count_under(&[u64::MAX; 2], 2, 1, x, z),
                under.len() as u32
            );
        }
    }
}

#[cfg(kani)]
mod proofs;
