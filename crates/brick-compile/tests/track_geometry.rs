#[path = "support/wheel_profiles.rs"]
mod wheel_profiles;

#[path = "common/mod.rs"]
mod common;

use std::collections::HashMap;
use std::f64::consts::PI;

use brick_compile::end_faces::end_faces_of;
use brick_compile::end_rails::{identify_end_rail, measured_rails, rational_from_f64, RailReason};
use brick_compile::interlock::{end_shape, interlock_classes, EndShape};
use brick_compile::rail_profile::measure_rail_profile;
use brick_compile::rail_scan::{on_rail_head, rail_heads_at_end, rail_section, RailHeads};
use brick_compile::track_ends::{relative_to_entry, EndPose};
use brick_compile::track_geometry::track_geometry;
use brick_compile::track_paths::{fit_route_path, FittedPath, FloatPoint, RoutePose};
use brick_compile::track_piece::{no_path_message, scan_line_for};
use brick_ldraw::exact_tree::{flat_polygons_of, PlanPoint, TreeLibrary};
use brick_ldraw::library::Library;
use brick_math::exact::ExactRational;
use brick_math::trig::{atan2, cos, sin};
use brick_solid::coaxial::RollingSurface;
use serde_json::{json, Value};
use wheel_profiles::{mirrored, TRAIN_WHEELSET};

struct MemoryLibrary {
    files: HashMap<String, String>,
}

impl Library for MemoryLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.files.get(path).map(String::as_str)
    }
}

const HEAD: &str = "0 Head top\n4 16 -1 0 -1 1 0 -1 1 0 1 -1 0 1\n";
const TURNED_11_25: &str = "0.98079 0 0.19509 0 1 0 -0.19509 0 0.98079";

fn library(parts: &[(&str, Vec<String>)]) -> MemoryLibrary {
    let mut files: HashMap<String, String> = parts
        .iter()
        .map(|(name, lines)| {
            (
                format!("parts/{name}.dat"),
                std::iter::once(format!("0 {name}"))
                    .chain(std::iter::once(format!("0 Name: {name}.dat")))
                    .chain(lines.iter().cloned())
                    .collect::<Vec<_>>()
                    .join("\r\n"),
            )
        })
        .collect();
    files.insert("p/head.dat".to_string(), HEAD.to_string());
    MemoryLibrary { files }
}

fn lines(items: &[&str]) -> Vec<String> {
    items.iter().map(|line| (*line).to_string()).collect()
}

fn rational(numerator: i64, denominator: i64) -> ExactRational {
    ExactRational::ratio(numerator, denominator).expect("a nonzero denominator")
}

fn integer(value: i64) -> ExactRational {
    ExactRational::integer(value)
}

fn heads_at_reference_end(library: &MemoryLibrary, part: &str) -> RailHeads {
    let mut trees = TreeLibrary::new(library);
    let flat = trees
        .flat_polygons(part)
        .expect("the part is in the library");
    let line = scan_line_for(
        FloatPoint { x: -20.0, z: 0.0 },
        0.0,
        &[
            PlanPoint {
                x: integer(-20),
                z: integer(80),
            },
            PlanPoint {
                x: integer(-20),
                z: integer(-80),
            },
        ],
    );
    rail_heads_at_end(&flat, &line).expect("the part has a rail pair")
}

fn reference_line() -> brick_compile::rail_scan::ScanLine {
    scan_line_for(
        FloatPoint { x: -20.0, z: 0.0 },
        0.0,
        &[
            PlanPoint {
                x: integer(-20),
                z: integer(80),
            },
            PlanPoint {
                x: integer(-20),
                z: integer(-80),
            },
        ],
    )
}

fn rail_fixtures() -> MemoryLibrary {
    library(&[
        (
            "custom-rail",
            lines(&[
                "1 16 0 -16 50.015 20 0 0 0 1 0 0 0 3.115 head.dat",
                "1 16 0 -16 -50.015 20 0 0 0 1 0 0 0 3.115 head.dat",
                "4 16 -20 8 -80 20 8 -80 20 8 80 -20 8 80",
            ]),
        ),
        (
            "custom-split-rail",
            lines(&[
                "1 16 0 -16.5 50 20 0 0 0 1 0 0 0 3 head.dat",
                "1 16 0 -16 -50 20 0 0 0 1 0 0 0 3 head.dat",
                "4 16 -20 8 -80 20 8 -80 20 8 80 -20 8 80",
            ]),
        ),
        (
            "custom-long-rail",
            lines(&[
                "1 16 0 -16 50 200 0 0 0 1 0 0 0 3 head.dat",
                "1 16 0 -16 -50 200 0 0 0 1 0 0 0 3 head.dat",
                "4 16 -200 8 -80 200 8 -80 200 8 80 -200 8 80",
            ]),
        ),
    ])
}

#[test]
fn rail_centres_lie_exactly_where_the_scan_line_crosses_the_heads() {
    let library = rail_fixtures();
    let heads = heads_at_reference_end(&library, "custom-rail");
    let section = rail_section(&heads, &reference_line()).expect("the scan line finds a rail pair");
    assert_eq!(
        section.rail_centres,
        [rational(-10003, 200), rational(10003, 200)]
    );
    assert_eq!(section.rail_half_spacing, rational(10003, 200));
    assert_eq!(section.rail_centre_offset, integer(0));
}

#[test]
fn a_point_is_on_a_rail_head_by_the_exact_head_not_its_nearest_float64() {
    let library = rail_fixtures();
    let heads = heads_at_reference_end(&library, "custom-rail");
    let point = |z: f64| PlanPoint {
        x: integer(0),
        z: rational_from_f64(z),
    };
    let inner_edge_nearest: f64 = 46.9;
    assert!(!on_rail_head(&heads, &point(inner_edge_nearest)));
    assert!(on_rail_head(
        &heads,
        &point(f64::from_bits(inner_edge_nearest.to_bits() + 1))
    ));
}

