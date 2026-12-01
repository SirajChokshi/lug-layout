use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use brick_compile::connect::{
    published_faces, ConnectorExtractor, Gender as SnapGender, InferredFeatures, MatingFace,
    PrimitiveConnectors, PrimitiveTable, ShadowPatches, ShadowSnaps,
};
use brick_compile::identify::SIXTEENTHS_PER_LDU;
use brick_compile::model::bake_model;
use brick_layout::connector_words::encode;
use brick_layout::face::RecordFace;
use brick_layout::{Axis, ConnectorId, Gender, Section, Shape};

use crate::{read_json, read_section_vocabulary, verified_patch_paths, LazyLibrary};

const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];
const PART_FOLDER: &str = "parts/";

pub fn library_faces(
    root: &Path,
    paths: impl IntoIterator<Item = String>,
) -> Result<BTreeMap<String, Vec<MatingFace>>, String> {
    let library = LazyLibrary::new(root.join(".cache/ldraw"));
    let shadow = LazyLibrary::new(root.join(".cache/ldcad-shadow-bundle"));
    let patch_root = root.join("tools/asset-pipeline/shadow-patches");
    let patches = LazyLibrary::new(patch_root.clone());
    let verified = verified_patch_paths(&read_json(&patch_root.join("manifest.json"))?);
    let inferred = read_json(&root.join("tools/asset-pipeline/inferred-connectors.json"))?;
    let probe = inferred["cavityProbe"]
        .as_str()
        .ok_or("inferred-connectors.json names no cavityProbe")?
        .to_string();
    let table = PrimitiveTable::from_json(&read_json(
        &root.join("tools/asset-pipeline/primitive-connectors.json"),
    )?)?;
    let vocabulary =
        read_section_vocabulary(&root.join("tools/asset-pipeline/section-vocabulary.json"))?;
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patches,
            verified: &verified,
        }),
        PrimitiveConnectors::new(&library, table),
        InferredFeatures::new(&library, vocabulary, &probe)?,
    );
    Ok(paths
        .into_iter()
        .map(|path| {
            let extraction = extractor.extract(&path);
            let faces = published_faces(&extraction)
                .into_iter()
                .map(|published| published.face)
                .collect();
            (path, faces)
        })
        .collect())
}

pub fn part_faces<'a>(
    root: &Path,
    parts: impl IntoIterator<Item = &'a str>,
) -> Result<BTreeMap<String, Vec<MatingFace>>, String> {
    Ok(library_faces(
        root,
        parts.into_iter().map(|part| format!("{PART_FOLDER}{part}")),
    )?
    .into_iter()
    .map(|(path, faces)| (path.trim_start_matches(PART_FOLDER).to_string(), faces))
    .collect())
}

pub fn model_parts(source: &str) -> Result<BTreeSet<String>, String> {
    Ok(bake_model(source)
        .map_err(|error| format!("{error:?}"))?
        .instances
        .into_iter()
        .map(|instance| instance.part.to_lowercase())
        .collect())
}

fn exact_unit(value: f64) -> Result<i32, String> {
    [-1, 0, 1]
        .into_iter()
        .find(|&unit| f64::from(unit) == value)
        .ok_or_else(|| format!("rotation entry {value} is not -1, 0 or 1"))
}

fn exact_sixteenths(ldu: f64) -> Result<i32, String> {
    let sixteenths = ldu * f64::from(SIXTEENTHS_PER_LDU);
    if sixteenths != sixteenths.round() {
        return Err(format!("{ldu} LDU is off the sixteenth grid"));
    }
    Ok(sixteenths as i32)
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
    moved.direction = face.direction.and_then(Axis::from_code).and_then(|axis| {
        let (x, y, z) = axis.unit();
        let [tx, ty, tz] = turn([x, y, z]);
        Axis::from_unit((tx, ty, tz)).map(Axis::code)
    });
    moved
}

pub fn model_faces(
    source: &str,
    parts: &BTreeMap<String, Vec<MatingFace>>,
) -> Result<Vec<MatingFace>, String> {
    let model = bake_model(source).map_err(|error| format!("{error:?}"))?;
    let mut faces = Vec::new();
    for instance in &model.instances {
        let m = instance.matrix.m;
        let mut rotation = [0; 9];
        for (slot, at) in rotation.iter_mut().zip(ROTATION_ENTRIES) {
            *slot = exact_unit(m[at])?;
        }
        let mut translation = [0; 3];
        for (slot, at) in translation.iter_mut().zip(TRANSLATION_ENTRIES) {
            *slot = exact_sixteenths(m[at])?;
        }
        let own = parts
            .get(&instance.part.to_lowercase())
            .ok_or_else(|| format!("{} wasn't extracted", instance.part))?;
        faces.extend(
            own.iter()
                .map(|face| moved_face(face, rotation, translation)),
        );
    }
    Ok(faces)
}

pub fn record_words(faces: &[MatingFace]) -> Vec<u32> {
    let record: Vec<RecordFace> = faces
        .iter()
        .filter_map(|face| {
            let origin = face.sixteenths?;
            let axis = face.direction.and_then(Axis::from_code)?;
            Some((face, origin, axis))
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
