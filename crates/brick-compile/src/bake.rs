use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use brick_outcome::{Code, Reason, CORE};

use crate::file_reasons::OFF_GRID;
use brick_ldraw::colors::ColourTable;

use crate::compile::{
    compile_part, studs_only, studs_only_mesh, CompileError, CompileOptions, CompiledPart,
    RollingMode,
};

use crate::glyph::{Glyph, GlyphBaker, GlyphError, GlyphInstance, StudMeshes};
use crate::record::{BakeRecord, RecordError};
use crate::vehicle::{
    detect_vehicles, KnownParts, PartFace, PartSurface, RailHeadBand, RunningGear, Vehicle,
    VehicleError,
};
use brick_connect::ShapeError;
use brick_extract::technic::TechnicPrimitives;
use brick_ldraw::flatten::StudReference;
use brick_ldraw::ldraw::normalize_reference;
use brick_ldraw::library::{Library, Lod};
use brick_ldraw::model::{FileColour, ModelInstance};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenths;
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};
use brick_solid::cover::{
    inscribed_radius, model_cover_resting_on, AxisSpan, CellLattice, CellsTooLarge, CoverInstance,
    CoverModel, CoverShard, ModelCover, ModelTooLarge, Opacity, PartSolid, ProbeCache, StudField,
    MAX_COLUMN_PLATES,
};
use brick_solid::lattice::{
    origin_frame, seat_offset, standing_offset_off_whole_ldu, AxisPose, LatticeError,
    LatticeInstance, LatticeReceptor, ModelLattice, StudPhases,
};
use brick_solid::mesh::Mesh;
use brick_solid::seat::{seat_by, Seating};
use brick_solid::stud_fit::StudShape;
use brick_solid::stud_fit::{ReceptorSeats, StudFit};
use brick_solid::top_surface::TopSurface;
use brick_solid::voxel::{voxelize, VoxelError, VoxelGrid, VoxelPart};

pub const BAKE_FAILED: Code = Code::new(CORE, "bake-failed");

#[derive(Clone, Debug, PartialEq)]
pub enum BakeError {
    Compile(CompileError),
    StudPrimitiveEmpty {
        name: String,
    },
    StudPrimitiveWithoutWall {
        name: String,
    },
    StudSection(ShapeError),
    StudCount {
        part: String,
        standard: usize,
        shape: usize,
    },
    Voxel(VoxelError),
    Cover {
        cells: CellsTooLarge,
        x: Box<PartSpan>,
        z: Box<PartSpan>,
    },
    CoverPlates {
        y: Box<PartSpan>,
    },
    Record {
        part: String,
        error: RecordError,
    },
    Recorded {
        part: String,
    },
    Lattice(LatticeError),
    Glyph(GlyphError),
}

#[derive(Clone, Debug, PartialEq)]
pub struct PartSpan {
    pub from: String,
    pub to: String,
    pub ldu: f64,
}

impl PartSpan {
    fn of(drawn: &[ModelInstance], span: AxisSpan) -> Box<Self> {
        let part = |i: usize| drawn.get(i).map_or_else(String::new, |d| d.part.clone());
        Box::new(PartSpan {
            from: part(span.from),
            to: part(span.to),
            ldu: span.ldu,
        })
    }
}

impl std::fmt::Display for PartSpan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} LDU from {} to {}", self.ldu, self.from, self.to)
    }
}

pub type RecordShelf = HashMap<String, Arc<BakeRecord>>;

pub fn known_parts(records: &RecordShelf) -> KnownParts {
    let mut known = KnownParts::default();
    for (reference, record) in records {
        known.bounds.insert(reference.clone(), record.whole_bounds);
        if let Some(surfaces) = &record.rolling {
            known.rolling.insert(reference.clone(), surfaces.clone());
        }
    }
    known
}

enum PartSource {
    Compiled(Box<CompiledPart>),
    Recorded(Arc<BakeRecord>),
}

