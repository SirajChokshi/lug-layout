use brick_layout::stud_lattice::{
    MateClassTable, StudConnectors, StudFacts, StudLatticeError, StudLatticeFinder, StudMate,
};
use brick_layout::stud_plane::PlaneError;
use brick_layout::{Axis, LatticePose, PartKey, PlacementId, Probes, QuarterTurn};

use crate::state::{part_key, State, POSE_OUT_OF_REACH};

pub const UNKNOWN_FINDER: i32 = -20;
pub const UNKNOWN_PART: i32 = -21;
pub const UNKNOWN_PLACEMENT: i32 = -22;
pub const PLACED_TWICE: i32 = -23;
pub const PROVENANCE_OUT_OF_RANGE: i32 = -24;
pub const CLASSES_DISAGREE: i32 = -25;
pub const NO_LEVEL: i32 = -26;
pub const TOO_MANY_STACKED: i32 = -27;
pub const NOTHING_TO_REMOVE: i32 = -28;
pub const NOT_IN_TILE: i32 = -29;
pub const NOT_IN_CELL: i32 = -30;
pub const BAD_TABLE: i32 = -31;
pub const BAD_POSE: i32 = -32;
pub const BAD_STAGING: i32 = -33;
pub const PLACED_ELSEWHERE: i32 = -34;
pub const CLASS_OUT_OF_RANGE: i32 = -35;

const CONNECTOR_WORDS: usize = 6;
const NO_AXIS: u32 = u32::MAX;
const ROW_WORDS: usize = 4;

#[derive(Clone, Copy)]
pub struct At {
    part: PartKey,
    pose: LatticePose,
}

impl At {
    pub fn of(part: PartKey, x: i32, z: i32, y_plates: i32, turn: u32) -> Option<At> {
        let turn = QuarterTurn::from_index(u8::try_from(turn).ok()?)?;
        Some(At {
            part,
            pose: LatticePose::new(x, z, y_plates, turn),
        })
    }

    pub fn part(self) -> PartKey {
        self.part
    }

    pub fn pose(self) -> LatticePose {
        self.pose
    }
}

#[derive(Default)]
pub struct Lattices {
    finders: Vec<Option<StudLatticeFinder>>,
    rows: Vec<StudMate>,
    levels: Vec<(QuarterTurn, i32)>,
    probes: Probes,
}

impl Lattices {
    fn finder(&self, handle: u32) -> Option<&StudLatticeFinder> {
        self.finders.get(handle as usize).and_then(Option::as_ref)
    }

    fn finder_mut(&mut self, handle: u32) -> Option<&mut StudLatticeFinder> {
        self.finders
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }
}

fn report(out: &mut Vec<u32>, error: StudLatticeError) -> i32 {
    let (code, a, b) = match error {
        StudLatticeError::UnknownPart(part) => (UNKNOWN_PART, part.0 as u32, (part.0 >> 32) as u32),
        StudLatticeError::UnknownPlacement(placement) => (UNKNOWN_PLACEMENT, placement.0, 0),
        StudLatticeError::PlacedElsewhere(placement) => (PLACED_ELSEWHERE, placement.0, 0),
        StudLatticeError::PlacedTwice(placement) => (PLACED_TWICE, placement.0, 0),
        StudLatticeError::ProvenanceOutOfRange(provenance) => {
            (PROVENANCE_OUT_OF_RANGE, u32::from(provenance), 0)
        }
        StudLatticeError::ClassesDisagree {
            connectors,
            classes,
        } => (CLASSES_DISAGREE, connectors as u32, classes as u32),
        StudLatticeError::ClassOutOfRange { class, classes } => {
            (CLASS_OUT_OF_RANGE, class, classes)
        }
        StudLatticeError::PoseOutOfReach(pose) => (POSE_OUT_OF_REACH, pose.x as u32, pose.z as u32),
        StudLatticeError::NoLevel { cell_x, cell_z } => (NO_LEVEL, cell_x as u32, cell_z as u32),
        StudLatticeError::Plane(PlaneError::TooManyStacked { cell_x, cell_z }) => {
            (TOO_MANY_STACKED, cell_x as u32, cell_z as u32)
        }
        StudLatticeError::Plane(PlaneError::NothingToRemove { cell_x, cell_z }) => {
            (NOTHING_TO_REMOVE, cell_x as u32, cell_z as u32)
        }
        StudLatticeError::Plane(PlaneError::NotInTile { owner }) => (NOT_IN_TILE, owner as u32, 0),
        StudLatticeError::Plane(PlaneError::NotInCell { owner }) => (NOT_IN_CELL, owner as u32, 0),
    };
    out.clear();
    out.extend_from_slice(&[a, b]);
    code
}

