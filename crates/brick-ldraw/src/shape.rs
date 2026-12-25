use std::collections::BTreeSet;

use crate::model::{bake_model_with, pose_part_key, BakeOptions, BakedModel};
use brick_math::affine::Affine;
use brick_math::identify::sixteenths;
use brick_math::units::SIXTEENTHS_PER_LDU;

const FINE_PER_SIXTEENTH: i128 = 1 << 16;
const FINE_PER_UNIT: f64 = SIXTEENTHS_PER_LDU as f64 * FINE_PER_SIXTEENTH as f64;
const QUARTER_TURNS: usize = 4;
const X_ROW: usize = 0;
const Y_ROW: usize = 4;
const Z_ROW: usize = 8;
const TRANSLATION: usize = 3;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const SECOND_LANE_OFFSET: u64 = 0x6c62_272e_07bb_0142;
const PART_END: u8 = 0;

type Pose = [i128; 12];

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct PlacedPart<'a> {
    part: &'a str,
    color: u32,
    pose: Pose,
}

fn fine(value: f64) -> i128 {
    match sixteenths(value) {
        Some(steps) => i128::from(steps) * FINE_PER_SIXTEENTH,
        None => (value * FINE_PER_UNIT).round() as i128,
    }
}

fn turned_xz(x: f64, z: f64, turns: usize) -> (f64, f64) {
    match turns {
        1 => (-z, x),
        2 => (-x, -z),
        3 => (z, -x),
        _ => (x, z),
    }
}

fn turned(matrix: &Affine, turns: usize) -> Pose {
    let m = matrix.m;
    let mut out = [0; 12];
    for entry in 0..4 {
        let (x, z) = turned_xz(m[X_ROW + entry], m[Z_ROW + entry], turns);
        out[X_ROW + entry] = fine(x);
        out[Y_ROW + entry] = fine(m[Y_ROW + entry]);
        out[Z_ROW + entry] = fine(z);
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct PlacedFace {
    color: u32,
    points: Vec<[i128; 3]>,
}

fn turned_point(&[x, y, z]: &[f64; 3], turns: usize) -> [i128; 3] {
    let (x, z) = turned_xz(x, z, turns);
    [fine(x), fine(y), fine(z)]
}

fn encoded_in_turn(model: &BakedModel, parts: &[String], turns: usize) -> Vec<u8> {
    let mut placed: Vec<PlacedPart> = model
        .instances
        .iter()
        .zip(parts)
        .map(|(instance, part)| PlacedPart {
            part,
            color: instance.color,
            pose: turned(&instance.matrix, turns),
        })
        .collect();
    let mut faces: Vec<PlacedFace> = model
        .loose_faces
        .iter()
        .map(|face| PlacedFace {
            color: face.color,
            points: face
                .points
                .iter()
                .map(|point| turned_point(point, turns))
                .collect(),
        })
        .collect();
    for (axis, row) in [X_ROW, Y_ROW, Z_ROW].into_iter().enumerate() {
        let at = row + TRANSLATION;
        let lowest = placed
            .iter()
            .map(|p| p.pose[at])
            .chain(faces.iter().flat_map(|f| f.points.iter().map(|p| p[axis])))
            .min()
            .unwrap_or(0);
        for placed_part in &mut placed {
            placed_part.pose[at] -= lowest;
        }
        for face in &mut faces {
            for point in &mut face.points {
                point[axis] -= lowest;
            }
        }
    }
    placed.sort_unstable();
    for face in &mut faces {
        face.points.sort_unstable();
    }
    faces.sort_unstable();
    let mut bytes = Vec::new();
    bytes.extend((placed.len() as u64).to_le_bytes());
    for placed_part in &placed {
        bytes.extend(placed_part.part.as_bytes());
        bytes.push(PART_END);
        bytes.extend(placed_part.color.to_le_bytes());
        for value in placed_part.pose {
            bytes.extend(value.to_le_bytes());
        }
    }
    bytes.extend((faces.len() as u64).to_le_bytes());
    for face in &faces {
        bytes.extend(face.color.to_le_bytes());
        bytes.extend((face.points.len() as u64).to_le_bytes());
        for value in face.points.iter().flatten() {
            bytes.extend(value.to_le_bytes());
        }
    }
    bytes
}

fn fnv(bytes: &[u8], offset: u64) -> u64 {
    bytes.iter().fold(offset, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME)
    })
}

