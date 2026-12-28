#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::collections::{HashMap, HashSet};
use std::f64::consts::TAU;

use brick_math::trig::{cos, sin};
use brick_track::clearance::studless_top_blocker;
use brick_track::polygon::outline_box;
use brick_track::{
    Algebraic, ClearClosure, Clearance, ClosureEnds, Entry, Frame, KitFrames, Outcome, Step,
    HEADINGS, NO_OBSTACLE, RUN_CROSSING,
};
use random::Random;

const STUD: f64 = 20.0;
const TOUCHING: f64 = 1e-6;
const HALF_WIDTH: f64 = 80.0;
const STRAIGHT: f64 = 320.0;
const RADIUS: f64 = 800.0;

type Lattice = [i64; 8];
type Outline = Vec<[f64; 2]>;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
struct At {
    position: Lattice,
    heading: i64,
}

#[derive(Clone, Copy)]
struct Move {
    exit: At,
    entry: At,
    length: f64,
}

const ORIGIN: Lattice = [0; 8];
const CURVED: Lattice = [0, 0, 0, 0, 40, -40, 0, 0];
const BEHIND: At = At {
    position: ORIGIN,
    heading: 8,
};
const MOVES: [Move; 3] = [
    Move {
        exit: At {
            position: [16, 0, 0, 0, 0, 0, 0, 0],
            heading: 0,
        },
        entry: BEHIND,
        length: STRAIGHT,
    },
    Move {
        exit: At {
            position: CURVED,
            heading: 1,
        },
        entry: BEHIND,
        length: RADIUS * TAU / 16.0,
    },
    Move {
        exit: At {
            position: [0, 0, 0, 40, -40, 0, 0, 0],
            heading: 15,
        },
        entry: At {
            position: CURVED,
            heading: 1,
        },
        length: RADIUS * TAU / 16.0,
    },
];

fn sin_cos(turns: f64) -> (f64, f64) {
    (sin(TAU * turns), cos(TAU * turns))
}

fn plane(position: &Lattice) -> [f64; 2] {
    let mut at = [0.0; 2];
    for (power, &c) in position.iter().enumerate() {
        let (sin, cos) = sin_cos(power as f64 / 16.0);
        at = [at[0] + c as f64 * cos * STUD, at[1] + c as f64 * sin * STUD];
    }
    at
}

fn turned(position: &Lattice, heading: i64) -> Lattice {
    let mut out = ORIGIN;
    for (power, &c) in position.iter().enumerate() {
        let to = (power + heading.rem_euclid(16) as usize) % 16;
        out[to % 8] += if to < 8 { c } else { -c };
    }
    out
}

fn placed(from: At, local: At) -> At {
    let moved = turned(&local.position, from.heading);
    At {
        position: std::array::from_fn(|k| from.position[k] + moved[k]),
        heading: (from.heading + local.heading).rem_euclid(16),
    }
}

fn inverse(at: At) -> At {
    At {
        position: turned(&at.position, 8 - at.heading),
        heading: (-at.heading).rem_euclid(16),
    }
}

fn after(at: At, step: usize) -> At {
    placed(at, MOVES[step].exit)
}

fn before(at: At, step: usize) -> At {
    placed(at, inverse(MOVES[step].exit))
}

fn laid_at(at: At, step: usize) -> At {
    placed(placed(at, BEHIND), inverse(MOVES[step].entry))
}

fn part_outline(step: usize) -> Outline {
    if step == 0 {
        let [half, end] = [HALF_WIDTH, STRAIGHT];
        return vec![[0.0, -half], [end, -half], [end, half], [0.0, half]];
    }
    let on_arc = |radius: f64, turns: f64| {
        let (sin, cos) = sin_cos(turns);
        [radius * sin, RADIUS - radius * cos]
    };
    let outer = (0..=4).map(|k| on_arc(RADIUS + HALF_WIDTH, f64::from(k) / 64.0));
    let inner = [1.0 / 16.0, 0.0].map(|turns| on_arc(RADIUS - HALF_WIDTH, turns));
    outer.chain(inner).collect()
}

fn moved(outline: &Outline, at: At) -> Outline {
    let (sin, cos) = sin_cos(at.heading as f64 / 16.0);
    let [dx, dz] = plane(&at.position);
    let turn = |[x, z]: &[f64; 2]| [cos * x - sin * z + dx, sin * x + cos * z + dz];
    outline.iter().map(turn).collect()
}

