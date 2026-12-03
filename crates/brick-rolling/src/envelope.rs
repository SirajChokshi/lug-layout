use std::collections::BTreeMap;

use crate::edges::{quad_points, Centreline, Sides};
use crate::guideway::{reachable, runs_from, Guideway, Run};
use crate::path::element_length;
use crate::section::Section;
use crate::sweep::{Outcome, Sweep, WorldBox};

const CELL_LDU: f64 = 640.0;
const TILES_PER_ELEMENT: u32 = 4;
const REACH_MARGIN_LDU: f64 = 40.0;
const REACH_FACTOR: f64 = 2.0;
const JOIN_OVERLAP_BINS: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Witness {
    pub section: u32,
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
    coarse: WorldBox,
    tiles: Option<Vec<Tile>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Envelope {
    sections: Vec<Section>,
    origins: Vec<u32>,
    routes: BTreeMap<u32, Centreline>,
    runs: Vec<Run>,
    pairs: Vec<Pair>,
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
        let mut origins: Vec<u32> = Vec::new();
        let mut starts: Vec<Vec<usize>> = Vec::new();
        for (index, train) in trains.into_iter().enumerate() {
            match sections.iter().position(|known| *known == train.section) {
                Some(known) => starts[known].extend(train.starts),
                None => {
                    sections.push(train.section);
                    origins.push(index as u32);
                    starts.push(train.starts);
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
        for (section_index, section_starts) in starts.iter().enumerate() {
            for edge in reachable(guideway, section_starts) {
                let range = *runs_of_edge.entry(edge).or_insert_with(|| {
                    let from = runs.len();
                    runs_from(guideway, edge, reach, &mut runs);
                    (from, runs.len())
                });
                for (run_index, run) in runs.iter().enumerate().take(range.1).skip(range.0) {
                    let sweep = Sweep::new(&run.window, &sections[section_index]);
                    let Some(coarse) = sweep.bounds(0.0, run.window.rear_end) else {
                        continue;
                    };
                    pairs.push(Pair {
                        run: run_index as u32,
                        section: section_index as u32,
                        coarse,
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
        let mut grid: BTreeMap<(i64, i64), Vec<u32>> = BTreeMap::new();
        for (index, pair) in pairs.iter().enumerate() {
            for key in cells(&pair.coarse) {
                grid.entry(key).or_default().push(index as u32);
            }
        }
        Envelope {
            sections,
            origins,
            routes,
            runs,
            pairs,
            grid,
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

    pub fn runs(&self) -> &[Run] {
        &self.runs
    }

    fn candidates(&self, bounds: &WorldBox) -> Vec<u32> {
        let mut found: Vec<u32> = cells(bounds)
            .filter_map(|key| self.grid.get(&key))
            .flatten()
            .copied()
            .filter(|&pair| self.pairs[pair as usize].coarse.meets(bounds))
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
            let tiles = (0..steps)
                .map(|k| {
                    let a = end * f64::from(k) / f64::from(steps);
                    let b = end * f64::from(k + 1) / f64::from(steps);
                    Tile {
                        a,
                        b,
                        bounds: sweep.bounds(a, b),
                    }
                })
                .collect();
            self.pairs[pair].tiles = Some(tiles);
        }
        self.pairs[pair].tiles.as_deref().unwrap_or(&[])
    }

    pub fn check(&mut self, boxes: &[WorldBox], budget: u32) -> Verdict {
        let Some(bounds) = hull_of(boxes) else {
            return Verdict::Clear;
        };
        let mut left = budget;
        let mut unsure = false;
        for pair in self.candidates(&bounds) {
            let tiles: Vec<Tile> = self.tiles(pair as usize).to_vec();
            let Pair { run, section, .. } = self.pairs[pair as usize];
            let window = &self.runs[run as usize].window;
            let sweep = Sweep::new(window, &self.sections[section as usize]);
            for tile in tiles {
                let Some(tile_bounds) = tile.bounds else {
                    continue;
                };
                if !tile_bounds.meets(&bounds) {
                    continue;
                }
                let near: Vec<WorldBox> = boxes
                    .iter()
                    .filter(|b| b.meets(&tile_bounds))
                    .copied()
                    .collect();
                match sweep.check_range(tile.a, tile.b, &near, &mut left) {
                    Outcome::Clear => {}
                    Outcome::Unsure => unsure = true,
                    Outcome::Conflict { s } => {
                        let run_ref = &self.runs[run as usize];
                        return Verdict::Conflict(Witness {
                            section: self.origins[section as usize],
                            run,
                            edge: run_ref.edge_at(s),
                            s,
                        });
                    }
                }
            }
        }
        if unsure {
            Verdict::Unsure
        } else {
            Verdict::Clear
        }
    }

    pub fn edges(&self, step_ldu: f64, bin_ldu: f64, out: &mut Vec<f64>) {
        let mut sides: BTreeMap<u32, Sides> = BTreeMap::new();
        let mut near = Vec::new();
        for pair in &self.pairs {
            let run = &self.runs[pair.run as usize];
            let sweep = Sweep::new(&run.window, &self.sections[pair.section as usize]);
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
                let steps = ((length / step_ldu).ceil() as u32).max(1);
                for k in 0..steps {
                    let s = index as f64 + f64::from(k) / f64::from(steps);
                    for quad in sweep.outline_at(s).unwrap_or_default() {
                        for [x, z] in quad_points(&quad) {
                            centreline.near(
                                x,
                                z,
                                bin_ldu * JOIN_OVERLAP_BINS,
                                !run.window.open_end,
                                &mut near,
                            );
                            for &(piece, along, across) in &near {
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
                                sides
                                    .entry(route)
                                    .or_insert_with(|| Sides::new(bin_ldu))
                                    .add(along, across);
                            }
                        }
                    }
                }
            }
        }
        for (route, side) in &sides {
            if let Some(line) = self.routes.get(route) {
                side.segments(line, out);
            }
        }
    }
}
