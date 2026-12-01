use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::connect::{
    engaged_offset, published_faces, ConnectorExtractor, FacePose, FaceSection,
    Gender as SnapGender, InferredFeatures, MatingFace, PosedFace, PrimitiveConnectors,
    PrimitiveTable, ShadowPatches, ShadowSnaps, SnapShape,
};
use brick_compile::identify::SIXTEENTHS_PER_LDU;
use brick_compile::model::bake_model;
use brick_compile_cli::{read_json, read_section_vocabulary, verified_patch_paths, LazyLibrary};
use brick_layout::bridge::Unchecked;
use brick_layout::connector_words::{encode, CONNECTOR_WORDS_FORMAT};
use brick_layout::face::RecordFace;
use brick_layout::{
    Axis, Bridge, Collide, Completion, ConnectorId, Gender, LatticePose, LayoutPlugin,
    LayoutPlugins, PartKey, PlacedFace, PlacementId, Probes, Proposals, Region, Section, Shape,
    World, WorldView,
};
use brick_pins::Pins;
use brick_plugin::Registry;

const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn fixture(path: &str) -> String {
    fs::read_to_string(root().join(path)).expect("the fixture exists")
}

pub fn part_faces<'a>(
    parts: impl IntoIterator<Item = &'a str>,
) -> BTreeMap<String, Vec<MatingFace>> {
    library_faces(parts.into_iter().map(|part| format!("parts/{part}")))
        .into_iter()
        .map(|(path, faces)| (path.trim_start_matches("parts/").to_string(), faces))
        .collect()
}

pub fn library_faces(paths: impl IntoIterator<Item = String>) -> BTreeMap<String, Vec<MatingFace>> {
    let root = root();
    let library = LazyLibrary::new(root.join(".cache/ldraw"));
    let shadow = LazyLibrary::new(root.join(".cache/ldcad-shadow-bundle"));
    let patch_root = root.join("tools/asset-pipeline/shadow-patches");
    let patches = LazyLibrary::new(patch_root.clone());
    let verified = verified_patch_paths(
        &read_json(&patch_root.join("manifest.json")).expect("the patch manifest reads"),
    );
    let inferred = read_json(&root.join("tools/asset-pipeline/inferred-connectors.json"))
        .expect("the inferred connector settings read");
    let probe = inferred["cavityProbe"]
        .as_str()
        .expect("a cavity probe part")
        .to_string();
    let table = PrimitiveTable::from_json(
        &read_json(&root.join("tools/asset-pipeline/primitive-connectors.json"))
            .expect("the primitive table reads"),
    )
    .expect("the primitive table parses");
    let vocabulary =
        read_section_vocabulary(&root.join("tools/asset-pipeline/section-vocabulary.json"))
            .expect("the section vocabulary reads");
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patches,
            verified: &verified,
        }),
        PrimitiveConnectors::new(&library, table),
        InferredFeatures::new(&library, vocabulary, &probe).expect("the inferred features build"),
    );
    paths
        .into_iter()
        .map(|path| {
            let extraction = extractor.extract(&path);
            let faces = published_faces(&extraction)
                .into_iter()
                .map(|published| published.face)
                .collect();
            (path, faces)
        })
        .collect()
}

fn exact_unit(value: f64) -> i32 {
    [-1, 0, 1]
        .into_iter()
        .find(|&unit| f64::from(unit) == value)
        .unwrap_or_else(|| panic!("rotation entry {value} is not -1, 0 or 1"))
}

fn exact_sixteenths(ldu: f64) -> i32 {
    let sixteenths = ldu * f64::from(SIXTEENTHS_PER_LDU);
    assert_eq!(
        sixteenths,
        sixteenths.round(),
        "{ldu} LDU is off the sixteenth grid"
    );
    sixteenths as i32
}

fn moved_face(face: &MatingFace, rotation: [i32; 9], translation: [i32; 3]) -> MatingFace {
    let turn = |v: [i32; 3]| -> [i32; 3] {
        [0, 1, 2].map(|row| {
            (0..3)
                .map(|column| rotation[row * 3 + column] * v[column])
                .sum()
        })
    };
    let mut moved = face.clone();
    moved.sixteenths = face.sixteenths.map(|at| {
        let turned = turn(at);
        [0, 1, 2].map(|k| turned[k] + translation[k])
    });
    moved.direction = face.direction.and_then(Axis::from_code).map(|axis| {
        let (x, y, z) = axis.unit();
        let [tx, ty, tz] = turn([x, y, z]);
        Axis::from_unit((tx, ty, tz)).expect("a turned unit").code()
    });
    moved
}

pub fn model_parts(source: &str) -> BTreeSet<String> {
    bake_model(source)
        .expect("the model bakes")
        .instances
        .into_iter()
        .map(|instance| instance.part.to_lowercase())
        .collect()
}