fn laid(at: At, step: usize) -> Outline {
    moved(&part_outline(step), laid_at(at, step))
}

fn shared(a: &Outline, b: &Outline) -> Outline {
    let mut kept = a.clone();
    for (i, &[ax, az]) in b.iter().enumerate() {
        let [bx, bz] = b[(i + 1) % b.len()];
        let side = |[x, z]: [f64; 2]| (bx - ax) * (z - az) - (bz - az) * (x - ax);
        let mut next = Vec::new();
        for (j, &p) in kept.iter().enumerate() {
            let q = kept[(j + 1) % kept.len()];
            let (here, there) = (side(p), side(q));
            if here >= 0.0 {
                next.push(p);
            }
            if (here >= 0.0) != (there >= 0.0) {
                let t = here / (here - there);
                next.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
        }
        kept = next;
    }
    kept
}

fn area(outline: &Outline) -> f64 {
    let around = outline.iter().zip(outline.iter().cycle().skip(1));
    around.map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

fn meet(a: &Outline, b: &Outline) -> bool {
    let apart = |axis: usize| {
        let low = |o: &Outline| o.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
        let high = |o: &Outline| o.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
        high(a) <= low(b) || high(b) <= low(a)
    };
    !apart(0) && !apart(1) && area(&shared(a, b)) > TOUCHING
}

const SCENES: u64 = 252;
const ROUNDS: usize = 3;
const MOST_PIECES: usize = 17;
const MOST_EXTRA_PIECES: usize = 5;
const KNOWN_PIECES: usize = 12;
const DETOUR_PIECES: usize = 3 * HEADINGS;

const WAYS: [Way; 6] = [
    Way::Back,
    Way::Onward,
    Way::Back,
    Way::Onward,
    Way::Behind,
    Way::Round,
];
const LEAST_REACHED: [(&str, usize); 6] = [
    ("asked", 300),
    ("the run told", 50),
    ("the cheapest told", 25),
    ("a detour", 90),
    ("none", 200),
    ("none, for a reason", 180),
];

fn mixed(salt: u64, step: usize, at: At) -> u64 {
    let fields = at.position.iter().chain([&at.heading]);
    let start = salt.wrapping_mul(97).wrapping_add(step as u64 + 1);
    let sum = fields.fold(start, |sum, &c| sum.wrapping_mul(31).wrapping_add_signed(c));
    sum.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 40
}

fn cost(run: &[u8]) -> (usize, usize, usize) {
    let straights = run.iter().filter(|&&step| step == 0).count();
    let changes = run.windows(2).filter(|pair| pair[0] != pair[1]).count();
    (run.len(), straights, changes)
}

#[derive(Clone, Copy)]
enum Way {
    Onward,
    Back,
    Behind,
    Round,
}

struct Scene {
    start: At,
    goal: At,
    solids: Vec<Outline>,
    model_of: Vec<Option<u64>>,
    tops: Vec<Outline>,
    start_owner: i32,
    goal_owner: i32,
}

type Clear = HashMap<(usize, At, bool), Result<Outline, Vec<i32>>>;

struct Slow<'a> {
    scene: &'a Scene,
    fewest_left: &'a HashMap<At, usize>,
    clear: Clear,
    found: Vec<Vec<u8>>,
    every: bool,
}

impl Scene {
    fn between(start: At, goal: At) -> Self {
        Self {
            start,
            goal,
            solids: Vec::new(),
            model_of: Vec::new(),
            tops: Vec::new(),
            start_owner: NO_OBSTACLE,
            goal_owner: NO_OBSTACLE,
        }
    }

    fn clears(&self, solid: usize, step: usize, at: At) -> bool {
        self.model_of[solid]
            .is_some_and(|model| mixed(model, step, laid_at(at, step)).is_multiple_of(3))
    }

    fn rests(&self, step: usize, at: At) -> bool {
        mixed(0, step, at).is_multiple_of(2)
    }

    fn in_the_way(&self, step: usize, at: At, first: bool) -> Result<Outline, Vec<i32>> {
        let piece = laid(at, step);
        let last = after(at, step) == self.goal;
        let joined: Vec<i32> = [(first, self.start_owner), (last, self.goal_owner)]
            .into_iter()
            .filter_map(|(touches, owner)| (touches && owner != NO_OBSTACLE).then_some(owner))
            .collect();
        let outside = |other: &Outline| {
            meet(&piece, other) && {
                let both = shared(&piece, other);
                let within = |&id: &i32| area(&shared(&both, &self.solids[id as usize]));
                joined.iter().all(|id| area(&both) - within(id) > TOUCHING)
            }
        };
        let solids = (0..self.solids.len()).filter(|&id| {
            !joined.contains(&(id as i32))
                && outside(&self.solids[id])
                && !self.clears(id, step, at)
        });
        let mut found: Vec<i32> = solids.map(|id| id as i32).collect();
        if !self.rests(step, at) {
            let tops = (0..self.tops.len()).filter(|&id| outside(&self.tops[id]));
            found.extend(tops.map(|id| studless_top_blocker(id as i32)));
        }
        if found.is_empty() {
            Ok(piece)
        } else {
            Err(found)
        }
    }

    fn fewest_left(&self, known: &HashMap<At, usize>, at: At) -> usize {
        let ahead = placed(inverse(self.goal), at);
        known.get(&ahead).copied().unwrap_or_else(|| {
            let [x, z] = plane(&ahead.position);
            let straight = ((x * x + z * z).sqrt() / STRAIGHT - 1e-9).ceil() as usize;
            straight.max(KNOWN_PIECES + 1)
        })
    }

    fn slow<'a>(&'a self, fewest_left: &'a HashMap<At, usize>) -> Slow<'a> {
        Slow {
            scene: self,
            fewest_left,
            clear: HashMap::new(),
            found: Vec::new(),
            every: false,
        }
    }
}

impl Slow<'_> {
    fn cheapest(&mut self, most: usize) -> Option<Vec<u8>> {
        self.found.clear();
        self.extend(self.scene.start, most, &mut Vec::new(), &mut Vec::new());
        self.found.iter().min_by_key(|run| cost(run)).cloned()
    }

    fn piece(&mut self, step: usize, at: At, first: bool) -> Result<Outline, Vec<i32>> {
        let known = self.clear.entry((step, at, first));
        let fresh = || self.scene.in_the_way(step, at, first);
        known.or_insert_with(fresh).clone()
    }

    fn extend(&mut self, at: At, most: usize, run: &mut Vec<u8>, pieces: &mut Vec<Outline>) {
        if !run.is_empty() && at == self.scene.goal {
            self.found.push(run.clone());
            return;
        }
        for step in 0..MOVES.len() {
            let end = after(at, step);
            let shortest = self.found.iter().map(Vec::len).min();
            let most = shortest.filter(|_| !self.every).unwrap_or(most);
            if run.len() + 1 + self.scene.fewest_left(self.fewest_left, end) > most {
                continue;
            }
            let Ok(piece) = self.piece(step, at, run.is_empty()) else {
                continue;
            };
            let earlier = &pieces[..pieces.len().saturating_sub(1)];
            if earlier.iter().any(|earlier| meet(earlier, &piece)) {
                continue;
            }
            run.push(step as u8);
            pieces.push(piece);
            self.extend(end, most, run, pieces);
            run.pop();
            pieces.pop();
        }
    }

    fn blockers(&mut self, run: &[u8]) -> Vec<i32> {
        let mut at = self.scene.start;
        let mut pieces: Vec<Outline> = Vec::new();
        for (i, &step) in run.iter().enumerate() {
            match self.piece(step.into(), at, i == 0) {
                Err(ids) => return ids,
                Ok(piece) => {
                    let crosses = |earlier: &Outline| meet(earlier, &piece);
                    if pieces[..i.saturating_sub(1)].iter().any(crosses) {
                        return vec![RUN_CROSSING];
                    }
                    pieces.push(piece);
                }
            }
            at = after(at, step.into());
        }
        if at == self.scene.goal {
            Vec::new()
        } else {
            panic!("{run:?} misses the goal")
        }
    }

    fn shut_ends(&mut self) -> Vec<i32> {
        let Scene { start, goal, .. } = *self.scene;
        let mut shut = Vec::new();
        for end in [start, goal] {
            let entered = |step| {
                if end == start {
                    start
                } else {
                    before(goal, step)
                }
            };
            let ways: Vec<_> = (0..MOVES.len())
                .map(|step| self.piece(step, entered(step), entered(step) == start))
                .collect();
            if ways.iter().all(Result::is_err) {
                shut.extend(ways.into_iter().filter_map(Result::err).flatten());
            }
        }
        shut
    }
}

