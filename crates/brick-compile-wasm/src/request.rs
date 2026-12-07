#![forbid(unsafe_code)]

use std::collections::{BTreeSet, HashMap};

use brick_compile::vehicle::RailHeadBand;
use brick_ldraw::model::{AuthoredCoordinate, AuthoredLineKind};
use brick_ldraw::Lod;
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
    },
    ReadStudio {},
    ReadBlueBrick {},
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
        translucent_colors: Vec<u32>,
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
        glyph: bool,
        #[serde(default)]
        seat_offset: Option<[f64; 2]>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GlyphInputs {
    pub translucent_colors: Vec<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConnectorInputs {
    pub primitives: Option<serde_json::Value>,
    pub section_vocabulary: serde_json::Value,
    pub cavity_probe: String,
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
}

impl KeptAuthored {
    pub fn coordinates(&self) -> Result<BTreeSet<AuthoredCoordinate>, String> {
        if self.line_kind.len() != self.line.len() || self.axis.len() != self.line.len() {
            return Err("keptAuthored's columns differ in length".to_string());
        }
        self.line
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
            .collect()
    }
}

impl From<&BTreeSet<AuthoredCoordinate>> for KeptAuthored {
    fn from(kept: &BTreeSet<AuthoredCoordinate>) -> Self {
        KeptAuthored {
            line: kept.iter().map(|coordinate| coordinate.line).collect(),
            line_kind: kept
                .iter()
                .map(|coordinate| coordinate.kind.name().to_string())
                .collect(),
            axis: kept.iter().map(|coordinate| coordinate.axis).collect(),
        }
    }
}
