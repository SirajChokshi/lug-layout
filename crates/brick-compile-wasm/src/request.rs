#![forbid(unsafe_code)]

use std::collections::HashMap;

use brick_compile::colors::{parse_hex_rgb, ColourTable, ColourValue};
use brick_compile::cover::CoverShard;
use brick_compile::vehicle::RailHeadBand;
use brick_compile::Lod;
use serde::Deserialize;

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
        colors: Vec<ColourInput>,
        table_depth_ldu: f64,
        vehicles: Option<VehicleInputs>,
        shard: Option<Shard>,
        #[serde(default)]
        keep_parts: bool,
        #[serde(default)]
        omr_authoring_identification: bool,
        #[serde(default)]
        glyph: bool,
    },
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
}

impl VehicleInputs {
    pub fn rails(&self) -> Result<Vec<RailHeadBand>, String> {
        self.rail_heads
            .iter()
            .map(|rail| RailHeadBand::from_decimals(&rail.rail_part, &rail.inner, &rail.outer))
            .collect()
    }
}
