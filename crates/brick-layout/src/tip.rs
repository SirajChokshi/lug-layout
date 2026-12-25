mod fits;
mod matching;
mod runs;

use crate::axis::Axis;
use crate::face::Face;
use crate::ids::{PartKey, PlacementId};
use crate::orientation::Orientation;
use crate::placed::{PlacedFace, Region};
use crate::shapes::ShapeSet;
use crate::world::{World, WorldError};
use fits::Fits;
use matching::Matching;
use runs::{gcd, most_on_a_line, reach, spacing, Runs, Side, Socket, DIMENSIONS};

const SIDES: usize = 2 * Axis::ALL.len();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tip {
    pub orientation: Orientation,
    pub joins: u32,
}

fn per_side(sockets: &[Socket]) -> [usize; SIDES] {
    let mut counts = [0; SIDES];
    for socket in sockets {
        counts[socket.side.index()] += 1;
    }
    counts
}

fn turned(orientation: Orientation, sockets: &[Socket]) -> Vec<Socket> {
    let mut turned: Vec<Socket> = sockets
        .iter()
        .map(|socket| {
            let [x, y, z] = socket.at;
            Socket {
                side: socket.side.turned(orientation),
                at: orientation.apply((x, y, z)).into(),
                shape: socket.shape,
            }
        })
        .collect();
    let corner: [i32; DIMENSIONS] = std::array::from_fn(|dimension| reach(&turned, dimension)[0]);
    for socket in &mut turned {
        socket.at = std::array::from_fn(|dimension| socket.at[dimension] - corner[dimension]);
    }
    turned
}

fn upright_first() -> impl Iterator<Item = Orientation> {
    let (upright, tipped): (Vec<_>, Vec<_>) = Orientation::ALL
        .into_iter()
        .partition(|orientation| orientation.quarter_turn().is_some());
    upright.into_iter().chain(tipped)
}

fn ceiling(
    orientation: Orientation,
    held: &[usize; SIDES],
    placed: &[usize; SIDES],
    stacked: usize,
) -> u32 {
    let joins: usize = Side::all()
        .map(|side| {
            let facing = side.turned(orientation).facing();
            held[side.index()].min(placed[facing.index()] * stacked)
        })
        .sum();
    joins as u32
}

