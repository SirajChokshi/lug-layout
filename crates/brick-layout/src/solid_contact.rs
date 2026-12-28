#[cfg(test)]
mod every_face;
mod face_planes;
mod ray_grid;
mod surface_tree;

use std::cell::OnceCell;

use brick_math::identify::IDENTIFY_LDU;
use face_planes::FacePlanes;
use ray_grid::RayGrid;
use surface_tree::SurfaceTree;

pub const MATRIX_FLOATS: usize = 12;
pub const BOX_FLOATS: usize = 6;
pub const TRIANGLE_FLOATS: usize = 9;
pub const PROBE_RAY_FLOATS: usize = 9;
pub const PROBE_RAYS: [f64; PROBE_RAY_FLOATS] = [
    0.2838293811,
    0.9182612753,
    0.2763519473,
    -0.4213480125,
    0.8137529414,
    0.4002183071,
    0.3518520962,
    0.7253791128,
    -0.5915720381,
];

const ROW: usize = 4;
const AXES: usize = 3;
const MAX: usize = 3;
const INSIDE: i32 = 1;
const OUTSIDE: i32 = 0;
const ON_SURFACE: i32 = -1;
const DEGENERATE: i32 = -2;
const EVERYWHERE: Bounds = [
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::INFINITY,
    f64::INFINITY,
    f64::INFINITY,
];
const NOWHERE: Bounds = [
    f64::INFINITY,
    f64::INFINITY,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
    f64::NEG_INFINITY,
];
const BOX_SLACK_LDU: f64 = 1e-3;
const TOUCH_LDU: f64 = brick_math::identify::JOIN_REPRESENTATION_EPSILON_LDU;
const UNPROBED: f64 = f64::INFINITY;
const CONTACT_DEPTH_LDU: f64 = 1.0 / crate::units::SIXTEENTHS_PER_LDU as f64;
const VERDICT_SLOTS: usize = 1024;
const RELATIVE_FLOATS: usize = 2 * MATRIX_FLOATS;
const RAY_TERM_FLOATS: usize = 13;
const BLOCK: usize = 8;

pub type Matrix = [f64; MATRIX_FLOATS];
pub type Bounds = [f64; BOX_FLOATS];
pub type Triangle = [f64; TRIANGLE_FLOATS];
type Point = [f64; AXES];
type RayTerms = [f64; RAY_TERM_FLOATS];

#[derive(Debug, Clone, Copy)]
pub struct Engagement {
    pub at: [f64; AXES],
    pub axis: [f64; AXES],
    pub radius: f64,
    pub reach: f64,
    pub held_male: bool,
}

impl Engagement {
    fn polar(&self, p: Point) -> (f64, f64) {
        let length = (self.axis[0] * self.axis[0]
            + self.axis[1] * self.axis[1]
            + self.axis[2] * self.axis[2])
            .sqrt();
        let d = [p[0] - self.at[0], p[1] - self.at[1], p[2] - self.at[2]];
        let along = (d[0] * self.axis[0] + d[1] * self.axis[1] + d[2] * self.axis[2]) / length;
        let across = [0, 1, 2].map(|k| d[k] - along * self.axis[k] / length);
        let radius = (across[0] * across[0] + across[1] * across[1] + across[2] * across[2]).sqrt();
        (along, radius)
    }

    fn holds(&self, p: Point) -> bool {
        let (along, radius) = self.polar(p);
        along.abs() <= self.reach && radius <= self.radius
    }

