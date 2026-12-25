use std::fs;
use std::path::Path;

use brick_compile::compile::stud_primitives_from_table;
use serde_json::Value;

pub fn primitive_table() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../tools/asset-pipeline/primitive-connectors.json");
    serde_json::from_slice(&fs::read(path).expect("the primitive table is readable"))
        .expect("the primitive table is JSON")
}

pub fn table_studs() -> Vec<String> {
    stud_primitives_from_table(&primitive_table()).expect("the table names stud primitives")
}