#[test]
fn a_rail_pair_is_read_across_adjacent_levels_when_no_single_level_holds_both_heads() {
    let library = rail_fixtures();
    let heads = heads_at_reference_end(&library, "custom-split-rail");
    assert_eq!(heads.top_y.canonical(), "-16.5");
    let section = rail_section(&heads, &reference_line()).expect("the scan line finds a rail pair");
    assert_eq!(section.rail_half_spacing, integer(50));
}

#[test]
fn the_levels_a_scan_line_crosses_are_read_however_far_their_corners_are_from_the_end() {
    let library = rail_fixtures();
    let heads = heads_at_reference_end(&library, "custom-long-rail");
    assert_eq!(heads.top_y.canonical(), "-16");
    let section = rail_section(&heads, &reference_line()).expect("the scan line finds a rail pair");
    assert_eq!(section.rail_half_spacing, integer(50));
}

fn half_head(x_from: f64, x_to: f64, z_from: f64, z_to: f64) -> String {
    let x = (x_from + x_to) / 2.0;
    let z = (z_from + z_to) / 2.0;
    format!(
        "1 16 {x} -16 {z} {} 0 0 0 1 0 0 0 {} head.dat",
        (x_to - x_from) / 2.0,
        (z_to - z_from) / 2.0
    )
}

fn half_lapped_straight(inner: f64, outer: f64) -> Vec<String> {
    let middle = (inner + outer) / 2.0;
    vec![
        half_head(-166.5, 147.5, middle, outer),
        half_head(-147.5, 166.5, inner, middle),
        half_head(-147.5, 166.5, -outer, -middle),
        half_head(-166.5, 147.5, -middle, -inner),
        "4 16 -160 8 -80 160 8 -80 160 8 80 -160 8 80".to_string(),
        "4 16 -160 0 -80 -160 0 80 -160 8 80 -160 8 -80".to_string(),
        "4 16 160 0 -80 160 0 80 160 8 80 160 8 -80".to_string(),
    ]
}

fn end_rail_fixtures() -> MemoryLibrary {
    let mut nubbed = half_lapped_straight(47.0, 53.0);
    nubbed.push(half_head(-162.0, -155.0, -2.0, 2.0));
    nubbed.push(half_head(155.0, 162.0, -2.0, 2.0));
    library(&[
        ("user-straight", half_lapped_straight(47.0, 53.0)),
        (
            "user-turned-straight",
            vec![format!("1 16 0 0 0 {TURNED_11_25} user-straight.dat")],
        ),
        ("user-wide-heads", half_lapped_straight(46.5, 53.5)),
        (
            "user-turned-wide-heads",
            vec![format!("1 16 0 0 0 {TURNED_11_25} user-wide-heads.dat")],
        ),
        ("user-nearly-straight", half_lapped_straight(47.0002, 53.0)),
        ("user-nubbed-straight", nubbed),
    ])
}

fn end_rails(
    library: &MemoryLibrary,
    measured_on: &[&str],
    part: &str,
) -> Vec<(Option<String>, RailReason)> {
    let mut trees = TreeLibrary::new(library);
    let profiles: Vec<(String, Vec<(String, String)>)> = measured_on
        .iter()
        .filter_map(|measured| {
            let tree = trees
                .placement_tree(measured, true)
                .expect("a fixture part");
            let flat = flat_polygons_of(&tree);
            let ends = end_faces_of(&tree);
            measure_rail_profile(measured, &tree, &flat, &ends)
                .map(|profile| (profile.part, profile.rail_heads))
        })
        .collect();
    let rails = measured_rails(&profiles);
    let tree = trees.placement_tree(part, true).expect("a fixture part");
    let flat = flat_polygons_of(&tree);
    end_faces_of(&tree)
        .iter()
        .map(|end| {
            let rail = identify_end_rail(&flat, &end.line(), &rails, &[]);
            (rail.rail_part, rail.reason)
        })
        .collect()
}

fn rail_parts(rails: &[(Option<String>, RailReason)]) -> Vec<Option<&str>> {
    rails.iter().map(|(part, _)| part.as_deref()).collect()
}

#[test]
fn a_user_made_straights_half_lapped_heads_identify_to_the_rail_measured_on_it() {
    let library = end_rail_fixtures();
    let rails = end_rails(&library, &["user-straight"], "user-straight");
    assert_eq!(
        rail_parts(&rails),
        [Some("user-straight"), Some("user-straight")]
    );
}

#[test]
fn a_turned_part_whose_pose_does_not_certify_still_identifies_its_rails() {
    let library = end_rail_fixtures();
    let mut trees = TreeLibrary::new(&library);
    let tree = trees
        .placement_tree("user-turned-straight", true)
        .expect("a fixture part");
    let poses: Vec<EndPose> = end_faces_of(&tree).iter().map(EndPose::from).collect();
    let certified: Vec<bool> = relative_to_entry(&poses)
        .iter()
        .map(|end| end.field_certified)
        .collect();
    assert_eq!(certified, [false, false]);
    let rails = end_rails(
        &library,
        &["user-straight", "user-turned-straight"],
        "user-turned-straight",
    );
    assert_eq!(
        rail_parts(&rails),
        [Some("user-straight"), Some("user-straight")]
    );
}

#[test]
fn no_rail_is_recorded_when_none_lies_within_the_residual_and_the_nearest_is_named() {
    let library = end_rail_fixtures();
    let rails = end_rails(
        &library,
        &["user-straight", "user-turned-wide-heads"],
        "user-turned-wide-heads",
    );
    assert_eq!(rail_parts(&rails), [None, None]);
    let RailReason::Unmatched(Some((nearest, deviation))) = &rails[0].1 else {
        panic!("the wide heads match no measured rail: {:?}", rails[0].1);
    };
    assert_eq!(nearest, "user-straight");
    assert!(deviation.compare(&rational(1, 2)) != std::cmp::Ordering::Less);
    assert!(deviation.compare(&rational(6, 10)) == std::cmp::Ordering::Less);
}

