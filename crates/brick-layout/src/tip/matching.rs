use std::collections::BinaryHeap;

use rustc_hash::FxHashMap;

use super::fits::Fits;
use super::runs::{Run, Runs, DIMENSIONS};

struct Tally {
    coincident: Vec<bool>,
    votes: Vec<u32>,
    voted: Vec<u32>,
    voter: u32,
}

impl Tally {
    fn over(cells: usize) -> Tally {
        Tally {
            coincident: vec![false; cells],
            votes: vec![0; cells],
            voted: vec![0; cells],
            voter: 0,
        }
    }

    fn clear(&mut self) {
        self.coincident.fill(false);
        self.votes.fill(0);
    }

    fn vote(&mut self, from: i32, to: i32) {
        for cell in from.max(0)..=to.min(self.votes.len() as i32 - 1) {
            let cell = cell as usize;
            if self.voted[cell] != self.voter {
                self.voted[cell] = self.voter;
                self.votes[cell] += 1;
            }
        }
    }

    fn most(&self) -> u32 {
        self.votes
            .iter()
            .zip(&self.coincident)
            .filter(|(_, &coincident)| coincident)
            .map(|(&votes, _)| votes)
            .max()
            .unwrap_or(0)
    }
}

pub struct Matching<'a> {
    pub fits: &'a Fits,
    pub held: &'a Runs,
    pub placed: &'a Runs,
    pub pitch: i32,
}

impl Matching<'_> {
    fn offset(&self, ours: &Run, theirs: &Run) -> [i32; DIMENSIONS] {
        let [level, cross] = self.held.level_and_cross(ours.side);
        let mut offset = [0; DIMENSIONS];
        offset[level] = theirs.level - ours.level;
        offset[cross] = theirs.cross - ours.cross;
        offset
    }

    fn most(&self, ours: &Run, theirs: &Run) -> u32 {
        let held = self.held.cells(ours).len();
        if self.held.slides(ours.side) {
            held as u32
        } else {
            held.min(self.placed.cells(theirs).len() * ours.stacked) as u32
        }
    }

    pub fn most_joins(&self, above: u32, cells: usize) -> Option<u32> {
        let mut tally = Tally::over(cells);
        let mut origins = self.origins();
        let mut most = above;
        while let Some((ceiling, origin)) = origins.pop() {
            if ceiling <= most {
                break;
            }
            most = most.max(self.joins(origin, &mut tally));
        }
        (most > above).then_some(most)
    }

    fn origins(&self) -> BinaryHeap<(u32, [i32; DIMENSIONS])> {
        let mut ceilings: FxHashMap<[i32; DIMENSIONS], u32> = FxHashMap::default();
        for ours in &self.held.runs {
            let slides = self.held.slides(ours.side);
            for theirs in self.placed.on(ours.side.facing()) {
                let joins = self
                    .fits
                    .shifts(ours.side, ours.shape, theirs.shape)
                    .any(|[low, high]| slides || (low..=high).contains(&0));
                *ceilings.entry(self.offset(ours, theirs)).or_default() +=
                    if joins { self.most(ours, theirs) } else { 0 };
            }
        }
        let levels: [Vec<i32>; DIMENSIONS] = std::array::from_fn(|dimension| {
            let mut levels: Vec<i32> = ceilings.keys().map(|origin| origin[dimension]).collect();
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
            for theirs in self.placed.on(ours.side.facing()) {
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
                        if let Some(ceiling) = ceilings.get_mut(&origin) {
                            *ceiling += self.most(ours, theirs);
                        }
                    }
                }
            }
        }
        ceilings
            .into_iter()
            .map(|(origin, ceiling)| (ceiling, origin))
            .collect()
    }

    fn joins(&self, origin: [i32; DIMENSIONS], tally: &mut Tally) -> u32 {
        tally.clear();
        for ours in &self.held.runs {
            let [level, cross] = self.held.level_and_cross(ours.side);
            let slides = self.held.slides(ours.side);
            let exact = origin[level] + ours.level;
            let [low, high] = if slides {
                [0, 0]
            } else {
                self.fits.reach(ours.side, ours.shape)
            };
            let theirs = self.placed.within(
                ours.side.facing(),
                origin[cross] + ours.cross,
                [exact - high, exact - low],
            );
            for &cell in self.held.cells(ours) {
                tally.voter += 1;
                for run in theirs {
                    let shifts = || self.fits.shifts(ours.side, ours.shape, run.shape);
                    let engaged =
                        shifts().any(|[low, high]| (low..=high).contains(&(exact - run.level)));
                    for &other in self.placed.cells(run) {
                        let at = cell + other;
                        if run.level == exact {
                            tally.coincident[at as usize] = true;
                        }
                        if slides {
                            for [low, high] in shifts() {
                                tally.vote(
                                    at - (-low).div_euclid(self.pitch),
                                    at + high.div_euclid(self.pitch),
                                );
                            }
                        } else if engaged {
                            tally.vote(at, at);
                        }
                    }
                }
            }
        }
        tally.most()
    }
}
