#[path = "blocker_cases.rs"]
mod blockers;
#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::collections::BTreeMap;
use std::f64::consts::PI;

use blockers::{any_blocker, any_covering};
use brick_math::trig::{cos, planar_length, sin};
use random::Random;

use super::*;

const WORLDS: u64 = 1_000;
const TURNS: usize = 90;
const BUILDING: usize = 24;
const STUD: f64 = 20.0;
const STRAIGHT: f64 = 16.0;
const RADIUS: f64 = 40.0;
const HALF_WIDTH: f64 = 40.0;
const NONE: i32 = -1;

type Point = [f64; 2];
type Outline = Vec<Point>;
type Coefficients = [f64; COEFFICIENTS];

fn odds(random: &mut Random, one_in: usize) -> bool {
    random.below(one_in) == 0
}

fn within(random: &mut Random, reach: i32) -> f64 {
    f64::from(random.below(2 * reach as usize + 1) as i32 - reach)
}

#[derive(Clone, Copy)]
struct Pose {
    at: Coefficients,
    heading: usize,
}

fn turned(coefficients: Coefficients, heading: usize) -> Coefficients {
    let mut out = [0.0; COEFFICIENTS];
    for (k, value) in coefficients.into_iter().enumerate() {
        let around = (k + heading) % HEADINGS;
        out[around % COEFFICIENTS] += if around < COEFFICIENTS { value } else { -value };
    }
    out
}

fn ldu(at: &Coefficients) -> Point {
    let along = |wave: fn(f64) -> f64| {
        let parts = at.iter().enumerate();
        STUD * parts
            .map(|(k, c)| c * wave(k as f64 * PI / 8.0))
            .sum::<f64>()
    };
    [along(cos), along(sin)]
}

fn spun(outline: &[Point], heading: usize, by: Point) -> Outline {
    let angle = heading as f64 * PI / 8.0;
    let (s, c) = (sin(angle), cos(angle));
    let spin = |&[x, z]: &Point| [by[0] + c * x - s * z, by[1] + s * x + c * z];
    outline.iter().map(spin).collect()
}

fn flat(outline: &[Point]) -> Vec<f64> {
    outline.iter().flatten().copied().collect()
}

struct Piece {
    step: Coefficients,
    turn: i32,
    length: f64,
    outline: Outline,
}

fn piece(turn: i32) -> Piece {
    let mut step = [0.0; COEFFICIENTS];
    let angle = f64::from(turn) * PI / 8.0;
    if turn == 0 {
        step[0] = STRAIGHT;
    } else {
        step[4] = RADIUS * f64::from(turn);
        step[if turn > 0 { 5 } else { 3 }] = -RADIUS * f64::from(turn);
    }
    let end = ldu(&step);
    let across = [-sin(angle) * HALF_WIDTH, cos(angle) * HALF_WIDTH];
    Piece {
        step,
        turn,
        length: STUD
            * if turn == 0 {
                STRAIGHT
            } else {
                RADIUS * PI / 8.0
            },
        outline: vec![
            [0.0, -HALF_WIDTH],
            [end[0] - across[0], end[1] - across[1]],
            [end[0] + across[0], end[1] + across[1]],
            [0.0, HALF_WIDTH],
        ],
    }
}

fn stepped(from: Pose, piece: &Piece) -> Pose {
    let mut at = from.at;
    for (sum, part) in at.iter_mut().zip(turned(piece.step, from.heading)) {
        *sum += part;
    }
    let heading = (from.heading as i32 + piece.turn).rem_euclid(HEADINGS as i32) as usize;
    Pose { at, heading }
}

#[derive(Clone, Debug, Default)]
struct Ask {
    op: u32,
    clearance: usize,
    tops: usize,
    headings: [usize; 2],
    owners: [i32; 2],
    words: Vec<u32>,
    floats: Vec<f64>,
}

