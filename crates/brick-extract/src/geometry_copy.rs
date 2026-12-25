use std::collections::HashMap;
use std::rc::Rc;

use brick_ldraw::flatten::{Flattener, Triangle};
use brick_ldraw::ldraw::{LdrawFile, Line};
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenths;
use serde_json::{json, Value};

use crate::shadow::patch_path;

const DRAWN_RECEPTORS: &str = "drawnReceptors";
const MAX_DEPTH: usize = 64;
const SHAPE_COUNT_END: char = ':';
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const PERMUTATIONS: [[usize; 3]; 6] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
];

type Coordinate = (u8, i64);
type Point = [Coordinate; 3];
type Face = [Point; 3];

#[derive(Clone, Debug, PartialEq)]
pub struct GeometryCopy {
    pub part: String,
    pub digest: String,
    pub faces: String,
    pub shape: String,
    pub frames: Vec<Affine>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Canonical {
    pub digest: String,
    pub faces: String,
    pub shape: String,
    pub frames: Vec<Affine>,
}

fn coordinate(value: f64) -> Coordinate {
    match sixteenths(value) {
        Some(step) => (0, step),
        None => (1, (value + 0.0).to_bits() as i64),
    }
}

fn signed_permutations() -> Vec<[[f64; 3]; 3]> {
    let mut out = Vec::new();
    for axes in PERMUTATIONS {
        for signs in 0..8 {
            let mut r = [[0.0; 3]; 3];
            for (row, &axis) in axes.iter().enumerate() {
                r[row][axis] = if signs >> row & 1 == 0 { 1.0 } else { -1.0 };
            }
            out.push(r);
        }
    }
    out
}

fn frame(rotation: &[[f64; 3]; 3], triangles: &[Triangle]) -> Affine {
    let mut m = [0.0; 12];
    for row in 0..3 {
        for col in 0..3 {
            m[row * 4 + col] = rotation[row][col];
        }
    }
    let turned = Affine { m };
    let mut low = [f64::INFINITY; 3];
    for triangle in triangles {
        for point in triangle.points {
            let at = turned.apply(point);
            for axis in 0..3 {
                low[axis] = low[axis].min(at[axis]);
            }
        }
    }
    for row in 0..3 {
        m[row * 4 + 3] = -low[row] + 0.0;
    }
    Affine { m }
}

fn face(points: [Vec3; 3], at: &Affine) -> Face {
    let corners = points.map(|p| at.apply(p).map(coordinate));
    let rotations = |c: Face| [c, [c[1], c[2], c[0]], [c[2], c[0], c[1]]];
    let reversed = [corners[0], corners[2], corners[1]];
    rotations(corners)
        .into_iter()
        .chain(rotations(reversed))
        .min()
        .expect("six orders")
}

fn point_text(point: &Point) -> String {
    point
        .iter()
        .map(|&(kind, value)| match kind {
            0 => value.to_string(),
            _ => format!("{kind}:{value:x}"),
        })
        .collect::<Vec<_>>()
        .join(",")
}

fn faces_text(faces: &[Face]) -> String {
    let mut index: HashMap<Point, usize> = HashMap::new();
    let mut points = Vec::new();
    let mut corners = Vec::with_capacity(faces.len() * 3);
    for face in faces {
        for point in face {
            let at = *index.entry(*point).or_insert_with(|| {
                points.push(point_text(point));
                points.len() - 1
            });
            corners.push(format!("{at:x}"));
        }
    }
    format!("{}|{}", points.join(";"), corners.join("."))
}

fn digest(faces: &str) -> String {
    let mut hash = FNV_OFFSET;
    for byte in faces.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:016x}")
}

pub fn faces_path(part: &str) -> String {
    let path = patch_path(part);
    format!("{}.faces.dat", path.strip_suffix(".dat").unwrap_or(&path))
}

pub fn canonical<L: Library + ?Sized>(library: &L, path: &str) -> Option<Canonical> {
    canonical_of(&Outline::of(library, path)?)
}

pub fn canonical_of(outline: &Outline) -> Option<Canonical> {
    let triangles = &outline.triangles;
    let mut best: Option<Vec<Face>> = None;
    let mut frames = Vec::new();
    for rotation in signed_permutations() {
        let at = frame(&rotation, triangles);
        let mut faces: Vec<Face> = triangles.iter().map(|t| face(t.points, &at)).collect();
        faces.sort_unstable();
        match &best {
            Some(kept) if *kept < faces => {}
            Some(kept) if *kept == faces => frames.push(at),
            _ => {
                best = Some(faces);
                frames = vec![at];
            }
        }
    }
    let faces = faces_text(&best?);
    Some(Canonical {
        digest: digest(&faces),
        faces,
        shape: outline.shape.clone(),
        frames,
    })
}

pub struct Outline {
    triangles: Vec<Triangle>,
    pub shape: String,
}

