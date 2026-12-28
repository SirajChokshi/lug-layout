use std::cell::LazyCell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::f64::consts::SQRT_2;
use std::rc::Rc;

use serde_json::{json, Value};

use brick_geom::circle::{
    covers_circle as covers_exactly, half_turned, ArcSpan, Bearing, Direction,
};
use brick_ldraw::flatten::{Flattened, Flattener};
use brick_ldraw::ldraw::{ExactNumbers, LdrawFile, Line};
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_ldraw::pieces::{PieceMap, PieceNumbering};
use brick_ldraw::round::{
    aligned_axis, place, unit_round, PlacedRound, UnitRound, UnitShape, Unplaced,
};
use brick_math::affine::{Affine, Vec3};
use brick_math::exact::{Decimal, Exact, ExactAffine};
use brick_math::trig::{cos, sin};

use super::axle::{AxleFound, AxleMiss, AxleProbe};
use super::bore::{
    measured_interior, BoreSection, BoreShape, HoleMouth, Interior, InteriorEnd, InteriorMiss,
};
use super::covered::lies_inside;
use super::faceted::{faceted_rounds, FacetedRound};
use super::meta::{parse_metas, Meta};
use super::primitive::{HoleEnd, HolePair, InnerEnd, PrimitiveTable, SplitHole};
use super::profile::Profile;
use super::solid::{plan_axes, Probe, RoundShape, RoundSurface, Slab, Solid, HALF_GRID_LDU};
use super::technic::is_circular_primitive;
use super::{finished, Issue};
use brick_connect::NO_PIECE;
use brick_connect::{
    joined_pieces, Caps, Connector, FaceSection, Gender, MatingFace, Scaling, Section,
    SectionShape, Shape, Source, Status, AXLE, ROUND, SQUARE,
};
use brick_math::identify::{
    decimal_sixteenths, identified, identifies, sixteenth, sixteenths, IDENTIFY_LDU,
};
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};

const MAX_DEPTH: usize = 64;
const KEY_STEPS: f64 = 1.0 / IDENTIFY_LDU;
const LATTICE_STEPS: [[f64; 2]; 8] = [
    [HALF_GRID_LDU, 0.0],
    [-HALF_GRID_LDU, 0.0],
    [0.0, HALF_GRID_LDU],
    [0.0, -HALF_GRID_LDU],
    [HALF_GRID_LDU, HALF_GRID_LDU],
    [HALF_GRID_LDU, -HALF_GRID_LDU],
    [-HALF_GRID_LDU, HALF_GRID_LDU],
    [-HALF_GRID_LDU, -HALF_GRID_LDU],
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Uninferred {
    UnidentifiedSize { size: f64, length: f64 },
    UnidentifiedOrigin,
    LooseCavity { clearance: f64 },
    SlidingCavity,
    OffCentreCavity { offset: f64 },
    EntranceInsideCavity,
    SleeveOfReceptor,
    UnpairedThroughCavity { radius: f64 },
    MergedIntoRejectedProbe { survivor: Vec3 },
    TiltedRound { radius: f64 },
    UnknownFacing { radius: f64 },
    OpenArc { radius: f64 },
    Unflattened,
    Oversized { squares: f64 },
    SlabBoundaryWithoutExactPlane { distance: f64 },
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inference {
    pub connectors: Vec<Connector>,
    pub off_lattice: Vec<Connector>,
    pub issues: Vec<Issue>,
}

const SHAPE_CODES: [(SectionShape, &str); 5] = [
    (SectionShape::Round, "R"),
    (SectionShape::Axle, "A"),
    (SectionShape::Square, "S"),
    (SectionShape::FlexibleEnd, "_L"),
    (SectionShape::FlexibleStart, "L_"),
];
const GENDER_CODES: [(Gender, &str); 2] = [(Gender::Male, "M"), (Gender::Female, "F")];

fn shape_code(shape: SectionShape) -> &'static str {
    SHAPE_CODES
        .iter()
        .find_map(|&(s, code)| (s == shape).then_some(code))
        .unwrap_or_default()
}

fn shape_of(code: &str) -> Option<SectionShape> {
    SHAPE_CODES
        .iter()
        .find_map(|&(shape, c)| (c == code).then_some(shape))
}

fn gender_code(gender: Gender) -> &'static str {
    GENDER_CODES
        .iter()
        .find_map(|&(g, code)| (g == gender).then_some(code))
        .unwrap_or_default()
}

fn gender_of(code: &str) -> Option<Gender> {
    GENDER_CODES
        .iter()
        .find_map(|&(gender, c)| (c == code).then_some(gender))
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SectionVocabulary {
    sizes: Vec<(Gender, SectionShape, f64)>,
    lengths: Vec<(SectionShape, f64)>,
}

impl SectionVocabulary {
    pub fn from_metas<'t>(texts: impl IntoIterator<Item = &'t str>) -> Self {
        let mut sizes = Vec::new();
        let mut lengths = Vec::new();
        for text in texts {
            for parsed in parse_metas(text).into_iter().flatten() {
                let Meta::Snap(connector) = parsed.meta else {
                    continue;
                };
                match connector.shape {
                    Shape::Cylinder {
                        gender, sections, ..
                    } => {
                        for section in sections {
                            sizes.push((gender, section.shape, section.radius));
                            lengths.push((section.shape, section.length));
                        }
                    }
                    Shape::Clip { radius, length, .. } => {
                        sizes.push((Gender::Female, SectionShape::Round, radius));
                        lengths.push((SectionShape::Round, length));
                    }
                    Shape::Finger { .. } | Shape::Generic { .. } => {}
                }
            }
        }
        Self::sorted(sizes, lengths)
    }

    fn sorted(
        mut sizes: Vec<(Gender, SectionShape, f64)>,
        mut lengths: Vec<(SectionShape, f64)>,
    ) -> Self {
        brick_math::sort_by(&mut sizes, |a, b| {
            (a.0, a.1).cmp(&(b.0, b.1)).then(a.2.total_cmp(&b.2))
        });
        sizes.dedup();
        brick_math::sort_by(&mut lengths, |a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
        lengths.dedup();
        SectionVocabulary { sizes, lengths }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "sizes": self
                .sizes
                .iter()
                .map(|&(gender, shape, size)| json!({
                    "gender": gender_code(gender),
                    "shape": shape_code(shape),
                    "size": size,
                }))
                .collect::<Vec<_>>(),
            "lengths": self
                .lengths
                .iter()
                .map(|&(shape, length)| json!({ "shape": shape_code(shape), "length": length }))
                .collect::<Vec<_>>(),
        })
    }

    pub fn from_json(value: &Value) -> Result<Self, String> {
        let entries = |key: &str| {
            value[key]
                .as_array()
                .ok_or(format!("a section vocabulary needs a {key} array"))
        };
        let number = |entry: &Value, key: &str| {
            entry[key]
                .as_f64()
                .ok_or(format!("vocabulary entry {entry} needs a numeric {key}"))
        };
        let shape = |entry: &Value| {
            entry["shape"]
                .as_str()
                .and_then(shape_of)
                .ok_or(format!("vocabulary entry {entry} names no section shape"))
        };
        let sizes = entries("sizes")?
            .iter()
            .map(|entry| {
                let gender = entry["gender"]
                    .as_str()
                    .and_then(gender_of)
                    .ok_or(format!("vocabulary entry {entry} names no gender"))?;
                Ok((gender, shape(entry)?, number(entry, "size")?))
            })
            .collect::<Result<Vec<_>, String>>()?;
        let lengths = entries("lengths")?
            .iter()
            .map(|entry| Ok((shape(entry)?, number(entry, "length")?)))
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Self::sorted(sizes, lengths))
    }

    fn unique(mut found: impl Iterator<Item = f64>) -> Option<f64> {
        let first = found.next()?;
        found.next().is_none().then_some(first)
    }

    pub fn sphere_size(&self, gender: Gender, measured: f64) -> Option<f64> {
        self.size(gender, SectionShape::Round, measured)
    }

    pub fn sphere_sizes(&self, gender: Gender) -> Vec<f64> {
        let mate = match gender {
            Gender::Male => Gender::Female,
            Gender::Female => Gender::Male,
        };
        let mut sizes: Vec<f64> = self
            .sizes
            .iter()
            .filter(|(g, s, _)| *g == mate && *s == SectionShape::Round)
            .map(|(_, _, v)| *v)
            .collect();
        sizes.dedup();
        sizes
    }

    fn size(&self, gender: Gender, shape: SectionShape, measured: f64) -> Option<f64> {
        let mate = match gender {
            Gender::Male => Gender::Female,
            Gender::Female => Gender::Male,
        };
        Self::unique(
            self.sizes
                .iter()
                .filter(|(g, s, v)| *g == mate && *s == shape && identifies(v - measured))
                .map(|(_, _, v)| *v),
        )
    }

    fn length(&self, shape: SectionShape, measured: f64) -> Option<f64> {
        sixteenth(measured).or_else(|| {
            Self::unique(
                self.lengths
                    .iter()
                    .filter(|(s, v)| *s == shape && identifies(v - measured))
                    .map(|(_, v)| *v),
            )
        })
    }
}