    fn collar(mut self, female: &PartSolid, mf: &Matrix, male: &PartSolid, mm: &Matrix) -> Self {
        let pin = self.radius;
        let mut radii = Vec::new();
        for (solid, m) in [(female, mf), (male, mm)] {
            for triangle in &solid.triangles[..solid.body_triangles] {
                for v in 0..AXES {
                    let (along, radius) = self.polar(transform_point(
                        m,
                        triangle[v * AXES],
                        triangle[v * AXES + 1],
                        triangle[v * AXES + 2],
                    ));
                    if along.abs() <= self.reach + pin {
                        radii.push(radius);
                    }
                }
            }
        }
        radii.sort_by(f64::total_cmp);
        let mut outer = pin;
        for radius in radii {
            if radius <= outer {
                continue;
            }
            if radius - outer > pin {
                break;
            }
            outer = radius;
        }
        self.radius = outer;
        self.reach += pin;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JointSpan {
    pub from: [f64; AXES],
    pub to: [f64; AXES],
    pub radius: f64,
}

impl JointSpan {
    fn holds(&self, p: Point) -> bool {
        let line = [0, 1, 2].map(|k| self.to[k] - self.from[k]);
        let from = [0, 1, 2].map(|k| p[k] - self.from[k]);
        let dot = |a: Point, b: Point| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let length = dot(line, line).sqrt();
        if length == 0.0 {
            return false;
        }
        let along = dot(from, line) / length;
        let across = [0, 1, 2].map(|k| from[k] - line[k] * along / length);
        along >= -IDENTIFY_LDU
            && along <= length + IDENTIFY_LDU
            && dot(across, across).sqrt() <= self.radius + IDENTIFY_LDU
    }
}

pub struct StudSolid {
    pub bounds: Bounds,
    pub triangles: Vec<Triangle>,
}

pub struct PartSolid {
    pub bounds: Bounds,
    pub triangles: Vec<Triangle>,
    pub body_triangles: usize,
    pub stud_frames: Vec<Matrix>,
    pub stud_primitive: Vec<u32>,
}

struct Primitive {
    solid: StudSolid,
    first_ray: Vec<RayTerms>,
}

struct Prepared {
    first_ray: Vec<RayTerms>,
    ray_grid: RayGrid,
    triangle_boxes: Vec<Bounds>,
}

struct Loaded {
    solid: PartSolid,
    first: Point,
    prepared: OnceCell<Prepared>,
    stud_blocks: Vec<Bounds>,
    stud_bounds: Bounds,
    surface: OnceCell<SurfaceTree>,
    face_planes: OnceCell<FacePlanes>,
    studless: OnceCell<Box<Loaded>>,
}

impl Loaded {
    fn new(solid: PartSolid, primitives: &[Primitive], first: Point) -> Self {
        let studs = solid.stud_frames.chunks(BLOCK);
        let studs = studs.zip(solid.stud_primitive.chunks(BLOCK));
        let stud_blocks: Vec<Bounds> = studs
            .map(|(frames, own)| grown(&stud_bounds(frames, own, primitives), BOX_SLACK_LDU))
            .collect();
        Self {
            stud_bounds: enclosing(&stud_blocks),
            stud_blocks,
            surface: OnceCell::new(),
            face_planes: OnceCell::new(),
            studless: OnceCell::new(),
            prepared: OnceCell::new(),
            first,
            solid,
        }
    }

    fn prepared(&self) -> &Prepared {
        self.prepared.get_or_init(|| {
            let body = &self.solid.triangles[..self.solid.body_triangles];
            let first_ray: Vec<RayTerms> = body.iter().map(|t| ray_terms(t, &self.first)).collect();
            Prepared {
                ray_grid: RayGrid::new(body, &first_ray, self.first),
                triangle_boxes: self.solid.triangles.iter().map(triangle_bounds).collect(),
                first_ray,
            }
        })
    }

    fn surface(&self) -> &SurfaceTree {
        self.surface
            .get_or_init(|| SurfaceTree::new(&self.solid.triangles, self.solid.body_triangles))
    }

    fn face_planes(&self) -> &FacePlanes {
        self.face_planes.get_or_init(|| {
            let bounds = self
                .prepared()
                .triangle_boxes
                .iter()
                .fold(self.solid.bounds, |a, b| around(&a, b));
            FacePlanes::new(&self.solid.triangles, &bounds)
        })
    }

    fn studless(&self) -> &Loaded {
        let solid = &self.solid;
        if solid.body_triangles == solid.triangles.len() && solid.stud_frames.is_empty() {
            return self;
        }
        self.studless.get_or_init(|| {
            let body = PartSolid {
                bounds: solid.bounds,
                triangles: solid.triangles[..solid.body_triangles].to_vec(),
                body_triangles: solid.body_triangles,
                stud_frames: Vec::new(),
                stud_primitive: Vec::new(),
            };
            Box::new(Loaded::new(body, &[], self.first))
        })
    }

    fn nearest_along(&self, skip: usize, p: Point, d: Point) -> f64 {
        let triangles = &self.solid.triangles;
        let planes = self.face_planes();
        let Some(farthest) = planes.farthest(d) else {
            return nearest_hit(triangles.iter().enumerate(), skip, f64::INFINITY, p, d);
        };
        let edge_on = planes.edge_on(p, d).map(|t| (t, &triangles[t]));
        let nearest = nearest_hit(edge_on, skip, farthest, p, d);
        let slack = planes.slack();
        self.surface().nearest_along(skip, p, d, slack, nearest)
    }
}

struct Shared<'a> {
    rays: &'a [f64; PROBE_RAY_FLOATS],
    primitives: &'a [Primitive],
}

#[derive(Clone, Copy)]
struct Verdict {
    parts: u64,
    relative: [u64; RELATIVE_FLOATS],
    crosses: Option<bool>,
}

const EMPTY_VERDICT: Verdict = Verdict {
    parts: 0,
    relative: [0; RELATIVE_FLOATS],
    crosses: None,
};

#[derive(Default)]
struct Scratch {
    kept: Vec<usize>,
    moved: Vec<Triangle>,
    moved_from: Vec<usize>,
    moved_boxes: Vec<Bounds>,
    moved_blocks: Vec<Bounds>,
}

pub struct SolidTable {
    rays: [f64; PROBE_RAY_FLOATS],
    primitives: Vec<Primitive>,
    parts: Vec<Option<Loaded>>,
    probes: Vec<Vec<f64>>,
    scratch: Scratch,
    verdicts: Vec<Verdict>,
    waived: std::collections::HashMap<Vec<u64>, bool>,
    outside: std::collections::HashMap<Vec<u64>, bool>,
}

impl SolidTable {
    pub fn new(rays: [f64; PROBE_RAY_FLOATS], primitives: Vec<StudSolid>) -> Self {
        let first = first_ray(&rays);
        let primitives = primitives
            .into_iter()
            .map(|solid| Primitive {
                first_ray: solid
                    .triangles
                    .iter()
                    .map(|t| ray_terms(t, &first))
                    .collect(),
                solid,
            })
            .collect();
        Self {
            rays,
            primitives,
            parts: Vec::new(),
            probes: Vec::new(),
            scratch: Scratch::default(),
            verdicts: vec![EMPTY_VERDICT; VERDICT_SLOTS],
            waived: std::collections::HashMap::new(),
            outside: std::collections::HashMap::new(),
        }
    }

    pub fn holds(&self, part: usize) -> bool {
        matches!(self.parts.get(part), Some(Some(_)))
    }

    pub fn load(&mut self, part: usize, solid: PartSolid) {
        if self.parts.len() <= part {
            self.parts.resize_with(part + 1, || None);
            self.probes.resize_with(part + 1, Vec::new);
        }
        if self.parts[part].is_some() {
            self.verdicts.fill(EMPTY_VERDICT);
            self.waived.clear();
            self.outside.clear();
        }
        self.probes[part] = Vec::new();
        let first = first_ray(&self.rays);
        self.parts[part] = Some(Loaded::new(solid, &self.primitives, first));
    }

    pub fn bounds_meet(&self, a: usize, ma: &Matrix, b: usize, mb: &Matrix) -> bool {
        let (Some(Some(loaded_a)), Some(Some(loaded_b))) = (self.parts.get(a), self.parts.get(b))
        else {
            return true;
        };
        let Some(inverse_a) = invert_affine(ma) else {
            return true;
        };
        let b_to_a = compose_affine(&inverse_a, mb);
        let other = posed_box_bounds(&b_to_a, &loaded_b.solid.bounds);
        let own = loaded_a.solid.bounds;
        (0..AXES).all(|k| own[k] < other[k + AXES] && other[k] < own[k + AXES])
    }

    pub fn cross_waiving(
        &mut self,
        a: usize,
        ma: &Matrix,
        b: usize,
        mb: &Matrix,
        waiver: Option<&Engagement>,
    ) -> Option<bool> {
        let cache_key = waiver_key(a, ma, b, mb, waiver);
        if let Some(known) = self.waived.get(&cache_key) {
            return Some(*known);
        }
        let crosses = self.cross_waiving_now(a, ma, b, mb, waiver);
        if let Some(known) = crosses {
            if self.waived.len() >= WAIVED_CACHE {
                self.waived.clear();
            }
            self.waived.insert(cache_key, known);
        }
        crosses
    }

    fn cross_waiving_now(
        &self,
        a: usize,
        ma: &Matrix,
        b: usize,
        mb: &Matrix,
        waiver: Option<&Engagement>,
    ) -> Option<bool> {
        let (Some(Some(loaded_a)), Some(Some(loaded_b))) = (self.parts.get(a), self.parts.get(b))
        else {
            return None;
        };
        let waiver = waiver.copied().map(|w| {
            if w.held_male {
                w.collar(&loaded_b.solid, mb, &loaded_a.solid, ma)
            } else {
                w.collar(&loaded_a.solid, ma, &loaded_b.solid, mb)
            }
        });
        let (a, b, waiver) = (loaded_a.studless(), loaded_b.studless(), waiver.as_ref());
        if Self::surfaces_cross(a, ma, b, mb, waiver)? {
            return Some(true);
        }
        let shared = Shared {
            rays: &self.rays,
            primitives: &[],
        };
        Some(
            Self::holds_material_of(&shared, (a, ma), (b, mb), waiver)
                || Self::holds_material_of(&shared, (b, mb), (a, ma), waiver),
        )
    }

