mod holes;
mod seats;
mod shaft;
mod shapes;

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

use brick_connect::{axial_offset, EngagedOffsets, FacePose, Mate};
use brick_layout::{
    Axis, Bridge, Completion, ConnectorId, Gender, HeldView, LatticePose, LayoutPlugin,
    Orientation, PartKey, PlacedFace, PlacementId, PluginRefusal, Probes, Proposals, RecordFace,
    Region, ShapeId, UnmetJoin, Verdict, WorldView,
};
use brick_plugin::{Described, Descriptor, PluginId};
use rustc_hash::FxHashMap;

use holes::{is_pin_hole, turns_round};
use seats::{centred_seat, deepest, seats, Centred, Seat};
use shaft::{shaft, PinFace, Shaft, ShaftPair};
use shapes::{Snap, Snaps};

use shaft::{across, dimension, reach};

pub const PINS: PluginId = PluginId::new("pins");
pub const FORMAT: u32 = 1;
pub const DESCRIPTOR: Descriptor = Descriptor::new(PINS, FORMAT);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate {
    faces: Vec<PinFace>,
    round: Vec<bool>,
    shaft: Shaft,
}

#[derive(Clone, Copy, Debug)]
struct Fit {
    pair: ShaftPair,
    centred: Centred,
}

#[derive(Clone, Copy, Debug)]
struct Hole {
    face: PlacedFace,
    snap: Snap,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct PartHoles {
    holes: Vec<PinFace>,
    males: Vec<Vec<PinFace>>,
}

#[derive(Default)]
struct WorldShapes {
    mapped: usize,
    missing: Vec<Snap>,
    local_of: FxHashMap<ShapeId, Snap>,
}

#[derive(Default)]
struct Scratch {
    region: Vec<PlacedFace>,
    line: Vec<PlacedFace>,
}

#[derive(Default)]
pub struct Pins {
    snaps: Snaps,
    loaded: BTreeSet<PartKey>,
    part_holes: FxHashMap<PartKey, PartHoles>,
    males_of: FxHashMap<PartKey, Vec<PinFace>>,
    world_shapes: RefCell<WorldShapes>,
    scratch: RefCell<Scratch>,
    holes: BTreeSet<Snap>,
    other_ends: FxHashMap<Snap, Snap>,
    males: BTreeSet<Snap>,
    shaft_males: BTreeSet<Snap>,
    engaged: FxHashMap<(Snap, Snap), EngagedOffsets>,
    seats: FxHashMap<(Snap, Snap), Vec<Seat>>,
    candidates: BTreeMap<PartKey, Candidate>,
    longest_male: i32,
}

fn pose_of(axis: Axis, origin: [i32; 3]) -> FacePose {
    FacePose {
        sixteenths: origin,
        direction: axis.code(),
    }
}

fn scaled(axis: Axis, by: i32) -> [i32; 3] {
    let (x, y, z) = axis.unit();
    [x * by, y * by, z * by]
}

fn moved(origin: [i32; 3], axis: Axis, by: i32) -> [i32; 3] {
    let step = scaled(axis, by);
    [0, 1, 2].map(|k| origin[k] + step[k])
}

fn turned_to(from: Axis, to: Axis) -> Orientation {
    Orientation::taking(from, to)
        .into_iter()
        .min_by_key(|orientation| (orientation.quarter_turn().is_none(), orientation.index()))
        .unwrap_or(Orientation::IDENTITY)
}

fn along_line(axis: Axis, origin: [i32; 3], reach: i32) -> Region {
    let d = dimension(axis);
    let mut min = origin;
    let mut max = origin;
    min[d] = origin[d].saturating_sub(reach);
    max[d] = origin[d].saturating_add(reach);
    Region { min, max }
}

impl Pins {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn joining_parts(&self) -> Vec<PartKey> {
        self.candidates
            .iter()
            .filter(|(_, candidate)| {
                self.holes.iter().any(|&first| {
                    self.holes
                        .iter()
                        .any(|&second| self.fit(candidate, first, second).is_some())
                })
            })
            .map(|(&part, _)| part)
            .collect()
    }

