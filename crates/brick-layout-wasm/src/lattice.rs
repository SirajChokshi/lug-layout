use brick_layout::stud_lattice::{MateClassTable, StudLatticeError};
use brick_layout::stud_plane::PlaneError;
use brick_layout::{LatticePose, PartKey, QuarterTurn};

use crate::state::POSE_OUT_OF_REACH;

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

pub(crate) fn report(out: &mut Vec<u32>, error: StudLatticeError) -> i32 {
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