pub fn model_faces(source: &str, parts: &BTreeMap<String, Vec<MatingFace>>) -> Vec<MatingFace> {
    let model = bake_model(source).expect("the model bakes");
    let mut faces = Vec::new();
    for instance in &model.instances {
        let m = instance.matrix.m;
        let rotation = ROTATION_ENTRIES.map(|at| exact_unit(m[at]));
        let translation = TRANSLATION_ENTRIES.map(|at| exact_sixteenths(m[at]));
        let own = parts
            .get(&instance.part.to_lowercase())
            .unwrap_or_else(|| panic!("{} was extracted", instance.part));
        faces.extend(
            own.iter()
                .map(|face| moved_face(face, rotation, translation)),
        );
    }
    faces
}

pub fn connector_words(faces: &[MatingFace]) -> Vec<u32> {
    let record: Vec<RecordFace> = faces
        .iter()
        .filter_map(|face| {
            let [x, y, z] = face.sixteenths?;
            let axis = face.direction.and_then(Axis::from_code)?;
            Some((face, [x, y, z], axis))
        })
        .enumerate()
        .map(|(index, (face, origin, axis))| RecordFace {
            connector: ConnectorId(index as u32),
            gender: match face.gender {
                SnapGender::Male => Gender::Male,
                SnapGender::Female => Gender::Female,
            },
            axis,
            origin,
            shape: Shape {
                caps: face.caps,
                slide: face.slide,
                group: face.group.as_deref().map(Into::into),
                sections: face
                    .sections
                    .iter()
                    .map(|section| Section {
                        code: section.code,
                        size: section.size,
                        length: section.length,
                    })
                    .collect(),
            },
        })
        .collect();
    encode(&record)
}

fn snap_shape(shape: &Shape) -> SnapShape {
    let sections: Vec<FaceSection> = shape
        .sections
        .iter()
        .map(|section| FaceSection {
            code: section.code,
            size: section.size,
            length: section.length,
        })
        .collect();
    SnapShape::new(shape.caps, shape.slide, shape.group.as_deref(), &sections)
        .expect("a loaded shape reads")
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

const NEAR_MARGIN: i32 = 16;

#[derive(Default)]
pub struct Scene {
    pub world: World,
    pub pins: Pins,
    keys: BTreeMap<String, PartKey>,
    words: BTreeMap<PartKey, Vec<u32>>,
}

impl Scene {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(&mut self, name: &str, faces: &[MatingFace]) -> PartKey {
        let key = *self
            .keys
            .entry(name.to_string())
            .or_insert(PartKey(self.words.len() as u64 + 1));
        let words = connector_words(faces);
        self.world
            .load_part(key, &words)
            .expect("the world loads the part");
        self.pins.load(key, &words).expect("pins loads the part");
        self.words.insert(key, words);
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

    pub fn unplace(&mut self, placement: u32) {
        self.world
            .unplace(PlacementId(placement))
            .expect("the placement exists");
    }

    pub fn near(&self, placement: u32) -> Region {
        let mut faces = Vec::new();
        self.world
            .connectors()
            .of(PlacementId(placement), &mut faces);
        let mut min = [i32::MAX; 3];
        let mut max = [i32::MIN; 3];
        for face in &faces {
            for k in 0..3 {
                min[k] = min[k].min(face.origin[k] - NEAR_MARGIN);
                max[k] = max[k].max(face.origin[k] + NEAR_MARGIN);
            }
        }
        Region { min, max }
    }

    pub fn propose(&self, held: u32) -> (Proposals, Probes) {
        self.propose_among(held, &Unchecked)
    }

    pub fn propose_among(&self, held: u32, collide: &dyn Collide) -> (Proposals, Probes) {
        let mut out = Proposals::default();
        let mut probes = Probes::default();
        let view = WorldView {
            connectors: self.world.connectors(),
            shapes: self.world.shapes(),
            collide,
            support: &Unchecked,
        };
        self.pins
            .propose(&view, self.near(held), &mut out, &mut probes);
        out.settle();
        (out, probes)
    }

    pub fn propose_through_registry(&self, held: u32) -> Proposals {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(Pins::new())).expect("pins registers");
        let mut plugins = LayoutPlugins::new(registry.seal().expect("the registry seals"));
        for (key, words) in &self.words {
            plugins
                .load("pins", CONNECTOR_WORDS_FORMAT, *key, words)
                .expect("pins admits its own format");
        }
        let mut out = Proposals::default();
        let mut probes = Probes::default();
        self.world
            .propose(&plugins, self.near(held), &mut out, &mut probes);
        out
    }

    fn placed_face(&self, placement: PlacementId, connector: ConnectorId) -> PlacedFace {
        let mut faces = Vec::new();
        self.world.connectors().of(placement, &mut faces);
        *faces
            .iter()
            .find(|face| face.connector == connector)
            .expect("a joined face is placed")
    }

    pub fn engages_both_holes(&self, completion: &Completion) -> bool {
        let shapes = self.world.shapes();
        let origin = completion.origin();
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
                let shape = snap_shape(shapes.get(face.shape).expect("an interned shape"));
                (face.gender, face_pose(axis, at), shape)
            })
            .collect();
        completion.joins.iter().all(|&(placement, connector)| {
            let hole = self.placed_face(placement, connector);
            let hole_shape = snap_shape(shapes.get(hole.shape).expect("an interned shape"));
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
                        shape: &hole_shape,
                    },
                )
                .is_some()
            })
        })
    }
}