pub(crate) fn class_table(
    words: &[u32],
    classes: usize,
    pairs: usize,
    ranges: usize,
) -> Result<MateClassTable, i32> {
    let Some(words) =
        class_table_words(classes, pairs, ranges).and_then(|needed| words.get(..needed))
    else {
        return Err(BAD_STAGING);
    };
    let (pair_start, rest) = words.split_at(classes + 1);
    let (pair_class, rest) = rest.split_at(pairs);
    let (pair_range_start, rest) = rest.split_at(pairs + 1);
    let (range_low, range_high) = rest.split_at(ranges);
    MateClassTable::new(
        pair_start.to_vec(),
        pair_class.to_vec(),
        pair_range_start.to_vec(),
        range_low.iter().map(|&word| word as i32).collect(),
        range_high.iter().map(|&word| word as i32).collect(),
    )
    .map_err(|_| BAD_TABLE)
}

fn class_table_words(classes: usize, pairs: usize, ranges: usize) -> Option<usize> {
    classes
        .checked_add(2)?
        .checked_add(pairs.checked_mul(2)?)?
        .checked_add(ranges.checked_mul(2)?)
}

fn connectors_of(words: &[u32]) -> Option<(StudConnectors, Vec<u32>)> {
    let staged = words.as_chunks::<CONNECTOR_WORDS>().0;
    let mut connectors = StudConnectors::with_capacity(staged.len());
    let mut classes = Vec::with_capacity(staged.len());
    for &[x, y, z, axis, provenance, class] in staged {
        let axis = match axis {
            NO_AXIS => None,
            code => Some(u8::try_from(code).ok().and_then(Axis::from_code)?),
        };
        connectors.push(
            [x as i32, y as i32, z as i32],
            axis,
            u8::try_from(provenance).ok()?,
        );
        classes.push(class);
    }
    Some((connectors, classes))
}

impl State {
    pub fn lattice_new(&mut self, provenances: u32) -> i32 {
        let Ok(provenances) = u8::try_from(provenances) else {
            return BAD_STAGING;
        };
        let finders = &mut self.lattices.finders;
        let finder = Some(StudLatticeFinder::new(provenances));
        match finders.iter().position(Option::is_none) {
            Some(free) => {
                finders[free] = finder;
                free as i32
            }
            None => {
                finders.push(finder);
                (finders.len() - 1) as i32
            }
        }
    }

    pub fn lattice_drop(&mut self, handle: u32) {
        if let Some(slot) = self.lattices.finders.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn lattice_classes(
        &mut self,
        handle: u32,
        classes: usize,
        pairs: usize,
        ranges: usize,
    ) -> i32 {
        let table = match class_table(&self.words, classes, pairs, ranges) {
            Ok(table) => table,
            Err(code) => return code,
        };
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => {
                finder.set_classes(table);
                0
            }
        }
    }