fn asked(state: &mut State, kit: u32, ask: &Ask) -> i32 {
    state.words = vec![DRAG_CHANNEL, ask.op, ask.floats.len() as u32];
    state.words.extend(&ask.words);
    state.floats.clone_from(&ask.floats);
    let words = state.words.len();
    state.closure_begin(Begin {
        kit,
        clearance: ask.clearance as u32,
        studless_tops: ask.tops as u32,
        start_heading: ask.headings[0] as u32,
        final_heading: ask.headings[1] as u32,
        start_owner: ask.owners[0],
        goal_owner: ask.owners[1],
        words,
        arc_left_ldu: f64::INFINITY,
    })
}

fn load_kit(state: &mut State, pieces: &[Piece]) -> u32 {
    let mut floats = vec![STRAIGHT * STUD, STRAIGHT * STUD];
    for wave in [cos, sin] {
        floats.extend((0..COEFFICIENTS).map(|k| wave(k as f64 * PI / 8.0)));
    }
    for piece in pieces {
        floats.extend(piece.step);
        floats.extend([f64::from(piece.turn), piece.length]);
        for heading in 0..HEADINGS {
            floats.extend(outline_box(&flat(&spun(&piece.outline, heading, [0.0; 2]))));
        }
    }
    let mut words = Vec::new();
    for piece in pieces {
        for heading in 0..HEADINGS {
            let outline = flat(&spun(&piece.outline, heading, [0.0; 2]));
            words.push(outline.len() as u32);
            floats.extend(outline);
        }
    }
    for _ in pieces {
        floats.extend([0.0; COEFFICIENTS]);
        floats.push(8.0);
    }
    state.words = words;
    state.floats = floats;
    let count = state.floats.len();
    u32::try_from(state.track_kit_new(pieces.len(), count)).unwrap()
}

fn add(state: &mut State, clearance: usize, outlines: &[Outline]) {
    state.words = outlines.iter().map(|o| 2 * o.len() as u32).collect();
    state.floats = outlines.iter().flat_map(|o| flat(o)).collect();
    let count = state.floats.len();
    assert!(state.clearance_add(clearance as u32, outlines.len(), count) >= 0);
}

#[derive(Default)]
struct Scene {
    kits: u32,
    clearances: Vec<Option<Vec<Outline>>>,
    ramps: Vec<(u32, Ask)>,
    last_armed: (u32, usize),
    arms: bool,
}

impl Scene {
    fn stage(&mut self, kit: u32, ask: Ask) {
        match ask.op {
            OP_RAMP_KIT => {
                self.ramps.clear();
                self.arms = false;
            }
            OP_RAMP_DRAG => {
                self.last_armed = (kit, ask.clearance);
                self.arms = ask.words[0] == 1;
            }
            _ => {}
        }
        let spans = |held: &Ask| held.op == ask.op && held.words[..2] == ask.words[..2];
        match self.ramps.iter().position(|(_, held)| spans(held)) {
            Some(at) if ask.op == OP_RAMP_BAND => self.ramps[at] = (kit, ask),
            _ => self.ramps.push((kit, ask)),
        }
    }

    fn opened(&self, pieces: &[Piece], ramps: bool) -> State {
        let mut state = State::new(None);
        for _ in 0..self.kits {
            load_kit(&mut state, pieces);
        }
        for _ in &self.clearances {
            state.clearance_new();
        }
        for (handle, outlines) in self.clearances.iter().enumerate() {
            match outlines {
                Some(outlines) => add(&mut state, handle, outlines),
                None => state.clearance_drop(handle as u32),
            }
        }
        for (kit, ask) in self.ramps.iter().filter(|_| ramps) {
            assert_eq!(asked(&mut state, *kit, ask), 0);
        }
        state
    }

    fn open(&self) -> Vec<usize> {
        let open = |&handle: &usize| self.clearances[handle].is_some();
        (0..self.clearances.len()).filter(open).collect()
    }

    fn any_two(&self, random: &mut Random) -> [usize; 2] {
        let mut open = self.open();
        let first = open.swap_remove(random.below(open.len()));
        [first, open[random.below(open.len())]]
    }

    fn two_near_armed(&self, random: &mut Random) -> [usize; 2] {
        let [first, other] = self.any_two(random);
        let armed = self.last_armed.1;
        if self.clearances[armed].is_none() || odds(random, 2) {
            return [first, other];
        }
        [armed, if other == armed { first } else { other }]
    }

