use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;

use brick_compile::compile::stud_primitives_from_table;
use brick_compile_cli::shipped::{
    acknowledged_not_drawn, collect, palette_model, read_errata, third_party_parts, FsLibrary,
    ThirdPartyInputs,
};
use brick_compile_cli::{
    read_json, read_section_vocabulary, stem, verified_patch_paths, Flags, LazyLibrary,
};
use brick_extract::{
    ConnectorExtractor, GeometryCopy, InferredFeatures, PrimitiveConnectors, PrimitiveTable,
    ShadowPatches, ShadowSnaps,
};
use brick_ldraw::flatten::Flattener;
use brick_ldraw::library::resolve_reference;
use brick_ldraw::model::bake_model_with;
use brick_ldraw::Lod;
use brick_math::exact::Exact;
use brick_solid::lattice::lattice_receptors;
use brick_solid::table::{table_depth, table_footing, TableFooting};
use serde_json::{json, Value};

const LDRAW_NAMESPACE: &str = "ldraw";
const PATCH_MANIFEST: &str = "manifest.json";
const DERIVATION: &str = "h = (lowest upright stud layer at whole-LDU x and z − underside) mod 8 LDU, read from the exact LDraw decimals of every part the bundle ships. A part counts when it can stand only on the table: no receptor from any connector tier sits at its underside, the faces lying at its underside cover the plan of every face it draws (compared exactly), and h ≠ 0. A part with h = 0 lands on the plate lattice with its underside on it, so it never needs the table. Every counted part must share one h, which is the depth; any disagreement fails the pipeline.";

struct Args {
    ldraw: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    inferred: PathBuf,
    vocabulary: PathBuf,
    shadow: PathBuf,
    patches: PathBuf,
    omr: PathBuf,
    omr_errata: PathBuf,
    fixtures: PathBuf,
    third_party: PathBuf,
    third_party_root: PathBuf,
    track_catalog: PathBuf,
    out: PathBuf,
}

fn parse_args() -> Result<Args, String> {
    let flags = Flags::read()?;
    Ok(Args {
        ldraw: flags.path("--ldraw")?,
        palette: flags.path("--palette")?,
        primitives: flags.path("--primitives")?,
        inferred: flags.path("--inferred")?,
        vocabulary: flags.path("--vocabulary")?,
        shadow: flags.path("--shadow")?,
        patches: flags.path("--patches")?,
        omr: flags.path("--omr")?,
        omr_errata: flags.path("--omr-errata")?,
        fixtures: flags.path("--fixtures")?,
        third_party: flags.path("--third-party")?,
        third_party_root: flags.path("--third-party-root")?,
        track_catalog: flags.path("--track-catalog")?,
        out: flags.path("--out")?,
    })
}

fn model_parts(
    args: &Args,
    palette: &Value,
    shipped: &mut BTreeMap<String, String>,
) -> Result<(), String> {
    let errata = read_errata(&args.omr_errata)?;
    for entry in palette["models"].as_array().cloned().unwrap_or_default() {
        let model = palette_model(&entry, &args.omr, &args.fixtures, &errata)?;
        let file = model.file;
        let baked =
            bake_model_with(&model.text, model.options).map_err(|e| format!("{file}: {e}"))?;
        let acknowledged = acknowledged_not_drawn(&entry, file)?;
        for instance in &baked.instances {
            let drawn = instance
                .inline
                .as_ref()
                .is_none_or(|inline| !acknowledged.contains_key(inline));
            if drawn {
                shipped.insert(
                    format!("{LDRAW_NAMESPACE}:{}", stem(&instance.part)),
                    instance.part.clone(),
                );
            }
        }
    }
    Ok(())
}

fn exactly_representable(depth: &Exact) -> Option<f64> {
    let value = depth.to_f64();
    (Exact::from_f64(value) == *depth).then_some(value)
}

