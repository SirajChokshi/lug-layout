use rustc_hash::FxHashMap;

use super::ray::{cross, dot, sub, HIT_EPSILON};
use super::triangle_tree::{TriangleHit, TriangleTree};
use super::{
    Blocker, ModelSolids, Segment, StudFrame, BELOW_ELEVATION_STEPS, BELOW_ELEVATION_STEP_DEGREES,
    BELOW_HEIGHT_STEPS, BELOW_REACH_LDU, BELOW_START_OUTSIDE,
};
use crate::stud_fit::StudShape;
use brick_math::affine::Vec3;
use brick_math::trig::sincos;

const FLOAT_ERROR_BOUND_LDU: f64 = 1e-6;
const LEAST_FACING_COSINE: f64 = 2.5e-4;
const HIT_ERROR_BOUND_LDU: f64 = FLOAT_ERROR_BOUND_LDU / LEAST_FACING_COSINE;
const LARGEST_BOUNDED_COORDINATE_LDU: f64 = 1e6;
const MOST_STRETCH: f64 = 1e3;
const CLIP_ROUNDING_LDU: f64 = 1e-9;
const OFFSET_KEY_PER_LDU: f64 = 1e9;
const SIGHTS_KEPT: usize = 1024;
const ESCAPES_KEPT: usize = 8;

struct Face {
    normal: Vec3,
    double_area: f64,
    altitudes: [f64; 3],
}

fn flat_axis(points: &[Vec3; 3]) -> Option<usize> {
    let [a, b, c] = points;
    (0..3).find(|&axis| a[axis] == b[axis] && b[axis] == c[axis])
}

impl Face {
    fn of(points: &[Vec3; 3]) -> Self {
        let [a, b, c] = *points;
        let edges = [sub(c, b), sub(a, c), sub(b, a)];
        let normal = cross(edges[2], sub(c, a));
        let double_area = dot(normal, normal).sqrt();
        Face {
            normal,
            double_area,
            altitudes: edges.map(|edge| double_area / dot(edge, edge).sqrt()),
        }
    }

    fn margin(&self, points: &[Vec3; 3]) -> f64 {
        let flat = flat_axis(points);
        let leanest = (0..3)
            .filter(|&axis| flat != Some(axis))
            .map(|axis| {
                let [a, b] = [1, 2].map(|turn| self.normal[(axis + turn) % 3]);
                (a * a + b * b).sqrt() / self.double_area
            })
            .fold(1.0, f64::min);
        HIT_ERROR_BOUND_LDU / leanest
    }
}

pub(super) fn certifiable_faces(points: &[[Vec3; 3]], tree: &TriangleTree) -> Vec<bool> {
    let mut certifiable: Vec<bool> = points
        .iter()
        .map(|points| Face::of(points).double_area * LEAST_FACING_COSINE >= 2.0 * HIT_EPSILON)
        .collect();
    tree.each_leaf(|triangles, ancestors| {
        for t in triangles {
            let Some(axis) = flat_axis(&points[t]) else {
                continue;
            };
            let plane = points[t][0][axis];
            let pinned = ancestors.iter().all(|bounds| {
                (bounds.min[axis] == plane && bounds.max[axis] == plane)
                    || bounds.max[axis] - bounds.min[axis] >= FLOAT_ERROR_BOUND_LDU
            });
            certifiable[t] &= pinned;
        }
    });
    certifiable
}