#[test]
fn no_rail_is_recorded_when_two_measured_rails_lie_within_the_residual() {
    let library = end_rail_fixtures();
    let rails = end_rails(
        &library,
        &["user-straight", "user-nearly-straight"],
        "user-straight",
    );
    assert_eq!(rail_parts(&rails), [None, None]);
    assert!(rails
        .iter()
        .all(|(_, reason)| matches!(reason, RailReason::Ambiguous(2))));
}

#[test]
fn no_rail_is_recorded_when_the_end_faces_heads_do_not_close_to_two_bands() {
    let library = end_rail_fixtures();
    let rails = end_rails(
        &library,
        &["user-straight", "user-nubbed-straight"],
        "user-nubbed-straight",
    );
    assert_eq!(rail_parts(&rails), [None, None]);
    assert!(matches!(rails[0].1, RailReason::BandCount(3)));
}

fn partial_rail(near_head_centre_x: f64, near_head_half_length: f64) -> Vec<String> {
    vec![
        format!(
            "1 16 {near_head_centre_x} -16 -50 {near_head_half_length} 0 0 0 1 0 0 0 3 head.dat"
        ),
        "1 16 4 -16 50 5 0 0 0 1 0 0 0 3 head.dat".to_string(),
    ]
}

fn fit(part: &str) -> Result<FittedPath, String> {
    let library = library(&[
        ("custom-rail-four-fifths", partial_rail(3.0, 4.0)),
        ("custom-rail-three-fifths", partial_rail(2.0, 3.0)),
    ]);
    let heads = heads_at_reference_end(&library, part);
    let identity = |point: FloatPoint| point;
    fit_route_path(
        &heads,
        &identity,
        RoutePose {
            x: 0.0,
            z: 0.0,
            heading: 0.0,
        },
        RoutePose {
            x: 8.0,
            z: 0.0,
            heading: 0.0,
        },
        50.0,
    )
    .map_err(|failure| no_path_message(part, &failure))
}

#[test]
fn a_family_whose_worse_rail_is_on_rail_heads_for_four_of_five_samples_is_kept() {
    let path = fit("custom-rail-four-fifths").expect("four of five samples is enough");
    assert_eq!(path.family.name(), "straight");
    assert_eq!(path.rail_coverage, [rational(4, 5), integer(1)]);
}

#[test]
fn a_family_whose_worse_rail_is_on_rail_heads_for_three_of_five_samples_is_refused() {
    assert_eq!(
        fit("custom-rail-three-fifths").err().as_deref(),
        Some("custom-rail-three-fifths: no path family keeps both rails on rail heads (straight 0.600)")
    );
}

fn clip_end_faces(notch_from: f64) -> Vec<String> {
    let quad = |x: f64, (z0, z1): (f64, f64), (y0, y1): (f64, f64)| {
        format!("4 16 {x} {y0} {z0} {x} {y0} {z1} {x} {y1} {z1} {x} {y1} {z0}")
    };
    let face = |x: f64, side: f64| {
        vec![
            quad(x, (-80.0 * side, -30.0 * side), (0.0, 8.0)),
            quad(x, (-10.0 * side, 10.0 * side), (0.0, 8.0)),
            quad(x, (notch_from * side, 80.0 * side), (3.0, 8.0)),
        ]
    };
    face(-160.0, 1.0)
        .into_iter()
        .chain(face(160.0, -1.0))
        .collect()
}

fn clip_straight(inner: f64, outer: f64, notch_from: f64) -> Vec<String> {
    let mut lines: Vec<String> = half_lapped_straight(inner, outer)
        .into_iter()
        .filter(|line| !line.starts_with("4 16 -160 0") && !line.starts_with("4 16 160 0"))
        .collect();
    lines.extend(clip_end_faces(notch_from));
    lines
}

fn clip_fixtures() -> MemoryLibrary {
    library(&[
        ("clip-straight", clip_straight(47.0, 53.0, 30.0)),
        (
            "user-turned-clip-straight",
            vec![format!("1 16 40 0 -20 {TURNED_11_25} clip-straight.dat")],
        ),
        ("narrow-notch-straight", clip_straight(47.0, 53.0, 35.0)),
        ("wide-head-clip-straight", clip_straight(46.5, 53.5, 30.0)),
    ])
}

fn end_shapes(library: &MemoryLibrary, part: &str) -> Vec<EndShape> {
    let mut trees = TreeLibrary::new(library);
    let tree = trees.placement_tree(part, true).expect("a fixture part");
    let flat = flat_polygons_of(&tree);
    end_faces_of(&tree)
        .iter()
        .map(|end| end_shape(&tree, &flat, end))
        .collect()
}

#[test]
fn ends_cut_from_one_mould_interlock_though_the_half_turn_never_lays_a_clip_face_on_itself() {
    let library = clip_fixtures();
    let pieces: Vec<Vec<EndShape>> = [
        "clip-straight",
        "user-turned-clip-straight",
        "narrow-notch-straight",
        "wide-head-clip-straight",
    ]
    .iter()
    .map(|part| end_shapes(&library, part))
    .collect();
    assert!(pieces.iter().all(|ends| ends.len() == 2));

    let classes = interlock_classes(&pieces);

    assert_eq!(classes.class_of, vec![0, 0, 1, 2]);
    assert_eq!(classes.shapes.len(), 2);
    assert_eq!(classes.shapes[0].mirror_difference, integer(300));
    assert_eq!(classes.differences, vec![(0, 1, integer(25))]);
}

const NINE_VOLT_INNER: f64 = 47.375;
const NINE_VOLT_OUTER: f64 = 53.625;
const CLIP_NOTCH: f64 = 30.0;

