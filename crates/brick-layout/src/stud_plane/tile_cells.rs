use super::{NO_OWNER, TILE_CELLS};

const MOST_NAMES: usize = 1 << u8::BITS;
const NAMES_WORTH_KEEPING: usize = MOST_NAMES / 2;
const NOBODY: u8 = 0;

pub(super) struct NamedCells {
    names: Box<[u8]>,
    values: Vec<i32>,
}

impl NamedCells {
    fn new() -> Self {
        Self {
            names: vec![NOBODY; TILE_CELLS].into_boxed_slice(),
            values: vec![NO_OWNER],
        }
    }

    fn empty(&mut self) {
        self.names.fill(NOBODY);
        self.values.truncate(1);
    }

    fn name(&mut self, value: i32) -> Option<u8> {
        if let Some(at) = self.values.iter().rposition(|&held| held == value) {
            return u8::try_from(at).ok();
        }
        if self.values.len() == MOST_NAMES {
            self.drop_unused_names();
            if self.values.len() > NAMES_WORTH_KEEPING {
                return None;
            }
        }
        self.values.push(value);
        u8::try_from(self.values.len() - 1).ok()
    }

    fn drop_unused_names(&mut self) {
        let mut used = [false; MOST_NAMES];
        used[usize::from(NOBODY)] = true;
        for &name in &self.names {
            used[usize::from(name)] = true;
        }
        let mut renamed = [NOBODY; MOST_NAMES];
        let mut kept = 0;
        for old in 0..self.values.len() {
            if used[old] {
                self.values[kept] = self.values[old];
                renamed[old] = kept as u8;
                kept += 1;
            }
        }
        self.values.truncate(kept);
        for name in &mut self.names {
            *name = renamed[usize::from(*name)];
        }
    }

    fn widened(&self) -> Box<[i32]> {
        self.names
            .iter()
            .map(|&name| self.values[usize::from(name)])
            .collect()
    }
}

pub(super) enum TileCells {
    Named(NamedCells),
    Wide(Box<[i32]>),
}

impl TileCells {
    pub(super) fn reusing(spare: Option<NamedCells>) -> Self {
        Self::Named(spare.map_or_else(NamedCells::new, |mut cells| {
            cells.empty();
            cells
        }))
    }

    pub(super) fn spare(self) -> Option<NamedCells> {
        match self {
            Self::Named(cells) => Some(cells),
            Self::Wide(_) => None,
        }
    }

    pub(super) fn at(&self, local: usize) -> i32 {
        match self {
            Self::Named(cells) => cells.values[usize::from(cells.names[local])],
            Self::Wide(cells) => cells[local],
        }
    }

    pub(super) fn put(&mut self, local: usize, value: i32) {
        match self {
            Self::Named(cells) => match cells.name(value) {
                Some(name) => cells.names[local] = name,
                None => {
                    let mut wide = cells.widened();
                    wide[local] = value;
                    *self = Self::Wide(wide);
                }
            },
            Self::Wide(cells) => cells[local] = value,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_what_a_plain_table_holds_however_many_owners_come_and_go() {
        let mut state = 11u64;
        let mut random = |below: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % below
        };
        for (most_owners, stays_named) in [(3, true), (200, true), (3_000, false)] {
            let mut cells = TileCells::reusing(None);
            let mut plain = vec![NO_OWNER; TILE_CELLS];
            for step in 0..30_000 {
                let local = random(TILE_CELLS);
                let owner = random(most_owners) as i32 - 2;
                cells.put(local, owner);
                plain[local] = owner;
                if step % 1_000 == 0 {
                    assert!((0..TILE_CELLS).all(|at| cells.at(at) == plain[at]));
                }
            }
            assert!((0..TILE_CELLS).all(|at| cells.at(at) == plain[at]));
            assert_eq!(cells.spare().is_some(), stays_named);
        }
    }

    #[test]
    fn owners_that_have_left_make_room_for_new_ones() {
        let mut cells = TileCells::reusing(None);
        for owner in 0..10_000 {
            cells.put(7, owner);
            assert_eq!(cells.at(7), owner);
            assert_eq!(cells.at(8), NO_OWNER);
        }
        let mut again = TileCells::reusing(cells.spare());
        assert!((0..TILE_CELLS).all(|at| again.at(at) == NO_OWNER));
        again.put(9, 4);
        assert_eq!(again.at(9), 4);
    }
}
