use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::thread;

use brick_compile::bake::ModelBaker;
use brick_compile::compile::stud_primitives_from_table;
use brick_compile_cli::{library_parts, read_json, strings, DirectoryLibrary, PART_EXTENSION};
use brick_connect::{constants, FaceSection, SnapShape};
use brick_ldraw::colors::{parse_ldconfig, ColourTable};
use brick_ldraw::model::{bake_model_with, BakeOptions};
use brick_solid::cover::CoverShard;
use brick_solid::lattice::{AxisPose, LatticeReceptor};
use serde_json::{json, Value};

const PACKAGES: [&str; 2] = ["connectivity", "connectors"];
const PART_ID_PREFIX: &str = "ldraw:";
const FEMALE: i64 = constants::gender::FEMALE as i64;
const AXIS_FREE: i64 = constants::free::AXIS;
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

struct Records {
    root: PathBuf,
    indexes: Vec<Value>,
}

impl Records {
    fn open(root: &Path) -> Result<Records, String> {
        let index = read_json(&root.join("library-connectors.json"))?;
        let indexes = PACKAGES
            .iter()
            .map(|package| {
                let file = index[*package]["file"]
                    .as_str()
                    .ok_or(format!("library-connectors.json names no {package} index"))?;
                read_json(&root.join(file))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Records {
            root: root.to_path_buf(),
            indexes,
        })
    }

    fn receptors(&self, part: &str) -> Result<Vec<LatticeReceptor>, String> {
        let id = format!("{PART_ID_PREFIX}{part}");
        let mut out = Vec::new();
        for index in &self.indexes {
            let Some(file) = index["parts"][&id]["file"].as_str() else {
                continue;
            };
            let record = read_json(&self.root.join(file))?;
            face_receptors(&record["faces"], &mut out);
        }
        Ok(out)
    }
}

fn int(value: &Value) -> i64 {
    value.as_i64().unwrap_or(0)
}

fn face_receptors(faces: &Value, out: &mut Vec<LatticeReceptor>) {
    let Some(axes) = faces["axis"].as_array() else {
        return;
    };
    for (k, axis) in axes.iter().enumerate() {
        if int(&faces["gender"][k]) != FEMALE || int(axis) == AXIS_FREE {
            continue;
        }
        let origin = [0, 1, 2].map(|i| int(&faces["origin"][k * 3 + i]) as i32);
        let Some(pose) = AxisPose::of_face(origin, int(axis) as u8) else {
            continue;
        };
        let from = int(&faces["sectionStart"][k]) as usize;
        let count = int(&faces["sectionCount"][k]) as usize;
        let sections: Vec<FaceSection> = (from..from + count)
            .map(|s| FaceSection {
                code: int(&faces["sectionCode"][s]) as u8,
                size: faces["sectionSize"][s].as_f64().unwrap_or(0.0),
                length: faces["sectionLength"][s].as_f64().unwrap_or(0.0),
            })
            .collect();
        let group = faces["group"][k].as_str().filter(|g| !g.is_empty());
        let caps = int(&faces["caps"][k]) as u8;
        let slide = faces["slide"][k].as_bool().unwrap_or(false);
        if let Ok(shape) = SnapShape::new(caps, slide, group, &sections) {
            out.push(LatticeReceptor { pose, shape });
        }
    }
}

struct Inputs {
    stud_primitives: Vec<String>,
    unofficial_allowlist: Vec<String>,
    colours: ColourTable,
    table_depth: f64,
}

fn stands(
    baker: &mut ModelBaker<'_, DirectoryLibrary>,
    records: &Records,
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
        shapes.push(shape.with_receptors(records.receptors(&id)?));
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
    records: &Records,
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
    let records = Records::open(&args.connectors)?;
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