fn placed_straight(x: &str, y: &str) -> String {
    format!("1 16 {x} {y} 0 1 0 0 0 1 0 0 0 1 rail-straight.dat")
}

const CONTACT_COLOR: &str = "494";
const PLAIN_RAIL_COLOR: &str = "72";
const CONTACT_COLORS: [u32; 2] = [494, 495];

fn heads_drawn_in(lines: Vec<String>, color: &str, side: impl Fn(&str) -> bool) -> Vec<String> {
    lines
        .into_iter()
        .map(|line| match line.strip_prefix("1 16 ") {
            Some(rest) if line.ends_with("head.dat") && side(rest) => format!("1 {color} {rest}"),
            _ => line,
        })
        .collect()
}

fn on_positive_side(rest: &str) -> bool {
    rest.split_whitespace()
        .nth(2)
        .and_then(|z| z.parse::<f64>().ok())
        .is_some_and(|z| z > 0.0)
}

fn import_fixtures() -> MemoryLibrary {
    let straight = || clip_straight(NINE_VOLT_INNER, NINE_VOLT_OUTER, CLIP_NOTCH);
    library(&[
        (
            "my-contact-straight",
            heads_drawn_in(straight(), CONTACT_COLOR, |_| true),
        ),
        (
            "my-one-contact-rail",
            heads_drawn_in(straight(), CONTACT_COLOR, on_positive_side),
        ),
        (
            "my-two-colour-rails",
            heads_drawn_in(straight(), PLAIN_RAIL_COLOR, on_positive_side),
        ),
        (
            "my-recoloured-straight",
            vec![format!(
                "1 {CONTACT_COLOR} 0 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat"
            )],
        ),
        (
            "rail-straight",
            clip_straight(NINE_VOLT_INNER, NINE_VOLT_OUTER, CLIP_NOTCH),
        ),
        (
            "my-straight",
            clip_straight(NINE_VOLT_INNER, NINE_VOLT_OUTER, CLIP_NOTCH),
        ),
        (
            "my-narrow-notch-straight",
            clip_straight(NINE_VOLT_INNER, NINE_VOLT_OUTER, 35.0),
        ),
        ("my-close-rails", clip_straight(20.0, 26.0, CLIP_NOTCH)),
        (
            "my-raised-shortcut",
            vec![placed_straight("0", "0"), placed_straight("320", "-8")],
        ),
        (
            "my-shortcut-off-the-lattice",
            vec![placed_straight("0", "0"), placed_straight("320.001", "0")],
        ),
        (
            "my-nested-shortcut",
            vec!["1 16 640 0 0 0 0 1 0 1 0 -1 0 0 my-raised-shortcut.dat".to_string()],
        ),
        (
            "my-brick",
            lines(&["4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10"]),
        ),
    ])
}

fn no_vendor_sources(_: &Value) -> Result<MemoryLibrary, String> {
    Err("no vendor sources".to_string())
}

fn surfaces_json(surfaces: &[RollingSurface]) -> Value {
    json!(surfaces
        .iter()
        .map(|surface| json!({
            "axis": surface.axis,
            "at": surface.at,
            "from": brick_compile::rolling::step_json(&surface.from),
            "to": brick_compile::rolling::step_json(&surface.to),
            "radii": surface.radii.each_ref().map(brick_compile::rolling::step_json),
        }))
        .collect::<Vec<_>>())
}

fn imported_rows(library: &MemoryLibrary, parts: &[&str]) -> Vec<Value> {
    let catalog = track_geometry(
        &json!({ "op": "catalog", "parts": ["rail-straight"], "contactColors": CONTACT_COLORS }),
        library,
        &no_vendor_sources,
    )
    .expect("the fixture catalog builds");
    let inner = NINE_VOLT_INNER.to_string();
    let outer = NINE_VOLT_OUTER.to_string();
    let request = json!({
        "op": "import-pieces",
        "parts": parts,
        "catalogParts": ["rail-straight"],
        "contactColors": CONTACT_COLORS,
        "rails": [{
            "part": "rail-straight",
            "heads": [[format!("-{outer}"), format!("-{inner}")], [inner, outer]],
        }],
        "wheelsets": [{
            "surfaces": surfaces_json(&mirrored(0, [-544, 0], &TRAIN_WHEELSET)),
            "wheelset": 0,
        }],
        "interlock": catalog["interlock"],
    });
    let rows =
        track_geometry(&request, library, &no_vendor_sources).expect("import-pieces answers");
    rows.as_array().expect("one row a part").clone()
}

fn gate_reasons(row: &Value) -> Vec<Value> {
    row["gate"]
        .as_array()
        .expect("a gate verdict an end")
        .iter()
        .map(|end| end["reason"].clone())
        .collect()
}

fn placed_matrices(row: &Value) -> Vec<(String, Vec<String>)> {
    row["placed"]
        .as_array()
        .expect("the catalog parts the part places")
        .iter()
        .map(|placed| {
            let matrix = placed["matrix"]
                .as_array()
                .expect("twelve entries")
                .iter()
                .map(|entry| entry.as_str().expect("an exact decimal").to_string())
                .collect();
            (placed["part"].as_str().expect("a part").to_string(), matrix)
        })
        .collect()
}

fn row_matrix(entries: [&str; 12]) -> Vec<String> {
    entries.iter().map(|entry| (*entry).to_string()).collect()
}

fn named_only_fixtures() -> MemoryLibrary {
    let mut library = import_fixtures();
    library.files.insert(
        "parts/my-named-straight.dat".to_string(),
        std::iter::once("0 Name: my-named-straight.dat".to_string())
            .chain(clip_straight(NINE_VOLT_INNER, NINE_VOLT_OUTER, CLIP_NOTCH))
            .collect::<Vec<_>>()
            .join("\r\n"),
    );
    library
}

