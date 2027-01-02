mod random;
mod scene;

use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use brick_layout::check::{
    Blockers, CheckOp, CheckQuery, Checked, Checker, Footing, Support, NO_PLACEMENT,
};
use brick_layout::slanted::SlantedConnector;
use brick_layout::solver::Placed;
use brick_layout::units::{
    PLATE_LDU, PLATE_SIXTEENTHS as PLATE, SIXTEENTHS_PER_LDU, STUD_LDU, STUD_SIXTEENTHS as CELL,
};
use brick_layout::walk::{Aim, Budget, Chosen, Step, WalkWindow, Walker};
use brick_layout::{Axis, Gender, LatticePose, PartKey, QuarterTurn};
use random::Random;
use scene::{
    along_x, along_z, edges, extent, lifted, middle, Part, Scene, Solid, CROSS, CROSS_HOLE, HALF,
    HOLE, PEG, PIN, PIN_LENGTH, STUD, TABLE, TUBE,
};

const SCENES: u64 = 800;
const QUESTIONS: usize = 10;
const PARTS: usize = 6;
const LAID: i32 = 1 << 29;
const MOST_LAID: usize = 8;
const HALF_STUD: i32 = STUD_LDU / 2;

fn any_part(random: &mut Random) -> Part {
    let mut part = Part::default();
    add_piece(&mut part, random);
    if random.below(3) == 0 {
        let across = [-CELL, 0, 0, CELL];
        let up = random.among(&[-PLATE, 0, PLATE, 3 * PLATE]);
        part.from = [random.among(&across), up, random.among(&across)];
        part.instance = random.below(2) as i32;
        add_piece(&mut part, random);
    }
    part
}

fn add_piece(part: &mut Part, random: &mut Random) {
    match random.below(6) {
        0 => return part.peg(),
        1 | 2 => {
            let round = random.among(&[PEG, PEG, HALF]);
            let shape = random.among(&[PIN, PIN, CROSS]);
            return part.post(random.among(&[0, HALF]), round, shape);
        }
        _ => {}
    }
    let beam = random.below(2) == 0;
    let deep = if beam { 1 } else { random.among(&[1, 2, 2]) };
    let plates = if beam { 3 } else { random.among(&[1, 1, 3]) };
    let (x, z) = (random.among(&[-1, 0]), random.among(&[-1, 0]));
    let (x, z) = (x..x + random.among(&[1, 2, 2, 3]), z..z + deep);
    let studs = random.among(&[0, 0, 5, 5, 5, 6]);
    part.slab(x.clone(), z.clone(), plates);
    for (x, z) in x.clone().flat_map(|x| z.clone().map(move |z| (x, z))) {
        let [x, z] = [x, z].map(middle);
        if random.below(6) < studs {
            part.joint([x, plates * PLATE, z], Axis::PosY, STUD);
        }
        if studs != 6 {
            part.joint([x, 0, z], Axis::NegY, TUBE);
        }
        if beam {
            part.side_holes(x, z);
        }
    }
    if random.below(3) == 0 {
        let at = random.among(&[0, HALF, -HALF]);
        let bore = random.among(&[HOLE, HOLE, CROSS_HOLE]);
        part.joint([at, 0, at], Axis::NegY, bore);
        part.joint([at, plates * PLATE, at], Axis::PosY, bore);
    }
    if random.below(2) == 0 {
        part.track(x, middle(z.start));
    }
}

fn turned(turn: QuarterTurn, by: u8) -> QuarterTurn {
    (0..by).fold(turn, |turn, _| turn.then(QuarterTurn::R90))
}

fn any_pose(random: &mut Random) -> LatticePose {
    let along = [-40, -20, -20, 0, 0, 20, 20, 40, 10];
    let (x, z) = (random.among(&along), random.among(&along));
    let up = random.among(&[0, 0, 0, 1, 1, 2, 3, 3, 4, 6]);
    LatticePose::new(x, z, up, random.among(&QuarterTurn::ALL))
}

fn any_key(random: &mut Random) -> PartKey {
    PartKey(random.below(PARTS) as u64)
}

fn any_pieces(random: &mut Random, owner: i32, most: usize) -> Vec<Placed> {
    let pieces = (0..=random.below(most)).map(|_| {
        let (part, pose) = (any_key(random), any_pose(random));
        Placed { owner, part, pose }
    });
    pieces.collect()
}

