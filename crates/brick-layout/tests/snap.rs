use brick_layout::exact_pose::{COEFFICIENTS, HEADINGS};
use brick_layout::mating::QUARTER_TURN_LATTICE;
use brick_layout::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};
use brick_layout::{
    Candidate, Connector, ConnectorKind, HoldError, LatticeId, LatticePose, Layout, LayoutError,
    LayoutPlugin, LayoutPlugins, MatingError, MatingRule, PartKey, PlaceError, PlacementId,
    PluginRefusal, Pose, PoseLattice, QuarterTurn, RecordFace, ScreenReach, SnapQuery, Turns,
    CANDIDATES,
};
use brick_plugin::{Described, Descriptor, PluginId, Registry};

const STUD: i64 = STUD_SIXTEENTHS as i64;
const PLATE: i64 = PLATE_SIXTEENTHS as i64;
const HALF_TURN: i64 = HEADINGS as i64 / 2;
const REACH: f64 = 3.0 * STUD as f64;
const FAR: f64 = 1e12;

struct Hooks {
    id: &'static str,
    spin: bool,
}

impl Described for Hooks {
    fn descriptor(&self) -> Descriptor {
        Descriptor::new(PluginId::new(self.id), 1)
    }
}

impl LayoutPlugin for Hooks {
    fn load(&mut self, _: PartKey, _: &[RecordFace]) -> Result<(), PluginRefusal> {
        Ok(())
    }

    fn unload(&mut self, _: PartKey) {}

    fn mating_rule(&self) -> Option<&dyn MatingRule> {
        Some(self)
    }

    fn pose_lattice(&self) -> Option<&dyn PoseLattice> {
        Some(self)
    }
}

impl MatingRule for Hooks {
    fn kinds(&self) -> &'static [&'static str] {
        &["end", "stud", "socket"]
    }

    fn turns(&self, held: usize, placed: usize) -> Turns {
        match (held, placed) {
            (0, 0) => Turns::only(HEADINGS / 2),
            (1, 2) | (2, 1) if self.spin => Turns::ALL,
            _ => Turns::NONE,
        }
    }
}

impl PoseLattice for Hooks {
    fn admits(&self, _: &Pose) -> bool {
        true
    }
}

fn layout_of(plugins: Vec<Box<dyn LayoutPlugin>>) -> Result<Layout, LayoutError> {
    let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
    for plugin in plugins {
        registry.add(plugin).unwrap();
    }
    Layout::new(LayoutPlugins::new(registry.seal().unwrap()))
}

fn layout() -> Layout {
    layout_of(vec![Box::new(Hooks {
        id: "hooks",
        spin: true,
    })])
    .unwrap()
}

fn at(x: i64, z: i64) -> [i64; COEFFICIENTS] {
    let mut position = [0; COEFFICIENTS];
    position[0] = x;
    position[COEFFICIENTS / 2] = z;
    position
}

fn end(layout: &Layout, x: i64, z: i64, heading: i64) -> Connector {
    connector(layout, "hooks.end", Pose::new(at(x, z), heading, 0))
}

fn connector(layout: &Layout, kind: &str, frame: Pose) -> Connector {
    Connector {
        kind: layout.kind(kind).unwrap(),
        group: 0,
        frame,
    }
}

fn plugin_lattice(layout: &Layout) -> LatticeId {
    layout.lattice("hooks").unwrap()
}

fn query(cursor: Pose, anchor: Option<usize>) -> SnapQuery {
    SnapQuery {
        cursor,
        anchor,
        reach: REACH,
        reach_behind: REACH,
        rise: i64::MAX,
        target: None,
        screen: None,
    }
}

fn snapped(layout: &mut Layout, query: &SnapQuery) -> Vec<Candidate> {
    layout.snap(query).to_vec()
}

fn bar(layout: &Layout, length: i64) -> [Connector; 2] {
    [
        end(layout, 0, 0, HALF_TURN),
        end(layout, length * STUD, 0, 0),
    ]
}

