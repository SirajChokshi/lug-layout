#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::collections::HashSet;
use std::f64::consts::TAU;

use brick_math::trig::{cos, sin};
use brick_track::polygon::{edge_normals, outline_box, Polygon};
use brick_track::{
    Algebraic, ClearClosure, Clearance, ClosureEnds, Frame, KitFrames, Outcome, Placed, Step,
    SupportQuery, HEADINGS, NO_OBSTACLE,
};
use random::Random;

const SCENES: u64 = 500;
const FAR_SCENES: u64 = 40;
const MOST_FAR_PIECES: usize = 12;
const QUERIES: usize = 12;
const MOST_PIECES: usize = 7;
const STUD: f64 = 20.0;
const HALF_WIDTH: f64 = 40.0;
const TOUCHING: f64 = 1e-6;
const PIECE_COST: f64 = 1e6;
const SEGMENT_COST: f64 = 1e-3;

type Lattice = [i64; 8];
type Outline = Vec<[f64; 2]>;

#[derive(Clone, Copy, PartialEq)]
struct At {
    position: Lattice,
    heading: i64,
}

#[derive(Clone, Copy)]
struct Move {
    delta: Lattice,
    turn: i64,
    length: f64,
}

const GENTLE: [Move; 3] = [
    Move {
        delta: [16, 0, 0, 0, 0, 0, 0, 0],
        turn: 0,
        length: 320.0,
    },
    Move {
        delta: [0, 0, 0, 0, 40, -40, 0, 0],
        turn: 1,
        length: 800.0 * TAU / 16.0,
    },
    Move {
        delta: [0, 0, 0, 40, -40, 0, 0, 0],
        turn: -1,
        length: 800.0 * TAU / 16.0,
    },
];

const SHARP: [Move; 3] = [
    GENTLE[0],
    Move {
        delta: [8, 0, 0, 0, 8, 0, 0, 0],
        turn: 4,
        length: 160.0 * TAU / 4.0,
    },
    Move {
        delta: [8, 0, 0, 0, -8, 0, 0, 0],
        turn: -4,
        length: 160.0 * TAU / 4.0,
    },
];

#[derive(Default)]
struct Cheapest {
    run: Option<Vec<u8>>,
    met_a_crossing: bool,
}

struct Scene {
    moves: [Move; 3],
    start: At,
    goal: At,
    solids: Vec<Outline>,
    tops: Vec<Outline>,
    start_owner: i32,
    goal_owner: i32,
    supported_every: u64,
}

fn sin_cos(turns: f64) -> (f64, f64) {
    (sin(TAU * turns), cos(TAU * turns))
}

fn plane(position: &Lattice) -> [f64; 2] {
    position
        .iter()
        .zip(0..)
        .fold([0.0; 2], |[x, z], (&c, power)| {
            let (sin, cos) = sin_cos(f64::from(power) / 16.0);
            [x + c as f64 * cos * STUD, z + c as f64 * sin * STUD]
        })
}

fn after(at: At, step: Move) -> At {
    let mut position = at.position;
    for (power, &c) in step.delta.iter().enumerate() {
        let turned = (power + at.heading as usize) % 16;
        position[turned % 8] += if turned < 8 { c } else { -c };
    }
    At {
        position,
        heading: (at.heading + step.turn).rem_euclid(16),
    }
}

fn local_outline(step: Move) -> Outline {
    let [x, z] = plane(&step.delta);
    let (sin, cos) = sin_cos(step.turn as f64 / 16.0);
    let half = HALF_WIDTH;
    vec![
        [0.0, -half],
        [x + sin * half, z - cos * half],
        [x - sin * half, z + cos * half],
        [0.0, half],
    ]
}

fn moved(outline: &Outline, heading: i64, [dx, dz]: [f64; 2]) -> Outline {
    let (sin, cos) = sin_cos(heading as f64 / 16.0);
    outline
        .iter()
        .map(|[x, z]| [cos * x - sin * z + dx, sin * x + cos * z + dz])
        .collect()
}

