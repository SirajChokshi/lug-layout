use std::collections::HashSet;

use brick_glyph::StudMeshes;
use rustc_hash::FxHashSet;
use serde_json::{json, Value};

use crate::glb;
use crate::rolling::{read_printed_rolling, PartRolling, Roundness};
use crate::wheelset::{wheelsets, WheelsetProfile};
use brick_extract::technic::{self, TechnicPart, TechnicPrimitives};
use brick_ldraw::flatten::{
    ExactTriangle, FlattenError, Flattened, Flattener, RoundReference, StudReference, Triangle,
    INHERIT_COLOR, MAX_LINES, MAX_TRIANGLES,
};
use brick_ldraw::library::{Library, Lod};
use brick_ldraw::malformed::{describe_malformed, MalformedGeometry};
use brick_ldraw::round::{place, PlacedRound, RoundShape};
use brick_math::affine::{Affine, Vec3};
use brick_solid::cover::{part_cover_fits, CellsTooLarge};
use brick_solid::mesh::{self, Mesh};
use brick_solid::occlusion;
use brick_solid::top_surface::{ExactCorners, TopSurface};
use brick_solid::voxel::VOXEL_NOTE;

pub const MODIFIED_NOTE: &str =
    "Modified from LDraw: sub-files flattened, BFC winding resolved, studs extracted, converted to +Y up";

