use brick_connect::{axial_offset, FacePose, Mate};
use rustc_hash::FxHashMap;

use crate::axis::Axis;
use crate::face::{Face, Gender};
use crate::ids::{PartKey, PlacementId};
use crate::orientation::Orientation;
use crate::placed::{PlacedFace, Region};
use crate::shapes::ShapeSet;
use crate::world::{World, WorldError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tip {
    pub orientation: Orientation,
    pub joins: u32,
}

fn tipped(orientation: Orientation, face: &Face, origin: [i32; 3]) -> ([i32; 3], Axis) {
    let (x, y, z) = orientation.apply((face.origin[0], face.origin[1], face.origin[2]));
    (
        [origin[0] + x, origin[1] + y, origin[2] + z],
        orientation.axis(face.axis),
    )
}

fn mates(shapes: &ShapeSet, held: (Gender, [i32; 3], Axis, &Face), placed: &PlacedFace) -> bool {
    let (gender, at, axis, face) = held;
    if gender == placed.gender || axis != placed.axis.opposite() {
        return false;
    }
    let (Some(held_shape), Some(placed_shape)) = (shapes.get(face.shape), shapes.get(placed.shape))
    else {
        return false;
    };
    let held_pose = FacePose {
        sixteenths: at,
        direction: axis.code(),
    };
    let placed_pose = FacePose {
        sixteenths: placed.origin,
        direction: placed.axis.code(),
    };
    let (male, female, male_pose, female_pose) = match gender {
        Gender::Male => (held_shape, placed_shape, held_pose, placed_pose),
        Gender::Female => (placed_shape, held_shape, placed_pose, held_pose),
    };
    axial_offset(male_pose, female_pose)
        .and_then(|offset| i32::try_from(offset).ok())
        .is_some_and(|offset| Mate::new(male, female).offsets().contains(offset))
}

type Line = (u8, i32, i32);

fn line_of(at: [i32; 3], axis: Axis) -> Line {
    match axis.unit() {
        (0, 0, _) => (2, at[0], at[1]),
        (0, _, _) => (1, at[0], at[2]),
        _ => (0, at[1], at[2]),
    }
}

impl World {
    pub fn tip_held(
        &self,
        part: PartKey,
        onto: PlacementId,
        near: Region,
        placed: &mut Vec<PlacedFace>,
    ) -> Result<Option<Tip>, WorldError> {
        let faces = self.part_faces(part)?;
        self.connectors().in_region(&near, placed);
        placed.retain(|face| face.placement == onto);
        let shapes = self.shapes();
        let mut lines: FxHashMap<Line, Vec<usize>> = FxHashMap::default();
        for (index, face) in placed.iter().enumerate() {
            lines
                .entry(line_of(face.origin, face.axis))
                .or_default()
                .push(index);
        }
        let mut origins: Vec<[i32; 3]> = Vec::new();
        let mut best: Option<Tip> = None;
        for orientation in Orientation::ALL {
            origins.clear();
            for anchor in faces {
                let (turned, axis) = tipped(orientation, anchor, [0; 3]);
                for target in placed.iter() {
                    if anchor.gender != target.gender && axis == target.axis.opposite() {
                        origins.push([0, 1, 2].map(|k| target.origin[k] - turned[k]));
                    }
                }
            }
            origins.sort_unstable();
            origins.dedup();
            let upright = orientation.axis(Axis::PosY) == Axis::PosY;
            for &origin in &origins {
                let joins = faces
                    .iter()
                    .filter(|face| {
                        let (at, axis) = tipped(orientation, face, origin);
                        lines.get(&line_of(at, axis)).is_some_and(|on_line| {
                            on_line.iter().any(|&index| {
                                mates(shapes, (face.gender, at, axis, face), &placed[index])
                            })
                        })
                    })
                    .count();
                let joins = u32::try_from(joins).unwrap_or(u32::MAX);
                let beats = best.map_or(joins > 0, |tip| {
                    joins > tip.joins
                        || (joins == tip.joins
                            && upright
                            && tip.orientation.axis(Axis::PosY) != Axis::PosY)
                });
                if beats {
                    best = Some(Tip { orientation, joins });
                }
            }
        }
        Ok(best)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::RecordFace;
    use crate::ids::ConnectorId;
    use crate::pose::LatticePose;
    use crate::turn::QuarterTurn;
    use crate::units::SIXTEENTHS_PER_LDU;
    use brick_connect::{FaceSection, SnapShape, CAP_ROOT, ROUND};

    const LDU: i32 = SIXTEENTHS_PER_LDU;
    const MAST: PartKey = PartKey(1);
    const STAND: PartKey = PartKey(2);
    const STAND_PLACED: PlacementId = PlacementId(7);

    fn round(caps: u8, length: f64) -> SnapShape {
        SnapShape::new(
            caps,
            false,
            None,
            &[FaceSection {
                code: ROUND,
                size: 6.0,
                length,
            }],
        )
        .expect("a round section")
    }

    fn face(
        connector: u32,
        gender: Gender,
        axis: Axis,
        origin: [i32; 3],
        shape: SnapShape,
    ) -> RecordFace {
        RecordFace {
            connector: ConnectorId(connector),
            gender,
            axis,
            origin: origin.map(|ldu| ldu * LDU),
            shape,
        }
    }

    fn mast() -> Vec<RecordFace> {
        (0..16_u32)
            .flat_map(|hole| {
                let x = -150 + 20 * hole as i32;
                [
                    face(
                        2 * hole,
                        Gender::Female,
                        Axis::NegY,
                        [x, -8, 0],
                        round(0, 8.0),
                    ),
                    face(
                        2 * hole + 1,
                        Gender::Female,
                        Axis::PosY,
                        [x, 0, 0],
                        round(0, 8.0),
                    ),
                ]
            })
            .collect()
    }

    fn stand() -> Vec<RecordFace> {
        [14, 34, 54]
            .into_iter()
            .enumerate()
            .map(|(n, y): (usize, i32)| {
                face(
                    n as u32,
                    Gender::Male,
                    Axis::PosZ,
                    [0, y, -4],
                    round(CAP_ROOT, 4.0),
                )
            })
            .collect()
    }

    fn world() -> World {
        let mut world = World::default();
        world.load_part(MAST, &mast()).expect("the mast loads");
        world.load_part(STAND, &stand()).expect("the stand loads");
        world
            .place(
                STAND_PLACED,
                STAND,
                LatticePose::new(0, 0, 0, QuarterTurn::R0),
            )
            .expect("the stand is placed");
        world
    }

    fn around_stand() -> Region {
        Region {
            min: [-40 * LDU, -40 * LDU, -40 * LDU],
            max: [40 * LDU, 120 * LDU, 40 * LDU],
        }
    }

    #[test]
    fn a_bar_of_holes_tips_upright_onto_a_stand_s_side_studs_and_takes_every_one() {
        let world = world();
        let tip = world
            .tip_held(MAST, STAND_PLACED, around_stand(), &mut Vec::new())
            .expect("the mast is loaded")
            .expect("the mast tips onto the stand");
        assert_eq!(tip.joins, 3);
        assert!(matches!(
            tip.orientation.axis(Axis::PosY),
            Axis::PosZ | Axis::NegZ
        ));
        assert!(matches!(
            tip.orientation.axis(Axis::PosX),
            Axis::PosY | Axis::NegY
        ));

        let mut world = world;
        let studs = [
            face(0, Gender::Male, Axis::PosY, [0, 0, 0], round(CAP_ROOT, 4.0)),
            face(
                1,
                Gender::Male,
                Axis::PosY,
                [40, 0, 0],
                round(CAP_ROOT, 4.0),
            ),
        ];
        let hole_and_stud = [
            face(0, Gender::Female, Axis::NegY, [0, 0, 0], round(0, 8.0)),
            face(
                1,
                Gender::Male,
                Axis::NegY,
                [40, 0, 0],
                round(CAP_ROOT, 4.0),
            ),
        ];
        world.load_part(PartKey(8), &studs).expect("two studs load");
        world
            .load_part(PartKey(9), &hole_and_stud)
            .expect("a hole and a stud load");
        world
            .place(
                PlacementId(10),
                PartKey(8),
                LatticePose::new(2000, 0, 0, QuarterTurn::R0),
            )
            .expect("the studs are placed");
        let around_studs = Region {
            min: [1900 * LDU, -100 * LDU, -100 * LDU],
            max: [2200 * LDU, 100 * LDU, 100 * LDU],
        };
        let one = world
            .tip_held(PartKey(9), PlacementId(10), around_studs, &mut Vec::new())
            .expect("the hole and stud are loaded")
            .expect("the hole takes a stud");
        assert_eq!(one.joins, 1);
    }

    #[test]
    fn a_part_that_mates_as_well_upright_keeps_upright() {
        let mut world = world();
        let plate = [face(
            0,
            Gender::Male,
            Axis::PosY,
            [0, 0, 0],
            round(CAP_ROOT, 4.0),
        )];
        world
            .load_part(PartKey(4), &plate)
            .expect("the plate loads");
        world
            .place(
                PlacementId(8),
                PartKey(4),
                LatticePose::new(400, 0, 0, QuarterTurn::R0),
            )
            .expect("the plate is placed");
        let near = Region {
            min: [360 * LDU, -40 * LDU, -40 * LDU],
            max: [440 * LDU, 40 * LDU, 40 * LDU],
        };
        let tip = world
            .tip_held(MAST, PlacementId(8), near, &mut Vec::new())
            .expect("the mast is loaded")
            .expect("the mast's holes take the plate's stud");
        assert_eq!(tip.orientation.axis(Axis::PosY), Axis::PosY);

        let spun = Orientation::ALL
            .into_iter()
            .find(|o| o.axis(Axis::PosY) == Axis::PosY && o.axis(Axis::PosX) == Axis::PosZ)
            .expect("a quarter spin about up");
        let tipped = Orientation::ALL
            .into_iter()
            .find(|o| o.axis(Axis::PosY) != Axis::PosY && o.index() < spun.index())
            .expect("a tipped orientation before the spin");
        let holes = [[0, 0, 0], [20, 0, 0]];
        let bar: Vec<RecordFace> = holes
            .iter()
            .enumerate()
            .map(|(n, &at)| face(n as u32, Gender::Female, Axis::NegY, at, round(0, 8.0)))
            .collect();
        let studs_for = |orientation: Orientation, offset: [i32; 3], first: u32| {
            holes.iter().enumerate().map(move |(n, &[x, y, z])| {
                let (tx, ty, tz) = orientation.apply((x, y, z));
                face(
                    first + n as u32,
                    Gender::Male,
                    orientation.axis(Axis::NegY).opposite(),
                    [tx + offset[0], ty + offset[1], tz + offset[2]],
                    round(CAP_ROOT, 4.0),
                )
            })
        };
        let block: Vec<RecordFace> = studs_for(spun, [0, 0, 0], 0)
            .chain(studs_for(tipped, [200, 0, 0], 2))
            .collect();
        world.load_part(PartKey(5), &bar).expect("the bar loads");
        world
            .load_part(PartKey(6), &block)
            .expect("the block loads");
        world
            .place(
                PlacementId(9),
                PartKey(6),
                LatticePose::new(1000, 0, 0, QuarterTurn::R0),
            )
            .expect("the block is placed");
        let around_block = Region {
            min: [900 * LDU, -100 * LDU, -100 * LDU],
            max: [1300 * LDU, 100 * LDU, 100 * LDU],
        };
        let tie = world
            .tip_held(PartKey(5), PlacementId(9), around_block, &mut Vec::new())
            .expect("the bar is loaded")
            .expect("the bar takes two studs either way");
        assert_eq!(tie.joins, 2);
        assert_eq!(tie.orientation, spun);
    }

    #[test]
    fn nothing_tips_onto_a_placement_the_held_part_has_no_mating_connector_for() {
        let mut world = world();
        world
            .load_part(
                PartKey(3),
                &[face(
                    0,
                    Gender::Male,
                    Axis::PosY,
                    [0, 0, 0],
                    round(CAP_ROOT, 4.0),
                )],
            )
            .expect("a stud loads");
        assert_eq!(
            world
                .tip_held(PartKey(3), STAND_PLACED, around_stand(), &mut Vec::new())
                .expect("the stud is loaded"),
            None
        );
        world
            .load_part(
                PartKey(7),
                &[face(
                    0,
                    Gender::Female,
                    Axis::NegZ,
                    [0, 0, 0],
                    SnapShape::new(
                        0,
                        false,
                        None,
                        &[FaceSection {
                            code: ROUND,
                            size: 2.0,
                            length: 8.0,
                        }],
                    )
                    .expect("a narrow hole"),
                )],
            )
            .expect("a narrow hole loads");
        assert_eq!(
            world
                .tip_held(PartKey(7), STAND_PLACED, around_stand(), &mut Vec::new())
                .expect("the narrow hole is loaded"),
            None
        );
    }
}
