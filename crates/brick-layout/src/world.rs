use rustc_hash::FxHashMap;

use crate::bridge::{Proposals, Unchecked, WorldView};
use crate::connector_words::{decode, WordsError};
use crate::face::Face;
use crate::ids::{PartKey, PlacementId};
use crate::placed::{PlacedConnectors, Region};
use crate::plugin::LayoutPlugins;
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::shapes::ShapeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorldError {
    Words(WordsError),
    PartPlaced(PartKey),
    UnknownPart(PartKey),
    PlacedTwice(PlacementId),
    UnknownPlacement(PlacementId),
}

#[derive(Default)]
pub struct World {
    parts: FxHashMap<PartKey, Box<[Face]>>,
    shapes: ShapeSet,
    placed: PlacedConnectors,
    placements: FxHashMap<PlacementId, PartKey>,
}

impl World {
    pub fn load_part(&mut self, part: PartKey, words: &[u32]) -> Result<usize, WorldError> {
        let record = decode(words).map_err(WorldError::Words)?;
        let faces: Box<[Face]> = record
            .into_iter()
            .map(|face| Face {
                connector: face.connector,
                gender: face.gender,
                axis: face.axis,
                origin: face.origin,
                shape: self.shapes.intern(face.shape),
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
        if self.placements.contains_key(&placement) {
            return Err(WorldError::PlacedTwice(placement));
        }
        let faces = self.parts.get(&part).ok_or(WorldError::UnknownPart(part))?;
        self.placed.insert(placement, pose, faces);
        self.placements.insert(placement, part);
        Ok(())
    }

    pub fn unplace(&mut self, placement: PlacementId) -> Result<(), WorldError> {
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

    pub fn propose(
        &self,
        plugins: &LayoutPlugins,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    ) {
        out.clear();
        let view = WorldView {
            connectors: &self.placed,
            shapes: &self.shapes,
            collide: &Unchecked,
            support: &Unchecked,
        };
        for plugin in plugins.iter() {
            if let Some(bridge) = plugin.bridge() {
                bridge.propose(&view, near, out, probes);
            }
        }
        out.settle();
    }

    fn is_placed(&self, part: PartKey) -> bool {
        self.placements.values().any(|&placed| placed == part)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::axis::Axis;
    use crate::bridge::{Bridge, Completion, UnmetJoin};
    use crate::connector_words::encode;
    use crate::face::{Gender, RecordFace};
    use crate::ids::ConnectorId;
    use crate::orientation::Orientation;
    use crate::plugin::{LayoutPlugin, PluginRefusal};
    use crate::shapes::{Section, Shape};
    use crate::turn::QuarterTurn;
    use brick_plugin::{Described, Descriptor, PluginId, Registry};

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
        fn load(&mut self, _part: PartKey, _words: &[u32]) -> Result<(), PluginRefusal> {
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
            shape: Shape {
                caps: 0,
                slide: true,
                group: None,
                sections: Box::new([Section {
                    code: 0,
                    size: 6.0,
                    length: 16.0,
                }]),
            },
        }
    }

    fn plugins(bridges: Vec<FacingHoles>) -> LayoutPlugins {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        for bridge in bridges {
            registry.add(Box::new(bridge)).unwrap();
        }
        LayoutPlugins::new(registry.seal().unwrap())
    }

    #[test]
    fn runs_every_bridge_over_the_placed_faces_and_returns_one_sorted_list() {
        let mut world = World::default();
        let brick = encode(&[
            hole(0, Axis::PosX, [320, 160, 0]),
            hole(1, Axis::NegX, [-320, 160, 0]),
        ]);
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
        assert_eq!(proposals.completions[0].origin(), [320, 160, 0]);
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
        let one = encode(&[hole(0, Axis::PosY, [0, 0, 0])]);
        world.load_part(PartKey(2), &one).unwrap();
        world.place(PlacementId(1), PartKey(2), pose).unwrap();
        assert_eq!(
            world.place(PlacementId(1), PartKey(2), pose),
            Err(WorldError::PlacedTwice(PlacementId(1)))
        );
        assert_eq!(world.load_part(PartKey(2), &one), Ok(1));
        let other = encode(&[hole(0, Axis::NegY, [0, 0, 0])]);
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
