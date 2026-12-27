mod format;
mod outline;
mod raster;

use std::collections::HashMap;

use brick_ldraw::colors::ColourTable;
use brick_ldraw::flatten::{StudReference, INHERIT_COLOR};
use brick_math::affine::Affine;
use brick_solid::mesh::Mesh;

use raster::{rasterize, PlanTriangles};

pub const GLYPH_MAGIC: &[u8; 8] = b"BRRGLYF2";
pub const PIXELS_PER_STUD: u32 = 8;
pub const SAMPLES_PER_PIXEL_SIDE: u32 = 4;
pub const MAX_SIDE_PIXELS: u32 = 16_383;
pub const MAX_PIXELS: u64 = 1 << 24;
pub const MAX_COLORS: usize = 1 << 16;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Glyph {
    pub origin: [i32; 2],
    pub width: u32,
    pub depth: u32,
    pub top: i32,
    pub colors: Vec<u32>,
    pub coverage: Vec<u8>,
    pub color_index: Vec<u16>,
    pub blend_index: Vec<u16>,
    pub blend_share: Vec<u8>,
    pub drops: Vec<u16>,
    pub outline: Vec<Vec<[u16; 2]>>,
}

impl Glyph {
    pub fn empty() -> Self {
        Glyph::default()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GlyphError {
    Unplaceable,
    TooLarge { width: u64, depth: u64 },
    TooTall { sixteenths: i64 },
    TooManyColors { colors: usize },
    UnknownStud { primitive: String },
}

impl std::fmt::Display for GlyphError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GlyphError::Unplaceable => {
                write!(f, "a glyph corner lies too far out to place on the glyph grid")
            }
            GlyphError::TooLarge { width, depth } => write!(
                f,
                "seen from above it spans {width} × {depth} glyph pixels, past the {MAX_SIDE_PIXELS} a side and {MAX_PIXELS} in all a glyph holds"
            ),
            GlyphError::TooTall { sixteenths } => write!(
                f,
                "its triangles seen from above span {sixteenths} sixteenths of an LDU in height, more than a glyph compares exactly"
            ),
            GlyphError::TooManyColors { colors } => {
                write!(f, "its glyph shows {colors} colours, more than {MAX_COLORS}")
            }
            GlyphError::UnknownStud { primitive } => {
                write!(f, "stud primitive {primitive} was not compiled for glyphs")
            }
        }
    }
}

pub struct StudMeshes {
    meshes: HashMap<String, Mesh>,
}

impl StudMeshes {
    pub fn compile<E>(
        primitives: &[String],
        mesh_of: impl Fn(&str) -> Result<Mesh, E>,
    ) -> Result<Self, E> {
        let mut meshes = HashMap::new();
        for name in primitives {
            if !meshes.contains_key(name) {
                meshes.insert(name.clone(), mesh_of(name)?);
            }
        }
        Ok(StudMeshes { meshes })
    }

    pub fn mesh(&self, primitive: &str) -> Option<&Mesh> {
        self.meshes.get(primitive)
    }
}

pub struct GlyphInstance<'a> {
    pub mesh: &'a Mesh,
    pub studs: &'a [StudReference],
    pub color: u32,
    pub matrix: &'a Affine,
}

pub struct GlyphBaker<'a> {
    studs: &'a StudMeshes,
    colours: &'a ColourTable,
}

fn resolve_color(color: u32, inherited: u32) -> u32 {
    if color == INHERIT_COLOR {
        inherited
    } else {
        color
    }
}

impl<'a> GlyphBaker<'a> {
    pub fn new(studs: &'a StudMeshes, colours: &'a ColourTable) -> Self {
        GlyphBaker { studs, colours }
    }

    pub fn part(&self, mesh: &Mesh, studs: &[StudReference]) -> Result<Glyph, GlyphError> {
        self.model(&[GlyphInstance {
            mesh,
            studs,
            color: INHERIT_COLOR,
            matrix: &Affine::IDENTITY,
        }])
    }

    pub fn model(&self, instances: &[GlyphInstance]) -> Result<Glyph, GlyphError> {
        let mut triangles = PlanTriangles::new(self.colours);
        for (owner, instance) in (0u64..).zip(instances) {
            let body_key = |order| (owner << 40) | (2 * u64::from(order) + 1);
            let body = triangles.place(instance.mesh, instance.matrix, instance.color)?;
            let mut added = 0;
            for stud in instance.studs {
                let mesh =
                    self.studs
                        .mesh(&stud.primitive)
                        .ok_or_else(|| GlyphError::UnknownStud {
                            primitive: stud.primitive.clone(),
                        })?;
                let before = body.faces_before(stud.file_order).max(added);
                triangles.add(&body, added..before, body_key);
                added = before;
                let placed = triangles.place(
                    mesh,
                    &instance.matrix.then(&stud.matrix),
                    resolve_color(stud.color, instance.color),
                )?;
                triangles.add(&placed, 0..placed.faces(), |_| {
                    (owner << 40) | (2 * u64::from(stud.file_order))
                });
            }
            triangles.add(&body, added..body.faces(), body_key);
        }
        rasterize(triangles)
    }
}
