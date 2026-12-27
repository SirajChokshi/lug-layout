use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::rc::Rc;

use num_bigint::BigInt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::compile::{standard_rolling, stud_roundness, CompileError};

use crate::rolling::{read_rolling, Roundness};
use crate::wheelset::{wheelsets, WheelsetProfile};
use brick_connect::{
    FaceSection, Gender, Mate, MatingFace, SnapShape, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS,
    ROUND, SPHERE,
};
use brick_ldraw::flatten::{FlattenError, Flattened, Flattener, Triangle};
use brick_ldraw::library::{Library, Lod};
use brick_ldraw::malformed::{describe_malformed, MalformedGeometry};
use brick_ldraw::model::ModelInstance;
use brick_ldraw::pieces::PieceNumbering;
use brick_math::affine::{Affine, Vec3};
use brick_math::exact::ExactRational;
use brick_math::identify::sixteenths;
use brick_math::trig::{atan2, planar_length};
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::vec3::{
    axis_unit, direction_sign, direction_unit, dot, ldraw_point_to_y_up, midpoint, norm, origin,
    rotate, scale, sub,
};
use brick_solid::coaxial::{
    across, assembled_pieces, clusters, joined_assemblies, map_line, spindle, Assembly, BandStep,
    Piece, RadicalSum, RollingSurface, Spindle,
};
use brick_solid::pose::{
    clip_slab, component, corners, enclosing, heading_bounds, identified_pose, inverse,
    lies_within, overlap_along, plan_axes, plan_overlap_area, shared_box, stands_over,
    triangle_bounds, volume, world_bounds,
};

pub const CONTACT_OVERLAP_LDU: f64 = 2.0;
const PIN_CLEARANCE_LDU: f64 = 20.0;
const OBSOLETE_TITLE_MARK: &str = "(Obsolete)";
const MAX_RAIL_DECIMAL_PLACES: u32 = 9;
const HALVES: i32 = 2;
const HALF_SIXTEENTHS_PER_LDU: i32 = HALVES * SIXTEENTHS_PER_LDU;
const UPWARD: u8 = 2;
const LATTICE_AXES: usize = 3;
const SEATED_SIXTEENTHS: i32 = 0;

#[derive(Clone, Debug, PartialEq)]
pub struct PartFace {
    pub gender: Gender,
    pub origin: [i32; 3],
    pub direction: u8,
    pub caps: u8,
    pub slide: bool,
    pub group: Option<String>,
    pub sections: Vec<FaceSection>,
    pub piece: u16,
}

impl PartFace {
    pub fn of(face: &MatingFace) -> Option<PartFace> {
        Some(PartFace {
            gender: face.gender,
            origin: face.sixteenths?,
            direction: face.direction?,
            caps: face.caps,
            slide: face.slide,
            group: face.group.clone().filter(|token| !token.is_empty()),
            sections: face.sections.clone(),
            piece: face.piece,
        })
    }

    fn shape(&self) -> Option<SnapShape> {
        SnapShape::new(self.caps, self.slide, self.group.as_deref(), &self.sections).ok()
    }

    fn touches_only(&self) -> bool {
        !self.sections.is_empty() && self.sections.iter().all(|section| section.length == 0.0)
    }

    fn spins_freely(&self) -> bool {
        !self.sections.is_empty()
            && self.sections.iter().all(|section| {
                section.code == ROUND
                    || section.code == SPHERE
                    || matches!(section.code, FLARE_JOINS_PREVIOUS | FLARE_JOINS_NEXT)
            })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RailHeadBand {
    pub rail_part: String,
    pub inner: f64,
    pub outer: f64,
    pub tightest_curve: Option<f64>,
    head: (ExactRational, ExactRational),
}

fn plain_decimal(text: &str) -> Option<ExactRational> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    let digits = |part: &str| part.bytes().all(|byte| byte.is_ascii_digit());
    if whole.is_empty() || !digits(whole) || !digits(fraction) {
        return None;
    }
    let places = u32::try_from(fraction.len())
        .ok()
        .filter(|&places| places <= MAX_RAIL_DECIMAL_PLACES)?;
    let units = format!("{whole}{fraction}").parse::<BigInt>().ok()?;
    ExactRational::new(units, BigInt::from(10u32).pow(places))
}

impl RailHeadBand {
    pub fn from_decimals(rail_part: &str, inner: &str, outer: &str) -> Result<Self, String> {
        let ldu = |text: &str| {
            text.parse::<f64>()
                .ok()
                .filter(|value| value.is_finite())
                .ok_or_else(|| format!("rail {rail_part}: {text:?} is not a decimal LDU value"))
        };
        let exact = |text: &str| {
            plain_decimal(text).ok_or_else(|| {
                format!("rail {rail_part}: {text:?} is not a plain non-negative decimal LDU value")
            })
        };
        let head = (exact(inner)?, exact(outer)?);
        if head.0.compare(&head.1) != Ordering::Less {
            return Err(format!(
                "rail {rail_part}: its head band {inner}..{outer} is empty"
            ));
        }
        Ok(RailHeadBand {
            rail_part: rail_part.to_string(),
            inner: ldu(inner)?,
            outer: ldu(outer)?,
            tightest_curve: None,
            head,
        })
    }

    pub fn with_tightest_curve(self, radius: Option<f64>) -> Result<Self, String> {
        match radius {
            Some(radius) if !(radius.is_finite() && radius > 0.0) => Err(format!(
                "rail {}: its tightest curve radius {radius} is not a positive LDU value",
                self.rail_part
            )),
            _ => Ok(RailHeadBand {
                tightest_curve: radius,
                ..self
            }),
        }
    }

