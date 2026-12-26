use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile_cli::layout_inputs;
use brick_connect::{
    engaged_offset, FacePose, Gender as SnapGender, MatingFace, PosedFace, SnapShape,
};
use brick_layout::bridge::Unchecked;
use brick_layout::{
    Axis, Bridge, Collide, Completion, ConnectorId, Gender, Held, HeldView, LatticePose,
    LayoutPlugin, LayoutPlugins, PartKey, PlacedFace, PlacementId, Probes, Proposals, RecordFace,
    Region, World, WorldView,
};
use brick_math::units::NEAR_MARGIN_SIXTEENTHS;
use brick_pins::{Pins, FORMAT};
use brick_plugin::Registry;

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn fixture(path: &str) -> String {
    fs::read_to_string(root().join(path)).expect("the fixture exists")
}

pub fn part_faces<'a>(
    parts: impl IntoIterator<Item = &'a str>,
) -> BTreeMap<String, Vec<MatingFace>> {
    layout_inputs::part_faces(&root(), parts).expect("the pinned parts extract")
}

pub fn library_faces(paths: impl IntoIterator<Item = String>) -> BTreeMap<String, Vec<MatingFace>> {
    layout_inputs::library_faces(&root(), paths).expect("the pinned files extract")
}

pub fn model_parts(source: &str) -> BTreeSet<String> {
    layout_inputs::model_parts(source).expect("the model bakes")
}

pub fn model_faces(source: &str, parts: &BTreeMap<String, Vec<MatingFace>>) -> Vec<MatingFace> {
    layout_inputs::model_faces(source, parts).expect("the model's faces place exactly")
}

pub fn record_faces(faces: &[MatingFace]) -> Vec<RecordFace> {
    layout_inputs::record_faces(faces).expect("every face's shape reads")
}

fn snap_gender(gender: Gender) -> SnapGender {
    match gender {
        Gender::Male => SnapGender::Male,
        Gender::Female => SnapGender::Female,
    }
}

fn face_pose(axis: Axis, origin: [i32; 3]) -> FacePose {
    FacePose {
        sixteenths: origin,
        direction: axis.code(),
    }
}

#[derive(Default)]
pub struct Scene {
    pub world: World,
    pub pins: Pins,
    keys: BTreeMap<String, PartKey>,
    faces: BTreeMap<PartKey, Vec<RecordFace>>,
}

impl Scene {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(&mut self, name: &str, faces: &[MatingFace]) -> PartKey {
        let key = *self
            .keys
            .entry(name.to_string())
            .or_insert(PartKey(self.faces.len() as u64 + 1));
        let record = record_faces(faces);
        self.world
            .load_part(key, &record)
            .expect("the world loads the part");
        self.pins.load(key, &record).expect("pins loads the part");
        self.faces.insert(key, record);
        key
    }

    pub fn name(&self, key: PartKey) -> &str {
        self.keys
            .iter()
            .find(|(_, held)| **held == key)
            .map(|(name, _)| name.as_str())
            .expect("a loaded part")
    }

    pub fn place(&mut self, placement: u32, part: PartKey, pose: LatticePose) {
        self.world
            .place(PlacementId(placement), part, pose)
            .expect("the part is loaded and the placement new");
    }

    pub fn near(&self, part: PartKey, pose: LatticePose) -> Region {
        let mut min = [i32::MAX; 3];
        let mut max = [i32::MIN; 3];
        for face in self.world.faces(part).expect("the held part is loaded") {
            let (x, y, z) = pose
                .place((face.origin[0], face.origin[1], face.origin[2]))
                .expect("a held face is within reach");
            for (k, at) in [x, y, z].into_iter().enumerate() {
                min[k] = min[k].min(at - NEAR_MARGIN_SIXTEENTHS);
                max[k] = max[k].max(at + NEAR_MARGIN_SIXTEENTHS);
            }
        }
        Region { min, max }
    }

    pub fn hold(&self, held: Held) -> (Proposals, Probes) {
        self.hold_among(held, &Unchecked)
    }

    pub fn hold_among(&self, held: Held, collide: &dyn Collide) -> (Proposals, Probes) {
        let mut out = Proposals::default();
        let mut probes = Probes::default();
        let view = WorldView {
            connectors: self.world.connectors(),
            shapes: self.world.shapes(),
            held: Some(HeldView {
                placement: held.placement,
                part: held.part,
                faces: self
                    .world
                    .faces(held.part)
                    .expect("the held part is loaded"),
                pose: held.pose,
                carried: &[],
            }),
            collide,
            support: &Unchecked,
        };
        self.pins.propose(
            &view,
            self.near(held.part, held.pose),
            &mut out,
            &mut probes,
        );
        out.settle();
        (out, probes)
    }

    pub fn count_held(&self, held: Held) -> u32 {
        let view = WorldView {
            connectors: self.world.connectors(),
            shapes: self.world.shapes(),
            held: Some(HeldView {
                placement: held.placement,
                part: held.part,
                faces: self
                    .world
                    .faces(held.part)
                    .expect("the held part is loaded"),
                pose: held.pose,
                carried: &[],
            }),
            collide: &Unchecked,
            support: &Unchecked,
        };
        self.pins
            .count(
                &view,
                self.near(held.part, held.pose),
                &mut Probes::default(),
            )
            .expect("pins counts its own joins")
    }

