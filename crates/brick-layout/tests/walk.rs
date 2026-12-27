mod random;

use std::cmp::Reverse;
use std::rc::Rc;

use brick_connect::{FaceSection, SnapShape, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::check::{
    CheckOp, CheckQuery, CheckWorlds, Checked, Checker, Footing, HeldPins, PluginMate, Support,
    NO_PLACEMENT,
};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::stud_clearance::StudSolids;
use brick_layout::technic_fit::{TechnicSet, NO_TECHNIC_ITEM};
use brick_layout::units::{
    PLATE_LDU, PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_LDU, STUD_SIXTEENTHS,
};
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::walk::{Aim, Budget, Chosen, Step, WalkWindow, Walker};
use brick_layout::{
    group_member, Block, Bridge, FlatTop, Gender, LatticePose, LayoutPlugin, LayoutPlugins,
    PartKey, PlacementId, PluginRefusal, Probes, Proposals, QuarterTurn, RecordFace, Region, Rest,
    RestFaces, World, WorldView, GROUP_FRAME, GROUP_HELD,
};
use brick_plugin::{Described, Descriptor, PluginId, Registry};
use random::Random;

const SCENES: u64 = 6_000;
const QUESTIONS: usize = 10;
const PARTS: u64 = 6;
const TABLE: i32 = 0;
const HALF_STUD: i32 = STUD_LDU / 2;
const ITEM: u32 = 0;
const POS_X: u8 = 0;
const NEG_X: u8 = 1;
const POS_Y: u8 = 2;
const NEG_Y: u8 = 3;
const STUD: u16 = 0;
const TUBE: u16 = 1;
const PIN: u16 = 2;
const HOLE: u16 = 3;
const PEG_RADIUS: i32 = 6 * SIXTEENTHS_PER_LDU;
const HOLE_HEIGHT: i32 = 12 * SIXTEENTHS_PER_LDU;

struct Part {
    cells: Vec<[i32; 2]>,
    across: [i32; 4],
    bottom: i32,
    top: i32,
    flat: bool,
    connectors: Vec<SolverConnector>,
}

fn shapes() -> [SnapShape; 4] {
    let shape = |caps, slide, length| {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    [
        shape(CAP_ROOT, false, 4.0),
        shape(CAP_FAR, false, 4.0),
        shape(0, true, 20.0),
        shape(0, true, 20.0),
    ]
}

fn middle(cell: i32) -> i32 {
    cell * STUD_SIXTEENTHS + STUD_SIXTEENTHS / 2
}

fn connector(origin: [i32; 3], axis: u8, shape: u16) -> SolverConnector {
    SolverConnector {
        origin,
        axis,
        gender: [Gender::Male, Gender::Female][usize::from(shape % 2)],
        source: 1,
        status: 0,
        instance: 0,
        shape,
    }
}

fn any_part(random: &mut Random) -> Part {
    if random.below(2) == 0 {
        return peg();
    }
    let (from_x, from_z) = (random.among(&[-1, 0]), random.among(&[-1, 0]));
    let (wide, deep) = (random.among(&[1, 2, 2, 3]), random.among(&[1, 2, 2]));
    let beam = random.below(2) == 0;
    let plates = if beam { 3 } else { random.among(&[1, 1, 3]) };
    let deep = if beam { 1 } else { deep };
    let top = plates * PLATE_SIXTEENTHS;
    let cells: Vec<[i32; 2]> = (from_x..from_x + wide)
        .flat_map(|x| (from_z..from_z + deep).map(move |z| [x, z]))
        .collect();
    let (studded, hollow) = (random.below(5) > 0, random.below(6) > 0);
    let mut connectors = Vec::new();
    for &[x, z] in &cells {
        let (x, z) = (middle(x), middle(z));
        if studded && random.below(6) > 0 {
            connectors.push(connector([x, top, z], POS_Y, STUD));
        }
        if hollow {
            connectors.push(connector([x, 0, z], NEG_Y, TUBE));
        }
        if beam {
            let half = STUD_SIXTEENTHS / 2;
            connectors.push(connector([x - half, HOLE_HEIGHT, z], NEG_X, HOLE));
            connectors.push(connector([x + half, HOLE_HEIGHT, z], POS_X, HOLE));
        }
    }
    Part {
        cells,
        across: [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS],
        bottom: 0,
        top,
        flat: true,
        connectors,
    }
}

fn peg() -> Part {
    let half = STUD_SIXTEENTHS / 2;
    let collar = [STUD_SIXTEENTHS, HOLE_HEIGHT, half];
    Part {
        cells: vec![[0, 0], [1, 0]],
        across: [0, half - PEG_RADIUS, STUD_SIXTEENTHS, half + PEG_RADIUS],
        bottom: HOLE_HEIGHT - PEG_RADIUS,
        top: HOLE_HEIGHT + PEG_RADIUS,
        flat: false,
        connectors: vec![connector(collar, POS_X, PIN), connector(collar, NEG_X, PIN)],
    }
}

fn any_pose(random: &mut Random) -> LatticePose {
    let along = [-40, -20, -20, 0, 0, 20, 20, 40, 10];
    LatticePose::new(
        random.among(&along),
        random.among(&along),
        random.among(&[0, 0, 0, 1, 1, 2, 3, 3, 4, 6]),
        random.among(&QuarterTurn::ALL),
    )
}

fn nudge(random: &mut Random, cursor: &mut LatticePose) {
    let step = random.among(&[-STUD_LDU, -HALF_STUD, 0, HALF_STUD, STUD_LDU]);
    match random.below(5) {
        0 | 1 => cursor.x += step,
        2 | 3 => cursor.z += step,
        _ => cursor.turn = cursor.turn.then(QuarterTurn::R90),
    }
}

fn any_key(random: &mut Random) -> PartKey {
    PartKey(random.below(PARTS as usize) as u64)
}

fn volume_pose(pose: LatticePose) -> VolumePose {
    VolumePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    world: World,
    plugins: LayoutPlugins,
    proposals: Proposals,
    probes: Probes,
    shapes: [SnapShape; 4],
    parts: Vec<Part>,
    placed: Vec<Placed>,
    held: PartKey,
    dragged: Vec<Placed>,
    next_owner: i32,
    revision: u32,
    pins: Option<HeldPins>,
}

impl Scene {
    fn empty() -> Self {
        let mut scene = Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies: BodyWorld::default(),
            rests: RestFaces::default(),
            world: World::default(),
            plugins: LayoutPlugins::new(Registry::default().seal().unwrap()),
            proposals: Proposals::default(),
            probes: Probes::default(),
            shapes: shapes(),
            parts: Vec::new(),
            placed: Vec::new(),
            held: PartKey(0),
            dragged: Vec::new(),
            next_owner: 0,
            revision: 0,
            pins: None,
        };
        scene.bodies.name_item(ITEM, &[]);
        scene
    }

    fn any(random: &mut Random) -> Self {
        let mut scene = Self::empty();
        for key in 0..PARTS {
            let part = any_part(random);
            scene.load(key, &part);
            scene.parts.push(part);
        }
        scene.held = any_key(random);
        for _ in 0..random.below(12) {
            scene.place(random);
        }
        scene
    }

    fn load(&mut self, key: u64, part: &Part) {
        let count = part.cells.len();
        let cells = CellParts {
            start: (0..=count as u32).collect(),
            instance: vec![0; count],
            cell_box: vec![part.across; count],
            height_box: vec![[part.bottom, part.top]; count],
            ..CellParts::default()
        };
        let volumes = LocalVolumes {
            cell_x: part.cells.iter().map(|cell| cell[0]).collect(),
            cell_z: part.cells.iter().map(|cell| cell[1]).collect(),
            bottom_ldu: vec![part.bottom / SIXTEENTHS_PER_LDU; count],
            top_ldu: vec![part.top / SIXTEENTHS_PER_LDU; count],
            parts_at: (0..count as i32).collect(),
            parts: Rc::new(cells),
            turn: 0,
            sixteenths_up: 0,
        };
        self.bodies.load_volumes(key, volumes).unwrap();
        let [x0, z0, x1, z1] = extent(part, along_x(0, 0));
        let body = Body {
            volumes: key,
            boxes: vec![[x0, part.bottom, z0, x1, part.top, z1]],
            technic: TechnicSet {
                item_of_instance: vec![NO_TECHNIC_ITEM],
                feature_start: vec![0],
                ..TechnicSet::default()
            },
            studs: StudSolids {
                line_start: vec![0],
                ..StudSolids::default()
            },
            ..Body::default()
        };
        self.bodies.load_body(key, body).unwrap();
        let tops: Vec<FlatTop> = part
            .cells
            .iter()
            .filter(|_| part.flat)
            .map(|&[cell_x, cell_z]| FlatTop {
                cell_x,
                cell_z,
                top: part.top,
            })
            .collect();
        let blocks: Vec<Block> = part
            .cells
            .iter()
            .map(|&[cell_x, cell_z]| Block {
                cell_x,
                cell_z,
                across: part.across,
                bottom: part.bottom,
                top: part.top,
            })
            .collect();
        self.rests.load(PartKey(key), &tops, &blocks).unwrap();
        let instances = [0, part.connectors.len() as u32];
        self.solver
            .load(
                PartKey(key),
                &part.connectors,
                &instances,
                false,
                &self.shapes,
            )
            .unwrap();
    }

    fn place(&mut self, random: &mut Random) {
        let part = any_key(random);
        self.stand(part, any_pose(random));
    }

    fn stand(&mut self, part: PartKey, pose: LatticePose) {
        let placed = Placed {
            owner: self.next_owner,
            part,
            pose,
        };
        self.next_owner += 1;
        self.revision += 1;
        self.solver.insert(placed).unwrap();
        self.bodies
            .add(placed.owner, part.0, volume_pose(pose), ITEM)
            .unwrap();
        self.rests
            .insert(PlacementId(placed.owner as u32), part, pose)
            .unwrap();
        self.placed.push(placed);
    }

    fn aim(&self, window: WalkWindow) -> Aim {
        Aim {
            solver: 0,
            solver_part: self.held,
            body: self.held.0,
            rest_part: self.held,
            window,
            table_y_plates: TABLE,
            moving: None,
            revision: self.revision,
            pins: self.pins,
        }
    }

    fn edit(&mut self, random: &mut Random) {
        if self.placed.is_empty() || random.below(2) == 0 {
            self.place(random);
            return;
        }
        let gone = self.placed.swap_remove(random.below(self.placed.len()));
        self.revision += 1;
        self.solver.remove(gone).unwrap();
        self.bodies.remove(gone.owner).unwrap();
        self.rests.remove(PlacementId(gone.owner as u32)).unwrap();
    }

    fn drag(&mut self, random: &mut Random) {
        if random.below(3) == 0 {
            let from = random.below(self.placed.len() + 1);
            let to = (from + 1 + random.below(2)).min(self.placed.len());
            self.lift(self.placed[from..to].to_vec());
        }
    }

    fn lift(&mut self, dragged: Vec<Placed>) {
        self.solver.withdraw(&dragged).unwrap();
        self.bodies
            .withhold(dragged.iter().map(|placed| placed.owner));
        for placed in &dragged {
            self.rests.remove(PlacementId(placed.owner as u32)).unwrap();
        }
        self.dragged = dragged;
    }

    fn put_back(&mut self) {
        self.solver.withdrawn_until_next_edit();
        self.bodies.withhold([]);
        for placed in std::mem::take(&mut self.dragged) {
            self.rests
                .insert(PlacementId(placed.owner as u32), placed.part, placed.pose)
                .unwrap();
        }
    }

    fn worlds(&mut self) -> CheckWorlds<'_> {
        CheckWorlds {
            solver: &mut self.solver,
            bodies: &mut self.bodies,
            rests: &mut self.rests,
            world: &self.world,
            plugins: &self.plugins,
            proposals: &mut self.proposals,
            probes: &mut self.probes,
            shapes: &self.shapes,
        }
    }

    fn checked(&mut self, pose: LatticePose, op: CheckOp) -> Checked {
        let query = CheckQuery {
            solver_part: self.held,
            body: self.held.0,
            rest_part: self.held,
            pose,
            table_y_plates: TABLE,
            moving: None,
            plugin_votes: 0,
            plugin_mates: &[],
            pins: None,
        };
        Checker::default()
            .check(&mut self.worlds(), &query, op)
            .unwrap()
    }

    fn stands(&mut self, pose: LatticePose) -> Option<Vec<i32>> {
        let mut owners = Vec::new();
        let rest = self
            .rests
            .rests(self.held, pose, None, &mut owners)
            .unwrap();
        (rest == Rest::Rests).then(|| owners.iter().map(|owner| owner.0 as i32).collect())
    }

    fn met(&self, pose: LatticePose) -> Vec<Placed> {
        let held = &self.parts[self.held.0 as usize];
        let mine = solids(held, pose);
        let meets = |placed: &&Placed| {
            let theirs = solids(&self.parts[placed.part.0 as usize], placed.pose);
            !self.dragged.contains(placed)
                && mine.iter().any(|a| {
                    let apart = |b: &[i32; 6]| (0..3).any(|d| a[d + 3] <= b[d] || b[d + 3] <= a[d]);
                    !theirs.iter().all(apart)
                })
        };
        self.placed.iter().filter(meets).copied().collect()
    }

    fn stud_top(&self, pose: LatticePose) -> i32 {
        let held = &self.parts[self.held.0 as usize];
        let [x0, z0, x1, z1] = extent(held, pose);
        let bottom = pose.y_plates * PLATE_SIXTEENTHS + held.bottom;
        let mut lifts = Vec::new();
        for placed in self.met(pose) {
            let part = &self.parts[placed.part.0 as usize];
            for stud in part.connectors.iter().filter(|c| c.shape == STUD) {
                let [x, z] = posed(placed.pose, stud.origin[0], stud.origin[2]);
                let lift = placed.pose.y_plates * PLATE_SIXTEENTHS + stud.origin[1] - bottom;
                if (x0..=x1).contains(&x) && (z0..=z1).contains(&z) && lift > 0 {
                    lifts.push(lift);
                }
            }
        }
        let lift = lifts.into_iter().min().unwrap_or(0);
        pose.y_plates + lift.div_euclid(PLATE_SIXTEENTHS)
    }

    fn best(&mut self, window: &WalkWindow, cursor: &Checked, tally: &mut Tally) -> Option<Chosen> {
        let at = window.pose;
        let stud_top = if cursor.blocked && at.y_plates >= TABLE {
            self.stud_top(at)
        } else {
            at.y_plates
        };
        let mut joined = Vec::new();
        let mut loose = Vec::new();
        for turns in window.first_turn..window.turns {
            for level in -window.plates..=window.plates {
                for i in -window.cells..=window.cells {
                    for j in -window.cells..=window.cells {
                        let pose = LatticePose::new(
                            at.x + i * STUD_LDU,
                            at.z + j * STUD_LDU,
                            at.y_plates + level,
                            (0..turns).fold(at.turn, |turn, _| turn.then(QuarterTurn::R90)),
                        );
                        let moved = [i * STUD_LDU, j * STUD_LDU, level * PLATE_LDU];
                        let far: i32 = moved.iter().map(|along| along * along).sum();
                        if pose == at
                            || pose.y_plates < TABLE
                            || f64::from(far).sqrt() > window.radius
                        {
                            continue;
                        }
                        let checked = self.checked(pose, CheckOp::Cursor { support: true });
                        if checked.blocked {
                            continue;
                        }
                        let nearest = (far, turns.min(4 - turns), turns, level, i, j);
                        let stands = self.stands(pose);
                        if checked.votes > 0 {
                            let carried = match checked.support {
                                Support::Rests => true,
                                Support::Hangs | Support::RestsOnAddedPins => stands.is_some(),
                                Support::RestsPressingUp => false,
                            };
                            let rise = level.abs().min((pose.y_plates - stud_top).abs());
                            if carried {
                                let order = (
                                    rise,
                                    far,
                                    Reverse(checked.joints),
                                    Reverse(checked.votes),
                                    nearest,
                                );
                                joined.push((
                                    order,
                                    Chosen {
                                        pose,
                                        votes: checked.votes,
                                        footing: Footing::Mated,
                                        footed_by: NO_PLACEMENT,
                                    },
                                ));
                            }
                        } else if let Some(owners) = stands.filter(|_| !cursor.accepted) {
                            loose.push((
                                nearest,
                                Chosen {
                                    pose,
                                    votes: 0,
                                    footing: Footing::Loose,
                                    footed_by: owners[0],
                                },
                            ));
                        }
                    }
                }
            }
        }
        joined.sort_unstable_by_key(|&(order, _)| order);
        if let [(first, _), (second, _), ..] = joined[..] {
            let decided = [
                first.0 != second.0,
                first.1 != second.1,
                first.2 != second.2,
                first.3 != second.3,
                first.4 != second.4,
            ];
            tally.decided[decided.iter().position(|&differs| differs).unwrap()] += 1;
        }
        let joined = joined.first().copied();
        if joined.is_none()
            && window.radius > 0.0
            && window.first_turn == 0
            && at.y_plates == TABLE
            && cursor.accepted
            && cursor.footing == Footing::Table
        {
            let mut sides = brick_layout::side_flush::SideFlush::default();
            let volumes = self.bodies.body_volumes(self.held.0).unwrap();
            let (world, held, exemptions) =
                self.bodies.split_held(volumes, volume_pose(at)).unwrap();
            exemptions.moving = None;
            sides.rank(
                &world.index,
                held,
                exemptions,
                window.cells,
                window.radius * window.radius,
            );
            for flush in sides.ranked {
                let pose = LatticePose::new(at.x + flush.dx, at.z + flush.dz, at.y_plates, at.turn);
                let checked = self.checked(pose, CheckOp::Verdict);
                if checked.accepted && checked.footing == Footing::Table {
                    if flush.dx != 0 || flush.dz != 0 {
                        return Some(Chosen {
                            pose,
                            votes: 0,
                            footing: checked.footing,
                            footed_by: checked.footed_by,
                        });
                    }
                    break;
                }
            }
        }
        let loose = loose.into_iter().min_by_key(|&(order, _)| order);
        joined
            .map(|(_, chosen)| chosen)
            .or(loose.map(|(_, chosen)| chosen))
    }
}