impl PartSource {
    fn mesh(&self) -> &Mesh {
        match self {
            PartSource::Compiled(part) => &part.mesh,
            PartSource::Recorded(record) => &record.mesh,
        }
    }

    fn studs(&self) -> &[StudReference] {
        match self {
            PartSource::Compiled(part) => &part.studs,
            PartSource::Recorded(record) => &record.studs,
        }
    }
}

impl BakeError {
    pub fn reason(&self) -> Reason {
        let code = match self {
            BakeError::Voxel(_) => OFF_GRID,
            _ => BAKE_FAILED,
        };
        Reason::new(code)
    }
}

impl std::fmt::Display for BakeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BakeError::Compile(error) => write!(f, "{error}"),
            BakeError::StudPrimitiveEmpty { name } => {
                write!(f, "stud primitive {name} has no geometry")
            }
            BakeError::StudPrimitiveWithoutWall { name } => {
                write!(f, "stud primitive {name} has no upright outer wall")
            }
            BakeError::StudSection(error) => {
                write!(f, "the measured stud has no snap section: {error}")
            }
            BakeError::StudCount {
                part,
                standard,
                shape,
            } => write!(
                f,
                "{part} has {standard} studs at the standard LOD but {shape} in this bundle"
            ),
            BakeError::Voxel(error) => write!(f, "{error}"),
            BakeError::Cover { cells, x, z } => write!(
                f,
                "the drawn parts span {x} along x and {z} along z, and {cells}"
            ),
            BakeError::CoverPlates { y } => write!(
                f,
                "the drawn parts span {y} in height, and a stud cover is at most {MAX_COLUMN_PLATES} plates tall"
            ),
            BakeError::Record { part, error } => write!(f, "{part}: {error}"),
            BakeError::Recorded { part } => {
                write!(
                    f,
                    "{part} came from a bake record, so it has no compiled sources"
                )
            }
            BakeError::Lattice(error) => write!(f, "{error}"),
            BakeError::Glyph(error) => write!(f, "{error}"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum VehiclesError {
    Surfaces(BakeError),
    Detection(VehicleError),
}

impl std::fmt::Display for VehiclesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VehiclesError::Surfaces(error) => write!(f, "vehicle surfaces: {error}"),
            VehiclesError::Detection(error) => error.fmt(f),
        }
    }
}

impl From<BakeError> for VehiclesError {
    fn from(error: BakeError) -> Self {
        VehiclesError::Surfaces(error)
    }
}

impl From<VehicleError> for VehiclesError {
    fn from(error: VehicleError) -> Self {
        VehiclesError::Detection(error)
    }
}

impl From<CompileError> for BakeError {
    fn from(error: CompileError) -> Self {
        BakeError::Compile(error)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LatticeShape {
    pub studs: Vec<AxisPose>,
    pub receptors: Vec<LatticeReceptor>,
    pub bounds: [Vec3; 2],
}

impl LatticeShape {
    pub fn of(part: &CompiledPart) -> Self {
        let mut shape = LatticeShape::of_parts(&part.mesh, &part.studs);
        if let Some(bounds) = part.studs_only_bounds {
            shape.bounds = bounds.map(|corner| corner.map(f64::from));
        }
        shape
    }

    fn of_parts(mesh: &Mesh, studs: &[StudReference]) -> Self {
        LatticeShape {
            studs: studs
                .iter()
                .map(|stud| AxisPose::of(&stud.matrix))
                .collect(),
            receptors: Vec::new(),
            bounds: mesh
                .bounds()
                .unwrap_or([[0.0; 3]; 2])
                .map(|corner| corner.map(f64::from)),
        }
    }

    pub fn with_receptors(self, receptors: Vec<LatticeReceptor>) -> Self {
        LatticeShape { receptors, ..self }
    }
}

struct PartReceptors {
    voting: Vec<AxisPose>,
    seating: Vec<AxisPose>,
}

pub struct ModelBaker<'a, L: Library> {
    library: &'a L,
    options: CompileOptions,
    stud_meshes: StudMeshes,
    stud_shape: StudShape,
    stud_fit: StudFit,
    colours: ColourTable,
    opacity: Opacity,
    index: HashMap<String, usize>,
    records: Option<&'a RecordShelf>,
    sources: Vec<PartSource>,
    solids: Vec<PartSolid>,
    studs: Vec<Vec<Affine>>,
    probes: ProbeCache,
    table_depth: f64,
}

pub struct KeptPart<'a> {
    pub mesh: &'a Mesh,
    pub studs: &'a [StudReference],
    pub top_surface: Option<Option<&'a TopSurface>>,
}