impl Outline {
    pub fn of<L: Library + ?Sized>(library: &L, path: &str) -> Option<Outline> {
        let borrowed = Borrowed(library);
        let triangles = Flattener::new(&borrowed, Lod::Standard, &[])
            .without_rounds()
            .flatten(path)
            .ok()?
            .triangles;
        let first = triangles.first()?.points[0];
        let (mut low, mut high) = (first, first);
        for triangle in &triangles {
            for point in triangle.points {
                for axis in 0..3 {
                    low[axis] = low[axis].min(point[axis]);
                    high[axis] = high[axis].max(point[axis]);
                }
            }
        }
        let mut extents = [0, 1, 2].map(|axis| coordinate(high[axis] - low[axis]));
        extents.sort_unstable();
        Some(Outline {
            shape: format!(
                "{}{SHAPE_COUNT_END}{}",
                triangles.len(),
                extents
                    .iter()
                    .map(|(kind, value)| format!("{kind}.{value}"))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            triangles,
        })
    }
}

#[derive(Default)]
pub struct TriangleCounts {
    counted: HashMap<String, Option<usize>>,
}

impl TriangleCounts {
    pub fn count<L: Library + ?Sized>(&mut self, library: &L, path: &str) -> Option<usize> {
        self.count_below(library, path, 0)
    }

    fn count_below<L: Library + ?Sized>(
        &mut self,
        library: &L,
        path: &str,
        depth: usize,
    ) -> Option<usize> {
        if depth > MAX_DEPTH {
            return None;
        }
        if let Some(&found) = self.counted.get(path) {
            return found;
        }
        self.counted.insert(path.to_string(), None);
        let file = library.parsed(path)?;
        let mut total = Some(0);
        for line in &file.lines {
            let drawn = match line {
                Line::Triangle { .. } => Some(1),
                Line::Quad { .. } => Some(2),
                Line::Subfile { reference, .. } => {
                    resolve_reference(library, Lod::Standard, reference)
                        .and_then(|child| self.count_below(library, &child, depth + 1))
                }
                _ => Some(0),
            };
            total = total.zip(drawn).map(|(total, drawn)| total + drawn);
        }
        self.counted.insert(path.to_string(), total);
        total
    }
}

struct Borrowed<'a, L: ?Sized>(&'a L);

impl<L: Library + ?Sized> Library for Borrowed<'_, L> {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.source(path)
    }

    fn parsed(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.0.parsed(path)
    }

    fn parsed_exact(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.0.parsed_exact(path)
    }
}

pub fn inverted(at: &Affine) -> Affine {
    let m = &at.m;
    let mut out = [0.0; 12];
    for row in 0..3 {
        for col in 0..3 {
            out[row * 4 + col] = m[col * 4 + row];
        }
    }
    for row in 0..3 {
        out[row * 4 + 3] =
            -(out[row * 4] * m[3] + out[row * 4 + 1] * m[7] + out[row * 4 + 2] * m[11]) + 0.0;
    }
    Affine { m: out }
}

impl GeometryCopy {
    pub fn measured<L: Library + ?Sized>(library: &L, part: &str) -> Option<GeometryCopy> {
        let found = canonical(library, &patch_path(part))?;
        Some(GeometryCopy {
            part: part.to_string(),
            digest: found.digest,
            faces: found.faces,
            shape: found.shape,
            frames: found.frames,
        })
    }

    pub fn json(&self) -> Value {
        json!({
            "digest": self.digest,
            "shape": self.shape,
            "frames": self.frames.iter().map(|f| f.m.to_vec()).collect::<Vec<_>>(),
        })
    }

    pub fn of_manifest(manifest: &Value) -> Vec<GeometryCopy> {
        manifest["patches"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|entry| entry["feature"] == DRAWN_RECEPTORS)
            .filter_map(|entry| {
                let geometry = &entry["measured"]["geometry"];
                let frames = geometry["frames"]
                    .as_array()?
                    .iter()
                    .map(|frame| {
                        let values: Vec<f64> = frame
                            .as_array()?
                            .iter()
                            .map(Value::as_f64)
                            .collect::<Option<_>>()?;
                        Some(Affine {
                            m: values.try_into().ok()?,
                        })
                    })
                    .collect::<Option<Vec<_>>>()?;
                Some(GeometryCopy {
                    part: entry["part"].as_str()?.to_string(),
                    digest: geometry["digest"].as_str()?.to_string(),
                    faces: String::new(),
                    shape: geometry["shape"].as_str()?.to_string(),
                    frames,
                })
            })
            .collect()
    }

    pub fn may_draw(&self, triangles: usize) -> bool {
        self.shape
            .split_once(SHAPE_COUNT_END)
            .and_then(|(count, _)| count.parse().ok())
            .is_none_or(|count: usize| count == triangles)
    }

    pub fn digests_alike(&self, copy: &Canonical) -> bool {
        copy.digest == self.digest
    }

    pub fn placements_into(&self, copy: &Canonical, faces: &str) -> Vec<Affine> {
        if !self.digests_alike(copy) || copy.faces != faces.trim_end_matches('\n') {
            return Vec::new();
        }
        let mut out = Vec::new();
        for library in &self.frames {
            for here in &copy.frames {
                let at = inverted(here).then(library);
                if !out.contains(&at) {
                    out.push(at);
                }
            }
        }
        out
    }
}
