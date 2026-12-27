use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::f64::consts::PI;
use std::rc::Rc;

use crate::bands::coaxial_radius;
use crate::profile::{collides, Point, Profile};
use crate::technic::is_circular_primitive;
use brick_ldraw::flatten::{ReferenceSpan, Triangle};
use brick_math::affine::{Affine, Vec3};
use brick_math::exact::Exact;
use brick_math::identify::{identifies, sixteenth, IDENTIFY_LDU};
use brick_math::trig::{atan2, cos, sin};

const DIRECTIONS: usize = 64;
const ARMS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoreAxis {
    pub point: Vec3,
    pub direction: Vec3,
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BoreShape {
    Round { radius: f64 },
    Axle { tip: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BoreSection {
    pub shape: BoreShape,
    pub length: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoreError {
    OpenDirection,
    Unidentified,
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn along(point: Vec3, direction: Vec3, distance: f64) -> Vec3 {
    [0, 1, 2].map(|k| point[k] + direction[k] * distance)
}

fn unit(v: Vec3) -> Vec3 {
    let l = dot(v, v).sqrt();
    v.map(|c| c / l)
}

fn across(direction: Vec3) -> (Vec3, Vec3) {
    let basis = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let seed = basis
        .into_iter()
        .min_by(|a, b| {
            dot(*a, direction)
                .abs()
                .total_cmp(&dot(*b, direction).abs())
        })
        .unwrap_or(basis[0]);
    let first = unit(sub(seed, direction.map(|c| c * dot(seed, direction))));
    (first, cross(direction, first))
}

fn length(v: Vec3) -> f64 {
    dot(v, v).sqrt()
}

fn radial(p: Vec3, axis: &BoreAxis) -> f64 {
    length(radial_vector(p, axis))
}

const UNIT_ROUNDOFF: f64 = f64::EPSILON / 2.0;
const ROUNDINGS: f64 = 16.0;

fn magnitude(v: Vec3) -> f64 {
    v[0].abs() + v[1].abs() + v[2].abs()
}

fn barycentric_error(origin: Vec3, ray: Vec3, triangle: &Triangle, det: f64) -> f64 {
    let [a, b, c] = triangle.points;
    let e1 = sub(b, a);
    let e2 = sub(c, a);
    let s = sub(origin, a);
    let size = magnitude(origin) + magnitude(a) + magnitude(b) + magnitude(c);
    let spread = magnitude(ray) * (magnitude(e1) + magnitude(e2) + magnitude(s) + size);
    let terms = spread * (magnitude(e1) + magnitude(e2) + magnitude(s) + size);
    let bound = ROUNDINGS * UNIT_ROUNDOFF * terms / det.abs();
    if bound.is_finite() {
        bound
    } else {
        f64::INFINITY
    }
}

fn hit(origin: Vec3, ray: Vec3, triangle: &Triangle) -> Option<f64> {
    let [a, b, c] = triangle.points;
    let e1 = sub(b, a);
    let e2 = sub(c, a);
    let p = cross(ray, e2);
    let det = dot(e1, p);
    if det == 0.0 {
        return None;
    }
    let s = sub(origin, a);
    let u = dot(s, p) / det;
    let q = cross(s, e1);
    let v = dot(ray, q) / det;
    let t = dot(e2, q) / det;
    let error = barycentric_error(origin, ray, triangle, det);
    let inside = if u > error && v > error && u + v < 1.0 - 2.0 * error {
        true
    } else if u < -error || v < -error || u + v > 1.0 + 2.0 * error {
        false
    } else {
        exact_hit(origin, ray, triangle)
    };
    (inside && t > 0.0).then_some(t)
}

fn exact_cross(a: &[Exact; 3], b: &[Exact; 3]) -> [Exact; 3] {
    [
        a[1].mul(&b[2]).sub(&a[2].mul(&b[1])),
        a[2].mul(&b[0]).sub(&a[0].mul(&b[2])),
        a[0].mul(&b[1]).sub(&a[1].mul(&b[0])),
    ]
}

fn exact_dot(a: &[Exact; 3], b: &[Exact; 3]) -> Exact {
    a[0].mul(&b[0]).add(&a[1].mul(&b[1])).add(&a[2].mul(&b[2]))
}

fn exact_sub(a: &[Exact; 3], b: &[Exact; 3]) -> [Exact; 3] {
    [a[0].sub(&b[0]), a[1].sub(&b[1]), a[2].sub(&b[2])]
}

fn exact_hit(origin: Vec3, ray: Vec3, triangle: &Triangle) -> bool {
    let o = origin.map(Exact::from_f64);
    let d = ray.map(Exact::from_f64);
    let [a, b, c] = triangle.points.map(|p| p.map(Exact::from_f64));
    let normal = exact_cross(&exact_sub(&b, &a), &exact_sub(&c, &a));
    let along_ray = exact_dot(&normal, &d);
    if along_ray.is_zero() {
        return false;
    }
    let reach = exact_dot(&normal, &exact_sub(&a, &o));
    if reach.sign() != along_ray.sign() {
        return false;
    }
    let scale = along_ray.clone();
    let x: [Exact; 3] = [0, 1, 2].map(|k| o[k].mul(&scale).add(&d[k].mul(&reach)));
    let scaled = |p: &[Exact; 3]| -> [Exact; 3] { [0, 1, 2].map(|k| p[k].mul(&scale)) };
    let (a, b, c) = (scaled(&a), scaled(&b), scaled(&c));
    let orient = |p: &[Exact; 2], q: &[Exact; 2], r: &[Exact; 2]| {
        q[0].sub(&p[0])
            .mul(&r[1].sub(&p[1]))
            .sub(&q[1].sub(&p[1]).mul(&r[0].sub(&p[0])))
            .sign()
    };
    let projected = |drop: usize| {
        let flat = |p: &[Exact; 3]| -> [Exact; 2] {
            [p[(drop + 1) % 3].clone(), p[(drop + 2) % 3].clone()]
        };
        (flat(&a), flat(&b), flat(&c), flat(&x))
    };
    let along_ray_axis = (0..3)
        .max_by(|&i, &j| d[i].abs().compare(&d[j].abs()))
        .unwrap_or(0);
    let drop = {
        let (pa, pb, pc, _) = projected(along_ray_axis);
        if orient(&pa, &pb, &pc) == Ordering::Equal {
            (0..3)
                .max_by(|&i, &j| normal[i].abs().compare(&normal[j].abs()))
                .unwrap_or(0)
        } else {
            along_ray_axis
        }
    };
    let (a, b, c, x) = projected(drop);
    let winding = orient(&a, &b, &c);
    if winding == Ordering::Equal {
        return false;
    }
    let before = |p: &[Exact; 2], q: &[Exact; 2]| match p[0].compare(&q[0]) {
        Ordering::Equal => p[1].compare(&q[1]) == Ordering::Less,
        other => other == Ordering::Less,
    };
    let owned = |p: &[Exact; 2], q: &[Exact; 2]| {
        let side = orient(p, q, &x);
        if side != Ordering::Equal {
            return side == winding;
        }
        let third = if before(p, q) {
            winding
        } else {
            winding.reverse()
        };
        third == Ordering::Greater
    };
    owned(&a, &b) && owned(&b, &c) && owned(&c, &a)
}

fn column(matrix: &Affine, index: usize) -> Vec3 {
    [matrix.m[index], matrix.m[4 + index], matrix.m[8 + index]]
}

const HALVES: usize = 2;
const THIRDS: usize = 3;

fn identifies_each(a: Vec3, b: Vec3) -> bool {
    (0..3).all(|k| identifies(a[k] - b[k]))
}

struct CircleLattice {
    rings: Vec<Ring>,
    every_ring: Ring,
    drawn: Vec<Vec3>,
    strays: RefCell<HashMap<u64, Rc<Vec<Vec3>>>>,
}

fn rotate(v: Vec3, axis: Vec3, angle: f64) -> Vec3 {
    turned(v, axis, (cos(angle), sin(angle)))
}

fn turned(v: Vec3, axis: Vec3, (c, s): (f64, f64)) -> Vec3 {
    let turn = cross(axis, v);
    [0, 1, 2].map(|j| v[j] * c + turn[j] * s)
}

fn raw_polygons(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    reach: f64,
) -> Vec<Vec<Vec3>> {
    let mut primitive = vec![false; triangles.len()];
    for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
        for index in span.triangles.clone() {
            primitive[index] = true;
        }
    }
    let mut edges: Vec<(Vec3, Vec3)> = Vec::new();
    let mut seen = HashSet::new();
    for (triangle, _) in triangles.iter().zip(&primitive).filter(|(_, p)| !**p) {
        let (low, high) = depth_span(triangle, axis);
        if high < axis.from - IDENTIFY_LDU || low > axis.to + IDENTIFY_LDU {
            continue;
        }
        for k in 0..3 {
            let a = radial_vector(triangle.points[k], axis);
            let b = radial_vector(triangle.points[(k + 1) % 3], axis);
            if a == [0.0, 0.0, 0.0]
                || b == [0.0, 0.0, 0.0]
                || same_direction(a, b)
                || dot(a, a) > reach * reach
                || dot(b, b) > reach * reach
            {
                continue;
            }
            let (ka, kb) = (a.map(f64::to_bits), b.map(f64::to_bits));
            let pair = if ka < kb { (ka, kb) } else { (kb, ka) };
            if seen.insert(pair) {
                edges.push((a, b));
            }
        }
    }
    let mut polygons: Vec<Vec<Vec3>> = Vec::new();
    let mut covered = vec![false; edges.len()];
    let mut circles: HashMap<u64, (Vec<Vec3>, Vec<Vec3>)> = HashMap::new();
    for (index, &(a, b)) in edges.iter().enumerate() {
        if covered[index] {
            continue;
        }
        let (ua, ub) = (unit(a), unit(b));
        let angle = atan2(dot(cross(ua, ub), axis.direction).abs(), dot(ua, ub));
        let sides = (2.0 * PI / angle).round() as usize;
        if sides < 3 {
            continue;
        }
        let step = 2.0 * PI / sides as f64;
        let radius = (dot(a, a).sqrt() + dot(b, b).sqrt()) / 2.0;
        let radius = sixteenth(radius).unwrap_or(radius);
        if radius * step <= 2.0 * IDENTIFY_LDU {
            continue;
        }
        let bisector = unit([0, 1, 2].map(|j| ua[j] + ub[j]));
        let toward_a = if dot(cross(bisector, ua), axis.direction) < 0.0 {
            -step / 2.0
        } else {
            step / 2.0
        };
        let seed = rotate(bisector, axis.direction, toward_a);
        let (near_circle, on_circle) = circles.entry(radius.to_bits()).or_insert_with(|| {
            let near: Vec<Vec3> = edges
                .iter()
                .flat_map(|&(u, v)| [u, v])
                .filter(|&p| can_meet_circle(p, radius))
                .collect();
            let on: Vec<Vec3> = near
                .iter()
                .copied()
                .filter(|&p| identifies_each(p, unit(p).map(|c| c * radius)))
                .collect();
            (near, on)
        });
        let first = (0..3).fold(seed, |from, _| {
            if on_circle.is_empty() {
                return from;
            }
            let sum: f64 = on_circle
                .iter()
                .map(|&p| {
                    let bearing = atan2(dot(cross(from, p), axis.direction), dot(from, p));
                    bearing - (bearing / step).round() * step
                })
                .sum();
            rotate(from, axis.direction, sum / on_circle.len() as f64)
        });
        let turns: Vec<(f64, f64)> = (0..sides)
            .map(|k| step * k as f64)
            .map(|angle| (cos(angle), sin(angle)))
            .collect();
        let ring_at = |from: Vec3| -> Vec<Vec3> {
            turns
                .iter()
                .map(|&turn| turned(from, axis.direction, turn))
                .collect()
        };
        let held_by = |from: Vec3| {
            let ring = ring_at(from);
            on_circle
                .iter()
                .filter(|&&p| {
                    let bearing = atan2(dot(cross(from, p), axis.direction), dot(from, p));
                    let k = (bearing / step).round().rem_euclid(sides as f64) as usize % sides;
                    identifies_each(p, ring[k].map(|c| c * radius))
                })
                .count()
        };
        let mut bounds: Vec<f64> = Vec::new();
        for &p in on_circle.iter() {
            let bearing = atan2(dot(cross(first, p), axis.direction), dot(first, p));
            let k = (bearing / step).round();
            let at = rotate(first, axis.direction, k * step);
            let tangent = cross(axis.direction, at);
            let (mut low, mut high) = (f64::NEG_INFINITY, f64::INFINITY);
            for j in 0..3 {
                let offset = p[j] - at[j] * radius;
                let speed = tangent[j] * radius;
                if speed == 0.0 {
                    continue;
                }
                let a = (offset - IDENTIFY_LDU) / speed;
                let b = (offset + IDENTIFY_LDU) / speed;
                low = low.max(a.min(b));
                high = high.min(a.max(b));
            }
            if low <= high {
                bounds.push(low);
                bounds.push(high);
            }
        }
        bounds.sort_by(f64::total_cmp);
        bounds.dedup();
        let middles: Vec<f64> = bounds.windows(2).map(|w| (w[0] + w[1]) / 2.0).collect();
        let first = bounds
            .iter()
            .chain(&middles)
            .map(|&shift| rotate(first, axis.direction, shift))
            .chain(std::iter::once(first))
            .map(|from| (held_by(from), from))
            .fold(
                (0, first),
                |best, next| {
                    if next.0 > best.0 {
                        next
                    } else {
                        best
                    }
                },
            )
            .1;
        let best = held_by(first);
        let mut kept: Vec<Vec<bool>> = Vec::new();
        let all_corners = edges.len() * 2;
        let complete = best == all_corners;
        for &shift in bounds.iter().chain(&middles).filter(|_| !complete) {
            let from = rotate(first, axis.direction, shift);
            if held_by(from) < best {
                continue;
            }
            let candidate = ring_at(from);
            let signature: Vec<bool> = near_circle
                .iter()
                .map(|&p| {
                    candidate
                        .iter()
                        .any(|d| identifies_each(p, d.map(|c| c * radius)))
                })
                .collect();
            if !kept.contains(&signature) {
                kept.push(signature);
                polygons.push(candidate);
            }
        }
        let polygon = ring_at(first);
        let positions: Vec<Vec3> = polygon.iter().map(|d| d.map(|c| c * radius)).collect();
        let on = |p: Vec3| {
            let bearing = atan2(dot(cross(first, p), axis.direction), dot(first, p));
            let k = (bearing / step).round().rem_euclid(sides as f64) as usize % sides;
            identifies_each(p, positions[k]).then_some(k)
        };
        let adjacent = |i: usize, l: usize| (i + 1) % sides == l || (l + 1) % sides == i;
        match (on(a), on(b)) {
            (Some(i), Some(l)) if adjacent(i, l) => {}
            _ => continue,
        }
        let mut held: Vec<usize> = Vec::new();
        let mut members: Vec<usize> = Vec::new();
        for (j, &(u, v)) in edges.iter().enumerate() {
            if let (Some(i), Some(l)) = (on(u), on(v)) {
                if adjacent(i, l) {
                    held.push(i);
                    held.push(l);
                    members.push(j);
                }
            }
        }
        held.sort_unstable();
        held.dedup();
        if held.len() < 4 {
            continue;
        }
        if held.len() == sides {
            for j in members {
                covered[j] = true;
            }
        }
        polygons.push(polygon);
    }
    polygons
}

impl CircleLattice {
    fn of(triangles: &[Triangle], spans: &[ReferenceSpan], axis: &BoreAxis, reach: f64) -> Self {
        let coaxial: Vec<&ReferenceSpan> = spans
            .iter()
            .filter(|s| is_circular_primitive(&s.reference))
            .filter(|s| coaxial_radius(s, axis.point, axis.direction).is_some())
            .collect();
        let mut drawn: Vec<Vec3> = Vec::new();
        for span in &coaxial {
            for &p in triangles[span.triangles.clone()]
                .iter()
                .flat_map(|t| t.points.iter())
            {
                let off = radial_vector(p, axis);
                if off != [0.0, 0.0, 0.0] && !drawn.contains(&off) {
                    drawn.push(off);
                }
            }
        }
        let Some(span) = coaxial.first() else {
            return Self::with_rings(raw_polygons(triangles, spans, axis, reach), drawn);
        };
        let seed = unit(radial_vector(
            along(axis.point, column(&span.matrix, 0), 1.0),
            axis,
        ));
        let segments = Self::segments(triangles, &coaxial, axis);
        let steps = segments * HALVES * THIRDS;
        let turn = cross(axis.direction, seed);
        let directions: Vec<Vec3> = (0..steps)
            .map(|k| {
                let angle = 2.0 * PI * k as f64 / steps as f64;
                let (c, s) = (cos(angle), sin(angle));
                [0, 1, 2].map(|j| seed[j] * c + turn[j] * s)
            })
            .collect();
        let mut polygons = raw_polygons(triangles, spans, axis, reach);
        for span in &coaxial {
            let own = unit(radial_vector(
                along(axis.point, column(&span.matrix, 0), 1.0),
                axis,
            ));
            if directions.iter().any(|d| identifies_each(*d, own)) {
                continue;
            }
            let ring: Vec<Vec3> = (0..steps)
                .map(|k| rotate(own, axis.direction, 2.0 * PI * k as f64 / steps as f64))
                .collect();
            if !polygons
                .iter()
                .any(|known| known.len() == steps && known.iter().any(|d| identifies_each(*d, own)))
            {
                polygons.push(ring);
            }
        }
        polygons.insert(0, directions);
        Self::with_rings(polygons, drawn)
    }

    fn with_rings(rings: Vec<Vec<Vec3>>, drawn: Vec<Vec3>) -> Self {
        Self {
            every_ring: Ring::of(rings.concat()),
            rings: rings.into_iter().map(Ring::of).collect(),
            drawn,
            strays: RefCell::default(),
        }
    }

    fn segments(triangles: &[Triangle], coaxial: &[&ReferenceSpan], axis: &BoreAxis) -> usize {
        let (e1, e2) = across(axis.direction);
        coaxial
            .iter()
            .filter_map(|span| {
                let mut corners: Vec<(f64, Vec3)> = triangles[span.triangles.clone()]
                    .iter()
                    .flat_map(|t| t.points)
                    .map(|p| radial_vector(p, axis))
                    .filter(|&d| !identifies_each(d, [0.0, 0.0, 0.0]))
                    .map(|d| (atan2(dot(d, e2), dot(d, e1)), d))
                    .collect();
                brick_math::sort_by(&mut corners, |a, b| a.0.total_cmp(&b.0));
                let next = corners.iter().cycle().skip(1);
                let gap = corners
                    .iter()
                    .zip(next)
                    .filter(|(corner, next)| !same_corner(corner.1, next.1))
                    .map(|(corner, next)| next.0 - corner.0)
                    .map(|gap| if gap <= 0.0 { gap + 2.0 * PI } else { gap })
                    .fold(f64::INFINITY, f64::min);
                gap.is_finite().then(|| (2.0 * PI / gap).round() as usize)
            })
            .min()
            .unwrap_or(0)
            .max(3)
    }

    fn best_tessellation(&self, faces: &[[Vec3; 3]], radii: &[f64]) -> Option<Tessellation> {
        let mut points: Vec<(Vec3, Vec<f64>)> = Vec::new();
        let mut known: HashMap<[u64; 3], Option<usize>> = HashMap::new();
        let mut point_of = |off: Vec3| {
            *known.entry(off.map(f64::to_bits)).or_insert_with(|| {
                let near: Vec<f64> = radii
                    .iter()
                    .copied()
                    .filter(|&radius| can_meet_circle(off, radius))
                    .collect();
                (!near.is_empty()).then(|| {
                    points.push((off, near));
                    points.len() - 1
                })
            })
        };
        let mut edges: BTreeSet<(usize, usize)> = BTreeSet::new();
        for face in faces {
            let [a, b, c] = face.map(&mut point_of);
            for (u, v) in [a.zip(b), b.zip(c), c.zip(a)].into_iter().flatten() {
                if u != v {
                    edges.insert((u.min(v), u.max(v)));
                }
            }
        }
        let mut best: Option<Tessellation> = None;
        for ring in self.rings.iter().rev() {
            let most = best.as_ref().map_or(0, Tessellation::drawn_segments);
            if most == edges.len() {
                break;
            }
            let corners: Vec<Option<Corner>> = points
                .iter()
                .map(|(off, near)| near.iter().find_map(|&radius| ring.corner(*off, radius)))
                .collect();
            best = tessellation_of(&corners, &edges)
                .filter(|t| t.drawn_segments() > most)
                .or(best);
        }
        best
    }

    fn strays(&self, radius: f64) -> Rc<Vec<Vec3>> {
        self.strays
            .borrow_mut()
            .entry(radius.to_bits())
            .or_insert_with(|| {
                let mut kept: Vec<Vec3> = Vec::new();
                for &off in &self.drawn {
                    let exact = unit(off).map(|c| c * radius);
                    if identifies_each(off, exact)
                        && self.every_ring.matches(exact, radius).next().is_none()
                        && !kept.iter().any(|&c| identifies_each(c, exact))
                    {
                        kept.push(exact);
                    }
                }
                Rc::new(kept)
            })
            .clone()
    }

    fn identify(&self, point: Vec3, axis: &BoreAxis, radius: f64) -> Option<Vec3> {
        let off = radial_vector(point, axis);
        self.every_ring
            .matches(off, radius)
            .min()
            .map(|index| self.every_ring.position(index, radius))
            .or_else(|| {
                self.strays(radius)
                    .iter()
                    .copied()
                    .find(|&c| identifies_each(off, c))
            })
    }

    fn holds(&self, triangle: &Triangle, axis: &BoreAxis, radius: f64) -> bool {
        triangle.points.iter().all(|&p| {
            let off = radial_vector(p, axis);
            self.every_ring.matches(off, radius).next().is_some()
                || self.strays(radius).iter().any(|&c| identifies_each(off, c))
        })
    }
}

fn can_meet_circle(off: Vec3, radius: f64) -> bool {
    (length(off) - radius).abs() <= 2.0 * IDENTIFY_LDU
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Corner {
    direction: Vec3,
    index: usize,
    sides: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Width {
    steps: usize,
    sides: usize,
}

impl Width {
    fn at_most(self, other: Width) -> bool {
        self.steps * other.sides <= other.steps * self.sides
    }
}

struct Ring {
    directions: Vec<Vec3>,
    coordinate: usize,
    ascending: Vec<(f64, usize)>,
}

impl Ring {
    fn of(directions: Vec<Vec3>) -> Self {
        let spread = |k: usize| {
            let (low, high) = directions
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), d| {
                    (low.min(d[k]), high.max(d[k]))
                });
            high - low
        };
        let coordinate = (0..3)
            .max_by(|&j, &k| spread(j).total_cmp(&spread(k)))
            .unwrap_or(0);
        let mut ascending: Vec<(f64, usize)> = directions
            .iter()
            .enumerate()
            .map(|(index, d)| (d[coordinate], index))
            .collect();
        brick_math::sort_by(&mut ascending, |a, b| a.0.total_cmp(&b.0));
        Self {
            directions,
            coordinate,
            ascending,
        }
    }

    fn position(&self, index: usize, radius: f64) -> Vec3 {
        self.directions[index].map(|c| c * radius)
    }

    fn matches(&self, off: Vec3, radius: f64) -> impl Iterator<Item = usize> + '_ {
        let target = off[self.coordinate];
        let first = self.ascending.partition_point(|&(along, _)| {
            along * radius < target && !identifies(along * radius - target)
        });
        self.ascending[first..]
            .iter()
            .take_while(move |&&(along, _)| identifies(along * radius - target))
            .map(|&(_, index)| index)
            .filter(move |&index| identifies_each(off, self.position(index, radius)))
    }

    fn corner(&self, off: Vec3, radius: f64) -> Option<Corner> {
        self.matches(off, radius).min().map(|index| Corner {
            direction: self.position(index, radius),
            index,
            sides: self.directions.len(),
        })
    }
}

fn wall_radii(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    lattice: &CircleLattice,
) -> Vec<Option<f64>> {
    let mut walls = vec![None; triangles.len()];
    for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
        if let Some(radius) = coaxial_radius(span, axis.point, axis.direction) {
            for index in span.triangles.clone() {
                if lattice.holds(&triangles[index], axis, radius) {
                    walls[index] = Some(radius);
                }
            }
        }
    }
    walls
}

fn free_radii(
    triangles: &[Triangle],
    walls: &[Option<f64>],
    centre: Vec3,
    axis: &BoreAxis,
) -> Option<Vec<f64>> {
    let (e1, e2) = across(axis.direction);
    (0..DIRECTIONS)
        .map(|k| {
            let angle = 2.0 * PI * k as f64 / DIRECTIONS as f64;
            let ray = [0, 1, 2].map(|i| e1[i] * cos(angle) + e2[i] * sin(angle));
            triangles
                .iter()
                .zip(walls)
                .filter_map(|(triangle, wall)| {
                    hit(centre, ray, triangle).map(|distance| wall.unwrap_or(distance))
                })
                .min_by(f64::total_cmp)
        })
        .collect()
}

fn locks(free: &[f64], tip: f64) -> bool {
    let narrowest = free.iter().copied().fold(f64::INFINITY, f64::min);
    let step = DIRECTIONS / ARMS;
    narrowest < tip - IDENTIFY_LDU
        && (0..step)
            .any(|phase| (0..ARMS).all(|arm| free[phase + arm * step] >= tip - IDENTIFY_LDU))
}

fn identified(value: f64) -> Result<f64, BoreError> {
    sixteenth(value).ok_or(BoreError::Unidentified)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InteriorEnd {
    Through,
    Open,
    Blind,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Interior {
    pub sections: Vec<BoreSection>,
    pub end: InteriorEnd,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct HoleMouth {
    pub point: Vec3,
    pub inward: Vec3,
    pub counterbore_radius: f64,
    pub counterbore_length: f64,
    pub bore_radius: f64,
    pub far: f64,
}

enum Slab {
    Clear { shape: BoreShape },
    Unidentified { radius: f64 },
    Blocked,
    Open,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum InteriorMiss {
    Refused,
    Closed,
    Unidentified { size: f64, length: f64 },
}

struct InteriorMesh<'m> {
    triangles: &'m [Triangle],
    walls: Vec<Option<f64>>,
    near: Vec<usize>,
    axis: BoreAxis,
    tessellations: Vec<Tessellation>,
    lattice: CircleLattice,
    welded: Vec<Triangle>,
    relief: Vec<Option<f64>>,
    axle: Option<&'m Profile>,
}

impl<'m> InteriorMesh<'m> {
    pub fn of(triangles: &'m [Triangle], spans: &[ReferenceSpan], mouth: &HoleMouth) -> Self {
        let axis = BoreAxis {
            point: mouth.point,
            direction: mouth.inward,
            from: 0.0,
            to: mouth.far + mouth.counterbore_length,
        };
        let lattice = CircleLattice::of(
            triangles,
            spans,
            &axis,
            mouth.counterbore_radius + IDENTIFY_LDU,
        );
        let mut walls = wall_radii(triangles, spans, &axis, &lattice);
        for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
            if coaxial_radius(span, axis.point, axis.direction).is_none() {
                continue;
            }
            let points = || {
                triangles[span.triangles.clone()]
                    .iter()
                    .flat_map(|t| t.points)
            };
            let (low, high) = triangles[span.triangles.clone()]
                .iter()
                .map(|t| depth_span(t, &axis))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), (a, b)| {
                    (l.min(a), h.max(b))
                });
            let (inner, outer) = points()
                .map(|p| radial(p, &axis))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), r| {
                    (l.min(r), h.max(r))
                });
            if identifies(high - low) && inner > IDENTIFY_LDU && inner < outer - IDENTIFY_LDU {
                for index in span.triangles.clone() {
                    walls[index].get_or_insert(inner);
                }
            }
        }
        for (index, triangle) in triangles.iter().enumerate() {
            let (low, high) = depth_span(triangle, &axis);
            if walls[index].is_some()
                && identifies(high - low)
                && (covers_axis(&triangle.points, &axis)
                    || triangle
                        .points
                        .iter()
                        .any(|&p| inside_bore(radial(p, &axis), mouth.bore_radius)))
            {
                walls[index] = None;
            }
        }
        let reach = mouth.counterbore_radius + IDENTIFY_LDU;
        let near = triangles
            .iter()
            .enumerate()
            .filter(|(index, triangle)| {
                let (low, high) = depth_span(triangle, &axis);
                high >= axis.from - IDENTIFY_LDU
                    && low <= axis.to + IDENTIFY_LDU
                    && (walls[*index].is_some_and(|r| r <= reach)
                        || triangle_near_axis(triangle, &axis, reach))
            })
            .map(|(index, _)| index)
            .collect();
        let mut mesh = InteriorMesh {
            triangles,
            walls,
            near,
            axis,
            tessellations: tessellations(triangles, spans, &axis, mouth, &lattice),
            lattice,
            welded: Vec::new(),
            relief: Vec::new(),
            axle: None,
        };
        mesh.welded = mesh.welded_triangles();
        mesh.relief = vec![None; triangles.len()];
        for &i in &mesh.near {
            if mesh.walls[i].is_none() {
                mesh.relief[i] = mesh.relief_radius(&triangles[i], mouth.bore_radius);
            }
        }
        mesh
    }

    fn depths(&self) -> Vec<f64> {
        let mut depths: Vec<f64> = self
            .near
            .iter()
            .flat_map(|&i| self.triangles[i].points)
            .map(|p| dot(sub(p, self.axis.point), self.axis.direction))
            .filter(|&t| t > self.axis.from + IDENTIFY_LDU && t < self.axis.to - IDENTIFY_LDU)
            .chain([self.axis.from, self.axis.to])
            .collect();
        depths.sort_by(f64::total_cmp);
        depths.dedup_by(|a, b| identifies(*a - *b));
        depths
    }

    fn welded_triangles(&self) -> Vec<Triangle> {
        let mut kept: Vec<(Vec3, f64, Vec3)> = Vec::new();
        let mut weld = |p: Vec3| -> Vec3 {
            let Some(radius) = sixteenth(radial(p, &self.axis)) else {
                return p;
            };
            let Some(off) = self.lattice.identify(p, &self.axis, radius) else {
                return p;
            };
            let depth = depth_of(p, &self.axis);
            match kept
                .iter()
                .find(|(o, d, _)| *o == off && identifies(d - depth))
            {
                Some((_, _, first)) => *first,
                None => {
                    kept.push((off, depth, p));
                    p
                }
            }
        };
        self.near
            .iter()
            .map(|&i| {
                let triangle = &self.triangles[i];
                Triangle {
                    points: triangle.points.map(&mut weld),
                    ..*triangle
                }
            })
            .collect()
    }

    fn relief_radius(&self, triangle: &Triangle, bore: f64) -> Option<f64> {
        let (low, high) = depth_span(triangle, &self.axis);
        if identifies(high - low) {
            return None;
        }
        let radius = triangle
            .points
            .iter()
            .find_map(|&p| sixteenth(radial(p, &self.axis)))
            .filter(|&r| r > bore)?;
        self.lattice
            .holds(triangle, &self.axis, radius)
            .then_some(radius)
    }

    fn rays(&self, depth: f64, bore: f64) -> Vec<Option<f64>> {
        let (e1, e2) = across(self.axis.direction);
        let centre = along(self.axis.point, self.axis.direction, depth);
        (0..DIRECTIONS)
            .map(|k| {
                let angle = 2.0 * PI * k as f64 / DIRECTIONS as f64;
                let ray = [0, 1, 2].map(|i| e1[i] * cos(angle) + e2[i] * sin(angle));
                self.near
                    .iter()
                    .zip(&self.welded)
                    .filter_map(|(&i, triangle)| {
                        hit(centre, ray, triangle).map(|d| match self.walls[i] {
                            Some(w) => w,
                            None if d < bore && self.chorded(&self.triangles[i], bore) => bore,
                            None => match self.relief[i] {
                                Some(r) if d < r => r,
                                _ => d,
                            },
                        })
                    })
                    .min_by(f64::total_cmp)
            })
            .collect()
    }

    fn crosses_axis(&self, from: f64, to: f64) -> bool {
        self.near.iter().any(|&i| {
            let triangle = &self.triangles[i];
            let (low, high) = depth_span(triangle, &self.axis);
            high > from + IDENTIFY_LDU
                && low < to - IDENTIFY_LDU
                && triangle_near_axis(triangle, &self.axis, IDENTIFY_LDU)
        })
    }

    fn enters(&self, from: f64, to: f64, radius: f64) -> Option<f64> {
        let inside = radius - IDENTIFY_LDU;
        self.near
            .iter()
            .filter_map(|&i| {
                let wall = self.walls[i];
                if wall.is_some_and(|w| w >= inside) {
                    return None;
                }
                let triangle = &self.triangles[i];
                entrance_depth(triangle, &self.axis, inside, from, to, &self.tessellations)
            })
            .min_by(f64::total_cmp)
    }

    fn unidentified_wall(&self, from: f64, to: f64, mouth: &HoleMouth) -> bool {
        let spans_slab = |triangle: &Triangle| {
            let (low, high) = depth_span(triangle, &self.axis);
            high > from + IDENTIFY_LDU && low < to - IDENTIFY_LDU && !identifies(high - low)
        };
        let drawn_bore = self.near.iter().any(|&i| {
            self.walls[i].is_some_and(|w| identifies(w - mouth.bore_radius))
                && spans_slab(&self.triangles[i])
        });
        if drawn_bore {
            return false;
        }
        self.near.iter().any(|&i| {
            let triangle = &self.triangles[i];
            if self.walls[i].is_some() || !spans_slab(triangle) {
                return false;
            }
            let radii = triangle.points.map(|p| radial(p, &self.axis));
            radii.iter().all(|&r| {
                !inside_bore(r, mouth.bore_radius) && r < mouth.counterbore_radius - IDENTIFY_LDU
            }) && ![mouth.bore_radius, mouth.counterbore_radius]
                .into_iter()
                .chain(radii.iter().filter_map(|&r| sixteenth(r)))
                .any(|r| self.lattice.holds(triangle, &self.axis, r))
        })
    }

    fn slab(&self, from: f64, to: f64, mouth: &HoleMouth) -> Slab {
        let middle = (from + to) / 2.0;
        let rays = self.rays(middle, mouth.bore_radius);
        let narrowest = rays.iter().flatten().copied().fold(f64::INFINITY, f64::min);
        if self.outward_wall(from, to, mouth) {
            return Slab::Unidentified { radius: narrowest };
        }
        let entered = self.enters(from, to, mouth.bore_radius).is_some();
        let crossing = self.crosses_axis(from, to);
        if narrowest < mouth.bore_radius - IDENTIFY_LDU || crossing || entered {
            let free: Vec<f64> = rays.iter().map(|r| r.unwrap_or(f64::INFINITY)).collect();
            if free.iter().all(|r| r.is_finite())
                && !crossing
                && !entered
                && self.polygon_bound(&free, mouth.bore_radius)
                && !self.unidentified_wall(from, to, mouth)
            {
                return Slab::Clear {
                    shape: BoreShape::Round {
                        radius: mouth.bore_radius,
                    },
                };
            }
            if free.iter().all(|r| r.is_finite()) && locks(&free, mouth.bore_radius) {
                if crossing
                    || self.unidentified_wall(from, to, mouth)
                    || !self.axle_fits(from, to, mouth.bore_radius, &[])
                {
                    return Slab::Unidentified { radius: narrowest };
                }
                return Slab::Clear {
                    shape: BoreShape::Axle {
                        tip: mouth.bore_radius,
                    },
                };
            }
            return Slab::Blocked;
        }
        let reach = mouth.counterbore_radius + IDENTIFY_LDU;
        if !enclosed(&rays, reach, self.segment()) {
            return Slab::Open;
        }
        if self.unidentified_wall(from, to, mouth) {
            return Slab::Unidentified { radius: narrowest };
        }
        match sixteenth(narrowest).filter(|&r| r >= mouth.bore_radius) {
            Some(radius) => Slab::Clear {
                shape: BoreShape::Round { radius },
            },
            None => Slab::Unidentified { radius: narrowest },
        }
    }

    fn polygon_bound(&self, free: &[f64], radius: f64) -> bool {
        let (e1, e2) = across(self.axis.direction);
        let n = free.len();
        free.iter().enumerate().all(|(k, &d)| {
            let angle = 2.0 * PI * k as f64 / n as f64;
            let ray = [0, 1, 2].map(|i| e1[i] * cos(angle) + e2[i] * sin(angle));
            let hit = along(self.axis.point, ray, d);
            on_facet(&[hit], &self.axis, radius, &self.tessellations)
        })
    }

    fn segment(&self) -> Width {
        self.tessellations
            .iter()
            .map(Tessellation::widest_segment)
            .fold(Width { steps: 0, sides: 1 }, |wide, w| {
                if wide.at_most(w) {
                    w
                } else {
                    wide
                }
            })
    }

    fn chorded(&self, triangle: &Triangle, radius: f64) -> bool {
        outside_polygon(&triangle.points, &self.axis, radius, &self.tessellations)
    }

    fn intrudes_across(&self, from: f64, to: f64, radius: f64) -> bool {
        self.intrusions_across(from, to, radius).next().is_some()
    }

    fn intrusions_across(
        &self,
        from: f64,
        to: f64,
        radius: f64,
    ) -> impl Iterator<Item = Vec<Vec3>> + '_ {
        let inside = radius - IDENTIFY_LDU;
        self.near.iter().filter_map(move |&i| {
            if self.walls[i].is_some_and(|w| w >= inside) {
                return None;
            }
            let triangle = &self.triangles[i];
            let (low, high) = depth_span(triangle, &self.axis);
            if high < from - IDENTIFY_LDU || low > to + IDENTIFY_LDU {
                return None;
            }
            let polygon = clipped_to(
                &clipped_to(&triangle.points, &self.axis, from, true),
                &self.axis,
                to,
                false,
            );
            (inside_bore(polygon_distance(&polygon, &self.axis), inside)
                && !outside_polygon(&triangle.points, &self.axis, inside, &self.tessellations)
                && !outside_polygon(&polygon, &self.axis, inside, &self.tessellations))
            .then_some(polygon)
        })
    }

    fn axle_fits(&self, from: f64, to: f64, bore: f64, boundary: &[Vec<Vec3>]) -> bool {
        let Some(profile) = self.axle else {
            return false;
        };
        let outline = profile.outline();
        let (e1, e2) = across(self.axis.direction);
        let flat = |p: Vec3| {
            let d = sub(p, self.axis.point);
            [dot(d, e1), dot(d, e2)]
        };
        let mut faces: Vec<Vec<Vec3>> = Vec::new();
        for &i in &self.near {
            if self.walls[i].is_some_and(|w| w >= bore - IDENTIFY_LDU) {
                continue;
            }
            let triangle = &self.triangles[i];
            let (low, high) = depth_span(triangle, &self.axis);
            if high <= from + IDENTIFY_LDU || low >= to - IDENTIFY_LDU {
                continue;
            }
            let polygon = clipped_to(
                &clipped_to(&triangle.points, &self.axis, from + IDENTIFY_LDU, true),
                &self.axis,
                to - IDENTIFY_LDU,
                false,
            );
            if polygon_distance(&polygon, &self.axis) < profile.radius() {
                faces.push(polygon);
            }
        }
        let projected: Vec<Vec<Point>> = faces
            .iter()
            .chain(boundary)
            .map(|face| face.iter().map(|&p| flat(p)).collect())
            .collect();
        let tip = outline
            .iter()
            .copied()
            .max_by(|a, b| (a[0] * a[0] + a[1] * a[1]).total_cmp(&(b[0] * b[0] + b[1] * b[1])))
            .unwrap_or([1.0, 0.0]);
        let tip_angle = atan2(tip[1], tip[0]);
        let quarter = PI / 2.0;
        let mut turns: Vec<f64> = Vec::new();
        let candidates = projected
            .iter()
            .flatten()
            .filter(|&&p| p != [0.0, 0.0])
            .map(|p| atan2(p[1], p[0]) - tip_angle)
            .chain((0..DIRECTIONS / ARMS).map(|k| 2.0 * PI * k as f64 / DIRECTIONS as f64));
        for turn in candidates {
            let turn = turn.rem_euclid(quarter);
            if !turns.iter().any(|&t| {
                let d = (t - turn).abs();
                d.min(quarter - d) * profile.radius() <= IDENTIFY_LDU
            }) {
                turns.push(turn);
            }
        }
        turns.into_iter().any(|turn| {
            let placed = profile.placed([0.0, 0.0], turn);
            let pockets = placed.eroded_pockets(IDENTIFY_LDU);
            if pockets.is_empty() {
                return false;
            }
            let toothed = pockets.iter().all(|pocket| {
                let mut intervals: Vec<(f64, f64)> = faces
                    .iter()
                    .filter_map(|face| {
                        let mut inside = face.clone();
                        for k in 0..pocket.len() {
                            let (a, b) = (pocket[k], pocket[(k + 1) % pocket.len()]);
                            inside = clip_by(&inside, |p| {
                                let q = flat(p);
                                (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])
                            });
                            if inside.is_empty() {
                                return None;
                            }
                        }
                        let span = inside
                            .iter()
                            .map(|&p| depth_of(p, &self.axis))
                            .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), d| {
                                (low.min(d), high.max(d))
                            });
                        (span.1 - span.0 > IDENTIFY_LDU).then_some(span)
                    })
                    .collect();
                intervals.sort_by(|a, b| a.0.total_cmp(&b.0));
                let mut reached = from + IDENTIFY_LDU;
                for (low, high) in intervals {
                    if low > reached + IDENTIFY_LDU {
                        break;
                    }
                    reached = reached.max(high);
                }
                reached >= to - IDENTIFY_LDU - IDENTIFY_LDU
            });
            if !toothed {
                return false;
            }
            let axle = placed.eroded(IDENTIFY_LDU);
            !projected.iter().any(|face| collides(&axle, face))
        })
    }

    fn outward_wall(&self, from: f64, to: f64, mouth: &HoleMouth) -> bool {
        self.near.iter().any(|&i| {
            let triangle = &self.triangles[i];
            if triangle.double_sided {
                return false;
            }
            let (low, high) = depth_span(triangle, &self.axis);
            if high <= from + IDENTIFY_LDU || low >= to - IDENTIFY_LDU || identifies(high - low) {
                return false;
            }
            let wall = triangle
                .points
                .iter()
                .all(|&p| radial(p, &self.axis) < mouth.counterbore_radius - IDENTIFY_LDU);
            wall && outward(triangle, &self.axis)
        })
    }

    fn faces_in(&self, from: f64, to: f64, radius: f64) -> bool {
        let mut inward = false;
        for &i in &self.near {
            let triangle = &self.triangles[i];
            if triangle.double_sided {
                continue;
            }
            let on_wall = self.walls[i].is_some_and(|w| identifies(w - radius))
                || self.lattice.holds(triangle, &self.axis, radius);
            if !on_wall {
                continue;
            }
            let c = [0, 1, 2].map(|k| triangle.points.iter().map(|p| p[k]).sum::<f64>() / 3.0);
            let depth = dot(sub(c, self.axis.point), self.axis.direction);
            if depth <= from + IDENTIFY_LDU || depth >= to - IDENTIFY_LDU {
                continue;
            }
            let [a, b, d] = triangle.points;
            let normal = cross(sub(b, a), sub(d, a));
            let off = radial_vector(c, &self.axis);
            let facing = dot(normal, off);
            if facing > 0.0 {
                return false;
            }
            inward |= facing < 0.0;
        }
        inward
    }
}

