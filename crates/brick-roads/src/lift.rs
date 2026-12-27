use brick_layout::tiling::{tile_exactly, OpenCells, PlacedTile, TileSize};
use brick_math::units::STUD_LDU;

use crate::surface::{cos_of, sin_of, QUARTER_TURNS};
use crate::tops::CellVolumes;

const STUD: f64 = STUD_LDU as f64;
const HALF_STUD: f64 = STUD / 2.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LiftVerdict {
    Apart,
    Covered,
    Exposed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Bounds {
    x0: i64,
    z0: i64,
    x1: i64,
    z1: i64,
    solid: bool,
}

impl Bounds {
    fn width(&self) -> i64 {
        self.x1 - self.x0 + 1
    }

    fn depth(&self) -> i64 {
        self.z1 - self.z0 + 1
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Shape {
    all: Bounds,
    lowest: Bounds,
    lowest_bottom: i32,
}

fn filled(cells: &CellVolumes, c: usize) -> bool {
    cells.top_ldu[c] > cells.bottom_ldu[c]
}

fn measure(cells: &CellVolumes, keep: impl Fn(usize) -> bool) -> Bounds {
    let (mut x0, mut z0, mut x1, mut z1) = (i64::MAX, i64::MAX, i64::MIN, i64::MIN);
    let mut count = 0i64;
    for c in 0..cells.cell_x.len() {
        if !keep(c) {
            continue;
        }
        let (x, z) = (i64::from(cells.cell_x[c]), i64::from(cells.cell_z[c]));
        x0 = x0.min(x);
        z0 = z0.min(z);
        x1 = x1.max(x);
        z1 = z1.max(z);
        count += 1;
    }
    if count == 0 {
        return Bounds {
            x0: 0,
            z0: 0,
            x1: -1,
            z1: 0,
            solid: false,
        };
    }
    Bounds {
        x0,
        z0,
        x1,
        z1,
        solid: count == (x1 - x0 + 1) * (z1 - z0 + 1),
    }
}

pub(crate) fn shape_of(cells: &CellVolumes) -> Shape {
    let all = measure(cells, |c| filled(cells, c));
    let lowest = (0..cells.cell_x.len())
        .filter(|&c| filled(cells, c))
        .map(|c| cells.bottom_ldu[c])
        .min();
    let lowest_bounds = measure(cells, |c| {
        filled(cells, c) && Some(cells.bottom_ldu[c]) == lowest
    });
    Shape {
        all,
        lowest: lowest_bounds,
        lowest_bottom: lowest.unwrap_or(0),
    }
}

#[derive(Clone, Copy)]
struct CellTurn {
    cos: f64,
    sin: f64,
    x: f64,
    z: f64,
}

impl CellTurn {
    fn at(x: i32, z: i32, rot: u32) -> CellTurn {
        let turn = if rot < u32::from(QUARTER_TURNS) {
            rot as u8
        } else {
            0
        };
        CellTurn {
            cos: cos_of(turn) as f64,
            sin: sin_of(turn) as f64,
            x: f64::from(x),
            z: f64::from(z),
        }
    }

    fn cell_x(&self, local_x: i64, local_z: i64) -> i64 {
        let cx = local_x as f64 * STUD + HALF_STUD;
        let cz = local_z as f64 * STUD + HALF_STUD;
        ((self.cos * cx + self.sin * cz + self.x) / STUD).floor() as i64
    }

    fn cell_z(&self, local_x: i64, local_z: i64) -> i64 {
        let cx = local_x as f64 * STUD + HALF_STUD;
        let cz = local_z as f64 * STUD + HALF_STUD;
        ((-self.sin * cx + self.cos * cz + self.z) / STUD).floor() as i64
    }

    fn bounds(&self, local: &Bounds) -> Bounds {
        let ax = self.cell_x(local.x0, local.z0);
        let az = self.cell_z(local.x0, local.z0);
        let bx = self.cell_x(local.x1, local.z1);
        let bz = self.cell_z(local.x1, local.z1);
        Bounds {
            x0: ax.min(bx),
            z0: az.min(bz),
            x1: ax.max(bx),
            z1: az.max(bz),
            solid: local.solid,
        }
    }
}

#[derive(Default)]
pub struct LiftCover {
    held: Bounds,
    mask: Vec<bool>,
    cells: Vec<(i64, i64)>,
    starts: Vec<usize>,
    bounds: Vec<Bounds>,
}

impl LiftCover {
    pub(crate) fn cover_with(
        &mut self,
        held: &CellVolumes,
        shape: &Shape,
        x: i32,
        z: i32,
        rot: u32,
    ) {
        let turn = CellTurn::at(x, z, rot);
        self.bounds.clear();
        self.cells.clear();
        self.starts.clear();
        self.starts.push(0);
        self.held = turn.bounds(&shape.lowest);
        let width = self.held.width();
        let depth = self.held.depth();
        if width <= 0 || self.held.solid {
            return;
        }
        let area = (width * depth) as usize;
        self.mask.clear();
        self.mask.resize(area, false);
        for c in 0..held.cell_x.len() {
            if !filled(held, c) || held.bottom_ldu[c] != shape.lowest_bottom {
                continue;
            }
            let (local_x, local_z) = (i64::from(held.cell_x[c]), i64::from(held.cell_z[c]));
            let i = turn.cell_x(local_x, local_z) - self.held.x0;
            let j = turn.cell_z(local_x, local_z) - self.held.z0;
            self.mask[(j * width + i) as usize] = true;
        }
    }

    pub(crate) fn add_footprint(
        &mut self,
        placed: &CellVolumes,
        shape: &Shape,
        x: i32,
        z: i32,
        rot: u32,
    ) -> usize {
        let turn = CellTurn::at(x, z, rot);
        let footprint = self.bounds.len();
        self.bounds.push(turn.bounds(&shape.all));
        if !shape.all.solid {
            for c in 0..placed.cell_x.len() {
                if !filled(placed, c) {
                    continue;
                }
                let (local_x, local_z) = (i64::from(placed.cell_x[c]), i64::from(placed.cell_z[c]));
                self.cells
                    .push((turn.cell_x(local_x, local_z), turn.cell_z(local_x, local_z)));
            }
        }
        self.starts.push(self.cells.len());
        footprint
    }

    pub fn verdict(&self, footprint: usize, dx_cells: i64, dz_cells: i64) -> LiftVerdict {
        let held = self.held;
        let bound = self.bounds[footprint];
        if held.width() <= 0 || bound.width() <= 0 {
            return LiftVerdict::Apart;
        }
        let (hx0, hz0) = (held.x0 + dx_cells, held.z0 + dz_cells);
        let (hx1, hz1) = (held.x1 + dx_cells, held.z1 + dz_cells);
        if bound.x1 < hx0 || bound.x0 > hx1 || bound.z1 < hz0 || bound.z0 > hz1 {
            return LiftVerdict::Apart;
        }
        let inside = bound.x0 >= hx0 && bound.x1 <= hx1 && bound.z0 >= hz0 && bound.z1 <= hz1;
        if bound.solid && held.solid {
            return if inside {
                LiftVerdict::Covered
            } else {
                LiftVerdict::Exposed
            };
        }
        let mut met = false;
        let mut missed = false;
        if bound.solid {
            for z in bound.z0..=bound.z1 {
                for x in bound.x0..=bound.x1 {
                    if self.under(x - dx_cells, z - dz_cells) {
                        met = true;
                    } else {
                        missed = true;
                    }
                    if met && missed {
                        return LiftVerdict::Exposed;
                    }
                }
            }
        } else {
            for &(x, z) in &self.cells[self.starts[footprint]..self.starts[footprint + 1]] {
                if self.under(x - dx_cells, z - dz_cells) {
                    met = true;
                } else {
                    missed = true;
                }
                if met && missed {
                    return LiftVerdict::Exposed;
                }
            }
        }
        if met {
            LiftVerdict::Covered
        } else {
            LiftVerdict::Apart
        }
    }

    fn under(&self, x: i64, z: i64) -> bool {
        let held = self.held;
        let (i, j) = (x - held.x0, z - held.z0);
        let width = held.width();
        if i < 0 || j < 0 || i >= width || j >= held.depth() {
            return false;
        }
        held.solid || self.mask[(j * width + i) as usize]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RefillTile {
    pub plate: usize,
    pub x: i32,
    pub z: i32,
    pub rot: u32,
}

type Layer = (i32, i32);

const REFILL_BUDGET: usize = 16_384;

#[derive(Clone, Copy)]
struct Laid {
    plate: usize,
    rot: u32,
    origin_x: i64,
    origin_z: i64,
    size: TileSize,
    layer: Layer,
}

fn off_grid(x: i32, z: i32) -> (i64, i64) {
    let (stud, half) = (i64::from(STUD_LDU), i64::from(STUD_LDU / 2));
    let past = |ldu: i32| (i64::from(ldu) + half).rem_euclid(stud) - half;
    (past(x), past(z))
}

#[derive(Default)]
pub struct LiftRefill {
    off_grid: (i64, i64),
    taken: Vec<(i64, i64)>,
    holes: Vec<(Bounds, Layer)>,
    laid: Vec<Laid>,
    sizes: Vec<TileSize>,
    kinds: Vec<usize>,
    open: Vec<bool>,
    placed: Vec<PlacedTile>,
    tiles: Vec<RefillTile>,
    budget: usize,
}

fn plate_layer(cells: &CellVolumes, shape: &Shape) -> Option<Layer> {
    if !shape.all.solid {
        return None;
    }
    let mut layer = None;
    for c in 0..cells.cell_x.len() {
        if !filled(cells, c) {
            continue;
        }
        let this = (cells.bottom_ldu[c], cells.top_ldu[c]);
        if *layer.get_or_insert(this) != this {
            return None;
        }
    }
    layer
}

impl LiftRefill {
    pub(crate) fn begin(&mut self, held: &CellVolumes, x: i32, z: i32, rot: u32) {
        let turn = CellTurn::at(x, z, rot);
        self.off_grid = off_grid(x, z);
        self.taken.clear();
        self.holes.clear();
        self.laid.clear();
        for c in 0..held.cell_x.len() {
            if filled(held, c) {
                let (local_x, local_z) = (i64::from(held.cell_x[c]), i64::from(held.cell_z[c]));
                self.taken
                    .push((turn.cell_x(local_x, local_z), turn.cell_z(local_x, local_z)));
            }
        }
    }

    pub(crate) fn hole(
        &mut self,
        cells: &CellVolumes,
        shape: &Shape,
        x: i32,
        z: i32,
        rot: u32,
    ) -> bool {
        if off_grid(x, z) != self.off_grid {
            return false;
        }
        let Some(layer) = plate_layer(cells, shape) else {
            return false;
        };
        self.holes
            .push((CellTurn::at(x, z, rot).bounds(&shape.all), layer));
        true
    }

    pub(crate) fn plate(&mut self, plate: usize, cells: &CellVolumes, shape: &Shape) {
        let Some(layer) = plate_layer(cells, shape) else {
            return;
        };
        let turns = if shape.all.width() == shape.all.depth() {
            1
        } else {
            2
        };
        for rot in 0..turns {
            let at = CellTurn::at(0, 0, rot).bounds(&shape.all);
            self.laid.push(Laid {
                plate,
                rot,
                origin_x: at.x0,
                origin_z: at.z0,
                size: TileSize {
                    width: at.width() as usize,
                    depth: at.depth() as usize,
                },
                layer,
            });
        }
    }

    pub(crate) fn search(&mut self, steps: &[(i64, i64)]) -> Option<usize> {
        brick_math::sort_by_key(&mut self.laid, |laid| {
            std::cmp::Reverse(laid.size.width * laid.size.depth)
        });
        self.budget = REFILL_BUDGET;
        steps.iter().position(|&(dx, dz)| self.tiles_at(dx, dz))
    }

    pub fn tiles(&self) -> &[RefillTile] {
        &self.tiles
    }

    fn tiles_at(&mut self, dx: i64, dz: i64) -> bool {
        self.tiles.clear();
        if self.holes.is_empty() {
            return false;
        }
        for h in 0..self.holes.len() {
            let (hole, layer) = self.holes[h];
            let width = hole.width() as usize;
            self.open.clear();
            self.open.resize(width * hole.depth() as usize, true);
            let mut met = false;
            for &(x, z) in &self.taken {
                let (x, z) = (x + dx, z + dz);
                if (hole.x0..=hole.x1).contains(&x) && (hole.z0..=hole.z1).contains(&z) {
                    self.open[(z - hole.z0) as usize * width + (x - hole.x0) as usize] = false;
                    met = true;
                }
            }
            if !met {
                return false;
            }
            self.sizes.clear();
            self.kinds.clear();
            for (k, laid) in self.laid.iter().enumerate() {
                if laid.layer == layer {
                    self.sizes.push(laid.size);
                    self.kinds.push(k);
                }
            }
            let mut open = OpenCells {
                open: &mut self.open,
                width,
                excluded: &[],
            };
            if !tile_exactly(&mut open, &self.sizes, &mut self.placed, &mut self.budget) {
                return false;
            }
            for tile in &self.placed {
                let laid = self.laid[self.kinds[tile.size]];
                let cell_x = hole.x0 + tile.x as i64;
                let cell_z = hole.z0 + tile.z as i64;
                self.tiles.push(RefillTile {
                    plate: laid.plate,
                    x: ((cell_x - laid.origin_x) * STUD_LDU as i64 + self.off_grid.0) as i32,
                    z: ((cell_z - laid.origin_z) * STUD_LDU as i64 + self.off_grid.1) as i32,
                    rot: laid.rot,
                });
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::{shape_of, LiftCover, LiftVerdict, RefillTile};
    use crate::tops::CellVolumes;
    use crate::world::{Footprint, RoadWorld};

    fn cells(at: &[(i32, i32)], bottom: i32, top: i32) -> CellVolumes {
        CellVolumes {
            cell_x: at.iter().map(|&(x, _)| x).collect(),
            cell_z: at.iter().map(|&(_, z)| z).collect(),
            bottom_ldu: vec![bottom; at.len()],
            top_ldu: vec![top; at.len()],
        }
    }

    fn square(side: i32) -> Vec<(i32, i32)> {
        (0..side)
            .flat_map(|x| (0..side).map(move |z| (x, z)))
            .collect()
    }

    fn verdict(held: &CellVolumes, placed: &CellVolumes, offset: (i64, i64)) -> LiftVerdict {
        let mut cover = LiftCover::default();
        cover.cover_with(held, &shape_of(held), 0, 0, 0);
        let footprint = cover.add_footprint(placed, &shape_of(placed), 0, 0, 0);
        cover.verdict(footprint, offset.0, offset.1)
    }

    #[test]
    fn covers_a_plate_whose_cells_all_lie_under_the_held_models_lowest_cells_and_exposes_one_it_only_partly_covers(
    ) {
        let held = cells(&square(4), 0, 24);
        let plate = cells(&square(2), 0, 8);
        assert_eq!(verdict(&held, &plate, (0, 0)), LiftVerdict::Covered);
        assert_eq!(verdict(&held, &plate, (-2, -2)), LiftVerdict::Covered);
        assert_eq!(verdict(&held, &plate, (1, 0)), LiftVerdict::Exposed);
        assert_eq!(verdict(&held, &plate, (-3, 0)), LiftVerdict::Exposed);
        assert_eq!(verdict(&held, &plate, (2, 0)), LiftVerdict::Apart);
    }

    #[test]
    fn reads_only_the_held_models_lowest_cells_so_a_plate_under_its_raised_wing_is_exposed() {
        let mut wing = square(4);
        wing.retain(|&(x, _)| x < 2);
        let mut held = cells(&wing, 0, 24);
        let raised: Vec<(i32, i32)> = square(4).into_iter().filter(|&(x, _)| x >= 2).collect();
        held.cell_x.extend(raised.iter().map(|&(x, _)| x));
        held.cell_z.extend(raised.iter().map(|&(_, z)| z));
        held.bottom_ldu.extend(std::iter::repeat_n(8, raised.len()));
        held.top_ldu.extend(std::iter::repeat_n(24, raised.len()));
        let plate = cells(&square(2), 0, 8);
        assert_eq!(verdict(&held, &plate, (0, 0)), LiftVerdict::Covered);
        assert_eq!(verdict(&held, &plate, (1, 0)), LiftVerdict::Exposed);
        assert_eq!(verdict(&held, &plate, (2, 0)), LiftVerdict::Apart);
    }

    #[test]
    fn judges_an_ell_shaped_footprint_by_its_own_cells_not_its_bounds() {
        let held = cells(&square(2), 0, 24);
        let ell = cells(&[(0, 0), (1, 0), (0, 1)], 0, 8);
        assert_eq!(verdict(&held, &ell, (0, 0)), LiftVerdict::Covered);
        let corner = cells(&[(1, 1)], 0, 8);
        let mut notch = cells(&square(3), 0, 24);
        notch.top_ldu[4] = 0;
        assert_eq!(verdict(&notch, &corner, (0, 0)), LiftVerdict::Apart);
    }

    fn rect(width: i32, depth: i32) -> Vec<(i32, i32)> {
        (0..width)
            .flat_map(|x| (0..depth).map(move |z| (x, z)))
            .collect()
    }

    const HELD: u64 = 1;
    const TABLE_PLATE: u64 = 2;
    const QUARTER_PLATE: u64 = 3;
    const HALF_PLATE: u64 = 4;
    const THICK_QUARTER: u64 = 5;
    const STUD: i32 = 20;

    fn world(held: &[(i32, i32)]) -> RoadWorld {
        let mut world = RoadWorld::new();
        let plate = |at: &[(i32, i32)]| cells(at, 0, 8);
        world.cells(HELD, cells(held, 0, 48)).unwrap();
        world.cells(TABLE_PLATE, plate(&square(32))).unwrap();
        world.cells(QUARTER_PLATE, plate(&square(16))).unwrap();
        world.cells(HALF_PLATE, plate(&rect(16, 32))).unwrap();
        world
            .cells(THICK_QUARTER, cells(&square(16), 0, 24))
            .unwrap();
        world
    }

    fn at(cells: u64, x: i32, z: i32) -> Footprint {
        Footprint {
            cells,
            x,
            z,
            rot: 0,
        }
    }

    fn near(reach: i64) -> Vec<(i64, i64)> {
        let mut steps: Vec<(i64, i64)> = (-reach..=reach)
            .flat_map(|dx| (-reach..=reach).map(move |dz| (dx, dz)))
            .collect();
        steps.sort_by_key(|&(dx, dz)| dx * dx + dz * dz);
        steps
    }

    fn refill(
        world: &mut RoadWorld,
        held: &Footprint,
        lifted: &[Footprint],
        plates: &[u64],
        steps: &[(i64, i64)],
    ) -> Option<(usize, Vec<RefillTile>)> {
        world
            .lift_refill(held, lifted, plates, steps)
            .unwrap()
            .map(|(step, tiles)| (step, tiles.to_vec()))
    }

    #[test]
    fn lays_three_quarter_plates_around_a_quarter_sized_model_in_a_corner_of_the_plate_it_replaces()
    {
        let mut world = world(&square(16));
        let plates = [TABLE_PLATE, THICK_QUARTER, QUARTER_PLATE];
        let laid = refill(
            &mut world,
            &at(HELD, 0, 0),
            &[at(TABLE_PLATE, 0, 0)],
            &plates,
            &[(0, 0)],
        );
        let quarter = |x: i32, z: i32| RefillTile {
            plate: 2,
            x: x * STUD,
            z: z * STUD,
            rot: 0,
        };
        assert_eq!(
            laid,
            Some((0, vec![quarter(16, 0), quarter(0, 16), quarter(16, 16)]))
        );
    }

    #[test]
    fn lays_plates_where_a_plate_half_a_stud_off_the_grid_stood_and_none_beside_a_model_on_the_grid(
    ) {
        let mut world = world(&square(16));
        let lifted = [at(TABLE_PLATE, 10, -5)];
        let plates = [QUARTER_PLATE];
        let steps = [(0, 0)];
        let mut laid = |held| refill(&mut world, &held, &lifted, &plates, &steps);
        let quarter = |x: i32, z: i32| RefillTile {
            plate: 0,
            x: x * STUD + 10,
            z: z * STUD - 5,
            rot: 0,
        };
        assert_eq!(
            laid(at(HELD, 10, -5)),
            Some((0, vec![quarter(16, 0), quarter(0, 16), quarter(16, 16)]))
        );
        assert_eq!(laid(at(HELD, 20, 0)), None);
    }

    #[test]
    fn finds_the_nearest_step_that_leaves_a_refillable_hole_when_a_centred_model_leaves_a_ring() {
        let mut world = world(&square(16));
        let lifted = [at(TABLE_PLATE, 0, 0)];
        let plates = [QUARTER_PLATE];
        let centred = at(HELD, 8 * STUD, 8 * STUD);
        assert_eq!(
            refill(&mut world, &centred, &lifted, &plates, &[(0, 0)]),
            None
        );
        let steps = near(8);
        let (step, tiles) = refill(&mut world, &centred, &lifted, &plates, &steps).unwrap();
        let (dx, dz) = steps[step];
        assert_eq!((dx.abs(), dz.abs(), tiles.len()), (8, 8, 3));
    }

    #[test]
    fn refills_each_half_a_module_across_two_plates_leaves_with_one_half_plate_each() {
        let mut world = world(&square(32));
        let lifted = [at(TABLE_PLATE, 0, 0), at(TABLE_PLATE, 32 * STUD, 0)];
        let plates = [TABLE_PLATE, HALF_PLATE, QUARTER_PLATE];
        let laid = refill(
            &mut world,
            &at(HELD, 16 * STUD, 0),
            &lifted,
            &plates,
            &[(0, 0)],
        );
        let half = |x: i32| RefillTile {
            plate: 1,
            x: x * STUD,
            z: 0,
            rot: 0,
        };
        assert_eq!(laid, Some((0, vec![half(0), half(48)])));
    }

    #[test]
    fn refills_nothing_under_a_lifted_model_that_is_not_one_flat_rectangle_or_a_step_the_model_leaves_a_plate_at(
    ) {
        let mut world = world(&square(16));
        let mut notched = cells(&square(32), 0, 8);
        notched.top_ldu[0] = 16;
        world.cells(9, notched).unwrap();
        let plates = [QUARTER_PLATE];
        let held = at(HELD, 0, 0);
        assert_eq!(
            refill(&mut world, &held, &[at(9, 0, 0)], &plates, &[(0, 0)]),
            None
        );
        let lifted = [at(TABLE_PLATE, 0, 0)];
        assert_eq!(
            refill(&mut world, &held, &lifted, &plates, &[(32, 0)]),
            None
        );
    }
}
