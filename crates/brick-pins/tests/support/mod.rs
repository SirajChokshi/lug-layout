use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::connect::{
    engaged_offset, published_faces, ConnectorExtractor, FacePose, Gender, InferredFeatures,
    MatingFace, PosedFace, PrimitiveConnectors, PrimitiveTable, ShadowPatches, ShadowSnaps,
};
use brick_compile::identify::SIXTEENTHS_PER_LDU;
use brick_compile::model::bake_model;
use brick_compile_cli::{read_json, read_section_vocabulary, verified_patch_paths, LazyLibrary};
use brick_layout::{Axis, LatticePose, PartKey, PlacementId};
use brick_pins::adapter::{
    face_pose, Bridge, Collide, Completion, Completions, HeldAt, NoSolids, Probes, Region, World,
};
use brick_pins::Pins;

const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn fixture(path: &str) -> String {
    fs::read_to_string(root().join(path))
        .expect("the fixture exists")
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Held {
    pub placement: u32,
    pub part: PartKey,
    pub pose: LatticePose,
}

#[derive(Default)]
pub struct Scene {
    pub world: World,
    pub pins: Pins,
    keys: BTreeMap<String, PartKey>,
    placements: Vec<(PlacementId, PartKey, LatticePose)>,
}

impl Scene {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(&mut self, name: &str, faces: &[MatingFace]) -> PartKey {
        let key = PartKey(self.keys.len() as u64 + 1);
        self.keys.insert(name.to_string(), key);
        self.world
            .add_part(key, faces)
            .expect("the faces read as shapes");
        self.pins
            .load(key, &self.world.facts(key))
            .expect("pins loads the part");
        key
    }

    pub fn reload(&mut self, name: &str, faces: &[MatingFace]) {
        let key = self.keys[name];
        self.world
            .add_part(key, faces)
            .expect("the faces read as shapes");
        self.pins
            .load(key, &self.world.facts(key))
            .expect("pins loads the part again");
    }

    pub fn name(&self, key: PartKey) -> &str {
        self.keys
            .iter()
            .find(|(_, held)| **held == key)
            .map(|(name, _)| name.as_str())
            .expect("a loaded part")
    }

    pub fn place(&mut self, placement: u32, part: PartKey, pose: LatticePose) {
        self.world.place(PlacementId(placement), part, pose);
        self.placements.push((PlacementId(placement), part, pose));
    }

    pub fn propose(&self, held: Held) -> (Completions, Probes) {
        self.propose_among(held, &NoSolids)
    }

    pub fn propose_among(&self, held: Held, collide: &dyn Collide) -> (Completions, Probes) {
        let mut out = Completions::default();
        let mut probes = Probes::default();
        let view = self.world.view(
            Some(HeldAt {
                placement: PlacementId(held.placement),
                faces: self.world.faces(held.part),
                pose: held.pose,
            }),
            collide,
            &NoSolids,
        );
        self.pins
            .propose(&view, Region::EVERYWHERE, &mut out, &mut probes);
        (out, probes)
    }

    pub fn engages_both_holes(&self, completion: &Completion, held: Held) -> bool {
        let shapes = &self.world.shapes;
        let pin_faces: Vec<(Gender, FacePose, usize)> = self
            .world
            .faces(completion.part)
            .iter()
            .map(|face| {
                let (x, y, z) = face.axis.unit();
                let turned = completion.frame.orientation.apply((x, y, z));
                let axis = Axis::from_unit(turned).expect("a turned unit");
                (
                    face.gender,
                    face_pose(axis, completion.place(face.origin)),
                    face.shape,
                )
            })
            .collect();
        completion.joins.iter().all(|&(placement, connector)| {
            let (part, pose) = self
                .placements
                .iter()
                .find(|(id, _, _)| *id == placement)
                .map_or((held.part, held.pose), |&(_, part, pose)| (part, pose));
            let hole = self.world.faces(part)[connector.0 as usize];
            let hole_pose = face_pose(hole.axis.turned(pose.turn), pose.place(hole.origin));
            pin_faces.iter().any(|&(gender, pose, shape)| {
                engaged_offset(
                    PosedFace {
                        gender,
                        pose,
                        shape: shapes.shape(shape),
                    },
                    PosedFace {
                        gender: Gender::Female,
                        pose: hole_pose,
                        shape: shapes.shape(hole.shape),
                    },
                )
                .is_some()
            })
        })
    }
}