fn outward(triangle: &Triangle, axis: &BoreAxis) -> bool {
    if triangle.double_sided {
        return false;
    }
    let [a, b, c] = triangle.points.map(|p| p.map(Exact::from_f64));
    let normal = exact_cross(&exact_sub(&b, &a), &exact_sub(&c, &a));
    let direction = axis.direction.map(Exact::from_f64);
    let origin = axis.point.map(Exact::from_f64);
    let along_axis = exact_dot(&normal, &direction);
    let centroid = [0, 1, 2].map(|k| a[k].add(&b[k]).add(&c[k]));
    let three = Exact::from_f64(3.0);
    let offset = [0, 1, 2].map(|k| centroid[k].sub(&origin[k].mul(&three)));
    let facing = exact_dot(&normal, &offset).sub(&along_axis.mul(&exact_dot(&offset, &direction)));
    facing.sign() == Ordering::Greater
}

fn radial_vector(p: Vec3, axis: &BoreAxis) -> Vec3 {
    let d = sub(p, axis.point);
    sub(d, axis.direction.map(|x| x * dot(d, axis.direction)))
}

fn depth_span(triangle: &Triangle, axis: &BoreAxis) -> (f64, f64) {
    triangle
        .points
        .map(|p| dot(sub(p, axis.point), axis.direction))
        .into_iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), d| {
            (low.min(d), high.max(d))
        })
}