#[test]
fn a_user_made_straight_whose_header_has_only_a_name_line_is_titled_by_that_name() {
    let library = named_only_fixtures();
    let catalog = track_geometry(
        &json!({ "op": "catalog", "parts": ["rail-straight", "my-named-straight"] }),
        &library,
        &no_vendor_sources,
    )
    .expect("the catalog builds");
    let imported = imported_rows(&library, &["my-named-straight"]);
    assert_eq!(
        [
            catalog["pieces"][1]["title"].clone(),
            imported[0]["piece"]["title"].clone()
        ],
        [
            json!("my-named-straight.dat"),
            json!("my-named-straight.dat")
        ]
    );
}

fn my_straight_with_a_lever_at(z: &str) -> Vec<String> {
    vec![
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat".to_string(),
        format!("1 16 0 8 {z} 1 0 0 0 1 0 0 0 1 my-brick.dat"),
    ]
}

#[test]
fn a_user_made_straight_whose_ends_interlock_with_the_catalogs_takes_its_system() {
    let rows = imported_rows(&import_fixtures(), &["my-straight"]);
    let row = &rows[0];
    assert_eq!(row["faceEnds"], json!(2));
    assert_eq!(gate_reasons(row), [Value::Null, Value::Null]);
    assert_eq!(row["piece"]["kind"], json!("straight"));
    assert_eq!(row["piece"]["status"], json!("unverified"));
    assert!(row["piece"]["connectors"]
        .as_array()
        .expect("two ends")
        .iter()
        .all(|connector| connector["status"] == json!("unverified")));
    assert_eq!(row["system"], json!({ "catalog": "rail-straight" }));
}

#[test]
fn a_user_made_straight_whose_ends_interlock_with_nothing_published_names_its_own_system() {
    let rows = imported_rows(
        &import_fixtures(),
        &["my-narrow-notch-straight", "my-straight"],
    );
    assert_eq!(
        rows[0]["system"],
        json!({ "own": "my-narrow-notch-straight" })
    );
    assert_eq!(rows[1]["system"], json!({ "catalog": "rail-straight" }));
}

#[test]
fn rails_too_close_for_any_railway_wheelset_of_the_pool_are_built_but_given_no_system() {
    let rows = imported_rows(&import_fixtures(), &["my-close-rails"]);
    let row = &rows[0];
    let refused = json!("no railway wheelset of the pool rides its rail heads");
    assert_eq!(gate_reasons(row), [refused.clone(), refused]);
    assert!(row["gate"]
        .as_array()
        .expect("two ends")
        .iter()
        .all(|end| end["riders"] == json!([])));
    assert_eq!(row.get("system"), None);
}

fn turned_half_way_round(element: &str) -> MemoryLibrary {
    let mut files = common::fixture_library().0;
    let drawn = files
        .remove(&format!("parts/{element}.dat"))
        .expect("a pinned element");
    files.insert("parts/my-track.dat".to_string(), drawn);
    files.extend(import_fixtures().files);
    files.insert(
        "parts/my-turned-track.dat".to_string(),
        "0 My own track\n0 Name: my-turned-track.dat\n1 16 0 0 0 -1 0 0 0 1 0 0 0 -1 my-track.dat\n"
            .to_string(),
    );
    MemoryLibrary { files }
}

#[test]
fn a_users_own_switch_drawn_with_its_points_at_the_far_end_is_a_switch_entered_at_its_points() {
    let rows = imported_rows(&turned_half_way_round("75542-f2"), &["my-turned-track"]);
    let row = &rows[0];
    assert_eq!(row.get("refusal"), None);
    assert_eq!(row["piece"]["kind"], json!("switch"));
    let headings: Vec<&Value> = row["piece"]["connectors"]
        .as_array()
        .expect("three ends")
        .iter()
        .map(|end| &end["heading"])
        .collect();
    assert_eq!(headings[..2], [&json!(8), &json!(0)]);
}

type DrawnEnd = (f64, f64, f64);

struct DrawnPiece {
    ends: Vec<DrawnEnd>,
    routes: Vec<Vec<DrawnEnd>>,
}

fn turning(start: DrawnEnd, radius: f64, sweep: f64) -> Vec<DrawnEnd> {
    let (x, z, heading) = start;
    let side = sweep.signum();
    (0..=60)
        .map(|step| heading + sweep * f64::from(step) / 60.0)
        .map(|at| {
            (
                x + side * radius * (sin(at) - sin(heading)),
                z - side * radius * (cos(at) - cos(heading)),
                at,
            )
        })
        .collect()
}

fn beside((x, z, heading): DrawnEnd, along: f64, side: f64) -> (f64, f64) {
    (
        x + along * cos(heading) - side * sin(heading),
        z + along * sin(heading) + side * cos(heading),
    )
}

fn drawn(piece: &DrawnPiece) -> Vec<String> {
    let rails = piece.routes.iter().flat_map(|route| {
        route.windows(2).flat_map(|step| {
            [(-53.0, -47.0), (47.0, 53.0)].map(|(low, high)| {
                let corners = [
                    beside(step[0], 0.0, low),
                    beside(step[1], 0.0, low),
                    beside(step[1], 0.0, high),
                    beside(step[0], 0.0, high),
                ];
                let corners = corners.map(|(x, z)| format!("{x:.6} -16 {z:.6}"));
                format!("4 16 {}", corners.join(" "))
            })
        })
    });
    let faces = piece.ends.iter().map(|&(x, z, heading)| {
        let (sine, cosine) = (sin(heading), cos(heading));
        format!(
            "1 16 {x:.6} 0 {z:.6} {cosine:.9} 0 {:.9} 0 1 0 {sine:.9} 0 {cosine:.9} my-end.dat",
            -sine
        )
    });
    rails.chain(faces).collect()
}