    pub fn from_rationals(
        rail_part: &str,
        inner: ExactRational,
        outer: ExactRational,
    ) -> Result<Self, String> {
        if inner.sign() == Ordering::Less || inner.compare(&outer) != Ordering::Less {
            return Err(format!(
                "rail {rail_part}: a head band must run outward from the centre side"
            ));
        }
        Ok(RailHeadBand {
            rail_part: rail_part.to_string(),
            inner: inner.to_f64(),
            outer: outer.to_f64(),
            tightest_curve: None,
            head: (inner, outer),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct Bogie<Instances = Vec<usize>> {
    pub instances: Instances,
    pub pivot: Vec3,
    pub axles: Vec<Vec3>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct Wheelset {
    pub instance: usize,
    pub centre: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct Coupler {
    pub instance: usize,
    pub face: Vec3,
    pub bogie: Option<usize>,
    pub obsolete_sources: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct RailContact {
    pub rail_part: String,
    pub rail_top_y: f64,
    #[serde(rename = "spreadLdu")]
    pub spread: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct Guide {
    pub bogie: Option<usize>,
    pub at: Vec3,
    pub articulated: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub struct Vehicle<Instances = Vec<usize>> {
    pub origin: [f64; 2],
    pub yaw: f64,
    pub guides: [Guide; 2],
    pub body: Instances,
    pub bogies: Vec<Bogie<Instances>>,
    pub fixed_axles: Vec<Vec3>,
    pub wheelsets: Vec<Wheelset>,
    pub front_coupler: Option<Coupler>,
    pub rear_coupler: Option<Coupler>,
    pub rail_contacts: Vec<RailContact>,
    pub ends: [f64; 2],
}

impl Vehicle {
    pub fn with_instances<Instances>(
        &self,
        body: Instances,
        bogie_instances: impl IntoIterator<Item = Instances>,
    ) -> Vehicle<Instances> {
        Vehicle {
            origin: self.origin,
            yaw: self.yaw,
            guides: self.guides.clone(),
            body,
            bogies: self
                .bogies
                .iter()
                .zip(bogie_instances)
                .map(|(bogie, instances)| Bogie {
                    instances,
                    pivot: bogie.pivot,
                    axles: bogie.axles.clone(),
                })
                .collect(),
            fixed_axles: self.fixed_axles.clone(),
            wheelsets: self.wheelsets.clone(),
            front_coupler: self.front_coupler.clone(),
            rear_coupler: self.rear_coupler.clone(),
            rail_contacts: self.rail_contacts.clone(),
            ends: self.ends,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CurveClearance {
    pub rail_part: String,
    pub radius: f64,
    pub along: f64,
    pub offset: f64,
    pub reach: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct NearMiss {
    pub part: String,
    pub other: String,
    pub across: f64,
    pub along: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum VehicleError {
    Flatten(FlattenError),
    Malformed {
        findings: Vec<MalformedGeometry>,
    },
    Compile(CompileError),
    NoStudRing,
    UnseparatedWheels {
        part: String,
    },
    WheelsNotMirrored {
        part: String,
    },
    TooFewGuides {
        guides: usize,
    },
    BogieUnderManyBodies {
        bodies: usize,
    },
    BodyOnBody,
    SharedBogieInside,
    CouplerAtJoint {
        part: String,
    },
    OffTheRails(CurveClearance),
    RunningGearCannotCarry {
        supports: Supports,
    },
    DuplicateCoupler {
        part: String,
    },
    Misjoined {
        reason: Box<VehicleError>,
        miss: NearMiss,
    },
}

fn counted(count: usize, one: &str, many: &str) -> String {
    match count {
        0 => format!("no {many}"),
        1 => format!("1 {one}"),
        _ => format!("{count} {many}"),
    }
}

impl std::fmt::Display for VehicleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VehicleError::Flatten(error) => write!(f, "vehicle geometry: {error:?}"),
            VehicleError::Malformed { findings } => {
                write!(f, "vehicle geometry: {}", describe_malformed(findings))
            }
            VehicleError::Compile(error) => write!(f, "vehicle geometry: {error}"),
            VehicleError::NoStudRing => write!(
                f,
                "vehicle geometry: the stud primitives draw no closed round ring to read rolling surfaces by"
            ),
            VehicleError::UnseparatedWheels { part } => write!(
                f,
                "{part} has a wheelset profile, but no separate wheel moulding on each side of its centre"
            ),
            VehicleError::WheelsNotMirrored { part } => write!(
                f,
                "{part} has a wheelset profile, but its two wheel mouldings are not placed as mirror images about its centre"
            ),
            VehicleError::TooFewGuides { guides } => write!(
                f,
                "a body in it stands on {}, but a body needs two apart along it to stay on the rails",
                counted(*guides, "wheelset or bogie pivot", "wheelsets or bogie pivots")
            ),
            VehicleError::BogieUnderManyBodies { bodies } => write!(
                f,
                "a bogie in it carries {bodies} bodies, but a bogie turns under one or two"
            ),
            VehicleError::BodyOnBody => write!(
                f,
                "a body in it turns on a pivot of another body rather than on a bogie"
            ),
            VehicleError::SharedBogieInside => write!(
                f,
                "two bodies in it share a bogie that turns inside one body's span rather than at its end"
            ),
            VehicleError::CouplerAtJoint { part } => write!(
                f,
                "a vehicle in it has a coupler, {part}, at the end where it turns on a bogie it shares"
            ),
            VehicleError::OffTheRails(clearance) => write!(
                f,
                "on the tightest {} curve (radius {:.0} LDU) a wheelset in it {:.1} LDU from the middle of its guides would sit {:.1} LDU off the rails, but its flanges hold only {:.1} LDU",
                clearance.rail_part,
                clearance.radius,
                clearance.along,
                clearance.offset,
                clearance.reach
            ),
            VehicleError::RunningGearCannotCarry { supports } => write!(
                f,
                "a vehicle in it can't be carried by its running gear as read: its {} stand to one side of the middle of its length",
                match supports {
                    Supports::Axles => "outermost axles",
                    Supports::BogiePivots => "bogie pivots",
                    Supports::AxlesAndBogiePivots => "outermost axles and bogie pivots",
                }
            ),
            VehicleError::DuplicateCoupler { part } => write!(
                f,
                "a vehicle in it has two couplers at the same end, and the second is {part}"
            ),
            VehicleError::Misjoined { reason, miss } => write!(
                f,
                "{reason}: {} sits {} LDU across and {} LDU along its joint from {}, so the two don't join",
                miss.part,
                trimmed_ldu(miss.across),
                trimmed_ldu(miss.along),
                miss.other
            ),
        }
    }
}

fn trimmed_ldu(value: f64) -> String {
    let printed = format!("{value:.3}");
    printed
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

impl From<FlattenError> for VehicleError {
    fn from(error: FlattenError) -> Self {
        VehicleError::Flatten(error)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum GeometryError {
    Flatten(FlattenError),
    Malformed { findings: Vec<MalformedGeometry> },
}

impl From<FlattenError> for GeometryError {
    fn from(error: FlattenError) -> Self {
        GeometryError::Flatten(error)
    }
}

impl From<GeometryError> for VehicleError {
    fn from(error: GeometryError) -> Self {
        match error {
            GeometryError::Flatten(error) => VehicleError::Flatten(error),
            GeometryError::Malformed { findings } => VehicleError::Malformed { findings },
        }
    }
}

impl From<GeometryError> for CompileError {
    fn from(error: GeometryError) -> Self {
        match error {
            GeometryError::Flatten(error) => CompileError::Flatten(error),
            GeometryError::Malformed { findings } => CompileError::Malformed { findings },
        }
    }
}

impl From<CompileError> for VehicleError {
    fn from(error: CompileError) -> Self {
        VehicleError::Compile(error)
    }
}

type Bounds = [Vec3; 2];

pub use brick_solid::contact::PartSurface;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct KnownParts {
    pub bounds: HashMap<String, Bounds>,
    pub rolling: HashMap<String, Vec<RollingSurface>>,
}

#[derive(Clone, Copy, Debug)]
pub struct RunningGear<'a> {
    pub rails: &'a [RailHeadBand],
    pub stud_primitives: &'a [String],
}

struct PlanFrame {
    origin: [f64; 2],
    cos: f64,
    sin: f64,
}

impl PlanFrame {
    fn local(&self, p: Vec3) -> Vec3 {
        let dx = p[0] - self.origin[0];
        let dz = p[2] - self.origin[1];
        [
            dx * self.cos + dz * self.sin,
            p[1],
            -dx * self.sin + dz * self.cos,
        ]
    }
}

fn larger(a: ExactRational, b: ExactRational) -> ExactRational {
    if b.compare(&a) == Ordering::Greater {
        b
    } else {
        a
    }
}

fn larger_radius(a: RadicalSum, b: RadicalSum) -> RadicalSum {
    if b.compare(&a) == Ordering::Greater {
        b
    } else {
        a
    }
}

fn lane_radius(band: &RollingSurface, at: &ExactRational) -> RadicalSum {
    let (from, to) = (band.from.rational(), band.to.rational());
    let span = to.sub(from);
    let weight = |reach: ExactRational| reach.div(&span).expect("a lane runs from below its end");
    RadicalSum::of(&band.radii[0])
        .scale(&weight(to.sub(at)))
        .add(&RadicalSum::of(&band.radii[1]).scale(&weight(at.sub(from))))
}

fn widest_within(
    band: &RollingSurface,
    lo: &ExactRational,
    hi: &ExactRational,
) -> Option<RadicalSum> {
    let from = larger(band.from.rational().clone(), lo.clone());
    let to = if hi.compare(band.to.rational()) == Ordering::Less {
        hi.clone()
    } else {
        band.to.rational().clone()
    };
    (from.compare(&to) == Ordering::Less)
        .then(|| larger_radius(lane_radius(band, &from), lane_radius(band, &to)))
}

fn runs(lanes: &[&RollingSurface]) -> Vec<[ExactRational; 2]> {
    let mut spans: Vec<[ExactRational; 2]> = lanes
        .iter()
        .map(|lane| [lane.from.rational().clone(), lane.to.rational().clone()])
        .collect();
    spans.sort_by(|a, b| a[0].compare(&b[0]).then(a[1].compare(&b[1])));
    let mut merged: Vec<[ExactRational; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match merged.last_mut() {
            Some(last) if from.compare(&last[1]) != Ordering::Greater => {
                last[1] = larger(last[1].clone(), to);
            }
            _ => merged.push([from, to]),
        }
    }
    merged
}

fn run_of(runs: &[[ExactRational; 2]], at: &ExactRational) -> Option<usize> {
    runs.iter().position(|run| {
        run[0].compare(at) != Ordering::Greater && at.compare(&run[1]) != Ordering::Greater
    })
}

fn rides_heads(
    bands: &[RollingSurface],
    centre_halves: i64,
    heads: &[(ExactRational, ExactRational)],
) -> Option<RadicalSum> {
    let innermost = heads
        .iter()
        .map(|(inner, _)| inner)
        .min_by(|a, b| a.compare(b))?;
    let per_ldu = ExactRational::integer(i64::from(SIXTEENTHS_PER_LDU));
    let lanes: Vec<&RollingSurface> = bands.iter().filter(|band| band.from < band.to).collect();
    let runs = runs(&lanes);
    let centre = ExactRational::ratio(centre_halves, i64::from(HALVES))?;
    let mut deepest: Option<RadicalSum> = None;
    for outward in [true, false] {
        let place = |distance: &ExactRational| {
            let steps = distance.mul(&per_ldu);
            if outward {
                centre.add(&steps)
            } else {
                centre.sub(&steps)
            }
        };
        let span = |near: ExactRational, far: ExactRational| {
            if outward {
                [near, far]
            } else {
                [far, near]
            }
        };
        let head_spans: Vec<[ExactRational; 2]> = heads
            .iter()
            .map(|(inner, outer)| span(place(inner), place(outer)))
            .collect();
        let gauge = span(centre.clone(), place(innermost));
        let mut contact: Option<(RadicalSum, usize)> = None;
        for (index, lane) in lanes.iter().enumerate() {
            let Some(radius) = head_spans
                .iter()
                .filter_map(|[lo, hi]| widest_within(lane, lo, hi))
                .reduce(larger_radius)
            else {
                continue;
            };
            if contact
                .as_ref()
                .is_none_or(|(widest, _)| radius.compare(widest) == Ordering::Greater)
            {
                contact = Some((radius, index));
            }
        }
        let (contact, tread) = contact?;
        let run = run_of(&runs, lanes[tread].from.rational());
        let flanged = lanes.iter().any(|lane| {
            run_of(&runs, lane.from.rational()) == run
                && widest_within(lane, &gauge[0], &gauge[1])
                    .is_some_and(|radius| radius.compare(&contact) == Ordering::Greater)
        });
        if contact.sign() != Ordering::Greater || !flanged {
            return None;
        }
        deepest = Some(match deepest {
            Some(deepest) => larger_radius(deepest, contact),
            None => contact,
        });
    }
    deepest
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct AxleLine {
    axis: usize,
    at: [i32; 2],
    centre: i64,
    reach: f64,
    flange_edge: f64,
}

fn flange_edge(profile: &WheelsetProfile) -> f64 {
    let centre = BandStep::from(profile.centre_halves);
    let halves = BandStep::from(HALVES);
    profile
        .wheels
        .iter()
        .flat_map(|wheel| [&wheel.flange.from, &wheel.flange.to])
        .map(|edge| {
            let offset = edge.mul(&halves).sub(&centre);
            offset.clone().max(offset.neg())
        })
        .max()
        .map_or(0.0, |halves| {
            halves.to_f64() / f64::from(HALF_SIXTEENTHS_PER_LDU)
        })
}

impl AxleLine {
    fn centre_ldu(&self) -> f64 {
        self.centre as f64 / f64::from(HALF_SIXTEENTHS_PER_LDU)
    }

    fn holds(&self, surface: &RollingSurface) -> bool {
        surface.axis == self.axis && surface.at == self.at
    }

    fn onto(&self, point: Vec3) -> Vec3 {
        let mut projected = point;
        for (k, &axis) in across(self.axis).iter().enumerate() {
            let at = f64::from(self.at[k]) / f64::from(SIXTEENTHS_PER_LDU);
            if projected[axis] != at {
                projected[axis] = at;
            }
        }
        projected
    }
}

pub struct WheelsetRides {
    pub profile: WheelsetProfile,
    pub contacts: Vec<Option<RadicalSum>>,
}

pub fn wheelset_rides(
    surfaces: &[RollingSurface],
    heads: &[Vec<(ExactRational, ExactRational)>],
) -> Vec<WheelsetRides> {
    wheelsets(surfaces)
        .into_iter()
        .map(|profile| {
            let bands: Vec<RollingSurface> = surfaces
                .iter()
                .filter(|surface| profile.holds(surface))
                .cloned()
                .collect();
            let contacts = heads
                .iter()
                .map(|head| rides_heads(&bands, profile.centre_halves, head))
                .collect();
            WheelsetRides { profile, contacts }
        })
        .collect()
}

#[derive(Deserialize)]
struct SurfaceText {
    axis: usize,
    at: [i32; 2],
    from: StepText,
    to: StepText,
    radii: [StepText; 2],
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StepText {
    Grid(i32),
    Exact(RationalText),
    Root(RootText),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RootText {
    root: RationalText,
}

impl StepText {
    fn read(&self) -> Result<BandStep, String> {
        match self {
            StepText::Grid(steps) => Ok(BandStep::from(*steps)),
            StepText::Exact(text) => text.read().map(BandStep::exact),
            StepText::Root(text) => text.root.read().map(BandStep::root),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RationalText {
    numerator: String,
    denominator: String,
}

impl RationalText {
    fn read(&self) -> Result<ExactRational, String> {
        ExactRational::parse(&self.numerator, &self.denominator).ok_or_else(|| {
            format!(
                "{}/{} is not an exact rational with a non-zero denominator",
                self.numerator, self.denominator
            )
        })
    }
}

pub fn rational_text(value: &ExactRational) -> Value {
    json!({
        "numerator": value.numerator().to_string(),
        "denominator": value.denominator().to_string(),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeadBandText {
    inner: RationalText,
    outer: RationalText,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HeadText {
    bands: Vec<HeadBandText>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RidesRequest {
    surfaces: Vec<SurfaceText>,
    heads: Vec<HeadText>,
}

fn read_surfaces(texts: &[SurfaceText]) -> Result<Vec<RollingSurface>, String> {
    texts
        .iter()
        .map(|surface| {
            if surface.axis >= LATTICE_AXES {
                return Err(format!(
                    "a rolling surface's axis {} isn't 0, 1 or 2",
                    surface.axis
                ));
            }
            Ok(RollingSurface {
                axis: surface.axis,
                at: surface.at,
                from: surface.from.read()?,
                to: surface.to.read()?,
                radii: [surface.radii[0].read()?, surface.radii[1].read()?],
            })
        })
        .collect()
}

fn read_heads(texts: &[HeadText]) -> Result<Vec<Vec<(ExactRational, ExactRational)>>, String> {
    texts
        .iter()
        .enumerate()
        .map(|(index, head)| {
            if head.bands.is_empty() {
                return Err(format!("head {index} has no bands"));
            }
            head.bands
                .iter()
                .map(|band| {
                    RailHeadBand::from_rationals(
                        &format!("head {index}"),
                        band.inner.read()?,
                        band.outer.read()?,
                    )
                    .map(|checked| checked.head)
                })
                .collect()
        })
        .collect()
}

fn rides_reply(
    surfaces: &[RollingSurface],
    heads: &[Vec<(ExactRational, ExactRational)>],
) -> Value {
    let wheelsets: Vec<Value> = wheelset_rides(surfaces, heads)
        .iter()
        .map(|riding| {
            let contacts: Vec<Value> = riding
                .contacts
                .iter()
                .map(|contact| {
                    contact.as_ref().map_or(Value::Null, |contact| {
                        contact.rational().map_or_else(
                            || {
                                json!({
                                    "radicals": contact
                                        .terms()
                                        .iter()
                                        .map(|(coefficient, radicand)| json!({
                                            "coefficient": rational_text(coefficient),
                                            "radicand": rational_text(radicand),
                                        }))
                                        .collect::<Vec<_>>()
                                })
                            },
                            |rational| rational_text(&rational),
                        )
                    })
                })
                .collect();
            json!({ "wheelset": riding.profile.to_json(), "contacts": contacts })
        })
        .collect();
    json!({ "wheelsets": wheelsets })
}

pub fn surfaces_from_json(value: &Value) -> Result<Vec<RollingSurface>, String> {
    let texts: Vec<SurfaceText> =
        serde_json::from_value(value.clone()).map_err(|e| format!("rolling surfaces: {e}"))?;
    read_surfaces(&texts)
}

fn rides_request(request: Value) -> Result<RidesRequest, String> {
    serde_json::from_value(request).map_err(|e| format!("a rides request: {e}"))
}

pub fn wheelset_rides_json(request: Value) -> Result<Value, String> {
    let request = rides_request(request)?;
    Ok(rides_reply(
        &read_surfaces(&request.surfaces)?,
        &read_heads(&request.heads)?,
    ))
}

pub fn wheelset_rides_on_rails_json(
    request: Value,
    rails: &[RailHeadBand],
) -> Result<Value, String> {
    let request = rides_request(request)?;
    if !request.heads.is_empty() {
        return Err("a request ridden on the bake's rails names no heads of its own".into());
    }
    let heads: Vec<Vec<(ExactRational, ExactRational)>> =
        rails.iter().map(|rail| vec![rail.head.clone()]).collect();
    Ok(rides_reply(&read_surfaces(&request.surfaces)?, &heads))
}

fn axle_lines(surfaces: &[RollingSurface], rails: &[RailHeadBand]) -> Vec<AxleLine> {
    let heads: Vec<Vec<(ExactRational, ExactRational)>> =
        rails.iter().map(|rail| vec![rail.head.clone()]).collect();
    wheelset_rides(surfaces, &heads)
        .into_iter()
        .filter_map(|riding| {
            let reach = riding
                .contacts
                .into_iter()
                .flatten()
                .reduce(larger_radius)?;
            Some(AxleLine {
                axis: riding.profile.axis,
                at: riding.profile.at,
                centre: riding.profile.centre_halves,
                reach: reach.to_f64() / f64::from(SIXTEENTHS_PER_LDU),
                flange_edge: flange_edge(&riding.profile),
            })
        })
        .collect()
}

fn horizontal(matrix: &Affine, axis: usize) -> bool {
    rotate(matrix, axis_unit(axis))[1] == 0.0
}

fn y_up_triangles(triangles: &[Triangle]) -> Vec<Triangle> {
    triangles
        .iter()
        .map(|triangle| Triangle {
            points: triangle
                .points
                .map(|point| ldraw_point_to_y_up(point).map(|v| v + 0.0)),
            ..triangle.clone()
        })
        .collect()
}

struct Geometry<'a, L: Library> {
    library: &'a L,
    gear: RunningGear<'a>,
    surfaces: &'a [&'a PartSurface<'a>],
    bounds: HashMap<String, Bounds>,
    rolling: HashMap<String, Rc<Vec<RollingSurface>>>,
    roundness: Option<Option<Roundness>>,
    triangles: HashMap<String, Vec<Triangle>>,
    pieces: HashMap<String, Rc<Vec<Piece>>>,
    lines: HashMap<String, Rc<Vec<AxleLine>>>,
}

impl<'a, L: Library> Geometry<'a, L> {
    fn new(library: &'a L, gear: RunningGear<'a>, known: KnownParts) -> Self {
        Geometry {
            library,
            gear,
            surfaces: &[],
            bounds: known.bounds,
            rolling: known
                .rolling
                .into_iter()
                .map(|(part, surfaces)| (part, Rc::new(surfaces)))
                .collect(),
            roundness: None,
            triangles: HashMap::new(),
            pieces: HashMap::new(),
            lines: HashMap::new(),
        }
    }

    fn path(&self, part: &str) -> Result<String, FlattenError> {
        Flattener::new(self.library, Lod::Standard, &[])
            .resolve(part)
            .ok_or_else(|| FlattenError::Unresolved {
                reference: part.to_string(),
                from: String::new(),
            })
    }

    fn flatten(&self, part: &str, targets: &[String]) -> Result<Flattened, GeometryError> {
        let path = self.path(part)?;
        let mut flattener = Flattener::new(self.library, Lod::Standard, targets);
        let flattened = flattener.flatten(&path)?;
        if flattener.malformed().is_empty() {
            Ok(flattened)
        } else {
            Err(GeometryError::Malformed {
                findings: flattener.malformed().to_vec(),
            })
        }
    }

    fn triangles(&mut self, part: &str) -> Result<&[Triangle], GeometryError> {
        if !self.triangles.contains_key(part) {
            let flattened = self.flatten(part, &[])?;
            self.triangles.insert(part.to_string(), flattened.triangles);
        }
        Ok(self
            .triangles
            .get(part)
            .map(Vec::as_slice)
            .unwrap_or_default())
    }

    fn assembled(
        &mut self,
        instances: &[ModelInstance],
        assembly: &Assembly,
    ) -> Result<Vec<Piece>, VehicleError> {
        let matrices: Vec<&Affine> = instances.iter().map(|placed| &placed.matrix).collect();
        assembled_pieces(&matrices, assembly, |i| self.pieces(&instances[i].part))
    }

    fn bounds(&mut self, part: &str) -> Result<Bounds, GeometryError> {
        if let Some(bounds) = self.bounds.get(part) {
            return Ok(*bounds);
        }
        let bounds = triangle_bounds(self.triangles(part)?);
        self.bounds.insert(part.to_string(), bounds);
        Ok(bounds)
    }

    fn obsolete_sources(&self, part: &str) -> Result<Vec<String>, GeometryError> {
        Ok(self
            .flatten(part, &[])?
            .files
            .into_iter()
            .filter(|file| file.header.title.contains(OBSOLETE_TITLE_MARK))
            .map(|file| file.path)
            .collect())
    }

    fn roundness(&mut self) -> Result<Roundness, VehicleError> {
        let library = self.library;
        let studs = self.gear.stud_primitives;
        self.roundness
            .get_or_insert_with(|| stud_roundness(library, studs))
            .ok_or(VehicleError::NoStudRing)
    }

    fn may_hold_wheelset(&self, placed: &ModelInstance, bounds: &Bounds) -> bool {
        let Some(narrowest) = self
            .gear
            .rails
            .iter()
            .map(|rail| rail.inner)
            .reduce(f64::min)
        else {
            return false;
        };
        (0..3).any(|axis| {
            horizontal(&placed.matrix, axis) && bounds[1][axis] - bounds[0][axis] > 2.0 * narrowest
        })
    }

    fn rolling(&mut self, part: &str) -> Result<Rc<Vec<RollingSurface>>, VehicleError> {
        if let Some(surfaces) = self.rolling.get(part) {
            return Ok(Rc::clone(surfaces));
        }
        let roundness = self.roundness()?;
        let path = self.path(part)?;
        let read = standard_rolling(self.library, &path, self.gear.stud_primitives, roundness)?;
        let surfaces = Rc::new(read.surfaces);
        self.rolling.insert(part.to_string(), Rc::clone(&surfaces));
        Ok(surfaces)
    }

    fn axle_lines(
        &mut self,
        placed: &ModelInstance,
        bounds: &Bounds,
    ) -> Result<Vec<AxleLine>, VehicleError> {
        let lines = match self.lines.get(&placed.part) {
            Some(lines) => Rc::clone(lines),
            None => {
                let known = self.rolling.contains_key(&placed.part);
                if !known && !self.may_hold_wheelset(placed, bounds) {
                    return Ok(Vec::new());
                }
                let surfaces = self.rolling(&placed.part)?;
                let lines = Rc::new(axle_lines(&surfaces, self.gear.rails));
                self.lines.insert(placed.part.clone(), Rc::clone(&lines));
                lines
            }
        };
        Ok(lines
            .iter()
            .filter(|line| horizontal(&placed.matrix, line.axis))
            .copied()
            .collect())
    }

    fn pieces(&mut self, part: &str) -> Result<Rc<Vec<Piece>>, VehicleError> {
        if let Some(pieces) = self.pieces.get(part) {
            return Ok(Rc::clone(pieces));
        }
        let path = self.path(part)?;
        let numbered = PieceNumbering::new(self.library).map(&path);
        let mut flattener =
            Flattener::new(self.library, Lod::Standard, &[]).numbering_pieces(&numbered);
        let flattened = flattener.flatten(&path)?;
        if !flattener.malformed().is_empty() {
            return Err(VehicleError::Malformed {
                findings: flattener.malformed().to_vec(),
            });
        }
        let pieces = if flattened.pieces.is_empty() {
            vec![Piece {
                path,
                matrix: Affine::IDENTITY,
                triangles: flattened.triangles,
            }]
        } else {
            flattened
                .pieces
                .iter()
                .map(|span| Piece {
                    path: span.path.clone(),
                    matrix: span.matrix,
                    triangles: flattened.triangles[span.triangles.clone()].to_vec(),
                })
                .collect()
        };
        let pieces = Rc::new(pieces);
        self.pieces.insert(part.to_string(), Rc::clone(&pieces));
        Ok(pieces)
    }
}

pub fn part_bounds<L: Library>(library: &L, part: &str) -> Result<[Vec3; 2], GeometryError> {
    let gear = RunningGear {
        rails: &[],
        stud_primitives: &[],
    };
    Geometry::new(library, gear, KnownParts::default()).bounds(part)
}

const PLAN_AXES: [usize; 2] = [0, 2];
const UP: usize = 1;

fn rests_on(part: &Bounds, under: &Bounds) -> bool {
    part[0][UP] == under[1][UP]
        && PLAN_AXES
            .iter()
            .all(|&axis| overlap_along(part, under, axis) > CONTACT_OVERLAP_LDU)
}

#[derive(Clone, Copy)]
enum MissRank {
    TruckJoint { partner_plan_area: f64 },
    Other { pivot: bool },
}

impl MissRank {
    fn before(self, other: &MissRank, distance: f64, other_distance: f64) -> bool {
        match (self, *other) {
            (MissRank::TruckJoint { .. }, MissRank::Other { .. }) => true,
            (MissRank::Other { .. }, MissRank::TruckJoint { .. }) => false,
            (
                MissRank::TruckJoint {
                    partner_plan_area: area,
                },
                MissRank::TruckJoint {
                    partner_plan_area: other_area,
                },
            ) => (-area, distance) < (-other_area, other_distance),
            (MissRank::Other { pivot }, MissRank::Other { pivot: other_pivot }) => {
                (!pivot, distance) < (!other_pivot, other_distance)
            }
        }
    }
}

fn take_resting(vehicles: &mut [Vec<usize>], loose: &mut Vec<Vec<usize>>, bounds: &[Bounds]) {
    loop {
        let before = loose.len();
        loose.retain(|group| {
            let carrier = vehicles
                .iter()
                .enumerate()
                .filter(|(_, members)| {
                    group
                        .iter()
                        .any(|&part| members.iter().any(|&m| rests_on(&bounds[part], &bounds[m])))
                })
                .map(|(v, members)| {
                    let area =
                        plan_overlap_area(&enclosing(group, bounds), &enclosing(members, bounds));
                    (v, area)
                })
                .reduce(|best, next| if next.1 > best.1 { next } else { best });
            match carrier {
                Some((v, _)) => {
                    vehicles[v].extend(group);
                    false
                }
                None => true,
            }
        });
        if loose.len() == before {
            return;
        }
    }
}

fn stands_on(running_surface: Option<f64>, under: &Bounds) -> bool {
    running_surface.is_some_and(|height| under[1][UP] <= height)
}

struct PartBoxes<'a> {
    instances: &'a [ModelInstance],
    local: &'a [Bounds],
    model: &'a [Bounds],
    inverses: &'a [Option<Affine>],
}

impl PartBoxes<'_> {
    fn seen_from(&self, frame: usize, instance: usize) -> Option<Bounds> {
        let inverse = self.inverses[frame]?;
        let relative = identified_pose(inverse.then(&self.instances[instance].matrix));
        Some(world_bounds(&relative, self.local[instance]))
    }

    fn lies_within(&self, inner: usize, outer: usize) -> bool {
        match self.seen_from(outer, inner) {
            Some(seen) => lies_within(&seen, &self.local[outer]),
            None => lies_within(&self.model[inner], &self.model[outer]),
        }
    }
}

fn contact_graph(instances: &[ModelInstance], faces: &[&[PartFace]]) -> Vec<Vec<usize>> {
    let face = |i: usize| faces.get(i).copied().unwrap_or_default();
    let reach: Vec<Option<Bounds>> = (0..instances.len())
        .map(|i| crate::kept_joints::faces_box(&instances[i], face(i)))
        .collect();
    let mut neighbours = vec![Vec::new(); instances.len()];
    crate::kept_joints::for_each_overlapping_pair(&reach, |i, j| {
        if parts_join(&instances[i], face(i), &instances[j], face(j)) {
            neighbours[i].push(j);
            neighbours[j].push(i);
        }
    });
    for adjacent in &mut neighbours {
        brick_math::sort(adjacent);
    }
    neighbours
}

fn coupler_assemblies(couplers: &[usize], boxes: &PartBoxes) -> Vec<Option<usize>> {
    let mut assembly = vec![None; boxes.model.len()];
    for &coupler in couplers {
        assembly[coupler] = Some(coupler);
    }
    for (instance, slot) in assembly.iter_mut().enumerate() {
        if slot.is_some() {
            continue;
        }
        *slot = couplers
            .iter()
            .copied()
            .filter(|&coupler| boxes.lies_within(instance, coupler))
            .min_by(|&a, &b| volume(&boxes.local[a]).total_cmp(&volume(&boxes.local[b])));
    }
    assembly
}

fn uncouple(neighbours: &mut [Vec<usize>], couplers: &[usize], boxes: &PartBoxes) {
    if couplers.len() < 2 {
        return;
    }
    let assembly = coupler_assemblies(couplers, boxes);
    for (instance, adjacent) in neighbours.iter_mut().enumerate() {
        adjacent.retain(|&other| match (assembly[instance], assembly[other]) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        });
    }
}

fn axle_heights<'l>(
    placed: &'l ModelInstance,
    lines: &'l [AxleLine],
) -> impl Iterator<Item = (f64, f64)> + 'l {
    lines.iter().map(|line| {
        let mut point = [0.0; 3];
        for (k, &axis) in across(line.axis).iter().enumerate() {
            point[axis] = f64::from(line.at[k]) / f64::from(SIXTEENTHS_PER_LDU);
        }
        (placed.matrix.apply(point)[UP], line.reach)
    })
}

fn running_surface(placed: &ModelInstance, lines: &[AxleLine]) -> Option<f64> {
    axle_heights(placed, lines)
        .map(|(axle, reach)| axle - reach)
        .reduce(f64::min)
}

struct Axle {
    instance: usize,
    centre: Vec3,
    contact_radii: Vec<f64>,
    flange_edge: f64,
}

fn contact_radius(
    triangles: &[Vec3],
    centre: Vec3,
    axis: Vec3,
    lateral_from: f64,
    lateral_to: f64,
) -> f64 {
    let lateral = |p: Vec3| dot(sub(p, centre), axis);
    let mut radius: f64 = 0.0;
    for triangle in triangles.as_chunks::<3>().0 {
        let lower = clip_slab(triangle.to_vec(), lateral, lateral_from);
        let band = clip_slab(lower, |p| -lateral(p), -lateral_to);
        for p in band {
            let offset = sub(p, centre);
            let radial = sub(offset, scale(axis, dot(offset, axis)));
            radius = radius.max(norm(radial));
        }
    }
    radius
}

struct SideWheels<'p> {
    first: usize,
    reference: Vec3,
    pieces: Vec<&'p Piece>,
}

fn wheel_sides<'p>(
    pieces: &'p [Piece],
    line: &AxleLine,
    roundness: Roundness,
) -> [SideWheels<'p>; 2] {
    let centre = line.centre_ldu();
    let mut sides: [Vec<(usize, &Piece)>; 2] = [Vec::new(), Vec::new()];
    let mut spanning = Vec::new();
    for (index, piece) in pieces.iter().enumerate() {
        let triangles = y_up_triangles(&piece.triangles);
        let surfaces = read_rolling(&triangles, roundness).surfaces;
        if surfaces.is_empty() || !surfaces.iter().all(|surface| line.holds(surface)) {
            continue;
        }
        let mut along = triangles
            .iter()
            .flat_map(|triangle| triangle.points.map(|point| point[line.axis]));
        if along.clone().all(|at| at > centre) {
            sides[0].push((index, piece));
        } else if along.all(|at| at < centre) {
            sides[1].push((index, piece));
        } else {
            spanning.push((index, piece));
        }
    }
    let one_side_bare = sides.iter().any(Vec::is_empty);
    let in_one = one_side_bare && !spanning.is_empty();
    let [above, below] = sides;
    [(above, 1.0), (below, -1.0)].map(|(mut wheels, sign)| {
        let mut reference = wheels.first().map_or([0.0; 3], |(_, first)| {
            line.onto(ldraw_point_to_y_up(origin(&first.matrix)))
        });
        if in_one {
            reference = line.onto([0.0; 3]);
            reference[line.axis] = centre + sign;
            wheels.extend(&spanning);
        }
        SideWheels {
            first: wheels.first().map_or(usize::MAX, |&(index, _)| index),
            reference,
            pieces: wheels.into_iter().map(|(_, piece)| piece).collect(),
        }
    })
}

fn measure_axle<L: Library>(
    geometry: &mut Geometry<L>,
    instance: usize,
    placed: &ModelInstance,
    line: &AxleLine,
    rails: &[RailHeadBand],
    assembled: Option<Vec<Piece>>,
) -> Result<Axle, VehicleError> {
    let roundness = geometry.roundness()?;
    let pieces = match assembled {
        Some(pieces) => Rc::new(pieces),
        None => geometry.pieces(&placed.part)?,
    };
    let mut sides = wheel_sides(&pieces, line, roundness);
    if sides.iter().any(|side| side.pieces.is_empty()) {
        return Err(VehicleError::UnseparatedWheels {
            part: placed.part.clone(),
        });
    }
    let mirrored = (sides[0].reference[line.axis] + sides[1].reference[line.axis])
        * f64::from(SIXTEENTHS_PER_LDU)
        == line.centre as f64;
    if !mirrored {
        return Err(VehicleError::WheelsNotMirrored {
            part: placed.part.clone(),
        });
    }
    sides.sort_by_key(|side| side.first);
    let [left, right] = &sides;
    let (a, b) = (
        placed.matrix.apply(left.reference),
        placed.matrix.apply(right.reference),
    );
    let centre = midpoint(a, b);
    let span = sub(b, a);
    let axis = scale(span, 1.0 / norm(span));
    let mut wheel_triangles: Vec<(f64, Vec<Vec3>)> = Vec::new();
    for side in [left, right] {
        let sign = dot(sub(placed.matrix.apply(side.reference), centre), axis).signum();
        for piece in &side.pieces {
            let points = geometry
                .triangles(&piece.path)?
                .iter()
                .flat_map(|t| t.points)
                .map(|p| {
                    placed
                        .matrix
                        .apply(ldraw_point_to_y_up(piece.matrix.apply(p)))
                })
                .collect();
            wheel_triangles.push((sign, points));
        }
    }
    let contact_radii = rails
        .iter()
        .map(|rail| {
            wheel_triangles
                .iter()
                .map(|(side, points)| {
                    let (from, to) = if *side > 0.0 {
                        (rail.inner, rail.outer)
                    } else {
                        (-rail.outer, -rail.inner)
                    };
                    contact_radius(points, centre, axis, from, to)
                })
                .fold(0.0, f64::max)
        })
        .collect();
    Ok(Axle {
        instance,
        centre,
        contact_radii,
        flange_edge: line.flange_edge,
    })
}

#[derive(Clone)]
struct PlacedFace<'f> {
    face: &'f PartFace,
    direction: Option<u8>,
    shape: Option<SnapShape>,
}

impl PlacedFace<'_> {
    fn pivots(&self) -> bool {
        self.direction == Some(UPWARD) && self.face.spins_freely()
    }
}

fn placed_faces<'f>(placed: &ModelInstance, faces: &'f [PartFace]) -> Vec<PlacedFace<'f>> {
    faces
        .iter()
        .map(|face| PlacedFace {
            face,
            direction: face.turned_direction(&placed.matrix),
            shape: face.shape(),
        })
        .collect()
}

fn placed_members<'f>(
    instances: &[ModelInstance],
    faces: &[&'f [PartFace]],
    members: &[usize],
) -> HashMap<usize, Vec<PlacedFace<'f>>> {
    members
        .iter()
        .map(|&i| {
            (
                i,
                placed_faces(&instances[i], faces.get(i).copied().unwrap_or_default()),
            )
        })
        .collect()
}

fn pivot_pin<'f>(faces: &[PlacedFace<'f>]) -> Option<&'f PartFace> {
    let rise = |face: &PartFace| {
        face.origin[usize::from(face.direction / 2)] * direction_sign(face.direction)
    };
    let upward = || {
        faces
            .iter()
            .filter(|face| face.pivots())
            .map(|face| face.face)
    };
    let pin = upward().max_by_key(|face| rise(face))?;
    upward()
        .filter(|face| rise(face) == rise(pin))
        .all(|face| on_pin(face, pin))
        .then_some(pin)
}

fn on_pin(face: &PartFace, pin: &PartFace) -> bool {
    let [p, q] = across(usize::from(pin.direction / 2));
    [face.origin[p], face.origin[q]] == [pin.origin[p], pin.origin[q]]
}

fn pivot_of(placed: &ModelInstance, faces: &[PlacedFace]) -> Option<Vec3> {
    let ldu = |steps: i32| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    Some(placed.matrix.apply(pivot_pin(faces)?.origin.map(ldu)))
}

struct Framed {
    bounds: Vec<Bounds>,
    neighbours: Vec<Vec<usize>>,
}

impl Framed {
    fn new(
        members: &[usize],
        instances: &[ModelInstance],
        local: &[Bounds],
        heading: [Vec3; 2],
        joins: &Joins,
    ) -> Framed {
        let bounds: Vec<Bounds> = members
            .iter()
            .zip(local)
            .map(|(&i, &own)| heading_bounds(heading, &instances[i].matrix, own))
            .collect();
        let position: HashMap<usize, usize> = members
            .iter()
            .enumerate()
            .map(|(at, &member)| (member, at))
            .collect();
        let neighbours = members
            .iter()
            .map(|&a| {
                joins
                    .engaged(a)
                    .iter()
                    .filter_map(|b| position.get(b).copied())
                    .collect()
            })
            .collect();
        Framed { bounds, neighbours }
    }

    fn below(&self, seed: usize, top: f64) -> Vec<usize> {
        let mut seen = vec![false; self.bounds.len()];
        component(
            seed,
            &self.neighbours,
            |b| self.bounds[b][1][UP] <= top,
            &mut seen,
        )
    }
}

#[derive(Clone, Copy)]
struct FaceLine<'f> {
    part: usize,
    axis: usize,
    upward: bool,
    at: [f64; 2],
    span: [f64; 2],
    face: &'f PartFace,
}

struct Poses<'a> {
    instances: &'a [ModelInstance],
    inverses: Vec<Option<Affine>>,
    seen: RefCell<HashMap<(usize, usize), Option<Affine>>>,
}

impl Poses<'_> {
    fn new(instances: &[ModelInstance]) -> Poses<'_> {
        Poses {
            instances,
            inverses: instances
                .iter()
                .map(|placed| inverse(&placed.matrix))
                .collect(),
            seen: RefCell::default(),
        }
    }

    fn seen_from(&self, frame: usize, other: usize) -> Option<Affine> {
        *self
            .seen
            .borrow_mut()
            .entry((frame, other))
            .or_insert_with(|| {
                let inverse = self.inverses[frame]?;
                Some(identified_pose(inverse.then(&self.instances[other].matrix)))
            })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct SeenFace {
    origin: [i64; 3],
    direction: u8,
}

impl SeenFace {
    fn own(face: &PartFace) -> SeenFace {
        SeenFace {
            origin: face.origin.map(i64::from),
            direction: face.paired_direction(),
        }
    }

    fn seen(pose: &Affine, face: &PartFace) -> Option<SeenFace> {
        let origin = pose.apply(
            face.origin
                .map(|steps| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU)),
        );
        Some(SeenFace {
            origin: [
                sixteenths(origin[0])?,
                sixteenths(origin[1])?,
                sixteenths(origin[2])?,
            ],
            direction: face.turned_direction(pose)?,
        })
    }

    fn line(self) -> (u8, [i64; 2]) {
        let axis = self.direction / 2;
        let [p, q] = across(usize::from(axis));
        (axis, [self.origin[p], self.origin[q]])
    }
}

fn mates(male: &PartFace, root: SeenFace, female: &PartFace, mouth: SeenFace) -> bool {
    if root.line() != mouth.line() || root.direction == mouth.direction {
        return false;
    }
    let axis = usize::from(root.direction / 2);
    let offset =
        (mouth.origin[axis] - root.origin[axis]) * i64::from(direction_sign(root.direction));
    let (Some(male_shape), Some(female_shape)) = (male.shape(), female.shape()) else {
        return false;
    };
    i32::try_from(offset).is_ok_and(|offset| {
        Mate::new(&male_shape, &female_shape)
            .offsets()
            .contains(offset)
    })
}

pub fn parts_join(
    a: &ModelInstance,
    a_faces: &[PartFace],
    b: &ModelInstance,
    b_faces: &[PartFace],
) -> bool {
    let Some(inverse_a) = inverse(&a.matrix) else {
        return false;
    };
    let pose = identified_pose(inverse_a.then(&b.matrix));
    b_faces.iter().any(|y| {
        SeenFace::seen(&pose, y).is_some_and(|other| {
            let line = other.line();
            a_faces.iter().any(|x| {
                if x.gender == y.gender {
                    return false;
                }
                let own = SeenFace::own(x);
                if own.line() != line {
                    return false;
                }
                match (x.gender, y.gender) {
                    (Gender::Male, Gender::Female) => mates(x, own, y, other),
                    (Gender::Female, Gender::Male) => mates(y, other, x, own),
                    _ => false,
                }
            })
        })
    })
}

pub fn face_reach(face: &PartFace) -> f64 {
    face.sections.iter().map(|section| section.length).sum()
}

fn face_lines<'f>(
    instances: &[ModelInstance],
    part: usize,
    placed: &[PlacedFace<'f>],
) -> Vec<FaceLine<'f>> {
    let ldu = |steps: i32| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    let mut lines = Vec::new();
    for placed_face in placed {
        let face = placed_face.face;
        let direction = placed_face.direction.unwrap_or(face.direction);
        let axis = usize::from(direction / 2);
        let origin = instances[part].matrix.apply(face.origin.map(ldu));
        let length: f64 = face.sections.iter().map(|section| section.length).sum();
        let outward = f64::from(direction_sign(direction)) * length;
        let end = origin[axis]
            + if face.gender == Gender::Male {
                outward
            } else {
                -outward
            };
        let [p, q] = across(axis);
        lines.push(FaceLine {
            part,
            axis: placed_face.direction.map_or(LATTICE_AXES, |_| axis),
            upward: placed_face.direction == Some(UPWARD),
            at: [origin[p], origin[q]],
            span: [origin[axis].min(end), origin[axis].max(end)],
            face,
        });
    }
    lines
}

fn engages_seen(pose: Option<&Affine>, a: &FaceLine, b: &FaceLine) -> bool {
    let Some(other) = pose.and_then(|pose| SeenFace::seen(pose, b.face)) else {
        return false;
    };
    let own = SeenFace::own(a.face);
    match (a.face.gender, b.face.gender) {
        (Gender::Male, Gender::Female) => mates(a.face, own, b.face, other),
        (Gender::Female, Gender::Male) => mates(b.face, other, a.face, own),
        _ => false,
    }
}

fn engages(poses: &Poses, a: &FaceLine, b: &FaceLine) -> bool {
    engages_seen(poses.seen_from(a.part, b.part).as_ref(), a, b)
}

fn on_one_spinning_line(poses: &Poses, engaged: &[(&FaceLine, &FaceLine)]) -> bool {
    let Some(&(first, _)) = engaged.first() else {
        return false;
    };
    let line_of = |face: &FaceLine| {
        poses
            .seen_from(first.part, face.part)
            .and_then(|pose| SeenFace::seen(&pose, face.face))
            .map(SeenFace::line)
    };
    let Some(line) = line_of(first) else {
        return false;
    };
    engaged
        .iter()
        .all(|&(a, b)| line_of(a) == Some(line) && (a.face.spins_freely() || b.face.spins_freely()))
}

fn rigidly_joined(poses: &Poses, a: &[FaceLine], b: &[FaceLine]) -> bool {
    let (Some(first), Some(other)) = (a.first(), b.first()) else {
        return false;
    };
    let pose = poses.seen_from(first.part, other.part);
    let engaged: Vec<(&FaceLine, &FaceLine)> = a
        .iter()
        .flat_map(|line| b.iter().map(move |other| (line, other)))
        .filter(|(line, other)| engages_seen(pose.as_ref(), line, other))
        .collect();
    !engaged.is_empty() && !on_one_spinning_line(poses, &engaged)
}

#[derive(Clone, Debug)]
struct Joint {
    pivot: Vec3,
    cut: f64,
    receivers: Vec<usize>,
}

fn sorted_parts<'v>(faces: impl Iterator<Item = &'v FaceLine<'v>>) -> Vec<usize> {
    let mut parts: Vec<usize> = faces.map(|face| face.part).collect();
    brick_math::sort(&mut parts);
    parts.dedup();
    parts
}

fn joint_of<L: Library>(
    geometry: &mut Geometry<L>,
    poses: &Poses,
    part: usize,
    own: &[PlacedFace],
    vertical: &[&FaceLine],
) -> Result<Option<Joint>, VehicleError> {
    let upward: Vec<&FaceLine> = vertical
        .iter()
        .copied()
        .filter(|face| face.part == part && face.upward)
        .collect();
    let mut fallback: Vec<PlacedFace> = Vec::new();
    let own_pivot = pivot_of(&poses.instances[part], own);
    if own_pivot.is_none() {
        let lines_of = |which: usize| -> Vec<FaceLine> {
            vertical
                .iter()
                .copied()
                .filter(|line| line.part == which)
                .copied()
                .collect()
        };
        let own_lines = lines_of(part);
        let rigid = |other: &FaceLine| rigidly_joined(poses, &own_lines, &lines_of(other.part));
        let mates = |line: &FaceLine, held: bool| {
            vertical.iter().any(|other| {
                other.part != part && engages(poses, line, other) && rigid(other) == held
            })
        };
        if upward.iter().any(|line| mates(line, true)) {
            fallback = own
                .iter()
                .filter(|face| {
                    face.pivots()
                        && upward
                            .iter()
                            .any(|line| std::ptr::eq(line.face, face.face) && mates(line, false))
                })
                .cloned()
                .collect();
        }
    }
    let pivot_faces: &[PlacedFace] = if own_pivot.is_some() { own } else { &fallback };
    if let Some(pivot) = pivot_of(&poses.instances[part], pivot_faces) {
        let pin = pivot_pin(pivot_faces);
        let turning: Vec<&&FaceLine> = upward
            .iter()
            .filter(|face| {
                face.face.spins_freely() && pin.is_some_and(|pin| on_pin(face.face, pin))
            })
            .collect();
        let receivers = sorted_parts(vertical.iter().copied().filter(|other| {
            other.part != part && turning.iter().any(|face| engages(poses, face, other))
        }));
        if !receivers.is_empty() {
            let cut = plate_top(geometry.surfaces[part], &poses.instances[part], pivot);
            return Ok(Some(Joint {
                pivot,
                cut,
                receivers,
            }));
        }
    }
    Ok(held_joint(poses, part, &upward, vertical))
}

fn internal_joint(poses: &Poses, lines: &[FaceLine]) -> Option<(Joint, u16)> {
    let inside: Vec<(&FaceLine, &FaceLine)> = lines
        .iter()
        .flat_map(|pin| lines.iter().map(move |hole| (pin, hole)))
        .filter(|(pin, hole)| {
            pin.face.gender == Gender::Male
                && pin.face.piece != hole.face.piece
                && pin.axis.max(hole.axis) < LATTICE_AXES
                && engages(poses, pin, hole)
        })
        .collect();
    let &(pin, hole) = inside.first()?;
    if pin.axis != UP || !on_one_spinning_line(poses, &inside) {
        return None;
    }
    let (upper, cut) = if pin.upward {
        (hole.face.piece, pin.span[0])
    } else {
        (pin.face.piece, pin.span[1])
    };
    Some((
        Joint {
            pivot: [pin.at[0], cut, pin.at[1]],
            cut,
            receivers: Vec::new(),
        },
        upper,
    ))
}

fn held_joint(
    poses: &Poses,
    part: usize,
    upward: &[&FaceLine],
    vertical: &[&FaceLine],
) -> Option<Joint> {
    let first = upward.first()?;
    if upward
        .iter()
        .any(|face| SeenFace::own(face.face).line() != SeenFace::own(first.face).line())
        || upward.iter().all(|face| face.face.spins_freely())
    {
        return None;
    }
    let mut grip_top = f64::NEG_INFINITY;
    let mut turning: Vec<&FaceLine> = Vec::new();
    for held in upward.iter().filter(|face| !face.face.spins_freely()) {
        for other in vertical
            .iter()
            .copied()
            .filter(|other| other.part != part && engages(poses, held, other))
        {
            if other.face.spins_freely() {
                turning.push(other);
            } else {
                grip_top = grip_top.max(other.span[1]);
            }
        }
    }
    if grip_top == f64::NEG_INFINITY {
        return None;
    }
    let above: Vec<&FaceLine> = turning
        .into_iter()
        .filter(|face| face.span[0] >= grip_top)
        .collect();
    let cut = above.iter().map(|face| face.span[0]).reduce(f64::min)?;
    Some(Joint {
        pivot: [first.at[0], cut, first.at[1]],
        cut,
        receivers: sorted_parts(above.into_iter()),
    })
}

fn plate_top(surface: &PartSurface, placed: &ModelInstance, pivot: Vec3) -> f64 {
    surface
        .points(placed.matrix)
        .filter(|p| planar_length(p[0] - pivot[0], p[2] - pivot[2]) > PIN_CLEARANCE_LDU)
        .map(|p| p[1])
        .fold(f64::NEG_INFINITY, f64::max)
}

fn points_level(placed: &ModelInstance, face: &PartFace) -> bool {
    direction_unit(face.direction).is_some_and(|unit| rotate(&placed.matrix, unit)[UP] == 0.0)
}

fn coupling_slots<'a>(placed: &'a ModelInstance, faces: &'a [PlacedFace<'a>]) -> Vec<&'a PartFace> {
    faces
        .iter()
        .filter(move |male| {
            male.face.gender == Gender::Male
                && male.face.touches_only()
                && points_level(placed, male.face)
                && faces.iter().any(|female| {
                    female.face.gender == Gender::Female
                        && female.face.touches_only()
                        && female.face.origin == male.face.origin
                        && female.face.direction == male.face.direction
                        && match (&male.shape, &female.shape) {
                            (Some(male_shape), Some(female_shape)) => {
                                Mate::new(male_shape, female_shape)
                                    .offsets()
                                    .contains(SEATED_SIXTEENTHS)
                            }
                            _ => false,
                        }
                })
        })
        .map(|male| male.face)
        .collect()
}

fn couples(placed: &ModelInstance, faces: &[PlacedFace]) -> bool {
    !coupling_slots(placed, faces).is_empty()
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Support {
    Axle(usize),
    Truck(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Supports {
    Axles,
    BogiePivots,
    AxlesAndBogiePivots,
}

fn supports_of(points: &[GuidePoint]) -> Supports {
    let on_axles = points
        .iter()
        .any(|point| matches!(point.support, Support::Axle(_)));
    let on_trucks = points
        .iter()
        .any(|point| matches!(point.support, Support::Truck(_)));
    match (on_axles, on_trucks) {
        (true, true) => Supports::AxlesAndBogiePivots,
        (false, true) => Supports::BogiePivots,
        _ => Supports::Axles,
    }
}

#[derive(Clone, Copy)]
struct GuidePoint {
    support: Support,
    at: Vec3,
}

fn plan_apart(a: Vec3, b: Vec3) -> f64 {
    planar_length(a[0] - b[0], a[2] - b[2])
}

fn ahead_of(a: Vec3, b: Vec3) -> bool {
    (a[0], a[2]) >= (b[0], b[2])
}

fn distinct_points(points: &[GuidePoint]) -> usize {
    let mut distinct: Vec<Vec3> = Vec::new();
    for point in points {
        if distinct
            .iter()
            .all(|&seen| plan_apart(seen, point.at) > 0.0)
        {
            distinct.push(point.at);
        }
    }
    distinct.len()
}

struct Follower {
    at: Vec3,
    swings: bool,
    axles: Vec<(Vec3, f64)>,
}

fn worst_wheelset(
    rail: &RailHeadBand,
    radius: f64,
    half: f64,
    followers: &[Follower],
) -> Option<CurveClearance> {
    let failure = |along: f64, offset: f64, reach: f64| CurveClearance {
        rail_part: rail.rail_part.clone(),
        radius,
        along,
        offset,
        reach,
    };
    if half >= radius {
        return Some(failure(half, f64::INFINITY, 0.0));
    }
    let inset = (radius * radius - half * half).sqrt();
    let mut worst: Option<CurveClearance> = None;
    for side in [inset, -inset] {
        for follower in followers {
            let from_centre = planar_length(follower.at[0], follower.at[2] - side);
            for &(axle, flange_edge) in &follower.axles {
                let lead = planar_length(axle[0] - follower.at[0], axle[2] - follower.at[2]);
                let offset = if follower.swings {
                    ((from_centre - radius).abs() - lead).max(0.0)
                } else {
                    (planar_length(from_centre, lead) - radius).abs()
                };
                let reach = rail.inner - flange_edge;
                if worst
                    .as_ref()
                    .is_none_or(|most| offset - reach > most.offset - most.reach)
                {
                    worst = Some(failure(axle[0].abs(), offset, reach));
                }
            }
        }
    }
    worst
}

struct Fit {
    excess: f64,
    failure: Option<CurveClearance>,
}

fn fit_on_curves(rails: &[RailHeadBand], half: f64, followers: &[Follower]) -> Fit {
    let mut best = Fit {
        excess: f64::NEG_INFINITY,
        failure: None,
    };
    let mut curved = false;
    for rail in rails {
        let Some(radius) = rail.tightest_curve else {
            continue;
        };
        let worst = worst_wheelset(rail, radius, half, followers);
        let excess = worst
            .as_ref()
            .map_or(f64::NEG_INFINITY, |most| most.offset - most.reach);
        if !curved || excess < best.excess {
            best = Fit {
                excess,
                failure: worst,
            };
        }
        curved = true;
    }
    best
}

fn coupler_face(
    placed: &ModelInstance,
    faces: &[PlacedFace],
    frame: &PlanFrame,
    front: bool,
) -> Vec3 {
    let ldu = |steps: i32| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    coupling_slots(placed, faces)
        .into_iter()
        .map(|face| frame.local(placed.matrix.apply(face.origin.map(ldu))))
        .max_by(|a, b| ((a[0] - b[0]) * if front { 1.0 } else { -1.0 }).total_cmp(&0.0))
        .unwrap_or_default()
}

struct Running {
    bounds: Vec<Bounds>,
    lines: Vec<Vec<AxleLine>>,
    assemblies: Vec<Option<Assembly>>,
    joined: Vec<Vec<usize>>,
    seated: Vec<(usize, usize)>,
    vehicles: Vec<Vec<usize>>,
}

fn rolls(members: &[usize], surfaces: &[Option<f64>], bounds: &[Bounds]) -> Option<bool> {
    let lowest = members
        .iter()
        .filter_map(|&i| surfaces[i])
        .reduce(f64::min)?;
    Some(!members.iter().any(|&i| stands_on(Some(lowest), &bounds[i])))
}

fn coupler_instances(instances: &[ModelInstance], faces: &[&[PartFace]]) -> Vec<usize> {
    instances
        .iter()
        .enumerate()
        .filter(|&(i, placed)| {
            couples(
                placed,
                &placed_faces(placed, faces.get(i).copied().unwrap_or_default()),
            )
        })
        .map(|(i, _)| i)
        .collect()
}

fn running<L: Library>(
    geometry: &mut Geometry<L>,
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    parts: &[&PartSurface],
) -> Result<Running, VehicleError> {
    let mut local_bounds = Vec::with_capacity(instances.len());
    let mut bounds = Vec::with_capacity(instances.len());
    let mut lines = Vec::with_capacity(instances.len());
    for placed in instances {
        let local = geometry.bounds(&placed.part)?;
        local_bounds.push(local);
        bounds.push(world_bounds(&placed.matrix, local));
        lines.push(geometry.axle_lines(placed, &local)?);
    }
    let assemblies = assemble(geometry, instances, &mut lines)?;
    if lines.iter().all(Vec::is_empty) {
        return Ok(Running {
            bounds,
            lines,
            assemblies,
            joined: Vec::new(),
            seated: Vec::new(),
            vehicles: Vec::new(),
        });
    }
    let surfaces: Vec<Option<f64>> = instances
        .iter()
        .zip(&lines)
        .map(|(placed, lines)| running_surface(placed, lines))
        .collect();
    let inverses: Vec<Option<Affine>> = instances
        .iter()
        .map(|placed| inverse(&placed.matrix))
        .collect();
    let boxes = PartBoxes {
        instances,
        local: &local_bounds,
        model: &bounds,
        inverses: &inverses,
    };
    let couplers = coupler_instances(instances, faces);
    let joined = contact_graph(instances, faces);
    let mut neighbours = joined.clone();
    uncouple(&mut neighbours, &couplers, &boxes);
    brick_solid::contact::link_assemblies(&mut neighbours, &assemblies);
    let seated = brick_solid::contact::Seating {
        surfaces: parts,
        matrices: instances.iter().map(|placed| &placed.matrix).collect(),
        bounds: &bounds,
        axles: instances
            .iter()
            .zip(&lines)
            .map(|(placed, lines)| {
                axle_heights(placed, lines)
                    .map(|(axle, _)| axle)
                    .reduce(f64::min)
            })
            .collect(),
        excluded: &couplers,
    }
    .link(&mut neighbours, &assemblies, |wheel, body| {
        connectors_miss(instances, faces, wheel, body)
    });
    let mut seen = vec![false; instances.len()];
    let mut vehicles = Vec::new();
    let mut loose = Vec::new();
    for seed in 0..instances.len() {
        if seen[seed] {
            continue;
        }
        let members = component(seed, &neighbours, |_| true, &mut seen);
        match rolls(&members, &surfaces, &bounds) {
            None => loose.push(members),
            Some(true) => vehicles.push(members),
            Some(false) => {
                for group in joined_assemblies(
                    brick_solid::contact::touching_groups(
                        parts,
                        &instances
                            .iter()
                            .map(|placed| &placed.matrix)
                            .collect::<Vec<_>>(),
                        &bounds,
                        &neighbours,
                        &members,
                        &seated,
                    ),
                    &assemblies,
                ) {
                    if rolls(&group, &surfaces, &bounds) == Some(true) {
                        vehicles.push(group);
                    } else {
                        loose.push(group);
                    }
                }
            }
        }
    }
    loose.retain(|group| {
        !group
            .iter()
            .any(|&i| couplers.contains(&i) || !lines[i].is_empty())
    });
    take_resting(&mut vehicles, &mut loose, &bounds);
    for members in &mut vehicles {
        brick_math::sort(members);
    }
    Ok(Running {
        bounds,
        lines,
        assemblies,
        joined,
        seated,
        vehicles,
    })
}

fn assemble<L: Library>(
    geometry: &mut Geometry<L>,
    instances: &[ModelInstance],
    lines: &mut [Vec<AxleLine>],
) -> Result<Vec<Option<Assembly>>, VehicleError> {
    let mut held: Vec<(Spindle, Rc<Vec<RollingSurface>>)> = Vec::new();
    for (i, placed) in instances.iter().enumerate() {
        if !lines[i].is_empty() || geometry.gear.rails.is_empty() {
            continue;
        }
        let surfaces = match geometry.rolling(&placed.part) {
            Err(VehicleError::NoStudRing) => break,
            read => read?,
        };
        if let Some(found) = spindle(i, &surfaces) {
            if horizontal(&placed.matrix, found.axis) {
                held.push((found, surfaces));
            }
        }
    }
    let spindles: Vec<(Spindle, &[RollingSurface])> = held
        .iter()
        .map(|(found, surfaces)| (found.clone(), surfaces.as_slice()))
        .collect();
    let matrices: Vec<&Affine> = instances.iter().map(|placed| &placed.matrix).collect();
    let mut assemblies: Vec<Option<Assembly>> = (0..instances.len()).map(|_| None).collect();
    for cluster in clusters(&spindles, &matrices) {
        let [line] = axle_lines(&cluster.bands, geometry.gear.rails)[..] else {
            continue;
        };
        let assembly = Assembly {
            members: cluster.members,
            owner: cluster.frame,
        };
        let pieces = geometry.assembled(instances, &assembly)?;
        let owner = &instances[assembly.owner];
        match measure_axle(
            geometry,
            assembly.owner,
            owner,
            &line,
            geometry.gear.rails,
            Some(pieces),
        ) {
            Ok(_) => {}
            Err(
                VehicleError::UnseparatedWheels { .. } | VehicleError::WheelsNotMirrored { .. },
            ) => continue,
            Err(error) => return Err(error),
        }
        for member in &assembly.members {
            let Some(mapped) = map_line(
                &instances[cluster.frame].matrix,
                &instances[member.instance].matrix,
                line.axis,
                line.at,
            ) else {
                continue;
            };
            lines[member.instance].push(AxleLine {
                axis: mapped.axis,
                at: mapped.at,
                centre: mapped.halves(line.centre),
                ..line
            });
            assemblies[member.instance] = Some(assembly.clone());
        }
    }
    Ok(assemblies)
}

pub fn measured_members<L: Library>(
    library: &L,
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    gear: RunningGear,
    known: KnownParts,
) -> Result<Vec<usize>, VehicleError> {
    let mut geometry = Geometry::new(library, gear, known);
    let mut lines = Vec::with_capacity(instances.len());
    for placed in instances {
        let local = geometry.bounds(&placed.part)?;
        lines.push(geometry.axle_lines(placed, &local)?);
    }
    let assemblies = assemble(&mut geometry, instances, &mut lines)?;
    if lines.iter().all(Vec::is_empty) {
        return Ok(Vec::new());
    }
    let mut neighbours = contact_graph(instances, faces);
    brick_solid::contact::link_assemblies(&mut neighbours, &assemblies);
    let couplers = coupler_instances(instances, faces);
    let mut measured: Vec<usize> =
        brick_solid::contact::components(&neighbours, vec![false; instances.len()])
            .into_iter()
            .filter(|group| group.iter().any(|&i| !lines[i].is_empty()))
            .flatten()
            .filter(|i| !lines[*i].is_empty() || couplers.contains(i))
            .collect();
    brick_math::sort(&mut measured);
    Ok(measured)
}

pub fn detect_vehicles<L: Library>(
    library: &L,
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    surfaces: &[&PartSurface],
    gear: RunningGear,
    known: KnownParts,
) -> Result<(Vec<Vehicle>, Option<String>), VehicleError> {
    let mut geometry = Geometry {
        surfaces,
        ..Geometry::new(library, gear, known)
    };
    let running = running(&mut geometry, instances, faces, surfaces)?;
    let mut vehicles = Vec::with_capacity(running.vehicles.len());
    let mut issues: Vec<String> = Vec::new();
    let mut refused: Option<VehicleError> = None;
    let mut carried = vec![false; instances.len()];
    for members in &running.vehicles {
        match analyse(&mut geometry, instances, faces, &running, members) {
            Ok(analysed) => {
                for vehicle in &analysed {
                    vehicle_parts(vehicle).for_each(|i| carried[i] = true);
                }
                vehicles.extend(analysed);
            }
            Err(reason) if refuses_running_gear(&reason) => {
                members.iter().for_each(|&i| carried[i] = true);
                let reason = explained(reason, instances, faces, &running, members);
                issues.push(format!("a car in it won't run on the rails: {reason}"));
                refused.get_or_insert(reason);
            }
            Err(reason) => return Err(reason),
        }
    }
    if vehicles.is_empty() {
        return refused.map_or(Ok((vehicles, None)), Err);
    }
    issues.extend(lost_parts(
        &mut vehicles,
        instances,
        faces,
        surfaces,
        &running,
        &mut carried,
    ));
    let issue = (!issues.is_empty()).then(|| issues.join("; "));
    Ok((vehicles, issue))
}

fn vehicle_parts(vehicle: &Vehicle) -> impl Iterator<Item = usize> + '_ {
    vehicle
        .body
        .iter()
        .chain(vehicle.bogies.iter().flat_map(|bogie| &bogie.instances))
        .copied()
}

fn lost_parts(
    vehicles: &mut [Vehicle],
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    surfaces: &[&PartSurface],
    running: &Running,
    carried: &mut [bool],
) -> Vec<String> {
    let bounds = &running.bounds;
    let couplers = coupler_instances(instances, faces);
    let coupler = |i: usize| couplers.contains(&i);
    let rails_of = |members: &mut dyn Iterator<Item = usize>| {
        members
            .filter_map(|m| running_surface(&instances[m], &running.lines[m]))
            .reduce(f64::min)
    };
    let overlaps = crate::kept_joints::overlaps;
    let mut loose: Vec<Vec<usize>> =
        brick_solid::contact::components(&running.joined, carried.to_vec())
            .into_iter()
            .filter(|group| {
                group
                    .iter()
                    .all(|&i| !coupler(i) && running.lines[i].is_empty())
            })
            .collect();
    loop {
        let before = loose.len();
        loose.retain(|group| {
            let carrier = vehicles.iter_mut().find(|vehicle| {
                let rails = rails_of(&mut vehicle_parts(vehicle));
                let shares_axle = |part: usize, m: usize| {
                    let within = shared_box(&bounds[part], &bounds[m]);
                    (0..3).all(|axis| within[0][axis] < within[1][axis])
                        && origin(&instances[part].matrix)[UP] == origin(&instances[m].matrix)[UP]
                };
                group.iter().all(|&part| {
                    rails.is_none_or(|rails| bounds[part][0][UP] > rails)
                        || vehicle_parts(vehicle).any(|m| shares_axle(part, m))
                }) && group.iter().any(|&part| {
                    vehicle_parts(vehicle).any(|m| {
                        let within = shared_box(&bounds[part], &bounds[m]);
                        shares_axle(part, m)
                            || (overlaps(&bounds[part], &bounds[m])
                                && surfaces[part].within(&instances[part].matrix, within)
                                && surfaces[m].within(&instances[m].matrix, within))
                    })
                })
            });
            let Some(vehicle) = carrier else {
                return true;
            };
            vehicle.body.extend(group);
            brick_math::sort(&mut vehicle.body);
            group.iter().for_each(|&part| carried[part] = true);
            false
        });
        if loose.len() == before {
            break;
        }
    }
    let mut issues = Vec::new();
    for group in brick_solid::contact::components(&running.joined, carried.to_vec()) {
        let group_box = enclosing(&group, bounds);
        if !running.vehicles.iter().any(|members| {
            let car = enclosing(members, bounds);
            let rails = rails_of(&mut members.iter().copied());
            overlaps(&group_box, &car) && rails.is_none_or(|rails| group_box[0][UP] > rails)
        }) {
            continue;
        }
        let lost: Vec<usize> = group.iter().copied().filter(|&i| coupler(i)).collect();
        if lost.is_empty()
            && group.iter().any(|&i| {
                (0..instances.len())
                    .any(|m| carried[m] && instances[m].submodel == instances[i].submodel)
            })
        {
            let mut names: Vec<&str> = group.iter().map(|&i| instances[i].part.as_str()).collect();
            brick_math::sort(&mut names);
            names.dedup();
            issues.push(format!(
                "{} left off the car: {}",
                counted(group.len(), "part", "parts"),
                names.join(", ")
            ));
        }
        issues.extend(lost.into_iter().map(|i| {
            let part = &instances[i].part;
            match near_miss(instances, faces, running, &[i]) {
                Some(miss) => format!(
                    "a coupler in it is lost: {} sits {} LDU across and {} LDU along its joint from {}, so the two don't join",
                    miss.part,
                    trimmed_ldu(miss.across),
                    trimmed_ldu(miss.along),
                    miss.other
                ),
                None => format!(
                    "a coupler in it is lost: {part} is not joined to the car it belongs on"
                ),
            }
        }));
    }
    issues
}

struct Truck {
    members: Vec<usize>,
    joints: Vec<Joint>,
}

fn refuses_running_gear(reason: &VehicleError) -> bool {
    matches!(
        reason,
        VehicleError::TooFewGuides { .. }
            | VehicleError::BogieUnderManyBodies { .. }
            | VehicleError::BodyOnBody
            | VehicleError::SharedBogieInside
            | VehicleError::OffTheRails(_)
            | VehicleError::RunningGearCannotCarry { .. }
    )
}

fn explained(
    reason: VehicleError,
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    running: &Running,
    members: &[usize],
) -> VehicleError {
    if !refuses_running_gear(&reason) {
        return reason;
    }
    match near_miss(instances, faces, running, members) {
        Some(miss) => VehicleError::Misjoined {
            reason: Box::new(reason),
            miss,
        },
        None => reason,
    }
}

fn missed(pose: &Affine, a: &FaceLine, b: &FaceLine) -> Option<(f64, f64)> {
    let ldu = |steps: i32| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    let own = (a.face.origin.map(ldu), a.face.paired_direction());
    let seen = (
        pose.apply(b.face.origin.map(ldu)),
        b.face.turned_direction(pose)?,
    );
    let ((root, outward), (mouth, opening), male, female) = match (a.face.gender, b.face.gender) {
        (Gender::Male, Gender::Female) => (own, seen, a.face, b.face),
        (Gender::Female, Gender::Male) => (seen, own, b.face, a.face),
        _ => return None,
    };
    let axis = usize::from(outward / 2);
    if usize::from(opening / 2) != axis || opening == outward {
        return None;
    }
    let [p, q] = across(axis);
    let across = planar_length(mouth[p] - root[p], mouth[q] - root[q]);
    let offset = (mouth[axis] - root[axis]) * f64::from(direction_sign(outward));
    let engaged = Mate::new(&male.shape()?, &female.shape()?).offsets();
    let along = engaged
        .ranges()
        .iter()
        .map(|&[from, to]| {
            let [from, to] = [ldu(from), ldu(to)];
            (from - offset).max(offset - to).max(0.0)
        })
        .reduce(f64::min)?;
    let bore = |face: &PartFace| {
        face.sections
            .iter()
            .map(|section| section.size)
            .fold(0.0, f64::max)
    };
    let near =
        across <= bore(male) + bore(female) && along <= face_reach(male) + face_reach(female);
    (across + along > 0.0 && near).then_some((across, along))
}

fn connectors_miss(instances: &[ModelInstance], faces: &[&[PartFace]], a: usize, b: usize) -> bool {
    let face = |i: usize| faces.get(i).copied().unwrap_or_default();
    if face(a).is_empty() || face(b).is_empty() {
        return false;
    }
    let Some(inverse) = inverse(&instances[a].matrix) else {
        return false;
    };
    let pose = identified_pose(inverse.then(&instances[b].matrix));
    let lines = |i: usize| face_lines(instances, i, &placed_faces(&instances[i], face(i)));
    let other = lines(b);
    lines(a)
        .iter()
        .any(|x| other.iter().any(|y| missed(&pose, x, y).is_some()))
}

fn near_miss(
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    running: &Running,
    vehicle: &[usize],
) -> Option<NearMiss> {
    let members: Vec<usize> = (0..instances.len()).collect();
    let placed = placed_members(instances, faces, &members);
    let joins = Joins::new(instances, &members, &placed, &running.joined);
    let mut linked = vec![Vec::new(); instances.len()];
    for &i in &members {
        for &other in joins.engaged(i) {
            linked[i].push(other);
        }
    }
    for (&i, joint) in &joins.turning {
        for &other in &joint.receivers {
            linked[i].push(other);
            linked[other].push(i);
        }
    }
    let mut assembly = members.clone();
    for group in brick_solid::contact::components(&linked, vec![false; instances.len()]) {
        group.iter().for_each(|&p| assembly[p] = group[0]);
    }
    let turns_or_rolls = |i: usize| {
        !running.lines[i].is_empty()
            || joins.turning.contains_key(&i)
            || pivot_of(&instances[i], &placed[&i]).is_some()
    };
    let truck_joint = |i: usize| {
        turns_or_rolls(i)
            && members.iter().any(|&w| {
                !running.lines[w].is_empty()
                    && (w == i || stands_over(&running.bounds[i], &running.bounds[w]))
            })
    };
    let mut best: Option<(MissRank, f64, NearMiss)> = None;
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for &m in vehicle {
        for &other in &members {
            if other != m {
                pairs.push((m.min(other), m.max(other)));
            }
        }
    }
    brick_math::sort(&mut pairs);
    pairs.dedup();
    for (a, b) in pairs {
        {
            if assembly[a] == assembly[b]
                || !crate::kept_joints::overlaps(&running.bounds[a], &running.bounds[b])
            {
                continue;
            }
            let Some(pose) = joins.poses.seen_from(a, b) else {
                continue;
            };
            let (own, other) = (&joins.lines[&a], &joins.lines[&b]);
            let (named, partner) = if turns_or_rolls(b) && !turns_or_rolls(a) {
                (b, a)
            } else {
                (a, b)
            };
            let outranked = if truck_joint(named) {
                MissRank::TruckJoint {
                    partner_plan_area: plan_overlap_area(
                        &running.bounds[partner],
                        &running.bounds[partner],
                    ),
                }
            } else {
                MissRank::Other {
                    pivot: turns_or_rolls(named),
                }
            };
            for x in own {
                for y in other {
                    let Some((across, along)) = missed(&pose, x, y) else {
                        continue;
                    };
                    let distance = planar_length(across, along);
                    let better = best
                        .as_ref()
                        .is_none_or(|(worse, least, _)| outranked.before(worse, distance, *least));
                    if better {
                        best = Some((
                            outranked,
                            distance,
                            NearMiss {
                                part: instances[named].part.clone(),
                                other: instances[partner].part.clone(),
                                across,
                                along,
                            },
                        ));
                    }
                }
            }
        }
    }
    best.map(|(_, _, miss)| miss)
}

fn carried_by_group(group: &[usize], axles: &[Axle]) -> usize {
    axles
        .iter()
        .filter(|axle| group.binary_search(&axle.instance).is_ok())
        .count()
}

struct Joins<'f> {
    members: &'f [usize],
    poses: Poses<'f>,
    lines: HashMap<usize, Vec<FaceLine<'f>>>,
    rigid: HashMap<usize, Vec<usize>>,
    engaged: HashMap<usize, Vec<usize>>,
    turning: HashMap<usize, Joint>,
}

impl<'f> Joins<'f> {
    fn new(
        instances: &'f [ModelInstance],
        members: &'f [usize],
        placed: &HashMap<usize, Vec<PlacedFace<'f>>>,
        joined: &[Vec<usize>],
    ) -> Joins<'f> {
        let poses = Poses::new(instances);
        let lines: HashMap<usize, Vec<FaceLine>> = members
            .iter()
            .map(|&i| {
                let own = placed.get(&i).map(Vec::as_slice).unwrap_or_default();
                (i, face_lines(instances, i, own))
            })
            .collect();
        let inside: HashMap<usize, (Joint, u16)> = members
            .iter()
            .filter_map(|&i| internal_joint(&poses, &lines[&i]).map(|turning| (i, turning)))
            .collect();
        let held: HashMap<usize, Vec<FaceLine>> = members
            .iter()
            .map(|&i| {
                let upper = inside.get(&i).map(|(_, upper)| *upper);
                let own = lines[&i]
                    .iter()
                    .copied()
                    .filter(|line| Some(line.face.piece) != upper)
                    .collect();
                (i, own)
            })
            .collect();
        let mut rigid: HashMap<usize, Vec<usize>> =
            members.iter().map(|&i| (i, Vec::new())).collect();
        let mut engaged: HashMap<usize, Vec<usize>> =
            members.iter().map(|&i| (i, Vec::new())).collect();
        let inside_members: BTreeSet<usize> = members.iter().copied().collect();
        for &a in members {
            let partners = joined.get(a).map(Vec::as_slice).unwrap_or_default();
            for &b in partners
                .iter()
                .filter(|&&b| b > a && inside_members.contains(&b))
            {
                let pose = poses.seen_from(a, b);
                let mates: Vec<(&FaceLine, &FaceLine)> = held[&a]
                    .iter()
                    .flat_map(|x| held[&b].iter().map(move |y| (x, y)))
                    .filter(|(x, y)| engages_seen(pose.as_ref(), x, y))
                    .collect();
                if mates.is_empty() {
                    continue;
                }
                engaged.entry(a).or_default().push(b);
                engaged.entry(b).or_default().push(a);
                if !on_one_spinning_line(&poses, &mates) {
                    rigid.entry(a).or_default().push(b);
                    rigid.entry(b).or_default().push(a);
                }
            }
        }
        let turning = inside
            .into_iter()
            .map(|(i, (joint, upper))| {
                let top: Vec<FaceLine> = lines[&i]
                    .iter()
                    .copied()
                    .filter(|line| line.face.piece == upper)
                    .collect();
                let receivers = members
                    .iter()
                    .copied()
                    .filter(|&other| other != i && rigidly_joined(&poses, &top, &held[&other]))
                    .collect();
                (i, Joint { receivers, ..joint })
            })
            .collect();
        Joins {
            members,
            poses,
            lines,
            rigid,
            engaged,
            turning,
        }
    }

    fn engaged(&self, part: usize) -> &[usize] {
        self.engaged
            .get(&part)
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    fn vertical(&self, members: &[usize]) -> Vec<&FaceLine<'f>> {
        members
            .iter()
            .filter_map(|i| self.lines.get(i))
            .flatten()
            .filter(|line| line.axis == UP)
            .collect()
    }

    fn links(&self, part: usize) -> &[usize] {
        self.rigid.get(&part).map(Vec::as_slice).unwrap_or_default()
    }

    fn component(&self, seed: usize, within: impl Fn(usize) -> bool) -> Vec<usize> {
        self.spread(seed, |part| self.links(part).to_vec(), within)
    }

    fn spread(
        &self,
        seed: usize,
        next: impl Fn(usize) -> Vec<usize>,
        within: impl Fn(usize) -> bool,
    ) -> Vec<usize> {
        let mut reached = vec![seed];
        let mut queue = VecDeque::from([seed]);
        while let Some(part) = queue.pop_front() {
            for other in next(part) {
                if within(other) && !reached.contains(&other) {
                    reached.push(other);
                    queue.push_back(other);
                }
            }
        }
        brick_math::sort(&mut reached);
        reached
    }
}

fn trucks<L: Library>(
    geometry: &mut Geometry<L>,
    instances: &[ModelInstance],
    placed: &HashMap<usize, Vec<PlacedFace>>,
    local: &[Bounds],
    axles: &[Axle],
    joins: &Joins,
) -> Result<Vec<Truck>, VehicleError> {
    let members = joins.members;
    let vertical = joins.vertical(members);
    let mut candidates: Vec<(Joint, Vec<usize>)> = Vec::new();
    for (position, &i) in members.iter().enumerate() {
        let own = placed.get(&i).map(Vec::as_slice).unwrap_or_default();
        let joint = match joint_of(geometry, &joins.poses, i, own, &vertical)? {
            Some(joint) => joint,
            None => match joins.turning.get(&i) {
                Some(turning) => turning.clone(),
                None => continue,
            },
        };
        let mut truck = joins.component(i, |_| true);
        if let Some(heading) = plan_axes(&instances[i].matrix) {
            let under: Vec<usize> = Framed::new(members, instances, local, heading, joins)
                .below(position, joint.cut)
                .into_iter()
                .map(|at| members[at])
                .collect();
            loop {
                let loose: Vec<usize> = under
                    .iter()
                    .copied()
                    .filter(|part| truck.binary_search(part).is_err())
                    .filter(|&part| {
                        let in_truck = |link: &usize| truck.binary_search(link).is_ok();
                        !joins.engaged(part).is_empty() && joins.engaged(part).iter().all(in_truck)
                    })
                    .collect();
                if loose.is_empty() {
                    break;
                }
                truck.extend(loose);
                brick_math::sort(&mut truck);
            }
        }
        let fixed = joint
            .receivers
            .iter()
            .any(|receiver| truck.binary_search(receiver).is_ok());
        let held_from_above = joins.links(i).iter().any(|&other| {
            geometry.bounds(&instances[other].part).is_ok_and(|own| {
                world_bounds(&instances[other].matrix, own)[0][UP] >= joint.pivot[UP]
            })
        });
        let carried = carried_by_group(&truck, axles);
        if fixed || held_from_above || carried == 0 || carried == axles.len() {
            continue;
        }
        candidates.push((joint, truck));
    }
    let holds = |outer: &[usize], inner: &[usize]| {
        inner.iter().all(|part| outer.binary_search(part).is_ok())
    };
    let nested = |k: usize| {
        candidates
            .iter()
            .any(|(_, other)| *other != candidates[k].1 && holds(other, &candidates[k].1))
    };
    let mut trucks: Vec<Truck> = Vec::new();
    for (k, (joint, truck)) in candidates.iter().enumerate() {
        if nested(k) {
            continue;
        }
        if let Some(same) = trucks.iter_mut().find(|known| known.members == *truck) {
            same.joints.push(joint.clone());
        } else if !trucks.iter().any(|known| {
            known
                .members
                .iter()
                .any(|part| truck.binary_search(part).is_ok())
        }) {
            trucks.push(Truck {
                members: truck.clone(),
                joints: vec![joint.clone()],
            });
        }
    }
    Ok(trucks)
}

fn split_bodies(trucks: &mut [Truck], axles: &[Axle], joins: &Joins) -> Vec<Vec<usize>> {
    let members = joins.members;
    let in_truck = |part: usize| trucks.iter().any(|truck| truck.members.contains(&part));
    let mut seen: Vec<usize> = Vec::new();
    let mut bodies: Vec<Vec<usize>> = Vec::new();
    let mut loads: Vec<Vec<usize>> = Vec::new();
    for &seed in members {
        if in_truck(seed) || seen.contains(&seed) {
            continue;
        }
        let group = joins.spread(
            seed,
            |part| joins.engaged(part).to_vec(),
            |part| !in_truck(part),
        );
        seen.extend(&group);
        let supported = group.iter().any(|part| {
            axles.iter().any(|axle| axle.instance == *part)
                || trucks.iter().any(|truck| {
                    truck
                        .joints
                        .iter()
                        .any(|joint| joint.receivers.contains(part))
                })
        });
        if supported {
            bodies.push(group);
        } else {
            loads.push(group);
        }
    }
    if bodies.is_empty() {
        return vec![loads.concat()];
    }
    for load in loads {
        let joined_truck = trucks.iter_mut().find(|truck| {
            load.iter().any(|&part| {
                joins
                    .engaged(part)
                    .iter()
                    .any(|joined| truck.members.contains(joined))
            })
        });
        match joined_truck {
            Some(truck) => {
                truck.members.extend(load);
                brick_math::sort(&mut truck.members);
            }
            None => bodies[0].extend(load),
        }
    }
    for body in &mut bodies {
        brick_math::sort(body);
    }
    bodies
}

fn plan_extent(members: &[usize], bounds: &[Bounds]) -> f64 {
    let [min, max] = enclosing(members, bounds);
    (max[0] - min[0]).max(max[2] - min[2])
}

fn ride_trucks(
    bodies: Vec<Vec<usize>>,
    mut trucks: Vec<Truck>,
    axles: &[Axle],
    bounds: &[Bounds],
) -> (Vec<Vec<usize>>, Vec<Truck>) {
    let mut kept = Vec::with_capacity(bodies.len());
    for body in bodies {
        let inside = |part: &usize| body.binary_search(part).is_ok();
        let turns_on = |joint: &Joint| joint.receivers.iter().any(inside);
        let wheeled = axles.iter().any(|axle| inside(&axle.instance));
        let carriers: Vec<usize> = (0..trucks.len())
            .filter(|&t| trucks[t].joints.iter().any(turns_on))
            .collect();
        let rides = match carriers.as_slice() {
            [t] if !wheeled => {
                trucks[*t].joints.iter().any(|joint| !turns_on(joint))
                    && plan_extent(&body, bounds) <= plan_extent(&trucks[*t].members, bounds)
            }
            _ => false,
        };
        if !rides {
            kept.push(body);
            continue;
        }
        let truck = &mut trucks[carriers[0]];
        truck.joints.retain(|joint| !turns_on(joint));
        truck.members.extend(body.iter().copied());
        brick_math::sort(&mut truck.members);
    }
    (kept, trucks)
}

fn root(parent: &mut [usize], mut at: usize) -> usize {
    while parent[at] != at {
        parent[at] = parent[parent[at]];
        at = parent[at];
    }
    at
}

struct Layout {
    bodies: Vec<Vec<usize>>,
    trucks: Vec<Truck>,
    under: Vec<Vec<(usize, Vec3)>>,
}

fn lay_out(bodies: Vec<Vec<usize>>, trucks: Vec<Truck>) -> Result<Layout, VehicleError> {
    let body_of = |part: usize| {
        bodies
            .iter()
            .position(|body| body.binary_search(&part).is_ok())
            .ok_or(VehicleError::BodyOnBody)
    };
    let mut parent: Vec<usize> = (0..bodies.len()).collect();
    let mut resting: Vec<Vec<(usize, Vec3)>> = Vec::with_capacity(trucks.len());
    for truck in &trucks {
        let mut joints = Vec::new();
        for joint in &truck.joints {
            let on = joint
                .receivers
                .iter()
                .map(|&receiver| body_of(receiver))
                .collect::<Result<Vec<usize>, _>>()?;
            let Some((&first, others)) = on.split_first() else {
                continue;
            };
            for &other in others {
                let (a, b) = (root(&mut parent, first), root(&mut parent, other));
                parent[b] = a;
            }
            joints.push((first, joint.pivot));
        }
        resting.push(joints);
    }
    let mut merged: Vec<Vec<usize>> = vec![Vec::new(); bodies.len()];
    for (b, body) in bodies.into_iter().enumerate() {
        merged[root(&mut parent, b)].extend(body);
    }
    let mut kept: Vec<(Truck, Vec<(usize, Vec3)>)> = Vec::new();
    for (truck, joints) in trucks.into_iter().zip(resting) {
        let joints: Vec<(usize, Vec3)> = joints
            .into_iter()
            .map(|(body, pivot)| (root(&mut parent, body), pivot))
            .collect();
        let on: BTreeSet<usize> = joints.iter().map(|(body, _)| *body).collect();
        if on.len() < joints.len() {
            let [body] = on.into_iter().collect::<Vec<_>>()[..] else {
                return Err(VehicleError::BodyOnBody);
            };
            merged[body].extend(truck.members);
        } else if !(1..=2).contains(&on.len()) {
            return Err(VehicleError::BogieUnderManyBodies { bodies: on.len() });
        } else {
            kept.push((truck, joints));
        }
    }
    let roots: Vec<usize> = (0..merged.len())
        .filter(|&b| !merged[b].is_empty())
        .collect();
    let mut under: Vec<Vec<(usize, Vec3)>> = vec![Vec::new(); roots.len()];
    let mut trucks = Vec::with_capacity(kept.len());
    for (t, (truck, joints)) in kept.into_iter().enumerate() {
        for (body, pivot) in joints {
            let at = roots.iter().position(|&r| r == body).unwrap_or_default();
            under[at].push((t, pivot));
        }
        trucks.push(truck);
    }
    let bodies = roots
        .into_iter()
        .map(|r| {
            let mut body = std::mem::take(&mut merged[r]);
            brick_math::sort(&mut body);
            body
        })
        .collect();
    Ok(Layout {
        bodies,
        trucks,
        under,
    })
}

struct Gear<'a> {
    axles: &'a [Axle],
    truck_axles: &'a [Vec<usize>],
    rails: &'a [RailHeadBand],
}