fn any_scene(random: &mut Random) -> Scene {
    let mut scene = Scene::of(Rc::new((0..PARTS).map(|_| any_part(random)).collect()));
    let tidy = random.below(4) > 0;
    for _ in 0..2 + random.below(10) {
        let part = any_key(random);
        let poses: Vec<LatticePose> = (0..8).map(|_| any_pose(random)).collect();
        scene.held = part;
        let joins = |pose: &&LatticePose| {
            let checked = scene.checked(**pose);
            checked.accepted && checked.votes > 0
        };
        let joined = poses.iter().filter(|_| tidy).find(joins);
        scene.stand(part, *joined.unwrap_or(&poses[0]));
    }
    scene.held = any_key(random);
    scene
}

fn any_window(random: &mut Random) -> WalkWindow {
    let turns = random.among(&[1, 1, 2, 4, 4]);
    WalkWindow {
        pose: any_pose(random),
        cells: random.among(&[0, 1, 2, 2, 3]),
        plates: random.among(&[0, 1, 3, 5, 5]),
        turns,
        first_turn: random.among(&[0, 0, 0, 0, 1]).min(turns - 1),
        radius: random.among(&[0.0, 20.0, 45.0, 45.0, 60.0, 60.0]),
    }
}

fn hold(scene: &mut Scene, random: &mut Random, before: &[Placed]) {
    let mut group: Vec<Placed> = match random.below(12) {
        0 => {
            scene.held = any_key(random);
            return;
        }
        1 | 2 => {
            let from = random.below(scene.placed.len() + 1);
            let taken = scene.placed.iter().skip(from);
            taken.take(1 + random.below(3)).copied().collect()
        }
        3 => {
            let before = before.iter().filter(|placed| scene.placed.contains(placed));
            before.copied().collect()
        }
        4 | 5 => any_pieces(random, NO_PLACEMENT, 3),
        _ => return,
    };
    if group.is_empty() {
        return;
    }
    if group[0].owner != NO_PLACEMENT {
        scene.lift(group.clone());
    }
    let grabbed = random.below(group.len());
    group.swap(0, grabbed);
    scene.carry(group);
}

fn interrupt(scene: &mut Scene, random: &mut Random, checker: &mut Checker) {
    let (group, held) = (scene.carry(Vec::new()), scene.held);
    let others = scene.placed.iter().take(random.below(3)).copied().collect();
    let lifted = scene.lift(others);
    scene.held = any_key(random);
    scene.asked(checker, any_pose(random), CheckOp::Cursor { support: true });
    scene.lift(lifted);
    scene.held = held;
    scene.carry(group);
}

fn poses(window: &WalkWindow) -> impl Iterator<Item = ([i32; 4], LatticePose)> + '_ {
    let (at, reach) = (window.pose, window.cells);
    (window.first_turn..window.turns).flat_map(move |turns| {
        (-window.plates..=window.plates).flat_map(move |level| {
            (-reach..=reach).flat_map(move |i| {
                (-reach..=reach).map(move |j| {
                    let (x, z) = (at.x + i * STUD_LDU, at.z + j * STUD_LDU);
                    let turn = turned(at.turn, turns);
                    let pose = LatticePose::new(x, z, at.y_plates + level, turn);
                    ([i32::from(turns), level, i, j], pose)
                })
            })
        })
    })
}

fn aim(scene: &Scene, window: WalkWindow) -> Aim {
    Aim {
        solver: 0,
        solver_part: scene.held,
        body: scene.held.0,
        rest_part: scene.held,
        window,
        table_y_plates: TABLE,
        moving: None,
        revision: scene.revision,
        pins: scene.pins(),
    }
}

fn offer_track(scene: &Scene, walker: &mut Walker, window: &WalkWindow) -> bool {
    walker.plugin.clear();
    let joins = scene.joins(window.pose);
    walker.plugin.cursor(joins.len() as u32, joins);
    let mut offered = false;
    for ([turns, ..], pose) in poses(window) {
        let joins = scene.joins(pose);
        if !joins.is_empty() {
            walker.plugin.propose(turns > 0, pose);
            walker.plugin.at(pose, joins.len() as u32, joins);
            offered = true;
        }
    }
    offered
}