pub struct KeptParts {
    options: CompileOptions,
    stud_meshes: StudMeshes,
    stud_shape: StudShape,
    stud_fit: StudFit,
    colours: ColourTable,
    opacity: Opacity,
    index: HashMap<String, usize>,
    sources: Vec<PartSource>,
    solids: Vec<PartSolid>,
    studs: Vec<Vec<Affine>>,
    probes: ProbeCache,
    table_depth: f64,
}

impl KeptParts {
    pub fn part_count(&self) -> usize {
        self.sources.len()
    }

    pub fn built(&self, reference: &str) -> Option<KeptPart<'_>> {
        let slot = *self
            .index
            .get(reference)
            .or_else(|| self.index.get(&normalize_reference(reference)))?;
        let source = self.sources.get(slot)?;
        Some(KeptPart {
            mesh: source.mesh(),
            studs: source.studs(),
            top_surface: match source {
                PartSource::Compiled(part) => Some(part.top_surface.as_ref()),
                PartSource::Recorded(_) => None,
            },
        })
    }

    pub fn measures(&self, stud_primitives: &[String], unofficial_allowlist: &[String]) -> bool {
        self.options.stud_primitives == stud_primitives
            && self.options.unofficial_allowlist == unofficial_allowlist
    }

    pub fn serves(
        &self,
        stud_primitives: &[String],
        unofficial_allowlist: &[String],
        colours: &ColourTable,
        table_depth: f64,
    ) -> bool {
        self.options.stud_primitives == stud_primitives
            && self.options.unofficial_allowlist == unofficial_allowlist
            && &self.colours == colours
            && self.table_depth.to_bits() == table_depth.to_bits()
    }
}

impl<'a, L: Library> ModelBaker<'a, L> {
    pub fn new(
        library: &'a L,
        stud_primitives: Vec<String>,
        unofficial_allowlist: Vec<String>,
        colours: ColourTable,
        table_depth: f64,
    ) -> Result<Self, BakeError> {
        let options = CompileOptions {
            lod: Lod::Standard,
            rolling_mode: RollingMode::Skip,
            stud_primitives,
            unofficial_allowlist,
            technic: TechnicPrimitives::default(),
        };
        let stud_meshes = StudMeshes::compile(
            library,
            &options.stud_primitives,
            &options.unofficial_allowlist,
        )?;
        let stud_shape = measured_stud_shape(&stud_meshes, &options.stud_primitives)?;
        let stud_fit = StudFit::measured(&stud_shape).map_err(BakeError::StudSection)?;
        Ok(ModelBaker {
            library,
            stud_meshes,
            stud_shape,
            stud_fit,
            opacity: Opacity::new(colours.translucent_codes()),
            colours,
            options,
            index: HashMap::new(),
            records: None,
            sources: Vec::new(),
            solids: Vec::new(),
            studs: Vec::new(),
            probes: ProbeCache::default(),
            table_depth,
        })
    }

    pub fn with_records(mut self, records: &'a RecordShelf) -> Self {
        self.records = Some(records);
        self
    }