    pub fn lattice_load(
        &mut self,
        handle: u32,
        part: PartKey,
        count: usize,
        transient: bool,
    ) -> i32 {
        let Some(words) = count
            .checked_mul(CONNECTOR_WORDS)
            .and_then(|end| self.words.get(..end))
        else {
            return BAD_STAGING;
        };
        let Some((connectors, classes)) = connectors_of(words) else {
            return BAD_STAGING;
        };
        let facts = StudFacts {
            connectors: &connectors,
            classes: &classes,
            transient,
        };
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => match finder.load(part, &facts) {
                Ok(()) => 0,
                Err(error) => report(&mut self.out, error),
            },
        }
    }

    pub fn lattice_pin(&mut self, handle: u32, count: usize) -> i32 {
        let Some(words) = count.checked_mul(2).and_then(|end| self.words.get(..end)) else {
            return BAD_STAGING;
        };
        let parts: Vec<PartKey> = words
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[low, high]| part_key(low, high))
            .collect();
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => {
                finder.pin(&parts);
                0
            }
        }
    }

    pub fn lattice_unload(&mut self, handle: u32, part: PartKey) -> i32 {
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => {
                finder.unload(part);
                0
            }
        }
    }

    pub fn lattice_insert(&mut self, handle: u32, placement: u32, at: Option<At>) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => match finder.insert(PlacementId(placement), at.part, at.pose) {
                Ok(()) => 0,
                Err(error) => report(&mut self.out, error),
            },
        }
    }

    pub fn lattice_remove(&mut self, handle: u32, placement: u32, at: Option<At>) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => match finder.remove(PlacementId(placement), at.part, at.pose) {
                Ok(()) => 0,
                Err(error) => report(&mut self.out, error),
            },
        }
    }

    pub fn lattice_clear(&mut self, handle: u32) -> i32 {
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => {
                finder.clear();
                0
            }
        }
    }

    pub fn lattice_count(&mut self, handle: u32, at: Option<At>) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        let mut probes = self.lattices.probes;
        let counted = match self.lattices.finder(handle) {
            None => return UNKNOWN_FINDER,
            Some(finder) => finder.count(at.part, at.pose, &mut probes),
        };
        self.lattices.probes = probes;
        match counted {
            Ok(count) => count as i32,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn lattice_mates(&mut self, handle: u32, at: Option<At>) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        let mut rows = std::mem::take(&mut self.lattices.rows);
        let mut probes = self.lattices.probes;
        rows.clear();
        let found = match self.lattices.finder(handle) {
            None => Ok(None),
            Some(finder) => finder
                .mates(at.part, at.pose, &mut rows, &mut probes)
                .map(Some),
        };
        self.lattices.probes = probes;
        let answer = match found {
            Ok(None) => UNKNOWN_FINDER,
            Ok(Some(())) => {
                self.out.clear();
                self.out.reserve(rows.len() * ROW_WORDS);
                for row in &rows {
                    self.out.extend_from_slice(&[
                        row.connector,
                        row.partner_class,
                        u32::from(row.provenance),
                        row.partner.0,
                    ]);
                }
                rows.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        };
        self.lattices.rows = rows;
        answer
    }

    pub fn lattice_propose(
        &mut self,
        handle: u32,
        window: Option<At>,
        turns: u32,
        plates: i32,
    ) -> i32 {
        let (Some(window), Ok(turns)) = (window, u8::try_from(turns)) else {
            return BAD_POSE;
        };
        let mut levels = std::mem::take(&mut self.lattices.levels);
        let mut probes = self.lattices.probes;
        levels.clear();
        let found = match self.lattices.finder(handle) {
            None => Ok(None),
            Some(finder) => finder
                .propose_levels(
                    window.part,
                    window.pose,
                    turns,
                    plates,
                    &mut levels,
                    &mut probes,
                )
                .map(Some),
        };
        self.lattices.probes = probes;
        let answer = match found {
            Ok(None) => UNKNOWN_FINDER,
            Ok(Some(())) => {
                self.out.clear();
                for &(turn, y) in &levels {
                    self.out
                        .extend_from_slice(&[u32::from(turn.index()), y as u32]);
                }
                levels.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        };
        self.lattices.levels = levels;
        answer
    }
}