#[derive(Clone)]
struct RoundRef {
    primitive: Rc<str>,
    unit: Rc<UnitRound>,
    matrix: Affine,
    exact: Option<Rc<ExactAffine>>,
    inverted: bool,
    certified: bool,
    trail: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FacetedCopy {
    pub primitive: String,
    pub placement: Affine,
    pub piece: u16,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnWall {
    pub primitive: String,
    pub placement: Affine,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DrawnReceptor {
    pub receptor: Connector,
    pub clearance: f64,
    pub walls: Vec<DrawnWall>,
}

#[derive(Clone, Debug, PartialEq)]
struct Run {
    axis: usize,
    center: [f64; 2],
    exact_center: Direction,
    radius: f64,
    from: f64,
    to: f64,
    ends: Option<(Exact, Exact)>,
    facing: f64,
    pieces: Vec<u16>,
}

#[derive(Clone, Debug, PartialEq)]
struct Band {
    from: f64,
    to: f64,
    ends: Option<(Exact, Exact)>,
    arcs: Option<Vec<ArcSpan>>,
    center: [f64; 2],
    exact_center: Option<Direction>,
    radius: f64,
    pieces: Vec<u16>,
    walls: Vec<DrawnWall>,
}

struct InwardWall {
    axis: usize,
    band: Band,
}

type WallKey = (usize, i64, i64, i64, i8);

#[derive(Clone, Copy, Debug, PartialEq)]
struct StudProbe {
    radius: f64,
    reach: f64,
}

enum Probed {
    Blind { depth: f64, piece_depth: f64 },
    Through,
    Loose(f64),
    Sliding,
    OffCentre(f64),
    Rejected,
}

struct Placed {
    surfaces: Vec<RoundSurface>,
    runs: Vec<Run>,
    inward_walls: Vec<InwardWall>,
    faceted: Vec<RoundSurface>,
}

struct Prepared {
    solid: Option<Solid>,
    mesh: Option<Flattened>,
    runs: Vec<Run>,
    inward_walls: Vec<InwardWall>,
    faceted: Vec<RoundSurface>,
    issues: Vec<Issue>,
}

struct MaleCandidate {
    exact_anchor: Option<ExactPoint>,
    connector: Connector,
    identified: bool,
    tip: (usize, i8, i64, i64, i64),
}

type Column = (usize, i8, i64, i64, i64);

type AxleEnds = [Option<(Probe, f64)>; 2];

type HoleEnds = [Option<Probe>; 2];

fn column_of(probe: &Probe) -> Column {
    let (i, j) = plan_axes(probe.axis);
    (
        probe.axis,
        probe.inward as i8,
        key(probe.entrance[i]),
        key(probe.entrance[j]),
        key(probe.radius),
    )
}

type Place = (Column, i64);

fn place_of(probe: &Probe) -> Place {
    (column_of(probe), key(probe.entrance[probe.axis]))
}

type BlindMouth = (Probe, f64, f64, Option<ExactPoint>);

type CutOff = (Probe, Option<ExactPoint>, Probe);

type Columns<'c> = (
    &'c [Probe],
    &'c [ExactEntrance],
    &'c HashMap<Column, Vec<usize>>,
);

type EntranceLine = (usize, i8, i64, i64);

fn line_of(probe: &Probe) -> EntranceLine {
    let (axis, inward, x, y, _) = column_of(probe);
    (axis, inward, x, y)
}

fn depth_along(probe: &Probe) -> f64 {
    probe.entrance[probe.axis] * probe.inward
}

fn reached_through(solid: &Solid, inner: &Probe, outer: &Probe) -> bool {
    let separation = depth_along(inner) - depth_along(outer);
    if separation <= IDENTIFY_LDU {
        return false;
    }
    let plug = Probe {
        radius: inner.radius,
        ..*outer
    };
    solid
        .floor_beyond(&plug, plug.radius, separation - IDENTIFY_LDU)
        .is_some_and(|floor| floor.faces_probe != Some(false))
}

fn walls_start_at(solid: &Solid, mouth: &Probe) -> bool {
    let slice = (IDENTIFY_LDU, 2.0 * IDENTIFY_LDU);
    let mut outside = *mouth;
    outside.entrance[mouth.axis] -= 4.0 * IDENTIFY_LDU * mouth.inward;
    let touched = |plug: &Probe| {
        solid.nearest(plug, slice, plan_reach(plug.radius)) <= plug.radius + IDENTIFY_LDU
    };
    let blocked =
        |plug: &Probe, steps: &[[f64; 2]]| solid.confined_travel(plug, slice, steps).is_some();
    if !touched(mouth) {
        return false;
    }
    let mut opposite_walls = LATTICE_STEPS[..4].chunks(2);
    if touched(&outside) {
        let held_between_two = opposite_walls.any(|both_ways| {
            solid
                .confined_travel(&outside, slice, both_ways)
                .is_some_and(|travel| travel.into_iter().all(identifies))
        });
        return !held_between_two
            && blocked(mouth, &LATTICE_STEPS)
            && !blocked(&outside, &LATTICE_STEPS);
    }
    opposite_walls.any(|both_ways| blocked(mouth, both_ways))
}

struct Borrowed<'a, L: Library + ?Sized>(&'a L);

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

fn column(m: &Affine, c: usize) -> Vec3 {
    [m.m[c], m.m[4 + c], m.m[8 + c]]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

fn key(value: f64) -> i64 {
    (identified(value) * KEY_STEPS).round() as i64
}

fn unit_axis(axis: usize, sign: f64) -> Vec3 {
    let mut v = [0.0; 3];
    v[axis] = sign;
    v
}

fn ldraw_frame(origin: Vec3, local_y: Vec3) -> Affine {
    let axis = (0..3).find(|&k| local_y[k] != 0.0).unwrap_or(1);
    let x = unit_axis((axis + 2) % 3, 1.0);
    let z = [
        x[1] * local_y[2] - x[2] * local_y[1],
        x[2] * local_y[0] - x[0] * local_y[2],
        x[0] * local_y[1] - x[1] * local_y[0],
    ];
    Affine::from_ldraw(
        origin,
        [
            x[0], local_y[0], z[0], x[1], local_y[1], z[1], x[2], local_y[2], z[2],
        ],
    )
}

fn point_on(axis: usize, center: [f64; 2], along: f64) -> Vec3 {
    let (i, j) = plan_axes(axis);
    let mut p = [0.0; 3];
    p[axis] = along;
    p[i] = center[0];
    p[j] = center[1];
    p
}

fn arc_length(arcs: &[ArcSpan]) -> f64 {
    use std::f64::consts::TAU;
    arcs.iter()
        .map(|(low, high)| (low.angle(), high.angle()))
        .map(|(low, high)| {
            if high >= low {
                high - low
            } else {
                high - low + TAU
            }
        })
        .sum()
}

struct AxleSizes {
    probe: AxleProbe,
    female: f64,
    male: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Openness {
    Open,
    NotOpen,
    Unmeasurable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntranceClosure {
    Open,
    Closed,
    Unmeasurable,
}

fn face_probe(face: &MatingFace) -> Option<Probe> {
    let origin = [face.origin[0], -face.origin[1], -face.origin[2]].map(|c| c + 0.0);
    let axis = [face.axis[0], -face.axis[1], -face.axis[2]];
    let k = aligned_axis(axis)?;
    let section = face.sections.first()?;
    Some(Probe {
        axis: k,
        inward: -axis[k].signum(),
        entrance: origin,
        radius: section.size,
    })
}

fn plug_probe(face: &MatingFace) -> Option<Probe> {
    let entrance = face_probe(face)?;
    Some(Probe {
        inward: -entrance.inward,
        ..entrance
    })
}

fn drawn_reach(section: &FaceSection) -> Option<f64> {
    let outermost = match section.code {
        ROUND | AXLE => section.size,
        SQUARE => section.size * SQRT_2,
        _ => return None,
    };
    Some(outermost + IDENTIFY_LDU)
}

fn inner_end(solid: &Solid, hole: &SplitHole) -> Option<InnerEnd> {
    let axis = aligned_axis(hole.into_gap)?;
    let radius = hole.bore_radius;
    let probe = Probe {
        axis,
        inward: hole.into_gap[axis].signum(),
        entrance: hole.inner_end,
        radius,
    };
    let floor = solid.floor(&probe, radius);
    let faces_back = floor.faces_probe == Some(true);
    let at_the_end = (-IDENTIFY_LDU, IDENTIFY_LDU);
    if solid.comes_within(&probe, at_the_end, radius, IDENTIFY_LDU) {
        return (floor.depth <= IDENTIFY_LDU && faces_back)
            .then_some(InnerEnd::Closed { beyond: 0.0 });
    }
    let across_the_gap = (IDENTIFY_LDU, hole.gap - IDENTIFY_LDU);
    if !solid.comes_within(&probe, across_the_gap, radius, radius) {
        return Some(InnerEnd::Open);
    }
    let beyond = sixteenth(floor.depth)?.max(0.0);
    (faces_back && beyond < across_the_gap.1).then_some(InnerEnd::Closed { beyond })
}

fn mouth_of(hole: &SplitHole) -> HoleMouth {
    HoleMouth {
        point: hole.mouth,
        inward: hole.into_gap,
        counterbore_radius: hole.counterbore.radius,
        counterbore_length: hole.counterbore.length,
        bore_radius: hole.bore_radius,
        far: hole.far,
    }
}

fn bore_section(section: BoreSection) -> Section {
    match section.shape {
        BoreShape::Round { radius } => Section {
            shape: SectionShape::Round,
            radius,
            length: section.length,
        },
        BoreShape::Axle { tip } => Section {
            shape: SectionShape::Axle,
            radius: tip,
            length: section.length,
        },
    }
}

fn interior_of(
    mesh: &Flattened,
    hole: &SplitHole,
    axle: Option<&Profile>,
) -> Result<Interior, InteriorMiss> {
    if aligned_axis(hole.into_gap).is_none() {
        return Err(InteriorMiss::Refused);
    }
    measured_interior(&mesh.triangles, &mesh.spans, &mouth_of(hole), axle)
}

fn measured_end(hole: &SplitHole, interior: Interior) -> Connector {
    let caps = match interior.end {
        InteriorEnd::Blind => Caps::One,
        InteriorEnd::Open | InteriorEnd::Through => Caps::None,
    };
    hole.measured(
        interior.sections.into_iter().map(bore_section).collect(),
        caps,
    )
}

fn measured_through(
    ends: &[SplitHole; 2],
    measured: &[Option<Result<Interior, InteriorMiss>>; 2],
) -> Option<Connector> {
    let [a, b] = ends;
    let [Some(Ok(front)), Some(Ok(back))] = measured else {
        return None;
    };
    if front.end != InteriorEnd::Through || back.end != InteriorEnd::Through {
        return None;
    }
    let mut sections: Vec<Section> = front.sections.iter().copied().map(bore_section).collect();
    if let Some(first) = sections.first_mut() {
        first.length -= a.counterbore.length;
    }
    let between = sections
        .into_iter()
        .filter(|section| section.length > 0.0)
        .collect();
    Some(a.measured_through(b, between))
}

pub struct InferredFeatures<'a, L: Library + ?Sized> {
    library: &'a L,
    vocabulary: SectionVocabulary,
    probe: StudProbe,
    axle: Option<AxleSizes>,
    axle_profile: Option<Profile>,
    axle_part: Option<String>,
    hole_ends: Vec<HoleEnd>,
    units: HashMap<String, Option<Rc<UnitRound>>>,
    rounds: HashMap<String, Rc<Vec<RoundRef>>>,
    prepared: Option<(String, Rc<Prepared>)>,
    numbering: PieceNumbering<'a, L>,
}

impl<'a, L: Library + ?Sized> InferredFeatures<'a, L> {
    pub fn new(
        library: &'a L,
        vocabulary: SectionVocabulary,
        probe_part: &str,
    ) -> Result<Self, String> {
        let mut features = InferredFeatures {
            library,
            vocabulary,
            probe: StudProbe {
                radius: 0.0,
                reach: 0.0,
            },
            axle: None,
            axle_profile: None,
            axle_part: None,
            hole_ends: Vec::new(),
            units: HashMap::new(),
            rounds: HashMap::new(),
            prepared: None,
            numbering: PieceNumbering::new(library),
        };
        let path = resolve_reference(library, Lod::Standard, probe_part)
            .ok_or(format!("probe part {probe_part} is not in the library"))?;
        let mut issues = Vec::new();
        let males: Vec<Run> = features
            .placed(&path, &PieceMap::default(), Vec::new(), &mut issues)
            .runs
            .into_iter()
            .filter(|run| run.facing > 0.0)
            .collect();
        let [run] = males.as_slice() else {
            return Err(format!(
                "probe part {probe_part} has {} outward round runs, not one",
                males.len()
            ));
        };
        let radius = features
            .vocabulary
            .size(Gender::Male, SectionShape::Round, run.radius)
            .ok_or(format!("probe radius {} is not a section size", run.radius))?;
        let reach = features
            .vocabulary
            .length(SectionShape::Round, run.to - run.from)
            .ok_or(format!(
                "probe reach {} is not a section length",
                run.to - run.from
            ))?;
        features.probe = StudProbe { radius, reach };
        Ok(features)
    }

    pub fn with_axle_probe(mut self, probe_part: &str) -> Result<Self, String> {
        let profile = axle_section(self.library, probe_part)?;
        let size = |gender: Gender| {
            self.vocabulary
                .size(gender, SectionShape::Axle, profile.radius())
                .ok_or(format!(
                    "axle probe radius {} is not an axle section size",
                    profile.radius()
                ))
        };
        let (female, male) = (size(Gender::Female)?, size(Gender::Male)?);
        self.axle_profile = Some(profile.clone());
        self.axle_part = None;
        self.axle = Some(AxleSizes {
            probe: AxleProbe::new(profile)?,
            female,
            male,
        });
        Ok(self)
    }

    pub fn with_axle_section(mut self, probe_part: &str) -> Self {
        self.axle_profile = None;
        self.axle_part = Some(probe_part.to_owned());
        self
    }

    pub fn with_axle_config(self, config: &Value) -> Result<Self, String> {
        let part = config["axleProbe"]
            .as_str()
            .ok_or("axleProbe must be a part path")?;
        Ok(self.with_axle_section(part))
    }

    pub fn with_hole_ends(mut self, table: &PrimitiveTable) -> Self {
        self.hole_ends = table.hole_ends();
        self
    }

    fn prepare(&mut self, path: &str) -> Rc<Prepared> {
        if let Some((cached, prepared)) = &self.prepared {
            if cached == path {
                return Rc::clone(prepared);
            }
        }
        let borrowed = Borrowed(self.library);
        let pieces = self.numbering.map(path);
        let mut flattener = Flattener::new(&borrowed, Lod::Standard, &[])
            .numbering_pieces(&pieces)
            .exact_geometry()
            .recording_spans(&is_circular_primitive);
        let flattened = flattener.flatten(path);
        let mut issues: Vec<Issue> = flattener
            .malformed()
            .iter()
            .cloned()
            .map(Issue::from)
            .collect();
        let malformed = !issues.is_empty();
        let prepared = match flattened {
            Err(_) => {
                issues.push(Issue::Uninferred {
                    origin: [0.0; 3],
                    reason: Uninferred::Unflattened,
                });
                Prepared {
                    solid: None,
                    mesh: None,
                    runs: Vec::new(),
                    inward_walls: Vec::new(),
                    faceted: Vec::new(),
                    issues,
                }
            }
            Ok(_) if malformed => Prepared {
                solid: None,
                mesh: None,
                runs: Vec::new(),
                inward_walls: Vec::new(),
                faceted: Vec::new(),
                issues,
            },
            Ok(flattened) => {
                let facet_pieces = flattened.triangle_pieces();
                let faceted = if self.round_refs(path, 0).is_empty() {
                    faceted_rounds(&flattened.triangles, &flattened.exact, &facet_pieces)
                } else {
                    Vec::new()
                };
                let placed = self.placed(path, &pieces, faceted, &mut issues);
                let solid = Solid::new(
                    &flattened.triangles,
                    &facet_pieces,
                    &flattened.exact,
                    placed.surfaces,
                );
                issues.extend(solid.largest_oversized().map(|(origin, squares)| {
                    Issue::Uninferred {
                        origin,
                        reason: Uninferred::Oversized { squares },
                    }
                }));
                Prepared {
                    solid: (!solid.is_empty()).then_some(solid),
                    mesh: Some(flattened),
                    runs: placed.runs,
                    inward_walls: placed.inward_walls,
                    faceted: placed.faceted,
                    issues,
                }
            }
        };
        let prepared = Rc::new(prepared);
        self.prepared = Some((path.to_string(), Rc::clone(&prepared)));
        prepared
    }

    fn face_openness(&self, solid: &Solid, face: &MatingFace) -> Openness {
        let Some(probe) = face_probe(face) else {
            return Openness::Unmeasurable;
        };
        let floor = solid.floor(&probe, probe.radius);
        if !floor.depth.is_finite() {
            Openness::Unmeasurable
        } else if floor.depth >= self.probe.reach - IDENTIFY_LDU && floor.faces_probe != Some(false)
        {
            Openness::Open
        } else {
            Openness::NotOpen
        }
    }

    fn candidate_openness(&self, solid: &Solid, candidate: &Connector) -> Openness {
        let Ok(faces) = brick_connect::mating_faces(candidate) else {
            return Openness::Unmeasurable;
        };
        faces
            .iter()
            .map(|face| self.face_openness(solid, face))
            .fold(Openness::Open, |worst, next| match (worst, next) {
                (Openness::Unmeasurable, _) | (_, Openness::Unmeasurable) => Openness::Unmeasurable,
                (Openness::NotOpen, _) | (_, Openness::NotOpen) => Openness::NotOpen,
                (Openness::Open, Openness::Open) => Openness::Open,
            })
    }

    pub fn promote_grouped_balls(&self, path: &str, connectors: &mut [Connector]) {
        super::grouped_balls::promote(self.library, path, connectors);
    }

    pub fn openness(&mut self, path: &str, candidate: &Connector) -> Openness {
        let prepared = self.prepare(path);
        let Some(solid) = &prepared.solid else {
            return Openness::Unmeasurable;
        };
        self.candidate_openness(solid, candidate)
    }

    pub fn entrance_closure(&mut self, path: &str, face: &MatingFace) -> EntranceClosure {
        let prepared = self.prepare(path);
        let Some(solid) = &prepared.solid else {
            return EntranceClosure::Unmeasurable;
        };
        let Some(probe) = face_probe(face) else {
            return EntranceClosure::Unmeasurable;
        };
        let Some(plane) = sixteenths(probe.entrance[probe.axis]) else {
            return EntranceClosure::Unmeasurable;
        };
        let floor = solid.floor(&probe, probe.radius);
        if floor.faces_probe == Some(false) {
            return EntranceClosure::Closed;
        }
        if !floor.depth.is_finite() {
            return EntranceClosure::Open;
        }
        let floor_plane = probe.entrance[probe.axis] + probe.inward * floor.depth;
        if sixteenths(floor_plane) == Some(plane) {
            EntranceClosure::Closed
        } else if floor.faces_probe == Some(true) {
            EntranceClosure::Open
        } else {
            EntranceClosure::Unmeasurable
        }
    }

    pub fn undrawn_plug(&mut self, path: &str, face: &MatingFace) -> bool {
        let prepared = self.prepare(path);
        let Some(solid) = &prepared.solid else {
            return false;
        };
        let Some(root) = plug_probe(face) else {
            return false;
        };
        let mut length = 0.0;
        let mut widest = 0.0_f64;
        for section in &face.sections {
            let Some(reach) = drawn_reach(section) else {
                return false;
            };
            let within = (
                length + IDENTIFY_LDU,
                length + section.length - IDENTIFY_LDU,
            );
            if solid.comes_within(&root, within, reach, reach) {
                return false;
            }
            length += section.length;
            widest = widest.max(reach);
        }
        if length <= 2.0 * IDENTIFY_LDU {
            return false;
        }
        let mut middle = root;
        middle.entrance[root.axis] += root.inward * length / 2.0;
        let above = solid.floor(&middle, widest);
        !above.depth.is_finite() || above.faces_probe == Some(true)
    }

    pub(super) fn is_stud(&self, face: &MatingFace) -> bool {
        matches!(face.sections.as_slice(), [section]
            if section.code == ROUND
                && identifies(section.size - self.probe.radius)
                && identifies(section.length - self.probe.reach))
    }

    pub(super) fn stands_above_its_foot(
        &mut self,
        path: &str,
        foot: &MatingFace,
        rise: f64,
    ) -> bool {
        let prepared = self.prepare(path);
        let (Some(solid), Some(probe)) = (&prepared.solid, plug_probe(foot)) else {
            return false;
        };
        let around_the_stud = (self.probe.radius, HALF_GRID_LDU);
        let body_faces = |height: f64| solid.stands_on(&probe, height, around_the_stud, 1.0);
        let seat = probe.entrance[probe.axis] + probe.inward * rise;
        body_faces(rise) || (!body_faces(0.0) && sixteenths(seat).is_some())
    }

    pub fn open(&mut self, path: &str, candidates: Vec<Connector>) -> Inference {
        let prepared = self.prepare(path);
        let mut inference = Inference::default();
        let Some(solid) = &prepared.solid else {
            return inference;
        };
        let open: Vec<Connector> = candidates
            .into_iter()
            .filter(|candidate| self.candidate_openness(solid, candidate) == Openness::Open)
            .map(|candidate| Connector {
                source: Source::Inferred,
                status: Status::Unverified,
                ..candidate
            })
            .collect();
        for connector in open {
            self.keep(connector, None, &mut inference);
        }
        inference
    }

    pub fn hole_inner_ends(&mut self, path: &str, pairs: Vec<HolePair>) -> Inference {
        let prepared = self.prepare(path);
        let mut inference = Inference::default();
        if !pairs.is_empty() {
            if let Some(part) = self.axle_part.take() {
                self.axle_profile = axle_section(self.library, &part).ok();
            }
        }
        for pair in pairs {
            let read: [Option<InnerEnd>; 2] = [0, 1].map(|k| {
                pair.split
                    .then(|| {
                        prepared
                            .solid
                            .as_ref()
                            .and_then(|solid| inner_end(solid, &pair.ends[k]))
                    })
                    .flatten()
            });
            let mesh = prepared.mesh.as_ref();
            let interiors: [Option<Result<Interior, InteriorMiss>>; 2] = [0, 1].map(|k| {
                read[k].is_none().then(|| {
                    mesh.map_or(Err(InteriorMiss::Refused), |mesh| {
                        interior_of(mesh, &pair.ends[k], self.axle_profile.as_ref())
                    })
                })
            });
            if let Some(through) = measured_through(&pair.ends, &interiors) {
                self.identified(through, &mut inference);
                continue;
            }
            let [front, back] = interiors;
            let measured: [Option<Result<Connector, InteriorMiss>>; 2] = [
                front.map(|i| i.map(|i| measured_end(&pair.ends[0], i))),
                back.map(|i| i.map(|i| measured_end(&pair.ends[1], i))),
            ];
            let pair_refused = !pair.split
                && measured
                    .iter()
                    .flatten()
                    .any(|m| matches!(m, Err(miss) if *miss != InteriorMiss::Closed));
            for (k, hole) in pair.ends.into_iter().enumerate() {
                let connector = match (read[k], &measured[k]) {
                    (Some(end), _) => Ok(hole.clone().with_inner_end(end)),
                    (None, Some(Ok(_))) if pair_refused => Err(InteriorMiss::Refused),
                    (None, Some(Ok(connector))) => Ok(connector.clone()),
                    (None, Some(Err(miss))) => Err(*miss),
                    (None, None) => Err(InteriorMiss::Refused),
                };
                match connector {
                    Ok(connector) => self.identified(connector, &mut inference),
                    Err(InteriorMiss::Unidentified { size, length }) => {
                        inference.issues.push(Issue::Uninferred {
                            origin: hole.mouth,
                            reason: Uninferred::UnidentifiedSize { size, length },
                        });
                        if pair.split || k == 0 {
                            inference.issues.push(Issue::UndrawnHoleInterior {
                                primitive: hole.primitive,
                                origin: hole.mouth,
                            });
                        }
                    }
                    Err(InteriorMiss::Closed) => {
                        inference.issues.push(Issue::UndrawnHoleInterior {
                            primitive: hole.primitive,
                            origin: hole.mouth,
                        })
                    }
                    Err(InteriorMiss::Refused) if pair.split || k == 0 => {
                        inference.issues.push(Issue::UndrawnHoleInterior {
                            primitive: hole.primitive,
                            origin: hole.mouth,
                        })
                    }
                    Err(InteriorMiss::Refused) => {}
                }
            }
        }
        let kept = std::mem::take(&mut inference.connectors);
        inference.connectors = kept
            .iter()
            .map(|connector| finished(connector, &mut inference.issues))
            .collect();
        let refused = std::mem::take(&mut inference.off_lattice);
        inference.off_lattice = refused
            .iter()
            .map(|connector| finished(connector, &mut inference.issues))
            .collect();
        inference
    }

    fn identified(&self, connector: Connector, inference: &mut Inference) {
        let mut shape = connector.shape.clone();
        if let Shape::Cylinder { sections, .. } = &mut shape {
            for section in sections.iter_mut() {
                let Some(length) = self.vocabulary.length(section.shape, section.length) else {
                    let (size, length) = (section.radius, section.length);
                    return self.unidentified(connector, size, length, inference);
                };
                let Some(radius) =
                    self.vocabulary
                        .size(Gender::Female, section.shape, section.radius)
                else {
                    let (size, length) = (section.radius, section.length);
                    return self.unidentified(connector, size, length, inference);
                };
                section.length = length;
                section.radius = radius;
            }
        }
        self.keep(Connector { shape, ..connector }, None, inference);
    }

    pub fn infer(&mut self, path: &str) -> Inference {
        self.infer_beside(path, &[])
    }

    pub(super) fn infer_beside(&mut self, path: &str, receptors: &[MatingFace]) -> Inference {
        let prepared = self.prepare(path);
        let mut inference = Inference {
            issues: prepared.issues.clone(),
            ..Inference::default()
        };
        let Some(solid) = &prepared.solid else {
            return inference;
        };
        let mut flanks: HashMap<FlankKey, Slab> = HashMap::new();
        let males: Vec<MaleCandidate> = prepared
            .runs
            .iter()
            .filter(|run| run.facing > 0.0)
            .flat_map(|run| self.standing_out(solid, run))
            .filter_map(|run| self.male(solid, &run, &mut flanks))
            .collect();
        let mut flank_keys: Vec<&FlankKey> = flanks.keys().collect();
        brick_math::sort(&mut flank_keys);
        for flank in flank_keys {
            report_unanchored(&flanks[flank], &mut inference);
        }
        let mouths = self.cavities(solid, &prepared.runs, receptors, &mut inference);
        self.axles(solid, &mut inference);
        for male in males {
            if mouths.contains(&male.tip) {
                let m = &male.connector.placement.m;
                inference.issues.push(Issue::Uninferred {
                    origin: [m[3], m[7], m[11]],
                    reason: Uninferred::SleeveOfReceptor,
                });
                continue;
            }
            if male.identified {
                self.keep(male.connector, male.exact_anchor, &mut inference);
            } else {
                let m = &male.connector.placement.m;
                let (size, length) = match &male.connector.shape {
                    Shape::Cylinder { sections, .. } => (sections[0].radius, sections[0].length),
                    _ => (0.0, 0.0),
                };
                inference.issues.push(Issue::Uninferred {
                    origin: [m[3], m[7], m[11]],
                    reason: Uninferred::UnidentifiedSize { size, length },
                });
                inference.off_lattice.push(male.connector);
            }
        }
        let finish = |connectors: Vec<Connector>, issues: &mut Vec<Issue>| -> Vec<Connector> {
            connectors
                .iter()
                .map(|connector| finished(connector, issues))
                .collect()
        };
        inference.connectors = finish(
            std::mem::take(&mut inference.connectors),
            &mut inference.issues,
        );
        inference.off_lattice = finish(
            std::mem::take(&mut inference.off_lattice),
            &mut inference.issues,
        );
        inference
    }

    pub fn drawn_receptors(&mut self, path: &str) -> Vec<DrawnReceptor> {
        let prepared = self.prepare(path);
        let Some(solid) = &prepared.solid else {
            return Vec::new();
        };
        let StudProbe { radius, reach } = self.probe;
        let range = (IDENTIFY_LDU, reach - IDENTIFY_LDU);
        let exact_reach = sixteenths(reach).map(|_| Exact::from_f64(reach));
        let candidates = self.candidates(solid, &prepared.runs, &mut Inference::default());
        let mut found = Vec::new();
        for InwardWall { axis, band } in &prepared.inward_walls {
            let stud_sized = self
                .vocabulary
                .size(Gender::Female, SectionShape::Round, band.radius)
                == Some(radius);
            if !stud_sized
                || self
                    .vocabulary
                    .length(SectionShape::Round, band.to - band.from)
                    .is_none_or(|length| length < reach)
            {
                continue;
            }
            if !band.arcs.as_deref().is_some_and(holds_half_circle) {
                continue;
            }
            let (i, j) = plan_axes(*axis);
            for (probe, (exact_center, exact_at)) in
                candidates.probes.iter().zip(&candidates.centers)
            {
                let mouth = if probe.inward > 0.0 {
                    band.from
                } else {
                    band.to
                };
                let at_mouth = probe.axis == *axis
                    && probe.radius == radius
                    && identifies(probe.entrance[i] - band.center[0])
                    && identifies(probe.entrance[j] - band.center[1])
                    && identifies(probe.entrance[*axis] - mouth);
                if !at_mouth {
                    continue;
                }
                let ends = reach_ends(probe, exact_at, &exact_reach);
                let at = probe.entrance[probe.axis];
                let slab = solid.slab(probe.axis, probe.inward, at, range, ends, outward_wall);
                let accepted = matches!(
                    self.probe(solid, || &slab, probe, exact_center),
                    Probed::Blind { .. } | Probed::Through
                );
                let clearance = solid.nearest(probe, range, plan_reach(radius));
                if accepted || clearance >= radius || identifies(radius - clearance) {
                    continue;
                }
                let anchor = exact_entrance(probe, exact_center, exact_at);
                let [Some(x), Some(y), Some(z)] = [0, 1, 2]
                    .map(|k| lattice_coordinate(probe.entrance[k], anchor.as_ref().map(|e| &e[k])))
                else {
                    continue;
                };
                let bore = WholeBore::of(&prepared.inward_walls, probe, band);
                let Some(length) = self.vocabulary.length(SectionShape::Round, bore.length) else {
                    continue;
                };
                let drawn = DrawnReceptor {
                    receptor: cylinder(
                        Gender::Female,
                        Caps::One,
                        radius,
                        length,
                        ldraw_frame([x, y, z], unit_axis(probe.axis, -probe.inward)),
                        false,
                        &bore.pieces,
                    ),
                    clearance,
                    walls: bore.walls,
                };
                if !found.contains(&drawn) {
                    found.push(drawn);
                }
            }
        }
        found
    }

    fn unit(&mut self, path: &str) -> Option<Rc<UnitRound>> {
        if let Some(found) = self.units.get(path) {
            return found.clone();
        }
        let unit = self
            .library
            .parsed_exact(path)
            .and_then(|file| unit_round(&file))
            .map(Rc::new);
        self.units.insert(path.to_string(), unit.clone());
        unit
    }

    fn round_refs(&mut self, path: &str, depth: usize) -> Rc<Vec<RoundRef>> {
        if let Some(found) = self.rounds.get(path) {
            return Rc::clone(found);
        }
        let mut out = Vec::new();
        if depth <= MAX_DEPTH {
            if let Some(file) = self.library.parsed_exact(path) {
                let mut certified = false;
                let mut invert_next = false;
                let mut ordinal: u32 = 0;
                for (line, exact) in file.lines.iter().zip(&file.exact) {
                    let exact_matrix = match exact {
                        ExactNumbers::Matrix(numbers) => {
                            Some(Rc::new(ExactAffine::from_ldraw(numbers)))
                        }
                        _ => None,
                    };
                    let (matrix, reference) = match line {
                        Line::Certify(_) => {
                            certified = true;
                            continue;
                        }
                        Line::NoCertify => {
                            certified = false;
                            continue;
                        }
                        Line::InvertNext => {
                            invert_next = true;
                            continue;
                        }
                        Line::Subfile {
                            matrix, reference, ..
                        } => (*matrix, reference),
                        _ => continue,
                    };
                    let inverted = std::mem::take(&mut invert_next);
                    let here = ordinal;
                    ordinal += 1;
                    let Some(child) = resolve_reference(self.library, Lod::Standard, reference)
                    else {
                        continue;
                    };
                    if let Some(unit) = self.unit(&child) {
                        out.push(RoundRef {
                            primitive: Rc::from(child.as_str()),
                            unit,
                            matrix,
                            exact: exact_matrix,
                            inverted,
                            certified,
                            trail: vec![here],
                        });
                        continue;
                    }
                    for inner in self.round_refs(&child, depth + 1).iter() {
                        out.push(RoundRef {
                            primitive: Rc::clone(&inner.primitive),
                            unit: Rc::clone(&inner.unit),
                            matrix: matrix.then(&inner.matrix),
                            exact: match (&exact_matrix, &inner.exact) {
                                (Some(outer), Some(inner)) => Some(Rc::new(outer.then(inner))),
                                _ => None,
                            },
                            inverted: inverted ^ inner.inverted,
                            certified: certified && inner.certified,
                            trail: std::iter::once(here)
                                .chain(inner.trail.iter().copied())
                                .collect(),
                        });
                    }
                }
            }
        }
        let found = Rc::new(out);
        self.rounds.insert(path.to_string(), Rc::clone(&found));
        found
    }

    fn placed(
        &mut self,
        path: &str,
        pieces: &PieceMap,
        faceted: Vec<FacetedRound>,
        issues: &mut Vec<Issue>,
    ) -> Placed {
        let mut surfaces = Vec::new();
        let mut walls: HashMap<WallKey, Vec<Band>> = HashMap::new();
        let mut reported: HashSet<[i64; 4]> = HashSet::new();
        for round in self.round_refs(path, 0).iter() {
            let piece = pieces.piece(&round.trail);
            let m = &round.matrix;
            let c1 = column(m, 1);
            let t = [m.m[3], m.m[7], m.m[11]];
            let rx = norm(column(m, 0));
            let placement = place(round.unit.shape, m);
            if placement == Err(Unplaced::NotCircular) {
                continue;
            }
            let is_wall = round.unit.shape == UnitShape::Wall;
            let full = round
                .unit
                .arcs
                .as_ref()
                .is_some_and(|arcs| covers_exactly(arcs));
            let mut worth_reporting = |issues: &mut Vec<Issue>, reason: Uninferred| {
                if is_wall
                    && full
                    && [Gender::Male, Gender::Female]
                        .iter()
                        .any(|g| self.vocabulary.size(*g, SectionShape::Round, rx).is_some())
                    && reported.insert([key(t[0]), key(t[1]), key(t[2]), key(rx)])
                {
                    issues.push(Issue::Uninferred { origin: t, reason });
                }
            };
            let Ok(PlacedRound {
                axis,
                center,
                shape,
            }) = placement
            else {
                worth_reporting(issues, Uninferred::TiltedRound { radius: rx });
                continue;
            };
            let flip = if round.inverted { -1.0 } else { 1.0 };
            let facing =
                round
                    .certified
                    .then_some(round.unit.facing)
                    .flatten()
                    .map(|f| match round.unit.shape {
                        UnitShape::Wall => f * flip,
                        UnitShape::Annulus { .. } => f * flip * c1[axis].signum(),
                    });
            let (i, j) = plan_axes(axis);
            let arcs: Option<Vec<ArcSpan>> = round
                .exact
                .as_ref()
                .zip(round.unit.arcs.as_ref())
                .map(|(matrix, unit_arcs)| {
                    let (c0, c2) = (matrix.column(0), matrix.column(2));
                    let map = |end: &Bearing| -> Bearing {
                        let Bearing::Raw(d) = end else {
                            return end.clone();
                        };
                        Bearing::identify(
                            [
                                c0[i].mul(&d[0]).add(&c2[i].mul(&d[1])),
                                c0[j].mul(&d[0]).add(&c2[j].mul(&d[1])),
                            ],
                            1.0,
                        )
                    };
                    let turning = c0[i].mul(&c2[j]).sub(&c0[j].mul(&c2[i])).sign();
                    unit_arcs
                        .iter()
                        .map(|(low, high)| {
                            if turning == Ordering::Greater {
                                (map(low), map(high))
                            } else {
                                (map(high), map(low))
                            }
                        })
                        .collect()
                });
            let exact_center: Option<Direction> = round.exact.as_ref().map(|matrix| {
                let t = matrix.translation();
                [t[i].clone(), t[j].clone()]
            });
            let exact_ends: Option<(Exact, Exact)> = round.exact.as_ref().map(|matrix| {
                let start = matrix.translation()[axis].clone();
                let end = start.add(&matrix.column(1)[axis]);
                exact_order(start, end)
            });
            surfaces.push(RoundSurface {
                axis,
                center,
                shape,
                full,
                arcs: arcs.clone(),
                facing,
                piece,
            });
            let RoundShape::Wall { from, to, .. } = shape else {
                continue;
            };
            let Some(facing) = facing else {
                worth_reporting(issues, Uninferred::UnknownFacing { radius: rx });
                continue;
            };
            walls
                .entry((axis, key(center[0]), key(center[1]), key(rx), facing as i8))
                .or_default()
                .push(Band {
                    from,
                    to,
                    ends: exact_ends,
                    arcs,
                    center,
                    exact_center,
                    radius: rx,
                    pieces: vec![piece],
                    walls: vec![DrawnWall {
                        primitive: round.primitive.to_string(),
                        placement: round.matrix,
                    }],
                });
        }
        for round in &faceted {
            let RoundShape::Wall { radius, from, to } = round.surface.shape else {
                continue;
            };
            let (axis, center) = (round.surface.axis, round.surface.center);
            let Some(facing) = round.surface.facing else {
                let sized = [Gender::Male, Gender::Female].iter().any(|g| {
                    self.vocabulary
                        .size(*g, SectionShape::Round, radius)
                        .is_some()
                });
                if sized {
                    issues.push(Issue::Uninferred {
                        origin: point_on(axis, center, from),
                        reason: Uninferred::UnknownFacing { radius },
                    });
                }
                continue;
            };
            walls
                .entry((
                    axis,
                    key(center[0]),
                    key(center[1]),
                    key(radius),
                    facing as i8,
                ))
                .or_default()
                .push(Band {
                    from,
                    to,
                    ends: round.ends.clone(),
                    arcs: round.surface.arcs.clone(),
                    center,
                    exact_center: Some(round.exact_center.clone()),
                    radius,
                    pieces: vec![round.surface.piece],
                    walls: Vec::new(),
                });
        }
        let faceted: Vec<RoundSurface> = faceted.into_iter().map(|round| round.surface).collect();
        surfaces.extend(faceted.iter().cloned());
        let (runs, inward_walls) = runs(walls, issues);
        Placed {
            surfaces,
            runs,
            inward_walls,
            faceted,
        }
    }

    pub fn faceted_copies(&mut self, path: &str, primitives: &[String]) -> Vec<FacetedCopy> {
        let prepared = self.prepare(path);
        let mut copies = Vec::new();
        if prepared.faceted.is_empty() {
            return copies;
        }
        for primitive in primitives {
            let unit = self
                .placed(primitive, &PieceMap::default(), Vec::new(), &mut Vec::new())
                .surfaces;
            let Some(anchor) = unit.iter().find(|surface| surface.is_wall()) else {
                continue;
            };
            let upright = unit.iter().all(|surface| {
                surface.axis == UPRIGHT
                    && surface.full
                    && surface.facing.is_some()
                    && surface.center.iter().all(|c| identifies(*c))
            });
            if !upright {
                continue;
            }
            for wall in prepared.faceted.iter().filter(|round| round.is_wall()) {
                for toward in [1.0, -1.0] {
                    let Some(frame) = CopyFrame::fitting(anchor, wall, toward) else {
                        continue;
                    };
                    let whole = unit.iter().all(|surface| {
                        let copied = frame.placed(surface);
                        prepared
                            .faceted
                            .iter()
                            .any(|round| same_surface(round, &copied))
                    });
                    if whole {
                        copies.push(FacetedCopy {
                            primitive: primitive.clone(),
                            placement: frame.placement(),
                            piece: wall.piece,
                        });
                    }
                }
            }
        }
        copies
    }

    fn keep(
        &self,
        connector: Connector,
        exact_anchor: Option<ExactPoint>,
        inference: &mut Inference,
    ) {
        let anchor = [
            connector.placement.m[3],
            connector.placement.m[7],
            connector.placement.m[11],
        ];
        match [0, 1, 2].map(|k| lattice_coordinate(anchor[k], exact_anchor.as_ref().map(|e| &e[k])))
        {
            [Some(x), Some(y), Some(z)] => inference.connectors.push(Connector {
                placement: Affine {
                    m: {
                        let mut m = connector.placement.m;
                        m[3] = x;
                        m[7] = y;
                        m[11] = z;
                        m
                    },
                },
                ..connector
            }),
            _ => {
                inference.issues.push(Issue::Uninferred {
                    origin: anchor,
                    reason: Uninferred::UnidentifiedOrigin,
                });
                inference.off_lattice.push(connector);
            }
        }
    }

    fn unidentified(
        &self,
        connector: Connector,
        size: f64,
        length: f64,
        inference: &mut Inference,
    ) {
        let m = &connector.placement.m;
        inference.issues.push(Issue::Uninferred {
            origin: [m[3], m[7], m[11]],
            reason: Uninferred::UnidentifiedSize { size, length },
        });
        inference.off_lattice.push(connector);
    }

    fn standing_out(&self, solid: &Solid, run: &Run) -> Vec<Run> {
        if rooted(solid, run) != (false, false) {
            return vec![run.clone()];
        }
        let StudProbe { radius, reach } = self.probe;
        let size = self
            .vocabulary
            .size(Gender::Male, SectionShape::Round, run.radius);
        if size != Some(radius) || run.to - run.from <= reach {
            return Vec::new();
        }
        let exact_reach = Exact::from_f64(reach);
        let ends = run.ends.as_ref();
        let low_end = Run {
            to: run.from + reach,
            ends: ends.map(|(low, _)| (low.clone(), low.add(&exact_reach))),
            ..run.clone()
        };
        let high_end = Run {
            from: run.to - reach,
            ends: ends.map(|(_, high)| (high.sub(&exact_reach), high.clone())),
            ..run.clone()
        };
        [low_end, high_end]
            .into_iter()
            .filter(|end| rooted(solid, end) != (false, false))
            .collect()
    }

    fn takes_a_plate(&self, solid: &Solid, stud: &Run, root: f64, outward: f64) -> bool {
        let length = stud.to - stud.from;
        let size = self
            .vocabulary
            .size(Gender::Male, SectionShape::Round, stud.radius)
            .zip(self.vocabulary.length(SectionShape::Round, length));
        if size != Some((self.probe.radius, self.probe.reach)) {
            return false;
        }
        let probe = Probe {
            axis: stud.axis,
            inward: outward,
            entrance: point_on(stud.axis, stud.center, root),
            radius: stud.radius,
        };
        let beside = (IDENTIFY_LDU, length - IDENTIFY_LDU);
        let above = (length + IDENTIFY_LDU, f64::from(PLATE_LDU) - IDENTIFY_LDU);
        let (core, skin) = (stud.radius - IDENTIFY_LDU, stud.radius + IDENTIFY_LDU);
        let clearance = HALF_GRID_LDU - IDENTIFY_LDU;
        !solid.comes_within(&probe, beside, skin, core)
            && !solid.section_reaches(&probe, beside, clearance, skin)
            && !solid.comes_within(&probe, above, HALF_GRID_LDU, clearance)
    }

    fn male(
        &self,
        solid: &Solid,
        run: &Run,
        flanks: &mut HashMap<FlankKey, Slab>,
    ) -> Option<MaleCandidate> {
        let length = run.to - run.from;
        let (root, tip, outward, caps) = match rooted(solid, run) {
            (true, true) => (run.from, run.to, 1.0, Caps::Two),
            (true, false) => (run.from, run.to, 1.0, Caps::One),
            (false, true) => (run.to, run.from, -1.0, Caps::One),
            (false, false) => return None,
        };
        let flank = flanks
            .entry((run.axis, key(run.from), key(length), exact_key(&run.ends)))
            .or_insert_with(|| {
                solid.slab(
                    run.axis,
                    1.0,
                    run.from,
                    (IDENTIFY_LDU, length - IDENTIFY_LDU),
                    run.ends.clone(),
                    RoundSurface::is_wall,
                )
            });
        if solid.enclosed(flank, run.center, &run.exact_center, RoundSurface::is_wall)
            && !self.takes_a_plate(solid, run, root, outward)
        {
            return None;
        }
        let frame = ldraw_frame(
            point_on(run.axis, run.center, root),
            unit_axis(run.axis, -outward),
        );
        let exact_anchor = run.ends.as_ref().map(|(low, high)| {
            let root = if outward > 0.0 { low } else { high };
            exact_point_on(run.axis, &run.exact_center, root)
        });
        let tip_key = (
            run.axis,
            outward as i8,
            key(run.center[0]),
            key(run.center[1]),
            key(tip),
        );
        let sizes = (
            self.vocabulary
                .size(Gender::Male, SectionShape::Round, run.radius),
            self.vocabulary.length(SectionShape::Round, length),
        );
        Some(match sizes {
            (Some(radius), Some(reach)) => MaleCandidate {
                exact_anchor,
                connector: cylinder(Gender::Male, caps, radius, reach, frame, false, &run.pieces),
                identified: true,
                tip: tip_key,
            },
            _ => MaleCandidate {
                exact_anchor: None,
                connector: cylinder(
                    Gender::Male,
                    caps,
                    run.radius,
                    length,
                    frame,
                    false,
                    &run.pieces,
                ),
                identified: false,
                tip: tip_key,
            },
        })
    }

    fn probe<'s>(
        &self,
        solid: &Solid,
        walls: impl Fn() -> &'s Slab,
        probe: &Probe,
        exact_center: &Direction,
    ) -> Probed {
        let reach = self.probe.reach;
        let Some(floor) = solid.floor_beyond(probe, probe.radius, reach - IDENTIFY_LDU) else {
            return Probed::Rejected;
        };
        if floor.faces_probe == Some(false) {
            return Probed::Rejected;
        }
        let (i, j) = plan_axes(probe.axis);
        let center = [probe.entrance[i], probe.entrance[j]];
        let nearest = solid.nearest(
            probe,
            (IDENTIFY_LDU, reach - IDENTIFY_LDU),
            plan_reach(probe.radius),
        );
        if !nearest.is_finite() {
            return Probed::Rejected;
        }
        if nearest > probe.radius + IDENTIFY_LDU {
            return if solid.blocked_on_axes(walls(), center, exact_center, outward_wall) {
                Probed::Loose(nearest - probe.radius)
            } else {
                Probed::Rejected
            };
        }
        let range = (IDENTIFY_LDU, reach - IDENTIFY_LDU);
        if solid.bore_continues_outward(probe)
            || !solid.enclosed(walls(), center, exact_center, outward_wall)
        {
            return Probed::Rejected;
        }
        let Some(travel) = solid.confined_travel(probe, range, &LATTICE_STEPS) else {
            return Probed::Sliding;
        };
        if let Some(offset) = off_centre(&travel) {
            return Probed::OffCentre(offset);
        }
        if floor.depth.is_infinite() {
            Probed::Through
        } else {
            Probed::Blind {
                depth: floor.depth,
                piece_depth: floor.piece_depth,
            }
        }
    }

    fn candidates(&self, solid: &Solid, runs: &[Run], inference: &mut Inference) -> Candidates {
        let mut bores: Vec<(Run, f64)> = Vec::new();
        for run in runs.iter().filter(|r| r.facing < 0.0) {
            match self
                .vocabulary
                .size(Gender::Female, SectionShape::Round, run.radius)
            {
                Some(radius) => bores.push((run.clone(), radius)),
                None => inference.issues.push(Issue::Uninferred {
                    origin: point_on(run.axis, run.center, run.from),
                    reason: Uninferred::UnidentifiedSize {
                        size: run.radius,
                        length: run.to - run.from,
                    },
                }),
            }
        }
        let mut probes: Vec<Probe> = Vec::new();
        let mut centers: Vec<ExactEntrance> = Vec::new();
        let mut on_axis: Vec<bool> = Vec::new();
        let mut merged: Vec<Vec<(Probe, ExactEntrance)>> = Vec::new();
        let mut seen: HashMap<(usize, i8, [i64; 3], i64), usize> = HashMap::new();
        let mut add = |probe: Probe, center: ExactEntrance, bore: bool| {
            let slot = (
                probe.axis,
                probe.inward as i8,
                probe.entrance.map(key),
                key(probe.radius),
            );
            match seen.get(&slot) {
                Some(&survivor) if probes[survivor].entrance != probe.entrance => {
                    if bore && !on_axis[survivor] {
                        on_axis[survivor] = true;
                        let displaced = (
                            std::mem::replace(&mut probes[survivor], probe),
                            std::mem::replace(&mut centers[survivor], center),
                        );
                        merged[survivor].push(displaced);
                    } else {
                        merged[survivor].push((probe, center));
                    }
                }
                Some(_) => {}
                None => {
                    seen.insert(slot, probes.len());
                    probes.push(probe);
                    centers.push(center);
                    on_axis.push(bore);
                    merged.push(Vec::new());
                }
            }
        };
        for plane in solid.planes() {
            let inward = -plane.outward;
            for center in solid.grid(&plane, plan_reach(self.probe.radius)) {
                add(
                    Probe {
                        axis: plane.axis,
                        inward,
                        entrance: point_on(plane.axis, center, plane.at),
                        radius: self.probe.radius,
                    },
                    (center.map(Exact::from_f64), plane.exact_at.clone()),
                    false,
                );
            }
            for (run, radius) in bores.iter().filter(|(r, _)| r.axis == plane.axis) {
                let inside = (0..2).all(|k| {
                    run.center[k] >= plane.min[k] - IDENTIFY_LDU
                        && run.center[k] <= plane.max[k] + IDENTIFY_LDU
                });
                if inside {
                    add(
                        Probe {
                            axis: plane.axis,
                            inward,
                            entrance: point_on(plane.axis, run.center, plane.at),
                            radius: *radius,
                        },
                        (run.exact_center.clone(), plane.exact_at.clone()),
                        true,
                    );
                }
            }
        }
        Candidates {
            probes,
            centers,
            merged,
        }
    }

    fn cavities(
        &self,
        solid: &Solid,
        runs: &[Run],
        receptors: &[MatingFace],
        inference: &mut Inference,
    ) -> HashSet<(usize, i8, i64, i64, i64)> {
        let mut through: Vec<(Probe, Option<ExactPoint>)> = Vec::new();
        let mut blind: Vec<BlindMouth> = Vec::new();
        let mut level: Option<(usize, i8, i64)> = None;
        let mut slabs_at_level: HashMap<Option<String>, LazyCell<Slab, _>> = HashMap::new();
        let exact_reach = sixteenths(self.probe.reach).map(|_| Exact::from_f64(self.probe.reach));
        let range = (IDENTIFY_LDU, self.probe.reach - IDENTIFY_LDU);
        let Candidates {
            probes: candidates,
            centers,
            merged,
        } = self.candidates(solid, runs, inference);
        let mut columns: HashMap<Column, Vec<usize>> = HashMap::new();
        for (index, probe) in candidates.iter().enumerate() {
            columns.entry(column_of(probe)).or_default().push(index);
        }
        for ((probe, (exact_center, exact_at)), merged_into) in
            candidates.iter().zip(&centers).zip(&merged)
        {
            let at = probe.entrance[probe.axis];
            let ends = reach_ends(probe, exact_at, &exact_reach);
            let probed_level = Some((probe.axis, probe.inward as i8, key(at)));
            if level != probed_level {
                level = probed_level;
                slabs_at_level.clear();
            }
            let slab = slabs_at_level
                .entry(exact_at.as_ref().map(Exact::canonical))
                .or_insert_with(|| {
                    let anchored = ends.is_some();
                    let slab = LazyCell::new(move || {
                        solid.slab(probe.axis, probe.inward, at, range, ends, outward_wall)
                    });
                    if !anchored {
                        report_unanchored(&slab, inference);
                    }
                    slab
                });
            match self.probe(solid, || &**slab, probe, exact_center) {
                Probed::Rejected => {
                    for (lost, (lost_center, _)) in merged_into {
                        if !matches!(
                            self.probe(solid, || &**slab, lost, lost_center),
                            Probed::Rejected
                        ) {
                            inference.issues.push(Issue::Uninferred {
                                origin: lost.entrance,
                                reason: Uninferred::MergedIntoRejectedProbe {
                                    survivor: probe.entrance,
                                },
                            });
                        }
                    }
                }
                Probed::Loose(clearance) => {
                    if probe.radius == self.probe.radius {
                        inference.issues.push(Issue::Uninferred {
                            origin: probe.entrance,
                            reason: Uninferred::LooseCavity { clearance },
                        });
                    }
                }
                Probed::Sliding => inference.issues.push(Issue::Uninferred {
                    origin: probe.entrance,
                    reason: Uninferred::SlidingCavity,
                }),
                Probed::OffCentre(offset) => inference.issues.push(Issue::Uninferred {
                    origin: probe.entrance,
                    reason: Uninferred::OffCentreCavity { offset },
                }),
                Probed::Through => {
                    through.push((*probe, exact_entrance(probe, exact_center, exact_at)))
                }
                Probed::Blind { depth, piece_depth } => blind.push((
                    *probe,
                    depth,
                    piece_depth,
                    exact_entrance(probe, exact_center, exact_at),
                )),
            }
        }
        let outermost = |probe: &Probe| {
            !columns[&column_of(probe)]
                .iter()
                .any(|&other| reached_through(solid, probe, &candidates[other]))
        };
        let exits = self.exits_into_the_open(
            solid,
            runs,
            (&candidates, &centers, &columns),
            &through,
            &blind,
        );
        let exit_of = |probe: &Probe| exits.get(&place_of(probe)).copied();
        let mut walls_before_the_open: HashMap<EntranceLine, Vec<(Probe, f64)>> = HashMap::new();
        for (mouth, ..) in &blind {
            if let Some(exit) = exit_of(mouth) {
                walls_before_the_open
                    .entry(line_of(mouth))
                    .or_default()
                    .push((*mouth, -depth_along(&exit)));
            }
        }
        let mut entrances: HashMap<EntranceLine, Vec<(Probe, f64)>> = HashMap::new();
        for (entrance, until) in receptors
            .iter()
            .filter_map(|face| {
                let probe = face_probe(face)?;
                let start = depth_along(&probe);
                let end = start + face.sections.iter().map(|s| s.length).sum::<f64>();
                let ends_at_an_exit =
                    walls_before_the_open
                        .get(&line_of(&probe))
                        .is_some_and(|walls| {
                            walls.iter().any(|&(mouth, exit)| {
                                identifies(start - depth_along(&mouth))
                                    && end <= exit + IDENTIFY_LDU
                            })
                        });
                (!ends_at_an_exit).then_some((probe, f64::INFINITY))
            })
            .chain(through.iter().map(|(probe, _)| (*probe, f64::INFINITY)))
            .chain(
                blind
                    .iter()
                    .map(|(probe, ..)| *probe)
                    .filter(|probe| outermost(probe) || self.walls_start_at(solid, runs, probe))
                    .map(|probe| {
                        let until = exit_of(&probe)
                            .map_or(f64::INFINITY, |exit| -depth_along(&exit) - IDENTIFY_LDU);
                        (probe, until)
                    }),
            )
        {
            entrances
                .entry(line_of(&entrance))
                .or_default()
                .push((entrance, until));
        }
        let mut mouths = HashSet::new();
        let mut cut_off: Vec<CutOff> = Vec::new();
        for (probe, depth, piece_depth, exact_anchor) in blind {
            let inside_another_hole = !outermost(&probe)
                && (!self.walls_start_at(solid, runs, &probe)
                    || entrances.get(&line_of(&probe)).is_some_and(|outer| {
                        outer.iter().any(|(outer, until)| {
                            depth_along(&probe) < *until && reached_through(solid, &probe, outer)
                        })
                    }));
            if probe.radius == self.probe.radius {
                let (i, j) = plan_axes(probe.axis);
                mouths.insert((
                    probe.axis,
                    -probe.inward as i8,
                    key(probe.entrance[i]),
                    key(probe.entrance[j]),
                    key(probe.entrance[probe.axis]),
                ));
            }
            if inside_another_hole {
                inference.issues.push(Issue::Uninferred {
                    origin: probe.entrance,
                    reason: Uninferred::EntranceInsideCavity,
                });
                continue;
            }
            if let Some(exit) = exit_of(&probe) {
                cut_off.push((probe, exact_anchor, exit));
                continue;
            }
            let length = self
                .vocabulary
                .length(SectionShape::Round, depth)
                .unwrap_or(self.probe.reach);
            let pieces = solid.contributors(&probe, range, Some(piece_depth));
            let sections = self.hole_sections(
                runs,
                [Some(&probe), None],
                round_section(probe.radius, length),
            );
            let slide = sections.len() > 1;
            let hole = sectioned(
                Gender::Female,
                Caps::One,
                sections,
                ldraw_frame(probe.entrance, unit_axis(probe.axis, -probe.inward)),
                [false, slide],
                &pieces,
            );
            let across_the_open =
                walls_before_the_open
                    .get(&line_of(&probe))
                    .is_some_and(|walls| {
                        walls
                            .iter()
                            .any(|&(_, exit)| depth_along(&probe) > exit + IDENTIFY_LDU)
                    });
            if !across_the_open || !lies_inside(receptors, &finished(&hole, &mut Vec::new())) {
                self.keep(hole, exact_anchor, inference);
            }
        }
        self.through_holes(solid, runs, receptors, &through, &cut_off, inference);
        mouths
    }

    fn axles(&self, solid: &Solid, inference: &mut Inference) {
        let Some(axle) = &self.axle else {
            return;
        };
        let (found, missed) = axle.probe.find(solid);
        for (origin, miss) in missed {
            inference.issues.push(Issue::Uninferred {
                origin,
                reason: match miss {
                    AxleMiss::OffCentre { offset } => Uninferred::OffCentreCavity { offset },
                    AxleMiss::Sliding => Uninferred::SlidingCavity,
                },
            });
        }
        let mut through: HashMap<(usize, i64, i64), AxleEnds> = HashMap::new();
        let mut bare: HashMap<(usize, i64, i64), AxleEnds> = HashMap::new();
        let end_of =
            |lines: &mut HashMap<(usize, i64, i64), AxleEnds>, probe: Probe, angle: f64| {
                let (i, j) = plan_axes(probe.axis);
                let side = usize::from(probe.inward < 0.0);
                let ends = lines
                    .entry((probe.axis, key(probe.entrance[i]), key(probe.entrance[j])))
                    .or_default();
                if ends[side].is_none_or(|(kept, _)| depth_along(&probe) < depth_along(&kept)) {
                    ends[side] = Some((probe, angle));
                }
            };
        for feature in found {
            match feature {
                AxleFound::Hole {
                    probe,
                    angle,
                    depth: Some(depth),
                } => self.keep_axle(
                    axle_cylinder(
                        Gender::Female,
                        Caps::One,
                        [axle.female, depth],
                        axle_frame(probe.entrance, probe.axis, -probe.inward, angle),
                        false,
                        &solid.contributors(&probe, (0.0, depth), Some(depth)),
                    ),
                    inference,
                ),
                AxleFound::Hole {
                    probe,
                    angle,
                    depth: None,
                } => end_of(&mut through, probe, angle),
                AxleFound::Axle {
                    probe,
                    angle,
                    length: None,
                } => end_of(&mut bare, probe, angle),
                AxleFound::Axle {
                    probe,
                    angle,
                    length: Some(length),
                } => {
                    let mut root = probe.entrance;
                    root[probe.axis] += probe.inward * length;
                    self.keep_axle(
                        axle_cylinder(
                            Gender::Male,
                            Caps::One,
                            [axle.male, length],
                            axle_frame(root, probe.axis, probe.inward, angle),
                            false,
                            &solid.contributors(&probe, (0.0, length), None),
                        ),
                        inference,
                    );
                }
            }
        }
        let mut lines: Vec<(Gender, AxleEnds)> = by_key(through)
            .into_iter()
            .map(|e| (Gender::Female, e))
            .chain(by_key(bare).into_iter().map(|e| (Gender::Male, e)))
            .collect();
        brick_math::sort_by(&mut lines, |a, b| {
            let first = |e: &AxleEnds| e.iter().flatten().next().map(|(p, _)| p.entrance);
            first(&a.1)
                .partial_cmp(&first(&b.1))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for (gender, ends) in lines {
            let [Some((rising, angle)), Some((falling, _))] = ends else {
                for (probe, _) in ends.iter().flatten() {
                    inference.issues.push(Issue::Uninferred {
                        origin: probe.entrance,
                        reason: Uninferred::UnpairedThroughCavity {
                            radius: probe.radius,
                        },
                    });
                }
                continue;
            };
            let (low, high) = (rising.entrance[rising.axis], falling.entrance[falling.axis]);
            if high <= low + IDENTIFY_LDU {
                for probe in [rising, falling] {
                    inference.issues.push(Issue::Uninferred {
                        origin: probe.entrance,
                        reason: Uninferred::UnpairedThroughCavity {
                            radius: probe.radius,
                        },
                    });
                }
                continue;
            }
            let middle = [0, 1, 2].map(|k| (rising.entrance[k] + falling.entrance[k]) / 2.0);
            let size = match gender {
                Gender::Female => axle.female,
                Gender::Male => axle.male,
            };
            let span = (0.0, high - low);
            self.keep_axle(
                axle_cylinder(
                    gender,
                    Caps::None,
                    [size, high - low],
                    axle_frame(middle, rising.axis, 1.0, angle),
                    true,
                    &joined_pieces(
                        &solid.contributors(&rising, span, None),
                        &solid.contributors(&falling, span, None),
                    ),
                ),
                inference,
            );
        }
    }

    fn keep_axle(&self, mut connector: Connector, inference: &mut Inference) {
        let Shape::Cylinder { sections, .. } = &mut connector.shape else {
            return;
        };
        let (size, measured) = (sections[0].radius, sections[0].length);
        match self.vocabulary.length(SectionShape::Axle, measured) {
            Some(length) => {
                sections[0].length = length;
                self.keep(connector, None, inference);
            }
            None => self.unidentified(connector, size, measured, inference),
        }
    }

    fn counterbore(&self, runs: &[Run], mouth: &Probe) -> Option<Section> {
        let (i, j) = plan_axes(mouth.axis);
        let inward_walls = |radius: f64| {
            runs.iter()
                .filter(move |run| {
                    run.facing < 0.0
                        && run.axis == mouth.axis
                        && identifies(run.radius - radius)
                        && identifies(run.center[0] - mouth.entrance[i])
                        && identifies(run.center[1] - mouth.entrance[j])
                })
                .map(|run| {
                    let depths = [run.from, run.to]
                        .map(|at| (at - mouth.entrance[mouth.axis]) * mouth.inward);
                    (depths[0].min(depths[1]), depths[0].max(depths[1]))
                })
        };
        self.hole_ends
            .iter()
            .filter(|end| identifies(end.bore_radius - mouth.radius))
            .find_map(|end| {
                let (_, length) = inward_walls(end.counterbore_radius).find(|&(from, to)| {
                    identifies(from)
                        && inward_walls(end.bore_radius)
                            .any(|(bore_from, _)| identifies(bore_from - to))
                })?;
                Some(round_section(
                    end.counterbore_radius,
                    self.vocabulary.length(SectionShape::Round, length)?,
                ))
            })
    }

    fn walls_start_at(&self, solid: &Solid, runs: &[Run], mouth: &Probe) -> bool {
        let radius = self
            .counterbore(runs, mouth)
            .map_or(mouth.radius, |counterbore| counterbore.radius);
        walls_start_at(solid, &Probe { radius, ..*mouth })
    }

    fn hole_sections(
        &self,
        runs: &[Run],
        [first, last]: [Option<&Probe>; 2],
        bore: Section,
    ) -> Vec<Section> {
        let counterbores =
            [first, last].map(|mouth| mouth.and_then(|mouth| self.counterbore(runs, mouth)));
        let widened: f64 = counterbores.iter().flatten().map(|s| s.length).sum();
        let Some(length) = self
            .vocabulary
            .length(SectionShape::Round, bore.length - widened)
        else {
            return vec![bore];
        };
        let [front, back] = counterbores;
        front
            .into_iter()
            .chain([Section { length, ..bore }])
            .chain(back)
            .collect()
    }

    fn exits_into_the_open(
        &self,
        solid: &Solid,
        runs: &[Run],
        (candidates, centers, columns): Columns,
        through: &[(Probe, Option<ExactPoint>)],
        blind: &[BlindMouth],
    ) -> HashMap<Place, Probe> {
        let mut exits_on: HashMap<Column, Vec<&(Probe, Option<ExactPoint>)>> = HashMap::new();
        for mouth in through {
            exits_on.entry(column_of(&mouth.0)).or_default().push(mouth);
        }
        let mut found = HashMap::new();
        for (mouth, depth, ..) in blind {
            let opposite = column_of(&Probe {
                inward: -mouth.inward,
                ..*mouth
            });
            let Some(exits) = exits_on.get(&opposite) else {
                continue;
            };
            let along = |probe: &Probe| {
                (probe.entrance[mouth.axis] - mouth.entrance[mouth.axis]) * mouth.inward
            };
            let mut exits: Vec<_> = exits
                .iter()
                .filter(|(exit, _)| {
                    let span = along(exit);
                    span > IDENTIFY_LDU
                        && *depth - span > 2.0 * mouth.radius + IDENTIFY_LDU
                        && self.vocabulary.length(SectionShape::Round, span).is_some()
                })
                .collect();
            brick_math::sort_by(&mut exits, |a, b| along(&a.0).total_cmp(&along(&b.0)));
            let (i, j) = plan_axes(mouth.axis);
            for (exit, exact_exit) in exits {
                if !self.walls_start_at(solid, runs, exit) {
                    continue;
                }
                let from = along(exit);
                let mut ahead: Vec<usize> = columns[&column_of(mouth)]
                    .iter()
                    .copied()
                    .filter(|&index| {
                        let at = along(&candidates[index]);
                        at > from + IDENTIFY_LDU && at < *depth - IDENTIFY_LDU
                    })
                    .collect();
                brick_math::sort_by(&mut ahead, |a, b| {
                    along(&candidates[*a]).total_cmp(&along(&candidates[*b]))
                });
                let Some(far) = ahead
                    .into_iter()
                    .find(|&index| self.walls_start_at(solid, runs, &candidates[index]))
                else {
                    break;
                };
                let gap = along(&candidates[far]) - from;
                if gap <= 2.0 * mouth.radius + IDENTIFY_LDU {
                    continue;
                }
                let (center, exact_far) = &centers[far];
                let ends = exact_exit
                    .as_ref()
                    .zip(exact_far.as_ref())
                    .map(|(exit_at, far_at)| (exit_at[mouth.axis].clone(), far_at.clone()));
                let open = solid.slab(
                    mouth.axis,
                    mouth.inward,
                    exit.entrance[mouth.axis],
                    (IDENTIFY_LDU, gap - IDENTIFY_LDU),
                    ends,
                    outward_wall,
                );
                if !solid.enclosed(
                    &open,
                    [mouth.entrance[i], mouth.entrance[j]],
                    center,
                    outward_wall,
                ) {
                    found.insert(place_of(mouth), *exit);
                    break;
                }
            }
        }
        found
    }

    fn through_holes(
        &self,
        solid: &Solid,
        runs: &[Run],
        receptors: &[MatingFace],
        through: &[(Probe, Option<ExactPoint>)],
        cut_off: &[CutOff],
        inference: &mut Inference,
    ) {
        let range = (IDENTIFY_LDU, self.probe.reach - IDENTIFY_LDU);
        let mut lines: HashMap<(usize, i64, i64, i64), Vec<Probe>> = HashMap::new();
        let mut exact_entrances: HashMap<([i64; 3], i64), ExactPoint> = HashMap::new();
        for (probe, exact) in through
            .iter()
            .map(|(p, e)| (p, e))
            .chain(cut_off.iter().map(|(p, e, _)| (p, e)))
        {
            if let Some(exact) = exact {
                exact_entrances
                    .entry((probe.entrance.map(key), key(probe.radius)))
                    .or_insert_with(|| exact.clone());
            }
        }
        let mut taken: HashSet<Place> = HashSet::new();
        let mut holes: Vec<(HoleEnds, bool)> = Vec::new();
        for &(mouth, _, exit) in cut_off {
            taken.insert(place_of(&exit));
            let ends = if mouth.inward > 0.0 {
                [Some(mouth), Some(exit)]
            } else {
                [Some(exit), Some(mouth)]
            };
            holes.push((ends, true));
        }
        for (probe, _) in through {
            if taken.contains(&place_of(probe)) {
                continue;
            }
            let (i, j) = plan_axes(probe.axis);
            lines
                .entry((
                    probe.axis,
                    key(probe.entrance[i]),
                    key(probe.entrance[j]),
                    key(probe.radius),
                ))
                .or_default()
                .push(*probe);
        }
        let exact_of = |probe: &Probe| {
            exact_entrances
                .get(&(probe.entrance.map(key), key(probe.radius)))
                .cloned()
        };
        let mut lines = by_key(lines);
        let mut gaps: HashMap<(usize, i64, i64), Vec<[Probe; 2]>> = HashMap::new();
        for mouths in &mut lines {
            brick_math::sort_by(mouths, |a, b| {
                a.entrance[a.axis].total_cmp(&b.entrance[b.axis])
            });
            let inner: Vec<Probe> = mouths
                .iter()
                .filter(|mouth| self.walls_start_at(solid, runs, mouth))
                .copied()
                .collect();
            for facing in inner.windows(2) {
                let [near, far] = [facing[0], facing[1]];
                let (from, to) = (near.entrance[near.axis], far.entrance[far.axis]);
                if near.inward < 0.0
                    && far.inward > 0.0
                    && to - from > 2.0 * near.radius + IDENTIFY_LDU
                {
                    gaps.entry((near.axis, key(from), key(to)))
                        .or_default()
                        .push([near, far]);
                }
            }
        }
        let mut across_the_open: HashMap<Place, Probe> = HashMap::new();
        for facing in by_key(gaps) {
            let [near, far] = facing[0];
            let (from, to) = (near.entrance[near.axis], far.entrance[far.axis]);
            let ends = exact_of(&near)
                .zip(exact_of(&far))
                .map(|(near_at, far_at)| (near_at[near.axis].clone(), far_at[far.axis].clone()));
            let depths = (IDENTIFY_LDU, to - from - IDENTIFY_LDU);
            let gap = solid.slab(near.axis, 1.0, from, depths, ends, outward_wall);
            let (i, j) = plan_axes(near.axis);
            for [near, far] in facing {
                let center = [near.entrance[i], near.entrance[j]];
                let exact_center = exact_of(&near).map_or_else(
                    || center.map(Exact::from_f64),
                    |at| [at[i].clone(), at[j].clone()],
                );
                if !solid.enclosed(&gap, center, &exact_center, outward_wall) {
                    across_the_open.insert(place_of(&near), far);
                }
            }
        }
        let readable = |ends: &HoleEnds| {
            ends[0].zip(ends[1]).is_some_and(|(rising, falling)| {
                let span = falling.entrance[falling.axis] - rising.entrance[rising.axis];
                span > IDENTIFY_LDU && self.vocabulary.length(SectionShape::Round, span).is_some()
            })
        };
        for mouths in lines {
            let whole = [
                mouths.iter().find(|mouth| mouth.inward > 0.0).copied(),
                mouths.iter().rfind(|mouth| mouth.inward < 0.0).copied(),
            ];
            let mut apart = Vec::new();
            let mut hole = whole;
            for near in mouths {
                if let Some(&far) = across_the_open.get(&place_of(&near)) {
                    apart.push([hole[0].replace(far), Some(near)]);
                }
            }
            let split = !apart.is_empty();
            apart.push(hole);
            if split && apart.iter().all(readable) {
                holes.extend(apart.into_iter().map(|piece| (piece, true)));
            } else {
                holes.push((whole, false));
            }
        }
        brick_math::sort_by(&mut holes, |a, b| {
            let first = |(e, _): &(HoleEnds, bool)| e.iter().flatten().next().map(|p| p.entrance);
            first(a)
                .partial_cmp(&first(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for (ends, split) in holes {
            let [Some(rising), Some(falling)] = ends else {
                for probe in ends.iter().flatten() {
                    inference.issues.push(Issue::Uninferred {
                        origin: probe.entrance,
                        reason: Uninferred::UnpairedThroughCavity {
                            radius: probe.radius,
                        },
                    });
                }
                continue;
            };
            let (low, high) = (rising.entrance[rising.axis], falling.entrance[falling.axis]);
            if high <= low + IDENTIFY_LDU {
                for probe in [rising, falling] {
                    inference.issues.push(Issue::Uninferred {
                        origin: probe.entrance,
                        reason: Uninferred::UnpairedThroughCavity {
                            radius: probe.radius,
                        },
                    });
                }
                continue;
            }
            let span = high - low;
            let middle = [0, 1, 2].map(|k| (rising.entrance[k] + falling.entrance[k]) / 2.0);
            let frame = ldraw_frame(middle, unit_axis(rising.axis, 1.0));
            let pieces = joined_pieces(
                &solid.contributors(&rising, range, None),
                &solid.contributors(&falling, range, None),
            );
            let exact_middle = exact_of(&rising)
                .zip(exact_of(&falling))
                .map(|(a, b)| exact_midpoint(&a, &b));
            match self.vocabulary.length(SectionShape::Round, span) {
                Some(length) => {
                    let sections = self.hole_sections(
                        runs,
                        [Some(&falling), Some(&rising)],
                        round_section(rising.radius, length),
                    );
                    let slide = sections.len() > 1;
                    let hole = sectioned(
                        Gender::Female,
                        Caps::None,
                        sections,
                        frame,
                        [true, slide],
                        &pieces,
                    );
                    if !split || !lies_inside(receptors, &finished(&hole, &mut Vec::new())) {
                        self.keep(hole, exact_middle, inference);
                    }
                }
                None => self.unidentified(
                    cylinder(
                        Gender::Female,
                        Caps::None,
                        rising.radius,
                        span,
                        frame,
                        true,
                        &pieces,
                    ),
                    rising.radius,
                    span,
                    inference,
                ),
            }
        }
    }
}

const UPRIGHT: usize = 1;

fn same_axis(a: &RoundSurface, b: &RoundSurface) -> bool {
    a.axis == b.axis
        && identifies(a.center[0] - b.center[0])
        && identifies(a.center[1] - b.center[1])
}

fn same_surface(faceted: &RoundSurface, copied: &RoundSurface) -> bool {
    same_axis(faceted, copied)
        && faceted.facing == copied.facing
        && match (faceted.shape, copied.shape) {
            (
                RoundShape::Wall { radius, from, to },
                RoundShape::Wall {
                    radius: copied_radius,
                    from: copied_from,
                    to: copied_to,
                },
            ) => {
                identifies(radius - copied_radius)
                    && identifies(from - copied_from)
                    && identifies(to - copied_to)
            }
            (
                RoundShape::Annulus { inner, outer, at },
                RoundShape::Annulus {
                    inner: copied_inner,
                    outer: copied_outer,
                    at: copied_at,
                },
            ) => {
                identifies(inner - copied_inner)
                    && identifies(outer - copied_outer)
                    && identifies(at - copied_at)
            }
            _ => false,
        }
}

struct CopyFrame {
    axis: usize,
    center: [f64; 2],
    origin: f64,
    stretch: f64,
}

impl CopyFrame {
    fn fitting(unit: &RoundSurface, faceted: &RoundSurface, toward: f64) -> Option<CopyFrame> {
        let (
            RoundShape::Wall { radius, from, to },
            RoundShape::Wall {
                radius: faceted_radius,
                from: faceted_from,
                to: faceted_to,
            },
        ) = (unit.shape, faceted.shape)
        else {
            return None;
        };
        if !identifies(radius - faceted_radius) || unit.facing != faceted.facing || to <= from {
            return None;
        }
        let stretch = toward * (faceted_to - faceted_from) / (to - from);
        let start = if toward > 0.0 {
            faceted_from
        } else {
            faceted_to
        };
        Some(CopyFrame {
            axis: faceted.axis,
            center: faceted.center,
            origin: start - stretch * from,
            stretch,
        })
    }

    fn along(&self, unit: f64) -> f64 {
        self.origin + self.stretch * unit
    }

    fn placed(&self, unit: &RoundSurface) -> RoundSurface {
        let shape = match unit.shape {
            RoundShape::Wall { radius, from, to } => {
                let (a, b) = (self.along(from), self.along(to));
                RoundShape::Wall {
                    radius,
                    from: a.min(b),
                    to: a.max(b),
                }
            }
            RoundShape::Annulus { inner, outer, at } => RoundShape::Annulus {
                inner,
                outer,
                at: self.along(at),
            },
        };
        let facing = match unit.shape {
            RoundShape::Wall { .. } => unit.facing,
            RoundShape::Annulus { .. } => unit.facing.map(|f| f * self.stretch.signum()),
        };
        RoundSurface {
            axis: self.axis,
            center: self.center,
            shape,
            facing,
            ..unit.clone()
        }
    }

    fn placement(&self) -> Affine {
        let (i, j) = plan_axes(self.axis);
        let (x, y, z) = (
            unit_axis(j, 1.0),
            unit_axis(self.axis, self.stretch),
            unit_axis(i, 1.0),
        );
        Affine::from_ldraw(
            point_on(self.axis, self.center, self.origin),
            [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]],
        )
    }
}

struct WholeBore {
    length: f64,
    pieces: Vec<u16>,
    walls: Vec<DrawnWall>,
}

impl WholeBore {
    fn of(walls: &[InwardWall], probe: &Probe, mouth: &Band) -> WholeBore {
        let (i, j) = plan_axes(probe.axis);
        let coaxial: Vec<&Band> = walls
            .iter()
            .filter(|InwardWall { axis, band }| {
                *axis == probe.axis
                    && identifies(band.radius - mouth.radius)
                    && identifies(band.center[0] - probe.entrance[i])
                    && identifies(band.center[1] - probe.entrance[j])
            })
            .map(|InwardWall { band, .. }| band)
            .collect();
        let span = |band: &Band| {
            let at = probe.entrance[probe.axis];
            let (a, b) = (
                (band.from - at) * probe.inward,
                (band.to - at) * probe.inward,
            );
            (a.min(b), a.max(b))
        };
        let mut stops: Vec<f64> = coaxial
            .iter()
            .flat_map(|band| {
                let (low, high) = span(band);
                [low, high]
            })
            .filter(|&stop| stop > IDENTIFY_LDU)
            .collect();
        brick_math::sort_by(&mut stops, f64::total_cmp);
        let mut length = 0.0;
        let mut pieces = Vec::new();
        let mut drawn = Vec::new();
        for stop in stops {
            if stop <= length + IDENTIFY_LDU {
                continue;
            }
            let middle = (length + stop) / 2.0;
            let covering: Vec<&Band> = coaxial
                .iter()
                .copied()
                .filter(|band| {
                    let (low, high) = span(band);
                    low < middle && middle < high
                })
                .collect();
            let arcs: Option<Vec<ArcSpan>> = covering
                .iter()
                .map(|band| band.arcs.as_deref())
                .collect::<Option<Vec<_>>>()
                .map(|arcs| arcs.concat());
            if !arcs.as_deref().is_some_and(holds_half_circle) {
                break;
            }
            for band in covering {
                pieces = joined_pieces(&pieces, &band.pieces);
                for wall in &band.walls {
                    if !drawn.contains(wall) {
                        drawn.push(wall.clone());
                    }
                }
            }
            length = stop;
        }
        WholeBore {
            length,
            pieces,
            walls: drawn,
        }
    }
}

fn plan_reach(radius: f64) -> f64 {
    radius + HALF_GRID_LDU + IDENTIFY_LDU
}

pub(super) fn axle_section<L: Library + ?Sized>(
    library: &L,
    probe_part: &str,
) -> Result<Profile, String> {
    let path = resolve_reference(library, Lod::Standard, probe_part)
        .ok_or(format!("axle probe {probe_part} is not in the library"))?;
    let borrowed = Borrowed(library);
    let flattened = Flattener::new(&borrowed, Lod::Standard, &[])
        .flatten(&path)
        .map_err(|e| format!("axle probe {probe_part}: {e:?}"))?;
    let level = flattened
        .triangles
        .first()
        .map(|t| t.points[0][1])
        .ok_or(format!("axle probe {probe_part} has no faces"))?;
    if flattened
        .triangles
        .iter()
        .flat_map(|t| t.points.iter())
        .any(|p| !identifies(p[1] - level))
    {
        return Err(format!("axle probe {probe_part} is not a flat section"));
    }
    let triangles: Vec<[[f64; 2]; 3]> = flattened
        .triangles
        .iter()
        .map(|t| t.points.map(|p| [p[0], p[2]]))
        .collect();
    Profile::from_triangles(&triangles, IDENTIFY_LDU)
        .map_err(|e| format!("axle probe {probe_part}: {e}"))
}

pub(super) fn by_key<K: Ord, V>(map: HashMap<K, V>) -> Vec<V> {
    let mut entries: Vec<(K, V)> = map.into_iter().collect();
    brick_math::sort_by(&mut entries, |a, b| a.0.cmp(&b.0));
    entries.into_iter().map(|(_, value)| value).collect()
}

fn runs(
    walls: HashMap<WallKey, Vec<Band>>,
    issues: &mut Vec<Issue>,
) -> (Vec<Run>, Vec<InwardWall>) {
    let mut runs = Vec::new();
    let mut inward_walls = Vec::new();
    let mut walls: Vec<(WallKey, Vec<Band>)> = walls.into_iter().collect();
    brick_math::sort_by_key(&mut walls, |(key, _)| *key);
    for ((axis, _, _, _, facing), mut pieces) in walls {
        brick_math::sort_by(&mut pieces, |a, b| {
            a.from.total_cmp(&b.from).then(a.to.total_cmp(&b.to))
        });
        let mut bands: Vec<Band> = Vec::new();
        for piece in pieces {
            match bands.last_mut() {
                Some(band)
                    if identifies(band.from - piece.from) && identifies(band.to - piece.to) =>
                {
                    match (&mut band.arcs, piece.arcs) {
                        (Some(arcs), Some(more)) => arcs.extend(more),
                        _ => band.arcs = None,
                    }
                    band.ends = spanning(band.ends.take(), piece.ends);
                    band.pieces = joined_pieces(&band.pieces, &piece.pieces);
                    band.walls.extend(piece.walls);
                }
                _ => bands.push(piece),
            }
        }
        let mut current: Option<Run> = None;
        for band in bands {
            if facing < 0 {
                inward_walls.push(InwardWall {
                    axis,
                    band: band.clone(),
                });
            }
            let covered = band.arcs.as_ref().is_some_and(|arcs| covers_exactly(arcs));
            let exact_center = band.exact_center.clone().filter(|_| covered);
            let Some(exact_center) = exact_center else {
                let open = band.arcs.as_deref().map_or(0.0, arc_length);
                if facing < 0 && open > std::f64::consts::PI {
                    issues.push(Issue::Uninferred {
                        origin: point_on(axis, band.center, band.from),
                        reason: Uninferred::OpenArc {
                            radius: band.radius,
                        },
                    });
                }
                continue;
            };
            match current.as_mut() {
                Some(run) if band.from <= run.to + IDENTIFY_LDU => {
                    run.to = run.to.max(band.to);
                    run.ends = spanning(run.ends.take(), band.ends);
                    run.pieces = joined_pieces(&run.pieces, &band.pieces);
                }
                _ => {
                    runs.extend(current.take());
                    current = Some(Run {
                        axis,
                        center: band.center,
                        exact_center,
                        radius: band.radius,
                        from: band.from,
                        to: band.to,
                        ends: band.ends,
                        facing: f64::from(facing),
                        pieces: band.pieces,
                    });
                }
            }
        }
        runs.extend(current);
    }
    brick_math::sort_by(&mut runs, |a, b| {
        (a.axis, a.center, a.from, a.radius, a.facing)
            .partial_cmp(&(b.axis, b.center, b.from, b.radius, b.facing))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    (runs, inward_walls)
}

fn rooted(solid: &Solid, run: &Run) -> (bool, bool) {
    let probe = Probe {
        axis: run.axis,
        inward: 1.0,
        entrance: point_on(run.axis, run.center, run.from),
        radius: run.radius,
    };
    let rim = (run.radius, run.radius);
    (
        solid.stands_on(&probe, 0.0, rim, 1.0),
        solid.stands_on(&probe, run.to - run.from, rim, -1.0),
    )
}

fn report_unanchored(slab: &Slab, inference: &mut Inference) {
    if let Some(boundary) = &slab.unanchored_boundary {
        inference.issues.push(Issue::Uninferred {
            origin: boundary.origin,
            reason: Uninferred::SlabBoundaryWithoutExactPlane {
                distance: boundary.distance,
            },
        });
    }
}

type ExactPoint = [Exact; 3];

fn exact_point_on(axis: usize, center: &Direction, along: &Exact) -> ExactPoint {
    let (i, j) = plan_axes(axis);
    let mut point = [Exact::zero(), Exact::zero(), Exact::zero()];
    point[axis] = along.clone();
    point[i] = center[0].clone();
    point[j] = center[1].clone();
    point
}

fn reach_ends(
    probe: &Probe,
    exact_at: &Option<Exact>,
    exact_reach: &Option<Exact>,
) -> Option<(Exact, Exact)> {
    exact_at
        .clone()
        .zip(exact_reach.clone())
        .map(|(near, reach)| {
            let far = if probe.inward > 0.0 {
                near.add(&reach)
            } else {
                near.sub(&reach)
            };
            (near, far)
        })
}

fn holds_half_circle(arcs: &[ArcSpan]) -> bool {
    let both: Vec<ArcSpan> = arcs
        .iter()
        .cloned()
        .chain(arcs.iter().map(half_turned))
        .collect();
    covers_exactly(&both)
}

fn exact_entrance(probe: &Probe, center: &Direction, at: &Option<Exact>) -> Option<ExactPoint> {
    at.as_ref().map(|at| exact_point_on(probe.axis, center, at))
}

fn exact_midpoint(a: &ExactPoint, b: &ExactPoint) -> ExactPoint {
    let half = Decimal::parse("0.5")
        .expect("one half prints as a decimal")
        .exact();
    [0, 1, 2].map(|k| a[k].add(&b[k]).mul(&half))
}

fn lattice_coordinate(measured: f64, exact: Option<&Exact>) -> Option<f64> {
    let per_ldu = f64::from(SIXTEENTHS_PER_LDU);
    match exact
        .and_then(Exact::small_decimal)
        .map(|(units, scale)| decimal_sixteenths(units, scale))
    {
        Some(Ok(steps)) => steps.map(|steps| steps as f64 / per_ldu + 0.0),
        Some(Err(_)) | None => sixteenth(measured),
    }
}

fn exact_order(a: Exact, b: Exact) -> (Exact, Exact) {
    if a.compare(&b) == Ordering::Greater {
        (b, a)
    } else {
        (a, b)
    }
}

fn spanning(a: Option<(Exact, Exact)>, b: Option<(Exact, Exact)>) -> Option<(Exact, Exact)> {
    let ((a_low, a_high), (b_low, b_high)) = (a?, b?);
    Some((exact_order(a_low, b_low).0, exact_order(a_high, b_high).1))
}

type FlankKey = (usize, i64, i64, Option<[String; 2]>);

type ExactEntrance = (Direction, Option<Exact>);

struct Candidates {
    probes: Vec<Probe>,
    centers: Vec<ExactEntrance>,
    merged: Vec<Vec<(Probe, ExactEntrance)>>,
}

fn exact_key(ends: &Option<(Exact, Exact)>) -> Option<[String; 2]> {
    ends.as_ref()
        .map(|(low, high)| [low.canonical(), high.canonical()])
}

fn outward_wall(surface: &RoundSurface) -> bool {
    surface.is_wall() && surface.facing == Some(1.0)
}

fn off_centre(travel: &[f64]) -> Option<f64> {
    let opposite = |a: &[f64; 2], b: &[f64; 2]| a[0] == -b[0] && a[1] == -b[1];
    let worst = LATTICE_STEPS
        .iter()
        .enumerate()
        .flat_map(|(i, step)| {
            LATTICE_STEPS
                .iter()
                .enumerate()
                .skip(i + 1)
                .filter(move |(_, other)| opposite(step, other))
                .map(move |(j, _)| (travel[i] - travel[j]).abs() / 2.0)
        })
        .fold(0.0, f64::max);
    (!identifies(worst)).then_some(worst)
}

fn round_section(radius: f64, length: f64) -> Section {
    Section {
        shape: SectionShape::Round,
        radius,
        length,
    }
}

fn cylinder(
    gender: Gender,
    caps: Caps,
    radius: f64,
    length: f64,
    placement: Affine,
    center: bool,
    pieces: &[u16],
) -> Connector {
    sectioned(
        gender,
        caps,
        vec![round_section(radius, length)],
        placement,
        [center, false],
        pieces,
    )
}

fn axle_cylinder(
    gender: Gender,
    caps: Caps,
    [radius, length]: [f64; 2],
    placement: Affine,
    center: bool,
    pieces: &[u16],
) -> Connector {
    sectioned(
        gender,
        caps,
        vec![Section {
            shape: SectionShape::Axle,
            radius,
            length,
        }],
        placement,
        [center, true],
        pieces,
    )
}

fn sectioned(
    gender: Gender,
    caps: Caps,
    sections: Vec<Section>,
    placement: Affine,
    [center, slide]: [bool; 2],
    pieces: &[u16],
) -> Connector {
    Connector {
        source: Source::Inferred,
        status: Status::Unverified,
        id: None,
        group: None,
        shape: Shape::Cylinder {
            gender,
            sections,
            caps,
            center,
            slide,
            scaling: Scaling::Fixed,
        },
        placement,
        grid: None,
        pieces: if pieces.is_empty() {
            vec![NO_PIECE]
        } else {
            pieces.to_vec()
        },
    }
}

fn axle_frame(origin: Vec3, axis: usize, toward: f64, angle: f64) -> Affine {
    let (i, j) = plan_axes(axis);
    let mut x = [0.0; 3];
    x[i] = cos(angle);
    x[j] = sin(angle);
    let y = unit_axis(axis, toward);
    let z = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ];
    Affine::from_ldraw(
        origin,
        [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]],
    )
}
