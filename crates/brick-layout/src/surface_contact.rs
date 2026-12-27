use std::cell::RefCell;
use std::rc::Rc;

const AXES: usize = 3;
const TOUCH_LDU: f64 = 1e-6;
const PROBE_LDU: f64 = 1e-3;
const PROBE_RAY: Point = [7.0 / 12.0, 3.0 / 10.0, 3.0 / 4.0];
const VERDICT_SLOTS: usize = 2048;

pub type Point = [f64; 3];
pub type Face = [Point; 3];

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Frame {
    pub cos: f64,
    pub sin: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Eq for Frame {}

impl Frame {
    pub fn apply(&self, p: Point) -> Point {
        [
            self.cos * p[0] + self.sin * p[2] + self.x,
            p[1] + self.y,
            -self.sin * p[0] + self.cos * p[2] + self.z,
        ]
    }

    fn relative(&self, other: &Frame) -> Frame {
        let cos = self.cos * other.cos + self.sin * other.sin;
        let sin = self.cos * other.sin - self.sin * other.cos;
        let dx = other.x - self.x;
        let dz = other.z - self.z;
        Frame {
            cos,
            sin,
            x: self.cos * dx - self.sin * dz,
            y: other.y - self.y,
            z: self.sin * dx + self.cos * dz,
        }
    }
}

static NEXT_SURFACES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

pub const NO_MESH: u32 = u32::MAX;
pub const MESH_WORDS: usize = 4;
pub const MATRIX_FLOATS: usize = 12;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SharedMeshes {
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    pub meshes: Vec<u32>,
    pub instance_mesh: Vec<u32>,
    pub instance_matrix: Vec<f32>,
}

#[derive(Debug, Clone, Default)]
struct MeshFacts {
    sheets: Vec<bool>,
    closed: bool,
    sheet_only: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Surfaces {
    id: u64,
    shared: Rc<SharedMeshes>,
    facts: Rc<Vec<MeshFacts>>,
    matrix_of: Rc<Vec<u32>>,
    shift: [f64; 2],
    bounds: Vec<[Point; 2]>,
}

impl PartialEq for Surfaces {
    fn eq(&self, other: &Self) -> bool {
        self.shared == other.shared && self.shift == other.shift
    }
}

impl Eq for Surfaces {}

#[derive(Clone, Copy)]
struct Shape<'a> {
    surfaces: &'a Surfaces,
    instance: usize,
    mesh: usize,
}

impl Shape<'_> {
    fn span(&self) -> [usize; 4] {
        let at = self.mesh * MESH_WORDS;
        [0, 1, 2, 3].map(|k| self.surfaces.shared.meshes[at + k] as usize)
    }

    fn len(&self) -> usize {
        let [_, _, from, to] = self.span();
        (to - from) / 3
    }

    fn face(&self, k: usize) -> Face {
        let shared = &self.surfaces.shared;
        let [vertex, _, from, _] = self.span();
        let slot = self.surfaces.matrix_of[self.instance] as usize;
        let m = &shared.instance_matrix[slot * MATRIX_FLOATS..][..MATRIX_FLOATS];
        let m = |i: usize| f64::from(m[i]);
        [0, 1, 2].map(|corner| {
            let v = (vertex + shared.indices[from + k * 3 + corner] as usize) * 3;
            let (x, y, z) = (
                f64::from(shared.vertices[v]),
                f64::from(shared.vertices[v + 1]),
                f64::from(shared.vertices[v + 2]),
            );
            [
                m(0) * x + m(1) * y + m(2) * z + m(3) + self.surfaces.shift[0],
                m(4) * x + m(5) * y + m(6) * z + m(7),
                m(8) * x + m(9) * y + m(10) * z + m(11) + self.surfaces.shift[1],
            ]
        })
    }

    fn sheet(&self, k: usize) -> bool {
        self.surfaces.facts[self.mesh].sheets[k]
    }

    fn closed(&self) -> bool {
        self.surfaces.facts[self.mesh].closed
    }

    fn sheet_only(&self) -> bool {
        self.surfaces.facts[self.mesh].sheet_only
    }

    fn bounds(&self) -> [Point; 2] {
        self.surfaces.bounds[self.instance]
    }
}

#[derive(Clone, Copy)]
struct Moved<'a> {
    shape: Shape<'a>,
    frame: Frame,
}

impl Moved<'_> {
    fn len(&self) -> usize {
        self.shape.len()
    }

    fn face(&self, k: usize) -> Face {
        self.shape.face(k).map(|p| self.frame.apply(p))
    }
}

