use std::collections::{BTreeMap, BTreeSet};

use super::{cell, Envelope};
use crate::element::Element;
use crate::guideway::{runs_from, Guideway, Run};
use crate::real::{Point, Real};
use crate::sweep::{PassingCheck, PassingOutcome, Sweep};

const REACH_MARGIN_LDU: f64 = 40.0;
const REACH_FACTOR: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PassingConflict {
    pub first: u32,
    pub second: u32,
    pub first_section: u32,
    pub second_section: u32,
    pub distance: f64,
    pub proved: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PassingGroup {
    pub owners: Vec<u32>,
    pub sections: Vec<u32>,
    pub distance: f64,
    pub proved: bool,
}

#[derive(Clone, Copy)]
struct Stretch {
    edge: usize,
    element: usize,
}

#[derive(Clone, Copy)]
struct Candidate {
    first: Stretch,
    second: Stretch,
    distance: f64,
}

fn may_be_zero(value: Real) -> bool {
    value.lo() <= 0.0 && value.hi() >= 0.0
}

fn may_coincide(a: Point, b: Point) -> bool {
    let d = a.minus(b);
    may_be_zero(d.x) && may_be_zero(d.z)
}

fn arc_angles(start: Point, turn: f64, half: Real) -> (f64, f64) {
    let [x, z] = start.mid();
    let angle = libm::atan2(z, x);
    let span = 2.0 * libm::atan(half.mid());
    if turn > 0.0 {
        (angle, span)
    } else {
        (angle - span, span)
    }
}

fn parallel_distance(a: &Element, b: &Element) -> Option<f64> {
    match (*a, *b) {
        (Element::Line { from: a0, to: a1 }, Element::Line { from: b0, to: b1 }) => {
            let da = a1.minus(a0);
            let db = b1.minus(b0);
            if !may_be_zero(da.cross(db)) {
                return None;
            }
            let offset = b0.minus(a0);
            if may_be_zero(da.cross(offset)) {
                return None;
            }
            let [dx, dz] = da.mid();
            let length = (dx * dx + dz * dz).sqrt();
            if length <= 0.0 {
                return None;
            }
            let along = |p: Point| {
                let [x, z] = p.minus(a0).mid();
                (x * dx + z * dz) / length
            };
            let (p, q) = (along(b0), along(b1));
            if length.min(p.max(q)) <= 0.0_f64.max(p.min(q)) {
                return None;
            }
            Some(da.cross(offset).mid().abs() / length)
        }
        (
            Element::Arc {
                centre: ca,
                start: sa,
                radius: ra,
                turn: ta,
                half_turn_tangent: ha,
            },
            Element::Arc {
                centre: cb,
                start: sb,
                radius: rb,
                turn: tb,
                half_turn_tangent: hb,
            },
        ) => {
            if !may_coincide(ca, cb) || may_be_zero(ra.minus(rb)) {
                return None;
            }
            let (a0, al) = arc_angles(sa, ta, ha);
            let (b0, bl) = arc_angles(sb, tb, hb);
            let overlaps = [-1.0, 0.0, 1.0].into_iter().any(|turn| {
                let shifted = b0 + turn * core::f64::consts::TAU;
                (a0 + al).min(shifted + bl) > a0.max(shifted)
            });
            overlaps.then(|| ra.minus(rb).mid().abs())
        }
        (Element::Line { .. }, Element::Arc { .. })
        | (Element::Arc { .. }, Element::Line { .. }) => None,
    }
}

fn element_cells(element: &Element) -> impl Iterator<Item = (i64, i64)> {
    let p = element.piece(0.0, 1.0);
    let (x0, x1) = (cell(p.x.lo()), cell(p.x.hi()));
    let (z0, z1) = (cell(p.z.lo()), cell(p.z.hi()));
    (x0..=x1).flat_map(move |x| (z0..=z1).map(move |z| (x, z)))
}

fn bounds(element: &Element) -> [f64; 4] {
    let p = element.piece(0.0, 1.0);
    [p.x.lo(), p.z.lo(), p.x.hi(), p.z.hi()]
}

fn connected(guideway: &dyn Guideway, a: usize, b: usize) -> bool {
    [a, guideway.reverse(a)].into_iter().any(|from| {
        guideway
            .successors(from)
            .iter()
            .any(|&to| to as usize == b || to as usize == guideway.reverse(b))
    })
}

struct Active {
    run_a: usize,
    run_b: usize,
    section_a: usize,
    section_b: usize,
    check: PassingCheck,
}

pub struct Passing {
    stretches: Vec<Stretch>,
    grid: BTreeMap<(i64, i64), Vec<usize>>,
    scan: usize,
    candidates: Vec<Candidate>,
    next: usize,
    runs: Vec<Run>,
    runs_of: BTreeMap<usize, (usize, usize)>,
    combination: usize,
    active: Option<Active>,
    unsure: Option<PassingConflict>,
    conflicts: Vec<PassingConflict>,
    budget: u32,
    reach: f64,
    done: bool,
}

impl Passing {
    pub fn conflicts(&self) -> &[PassingConflict] {
        &self.conflicts
    }

    pub fn groups(&self, guideway: &dyn Guideway) -> Vec<PassingGroup> {
        let edges = guideway.edges();
        let mut owner_edges: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
        for (index, edge) in edges.iter().enumerate().step_by(2) {
            owner_edges.entry(edge.owner).or_default().push(index);
        }
        let near = |a: u32, b: u32| {
            a == b
                || owner_edges.get(&a).is_some_and(|list| {
                    list.iter().any(|&ea| {
                        owner_edges.get(&b).is_some_and(|others| {
                            others.iter().any(|&eb| connected(guideway, ea, eb))
                        })
                    })
                })
        };
        let mut parent: Vec<usize> = (0..self.conflicts.len()).collect();
        fn root(parent: &mut [usize], mut i: usize) -> usize {
            while parent[i] != i {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            i
        }
        let mut by_owner: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
        for (i, c) in self.conflicts.iter().enumerate() {
            by_owner.entry(c.first).or_default().push(i);
            by_owner.entry(c.second).or_default().push(i);
        }
        for (i, c) in self.conflicts.iter().enumerate() {
            let mut neighbours = BTreeSet::new();
            for owner in [c.first, c.second] {
                neighbours.insert(owner);
                for &edge in owner_edges.get(&owner).into_iter().flatten() {
                    for from in [edge, guideway.reverse(edge)] {
                        for &to in guideway.successors(from) {
                            if let Some(next) = edges.get(to as usize) {
                                neighbours.insert(next.owner);
                            }
                        }
                    }
                }
            }
            for owner in neighbours {
                for &j in by_owner.get(&owner).into_iter().flatten() {
                    if j <= i {
                        continue;
                    }
                    let d = self.conflicts[j];
                    let same = (near(c.first, d.first) && near(c.second, d.second))
                        || (near(c.first, d.second) && near(c.second, d.first));
                    if same {
                        let a = root(&mut parent, i);
                        let b = root(&mut parent, j);
                        if a != b {
                            parent[a.max(b)] = a.min(b);
                        }
                    }
                }
            }
        }
        let mut groups: BTreeMap<usize, PassingGroup> = BTreeMap::new();
        for (i, c) in self.conflicts.iter().enumerate() {
            let r = root(&mut parent, i);
            let group = groups.entry(r).or_insert_with(|| PassingGroup {
                owners: Vec::new(),
                sections: Vec::new(),
                distance: c.distance,
                proved: false,
            });
            for owner in [c.first, c.second] {
                if !group.owners.contains(&owner) {
                    group.owners.push(owner);
                }
            }
            for section in [c.first_section, c.second_section] {
                if !group.sections.contains(&section) {
                    group.sections.push(section);
                }
            }
            group.distance = group.distance.min(c.distance);
            group.proved |= c.proved;
        }
        groups.into_values().collect()
    }
}

impl Envelope {
    pub fn begin_passing(&self, guideway: &dyn Guideway, budget: u32) -> Passing {
        let mut stretches = Vec::new();
        let mut grid: BTreeMap<(i64, i64), Vec<usize>> = BTreeMap::new();
        if !self.sections.is_empty() {
            for (edge, guide) in guideway.edges().iter().enumerate().step_by(2) {
                for (element, shape) in guide.elements.iter().enumerate() {
                    let index = stretches.len();
                    stretches.push(Stretch { edge, element });
                    for key in element_cells(shape) {
                        grid.entry(key).or_default().push(index);
                    }
                }
            }
        }
        let reach = self
            .sections
            .iter()
            .map(|section| section.longest_chord() * REACH_FACTOR + REACH_MARGIN_LDU)
            .fold(0.0, f64::max);
        Passing {
            stretches,
            grid,
            scan: 0,
            candidates: Vec::new(),
            next: 0,
            runs: Vec::new(),
            runs_of: BTreeMap::new(),
            combination: 0,
            active: None,
            unsure: None,
            conflicts: Vec::new(),
            budget,
            reach,
            done: false,
        }
    }

    pub fn advance_passing(
        &self,
        guideway: &dyn Guideway,
        job: &mut Passing,
        mut units: usize,
    ) -> bool {
        let edges = guideway.edges();
        let width = self
            .sections
            .iter()
            .map(|section| section.reach())
            .fold(0.0, f64::max);
        while units > 0 && job.scan < job.stretches.len() {
            units -= 1;
            let index = job.scan;
            job.scan += 1;
            let first = job.stretches[index];
            let a = &edges[first.edge].elements[first.element];
            let p = a.piece(0.0, 1.0);
            let reach = 2.0 * width;
            let mut nearby = BTreeSet::new();
            for x in cell(p.x.lo() - reach)..=cell(p.x.hi() + reach) {
                for z in cell(p.z.lo() - reach)..=cell(p.z.hi() + reach) {
                    if let Some(list) = job.grid.get(&(x, z)) {
                        nearby.extend(list.iter().copied().filter(|&other| other > index));
                    }
                }
            }
            let ab = bounds(a);
            for other in nearby {
                let second = job.stretches[other];
                let ea = &edges[first.edge];
                let eb = &edges[second.edge];
                if ea.owner == eb.owner || connected(guideway, first.edge, second.edge) {
                    continue;
                }
                let b = &eb.elements[second.element];
                let bb = bounds(b);
                if ab[0] - reach > bb[2]
                    || bb[0] - reach > ab[2]
                    || ab[1] - reach > bb[3]
                    || bb[1] - reach > ab[3]
                {
                    continue;
                }
                if let Some(distance) = parallel_distance(a, b) {
                    if distance < reach {
                        job.candidates.push(Candidate {
                            first,
                            second,
                            distance,
                        });
                    }
                }
            }
        }
        if job.scan < job.stretches.len() {
            return false;
        }
        let sections = self.sections.len();
        while units > 0 && job.next < job.candidates.len() {
            let candidate = job.candidates[job.next];
            let owner_a = edges[candidate.first.edge].owner;
            let owner_b = edges[candidate.second.edge].owner;
            if job.active.is_none() {
                for stretch in [candidate.first, candidate.second] {
                    for edge in [stretch.edge, guideway.reverse(stretch.edge)] {
                        if !job.runs_of.contains_key(&edge) {
                            let from = job.runs.len();
                            runs_from(guideway, edge, job.reach, &mut job.runs);
                            job.runs_of.insert(edge, (from, job.runs.len()));
                        }
                    }
                }
            }
            let directed = |stretch: Stretch, direction: usize| {
                if direction == 0 {
                    stretch.edge
                } else {
                    guideway.reverse(stretch.edge)
                }
            };
            let list = |job: &Passing, stretch: Stretch| {
                let mut out = Vec::new();
                for direction in 0..2 {
                    let edge = directed(stretch, direction);
                    let (from, to) = job.runs_of[&edge];
                    let element = if direction == 0 {
                        stretch.element
                    } else {
                        edges[edge].elements.len() - 1 - stretch.element
                    };
                    for run in from..to {
                        out.push((run, (element as f64, element as f64 + 1.0)));
                    }
                }
                out
            };
            if job.active.is_none() {
                let list_a = list(job, candidate.first);
                let list_b = list(job, candidate.second);
                let total = sections * sections * list_a.len() * list_b.len();
                if job.combination >= total {
                    if let Some(unsure) = job.unsure.take() {
                        job.conflicts.push(unsure);
                    }
                    job.next += 1;
                    job.combination = 0;
                    units -= 1;
                    continue;
                }
                let mut k = job.combination;
                job.combination += 1;
                let (run_b, range_b) = list_b[k % list_b.len()];
                k /= list_b.len();
                let (run_a, range_a) = list_a[k % list_a.len()];
                k /= list_a.len();
                let section_b = k % sections;
                let section_a = k / sections;
                let first = Sweep::new(&job.runs[run_a].window, &self.sections[section_a]);
                let second = Sweep::new(&job.runs[run_b].window, &self.sections[section_b]);
                let check = first.begin_passing(range_a, &second, range_b, job.budget);
                job.active = Some(Active {
                    run_a,
                    run_b,
                    section_a,
                    section_b,
                    check,
                });
            }
            let Some(active) = job.active.as_mut() else {
                continue;
            };
            let first = Sweep::new(
                &job.runs[active.run_a].window,
                &self.sections[active.section_a],
            );
            let second = Sweep::new(
                &job.runs[active.run_b].window,
                &self.sections[active.section_b],
            );
            let Some(outcome) = first.advance_passing(&second, &mut active.check, &mut units)
            else {
                break;
            };
            let conflict = PassingConflict {
                first: owner_a,
                second: owner_b,
                first_section: active.section_a as u32,
                second_section: active.section_b as u32,
                distance: candidate.distance,
                proved: outcome == PassingOutcome::Conflict,
            };
            job.active = None;
            match outcome {
                PassingOutcome::Clear => {}
                PassingOutcome::Unsure => {
                    if job.unsure.is_none() {
                        job.unsure = Some(conflict);
                    }
                }
                PassingOutcome::Conflict => {
                    job.conflicts.push(conflict);
                    job.unsure = None;
                    job.next += 1;
                    job.combination = 0;
                }
            }
        }
        job.done = job.scan >= job.stretches.len() && job.next >= job.candidates.len();
        job.done
    }
}
