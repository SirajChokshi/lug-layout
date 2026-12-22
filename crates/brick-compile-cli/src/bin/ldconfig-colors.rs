use std::io::{self, Read};
use std::process::ExitCode;

use brick_compile_cli::ldconfig::ldconfig_colors_json;

fn run() -> Result<String, String> {
    let mut source = String::new();
    io::stdin()
        .read_to_string(&mut source)
        .map_err(|e| format!("stdin: {e}"))?;
    let colors = ldconfig_colors_json(&source)?;
    serde_json::to_string(&colors).map_err(|e| e.to_string())
}

fn main() -> ExitCode {
    match run() {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("ldconfig-colors: {message}");
            ExitCode::FAILURE
        }
    }
}
