mod support;

use std::collections::{BTreeMap, BTreeSet};

use brick_connect::MatingFace;
use brick_layout::units::{
    PLATE_SIXTEENTHS, REACH_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_LDU, STUD_SIXTEENTHS,
};
use brick_layout::{
    group_member, Collide, Completion, Held, LatticePose, PartFrame, PartKey, PlacementId,
    QuarterTurn, Verdict, GROUP_FRAME, GROUP_HELD,
};
use support::{fixture, library_faces, model_faces, model_parts, part_faces, Scene};

const CUSTOM: &str = "packages/import/test-data/technic-bricks-and-loose-pins.ldr";
const OFFICIAL: &str = "packages/test-fixtures/mils/my-mils-straight.ldr";
const SIDEWAYS_LOWER: &str = "0 Lower\n1 4 0 -10 10 1 0 0 0 0 1 0 -1 0 3701.dat\n";
const SIDEWAYS_UPPER: &str = "0 Upper\n1 4 0 -14 10 1 0 0 0 0 1 0 -1 0 3701.dat\n";
const ONE_BRICK: &str = "0 One brick\n1 0 0 0 0 1 0 0 0 1 0 0 0 1 3700.dat\n";
const TWO_BRICKS_LONG_PIN_FLUSH: &str = "0 Two bricks, long pin through both\n1 0 0 0 0 1 0 0 0 1 0 0 0 1 3700.dat\n1 0 0 0 20 1 0 0 0 1 0 0 0 1 3700.dat\n1 0 0 10 0 0 0 -1 0 1 0 1 0 0 32054.dat\n";
const TWO_BRICKS_LONG_PIN_SHORT: &str = "0 Two bricks, long pin short of the far face\n1 0 0 0 0 1 0 0 0 1 0 0 0 1 3700.dat\n1 0 0 0 20 1 0 0 0 1 0 0 0 1 3700.dat\n1 0 0 10 -4 0 0 -1 0 1 0 1 0 0 32054.dat\n";
const ONE_BRICK_LONG_PIN_OUT: &str = "0 One brick, long pin out of its far face\n1 0 0 0 0 1 0 0 0 1 0 0 0 1 3700.dat\n1 0 0 10 0 0 0 -1 0 1 0 1 0 0 32054.dat\n";
const CUSTOM_DEPTH_LDU: i32 = 80;
const OFFICIAL_SIDE_LDU: i32 = 640;
const PIN_LENGTH_SIXTEENTHS: i32 = 640;
const PLACED: u32 = 1;
const HELD: u32 = 2;

fn upright(x: i32, z: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(x, z, y_plates, QuarterTurn::R0)
}

fn module_scene(source: &str, skip: &[&str]) -> (Scene, PartKey) {
    let parts = part_faces(model_parts(source).iter().map(String::as_str));
    let mut scene = Scene::new();
    let module = scene.load("module", &model_faces(source, &parts));
    for (name, faces) in &parts {
        if !skip.contains(&name.as_str()) {
            scene.load(name, faces);
        }
    }
    (scene, module)
}

fn held(part: PartKey, pose: LatticePose) -> Held {
    Held {
        placement: PlacementId(HELD),
        part,
        pose,
    }
}

fn pair_scene(source: &str, skip: &[&str], pose: LatticePose) -> (Scene, Held) {
    let (mut scene, module) = module_scene(source, skip);
    scene.place(PLACED, module, upright(0, 0, 0));
    (scene, held(module, pose))
}

fn names(scene: &Scene, found: &[Completion]) -> Vec<String> {
    found
        .iter()
        .map(|c| scene.name(c.part).to_string())
        .collect()
}

fn joins(found: &[Completion]) -> BTreeSet<[(u32, u32); 2]> {
    found
        .iter()
        .map(|c| {
            c.joins
                .map(|(placement, connector)| (placement.0, connector.0))
        })
        .collect()
}