    fn standing(&self, handle: usize) -> &[Outline] {
        self.clearances[handle].as_deref().unwrap_or_default()
    }
}

fn verdict(seed: u64, out: &[u32]) -> (bool, Vec<u32>) {
    let mut random = Random(out.iter().fold(seed, |mixed, &word| {
        (mixed ^ u64::from(word)).wrapping_mul(0x100_0000_01b3)
    }));
    let yes = !odds(&mut random, 3);
    let skips = (0..random.below(3)).map(|_| random.below(20) as u32);
    (yes, skips.collect())
}

type Said = (i32, Vec<u32>);

fn alone(scene: &Scene, pieces: &[Piece], kit: u32, ask: &Ask, seed: u64) -> Vec<Said> {
    let armed = scene.arms && scene.last_armed == (kit, ask.clearance);
    let mut state = scene.opened(pieces, armed);
    let handle = asked(&mut state, kit, ask) as usize;
    let Some(Job {
        work: Work::Drag(mut drag),
        ..
    }) = state.tracks.jobs[handle].take()
    else {
        return Vec::new();
    };
    let handles = [kit, ask.clearance as u32, ask.tops as u32];
    let run = |site: &mut StrokeSite<'_>| {
        let mut said = Vec::new();
        loop {
            let (status, out) = told(&mut drag, site);
            said.push((status, out));
            let out = &said[said.len() - 1].1;
            match &mut drag {
                _ if status == DRAG_DONE => return said,
                Drag::Follow(follow) => {
                    let (yes, skips) = verdict(seed, out);
                    follow.answer(site, yes, &skips);
                }
                Drag::Studless(scan) => {
                    let top = scan.top(site).unwrap();
                    scan.answer(site, verdict(seed, out).0, top).unwrap();
                }
            }
        }
    };
    with_site(&mut state.tracks, handles, run).unwrap()
}

fn told(drag: &mut Drag, site: &mut StrokeSite<'_>) -> Said {
    let next = match drag {
        Drag::Follow(follow) => follow.advance(site),
        Drag::Studless(scan) => scan.advance(site),
    };
    let mut out = Vec::new();
    let status = match (next.unwrap(), drag) {
        (Some(Asked::Clear { blocker, placement }), _) => {
            out.extend([blocker as u32, placement.frame as u32]);
            out.push(placement.heading as u32);
            for along in placement.studs {
                push_float(&mut out, along);
            }
            DRAG_NEEDS_CLEAR
        }
        (
            Some(Asked::Support {
                frame,
                heading,
                coefficients,
            }),
            _,
        ) => {
            out.extend([frame as u32, heading as u32]);
            for part in coefficients {
                push_float(&mut out, part);
            }
            DRAG_NEEDS_SUPPORT
        }
        (None, Drag::Follow(follow)) => {
            let run = follow.followed().unwrap();
            out.extend([run.frames.len() as u32, run.blocked as u32]);
            out.extend([run.blocker as u32, u32::from(run.joined)]);
            out.extend(run.frames.iter().map(|&frame| frame as u32));
            for &part in &run.progress {
                push_float(&mut out, part);
            }
            DRAG_DONE
        }
        (None, Drag::Studless(scan)) => {
            let run = scan.scanned().unwrap();
            out.extend([run.supported as u32, run.blocker as u32]);
            DRAG_DONE
        }
    };
    (status, out)
}

struct Open {
    handle: u32,
    seed: u64,
    wanted: Vec<Said>,
    told: usize,
    owes: bool,
}

impl Open {
    fn step(&mut self, state: &mut State) -> bool {
        let (status, out) = &self.wanted[self.told];
        if self.owes {
            let (yes, skips) = verdict(self.seed, out);
            let count = skips.len();
            state.words = skips;
            assert_eq!(state.closure_answer(self.handle, yes, count), 0);
            self.told += 1;
        } else {
            assert_eq!(state.closure_advance(self.handle, 0), *status);
            assert_eq!(state.out, *out);
        }
        self.owes = !self.owes;
        *status == DRAG_DONE
    }
}