    fn learn_hole(&mut self, hole: Snap) {
        if !self.holes.insert(hole) {
            return;
        }
        for &male in &self.males {
            let offsets = Mate::new(self.snaps.snap(male), self.snaps.snap(hole)).offsets();
            self.engaged.insert((male, hole), offsets);
        }
        for &male in &self.shaft_males {
            self.seats
                .insert((male, hole), seats(&self.snaps, male, hole));
        }
    }

    fn learn_male(&mut self, male: Snap) {
        if !self.males.insert(male) {
            return;
        }
        self.longest_male = self.longest_male.max(reach(&self.snaps, male));
        for &hole in &self.holes {
            let offsets = Mate::new(self.snaps.snap(male), self.snaps.snap(hole)).offsets();
            self.engaged.insert((male, hole), offsets);
        }
    }

    fn learn_shaft_male(&mut self, male: Snap) {
        if !self.shaft_males.insert(male) {
            return;
        }
        for &hole in &self.holes {
            self.seats
                .insert((male, hole), seats(&self.snaps, male, hole));
        }
    }

    fn sync(&self, world: &WorldView<'_>) {
        let mut map = self.world_shapes.borrow_mut();
        let WorldShapes {
            mapped,
            missing,
            local_of,
        } = &mut *map;
        missing.extend((*mapped..self.snaps.count()).map(|k| Snap(k as u32)));
        *mapped = self.snaps.count();
        missing.retain(|&snap| match world.shapes.find(self.snaps.snap(snap)) {
            Some(id) => {
                local_of.insert(id, snap);
                false
            }
            None => true,
        });
    }

    fn engaged_at(
        &self,
        male: Snap,
        hole: Snap,
        male_pose: FacePose,
        hole_pose: FacePose,
    ) -> Option<i32> {
        let offset = i32::try_from(axial_offset(male_pose, hole_pose)?).ok()?;
        self.engaged
            .get(&(male, hole))?
            .contains(offset)
            .then_some(offset)
    }

    fn fills(&self, male: Snap, male_pose: FacePose, hole: &Hole) -> bool {
        let face = hole.face;
        let enters = self
            .engaged_at(male, hole.snap, male_pose, pose_of(face.axis, face.origin))
            .is_some();
        enters
            || self.other_ends.get(&hole.snap).is_some_and(|&other_end| {
                let depth = reach(&self.snaps, hole.snap);
                let at = moved(face.origin, face.axis, -depth);
                self.engaged_at(
                    male,
                    other_end,
                    male_pose,
                    pose_of(face.axis.opposite(), at),
                )
                .is_some_and(|offset| offset <= deepest(&self.snaps, male, other_end))
            })
    }

    fn occupied(
        &self,
        world: &WorldView<'_>,
        local: &FxHashMap<ShapeId, Snap>,
        hole: &Hole,
        held_males: &[PlacedFace],
        line: &mut Vec<PlacedFace>,
    ) -> bool {
        let skip = world.held.as_ref().map(|held| held.placement);
        let along = along_line(hole.face.axis, hole.face.origin, self.longest_male);
        world.connectors.in_region(&along, line);
        let filling = |placed: &PlacedFace| {
            placed.gender == Gender::Male
                && local.get(&placed.shape).is_some_and(|&male| {
                    self.fills(male, pose_of(placed.axis, placed.origin), hole)
                })
        };
        line.iter()
            .filter(|placed| Some(placed.placement) != skip)
            .any(filling)
            || held_males
                .iter()
                .any(|male| self.fills(Snap(male.shape.0), pose_of(male.axis, male.origin), hole))
    }

