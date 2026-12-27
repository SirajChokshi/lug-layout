mod roads;

use std::rc::Rc;

use brick_roads::{RoadSurface, SurfaceCells, TopBox, NO_STUD, NO_TOP};
pub use roads::*;

pub const STUD: i64 = 20;
pub const HALF: i64 = STUD / 2;
pub const LDU: i64 = 16;
pub const STEPS: [(i64, i64); 4] = [(-STUD, 0), (STUD, 0), (0, -STUD), (0, STUD)];

pub fn turned(x: i64, z: i64, rot: u8) -> (i64, i64) {
    match rot {
        0 => (x, z),
        1 => (z, -x),
        2 => (-x, -z),
        _ => (-z, x),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cell {
    pub top: Option<i64>,
    pub stud: Option<i64>,
    pub road: bool,
}

pub struct Kind {
    pub id: u64,
    pub min: (i64, i64),
    pub columns: i64,
    pub rows: i64,
    pub cells: Vec<Option<Cell>>,
    pub surface: Rc<RoadSurface>,
}

impl std::fmt::Debug for Kind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let show = |cell: &Option<Cell>| match cell {
            None => ".".to_owned(),
            Some(Cell { top, stud, road }) => {
                let road = if *road { "road" } else { "" };
                format!("{road}{}/{}", top.unwrap_or(-1), stud.unwrap_or(-1))
            }
        };
        let rows = self.cells.chunks(self.columns as usize);
        let rows: Vec<String> = rows
            .map(|row| row.iter().map(show).collect::<Vec<_>>().join(" "))
            .collect();
        write!(f, "{:?} {rows:#?}", self.min)
    }
}

impl Kind {
    pub fn new(
        id: u32,
        min: (i64, i64),
        columns: i64,
        rows: i64,
        cells: Vec<Option<Cell>>,
    ) -> Kind {
        let of = |read: fn(&Cell) -> Option<i64>, none: i32| {
            cells
                .iter()
                .map(|cell| cell.as_ref().and_then(read).map_or(none, |ldu| ldu as i32))
                .collect()
        };
        let staged = SurfaceCells {
            top: of(|cell| cell.top, NO_TOP),
            stud: of(|cell| cell.stud, NO_STUD),
            road: cells
                .iter()
                .map(|cell| u8::from(cell.is_some_and(|cell| cell.road)))
                .collect(),
            occupied: cells.iter().map(|cell| u8::from(cell.is_some())).collect(),
        };
        let surface = RoadSurface::new(
            id,
            min.0 as i32,
            min.1 as i32,
            columns as usize,
            rows as usize,
            staged,
        );
        Kind {
            id: 100 + u64::from(id),
            min,
            columns,
            rows,
            cells,
            surface: Rc::new(surface.expect("a cell for every column and row")),
        }
    }

    pub fn boxes(&self) -> Vec<TopBox> {
        self.locals()
            .map(|(x, z, cell)| TopBox {
                min_x: (x - HALF) as f64,
                min_z: (z - HALF) as f64,
                max_x: (x + HALF) as f64,
                max_z: (z + HALF) as f64,
                rest_top: cell.top.map_or(30.5, |top| top as f64 / LDU as f64),
            })
            .collect()
    }