fn any_pose(random: &mut Random) -> Pose {
    let mut at = [0.0; COEFFICIENTS];
    at[0] = 8.0 * within(random, 3);
    at[4] = 8.0 * within(random, 3);
    if odds(random, 3) {
        at[2] = 4.0 * within(random, 2);
    }
    Pose {
        at,
        heading: if odds(random, 2) {
            4 * random.below(4)
        } else {
            random.below(HEADINGS)
        },
    }
}

fn any_outline(random: &mut Random, pieces: &[Piece]) -> Outline {
    if !odds(random, 3) {
        let pose = any_pose(random);
        let outline = &pieces[random.below(3)].outline;
        return spun(outline, pose.heading, ldu(&pose.at));
    }
    let [x, z] = [(); 2].map(|()| 10.0 * within(random, 45));
    let [w, d] = [(); 2].map(|()| f64::from(10 * (1 + random.below(20) as i32)));
    vec![[x, z], [x + w, z], [x + w, z + d], [x, z + d]]
}

fn any_run(random: &mut Random, scene: &Scene, pieces: &[Piece]) -> Ask {
    let start = any_pose(random);
    let [clearance, tops] = scene.two_near_armed(random);
    let owner = |random: &mut Random| random.below(scene.standing(clearance).len() + 2) as i32 - 1;
    let mut owners = [owner(random), owner(random)];
    let frames: Vec<usize> = if odds(random, 6) {
        [&[0; 3][..], &[1; 12], &[0; 3]].concat()
    } else {
        let count = 1 + random.below(6);
        let any = |_| random.among(&[0, 0, 1, 1, 2]);
        (0..count).map(any).collect()
    };
    if odds(random, 4) {
        let mut words = vec![frames.len() as u32];
        words.extend(frames.iter().map(|&frame| frame as u32));
        return Ask {
            op: OP_STUDLESS,
            clearance,
            tops,
            headings: [start.heading, 0],
            owners,
            words,
            floats: start.at.to_vec(),
        };
    }
    let mut stroke = vec![ldu(&start.at)];
    let mut end = start;
    for &frame in &frames {
        end = stepped(end, &pieces[frame]);
        let [x, z] = ldu(&end.at);
        let off = [(); 2].map(|()| within(random, 30));
        stroke.push([x + off[0], z + off[1]]);
    }
    let aims = odds(random, 2);
    let mut floats = start.at.to_vec();
    floats.extend(end.at.iter().zip(start.at).map(|(to, from)| to - from));
    floats.push(0.0);
    for _ in pieces {
        floats.extend([0.0; COEFFICIENTS]);
        floats.push(8.0);
    }
    let mut arc = 0.0;
    let mut last = stroke[0];
    for &[x, z] in &stroke {
        arc += planar_length(x - last[0], z - last[1]);
        last = [x, z];
        floats.extend([x, z, arc]);
    }
    if !aims {
        owners[1] = NONE;
    }
    let clears = !odds(random, 3);
    Ask {
        op: OP_FOLLOW,
        clearance,
        tops,
        headings: [start.heading, end.heading],
        owners,
        words: vec![
            if aims { FLAG_GOAL } else { 0 } | if clears { FLAG_CLEARS } else { 0 },
            pieces.len() as u32,
            stroke.len() as u32,
        ],
        floats,
    }
}

fn ramp_kit(pieces: &[Piece]) -> Ask {
    let mut words = vec![pieces.len() as u32, pieces.len() as u32];
    let mut floats = Vec::new();
    for (index, piece) in pieces.iter().enumerate() {
        words.extend([index as u32, u32::from(index != 2)]);
        floats.extend([0.0, 0.0, 0.0, 2.0, 4.0]);
        floats.extend([0.0; COEFFICIENTS]);
        floats.push(8.0);
        floats.extend(piece.step);
        floats.push(f64::from(piece.turn));
        let [near, far] = [0.5, STRAIGHT - 0.5].map(|along| along * 16.0 * STUD);
        let side = 1.5 * 16.0 * STUD;
        floats.extend([near, -side, near, side, far, -side, far, side]);
    }
    Ask {
        op: OP_RAMP_KIT,
        words,
        floats,
        ..Ask::default()
    }
}