impl Surfaces {
    pub fn shared(shared: SharedMeshes) -> Option<Self> {
        let vertices = shared.vertices.len() / 3;
        if !shared.vertices.len().is_multiple_of(3)
            || !shared.meshes.len().is_multiple_of(MESH_WORDS)
            || shared.instance_matrix.len()
                != shared
                    .instance_mesh
                    .iter()
                    .filter(|&&mesh| mesh != NO_MESH)
                    .count()
                    * MATRIX_FLOATS
        {
            return None;
        }
        let mut next_matrix = 0u32;
        let matrix_of: Vec<u32> = shared
            .instance_mesh
            .iter()
            .map(|&mesh| {
                if mesh == NO_MESH {
                    NO_MESH
                } else {
                    next_matrix += 1;
                    next_matrix - 1
                }
            })
            .collect();
        let mesh_count = shared.meshes.len() / MESH_WORDS;
        for m in shared.meshes.as_chunks::<MESH_WORDS>().0 {
            let [vs, ve, is, ie] = m.map(|v| v as usize);
            if vs > ve
                || ve > vertices
                || is > ie
                || ie > shared.indices.len()
                || !(ie - is).is_multiple_of(3)
            {
                return None;
            }
            if shared.indices[is..ie]
                .iter()
                .any(|&i| i as usize >= ve - vs)
            {
                return None;
            }
        }
        if shared
            .instance_mesh
            .iter()
            .any(|&m| m != NO_MESH && m as usize >= mesh_count)
        {
            return None;
        }
        let mut surfaces = Self {
            id: NEXT_SURFACES.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            shared: Rc::new(shared),
            facts: Rc::default(),
            matrix_of: Rc::new(matrix_of),
            shift: [0.0, 0.0],
            bounds: Vec::new(),
        };
        let mut facts = Vec::with_capacity(mesh_count);
        for mesh in 0..mesh_count {
            let at = mesh * MESH_WORDS;
            let [vs, _, is, ie] = [0, 1, 2, 3].map(|k| surfaces.shared.meshes[at + k] as usize);
            let local: Vec<Face> = (is..ie)
                .step_by(3)
                .map(|k| {
                    [0, 1, 2].map(|corner| {
                        let v = (vs + surfaces.shared.indices[k + corner] as usize) * 3;
                        [0, 1, 2].map(|axis| f64::from(surfaces.shared.vertices[v + axis]))
                    })
                })
                .collect();
            let mut sheets = vec![false; local.len()];
            mark_sheets(&local, &mut sheets);
            facts.push(MeshFacts {
                closed: is_closed(&local),
                sheet_only: !local.is_empty() && sheets.iter().all(|&sheet| sheet),
                sheets,
            });
        }
        surfaces.facts = Rc::new(facts);
        surfaces.bounds = (0..surfaces.shared.instance_mesh.len())
            .map(|instance| {
                let mut low = [f64::INFINITY; 3];
                let mut high = [f64::NEG_INFINITY; 3];
                if let Some(shape) = surfaces.shape(instance as i32) {
                    for k in 0..shape.len() {
                        for p in shape.face(k) {
                            for axis in 0..AXES {
                                low[axis] = low[axis].min(p[axis]);
                                high[axis] = high[axis].max(p[axis]);
                            }
                        }
                    }
                }
                [low, high]
            })
            .collect();
        Some(surfaces)
    }