fn holds(scene: &mut Scene, checked: &Checked, pose: LatticePose) -> bool {
    match checked.support {
        Support::Rests | Support::RestsPressingUp => true,
        Support::Hangs => scene.stands_on(pose).is_some(),
    }
}

fn stud_top(scene: &Scene, pose: LatticePose) -> i32 {
    let held = scene.part(scene.held);
    let solids = held.solids(pose);
    let mut lifts = Vec::new();
    for placed in scene.standing() {
        let part = scene.part(placed.part);
        let theirs = part.solids(placed.pose);
        for instance in held.instances() {
            let mine = || solids.iter().filter(|solid| solid.instance == instance);
            if !mine().any(|a| theirs.iter().any(|b| a.meets(b))) {
                continue;
            }
            let [low, high] = extent(mine());
            for made in &part.connectors {
                let [x, y, z] = lifted(placed.pose, made.origin);
                let stud = made.axis == Axis::PosY.code() && made.gender == Gender::Male;
                let shared = theirs.iter().any(|solid| {
                    let shares = |own: &Solid| own.column == solid.column;
                    solid.instance == made.instance && mine().any(shares)
                });
                let inside = (low[0]..=high[0]).contains(&x) && (low[2]..=high[2]).contains(&z);
                if stud && shared && inside && y > low[1] {
                    lifts.push((y - low[1]).div_euclid(PLATE));
                }
            }
        }
    }
    pose.y_plates + lifts.into_iter().min().unwrap_or(0)
}

fn flush(scene: &mut Scene, window: &WalkWindow) -> Option<LatticePose> {
    let (at, reach) = (window.pose, window.cells);
    let mine = edges(scene.part(scene.held), at, NO_PLACEMENT, i32::MIN);
    let bottom = mine[0].height[0];
    let mut theirs: BTreeMap<(usize, i32, i32, i32), Vec<_>> = BTreeMap::new();
    for placed in scene.standing() {
        for edge in edges(scene.part(placed.part), placed.pose, placed.owner, bottom) {
            let side = (edge.faces, -edge.out, edge.plane, edge.at);
            theirs.entry(side).or_default().push(edge);
        }
    }
    let mut ranked = Vec::new();
    for (i, j) in (-reach..=reach).flat_map(|i| (-reach..=reach).map(move |j| (i, j))) {
        let far = (i * i + j * j) * STUD_LDU * STUD_LDU;
        if f64::from(far).sqrt() > window.radius {
            continue;
        }
        let moved = [i, 0, j].map(|cells| cells * CELL);
        let (mut contact, mut corners, mut corner_to_corner) = (0, BTreeSet::new(), false);
        for own in &mine {
            let (across, along) = (moved[own.faces], moved[2 - own.faces]);
            let side = (own.faces, own.out, own.plane + across, own.at + along);
            for (end, step) in [(0, -SIXTEENTHS_PER_LDU), (1, SIXTEENTHS_PER_LDU)] {
                if !own.corner[end] {
                    continue;
                }
                let beyond = (side.0, side.1, side.2, side.3 + step);
                corner_to_corner |= theirs.get(&beyond).into_iter().flatten().any(|other| {
                    other.corner[1 - end]
                        && own.height[0].max(other.height[0]) < own.height[1].min(other.height[1])
                });
            }
            for other in theirs.get(&side).into_iter().flatten() {
                let [low, high] = own.height;
                if low.max(other.height[0]) >= high.min(other.height[1]) {
                    continue;
                }
                contact += 1;
                let run = own.run.map(|end| end + along);
                if run[0] == other.run[0] || run[1] == other.run[1] {
                    corners.insert((own.faces, own.out, side.2, run, other.owner, other.run));
                }
            }
        }
        if contact > 0 || corner_to_corner {
            let corners = corners.len();
            let order = (
                corners == 0 && !corner_to_corner,
                far,
                Reverse(corners),
                Reverse(contact),
                i,
                j,
            );
            ranked.push((order, (i * STUD_LDU, j * STUD_LDU)));
        }
    }
    ranked.sort_unstable();
    ranked.into_iter().find_map(|(_, (dx, dz))| {
        let pose = LatticePose::new(at.x + dx, at.z + dz, at.y_plates, at.turn);
        let checked = scene.asked(&mut Checker::default(), pose, CheckOp::Verdict);
        (checked.accepted && checked.footing == Footing::Table).then_some(pose)
    })
}

