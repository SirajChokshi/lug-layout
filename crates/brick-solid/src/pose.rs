use brick_ldraw::authored::identified_quarter_turn;
use brick_ldraw::flatten::Triangle;
use brick_math::affine::{Affine, Vec3, ROTATION_ENTRIES, TRANSLATION_ENTRIES};
use brick_math::identify::identified;
use brick_math::trig::planar_length;
use brick_math::vec3::{axis_unit, dot, ldraw_point_to_y_up, lerp, midpoint, rotate, sub};
use std::collections::VecDeque;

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

const PLAN_AXES: [usize; 2] = [0, 2];

pub fn plan_axes(matrix: &Affine) -> Option<[Vec3; 2]> {
    let level: Vec<Vec3> = (0..3)
        .map(|axis| rotate(matrix, axis_unit(axis)))
        .filter(|along| along[1] == 0.0)
        .collect();
    match level.as_slice() {
        [first, second] => Some([*first, *second]),
        _ => None,
    }
}

pub fn heading_bounds(heading: [Vec3; 2], matrix: &Affine, local: Bounds) -> Bounds {
    enclose(corners(matrix, local).map(|p| [dot(p, heading[0]), p[1], dot(p, heading[1])]))
}

pub fn overlap_along(a: &Bounds, b: &Bounds, axis: usize) -> f64 {
    a[1][axis].min(b[1][axis]) - a[0][axis].max(b[0][axis])
}

pub fn stands_over(upper: &Bounds, lower: &Bounds) -> bool {
    plan_overlap_area(upper, lower) > 0.0 && lower[0][1] < upper[0][1]
}

pub fn lies_within(inner: &Bounds, outer: &Bounds) -> bool {
    (0..3).all(|axis| inner[0][axis] >= outer[0][axis] && inner[1][axis] <= outer[1][axis])
}

pub fn enclosing(members: &[usize], bounds: &[Bounds]) -> Bounds {
    members.iter().fold(
        [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]],
        |[min, max], &i| {
            [
                [0, 1, 2].map(|axis| min[axis].min(bounds[i][0][axis])),
                [0, 1, 2].map(|axis| max[axis].max(bounds[i][1][axis])),
            ]
        },
    )
}

pub fn plan_overlap_area(a: &Bounds, b: &Bounds) -> f64 {
    PLAN_AXES
        .iter()
        .map(|&axis| overlap_along(a, b, axis).max(0.0))
        .product()
}

pub fn volume(bounds: &Bounds) -> f64 {
    (0..3)
        .map(|axis| bounds[1][axis] - bounds[0][axis])
        .product()
}

pub fn shared_box(a: &Bounds, b: &Bounds) -> Bounds {
    [
        [0, 1, 2].map(|axis| a[0][axis].max(b[0][axis])),
        [0, 1, 2].map(|axis| a[1][axis].min(b[1][axis])),
    ]
}

pub fn component(
    seed: usize,
    neighbours: &[Vec<usize>],
    admit: impl Fn(usize) -> bool,
    seen: &mut [bool],
) -> Vec<usize> {
    let mut members = vec![seed];
    let mut queue = VecDeque::from([seed]);
    seen[seed] = true;
    while let Some(current) = queue.pop_front() {
        for &next in &neighbours[current] {
            if !seen[next] && admit(next) {
                seen[next] = true;
                members.push(next);
                queue.push_back(next);
            }
        }
    }
    brick_math::sort(&mut members);
    members
}

pub fn spread<'n>(
    seed: usize,
    neighbours: impl Fn(usize) -> &'n [usize],
    admit: impl Fn(usize) -> bool,
) -> Vec<usize> {
    let mut members = vec![seed];
    let mut queue = VecDeque::from([seed]);
    while let Some(current) = queue.pop_front() {
        for &next in neighbours(current) {
            if admit(next) && !members.contains(&next) {
                members.push(next);
                queue.push_back(next);
            }
        }
    }
    brick_math::sort(&mut members);
    members
}

pub fn absorb<'n>(
    held: Vec<usize>,
    seeds: &[usize],
    neighbours: impl Fn(usize) -> &'n [usize],
    whole: impl Fn(&[usize]) -> bool,
) -> Vec<usize> {
    let outside = |part: usize| held.binary_search(&part).is_err();
    let mut seen: Vec<usize> = Vec::new();
    let mut joined = held.clone();
    for &seed in seeds.iter().filter(|seed| outside(**seed)) {
        if seen.contains(&seed) {
            continue;
        }
        let group = spread(seed, &neighbours, outside);
        let touches = |part: &usize| neighbours(*part).iter().any(|&other| !outside(other));
        if group.iter().any(touches) && whole(&group) {
            joined.extend(&group);
        }
        seen.extend(group);
    }
    brick_math::sort(&mut joined);
    joined
}

pub fn clip_slab(polygon: Vec<Vec3>, along: impl Fn(Vec3) -> f64, keep_above: f64) -> Vec<Vec3> {
    let mut out = Vec::with_capacity(polygon.len() + 2);
    for (i, &current) in polygon.iter().enumerate() {
        let next = polygon[(i + 1) % polygon.len()];
        let a = along(current) - keep_above;
        let b = along(next) - keep_above;
        if a >= 0.0 {
            out.push(current);
        }
        if (a >= 0.0) != (b >= 0.0) {
            out.push(lerp(current, next, a / (a - b)));
        }
    }
    out
}

pub struct PlanFrame {
    pub origin: [f64; 2],
    pub cos: f64,
    pub sin: f64,
}

impl PlanFrame {
    pub fn local(&self, p: Vec3) -> Vec3 {
        let dx = p[0] - self.origin[0];
        let dz = p[2] - self.origin[1];
        [
            dx * self.cos + dz * self.sin,
            p[1],
            -dx * self.sin + dz * self.cos,
        ]
    }
}

pub fn guide_frame(front: Vec3, rear: Vec3) -> PlanFrame {
    let forward = sub(front, rear);
    let plan_length = planar_length(forward[0], forward[2]);
    let centre = midpoint(front, rear);
    PlanFrame {
        origin: [centre[0], centre[2]],
        cos: forward[0] / plan_length,
        sin: forward[2] / plan_length,
    }
}

pub fn overlapping_graph(
    bounds: &[Option<Bounds>],
    mut connected: impl FnMut(usize, usize) -> bool,
) -> Vec<Vec<usize>> {
    let mut order: Vec<(usize, &Bounds)> = bounds
        .iter()
        .enumerate()
        .filter_map(|(i, bound)| bound.as_ref().map(|bound| (i, bound)))
        .collect();
    order.sort_unstable_by(|(a, x), (b, y)| x[0][0].total_cmp(&y[0][0]).then(a.cmp(b)));
    let mut neighbours = vec![Vec::new(); bounds.len()];
    for (at, &(a, own)) in order.iter().enumerate() {
        for &(b, other) in order[at + 1..]
            .iter()
            .take_while(|(_, other)| other[0][0] <= own[1][0])
        {
            let (i, j) = (a.min(b), a.max(b));
            let overlap =
                (0..3).all(|axis| own[0][axis] <= other[1][axis] && other[0][axis] <= own[1][axis]);
            if overlap && connected(i, j) {
                neighbours[i].push(j);
                neighbours[j].push(i);
            }
        }
    }
    for adjacent in &mut neighbours {
        adjacent.sort_unstable();
    }
    neighbours
}