    pub fn hold_everywhere(&self, held: Held) -> (Proposals, u32) {
        let everywhere = Region {
            min: [i32::MIN; 3],
            max: [i32::MAX; 3],
        };
        let view = WorldView {
            connectors: self.world.connectors(),
            shapes: self.world.shapes(),
            held: Some(HeldView {
                placement: held.placement,
                part: held.part,
                faces: self
                    .world
                    .faces(held.part)
                    .expect("the held part is loaded"),
                pose: held.pose,
                carried: &[],
            }),
            collide: &Unchecked,
            support: &Unchecked,
        };
        let mut out = Proposals::default();
        self.pins
            .propose(&view, everywhere, &mut out, &mut Probes::default());
        out.settle();
        let count = self
            .pins
            .count(&view, everywhere, &mut Probes::default())
            .expect("pins counts its own joins");
        (out, count)
    }

    pub fn propose_placed(&self, held: Held) -> Proposals {
        let mut out = Proposals::default();
        let view = WorldView {
            connectors: self.world.connectors(),
            shapes: self.world.shapes(),
            held: None,
            collide: &Unchecked,
            support: &Unchecked,
        };
        self.pins.propose(
            &view,
            self.near(held.part, held.pose),
            &mut out,
            &mut Probes::default(),
        );
        out.settle();
        out
    }

    pub fn hold_through_registry(&self, held: Held) -> Proposals {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(Pins::new())).expect("pins registers");
        let mut plugins = LayoutPlugins::new(registry.seal().expect("the registry seals"));
        for (key, record) in &self.faces {
            plugins
                .load("pins", FORMAT, *key, record)
                .expect("pins admits its own format");
        }
        let mut out = Proposals::default();
        self.world
            .propose_held(
                &plugins,
                held,
                self.near(held.part, held.pose),
                &mut out,
                &mut Probes::default(),
            )
            .expect("the held part is loaded");
        out
    }

    pub fn hold_group(&self, held: Held) -> (Proposals, u32) {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(Pins::new())).expect("pins registers");
        let mut plugins = LayoutPlugins::new(registry.seal().expect("the registry seals"));
        for (key, record) in &self.faces {
            plugins
                .load("pins", FORMAT, *key, record)
                .expect("pins admits its own format");
        }
        let everywhere = Region {
            min: [i32::MIN; 3],
            max: [i32::MAX; 3],
        };
        let mut out = Proposals::default();
        self.world
            .propose_held(&plugins, held, everywhere, &mut out, &mut Probes::default())
            .expect("the held part is loaded");
        let mut scratch = Proposals::default();
        let count = self
            .world
            .count_held(
                &plugins,
                held,
                everywhere,
                &mut scratch,
                &mut Probes::default(),
            )
            .expect("the held part is loaded");
        (out, count)
    }

    fn face_at(&self, placement: PlacementId, connector: ConnectorId, held: Held) -> PlacedFace {
        let mut faces = Vec::new();
        self.world.connectors().of(placement, &mut faces);
        if placement == held.placement {
            faces = self
                .world
                .faces(held.part)
                .expect("the held part is loaded")
                .iter()
                .map(|face| PlacedFace::posed(held.placement, held.pose, face))
                .collect::<Option<Vec<_>>>()
                .expect("a held face is within reach");
        }
        *faces
            .iter()
            .find(|face| face.connector == connector)
            .expect("a joined face is placed or held")
    }

    pub fn engages_both_holes(&self, completion: &Completion, held: Held) -> bool {
        let shapes = self.world.shapes();
        let origin = completion.origin().expect("a completion is within reach");
        let pin: Vec<(Gender, FacePose, SnapShape)> = self
            .world
            .faces(completion.part)
            .expect("the pin is loaded")
            .iter()
            .map(|face| {
                let turned = completion.frame.orientation.apply(face.axis.unit());
                let axis = Axis::from_unit(turned).expect("a turned unit");
                let (x, y, z) = completion.frame.orientation.apply((
                    face.origin[0],
                    face.origin[1],
                    face.origin[2],
                ));
                let at = [x + origin[0], y + origin[1], z + origin[2]];
                let shape = shapes.get(face.shape).expect("an interned shape").clone();
                (face.gender, face_pose(axis, at), shape)
            })
            .collect();
        completion.joins.iter().all(|&(placement, connector)| {
            let hole = self.face_at(placement, connector, held);
            let hole_shape = shapes.get(hole.shape).expect("an interned shape");
            pin.iter().any(|(gender, pose, shape)| {
                engaged_offset(
                    PosedFace {
                        gender: snap_gender(*gender),
                        pose: *pose,
                        shape,
                    },
                    PosedFace {
                        gender: SnapGender::Female,
                        pose: face_pose(hole.axis, hole.origin),
                        shape: hole_shape,
                    },
                )
                .is_some()
            })
        })
    }
}
