use std::collections::HashMap;

use brick_compile::end_faces::end_faces_of;
use brick_compile::end_rails::{
    identify_end_rail, measured_rails, midpoint_of, rational_from_f64, EndFaceLine, RailReason,
};
use brick_compile::exact::ExactRational;
use brick_compile::exact_tree::{flat_polygons_of, PlanPoint, TreeLibrary};
use brick_compile::flatten::Library;
use brick_compile::interlock::{end_shape, interlock_classes, EndShape};
use brick_compile::rail_profile::measure_rail_profile;
use brick_compile::rail_scan::{on_rail_head, rail_heads_at_end, rail_section, RailHeads};
use brick_compile::track_ends::{relative_to_entry, EndPose};
use brick_compile::track_paths::{fit_route_path, FittedPath, FloatPoint, RoutePose};
use brick_compile::track_piece::{no_path_message, scan_line_for};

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
            let rail = identify_end_rail(
                &flat,
                &EndFaceLine {
                    centre: midpoint_of(&end.face),
                    outward: end.outward,
                    extremes: end.face.clone(),
                },
                &rails,
            );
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