    fn holds_material_of(
        shared: &Shared,
        (outer, outer_at): (&Loaded, &Matrix),
        (inner, inner_at): (&Loaded, &Matrix),
        waiver: Option<&Engagement>,
    ) -> bool {
        let Some(to_outer) = invert_affine(outer_at) else {
            return false;
        };
        let inner_to_outer = compose_affine(&to_outer, inner_at);
        inner.solid.triangles.iter().any(|face| {
            let centre = centroid(face);
            facing(face).is_some_and(|across| {
                [CONTACT_DEPTH_LDU, -CONTACT_DEPTH_LDU].iter().any(|depth| {
                    let beside = [0, 1, 2].map(|k| centre[k] + across[k] * depth);
                    place_in(shared, outer, posed_point(&inner_to_outer, beside)) == INSIDE
                        && place_in(shared, inner, beside) == INSIDE
                        && !waiver.is_some_and(|w| w.holds(posed_point(inner_at, beside)))
                })
            })
        })
    }

    fn surfaces_cross(
        loaded_a: &Loaded,
        ma: &Matrix,
        loaded_b: &Loaded,
        mb: &Matrix,
        waiver: Option<&Engagement>,
    ) -> Option<bool> {
        let inverse_a = invert_affine(ma)?;
        let b_to_a = compose_affine(&inverse_a, mb);
        let b_box_in_a = posed_box_bounds(&b_to_a, &loaded_b.solid.bounds);
        let moved: Vec<Triangle> = loaded_b
            .solid
            .triangles
            .iter()
            .filter_map(|triangle| {
                let mut placed = [0.0; TRIANGLE_FLOATS];
                for v in 0..AXES {
                    let corner = transform_point(
                        &b_to_a,
                        triangle[v * AXES],
                        triangle[v * AXES + 1],
                        triangle[v * AXES + 2],
                    );
                    placed[v * AXES..v * AXES + AXES].copy_from_slice(&corner);
                }
                triangle_meets_box(&placed, &loaded_a.solid.bounds).then_some(placed)
            })
            .collect();
        let span = |t: &Triangle, k: usize| {
            (
                js_min(js_min(t[k], t[AXES + k]), t[2 * AXES + k]),
                js_max(js_max(t[k], t[AXES + k]), t[2 * AXES + k]),
            )
        };
        let mut order: Vec<(f64, f64, usize)> = moved
            .iter()
            .enumerate()
            .map(|(index, q)| {
                let (lo, hi) = span(q, 0);
                (lo, hi, index)
            })
            .collect();
        order.sort_by(|l, r| l.0.total_cmp(&r.0));
        let widest = order.iter().map(|o| o.1 - o.0).fold(0.0, f64::max);
        for p in &loaded_a.solid.triangles {
            if !triangle_meets_box(p, &b_box_in_a) {
                continue;
            }
            let (p_lo, p_hi) = span(p, 0);
            let start = order.partition_point(|o| o.0 < p_lo - widest);
            for &(_, _, index) in order[start..].iter().take_while(|o| o.0 <= p_hi) {
                let q = &moved[index];
                if triangle_bounds_meet(p, q) && triangles_cross(p, q) {
                    if let Some(w) = waiver {
                        let held = |local: Point| w.holds(posed_point(ma, local));
                        let mut hits = edge_hits(p, q).peekable();
                        let inside = if hits.peek().is_none() {
                            held(centroid(p))
                        } else {
                            hits.all(held)
                        };
                        if inside {
                            continue;
                        }
                    }
                    return Some(true);
                }
            }
        }
        Some(false)
    }

    pub fn cross(&mut self, a: usize, ma: &Matrix, b: usize, mb: &Matrix) -> Option<bool> {
        if !self.holds(a) || !self.holds(b) {
            return None;
        }
        let (Some(inverse_a), Some(inverse_b)) = (invert_affine(ma), invert_affine(mb)) else {
            return Some(false);
        };
        let b_to_a = compose_affine(&inverse_a, mb);
        let a_to_b = compose_affine(&inverse_b, ma);
        let parts = (a as u64) << 32 | b as u64;
        let mut relative = [0; RELATIVE_FLOATS];
        for (bits, value) in relative.iter_mut().zip(b_to_a.iter().chain(&a_to_b)) {
            *bits = value.to_bits();
        }
        let slot = verdict_slot(parts, &relative);
        let known = self.verdicts[slot];
        if let Some(crosses) = known.crosses {
            if known.parts == parts && known.relative == relative {
                return Some(crosses);
            }
        }
        let crosses = self.cross_relative(a, b, &b_to_a, &a_to_b, None);
        self.verdicts[slot] = Verdict {
            parts,
            relative,
            crosses: Some(crosses),
        };
        Some(crosses)
    }

    pub fn cross_outside(
        &mut self,
        a: usize,
        ma: &Matrix,
        b: usize,
        mb: &Matrix,
        joints: &[JointSpan],
    ) -> Option<bool> {
        if !self.holds(a) || !self.holds(b) {
            return None;
        }
        let mut key = waiver_key(a, ma, b, mb, None);
        for joint in joints {
            key.extend(joint.from.iter().chain(&joint.to).map(|v| v.to_bits()));
            key.push(joint.radius.to_bits());
        }
        if let Some(&known) = self.outside.get(&key) {
            return Some(known);
        }
        let (inverse_a, inverse_b) = (invert_affine(ma)?, invert_affine(mb)?);
        let crosses = self.cross_relative(
            a,
            b,
            &compose_affine(&inverse_a, mb),
            &compose_affine(&inverse_b, ma),
            Some(&Joints {
                to_world: ma,
                joints,
            }),
        );
        if self.outside.len() >= WAIVED_CACHE {
            self.outside.clear();
        }
        self.outside.insert(key, crosses);
        Some(crosses)
    }

    pub fn gap(&self, a: usize, ma: &Matrix, b: usize, mb: &Matrix, reach: f64) -> f64 {
        let (Some(Some(loaded_a)), Some(Some(loaded_b))) = (self.parts.get(a), self.parts.get(b))
        else {
            return 0.0;
        };
        let Some(inverse_a) = invert_affine(ma) else {
            return 0.0;
        };
        let b_to_a = compose_affine(&inverse_a, mb);
        loaded_a.surface().gap(loaded_b.surface(), &b_to_a, reach)
    }

