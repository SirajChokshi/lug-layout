#![forbid(unsafe_code)]

use brick_compile::compile::RollingMode;
use brick_compile::{compile_part, CompileOptions, CompiledPart};
use brick_extract::TechnicPrimitives;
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

struct Gathered {
    id: String,
    compiled: CompiledPart,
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
    let mut gathered: Vec<Gathered> = Vec::new();
    let mut refused: Vec<Value> = Vec::new();
    for part in parsed.parts {
        match compile_part(library, &part.reference, &options) {
            Ok(compiled) => gathered.push(Gathered {
                id: part.id,
                compiled,
            }),
            Err(error) => refused.push(serde_json::json!({
                "part": part.id,
                "error": error.to_string(),
            })),
        }
    }
    let paths: Vec<&str> = gathered
        .iter()
        .map(|part| part.compiled.path.as_str())
        .collect();
    let records = ConnectorInference::new(&parsed.connectors)?.parts(library, &paths)?;
    let parts: Vec<FactsPart<'_>> = gathered
        .iter()
        .zip(records)
        .map(|(part, records)| FactsPart {
            id: &part.id,
            records,
            mesh: &part.compiled.mesh,
            studs: &part.compiled.studs,
            top_surface: part.compiled.top_surface.as_ref(),
        })
        .collect();
    let mut result = extension.measure(&parts);
    if let Some(object) = result.as_object_mut() {
        object.insert("refused".to_string(), Value::Array(refused));
    }
    Ok(result)
}