fn fewest_left() -> HashMap<At, usize> {
    let goal = At {
        position: ORIGIN,
        heading: 0,
    };
    let mut known = HashMap::from([(goal, 0)]);
    let mut reached = vec![goal];
    for pieces in 1..=KNOWN_PIECES {
        let mut next = Vec::new();
        for at in reached {
            for step in 0..MOVES.len() {
                let from = before(at, step);
                known.entry(from).or_insert_with(|| {
                    next.push(from);
                    pieces
                });
            }
        }
        reached = next;
    }
    known
}

fn kit() -> KitFrames {
    let frame = |step: usize| {
        let at = |heading| At {
            position: ORIGIN,
            heading,
        };
        let outlines: Vec<Vec<f64>> = (0..HEADINGS as i64)
            .map(|heading| laid(at(heading), step).concat())
            .collect();
        let Move {
            exit,
            entry,
            length,
        } = MOVES[step];
        let mut frame = Frame::new(
            exit.position.map(|c| c as f64),
            if exit.heading == 15 { -1 } else { exit.heading } as i32,
            length,
            std::array::from_fn(|heading| outline_box(&outlines[heading])),
            outlines,
        );
        frame.entry = Entry {
            coefficients: entry.position.map(|c| c as f64),
            heading: entry.heading as i32,
        };
        frame
    };
    KitFrames {
        frames: (0..MOVES.len()).map(frame).collect(),
        max_step_ldu: STRAIGHT,
        min_length_ldu: MOVES[1].length,
        basis_x: std::array::from_fn(|k| sin_cos(k as f64 / 16.0).1),
        basis_z: std::array::from_fn(|k| sin_cos(k as f64 / 16.0).0),
        pieces_left: Default::default(),
    }
}