#[derive(Default)]
struct Tally(BTreeMap<&'static str, usize>);

impl Tally {
    fn count(&mut self, what: &'static str, happened: bool) {
        *self.0.entry(what).or_default() += usize::from(happened);
    }
}

fn best(
    scene: &mut Scene,
    window: &WalkWindow,
    cursor: &Checked,
    tally: &mut Tally,
) -> Option<Chosen> {
    let at = window.pose;
    let sunk = cursor.blocked && at.y_plates >= TABLE;
    let on_stud = at
        .y_plates
        .max(if sunk { stud_top(scene, at) } else { TABLE });
    tally.count("lifted over a stud", on_stud != at.y_plates);
    let mut near = Vec::new();
    for ([turns, level, i, j], pose) in poses(window) {
        let away = [i * STUD_LDU, j * STUD_LDU, level * PLATE_LDU];
        let far: i32 = away.iter().map(|along| along * along).sum();
        if pose != at && pose.y_plates >= TABLE && f64::from(far).sqrt() <= window.radius {
            let rise = level.abs().min((pose.y_plates - on_stud).abs());
            let nearest = (far, turns.min(4 - turns), turns, level, i, j);
            near.push(((rise, far), nearest, pose));
        }
    }
    near.sort_unstable_by_key(|&(first, ..)| first);
    let mut loose = Vec::new();
    for ring in near.chunk_by(|a, b| a.0 == b.0) {
        let mut joined = Vec::new();
        for &(_, nearest, pose) in ring {
            let checked = scene.checked(pose);
            if checked.blocked {
                continue;
            }
            if checked.votes == 0 {
                loose.extend(scene.stands_on(pose).map(|owner| (nearest, pose, owner)));
                continue;
            }
            let order = (Reverse(checked.joints), Reverse(checked.votes), nearest);
            if checked.support != Support::RestsPressingUp && holds(scene, &checked, pose) {
                joined.push((order, pose, checked.votes));
            }
        }
        joined.sort_unstable_by_key(|&(order, ..)| order);
        let Some(&(first, pose, votes)) = joined.first() else {
            continue;
        };
        let tied = joined
            .get(1)
            .map(|&(next, ..)| (first.0 == next.0, first.1 == next.1));
        tally.count("joined", true);
        tally.count("joined by most joints", matches!(tied, Some((false, _))));
        tally.count("joined by most votes", tied == Some((true, false)));
        tally.count("joined by nearest", tied == Some((true, true)));
        return Some(Chosen {
            pose,
            votes,
            footing: Footing::Mated,
            footed_by: NO_PLACEMENT,
        });
    }
    let (pose, footing, footed_by) = if cursor.accepted {
        let unjoined = at.y_plates == TABLE && cursor.footing == Footing::Table;
        let slides = unjoined && window.radius > 0.0 && window.first_turn == 0;
        let pose = flush(scene, window).filter(|&pose| slides && pose != at)?;
        (pose, Footing::Table, NO_PLACEMENT)
    } else {
        let (_, pose, owner) = loose.into_iter().min_by_key(|&(nearest, ..)| nearest)?;
        (pose, Footing::Loose, owner)
    };
    tally.count("flush", cursor.accepted);
    tally.count("loose", !cursor.accepted);
    Some(Chosen {
        pose,
        votes: 0,
        footing,
        footed_by,
    })
}

fn search(
    scene: &mut Scene,
    (walker, checker): (&mut Walker, &mut Checker),
    window: WalkWindow,
    random: &mut Random,
    tally: &mut Tally,
) -> Option<LatticePose> {
    let cursor = window.pose;
    let mut fresh = scene.afresh();
    let at_cursor = fresh.checked(cursor);
    let mated = at_cursor.accepted && at_cursor.votes > 0;
    let stays = mated && holds(&mut fresh, &at_cursor, cursor);
    let open = Some(()).filter(|()| !stays);
    let expected = open.and_then(|()| best(&mut fresh, &window, &at_cursor, tally));
    tally.count("offered track", offer_track(scene, walker, &window));
    let aim = aim(scene, window);
    let aimed = walker.aim(&mut scene.worlds(), checker, aim).unwrap();
    let seen = |at: Checked| (at.votes, at.accepted, at.blocked, at.footing);
    assert_eq!(seen(aimed.checked), seen(at_cursor), "{window:?}");
    assert!(!stays || aimed.step == Step::Settled, "{window:?}");
    let patience = random.among(&[1, 1, 4, 400]);
    let (mut step, mut found, mut steps) = (aimed.step, None, 0);
    while step == Step::Running {
        let budget = random.among(&[Some(0), Some(0), Some(1), Some(5), None]);
        let mut budget = Budget(budget.filter(|_| steps < patience));
        let advanced = walker.advance(&mut scene.worlds(), checker, &mut budget);
        let advanced = advanced.unwrap();
        (step, found, steps) = (advanced.step, advanced.chosen, steps + 1);
        if step == Step::Running && random.below(16) == 0 {
            interrupt(scene, random, checker);
        }
    }
    let there = |chosen: Option<Chosen>| chosen.map(|chosen| chosen.pose);
    let checks = [there(found), there(expected)].map(|pose| pose.map(|pose| fresh.checked(pose)));
    assert_eq!(found, expected, "{window:?} {at_cursor:?} {checks:?}");
    tally.count("stayed", stays);
    tally.count("in steps", steps > 1);
    tally.count("moved", !scene.lifted.is_empty());
    tally.count("carried in a group", scene.group.len() > 1);
    let turned = there(found).is_some_and(|pose| pose.turn != cursor.turn);
    tally.count("turned", turned);
    there(found)
}

#[test]
fn the_search_picks_the_best_pose_that_asking_about_each_in_the_window_finds() {
    let mut tally = Tally::default();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = any_scene(&mut random);
        let laid = any_pieces(&mut random, LAID, MOST_LAID);
        let (mut walker, mut checker) = (Walker::default(), Checker::default());
        let mut window = any_window(&mut random);
        let (mut moved, mut snapped) = (Vec::new(), window.pose);
        for _ in 0..QUESTIONS {
            scene.carry(Vec::new());
            let before = scene.lift(Vec::new());
            if !before.is_empty() {
                moved = before;
            }
            let step = random.among(&[-STUD_LDU, -HALF_STUD, HALF_STUD, STUD_LDU]);
            match random.below(16) {
                0 if !scene.placed.is_empty() => {
                    scene.take_away(random.below(scene.placed.len()));
                }
                1 => scene.stand(any_key(&mut random), any_pose(&mut random)),
                2..=4 => window.pose = any_pose(&mut random),
                5 | 6 => window.pose = snapped,
                7..=9 => window.pose.x += step,
                10 | 11 => window.pose.z += step,
                12 | 13 => window.pose.turn = turned(window.pose.turn, 1),
                _ => {}
            }
            hold(&mut scene, &mut random, &moved);
            let shown = random.below(2) == 0;
            let next = any_window(&mut random);
            match random.below(6) {
                0 => {
                    (window.cells, window.plates, window.radius) =
                        (next.cells, next.plates, next.radius)
                }
                1 | 2 => (window.turns, window.first_turn) = (next.turns, next.first_turn),
                _ => {}
            }
            let around = WalkWindow {
                turns: 4,
                first_turn: 1,
                ..window
            };
            let around = (window.turns == 1).then_some((around, shown));
            let again = (random.below(3) == 0).then_some((window, !shown));
            let asks = [Some((window, shown)), around, again];
            for (window, shown) in asks.into_iter().flatten() {
                scene.laid = Vec::new();
                if shown {
                    scene.laid.clone_from(&laid);
                }
                let hands = (&mut walker, &mut checker);
                let found = search(&mut scene, hands, window, &mut random, &mut tally);
                snapped = found.unwrap_or(snapped);
            }
        }
    }
    assert!(tally.0.values().all(|&count| count > 0), "{:?}", tally.0);
}