    #[cfg(test)]
    pub fn new(start: Vec<u32>, faces: Vec<Face>) -> Self {
        let mut shared = SharedMeshes::default();
        for w in start.windows(2) {
            let mesh = (shared.meshes.len() / MESH_WORDS) as u32;
            let vertex = (shared.vertices.len() / 3) as u32;
            let index = shared.indices.len() as u32;
            for face in &faces[w[0] as usize..w[1] as usize] {
                for p in face {
                    let next = (shared.vertices.len() / 3) as u32 - vertex;
                    shared.vertices.extend(p.map(|v| v as f32));
                    shared.indices.push(next);
                }
            }
            shared.meshes.extend([
                vertex,
                (shared.vertices.len() / 3) as u32,
                index,
                shared.indices.len() as u32,
            ]);
            shared.instance_mesh.push(mesh);
            shared
                .instance_matrix
                .extend([1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        }
        Self::shared(shared).unwrap_or_default()
    }

    pub fn is_empty(&self) -> bool {
        self.shared.meshes.is_empty()
    }

    pub fn stored_bytes(&self) -> usize {
        let shared = &self.shared;
        4 * (shared.vertices.len()
            + shared.indices.len()
            + shared.meshes.len()
            + shared.instance_mesh.len()
            + shared.instance_matrix.len())
            + self
                .facts
                .iter()
                .map(|facts| facts.sheets.len())
                .sum::<usize>()
            + self.bounds.len() * std::mem::size_of::<[Point; 2]>()
    }

    pub fn shifted(&self, x: f64, z: f64) -> Surfaces {
        Surfaces {
            id: NEXT_SURFACES.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            shared: Rc::clone(&self.shared),
            facts: Rc::clone(&self.facts),
            matrix_of: Rc::clone(&self.matrix_of),
            shift: [self.shift[0] + x, self.shift[1] + z],
            bounds: self
                .bounds
                .iter()
                .map(|[low, high]| {
                    [
                        [low[0] + x, low[1], low[2] + z],
                        [high[0] + x, high[1], high[2] + z],
                    ]
                })
                .collect(),
        }
    }

    pub fn has(&self, instance: i32) -> bool {
        self.shape(instance).is_some()
    }

    fn shape(&self, instance: i32) -> Option<Shape<'_>> {
        let instance = usize::try_from(instance).ok()?;
        let mesh = *self.shared.instance_mesh.get(instance)?;
        if mesh == NO_MESH {
            return None;
        }
        let shape = Shape {
            surfaces: self,
            instance,
            mesh: mesh as usize,
        };
        (shape.len() > 0).then_some(shape)
    }
}

#[derive(Debug, Clone, Copy)]
struct Verdict {
    a: usize,
    b: usize,
    ai: i32,
    bi: i32,
    relative: [u64; 5],
    crosses: bool,
    used: bool,
}

const EMPTY: Verdict = Verdict {
    a: 0,
    b: 0,
    ai: 0,
    bi: 0,
    relative: [0; 5],
    crosses: false,
    used: false,
};

thread_local! {
    static VERDICTS: RefCell<Vec<Verdict>> = RefCell::new(vec![EMPTY; VERDICT_SLOTS]);
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(a: Point) -> f64 {
    dot(a, a).sqrt()
}

fn segment_pierces(p: Point, q: Point, face: &Face) -> bool {
    let d = sub(q, p);
    let e1 = sub(face[1], face[0]);
    let e2 = sub(face[2], face[0]);
    let h = cross(d, e2);
    let det = dot(e1, h);
    let scale = length(d) * length(e1) * length(e2);
    if det.abs() <= TOUCH_LDU * scale.max(1.0) {
        return false;
    }
    let s = sub(p, face[0]);
    let u = dot(s, h) / det;
    let r = cross(s, e1);
    let v = dot(d, r) / det;
    let t = dot(e2, r) / det;
    let edge = TOUCH_LDU;
    u > edge && v > edge && u + v < 1.0 - edge && t > edge && t < 1.0 - edge
}

fn faces_cross(a: &Face, b: &Face) -> bool {
    (0..3).any(|k| {
        segment_pierces(a[k], a[(k + 1) % 3], b) || segment_pierces(b[k], b[(k + 1) % 3], a)
    })
}

fn bounds_of(face: &Face) -> [Point; 2] {
    let mut low = face[0];
    let mut high = face[0];
    for p in &face[1..] {
        for axis in 0..AXES {
            low[axis] = low[axis].min(p[axis]);
            high[axis] = high[axis].max(p[axis]);
        }
    }
    [low, high]
}

fn meet(a: &[Point; 2], b: &[Point; 2]) -> bool {
    (0..AXES).all(|axis| a[0][axis] < b[1][axis] && b[0][axis] < a[1][axis])
}

type Corner = [u64; 3];

fn corner(p: Point) -> Corner {
    p.map(|v| if v == 0.0 { 0 } else { v.to_bits() })
}

fn mark_sheets(faces: &[Face], sheets: &mut [bool]) {
    let mut windings: rustc_hash::FxHashMap<[Corner; 3], (Option<Point>, bool)> =
        rustc_hash::FxHashMap::default();
    let key_of = |face: &Face| {
        let mut key = face.map(corner);
        key.sort_unstable();
        key
    };
    for face in faces {
        let Some(n) = unit_normal(face) else {
            continue;
        };
        let entry = windings.entry(key_of(face)).or_insert((Some(n), false));
        if entry.0.is_some_and(|first| dot(first, n) < 0.0) {
            entry.1 = true;
        }
    }
    for (face, sheet) in faces.iter().zip(sheets.iter_mut()) {
        *sheet = windings.get(&key_of(face)).is_some_and(|&(_, both)| both);
    }
}

fn is_closed(faces: &[Face]) -> bool {
    let mut seen = std::collections::HashSet::new();
    let mut edges: std::collections::HashMap<(Corner, Corner), u32> =
        std::collections::HashMap::new();
    for face in faces {
        let mut key = face.map(corner);
        key.sort_unstable();
        if !seen.insert(key) {
            continue;
        }
        for k in 0..3 {
            let (p, q) = (corner(face[k]), corner(face[(k + 1) % 3]));
            if p == q {
                continue;
            }
            let edge = if p < q { (p, q) } else { (q, p) };
            *edges.entry(edge).or_insert(0) += 1;
        }
    }
    !edges.is_empty() && edges.values().all(|&count| count == 2)
}

fn seen_along_ray(origin: Point, p: Point) -> Point {
    let depth = (p[2] - origin[2]) / PROBE_RAY[2];
    [
        p[0] - origin[0] - depth * PROBE_RAY[0],
        p[1] - origin[1] - depth * PROBE_RAY[1],
        depth,
    ]
}

fn turn(a: Point, b: Point) -> f64 {
    a[0] * b[1] - b[0] * a[1]
}

fn turns_left(a: Point, b: Point) -> bool {
    let turn = turn(a, b);
    if turn != 0.0 {
        turn > 0.0
    } else if a[1] == b[1] {
        a[0] < b[0]
    } else {
        a[1] > b[1]
    }
}

fn ray_hits(origin: Point, face: &Face) -> bool {
    let seen = face.map(|p| seen_along_ray(origin, p));
    let clear =
        |axis: usize| seen.iter().all(|p| p[axis] > 0.0) || seen.iter().all(|p| p[axis] < 0.0);
    if clear(0) || clear(1) {
        return false;
    }
    let [a, b, c] = seen;
    let left = turns_left(a, b);
    if turns_left(b, c) != left || turns_left(c, a) != left {
        return false;
    }
    let depth = turn(b, c) * a[2] + turn(c, a) * b[2] + turn(a, b) * c[2];
    if left {
        depth > 0.0
    } else {
        depth < 0.0
    }
}

trait Faces {
    fn count(&self) -> usize;
    fn get(&self, k: usize) -> Face;
}

impl Faces for Moved<'_> {
    fn count(&self) -> usize {
        self.len()
    }

    fn get(&self, k: usize) -> Face {
        self.face(k)
    }
}

fn inside<F: Faces>(p: Point, faces: &F, bounds: [Point; 2]) -> bool {
    if !(0..AXES).all(|axis| bounds[0][axis] < p[axis] && p[axis] < bounds[1][axis]) {
        return false;
    }
    (0..faces.count())
        .map(|k| faces.get(k))
        .filter(|face| ray_hits(p, face))
        .count()
        % 2
        == 1
}

fn interior_probe(face: &Face, side: f64) -> Option<Point> {
    let n = cross(sub(face[1], face[0]), sub(face[2], face[0]));
    let len = length(n);
    if len <= 0.0 {
        return None;
    }
    Some([0, 1, 2].map(|axis| {
        (face[0][axis] + face[1][axis] + face[2][axis]) / 3.0 + side * PROBE_LDU * n[axis] / len
    }))
}

fn inward_side<F: Faces>(face: &Face, faces: &F, bounds: [Point; 2]) -> Option<f64> {
    [1.0, -1.0]
        .into_iter()
        .find(|&side| interior_probe(face, side).is_some_and(|p| inside(p, faces, bounds)))
}

fn holds_interior_of<A: Faces, B: Faces>(
    own: &A,
    own_bounds: [Point; 2],
    other: &B,
    other_bounds: [Point; 2],
) -> bool {
    (0..own.count())
        .map(|k| own.get(k))
        .find_map(|face| {
            let side = inward_side(&face, own, own_bounds)?;
            interior_probe(&face, side)
        })
        .is_some_and(|p| inside(p, other, other_bounds))
}

fn unit_normal(face: &Face) -> Option<Point> {
    let n = cross(sub(face[1], face[0]), sub(face[2], face[0]));
    let len = length(n);
    (len > 0.0).then(|| n.map(|v| v / len))
}

fn coplanar(a: &Face, b: &Face, n: Point) -> bool {
    b.iter()
        .all(|&p| dot(sub(p, a[0]), n).abs() <= TOUCH_LDU * 1e3)
}

const CLIPPED: usize = 9;

fn overlap_point(a: &Face, b: &Face, n: Point) -> Option<Point> {
    let drop = (0..AXES)
        .max_by(|&i, &j| n[i].abs().total_cmp(&n[j].abs()))
        .unwrap_or(0);
    let (u, v) = ((drop + 1) % 3, (drop + 2) % 3);
    let flat = |p: Point| [p[u], p[v]];
    let mut polygon = [[0.0; 3]; CLIPPED];
    polygon[..3].copy_from_slice(a);
    let mut len = 3;
    let turn = {
        let (p, q, r) = (flat(b[0]), flat(b[1]), flat(b[2]));
        ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])).signum()
    };
    for k in 0..3 {
        let (p, q) = (flat(b[k]), flat(b[(k + 1) % 3]));
        let side = |x: Point| {
            let x = flat(x);
            turn * ((q[0] - p[0]) * (x[1] - p[1]) - (q[1] - p[1]) * (x[0] - p[0]))
        };
        let mut next = [[0.0; 3]; CLIPPED];
        let mut next_len = 0;
        for i in 0..len {
            let (s, e) = (polygon[i], polygon[(i + 1) % len]);
            let (ds, de) = (side(s), side(e));
            if ds >= 0.0 {
                *next.get_mut(next_len)? = s;
                next_len += 1;
            }
            if (ds >= 0.0) != (de >= 0.0) {
                let t = ds / (ds - de);
                *next.get_mut(next_len)? = [0, 1, 2].map(|axis| s[axis] + (e[axis] - s[axis]) * t);
                next_len += 1;
            }
        }
        polygon = next;
        len = next_len;
        if len < 3 {
            return None;
        }
    }
    let polygon = &polygon[..len];
    let mut area = 0.0;
    for i in 0..len {
        let (s, e) = (flat(polygon[i]), flat(polygon[(i + 1) % len]));
        area += s[0] * e[1] - e[0] * s[1];
    }
    if area.abs() <= TOUCH_LDU {
        return None;
    }
    let count = len as f64;
    Some([0, 1, 2].map(|axis| polygon.iter().map(|p| p[axis]).sum::<f64>() / count))
}

