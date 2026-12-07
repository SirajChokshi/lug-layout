use std::collections::{BTreeMap, BTreeSet};

use brick_ldraw::model::{
    bake_model_with, AuthoredCoordinate, AuthoredLineKind, BakeOptions, BakedModel, ModelError,
    ModelInstance,
};
use brick_math::units::SIXTEENTHS_PER_LDU;

use crate::vehicle::{face_reach, parts_join, PartFace};

const IDENTIFIED_MOVE_MARGIN_LDU: f64 = 1.0;

#[derive(Debug)]
pub enum KeptJointsError {
    Model(ModelError),
    FacesForDrawn { drawn: usize, faces: usize },
    MaskForInstances { mask: usize, instances: usize },
}

impl std::fmt::Display for KeptJointsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            KeptJointsError::Model(error) => write!(f, "{error}"),
            KeptJointsError::FacesForDrawn { drawn, faces } => write!(
                f,
                "keeping authored joints got faces for {faces} parts, but {drawn} are drawn"
            ),
            KeptJointsError::MaskForInstances { mask, instances } => write!(
                f,
                "keeping authored joints got a drawn mask for {mask} instances, but the model has {instances}"
            ),
        }
    }
}

impl From<ModelError> for KeptJointsError {
    fn from(error: ModelError) -> Self {
        KeptJointsError::Model(error)
    }
}

pub fn keep_authored_joints(
    source: &str,
    options: &BakeOptions,
    drawn: &[bool],
    faces: &[&[PartFace]],
) -> Result<BTreeSet<AuthoredCoordinate>, KeptJointsError> {
    let mut kept = options.kept_authored.clone();
    if !options.omr_authoring_identification {
        return Ok(kept);
    }
    let authored = bake_model_with(
        source,
        BakeOptions {
            omr_authoring_identification: false,
            ..options.clone()
        },
    )?;
    if drawn.len() != authored.instances.len() {
        return Err(KeptJointsError::MaskForInstances {
            mask: drawn.len(),
            instances: authored.instances.len(),
        });
    }
    let parts: Vec<usize> = drawn
        .iter()
        .enumerate()
        .filter_map(|(at, &is_drawn)| is_drawn.then_some(at))
        .collect();
    if parts.len() != faces.len() {
        return Err(KeptJointsError::FacesForDrawn {
            drawn: parts.len(),
            faces: faces.len(),
        });
    }
    let reach: Vec<Option<[[f64; 3]; 2]>> = parts
        .iter()
        .zip(faces)
        .map(|(&instance, part_faces)| faces_box(&authored.instances[instance], part_faces))
        .collect();
    let dust_only = dust_only_identification(source, options)?;
    let references = [&authored, &dust_only];
    loop {
        let identified = bake_model_with(
            source,
            BakeOptions {
                kept_authored: kept.clone(),
                ..options.clone()
            },
        )?;
        let Some(provenance) = identified.authored_identification.as_ref() else {
            return Ok(kept);
        };
        let mut moved: BTreeMap<(AuthoredLineKind, usize), Vec<(AuthoredCoordinate, bool)>> =
            BTreeMap::new();
        for (coordinate, row) in provenance.moved_rows() {
            moved
                .entry((coordinate.kind, coordinate.line))
                .or_default()
                .push((coordinate, row.printed.exact()));
        }
        let mut added = false;
        for reference in references {
            let shifted: Vec<bool> = parts
                .iter()
                .map(|&i| {
                    translation(&reference.instances[i]) != translation(&identified.instances[i])
                })
                .collect();
            for a in (0..parts.len()).filter(|&a| shifted[a]) {
                let Some(own) = reach[a] else {
                    continue;
                };
                for b in 0..parts.len() {
                    if b == a || (shifted[b] && b < a) {
                        continue;
                    }
                    if !reach[b].is_some_and(|other| overlaps(&own, &other)) {
                        continue;
                    }
                    let (i, j) = (parts[a], parts[b]);
                    let held = parts_join(
                        &reference.instances[i],
                        faces[a],
                        &reference.instances[j],
                        faces[b],
                    );
                    if !held
                        || parts_join(
                            &identified.instances[i],
                            faces[a],
                            &identified.instances[j],
                            faces[b],
                        )
                    {
                        continue;
                    }
                    for coordinate in nearest_moved(&identified, &moved, i, j) {
                        added |= kept.insert(coordinate);
                    }
                }
            }
        }
        if !added {
            return Ok(kept);
        }
    }
}

