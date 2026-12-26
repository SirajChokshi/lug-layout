use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile::compile::{stud_primitives_from_table, RollingMode};
use brick_compile::road_cells::lone_part_road_cells;
use brick_compile::{compile_part, CompileOptions};
use brick_compile_cli::shipped::{collect, FsLibrary};
use brick_compile_cli::{read_json, strings};
use brick_extract::TechnicPrimitives;
use brick_ldraw::Lod;
use serde_json::{json, Value};

const LDRAW_NAMESPACE: &str = "ldraw";

struct Args {
    ldraw: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    out: PathBuf,
}

fn parse_args() -> Result<Args, String> {
    let mut values: HashMap<String, String> = HashMap::new();
    let mut raw = std::env::args().skip(1);
    while let Some(flag) = raw.next() {
        let value = raw.next().ok_or(format!("missing value for {flag}"))?;
        values.insert(flag, value);
    }
    let take = |key: &str| {
        values
            .get(key)
            .map(PathBuf::from)
            .ok_or(format!("missing {key}"))
    };
    Ok(Args {
        ldraw: take("--ldraw")?,
        palette: take("--palette")?,
        primitives: take("--primitives")?,
        out: take("--out")?,
    })
}

fn run(args: &Args) -> Result<Value, String> {
    let mut files = HashMap::new();
    collect(&args.ldraw, &args.ldraw, &mut files).map_err(|e| e.to_string())?;
    let library = FsLibrary { files };
    let palette = read_json(&args.palette)?;
    let options = CompileOptions {
        lod: Lod::Standard,
        stud_primitives: stud_primitives_from_table(&read_json(&args.primitives)?)?,
        unofficial_allowlist: strings(&palette, "unofficialAllowlist")?,
        technic: TechnicPrimitives::default(),
        rolling_mode: RollingMode::Skip,
    };
    let mut parts = Vec::new();
    for entry in palette["parts"]
        .as_array()
        .ok_or("palette.parts must be an array")?
    {
        let id = entry["id"].as_str().ok_or("part id must be a string")?;
        let compiled = compile_part(&library, &format!("{id}.dat"), &options)
            .map_err(|e| format!("{LDRAW_NAMESPACE}:{id}: {e}"))?;
        parts.push(json!({
            "part": format!("{LDRAW_NAMESPACE}:{id}"),
            "roadCells": lone_part_road_cells(&compiled),
        }));
    }
    Ok(json!({ "parts": parts }))
}

fn main() -> ExitCode {
    let result = parse_args().and_then(|args| {
        let found = run(&args)?;
        let text = serde_json::to_string_pretty(&found).map_err(|e| e.to_string())?;
        fs::write(&args.out, format!("{text}\n"))
            .map_err(|e| format!("{}: {e}", args.out.display()))
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("road-cells: {message}");
            ExitCode::FAILURE
        }
    }
}
