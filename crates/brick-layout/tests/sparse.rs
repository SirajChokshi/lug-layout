use std::collections::BTreeSet;

use brick_connect::{FaceSection, SnapShape, AXLE, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::sparse::{
    MateRow, PartnerFilter, SeamPair, SparseConnector, SparseError, SparseFinder, SparsePose,
    SparseWindow, WalkProgress,
};
use brick_layout::stud_lattice::{MateClassTable, MateClasses};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};
use brick_layout::{Gender, PartKey};

const SCENES: u64 = 1_000;
const PROPOSING_SCENES: u64 = 120;
const QUERIES: usize = 12;
const HELD: PartKey = PartKey(100);
const Y: usize = 1;

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut mixed = self.0;
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((mixed ^ (mixed >> 31)) % limit as u64) as usize
    }

    fn among(&mut self, choices: &[i32]) -> i32 {
        choices[self.below(choices.len())]
    }
}

fn classes() -> MateClassTable {
    let shape = |caps, slide, code, length| {
        let section = FaceSection {
            code,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    let shapes = [
        (shape(CAP_ROOT, false, ROUND, 20.0), Gender::Male),
        (shape(0, true, ROUND, 40.0), Gender::Male),
        (shape(CAP_FAR, false, ROUND, 8.0), Gender::Female),
        (shape(0, false, ROUND, 10.0), Gender::Female),
        (shape(0, true, ROUND, 20.0), Gender::Female),
        (shape(0, false, AXLE, 20.0), Gender::Male),
    ];
    let genders = shapes.each_ref().map(|(_, gender)| *gender);
    let shapes = shapes.map(|(shape, _)| shape);
    let mut classes = MateClasses::default();
    for (shape, gender) in genders.into_iter().enumerate() {
        classes.class_of(&shapes, shape as u32, gender).unwrap();
    }
    classes.refresh(&shapes).unwrap()
}

struct Part {
    connectors: Vec<SparseConnector>,
    instance_start: Vec<u32>,
}

fn any_part(random: &mut Random, classes: u32, most: usize) -> Part {
    let mut connectors = Vec::new();
    let mut instance_start = vec![0];
    for instance in 0..1 + random.below(2) {
        for _ in 0..random.below(most + 1) {
            connectors.push(SparseConnector {
                origin: [
                    random.among(&[-160, 0, 0, 160, 320, 7]),
                    random.among(&[0, 0, 0, 128]),
                    random.among(&[-160, 0, 0, 160, 320, 7]),
                ],
                axis: random.below(6) as u8,
                class: random.below(classes as usize) as u32,
                source: 1,
                status: 0,
                instance: instance as i32,
                shape: 0,
            });
        }
        instance_start.push(connectors.len() as u32);
    }
    Part {
        connectors,
        instance_start,
    }
}

fn any_pose(random: &mut Random) -> SparsePose {
    SparsePose {
        x: random.among(&[-10, 0, 0, 10, 20, 3]),
        z: random.among(&[-10, 0, 0, 10, 20, 3]),
        y_plates: random.among(&[-1, 0, 0, 0, 1, 2]),
        rot: random.below(4) as u8,
    }
}

#[derive(Clone, Copy)]
struct Posed {
    index: u32,
    owner: i32,
    at: [i32; 3],
    axis: u8,
    alone: bool,
    connector: SparseConnector,
}

fn step(axis: u8) -> [i32; 3] {
    let mut step = [0; 3];
    step[usize::from(axis / 2)] = if axis.is_multiple_of(2) { 1 } else { -1 };
    step
}

fn turned([x, y, z]: [i32; 3], rot: u8) -> [i32; 3] {
    (0..rot).fold([x, y, z], |[x, y, z], _| [z, y, -x])
}

fn line(at: [i32; 3], axis: u8) -> (usize, [i32; 2]) {
    let along = usize::from(axis / 2);
    let [across, beyond] = match along {
        0 => [Y, 2],
        Y => [0, 2],
        _ => [0, Y],
    };
    (along, [at[across], at[beyond]])
}

fn posed(part: &Part, pose: SparsePose, owner: i32) -> Vec<Posed> {
    let on_the_stud_lattice = |at: [i32; 3], axis: u8| {
        let centred = |at: i32| at.rem_euclid(STUD_SIXTEENTHS) == STUD_SIXTEENTHS / 2;
        axis / 2 == Y as u8 && centred(at[0]) && centred(at[2])
    };
    let lined = |c: &SparseConnector| (c.instance, line(c.origin, c.axis));
    part.connectors
        .iter()
        .enumerate()
        .map(|(index, connector)| {
            let [x, y, z] = turned(connector.origin, pose.rot);
            let facing = turned(step(connector.axis), pose.rot);
            Posed {
                index: index as u32,
                owner,
                at: [
                    x + pose.x * SIXTEENTHS_PER_LDU,
                    y + pose.y_plates * PLATE_SIXTEENTHS,
                    z + pose.z * SIXTEENTHS_PER_LDU,
                ],
                axis: (0..6).find(|&axis| step(axis) == facing).unwrap(),
                alone: part
                    .connectors
                    .iter()
                    .filter(|other| lined(other) == lined(connector))
                    .count()
                    == 1,
                connector: *connector,
            }
        })
        .filter(|posed| !on_the_stud_lattice(posed.at, posed.axis))
        .collect()
}

fn engages(classes: &MateClassTable, held: u32, placed: u32, offset: i32) -> bool {
    classes
        .pairs_of(held)
        .filter(|&pair| classes.partner(pair) == placed)
        .flat_map(|pair| classes.ranges_of(pair))
        .any(|r| (classes.range_low(r)..=classes.range_high(r)).contains(&offset))
}

fn mate(classes: &MateClassTable, held: &Posed, placed: &Posed) -> Option<i32> {
    if held.axis ^ 1 != placed.axis || line(held.at, held.axis) != line(placed.at, held.axis) {
        return None;
    }
    let offset = along(held, placed);
    engages(
        classes,
        held.connector.class,
        placed.connector.class,
        offset,
    )
    .then_some(offset)
}

fn along(held: &Posed, placed: &Posed) -> i32 {
    let step = step(held.axis);
    (0..3).map(|d| (placed.at[d] - held.at[d]) * step[d]).sum()
}

fn mates<'w>(
    classes: &MateClassTable,
    held: &[Posed],
    world: &'w [Posed],
) -> Vec<(Posed, &'w Posed, i32)> {
    held.iter()
        .flat_map(|own| {
            world
                .iter()
                .filter_map(|placed| mate(classes, own, placed).map(|by| (*own, placed, by)))
        })
        .collect()
}

fn joints(mates: &[(Posed, &Posed, i32)]) -> u32 {
    let (separate, shared): (Vec<_>, Vec<_>) = mates
        .iter()
        .partition(|(own, placed, _)| own.alone && placed.alone);
    let shared: BTreeSet<_> = shared
        .iter()
        .map(|(own, placed, _)| {
            let instances = [own.connector.instance, placed.connector.instance];
            (placed.owner, instances, line(own.at, own.axis))
        })
        .collect();
    (separate.len() + shared.len()) as u32
}

type Row = (u32, i32, u32, [i32; 3], [i32; 3], u8, i32);

fn rows(mates: &[(Posed, &Posed, i32)]) -> Vec<Row> {
    let mut rows: Vec<_> = mates
        .iter()
        .map(|(own, placed, offset)| {
            let class = placed.connector.class;
            (
                own.index,
                placed.owner,
                class,
                own.at,
                placed.at,
                own.axis,
                *offset,
            )
        })
        .collect();
    rows.sort_unstable();
    rows
}

struct Scene {
    random: Random,
    classes: MateClassTable,
    finder: SparseFinder,
    held: Part,
    world: Vec<Posed>,
}

fn scene(seed: u64) -> Scene {
    let mut random = Random(seed);
    let classes = classes();
    let mut finder = SparseFinder::new();
    finder.set_classes(classes.clone());
    let mut load = |key: PartKey, part: &Part| {
        finder
            .load(
                key,
                part.connectors.clone(),
                part.instance_start.clone(),
                false,
            )
            .unwrap();
    };
    let most = [2, 6, 24][random.below(3)];
    let held = any_part(&mut random, classes.classes(), most);
    load(HELD, &held);
    let parts: Vec<Part> = (0..3)
        .map(|_| any_part(&mut random, classes.classes(), 6))
        .collect();
    for (key, part) in parts.iter().enumerate() {
        load(PartKey(key as u64), part);
    }
    let mut placed: Vec<(usize, SparsePose, i32)> = Vec::new();
    for owner in 0..[1, 4, 40][random.below(3)] {
        let part = random.below(parts.len());
        let pose = any_pose(&mut random);
        finder.insert(PartKey(part as u64), pose, owner).unwrap();
        placed.push((part, pose, owner));
        if random.below(4) == 0 {
            let (part, pose, owner) = placed.swap_remove(random.below(placed.len()));
            finder.remove(PartKey(part as u64), pose, owner).unwrap();
        }
    }
    let world = placed
        .iter()
        .flat_map(|&(part, pose, owner)| posed(&parts[part], pose, owner))
        .collect();
    Scene {
        random,
        classes,
        finder,
        held,
        world,
    }
}

#[test]
fn finds_exactly_the_mates_that_comparing_every_pair_finds() {
    let mut found = 0;
    for seed in 0..SCENES {
        let mut scene = scene(seed);
        for _ in 0..QUERIES {
            let pose = any_pose(&mut scene.random);
            let held = posed(&scene.held, pose, -1);
            let expected = mates(&scene.classes, &held, &scene.world);
            found += expected.len();
            assert_eq!(
                scene.finder.count(HELD, pose),
                Ok(joints(&expected)),
                "scene {seed}"
            );

            let mut listed: Vec<MateRow> = Vec::new();
            scene.finder.mates(HELD, pose, &mut listed).unwrap();
            let mut listed: Vec<_> = listed
                .iter()
                .map(|r| {
                    (
                        r.connector,
                        r.partner_owner,
                        r.partner_class,
                        r.at,
                        r.partner_at,
                        r.axis,
                        r.offset,
                    )
                })
                .collect();
            listed.sort_unstable();
            assert_eq!(listed, rows(&expected), "scene {seed}");

            for owner in [None, Some(0)] {
                let filter = PartnerFilter {
                    owner,
                    instance: Some(0),
                };
                let joined = expected.iter().any(|(own, placed, _)| {
                    own.connector.instance == 0
                        && placed.connector.instance == 0
                        && owner.is_none_or(|owner| placed.owner == owner)
                });
                assert_eq!(scene.finder.joins_part(HELD, pose, 0, filter), Ok(joined));
            }
        }
    }
    assert!(found > 2_000, "the scenes mate {found} times");
}

#[test]
fn proposes_exactly_the_poses_in_the_window_that_mate() {
    let mut proposed = 0;
    for seed in 0..PROPOSING_SCENES {
        let mut scene = scene(seed);
        let window = SparseWindow {
            pose: any_pose(&mut scene.random),
            cells: 1,
            plates: 1,
            turns: 1 + scene.random.below(4) as u8,
        };
        for lattice_only in [false, true] {
            let mut progress = WalkProgress {
                turn: 0,
                cell: 0,
                slot: -1,
                resumed: false,
                revision: 0,
            };
            let mut out = Vec::new();
            let finished =
                scene
                    .finder
                    .propose(HELD, window, lattice_only, &mut progress, None, &mut out);
            assert_eq!(finished, Ok(true));
            let out: BTreeSet<[i32; 4]> = out.into_iter().collect();
            let expected = mating_poses(&scene, window, lattice_only);
            proposed += expected.len();
            assert_eq!(out, expected, "scene {seed}, lattice only {lattice_only}");
        }
    }
    assert!(proposed > 1_000, "the windows hold {proposed} poses");
}

fn mating_poses(scene: &Scene, window: SparseWindow, lattice_only: bool) -> BTreeSet<[i32; 4]> {
    let span = window.cells * STUD_SIXTEENTHS / SIXTEENTHS_PER_LDU;
    let step = if lattice_only { span } else { 1 };
    let mut poses = BTreeSet::new();
    for turn in 0..window.turns {
        for y_plates in window.pose.y_plates - window.plates..=window.pose.y_plates + window.plates
        {
            for x in (window.pose.x - span..=window.pose.x + span).step_by(step as usize) {
                for z in (window.pose.z - span..=window.pose.z + span).step_by(step as usize) {
                    let rot = (window.pose.rot + turn) % 4;
                    let held = posed(
                        &scene.held,
                        SparsePose {
                            x,
                            z,
                            y_plates,
                            rot,
                        },
                        -1,
                    );
                    let mated = held.iter().any(|own| {
                        scene
                            .world
                            .iter()
                            .any(|placed| mate(&scene.classes, own, placed).is_some())
                    });
                    if mated {
                        poses.insert([x, z, y_plates, i32::from(rot)]);
                    }
                }
            }
        }
    }
    poses
}

#[test]
fn a_seam_pairs_every_level_connector_with_those_facing_it_across_the_held_parts_width() {
    for seed in 0..SCENES {
        let mut scene = scene(seed);
        for except in [None, Some(0)] {
            let pose = any_pose(&mut scene.random);
            let all: Vec<[i32; 3]> = scene
                .held
                .connectors
                .iter()
                .map(|c| {
                    let [x, _, z] = turned(c.origin, pose.rot);
                    [
                        x + pose.x * SIXTEENTHS_PER_LDU,
                        0,
                        z + pose.z * SIXTEENTHS_PER_LDU,
                    ]
                })
                .collect();
            let level = |c: &&Posed| c.axis / 2 != Y as u8;
            let mut expected = Vec::new();
            for own in posed(&scene.held, pose, -1).iter().filter(level) {
                let aside = 2 - usize::from(own.axis / 2);
                let low = all.iter().map(|at| at[aside]).min().unwrap();
                let high = all.iter().map(|at| at[aside]).max().unwrap();
                expected.extend(
                    scene
                        .world
                        .iter()
                        .filter(|placed| {
                            placed.axis == own.axis ^ 1
                                && placed.at[Y] == own.at[Y]
                                && (low..=high).contains(&placed.at[aside])
                                && Some(placed.owner) != except
                                && engages(
                                    &scene.classes,
                                    own.connector.class,
                                    placed.connector.class,
                                    along(own, placed),
                                )
                        })
                        .map(|placed| {
                            (
                                placed.owner,
                                own.at,
                                placed.at,
                                own.connector.class,
                                placed.connector.class,
                            )
                        }),
                );
            }
            let mut seam: Vec<SeamPair> = Vec::new();
            assert_eq!(
                scene.finder.seam(HELD, pose, except, &mut seam),
                Ok::<(), SparseError>(())
            );
            let mut seam: Vec<_> = seam
                .iter()
                .map(|p| (p.owner, p.at, p.partner_at, p.class, p.partner_class))
                .collect();
            seam.sort_unstable();
            expected.sort_unstable();
            assert_eq!(seam, expected, "scene {seed}");
        }
    }
}
