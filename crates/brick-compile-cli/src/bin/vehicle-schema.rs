use std::collections::BTreeSet;
use std::fs;
use std::process::ExitCode;

use brick_compile::vehicle::Vehicle;
use schemars::generate::SchemaSettings;
use schemars::JsonSchema;
use serde_json::{Map, Value};

const PRELUDE: &str = "import * as v from \"valibot\";

const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
const Finite = v.pipe(v.number(), v.finite());
";

const DEFS_PREFIX: &str = "#/$defs/";

type BlobRange = (usize, usize);

struct Family {
    prefix: &'static str,
    object: &'static str,
    schema: Value,
}

fn family<T: JsonSchema>(prefix: &'static str, object: &'static str) -> Result<Family, String> {
    let schema = SchemaSettings::draft2020_12()
        .for_serialize()
        .into_generator()
        .into_root_schema_for::<T>();
    Ok(Family {
        prefix,
        object,
        schema: serde_json::to_value(schema).map_err(|e| e.to_string())?,
    })
}

fn rust_name(def: &str) -> &str {
    def.split(['_', '<']).next().unwrap_or(def)
}

impl Family {
    fn defs(&self) -> Option<&Map<String, Value>> {
        self.schema.get("$defs").and_then(Value::as_object)
    }

    fn ts_name(&self, def: &str) -> String {
        format!("{}{}", self.prefix, rust_name(def))
    }

    fn reference<'a>(&self, schema: &'a Value) -> Option<&'a str> {
        schema.get("$ref")?.as_str()?.strip_prefix(DEFS_PREFIX)
    }

    fn order(&self, schema: &Value, seen: &mut BTreeSet<String>, out: &mut Vec<String>) {
        match schema {
            Value::Object(map) => {
                if let Some(def) = self.reference(schema) {
                    if seen.insert(def.to_owned()) {
                        if let Some(target) = self.defs().and_then(|defs| defs.get(def)) {
                            self.order(target, seen, out);
                        }
                        out.push(def.to_owned());
                    }
                }
                for (key, value) in map {
                    if key != "$defs" {
                        self.order(value, seen, out);
                    }
                }
            }
            Value::Array(items) => items.iter().for_each(|item| self.order(item, seen, out)),
            _ => {}
        }
    }

    fn expression(&self, schema: &Value) -> Result<String, String> {
        if let Some(def) = self.reference(schema) {
            return Ok(self.ts_name(def));
        }
        if let Some(variants) = schema.get("anyOf").and_then(Value::as_array) {
            return match variants.as_slice() {
                [inner, null] | [null, inner] if is_null(null) => {
                    Ok(format!("v.nullable({})", self.expression(inner)?))
                }
                _ => Err(format!("unsupported anyOf {schema}")),
            };
        }
        match schema.get("type") {
            Some(Value::Array(types)) => match types.as_slice() {
                [kind, Value::String(null)] if null == "null" => {
                    let mut inner = schema.clone();
                    inner["type"] = kind.clone();
                    Ok(format!("v.nullable({})", self.expression(&inner)?))
                }
                _ => Err(format!("unsupported type list {schema}")),
            },
            Some(Value::String(kind)) => match kind.as_str() {
                "boolean" => Ok("v.boolean()".into()),
                "string" => Ok("v.string()".into()),
                "number" => Ok("Finite".into()),
                "integer" if schema.get("minimum") == Some(&Value::from(0)) => Ok("Count".into()),
                "array" => self.array(schema),
                _ => Err(format!("unsupported type {schema}")),
            },
            _ => Err(format!("unsupported schema {schema}")),
        }
    }

    fn array(&self, schema: &Value) -> Result<String, String> {
        let length = |key: &str| schema.get(key).and_then(Value::as_u64);
        if let Some(items) = schema.get("prefixItems").and_then(Value::as_array) {
            let items = items
                .iter()
                .map(|item| self.expression(item))
                .collect::<Result<Vec<_>, _>>()?;
            return Ok(format!("v.tuple([{}])", items.join(", ")));
        }
        let item = self.expression(
            schema
                .get("items")
                .ok_or(format!("array without items {schema}"))?,
        )?;
        match (length("minItems"), length("maxItems")) {
            (Some(min), Some(max)) if min == max => {
                let count = usize::try_from(min).map_err(|e| e.to_string())?;
                Ok(format!("v.tuple([{}])", vec![item; count].join(", ")))
            }
            (None, None) => Ok(format!("v.array({item})")),
            _ => Err(format!("unsupported array bounds {schema}")),
        }
    }

    fn object(&self, name: &str, schema: &Value) -> Result<String, String> {
        let properties = schema
            .get("properties")
            .and_then(Value::as_object)
            .ok_or(format!("{name} is not an object"))?;
        let required: BTreeSet<&str> = schema
            .get("required")
            .and_then(Value::as_array)
            .map(|keys| keys.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        let mut text = format!("export const {name} = {}({{\n", self.object);
        for (key, value) in properties {
            if !required.contains(key.as_str()) {
                return Err(format!(
                    "{name}.{key} is optional, which serde never writes"
                ));
            }
            text.push_str(&format!("  {key}: {},\n", self.expression(value)?));
        }
        text.push_str(&format!(
            "}});\nexport type {name} = v.InferOutput<typeof {name}>;\n"
        ));
        Ok(text)
    }

    fn module(&self, root: &str) -> Result<String, String> {
        let mut order = Vec::new();
        self.order(&self.schema, &mut BTreeSet::new(), &mut order);
        let defs = self.defs();
        let mut text = String::new();
        for def in &order {
            let schema = defs
                .and_then(|defs| defs.get(def))
                .ok_or(format!("{def} is not defined"))?;
            text.push('\n');
            text.push_str(&self.object(&self.ts_name(def), schema)?);
        }
        text.push('\n');
        text.push_str(&self.object(&format!("{}{root}", self.prefix), &self.schema)?);
        Ok(text)
    }
}

fn is_null(schema: &Value) -> bool {
    schema.get("type").and_then(Value::as_str) == Some("null")
}

fn generated() -> Result<String, String> {
    let model = family::<Vehicle>("Model", "v.object")?;
    let compiler = family::<Vehicle<BlobRange>>("Compiler", "v.strictObject")?;
    Ok(format!(
        "{PRELUDE}{}{}",
        model.module("Vehicle")?,
        compiler.module("Vehicle")?
    ))
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (check, path) = match args.as_slice() {
        [flag, path] if flag == "--check" => (true, path),
        [path] => (false, path),
        _ => return Err("usage: vehicle-schema [--check] <generated.ts>".into()),
    };
    let text = generated()?;
    if !check {
        return fs::write(path, text).map_err(|e| format!("{path}: {e}"));
    }
    let committed = fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    if committed == text {
        Ok(())
    } else {
        Err(format!(
            "{path} differs from the vehicle schema Rust generates; run pnpm vehicle-schema"
        ))
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("vehicle-schema: {message}");
            ExitCode::FAILURE
        }
    }
}
