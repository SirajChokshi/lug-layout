use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_compile_cli::{
    library_parts, read_json, read_section_vocabulary, verified_patch_paths, DirectoryLibrary,
    Flags, LazyLibrary, PART_EXTENSION, PART_FOLDER,
};
use brick_extract::{
    is_connectivity, published_faces, record_json, source_code, ConnectorExtractor, Extraction,
    GeometryCopy, InferredFeatures, PartRecords, PrimitiveConnectors, PrimitiveTable,
    ShadowPatches, ShadowSnaps, TierRecord, CONNECTIVITY_LICENSE,
};
use brick_ldraw::ldraw::parse;
use brick_ldraw::Library;
use serde_json::{json, Value};

const PATCH_MANIFEST: &str = "manifest.json";
const PART_ID_PREFIX: &str = "ldraw:";
const PACKAGES: [&str; 2] = ["connectivity", "connectors"];

struct Args {
    ldraw: PathBuf,
    shadow: PathBuf,
    patches: PathBuf,
    primitives: PathBuf,
    inferred: PathBuf,
    vocabulary: PathBuf,
    out: PathBuf,
    shard: usize,
    shards: usize,
}

fn parse_args() -> Result<Args, String> {
    let flags = Flags::read()?;
    let (shard, shards) = flags.shard()?;
    Ok(Args {
        ldraw: flags.path("--ldraw")?,
        shadow: flags.path("--shadow")?,
        patches: flags.path("--patches")?,
        primitives: flags.path("--primitives")?,
        inferred: flags.path("--inferred")?,
        vocabulary: flags.path("--vocabulary")?,
        out: flags.path("--out")?,
        shard,
        shards,
    })
}

fn write_record(
    out: &Path,
    package: &str,
    stem: &str,
    part: &str,
    license: &str,
    record: &TierRecord,
) -> Result<Option<String>, String> {
    if record.is_empty() {
        return Ok(None);
    }
    let file = format!("{package}/{stem}.json");
    let text =
        serde_json::to_string(&record_json(part, license, record)).map_err(|e| e.to_string())?;
    fs::write(out.join(&file), text).map_err(|e| format!("{file}: {e}"))?;
    Ok(Some(file))
}

fn faces_of_several_pieces(extraction: &Extraction) -> Vec<Value> {
    let mut next = [0usize; 2];
    let mut found = Vec::new();
    for published in published_faces(extraction) {
        let package = usize::from(!is_connectivity(published.face.source));
        if published.pieces.len() > 1 {
            found.push(json!({
                "package": PACKAGES[package],
                "face": next[package],
                "source": source_code(published.face.source),
                "pieces": published.pieces,
            }));
        }
        next[package] += 1;
    }
    found
}

fn run(args: &Args) -> Result<usize, String> {
    let library = LazyLibrary::new(args.ldraw.clone());
    let shadow = LazyLibrary::new(args.shadow.clone());
    let patch_files = LazyLibrary::new(args.patches.clone());
    let patch_manifest = read_json(&args.patches.join(PATCH_MANIFEST))?;
    let verified = verified_patch_paths(&patch_manifest);
    let copies = GeometryCopy::of_manifest(&patch_manifest);
    let inferred = read_json(&args.inferred)?;
    let probe_part = inferred["cavityProbe"].as_str().ok_or(format!(
        "{}: cavityProbe must be a part path",
        args.inferred.display()
    ))?;
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patch_files,
            verified: &verified,
            copies: &copies,
        }),
        PrimitiveConnectors::new(
            &library,
            PrimitiveTable::from_json(&read_json(&args.primitives)?)?,
        ),
        InferredFeatures::new(
            &library,
            read_section_vocabulary(&args.vocabulary)?,
            probe_part,
        )?,
    );
    for package in PACKAGES {
        fs::create_dir_all(args.out.join(package)).map_err(|e| e.to_string())?;
    }
    let parts = library_parts(&DirectoryLibrary::new(&args.ldraw)?);
    let mut summary = String::new();
    let mut written = 0;
    for name in parts
        .iter()
        .enumerate()
        .filter(|(index, _)| index % args.shards == args.shard)
        .map(|(_, name)| name)
    {
        let path = format!("{PART_FOLDER}/{name}");
        let stem = name.trim_end_matches(PART_EXTENSION);
        let part = format!("{PART_ID_PREFIX}{stem}");
        let license = library
            .source(&path)
            .and_then(|source| parse(source).header.license)
            .unwrap_or_default();
        let extraction = extractor.extract(&path);
        let records = PartRecords::of(&extraction);
        let connectivity = write_record(
            &args.out,
            "connectivity",
            stem,
            &part,
            CONNECTIVITY_LICENSE,
            &records.connectivity,
        )?;
        let connectors = write_record(
            &args.out,
            "connectors",
            stem,
            &part,
            &license,
            &records.connectors,
        )?;
        let line = json!({
            "part": part,
            "path": path,
            "license": license,
            "connectivity": connectivity,
            "connectors": connectors,
            "severalPieces": faces_of_several_pieces(&extraction),
        });
        summary.push_str(&line.to_string());
        summary.push('\n');
        written += 1;
    }
    let listing = args
        .out
        .join(format!("parts-{}-of-{}.jsonl", args.shard, args.shards));
    fs::write(&listing, summary).map_err(|e| format!("{}: {e}", listing.display()))?;
    Ok(written)
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(written) => {
            eprintln!("library-connectors: {written} parts");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("library-connectors: {message}");
            ExitCode::FAILURE
        }
    }
}
