use std::cmp::Reverse;
use std::ops::Range;

use rustc_hash::FxHashMap;

use super::fits::Fits;
use super::runs::{first_past, Run, Runs, Side, Socket, DIMENSIONS};

type Pair = u64;
type Place = u64;

pub type Row = (u32, Reverse<usize>, [i32; DIMENSIONS]);

#[derive(Clone)]
struct Cell {
    meets: bool,
    votes: u32,
    voter: u64,
    first: Pair,
}

const EMPTY: Cell = Cell {
    meets: false,
    votes: 0,
    voter: 0,
    first: Pair::MAX,
};

#[derive(Clone, Copy)]
struct Bound {
    joins: u32,
    behind: usize,
}

impl Bound {
    fn add(&mut self, joins: u32, behind: usize) {
        self.joins += joins;
        self.behind = self.behind.min(behind);
    }
}

const NOTHING: Bound = Bound {
    joins: 0,
    behind: usize::MAX,
};

struct Facing {
    held: usize,
    placed: Range<usize>,
}

pub struct Tally {
    cells: Vec<Cell>,
    meetings: Vec<i32>,
    facing: Vec<Facing>,
    voter: u64,
}

impl Tally {
    pub fn over(cells: usize) -> Tally {
        Tally {
            cells: vec![EMPTY; cells],
            meetings: Vec::new(),
            facing: Vec::new(),
            voter: 0,
        }
    }

    fn clear(&mut self) {
        self.facing.clear();
        for at in self.meetings.drain(..) {
            self.cells[at as usize] = EMPTY;
        }
    }

    fn meet(&mut self, at: i32) {
        let cell = &mut self.cells[at as usize];
        if !cell.meets {
            cell.meets = true;
            self.meetings.push(at);
        }
    }

    fn vote(&mut self, at: i32, pair: Pair) {
        let cell = &mut self.cells[at as usize];
        if !cell.meets {
            return;
        }
        if cell.voter != self.voter {
            cell.voter = self.voter;
            cell.votes += 1;
        }
        cell.first = cell.first.min(pair);
    }

    fn vote_between(&mut self, [from, to]: [i32; 2], pair: Pair) {
        let mut next = self.meetings.partition_point(|&at| at < from);
        while let Some(&at) = self.meetings.get(next).filter(|&&at| at <= to) {
            self.vote(at, pair);
            next += 1;
        }
    }

    fn met(&self) -> impl Iterator<Item = (i32, &Cell)> {
        self.meetings
            .iter()
            .map(|&at| (at, &self.cells[at as usize]))
    }
}

pub struct Matching<'a> {
    pub fits: &'a Fits,
    pub held: &'a Runs,
    pub placed: &'a Runs,
    pub against: &'a [Socket],
    pub depths: &'a [Vec<i32>; DIMENSIONS],
    pub pitch: i32,
    pub first: i32,
    pub last: i32,
}