fn outward<F: Faces>(faces: &F) -> f64 {
    let volume: f64 = (0..faces.count())
        .map(|k| faces.get(k))
        .map(|f| dot(f[0], cross(f[1], f[2])))
        .sum();
    if volume < 0.0 {
        -1.0
    } else {
        1.0
    }
}

fn shares_interior(
    a: &Moved<'_>,
    a_bounds: [Point; 2],
    b: &Moved<'_>,
    b_bounds: [Point; 2],
) -> bool {
    if holds_interior_of(a, a_bounds, b, b_bounds) || holds_interior_of(b, b_bounds, a, a_bounds) {
        return true;
    }
    (0..a.len()).any(|i| {
        let fa = a.face(i);
        let Some(n) = unit_normal(&fa) else {
            return false;
        };
        let ba = bounds_of(&fa);
        let near = |bb: &[Point; 2]| {
            (0..AXES).all(|axis| {
                ba[0][axis] <= bb[1][axis] + TOUCH_LDU && bb[0][axis] <= ba[1][axis] + TOUCH_LDU
            })
        };
        let mut side = None;
        (0..b.len()).any(|j| {
            let fb = b.face(j);
            if !near(&bounds_of(&fb)) || !coplanar(&fa, &fb, n) {
                return false;
            }
            let Some(on) = overlap_point(&fa, &fb, n) else {
                return false;
            };
            let side = *side.get_or_insert_with(|| inward_side(&fa, a, a_bounds));
            let Some(side) = side else {
                return false;
            };
            let p = [0, 1, 2].map(|axis| on[axis] + side * PROBE_LDU * n[axis]);
            inside(p, b, b_bounds)
        })
    })
}

