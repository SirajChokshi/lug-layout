#![doc = include_str!("../README.md")]

use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::PathBuf;

pub use serde_json::{Map, Value};

pub type Table = Map<String, Value>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Version,
    Code,
    Count,
    Sixteenths,
    Sentinel,
    Ldu,
    Name,
}

#[derive(Clone, Copy, Debug)]
pub struct Group {
    pub name: &'static str,
    pub kind: Kind,
    distinct: bool,
}

impl Group {
    pub const fn new(name: &'static str, kind: Kind) -> Self {
        Self {
            name,
            kind,
            distinct: matches!(kind, Kind::Code),
        }
    }

    pub const fn distinct(self) -> Self {
        Self {
            distinct: true,
            ..self
        }
    }
}

impl Kind {
    fn rust_type(self) -> &'static str {
        match self {
            Kind::Version => "u32",
            Kind::Code => "u8",
            Kind::Count => "usize",
            Kind::Sixteenths => "i32",
            Kind::Sentinel => "i64",
            Kind::Ldu => "f64",
            Kind::Name => "&str",
        }
    }

    fn literal(self, at: &str, value: &Value) -> String {
        let refuse = || panic!("constant {at} is {value}, not a {}", self.rust_type());
        match self {
            Kind::Version => value
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .map_or_else(refuse, |n| n.to_string()),
            Kind::Code => value
                .as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .map_or_else(refuse, |n| n.to_string()),
            Kind::Count => value
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .map_or_else(refuse, |n| n.to_string()),
            Kind::Sixteenths => value
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .map_or_else(refuse, |n| n.to_string()),
            Kind::Sentinel => value.as_i64().map_or_else(refuse, |n| n.to_string()),
            Kind::Ldu => value
                .as_f64()
                .filter(|n| n.is_finite())
                .map_or_else(refuse, |n| format!("{n:?}")),
            Kind::Name => value.as_str().map_or_else(refuse, |s| format!("{s:?}")),
        }
    }
}

fn snake(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    for c in name.chars() {
        if c.is_ascii_uppercase() {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
    }
    out
}

pub fn group<'t>(table: &'t Table, name: &str) -> &'t Map<String, Value> {
    table
        .get(name)
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("the constants table has no {name} group"))
}

fn module(group: Group, entries: &Map<String, Value>) -> String {
    let rust_type = group.kind.rust_type();
    let mut out = format!("pub mod {} {{\n", snake(group.name));
    let mut all = Vec::with_capacity(entries.len());
    for (key, value) in entries {
        let literal = group.kind.literal(&format!("{}.{key}", group.name), value);
        let constant = snake(key).to_ascii_uppercase();
        out.push_str(&format!(
            "    pub const {constant}: {rust_type} = {literal};\n"
        ));
        all.push(literal);
    }
    out.push_str(&format!(
        "    pub const ALL: [{rust_type}; {}] = [{}];\n}}\n",
        all.len(),
        all.join(", ")
    ));
    out
}

fn distinct<'v>(what: &str, values: impl IntoIterator<Item = &'v Value>) {
    let mut seen = HashSet::new();
    for value in values {
        assert!(
            seen.insert(value.to_string()),
            "the constants table gives {what} the value {value} twice"
        );
    }
}

pub fn render(table: &Table, groups: &[Group], distinct_together: &[&[&str]]) -> String {
    let known: HashSet<&str> = groups.iter().map(|g| g.name).collect();
    if let Some(unknown) = table.keys().find(|key| !known.contains(key.as_str())) {
        panic!("the constants table has a {unknown} group that its crate does not type");
    }
    for g in groups.iter().filter(|g| g.distinct) {
        distinct(g.name, group(table, g.name).values());
    }
    for names in distinct_together {
        distinct(
            &names.join(" and "),
            names.iter().flat_map(|name| group(table, name).values()),
        );
    }
    groups
        .iter()
        .map(|&g| module(g, group(table, g.name)))
        .collect()
}

pub fn generate(
    table_file: &str,
    generated_file: &str,
    groups: &[Group],
    distinct_together: &[&[&str]],
) -> Table {
    let manifest =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let path = manifest.join(table_file);
    println!("cargo:rerun-if-changed={}", path.display());
    let bytes = fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let table: Table =
        serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let generated = render(&table, groups, distinct_together);
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets OUT_DIR")).join(generated_file);
    fs::write(&out, generated).unwrap_or_else(|e| panic!("{}: {e}", out.display()));
    table
}
