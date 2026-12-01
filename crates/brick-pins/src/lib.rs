pub mod adapter;
mod holes;
mod seats;
mod shaft;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use brick_compile::connect::{axial_offset, EngagedOffsets, FacePose, Gender, ShapeId, ShapeSet};
use brick_layout::{Axis, Orientation, PartKey};

use adapter::{
    face_pose, upright_pose_and_frame, Bridge, Completion, Completions, ConnectorId, HeldAt, Join,
    LoadRefusal, PartFace, PartFacts, PlacedConnector, Point, Probes, Region, WorldView,
};

pub use holes::is_pin_hole;
pub use seats::{centred_seat, seats, Centred, Seat};
pub use shaft::{shaft, Shaft, ShaftPair};

pub const ID: &str = "pins";
pub const FORMAT: u32 = 1;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate {
    faces: Vec<PartFace>,
    shaft: Shaft,
}

#[derive(Clone, Copy, Debug)]
struct Fit {
    pair: ShaftPair,
    centred: Centred,
}

#[derive(Debug, Default)]
pub struct Pins {
    loaded: BTreeSet<PartKey>,
    holes: BTreeSet<ShapeId>,
    males: BTreeSet<ShapeId>,
    shaft_males: BTreeSet<ShapeId>,
    engaged: HashMap<(ShapeId, ShapeId), EngagedOffsets>,
    seats: HashMap<(ShapeId, ShapeId), Vec<Seat>>,
    candidates: BTreeMap<PartKey, Candidate>,
}

fn scaled(axis: Axis, by: i32) -> Point {
    let (x, y, z) = axis.unit();
    (x * by, y * by, z * by)
}

fn turned_to(from: Axis, to: Axis) -> Orientation {
    Orientation::taking(from, to)
        .into_iter()
        .min_by_key(|orientation| (orientation.quarter_turn().is_none(), orientation.index()))
        .unwrap_or(Orientation::IDENTITY)
}

impl Pins {
    pub fn new() -> Self {
        Self::default()
    }

    fn learn_hole(&mut self, shapes: &ShapeSet, hole: ShapeId) {
        if !self.holes.insert(hole) {
            return;
        }
        for &male in &self.males {
            self.engaged
                .insert((male, hole), shapes.mate(male, hole).offsets());
        }
        for &male in &self.shaft_males {
            self.seats.insert((male, hole), seats(shapes, male, hole));
        }
    }

    fn learn_male(&mut self, shapes: &ShapeSet, male: ShapeId) {
        if !self.males.insert(male) {
            return;
        }
        for &hole in &self.holes {
            self.engaged
                .insert((male, hole), shapes.mate(male, hole).offsets());
        }
    }

    fn learn_shaft_male(&mut self, shapes: &ShapeSet, male: ShapeId) {
        if !self.shaft_males.insert(male) {
            return;
        }
        for &hole in &self.holes {
            self.seats.insert((male, hole), seats(shapes, male, hole));
        }
    }

    fn engages(
        &self,
        male: ShapeId,
        hole: ShapeId,
        male_pose: FacePose,
        hole_pose: FacePose,
    ) -> bool {
        axial_offset(male_pose, hole_pose).is_some_and(|offset| {
            i32::try_from(offset).is_ok_and(|offset| {
                self.engaged
                    .get(&(male, hole))
                    .is_some_and(|engaged| engaged.contains(offset))
            })
        })
    }

    fn occupied(
        &self,
        hole: ShapeId,
        hole_pose: FacePose,
        line: &[PlacedConnector],
        held: &HeldAt<'_>,
    ) -> bool {
        let by_placed = line.iter().any(|placed| {
            placed.gender == Gender::Male
                && self.engages(placed.shape, hole, placed.pose(), hole_pose)
        });
        by_placed
            || held.faces.iter().any(|face| {
                face.gender == Gender::Male
                    && self.engages(
                        face.shape,
                        hole,
                        face_pose(
                            face.axis.turned(held.pose.turn),
                            held.pose.place(face.origin),
                        ),
                        hole_pose,
                    )
            })
    }

    fn fit(&self, candidate: &Candidate, held_hole: ShapeId, placed_hole: ShapeId) -> Option<Fit> {
        let mut best: Option<Fit> = None;
        for &pair in &candidate.shaft.pairs {
            let near = self
                .seats
                .get(&(candidate.faces[pair.into].shape, held_hole));
            let far = self
                .seats
                .get(&(candidate.faces[pair.across].shape, placed_hole));
            let (Some(near), Some(far)) = (near, far) else {
                continue;
            };
            let Some(centred) = centred_seat(near, far, pair.lambda) else {
                continue;
            };
            if best.is_none_or(|held| centred.off_centre < held.centred.off_centre) {
                best = Some(Fit { pair, centred });
            }
        }
        best
    }