const BUCKET_LDU: f64 = 4.0;
const MAX_BUCKETS: i64 = 4096;

#[derive(Default)]
struct Scratch {
    faces: Vec<Face>,
    bounds: Vec<[Point; 2]>,
    normals: Vec<Option<Point>>,
    heads: Vec<u32>,
    links: Vec<(u32, u32)>,
    wide: Vec<u32>,
    seen: Vec<u32>,
    near: Vec<u32>,
    origin: [i64; 3],
    dims: [i64; 3],
}

const END: u32 = u32::MAX;

impl Scratch {
    fn slot_of(&self, cell: [i64; 3]) -> Option<usize> {
        let rel = [0, 1, 2].map(|axis| cell[axis] - self.origin[axis]);
        if (0..AXES).any(|axis| rel[axis] < 0 || rel[axis] >= self.dims[axis]) {
            return None;
        }
        Some(((rel[0] * self.dims[1] + rel[1]) * self.dims[2] + rel[2]) as usize)
    }

    fn load(&mut self, b: &Moved<'_>, bounds: [Point; 2]) {
        self.faces.clear();
        self.bounds.clear();
        self.normals.clear();
        for k in 0..b.len() {
            let face = b.face(k);
            self.faces.push(face);
            self.bounds.push(bounds_of(&face));
            self.normals.push(unit_normal(&face));
        }
        let low = bounds[0].map(|v| (v / BUCKET_LDU).floor() as i64);
        let high = bounds[1].map(|v| (v / BUCKET_LDU).floor() as i64);
        let dims = [0, 1, 2].map(|axis| (high[axis] - low[axis] + 1).max(1));
        let fits = dims.iter().product::<i64>() <= MAX_BUCKETS;
        self.origin = low;
        self.dims = if fits { dims } else { [1, 1, 1] };
        self.heads.clear();
        self.heads
            .resize(dims.iter().product::<i64>() as usize, END);
        self.links.clear();
        self.wide.clear();
        self.seen.clear();
        self.seen.resize(self.faces.len(), 0);
        for index in 0..self.bounds.len() {
            let fb = self.bounds[index];
            let from = fb[0].map(|v| (v / BUCKET_LDU).floor() as i64);
            let to = fb[1].map(|v| (v / BUCKET_LDU).floor() as i64);
            let span: i64 = (0..AXES).map(|axis| to[axis] - from[axis] + 1).product();
            if !fits || span > MAX_BUCKETS / 8 {
                self.wide.push(index as u32);
                continue;
            }
            for x in from[0]..=to[0] {
                for y in from[1]..=to[1] {
                    for z in from[2]..=to[2] {
                        let Some(slot) = self.slot_of([x, y, z]) else {
                            continue;
                        };
                        let link = self.links.len() as u32;
                        self.links.push((index as u32, self.heads[slot]));
                        self.heads[slot] = link;
                    }
                }
            }
        }
    }

