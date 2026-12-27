use super::*;

type ScoredFill = (Vec<CoverTile>, (i64, usize, std::cmp::Reverse<usize>));

const HALF_LDU: i32 = 2;
const UNIT: i32 = CELL_LDU * HALF_LDU;

pub struct TilingTops<'a> {
    pub groups: &'a [usize],
    pub overhang: i32,
    pub grid: Option<TileSize>,
    pub existing: &'a [BoxLdu],
}

fn first_cell(ldu: i32) -> i64 {
    i64::from(ldu).div_euclid(i64::from(UNIT)) + i64::from(ldu.rem_euclid(UNIT) != 0)
}

fn floor_cell(ldu: i32) -> i64 {
    i64::from(ldu).div_euclid(i64::from(UNIT))
}

fn box_overlaps(a: BoxLdu, b: BoxLdu) -> bool {
    a.min_x < b.max_x && b.min_x < a.max_x && a.min_z < b.max_z && b.min_z < a.max_z
}

fn contains(a: BoxLdu, b: BoxLdu) -> bool {
    a.min_x <= b.min_x && a.min_z <= b.min_z && a.max_x >= b.max_x && a.max_z >= b.max_z
}

fn covered(tile: BoxLdu, rects: &[BoxLdu]) -> bool {
    if rects.iter().any(|&r| contains(r, tile)) {
        return true;
    }
    let near: Vec<BoxLdu> = rects
        .iter()
        .copied()
        .filter(|&r| box_overlaps(r, tile))
        .collect();
    if near.len() < 2 {
        return false;
    }
    let mut xs = vec![tile.min_x, tile.max_x];
    let mut zs = vec![tile.min_z, tile.max_z];
    for r in &near {
        xs.extend([r.min_x.max(tile.min_x), r.max_x.min(tile.max_x)]);
        zs.extend([r.min_z.max(tile.min_z), r.max_z.min(tile.max_z)]);
    }
    xs.sort_unstable();
    xs.dedup();
    zs.sort_unstable();
    zs.dedup();
    xs.windows(2).all(|x| {
        zs.windows(2).all(|z| {
            let part = BoxLdu {
                min_x: x[0],
                min_z: z[0],
                max_x: x[1],
                max_z: z[1],
            };
            near.iter().any(|&r| contains(r, part))
        })
    })
}

fn grown(r: BoxLdu, by: i32) -> BoxLdu {
    BoxLdu {
        min_x: r.min_x.saturating_sub(by),
        min_z: r.min_z.saturating_sub(by),
        max_x: r.max_x.saturating_add(by),
        max_z: r.max_z.saturating_add(by),
    }
}

fn cell_box(x0: i64, z0: i64, x: usize, z: usize, size: TileSize) -> BoxLdu {
    let min_x = (x0 + x as i64) * i64::from(UNIT);
    let min_z = (z0 + z as i64) * i64::from(UNIT);
    BoxLdu {
        min_x: min_x as i32,
        min_z: min_z as i32,
        max_x: (min_x + size.width as i64 * i64::from(UNIT)) as i32,
        max_z: (min_z + size.depth as i64 * i64::from(UNIT)) as i32,
    }
}

fn outside(a: BoxLdu, b: BoxLdu) -> Vec<BoxLdu> {
    if !box_overlaps(a, b) {
        return vec![a];
    }
    let min_z = a.min_z.max(b.min_z);
    let max_z = a.max_z.min(b.max_z);
    [
        BoxLdu { max_z: min_z, ..a },
        BoxLdu { min_z: max_z, ..a },
        BoxLdu {
            min_z,
            max_z,
            max_x: b.min_x,
            ..a
        },
        BoxLdu {
            min_z,
            max_z,
            min_x: b.max_x,
            ..a
        },
    ]
    .into_iter()
    .filter(|r| r.min_x < r.max_x && r.min_z < r.max_z)
    .collect()
}

