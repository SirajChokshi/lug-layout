mod cache;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use brick_compile::compile::{
    compile_stud_meshes, rolling_mode_from_studs, stud_primitives_from_table,
};
use brick_compile::record::BakeRecord;
use brick_compile::vehicle::part_bounds;
use brick_compile::{compile_part, CompileOptions};
use brick_compile_cli::{library_parts, strings, DirectoryLibrary, PART_EXTENSION};
use brick_extract::TechnicPrimitives;
use brick_glyph::GlyphBaker;
use brick_ldraw::colors::{parse_ldconfig, ColourTable};
use brick_ldraw::Lod;
use brick_solid::cover::PartSolid;
use cache::{CachedPart, Previous, TrackedLibrary};
use serde_json::{json, Value};

const PART_ID_PREFIX: &str = "ldraw:";
const RECORD_FOLDER: &str = "records";
const GLB_FOLDER: &str = "standard";
const GLYPH_FOLDER: &str = "glyphs";
const COLOURS_FILE: &str = "colors.json";
const WORKER_STACK: usize = 16 * 1024 * 1024;

struct Args {
    ldraw: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    ldconfig: PathBuf,
    colours: ColourTable,
    out: PathBuf,
    shard: usize,
    shards: usize,
    threads: Option<usize>,
    cache: Option<(PathBuf, PathBuf)>,
}

fn ldconfig_colours(path: &str) -> Result<ColourTable, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("--ldconfig {path}: {e}"))?;
    Ok(ColourTable::from_ldconfig(&parse_ldconfig(&text)))
}

fn parse_args() -> Result<Args, String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let take = |flag: &str| -> Result<String, String> {
        argv.iter()
            .position(|a| a == flag)
            .and_then(|i| argv.get(i + 1))
            .cloned()
            .ok_or(format!("missing {flag}"))
    };
    let (shard, shards) = match take("--shard") {
        Ok(spec) => {
            let (k, n) = spec
                .split_once('/')
                .ok_or(format!("--shard {spec} is not k/n"))?;
            let k: usize = k.parse().map_err(|e| format!("--shard {spec}: {e}"))?;
            let n: usize = n.parse().map_err(|e| format!("--shard {spec}: {e}"))?;
            if n == 0 || k >= n {
                return Err(format!("--shard {spec} needs 0 <= k < n"));
            }
            (k, n)
        }
        Err(_) => (0, 1),
    };
    let threads = match take("--threads") {
        Ok(n) => {
            let n: usize = n.parse().map_err(|e| format!("--threads {n}: {e}"))?;
            if n == 0 {
                return Err("--threads needs a positive number".into());
            }
            Some(n)
        }
        Err(_) => None,
    };
    let cache = match take("--cache") {
        Ok(manifest) => Some((manifest.into(), take("--previous")?.into())),
        Err(_) => None,
    };
    Ok(Args {
        ldraw: take("--ldraw")?.into(),
        palette: take("--palette")?.into(),
        primitives: take("--primitives")?.into(),
        ldconfig: take("--ldconfig")?.into(),
        colours: ldconfig_colours(&take("--ldconfig")?)?,
        out: take("--out")?.into(),
        shard,
        shards,
        threads,
        cache,
    })
}

