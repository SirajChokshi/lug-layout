use std::cmp::Ordering;
use std::collections::HashMap;

use brick_compile::connect::{FacePose, Gender, MatingFace, ShapeError, ShapeId, ShapeSet};
use brick_layout::units::{PLATE_SIXTEENTHS, STUD_LDU, STUD_SIXTEENTHS};
use brick_layout::{Axis, LatticePose, Orientation, PartKey, PlacementId, QuarterTurn};

pub type Point = (i32, i32, i32);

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
    pub fn pose(&self) -> FacePose {
        face_pose(self.axis, self.at)
    }

    pub fn join(&self) -> Join {
        (self.placement, self.connector)
    }
}

type LineKey = (u8, i32, i32);

pub fn along(axis: Axis, at: Point) -> i32 {
    match axis.code() >> 1 {
        0 => at.0,
        1 => at.1,
        _ => at.2,
    }
}

fn line_key(axis: Axis, at: Point) -> LineKey {
    match axis.code() >> 1 {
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
        self.placements
            .entry(placement)
            .or_default()
            .extend(touched);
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
pub struct PartFrame {
    pub orientation: Orientation,
    pub offset: [i32; 3],
}

impl PartFrame {
    pub fn place(self, local: Point) -> Point {
        let (x, y, z) = self.orientation.apply(local);
        (x + self.offset[0], y + self.offset[1], z + self.offset[2])
    }
}

pub fn upright_pose_and_frame(orientation: Orientation, origin: Point) -> (LatticePose, PartFrame) {
    let (x, y, z) = origin;
    let pose = LatticePose::new(
        x.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
        z.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
        y.div_euclid(PLATE_SIXTEENTHS),
        QuarterTurn::R0,
    );
    let (px, py, pz) = pose.origin_sixteenths();
    (
        pose,
        PartFrame {
            orientation,
            offset: [x - px, y - py, z - pz],
        },
    )
}

fn pose_order(pose: LatticePose) -> (i32, i32, i32, u8) {
    (pose.x, pose.y_plates, pose.z, pose.turn.index())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Completion {
    pub part: PartKey,
    pub pose: LatticePose,
    pub frame: PartFrame,
    pub joins: [Join; 2],
    pub rank: [i32; 4],
}

impl Completion {
    pub fn place(&self, local: Point) -> Point {
        self.pose.place(self.frame.place(local))
    }
}

impl Ord for Completion {
    fn cmp(&self, other: &Self) -> Ordering {
        (
            self.rank,
            self.part,
            pose_order(self.pose),
            self.frame,
            self.joins,
        )
            .cmp(&(
                other.rank,
                other.part,
                pose_order(other.pose),
                other.frame,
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
    fn collides(&self, part: PartKey, pose: &LatticePose, frame: &PartFrame) -> bool;
}

pub trait Support {
    fn supported(&self, part: PartKey, pose: &LatticePose, frame: &PartFrame) -> bool;
}

pub struct NoSolids;

impl Collide for NoSolids {
    fn collides(&self, _part: PartKey, _pose: &LatticePose, _frame: &PartFrame) -> bool {
        false
    }
}

impl Support for NoSolids {
    fn supported(&self, _part: PartKey, _pose: &LatticePose, _frame: &PartFrame) -> bool {
        true
    }
}

pub struct WorldView<'a> {
    pub connectors: &'a PlacedConnectors,
    pub held: Option<HeldAt<'a>>,
    pub collide: &'a dyn Collide,
    pub support: &'a dyn Support,
}

pub trait Bridge {
    fn id(&self) -> &'static str;

    fn format(&self) -> u32;

    fn load(&mut self, part: PartKey, facts: &PartFacts<'_>) -> Result<(), LoadRefusal>;

    fn unload(&mut self, part: PartKey);

    fn propose(
        &self,
        world: &WorldView<'_>,
        near: Region,
        out: &mut Completions,
        probes: &mut Probes,
    );
}

#[derive(Debug, Default)]
pub struct World {
    pub shapes: ShapeSet,
    pub connectors: PlacedConnectors,
    parts: HashMap<PartKey, Vec<PartFace>>,
}

impl World {
    pub fn add_part(&mut self, part: PartKey, faces: &[MatingFace]) -> Result<(), ShapeError> {
        let mut exact = Vec::with_capacity(faces.len());
        for face in faces {
            let (Some([x, y, z]), Some(axis)) =
                (face.sixteenths, face.direction.and_then(Axis::from_code))
            else {
                continue;
            };
            exact.push(PartFace {
                gender: face.gender,
                origin: (x, y, z),
                axis,
                shape: self.shapes.of_face(face)?,
            });
        }
        self.parts.insert(part, exact);
        Ok(())
    }

    pub fn faces(&self, part: PartKey) -> &[PartFace] {
        self.parts.get(&part).map_or(&[], Vec::as_slice)
    }

    pub fn facts(&self, part: PartKey) -> PartFacts<'_> {
        PartFacts {
            faces: self.faces(part),
            shapes: &self.shapes,
        }
    }

    pub fn place(&mut self, placement: PlacementId, part: PartKey, pose: LatticePose) {
        let faces = self.parts.get(&part).map_or(&[][..], Vec::as_slice);
        self.connectors.insert(placement, faces, pose);
    }

    pub fn unplace(&mut self, placement: PlacementId) {
        self.connectors.remove(placement);
    }

    pub fn view<'a>(
        &'a self,
        held: Option<HeldAt<'a>>,
        collide: &'a dyn Collide,
        support: &'a dyn Support,
    ) -> WorldView<'a> {
        WorldView {
            connectors: &self.connectors,
            held,
            collide,
            support,
        }
    }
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
        assert_eq!(found[0].join(), (PlacementId(7), ConnectorId(0)));
        assert!(placed.on_line(Axis::PosX, world).is_empty());
        placed.remove(PlacementId(7));
        assert!(placed.is_empty());
    }

    #[test]
    fn a_part_lands_upright_on_the_stud_point_and_plate_at_or_below_it_with_the_rest_in_its_frame()
    {
        let tilted = Orientation::from_axes(Axis::PosY, Axis::NegX).expect("a rotation");
        for origin in [(0, 0, 0), (-1, -1, -1), (777, 130, -321), (-320, -128, 320)] {
            let (pose, frame) = upright_pose_and_frame(tilted, origin);
            assert_eq!(pose.turn, QuarterTurn::R0);
            assert_eq!(pose.x % STUD_LDU, 0);
            assert_eq!(pose.z % STUD_LDU, 0);
            assert_eq!(frame.orientation, tilted);
            let [x, y, z] = frame.offset;
            assert!((0..STUD_SIXTEENTHS).contains(&x));
            assert!((0..PLATE_SIXTEENTHS).contains(&y));
            assert!((0..STUD_SIXTEENTHS).contains(&z));
            let local = (5, -9, 40);
            let (rx, ry, rz) = tilted.apply(local);
            assert_eq!(
                pose.place(frame.place(local)),
                (rx + origin.0, ry + origin.1, rz + origin.2)
            );
        }
    }

    #[test]
    fn completions_order_by_rank_then_part_then_pose_then_frame() {
        let joins = [
            (PlacementId(1), ConnectorId(0)),
            (PlacementId(2), ConnectorId(0)),
        ];
        let completion = |rank: [i32; 4], key: u64, origin: Point| {
            let (pose, frame) = upright_pose_and_frame(Orientation::IDENTITY, origin);
            Completion {
                part: PartKey(key),
                pose,
                frame,
                joins,
                rank,
            }
        };
        let mut found = [
            completion([1, 0, 0, 0], 0, (0, 0, 0)),
            completion([0, 5, 0, 0], 9, (0, 0, 0)),
            completion([0, 5, 0, 0], 3, (STUD_SIXTEENTHS, 0, 0)),
            completion([0, 5, 0, 0], 3, (1, 0, 0)),
            completion([0, 5, 0, 0], 3, (0, 0, 0)),
        ];
        found.sort();
        let order: Vec<(u64, i32, i32)> = found
            .iter()
            .map(|c| (c.part.0, c.pose.x, c.frame.offset[0]))
            .collect();
        assert_eq!(
            order,
            vec![(3, 0, 0), (3, 0, 1), (3, STUD_LDU, 0), (9, 0, 0), (0, 0, 0)]
        );
    }
}