fn mask(cells: &mut [bool], x0: i64, z0: i64, width: usize, block: BoxLdu, value: bool) {
    if width == 0 || block.max_x <= block.min_x || block.max_z <= block.min_z {
        return;
    }
    let depth = cells.len() / width;
    let (c0, c1, r0, r1) = if value {
        (
            first_cell(block.min_x) - x0,
            floor_cell(block.max_x) - x0,
            first_cell(block.min_z) - z0,
            floor_cell(block.max_z) - z0,
        )
    } else {
        (
            floor_cell(block.min_x) - x0,
            first_cell(block.max_x) - x0,
            floor_cell(block.min_z) - z0,
            first_cell(block.max_z) - z0,
        )
    };
    let c0 = c0.clamp(0, width as i64) as usize;
    let c1 = c1.clamp(0, width as i64) as usize;
    let r0 = r0.clamp(0, depth as i64) as usize;
    let r1 = r1.clamp(0, depth as i64) as usize;
    if c0 >= c1 {
        return;
    }
    for row in r0..r1 {
        cells[row * width + c0..row * width + c1].fill(value);
    }
}

fn union_cells(rects: &[BoxLdu], x0: i64, z0: i64, width: usize, depth: usize) -> Vec<bool> {
    let mut cells = vec![false; width * depth];
    for &r in rects {
        mask(&mut cells, x0, z0, width, r, true);
    }
    if rects.len() > 1 {
        let unit = TileSize { width: 1, depth: 1 };
        for z in 0..depth {
            for x in 0..width {
                let at = z * width + x;
                if !cells[at] {
                    let cell = cell_box(x0, z0, x, z, unit);
                    if covered(cell, rects) {
                        cells[at] = true;
                    }
                }
            }
        }
    }
    cells
}

impl TilingCover {
    pub fn tops_origin(region: BoxLdu) -> [i32; 2] {
        [
            (first_cell(region.min_x) * i64::from(CELL_LDU)) as i32,
            (first_cell(region.min_z) * i64::from(CELL_LDU)) as i32,
        ]
    }

    pub fn group_bounds(regions: &[BoxLdu], groups: &[usize], index: usize) -> BoxLdu {
        let mut bounds = regions[index];
        for (i, &r) in regions.iter().enumerate() {
            if groups[i] == groups[index] {
                bounds.min_x = bounds.min_x.min(r.min_x);
                bounds.min_z = bounds.min_z.min(r.min_z);
                bounds.max_x = bounds.max_x.max(r.max_x);
                bounds.max_z = bounds.max_z.max(r.max_z);
            }
        }
        bounds
    }

