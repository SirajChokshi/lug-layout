use brick_layout::tiling::{BoxLdu, ExcludedTile, TileSize, TilingCover, TilingPlate};

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

const HELD_WORDS: usize = 2;
const BOX_WORDS: usize = 4;
const PLATE_WORDS: usize = 3;
const EXCLUDED_WORDS: usize = 3;

struct Counts {
    regions: usize,
    blocked: usize,
    plates: usize,
    excluded: usize,
}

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
    fn tiling_fill(&mut self, counts: Counts, limit: usize) -> i32 {
        let Counts {
            regions,
            blocked,
            plates,
            excluded,
        } = counts;
        let staged = regions
            .checked_mul(BOX_WORDS)
            .zip(blocked.checked_mul(BOX_WORDS))
            .zip(plates.checked_mul(PLATE_WORDS))
            .zip(excluded.checked_mul(EXCLUDED_WORDS))
            .and_then(|(((r, b), p), e)| {
                let total = HELD_WORDS
                    .checked_add(r)?
                    .checked_add(b)?
                    .checked_add(p)?
                    .checked_add(e)?;
                self.words.get(..total).map(|words| (words, r, b, p))
            });
        let Some((words, r, b, p)) = staged else {
            return BAD_STAGING;
        };
        let held = TileSize {
            width: words[0] as usize,
            depth: words[1] as usize,
        };
        let region_boxes = boxes(&words[HELD_WORDS..HELD_WORDS + r]);
        let blocked_boxes = boxes(&words[HELD_WORDS + r..HELD_WORDS + r + b]);
        let sizes: Vec<TilingPlate> = words[HELD_WORDS + r + b..HELD_WORDS + r + b + p]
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
        let bans: Vec<ExcludedTile> = words[HELD_WORDS + r + b + p..]
            .as_chunks::<EXCLUDED_WORDS>()
            .0
            .iter()
            .map(|&[min_x, min_z, plate]| ExcludedTile {
                min_x: min_x as i32,
                min_z: min_z as i32,
                plate: plate as usize,
            })
            .collect();
        let mut cover = TilingCover::default();
        cover.cover(&region_boxes, &blocked_boxes, &sizes, held, &bans, limit);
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
    excluded: u32,
    limit: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.tiling_fill(
            Counts {
                regions: regions as usize,
                blocked: blocked as usize,
                plates: plates as usize,
                excluded: excluded as usize,
            },
            limit as usize,
        )
    })
}
