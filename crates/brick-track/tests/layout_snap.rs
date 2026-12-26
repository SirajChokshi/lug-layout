use std::fs;
use std::path::Path;

use brick_layout::exact_pose::{COEFFICIENTS, HEADINGS};
use brick_layout::units::STUD_SIXTEENTHS;
use brick_layout::{
    Connector, LatticePose, Layout, LayoutPlugin, LayoutPlugins, OverQuery, PlacementId, Pose,
    QuarterTurn, SnapQuery,
};
use brick_plugin::Registry;
use brick_track::TrackLayout;
use serde_json::Value;

const STUD: i64 = STUD_SIXTEENTHS as i64;
const HALF_TURN: i64 = HEADINGS as i64 / 2;
const REACH: f64 = 3.0 * STUD as f64;
const CURVE: &str = "ldraw:74747";
const STRAIGHT: &str = "ldraw:74746";
const SWITCH: &str = "ldraw:75541-f1";

fn catalog() -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/verified-facts/track-catalog.json");
    serde_json::from_str(&fs::read_to_string(path).expect("the verified track catalog exists"))
        .expect("the verified track catalog is JSON")
}

fn ends_of(catalog: &Value, id: &str) -> Vec<Pose> {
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
            let mut position = [0; COEFFICIENTS];
            for (coefficient, written) in position
                .iter_mut()
                .zip(end["coefficients"].as_array().expect("eight coefficients"))
            {
                let studs: i64 = written
                    .as_str()
                    .and_then(|text| text.parse().ok())
                    .expect("an integer coefficient in studs");
                *coefficient = studs * STUD;
            }
            Pose::new(position, end["heading"].as_i64().expect("a heading"), 0)
        })
        .collect()
}

fn track_layout() -> Layout {
    let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
    registry.add(Box::new(TrackLayout)).unwrap();
    Layout::new(LayoutPlugins::new(registry.seal().unwrap())).unwrap()
}

fn connectors(layout: &Layout, placement: Pose, ends: &[Pose]) -> Vec<Connector> {
    let kind = layout
        .kind("track.end")
        .expect("track registers its end kind");
    ends.iter()
        .map(|end| Connector {
            kind,
            group: 0,
            frame: placement.then(*end),
        })
        .collect()
}

fn attach(local: Pose, target: Pose) -> Pose {
    let heading = i64::from(target.heading()) + HALF_TURN - i64::from(local.heading());
    let turned = Pose::new([0; COEFFICIENTS], heading, 0).then(Pose::new(local.position(), 0, 0));
    let mut position = target.position();
    for (coefficient, local) in position.iter_mut().zip(turned.position()) {
        *coefficient -= local;
    }
    Pose::new(position, heading, target.height() - local.height())
}

fn aim(cursor: Pose, anchor: usize) -> SnapQuery {
    SnapQuery {
        cursor,
        anchor: Some(anchor),
        reach: REACH,
        reach_behind: REACH,
        rise: i64::MAX,
        target: None,
        screen: None,
    }
}

fn cursor_facing(free: Pose, anchor: Pose) -> Pose {
    let at = free.then(anchor);
    Pose::new(
        at.position(),
        i64::from(at.heading()) + HALF_TURN,
        at.height(),
    )
}

fn studs_off(pose: Pose, x: i64, z: i64) -> Pose {
    let mut position = pose.position();
    position[0] += x * STUD;
    position[COEFFICIENTS / 2] += z * STUD;
    Pose::new(position, i64::from(pose.heading()), pose.height())
}

#[test]
fn a_held_9v_switch_turns_to_a_laid_curves_22_5_degree_end_by_whichever_of_its_ends_is_nearest() {
    let catalog = catalog();
    let curve = ends_of(&catalog, CURVE);
    let switch = ends_of(&catalog, SWITCH);
    let mut layout = track_layout();
    let laid = connectors(&layout, Pose::IDENTITY, &curve);
    let open = laid[1].frame;
    assert_eq!(open.heading(), 1);
    layout.place(PlacementId(0), &laid).unwrap();
    let held = connectors(&layout, Pose::IDENTITY, &switch);
    layout
        .hold(layout.lattice("track").unwrap(), &held)
        .unwrap();

    for (near, anchor) in [(0, 0), (1, 0), (2, 1), (2, 0)] {
        let mut free = studs_off(open, 1, -1).position();
        for (coefficient, local) in free.iter_mut().zip(switch[near].position()) {
            *coefficient -= local;
        }
        let free = Pose::new(free, 0, 0);
        let top = layout.snap(&aim(cursor_facing(free, switch[anchor]), anchor))[0];

        assert_eq!(
            top.held as usize, near,
            "the switch's end {near} is nearest"
        );
        assert_eq!((top.placement, top.target), (PlacementId(0), 1));
        assert_eq!(top.pose, attach(switch[near], open), "end {near}");
        let joined = top.pose.then(switch[near]);
        assert_eq!(joined.position(), open.position());
        assert_eq!(
            i64::from(joined.heading()),
            i64::from(open.heading()) + HALF_TURN
        );
    }
}