impl Matching<'_> {
    fn offset(&self, ours: &Run, theirs: &Run) -> [i32; DIMENSIONS] {
        let [level, cross] = self.held.level_and_cross(ours.side);
        let mut offset = [0; DIMENSIONS];
        offset[level] = theirs.level - ours.level;
        offset[cross] = theirs.cross - ours.cross;
        offset
    }

    fn place(&self, origin: [i32; DIMENSIONS]) -> Place {
        let [next, last] = [1, 2].map(|on| origin[(self.held.dimension() + on) % DIMENSIONS]);
        Place::from(next as u32) << u32::BITS | Place::from(last as u32)
    }

    fn origin(&self, place: Place) -> [i32; DIMENSIONS] {
        let mut origin = [0; DIMENSIONS];
        origin[(self.held.dimension() + 1) % DIMENSIONS] = (place >> u32::BITS) as u32 as i32;
        origin[(self.held.dimension() + 2) % DIMENSIONS] = place as u32 as i32;
        origin
    }

    fn most(&self, ours: &Run, theirs: &Run) -> u32 {
        let shifts = self.fits.shifts(ours.side, ours.shape, theirs.shape);
        let each = if self.held.slides(ours.side) {
            shifts
                .map(|[low, high]| (high - low) / self.pitch / ours.apart + 1)
                .sum()
        } else {
            1
        };
        let reached = self.placed.cells(theirs).len() * ours.stacked * each as usize;
        self.held.cells(ours).len().min(reached) as u32
    }

    fn behind(&self, against: Side, plane: i32) -> usize {
        let depths = &self.depths[against.dimension()];
        if against.forward() {
            depths.partition_point(|&at| at < plane)
        } else {
            depths.len() - depths.partition_point(|&at| at <= plane)
        }
    }

    fn fewest_behind_a_join_of(&self, ours: &Run) -> usize {
        let against = ours.side.facing();
        if !self.held.slides(ours.side) {
            return self.behind(against, ours.level);
        }
        let cells = self.held.cells(ours);
        let at = |cell: Option<&i32>| self.last - self.pitch * cell.copied().unwrap_or(0);
        let [low, high] = self.fits.reach(ours.side, ours.shape);
        if against.forward() {
            self.behind(against, at(cells.last()) - high)
        } else {
            self.behind(against, at(cells.first()) - low)
        }
    }

    pub fn rows(&self) -> impl Iterator<Item = Row> + '_ {
        let mut rows: FxHashMap<Place, Bound> = FxHashMap::default();
        for ours in &self.held.runs {
            let slides = self.held.slides(ours.side);
            let behind = self.fewest_behind_a_join_of(ours);
            for theirs in &self.placed.runs[self.placed.on(ours.side.facing())] {
                let joins = self
                    .fits
                    .shifts(ours.side, ours.shape, theirs.shape)
                    .any(|[low, high]| slides || (low..=high).contains(&0));
                let row = rows
                    .entry(self.place(self.offset(ours, theirs)))
                    .or_insert(NOTHING);
                if joins {
                    row.add(self.most(ours, theirs), behind);
                }
            }
        }
        let levels: [Vec<i32>; DIMENSIONS] = std::array::from_fn(|dimension| {
            let mut levels: Vec<i32> = rows
                .keys()
                .map(|&place| self.origin(place)[dimension])
                .collect();
            levels.sort_unstable();
            levels.dedup();
            levels
        });
        for ours in &self.held.runs {
            if self.held.slides(ours.side) {
                continue;
            }
            let [level, _] = self.held.level_and_cross(ours.side);
            let levels = &levels[level];
            for theirs in &self.placed.runs[self.placed.on(ours.side.facing())] {
                let offset = self.offset(ours, theirs);
                let exact = offset[level];
                for [low, high] in self.fits.shifts(ours.side, ours.shape, theirs.shape) {
                    let from = levels.partition_point(|&at| at < exact + low);
                    for &at in levels[from..]
                        .iter()
                        .take_while(|&&at| at <= exact + high)
                        .filter(|&&at| at != exact)
                    {
                        let mut origin = offset;
                        origin[level] = at;
                        if let Some(row) = rows.get_mut(&self.place(origin)) {
                            let plane = ours.level - (at - exact);
                            row.add(
                                self.most(ours, theirs),
                                self.behind(ours.side.facing(), plane),
                            );
                        }
                    }
                }
            }
        }
        rows.into_iter()
            .map(|(place, bound)| (bound.joins, Reverse(bound.behind), self.origin(place)))
    }

    pub fn count(&self, origin: [i32; DIMENSIONS], tally: &mut Tally) -> u32 {
        tally.clear();
        for side in Side::all() {
            self.face(side, origin, tally);
        }
        tally.meetings.sort_unstable();
        let facing = std::mem::take(&mut tally.facing);
        for Facing { held, placed } in &facing {
            self.vote(
                &self.held.runs[*held],
                &self.placed.runs[placed.clone()],
                origin,
                tally,
            );
        }
        tally.facing = facing;
        tally.met().map(|(_, cell)| cell.votes).max().unwrap_or(0)
    }

    fn face(&self, side: Side, origin: [i32; DIMENSIONS], tally: &mut Tally) {
        let ours = self.held.on(side);
        let theirs = self.placed.on(side.facing());
        let [level, cross] = self.held.level_and_cross(side).map(|along| origin[along]);
        let [low, high] = if self.held.slides(side) {
            [0, 0]
        } else {
            self.fits.widest(side)
        };
        let (mut held, mut placed) = (ours.start, theirs.start);
        while held < ours.end {
            let run = &self.held.runs[held];
            let reached = |shift: i32| (run.cross + cross, run.level + level + shift);
            placed = first_past(&self.placed.runs[..theirs.end], placed, |other| {
                (other.cross, other.level) < reached(-high)
            });
            if placed == theirs.end {
                break;
            }
            let next = &self.placed.runs[placed];
            let past = first_past(&self.held.runs[..ours.end], held, |run| {
                (run.cross + cross, run.level + level - low) < (next.cross, next.level)
            });
            if past > held {
                held = past;
                continue;
            }
            let end = first_past(&self.placed.runs[..theirs.end], placed, |other| {
                (other.cross, other.level) <= reached(-low)
            });
            for other in &self.placed.runs[placed..end] {
                if other.level == run.level + level {
                    for cell in self.held.cells(run) {
                        for other in self.placed.cells(other) {
                            tally.meet(cell + other);
                        }
                    }
                }
            }
            tally.facing.push(Facing {
                held,
                placed: placed..end,
            });
            held += 1;
        }
    }

    fn vote(&self, ours: &Run, theirs: &[Run], origin: [i32; DIMENSIONS], tally: &mut Tally) {
        let [level, _] = self.held.level_and_cross(ours.side);
        let exact = origin[level] + ours.level;
        let slides = self.held.slides(ours.side);
        for (&cell, &face) in self.held.cells(ours).iter().zip(self.held.sockets(ours)) {
            tally.voter += 1;
            for run in theirs {
                for [low, high] in self.fits.shifts(ours.side, ours.shape, run.shape) {
                    let [before, after] = if slides {
                        [(-low).div_euclid(self.pitch), high.div_euclid(self.pitch)]
                    } else if (low..=high).contains(&(exact - run.level)) {
                        [0, 0]
                    } else {
                        continue;
                    };
                    let others = self.placed.cells(run).iter().zip(self.placed.sockets(run));
                    for (&other, &target) in others {
                        let at = cell + other;
                        let pair = Pair::from(face) << u32::BITS | Pair::from(target);
                        if before == 0 && after == 0 {
                            tally.vote(at, pair);
                        } else {
                            tally.vote_between([at - before, at + after], pair);
                        }
                    }
                }
            }
        }
    }

    pub fn fewest_behind(&self, origin: [i32; DIMENSIONS], tally: &Tally, joins: u32) -> usize {
        tally
            .met()
            .filter(|(_, cell)| cell.votes == joins)
            .map(|(at, cell)| {
                let against = &self.against[(cell.first & Pair::from(u32::MAX)) as usize];
                let dimension = against.side.dimension();
                let from = if dimension == self.held.dimension() {
                    self.first + self.pitch * at
                } else {
                    origin[dimension]
                };
                self.behind(against.side, against.at[dimension] - from)
            })
            .min()
            .unwrap_or(usize::MAX)
    }
}
