use std::collections::HashSet;
use std::f64::consts::PI;

use crate::bands::coaxial_radius;
use crate::technic::is_circular_primitive;
use brick_ldraw::flatten::{ReferenceSpan, Triangle};
use brick_math::affine::{Affine, Vec3};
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

fn radial(p: Vec3, axis: &BoreAxis) -> f64 {
    let d = sub(p, axis.point);
    let off = sub(d, axis.direction.map(|c| c * dot(d, axis.direction)));
    dot(off, off).sqrt()
}

const BARYCENTRIC_GUARD: f64 = 1e-9;

fn hit(origin: Vec3, ray: Vec3, triangle: &Triangle) -> Option<f64> {
    let [a, b, c] = triangle.points;
    let e1 = sub(b, a);
    let e2 = sub(c, a);
    let p = cross(ray, e2);
    let det = dot(e1, p);
    if det.abs() <= f64::EPSILON {
        return None;
    }
    let s = sub(origin, a);
    let u = dot(s, p) / det;
    let q = cross(s, e1);
    let v = dot(ray, q) / det;
    let t = dot(e2, q) / det;
    (u >= -BARYCENTRIC_GUARD
        && v >= -BARYCENTRIC_GUARD
        && u + v <= 1.0 + BARYCENTRIC_GUARD
        && t > 0.0)
        .then_some(t)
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
    directions: Vec<Vec3>,
    drawn: Vec<Vec3>,
    polygons: Vec<Vec<Vec3>>,
}

fn rotate(v: Vec3, axis: Vec3, angle: f64) -> Vec3 {
    let (c, s) = (cos(angle), sin(angle));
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
        let first = rotate(bisector, axis.direction, -step / 2.0);
        let polygon: Vec<Vec3> = (0..sides)
            .map(|k| rotate(first, axis.direction, step * k as f64))
            .collect();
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
        for j in members {
            covered[j] = true;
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
            return Self {
                directions: Vec::new(),
                drawn,
                polygons: raw_polygons(triangles, spans, axis, reach),
            };
        };
        let seed = unit(radial_vector(
            along(axis.point, column(&span.matrix, 0), 1.0),
            axis,
        ));
        let segments = Self::segments(triangles, &coaxial, axis);
        let steps = segments * HALVES * THIRDS;
        let turn = cross(axis.direction, seed);
        let directions = (0..steps)
            .map(|k| {
                let angle = 2.0 * PI * k as f64 / steps as f64;
                let (c, s) = (cos(angle), sin(angle));
                [0, 1, 2].map(|j| seed[j] * c + turn[j] * s)
            })
            .collect();
        Self {
            directions,
            drawn,
            polygons: raw_polygons(triangles, spans, axis, reach),
        }
    }

    fn segments(triangles: &[Triangle], coaxial: &[&ReferenceSpan], axis: &BoreAxis) -> usize {
        let (e1, e2) = across(axis.direction);
        coaxial
            .iter()
            .filter_map(|span| {
                let mut bearings: Vec<f64> = triangles[span.triangles.clone()]
                    .iter()
                    .flat_map(|t| t.points)
                    .map(|p| radial_vector(p, axis))
                    .filter(|&d| d != [0.0, 0.0, 0.0])
                    .map(|d| atan2(dot(d, e2), dot(d, e1)))
                    .collect();
                bearings.sort_by(f64::total_cmp);
                bearings.dedup_by(|a, b| (*a - *b).abs() <= f64::EPSILON * 64.0);
                let n = bearings.len();
                let gaps = (0..n).map(|k| {
                    let gap = bearings[(k + 1) % n] - bearings[k];
                    if gap <= 0.0 {
                        gap + 2.0 * PI
                    } else {
                        gap
                    }
                });
                let gap = gaps.fold(f64::INFINITY, f64::min);
                (n >= 2 && gap.is_finite()).then(|| (2.0 * PI / gap).round() as usize)
            })
            .min()
            .unwrap_or(0)
            .max(3)
    }

    fn identify_direction(&self, point: Vec3, axis: &BoreAxis) -> Option<Vec3> {
        let off = radial_vector(point, axis);
        if off == [0.0, 0.0, 0.0] {
            return None;
        }
        let radius = dot(off, off).sqrt();
        let radius = sixteenth(radius).unwrap_or(radius);
        self.directions
            .iter()
            .map(|d| d.map(|c| c * radius))
            .find(|&c| identifies_each(off, c))
            .or_else(|| {
                let exact = unit(off).map(|c| c * radius);
                identifies_each(off, exact).then_some(exact)
            })
    }

    fn circle(&self, radius: f64) -> Circle {
        let mut positions: Vec<Vec3> = self
            .directions
            .iter()
            .chain(self.polygons.iter().flatten())
            .map(|d| d.map(|c| c * radius))
            .collect();
        for &off in &self.drawn {
            let exact = unit(off).map(|c| c * radius);
            if identifies_each(off, exact) && !positions.iter().any(|&c| identifies_each(c, exact))
            {
                positions.push(exact);
            }
        }
        Circle { positions }
    }
}

