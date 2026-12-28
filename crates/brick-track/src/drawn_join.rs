use std::f64::consts::PI;

use brick_math::trig::{atan2, cos, sin};
use brick_math::zeta16::Pose16;
use rustc_hash::{FxHashMap, FxHashSet};

use crate::clearance::{Placed, NO_OBSTACLE};
use crate::kit::{add_rotated, normalize_heading, KitFrames, COEFFICIENTS, HEADINGS};
use crate::polygon::{boxes_overlap, plane_hypot, polygons_overlap, HEADING_RADIANS};
use crate::stroke::{
    exit_ldu, heading_error, piece_placement, pose_ldu, tightest_radius, Asked, FollowStart,
    Followed, Goal, StrokeError, StrokePath, StrokeSite, MAX_FOLLOWED_PIECES, NO_FRAME,
};

const MOST_ALONGSIDE: usize = 64;
const MOST_RUNS: usize = 64;
const MOST_ROUNDS: usize = 12;
const REACH_PIECES: f64 = 1.5;
const MEETING_SLACK_PIECES: f64 = 1.5;
const MAX_HEADING_ERROR: f64 = 1.0;
const DISTANCE_COST: f64 = 8.0;
const HEADING_COST: f64 = 4.0;
const BEND_CHANGE_COST: f64 = 3.0;
const SUSPECT_COST: f64 = 40.0;
const GUIDE_POINTS_PER_PIECE: f64 = 8.0;
const LEAST_TIGHT_TURN: f64 = PI / 3.0;
const LEAST_SHORT_OF_RADIUS: f64 = 0.05;

type Ranked = (f64, usize, usize);
type Joint = ([i32; COEFFICIENTS], usize);
type Spot = (usize, Joint);

fn joint(coefficients: &[f64; COEFFICIENTS], heading: usize) -> Joint {
    (coefficients.map(|c| c as i32), heading)
}

fn cheapest_first(ranked: &mut [Ranked]) {
    ranked.sort_unstable_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then_with(|| (a.1, a.2).cmp(&(b.1, b.2)))
    });
}

fn bend_of(turn: i32) -> i32 {
    match normalize_heading(turn) {
        0 => 0,
        steps if steps < HEADINGS / 2 => 1,
        _ => -1,
    }
}

#[derive(Clone, Copy, Debug)]
struct Laid {
    frame: usize,
    heading: usize,
    coefficients: [f64; COEFFICIENTS],
}

fn turn_between(from: f64, to: f64) -> f64 {
    atan2(sin(to - from), cos(to - from))
}

struct Guide {
    points: Vec<[f64; 2]>,
    tangents: Vec<f64>,
    spacing: f64,
}

impl Guide {
    fn of(stroke: &StrokePath, spacing: f64, half_span: f64) -> Guide {
        let count = (stroke.length() / spacing).ceil().max(1.0) as usize;
        let spacing = stroke.length() / count as f64;
        let arcs = || (0..=count).map(|i| i as f64 * spacing);
        Guide {
            points: arcs().map(|arc| stroke.point_at(arc)).collect(),
            tangents: arcs()
                .map(|arc| stroke.tangent_at(arc, half_span))
                .collect(),
            spacing,
        }
    }

    fn tightness(&self, radius: f64) -> f64 {
        let last = self.points.len() - 1;
        let mut turned = Vec::with_capacity(self.tangents.len());
        let (mut sum, mut before) = (0.0, self.tangents[0]);
        for &tangent in &self.tangents {
            sum += turn_between(before, tangent);
            before = tangent;
            turned.push(sum);
        }
        let half_turn = (PI * radius / self.spacing) as usize;
        let mut short = [0.0f64; 2];
        for from in 0..last {
            for to in from + 1..=last.min(from + half_turn) {
                let turn = turned[to] - turned[from];
                if turn.abs() >= LEAST_TIGHT_TURN {
                    let side = &mut short[usize::from(turn > 0.0)];
                    *side = side.max(radius - (to - from) as f64 * self.spacing / turn.abs());
                }
            }
        }
        let least = LEAST_SHORT_OF_RADIUS * radius;
        match short {
            [right, left] if right > least && left <= least => -right,
            [right, left] if left > least && right <= least => left,
            _ => 0.0,
        }
    }

    fn off_heading(&self, heading: usize) -> f64 {
        let ends = [self.tangents[0], self.tangents[self.tangents.len() - 1]];
        let sum = |of: fn(f64) -> f64| ends.iter().map(|&tangent| of(tangent)).sum::<f64>();
        turn_between(atan2(sum(sin), sum(cos)), heading as f64 * HEADING_RADIANS)
    }

    fn eased(&self, kit: &KitFrames, closed_from: Option<usize>, half_span: f64) -> Option<Guide> {
        let radius = tightest_radius(kit);
        if !radius.is_finite() || self.tangents.iter().any(|tangent| tangent.is_nan()) {
            return None;
        }
        let wider = self.tightness(radius);
        if wider == 0.0 {
            return None;
        }
        let last = self.points.len() - 1;
        let [start_x, start_z] = self.points[0];
        let within_a_ring =
            |&[x, z]: &[f64; 2]| plane_hypot(x - start_x, z - start_z) <= 2.0 * radius + half_span;
        let swing = match closed_from {
            Some(heading) if self.points.iter().all(within_a_ring) => self.off_heading(heading),
            _ => 0.0,
        };
        let outward = |i: usize| {
            let tangent = self.tangents[i];
            [wider * sin(tangent), -wider * cos(tangent)]
        };
        let ([from_x, from_z], [to_x, to_z]) = (outward(0), outward(last));
        let (c, s) = (cos(swing), sin(swing));
        let points: Vec<[f64; 2]> = (0..=last)
            .map(|i| {
                let ([x, z], [out_x, out_z]) = (self.points[i], outward(i));
                let t = i as f64 / last as f64;
                let dx = x - start_x + out_x - from_x - t * (to_x - from_x);
                let dz = z - start_z + out_z - from_z - t * (to_z - from_z);
                [start_x + c * dx - s * dz, start_z + s * dx + c * dz]
            })
            .collect();
        let span = ((half_span / self.spacing).round() as usize).max(1);
        let tangents = (0..=last)
            .map(|i| {
                let [ax, az] = points[i.saturating_sub(span)];
                let [bx, bz] = points[(i + span).min(last)];
                atan2(bz - az, bx - ax)
            })
            .collect();
        Some(Guide {
            points,
            tangents,
            spacing: self.spacing,
        })
    }