fn assert_upright_and_seated(scene: &Scene, found: &[Completion], held: Held) {
    for completion in found {
        assert_eq!(completion.pose.turn, QuarterTurn::R0);
        assert_eq!(completion.pose.x % STUD_LDU, 0);
        assert_eq!(completion.pose.z % STUD_LDU, 0);
        let [x, y, z] = completion.frame.offset;
        assert!((0..STUD_SIXTEENTHS).contains(&x) && (0..STUD_SIXTEENTHS).contains(&z));
        assert!((0..PLATE_SIXTEENTHS).contains(&y));
        assert!(
            scene.engages_both_holes(completion, held),
            "{completion:?} engages both holes"
        );
    }
}

#[test]
fn a_custom_module_beside_its_copy_gets_every_pin_from_its_own_file_at_each_lined_up_hole() {
    let (scene, held) = pair_scene(&fixture(CUSTOM), &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let (out, _) = scene.hold(held);
    assert!(out.unmet.is_empty());
    assert_eq!(joins(&out.completions).len(), 3);
    let offered: BTreeSet<String> = names(&scene, &out.completions).into_iter().collect();
    assert_eq!(
        offered,
        BTreeSet::from(["2780.dat".to_string(), "3673.dat".to_string()])
    );
    assert_eq!(out.completions.len(), 6);
    assert_upright_and_seated(&scene, &out.completions, held);
    let ranks: BTreeSet<[i32; 4]> = out.completions.iter().map(|c| c.rank).collect();
    assert_eq!(ranks, BTreeSet::from([[0, PIN_LENGTH_SIXTEENTHS, 0, 0]]));
}

#[test]
fn an_axle_that_seats_both_holes_ranks_after_every_round_pin_that_does() {
    let parts = part_faces(["3701.dat", "2780.dat", "3673.dat", "32062.dat"]);
    let mut scene = Scene::new();
    let brick = scene.load("brick", &parts["3701.dat"]);
    for pin in ["2780.dat", "3673.dat", "32062.dat"] {
        scene.load(pin, &parts[pin]);
    }
    scene.place(PLACED, brick, upright(0, 0, 0));
    let (out, _) = scene.hold(held(brick, upright(0, STUD_LDU, 0)));
    let mut by_pair: BTreeMap<_, Vec<(String, [i32; 4])>> = BTreeMap::new();
    for completion in &out.completions {
        by_pair
            .entry(completion.joins)
            .or_default()
            .push((scene.name(completion.part).to_string(), completion.rank));
    }
    assert_eq!(by_pair.len(), 3);
    for offers in by_pair.values() {
        let offered: BTreeSet<&str> = offers.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(
            offered,
            BTreeSet::from(["2780.dat", "32062.dat", "3673.dat"])
        );
        let axle = offers
            .iter()
            .find(|(name, _)| name == "32062.dat")
            .map(|(_, rank)| *rank);
        let pins: Vec<[i32; 4]> = offers
            .iter()
            .filter(|(name, _)| name != "32062.dat")
            .map(|(_, rank)| *rank)
            .collect();
        assert!(pins.iter().all(|pin| Some(*pin) < axle), "{offers:?}");
        assert_eq!(axle.map(|rank| rank[0]), Some(2));
    }
}

#[test]
fn the_registered_plugin_proposes_through_the_world_exactly_what_the_bridge_does() {
    let (scene, held) = pair_scene(&fixture(CUSTOM), &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let (direct, _) = scene.hold(held);
    assert_eq!(scene.hold_through_registry(held), direct);
}

#[test]
fn the_count_at_each_held_pose_is_the_number_of_joins_its_proposals_name() {
    let (scene, held) = pair_scene(&fixture(CUSTOM), &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let mut joined = 0;
    for dx in -3..=3 {
        for dz in -3..=3 {
            let at = Held {
                pose: upright(dx * STUD_LDU, CUSTOM_DEPTH_LDU + dz * STUD_LDU, 0),
                ..held
            };
            let (out, _) = scene.hold(at);
            let joins: BTreeSet<_> = out.completions.iter().map(|c| c.joins).collect();
            assert_eq!(
                scene.count_held(at) as usize,
                joins.len(),
                "at {:?}",
                at.pose
            );
            joined += joins.len();
        }
    }
    assert!(joined > 0);
}

#[test]
fn a_held_module_gets_the_same_pins_as_the_same_module_placed_there() {
    let (mut scene, held) = pair_scene(&fixture(CUSTOM), &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let (shown, _) = scene.hold(held);
    scene.place(HELD, held.part, held.pose);
    assert_eq!(scene.propose_placed(held), shown);
}

#[test]
fn a_module_moved_while_still_placed_never_bridges_to_its_old_self() {
    let source = fixture(CUSTOM);
    let (mut scene, module) = module_scene(&source, &[]);
    scene.place(PLACED, module, upright(0, 0, 0));
    let (unplaced, _) = scene.hold(held(module, upright(0, CUSTOM_DEPTH_LDU, 0)));
    scene.place(HELD, module, upright(0, -CUSTOM_DEPTH_LDU, 0));
    let (moving, _) = scene.hold(held(module, upright(0, CUSTOM_DEPTH_LDU, 0)));
    assert_eq!(moving, unplaced);
    let (in_place, _) = scene.hold(held(module, upright(0, -CUSTOM_DEPTH_LDU, 0)));
    assert_eq!(in_place.completions.len(), 6);
    for completion in &in_place.completions {
        let mut placements = completion.joins.map(|(placement, _)| placement.0);
        placements.sort_unstable();
        assert_eq!(placements, [PLACED, HELD]);
    }
}

#[test]
fn a_frictionless_pin_is_still_offered_when_it_is_the_only_one_loaded() {
    let (scene, held) = pair_scene(
        &fixture(CUSTOM),
        &["2780.dat"],
        upright(0, CUSTOM_DEPTH_LDU, 0),
    );
    let (out, _) = scene.hold(held);
    assert_eq!(names(&scene, &out.completions), vec!["3673.dat"; 3]);
    assert_upright_and_seated(&scene, &out.completions, held);
}

#[test]
fn lined_up_empty_holes_with_no_pin_loaded_are_reported_unmet() {
    let (scene, held) = pair_scene(
        &fixture(CUSTOM),
        &["2780.dat", "3673.dat"],
        upright(0, CUSTOM_DEPTH_LDU, 0),
    );
    let (out, _) = scene.hold(held);
    assert!(out.completions.is_empty());
    assert_eq!(out.unmet.len(), 3);
}

struct Everything;

impl Collide for Everything {
    fn collides(&self, _part: PartKey, _pose: LatticePose, _frame: PartFrame) -> Verdict {
        Verdict::Blocked
    }
}

#[test]
fn a_pin_the_world_s_solids_refuse_is_not_offered_and_its_holes_are_reported_unmet() {
    let (scene, held) = pair_scene(&fixture(CUSTOM), &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let (out, _) = scene.hold_among(held, &Everything);
    assert!(out.completions.is_empty());
    assert_eq!(out.unmet.len(), 3);
}

#[test]
fn modules_that_do_not_abut_get_no_pins() {
    let source = fixture(CUSTOM);
    let (mut scene, module) = module_scene(&source, &[]);
    scene.place(PLACED, module, upright(0, 0, 0));
    for depth in [CUSTOM_DEPTH_LDU + STUD_LDU, CUSTOM_DEPTH_LDU - STUD_LDU] {
        let (out, _) = scene.hold(held(module, upright(0, depth, 0)));
        assert!(
            out.completions.is_empty() && out.unmet.is_empty(),
            "at depth {depth}"
        );
    }
}

#[test]
fn the_official_mils_module_pins_its_empty_edge_holes_and_never_a_hole_its_own_pins_fill() {
    let source = fixture(OFFICIAL);
    let (mut scene, module) = module_scene(&source, &[]);
    scene.place(PLACED, module, upright(0, 0, 0));
    let behind = held(module, upright(0, OFFICIAL_SIDE_LDU, 0));
    let (out, _) = scene.hold(behind);
    assert_eq!(names(&scene, &out.completions), vec!["2780.dat"; 6]);
    assert!(out.unmet.is_empty());
    assert_upright_and_seated(&scene, &out.completions, behind);

    let beside = held(module, upright(OFFICIAL_SIDE_LDU, 0, 0));
    let (out, _) = scene.hold(beside);
    assert_upright_and_seated(&scene, &out.completions, beside);
    let rows: BTreeSet<i32> = out.completions.iter().map(|c| c.pose.z).collect();
    assert_eq!(rows, BTreeSet::from([-260, -220, 220, 260]));
    assert!(out.unmet.is_empty());
}

#[test]
fn a_pin_across_vertical_holes_is_tilted_in_its_frame_while_its_pose_stays_upright() {
    let parts = part_faces(["3701.dat", "2780.dat"]);
    let mut scene = Scene::new();
    let lower = scene.load("lower", &model_faces(SIDEWAYS_LOWER, &parts));
    let upper = scene.load("upper", &model_faces(SIDEWAYS_UPPER, &parts));
    for (name, faces) in &parts {
        scene.load(name, faces);
    }
    scene.place(PLACED, lower, upright(0, 0, 0));
    let above = held(upper, upright(0, 0, 2));
    let (out, _) = scene.hold(above);
    assert_eq!(names(&scene, &out.completions), vec!["2780.dat"; 3]);
    assert_upright_and_seated(&scene, &out.completions, above);
    assert!(out
        .completions
        .iter()
        .all(|c| c.frame.orientation.quarter_turn().is_none()));
}

fn offered_beside(placed: &str, held_z: i32) -> (Vec<String>, usize) {
    let parts = part_faces(["3700.dat", "32054.dat", "2780.dat", "3705.dat"]);
    let mut scene = Scene::new();
    let model = scene.load("placed", &model_faces(placed, &parts));
    let brick = scene.load("held", &model_faces(ONE_BRICK, &parts));
    for candidate in ["2780.dat", "3705.dat"] {
        scene.load(candidate, &parts[candidate]);
    }
    scene.place(PLACED, model, upright(0, 0, 0));
    let (out, _) = scene.hold(held(brick, upright(0, held_z, 0)));
    (names(&scene, &out.completions), out.unmet.len())
}

#[test]
fn a_hole_a_pin_fills_to_its_face_from_the_bore_s_other_end_is_filled_like_one_it_enters_and_one_it_stops_short_in_is_still_open(
) {
    let past_two_bricks = -2 * STUD_LDU;
    assert_eq!(
        offered_beside(TWO_BRICKS_LONG_PIN_FLUSH, past_two_bricks),
        (Vec::new(), 0)
    );
    assert_eq!(
        offered_beside(ONE_BRICK_LONG_PIN_OUT, -STUD_LDU),
        (Vec::new(), 0)
    );
    assert_eq!(
        offered_beside(TWO_BRICKS_LONG_PIN_SHORT, past_two_bricks),
        (vec!["2780.dat".to_string(), "3705.dat".to_string()], 0)
    );
}

type Seen = Vec<(String, LatticePose, PartFrame, [(u32, u32); 2], [i32; 4])>;

fn seen(scene: &mut Scene, module: PartKey) -> Seen {
    scene.place(PLACED, module, upright(0, 0, 0));
    let (out, _) = scene.hold(held(module, upright(0, CUSTOM_DEPTH_LDU, 0)));
    let mut seen: Seen = out
        .completions
        .iter()
        .map(|c| {
            (
                scene.name(c.part).to_string(),
                c.pose,
                c.frame,
                c.joins
                    .map(|(placement, connector)| (placement.0, connector.0)),
                c.rank,
            )
        })
        .collect();
    seen.sort_by(|a, b| (&a.0, a.3).cmp(&(&b.0, b.3)));
    seen
}

#[test]
fn loading_a_part_again_or_in_another_order_changes_no_completion() {
    let source = fixture(CUSTOM);
    let parts = part_faces(model_parts(&source).iter().map(String::as_str));
    let names: Vec<&String> = parts.keys().collect();
    let scene_loading = |order: &[&String], twice: bool| {
        let mut scene = Scene::new();
        let module_faces = model_faces(&source, &parts);
        let module = scene.load("module", &module_faces);
        for name in order {
            scene.load(name, &parts[*name]);
            if twice {
                scene.load(name, &parts[*name]);
                scene.load("module", &module_faces);
            }
        }
        (scene, module)
    };
    let (mut once, module) = scene_loading(&names, false);
    let expected = seen(&mut once, module);
    assert_eq!(expected.len(), 6);
    let (mut again, module) = scene_loading(&names, true);
    assert_eq!(seen(&mut again, module), expected);
    let backward: Vec<&String> = names.iter().rev().copied().collect();
    let (mut reversed, module) = scene_loading(&backward, false);
    assert_eq!(seen(&mut reversed, module), expected);
}

fn turned(turn: QuarterTurn, x: i32, z: i32) -> LatticePose {
    let (tx, tz) = turn.rotate(x, z);
    LatticePose::new(tx, tz, 0, turn)
}

type Turned = BTreeSet<(String, [(u32, u32); 2], [i32; 3])>;

#[test]
fn turning_both_modules_together_turns_every_pin_with_them_and_keeps_its_holes() {
    let source = fixture(CUSTOM);
    let mut per_turn: Vec<Turned> = Vec::new();
    for turn in QuarterTurn::ALL {
        let (mut scene, module) = module_scene(&source, &[]);
        scene.place(PLACED, module, turned(turn, 0, 0));
        let moved = held(module, turned(turn, 0, CUSTOM_DEPTH_LDU));
        let (out, _) = scene.hold(moved);
        assert_upright_and_seated(&scene, &out.completions, moved);
        let back = turn.inverse();
        per_turn.push(
            out.completions
                .iter()
                .map(|c| {
                    let [x, y, z] = c.origin().expect("a completion is within reach");
                    let (bx, bz) = back.rotate(x, z);
                    (
                        scene.name(c.part).to_string(),
                        c.joins
                            .map(|(placement, connector)| (placement.0, connector.0)),
                        [bx, y, bz],
                    )
                })
                .collect(),
        );
    }
    assert_eq!(per_turn[0].len(), 6);
    assert!(per_turn.iter().all(|found| *found == per_turn[0]));
}

fn snap_faces(faces: &[MatingFace]) -> Vec<String> {
    let mut read: Vec<String> = faces
        .iter()
        .map(|face| {
            format!(
                "{:?} {:?} {:?} caps {} slide {} group {:?} {:?}",
                face.gender,
                face.sixteenths,
                face.direction,
                face.caps,
                face.slide,
                face.group,
                face.sections
                    .iter()
                    .map(|section| (section.code, section.size, section.length))
                    .collect::<Vec<_>>()
            )
        })
        .collect();
    read.sort();
    read
}

#[test]
fn the_friction_and_frictionless_pin_halves_read_as_the_same_faces() {
    let halves = library_faces(["p/confric5.dat", "p/connect.dat"].map(String::from));
    let friction = snap_faces(&halves["p/confric5.dat"]);
    assert!(!friction.is_empty());
    assert_eq!(friction, snap_faces(&halves["p/connect.dat"]));
}

fn last_stud_in_reach() -> i32 {
    REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU / STUD_LDU * STUD_LDU
}

fn held_beside_a_copy_at(source: &str, z: i32) -> (Scene, Held) {
    let (mut scene, module) = module_scene(source, &[]);
    scene.place(PLACED, module, upright(0, z - CUSTOM_DEPTH_LDU, 0));
    (scene, held(module, upright(0, z, 0)))
}

#[test]
fn a_module_held_with_its_origin_on_the_last_stud_in_reach_gets_every_pin_though_its_faces_run_past_it_and_one_held_a_stud_further_gets_none(
) {
    let source = fixture(CUSTOM);
    let (reference, at_the_origin) = pair_scene(&source, &[], upright(0, CUSTOM_DEPTH_LDU, 0));
    let (expected, _) = reference.hold(at_the_origin);

    let (scene, at_the_edge) = held_beside_a_copy_at(&source, last_stud_in_reach());
    let furthest = scene
        .world
        .faces(at_the_edge.part)
        .expect("the held part is loaded")
        .iter()
        .filter_map(|face| {
            at_the_edge
                .pose
                .place((face.origin[0], face.origin[1], face.origin[2]))
        })
        .map(|(_, _, z)| z)
        .max();
    assert!(furthest.is_some_and(|z| z > REACH_SIXTEENTHS));
    let (edge, edge_count) = scene.hold_everywhere(at_the_edge);
    assert!(edge.unmet.is_empty());
    assert_eq!(edge.completions.len(), 6);
    assert_eq!(edge_count, 3);
    assert_eq!(joins(&edge.completions), joins(&expected.completions));
    assert_eq!(
        names(&scene, &edge.completions),
        names(&reference, &expected.completions)
    );
    let ranks = |found: &[Completion]| found.iter().map(|c| c.rank).collect::<Vec<_>>();
    assert_eq!(ranks(&edge.completions), ranks(&expected.completions));

    let (scene, past) = held_beside_a_copy_at(&source, last_stud_in_reach() + STUD_LDU);
    let (beyond, beyond_count) = scene.hold_everywhere(past);
    assert!(beyond.completions.is_empty());
    assert!(beyond.unmet.is_empty());
    assert_eq!(beyond_count, 0);
}

fn group_scene() -> (Scene, PartKey, PartKey) {
    let source = fixture(CUSTOM);
    let parts = part_faces(
        model_parts(&source)
            .iter()
            .map(String::as_str)
            .chain(["3003.dat"]),
    );
    let mut scene = Scene::new();
    let module = scene.load("module", &model_faces(&source, &parts));
    let anchor = scene.load("3003.dat", &parts["3003.dat"]);
    for (name, faces) in &parts {
        scene.load(name, faces);
    }
    scene.place(PLACED, module, upright(0, 0, 0));
    (scene, module, anchor)
}

fn carried_group(scene: &mut Scene, module: PartKey, anchor: PartKey, members: &[LatticePose]) {
    scene.place(GROUP_FRAME.0, anchor, upright(0, 4000, 0));
    for (index, &pose) in members.iter().enumerate() {
        let index = u32::try_from(index).expect("a few members");
        scene.place(group_member(index).0, module, pose);
    }
}

#[test]
fn a_moved_group_offers_pins_for_every_member_it_carries_and_none_inside_the_group() {
    let (mut scene, module, anchor) = group_scene();
    let beside = upright(0, CUSTOM_DEPTH_LDU, 0);
    carried_group(
        &mut scene,
        module,
        anchor,
        &[
            upright(0, 4000 + CUSTOM_DEPTH_LDU, 0),
            upright(0, 4000 + 2 * CUSTOM_DEPTH_LDU, 0),
        ],
    );
    let alone = scene
        .hold_through_registry(held(module, beside))
        .completions;
    let group = Held {
        placement: GROUP_HELD,
        part: anchor,
        pose: upright(0, 0, 0),
    };
    let (out, count) = scene.hold_group(group);
    assert_eq!(joins(&alone).len(), 3);
    assert_eq!(joins(&out.completions).len(), joins(&alone).len());
    assert_eq!(count, 3);
    for completion in &out.completions {
        let sides = completion.joins.map(|(placement, _)| placement.0);
        assert!(sides.contains(&PLACED), "{completion:?}");
        assert!(sides.contains(&group_member(0).0), "{completion:?}");
    }
    let shifted: BTreeSet<[i32; 3]> = alone
        .iter()
        .map(|c| c.origin().expect("a seated pin"))
        .collect();
    let found: BTreeSet<[i32; 3]> = out
        .completions
        .iter()
        .map(|c| c.origin().expect("a seated pin"))
        .collect();
    assert_eq!(found, shifted);
}

#[test]
fn a_group_staged_at_a_quarter_turn_carries_its_members_to_the_held_frame() {
    let (mut scene, module, anchor) = group_scene();
    let straight = scene.hold_through_registry(held(module, upright(0, CUSTOM_DEPTH_LDU, 0)));
    scene.place(
        GROUP_FRAME.0,
        anchor,
        LatticePose::new(4000, 0, 0, QuarterTurn::R90),
    );
    scene.place(
        group_member(0).0,
        module,
        LatticePose::new(4000 + CUSTOM_DEPTH_LDU, 0, 0, QuarterTurn::R90),
    );
    let (turned, count) = scene.hold_group(Held {
        placement: GROUP_HELD,
        part: anchor,
        pose: upright(0, 0, 0),
    });
    assert_eq!(count, 3);
    let origins = |found: &[Completion]| -> BTreeSet<[i32; 3]> {
        found
            .iter()
            .map(|c| c.origin().expect("a seated pin"))
            .collect()
    };
    assert_eq!(origins(&turned.completions), origins(&straight.completions));
}