fn guide_frame(front: Vec3, rear: Vec3) -> PlanFrame {
    let forward = sub(front, rear);
    let plan_length = planar_length(forward[0], forward[2]);
    let centre = midpoint(front, rear);
    PlanFrame {
        origin: [centre[0], centre[2]],
        cos: forward[0] / plan_length,
        sin: forward[2] / plan_length,
    }
}

fn followers(
    points: &[GuidePoint],
    pair: [usize; 2],
    frame: &PlanFrame,
    gear: &Gear,
) -> Vec<Follower> {
    points
        .iter()
        .enumerate()
        .filter(|(at, _)| !pair.contains(at))
        .map(|(_, point)| {
            let carried: &[usize] = match &point.support {
                Support::Axle(k) => std::slice::from_ref(k),
                Support::Truck(t) => &gear.truck_axles[*t],
            };
            Follower {
                at: frame.local(point.at),
                swings: matches!(point.support, Support::Truck(_)) && carried.len() == 1,
                axles: carried
                    .iter()
                    .map(|&k| (frame.local(gear.axles[k].centre), gear.axles[k].flange_edge))
                    .collect(),
            }
        })
        .collect()
}

fn guide_points(
    body: &[usize],
    under: &[(usize, Vec3)],
    shared: &[bool],
    gear: &Gear,
) -> Result<(Vec<GuidePoint>, [usize; 2]), VehicleError> {
    let mut points: Vec<GuidePoint> = gear
        .axles
        .iter()
        .enumerate()
        .filter(|(_, axle)| body.binary_search(&axle.instance).is_ok())
        .map(|(k, axle)| GuidePoint {
            support: Support::Axle(k),
            at: axle.centre,
        })
        .collect();
    points.extend(under.iter().map(|&(t, pivot)| GuidePoint {
        support: Support::Truck(t),
        at: pivot,
    }));
    let distinct = distinct_points(&points);
    if distinct < 2 {
        return Err(VehicleError::TooFewGuides { guides: distinct });
    }
    let joints: Vec<usize> = (0..points.len())
        .filter(|&at| matches!(points[at].support, Support::Truck(t) if shared[t]))
        .collect();
    let mut best: Option<([usize; 2], Fit, f64)> = None;
    for a in 0..points.len() {
        for b in (a + 1)..points.len() {
            let apart = plan_apart(points[a].at, points[b].at);
            if apart == 0.0 || joints.iter().any(|joint| *joint != a && *joint != b) {
                continue;
            }
            let pair = if ahead_of(points[a].at, points[b].at) {
                [a, b]
            } else {
                [b, a]
            };
            let frame = guide_frame(points[pair[0]].at, points[pair[1]].at);
            let fit = fit_on_curves(
                gear.rails,
                apart / 2.0,
                &followers(&points, pair, &frame, gear),
            );
            let better = best.as_ref().is_none_or(|(_, known, most)| {
                fit.excess < known.excess || (fit.excess == known.excess && apart > *most)
            });
            if better {
                best = Some((pair, fit, apart));
            }
        }
    }
    let (pair, fit, _) = best.ok_or(VehicleError::SharedBogieInside)?;
    match fit.failure {
        Some(failure) if fit.excess > 0.0 => Err(VehicleError::OffTheRails(failure)),
        _ => Ok((points, pair)),
    }
}

