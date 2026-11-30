use std::io::Read;
use std::process::ExitCode;

use brick_compile::vehicle::{wheelset_rides_json, wheelset_rides_on_rails_json};
use brick_compile_cli::rails::{rail_head_texts, rail_heads};
use serde_json::Value;

const RAILS_FLAG: &str = "--rails";

fn reply(request: Value) -> Result<Value, String> {
    let mut args = std::env::args().skip(1);
    match (args.next(), args.next(), args.next()) {
        (None, None, None) => wheelset_rides_json(request),
        (Some(flag), Some(path), None) if flag == RAILS_FLAG => {
            let text = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
            let geometry: Value =
                serde_json::from_str(&text).map_err(|e| format!("{path}: {e}"))?;
            wheelset_rides_on_rails_json(request, &rail_heads(&rail_head_texts(&geometry)?)?)
        }
        _ => Err(format!(
            "usage: wheelset-rides [{RAILS_FLAG} <geometry.json>] < request.json"
        )),
    }
}

fn main() -> ExitCode {
    let mut text = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut text) {
        eprintln!("wheelset-rides: reading the request: {error}");
        return ExitCode::FAILURE;
    }
    let outcome = serde_json::from_str(&text)
        .map_err(|error| format!("the request isn't JSON: {error}"))
        .and_then(reply);
    match outcome {
        Ok(reply) => {
            println!("{reply}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("wheelset-rides: {error}");
            ExitCode::FAILURE
        }
    }
}