fn posed(pose: LatticePose, x: i32, z: i32) -> [i32; 2] {
    let (x, z) = (0..pose.turn.index()).fold((x, z), |(x, z), _| (z, -x));
    [
        x + pose.x * SIXTEENTHS_PER_LDU,
        z + pose.z * SIXTEENTHS_PER_LDU,
    ]
}

fn solids(part: &Part, pose: LatticePose) -> Vec<[i32; 6]> {
    let up = pose.y_plates * PLATE_SIXTEENTHS;
    let half = STUD_SIXTEENTHS / 2;
    let [x0, z0, x1, z1] = part.across.map(|along| along - half);
    let turned = LatticePose::new(0, 0, 0, pose.turn);
    let (a, b) = (posed(turned, x0, z0), posed(turned, x1, z1));
    part.cells
        .iter()
        .map(|&[x, z]| {
            let [x, z] =
                posed(pose, middle(x), middle(z)).map(|at| middle(at.div_euclid(STUD_SIXTEENTHS)));
            [
                x + a[0].min(b[0]),
                up + part.bottom,
                z + a[1].min(b[1]),
                x + a[0].max(b[0]),
                up + part.top,
                z + a[1].max(b[1]),
            ]
        })
        .collect()
}

fn extent(part: &Part, pose: LatticePose) -> [i32; 4] {
    let solids = solids(part, pose);
    let low = |d: usize| solids.iter().map(|solid| solid[d]).min().unwrap();
    let high = |d: usize| solids.iter().map(|solid| solid[d]).max().unwrap();
    [low(0), low(2), high(3), high(5)]
}