fn inside_bore(radius: f64, inside: f64) -> bool {
    radius < inside && !identifies(radius - inside)
}

fn same_corner(a: Vec3, b: Vec3) -> bool {
    let radius = length(a).min(length(b));
    let on_circle = |v: Vec3| unit(v).map(|c| c * radius);
    identifies_each(on_circle(a), on_circle(b))
}

fn same_direction(a: Vec3, b: Vec3) -> bool {
    let c = cross(a, b);
    c == [0.0, 0.0, 0.0] && dot(a, b) > 0.0
}

struct Tessellation {
    directions: Vec<Vec3>,
    corners: Vec<Corner>,
    drawn: Vec<bool>,
}

impl Tessellation {
    fn drawn_segments(&self) -> usize {
        self.drawn.iter().filter(|&&d| d).count()
    }

    fn holds_facet(&self, radials: &[Vec3], axis: &BoreAxis, radius: f64) -> bool {
        let side = |u: Vec3, v: Vec3| dot(cross(u, v), axis.direction);
        let n = self.directions.len();
        (0..n).filter(|&k| self.drawn[k]).any(|k| {
            let (low, high) = (self.directions[k], self.directions[(k + 1) % n]);
            let (l, h) = (unit(low), unit(high));
            let within = |distance: f64| distance >= 0.0 || identifies(distance);
            let at_corner = |d: Vec3, corner: Vec3| {
                let length = magnitude(d);
                identifies_each(d, corner.map(|c| c * length))
            };
            let inside = |d: Vec3| {
                side(low, high) >= 0.0
                    && ((within(side(l, d)) && within(side(d, h)))
                        || at_corner(d, l)
                        || at_corner(d, h))
            };
            if !radials.iter().all(|&d| inside(d)) {
                return false;
            }
            let normal = unit([0, 1, 2].map(|j| l[j] + h[j]));
            let chord = radius * dot(l, normal);
            radials.iter().all(|&d| !inside_bore(dot(d, normal), chord))
        })
    }