    fn gather(&mut self, bounds: &[Point; 2], stamp: u32) {
        self.near.clear();
        let from = bounds[0].map(|v| (v / BUCKET_LDU).floor() as i64);
        let to = bounds[1].map(|v| (v / BUCKET_LDU).floor() as i64);
        let span: i64 = (0..AXES).map(|axis| to[axis] - from[axis] + 1).product();
        let take = |index: u32, seen: &mut [u32], near: &mut Vec<u32>| {
            let slot = &mut seen[index as usize];
            if *slot != stamp {
                *slot = stamp;
                near.push(index);
            }
        };
        if span > MAX_BUCKETS {
            for index in 0..self.faces.len() as u32 {
                take(index, &mut self.seen, &mut self.near);
            }
            return;
        }
        for w in 0..self.wide.len() {
            take(self.wide[w], &mut self.seen, &mut self.near);
        }
        for x in from[0]..=to[0] {
            for y in from[1]..=to[1] {
                for z in from[2]..=to[2] {
                    let Some(slot) = self.slot_of([x, y, z]) else {
                        continue;
                    };
                    let mut link = self.heads[slot];
                    while link != END {
                        let (index, next) = self.links[link as usize];
                        take(index, &mut self.seen, &mut self.near);
                        link = next;
                    }
                }
            }
        }
    }
}

thread_local! {
    static SCRATCH: RefCell<Scratch> = RefCell::new(Scratch::default());
}

fn grown(bounds: &[Point; 2]) -> [Point; 2] {
    [
        bounds[0].map(|v| v - TOUCH_LDU * 1e3),
        bounds[1].map(|v| v + TOUCH_LDU * 1e3),
    ]
}

fn crossed(a: &Moved<'_>, b: &Moved<'_>, scratch: &mut Scratch) -> bool {
    let (a_bounds, b_bounds) = (a.shape.bounds(), moved_bounds(b));
    if !meet(&a_bounds, &b_bounds) {
        return false;
    }
    scratch.load(b, b_bounds);
    let (a_out, b_out) = (outward(a), outward(b));
    for i in 0..a.len() {
        let fa = a.face(i);
        let ba = bounds_of(&fa);
        if !meet(&grown(&ba), &b_bounds) {
            continue;
        }
        scratch.gather(&grown(&ba), i as u32 + 1);
        let n = unit_normal(&fa);
        for g in 0..scratch.near.len() {
            let index = scratch.near[g] as usize;
            let fb = &scratch.faces[index];
            let bb = &scratch.bounds[index];
            if meet(&ba, bb) && faces_cross(&fa, fb) {
                return true;
            }
            if let (Some(n), Some(m)) = (n, scratch.normals[index]) {
                if !a.shape.sheet(i)
                    && !b.shape.sheet(index)
                    && dot(n, m) * a_out * b_out > 1.0 - TOUCH_LDU
                    && coplanar(&fa, fb, n)
                    && overlap_point(&fa, fb, n).is_some()
                {
                    return true;
                }
            }
        }
    }
    a.shape.closed() && b.shape.closed() && shares_interior(a, a_bounds, b, b_bounds)
}

fn moved_bounds(moved: &Moved<'_>) -> [Point; 2] {
    let bounds = moved.shape.bounds();
    let mut out = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
    for x in [bounds[0][0], bounds[1][0]] {
        for y in [bounds[0][1], bounds[1][1]] {
            for z in [bounds[0][2], bounds[1][2]] {
                let p = moved.frame.apply([x, y, z]);
                for axis in 0..AXES {
                    out[0][axis] = out[0][axis].min(p[axis]);
                    out[1][axis] = out[1][axis].max(p[axis]);
                }
            }
        }
    }
    out
}

fn slot(a: usize, b: usize, ai: i32, bi: i32, relative: &[u64; 5]) -> usize {
    let mut hash = (a as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (b as u64);
    hash = hash.wrapping_mul(31).wrapping_add(ai as u64);
    hash = hash.wrapping_mul(31).wrapping_add(bi as u64);
    for bits in relative {
        hash = (hash ^ bits).wrapping_mul(0x0100_0000_01B3);
        hash ^= hash >> 29;
    }
    (hash as usize) % VERDICT_SLOTS
}

fn triangle_meets_box(face: &Face, low: Point, high: Point) -> bool {
    let fb = bounds_of(face);
    if !(0..AXES).all(|axis| fb[0][axis] < high[axis] && low[axis] < fb[1][axis]) {
        return false;
    }
    let centre = [0, 1, 2].map(|axis| (low[axis] + high[axis]) / 2.0);
    let half = [0, 1, 2].map(|axis| (high[axis] - low[axis]) / 2.0);
    let v = face.map(|p| sub(p, centre));
    let e = [sub(v[1], v[0]), sub(v[2], v[1]), sub(v[0], v[2])];
    let separated = |axis: Point| {
        let r = (0..AXES).map(|i| half[i] * axis[i].abs()).sum::<f64>();
        let d = v.map(|p| dot(p, axis));
        let lo = d[0].min(d[1]).min(d[2]);
        let hi = d[0].max(d[1]).max(d[2]);
        lo >= r - TOUCH_LDU || hi <= -r + TOUCH_LDU
    };
    if separated(cross(e[0], e[1])) {
        return false;
    }
    for edge in e {
        for unit in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]] {
            let axis = cross(unit, edge);
            if dot(axis, axis) > 0.0 && separated(axis) {
                return false;
            }
        }
    }
    true
}

