use brick_ldraw::authored::identified_quarter_turn;
use brick_ldraw::flatten::Triangle;
use brick_math::affine::{Affine, Vec3, ROTATION_ENTRIES, TRANSLATION_ENTRIES};
use brick_math::identify::identified;
use brick_math::vec3::ldraw_point_to_y_up;

type Bounds = [Vec3; 2];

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
    if let Some(turn) = identified_quarter_turn(ROTATION_ENTRIES.map(|entry| m[entry])) {
        for (entry, value) in ROTATION_ENTRIES.into_iter().zip(turn) {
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

pub fn overlapping_graph(
    bounds: &[Bounds],
    mut connected: impl FnMut(usize, usize) -> bool,
) -> Vec<Vec<usize>> {
    let mut order: Vec<usize> = (0..bounds.len()).collect();
    order.sort_unstable_by(|&a, &b| bounds[a][0][0].total_cmp(&bounds[b][0][0]).then(a.cmp(&b)));
    let mut neighbours = vec![Vec::new(); bounds.len()];
    let mut link = |a: usize, b: usize| {
        let (own, other) = (&bounds[a], &bounds[b]);
        let separated =
            (0..3).any(|axis| own[1][axis] < other[0][axis] || other[1][axis] < own[0][axis]);
        let (i, j) = (a.min(b), a.max(b));
        if !separated && connected(i, j) {
            neighbours[i].push(j);
            neighbours[j].push(i);
        }
    };
    for (at, &a) in order.iter().enumerate() {
        for &b in order[at + 1..]
            .iter()
            .take_while(|&&b| bounds[b][0][0] <= bounds[a][1][0])
        {
            link(a, b);
        }
    }
    for adjacent in &mut neighbours {
        adjacent.sort_unstable();
    }
    neighbours
}