struct Solved {
    outcome: Outcome,
    questions: usize,
}

fn solve(scene: &Scene, kit: &KitFrames, told: &Algebraic, slice: u32) -> Solved {
    let filled = |outlines: &[Outline]| {
        let mut clearance = Clearance::default();
        for outline in outlines {
            clearance.add(&outline.concat()).unwrap();
        }
        clearance
    };
    let (solids, tops) = (filled(&scene.solids), filled(&scene.tops));
    let origin = scene.start.position;
    let [origin_x, origin_z] = plane(&origin);
    let ends = ClosureEnds {
        start_heading: scene.start.heading as usize,
        origin_x,
        origin_z,
        final_coefficients: std::array::from_fn(|k| (scene.goal.position[k] - origin[k]) as f64),
        final_heading: scene.goal.heading as usize,
        start_owner: scene.start_owner,
        goal_owner: scene.goal_owner,
    };
    let at = |heading: u8, coefficients: [i64; 8]| At {
        position: std::array::from_fn(|k| origin[k] + coefficients[k]),
        heading: heading.into(),
    };
    let mut closure = ClearClosure::new(ends, told.clone());
    closure.ask_clearing();
    let mut asked = HashSet::new();
    loop {
        let step = closure.advance(kit, &solids, &tops, &mut slice.clone());
        match step {
            Step::Pending => {}
            Step::Done(outcome) => {
                return Solved {
                    outcome,
                    questions: asked.len(),
                };
            }
            Step::NeedSupport(query) => {
                assert!(asked.insert((query, None)), "asked {query:?} twice");
                let at = at(query.heading, query.coefficients);
                closure.answer(scene.rests(query.frame.into(), at), &[]);
            }
            Step::NeedClearing(query) => {
                let step = usize::from(query.piece.frame);
                let at = at(query.piece.heading, query.piece.coefficients);
                let laid = laid_at(at, step);
                let placement = closure.placement(kit, &query);
                let [x, z] = plane(&laid.position);
                assert_eq!(placement.heading as i64, laid.heading);
                assert!((placement.x_studs * STUD - x).abs() < TOUCHING);
                assert!((placement.z_studs * STUD - z).abs() < TOUCHING);
                let blocker = query.blocker as usize;
                let model = scene.model_of[blocker];
                let subject = model.unwrap_or(1_000 + blocker as u64);
                assert!(
                    asked.insert((query.piece, Some(subject))),
                    "asked {query:?} twice"
                );
                let yes = scene.clears(blocker, step, at);
                let of_model = (0..).zip(&scene.model_of).filter(|&(_, &of)| of == model);
                let skips: Vec<u32> = of_model.map(|(id, _)| id).collect();
                closure.answer(yes, &skips);
            }
        }
    }
}

