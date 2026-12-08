use std::fs;
use std::path::PathBuf;

use brick_compile::bluebrick::read_bbm;
use brick_compile::bluebrick::relay::{
    relay, ConnectorRecord, PartRecord, PlacedPart, Relay, RelayIssue, RelayQuery, Target,
    TrackPieceRecord,
};
use brick_compile::bluebrick::BrickRef;
use brick_math::trig::{cos, sin};
use brick_math::units;
use brick_math::zeta16::{
    attach_pose16, compose_pose16, connector_pose, inverse_pose16, rotate, step_radians, to_studs,
    PlaneStuds, Pose16, Zeta16,
};
use serde_json::Value;

const STUD_LDU: f64 = units::STUD_LDU as f64;
const DEGREES_PER_STEP: f64 = 22.5;
const STRAIGHT: usize = 0;
const CURVE: usize = 1;
const NINE_VOLT: [&str; 2] = ["ldraw:74746", "ldraw:74747"];
const LAYER_ID: u64 = 9000;
const FIRST_CONNECTION_ID: u64 = 1000;
const BLACK: &str = "<IsKnownColor>true</IsKnownColor><Name>Black</Name>";
const HALF_STUD_DIAGONAL: f64 = std::f64::consts::FRAC_1_SQRT_2;
const WRITTEN_DECIMAL_SLACK_STUDS: f64 = 0.001;

type End = (usize, usize);
type DrawnLink = (End, End);

fn catalog_piece(id: &str) -> TrackPieceRecord {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/verified-facts/track-catalog.json");
    let catalog: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("the track catalog is committed"))
            .expect("the track catalog is JSON");
    let piece = catalog["pieces"]
        .as_array()
        .expect("pieces")
        .iter()
        .find(|piece| piece["id"] == id)
        .expect("the piece is in the catalog");
    let connectors: Vec<ConnectorRecord> = piece["connectors"]
        .as_array()
        .expect("connectors")
        .iter()
        .map(|connector| ConnectorRecord {
            coefficients: connector["coefficients"]
                .as_array()
                .expect("coefficients")
                .iter()
                .map(|value| value.as_str().expect("a coefficient").to_string())
                .collect(),
            heading: connector["heading"].as_i64().expect("a heading"),
        })
        .collect();
    let frame = [
        piece["partFrame"]["xLdu"].as_f64().expect("xLdu"),
        piece["partFrame"]["zLdu"].as_f64().expect("zLdu"),
    ];
    let hull = connectors
        .iter()
        .flat_map(|connector| {
            let at = to_studs(&local(connector).position);
            [at.x * STUD_LDU - frame[0], at.z * STUD_LDU - frame[1]]
        })
        .collect();
    TrackPieceRecord {
        connectors,
        hull,
        frame,
    }
}

fn local(connector: &ConnectorRecord) -> Pose16 {
    let position: Zeta16 = std::array::from_fn(|k| {
        connector.coefficients[k]
            .parse()
            .expect("an integer coefficient")
    });
    Pose16::new(position, connector.heading)
}

fn nine_volt() -> Vec<TrackPieceRecord> {
    NINE_VOLT.iter().map(|id| catalog_piece(id)).collect()
}

fn laid_end_to_end(pieces: &[TrackPieceRecord], sequence: &[usize]) -> Vec<Pose16> {
    let mut poses: Vec<Pose16> = Vec::new();
    for &piece in sequence {
        let pose = match poses.last() {
            None => Pose16::IDENTITY,
            Some(previous) => {
                let previous_piece = &pieces[sequence[poses.len() - 1]];
                let end = connector_pose(previous, &local(&previous_piece.connectors[1]));
                attach_pose16(&local(&pieces[piece].connectors[0]), &end)
            }
        };
        poses.push(pose);
    }
    poses
}

fn drawn_box_centre(piece: &TrackPieceRecord, steps: f64) -> PlaneStuds {
    let (cos, sin) = (cos(steps * step_radians()), sin(steps * step_radians()));
    let points: Vec<PlaneStuds> = piece
        .hull
        .chunks(2)
        .map(|point| {
            let x = (point[0] + piece.frame[0]) / STUD_LDU;
            let z = (point[1] + piece.frame[1]) / STUD_LDU;
            PlaneStuds {
                x: cos * x - sin * z,
                z: sin * x + cos * z,
            }
        })
        .collect();
    let span = |axis: fn(&PlaneStuds) -> f64| {
        let low = points.iter().map(axis).fold(f64::INFINITY, f64::min);
        let high = points.iter().map(axis).fold(f64::NEG_INFINITY, f64::max);
        (low + high) / 2.0
    };
    PlaneStuds {
        x: span(|point| point.x),
        z: span(|point| point.z),
    }
}

