use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile::track_geometry::track_geometry;
use brick_compile_cli::IndexedLibrary;
use serde_json::Value;

fn roots(request: &Value) -> Vec<PathBuf> {
    request["roots"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

fn run(request: &Value) -> Result<Value, String> {
    let library = IndexedLibrary::new(&roots(request));
    track_geometry(request, &library, &|source| {
        Ok(IndexedLibrary::new(&roots(source)))
    })
}

fn main() -> ExitCode {
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        eprintln!("track-geometry: {error}");
        return ExitCode::FAILURE;
    }
    let outcome = serde_json::from_str::<Value>(&input)
        .map_err(|e| e.to_string())
        .and_then(|request| run(&request));
    match outcome {
        Ok(value) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("track-geometry: {error}");
            ExitCode::FAILURE
        }
    }
}