fn orient(
    bodies_under: &[Vec<usize>],
    guides: &mut [(Vec<GuidePoint>, [usize; 2])],
) -> Result<(), VehicleError> {
    let end_of = |guides: &(Vec<GuidePoint>, [usize; 2]), t: usize| {
        guides
            .1
            .iter()
            .position(|&g| guides.0[g].support == Support::Truck(t))
    };
    let mut seen = vec![false; guides.len()];
    for start in 0..guides.len() {
        if seen[start] {
            continue;
        }
        seen[start] = true;
        let mut queue = VecDeque::from([start]);
        while let Some(body) = queue.pop_front() {
            for (t, bodies) in bodies_under.iter().enumerate() {
                let [a, b] = bodies.as_slice() else {
                    continue;
                };
                let other = if *a == body {
                    *b
                } else if *b == body {
                    *a
                } else {
                    continue;
                };
                let (Some(here), Some(there)) =
                    (end_of(&guides[body], t), end_of(&guides[other], t))
                else {
                    return Err(VehicleError::SharedBogieInside);
                };
                if here == there {
                    if seen[other] {
                        return Err(VehicleError::SharedBogieInside);
                    }
                    guides[other].1.swap(0, 1);
                }
                if !seen[other] {
                    seen[other] = true;
                    queue.push_back(other);
                }
            }
        }
    }
    Ok(())
}