struct Circle {
    positions: Vec<Vec3>,
}

impl Circle {
    fn identify(&self, point: Vec3, axis: &BoreAxis) -> Option<Vec3> {
        let off = radial_vector(point, axis);
        self.positions
            .iter()
            .copied()
            .find(|&c| identifies_each(off, c))
    }

    fn holds(&self, triangle: &Triangle, axis: &BoreAxis) -> bool {
        triangle
            .points
            .iter()
            .all(|&p| self.identify(p, axis).is_some())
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
            let circle = lattice.circle(radius);
            for index in span.triangles.clone() {
                if circle.holds(&triangles[index], axis) {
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
        InteriorMesh {
            triangles,
            walls,
            near,
            axis,
            tessellations: tessellations(triangles, spans, &axis, mouth, &lattice),
            lattice,
        }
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

    fn rays(&self, depth: f64, bore: f64) -> Vec<Option<f64>> {
        let (e1, e2) = across(self.axis.direction);
        let centre = along(self.axis.point, self.axis.direction, depth);
        (0..DIRECTIONS)
            .map(|k| {
                let angle = 2.0 * PI * k as f64 / DIRECTIONS as f64;
                let ray = [0, 1, 2].map(|i| e1[i] * cos(angle) + e2[i] * sin(angle));
                self.near
                    .iter()
                    .filter_map(|&i| {
                        hit(centre, ray, &self.triangles[i]).map(|d| match self.walls[i] {
                            Some(w) => w,
                            None if d < bore && self.chorded(&self.triangles[i], bore) => bore,
                            None => d,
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

    fn slab(&self, from: f64, to: f64, mouth: &HoleMouth) -> Slab {
        let middle = (from + to) / 2.0;
        let rays = self.rays(middle, mouth.bore_radius);
        let narrowest = rays.iter().flatten().copied().fold(f64::INFINITY, f64::min);
        if narrowest < mouth.bore_radius - IDENTIFY_LDU
            || self.crosses_axis(from, to)
            || self.enters(from, to, mouth.bore_radius).is_some()
        {
            let free: Vec<f64> = rays.iter().map(|r| r.unwrap_or(f64::INFINITY)).collect();
            if free.iter().all(|r| r.is_finite())
                && !self.crosses_axis(from, to)
                && self.polygon_bound(&free, mouth.bore_radius)
            {
                return Slab::Clear {
                    shape: BoreShape::Round {
                        radius: mouth.bore_radius,
                    },
                };
            }
            if free.iter().all(|r| r.is_finite()) && locks(&free, mouth.bore_radius) {
                return Slab::Clear {
                    shape: BoreShape::Axle {
                        tip: mouth.bore_radius,
                    },
                };
            }
            return Slab::Blocked;
        }
        let reach = mouth.counterbore_radius + IDENTIFY_LDU;
        if !enclosed(&rays, reach, self.segment_angle()) {
            return Slab::Open;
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

    fn segment_angle(&self) -> f64 {
        self.tessellations
            .iter()
            .map(|t| t.widest_segment(&self.axis))
            .fold(0.0, f64::max)
    }

    fn chorded(&self, triangle: &Triangle, radius: f64) -> bool {
        let p = triangle.points;
        on_facet(&p, &self.axis, radius, &self.tessellations)
            || (0..3)
                .filter(|&k| {
                    chord_of_bore(
                        p[k],
                        p[(k + 1) % 3],
                        &self.axis,
                        radius,
                        &self.tessellations,
                    )
                })
                .count()
                >= 2
    }

    fn intrudes_across(&self, from: f64, to: f64, radius: f64) -> bool {
        let inside = radius - IDENTIFY_LDU;
        self.near.iter().any(|&i| {
            if self.walls[i].is_some_and(|w| w >= inside) {
                return false;
            }
            let triangle = &self.triangles[i];
            let (low, high) = depth_span(triangle, &self.axis);
            if high < from - IDENTIFY_LDU || low > to + IDENTIFY_LDU {
                return false;
            }
            let polygon = clipped_to(
                &clipped_to(&triangle.points, &self.axis, from, true),
                &self.axis,
                to,
                false,
            );
            if polygonal_wall(&polygon, &self.axis, inside, &self.tessellations) {
                return false;
            }
            polygon
                .iter()
                .any(|&p| inside_bore(radial(p, &self.axis), inside))
                || (0..polygon.len()).any(|k| {
                    let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
                    !chord_of_bore(u, v, &self.axis, inside, &self.tessellations)
                        && !edge_inside(u, v, &self.axis, inside).is_empty()
                })
                || covers_axis(&polygon, &self.axis)
        })
    }

    fn faces_in(&self, from: f64, to: f64, radius: f64) -> bool {
        let circle = self.lattice.circle(radius);
        let mut inward = false;
        for &i in &self.near {
            let triangle = &self.triangles[i];
            if triangle.double_sided {
                continue;
            }
            let on_wall = self.walls[i].is_some_and(|w| identifies(w - radius))
                || circle.holds(triangle, &self.axis);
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

fn same_direction(a: Vec3, b: Vec3) -> bool {
    let c = cross(a, b);
    c == [0.0, 0.0, 0.0] && dot(a, b) > 0.0
}

struct Tessellation {
    directions: Vec<Vec3>,
    drawn: Vec<bool>,
    same: fn(Vec3, Vec3) -> bool,
}

impl Tessellation {
    fn within_one_segment(&self, a: Vec3, b: Vec3, axis: &BoreAxis) -> bool {
        let side = |u: Vec3, v: Vec3| dot(cross(u, v), axis.direction);
        let n = self.directions.len();
        (0..n).filter(|&k| self.drawn[k]).any(|k| {
            let (low, high) = (self.directions[k], self.directions[(k + 1) % n]);
            let inside = |d: Vec3| {
                (side(low, d) >= 0.0 || (self.same)(d, low))
                    && (side(d, high) >= 0.0 || (self.same)(d, high))
                    && side(low, high) >= 0.0
            };
            inside(a) && inside(b)
        })
    }

    fn holds_facet(&self, radials: &[Vec3], axis: &BoreAxis, radius: f64) -> bool {
        let side = |u: Vec3, v: Vec3| dot(cross(u, v), axis.direction);
        let n = self.directions.len();
        (0..n).filter(|&k| self.drawn[k]).any(|k| {
            let (low, high) = (self.directions[k], self.directions[(k + 1) % n]);
            let inside = |d: Vec3| {
                (side(low, d) >= 0.0 || (self.same)(d, low))
                    && (side(d, high) >= 0.0 || (self.same)(d, high))
                    && side(low, high) >= 0.0
            };
            if !radials.iter().all(|&d| inside(d)) {
                return false;
            }
            let (l, h) = (unit(low), unit(high));
            let normal = unit([0, 1, 2].map(|j| l[j] + h[j]));
            let chord = radius * dot(l, normal);
            radials.iter().all(|&d| !inside_bore(dot(d, normal), chord))
        })
    }

    fn widest_segment(&self, axis: &BoreAxis) -> f64 {
        let (e1, e2) = across(axis.direction);
        let bearing = |d: Vec3| atan2(dot(d, e2), dot(d, e1));
        let n = self.directions.len();
        let gaps: Vec<f64> = (0..n)
            .filter(|&k| self.drawn[k])
            .map(|k| {
                let gap = bearing(self.directions[(k + 1) % n]) - bearing(self.directions[k]);
                if gap < 0.0 {
                    gap + 2.0 * PI
                } else {
                    gap
                }
            })
            .collect();
        let narrowest = gaps.iter().copied().fold(f64::INFINITY, f64::min);
        if !narrowest.is_finite() {
            return 0.0;
        }
        let sides = (2.0 * PI / narrowest).round().max(1.0);
        let step = 2.0 * PI / sides;
        gaps.iter()
            .map(|&gap| (gap / step).round() * step)
            .fold(0.0, f64::max)
    }
}

fn tessellation_of(
    faces: &[&Triangle],
    axis: &BoreAxis,
    locate: impl Fn(Vec3) -> Option<Vec3>,
    same: fn(Vec3, Vec3) -> bool,
) -> Option<Tessellation> {
    let (e1, e2) = across(axis.direction);
    let mut directions: Vec<Vec3> = Vec::new();
    for d in faces.iter().flat_map(|t| t.points).filter_map(&locate) {
        if d != [0.0, 0.0, 0.0] && !directions.iter().any(|&k| same(k, d)) {
            directions.push(d);
        }
    }
    directions
        .sort_by(|&a, &b| atan2(dot(a, e2), dot(a, e1)).total_cmp(&atan2(dot(b, e2), dot(b, e1))));
    let n = directions.len();
    let mut drawn = vec![false; n];
    for triangle in faces {
        for k in 0..3 {
            let (u, v) = (triangle.points[k], triangle.points[(k + 1) % 3]);
            let (Some(a), Some(b)) = (locate(u), locate(v)) else {
                continue;
            };
            if a == [0.0, 0.0, 0.0] || b == [0.0, 0.0, 0.0] || same_direction(a, b) {
                continue;
            }
            let find = |d: Vec3| directions.iter().position(|&e| same(e, d));
            if let (Some(i), Some(j)) = (find(a), find(b)) {
                if (i + 1) % n == j {
                    drawn[i] = true;
                } else if (j + 1) % n == i {
                    drawn[j] = true;
                }
            }
        }
    }
    (n >= 3 && drawn.iter().any(|&d| d)).then_some(Tessellation {
        directions,
        drawn,
        same,
    })
}

fn tessellations(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    mouth: &HoleMouth,
    lattice: &CircleLattice,
) -> Vec<Tessellation> {
    let mut out: Vec<Tessellation> = spans
        .iter()
        .filter(|s| is_circular_primitive(&s.reference))
        .filter(|s| coaxial_radius(s, axis.point, axis.direction).is_some())
        .filter_map(|span| {
            let faces: Vec<&Triangle> = triangles[span.triangles.clone()].iter().collect();
            tessellation_of(
                &faces,
                axis,
                |p| lattice.identify_direction(p, axis),
                same_direction,
            )
        })
        .collect();
    let widest = out
        .iter()
        .map(|t| t.widest_segment(axis))
        .fold(0.0, f64::max);
    let mut primitive = vec![false; triangles.len()];
    for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
        for index in span.triangles.clone() {
            primitive[index] = true;
        }
    }
    let faces: Vec<&Triangle> = triangles
        .iter()
        .zip(primitive)
        .filter(|&(t, from_primitive)| {
            let (low, high) = depth_span(t, axis);
            !from_primitive && high >= axis.from - IDENTIFY_LDU && low <= axis.to + IDENTIFY_LDU
        })
        .map(|(t, _)| t)
        .collect();
    for radius in [mouth.bore_radius, mouth.counterbore_radius] {
        let circle = lattice.circle(radius);
        if let Some(raw) =
            tessellation_of(&faces, axis, |p| circle.identify(p, axis), same_direction)
        {
            if raw.widest_segment(axis) <= widest {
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

fn entrance_depth(
    triangle: &Triangle,
    axis: &BoreAxis,
    inside: f64,
    from: f64,
    to: f64,
    tessellations: &[Tessellation],
) -> Option<f64> {
    let polygon = clipped_to(
        &clipped_to(&triangle.points, axis, from + IDENTIFY_LDU, true),
        axis,
        to - IDENTIFY_LDU,
        false,
    );
    if polygon.len() < 3 || polygonal_wall(&polygon, axis, inside, tessellations) {
        return None;
    }
    let mut candidates: Vec<f64> = Vec::new();
    for k in 0..polygon.len() {
        let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
        if inside_bore(radial(u, axis), inside) {
            candidates.push(depth_of(u, axis));
        }
        if chord_of_bore(u, v, axis, inside, tessellations) {
            continue;
        }
        for t in edge_inside(u, v, axis, inside) {
            candidates.push(depth_of([0, 1, 2].map(|j| u[j] + t * (v[j] - u[j])), axis));
        }
    }
    candidates.into_iter().min_by(f64::total_cmp)
}

fn depth_of(p: Vec3, axis: &BoreAxis) -> f64 {
    dot(sub(p, axis.point), axis.direction)
}

fn clipped_to(polygon: &[Vec3], axis: &BoreAxis, bound: f64, keep_above: bool) -> Vec<Vec3> {
    let kept = |p: Vec3| {
        if keep_above {
            depth_of(p, axis) >= bound
        } else {
            depth_of(p, axis) <= bound
        }
    };
    let mut out = Vec::with_capacity(polygon.len() + 1);
    for k in 0..polygon.len() {
        let (a, b) = (polygon[k], polygon[(k + 1) % polygon.len()]);
        if kept(a) {
            out.push(a);
        }
        if kept(a) != kept(b) {
            let (da, db) = (depth_of(a, axis), depth_of(b, axis));
            let t = (bound - da) / (db - da);
            out.push([0, 1, 2].map(|j| a[j] + t * (b[j] - a[j])));
        }
    }
    out
}

fn chord_of_bore(
    u: Vec3,
    v: Vec3,
    axis: &BoreAxis,
    inside: f64,
    tessellations: &[Tessellation],
) -> bool {
    if inside_bore(radial(u, axis), inside) || inside_bore(radial(v, axis), inside) {
        return false;
    }
    let (a, b) = (radial_vector(u, axis), radial_vector(v, axis));
    tessellations
        .iter()
        .any(|t| t.within_one_segment(a, b, axis))
}

fn polygonal_wall(
    points: &[Vec3],
    axis: &BoreAxis,
    radius: f64,
    tessellations: &[Tessellation],
) -> bool {
    on_facet(points, axis, radius, tessellations)
        || (0..points.len())
            .filter(|&k| {
                chord_of_bore(
                    points[k],
                    points[(k + 1) % points.len()],
                    axis,
                    radius,
                    tessellations,
                )
            })
            .count()
            >= 2
}

fn on_facet(points: &[Vec3], axis: &BoreAxis, radius: f64, tessellations: &[Tessellation]) -> bool {
    let radials: Vec<Vec3> = points.iter().map(|&p| radial_vector(p, axis)).collect();
    tessellations
        .iter()
        .any(|t| t.holds_facet(&radials, axis, radius))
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

fn enclosed(rays: &[Option<f64>], reach: f64, segment_angle: f64) -> bool {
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
    longest as f64 * (2.0 * PI / n as f64) <= segment_angle
}

pub(crate) fn measured_interior(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    mouth: &HoleMouth,
) -> Result<Interior, InteriorMiss> {
    let mesh = &InteriorMesh::of(triangles, spans, mouth);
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
    if mesh.intrudes_across(counterbore, counterbore, mouth.bore_radius) {
        return Err(InteriorMiss::Closed);
    }
    for pair in depths.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        if to <= counterbore + IDENTIFY_LDU || from >= mouth.far - IDENTIFY_LDU {
            continue;
        }
        match mesh.slab(from, to, mouth) {
            Slab::Clear { shape } => {
                push(&mut sections, shape, to - from);
                if to <= mouth.far + IDENTIFY_LDU && mesh.intrudes_across(to, to, mouth.bore_radius)
                {
                    sixteenth(to).ok_or(InteriorMiss::Refused)?;
                    end = InteriorEnd::Blind;
                    break;
                }
            }
            Slab::Unidentified { radius } => {
                return Err(InteriorMiss::Unidentified {
                    size: radius,
                    length: to - from,
                });
            }
            Slab::Open => {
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
    depths.sort_by(f64::total_cmp);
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