fn laid(step: Move, at: At) -> Outline {
    moved(&local_outline(step), at.heading, plane(&at.position))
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

fn supported(every: u64, query: SupportQuery) -> bool {
    let mixed = query
        .coefficients
        .iter()
        .fold(u64::from(query.frame) + 1, |sum, &c| {
            sum.wrapping_mul(31).wrapping_add_signed(c)
        });
    mixed.is_multiple_of(every)
}

fn blocks(piece: &Outline, other: &Outline, joined: &[&Outline]) -> bool {
    let both = shared(piece, other);
    area(&both) > TOUCHING
        && joined
            .iter()
            .all(|join| area(&both) - area(&shared(&both, join)) > TOUCHING)
}

impl Scene {
    fn clear(&self, step: usize, at: At, first: bool) -> bool {
        let piece = laid(self.moves[step], at);
        let last = after(at, self.moves[step]) == self.goal;
        let owners: Vec<i32> = [(first, self.start_owner), (last, self.goal_owner)]
            .into_iter()
            .filter_map(|(touches, owner)| (touches && owner != NO_OBSTACLE).then_some(owner))
            .collect();
        let joined: Vec<&Outline> = owners.iter().map(|&o| &self.solids[o as usize]).collect();
        let solid = (0..)
            .zip(&self.solids)
            .any(|(id, solid)| !owners.contains(&id) && blocks(&piece, solid, &joined));
        let topped = self.tops.iter().any(|top| blocks(&piece, top, &joined));
        let origin = self.start.position;
        let query = SupportQuery {
            frame: step as u8,
            heading: at.heading as u8,
            coefficients: std::array::from_fn(|k| at.position[k] - origin[k]),
        };
        !solid && (!topped || supported(self.supported_every, query))
    }

    fn walk(&self, run: &[u8]) -> Vec<At> {
        let mut path = vec![self.start];
        for &step in run {
            path.push(after(path[path.len() - 1], self.moves[step as usize]));
        }
        path
    }

    fn lays(&self, run: &[u8]) -> bool {
        let path = self.walk(run);
        let pieces: Vec<Outline> = run
            .iter()
            .zip(&path)
            .map(|(&step, &at)| laid(self.moves[step as usize], at))
            .collect();
        path[run.len()] == self.goal
            && run
                .iter()
                .enumerate()
                .all(|(i, &step)| self.clear(step.into(), path[i], i == 0))
            && (2..run.len())
                .all(|i| (0..i - 1).all(|j| area(&shared(&pieces[i], &pieces[j])) <= TOUCHING))
    }

    fn cheapest(&self) -> Cheapest {
        let mut found = Cheapest::default();
        self.extend(self.start, &mut Vec::new(), &mut Vec::new(), &mut found);
        found
    }

    fn extend(&self, at: At, run: &mut Vec<u8>, pieces: &mut Vec<Outline>, found: &mut Cheapest) {
        if !run.is_empty() && at == self.goal {
            if found
                .run
                .as_ref()
                .is_none_or(|best| cost(&self.moves, run) < cost(&self.moves, best))
            {
                found.run = Some(run.clone());
            }
            return;
        }
        if run.len() == found.run.as_ref().map_or(MOST_PIECES, Vec::len) {
            return;
        }
        for (step, &way) in self.moves.iter().enumerate() {
            if !self.clear(step, at, run.is_empty()) {
                continue;
            }
            let piece = laid(way, at);
            let earlier = &pieces[..pieces.len().saturating_sub(1)];
            if earlier.iter().any(|e| area(&shared(&piece, e)) > TOUCHING) {
                found.met_a_crossing = true;
                continue;
            }
            run.push(step as u8);
            pieces.push(piece);
            self.extend(after(at, way), run, pieces, found);
            run.pop();
            pieces.pop();
        }
    }
}

fn cost(moves: &[Move; 3], run: &[u8]) -> f64 {
    let pieces: f64 = run
        .iter()
        .map(|&step| PIECE_COST + moves[step as usize].length)
        .sum();
    let changes = run.windows(2).filter(|pair| pair[0] != pair[1]).count();
    pieces + SEGMENT_COST * (changes + 1) as f64
}

fn kit(moves: [Move; 3]) -> KitFrames {
    let frames = moves
        .iter()
        .map(|&step| {
            let outlines: Vec<Vec<f64>> = (0..HEADINGS as i64)
                .map(|heading| moved(&local_outline(step), heading, [0.0; 2]).concat())
                .collect();
            Frame::new(
                step.delta.map(|c| c as f64),
                step.turn as i32,
                step.length,
                std::array::from_fn(|heading| outline_box(&outlines[heading])),
                outlines,
            )
        })
        .collect();
    let basis = |of: fn(f64) -> f64| std::array::from_fn(|k| of(TAU * k as f64 / 16.0));
    KitFrames {
        frames,
        max_step_ldu: 320.0,
        min_length_ldu: moves[1].length,
        basis_x: basis(cos),
        basis_z: basis(sin),
        pieces_left: Default::default(),
    }
}

fn overlapping(random: &mut Random, moves: [Move; 3], at: At) -> Outline {
    let step = moves[random.below(3)];
    let back = random.among(&[0.0, 12.0, 60.0]);
    let (sin, cos) = sin_cos(at.heading as f64 / 16.0);
    moved(&laid(step, at), 0, [-back * cos, -back * sin])
}

fn any_scene(random: &mut Random, moves: [Move; 3]) -> Scene {
    let start = At {
        position: [0; 8].map(|_| random.among(&[-40, 0, 0, 0, 3])),
        heading: random.below(16) as i64,
    };
    let turned = |at: At| At {
        heading: (at.heading + 8) % 16,
        ..at
    };
    let mut goal = start;
    let mut path = vec![goal];
    for _ in 0..3 + random.below(MOST_PIECES - 2) {
        goal = after(goal, moves[random.below(3)]);
        path.push(goal);
    }
    let mut scene = Scene {
        moves,
        start,
        goal,
        solids: Vec::new(),
        tops: Vec::new(),
        start_owner: NO_OBSTACLE,
        goal_owner: NO_OBSTACLE,
        supported_every: 1 + random.below(3) as u64,
    };
    for _ in 0..random.below(7) {
        let near = plane(&random.among(&path).position);
        let [x, z] = near.map(|at| at + random.below(500) as f64 - 250.0);
        let [w, h] = [0; 2].map(|_| 5.0 + random.below(60) as f64);
        let block = moved(
            &vec![[-w, -h], [w, -h], [w, h], [-w, h]],
            random.below(16) as i64,
            [x + 0.37, z + 0.53],
        );
        if random.below(3) == 0 {
            scene.tops.push(block);
        } else {
            scene.solids.push(block);
        }
    }
    if random.below(2) == 0 {
        scene.start_owner = scene.solids.len() as i32;
        scene.solids.push(overlapping(random, moves, turned(start)));
    }
    if random.below(2) == 0 {
        scene.goal_owner = scene.solids.len() as i32;
        scene.solids.push(overlapping(random, moves, goal));
    }
    scene
}

fn solve(scene: &Scene, kit: &KitFrames, algebraic: &Algebraic, slice: u32) -> Outcome {
    let filled = |outlines: &[Outline]| {
        let mut clearance = Clearance::default();
        for outline in outlines {
            clearance.add(&outline.concat()).unwrap();
        }
        clearance
    };
    let (solids, tops) = (filled(&scene.solids), filled(&scene.tops));
    let [origin_x, origin_z] = plane(&scene.start.position);
    let ends = ClosureEnds {
        start_heading: scene.start.heading as usize,
        origin_x,
        origin_z,
        final_coefficients: std::array::from_fn(|k| {
            (scene.goal.position[k] - scene.start.position[k]) as f64
        }),
        final_heading: scene.goal.heading as usize,
        start_owner: scene.start_owner,
        goal_owner: scene.goal_owner,
    };
    let mut closure = ClearClosure::new(ends, algebraic.clone());
    loop {
        match closure.advance(kit, &solids, &tops, &mut slice.clone()) {
            Step::Done(outcome) => return outcome,
            Step::NeedSupport(query) => {
                assert!(closure.answer(supported(scene.supported_every, query), &[]));
            }
            Step::NeedClearing(query) => panic!("asked about {query:?} without being told to"),
            Step::Pending => {}
        }
    }
}

fn runs_to(moves: &[Move; 3], goal: At, at: At, run: &mut Vec<u8>, found: &mut Vec<Vec<u8>>) {
    if !run.is_empty() && at == goal {
        found.push(run.clone());
        return;
    }
    if run.len() == MOST_PIECES {
        return;
    }
    for (step, &way) in moves.iter().enumerate() {
        run.push(step as u8);
        runs_to(moves, goal, after(at, way), run, found);
        run.pop();
    }
}

#[test]
fn a_closure_lays_the_cheapest_run_that_reaches_its_goal_and_clears_everything() {
    let kits = [GENTLE, SHARP].map(|moves| (moves, kit(moves)));
    let (mut closed, mut blocked) = (0, 0);
    for seed in 0..SCENES {
        let (moves, kit) = &kits[(seed % 2) as usize];
        let scene = any_scene(&mut Random(seed), *moves);
        let unaided = Algebraic::default();
        let outcome = solve(&scene, kit, &unaided, u32::MAX);
        assert_eq!(outcome, solve(&scene, kit, &unaided, 1), "scene {seed}");
        let cheapest = scene.cheapest();
        let least = cheapest
            .run
            .map_or(f64::INFINITY, |best| cost(&scene.moves, &best));
        let laid = match &outcome {
            Outcome::Exact(run) => {
                assert!(scene.lays(run), "scene {seed}");
                closed += 1;
                if run.len() > MOST_PIECES {
                    f64::INFINITY
                } else {
                    cost(&scene.moves, run)
                }
            }
            _ => {
                blocked += 1;
                f64::INFINITY
            }
        };
        let rounding = SEGMENT_COST / 2.0;
        assert!(laid >= least - rounding, "scene {seed}");
        assert!(
            laid <= least + rounding || cheapest.met_a_crossing,
            "scene {seed}"
        );
    }
    assert!(closed > 200 && blocked > 100, "{closed} {blocked}");
}

impl Scene {
    fn fewest_past_what_stands(&self) -> Option<Vec<u8>> {
        let mut reached = HashSet::new();
        let mut frontier = vec![(self.start, Vec::new())];
        for depth in 0..MOST_FAR_PIECES {
            let mut next = Vec::new();
            for (at, run) in &frontier {
                for (step, &way) in self.moves.iter().enumerate() {
                    let end = after(*at, way);
                    if reached.contains(&(end.position, end.heading))
                        || !self.clear(step, *at, depth == 0)
                    {
                        continue;
                    }
                    let run = [run.as_slice(), &[step as u8]].concat();
                    if end == self.goal {
                        return Some(run);
                    }
                    reached.insert((end.position, end.heading));
                    next.push((end, run));
                }
            }
            frontier = next;
        }
        None
    }
}

#[test]
fn a_closure_past_the_table_of_last_pieces_still_lays_the_fewest() {
    let kit = kit(GENTLE);
    let mut far = 0;
    for seed in 0..FAR_SCENES {
        let mut random = Random(seed);
        let mut scene = any_scene(&mut random, GENTLE);
        for _ in 0..6 {
            scene.goal = after(scene.goal, scene.moves[random.below(3)]);
        }
        scene.solids.truncate(3);
        scene.goal_owner = NO_OBSTACLE;
        scene.start_owner = NO_OBSTACLE;
        let Some(fewest) = scene.fewest_past_what_stands() else {
            continue;
        };
        if fewest.len() <= MOST_PIECES || !scene.lays(&fewest) {
            continue;
        }
        match solve(&scene, &kit, &Algebraic::default(), u32::MAX) {
            Outcome::Exact(run) => {
                assert!(scene.lays(&run), "scene {seed}");
                assert_eq!(run.len(), fewest.len(), "scene {seed}");
                far += 1;
            }
            other => panic!("scene {seed} {other:?} {fewest:?}"),
        }
    }
    assert!(far > 10, "{far}");
}

#[test]
fn a_closure_told_runs_that_ignore_what_stands_lays_the_cheapest_that_is_clear() {
    let kits = [GENTLE, SHARP].map(|moves| (moves, kit(moves)));
    let (mut given, mut searched, mut only_given) = (0, 0, 0);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let (moves, kit) = &kits[(seed % 2) as usize];
        let scene = any_scene(&mut random, *moves);
        let mut runs = Vec::new();
        runs_to(
            &scene.moves,
            scene.goal,
            scene.start,
            &mut Vec::new(),
            &mut runs,
        );
        let shortest = runs.iter().min_by_key(|run| run.len()).cloned();
        let known = shortest.as_ref().filter(|_| random.below(2) == 0);
        let fewest = known.map_or(0.0, |run| run.len() as f64);
        runs.retain(|_| random.below(4) == 0);
        let told = Algebraic {
            run: shortest,
            fewest_pieces: fewest,
            within_turns: runs,
            ..Algebraic::default()
        };
        let price = |run: &Vec<u8>| cost(&scene.moves, run);
        let clear = told.within_turns.iter().filter(|run| scene.lays(run));
        let least_told = clear.min_by(|a, b| price(a).total_cmp(&price(b)));
        let outcome = solve(&scene, kit, &told, u32::MAX);
        if told.run.as_ref().is_some_and(|run| scene.lays(run)) {
            assert_eq!(outcome, Outcome::Exact(told.run.clone().unwrap()));
            given += 1;
        } else if least_told.is_some_and(|run| run.len() as f64 <= fewest) {
            assert_eq!(outcome, Outcome::Exact(least_told.unwrap().clone()));
            given += 1;
        } else {
            let cheapest = scene.cheapest();
            let least = cheapest.run.as_ref().map_or(f64::INFINITY, price);
            let laid = match &outcome {
                Outcome::Exact(run) => {
                    assert!(scene.lays(run), "scene {seed}");
                    searched += 1;
                    Some(run).filter(|run| run.len() <= MOST_PIECES)
                }
                _ => None,
            };
            let laid = laid.map_or(f64::INFINITY, price);
            let rounding = SEGMENT_COST / 2.0;
            assert!(laid >= least - rounding, "scene {seed}");
            assert!(
                laid <= least + rounding || cheapest.met_a_crossing,
                "scene {seed}"
            );
            let told = least_told.map_or(f64::INFINITY, price);
            assert!(laid <= told + rounding, "scene {seed}");
        }

        let only = Algebraic {
            run: None,
            fewest_pieces: f64::INFINITY,
            ..told.clone()
        };
        let laid = match solve(&scene, kit, &only, u32::MAX) {
            Outcome::Exact(run) => {
                assert!(only.within_turns.contains(&run), "scene {seed}");
                Some(price(&run))
            }
            _ => None,
        };
        assert_eq!(laid, least_told.map(price), "scene {seed}");
        only_given += usize::from(laid.is_some());
    }
    assert!(
        given > 150 && searched > 40 && only_given > 80,
        "{given} {searched} {only_given}"
    );
}

