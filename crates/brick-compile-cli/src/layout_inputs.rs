use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use brick_connect::{Gender as SnapGender, MatingFace};
use brick_extract::{
    published_faces, ConnectorExtractor, InferredFeatures, PrimitiveConnectors, PrimitiveTable,
    ShadowPatches, ShadowSnaps,
};
use brick_layout::{Axis, ConnectorId, Gender, RecordFace, Section, Shape};
use brick_ldraw::model::bake_model;
use brick_math::units::SIXTEENTHS_PER_LDU;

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

fn record_face(connector: usize, face: &MatingFace) -> Option<RecordFace> {
    Some(RecordFace {
        connector: ConnectorId(u32::try_from(connector).ok()?),
        gender: match face.gender {
            SnapGender::Male => Gender::Male,
            SnapGender::Female => Gender::Female,
        },
        axis: face.direction.and_then(Axis::from_code)?,
        origin: face.sixteenths?,
        shape: Shape {
            caps: face.caps,
            slide: face.slide,
            group: face
                .group
                .as_deref()
                .filter(|group| !group.is_empty())
                .map(Into::into),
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
}

pub fn record_faces(faces: &[MatingFace]) -> Vec<RecordFace> {
    faces
        .iter()
        .enumerate()
        .filter_map(|(connector, face)| record_face(connector, face))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::{FaceSection, Source, Status};

    const UP: u8 = 2;

    fn face(sixteenths: Option<[i32; 3]>, direction: Option<u8>) -> MatingFace {
        MatingFace {
            source: Source::Shadow,
            status: Status::Verified,
            group: None,
            gender: SnapGender::Female,
            origin: [0.0, 0.0, 0.0],
            axis: [0.0, -1.0, 0.0],
            sixteenths,
            direction,
            sections: vec![FaceSection {
                code: 0,
                size: 6.0,
                length: 4.0,
            }],
            caps: 0,
            slide: false,
            piece: 0,
        }
    }

    fn connectors(faces: &[MatingFace]) -> Vec<u32> {
        record_faces(faces)
            .iter()
            .map(|face| face.connector.0)
            .collect()
    }

    #[test]
    fn names_each_connector_by_its_row_in_the_record_past_a_free_face() {
        let faces = [face(None, None), face(Some([0, 128, 0]), Some(UP))];
        assert_eq!(connectors(&faces), [1]);
    }

    #[test]
    fn names_each_connector_by_its_row_in_the_record_past_a_face_with_no_axis() {
        let faces = [
            face(Some([0, 0, 0]), None),
            face(Some([0, 128, 0]), Some(UP)),
        ];
        assert_eq!(connectors(&faces), [1]);
    }
}