struct Drawn {
    part: &'static str,
    centre: PlaneStuds,
    size: [f64; 2],
    orientation: String,
    altitude: &'static str,
}

fn written(value: f64) -> String {
    format!("{value:.4}")
}

fn drawn_track(piece: &TrackPieceRecord, pose: &Pose16, offset: PlaneStuds) -> Drawn {
    let origin = to_studs(&pose.position);
    let middle = drawn_box_centre(piece, pose.heading as f64);
    Drawn {
        part: "track",
        centre: PlaneStuds {
            x: origin.x + middle.x + offset.x,
            z: origin.z + middle.z + offset.z,
        },
        size: [2.0, 2.0],
        orientation: (pose.heading as f64 * DEGREES_PER_STEP).to_string(),
        altitude: "0",
    }
}

fn connection_id(brick: usize, end: usize) -> u64 {
    FIRST_CONNECTION_ID + 2 * brick as u64 + end as u64
}

fn map_bytes(bricks: &[Drawn], links: &[DrawnLink]) -> Vec<u8> {
    let linked = |brick: usize, end: usize| {
        links.iter().find_map(|&(a, b)| {
            if a == (brick, end) {
                Some(connection_id(b.0, b.1))
            } else if b == (brick, end) {
                Some(connection_id(a.0, a.1))
            } else {
                None
            }
        })
    };
    let xml: String = bricks
        .iter()
        .enumerate()
        .map(|(i, brick)| {
            let ends = links
                .iter()
                .flat_map(|&(a, b)| [a, b])
                .filter(|&(owner, _)| owner == i)
                .map(|(_, end)| end + 1)
                .max()
                .unwrap_or(0);
            let connections: String = (0..ends)
                .map(|end| {
                    let to = linked(i, end).map(|id| id.to_string()).unwrap_or_default();
                    format!(
                        "<Connexion id=\"{}\"><LinkedTo>{to}</LinkedTo></Connexion>",
                        connection_id(i, end)
                    )
                })
                .collect();
            format!(
                "<Brick id=\"{}\"><DisplayArea><X>{}</X><Y>{}</Y><Width>{}</Width><Height>{}</Height></DisplayArea>\
                 <MyGroup /><PartNumber>{}</PartNumber><Orientation>{}</Orientation>\
                 <ActiveConnectionPointIndex>0</ActiveConnectionPointIndex><Altitude>{}</Altitude>\
                 <Connexions count=\"{ends}\">{connections}</Connexions></Brick>",
                i + 1,
                written(brick.centre.x - brick.size[0] / 2.0),
                written(brick.centre.z - brick.size[1] / 2.0),
                brick.size[0],
                brick.size[1],
                brick.part,
                brick.orientation,
                brick.altitude,
            )
        })
        .collect();
    format!(
        "<?xml version=\"1.0\"?><Map><Version>9</Version><Author>a</Author><LUG>l</LUG><Event>e</Event>\
         <Date><Day>1</Day><Month>2</Month><Year>2003</Year></Date><Comment>c</Comment><Layers>\
         <Layer type=\"brick\" id=\"{LAYER_ID}\"><Name>b</Name><Visible>true</Visible><Transparency>100</Transparency>\
         <HullProperties isVisible=\"false\"><hullColor>{BLACK}</hullColor><hullThickness>1</hullThickness></HullProperties>\
         <DisplayBrickElevation>false</DisplayBrickElevation><Bricks>{xml}</Bricks><Groups /></Layer></Layers></Map>"
    )
    .into_bytes()
}

fn track_targets(sequence: &[usize]) -> Vec<Target> {
    sequence
        .iter()
        .enumerate()
        .map(|(brick, &piece)| Target::Track {
            layer: 0,
            brick,
            piece,
        })
        .collect()
}

fn relaid(bytes: &[u8], query: &RelayQuery) -> Relay {
    let map = read_bbm(bytes).expect("the drawn map reads");
    assert!(map.issues.is_empty(), "{:?}", map.issues);
    relay(&map, query).expect("the query fits the map")
}

fn chained(count: usize, closed: bool) -> Vec<DrawnLink> {
    let mut links: Vec<_> = (1..count).map(|i| ((i - 1, 1), (i, 0))).collect();
    if closed {
        links.push(((count - 1, 1), (0, 0)));
    }
    links
}

