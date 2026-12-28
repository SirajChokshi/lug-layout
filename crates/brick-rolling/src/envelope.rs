use std::collections::{BTreeMap, VecDeque};

use crate::edges::{quad_points, Centreline, Sides};
use crate::guideway::{reachable, runs_from, Guideway, Run};
use crate::path::element_length;
use crate::section::Section;
use crate::sweep::{Effort, RangeCheck, Sweep, Swept, WorldBox};

const CELL_LDU: f64 = 640.0;
const TILES_PER_ELEMENT: u32 = 4;
const REACH_MARGIN_LDU: f64 = 40.0;
const REACH_FACTOR: f64 = 2.0;
const JOIN_OVERLAP_BINS: f64 = 2.0;
const OUTLINE_SEGMENT_FLOATS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Witness {
    pub section: u32,
    pub pair: u32,
    pub run: u32,
    pub edge: u32,
    pub s: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Verdict {
    Clear,
    Conflict(Witness),
    Unsure,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Train {
    pub section: Section,
    pub starts: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Tile {
    a: f64,
    b: f64,
    bounds: Option<WorldBox>,
}

#[derive(Clone, Debug, PartialEq)]
struct Pair {
    run: u32,
    section: u32,
    reached_from: u32,
    reached_to: u32,
    coarse: Option<WorldBox>,
    tiles: Option<Vec<Tile>>,
}

struct Active {
    pair: u32,
    near: Vec<WorldBox>,
    range: RangeCheck,
}

pub struct Check {
    boxes: Vec<WorldBox>,
    bounds: Option<WorldBox>,
    effort: Effort,
    candidates: Option<Vec<u32>>,
    at: usize,
    tile: usize,
    active: Option<Active>,
    blurred: VecDeque<Active>,
    blurred_budget: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Progress {
    Pending,
    Done(Verdict),
}

pub struct Outline {
    step: f64,
    bin: f64,
    next: usize,
    sides: BTreeMap<u32, Sides>,
}

impl Outline {
    pub fn new(step_ldu: f64, bin_ldu: f64) -> Outline {
        Outline {
            step: step_ldu,
            bin: bin_ldu,
            next: 0,
            sides: BTreeMap::new(),
        }
    }

    pub fn step(&self) -> f64 {
        self.step
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Envelope {
    sections: Vec<Section>,
    section_origins: Vec<Vec<u32>>,
    reached: Vec<u32>,
    routes: BTreeMap<u32, Centreline>,
    runs: Vec<Run>,
    pairs: Vec<Pair>,
    prepared: usize,
    grid: BTreeMap<(i64, i64), Vec<u32>>,
}

fn cell(value: f64) -> i64 {
    (value / CELL_LDU).floor() as i64
}

fn cells(bounds: &WorldBox) -> impl Iterator<Item = (i64, i64)> {
    let (x0, x1) = (cell(bounds.min[0]), cell(bounds.max[0]));
    let (z0, z1) = (cell(bounds.min[2]), cell(bounds.max[2]));
    (x0..=x1).flat_map(move |x| (z0..=z1).map(move |z| (x, z)))
}

fn hull_of(boxes: &[WorldBox]) -> Option<WorldBox> {
    let first = *boxes.first()?;
    Some(boxes.iter().fold(first, |hull, b| hull.hull(b)))
}

impl Envelope {
    pub fn new(guideway: &dyn Guideway, trains: Vec<Train>) -> Envelope {
        let mut sections: Vec<Section> = Vec::new();
        let mut members: Vec<Vec<(u32, Vec<usize>)>> = Vec::new();
        for (index, train) in trains.into_iter().enumerate() {
            let member = (index as u32, train.starts);
            match sections.iter().position(|known| *known == train.section) {
                Some(known) => members[known].push(member),
                None => {
                    sections.push(train.section);
                    members.push(vec![member]);
                }
            }
        }
        let reach = sections
            .iter()
            .map(|section| section.longest_chord() * REACH_FACTOR + REACH_MARGIN_LDU)
            .fold(0.0, f64::max);
        let mut runs = Vec::new();
        let mut runs_of_edge: BTreeMap<usize, (usize, usize)> = BTreeMap::new();
        let mut pairs = Vec::new();
        let mut reached = Vec::new();
        let edge_count = guideway.edges().len();
        for (section_index, section_members) in members.iter().enumerate() {
            let mut reached_by: Vec<Vec<u32>> = vec![Vec::new(); edge_count];
            for (origin, starts) in section_members {
                for edge in reachable(guideway, starts) {
                    reached_by[edge].push(*origin);
                }
            }
            for (edge, origins) in reached_by.iter().enumerate() {
                if origins.is_empty() {
                    continue;
                }
                let reached_from = reached.len() as u32;
                reached.extend_from_slice(origins);
                let reached_to = reached.len() as u32;
                let range = *runs_of_edge.entry(edge).or_insert_with(|| {
                    let from = runs.len();
                    runs_from(guideway, edge, reach, &mut runs);
                    (from, runs.len())
                });
                for run_index in range.0..range.1 {
                    pairs.push(Pair {
                        run: run_index as u32,
                        section: section_index as u32,
                        reached_from,
                        reached_to,
                        coarse: None,
                        tiles: None,
                    });
                }
            }
        }
        let mut routes = BTreeMap::new();
        for edge in runs_of_edge.keys() {
            let route = (*edge as u32) >> 1;
            routes
                .entry(route)
                .or_insert_with(|| Centreline::of(&guideway.edges()[edge & !1].elements));
        }
        let section_origins = members
            .iter()
            .map(|list| list.iter().map(|(origin, _)| *origin).collect())
            .collect();
        Envelope {
            sections,
            section_origins,
            reached,
            routes,
            runs,
            pairs,
            prepared: 0,
            grid: BTreeMap::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.pairs.is_empty()
    }

    pub fn len(&self) -> usize {
        self.pairs.len()
    }

    pub fn sections(&self) -> &[Section] {
        &self.sections
    }

    pub fn origins(&self, sections: &[u32]) -> Vec<u32> {
        let mut origins: Vec<u32> = sections
            .iter()
            .flat_map(|&section| self.section_origins[section as usize].iter().copied())
            .collect();
        origins.sort_unstable();
        origins.dedup();
        origins
    }

    pub fn runs(&self) -> &[Run] {
        &self.runs
    }

    pub fn reached_by(&self, witness: &Witness) -> &[u32] {
        self.pairs
            .get(witness.pair as usize)
            .and_then(|pair| {
                self.reached
                    .get(pair.reached_from as usize..pair.reached_to as usize)
            })
            .unwrap_or(&[])
    }

    fn candidates(&self, bounds: &WorldBox) -> Vec<u32> {
        let mut found: Vec<u32> = cells(bounds)
            .filter_map(|key| self.grid.get(&key))
            .flatten()
            .copied()
            .filter(|&pair| {
                self.pairs[pair as usize]
                    .coarse
                    .is_some_and(|coarse| coarse.meets(bounds))
            })
            .collect();
        found.sort_unstable();
        found.dedup();
        found
    }

    fn tiles(&mut self, pair: usize) -> &[Tile] {
        if self.pairs[pair].tiles.is_none() {
            let Pair { run, section, .. } = self.pairs[pair];
            let run = &self.runs[run as usize];
            let sweep = Sweep::new(&run.window, &self.sections[section as usize]);
            let steps = (run.window.rear_end as u32).max(1) * TILES_PER_ELEMENT;
            let end = run.window.rear_end;
            let cuts: Vec<f64> = (0..=steps)
                .map(|k| end * f64::from(k) / f64::from(steps))
                .collect();
            let tiles = cuts
                .windows(2)
                .zip(sweep.bounds_along(&cuts))
                .map(|(cut, bounds)| Tile {
                    a: cut[0],
                    b: cut[1],
                    bounds,
                })
                .collect();
            self.pairs[pair].tiles = Some(tiles);
        }
        self.pairs[pair].tiles.as_deref().unwrap_or(&[])
    }

    fn prepare_next(&mut self) {
        let index = self.prepared;
        let Pair { run, section, .. } = self.pairs[index];
        let window = &self.runs[run as usize].window;
        let coarse =
            Sweep::new(window, &self.sections[section as usize]).bounds(0.0, window.rear_end);
        if let Some(coarse) = coarse {
            for key in cells(&coarse) {
                self.grid.entry(key).or_default().push(index as u32);
            }
        }
        self.pairs[index].coarse = coarse;
        self.prepared += 1;
    }

    pub fn check(&mut self, boxes: &[WorldBox], budget: u32) -> Verdict {
        let mut check = self.begin_check(boxes, budget);
        loop {
            if let Progress::Done(verdict) = self.advance_check(&mut check, usize::MAX) {
                return verdict;
            }
        }
    }

    pub fn begin_check(&self, boxes: &[WorldBox], budget: u32) -> Check {
        Check {
            boxes: boxes.to_vec(),
            bounds: hull_of(boxes),
            effort: Effort {
                budget,
                units: 0,
                unsure: false,
            },
            candidates: None,
            at: 0,
            tile: 0,
            active: None,
            blurred: VecDeque::new(),
            blurred_budget: Some(budget),
        }
    }

    pub fn advance_check(&mut self, check: &mut Check, units: usize) -> Progress {
        check.effort.units = units.max(1);
        let Some(bounds) = check.bounds else {
            return Progress::Done(Verdict::Clear);
        };
        while self.prepared < self.pairs.len() {
            if check.effort.units == 0 {
                return Progress::Pending;
            }
            self.prepare_next();
            check.effort.units -= 1;
        }
        let candidates = check
            .candidates
            .get_or_insert_with(|| self.candidates(&bounds))
            .clone();
        while let Some(&pair) = candidates.get(check.at) {
            if self.pairs[pair as usize].tiles.is_none() {
                if check.effort.units == 0 {
                    return Progress::Pending;
                }
                self.tiles(pair as usize);
                check.effort.units -= 1;
            }
            let sweep = self.sweep(pair);
            let tiles = self.pairs[pair as usize].tiles.as_deref().unwrap_or(&[]);
            while let Some(tile) = tiles.get(check.tile) {
                let mut active = match check.active.take() {
                    Some(active) => active,
                    None => {
                        let near: Vec<WorldBox> = match tile.bounds {
                            Some(tile_bounds) if tile_bounds.meets(&bounds) => check
                                .boxes
                                .iter()
                                .filter(|b| b.meets(&tile_bounds))
                                .copied()
                                .collect(),
                            _ => Vec::new(),
                        };
                        if near.is_empty() {
                            check.tile += 1;
                            continue;
                        }
                        if check.effort.units == 0 {
                            return Progress::Pending;
                        }
                        check.effort.units -= 1;
                        let range = sweep.begin_range(tile.a, tile.b, &near, &mut check.effort);
                        Active { pair, near, range }
                    }
                };
                match sweep.advance_range(&mut active.range, &active.near, &mut check.effort) {
                    Swept::Pending => {
                        check.active = Some(active);
                        return Progress::Pending;
                    }
                    Swept::Blurred => check.blurred.push_back(active),
                    Swept::Done => {}
                    Swept::Conflict { s } => return self.conflict(pair, s),
                }
                check.tile += 1;
            }
            check.at += 1;
            check.tile = 0;
        }
        if let Some(budget) = check.blurred_budget.take() {
            check.effort.budget = budget;
        }
        while let Some(active) = check.blurred.front_mut() {
            let sweep = self.sweep(active.pair);
            match sweep.advance_range(&mut active.range, &active.near, &mut check.effort) {
                Swept::Pending | Swept::Blurred => return Progress::Pending,
                Swept::Done => check.blurred.pop_front(),
                Swept::Conflict { s } => return self.conflict(active.pair, s),
            };
        }
        Progress::Done(if check.effort.unsure {
            Verdict::Unsure
        } else {
            Verdict::Clear
        })
    }

    fn sweep(&self, pair: u32) -> Sweep<'_> {
        let Pair { run, section, .. } = self.pairs[pair as usize];
        Sweep::new(
            &self.runs[run as usize].window,
            &self.sections[section as usize],
        )
    }

    fn conflict(&self, pair: u32, s: f64) -> Progress {
        let Pair { run, section, .. } = self.pairs[pair as usize];
        Progress::Done(Verdict::Conflict(Witness {
            section,
            pair,
            run,
            edge: self.runs[run as usize].edge_at(s),
            s,
        }))
    }

    pub fn edges(&self, step_ldu: f64, bin_ldu: f64, out: &mut Vec<f64>) {
        let mut outline = Outline::new(step_ldu, bin_ldu);
        self.advance_outline(&mut outline, usize::MAX);
        self.outline_segments(&outline, out, &mut Vec::new());
    }

    pub fn advance_outline(&self, outline: &mut Outline, pairs: usize) -> bool {
        let mut near = Vec::new();
        let last = self.pairs.len().min(outline.next.saturating_add(pairs));
        for pair in &self.pairs[outline.next.min(last)..last] {
            self.outline_pair(pair, outline, &mut near);
        }
        outline.next = last;
        outline.next >= self.pairs.len()
    }

    pub fn outline_segments(&self, outline: &Outline, out: &mut Vec<f64>, routes: &mut Vec<u32>) {
        for (route, side) in &outline.sides {
            if let Some(line) = self.routes.get(route) {
                let before = out.len();
                side.segments(line, out);
                routes.resize(
                    routes.len() + (out.len() - before) / OUTLINE_SEGMENT_FLOATS,
                    *route,
                );
            }
        }
    }

    fn outline_pair(&self, pair: &Pair, outline: &mut Outline, near: &mut Vec<(usize, f64, f64)>) {
        let Outline { step, bin, .. } = *outline;
        let run = &self.runs[pair.run as usize];
        let section = &self.sections[pair.section as usize];
        let sweep = Sweep::new(&run.window, section);
        let reach = section.reach();
        let elements = run.window.path.elements();
        let centreline = Centreline::of(elements);
        let mut edge_start = vec![0.0; elements.len()];
        for index in 1..elements.len() {
            edge_start[index] = if run.element_edge[index] == run.element_edge[index - 1] {
                edge_start[index - 1]
            } else {
                centreline.piece_start(index)
            };
        }
        let rear = run.window.rear_end as usize;
        for (index, element) in elements.iter().take(rear).enumerate() {
            let length = element_length(element);
            let steps = ((length / step).ceil() as u32).max(1);
            for k in 0..steps {
                let fraction = f64::from(k) / f64::from(steps);
                let s = index as f64 + fraction;
                let along = centreline.piece_start(index) + fraction * length;
                let window = (along - reach, along + reach);
                for quad in sweep.outline_at(s).unwrap_or_default() {
                    for [x, z] in quad_points(&quad, bin) {
                        centreline.near(
                            x,
                            z,
                            bin * JOIN_OVERLAP_BINS,
                            !run.window.open_end,
                            window,
                            near,
                        );
                        for &(piece, along, across) in near.iter() {
                            let edge = run.element_edge[piece];
                            let local = along - edge_start[piece];
                            let route = edge >> 1;
                            let Some(line) = self.routes.get(&route) else {
                                continue;
                            };
                            let (along, across) = if edge & 1 == 0 {
                                (local, across)
                            } else {
                                (line.length() - local, -across)
                            };
                            outline
                                .sides
                                .entry(route)
                                .or_insert_with(|| Sides::new(bin))
                                .add(along, across);
                        }
                    }
                }
            }
        }
    }
}

mod passing;

pub use passing::{Passing, PassingGroup};