fn analyse<L: Library>(
    geometry: &mut Geometry<L>,
    instances: &[ModelInstance],
    faces: &[&[PartFace]],
    running: &Running,
    members: &[usize],
) -> Result<Vec<Vehicle>, VehicleError> {
    let rails = geometry.gear.rails;
    let mut axles = Vec::new();
    for &i in members {
        let (owner, assembled, holder) = match &running.assemblies[i] {
            Some(assembly) if members.iter().find(|&&m| assembly.holds(m)) != Some(&i) => continue,
            Some(assembly) => (
                assembly.owner,
                Some(geometry.assembled(instances, assembly)?),
                assembly.holder(members, |a, b| {
                    let (a_faces, b_faces) = (
                        faces.get(a).copied().unwrap_or_default(),
                        faces.get(b).copied().unwrap_or_default(),
                    );
                    parts_join(&instances[a], a_faces, &instances[b], b_faces)
                        || parts_join(&instances[b], b_faces, &instances[a], a_faces)
                        || running.seated.contains(&(a, b))
                }),
            ),
            None => (i, None, i),
        };
        for line in &running.lines[owner] {
            axles.push(Axle {
                instance: holder,
                ..measure_axle(
                    geometry,
                    owner,
                    &instances[owner],
                    line,
                    rails,
                    assembled.clone(),
                )?
            });
        }
    }
    let placed = placed_members(instances, faces, members);
    let local = members
        .iter()
        .map(|&i| geometry.bounds(&instances[i].part))
        .collect::<Result<Vec<Bounds>, GeometryError>>()?;
    let member_at = |i: usize| members.binary_search(&i).unwrap_or_default();
    let mut joins = Joins::new(instances, members, &placed, &running.joined);
    for &(a, b) in &running.seated {
        if members.binary_search(&a).is_ok() && members.binary_search(&b).is_ok() {
            joins.engaged.entry(a).or_default().push(b);
            joins.engaged.entry(b).or_default().push(a);
        }
    }
    let mut trucks = trucks(geometry, instances, &placed, &local, &axles, &joins)?;
    let bodies = split_bodies(&mut trucks, &axles, &joins);
    let (bodies, trucks) = ride_trucks(bodies, trucks, &axles, &running.bounds);
    let layout = lay_out(bodies, trucks)?;
    let truck_axles: Vec<Vec<usize>> = layout
        .trucks
        .iter()
        .map(|truck| {
            (0..axles.len())
                .filter(|&k| truck.members.binary_search(&axles[k].instance).is_ok())
                .collect()
        })
        .collect();
    let bodies_under: Vec<Vec<usize>> = (0..layout.trucks.len())
        .map(|t| {
            (0..layout.bodies.len())
                .filter(|&b| layout.under[b].iter().any(|&(own, _)| own == t))
                .collect()
        })
        .collect();
    let shared: Vec<bool> = bodies_under
        .iter()
        .map(|bodies| bodies.len() == 2)
        .collect();
    let gear = Gear {
        axles: &axles,
        truck_axles: &truck_axles,
        rails,
    };
    let mut guides = layout
        .bodies
        .iter()
        .zip(&layout.under)
        .map(|(body, under)| guide_points(body, under, &shared, &gear))
        .collect::<Result<Vec<_>, _>>()?;
    orient(&bodies_under, &mut guides)?;
    let owner: Vec<usize> = (0..layout.trucks.len())
        .map(|t| {
            (0..layout.bodies.len())
                .find(|&b| layout.under[b].iter().any(|&(own, _)| own == t))
                .unwrap_or_default()
        })
        .collect();
    let mut vehicles = Vec::with_capacity(layout.bodies.len());
    for (b, body) in layout.bodies.iter().enumerate() {
        let (points, [front, rear]) = &guides[b];
        let under = &layout.under[b];
        let (front, rear) = (points[*front], points[*rear]);
        let forward = sub(front.at, rear.at);
        let yaw = atan2(forward[2], forward[0]);
        let frame = guide_frame(front.at, rear.at);
        let extent = |along: &mut dyn Iterator<Item = f64>| {
            along.fold([f64::NEG_INFINITY, f64::INFINITY], |[ahead, behind], x| {
                [ahead.max(x), behind.min(x)]
            })
        };
        let ends = extent(
            &mut body
                .iter()
                .chain(under.iter().flat_map(|&(t, _)| &layout.trucks[t].members))
                .flat_map(|&i| corners(&instances[i].matrix, local[member_at(i)]))
                .map(|corner| frame.local(corner)[0]),
        );
        let supports = extent(&mut points.iter().map(|point| frame.local(point.at)[0]));
        let length_centre = (ends[0] + ends[1]) / 2.0;
        if length_centre > supports[0] || length_centre < supports[1] {
            return Err(VehicleError::RunningGearCannotCarry {
                supports: supports_of(points),
            });
        }
        let bogies: Vec<Bogie> = under
            .iter()
            .map(|&(t, pivot)| Bogie {
                instances: if owner[t] == b {
                    layout.trucks[t].members.clone()
                } else {
                    Vec::new()
                },
                pivot: frame.local(pivot),
                axles: truck_axles[t]
                    .iter()
                    .map(|&k| frame.local(axles[k].centre))
                    .collect(),
            })
            .collect();
        let guide = |point: GuidePoint| Guide {
            bogie: match point.support {
                Support::Truck(t) => under.iter().position(|&(own, _)| own == t),
                Support::Axle(_) => None,
            },
            at: frame.local(point.at),
            articulated: matches!(point.support, Support::Truck(t) if shared[t]),
        };
        let guides = [guide(front), guide(rear)];
        let own_axles: Vec<usize> = (0..axles.len())
            .filter(|&k| body.binary_search(&axles[k].instance).is_ok())
            .collect();
        let riding: Vec<usize> = own_axles
            .iter()
            .copied()
            .chain(
                under
                    .iter()
                    .flat_map(|&(t, _)| truck_axles[t].iter().copied()),
            )
            .collect();
        let mut drawn: Vec<usize> = body.clone();
        for &(t, _) in under {
            if owner[t] == b {
                drawn.extend(&layout.trucks[t].members);
            }
        }
        brick_math::sort(&mut drawn);
        let bogie_of = |i: usize| {
            under
                .iter()
                .position(|&(t, _)| owner[t] == b && layout.trucks[t].members.contains(&i))
        };
        let mut front_coupler = None;
        let mut rear_coupler = None;
        for &i in &drawn {
            let coupling = placed
                .get(&i)
                .is_some_and(|own| couples(&instances[i], own));
            if !coupling {
                continue;
            }
            let points: Vec<Vec3> = geometry.surfaces[i]
                .points(instances[i].matrix)
                .map(|p| frame.local(p))
                .collect();
            let centroid_ahead = points.iter().map(|p| p[0]).sum::<f64>() > 0.0;
            let (slot, guide) = if centroid_ahead {
                (&mut front_coupler, &guides[0])
            } else {
                (&mut rear_coupler, &guides[1])
            };
            if guide.articulated {
                return Err(VehicleError::CouplerAtJoint {
                    part: instances[i].part.clone(),
                });
            }
            if slot.is_some() {
                return Err(VehicleError::DuplicateCoupler {
                    part: instances[i].part.clone(),
                });
            }
            *slot = Some(Coupler {
                instance: i,
                face: coupler_face(&instances[i], &placed[&i], &frame, centroid_ahead),
                bogie: bogie_of(i),
                obsolete_sources: geometry.obsolete_sources(&instances[i].part)?,
            });
        }
        let rail_contacts = rails
            .iter()
            .enumerate()
            .map(|(r, rail)| {
                let tops: Vec<f64> = riding
                    .iter()
                    .map(|&k| axles[k].centre[1] - axles[k].contact_radii[r])
                    .collect();
                let lowest = tops.iter().copied().fold(f64::INFINITY, f64::min);
                let highest = tops.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                RailContact {
                    rail_part: rail.rail_part.clone(),
                    rail_top_y: lowest,
                    spread: highest - lowest,
                }
            })
            .collect();
        vehicles.push(Vehicle {
            origin: frame.origin,
            yaw,
            body: body.clone(),
            bogies,
            fixed_axles: own_axles
                .iter()
                .map(|&k| frame.local(axles[k].centre))
                .collect(),
            wheelsets: riding
                .iter()
                .map(|&k| Wheelset {
                    instance: axles[k].instance,
                    centre: frame.local(axles[k].centre),
                })
                .collect(),
            guides,
            front_coupler,
            rear_coupler,
            rail_contacts,
            ends,
        });
    }
    Ok(vehicles)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use brick_ldraw::malformed::Malformation;
    use brick_math::trig::{cos, sin};

    struct Files(HashMap<String, String>);

    impl Library for Files {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    #[test]
    fn vehicle_detection_refuses_a_part_with_malformed_geometry() {
        let part = |line: &str| {
            format!("0 Part\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n3 16 0 0 0 20 0 0 0 0 20\n{line}\n")
        };
        let library = Files(HashMap::from([
            (
                "parts/plate.dat".to_string(),
                part("3 16 0 0 0 1 0 0 0 0 1"),
            ),
            (
                "parts/sliver.dat".to_string(),
                part("3 16 0 0 0 40000000000000000 0 0 0 0 1"),
            ),
        ]));
        let placed = |part: &str| ModelInstance {
            part: part.to_string(),
            inline: None,
            color: 16,
            matrix: Affine::IDENTITY,
            submodel: None,
        };
        let gear = RunningGear {
            rails: &[],
            stud_primitives: &[],
        };
        assert_eq!(
            detect_vehicles(
                &library,
                &[placed("plate.dat")],
                &[],
                &[],
                gear,
                KnownParts::default()
            ),
            Ok((Vec::new(), None))
        );
        assert_eq!(
            detect_vehicles(
                &library,
                &[placed("plate.dat"), placed("sliver.dat")],
                &[],
                &[],
                gear,
                KnownParts::default()
            ),
            Err(VehicleError::Malformed {
                findings: vec![MalformedGeometry {
                    file: "parts/sliver.dat".to_string(),
                    malformation: Malformation::Unresolvable,
                }],
            })
        );
    }

    #[test]
    fn a_vehicle_carries_what_rests_on_it_but_not_what_only_lies_within_it_or_stands_beside_it() {
        let floor: Bounds = [[0.0, 0.0, 0.0], [200.0, 8.0, 60.0]];
        let wall: Bounds = [[0.0, 8.0, 0.0], [200.0, 80.0, 8.0]];
        let roof_brick: Bounds = [[0.0, 80.0, 0.0], [200.0, 104.0, 60.0]];
        let roof_tile: Bounds = [[20.0, 104.0, 20.0], [180.0, 112.0, 40.0]];
        let side_sticker: Bounds = [[50.0, 20.0, 8.1], [70.0, 40.0, 8.35]];
        let figure_beside: Bounds = [[50.0, -10.0, 90.0], [70.0, 60.0, 110.0]];
        let slab_beside: Bounds = [[0.0, 80.0, 61.0], [200.0, 104.0, 120.0]];
        let bounds = [
            floor,
            wall,
            roof_brick,
            roof_tile,
            side_sticker,
            figure_beside,
            slab_beside,
        ];
        let mut vehicles = vec![vec![0, 1]];
        let mut loose = vec![vec![2], vec![3], vec![4], vec![5], vec![6]];
        take_resting(&mut vehicles, &mut loose, &bounds);
        vehicles[0].sort_unstable();
        assert_eq!(vehicles, vec![vec![0, 1, 2, 3]]);
        assert_eq!(loose, vec![vec![4], vec![5], vec![6]]);
    }

    fn band(from: i32, to: i32, radii: [i32; 2]) -> RollingSurface {
        RollingSurface::grid(0, [-544, 0], from, to, radii)
    }

    fn mirrored(half: &[RollingSurface]) -> Vec<RollingSurface> {
        half.iter()
            .flat_map(|b| {
                [
                    b.clone(),
                    RollingSurface {
                        axis: b.axis,
                        at: b.at,
                        from: b.to.neg(),
                        to: b.from.neg(),
                        radii: [b.radii[1].clone(), b.radii[0].clone()],
                    },
                ]
            })
            .collect()
    }

    fn rational(numerator: &str, denominator: &str) -> ExactRational {
        ExactRational::parse(numerator, denominator).expect("a rational")
    }

    fn decimal(ldu: &str) -> ExactRational {
        plain_decimal(ldu).expect("a decimal")
    }

    #[test]
    fn a_head_whose_edges_are_rationals_no_decimal_reaches_rides_at_their_exact_contact() {
        let wheelset = [
            mirrored(&[
                band(744, 832, [336, 328]),
                band(704, 744, [464, 336]),
                band(672, 704, [464, 464]),
            ]),
            vec![band(-672, 672, [40, 40])],
        ]
        .concat();
        let curve_end = (
            rational("182362273440230033498750367", "3849315274119504034253125"),
            rational("202092250080675151239940352", "3849315274119504034253125"),
        );

        assert_eq!(
            rides_heads(&wheelset, 0, &[curve_end]).and_then(|r| r.rational()),
            Some(rational(
                "14173163442046917376103869128",
                "42342468015314544376784375"
            ))
        );
    }

    #[test]
    fn a_ridge_in_a_grooved_head_carries_no_load_and_the_gauge_ends_at_the_innermost_band() {
        let ridged = [
            mirrored(&[
                band(672, 704, [464, 464]),
                band(704, 744, [464, 336]),
                band(744, 768, [336, 336]),
                band(768, 800, [400, 400]),
                band(800, 832, [336, 336]),
            ]),
            vec![band(-672, 672, [40, 40])],
        ]
        .concat();
        let whole = (decimal("46.9"), decimal("53.1"));
        let groove_sides = [
            (decimal("50"), decimal("53.1")),
            (decimal("46.9"), decimal("48")),
        ];
        let flange_in_the_groove = [
            mirrored(&[
                band(768, 800, [464, 464]),
                band(744, 768, [336, 336]),
                band(800, 832, [336, 336]),
            ]),
            vec![band(-744, 744, [40, 40])],
        ]
        .concat();

        assert_eq!(
            rides_heads(&ridged, 0, &[whole]).and_then(|r| r.rational()),
            Some(ExactRational::integer(400))
        );
        assert_eq!(
            rides_heads(&ridged, 0, &groove_sides).and_then(|r| r.rational()),
            Some(ExactRational::integer(336))
        );
        assert_eq!(rides_heads(&flange_in_the_groove, 0, &groove_sides), None);
    }

    #[test]
    fn a_line_is_an_axle_only_where_mirrored_treads_cover_both_rail_heads_inside_flanges() {
        let rails = [
            RailHeadBand::from_decimals("ldraw:53401", "46.9", "53.1").expect("rail"),
            RailHeadBand::from_decimals("ldraw:74746", "47.375", "53.625").expect("rail"),
        ];
        let axle = band(-672, 672, [40, 40]);
        let tread = band(744, 832, [336, 328]);
        let flank = band(704, 744, [464, 336]);
        let flange = band(672, 704, [464, 464]);
        let wheelset = [
            mirrored(&[tread.clone(), flank.clone(), flange.clone()]),
            vec![axle.clone()],
        ]
        .concat();
        let rollers = [mirrored(&[band(672, 832, [336, 336])]), vec![axle.clone()]].concat();
        let narrow = [
            mirrored(&[band(440, 520, [336, 336]), band(400, 440, [464, 464])]),
            vec![band(-400, 400, [40, 40])],
        ]
        .concat();
        let flange_on_the_head = [
            mirrored(&[band(800, 900, [336, 336]), band(760, 800, [464, 464])]),
            vec![band(-760, 760, [40, 40])],
        ]
        .concat();
        let lopsided = [
            vec![tread, flank, flange, axle],
            vec![band(-840, -672, [336, 336])],
        ]
        .concat();
        let detected = |bands: &[RollingSurface]| {
            axle_lines(bands, &rails)
                .iter()
                .map(|line| line.centre)
                .collect::<Vec<_>>()
        };

        assert_eq!(detected(&wheelset), vec![0]);
        assert_eq!(detected(&rollers), Vec::<i64>::new());
        assert_eq!(detected(&narrow), Vec::<i64>::new());
        assert_eq!(detected(&flange_on_the_head), Vec::<i64>::new());
        assert_eq!(detected(&lopsided), Vec::<i64>::new());
    }

    #[test]
    fn contact_radius_of_a_cylinder_band_is_its_radius() {
        let radius = 21.0;
        let steps = 64;
        let mut triangles = Vec::new();
        for k in 0..steps {
            let a = k as f64 * std::f64::consts::TAU / steps as f64;
            let b = (k + 1) as f64 * std::f64::consts::TAU / steps as f64;
            let ring = |angle: f64, x: f64| [x, radius * cos(angle), radius * sin(angle)];
            triangles.extend([ring(a, 40.0), ring(b, 40.0), ring(b, 60.0)]);
            triangles.extend([ring(a, 40.0), ring(b, 60.0), ring(a, 60.0)]);
        }
        let measured = contact_radius(&triangles, [0.0; 3], [1.0, 0.0, 0.0], 46.9, 53.1);
        assert!((measured - radius).abs() < 1e-9);
        assert_eq!(
            contact_radius(&triangles, [0.0; 3], [1.0, 0.0, 0.0], 70.0, 80.0),
            0.0
        );
    }
}
