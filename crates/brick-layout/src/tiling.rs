use brick_math::units::STUD_LDU;

mod footing;
mod tops;
pub use footing::footing;
pub use tops::TilingTops;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileSize {
    pub width: usize,
    pub depth: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlacedTile {
    pub x: usize,
    pub z: usize,
    pub size: usize,
}

pub struct OpenCells<'a> {
    pub open: &'a mut [bool],
    pub width: usize,
    pub excluded: &'a [bool],
}

impl OpenCells<'_> {
    fn depth(&self) -> usize {
        self.open.len() / self.width.max(1)
    }

    fn admits(&self, x: usize, z: usize, index: usize, size: TileSize) -> bool {
        let kinds = self.excluded.len() / self.open.len().max(1);
        let banned = kinds > 0 && self.excluded[(z * self.width + x) * kinds + index];
        !banned && self.fits(x, z, size)
    }

    fn fits(&self, x: usize, z: usize, size: TileSize) -> bool {
        if x + size.width > self.width || z + size.depth > self.depth() {
            return false;
        }
        (z..z + size.depth).all(|row| {
            let start = row * self.width + x;
            self.open[start..start + size.width]
                .iter()
                .all(|&open| open)
        })
    }

    fn set(&mut self, x: usize, z: usize, size: TileSize, open: bool) {
        for row in z..z + size.depth {
            let start = row * self.width + x;
            self.open[start..start + size.width].fill(open);
        }
    }
}

pub fn tile_exactly(
    cells: &mut OpenCells,
    sizes: &[TileSize],
    placed: &mut Vec<PlacedTile>,
    budget: &mut usize,
) -> bool {
    placed.clear();
    if cells.width == 0 {
        return true;
    }
    runs_fit(cells, sizes) && fill_from(cells, sizes, placed, budget)
}

fn sums_of(sides: impl Iterator<Item = usize> + Clone, longest: usize) -> Vec<bool> {
    let mut reachable = vec![false; longest + 1];
    reachable[0] = true;
    for length in 1..=longest {
        reachable[length] = sides
            .clone()
            .any(|side| side > 0 && side <= length && reachable[length - side]);
    }
    reachable
}

fn runs_fit(cells: &OpenCells, sizes: &[TileSize]) -> bool {
    let (width, depth) = (cells.width, cells.depth());
    let across = sums_of(sizes.iter().map(|size| size.width), width);
    let along = sums_of(sizes.iter().map(|size| size.depth), depth);
    let rows = (0..depth).all(|z| {
        let row = &cells.open[z * width..(z + 1) * width];
        row.split(|&open| !open).all(|run| across[run.len()])
    });
    rows && (0..width).all(|x| {
        let mut run = 0;
        (0..depth).all(|z| {
            if cells.open[z * width + x] {
                run += 1;
                return z + 1 < depth || along[run];
            }
            let fits = along[run];
            run = 0;
            fits
        })
    })
}

fn fill_from(
    cells: &mut OpenCells,
    sizes: &[TileSize],
    placed: &mut Vec<PlacedTile>,
    budget: &mut usize,
) -> bool {
    let (mut from, mut next) = (0, 0);
    loop {
        let Some(open) = cells.open[from..].iter().position(|&open| open) else {
            return true;
        };
        from += open;
        let (x, z) = (from % cells.width, from / cells.width);
        let found = (next..sizes.len()).find(|&size| cells.admits(x, z, size, sizes[size]));
        if let Some(size) = found.filter(|_| *budget > 0) {
            *budget -= 1;
            cells.set(x, z, sizes[size], false);
            placed.push(PlacedTile { x, z, size });
            next = 0;
            continue;
        }
        let Some(last) = placed.pop() else {
            return false;
        };
        cells.set(last.x, last.z, sizes[last.size], true);
        from = last.z * cells.width + last.x;
        next = last.size + 1;
    }
}

pub const COVER_BUDGET: usize = 200_000;

