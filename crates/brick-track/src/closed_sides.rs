use std::cmp::Ordering;

use brick_math::exact::ExactRational;
use brick_math::units::SIXTEENTHS_PER_LDU;
use num_bigint::BigInt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SixteenthBox {
    pub min: [i64; 3],
    pub max: [i64; 3],
}

pub type Triangle = [[f32; 3]; 3];

const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;
const CROSS_PER_AREA: i128 = 2;

type Corner = [i64; 2];
type Edge = [Corner; 2];
type Flat = [Corner; 3];

#[derive(Clone, Copy)]
struct Rectangle {
    u0: i64,
    u1: i64,
    v0: i64,
    v1: i64,
}

fn scaled(ldu: f32) -> f64 {
    f64::from(ldu) * f64::from(SIXTEENTHS_PER_LDU)
}

fn sixteenths(ldu: f32) -> Option<i64> {
    let value = scaled(ldu);
    (value.is_finite() && value.fract() == 0.0).then_some(value as i64)
}

fn cross(a: Corner, b: Corner, c: Corner) -> i128 {
    i128::from(b[0] - a[0]) * i128::from(c[1] - a[1])
        - i128::from(b[1] - a[1]) * i128::from(c[0] - a[0])
}

fn rational(numerator: i128, denominator: i128) -> ExactRational {
    ExactRational::new(BigInt::from(numerator), BigInt::from(denominator))
        .expect("every denominator here is a positive cross product or difference")
}

fn in_plane(triangles: &[Triangle], normal: usize, at: i64, along: usize) -> Option<Vec<Flat>> {
    let mut found = Vec::new();
    for triangle in triangles {
        if triangle
            .iter()
            .any(|vertex| scaled(vertex[normal]) != at as f64)
        {
            continue;
        }
        let mut corners = [[0; 2]; 3];
        for (corner, vertex) in corners.iter_mut().zip(triangle) {
            *corner = [sixteenths(vertex[along])?, sixteenths(vertex[Y])?];
        }
        let [a, b, c] = corners;
        if cross(a, b, c) != 0 {
            found.push(corners);
        }
    }
    Some(found)
}

fn edges_of(triangles: &[Flat]) -> Vec<Edge> {
    triangles
        .iter()
        .flat_map(|&[a, b, c]| [[a, b], [b, c], [c, a]])
        .collect()
}

fn u_along([p, q]: Edge, numerator: i128, denominator: i128) -> ExactRational {
    rational(
        i128::from(p[0]) * denominator + numerator * i128::from(q[0] - p[0]),
        denominator,
    )
}

fn crossing(edge: Edge, [r, s]: Edge) -> Option<ExactRational> {
    let [p, q] = edge;
    let wide = |value: i64| i128::from(value);
    let mut denominator =
        wide(q[0] - p[0]) * wide(s[1] - r[1]) - wide(q[1] - p[1]) * wide(s[0] - r[0]);
    if denominator == 0 {
        return None;
    }
    let mut t = wide(r[0] - p[0]) * wide(s[1] - r[1]) - wide(r[1] - p[1]) * wide(s[0] - r[0]);
    let mut w = wide(r[0] - p[0]) * wide(q[1] - p[1]) - wide(r[1] - p[1]) * wide(q[0] - p[0]);
    if denominator < 0 {
        denominator = -denominator;
        t = -t;
        w = -w;
    }
    if t < 0 || t > denominator || w < 0 || w > denominator {
        return None;
    }
    Some(u_along(edge, t, denominator))
}

fn meets_level(edge: Edge, level: i64) -> Option<ExactRational> {
    let [p, q] = edge;
    let mut denominator = i128::from(q[1] - p[1]);
    let mut t = i128::from(level - p[1]);
    if denominator == 0 {
        return None;
    }
    if denominator < 0 {
        denominator = -denominator;
        t = -t;
    }
    (t >= 0 && t <= denominator).then(|| u_along(edge, t, denominator))
}