    fn other_end_of(&self, faces: &[PinFace], face: &PinFace) -> Option<Snap> {
        let at = moved(face.origin, face.axis, -reach(&self.snaps, face.snap));
        faces
            .iter()
            .find(|other| {
                other.gender == Gender::Female
                    && other.axis == face.axis.opposite()
                    && other.origin == at
                    && is_pin_hole(self.snaps.snap(other.snap))
            })
            .map(|other| other.snap)
    }

    fn placed_holes(
        &self,
        local: &FxHashMap<ShapeId, Snap>,
        faces: &[PlacedFace],
        skip: Option<PlacementId>,
    ) -> Vec<Hole> {
        faces
            .iter()
            .filter(|face| face.gender == Gender::Female && Some(face.placement) != skip)
            .filter_map(|face| {
                let snap = *local.get(&face.shape)?;
                self.holes
                    .contains(&snap)
                    .then_some(Hole { face: *face, snap })
            })
            .collect()
    }

    fn lined_up(holes: &mut [Hole], with: Option<&HeldView<'_>>) -> Vec<(Hole, Hole)> {
        brick_math::sort_by_key(holes, |hole| {
            (hole.face.origin, hole.face.placement, hole.face.connector)
        });
        let mut pairs = Vec::new();
        let mut claimed: BTreeSet<(PlacementId, ConnectorId)> = BTreeSet::new();
        for (k, first) in holes.iter().enumerate() {
            for second in holes[k + 1..]
                .iter()
                .take_while(|other| other.face.origin == first.face.origin)
            {
                let facing = second.face.axis == first.face.axis.opposite();
                let holds = |placement| with.is_some_and(|held| held.holds(placement));
                let involved =
                    with.is_none() || holds(first.face.placement) != holds(second.face.placement);
                if !facing || !involved || second.face.placement == first.face.placement {
                    continue;
                }
                let joins = [
                    (first.face.placement, first.face.connector),
                    (second.face.placement, second.face.connector),
                ];
                if joins.iter().any(|join| claimed.contains(join)) {
                    continue;
                }
                claimed.extend(joins);
                pairs.push((*first, *second));
            }
        }
        pairs
    }

    fn held_faces(
        placement: PlacementId,
        pose: LatticePose,
        faces: &[PinFace],
    ) -> Option<Vec<PlacedFace>> {
        faces
            .iter()
            .map(|face| {
                let (x, y, z) = pose.place((face.origin[0], face.origin[1], face.origin[2]))?;
                Some(PlacedFace {
                    placement,
                    connector: face.connector,
                    gender: face.gender,
                    axis: face.axis.turned(pose.turn),
                    origin: [x, y, z],
                    shape: ShapeId(face.snap.0),
                })
            })
            .collect()
    }

    fn offer(
        &self,
        world: &WorldView<'_>,
        first: &Hole,
        second: &Hole,
        out: &mut Proposals,
        probes: &mut Probes,
    ) {
        let joins = [
            (first.face.placement, first.face.connector),
            (second.face.placement, second.face.connector),
        ];
        let before = out.completions.len();
        for (&part, candidate) in &self.candidates {
            probes.pairs_tested += 1;
            let Some(fit) = self.fit(candidate, first.snap, second.snap) else {
                continue;
            };
            let (orientation, origin) = Self::seated_at(candidate, fit, &first.face);
            let completion =
                Completion::at(part, origin, orientation, joins, Self::rank(candidate, fit));
            if world
                .collide
                .collides(part, completion.pose, completion.frame)
                == Verdict::Blocked
            {
                continue;
            }
            out.completions.push(completion);
        }
        if out.completions.len() == before {
            out.unmet.push(UnmetJoin { joins });
        }
    }