    fn cross_relative(
        &mut self,
        a: usize,
        b: usize,
        b_to_a: &Matrix,
        a_to_b: &Matrix,
        joints: Option<&Joints<'_>>,
    ) -> bool {
        let in_a_joint = |p: Point| joints.is_some_and(|joints| joints.hold(p));
        let Self {
            rays,
            primitives,
            parts,
            probes,
            scratch,
            ..
        } = self;
        let (Some(Some(loaded_a)), Some(Some(loaded_b))) = (parts.get(a), parts.get(b)) else {
            return false;
        };
        let (solid_a, solid_b) = (&loaded_a.solid, &loaded_b.solid);
        let shared = Shared { rays, primitives };
        let b_box_in_a = posed_box_bounds(b_to_a, &solid_b.bounds);
        let Scratch {
            kept,
            moved,
            moved_from,
            moved_boxes,
            moved_blocks,
        } = scratch;
        let boxes_a = &loaded_a.prepared().triangle_boxes;
        let boxes_b = &loaded_b.prepared().triangle_boxes;
        kept.clear();
        for (t, bounds) in boxes_a.iter().enumerate() {
            if bounds_meet(bounds, &b_box_in_a) {
                kept.push(t);
            }
        }
        let a_box_in_b = grown(&posed_box_bounds(a_to_b, &solid_a.bounds), BOX_SLACK_LDU);
        moved.clear();
        moved_from.clear();
        moved_boxes.clear();
        for (t, triangle) in solid_b.triangles.iter().enumerate() {
            if !bounds_meet(&boxes_b[t], &a_box_in_b) {
                continue;
            }
            let mut placed = [0.0; TRIANGLE_FLOATS];
            for v in 0..AXES {
                let corner = transform_point(
                    b_to_a,
                    triangle[v * AXES],
                    triangle[v * AXES + 1],
                    triangle[v * AXES + 2],
                );
                placed[v * AXES..v * AXES + AXES].copy_from_slice(&corner);
            }
            let bounds = triangle_bounds(&placed);
            if bounds_meet(&bounds, &solid_a.bounds) {
                moved.push(placed);
                moved_from.push(t);
                moved_boxes.push(bounds);
            }
        }
        moved_blocks.clear();
        moved_blocks.extend(moved_boxes.chunks(BLOCK).map(enclosing));
        if faces_cross(
            &solid_a.triangles,
            boxes_a,
            kept,
            moved,
            moved_boxes,
            moved_blocks,
            joints,
        ) {
            return true;
        }
        for (q, &t) in moved.iter().zip(moved_from.iter()) {
            let centre = centroid(q);
            if in_a_joint(centre) {
                continue;
            }
            let own = &mut probes[b];
            if crosses_from_face(&shared, loaded_b, own, t, loaded_a, b_to_a, centre) {
                return true;
            }
        }
        for &t in kept.iter() {
            let point = centroid(&solid_a.triangles[t]);
            if in_a_joint(point) {
                continue;
            }
            let centre = transform_point(a_to_b, point[0], point[1], point[2]);
            let own = &mut probes[a];
            if crosses_from_face(&shared, loaded_a, own, t, loaded_b, a_to_b, centre) {
                return true;
            }
        }
        false
    }
}

fn facing(triangle: &Triangle) -> Option<Point> {
    let [ax, ay, az, bx, by, bz, cx, cy, cz] = *triangle;
    let along = |x, y, z| [x - ax, y - ay, z - az];
    brick_math::vec3::unit(brick_math::vec3::cross(
        along(bx, by, bz),
        along(cx, cy, cz),
    ))
}

fn posed_point(m: &Matrix, [x, y, z]: Point) -> Point {
    transform_point(m, x, y, z)
}

fn segment_hits(from: Point, to: Point, t: &Triangle) -> Option<Point> {
    let a = [t[0], t[1], t[2]];
    let e1 = [t[3] - t[0], t[4] - t[1], t[5] - t[2]];
    let e2 = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    let d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    let cross = |x: Point, y: Point| {
        [
            x[1] * y[2] - x[2] * y[1],
            x[2] * y[0] - x[0] * y[2],
            x[0] * y[1] - x[1] * y[0],
        ]
    };
    let dot = |x: Point, y: Point| x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    let h = cross(d, e2);
    let det = dot(e1, h);
    if det == 0.0 {
        return None;
    }
    let s = [from[0] - a[0], from[1] - a[1], from[2] - a[2]];
    let u = dot(s, h) / det;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let q = cross(s, e1);
    let v = dot(d, q) / det;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let along = dot(e2, q) / det;
    (0.0..=1.0)
        .contains(&along)
        .then(|| [0, 1, 2].map(|k| from[k] + d[k] * along))
}

fn edge_hits<'a>(p: &'a Triangle, q: &'a Triangle) -> impl Iterator<Item = Point> + 'a {
    let corner = |t: &Triangle, v: usize| [t[v * AXES], t[v * AXES + 1], t[v * AXES + 2]];
    (0..AXES).flat_map(move |v| {
        let n = (v + 1) % AXES;
        segment_hits(corner(p, v), corner(p, n), q)
            .into_iter()
            .chain(segment_hits(corner(q, v), corner(q, n), p))
    })
}

struct Joints<'a> {
    to_world: &'a Matrix,
    joints: &'a [JointSpan],
}

impl Joints<'_> {
    fn world(&self, p: Point) -> Point {
        posed_point(self.to_world, p)
    }

    fn hold(&self, p: Point) -> bool {
        let p = self.world(p);
        self.joints.iter().any(|joint| joint.holds(p))
    }

    fn hold_crossing(&self, p: &Triangle, q: &Triangle) -> bool {
        let Some(first) = edge_hits(p, q).next().map(|hit| self.world(hit)) else {
            return false;
        };
        self.joints
            .iter()
            .filter(|joint| joint.holds(first))
            .any(|joint| edge_hits(p, q).all(|hit| joint.holds(self.world(hit))))
    }
}

const WAIVED_CACHE: usize = 4096;

fn waiver_key(
    a: usize,
    ma: &Matrix,
    b: usize,
    mb: &Matrix,
    waiver: Option<&Engagement>,
) -> Vec<u64> {
    let mut key = Vec::with_capacity(2 + 2 * MATRIX_FLOATS + 9);
    key.push(a as u64);
    key.push(b as u64);
    key.extend(ma.iter().chain(mb.iter()).map(|v| v.to_bits()));
    if let Some(w) = waiver {
        key.extend(w.at.iter().chain(w.axis.iter()).map(|v| v.to_bits()));
        key.push(w.radius.to_bits());
        key.push(w.reach.to_bits());
        key.push(u64::from(w.held_male));
    }
    key
}

fn first_ray(rays: &[f64; PROBE_RAY_FLOATS]) -> Point {
    [rays[0], rays[1], rays[2]]
}