    pub fn resume(library: &'a L, kept: KeptParts) -> Self {
        let KeptParts {
            options,
            stud_meshes,
            stud_shape,
            stud_fit,
            colours,
            opacity,
            index,
            sources,
            solids,
            studs,
            probes,
            table_depth,
        } = kept;
        ModelBaker {
            library,
            options,
            stud_meshes,
            stud_shape,
            stud_fit,
            colours,
            opacity,
            index,
            records: None,
            sources,
            solids,
            studs,
            probes,
            table_depth,
        }
    }

    pub fn keep(self) -> KeptParts {
        let ModelBaker {
            options,
            stud_meshes,
            stud_shape,
            stud_fit,
            colours,
            opacity,
            index,
            sources,
            solids,
            studs,
            probes,
            table_depth,
            ..
        } = self;
        KeptParts {
            options,
            stud_meshes,
            stud_shape,
            stud_fit,
            colours,
            opacity,
            index,
            sources,
            solids,
            studs,
            probes,
            table_depth,
        }
    }

    fn slot(&mut self, reference: &str) -> Result<usize, BakeError> {
        if let Some(&slot) = self.index.get(reference) {
            return Ok(slot);
        }
        let (source, solid) = match self.records.and_then(|shelf| shelf.get(reference)) {
            Some(record) => {
                let solid = record.part_solid().map_err(|error| BakeError::Record {
                    part: reference.to_string(),
                    error,
                })?;
                (PartSource::Recorded(Arc::clone(record)), solid)
            }
            None => {
                let compiled = compile_part(self.library, reference, &self.options)?;
                let solid = PartSolid::from_mesh(&compiled.mesh).with_rounds(&compiled.rounds);
                (PartSource::Compiled(Box::new(compiled)), solid)
            }
        };
        let expanded = studs_only_mesh(&self.stud_meshes, source.mesh(), source.studs())
            .map_err(|name| BakeError::StudPrimitiveEmpty { name })?;
        let solid = match expanded {
            Some(mesh) => PartSolid::from_mesh(&mesh),
            None => solid,
        };
        self.solids.push(solid);
        self.studs
            .push(source.studs().iter().map(|stud| stud.matrix).collect());
        self.sources.push(source);
        let slot = self.sources.len() - 1;
        self.index.insert(reference.to_string(), slot);
        Ok(slot)
    }

    fn slots(&mut self, drawn: &[ModelInstance]) -> Result<Vec<usize>, BakeError> {
        drawn
            .iter()
            .map(|instance| self.slot(&instance.part))
            .collect()
    }

    pub fn standard_part(&mut self, reference: &str) -> Result<&CompiledPart, BakeError> {
        let slot = self.slot(reference)?;
        match &self.sources[slot] {
            PartSource::Compiled(part) => Ok(part),
            PartSource::Recorded(_) => Err(BakeError::Recorded {
                part: reference.to_string(),
            }),
        }
    }

    pub fn recorded_parts(&self) -> usize {
        self.sources
            .iter()
            .filter(|source| matches!(source, PartSource::Recorded(_)))
            .count()
    }

    pub fn lattice_shape(&mut self, reference: &str) -> Result<LatticeShape, BakeError> {
        let slot = self.slot(reference)?;
        let source = &self.sources[slot];
        let mut shape = LatticeShape::of_parts(source.mesh(), source.studs());
        if studs_only(source.mesh(), source.studs()) {
            shape.bounds = self.solids[slot].bounds();
        }
        Ok(shape)
    }

    pub fn lattice(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
    ) -> Result<Option<ModelLattice>, BakeError> {
        match self.seating(drawn, shapes)?.lattice {
            Ok(lattice) => Ok(Some(lattice)),
            Err(LatticeError::NoIntegerPhase) => Ok(None),
            Err(error) => Err(BakeError::Lattice(error)),
        }
    }

