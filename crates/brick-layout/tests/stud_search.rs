mod random;
mod worlds;

use std::collections::BTreeSet;

use brick_layout::stud_lattice::{
    MateClassTable, StudConnectors, StudFacts, StudLatticeFinder, StudMate,
};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_layout::{Axis, LatticePose, PartKey, PlacementId, Probes, QuarterTurn};
use random::Random;
use worlds::{classes, engages};

const SCENES: u64 = 3_000;
const QUERIES: usize = 12;
const PROVENANCES: u8 = 3;
const HELD: PartKey = PartKey(100);

#[derive(Clone, Copy, PartialEq)]
struct Stud {
    origin: [i32; 3],
    axis: Option<Axis>,
    provenance: u8,
    class: u32,
}

#[derive(Clone, Copy)]
struct Posed {
    index: u32,
    owner: u32,
    at: [i32; 3],
    up: i32,
    stud: Stud,
}

type Row = (u32, u32, u8, u32, i32, [i32; 3], [i32; 3]);

fn any_part(random: &mut Random, classes: u32, most: usize) -> Vec<Stud> {
    let mut studs: Vec<Stud> = Vec::new();
    for _ in 0..1 + random.below(most) {
        let along = [-20_960, -160, -160, -160, 160, 160, 160, 480, 0, 7];
        let stud = Stud {
            origin: [
                random.among(&along),
                random.among(&[0, 0, 0, 0, 64, -128]),
                random.among(&along),
            ],
            axis: [Some(Axis::PosY), Some(Axis::NegY), Some(Axis::PosX), None]
                [[0, 0, 0, 1, 1, 1, 2, 3][random.below(8)]],
            provenance: random.below(PROVENANCES.into()) as u8,
            class: random.below(classes as usize) as u32,
        };
        if !studs.contains(&stud) {
            studs.push(stud);
        }
    }
    studs
}

fn any_pose(random: &mut Random) -> LatticePose {
    let along = [-1_300, -20, 0, 0, 0, 0, 0, 20, 10, 3];
    LatticePose::new(
        random.among(&along),
        random.among(&along),
        random.among(&[-1, 0, 0, 0, 0, 1]),
        QuarterTurn::ALL[random.below(4)],
    )
}

fn posed(studs: &[Stud], pose: LatticePose, owner: u32) -> Vec<Posed> {
    (0..)
        .zip(studs)
        .filter_map(|(index, stud)| {
            let up = match stud.axis? {
                Axis::PosY => 1,
                Axis::NegY => -1,
                _ => return None,
            };
            let [x, y, z] = stud.origin;
            let (x, z) = (0..pose.turn.index()).fold((x, z), |(x, z), _| (z, -x));
            Some(Posed {
                index,
                owner,
                at: [
                    x + pose.x * SIXTEENTHS_PER_LDU,
                    y + pose.y_plates * PLATE_SIXTEENTHS,
                    z + pose.z * SIXTEENTHS_PER_LDU,
                ],
                up,
                stud: *stud,
            })
        })
        .collect()
}

fn on_the_lattice(posed: &Posed) -> bool {
    let stud = STUD_LDU * SIXTEENTHS_PER_LDU;
    [posed.at[0], posed.at[2]]
        .iter()
        .all(|at| at.rem_euclid(stud) == stud / 2)
}

fn mates(classes: &MateClassTable, held: &[Posed], world: &[Posed]) -> Vec<Row> {
    let mut rows = Vec::new();
    for own in held.iter().filter(|own| on_the_lattice(own)) {
        for placed in world {
            let coaxial = own.at[0] == placed.at[0] && own.at[2] == placed.at[2];
            let offset = (placed.at[1] - own.at[1]) * own.up;
            if coaxial
                && own.up == -placed.up
                && engages(classes, own.stud.class, placed.stud.class, offset)
            {
                rows.push((
                    own.index,
                    placed.stud.class,
                    placed.stud.provenance,
                    placed.owner,
                    offset,
                    own.at,
                    placed.at,
                ));
            }
        }
    }
    rows.sort_unstable();
    rows
}

fn joints(rows: &[Row], held: &[Stud]) -> usize {
    rows.iter()
        .map(|&(own, class, provenance, _, _, at, partner_at)| {
            let own = held[own as usize];
            let up = own.axis == Some(Axis::PosY);
            (own.class, up, at, class, provenance, partner_at)
        })
        .collect::<BTreeSet<_>>()
        .len()
}

struct Scene {
    random: Random,
    classes: MateClassTable,
    finder: StudLatticeFinder,
    held: Vec<Stud>,
    parts: Vec<Vec<Stud>>,
    placed: Vec<(usize, LatticePose, u32)>,
    owners: u32,
    world: Vec<Posed>,
}