fn any_window(random: &mut Random) -> WalkWindow {
    let turns = random.among(&[1, 1, 2, 4, 4]);
    WalkWindow {
        pose: any_pose(random),
        cells: random.among(&[0, 1, 1, 2, 3]),
        plates: random.among(&[0, 1, 3, 4]),
        turns,
        first_turn: random.among(&[0, 0, 0, 0, 1]).min(turns - 1),
        radius: random.among(&[0.0, 20.0, 45.0, 45.0, 60.0, 100.0]),
    }
}

#[derive(Default, Debug)]
struct Tally {
    decided: [usize; 5],
    dragged: usize,
    settled: usize,
    joined: usize,
    loose: usize,
    nothing: usize,
    lifted: usize,
    turned: usize,
    pinned: usize,
}

#[test]
fn the_search_picks_the_best_pose_that_asking_about_each_in_the_window_finds() {
    let mut tally = Tally::default();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = Scene::any(&mut random);
        let mut walker = Walker::default();
        let mut checker = Checker::default();
        let mut window = any_window(&mut random);
        for question in 0..QUESTIONS {
            scene.put_back();
            match random.below(4) {
                0 => scene.edit(&mut random),
                1 => window.pose = any_pose(&mut random),
                _ => nudge(&mut random, &mut window.pose),
            }
            if random.below(4) == 0 {
                scene.held = any_key(&mut random);
            }
            scene.drag(&mut random);
            tally.dragged += usize::from(!scene.dragged.is_empty());
            let next = any_window(&mut random);
            match random.below(6) {
                0 => {
                    (window.cells, window.plates, window.radius) =
                        (next.cells, next.plates, next.radius)
                }
                1 | 2 => (window.turns, window.first_turn) = (next.turns, next.first_turn),
                _ => {}
            }
            let cursor = window.pose;
            let aim = scene.aim(window);
            let at_cursor = scene.checked(cursor, CheckOp::Cursor { support: true });
            let expected = scene.best(&window, &at_cursor, &mut tally);
            let aimed = walker.aim(&mut scene.worlds(), &mut checker, aim).unwrap();
            let there = |checked: &Checked| {
                (
                    checked.votes,
                    checked.accepted,
                    checked.blocked,
                    checked.footing,
                )
            };
            assert_eq!(
                there(&aimed.checked),
                there(&at_cursor),
                "seed {seed}, {question}"
            );
            if aimed.step == Step::Settled {
                tally.settled += 1;
                let stands = matches!(at_cursor.support, Support::Rests | Support::RestsPressingUp)
                    || scene.stands(cursor).is_some();
                let stays = stands && at_cursor.accepted && at_cursor.votes > 0;
                assert!(stays || expected.is_none(), "seed {seed}, {question}");
                continue;
            }
            let slice = random.among(&[None, Some(0), Some(1), Some(5)]);
            let chosen = loop {
                let advanced = walker
                    .advance(&mut scene.worlds(), &mut checker, &mut Budget(slice))
                    .unwrap();
                if advanced.step == Step::Settled {
                    break advanced.chosen;
                }
            };
            assert_eq!(chosen, expected, "seed {seed}, {question}: {window:?}");
            match chosen {
                Some(chosen) if chosen.votes > 0 => tally.joined += 1,
                Some(_) => tally.loose += 1,
                None => tally.nothing += 1,
            }
            tally.lifted += usize::from(scene.stud_top(cursor) != cursor.y_plates);
            tally.turned += usize::from(chosen.is_some_and(|c| c.pose.turn != cursor.turn));
            tally.pinned += usize::from(chosen.is_some_and(|c| !scene.met(c.pose).is_empty()));
        }
    }
    let Tally {
        decided: [rise, reach, joints, _, order],
        dragged,
        settled,
        joined,
        loose,
        nothing,
        lifted,
        turned,
        pinned,
    } = tally;
    let met = [
        rise, reach, joints, order, dragged, settled, joined, loose, nothing, lifted, turned,
        pinned,
    ];
    assert!(met.iter().all(|&times| times > 0), "{tally:?}");
}

