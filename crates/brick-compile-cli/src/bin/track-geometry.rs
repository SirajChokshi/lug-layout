use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile::track_geometry::track_geometry;
use brick_compile::vehicle::wheelset_rides_json;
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
    let mut asked = lug_engine::track::joint_replies::without_models(request);
    let mut failure = None;
    let reply = loop {
        match track_geometry(&asked, &library, &|source| {
            Ok(IndexedLibrary::new(&roots(source)))
        }) {
            Ok(reply) => break reply,
            Err(error) => {
                asked = lug_engine::track::joint_replies::without_joint_curves(
                    &asked, &library, &error,
                )
                .ok_or_else(|| failure.clone().unwrap_or_else(|| error.clone()))?;
                failure.get_or_insert(error);
            }
        }
    };
    if let Some(error) = failure {
        if !lug_engine::track::joint_replies::recovered_joint_curves(
            request, &asked, &reply, &library,
        ) {
            return Err(error);
        }
    }
    let probe = lug_engine::track::joint_replies::gate_probe(request, &library).and_then(|probe| {
        track_geometry(&probe, &library, &|source| {
            Ok(IndexedLibrary::new(&roots(source)))
        })
        .ok()
    });
    Ok(lug_engine::track::joint_replies::complete(
        request,
        reply,
        probe.as_ref(),
        &library,
        &wheelset_rides_json,
    ))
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
