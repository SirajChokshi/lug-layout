use brick_connect::{axial_offset, FacePose, Mate};
use rustc_hash::FxHashMap;

use crate::axis::Axis;
use crate::face::{Face, Gender};
use crate::ids::{PartKey, PlacementId};
use crate::orientation::Orientation;
use crate::placed::{PlacedFace, Region};
use crate::shapes::ShapeSet;
use crate::world::{World, WorldError};

const MOST_FACE_PAIRS: usize = 1 << 22;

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

struct Tried {
    tip: Tip,
    upright: bool,
    behind: usize,
}

impl Tried {
    fn beats(&self, held: &Tried) -> bool {
        (self.tip.joins, self.upright, held.behind) > (held.tip.joins, held.upright, self.behind)
    }
}

fn behind(
    faces: &[Face],
    orientation: Orientation,
    origin: [i32; 3],
    against: &PlacedFace,
) -> usize {
    let (x, y, z) = against.axis.unit();
    faces
        .iter()
        .filter(|face| {
            let (at, _) = tipped(orientation, face, origin);
            let from = [0, 1, 2].map(|k| at[k] - against.origin[k]);
            from[0] * x + from[1] * y + from[2] * z < 0
        })
        .count()
}

impl World {
    pub fn built_studs_up(&self, part: PartKey) -> Result<bool, WorldError> {
        let faces = self.part_faces(part)?;
        let shapes = self.shapes();
        let lowest_stud_up = faces
            .iter()
            .filter(|face| {
                face.gender == Gender::Male
                    && face.axis == Axis::PosY
                    && shapes.get(face.shape).is_some_and(|shape| !shape.slides())
            })
            .map(|face| face.origin[1])
            .min();
        let Some(lowest_stud_up) = lowest_stud_up else {
            return Ok(false);
        };
        let socket_down = faces
            .iter()
            .any(|face| face.gender == Gender::Female && face.axis == Axis::NegY);
        let nothing_under_its_studs = faces.iter().all(|face| face.origin[1] >= lowest_stud_up);
        Ok(socket_down || nothing_under_its_studs)
    }

    pub fn tip_held(
        &self,
        part: PartKey,
        onto: PlacementId,
        near: Region,
        placed: &mut Vec<PlacedFace>,
    ) -> Result<Option<Tip>, WorldError> {
        let faces = self.part_faces(part)?;
        let shapes = self.shapes();
        self.connectors().in_region(&near, placed);
        placed.retain(|face| face.placement == onto);
        if faces.len().saturating_mul(placed.len()) > MOST_FACE_PAIRS {
            return Ok(None);
        }
        let mut lines: FxHashMap<Line, Vec<usize>> = FxHashMap::default();
        for (index, face) in placed.iter().enumerate() {
            lines
                .entry(line_of(face.origin, face.axis))
                .or_default()
                .push(index);
        }
        let mut origins: Vec<[i32; 3]> = Vec::new();
        let mut best: Option<Tried> = None;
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
            if origins.len().saturating_mul(faces.len()) > MOST_FACE_PAIRS {
                continue;
            }
            let upright = orientation.axis(Axis::PosY) == Axis::PosY;
            for &origin in &origins {
                let mut joins = 0;
                let mut against: Option<&PlacedFace> = None;
                for face in faces {
                    let (at, axis) = tipped(orientation, face, origin);
                    let mated = lines.get(&line_of(at, axis)).and_then(|on_line| {
                        on_line
                            .iter()
                            .map(|&index| &placed[index])
                            .find(|target| mates(shapes, (face.gender, at, axis, face), target))
                    });
                    if mated.is_some() {
                        joins += 1;
                        against = against.or(mated);
                    }
                }
                let Some(against) = against else {
                    continue;
                };
                if best.as_ref().is_some_and(|tried| joins < tried.tip.joins) {
                    continue;
                }
                let tried = Tried {
                    tip: Tip { orientation, joins },
                    upright,
                    behind: behind(faces, orientation, origin, against),
                };
                if best.as_ref().is_none_or(|held| tried.beats(held)) {
                    best = Some(tried);
                }
            }
        }
        Ok(best.map(|tried| tried.tip))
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

    fn built(own: Vec<RecordFace>, more: Vec<RecordFace>) -> Vec<RecordFace> {
        own.into_iter()
            .chain(more)
            .enumerate()
            .map(|(n, face)| RecordFace {
                connector: ConnectorId(n as u32),
                ..face
            })
            .collect()
    }

