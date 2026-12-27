mod random;

use std::collections::{BTreeMap, BTreeSet};

use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};
use brick_layout::{
    Block, FlatTop, LatticePose, PartKey, PlacementId, QuarterTurn, Rest, RestFaces,
};
use random::Random;

const SCENES: u64 = 1_000;
const QUERIES: usize = 12;
const PARTS: u32 = 4;
const PLACEMENTS: u32 = 5;
const WINDOW_CELLS: i32 = 1;
const WINDOW_PLATES: i32 = 3;

type Point = [i64; 2];

struct Part {
    tops: Vec<FlatTop>,
    blocks: Vec<Block>,
}

struct Contact {
    owners: BTreeSet<PlacementId>,
    corners: Vec<Point>,
}

fn any_part(random: &mut Random) -> Part {
    let mut blocks = Vec::new();
    for _ in 0..1 + random.below(5) {
        let [x0, z0] = [0; 2].map(|_| random.among(&[0, 0, 0, 80, 160]));
        let [x1, z1] = [0; 2].map(|_| random.among(&[160, 200, STUD_SIXTEENTHS, STUD_SIXTEENTHS]));
        let bottom = random.among(&[0, 0, 0, 0, 0, 0, 128, 40]);
        blocks.push(Block {
            cell_x: random.among(&[-1, 0, 0, 1, 2]),
            cell_z: random.among(&[-1, 0, 0, 1]),
            across: [x0, z0, x1, z1],
            bottom,
            top: bottom + random.among(&[128, 384, 2_000, 0]),
        });
    }
    let mut cells = BTreeMap::new();
    for _ in 0..3 + random.below(12) {
        let cell = [0; 2].map(|_| random.among(&[-1, 0, 0, 1, 2]));
        cells.insert(cell, random.among(&[128, 128, 128, 128, 256, 168]));
    }
    let tops = cells
        .into_iter()
        .map(|([cell_x, cell_z], top)| FlatTop {
            cell_x,
            cell_z,
            top,
        })
        .collect();
    Part { tops, blocks }
}

fn any_pose(random: &mut Random) -> LatticePose {
    let along = [-20, 0, 0, 0, 0, 20, 10, 7];
    LatticePose::new(
        random.among(&along),
        random.among(&along),
        random.among(&[0, 0, 1, 1, 1, 2]),
        random.among(&QuarterTurn::ALL),
    )
}

fn spun(turn: QuarterTurn, point: Point) -> Point {
    (0..turn.index()).fold(point, |[x, z], _| [z, -x])
}

fn posed(pose: LatticePose, local: Point) -> Point {
    let [x, z] = spun(pose.turn, local);
    let ldu = i64::from(SIXTEENTHS_PER_LDU);
    [x + i64::from(pose.x) * ldu, z + i64::from(pose.z) * ldu]
}

fn cell(pose: LatticePose, cell_x: i32, cell_z: i32) -> Point {
    let stud = i64::from(STUD_SIXTEENTHS);
    let middle = [cell_x, cell_z].map(|at| i64::from(at) * stud + stud / 2);
    posed(pose, middle).map(|at| at.div_euclid(stud))
}

fn height(pose: LatticePose, local: i32) -> i32 {
    pose.y_plates * PLATE_SIXTEENTHS + local
}

fn solid(blocks: &[Block]) -> impl Iterator<Item = &Block> {
    blocks.iter().filter(|block| {
        let [x0, z0, x1, z1] = block.across;
        x0 < x1 && z0 < z1 && block.bottom < block.top
    })
}

fn outline(block: &Block) -> [Point; 2] {
    let [x0, z0, x1, z1] = block.across;
    let at = |cell: i32, across: i32| i64::from(cell * STUD_SIXTEENTHS + across);
    [
        [at(block.cell_x, x0), at(block.cell_z, z0)],
        [at(block.cell_x, x1), at(block.cell_z, z1)],
    ]
}

fn lowest_in_its_cell(part: &Part, block: &Block) -> bool {
    solid(&part.blocks)
        .filter(|other| (other.cell_x, other.cell_z) == (block.cell_x, block.cell_z))
        .all(|other| block.bottom <= other.bottom)
}

fn contact(
    parts: &[Part],
    standing: &BTreeMap<PlacementId, (usize, LatticePose)>,
    held: &Part,
    pose: LatticePose,
    except: Option<PlacementId>,
) -> Contact {
    let mut owners = BTreeSet::new();
    let mut touching: BTreeMap<Point, Vec<Point>> = BTreeMap::new();
    for block in solid(&held.blocks).filter(|block| lowest_in_its_cell(held, block)) {
        let under = cell(pose, block.cell_x, block.cell_z);
        for (&owner, &(part, stood)) in standing {
            let touches = parts[part].tops.iter().any(|top| {
                cell(stood, top.cell_x, top.cell_z) == under
                    && height(stood, top.top) == height(pose, block.bottom)
            });
            if touches && Some(owner) != except {
                owners.insert(owner);
                touching
                    .entry(under)
                    .or_default()
                    .extend(outline(block).map(|corner| posed(pose, corner)));
            }
        }
    }
    let corners = touching
        .into_values()
        .flat_map(|points| {
            let along = |axis: usize| {
                let mut all: Vec<i64> = points.iter().map(|point| point[axis]).collect();
                all.sort_unstable();
                [all[0], all[all.len() - 1]]
            };
            let [xs, zs] = [along(0), along(1)];
            xs.into_iter().flat_map(move |x| zs.map(|z| [x, z]))
        })
        .collect();
    Contact { owners, corners }
}