#[test]
fn turns_a_held_bar_onto_the_nearest_open_end_at_whatever_heading_that_end_faces() {
    let mut layout = layout();
    let laid = Pose::new(at(0, 0), 3, 0).then(bar(&layout, 16)[1].frame);
    let laid_end = end(&layout, 0, 0, 0);
    let open = Connector {
        frame: laid,
        ..laid_end
    };
    layout.place(PlacementId(7), &[open]).unwrap();
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();

    let near = Pose::new(laid.position(), 0, 0);
    let top = snapped(&mut layout, &query(near, Some(0)))[0];

    let joined = top.pose.then(held[0].frame);
    assert_eq!(joined.position(), laid.position());
    assert_eq!(i64::from(joined.heading()), (3 + HALF_TURN) % 16);
    assert_eq!(i64::from(top.pose.heading()), 3);
    assert_eq!(
        (top.held, top.placement, top.target, top.joins),
        (0, PlacementId(7), 0, 1)
    );
}

#[test]
fn picks_the_held_connector_nearest_its_target_not_the_one_at_the_cursor() {
    let mut layout = layout();
    layout
        .place(PlacementId(1), &[end(&layout, 0, 0, 0)])
        .unwrap();
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let anchored_eight_studs_away = Pose::new(at(-8 * STUD + STUD, 0), 0, 0);

    let top = snapped(&mut layout, &query(anchored_eight_studs_away, Some(0)))[0];

    assert_eq!(top.held, 1);
    let joined = top.pose.then(held[1].frame);
    assert_eq!((joined.position(), joined.heading()), (at(0, 0), 8));
}

#[test]
fn lets_go_once_no_held_connector_is_within_reach_and_never_offers_a_mated_end() {
    let mut layout = layout();
    let open = end(&layout, 0, 0, 0);
    layout.place(PlacementId(1), &[open]).unwrap();
    let held = [end(&layout, 0, 0, HALF_TURN)];
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let inside = Pose::new(at(2 * STUD, 0), 0, 0);
    let outside = Pose::new(at(4 * STUD, 0), 0, 0);
    assert_eq!(snapped(&mut layout, &query(inside, Some(0))).len(), 1);
    assert!(snapped(&mut layout, &query(outside, Some(0))).is_empty());

    layout
        .place(PlacementId(2), &[end(&layout, 0, 0, HALF_TURN)])
        .unwrap();
    assert!(snapped(&mut layout, &query(inside, Some(0))).is_empty());
    assert_eq!(layout.free_connectors().count(), 0);

    assert!(layout.unplace(PlacementId(2)));
    assert_eq!(snapped(&mut layout, &query(inside, Some(0))).len(), 1);
    assert_eq!(
        layout.free_connectors().collect::<Vec<_>>(),
        [(PlacementId(1), 0)]
    );
    assert!(!layout.unplace(PlacementId(2)));
}

#[test]
fn reaches_less_far_behind_an_end_than_ahead_of_it() {
    let mut layout = layout();
    layout
        .place(PlacementId(1), &[end(&layout, 0, 0, 0)])
        .unwrap();
    let held = [end(&layout, 0, 0, HALF_TURN)];
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let narrow = |cursor| SnapQuery {
        reach_behind: STUD as f64,
        ..query(cursor, Some(0))
    };

    let ahead = Pose::new(at(2 * STUD, 0), 0, 0);
    let behind = Pose::new(at(-2 * STUD, 0), 0, 0);
    assert_eq!(snapped(&mut layout, &narrow(ahead)).len(), 1);
    assert!(snapped(&mut layout, &narrow(behind)).is_empty());
}

#[test]
fn reaches_as_far_on_screen_along_a_foreshortened_end_as_across_it() {
    let mut layout = layout();
    layout
        .place(PlacementId(1), &[end(&layout, 0, 0, 0)])
        .unwrap();
    let held = [end(&layout, 0, 0, HALF_TURN)];
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let px_per_stud = 3.0 / STUD as f64;
    let foreshortened = ScreenReach {
        x_to_x: 0.0,
        z_to_x: px_per_stud,
        x_to_y: px_per_stud / 8.0,
        z_to_y: 0.0,
        px: 12.0,
    };
    let mut aimed = |x: i64, z: i64| {
        snapped(
            &mut layout,
            &SnapQuery {
                screen: Some(foreshortened),
                ..query(Pose::new(at(x, z), 0, 0), Some(0))
            },
        )
        .len()
    };

    assert_eq!(aimed(30 * STUD, 0), 1);
    assert_eq!(aimed(34 * STUD, 0), 0);
    assert_eq!(aimed(0, 4 * STUD), 1);
    assert_eq!(aimed(0, 5 * STUD), 0);
    assert_eq!(aimed(-3 * STUD, 0), 1);
    assert_eq!(aimed(-5 * STUD, 0), 0);
}

