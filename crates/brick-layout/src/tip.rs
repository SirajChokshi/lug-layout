mod fits;
mod matching;
mod runs;

use std::cmp::Reverse;
use std::collections::BinaryHeap;

use crate::axis::Axis;
use crate::face::{Face, Gender};
use crate::ids::{PartKey, PlacementId};
use crate::orientation::Orientation;
use crate::placed::{PlacedFace, Region};
use crate::shapes::ShapeSet;
use crate::world::{World, WorldError};
use fits::Fits;
use matching::{Matching, Row, Tally};
use runs::{gcd, reach, spacing, Runs, Side, Socket, DIMENSIONS};

const SIDES: usize = 2 * Axis::ALL.len();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tip {
    pub orientation: Orientation,
    pub joins: u32,
}

struct Tried {
    tip: Tip,
    behind: usize,
}

impl Tried {
    fn rank(&self) -> impl Ord {
        let Tip { orientation, joins } = self.tip;
        (
            joins,
            upright(orientation),
            Reverse((self.behind, orientation)),
        )
    }

    fn wins(&self, best: &Option<Tried>) -> bool {
        self.tip.joins > 0 && best.as_ref().is_none_or(|best| self.rank() > best.rank())
    }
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
    let corner: [i32; DIMENSIONS] = std::array::from_fn(|along| reach(&turned, along)[0]);
    for socket in &mut turned {
        socket.at = std::array::from_fn(|along| socket.at[along] - corner[along]);
    }
    turned
}

fn depths(sockets: &[Socket]) -> [Vec<i32>; DIMENSIONS] {
    std::array::from_fn(|along| {
        let mut depths: Vec<i32> = sockets.iter().map(|socket| socket.at[along]).collect();
        depths.sort_unstable();
        depths
    })
}