pub fn model_shape(model: &BakedModel) -> Option<String> {
    let finite = model
        .instances
        .iter()
        .all(|instance| instance.matrix.m.iter().all(|value| value.is_finite()))
        && model.loose_faces.iter().all(|face| {
            face.points
                .iter()
                .all(|point| point.iter().all(|value| value.is_finite()))
        });
    if (model.instances.is_empty() && model.loose_faces.is_empty()) || !finite {
        return None;
    }
    let parts: Vec<String> = model
        .instances
        .iter()
        .map(|instance| pose_part_key(&instance.part))
        .collect();
    let canonical = (0..QUARTER_TURNS)
        .map(|turns| encoded_in_turn(model, &parts, turns))
        .min()?;
    Some(format!(
        "{:016x}{:016x}",
        fnv(&canonical, FNV_OFFSET),
        fnv(&canonical, SECOND_LANE_OFFSET)
    ))
}

pub fn shape_options(authored_pose_parts: &BTreeSet<String>) -> BakeOptions<'static> {
    BakeOptions {
        omr_authoring_identification: true,
        authored_pose_parts: authored_pose_parts.clone(),
        ..BakeOptions::default()
    }
}

pub fn source_shape(source: &str, authored_pose_parts: &BTreeSet<String>) -> Option<String> {
    bake_model_with(source, shape_options(authored_pose_parts))
        .ok()
        .and_then(|model| model_shape(&model))
}

#[cfg(test)]
mod tests {
    use super::model_shape;
    use crate::model::bake_model;

    fn shape(source: &str) -> Option<String> {
        let model = bake_model(&format!("0 Test\n{source}")).ok()?;
        model_shape(&model)
    }

    const STACK: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 1 20 -24 0 1 0 0 0 1 0 0 0 1 3003.dat\n1 15 0 -48 10 0 0 1 0 1 0 -1 0 0 3023.dat\n";

    #[test]
    fn a_copy_moved_turned_and_reordered_has_the_same_shape() {
        let copy = "0 My own copy\r\n1 15 90 -148 200 1 0 0 0 1 0 0 0 1 3023.DAT\r\n1 1 100 -124 220 0 0 -1 0 1 0 1 0 0 3003.dat\r\n1 4 100 -100 200 0 0 -1 0 1 0 1 0 0 3001\r\n";
        assert!(shape(STACK).is_some());
        assert_eq!(shape(STACK), shape(copy));
    }

    #[test]
    fn a_copy_through_renamed_submodels_has_the_same_shape() {
        let nested = "0 FILE root.ldr\n0 Root\n1 1 100 0 0 1 0 0 0 1 0 0 0 1 inner.ldr\n1 15 100 -48 10 0 0 1 0 1 0 -1 0 0 3023.dat\n0 FILE inner.ldr\n0 Inner\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 16 20 -24 0 1 0 0 0 1 0 0 0 1 3003.dat\n";
        assert_eq!(shape(STACK), shape(nested));
    }

    #[test]
    fn a_changed_part_colour_or_place_gives_another_shape() {
        let recoloured = STACK.replace("1 1 20", "1 2 20");
        let replaced = STACK.replace("3003.dat", "3002.dat");
        let moved = STACK.replace("1 1 20 -24 0", "1 1 0 -24 0");
        let flipped = STACK.replace(
            "1 15 0 -48 10 0 0 1 0 1 0 -1 0 0",
            "1 15 0 -48 10 0 0 1 0 -1 0 1 0 0",
        );
        let base = shape(STACK);
        for other in [recoloured, replaced, moved, flipped] {
            assert_ne!(base, shape(&other));
        }
    }

    #[test]
    fn loose_faces_count_as_geometry_of_the_model() {
        let loose = format!("{STACK}3 4 0 0 0 10 0 0 0 0 10\n");
        let rewritten = format!("{STACK}3 4 0 0 10 0 0 0 10 0 0\n");
        let moved = format!("{STACK}3 4 0 0 0 10 0 0 0 0 20\n");
        assert!(shape(&loose).is_some());
        assert_ne!(shape(STACK), shape(&loose));
        assert_eq!(shape(&loose), shape(&rewritten));
        assert_ne!(shape(&loose), shape(&moved));
    }
}
