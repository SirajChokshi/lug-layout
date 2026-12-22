use brick_ldraw::authored::is_signed_permutation;
use brick_ldraw::flatten::Triangle;
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::{identified, identifies};
use brick_math::vec3::ldraw_point_to_y_up;

type Bounds = [Vec3; 2];

const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];

pub fn inverse(matrix: &Affine) -> Option<Affine> {
    let m = &matrix.m;
    let det = matrix.determinant();
    if det == 0.0 {
        return None;
    }
    let r = [
        (m[5] * m[10] - m[6] * m[9]) / det,
        (m[2] * m[9] - m[1] * m[10]) / det,
        (m[1] * m[6] - m[2] * m[5]) / det,
        (m[6] * m[8] - m[4] * m[10]) / det,
        (m[0] * m[10] - m[2] * m[8]) / det,
        (m[2] * m[4] - m[0] * m[6]) / det,
        (m[4] * m[9] - m[5] * m[8]) / det,
        (m[1] * m[8] - m[0] * m[9]) / det,
        (m[0] * m[5] - m[1] * m[4]) / det,
    ];
    let t = [m[3], m[7], m[11]];
    let moved =
        [0, 1, 2].map(|row| -(r[row * 3] * t[0] + r[row * 3 + 1] * t[1] + r[row * 3 + 2] * t[2]));
    Some(Affine {
        m: [
            r[0], r[1], r[2], moved[0], r[3], r[4], r[5], moved[1], r[6], r[7], r[8], moved[2],
        ],
    })
}

pub fn identified_pose(pose: Affine) -> Affine {
    let mut m = pose.m;
    let rotation = ROTATION_ENTRIES.map(|entry| {
        let unit = m[entry].round();
        if identifies(m[entry] - unit) {
            unit + 0.0
        } else {
            m[entry]
        }
    });
    if is_signed_permutation(rotation) {
        for (entry, value) in ROTATION_ENTRIES.into_iter().zip(rotation) {
            m[entry] = value;
        }
    }
    for entry in TRANSLATION_ENTRIES {
        m[entry] = identified(m[entry]);
    }
    Affine { m }
}

pub fn triangle_bounds(triangles: &[Triangle]) -> Bounds {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for triangle in triangles {
        for point in triangle.points {
            let p = ldraw_point_to_y_up(point);
            for axis in 0..3 {
                min[axis] = min[axis].min(p[axis]);
                max[axis] = max[axis].max(p[axis]);
            }
        }
    }
    [min, max].map(|corner| corner.map(|v| v + 0.0))
}

pub fn corners(matrix: &Affine, local: Bounds) -> impl Iterator<Item = Vec3> + '_ {
    (0..8).map(move |corner| {
        matrix.apply([
            local[corner & 1][0],
            local[(corner >> 1) & 1][1],
            local[(corner >> 2) & 1][2],
        ])
    })
}

pub fn enclose(points: impl Iterator<Item = Vec3>) -> Bounds {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in points {
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
    [min, max]
}

pub fn world_bounds(matrix: &Affine, local: Bounds) -> Bounds {
    enclose(corners(matrix, local))
}
