#![forbid(unsafe_code)]

use brick_compile::compile::RollingMode;
use brick_compile::{compile_part, CompileOptions, CompiledPart};
use brick_extract::{PartRecords, TechnicPrimitives};
use brick_ldraw::library::resolve_reference;
use brick_ldraw::Lod;
use brick_solid::part_facts::FactsPart;
use serde::Deserialize;
use serde_json::Value;

use crate::connectors::ConnectorInference;
use crate::request::ConnectorInputs;
use crate::tracking::TrackingLibrary;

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
}

pub fn handles(query: &Value) -> bool {
    let Some(op) = query["op"].as_str() else {
        return false;
    };
    lug_engine::part_facts().is_ok_and(|facts| facts.iter().any(|extension| extension.op() == op))
}

pub fn measure(query: &Value, library: &TrackingLibrary) -> Result<Value, String> {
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
    let mut refused: Vec<Value> = Vec::new();
    let resolved: Vec<(FactsRequest, String)> = parsed
        .parts
        .into_iter()
        .filter_map(
            |part| match resolve_reference(library, Lod::Standard, &part.reference) {
                Some(path) => Some((part, path)),
                None => {
                    refused.push(serde_json::json!({
                        "part": part.id,
                        "error": format!("{} does not resolve", part.reference),
                    }));
                    None
                }
            },
        )
        .collect();
    let paths: Vec<&str> = resolved.iter().map(|(_, path)| path.as_str()).collect();
    let records: Vec<PartRecords> =
        ConnectorInference::new(&parsed.connectors)?.parts(library, &paths)?;
    for ((part, _), records) in resolved.into_iter().zip(records) {
        if !ledger.admits(&records) {
            continue;
        }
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
    let mut result = ledger.finish();
    if let Some(object) = result.as_object_mut() {
        object.insert("refused".to_string(), Value::Array(refused));
    }
    Ok(result)
}
