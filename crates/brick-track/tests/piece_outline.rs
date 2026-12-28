use std::collections::HashMap;

use brick_ldraw::Library;
use serde_json::{json, Value};

struct Files(HashMap<String, String>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

fn library(files: &[(&str, &[&str])]) -> Files {
    Files(
        files
            .iter()
            .map(|(name, lines)| (format!("parts/{name}.dat"), lines.join("\n")))
            .collect(),
    )
}

fn outlines(library: &Files, rows: Value) -> Vec<Value> {
    let parts: Vec<Value> = rows
        .as_array()
        .expect("rows")
        .iter()
        .map(|row| row["part"].clone())
        .collect();
    let reply = brick_track::joint_replies::complete(
        &json!({ "op": "import-pieces", "parts": parts, "rails": [] }),
        rows,
        None,
        library,
        &|_| Ok(json!({ "wheelsets": [] })),
    );
    reply
        .as_array()
        .expect("a row a part")
        .iter()
        .map(|row| row["piece"]["outline"].clone())
        .collect()
}

fn built(part: &str, riders: &[u32], frame: Value) -> Value {
    json!({
        "part": part,
        "gate": [{ "riders": riders, "reason": null }],
        "placed": [],
        "piece": { "kind": "straight", "partFrame": frame },
    })
}

#[test]
fn a_piece_trains_ride_is_outlined_by_its_own_faces_in_its_own_frame_and_not_by_a_box_around_them()
{
    let library = library(&[
        (
            "my-slanted-piece",
            &[
                "0 My slanted piece",
                "1 16 100 0 0 0.8 0 -0.6 0 1 0 0.6 0 0.8 my-slab.dat",
                "1 16 100 0 0 0 1 0 -1 0 0 0 0 1 my-slab.dat",
            ],
        ),
        (
            "my-slab",
            &[
                "0 My slab",
                "4 16 -50 0 -10 50 0 -10 50 0 10 -50 0 10",
                "4 16 -50 8 -10 0 8 -10 0 8 10 -50 8 10",
            ],
        ),
    ]);
    let as_drawn = json!({ "xLdu": 0.0, "zLdu": 0.0, "headingHalfSteps": 0 });
    let moved_and_turned = json!({ "xLdu": 10.5, "zLdu": -20.0, "headingHalfSteps": 8 });
    let rows = json!([
        built("my-slanted-piece", &[0], as_drawn.clone()),
        built("my-slanted-piece", &[0], moved_and_turned),
        built("my-slab", &[], as_drawn.clone()),
        built("my-missing-part", &[0], as_drawn),
    ]);
    assert_eq!(
        outlines(&library, rows),
        [
            json!([[
                [134_000_000, -38_000_000],
                [146_000_000, -22_000_000],
                [66_000_000, 38_000_000],
                [54_000_000, 22_000_000],
            ]]),
            json!([[
                [48_500_000, 114_000_000],
                [32_500_000, 126_000_000],
                [-27_500_000, 46_000_000],
                [-11_500_000, 34_000_000],
            ]]),
            Value::Null,
            Value::Null,
        ]
    );
}