pub(super) fn coordinates_bounded<'a>(mut points: impl Iterator<Item = &'a Vec3>) -> bool {
    points.all(|point| {
        point
            .iter()
            .all(|v| v.abs() <= LARGEST_BOUNDED_COORDINATE_LDU)
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct RayAt {
    radial: usize,
    level: usize,
    step: usize,
}

impl RayAt {
    fn fan(self) -> usize {
        self.radial * BELOW_HEIGHT_STEPS + self.level
    }

    fn bit(self) -> u64 {
        1 << self.step
    }
}

#[derive(Default)]
struct RaySet {
    fans: Vec<u64>,
}

impl RaySet {
    const WHOLE_FAN: u64 = u64::MAX >> (u64::BITS as usize - BELOW_ELEVATION_STEPS);

    fn fill(&mut self, fans: usize, steps: u64) {
        self.fans.clear();
        self.fans.resize(fans, steps);
    }

    fn contains(&self, ray: RayAt) -> bool {
        self.fans
            .get(ray.fan())
            .is_some_and(|steps| steps & ray.bit() != 0)
    }

    fn remove(&mut self, ray: RayAt) {
        self.fans[ray.fan()] &= !ray.bit();
    }

    fn remove_all(&mut self, other: &RaySet) {
        for (steps, removed) in self.fans.iter_mut().zip(&other.fans) {
            *steps &= !removed;
        }
    }

    fn first_from(&self, fan: usize) -> Option<RayAt> {
        let (at, steps) = (fan..)
            .zip(&self.fans[fan..])
            .find(|(_, steps)| **steps != 0)?;
        Some(RayAt {
            radial: at / BELOW_HEIGHT_STEPS,
            level: at % BELOW_HEIGHT_STEPS,
            step: steps.trailing_zeros() as usize,
        })
    }
}

struct Rays {
    heights: [f64; BELOW_HEIGHT_STEPS],
    outside: f64,
    slopes: Vec<(f64, f64)>,
    rotation: Option<[u64; 9]>,
    radials: Vec<Vec3>,
}

impl Rays {
    fn new(shape: StudShape) -> Self {
        Rays {
            heights: std::array::from_fn(|level| {
                shape.height * ((level as f64 + 0.5) / BELOW_HEIGHT_STEPS as f64)
            }),
            outside: shape.radius * BELOW_START_OUTSIDE,
            slopes: (1..=BELOW_ELEVATION_STEPS)
                .map(|step| sincos((-BELOW_ELEVATION_STEP_DEGREES * step as f64).to_radians()))
                .collect(),
            rotation: None,
            radials: Vec::new(),
        }
    }

    fn turn_to(&mut self, stud: &BelowStud) {
        if self.rotation != Some(stud.rotation) {
            self.rotation = Some(stud.rotation);
            self.radials = stud.frame.radials();
        }
    }

    fn fans(&self) -> usize {
        self.radials.len() * BELOW_HEIGHT_STEPS
    }

    fn segment(&self, frame: &StudFrame, ray: RayAt) -> Segment {
        let radial = self.radials[ray.radial];
        let (rise, run) = self.slopes[ray.step];
        Segment::new(
            frame.at(self.heights[ray.level], radial, self.outside),
            [0, 1, 2].map(|axis| radial[axis] * run + frame.up[axis] * rise),
            BELOW_REACH_LDU,
        )
    }
}

struct Witness {
    corners: [Vec3; 3],
    normal: Vec3,
    inset: [f64; 3],
    linear: [Vec3; 3],
    up: Vec3,
    heights: [f64; 3],
}

impl Witness {
    fn of(model: &ModelSolids, frame: &StudFrame, blocker: &Blocker) -> Option<Self> {
        let placed = model.placed[blocker.instance].as_ref()?;
        let solid = &model.solids[placed.part];
        let triangle = blocker.hit.triangle();
        if !model.coordinates_bounded || !solid.certifiable[triangle] {
            return None;
        }
        let points = &solid.tree_points[triangle];
        let face = Face::of(points);
        let margin = face.margin(points);
        let base = placed.inverse.apply(frame.base);
        let m = &placed.inverse.m;
        let linear = [0, 4, 8].map(|row| [m[row], m[row + 1], m[row + 2]]);
        let up = linear.map(|row| dot(row, frame.up));
        let corners = points.map(|point| sub(point, base));
        Some(Witness {
            corners,
            normal: face.normal.map(|v| v / face.double_area),
            inset: face.altitudes.map(|altitude| margin / altitude),
            linear,
            up,
            heights: corners.map(|corner| dot(corner, up)),
        })
    }

    fn crossings(&self, out: Vec3) -> Option<[[f64; 3]; 2]> {
        let side = cross(out, self.up);
        let sides = self.corners.map(|corner| dot(corner, side));
        let mut crossings = [(0, 1), (1, 2), (2, 0)]
            .into_iter()
            .filter(|&(i, j)| (sides[i] > 0.0) != (sides[j] > 0.0))
            .map(|(i, j)| {
                let mut weights = [0.0; 3];
                weights[j] = sides[i] / (sides[i] - sides[j]);
                weights[i] = 1.0 - weights[j];
                weights
            });
        Some([crossings.next()?, crossings.next()?])
    }

    fn slice(&self, rays: &Rays, radial: usize) -> Option<Slice> {
        let up = self.up;
        let out = self.linear.map(|row| dot(row, rays.radials[radial]));
        let [from, to] = self.crossings(out)?;
        let outs = self.corners.map(|corner| dot(corner, out));
        let [across, both, along] = [dot(out, out), dot(out, up), dot(up, up)];
        let area = across * along - both * both;
        let stretch = across + along;
        let evenly_placed = stretch <= MOST_STRETCH && stretch <= MOST_STRETCH * area;
        if !evenly_placed {
            return None;
        }
        let [start, end] = [from, to].map(|weights| {
            let [run, rise] = [dot(weights, outs), dot(weights, self.heights)];
            [
                (along * run - both * rise) / area - rays.outside,
                (across * rise - both * run) / area,
            ]
        });
        let line = Line {
            start,
            step: [end[0] - start[0], end[1] - start[1]],
        };
        let mut kept = Kept([0.0, 1.0]);
        for corner in 0..3 {
            kept.where_positive(from[corner] - self.inset[corner], to[corner] - from[corner]);
        }
        kept.where_positive(line.start[0], line.step[0]);
        let reach = BELOW_REACH_LDU - HIT_ERROR_BOUND_LDU * (stretch / area).sqrt();
        for height in [rays.heights[0], rays.heights[BELOW_HEIGHT_STEPS - 1]] {
            kept.within(reach, &line.seen_from(height));
        }
        let ends = kept.ends()?.map(|part| line.at(part));
        Some(Slice {
            ends,
            depth: dot(self.normal, self.corners[0]) - dot(self.normal, out) * rays.outside,
            deepening: dot(self.normal, up),
            steepest: LEAST_FACING_COSINE * stretch.sqrt(),
        })
    }
}

struct Line {
    start: [f64; 2],
    step: [f64; 2],
}

impl Line {
    fn seen_from(&self, height: f64) -> Line {
        Line {
            start: [self.start[0], self.start[1] - height],
            step: self.step,
        }
    }

    fn at(&self, part: f64) -> [f64; 2] {
        [0, 1].map(|k| self.start[k] + self.step[k] * part)
    }
}

struct Kept([f64; 2]);

impl Kept {
    fn where_positive(&mut self, value: f64, growth: f64) {
        let root = -value / growth;
        if growth > 0.0 {
            self.0[0] = self.0[0].max(root);
        } else if growth < 0.0 {
            self.0[1] = self.0[1].min(root);
        } else if value < 0.0 {
            self.0 = [1.0, 0.0];
        }
    }

    fn within(&mut self, reach: f64, line: &Line) {
        let pair = |a: [f64; 2], b: [f64; 2]| a[0] * b[0] + a[1] * b[1];
        let square = pair(line.step, line.step);
        let half = pair(line.start, line.step);
        let spread = half * half - square * (pair(line.start, line.start) - reach * reach);
        if spread <= 0.0 {
            self.0 = [1.0, 0.0];
            return;
        }
        let spread = spread.sqrt();
        self.0[0] = self.0[0].max((-half - spread) / square);
        self.0[1] = self.0[1].min((-half + spread) / square);
    }

    fn ends(&self) -> Option<[f64; 2]> {
        (self.0[0] < self.0[1]).then_some(self.0)
    }
}

struct Slice {
    ends: [[f64; 2]; 2],
    depth: f64,
    deepening: f64,
    steepest: f64,
}

impl Slice {
    fn faces(&self, height: f64) -> bool {
        let depth = (self.depth - self.deepening * height).abs();
        let farthest = self
            .ends
            .map(|[out, y]| out * out + (y - height) * (y - height));
        depth >= 2.0 * HIT_ERROR_BOUND_LDU
            && farthest
                .iter()
                .all(|far| depth * depth >= far * self.steepest * self.steepest)
    }

    fn passes_over([out, y]: [f64; 2], height: f64, (rise, run): (f64, f64)) -> bool {
        run * (y - height) < rise * out + CLIP_ROUNDING_LDU
    }

    fn covered(&self, rays: &Rays) -> [u64; BELOW_HEIGHT_STEPS] {
        let mut over = [0; 2];
        rays.heights.map(|height| {
            for (over, end) in over.iter_mut().zip(self.ends) {
                *over += rays.slopes[*over..]
                    .iter()
                    .take_while(|&&slope| Self::passes_over(end, height, slope))
                    .count();
            }
            if !self.faces(height) {
                return 0;
            }
            let [a, b] = over.map(|count| (1_u64 << count) - 1);
            a ^ b
        })
    }
}

#[derive(Clone, Copy)]
pub(super) struct BelowStud {
    pub frame: StudFrame,
    pub rotation: [u64; 9],
    pub owner: usize,
    pub coverer: usize,
}

#[derive(PartialEq, Eq, Hash)]
struct Pose {
    stud: [u64; 9],
    part: usize,
    clear: bool,
    rotation: [u64; 9],
    offset: [i64; 3],
}

struct Sight {
    covered: RaySet,
    grazed: Vec<(RayAt, TriangleHit)>,
}

struct Beside {
    instance: usize,
    sight: Option<usize>,
}

pub(super) struct BelowCertifier<'m, 'a> {
    model: &'m ModelSolids<'a>,
    rays: Rays,
    poses: FxHashMap<Pose, usize>,
    sights: Vec<Sight>,
    open: RaySet,
    escapes: Vec<RayAt>,
    last: Option<Blocker>,
}

impl<'m, 'a> BelowCertifier<'m, 'a> {
    pub fn new(model: &'m ModelSolids<'a>, shape: StudShape) -> Self {
        BelowCertifier {
            model,
            rays: Rays::new(shape),
            poses: FxHashMap::default(),
            sights: Vec::new(),
            open: RaySet::default(),
            escapes: Vec::new(),
            last: None,
        }
    }

    pub fn closed(&mut self, stud: &BelowStud) -> bool {
        self.rays.turn_to(stud);
        self.open.fill(self.rays.fans(), RaySet::WHOLE_FAN);
        let beside = self.beside(stud);
        for sight in beside.iter().filter_map(|near| near.sight) {
            self.open.remove_all(&self.sights[sight].covered);
        }
        if self.escapes_again(stud) {
            return false;
        }
        self.graze(stud, &beside);
        let mut fan = 0;
        while let Some(ray) = self.open.first_from(fan) {
            if !self.stops(stud, &beside, ray) {
                self.escaped(ray);
                return false;
            }
            fan = ray.fan();
        }
        true
    }

    fn beside(&mut self, stud: &BelowStud) -> [Beside; 2] {
        let near = [stud.owner, stud.coverer];
        if self.sights.len() + near.len() > SIGHTS_KEPT {
            self.poses.clear();
            self.sights.clear();
        }
        near.map(|instance| Beside {
            instance,
            sight: self.sight(stud, instance),
        })
    }

    fn sight(&mut self, stud: &BelowStud, instance: usize) -> Option<usize> {
        if !self.model.coordinates_bounded {
            return None;
        }
        let placed = self.model.placed[instance].as_ref()?;
        let offset = sub(placed.translation, stud.frame.base);
        let pose = Pose {
            stud: stud.rotation,
            part: placed.part,
            clear: !placed.inherited_opaque,
            rotation: placed.rotation,
            offset: offset.map(|v| (v * OFFSET_KEY_PER_LDU).round() as i64),
        };
        if let Some(&kept) = self.poses.get(&pose) {
            return Some(kept);
        }
        let mut covered = RaySet::default();
        covered.fill(self.rays.fans(), 0);
        self.poses.insert(pose, self.sights.len());
        self.sights.push(Sight {
            covered,
            grazed: Vec::new(),
        });
        Some(self.sights.len() - 1)
    }

    fn escapes_again(&mut self, stud: &BelowStud) -> bool {
        let tried = self.escapes.iter().rev().copied();
        for ray in tried.filter(|&ray| self.open.contains(ray)) {
            let segment = self.rays.segment(&stud.frame, ray);
            if self.model.search(&segment).is_none() {
                self.escaped(ray);
                return true;
            }
        }
        false
    }

    fn escaped(&mut self, ray: RayAt) {
        self.escapes.retain(|&kept| kept != ray);
        if self.escapes.len() == ESCAPES_KEPT {
            self.escapes.remove(0);
        }
        self.escapes.push(ray);
    }

    fn graze(&mut self, stud: &BelowStud, beside: &[Beside; 2]) {
        for near in beside {
            let Some(sight) = near.sight else {
                continue;
            };
            for &(ray, hit) in &self.sights[sight].grazed {
                let blocker = Blocker {
                    instance: near.instance,
                    hit,
                };
                if self.open.contains(ray)
                    && self
                        .model
                        .confirms(blocker, &self.rays.segment(&stud.frame, ray))
                {
                    self.open.remove(ray);
                }
            }
        }
    }

    fn blocker(&self, beside: &[Beside; 2], segment: &Segment) -> Option<Blocker> {
        let model = self.model;
        self.last
            .filter(|&last| model.confirms(last, segment))
            .or_else(|| {
                beside
                    .iter()
                    .find_map(|near| model.first_blocker(near.instance, segment))
            })
            .or_else(|| model.search(segment))
    }

    fn stops(&mut self, stud: &BelowStud, beside: &[Beside; 2], ray: RayAt) -> bool {
        let segment = self.rays.segment(&stud.frame, ray);
        self.last = self.blocker(beside, &segment);
        let Some(blocker) = self.last else {
            return false;
        };
        self.open.remove(ray);
        let mut sight = beside
            .iter()
            .find(|near| near.instance == blocker.instance)
            .and_then(|near| near.sight)
            .map(|sight| &mut self.sights[sight]);
        let rays = &self.rays;
        let witness = Witness::of(self.model, &stud.frame, &blocker).filter(|witness| {
            witness
                .slice(rays, ray.radial)
                .is_some_and(|slice| slice.covered(rays)[ray.level] & ray.bit() != 0)
        });
        let Some(witness) = witness else {
            if let Some(sight) = sight.filter(|sight| sight.grazed.len() < rays.fans()) {
                sight.grazed.push((ray, blocker.hit));
            }
            return true;
        };
        for radial in 0..rays.radials.len() {
            let Some(slice) = witness.slice(rays, radial) else {
                continue;
            };
            let fans = radial * BELOW_HEIGHT_STEPS..;
            for (fan, covered) in fans.zip(slice.covered(rays)) {
                self.open.fans[fan] &= !covered;
                if let Some(sight) = &mut sight {
                    sight.covered.fans[fan] |= covered;
                }
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::super::ray::Ray;
    use super::super::{CoverInstance, Coverers, Opacity, PartSolid};
    use super::*;
    use crate::mesh;
    use crate::stud_fit::StudShape;
    use brick_ldraw::flatten::{Flattener, Triangle, INHERIT_COLOR};
    use brick_ldraw::library::Lod;
    use brick_math::affine::Affine;
    use std::collections::HashMap;

    const STUD: StudShape = StudShape {
        height: 4.0,
        radius: 6.0,
        inscribed_radius: 6.0,
    };
    const OPAQUE: u32 = 4;
    const CLEAR: u32 = 47;
    const SCENES: u64 = 7;
    const COVERERS: usize = 14;
    const TUBE_SIDES: usize = 8;
    const GABLE_SLANT_LDU: f64 = 0.1;
    const STRETCH_X: f64 = 1.25;
    const STRETCH_Z: f64 = 0.75;
    const BEYOND_BOUNDED_LDU: f64 = 2e6;
    const REAL_BUILDS: u64 = 3;
    const REAL_PARTS_PER_BUILD: usize = 10;
    const WITNESS_SCENES: u64 = 400;
    const WITNESS_REACH_LDU: f64 = 30.0;
    const FAR_LDU: f64 = 1e5;
    const NEAR_BOUND_LDU: f64 = 1e-2;
    const LEAST_SHARE_CLAIMED: f64 = 0.98;
    const LIMIT_SCENES: usize = 50_000;
    const LIMITS: usize = 5;
    const HALVINGS: usize = 24;
    const MANY_SEATS: usize = SIGHTS_KEPT / 2 + 40;
    const SEATS_APART_LDU: f64 = 400.0;
    const SEAT_SHIFT_LDU: f64 = 0.004;

    struct Scene {
        state: u64,
    }

    impl Scene {
        fn next(&mut self, below: u64) -> u64 {
            self.state = self
                .state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (self.state >> 33) % below
        }
    }

    fn triangle(out: &mut Vec<Triangle>, points: [Vec3; 3]) {
        out.push(Triangle {
            color: INHERIT_COLOR,
            points,
            double_sided: true,
            unclipped: false,
        });
    }

    fn quad(out: &mut Vec<Triangle>, [a, b, c, d]: [Vec3; 4]) {
        triangle(out, [a, b, c]);
        triangle(out, [a, c, d]);
    }

    fn gabled(half: [f64; 2], depth: f64) -> PartSolid {
        let ([x0, z0], [x1, z1]) = ([-half[0], -half[1]], half);
        let (y0, y1) = (-depth, 0.0);
        let mut t = Vec::new();
        quad(
            &mut t,
            [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
        );
        quad(
            &mut t,
            [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
        );
        let slant = y0 + GABLE_SLANT_LDU;
        triangle(&mut t, [[x0, y0, z1], [x1, slant, z1], [x0, y1, z1]]);
        triangle(&mut t, [[x1, slant, z1], [x1, y1, z1], [x0, y1, z1]]);
        PartSolid::from_mesh(&mesh::build(&t, &[]))
    }

    fn shell(half: [f64; 2], depth: f64, open_side: bool, floor: bool) -> PartSolid {
        let ([x0, z0], [x1, z1]) = ([-half[0], -half[1]], half);
        let (y0, y1) = (-depth, 0.0);
        let mut t = Vec::new();
        quad(
            &mut t,
            [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
        );
        quad(
            &mut t,
            [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
        );
        if !open_side {
            quad(
                &mut t,
                [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
            );
        }
        if floor {
            quad(
                &mut t,
                [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
            );
        }
        PartSolid::from_mesh(&mesh::build(&t, &[]))
    }

    fn tube(radius: f64, depth: f64) -> PartSolid {
        let corner = |k: usize, y: f64| {
            let (sin, cos) = sincos(std::f64::consts::TAU * k as f64 / TUBE_SIDES as f64);
            [radius * cos, y, radius * sin]
        };
        let mut t = Vec::new();
        for k in 0..TUBE_SIDES {
            let next = (k + 1) % TUBE_SIDES;
            quad(
                &mut t,
                [
                    corner(k, -depth),
                    corner(next, -depth),
                    corner(next, 0.0),
                    corner(k, 0.0),
                ],
            );
            triangle(&mut t, [[0.0, 0.0, 0.0], corner(k, 0.0), corner(next, 0.0)]);
            triangle(
                &mut t,
                [[0.0, -depth, 0.0], corner(next, -depth), corner(k, -depth)],
            );
        }
        PartSolid::from_mesh(&mesh::build(&t, &[]))
    }

    fn placed(x: f64, y: f64, z: f64, quarter: bool) -> Affine {
        let (c, s) = if quarter { (0.0, 1.0) } else { (1.0, 0.0) };
        Affine {
            m: [c, 0.0, s, x, 0.0, 1.0, 0.0, y, -s, 0.0, c, z],
        }
    }

    fn mirrored(x: f64, y: f64, z: f64) -> Affine {
        Affine {
            m: [-1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z],
        }
    }

    fn squeezed(x: f64, y: f64, z: f64) -> Affine {
        Affine {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, STRETCH_Z, z],
        }
    }

    fn stretched(x: f64, y: f64, z: f64) -> Affine {
        Affine {
            m: [
                STRETCH_X, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, STRETCH_Z, z,
            ],
        }
    }

    fn unit(scene: &mut Scene) -> f64 {
        scene.next(1 << 30) as f64 / f64::from(1u32 << 30)
    }

    fn around(scene: &mut Scene, reach: f64) -> Vec3 {
        [0, 1, 2].map(|_| (unit(scene) * 2.0 - 1.0) * reach)
    }

    fn turned(scene: &mut Scene, scale: Vec3, at: Vec3) -> Affine {
        let q = [0, 1, 2, 3].map(|_| unit(scene) * 2.0 - 1.0);
        let norm = q.iter().map(|v| v * v).sum::<f64>().sqrt();
        let [w, x, y, z] = q.map(|v| v / norm);
        let r = [
            [
                1.0 - 2.0 * (y * y + z * z),
                2.0 * (x * y - w * z),
                2.0 * (x * z + w * y),
            ],
            [
                2.0 * (x * y + w * z),
                1.0 - 2.0 * (x * x + z * z),
                2.0 * (y * z - w * x),
            ],
            [
                2.0 * (x * z - w * y),
                2.0 * (y * z + w * x),
                1.0 - 2.0 * (x * x + y * y),
            ],
        ];
        Affine {
            m: [
                r[0][0] * scale[0],
                r[0][1] * scale[1],
                r[0][2] * scale[2],
                at[0],
                r[1][0] * scale[0],
                r[1][1] * scale[1],
                r[1][2] * scale[2],
                at[1],
                r[2][0] * scale[0],
                r[2][1] * scale[1],
                r[2][2] * scale[2],
                at[2],
            ],
        }
    }

    fn rays_along(radial: usize) -> impl Iterator<Item = RayAt> {
        (0..BELOW_HEIGHT_STEPS).flat_map(move |level| {
            (0..BELOW_ELEVATION_STEPS).map(move |step| RayAt {
                radial,
                level,
                step,
            })
        })
    }

    fn every_ray(rays: &Rays) -> impl Iterator<Item = RayAt> {
        (0..rays.radials.len()).flat_map(rays_along)
    }

    fn stud_at(world: &Affine, owner: usize, coverer: usize) -> BelowStud {
        BelowStud {
            frame: StudFrame::of(world),
            rotation: super::super::rotation_bits(world),
            owner,
            coverer,
        }
    }

    fn boxes_of(instances: &[CoverInstance], solids: &[PartSolid]) -> Vec<[Vec3; 2]> {
        instances
            .iter()
            .map(|instance| super::super::world_box(instance, &solids[instance.part]))
            .collect()
    }

    fn with_face<T>(
        matrix: &Affine,
        points: [Vec3; 3],
        ask: impl FnOnce(&ModelSolids, &PartSolid) -> T,
    ) -> T {
        let mut t = Vec::new();
        triangle(&mut t, points);
        let solids = [PartSolid::from_mesh(&mesh::build(&t, &[]))];
        let instances = [CoverInstance {
            matrix,
            color: OPAQUE,
            part: 0,
            studs: &[],
        }];
        let boxes = boxes_of(&instances, &solids);
        let model = ModelSolids::new(&instances, &boxes, &solids, &Opacity::new([CLEAR]));
        ask(&model, &solids[0])
    }

    fn claims(witness: &Witness, rays: &Rays, radial: usize) -> [u64; BELOW_HEIGHT_STEPS] {
        witness
            .slice(rays, radial)
            .map_or([0; BELOW_HEIGHT_STEPS], |slice| slice.covered(rays))
    }

    fn face_witness(model: &ModelSolids, stud: &BelowStud, rays: &Rays) -> Option<Witness> {
        every_ray(rays)
            .filter_map(|ray| model.first_blocker(0, &rays.segment(&stud.frame, ray)))
            .find_map(|hit| Witness::of(model, &stud.frame, &hit))
    }

    fn rays_of(stud: &BelowStud) -> Rays {
        let mut rays = Rays::new(STUD);
        rays.turn_to(stud);
        rays
    }

    fn every_ray_is_blocked(model: &ModelSolids, stud: &BelowStud) -> bool {
        let rays = rays_of(stud);
        let mut open =
            every_ray(&rays).filter(|&ray| model.search(&rays.segment(&stud.frame, ray)).is_none());
        open.next().is_none()
    }

    fn least_room(points: &[Vec3; 3], ray: &Ray) -> f64 {
        let edges = [
            sub(points[2], points[1]),
            sub(points[0], points[2]),
            sub(points[1], points[0]),
        ];
        let normal = cross(edges[2], sub(points[2], points[0]));
        let double_area = dot(normal, normal).sqrt();
        let determinant = -dot(normal, ray.direction);
        let offset = sub(ray.origin, points[0]);
        let distance = dot(normal, offset) / determinant;
        let hit = [0, 1, 2].map(|axis| ray.origin[axis] + ray.direction[axis] * distance);
        let required = FLOAT_ERROR_BOUND_LDU * double_area / determinant.abs();
        let inside = [1, 2, 0].into_iter().zip(edges).map(|(corner, edge)| {
            dot(cross(edge, sub(hit, points[corner])), normal)
                / (double_area * dot(edge, edge).sqrt())
        });
        let boxed = (0..3)
            .filter(|&axis| flat_axis(points) != Some(axis))
            .flat_map(|axis| {
                let along = points.map(|point| point[axis]);
                [
                    hit[axis] - along.into_iter().fold(f64::INFINITY, f64::min),
                    along.into_iter().fold(f64::NEG_INFINITY, f64::max) - hit[axis],
                ]
            });
        if determinant.abs() < 2.0 * HIT_EPSILON {
            return f64::NEG_INFINITY;
        }
        inside
            .chain(boxed)
            .chain([distance - HIT_EPSILON, ray.reach - distance])
            .fold(f64::INFINITY, f64::min)
            - required
    }

    fn studs_of(half: [f64; 2]) -> Vec<Affine> {
        let mut studs = Vec::new();
        let mut x = -half[0] + 10.0;
        while x < half[0] {
            let mut z = -half[1] + 10.0;
            while z < half[1] {
                studs.push(placed(x, 0.0, z, false));
                z += 20.0;
            }
            x += 20.0;
        }
        studs
    }

    #[test]
    fn a_face_claims_nearly_every_ray_it_blocks_and_none_it_might_miss() {
        let mut scene = Scene { state: 2026 };
        let (mut claimed, mut blocked, mut near_bound, mut in_the_plane) = (0, 0, 0, 0);
        for index in 0..WITNESS_SCENES {
            let far = around(&mut scene, FAR_LDU);
            let stud_matrix = turned(&mut scene, [1.0; 3], far);
            let stud = stud_at(&stud_matrix, 0, 0);
            let rays = rays_of(&stud);
            let scale = match scene.next(4) {
                0 => [1.0; 3],
                1 => [-1.0, 1.0, 1.0],
                2 => [STRETCH_X, 1.0, STRETCH_Z],
                _ => [0.1, 0.1, 0.1],
            };
            let offset = around(&mut scene, WITNESS_REACH_LDU);
            let at = [0, 1, 2].map(|axis| stud.frame.base[axis] + offset[axis]);
            let matrix = turned(&mut scene, scale, at);
            let size = WITNESS_REACH_LDU / scale[1];
            let mut points = [0, 1, 2].map(|_| around(&mut scene, size));
            if index % 4 == 0 {
                let radial = scene.next(rays.radials.len() as u64) as usize;
                let first = RayAt {
                    radial,
                    level: scene.next(BELOW_HEIGHT_STEPS as u64) as usize,
                    step: 0,
                };
                let inverse = super::super::inverse(&matrix).expect("a turned face");
                let gap = 10.0_f64.powi(-(scene.next(10) as i32));
                let start = inverse.apply(rays.segment(&stud.frame, first).ray.origin);
                for point in &mut points {
                    point[1] = start[1] - gap / scale[1];
                }
                in_the_plane += 1;
            }
            with_face(&matrix, points, |model, solid| {
                let blocks = |ray| {
                    let segment = rays.segment(&stud.frame, ray);
                    model.first_blocker(0, &segment).is_some()
                };
                blocked += every_ray(&rays).filter(|&ray| blocks(ray)).count();
                let Some(witness) = face_witness(model, &stud, &rays) else {
                    return;
                };
                let placed = model.placed[0].as_ref().expect("a placed face");
                for radial in 0..rays.radials.len() {
                    let claims = claims(&witness, &rays, radial);
                    for ray in rays_along(radial).filter(|ray| claims[ray.level] & ray.bit() != 0) {
                        assert!(blocks(ray), "scene {index}: a claimed ray isn't blocked");
                        let segment = rays.segment(&stud.frame, ray);
                        let local = placed.local(&segment).expect("a ray has length");
                        let room = least_room(&solid.tree_points[0], &local);
                        assert!(room >= 0.0, "scene {index}: {room} LDU past the bound");
                        claimed += 1;
                        near_bound += usize::from(room < NEAR_BOUND_LDU);
                    }
                }
            });
        }
        assert!(
            claimed as f64 >= LEAST_SHARE_CLAIMED * blocked as f64,
            "{claimed} of {blocked} blocked rays claimed"
        );
        assert!(
            claimed > 10_000 && near_bound > 10 && in_the_plane > 50,
            "{claimed} claimed, {near_bound} within {NEAR_BOUND_LDU} LDU of the bound, {in_the_plane} faces near a ray's start"
        );
    }

    fn between(scene: &mut Scene, [mut low, mut high]: [f64; 2]) -> f64 {
        for _ in 0..HALVINGS {
            let middle = (low * high).sqrt();
            if scene.next(2) == 0 {
                high = middle;
            } else {
                low = middle;
            }
        }
        low
    }

    fn along(direction: Vec3) -> Vec3 {
        direction.map(|v| v / dot(direction, direction).sqrt())
    }

    fn across(scene: &mut Scene, axis: Vec3) -> Vec3 {
        let other = around(scene, 1.0);
        along(sub(other, axis.map(|v| v * dot(other, axis))))
    }

    fn leaning(from: Vec3, to: Vec3, lean: f64) -> Vec3 {
        [0, 1, 2].map(|k| from[k] * (1.0 - lean * lean).sqrt() + to[k] * lean)
    }

    fn face_around_its_origin(scene: &mut Scene, normal: Vec3, edge: Vec3, room: f64) -> [Vec3; 3] {
        let inward = cross(normal, edge);
        let size = between(scene, [3.0 * room, 100.0]);
        [[size, -room], [-size, -room], [0.0, size]]
            .map(|[u, v]| [0, 1, 2].map(|k| edge[k] * u + inward[k] * v))
    }

    #[test]
    fn a_face_at_the_limit_of_every_bound_claims_no_ray_it_might_miss() {
        let mut scene = Scene { state: 27 };
        let mut claimed = [0; LIMITS];
        let mut kept_back = [0; LIMITS];
        for index in 0..LIMIT_SCENES {
            let stud_matrix = turned(&mut scene, [1.0; 3], [0.0; 3]);
            let stud = stud_at(&stud_matrix, 0, 0);
            let rays = rays_of(&stud);
            let aimed = RayAt {
                radial: scene.next(rays.radials.len() as u64) as usize,
                level: scene.next(BELOW_HEIGHT_STEPS as u64) as usize,
                step: scene.next(BELOW_ELEVATION_STEPS as u64) as usize,
            };
            let segment = rays.segment(&stud.frame, aimed);
            let limit = index % LIMITS;
            let distance = match limit {
                1 => between(&mut scene, [0.75, 1.0]) * BELOW_REACH_LDU,
                2 => between(&mut scene, [1e-7, 1.0]),
                3 => BELOW_REACH_LDU - between(&mut scene, [1e-8, 1e-1]),
                _ => between(&mut scene, [1.0, BELOW_REACH_LDU]),
            };
            let at = [0, 1, 2].map(|k| segment.ray.origin[k] + segment.ray.direction[k] * distance);
            let matrix = turned(&mut scene, [1.0; 3], at);
            let inverse = super::super::inverse(&matrix).expect("a turned face");
            let start = inverse.apply(segment.ray.origin);
            let aim = along(start.map(|v| -v));
            let points = match limit {
                0 => {
                    let normal = along(around(&mut scene, 1.0));
                    let edge = across(&mut scene, normal);
                    let room = between(&mut scene, [1e-8, 1e-1]);
                    face_around_its_origin(&mut scene, normal, edge, room)
                }
                1 => {
                    let aside = across(&mut scene, aim);
                    let steep = between(&mut scene, [1e-4, 1e-3]);
                    let normal = leaning(aside, aim, steep);
                    let edge = across(&mut scene, normal);
                    let room = between(&mut scene, [3e-3, 3e-2]);
                    face_around_its_origin(&mut scene, normal, edge, room)
                }
                2 => {
                    let normal = along(around(&mut scene, 1.0));
                    let edge = across(&mut scene, normal);
                    let inward = cross(normal, edge);
                    let room = between(&mut scene, [1.0, 2.0]) * HIT_ERROR_BOUND_LDU;
                    [[10.0, -room], [-10.0, -room], [0.0, room]]
                        .map(|[u, v]| [0, 1, 2].map(|k| edge[k] * u + inward[k] * v))
                }
                3 => {
                    let aside = across(&mut scene, aim);
                    let turn = between(&mut scene, [1e-3, 1.0]);
                    let normal = leaning(aside, aim, turn);
                    let edge = across(&mut scene, normal);
                    face_around_its_origin(&mut scene, normal, edge, 1.0)
                }
                _ => {
                    let upright = scene.next(3) as usize;
                    let axis = [0, 1, 2].map(|k| f64::from(u8::from(k == upright)));
                    let lean = between(&mut scene, [1e-6, 1e-1]);
                    let normal = leaning(axis, across(&mut scene, axis), lean);
                    let level = along(cross(axis, normal));
                    let room = between(&mut scene, [1e-3, 10.0]);
                    face_around_its_origin(&mut scene, normal, level, room)
                }
            };
            with_face(&matrix, points, |model, solid| {
                let Some(hit) = model.first_blocker(0, &segment) else {
                    return;
                };
                let is_claimed = Witness::of(model, &stud.frame, &hit).is_some_and(|witness| {
                    claims(&witness, &rays, aimed.radial)[aimed.level] & aimed.bit() != 0
                });
                let placed = model.placed[0].as_ref().expect("a placed face");
                let local = placed.local(&segment).expect("a ray has length");
                let room = least_room(&solid.tree_points[0], &local);
                assert!(
                    !is_claimed || room >= 0.0,
                    "scene {index}: {room} LDU past the bound"
                );
                claimed[limit] += usize::from(is_claimed);
                kept_back[limit] += usize::from(room < 0.0);
            });
        }
        assert!(
            claimed.iter().chain(&kept_back).all(|&count| count > 100),
            "{claimed:?} claimed, {kept_back:?} past a bound"
        );
    }

    #[test]
    fn a_part_stretched_or_squashed_beyond_measure_claims_no_ray_it_lets_through() {
        let slanted = std::f64::consts::FRAC_1_SQRT_2;
        let (squash, shrink) = (1e-6, 1e-4);
        let cases = [
            (
                [4e4, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
                [
                    [-10.0, -50.0, -900.0],
                    [10.0, -50.0, -900.0],
                    [0.0, -50.0, 900.0],
                ],
            ),
            (
                [
                    slanted,
                    -slanted * squash,
                    0.0,
                    20.0,
                    slanted,
                    slanted * squash,
                    0.0,
                    -20.0,
                    0.0,
                    0.0,
                    1.0,
                    0.0,
                ],
                [
                    [-12.488_253_284_655_7, 0.0, -28.900_042_373_236_232],
                    [-12.488_253_284_655_7, 0.0, 31.099_957_626_763_768],
                    [27.511_746_715_344_3, 0.0, 1.099_957_626_763_767_8],
                ],
            ),
            (
                [
                    shrink,
                    0.0,
                    0.0,
                    21.000_000_000_141_423,
                    0.0,
                    shrink,
                    0.0,
                    -11.999_999_999_858_577,
                    0.0,
                    0.0,
                    shrink,
                    -5.0,
                ],
                [
                    [-3_768.150_390_625, -3_671.849_609_375, 1_525.662_597_656_25],
                    [-3_768.150_390_625, -3_671.849_609_375, 98_474.335_937_5],
                    [24_533.085_937_5, -31_939.144_531_25, 50_000.0],
                ],
            ),
        ];
        let stud = stud_at(&Affine::IDENTITY, 0, 0);
        let rays = rays_of(&stud);
        for (m, points) in cases {
            with_face(&Affine { m }, points, |model, _| {
                let witness = face_witness(model, &stud, &rays).expect("a ray meets the face");
                for radial in 0..rays.radials.len() {
                    let claims = claims(&witness, &rays, radial);
                    for ray in rays_along(radial).filter(|ray| claims[ray.level] & ray.bit() != 0) {
                        let segment = rays.segment(&stud.frame, ray);
                        assert!(model.first_blocker(0, &segment).is_some(), "{m:?}");
                    }
                }
            });
        }
    }

    struct Seat {
        owner: Affine,
        coverer: Affine,
        color: u32,
    }

    fn verdicts_and_sights(seats: &[Seat], solids: &[PartSolid; 2]) -> Vec<(bool, bool, usize)> {
        let studs = [vec![placed(0.0, 0.0, 0.0, false)], Vec::new()];
        let instances: Vec<CoverInstance> = seats
            .iter()
            .flat_map(|seat| {
                [(0, OPAQUE, &seat.owner), (1, seat.color, &seat.coverer)].map(
                    |(part, color, matrix)| CoverInstance {
                        matrix,
                        color,
                        part,
                        studs: &studs[part],
                    },
                )
            })
            .collect();
        let boxes = boxes_of(&instances, solids);
        let model = ModelSolids::new(&instances, &boxes, solids, &Opacity::new([CLEAR]));
        let mut below = BelowCertifier::new(&model, STUD);
        (0..seats.len())
            .map(|seat| {
                let world = seats[seat].owner.then(&studs[0][0]);
                let stud = stud_at(&world, 2 * seat, 2 * seat + 1);
                (
                    below.closed(&stud),
                    every_ray_is_blocked(&model, &stud),
                    below.sights.len(),
                )
            })
            .collect()
    }

    fn seat(row: usize, color: u32, shift: f64) -> Seat {
        let z = row as f64 * SEATS_APART_LDU;
        Seat {
            owner: placed(0.0, 0.0, z, false),
            coverer: placed(shift, 24.0, z, false),
            color,
        }
    }

    #[test]
    fn a_part_in_the_same_place_but_clear_or_turned_over_is_looked_at_again() {
        let solids = [
            shell([20.0, 20.0], 8.0, false, true),
            shell([20.0, 20.0], 24.0, false, false),
        ];
        let turned_over = |row| Seat {
            coverer: Affine {
                m: [
                    1.0,
                    0.0,
                    0.0,
                    0.0,
                    0.0,
                    -1.0,
                    0.0,
                    24.0,
                    0.0,
                    0.0,
                    -1.0,
                    row as f64 * SEATS_APART_LDU,
                ],
            },
            ..seat(row, OPAQUE, 0.0)
        };
        let seats = [
            seat(0, OPAQUE, 0.0),
            seat(1, CLEAR, 0.0),
            turned_over(2),
            seat(3, OPAQUE, 0.0),
        ];
        let seen = verdicts_and_sights(&seats, &solids);
        assert_eq!(
            seen,
            [
                (true, true, 2),
                (false, false, 3),
                (false, false, 4),
                (true, true, 4)
            ]
        );
    }

    #[test]
    fn a_ray_along_an_edge_is_cast_again_for_every_stud() {
        let solids = [
            shell([20.0, 20.0], 8.0, false, true),
            shell([20.0, 20.0], 24.0, false, false),
        ];
        let closed = |shift: f64| verdicts_and_sights(&[seat(0, OPAQUE, shift)], &solids)[0].1;
        let (mut hidden, mut seen) = (0.0, 2.0 * STUD.radius + 20.0);
        assert!(closed(hidden) && !closed(seen));
        while seen - hidden > 1e-3 / OFFSET_KEY_PER_LDU {
            let middle = 0.5 * (hidden + seen);
            if closed(middle) {
                hidden = middle;
            } else {
                seen = middle;
            }
        }
        let seats = [seat(0, OPAQUE, hidden), seat(1, OPAQUE, seen)];
        assert_eq!(
            verdicts_and_sights(&seats, &solids),
            [(true, true, 2), (false, false, 2)]
        );
    }

    #[test]
    fn a_certifier_that_let_go_of_what_it_saw_still_agrees() {
        let solids = [
            shell([20.0, 40.0], 8.0, false, true),
            shell([20.0, 20.0], 24.0, false, false),
        ];
        let studs = [studs_of([20.0, 40.0]), Vec::new()];
        let matrices: Vec<[Affine; 2]> = (0..MANY_SEATS)
            .map(|seat| {
                let x = seat as f64 * SEATS_APART_LDU;
                let shift = seat as f64 * SEAT_SHIFT_LDU;
                [
                    placed(x, 0.0, 0.0, false),
                    placed(x + shift, 24.0, -20.0, false),
                ]
            })
            .collect();
        let instances: Vec<CoverInstance> = matrices
            .iter()
            .flat_map(|pair| {
                [0, 1].map(|part| CoverInstance {
                    matrix: &pair[part],
                    color: OPAQUE,
                    part,
                    studs: &studs[part],
                })
            })
            .collect();
        let boxes = boxes_of(&instances, &solids);
        let model = ModelSolids::new(&instances, &boxes, &solids, &Opacity::new([CLEAR]));
        let mut below = BelowCertifier::new(&model, STUD);
        let mut let_go = false;
        for (seat, [owner, _]) in matrices.iter().enumerate() {
            for stud_matrix in &studs[0][..2] {
                let world = owner.then(stud_matrix);
                let stud = stud_at(&world, 2 * seat, 2 * seat + 1);
                let kept = below.sights.len();
                let closed = below.closed(&stud);
                let_go |= below.sights.len() < kept;
                assert!(below.sights.len() <= SIGHTS_KEPT);
                assert_eq!(closed, BelowCertifier::new(&model, STUD).closed(&stud));
            }
        }
        assert!(let_go);
    }

    #[test]
    fn every_closed_below_verdict_equals_casting_every_ray() {
        let halves = [
            [200.0, 200.0],
            [20.0, 40.0],
            [10.0, 20.0],
            [10.0, 10.0],
            [20.0, 20.0],
            [20.0, 40.0],
            [20.0, 20.0],
        ];
        let solids = [
            shell(halves[0], 8.0, false, true),
            shell(halves[1], 8.0, false, true),
            shell(halves[2], 8.0, false, true),
            shell(halves[3], 24.0, false, false),
            shell(halves[4], 24.0, false, false),
            shell(halves[5], 24.0, true, false),
            gabled(halves[6], 24.0),
            tube(8.0, 24.0),
        ];
        let mut studs: Vec<Vec<Affine>> = halves.iter().map(|half| studs_of(*half)).collect();
        studs.push(Vec::new());
        let (mut closed, mut open, mut reused, mut unusual) = (0, 0, 0, 0);
        let mut under_squeezed_gable = 0;
        let mut grazed = 0;
        for seed in 0..=SCENES {
            let far = if seed == SCENES {
                BEYOND_BOUNDED_LDU
            } else {
                0.0
            };
            let mut scene = Scene { state: seed };
            let mut parts = vec![(0, OPAQUE, placed(far, 0.0, 0.0, false))];
            let lone = [far - 150.0 + 20.0 * seed as f64, 48.0, 150.0];
            parts.push((1, OPAQUE, placed(lone[0], lone[1], lone[2], false)));
            parts.push((
                6,
                OPAQUE,
                placed(lone[0], lone[1] + 24.0, lone[2] + 20.0, false),
            ));
            let squeezed_lone = [lone[0], lone[1], lone[2] + 120.0];
            parts.push((
                1,
                OPAQUE,
                placed(squeezed_lone[0], squeezed_lone[1], squeezed_lone[2], false),
            ));
            let squeezed_gable = parts.len();
            parts.push((
                6,
                OPAQUE,
                squeezed(
                    squeezed_lone[0],
                    squeezed_lone[1] + 24.0,
                    squeezed_lone[2] + 25.0,
                ),
            ));
            let coverers_here = if seed == SCENES { 0 } else { COVERERS };
            for _ in 0..coverers_here {
                let owner = 1 + scene.next(2) as usize;
                let lift = [8.0, 8.0, 16.0, 48.0][scene.next(4) as usize];
                let quarter = scene.next(2) == 0;
                let [x, z] = [far, 0.0].map(|origin| origin + 20.0 * (scene.next(8) as f64 - 4.0));
                let stud_index = scene.next(studs[owner].len() as u64) as usize;
                let coverer = 3 + scene.next(4) as usize;
                let shift = [0, 1].map(|_| 10.0 * scene.next(3) as f64 - 10.0);
                let coverer_pose = scene.next(4);
                let color = if scene.next(10) == 0 { CLEAR } else { OPAQUE };
                let with_tube = scene.next(3) == 0;
                let copy = 120.0 * (scene.next(2) as f64 + 1.0);
                for offset in [0.0, copy] {
                    let at = placed(x + offset, lift, z, quarter);
                    let stud = at.then(&studs[owner][stud_index]);
                    let base = [stud.m[3], stud.m[7], stud.m[11]];
                    parts.push((owner, OPAQUE, at));
                    let [cx, cy, cz] = [base[0] + shift[0], base[1] + 24.0, base[2] + shift[1]];
                    let pose = match coverer_pose {
                        0 => placed(cx, cy, cz, false),
                        1 => placed(cx, cy, cz, true),
                        2 => mirrored(cx, cy, cz),
                        _ => stretched(cx, cy, cz),
                    };
                    parts.push((coverer, color, pose));
                    if with_tube {
                        parts.push((
                            7,
                            OPAQUE,
                            placed(base[0] + 20.0, base[1] - 4.0, base[2], false),
                        ));
                    }
                }
            }
            let instances: Vec<CoverInstance> = parts
                .iter()
                .map(|(part, color, matrix)| CoverInstance {
                    matrix,
                    color: *color,
                    part: *part,
                    studs: &studs[*part],
                })
                .collect();
            let opacity = Opacity::new([CLEAR]);
            let boxes = boxes_of(&instances, &solids);
            let model = ModelSolids::new(&instances, &boxes, &solids, &opacity);
            let mut coverers = Coverers::new(&model, STUD);
            let mut below = BelowCertifier::new(&model, STUD);
            for (owner, instance) in instances.iter().enumerate() {
                for stud_matrix in instance.studs {
                    let world = instance.matrix.then(stud_matrix);
                    let frame = StudFrame::of(&world);
                    let Some((_, coverer)) = coverers.covers(frame, Some(owner)) else {
                        continue;
                    };
                    let stud = BelowStud {
                        frame,
                        rotation: super::super::rotation_bits(&world),
                        owner,
                        coverer,
                    };
                    unusual += usize::from(instances[coverer].matrix.m[0] != 1.0);
                    under_squeezed_gable += usize::from(coverer == squeezed_gable);
                    let every_ray = every_ray_is_blocked(&model, &stud);
                    if seed == SCENES {
                        assert!(face_witness(&model, &stud, &rays_of(&stud)).is_none());
                    }
                    let seen = below.sights.len();
                    assert_eq!(
                        below.closed(&stud),
                        every_ray,
                        "scene {seed}, owner {owner}"
                    );
                    reused += usize::from(seed < SCENES && below.sights.len() < seen + 2);
                    assert_eq!(
                        BelowCertifier::new(&model, STUD).closed(&stud),
                        every_ray,
                        "scene {seed}, owner {owner}, with no history"
                    );
                    if every_ray {
                        closed += 1;
                    } else {
                        open += 1;
                    }
                }
            }
            assert_eq!(below.sights.is_empty(), seed == SCENES);
            grazed += below
                .sights
                .iter()
                .map(|sight| sight.grazed.len())
                .sum::<usize>();
        }
        assert!(
            closed > 20 && open > 20 && reused > 10 && unusual > 20,
            "{closed} closed, {open} open, {reused} reused, {unusual} turned, mirrored or stretched"
        );
        assert!(grazed > 0, "some rays run along an edge between two faces");
        assert!(
            under_squeezed_gable > 0,
            "the z-squeezed gable covers a stud, so its contact form decides rays"
        );
    }

    struct PinnedLibrary(HashMap<String, String>);

    impl brick_ldraw::library::Library for PinnedLibrary {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    fn pinned_library() -> PinnedLibrary {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw");
        let mut files = HashMap::new();
        let mut directories = vec![root.clone()];
        while let Some(directory) = directories.pop() {
            for entry in std::fs::read_dir(&directory).expect(
                "pinned LDraw inputs are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`",
            ) {
                let path = entry.expect("pinned entry").path();
                if path.is_dir() {
                    directories.push(path);
                    continue;
                }
                let key = path
                    .strip_prefix(&root)
                    .expect("pinned file under the root")
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_lowercase();
                let bytes = std::fs::read(&path).expect("pinned file is readable");
                files.insert(key, String::from_utf8_lossy(&bytes).into_owned());
            }
        }
        PinnedLibrary(files)
    }

    struct RealPart {
        mesh: mesh::Mesh,
        studs: Vec<Affine>,
    }

    fn y_up(point: Vec3) -> Vec3 {
        Affine::LDRAW_TO_Y_UP.apply(point).map(|v| v + 0.0)
    }

    fn real_part(library: &PinnedLibrary, reference: &str) -> RealPart {
        let stud_primitives = ["stud.dat".to_string(), "stud2.dat".to_string()];
        let mut flattener =
            Flattener::new(library, Lod::Standard, &stud_primitives).exact_geometry();
        let path = flattener.resolve(reference).expect("part resolves");
        let flattened = flattener.flatten(&path).expect("part flattens");
        let triangles: Vec<Triangle> = flattened
            .triangles
            .iter()
            .map(|triangle| Triangle {
                points: triangle.points.map(y_up),
                ..triangle.clone()
            })
            .collect();
        let edges: Vec<[Vec3; 2]> = flattened
            .hard_edges
            .iter()
            .map(|edge| edge.map(y_up))
            .collect();
        RealPart {
            mesh: mesh::build(&triangles, &edges),
            studs: flattened
                .studs
                .iter()
                .map(|stud| Affine {
                    m: stud.matrix.ldraw_to_y_up().m.map(|v| v + 0.0),
                })
                .collect(),
        }
    }

    #[test]
    fn a_custom_build_of_real_parts_hides_exactly_what_casting_every_ray_hides() {
        let library = pinned_library();
        let references = [
            "3958.dat",
            "3001.dat",
            "3010.dat",
            "3020.dat",
            "3623.dat",
            "3068b.dat",
            "3700.dat",
            "3039.dat",
            "3003.dat",
        ];
        let compiled: Vec<RealPart> = references
            .iter()
            .map(|reference| real_part(&library, reference))
            .collect();
        let solids: Vec<PartSolid> = compiled
            .iter()
            .map(|part| PartSolid::from_mesh(&part.mesh))
            .collect();
        let studs: Vec<Vec<Affine>> = compiled.iter().map(|part| part.studs.clone()).collect();
        let heights: Vec<f64> = compiled
            .iter()
            .map(|part| {
                let [min, max] = part.mesh.bounds().expect("part has geometry");
                f64::from(max[1] - min[1]).round()
            })
            .collect();
        let (mut closed, mut open) = (0, 0);
        for seed in 0..REAL_BUILDS {
            let mut scene = Scene { state: seed };
            let mut parts = vec![(0, OPAQUE, placed(0.0, 0.0, 0.0, false))];
            let mut level = [[0.0_f64; 6]; 6];
            for _ in 0..REAL_PARTS_PER_BUILD {
                let part = 1 + scene.next(references.len() as u64 - 1) as usize;
                let [i, j] = [0, 1].map(|_| scene.next(6) as usize);
                let floor = level[i][j];
                let top = floor + heights[part];
                let quarter = scene.next(2) == 0;
                let [x, z] = [i, j].map(|cell| 20.0 * cell as f64 - 50.0);
                let nudge = 10.0 * scene.next(2) as f64;
                parts.push((
                    part,
                    if scene.next(8) == 0 { CLEAR } else { OPAQUE },
                    placed(x + nudge, top, z, quarter),
                ));
                level[i][j] = top;
            }
            let instances: Vec<CoverInstance> = parts
                .iter()
                .map(|(part, color, matrix)| CoverInstance {
                    matrix,
                    color: *color,
                    part: *part,
                    studs: &studs[*part],
                })
                .collect();
            let opacity = Opacity::new([CLEAR]);
            let boxes = boxes_of(&instances, &solids);
            let model = ModelSolids::new(&instances, &boxes, &solids, &opacity);
            let mut coverers = Coverers::new(&model, STUD);
            let mut below = BelowCertifier::new(&model, STUD);
            for (owner, instance) in instances.iter().enumerate() {
                for stud_matrix in instance.studs {
                    let world = instance.matrix.then(stud_matrix);
                    let frame = StudFrame::of(&world);
                    let Some((_, coverer)) = coverers.covers(frame, Some(owner)) else {
                        continue;
                    };
                    let stud = BelowStud {
                        frame,
                        rotation: super::super::rotation_bits(&world),
                        owner,
                        coverer,
                    };
                    let every_ray = every_ray_is_blocked(&model, &stud);
                    assert_eq!(
                        below.closed(&stud),
                        every_ray,
                        "build {seed}, owner {owner}"
                    );
                    assert_eq!(
                        BelowCertifier::new(&model, STUD).closed(&stud),
                        every_ray,
                        "build {seed}, owner {owner}, with no history"
                    );
                    if every_ray {
                        closed += 1;
                    } else {
                        open += 1;
                    }
                }
            }
        }
        assert!(closed > 10 && open > 5, "{closed} closed, {open} open");
    }
}