fn verdict_slot(parts: u64, relative: &[u64; RELATIVE_FLOATS]) -> usize {
    const MIX: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut hash = parts.wrapping_mul(MIX);
    for &bits in relative {
        hash = (hash.rotate_left(5) ^ bits).wrapping_mul(MIX);
    }
    (hash >> 32) as usize % VERDICT_SLOTS
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == b && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

pub fn invert_affine(m: &Matrix) -> Option<Matrix> {
    let [a, b, c, tx, d, e, f, ty, g, h, k, tz] = *m;
    let ca = e * k - f * h;
    let cb = f * g - d * k;
    let cc = d * h - e * g;
    let det = a * ca + b * cb + c * cc;
    if det == 0.0 {
        return None;
    }
    let mut out = [0.0; MATRIX_FLOATS];
    out[0] = ca / det;
    out[1] = (c * h - b * k) / det;
    out[2] = (b * f - c * e) / det;
    out[4] = cb / det;
    out[5] = (a * k - c * g) / det;
    out[6] = (c * d - a * f) / det;
    out[8] = cc / det;
    out[9] = (b * g - a * h) / det;
    out[10] = (a * e - b * d) / det;
    out[3] = -(out[0] * tx + out[1] * ty + out[2] * tz);
    out[7] = -(out[4] * tx + out[5] * ty + out[6] * tz);
    out[11] = -(out[8] * tx + out[9] * ty + out[10] * tz);
    Some(out)
}

pub fn compose_affine(outer: &Matrix, inner: &Matrix) -> Matrix {
    let mut out = [0.0; MATRIX_FLOATS];
    for row in 0..AXES {
        let r0 = outer[row * ROW];
        let r1 = outer[row * ROW + 1];
        let r2 = outer[row * ROW + 2];
        for col in 0..ROW {
            let shift = if col == MAX {
                outer[row * ROW + MAX]
            } else {
                0.0
            };
            out[row * ROW + col] =
                r0 * inner[col] + r1 * inner[ROW + col] + r2 * inner[2 * ROW + col] + shift;
        }
    }
    out
}

fn transform_point(m: &[f64], x: f64, y: f64, z: f64) -> Point {
    let mut out = [0.0; AXES];
    for (row, value) in out.iter_mut().enumerate() {
        let r = row * ROW;
        *value = m[r] * x + m[r + 1] * y + m[r + 2] * z + m[r + MAX];
    }
    out
}

fn posed_box_bounds(m: &Matrix, bounds: &Bounds) -> Bounds {
    let mut out = [0.0; BOX_FLOATS];
    for row in 0..AXES {
        let r = row * ROW;
        let mut lo = m[r + MAX];
        let mut hi = lo;
        for k in 0..AXES {
            let coefficient = m[r + k];
            let a = coefficient * bounds[k];
            let b = coefficient * bounds[MAX + k];
            lo += js_min(a, b);
            hi += js_max(a, b);
        }
        out[row] = lo;
        out[MAX + row] = hi;
    }
    out
}

fn outside_unit(u: f64) -> bool {
    u < 0.0 || u > 1.0
}

fn touch_of(normal: Point) -> f64 {
    TOUCH_LDU * brick_math::vec3::norm(normal)
}

fn straddles([a, b, c]: Point, normal: Point) -> bool {
    let touch = touch_of(normal);
    (a > touch || b > touch || c > touch) && (a < -touch || b < -touch || c < -touch)
}

fn span_edge(span: &mut (f64, f64), ta: f64, da: f64, tb: f64, db: f64) {
    if da == 0.0 {
        span.0 = js_min(span.0, ta);
        span.1 = js_max(span.1, ta);
    }
    if (da < 0.0 && db > 0.0) || (da > 0.0 && db < 0.0) {
        let t = ta + ((tb - ta) * da) / (da - db);
        span.0 = js_min(span.0, t);
        span.1 = js_max(span.1, t);
    }
}

fn crossing_span(t: Point, d: Point) -> (f64, f64) {
    let mut span = (f64::INFINITY, f64::NEG_INFINITY);
    span_edge(&mut span, t[0], d[0], t[1], d[1]);
    span_edge(&mut span, t[1], d[1], t[2], d[2]);
    span_edge(&mut span, t[2], d[2], t[0], d[0]);
    span
}

fn triangles_cross(p: &Triangle, q: &Triangle) -> bool {
    let (p0x, p0y, p0z) = (p[0], p[1], p[2]);
    let (p1x, p1y, p1z) = (p[3], p[4], p[5]);
    let (p2x, p2y, p2z) = (p[6], p[7], p[8]);
    let (q0x, q0y, q0z) = (q[0], q[1], q[2]);
    let (q1x, q1y, q1z) = (q[3], q[4], q[5]);
    let (q2x, q2y, q2z) = (q[6], q[7], q[8]);
    let ax = q1x - q0x;
    let ay = q1y - q0y;
    let az = q1z - q0z;
    let bx = q2x - q0x;
    let by = q2y - q0y;
    let bz = q2z - q0z;
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    let dp0 = nx * (p0x - q0x) + ny * (p0y - q0y) + nz * (p0z - q0z);
    let dp1 = nx * (p1x - q0x) + ny * (p1y - q0y) + nz * (p1z - q0z);
    let dp2 = nx * (p2x - q0x) + ny * (p2y - q0y) + nz * (p2z - q0z);
    if !straddles([dp0, dp1, dp2], [nx, ny, nz]) {
        return false;
    }
    let cx = p1x - p0x;
    let cy = p1y - p0y;
    let cz = p1z - p0z;
    let ex = p2x - p0x;
    let ey = p2y - p0y;
    let ez = p2z - p0z;
    let mx = cy * ez - cz * ey;
    let my = cz * ex - cx * ez;
    let mz = cx * ey - cy * ex;
    let dq0 = mx * (q0x - p0x) + my * (q0y - p0y) + mz * (q0z - p0z);
    let dq1 = mx * (q1x - p0x) + my * (q1y - p0y) + mz * (q1z - p0z);
    let dq2 = mx * (q2x - p0x) + my * (q2y - p0y) + mz * (q2z - p0z);
    if !straddles([dq0, dq1, dq2], [mx, my, mz]) {
        return false;
    }
    let lx = my * nz - mz * ny;
    let ly = mz * nx - mx * nz;
    let lz = mx * ny - my * nx;
    let (p_lo, p_hi) = crossing_span(
        [
            lx * p0x + ly * p0y + lz * p0z,
            lx * p1x + ly * p1y + lz * p1z,
            lx * p2x + ly * p2y + lz * p2z,
        ],
        [dp0, dp1, dp2],
    );
    let (q_lo, q_hi) = crossing_span(
        [
            lx * q0x + ly * q0y + lz * q0z,
            lx * q1x + ly * q1y + lz * q1z,
            lx * q2x + ly * q2y + lz * q2z,
        ],
        [dq0, dq1, dq2],
    );
    js_min(p_hi, q_hi) - js_max(p_lo, q_lo) > touch_of([lx, ly, lz])
}

fn ray_terms(triangle: &Triangle, d: &Point) -> RayTerms {
    let [dx, dy, dz] = *d;
    let v0x = triangle[0];
    let v0y = triangle[1];
    let v0z = triangle[2];
    let e1x = triangle[3] - v0x;
    let e1y = triangle[4] - v0y;
    let e1z = triangle[5] - v0z;
    let e2x = triangle[6] - v0x;
    let e2y = triangle[7] - v0y;
    let e2z = triangle[8] - v0z;
    let hx = dy * e2z - dz * e2y;
    let hy = dz * e2x - dx * e2z;
    let hz = dx * e2y - dy * e2x;
    let det = e1x * hx + e1y * hy + e1z * hz;
    [v0x, v0y, v0z, e1x, e1y, e1z, e2x, e2y, e2z, hx, hy, hz, det]
}

fn crossings(terms: impl Iterator<Item = RayTerms>, p: Point, d: &Point) -> i32 {
    let [px, py, pz] = p;
    let [dx, dy, dz] = *d;
    let mut count = 0;
    for [v0x, v0y, v0z, e1x, e1y, e1z, e2x, e2y, e2z, hx, hy, hz, det] in terms {
        let sx = px - v0x;
        let sy = py - v0y;
        let sz = pz - v0z;
        if det == 0.0 {
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            if nx == 0.0 && ny == 0.0 && nz == 0.0 {
                continue;
            }
            if nx * sx + ny * sy + nz * sz == 0.0 {
                return DEGENERATE;
            }
            continue;
        }
        let u = (sx * hx + sy * hy + sz * hz) / det;
        if outside_unit(u) {
            continue;
        }
        let qx = sy * e1z - sz * e1y;
        let qy = sz * e1x - sx * e1z;
        let qz = sx * e1y - sy * e1x;
        let v = (dx * qx + dy * qy + dz * qz) / det;
        if v < 0.0 || u + v > 1.0 {
            continue;
        }
        let along = (e2x * qx + e2y * qy + e2z * qz) / det;
        if along < -TOUCH_LDU {
            continue;
        }
        if along <= TOUCH_LDU {
            return ON_SURFACE;
        }
        if u == 0.0 || v == 0.0 || u + v == 1.0 {
            return DEGENERATE;
        }
        count += 1;
    }
    count
}

fn parity(
    triangles: &[Triangle],
    mut first_ray: impl Iterator<Item = RayTerms>,
    p: Point,
    rays: &[f64; PROBE_RAY_FLOATS],
) -> i32 {
    for (index, ray) in rays.as_chunks::<AXES>().0.iter().enumerate() {
        let crossed = if index == 0 {
            crossings(first_ray.by_ref(), p, ray)
        } else {
            crossings(triangles.iter().map(|t| ray_terms(t, ray)), p, ray)
        };
        if crossed == ON_SURFACE {
            return ON_SURFACE;
        }
        if crossed == DEGENERATE {
            continue;
        }
        return if crossed % 2 == 1 { INSIDE } else { OUTSIDE };
    }
    OUTSIDE
}

fn within(bounds: &Bounds, p: Point) -> bool {
    (0..AXES).all(|axis| !(p[axis] < bounds[axis] || p[axis] > bounds[MAX + axis]))
}

fn place_in(shared: &Shared, loaded: &Loaded, p: Point) -> i32 {
    let solid = &loaded.solid;
    if !within(&solid.bounds, p) {
        return OUTSIDE;
    }
    let body = &solid.triangles[..solid.body_triangles];
    let prepared = loaded.prepared();
    let met = prepared.ray_grid.met_from(&p).iter();
    let first_ray = met.map(|&t| prepared.first_ray[t as usize]);
    let mut place = parity(body, first_ray, p, shared.rays);
    if place == INSIDE {
        if loaded.surface().surrounds(p) {
            return INSIDE;
        }
        place = OUTSIDE;
    }
    if !within(&loaded.stud_bounds, p) {
        return place;
    }
    let studs = solid.stud_primitive.chunks(BLOCK);
    let studs = solid.stud_frames.chunks(BLOCK).zip(studs);
    let near = loaded.stud_blocks.iter().zip(studs);
    let near = near.filter(|(bounds, _)| within(bounds, p));
    for (frame, &primitive) in near.flat_map(|(_, (frames, own))| frames.iter().zip(own)) {
        let Some(primitive) = shared.primitives.get(primitive as usize) else {
            continue;
        };
        let stud_point = transform_point(frame, p[0], p[1], p[2]);
        if !within(&primitive.solid.bounds, stud_point) {
            continue;
        }
        let in_stud = parity(
            &primitive.solid.triangles,
            primitive.first_ray.iter().copied(),
            stud_point,
            shared.rays,
        );
        if in_stud == INSIDE {
            return INSIDE;
        }
        if in_stud == ON_SURFACE {
            place = ON_SURFACE;
        }
    }
    place
}

fn nearest_hit<'a>(
    triangles: impl Iterator<Item = (usize, &'a Triangle)>,
    skip: usize,
    mut nearest: f64,
    p: Point,
    d: Point,
) -> f64 {
    let [px, py, pz] = p;
    let [dx, dy, dz] = d;
    for (t, triangle) in triangles {
        if t == skip {
            continue;
        }
        let v0x = triangle[0];
        let v0y = triangle[1];
        let v0z = triangle[2];
        let e1x = triangle[3] - v0x;
        let e1y = triangle[4] - v0y;
        let e1z = triangle[5] - v0z;
        let e2x = triangle[6] - v0x;
        let e2y = triangle[7] - v0y;
        let e2z = triangle[8] - v0z;
        let hx = dy * e2z - dz * e2y;
        let hy = dz * e2x - dx * e2z;
        let hz = dx * e2y - dy * e2x;
        let det = e1x * hx + e1y * hy + e1z * hz;
        if det == 0.0 {
            continue;
        }
        let sx = px - v0x;
        let sy = py - v0y;
        let sz = pz - v0z;
        let u = (sx * hx + sy * hy + sz * hz) / det;
        if outside_unit(u) {
            continue;
        }
        let qx = sy * e1z - sz * e1y;
        let qy = sz * e1x - sx * e1z;
        let qz = sx * e1y - sy * e1x;
        let v = (dx * qx + dy * qy + dz * qz) / det;
        if v < 0.0 || u + v > 1.0 {
            continue;
        }
        let along = (e2x * qx + e2y * qy + e2z * qz) / det;
        if along > 0.0 {
            nearest = js_min(nearest, along);
        }
    }
    nearest
}

fn centroid(triangle: &Triangle) -> Point {
    let mut out = [0.0; AXES];
    for (axis, value) in out.iter_mut().enumerate() {
        *value = (triangle[axis] + triangle[AXES + axis] + triangle[2 * AXES + axis]) / 3.0;
    }
    out
}

fn probe_inside(shared: &Shared, loaded: &Loaded, t: usize) -> Option<Point> {
    let solid = &loaded.solid;
    let triangle = &solid.triangles[t];
    let from = centroid(triangle);
    let e1x = triangle[3] - triangle[0];
    let e1y = triangle[4] - triangle[1];
    let e1z = triangle[5] - triangle[2];
    let e2x = triangle[6] - triangle[0];
    let e2y = triangle[7] - triangle[1];
    let e2z = triangle[8] - triangle[2];
    for side in [1.0, -1.0] {
        let direction = [
            side * (e1y * e2z - e1z * e2y),
            side * (e1z * e2x - e1x * e2z),
            side * (e1x * e2y - e1y * e2x),
        ];
        let along = loaded.nearest_along(t, from, direction);
        if !along.is_finite() {
            continue;
        }
        let mut probe = [0.0; AXES];
        for (axis, value) in probe.iter_mut().enumerate() {
            *value = from[axis] + (direction[axis] * along) / 2.0;
        }
        if place_in(shared, loaded, probe) == INSIDE {
            return Some(probe);
        }
    }
    None
}

fn inside_near(shared: &Shared, loaded: &Loaded, probes: &mut [f64], t: usize) -> Option<Point> {
    let at = t * AXES;
    if probes[at] == UNPROBED {
        match probe_inside(shared, loaded, t) {
            Some(probe) => probes[at..at + AXES].copy_from_slice(&probe),
            None => probes[at] = f64::NAN,
        }
    }
    if probes[at].is_nan() {
        return None;
    }
    Some([probes[at], probes[at + 1], probes[at + 2]])
}

fn crosses_from_face(
    shared: &Shared,
    own: &Loaded,
    own_probes: &mut Vec<f64>,
    t: usize,
    other: &Loaded,
    to_other: &Matrix,
    centre: Point,
) -> bool {
    let place = place_in(shared, other, centre);
    if place == INSIDE {
        return true;
    }
    if place != ON_SURFACE {
        return false;
    }
    if own_probes.is_empty() {
        own_probes.resize(own.solid.triangles.len() * AXES, UNPROBED);
    }
    let Some(near) = inside_near(shared, own, own_probes, t) else {
        return false;
    };
    let point = transform_point(to_other, near[0], near[1], near[2]);
    place_in(shared, other, point) == INSIDE
}

fn stud_bounds(frames: &[Matrix], own: &[u32], primitives: &[Primitive]) -> Bounds {
    let mut all = NOWHERE;
    for (frame, &primitive) in frames.iter().zip(own) {
        let Some(primitive) = primitives.get(primitive as usize) else {
            continue;
        };
        let Some(standing) = invert_affine(frame) else {
            return EVERYWHERE;
        };
        all = around(&all, &posed_box_bounds(&standing, &primitive.solid.bounds));
    }
    all
}

fn triangle_bounds(triangle: &Triangle) -> Bounds {
    let mut out = [0.0; BOX_FLOATS];
    for axis in 0..AXES {
        let a = triangle[axis];
        let b = triangle[AXES + axis];
        let c = triangle[2 * AXES + axis];
        out[axis] = js_min(js_min(a, b), c);
        out[MAX + axis] = js_max(js_max(a, b), c);
    }
    out
}

fn around(a: &Bounds, b: &Bounds) -> Bounds {
    let mut out = *a;
    for axis in 0..AXES {
        out[axis] = js_min(a[axis], b[axis]);
        out[MAX + axis] = js_max(a[MAX + axis], b[MAX + axis]);
    }
    out
}

fn enclosing<'a>(boxes: impl IntoIterator<Item = &'a Bounds>) -> Bounds {
    boxes
        .into_iter()
        .fold(NOWHERE, |all, one| around(&all, one))
}