    #[allow(clippy::too_many_arguments)]
    pub fn cover_tops(
        &mut self,
        regions: &[BoxLdu],
        blocked: &[BoxLdu],
        plates: &[TilingPlate],
        held: TileSize,
        excluded: &[ExcludedTile],
        limit: usize,
        tops: &TilingTops<'_>,
    ) {
        self.tiles.clear();
        self.bare = 0;
        self.wanted = 0;
        self.existing = 0;
        self.spent = 0;
        self.order(plates, held);
        let mut taken: Vec<BoxLdu> = blocked
            .iter()
            .map(|b| BoxLdu {
                min_x: b.min_x.saturating_mul(HALF_LDU),
                min_z: b.min_z.saturating_mul(HALF_LDU),
                max_x: b.max_x.saturating_mul(HALF_LDU),
                max_z: b.max_z.saturating_mul(HALF_LDU),
            })
            .collect();
        let longest = tops.grid.map(|g| g.width.max(g.depth)).unwrap_or_else(|| {
            self.sizes
                .iter()
                .map(|s| s.width.max(s.depth))
                .max()
                .unwrap_or(0)
        });
        let reach = tops
            .overhang
            .max(0)
            .min((longest as i64 * i64::from(UNIT)).min(i64::from(i32::MAX)) as i32);

        let rounds: &[&[i32]] = if reach > 0 {
            &[&[0, reach], &[reach]]
        } else {
            &[&[0]]
        };
        let leaders: Vec<usize> = (0..regions.len())
            .filter(|&index| !tops.groups[..index].contains(&tops.groups[index]))
            .collect();
        for (at, &index) in leaders.iter().enumerate() {
            let mut own = Vec::new();
            let mut others = Vec::new();
            for (i, &r) in regions.iter().enumerate() {
                if tops.groups[i] == tops.groups[index] {
                    own.push(r);
                }
            }
            for (i, &r) in regions.iter().enumerate() {
                if tops.groups[i] != tops.groups[index] {
                    let mut pieces = vec![r];
                    for &mine in &own {
                        pieces = pieces.into_iter().flat_map(|p| outside(p, mine)).collect();
                    }
                    others.extend(pieces);
                }
            }
            let bounds = Self::group_bounds(regions, tops.groups, index);
            let x0 = first_cell(bounds.min_x);
            let z0 = first_cell(bounds.min_z);
            let expanded: Vec<BoxLdu> = own.iter().map(|&r| grown(r, reach)).collect();

            if let Some(grid) = tops.grid {
                if grid.width == 0 || grid.depth == 0 {
                    continue;
                }
                let columns = (floor_cell(bounds.max_x.saturating_add(reach)) - x0).max(0) as usize
                    / grid.width;
                let rows = (floor_cell(bounds.max_z.saturating_add(reach)) - z0).max(0) as usize
                    / grid.depth;
                let first = self.tiles.len();
                for row in 0..rows {
                    for column in 0..columns {
                        let (x, z) = (column * grid.width, row * grid.depth);
                        let tile = cell_box(x0, z0, x, z, grid);
                        if !covered(tile, &expanded)
                            || !own.iter().any(|&r| box_overlaps(tile, r))
                            || others.iter().any(|&r| box_overlaps(tile, r))
                            || taken.iter().any(|&r| box_overlaps(tile, r))
                        {
                            continue;
                        }
                        self.wanted += 1;
                        if self.tiles.len() < limit {
                            self.tiles.push(CoverTile {
                                region: index,
                                x,
                                z,
                                plate: 0,
                            });
                        }
                    }
                }
                for tile in &self.tiles[first..] {
                    taken.push(cell_box(x0, z0, tile.x, tile.z, grid));
                }
                continue;
            }

            for (round, attempts) in rounds.iter().enumerate() {
                let filling_gaps = round > 0;
                let mut chosen: Option<ScoredFill> = None;
                for (attempt, &by) in attempts.iter().enumerate() {
                    let area: Vec<BoxLdu> = own.iter().map(|&r| grown(r, by)).collect();
                    let width = (floor_cell(bounds.max_x.saturating_add(by)) - x0).max(0) as usize;
                    let depth = (floor_cell(bounds.max_z.saturating_add(by)) - z0).max(0) as usize;
                    if width == 0 || depth == 0 {
                        continue;
                    }
                    self.open = union_cells(&area, x0, z0, width, depth);
                    for &block in taken.iter().chain(others.iter()) {
                        mask(&mut self.open, x0, z0, width, block, false);
                    }
                    let kinds = self.kinds.len();
                    self.excluded.clear();
                    self.excluded.resize(width * depth * kinds, false);
                    for ban in excluded {
                        let c = super::floor_cell(ban.min_x) - x0;
                        let r = super::floor_cell(ban.min_z) - z0;
                        if c < 0 || r < 0 || c >= width as i64 || r >= depth as i64 {
                            continue;
                        }
                        if let Some(kind) = self.kinds.iter().position(|&k| k == ban.plate) {
                            self.excluded[(r as usize * width + c as usize) * kinds + kind] = true;
                        }
                    }
                    let saved = std::mem::take(&mut self.tiles);
                    let saved_bare = self.bare;
                    if filling_gaps {
                        for (slot, banned) in self.excluded.iter_mut().enumerate() {
                            let (cell, size) = (slot / kinds, self.sizes[slot % kinds]);
                            let tile = cell_box(x0, z0, cell % width, cell / width, size);
                            *banned |= !own.iter().any(|&r| box_overlaps(tile, r));
                        }
                        self.cover_components(index, width, 0);
                    } else {
                        self.cover_share(
                            index,
                            width,
                            COVER_BUDGET * attempts.len(),
                            (leaders.len() - at) * attempts.len() - attempt,
                        );
                    }
                    self.bare = saved_bare;
                    let mut tiles = std::mem::replace(&mut self.tiles, saved);
                    if by > 0 {
                        tiles.retain(|t| {
                            let b = cell_box(x0, z0, t.x, t.z, plates[t.plate].size);
                            own.iter().any(|&r| box_overlaps(b, r))
                        });
                    }
                    let mut on_top = 0i64;
                    let mut held_area = 0usize;
                    for t in &tiles {
                        let size = plates[t.plate].size;
                        let b = cell_box(x0, z0, t.x, t.z, size);
                        if size == held || (size.width == held.depth && size.depth == held.width) {
                            held_area += size.width * size.depth;
                        }
                        for &r in &own {
                            let w = (b.max_x.min(r.max_x) - b.min_x.max(r.min_x)).max(0);
                            let d = (b.max_z.min(r.max_z) - b.min_z.max(r.min_z)).max(0);
                            on_top += i64::from(w) * i64::from(d);
                        }
                    }
                    let score = (on_top, held_area, std::cmp::Reverse(tiles.len()));
                    if chosen.as_ref().is_none_or(|(_, best)| score > *best) {
                        chosen = Some((tiles, score));
                    }
                }
                let tiles = chosen.map(|(tiles, _)| tiles).unwrap_or_default();
                for t in &tiles {
                    taken.push(cell_box(x0, z0, t.x, t.z, plates[t.plate].size));
                }
                self.tiles.extend(tiles);
            }
            let width = (floor_cell(bounds.max_x) - x0).max(0) as usize;
            let depth = (floor_cell(bounds.max_z) - z0).max(0) as usize;
            let mut bare = union_cells(&own, x0, z0, width, depth);
            for &block in taken.iter().chain(others.iter()) {
                mask(&mut bare, x0, z0, width, block, false);
            }
            self.bare += bare.iter().filter(|&&b| b).count();
        }
        if tops.grid.is_none() && self.tiles.len() > limit {
            for tile in self.tiles.drain(limit..) {
                let size = plates[tile.plate].size;
                self.bare += size.width * size.depth;
            }
        }
        for &plate in tops.existing {
            let mut found = false;
            for &index in &leaders {
                let own: Vec<BoxLdu> = regions
                    .iter()
                    .enumerate()
                    .filter(|&(i, _)| tops.groups[i] == tops.groups[index])
                    .map(|(_, &r)| r)
                    .collect();
                if !own.iter().any(|&r| box_overlaps(plate, r)) {
                    continue;
                }
                let reach: Vec<BoxLdu> = own
                    .iter()
                    .map(|&r| grown(r, tops.overhang.max(0)))
                    .collect();
                if covered(plate, &reach) {
                    found = true;
                    break;
                }
            }
            if found {
                self.existing += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(min_x: i32, min_z: i32, max_x: i32, max_z: i32) -> BoxLdu {
        BoxLdu {
            min_x,
            min_z,
            max_x,
            max_z,
        }
    }

    fn half(r: BoxLdu) -> BoxLdu {
        rect(
            r.min_x * HALF_LDU,
            r.min_z * HALF_LDU,
            r.max_x * HALF_LDU,
            r.max_z * HALF_LDU,
        )
    }

    fn in_ldu(r: &BoxLdu) -> BoxLdu {
        rect(
            r.min_x / HALF_LDU,
            r.min_z / HALF_LDU,
            r.max_x / HALF_LDU,
            r.max_z / HALF_LDU,
        )
    }

    const PLATE: TileSize = TileSize {
        width: 32,
        depth: 32,
    };

    fn fill(
        regions: &[BoxLdu],
        groups: &[usize],
        overhang_mm: i32,
        grid: bool,
        blocked: &[BoxLdu],
        existing: &[BoxLdu],
    ) -> (Vec<BoxLdu>, TilingCover) {
        let plates: Vec<TilingPlate> = [
            (32, 32),
            (16, 32),
            (32, 16),
            (16, 16),
            (8, 16),
            (16, 8),
            (8, 8),
        ]
        .into_iter()
        .map(|(width, depth)| TilingPlate {
            size: TileSize { width, depth },
            preference: 0,
        })
        .collect();
        let mut cover = TilingCover::default();
        cover.cover_tops(
            regions,
            blocked,
            &plates,
            PLATE,
            &[],
            1024,
            &TilingTops {
                groups,
                overhang: overhang_mm * 5,
                grid: grid.then_some(PLATE),
                existing,
            },
        );
        let boxes = cover
            .tiles
            .iter()
            .map(|t| {
                let bounds = TilingCover::group_bounds(regions, groups, t.region);
                let size = if grid { PLATE } else { plates[t.plate].size };
                cell_box(
                    first_cell(bounds.min_x),
                    first_cell(bounds.min_z),
                    t.x,
                    t.z,
                    size,
                )
            })
            .collect();
        (boxes, cover)
    }

    #[test]
    fn lays_a_third_row_only_when_the_overhang_allows_it() {
        let table = [rect(0, 0, 4572 * 2 + 1, 1905 * 2)];
        for (mm, expected) in [(0, 14), (5, 14), (6, 21)] {
            let (tiles, cover) = fill(&table, &[0], mm, true, &[], &[]);
            assert_eq!(tiles.len(), expected, "{mm} mm");
            assert_eq!(cover.wanted, expected);
        }
    }

    #[test]
    fn keeps_half_ldu_edges_when_checking_the_overhang() {
        let exact = [rect(0, 0, 1275, 1280)];
        let short = [rect(0, 0, 1274, 1280)];
        let (allowed, _) = fill(&exact, &[0], 1, true, &[], &[]);
        let (refused, _) = fill(&short, &[0], 1, true, &[], &[]);
        assert_eq!(allowed, vec![rect(0, 0, 1280, 1280)]);
        assert!(refused.is_empty());
    }

    #[test]
    fn crosses_joined_regions_and_stays_off_separate_neighbours() {
        let back = half(rect(0, 0, 4572, 1905));
        let front = half(rect(0, 1905, 4572, 3810));
        for grid in [true, false] {
            let (separate, _) = fill(&[back, front], &[0, 1], 15, grid, &[], &[]);
            assert!(separate
                .iter()
                .all(|&t| !(box_overlaps(t, back) && box_overlaps(t, front))));
            let (joined, cover) = fill(&[back, front], &[0, 0], 15, grid, &[], &[]);
            assert!(joined
                .iter()
                .any(|&t| box_overlaps(t, back) && box_overlaps(t, front)));
            let full = joined
                .iter()
                .filter(|t| t.max_x - t.min_x == 1280 && t.max_z - t.min_z == 1280)
                .count();
            assert_eq!(full, 42);
            for (i, &a) in joined.iter().enumerate() {
                assert!(covered(a, &[grown(back, 75), grown(front, 75)]));
                assert!(joined[i + 1..].iter().all(|&b| !box_overlaps(a, b)));
            }
            if !grid {
                let blocked: Vec<BoxLdu> = joined.iter().map(in_ldu).collect();
                let (again, repeated) = fill(&[back, front], &[0, 0], 15, false, &blocked, &joined);
                assert!(again.is_empty());
                assert_eq!(repeated.existing, joined.len());
                assert_eq!(repeated.bare, cover.bare);
            }
        }
    }

    #[test]
    fn leaves_the_open_corner_of_an_l_shaped_group_bare() {
        let back = half(rect(0, 0, 4572, 1905));
        let leg = half(rect(0, 1905, 1905, 6477));
        let (tiles, _) = fill(&[back, leg], &[0, 0], 15, true, &[], &[]);
        assert_eq!(tiles.len(), 42);
        let (mixed, _) = fill(&[back, leg], &[0, 0], 15, false, &[], &[]);
        let reach = [grown(back, 75), grown(leg, 75)];
        assert!(!mixed.is_empty());
        assert!(mixed.iter().all(|&t| covered(t, &reach)));
    }

    #[test]
    fn searches_eight_club_tables_with_a_house_on_each_for_no_longer_than_one() {
        let corners: Vec<(i32, i32)> = (0..8).map(|i| (i % 4 * 6200, i / 4 * 3100)).collect();
        let tables: Vec<BoxLdu> = corners
            .iter()
            .map(|&(x, z)| half(rect(x, z, x + 6100, z + 3050)))
            .collect();
        let houses: Vec<BoxLdu> = corners
            .iter()
            .map(|&(x, z)| rect(x + 60, z + 60, x + 140, z + 100))
            .collect();
        let groups: Vec<usize> = (0..8).collect();
        let (one, alone) = fill(&tables[..1], &groups[..1], 5, false, &houses[..1], &[]);
        let (all, together) = fill(&tables, &groups, 5, false, &houses, &[]);
        assert_eq!(together.spent, alone.spent);
        assert_eq!((all.len(), together.bare), (8 * one.len(), 8 * alone.bare));
    }

    #[test]
    fn one_fill_beside_a_house_lays_every_plate_a_second_fill_would() {
        for (wide_mm, deep_mm, overhang_mm, house) in [
            (600, 600, 10, rect(200, 400, 240, 480)),
            (400, 600, 120, rect(900, 300, 980, 380)),
        ] {
            let table = [rect(0, 0, wide_mm * 5, deep_mm * 5)];
            let (laid, first) = fill(&table, &[0], overhang_mm, false, &[house], &[]);
            let mut standing: Vec<BoxLdu> = laid.iter().map(in_ldu).collect();
            standing.push(house);
            let (again, second) = fill(&table, &[0], overhang_mm, false, &standing, &[]);
            assert_eq!(again, vec![], "{wide_mm} x {deep_mm} mm");
            assert_eq!(second.bare, first.bare);
        }
    }
}