    fn holds_polygon(&self, radials: &[Vec3], axis: &BoreAxis, radius: f64) -> bool {
        if self.holds_facet(radials, axis, radius) {
            return true;
        }
        let side = |u: Vec3, v: Vec3| dot(cross(u, v), axis.direction);
        let n = self.directions.len();
        (0..n).all(|k| {
            let (low, high) = (self.directions[k], self.directions[(k + 1) % n]);
            if side(low, high) < 0.0 {
                return false;
            }
            let (l, h) = (unit(low), unit(high));
            if radials.iter().all(|&d| side(l, d) < 0.0)
                || radials.iter().all(|&d| side(d, h) < 0.0)
            {
                return true;
            }
            let normal = unit([0, 1, 2].map(|j| l[j] + h[j]));
            let chord = radius * dot(l, normal);
            let outside = |d: Vec3| !inside_bore(dot(d, normal), chord);
            if self.drawn[k] && radials.iter().all(|&d| outside(d)) {
                return true;
            }
            let piece = clip_by(&clip_by(radials, |d| side(l, d)), |d| side(d, h));
            if self.drawn[k] {
                piece.iter().all(|&d| outside(d))
            } else {
                let placed: Vec<Vec3> = piece
                    .iter()
                    .map(|&d| [0, 1, 2].map(|j| d[j] + axis.point[j]))
                    .collect();
                placed.is_empty() || !inside_bore(polygon_distance(&placed, axis), radius)
            }
        })
    }

