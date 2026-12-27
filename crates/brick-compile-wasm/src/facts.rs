#![forbid(unsafe_code)]

use brick_compile::bake::{KeptParts, RecordShelf};
use brick_compile::compile::RollingMode;
use brick_compile::{compile_part, CompileOptions, CompiledPart};
use brick_connect::{constants, FaceSection, Gender, MatingFace, Source, Status, Unreadable};
use brick_extract::{PartRecords, TechnicPrimitives, TierRecord};
use brick_ldraw::library::resolve_reference;
use brick_ldraw::Lod;
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_solid::part_facts::{Admission, FactsPart};
use serde::Deserialize;
use serde_json::Value;

use crate::connectors::ConnectorInference;
use crate::request::ConnectorInputs;
use crate::tracking::TrackingLibrary;

const AXES: [[f64; 3]; 6] = [
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, -1.0, 0.0],
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FactsQuery {
    #[serde(rename = "op")]
    _op: String,
    parts: Vec<FactsRequest>,
    #[serde(default)]
    known: Value,
    stud_primitives: Vec<String>,
    unofficial_allowlist: Vec<String>,
    connectors: ConnectorInputs,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FactsRequest {
    id: String,
    reference: String,
    #[serde(default)]
    screen: Option<ScreenRecords>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenRecords {
    unreadable: bool,
    faces: Vec<ScreenFace>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenFace {
    gender: u8,
    origin: Option<[i32; 3]>,
    direction: Option<u8>,
    caps: u8,
    slide: bool,
    group: Option<String>,
    sections: Vec<[f64; 3]>,
}

impl ScreenFace {
    fn face(&self) -> Result<MatingFace, String> {
        let gender = match self.gender {
            constants::gender::MALE => Gender::Male,
            constants::gender::FEMALE => Gender::Female,
            other => return Err(format!("a screen face has gender {other}")),
        };
        let axis = match self.direction {
            Some(direction) => *AXES
                .get(usize::from(direction))
                .ok_or_else(|| format!("a screen face has direction {direction}"))?,
            None => [0.0, 0.0, 0.0],
        };
        let sections = self
            .sections
            .iter()
            .map(|&[code, size, length]| {
                if code.fract() != 0.0 || !(0.0..=f64::from(u8::MAX)).contains(&code) {
                    return Err(format!("a screen section has code {code}"));
                }
                Ok(FaceSection {
                    code: code as u8,
                    size,
                    length,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(MatingFace {
            source: Source::Primitive,
            status: Status::Verified,
            group: self.group.clone(),
            gender,
            origin: self.origin.map_or([0.0; 3], |at| {
                at.map(|value| f64::from(value) / f64::from(SIXTEENTHS_PER_LDU))
            }),
            axis,
            sixteenths: self.origin,
            direction: self.direction,
            sections,
            caps: self.caps,
            slide: self.slide,
            piece: 0,
        })
    }
}

impl ScreenRecords {
    fn records(&self) -> Result<PartRecords, String> {
        Ok(PartRecords {
            connectivity: TierRecord {
                faces: self
                    .faces
                    .iter()
                    .map(ScreenFace::face)
                    .collect::<Result<Vec<_>, String>>()?,
                unreadable: if self.unreadable {
                    vec![Unreadable::Generic]
                } else {
                    Vec::new()
                },
            },
            connectors: TierRecord::default(),
        })
    }
}

pub fn handles(query: &Value) -> bool {
    let Some(op) = query["op"].as_str() else {
        return false;
    };
    lug_engine::part_facts().is_ok_and(|facts| facts.iter().any(|extension| extension.op() == op))
}

struct AlreadyBuilt<'a> {
    mesh: &'a brick_solid::mesh::Mesh,
    studs: &'a [brick_ldraw::flatten::StudReference],
    top_surface: Option<&'a brick_solid::top_surface::TopSurface>,
}

fn already_built<'a>(
    admission: Admission,
    reference: &str,
    baked: &'a RecordShelf,
    kept: Option<&'a KeptParts>,
) -> Option<AlreadyBuilt<'a>> {
    if admission == Admission::Refused {
        return None;
    }
    if admission == Admission::Mesh {
        if let Some(record) = baked.get(reference) {
            return Some(AlreadyBuilt {
                mesh: &record.mesh,
                studs: &record.studs,
                top_surface: None,
            });
        }
    }
    let built = kept?.built(reference)?;
    if admission == Admission::TopSurface && built.top_surface.is_none() {
        return None;
    }
    Some(AlreadyBuilt {
        mesh: built.mesh,
        studs: built.studs,
        top_surface: if admission == Admission::TopSurface {
            built.top_surface.flatten()
        } else {
            None
        },
    })
}

pub fn measure(
    query: &Value,
    library: &TrackingLibrary,
    baked: &RecordShelf,
    kept: Option<&KeptParts>,
) -> Result<Value, String> {
    let facts = lug_engine::part_facts().map_err(|error| error.to_string())?;
    let parsed: FactsQuery =
        serde_json::from_value(query.clone()).map_err(|error| error.to_string())?;
    let op = query["op"].as_str().ok_or("a facts query needs an op")?;
    let extension = facts
        .iter()
        .find(|extension| extension.op() == op)
        .ok_or_else(|| format!("no plugin measures {op}"))?;
    let options = CompileOptions {
        lod: Lod::Standard,
        stud_primitives: parsed.stud_primitives,
        unofficial_allowlist: parsed.unofficial_allowlist,
        technic: TechnicPrimitives::default(),
        rolling_mode: RollingMode::Skip,
    };
    let mut ledger = extension.ledger(&parsed.known)?;
    let kept =
        kept.filter(|kept| kept.measures(&options.stud_primitives, &options.unofficial_allowlist));
    let mut refused: Vec<Value> = Vec::new();
    let mut resolved: Vec<(FactsRequest, String)> = Vec::new();
    for part in parsed.parts {
        if let Some(screen) = &part.screen {
            let records = screen.records()?;
            let admission = ledger.admits(&records);
            if admission == Admission::Refused {
                continue;
            }
            if let Some(built) = already_built(admission, &part.reference, baked, kept) {
                ledger.note(FactsPart {
                    id: &part.id,
                    records,
                    mesh: built.mesh,
                    studs: built.studs,
                    top_surface: built.top_surface,
                });
                continue;
            }
        }
        let reference = brick_ldraw::ldraw::normalize_reference(&part.reference);
        if ![
            format!("parts/{reference}"),
            format!("p/{reference}"),
            reference,
        ]
        .iter()
        .any(|path| library.holds(path))
        {
            refused.push(serde_json::json!({
                "part": part.id,
                "error": format!("{} is not among the files this import holds", part.reference),
            }));
            continue;
        }
        match resolve_reference(library, Lod::Standard, &part.reference) {
            Some(path) => resolved.push((part, path)),
            None => refused.push(serde_json::json!({
                "part": part.id,
                "error": format!("{} does not resolve", part.reference),
            })),
        }
    }
    let paths: Vec<&str> = resolved
        .iter()
        .filter(|(part, _)| part.screen.is_none())
        .map(|(_, path)| path.as_str())
        .collect();
    let mut inferred = ConnectorInference::new(&parsed.connectors)?
        .parts(library, &paths)?
        .into_iter();
    let mut records: Vec<PartRecords> = Vec::with_capacity(resolved.len());
    for (part, _) in &resolved {
        records.push(match &part.screen {
            Some(screen) => screen.records()?,
            None => inferred
                .next()
                .ok_or_else(|| format!("{} has no connector records", part.reference))?,
        });
    }
    for ((part, _), records) in resolved.into_iter().zip(records) {
        let admission = ledger.admits(&records);
        if let Some(built) = already_built(admission, &part.reference, baked, kept) {
            ledger.note(FactsPart {
                id: &part.id,
                records,
                mesh: built.mesh,
                studs: built.studs,
                top_surface: built.top_surface,
            });
            continue;
        }
        match admission {
            Admission::Refused => {}
            Admission::Mesh | Admission::TopSurface => {
                match compile_part(library, &part.reference, &options) {
                    Ok(CompiledPart {
                        mesh,
                        studs,
                        top_surface,
                        ..
                    }) => ledger.note(FactsPart {
                        id: &part.id,
                        records,
                        mesh: &mesh,
                        studs: &studs,
                        top_surface: top_surface.as_ref(),
                    }),
                    Err(error) => refused.push(serde_json::json!({
                        "part": part.id,
                        "error": error.to_string(),
                    })),
                }
            }
        }
    }
    let mut result = ledger.finish();
    if let Some(object) = result.as_object_mut() {
        object.insert("refused".to_string(), Value::Array(refused));
    }
    Ok(result)
}
