use std::io::Read;
use std::process::ExitCode;

use brick_compile_wasm::bluebrick::read_bbm;
use brick_compile_wasm::bluebrick::relay::{relay, RelayQuery};

fn reply(query_text: &str) -> Result<String, String> {
    let mut args = std::env::args().skip(1);
    let (Some(path), None) = (args.next(), args.next()) else {
        return Err("usage: bluebrick-relay <map.bbm> < query.json".to_string());
    };
    let bytes = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    let map = read_bbm(&bytes).map_err(|e| format!("{path}: {e}"))?;
    let query: RelayQuery =
        serde_json::from_str(query_text).map_err(|e| format!("the query isn't valid: {e}"))?;
    let relayed = relay(&map, &query)?;
    serde_json::to_string(&relayed).map_err(|e| e.to_string())
}

fn main() -> ExitCode {
    let mut text = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut text) {
        eprintln!("bluebrick-relay: reading the query: {error}");
        return ExitCode::FAILURE;
    }
    match reply(&text) {
        Ok(reply) => {
            println!("{reply}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("bluebrick-relay: {error}");
            ExitCode::FAILURE
        }
    }
}