fn bake_part(
    library: &TrackedLibrary<'_>,
    reference: &str,
    options: &CompileOptions,
    glyphs: &GlyphBaker,
    out: &Path,
    stem: &str,
) -> Result<Value, String> {
    let baked = compile_part(library, reference, options).and_then(|compiled| {
        let bounds = part_bounds(library, reference)?;
        Ok((compiled, bounds))
    });
    let (compiled, bounds) = match baked {
        Ok(baked) => baked,
        Err(error) if error.depends_on_machine() => {
            return Err(format!("{reference}: {error}; that depends on the machine that built it, so it is never recorded"))
        }
        Err(error) => return Ok(json!({ "failed": error.to_string() })),
    };
    let record = BakeRecord::of(&compiled, bounds)
        .encode()
        .map_err(|e| format!("{reference}: {e}"))?;
    let rebuilt = BakeRecord::decode(&record)
        .and_then(|decoded| decoded.part_solid())
        .map_err(|e| format!("{reference}: {e}"))?;
    if !rebuilt.same_bits(&PartSolid::from_mesh(&compiled.mesh).with_rounds(&compiled.rounds)) {
        return Err(format!(
            "{reference}: its record does not rebuild its solid bit for bit"
        ));
    }
    let record_file = format!("{RECORD_FOLDER}/{stem}.bin");
    let glb_file = format!("{GLB_FOLDER}/{stem}.glb");
    fs::write(out.join(&record_file), record).map_err(|e| format!("{record_file}: {e}"))?;
    fs::write(out.join(&glb_file), compiled.to_glb()).map_err(|e| format!("{glb_file}: {e}"))?;
    let licenses: BTreeSet<&str> = compiled
        .flattened_files
        .iter()
        .map(|file| file.header.license.as_deref().unwrap_or_default())
        .collect();
    let mut entry = json!({ "record": record_file, "glb": glb_file, "licenses": licenses });
    match glyphs.part(&compiled.mesh, &compiled.studs) {
        Ok(glyph) => {
            let glyph_file = format!("{GLYPH_FOLDER}/{stem}.glyph");
            fs::write(out.join(&glyph_file), glyph.encode())
                .map_err(|e| format!("{glyph_file}: {e}"))?;
            entry["glyph"] = json!(glyph_file);
        }
        Err(issue) => entry["glyphIssue"] = json!(issue.to_string()),
    }
    let diagnostics = compiled.rolling_diagnostics();
    if !diagnostics.is_empty() {
        entry["rollingDiagnostics"] = json!(diagnostics);
    }
    Ok(entry)
}

struct Worker {
    listing: Vec<Value>,
    cached: Vec<(String, CachedPart)>,
    sources: HashMap<String, Value>,
    global: Vec<String>,
    reused: usize,
}

struct Shared<'a> {
    args: &'a Args,
    palette: Value,
    primitives: Value,
    parts: Vec<String>,
    previous: Option<Previous>,
    next: AtomicUsize,
    failed: AtomicBool,
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn cache_key(args: &Args, palette: &[u8], primitives: &[u8]) -> Result<String, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let binary = read(&executable)?;
    let colours = read(&args.ldconfig)?;
    let mut data = Vec::new();
    for bytes in [
        b"library-bake-parts-v1".as_slice(),
        binary.as_slice(),
        palette,
        primitives,
        colours.as_slice(),
    ] {
        data.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
        data.extend_from_slice(bytes);
    }
    Ok(cache::sha256(&data))
}

