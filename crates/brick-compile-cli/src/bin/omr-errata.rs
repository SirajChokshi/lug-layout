use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile_cli::shipped::{palette_model, read_errata};
use brick_compile_cli::{read_json, Flags};
use serde_json::json;

const LISTING: &str = "models.json";
const MODEL_EXTENSION: &str = ".ldr";

struct Args {
    palette: PathBuf,
    omr_errata: PathBuf,
    omr: PathBuf,
    fixtures: PathBuf,
    out: PathBuf,
}

fn parse_args() -> Result<Args, String> {
    let flags = Flags::read()?;
    Ok(Args {
        palette: flags.path("--palette")?,
        omr_errata: flags.path("--omr-errata")?,
        omr: flags.path("--omr")?,
        fixtures: flags.path("--fixtures")?,
        out: flags.path("--out")?,
    })
}

fn run(args: &Args) -> Result<usize, String> {
    let palette = read_json(&args.palette)?;
    let errata = read_errata(&args.omr_errata)?;
    fs::create_dir_all(&args.out).map_err(|e| format!("{}: {e}", args.out.display()))?;
    let mut listing = Vec::new();
    for (index, entry) in palette["models"]
        .as_array()
        .ok_or("palette models must be an array")?
        .iter()
        .enumerate()
    {
        let model = palette_model(entry, &args.omr, &args.fixtures, &errata)?;
        let written = format!("{index}{MODEL_EXTENSION}");
        let target = args.out.join(&written);
        fs::write(&target, model.text).map_err(|e| format!("{}: {e}", target.display()))?;
        listing.push(json!({
            "name": model.name,
            "file": written,
            "errata": model
                .errata
                .iter()
                .map(|erratum| json!({ "line": erratum.line, "summary": erratum.summary }))
                .collect::<Vec<_>>(),
        }));
    }
    let target = args.out.join(LISTING);
    let text = serde_json::to_string(&listing).map_err(|e| e.to_string())?;
    fs::write(&target, text).map_err(|e| format!("{}: {e}", target.display()))?;
    Ok(listing.len())
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(models) => {
            println!("omr-errata: {models} palette models written with their errata applied");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("omr-errata: {message}");
            ExitCode::FAILURE
        }
    }
}
