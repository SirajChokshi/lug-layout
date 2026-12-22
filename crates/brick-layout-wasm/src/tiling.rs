use brick_layout::tiling::{BoxLdu, TileSize, TilingCover, TilingPlate};

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

const HELD_WORDS: usize = 2;
const BOX_WORDS: usize = 4;
const PLATE_WORDS: usize = 3;

fn boxes(words: &[u32]) -> Vec<BoxLdu> {
    words
        .as_chunks::<BOX_WORDS>()
        .0
        .iter()
        .map(|&[min_x, min_z, max_x, max_z]| BoxLdu {
            min_x: min_x as i32,
            min_z: min_z as i32,
            max_x: max_x as i32,
            max_z: max_z as i32,
        })
        .collect()
}

impl State {
    fn tiling_fill(&mut self, regions: usize, blocked: usize, plates: usize, limit: usize) -> i32 {
        let staged = regions
            .checked_mul(BOX_WORDS)
            .zip(blocked.checked_mul(BOX_WORDS))
            .zip(plates.checked_mul(PLATE_WORDS))
            .and_then(|((r, b), p)| {
                let total = HELD_WORDS.checked_add(r)?.checked_add(b)?.checked_add(p)?;
                self.words.get(..total).map(|words| (words, r, b))
            });
        let Some((words, r, b)) = staged else {
            return BAD_STAGING;
        };
        let held = TileSize {
            width: words[0] as usize,
            depth: words[1] as usize,
        };
        let region_boxes = boxes(&words[HELD_WORDS..HELD_WORDS + r]);
        let blocked_boxes = boxes(&words[HELD_WORDS + r..HELD_WORDS + r + b]);
        let sizes: Vec<TilingPlate> = words[HELD_WORDS + r + b..]
            .as_chunks::<PLATE_WORDS>()
            .0
            .iter()
            .map(|&[width, depth, preference]| TilingPlate {
                size: TileSize {
                    width: width as usize,
                    depth: depth as usize,
                },
                preference,
            })
            .collect();
        let mut cover = TilingCover::default();
        cover.cover(&region_boxes, &blocked_boxes, &sizes, held, limit);
        let stud = brick_math::units::STUD_LDU;
        self.out.clear();
        self.out.push(cover.bare as u32);
        for tile in &cover.tiles {
            let [x0, z0] = TilingCover::origin(region_boxes[tile.region]);
            self.out.extend([
                tile.plate as u32,
                (x0 + tile.x as i32 * stud) as u32,
                (z0 + tile.z as i32 * stud) as u32,
            ]);
        }
        self.out.len() as i32
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_tiling_fill(
    regions: u32,
    blocked: u32,
    plates: u32,
    limit: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.tiling_fill(
            regions as usize,
            blocked as usize,
            plates as usize,
            limit as usize,
        )
    })
}