fn worker(shared: &Shared<'_>, index: usize) -> Result<Worker, String> {
    let args = shared.args;
    let directory = DirectoryLibrary::new(&args.ldraw)?;
    let library = TrackedLibrary::new(&directory, shared.previous.is_some());
    let stud_primitives = stud_primitives_from_table(&shared.primitives)?;
    let options = CompileOptions {
        lod: Lod::Standard,
        rolling_mode: rolling_mode_from_studs(&library, &stud_primitives),
        stud_primitives,
        unofficial_allowlist: strings(&shared.palette, "unofficialAllowlist")?,
        technic: TechnicPrimitives::from_table(&shared.primitives)?,
        ..CompileOptions::default()
    };
    let studs = compile_stud_meshes(
        &library,
        &options.stud_primitives,
        &options.unofficial_allowlist,
    )
    .map_err(|e| format!("stud primitives: {e}"))?;
    let glyphs = GlyphBaker::new(&studs, &args.colours);
    let global = library.take_reads();
    let reusable = shared
        .previous
        .as_ref()
        .filter(|previous| previous.global_matches(&library, &global));

    let mut result = Worker {
        listing: Vec::new(),
        cached: Vec::new(),
        sources: HashMap::new(),
        global: global.clone(),
        reused: 0,
    };
    let mut position = 0;
    while !shared.failed.load(Ordering::Relaxed) {
        let i = if args.threads.is_some() {
            shared.next.fetch_add(1, Ordering::Relaxed)
        } else {
            position += 1;
            position - 1
        };
        let Some(reference) = shared.parts.get(i) else {
            break;
        };
        let stem = reference.trim_end_matches(PART_EXTENSION);
        let restored =
            reusable.and_then(|previous| previous.reuse(&library, reference, stem, &args.out));
        let entry = if let Some(part) = restored {
            result.reused += 1;
            let entry = part.entry.clone();
            result.cached.push((reference.clone(), part));
            entry
        } else {
            let mut entry = bake_part(&library, reference, &options, &glyphs, &args.out, stem)?;
            entry["id"] = json!(format!("{PART_ID_PREFIX}{stem}"));
            entry["part"] = json!(reference);
            if shared.previous.is_some() {
                let deps = library.take_reads();
                let outputs = cache::record_outputs(&entry, &args.out)?;
                result.cached.push((
                    reference.clone(),
                    CachedPart {
                        entry: entry.clone(),
                        deps,
                        outputs,
                    },
                ));
            }
            entry
        };
        result.listing.push(entry);
    }
    if shared.previous.is_some() {
        for path in global
            .iter()
            .chain(result.cached.iter().flat_map(|(_, part)| part.deps.iter()))
        {
            if !result.sources.contains_key(path) {
                result
                    .sources
                    .insert(path.clone(), library.source_digest(path));
            }
        }
    }
    let file = match args.threads {
        Some(threads) => args.out.join(format!("shard-{index}-of-{threads}.json")),
        None => args
            .out
            .join(format!("shard-{}-of-{}.json", args.shard, args.shards)),
    };
    let text = serde_json::to_string(&result.listing).map_err(|e| e.to_string())?;
    fs::write(&file, text).map_err(|e| format!("{}: {e}", file.display()))?;
    Ok(result)
}