fn brick(studs: i32) -> Part {
    let mut part = Part::default();
    part.slab(0..studs, 0..1, 3);
    for x in (0..studs).map(middle) {
        part.joint([x, 3 * PLATE, HALF], Axis::PosY, STUD);
        part.joint([x, 0, HALF], Axis::NegY, TUBE);
    }
    part
}

fn standing(held: Part, parts: &[(Part, LatticePose)]) -> Scene {
    let all = std::iter::once(held).chain(parts.iter().map(|(part, _)| part.clone()));
    let mut scene = Scene::of(Rc::new(all.collect()));
    for (key, (_, pose)) in (1..).zip(parts) {
        scene.stand(PartKey(key), *pose);
    }
    scene
}

fn joint_near(
    scene: &mut Scene,
    walker: &mut Walker,
    pose: LatticePose,
    cells: i32,
) -> Option<LatticePose> {
    let window = WalkWindow {
        pose,
        cells,
        plates: 0,
        turns: 1,
        first_turn: 0,
        radius: f64::from(cells * STUD_LDU),
    };
    let (mut checker, aim) = (Checker::default(), aim(scene, window));
    let aimed = walker.aim(&mut scene.worlds(), &mut checker, aim).unwrap();
    if aimed.step == Step::Settled {
        return Some(pose);
    }
    let mut budget = Budget(None);
    let advanced = walker.advance(&mut scene.worlds(), &mut checker, &mut budget);
    let chosen = advanced.unwrap().chosen.filter(|chosen| chosen.votes > 0);
    chosen.map(|chosen| chosen.pose)
}