fn any_goal(random: &mut Random, start: At, way: Way) -> At {
    if let Way::Round = way {
        let around = 1 + random.below(2);
        let other = (around + 1 + random.below(2)) % 3;
        let at = random.among(&[0, 1, 14, 15]);
        let step = |k| if k == at { other } else { around };
        return (0..16).fold(start, |end, k| after(end, step(k)));
    }
    let leans = random.among(&[[0, 1, 1, 1, 2, 1], [0, 2, 2, 2, 1, 2], [0, 0, 1, 1, 2, 2]]);
    let mut run = |pieces, on: fn(At, usize) -> At| {
        (0..pieces).fold(start, |at, _| on(at, leans[random.below(leans.len())]))
    };
    match way {
        Way::Onward => run(3 + start.heading as usize % 12, after),
        Way::Behind if start.heading % 2 == 0 => run(2 + start.heading as usize % 3, before),
        Way::Behind => {
            let ahead = run(2 + start.heading as usize % 3, after);
            let heading = (ahead.heading + 8) % 16;
            At { heading, ..ahead }
        }
        Way::Back | Way::Round => loop {
            let goal = run(12 + start.heading as usize % 8, after);
            let ahead = placed(inverse(start), goal);
            let [x, z] = plane(&ahead.position);
            if x.abs().max(z.abs()) < 60.0 * STUD && ahead.heading.abs_diff(8) < 4 {
                return goal;
            }
        },
    }
}

fn block(random: &mut Random, position: &Lattice) -> Outline {
    let corner = plane(position).map(|at| (at / STUD).round() + random.below(9) as f64 - 5.0);
    let [x, z] = corner.map(|studs| studs * STUD);
    let [w, h] = [0; 2].map(|_| STUD * (1 + random.below(8)) as f64);
    vec![[x, z], [x + w, z], [x + w, z + h], [x, z + h]]
}

fn any_scene(random: &mut Random, way: Way) -> Scene {
    let start = At {
        position: ORIGIN.map(|_| random.among(&[-24, 0, 0, 0, 16, 7])),
        heading: random.below(16) as i64,
    };
    let goal = any_goal(random, start, way);
    let mut scene = Scene::between(start, goal);
    if random.below(4) != 0 {
        scene.start_owner = 0;
        let step = random.below(3);
        let joined = if random.below(2) == 0 {
            laid(before(start, step), step)
        } else {
            block(random, &start.position)
        };
        scene.solids.push(joined);
        scene.model_of.push(None);
    }
    if random.below(4) != 0 {
        scene.goal_owner = scene.solids.len() as i32;
        let joined = if random.below(2) == 0 {
            laid(goal, random.below(3))
        } else {
            block(random, &goal.position)
        };
        scene.solids.push(joined);
        scene.model_of.push(None);
    }
    scene
}

impl Scene {
    fn stand_on(&mut self, random: &mut Random, run: &[u8]) {
        let end = 1 + random.below(run.len() - 1);
        let on_run = run[..end]
            .iter()
            .fold(self.start, |at, &step| after(at, step.into()));
        let outline = block(random, &on_run.position);
        if random.below(4) == 0 {
            self.tops.push(outline);
            return;
        }
        let model = random.below(3) as u64;
        self.solids.push(outline);
        self.model_of.push((random.below(3) != 0).then_some(model));
        if random.below(2) == 0 {
            self.solids.push(block(random, &on_run.position));
            self.model_of
                .push(random.among(&[Some(model), Some(model + 1), None]));
        }
    }
}