#[test]
fn what_blocks_a_piece_is_the_first_outline_it_overlaps_past_the_ones_it_joins() {
    let (mut hit, mut spared) = (0, 0);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut clearance = Clearance::default();
        let mut standing: Vec<Outline> = Vec::new();
        let any = |random: &mut Random| {
            let at = [0; 2].map(|_| random.below(1_400) as f64 - 700.0 + 0.37);
            let turn = random.below(16) as i64;
            moved(&local_outline(GENTLE[random.below(3)]), turn, at)
        };
        for _ in 0..QUERIES {
            let kept = standing.len() - random.below(3).min(standing.len());
            standing.truncate(kept);
            clearance.truncate(kept);
            for _ in 0..random.below(5) {
                let outline = any(&mut random);
                clearance.add(&outline.concat()).unwrap();
                standing.push(outline);
            }
            let piece = any(&mut random);
            let joined = [0; 2].map(|_| random.below(2 * standing.len() + 1) as i32 - 1);
            let joins: Vec<&Outline> = joined
                .iter()
                .filter_map(|&id| standing.get(usize::try_from(id).ok()?))
                .collect();
            let first = (0..)
                .zip(&standing)
                .find(|(id, other)| !joined.contains(id) && blocks(&piece, other, &joins))
                .map_or(NO_OBSTACLE, |(id, _)| id);
            let [x, z] = [300.0, -500.0];
            let points = moved(&piece, 0, [-x, -z]).concat();
            let mut normals = Vec::new();
            edge_normals(&points, &mut normals);
            let placed = Placed {
                outline: Polygon {
                    points: &points,
                    normals: &normals,
                },
                bounds: &outline_box(&points),
                x,
                z,
            };
            assert_eq!(clearance.blocker(placed, joined), Ok(first), "scene {seed}");
            hit += usize::from(first != NO_OBSTACLE);
            spared += usize::from(
                joins
                    .iter()
                    .any(|join| area(&shared(&piece, join)) > TOUCHING),
            );
        }
    }
    assert!(hit > 1_000 && spared > 150, "{hit} {spared}");
}

