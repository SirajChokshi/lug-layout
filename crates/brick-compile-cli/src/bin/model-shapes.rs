use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Read, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;

use brick_ldraw::shape::source_shape;
use serde_json::{json, Value};

const USAGE: &str = "usage: model-shapes < request.json";

struct ModelInput {
    name: String,
    path: String,
}

fn text(value: &Value, field: &str) -> Result<String, String> {
    value[field]
        .as_str()
        .map(str::to_string)
        .ok_or(format!("{field} must be a string"))
}

fn list<'a>(value: &'a Value, field: &str) -> Result<&'a Vec<Value>, String> {
    value[field]
        .as_array()
        .ok_or(format!("{field} must be an array"))
}

fn pose_parts(request: &Value) -> Result<BTreeSet<String>, String> {
    list(request, "authoredPoseParts")?
        .iter()
        .map(|part| {
            part.as_str()
                .map(str::to_string)
                .ok_or("authoredPoseParts must hold strings".to_string())
        })
        .collect()
}

fn shapes(
    models: &[ModelInput],
    pose_parts: &BTreeSet<String>,
) -> Result<Vec<Option<String>>, String> {
    let next = AtomicUsize::new(0);
    let found: Mutex<Vec<Option<String>>> = Mutex::new(vec![None; models.len()]);
    let failure: Mutex<Option<String>> = Mutex::new(None);
    let workers = thread::available_parallelism().map_or(1, |count| count.get());
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let at = next.fetch_add(1, Ordering::Relaxed);
                let Some(model) = models.get(at) else { break };
                match fs::read(&model.path) {
                    Ok(bytes) => {
                        let shape = source_shape(&String::from_utf8_lossy(&bytes), pose_parts);
                        if let Ok(mut slots) = found.lock() {
                            slots[at] = shape;
                        }
                    }
                    Err(e) => {
                        if let Ok(mut failed) = failure.lock() {
                            *failed = Some(format!("{}: {e}", model.name));
                        }
                        break;
                    }
                }
            });
        }
    });
    if let Some(failed) = failure.into_inner().map_err(|e| e.to_string())? {
        return Err(failed);
    }
    found.into_inner().map_err(|e| e.to_string())
}

fn run() -> Result<Value, String> {
    if std::env::args().len() > 1 {
        return Err(USAGE.to_string());
    }
    let mut input = String::new();
    io::stdin()
        .read_to_string(&mut input)
        .map_err(|e| e.to_string())?;
    let request: Value = serde_json::from_str(&input).map_err(|e| e.to_string())?;
    let parts = pose_parts(&request)?;
    let models = list(&request, "models")?
        .iter()
        .map(|model| {
            Ok(ModelInput {
                name: text(model, "name")?,
                path: text(model, "path")?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let found = shapes(&models, &parts)?;
    Ok(json!({
        "models": models
            .iter()
            .zip(found)
            .map(|(model, shape)| json!({ "name": model.name, "shape": shape }))
            .collect::<Vec<_>>(),
    }))
}

fn main() -> ExitCode {
    match run() {
        Ok(output) => match writeln!(io::stdout().lock(), "{output}") {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("model-shapes: {e}");
                ExitCode::FAILURE
            }
        },
        Err(e) => {
            eprintln!("model-shapes: {e}");
            ExitCode::FAILURE
        }
    }
}
