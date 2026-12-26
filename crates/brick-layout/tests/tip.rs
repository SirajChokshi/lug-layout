mod random;

use brick_connect::{FaceSection, Mate, SnapShape, AXLE, CAP_ROOT, ROUND};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU};
use brick_layout::{
    Axis, ConnectorId, Gender, LatticePose, Orientation, PartKey, PlacementId, QuarterTurn,
    RecordFace, Region, Tip, World,
};
use random::Random;

const SCENES: u64 = 100;
const QUERIES: usize = 4;
const HELD: PartKey = PartKey(0);
const ONTO: PartKey = PartKey(1);
const TARGET: PlacementId = PlacementId(7);
const OTHER: PlacementId = PlacementId(8);

#[derive(Clone, Copy)]
struct Posed<'s> {
    gender: Gender,
    axis: Axis,
    at: [i32; 3],
    shape: &'s SnapShape,
}

fn shapes() -> Vec<(Gender, SnapShape)> {
    let shape = |caps, slide, code, length| {
        let section = FaceSection {
            code,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    vec![
        (Gender::Male, shape(CAP_ROOT, false, ROUND, 4.0)),
        (Gender::Male, shape(0, true, ROUND, 40.0)),
        (Gender::Male, shape(0, false, AXLE, 20.0)),
        (Gender::Female, shape(0, false, ROUND, 8.0)),
        (Gender::Female, shape(0, true, ROUND, 20.0)),
    ]
}

fn any_part(random: &mut Random, shapes: &[(Gender, SnapShape)]) -> Vec<RecordFace> {
    let along = [0, 0, 0, 320, 320, 640];
    let mut faces: Vec<RecordFace> = Vec::new();
    for connector in 0..2 + random.below(8) as u32 {
        let (gender, shape) = shapes[random.below(shapes.len())].clone();
        let face = RecordFace {
            connector: ConnectorId(connector),
            gender,
            axis: random.among(&[
                Axis::PosY,
                Axis::PosY,
                Axis::PosY,
                Axis::NegY,
                Axis::PosX,
                Axis::NegX,
                Axis::PosZ,
                Axis::NegZ,
            ]),
            origin: [0; 3].map(|_| random.among(&along)),
            shape,
        };
        if faces
            .iter()
            .all(|other| other.origin != face.origin || other.axis != face.axis)
        {
            faces.push(face);
        }
    }
    faces
}

fn meets(held: &Posed<'_>, placed: &Posed<'_>) -> bool {
    let (male, female) = match (held.gender, placed.gender) {
        (Gender::Male, Gender::Female) => (held, placed),
        (Gender::Female, Gender::Male) => (placed, held),
        _ => return false,
    };
    let (x, y, z) = male.axis.unit();
    let along = [x, y, z];
    let apart = [0, 1, 2].map(|k| female.at[k] - male.at[k]);
    let offset = (0..3).map(|k| apart[k] * along[k]).sum::<i32>();
    let coaxial = (0..3).all(|k| apart[k] == offset * along[k]);
    let (fx, fy, fz) = female.axis.unit();
    coaxial
        && [fx, fy, fz] == along.map(|unit| -unit)
        && Mate::new(male.shape, female.shape)
            .offsets()
            .contains(offset)
}

fn upright(orientation: Orientation) -> bool {
    orientation.apply((0, 1, 0)) == (0, 1, 0)
}

fn tipped(faces: &[RecordFace], orientation: Orientation) -> Vec<Posed<'_>> {
    faces
        .iter()
        .map(|face| {
            let [x, y, z] = face.origin;
            let (x, y, z) = orientation.apply((x, y, z));
            Posed {
                gender: face.gender,
                axis: orientation.axis(face.axis),
                at: [x, y, z],
                shape: &face.shape,
            }
        })
        .collect()
}

fn most_joins(held: &[Posed<'_>], target: &[Posed<'_>]) -> usize {
    let mut most = 0;
    for anchor in held {
        for onto in target {
            if anchor.gender == onto.gender || anchor.axis != onto.axis.opposite() {
                continue;
            }
            let joins = held
                .iter()
                .filter(|own| {
                    let moved = Posed {
                        at: [0, 1, 2].map(|k| own.at[k] + onto.at[k] - anchor.at[k]),
                        ..**own
                    };
                    target.iter().any(|placed| meets(&moved, placed))
                })
                .count();
            most = most.max(joins);
        }
    }
    most
}

#[test]
fn a_held_part_tips_to_the_orientation_that_takes_the_most_connectors() {
    let shapes = shapes();
    let mut deep = 0;
    let mut kept_upright = 0;
    let mut none = 0;
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let held = any_part(&mut random, &shapes);
        let onto = any_part(&mut random, &shapes);
        let mut world = World::default();
        world.load_part(HELD, &held).unwrap();
        world.load_part(ONTO, &onto).unwrap();
        world
            .place(OTHER, HELD, LatticePose::new(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        let mut placed = Vec::new();
        for query in 0..QUERIES {
            if query > 0 {
                world.unplace(TARGET).unwrap();
            }
            let pose = LatticePose::new(
                random.among(&[-20, 0, 40]),
                random.among(&[-20, 0, 40]),
                random.among(&[0, 1]),
                random.among(&QuarterTurn::ALL),
            );
            world.place(TARGET, ONTO, pose).unwrap();
            let near = Region {
                min: [random.among(&[-20_000, -20_000, 160]); 3],
                max: [random.among(&[20_000, 20_000, 640]); 3],
            };
            let target: Vec<Posed<'_>> = onto
                .iter()
                .map(|face| {
                    let [x, y, z] = face.origin;
                    let turns = pose.turn.index();
                    let (x, z) = (0..turns).fold((x, z), |(x, z), _| (z, -x));
                    Posed {
                        gender: face.gender,
                        axis: face.axis.turned(pose.turn),
                        at: [
                            x + pose.x * SIXTEENTHS_PER_LDU,
                            y + pose.y_plates * PLATE_SIXTEENTHS,
                            z + pose.z * SIXTEENTHS_PER_LDU,
                        ],
                        shape: &face.shape,
                    }
                })
                .filter(|face| (0..3).all(|k| (near.min[k]..=near.max[k]).contains(&face.at[k])))
                .collect();
            let tip = world.tip_held(HELD, TARGET, near, &mut placed).unwrap();
            let joins = Orientation::ALL
                .map(|orientation| most_joins(&tipped(&held, orientation), &target));
            let most = joins.into_iter().max().unwrap_or(0);
            let Some(Tip {
                orientation,
                joins: found,
            }) = tip
            else {
                assert_eq!(most, 0, "scene {seed}");
                none += 1;
                continue;
            };
            assert_eq!(found as usize, most, "scene {seed}");
            let best: Vec<Orientation> = Orientation::ALL
                .into_iter()
                .zip(joins)
                .filter(|&(_, joins)| joins == most)
                .map(|(orientation, _)| orientation)
                .collect();
            let stays = best.iter().any(|&other| upright(other));
            assert!(best.contains(&orientation), "scene {seed}");
            assert_eq!(upright(orientation), stays, "scene {seed}");
            deep += usize::from(most > 1);
            kept_upright += usize::from(stays);
        }
    }
    assert!(
        deep > 100 && kept_upright > 100 && none > 10,
        "{deep} {kept_upright} {none}"
    );
}
