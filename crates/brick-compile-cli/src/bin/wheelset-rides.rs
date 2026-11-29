use std::io::Read;
use std::process::ExitCode;

use brick_compile::vehicle::wheelset_rides_json;

fn main() -> ExitCode {
    let mut text = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut text) {
        eprintln!("wheelset-rides: reading the request: {error}");
        return ExitCode::FAILURE;
    }
    let reply = serde_json::from_str(&text)
        .map_err(|error| format!("the request isn't JSON: {error}"))
        .and_then(wheelset_rides_json);
    match reply {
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