fn grown(bounds: &Bounds, by: f64) -> Bounds {
    let [x0, y0, z0, x1, y1, z1] = *bounds;
    [x0 - by, y0 - by, z0 - by, x1 + by, y1 + by, z1 + by]
}

fn bounds_meet(a: &Bounds, b: &Bounds) -> bool {
    (0..AXES).all(|axis| !(a[MAX + axis] < b[axis] || a[axis] > b[MAX + axis]))
}

fn triangle_meets_box(triangle: &Triangle, bounds: &Bounds) -> bool {
    for axis in 0..AXES {
        let a = triangle[axis];
        let b = triangle[AXES + axis];
        let c = triangle[2 * AXES + axis];
        if js_max(js_max(a, b), c) < bounds[axis] {
            return false;
        }
        if js_min(js_min(a, b), c) > bounds[MAX + axis] {
            return false;
        }
    }
    true
}

fn bounds_overlap(a: &Bounds, b: &Bounds) -> bool {
    (0..AXES).all(|axis| !(a[MAX + axis] <= b[axis] || b[MAX + axis] <= a[axis]))
}

fn faces_cross(
    triangles: &[Triangle],
    triangle_boxes: &[Bounds],
    kept: &[usize],
    moved: &[Triangle],
    moved_boxes: &[Bounds],
    moved_blocks: &[Bounds],
    joints: Option<&Joints<'_>>,
) -> bool {
    let blocks = moved.chunks(BLOCK).zip(moved_boxes.chunks(BLOCK));
    let blocks = moved_blocks.iter().zip(blocks);
    for own in kept.chunks(BLOCK) {
        let reach = enclosing(own.iter().map(|&t| &triangle_boxes[t]));
        let near = blocks
            .clone()
            .filter(|(block, _)| bounds_overlap(&reach, block));
        for (_, (near, boxes)) in near {
            for &t in own {
                let (p, p_box) = (&triangles[t], &triangle_boxes[t]);
                let meets = |(q, q_box)| {
                    bounds_overlap(p_box, q_box)
                        && triangles_cross(p, q)
                        && !joints.is_some_and(|joints| joints.hold_crossing(p, q))
                };
                if near.iter().zip(boxes).any(meets) {
                    return true;
                }
            }
        }
    }
    false
}