fn crossover(length: f64, from: f64, to: f64) -> Vec<DrawnEnd> {
    let across = to - from;
    let radius = (length * length + across * across) / (4.0 * across.abs());
    let sweep = across.signum() * 2.0 * atan2(across.abs(), length);
    let mut route = turning((-length / 2.0, from, 0.0), radius, sweep);
    let middle = *route.last().expect("the drawn arc has points");
    route.extend(turning(middle, radius, -sweep));
    route
}

fn away((x, z, heading): DrawnEnd) -> DrawnEnd {
    (x, z, heading + PI)
}

fn drawn_track() -> MemoryLibrary {
    let mut library = import_fixtures();
    let end = lines(&[
        "4 16 0 0 -80 0 0 80 0 8 80 0 8 -80",
        "4 16 0 8 -80 0 8 80 40 8 80 40 8 -80",
        "4 16 0 -16 -53 1 -16 -53 1 -16 -47 0 -16 -47",
        "4 16 0 -16 47 1 -16 47 1 -16 53 0 -16 53",
    ]);
    library
        .files
        .extend(self::library(&[("my-end", end)]).files);
    let straight = |z: f64| vec![(-320.0, z, 0.0), (320.0, z, 0.0)];
    let bend = |sweep: f64| turning((-320.0, 0.0, 0.0), 800.0, sweep);
    let last = |route: &Vec<DrawnEnd>| away(*route.last().expect("a route has points"));
    let points = (-320.0, 0.0, 0.0);
    let leg = |sweep: f64| {
        let mut route = bend(sweep);
        let end = *route.last().expect("the drawn arc has points");
        let (x, z) = beside(end, 320.0, 0.0);
        route.push((x, z, sweep));
        route
    };
    let three_way = [leg(-PI / 8.0), straight(0.0), leg(PI / 8.0)];
    let wide = bend(PI / 4.0);
    let lean = PI / 8.0;
    let radius = (960.0 * sin(lean) - 320.0 * cos(lean)) / (2.0 * (1.0 - cos(lean)));
    let mut diagonal = turning((-480.0, -160.0, 0.0), radius, lean);
    let far_half = turning((480.0, 160.0, PI), radius, lean);
    diagonal.extend(far_half.into_iter().rev().map(away));
    let pieces = [
        (
            "my-wide-curve",
            DrawnPiece {
                ends: vec![points, last(&wide)],
                routes: vec![wide],
            },
        ),
        (
            "my-three-way",
            DrawnPiece {
                ends: three_way.iter().map(last).chain([points]).collect(),
                routes: three_way.to_vec(),
            },
        ),
        (
            "my-double-crossover",
            DrawnPiece {
                ends: [-160.0, 160.0]
                    .iter()
                    .flat_map(|&z| [(-320.0, z, 0.0), (320.0, z, PI)])
                    .collect(),
                routes: vec![
                    straight(-160.0),
                    straight(160.0),
                    crossover(640.0, -160.0, 160.0),
                    crossover(640.0, 160.0, -160.0),
                ],
            },
        ),
        (
            "my-parallel-pair",
            DrawnPiece {
                ends: [-160.0, 160.0]
                    .iter()
                    .flat_map(|&z| [(-320.0, z, 0.0), (320.0, z, PI)])
                    .collect(),
                routes: vec![straight(-160.0), straight(160.0)],
            },
        ),
        (
            "my-diagonal-crossover",
            DrawnPiece {
                ends: vec![(-480.0, -160.0, 0.0), (480.0, 160.0, PI)],
                routes: vec![diagonal],
            },
        ),
    ];
    for (name, piece) in pieces {
        library
            .files
            .extend(self::library(&[(name, drawn(&piece))]).files);
    }
    library
}

const TONGUE_STEPS: std::ops::Range<usize> = 25..33;
const TONGUE_SWING: f64 = PI / 60.0;

fn placed(file: &str, [x, z]: [f64; 2], turn: f64) -> String {
    let (sine, cosine) = (sin(turn), cos(turn));
    format!(
        "1 16 {x:.9} 0 {z:.9} {cosine:.9} 0 {sine:.9} 0 1 0 {:.9} 0 {cosine:.9} {file}.dat",
        -sine
    )
}

fn my_points() -> MemoryLibrary {
    let mut library = drawn_track();
    let points = (-320.0, 0.0, 0.0);
    let through = vec![points, (320.0, 0.0, 0.0)];
    let mut branch = turning(points, 800.0, PI / 8.0);
    let (x, z) = beside(
        *branch.last().expect("the drawn arc has points"),
        320.0,
        0.0,
    );
    branch.push((x, z, PI / 8.0));
    let ends = [&through, &branch].map(|route| away(*route.last().expect("a route has points")));
    let through_lines = 2 * (through.len() - 1);
    let on_tongue = |line: usize| {
        line >= through_lines
            && line.is_multiple_of(2)
            && TONGUE_STEPS.contains(&((line - through_lines) / 2))
    };
    let (tongue, body): (Vec<_>, Vec<_>) = drawn(&DrawnPiece {
        ends: [points].into_iter().chain(ends).collect(),
        routes: vec![through, branch],
    })
    .into_iter()
    .enumerate()
    .partition(|(line, _)| on_tongue(*line));
    let only_lines = |numbered: Vec<(usize, String)>| numbered.into_iter().map(|(_, line)| line);
    let (pivot, _, _) = points;
    let swung = [pivot * (1.0 - cos(TONGUE_SWING)), pivot * sin(TONGUE_SWING)];
    let position = |tongue_at: [f64; 2], swing: f64| {
        vec![
            placed("my-points-body", [0.0, 0.0], 0.0),
            placed("my-tongue", tongue_at, swing),
        ]
    };
    library.files.extend(
        self::library(&[
            ("my-points-body", only_lines(body).collect()),
            ("my-tongue", only_lines(tongue).collect()),
            ("my-points-closed", position(swung, TONGUE_SWING)),
            ("my-points-thrown", position([0.0, 0.0], 0.0)),
            ("my-lever-near", my_straight_with_a_lever_at("120")),
            ("my-lever-far", my_straight_with_a_lever_at("140")),
        ])
        .files,
    );
    library
}

