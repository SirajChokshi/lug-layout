#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use brick_compile::bluebrick::relay::Relay;
use brick_compile::bluebrick::{BlueBrickError, BlueBrickMap};
use brick_compile::inline::InlineComparison;
use brick_compile::vehicle::{Coupler, Guide, Vehicle};
use brick_compile::CompileError;
use brick_ldraw::authored::AUTHORED_RULE_VERSION;
use brick_ldraw::flatten::FlattenError;
use brick_ldraw::ldraw::Header;
use brick_ldraw::malformed::{Malformation, MalformedGeometry};
use brick_ldraw::model::{AuthoredColumns, RationalText};
use brick_math::affine::Vec3;
use brick_outcome::Reason;
use brick_solid::cover::{CellsCause, ModelCover};
use brick_solid::lattice::ModelLattice;
use brick_solid::seat::{RefusedSeat, StudIntrusion};
#[cfg(feature = "studio")]
use brick_studio::{StudioArchive, StudioError};
use serde::Serialize;

use crate::request::{CarriedParts, KeptAuthored, Range};

pub type Blobs = BTreeMap<&'static str, Range>;

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BakePhases {
    pub decode_ms: f64,
    pub compile_ms: f64,
    pub lattice_ms: f64,
    pub cover_ms: f64,
    pub vehicles_ms: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthoredIdentification {
    rule_version: u32,
    rows: AuthoredRows,
    excluded_rotated: AuthoredLines,
    excluded_track: AuthoredLines,
    carried: CarriedParts,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthoredRows {
    line: Vec<usize>,
    line_kind: Vec<&'static str>,
    axis: Vec<u8>,
    printed: Vec<String>,
    grid: Vec<&'static str>,
    identified: Vec<Option<ExactRational>>,
    residual: Vec<Option<ExactRational>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthoredLines {
    line: Vec<usize>,
    line_kind: Vec<&'static str>,
}

#[derive(Serialize)]
struct ExactRational {
    numerator: String,
    denominator: String,
}

impl From<RationalText> for ExactRational {
    fn from(
        RationalText {
            numerator,
            denominator,
        }: RationalText,
    ) -> Self {
        ExactRational {
            numerator,
            denominator,
        }
    }
}

impl From<AuthoredColumns> for AuthoredIdentification {
    fn from(columns: AuthoredColumns) -> Self {
        let rationals = |values: Vec<Option<RationalText>>| {
            values
                .into_iter()
                .map(|v| v.map(ExactRational::from))
                .collect()
        };
        AuthoredIdentification {
            rule_version: AUTHORED_RULE_VERSION,
            rows: AuthoredRows {
                line: columns.line,
                line_kind: columns.line_kind,
                axis: columns.axis,
                printed: columns.printed,
                grid: columns.grid,
                identified: rationals(columns.identified),
                residual: rationals(columns.residual),
            },
            excluded_rotated: AuthoredLines {
                line: columns.excluded_line,
                line_kind: columns.excluded_line_kind,
            },
            excluded_track: AuthoredLines {
                line: columns.excluded_track_line,
                line_kind: columns.excluded_track_line_kind,
            },
            carried: CarriedParts {
                part: columns.carried_part,
                via: columns.carried_via,
                onto: columns.carried_onto,
            },
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all_fields = "camelCase")]
pub enum Reply {
    #[serde(rename = "read")]
    ModelRead {
        sections: Vec<Section>,
        submodel_names: Vec<String>,
        parts: Vec<String>,
        inline_parts: Vec<InlinePair>,
        loose_geometry: Vec<LooseGeometry>,
        instances: usize,
        lsynth: Vec<LsynthGroup>,
        #[serde(skip_serializing_if = "Option::is_none")]
        authored_identification: Option<AuthoredIdentification>,
        blobs: Blobs,
    },
    #[cfg(feature = "studio")]
    #[serde(rename = "read")]
    StudioRead {
        entry: String,
        ldraw: String,
        studio_version: Option<String>,
        converted_lines: usize,
        unconverted_lines: Vec<usize>,
        bricklink_ids: BTreeMap<String, String>,
        custom_parts: Vec<String>,
        custom_files: Vec<CustomFileReply>,
    },
    #[cfg(feature = "studio")]
    #[serde(rename = "rejected")]
    StudioRejected {
        kind: &'static str,
        message: String,
        reason: Reason,
    },
    #[serde(rename = "read")]
    BlueBrickRead { map: BlueBrickMap },
    #[serde(rename = "rejected")]
    BlueBrickRejected { kind: &'static str, message: String },
    #[serde(rename = "relayed")]
    BlueBrickRelayed { relay: Relay },
    #[serde(rename = "compiled")]
    Compiled {
        parts: Vec<PartOutcome>,
        inline: Vec<InlineOutcome>,
        weld_epsilon_ldu: f64,
    },
    #[serde(rename = "need")]
    Need { paths: Vec<String> },
    #[serde(rename = "complete")]
    Complete,
    #[serde(rename = "baked")]
    Baked {
        instances: usize,
        recorded_parts: usize,
        resumed_parts: usize,
        lattice: Option<Lattice>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lattice_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lattice_reason: Option<Reason>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        seat_refusals: Vec<SeatRefusal>,
        cover: Cover,
        #[serde(skip_serializing_if = "Option::is_none")]
        vehicles: Option<Vec<VehicleHeader>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        vehicle_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        glyph: Option<Range>,
        #[serde(skip_serializing_if = "Option::is_none")]
        glyph_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kept_authored: Option<KeptAuthored>,
        phases: BakePhases,
        blobs: Blobs,
    },
    #[serde(rename = "failed")]
    BakeFailed { message: String },
    #[serde(rename = "rides")]
    WheelsetRides { wheelsets: serde_json::Value },
    #[serde(rename = "geometry")]
    TrackGeometry { result: serde_json::Value },
    #[serde(rename = "error")]
    Error {
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<Reason>,
    },
}

impl Reply {
    pub fn error(message: String) -> Reply {
        Reply::Error {
            message,
            reason: None,
        }
    }
}

#[derive(Serialize)]
pub struct InferredRecords {
    pub connectivity: Option<serde_json::Value>,
    pub connectors: Option<serde_json::Value>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    name: String,
    title: String,
    author: String,
    license: Option<String>,
    ldraw_org: Option<String>,
}

impl From<&Header> for Section {
    fn from(header: &Header) -> Self {
        Section {
            name: header.name.clone(),
            title: header.title.clone(),
            author: header.author.clone(),
            license: header.license.clone(),
            ldraw_org: header.ldraw_org.clone(),
        }
    }
}

#[cfg(feature = "studio")]
#[derive(Serialize)]
pub struct CustomFileReply {
    name: String,
    text: String,
}

#[derive(Serialize)]
pub struct LsynthGroup {
    pub label: String,
    pub color: u32,
}

#[derive(Serialize)]
pub struct InlinePair {
    pub inline: String,
    pub official: String,
}

#[derive(Serialize)]
pub struct LooseGeometry {
    pub section: String,
    pub triangles: usize,
    pub quads: usize,
    pub occurrences: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    kind: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    missing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ldraw_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    findings: Option<Vec<MalformedFinding>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cause: Option<&'static str>,
}

#[derive(Serialize)]
pub struct MalformedFinding {
    file: String,
    kind: &'static str,
}

impl From<&MalformedGeometry> for MalformedFinding {
    fn from(found: &MalformedGeometry) -> Self {
        MalformedFinding {
            file: found.file.clone(),
            kind: match found.malformation {
                Malformation::NonFinite => "nonFinite",
                Malformation::Unparsed => "unparsed",
                Malformation::Unresolvable => "unresolvable",
            },
        }
    }
}

impl From<&CompileError> for Failure {
    fn from(error: &CompileError) -> Self {
        let message = error.to_string();
        let failure = |kind| Failure {
            kind,
            message: message.clone(),
            missing: None,
            from: None,
            path: None,
            ldraw_org: None,
            findings: None,
            cause: None,
        };
        match error {
            CompileError::Flatten(FlattenError::Unresolved { reference, from }) => Failure {
                missing: Some(reference.clone()),
                from: Some(from.clone()),
                ..failure("unresolved")
            },
            CompileError::Flatten(FlattenError::TooDeep { .. }) => failure("tooDeep"),
            CompileError::NoStudRing => failure("noStudRing"),
            CompileError::TooLarge { path, cells, .. } => Failure {
                path: Some(path.clone()),
                cause: Some(match cells.cause {
                    CellsCause::BeyondAddressSpace => "beyondAddressSpace",
                    CellsCause::MemoryUnavailable => "memoryUnavailable",
                }),
                ..failure("tooLarge")
            },
            CompileError::Unofficial { path, ldraw_org } => Failure {
                path: Some(path.clone()),
                ldraw_org: Some(ldraw_org.clone()),
                ..failure("unofficial")
            },
            CompileError::Malformed { findings } => Failure {
                findings: Some(findings.iter().map(MalformedFinding::from).collect()),
                ..failure("malformed")
            },
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PartOutcome {
    Compiled {
        reference: String,
        glb: Range,
        record: Option<Range>,
        glyph: Option<Range>,
        #[serde(skip_serializing_if = "Option::is_none")]
        glyph_issue: Option<String>,
        file: String,
        header: Section,
        files: usize,
        connectors: Option<InferredRecords>,
    },
    Need {
        reference: String,
        paths: Vec<String>,
    },
    Failed {
        reference: String,
        #[serde(flatten)]
        failure: Failure,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum InlineOutcome {
    Measured {
        #[serde(flatten)]
        pair: InlinePair,
        max_measured_distance_ldu: f64,
        surface_within_weld: bool,
        inline_colors: Vec<u32>,
        official_colors: Vec<u32>,
        colors_match: bool,
        within_weld: bool,
    },
    Need {
        #[serde(flatten)]
        pair: InlinePair,
        paths: Vec<String>,
    },
    Failed {
        #[serde(flatten)]
        pair: InlinePair,
        #[serde(flatten)]
        failure: Failure,
    },
}

impl InlineOutcome {
    pub fn measured(pair: InlinePair, comparison: &InlineComparison) -> Self {
        InlineOutcome::Measured {
            pair,
            max_measured_distance_ldu: comparison.max_measured_distance,
            surface_within_weld: comparison.surface_within_weld,
            inline_colors: comparison.inline_colors.clone(),
            official_colors: comparison.official_colors.clone(),
            colors_match: comparison.colors_match(),
            within_weld: comparison.equivalent(),
        }
    }
}

#[derive(Serialize)]
pub struct Aabb {
    min: Vec3,
    max: Vec3,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatIntrusion {
    at: [f64; 2],
    depth: f64,
    instance: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatRefusal {
    phase: [u32; 2],
    floor_y: f64,
    intrusions: Vec<SeatIntrusion>,
}

impl From<&RefusedSeat> for SeatRefusal {
    fn from(refused: &RefusedSeat) -> Self {
        SeatRefusal {
            phase: refused.phase,
            floor_y: refused.floor_y,
            intrusions: refused
                .intrusions
                .iter()
                .map(
                    |&StudIntrusion {
                         at,
                         depth,
                         instance,
                     }| SeatIntrusion {
                        at,
                        depth,
                        instance,
                    },
                )
                .collect(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lattice {
    phase: [u32; 2],
    phase_layer_y: f64,
    phase_layer_studs: usize,
    phase_layer_agreeing: usize,
    aabb: Aabb,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    framed: bool,
    #[serde(skip_serializing_if = "unmoved")]
    seat_offset: [f64; 2],
}

fn unmoved(offset: &[f64; 2]) -> bool {
    *offset == [0.0, 0.0]
}

impl From<&ModelLattice> for Lattice {
    fn from(lattice: &ModelLattice) -> Self {
        Lattice {
            phase: lattice.phase,
            phase_layer_y: lattice.phase_layer_y,
            phase_layer_studs: lattice.phase_layer_votes,
            phase_layer_agreeing: lattice.phase_layer_agreeing,
            aabb: Aabb {
                min: lattice.aabb_min,
                max: lattice.aabb_max,
            },
            framed: lattice.framed,
            seat_offset: lattice.seat_offset,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cells {
    origin: [f64; 2],
    size: [usize; 2],
    bottom_y: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    studs: usize,
    covered_studs: usize,
    kept_open_below: usize,
    cells: Option<Cells>,
}

impl From<&ModelCover> for Cover {
    fn from(cover: &ModelCover) -> Self {
        Cover {
            studs: cover.visible.len(),
            covered_studs: cover.covered_count(),
            kept_open_below: cover.open_below,
            cells: cover.cells.as_ref().map(|cells| Cells {
                origin: cells.origin,
                size: [cells.width, cells.depth],
                bottom_y: cells.bottom_y,
            }),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BogieHeader {
    pub instances: Range,
    pub pivot: Vec3,
    pub axles: Vec<Vec3>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WheelsetHeader {
    instance: usize,
    centre: Vec3,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CouplerHeader {
    instance: usize,
    face: Vec3,
    bogie: Option<usize>,
    obsolete_sources: Vec<String>,
}

impl From<&Coupler> for CouplerHeader {
    fn from(coupler: &Coupler) -> Self {
        CouplerHeader {
            instance: coupler.instance,
            face: coupler.face,
            bogie: coupler.bogie,
            obsolete_sources: coupler.obsolete_sources.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RailContactHeader {
    rail_part: String,
    rail_top_y: f64,
    spread_ldu: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuideHeader {
    bogie: Option<usize>,
    at: Vec3,
    articulated: bool,
}

impl From<&Guide> for GuideHeader {
    fn from(guide: &Guide) -> Self {
        GuideHeader {
            bogie: guide.bogie,
            at: guide.at,
            articulated: guide.articulated,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleHeader {
    origin: [f64; 2],
    yaw: f64,
    guides: [GuideHeader; 2],
    body: Range,
    bogies: Vec<BogieHeader>,
    fixed_axles: Vec<Vec3>,
    wheelsets: Vec<WheelsetHeader>,
    front_coupler: Option<CouplerHeader>,
    rear_coupler: Option<CouplerHeader>,
    rail_contacts: Vec<RailContactHeader>,
    ends: [f64; 2],
}

impl VehicleHeader {
    pub fn new(vehicle: &Vehicle, body: Range, bogies: Vec<BogieHeader>) -> Self {
        VehicleHeader {
            origin: vehicle.origin,
            yaw: vehicle.yaw,
            guides: vehicle.guides.each_ref().map(GuideHeader::from),
            body,
            bogies,
            fixed_axles: vehicle.fixed_axles.clone(),
            wheelsets: vehicle
                .wheelsets
                .iter()
                .map(|wheelset| WheelsetHeader {
                    instance: wheelset.instance,
                    centre: wheelset.centre,
                })
                .collect(),
            front_coupler: vehicle.front_coupler.as_ref().map(CouplerHeader::from),
            rear_coupler: vehicle.rear_coupler.as_ref().map(CouplerHeader::from),
            rail_contacts: vehicle
                .rail_contacts
                .iter()
                .map(|contact| RailContactHeader {
                    rail_part: contact.rail_part.clone(),
                    rail_top_y: contact.rail_top_y,
                    spread_ldu: contact.spread,
                })
                .collect(),
            ends: vehicle.ends,
        }
    }
}

#[cfg(feature = "studio")]
impl From<StudioArchive> for Reply {
    fn from(archive: StudioArchive) -> Self {
        Reply::StudioRead {
            entry: archive.entry,
            ldraw: archive.ldraw,
            studio_version: archive.studio_version,
            converted_lines: archive.converted_lines,
            unconverted_lines: archive.unconverted_lines,
            bricklink_ids: archive.bricklink_ids,
            custom_parts: archive.custom_parts,
            custom_files: archive
                .custom_files
                .into_iter()
                .map(|file| CustomFileReply {
                    name: file.name,
                    text: file.text,
                })
                .collect(),
        }
    }
}

impl From<BlueBrickError> for Reply {
    fn from(error: BlueBrickError) -> Self {
        Reply::BlueBrickRejected {
            kind: error.kind(),
            message: error.to_string(),
        }
    }
}

#[cfg(feature = "studio")]
impl From<StudioError> for Reply {
    fn from(error: StudioError) -> Self {
        Reply::StudioRejected {
            kind: match error {
                StudioError::Empty => "empty",
                StudioError::Incomplete => "incomplete",
                StudioError::LdrawText => "ldrawText",
                StudioError::NotZip(_) => "notZip",
                StudioError::Encrypted => "encrypted",
                StudioError::NoModel { .. } => "noModel",
            },
            message: error.to_string(),
            reason: error.reason(),
        }
    }
}