fn dust_only_identification(
    source: &str,
    options: &BakeOptions,
) -> Result<BakedModel, KeptJointsError> {
    let every_print = bake_model_with(source, options.clone())?;
    let mut kept = options.kept_authored.clone();
    if let Some(provenance) = every_print.authored_identification.as_ref() {
        kept.extend(
            provenance
                .moved_rows()
                .filter(|(_, row)| row.printed.exact())
                .map(|(coordinate, _)| coordinate),
        );
    }
    Ok(bake_model_with(
        source,
        BakeOptions {
            kept_authored: kept,
            ..options.clone()
        },
    )?)
}

fn translation(instance: &ModelInstance) -> [f64; 3] {
    [
        instance.matrix.m[3],
        instance.matrix.m[7],
        instance.matrix.m[11],
    ]
}

fn faces_box(instance: &ModelInstance, faces: &[PartFace]) -> Option<[[f64; 3]; 2]> {
    faces.iter().fold(None, |found, face| {
        let origin = instance.matrix.apply(
            face.origin
                .map(|steps| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU)),
        );
        let pad = face_reach(face) + IDENTIFIED_MOVE_MARGIN_LDU;
        let low = origin.map(|v| v - pad);
        let high = origin.map(|v| v + pad);
        Some(match found {
            None => [low, high],
            Some([min, max]) => [
                [0, 1, 2].map(|axis| min[axis].min(low[axis])),
                [0, 1, 2].map(|axis| max[axis].max(high[axis])),
            ],
        })
    })
}

fn overlaps(a: &[[f64; 3]; 2], b: &[[f64; 3]; 2]) -> bool {
    (0..3).all(|axis| a[0][axis] <= b[1][axis] && b[0][axis] <= a[1][axis])
}

fn line_chain(model: &BakedModel, instance: usize) -> Vec<(AuthoredLineKind, usize)> {
    let mut chain = vec![(AuthoredLineKind::Instance, instance)];
    let mut holder = model.instances[instance].submodel;
    while let Some(placement) = holder {
        chain.push((AuthoredLineKind::Placement, placement));
        holder = model
            .submodels
            .get(placement)
            .and_then(|submodel| submodel.parent);
    }
    chain
}

fn nearest_moved(
    model: &BakedModel,
    moved: &BTreeMap<(AuthoredLineKind, usize), Vec<(AuthoredCoordinate, bool)>>,
    i: usize,
    j: usize,
) -> Vec<AuthoredCoordinate> {
    let chains = [line_chain(model, i), line_chain(model, j)];
    let deepest = chains.iter().map(Vec::len).max().unwrap_or_default();
    let candidates = |level: usize, exact_only: bool| -> Vec<AuthoredCoordinate> {
        chains
            .iter()
            .filter_map(|chain| chain.get(level))
            .filter_map(|line| moved.get(line))
            .flatten()
            .filter(|(_, exact)| *exact || !exact_only)
            .map(|(coordinate, _)| *coordinate)
            .collect()
    };
    [true, false]
        .into_iter()
        .flat_map(|exact_only| (0..deepest).map(move |level| (level, exact_only)))
        .map(|(level, exact_only)| candidates(level, exact_only))
        .find(|coordinates| !coordinates.is_empty())
        .unwrap_or_default()
}
