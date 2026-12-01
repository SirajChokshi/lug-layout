use std::cmp::Ordering;
use std::collections::HashMap;

use brick_compile::connect::{FacePose, Gender, ShapeId, ShapeSet};

use crate::axis::Axis;
use crate::orientation::Orientation;
use crate::pose::LatticePose;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_SIXTEENTHS, STUD_LDU, STUD_SIXTEENTHS};

pub type Point = (i32, i32, i32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PartKey(pub [u8; 32]);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PlacementId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ConnectorId(pub u32);

pub type Join = (PlacementId, ConnectorId);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartFace {
    pub gender: Gender,
    pub origin: Point,
    pub axis: Axis,
    pub shape: ShapeId,
}

impl PartFace {
    pub fn pose(&self) -> FacePose {
        face_pose(self.axis, self.origin)
    }
}

pub fn face_pose(axis: Axis, at: Point) -> FacePose {
    FacePose {
        sixteenths: [at.0, at.1, at.2],
        direction: axis.code(),
    }
}

#[derive(Clone, Copy)]
pub struct PartFacts<'a> {
    pub faces: &'a [PartFace],
    pub shapes: &'a ShapeSet,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadRefusal {
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlacedConnector {
    pub placement: PlacementId,
    pub connector: ConnectorId,
    pub gender: Gender,
    pub axis: Axis,
    pub at: Point,
    pub shape: ShapeId,
}

impl PlacedConnector {
    pub fn along(&self) -> i32 {
        along(self.axis, self.at)
    }

    pub fn pose(&self) -> FacePose {
        face_pose(self.axis, self.at)
    }

    pub fn join(&self) -> Join {
        (self.placement, self.connector)
    }
}

type LineKey = (u8, i32, i32);

fn dimension(axis: Axis) -> u8 {
    axis.code() >> 1
}

pub fn along(axis: Axis, at: Point) -> i32 {
    match dimension(axis) {
        0 => at.0,
        1 => at.1,
        _ => at.2,
    }
}

fn line_key(axis: Axis, at: Point) -> LineKey {
    match dimension(axis) {
        0 => (0, at.1, at.2),
        1 => (1, at.2, at.0),
        _ => (2, at.0, at.1),
    }
}

#[derive(Debug, Default)]
pub struct PlacedConnectors {
    lines: HashMap<LineKey, Vec<PlacedConnector>>,
    placements: HashMap<PlacementId, Vec<LineKey>>,
}

impl PlacedConnectors {
    pub fn insert(&mut self, placement: PlacementId, faces: &[PartFace], pose: LatticePose) {
        let mut touched = Vec::with_capacity(faces.len());
        for (index, face) in (0u32..).zip(faces) {
            let axis = face.axis.turned(pose.turn);
            let at = pose.place(face.origin);
            let key = line_key(axis, at);
            self.lines.entry(key).or_default().push(PlacedConnector {
                placement,
                connector: ConnectorId(index),
                gender: face.gender,
                axis,
                at,
                shape: face.shape,
            });
            touched.push(key);
        }
        self.placements.entry(placement).or_default().extend(touched);
    }

    pub fn remove(&mut self, placement: PlacementId) {
        for key in self.placements.remove(&placement).unwrap_or_default() {
            if let Some(line) = self.lines.get_mut(&key) {
                line.retain(|placed| placed.placement != placement);
                if line.is_empty() {
                    self.lines.remove(&key);
                }
            }
        }
    }

    pub fn clear(&mut self) {
        self.lines.clear();
        self.placements.clear();
    }

    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub fn on_line(&self, axis: Axis, at: Point) -> &[PlacedConnector] {
        self.lines
            .get(&line_key(axis, at))
            .map_or(&[], Vec::as_slice)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HeldAt<'a> {
    pub placement: PlacementId,
    pub faces: &'a [PartFace],
    pub pose: LatticePose,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PartPose {
    pub orientation: Orientation,
    pub origin: Point,
}

impl PartPose {
    pub fn place(self, local: Point) -> Point {
        let (x, y, z) = self.orientation.apply(local);
        (x + self.origin.0, y + self.origin.1, z + self.origin.2)
    }

    pub fn lattice_frame(self) -> (LatticePose, PartPose) {
        let (x, y, z) = self.origin;
        let frame = LatticePose::new(
            x.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
            z.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
            y.div_euclid(PLATE_SIXTEENTHS),
            QuarterTurn::R0,
        );
        let (fx, fy, fz) = frame.origin_sixteenths();
        (
            frame,
            PartPose {
                orientation: self.orientation,
                origin: (x - fx, y - fy, z - fz),
            },
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Completion {
    pub part: PartKey,
    pub pose: PartPose,
    pub joins: [Join; 2],
    pub rank: [i32; 4],
}

impl Ord for Completion {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.rank, self.part, self.pose, self.joins).cmp(&(
            other.rank,
            other.part,
            other.pose,
            other.joins,
        ))
    }
}

impl PartialOrd for Completion {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Completions {
    pub found: Vec<Completion>,
    pub unmet: Vec<[Join; 2]>,
}

impl Completions {
    pub fn clear(&mut self) {
        self.found.clear();
        self.unmet.clear();
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Region {
    pub min: Point,
    pub max: Point,
}

impl Region {
    pub const EVERYWHERE: Region = Region {
        min: (i32::MIN, i32::MIN, i32::MIN),
        max: (i32::MAX, i32::MAX, i32::MAX),
    };

    pub fn contains(&self, at: Point) -> bool {
        (self.min.0..=self.max.0).contains(&at.0)
            && (self.min.1..=self.max.1).contains(&at.1)
            && (self.min.2..=self.max.2).contains(&at.2)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Probes {
    pub rows_scanned: u64,
    pub slots_gathered: u64,
    pub votes: u64,
}

pub trait Collide {
    fn collides(&self, part: PartKey, pose: &PartPose) -> bool;
}

pub trait Support {
    fn supported(&self, part: PartKey, pose: &PartPose) -> bool;
}

pub struct WorldView<'a> {
    pub connectors: &'a PlacedConnectors,
    pub held: Option<HeldAt<'a>>,
    pub collide: &'a dyn Collide,
    pub support: &'a dyn Support,
}

pub trait Bridge: Send {
    fn id(&self) -> &'static str;

    fn format(&self) -> u32;

    fn load(&mut self, part: PartKey, facts: &PartFacts<'_>) -> Result<(), LoadRefusal>;

    fn propose(
        &self,
        world: &WorldView<'_>,
        near: Region,
        out: &mut Completions,
        probes: &mut Probes,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_compile::connect::{FaceSection, ROUND};

    #[test]
    fn indexes_each_placed_connector_on_its_world_line_and_forgets_a_placement_it_removes() {
        let mut shapes = ShapeSet::default();
        let round = FaceSection {
            code: ROUND,
            size: 6.0,
            length: 4.0,
        };
        let shape = shapes.intern(0, false, None, &[round]).expect("a shape");
        let local = PartFace {
            gender: Gender::Female,
            origin: (16, 32, 48),
            axis: Axis::PosX,
            shape,
        };
        let mut placed = PlacedConnectors::default();
        let pose = LatticePose::new(20, 40, 1, QuarterTurn::R90);
        placed.insert(PlacementId(7), &[local], pose);
        let world = pose.place(local.origin);
        let found = placed.on_line(Axis::PosZ, world);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].axis, Axis::NegZ);
        assert_eq!(found[0].at, world);
        assert_eq!(found[0].along(), world.2);
        assert_eq!(found[0].join(), (PlacementId(7), ConnectorId(0)));
        assert!(placed.on_line(Axis::PosX, world).is_empty());
        placed.remove(PlacementId(7));
        assert!(placed.is_empty());
    }

    #[test]
    fn a_part_pose_splits_into_a_lattice_frame_and_a_residual_inside_one_stud_and_one_plate() {
        for origin in [(0, 0, 0), (-1, -1, -1), (777, 130, -321), (-320, -128, 320)] {
            let pose = PartPose {
                orientation: Orientation::from_axes(Axis::PosY, Axis::NegX).expect("a rotation"),
                origin,
            };
            let (frame, residual) = pose.lattice_frame();
            assert_eq!(frame.turn, QuarterTurn::R0);
            assert_eq!(frame.x % STUD_LDU, 0);
            assert_eq!(frame.z % STUD_LDU, 0);
            assert_eq!(residual.orientation, pose.orientation);
            let (rx, ry, rz) = residual.origin;
            assert!((0..STUD_SIXTEENTHS).contains(&rx));
            assert!((0..PLATE_SIXTEENTHS).contains(&ry));
            assert!((0..STUD_SIXTEENTHS).contains(&rz));
            let local = (5, -9, 40);
            assert_eq!(frame.place(residual.place(local)), pose.place(local));
        }
    }

    #[test]
    fn completions_order_by_rank_then_part_then_pose_then_joins() {
        let joins = [
            (PlacementId(1), ConnectorId(0)),
            (PlacementId(2), ConnectorId(0)),
        ];
        let pose = PartPose {
            orientation: Orientation::IDENTITY,
            origin: (0, 0, 0),
        };
        let completion = |rank: [i32; 4], key: u8, origin: Point| Completion {
            part: PartKey([key; 32]),
            pose: PartPose { origin, ..pose },
            joins,
            rank,
        };
        let mut found = vec![
            completion([1, 0, 0, 0], 0, (0, 0, 0)),
            completion([0, 5, 0, 0], 9, (0, 0, 0)),
            completion([0, 5, 0, 0], 3, (1, 0, 0)),
            completion([0, 5, 0, 0], 3, (0, 0, 0)),
        ];
        found.sort();
        let order: Vec<(u8, i32)> = found.iter().map(|c| (c.part.0[0], c.pose.origin.0)).collect();
        assert_eq!(order, vec![(3, 0), (3, 1), (9, 0), (0, 0)]);
    }
}