fn any_band(random: &mut Random, scene: &Scene) -> Ask {
    let [clearance, tops] = scene.two_near_armed(random);
    let low = random.below(7) as u32;
    let mut words = vec![low, low + random.below(3) as u32];
    for handle in [clearance, tops] {
        let count = scene.standing(handle).len();
        words.push(count as u32);
        words.extend((0..count).map(|_| random.below(4) as u32));
    }
    words.push(0);
    Ask {
        op: OP_RAMP_BAND,
        clearance,
        tops,
        words,
        floats: vec![0.0],
        ..Ask::default()
    }
}

fn any_arming(random: &mut Random, scene: &Scene) -> Ask {
    let bands = scene.ramps.iter().filter(|(_, ask)| ask.op == OP_RAMP_BAND);
    let known: Vec<usize> = bands.map(|(_, ask)| ask.clearance).collect();
    let clearance = match known.len() {
        0 => scene.any_two(random)[0],
        count => known[random.below(count)],
    };
    let words = vec![
        u32::from(!odds(random, 5)),
        random.below(4) as u32,
        2 + random.below(6) as u32,
        1 + random.below(2) as u32,
    ];
    Ask {
        op: OP_RAMP_DRAG,
        clearance,
        tops: clearance,
        words,
        ..Ask::default()
    }
}

fn any_ramp_question(random: &mut Random, scene: &Scene) -> Ask {
    let pose = any_pose(random);
    let rests = odds(random, 2);
    let mut ask = any_arming(random, scene);
    ask.op = if rests { OP_RAMP_REST } else { OP_RAMP_END };
    ask.headings[0] = pose.heading;
    ask.owners[0] = random.below(6) as i32 - 1;
    ask.words = [3, if rests { 7 } else { 2 }, if rests { 4 } else { 8 }]
        .map(|limit| random.below(limit) as u32)
        .to_vec();
    ask.floats = pose.at.to_vec();
    ask
}

