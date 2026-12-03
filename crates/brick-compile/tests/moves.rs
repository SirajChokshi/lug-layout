use std::collections::HashMap;

use brick_compile::flatten::Library;
use brick_compile::track_geometry::track_geometry;
use serde_json::{json, Value};

struct MemoryLibrary {
    files: HashMap<String, String>,
}

impl Library for MemoryLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.files.get(path).map(String::as_str)
    }
}

fn part(name: &str, title: &str, lines: &[&str]) -> (String, String) {
    (
        format!("parts/{name}.dat"),
        [format!("0 {title}"), format!("0 Name: {name}.dat")]
            .into_iter()
            .chain(lines.iter().map(|line| (*line).to_string()))
            .collect::<Vec<_>>()
            .join("\r\n"),
    )
}

fn no_vendor_sources(_: &Value) -> Result<MemoryLibrary, String> {
    Err("no vendor sources".to_string())
}

#[test]
fn a_move_is_followed_only_when_its_stub_renumbers_one_part_at_identity_in_colour_16_with_no_geometry_of_its_own(
) {
    let library = MemoryLibrary {
        files: HashMap::from([
            part(
                "3811",
                "Baseplate 32 x 32",
                &["4 16 0 0 0 1 0 0 1 0 1 0 0 1"],
            ),
            part(
                "262",
                "~Moved to 3811",
                &["1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"],
            ),
            part(
                "262old",
                "~Moved to 262",
                &["1 16 0.000 0 0 1 0 0 0 1.0 0 0 0 1 262.DAT"],
            ),
            part(
                "74746",
                "Train Track 9V Straight",
                &["4 16 0 0 0 1 0 0 1 0 1 0 0 1"],
            ),
            part(
                "2865",
                "~Moved to 74746",
                &["1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat"],
            ),
            part(
                "2301b",
                "Brick 1 x 2 x 2 Curved",
                &["4 16 0 0 0 1 0 0 1 0 1 0 0 1"],
            ),
            part(
                "2301",
                "~Moved to 2301b",
                &["1 16 0 0 0 0 0 -1 0 1 0 1 0 0 2301b.dat"],
            ),
            part("32080", "Technic Panel", &["4 16 0 0 0 1 0 0 1 0 1 0 0 1"]),
            part(
                "154",
                "~Moved to 32080",
                &["1 16 0 0 65 1 0 0 0 1 0 0 0 1 32080.dat"],
            ),
            part(
                "my-recoloured",
                "~Moved to 3811",
                &["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"],
            ),
            part(
                "my-with-geometry",
                "~Moved to 3811",
                &[
                    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
                    "3 16 0 0 0 1 0 0 0 0 1",
                ],
            ),
            part(
                "my-misnamed",
                "~Moved to 3001",
                &["1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"],
            ),
            part(
                "my-pair",
                "~Moved to 3811",
                &[
                    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
                    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
                ],
            ),
            part(
                "loop-a",
                "~Moved to loop-b",
                &["1 16 0 0 0 1 0 0 0 1 0 0 0 1 loop-b.dat"],
            ),
            part(
                "loop-b",
                "~Moved to loop-a",
                &["1 16 0 0 0 1 0 0 0 1 0 0 0 1 loop-a.dat"],
            ),
        ]),
    };
    let rows = track_geometry(
        &json!({
            "op": "library-moves",
            "parts": [
                "262", "262old", "2865", "2301", "154", "my-recoloured", "my-with-geometry",
                "my-misnamed", "my-pair", "loop-a", "3811", "missing-part",
            ],
        }),
        &library,
        &no_vendor_sources,
    )
    .expect("the moves pass answers");

    assert_eq!(
        rows,
        json!([
            { "part": "262", "movedTo": "3811" },
            { "part": "262old", "movedTo": "3811" },
            { "part": "2865", "movedTo": "74746" },
        ])
    );
}