fn triangle_bounds_meet(p: &Triangle, q: &Triangle) -> bool {
    for axis in 0..AXES {
        let p_lo = js_min(js_min(p[axis], p[3 + axis]), p[6 + axis]);
        let p_hi = js_max(js_max(p[axis], p[3 + axis]), p[6 + axis]);
        let q_lo = js_min(js_min(q[axis], q[3 + axis]), q[6 + axis]);
        let q_hi = js_max(js_max(q[axis], q[3 + axis]), q[6 + axis]);
        if p_hi <= q_lo || q_hi <= p_lo {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const RAYS: [f64; PROBE_RAY_FLOATS] = [0.28, 0.91, 0.27, -0.42, 0.81, 0.4, 0.35, 0.72, -0.59];
    const IDENTITY: Matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    const CORNERS: [[usize; 3]; 12] = [
        [0, 2, 1],
        [1, 2, 3],
        [4, 5, 6],
        [5, 7, 6],
        [0, 1, 4],
        [1, 5, 4],
        [2, 6, 3],
        [3, 6, 7],
        [0, 4, 2],
        [2, 4, 6],
        [1, 3, 5],
        [3, 7, 5],
    ];

    fn cuboid(centre: Point, half: Point) -> Vec<Triangle> {
        let corner = |index: usize| -> Point {
            let mut point = [0.0; AXES];
            for (axis, value) in point.iter_mut().enumerate() {
                let sign = if index >> axis & 1 == 1 { 1.0 } else { -1.0 };
                *value = centre[axis] + sign * half[axis];
            }
            point
        };
        CORNERS
            .iter()
            .map(|corners| {
                let mut triangle = [0.0; TRIANGLE_FLOATS];
                for (k, &index) in corners.iter().enumerate() {
                    triangle[k * AXES..k * AXES + AXES].copy_from_slice(&corner(index));
                }
                triangle
            })
            .collect()
    }

    fn bounds_of(centre: Point, half: Point) -> Bounds {
        [
            centre[0] - half[0],
            centre[1] - half[1],
            centre[2] - half[2],
            centre[0] + half[0],
            centre[1] + half[1],
            centre[2] + half[2],
        ]
    }

    fn block(half: Point) -> PartSolid {
        PartSolid {
            bounds: bounds_of([0.0; AXES], half),
            triangles: cuboid([0.0; AXES], half),
            body_triangles: CORNERS.len(),
            stud_frames: Vec::new(),
            stud_primitive: Vec::new(),
        }
    }

    fn shifted(x: f64, y: f64, z: f64) -> Matrix {
        let mut m = IDENTITY;
        m[3] = x;
        m[7] = y;
        m[11] = z;
        m
    }

    fn table_of(solids: Vec<PartSolid>) -> SolidTable {
        let stud = StudSolid {
            bounds: bounds_of([0.0; AXES], [6.0, 2.0, 6.0]),
            triangles: cuboid([0.0; AXES], [6.0, 2.0, 6.0]),
        };
        let mut table = SolidTable::new(RAYS, vec![stud]);
        for (part, solid) in solids.into_iter().enumerate() {
            table.load(part, solid);
        }
        table
    }

    fn studded_block() -> PartSolid {
        let mut solid = block([10.0, 4.0, 10.0]);
        solid
            .triangles
            .extend(cuboid([0.0, -6.0, 0.0], [6.0, 2.0, 6.0]));
        solid.bounds[1] = -8.0;
        solid.stud_frames.push(shifted(0.0, 6.0, 0.0));
        solid.stud_primitive.push(0);
        solid
    }

    #[test]
    fn crosses_overlapping_solids_and_clears_separated_and_touching_ones() {
        let mut table = table_of(vec![block([10.0, 4.0, 10.0]), block([10.0, 12.0, 10.0])]);
        let verdicts: Vec<Option<bool>> = [15.0, 20.0, 25.0, -19.5]
            .iter()
            .map(|&x| table.cross(0, &IDENTITY, 1, &shifted(x, 0.0, 0.0)))
            .collect();
        assert_eq!(verdicts, [Some(true), Some(false), Some(false), Some(true)]);
        assert_eq!(
            table.cross(0, &IDENTITY, 0, &shifted(0.0, 8.0, 0.0)),
            Some(false)
        );
    }

    #[test]
    fn crosses_a_solid_held_wholly_inside_another_where_no_faces_meet() {
        let mut table = table_of(vec![block([10.0, 4.0, 10.0]), block([2.0, 1.0, 2.0])]);
        assert_eq!(
            table.cross(0, &IDENTITY, 1, &shifted(3.0, 1.0, -4.0)),
            Some(true)
        );
        assert_eq!(
            table.cross(1, &shifted(3.0, 1.0, -4.0), 0, &IDENTITY),
            Some(true)
        );
    }

    #[test]
    fn counts_a_stud_volume_as_inside_its_part() {
        let mut studded = table_of(vec![studded_block(), block([2.0, 1.0, 2.0])]);
        let mut bare = table_of(vec![block([10.0, 4.0, 10.0]), block([2.0, 1.0, 2.0])]);
        let in_stud = shifted(0.0, -6.0, 0.0);
        assert_eq!(studded.cross(0, &IDENTITY, 1, &in_stud), Some(true));
        assert_eq!(studded.cross(1, &in_stud, 0, &IDENTITY), Some(true));
        assert_eq!(bare.cross(0, &IDENTITY, 1, &in_stud), Some(false));
    }

    #[test]
    fn gives_a_pair_moved_rigidly_together_the_verdict_a_fresh_table_gives() {
        let mut table = table_of(vec![studded_block(), block([10.0, 12.0, 10.0])]);
        for step in 0..40 {
            let x = f64::from(step % 7) * 20.0 - 60.0;
            let z = f64::from(step / 7) * 20.0 - 60.0;
            let lean = f64::from(step % 5) * 3.0 - 6.0;
            let held = shifted(x, 0.0, z);
            let laid = shifted(x + 18.0 + lean, 3.0, z + lean);
            let fresh = table_of(vec![studded_block(), block([10.0, 12.0, 10.0])])
                .cross(0, &held, 1, &laid);
            assert_eq!(table.cross(0, &held, 1, &laid), fresh, "step {step}");
        }
    }

    #[test]
    fn judges_a_part_reloaded_in_place_by_its_new_solid() {
        let mut table = table_of(vec![block([10.0, 4.0, 10.0]), block([10.0, 4.0, 10.0])]);
        let beside = shifted(15.0, 0.0, 0.0);
        assert_eq!(table.cross(0, &IDENTITY, 1, &beside), Some(true));
        table.load(1, block([2.0, 2.0, 2.0]));
        assert_eq!(table.cross(0, &IDENTITY, 1, &beside), Some(false));
    }

    #[test]
    fn answers_none_for_a_part_it_does_not_hold_and_clear_for_a_singular_pose() {
        let mut table = table_of(vec![block([10.0, 4.0, 10.0])]);
        assert_eq!(table.cross(0, &IDENTITY, 3, &IDENTITY), None);
        assert!(!table.holds(3));
        let mut flat = IDENTITY;
        flat[5] = 0.0;
        assert_eq!(table.cross(0, &IDENTITY, 0, &flat), Some(false));
    }
}