#[test]
fn a_quarter_turn_held_model_turns_only_by_quarter_turns_and_never_onto_a_22_5_degree_end() {
    let mut layout = layout();
    layout
        .place(
            PlacementId(1),
            &[end(&layout, 40 * STUD, 0, 0), end(&layout, 0, 0, 1)],
        )
        .unwrap();
    let held = [end(&layout, 0, 0, 0)];
    let quarter = layout.lattice(QUARTER_TURN_LATTICE).unwrap();
    layout.hold(quarter, &held).unwrap();
    let cursor = |x: i64, turn| Pose::from(LatticePose::new((x / 16) as i32, 0, 0, turn));

    let onto_square = snapped(
        &mut layout,
        &query(cursor(40 * STUD + STUD, QuarterTurn::R0), None),
    );
    assert_eq!(onto_square.len(), 1);
    assert_eq!(
        onto_square[0].pose.lattice(),
        Some(LatticePose::new(800, 0, 0, QuarterTurn::R180))
    );
    assert!(snapped(&mut layout, &query(cursor(STUD, QuarterTurn::R0), None)).is_empty());

    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let free_turn = snapped(&mut layout, &query(cursor(STUD, QuarterTurn::R0), None));
    assert_eq!(free_turn[0].pose.heading(), 9);
}

#[test]
fn moves_the_held_item_up_or_down_only_as_far_as_the_query_lets_it_rise() {
    let mut layout = layout();
    let raised = Pose::new(at(0, 0), 0, 3 * PLATE);
    layout
        .place(PlacementId(1), &[connector(&layout, "hooks.end", raised)])
        .unwrap();
    let held = [end(&layout, 0, 0, HALF_TURN)];
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let cursor = Pose::new(at(STUD, 0), 0, 0);

    let free = snapped(&mut layout, &query(cursor, Some(0)));
    assert_eq!(free[0].pose.height(), 3 * PLATE);
    let pinned = SnapQuery {
        rise: 0,
        ..query(cursor, Some(0))
    };
    assert!(snapped(&mut layout, &pinned).is_empty());
}

#[test]
fn a_spin_free_mate_keeps_the_held_heading_and_ranks_the_least_turn_first() {
    let mut layout = layout();
    let socket = connector(&layout, "hooks.socket", Pose::new(at(0, 0), 0, 0));
    layout.place(PlacementId(1), &[socket]).unwrap();
    let stud = connector(&layout, "hooks.stud", Pose::new(at(0, 0), 0, 0));
    layout.hold(plugin_lattice(&layout), &[stud]).unwrap();

    let candidates = snapped(&mut layout, &query(Pose::new(at(STUD, 0), 5, 0), None));
    assert_eq!(candidates.len(), CANDIDATES);
    assert_eq!(candidates[0].pose.heading(), 5);
    assert_eq!(candidates[0].turned, 0);
    assert!(candidates
        .windows(2)
        .all(|pair| pair[0].turned <= pair[1].turned));
}

#[test]
fn ranks_by_gap_then_turn_and_offers_each_pose_once() {
    let mut layout = layout();
    layout
        .place(
            PlacementId(1),
            &[end(&layout, 0, 0, 0), end(&layout, 8 * STUD, 0, HALF_TURN)],
        )
        .unwrap();
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let cursor = Pose::new(at(STUD / 2, 0), 0, 0);

    let candidates = snapped(&mut layout, &query(cursor, Some(0)));

    assert!(candidates
        .windows(2)
        .all(|pair| pair[0].gap <= pair[1].gap && pair[0].pose != pair[1].pose));
    let bridging = candidates
        .iter()
        .find(|candidate| candidate.joins == 2)
        .expect("the bar bridges the gap exactly");
    assert_eq!(bridging.pose, Pose::new(at(0, 0), 0, 0));
}

fn joins_offered_onto_ends_at_the_origin(headings: &[i64]) -> Vec<u32> {
    let mut layout = layout();
    for (placement, &heading) in (1..).zip(headings) {
        let laid = end(&layout, 0, 0, heading);
        layout.place(PlacementId(placement), &[laid]).unwrap();
    }
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    snapped(
        &mut layout,
        &query(Pose::new(at(STUD / 2, 0), 0, 0), Some(0)),
    )
    .iter()
    .map(|candidate| candidate.joins)
    .collect()
}