    fn fit(&self, candidate: &Candidate, first: Snap, second: Snap) -> Option<Fit> {
        let mut best: Option<Fit> = None;
        for &pair in &candidate.shaft.pairs {
            let near = self.seats.get(&(candidate.faces[pair.into].snap, first));
            let far = self.seats.get(&(candidate.faces[pair.across].snap, second));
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

    fn seated_at(candidate: &Candidate, fit: Fit, hole: &PlacedFace) -> (Orientation, [i32; 3]) {
        let into = candidate.faces[fit.pair.into];
        let orientation = turned_to(into.axis, hole.axis.opposite());
        let step = scaled(hole.axis, fit.centred.offset);
        let (lx, ly, lz) = orientation.apply((into.origin[0], into.origin[1], into.origin[2]));
        let lever = [lx, ly, lz];
        (
            orientation,
            [0, 1, 2].map(|k| hole.origin[k] + step[k] - lever[k]),
        )
    }

    fn rank(candidate: &Candidate, fit: Fit) -> [i32; 4] {
        let ends_not_round = [fit.pair.into, fit.pair.across]
            .into_iter()
            .filter(|&face| !candidate.round[face])
            .count();
        [
            i32::try_from(ends_not_round).unwrap_or(i32::MAX),
            candidate.shaft.extent,
            fit.centred.off_centre,
            0,
        ]
    }
}

impl Described for Pins {
    fn descriptor(&self) -> Descriptor {
        DESCRIPTOR
    }
}

impl LayoutPlugin for Pins {
    fn load(&mut self, part: PartKey, record: &[RecordFace]) -> Result<(), PluginRefusal> {
        let mut faces = Vec::with_capacity(record.len());
        for face in record {
            let snap = self.snaps.intern(&face.shape);
            faces.push(PinFace {
                connector: face.connector,
                gender: face.gender,
                axis: face.axis,
                origin: face.origin,
                snap,
            });
        }
        self.unload(part);
        self.loaded.insert(part);
        let males: Vec<PinFace> = faces
            .iter()
            .filter(|face| face.gender == Gender::Male)
            .copied()
            .collect();
        if !males.is_empty() {
            self.males_of.insert(part, males);
        }
        let mut own = PartHoles::default();
        for face in &faces {
            if face.gender == Gender::Female && is_pin_hole(self.snaps.snap(face.snap)) {
                self.learn_hole(face.snap);
                if let Some(other_end) = self.other_end_of(&faces, face) {
                    self.other_ends.insert(face.snap, other_end);
                }
                own.holes.push(*face);
                own.males.push(
                    faces
                        .iter()
                        .filter(|male| {
                            male.gender == Gender::Male
                                && dimension(male.axis) == dimension(face.axis)
                                && across(male.axis, male.origin) == across(face.axis, face.origin)
                        })
                        .copied()
                        .collect(),
                );
            }
        }
        if !own.holes.is_empty() {
            self.part_holes.insert(part, own);
        }
        for face in &faces {
            if face.gender == Gender::Male {
                self.learn_male(face.snap);
            }
        }
        if let Some(found) = shaft(&faces, &self.snaps) {
            for pair in &found.pairs {
                self.learn_shaft_male(faces[pair.into].snap);
            }
            let round = faces
                .iter()
                .map(|face| turns_round(self.snaps.snap(face.snap)))
                .collect();
            self.candidates.insert(
                part,
                Candidate {
                    faces,
                    round,
                    shaft: found,
                },
            );
        }
        Ok(())
    }

    fn unload(&mut self, part: PartKey) {
        self.loaded.remove(&part);
        self.part_holes.remove(&part);
        self.males_of.remove(&part);
        self.candidates.remove(&part);
    }

    fn bridge(&self) -> Option<&dyn Bridge> {
        Some(self)
    }
}

impl Pins {
    fn open_pairs(
        &self,
        world: &WorldView<'_>,
        near: Region,
        probes: &mut Probes,
    ) -> Vec<(Hole, Hole)> {
        self.sync(world);
        let map = self.world_shapes.borrow();
        let local = &map.local_of;
        let mut scratch = self.scratch.borrow_mut();
        let Scratch { region, line } = &mut *scratch;
        let (mut holes, held_males) = match world.held.as_ref() {
            Some(held) => {
                let mut bodies = Vec::with_capacity(held.carried.len() + 1);
                bodies.push((held.placement, held.part, held.pose));
                for member in held.carried {
                    let Some(pose) = member.at(held.pose) else {
                        return Vec::new();
                    };
                    bodies.push((member.placement, member.part, pose));
                }
                let mut group_males = Vec::new();
                if !held.carried.is_empty() {
                    for &(placement, key, pose) in &bodies {
                        let Some(part) = self.males_of.get(&key) else {
                            continue;
                        };
                        let Some(males) = Self::held_faces(placement, pose, part) else {
                            return Vec::new();
                        };
                        group_males.extend(males);
                    }
                }
                let mut holes = Vec::new();
                for (placement, key, pose) in bodies {
                    let Some(part) = self.part_holes.get(&key) else {
                        continue;
                    };
                    let Some(own_holes) = Self::held_faces(placement, pose, &part.holes) else {
                        return Vec::new();
                    };
                    for (own, males) in own_holes.into_iter().zip(&part.males) {
                        if !near.contains(own.origin) {
                            continue;
                        }
                        let at = Region {
                            min: own.origin,
                            max: own.origin,
                        };
                        world.connectors.in_region(&at, region);
                        probes.faces_visited += region.len() as u32 + 1;
                        let facing = self.placed_holes(local, region, Some(held.placement));
                        if facing.is_empty() {
                            continue;
                        }
                        let Some(own_males) = Self::held_faces(placement, pose, males) else {
                            return Vec::new();
                        };
                        holes.push((
                            Hole {
                                face: own,
                                snap: Snap(own.shape.0),
                            },
                            own_males,
                        ));
                        holes.extend(facing.into_iter().map(|hole| (hole, Vec::new())));
                    }
                }
                let males: Vec<PlacedFace> = holes
                    .iter()
                    .flat_map(|(_, males)| males.iter().copied())
                    .chain(group_males.iter().copied())
                    .collect();
                (
                    holes.into_iter().map(|(hole, _)| hole).collect::<Vec<_>>(),
                    males,
                )
            }
            None => {
                world.connectors.in_region(&near, region);
                probes.faces_visited += region.len() as u32;
                (self.placed_holes(local, region, None), Vec::new())
            }
        };
        let with = world.held.as_ref();
        Self::lined_up(&mut holes, with)
            .into_iter()
            .filter(|(first, second)| {
                !self.occupied(world, local, first, &held_males, line)
                    && !self.occupied(world, local, second, &held_males, line)
            })
            .collect()
    }

    fn joins(
        &self,
        world: &WorldView<'_>,
        first: &Hole,
        second: &Hole,
        probes: &mut Probes,
    ) -> bool {
        let joins = [
            (first.face.placement, first.face.connector),
            (second.face.placement, second.face.connector),
        ];
        self.candidates.iter().any(|(&part, candidate)| {
            probes.pairs_tested += 1;
            self.fit(candidate, first.snap, second.snap)
                .is_some_and(|fit| {
                    let (orientation, origin) = Self::seated_at(candidate, fit, &first.face);
                    let at = Completion::at(
                        part,
                        origin,
                        orientation,
                        joins,
                        Self::rank(candidate, fit),
                    );
                    world.collide.collides(part, at.pose, at.frame) != Verdict::Blocked
                })
        })
    }
}

impl Bridge for Pins {
    fn propose(
        &self,
        world: &WorldView<'_>,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    ) {
        for (first, second) in self.open_pairs(world, near, probes) {
            self.offer(world, &first, &second, out, probes);
        }
    }

    fn count(&self, world: &WorldView<'_>, near: Region, probes: &mut Probes) -> Option<u32> {
        let joined = self
            .open_pairs(world, near, probes)
            .iter()
            .filter(|(first, second)| self.joins(world, first, second, probes))
            .count();
        Some(u32::try_from(joined).unwrap_or(u32::MAX))
    }
}
