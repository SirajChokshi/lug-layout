use std::f64::consts::PI;

use crate::bands::coaxial_radius;
use crate::technic::is_circular_primitive;
use brick_ldraw::flatten::{ReferenceSpan, Triangle};
use brick_math::affine::Vec3;
use brick_math::identify::{identifies, sixteenth, IDENTIFY_LDU};
use brick_math::trig::{cos, sin};
use brick_math::units::SIXTEENTHS_PER_LDU;

const DIRECTIONS: usize = 64;
const ARMS: usize = 4;
const POLYGON_DIVISOR: f64 = 8.0;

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
    (u >= 0.0 && v >= 0.0 && u + v <= 1.0 && t > 0.0).then_some(t)
}

fn wall_radii(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
) -> Vec<Option<f64>> {
    let mut walls = vec![None; triangles.len()];
    for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
        if let Some(radius) = coaxial_radius(span, axis.point, axis.direction) {
            for index in span.triangles.clone() {
                let on_wall = triangles[index]
                    .points
                    .iter()
                    .all(|&p| identifies(radial(p, axis) - radius));
                if on_wall {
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
    Blocked,
    Open,
}

struct InteriorMesh<'m> {
    triangles: &'m [Triangle],
    walls: Vec<Option<f64>>,
    near: Vec<usize>,
    axis: BoreAxis,
}

impl<'m> InteriorMesh<'m> {
    pub fn of(triangles: &'m [Triangle], spans: &[ReferenceSpan], mouth: &HoleMouth) -> Self {
        let axis = BoreAxis {
            point: mouth.point,
            direction: mouth.inward,
            from: 0.0,
            to: mouth.far + mouth.counterbore_length,
        };
        let mut walls = wall_radii(triangles, spans, &axis);
        for span in spans.iter().filter(|s| is_circular_primitive(&s.reference)) {
            if coaxial_radius(span, axis.point, axis.direction).is_none() {
                continue;
            }
            let points = || {
                triangles[span.triangles.clone()]
                    .iter()
                    .flat_map(|t| t.points)
            };
            let (low, high) = points()
                .map(|p| dot(sub(p, axis.point), axis.direction))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), d| {
                    (l.min(d), h.max(d))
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
        let reach = mouth.counterbore_radius + IDENTIFY_LDU;
        let near = triangles
            .iter()
            .enumerate()
            .filter(|(index, triangle)| {
                let depths = triangle
                    .points
                    .map(|p| dot(sub(p, axis.point), axis.direction));
                let low = depths.iter().copied().fold(f64::INFINITY, f64::min);
                let high = depths.iter().copied().fold(f64::NEG_INFINITY, f64::max);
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
                            None if d < bore && chorded(&self.triangles[i], &self.axis, bore) => {
                                bore
                            }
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
            let depths = triangle
                .points
                .map(|p| dot(sub(p, self.axis.point), self.axis.direction));
            let low = depths.iter().copied().fold(f64::INFINITY, f64::min);
            let high = depths.iter().copied().fold(f64::NEG_INFINITY, f64::max);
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
                entrance_depth(triangle, &self.axis, inside, from, to)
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
        if !enclosed(&rays, reach) {
            return Slab::Open;
        }
        let radius = sixteenth(narrowest)
            .filter(|&r| r >= mouth.bore_radius)
            .unwrap_or(mouth.bore_radius);
        Slab::Clear {
            shape: BoreShape::Round { radius },
        }
    }

    fn faces_in(&self, from: f64, to: f64, radius: f64) -> bool {
        let mut inward = false;
        for &i in &self.near {
            let triangle = &self.triangles[i];
            if triangle.double_sided {
                continue;
            }
            let on_wall = self.walls[i].is_some_and(|w| identifies(w - radius))
                || triangle
                    .points
                    .iter()
                    .all(|&p| identifies(radial(p, &self.axis) - radius));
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
            let out = sub(c, self.axis.point);
            let off = sub(
                out,
                self.axis
                    .direction
                    .map(|x| x * dot(out, self.axis.direction)),
            );
            let facing = dot(normal, off);
            if facing > 0.0 {
                return false;
            }
            inward |= facing < 0.0;
        }
        inward
    }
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

fn entrance_depth(
    triangle: &Triangle,
    axis: &BoreAxis,
    inside: f64,
    from: f64,
    to: f64,
) -> Option<f64> {
    let polygon = clipped_to(
        &clipped_to(&triangle.points, axis, from + IDENTIFY_LDU, true),
        axis,
        to - IDENTIFY_LDU,
        false,
    );
    if polygon.len() < 3 {
        return None;
    }
    let mut candidates: Vec<f64> = Vec::new();
    for k in 0..polygon.len() {
        let (u, v) = (polygon[k], polygon[(k + 1) % polygon.len()]);
        if radial(u, axis) < inside {
            candidates.push(depth_of(u, axis));
        }
        if chord_of_bore(u, v, axis, inside) {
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

fn chord_of_bore(u: Vec3, v: Vec3, axis: &BoreAxis, inside: f64) -> bool {
    let (ru, rv) = (radial(u, axis), radial(v, axis));
    if ru < inside || rv < inside {
        return false;
    }
    let radial_of = |p: Vec3| {
        let d = sub(p, axis.point);
        sub(d, axis.direction.map(|x| x * dot(d, axis.direction)))
    };
    dot(radial_of(u), radial_of(v)) / (ru * rv) >= cos(PI / POLYGON_DIVISOR) - IDENTIFY_LDU
}

fn chorded(triangle: &Triangle, axis: &BoreAxis, radius: f64) -> bool {
    let p = triangle.points;
    (0..3)
        .filter(|&k| chord_of_bore(p[k], p[(k + 1) % 3], axis, radius))
        .count()
        >= 2
}

fn edge_inside(u: Vec3, v: Vec3, axis: &BoreAxis, inside: f64) -> Vec<f64> {
    let radial_of = |p: Vec3| {
        let d = sub(p, axis.point);
        sub(d, axis.direction.map(|x| x * dot(d, axis.direction)))
    };
    let a = radial_of(u);
    let b = sub(radial_of(v), a);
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

fn enclosed(rays: &[Option<f64>], reach: f64) -> bool {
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
    longest <= n / 16
}

fn depth_down(depth: f64) -> f64 {
    sixteenth(depth).unwrap_or_else(|| {
        let per = f64::from(SIXTEENTHS_PER_LDU);
        (depth * per).floor() / per
    })
}

pub(crate) fn measured_interior(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    mouth: &HoleMouth,
) -> Option<Interior> {
    let mesh = &InteriorMesh::of(triangles, spans, mouth);
    let counterbore = mouth.counterbore_length;
    if !mesh.faces_in(0.0, counterbore, mouth.counterbore_radius)
        || !matches!(mesh.slab(0.0, counterbore, mouth), Slab::Clear { .. })
    {
        return None;
    }
    let mut depths = mesh.depths();
    if !depths.iter().any(|&d| identifies(d - counterbore)) {
        depths.push(counterbore);
        depths.sort_by(f64::total_cmp);
    }
    if !depths.iter().any(|&d| identifies(d - mouth.far)) {
        depths.push(mouth.far);
        depths.sort_by(f64::total_cmp);
    }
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
    for pair in depths.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        if to <= counterbore + IDENTIFY_LDU || from >= mouth.far - IDENTIFY_LDU {
            continue;
        }
        match mesh.slab(from, to, mouth) {
            Slab::Clear { shape } => push(&mut sections, shape, to - from),
            Slab::Open => {
                end = InteriorEnd::Open;
                break;
            }
            Slab::Blocked => {
                let at = mesh.enters(from, to, mouth.bore_radius).unwrap_or(from);
                let at = depth_down(at.clamp(from, to)).max(from);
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
        let length = match sixteenth(section.length) {
            Some(length) => length,
            None if end != InteriorEnd::Through => depth_down(section.length),
            None => return None,
        };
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
    bored.then_some(Interior { sections: out, end })
}

pub fn bore_sections(
    triangles: &[Triangle],
    spans: &[ReferenceSpan],
    axis: &BoreAxis,
    axle_tip: Option<f64>,
) -> Result<Vec<BoreSection>, BoreError> {
    let walls = wall_radii(triangles, spans, axis);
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
