use crate::axis::Axis;
use crate::face::Gender;
use crate::orientation::Orientation;

pub const DIMENSIONS: usize = 3;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Side {
    gender: Gender,
    axis: Axis,
}

impl Side {
    pub fn all() -> impl Iterator<Item = Side> {
        Axis::ALL
            .into_iter()
            .flat_map(|axis| [Gender::Male, Gender::Female].map(|gender| Side { gender, axis }))
    }

    pub fn of(gender: Gender, axis: Axis) -> Side {
        Side { gender, axis }
    }

    pub fn forward(self) -> bool {
        self.axis == Axis::ALL[2 * self.dimension()]
    }

    pub fn index(self) -> usize {
        2 * self.axis as usize + self.gender as usize
    }

    pub fn facing(self) -> Side {
        Side {
            gender: match self.gender {
                Gender::Male => Gender::Female,
                Gender::Female => Gender::Male,
            },
            axis: self.axis.opposite(),
        }
    }

    pub fn turned(self, orientation: Orientation) -> Side {
        Side {
            axis: orientation.axis(self.axis),
            ..self
        }
    }

    pub fn dimension(self) -> usize {
        self.axis.dimension()
    }
}

#[derive(Clone, Copy)]
pub struct Socket {
    pub side: Side,
    pub at: [i32; DIMENSIONS],
    pub shape: usize,
}

#[derive(PartialEq)]
pub struct Run {
    pub side: Side,
    pub level: i32,
    pub cross: i32,
    pub shape: usize,
    pub stacked: usize,
    from: usize,
    to: usize,
}

#[derive(PartialEq)]
pub struct Runs {
    dimension: usize,
    pub runs: Vec<Run>,
    cells: Vec<i32>,
}

fn level_and_cross(side: Side, dimension: usize) -> [usize; 2] {
    let next = (dimension + 1) % DIMENSIONS;
    let last = (dimension + 2) % DIMENSIONS;
    if side.dimension() == last {
        [last, next]
    } else {
        [next, last]
    }
}

type Line = (Side, i32, i32, usize);

pub fn most_on_a_line(sockets: &[Socket]) -> usize {
    let mut lines: Vec<(Line, i32)> = sockets
        .iter()
        .map(|&Socket { side, at, .. }| {
            let [level, cross] = level_and_cross(side, side.dimension());
            ((side, at[cross], at[level], 0), 0)
        })
        .collect();
    lines.sort_unstable();
    lines
        .chunk_by(|a, b| a == b)
        .map(<[_]>::len)
        .max()
        .unwrap_or(0)
}

impl Runs {
    pub fn of(sockets: &[Socket], dimension: usize, cell: impl Fn(i32) -> i32) -> Runs {
        let mut keyed: Vec<(Line, i32)> = sockets
            .iter()
            .map(|&Socket { side, at, shape }| {
                let [level, cross] = level_and_cross(side, dimension);
                ((side, at[cross], at[level], shape), cell(at[dimension]))
            })
            .collect();
        keyed.sort_unstable();
        let mut runs: Vec<Run> = Vec::new();
        let mut from = 0;
        for run in keyed.chunk_by(|a, b| a.0 == b.0) {
            let (side, cross, level, shape) = run[0].0;
            runs.push(Run {
                side,
                level,
                cross,
                shape,
                from,
                to: from + run.len(),
                stacked: run
                    .chunk_by(|a, b| a == b)
                    .map(<[_]>::len)
                    .max()
                    .unwrap_or(0),
            });
            from += run.len();
        }
        Runs {
            dimension,
            runs,
            cells: keyed.into_iter().map(|(_, cell)| cell).collect(),
        }
    }

    pub fn level_and_cross(&self, side: Side) -> [usize; 2] {
        level_and_cross(side, self.dimension)
    }

    pub fn slides(&self, side: Side) -> bool {
        side.dimension() == self.dimension
    }

    pub fn cells(&self, run: &Run) -> &[i32] {
        &self.cells[run.from..run.to]
    }

    pub fn on(&self, side: Side) -> &[Run] {
        let from = self.runs.partition_point(|run| run.side < side);
        let to = self.runs.partition_point(|run| run.side <= side);
        &self.runs[from..to]
    }

    pub fn within(&self, side: Side, cross: i32, [low, high]: [i32; 2]) -> &[Run] {
        let key = |run: &Run| (run.side, run.cross, run.level);
        let from = self
            .runs
            .partition_point(|run| key(run) < (side, cross, low));
        let to = self
            .runs
            .partition_point(|run| key(run) <= (side, cross, high));
        &self.runs[from..to]
    }
}

pub fn gcd(a: i32, b: i32) -> i32 {
    if b == 0 {
        a.abs()
    } else {
        gcd(b, a % b)
    }
}

pub fn spacing(sockets: &[Socket], dimension: usize) -> i32 {
    let first = sockets.first().map_or(0, |socket| socket.at[dimension]);
    sockets.iter().fold(0, |spacing, socket| {
        gcd(spacing, socket.at[dimension] - first)
    })
}

pub fn reach(sockets: &[Socket], dimension: usize) -> [i32; 2] {
    let at = || sockets.iter().map(|socket| socket.at[dimension]);
    [at().min().unwrap_or(0), at().max().unwrap_or(0)]
}