    fn locals(&self) -> impl Iterator<Item = (i64, i64, Cell)> + '_ {
        self.cells.iter().enumerate().filter_map(|(at, cell)| {
            let (column, row) = (at as i64 % self.columns, at as i64 / self.columns);
            cell.map(|cell| {
                (
                    self.min.0 + column * STUD + HALF,
                    self.min.1 + row * STUD + HALF,
                    cell,
                )
            })
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub min: (i64, i64),
    pub max: (i64, i64),
}

impl Rect {
    pub fn touches(&self, other: &Rect) -> bool {
        self.min.0 <= other.max.0
            && other.min.0 <= self.max.0
            && self.min.1 <= other.max.1
            && other.min.1 <= self.max.1
    }

    pub fn holds(&self, x: i64, z: i64) -> bool {
        x >= self.min.0 && x <= self.max.0 && z >= self.min.1 && z <= self.max.1
    }
}

#[derive(Clone, Debug)]
pub struct Plate {
    pub id: i32,
    pub x: i64,
    pub z: i64,
    pub y: i64,
    pub rot: u8,
    pub kind: Rc<Kind>,
}

impl Plate {
    pub fn cells(&self) -> impl Iterator<Item = (i64, i64, Cell)> + '_ {
        self.kind.locals().map(|(x, z, cell)| {
            let (x, z) = turned(x, z, self.rot);
            (self.x + x, self.z + z, self.raised(cell))
        })
    }

    fn raised(&self, cell: Cell) -> Cell {
        let up = |ldu: i64| ldu + self.y * LDU;
        Cell {
            top: cell.top.map(up),
            stud: cell.stud.map(up),
            road: cell.road,
        }
    }

    pub fn at(&self, x: i64, z: i64) -> Option<Cell> {
        let (x, z) = turned(x - self.x, z - self.z, (4 - self.rot) % 4);
        let (x, z) = (x - self.kind.min.0, z - self.kind.min.1);
        if x.rem_euclid(STUD) != HALF || z.rem_euclid(STUD) != HALF {
            return None;
        }
        let (column, row) = (x.div_euclid(STUD), z.div_euclid(STUD));
        let inside = (0..self.kind.columns).contains(&column) && (0..self.kind.rows).contains(&row);
        if !inside {
            return None;
        }
        self.kind.cells[(row * self.kind.columns + column) as usize].map(|cell| self.raised(cell))
    }

    pub fn top_at(&self, x: i64, z: i64) -> Option<i64> {
        self.at(x, z).and_then(|cell| cell.top)
    }

    pub fn extent(&self) -> Rect {
        let (min, kind) = (self.kind.min, &self.kind);
        let (ax, az) = turned(min.0, min.1, self.rot);
        let (bx, bz) = turned(
            min.0 + kind.columns * STUD,
            min.1 + kind.rows * STUD,
            self.rot,
        );
        Rect {
            min: (self.x + ax.min(bx), self.z + az.min(bz)),
            max: (self.x + ax.max(bx), self.z + az.max(bz)),
        }
    }

    pub fn lowest_road(&self) -> Option<i64> {
        self.cells()
            .filter(|(_, _, cell)| cell.road)
            .filter_map(|(_, _, cell)| cell.top)
            .min()
    }
}

#[derive(Clone, Debug)]
pub struct House {
    pub id: i32,
    pub x: i64,
    pub z: i64,
    pub y_plates: i64,
    pub rot: u8,
    pub road: bool,
    pub body: u64,
    pub boxes: Rc<Vec<TopBox>>,
}

impl House {
    pub fn stands(&self) -> impl Iterator<Item = (Rect, f64)> + '_ {
        self.boxes.iter().map(|b| {
            let (ax, az) = turned(b.min_x as i64, b.min_z as i64, self.rot);
            let (bx, bz) = turned(b.max_x as i64, b.max_z as i64, self.rot);
            let rect = Rect {
                min: (self.x + ax.min(bx), self.z + az.min(bz)),
                max: (self.x + ax.max(bx), self.z + az.max(bz)),
            };
            (rect, (self.y_plates * 8) as f64 + b.rest_top)
        })
    }

    pub fn bounds(&self) -> Rect {
        self.stands()
            .map(|(rect, _)| rect)
            .reduce(|a, b| Rect {
                min: (a.min.0.min(b.min.0), a.min.1.min(b.min.1)),
                max: (a.max.0.max(b.max.0), a.max.1.max(b.max.1)),
            })
            .expect("a house of at least one part")
    }

    pub fn top_over(&self, x: i64, z: i64) -> Option<f64> {
        self.stands()
            .filter(|(rect, _)| rect.holds(x, z))
            .map(|(_, top)| top)
            .reduce(f64::max)
    }
}

pub fn resting(houses: &[House], x: i64, z: i64, table: i64) -> i64 {
    houses
        .iter()
        .filter_map(|house| house.top_over(x, z))
        .map(|top| (top / 8.0).floor() as i64)
        .fold(table, i64::max)
}
