use std::mem;

use brick_connect::{joined_pieces, mating_faces, Connector, Gender, MatingFace, Scaling, Shape};
use brick_ldraw::library::Library;
use brick_math::identify::identifies;

use super::{scale_of, Extraction, InferredFeatures, UNIT_SCALE_TOLERANCE};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Stretched {
    pub(crate) connector: usize,
    pub(crate) scale: f64,
}

pub(crate) fn stretch(connector: &Connector) -> Option<f64> {
    let Shape::Cylinder {
        gender: Gender::Male,
        scaling: Scaling::Fixed,
        ..
    } = connector.shape
    else {
        return None;
    };
    let [side, along, other_side] = scale_of(&connector.placement);
    let unit = |factor: f64| (factor - 1.0).abs() <= UNIT_SCALE_TOLERANCE;
    (along > 1.0 && !unit(along) && unit(side) && unit(other_side)).then_some(along)
}

pub(crate) fn root_stretched_studs<L: Library + ?Sized>(
    drawn: &mut InferredFeatures<L>,
    path: &str,
    extraction: &mut Extraction,
) {
    let connectors = &mut extraction.connectors;
    let mut described_twice = Vec::new();
    for Stretched { connector, scale } in mem::take(&mut extraction.stretched) {
        let faces = mating_faces(&connectors[connector]).unwrap_or_default();
        let [foot] = faces.as_slice() else {
            continue;
        };
        if !drawn.is_stud(foot) {
            continue;
        }
        let height = foot.sections[0].length;
        let on_its_axis: Vec<(usize, f64)> = connectors
            .iter()
            .enumerate()
            .filter(|(other, _)| *other != connector)
            .flat_map(|(other, male)| {
                let faces = mating_faces(male).unwrap_or_default();
                faces
                    .iter()
                    .filter_map(|face| height_above(foot, face))
                    .map(|above| (other, above))
                    .collect::<Vec<_>>()
            })
            .collect();
        let same_stud = on_its_axis
            .iter()
            .find(|(_, above)| *above > 0.0 && !identifies(*above) && *above < height * scale);
        let another_at_its_foot = on_its_axis.iter().any(|(_, above)| identifies(*above));
        let rise = height * (scale - 1.0);
        let at_its_foot = connectors[connector].clone();
        if let Some(&(stud, _)) = same_stud {
            connectors[stud].pieces = joined_pieces(&connectors[stud].pieces, &at_its_foot.pieces);
            described_twice.push(connector);
        } else if !another_at_its_foot && drawn.stands_above_its_foot(path, foot, rise) {
            for (row, along) in foot.axis.iter().enumerate() {
                connectors[connector].placement.m[row * 4 + 3] += along * rise;
            }
        } else {
            continue;
        }
        extraction.suppressed.push(at_its_foot);
    }
    let mut index = 0..;
    connectors.retain(|_| {
        index
            .next()
            .is_some_and(|index| !described_twice.contains(&index))
    });
}

fn height_above(foot: &MatingFace, other: &MatingFace) -> Option<f64> {
    let apart = [0, 1, 2].map(|k| other.origin[k] - foot.origin[k]);
    let height: f64 = apart.iter().zip(foot.axis).map(|(a, b)| a * b).sum();
    let on_the_axis = (0..3).all(|k| {
        identifies(apart[k] - height * foot.axis[k]) && identifies(other.axis[k] - foot.axis[k])
    });
    let as_wide = other
        .sections
        .first()
        .is_some_and(|section| section.size == foot.sections[0].size);
    (other.gender == foot.gender && on_the_axis && as_wide).then_some(height)
}
