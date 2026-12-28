use brick_layout::tiling::{BoxLdu, ExcludedTile, TileSize, TilingCover, TilingPlate, TilingTops};

use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;

const HELD_WORDS: usize = 2;
const BOX_WORDS: usize = 4;
const PLATE_WORDS: usize = 3;
const EXCLUDED_WORDS: usize = 3;
const TOPS_WORDS: usize = 4;

struct Counts {
    regions: usize,
    blocked: usize,
    plates: usize,
    excluded: usize,
    outlines: usize,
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
    fn tiling_fill(&mut self, counts: Counts, limit: usize, float_count: usize) -> i32 {
        let Counts {
            regions,
            blocked,
            plates,
            excluded,
            outlines,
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
        let mut blocked_boxes = boxes(&words[HELD_WORDS + r..HELD_WORDS + r + b]);
        if float_count > 0 {
            let Some(parts) = self
                .floats
                .get(..float_count)
                .and_then(brick_layout::tiling::footing)
            else {
                return BAD_STAGING;
            };
            blocked_boxes.extend(parts);
        }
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
        #[cfg(feature = "track")]
        if outlines > 0 {
            let Some(covered) = float_count
                .checked_add(outlines)
                .and_then(|end| self.floats.get(float_count..end))
                .and_then(|floats| {
                    lug_engine::track::covered_studs::covered_studs(floats, &region_boxes, &sizes)
                })
            else {
                return BAD_STAGING;
            };
            blocked_boxes.extend(covered);
        }
        #[cfg(not(feature = "track"))]
        let _ = outlines;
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
        let end = HELD_WORDS + r + b + p + excluded * EXCLUDED_WORDS;
        let extra = if self.staged_words > end {
            let Some(extra) = self.words.get(end..self.staged_words) else {
                return BAD_STAGING;
            };
            extra
        } else {
            &[]
        };
        let mut cover = TilingCover::default();
        let mut groups = Vec::new();
        let mut exact_regions = Vec::new();
        let mut grid_mode = false;
        if extra.is_empty() {
            cover.cover(&region_boxes, &blocked_boxes, &sizes, held, &bans, limit);
        } else {
            let n = region_boxes.len();
            if extra.len() < TOPS_WORDS + n + n * BOX_WORDS {
                return BAD_STAGING;
            }
            let existing_count = extra[3] as usize;
            let existing_at = TOPS_WORDS + n + n * BOX_WORDS;
            if existing_count
                .checked_mul(BOX_WORDS)
                .and_then(|c| c.checked_add(existing_at))
                != Some(extra.len())
            {
                return BAD_STAGING;
            }
            groups = extra[TOPS_WORDS..TOPS_WORDS + n]
                .iter()
                .map(|&g| g as usize)
                .collect();
            exact_regions = boxes(&extra[TOPS_WORDS + n..existing_at]);
            let existing = boxes(&extra[existing_at..]);
            let grid = (extra[1] != 0 || extra[2] != 0).then_some(TileSize {
                width: extra[1] as usize,
                depth: extra[2] as usize,
            });
            if grid.is_some_and(|g| g.width == 0 || g.depth == 0) || (extra[0] as i32) < 0 {
                return BAD_STAGING;
            }
            grid_mode = grid.is_some();
            cover.cover_tops(
                &exact_regions,
                &blocked_boxes,
                &sizes,
                held,
                &bans,
                limit,
                &TilingTops {
                    groups: &groups,
                    overhang: extra[0] as i32,
                    grid,
                    existing: &existing,
                },
            );
        }
        let stud = brick_math::units::STUD_LDU;
        self.out.clear();
        self.out
            .push(if grid_mode { cover.wanted } else { cover.bare } as u32);
        for tile in &cover.tiles {
            let [x0, z0] = if groups.is_empty() {
                TilingCover::origin(region_boxes[tile.region])
            } else {
                TilingCover::tops_origin(TilingCover::group_bounds(
                    &exact_regions,
                    &groups,
                    tile.region,
                ))
            };
            self.out.extend([
                tile.plate as u32,
                (x0 + tile.x as i32 * stud) as u32,
                (z0 + tile.z as i32 * stud) as u32,
            ]);
        }
        if !groups.is_empty() {
            self.out.push(cover.existing as u32);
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
    float_count: u32,
    outline_count: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.tiling_fill(
            Counts {
                regions: regions as usize,
                blocked: blocked as usize,
                plates: plates as usize,
                excluded: excluded as usize,
                outlines: outline_count as usize,
            },
            limit as usize,
            float_count as usize,
        )
    })
}
