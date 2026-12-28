use brick_layout::{Block, FlatTop, PartKey, PlacementId, Rest, RestError, RestFaces};

use crate::lattice::{At, BAD_POSE, BAD_STAGING};
use crate::state::{State, POSE_OUT_OF_REACH};

pub const UNKNOWN_RESTS: i32 = -70;
pub const REST_UNKNOWN_PART: i32 = -71;
pub const REST_UNKNOWN_PLACEMENT: i32 = -72;
pub const REST_PLACED_TWICE: i32 = -73;
pub const REST_PART_PLACED: i32 = -74;
pub const REST_BAD_BLOCK: i32 = -75;

const TOP_WORDS: usize = 3;
const BLOCK_WORDS: usize = 8;
const NO_REST_PLACEMENT: i32 = -76;

#[derive(Default)]
pub struct Rests {
    indexes: Vec<Option<RestFaces>>,
    owners: Vec<PlacementId>,
    levels: Vec<i32>,
}

impl Rests {
    pub(crate) fn index_mut(&mut self, handle: u32) -> Option<&mut RestFaces> {
        self.indexes
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }
}

pub(crate) fn code(error: RestError) -> i32 {
    match error {
        RestError::UnknownPart(_) => REST_UNKNOWN_PART,
        RestError::UnknownPlacement(_) => REST_UNKNOWN_PLACEMENT,
        RestError::PlacedTwice(_) => REST_PLACED_TWICE,
        RestError::PartPlaced(_) => REST_PART_PLACED,
        RestError::BadBlock(_) => REST_BAD_BLOCK,
        RestError::PoseOutOfReach(_) => POSE_OUT_OF_REACH,
    }
}

fn verdict(rest: Rest) -> u32 {
    match rest {
        Rest::Untouched => 0,
        Rest::Tips => 1,
        Rest::Rests => 2,
    }
}

fn except(placement: i32) -> Option<PlacementId> {
    if placement == NO_REST_PLACEMENT {
        return None;
    }
    u32::try_from(placement).ok().map(PlacementId)
}

fn staged(words: &[u32], tops: usize, blocks: usize) -> Option<(Vec<FlatTop>, Vec<Block>)> {
    let top_words = tops.checked_mul(TOP_WORDS)?;
    let block_words = blocks.checked_mul(BLOCK_WORDS)?;
    let words = words.get(..top_words.checked_add(block_words)?)?;
    let (top_staging, block_staging) = words.split_at(top_words);
    let flat_tops = top_staging
        .as_chunks::<TOP_WORDS>()
        .0
        .iter()
        .map(|&[cell_x, cell_z, top]| FlatTop {
            cell_x: cell_x as i32,
            cell_z: cell_z as i32,
            top: top as i32,
        })
        .collect();
    let block_list = block_staging
        .as_chunks::<BLOCK_WORDS>()
        .0
        .iter()
        .map(|&[cell_x, cell_z, x0, z0, x1, z1, bottom, top]| Block {
            cell_x: cell_x as i32,
            cell_z: cell_z as i32,
            across: [x0 as i32, z0 as i32, x1 as i32, z1 as i32],
            bottom: bottom as i32,
            top: top as i32,
        })
        .collect();
    Some((flat_tops, block_list))
}

impl State {
    pub fn rest_new(&mut self) -> i32 {
        let indexes = &mut self.rests.indexes;
        let index = Some(RestFaces::default());
        match indexes.iter().position(Option::is_none) {
            Some(free) => {
                indexes[free] = index;
                free as i32
            }
            None => {
                indexes.push(index);
                (indexes.len() - 1) as i32
            }
        }
    }

    pub fn rest_drop(&mut self, handle: u32) {
        if let Some(slot) = self.rests.indexes.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn rest_load(&mut self, handle: u32, part: PartKey, tops: usize, blocks: usize) -> i32 {
        let Some((flat_tops, block_list)) = staged(&self.words, tops, blocks) else {
            return BAD_STAGING;
        };
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.load(part, &flat_tops, &block_list) {
                Ok(()) => 0,
                Err(error) => code(error),
            },
        }
    }

    pub fn rest_unload(&mut self, handle: u32, part: PartKey) -> i32 {
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.unload(part) {
                Ok(unloaded) => i32::from(unloaded),
                Err(error) => code(error),
            },
        }
    }

    pub fn rest_insert(&mut self, handle: u32, placement: u32, at: Option<At>) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.insert(PlacementId(placement), at.part(), at.pose()) {
                Ok(()) => 0,
                Err(error) => code(error),
            },
        }
    }

    pub fn rest_remove(&mut self, handle: u32, placement: u32) -> i32 {
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.remove(PlacementId(placement)) {
                Ok(()) => 0,
                Err(error) => code(error),
            },
        }
    }

    pub fn rest_withhold(&mut self, handle: u32, placements: usize) -> i32 {
        let Some(staged) = self.words.get(..placements) else {
            return BAD_STAGING;
        };
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => {
                index.withhold(staged.iter().map(|&word| PlacementId(word)));
                0
            }
        }
    }

    pub fn rest_clear(&mut self, handle: u32) -> i32 {
        match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => {
                index.clear();
                0
            }
        }
    }

    pub fn rest_query(&mut self, handle: u32, at: Option<At>, moving: i32) -> i32 {
        let Some(at) = at else {
            return BAD_POSE;
        };
        let mut owners = std::mem::take(&mut self.rests.owners);
        let answer = match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.rests(at.part(), at.pose(), except(moving), &mut owners) {
                Ok(rest) => {
                    self.out.clear();
                    self.out.push(verdict(rest));
                    self.out.extend(owners.iter().map(|owner| owner.0));
                    owners.len() as i32
                }
                Err(error) => code(error),
            },
        };
        self.rests.owners = owners;
        answer
    }

    pub fn rest_levels(
        &mut self,
        handle: u32,
        window: Option<At>,
        cells: i32,
        plates: i32,
        moving: i32,
    ) -> i32 {
        let Some(window) = window else {
            return BAD_POSE;
        };
        let mut levels = std::mem::take(&mut self.rests.levels);
        let answer = match self.rests.index_mut(handle) {
            None => UNKNOWN_RESTS,
            Some(index) => match index.levels(
                window.part(),
                window.pose(),
                cells,
                plates,
                except(moving),
                &mut levels,
            ) {
                Ok(()) => {
                    self.out.clear();
                    self.out.extend(levels.iter().map(|&level| level as u32));
                    levels.len() as i32
                }
                Err(error) => code(error),
            },
        };
        self.rests.levels = levels;
        answer
    }
}
