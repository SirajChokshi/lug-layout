use std::io::Read;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};

use brick_compile::track_geometry::track_geometry;
use brick_compile::vehicle::wheelset_rides_json;
use brick_compile_cli::IndexedLibrary;
use brick_geom::polygon_union::{union_projection, ProjectedOutline};
use serde_json::{json, Value};

const OUTLINE_UNITS_PER_LDU: f64 = 1_000_000.0;

type Polygons = Vec<Vec<[f64; 2]>>;

struct OutlineReader<'a>(&'a [u8]);

impl OutlineReader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let (head, tail) = self
            .0
            .split_first_chunk::<N>()
            .ok_or_else(|| "truncated plan outline input".to_string())?;
        self.0 = tail;
        Ok(*head)
    }

    fn count(&mut self) -> Result<usize, String> {
        Ok(u32::from_le_bytes(self.take()?) as usize)
    }

    fn float(&mut self) -> Result<f64, String> {
        Ok(f64::from_le_bytes(self.take()?))
    }
}

fn decode_outlines(request: &Value) -> Result<Vec<Polygons>, String> {
    let text = request["outlines"]
        .as_str()
        .ok_or_else(|| "plan outlines require encoded polygons".to_string())?;
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
    let mut bits = 0_u32;
    let mut count = 0;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => return Err("invalid encoded plan outline input".to_string()),
        };
        bits = (bits << 6) | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            bytes.push((bits >> count) as u8);
        }
    }
    let mut reader = OutlineReader(&bytes);
    let mut outlines = Vec::new();
    for _ in 0..reader.count()? {
        let mut polygons = Vec::new();
        for _ in 0..reader.count()? {
            let mut polygon = Vec::new();
            for _ in 0..reader.count()? {
                polygon.push([reader.float()?, reader.float()?]);
            }
            polygons.push(polygon);
        }
        outlines.push(polygons);
    }
    if !reader.0.is_empty() {
        return Err("unexpected data after plan outline input".to_string());
    }
    Ok(outlines)
}

fn plan_outlines(request: &Value) -> Result<Value, String> {
    let outlines = decode_outlines(request)?;
    let next = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(outlines.len());
    let mut results: Vec<(usize, Result<ProjectedOutline, String>)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(outline) = outlines.get(index) else {
                            break;
                        };
                        done.push((index, union_projection(outline, OUTLINE_UNITS_PER_LDU)));
                    }
                    done
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|handle| handle.join().expect("plan outline worker panicked"))
            .collect()
    });
    results.sort_by_key(|(index, _)| *index);
    let mut reply = Vec::with_capacity(results.len());
    for (_, result) in results {
        let outline = result?;
        reply.push(json!({
            "rings": outline.rings,
            "roundedLdu": outline.rounded_ldu,
        }));
    }
    Ok(Value::Array(reply))
}

fn roots(request: &Value) -> Vec<PathBuf> {
    request["roots"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

fn run(request: &Value) -> Result<Value, String> {
    if request["op"] == "plan-outlines" {
        return plan_outlines(request);
    }
    let library = IndexedLibrary::new(&roots(request));
    let mut asked = lug_engine::track::joint_replies::without_models(request);
    let mut failure = None;
    let reply = loop {
        match track_geometry(&asked, &library, &|source| {
            Ok(IndexedLibrary::new(&roots(source)))
        }) {
            Ok(reply) => break reply,
            Err(error) => {
                asked = lug_engine::track::joint_replies::without_joint_curves(
                    &asked, &library, &error,
                )
                .ok_or_else(|| failure.clone().unwrap_or_else(|| error.clone()))?;
                failure.get_or_insert(error);
            }
        }
    };
    if let Some(error) = failure {
        if !lug_engine::track::joint_replies::recovered_joint_curves(
            request, &asked, &reply, &library,
        ) {
            return Err(error);
        }
    }
    let probe = lug_engine::track::joint_replies::gate_probe(request, &library).and_then(|probe| {
        track_geometry(&probe, &library, &|source| {
            Ok(IndexedLibrary::new(&roots(source)))
        })
        .ok()
    });
    Ok(lug_engine::track::joint_replies::complete(
        request,
        reply,
        probe.as_ref(),
        &library,
        &wheelset_rides_json,
    ))
}

fn main() -> ExitCode {
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        eprintln!("track-geometry: {error}");
        return ExitCode::FAILURE;
    }
    let outcome = serde_json::from_str::<Value>(&input)
        .map_err(|e| e.to_string())
        .and_then(|request| run(&request));
    match outcome {
        Ok(value) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("track-geometry: {error}");
            ExitCode::FAILURE
        }
    }
}