#[test]
fn a_smaller_search_half_a_stud_along_finds_the_joints_the_last_one_left_out() {
    let mut scene = standing(brick(1), &[(brick(1), along_x(HALF_STUD, 0))]);
    let mut walker = Walker::default();
    let mut near = |x, cells| joint_near(&mut scene, &mut walker, along_x(x, 3), cells);
    assert_eq!(near(0, 3), None);
    assert_eq!(near(-HALF_STUD, 1), Some(along_x(HALF_STUD, 3)));
}

#[test]
fn a_lifted_brick_snaps_back_to_where_a_search_saw_it_standing() {
    let mut scene = standing(
        brick(1),
        &[(brick(1), along_x(0, 0)), (brick(1), along_x(0, 3))],
    );
    let mut walker = Walker::default();
    let beside = along_x(-STUD_LDU, 3);
    assert_eq!(joint_near(&mut scene, &mut walker, beside, 1), None);
    scene.lift(vec![scene.placed[1]]);
    let back = joint_near(&mut scene, &mut walker, beside, 1);
    assert_eq!(back, Some(along_x(0, 3)));
    scene.lift(Vec::new());
    assert_eq!(joint_near(&mut scene, &mut walker, beside, 1), None);
}

#[test]
fn a_search_follows_track_joints_that_come_and_go() {
    let mut scene = standing(brick(1), &[]);
    let mut walker = Walker::default();
    for joint in [None, Some(along_x(STUD_LDU, 0)), None] {
        walker.plugin.clear();
        if let Some(pose) = joint {
            walker.plugin.propose(false, pose);
            walker.plugin.at(pose, 1, []);
        }
        let near = joint_near(&mut scene, &mut walker, along_x(0, 0), 1);
        assert_eq!(near, joint);
    }
}

#[test]
fn a_part_overlapping_the_track_it_joins_fits_there_only_while_they_join() {
    let seat = along_x(STUD_LDU, 3);
    let mut tied = brick(1);
    tied.track(0..1, HALF);
    let mut scene = standing(
        tied.clone(),
        &[(tied, along_x(0, 3)), (brick(1), along_x(STUD_LDU, 0))],
    );
    let joint = scene.joins(seat);
    let mut walker = Walker::default();
    for joins in [false, true, false] {
        walker.plugin.clear();
        if joins {
            walker.plugin.at(seat, 1, joint.clone());
        }
        let near = joint_near(&mut scene, &mut walker, along_x(2 * STUD_LDU, 3), 1);
        assert_eq!(near, joins.then_some(seat));
    }
}

fn beam() -> Part {
    let mut part = brick(1);
    part.side_holes(HALF, HALF);
    part
}

#[test]
fn a_part_searched_alone_still_finds_the_joints_of_the_group_it_is_carried_with() {
    let mut scene = standing(brick(1), &[(beam(), along_x(0, 0))]);
    let mut walker = Walker::default();
    let seat = along_z(2 * STUD_LDU, 0);
    let beside = LatticePose::new(STUD_LDU, seat.z, 0, seat.turn);
    assert_eq!(joint_near(&mut scene, &mut walker, beside, 1), None);
    let carried = |part, pose| Placed {
        owner: NO_PLACEMENT,
        part: PartKey(part),
        pose,
    };
    scene.carry(vec![carried(0, seat), carried(1, along_x(STUD_LDU, 0))]);
    assert_eq!(joint_near(&mut scene, &mut walker, beside, 1), Some(seat));
}

