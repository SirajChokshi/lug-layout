use crate::element::Element;
use crate::path::{element_length, Path};
use crate::real::Real;
use crate::sweep::{RailBand, Window};

#[derive(Clone, Debug, PartialEq)]
pub struct GuideEdge {
    pub elements: Vec<Element>,
    pub rail: RailBand,
    pub owner: u32,
}

pub trait Guideway {
    fn edges(&self) -> &[GuideEdge];
    fn successors(&self, edge: usize) -> &[u32];
    fn reverse(&self, edge: usize) -> usize;
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub window: Window,
    pub edges: Vec<u32>,
    pub element_edge: Vec<u32>,
}

impl Run {
    pub fn edge_at(&self, s: f64) -> u32 {
        let index = (s.max(0.0).floor() as usize).min(self.element_edge.len().saturating_sub(1));
        self.element_edge.get(index).copied().unwrap_or(0)
    }
}

pub fn reachable(guideway: &dyn Guideway, starts: &[usize]) -> Vec<usize> {
    let count = guideway.edges().len();
    let mut seen = vec![false; count];
    let mut pending = Vec::new();
    for &start in starts {
        for edge in [start, guideway.reverse(start)] {
            if edge < count && !seen[edge] {
                seen[edge] = true;
                pending.push(edge);
            }
        }
    }
    while let Some(edge) = pending.pop() {
        for &next in guideway.successors(edge) {
            for candidate in [next as usize, guideway.reverse(next as usize)] {
                if candidate < count && !seen[candidate] {
                    seen[candidate] = true;
                    pending.push(candidate);
                }
            }
        }
    }
    (0..count).filter(|&edge| seen[edge]).collect()
}

fn band_hull(a: RailBand, b: RailBand) -> RailBand {
    RailBand {
        low: Real::between(a.low.lo().min(b.low.lo()), a.low.hi().min(b.low.hi())),
        high: Real::between(a.high.lo().max(b.high.lo()), a.high.hi().max(b.high.hi())),
        slope: a.slope.max(b.slope),
    }
}

fn run_of(guideway: &dyn Guideway, edges: &[u32], open_end: bool) -> Run {
    let all = guideway.edges();
    let first = &all[edges[0] as usize];
    let mut elements = Vec::new();
    let mut element_edge = Vec::new();
    let mut rail = first.rail;
    let mut min_radius = f64::INFINITY;
    for &edge in edges {
        let guide = &all[edge as usize];
        rail = band_hull(rail, guide.rail);
        for element in &guide.elements {
            if let Some(radius) = element.radius() {
                min_radius = min_radius.min(radius.lo());
            }
            elements.push(*element);
            element_edge.push(edge);
        }
    }
    Run {
        window: Window {
            path: Path::new(elements),
            rear_end: first.elements.len() as f64,
            open_end,
            rail,
            min_radius,
        },
        edges: edges.to_vec(),
        element_edge,
    }
}

pub fn runs_from(guideway: &dyn Guideway, start: usize, reach: f64, out: &mut Vec<Run>) {
    let all = guideway.edges();
    if all[start].elements.is_empty() {
        return;
    }
    let length =
        |edge: u32| -> f64 { all[edge as usize].elements.iter().map(element_length).sum() };
    let mut path = vec![start as u32];
    let mut lengths = vec![0.0];
    let mut choice = vec![0usize];
    loop {
        let depth = path.len() - 1;
        let last = path[depth] as usize;
        let beyond = lengths[depth];
        let next = guideway.successors(last);
        if beyond >= reach || next.iter().all(|&edge| length(edge) <= 0.0) {
            if choice[depth] == 0 {
                out.push(run_of(guideway, &path, beyond >= reach));
            }
            choice[depth] = usize::MAX;
        }
        if choice[depth] < next.len() {
            let edge = next[choice[depth]];
            choice[depth] += 1;
            let ahead = length(edge);
            if ahead <= 0.0 {
                continue;
            }
            path.push(edge);
            lengths.push(beyond + ahead);
            choice.push(0);
            continue;
        }
        path.pop();
        lengths.pop();
        choice.pop();
        if path.is_empty() {
            return;
        }
    }
}