#[test]
fn a_track_drag_kept_open_among_others_edits_and_questions_answers_as_one_alone_would() {
    let pieces = [0, 1, -1].map(piece);
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in 0..WORLDS {
        let random = &mut Random(seed);
        let mut scene = Scene::default();
        let mut state = State::new(None);
        for _ in 0..2 {
            scene.kits = load_kit(&mut state, &pieces) + 1;
        }
        for _ in 0..4 {
            assert_eq!(state.clearance_new() as usize, scene.clearances.len());
            scene.clearances.push(Some(Vec::new()));
        }
        let mut open: Vec<Open> = Vec::new();
        for turn in 0..TURNS {
            let told = format!("world {seed}, turn {turn}");
            let mut note = |what: &'static str, met: bool| {
                *seen.entry(what).or_default() += usize::from(met);
            };
            let edits = odds(random, if turn < BUILDING { 2 } else { 12 });
            let choice = if edits {
                random.below(8)
            } else {
                8 + random.below(17)
            };
            if choice < 8 {
                note("an edit cuts in", open.iter().any(|run| run.told > 0));
                for run in open.drain(..) {
                    state.closure_drop(run.handle);
                }
            }
            let kit = random.below(2) as u32;
            match choice {
                0..=2 => {
                    let handle = scene.any_two(random)[0];
                    let count = 1 + random.below(4);
                    let more: Vec<Outline> =
                        (0..count).map(|_| any_outline(random, &pieces)).collect();
                    add(&mut state, handle, &more);
                    scene.clearances[handle].as_mut().unwrap().extend(more);
                }
                3 => {
                    let handle = scene.any_two(random)[0];
                    let outlines = scene.clearances[handle].as_mut().unwrap();
                    let count = random.below(outlines.len() + 1);
                    outlines.truncate(count);
                    let left = state.clearance_truncate(handle as u32, count);
                    assert_eq!(left as usize, count, "{told}");
                }
                4 => {
                    let handle = scene.any_two(random)[0];
                    let uses = |(_, ask): &(u32, Ask)| {
                        ask.op != OP_RAMP_KIT && (ask.clearance == handle || ask.tops == handle)
                    };
                    if !scene.ramps.iter().any(uses) {
                        state.clearance_drop(handle as u32);
                        scene.clearances[handle] = None;
                        if scene.open().len() < 3 || odds(random, 2) {
                            let free = scene.clearances.iter().position(Option::is_none);
                            assert_eq!(state.clearance_new() as usize, free.unwrap(), "{told}");
                            scene.clearances[free.unwrap()] = Some(Vec::new());
                        }
                    }
                }
                5..=7 => {
                    let (kit, ask) = match scene.ramps.first() {
                        Some(&(kit, _)) if random.below(7) > 0 => (
                            kit,
                            if odds(random, 3) {
                                any_arming(random, &scene)
                            } else {
                                any_band(random, &scene)
                            },
                        ),
                        _ => (kit, ramp_kit(&pieces)),
                    };
                    assert_eq!(asked(&mut state, kit, &ask), 0, "{told}");
                    scene.stage(kit, ask);
                }
                8..=11 => {
                    let ask = any_run(random, &scene, &pieces);
                    let near = scene.last_armed.1 == ask.clearance && !odds(random, 4);
                    let kit = if near { scene.last_armed.0 } else { kit };
                    let seed = random.below(1 << 30) as u64;
                    let wanted = alone(&scene, &pieces, kit, &ask, seed);
                    let handle = asked(&mut state, kit, &ask);
                    assert!(handle >= 0, "{told}");
                    let ramps = std::mem::take(&mut scene.ramps);
                    let level = alone(&scene, &pieces, kit, &ask, seed);
                    scene.ramps = ramps;
                    note("goes over what a ramp rests on", level != wanted);
                    note("asks what clears", wanted[0].0 == DRAG_NEEDS_CLEAR);
                    note("asks what holds", wanted[0].0 == DRAG_NEEDS_SUPPORT);
                    let end = &wanted[wanted.len() - 1].1;
                    let follows = ask.op == OP_FOLLOW;
                    note("lands on its goal", follows && end[3] == 1);
                    note("runs into something", follows && end[2] as i32 >= 0);
                    let crosses = follows && (end[2] as i32) < NONE;
                    note("runs into itself", crosses && wanted.len() > 1);
                    open.push(Open {
                        handle: handle as u32,
                        seed,
                        wanted,
                        told: 0,
                        owes: false,
                    });
                }
                12..=19 if !open.is_empty() => {
                    note("steps among others", open.len() > 1);
                    let at = random.below(open.len());
                    if open[at].step(&mut state) {
                        state.closure_drop(open.swap_remove(at).handle);
                    }
                }
                20 if !open.is_empty() => {
                    let at = random.below(open.len());
                    note("cancelled part way", open[at].told > 0);
                    state.closure_drop(open.swap_remove(at).handle);
                }
                21 | 22 => {
                    let ask = any_ramp_question(random, &scene);
                    let kit = scene.ramps.first().map_or(kit, |&(kit, _)| kit);
                    let wanted = asked(&mut scene.opened(&pieces, true), kit, &ask);
                    note("a ramp rests", wanted == 1);
                    assert_eq!(asked(&mut state, kit, &ask), wanted, "{told}, {ask:?}");
                }
                23 => {
                    let (ask, wanted) = any_covering(random, &scene);
                    if let Some(wanted) = wanted {
                        note("covers", !wanted.is_empty());
                        assert_eq!(asked(&mut state, kit, &ask), wanted.len() as i32, "{told}");
                        assert_eq!(state.out, wanted, "{told}");
                    }
                }
                _ => {
                    let (ask, wanted) = any_blocker(random, &scene, &pieces);
                    if let Some(wanted) = wanted {
                        note("clear", wanted == NONE);
                        note("blocked", wanted != NONE);
                        assert_eq!(asked(&mut state, kit, &ask), 0, "{told}");
                        assert_eq!(state.out[0] as i32, wanted, "{told}, {ask:?}");
                    }
                }
            }
            note("an answer is owed", open.iter().any(|run| run.owes));
            for handle in scene.open() {
                let count = state.clearance_count(handle as u32);
                assert_eq!(count as usize, scene.standing(handle).len(), "{told}");
            }
        }
    }
    assert!(seen.values().all(|&count| count > 100), "{seen:?}");
}