const CELL_LDU: i32 = STUD_LDU;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BoxLdu {
    pub min_x: i32,
    pub min_z: i32,
    pub max_x: i32,
    pub max_z: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TilingPlate {
    pub size: TileSize,
    pub preference: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoverTile {
    pub region: usize,
    pub x: usize,
    pub z: usize,
    pub plate: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ExcludedTile {
    pub min_x: i32,
    pub min_z: i32,
    pub plate: usize,
}

#[derive(Default)]
pub struct TilingCover {
    pub tiles: Vec<CoverTile>,
    pub bare: usize,
    pub wanted: usize,
    pub existing: usize,
    excluded: Vec<bool>,
    open: Vec<bool>,
    placed: Vec<PlacedTile>,
    sizes: Vec<TileSize>,
    kinds: Vec<usize>,
}

fn first_cell(ldu: i32) -> i64 {
    i64::from(ldu).div_euclid(i64::from(CELL_LDU)) + i64::from(ldu.rem_euclid(CELL_LDU) != 0)
}

fn floor_cell(ldu: i32) -> i64 {
    i64::from(ldu).div_euclid(i64::from(CELL_LDU))
}

impl TilingCover {
    pub fn origin(region: BoxLdu) -> [i32; 2] {
        [
            (first_cell(region.min_x) * i64::from(CELL_LDU)) as i32,
            (first_cell(region.min_z) * i64::from(CELL_LDU)) as i32,
        ]
    }

    pub fn cover(
        &mut self,
        regions: &[BoxLdu],
        blocked: &[BoxLdu],
        plates: &[TilingPlate],
        held: TileSize,
        excluded: &[ExcludedTile],
        limit: usize,
    ) {
        self.tiles.clear();
        self.bare = 0;
        self.order(plates, held);
        let mut budget = COVER_BUDGET;
        let mut taken = blocked.to_vec();
        for (index, &region) in regions.iter().enumerate() {
            let x0 = first_cell(region.min_x);
            let z0 = first_cell(region.min_z);
            let width = (floor_cell(region.max_x) - x0).max(0) as usize;
            let depth = (floor_cell(region.max_z) - z0).max(0) as usize;
            if width == 0 || depth == 0 {
                continue;
            }
            self.open.clear();
            self.open.resize(width * depth, true);
            let first_tile = self.tiles.len();
            for &block in &taken {
                if block.max_x <= block.min_x || block.max_z <= block.min_z {
                    continue;
                }
                let c0 = (floor_cell(block.min_x) - x0).clamp(0, width as i64) as usize;
                let c1 = (first_cell(block.max_x) - x0).clamp(0, width as i64) as usize;
                let r0 = (floor_cell(block.min_z) - z0).clamp(0, depth as i64) as usize;
                let r1 = (first_cell(block.max_z) - z0).clamp(0, depth as i64) as usize;
                for row in r0..r1 {
                    self.open[row * width + c0..row * width + c1].fill(false);
                }
            }
            self.excluded.clear();
            self.excluded
                .resize(width * depth * self.kinds.len(), false);
            let kinds = self.kinds.len();
            for ban in excluded {
                let c = floor_cell(ban.min_x) - x0;
                let r = floor_cell(ban.min_z) - z0;
                if c < 0 || r < 0 || c >= width as i64 || r >= depth as i64 {
                    continue;
                }
                if let Some(kind) = self.kinds.iter().position(|&k| k == ban.plate) {
                    self.excluded[(r as usize * width + c as usize) * kinds + kind] = true;
                }
            }
            let share = budget / (regions.len() - index);
            budget -= share - self.cover_components(index, width, share);
            for tile in &self.tiles[first_tile..] {
                let size = plates[tile.plate].size;
                let min_x = ((x0 + tile.x as i64) * i64::from(CELL_LDU)) as i32;
                let min_z = ((z0 + tile.z as i64) * i64::from(CELL_LDU)) as i32;
                taken.push(BoxLdu {
                    min_x,
                    min_z,
                    max_x: min_x + size.width as i32 * CELL_LDU,
                    max_z: min_z + size.depth as i32 * CELL_LDU,
                });
            }
        }
        if self.tiles.len() > limit {
            for tile in self.tiles.drain(limit..) {
                let size = plates[tile.plate].size;
                self.bare += size.width * size.depth;
            }
        }
    }

    fn order(&mut self, plates: &[TilingPlate], held: TileSize) {
        let held_area = held.width * held.depth;
        let held_side = held.width.max(held.depth);
        let mut kinds: Vec<usize> = (0..plates.len())
            .filter(|&k| {
                let size = plates[k].size;
                size.width > 0
                    && size.depth > 0
                    && size.width * size.depth <= held_area
                    && size.width.max(size.depth) <= held_side
            })
            .collect();
        kinds.sort_by_key(|&k| {
            let plate = plates[k];
            (
                std::cmp::Reverse(plate.size.width * plate.size.depth),
                plate.preference,
                k,
            )
        });
        self.sizes = kinds.iter().map(|&k| plates[k].size).collect();
        self.kinds = kinds;
    }

    fn cover_components(&mut self, region: usize, width: usize, mut budget: usize) -> usize {
        let depth = self.open.len() / width;
        seal_uncoverable(&mut self.open, width, &self.sizes, &mut self.bare);
        let mut seen = vec![0usize; self.open.len()];
        let mut stack = Vec::new();
        let mut areas = Vec::new();
        for start in 0..self.open.len() {
            if !self.open[start] || seen[start] != 0 {
                continue;
            }
            let component = start + 1;
            let (mut c0, mut c1, mut r0, mut r1) = (width, 0, depth, 0);
            stack.clear();
            stack.push(start);
            seen[start] = component;
            while let Some(cell) = stack.pop() {
                let (c, r) = (cell % width, cell / width);
                c0 = c0.min(c);
                c1 = c1.max(c);
                r0 = r0.min(r);
                r1 = r1.max(r);
                let mut push = |next: usize| {
                    if self.open[next] && seen[next] == 0 {
                        seen[next] = component;
                        stack.push(next);
                    }
                };
                if c > 0 {
                    push(cell - 1);
                }
                if c + 1 < width {
                    push(cell + 1);
                }
                if r > 0 {
                    push(cell - width);
                }
                if r + 1 < depth {
                    push(cell + width);
                }
            }
            areas.push((component, c0, c1, r0, r1));
        }
        for (index, &(component, c0, c1, r0, r1)) in areas.iter().enumerate() {
            let w = c1 - c0 + 1;
            let h = r1 - r0 + 1;
            let mut cells = vec![false; w * h];
            let kinds = self.kinds.len();
            let mut banned = vec![false; w * h * kinds];
            for r in 0..h {
                for c in 0..w {
                    let at = (r0 + r) * width + c0 + c;
                    cells[r * w + c] = self.open[at] && seen[at] == component;
                    banned[(r * w + c) * kinds..(r * w + c + 1) * kinds]
                        .copy_from_slice(&self.excluded[at * kinds..(at + 1) * kinds]);
                }
            }
            let cells_open = cells.iter().filter(|&&o| o).count();
            let mut trimmed = cells.clone();
            let mut open = OpenCells {
                open: &mut cells,
                width: w,
                excluded: &banned,
            };
            let mut share = budget / (areas.len() - index);
            budget -= share;
            if !tile_exactly(&mut open, &self.sizes, &mut self.placed, &mut share) {
                trim_unsummable(&mut trimmed, w, &self.sizes);
                let mut kept = OpenCells {
                    open: &mut trimmed,
                    width: w,
                    excluded: &banned,
                };
                if !tile_exactly(&mut kept, &self.sizes, &mut self.placed, &mut share) {
                    tile_greedily(&mut kept, &self.sizes, &mut self.placed);
                }
                for tile in &self.placed {
                    open.set(tile.x, tile.z, self.sizes[tile.size], false);
                }
                tile_greedily(&mut open, &self.sizes, &mut self.placed);
            }
            budget += share;
            let whole = cells_open;
            let mut covered = 0;
            for tile in &self.placed {
                let size = self.sizes[tile.size];
                covered += size.width * size.depth;
                self.tiles.push(CoverTile {
                    region,
                    x: c0 + tile.x,
                    z: r0 + tile.z,
                    plate: self.kinds[tile.size],
                });
            }
            self.bare += whole - covered;
        }
        budget
    }
}

fn open_sums(open: &[bool], width: usize) -> Vec<u32> {
    let depth = open.len() / width.max(1);
    let stride = width + 1;
    let mut sums = vec![0u32; stride * (depth + 1)];
    for z in 0..depth {
        for x in 0..width {
            sums[(z + 1) * stride + x + 1] = u32::from(open[z * width + x])
                + sums[z * stride + x + 1]
                + sums[(z + 1) * stride + x]
                - sums[z * stride + x];
        }
    }
    sums
}

fn seal_uncoverable(open: &mut [bool], width: usize, sizes: &[TileSize], bare: &mut usize) {
    let depth = open.len() / width.max(1);
    let stride = width + 1;
    loop {
        let mut changed = false;
        let sums = open_sums(open, width);
        let mut marks = vec![0i32; stride * (depth + 1)];
        for z in 0..depth {
            for x in 0..width {
                if !open[z * width + x] {
                    continue;
                }
                for &size in sizes {
                    let (x1, z1) = (x + size.width, z + size.depth);
                    if x1 > width || z1 > depth {
                        continue;
                    }
                    let inside = sums[z1 * stride + x1] + sums[z * stride + x]
                        - sums[z * stride + x1]
                        - sums[z1 * stride + x];
                    if inside as usize == size.width * size.depth {
                        marks[z * stride + x] += 1;
                        marks[z * stride + x1] -= 1;
                        marks[z1 * stride + x] -= 1;
                        marks[z1 * stride + x1] += 1;
                    }
                }
            }
        }
        let mut coverable = vec![false; open.len()];
        for z in 0..depth {
            for x in 0..width {
                let at = z * stride + x;
                if z > 0 {
                    marks[at] += marks[at - stride];
                }
                if x > 0 {
                    marks[at] += marks[at - 1];
                }
                if z > 0 && x > 0 {
                    marks[at] -= marks[at - stride - 1];
                }
                coverable[z * width + x] = marks[at] > 0;
            }
        }
        for (cell, &can) in coverable.iter().enumerate() {
            if open[cell] && !can {
                open[cell] = false;
                *bare += 1;
                changed = true;
            }
        }
        if !changed {
            return;
        }
    }
}

fn longest_sum(reachable: &[bool], length: usize) -> usize {
    (0..=length).rev().find(|&l| reachable[l]).unwrap_or(0)
}

fn trim_unsummable(open: &mut [bool], width: usize, sizes: &[TileSize]) {
    let depth = open.len() / width.max(1);
    let across = sums_of(sizes.iter().map(|size| size.width), width);
    let along = sums_of(sizes.iter().map(|size| size.depth), depth);
    for z in 0..depth {
        let mut x = 0;
        while x < width {
            if !open[z * width + x] {
                x += 1;
                continue;
            }
            let start = x;
            while x < width && open[z * width + x] {
                x += 1;
            }
            let keep = longest_sum(&across, x - start);
            open[z * width + start + keep..z * width + x].fill(false);
        }
    }
    for x in 0..width {
        let mut z = 0;
        while z < depth {
            if !open[z * width + x] {
                z += 1;
                continue;
            }
            let start = z;
            while z < depth && open[z * width + x] {
                z += 1;
            }
            let keep = longest_sum(&along, z - start);
            for row in start + keep..z {
                open[row * width + x] = false;
            }
        }
    }
}

fn tile_greedily(cells: &mut OpenCells, sizes: &[TileSize], placed: &mut Vec<PlacedTile>) {
    for cell in 0..cells.open.len() {
        if !cells.open[cell] {
            continue;
        }
        let (x, z) = (cell % cells.width, cell / cells.width);
        if let Some(index) = sizes
            .iter()
            .enumerate()
            .position(|(index, &size)| cells.admits(x, z, index, size))
        {
            cells.set(x, z, sizes[index], false);
            placed.push(PlacedTile { x, z, size: index });
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TileRect {
    pub min_x: i32,
    pub min_z: i32,
    pub max_x: i32,
    pub max_z: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileStart {
    pub corner_x: i32,
    pub corner_z: i32,
    pub pitch_x: i32,
    pub pitch_z: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AlignedStart {
    pub corner_x: i32,
    pub corner_z: i32,
    pub neighbour: Option<usize>,
}

#[derive(Clone, Copy)]
struct Span {
    min: i64,
    max: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TileNeighbour {
    pub rect: TileRect,
    pub level: i32,
    pub top: i32,
}

fn empty(rect: TileRect) -> bool {
    rect.max_x <= rect.min_x || rect.max_z <= rect.min_z
}

fn overlaps(a: TileRect, b: TileRect) -> bool {
    overlap(x_span(a), x_span(b)) && overlap(z_span(a), z_span(b))
}

fn holds_centre_of(outer: TileRect, inner: TileRect) -> bool {
    let centre_x = i64::from(inner.min_x) + i64::from(inner.max_x);
    let centre_z = i64::from(inner.min_z) + i64::from(inner.max_z);
    2 * i64::from(outer.min_x) <= centre_x
        && centre_x < 2 * i64::from(outer.max_x)
        && 2 * i64::from(outer.min_z) <= centre_z
        && centre_z < 2 * i64::from(outer.max_z)
}

fn gap(a: Span, b: Span) -> i64 {
    (b.min - a.max).max(a.min - b.max).max(0)
}

fn overlap(a: Span, b: Span) -> bool {
    a.min < b.max && b.min < a.max
}

fn nearest_line(seam: i64, pitch: i64, at: i64) -> i64 {
    let steps = (at - seam + pitch / 2).div_euclid(pitch);
    seam + steps * pitch
}

fn aligned_axis(start: Span, pitch: i64, neighbour: Span, along: bool) -> i64 {
    let centre = start.min + start.max;
    if !along && neighbour.max + neighbour.max <= centre {
        let aligned = nearest_line(neighbour.max, pitch, start.min);
        return aligned.max(neighbour.max);
    }
    if !along && centre < neighbour.min + neighbour.min {
        let aligned = nearest_line(neighbour.min, pitch, start.min);
        return aligned.min(neighbour.min - (start.max - start.min));
    }
    nearest_line(neighbour.min, pitch, start.min)
}

fn x_span(rect: TileRect) -> Span {
    Span {
        min: i64::from(rect.min_x),
        max: i64::from(rect.max_x),
    }
}

fn z_span(rect: TileRect) -> Span {
    Span {
        min: i64::from(rect.min_z),
        max: i64::from(rect.max_z),
    }
}

fn reaches(sweep: TileRect, neighbour: TileRect, pitch_x: i64, pitch_z: i64) -> bool {
    gap(x_span(sweep), x_span(neighbour)) <= pitch_x
        && gap(z_span(sweep), z_span(neighbour)) <= pitch_z
}

fn fill_level(tile: TileRect, ghost: i32, neighbours: &[TileNeighbour]) -> i32 {
    let mut level = ghost;
    for neighbour in neighbours {
        if neighbour.level >= ghost || neighbour.top != ghost || empty(neighbour.rect) {
            continue;
        }
        if holds_centre_of(neighbour.rect, tile) {
            return ghost;
        }
        if overlaps(tile, neighbour.rect) {
            level = level.min(neighbour.level);
        }
    }
    level
}

pub fn align_to_neighbours(
    start: TileStart,
    sweep: TileRect,
    ghost_level: i32,
    neighbours: &[TileNeighbour],
) -> AlignedStart {
    let pitch_x = i64::from(start.pitch_x.max(1));
    let pitch_z = i64::from(start.pitch_z.max(1));
    let tile = TileRect {
        min_x: start.corner_x,
        min_z: start.corner_z,
        max_x: start.corner_x.saturating_add(start.pitch_x.max(1)),
        max_z: start.corner_z.saturating_add(start.pitch_z.max(1)),
    };
    let tile_x = x_span(tile);
    let tile_z = z_span(tile);
    let level = fill_level(tile, ghost_level, neighbours);
    let unaligned = AlignedStart {
        corner_x: start.corner_x,
        corner_z: start.corner_z,
        neighbour: if level < ghost_level {
            neighbours.iter().position(|neighbour| {
                neighbour.level == level && !empty(neighbour.rect) && overlaps(tile, neighbour.rect)
            })
        } else {
            None
        },
    };
    if neighbours.iter().any(|neighbour| {
        neighbour.level == level && !empty(neighbour.rect) && holds_centre_of(neighbour.rect, tile)
    }) {
        return unaligned;
    }
    let mut best: Option<(usize, (bool, i64))> = None;
    for (
        index,
        &TileNeighbour {
            rect: neighbour,
            level: at,
            ..
        },
    ) in neighbours.iter().enumerate()
    {
        if at != level || empty(neighbour) {
            continue;
        }
        if holds_centre_of(sweep, neighbour) || !reaches(sweep, neighbour, pitch_x, pitch_z) {
            continue;
        }
        let gap_x = gap(tile_x, x_span(neighbour));
        let gap_z = gap(tile_z, z_span(neighbour));
        let diagonal = gap_x > 0 && gap_z > 0;
        let rank = (diagonal, gap_x + gap_z);
        if best.is_none_or(|(_, held)| rank < held) {
            best = Some((index, rank));
        }
    }
    let Some((index, _)) = best else {
        return unaligned;
    };
    let neighbour = neighbours[index].rect;
    let neighbour_x = x_span(neighbour);
    let neighbour_z = z_span(neighbour);
    let corner_x = aligned_axis(
        tile_x,
        pitch_x,
        neighbour_x,
        !overlap(tile_z, neighbour_z) && overlap(tile_x, neighbour_x),
    );
    let corner_z = aligned_axis(
        tile_z,
        pitch_z,
        neighbour_z,
        !overlap(tile_x, neighbour_x) && overlap(tile_z, neighbour_z),
    );
    AlignedStart {
        corner_x: i32::try_from(corner_x).unwrap_or(start.corner_x),
        corner_z: i32::try_from(corner_z).unwrap_or(start.corner_z),
        neighbour: Some(index),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        align_to_neighbours, tile_exactly, AlignedStart, OpenCells, PlacedTile, TileNeighbour,
        TileRect, TileSize, TileStart,
    };

    const SIXTEEN: TileSize = TileSize {
        width: 16,
        depth: 16,
    };
    const LONG: TileSize = TileSize {
        width: 32,
        depth: 16,
    };
    const DEEP: TileSize = TileSize {
        width: 16,
        depth: 32,
    };

    fn plate_without(side: usize, taken: (usize, usize, usize, usize)) -> Vec<bool> {
        let (x0, z0, x1, z1) = taken;
        (0..side * side)
            .map(|c| {
                let (x, z) = (c % side, c / side);
                !(x0..x1).contains(&x) || !(z0..z1).contains(&z)
            })
            .collect()
    }

    fn tiles(open: &mut [bool], width: usize, sizes: &[TileSize]) -> Option<Vec<PlacedTile>> {
        let mut placed = Vec::new();
        let mut region = OpenCells {
            open,
            width,
            excluded: &[],
        };
        let mut budget = 4096;
        tile_exactly(&mut region, sizes, &mut placed, &mut budget).then_some(placed)
    }

    fn covers_exactly(open: &[bool], width: usize, sizes: &[TileSize], placed: &[PlacedTile]) {
        let mut count = vec![0u8; open.len()];
        for tile in placed {
            let size = sizes[tile.size];
            for z in tile.z..tile.z + size.depth {
                for x in tile.x..tile.x + size.width {
                    count[z * width + x] += 1;
                }
            }
        }
        for (c, &open) in open.iter().enumerate() {
            assert_eq!(count[c], u8::from(open), "cell {c}");
        }
    }

    #[test]
    fn refuses_a_hole_whose_open_run_no_sum_of_sides_makes_without_spending_the_budget() {
        let mut open = plate_without(32, (0, 0, 5, 5));
        let mut placed = Vec::new();
        let mut region = OpenCells {
            open: &mut open,
            width: 32,
            excluded: &[],
        };
        let mut budget = 4096;
        assert!(!tile_exactly(
            &mut region,
            &[SIXTEEN, LONG, DEEP],
            &mut placed,
            &mut budget
        ));
        assert_eq!(budget, 4096);
    }

    #[test]
    fn fills_the_ell_a_quarter_module_leaves_in_a_plate_with_three_quarter_plates() {
        let open = plate_without(32, (0, 0, 16, 16));
        let placed = tiles(&mut open.clone(), 32, &[SIXTEEN]).expect("three quarters tile the ell");
        assert_eq!(placed.len(), 3);
        covers_exactly(&open, 32, &[SIXTEEN], &placed);
    }

    #[test]
    fn backs_out_of_a_long_tile_that_leaves_a_strip_nothing_fits() {
        let open = vec![true; 48 * 16];
        let third = TileSize {
            width: 24,
            depth: 16,
        };
        let sizes = [LONG, third];
        let placed = tiles(&mut open.clone(), 48, &sizes).expect("two halves tile the strip");
        covers_exactly(&open, 48, &sizes, &placed);
        assert_eq!(
            placed.iter().map(|tile| tile.size).collect::<Vec<_>>(),
            [1, 1]
        );
    }

    #[test]
    fn fills_the_half_a_module_across_two_plates_leaves_with_a_half_plate() {
        let open = plate_without(32, (16, 0, 32, 32));
        let sizes = [LONG, DEEP, SIXTEEN];
        let placed = tiles(&mut open.clone(), 32, &sizes).expect("the half tiles");
        covers_exactly(&open, 32, &sizes, &placed);
        assert_eq!(
            placed,
            [super::PlacedTile {
                x: 0,
                z: 0,
                size: 1
            }]
        );
    }

    #[test]
    fn lays_eleven_thousand_small_plates_or_takes_them_all_back_without_running_out_of_stack() {
        const SMALL: TileSize = TileSize { width: 2, depth: 2 };
        let open = vec![true; 304 * 152];
        let mut last_banned = vec![false; open.len()];
        last_banned[150 * 304 + 302] = true;
        let fill = |excluded: &[bool]| {
            let mut left = open.clone();
            let mut placed = Vec::new();
            let mut region = OpenCells {
                open: &mut left,
                width: 304,
                excluded,
            };
            let mut budget = super::COVER_BUDGET;
            let covered = tile_exactly(&mut region, &[SMALL], &mut placed, &mut budget);
            (covered, placed, left)
        };
        let (covered, placed, _) = fill(&[]);
        assert!(covered);
        assert_eq!(placed.len(), 152 * 76);
        covers_exactly(&open, 304, &[SMALL], &placed);
        assert_eq!(fill(&last_banned), (false, vec![], open.clone()));
    }

    #[test]
    fn refuses_a_ring_no_size_fits_and_an_odd_cell_left_over() {
        let ring = plate_without(32, (8, 8, 24, 24));
        assert_eq!(tiles(&mut ring.clone(), 32, &[SIXTEEN, LONG, DEEP]), None);
        let mut odd = plate_without(32, (0, 0, 16, 17));
        assert_eq!(tiles(&mut odd, 32, &[SIXTEEN]), None);
    }

    fn green_plates() -> Vec<super::TilingPlate> {
        [
            (32, 32),
            (32, 16),
            (16, 32),
            (24, 16),
            (16, 24),
            (16, 16),
            (32, 8),
            (8, 32),
            (24, 8),
            (8, 24),
            (16, 8),
            (8, 16),
        ]
        .into_iter()
        .enumerate()
        .map(|(k, (width, depth))| super::TilingPlate {
            size: TileSize { width, depth },
            preference: u32::from(k > 0),
        })
        .collect()
    }

    fn covered(wide: i32, deep: i32) -> super::TilingCover {
        let mut cover = super::TilingCover::default();
        let region = super::BoxLdu {
            min_x: 0,
            min_z: 0,
            max_x: wide * 20,
            max_z: deep * 20,
        };
        cover.cover(
            &[region],
            &[],
            &green_plates(),
            TileSize {
                width: 32,
                depth: 32,
            },
            &[],
            1024,
        );
        cover
    }

    #[test]
    fn covers_a_table_whose_strips_leave_a_corner_no_plate_fits_alone() {
        for (wide, deep) in [(40, 40), (40, 8), (8, 40)] {
            let cover = covered(wide, deep);
            assert_eq!(cover.bare, 0, "{wide} x {deep}");
            let area: usize = cover
                .tiles
                .iter()
                .map(|tile| {
                    let size = green_plates()[tile.plate].size;
                    size.width * size.depth
                })
                .sum();
            assert_eq!(area, (wide * deep) as usize);
        }
    }

    fn table(x: i32, z: i32, wide: i32, deep: i32) -> super::BoxLdu {
        super::BoxLdu {
            min_x: x * 20,
            min_z: z * 20,
            max_x: (x + wide) * 20,
            max_z: (z + deep) * 20,
        }
    }

    fn covered_around(tables: &[super::BoxLdu], blocked: &[super::BoxLdu]) -> super::TilingCover {
        let held = TileSize {
            width: 32,
            depth: 32,
        };
        let mut cover = super::TilingCover::default();
        cover.cover(tables, blocked, &green_plates(), held, &[], 1024);
        cover
    }

    #[test]
    fn leaves_no_gap_beside_a_brick_that_a_plate_still_fits() {
        let plates = green_plates();
        for (x, z) in [(20, 10), (3, 3), (31, 15), (50, 27), (0, 0)] {
            let brick = table(x, z, 2, 4);
            let cover = covered_around(&[table(0, 0, 64, 32)], &[brick]);
            let mut open: Vec<bool> = (0..64 * 32)
                .map(|cell| {
                    let (c, r) = (cell % 64, cell / 64);
                    !(x..x + 2).contains(&c) || !(z..z + 4).contains(&r)
                })
                .collect();
            let mut cells = OpenCells {
                open: &mut open,
                width: 64,
                excluded: &[],
            };
            for tile in &cover.tiles {
                let size = plates[tile.plate].size;
                assert!(cells.fits(tile.x, tile.z, size), "brick at {x}, {z}");
                cells.set(tile.x, tile.z, size, false);
            }
            assert_eq!(cells.open.iter().filter(|&&open| open).count(), cover.bare);
            for (cell, plate) in (0..64 * 32).flat_map(|cell| plates.iter().map(move |p| (cell, p)))
            {
                let (c, r) = (cell % 64, cell / 64);
                assert!(!cells.fits(c, r, plate.size), "brick at {x}, {z}: {c}, {r}");
            }
        }
    }

    #[test]
    fn fills_a_table_the_same_after_a_harder_one_as_before_it() {
        let hard = table(0, 0, 64, 32);
        let easy = table(100, 0, 40, 40);
        let brick = [table(35, 15, 2, 4)];
        assert_eq!(covered_around(&[hard], &brick).bare, 184);
        assert_eq!(covered_around(&[easy], &brick).bare, 0);
        assert_eq!(covered_around(&[hard, easy], &brick).bare, 184);
        assert_eq!(covered_around(&[easy, hard], &brick).bare, 184);
    }

    #[test]
    fn covers_separate_open_areas_that_share_a_bounding_box_once_each() {
        let at = |a: i32, b: i32, c: i32, d: i32| super::BoxLdu {
            min_x: a * 20,
            min_z: b * 20,
            max_x: c * 20,
            max_z: d * 20,
        };
        let plates = vec![super::TilingPlate {
            size: SIXTEEN,
            preference: 0,
        }];
        let mut cover = super::TilingCover::default();
        cover.cover(
            &[at(0, 0, 48, 48)],
            &[at(16, 0, 32, 48), at(0, 16, 16, 32)],
            &plates,
            SIXTEEN,
            &[],
            1024,
        );
        let mut hits = std::collections::HashSet::new();
        for tile in &cover.tiles {
            for z in tile.z..tile.z + 16 {
                for x in tile.x..tile.x + 16 {
                    assert!(hits.insert((x, z)), "({x}, {z}) covered twice");
                }
            }
        }
        assert_eq!(cover.bare, 0);
        assert_eq!(cover.tiles.len(), 5);
    }

    #[test]
    fn tiles_around_an_excluded_plate_with_smaller_plates() {
        let mut cover = super::TilingCover::default();
        let region = super::BoxLdu {
            min_x: 0,
            min_z: 0,
            max_x: 32 * 20,
            max_z: 32 * 20,
        };
        let plates = green_plates();
        cover.cover(
            &[region],
            &[],
            &plates,
            TileSize {
                width: 32,
                depth: 32,
            },
            &[super::ExcludedTile {
                min_x: 0,
                min_z: 0,
                plate: 0,
            }],
            1024,
        );
        assert_eq!(cover.bare, 0);
        assert!(cover.tiles.iter().all(|tile| tile.plate != 0));
        assert_eq!(cover.tiles.len(), 2);
    }

    #[test]
    fn lays_a_plate_excluded_at_one_corner_at_another_corner() {
        let mut cover = super::TilingCover::default();
        let region = super::BoxLdu {
            min_x: 0,
            min_z: 0,
            max_x: 64 * 20,
            max_z: 32 * 20,
        };
        let plates = green_plates();
        cover.cover(
            &[region],
            &[],
            &plates,
            TileSize {
                width: 32,
                depth: 32,
            },
            &[super::ExcludedTile {
                min_x: 0,
                min_z: 0,
                plate: 0,
            }],
            1024,
        );
        let whole: Vec<(usize, usize)> = cover
            .tiles
            .iter()
            .filter(|tile| tile.plate == 0)
            .map(|tile| (tile.x, tile.z))
            .collect();
        assert_eq!(whole, [(32, 0)]);
        assert_eq!(cover.bare, 0);
        let at_corner: usize = cover
            .tiles
            .iter()
            .filter(|tile| tile.x < 32)
            .map(|tile| plates[tile.plate].size.width * plates[tile.plate].size.depth)
            .sum();
        assert_eq!(at_corner, 32 * 32);
    }

    #[test]
    fn covers_an_island_inside_a_u_shaped_areas_bounds_once() {
        let at = |a: i32, b: i32, c: i32, d: i32| super::BoxLdu {
            min_x: a * 20,
            min_z: b * 20,
            max_x: c * 20,
            max_z: d * 20,
        };
        let plates: Vec<super::TilingPlate> = [(16, 16), (16, 8), (8, 16), (8, 8)]
            .into_iter()
            .map(|(width, depth)| super::TilingPlate {
                size: TileSize { width, depth },
                preference: 0,
            })
            .collect();
        let mut cover = super::TilingCover::default();
        cover.cover(
            &[at(0, 0, 48, 40)],
            &[
                at(0, 0, 8, 8),
                at(8, 0, 16, 24),
                at(32, 0, 40, 24),
                at(16, 16, 32, 24),
            ],
            &plates,
            SIXTEEN,
            &[],
            1024,
        );
        let mut hits = std::collections::HashSet::new();
        let mut area = 0;
        for tile in &cover.tiles {
            let size = plates[tile.plate].size;
            for z in tile.z..tile.z + size.depth {
                for x in tile.x..tile.x + size.width {
                    assert!(hits.insert((x, z)), "({x}, {z}) covered twice");
                    area += 1;
                }
            }
        }
        assert_eq!(cover.bare, 0);
        assert_eq!(area, 1_344);
    }

    #[test]
    fn covers_overlapping_regions_once() {
        let at = |a: i32, b: i32, c: i32, d: i32| super::BoxLdu {
            min_x: a * 20,
            min_z: b * 20,
            max_x: c * 20,
            max_z: d * 20,
        };
        let plates = green_plates();
        let mut cover = super::TilingCover::default();
        cover.cover(
            &[at(0, 0, 40, 40), at(16, 8, 56, 48)],
            &[],
            &plates,
            TileSize {
                width: 32,
                depth: 32,
            },
            &[],
            1024,
        );
        let mut hits = std::collections::HashSet::new();
        for tile in &cover.tiles {
            let size = plates[tile.plate].size;
            let (ox, oz) = [(0, 0), (16, 8)][tile.region];
            for z in tile.z..tile.z + size.depth {
                for x in tile.x..tile.x + size.width {
                    assert!(hits.insert((ox + x, oz + z)), "({x}, {z}) covered twice");
                }
            }
        }
        assert!(cover.tiles.iter().any(|tile| tile.region == 1));
    }

    #[test]
    fn leaves_bare_only_a_strip_no_plate_fits() {
        let cover = covered(35, 32);
        assert_eq!(cover.bare, 3 * 32);
        assert_eq!(cover.tiles.len(), 1);
    }

    #[test]
    fn leaves_a_region_with_nothing_open_as_it_is() {
        let mut none = vec![false; 16];
        assert_eq!(tiles(&mut none, 4, &[SIXTEEN]), Some(Vec::new()));
    }

    fn tiles_by_first_open_cell(open: &[bool], width: usize, sizes: &[TileSize]) -> bool {
        let Some(first) = open.iter().position(|&open| open) else {
            return true;
        };
        sizes.iter().any(|size| {
            let mut left = open.to_vec();
            let (x, z) = (first % width, first / width);
            x + size.width <= width
                && z + size.depth <= open.len() / width
                && (0..size.width * size.depth).all(|cell| {
                    let at = first + cell % size.width + cell / size.width * width;
                    std::mem::replace(&mut left[at], false)
                })
                && tiles_by_first_open_cell(&left, width, sizes)
        })
    }

    #[test]
    fn tiles_every_small_region_that_can_be_tiled_and_refuses_every_other() {
        let size = |width, depth| TileSize { width, depth };
        let sets = [
            vec![size(2, 1)],
            vec![size(2, 1), size(1, 2)],
            vec![size(2, 2), size(3, 1), size(1, 3)],
            vec![size(3, 2), size(2, 1), size(1, 1)],
        ];
        for (width, depth) in [(1, 4), (3, 3), (4, 3), (3, 4), (4, 4)] {
            for region in 0u32..1 << (width * depth) {
                let open: Vec<bool> = (0..width * depth).map(|c| region >> c & 1 == 1).collect();
                for sizes in &sets {
                    let placed = tiles(&mut open.clone(), width, sizes);
                    assert_eq!(
                        placed.is_some(),
                        tiles_by_first_open_cell(&open, width, sizes)
                    );
                    if let Some(placed) = placed {
                        covers_exactly(&open, width, sizes, &placed);
                    }
                }
            }
        }
    }

    const PLATE: i32 = 640;

    fn plate(min_x: i32, min_z: i32) -> TileRect {
        TileRect {
            min_x,
            min_z,
            max_x: min_x + PLATE,
            max_z: min_z + PLATE,
        }
    }

    fn start(corner_x: i32, corner_z: i32, pitch_x: i32, pitch_z: i32) -> TileStart {
        TileStart {
            corner_x,
            corner_z,
            pitch_x,
            pitch_z,
        }
    }

    fn on(rect: TileRect, level: i32) -> TileNeighbour {
        TileNeighbour {
            rect,
            level,
            top: level + 1,
        }
    }

    fn align(start: TileStart, sweep: TileRect, rects: &[TileRect]) -> AlignedStart {
        let neighbours: Vec<TileNeighbour> = rects.iter().map(|&rect| on(rect, 0)).collect();
        align_to_neighbours(start, sweep, 0, &neighbours)
    }

    fn swept(start: TileStart) -> TileRect {
        TileRect {
            min_x: start.corner_x,
            min_z: start.corner_z,
            max_x: start.corner_x + 2 * start.pitch_x,
            max_z: start.corner_z + 2 * start.pitch_z,
        }
    }

    #[test]
    fn a_fill_beside_a_plate_butts_it_and_keeps_its_rows() {
        let beside = plate(-100, 60);
        let fill = start(beside.max_x + 140, beside.min_z + 100, PLATE, PLATE);
        assert_eq!(
            align(fill, swept(fill), &[beside]),
            AlignedStart {
                corner_x: beside.max_x,
                corner_z: beside.min_z,
                neighbour: Some(0),
            }
        );
        let before = start(beside.min_x - PLATE - 140, beside.min_z - 60, PLATE, PLATE);
        let away = TileRect {
            min_x: before.corner_x - PLATE,
            min_z: before.corner_z,
            max_x: before.corner_x + PLATE,
            max_z: before.corner_z + 2 * PLATE,
        };
        assert_eq!(
            align(before, away, &[beside]),
            AlignedStart {
                corner_x: beside.min_x - PLATE,
                corner_z: beside.min_z,
                neighbour: Some(0),
            }
        );
    }

    #[test]
    fn a_smaller_fill_continues_from_the_edge_it_faces() {
        let beside = TileRect {
            min_x: 0,
            min_z: 0,
            max_x: 330,
            max_z: 200,
        };
        let fill = start(400, 40, 80, 40);
        assert_eq!(
            align(fill, swept(fill), &[beside]),
            AlignedStart {
                corner_x: 410,
                corner_z: 40,
                neighbour: Some(0),
            }
        );
    }

    #[test]
    fn a_fill_aimed_a_stud_over_a_plates_edge_butts_it_and_keeps_its_rows() {
        let beside = plate(320, 320);
        for over in [20, 40] {
            let east = start(beside.max_x - over, beside.min_z + 20, PLATE, PLATE);
            assert_eq!(
                align(east, swept(east), &[beside]),
                AlignedStart {
                    corner_x: beside.max_x,
                    corner_z: beside.min_z,
                    neighbour: Some(0),
                }
            );
            let west = start(beside.min_x - PLATE + over, beside.min_z - 20, PLATE, PLATE);
            let away = TileRect {
                min_x: west.corner_x - PLATE,
                min_z: west.corner_z,
                max_x: west.corner_x + PLATE,
                max_z: west.corner_z + 2 * PLATE,
            };
            assert_eq!(
                align(west, away, &[beside]),
                AlignedStart {
                    corner_x: beside.min_x - PLATE,
                    corner_z: beside.min_z,
                    neighbour: Some(0),
                }
            );
        }
        let odd = TileRect {
            min_x: 0,
            min_z: 0,
            max_x: 330,
            max_z: 200,
        };
        let small = start(odd.max_x - 20, 20, 80, 40);
        assert_eq!(
            align(small, swept(small), &[odd]),
            AlignedStart {
                corner_x: odd.max_x,
                corner_z: 40,
                neighbour: Some(0),
            }
        );
        let on_it = start(beside.min_x + 100, beside.min_z + 20, PLATE, PLATE);
        assert_eq!(align(on_it, swept(on_it), &[beside]).neighbour, None);
    }

    #[test]
    fn a_fill_whose_ghost_rests_on_a_plates_edge_lines_up_with_that_plate() {
        let beside = plate(320, 320);
        let above = plate(beside.max_x + PLATE, beside.min_z + 100);
        let fill = start(beside.max_x - 20, beside.min_z + 20, PLATE, PLATE);
        let neighbours = [on(beside, 0), on(above, 1)];
        assert_eq!(
            align_to_neighbours(fill, swept(fill), 1, &neighbours),
            AlignedStart {
                corner_x: beside.max_x,
                corner_z: beside.min_z,
                neighbour: Some(0),
            }
        );
        let on_top = start(beside.min_x + 100, beside.min_z + 20, PLATE, PLATE);
        assert_eq!(
            align_to_neighbours(on_top, swept(on_top), 1, &[on(beside, 0)]).neighbour,
            None
        );
    }

    #[test]
    fn a_neighbour_the_drag_crosses_is_not_lined_up_with() {
        let fill = start(0, 0, PLATE, PLATE);
        let crossed = plate(PLATE + 100, 60);
        let beside = plate(-PLATE - 40, 100);
        assert_eq!(
            align(fill, swept(fill), &[crossed]),
            AlignedStart {
                corner_x: 0,
                corner_z: 0,
                neighbour: None,
            }
        );
        assert_eq!(
            align(fill, swept(fill), &[crossed, beside]),
            AlignedStart {
                corner_x: -40,
                corner_z: 100,
                neighbour: Some(1),
            }
        );
    }

    #[test]
    fn a_fill_with_nothing_beside_it_keeps_its_start() {
        let fill = start(0, 0, PLATE, PLATE);
        let far = plate(4 * PLATE, 0);
        assert_eq!(
            align(fill, swept(fill), &[far]),
            AlignedStart {
                corner_x: 0,
                corner_z: 0,
                neighbour: None,
            }
        );
    }

    #[test]
    fn an_edge_neighbour_wins_over_a_nearer_corner_one() {
        let corner = plate(PLATE + 20, PLATE + 20);
        let edge = plate(-PLATE - 100, 0);
        let fill = start(0, 0, PLATE, PLATE);
        assert_eq!(align(fill, swept(fill), &[corner, edge]).neighbour, Some(1));
    }
}