pub fn box_meets_part(
    low: Point,
    high: Point,
    surfaces: &Surfaces,
    frame: &Frame,
    instance: i32,
) -> Option<bool> {
    let shape = surfaces.shape(instance)?;
    let bounds = shape.bounds();
    let faces = Moved {
        shape,
        frame: Frame {
            cos: 1.0,
            sin: 0.0,
            x: 0.0,
            y: 0.0,
            z: 0.0,
        },
    };
    let corners = [
        [low[0], low[1], low[2]],
        [low[0], low[1], high[2]],
        [low[0], high[1], low[2]],
        [low[0], high[1], high[2]],
        [high[0], low[1], low[2]],
        [high[0], low[1], high[2]],
        [high[0], high[1], low[2]],
        [high[0], high[1], high[2]],
    ];
    let inverse = Frame {
        cos: frame.cos,
        sin: -frame.sin,
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for corner in corners {
        let local = inverse.apply(sub(corner, [frame.x, frame.y, frame.z]));
        for axis in 0..AXES {
            lo[axis] = lo[axis].min(local[axis]);
            hi[axis] = hi[axis].max(local[axis]);
        }
    }
    if !meet(&[lo, hi], &bounds) {
        return Some(false);
    }
    if (0..faces.len()).any(|k| triangle_meets_box(&faces.face(k), lo, hi)) {
        return Some(true);
    }
    if shape.sheet_only() {
        return Some(false);
    }
    if !shape.closed() {
        return None;
    }
    let centre = [0, 1, 2].map(|axis| (lo[axis] + hi[axis]) / 2.0);
    Some(inside(centre, &faces, bounds))
}

pub fn parts_cross(
    a: &Rc<Surfaces>,
    a_frame: &Frame,
    ai: i32,
    b: &Rc<Surfaces>,
    b_frame: &Frame,
    bi: i32,
) -> Option<bool> {
    let a_shape = a.shape(ai)?;
    let b_shape = b.shape(bi)?;
    let relative = a_frame.relative(b_frame);
    let bits = [
        relative.cos.to_bits(),
        relative.sin.to_bits(),
        relative.x.to_bits(),
        relative.y.to_bits(),
        relative.z.to_bits(),
    ];
    let (ka, kb) = (a.id as usize, b.id as usize);
    let at = slot(ka, kb, ai, bi, &bits);
    if let Some(known) = VERDICTS.with(|v| {
        let known = v.borrow()[at];
        (known.used
            && known.a == ka
            && known.b == kb
            && known.ai == ai
            && known.bi == bi
            && known.relative == bits)
            .then_some(known.crosses)
    }) {
        return Some(known);
    }
    let a_moved = Moved {
        shape: a_shape,
        frame: Frame {
            cos: 1.0,
            sin: 0.0,
            x: 0.0,
            y: 0.0,
            z: 0.0,
        },
    };
    let b_moved = Moved {
        shape: b_shape,
        frame: relative,
    };
    let crosses = SCRATCH.with(|scratch| crossed(&a_moved, &b_moved, &mut scratch.borrow_mut()));
    VERDICTS.with(|v| {
        v.borrow_mut()[at] = Verdict {
            a: ka,
            b: kb,
            ai,
            bi,
            relative: bits,
            crosses,
            used: true,
        };
    });
    Some(crosses)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube(low: Point, size: f64) -> Vec<Face> {
        let c = |x: usize, y: usize, z: usize| -> Point {
            [
                low[0] + size * x as f64,
                low[1] + size * y as f64,
                low[2] + size * z as f64,
            ]
        };
        let quads = [
            [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
            [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
            [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
            [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
            [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
            [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
        ];
        quads
            .iter()
            .flat_map(|q| [[q[0], q[1], q[2]], [q[0], q[2], q[3]]])
            .collect()
    }

    fn surfaces(faces: Vec<Face>) -> Rc<Surfaces> {
        Rc::new(Surfaces::new(vec![0, faces.len() as u32], faces))
    }

    fn at(x: f64, y: f64, z: f64) -> Frame {
        Frame {
            cos: 1.0,
            sin: 0.0,
            x,
            y,
            z,
        }
    }

    #[test]
    fn closed_solids_overlap_when_they_coincide_or_one_holds_the_other() {
        let big = surfaces(cube([0.0; 3], 20.0));
        let small = surfaces(cube([0.0; 3], 6.0));
        let origin = at(0.0, 0.0, 0.0);
        assert_eq!(parts_cross(&big, &origin, 0, &big, &origin, 0), Some(true));
        assert_eq!(
            parts_cross(&big, &origin, 0, &small, &at(7.0, 7.0, 7.0), 0),
            Some(true)
        );
        assert_eq!(
            parts_cross(&big, &origin, 0, &small, &at(17.0, 7.0, 7.0), 0),
            Some(true)
        );
    }

    #[test]
    fn open_solids_in_the_same_place_overlap_and_stacked_ones_do_not() {
        let mut faces = cube([0.0; 3], 20.0);
        faces.truncate(faces.len() - 2);
        let open = surfaces(faces);
        let origin = at(0.0, 0.0, 0.0);
        assert_eq!(
            parts_cross(&open, &origin, 0, &open, &origin, 0),
            Some(true)
        );
        assert_eq!(
            parts_cross(&open, &origin, 0, &open, &at(0.0, 20.0, 0.0), 0),
            Some(false)
        );
    }

    fn sheet(y: f64, size: f64) -> Vec<Face> {
        let face = [[0.0, y, 0.0], [0.0, y, size], [size, y, size]];
        vec![face, [face[0], face[2], face[1]]]
    }

    #[test]
    fn a_solid_resting_on_a_double_sided_sheet_does_not_overlap_it() {
        let leaf = surfaces(sheet(0.0, 20.0));
        let block = surfaces(cube([0.0; 3], 20.0));
        let origin = at(0.0, 0.0, 0.0);
        assert_eq!(
            parts_cross(&leaf, &origin, 0, &block, &origin, 0),
            Some(false)
        );
        assert_eq!(
            parts_cross(&block, &origin, 0, &leaf, &at(0.0, 20.0, 0.0), 0),
            Some(false)
        );
        assert_eq!(
            parts_cross(&leaf, &origin, 0, &block, &at(2.0, -5.0, 8.0), 0),
            Some(true)
        );
    }

    #[test]
    fn a_stud_box_inside_an_open_part_keeps_the_box_clash() {
        let mut faces = cube([0.0; 3], 20.0);
        faces.truncate(faces.len() - 2);
        let open = surfaces(faces);
        let origin = at(0.0, 0.0, 0.0);
        assert_eq!(
            box_meets_part([5.0, 5.0, 5.0], [8.0, 8.0, 8.0], &open, &origin, 0),
            None
        );
        let face = [[0.0, 0.0, 0.0], [0.0, 20.0, 20.0], [20.0, 20.0, 20.0]];
        let slanted = surfaces(vec![face, [face[0], face[2], face[1]]]);
        assert_eq!(
            box_meets_part([2.0, 12.0, 2.0], [4.0, 14.0, 4.0], &slanted, &origin, 0),
            Some(false)
        );
    }

    fn ramp(length: f64, height: f64, width: f64) -> Vec<Face> {
        let near = [
            [length, 0.0, 0.0],
            [length, height, 0.0],
            [0.0, height, 0.0],
        ];
        let far = near.map(|[x, y, _]| [x, y, width]);
        let mut faces = vec![near, [far[0], far[2], far[1]]];
        for (i, j) in [(0, 1), (1, 2), (2, 0)] {
            faces.push([near[i], far[i], far[j]]);
            faces.push([near[i], far[j], near[j]]);
        }
        faces
    }

    #[test]
    fn a_small_box_overlaps_a_sloped_solid_exactly_where_it_reaches_past_the_slope() {
        let (length, height, width, size, step) = (40, 48, 40, 8, 4);
        let slope = surfaces(ramp(f64::from(length), f64::from(height), f64::from(width)));
        for x in (0..=length - size).step_by(step) {
            for y in (0..=height - size).step_by(step) {
                let past_slope = (x + size) * height + (y + size) * length > length * height;
                for z in (0..=width - size).step_by(step) {
                    let low = [x, y, z].map(f64::from);
                    let high = [x + size, y + size, z + size].map(f64::from);
                    assert_eq!(
                        box_meets_part(low, high, &slope, &at(0.0, 0.0, 0.0), 0),
                        Some(past_slope),
                        "box from {low:?} to {high:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn closed_solids_resting_face_to_face_do_not_overlap() {
        let big = surfaces(cube([0.0; 3], 20.0));
        let origin = at(0.0, 0.0, 0.0);
        assert_eq!(
            parts_cross(&big, &origin, 0, &big, &at(0.0, 20.0, 0.0), 0),
            Some(false)
        );
        assert_eq!(
            parts_cross(&big, &origin, 0, &big, &at(20.0, 0.0, 0.0), 0),
            Some(false)
        );
    }
}