#[test]
fn a_held_end_joins_no_placed_end_that_shares_its_point_with_another() {
    let alone = joins_offered_onto_ends_at_the_origin(&[0]);
    let coincident = joins_offered_onto_ends_at_the_origin(&[0, 0]);
    let crowded = joins_offered_onto_ends_at_the_origin(&[0, 0, 0]);

    assert!(alone.contains(&1));
    assert!(!coincident.is_empty() && coincident.iter().all(|&joins| joins == 0));
    assert!(!crowded.is_empty() && crowded.iter().all(|&joins| joins == 0));
}

#[test]
fn counts_the_held_connectors_joining_open_ends_at_a_pose_as_its_candidates_count_them() {
    let mut layout = layout();
    layout
        .place(
            PlacementId(1),
            &[end(&layout, 0, 0, 0), end(&layout, 8 * STUD, 0, HALF_TURN)],
        )
        .unwrap();
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let candidates = snapped(
        &mut layout,
        &query(Pose::new(at(STUD / 2, 0), 0, 0), Some(0)),
    );

    assert!(!candidates.is_empty());
    for candidate in &candidates {
        assert_eq!(layout.snap_joins(&candidate.pose), candidate.joins);
    }
    assert_eq!(
        [
            Pose::new(at(0, 0), 0, 0),
            Pose::new(at(STUD, 0), 0, 0),
            Pose::new(at(0, 0), 0, PLATE),
        ]
        .map(|pose| layout.snap_joins(&pose)),
        [2, 0, 0]
    );
    layout.release();
    assert_eq!(layout.snap_joins(&Pose::new(at(0, 0), 0, 0)), 0);
}

#[test]
fn refuses_an_unknown_kind_a_placement_placed_twice_and_an_unknown_lattice() {
    let mut layout = layout();
    let stray = Connector {
        kind: ConnectorKind(40),
        group: 0,
        frame: Pose::IDENTITY,
    };
    assert_eq!(
        layout.place(PlacementId(1), &[stray]),
        Err(PlaceError::UnknownKind(40))
    );
    layout.place(PlacementId(1), &[]).unwrap();
    assert_eq!(
        layout.place(PlacementId(1), &[]),
        Err(PlaceError::Placed(PlacementId(1)))
    );
    assert_eq!(
        layout.hold(LatticeId(9), &[]),
        Err(HoldError::UnknownLattice(9))
    );
    assert_eq!(
        layout.hold(plugin_lattice(&layout), &[stray]),
        Err(HoldError::UnknownKind(40))
    );
    layout.release();
    assert!(layout.snap(&query(Pose::IDENTITY, None)).is_empty());
}

#[test]
fn ends_in_different_groups_or_owned_by_different_plugins_never_mate() {
    let mut layout = layout_of(vec![
        Box::new(Hooks {
            id: "hooks",
            spin: false,
        }),
        Box::new(Hooks {
            id: "other",
            spin: false,
        }),
    ])
    .unwrap();
    let theirs = connector(&layout, "other.end", Pose::new(at(0, 0), 0, 0));
    let regrouped = Connector {
        group: 2,
        ..end(&layout, 4 * STUD, 0, 0)
    };
    layout.place(PlacementId(1), &[theirs, regrouped]).unwrap();
    layout
        .hold(plugin_lattice(&layout), &[end(&layout, 0, 0, HALF_TURN)])
        .unwrap();

    let far = SnapQuery {
        reach: FAR,
        reach_behind: FAR,
        ..query(Pose::new(at(STUD, 0), 0, 0), Some(0))
    };
    assert!(snapped(&mut layout, &far).is_empty());
}