#[test]
fn every_catalog_end_held_at_its_exact_join_lands_on_that_join_and_nothing_mates_a_taken_end() {
    let catalog = catalog();
    let ids: Vec<String> = catalog["pieces"]
        .as_array()
        .expect("a piece list")
        .iter()
        .filter(|piece| piece["status"] == "certified")
        .map(|piece| piece["id"].as_str().expect("an id").to_string())
        .collect();
    assert!(ids.len() >= 8);
    let placed_at = Pose::new([7 * STUD, 0, -3 * STUD, 0, 2 * STUD, 0, 0, 5 * STUD], 3, 0);
    for placed_id in &ids {
        let placed = ends_of(&catalog, placed_id);
        for held_id in &ids {
            let held = ends_of(&catalog, held_id);
            for (target, _) in placed.iter().enumerate() {
                for (own, local) in held.iter().enumerate() {
                    let mut layout = track_layout();
                    let world = connectors(&layout, placed_at, &placed);
                    layout.place(PlacementId(4), &world).unwrap();
                    let held_connectors = connectors(&layout, Pose::IDENTITY, &held);
                    layout
                        .hold(layout.lattice("track").unwrap(), &held_connectors)
                        .unwrap();
                    let exact = attach(*local, world[target].frame);
                    let cursor = Pose::new(
                        exact.then(*local).position(),
                        i64::from(world[target].frame.heading()),
                        0,
                    );
                    let top = layout.snap(&aim(cursor, own))[0];
                    assert_eq!(
                        top.gap, 0.0,
                        "{held_id} end {own} on {placed_id} end {target}"
                    );
                    assert_eq!(
                        top.pose, exact,
                        "{held_id} end {own} on {placed_id} end {target}"
                    );

                    let taken = connectors(&layout, exact, &held);
                    layout.place(PlacementId(5), &taken).unwrap();
                    assert!(
                        layout
                            .free_connectors()
                            .all(|(placement, index)| !(placement == PlacementId(4)
                                && index as usize == target)),
                        "{held_id} end {own} takes {placed_id} end {target}"
                    );
                    assert!(layout
                        .snap(&aim(cursor, own))
                        .iter()
                        .all(|candidate| candidate.target as usize != target
                            || candidate.placement != PlacementId(4)));
                }
            }
        }
    }
}

#[test]
fn a_model_held_on_the_stud_lattice_meets_a_straight_s_end_only_at_a_quarter_turn() {
    let catalog = catalog();
    let straight = ends_of(&catalog, STRAIGHT);
    let curve = ends_of(&catalog, CURVE);
    let mut layout = track_layout();
    layout
        .place(
            PlacementId(0),
            &connectors(&layout, Pose::IDENTITY, &straight),
        )
        .unwrap();
    layout
        .place(
            PlacementId(1),
            &connectors(
                &layout,
                Pose::new([0, 0, 0, 0, 80 * STUD, 0, 0, 0], 0, 0),
                &curve,
            ),
        )
        .unwrap();
    let models_end = connectors(&layout, Pose::IDENTITY, &straight[..1]);
    layout
        .hold(layout.lattice("quarter-turn").unwrap(), &models_end)
        .unwrap();
    let ldu = |studs: i64| (studs * 20) as i32;

    let held_at = |x, z, turn| SnapQuery {
        anchor: None,
        ..aim(Pose::from(LatticePose::new(ldu(x), ldu(z), 0, turn)), 0)
    };
    let turned_wrong = layout.snap(&held_at(17, 1, QuarterTurn::R90))[0];
    assert_eq!(
        turned_wrong.pose.lattice(),
        Some(LatticePose::new(ldu(16), 0, 0, QuarterTurn::R0))
    );
    let curve_end = connectors(
        &layout,
        Pose::new([0, 0, 0, 0, 80 * STUD, 0, 0, 0], 0, 0),
        &curve,
    )[1]
    .frame;
    assert_eq!(curve_end.heading(), 1);
    let beside_the_curve = layout.snap(&SnapQuery {
        cursor: Pose::new(studs_off(curve_end, 0, 0).position(), 0, 0),
        ..held_at(0, 0, QuarterTurn::R0)
    });
    assert!(beside_the_curve.is_empty());
}

#[test]
fn a_cursor_anywhere_over_a_held_curves_body_in_a_gap_finds_the_pose_that_joins_both_ends() {
    let catalog = catalog();
    let straight = ends_of(&catalog, STRAIGHT);
    let curve = ends_of(&catalog, CURVE);
    let mut layout = track_layout();
    let before = attach(straight[1], curve[0]);
    let after = attach(straight[0], curve[1]);
    for (placement, pose) in [before, after].into_iter().enumerate() {
        let laid = connectors(&layout, pose, &straight);
        layout.place(PlacementId(placement as u32), &laid).unwrap();
    }
    let held = connectors(&layout, Pose::IDENTITY, &curve);
    layout
        .hold(layout.lattice("track").unwrap(), &held)
        .unwrap();
    let outline: Vec<f64> = [(-8.0, -4.0), (8.0, -4.0), (8.0, 6.0), (-8.0, 6.0)]
        .iter()
        .flat_map(|&(x, z)| [x * STUD as f64, z * STUD as f64])
        .collect();
    let lengths = [outline.len() as u32];
    let body = brick_track::Body::new(&outline, &lengths).unwrap();
    for anchor in [0, 1] {
        for heading in [0, 4, 8, 12] {
            let query = OverQuery {
                cursor: Pose::new(studs_off(Pose::IDENTITY, 1, 1).position(), heading, 0),
                anchor: Some(anchor),
                reach: 40.0 * STUD as f64,
            };
            let top = layout.snap_over(&query, |[x, z]| body.covers(x, z))[0];
            assert_eq!((top.pose, top.joins), (Pose::IDENTITY, 2));
        }
    }
    let away = OverQuery {
        cursor: studs_off(Pose::IDENTITY, 0, 30),
        anchor: Some(0),
        reach: 40.0 * STUD as f64,
    };
    assert!(layout
        .snap_over(&away, |[x, z]| body.covers(x, z))
        .is_empty());
}
