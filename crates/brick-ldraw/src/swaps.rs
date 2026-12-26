use std::collections::{HashMap, HashSet};
use std::ops::Range;

use crate::flatten::Triangle;
use crate::weld::{weld_key, WeldKey};

type Edge = (WeldKey, WeldKey);
type Trail = Vec<u32>;

pub(crate) struct Swap {
    trail: Trail,
    triangles: Range<usize>,
}

#[derive(Default)]
pub(crate) struct Swaps {
    refuses_all: bool,
    refused: HashSet<Trail>,
    found: Vec<Swap>,
}

impl Swaps {
    pub fn refusing_all() -> Self {
        Swaps {
            refuses_all: true,
            ..Swaps::default()
        }
    }

    pub fn takes(&self, trail: &[u32]) -> bool {
        !self.refuses_all && !self.refused.contains(trail)
    }

    pub fn varying(&self) -> HashSet<Trail> {
        let mut varying = HashSet::new();
        if !self.refuses_all {
            for trail in &self.refused {
                for length in 0..=trail.len() {
                    varying.insert(trail[..length].to_vec());
                }
            }
        }
        varying
    }

    pub fn restart(&mut self) {
        self.found.clear();
    }

    pub fn record(&mut self, trail: &[u32], triangles: Range<usize>) {
        self.found.push(Swap {
            trail: trail.to_vec(),
            triangles,
        });
    }

    pub fn found(&self) -> &[Swap] {
        &self.found
    }

    pub fn refuse(&mut self, trails: HashSet<Trail>) -> bool {
        let before = self.refused.len();
        self.refused.extend(trails);
        self.refused.len() > before
    }
}

fn edges(triangle: &Triangle) -> impl Iterator<Item = Edge> {
    let corners = triangle.points.map(weld_key);
    let [a, b, c] = corners;
    let drawn = a != b && b != c && c != a;
    (0..3).filter(move |_| drawn).map(move |i| {
        let (from, to) = (corners[i], corners[(i + 1) % 3]);
        (from.min(to), from.max(to))
    })
}

fn edges_with_owner(triangles: &[Triangle]) -> HashMap<Edge, (usize, usize)> {
    let mut uses: HashMap<Edge, (usize, usize)> = HashMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        for edge in edges(triangle) {
            uses.entry(edge).or_insert((0, index)).0 += 1;
        }
    }
    uses
}

pub(crate) struct Closed {
    open: HashSet<Edge>,
    beside: HashMap<WeldKey, Vec<WeldKey>>,
    swaps_at: HashMap<Edge, Vec<Trail>>,
}

impl Closed {
    pub fn of(triangles: &[Triangle], swaps: &[Swap]) -> Self {
        let open: HashSet<Edge> = edges_with_owner(triangles)
            .into_iter()
            .filter(|&(_, (uses, _))| uses == 1)
            .map(|(edge, _)| edge)
            .collect();
        let mut beside: HashMap<WeldKey, Vec<WeldKey>> = HashMap::new();
        for &(a, b) in &open {
            beside.entry(a).or_default().push(b);
            beside.entry(b).or_default().push(a);
        }
        let mut swaps_at: HashMap<Edge, Vec<Trail>> = HashMap::new();
        for swap in swaps {
            for edge in triangles[swap.triangles.clone()].iter().flat_map(edges) {
                swaps_at.entry(edge).or_default().push(swap.trail.clone());
            }
        }
        Closed {
            open,
            beside,
            swaps_at,
        }
    }

    fn was_open(&self, edge: &Edge) -> bool {
        let (from, to) = *edge;
        self.open.contains(edge)
            || self.beside.get(&from).is_some_and(|middles| {
                middles
                    .iter()
                    .any(|&middle| self.open.contains(&(middle.min(to), middle.max(to))))
            })
    }

    pub fn opened_by(&self, triangles: &[Triangle], swaps: &[Swap]) -> HashSet<Trail> {
        let mut opening = HashSet::new();
        for (edge, (uses, owner)) in edges_with_owner(triangles) {
            if uses != 1 || self.was_open(&edge) {
                continue;
            }
            let own = swaps
                .get(swaps.partition_point(|swap| swap.triangles.end <= owner))
                .filter(|swap| swap.triangles.contains(&owner));
            opening.extend(own.map(|swap| swap.trail.clone()));
            opening.extend(self.swaps_at.get(&edge).into_iter().flatten().cloned());
        }
        opening
    }
}
