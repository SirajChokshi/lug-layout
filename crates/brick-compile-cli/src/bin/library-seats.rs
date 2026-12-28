use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::process::ExitCode;
use std::thread;

use brick_compile::bake::ModelBaker;
use brick_compile::compile::stud_primitives_from_table;
use brick_compile_cli::library_records::LibraryRecords;
use brick_compile_cli::{library_parts, read_json, strings, DirectoryLibrary, PART_EXTENSION};
use brick_layout::Gender;
use brick_ldraw::colors::{parse_ldconfig, ColourTable};
use brick_ldraw::model::{bake_model_with, BakeOptions};
use brick_solid::cover::CoverShard;
use brick_solid::lattice::{AxisPose, LatticeReceptor};
use serde_json::json;

const COLOUR: u32 = 4;
const PARTS_A_BAKER: usize = 256;

struct Args {
    ldraw: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    ldconfig: PathBuf,
    geometry: PathBuf,
    connectors: PathBuf,
    out: PathBuf,
    selected: Option<PathBuf>,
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
        palette: take("--palette")?,
        primitives: take("--primitives")?,
        ldconfig: take("--ldconfig")?,
        geometry: take("--geometry")?,
        connectors: take("--connectors")?,
        out: take("--out")?,
        selected: argv
            .iter()
            .any(|a| a == "--parts")
            .then(|| take("--parts"))
            .transpose()?,
    })
}

fn receptors(records: &LibraryRecords, part: &str) -> Result<Vec<LatticeReceptor>, String> {
    Ok(records
        .faces(part)?
        .on_axis
        .into_iter()
        .filter(|face| face.gender == Gender::Female)
        .filter_map(|face| {
            Some(LatticeReceptor {
                pose: AxisPose::of_face(face.origin, face.axis.code())?,
                shape: face.shape,
            })
        })
        .collect())
}

struct Inputs {
    stud_primitives: Vec<String>,
    unofficial_allowlist: Vec<String>,
    colours: ColourTable,
    table_depth: f64,
}

fn stands(
    baker: &mut ModelBaker<'_, DirectoryLibrary>,
    records: &LibraryRecords,
    part: &str,
) -> Result<bool, String> {
    let source = format!("1 {COLOUR} 0 0 0 1 0 0 0 1 0 0 0 1 {part}.dat\n");
    let Ok(model) = bake_model_with(
        &source,
        BakeOptions {
            omr_authoring_identification: true,
            ..BakeOptions::default()
        },
    ) else {
        return Ok(false);
    };
    let mut shapes = Vec::with_capacity(model.instances.len());
    for instance in &model.instances {
        let Ok(shape) = baker.lattice_shape(&instance.part) else {
            return Ok(false);
        };
        let id = instance.part.trim_end_matches(".dat").to_lowercase();
        shapes.push(shape.with_receptors(receptors(records, &id)?));
    }
    let drawn: Vec<&_> = shapes.iter().collect();
    let Ok(seated) = baker.seated(&model.instances, &drawn) else {
        return Ok(false);
    };
    let Ok(lattice) = seated.seating.lattice.as_ref() else {
        return Ok(false);
    };
    let cover = baker.cover_resting_on(
        &seated.instances,
        &drawn,
        Some(lattice),
        None,
        CoverShard::WHOLE,
    );
    Ok(cover.is_ok_and(|cover| cover.cells.is_some()))
}

fn shard(
    args: &Args,
    inputs: &Inputs,
    records: &LibraryRecords,
    parts: &[&str],
) -> Result<Vec<String>, String> {
    let library = DirectoryLibrary::new(&args.ldraw)?;
    let mut refused = Vec::new();
    for batch in parts.chunks(PARTS_A_BAKER) {
        let mut baker = ModelBaker::new(
            &library,
            inputs.stud_primitives.clone(),
            inputs.unofficial_allowlist.clone(),
            inputs.colours.clone(),
            inputs.table_depth,
        )
        .map_err(|e| e.to_string())?;
        for part in batch {
            if !stands(&mut baker, records, part)? {
                refused.push((*part).to_string());
            }
        }
    }
    Ok(refused)
}

fn run(args: &Args) -> Result<usize, String> {
    let palette = read_json(&args.palette)?;
    let geometry = read_json(&args.geometry)?;
    let ldconfig = fs::read_to_string(&args.ldconfig)
        .map_err(|e| format!("{}: {e}", args.ldconfig.display()))?;
    let inputs = Inputs {
        stud_primitives: stud_primitives_from_table(&read_json(&args.primitives)?)?,
        unofficial_allowlist: strings(&palette, "unofficialAllowlist")?,
        colours: ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig)),
        table_depth: geometry["tablePlane"]["depthBelowTopLdu"]
            .as_f64()
            .ok_or("geometry.tablePlane.depthBelowTopLdu must be a number")?,
    };
    let library = DirectoryLibrary::new(&args.ldraw)?;
    let all: Vec<String> = library_parts(&library)
        .iter()
        .map(|reference| reference.trim_end_matches(PART_EXTENSION).to_lowercase())
        .collect();
    let selected: Option<HashSet<String>> = match &args.selected {
        Some(path) => Some(
            serde_json::from_value(read_json(path)?)
                .map_err(|e| format!("{}: {e}", path.display()))?,
        ),
        None => None,
    };
    let ids: Vec<&str> = all
        .iter()
        .map(String::as_str)
        .filter(|id| selected.as_ref().is_none_or(|set| set.contains(*id)))
        .collect();
    let records = LibraryRecords::open(&args.connectors)?;
    let threads = thread::available_parallelism().map_or(1, usize::from);
    let mut per: HashMap<usize, Vec<&str>> = HashMap::new();
    for (i, id) in ids.iter().enumerate() {
        per.entry(i % threads).or_default().push(id);
    }
    if ids.is_empty() && !all.is_empty() {
        let library = DirectoryLibrary::new(&args.ldraw)?;
        ModelBaker::new(
            &library,
            inputs.stud_primitives.clone(),
            inputs.unofficial_allowlist.clone(),
            inputs.colours.clone(),
            inputs.table_depth,
        )
        .map_err(|e| e.to_string())?;
    }
    let (args, inputs, records) = (args, &inputs, &records);
    let mut refused: Vec<String> = thread::scope(|scope| {
        let workers: Vec<_> = per
            .values()
            .map(|parts| scope.spawn(move || shard(args, inputs, records, parts)))
            .collect();
        workers
            .into_iter()
            .map(|worker| {
                worker
                    .join()
                    .map_err(|_| "a library-seats worker panicked".to_string())?
            })
            .collect::<Result<Vec<_>, String>>()
            .map(|all| all.concat())
    })?;
    refused.sort();
    let count = refused.len();
    let listing = json!({
        "rule": "a library part is listed when the editor can't seat it on its own: baked alone from the pinned library with its library connector faces, it gets no stud lattice or no table cells",
        "unplaceable": refused,
    });
    let text = serde_json::to_string_pretty(&listing).map_err(|e| e.to_string())?;
    fs::write(&args.out, format!("{text}\n"))
        .map_err(|e| format!("{}: {e}", args.out.display()))?;
    Ok(count)
}

fn main() -> ExitCode {
    match parse_args().and_then(|args| run(&args)) {
        Ok(count) => {
            println!("library-seats: {count} library parts can't be placed on their own");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("library-seats: {message}");
            ExitCode::FAILURE
        }
    }
}
