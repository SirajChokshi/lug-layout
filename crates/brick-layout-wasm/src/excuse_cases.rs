use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;

use crate::state::tests::bytes_allocated_by;
use crate::state::{part_key, State};
use crate::volumes::{volume_pose, Held, LoadVolumes};

const HIT_WORDS: usize = 9;
const WARM_REPEATS: usize = 3;
const MIN_ZONED_CHECKS: usize = 800;
const MIN_EXCUSED_OVERLAPS: usize = 500;
const MIN_PUSHED_IN: usize = 1_500;
const MIN_CLEAR_OF_PUSH_IN: usize = 150;
const MIN_NAMED: usize = 500;
const MIN_CELL_HITS: usize = 500;

struct Call {
    name: String,
    args: Vec<i32>,
    words: Vec<u32>,
    floats: Vec<f64>,
    expect: Option<Vec<i64>>,
}

fn int32(value: &Value) -> i32 {
    let number = value.as_f64().expect("a number");
    (number as i64) as u32 as i32
}

fn cases() -> Vec<Call> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/excuse-cases.json");
    let text = std::fs::read_to_string(path).expect("the recorded excuse cases");
    let recorded: Value = serde_json::from_str(&text).expect("the excuse cases are JSON");
    let numbers = |call: &Value, field: &str| -> Vec<Value> {
        call.get(field)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    recorded["calls"]
        .as_array()
        .expect("a list of calls")
        .iter()
        .map(|call| Call {
            name: call["f"].as_str().expect("a call name").to_owned(),
            args: numbers(call, "a").iter().map(int32).collect(),
            words: numbers(call, "w")
                .iter()
                .map(|word| word.as_u64().expect("a word") as u32)
                .collect(),
            floats: numbers(call, "d")
                .iter()
                .map(|float| float.as_f64().expect("a float"))
                .collect(),
            expect: call.get("e").and_then(Value::as_array).map(|expected| {
                expected
                    .iter()
                    .map(|value| value.as_f64().expect("an expected number") as i64)
                    .collect()
            }),
        })
        .collect()
}

fn held(args: &[i32]) -> Option<Held> {
    let &[low, high, x, z, y_plates, rot, ..] = args else {
        return None;
    };
    volume_pose(x, z, y_plates, rot as u32).map(|pose| Held {
        key: part_key(low as u32, high as u32).0,
        pose,
    })
}

fn key(args: &[i32], at: usize) -> u64 {
    part_key(args[at] as u32, args[at + 1] as u32).0
}

fn replay(state: &mut State, call: &Call) -> i32 {
    if !call.words.is_empty() {
        state.words(call.words.len());
        state.words[..call.words.len()].copy_from_slice(&call.words);
    }
    if !call.floats.is_empty() {
        state.floats(call.floats.len());
        state.floats[..call.floats.len()].copy_from_slice(&call.floats);
    }
    let a = &call.args;
    let world = a.first().copied().unwrap_or_default() as u32;
    match call.name.as_str() {
        "new" => state.volumes_new(),
        "drop" => {
            state.volumes_drop(world);
            0
        }
        "load" => state.volumes_load(
            world,
            LoadVolumes {
                key: key(a, 1),
                cells: a[3] as usize,
                groups: a[4] as usize,
                entries: a[5] as usize,
                turn: (a[6] as u32 % 4) as u8,
                sixteenths_up: a[7],
            },
        ),
        "unload" => state.volumes_unload(world, key(a, 1)),
        "body" => state.volumes_body(world, key(a, 1), key(a, 3), a[5] as usize),
        "body_unload" => state.volumes_body_unload(world, key(a, 1)),
        "item" => state.volumes_item(world, a[1] as u32, a[2] as usize),
        "classes" => {
            state.volumes_classes(world, a[1] as usize, a[2] as usize, a[3] as usize)
        }
        "add" => state.volumes_add(world, a[1], held(&a[2..]), a[8] as u32),
        "remove" => state.volumes_remove(world, a[1]),
        "clear" => state.volumes_clear(world),
        "withhold" => state.volumes_withhold(world, a[1] as usize),
        "first_overlap" => {
            state.volumes_first_overlap(world, held(&a[1..]), a[7], a[8] as usize)
        }
        "overlap_at" => {
            state.volumes_overlap_at(world, held(&a[1..]), [a[7], a[8]], a[9], a[10])
        }
        "zones" => {
            state.volumes_zones(world, held(&a[1..]), a[7] as usize, a[8] as u32)
        }
        "blocking" => state.volumes_blocking(world, held(&a[1..]), a[7]),
        "name_blocker" => {
            state.volumes_name_blocker(world, held(&a[1..]), a[7], a[8] != 0, a[9])
        }
        "pushes_in" => state.volumes_pushes_in(world, held(&a[1..]), a[7]),
        other => panic!("the recorded cases call {other}, which the replay doesn't know"),
    }
}