    fn seated_at(
        candidate: &Candidate,
        fit: Fit,
        hole_axis: Axis,
        entrance: Point,
    ) -> (Orientation, Point) {
        let into = candidate.faces[fit.pair.into];
        let orientation = turned_to(into.axis, hole_axis.opposite());
        let (dx, dy, dz) = scaled(hole_axis, fit.centred.offset);
        let (lx, ly, lz) = orientation.apply(into.origin);
        (
            orientation,
            (
                entrance.0 + dx - lx,
                entrance.1 + dy - ly,
                entrance.2 + dz - lz,
            ),
        )
    }

    fn rank(candidate: &Candidate, fit: Fit) -> [i32; 4] {
        [candidate.shaft.extent, fit.centred.off_centre, 0, 0]
    }
}

impl Bridge for Pins {
    fn id(&self) -> &'static str {
        ID
    }

    fn format(&self) -> u32 {
        FORMAT
    }

    fn load(&mut self, part: PartKey, facts: &PartFacts<'_>) -> Result<(), LoadRefusal> {
        if self.loaded.contains(&part) {
            return Ok(());
        }
        let shapes = facts.shapes;
        if let Some(face) = facts.faces.iter().find(|face| face.shape >= shapes.count()) {
            return Err(LoadRefusal {
                reason: format!("shape {} is not in the shape set", face.shape),
            });
        }
        self.loaded.insert(part);
        for face in facts.faces {
            if face.gender == Gender::Female && is_pin_hole(shapes, face.shape) {
                self.learn_hole(shapes, face.shape);
            }
        }
        for face in facts.faces {
            if face.gender == Gender::Male {
                self.learn_male(shapes, face.shape);
            }
        }
        if let Some(found) = shaft(facts.faces, shapes) {
            for pair in &found.pairs {
                self.learn_shaft_male(shapes, facts.faces[pair.into].shape);
            }
            self.candidates.insert(
                part,
                Candidate {
                    faces: facts.faces.to_vec(),
                    shaft: found,
                },
            );
        }
        Ok(())
    }

    fn unload(&mut self, part: PartKey) {
        self.loaded.remove(&part);
        self.candidates.remove(&part);
    }

    fn propose(
        &self,
        world: &WorldView<'_>,
        near: Region,
        out: &mut Completions,
        probes: &mut Probes,
    ) {
        let Some(held) = world.held else {
            return;
        };
        let start = out.found.len();
        let mut claimed: BTreeSet<Join> = BTreeSet::new();
        for (index, face) in (0u32..).zip(held.faces) {
            if face.gender != Gender::Female || !self.holes.contains(&face.shape) {
                continue;
            }
            let axis = face.axis.turned(held.pose.turn);
            let entrance = held.pose.place(face.origin);
            if !near.contains(entrance) {
                continue;
            }
            let line = world.connectors.on_line(axis, entrance);
            probes.rows_scanned += line.len() as u64;
            let facing = line
                .iter()
                .filter(|placed| {
                    placed.gender == Gender::Female
                        && placed.axis == axis.opposite()
                        && placed.at == entrance
                        && self.holes.contains(&placed.shape)
                })
                .min_by_key(|placed| placed.join());
            let Some(facing) = facing else {
                continue;
            };
            if !claimed.insert(facing.join()) {
                continue;
            }
            let hole_pose = face_pose(axis, entrance);
            if self.occupied(face.shape, hole_pose, line, &held)
                || self.occupied(facing.shape, facing.pose(), line, &held)
            {
                continue;
            }
            probes.slots_gathered += 1;
            let joins = [(held.placement, ConnectorId(index)), facing.join()];
            let before = out.found.len();
            for (&part, candidate) in &self.candidates {
                let Some(fit) = self.fit(candidate, face.shape, facing.shape) else {
                    continue;
                };
                let (orientation, origin) = Self::seated_at(candidate, fit, axis, entrance);
                let (pose, frame) = upright_pose_and_frame(orientation, origin);
                if world.collide.collides(part, &pose, &frame) {
                    continue;
                }
                out.found.push(Completion {
                    part,
                    pose,
                    frame,
                    joins,
                    rank: Self::rank(candidate, fit),
                });
            }
            if out.found.len() == before {
                out.unmet.push(joins);
            }
        }
        out.found[start..].sort();
    }
}
