use std::collections::BTreeSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Map, Value};
use wasmparser::{CompositeInnerType, ExternalKind, FuncType, Parser, Payload, TypeRef, ValType};

use super::harness::repository_file;

pub const COMPILER_TARGETS: [&str; 1] = ["wasm32-unknown-unknown"];
const COMPILER_MODULE: &str = "brick_compile_wasm.wasm";
const BUILD_SCRIPTS: [&str; 2] = ["wire-corpus", "wire-corpus:check"];
const SIDES: [&str; 2] = ["imports", "exports"];

pub type Scripted = Vec<(String, BTreeSet<String>)>;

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

fn build_command(target: &str) -> String {
    format!("cargo build --release -p brick-compile-wasm --target {target}")
}

fn module_path(target_directory: &Path, target: &str) -> PathBuf {
    target_directory
        .join(target)
        .join("release")
        .join(COMPILER_MODULE)
}

fn built_in(target_directory: &Path, listed: &[&str], protocol: u32) -> Value {
    let modules: Map<String, Value> = listed
        .iter()
        .filter_map(|target| {
            let path = module_path(target_directory, target);
            let shown = path.display().to_string();
            match fs::read(&path) {
                Ok(bytes) => Some(((*target).to_string(), declared(&shown, &bytes))),
                Err(e) if e.kind() == ErrorKind::NotFound => None,
                Err(e) => panic!("{shown}: {e}"),
            }
        })
        .collect();
    json!({ "protocol": protocol, "modules": modules })
}

pub fn built(protocol: u32) -> Value {
    built_in(
        &cargo_target_directory(Command::new(env!("CARGO"))),
        &COMPILER_TARGETS,
        protocol,
    )
}

fn flagged_targets(script: &str) -> BTreeSet<String> {
    let mut words = script.split_whitespace();
    let mut targets = BTreeSet::new();
    while let Some(word) = words.next() {
        if word == "--target" {
            targets.extend(words.next().map(str::to_string));
        } else if let Some(target) = word.strip_prefix("--target=") {
            targets.insert(target.to_string());
        }
    }
    targets
}

fn scripted_in(package: &Value) -> Scripted {
    BUILD_SCRIPTS
        .iter()
        .map(|name| {
            let script = package["scripts"][name]
                .as_str()
                .unwrap_or_else(|| panic!("package.json has no `{name}` script"));
            ((*name).to_string(), flagged_targets(script))
        })
        .collect()
}

fn root_package() -> Value {
    let path = repository_file("package.json");
    let shown = path.display().to_string();
    let bytes = fs::read(&path).unwrap_or_else(|e| panic!("{shown}: {e}"));
    serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{shown}: {e}"))
}

pub fn scripted() -> Scripted {
    scripted_in(&root_package())
}

fn entries(pin: &Value, target: &str, side: &str) -> BTreeSet<String> {
    pin["modules"][target][side]
        .as_array()
        .into_iter()
        .flatten()
        .map(Value::to_string)
        .collect()
}

fn targets(pin: &Value) -> BTreeSet<&str> {
    pin["modules"]
        .as_object()
        .into_iter()
        .flat_map(Map::keys)
        .map(String::as_str)
        .collect()
}

fn unlisted_or_unbuilt(built: &Value, listed: &[&str], scripted: &Scripted) -> Vec<String> {
    let built = targets(built);
    let listed: BTreeSet<&str> = listed.iter().copied().collect();
    let mut problems = Vec::new();
    if listed.is_empty() {
        problems.push("COMPILER_TARGETS lists no target".to_string());
    }
    for target in listed.difference(&built) {
        problems.push(format!(
            "{target} is in COMPILER_TARGETS but wasn't built; build it with `{}`",
            build_command(target)
        ));
    }
    for (name, flagged) in scripted {
        let flagged: BTreeSet<&str> = flagged.iter().map(String::as_str).collect();
        for target in flagged.difference(&listed) {
            problems.push(format!(
                "`pnpm {name}` builds {target}, which isn't in COMPILER_TARGETS"
            ));
        }
        for target in listed.difference(&flagged) {
            problems.push(format!(
                "`pnpm {name}` doesn't build {target}, which COMPILER_TARGETS lists"
            ));
        }
    }
    problems
}

