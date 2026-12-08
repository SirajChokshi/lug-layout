use brick_layout::stud_lattice::{
    MateClasses, StudConnectors, StudFacts, StudLatticeError, StudLatticeFinder, StudMate,
};
use brick_layout::stud_plane::PlaneError;
use brick_layout::{Axis, LatticePose, PartKey, PlacementId, Probes, QuarterTurn};

use crate::mate::{add_shapes, classes_of, partner};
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
pub const BAD_POSE: i32 = -32;
pub const BAD_STAGING: i32 = -33;
pub const CLASS_OUT_OF_RANGE: i32 = -35;

const CONNECTOR_WORDS: usize = 7;
const NO_AXIS: u32 = u32::MAX;
const ROW_WORDS: usize = 5;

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

struct Slot {
    finder: StudLatticeFinder,
    classes: MateClasses,
}

#[derive(Default)]
pub struct Lattices {
    finders: Vec<Option<Slot>>,
    rows: Vec<StudMate>,
    levels: Vec<(QuarterTurn, i32)>,
    probes: Probes,
}

impl Lattices {
    fn slot(&self, handle: u32) -> Option<&Slot> {
        self.finders.get(handle as usize).and_then(Option::as_ref)
    }

    fn slot_mut(&mut self, handle: u32) -> Option<&mut Slot> {
        self.finders
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }

    fn finder(&self, handle: u32) -> Option<&StudLatticeFinder> {
        self.slot(handle).map(|slot| &slot.finder)
    }

    fn finder_mut(&mut self, handle: u32) -> Option<&mut StudLatticeFinder> {
        self.slot_mut(handle).map(|slot| &mut slot.finder)
    }
}

fn report(out: &mut Vec<u32>, error: StudLatticeError) -> i32 {
    let (code, a, b) = match error {
        StudLatticeError::UnknownPart(part) => (UNKNOWN_PART, part.0 as u32, (part.0 >> 32) as u32),
        StudLatticeError::UnknownPlacement(placement) => (UNKNOWN_PLACEMENT, placement.0, 0),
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

fn connectors_of(words: &[u32]) -> Option<StudConnectors> {
    let staged = words.as_chunks::<CONNECTOR_WORDS>().0;
    let mut connectors = StudConnectors::with_capacity(staged.len());
    for &[x, y, z, axis, provenance, _, _] in staged {
        let axis = match axis {
            NO_AXIS => None,
            code => Some(u8::try_from(code).ok().and_then(Axis::from_code)?),
        };
        connectors.push(
            [x as i32, y as i32, z as i32],
            axis,
            u8::try_from(provenance).ok()?,
        );
    }
    Some(connectors)
}

fn faces_of(words: &[u32]) -> impl Iterator<Item = (u32, u32)> + '_ {
    words
        .as_chunks::<CONNECTOR_WORDS>()
        .0
        .iter()
        .map(|&[.., shape, gender]| (shape, gender))
}

impl State {
    pub fn lattice_new(&mut self, provenances: u32) -> i32 {
        let Ok(provenances) = u8::try_from(provenances) else {
            return BAD_STAGING;
        };
        let finders = &mut self.lattices.finders;
        let finder = Some(Slot {
            finder: StudLatticeFinder::new(provenances),
            classes: MateClasses::default(),
        });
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

    pub fn lattice_shapes(&mut self, handle: u32, first: u32, count: usize) -> i32 {
        let Some(words) = self.words.get(..count) else {
            return BAD_STAGING;
        };
        match self.lattices.slot_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(slot) => add_shapes(&mut slot.classes, first, words, &mut self.out),
        }
    }

    pub fn lattice_reach(&self, handle: u32) -> i32 {
        self.lattices
            .slot(handle)
            .map_or(UNKNOWN_FINDER, |slot| slot.classes.reach())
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
        let Some(connectors) = connectors_of(words) else {
            return BAD_STAGING;
        };
        let Some(slot) = self.lattices.slot_mut(handle) else {
            return UNKNOWN_FINDER;
        };
        let classes = match classes_of(&mut slot.classes, faces_of(words), &mut self.out) {
            Ok(classes) => classes,
            Err(code) => return code,
        };
        if let Some(table) = slot.classes.refresh() {
            slot.finder.set_classes(table);
        }
        let facts = StudFacts {
            connectors: &connectors,
            classes: &classes,
            transient,
        };
        match slot.finder.load(part, &facts) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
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

    pub fn lattice_remove(&mut self, handle: u32, placement: u32) -> i32 {
        match self.lattices.finder_mut(handle) {
            None => UNKNOWN_FINDER,
            Some(finder) => match finder.remove(PlacementId(placement)) {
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
        let Some(slot) = self.lattices.slot(handle) else {
            self.lattices.rows = rows;
            return UNKNOWN_FINDER;
        };
        let found = slot.finder.mates(at.part, at.pose, &mut rows, &mut probes);
        let answer = match found {
            Ok(()) => {
                self.out.clear();
                self.out.reserve(rows.len() * ROW_WORDS);
                for row in &rows {
                    let [shape, gender] = partner(&slot.classes, row.partner_class);
                    self.out.extend_from_slice(&[
                        row.connector,
                        shape,
                        gender,
                        u32::from(row.provenance),
                        row.partner.0,
                    ]);
                }
                rows.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        };
        self.lattices.probes = probes;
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