pub fn modified_note(lod: Lod) -> String {
    const LOW_PRIMITIVES: &str =
        "8-segment p/8 primitives used where LDraw provides them and they open no gap";
    match lod {
        Lod::Standard => MODIFIED_NOTE.to_string(),
        Lod::Low => format!("{MODIFIED_NOTE}, {LOW_PRIMITIVES}"),
        Lod::Far => {
            format!("{MODIFIED_NOTE}, {LOW_PRIMITIVES}, triangles hidden from above removed; {VOXEL_NOTE}")
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum CompileError {
    Flatten(FlattenError),
    Unofficial {
        path: String,
        ldraw_org: String,
    },
    NoStudRing,
    Malformed {
        findings: Vec<MalformedGeometry>,
    },
    TooLarge {
        path: String,
        extent_ldu: [f64; 2],
        cells: CellsTooLarge,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum RollingMode {
    #[default]
    Skip,
    ReadBy(Roundness),
    NoStudRing,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CompileOptions {
    pub lod: Lod,
    pub stud_primitives: Vec<String>,
    pub unofficial_allowlist: Vec<String>,
    pub technic: TechnicPrimitives,
    pub rolling_mode: RollingMode,
    pub see_through: HashSet<u32>,
}

const UNOFFICIAL_PREFIX: &str = "Unofficial_";

impl CompileError {
    pub fn depends_on_machine(&self) -> bool {
        match self {
            CompileError::TooLarge { cells, .. } => cells.cause.depends_on_machine(),
            CompileError::Flatten(_)
            | CompileError::Unofficial { .. }
            | CompileError::NoStudRing
            | CompileError::Malformed { .. } => false,
        }
    }
}

impl std::fmt::Display for CompileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CompileError::Flatten(FlattenError::Unresolved { reference, from })
                if from.is_empty() =>
            {
                write!(f, "unresolved reference {reference}")
            }
            CompileError::Flatten(FlattenError::Unresolved { reference, from }) => {
                write!(f, "unresolved reference {reference} in {from}")
            }
            CompileError::Flatten(FlattenError::TooDeep { path }) => {
                write!(f, "sub-file nesting too deep at {path}")
            }
            CompileError::Flatten(FlattenError::TooManyShapes { path }) => {
                write!(
                    f,
                    "{path} draws more than {MAX_TRIANGLES} triangles or {MAX_LINES} lines once its sub-files are expanded"
                )
            }
            CompileError::Unofficial { path, ldraw_org } => {
                write!(
                    f,
                    "{path} is an unofficial LDraw file ({ldraw_org}) that is not on the allowlist"
                )
            }
            CompileError::NoStudRing => f.write_str(NO_STUD_RING),
            CompileError::Malformed { findings } => f.write_str(&describe_malformed(findings)),
            CompileError::TooLarge {
                path,
                extent_ldu: [x, z],
                cells,
            } => write!(f, "{path} spans {x} × {z} LDU, and {cells}"),
        }
    }
}

pub(crate) fn refuse_malformed(findings: &[MalformedGeometry]) -> Result<(), CompileError> {
    if findings.is_empty() {
        Ok(())
    } else {
        Err(CompileError::Malformed {
            findings: findings.to_vec(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CompiledPart {
    pub path: String,
    pub mesh: Mesh,
    pub studs_only_bounds: Option<[[f32; 3]; 2]>,
    pub studs: Vec<StudReference>,
    pub rounds: Vec<PlacedRound>,
    pub flattened_files: Vec<brick_ldraw::flatten::VisitedFile>,
    pub technic: Option<TechnicPart>,
    pub rolling: Option<PartRolling>,
    pub top_surface: Option<TopSurface>,
}

fn to_y_up(p: Vec3) -> Vec3 {
    Affine::LDRAW_TO_Y_UP.apply(p).map(|v| v + 0.0)
}

fn y_up_rounds(references: &[RoundReference]) -> Vec<PlacedRound> {
    let mut placed = FxHashSet::default();
    references
        .iter()
        .filter_map(|reference| {
            place(
                reference.shape,
                &Affine::LDRAW_TO_Y_UP.then(&reference.matrix),
            )
            .ok()
        })
        .map(|round| PlacedRound {
            axis: round.axis,
            center: round.center.map(|v| v + 0.0),
            shape: match round.shape {
                RoundShape::Wall { radius, from, to } => RoundShape::Wall {
                    radius,
                    from: from + 0.0,
                    to: to + 0.0,
                },
                RoundShape::Annulus { inner, outer, at } => RoundShape::Annulus {
                    inner,
                    outer,
                    at: at + 0.0,
                },
            },
        })
        .filter(|round| placed.insert(round.bits()))
        .collect()
}

pub fn unofficial_gate(
    flattened: &Flattened,
    unofficial_allowlist: &[String],
) -> Result<(), CompileError> {
    for file in &flattened.files {
        let ldraw_org = file.header.ldraw_org.as_deref().unwrap_or_default();
        if ldraw_org.starts_with(UNOFFICIAL_PREFIX) && !unofficial_allowlist.contains(&file.path) {
            return Err(CompileError::Unofficial {
                path: file.path.clone(),
                ldraw_org: ldraw_org.to_string(),
            });
        }
    }
    Ok(())
}

struct StandardGeometry {
    triangles: Vec<Triangle>,
    exact: Vec<Option<ExactTriangle>>,
}

fn y_up_corners(exact: &[Option<ExactTriangle>], index: usize) -> Option<ExactCorners> {
    let triangle = exact.get(index)?.as_ref()?;
    Some(triangle.points().map(|[x, y, z]| [x, y.neg(), z.neg()]))
}

fn read_top_surface(
    triangles: &[Triangle],
    exact: &[Option<ExactTriangle>],
    studs: &[StudReference],
) -> Option<TopSurface> {
    TopSurface::read(triangles, &|index| y_up_corners(exact, index), studs)
}

fn standard_geometry<L: Library>(
    library: &L,
    path: &str,
    stud_primitives: &[String],
) -> Result<StandardGeometry, CompileError> {
    let flattened = Flattener::new(library, Lod::Standard, stud_primitives)
        .exact_geometry()
        .flatten(path)
        .map_err(CompileError::Flatten)?;
    Ok(StandardGeometry {
        triangles: flattened
            .triangles
            .into_iter()
            .map(|triangle| Triangle {
                points: triangle.points.map(to_y_up),
                ..triangle
            })
            .collect(),
        exact: flattened.exact,
    })
}

pub fn standard_rolling<L: Library>(
    library: &L,
    path: &str,
    stud_primitives: &[String],
    roundness: Roundness,
) -> Result<PartRolling, CompileError> {
    let standard = standard_geometry(library, path, stud_primitives)?;
    Ok(read_printed_rolling(
        &standard.triangles,
        &standard.exact,
        roundness,
    ))
}

pub const NO_STUD_RING: &str =
    "the stud primitives draw no closed round ring to measure roundness by";

const STUD_ROLE: &str = "stud";
const PRIMITIVE_FOLDER: &str = "p/";

pub fn stud_primitives_from_table(table: &Value) -> Result<Vec<String>, String> {
    table["primitives"]
        .as_array()
        .ok_or("primitive table: primitives must be an array")?
        .iter()
        .filter(|entry| entry[STUD_ROLE].as_bool() == Some(true))
        .map(|entry| {
            let file = entry["file"]
                .as_str()
                .ok_or("primitive table: every entry needs a file")?;
            file.strip_prefix(PRIMITIVE_FOLDER)
                .map(str::to_string)
                .ok_or(format!(
                    "{file}: a stud primitive lives in {PRIMITIVE_FOLDER}"
                ))
        })
        .collect()
}

pub fn required_stud_roundness<L: Library>(
    library: &L,
    stud_primitives: &[String],
) -> Result<Roundness, String> {
    stud_roundness(library, stud_primitives).ok_or_else(|| NO_STUD_RING.to_string())
}

pub fn rolling_mode_from_studs<L: Library>(library: &L, stud_primitives: &[String]) -> RollingMode {
    stud_roundness(library, stud_primitives).map_or(RollingMode::NoStudRing, RollingMode::ReadBy)
}

pub fn stud_roundness<L: Library>(library: &L, stud_primitives: &[String]) -> Option<Roundness> {
    let at = |lod: Lod| -> Vec<Vec<Triangle>> {
        let mut flattener = Flattener::new(library, lod, &[]);
        let paths: Vec<String> = stud_primitives
            .iter()
            .filter_map(|name| flattener.resolve(name))
            .collect();
        paths
            .iter()
            .filter_map(|path| flattener.flatten(path).ok())
            .map(|flattened| flattened.triangles)
            .collect()
    };
    Roundness::of_studs(&at(Lod::Standard), &at(Lod::Low))
}

fn drop_hidden_from_above(triangles: &mut Vec<Triangle>, see_through: &HashSet<u32>) {
    let is_see_through = |triangle: &Triangle| see_through.contains(&triangle.color);
    if !triangles.iter().any(is_see_through) {
        return occlusion::drop_hidden_from_above(triangles);
    }
    let solid: Vec<Triangle> = triangles
        .iter()
        .filter(|triangle| !is_see_through(triangle))
        .cloned()
        .collect();
    let mut seen_past_all = occlusion::visible_from_above(triangles).into_iter();
    let mut seen_past_solid = occlusion::visible_from_above(&solid).into_iter();
    triangles.retain(|triangle| {
        let seen = seen_past_all.next();
        if is_see_through(triangle) {
            seen.unwrap_or(true)
        } else {
            seen_past_solid.next().unwrap_or(true)
        }
    });
}

pub fn compile_stud_meshes<L: Library>(
    library: &L,
    names: &[String],
    allowlist: &[String],
) -> Result<StudMeshes, CompileError> {
    let options = CompileOptions {
        unofficial_allowlist: allowlist.to_vec(),
        ..CompileOptions::default()
    };
    StudMeshes::compile(names, |name| {
        compile_part(library, name, &options).map(|part| part.mesh)
    })
}

pub fn compile_part<L: Library>(
    library: &L,
    reference: &str,
    options: &CompileOptions,
) -> Result<CompiledPart, CompileError> {
    let mut flattener = match options.lod {
        Lod::Standard => {
            Flattener::new(library, options.lod, &options.stud_primitives).exact_geometry()
        }
        Lod::Low | Lod::Far => {
            Flattener::new(library, options.lod, &options.stud_primitives).keeping_closed()
        }
    };
    let path =
        flattener
            .resolve(reference)
            .ok_or(CompileError::Flatten(FlattenError::Unresolved {
                reference: reference.to_string(),
                from: String::new(),
            }))?;
    let mut flattened = flattener.flatten(&path).map_err(CompileError::Flatten)?;
    unofficial_gate(&flattened, &options.unofficial_allowlist)?;
    refuse_malformed(flattener.malformed())?;
    let roundness = match options.rolling_mode {
        RollingMode::Skip => None,
        RollingMode::ReadBy(roundness) => Some(roundness),
        RollingMode::NoStudRing => return Err(CompileError::NoStudRing),
    };
    for triangle in &mut flattened.triangles {
        triangle.points = triangle.points.map(to_y_up);
    }
    let standard = match options.lod {
        Lod::Standard => None,
        Lod::Low | Lod::Far => Some(standard_geometry(library, &path, &options.stud_primitives)?),
    };
    let rolling = roundness.map(|roundness| match standard.as_ref() {
        Some(standard) => read_printed_rolling(&standard.triangles, &standard.exact, roundness),
        None => read_printed_rolling(&flattened.triangles, &flattened.exact, roundness),
    });
    if options.lod == Lod::Far {
        drop_hidden_from_above(&mut flattened.triangles, &options.see_through);
    }
    for edge in &mut flattened.hard_edges {
        *edge = edge.map(to_y_up);
    }
    let mesh = mesh::build(&flattened.triangles, &flattened.hard_edges);
    if let Some(bounds) = mesh.bounds() {
        let [min, max] = bounds.map(|corner| corner.map(f64::from));
        part_cover_fits([min, max]).map_err(|cells| CompileError::TooLarge {
            path: path.clone(),
            extent_ldu: [max[0] - min[0], max[2] - min[2]],
            cells,
        })?;
    }
    let technic = if options.technic.appear_in(&flattened.files) {
        technic_features(library, &path, &options.technic, &mesh)?
    } else {
        None
    };
    let studs: Vec<StudReference> = flattened
        .studs
        .iter()
        .map(|stud| StudReference {
            primitive: stud.primitive.clone(),
            color: stud.color,
            matrix: Affine {
                m: stud.matrix.ldraw_to_y_up().m.map(|v| v + 0.0),
            },
            file_order: stud.file_order,
        })
        .collect();
    let top_surface = match &standard {
        Some(standard) => read_top_surface(&standard.triangles, &standard.exact, &studs),
        None => read_top_surface(&flattened.triangles, &flattened.exact, &studs),
    };
    let studs_only_bounds = if studs_only(&mesh, &studs) {
        let mut primitives: Vec<String> = studs.iter().map(|stud| stud.primitive.clone()).collect();
        primitives.sort();
        primitives.dedup();
        let meshes = compile_stud_meshes(library, &primitives, &options.unofficial_allowlist)?;
        let bounds = studs_only_mesh(&meshes, &mesh, &studs)
            .map_err(|reference| {
                CompileError::Flatten(FlattenError::Unresolved {
                    reference,
                    from: path.clone(),
                })
            })?
            .and_then(|mesh| mesh.bounds());
        if let Some([min, max]) = bounds {
            let (min, max) = (min.map(f64::from), max.map(f64::from));
            part_cover_fits([min, max]).map_err(|cells| CompileError::TooLarge {
                path: path.clone(),
                extent_ldu: [max[0] - min[0], max[2] - min[2]],
                cells,
            })?;
        }
        bounds
    } else {
        None
    };
    Ok(CompiledPart {
        path,
        mesh,
        studs_only_bounds,
        studs,
        rounds: y_up_rounds(&flattened.rounds),
        flattened_files: flattened.files,
        technic,
        rolling,
        top_surface,
    })
}

fn technic_features<L: Library>(
    library: &L,
    path: &str,
    primitives: &TechnicPrimitives,
    mesh: &Mesh,
) -> Result<Option<TechnicPart>, CompileError> {
    let Some([min, max]) = mesh.bounds() else {
        return Ok(None);
    };
    let shape_reference = |reference: &str| primitives.shape_reference(reference);
    let mut flattened = Flattener::new(library, Lod::Standard, &[])
        .recording_spans(&shape_reference)
        .flatten(path)
        .map_err(CompileError::Flatten)?;
    for triangle in &mut flattened.triangles {
        triangle.points = triangle.points.map(to_y_up);
    }
    for span in &mut flattened.spans {
        span.matrix = span.matrix.ldraw_to_y_up();
    }
    let part = technic::analyze(
        &flattened.triangles,
        &flattened.spans,
        primitives,
        [min.map(f64::from), max.map(f64::from)],
    );
    Ok((!part.is_empty()).then_some(part))
}

pub(crate) fn studs_only(mesh: &Mesh, studs: &[StudReference]) -> bool {
    mesh.triangle_count() == 0 && !studs.is_empty()
}

pub(crate) fn studs_only_mesh(
    meshes: &StudMeshes,
    body: &Mesh,
    studs: &[StudReference],
) -> Result<Option<Mesh>, String> {
    if !studs_only(body, studs) {
        return Ok(None);
    }
    let mut triangles = Vec::new();
    for stud in studs {
        let mesh = meshes
            .mesh(&stud.primitive)
            .ok_or_else(|| stud.primitive.clone())?;
        let mirrored = stud.matrix.determinant() < 0.0;
        for group in &mesh.groups {
            let color = if group.color == INHERIT_COLOR {
                stud.color
            } else {
                group.color
            };
            for corners in group.indices.as_chunks::<3>().0 {
                let mut points = corners.map(|index| {
                    let k = index as usize * 3;
                    stud.matrix.apply([
                        f64::from(mesh.positions[k]),
                        f64::from(mesh.positions[k + 1]),
                        f64::from(mesh.positions[k + 2]),
                    ])
                });
                if mirrored {
                    points.swap(1, 2);
                }
                triangles.push(Triangle {
                    color,
                    points,
                    double_sided: false,
                    unclipped: false,
                });
            }
        }
    }
    Ok(Some(mesh::build(&triangles, &[])))
}

impl CompiledPart {
    pub fn bounds(&self) -> Option<[[f32; 3]; 2]> {
        self.studs_only_bounds.or_else(|| self.mesh.bounds())
    }

    pub fn extras(&self) -> Value {
        let top = &self.flattened_files[0].header;
        let sources: Vec<Value> = self
            .flattened_files
            .iter()
            .map(|f| {
                json!({
                    "path": f.path,
                    "author": f.header.author,
                    "license": f.header.license,
                })
            })
            .collect();
        let studs: Vec<Value> = self
            .studs
            .iter()
            .map(|s| json!({ "primitive": s.primitive, "color": s.color, "matrix": s.matrix.m }))
            .collect();
        let [min, max] = self.bounds().unwrap_or([[0.0; 3]; 2]);
        let mut extras = json!({
            "unit": "LDU",
            "upAxis": "+Y",
            "ldraw": {
                "file": self.path,
                "name": top.name,
                "title": top.shown_title(&self.path),
                "author": top.author,
                "license": top.license,
                "ldrawOrg": top.ldraw_org,
                "note": MODIFIED_NOTE,
            },
            "sources": sources,
            "studs": studs,
            "bounds": { "min": min, "max": max },
        });
        if let Some(technic) = &self.technic {
            extras["technic"] = technic.to_json();
        }
        if let Some(rolling) = &self.rolling {
            extras["rolling"] = rolling.to_json();
            let wheelsets = wheelsets(&rolling.surfaces);
            if !wheelsets.is_empty() {
                extras["rolling"]["wheelsets"] =
                    wheelsets.iter().map(WheelsetProfile::to_json).collect();
            }
        }
        if let Some(top_surface) = &self.top_surface {
            extras["topSurface"] = top_surface.to_json();
        }
        extras
    }

    pub fn rolling_diagnostics(&self) -> Vec<Value> {
        self.rolling
            .as_ref()
            .map(PartRolling::diagnostics)
            .unwrap_or_default()
    }

    pub fn to_glb(&self) -> Vec<u8> {
        glb::write(&self.path, &self.mesh, self.extras())
    }
}