#[test]
fn a_gap_is_closed_past_what_stands_whenever_a_run_a_few_pieces_longer_is_clear() {
    let kit = kit();
    let known = fewest_left();
    let mut tally: HashMap<&str, usize> = HashMap::new();
    let mut count = |what| *tally.entry(what).or_default() += 1;
    for seed in 0..SCENES {
        let random = &mut Random(seed);
        let mut scene = any_scene(random, WAYS[seed as usize % WAYS.len()]);
        let bare = Scene::between(scene.start, scene.goal);
        let mut every = bare.slow(&known);
        let straight_there = scene.fewest_left(&known, scene.start);
        let algebraic = (straight_there.max(1)..=MOST_PIECES).find_map(|most| every.cheapest(most));
        let fewest = algebraic.as_ref().map_or(MOST_PIECES, Vec::len);
        let run = algebraic.unwrap_or_default();
        every.every = true;
        every.cheapest(fewest + 2);
        let mut within_turns = std::mem::take(&mut every.found);
        within_turns.retain(|_| random.below(8) == 0);
        let away = if run.first() == Some(&1) { 2 } else { 1 };
        within_turns.push([[away; 16].as_slice(), &run].concat());
        let told = match random.below(3) {
            _ if run.is_empty() => Algebraic::default(),
            0 => Algebraic {
                arc_left_ldu: MOVES[1].length * (fewest + random.below(6)) as f64 - 400.0,
                ..Algebraic::default()
            },
            1 => Algebraic {
                fewest_pieces: f64::INFINITY,
                within_turns,
                ..Algebraic::default()
            },
            _ => Algebraic {
                run: Some(run.clone()),
                fewest_pieces: random.among(&[0, fewest]) as f64,
                within_turns,
                ..Algebraic::default()
            },
        };
        for _ in 0..ROUNDS {
            let slice = 1 + random.below(4) as u32;
            let solved = solve(&scene, &kit, &told, slice);
            let whole = solve(&scene, &kit, &told, u32::MAX);
            let outcome = solved.outcome;
            assert_eq!(outcome, whole.outcome, "scene {seed}");
            if solved.questions > 0 {
                count("asked");
            }
            let mut slow = scene.slow(&known);
            let within = (told.arc_left_ldu / MOVES[1].length).ceil() + 2.0;
            let most = within.min((fewest + DETOUR_PIECES) as f64) as usize;
            let mut stand_on = run.clone();
            let clear_told = told
                .within_turns
                .iter()
                .filter(|run| slow.blockers(run).is_empty())
                .min_by_key(|run| cost(run))
                .cloned();
            let quick = clear_told
                .clone()
                .filter(|run| run.len() as f64 <= told.fewest_pieces);
            match &outcome {
                Outcome::Exact(run) => {
                    assert_eq!(slow.blockers(run), Vec::<i32>::new(), "scene {seed}");
                    assert!(run.len() <= most, "scene {seed}");
                    stand_on.clone_from(run);
                    if Some(run) == told.run.as_ref() {
                        count("the run told");
                    } else if let Some(told) = &quick {
                        assert_eq!(cost(told), cost(run), "scene {seed}");
                        count("the cheapest told");
                    } else if run.len() > MOST_PIECES {
                        count("past counting");
                    } else {
                        let best = slow.cheapest(run.len()).unwrap();
                        assert_eq!(cost(run), cost(&best), "scene {seed}");
                        count("a detour");
                    }
                }
                Outcome::Blocked(_) | Outcome::Limit => {
                    if told.fewest_pieces == f64::INFINITY {
                        assert_eq!(clear_told, None, "scene {seed}");
                    } else {
                        let most = most.min(fewest + MOST_EXTRA_PIECES).min(MOST_PIECES);
                        assert_eq!(slow.cheapest(most), None, "scene {seed}");
                    }
                    count("none");
                    let told = told.run.iter().chain(&told.within_turns);
                    let mut named = slow.shut_ends();
                    if named.is_empty() {
                        named.extend(told.flat_map(|run| slow.blockers(run)));
                    }
                    if let Outcome::Blocked(blocker) = &outcome {
                        let unnamed = named.is_empty() && *blocker == NO_OBSTACLE;
                        assert!(unnamed || named.contains(blocker), "scene {seed}");
                        count("none, for a reason");
                    } else {
                        assert!(named.is_empty(), "scene {seed}");
                    }
                }
                Outcome::Refused(error) => panic!("scene {seed} {error:?}"),
            }
            if stand_on.is_empty() {
                break;
            }
            scene.stand_on(random, &stand_on);
        }
    }
    let reached = |what| tally.get(what).copied().unwrap_or(0);
    for (what, least) in LEAST_REACHED {
        assert!(reached(what) >= least, "{what} {tally:?}");
    }
}