#[test]
fn a_file_reposes_another_only_when_both_place_the_same_files_in_one_order_and_one_in_another_pose()
{
    let mut library = my_points();
    let mut lever_first = my_straight_with_a_lever_at("140");
    lever_first.reverse();
    library
        .files
        .extend(self::library(&[("my-lever-first", lever_first)]).files);
    let mut trees = TreeLibrary::new(&library);
    let mut tree = |part: &str| trees.placement_tree(part, true).expect("a fixture part");
    let [near, far, first, closed, thrown] = [
        "my-lever-near",
        "my-lever-far",
        "my-lever-first",
        "my-points-closed",
        "my-points-thrown",
    ]
    .map(&mut tree);
    assert!(near.reposes(&far) && far.reposes(&near));
    assert!(closed.reposes(&thrown) && thrown.reposes(&closed));
    assert!(!near.reposes(&near));
    assert!(!near.reposes(&first) && !first.reposes(&far));
    assert!(!near.reposes(&closed) && !thrown.reposes(&far));
}

#[test]
fn positions_of_a_users_own_points_set_the_route_their_tongue_lies_along_and_a_lever_clear_of_the_heads_sets_none(
) {
    let catalog = track_geometry(
        &json!({
            "op": "catalog",
            "parts": ["rail-straight", "my-lever-near", "my-lever-far", "my-points-closed", "my-points-thrown"],
        }),
        &my_points(),
        &no_vendor_sources,
    )
    .expect("the catalog builds");
    let pieces = catalog["pieces"].as_array().expect("five pieces");
    let routes: Vec<(u64, u64)> = pieces[3]["routes"]
        .as_array()
        .expect("the points' routes")
        .iter()
        .map(|route| {
            (
                route["from"].as_u64().unwrap_or(9),
                route["to"].as_u64().unwrap_or(9),
            )
        })
        .collect();
    assert_eq!(routes, [(0, 1), (0, 2)]);
    let forms: Vec<&Value> = pieces.iter().map(|piece| &piece["form"]).collect();
    assert_eq!(
        forms,
        [
            &Value::Null,
            &Value::Null,
            &Value::Null,
            &json!({ "others": ["my-points-thrown"], "setRoute": 0 }),
            &json!({ "others": ["my-points-closed"], "setRoute": 1 }),
        ]
    );
}

fn shape_of(row: &Value) -> (Value, usize, Vec<(u64, u64)>) {
    let piece = &row["piece"];
    let end = |route: &Value, key: &str| route[key].as_u64().expect("an end's index");
    (
        piece["kind"].clone(),
        piece["connectors"].as_array().map_or(0, Vec::len),
        piece["routes"].as_array().map_or_else(Vec::new, |routes| {
            routes
                .iter()
                .map(|r| (end(r, "from"), end(r, "to")))
                .collect()
        }),
    )
}

#[test]
fn a_users_own_track_runs_wherever_its_rail_heads_do() {
    let parts = [
        "my-wide-curve",
        "my-three-way",
        "my-double-crossover",
        "my-parallel-pair",
        "my-diagonal-crossover",
    ];
    let rows = imported_rows(&drawn_track(), &parts);
    let refusals: Vec<Option<&Value>> = rows.iter().map(|row| row.get("refusal")).collect();
    assert_eq!(refusals, [None; 5]);
    let shapes: Vec<_> = rows.iter().map(shape_of).collect();
    assert_eq!(
        shapes,
        [
            (json!("curve"), 2, vec![(0, 1)]),
            (json!("switch"), 4, vec![(0, 1), (0, 2), (0, 3)]),
            (json!("switch"), 4, vec![(0, 1), (0, 2), (1, 3), (2, 3)]),
            (json!("crossing"), 4, vec![(0, 1), (2, 3)]),
            (json!("straight"), 2, vec![(0, 1)]),
        ]
    );
}

#[test]
fn a_part_with_no_end_faces_gets_no_gate_and_no_piece() {
    let rows = imported_rows(&import_fixtures(), &["my-brick"]);
    assert_eq!(rows[0]["faceEnds"], json!(0));
    assert_eq!(rows[0]["placed"], json!([]));
    assert_eq!(rows[0].get("piece"), None);
}

#[test]
fn a_part_that_places_catalog_track_is_read_as_those_pieces_and_never_built_or_gated() {
    let rows = imported_rows(
        &import_fixtures(),
        &["my-raised-shortcut", "my-shortcut-off-the-lattice"],
    );
    for row in &rows {
        assert_eq!(row["gate"], json!([]));
        assert_eq!(row.get("piece"), None);
        assert_eq!(row.get("refusal"), None);
        assert_eq!(row.get("system"), None);
        assert_eq!(placed_matrices(row).len(), 2);
    }
}