    fn widest_segment(&self) -> Width {
        let n = self.corners.len();
        let sides = self.corners.first().map_or(1, |c| c.sides);
        let steps = (0..n)
            .filter(|&k| self.drawn[k])
            .map(|k| (self.corners[(k + 1) % n].index + sides - self.corners[k].index) % sides)
            .max()
            .unwrap_or(0);
        Width { steps, sides }
    }
}

fn tessellation_of(
    located: &[Option<Corner>],
    edges: &BTreeSet<(usize, usize)>,
) -> Option<Tessellation> {
    let mut corners: Vec<Corner> = Vec::new();
    for &corner in located.iter().flatten() {
        if !corners.iter().any(|k| k.index == corner.index) {
            corners.push(corner);
        }
    }
    corners.sort_by_key(|c| c.index);
    let n = corners.len();
    let mut drawn = vec![false; n];
    for &(u, v) in edges {
        let (Some(a), Some(b)) = (located[u], located[v]) else {
            continue;
        };
        if a.index == b.index {
            continue;
        }
        let find = |c: Corner| corners.iter().position(|e| e.index == c.index);
        if let (Some(i), Some(j)) = (find(a), find(b)) {
            if (i + 1) % n == j {
                drawn[i] = true;
            } else if (j + 1) % n == i {
                drawn[j] = true;
            }
        }
    }
    let directions = corners.iter().map(|c| c.direction).collect();
    (n >= 3 && drawn.iter().any(|&d| d)).then_some(Tessellation {
        directions,
        corners,
        drawn,
    })
}

