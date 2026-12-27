use brick_connect::{FaceSection, SnapShape};
use brick_layout::model_connectors::{
    model_table, ModelTable, TableFace, TableInstances, TableParts, NO_PART,
};
use brick_layout::model_studs::{
    build_studs, ModelConnector, ModelInput, PartConnector, PartConnectors, PartStud, StudBox,
};

use crate::model::{write_studs, HAS_CONNECTORS, HAS_STUDS, OP_PART, OP_PRIMITIVES, OP_STUDS};
use crate::random::Random;
use crate::state::State;

const MODELS: u64 = 2_000;
const CATALOGUE: usize = 9;
const UP: i8 = 2;
const DOWN: i8 = 3;
const FORWARD: i8 = 4;
const STUD: i32 = 320;
const PLATE: i32 = 128;
const LEVEL: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
const ON_ITS_SIDE: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0];
const QUARTER_TURNS: [[f64; 2]; 4] = [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]];

struct Part {
    faces: Option<Vec<TableFace>>,
    studs: Option<Vec<PartStud>>,
}

fn at(turn: [f64; 9], [x, y, z]: [i32; 3]) -> [f64; 12] {
    let [x, y, z] = [x, y, z].map(|v| f64::from(v) / 16.0);
    let [a, b, c, d, e, f, g, h, i] = turn;
    [a, b, c, x, d, e, f, y, g, h, i, z]
}

fn part(random: &mut Random) -> Part {
    let length = 1 + random.below(3) as i32;
    let mut faces = Vec::new();
    let mut studs = Vec::new();
    let mut face = |gender, axis, origin| {
        faces.push(TableFace {
            shape: 0,
            gender,
            axis,
            origin,
            free_origin: [0.0; 3],
            free_axis: [0.0; 3],
            piece: 0,
        });
    };
    let mut stud = |turn, origin| {
        studs.push(PartStud {
            primitive: 0,
            matrix: at(turn, origin),
        });
    };
    for k in 0..length {
        let x = k * STUD + STUD / 2;
        let top = [x, PLATE, STUD / 2];
        let side = [x, PLATE / 2, STUD];
        if random.below(5) > 0 {
            face(0, UP, top);
            stud(LEVEL, top);
        }
        face(1, DOWN, [x, 0, STUD / 2]);
        if random.below(2) == 0 {
            face(0, FORWARD, side);
            stud(ON_ITS_SIDE, side);
        }
    }
    if random.below(3) == 0 {
        faces.reverse();
    }
    Part {
        faces: (random.below(6) > 0).then_some(faces),
        studs: (random.below(6) > 0).then_some(studs),
    }
}

fn staged(part: &Part) -> (Vec<u32>, Vec<f64>) {
    let faces = part.faces.as_deref().unwrap_or_default();
    let studs = part.studs.as_deref().unwrap_or_default();
    let flags = [
        (part.faces.is_some(), HAS_CONNECTORS),
        (part.studs.is_some(), HAS_STUDS),
    ];
    let flags = flags.iter().filter(|flag| flag.0).map(|flag| flag.1).sum();
    let mut words = vec![flags, faces.len() as u32, studs.len() as u32];
    for face in faces {
        let [x, y, z] = face.origin.map(|v| v as u32);
        let axis = i32::from(face.axis) as u32;
        words.extend([face.shape, u32::from(face.gender), axis, 0, x, y, z]);
    }
    words.extend(studs.iter().map(|stud| stud.primitive));
    let mut floats = vec![0.0; 6 * faces.len()];
    floats.extend(studs.iter().flat_map(|stud| stud.matrix));
    (words, floats)
}

struct Model {
    parts: Vec<Part>,
    slots: Vec<u32>,
    of: Vec<usize>,
    matrices: Vec<[f64; 12]>,
}

fn model(random: &mut Random) -> Model {
    let parts: Vec<Part> = (0..1 + random.below(4)).map(|_| part(random)).collect();
    let mut free: Vec<u32> = (0..CATALOGUE as u32).collect();
    let slots = (0..parts.len())
        .map(|_| free.swap_remove(random.below(free.len())))
        .collect();
    let count = 1 + random.below(7);
    let of = (0..count).map(|_| random.below(parts.len())).collect();
    let matrices = (0..count).map(|_| {
        let [c, s] = random.among(&QUARTER_TURNS);
        let place = [
            random.below(4) as i32 * STUD,
            random.below(3) as i32 * PLATE,
            random.below(4) as i32 * STUD,
        ];
        at([c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c], place)
    });
    Model {
        matrices: matrices.collect(),
        parts,
        slots,
        of,
    }
}

