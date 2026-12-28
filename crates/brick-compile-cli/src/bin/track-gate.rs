use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::thread;

use brick_compile::compile::{required_stud_roundness, stud_primitives_from_table, RollingMode};
use brick_compile::track_gate::{outward_heads, railway_rides, EndRefusal, HeadBand, RailwayRide};
use brick_compile::vehicle::wheelset_rides;
use brick_compile::wheelset::wheelsets;
use brick_compile::{compile_part, CompileOptions};
use brick_compile_cli::LazyLibrary;
use brick_extract::TechnicPrimitives;
use brick_ldraw::Lod;
use brick_math::exact::ExactRational;
use serde_json::{json, Value};

const LDRAW_NAMESPACE: &str = "ldraw";
const PART_FOLDER: &str = "parts";
const PART_EXTENSION: &str = "dat";

struct Args {
    ldraw: PathBuf,
    ride_library: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    candidates: PathBuf,
    out: PathBuf,
}

#[derive(Default)]
struct Pool {
    parts: usize,
    failed: Vec<Value>,
    wheelsets: usize,
    railway: Vec<String>,
    riders: Vec<Vec<String>>,
}

impl Pool {
    fn empty(ends: usize) -> Pool {
        Pool {
            riders: vec![Vec::new(); ends],
            ..Pool::default()
        }
    }

    fn merged(mut self, other: Pool) -> Pool {
        self.parts += other.parts;
        self.failed.extend(other.failed);
        self.wheelsets += other.wheelsets;
        self.railway.extend(other.railway);
        for (riders, more) in self.riders.iter_mut().zip(other.riders) {
            riders.extend(more);
        }
        self
    }
}

fn parse_args() -> Result<Args, String> {
    let mut values: HashMap<String, String> = HashMap::new();
    let mut tokens = std::env::args().skip(1);
    while let Some(flag) = tokens.next() {
        let value = tokens.next().ok_or(format!("{flag} needs a value"))?;
        values.insert(flag, value);
    }
    let path = |flag: &str| {
        values
            .get(flag)
            .map(PathBuf::from)
            .ok_or(format!("track-gate needs {flag}"))
    };
    Ok(Args {
        ldraw: path("--ldraw")?,
        ride_library: path("--ride-library")?,
        palette: path("--palette")?,
        primitives: path("--primitives")?,
        candidates: path("--candidates")?,
        out: path("--out")?,
    })
}

fn read_json(path: &Path) -> Result<Value, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?)
        .map_err(|e| format!("{}: {e}", path.display()))
}

fn library_parts(root: &Path) -> Result<Vec<String>, String> {
    let folder = root.join(PART_FOLDER);
    let mut parts: Vec<String> = fs::read_dir(&folder)
        .map_err(|e| format!("{}: {e}", folder.display()))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && path.extension().is_some_and(|ext| ext == PART_EXTENSION))
        .filter_map(|path| Some(path.file_name()?.to_str()?.to_string()))
        .collect();
    parts.sort();
    Ok(parts)
}

fn part_id(file: &str) -> String {
    let stem = file.strip_suffix(".dat").unwrap_or(file);
    format!("{LDRAW_NAMESPACE}:{stem}")
}

fn pool_of(
    root: &Path,
    options: &CompileOptions,
    files: &[String],
    heads: &[Vec<HeadBand>],
    every_wheelset: bool,
) -> Pool {
    let library = LazyLibrary::new(root.to_path_buf());
    let mut pool = Pool::empty(heads.len());
    for file in files {
        let compiled = match compile_part(&library, file, options) {
            Ok(compiled) => compiled,
            Err(error) => {
                pool.failed
                    .push(json!({ "part": part_id(file), "reason": error.to_string() }));
                continue;
            }
        };
        pool.parts += 1;
        let Some(rolling) = compiled.rolling else {
            continue;
        };
        pool.wheelsets += wheelsets(&rolling.surfaces).len();
        let rides = if every_wheelset {
            wheelset_rides(&rolling.surfaces, heads)
                .into_iter()
                .enumerate()
                .map(|(wheelset, ride)| RailwayRide {
                    wheelset,
                    contacts: ride.contacts,
                })
                .collect()
        } else {
            railway_rides(&rolling.surfaces, heads)
        };
        for ride in rides {
            let name = format!("{}#{}", part_id(file), ride.wheelset);
            for (riders, contact) in pool.riders.iter_mut().zip(&ride.contacts) {
                if contact.is_some() {
                    riders.push(name.clone());
                }
            }
            pool.railway.push(name);
        }
    }
    pool
}