fn best_tip(shapes: &ShapeSet, held: &[Face], placed: &[PlacedFace]) -> Option<Tip> {
    let fits = Fits::new(shapes, held, placed);
    let held: Vec<Socket> = held
        .iter()
        .map(|face| Socket {
            side: Side::of(face.gender, face.axis),
            at: face.origin,
            shape: fits.held(face.gender, face.shape),
        })
        .collect();
    let placed: Vec<Socket> = placed
        .iter()
        .map(|face| Socket {
            side: Side::of(face.gender, face.axis),
            at: face.origin,
            shape: fits.placed(face.gender, face.shape),
        })
        .collect();

    let (held_sides, placed_sides) = (per_side(&held), per_side(&placed));
    let stacked = most_on_a_line(&held);
    let rows: [usize; DIMENSIONS] =
        std::array::from_fn(|along| Runs::of(&held, along, |at| at).runs.len());
    let held_spacing = (0..DIMENSIONS).fold(0, |all, along| gcd(all, spacing(&held, along)));
    let mut placed_runs: [Option<(i32, Runs)>; DIMENSIONS] = [None, None, None];
    let mut tried: Vec<Runs> = Vec::new();
    let mut best: Option<Tip> = None;
    for orientation in upright_first() {
        let most = best.map_or(0, |tip| tip.joins);
        if ceiling(orientation, &held_sides, &placed_sides, stacked) <= most {
            continue;
        }
        let world = |along: usize| orientation.axis(Axis::ALL[2 * along]).dimension();
        let dimension = (0..DIMENSIONS)
            .map(|along| (rows[along], world(along)))
            .min()
            .map_or(0, |(_, dimension)| dimension);
        let [low, high] = reach(&placed, dimension);
        let (pitch, placed) = &*placed_runs[dimension].get_or_insert_with(|| {
            let pitch = gcd(held_spacing, spacing(&placed, dimension)).max(1);
            let runs = Runs::of(&placed, dimension, |at| (at - low) / pitch);
            (pitch, runs)
        });
        let turned = turned(orientation, &held);
        let [_, last] = reach(&turned, dimension);
        let held = Runs::of(&turned, dimension, |at| (last - at) / pitch);
        if tried.contains(&held) {
            continue;
        }
        let matching = Matching {
            fits: &fits,
            held: &held,
            placed,
            pitch: *pitch,
        };
        let cells = ((high - low + last) / pitch) as usize + 1;
        if let Some(joins) = matching.most_joins(most, cells) {
            best = Some(Tip { orientation, joins });
        }
        tried.push(held);
    }
    best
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
        Ok(best_tip(self.shapes(), faces, placed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::{Gender, RecordFace};
    use crate::ids::ConnectorId;
    use crate::pose::LatticePose;
    use crate::turn::QuarterTurn;
    use crate::units::SIXTEENTHS_PER_LDU;
    use brick_connect::{axial_offset, FacePose, FaceSection, Mate, SnapShape, CAP_ROOT, ROUND};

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

    struct Seeded(u64);

    impl Seeded {
        fn next(&mut self, below: u32) -> i32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 33) % u64::from(below)) as i32
        }

        fn faces(&mut self, most: u32) -> Vec<RecordFace> {
            let shapes = [
                round(0, 4.0),
                round(0, 8.0),
                round(CAP_ROOT, 4.0),
                round(CAP_ROOT, 6.0),
            ];
            let main = self.next(6);
            (0..1 + self.next(most) as u32)
                .map(|connector| {
                    let axis = if self.next(3) == 0 {
                        self.next(6)
                    } else {
                        main
                    };
                    face(
                        connector,
                        [Gender::Male, Gender::Female][self.next(2) as usize],
                        Axis::ALL[axis as usize],
                        [0; 3].map(|_| 2 * self.next(5)),
                        shapes[self.next(4) as usize].clone(),
                    )
                })
                .collect()
        }
    }

    fn joins_at(
        shapes: &ShapeSet,
        faces: &[Face],
        orientation: Orientation,
        origin: [i32; 3],
        placed: &[PlacedFace],
    ) -> usize {
        let mates = |face: &Face, other: &PlacedFace| {
            let (x, y, z) = orientation.apply(face.origin.into());
            let ours = FacePose {
                sixteenths: [origin[0] + x, origin[1] + y, origin[2] + z],
                direction: orientation.axis(face.axis).code(),
            };
            let theirs = FacePose {
                sixteenths: other.origin,
                direction: other.axis.code(),
            };
            let (male, female, shape, hole) = match (face.gender, other.gender) {
                (Gender::Male, Gender::Female) => (ours, theirs, face.shape, other.shape),
                (Gender::Female, Gender::Male) => (theirs, ours, other.shape, face.shape),
                _ => return false,
            };
            let mate = Mate::new(
                shapes.get(shape).expect("a loaded shape"),
                shapes.get(hole).expect("a loaded shape"),
            );
            axial_offset(male, female).is_some_and(|at| mate.offsets().contains(at as i32))
        };
        faces
            .iter()
            .filter(|face| placed.iter().any(|other| mates(face, other)))
            .count()
    }

    #[test]
    fn answers_as_trying_every_way_two_opposed_connectors_can_meet_would() {
        let mut random = Seeded(9);
        let mut tipped = 0;
        for case in 0..300 {
            let mut world = World::default();
            let held = random.faces(8);
            let onto = random.faces(16);
            world.load_part(MAST, &held).expect("the held part loads");
            world.load_part(STAND, &onto).expect("the model loads");
            world
                .place(
                    STAND_PLACED,
                    STAND,
                    LatticePose::new(0, 0, 0, QuarterTurn::R90),
                )
                .expect("the model is placed");
            let mut placed = Vec::new();
            let found = world
                .tip_held(MAST, STAND_PLACED, around_stand(), &mut placed)
                .expect("the held part is loaded");
            let faces = world.faces(MAST).expect("the held part is loaded");
            let mut best: Option<Tip> = None;
            for orientation in Orientation::ALL {
                for (face, other) in faces
                    .iter()
                    .flat_map(|face| placed.iter().map(move |other| (face, other)))
                {
                    if face.gender == other.gender
                        || orientation.axis(face.axis) != other.axis.opposite()
                    {
                        continue;
                    }
                    let (x, y, z) = orientation.apply(face.origin.into());
                    let origin = [
                        other.origin[0] - x,
                        other.origin[1] - y,
                        other.origin[2] - z,
                    ];
                    let joins = joins_at(world.shapes(), faces, orientation, origin, &placed);
                    let upright = |tip: Orientation| tip.axis(Axis::PosY) == Axis::PosY;
                    let better = best.map_or(joins > 0, |tip| {
                        joins > tip.joins as usize
                            || (joins == tip.joins as usize
                                && upright(orientation)
                                && !upright(tip.orientation))
                    });
                    if better {
                        best = Some(Tip {
                            orientation,
                            joins: joins as u32,
                        });
                    }
                }
            }
            tipped += u32::from(best.is_some_and(|tip| tip.orientation.quarter_turn().is_none()));
            assert_eq!(found, best, "case {case}");
        }
        assert!(tipped > 0);
    }
}
