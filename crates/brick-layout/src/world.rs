use rustc_hash::FxHashMap;

use crate::bridge::{
    is_grouped, CarriedView, HeldView, Proposals, Unchecked, WorldView, GROUP_FRAME, GROUP_HELD,
};
use crate::face::{Face, RecordFace};
use crate::ids::{PartKey, PlacementId};
use crate::placed::{PlacedConnectors, Region};
use crate::plugin::LayoutPlugins;
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::shapes::ShapeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorldError {
    PartPlaced(PartKey),
    UnknownPart(PartKey),
    PlacedTwice(PlacementId),
    UnknownPlacement(PlacementId),
    PoseOutOfReach(LatticePose),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    pub placement: PlacementId,
    pub part: PartKey,
    pub pose: LatticePose,
}

impl Held {
    fn view(self, faces: &[Face]) -> HeldView<'_> {
        HeldView {
            placement: self.placement,
            part: self.part,
            faces,
            pose: self.pose,
            carried: &[],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldPart {
    pub placement: PlacementId,
    pub part: PartKey,
}

impl HeldPart {
    pub fn at(self, pose: LatticePose) -> Held {
        Held {
            placement: self.placement,
            part: self.part,
            pose,
        }
    }
}

pub(crate) type Group = FxHashMap<PlacementId, (PartKey, LatticePose)>;

#[derive(Default)]
pub struct World {
    parts: FxHashMap<PartKey, Box<[Face]>>,
    shapes: ShapeSet,
    placed: PlacedConnectors,
    placements: FxHashMap<PlacementId, PartKey>,
    grouped: Group,
}

impl World {
    pub fn load_part(&mut self, part: PartKey, record: &[RecordFace]) -> Result<usize, WorldError> {
        let faces: Box<[Face]> = record
            .iter()
            .map(|face| Face {
                connector: face.connector,
                gender: face.gender,
                axis: face.axis,
                origin: face.origin,
                shape: self.shapes.intern(face.shape.clone()),
            })
            .collect();
        if self.is_placed(part) && self.parts.get(&part) != Some(&faces) {
            return Err(WorldError::PartPlaced(part));
        }
        let count = faces.len();
        self.parts.insert(part, faces);
        Ok(count)
    }

    pub fn unload_part(&mut self, part: PartKey) -> bool {
        if self.is_placed(part) {
            return false;
        }
        self.parts.remove(&part).is_some()
    }

    pub fn place(
        &mut self,
        placement: PlacementId,
        part: PartKey,
        pose: LatticePose,
    ) -> Result<(), WorldError> {
        within_reach(pose)?;
        if self.placements.contains_key(&placement) || self.grouped.contains_key(&placement) {
            return Err(WorldError::PlacedTwice(placement));
        }
        let faces = self.parts.get(&part).ok_or(WorldError::UnknownPart(part))?;
        if is_grouped(placement) {
            self.grouped.insert(placement, (part, pose));
            return Ok(());
        }
        if !self.placed.insert(placement, pose, faces) {
            return Err(WorldError::PoseOutOfReach(pose));
        }
        self.placements.insert(placement, part);
        Ok(())
    }

    pub fn unplace(&mut self, placement: PlacementId) -> Result<(), WorldError> {
        if self.grouped.remove(&placement).is_some() {
            return Ok(());
        }
        self.placements
            .remove(&placement)
            .ok_or(WorldError::UnknownPlacement(placement))?;
        self.placed.remove(placement);
        Ok(())
    }

    pub fn faces(&self, part: PartKey) -> Option<&[Face]> {
        self.parts.get(&part).map(AsRef::as_ref)
    }

    pub fn shapes(&self) -> &ShapeSet {
        &self.shapes
    }

    pub fn connectors(&self) -> &PlacedConnectors {
        &self.placed
    }

    pub(crate) fn group(&self) -> &Group {
        &self.grouped
    }

    pub fn propose(
        &self,
        plugins: &LayoutPlugins,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    ) {
        self.run_bridges(plugins, None, near, out, probes);
    }

    pub fn propose_held(
        &self,
        plugins: &LayoutPlugins,
        held: Held,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    ) -> Result<(), WorldError> {
        let faces = self.held_faces(held.part)?;
        within_reach(held.pose)?;
        let carried = self.carried(held.placement);
        let view = HeldView {
            carried: &carried,
            ..held.view(faces)
        };
        self.run_bridges(plugins, Some(view), near, out, probes);
        Ok(())
    }

    fn carried(&self, placement: PlacementId) -> Vec<CarriedView<'_>> {
        let Some(&(_, frame)) = self.grouped.get(&GROUP_FRAME) else {
            return Vec::new();
        };
        if placement != GROUP_HELD {
            return Vec::new();
        }
        let back = frame.turn.inverse();
        let mut carried: Vec<CarriedView<'_>> = self
            .grouped
            .iter()
            .filter(|&(&member, _)| member != GROUP_FRAME)
            .filter_map(|(&member, &(part, pose))| {
                let faces = self.parts.get(&part)?;
                let (x, z) =
                    back.rotate(pose.x.checked_sub(frame.x)?, pose.z.checked_sub(frame.z)?);
                let relative = LatticePose::new(
                    x,
                    z,
                    pose.y_plates.checked_sub(frame.y_plates)?,
                    pose.turn.then(back),
                );
                Some(CarriedView {
                    placement: member,
                    part,
                    faces,
                    relative,
                })
            })
            .collect();
        carried.sort_unstable_by_key(|member| member.placement);
        carried
    }

    pub fn count_held(
        &self,
        plugins: &LayoutPlugins,
        held: Held,
        near: Region,
        scratch: &mut Proposals,
        probes: &mut Probes,
    ) -> Result<u32, WorldError> {
        let faces = self.held_faces(held.part)?;
        within_reach(held.pose)?;
        let carried = self.carried(held.placement);
        let view = HeldView {
            carried: &carried,
            ..held.view(faces)
        };
        Ok(self.count_bridges(plugins, view, near, scratch, probes))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn count_held_poses(
        &self,
        plugins: &LayoutPlugins,
        held: HeldPart,
        poses: &[LatticePose],
        near: Region,
        counts: &mut Vec<u32>,
        scratch: &mut Proposals,
        probes: &mut Probes,
    ) -> Result<(), WorldError> {
        let faces = self.held_faces(held.part)?;
        poses.iter().try_for_each(|&pose| within_reach(pose))?;
        let carried = self.carried(held.placement);
        counts.clear();
        counts.extend(poses.iter().map(|&pose| {
            let view = HeldView {
                carried: &carried,
                ..held.at(pose).view(faces)
            };
            self.count_bridges(plugins, view, near, scratch, probes)
        }));
        Ok(())
    }

    pub(crate) fn part_faces(&self, part: PartKey) -> Result<&[Face], WorldError> {
        self.held_faces(part)
    }

    fn held_faces(&self, part: PartKey) -> Result<&[Face], WorldError> {
        self.parts
            .get(&part)
            .map(AsRef::as_ref)
            .ok_or(WorldError::UnknownPart(part))
    }

    fn count_bridges(
        &self,
        plugins: &LayoutPlugins,
        held: HeldView<'_>,
        near: Region,
        scratch: &mut Proposals,
        probes: &mut Probes,
    ) -> u32 {
        let view = WorldView {
            connectors: &self.placed,
            shapes: &self.shapes,
            held: Some(held),
            collide: &Unchecked,
            support: &Unchecked,
        };
        scratch.clear();
        let mut counted = 0u32;
        for bridge in plugins.iter().filter_map(|(_, plugin)| plugin.bridge()) {
            match bridge.count(&view, near, probes) {
                Some(count) => counted = counted.saturating_add(count),
                None => bridge.propose(&view, near, scratch, probes),
            }
        }
        scratch.settle();
        counted.saturating_add(u32::try_from(scratch.completions.len()).unwrap_or(u32::MAX))
    }

    fn run_bridges(
        &self,
        plugins: &LayoutPlugins,
        held: Option<HeldView<'_>>,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    ) {
        out.clear();
        let view = WorldView {
            connectors: &self.placed,
            shapes: &self.shapes,
            held,
            collide: &Unchecked,
            support: &Unchecked,
        };
        for (_, plugin) in plugins.iter() {
            if let Some(bridge) = plugin.bridge() {
                bridge.propose(&view, near, out, probes);
            }
        }
        out.settle();
    }

    fn is_placed(&self, part: PartKey) -> bool {
        self.placements.values().any(|&placed| placed == part)
            || self.grouped.values().any(|&(placed, _)| placed == part)
    }
}

fn within_reach(pose: LatticePose) -> Result<(), WorldError> {
    pose.origin_sixteenths()
        .map(|_| ())
        .ok_or(WorldError::PoseOutOfReach(pose))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::axis::Axis;
    use crate::bridge::{Bridge, Completion, HeldView, UnmetJoin};
    use crate::face::{Gender, RecordFace};
    use crate::ids::ConnectorId;
    use crate::orientation::Orientation;
    use crate::placed::PlacedFace;
    use crate::plugin::{LayoutPlugin, PluginRefusal};
    use crate::turn::QuarterTurn;
    use crate::units::{SIXTEENTHS_PER_LDU, STUD_LDU};
    use brick_connect::{FaceSection, SnapShape};
    use brick_plugin::{Described, Descriptor, PluginId, Registry};

    fn round(caps: u8, slide: bool, length: f64) -> SnapShape {
        SnapShape::new(
            caps,
            slide,
            None,
            &[FaceSection {
                code: 0,
                size: 6.0,
                length,
            }],
        )
        .unwrap()
    }

    struct FacingHoles {
        id: &'static str,
        rank: i32,
    }

    impl Described for FacingHoles {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new(self.id), 1)
        }
    }

