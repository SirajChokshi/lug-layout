use brick_ldraw::flatten::Flattener;
use brick_ldraw::library::{Library, Lod};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenths;
use serde_json::{json, Value};

use crate::shadow::patch_path;

const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const FNV_OFFSETS: [u64; 2] = [0xcbf2_9ce4_8422_2325, 0x8422_2325_cbf2_9ce4];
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
    pub shape: String,
    pub triangles: usize,
    pub frames: Vec<Affine>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Canonical {
    pub digest: String,
    pub shape: String,
    pub triangles: usize,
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

fn frame(rotation: &[[f64; 3]; 3], center: Vec3) -> Affine {
    let mut m = [0.0; 12];
    for row in 0..3 {
        let mut shift = 0.0;
        for col in 0..3 {
            m[row * 4 + col] = rotation[row][col];
            shift -= rotation[row][col] * center[col];
        }
        m[row * 4 + 3] = shift + 0.0;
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

fn digest(faces: &[Face]) -> String {
    let mut hashes = FNV_OFFSETS;
    for face in faces {
        for point in face {
            for &(kind, value) in point {
                for byte in std::iter::once(kind).chain(value.to_le_bytes()) {
                    for hash in &mut hashes {
                        *hash ^= u64::from(byte);
                        *hash = hash.wrapping_mul(FNV_PRIME);
                    }
                }
            }
        }
    }
    format!("{:016x}{:016x}", hashes[0], hashes[1])
}

pub fn canonical<L: Library + ?Sized>(library: &L, path: &str) -> Option<Canonical> {
    canonical_of(&Outline::of(library, path)?)
}

pub fn canonical_of(outline: &Outline) -> Option<Canonical> {
    let triangles = &outline.triangles;
    let center = outline.center;
    let mut best: Option<Vec<Face>> = None;
    let mut frames = Vec::new();
    for rotation in signed_permutations() {
        let at = frame(&rotation, center);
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
    let faces = best?;
    Some(Canonical {
        digest: digest(&faces),
        shape: outline.shape.clone(),
        triangles: faces.len(),
        frames,
    })
}

pub struct Outline {
    triangles: Vec<brick_ldraw::flatten::Triangle>,
    center: Vec3,
    pub shape: String,
}

impl Outline {
    pub fn of<L: Library + ?Sized>(library: &L, path: &str) -> Option<Outline> {
        let borrowed = Borrowed(library);
        let triangles = Flattener::new(&borrowed, Lod::Standard, &[])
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
                "{}:{}",
                triangles.len(),
                extents
                    .iter()
                    .map(|(kind, value)| format!("{kind}.{value}"))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
            center: [0, 1, 2].map(|axis| (low[axis] + high[axis]) / 2.0),
            triangles,
        })
    }
}

struct Borrowed<'a, L: ?Sized>(&'a L);

impl<L: Library + ?Sized> Library for Borrowed<'_, L> {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.source(path)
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
            shape: found.shape,
            triangles: found.triangles,
            frames: found.frames,
        })
    }

    pub fn json(&self) -> Value {
        json!({
            "digest": self.digest,
            "shape": self.shape,
            "triangles": self.triangles,
            "frames": self.frames.iter().map(|f| f.m.to_vec()).collect::<Vec<_>>(),
        })
    }

    pub fn of_manifest(manifest: &Value) -> Vec<GeometryCopy> {
        let mut seen = std::collections::HashSet::new();
        manifest["patches"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(
                manifest["shadowGeometry"]["shadow"]
                    .as_array()
                    .into_iter()
                    .flatten(),
            )
            .filter_map(|entry| {
                let geometry = &entry["geometry"];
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
                let part = entry["part"].as_str()?.to_string();
                if !seen.insert(part.clone()) {
                    return None;
                }
                Some(GeometryCopy {
                    part,
                    digest: geometry["digest"].as_str()?.to_string(),
                    shape: geometry["shape"].as_str()?.to_string(),
                    triangles: usize::try_from(geometry["triangles"].as_u64()?).ok()?,
                    frames,
                })
            })
            .collect()
    }

    pub fn placements_into(&self, copy: &Canonical) -> Vec<Affine> {
        if copy.digest != self.digest || copy.triangles != self.triangles {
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

#[derive(Clone, Debug, Default)]
pub struct GeometryCopies {
    pub copies: Vec<GeometryCopy>,
    library: std::collections::BTreeSet<String>,
}

pub static NO_COPIES: GeometryCopies = GeometryCopies {
    copies: Vec::new(),
    library: std::collections::BTreeSet::new(),
};

impl GeometryCopies {
    pub fn of_manifest(manifest: &Value) -> GeometryCopies {
        GeometryCopies {
            copies: GeometryCopy::of_manifest(manifest),
            library: manifest["shadowGeometry"]["library"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        }
    }

    pub fn embedded(&self, path: &str) -> bool {
        !self.copies.is_empty() && !self.library.contains(path)
    }
}