    fn nearest(&self, [x, z]: [f64; 2], lo: f64, hi: f64) -> (f64, f64) {
        let last = self.points.len() - 1;
        let first = ((lo / self.spacing).max(0.0) as usize).min(last - 1);
        let end = ((hi / self.spacing).ceil().max(0.0) as usize).clamp(first + 1, last);
        let (mut best, mut best_arc) = (f64::INFINITY, lo);
        for i in first..end {
            let [ax, az] = self.points[i];
            let [bx, bz] = self.points[i + 1];
            let (dx, dz) = (bx - ax, bz - az);
            let square = dx * dx + dz * dz;
            let along = (x - ax) * dx + (z - az) * dz;
            let t = if square > 0.0 {
                (along / square).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let (off_x, off_z) = (x - ax - t * dx, z - az - t * dz);
            let distance = off_x * off_x + off_z * off_z;
            if distance < best {
                best = distance;
                best_arc = (i as f64 + t) * self.spacing;
            }
        }
        (best, best_arc.max(lo).min(hi))
    }

    fn heading_error(&self, heading: usize, arc: f64) -> f64 {
        let at = ((arc / self.spacing).round().max(0.0) as usize).min(self.tangents.len() - 1);
        heading_error(heading, self.tangents[at])
    }
}

struct Turned {
    delta: [f64; COEFFICIENTS],
    exit: [f64; 2],
    leaves: usize,
}

fn turned_pieces(kit: &KitFrames) -> Vec<[Turned; HEADINGS]> {
    (0..kit.frames.len())
        .map(|frame| {
            std::array::from_fn(|heading| {
                let piece = &kit.frames[frame];
                let mut delta = [0.0; COEFFICIENTS];
                add_rotated(&piece.delta, heading as i32, &mut delta, 1.0);
                let (x, z) = exit_ldu(kit, frame, heading);
                Turned {
                    delta,
                    exit: [x, z],
                    leaves: normalize_heading(heading as i32 + piece.turn),
                }
            })
        })
        .collect()
}

#[derive(Clone, Copy, Debug)]
struct Reached {
    coefficients: [f64; COEFFICIENTS],
    heading: usize,
    at: [f64; 2],
    arc: f64,
    cost: f64,
    bend: i32,
    pieces: usize,
    by: Option<(usize, usize)>,
}

#[derive(Clone, Copy, PartialEq)]
enum Way {
    FromStart,
    FromGoal,
}

struct Sweep {
    way: Way,
    limit: f64,
    waves: Vec<Vec<Reached>>,
    order: Vec<Ranked>,
    reached: Vec<Reached>,
    seen: FxHashSet<(Joint, i32)>,
    wave: usize,
    first: usize,
}

impl Sweep {
    fn new(way: Way, from: Reached, limit: f64) -> Sweep {
        Sweep {
            way,
            limit,
            waves: vec![vec![from]],
            order: Vec::new(),
            reached: Vec::new(),
            seen: FxHashSet::default(),
            wave: 0,
            first: 0,
        }
    }

    fn again(&self) -> Sweep {
        Sweep::new(self.way, self.reached[0], self.limit)
    }

    fn origin_arc(&self) -> f64 {
        self.reached.first().map_or(0.0, |from| from.arc)
    }

    fn done(&self, from: &Reached) -> bool {
        from.pieces >= MAX_FOLLOWED_PIECES
            || match self.way {
                Way::FromStart => from.arc >= self.limit,
                Way::FromGoal => from.arc <= self.limit,
            }
    }

    fn laid(&self, reached: &Reached, before: usize, frame: usize) -> Laid {
        let from = match self.way {
            Way::FromStart => &self.reached[before],
            Way::FromGoal => reached,
        };
        Laid {
            frame,
            heading: from.heading,
            coefficients: from.coefficients,
        }
    }

    fn run_to(&self, mut node: usize, laid: &mut Vec<Laid>, arcs: &mut Vec<f64>) {
        while let Some(here) = self.reached.get(node) {
            arcs.push(here.arc);
            let Some((before, frame)) = here.by else {
                break;
            };
            laid.push(self.laid(here, before, frame));
            node = before;
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Question {
    Clear(i32),
    Support(i32),
}

#[derive(Clone, Copy)]
enum Standing {
    Free,
    Blocked,
    Unsure(Question),
}

#[derive(Default)]
struct Answers {
    standing: FxHashMap<Spot, Standing>,
    suspects: FxHashSet<Question>,
    asked: Option<(Spot, Question)>,
    skips: Vec<i32>,
}

struct Run {
    laid: Vec<Laid>,
    followed: Followed,
    checked: usize,
    refused: bool,
}

enum Phase {
    FromStart,
    FromGoal,
    Meet,
    Check(Run),
    Done(Followed),
}

pub struct DrawnJoin {
    from: FollowStart,
    guide: Guide,
    eased: Option<Guide>,
    turned: Vec<[Turned; HEADINGS]>,
    goal: Goal,
    mark: usize,
    max_length: f64,
    min_length: f64,
    ahead: Sweep,
    behind: Sweep,
    answers: Answers,
    rounds: usize,
    phase: Phase,
}

fn placed_at<'a>(kit: &'a KitFrames, start: &[f64; COEFFICIENTS], laid: &Laid) -> Placed<'a> {
    let piece = &kit.frames[laid.frame];
    let [x, z] = pose_ldu(kit, start, &laid.coefficients);
    Placed {
        outline: piece.outline(laid.heading),
        bounds: &piece.boxes[laid.heading],
        x,
        z,
    }
}

fn pieces_meet(a: Placed<'_>, b: Placed<'_>) -> bool {
    let bounds = [
        b.bounds[0] + b.x,
        b.bounds[1] + b.z,
        b.bounds[2] + b.x,
        b.bounds[3] + b.z,
    ];
    boxes_overlap(a.bounds, a.x, a.z, &bounds)
        && polygons_overlap(a.outline, a.x, a.z, b.outline, b.x, b.z)
}

impl DrawnJoin {
    pub fn new(site: &StrokeSite<'_>, mut from: FollowStart) -> Result<DrawnJoin, StrokeError> {
        let goal = from.goal.take().ok_or(StrokeError::Staging)?;
        if from.entries.len() != site.kit.frames.len() || from.entries.is_empty() {
            return Err(StrokeError::Staging);
        }
        let lengths = || site.kit.frames.iter().map(|frame| frame.length_ldu);
        let max_length = lengths().fold(f64::NEG_INFINITY, f64::max);
        let min_length = lengths().fold(f64::INFINITY, f64::min);
        let window = 2.0 * max_length;
        let length = from.stroke.length();
        let guide = Guide::of(
            &from.stroke,
            max_length / GUIDE_POINTS_PER_PIECE,
            max_length / 2.0,
        );
        let arc_of = |coefficients: &[f64; COEFFICIENTS], lo: f64, hi: f64| {
            guide
                .nearest(pose_ldu(site.kit, &from.start, coefficients), lo, hi)
                .1
        };
        let origin = [0.0; COEFFICIENTS];
        let from_arc = from.from_arc.min(length).max(0.0);
        let start_arc = arc_of(&origin, from_arc, (from_arc + window).min(length));
        let goal_arc = arc_of(&goal.coefficients, (length - window).max(from_arc), length);
        let reached = |coefficients, heading, arc| Reached {
            coefficients,
            heading,
            at: pose_ldu(site.kit, &from.start, &coefficients),
            arc,
            cost: 0.0,
            bend: 0,
            pieces: 0,
            by: None,
        };
        let mark = site.clearance.count();
        let closed_from = (goal.owner >= mark as i32).then_some(from.heading);
        let middle = (start_arc + goal_arc) / 2.0;
        let shared = max_length / 2.0;
        Ok(DrawnJoin {
            ahead: Sweep::new(
                Way::FromStart,
                reached(origin, from.heading, start_arc),
                middle + shared,
            ),
            behind: Sweep::new(
                Way::FromGoal,
                reached(goal.coefficients, goal.heading, goal_arc),
                middle - shared,
            ),
            mark,
            max_length,
            min_length,
            eased: guide.eased(site.kit, closed_from, max_length / 2.0),
            guide,
            turned: turned_pieces(site.kit),
            from,
            goal,
            answers: Answers::default(),
            rounds: 1,
            phase: Phase::FromStart,
        })
    }