    impl LayoutPlugin for FacingHoles {
        fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }

        fn unload(&mut self, _part: PartKey) {}

        fn bridge(&self) -> Option<&dyn Bridge> {
            Some(self)
        }
    }

    impl Bridge for FacingHoles {
        fn propose(
            &self,
            world: &WorldView<'_>,
            near: Region,
            out: &mut Proposals,
            probes: &mut Probes,
        ) {
            let mut faces = Vec::new();
            world.connectors.in_region(&near, &mut faces);
            for (k, a) in faces.iter().enumerate() {
                for b in &faces[k + 1..] {
                    probes.pairs_tested += 1;
                    if a.gender != Gender::Female
                        || b.gender != Gender::Female
                        || a.axis != b.axis.opposite()
                        || a.origin != b.origin
                    {
                        continue;
                    }
                    let joins = [(a.placement, a.connector), (b.placement, b.connector)];
                    if self.rank < 0 {
                        out.unmet.push(UnmetJoin { joins });
                    } else {
                        out.completions.push(Completion::at(
                            PartKey(7),
                            a.origin,
                            Orientation::IDENTITY,
                            joins,
                            [self.rank, 0, 0, 0],
                        ));
                    }
                }
            }
        }
    }

    fn hole(connector: u32, axis: Axis, origin: [i32; 3]) -> RecordFace {
        RecordFace {
            connector: ConnectorId(connector),
            gender: Gender::Female,
            axis,
            origin,
            shape: round(0, true, 16.0),
        }
    }

    fn plugins(bridges: Vec<FacingHoles>) -> LayoutPlugins {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        for bridge in bridges {
            registry.add(Box::new(bridge)).unwrap();
        }
        LayoutPlugins::new(registry.seal().unwrap())
    }

    fn pin_shape() -> SnapShape {
        round(1, false, 8.0)
    }

    struct HeldPins(&'static str);

    impl Described for HeldPins {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new(self.0), 1)
        }
    }

    impl LayoutPlugin for HeldPins {
        fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }

        fn unload(&mut self, _part: PartKey) {}

        fn bridge(&self) -> Option<&dyn Bridge> {
            Some(self)
        }
    }

    impl Bridge for HeldPins {
        fn propose(
            &self,
            world: &WorldView<'_>,
            near: Region,
            out: &mut Proposals,
            probes: &mut Probes,
        ) {
            let (Some(held), Some(pin)) = (world.held, world.shapes.find(&pin_shape())) else {
                return;
            };
            let mut placed = Vec::new();
            world.connectors.in_region(&near, &mut placed);
            for own in held.posed().filter(|face| face.shape == pin) {
                for other in &placed {
                    probes.pairs_tested += 1;
                    if other.gender != Gender::Female
                        || other.axis != own.axis.opposite()
                        || other.origin != own.origin
                    {
                        continue;
                    }
                    let Some((x, y, z)) = held.pose.origin_sixteenths() else {
                        continue;
                    };
                    out.completions.push(Completion::at(
                        held.part,
                        [x, y, z],
                        Orientation::from(held.pose.turn),
                        [
                            (own.placement, own.connector),
                            (other.placement, other.connector),
                        ],
                        [0; 4],
                    ));
                }
            }
        }
    }

    fn pin(connector: u32, axis: Axis, origin: [i32; 3]) -> RecordFace {
        RecordFace {
            connector: ConnectorId(connector),
            gender: Gender::Male,
            axis,
            origin,
            shape: pin_shape(),
        }
    }

    fn held_pins() -> LayoutPlugins {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(HeldPins("held-pins"))).unwrap();
        LayoutPlugins::new(registry.seal().unwrap())
    }

    #[test]
    fn shows_bridges_the_held_part_at_its_pose_without_placing_it() {
        let mut world = World::default();
        let block = [hole(0, Axis::PosX, [320, 160, 0])];
        let peg = [pin(4, Axis::NegX, [0, 160, 0])];
        world.load_part(PartKey(1), &block).unwrap();
        world.load_part(PartKey(2), &peg).unwrap();
        world
            .place(
                PlacementId(10),
                PartKey(1),
                LatticePose::new(0, 0, 0, QuarterTurn::R0),
            )
            .unwrap();
        let plugins = held_pins();
        let near = Region {
            min: [-2000, -2000, -2000],
            max: [2000, 2000, 2000],
        };
        let held = |turn| Held {
            placement: PlacementId(99),
            part: PartKey(2),
            pose: LatticePose::new(20, 0, 0, turn),
        };
        let mut proposals = Proposals::default();
        let mut probes = Probes::default();
        world
            .propose_held(
                &plugins,
                held(QuarterTurn::R0),
                near,
                &mut proposals,
                &mut probes,
            )
            .unwrap();
        assert_eq!(proposals.completions.len(), 1);
        let completion = proposals.completions[0];
        assert_eq!(completion.part, PartKey(2));
        assert_eq!(completion.pose, LatticePose::new(20, 0, 0, QuarterTurn::R0));
        assert_eq!(
            completion.joins,
            [
                (PlacementId(99), ConnectorId(4)),
                (PlacementId(10), ConnectorId(0))
            ]
        );
        assert_eq!(world.connectors().len(), 1);
        assert_eq!(
            world.unplace(PlacementId(99)),
            Err(WorldError::UnknownPlacement(PlacementId(99)))
        );
        world
            .propose_held(
                &plugins,
                held(QuarterTurn::R180),
                near,
                &mut proposals,
                &mut probes,
            )
            .unwrap();
        assert!(proposals.completions.is_empty());
        world.propose(&plugins, near, &mut proposals, &mut probes);
        assert!(proposals.completions.is_empty());
        assert_eq!(
            world.propose_held(
                &plugins,
                Held {
                    part: PartKey(3),
                    ..held(QuarterTurn::R0)
                },
                near,
                &mut proposals,
                &mut probes
            ),
            Err(WorldError::UnknownPart(PartKey(3)))
        );
    }

    struct CountsSeven;

    impl Described for CountsSeven {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new("counts-seven"), 1)
        }
    }

    impl LayoutPlugin for CountsSeven {
        fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }

        fn unload(&mut self, _part: PartKey) {}

        fn bridge(&self) -> Option<&dyn Bridge> {
            Some(self)
        }
    }

    impl Bridge for CountsSeven {
        fn propose(
            &self,
            _world: &WorldView<'_>,
            _near: Region,
            _out: &mut Proposals,
            _probes: &mut Probes,
        ) {
        }

        fn count(
            &self,
            _world: &WorldView<'_>,
            _near: Region,
            _probes: &mut Probes,
        ) -> Option<u32> {
            Some(7)
        }
    }

    #[test]
    fn counts_what_proposing_the_held_part_would_join_at_each_pose_one_at_a_time_or_batched() {
        let mut world = World::default();
        let block = [
            hole(0, Axis::PosX, [320, 160, 0]),
            hole(1, Axis::NegZ, [0, 160, -320]),
        ];
        let peg = [
            pin(4, Axis::NegX, [0, 160, 0]),
            pin(5, Axis::PosZ, [0, 160, -320]),
        ];
        world.load_part(PartKey(1), &block).unwrap();
        world.load_part(PartKey(2), &peg).unwrap();
        for (k, x) in [0, 20, 120].into_iter().enumerate() {
            world
                .place(
                    PlacementId(10 + k as u32),
                    PartKey(1),
                    LatticePose::new(x, 0, 0, QuarterTurn::R0),
                )
                .unwrap();
        }
        let near = Region {
            min: [-4000, -4000, -4000],
            max: [4000, 4000, 4000],
        };
        let held = HeldPart {
            placement: PlacementId(99),
            part: PartKey(2),
        };
        let poses: Vec<LatticePose> = (-2..9)
            .flat_map(|x| {
                (-3..2).flat_map(move |z| {
                    QuarterTurn::ALL
                        .into_iter()
                        .map(move |turn| LatticePose::new(x * STUD_LDU, z * STUD_LDU, 0, turn))
                })
            })
            .collect();
        let plugins = held_pins();
        let mut probes = Probes::default();
        let mut proposals = Proposals::default();
        let mut scratch = Proposals::default();
        let propose_each = |plugins: &LayoutPlugins, proposals: &mut Proposals| -> Vec<u32> {
            poses
                .iter()
                .map(|&pose| {
                    world
                        .propose_held(
                            plugins,
                            held.at(pose),
                            near,
                            proposals,
                            &mut Probes::default(),
                        )
                        .unwrap();
                    proposals.completions.len() as u32
                })
                .collect()
        };
        let proposed = propose_each(&plugins, &mut proposals);
        let counted: Vec<u32> = poses
            .iter()
            .map(|&pose| {
                world
                    .count_held(&plugins, held.at(pose), near, &mut scratch, &mut probes)
                    .unwrap()
            })
            .collect();
        let mut batched = Vec::new();
        world
            .count_held_poses(
                &plugins,
                held,
                &poses,
                near,
                &mut batched,
                &mut scratch,
                &mut probes,
            )
            .unwrap();
        assert_eq!(counted, proposed);
        assert_eq!(batched, proposed);
        assert!(proposed.iter().filter(|&&count| count > 0).count() >= 4);
        assert!(proposed.contains(&2));
        assert_eq!(world.connectors().len(), 6);

        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(HeldPins("held-pins"))).unwrap();
        registry.add(Box::new(HeldPins("same-pins"))).unwrap();
        let twins = LayoutPlugins::new(registry.seal().unwrap());
        assert_eq!(propose_each(&twins, &mut proposals), proposed);
        let counted_by_twins: Vec<u32> = poses
            .iter()
            .map(|&pose| {
                world
                    .count_held(&twins, held.at(pose), near, &mut scratch, &mut probes)
                    .unwrap()
            })
            .collect();
        world
            .count_held_poses(
                &twins,
                held,
                &poses,
                near,
                &mut batched,
                &mut scratch,
                &mut probes,
            )
            .unwrap();
        assert_eq!(counted_by_twins, proposed);
        assert_eq!(batched, proposed);

        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(HeldPins("held-pins"))).unwrap();
        registry.add(Box::new(CountsSeven)).unwrap();
        let both = LayoutPlugins::new(registry.seal().unwrap());
        world
            .count_held_poses(
                &both,
                held,
                &poses,
                near,
                &mut batched,
                &mut scratch,
                &mut probes,
            )
            .unwrap();
        assert_eq!(
            batched,
            proposed.iter().map(|count| count + 7).collect::<Vec<_>>()
        );
        assert_eq!(
            world.count_held_poses(
                &both,
                HeldPart {
                    part: PartKey(3),
                    ..held
                },
                &poses,
                near,
                &mut batched,
                &mut scratch,
                &mut probes
            ),
            Err(WorldError::UnknownPart(PartKey(3)))
        );
    }

    #[test]
    fn poses_held_faces_exactly_as_placing_them_would() {
        let mut world = World::default();
        let faces: Vec<RecordFace> = Axis::ALL
            .iter()
            .enumerate()
            .map(|(k, &axis)| {
                let k = k as i32;
                pin(k as u32, axis, [k * 37 - 90, k * 11 - 40, 160 - k * 53])
            })
            .collect();
        world.load_part(PartKey(5), &faces).unwrap();
        let mut placed = Vec::new();
        for (k, turn) in QuarterTurn::ALL.into_iter().enumerate() {
            let k = k as i32;
            let pose = LatticePose::new(k * 30 - 50, 70 - k * 20, k - 2, turn);
            let held = HeldView {
                placement: PlacementId(7),
                part: PartKey(5),
                faces: world.faces(PartKey(5)).unwrap(),
                pose,
                carried: &[],
            };
            let shown: Vec<PlacedFace> = held.posed().collect();
            world.place(PlacementId(7), PartKey(5), pose).unwrap();
            world.connectors().of(PlacementId(7), &mut placed);
            assert_eq!(shown, placed);
            world.unplace(PlacementId(7)).unwrap();
        }
    }

    #[test]
    fn refuses_a_pose_past_its_reach_when_placing_any_part_holding_or_counting_and_joins_at_the_last_stud_in_reach(
    ) {
        let reach_ldu = crate::units::REACH_SIXTEENTHS / crate::units::SIXTEENTHS_PER_LDU;
        let edge = reach_ldu - reach_ldu % crate::units::STUD_LDU;
        let past = 134_217_740;
        let plugins = held_pins();
        let world_at = |x: i32| {
            let mut world = World::default();
            world
                .load_part(PartKey(1), &[hole(0, Axis::PosX, [320, 160, 0])])
                .unwrap();
            world
                .load_part(PartKey(2), &[pin(4, Axis::NegX, [0, 160, 0])])
                .unwrap();
            world
                .place(
                    PlacementId(10),
                    PartKey(1),
                    LatticePose::new(x - 20, 0, 0, QuarterTurn::R0),
                )
                .unwrap();
            world
        };
        let held_at = |x: i32| Held {
            placement: PlacementId(99),
            part: PartKey(2),
            pose: LatticePose::new(x, 0, 0, QuarterTurn::R0),
        };
        let near_x = |x: i32| Region {
            min: [x * SIXTEENTHS_PER_LDU - 2000, -2000, -2000],
            max: [x * SIXTEENTHS_PER_LDU + 2000, 2000, 2000],
        };
        let joins = |world: &World, x: i32| {
            let mut proposals = Proposals::default();
            world
                .propose_held(
                    &plugins,
                    held_at(x),
                    near_x(x),
                    &mut proposals,
                    &mut Probes::default(),
                )
                .unwrap();
            let count = world
                .count_held(
                    &plugins,
                    held_at(x),
                    near_x(x),
                    &mut Proposals::default(),
                    &mut Probes::default(),
                )
                .unwrap();
            (
                proposals
                    .completions
                    .iter()
                    .map(|c| c.joins)
                    .collect::<Vec<_>>(),
                count,
            )
        };
        let at_origin = joins(&world_at(20), 20);
        assert_eq!(at_origin.1, 1);
        let mut world = world_at(edge);
        assert_eq!(joins(&world, edge), at_origin);
        let far = LatticePose::new(past, 0, 0, QuarterTurn::R0);
        assert_eq!(
            world.place(PlacementId(11), PartKey(1), far),
            Err(WorldError::PoseOutOfReach(far))
        );
        assert_eq!(world.load_part(PartKey(3), &[]), Ok(0));
        assert_eq!(
            world.place(PlacementId(12), PartKey(3), far),
            Err(WorldError::PoseOutOfReach(far))
        );
        assert_eq!(
            world.unplace(PlacementId(12)),
            Err(WorldError::UnknownPlacement(PlacementId(12)))
        );
        assert_eq!(world.connectors().len(), 1);
        assert_eq!(
            world.propose_held(
                &plugins,
                held_at(past),
                near_x(edge),
                &mut Proposals::default(),
                &mut Probes::default()
            ),
            Err(WorldError::PoseOutOfReach(far))
        );
        assert_eq!(
            world.count_held(
                &plugins,
                held_at(past),
                near_x(edge),
                &mut Proposals::default(),
                &mut Probes::default()
            ),
            Err(WorldError::PoseOutOfReach(far))
        );
        let mut counts = Vec::new();
        assert_eq!(
            world.count_held_poses(
                &plugins,
                HeldPart {
                    placement: PlacementId(99),
                    part: PartKey(2)
                },
                &[held_at(edge).pose, far],
                near_x(edge),
                &mut counts,
                &mut Proposals::default(),
                &mut Probes::default()
            ),
            Err(WorldError::PoseOutOfReach(far))
        );
    }

    #[test]
    fn runs_every_bridge_over_the_placed_faces_and_returns_one_sorted_list() {
        let mut world = World::default();
        let brick = [
            hole(0, Axis::PosX, [320, 160, 0]),
            hole(1, Axis::NegX, [-320, 160, 0]),
        ];
        assert_eq!(world.load_part(PartKey(1), &brick), Ok(2));
        world
            .place(
                PlacementId(10),
                PartKey(1),
                LatticePose::new(0, 0, 0, QuarterTurn::R0),
            )
            .unwrap();
        world
            .place(
                PlacementId(11),
                PartKey(1),
                LatticePose::new(40, 0, 0, QuarterTurn::R0),
            )
            .unwrap();
        let plugins = plugins(vec![
            FacingHoles {
                id: "zeta",
                rank: 1,
            },
            FacingHoles {
                id: "alpha",
                rank: 0,
            },
            FacingHoles {
                id: "unmet",
                rank: -1,
            },
        ]);
        let near = Region {
            min: [-2000, -2000, -2000],
            max: [2000, 2000, 2000],
        };
        let mut proposals = Proposals::default();
        let mut probes = Probes::default();
        world.propose(&plugins, near, &mut proposals, &mut probes);
        let ranks: Vec<i32> = proposals
            .completions
            .iter()
            .map(|completion| completion.rank[0])
            .collect();
        assert_eq!(ranks, [0, 1]);
        let facing = [
            (PlacementId(10), ConnectorId(0)),
            (PlacementId(11), ConnectorId(1)),
        ];
        assert_eq!(proposals.completions[0].joins, facing);
        assert_eq!(proposals.completions[0].origin(), Some([320, 160, 0]));
        assert_eq!(proposals.unmet, [UnmetJoin { joins: facing }]);
        assert_eq!(probes.pairs_tested, 18);
        world.unplace(PlacementId(11)).unwrap();
        world.propose(&plugins, near, &mut proposals, &mut probes);
        assert!(proposals.completions.is_empty() && proposals.unmet.is_empty());
    }

    #[test]
    fn refuses_placing_an_unknown_part_twice_placed_ids_and_reloading_a_placed_part_differently() {
        let mut world = World::default();
        let pose = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        assert_eq!(
            world.place(PlacementId(1), PartKey(2), pose),
            Err(WorldError::UnknownPart(PartKey(2)))
        );
        let one = [hole(0, Axis::PosY, [0, 0, 0])];
        world.load_part(PartKey(2), &one).unwrap();
        world.place(PlacementId(1), PartKey(2), pose).unwrap();
        assert_eq!(
            world.place(PlacementId(1), PartKey(2), pose),
            Err(WorldError::PlacedTwice(PlacementId(1)))
        );
        assert_eq!(world.load_part(PartKey(2), &one), Ok(1));
        let other = [hole(0, Axis::NegY, [0, 0, 0])];
        assert_eq!(
            world.load_part(PartKey(2), &other),
            Err(WorldError::PartPlaced(PartKey(2)))
        );
        assert!(!world.unload_part(PartKey(2)));
        assert_eq!(
            world.unplace(PlacementId(9)),
            Err(WorldError::UnknownPlacement(PlacementId(9)))
        );
        world.unplace(PlacementId(1)).unwrap();
        assert!(world.unload_part(PartKey(2)));
    }
}