impl Scene {
    fn place(&mut self) {
        let (part, pose) = (
            self.random.below(self.parts.len()),
            any_pose(&mut self.random),
        );
        let (key, owner) = (PartKey(part as u64), self.owners);
        self.finder.insert(PlacementId(owner), key, pose).unwrap();
        self.world.extend(posed(&self.parts[part], pose, owner));
        self.placed.push((part, pose, owner));
        self.owners += 1;
    }

    fn take_away(&mut self) {
        let chosen = self.random.below(self.placed.len());
        let (part, pose, owner) = self.placed.swap_remove(chosen);
        let key = PartKey(part as u64);
        self.finder.remove(PlacementId(owner), key, pose).unwrap();
        self.world.retain(|posed| posed.owner != owner);
    }

    fn change(&mut self) {
        if self.placed.is_empty() || self.random.below(3) > 0 {
            self.place();
        } else {
            self.take_away();
        }
    }
}

fn scene(seed: u64) -> Scene {
    let mut random = Random(seed);
    let classes = classes();
    let mut finder = StudLatticeFinder::new(PROVENANCES);
    finder.set_classes(classes.clone());
    let parts: Vec<Vec<Stud>> = (0..3)
        .map(|_| any_part(&mut random, classes.classes(), 12))
        .collect();
    let held = any_part(&mut random, classes.classes(), 16);
    let mut keyed: Vec<_> = (0..).map(PartKey).zip(&parts).collect();
    keyed.push((HELD, &held));
    for (key, studs) in keyed {
        let mut connectors = StudConnectors::with_capacity(studs.len());
        for stud in studs {
            connectors.push(stud.origin, stud.axis, stud.provenance);
        }
        let facts = StudFacts {
            connectors: &connectors,
            classes: &studs.iter().map(|stud| stud.class).collect::<Vec<_>>(),
            transient: false,
        };
        finder.load(key, &facts).unwrap();
    }
    let changes = [2, 12, 50][random.below(3)];
    let mut scene = Scene {
        random,
        classes,
        finder,
        held,
        parts,
        placed: Vec::new(),
        owners: 0,
        world: Vec::new(),
    };
    for _ in 0..changes {
        scene.change();
    }
    scene
}

#[test]
fn finds_exactly_the_stud_mates_that_comparing_every_pair_finds() {
    let mut found = 0;
    for seed in 0..SCENES {
        let mut scene = scene(seed);
        for _ in 0..QUERIES {
            if scene.random.below(3) == 0 {
                scene.change();
            }
            let pose = any_pose(&mut scene.random);
            let expected = mates(&scene.classes, &posed(&scene.held, pose, 0), &scene.world);
            found += expected.len();
            let mut probes = Probes::default();
            let mut listed: Vec<StudMate> = Vec::new();
            scene
                .finder
                .mates(HELD, pose, &mut listed, &mut probes)
                .unwrap();
            let mut listed: Vec<Row> = listed
                .iter()
                .map(|mate| {
                    let partner = (mate.partner_class, mate.provenance, mate.partner.0);
                    let (class, provenance, owner) = partner;
                    let own = mate.connector;
                    (
                        own,
                        class,
                        provenance,
                        owner,
                        mate.offset,
                        mate.at,
                        mate.partner_at,
                    )
                })
                .collect();
            listed.sort_unstable();
            assert_eq!(listed, expected, "scene {seed} at {pose:?}");
            assert_eq!(
                scene.finder.count(HELD, pose, &mut probes),
                Ok(joints(&expected, &scene.held) as u32),
                "scene {seed} at {pose:?}"
            );
        }
    }
    assert!(found > 5_000, "the scenes mate {found} times");
}

#[test]
fn proposes_the_level_of_every_pose_that_mates_on_whole_studs_from_the_window() {
    let mut mated = 0;
    for seed in 0..SCENES {
        let mut scene = scene(seed);
        let window = any_pose(&mut scene.random);
        let turns = 1 + scene.random.below(4) as u8;
        let mut levels = Vec::new();
        scene
            .finder
            .propose_levels(HELD, window, turns, 2, &mut levels, &mut Probes::default())
            .unwrap();
        for (turn, plates) in (0..turns)
            .map(|step| window.turn.then(QuarterTurn::ALL[usize::from(step)]))
            .flat_map(|turn| (-2..=2).map(move |plates| (turn, plates)))
        {
            let y_plates = window.y_plates + plates;
            for (x, z) in (-2..=2).flat_map(|x| (-2..=2).map(move |z| (x, z))) {
                let (x, z) = (window.x + x * STUD_LDU, window.z + z * STUD_LDU);
                let pose = LatticePose::new(x, z, y_plates, turn);
                if !mates(&scene.classes, &posed(&scene.held, pose, 0), &scene.world).is_empty() {
                    mated += 1;
                    assert!(
                        levels.contains(&(turn, y_plates)),
                        "scene {seed} at {pose:?}"
                    );
                }
            }
        }
    }
    assert!(mated > 10_000, "the windows mate {mated} times");
}