    pub fn mark(&self) -> usize {
        self.mark
    }

    fn length(&self) -> f64 {
        self.from.stroke.length()
    }

    pub fn advance(&mut self, site: &StrokeSite<'_>) -> Result<Option<Asked>, StrokeError> {
        loop {
            match self.phase {
                Phase::FromStart => {
                    self.sweep(site, Way::FromStart)?;
                    self.phase = Phase::FromGoal;
                }
                Phase::FromGoal => {
                    self.sweep(site, Way::FromGoal)?;
                    self.phase = Phase::Meet;
                }
                Phase::Meet => {
                    self.phase = match self.best_run(site.kit) {
                        Some(run) => Phase::Check(run),
                        None => self.again_eased(),
                    };
                }
                Phase::Check(_) => {
                    if let Some(asked) = self.check(site)? {
                        return Ok(Some(asked));
                    }
                }
                Phase::Done(_) => return Ok(None),
            }
        }
    }

    fn check(&mut self, site: &StrokeSite<'_>) -> Result<Option<Asked>, StrokeError> {
        while let Phase::Check(run) = &self.phase {
            let Some(&laid) = run.laid.get(run.checked) else {
                self.settle();
                break;
            };
            let (standing, asked) = self.verdict(site, &laid)?;
            if asked.is_some() {
                return Ok(asked);
            }
            if let Phase::Check(run) = &mut self.phase {
                run.checked += 1;
                run.refused |= matches!(standing, Standing::Blocked);
            }
        }
        Ok(None)
    }

    fn settle(&mut self) {
        self.phase = match std::mem::replace(&mut self.phase, Phase::FromStart) {
            Phase::Check(run) if !run.refused => Phase::Done(run.followed),
            _ if self.rounds >= MOST_ROUNDS => self.again_eased(),
            _ => {
                self.rounds += 1;
                self.ahead = self.ahead.again();
                self.behind = self.behind.again();
                Phase::FromStart
            }
        };
    }

    fn again_eased(&mut self) -> Phase {
        let Some(guide) = self.eased.take() else {
            return self.unjoined();
        };
        self.guide = guide;
        self.rounds = 1;
        self.ahead = self.ahead.again();
        self.behind = self.behind.again();
        Phase::FromStart
    }

    fn unjoined(&self) -> Phase {
        Phase::Done(Followed {
            frames: Vec::new(),
            progress: vec![self.from.from_arc],
            blocked: NO_FRAME,
            blocker: NO_OBSTACLE,
            joined: false,
        })
    }

    pub fn answer(&mut self, yes: bool, skips: &[u32]) -> bool {
        let Some((spot, question)) = self.answers.asked.take() else {
            return false;
        };
        let standing = match question {
            Question::Clear(hit) if yes => {
                self.answers.skips.push(hit);
                self.answers.skips.extend(skips.iter().map(|&id| id as i32));
                return true;
            }
            _ if yes => Standing::Free,
            _ => {
                self.answers.suspects.insert(question);
                Standing::Blocked
            }
        };
        self.answers.standing.insert(spot, standing);
        self.answers.skips.clear();
        true
    }

    pub fn followed(&self) -> Option<&Followed> {
        match &self.phase {
            Phase::Done(followed) => Some(followed),
            _ => None,
        }
    }

    fn sweep(&mut self, site: &StrokeSite<'_>, way: Way) -> Result<(), StrokeError> {
        loop {
            let sweep = self.side(way);
            let Some(wave) = sweep.waves.get(sweep.wave) else {
                return Ok(());
            };
            sweep.order.clear();
            sweep
                .order
                .extend(wave.iter().enumerate().map(|(i, next)| (next.cost, i, 0)));
            cheapest_first(&mut sweep.order);
            let mut at = 0;
            while let Some(&(cost, i, doubted)) = self.side(way).order.get(at) {
                at += 1;
                let sweep = self.side(way);
                if sweep.reached.len() - sweep.first >= MOST_ALONGSIDE {
                    break;
                }
                let reached = Reached {
                    cost,
                    ..sweep.waves[sweep.wave][i]
                };
                let key = (joint(&reached.coefficients, reached.heading), reached.bend);
                if sweep.seen.contains(&key) {
                    continue;
                }
                let standing = match reached.by {
                    None => Standing::Free,
                    Some((before, frame)) => {
                        let laid = sweep.laid(&reached, before, frame);
                        self.standing(site, &laid)?
                    }
                };
                let suspect = matches!(&standing, Standing::Unsure(question)
                    if self.answers.suspects.contains(question));
                let sweep = self.side(way);
                if suspect && doubted == 0 {
                    let cost = cost + SUSPECT_COST;
                    let later = &sweep.order[at..];
                    let to = at + later.partition_point(|next| next.0 <= cost);
                    sweep.order.insert(to, (cost, i, 1));
                    continue;
                }
                sweep.seen.insert(key);
                if !matches!(standing, Standing::Blocked) {
                    sweep.reached.push(reached);
                }
            }
            self.expand(site.kit, way);
        }
    }