fn brick(studs: i32) -> Part {
    let top = 3 * PLATE_SIXTEENTHS;
    Part {
        cells: (0..studs).map(|x| [x, 0]).collect(),
        across: [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS],
        bottom: 0,
        top,
        flat: true,
        connectors: (0..studs)
            .flat_map(|x| {
                [
                    connector([middle(x), top, middle(0)], POS_Y, STUD),
                    connector([middle(x), 0, middle(0)], NEG_Y, TUBE),
                ]
            })
            .collect(),
    }
}

fn standing(held: Part, parts: &[(Part, LatticePose)]) -> Scene {
    let mut scene = Scene::empty();
    scene.load(0, &held);
    for (key, (part, pose)) in (1..).zip(parts) {
        scene.load(key, part);
        scene.stand(PartKey(key), *pose);
    }
    scene
}

fn along_x(x: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(x, 0, y_plates, QuarterTurn::R0)
}

fn along_z(z: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(0, z, y_plates, QuarterTurn::R0)
}

fn joint_near(
    scene: &mut Scene,
    walker: &mut Walker,
    pose: LatticePose,
    cells: i32,
) -> Option<LatticePose> {
    let aim = scene.aim(WalkWindow {
        pose,
        cells,
        plates: 0,
        turns: 1,
        first_turn: 0,
        radius: f64::from(cells * STUD_LDU),
    });
    let mut checker = Checker::default();
    let aimed = walker.aim(&mut scene.worlds(), &mut checker, aim).unwrap();
    if aimed.step == Step::Settled {
        return Some(pose);
    }
    let advanced = walker
        .advance(&mut scene.worlds(), &mut checker, &mut Budget(None))
        .unwrap();
    let chosen = advanced.chosen.filter(|chosen| chosen.votes > 0);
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
    scene.put_back();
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
    let mut scene = standing(
        brick(2),
        &[(brick(2), along_x(0, 3)), (brick(1), along_x(STUD_LDU, 0))],
    );
    let joint = PluginMate {
        held_instance: 0,
        owner: 0,
        instance: 0,
    };
    let mut walker = Walker::default();
    for joins in [false, true, false] {
        walker.plugin.clear();
        if joins {
            walker.plugin.at(seat, 1, [joint]);
        }
        let near = joint_near(&mut scene, &mut walker, along_x(2 * STUD_LDU, 3), 1);
        assert_eq!(near, joins.then_some(seat));
    }
}

