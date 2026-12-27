use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::clearance::{
    studless_top_blocker, Clearance, ClearanceError, Placed, NO_OBSTACLE, RUN_CROSSING,
};
use crate::kit::{add_rotated, normalize_heading, KitFrames, Placement, COEFFICIENTS, HEADINGS};
use crate::polygon::{boxes_overlap, plane_hypot, polygons_overlap};

const TABLE_DEPTH: u32 = 7;
const FALLBACK_TABLE_DEPTH: u32 = 10;
const SEARCH_NODES: u32 = 4096;
const SUPPORT_QUESTION_WORK: usize = 1;
const DETOUR_PIECES: f64 = 3.0 * HEADINGS as f64;
const BOUND_SLACK: f64 = 1e-9;
const PIECE_COST: f64 = 1e6;
const SEGMENT_COST: f64 = 1e-3;
const ORIGIN: [f64; COEFFICIENTS] = [0.0; COEFFICIENTS];

type Coefficients = [f64; COEFFICIENTS];
type Key = [i32; COEFFICIENTS + 1];
type PiecesLeft = Rc<FxHashMap<Key, u32>>;

fn key_of(coefficients: &Coefficients, heading: usize) -> Key {
    let mut key = [0; COEFFICIENTS + 1];
    key[0] = heading as i32;
    for (slot, &c) in key[1..].iter_mut().zip(coefficients) {
        *slot = c as i64 as i32;
    }
    key
}