#[test]
fn a_long_detour_past_a_building_closes() {
    let cases = [
        (
            vec![1, 2, 2, 2, 0, 0, 2, 2, 2],
            vec![
                [
                    1264.6397208608028,
                    -178.55726700720584,
                    1304.6397208608028,
                    -138.55726700720584,
                ],
                [
                    1189.0302199934101,
                    -343.9289419368731,
                    1229.0302199934101,
                    -303.9289419368731,
                ],
            ],
            vec![1, 1, 1, 2, 2, 2, 2, 2, 0, 0, 2, 2, 2, 2, 2, 1, 1],
        ),
        (
            vec![1, 1, 1, 0, 0, 0, 1, 1, 1],
            vec![[
                1148.603251446021,
                1417.424324750098,
                1188.603251446021,
                1457.424324750098,
            ]],
            vec![2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2],
        ),
        (
            vec![0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
            vec![[1280.0, -160.0, 1600.0, 160.0]],
            vec![1, 0, 2, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 2],
        ),
        (
            vec![0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
            vec![[1600.0, -320.0, 1920.0, 320.0]],
            vec![1, 1, 2, 2, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2],
        ),
        (
            vec![0, 0, 0, 1, 1, 1, 1, 1, 1, 0],
            vec![[1220.0, -260.0, 1700.0, 60.0]],
            vec![2, 2, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 0],
        ),
        (
            vec![0, 0, 0, 0, 1, 1, 1, 1, 1],
            vec![[1200.0, -80.0, 1360.0, 80.0]],
            vec![
                2, 2, 2, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2,
            ],
        ),
        (
            vec![0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
            vec![[1200.0, -80.0, 1360.0, 80.0]],
            vec![
                2, 2, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2,
            ],
        ),
    ];
    let kit = kit(GENTLE);
    for (blocked, obstacles, expected) in cases {
        let start = At {
            position: [0; 8],
            heading: 0,
        };
        let goal = blocked
            .iter()
            .fold(start, |at, &step| after(at, GENTLE[step as usize]));
        let scene = Scene {
            moves: GENTLE,
            start,
            goal,
            solids: obstacles
                .iter()
                .map(|&[x0, z0, x1, z1]| vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]])
                .collect(),
            tops: Vec::new(),
            start_owner: NO_OBSTACLE,
            goal_owner: NO_OBSTACLE,
            supported_every: 1,
        };
        let algebraic = Algebraic {
            run: Some(blocked.clone()),
            fewest_pieces: blocked.len() as f64,
            within_turns: vec![blocked],
            ..Algebraic::default()
        };
        let outcome = solve(&scene, &kit, &algebraic, u32::MAX);
        assert_eq!(outcome, Outcome::Exact(expected.clone()));
        assert!(scene.lays(&expected));
        assert_eq!(outcome, solve(&scene, &kit, &algebraic, 1));
    }
}