fn identified_radii(faces: &[[Vec3; 3]]) -> impl Iterator<Item = f64> + '_ {
    faces
        .iter()
        .flatten()
        .filter_map(|&off| sixteenth(length(off)))
}

fn distinct(radii: impl Iterator<Item = f64>) -> Vec<f64> {
    radii.fold(Vec::new(), |mut all, r| {
        if !all.contains(&r) {
            all.push(r);
        }
        all
    })
}

fn tessellations(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    mouth: &HoleMouth,
    lattice: &CircleLattice,
) -> Vec<Tessellation> {
    let radials = |t: &Triangle| t.points.map(|p| radial_vector(p, axis));
    let mut out: Vec<Tessellation> = spans
        .iter()
        .filter(|s| is_circular_primitive(&s.reference))
        .filter_map(|span| {
            let radius = coaxial_radius(span, axis.point, axis.direction)?;
            let faces: Vec<[Vec3; 3]> = triangles[span.triangles.clone()]
                .iter()
                .map(radials)
                .collect();
            let radii = distinct(
                std::iter::once(radius)
                    .chain(identified_radii(&faces))
                    .filter(|&r| r > 0.0),
            );
            lattice.best_tessellation(&faces, &radii)
        })
        .collect();
    let widest = out.iter().map(Tessellation::widest_segment).fold(
        Width { steps: 0, sides: 1 },
        |wide, w| {
            if wide.at_most(w) {
                w
            } else {
                wide
            }
        },
    );
    let mut primitive = vec![false; triangles.len()];
    for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
        for index in span.triangles.clone() {
            primitive[index] = true;
        }
    }
    let faces: Vec<[Vec3; 3]> = triangles
        .iter()
        .zip(primitive)
        .filter(|&(t, from_primitive)| {
            let (low, high) = depth_span(t, axis);
            !from_primitive && high >= axis.from - IDENTIFY_LDU && low <= axis.to + IDENTIFY_LDU
        })
        .map(|(t, _)| radials(t))
        .collect();
    let between = |r: &f64| *r > mouth.bore_radius && *r < mouth.counterbore_radius;
    let radii = distinct(
        [mouth.bore_radius, mouth.counterbore_radius]
            .into_iter()
            .chain(identified_radii(&faces).filter(between)),
    );
    for radius in radii {
        if let Some(raw) = lattice.best_tessellation(&faces, &[radius]) {
            if raw.widest_segment().at_most(widest) {
                out.push(raw);
            }
        }
    }
    out
}

