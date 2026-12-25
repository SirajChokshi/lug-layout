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
}

impl OpenCells<'_> {
    fn depth(&self) -> usize {
        self.open.len() / self.width.max(1)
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
    runs_fit(cells, sizes) && fill_from(cells, 0, sizes, placed, budget)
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
    from: usize,
    sizes: &[TileSize],
    placed: &mut Vec<PlacedTile>,
    budget: &mut usize,
) -> bool {
    let Some(first) = cells.open[from..].iter().position(|&open| open) else {
        return true;
    };
    let first = from + first;
    let (x, z) = (first % cells.width, first / cells.width);
    for (index, &size) in sizes.iter().enumerate() {
        if *budget == 0 {
            return false;
        }
        if !cells.fits(x, z, size) {
            continue;
        }
        *budget -= 1;
        cells.set(x, z, size, false);
        placed.push(PlacedTile { x, z, size: index });
        if fill_from(cells, first, sizes, placed, budget) {
            return true;
        }
        placed.pop();
        cells.set(x, z, size, true);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{tile_exactly, OpenCells, PlacedTile, TileSize};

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
        let mut region = OpenCells { open, width };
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
    fn refuses_a_ring_no_size_fits_and_an_odd_cell_left_over() {
        let ring = plate_without(32, (8, 8, 24, 24));
        assert_eq!(tiles(&mut ring.clone(), 32, &[SIXTEEN, LONG, DEEP]), None);
        let mut odd = plate_without(32, (0, 0, 16, 17));
        assert_eq!(tiles(&mut odd, 32, &[SIXTEEN]), None);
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
}
