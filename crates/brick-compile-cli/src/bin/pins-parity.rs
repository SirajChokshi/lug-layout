use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_compile_cli::layout_inputs::{model_faces, model_parts, part_faces, record_faces};
use brick_connect::MatingFace;
use brick_layout::{
    Held, HeldPart, LatticePose, LayoutPlugins, PartKey, PlacementId, Probes, Proposals,
    QuarterTurn, RecordFace, Region, Shape, World,
};
use brick_math::units::{NEAR_MARGIN_SIXTEENTHS, STUD_LDU};
use serde_json::{json, Value};

const CUSTOM: &str = "packages/import/test-data/technic-bricks-and-loose-pins.ldr";
const OFFICIAL: &str = "packages/test-fixtures/mils/my-mils-straight.ldr";
const SIDEWAYS_LOWER: &str = "0 Lower\n1 4 0 -10 10 1 0 0 0 0 1 0 -1 0 3701.dat\n";
const SIDEWAYS_UPPER: &str = "0 Upper\n1 4 0 -14 10 1 0 0 0 0 1 0 -1 0 3701.dat\n";
const PLACED: u32 = 1;
const HELD: u32 = 2;
const COUNT_REACH_STUDS: i32 = 3;

struct Case {
    name: &'static str,
    models: Vec<(&'static str, String)>,
    skip: &'static [&'static str],
    extra: &'static [&'static str],
    placed: Vec<(u32, &'static str, LatticePose)>,
    held: Option<(u32, &'static str, LatticePose)>,
}

fn upright(x: i32, z: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(x, z, y_plates, QuarterTurn::R0)
}

fn turned(turn: QuarterTurn, x: i32, z: i32) -> LatticePose {
    let (tx, tz) = turn.rotate(x, z);
    LatticePose::new(tx, tz, 0, turn)
}

fn pair(model: &'static str, held: LatticePose) -> Vec<(u32, &'static str, LatticePose)> {
    vec![(PLACED, model, upright(0, 0, 0)), (HELD, model, held)]
}

fn cases(root: &Path) -> Result<Vec<Case>, String> {
    let read = |path: &str| {
        fs::read_to_string(root.join(path)).map_err(|error| format!("{path}: {error}"))
    };
    let custom = read(CUSTOM)?;
    let official = read(OFFICIAL)?;
    let models = |name: &'static str, source: &String| vec![(name, source.clone())];
    Ok(vec![
        Case {
            name: "custom module beside its copy",
            models: models("custom", &custom),
            skip: &[],
            extra: &[],
            placed: pair("custom", upright(0, 80, 0)),
            held: None,
        },
        Case {
            name: "custom pair, both turned a quarter",
            models: models("custom", &custom),
            skip: &[],
            extra: &[],
            placed: vec![
                (PLACED, "custom", turned(QuarterTurn::R90, 0, 0)),
                (HELD, "custom", turned(QuarterTurn::R90, 0, 80)),
            ],
            held: None,
        },
        Case {
            name: "custom pair with only 3673 loaded",
            models: models("custom", &custom),
            skip: &["2780.dat"],
            extra: &[],
            placed: pair("custom", upright(0, 80, 0)),
            held: None,
        },
        Case {
            name: "custom pair with no pin loaded",
            models: models("custom", &custom),
            skip: &["2780.dat", "3673.dat"],
            extra: &[],
            placed: pair("custom", upright(0, 80, 0)),
            held: None,
        },
        Case {
            name: "official MILS module behind its copy",
            models: models("official", &official),
            skip: &[],
            extra: &[],
            placed: pair("official", upright(0, 640, 0)),
            held: None,
        },
        Case {
            name: "official MILS module beside its copy",
            models: models("official", &official),
            skip: &[],
            extra: &[],
            placed: pair("official", upright(640, 0, 0)),
            held: None,
        },
        Case {
            name: "synthetic pair across vertical holes",
            models: vec![
                ("lower", SIDEWAYS_LOWER.to_string()),
                ("upper", SIDEWAYS_UPPER.to_string()),
            ],
            skip: &[],
            extra: &["2780.dat"],
            placed: vec![
                (PLACED, "lower", upright(0, 0, 0)),
                (HELD, "upper", upright(0, 0, 2)),
            ],
            held: None,
        },
        Case {
            name: "custom module held beside its copy",
            models: models("custom", &custom),
            skip: &[],
            extra: &[],
            placed: vec![(PLACED, "custom", upright(0, 0, 0))],
            held: Some((HELD, "custom", upright(0, 80, 0))),
        },
        Case {
            name: "custom module held, both turned a quarter",
            models: models("custom", &custom),
            skip: &[],
            extra: &[],
            placed: vec![(PLACED, "custom", turned(QuarterTurn::R90, 0, 0))],
            held: Some((HELD, "custom", turned(QuarterTurn::R90, 0, 80))),
        },
        Case {
            name: "custom module moved while still placed",
            models: models("custom", &custom),
            skip: &[],
            extra: &[],
            placed: vec![
                (PLACED, "custom", upright(0, 0, 0)),
                (HELD, "custom", upright(0, -80, 0)),
            ],
            held: Some((HELD, "custom", upright(0, 80, 0))),
        },
        Case {
            name: "official MILS module held behind its copy",
            models: models("official", &official),
            skip: &[],
            extra: &[],
            placed: vec![(PLACED, "official", upright(0, 0, 0))],
            held: Some((HELD, "official", upright(0, 640, 0))),
        },
        Case {
            name: "official MILS module held beside its copy",
            models: models("official", &official),
            skip: &[],
            extra: &[],
            placed: vec![(PLACED, "official", upright(0, 0, 0))],
            held: Some((HELD, "official", upright(640, 0, 0))),
        },
        Case {
            name: "synthetic module held above vertical holes",
            models: vec![
                ("lower", SIDEWAYS_LOWER.to_string()),
                ("upper", SIDEWAYS_UPPER.to_string()),
            ],
            skip: &[],
            extra: &["2780.dat"],
            placed: vec![(PLACED, "lower", upright(0, 0, 0))],
            held: Some((HELD, "upper", upright(0, 0, 2))),
        },
    ])
}

fn near(faces: &[MatingFace], pose: LatticePose) -> Result<Region, String> {
    let mut min = [i32::MAX; 3];
    let mut max = [i32::MIN; 3];
    for [x, y, z] in faces.iter().filter_map(|face| face.sixteenths) {
        let (px, py, pz) = pose
            .place((x, y, z))
            .ok_or_else(|| format!("a face at {pose:?} is past the layout module's reach"))?;
        for (k, at) in [px, py, pz].into_iter().enumerate() {
            min[k] = min[k].min(at - NEAR_MARGIN_SIXTEENTHS);
            max[k] = max[k].max(at + NEAR_MARGIN_SIXTEENTHS);
        }
    }
    Ok(Region { min, max })
}

fn union(a: Region, b: Region) -> Region {
    Region {
        min: [0, 1, 2].map(|k| a.min[k].min(b.min[k])),
        max: [0, 1, 2].map(|k| a.max[k].max(b.max[k])),
    }
}

fn joins_named(proposals: &Proposals) -> usize {
    let mut joins: Vec<_> = proposals.completions.iter().map(|c| c.joins).collect();
    joins.sort();
    joins.dedup();
    joins.len()
}

fn out_words(proposals: &Proposals) -> Vec<u32> {
    let mut out = vec![
        proposals.completions.len() as u32,
        proposals.unmet.len() as u32,
    ];
    for completion in &proposals.completions {
        let [ox, oy, oz] = completion.frame.offset;
        let [first, second] = completion.joins;
        out.extend_from_slice(&[
            completion.part.0 as u32,
            (completion.part.0 >> 32) as u32,
            completion.pose.x as u32,
            completion.pose.z as u32,
            completion.pose.y_plates as u32,
            u32::from(completion.pose.turn.index()),
            u32::from(completion.frame.orientation.index()),
            ox as u32,
            oy as u32,
            oz as u32,
            first.0 .0,
            first.1 .0,
            second.0 .0,
            second.1 .0,
        ]);
        out.extend(completion.rank.map(|rank| rank as u32));
    }
    for unmet in &proposals.unmet {
        let [first, second] = unmet.joins;
        out.extend_from_slice(&[first.0 .0, first.1 .0, second.0 .0, second.1 .0]);
    }
    out
}

fn shape_json(shape: &Shape) -> Value {
    json!({
        "caps": shape.caps,
        "slide": shape.slide,
        "group": shape.group.as_deref(),
        "sections": shape
            .sections
            .iter()
            .map(|section| json!([section.code, section.size, section.length]))
            .collect::<Vec<_>>(),
    })
}

fn staged_faces(record: &[RecordFace], shapes: &mut Vec<Shape>) -> Vec<[u32; 7]> {
    record
        .iter()
        .map(|face| {
            let shape = shapes
                .iter()
                .position(|known| *known == face.shape)
                .unwrap_or_else(|| {
                    shapes.push(face.shape.clone());
                    shapes.len() - 1
                });
            let [x, y, z] = face.origin;
            [
                face.connector.0,
                shape as u32,
                face.gender.code(),
                u32::from(face.axis.code()),
                x as u32,
                y as u32,
                z as u32,
            ]
        })
        .collect()
}

fn run_case(root: &Path, case: &Case) -> Result<Value, String> {
    let mut sources: Vec<String> = Vec::new();
    for (_, source) in &case.models {
        sources.extend(model_parts(source)?);
    }
    sources.extend(case.extra.iter().map(|part| part.to_string()));
    sources.sort();
    sources.dedup();
    let parts = part_faces(root, sources.iter().map(String::as_str))?;
    let mut loads: Vec<(u64, Vec<RecordFace>)> = Vec::new();
    let mut keys: BTreeMap<&str, u64> = BTreeMap::new();
    let mut faces: BTreeMap<&str, Vec<MatingFace>> = BTreeMap::new();
    for (name, source) in &case.models {
        let model = model_faces(source, &parts)?;
        let key = loads.len() as u64 + 1;
        loads.push((key, record_faces(&model)));
        keys.insert(name, key);
        faces.insert(name, model);
    }
    for (name, own) in &parts {
        if !case.skip.contains(&name.as_str()) {
            loads.push((loads.len() as u64 + 1, record_faces(own)));
        }
    }
    let sealed = lug_engine::layout_plugins().map_err(|error| error.to_string())?;
    let mut plugins = LayoutPlugins::new(sealed);
    let descriptors: Vec<_> = (0..plugins.len())
        .filter_map(|index| plugins.descriptor(index))
        .collect();
    let mut world = World::default();
    for (key, record) in &loads {
        world
            .load_part(PartKey(*key), record)
            .map_err(|error| format!("part {key}: {error:?}"))?;
        for descriptor in &descriptors {
            plugins
                .load(
                    descriptor.id.as_str(),
                    descriptor.format,
                    PartKey(*key),
                    record,
                )
                .map_err(|error| format!("part {key} in {}: {error:?}", descriptor.id))?;
        }
    }
    let mut placements = Vec::new();
    for &(placement, model, pose) in &case.placed {
        let part = keys[model];
        world
            .place(PlacementId(placement), PartKey(part), pose)
            .map_err(|error| format!("{error:?}"))?;
        placements.push(json!({
            "placement": placement,
            "part": part,
            "x": pose.x,
            "z": pose.z,
            "yPlates": pose.y_plates,
            "rot": pose.turn.index(),
        }));
    }
    let &(held_placement, held_model, held_pose) = case
        .held
        .as_ref()
        .or(case.placed.last())
        .ok_or("a case holds a model")?;
    let region = near(&faces[held_model], held_pose)?;
    let mut proposals = Proposals::default();
    let held = case.held.map(|_| {
        json!({
            "placement": held_placement,
            "part": keys[held_model],
            "x": held_pose.x,
            "z": held_pose.z,
            "yPlates": held_pose.y_plates,
            "rot": held_pose.turn.index(),
        })
    });
    match case.held {
        Some(_) => world
            .propose_held(
                &plugins,
                Held {
                    placement: PlacementId(held_placement),
                    part: PartKey(keys[held_model]),
                    pose: held_pose,
                },
                region,
                &mut proposals,
                &mut Probes::default(),
            )
            .map_err(|error| format!("{error:?}"))?,
        None => world.propose(&plugins, region, &mut proposals, &mut Probes::default()),
    }
    let counts = match case.held {
        None => Value::Null,
        Some(_) => {
            let mut poses = Vec::new();
            let mut counted = region;
            for dx in -COUNT_REACH_STUDS..=COUNT_REACH_STUDS {
                for dz in -COUNT_REACH_STUDS..=COUNT_REACH_STUDS {
                    let pose = LatticePose::new(
                        held_pose.x + dx * STUD_LDU,
                        held_pose.z + dz * STUD_LDU,
                        held_pose.y_plates,
                        held_pose.turn,
                    );
                    counted = union(counted, near(&faces[held_model], pose)?);
                    poses.push(pose);
                }
            }
            let part = HeldPart {
                placement: PlacementId(held_placement),
                part: PartKey(keys[held_model]),
            };
            let mut values = Vec::new();
            world
                .count_held_poses(
                    &plugins,
                    part,
                    &poses,
                    counted,
                    &mut values,
                    &mut Proposals::default(),
                    &mut Probes::default(),
                )
                .map_err(|error| format!("{error:?}"))?;
            for (pose, &value) in poses.iter().zip(&values) {
                let mut named = Proposals::default();
                world
                    .propose_held(
                        &plugins,
                        part.at(*pose),
                        counted,
                        &mut named,
                        &mut Probes::default(),
                    )
                    .map_err(|error| format!("{error:?}"))?;
                if value as usize != joins_named(&named) {
                    return Err(format!(
                        "{}: the count at {pose:?} is {value}, but propose names {} joins",
                        case.name,
                        joins_named(&named)
                    ));
                }
            }
            json!({
                "poses": poses.iter().flat_map(|pose| [pose.x, pose.z, pose.y_plates, i32::from(pose.turn.index())]).collect::<Vec<_>>(),
                "near": { "min": counted.min, "max": counted.max },
                "values": values,
            })
        }
    };
    let mut shapes = Vec::new();
    let parts: Vec<Value> = loads
        .iter()
        .map(|(key, record)| json!({ "key": key, "faces": staged_faces(record, &mut shapes) }))
        .collect();
    Ok(json!({
        "name": case.name,
        "shapes": shapes.iter().map(shape_json).collect::<Vec<_>>(),
        "parts": parts,
        "placements": placements,
        "held": held,
        "near": { "min": region.min, "max": region.max },
        "out": out_words(&proposals),
        "counts": counts,
    }))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let root = args
        .iter()
        .position(|arg| arg == "--root")
        .and_then(|at| args.get(at + 1))
        .map_or_else(|| PathBuf::from("."), PathBuf::from);
    let result = cases(&root).and_then(|cases| {
        cases
            .iter()
            .map(|case| run_case(&root, case))
            .collect::<Result<Vec<_>, _>>()
    });
    match result {
        Ok(cases) => {
            println!(
                "{}",
                json!({ "protocol": brick_layout_wasm::PROTOCOL, "cases": cases })
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("pins-parity: {error}");
            ExitCode::FAILURE
        }
    }
}
