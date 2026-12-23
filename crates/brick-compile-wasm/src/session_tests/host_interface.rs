use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use serde_json::{json, Map, Value};
use wasmparser::{CompositeInnerType, ExternalKind, FuncType, Parser, Payload, TypeRef, ValType};

use super::harness::repository_file;

pub const COMPILER_TARGETS: [&str; 1] = ["wasm32-unknown-unknown"];
const COMPILER_MODULE: &str = "brick_compile_wasm.wasm";
const BUILD: &str = "tools/cargo-reproducible.sh build --release -p brick-compile-wasm --target wasm32-unknown-unknown";
const SIDES: [&str; 2] = ["imports", "exports"];

#[derive(Default)]
struct Declared {
    types: Vec<Option<FuncType>>,
    function_types: Vec<u32>,
    imports: Vec<Value>,
    exports: Vec<Value>,
}

impl Declared {
    fn signature(&self, type_index: u32) -> (Vec<String>, Vec<String>) {
        let at = usize::try_from(type_index).expect("a type index");
        let function = self
            .types
            .get(at)
            .and_then(Option::as_ref)
            .unwrap_or_else(|| panic!("type {type_index} is a function type"));
        (names(function.params()), names(function.results()))
    }

    fn entry(&self, mut fields: Map<String, Value>, kind: &str, type_index: Option<u32>) -> Value {
        fields.insert("kind".to_string(), json!(kind));
        if let Some(type_index) = type_index {
            let (params, results) = self.signature(type_index);
            fields.insert("params".to_string(), json!(params));
            fields.insert("results".to_string(), json!(results));
        }
        Value::Object(fields)
    }
}

fn names(types: &[ValType]) -> Vec<String> {
    types.iter().map(ToString::to_string).collect()
}

fn imported(ty: TypeRef) -> (&'static str, Option<u32>) {
    match ty {
        TypeRef::Func(at) => ("func", Some(at)),
        TypeRef::FuncExact(at) => ("exact func", Some(at)),
        TypeRef::Table(_) => ("table", None),
        TypeRef::Memory(_) => ("memory", None),
        TypeRef::Global(_) => ("global", None),
        TypeRef::Tag(_) => ("tag", None),
    }
}

fn exported(kind: ExternalKind) -> (&'static str, bool) {
    match kind {
        ExternalKind::Func => ("func", true),
        ExternalKind::FuncExact => ("exact func", true),
        ExternalKind::Table => ("table", false),
        ExternalKind::Memory => ("memory", false),
        ExternalKind::Global => ("global", false),
        ExternalKind::Tag => ("tag", false),
    }
}

fn sort_key(entry: &Value) -> (&str, &str) {
    (
        entry["module"].as_str().unwrap_or_default(),
        entry["name"].as_str().unwrap_or_default(),
    )
}

fn declared(path: &str, bytes: &[u8]) -> Value {
    let mut declared = Declared::default();
    for payload in Parser::new(0).parse_all(bytes) {
        match payload.unwrap_or_else(|e| panic!("{path}: {e}")) {
            Payload::TypeSection(section) => {
                for group in section {
                    for sub_type in group.unwrap_or_else(|e| panic!("{path}: {e}")).into_types() {
                        declared.types.push(match sub_type.composite_type.inner {
                            CompositeInnerType::Func(function) => Some(function),
                            _ => None,
                        });
                    }
                }
            }
            Payload::ImportSection(section) => {
                for import in section.into_imports() {
                    let import = import.unwrap_or_else(|e| panic!("{path}: {e}"));
                    let (kind, type_index) = imported(import.ty);
                    declared.function_types.extend(type_index);
                    let mut fields = Map::new();
                    fields.insert("module".to_string(), json!(import.module));
                    fields.insert("name".to_string(), json!(import.name));
                    let entry = declared.entry(fields, kind, type_index);
                    declared.imports.push(entry);
                }
            }
            Payload::FunctionSection(section) => {
                for type_index in section {
                    declared
                        .function_types
                        .push(type_index.unwrap_or_else(|e| panic!("{path}: {e}")));
                }
            }
            Payload::ExportSection(section) => {
                for export in section {
                    let export = export.unwrap_or_else(|e| panic!("{path}: {e}"));
                    let (kind, is_function) = exported(export.kind);
                    let type_index = is_function.then(|| {
                        let at = usize::try_from(export.index).expect("a function index");
                        declared.function_types[at]
                    });
                    let mut fields = Map::new();
                    fields.insert("name".to_string(), json!(export.name));
                    let entry = declared.entry(fields, kind, type_index);
                    declared.exports.push(entry);
                }
            }
            _ => {}
        }
    }
    declared
        .imports
        .sort_by(|a, b| sort_key(a).cmp(&sort_key(b)));
    declared
        .exports
        .sort_by(|a, b| sort_key(a).cmp(&sort_key(b)));
    json!({ "imports": declared.imports, "exports": declared.exports })
}