#[test]
fn a_brick_standing_on_a_smooth_one_is_joined_there_by_the_pins_it_brings() {
    let mut smooth = Part::default();
    smooth.slab(0..1, 0..1, 3);
    let mut scene = standing(
        beam(),
        &[
            (smooth, along_x(0, 0)),
            (brick(1), along_x(STUD_LDU, 0)),
            (beam(), along_x(-STUD_LDU, 3)),
        ],
    );
    for from in [0, STUD_LDU] {
        let near = joint_near(&mut scene, &mut Walker::default(), along_z(from, 3), 2);
        assert_eq!(near, Some(along_x(0, 3)));
    }
}

#[test]
fn an_upright_bar_a_stud_away_goes_into_the_hole_on_top_of_a_cone() {
    let opening = [HALF, 3 * PLATE, HALF];
    let (mut cone, mut bar) = (Part::default(), Part::default());
    cone.slab(0..1, 0..1, 3);
    cone.joint(opening, Axis::PosY, HOLE);
    let (low, high) = (HALF - PEG, HALF + PEG);
    bar.fill(
        [low, 3 * PLATE - PIN_LENGTH, low],
        [high, 3 * PLATE, high],
        false,
    );
    bar.joint(opening, Axis::NegY, PIN);
    let mut bar_over_a_tube = bar.clone();
    bar_over_a_tube.joint([-HALF, 0, HALF], Axis::NegY, TUBE);
    for held in [bar, bar_over_a_tube] {
        let mut scene = standing(held, &[(cone.clone(), along_x(0, 0))]);
        for from in [0, STUD_LDU] {
            let near = joint_near(&mut scene, &mut Walker::default(), along_x(from, 0), 1);
            assert_eq!(near, Some(along_x(0, 0)));
        }
    }
}

#[test]
fn a_part_beside_an_upright_peg_settles_there_on_or_off_the_stud_grid() {
    for x in [HALF, CELL] {
        let opening = [x, 0, HALF];
        let (mut block, mut held) = (Part::default(), Part::default());
        block.slab(0..2, 0..1, 3);
        block.joint(opening, Axis::PosY, PIN);
        held.fill([x - PEG, 0, 0], [x + PEG, PIN_LENGTH, HALF - PEG], false);
        held.instance = 1;
        held.fill(
            [x - PEG, 0, HALF - PEG],
            [x + PEG, PIN_LENGTH, HALF + PEG],
            false,
        );
        held.joint(opening, Axis::NegY, HOLE);
        let mut scene = standing(held, &[(block, along_x(0, 0))]);
        assert!(!scene.checked(along_x(0, 0)).blocked, "peg at {x}");
        let near = joint_near(&mut scene, &mut Walker::default(), along_x(STUD_LDU, 0), 1);
        assert_eq!(near, Some(along_x(0, 0)), "peg at {x}");
    }
}

#[test]
fn more_joints_win_and_among_as_many_those_made_by_more_of_the_part() {
    for (stacked, chosen) in [(2, STUD_LDU), (3, -STUD_LDU)] {
        let single = (brick(1), along_z(-STUD_LDU, 0));
        let mut parts = vec![single; stacked as usize];
        parts.push((brick(2), along_z(STUD_LDU, 0)));
        let mut scene = standing(brick(2), &parts);
        let mut at = |z| {
            let checked = scene.checked(along_z(z, 3));
            (checked.joints, checked.votes)
        };
        assert_eq!([at(-STUD_LDU), at(STUD_LDU)], [(stacked, 1), (2, 2)]);
        let near = joint_near(&mut scene, &mut Walker::default(), along_z(0, 3), 1);
        assert_eq!(near, Some(along_z(chosen, 3)));
    }
}

