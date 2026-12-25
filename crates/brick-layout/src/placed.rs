use rustc_hash::FxHashMap;

use crate::axis::Axis;
use crate::face::{Face, Gender};
use crate::ids::{ConnectorId, PlacementId};
use crate::pose::LatticePose;
use crate::shapes::ShapeId;
use crate::units::CHUNK_LDU;

const CELL_PLAN: i32 = CHUNK_LDU;
const CELL_HEIGHT: i32 = 384;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Region {
    pub min: [i32; 3],
    pub max: [i32; 3],
}

impl Region {
    pub fn contains(&self, point: [i32; 3]) -> bool {
        (0..3).all(|k| self.min[k] <= point[k] && point[k] <= self.max[k])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlacedFace {
    pub placement: PlacementId,
    pub connector: ConnectorId,
    pub gender: Gender,
    pub axis: Axis,
    pub origin: [i32; 3],
    pub shape: ShapeId,
}

impl PlacedFace {
    pub fn posed(placement: PlacementId, pose: LatticePose, face: &Face) -> Option<PlacedFace> {
        let (x, y, z) = pose.place((face.origin[0], face.origin[1], face.origin[2]))?;
        Some(PlacedFace {
            placement,
            connector: face.connector,
            gender: face.gender,
            axis: face.axis.turned(pose.turn),
            origin: [x, y, z],
            shape: face.shape,
        })
    }
}

fn cell_of(origin: [i32; 3]) -> [i32; 3] {
    [
        origin[0].div_euclid(CELL_PLAN),
        origin[1].div_euclid(CELL_HEIGHT),
        origin[2].div_euclid(CELL_PLAN),
    ]
}

#[derive(Default)]
pub struct PlacedConnectors {
    faces: Vec<PlacedFace>,
    live: Vec<bool>,
    free: Vec<u32>,
    of_placement: FxHashMap<PlacementId, Vec<u32>>,
    cells: FxHashMap<[i32; 3], Vec<u32>>,
}

impl PlacedConnectors {
    pub fn insert(&mut self, placement: PlacementId, pose: LatticePose, faces: &[Face]) -> bool {
        let Some(posed) = faces
            .iter()
            .map(|face| PlacedFace::posed(placement, pose, face))
            .collect::<Option<Vec<_>>>()
        else {
            return false;
        };
        let mut slots = Vec::with_capacity(posed.len());
        for placed in posed {
            let slot = match self.free.pop() {
                Some(slot) => {
                    self.faces[slot as usize] = placed;
                    self.live[slot as usize] = true;
                    slot
                }
                None => {
                    self.faces.push(placed);
                    self.live.push(true);
                    (self.faces.len() - 1) as u32
                }
            };
            self.cells
                .entry(cell_of(placed.origin))
                .or_default()
                .push(slot);
            slots.push(slot);
        }
        self.of_placement.insert(placement, slots);
        true
    }

    pub fn remove(&mut self, placement: PlacementId) -> bool {
        let Some(slots) = self.of_placement.remove(&placement) else {
            return false;
        };
        for slot in slots {
            let cell = cell_of(self.faces[slot as usize].origin);
            if let Some(members) = self.cells.get_mut(&cell) {
                if let Some(at) = members.iter().position(|&member| member == slot) {
                    members.remove(at);
                }
                if members.is_empty() {
                    self.cells.remove(&cell);
                }
            }
            self.live[slot as usize] = false;
            self.free.push(slot);
        }
        true
    }

    pub fn len(&self) -> usize {
        self.faces.len() - self.free.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn in_region(&self, region: &Region, out: &mut Vec<PlacedFace>) {
        out.clear();
        let low = cell_of(region.min);
        let high = cell_of(region.max);
        for cx in low[0]..=high[0] {
            for cz in low[2]..=high[2] {
                for cy in low[1]..=high[1] {
                    let Some(members) = self.cells.get(&[cx, cy, cz]) else {
                        continue;
                    };
                    out.extend(
                        members
                            .iter()
                            .map(|&slot| self.faces[slot as usize])
                            .filter(|face| region.contains(face.origin)),
                    );
                }
            }
        }
    }

    pub fn of(&self, placement: PlacementId, out: &mut Vec<PlacedFace>) {
        out.clear();
        if let Some(slots) = self.of_placement.get(&placement) {
            out.extend(slots.iter().map(|&slot| self.faces[slot as usize]));
        }
    }
}

#[cfg(test)]
pub(crate) struct Seeded(pub(crate) u64);

#[cfg(test)]
impl Seeded {
    pub(crate) fn next(&mut self, below: u32) -> i32 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.0 >> 33) % u64::from(below)) as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::turn::QuarterTurn;
    use crate::units::STUD_LDU;

    fn faces(random: &mut Seeded, count: i32) -> Vec<Face> {
        (0..count)
            .map(|n| Face {
                connector: ConnectorId(n as u32),
                gender: if random.next(2) == 0 {
                    Gender::Male
                } else {
                    Gender::Female
                },
                axis: Axis::ALL[random.next(6) as usize],
                origin: [
                    random.next(2000) - 1000,
                    random.next(800) - 400,
                    random.next(2000) - 1000,
                ],
                shape: ShapeId(random.next(4) as u32),
            })
            .collect()
    }

    #[test]
    fn finds_exactly_the_live_faces_inside_any_region_whatever_was_placed_and_removed() {
        let mut random = Seeded(42);
        let mut index = PlacedConnectors::default();
        let mut oracle: Vec<PlacedFace> = Vec::new();
        let mut placed: Vec<PlacementId> = Vec::new();
        let mut found = Vec::new();
        for step in 0..400u32 {
            if random.next(3) == 0 && !placed.is_empty() {
                let gone = placed.remove(random.next(placed.len() as u32) as usize);
                assert!(index.remove(gone));
                oracle.retain(|face| face.placement != gone);
            } else {
                let placement = PlacementId(step);
                let pose = LatticePose::new(
                    random.next(200) * STUD_LDU - 2000,
                    random.next(200) * STUD_LDU - 2000,
                    random.next(20) - 5,
                    QuarterTurn::ALL[random.next(4) as usize],
                );
                let count = 1 + random.next(6);
                let part = faces(&mut random, count);
                index.insert(placement, pose, &part);
                index.of(placement, &mut found);
                oracle.extend_from_slice(&found);
                placed.push(placement);
            }
            let centre = [
                random.next(80_000) - 40_000,
                random.next(6000) - 3000,
                random.next(80_000) - 40_000,
            ];
            let half = [random.next(9000), random.next(2000), random.next(9000)];
            let region = Region {
                min: [
                    centre[0] - half[0],
                    centre[1] - half[1],
                    centre[2] - half[2],
                ],
                max: [
                    centre[0] + half[0],
                    centre[1] + half[1],
                    centre[2] + half[2],
                ],
            };
            index.in_region(&region, &mut found);
            let mut expected: Vec<PlacedFace> = oracle
                .iter()
                .copied()
                .filter(|face| region.contains(face.origin))
                .collect();
            let key = |face: &PlacedFace| (face.placement, face.connector);
            found.sort_by_key(key);
            expected.sort_by_key(key);
            assert_eq!(found, expected, "step {step}");
            assert_eq!(index.len(), oracle.len());
        }
    }

    #[test]
    fn poses_each_face_by_turning_its_origin_and_axis_then_moving_it_to_the_placement() {
        let mut index = PlacedConnectors::default();
        let face = Face {
            connector: ConnectorId(3),
            gender: Gender::Female,
            axis: Axis::PosX,
            origin: [320, 128, 0],
            shape: ShapeId(0),
        };
        index.insert(
            PlacementId(1),
            LatticePose::new(40, 0, 2, QuarterTurn::R90),
            &[face],
        );
        let mut found = Vec::new();
        index.of(PlacementId(1), &mut found);
        assert_eq!(found[0].axis, Axis::NegZ);
        assert_eq!(found[0].origin, [640, 128 + 2 * 128, -320]);
        assert!(!index.remove(PlacementId(2)));
    }
}
