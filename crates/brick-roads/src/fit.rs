const MEMO_SLOTS: usize = 1 << 12;
const FIRST_MEMO_SLOTS: usize = 1 << 6;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RoadFit {
    pub met_cells: u32,
    pub equal_cells: u32,
    pub joined_cells: u32,
    pub joined_road_cells: u32,
    pub mismatched_cells: u32,
    pub overlapping_cells: u32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Known {
    Complete,
    Clashed,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct FitKey {
    pub stamp: u32,
    pub offset_x: i32,
    pub offset_z: i32,
    pub phase: u16,
    pub y_ldu: i32,
}

#[derive(Clone, Copy)]
struct Entry {
    generation: u32,
    key: FitKey,
    known: Known,
    fit: RoadFit,
}

pub(crate) struct FitMemo {
    generation: u32,
    entries: Vec<Option<Entry>>,
    remembered: usize,
}

fn slot_of(key: &FitKey, slots: usize) -> usize {
    let mut hash = (key.stamp.wrapping_add(1)).wrapping_mul(0x9e37_79b1);
    hash ^= (key.offset_x as u32).wrapping_mul(0x85eb_ca77);
    hash ^= (key.offset_z as u32).wrapping_mul(0xc2b2_ae3d);
    hash ^= u32::from(key.phase).wrapping_mul(0x1656_67b1);
    hash ^= (key.y_ldu as u32).wrapping_mul(0x27d4_eb2f);
    hash ^= hash >> 15;
    hash as usize & (slots - 1)
}

impl FitMemo {
    pub fn new() -> FitMemo {
        FitMemo {
            generation: 1,
            entries: vec![None; FIRST_MEMO_SLOTS],
            remembered: 0,
        }
    }

    pub fn forget(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if self.generation == 0 {
            self.generation = 1;
            self.entries.fill(None);
        }
        self.remembered = 0;
    }

    pub fn recall(&self, key: &FitKey) -> Option<(Known, RoadFit)> {
        let entry = self.entries[slot_of(key, self.entries.len())]?;
        (entry.generation == self.generation && entry.key == *key)
            .then_some((entry.known, entry.fit))
    }

    pub fn remember(&mut self, key: FitKey, known: Known, fit: RoadFit) {
        self.remembered += 1;
        if self.remembered > self.entries.len() && self.entries.len() < MEMO_SLOTS {
            let grown = (self.entries.len() * 2).min(MEMO_SLOTS);
            let old = std::mem::replace(&mut self.entries, vec![None; grown]);
            for entry in old.into_iter().flatten() {
                if entry.generation == self.generation {
                    let slot = slot_of(&entry.key, grown);
                    self.entries[slot] = Some(entry);
                }
            }
        }
        let slot = slot_of(&key, self.entries.len());
        self.entries[slot] = Some(Entry {
            generation: self.generation,
            key,
            known,
            fit,
        });
    }
}