fn upright(orientation: Orientation) -> bool {
    orientation.axis(Axis::PosY) == Axis::PosY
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

struct Lines {
    low: i32,
    high: i32,
    pitch: i32,
    runs: Runs,
}

fn best_tip(shapes: &ShapeSet, held: &[Face], placed: &[PlacedFace]) -> (Option<Tip>, usize) {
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
    let held_runs: [Runs; DIMENSIONS] = std::array::from_fn(|along| Runs::of(&held, along, 0, 1));
    let stacked = held_runs.iter().map(Runs::longest_line).max().unwrap_or(0);
    let held_spacing = (0..DIMENSIONS).fold(0, |all, along| gcd(all, spacing(&held, along)));
    let lines: [Lines; DIMENSIONS] = std::array::from_fn(|along| {
        let [low, high] = reach(&placed, along);
        let pitch = gcd(held_spacing, spacing(&placed, along)).max(1);
        let runs = Runs::of(&placed, along, low, pitch);
        Lines {
            low,
            high,
            pitch,
            runs,
        }
    });
    let mut counted: Vec<Runs> = Vec::new();
    let mut rows_counted = 0;
    let mut best: Option<Tried> = None;
    let mut orientations: BinaryHeap<(u32, bool, Reverse<Orientation>)> = Orientation::ALL
        .into_iter()
        .map(|orientation| {
            let most = ceiling(orientation, &held_sides, &placed_sides, stacked);
            (most, upright(orientation), Reverse(orientation))
        })
        .collect();
    while let Some((most, _, Reverse(orientation))) = orientations.pop() {
        let hoped = |joins: u32, behind: usize| Tried {
            tip: Tip { orientation, joins },
            behind,
        };
        if !hoped(most, 0).wins(&best) {
            continue;
        }
        let along = (0..DIMENSIONS)
            .map(|along| {
                let world = orientation.axis(Axis::ALL[2 * along]).dimension();
                (
                    held_runs[along].runs.len() * lines[world].runs.runs.len(),
                    world,
                )
            })
            .min()
            .map_or(0, |(_, world)| world);
        let Lines {
            low,
            high,
            pitch,
            ref runs,
        } = lines[along];
        let turned = turned(orientation, &held);
        let [_, last] = reach(&turned, along);
        let held_runs = Runs::of(&turned, along, last, -pitch);
        let tied = best.as_ref().map_or(0, |best| best.tip.joins);
        if !hoped(tied, 0).wins(&best) && counted.iter().any(|runs| runs.same_sockets(&held_runs)) {
            continue;
        }
        let depths = depths(&turned);
        let matching = Matching {
            fits: &fits,
            held: &held_runs,
            placed: runs,
            against: &placed,
            depths: &depths,
            pitch,
            first: low - last,
            last,
        };
        let mut tally = Tally::over(((high - low + last) / pitch) as usize + 1);
        let mut rows: BinaryHeap<Row> = matching
            .rows()
            .filter(|&(most, Reverse(behind), _)| hoped(most, behind).wins(&best))
            .collect();
        while let Some((most, Reverse(behind), origin)) = rows.pop() {
            if !hoped(most, behind).wins(&best) {
                break;
            }
            rows_counted += 1;
            let joins = matching.count(origin, &mut tally);
            if !hoped(joins, behind).wins(&best) {
                continue;
            }
            let tried = hoped(joins, matching.fewest_behind(origin, &tally, joins));
            if tried.wins(&best) {
                best = Some(tried);
            }
        }
        counted.push(held_runs);
    }
    (best.map(|tried| tried.tip), rows_counted)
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

    fn tip_search(
        &self,
        part: PartKey,
        onto: PlacementId,
        near: Region,
        placed: &mut Vec<PlacedFace>,
    ) -> Result<(Option<Tip>, usize), WorldError> {
        let faces = self.part_faces(part)?;
        self.connectors().in_region(&near, placed);
        placed.retain(|face| face.placement == onto);
        Ok(best_tip(self.shapes(), faces, placed))
    }

    pub fn tip_held(
        &self,
        part: PartKey,
        onto: PlacementId,
        near: Region,
        placed: &mut Vec<PlacedFace>,
    ) -> Result<Option<Tip>, WorldError> {
        let (tip, _) = self.tip_search(part, onto, near, placed)?;
        Ok(tip)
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
    fn a_bar_of_over_a_million_holes_takes_every_stud_after_counting_two_rows_of_meeting_points() {
        let holes: Vec<RecordFace> = (0..(1 << 22) / 3 + 1)
            .map(|n| {
                face(
                    n as u32,
                    Gender::Female,
                    Axis::NegY,
                    [n * 20, 0, 0],
                    round(0, 8.0),
                )
            })
            .collect();
        let mut world = world();
        world.load_part(PartKey(11), &holes).expect("the bar loads");
        assert_eq!(world.built_studs_up(PartKey(11)), Ok(false));
        let (tip, rows_counted) = world
            .tip_search(PartKey(11), STAND_PLACED, around_stand(), &mut Vec::new())
            .expect("the bar is loaded");
        let tip = tip.expect("the bar tips onto the stand");
        assert_eq!(
            (tip.joins, tip.orientation.axis(Axis::NegY)),
            (3, Axis::NegZ)
        );
        assert_eq!(rows_counted, 2);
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

    fn mates(shapes: &ShapeSet, face: &Face, at: [i32; 3], axis: Axis, other: &PlacedFace) -> bool {
        let ours = FacePose {
            sixteenths: at,
            direction: axis.code(),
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
    }

    fn joins_and_behind(
        shapes: &ShapeSet,
        held: &[(&Face, [i32; 3], Axis)],
        origin: [i32; 3],
        placed: &[PlacedFace],
    ) -> Option<(u32, usize)> {
        let at = |turned: [i32; 3]| std::array::from_fn(|along| origin[along] + turned[along]);
        let mated: Vec<&PlacedFace> = held
            .iter()
            .filter_map(|&(face, turned, axis)| {
                placed
                    .iter()
                    .find(|other| mates(shapes, face, at(turned), axis, other))
            })
            .collect();
        let against = mated.first()?;
        let (x, y, z) = against.axis.unit();
        let behind = held
            .iter()
            .map(|&(_, turned, _)| at(turned))
            .filter(|at: &[i32; 3]| {
                let from: [i32; 3] = std::array::from_fn(|along| at[along] - against.origin[along]);
                from[0] * x + from[1] * y + from[2] * z < 0
            })
            .count();
        Some((mated.len() as u32, behind))
    }

    #[test]
    fn answers_as_ranking_every_way_two_opposed_connectors_can_meet_would() {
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
            let every_way = Orientation::ALL.into_iter().flat_map(|orientation| {
                let turned: Vec<_> = faces
                    .iter()
                    .map(|face| {
                        let at: [i32; 3] = orientation.apply(face.origin.into()).into();
                        (face, at, orientation.axis(face.axis))
                    })
                    .collect();
                let mut ways = Vec::new();
                for &(face, at, axis) in &turned {
                    for other in &placed {
                        if face.gender != other.gender && axis == other.axis.opposite() {
                            let origin =
                                std::array::from_fn(|along| other.origin[along] - at[along]);
                            ways.extend(joins_and_behind(world.shapes(), &turned, origin, &placed));
                        }
                    }
                }
                ways.into_iter().map(move |(joins, behind)| {
                    let upright = orientation.axis(Axis::PosY) == Axis::PosY;
                    let tip = Tip { orientation, joins };
                    (
                        (joins, upright, Reverse((behind, orientation.index()))),
                        tip,
                    )
                })
            });
            let best = every_way.max_by_key(|&(rank, _)| rank).map(|(_, tip)| tip);
            tipped += u32::from(best.is_some_and(|tip| tip.orientation.quarter_turn().is_none()));
            assert_eq!(found, best, "case {case}");
        }
        assert!(tipped > 0);
    }
}