fn ride(
    args: &Args,
    root: &Path,
    heads: &[Vec<HeadBand>],
    every_wheelset: bool,
) -> Result<Pool, String> {
    let palette = read_json(&args.palette)?;
    let unofficial_allowlist: Vec<String> = palette["unofficialAllowlist"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|value| value.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let table = read_json(&args.primitives)?;
    let stud_primitives = stud_primitives_from_table(&table)?;
    let roundness =
        required_stud_roundness(&LazyLibrary::new(root.to_path_buf()), &stud_primitives)?;
    let options = CompileOptions {
        lod: Lod::Standard,
        stud_primitives,
        unofficial_allowlist,
        technic: TechnicPrimitives::from_table(&table)?,
        rolling_mode: RollingMode::ReadBy(roundness),
        ..CompileOptions::default()
    };
    let files = library_parts(root)?;
    let shards = thread::available_parallelism().map_or(1, usize::from);
    let chunk = files.len().div_ceil(shards).max(1);
    thread::scope(|scope| {
        let handles: Vec<_> = files
            .chunks(chunk)
            .map(|slice| scope.spawn(|| pool_of(root, &options, slice, heads, every_wheelset)))
            .collect();
        handles
            .into_iter()
            .try_fold(Pool::empty(heads.len()), |pool, handle| {
                let shard = handle
                    .join()
                    .map_err(|_| "a track-gate shard panicked".to_string())?;
                Ok(pool.merged(shard))
            })
    })
}

fn rational(value: &Value) -> Result<ExactRational, String> {
    let digits = |field: &str| {
        value[field]
            .as_str()
            .ok_or(format!("a band end needs a {field} string"))
    };
    ExactRational::parse(digits("numerator")?, digits("denominator")?)
        .ok_or("a band end must be a reduced exact rational".to_string())
}

fn band(value: &Value) -> Result<HeadBand, String> {
    let Some([from, to]) = value.as_array().map(Vec::as_slice) else {
        return Err("a band must be a [from, to] pair".to_string());
    };
    Ok((rational(from)?, rational(to)?))
}

struct End {
    part: usize,
    bands: usize,
    heads: Result<usize, EndRefusal>,
}

fn run(args: &Args) -> Result<(), String> {
    let candidates = read_json(&args.candidates)?;
    let candidates = candidates["parts"]
        .as_array()
        .ok_or("candidates.parts must be an array")?;
    let mut names = Vec::with_capacity(candidates.len());
    let mut ends = Vec::new();
    let mut heads = Vec::new();
    for (index, candidate) in candidates.iter().enumerate() {
        let part = candidate["part"]
            .as_str()
            .ok_or("a candidate needs a part")?;
        names.push(part);
        for end in candidate["ends"]
            .as_array()
            .ok_or(format!("{part}: ends must be an array"))?
        {
            let bands = end
                .as_array()
                .ok_or(format!("{part}: an end must be an array of bands"))?
                .iter()
                .map(band)
                .collect::<Result<Vec<_>, String>>()
                .map_err(|e| format!("{part}: {e}"))?;
            let outward = outward_heads(&bands).map(|outward| {
                heads.push(outward);
                heads.len() - 1
            });
            ends.push(End {
                part: index,
                bands: bands.len(),
                heads: outward,
            });
        }
    }
    let pool = ride(args, &args.ldraw, &heads, false)?;
    let library = ride(args, &args.ride_library, &heads, true)?;
    let mut parts: Vec<Value> = names
        .iter()
        .map(|part| json!({ "part": part, "ends": [] }))
        .collect();
    for end in &ends {
        let riders: &[String] = match end.heads {
            Ok(index) => &pool.riders[index],
            Err(_) => &[],
        };
        let mut library_riders: Vec<String> = match end.heads {
            Ok(index) => library.riders[index].clone(),
            Err(_) => Vec::new(),
        };
        library_riders.sort();
        let reason = match end.heads {
            Err(refusal) => refusal.reason().to_string(),
            Ok(_) if riders.is_empty() => "no railway wheelset rides its rail heads".to_string(),
            Ok(_) => format!("{} railway wheelsets ride its rail heads", riders.len()),
        };
        if let Some(list) = parts[end.part]["ends"].as_array_mut() {
            list.push(json!({
                "bands": end.bands,
                "riders": riders,
                "libraryRiders": library_riders,
                "reason": reason,
            }));
        }
    }
    let report = json!({
        "pool": {
            "parts": pool.parts,
            "failed": pool.failed,
            "wheelsets": pool.wheelsets,
            "railway": pool.railway,
        },
        "parts": parts,
    });
    fs::write(
        &args.out,
        serde_json::to_string(&report).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("{}: {e}", args.out.display()))
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("track-gate: {error}");
            ExitCode::FAILURE
        }
    }
}