fn breaks_across(triangles: &[Flat], rectangle: Rectangle) -> Vec<ExactRational> {
    let low = ExactRational::integer(rectangle.u0);
    let high = ExactRational::integer(rectangle.u1);
    let mut breaks = vec![low.clone(), high.clone()];
    let mut keep = |u: Option<ExactRational>| {
        if let Some(u) = u {
            if u.compare(&low) == Ordering::Greater && u.compare(&high) == Ordering::Less {
                breaks.push(u);
            }
        }
    };
    for triangle in triangles {
        for corner in triangle {
            keep(Some(ExactRational::integer(corner[0])));
        }
    }
    let edges = edges_of(triangles);
    for (i, &edge) in edges.iter().enumerate() {
        keep(meets_level(edge, rectangle.v0));
        keep(meets_level(edge, rectangle.v1));
        for &other in &edges[i + 1..] {
            keep(crossing(edge, other));
        }
    }
    brick_math::sort_by(&mut breaks, ExactRational::compare);
    breaks.dedup();
    breaks
}

fn height_at([p, q]: Edge, u: &ExactRational) -> Option<ExactRational> {
    let pu = ExactRational::integer(p[0]);
    let qu = ExactRational::integer(q[0]);
    let between = (pu.compare(u) == Ordering::Less && u.compare(&qu) == Ordering::Less)
        || (qu.compare(u) == Ordering::Less && u.compare(&pu) == Ordering::Less);
    if !between {
        return None;
    }
    let rise = rational(i128::from(q[1] - p[1]), i128::from(q[0] - p[0]));
    Some(ExactRational::integer(p[1]).add(&u.sub(&pu).mul(&rise)))
}

fn covered_at(triangles: &[Flat], u: &ExactRational, rectangle: Rectangle) -> bool {
    let mut spans: Vec<[ExactRational; 2]> = Vec::new();
    for &[a, b, c] in triangles {
        let mut heights = [[a, b], [b, c], [c, a]]
            .into_iter()
            .filter_map(|edge| height_at(edge, u));
        let (Some(first), Some(second)) = (heights.next(), heights.next()) else {
            continue;
        };
        spans.push(if first.compare(&second) == Ordering::Greater {
            [second, first]
        } else {
            [first, second]
        });
    }
    brick_math::sort_by(&mut spans, |[a, _], [b, _]| a.compare(b));
    let mut reached = ExactRational::integer(rectangle.v0);
    let top = ExactRational::integer(rectangle.v1);
    for [from, to] in spans {
        if reached.compare(&top) != Ordering::Less {
            return true;
        }
        if from.compare(&reached) == Ordering::Greater {
            return false;
        }
        if to.compare(&reached) == Ordering::Greater {
            reached = to;
        }
    }
    reached.compare(&top) != Ordering::Less
}

fn double_area(triangles: &[Flat]) -> i128 {
    triangles
        .iter()
        .map(|&[a, b, c]| cross(a, b, c).abs())
        .sum()
}

fn covers(triangles: &[Flat], rectangle: Rectangle) -> bool {
    let Rectangle { u0, u1, v0, v1 } = rectangle;
    if double_area(triangles) < CROSS_PER_AREA * i128::from(u1 - u0) * i128::from(v1 - v0) {
        return false;
    }
    let half = rational(1, 2);
    breaks_across(triangles, rectangle)
        .windows(2)
        .all(|pair| covered_at(triangles, &pair[0].add(&pair[1]).mul(&half), rectangle))
}