fn balances(held: &Part, pose: LatticePose, corners: &[Point]) -> bool {
    let mut weight = 0;
    let mut moment = [0; 2];
    for block in solid(&held.blocks) {
        let [low, high] = outline(block).map(|corner| posed(pose, corner));
        let across = (high[0] - low[0]).abs() * (high[1] - low[1]).abs();
        let heavy = i128::from(across) * i128::from(block.top - block.bottom);
        weight += 2 * heavy;
        for axis in 0..2 {
            moment[axis] += heavy * i128::from(low[axis] + high[axis]);
        }
    }
    let side = |a: Point, b: Point, [x, z]: [i128; 2], scale: i128| {
        let [ax, az, bx, bz] = [a[0], a[1], b[0], b[1]].map(i128::from);
        ((bx - ax) * (z - scale * az) - (bz - az) * (x - scale * ax)).signum()
    };
    let inside = |a: Point, b: Point, c: Point| {
        let facing = side(a, b, c.map(i128::from), 1);
        facing != 0
            && [(a, b), (b, c), (c, a)]
                .iter()
                .all(|&(from, to)| side(from, to, moment, weight) * facing >= 0)
    };
    corners.iter().enumerate().any(|(i, &a)| {
        corners[..i]
            .iter()
            .enumerate()
            .any(|(j, &b)| corners[..j].iter().any(|&c| inside(a, b, c)))
    })
}

#[test]
fn a_part_rests_when_its_weight_is_over_a_triangle_of_what_it_touches() {
    let mut seen = [0_usize; 3];
    let mut levels_seen = 0;
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let parts: Vec<Part> = (0..PARTS).map(|_| any_part(&mut random)).collect();
        let mut faces = RestFaces::default();
        for (key, part) in (0..).map(PartKey).zip(&parts) {
            faces.load(key, &part.tops, &part.blocks).unwrap();
        }
        let mut standing: BTreeMap<PlacementId, (usize, LatticePose)> = BTreeMap::new();
        let mut owners = Vec::new();
        let mut levels = Vec::new();
        for _ in 0..QUERIES {
            let moved = PlacementId(random.below(PLACEMENTS as usize) as u32);
            if standing.remove(&moved).is_some() {
                faces.remove(moved).unwrap();
            }
            if random.below(20) == 0 {
                faces.clear();
                standing.clear();
            }
            if random.below(4) > 0 {
                let (part, pose) = (random.below(parts.len()), any_pose(&mut random));
                faces.insert(moved, PartKey(part as u64), pose).unwrap();
                standing.insert(moved, (part, pose));
            }

            let part = random.below(parts.len());
            let (held, key, pose) = (&parts[part], PartKey(part as u64), any_pose(&mut random));
            let except = (random.below(3) == 0)
                .then(|| PlacementId(random.below(PLACEMENTS as usize) as u32));
            let verdict = faces.rests(key, pose, except, &mut owners).unwrap();
            let expected = contact(&parts, &standing, held, pose, except);
            assert!(owners.iter().eq(&expected.owners), "scene {seed}");
            let direct = if expected.owners.is_empty() {
                Rest::Untouched
            } else if balances(held, pose, &expected.corners) {
                Rest::Rests
            } else {
                Rest::Tips
            };
            assert_eq!(verdict, direct, "scene {seed}");
            seen[verdict as usize] += 1;

            faces
                .levels(key, pose, WINDOW_CELLS, WINDOW_PLATES, except, &mut levels)
                .unwrap();
            assert!(levels.is_sorted_by(|a, b| a < b), "scene {seed}");
            let mut touched = BTreeSet::new();
            for rise in -WINDOW_PLATES..=WINDOW_PLATES {
                for (x, z) in (-WINDOW_CELLS..=WINDOW_CELLS)
                    .flat_map(|x| (-WINDOW_CELLS..=WINDOW_CELLS).map(move |z| (x, z)))
                {
                    let stud = STUD_SIXTEENTHS / SIXTEENTHS_PER_LDU;
                    let nearby = LatticePose::new(
                        pose.x + x * stud,
                        pose.z + z * stud,
                        pose.y_plates + rise,
                        pose.turn,
                    );
                    if !contact(&parts, &standing, held, nearby, except)
                        .owners
                        .is_empty()
                    {
                        touched.insert(nearby.y_plates);
                    }
                }
            }
            assert!(
                touched.iter().all(|level| levels.contains(level)),
                "scene {seed}"
            );
            for &level in &levels {
                assert!(
                    (level - pose.y_plates).abs() <= WINDOW_PLATES,
                    "scene {seed}"
                );
                let level = LatticePose::new(0, 0, level, pose.turn);
                let meets = standing.iter().any(|(&owner, &(part, stood))| {
                    Some(owner) != except
                        && parts[part].tops.iter().any(|top| {
                            solid(&held.blocks)
                                .filter(|block| lowest_in_its_cell(held, block))
                                .any(|b| height(level, b.bottom) == height(stood, top.top))
                        })
                });
                assert!(meets, "scene {seed}");
            }
            levels_seen += levels.len();
        }
    }
    assert!(seen.iter().all(|&times| times > 500), "{seen:?}");
    assert!(levels_seen > 5_000, "{levels_seen}");
}
