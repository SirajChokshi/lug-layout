use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

use brick_compile::end_faces::{find_end_faces, FaceEnd};
use brick_compile::exact::ExactRational;
use brick_compile::exact_tree::{PlanPoint, TreeLibrary};
use brick_compile_cli::IndexedLibrary;
use serde_json::{json, Value};

struct Args {
    roots: Vec<PathBuf>,
    parts: Vec<String>,
    out: PathBuf,
}

fn parse_args() -> Result<Args, String> {
    let mut roots = Vec::new();
    let mut parts = Vec::new();
    let mut out = None;
    let mut tokens = std::env::args().skip(1);
    while let Some(flag) = tokens.next() {
        let value = tokens.next().ok_or(format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--root" => roots.push(PathBuf::from(value)),
            "--part" => parts.push(value),
            "--parts" => parts.extend(
                fs::read_to_string(&value)
                    .map_err(|e| format!("{value}: {e}"))?
                    .lines()
                    .map(str::trim)
                    .filter(|line| !line.is_empty())
                    .map(str::to_string),
            ),
            "--out" => out = Some(PathBuf::from(value)),
            other => return Err(format!("unknown flag {other}")),
        }
    }
    Ok(Args {
        roots,
        parts,
        out: out.ok_or("end-faces needs --out")?,
    })
}

fn rational(value: &ExactRational) -> Value {
    json!({ "numerator": value.numerator().to_string(), "denominator": value.denominator().to_string() })
}

fn point(value: &PlanPoint) -> Value {
    json!({ "x": rational(&value.x), "z": rational(&value.z) })
}

fn end(value: &FaceEnd) -> Value {
    let bits: Vec<String> = [value.x, value.z, value.outward, value.tolerance_ldu]
        .iter()
        .map(|v| format!("{:x}", v.to_bits()))
        .collect();
    json!({
        "provenance": value.provenance,
        "x": value.x,
        "z": value.z,
        "outward": value.outward,
        "toleranceLdu": value.tolerance_ldu,
        "bits": bits,
        "face": [point(&value.face[0]), point(&value.face[1])],
        "outwardNormal": point(&value.outward_normal),
    })
}

fn run(args: &Args) -> Result<(), String> {
    let library = IndexedLibrary::new(&args.roots);
    let mut trees = TreeLibrary::new(&library);
    let mut parts: Vec<Value> = Vec::new();
    let mut times: HashMap<&str, f64> = HashMap::new();
    for part in &args.parts {
        let started = Instant::now();
        let row = match find_end_faces(&mut trees, part) {
            Ok(ends) => json!({ "part": part, "ends": ends.iter().map(end).collect::<Vec<_>>() }),
            Err(error) => json!({ "part": part, "error": error.to_string() }),
        };
        times.insert(part, started.elapsed().as_secs_f64() * 1000.0);
        parts.push(row);
    }
    for row in &mut parts {
        if let Some(part) = row["part"].as_str() {
            row["ms"] = json!(times.get(part).copied().unwrap_or_default());
        }
    }
    fs::write(
        &args.out,
        serde_json::to_string(&parts).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("{}: {e}", args.out.display()))
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("end-faces: {error}");
            ExitCode::FAILURE
        }
    }
}
