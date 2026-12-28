#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use brick_compile::bluebrick::relay::Relay;
use brick_compile::bluebrick::{BlueBrickError, BlueBrickMap};
use brick_compile::colour_json::{hex_rgb, material_json};
use brick_compile::inline::InlineComparison;
use brick_compile::layout_frames::Layout as LayoutFrames;
use brick_compile::vehicle::Vehicle;
use brick_compile::CompileError;
use brick_ldraw::authored::AUTHORED_RULE_VERSION;
use brick_ldraw::colors::Finish;
use brick_ldraw::flatten::FlattenError;
use brick_ldraw::layout_parts::LayoutPart;
use brick_ldraw::ldraw::Header;
use brick_ldraw::malformed::{Malformation, MalformedGeometry};
use brick_ldraw::model::{AuthoredColumns, FileColour, RationalText};
use brick_ldraw::part_files::AssembledFile;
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
                line: columns.excluded_kept_pose_line,
                line_kind: columns.excluded_kept_pose_line_kind,
            },
            carried: CarriedParts {
                part: columns.carried_part,
                via: columns.carried_via,
                onto: columns.carried_onto,
            },
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unseatable {
    pub sites: Vec<UnseatableSite>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnseatableSite {
    pub male: bool,
    pub origin: [f64; 3],
    pub axis: [f64; 3],
    pub caps: u8,
    pub slide: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub sections: Vec<UnseatableSection>,
}

#[derive(Serialize)]
pub struct UnseatableSection {
    pub code: u8,
    pub size: f64,
    pub length: f64,
}

impl Unseatable {
    pub fn is_empty(&self) -> bool {
        self.sites.is_empty()
    }
}

impl From<&brick_compile::unseatable::Unseatable> for Unseatable {
    fn from(found: &brick_compile::unseatable::Unseatable) -> Self {
        Self {
            sites: found
                .sites
                .iter()
                .map(|site| UnseatableSite {
                    male: site.male,
                    origin: site.origin,
                    axis: site.axis,
                    caps: site.caps,
                    slide: site.slide,
                    group: site.group.clone(),
                    sections: site
                        .sections
                        .iter()
                        .map(|section| UnseatableSection {
                            code: section.code,
                            size: section.size,
                            length: section.length,
                        })
                        .collect(),
                })
                .collect(),
        }
    }
}

#[derive(Serialize)]
pub struct AssembledFileReply {
    from: usize,
    text: Option<String>,
}

impl From<AssembledFile> for AssembledFileReply {
    fn from(AssembledFile { from, text }: AssembledFile) -> Self {
        AssembledFileReply { from, text }
    }
}

#[derive(Serialize)]
pub struct LayoutPartReply {
    name: String,
    text: usize,
    line: Option<String>,
    moved: [f64; 3],
}

impl From<LayoutPart> for LayoutPartReply {
    fn from(
        LayoutPart {
            name,
            text,
            line,
            moved,
        }: LayoutPart,
    ) -> Self {
        LayoutPartReply {
            name,
            text,
            line,
            moved,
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
        damaged_lines: Vec<usize>,
        file_colors: Vec<FileColor>,
        instances: usize,
        shape: Option<String>,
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
    #[serde(rename = "assembled")]
    PartFilesAssembled { files: Vec<AssembledFileReply> },
    #[serde(rename = "read")]
    BlueBrickRead { map: BlueBrickMap },
    #[serde(rename = "rejected")]
    BlueBrickRejected { kind: &'static str, message: String },
    #[serde(rename = "relayed")]
    BlueBrickRelayed { relay: Relay },
    #[serde(rename = "split")]
    LayoutSplit {
        texts: Vec<String>,
        parts: Vec<LayoutPartReply>,
    },
    #[serde(rename = "framed")]
    LayoutFramed { layout: LayoutFrames },
    #[serde(rename = "compiled")]
    Compiled {
        parts: Vec<PartOutcome>,
        inline: Vec<InlineOutcome>,
        weld_epsilon_ldu: f64,
    },
    #[serde(rename = "need")]
    Need {
        paths: Vec<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        optional: Vec<String>,
    },
    #[serde(rename = "complete")]
    Complete,
    #[serde(rename = "written")]
    LayoutWritten { text: String },
    #[serde(rename = "baked")]
    Baked {
        instances: usize,
        recorded_parts: usize,
        resumed_parts: usize,
        lattice: Option<Lattice>,
        #[serde(skip_serializing_if = "Option::is_none")]
        origin_frame: Option<brick_compile::layout_frames::OriginFrame>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lattice_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lattice_reason: Option<Box<Reason>>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        seat_refusals: Vec<SeatRefusal>,
        #[serde(skip_serializing_if = "Unseatable::is_empty")]
        unseatable: Unseatable,
        cover: Cover,
        #[serde(skip_serializing_if = "Option::is_none")]
        vehicles: Option<Vec<Vehicle<Range>>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        vehicle_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        saved_vehicles: Option<Vec<Vehicle<Range>>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        saved_vehicle_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        glyph: Option<Range>,
        #[serde(skip_serializing_if = "Option::is_none")]
        glyph_issue: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        kept_authored: Option<KeptAuthored>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        off_grid_instances: Vec<brick_compile::layout_frames::OffGridInstance>,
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unverified: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub provenance: Vec<String>,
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
pub struct FileColor {
    section: String,
    name: String,
    code: u32,
    value: String,
    alpha: u8,
    edge: Option<String>,
    drawn_as: u32,
    instances: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    finish: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    luminance: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unread_material: Option<String>,
}

impl From<FileColour> for FileColor {
    fn from(used: FileColour) -> Self {
        FileColor {
            finish: used.colour.finish.map(Finish::name),
            luminance: used.colour.luminance,
            material: used.colour.material.as_ref().map(material_json),
            unread_material: used.colour.unread_material,
            section: used.section,
            name: used.colour.name,
            code: used.colour.code,
            value: hex_rgb(used.colour.rgb),
            alpha: used.colour.alpha,
            edge: used.colour.edge.map(hex_rgb),
            drawn_as: used.drawn_as,
            instances: used.instances,
        }
    }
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
            CompileError::Flatten(
                FlattenError::TooDeep { .. } | FlattenError::TooManyShapes { .. },
            ) => failure("tooDeep"),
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
    field_studs: Option<[u32; 2]>,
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
                field_studs: cells.field_studs,
            }),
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
                StudioError::NotZip(_) | StudioError::TooLong => "notZip",
                StudioError::Encrypted => "encrypted",
                StudioError::NoModel { .. } => "noModel",
            },
            message: error.to_string(),
            reason: error.reason(),
        }
    }
}