pub fn cargo_target_directory(mut cargo: Command) -> PathBuf {
    let output = cargo
        .args(["metadata", "--format-version", "1", "--no-deps"])
        .current_dir(repository_file(""))
        .output()
        .unwrap_or_else(|e| panic!("`cargo metadata`: {e}"));
    assert!(
        output.status.success(),
        "`cargo metadata` failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let metadata: Value =
        serde_json::from_slice(&output.stdout).expect("`cargo metadata` prints JSON");
    metadata["target_directory"]
        .as_str()
        .map(PathBuf::from)
        .expect("`cargo metadata` names the directory cargo builds into")
}

pub fn built(protocol: u32) -> Value {
    let target_dir = cargo_target_directory(Command::new(env!("CARGO")));
    let modules: Map<String, Value> = COMPILER_TARGETS
        .iter()
        .map(|target| {
            let path = target_dir.join(target).join("release").join(COMPILER_MODULE);
            let shown = path.display().to_string();
            let bytes = fs::read(&path).unwrap_or_else(|e| {
                panic!("{shown}: {e}; build it with `{BUILD}`, which `pnpm wire-corpus` and `pnpm wire-corpus:check` run first")
            });
            ((*target).to_string(), declared(&shown, &bytes))
        })
        .collect();
    json!({ "protocol": protocol, "modules": modules })
}

fn entries(pin: &Value, target: &str, side: &str) -> BTreeSet<String> {
    pin["modules"][target][side]
        .as_array()
        .into_iter()
        .flatten()
        .map(Value::to_string)
        .collect()
}

pub fn changes(pinned: &Value, built: &Value) -> Vec<String> {
    let targets: BTreeSet<&String> = built["modules"]
        .as_object()
        .into_iter()
        .flat_map(Map::keys)
        .collect();
    let mut changes = Vec::new();
    for target in targets {
        for side in SIDES {
            let was = entries(pinned, target, side);
            let is = entries(built, target, side);
            for (verb, from, to) in [("added", &is, &was), ("removed", &was, &is)] {
                let moved: Vec<&str> = from.difference(to).map(String::as_str).collect();
                if !moved.is_empty() {
                    changes.push(format!("{target} {side} {verb} {}", moved.join(", ")));
                }
            }
        }
    }
    changes
}

#[test]
fn only_built_targets_changes_need_a_new_protocol() {
    let host = |modules: &[(&str, &[&str])]| {
        let modules: Map<String, Value> = modules
            .iter()
            .map(|(target, exports)| {
                let exports: Vec<Value> =
                    exports.iter().map(|name| json!({ "name": name })).collect();
                (
                    (*target).to_string(),
                    json!({ "imports": [], "exports": exports }),
                )
            })
            .collect();
        json!({ "protocol": 1, "modules": modules })
    };
    let pinned = host(&[
        ("wasm32-unknown-unknown", &["brr_call"]),
        ("wasm32-wasip1", &["brr_call"]),
    ]);
    let dropped = host(&[("wasm32-unknown-unknown", &["brr_call"])]);
    let changed = host(&[("wasm32-unknown-unknown", &["brr_call", "brr_extra"])]);
    let added = host(&[
        ("wasm32-unknown-unknown", &["brr_call"]),
        ("wasm32-wasip2", &["brr_call"]),
    ]);

    assert_eq!(changes(&pinned, &dropped), Vec::<String>::new());
    assert_eq!(
        changes(&pinned, &changed),
        vec![r#"wasm32-unknown-unknown exports added {"name":"brr_extra"}"#.to_string()]
    );
    assert_eq!(
        changes(&pinned, &added),
        vec![r#"wasm32-wasip2 exports added {"name":"brr_call"}"#.to_string()]
    );
}