fn turned(pose: &Pose16, steps: i64) -> Pose16 {
    Pose16::new(rotate(&pose.position, steps), pose.heading + steps)
}

fn oval() -> Vec<usize> {
    [
        [CURVE; 8].as_slice(),
        &[STRAIGHT; 2],
        &[CURVE; 8],
        &[STRAIGHT; 2],
    ]
    .concat()
}

#[test]
fn a_loop_drawn_anywhere_and_turned_any_way_re_lays_exactly_with_every_link_joined() {
    let pieces = nine_volt();
    let sequence = oval();
    let exact = laid_end_to_end(&pieces, &sequence);
    let drawings = [
        (0, PlaneStuds { x: 3.25, z: -7.6 }),
        (4, PlaneStuds { x: -11.13, z: 2.07 }),
        (1, PlaneStuds { x: 0.4, z: 0.45 }),
        (
            11,
            PlaneStuds {
                x: 250.731,
                z: -98.2,
            },
        ),
    ];
    for (turn, offset) in drawings {
        let poses: Vec<Pose16> = exact.iter().map(|pose| turned(pose, turn)).collect();
        let drawn: Vec<Drawn> = poses
            .iter()
            .zip(&sequence)
            .map(|(pose, &piece)| drawn_track(&pieces[piece], pose, offset))
            .collect();
        let query = RelayQuery {
            targets: track_targets(&sequence),
            pieces: pieces.clone(),
            parts: Vec::new(),
        };
        let result = relaid(&map_bytes(&drawn, &chained(sequence.len(), true)), &query);

        assert!(result.issues.is_empty(), "turn {turn}: {:?}", result.issues);
        assert_eq!(result.components.len(), 1, "turn {turn}");
        let component = &result.components[0];
        assert_eq!(component.pieces.len(), sequence.len());
        let first = &component.pieces[0];
        let frame = compose_pose16(&first.placement, &inverse_pose16(&poses[first.brick.brick]));
        assert_eq!(
            frame.heading, 0,
            "turn {turn}: the drawing's own heading is kept"
        );
        let anchor = first.placement.position;
        assert!(
            anchor[1..4].iter().chain(&anchor[5..]).all(|&c| c == 0),
            "turn {turn}: the anchor sits on whole studs, {anchor:?}"
        );
        for piece in &component.pieces {
            assert_eq!(
                piece.placement,
                compose_pose16(&frame, &poses[piece.brick.brick]),
                "turn {turn}: brick {}",
                piece.brick.brick
            );
            assert!(piece.shift_studs <= HALF_STUD_DIAGONAL + WRITTEN_DECIMAL_SLACK_STUDS);
        }
        assert_eq!(component.turn_degrees, 0.0);
    }
}

#[test]
fn a_loop_real_track_cannot_close_reports_its_gap_and_keeps_every_piece() {
    let pieces = nine_volt();
    let sequence = [
        [CURVE; 8].as_slice(),
        &[STRAIGHT; 2],
        &[CURVE; 8],
        &[STRAIGHT],
    ]
    .concat();
    let poses = laid_end_to_end(&pieces, &sequence);
    let drawn: Vec<Drawn> = poses
        .iter()
        .zip(&sequence)
        .map(|(pose, &piece)| drawn_track(&pieces[piece], pose, PlaneStuds { x: 5.5, z: 5.5 }))
        .collect();
    let query = RelayQuery {
        targets: track_targets(&sequence),
        pieces,
        parts: Vec::new(),
    };
    let result = relaid(&map_bytes(&drawn, &chained(sequence.len(), true)), &query);

    assert_eq!(result.components.len(), 1);
    assert_eq!(result.components[0].pieces.len(), sequence.len());
    let gaps: Vec<f64> = result
        .issues
        .iter()
        .map(|issue| match issue {
            RelayIssue::NotClosing { gap_studs, .. } => *gap_studs,
            other => panic!("only the closing link fails, not {other:?}"),
        })
        .collect();
    assert_eq!(gaps.len(), 1);
    assert!((gaps[0] - 16.0).abs() < 1e-9, "{}", gaps[0]);
}

