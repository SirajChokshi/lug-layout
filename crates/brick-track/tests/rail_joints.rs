use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use brick_ldraw::exact_tree::TreeLibrary;
use brick_ldraw::Library;
use brick_track::rail_joints::{rail_curve_of, Plan, RailBands, RailProfile};

const HALF: f64 = std::f64::consts::PI / 16.0;

struct Folder(HashMap<String, String>);

impl Library for Folder {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

struct Watched<'a> {
    library: &'a Folder,
    read: std::cell::RefCell<Vec<String>>,
}

impl Library for Watched<'_> {
    fn source(&self, path: &str) -> Option<&str> {
        self.read.borrow_mut().push(path.to_string());
        self.library.source(path)
    }
}

fn library() -> Folder {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw");
    let mut files = HashMap::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).expect("the pinned library is restored") {
            let path = entry.expect("a library entry").path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|e| e == "dat") {
                let relative = path
                    .strip_prefix(&root)
                    .expect("inside the library")
                    .to_string_lossy()
                    .replace('\\', "/");
                files.insert(relative, fs::read_to_string(&path).unwrap_or_default());
            }
        }
    }
    Folder(files)
}

fn close(a: Plan, b: Plan) -> bool {
    (a.x - b.x).abs() < 1e-9 && (a.z - b.z).abs() < 1e-9
}