#[test]
fn turning_and_moving_the_whole_world_and_the_aim_turns_and_moves_every_answer_alike() {
    let base = {
        let mut layout = layout();
        layout
            .place(PlacementId(1), &[end(&layout, 3 * STUD, -2 * STUD, 5)])
            .unwrap();
        let held = bar(&layout, 8);
        layout.hold(plugin_lattice(&layout), &held).unwrap();
        snapped(
            &mut layout,
            &query(Pose::new(at(4 * STUD, -STUD), 7, 0), Some(1)),
        )
    };
    assert!(!base.is_empty());
    for heading in 0..i64::from(HEADINGS) {
        let shift = Pose::new(at(11 * STUD, 5 * STUD), heading, 2 * PLATE);
        let mut layout = layout();
        let open = end(&layout, 3 * STUD, -2 * STUD, 5);
        layout
            .place(
                PlacementId(1),
                &[Connector {
                    frame: shift.then(open.frame),
                    ..open
                }],
            )
            .unwrap();
        let held = bar(&layout, 8);
        layout.hold(plugin_lattice(&layout), &held).unwrap();
        let moved = snapped(
            &mut layout,
            &query(shift.then(Pose::new(at(4 * STUD, -STUD), 7, 0)), Some(1)),
        );
        let expected: Vec<Pose> = base.iter().map(|c| shift.then(c.pose)).collect();
        let found: Vec<Pose> = moved.iter().map(|c| c.pose).collect();
        assert_eq!(found, expected, "turned by {heading}");
    }
}

#[test]
fn refuses_a_rule_that_is_not_symmetric_and_a_lattice_named_like_the_built_in_one() {
    struct Lopsided;
    impl Described for Lopsided {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new("lopsided"), 1)
        }
    }
    impl LayoutPlugin for Lopsided {
        fn load(&mut self, _: PartKey, _: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }
        fn unload(&mut self, _: PartKey) {}
        fn mating_rule(&self) -> Option<&dyn MatingRule> {
            Some(self)
        }
    }
    impl MatingRule for Lopsided {
        fn kinds(&self) -> &'static [&'static str] {
            &["hook", "eye"]
        }
        fn turns(&self, held: usize, placed: usize) -> Turns {
            if (held, placed) == (0, 1) {
                Turns::only(4)
            } else {
                Turns::NONE
            }
        }
    }
    assert_eq!(
        layout_of(vec![Box::new(Lopsided)]).err(),
        Some(LayoutError::Mating(MatingError::Asymmetric {
            plugin: PluginId::new("lopsided"),
            held: "hook",
            placed: "eye",
        }))
    );
    assert_eq!(
        layout_of(vec![Box::new(Hooks {
            id: QUARTER_TURN_LATTICE,
            spin: true,
        })])
        .err(),
        Some(LayoutError::LatticeNamed(QUARTER_TURN_LATTICE))
    );
}

#[test]
fn pinned_to_one_target_offers_every_held_connector_that_mates_it_however_far_and_no_other_target()
{
    let mut layout = layout();
    layout
        .place(
            PlacementId(1),
            &[end(&layout, 0, 0, 0), end(&layout, 2 * STUD, 0, 0)],
        )
        .unwrap();
    let held = bar(&layout, 8);
    layout.hold(plugin_lattice(&layout), &held).unwrap();
    let pinned = SnapQuery {
        target: Some((PlacementId(1), 0)),
        ..query(Pose::new(at(STUD, 0), 0, 0), Some(0))
    };

    let candidates = snapped(&mut layout, &pinned);

    let mut helds: Vec<u32> = candidates.iter().map(|c| c.held).collect();
    helds.sort_unstable();
    assert_eq!(helds, [0, 1]);
    assert!(candidates
        .iter()
        .all(|c| (c.placement, c.target) == (PlacementId(1), 0)));
    assert!(candidates.iter().any(|c| c.gap > REACH));
    let unpinned = snapped(&mut layout, &query(Pose::new(at(STUD, 0), 0, 0), Some(0)));
    assert!(unpinned.iter().any(|c| c.target == 1));
}

#[test]
fn an_unlimited_reach_finds_every_free_end_however_far() {
    let mut layout = layout();
    layout
        .place(
            PlacementId(1),
            &[end(&layout, 4_000 * STUD, -9_000 * STUD, 0)],
        )
        .unwrap();
    layout
        .hold(plugin_lattice(&layout), &[end(&layout, 0, 0, HALF_TURN)])
        .unwrap();
    let unlimited = SnapQuery {
        reach: f64::INFINITY,
        reach_behind: f64::INFINITY,
        ..query(Pose::IDENTITY, Some(0))
    };

    let found = snapped(&mut layout, &unlimited);

    assert_eq!(found.len(), 1);
    assert_eq!(found[0].pose.position(), at(4_000 * STUD, -9_000 * STUD));
}
