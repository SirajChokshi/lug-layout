use std::ops::Range;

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
        matches!(self.axis, Axis::PosX | Axis::PosY | Axis::PosZ)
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
    pub apart: i32,
    from: usize,
    to: usize,
}

pub struct Runs {
    dimension: usize,
    pub runs: Vec<Run>,
    cells: Vec<i32>,
    sockets: Vec<u32>,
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

impl Runs {
    pub fn of(sockets: &[Socket], dimension: usize, zero: i32, pitch: i32) -> Runs {
        let mut keyed: Vec<(Line, i32, u32)> = sockets
            .iter()
            .zip(0..)
            .map(|(&Socket { side, at, shape }, socket)| {
                let [level, cross] = level_and_cross(side, dimension);
                (
                    (side, at[cross], at[level], shape),
                    (at[dimension] - zero) / pitch,
                    socket,
                )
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
                    .chunk_by(|a, b| a.1 == b.1)
                    .map(<[_]>::len)
                    .max()
                    .unwrap_or(0),
                apart: run
                    .windows(2)
                    .map(|pair| pair[1].1 - pair[0].1)
                    .filter(|&apart| apart > 0)
                    .min()
                    .unwrap_or(i32::MAX),
            });
            from += run.len();
        }
        Runs {
            dimension,
            runs,
            cells: keyed.iter().map(|&(_, cell, _)| cell).collect(),
            sockets: keyed.iter().map(|&(_, _, socket)| socket).collect(),
        }
    }

    pub fn same_sockets(&self, other: &Runs) -> bool {
        self.dimension == other.dimension && self.runs == other.runs && self.cells == other.cells
    }

    pub fn longest_line(&self) -> usize {
        self.runs
            .chunk_by(|a, b| (a.side, a.cross, a.level) == (b.side, b.cross, b.level))
            .filter(|line| self.slides(line[0].side))
            .map(|line| line.iter().map(|run| run.to - run.from).sum())
            .max()
            .unwrap_or(0)
    }

    pub fn dimension(&self) -> usize {
        self.dimension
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

    pub fn sockets(&self, run: &Run) -> &[u32] {
        &self.sockets[run.from..run.to]
    }

    pub fn on(&self, side: Side) -> Range<usize> {
        let from = self.runs.partition_point(|run| run.side < side);
        let to = self.runs.partition_point(|run| run.side <= side);
        from..to
    }
}

pub fn first_past(runs: &[Run], from: usize, short: impl Fn(&Run) -> bool) -> usize {
    let mut past = from;
    let mut step = 1;
    while runs.get(past + step - 1).is_some_and(&short) {
        past += step;
        step *= 2;
    }
    let end = runs.len().min(past + step - 1);
    past + runs[past..end].partition_point(short)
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