#[test]
fn the_library_survey_lists_parts_with_end_faces_or_placed_catalog_track_and_nothing_else() {
    let library = import_fixtures();
    let rows = track_geometry(
        &json!({
            "op": "library-survey",
            "parts": ["rail-straight", "my-brick", "my-nested-shortcut", "missing-part"],
            "catalogParts": ["rail-straight"],
        }),
        &library,
        &no_vendor_sources,
    )
    .expect("the survey answers");
    let rows = rows.as_array().expect("one row a listed part");
    let summary: Vec<(String, Value, usize)> = rows
        .iter()
        .map(|row| {
            (
                row["part"].as_str().expect("a part").to_string(),
                row["faceEnds"].clone(),
                row["placed"].as_array().map_or(0, Vec::len),
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("rail-straight".to_string(), json!(2), 0),
            ("my-nested-shortcut".to_string(), json!(2), 2),
            ("missing-part".to_string(), Value::Null, 0),
        ]
    );
    assert!(rows[2]["error"].is_string());
}

#[test]
fn the_catalog_parts_a_part_places_are_listed_at_their_exact_y_up_poses() {
    let rows = imported_rows(
        &import_fixtures(),
        &[
            "my-raised-shortcut",
            "my-shortcut-off-the-lattice",
            "my-nested-shortcut",
        ],
    );
    let straight = "rail-straight".to_string();
    assert_eq!(
        placed_matrices(&rows[0]),
        [
            (
                straight.clone(),
                row_matrix(["1", "0", "0", "0", "0", "1", "0", "0", "0", "0", "1", "0"])
            ),
            (
                straight.clone(),
                row_matrix(["1", "0", "0", "320", "0", "1", "0", "8", "0", "0", "1", "0"])
            ),
        ]
    );
    assert_eq!(
        placed_matrices(&rows[1])[1],
        (
            straight.clone(),
            row_matrix(["1", "0", "0", "320.001", "0", "1", "0", "0", "0", "0", "1", "0"])
        )
    );
    assert_eq!(
        placed_matrices(&rows[2]),
        [
            (
                straight.clone(),
                row_matrix(["0", "0", "-1", "640", "0", "1", "0", "0", "1", "0", "0", "0"])
            ),
            (
                straight,
                row_matrix(["0", "0", "-1", "640", "0", "1", "0", "8", "1", "0", "0", "320"])
            ),
        ]
    );
}

fn rail_colors(row: &Value) -> Vec<Value> {
    connector_values(row, "railColor")
}

fn connector_values(row: &Value, key: &str) -> Vec<Value> {
    row["piece"]["connectors"]
        .as_array()
        .expect("the built piece's connectors")
        .iter()
        .map(|connector| connector[key].clone())
        .collect()
}

#[test]
fn each_end_records_the_colour_its_rail_heads_are_drawn_in_or_the_one_contact_colour_among_several_and_otherwise_why_it_has_none(
) {
    let rows = imported_rows(
        &import_fixtures(),
        &[
            "my-straight",
            "my-contact-straight",
            "my-recoloured-straight",
            "my-one-contact-rail",
            "my-two-colour-rails",
        ],
    );
    let contact = json!(494);
    let none = vec![Value::Null, Value::Null];
    let mixed = json!({ "kind": "mixed-heads", "colors": [16, 72] });
    assert_eq!(
        rows.iter()
            .map(|row| (rail_colors(row), connector_values(row, "railColorReason")))
            .collect::<Vec<_>>(),
        vec![
            (vec![json!(16), json!(16)], none.clone()),
            (vec![contact.clone(), contact.clone()], none.clone()),
            (vec![contact.clone(), contact.clone()], none.clone()),
            (vec![contact.clone(), contact], none.clone()),
            (none, vec![mixed.clone(), mixed]),
        ]
    );
}

fn my_curve(radius: f64, turn_degrees: f64) -> Vec<String> {
    const FACETS: u32 = 16;
    let at = |across: f64, step: u32, y: f64| {
        let angle = turn_degrees.to_radians() * f64::from(step) / f64::from(FACETS);
        format!(
            "{} {y} {}",
            (radius + across) * brick_math::trig::cos(angle),
            (radius + across) * brick_math::trig::sin(angle)
        )
    };
    let bands = [
        (-80.0, -NINE_VOLT_OUTER, 3.0),
        (-NINE_VOLT_OUTER, -NINE_VOLT_INNER, 0.0),
        (-NINE_VOLT_INNER, NINE_VOLT_INNER, 3.0),
        (NINE_VOLT_INNER, NINE_VOLT_OUTER, 0.0),
        (NINE_VOLT_OUTER, 80.0, 3.0),
    ];
    bands
        .iter()
        .flat_map(|&(from, to, y)| {
            let tops = (0..FACETS).map(move |step| {
                let next = step + 1;
                format!(
                    "4 16 {} {} {} {}",
                    at(from, step, y),
                    at(to, step, y),
                    at(to, next, y),
                    at(from, next, y)
                )
            });
            let ends = [0, FACETS].map(|step| {
                format!(
                    "4 16 {} {} {} {}",
                    at(from, step, y),
                    at(to, step, y),
                    at(to, step, 8.0),
                    at(from, step, 8.0)
                )
            });
            tops.chain(ends)
        })
        .collect()
}

#[test]
fn a_user_made_curve_a_train_rides_says_why_it_is_not_track_and_one_that_joins_is_track() {
    let mut library = import_fixtures();
    for (name, radius, turn) in [
        ("my-joining-curve", 1600.0, 22.5),
        ("my-odd-radius-curve", 1610.0, 22.5),
        ("my-odd-turn-curve", 1600.0, 20.0),
        ("my-half-step-curve", 1600.0, 11.25),
    ] {
        library.files.insert(
            format!("parts/{name}.dat"),
            my_curve(radius, turn).join("\r\n"),
        );
    }
    let rows = imported_rows(
        &library,
        &[
            "my-joining-curve",
            "my-odd-radius-curve",
            "my-odd-turn-curve",
            "my-half-step-curve",
        ],
    );
    assert_eq!(rows[0]["refusal"], json!(null), "{}", rows[0]);
    assert!(rows[0]["piece"].is_object(), "{}", rows[0]);
    let refusals: Vec<&Value> = rows[1..].iter().map(|row| &row["refusal"]).collect();
    assert_eq!(
        refusals,
        [
            &json!("its radius isn't a whole number of studs"),
            &json!("it doesn't turn a whole number of sixteenths of a circle"),
            &json!("it turns a half step of a sixteenth of a circle, and track joins only at whole ones"),
        ]
    );
}
