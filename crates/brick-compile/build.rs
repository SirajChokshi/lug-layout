use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::PathBuf;

use serde_json::{Map, Value};

const TABLE: &str = "../../packages/schema/src/compiler-wire/wire-constants.json";
const GENERATED: &str = "wire.rs";
const AXIS_GROUP: &str = "axis";
const AXIS_DIMENSIONS: [char; 3] = ['X', 'Y', 'Z'];
const NAMED_SEGMENT_GROUPS: [&str; 2] = ["segment", "faceSegment"];

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Version,
    Code,
    Count,
    Sixteenths,
    Sentinel,
    Ldu,
    Name,
}

const GROUPS: [(&str, Kind); 16] = [
    ("protocol", Kind::Version),
    ("frame", Kind::Count),
    ("units", Kind::Sixteenths),
    ("identify", Kind::Ldu),
    ("gender", Kind::Code),
    ("source", Kind::Code),
    ("status", Kind::Code),
    (AXIS_GROUP, Kind::Code),
    ("free", Kind::Sentinel),
    ("section", Kind::Code),
    ("sectionSize", Kind::Ldu),
    ("cap", Kind::Code),
    ("namespace", Kind::Name),
    ("segment", Kind::Name),
    ("faceSegment", Kind::Name),
    ("blob", Kind::Name),
];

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
        let refuse = || panic!("wire constant {at} is {value}, not a {}", self.rust_type());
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

fn group<'t>(table: &'t Map<String, Value>, name: &str) -> &'t Map<String, Value> {
    table
        .get(name)
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("the wire constants table has no {name} group"))
}

fn module(name: &str, kind: Kind, entries: &Map<String, Value>) -> String {
    let rust_type = kind.rust_type();
    let mut out = format!("pub mod {} {{\n", snake(name));
    let mut all = Vec::with_capacity(entries.len());
    for (key, value) in entries {
        let literal = kind.literal(&format!("{name}.{key}"), value);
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
            "the wire constants table gives {what} the value {value} twice"
        );
    }
}

fn axis_code(key: &str) -> Option<u64> {
    let (sign, dimension) = key.split_at_checked(3)?;
    let negative = match sign {
        "pos" => 0,
        "neg" => 1,
        _ => return None,
    };
    let mut letters = dimension.chars();
    let letter = letters.next().filter(|_| letters.next().is_none())?;
    let dimension = AXIS_DIMENSIONS.iter().position(|&d| d == letter)?;
    Some(2 * dimension as u64 + negative)
}

fn check(table: &Map<String, Value>) {
    let known: HashSet<&str> = GROUPS.iter().map(|(name, _)| *name).collect();
    if let Some(unknown) = table.keys().find(|key| !known.contains(key.as_str())) {
        panic!("the wire constants table has a {unknown} group that build.rs does not type");
    }
    for (name, kind) in GROUPS {
        if kind == Kind::Code || name == "blob" {
            distinct(name, group(table, name).values());
        }
    }
    distinct(
        "request segments",
        NAMED_SEGMENT_GROUPS
            .iter()
            .flat_map(|name| group(table, name).values()),
    );
    let axis = group(table, AXIS_GROUP);
    assert_eq!(
        axis.len(),
        2 * AXIS_DIMENSIONS.len(),
        "the wire axis codes name each direction of x, y and z once"
    );
    for (key, value) in axis {
        assert_eq!(
            axis_code(key),
            value.as_u64(),
            "wire axis code {key} must be 2 × its dimension, plus 1 when negative"
        );
    }
}

fn main() {
    let manifest =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let path = manifest.join(TABLE);
    println!("cargo:rerun-if-changed={}", path.display());
    let bytes = fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let table: Map<String, Value> =
        serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    check(&table);
    let generated: String = GROUPS
        .iter()
        .map(|&(name, kind)| module(name, kind, group(&table, name)))
        .collect();
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets OUT_DIR")).join(GENERATED);
    fs::write(&out, generated).unwrap_or_else(|e| panic!("{}: {e}", out.display()));
}
