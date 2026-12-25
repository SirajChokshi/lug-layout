use std::fs;
use std::path::Path;

use serde_json::Value;

pub fn geometry_facts() -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/verified-facts/geometry.json");
    serde_json::from_slice(&fs::read(path).expect("geometry facts are readable"))
        .expect("geometry facts are JSON")
}

pub fn table_depth() -> f64 {
    geometry_facts()["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("geometry facts record the table plane depth")
}