    fn side(&mut self, way: Way) -> &mut Sweep {
        match way {
            Way::FromStart => &mut self.ahead,
            Way::FromGoal => &mut self.behind,
        }
    }

    fn expand(&mut self, kit: &KitFrames, way: Way) {
        let sweep = self.side(way);
        let nodes = sweep.first..sweep.reached.len();
        let (wave, origin_arc) = (sweep.wave, sweep.origin_arc());
        for node in nodes {
            let from = self.side(way).reached[node];
            if self.side(way).done(&from) {
                continue;
            }
            for frame in 0..kit.frames.len() {
                let Some(next) = self.next(kit, way, node, &from, frame) else {
                    continue;
                };
                let covered = (next.arc - origin_arc).abs();
                let to = (wave + 1).max((covered / self.min_length) as usize);
                let waves = &mut self.side(way).waves;
                if waves.len() <= to {
                    waves.resize_with(to + 1, Vec::new);
                }
                waves[to].push(next);
            }
        }
        let sweep = self.side(way);
        sweep.waves[wave] = Vec::new();
        sweep.seen.clear();
        sweep.wave += 1;
        sweep.first = sweep.reached.len();
    }

    fn next(
        &self,
        kit: &KitFrames,
        way: Way,
        node: usize,
        from: &Reached,
        frame: usize,
    ) -> Option<Reached> {
        let piece = &kit.frames[frame];
        let (entered, sign) = match way {
            Way::FromStart => (from.heading, 1.0),
            Way::FromGoal => (normalize_heading(from.heading as i32 - piece.turn), -1.0),
        };
        let turned = &self.turned[frame][entered];
        let at = [
            from.at[0] + sign * turned.exit[0],
            from.at[1] + sign * turned.exit[1],
        ];
        let heading = match way {
            Way::FromStart => turned.leaves,
            Way::FromGoal => entered,
        };
        let window = 2.0 * self.max_length;
        let (lo, hi) = match way {
            Way::FromStart => (from.arc, (from.arc + window).min(self.length())),
            Way::FromGoal => ((from.arc - window).max(0.0), from.arc),
        };
        let (square, arc) = self.guide.nearest(at, lo, hi);
        let onward = match way {
            Way::FromStart => arc > from.arc,
            Way::FromGoal => arc < from.arc,
        };
        let away = square / (self.max_length * self.max_length);
        if !onward || away > REACH_PIECES * REACH_PIECES {
            return None;
        }
        let off = self.guide.heading_error(heading, arc);
        if off > MAX_HEADING_ERROR {
            return None;
        }
        let bend = bend_of(piece.turn);
        let turned_back = bend != 0 && from.bend != 0 && bend != from.bend;
        let share = piece.length_ldu / self.max_length;
        let mut coefficients = from.coefficients;
        for (sum, delta) in coefficients.iter_mut().zip(&turned.delta) {
            *sum += sign * delta;
        }
        Some(Reached {
            coefficients,
            heading,
            at,
            arc,
            cost: from.cost
                + share * (DISTANCE_COST * away + HEADING_COST * off * off)
                + if turned_back { BEND_CHANGE_COST } else { 0.0 },
            bend: if bend == 0 { from.bend } else { bend },
            pieces: from.pieces + 1,
            by: Some((node, frame)),
        })
    }

    fn standing(&mut self, site: &StrokeSite<'_>, laid: &Laid) -> Result<Standing, StrokeError> {
        let spot = (laid.frame, joint(&laid.coefficients, laid.heading));
        if let Some(&known) = self.answers.standing.get(&spot) {
            return Ok(known);
        }
        let standing = if self.leaves_seams(site, laid) {
            Standing::Blocked
        } else {
            self.met(site, laid)?
        };
        self.answers.standing.insert(spot, standing);
        Ok(standing)
    }

    fn leaves_seams(&self, site: &StrokeSite<'_>, laid: &Laid) -> bool {
        site.seams
            .as_ref()
            .is_some_and(|scene| !scene.clear(laid.frame, &self.travel_into(laid)))
    }

    fn met(&self, site: &StrokeSite<'_>, laid: &Laid) -> Result<Standing, StrokeError> {
        let joined = self.joined_at(laid);
        let placed = placed_at(site.kit, &self.from.start, laid);
        let hit = site
            .clearance
            .blocker_except(placed, &joined, &self.answers.skips)?;
        if hit != NO_OBSTACLE {
            return Ok(if self.from.clears {
                Standing::Unsure(Question::Clear(hit))
            } else {
                Standing::Blocked
            });
        }
        let top = site
            .studless_tops
            .blocker_beside_joins(placed, site.clearance, joined)?;
        Ok(if top == NO_OBSTACLE {
            Standing::Free
        } else {
            Standing::Unsure(Question::Support(top))
        })
    }

    fn verdict(
        &mut self,
        site: &StrokeSite<'_>,
        laid: &Laid,
    ) -> Result<(Standing, Option<Asked>), StrokeError> {
        let mut standing = self.standing(site, laid)?;
        let spot = (laid.frame, joint(&laid.coefficients, laid.heading));
        if !self.answers.skips.is_empty() {
            standing = self.met(site, laid)?;
        }
        let Standing::Unsure(question) = standing else {
            self.answers.standing.insert(spot, standing);
            self.answers.skips.clear();
            return Ok((standing, None));
        };
        self.answers.asked = Some((spot, question));
        let asked = match question {
            Question::Clear(blocker) => Asked::Clear {
                blocker,
                placement: piece_placement(
                    site.kit,
                    &self.from.entries,
                    &self.from.start,
                    &laid.coefficients,
                    laid.heading,
                    laid.frame,
                ),
            },
            Question::Support(_) => Asked::Support {
                frame: laid.frame,
                heading: laid.heading,
                coefficients: laid.coefficients,
            },
        };
        Ok((standing, Some(asked)))
    }