fn heading_steps(a: usize, b: usize) -> usize {
    let d = normalize_heading(a as i32 - b as i32);
    d.min(HEADINGS - d)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClosureEnds {
    pub start_heading: usize,
    pub origin_x: f64,
    pub origin_z: f64,
    pub final_coefficients: Coefficients,
    pub final_heading: usize,
    pub start_owner: i32,
    pub goal_owner: i32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Algebraic {
    pub run: Option<Vec<u8>>,
    pub fewest_pieces: f64,
    pub within_turns: Vec<Vec<u8>>,
    pub arc_left_ldu: f64,
}

const BUDGET_SLACK_PIECES: f64 = 2.0;

impl Default for Algebraic {
    fn default() -> Self {
        Algebraic {
            run: None,
            fewest_pieces: 0.0,
            within_turns: Vec::new(),
            arc_left_ldu: f64::INFINITY,
        }
    }
}

impl Algebraic {
    fn leaves_room_to_search(&self) -> bool {
        self.fewest_pieces != f64::INFINITY
    }

    fn piece_budget(&self, kit: &KitFrames) -> f64 {
        if self.arc_left_ldu == f64::INFINITY {
            return f64::INFINITY;
        }
        (self.arc_left_ldu.max(0.0) / kit.min_length_ldu).ceil() + BUDGET_SLACK_PIECES
    }

    fn within_budget(&self, kit: &KitFrames, moves: &[u8]) -> bool {
        moves.len() as f64 <= self.piece_budget(kit)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Exact(Vec<u8>),
    Blocked(i32),
    Limit,
    Refused(ClearanceError),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SupportQuery {
    pub frame: u8,
    pub heading: u8,
    pub coefficients: [i64; COEFFICIENTS],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClearQuery {
    pub piece: SupportQuery,
    pub blocker: i32,
}

impl ClearQuery {
    pub fn placement(&self, kit: &KitFrames, ends: &ClosureEnds) -> Placement {
        kit.placement(
            self.piece.frame as usize,
            i32::from(self.piece.heading),
            &self.piece.coefficients.map(|c| c as f64),
            ends.origin_x,
            ends.origin_z,
        )
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Done(Outcome),
    NeedSupport(SupportQuery),
    NeedClearing(ClearQuery),
    Pending,
}

enum Halt {
    Need(SupportQuery),
    Clear(ClearQuery),
    Refused(ClearanceError),
}

impl From<ClearanceError> for Halt {
    fn from(error: ClearanceError) -> Self {
        Halt::Refused(error)
    }
}

#[derive(Clone, Copy)]
struct Laid {
    frame: usize,
    heading: usize,
    x: f64,
    z: f64,
}

struct Site<'a> {
    kit: &'a KitFrames,
    clearance: &'a Clearance,
    studless_tops: &'a Clearance,
    ends: &'a ClosureEnds,
    answers: &'a FxHashMap<SupportQuery, bool>,
    clears: Option<&'a FxHashMap<ClearQuery, bool>>,
    fallback_table: &'a OnceCell<PiecesLeft>,
    skipped: RefCell<Vec<i32>>,
    piece_budget: f64,
}

impl Site<'_> {
    fn world_of(&self, coefficients: &Coefficients) -> (f64, f64) {
        let (x, z) = self.kit.coefficients_ldu(coefficients);
        (self.ends.origin_x + x, self.ends.origin_z + z)
    }

    fn is_final(&self, coefficients: &Coefficients, heading: usize) -> bool {
        heading == self.ends.final_heading && *coefficients == self.ends.final_coefficients
    }

    fn solid_blocker(
        &self,
        placed: Placed<'_>,
        joined: [i32; 2],
        frame: usize,
        heading: usize,
        at: &Coefficients,
    ) -> Result<i32, Halt> {
        let Some(clears) = self.clears else {
            return Ok(self.clearance.blocker(placed, joined)?);
        };
        let piece = SupportQuery {
            frame: frame as u8,
            heading: heading as u8,
            coefficients: at.map(|c| c as i64),
        };
        let mut skipped = self.skipped.borrow_mut();
        skipped.clear();
        loop {
            let blocker = self.clearance.blocker_except(placed, &joined, &skipped)?;
            if blocker == NO_OBSTACLE {
                return Ok(NO_OBSTACLE);
            }
            let query = ClearQuery { piece, blocker };
            match clears.get(&query) {
                None => return Err(Halt::Clear(query)),
                Some(true) => skipped.push(blocker),
                Some(false) => return Ok(blocker),
            }
        }
    }

    fn laid_blocker(
        &self,
        laid: Laid,
        at: &Coefficients,
        first: bool,
        last: bool,
    ) -> Result<i32, Halt> {
        let Laid {
            frame,
            heading,
            x,
            z,
        } = laid;
        let start_owner = if first {
            self.ends.start_owner
        } else {
            NO_OBSTACLE
        };
        let goal_owner = if last {
            self.ends.goal_owner
        } else {
            NO_OBSTACLE
        };
        let piece = &self.kit.frames[frame];
        let placed = Placed {
            outline: piece.outline(heading),
            bounds: &piece.boxes[heading],
            x,
            z,
        };
        let joined = [start_owner, goal_owner];
        let solid = self.solid_blocker(placed, joined, frame, heading, at)?;
        if solid != NO_OBSTACLE {
            return Ok(solid);
        }
        let top = self
            .studless_tops
            .blocker_beside_joins(placed, self.clearance, joined)?;
        if top == NO_OBSTACLE {
            return Ok(NO_OBSTACLE);
        }
        let query = SupportQuery {
            frame: frame as u8,
            heading: heading as u8,
            coefficients: at.map(|c| c as i64),
        };
        match self.answers.get(&query) {
            None => Err(Halt::Need(query)),
            Some(true) => Ok(NO_OBSTACLE),
            Some(false) => Ok(studless_top_blocker(top)),
        }
    }

    fn pieces_meet(&self, a: Laid, b: Laid) -> bool {
        let a_frame = &self.kit.frames[a.frame];
        let b_frame = &self.kit.frames[b.frame];
        let b_box = &b_frame.boxes[b.heading];
        let shifted = [
            b_box[0] + b.x,
            b_box[1] + b.z,
            b_box[2] + b.x,
            b_box[3] + b.z,
        ];
        if !boxes_overlap(&a_frame.boxes[a.heading], a.x, a.z, &shifted) {
            return false;
        }
        polygons_overlap(
            a_frame.outline(a.heading),
            a.x,
            a.z,
            b_frame.outline(b.heading),
            b.x,
            b.z,
        )
    }

    fn ends_blocker(&self) -> Result<i32, Halt> {
        let mut first_free = false;
        let mut last_free = false;
        let mut first_blocker = NO_OBSTACLE;
        let mut last_blocker = NO_OBSTACLE;
        let (x, z) = self.world_of(&ORIGIN);
        let start_heading = self.ends.start_heading;
        for (frame, piece) in self.kit.frames.iter().enumerate() {
            let mut after = [0.0; COEFFICIENTS];
            add_rotated(&piece.delta, start_heading as i32, &mut after, 1.0);
            let last = self.is_final(&after, normalize_heading(start_heading as i32 + piece.turn));
            let at_start = self.laid_blocker(
                Laid {
                    frame,
                    heading: start_heading,
                    x,
                    z,
                },
                &ORIGIN,
                true,
                last,
            )?;
            if at_start == NO_OBSTACLE {
                first_free = true;
            } else if first_blocker == NO_OBSTACLE {
                first_blocker = at_start;
            }
            let heading = normalize_heading(self.ends.final_heading as i32 - piece.turn);
            let mut before = self.ends.final_coefficients;
            add_rotated(&piece.delta, heading as i32, &mut before, -1.0);
            let first = heading == start_heading && before.iter().all(|&c| c == 0.0);
            let (bx, bz) = self.world_of(&before);
            let at_goal = self.laid_blocker(
                Laid {
                    frame,
                    heading,
                    x: bx,
                    z: bz,
                },
                &before,
                first,
                true,
            )?;
            if at_goal == NO_OBSTACLE {
                last_free = true;
            } else if last_blocker == NO_OBSTACLE {
                last_blocker = at_goal;
            }
        }
        if !first_free {
            return Ok(first_blocker);
        }
        Ok(if last_free { NO_OBSTACLE } else { last_blocker })
    }

    fn first_blocker(&self, moves: &[u8]) -> Result<i32, Halt> {
        let mut coefficients = [0.0; COEFFICIENTS];
        let mut laid: Vec<Laid> = Vec::with_capacity(moves.len());
        let mut heading = self.ends.start_heading;
        for (i, &frame) in moves.iter().enumerate() {
            let frame = frame as usize;
            let (x, z) = self.world_of(&coefficients);
            let here = Laid {
                frame,
                heading,
                x,
                z,
            };
            let last = i == moves.len() - 1;
            let blocker = self.laid_blocker(here, &coefficients, i == 0, last)?;
            if blocker != NO_OBSTACLE {
                return Ok(blocker);
            }
            for &earlier in laid.iter().take(i.saturating_sub(1)) {
                if self.pieces_meet(here, earlier) {
                    return Ok(RUN_CROSSING);
                }
            }
            laid.push(here);
            let piece = &self.kit.frames[frame];
            add_rotated(&piece.delta, heading as i32, &mut coefficients, 1.0);
            heading = normalize_heading(heading as i32 + piece.turn);
        }
        Ok(NO_OBSTACLE)
    }

    fn cost_of(&self, moves: &[u8]) -> f64 {
        let mut cost = 0.0;
        let mut previous = None;
        for &frame in moves {
            cost += PIECE_COST + self.kit.frames[frame as usize].length_ldu;
            if Some(frame) != previous {
                cost += SEGMENT_COST;
            }
            previous = Some(frame);
        }
        cost
    }
}

#[derive(Clone, Copy)]
struct Child {
    coefficients: Coefficients,
    heading: usize,
    pieces: u32,
    cost: f64,
    parent: Option<u32>,
    frame: Option<u8>,
}

#[derive(Clone, Copy)]
struct Node {
    coefficients: Coefficients,
    heading: usize,
    x: f64,
    z: f64,
    pieces: u32,
    cost: f64,
    parent: Option<u32>,
    frame: Option<u8>,
    priority: f64,
}

#[derive(Clone, Default)]
struct NodeHeap {
    items: Vec<(f64, u32)>,
}

impl NodeHeap {
    fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    fn push(&mut self, node: u32, priority: f64) {
        let mut i = self.items.len();
        self.items.push((priority, node));
        while i > 0 {
            let parent = (i - 1) >> 1;
            let above = self.items[parent];
            if above.0 <= priority {
                break;
            }
            self.items[i] = above;
            i = parent;
        }
        self.items[i] = (priority, node);
    }

    fn pop(&mut self) -> Option<u32> {
        let top = self.items.first()?.1;
        let last = self.items.pop()?;
        if self.items.is_empty() {
            return Some(top);
        }
        let mut i = 0;
        loop {
            let left = 2 * i + 1;
            if left >= self.items.len() {
                break;
            }
            let mut child = left;
            if let Some(right) = self.items.get(left + 1) {
                if right.0 < self.items[left].0 {
                    child = left + 1;
                }
            }
            let child_item = self.items[child];
            if child_item.0 >= last.0 {
                break;
            }
            self.items[i] = child_item;
            i = child;
        }
        self.items[i] = last;
        Some(top)
    }
}

#[derive(Clone)]
struct Candidate {
    moves: Vec<u8>,
    cost: f64,
}

#[derive(Clone, Copy)]
struct Link {
    parent: Option<u32>,
    laid_box: [f64; 4],
}

#[derive(Clone)]
struct Search {
    table: PiecesLeft,
    table_depth: u32,
    nodes: Vec<Node>,
    links: Vec<Link>,
    open: NodeHeap,
    best: FxHashMap<Key, Vec<(Option<u8>, f64)>>,
    final_x: f64,
    final_z: f64,
    lower_bound: f64,
    ceiling: f64,
    piece_cap: f64,
    expanded: u32,
    current: Option<u32>,
    next_frame: usize,
    saw_blocked_join: bool,
    one_per_spot: bool,
}

enum SearchEnd {
    Found(Vec<u8>),
    Exhausted,
    Limit,
}

fn pieces_to_the_end(site: &Site<'_>, most: u32) -> PiecesLeft {
    let ends = site.ends;
    let mut table = FxHashMap::default();
    let mut frontier = vec![(ends.final_coefficients, ends.final_heading)];
    table.insert(key_of(&ends.final_coefficients, ends.final_heading), 0);
    for depth in 1..=most {
        let mut next = Vec::new();
        for (coefficients, heading) in &frontier {
            for piece in &site.kit.frames {
                let before = normalize_heading(*heading as i32 - piece.turn);
                let mut previous = *coefficients;
                add_rotated(&piece.delta, before as i32, &mut previous, -1.0);
                let key = key_of(&previous, before);
                if table.contains_key(&key) {
                    continue;
                }
                table.insert(key, depth);
                next.push((previous, before));
            }
        }
        frontier = next;
    }
    Rc::new(table)
}

impl Search {
    fn new(
        site: &Site<'_>,
        table: PiecesLeft,
        table_depth: u32,
        lower_bound: f64,
        ceiling: f64,
    ) -> Self {
        let (final_x, final_z) = site.world_of(&site.ends.final_coefficients);
        let mut search = Search {
            table,
            table_depth,
            nodes: Vec::new(),
            links: Vec::new(),
            open: NodeHeap::default(),
            best: FxHashMap::default(),
            final_x,
            final_z,
            lower_bound,
            ceiling,
            piece_cap: 0.0,
            expanded: 0,
            current: None,
            next_frame: 0,
            saw_blocked_join: false,
            one_per_spot: false,
        };
        let root_key = key_of(&ORIGIN, site.ends.start_heading);
        let root = search.node(
            site,
            &root_key,
            Child {
                coefficients: ORIGIN,
                heading: site.ends.start_heading,
                pieces: 0,
                cost: 0.0,
                parent: None,
                frame: None,
            },
        );
        search.piece_cap =
            ((root.priority / PIECE_COST).floor() + DETOUR_PIECES).min(site.piece_budget);
        search.nodes.push(root);
        search.links.push(Link {
            parent: None,
            laid_box: [0.0; 4],
        });
        search.open.push(0, root.priority);
        search.reached(root_key, None, 0.0);
        search
    }

    fn remaining(
        &self,
        site: &Site<'_>,
        key: &Key,
        heading: usize,
        (x, z): (f64, f64),
        pieces: u32,
    ) -> f64 {
        let bound = match self.table.get(key) {
            Some(&depth) => f64::from(depth),
            None => {
                let steps = heading_steps(heading, site.ends.final_heading) as f64;
                let reach = (plane_hypot(self.final_x - x, self.final_z - z)
                    / site.kit.max_step_ldu
                    - BOUND_SLACK)
                    .ceil();
                f64::from(self.table_depth + 1).max(steps).max(reach)
            }
        };
        bound.max(self.lower_bound - f64::from(pieces))
    }

    fn node(&self, site: &Site<'_>, key: &Key, child: Child) -> Node {
        let (x, z) = site.world_of(&child.coefficients);
        let left = self.remaining(site, key, child.heading, (x, z), child.pieces);
        Node {
            coefficients: child.coefficients,
            heading: child.heading,
            x,
            z,
            pieces: child.pieces,
            cost: child.cost,
            parent: child.parent,
            frame: child.frame,
            priority: child.cost + left * (PIECE_COST + site.kit.min_length_ldu),
        }
    }

    fn piece_blocked(
        &self,
        site: &Site<'_>,
        at: &Node,
        frame: usize,
        last: bool,
    ) -> Result<bool, Halt> {
        let here = Laid {
            frame,
            heading: at.heading,
            x: at.x,
            z: at.z,
        };
        if site.laid_blocker(here, &at.coefficients, at.parent.is_none(), last)? != NO_OBSTACLE {
            return Ok(true);
        }
        let piece = &site.kit.frames[frame];
        let piece_box = &piece.boxes[at.heading];
        let mut earlier = at.parent;
        while let Some(index) = earlier {
            let link = self.links[index as usize];
            let Some(laid_from) = link.parent else {
                break;
            };
            if boxes_overlap(piece_box, at.x, at.z, &link.laid_box) {
                let node = &self.nodes[index as usize];
                let from = &self.nodes[laid_from as usize];
                if let Some(earlier_frame) = node.frame {
                    if polygons_overlap(
                        piece.outline(at.heading),
                        at.x,
                        at.z,
                        site.kit.frames[earlier_frame as usize].outline(from.heading),
                        from.x,
                        from.z,
                    ) {
                        return Ok(true);
                    }
                }
            }
            earlier = link.parent;
        }
        Ok(false)
    }

    fn run_of(&self, end: u32) -> Vec<u8> {
        let mut moves = Vec::new();
        let mut node = Some(end);
        while let Some(index) = node {
            let current = &self.nodes[index as usize];
            if current.parent.is_none() {
                break;
            }
            if let Some(frame) = current.frame {
                moves.push(frame);
            }
            node = current.parent;
        }
        moves.reverse();
        moves
    }

    fn advance(&mut self, site: &Site<'_>, budget: &mut u32) -> Result<Option<SearchEnd>, Halt> {
        loop {
            let current = match self.current {
                Some(current) => current,
                None => {
                    if self.open.is_empty() {
                        return Ok(Some(SearchEnd::Exhausted));
                    }
                    if self.expanded == SEARCH_NODES {
                        return Ok(Some(SearchEnd::Limit));
                    }
                    if *budget == 0 {
                        return Ok(None);
                    }
                    *budget -= 1;
                    let Some(current) = self.open.pop() else {
                        return Ok(Some(SearchEnd::Exhausted));
                    };
                    let node = self.nodes[current as usize];
                    if node.priority >= self.ceiling {
                        return Ok(Some(SearchEnd::Exhausted));
                    }
                    if node.parent.is_some() && site.is_final(&node.coefficients, node.heading) {
                        return Ok(Some(SearchEnd::Found(self.run_of(current))));
                    }
                    let key = key_of(&node.coefficients, node.heading);
                    if self.outranked(&key, node.frame, node.cost, false) {
                        self.expanded += 1;
                        continue;
                    }
                    self.current = Some(current);
                    self.next_frame = 0;
                    current
                }
            };
            self.expand(site, current)?;
            self.current = None;
            self.expanded += 1;
        }
    }

    fn outranked(&self, key: &Key, frame: Option<u8>, cost: f64, ties: bool) -> bool {
        self.best.get(key).is_some_and(|reached| {
            reached.iter().any(|&(ending, seen)| {
                if self.one_per_spot || ending == frame {
                    seen < cost || (ties && seen == cost)
                } else {
                    seen + SEGMENT_COST <= cost
                }
            })
        })
    }

    fn reached(&mut self, key: Key, frame: Option<u8>, cost: f64) {
        let reached = self.best.entry(key).or_default();
        reached.retain(|&(ending, _)| !self.one_per_spot && ending != frame);
        reached.push((frame, cost));
    }

    fn expand(&mut self, site: &Site<'_>, current: u32) -> Result<(), Halt> {
        let node = self.nodes[current as usize];
        for frame in self.next_frame..site.kit.frames.len() {
            self.next_frame = frame;
            let piece = &site.kit.frames[frame];
            let pieces = node.pieces + 1;
            if f64::from(pieces) > self.piece_cap {
                continue;
            }
            let mut coefficients = node.coefficients;
            add_rotated(&piece.delta, node.heading as i32, &mut coefficients, 1.0);
            let heading = normalize_heading(node.heading as i32 + piece.turn);
            let ending = Some(frame as u8);
            let segment = if node.frame == ending {
                0.0
            } else {
                SEGMENT_COST
            };
            let cost = node.cost + PIECE_COST + piece.length_ldu + segment;
            let key = key_of(&coefficients, heading);
            if self.outranked(&key, ending, cost, true) {
                continue;
            }
            let last = site.is_final(&coefficients, heading);
            if self.piece_blocked(site, &node, frame, last)? {
                if last {
                    self.saw_blocked_join = true;
                }
                continue;
            }
            let child = self.node(
                site,
                &key,
                Child {
                    coefficients,
                    heading,
                    pieces,
                    cost,
                    parent: Some(current),
                    frame: ending,
                },
            );
            if child.priority >= self.ceiling {
                continue;
            }
            self.reached(key, ending, cost);
            let index = self.nodes.len() as u32;
            let priority = child.priority;
            let laid = &piece.boxes[node.heading];
            self.nodes.push(child);
            self.links.push(Link {
                parent: Some(current),
                laid_box: [
                    laid[0] + node.x,
                    laid[1] + node.z,
                    laid[2] + node.x,
                    laid[3] + node.z,
                ],
            });
            self.open.push(index, priority);
        }
        Ok(())
    }
}

#[derive(Clone)]
struct Prepared {
    blocker: i32,
    saw_blocked_join: bool,
    incumbent: Option<Candidate>,
}

#[derive(Clone)]
enum Stage {
    Run,
    Ends,
    Candidates,
}

#[derive(Clone)]
struct Preparing {
    stage: Stage,
    blocker: i32,
    saw_blocked_join: bool,
    candidates: Vec<Candidate>,
    next: usize,
    incumbent: Option<Candidate>,
}

#[derive(Clone)]
enum Prepare {
    Pending,
    Ready(Prepared),
    Done(Outcome),
}

#[derive(Clone)]
enum Phase {
    Prepare(Box<Preparing>),
    Searching(Prepared, Box<Search>),
    Done(Outcome),
}

#[derive(Clone, Copy)]
enum Asked {
    Support(SupportQuery),
    Clearing(ClearQuery),
}

#[derive(Clone)]
pub struct ClearClosure {
    ends: ClosureEnds,
    algebraic: Algebraic,
    answers: FxHashMap<SupportQuery, bool>,
    clears: Option<FxHashMap<ClearQuery, bool>>,
    fallback_table: Rc<OnceCell<PiecesLeft>>,
    asked: Option<Asked>,
    phase: Phase,
    expanded: u32,
}

impl ClearClosure {
    pub fn new(ends: ClosureEnds, algebraic: Algebraic) -> Self {
        Self {
            ends,
            algebraic,
            answers: FxHashMap::default(),
            clears: None,
            fallback_table: Rc::default(),
            asked: None,
            phase: Phase::Prepare(Box::new(Preparing {
                stage: Stage::Run,
                blocker: NO_OBSTACLE,
                saw_blocked_join: false,
                candidates: Vec::new(),
                next: 0,
                incumbent: None,
            })),
            expanded: 0,
        }
    }

    pub fn expanded(&self) -> u32 {
        match &self.phase {
            Phase::Searching(_, search) => search.expanded,
            _ => self.expanded,
        }
    }

    pub fn placement(&self, kit: &KitFrames, query: &ClearQuery) -> Placement {
        query.placement(kit, &self.ends)
    }

    pub fn ask_clearing(&mut self) {
        self.clears.get_or_insert_with(FxHashMap::default);
    }

    pub fn answer(&mut self, yes: bool, skips: &[u32]) -> bool {
        match self.asked.take() {
            Some(Asked::Support(query)) => {
                self.answers.insert(query, yes);
                true
            }
            Some(Asked::Clearing(query)) => {
                if let Some(clears) = self.clears.as_mut() {
                    clears.insert(query, yes);
                    if yes {
                        for &blocker in skips {
                            let blocker = blocker as i32;
                            clears.insert(ClearQuery { blocker, ..query }, true);
                        }
                    }
                }
                true
            }
            None => false,
        }
    }

    pub fn advance(
        &mut self,
        kit: &KitFrames,
        clearance: &Clearance,
        studless_tops: &Clearance,
        budget: &mut u32,
    ) -> Step {
        match self.asked {
            Some(Asked::Support(query)) => return Step::NeedSupport(query),
            Some(Asked::Clearing(query)) => return Step::NeedClearing(query),
            None => {}
        }
        if *budget == 0 && !matches!(self.phase, Phase::Done(_)) {
            return Step::Pending;
        }
        let site = Site {
            kit,
            clearance,
            studless_tops,
            ends: &self.ends,
            answers: &self.answers,
            clears: self.clears.as_ref(),
            fallback_table: &self.fallback_table,
            skipped: RefCell::default(),
            piece_budget: self.algebraic.piece_budget(kit),
        };
        let phase = std::mem::replace(&mut self.phase, Phase::Done(Outcome::Limit));
        let (phase, step) = match phase {
            Phase::Done(outcome) => (Phase::Done(outcome.clone()), Step::Done(outcome)),
            Phase::Prepare(mut preparing) => {
                match prepare(&site, &self.algebraic, &mut preparing, budget) {
                    Err(Halt::Need(query)) => (Phase::Prepare(preparing), Step::NeedSupport(query)),
                    Err(Halt::Clear(query)) => {
                        (Phase::Prepare(preparing), Step::NeedClearing(query))
                    }
                    Err(Halt::Refused(error)) => {
                        let outcome = Outcome::Refused(error);
                        (Phase::Done(outcome.clone()), Step::Done(outcome))
                    }
                    Ok(Prepare::Pending) => (Phase::Prepare(preparing), Step::Pending),
                    Ok(Prepare::Done(outcome)) => {
                        (Phase::Done(outcome.clone()), Step::Done(outcome))
                    }
                    Ok(Prepare::Ready(prepared)) if !self.algebraic.leaves_room_to_search() => {
                        let outcome = finish(prepared, false, SearchEnd::Exhausted);
                        (Phase::Done(outcome.clone()), Step::Done(outcome))
                    }
                    Ok(Prepare::Ready(prepared)) => {
                        let ceiling = prepared
                            .incumbent
                            .as_ref()
                            .map_or(f64::INFINITY, |incumbent| incumbent.cost);
                        let fewest = self.algebraic.fewest_pieces;
                        let table = pieces_to_the_end(&site, TABLE_DEPTH);
                        let search =
                            Box::new(Search::new(&site, table, TABLE_DEPTH, fewest, ceiling));
                        search_step(&site, prepared, search, budget, &mut self.expanded)
                    }
                }
            }
            Phase::Searching(prepared, search) => {
                search_step(&site, prepared, search, budget, &mut self.expanded)
            }
        };
        self.asked = match step {
            Step::NeedSupport(query) => Some(Asked::Support(query)),
            Step::NeedClearing(query) => Some(Asked::Clearing(query)),
            Step::Done(_) | Step::Pending => None,
        };
        if self.asked.is_some() {
            spend(budget, SUPPORT_QUESTION_WORK);
        }
        self.phase = phase;
        step
    }
}

fn search_step(
    site: &Site<'_>,
    prepared: Prepared,
    mut search: Box<Search>,
    budget: &mut u32,
    expanded: &mut u32,
) -> (Phase, Step) {
    let advanced = search.advance(site, budget);
    *expanded = search.expanded;
    match advanced {
        Err(Halt::Need(query)) => (Phase::Searching(prepared, search), Step::NeedSupport(query)),
        Err(Halt::Clear(query)) => (
            Phase::Searching(prepared, search),
            Step::NeedClearing(query),
        ),
        Err(Halt::Refused(error)) => {
            let outcome = Outcome::Refused(error);
            (Phase::Done(outcome.clone()), Step::Done(outcome))
        }
        Ok(None) => (Phase::Searching(prepared, search), Step::Pending),
        Ok(Some(SearchEnd::Limit)) if !search.one_per_spot => {
            let Search {
                lower_bound,
                ceiling,
                ..
            } = *search;
            let table = site
                .fallback_table
                .get_or_init(|| pieces_to_the_end(site, FALLBACK_TABLE_DEPTH));
            let mut fallback = Box::new(Search::new(
                site,
                Rc::clone(table),
                FALLBACK_TABLE_DEPTH,
                lower_bound,
                ceiling,
            ));
            fallback.one_per_spot = true;
            search_step(site, prepared, fallback, budget, expanded)
        }
        Ok(Some(end)) => {
            let outcome = finish(prepared, search.saw_blocked_join, end);
            (Phase::Done(outcome.clone()), Step::Done(outcome))
        }
    }
}

fn finish(prepared: Prepared, search_saw_blocked_join: bool, end: SearchEnd) -> Outcome {
    let limit = matches!(end, SearchEnd::Limit);
    if let SearchEnd::Found(moves) = end {
        return Outcome::Exact(moves);
    }
    if let Some(incumbent) = prepared.incumbent {
        return Outcome::Exact(incumbent.moves);
    }
    if limit && !prepared.saw_blocked_join && !search_saw_blocked_join {
        return Outcome::Limit;
    }
    Outcome::Blocked(prepared.blocker)
}

fn cheapest_first(site: &Site<'_>, runs: &[Vec<u8>]) -> Vec<Candidate> {
    let mut candidates: Vec<Candidate> = runs
        .iter()
        .map(|moves| Candidate {
            moves: moves.clone(),
            cost: site.cost_of(moves),
        })
        .collect();
    brick_math::sort_by(&mut candidates, |a, b| a.cost.total_cmp(&b.cost));
    candidates
}

fn spend(budget: &mut u32, pieces: usize) {
    *budget = budget.saturating_sub(u32::try_from(pieces.max(1)).unwrap_or(u32::MAX));
}

fn prepare(
    site: &Site<'_>,
    algebraic: &Algebraic,
    preparing: &mut Preparing,
    budget: &mut u32,
) -> Result<Prepare, Halt> {
    loop {
        if *budget == 0 {
            return Ok(Prepare::Pending);
        }
        match preparing.stage {
            Stage::Run => {
                if let Some(run) = algebraic
                    .run
                    .as_ref()
                    .filter(|run| algebraic.within_budget(site.kit, run))
                {
                    preparing.blocker = site.first_blocker(run)?;
                    spend(budget, run.len());
                    if preparing.blocker == NO_OBSTACLE {
                        return Ok(Prepare::Done(Outcome::Exact(run.clone())));
                    }
                }
                preparing.stage = Stage::Ends;
            }
            Stage::Ends => {
                let ends = site.ends_blocker()?;
                spend(budget, site.kit.frames.len());
                if ends != NO_OBSTACLE {
                    return Ok(Prepare::Done(Outcome::Blocked(ends)));
                }
                preparing.saw_blocked_join = algebraic.run.is_some();
                preparing.candidates = cheapest_first(site, &algebraic.within_turns);
                preparing
                    .candidates
                    .retain(|candidate| algebraic.within_budget(site.kit, &candidate.moves));
                preparing.stage = Stage::Candidates;
            }
            Stage::Candidates => {
                let Some(candidate) = preparing.candidates.get(preparing.next) else {
                    return Ok(prepared(algebraic, preparing));
                };
                let hit = site.first_blocker(&candidate.moves)?;
                spend(budget, candidate.moves.len());
                if hit == NO_OBSTACLE {
                    preparing.incumbent = Some(preparing.candidates.swap_remove(preparing.next));
                    return Ok(prepared(algebraic, preparing));
                }
                if preparing.blocker == NO_OBSTACLE {
                    preparing.blocker = hit;
                }
                preparing.saw_blocked_join = true;
                preparing.next += 1;
            }
        }
    }
}

fn prepared(algebraic: &Algebraic, preparing: &mut Preparing) -> Prepare {
    let incumbent = preparing.incumbent.take();
    if let Some(found) = &incumbent {
        if found.moves.len() as f64 <= algebraic.fewest_pieces {
            return Prepare::Done(Outcome::Exact(found.moves.clone()));
        }
    }
    Prepare::Ready(Prepared {
        blocker: preparing.blocker,
        saw_blocked_join: preparing.saw_blocked_join,
        incumbent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::Frame;

    const STRAIGHT_STUDS: f64 = 16.0;
    const STRAIGHT_LDU: f64 = 320.0;

    fn straight_kit() -> KitFrames {
        let outline = vec![
            0.0,
            -10.0,
            STRAIGHT_LDU,
            -10.0,
            STRAIGHT_LDU,
            10.0,
            0.0,
            10.0,
        ];
        let mut delta = [0.0; COEFFICIENTS];
        delta[0] = STRAIGHT_STUDS;
        let frame = Frame::new(
            delta,
            0,
            STRAIGHT_LDU,
            [[0.0, -10.0, STRAIGHT_LDU, 10.0]; HEADINGS],
            vec![outline; HEADINGS],
        );
        let mut basis_x = [0.0; COEFFICIENTS];
        let mut basis_z = [0.0; COEFFICIENTS];
        basis_x[0] = 1.0;
        basis_z[4] = 1.0;
        KitFrames {
            frames: vec![frame],
            max_step_ldu: STRAIGHT_LDU,
            min_length_ldu: STRAIGHT_LDU,
            basis_x,
            basis_z,
        }
    }

    fn close(arc_left_ldu: f64, straights: f64) -> Outcome {
        let kit = straight_kit();
        let mut final_coefficients = [0.0; COEFFICIENTS];
        final_coefficients[0] = STRAIGHT_STUDS * straights;
        let ends = ClosureEnds {
            start_heading: 0,
            origin_x: 0.0,
            origin_z: 0.0,
            final_coefficients,
            final_heading: 0,
            start_owner: NO_OBSTACLE,
            goal_owner: NO_OBSTACLE,
        };
        let algebraic = Algebraic {
            run: None,
            fewest_pieces: 0.0,
            within_turns: Vec::new(),
            arc_left_ldu,
        };
        let mut closure = ClearClosure::new(ends, algebraic);
        let clearance = Clearance::default();
        let tops = Clearance::default();
        let mut budget = u32::MAX;
        match closure.advance(&kit, &clearance, &tops, &mut budget) {
            Step::Done(outcome) => outcome,
            Step::NeedSupport(_) | Step::NeedClearing(_) | Step::Pending => {
                panic!("an open closure settles at once")
            }
        }
    }

    #[test]
    fn a_closure_of_exactly_the_budget_is_laid_and_one_piece_more_is_not() {
        let three_piece_budget = STRAIGHT_LDU;
        assert_eq!(
            close(three_piece_budget, 3.0),
            Outcome::Exact(vec![0, 0, 0])
        );
        assert_eq!(
            close(three_piece_budget, 4.0),
            Outcome::Blocked(NO_OBSTACLE)
        );
        assert_eq!(close(f64::INFINITY, 4.0), Outcome::Exact(vec![0, 0, 0, 0]));
    }
}
