use std::cmp::Ordering;

use brick_math::affine::{Affine, Vec3};
use brick_math::identify::identifies;

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

pub fn length(v: Vec3) -> f64 {
    dot(v, v).sqrt()
}

pub fn unit(v: Vec3) -> Option<Vec3> {
    let l = length(v);
    (l > 0.0).then(|| v.map(|c| c / l))
}

pub fn across(axis: usize) -> [usize; 2] {
    match axis {
        0 => [1, 2],
        1 => [0, 2],
        _ => [0, 1],
    }
}

pub fn axis_direction(axis: usize) -> Vec3 {
    let mut direction = [0.0; 3];
    direction[axis] = 1.0;
    direction
}

pub fn centroid(points: &[Vec3; 3]) -> Vec3 {
    [0, 1, 2].map(|k| (points[0][k] + points[1][k] + points[2][k]) / 3.0)
}

pub fn planar_distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    let (dx, dy) = (a[0] - b[0], a[1] - b[1]);
    (dx * dx + dy * dy).sqrt()
}

pub fn offset(p: [f64; 2], centre: [f64; 2]) -> [f64; 2] {
    [p[0] - centre[0], p[1] - centre[1]]
}

const ON_THE_CENTRE: f64 = -1.0;
const QUARTER_TURN: f64 = 1.0;

pub fn quarter_turns_from_x(v: [f64; 2]) -> f64 {
    let spread = v[0].abs() + v[1].abs();
    if spread == 0.0 {
        return ON_THE_CENTRE;
    }
    let toward_x = v[0] / spread;
    if v[1] >= 0.0 {
        QUARTER_TURN - toward_x
    } else {
        3.0 * QUARTER_TURN + toward_x
    }
}

pub fn by_angle(a: [f64; 2], b: [f64; 2]) -> Ordering {
    quarter_turns_from_x(a)
        .total_cmp(&quarter_turns_from_x(b))
        .then((a[0] * a[0] + a[1] * a[1]).total_cmp(&(b[0] * b[0] + b[1] * b[1])))
}

pub fn turn_cosine(a: [f64; 2], b: [f64; 2]) -> f64 {
    let lengths = (a[0] * a[0] + a[1] * a[1]).sqrt() * (b[0] * b[0] + b[1] * b[1]).sqrt();
    (a[0] * b[0] + a[1] * b[1]) / lengths
}

pub fn fitted_centre(points: &[[f64; 2]]) -> Option<[f64; 2]> {
    let n = points.len() as f64;
    let mean = points
        .iter()
        .fold([0.0; 2], |m, p| [m[0] + p[0] / n, m[1] + p[1] / n]);
    let (mut suu, mut suv, mut svv, mut su, mut sv) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for p in points {
        let (u, v) = (p[0] - mean[0], p[1] - mean[1]);
        suu += u * u;
        suv += u * v;
        svv += v * v;
        su += u * u * u + u * v * v;
        sv += v * v * v + v * u * u;
    }
    let det = suu * svv - suv * suv;
    (det != 0.0).then(|| {
        [
            mean[0] + (su * svv - sv * suv) / (2.0 * det),
            mean[1] + (sv * suu - su * suv) / (2.0 * det),
        ]
    })
}

pub struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    pub fn new(size: usize) -> Self {
        UnionFind {
            parent: (0..size).collect(),
        }
    }

    pub fn root(&mut self, mut i: usize) -> usize {
        while self.parent[i] != i {
            self.parent[i] = self.parent[self.parent[i]];
            i = self.parent[i];
        }
        i
    }

    pub fn join(&mut self, a: usize, b: usize) {
        let (ra, rb) = (self.root(a), self.root(b));
        if ra != rb {
            self.parent[ra.max(rb)] = ra.min(rb);
        }
    }
}

pub fn edge_key(a: u32, b: u32) -> u64 {
    (u64::from(a.min(b)) << 32) | u64::from(a.max(b))
}

pub fn origin(matrix: &Affine) -> Vec3 {
    [matrix.m[3], matrix.m[7], matrix.m[11]]
}

pub fn rotate(matrix: &Affine, v: Vec3) -> Vec3 {
    let m = &matrix.m;
    [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
        m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
    ]
}