    pub fn seated<'d>(
        &mut self,
        drawn: &'d [ModelInstance],
        shapes: &[&LatticeShape],
    ) -> Result<SeatedModel<'d>, BakeError> {
        let seating = self.seating_by(drawn, shapes, StudPhases::Exact)?;
        let unmoved = |seating| SeatedModel {
            instances: Cow::Borrowed(drawn),
            seating,
        };
        let voting: Vec<Vec<AxisPose>> = shapes
            .iter()
            .map(|shape| {
                shape
                    .receptors
                    .iter()
                    .map(|receptor| receptor.pose)
                    .collect()
            })
            .collect();
        let voters: Vec<LatticeInstance> = drawn
            .iter()
            .zip(shapes)
            .zip(&voting)
            .map(|((instance, shape), receptors)| LatticeInstance {
                matrix: &instance.matrix,
                studs: &shape.studs,
                receptors,
                bounds_min: shape.bounds[0],
                bounds_max: shape.bounds[1],
            })
            .collect();
        let offset = if seating.lattice.is_ok() {
            standing_offset_off_whole_ldu(&voters)
        } else {
            seat_offset(&voters)
        };
        let Some(offset) = offset else {
            return Ok(unmoved(seating));
        };
        let moved = translated(drawn, offset);
        let mut reseated = self.seating_by(&moved, shapes, StudPhases::Identified)?;
        match &mut reseated.lattice {
            Ok(lattice) => {
                lattice.seat_offset = offset;
                Ok(SeatedModel {
                    instances: Cow::Owned(moved),
                    seating: reseated,
                })
            }
            Err(_) => Ok(unmoved(seating)),
        }
    }

    pub fn framed_by_origin<'d>(
        &mut self,
        drawn: &'d [ModelInstance],
        shapes: &[&LatticeShape],
    ) -> Result<SeatedModel<'d>, BakeError> {
        self.slots(drawn)?;
        let instances: Vec<LatticeInstance> = drawn
            .iter()
            .zip(shapes)
            .map(|(instance, &shape)| LatticeInstance {
                matrix: &instance.matrix,
                studs: &shape.studs,
                receptors: &[],
                bounds_min: shape.bounds[0],
                bounds_max: shape.bounds[1],
            })
            .collect();
        Ok(SeatedModel {
            instances: Cow::Borrowed(drawn),
            seating: Seating {
                lattice: origin_frame(&instances),
                refused: Vec::new(),
            },
        })
    }

    pub fn seating(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
    ) -> Result<Seating, BakeError> {
        self.seating_by(drawn, shapes, StudPhases::Exact)
    }

    fn seating_by(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
        phases: StudPhases,
    ) -> Result<Seating, BakeError> {
        let slots = self.slots(drawn)?;
        let mut receptors: HashMap<*const LatticeShape, PartReceptors> = HashMap::new();
        for &shape in shapes {
            receptors
                .entry(std::ptr::from_ref(shape))
                .or_insert_with(|| PartReceptors {
                    voting: shape
                        .receptors
                        .iter()
                        .map(|receptor| receptor.pose)
                        .collect(),
                    seating: self.stud_fit.seated(&shape.receptors),
                });
        }
        let of = |shape: &LatticeShape| &receptors[&std::ptr::from_ref(shape)];
        let lattice_instances: Vec<LatticeInstance> = drawn
            .iter()
            .zip(shapes)
            .map(|(instance, &shape)| LatticeInstance {
                matrix: &instance.matrix,
                studs: &shape.studs,
                receptors: &of(shape).voting,
                bounds_min: shape.bounds[0],
                bounds_max: shape.bounds[1],
            })
            .collect();
        let seating_instances: Vec<LatticeInstance> = lattice_instances
            .iter()
            .zip(shapes)
            .map(|(instance, &shape)| LatticeInstance {
                receptors: &of(shape).seating,
                ..instance.clone()
            })
            .collect();
        let cover_instances: Vec<CoverInstance> = drawn
            .iter()
            .zip(&slots)
            .map(|(instance, &slot)| CoverInstance {
                matrix: &instance.matrix,
                color: instance.color,
                part: slot,
                studs: &self.studs[slot],
            })
            .collect();
        let seats = ReceptorSeats::of(&seating_instances);
        let field = StudField::new(&cover_instances, &self.solids, self.stud_shape, &seats);
        Ok(seat_by(&lattice_instances, phases, &field))
    }

    pub fn stud_total(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
    ) -> Result<usize, BakeError> {
        let mut total = 0;
        for (instance, shape) in drawn.iter().zip(shapes) {
            let slot = self.slot(&instance.part)?;
            let standard = self.studs[slot].len();
            if standard != shape.studs.len() {
                return Err(BakeError::StudCount {
                    part: instance.part.clone(),
                    standard,
                    shape: shape.studs.len(),
                });
            }
            total += standard;
        }
        Ok(total)
    }

    pub fn cover(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
        lattice: Option<&ModelLattice>,
        shard: CoverShard,
    ) -> Result<ModelCover, BakeError> {
        self.cover_resting_on(drawn, shapes, lattice, None, shard)
    }

    fn underside_receptors(
        &self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
    ) -> ReceptorSeats {
        let seating: Vec<Vec<AxisPose>> = shapes
            .iter()
            .map(|shape| self.stud_fit.seated(&shape.receptors))
            .collect();
        let instances: Vec<LatticeInstance> = drawn
            .iter()
            .zip(shapes)
            .zip(&seating)
            .map(|((instance, shape), receptors)| LatticeInstance {
                matrix: &instance.matrix,
                studs: &shape.studs,
                receptors,
                bounds_min: shape.bounds[0],
                bounds_max: shape.bounds[1],
            })
            .collect();
        ReceptorSeats::of(&instances)
    }

    fn own_seating(
        &mut self,
        drawn: &[ModelInstance],
        frame: &ModelLattice,
    ) -> Option<(f64, bool)> {
        let shapes = drawn
            .iter()
            .map(|instance| self.lattice_shape(&instance.part))
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        let refs: Vec<&LatticeShape> = shapes.iter().collect();
        let seated = self.seated(drawn, &refs).ok()?;
        seated
            .seating
            .lattice
            .ok()
            .filter(|lattice| !lattice.framed)
            .filter(|lattice| on_frame_plates(lattice.phase_layer_y, frame.phase_layer_y))
            .map(|lattice| (lattice.phase_layer_y, lattice.seats_at_underside))
    }

    pub fn underside(&mut self, drawn: &[ModelInstance]) -> Result<f64, BakeError> {
        let slots = self.slots(drawn)?;
        Ok(drawn
            .iter()
            .zip(&slots)
            .map(|(instance, &slot)| self.solids[slot].lowest_y(&instance.matrix))
            .fold(f64::INFINITY, f64::min))
    }

    pub fn cover_resting_on(
        &mut self,
        drawn: &[ModelInstance],
        shapes: &[&LatticeShape],
        lattice: Option<&ModelLattice>,
        underside: Option<f64>,
        shard: CoverShard,
    ) -> Result<ModelCover, BakeError> {
        let own = lattice
            .filter(|lattice| lattice.framed)
            .and_then(|frame| self.own_seating(drawn, frame));
        let slots = self.slots(drawn)?;
        let receptors = lattice.map(|_| self.underside_receptors(drawn, shapes));
        let instances: Vec<CoverInstance> = drawn
            .iter()
            .zip(&slots)
            .map(|(instance, &slot)| CoverInstance {
                matrix: &instance.matrix,
                color: instance.color,
                part: slot,
                studs: &self.studs[slot],
            })
            .collect();
        let model = CoverModel {
            instances: &instances,
            solids: &self.solids,
            opacity: &self.opacity,
            stud: self.stud_shape,
            receptors: receptors.as_ref(),
        };
        model_cover_resting_on(
            &model,
            lattice.map(|lattice| CellLattice {
                phase: lattice.phase,
                layer_y: own.map_or(lattice.phase_layer_y, |own| own.0),
                framed: lattice.framed,
                base_studs: lattice.base_studs,
                seats_at_underside: own.map_or(lattice.seats_at_underside, |own| own.1),
                own_floor: own.is_some(),
            }),
            underside,
            shard,
            self.table_depth,
            &mut self.probes,
        )
        .map_err(|refused| match refused {
            ModelTooLarge::Cells { cells, x, z } => BakeError::Cover {
                cells,
                x: PartSpan::of(drawn, x),
                z: PartSpan::of(drawn, z),
            },
            ModelTooLarge::Plates { y } => BakeError::CoverPlates {
                y: PartSpan::of(drawn, y),
            },
        })
    }

    pub fn vehicles(
        &mut self,
        drawn: &[ModelInstance],
        faces: &[&[PartFace]],
        rails: &[RailHeadBand],
    ) -> Result<Vec<Vehicle>, VehiclesError> {
        self.reported_vehicles(drawn, faces, rails)
            .map(|(vehicles, _)| vehicles)
    }

    pub fn reported_vehicles(
        &mut self,
        drawn: &[ModelInstance],
        faces: &[&[PartFace]],
        rails: &[RailHeadBand],
    ) -> Result<(Vec<Vehicle>, Option<String>), VehiclesError> {
        self.read_running(drawn, faces, rails, None)
    }

    pub fn read_running(
        &mut self,
        drawn: &[ModelInstance],
        faces: &[&[PartFace]],
        rails: &[RailHeadBand],
        saved: Option<&mut Option<(Vec<Vehicle>, Option<String>)>>,
    ) -> Result<(Vec<Vehicle>, Option<String>), VehiclesError> {
        let slots = self.slots(drawn)?;
        let mut stud_solids: HashMap<&str, PartSolid> = HashMap::new();
        for name in &self.options.stud_primitives {
            let mesh = self
                .stud_meshes
                .mesh(name)
                .ok_or_else(|| BakeError::StudPrimitiveEmpty { name: name.clone() })?;
            stud_solids.insert(name, PartSolid::from_mesh(mesh));
        }
        let surfaces = (0..self.sources.len())
            .map(|slot| {
                let studs = self.sources[slot]
                    .studs()
                    .iter()
                    .map(|stud| {
                        stud_solids
                            .get(stud.primitive.as_str())
                            .map(|solid| (solid, &stud.matrix))
                            .ok_or_else(|| BakeError::StudPrimitiveEmpty {
                                name: stud.primitive.clone(),
                            })
                    })
                    .collect::<Result<_, _>>()?;
                Ok(PartSurface {
                    body: &self.solids[slot],
                    studs,
                })
            })
            .collect::<Result<Vec<_>, BakeError>>()?;
        let placed: Vec<&PartSurface> = slots.iter().map(|&slot| &surfaces[slot]).collect();
        let gear = RunningGear {
            rails,
            stud_primitives: &self.options.stud_primitives,
        };
        let known = self.records.map(known_parts).unwrap_or_default();
        let retry = saved.as_ref().map(|_| known.clone());
        let strict = detect_vehicles(self.library, drawn, faces, &placed, gear, known);
        if let (Some(saved), Some(retry)) = (saved, retry) {
            *saved = crate::vehicle::detect_saved_vehicles(
                self.library,
                drawn,
                faces,
                &placed,
                gear,
                retry,
                &strict,
            );
        }
        Ok(strict?)
    }

    pub fn glyph(
        &mut self,
        drawn: &[ModelInstance],
        file_colours: &[FileColour],
    ) -> Result<Glyph, BakeError> {
        let slots = self.slots(drawn)?;
        let instances: Vec<GlyphInstance> = drawn
            .iter()
            .zip(&slots)
            .map(|(instance, &slot)| GlyphInstance {
                mesh: self.sources[slot].mesh(),
                studs: self.sources[slot].studs(),
                color: instance.color,
                matrix: &instance.matrix,
            })
            .collect();
        GlyphBaker::new(
            &self.stud_meshes,
            &self.colours.with_file_colours(file_colours),
        )
        .model(&instances)
        .map_err(BakeError::Glyph)
    }

    pub fn part_glyph(&mut self, reference: &str) -> Result<Glyph, BakeError> {
        let slot = self.slot(reference)?;
        let source = &self.sources[slot];
        GlyphBaker::new(&self.stud_meshes, &self.colours)
            .part(source.mesh(), source.studs())
            .map_err(BakeError::Glyph)
    }

    pub fn voxels(
        &mut self,
        drawn: &[ModelInstance],
        lattice: Option<&ModelLattice>,
    ) -> Result<FarVoxels, BakeError> {
        let Some(lattice) = lattice else {
            return Ok(FarVoxels::Omitted(VoxelError::NoLattice));
        };
        let slots = self.slots(drawn)?;
        let parts: Vec<VoxelPart> = drawn
            .iter()
            .zip(&slots)
            .map(|(instance, &slot)| VoxelPart {
                mesh: self.sources[slot].mesh(),
                color: instance.color,
                matrix: &instance.matrix,
            })
            .collect();
        match voxelize(&parts, lattice, &self.colours.translucent_codes()) {
            Ok(grid) => Ok(FarVoxels::Grid(grid)),
            Err(reason @ VoxelError::FractionalPhaseLayer(_)) => Ok(FarVoxels::Omitted(reason)),
            Err(error) => Err(BakeError::Voxel(error)),
        }
    }
}

