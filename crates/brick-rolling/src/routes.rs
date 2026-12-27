pub const NO_EDGE: u32 = u32::MAX;
pub const ROUTES_PER_TRAIN: usize = 6;
const LOOP_SEARCH_BUDGET: u32 = 20_000;
const SHUTTLE_SEARCH_BUDGET: u32 = 20_000;
const TURN_REACH_LDU: f64 = 40.0;
const LOOP_CANDIDATES: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouteKind {
    Loop,
    Shuttle,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TrainRoute {
    pub kind: RouteKind,
    pub behind: bool,
    pub edges: Vec<u32>,
    pub length: f64,
}

impl TrainRoute {
    fn under(&self, front: u32) -> Option<usize> {
        self.edges
            .iter()
            .position(|&e| e == front)
            .or_else(|| self.edges.iter().position(|&e| e == reverse(front)))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Follow {
    Next(u32),
    Turn,
    Off,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Manual,
    Run,
    Hold,
    Turn,
    Lost,
}

#[derive(Clone, Debug, Default)]
pub struct TrackGraph {
    successor_start: Vec<u32>,
    successors: Vec<u32>,
    placement: Vec<u32>,
    length: Vec<f64>,
}

impl TrackGraph {
    pub fn new(
        successor_start: Vec<u32>,
        successors: Vec<u32>,
        placement: Vec<u32>,
        length: Vec<f64>,
    ) -> Option<TrackGraph> {
        let edges = placement.len();
        if !edges.is_multiple_of(2) || length.len() != edges || successor_start.len() != edges + 1 {
            return None;
        }
        if successor_start[0] != 0 || successor_start[edges] as usize != successors.len() {
            return None;
        }
        if successor_start.windows(2).any(|w| w[0] > w[1]) {
            return None;
        }
        if successors.iter().any(|&s| s as usize >= edges) {
            return None;
        }
        if length.iter().any(|l| !l.is_finite() || *l < 0.0) {
            return None;
        }
        Some(TrackGraph {
            successor_start,
            successors,
            placement,
            length,
        })
    }

    pub fn edges(&self) -> usize {
        self.placement.len()
    }

    pub fn successors(&self, edge: u32) -> &[u32] {
        let e = edge as usize;
        let start = self.successor_start[e] as usize;
        let end = self.successor_start[e + 1] as usize;
        &self.successors[start..end]
    }

    fn length_of(&self, edges: &[u32]) -> f64 {
        edges.iter().map(|&e| self.length[e as usize]).sum()
    }

    fn piece(&self, edge: u32) -> u32 {
        self.placement[edge as usize]
    }
}

pub fn reverse(edge: u32) -> u32 {
    edge ^ 1
}

struct Walk {
    path: Vec<u32>,
    choice: Vec<usize>,
}

fn loops_from(graph: &TrackGraph, start: u32, budget: &mut u32, out: &mut Vec<Vec<u32>>) {
    let mut used = vec![false; graph.edges() / 2];
    let mut walk = Walk {
        path: vec![start],
        choice: vec![0],
    };
    used[(start / 2) as usize] = true;
    let mut found = 0;
    while let Some(&last) = walk.path.last() {
        if *budget == 0 || found >= LOOP_CANDIDATES {
            return;
        }
        let depth = walk.path.len() - 1;
        let next = graph.successors(last);
        if walk.choice[depth] >= next.len() {
            used[(last / 2) as usize] = false;
            walk.path.pop();
            walk.choice.pop();
            continue;
        }
        let edge = next[walk.choice[depth]];
        walk.choice[depth] += 1;
        *budget -= 1;
        if edge == start {
            if !out.contains(&walk.path) {
                out.push(walk.path.clone());
                found += 1;
            }
            continue;
        }
        if used[(edge / 2) as usize] {
            continue;
        }
        used[(edge / 2) as usize] = true;
        walk.path.push(edge);
        walk.choice.push(0);
    }
}

fn ends_from(graph: &TrackGraph, from: u32, budget: &mut u32) -> Vec<Vec<u32>> {
    let mut out: Vec<Vec<u32>> = Vec::new();
    let mut used = vec![false; graph.edges() / 2];
    let mut walk = Walk {
        path: vec![from],
        choice: vec![0],
    };
    used[(from / 2) as usize] = true;
    while let Some(&last) = walk.path.last() {
        if *budget == 0 || out.len() >= ROUTES_PER_TRAIN {
            break;
        }
        let depth = walk.path.len() - 1;
        let next = graph.successors(last);
        if next.is_empty() && walk.choice[depth] == 0 {
            out.push(walk.path.clone());
            walk.choice[depth] = usize::MAX;
        }
        if walk.choice[depth] >= next.len() {
            used[(last / 2) as usize] = false;
            walk.path.pop();
            walk.choice.pop();
            continue;
        }
        let edge = next[walk.choice[depth]];
        walk.choice[depth] += 1;
        *budget -= 1;
        if used[(edge / 2) as usize] {
            continue;
        }
        used[(edge / 2) as usize] = true;
        walk.path.push(edge);
        walk.choice.push(0);
    }
    out
}

fn shuttle(graph: &TrackGraph, start: u32, ahead: &[u32], behind: &[u32]) -> TrainRoute {
    let mut forward: Vec<u32> = behind.iter().skip(1).rev().map(|&e| reverse(e)).collect();
    forward.extend_from_slice(ahead);
    let length = graph.length_of(&forward);
    let mut edges = forward.clone();
    edges.extend(forward.iter().rev().map(|&e| reverse(e)));
    let at = edges.iter().position(|&e| e == start).unwrap_or(0);
    edges.rotate_left(at);
    TrainRoute {
        kind: RouteKind::Shuttle,
        behind: false,
        edges,
        length,
    }
}

pub fn routes_for(graph: &TrackGraph, start: u32) -> Vec<TrainRoute> {
    if start as usize >= graph.edges() {
        return Vec::new();
    }
    let mut loop_budget = LOOP_SEARCH_BUDGET;
    let mut routes = Vec::new();
    for (from, behind) in [(start, false), (reverse(start), true)] {
        let mut loops = Vec::new();
        loops_from(graph, from, &mut loop_budget, &mut loops);
        for edges in loops {
            let length = graph.length_of(&edges);
            routes.push(TrainRoute {
                kind: RouteKind::Loop,
                behind,
                edges,
                length,
            });
        }
    }
    if routes.is_empty() {
        let mut shuttle_budget = SHUTTLE_SEARCH_BUDGET;
        let ahead = ends_from(graph, start, &mut shuttle_budget);
        let behind = ends_from(graph, reverse(start), &mut shuttle_budget);
        for a in &ahead {
            for b in &behind {
                let clash = a.iter().any(|&e| b.iter().skip(1).any(|&o| o / 2 == e / 2));
                if clash {
                    continue;
                }
                routes.push(shuttle(graph, start, a, b));
            }
        }
    }
    routes.sort_by(|a, b| {
        (a.kind == RouteKind::Shuttle)
            .cmp(&(b.kind == RouteKind::Shuttle))
            .then(a.behind.cmp(&b.behind))
            .then(a.length.total_cmp(&b.length))
    });
    routes.truncate(ROUTES_PER_TRAIN);
    routes
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Leaving {
    #[default]
    No,
    Turned,
    Moving,
}

#[derive(Clone, Debug, Default)]
struct Runner {
    routes: Vec<TrainRoute>,
    chosen: Option<usize>,
    cursor: usize,
    turning: bool,
    leaving: Leaving,
}

struct Marks {
    stamp: u32,
    piece_stamp: Vec<u32>,
    edge_stamp: Vec<u32>,
    shared: Vec<usize>,
    along: Vec<usize>,
}

#[derive(Clone, Debug)]
pub struct Router {
    graph: TrackGraph,
    runners: Vec<Runner>,
}

impl Router {
    pub fn new(graph: TrackGraph, trains: usize) -> Router {
        Router {
            graph,
            runners: vec![Runner::default(); trains],
        }
    }

    pub fn trains(&self) -> usize {
        self.runners.len()
    }

    pub fn find(&mut self, train: usize, edge: u32) -> Option<&[TrainRoute]> {
        let routes = routes_for(&self.graph, edge);
        let runner = self.runners.get_mut(train)?;
        runner.routes = routes;
        runner.chosen = None;
        runner.turning = false;
        Some(&runner.routes)
    }

    pub fn routes(&self, train: usize) -> &[TrainRoute] {
        self.runners.get(train).map_or(&[], |r| r.routes.as_slice())
    }

    pub fn chosen(&self, train: usize) -> Option<usize> {
        self.runners.get(train).and_then(|r| r.chosen)
    }

    pub fn assign(&mut self, train: usize, route: Option<usize>, front: u32) -> bool {
        let Some(runner) = self.runners.get_mut(train) else {
            return false;
        };
        match route {
            None => {
                runner.chosen = None;
                runner.turning = false;
                true
            }
            Some(index) => {
                let Some(chosen) = runner.routes.get(index) else {
                    return false;
                };
                let Some(cursor) = chosen.under(front) else {
                    return false;
                };
                runner.turning = chosen.edges[cursor] != front;
                runner.leaving = Leaving::No;
                runner.cursor = cursor;
                runner.chosen = Some(index);
                true
            }
        }
    }

    fn mark(&self, train: usize, index: usize, marks: &mut Marks) {
        marks.stamp += 1;
        for &edge in &self.runners[train].routes[index].edges {
            let piece = self.graph.piece(edge) as usize;
            if marks.piece_stamp[piece] != marks.stamp {
                marks.piece_stamp[piece] = marks.stamp;
                marks.shared[piece] += 1;
            }
            let e = edge as usize;
            if marks.edge_stamp[e] != marks.stamp {
                marks.edge_stamp[e] = marks.stamp;
                marks.along[e] += 1;
            }
        }
    }

    fn overlap(&self, route: &TrainRoute, marks: &Marks) -> (usize, usize) {
        let mut shared = 0;
        let mut opposed = 0;
        for &edge in &route.edges {
            shared += marks.shared[self.graph.piece(edge) as usize];
            opposed += marks.along[reverse(edge) as usize];
        }
        (shared, opposed)
    }

    pub fn dispatch(&mut self, fronts: &[u32]) -> usize {
        let mut assigned = 0;
        let pieces = self
            .graph
            .placement
            .iter()
            .map(|&p| p as usize + 1)
            .max()
            .unwrap_or(0);
        let mut marks = Marks {
            stamp: 0,
            piece_stamp: vec![0; pieces],
            edge_stamp: vec![0; self.graph.edges()],
            shared: vec![0; pieces],
            along: vec![0; self.graph.edges()],
        };
        for (train, &front) in fronts.iter().enumerate().take(self.runners.len()) {
            if front as usize >= self.graph.edges() {
                self.assign(train, None, front);
                continue;
            }
            let mut best: Option<(usize, (usize, usize, bool, bool))> = None;
            for (index, route) in self.runners[train].routes.iter().enumerate() {
                if route.under(front).is_none() {
                    continue;
                }
                let (shared, opposed) = self.overlap(route, &marks);
                let key = (
                    opposed,
                    shared,
                    route.kind == RouteKind::Shuttle,
                    route.behind,
                );
                if best.is_none_or(|(_, b)| key < b) {
                    best = Some((index, key));
                }
            }
            if let Some((index, _)) = best {
                if self.assign(train, Some(index), front) {
                    self.mark(train, index, &mut marks);
                    assigned += 1;
                }
            }
        }
        assigned
    }

    fn route(&self, train: usize) -> Option<&TrainRoute> {
        let runner = self.runners.get(train)?;
        runner.routes.get(runner.chosen?)
    }

    fn locate(&mut self, train: usize, edge: u32) -> Option<usize> {
        let runner = &self.runners[train];
        let route = &runner.routes[runner.chosen?];
        let n = route.edges.len();
        for step in 0..n {
            let at = (runner.cursor + step) % n;
            if route.edges[at] == edge {
                self.runners[train].cursor = at;
                return Some(at);
            }
        }
        None
    }

    pub fn follow(&mut self, train: usize, edge: u32) -> Follow {
        if self.route(train).is_none() {
            return Follow::Off;
        }
        let Some(at) = self.locate(train, edge) else {
            return Follow::Off;
        };
        let Some(route) = self.route(train) else {
            return Follow::Off;
        };
        let next = route.edges[(at + 1) % route.edges.len()];
        if next == reverse(edge) {
            Follow::Turn
        } else if self.graph.successors(edge).contains(&next) {
            Follow::Next(next)
        } else {
            Follow::Off
        }
    }

    pub fn motion(&mut self, train: usize, front: u32, offset: f64, stopped: bool) -> Motion {
        if self.route(train).is_none() {
            return Motion::Manual;
        }
        if self.runners[train].turning {
            return if stopped { Motion::Turn } else { Motion::Hold };
        }
        let follow = self.follow(train, front);
        let runner = &mut self.runners[train];
        let at_turn =
            follow == Follow::Turn && self.graph.length[front as usize] - offset <= TURN_REACH_LDU;
        runner.leaving = match runner.leaving {
            Leaving::Turned if at_turn && stopped => Leaving::Turned,
            Leaving::Turned | Leaving::Moving if at_turn && !stopped => Leaving::Moving,
            _ => Leaving::No,
        };
        match follow {
            Follow::Off => Motion::Lost,
            _ if !at_turn || runner.leaving != Leaving::No => Motion::Run,
            _ if stopped => Motion::Turn,
            _ => Motion::Hold,
        }
    }

    pub fn turned(&mut self, train: usize, front: u32) {
        if self.route(train).is_none() {
            return;
        }
        self.runners[train].turning = false;
        self.runners[train].leaving = Leaving::Turned;
        if self.locate(train, front).is_none() {
            self.runners[train].chosen = None;
        }
    }
}