pub fn sides_closed(triangles: &[Triangle], walls: &SixteenthBox) -> bool {
    let SixteenthBox { min, max } = *walls;
    let across_x = Rectangle {
        u0: min[X],
        u1: max[X],
        v0: min[Y],
        v1: max[Y],
    };
    let across_z = Rectangle {
        u0: min[Z],
        u1: max[Z],
        ..across_x
    };
    [
        (X, min[X], Z, across_z),
        (X, max[X], Z, across_z),
        (Z, min[Z], X, across_x),
        (Z, max[Z], X, across_x),
    ]
    .into_iter()
    .all(|(normal, at, along, rectangle)| {
        in_plane(triangles, normal, at, along).is_some_and(|found| covers(&found, rectangle))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIXTEENTHS: i64 = 16;
    const BRICK: SixteenthBox = SixteenthBox {
        min: [-40 * SIXTEENTHS, -24 * SIXTEENTHS, -20 * SIXTEENTHS],
        max: [40 * SIXTEENTHS, 0, 20 * SIXTEENTHS],
    };

    type Point = [f32; 3];

    fn quad(a: Point, b: Point, c: Point, d: Point) -> Vec<Triangle> {
        vec![[a, b, c], [a, c, d]]
    }

    fn wall_x(x: f32, z0: f32, z1: f32, y0: f32, y1: f32) -> Vec<Triangle> {
        quad([x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0])
    }

    fn wall_z(z: f32, x0: f32, x1: f32, y0: f32, y1: f32) -> Vec<Triangle> {
        quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z])
    }

    fn left() -> Vec<Triangle> {
        wall_x(-40.0, -20.0, 20.0, -24.0, 0.0)
    }

    fn right() -> Vec<Triangle> {
        wall_x(40.0, -20.0, 20.0, -24.0, 0.0)
    }

    fn back() -> Vec<Triangle> {
        wall_z(-20.0, -40.0, 40.0, -24.0, 0.0)
    }

    fn front() -> Vec<Triangle> {
        wall_z(20.0, -40.0, 40.0, -24.0, 0.0)
    }

    fn mesh(faces: &[Vec<Triangle>]) -> Vec<Triangle> {
        faces.concat()
    }

    #[test]
    fn finds_a_brick_s_four_walls_closed_over_its_whole_height_however_each_wall_is_cut() {
        let fanned_front = vec![
            [
                [-40.0, -24.0, 20.0],
                [40.0, -24.0, 20.0],
                [0.0, -12.0, 20.0],
            ],
            [[40.0, -24.0, 20.0], [40.0, 0.0, 20.0], [0.0, -12.0, 20.0]],
            [[40.0, 0.0, 20.0], [-40.0, 0.0, 20.0], [0.0, -12.0, 20.0]],
            [[-40.0, 0.0, 20.0], [-40.0, -24.0, 20.0], [0.0, -12.0, 20.0]],
        ];
        let overlapping_back = mesh(&[back(), wall_z(-20.0, -10.0, 30.0, -20.0, -4.0)]);
        assert!(sides_closed(
            &mesh(&[left(), right(), back(), front()]),
            &BRICK
        ));
        assert!(sides_closed(
            &mesh(&[left(), right(), overlapping_back, fanned_front]),
            &BRICK
        ));
    }

    #[test]
    fn finds_the_walls_open_where_one_is_missing_short_pierced_slit_set_back_or_off_the_sixteenths()
    {
        let open = [
            mesh(&[left(), right(), back()]),
            mesh(&[
                left(),
                right(),
                back(),
                wall_z(20.0, -40.0, 40.0, -16.0, 0.0),
            ]),
            mesh(&[
                left(),
                right(),
                back(),
                wall_z(20.0, -40.0, -10.0, -24.0, 0.0),
                wall_z(20.0, 10.0, 40.0, -24.0, 0.0),
                wall_z(20.0, -10.0, 10.0, -24.0, -20.0),
                wall_z(20.0, -10.0, 10.0, -4.0, 0.0),
            ]),
            mesh(&[
                left(),
                right(),
                back(),
                vec![
                    [[-40.0, -24.0, 20.0], [40.0, -24.0, 20.0], [40.0, 0.0, 20.0]],
                    [
                        [-40.0, -24.0, 20.0],
                        [39.9375, 0.0, 20.0],
                        [-40.0, 0.0, 20.0],
                    ],
                ],
                wall_z(20.0, -10.0, 30.0, -20.0, -4.0),
            ]),
            mesh(&[
                left(),
                right(),
                back(),
                wall_z(19.0, -40.0, 40.0, -24.0, 0.0),
            ]),
            mesh(&[
                left(),
                right(),
                back(),
                wall_z(20.0, -40.0, 40.0, -24.0, 0.1),
            ]),
        ];
        for walls in open {
            assert!(!sides_closed(&walls, &BRICK));
        }
    }
}