pub struct SeatedModel<'d> {
    pub instances: Cow<'d, [ModelInstance]>,
    pub seating: Seating,
}

pub fn translated(drawn: &[ModelInstance], offset: [f64; 2]) -> Vec<ModelInstance> {
    drawn
        .iter()
        .map(|instance| {
            let mut moved = instance.clone();
            moved.matrix.m[3] += offset[0];
            moved.matrix.m[11] += offset[1];
            moved
        })
        .collect()
}

const PLATE_SIXTEENTHS: i64 = (PLATE_LDU * SIXTEENTHS_PER_LDU) as i64;

fn on_frame_plates(own_layer_y: f64, frame_layer_y: f64) -> bool {
    match (sixteenths(own_layer_y), sixteenths(frame_layer_y)) {
        (Some(own), Some(frame)) => (own - frame).rem_euclid(PLATE_SIXTEENTHS) == 0,
        _ => false,
    }
}

#[derive(Debug)]
pub enum FarVoxels {
    Grid(VoxelGrid),
    Omitted(VoxelError),
}

fn measured_stud_shape(meshes: &StudMeshes, primitives: &[String]) -> Result<StudShape, BakeError> {
    let mut shape = StudShape {
        height: 0.0,
        radius: 0.0,
        inscribed_radius: f64::INFINITY,
    };
    for name in primitives {
        let mesh = meshes
            .mesh(name)
            .ok_or_else(|| BakeError::StudPrimitiveEmpty { name: name.clone() })?;
        let [min, max] = mesh
            .bounds()
            .ok_or_else(|| BakeError::StudPrimitiveEmpty { name: name.clone() })?;
        let inscribed = inscribed_radius(mesh)
            .ok_or_else(|| BakeError::StudPrimitiveWithoutWall { name: name.clone() })?;
        shape.height = shape.height.max(f64::from(max[1]));
        shape.radius = shape
            .radius
            .max(f64::from(max[0] - min[0]) / 2.0)
            .max(f64::from(max[2] - min[2]) / 2.0);
        shape.inscribed_radius = shape.inscribed_radius.min(inscribed);
    }
    Ok(shape)
}