fn run(args: &Args) -> Result<Value, String> {
    let mut files = HashMap::new();
    collect(&args.ldraw, &args.ldraw, &mut files).map_err(|e| e.to_string())?;
    let third_party = third_party_parts(
        ThirdPartyInputs {
            config: &args.third_party,
            root: &args.third_party_root,
            catalog: &args.track_catalog,
        },
        &mut files,
    )?;
    let library = FsLibrary { files };
    let palette = read_json(&args.palette)?;
    let primitive_table = read_json(&args.primitives)?;
    let stud_primitives = stud_primitives_from_table(&primitive_table)?;
    let inferred = read_json(&args.inferred)?;
    let probe_part = inferred["cavityProbe"].as_str().ok_or(format!(
        "{}: cavityProbe must be a part path",
        args.inferred.display()
    ))?;
    let shadow = LazyLibrary::new(args.shadow.clone());
    let patch_files = LazyLibrary::new(args.patches.clone());
    let patch_manifest = read_json(&args.patches.join(PATCH_MANIFEST))?;
    let verified = verified_patch_paths(&patch_manifest);
    let copies = GeometryCopy::of_manifest(&patch_manifest);
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patch_files,
            verified: &verified,
            copies: &copies,
        }),
        PrimitiveConnectors::new(&library, PrimitiveTable::from_json(&primitive_table)?),
        InferredFeatures::new(
            &library,
            read_section_vocabulary(&args.vocabulary)?,
            probe_part,
        )?,
    );

    let mut shipped: BTreeMap<String, String> = BTreeMap::new();
    for entry in palette["parts"]
        .as_array()
        .ok_or("palette.parts must be an array")?
    {
        let id = entry["id"].as_str().ok_or("part id must be a string")?;
        shipped.insert(format!("{LDRAW_NAMESPACE}:{id}"), format!("{id}.dat"));
    }
    model_parts(args, &palette, &mut shipped)?;
    for part in &third_party.parts {
        shipped.insert(
            format!("{}:{}", part.namespace, part.name),
            format!("{}.dat", part.name),
        );
    }

    let mut footings: Vec<(String, TableFooting)> = Vec::with_capacity(shipped.len());
    for (id, reference) in &shipped {
        let path = resolve_reference(&library, Lod::Standard, reference)
            .ok_or(format!("{id}: {reference} is not in the library"))?;
        let flattened = Flattener::new(&library, Lod::Standard, &stud_primitives)
            .exact_geometry_and_stud_origins()
            .flatten(&path)
            .map_err(|e| format!("{id}: {e:?}"))?;
        let receptors = lattice_receptors(&extractor.extract(&path));
        let footing = table_footing(&flattened, &receptors).map_err(|e| format!("{id}: {e}"))?;
        footings.push((id.clone(), footing));
    }
    let mut tally: BTreeMap<&str, usize> = BTreeMap::new();
    for (_, footing) in &footings {
        *tally
            .entry(match footing {
                TableFooting::NoUprightStuds => "no upright studs",
                TableFooting::StandsOnReceptors => "stand on receptors",
                TableFooting::OnPlateLattice => "on the plate lattice (h = 0)",
                TableFooting::PartlyFlat { .. } => "underside not covering the plan",
                TableFooting::TableOnly { .. } => "stand only on the table",
            })
            .or_default() += 1;
    }
    let tally: Vec<String> = tally
        .iter()
        .map(|(what, count)| format!("{count} {what}"))
        .collect();
    eprintln!(
        "table-plane: {} shipped parts: {}",
        footings.len(),
        tally.join(", ")
    );
    let derived = table_depth(footings.iter().map(|(id, footing)| (id.as_str(), footing)))
        .map_err(|e| e.to_string())?;
    let depth = exactly_representable(&derived.depth).ok_or(format!(
        "the table depth {} LDU has no exact binary value",
        derived.depth.canonical()
    ))?;
    Ok(json!({
        "depthBelowTopLdu": depth,
        "derivation": DERIVATION,
        "parts": derived.parts,
    }))
}

fn main() -> ExitCode {
    let result = parse_args().and_then(|args| {
        let derived = run(&args)?;
        let text = serde_json::to_string_pretty(&derived).map_err(|e| e.to_string())?;
        fs::write(&args.out, format!("{text}\n"))
            .map_err(|e| format!("{}: {e}", args.out.display()))
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("table-plane: {message}");
            ExitCode::FAILURE
        }
    }
}
