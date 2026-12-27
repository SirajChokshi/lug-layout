use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_compile_cli::layout_inputs::record_faces;
use brick_compile_cli::{read_json, read_section_vocabulary, verified_patch_paths, LazyLibrary};
use brick_extract::{
    record_json, ConnectorExtractor, GeometryCopy, InferredFeatures, PartRecords,
    PrimitiveConnectors, PrimitiveTable, ShadowPatches, ShadowSnaps, TierRecord,
    CONNECTIVITY_LICENSE,
};
use brick_layout::RecordFace;
use brick_ldraw::ldraw::parse;
use brick_ldraw::model::{bake_model_with, BakeOptions};
use brick_ldraw::Library;
use serde_json::{json, Value};

const PATCH_MANIFEST: &str = "manifest.json";
const PART_FOLDER: &str = "parts/";
const PART_EXTENSION: &str = ".dat";
const PART_ID_PREFIX: &str = "ldraw:";
const BUNDLE_INDEXES: [&str; 2] = ["connectivity", "connectors"];

struct Args {
    ldraw: PathBuf,
    shadow: PathBuf,
    patches: PathBuf,
    primitives: PathBuf,
    inferred: PathBuf,
    vocabulary: PathBuf,
    bundle: PathBuf,
    models: Vec<PathBuf>,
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
    let models = argv
        .iter()
        .enumerate()
        .filter(|(_, flag)| *flag == "--model")
        .filter_map(|(i, _)| argv.get(i + 1))
        .map(PathBuf::from)
        .collect();
    Ok(Args {
        ldraw: take("--ldraw")?,
        shadow: take("--shadow")?,
        patches: take("--patches")?,
        primitives: take("--primitives")?,
        inferred: take("--inferred")?,
        vocabulary: take("--vocabulary")?,
        bundle: take("--bundle")?,
        models,
        out: take("--out")?,
    })
}

fn bundle_parts(bundle: &Path) -> Result<BTreeSet<String>, String> {
    let manifest = read_json(&bundle.join("manifest.json"))?;
    let mut parts = BTreeSet::new();
    for index in BUNDLE_INDEXES {
        let file = manifest[index]["file"]
            .as_str()
            .ok_or(format!("the bundle manifest names no {index} index"))?;
        let listed = read_json(&bundle.join(file))?;
        let entries = listed["parts"]
            .as_object()
            .ok_or(format!("{file} lists no parts"))?;
        parts.extend(
            entries
                .iter()
                .filter(|(part, entry)| !entry.is_null() && part.starts_with(PART_ID_PREFIX))
                .map(|(part, _)| part.clone()),
        );
    }
    Ok(parts)
}

fn model_parts(model: &Path) -> Result<BTreeSet<String>, String> {
    let source = fs::read_to_string(model).map_err(|e| format!("{}: {e}", model.display()))?;
    let baked = bake_model_with(
        &source,
        BakeOptions {
            flexible_donors: Some(brick_compile_cli::flexible_donors()),
            ..BakeOptions::default()
        },
    )
    .map_err(|e| format!("{}: {e:?}", model.display()))?;
    Ok(baked
        .instances
        .iter()
        .map(|instance| {
            let name = instance.part.to_lowercase();
            format!("{PART_ID_PREFIX}{}", name.trim_end_matches(PART_EXTENSION))
        })
        .collect())
}

fn face_json(face: &RecordFace) -> Value {
    json!([
        face.connector.0,
        face.gender.code(),
        face.axis.code(),
        face.origin,
        face.shape.caps(),
        face.shape.slides(),
        face.shape.group().unwrap_or_default(),
        face.shape
            .sections()
            .map(|section| json!([section.code, section.size, section.length]))
            .collect::<Vec<_>>(),
    ])
}

fn tier_line(
    part: &str,
    origin: &str,
    package: &str,
    license: &str,
    record: &TierRecord,
) -> Result<Value, String> {
    let faces =
        record_faces(&record.faces).map_err(|error| format!("{part} {package}: {error}"))?;
    Ok(json!({
        "part": part,
        "origin": origin,
        "package": package,
        "record": record_json(part, license, record),
        "faces": faces.iter().map(face_json).collect::<Vec<_>>(),
    }))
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
    let mut parts: Vec<(String, &str)> = bundle_parts(&args.bundle)?
        .into_iter()
        .map(|part| (part, "bundle"))
        .collect();
    for model in &args.models {
        parts.extend(model_parts(model)?.into_iter().map(|part| (part, "model")));
    }
    let mut lines = Vec::new();
    for (part, origin) in &parts {
        let path = format!(
            "{PART_FOLDER}{}{PART_EXTENSION}",
            part.trim_start_matches(PART_ID_PREFIX)
        );
        let license = library
            .source(&path)
            .and_then(|source| parse(source).header.license)
            .unwrap_or_default();
        let records = PartRecords::of(&extractor.extract(&path));
        for (package, license, record) in [
            ("connectivity", CONNECTIVITY_LICENSE, &records.connectivity),
            ("connectors", license.as_str(), &records.connectors),
        ] {
            if !record.is_empty() {
                lines.push(tier_line(part, origin, package, license, record)?);
            }
        }
    }
    let count = lines.len();
    let text = serde_json::to_string(&json!({ "records": lines })).map_err(|e| e.to_string())?;
    fs::write(&args.out, text).map_err(|e| format!("{}: {e}", args.out.display()))?;
    Ok(count)
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(count) => {
            println!("part faces for {count} records");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("part-faces: {message}");
            ExitCode::FAILURE
        }
    }
}