fn changes(pinned: &Value, built: &Value) -> Vec<String> {
    let mut changes = Vec::new();
    for target in targets(built) {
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

pub fn refused(
    pinned: Option<&Value>,
    built: &Value,
    listed: &[&str],
    scripted: &Scripted,
    protocol: u32,
) -> Vec<String> {
    let mut refused = unlisted_or_unbuilt(built, listed, scripted);
    if let Some(pinned) = pinned.filter(|pin| pin["protocol"] == json!(protocol)) {
        refused.extend(
            changes(pinned, built)
                .into_iter()
                .map(|change| format!("{change} under protocol {protocol}")),
        );
    }
    refused
}

const PROTOCOL: u32 = 2;
const SHIPPED: &str = "wasm32-unknown-unknown";
const DROPPED: &str = "wasm32-wasip1";
const ADDED: &str = "wasm32-wasip2";
const EMPTY_MODULE: &[u8] = b"\0asm\x01\0\0\0";

fn module(exports: &[&str]) -> Value {
    let exports: Vec<Value> = exports
        .iter()
        .map(|name| json!({ "kind": "func", "name": name, "params": [], "results": ["i32"] }))
        .collect();
    json!({ "imports": [], "exports": exports })
}

fn pin(protocol: u32, modules: &[(&str, Value)]) -> Value {
    let modules: Map<String, Value> = modules
        .iter()
        .map(|(target, module)| ((*target).to_string(), module.clone()))
        .collect();
    json!({ "protocol": protocol, "modules": modules })
}

fn committed() -> Value {
    pin(
        PROTOCOL,
        &[
            (SHIPPED, module(&["brr_call"])),
            (DROPPED, module(&["_initialize", "brr_call"])),
        ],
    )
}

fn building(targets: &[&str]) -> Scripted {
    let flags: Vec<String> = targets
        .iter()
        .map(|target| format!("--target {target}"))
        .collect();
    let mut package = root_package();
    for name in BUILD_SCRIPTS {
        let script = package["scripts"][name]
            .as_str()
            .unwrap_or_else(|| panic!("package.json has no `{name}` script"))
            .replace(&format!("--target {SHIPPED}"), &flags.join(" "));
        package["scripts"][name] = json!(script);
    }
    scripted_in(&package)
}

struct TargetDirectory(PathBuf);

impl TargetDirectory {
    fn holding(name: &str, targets: &[&str]) -> Self {
        let directory = repository_file("target")
            .join("host-interface-scratch")
            .join(format!("{name}-{}", std::env::consts::ARCH));
        if directory.exists() {
            fs::remove_dir_all(&directory).expect("a stale scratch target directory is removable");
        }
        for target in targets {
            let path = module_path(&directory, target);
            fs::create_dir_all(path.parent().expect("a module path has a parent"))
                .expect("a scratch target directory");
            fs::write(&path, EMPTY_MODULE).expect("a scratch module is writable");
        }
        Self(directory)
    }
}

impl Drop for TargetDirectory {
    fn drop(&mut self) {
        if self.0.exists() {
            fs::remove_dir_all(&self.0).expect("a scratch target directory is removable");
        }
    }
}

#[test]
fn a_target_dropped_from_the_build_and_from_compiler_targets_needs_no_new_protocol() {
    let built = pin(PROTOCOL, &[(SHIPPED, module(&["brr_call"]))]);

    assert_eq!(
        refused(
            Some(&committed()),
            &built,
            &[SHIPPED],
            &building(&[SHIPPED]),
            PROTOCOL
        ),
        Vec::<String>::new()
    );
}

#[test]
fn a_target_still_in_compiler_targets_but_not_built_is_refused() {
    let listed = [SHIPPED, DROPPED];
    let both = TargetDirectory::holding("both-built", &listed);
    let shipped_only = TargetDirectory::holding("one-built", &[SHIPPED]);
    let pinned = built_in(&both.0, &listed, PROTOCOL);
    let built = built_in(&shipped_only.0, &listed, PROTOCOL);

    assert_eq!(
        refused(
            Some(&pinned),
            &built,
            &listed,
            &building(&listed),
            PROTOCOL
        ),
        vec![format!(
            "{DROPPED} is in COMPILER_TARGETS but wasn't built; build it with `cargo build --release -p brick-compile-wasm --target {DROPPED}`"
        )]
    );
}

#[test]
fn the_built_targets_must_be_exactly_compiler_targets_and_not_none() {
    let on_disk = TargetDirectory::holding("extra-on-disk", &[SHIPPED, ADDED]);

    assert_eq!(
        [
            refused(
                None,
                &built_in(&on_disk.0, &[SHIPPED], PROTOCOL),
                &[SHIPPED],
                &building(&[SHIPPED, ADDED]),
                PROTOCOL
            ),
            refused(
                None,
                &built_in(&on_disk.0, &[SHIPPED, ADDED], PROTOCOL),
                &[SHIPPED, ADDED],
                &building(&[SHIPPED]),
                PROTOCOL
            ),
            refused(
                None,
                &built_in(&on_disk.0, &[], PROTOCOL),
                &[],
                &building(&[]),
                PROTOCOL
            ),
        ],
        [
            BUILD_SCRIPTS
                .iter()
                .map(|name| format!(
                    "`pnpm {name}` builds {ADDED}, which isn't in COMPILER_TARGETS"
                ))
                .collect(),
            BUILD_SCRIPTS
                .iter()
                .map(|name| format!(
                    "`pnpm {name}` doesn't build {ADDED}, which COMPILER_TARGETS lists"
                ))
                .collect(),
            vec!["COMPILER_TARGETS lists no target".to_string()],
        ]
    );
}

#[test]
fn a_changed_export_on_a_built_target_needs_a_new_protocol() {
    let built = pin(PROTOCOL, &[(SHIPPED, module(&["brr_call", "brr_extra"]))]);
    let bumped = pin(
        PROTOCOL + 1,
        &[(SHIPPED, module(&["brr_call", "brr_extra"]))],
    );
    let scripted = building(&[SHIPPED]);

    assert_eq!(
        [
            refused(Some(&committed()), &built, &[SHIPPED], &scripted, PROTOCOL).len(),
            refused(
                Some(&committed()),
                &bumped,
                &[SHIPPED],
                &scripted,
                PROTOCOL + 1
            )
            .len(),
        ],
        [1, 0]
    );
}

#[test]
fn a_new_target_needs_a_new_protocol() {
    let built = pin(
        PROTOCOL,
        &[
            (SHIPPED, module(&["brr_call"])),
            (ADDED, module(&["brr_call"])),
        ],
    );

    assert_eq!(
        refused(
            Some(&committed()),
            &built,
            &[SHIPPED, ADDED],
            &building(&[SHIPPED, ADDED]),
            PROTOCOL
        ),
        vec![format!(
            "{ADDED} exports added {} under protocol {PROTOCOL}",
            json!({ "kind": "func", "name": "brr_call", "params": [], "results": ["i32"] })
        )]
    );
}
