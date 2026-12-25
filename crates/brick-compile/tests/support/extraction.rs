use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

use brick_connect::{Gender, Mate, MatingFace, SnapShape};
use brick_extract::{InferredFeatures, PrimitiveConnectors, PrimitiveTable, SectionVocabulary};
use brick_ldraw::library::{resolve_reference, Lod};
use brick_ldraw::model::bake_model;
use brick_math::affine::Affine;
use brick_math::identify::{identifies, sixteenths};
use serde_json::Value;

use crate::common::MemoryLibrary;

const SEATED: i32 = 0;

pub fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

pub fn pipeline_json(file: &str) -> Value {
    serde_json::from_slice(&fs::read(repo("tools/asset-pipeline").join(file)).expect("readable"))
        .expect("pipeline input is JSON")
}

pub fn primitives(library: &MemoryLibrary) -> PrimitiveConnectors<'_, MemoryLibrary> {
    PrimitiveConnectors::new(
        library,
        PrimitiveTable::from_json(&pipeline_json("primitive-connectors.json"))
            .expect("the primitive table parses"),
    )
}

pub fn inferred(library: &MemoryLibrary) -> InferredFeatures<'_, MemoryLibrary> {
    let probe = pipeline_json("inferred-connectors.json")["cavityProbe"]
        .as_str()
        .expect("a cavity probe")
        .to_string();
    InferredFeatures::new(
        library,
        SectionVocabulary::from_json(&pipeline_json("section-vocabulary.json"))
            .expect("the vocabulary parses"),
        &probe,
    )
    .expect("the probe measures")
}

fn world(matrix: &Affine, face: &MatingFace) -> ([Option<i64>; 3], [f64; 3]) {
    (
        matrix.apply(face.origin).map(sixteenths),
        matrix.rotate(face.axis),
    )
}

pub fn seated_pairs(
    source: &str,
    library: &MemoryLibrary,
    mut faces_of: impl FnMut(&str) -> Vec<MatingFace>,
) -> BTreeSet<(usize, usize)> {
    let model = bake_model(source).expect("the user's model bakes");
    let mut by_part: HashMap<String, Vec<MatingFace>> = HashMap::new();
    let placed: Vec<Vec<MatingFace>> = model
        .instances
        .iter()
        .map(|instance| {
            let path = resolve_reference(library, Lod::Standard, &instance.part)
                .expect("the part is pinned");
            by_part
                .entry(path.clone())
                .or_insert_with(|| faces_of(&path))
                .clone()
        })
        .collect();
    let mut pairs = BTreeSet::new();
    for (m, males) in placed.iter().enumerate() {
        for (f, females) in placed.iter().enumerate().filter(|(f, _)| *f != m) {
            for male in males.iter().filter(|face| face.gender == Gender::Male) {
                for female in females.iter().filter(|face| face.gender == Gender::Female) {
                    let (male_at, male_axis) = world(&model.instances[m].matrix, male);
                    let (female_at, female_axis) = world(&model.instances[f].matrix, female);
                    let opposed = (0..3).all(|k| identifies(male_axis[k] + female_axis[k]));
                    let seats = || {
                        let male = SnapShape::of_face(male).expect("the male reads");
                        let female = SnapShape::of_face(female).expect("the female reads");
                        Mate::new(&male, &female).offsets().contains(SEATED)
                    };
                    if male_at == female_at && opposed && seats() {
                        pairs.insert((m, f));
                    }
                }
            }
        }
    }
    pairs
}