fn connectors(part: &Part) -> PartConnectors {
    let faces = part.faces.as_deref().unwrap_or_default().iter();
    let connector = |face: &TableFace| PartConnector {
        gender: face.gender,
        axis: face.axis,
        sixteenths: face.origin,
    };
    PartConnectors {
        connectors: faces.map(connector).collect(),
    }
}

fn directly(model: &Model, table: &ModelTable, knob: StudBox) -> Vec<u32> {
    let named = |has: fn(&Part) -> bool| -> Vec<u32> {
        let of = model.of.iter();
        of.map(|&p| match has(&model.parts[p]) {
            true => p as u32,
            false => NO_PART,
        })
        .collect()
    };
    let rows = table.exposed.iter().map(|row| {
        let part = &model.parts[model.of[row.instance as usize]];
        ModelConnector {
            shape: 0,
            gender: part.faces.as_ref().unwrap()[row.connector as usize].gender,
            source: 0,
            status: 0,
            origin: row.origin,
            axis: row.axis,
            instance: row.instance,
            connector: row.connector,
        }
    });
    let built = build_studs(
        &model.parts.iter().map(connectors).collect::<Vec<_>>(),
        &model
            .parts
            .iter()
            .map(|p| p.studs.clone())
            .collect::<Vec<_>>(),
        &[knob],
        &ModelInput {
            part: named(|part| part.faces.is_some()),
            matrices: model.matrices.clone(),
        },
        &named(|part| part.studs.is_some()),
        &rows.collect::<Vec<_>>(),
    );
    let mut out = Vec::new();
    write_studs(&mut out, &built);
    out
}

#[test]
fn a_models_studs_are_the_same_wherever_its_parts_are_listed_in_the_catalogue() {
    let section = FaceSection {
        code: 0,
        size: 6.0,
        length: 4.0,
    };
    let shapes = [SnapShape::new(1, false, None, &[section]).unwrap()];
    let knob = [-6.0, 0.0, -6.0, 6.0, 4.0, 6.0];
    let (mut solids, mut lines, mut shuffled) = (0, 0, 0);
    let mut state = State::from_plugins(None);
    for seed in 0..MODELS {
        let model = model(&mut Random(seed));
        let mut listed: Vec<usize> = Vec::new();
        for &p in &model.of {
            if model.parts[p].faces.is_some() && !listed.contains(&p) {
                listed.push(p);
            }
        }
        let place = |p: &usize| listed.iter().position(|q| q == p);
        let part: Vec<u32> = model
            .of
            .iter()
            .map(|p| place(p).map_or(NO_PART, |slot| slot as u32))
            .collect();
        let mut faces = Vec::new();
        let mut starts = vec![0];
        for &p in &listed {
            faces.extend(model.parts[p].faces.as_deref().unwrap());
            starts.push(faces.len() as u32);
        }
        let matrices = model.matrices.concat();
        let table = model_table(
            &shapes,
            &TableParts {
                faces: &faces,
                starts: &starts,
            },
            &TableInstances {
                part: &part,
                matrices: &matrices,
                submodels: None,
            },
        )
        .unwrap();
        state
            .models
            .remember_table(&table, &faces, &starts, &part, &matrices);
        state.floats = knob.to_vec();
        assert_eq!(state.model(OP_PRIMITIVES, 1, 0, 0), 0);
        let mut used: Vec<usize> = (0..model.parts.len())
            .filter(|p| model.of.contains(p))
            .collect();
        used.sort_by_key(|&p| model.slots[p]);
        for &p in &used {
            (state.words, state.floats) = staged(&model.parts[p]);
            assert_eq!(state.model(OP_PART, model.slots[p], 0, 0), 0);
        }
        state.words = model
            .of
            .iter()
            .map(|&p| match model.parts[p].studs {
                Some(_) => model.slots[p],
                None => NO_PART,
            })
            .collect();
        assert_eq!(state.model(OP_STUDS, 0, 0, 0), 0);
        let expected = directly(&model, &table, knob);
        assert_eq!(state.out, expected, "model {seed}");
        solids += expected[0];
        lines += expected[1];
        shuffled += usize::from(!listed.is_sorted_by_key(|&p| model.slots[p]));
    }
    println!("solids {solids} lines {lines} shuffled {shuffled}");
    assert!(solids > 2_000 && lines > 2_000 && shuffled > 500);
}
