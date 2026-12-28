#![forbid(unsafe_code)]

use std::collections::HashMap;

use brick_compile::bluebrick::relay::RelayQuery;
use brick_compile::kept_joints::KeptJoints;
use brick_compile::layout_frames::Piece as LayoutPiece;
use brick_compile::vehicle::RailHeadBand;
use brick_ldraw::colors::{parse_hex_rgb, ColourTable, ColourValue};
use brick_ldraw::ldcad_path::{DonorPiece, FlexibleDonor, FlexibleDonors};
use brick_ldraw::model::{AuthoredCoordinate, AuthoredLineKind, Carry};
use brick_ldraw::part_files::ChosenFile;
use brick_ldraw::Lod;
use brick_math::affine::Affine;
use brick_solid::cover::CoverShard;
use serde::{Deserialize, Serialize};

pub type Range = (usize, usize);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub request: Operation,
    pub segments: HashMap<String, Range>,
    pub library: Option<LibraryDelta>,
    pub records: Option<RecordDelta>,
    #[serde(default, rename = "flexibleDonors")]
    pub flexible_donors: Option<FlexibleDonorsInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FlexibleDonorsInput {
    pub donors: Vec<FlexibleDonorInput>,
    pub fallback_primitives: Vec<String>,
    pub private_donor_prefixes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FlexibleDonorInput {
    pub donor: String,
    pub pieces: Vec<DonorPieceInput>,
    pub donor_y: [f64; 2],
    pub provenance: String,
    pub status: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DonorPieceInput {
    pub part: String,
    pub placement: [f64; 12],
    pub inverted: bool,
}

const VERIFIED: &str = "verified";

impl FlexibleDonorsInput {
    pub fn table(&self) -> FlexibleDonors {
        FlexibleDonors {
            donors: self
                .donors
                .iter()
                .map(|donor| FlexibleDonor {
                    donor: donor.donor.clone(),
                    pieces: donor
                        .pieces
                        .iter()
                        .map(|piece| DonorPiece {
                            part: piece.part.clone(),
                            placement: Affine { m: piece.placement },
                            inverted: piece.inverted,
                        })
                        .collect(),
                    donor_from: donor.donor_y[0],
                    donor_to: donor.donor_y[1],
                    provenance: donor.provenance.clone(),
                    unverified: donor.status != VERIFIED,
                })
                .collect(),
            fallback_primitives: self.fallback_primitives.clone(),
            private_donor_prefixes: self.private_donor_prefixes.clone(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordDelta {
    pub key: String,
    pub files: Vec<RecordFile>,
    pub references: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordFile {
    pub reference: String,
    pub bytes: Range,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibraryDelta {
    pub key: String,
    pub files: Vec<LibraryFile>,
    pub absent: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LibraryFile {
    pub path: String,
    pub bytes: Range,
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Operation {
    ReadModel {
        #[serde(default)]
        omr_authoring_identification: bool,
        #[serde(default)]
        authored_pose_parts: Vec<String>,
        #[serde(default)]
        kept_authored: Option<KeptAuthored>,
        #[serde(default)]
        recorded_identification: Option<RecordedIdentificationInput>,
    },
    ReadStudio {},
    AssemblePartFiles {
        files: Vec<ChosenFileInput>,
    },
    ReadBlueBrick {},
    WriteLayout {},
    LayoutParts {
        file_name: String,
    },
    RelayBlueBrick {
        query: RelayQuery,
    },
    LayoutFrames {
        pieces: Vec<LayoutPiece>,
    },
    Compile {
        lod: LodName,
        stud_primitives: Vec<String>,
        unofficial_allowlist: Vec<String>,
        connectors: ConnectorInputs,
        parts: Vec<String>,
        inline_checks: Vec<InlineCheck>,
        #[serde(default)]
        records: bool,
        #[serde(default)]
        glyphs: Option<GlyphInputs>,
    },
    BakeNeeds {
        stud_primitives: Vec<String>,
        #[serde(default)]
        vehicles: Option<VehicleInputs>,
    },
    WheelsetRides {
        surfaces: Vec<serde_json::Value>,
        heads: Vec<serde_json::Value>,
    },
    TrackGeometry {
        query: serde_json::Value,
    },
    Bake {
        stud_primitives: Vec<String>,
        unofficial_allowlist: Vec<String>,
        colors: Vec<ColourInput>,
        table_depth_ldu: f64,
        vehicles: Option<VehicleInputs>,
        shard: Option<Shard>,
        #[serde(default)]
        keep_parts: bool,
        #[serde(default)]
        omr_authoring_identification: bool,
        #[serde(default)]
        authored_pose_parts: Vec<String>,
        #[serde(default)]
        kept_authored: Option<KeptAuthored>,
        #[serde(default)]
        recorded_identification: Option<RecordedIdentificationInput>,
        #[serde(default)]
        glyph: bool,
        #[serde(default)]
        seat_offset: Option<[f64; 2]>,
        #[serde(default)]
        free_connectors: Vec<FreeConnector>,
    },
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FreeConnector {
    pub part: usize,
    pub male: bool,
    pub origin: [f64; 3],
    pub axis: [f64; 3],
    pub caps: u8,
    pub slide: bool,
    #[serde(default)]
    pub group: Option<String>,
    pub sections: Vec<FreeSection>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FreeSection {
    pub code: u8,
    pub size: f64,
    pub length: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChosenFileInput {
    pub name: String,
    pub text: String,
    pub part: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RecordedIdentificationInput {
    pub model: String,
    pub line: Vec<usize>,
    pub line_kind: Vec<String>,
    pub axis: Vec<u8>,
    pub printed: Vec<String>,
    pub identified: Vec<Option<RationalInput>>,
    #[serde(default)]
    pub carried: CarriedParts,
    pub undrawn_sections: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RationalInput {
    pub numerator: String,
    pub denominator: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GlyphInputs {
    pub colors: Vec<ColourInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ColourInput {
    pub code: u32,
    pub rgb: String,
    pub alpha: u8,
}

pub fn colour_table(colours: &[ColourInput]) -> Result<ColourTable, String> {
    let values = colours
        .iter()
        .map(|colour| {
            parse_hex_rgb(&colour.rgb)
                .map(|rgb| {
                    (
                        colour.code,
                        ColourValue {
                            rgb,
                            alpha: colour.alpha,
                        },
                    )
                })
                .ok_or_else(|| {
                    format!(
                        "colour {} has no #RRGGBB value: {}",
                        colour.code, colour.rgb
                    )
                })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(ColourTable::new(values))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConnectorInputs {
    pub primitives: Option<serde_json::Value>,
    pub section_vocabulary: serde_json::Value,
    pub cavity_probe: String,
    pub axle_probe: Option<String>,
    pub infer: Vec<String>,
    pub shadow_patch_manifest: Option<serde_json::Value>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shard {
    from: usize,
    to: usize,
    of: usize,
    pub visibility_only: bool,
}

impl Shard {
    pub fn cover(&self) -> Result<CoverShard, String> {
        let Shard { from, to, of, .. } = *self;
        if from > to || to > of || of == 0 {
            return Err(format!(
                "bake shard {from}..{to} of {of} is not a slice of the candidates"
            ));
        }
        Ok(CoverShard { from, to, of })
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LodName {
    Standard,
    Low,
    Far,
}

impl From<LodName> for Lod {
    fn from(name: LodName) -> Self {
        match name {
            LodName::Standard => Lod::Standard,
            LodName::Low => Lod::Low,
            LodName::Far => Lod::Far,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InlineCheck {
    pub inline: String,
    pub official: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VehicleInputs {
    rail_heads: Vec<RailHead>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RailHead {
    rail_part: String,
    inner: String,
    outer: String,
    tightest_curve_ldu: Option<f64>,
}

impl VehicleInputs {
    pub fn rails(&self) -> Result<Vec<RailHeadBand>, String> {
        self.rail_heads
            .iter()
            .map(|rail| {
                RailHeadBand::from_decimals(&rail.rail_part, &rail.inner, &rail.outer)?
                    .with_tightest_curve(rail.tightest_curve_ldu)
            })
            .collect()
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeptAuthored {
    pub line: Vec<usize>,
    pub line_kind: Vec<String>,
    pub axis: Vec<u8>,
    #[serde(default)]
    pub carried: CarriedParts,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CarriedParts {
    pub part: Vec<usize>,
    pub via: Vec<usize>,
    pub onto: Vec<usize>,
}

impl KeptAuthored {
    pub fn joints(&self) -> Result<KeptJoints, String> {
        if self.line_kind.len() != self.line.len() || self.axis.len() != self.line.len() {
            return Err("keptAuthored's columns differ in length".to_string());
        }
        let kept_authored = self
            .line
            .iter()
            .zip(&self.line_kind)
            .zip(&self.axis)
            .map(|((&line, kind), &axis)| {
                let kind = [AuthoredLineKind::Instance, AuthoredLineKind::Placement]
                    .into_iter()
                    .find(|known| known.name() == kind)
                    .ok_or_else(|| format!("keptAuthored names an unknown line kind {kind}"))?;
                Ok(AuthoredCoordinate { kind, line, axis })
            })
            .collect::<Result<_, String>>()?;
        Ok(KeptJoints {
            kept_authored,
            carried: self.carried.groups()?,
        })
    }
}

impl CarriedParts {
    pub fn groups(&self) -> Result<Vec<Carry>, String> {
        if self.via.len() != self.part.len() || self.onto.len() != self.part.len() {
            return Err("keptAuthored's carried columns differ in length".to_string());
        }
        let mut groups: Vec<Carry> = Vec::new();
        for ((&part, &via), &onto) in self.part.iter().zip(&self.via).zip(&self.onto) {
            match groups.last_mut() {
                Some(group) if group.via == via && group.onto == onto => group.parts.push(part),
                _ => groups.push(Carry {
                    parts: vec![part],
                    via,
                    onto,
                }),
            }
        }
        Ok(groups)
    }
}

impl From<&KeptJoints> for KeptAuthored {
    fn from(kept: &KeptJoints) -> Self {
        let coordinates = &kept.kept_authored;
        let rows = kept
            .carried
            .iter()
            .flat_map(|group| group.parts.iter().map(move |&part| (part, group)));
        let (part, (via, onto)): (Vec<usize>, (Vec<usize>, Vec<usize>)) = rows
            .map(|(part, group)| (part, (group.via, group.onto)))
            .unzip();
        KeptAuthored {
            line: coordinates
                .iter()
                .map(|coordinate| coordinate.line)
                .collect(),
            line_kind: coordinates
                .iter()
                .map(|coordinate| coordinate.kind.name().to_string())
                .collect(),
            axis: coordinates
                .iter()
                .map(|coordinate| coordinate.axis)
                .collect(),
            carried: CarriedParts { part, via, onto },
        }
    }
}

impl From<&ChosenFileInput> for ChosenFile {
    fn from(file: &ChosenFileInput) -> Self {
        ChosenFile {
            name: file.name.clone(),
            text: file.text.clone(),
            part: file.part,
        }
    }
}
