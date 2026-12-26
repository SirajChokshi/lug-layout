use std::fs;
use std::path::Path;

use brick_math::zeta16::normalize_heading;
use brick_track::{Exchange, LaidAt, WidePose};
use serde_json::Value;

fn catalog() -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/verified-facts/track-catalog.json");
    serde_json::from_str(&fs::read_to_string(path).expect("the verified track catalog exists"))
        .expect("the verified track catalog is JSON")
}

fn pose(coefficients: [i128; 8], heading: i64) -> WidePose {
    WidePose {
        position: coefficients,
        heading,
    }
}

fn ends_of(catalog: &Value, id: &str) -> Vec<WidePose> {
    let piece = catalog["pieces"]
        .as_array()
        .expect("a piece list")
        .iter()
        .find(|piece| piece["id"] == id)
        .unwrap_or_else(|| panic!("{id} is in the verified catalog"));
    piece["connectors"]
        .as_array()
        .expect("a connector list")
        .iter()
        .map(|end| {
            let mut coefficients = [0; 8];
            for (coefficient, written) in coefficients.iter_mut().zip(
                end["coefficients"]
                    .as_array()
                    .expect("eight coefficients written as text"),
            ) {
                *coefficient = written
                    .as_str()
                    .and_then(|text| text.parse().ok())
                    .expect("an integer coefficient");
            }
            pose(coefficients, end["heading"].as_i64().expect("a heading"))
        })
        .collect()
}

fn reframed(ends: &[WidePose], frame: &WidePose) -> Vec<WidePose> {
    ends.iter().rev().map(|end| frame.then(end)).collect()
}

fn world_ends(ends: &[WidePose], laid: &LaidAt) -> Vec<(WidePose, i32)> {
    let mut out: Vec<(WidePose, i32)> = ends
        .iter()
        .enumerate()
        .map(|(index, end)| {
            let placed = laid.placement.then(end);
            let plates = laid.y_plates + if index == 1 { laid.rise } else { 0 };
            (
                pose(placed.position, normalize_heading(placed.heading)),
                plates,
            )
        })
        .collect();
    out.sort_by_key(|(end, plates)| (*plates, end.position, end.heading));
    out
}

const OFF_GRID: [i128; 8] = [3, 1, 0, -2, 5, 0, 1, 0];
const FAR_AWAY: [i128; 8] = [1 << 40, -(1 << 39), 7, 0, 1 << 38, 0, -3, 1];

#[test]
fn a_laid_piece_swaps_for_another_only_where_every_end_lands_on_one_of_its_ends_at_that_height() {
    let catalog = catalog();
    let straight = ends_of(&catalog, "ldraw:74746");
    let curve = ends_of(&catalog, "ldraw:74747");
    let custom_frame = pose([5, 0, 0, 0, -3, 0, 0, 0], 3);
    let custom_straight = reframed(&straight, &custom_frame);
    let custom_curve = reframed(&curve, &custom_frame);
    let custom_fork = vec![
        straight[0],
        straight[1],
        pose([16, 0, 0, 0, 16, 0, 0, 0], 4),
    ];
    let cases: [(Vec<WidePose>, Vec<WidePose>, bool); 7] = [
        (straight.clone(), ends_of(&catalog, "ldraw:53401"), true),
        (curve.clone(), ends_of(&catalog, "ldraw:53400"), true),
        (
            ends_of(&catalog, "ldraw:75541-f1"),
            ends_of(&catalog, "ldraw:75541-f2"),
            true,
        ),
        (straight.clone(), custom_straight, true),
        (curve.clone(), custom_curve, true),
        (straight.clone(), curve.clone(), false),
        (straight.clone(), custom_fork, false),
    ];
    for (laid_ends, fresh_ends, swaps) in cases {
        let exchange = Exchange {
            laid_ends: &laid_ends,
            fresh_ends: &fresh_ends,
        };
        for position in [OFF_GRID, FAR_AWAY] {
            for (heading, rise) in [(0, 0), (3, 2), (9, -1)] {
                let laid = LaidAt {
                    placement: pose(position, heading),
                    y_plates: 2,
                    rise,
                };
                let swapped = exchange.swap(&laid);
                assert_eq!(swapped.is_some(), swaps);
                if let Some(swapped) = swapped {
                    assert_eq!(
                        world_ends(&fresh_ends, &swapped),
                        world_ends(&laid_ends, &laid)
                    );
                }
            }
        }
    }
}

#[test]
fn a_fork_whose_side_end_would_change_height_is_not_swapped() {
    let catalog = catalog();
    let switch = ends_of(&catalog, "ldraw:75541-f1");
    let renumbered = vec![switch[0], switch[2], switch[1]];
    let exchange = Exchange {
        laid_ends: &switch,
        fresh_ends: &renumbered,
    };
    let level = LaidAt {
        placement: pose(OFF_GRID, 5),
        y_plates: 0,
        rise: 0,
    };
    let ramped = LaidAt { rise: 1, ..level };

    let flat = exchange.swap(&level).expect("a level fork swaps");
    assert_eq!(world_ends(&renumbered, &flat), world_ends(&switch, &level));
    assert_eq!(exchange.swap(&ramped), None);
}