fn answer(state: &State, call: &Call, status: i32, expect: &[i64]) -> Vec<i64> {
    let hit = || {
        state.out[..HIT_WORDS]
            .iter()
            .map(|&word| i64::from(word as i32))
    };
    let mut answer = vec![i64::from(status)];
    let found = expect.len() > 1;
    if found && call.name != "zones" {
        answer.extend(hit());
    }
    answer
}

#[test]
fn the_module_s_excuse_checked_scans_answer_as_the_typescript_excuses_did_over_recorded_random_worlds(
) {
    let calls = cases();
    let mut state = State::new(None);
    let mut differences = Vec::new();
    let mut answered: BTreeMap<&str, usize> = BTreeMap::new();
    let mut tally = |what: &'static str| *answered.entry(what).or_default() += 1;
    for (index, call) in calls.iter().enumerate() {
        let status = replay(&mut state, call);
        let Some(expect) = &call.expect else {
            assert!(
                status >= 0,
                "call {index} ({}) failed with {status}",
                call.name
            );
            continue;
        };
        let got = answer(&state, call, status, expect);
        if &got != expect {
            differences.push(format!(
                "call {index} {} {:?}: {got:?} instead of {expect:?}",
                call.name, call.args
            ));
        }
        match (call.name.as_str(), expect.first().copied()) {
            ("zones", Some(zones)) if zones > 0 => tally("zoned checks"),
            ("blocking", Some(-1)) => tally("overlaps excused by their zones"),
            ("pushes_in", Some(1)) => tally("studs pushed in"),
            ("pushes_in", Some(0)) => tally("clear of push-in"),
            ("name_blocker", _) => tally("blockers named"),
            ("overlap_at", Some(1)) => tally("cell hits"),
            _ => {}
        }
    }
    assert_eq!(
        differences.iter().take(5).collect::<Vec<_>>(),
        Vec::<&String>::new()
    );
    let at_least = [
        ("zoned checks", MIN_ZONED_CHECKS),
        ("overlaps excused by their zones", MIN_EXCUSED_OVERLAPS),
        ("studs pushed in", MIN_PUSHED_IN),
        ("clear of push-in", MIN_CLEAR_OF_PUSH_IN),
        ("blockers named", MIN_NAMED),
        ("cell hits", MIN_CELL_HITS),
    ];
    for (what, least) in at_least {
        let seen = answered.get(what).copied().unwrap_or(0);
        assert!(seen >= least, "only {seen} {what}, fewer than {least}");
    }
}

#[test]
fn the_module_s_excuse_checked_scans_allocate_nothing_once_warm_over_the_recorded_worlds() {
    let calls = cases();
    let mut state = State::new(None);
    let mut queries = Vec::new();
    for (index, call) in calls.iter().enumerate() {
        replay(&mut state, call);
        if call.expect.is_some() && call.name != "zones" {
            queries.push(index);
        }
    }
    let last_world: Vec<usize> = queries.iter().rev().take(64).copied().collect();
    for &index in &last_world {
        replay(&mut state, &calls[index]);
    }
    let mut allocating = Vec::new();
    for _ in 0..WARM_REPEATS {
        for &index in &last_world {
            let call = &calls[index];
            let (_, bytes) = bytes_allocated_by(|| replay(&mut state, call));
            if bytes > 0 {
                allocating.push(format!("{} {:?}: {bytes} bytes", call.name, call.args));
            }
        }
    }
    assert_eq!(
        allocating.iter().take(5).collect::<Vec<_>>(),
        Vec::<&String>::new()
    );
}
