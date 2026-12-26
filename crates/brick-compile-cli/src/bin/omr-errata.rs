use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile_cli::errata::{apply_omr_errata, PinnedModel};
use brick_compile_cli::read_json;
use brick_compile_cli::shipped::read_errata;
use serde_json::{json, Value};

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
        palette: take("--palette")?,
        omr_errata: take("--omr-errata")?,
        omr: take("--omr")?,
        fixtures: take("--fixtures")?,
        out: take("--out")?,
    })
}

fn text_field<'a>(entry: &'a Value, field: &str) -> Result<&'a str, String> {
    entry[field]
        .as_str()
        .ok_or(format!("palette model {field} must be a string"))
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
        let name = text_field(entry, "name")?;
        let file = text_field(entry, "file")?;
        let root = match entry["origin"].as_str() {
            Some("omr") => &args.omr,
            Some("generated") => &args.fixtures,
            other => return Err(format!("{file}: unknown model origin {other:?}")),
        };
        let path = root.join(file);
        let source = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let pinned = PinnedModel {
            name,
            file,
            sha256: entry["sha256"].as_str().unwrap_or_default(),
        };
        let (text, applied) = apply_omr_errata(&errata, pinned, &String::from_utf8_lossy(&source))
            .map_err(|e| format!("{name}: {e}"))?;
        let written = format!("{index}{MODEL_EXTENSION}");
        let target = args.out.join(&written);
        fs::write(&target, text).map_err(|e| format!("{}: {e}", target.display()))?;
        listing.push(json!({
            "name": name,
            "file": written,
            "errata": applied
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