    fn travel_into(&self, laid: &Laid) -> Pose16 {
        let at = |k: usize| (self.from.start[k] + laid.coefficients[k]) as i64;
        Pose16::new(std::array::from_fn(at), laid.heading as i64)
    }

    fn closes_run(&self) -> bool {
        self.goal.owner >= self.mark as i32
    }

    fn joined_at(&self, laid: &Laid) -> [i32; 2] {
        let turned = &self.turned[laid.frame][laid.heading];
        let first = laid.heading == self.from.heading && laid.coefficients == [0.0; COEFFICIENTS];
        let last = turned.leaves == self.goal.heading
            && (0..COEFFICIENTS)
                .all(|k| laid.coefficients[k] + turned.delta[k] == self.goal.coefficients[k]);
        [
            if first {
                self.from.start_owner
            } else {
                NO_OBSTACLE
            },
            if last && !self.closes_run() {
                self.goal.owner
            } else {
                NO_OBSTACLE
            },
        ]
    }

    fn meetings(&self) -> Vec<Ranked> {
        let mut there: FxHashMap<Joint, Vec<usize>> = FxHashMap::default();
        for (node, reached) in self.ahead.reached.iter().enumerate() {
            there
                .entry(joint(&reached.coefficients, reached.heading))
                .or_default()
                .push(node);
        }
        let mut meetings = Vec::new();
        for (node, behind) in self.behind.reached.iter().enumerate() {
            let Some(met) = there.get(&joint(&behind.coefficients, behind.heading)) else {
                continue;
            };
            for &other in met {
                let ahead = &self.ahead.reached[other];
                let pieces = ahead.pieces + behind.pieces;
                if pieces == 0
                    || pieces > MAX_FOLLOWED_PIECES
                    || (ahead.arc - behind.arc).abs() > MEETING_SLACK_PIECES * self.max_length
                {
                    continue;
                }
                let bent = ahead.bend * behind.bend < 0;
                let cost = ahead.cost + behind.cost + if bent { BEND_CHANGE_COST } else { 0.0 };
                meetings.push((cost, other, node));
            }
        }
        cheapest_first(&mut meetings);
        meetings
    }

    fn crosses_itself(&self, kit: &KitFrames, run: &[Laid]) -> bool {
        let placed: Vec<Placed<'_>> = run
            .iter()
            .map(|laid| placed_at(kit, &self.from.start, laid))
            .collect();
        let count = placed.len();
        placed.iter().enumerate().any(|(i, &here)| {
            placed[..i.saturating_sub(1)]
                .iter()
                .enumerate()
                .any(|(j, &earlier)| {
                    !(self.closes_run() && j == 0 && i + 1 == count) && pieces_meet(here, earlier)
                })
        })
    }