#[test]
fn ends_equally_near_as_drawn_are_ambiguous_whatever_the_float_rounding() {
    let pieces = nine_volt();
    let centre = PlaneStuds {
        x: 12.3456,
        z: 7.891,
    };
    let query = RelayQuery {
        targets: track_targets(&[STRAIGHT, STRAIGHT]),
        pieces: pieces.clone(),
        parts: Vec::new(),
    };
    let link = [((0, 1), (1, 0))];
    for orientation in ["0.001", "0.1", "1", "7.3", "33.3", "-61.7", "179.9"] {
        let stacked = |orientation: &str| Drawn {
            part: "track",
            centre,
            size: [2.0, 2.0],
            orientation: orientation.to_string(),
            altitude: "0",
        };
        let result = relaid(
            &map_bytes(&[stacked("0"), stacked(orientation)], &link),
            &query,
        );
        assert!(
            matches!(result.issues.as_slice(), [RelayIssue::Ambiguous { .. }]),
            "{orientation}: {:?}",
            result.issues
        );
        assert_eq!(result.components.len(), 2);
    }

    let end_to_end = laid_end_to_end(&pieces, &[STRAIGHT, STRAIGHT]);
    let drawn: Vec<Drawn> = end_to_end
        .iter()
        .map(|pose| drawn_track(&pieces[STRAIGHT], pose, centre))
        .collect();
    let result = relaid(&map_bytes(&drawn, &link), &query);
    assert!(result.issues.is_empty(), "{:?}", result.issues);
    assert_eq!(result.components.len(), 1);
}

fn drawn_part(
    centre: PlaneStuds,
    size: [f64; 2],
    orientation: &str,
    altitude: &'static str,
) -> Drawn {
    Drawn {
        part: "plate",
        centre,
        size,
        orientation: orientation.to_string(),
        altitude,
    }
}

#[test]
fn parts_land_on_the_stud_lattice_turned_as_drawn_and_other_angles_are_reported() {
    let square = PartRecord {
        plan: [-320.0, -320.0, 320.0, 320.0],
    };
    let long = PartRecord {
        plan: [0.0, 0.0, 640.0, 320.0],
    };
    let drawn = [
        drawn_part(PlaneStuds { x: 26.3, z: 11.4 }, [32.0, 32.0], "0", "0"),
        drawn_part(PlaneStuds { x: 8.0, z: 16.0 }, [16.0, 32.0], "90", "0"),
        drawn_part(PlaneStuds { x: 40.0, z: 40.0 }, [32.0, 32.0], "45", "0"),
        drawn_part(PlaneStuds { x: -16.0, z: 16.0 }, [32.0, 32.0], "-180", "24"),
    ];
    let query = RelayQuery {
        targets: (0..drawn.len())
            .map(|brick| Target::Part {
                layer: 0,
                brick,
                part: usize::from(brick == 1),
            })
            .collect(),
        pieces: Vec::new(),
        parts: vec![square, long],
    };
    let result = relaid(&map_bytes(&drawn, &[]), &query);

    let at = |brick| BrickRef { layer: 0, brick };
    assert_eq!(
        result.parts,
        vec![
            PlacedPart {
                brick: at(0),
                part: 0,
                x: 520,
                z: 220,
                rot: 0,
                shift_studs: 0.5,
            },
            PlacedPart {
                brick: at(1),
                part: 1,
                x: 320,
                z: 0,
                rot: 3,
                shift_studs: 0.0,
            },
            PlacedPart {
                brick: at(3),
                part: 0,
                x: -320,
                z: 320,
                rot: 2,
                shift_studs: 0.0,
            },
        ]
    );
    assert!(matches!(
        result.issues.as_slice(),
        [
            RelayIssue::NotQuarterTurn { brick, .. },
            RelayIssue::Altitude { brick: raised, .. },
        ] if *brick == at(2) && *raised == at(3)
    ));
}

#[test]
fn targets_that_name_no_brick_or_no_shape_are_refused() {
    let drawn = [drawn_part(
        PlaneStuds { x: 0.0, z: 0.0 },
        [1.0, 1.0],
        "0",
        "0",
    )];
    let map = read_bbm(&map_bytes(&drawn, &[])).expect("the drawn map reads");
    let part = |brick, part| Target::Part {
        layer: 0,
        brick,
        part,
    };
    for targets in [
        vec![part(1, 0)],
        vec![part(0, 1)],
        vec![part(0, 0), part(0, 0)],
    ] {
        let query = RelayQuery {
            targets,
            pieces: Vec::new(),
            parts: vec![PartRecord {
                plan: [0.0, 0.0, 20.0, 20.0],
            }],
        };
        assert!(relay(&map, &query).is_err());
    }
}