fn triangle_near_axis(triangle: &Triangle, axis: &BoreAxis, reach: f64) -> bool {
    let p = triangle.points;
    if p.iter().any(|&q| radial(q, axis) <= reach) {
        return true;
    }
    let (e1, e2) = across(axis.direction);
    let flat = p.map(|q| {
        let d = sub(q, axis.point);
        [dot(d, e1), dot(d, e2)]
    });
    let side = |u: [f64; 2], v: [f64; 2]| u[0] * v[1] - u[1] * v[0];
    let s = [
        side(flat[0], flat[1]),
        side(flat[1], flat[2]),
        side(flat[2], flat[0]),
    ];
    let scale = s.iter().map(|v| v.abs()).fold(0.0, f64::max);
    if scale > 0.0 && (s.iter().all(|&v| v >= 0.0) || s.iter().all(|&v| v <= 0.0)) {
        return true;
    }
    (0..3).any(|k| {
        let (u, v) = (flat[k], flat[(k + 1) % 3]);
        let d = [v[0] - u[0], v[1] - u[1]];
        let l = d[0] * d[0] + d[1] * d[1];
        let t = if l > 0.0 {
            (-(u[0] * d[0] + u[1] * d[1]) / l).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let q = [u[0] + t * d[0], u[1] + t * d[1]];
        (q[0] * q[0] + q[1] * q[1]).sqrt() <= reach
    })
}

fn covers_axis(polygon: &[Vec3], axis: &BoreAxis) -> bool {
    let (e1, e2) = across(axis.direction);
    let flat: Vec<[f64; 2]> = polygon
        .iter()
        .map(|&q| {
            let d = sub(q, axis.point);
            [dot(d, e1), dot(d, e2)]
        })
        .collect();
    if flat.len() < 3 {
        return false;
    }
    let s: Vec<f64> = (0..flat.len())
        .map(|k| {
            let (u, v) = (flat[k], flat[(k + 1) % flat.len()]);
            u[0] * v[1] - u[1] * v[0]
        })
        .collect();
    s.iter().any(|&v| v != 0.0) && (s.iter().all(|&v| v >= 0.0) || s.iter().all(|&v| v <= 0.0))
}

fn polygon_distance(polygon: &[Vec3], axis: &BoreAxis) -> f64 {
    if covers_axis(polygon, axis) {
        return 0.0;
    }
    (0..polygon.len())
        .map(|k| {
            let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
            let a = radial_vector(u, axis);
            let d = sub(radial_vector(v, axis), a);
            let l = dot(d, d);
            let t = if l > 0.0 {
                (-dot(a, d) / l).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let q = along(a, d, t);
            dot(q, q).sqrt()
        })
        .fold(f64::INFINITY, f64::min)
}

fn tangent_depths(triangle: &Triangle, polygon: &[Vec3], axis: &BoreAxis, radius: f64) -> Vec<f64> {
    let [a, b, c] = triangle.points;
    let normal = cross(sub(b, a), sub(c, a));
    let axial = dot(normal, axis.direction);
    let across_normal = sub(normal, axis.direction.map(|v| v * axial));
    let length = dot(across_normal, across_normal).sqrt();
    if axial == 0.0 || length == 0.0 {
        return Vec::new();
    }
    let direction = across_normal.map(|v| v / length);
    let level = dot(normal, sub(a, axis.point));
    [radius, -radius]
        .into_iter()
        .filter_map(|reach| {
            let depth = (level - length * reach) / axial;
            let point = along(along(axis.point, axis.direction, depth), direction, reach);
            let sides: Vec<f64> = (0..polygon.len())
                .map(|k| {
                    let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
                    dot(cross(sub(v, u), sub(point, u)), normal)
                })
                .collect();
            (sides.iter().all(|&v| v >= 0.0) || sides.iter().all(|&v| v <= 0.0)).then_some(depth)
        })
        .collect()
}

fn entrance_depth(
    triangle: &Triangle,
    axis: &BoreAxis,
    inside: f64,
    from: f64,
    to: f64,
    tessellations: &[Tessellation],
) -> Option<f64> {
    let (low, high) = depth_span(triangle, axis);
    if high < from + IDENTIFY_LDU || low > to - IDENTIFY_LDU {
        return None;
    }
    let polygon = clipped_to(
        &clipped_to(&triangle.points, axis, from + IDENTIFY_LDU, true),
        axis,
        to - IDENTIFY_LDU,
        false,
    );
    if polygon.len() < 3
        || !inside_bore(polygon_distance(&polygon, axis), inside)
        || outside_polygon(&triangle.points, axis, inside, tessellations)
        || outside_polygon(&polygon, axis, inside, tessellations)
    {
        return None;
    }
    let mut candidates: Vec<f64> = tangent_depths(triangle, &polygon, axis, inside);
    for k in 0..polygon.len() {
        let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
        if inside_bore(radial(u, axis), inside) {
            candidates.push(depth_of(u, axis));
        }
        for t in edge_inside(u, v, axis, inside) {
            candidates.push(depth_of([0, 1, 2].map(|j| u[j] + t * (v[j] - u[j])), axis));
        }
    }
    if candidates.is_empty() {
        if identifies(high - low) {
            return Some(depth_of(polygon[0], axis));
        }
        return polygon
            .iter()
            .map(|&p| depth_of(p, axis))
            .min_by(f64::total_cmp);
    }
    candidates.into_iter().min_by(f64::total_cmp)
}

fn depth_of(p: Vec3, axis: &BoreAxis) -> f64 {
    dot(sub(p, axis.point), axis.direction)
}

fn clipped_to(polygon: &[Vec3], axis: &BoreAxis, bound: f64, keep_above: bool) -> Vec<Vec3> {
    clip_by(polygon, |p| {
        if keep_above {
            depth_of(p, axis) - bound
        } else {
            bound - depth_of(p, axis)
        }
    })
}

fn clip_by(polygon: &[Vec3], distance: impl Fn(Vec3) -> f64) -> Vec<Vec3> {
    let mut out = Vec::with_capacity(polygon.len() + 1);
    for k in 0..polygon.len() {
        let (a, b) = (polygon[k], polygon[(k + 1) % polygon.len()]);
        let (da, db) = (distance(a), distance(b));
        if da >= 0.0 {
            out.push(a);
        }
        if (da >= 0.0) != (db >= 0.0) {
            let t = da / (da - db);
            out.push([0, 1, 2].map(|j| a[j] + t * (b[j] - a[j])));
        }
    }
    out
}

fn on_facet(points: &[Vec3], axis: &BoreAxis, radius: f64, tessellations: &[Tessellation]) -> bool {
    let radials: Vec<Vec3> = points.iter().map(|&p| radial_vector(p, axis)).collect();
    tessellations
        .iter()
        .any(|t| t.holds_facet(&radials, axis, radius))
}

fn outside_polygon(
    points: &[Vec3],
    axis: &BoreAxis,
    radius: f64,
    tessellations: &[Tessellation],
) -> bool {
    let radials: Vec<Vec3> = points.iter().map(|&p| radial_vector(p, axis)).collect();
    tessellations
        .iter()
        .any(|t| t.holds_polygon(&radials, axis, radius))
}

fn edge_inside(u: Vec3, v: Vec3, axis: &BoreAxis, inside: f64) -> Vec<f64> {
    let a = radial_vector(u, axis);
    let b = sub(radial_vector(v, axis), a);
    let qa = dot(b, b);
    let qb = 2.0 * dot(a, b);
    let qc = dot(a, a) - inside * inside;
    if qa <= 0.0 {
        return Vec::new();
    }
    let disc = qb * qb - 4.0 * qa * qc;
    if disc <= 0.0 {
        return Vec::new();
    }
    let root = disc.sqrt();
    [(-qb - root) / (2.0 * qa), (-qb + root) / (2.0 * qa)]
        .into_iter()
        .filter(|t| (0.0..=1.0).contains(t))
        .collect()
}

fn enclosed(rays: &[Option<f64>], reach: f64, segment: Width) -> bool {
    let open: Vec<bool> = rays.iter().map(|r| r.is_none_or(|d| d > reach)).collect();
    let n = open.len();
    if open.iter().all(|&o| o) {
        return false;
    }
    let start = open.iter().position(|&o| !o).unwrap_or(0);
    let mut longest = 0;
    let mut run = 0;
    for k in 1..=n {
        if open[(start + k) % n] {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    Width {
        steps: longest,
        sides: n,
    }
    .at_most(segment)
}

pub(crate) fn measured_interior(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    mouth: &HoleMouth,
    axle: Option<&Profile>,
) -> Result<Interior, InteriorMiss> {
    let mesh = &InteriorMesh {
        axle,
        ..InteriorMesh::of(triangles, spans, mouth)
    };
    let counterbore = mouth.counterbore_length;
    if !mesh.faces_in(0.0, counterbore, mouth.counterbore_radius) {
        return Err(InteriorMiss::Refused);
    }
    match mesh.slab(0.0, counterbore, mouth) {
        Slab::Clear { .. } => {}
        Slab::Unidentified { radius } => {
            return Err(InteriorMiss::Unidentified {
                size: radius,
                length: counterbore,
            });
        }
        Slab::Blocked | Slab::Open => return Err(InteriorMiss::Refused),
    }
    let mut depths = mesh.depths();
    depths.extend([counterbore, mouth.far]);
    depths.sort_by(f64::total_cmp);
    depths.dedup_by(|a, b| identifies(*a - *b));
    let mut sections = vec![BoreSection {
        shape: BoreShape::Round {
            radius: mouth.counterbore_radius,
        },
        length: counterbore,
    }];
    let push = |sections: &mut Vec<BoreSection>, shape: BoreShape, length: f64| {
        if length <= IDENTIFY_LDU {
            return;
        }
        match sections.last_mut() {
            Some(last) if last.shape == shape => last.length += length,
            _ => sections.push(BoreSection { shape, length }),
        }
    };
    let mut end = InteriorEnd::Through;
    let walked: Vec<(f64, f64)> = depths
        .windows(2)
        .map(|pair| (pair[0], pair[1]))
        .filter(|&(from, to)| to > counterbore + IDENTIFY_LDU && from < mouth.far - IDENTIFY_LDU)
        .collect();
    let mut pending: Option<Slab> = None;
    let mut notch_end = 0;
    let axle_slab = |slab: &Slab| {
        matches!(
            slab,
            Slab::Clear {
                shape: BoreShape::Axle { .. }
            }
        )
    };
    for (index, &(from, to)) in walked.iter().enumerate() {
        let slab = pending.take().unwrap_or_else(|| mesh.slab(from, to, mouth));
        if index == 0 {
            let boundary: Vec<_> = mesh
                .intrusions_across(counterbore, counterbore, mouth.bore_radius)
                .collect();
            if !boundary.is_empty()
                && !(axle_slab(&slab) && mesh.axle_fits(from, to, mouth.bore_radius, &boundary))
            {
                return Err(InteriorMiss::Closed);
            }
        }
        match slab {
            Slab::Clear { shape } => {
                push(&mut sections, shape, to - from);
                if to <= mouth.far + IDENTIFY_LDU {
                    let boundary: Vec<_> =
                        mesh.intrusions_across(to, to, mouth.bore_radius).collect();
                    if !boundary.is_empty() {
                        let mut axle: Option<(f64, f64)> =
                            matches!(shape, BoreShape::Axle { .. }).then_some((from, to));
                        if mesh.axle.is_some() {
                            if let Some(&(a, b)) = walked.get(index + 1) {
                                let next = mesh.slab(a, b, mouth);
                                if axle_slab(&next) {
                                    axle = Some((axle.map_or(a, |(start, _)| start), b));
                                }
                                pending = Some(next);
                            }
                        }
                        if !axle.is_some_and(|(a, b)| {
                            mesh.axle_fits(a, b, mouth.bore_radius, &boundary)
                        }) {
                            sixteenth(to).ok_or(InteriorMiss::Refused)?;
                            end = InteriorEnd::Blind;
                            break;
                        }
                    }
                }
            }
            Slab::Unidentified { radius } => {
                return Err(InteriorMiss::Unidentified {
                    size: radius,
                    length: to - from,
                });
            }
            Slab::Open => {
                let bore = BoreShape::Round {
                    radius: mouth.bore_radius,
                };
                if index >= notch_end
                    && sections.len() > 1
                    && sections.last().is_some_and(|s| s.shape == bore)
                {
                    for (next, &(a, b)) in walked.iter().enumerate().skip(index) {
                        match mesh.slab(a, b, mouth) {
                            Slab::Open => {
                                let rays = mesh.rays((a + b) / 2.0, mouth.bore_radius);
                                if !rays
                                    .iter()
                                    .any(|r| r.is_some_and(|d| identifies(d - mouth.bore_radius)))
                                {
                                    break;
                                }
                            }
                            Slab::Clear { shape } => {
                                if shape == bore
                                    && !mesh.intrudes_across(from, a, mouth.bore_radius)
                                {
                                    notch_end = next;
                                }
                                break;
                            }
                            Slab::Blocked | Slab::Unidentified { .. } => break,
                        }
                    }
                }
                if index < notch_end {
                    push(&mut sections, bore, to - from);
                    continue;
                }
                if mesh.intrudes_across(from, mouth.far, mouth.bore_radius) {
                    return Err(InteriorMiss::Refused);
                }
                end = InteriorEnd::Open;
                break;
            }
            Slab::Blocked => {
                let at = mesh.enters(from, to, mouth.bore_radius).unwrap_or(from);
                let at = sixteenth(at.clamp(from, to)).ok_or(InteriorMiss::Refused)?;
                push(
                    &mut sections,
                    BoreShape::Round {
                        radius: mouth.bore_radius,
                    },
                    at - from,
                );
                end = InteriorEnd::Blind;
                break;
            }
        }
    }
    let mut out = Vec::with_capacity(sections.len());
    for section in sections {
        let length = sixteenth(section.length).ok_or(InteriorMiss::Unidentified {
            size: match section.shape {
                BoreShape::Round { radius } => radius,
                BoreShape::Axle { tip } => tip,
            },
            length: section.length,
        })?;
        out.push(BoreSection {
            shape: section.shape,
            length,
        });
    }
    let bored = out.iter().skip(1).any(|s| {
        s.length > IDENTIFY_LDU
            && (matches!(s.shape, BoreShape::Round { radius } if identifies(radius - mouth.bore_radius))
                || matches!(s.shape, BoreShape::Axle { .. }))
    });
    if bored {
        Ok(Interior { sections: out, end })
    } else {
        Err(InteriorMiss::Refused)
    }
}

pub fn bore_sections(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    axle_tip: Option<f64>,
) -> Result<Vec<BoreSection>, BoreError> {
    let reach = spans
        .iter()
        .filter(|s| is_circular_primitive(&s.reference))
        .filter_map(|s| coaxial_radius(s, axis.point, axis.direction))
        .fold(0.0, f64::max)
        + IDENTIFY_LDU;
    let lattice = CircleLattice::of(triangles, spans, axis, reach);
    let walls = wall_radii(triangles, spans, axis, &lattice);
    let mut depths: Vec<f64> = triangles
        .iter()
        .flat_map(|t| t.points)
        .map(|p| dot(sub(p, axis.point), axis.direction))
        .filter(|&t| t > axis.from + IDENTIFY_LDU && t < axis.to - IDENTIFY_LDU)
        .chain([axis.from, axis.to])
        .collect();
    brick_math::sort_by(&mut depths, f64::total_cmp);
    depths.dedup_by(|a, b| identifies(*a - *b));
    let mut sections: Vec<BoreSection> = Vec::new();
    for pair in depths.windows(2) {
        let centre = along(axis.point, axis.direction, (pair[0] + pair[1]) / 2.0);
        let free = free_radii(triangles, &walls, centre, axis).ok_or(BoreError::OpenDirection)?;
        let shape = match axle_tip {
            Some(tip) if locks(&free, tip) => BoreShape::Axle { tip },
            _ => BoreShape::Round {
                radius: identified(free.iter().copied().fold(f64::INFINITY, f64::min))?,
            },
        };
        let length = pair[1] - pair[0];
        match sections.last_mut() {
            Some(last) if last.shape == shape => last.length += length,
            _ => sections.push(BoreSection { shape, length }),
        }
    }
    sections
        .into_iter()
        .map(|s| {
            Ok(BoreSection {
                length: identified(s.length)?,
                ..s
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn triangle(points: [Vec3; 3]) -> Triangle {
        Triangle {
            color: 16,
            points,
            double_sided: true,
            unclipped: false,
        }
    }

    #[test]
    fn a_ray_just_outside_an_edge_misses_and_a_shared_edge_is_hit_once() {
        let origin = [0.0, 0.0, 0.0];
        let first = triangle([[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0]]);
        let second = triangle([[0.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0]]);
        let outside = [0.5, -1e-12, 1.0];
        assert_eq!(hit(origin, outside, &first), None);
        let shared = [0.5, 0.5, 1.0];
        let hits = [&first, &second]
            .iter()
            .filter(|t| hit(origin, shared, t).is_some())
            .count();
        assert_eq!(hits, 1);
    }

    #[test]
    fn a_ring_finds_the_same_corner_as_a_look_at_each_corner_in_turn() {
        let at = |turn: f64| [0.0, cos(2.0 * PI * turn), sin(2.0 * PI * turn)];
        let corners: Vec<Vec3> = (0..96)
            .map(|k| at(k as f64 / 96.0))
            .chain((0..16).map(|k| at(k as f64 / 16.0 + 1e-9)))
            .collect();
        let ring = Ring::of(corners.clone());
        let mut found = 0;
        for radius in [4.0, 6.0, 8.0] {
            for step in 0..960 {
                let on_circle = at(step as f64 / 960.0).map(|c| c * radius);
                for nudge in [0.0, IDENTIFY_LDU, -IDENTIFY_LDU, 2.0 * IDENTIFY_LDU] {
                    let off = [on_circle[0], on_circle[1] + nudge, on_circle[2] - nudge];
                    let in_turn = corners
                        .iter()
                        .position(|c| identifies_each(off, c.map(|c| c * radius)));
                    assert_eq!(ring.corner(off, radius).map(|corner| corner.index), in_turn);
                    found += usize::from(in_turn.is_some());
                }
            }
        }
        assert_eq!(found, 3 * 3 * 96);
    }

    #[test]
    fn segment_widths_are_index_gaps_on_the_ring() {
        let indices = [0, 2, 5, 7, 10, 13];
        let corners: Vec<Corner> = indices
            .iter()
            .map(|&index| {
                let angle = 2.0 * PI * index as f64 / 16.0;
                Corner {
                    direction: [cos(angle), sin(angle), 0.0],
                    index,
                    sides: 16,
                }
            })
            .collect();
        let tessellation = Tessellation {
            directions: corners.iter().map(|c| c.direction).collect(),
            drawn: vec![true; corners.len()],
            corners,
        };
        assert_eq!(
            tessellation.widest_segment(),
            Width {
                steps: 3,
                sides: 16
            }
        );
    }
}
