use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use std::thread;

use brick_compile_cli::library_records::{LibraryFaces, LibraryRecords};
use brick_compile_cli::{library_parts, DirectoryLibrary, PART_EXTENSION};
use brick_layout::{LayoutPlugin, PartKey};
use brick_pins::Pins;
use serde_json::json;

struct Args {
    ldraw: PathBuf,
    connectors: PathBuf,
    out: PathBuf,
}

fn parse_args() -> Result<Args, String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let take = |flag: &str| -> Result<PathBuf, String> {
        argv.iter()
            .position(|a| a == flag)
            .and_then(|i| argv.get(i + 1))
            .map(PathBuf::from)
            .ok_or(format!("missing {flag}"))
    };
    Ok(Args {
        ldraw: take("--ldraw")?,
        connectors: take("--connectors")?,
        out: take("--out")?,
    })
}

fn all_faces(records: &LibraryRecords, parts: &[String]) -> Result<Vec<LibraryFaces>, String> {
    let threads = thread::available_parallelism().map_or(1, usize::from);
    let size = parts.len().div_ceil(threads).max(1);
    thread::scope(|scope| {
        let workers: Vec<_> = parts
            .chunks(size)
            .map(|chunk| {
                scope.spawn(move || {
                    chunk
                        .iter()
                        .map(|part| records.faces(part))
                        .collect::<Result<Vec<_>, String>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .map_err(|_| "a library-pins worker panicked".to_string())?
            })
            .collect::<Result<Vec<_>, String>>()
            .map(|all| all.into_iter().flatten().collect())
    })
}

fn run(args: &Args) -> Result<usize, String> {
    let library = DirectoryLibrary::new(&args.ldraw)?;
    let parts: Vec<String> = library_parts(&library)
        .iter()
        .map(|reference| reference.trim_end_matches(PART_EXTENSION).to_lowercase())
        .collect();
    let records = LibraryRecords::open(&args.connectors)?;
    let mut pins = Pins::new();
    for (key, faces) in all_faces(&records, &parts)?.iter().enumerate() {
        if faces.free == 0 {
            pins.load(PartKey(key as u64), &faces.on_axis)
                .map_err(|refusal| format!("{}: {refusal:?}", parts[key]))?;
        }
    }
    let joining: Vec<&str> = pins
        .joining_parts()
        .into_iter()
        .map(|PartKey(key)| parts[key as usize].as_str())
        .collect();
    let listing = json!({
        "rule": "a library part is listed when its connector faces all lie on one line with a male face at each end and it seats, fully in, in two pin holes face to face, for some pair of the pin holes the pinned library's parts have",
        "joining": joining,
    });
    let text = serde_json::to_string_pretty(&listing).map_err(|e| e.to_string())?;
    fs::write(&args.out, format!("{text}\n"))
        .map_err(|e| format!("{}: {e}", args.out.display()))?;
    Ok(joining.len())
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(count) => {
            println!("library-pins: {count} library parts join two pin holes");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("library-pins: {message}");
            ExitCode::FAILURE
        }
    }
}