#[test]
fn the_blockers_found_at_once_are_the_ones_found_by_lifting_each_in_turn() {
    let mut checker = Checker::default();
    let mut found = [0; 3];
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = any_scene(&mut random);
        for _ in 0..QUESTIONS {
            scene.held = any_key(&mut random);
            let pose = any_pose(&mut random);
            let mut in_turn = Vec::new();
            loop {
                let checked = scene.asked(&mut checker, pose, CheckOp::Overlap);
                scene.lift(Vec::new());
                if !checked.blocked {
                    break;
                }
                in_turn.push(checked.hit);
                let lifted = |placed: &&Placed| in_turn.iter().any(|hit| hit.owner == placed.owner);
                scene.lift(scene.placed.iter().filter(lifted).copied().collect());
            }
            let joins = scene.joins(pose);
            let query = CheckQuery {
                solver_part: scene.held,
                body: scene.held.0,
                rest_part: scene.held,
                pose,
                table_y_plates: TABLE,
                moving: None,
                plugin_votes: joins.len() as u32,
                plugin_mates: &joins,
                pins: scene.pins(),
            };
            let at_once = checker.blockers(&mut scene.worlds(), &query).unwrap();
            let expected = Blockers {
                found: &in_turn,
                stands_without: pose.y_plates == TABLE,
            };
            if at_once == Blockers::default() && !in_turn.is_empty() {
                assert!(
                    scene.worlds().bodies.zones_hang_on_order(),
                    "seed {seed}: {pose:?}"
                );
                continue;
            }
            assert_eq!(at_once, expected, "seed {seed}: {pose:?}");
            found[in_turn.len().min(2)] += 1;
        }
    }
    assert!(found.iter().all(|&times| times > 1_000), "{found:?}");
}

const LEANING: [[f64; 3]; 3] = [[0.6, 0.8, 0.0], [-0.6, 0.8, 0.0], [0.0, 0.8, 0.6]];

fn leaning(origin: [i32; 3], axis: [f64; 3], shape: u16) -> SlantedConnector {
    let facing = if shape == PIN { 1.0 } else { -1.0 };
    SlantedConnector {
        origin: origin.map(f64::from),
        axis: axis.map(|along| along * facing),
        shape: u32::from(shape),
        gender: (shape % 2) as u8,
        instance: 0,
        owner: NO_PLACEMENT,
        slanted: true,
    }
}

fn pin_and_hole_apart(axis: [f64; 3], studs: i32, plates: i32) -> Vec<SlantedConnector> {
    let pin = [STUD_LDU / 2, 12, STUD_LDU / 2];
    let hole = [
        pin[0] - studs * STUD_LDU,
        pin[1] - plates * PLATE_LDU,
        pin[2],
    ];
    vec![leaning(pin, axis, PIN), leaning(hole, axis, HOLE)]
}

#[test]
fn a_dragged_model_is_judged_as_if_it_had_been_taken_out_of_the_world() {
    let (mut dragged, mut joined, mut alone) = (0, 0, 0);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = any_scene(&mut random);
        for key in 0..PARTS {
            let axis = random.among(&LEANING);
            let studs = random.among(&[-2, -1, 0, 1, 2]);
            let connectors = pin_and_hole_apart(axis, studs, random.among(&[0, 1, 2, 3]));
            let worlds = scene.worlds();
            worlds
                .bodies
                .load_slanted(key as u64, connectors, worlds.shapes)
                .unwrap();
        }
        if scene.placed.is_empty() {
            continue;
        }
        let from = random.below(scene.placed.len());
        let to = (from + 1 + random.below(2)).min(scene.placed.len());
        scene.held = scene.placed[from].part;
        let poses: Vec<LatticePose> = (0..QUESTIONS)
            .map(|_| LatticePose {
                turn: scene.placed[from].pose.turn,
                ..any_pose(&mut random)
            })
            .collect();
        let answers = |scene: &mut Scene| -> Vec<[Checked; 3]> {
            poses
                .iter()
                .map(|&pose| {
                    [
                        CheckOp::Cursor { support: true },
                        CheckOp::Verdict,
                        CheckOp::Overlap,
                    ]
                    .map(|op| scene.asked(&mut Checker::default(), pose, op))
                })
                .collect()
        };
        let among_all = answers(&mut scene);
        scene.lift(scene.placed[from..to].to_vec());
        let lifted = answers(&mut scene);
        scene.lift(Vec::new());
        for at in (from..to).rev() {
            scene.take_away(at);
        }
        let without = answers(&mut scene);
        for (pose, answers) in poses.iter().zip(lifted.iter().zip(&without)) {
            assert_eq!(answers.0, answers.1, "seed {seed}, {pose:?}");
        }
        dragged += poses.len();
        let mated = |answers: &[[Checked; 3]]| answers.iter().filter(|a| a[0].votes > 0).count();
        joined += mated(&without);
        alone += mated(&among_all) - mated(&without);
    }
    assert!(joined > 300 && alone > 150, "{dragged} {joined} {alone}");
}
