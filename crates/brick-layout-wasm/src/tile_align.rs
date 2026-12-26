use brick_layout::tiling::{align_to_neighbours, TileNeighbour, TileRect, TileStart};

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

const HEAD_WORDS: usize = 9;
const NEIGHBOUR_WORDS: usize = 6;
const NO_NEIGHBOUR: u32 = u32::MAX;

fn neighbour(words: &[u32; NEIGHBOUR_WORDS]) -> TileNeighbour {
    TileNeighbour {
        rect: TileRect {
            min_x: words[0] as i32,
            min_z: words[1] as i32,
            max_x: words[2] as i32,
            max_z: words[3] as i32,
        },
        level: words[4] as i32,
        top: words[5] as i32,
    }
}

impl State {
    fn tile_align(&mut self, neighbours: usize) -> i32 {
        let Some(staged) = neighbours
            .checked_mul(NEIGHBOUR_WORDS)
            .and_then(|count| count.checked_add(HEAD_WORDS))
            .and_then(|total| self.words.get(..total))
        else {
            return BAD_STAGING;
        };
        let head = |at: usize| staged[at] as i32;
        let start = TileStart {
            corner_x: head(0),
            corner_z: head(1),
            pitch_x: head(2),
            pitch_z: head(3),
        };
        if start.pitch_x <= 0 || start.pitch_z <= 0 {
            return BAD_STAGING;
        }
        let sweep = TileRect {
            min_x: head(4),
            min_z: head(5),
            max_x: head(6),
            max_z: head(7),
        };
        let beside: Vec<TileNeighbour> = staged[HEAD_WORDS..]
            .as_chunks::<NEIGHBOUR_WORDS>()
            .0
            .iter()
            .map(neighbour)
            .collect();
        let aligned = align_to_neighbours(start, sweep, head(8), &beside);
        self.out.clear();
        self.out.extend([
            aligned.corner_x as u32,
            aligned.corner_z as u32,
            aligned.neighbour.map_or(NO_NEIGHBOUR, |index| index as u32),
        ]);
        self.out.len() as i32
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_tile_align(neighbours: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.tile_align(neighbours as usize))
}