    fn best_run(&self, kit: &KitFrames) -> Option<Run> {
        let mut tried: Vec<Vec<usize>> = Vec::new();
        for (_, ahead, behind) in self.meetings() {
            if tried.len() >= MOST_RUNS {
                break;
            }
            let (mut laid, mut progress) = (Vec::new(), Vec::new());
            self.ahead.run_to(ahead, &mut laid, &mut progress);
            laid.reverse();
            progress.reverse();
            progress.pop();
            self.behind.run_to(behind, &mut laid, &mut progress);
            let frames: Vec<usize> = laid.iter().map(|piece| piece.frame).collect();
            if tried.contains(&frames) {
                continue;
            }
            if self.crosses_itself(kit, &laid) {
                tried.push(frames);
                continue;
            }
            return Some(Run {
                laid,
                followed: Followed {
                    frames,
                    progress,
                    blocked: NO_FRAME,
                    blocker: NO_OBSTACLE,
                    joined: true,
                },
                checked: 0,
                refused: false,
            });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clearance::Clearance;
    use crate::kit::Frame;
    use crate::polygon::outline_box;
    use crate::stroke::Follow;
    use brick_math::units::STUD_LDU;

    const STRAIGHT: usize = 0;
    const LEFT: usize = 1;
    const RIGHT: usize = 2;
    const LENGTH: f64 = 16.0 * STUD_LDU as f64;
    const RADIUS: f64 = 40.0 * STUD_LDU as f64;
    const HALF_WIDTH: f64 = 4.0 * STUD_LDU as f64;

    fn turned(points: &[[f64; 2]], heading: usize) -> Vec<f64> {
        let turn = heading as f64 * HEADING_RADIANS;
        let (c, s) = (cos(turn), sin(turn));
        points
            .iter()
            .flat_map(|&[x, z]| [c * x - s * z, s * x + c * z])
            .collect()
    }

    fn frame(delta: [f64; COEFFICIENTS], turn: i32, length: f64, side: f64) -> Frame {
        let points: Vec<[f64; 2]> = if side == 0.0 {
            vec![
                [0.0, -HALF_WIDTH],
                [LENGTH, -HALF_WIDTH],
                [LENGTH, HALF_WIDTH],
                [0.0, HALF_WIDTH],
            ]
        } else {
            let (c, s) = (cos(HEADING_RADIANS), sin(HEADING_RADIANS));
            let at = |radius: f64, c: f64, s: f64| [radius * s, side * (RADIUS - radius * c)];
            let outer = RADIUS + HALF_WIDTH;
            let half = HEADING_RADIANS / 2.0;
            let mut points = vec![
                at(RADIUS - HALF_WIDTH, 1.0, 0.0),
                at(outer, 1.0, 0.0),
                at(outer / cos(half), cos(half), sin(half)),
                at(outer, c, s),
                at(RADIUS - HALF_WIDTH, c, s),
            ];
            if side < 0.0 {
                points.reverse();
            }
            points
        };
        let outlines: Vec<Vec<f64>> = (0..HEADINGS).map(|h| turned(&points, h)).collect();
        let boxes = std::array::from_fn(|h| outline_box(&outlines[h]));
        Frame::new(delta, turn, length, boxes, outlines)
    }

    fn kit() -> KitFrames {
        let arc = RADIUS * HEADING_RADIANS;
        let straight = [16.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let left = [0.0, 0.0, 0.0, 0.0, 40.0, -40.0, 0.0, 0.0];
        let right = [0.0, 0.0, 0.0, 40.0, -40.0, 0.0, 0.0, 0.0];
        KitFrames {
            frames: vec![
                frame(straight, 0, LENGTH, 0.0),
                frame(left, 1, arc, 1.0),
                frame(right, 15, arc, -1.0),
            ],
            max_step_ldu: LENGTH,
            min_length_ldu: arc,
            basis_x: std::array::from_fn(|k| cos(k as f64 * HEADING_RADIANS)),
            basis_z: std::array::from_fn(|k| sin(k as f64 * HEADING_RADIANS)),
            pieces_left: Default::default(),
        }
    }

    struct Drawn {
        joints: Vec<[f64; 2]>,
        coefficients: [f64; COEFFICIENTS],
        heading: usize,
    }

    fn laid_out(kit: &KitFrames, frames: &[usize]) -> Drawn {
        let mut drawn = Drawn {
            joints: vec![[0.0; 2]],
            coefficients: [0.0; COEFFICIENTS],
            heading: 0,
        };
        for &frame in frames {
            let piece = &kit.frames[frame];
            add_rotated(
                &piece.delta,
                drawn.heading as i32,
                &mut drawn.coefficients,
                1.0,
            );
            drawn.heading = normalize_heading(drawn.heading as i32 + piece.turn);
            drawn
                .joints
                .push(pose_ldu(kit, &[0.0; COEFFICIENTS], &drawn.coefficients));
        }
        drawn
    }

    fn by_hand(joints: &[[f64; 2]], shake: f64) -> StrokePath {
        const STEPS: usize = 12;
        let mut points: Vec<[f64; 2]> = Vec::new();
        for pair in joints.windows(2) {
            for step in 0..STEPS {
                let t = step as f64 / STEPS as f64;
                let phase = points.len() as f64 * 0.07;
                points.push([
                    pair[0][0] + t * (pair[1][0] - pair[0][0]) + shake * sin(phase),
                    pair[0][1] + t * (pair[1][1] - pair[0][1]) + shake * cos(phase * 1.3),
                ]);
            }
        }
        points.extend(joints.last());
        let mut arc = 0.0;
        let mut floats = Vec::new();
        for (i, &[x, z]) in points.iter().enumerate() {
            if i > 0 {
                let [px, pz] = points[i - 1];
                arc += ((x - px) * (x - px) + (z - pz) * (z - pz)).sqrt();
            }
            floats.extend([x, z, arc]);
        }
        StrokePath::of(&floats).unwrap()
    }

    fn drawn(kit: &KitFrames, frames: &[usize], shake: f64) -> FollowStart {
        let shape = laid_out(kit, frames);
        FollowStart {
            stroke: by_hand(&shape.joints, shake),
            start: [0.0; COEFFICIENTS],
            heading: 0,
            entries: vec![
                crate::stroke::Entry {
                    connector: [0.0; COEFFICIENTS],
                    heading: 8,
                };
                kit.frames.len()
            ],
            goal: Some(Goal {
                coefficients: shape.coefficients,
                heading: shape.heading,
                owner: NO_OBSTACLE,
            }),
            start_owner: NO_OBSTACLE,
            clears: false,
            from_arc: 0.0,
        }
    }

    fn joined(
        kit: &KitFrames,
        from: FollowStart,
        [clearance, tops]: [&mut Clearance; 2],
        mut answer: impl FnMut(&Asked) -> bool,
    ) -> Followed {
        let site = StrokeSite {
            kit,
            clearance,
            studless_tops: tops,
            seams: None,
            ramps: None,
        };
        let mut join = DrawnJoin::new(&site, from).unwrap();
        while let Some(asked) = join.advance(&site).unwrap() {
            let yes = answer(&asked);
            assert!(join.answer(yes, &[]));
        }
        assert!(!join.answer(true, &[]));
        join.followed().unwrap().clone()
    }

    fn open_ground(kit: &KitFrames, from: FollowStart) -> Followed {
        let mut empty = [Clearance::default(), Clearance::default()];
        let [clearance, tops] = &mut empty;
        joined(kit, from, [clearance, tops], |_| false)
    }

    fn repeated(parts: &[(usize, usize)]) -> Vec<usize> {
        parts
            .iter()
            .flat_map(|&(frame, count)| std::iter::repeat_n(frame, count))
            .collect()
    }

    fn oval() -> Vec<usize> {
        repeated(&[
            (STRAIGHT, 3),
            (LEFT, 8),
            (STRAIGHT, 5),
            (LEFT, 8),
            (STRAIGHT, 2),
        ])
    }

    #[test]
    fn meets_the_goal_exactly_by_the_run_a_shaky_hand_drew() {
        let kit = kit();
        let mut seed = 11_u32;
        let mut upto = |most: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345) % (1 << 31);
            (seed >> 8) as usize % most as usize
        };
        let (mut runs, mut same) = (0, 0);
        while runs < 60 {
            let mut frames = Vec::new();
            for _ in 0..2 + upto(5) {
                let bend = if upto(2) == 0 { LEFT } else { RIGHT };
                frames.extend(repeated(&[(STRAIGHT, upto(6)), (bend, 1 + upto(5))]));
            }
            frames.extend(repeated(&[(STRAIGHT, 1 + upto(3))]));
            let straight = drawn(&kit, &frames, 0.0);
            let goal = straight.goal.as_ref().unwrap();
            let (coefficients, heading) = (goal.coefficients, goal.heading);
            let exact = open_ground(&kit, straight);
            if !exact.joined {
                continue;
            }
            assert_eq!(exact.frames, frames);
            runs += 1;
            let run = open_ground(&kit, drawn(&kit, &frames, 30.0));
            assert!(run.joined, "{frames:?}");
            let end = laid_out(&kit, &run.frames);
            assert_eq!((end.coefficients, end.heading), (coefficients, heading));
            assert_eq!(run.progress.len(), run.frames.len() + 1);
            assert!(run.progress.is_sorted());
            same += usize::from(run.frames == frames);
        }
        assert!(same >= 54, "{same} of {runs} runs are the one drawn");
    }

    #[test]
    fn closes_a_loop_on_its_own_first_piece() {
        let kit = kit();
        let mut from = drawn(&kit, &oval(), 25.0);
        let open = from.goal.take().unwrap();
        from.goal = Some(Goal { owner: 0, ..open });
        let run = open_ground(&kit, from);
        assert!(run.joined);
        assert_eq!(run.frames, oval());
    }

    fn ring(radius: f64, across: f64, facing: f64, side: f64) -> StrokePath {
        let (c, s) = (cos(facing), sin(facing));
        let joints: Vec<[f64; 2]> = (0..=48)
            .map(|k| {
                let turned = f64::from(k) * PI / 24.0;
                let (x, z) = (radius * sin(turned), side * across * (1.0 - cos(turned)));
                [c * x - s * z, s * x + c * z]
            })
            .collect();
        by_hand(&joints, 5.0)
    }

    #[test]
    fn closes_a_ring_too_small_for_its_curves_as_the_smallest_that_fits() {
        let kit = kit();
        for studs in [12.0, 20.0, 30.0, 36.0] {
            for facing in [-0.7, -0.3, 0.0, 0.4, 0.75] {
                for (side, bend) in [(1.0, LEFT), (-1.0, RIGHT)] {
                    let radius = studs * f64::from(STUD_LDU);
                    let mut from = drawn(&kit, &[], 0.0);
                    from.stroke = ring(radius, radius * 0.9, facing, side);
                    from.goal = Some(Goal {
                        coefficients: [0.0; COEFFICIENTS],
                        heading: 0,
                        owner: 0,
                    });
                    let run = open_ground(&kit, from);
                    let case = format!("{studs} studs, facing {facing}, side {side}");
                    assert!(run.joined, "{case}");
                    let bends = run.frames.iter().filter(|&&frame| frame == bend).count();
                    let straights = run.frames.iter().filter(|&&f| f == STRAIGHT).count();
                    assert_eq!(bends + straights, run.frames.len(), "{case}");
                    assert_eq!(bends, 16, "{case}");
                    assert!(straights <= 4, "{case}: {straights}");
                }
            }
        }
    }

    #[test]
    fn widens_only_a_stroke_whose_tight_turns_all_go_one_way() {
        let kit = kit();
        let eased = |stroke: &StrokePath| {
            Guide::of(stroke, LENGTH / GUIDE_POINTS_PER_PIECE, LENGTH / 2.0)
                .eased(&kit, None, LENGTH / 2.0)
                .is_some()
        };
        let hook = |side: f64| -> Vec<[f64; 2]> {
            vec![
                [0.0, 0.0],
                [LENGTH * 4.0, 0.0],
                [LENGTH * 4.0, side * LENGTH * 4.0],
            ]
        };
        assert!(eased(&by_hand(&hook(1.0), 0.0)));
        assert!(eased(&by_hand(&hook(-1.0), 0.0)));
        let mut both = hook(1.0);
        both.push([LENGTH * 8.0, LENGTH * 4.0]);
        assert!(!eased(&by_hand(&both, 0.0)));
        assert!(!eased(&by_hand(&laid_out(&kit, &oval()).joints, 5.0)));
    }

    fn follow(kit: &KitFrames, stroke: StrokePath) -> Followed {
        let mut from = drawn(kit, &[], 0.0);
        from.stroke = stroke;
        from.goal = None;
        let mut site = StrokeSite {
            kit,
            clearance: &mut Clearance::default(),
            studless_tops: &Clearance::default(),
            seams: None,
            ramps: None,
        };
        let mut follow = Follow::new(&mut site, from).unwrap();
        assert_eq!(follow.advance(&mut site).unwrap(), None);
        follow.followed().unwrap().clone()
    }

    #[test]
    fn follows_a_tight_turn_round_and_back_to_the_stroke() {
        let kit = kit();
        for width in [20.0, 32.0, 48.0] {
            let z = width * f64::from(STUD_LDU);
            let corners = [[0.0, 0.0], [LENGTH * 7.0, 0.0], [LENGTH * 7.0, z], [0.0, z]];
            let run = follow(&kit, by_hand(&corners, 0.0));
            let end = laid_out(&kit, &run.frames);
            let [x, at_z] = end.joints[run.frames.len()];
            assert!(x.abs() < LENGTH, "{width}: ends {x} along");
            assert!((at_z - z).abs() < LENGTH, "{width}: ends {at_z} across");
        }
    }

    #[test]
    fn lays_no_ring_for_a_scribble_shorter_than_four_pieces() {
        let kit = kit();
        for studs in [5.0, 8.0, 9.5] {
            let scribble = ring(studs * f64::from(STUD_LDU), studs * 18.0, 0.0, 1.0);
            let most = (scribble.length() / LENGTH) as usize + 1;
            let laid = follow(&kit, scribble).frames.len();
            assert!(laid <= most, "{studs} studs: {laid} pieces, at most {most}");
        }
    }

    #[test]
    fn lays_a_straight_stroke_with_straights_only_or_with_pieces_longer_than_a_full_circle() {
        let line = || {
            let (c, s) = (cos(0.17), sin(0.17));
            by_hand(&[[0.0, 0.0], [LENGTH * 20.0 * c, LENGTH * 20.0 * s]], 0.0)
        };
        let mut straights = kit();
        straights.frames.truncate(1);
        assert!(follow(&straights, line()).frames.len() >= 19);
        let mut long = kit();
        for bend in [LEFT, RIGHT] {
            long.frames[bend].length_ldu = LENGTH / 5.0;
            for part in &mut long.frames[bend].delta {
                *part /= 5.0;
            }
        }
        long.frames[STRAIGHT].length_ldu = LENGTH * 4.0;
        for part in &mut long.frames[STRAIGHT].delta {
            *part *= 4.0;
        }
        assert!(!follow(&long, line()).frames.is_empty());
    }

    #[test]
    fn ends_where_it_is_nearest_the_pointer_when_the_stroke_curls_up_out_of_reach() {
        let kit = kit();
        let unit = f64::from(STUD_LDU);
        for studs in [6.0, 9.0, 15.0] {
            for quarters in 1..=4 {
                let mut joints = vec![[0.0, 0.0], [LENGTH * 7.5, 0.0]];
                for k in 1..=quarters * 6 {
                    let turned = f64::from(k) * PI / 12.0;
                    joints.push([
                        LENGTH * 7.5 + studs * unit * sin(turned),
                        studs * unit * (1.0 - cos(turned)),
                    ]);
                }
                let stroke = by_hand(&joints, 0.0);
                let within = ((stroke.length() + LENGTH) / LENGTH) as usize;
                let [x, z] = *joints.last().unwrap();
                let away = |[a, b]: [f64; 2]| plane_hypot(a - x, b - z);
                let run = follow(&kit, stroke);
                let laid = laid_out(&kit, &run.frames);
                let end = away(laid.joints[run.frames.len()]);
                let least = laid.joints[within.min(run.frames.len())..]
                    .iter()
                    .fold(f64::INFINITY, |least, &joint| least.min(away(joint)));
                assert!(
                    end <= least,
                    "{studs} studs, {quarters} quarters: {end} {least}"
                );
            }
        }
    }

    #[test]
    fn widens_a_long_narrow_loop_without_turning_it_away_from_the_drawing() {
        let kit = kit();
        let unit = f64::from(STUD_LDU);
        let from = 0.1f64;
        let joints: Vec<[f64; 2]> = (0..=72)
            .map(|k| {
                let turned = from + f64::from(k) * PI / 36.0;
                [
                    100.0 * unit * (cos(turned) - cos(from)),
                    20.0 * unit * (sin(turned) - sin(from)),
                ]
            })
            .collect();
        let stroke = by_hand(&joints, 0.0);
        let guide = Guide::of(&stroke, LENGTH / GUIDE_POINTS_PER_PIECE, LENGTH / 2.0);
        for heading in 0..HEADINGS {
            let eased = guide.eased(&kit, Some(heading), LENGTH / 2.0).unwrap();
            for (before, after) in guide.points.iter().zip(&eased.points) {
                let moved = plane_hypot(after[0] - before[0], after[1] - before[1]);
                assert!(
                    moved < 2.0 * tightest_radius(&kit),
                    "heading {heading}: {moved}"
                );
            }
        }
    }

    #[test]
    fn never_lays_a_run_across_itself() {
        let kit = kit();
        let eight = repeated(&[(STRAIGHT, 6), (LEFT, 12), (STRAIGHT, 6)]);
        assert!(!open_ground(&kit, drawn(&kit, &eight, 0.0)).joined);
    }

    #[test]
    fn passes_beside_what_stands_on_the_drawn_line() {
        let kit = kit();
        let shape = laid_out(&kit, &oval());
        let [x, z] = shape.joints[13];
        let mut clearance = Clearance::default();
        clearance
            .add(&[
                x - 40.0,
                z - 10.0,
                x + 40.0,
                z - 10.0,
                x + 40.0,
                z + 10.0,
                x - 40.0,
                z + 10.0,
            ])
            .unwrap();
        let mut tops = Clearance::default();
        let straight = drawn(&kit, &oval(), 0.0);
        let around = joined(&kit, straight, [&mut clearance, &mut tops], |_| false);
        assert!(around.joined);
        assert_ne!(around.frames, oval());
        assert_eq!(clearance.count(), 1);
        let mut asking = drawn(&kit, &oval(), 0.0);
        asking.clears = true;
        let through = joined(&kit, asking, [&mut clearance, &mut tops], |asked| {
            assert!(matches!(asked, Asked::Clear { blocker: 0, .. }));
            true
        });
        assert_eq!(through.frames, oval());
        let mut refused = drawn(&kit, &oval(), 0.0);
        refused.clears = true;
        let mut asked = 0;
        let again = joined(&kit, refused, [&mut clearance, &mut tops], |_| {
            asked += 1;
            false
        });
        assert_eq!(again.frames, around.frames);
        assert!((1..=4).contains(&asked), "asked {asked} times");
    }

    fn block(clearance: &mut Clearance, [x, z]: [f64; 2], half: [f64; 2]) {
        let [w, d] = half;
        clearance
            .add(&[x - w, z - d, x + w, z - d, x + w, z + d, x - w, z + d])
            .unwrap();
    }

    #[test]
    fn asks_nothing_about_houses_beside_the_drawn_line() {
        let kit = kit();
        let shape = laid_out(&kit, &oval());
        let mut clearance = Clearance::default();
        let middle = shape.joints[7][1];
        for &[x, z] in &shape.joints[12..16] {
            let inside = z + 180.0 * (middle - z).signum();
            block(&mut clearance, [x, inside], [80.0, 80.0]);
        }
        let mut from = drawn(&kit, &oval(), 25.0);
        from.clears = true;
        let mut tops = Clearance::default();
        let mut asked = 0;
        let run = joined(&kit, from, [&mut clearance, &mut tops], |_| {
            asked += 1;
            false
        });
        assert_eq!((run.frames, asked), (oval(), 0));
    }

    #[test]
    fn gives_up_after_a_few_questions_where_a_wall_stands_across_the_line() {
        let kit = kit();
        let mut clearance = Clearance::default();
        block(&mut clearance, [960.0, 0.0], [40.0, 4000.0]);
        let mut from = drawn(&kit, &[STRAIGHT; 6], 0.0);
        from.clears = true;
        let mut tops = Clearance::default();
        let mut asked = 0;
        let run = joined(&kit, from, [&mut clearance, &mut tops], |_| {
            asked += 1;
            false
        });
        assert!(!run.joined);
        assert!((1..=12).contains(&asked), "asked {asked} times");
    }

    #[test]
    fn asks_once_for_each_piece_over_a_studless_top() {
        let kit = kit();
        let line = [STRAIGHT; 6];
        let mut tops = Clearance::default();
        tops.add(&[700.0, -400.0, 900.0, -400.0, 900.0, 400.0, 700.0, 400.0])
            .unwrap();
        let mut clearance = Clearance::default();
        let mut spots = Vec::new();
        let held = joined(
            &kit,
            drawn(&kit, &line, 0.0),
            [&mut clearance, &mut tops],
            |asked| {
                let Asked::Support { .. } = asked else {
                    return false;
                };
                assert!(!spots.contains(asked));
                spots.push(asked.clone());
                true
            },
        );
        assert_eq!(held.frames, line);
        assert_eq!(spots.len(), 1);
        let unheld = joined(
            &kit,
            drawn(&kit, &line, 0.0),
            [&mut clearance, &mut tops],
            |_| false,
        );
        assert!(!unheld.joined);
        assert_eq!(unheld.frames, Vec::<usize>::new());
    }

    #[test]
    fn needs_a_goal() {
        let kit = kit();
        let mut from = drawn(&kit, &[STRAIGHT; 3], 0.0);
        from.goal = None;
        let mut clearance = Clearance::default();
        let site = StrokeSite {
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &Clearance::default(),
            seams: None,
            ramps: None,
        };
        assert!(matches!(
            DrawnJoin::new(&site, from),
            Err(StrokeError::Staging)
        ));
    }
}