pub fn norm(v: Vec3) -> f64 {
    length(v)
}

pub fn scale(v: Vec3, s: f64) -> Vec3 {
    [v[0] * s, v[1] * s, v[2] * s]
}

pub fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

pub fn midpoint(a: Vec3, b: Vec3) -> Vec3 {
    lerp(a, b, 0.5)
}

pub fn aligned_axis(direction: Vec3) -> Option<usize> {
    let mut found = None;
    for (k, &c) in direction.iter().enumerate() {
        let magnitude = c.abs();
        if identifies(magnitude - 1.0) {
            found = Some(k);
        } else if !identifies(magnitude) {
            return None;
        }
    }
    found
}

pub fn revolution_axis(normals: &[Vec3], turn_cosine: f64) -> Option<(Vec3, f64)> {
    let first = *normals.first()?;
    let far = normals
        .iter()
        .copied()
        .min_by(|a, b| dot(*a, first).total_cmp(&dot(*b, first)))?;
    let spread = sub(far, first);
    let third = normals.iter().copied().max_by(|a, b| {
        length(cross(spread, sub(*a, first))).total_cmp(&length(cross(spread, sub(*b, first))))
    })?;
    let turned_apart = |a: Vec3, b: Vec3| dot(a, b) <= turn_cosine;
    if !(turned_apart(first, far) && turned_apart(first, third) && turned_apart(far, third)) {
        return None;
    }
    let axis = unit(cross(spread, sub(third, first)))?;
    let level = dot(first, axis);
    let scatter = normals
        .iter()
        .map(|&n| (dot(n, axis) - level).abs())
        .fold(0.0, f64::max);
    let leading = axis
        .iter()
        .copied()
        .max_by(|a, b| a.abs().total_cmp(&b.abs()))
        .unwrap_or(1.0);
    let axis = if leading < 0.0 {
        axis.map(|c| -c + 0.0)
    } else {
        axis
    };
    Some((axis, scatter))
}

pub fn plane_basis(direction: Vec3) -> [Vec3; 2] {
    let seed = [0, 1, 2]
        .iter()
        .copied()
        .min_by(|&a, &b| direction[a].abs().total_cmp(&direction[b].abs()))
        .map(axis_direction)
        .unwrap_or([1.0, 0.0, 0.0]);
    let u = unit(cross(direction, seed)).unwrap_or([1.0, 0.0, 0.0]);
    [u, cross(direction, u)]
}

pub fn ring_circle(mut ring: Vec<[f64; 2]>) -> Option<Circle> {
    let fitted = fitted_centre(&ring)?;
    ring.sort_by(|a, b| by_angle(offset(*a, fitted), offset(*b, fitted)));
    let chords: Vec<(usize, usize)> = (0..ring.len()).map(|i| (i, (i + 1) % ring.len())).collect();
    Circle::fitted(&ring, &chords, fitted)
}

pub struct Circle {
    pub centre: [f64; 2],
    pub radius: f64,
    pub sagitta: f64,
}

impl Circle {
    pub fn about(
        points: &[[f64; 2]],
        chords: &[(usize, usize)],
        centre: [f64; 2],
        radius: f64,
    ) -> Option<Circle> {
        let sagitta = chords
            .iter()
            .map(|&(a, b)| {
                let middle = [
                    (points[a][0] + points[b][0]) / 2.0,
                    (points[a][1] + points[b][1]) / 2.0,
                ];
                radius - planar_distance(middle, centre)
            })
            .fold(f64::INFINITY, f64::min);
        let on_circle = sagitta > 0.0
            && sagitta.is_finite()
            && points
                .iter()
                .all(|p| (planar_distance(*p, centre) - radius).abs() < sagitta);
        on_circle.then_some(Circle {
            centre,
            radius,
            sagitta,
        })
    }

    pub fn fitted(
        points: &[[f64; 2]],
        chords: &[(usize, usize)],
        centre: [f64; 2],
    ) -> Option<Circle> {
        let radius = points
            .iter()
            .map(|p| planar_distance(*p, centre))
            .sum::<f64>()
            / points.len() as f64;
        Circle::about(points, chords, centre, radius)
    }
}