fn run(args: &Args) -> Result<usize, String> {
    let palette_bytes = read(&args.palette)?;
    let primitive_bytes = read(&args.primitives)?;
    let palette: Value = serde_json::from_slice(&palette_bytes)
        .map_err(|e| format!("{}: {e}", args.palette.display()))?;
    let primitives: Value = serde_json::from_slice(&primitive_bytes)
        .map_err(|e| format!("{}: {e}", args.primitives.display()))?;
    let mut parts = library_parts(&DirectoryLibrary::new(&args.ldraw)?);
    if args.threads.is_none() {
        parts = parts
            .into_iter()
            .enumerate()
            .filter(|(i, _)| i % args.shards == args.shard)
            .map(|(_, part)| part)
            .collect();
    }
    for folder in [RECORD_FOLDER, GLB_FOLDER, GLYPH_FOLDER] {
        fs::create_dir_all(args.out.join(folder)).map_err(|e| format!("{folder}: {e}"))?;
    }
    if args.shard == 0 {
        write_colours(&args.colours, &args.out)?;
    }
    let previous = match &args.cache {
        Some((manifest, root)) => {
            let key = cache_key(args, &palette_bytes, &primitive_bytes)?;
            Some(Previous::load(manifest, root, &key))
        }
        None => None,
    };
    if args.threads.is_some() {
        let mut estimator = Estimator {
            library: DirectoryLibrary::new(&args.ldraw)?,
            memo: HashMap::new(),
        };
        let mut ordered: Vec<(u64, String)> = parts
            .into_iter()
            .map(|part| {
                let cost = estimator.cost(&format!("parts/{part}"), 0);
                (cost, part)
            })
            .collect();
        ordered.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        parts = ordered.into_iter().map(|(_, part)| part).collect();
    }
    let shared = Shared {
        args,
        palette,
        primitives,
        parts,
        previous,
        next: AtomicUsize::new(0),
        failed: AtomicBool::new(false),
    };
    let mut workers = Vec::new();
    if let Some(threads) = args.threads {
        std::thread::scope(|scope| -> Result<(), String> {
            let mut handles = Vec::new();
            for index in 0..threads {
                let shared = &shared;
                let handle = std::thread::Builder::new()
                    .stack_size(WORKER_STACK)
                    .spawn_scoped(scope, move || {
                        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            worker(shared, index)
                        }))
                        .unwrap_or_else(|_| Err("library bake worker panicked".into()));
                        if result.is_err() {
                            shared.failed.store(true, Ordering::Relaxed);
                        }
                        result
                    })
                    .map_err(|e| e.to_string())?;
                handles.push(handle);
            }
            let mut error = None;
            for handle in handles {
                match handle.join() {
                    Ok(Ok(worker)) => workers.push(worker),
                    Ok(Err(e)) => {
                        error.get_or_insert(e);
                    }
                    Err(_) => {
                        error.get_or_insert("library bake worker panicked".into());
                    }
                }
            }
            error.map_or(Ok(()), Err)
        })?;
    } else {
        workers.push(worker(&shared, 0)?);
    }
    let count = workers.iter().map(|w| w.listing.len()).sum();
    if let Some(previous) = &shared.previous {
        let reused: usize = workers.iter().map(|w| w.reused).sum();
        eprintln!("library-bake: reused {reused} of {count} parts");
        let mut sources = BTreeMap::new();
        let mut cached = Vec::new();
        let mut global = Vec::new();
        for (i, worker) in workers.into_iter().enumerate() {
            if i == 0 {
                global = worker.global;
            }
            sources.extend(worker.sources);
            cached.extend(worker.cached);
        }
        cached.sort_by(|a, b| a.0.cmp(&b.0));
        cache::write_manifest(
            &args.out.join("part-cache"),
            &previous.key,
            &sources,
            &global,
            cached,
        )?;
    }
    Ok(count)
}

struct Estimator {
    library: DirectoryLibrary,
    memo: HashMap<String, u64>,
}

impl Estimator {
    fn cost(&mut self, path: &str, depth: usize) -> u64 {
        if let Some(&cost) = self.memo.get(path) {
            return cost;
        }
        if depth > 64 {
            return 0;
        }
        let Some(text) = brick_ldraw::Library::source(&self.library, path) else {
            return 0;
        };
        let mut cost = 0u64;
        let mut children = Vec::new();
        for line in text.lines() {
            match line.as_bytes().first() {
                Some(b'1') if line.as_bytes().get(1).is_some_and(u8::is_ascii_whitespace) => {
                    let reference = line
                        .split_whitespace()
                        .skip(14)
                        .collect::<Vec<_>>()
                        .join(" ");
                    if let Some(child) = brick_ldraw::library::resolve_reference(
                        &self.library,
                        Lod::Standard,
                        &reference,
                    ) {
                        children.push(child);
                    }
                }
                Some(b'2'..=b'5') => cost += 1,
                _ => {}
            }
        }
        for child in children {
            cost = cost.saturating_add(self.cost(&child, depth + 1));
        }
        self.memo.insert(path.to_owned(), cost);
        cost
    }
}

fn write_colours(colours: &ColourTable, out: &Path) -> Result<(), String> {
    let entries: Vec<Value> = colours
        .entries()
        .map(|(code, value)| json!({ "code": code, "rgb": value.hex(), "alpha": value.alpha }))
        .collect();
    let file = out.join(COLOURS_FILE);
    let text = serde_json::to_string(&entries).map_err(|e| e.to_string())?;
    fs::write(&file, text).map_err(|e| format!("{}: {e}", file.display()))
}

fn main() -> ExitCode {
    let result = parse_args().and_then(|args| run(&args));
    match result {
        Ok(parts) => {
            println!("{parts} parts");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("library-bake: {message}");
            ExitCode::FAILURE
        }
    }
}