#[test]
fn curves_whose_rails_end_on_their_own_joints_take_the_exact_r40_ends_and_other_track_does_not() {
    let mut library = library();
    library.0.insert(
        "parts/my-turned-legacy-curve.dat".to_string(),
        [
            "0 My turned legacy curve of official rails",
            "0 !LDRAW_ORG Unofficial_Part",
            "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
            "1 16 120 0 -40 0 0 1 0 1 0 -1 0 0 3230b.dat",
            "1 16 220 0 -40 0 0 1 0 1 0 -1 0 0 3229b.dat",
            "",
        ]
        .join("\n"),
    );
    let loose = library.0["parts/3229b.dat"].clone();
    library
        .0
        .insert("parts/my-loose-legacy-rail.dat".to_string(), loose);
    library.0.insert(
        "parts/my-loose-plate.dat".to_string(),
        [
            "0 My plate",
            "0 !LDRAW_ORG Unofficial_Part",
            "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3022.dat",
            "",
        ]
        .join("\n"),
    );
    library.0.insert(
        "parts/my-four-segment-legacy-curve.dat".to_string(),
        [
            "0 My four-segment legacy curve of official segments",
            "0 !LDRAW_ORG Unofficial_Part",
            "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
            "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3229bc01.dat",
            "1 16 444.457 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3229bc01.dat",
            "1 16 665.176 0 -355.543 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3229bc01.dat",
            "1 16 784.629 0 -643.928 0.19509 0 0.980786 0 1 0 -0.980786 0 0.19509 3229bc01.dat",
            "",
        ]
        .join("\n"),
    );
    library.0.insert(
        "parts/my-rounded-four-segment-legacy-curve.dat".to_string(),
        [
            "0 My four-segment legacy curve printed to the nearest thousandth",
            "0 !LDRAW_ORG Unofficial_Part",
            "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
            "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3229bc01.dat",
            "1 16 444.456 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3229bc01.dat",
            "1 16 665.176 0 -355.544 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3229bc01.dat",
            "1 16 784.628 0 -643.928 0.19509 0 0.980785 0 1 0 -0.980785 0 0.19509 3229bc01.dat",
            "",
        ]
        .join("\n"),
    );
    library.0.insert(
        "parts/my-misrounded-four-segment-legacy-curve.dat".to_string(),
        [
            "0 My four-segment legacy curve whose segments do not meet",
            "0 !LDRAW_ORG Unofficial_Part",
            "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
            "1 16 156.072 0 -15.372 0.980785 0 0.19509 0 1 0 -0.19509 0 0.980785 3229bc01.dat",
            "1 16 444.460 0 -134.824 0.83147 0 0.55557 0 1 0 -0.55557 0 0.83147 3229bc01.dat",
            "1 16 665.176 0 -355.544 0.55557 0 0.83147 0 1 0 -0.83147 0 0.55557 3229bc01.dat",
            "1 16 784.628 0 -643.928 0.19509 0 0.980785 0 1 0 -0.980785 0 0.19509 3229bc01.dat",
            "",
        ]
        .join("\n"),
    );
    let geometry: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../docs/verified-facts/geometry.json"),
        )
        .expect("the measured rail profiles"),
    )
    .expect("geometry.json");
    let bands = RailBands {
        profiles: geometry["rails"]
            .as_array()
            .expect("rails")
            .iter()
            .map(|rail| {
                let heads = rail["railHeads"].as_array().expect("rail heads");
                let edge = |head: &serde_json::Value, key: &str| {
                    head[key]
                        .as_str()
                        .expect("an edge")
                        .parse::<f64>()
                        .expect("a number")
                        .abs()
                };
                RailProfile {
                    inner: heads
                        .iter()
                        .map(|h| edge(h, "from").min(edge(h, "to")))
                        .fold(f64::INFINITY, f64::min),
                    outer: heads
                        .iter()
                        .map(|h| edge(h, "from").max(edge(h, "to")))
                        .fold(0.0, f64::max),
                }
            })
            .collect(),
        ..RailBands::default()
    };
    let own = library.0["parts/3229bc01.dat"].clone();
    library
        .0
        .insert("brr-custom/abc/my-own-curve.dat".to_string(), own);
    let rails: Vec<serde_json::Value> = geometry["rails"]
        .as_array()
        .expect("rails")
        .iter()
        .map(|rail| serde_json::json!({ "part": rail["part"], "railHeads": rail["railHeads"] }))
        .collect();
    let request = serde_json::json!({ "op": "ends", "parts": ["brr-custom/abc/my-own-curve"], "rails": rails });
    let reply = brick_track::joint_replies::complete(
        &request,
        serde_json::json!([{ "part": "brr-custom/abc/my-own-curve", "ends": [] }]),
        None,
        &library,
        &|_| Ok(serde_json::json!({ "wheelsets": [] })),
    );
    assert_eq!(reply[0]["ends"].as_array().map(Vec::len), Some(2));
    let loose_rows = brick_track::joint_replies::complete(
        &serde_json::json!({ "op": "import-pieces", "parts": ["my-loose-legacy-rail", "my-loose-plate"], "rails": rails }),
        serde_json::json!([
            { "part": "my-loose-legacy-rail", "faceEnds": 0, "placed": [] },
            { "part": "my-loose-plate", "faceEnds": 0, "placed": [] }
        ]),
        None,
        &library,
        &|_| Ok(serde_json::json!({ "wheelsets": [] })),
    );
    assert_eq!(loose_rows[0]["looseRail"], true);
    assert!(loose_rows[1]["looseRail"].is_null());
    library.0.insert(
        "parts/my-wrapped-legacy-curve.dat".to_string(),
        [
            "0 My wrapped legacy curve",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-turned-legacy-curve.dat",
            "",
        ]
        .join("\n"),
    );
    library.0.insert(
        "parts/brr-model-track-1.dat".to_string(),
        [
            "0 Imported instances",
            "1 16 120 0 -40 0 0 1 0 1 0 -1 0 0 3230b.dat",
            "1 16 220 0 -40 0 0 1 0 1 0 -1 0 0 3229b.dat",
            "",
        ]
        .join("\n"),
    );
    let watched = Watched {
        library: &library,
        read: std::cell::RefCell::new(Vec::new()),
    };
    let pairs = brick_track::joint_replies::complete(
        &serde_json::json!({ "op": "import-pieces", "parts": ["brr-model-track-1"], "catalogParts": ["3241ac01", "3228bc01", "3229bc01"], "catalogCarriers": [
            { "part": "3241ac01", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [494, 494], "railJoint": true },
            { "part": "3228bc01", "kind": "straight", "radiusStuds": null, "turnSteps": 0, "straightStuds": 16, "railColors": [16, 16], "railJoint": true },
            { "part": "53400", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [16, 16] },
            { "part": "3229bc01", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [16, 16], "railJoint": true }
        ], "rails": rails }),
        serde_json::json!([]),
        None,
        &watched,
        &|_| Ok(serde_json::json!({ "wheelsets": [] })),
    );
    let paired = pairs
        .as_array()
        .and_then(|rows| rows.iter().find(|row| row["part"] == "brr-model-track-1"))
        .and_then(|row| row["placed"].as_array())
        .expect("loose rail pairs");
    assert_eq!(paired.len(), 1);
    assert_eq!(paired[0]["part"], "3229bc01");
    assert_eq!(
        paired[0]["matrix"],
        serde_json::json!(["0", "0", "-1", "170", "0", "1", "0", "0", "1", "0", "0", "40"])
    );
    let read = watched.read.borrow();
    assert!(!read.iter().any(|path| path == "parts/3241ac01.dat"));
    assert!(!read.iter().any(|path| path == "parts/3228bc01.dat"));
    assert!(!read.iter().any(|path| path == "parts/53400.dat"));
    drop(read);
    let whole_pair = |library: &mut Folder, first_x: &str, second_x: &str| {
        library.0.insert(
            "parts/brr-model-track-1.dat".to_string(),
            [
                "0 Imported instances".to_string(),
                format!("1 16 {first_x} 0 -40 0 0 1 0 1 0 -1 0 0 3230b.dat"),
                format!("1 16 {second_x} 0 -40 0 0 1 0 1 0 -1 0 0 3229b.dat"),
                String::new(),
            ]
            .join("\n"),
        );
        let rows = brick_track::joint_replies::complete(
            &serde_json::json!({ "op": "import-pieces", "parts": ["brr-model-track-1"], "catalogParts": ["3241ac01", "3228bc01", "3229bc01"], "catalogCarriers": [
                { "part": "3241ac01", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [494, 494], "railJoint": true },
                { "part": "3228bc01", "kind": "straight", "radiusStuds": null, "turnSteps": 0, "straightStuds": 16, "railColors": [16, 16], "railJoint": true },
                { "part": "53400", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [16, 16] },
                { "part": "3229bc01", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [16, 16], "railJoint": true }
            ], "rails": rails }),
            serde_json::json!([]),
            None,
            &*library,
            &|_| Ok(serde_json::json!({ "wheelsets": [] })),
        );
        rows.as_array()
            .and_then(|rows| rows.iter().find(|row| row["part"] == "brr-model-track-1"))
            .cloned()
            .expect("the model's row")
    };
    let mut fresh = self::library();
    let off = whole_pair(&mut fresh, "120.002", "220.002");
    assert_eq!(off["placed"], serde_json::json!([]));
    assert_eq!(
        off["refusal"],
        "loose rail pair is off the half-stud lattice"
    );
    let within = whole_pair(&mut fresh, "120.0003", "220.0003");
    assert_eq!(
        within["placed"][0]["matrix"],
        serde_json::json!(["0", "0", "-1", "170", "0", "1", "0", "0", "1", "0", "0", "40"])
    );
    assert!(within.get("refusal").is_none());
    for (first, second, expected) in [
        (
            "1 16 470 -8 -380 0 0 1 0 1 0 -1 0 0 3228b.dat",
            "1 16 370 -8 -380 0 0 1 0 1 0 -1 0 0 3228b.dat",
            serde_json::json!(["0", "0", "-1", "420", "0", "1", "0", "8", "1", "0", "0", "380"]),
        ),
        (
            "1 16 0 0 -50 1 0 0 0 1 0 0 0 1 3228b.dat",
            "1 16 0 0 50 1 0 0 0 1 0 0 0 1 3228b.dat",
            serde_json::json!(["1", "0", "0", "0", "0", "1", "0", "0", "0", "0", "1", "0"]),
        ),
        (
            "1 16 0 0 -50 -1 0 0 0 1 0 0 0 -1 3228b.dat",
            "1 16 0 0 50 -1 0 0 0 1 0 0 0 -1 3228b.dat",
            serde_json::json!(["-1", "0", "0", "0", "0", "1", "0", "0", "0", "0", "-1", "0"]),
        ),
    ] {
        library.0.insert(
            "parts/brr-model-track-1.dat".to_string(),
            ["0 Imported instances", first, second, ""].join("\n"),
        );
        let straights = brick_track::joint_replies::complete(
            &serde_json::json!({ "op": "import-pieces", "parts": ["brr-model-track-1"], "catalogParts": ["3229bc01", "3228bc01"], "catalogCarriers": [
                { "part": "3229bc01", "kind": "curve", "radiusStuds": 40, "turnSteps": 1, "straightStuds": null, "railColors": [16, 16], "railJoint": true },
                { "part": "3228bc01", "kind": "straight", "radiusStuds": null, "turnSteps": 0, "straightStuds": 16, "railColors": [16, 16], "railJoint": true }
            ], "rails": rails }),
            serde_json::json!([]),
            None,
            &library,
            &|_| Ok(serde_json::json!({ "wheelsets": [] })),
        );
        let straight_pairs = straights
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["part"] == "brr-model-track-1"))
            .and_then(|row| row["placed"].as_array())
            .expect("loose straight pairs");
        assert_eq!(straight_pairs.len(), 1);
        assert_eq!(straight_pairs[0]["part"], "3228bc01");
        assert_eq!(straight_pairs[0]["matrix"], expected);
    }
    let official = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw/parts");
    for part in ["3229bc04", "3241ac04"] {
        library.0.insert(
            format!("parts/{part}.dat"),
            fs::read_to_string(official.join(format!("{part}.dat")))
                .expect("official four-segment curve"),
        );
    }
    let mut bands = bands;
    bands.subplacements.identify = true;
    let mut trees = TreeLibrary::new(&library);
    let wrapped =
        rail_curve_of(&mut trees, "my-wrapped-legacy-curve", &bands).expect("wrapped curve joints");
    assert_eq!(wrapped.radius_studs, 40);
    let measured = rail_curve_of(&mut trees, "3229bc01", &bands).expect("4.5V curve joints");
    let entry = measured.entry.at;
    let swing = brick_math::trig::atan2(entry.x, entry.z + 800.0).abs();
    assert!((swing - HALF).abs() * 800.0 <= 0.0005, "{swing}");
    for part in ["3229bc01", "3241ac01"] {
        let curve =
            rail_curve_of(&mut trees, part, &bands).unwrap_or_else(|| panic!("{part} has joints"));
        assert_eq!(curve.radius_studs, 40, "{part}");
        assert!(close(curve.centre, Plan { x: 0.0, z: -800.0 }), "{part}");
        assert!(close(curve.entry.at, entry), "{part}");
        assert!(
            close(
                curve.exit.at,
                Plan {
                    x: -entry.x,
                    z: entry.z
                }
            ),
            "{part}"
        );
    }
    let four = rail_curve_of(&mut trees, "3229bc04", &bands).expect("four-segment curve joints");
    let found = bands.subplacements.found.borrow().clone();
    bands.subplacements.identify = false;
    let mut unread = TreeLibrary::new(&library);
    assert!(rail_curve_of(&mut unread, "3229bc04", &bands).is_none());
    let mut recorded = serde_json::json!({});
    brick_track::subplacements::report_identified(&mut recorded, &found);
    bands.subplacements.recorded = brick_track::subplacements::recorded_parts(
        &recorded[brick_track::subplacements::SUBPLACEMENTS],
    );
    let mut trees = TreeLibrary::new(&library);
    assert!(rail_curve_of(&mut trees, "3229bc04", &bands).is_some());
    assert!(brick_track::subplacements::take_refusal("3229bc04").is_none());
    let custom = rail_curve_of(&mut trees, "my-four-segment-legacy-curve", &bands)
        .expect("custom copy of the official four-segment curve");
    assert_eq!(custom.turn, four.turn);
    assert!(close(custom.exit.at, four.exit.at));
    assert_eq!(four.radius_studs, 40);
    assert_eq!(four.turn.abs(), 4);
    assert!(close(four.centre, Plan { x: 0.0, z: -800.0 }));
    assert!(close(four.entry.at, Plan { x: 0.0, z: 0.0 }));
    assert!(close(
        four.exit.at,
        Plan {
            x: 800.0,
            z: -800.0
        }
    ));
    let rounded = rail_curve_of(&mut trees, "my-rounded-four-segment-legacy-curve", &bands)
        .expect("correctly rounded four-segment curve");
    assert_eq!(rounded.turn, four.turn);
    assert!(close(rounded.entry.at, four.entry.at));
    assert!(close(rounded.exit.at, four.exit.at));
    assert!(
        brick_track::subplacements::take_refusal("my-rounded-four-segment-legacy-curve").is_none()
    );
    assert!(rail_curve_of(
        &mut trees,
        "my-misrounded-four-segment-legacy-curve",
        &bands
    )
    .is_none());
    assert!(
        brick_track::subplacements::take_refusal("my-misrounded-four-segment-legacy-curve")
            .is_some()
    );
    let reported = brick_track::joint_replies::complete(
        &serde_json::json!({ "op": "import-pieces", "parts": ["my-misrounded-four-segment-legacy-curve"], "rails": rails, "subplacements": recorded[brick_track::subplacements::SUBPLACEMENTS] }),
        serde_json::json!([{ "part": "my-misrounded-four-segment-legacy-curve", "faceEnds": 0, "placed": [] }]),
        None,
        &library,
        &|_| Ok(serde_json::json!({ "wheelsets": [] })),
    );
    assert_eq!(
        reported[0]["refusal"],
        "the part carries more than one rail pair and its sub-curves do not chain"
    );
    let turned =
        rail_curve_of(&mut trees, "my-turned-legacy-curve", &bands).expect("custom curve joints");
    assert_eq!(turned.radius_studs, 40);
    assert!((turned.centre.x + 630.0).abs() <= 0.0005);
    assert!((turned.centre.z + 40.0).abs() <= 0.0005);
    for part in [
        "3229ac01", "3228bc01", "3240bc01", "74747", "53400", "74746", "3001", "3811", "3230b",
    ] {
        assert!(rail_curve_of(&mut trees, part, &bands).is_none(), "{part}");
    }
}
