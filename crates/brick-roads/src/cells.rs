use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::units::{SIXTEENTHS_PER_LDU, STUD_LDU};

use crate::surface::{SurfaceCells, NO_STUD, NO_TOP};

const SIXTEENTHS: f64 = SIXTEENTHS_PER_LDU as f64;
const CELL: f64 = STUD_LDU as f64 * SIXTEENTHS;
const HALF_CELL: f64 = CELL / 2.0;
const IDENTIFIED: f64 = IDENTIFY_ACCEPTED_LDU * SIXTEENTHS;
const OWN_TOP_ONLY: u8 = 1;
const SHARED_TOP: u8 = 2;
const X_COLUMN: usize = 0;
const Y_COLUMN: usize = 1;
const Z_COLUMN: usize = 2;
const TRANSLATION: usize = 3;

pub const TRANSFORM_FLOATS: usize = 12;
pub const CELL_NONE: u8 = 0;
pub const CELL_FLAT: u8 = 1;
pub const CELL_POCKET: u8 = 2;

pub type Transform = [f64; TRANSFORM_FLOATS];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CellGrid {
    pub min_x: f64,
    pub min_z: f64,
    pub columns: usize,
    pub rows: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TopCells {
    pub top: i32,
    pub origin: [i32; 2],
    pub columns: usize,
    pub rows: usize,
    pub cells: Vec<u8>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PartBox {
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
    pub max_y: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PartTop {
    pub surface: Option<TopCells>,
    pub studs: Vec<Transform>,
    pub bounds: PartBox,
}

const UPRIGHT: Transform = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn road_when_upright(part: &PartTop) -> bool {
    let Some(surface) = &part.surface else {
        return false;
    };
    let grid = CellGrid {
        min_x: f64::from(surface.origin[0]) / SIXTEENTHS,
        min_z: f64::from(surface.origin[1]) / SIXTEENTHS,
        columns: surface.columns,
        rows: surface.rows,
    };
    let PartBox {
        min_x,
        min_z,
        max_x,
        max_z,
        max_y,
    } = part.bounds;
    let alone = PartInstance {
        part: 0,
        transform: UPRIGHT,
        min_x,
        min_z,
        max_x,
        max_z,
        max_y,
    };
    let Some(mut builder) = Builder::new(grid, 1) else {
        return false;
    };
    builder.claim_by_boxes(&[alone], &[]);
    builder.read_top_surface(0, &UPRIGHT, surface);
    builder.read_studs(0, &UPRIGHT, part);
    builder.surface().is_some()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PartInstance {
    pub part: usize,
    pub transform: Transform,
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
    pub max_y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Axis {
    PosX,
    NegX,
    PosY,
    NegY,
    PosZ,
    NegZ,
}

impl Axis {
    fn horizontal(self) -> bool {
        !matches!(self, Axis::PosY | Axis::NegY)
    }

    fn along_x(self) -> bool {
        matches!(self, Axis::PosX | Axis::NegX)
    }
}

fn round_half_up(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn identified_sixteenths(ldu: f64) -> Option<i32> {
    let sixteenths = ldu * SIXTEENTHS;
    let whole = round_half_up(sixteenths);
    ((sixteenths - whole).abs() <= IDENTIFIED).then_some(whole as i32)
}

fn edge_sixteenths(ldu: f64, outward: f64) -> f64 {
    match identified_sixteenths(ldu) {
        Some(identified) => f64::from(identified),
        None if outward < 0.0 => (ldu * SIXTEENTHS).floor(),
        None => (ldu * SIXTEENTHS).ceil(),
    }
}

fn turned(t: &Transform, column: usize, x: f64, y: f64, z: f64) -> f64 {
    t[column * 4] * x + t[column * 4 + 1] * y + t[column * 4 + 2] * z
}

fn moved(t: &Transform, row: usize, x: f64, y: f64, z: f64) -> f64 {
    turned(t, row, x, y, z) + t[row * 4 + TRANSLATION]
}

fn identified_axis(x: f64, y: f64, z: f64) -> Option<Axis> {
    let (ux, uy, uz) = (round_half_up(x), round_half_up(y), round_half_up(z));
    let unit = ux.abs() + uy.abs() + uz.abs() == 1.0;
    let close = (x - ux).abs() <= IDENTIFY_ACCEPTED_LDU
        && (y - uy).abs() <= IDENTIFY_ACCEPTED_LDU
        && (z - uz).abs() <= IDENTIFY_ACCEPTED_LDU;
    if !unit || !close {
        return None;
    }
    Some(match (ux as i32, uy as i32, uz as i32) {
        (1, _, _) => Axis::PosX,
        (-1, _, _) => Axis::NegX,
        (_, 1, _) => Axis::PosY,
        (_, -1, _) => Axis::NegY,
        (_, _, 1) => Axis::PosZ,
        _ => Axis::NegZ,
    })
}

fn direction(t: &Transform, x: f64, y: f64, z: f64) -> Option<Axis> {
    identified_axis(
        turned(t, X_COLUMN, x, y, z),
        turned(t, Y_COLUMN, x, y, z),
        turned(t, Z_COLUMN, x, y, z),
    )
}

fn column_direction(t: &Transform, m: &Transform, column: usize) -> Option<Axis> {
    let (x, y, z) = (m[column], m[column + 4], m[column + 8]);
    let length = (x * x + y * y + z * z).sqrt();
    if length == 0.0 {
        return None;
    }
    direction(t, x / length, y / length, z / length)
}

fn upright_on_lattice(t: &Transform) -> bool {
    if direction(t, 0.0, 1.0, 0.0) != Some(Axis::PosY) {
        return false;
    }
    match (direction(t, 1.0, 0.0, 0.0), direction(t, 0.0, 0.0, 1.0)) {
        (Some(x), Some(z)) => x.horizontal() && z.horizontal() && x.along_x() != z.along_x(),
        _ => false,
    }
}

fn identified_point(t: &Transform, x: f64, y: f64, z: f64) -> Option<[i32; 3]> {
    let raw = [
        moved(t, X_COLUMN, x, y, z) * SIXTEENTHS,
        moved(t, Y_COLUMN, x, y, z) * SIXTEENTHS,
        moved(t, Z_COLUMN, x, y, z) * SIXTEENTHS,
    ];
    let whole = raw.map(round_half_up);
    let residual = raw
        .iter()
        .zip(whole.iter())
        .map(|(r, w)| (r - w).abs())
        .fold(0.0, f64::max)
        / SIXTEENTHS;
    (residual <= IDENTIFY_ACCEPTED_LDU).then(|| whole.map(|w| w as i32))
}

fn identified_height(t: &Transform, x: f64, y: f64, z: f64) -> Option<i32> {
    let raw = moved(t, Y_COLUMN, x, y, z) * SIXTEENTHS;
    let whole = round_half_up(raw);
    ((raw - whole).abs() / SIXTEENTHS <= IDENTIFY_ACCEPTED_LDU).then_some(whole as i32)
}

#[derive(Clone, Copy)]
struct AngledPlane {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    origin_x: f64,
    origin_z: f64,
}

impl AngledPlane {
    fn of(t: &Transform, y: f64) -> Option<AngledPlane> {
        if direction(t, 0.0, 1.0, 0.0) != Some(Axis::PosY) || upright_on_lattice(t) {
            return None;
        }
        let (a, b, c, d) = (t[0], t[2], t[8], t[10]);
        let det = a * d - b * c;
        if det == 0.0 || !det.is_finite() {
            return None;
        }
        Some(AngledPlane {
            a: d / det,
            b: -b / det,
            c: -c / det,
            d: a / det,
            origin_x: moved(t, X_COLUMN, 0.0, y, 0.0),
            origin_z: moved(t, Z_COLUMN, 0.0, y, 0.0),
        })
    }

    fn local(&self, x: f64, z: f64) -> [f64; 2] {
        let (dx, dz) = (x - self.origin_x, z - self.origin_z);
        [self.a * dx + self.b * dz, self.c * dx + self.d * dz]
    }
}

fn local_cell(surface: &TopCells, [x, z]: [f64; 2]) -> Option<usize> {
    let index = |value: f64, origin: i32, count: usize| -> Option<usize> {
        let offset = value * SIXTEENTHS - f64::from(origin);
        if count == 0 || !(offset >= -IDENTIFIED && offset <= count as f64 * CELL + IDENTIFIED) {
            return None;
        }
        let nearest = round_half_up(offset / CELL);
        let index = if (offset - nearest * CELL).abs() <= IDENTIFIED {
            nearest
        } else {
            (offset / CELL).floor()
        };
        Some((index.max(0.0) as usize).min(count - 1))
    };
    let column = index(x, surface.origin[0], surface.columns)?;
    let row = index(z, surface.origin[1], surface.rows)?;
    Some(row * surface.columns + column)
}

fn part_plane(instance: &PartInstance, part: &PartTop) -> Option<AngledPlane> {
    let y = part.surface.as_ref().map_or(part.bounds.max_y, |surface| {
        f64::from(surface.top) / SIXTEENTHS
    });
    AngledPlane::of(&instance.transform, y)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    NotRoad,
    FlatTop,
    Pocket,
}

struct Builder {
    origin_x: f64,
    origin_z: f64,
    columns: usize,
    rows: usize,
    top: Vec<i32>,
    stud: Vec<i32>,
    kind: Vec<Kind>,
    covered: Vec<u8>,
    below: Vec<i32>,
    reaching_top: Vec<u8>,
    instance_top: Vec<i32>,
}

fn first_cell(low: f64) -> f64 {
    ((low - HALF_CELL) / CELL).ceil()
}

fn last_cell(high: f64) -> f64 {
    ((high - HALF_CELL) / CELL).floor()
}

impl Builder {
    fn new(grid: CellGrid, instances: usize) -> Option<Builder> {
        let cells = grid.columns.checked_mul(grid.rows)?;
        Some(Builder {
            origin_x: grid.min_x * SIXTEENTHS,
            origin_z: grid.min_z * SIXTEENTHS,
            columns: grid.columns,
            rows: grid.rows,
            top: vec![NO_TOP; cells],
            stud: vec![NO_STUD; cells],
            kind: vec![Kind::NotRoad; cells],
            covered: vec![0; cells],
            below: vec![NO_TOP; cells],
            reaching_top: vec![0; cells],
            instance_top: vec![NO_TOP; instances],
        })
    }

    fn cells_under(&self, instance: &PartInstance) -> impl Iterator<Item = usize> {
        let min_x = edge_sixteenths(instance.min_x, -1.0) - self.origin_x;
        let max_x = edge_sixteenths(instance.max_x, 1.0) - self.origin_x;
        let min_z = edge_sixteenths(instance.min_z, -1.0) - self.origin_z;
        let max_z = edge_sixteenths(instance.max_z, 1.0) - self.origin_z;
        let from_column = first_cell(min_x).max(0.0);
        let to_column = last_cell(max_x).min(self.columns as f64 - 1.0);
        let from_row = first_cell(min_z).max(0.0);
        let to_row = last_cell(max_z).min(self.rows as f64 - 1.0);
        let span = |from: f64, to: f64| {
            if from <= to {
                from as usize..to as usize + 1
            } else {
                0..0
            }
        };
        let columns = span(from_column, to_column);
        let width = self.columns;
        span(from_row, to_row).flat_map(move |row| columns.clone().map(move |c| row * width + c))
    }

    fn centre(&self, cell: usize) -> [f64; 2] {
        let column = cell % self.columns;
        let row = cell / self.columns;
        [
            (self.origin_x + column as f64 * CELL + HALF_CELL) / SIXTEENTHS,
            (self.origin_z + row as f64 * CELL + HALF_CELL) / SIXTEENTHS,
        ]
    }

    fn angled_cells(
        &self,
        instance: &PartInstance,
        part: &PartTop,
        plane: &AngledPlane,
    ) -> Vec<usize> {
        let t = &instance.transform;
        let b = &part.bounds;
        let y = part
            .surface
            .as_ref()
            .map_or(b.max_y, |surface| f64::from(surface.top) / SIXTEENTHS);
        let mut bounds = PartInstance {
            min_x: f64::INFINITY,
            min_z: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_z: f64::NEG_INFINITY,
            ..*instance
        };
        for x in [b.min_x, b.max_x] {
            for z in [b.min_z, b.max_z] {
                let wx = moved(t, X_COLUMN, x, y, z);
                let wz = moved(t, Z_COLUMN, x, y, z);
                bounds.min_x = bounds.min_x.min(wx);
                bounds.max_x = bounds.max_x.max(wx);
                bounds.min_z = bounds.min_z.min(wz);
                bounds.max_z = bounds.max_z.max(wz);
            }
        }
        self.cells_under(&bounds)
            .filter(|&cell| {
                let [x, z] = self.centre(cell);
                let [lx, lz] = plane.local(x, z);
                lx >= b.min_x - IDENTIFY_ACCEPTED_LDU
                    && lx <= b.max_x + IDENTIFY_ACCEPTED_LDU
                    && lz >= b.min_z - IDENTIFY_ACCEPTED_LDU
                    && lz <= b.max_z + IDENTIFY_ACCEPTED_LDU
            })
            .collect()
    }

    fn instance_cells(&self, instance: &PartInstance, part: Option<&PartTop>) -> Vec<usize> {
        if let Some(part) = part {
            if let Some(plane) = part_plane(instance, part) {
                return self.angled_cells(instance, part, &plane);
            }
        }
        self.cells_under(instance).collect()
    }

    fn claim_by_boxes(&mut self, instances: &[PartInstance], parts: &[PartTop]) {
        let mut highest = vec![f64::NEG_INFINITY; self.top.len()];
        for (i, instance) in instances.iter().enumerate() {
            self.instance_top[i] = identified_sixteenths(instance.max_y).unwrap_or(NO_TOP);
            let cells = self.instance_cells(instance, parts.get(instance.part));
            for cell in cells {
                self.covered[cell] = 1;
                highest[cell] = highest[cell].max(instance.max_y);
            }
        }
        for (cell, &high) in highest.iter().enumerate() {
            if self.covered[cell] == 1 {
                self.top[cell] = identified_sixteenths(high).unwrap_or(NO_TOP);
            }
        }
        for (i, instance) in instances.iter().enumerate() {
            let identified = self.instance_top[i];
            let reach = if identified == NO_TOP {
                (instance.max_y * SIXTEENTHS).ceil()
            } else {
                f64::from(identified)
            };
            let cells = self.instance_cells(instance, parts.get(instance.part));
            for cell in cells {
                let cell_top = self.top[cell];
                if cell_top == NO_TOP {
                    continue;
                }
                if reach < f64::from(cell_top) {
                    self.below[cell] = f64::from(self.below[cell]).max(reach) as i32;
                } else {
                    self.reaching_top[cell] = SHARED_TOP.min(self.reaching_top[cell] + 1);
                }
            }
        }
    }

    fn cell_at(&self, x: i32, z: i32) -> Option<usize> {
        let column = (f64::from(x) - self.origin_x - HALF_CELL) / CELL;
        let row = (f64::from(z) - self.origin_z - HALF_CELL) / CELL;
        if column.fract() != 0.0 || row.fract() != 0.0 {
            return None;
        }
        if column < 0.0 || row < 0.0 || column >= self.columns as f64 || row >= self.rows as f64 {
            return None;
        }
        Some(row as usize * self.columns + column as usize)
    }

    fn read_top_surface(&mut self, index: usize, t: &Transform, surface: &TopCells) {
        if !upright_on_lattice(t) {
            return;
        }
        let instance_top = self.instance_top[index];
        if instance_top == NO_TOP {
            return;
        }
        let y = f64::from(surface.top) / SIXTEENTHS;
        for row in 0..surface.rows {
            for column in 0..surface.columns {
                let code = surface.cells[row * surface.columns + column];
                if code != CELL_FLAT && code != CELL_POCKET {
                    continue;
                }
                let x =
                    (f64::from(surface.origin[0]) + column as f64 * CELL + HALF_CELL) / SIXTEENTHS;
                let z = (f64::from(surface.origin[1]) + row as f64 * CELL + HALF_CELL) / SIXTEENTHS;
                let Some([wx, wy, wz]) = identified_point(t, x, y, z) else {
                    continue;
                };
                let Some(cell) = self.cell_at(wx, wz) else {
                    continue;
                };
                if wy != instance_top || wy != self.top[cell] {
                    continue;
                }
                if code == CELL_FLAT {
                    self.kind[cell] = Kind::FlatTop;
                } else if self.kind[cell] != Kind::FlatTop {
                    self.kind[cell] = Kind::Pocket;
                }
            }
        }
    }

    fn read_angled_top(&mut self, index: usize, instance: &PartInstance, part: &PartTop) {
        let Some(surface) = &part.surface else {
            return;
        };
        let Some(plane) = part_plane(instance, part) else {
            return;
        };
        let y = f64::from(surface.top) / SIXTEENTHS;
        let Some(height) = identified_height(&instance.transform, 0.0, y, 0.0) else {
            return;
        };
        if height != self.instance_top[index] {
            return;
        }
        for cell in self.angled_cells(instance, part, &plane) {
            if self.top[cell] != height {
                continue;
            }
            let Some(local) = local_cell(
                surface,
                plane.local(self.centre(cell)[0], self.centre(cell)[1]),
            ) else {
                continue;
            };
            match surface.cells.get(local).copied() {
                Some(CELL_FLAT) => self.kind[cell] = Kind::FlatTop,
                Some(CELL_POCKET) if self.kind[cell] != Kind::FlatTop => {
                    self.kind[cell] = Kind::Pocket;
                }
                _ => {}
            }
        }
    }

    fn near_cells(&self, x: f64, z: f64, reach: f64) -> Vec<(usize, f64, f64)> {
        let near_column = ((x - self.origin_x) / CELL).floor();
        let near_row = ((z - self.origin_z) / CELL).floor();
        let mut near = Vec::new();
        let last_row = (near_row + 1.0).min(self.rows as f64 - 1.0);
        let last_column = (near_column + 1.0).min(self.columns as f64 - 1.0);
        let mut row = (near_row - 1.0).max(0.0);
        while row <= last_row {
            let mut column = (near_column - 1.0).max(0.0);
            while column <= last_column {
                let dx = x - (self.origin_x + column * CELL + HALF_CELL);
                let dz = z - (self.origin_z + row * CELL + HALF_CELL);
                if dx.abs() < reach && dz.abs() < reach {
                    near.push((row as usize * self.columns + column as usize, dx, dz));
                }
                column += 1.0;
            }
            row += 1.0;
        }
        near
    }

    fn place_stud(&mut self, instance_top: i32, [x, y, z]: [i32; 3]) {
        for (cell, dx, dz) in self.near_cells(f64::from(x), f64::from(z), CELL) {
            let top = self.top[cell];
            if top == NO_TOP {
                continue;
            }
            let centred = dx == 0.0 && dz == 0.0;
            if y == top {
                self.kind[cell] = Kind::NotRoad;
                if centred {
                    self.stud[cell] = top;
                }
                continue;
            }
            let sunk = centred
                && y < top
                && instance_top == top
                && self.kind[cell] == Kind::Pocket
                && self.reaching_top[cell] == OWN_TOP_ONLY
                && self.below[cell] <= y;
            if sunk {
                self.stud[cell] = self.stud[cell].max(y);
            }
        }
    }

    fn block_around(&mut self, t: &Transform, sx: f64, sy: f64, sz: f64) {
        let x = moved(t, X_COLUMN, sx, sy, sz);
        let y = moved(t, Y_COLUMN, sx, sy, sz);
        let z = moved(t, Z_COLUMN, sx, sy, sz);
        let height = identified_height(t, sx, sy, sz);
        for (cell, _, _) in self.near_cells(x * SIXTEENTHS, z * SIXTEENTHS, CELL + IDENTIFIED) {
            let top = self.top[cell];
            if top == NO_TOP {
                continue;
            }
            let at_top = match height {
                None => (y * SIXTEENTHS - f64::from(top)).abs() <= IDENTIFIED,
                Some(height) => height == top,
            };
            if at_top {
                self.kind[cell] = Kind::NotRoad;
            }
        }
    }

    fn read_angled_stud(&mut self, index: usize, t: &Transform, part: &PartTop, m: &Transform) {
        let (sx, sy, sz) = (m[TRANSLATION], m[4 + TRANSLATION], m[8 + TRANSLATION]);
        let Some(surface) = &part.surface else {
            self.read_stud(index, t, m);
            return;
        };
        let top_y = f64::from(surface.top) / SIXTEENTHS;
        let Some(plane) = AngledPlane::of(t, top_y) else {
            self.read_stud(index, t, m);
            return;
        };
        let Some(y) = identified_height(t, sx, sy, sz) else {
            self.block_around(t, sx, sy, sz);
            return;
        };
        let stud_x = moved(t, X_COLUMN, sx, top_y, sz) * SIXTEENTHS;
        let stud_z = moved(t, Z_COLUMN, sx, top_y, sz) * SIXTEENTHS;
        let reach_x = (t[0].abs() + t[2].abs()) * (CELL + HALF_CELL) + IDENTIFIED;
        let reach_z = (t[8].abs() + t[10].abs()) * (CELL + HALF_CELL) + IDENTIFIED;
        let range = |centre: f64, reach: f64, origin: f64, count: usize| {
            let from = ((centre - reach - origin - HALF_CELL) / CELL)
                .ceil()
                .max(0.0);
            let to = ((centre + reach - origin - HALF_CELL) / CELL)
                .floor()
                .min(count as f64 - 1.0);
            if from <= to {
                from as usize..to as usize + 1
            } else {
                0..0
            }
        };
        let columns = range(stud_x, reach_x, self.origin_x, self.columns);
        let rows = range(stud_z, reach_z, self.origin_z, self.rows);
        let stud_cell = local_cell(surface, [sx, sz]);
        let recessed_here = stud_cell.filter(|&cell| {
            let column = cell % surface.columns;
            let row = cell / surface.columns;
            let cx = f64::from(surface.origin[0]) + column as f64 * CELL + HALF_CELL;
            let cz = f64::from(surface.origin[1]) + row as f64 * CELL + HALF_CELL;
            surface.cells[cell] == CELL_POCKET
                && (sx * SIXTEENTHS - cx).abs() <= IDENTIFIED
                && (sz * SIXTEENTHS - cz).abs() <= IDENTIFIED
        });
        for row in rows {
            for column in columns.clone() {
                let cell = row * self.columns + column;
                let top = self.top[cell];
                if top == NO_TOP {
                    continue;
                }
                let [wx, wz] = self.centre(cell);
                let local = plane.local(wx, wz);
                let own = local_cell(surface, local);
                let [px, pz] = own.map_or(local, |own| {
                    [
                        (f64::from(surface.origin[0])
                            + (own % surface.columns) as f64 * CELL
                            + HALF_CELL)
                            / SIXTEENTHS,
                        (f64::from(surface.origin[1])
                            + (own / surface.columns) as f64 * CELL
                            + HALF_CELL)
                            / SIXTEENTHS,
                    ]
                });
                let dx = (sx - px).abs() * SIXTEENTHS;
                let dz = (sz - pz).abs() * SIXTEENTHS;
                if y == top {
                    if dx < CELL - IDENTIFIED && dz < CELL - IDENTIFIED {
                        self.kind[cell] = Kind::NotRoad;
                        if dx < HALF_CELL && dz < HALF_CELL {
                            self.stud[cell] = top;
                        }
                    }
                    continue;
                }
                let sunk = recessed_here.is_some()
                    && local_cell(surface, local) == recessed_here
                    && y < top
                    && self.instance_top[index] == top
                    && self.kind[cell] == Kind::Pocket
                    && self.reaching_top[cell] == OWN_TOP_ONLY
                    && self.below[cell] <= y;
                if sunk {
                    self.stud[cell] = self.stud[cell].max(y);
                }
            }
        }
    }

    fn read_studs(&mut self, index: usize, t: &Transform, part: &PartTop) {
        let angled = AngledPlane::of(t, 0.0).is_some();
        for m in &part.studs {
            if angled && column_direction(t, m, Y_COLUMN) == Some(Axis::PosY) {
                self.read_angled_stud(index, t, part, m);
            } else {
                self.read_stud(index, t, m);
            }
        }
    }

    fn read_stud(&mut self, index: usize, t: &Transform, m: &Transform) {
        if column_direction(t, m, Y_COLUMN) != Some(Axis::PosY) {
            return;
        }
        let (sx, sy, sz) = (m[TRANSLATION], m[4 + TRANSLATION], m[8 + TRANSLATION]);
        match identified_point(t, sx, sy, sz) {
            Some(at) => self.place_stud(self.instance_top[index], at),
            None => self.block_around(t, sx, sy, sz),
        }
    }

    fn surface(self) -> Option<SurfaceCells> {
        let road: Vec<u8> = (0..self.kind.len())
            .map(|cell| {
                let is_road = self.kind[cell] == Kind::FlatTop
                    || (self.kind[cell] == Kind::Pocket && self.stud[cell] != NO_STUD);
                u8::from(is_road)
            })
            .collect();
        if !road.contains(&1) {
            return None;
        }
        Some(SurfaceCells {
            top: self.top,
            stud: self.stud,
            road,
            occupied: self.covered,
        })
    }
}

#[derive(Debug, PartialEq)]
pub struct PartsSurface {
    pub cells: Option<SurfaceCells>,
    pub skipped_parts: usize,
    pub patches: Vec<crate::contact::RoadPatch>,
}

fn contact_patches(
    grid: CellGrid,
    instances: &[PartInstance],
    parts: &[PartTop],
) -> Vec<crate::contact::RoadPatch> {
    use crate::contact::RoadPatch;

    if !instances
        .iter()
        .any(|instance| part_plane(instance, &parts[instance.part]).is_some())
    {
        return Vec::new();
    }
    let mut patches = Vec::new();
    for instance in instances {
        let part = &parts[instance.part];
        let t = &instance.transform;
        let Some(top) = identified_sixteenths(instance.max_y) else {
            continue;
        };
        let upright = direction(t, 0.0, 1.0, 0.0) == Some(Axis::PosY);
        if let (true, Some(surface)) = (upright, &part.surface) {
            let y = f64::from(surface.top) / SIXTEENTHS;
            if identified_height(t, 0.0, y, 0.0) != Some(top) {
                continue;
            }
            let mut used = vec![false; surface.columns * surface.rows];
            let present = |column: usize, row: usize| {
                surface
                    .cells
                    .get(row * surface.columns + column)
                    .is_some_and(|&cell| cell != CELL_NONE)
            };
            for row in 0..surface.rows {
                for column in 0..surface.columns {
                    if used[row * surface.columns + column] || !present(column, row) {
                        continue;
                    }
                    let mut end_column = column + 1;
                    while end_column < surface.columns
                        && !used[row * surface.columns + end_column]
                        && present(end_column, row)
                    {
                        end_column += 1;
                    }
                    let mut end_row = row + 1;
                    while end_row < surface.rows
                        && (column..end_column)
                            .all(|c| !used[end_row * surface.columns + c] && present(c, end_row))
                    {
                        end_row += 1;
                    }
                    for r in row..end_row {
                        for c in column..end_column {
                            used[r * surface.columns + c] = true;
                        }
                    }
                    let x = (f64::from(surface.origin[0]) + column as f64 * CELL) / SIXTEENTHS;
                    let z = (f64::from(surface.origin[1]) + row as f64 * CELL) / SIXTEENTHS;
                    let width = (end_column - column) as f64 * CELL / SIXTEENTHS;
                    let depth = (end_row - row) as f64 * CELL / SIXTEENTHS;
                    patches.push(RoadPatch {
                        origin: [moved(t, X_COLUMN, x, y, z), moved(t, Z_COLUMN, x, y, z)],
                        u: [t[0] * width, t[8] * width],
                        v: [t[2] * depth, t[10] * depth],
                        top: f64::from(top),
                    });
                }
            }
        } else if upright {
            let b = &part.bounds;
            let width = b.max_x - b.min_x;
            let depth = b.max_z - b.min_z;
            patches.push(RoadPatch {
                origin: [
                    moved(t, X_COLUMN, b.min_x, b.max_y, b.min_z),
                    moved(t, Z_COLUMN, b.min_x, b.max_y, b.min_z),
                ],
                u: [t[0] * width, t[8] * width],
                v: [t[2] * depth, t[10] * depth],
                top: f64::from(top),
            });
        } else {
            patches.push(RoadPatch::rectangle(
                instance.min_x,
                instance.min_z,
                instance.max_x,
                instance.max_z,
                f64::from(top),
            ));
        }
    }
    let region = RoadPatch::rectangle(
        grid.min_x,
        grid.min_z,
        grid.min_x + grid.columns as f64 * CELL / SIXTEENTHS,
        grid.min_z + grid.rows as f64 * CELL / SIXTEENTHS,
        0.0,
    );
    patches.retain(|patch| {
        patch.meets_region(&RoadPatch {
            top: patch.top,
            ..region
        })
    });
    patches
}

pub fn surface_of_parts(
    grid: CellGrid,
    instances: &[PartInstance],
    parts: &[PartTop],
) -> Option<PartsSurface> {
    if instances
        .iter()
        .any(|instance| instance.part >= parts.len())
    {
        return None;
    }
    let mut builder = Builder::new(grid, instances.len())?;
    builder.claim_by_boxes(instances, parts);
    let mut road_parts: Vec<Option<bool>> = vec![None; parts.len()];
    let mut skipped_parts = 0;
    for (i, instance) in instances.iter().enumerate() {
        let part = &parts[instance.part];
        let Some(surface) = &part.surface else {
            continue;
        };
        if direction(&instance.transform, 0.0, 1.0, 0.0) == Some(Axis::PosY)
            && !upright_on_lattice(&instance.transform)
        {
            if part_plane(instance, part).is_some() {
                builder.read_angled_top(i, instance, part);
            } else {
                let road =
                    *road_parts[instance.part].get_or_insert_with(|| road_when_upright(part));
                if road {
                    skipped_parts += 1;
                }
            }
            continue;
        }
        builder.read_top_surface(i, &instance.transform, surface);
    }
    for (i, instance) in instances.iter().enumerate() {
        builder.read_studs(i, &instance.transform, &parts[instance.part]);
    }
    let cells = builder.surface();
    let patches = if cells.is_some() {
        contact_patches(grid, instances, parts)
    } else {
        Vec::new()
    };
    Some(PartsSurface {
        cells,
        skipped_parts,
        patches,
    })
}

const GRID_FLOATS: usize = 4;
const INSTANCE_FLOATS: usize = TRANSFORM_FLOATS + 5;
const PART_WORDS: usize = 7;
const BOX_FLOATS: usize = 5;
const HEADER_WORDS: usize = 2;

pub struct StagedParts {
    pub grid: CellGrid,
    pub instances: Vec<PartInstance>,
    pub parts: Vec<PartTop>,
}

fn count_of(value: f64) -> Option<usize> {
    (value >= 0.0 && value.fract() == 0.0 && value <= f64::from(u32::MAX)).then_some(value as usize)
}

fn transform_at(floats: &[f64], at: usize) -> Option<Transform> {
    floats.get(at..at + TRANSFORM_FLOATS)?.try_into().ok()
}

impl StagedParts {
    pub fn read(floats: &[f64], words: &[u32]) -> Option<StagedParts> {
        let &[min_x, min_z, columns, rows] = floats.get(..GRID_FLOATS)? else {
            return None;
        };
        let grid = CellGrid {
            min_x,
            min_z,
            columns: count_of(columns)?,
            rows: count_of(rows)?,
        };
        let &[instances, parts] = words.get(..HEADER_WORDS)? else {
            return None;
        };
        let (instances, parts) = (instances as usize, parts as usize);
        let indices_end = HEADER_WORDS.checked_add(instances)?;
        let indices = words.get(HEADER_WORDS..indices_end)?;
        let parts_end = parts.checked_mul(PART_WORDS)?.checked_add(indices_end)?;
        let headers = words.get(indices_end..parts_end)?;
        let mut codes = &words[parts_end..];
        let mut float_at = instances
            .checked_mul(INSTANCE_FLOATS)?
            .checked_add(GRID_FLOATS)?;
        let mut staged_parts = Vec::with_capacity(parts);
        for header in headers.as_chunks::<PART_WORDS>().0 {
            let [flat, top, origin_x, origin_z, columns, rows, studs] = *header;
            let surface = if flat == 0 {
                None
            } else {
                let count = (columns as usize).checked_mul(rows as usize)?;
                let (own, rest) = codes.split_at_checked(count)?;
                codes = rest;
                Some(TopCells {
                    top: top as i32,
                    origin: [origin_x as i32, origin_z as i32],
                    columns: columns as usize,
                    rows: rows as usize,
                    cells: own.iter().map(|&code| code as u8).collect(),
                })
            };
            let mut part_studs = Vec::with_capacity(studs as usize);
            for _ in 0..studs {
                part_studs.push(transform_at(floats, float_at)?);
                float_at += TRANSFORM_FLOATS;
            }
            let &[min_x, min_z, max_x, max_z, max_y] =
                floats.get(float_at..float_at + BOX_FLOATS)?
            else {
                return None;
            };
            float_at += BOX_FLOATS;
            staged_parts.push(PartTop {
                surface,
                studs: part_studs,
                bounds: PartBox {
                    min_x,
                    min_z,
                    max_x,
                    max_z,
                    max_y,
                },
            });
        }
        let mut staged_instances = Vec::with_capacity(instances);
        for (i, &part) in indices.iter().enumerate() {
            let at = GRID_FLOATS + i * INSTANCE_FLOATS;
            let &[min_x, min_z, max_x, max_z, max_y] =
                floats.get(at + TRANSFORM_FLOATS..at + INSTANCE_FLOATS)?
            else {
                return None;
            };
            staged_instances.push(PartInstance {
                part: part as usize,
                transform: transform_at(floats, at)?,
                min_x,
                min_z,
                max_x,
                max_z,
                max_y,
            });
        }
        if float_at != floats.len() || !codes.is_empty() {
            return None;
        }
        Some(StagedParts {
            grid,
            instances: staged_instances,
            parts: staged_parts,
        })
    }

    pub fn surface(&self) -> Option<PartsSurface> {
        surface_of_parts(self.grid, &self.instances, &self.parts)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        surface_of_parts, CellGrid, PartBox, PartInstance, PartTop, TopCells, Transform, CELL_FLAT,
        CELL_NONE, CELL_POCKET,
    };
    use crate::surface::{SurfaceCells, NO_STUD, NO_TOP};

    const PLATE: f64 = 8.0;
    const IDENTITY: Transform = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

    fn at(t: Transform, [x, y, z]: [f64; 3]) -> Transform {
        let mut t = t;
        t[3] = x;
        t[7] = y;
        t[11] = z;
        t
    }

    fn turned(quarters: u8) -> Transform {
        let (c, s) = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)][usize::from(quarters % 4)];
        [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0]
    }

    fn mirrored_x(t: Transform) -> Transform {
        let mut t = t;
        for k in [0, 1, 2] {
            t[k] = -t[k];
        }
        t
    }

    fn mirrored_z(t: Transform) -> Transform {
        let mut t = t;
        for k in [8, 9, 10] {
            t[k] = -t[k];
        }
        t
    }

    struct Shape {
        min: [f64; 3],
        max: [f64; 3],
        top: PartTop,
    }

    fn shape(min: [f64; 3], max: [f64; 3], cells: Option<&[&str]>, studs: &[[f64; 3]]) -> Shape {
        let surface = cells.map(|rows| TopCells {
            top: (max[1] * 16.0) as i32,
            origin: [(min[0] * 16.0) as i32, (min[2] * 16.0) as i32],
            columns: rows[0].len(),
            rows: rows.len(),
            cells: rows
                .iter()
                .flat_map(|row| row.bytes())
                .map(|b| match b {
                    b'f' => CELL_FLAT,
                    b'p' => CELL_POCKET,
                    _ => CELL_NONE,
                })
                .collect(),
        });
        Shape {
            min,
            max,
            top: PartTop {
                surface,
                studs: studs.iter().map(|&s| at(IDENTITY, s)).collect(),
                bounds: PartBox {
                    min_x: min[0],
                    min_z: min[2],
                    max_x: max[0],
                    max_z: max[2],
                    max_y: max[1],
                },
            },
        }
    }

    fn tile(cells: &[&str]) -> Shape {
        let columns = cells[0].len() as f64;
        let rows = cells.len() as f64;
        shape(
            [-10.0 * columns, 0.0, -10.0 * rows],
            [10.0 * columns, PLATE, 10.0 * rows],
            Some(cells),
            &[],
        )
    }

    fn instance(shapes: &[Shape], part: usize, t: Transform) -> PartInstance {
        let s = &shapes[part];
        let mut lo = [t[3], t[7], t[11]];
        let mut hi = lo;
        for axis in 0..3 {
            for k in 0..3 {
                let a = t[axis * 4 + k] * s.min[k];
                let b = t[axis * 4 + k] * s.max[k];
                lo[axis] += a.min(b);
                hi[axis] += a.max(b);
            }
        }
        PartInstance {
            part,
            transform: t,
            min_x: lo[0],
            min_z: lo[2],
            max_x: hi[0],
            max_z: hi[2],
            max_y: hi[1],
        }
    }

    fn grid(min_x: f64, min_z: f64, columns: usize, rows: usize) -> CellGrid {
        CellGrid {
            min_x,
            min_z,
            columns,
            rows,
        }
    }

    fn read(
        shapes: &[Shape],
        poses: &[(usize, Transform)],
        grid: CellGrid,
    ) -> Option<SurfaceCells> {
        let instances: Vec<PartInstance> = poses
            .iter()
            .map(|&(part, t)| instance(shapes, part, t))
            .collect();
        let parts: Vec<PartTop> = shapes.iter().map(|s| s.top.clone()).collect();
        surface_of_parts(grid, &instances, &parts)
            .expect("staged parts")
            .cells
    }

    fn rows_of(surface: &Option<SurfaceCells>, columns: usize) -> Vec<String> {
        let Some(surface) = surface else {
            return Vec::new();
        };
        (0..surface.top.len() / columns)
            .map(|row| {
                (0..columns)
                    .map(|column| {
                        let cell = row * columns + column;
                        if surface.top[cell] == NO_TOP {
                            ' '
                        } else if surface.road[cell] == 1 {
                            'R'
                        } else {
                            '.'
                        }
                    })
                    .collect()
            })
            .collect()
    }

    fn alone(s: Shape) -> (Option<SurfaceCells>, usize) {
        let columns = ((s.max[0] - s.min[0]) / 20.0) as usize;
        let rows = ((s.max[2] - s.min[2]) / 20.0) as usize;
        let g = grid(s.min[0], s.min[2], columns, rows);
        (read(&[s], &[(0, IDENTITY)], g), columns)
    }

    #[test]
    fn flat_studless_cells_are_road_and_studded_cells_are_not() {
        let plate = shape(
            [-30.0, 0.0, -10.0],
            [30.0, PLATE, 10.0],
            Some(&["fff"]),
            &[[20.0, PLATE, 0.0]],
        );
        let (road, columns) = alone(plate);
        assert_eq!(rows_of(&road, columns), ["RR."]);
        assert_eq!(road.unwrap().stud, [NO_STUD, NO_STUD, 128]);
    }

    #[test]
    fn a_recessed_stud_in_a_pocket_is_road_at_the_studs_base_and_an_empty_pocket_is_not() {
        let pocketed = shape(
            [-30.0, 0.0, -10.0],
            [30.0, PLATE, 10.0],
            Some(&["fpf"]),
            &[[0.0, PLATE - 4.0, 0.0]],
        );
        let (road, columns) = alone(pocketed);
        assert_eq!(rows_of(&road, columns), ["RRR"]);
        assert_eq!(road.unwrap().stud[1], 64);
        let empty = shape(
            [-30.0, 0.0, -10.0],
            [30.0, PLATE, 10.0],
            Some(&["fpf"]),
            &[],
        );
        let (road, columns) = alone(empty);
        assert_eq!(rows_of(&road, columns), ["R.R"]);
    }

    #[test]
    fn a_jumper_stud_blocks_both_cells_it_stands_between() {
        let jumper = shape(
            [-20.0, 0.0, -10.0],
            [20.0, PLATE, 10.0],
            Some(&["ff"]),
            &[[0.0, PLATE, 0.0]],
        );
        assert_eq!(alone(jumper).0, None);
    }

    #[test]
    fn a_tile_on_a_plate_owns_the_cells_it_covers_at_its_own_top_at_every_turn() {
        let plate = shape(
            [-20.0, 0.0, -20.0],
            [20.0, PLATE, 20.0],
            Some(&["ff", "ff"]),
            &[
                [-10.0, PLATE, -10.0],
                [10.0, PLATE, -10.0],
                [-10.0, PLATE, 10.0],
                [10.0, PLATE, 10.0],
            ],
        );
        let shapes = [tile(&["ff"]), plate];
        let g = grid(-20.0, -20.0, 2, 2);
        for quarters in [1, 3] {
            let road = read(
                &shapes,
                &[
                    (1, IDENTITY),
                    (0, at(turned(quarters), [-10.0, PLATE, 0.0])),
                    (0, at(mirrored_x(turned(quarters)), [10.0, PLATE, 0.0])),
                ],
                g,
            );
            assert_eq!(rows_of(&road, 2), ["RR", "RR"], "turn {quarters}");
            assert_eq!(road.unwrap().top, [256; 4]);
        }
    }

    #[test]
    fn a_part_mirrored_in_x_or_z_at_any_quarter_turn_gives_the_cells_its_mirror_image_holds() {
        let corner = tile(&["f.", "ff"]);
        let studded = shape(
            [-40.0, 0.0, -20.0],
            [40.0, PLATE, 20.0],
            Some(&["ffpf", ".f.f"]),
            &[[10.0, PLATE - 4.0, -10.0], [-30.0, PLATE, 10.0]],
        );
        let shapes = [corner, studded];
        let g = grid(-40.0, -40.0, 4, 4);
        for part in 0..2 {
            for quarters in 0..4 {
                let plain = at(turned(quarters), [0.0, 0.0, 0.0]);
                let road = read(&shapes, &[(part, plain)], g)
                    .unwrap_or_else(|| panic!("plain part {part} turn {quarters} is road"));
                let in_x = read(&shapes, &[(part, mirrored_x(plain))], g).expect("mirrored in x");
                let in_z = read(&shapes, &[(part, mirrored_z(plain))], g).expect("mirrored in z");
                for row in 0..4 {
                    for column in 0..4 {
                        let cell = row * 4 + column;
                        let flipped_x = row * 4 + (3 - column);
                        let flipped_z = (3 - row) * 4 + column;
                        for (image, from) in [(&in_x, flipped_x), (&in_z, flipped_z)] {
                            assert_eq!(
                                (
                                    image.top[cell],
                                    image.stud[cell],
                                    image.road[cell],
                                    image.occupied[cell]
                                ),
                                (
                                    road.top[from],
                                    road.stud[from],
                                    road.road[from],
                                    road.occupied[from]
                                ),
                                "part {part} turn {quarters} cell {cell}"
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_mirrored_tile_laid_on_a_plate_in_a_model_is_road_beside_a_plain_tile() {
        let plate = shape(
            [-20.0, 0.0, -20.0],
            [20.0, PLATE, 20.0],
            Some(&["ff", "ff"]),
            &[
                [-10.0, PLATE, -10.0],
                [10.0, PLATE, -10.0],
                [-10.0, PLATE, 10.0],
                [10.0, PLATE, 10.0],
            ],
        );
        let shapes = [tile(&["f", "f"]), plate];
        let g = grid(-20.0, -20.0, 2, 2);
        let road = read(
            &shapes,
            &[
                (1, IDENTITY),
                (0, at(mirrored_z(turned(1)), [0.0, PLATE, -10.0])),
                (0, at(turned(1), [0.0, PLATE, 10.0])),
            ],
            g,
        );
        assert_eq!(rows_of(&road, 2), ["RR", "RR"]);
    }

    #[test]
    fn a_part_upside_down_gives_no_road_and_a_turned_part_is_read() {
        let shapes = [tile(&["f"])];
        let eighth = std::f64::consts::FRAC_1_SQRT_2;
        let off = [
            eighth, 0.0, eighth, 0.0, 0.0, 1.0, 0.0, 0.0, -eighth, 0.0, eighth, 0.0,
        ];
        let upside_down = [
            1.0, 0.0, 0.0, 0.0, 0.0, -1.0, PLATE, 0.0, 0.0, 0.0, -1.0, 0.0,
        ];
        let g = grid(-20.0, -20.0, 2, 2);
        assert_eq!(read(&shapes, &[(0, off)], g), None);
        assert_eq!(
            read(&shapes, &[(0, upside_down)], grid(-10.0, -10.0, 1, 1)),
            None
        );
        assert!(read(&shapes, &[(0, IDENTITY)], grid(-10.0, -10.0, 1, 1)).is_some());

        let unread = shape([-10.0, 0.0, -10.0], [10.0, PLATE, 10.0], None, &[]);
        let plate_2x2 = shape(
            [-20.0, 0.0, -20.0],
            [20.0, PLATE, 20.0],
            Some(&["ff", "ff"]),
            &[
                [-10.0, PLATE, -10.0],
                [10.0, PLATE, -10.0],
                [-10.0, PLATE, 10.0],
                [10.0, PLATE, 10.0],
            ],
        );
        let shapes = [tile(&["f"]), unread, plate_2x2];
        let skipped = |poses: &[(usize, Transform)]| {
            let instances: Vec<PartInstance> = poses
                .iter()
                .map(|&(part, t)| instance(&shapes, part, t))
                .collect();
            let parts: Vec<PartTop> = shapes.iter().map(|s| s.top.clone()).collect();
            surface_of_parts(g, &instances, &parts)
                .unwrap()
                .skipped_parts
        };
        let plain = at(IDENTITY, [-10.0, 0.0, -10.0]);
        assert_eq!(skipped(&[(0, plain), (0, mirrored_x(plain))]), 0);
        assert_eq!(skipped(&[(0, mirrored_z(turned(1))), (1, off)]), 0);
        assert_eq!(skipped(&[(0, off)]), 0);
        let tipped = [
            1.0, 0.0, 0.0, 0.0, 0.0, eighth, -eighth, 0.0, 0.0, eighth, eighth, 0.0,
        ];
        let sideways = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        assert_eq!(skipped(&[(2, off), (2, upside_down)]), 0);
        assert_eq!(skipped(&[(0, sideways)]), 0);
        assert_eq!(skipped(&[(0, upside_down)]), 0);
        assert_eq!(skipped(&[(0, tipped)]), 0);
        assert_eq!(
            skipped(&[(0, plain), (0, off), (0, upside_down), (2, off)]),
            0
        );
    }

    #[test]
    fn angled_and_mirrored_roads_follow_their_own_lanes_pockets_and_curbs() {
        let road = shape(
            [-80.0, 0.0, -60.0],
            [80.0, PLATE, 60.0],
            Some(&[
                "ffffffff", "ffffffff", "fpfpfpfp", "ffffffff", "ffffffff", "ffffffff",
            ]),
            &[
                [-70.0, PLATE, -50.0],
                [-50.0, PLATE, -50.0],
                [-30.0, PLATE, -50.0],
                [-10.0, PLATE, -50.0],
                [10.0, PLATE, -50.0],
                [30.0, PLATE, -50.0],
                [50.0, PLATE, -50.0],
                [70.0, PLATE, -50.0],
                [-50.0, PLATE - 4.0, -10.0],
                [-10.0, PLATE - 4.0, -10.0],
                [70.0, PLATE - 4.0, -10.0],
            ],
        );
        let tower = shape([-20.0, 0.0, -20.0], [20.0, 3.0 * PLATE, 20.0], None, &[]);
        let shapes = [road, tower];
        let g = grid(-120.0, -120.0, 12, 12);
        for (c, s) in [
            (
                std::f64::consts::FRAC_1_SQRT_2,
                std::f64::consts::FRAC_1_SQRT_2,
            ),
            (0.8, 0.6),
            (0.6, -0.8),
        ] {
            let pose = [c, 0.0, s, 0.0, 0.0, 1.0, 0.0, 0.0, -s, 0.0, c, 0.0];
            for t in [pose, mirrored_x(pose)] {
                let surface = read(&shapes, &[(0, t)], g).expect("angled road");
                let mut pockets = 0;
                let mut curbs = 0;
                for cell in 0..surface.top.len() {
                    let wx = -110.0 + (cell % 12) as f64 * 20.0;
                    let wz = -110.0 + (cell / 12) as f64 * 20.0;
                    let lx = t[0] * wx + t[8] * wz;
                    let lz = t[2] * wx + t[10] * wz;
                    let inside = lx.abs() <= 80.0 && lz.abs() <= 60.0;
                    assert_eq!(surface.occupied[cell], u8::from(inside), "{wx} {wz}");
                    if !inside {
                        assert_eq!(surface.road[cell], 0);
                        continue;
                    }
                    let column = ((lx + 80.0) / 20.0).floor().clamp(0.0, 7.0) as usize;
                    let row = ((lz + 60.0) / 20.0).floor().clamp(0.0, 5.0) as usize;
                    let pocket = row == 2 && column % 2 == 1;
                    let empty_pocket = row == 2 && column == 5;
                    let expected = row != 0 && !empty_pocket;
                    assert_eq!(
                        surface.road[cell],
                        u8::from(expected),
                        "world {wx},{wz} local {lx},{lz} row {row} column {column}"
                    );
                    if pocket && !empty_pocket {
                        pockets += 1;
                        assert_eq!(surface.stud[cell], ((PLATE - 4.0) * 16.0) as i32);
                    }
                    if row == 0 {
                        curbs += 1;
                    }
                }
                assert!(pockets > 0 && curbs > 0);

                let covered = read(&shapes, &[(0, t), (1, t)], g).expect("road beside tower");
                let reversed = read(&shapes, &[(1, t), (0, t)], g).expect("road beside tower");
                assert_eq!(covered, reversed);
                assert!(
                    covered.road.iter().filter(|&&r| r == 1).count()
                        < surface.road.iter().filter(|&&r| r == 1).count()
                );
            }
        }
    }

    #[test]
    fn angled_roads_join_only_where_their_actual_surfaces_touch() {
        use std::rc::Rc;

        use crate::network::RoadNetwork;
        use crate::placed::RoadPlacement;
        use crate::surface::RoadSurface;

        let slab = tile(&["ffffffffff"; 5]);
        let t = [0.8, 0.0, 0.6, 0.0, 0.0, 1.0, 0.0, 0.0, -0.6, 0.0, 0.8, 0.0];
        for t in [t, mirrored_x(t)] {
            let shapes = [Shape {
                min: slab.min,
                max: slab.max,
                top: slab.top.clone(),
            }];
            let built = surface_of_parts(
                grid(-120.0, -120.0, 12, 12),
                &[instance(&shapes, 0, t)],
                std::slice::from_ref(&slab.top),
            )
            .unwrap();
            let mut surface =
                RoadSurface::new(0, -120, -120, 12, 12, built.cells.unwrap()).unwrap();
            surface.set_patches(built.patches);
            let surface = Rc::new(surface);
            let joined = |x: i32, z: i32, rot: u8| {
                let rotate = |x: i32, z: i32| match rot {
                    0 => (x, z),
                    1 => (z, -x),
                    2 => (-x, -z),
                    _ => (-z, x),
                };
                let (x, z) = rotate(x, z);
                let mut network = RoadNetwork::new();
                for (id, x, z) in [(1, 0, 0), (2, x, z)] {
                    network
                        .add(&RoadPlacement {
                            id,
                            x,
                            z,
                            y_ldu: 0,
                            rot,
                            surface: Rc::clone(&surface),
                        })
                        .unwrap();
                }
                network.report(None).joined_cells
            };
            let sign = if t[0] < 0.0 { -1 } else { 1 };
            for rot in 0..4 {
                assert!(joined(sign * 160, -120, rot) > 0, "end join, turn {rot}");
                assert!(joined(60, 80, rot) > 0, "side join, turn {rot}");
                assert_eq!(joined(0, 140, rot), 0, "gap, turn {rot}");
                assert_eq!(joined(0, -140, rot), 0, "gap, turn {rot}");
            }
        }
    }

    #[test]
    fn a_tile_half_a_stud_off_the_grid_or_without_a_top_surface_gives_no_road() {
        let shapes = [tile(&["f"])];
        assert_eq!(
            read(&shapes, &[(0, IDENTITY)], grid(-20.0, -10.0 + 10.0, 2, 1)),
            None
        );
        let unread = shape([-10.0, 0.0, -10.0], [10.0, PLATE, 10.0], None, &[]);
        assert_eq!(alone(unread).0, None);
    }

    #[test]
    fn a_column_is_occupied_where_a_part_stands_and_a_top_that_does_not_identify_is_unread() {
        let figure = shape(
            [-10.0, 0.0, -10.0],
            [10.0, 5.0 * PLATE + 0.37, 10.0],
            None,
            &[],
        );
        let shapes = [tile(&["f"]), figure];
        let g = grid(-10.0, -10.0, 3, 1);
        let road = read(
            &shapes,
            &[(0, IDENTITY), (1, at(IDENTITY, [20.0, 0.0, 0.0]))],
            g,
        )
        .unwrap();
        assert_eq!(road.top, [128, NO_TOP, NO_TOP]);
        assert_eq!(road.occupied, [1, 1, 0]);
        let one = grid(-10.0, -10.0, 1, 1);
        let raised = read(&shapes, &[(0, at(IDENTITY, [0.0, 0.25, 0.0]))], one).unwrap();
        assert_eq!(raised.top, [132]);
        assert_eq!(
            read(&shapes, &[(0, at(IDENTITY, [0.0, 0.1, 0.0]))], one),
            None
        );
    }

    #[test]
    fn a_tile_set_in_a_corner_tiles_notch_is_road_whatever_order_the_file_lists_them_in() {
        let shapes = [tile(&["f.", "ff"]), tile(&["f"])];
        let g = grid(-20.0, -20.0, 2, 2);
        let first = read(
            &shapes,
            &[(0, IDENTITY), (1, at(IDENTITY, [10.0, 0.0, -10.0]))],
            g,
        );
        let reversed = read(
            &shapes,
            &[(1, at(IDENTITY, [10.0, 0.0, -10.0])), (0, IDENTITY)],
            g,
        );
        assert_eq!(rows_of(&first, 2), ["RR", "RR"]);
        assert_eq!(first, reversed);
    }

    #[test]
    fn a_pocket_is_no_road_under_a_part_sunk_over_its_recessed_stud() {
        let pocketed = shape(
            [-30.0, 0.0, -10.0],
            [30.0, 2.0 * PLATE, 10.0],
            Some(&["fpf"]),
            &[[0.0, 0.0, 0.0]],
        );
        let shapes = [pocketed, tile(&["f"])];
        let g = grid(-30.0, -10.0, 3, 1);
        let road = read(&shapes, &[(0, IDENTITY), (1, IDENTITY)], g);
        assert_eq!(rows_of(&road, 3), ["R.R"]);
    }

    #[test]
    fn a_stud_that_does_not_identify_blocks_the_cells_at_its_own_height() {
        let studded = shape(
            [-10.0, 0.0, -10.0],
            [10.0, PLATE, 10.0],
            Some(&["f"]),
            &[[0.0, PLATE, 0.0]],
        );
        let shapes = [tile(&["f"]), studded];
        let g = grid(-10.0, -10.0, 2, 1);
        let beside = |x: f64| {
            read(
                &shapes,
                &[(0, IDENTITY), (1, at(IDENTITY, [x, 0.0, 0.0]))],
                g,
            )
        };
        for x in [20.0, 19.9996, 20.0004, 19.9999] {
            assert_eq!(rows_of(&beside(x), 2), ["R."], "{x}");
        }
        assert_eq!(beside(19.99), None);
    }
}