struct JoinsGroups;

impl Described for JoinsGroups {
    fn descriptor(&self) -> Descriptor {
        Descriptor::new(PluginId::new("joins-groups"), 1)
    }
}

impl LayoutPlugin for JoinsGroups {
    fn load(&mut self, _: PartKey, _: &[RecordFace]) -> Result<(), PluginRefusal> {
        Ok(())
    }

    fn unload(&mut self, _: PartKey) {}

    fn bridge(&self) -> Option<&dyn Bridge> {
        Some(self)
    }
}

impl Bridge for JoinsGroups {
    fn propose(&self, _: &WorldView<'_>, _: Region, _: &mut Proposals, _: &mut Probes) {}

    fn count(&self, world: &WorldView<'_>, _: Region, _: &mut Probes) -> Option<u32> {
        let held = world.held?;
        Some(u32::from(held.pose.x == 0 && !held.carried.is_empty()))
    }
}

#[test]
fn a_part_searched_alone_still_finds_the_joints_of_the_group_it_is_carried_with() {
    let mut scene = standing(brick(1), &[]);
    let mut registry = Registry::<dyn LayoutPlugin>::new();
    registry.add(Box::new(JoinsGroups)).unwrap();
    scene.plugins = LayoutPlugins::new(registry.seal().unwrap());
    scene.world.load_part(scene.held, &[]).unwrap();
    let mut walker = Walker::default();
    let mut carried_by = |scene: &mut Scene, placement| {
        scene.pins = Some(HeldPins {
            placement,
            part: scene.held,
            near: Region {
                min: [0; 3],
                max: [0; 3],
            },
        });
        joint_near(scene, &mut walker, along_x(STUD_LDU, 0), 1)
    };
    assert_eq!(carried_by(&mut scene, PlacementId(0)), None);
    for carried in [GROUP_FRAME, group_member(0)] {
        scene
            .world
            .place(carried, scene.held, along_x(0, 0))
            .unwrap();
    }
    assert_eq!(carried_by(&mut scene, GROUP_HELD), Some(along_x(0, 0)));
}

#[test]
fn a_brick_standing_on_a_smooth_one_is_joined_there_by_the_pins_it_brings() {
    let mut smooth = brick(1);
    smooth.connectors.clear();
    let mut scene = standing(
        brick(1),
        &[(smooth, along_x(0, 0)), (brick(1), along_x(STUD_LDU, 0))],
    );
    let mut registry = Registry::<dyn LayoutPlugin>::new();
    registry.add(Box::new(JoinsGroups)).unwrap();
    scene.plugins = LayoutPlugins::new(registry.seal().unwrap());
    scene.world.load_part(scene.held, &[]).unwrap();
    for carried in [GROUP_FRAME, group_member(0)] {
        scene
            .world
            .place(carried, scene.held, along_x(0, 0))
            .unwrap();
    }
    scene.pins = Some(HeldPins {
        placement: GROUP_HELD,
        part: scene.held,
        near: Region {
            min: [0; 3],
            max: [0; 3],
        },
    });
    for from in [0, -STUD_LDU] {
        let near = joint_near(&mut scene, &mut Walker::default(), along_x(from, 3), 2);
        assert_eq!(near, Some(along_x(0, 3)));
    }
}

#[test]
fn an_upright_bar_a_stud_away_goes_into_the_hole_on_top_of_a_cone() {
    let half = STUD_SIXTEENTHS / 2;
    let opening = [half, 3 * PLATE_SIXTEENTHS, half];
    let mut cone = brick(1);
    cone.connectors = vec![connector(opening, POS_Y, HOLE)];
    let bar = Part {
        cells: vec![[0, 0]],
        across: [
            half - PEG_RADIUS,
            half - PEG_RADIUS,
            half + PEG_RADIUS,
            half + PEG_RADIUS,
        ],
        bottom: opening[1] - 20 * SIXTEENTHS_PER_LDU,
        top: opening[1],
        flat: false,
        connectors: vec![connector(opening, NEG_Y, PIN)],
    };
    let mut scene = standing(bar, &[(cone, along_x(0, 0))]);
    for from in [0, STUD_LDU] {
        let near = joint_near(&mut scene, &mut Walker::default(), along_x(from, 0), 1);
        assert_eq!(near, Some(along_x(0, 0)));
    }
}

#[test]
fn as_many_joints_made_by_more_of_the_part_win() {
    let mut scene = standing(
        brick(2),
        &[
            (brick(1), along_z(-STUD_LDU, 0)),
            (brick(1), along_z(-STUD_LDU, 0)),
            (brick(2), along_z(STUD_LDU, 0)),
        ],
    );
    let counted = |checked: Checked| (checked.joints, checked.votes);
    let mut at = |z| counted(scene.checked(along_z(z, 3), CheckOp::Cursor { support: true }));
    assert_eq!([at(-STUD_LDU), at(STUD_LDU)], [(2, 1), (2, 2)]);
    let near = joint_near(&mut scene, &mut Walker::default(), along_z(0, 3), 1);
    assert_eq!(near, Some(along_z(STUD_LDU, 3)));
}