    fn held(faces: &[RecordFace]) -> (bool, Option<(u32, bool)>) {
        let mut world = world();
        world
            .load_part(PartKey(11), faces)
            .expect("the model loads");
        let tip = world
            .tip_held(PartKey(11), STAND_PLACED, around_stand(), &mut Vec::new())
            .expect("the model is loaded")
            .map(|tip| (tip.joins, tip.orientation.axis(Axis::PosY) == Axis::PosY));
        let studs_up = world
            .built_studs_up(PartKey(11))
            .expect("the model is loaded");
        (studs_up, tip)
    }

    #[test]
    fn a_mast_built_with_a_lamp_and_a_pin_is_not_built_studs_up_and_tips_like_the_bare_mast() {
        let lamp = face(
            0,
            Gender::Male,
            Axis::PosX,
            [170, -4, 0],
            round(CAP_ROOT, 4.0),
        );
        let pin_up = face(
            0,
            Gender::Male,
            Axis::PosY,
            [150, 0, 0],
            SnapShape::new(
                0,
                true,
                None,
                &[FaceSection {
                    code: ROUND,
                    size: 6.0,
                    length: 20.0,
                }],
            )
            .expect("a pin"),
        );
        let mast_with_lamp = built(mast(), vec![lamp, pin_up]);
        assert_eq!(held(&mast_with_lamp), (false, Some((3, false))));
    }

    #[test]
    fn a_mast_with_a_fixed_stud_on_top_is_built_studs_up() {
        let stud_up = face(0, Gender::Male, Axis::PosY, [0, 0, 0], round(CAP_ROOT, 4.0));
        let tower = built(mast(), vec![stud_up]);
        assert_eq!(held(&tower), (true, Some((3, false))));
    }

    fn edge_hole(n: u32, axis: Axis, z: i32) -> RecordFace {
        face(
            n,
            Gender::Female,
            axis,
            [310 * LDU, 14 * LDU, z],
            round(0, 8.0),
        )
    }

    #[test]
    fn a_module_on_a_baseplate_whose_lowest_connectors_are_its_studs_is_built_studs_up() {
        let studs = (0..4_i32).flat_map(|row| {
            (0..4_i32).map(move |column| {
                face(
                    0,
                    Gender::Male,
                    Axis::PosY,
                    [column * 20 * LDU, 0, row * 20 * LDU],
                    round(CAP_ROOT, 4.0),
                )
            })
        });
        let holes = [-40 * LDU, 40 * LDU]
            .into_iter()
            .flat_map(|z| [edge_hole(0, Axis::PosX, z), edge_hole(0, Axis::NegX, z)]);
        let module = built(studs.collect(), holes.collect());
        let (studs_up, _) = held(&module);
        assert!(studs_up);
    }

    #[test]
    fn a_part_lying_under_a_stud_that_faces_up_is_not_built_studs_up() {
        let stud_on_top = face(
            0,
            Gender::Male,
            Axis::PosY,
            [0, 20 * LDU, 0],
            round(CAP_ROOT, 4.0),
        );
        let lying = [edge_hole(0, Axis::PosX, 0), edge_hole(0, Axis::NegX, 0)];
        let (studs_up, _) = held(&built(lying.to_vec(), vec![stud_on_top]));
        assert!(!studs_up);
    }

    #[test]
    fn a_model_with_more_face_pairs_than_a_hover_can_try_keeps_upright() {
        let holes: Vec<RecordFace> = (0..(MOST_FACE_PAIRS / 3 + 1))
            .map(|n| {
                face(
                    n as u32,
                    Gender::Female,
                    Axis::NegY,
                    [n as i32 * 20, 0, 0],
                    round(0, 8.0),
                )
            })
            .collect();
        assert_eq!(held(&holes), (false, None));
    }

    #[test]
    fn a_mast_with_a_lamp_on_one_side_turns_that_side_away_from_the_stand() {
        let lamp = |axis: Axis, y: i32| {
            let lamp = face(0, Gender::Female, axis, [150, y, 0], round(CAP_ROOT, 4.0));
            built(mast(), vec![lamp])
        };
        for (faces, side) in [
            (lamp(Axis::NegY, -16), Axis::NegY),
            (lamp(Axis::PosY, 8), Axis::PosY),
        ] {
            let mut world = world();
            world
                .load_part(PartKey(11), &faces)
                .expect("the mast loads");
            let tip = world
                .tip_held(PartKey(11), STAND_PLACED, around_stand(), &mut Vec::new())
                .expect("the mast is loaded")
                .expect("the mast tips onto the stand");
            assert_eq!((tip.joins, tip.orientation.axis(side)), (3, Axis::PosZ));
        }
    }
}
