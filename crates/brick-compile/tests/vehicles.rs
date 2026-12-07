#[path = "support/running_gear.rs"]
mod running_gear;

use std::fs;
use std::path::Path;

use brick_compile::bake::VehiclesError;
use brick_compile::vehicle::{Bogie, Vehicle, VehicleError};
use running_gear::Pipeline;

const MY_WAGONS: &str =
    include_str!("../../../packages/import/test-data/my-container-and-tank-wagons.ldr");

const MY_WAGON_IN_A_CRANE_YARD: &str =
    include_str!("../../../packages/import/test-data/my-wagon-in-a-crane-yard.ldr");

const FIRST_WAGON: &str = "0 The first of my wagons, alone
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 270 -63 0 0 0 -1 0 1 0 1 0 0 2920.dat
1 0 307 -59 0 0 0 -1 0 1 0 1 0 0 73092.dat
1 0 -140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 -200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -270 -63 0 0 0 1 0 1 0 -1 0 0 2920.dat
1 0 -307 -59 0 0 0 1 0 1 0 -1 0 0 73092.dat
";

const TRACK_UNDER_IT: &str = "1 71 160 16 0 1 0 0 0 1 0 0 0 1 53401.dat
1 71 -160 16 0 1 0 0 0 1 0 0 0 1 53401.dat
";

const BRICK_HANGING_INTO_THE_TRACK: &str = "1 4 250 -71 0 1 0 0 0 1 0 0 0 1 2453b.dat
";

const PART_HEADER: &str = "0 !LDRAW_ORG Part UPDATE 2026-01
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
0 BFC CERTIFY CCW
";

const AXLE: &str = "1 16 -44 0 0 0 88 0 2.5 0 0 0 0 2.5 4-4cyli.dat
";

const FLANGED_WHEEL: &str = "1 16 0 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat
1 16 6 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat
";

const PLAIN_WHEEL: &str = "1 16 0 0 0 0 8 0 21 0 0 0 0 21 4-4cyli.dat
";

const WHEELS_ON_AN_AXLE: &str = "1 16 52 0 0 -1 0 0 0 1 0 0 0 -1 my-wheel.dat
1 16 -52 0 0 1 0 0 0 1 0 0 0 1 my-wheel.dat
1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-axle.dat
";

const WAGON_ON_MY_WHEELSETS: &str = "0 A wagon on my own wheelsets
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 120 -46 0 0 0 1 0 1 0 -1 0 0 my-wheelset.dat
1 0 -120 -46 0 0 0 1 0 1 0 -1 0 0 my-wheelset.dat
";

const JUMPER_ON_A_FIXED_AXLE_WAGON: &str = "0 A wagon on fixed axles with a jumper on its floor
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 150 -71 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -150 -71 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 4 0 -87 0 1 0 0 0 1 0 0 0 1 3794b.dat
";

const COUPLERS_AT_240: &str = "1 0 240 -63 0 0 0 -1 0 1 0 1 0 0 2920.dat
1 0 277 -59 0 0 0 -1 0 1 0 1 0 0 73092.dat
1 0 -240 -63 0 0 0 1 0 1 0 -1 0 0 2920.dat
1 0 -277 -59 0 0 0 1 0 1 0 -1 0 0 73092.dat
";

const BOGIE_AT_ONE_END_FIXED_AXLE_AT_THE_OTHER: &str =
    "0 A wagon on a bogie at one end and a fixed axle at the other
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -200 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -200 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const FIXED_AXLE_UNDER_THE_MIDDLE: &str = "1 0 0 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 0 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 0 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const FIXED_AXLES_UNDER_BOTH_ENDS: &str = "1 0 -220 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -220 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -220 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 220 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 220 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 220 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const THREE_BODIES_ON_TURNTABLE_TRUCKS: &str =
    "0 Three bodies articulated on turntable trucks they share
1 0 -600 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 600 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 -840 -63 0 1 0 0 0 1 0 0 0 1 3795.dat
1 0 -880 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -800 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 7 -840 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 0 -300 -63 0 1 0 0 0 1 0 0 0 1 3795.dat
1 0 -340 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -260 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 7 -340 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 7 -260 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 0 300 -63 0 1 0 0 0 1 0 0 0 1 3795.dat
1 0 260 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 340 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 7 260 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 7 340 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 0 840 -63 0 1 0 0 0 1 0 0 0 1 3795.dat
1 0 800 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 880 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 7 840 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 0 870 -63 0 0 0 -1 0 1 0 1 0 0 2920.dat
1 0 907 -59 0 0 0 -1 0 1 0 1 0 0 73092.dat
1 0 -870 -63 0 0 0 1 0 1 0 -1 0 0 2920.dat
1 0 -907 -59 0 0 0 1 0 1 0 -1 0 0 73092.dat
";

#[derive(Debug, PartialEq)]
enum End {
    Bogie,
    SharedBogie,
    Axle,
}

fn ends(vehicle: &Vehicle) -> [End; 2] {
    vehicle
        .guides
        .each_ref()
        .map(|guide| match (guide.bogie, guide.articulated) {
            (None, _) => End::Axle,
            (Some(_), false) => End::Bogie,
            (Some(_), true) => End::SharedBogie,
        })
}

fn couplings(vehicle: &Vehicle) -> [bool; 2] {
    [&vehicle.front_coupler, &vehicle.rear_coupler].map(Option::is_some)
}

fn omr(file: &str) -> String {
    fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../.cache/omr")
            .join(file),
    )
    .expect("the pinned OMR fixture models are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`")
}

fn refusal(text: &str) -> VehicleError {
    match Pipeline::new().vehicles(text) {
        Err(VehiclesError::Detection(error)) => error,
        other => panic!("the running gear should be refused, but reads as {other:?}"),
    }
}

fn part(name: &str, body: &str) -> String {
    format!("0 {name}\n0 Name: {name}\n{PART_HEADER}{body}")
}

fn with_my_wheelsets(wheel: &str) -> Pipeline {
    Pipeline::new()
        .with_part("parts/my-wheel.dat", &part("my-wheel.dat", wheel))
        .with_part("parts/my-axle.dat", &part("my-axle.dat", AXLE))
        .with_part(
            "parts/my-wheelset.dat",
            &part("my-wheelset.dat", WHEELS_ON_AN_AXLE),
        )
}

fn instances_of(vehicle: &Vehicle) -> Vec<usize> {
    let mut members: Vec<usize> = vehicle
        .body
        .iter()
        .chain(vehicle.bogies.iter().flat_map(|bogie| &bogie.instances))
        .copied()
        .collect();
    members.sort_unstable();
    members
}

#[test]
fn my_wagons_turn_on_their_bogie_pins_and_couple_at_the_magnets_on_their_floors() {
    let vehicles = Pipeline::new()
        .vehicles(MY_WAGONS)
        .expect("the wagons are read");

    let summary: Vec<_> = vehicles
        .iter()
        .map(|vehicle| {
            (
                ends(vehicle),
                vehicle
                    .bogies
                    .iter()
                    .map(|bogie| (bogie.pivot[0], bogie.pivot[1], bogie.axles.len()))
                    .collect::<Vec<_>>(),
                vehicle
                    .wheelsets
                    .iter()
                    .map(|wheelset| wheelset.centre[0])
                    .collect::<Vec<_>>(),
                [&vehicle.front_coupler, &vehicle.rear_coupler]
                    .map(|coupler| coupler.as_ref().map(|c| (c.face[0], c.bogie))),
            )
        })
        .collect();
    let wagon = || {
        (
            [End::Bogie, End::Bogie],
            vec![(140.0, 71.0, 2), (-140.0, 71.0, 2)],
            vec![80.0, 200.0, -200.0, -80.0],
            [Some((315.0, None)), Some((-315.0, None))],
        )
    };
    assert_eq!(summary, vec![wagon(), wagon()]);
}

#[test]
fn my_wagon_turned_to_any_heading_still_turns_on_its_bogie_pins_and_couples() {
    let text = format!(
        "0 FILE turned.ldr\n\
         1 16 0 0 0 0.866025 0 0.5 0 1 0 -0.5 0 0.866025 wagon.ldr\n\
         0 NOFILE\n\
         0 FILE wagon.ldr\n{FIRST_WAGON}0 NOFILE\n"
    );
    let vehicles = Pipeline::new()
        .vehicles(&text)
        .expect("the turned wagon is read");

    let shape: Vec<_> = vehicles
        .iter()
        .map(|vehicle| {
            (
                ends(vehicle),
                vehicle
                    .bogies
                    .iter()
                    .map(|bogie| bogie.axles.len())
                    .collect::<Vec<_>>(),
                vehicle.wheelsets.len(),
                [&vehicle.front_coupler, &vehicle.rear_coupler]
                    .map(|coupler| coupler.as_ref().map(|c| c.bogie)),
            )
        })
        .collect();
    assert_eq!(
        shape,
        vec![(
            [End::Bogie, End::Bogie],
            vec![2, 2],
            4,
            [Some(None), Some(None)]
        )]
    );
}

#[test]
fn a_wagon_standing_on_its_track_leaves_the_track_on_the_ground() {
    let text = format!("{FIRST_WAGON}{TRACK_UNDER_IT}");
    let vehicles = Pipeline::new().vehicles(&text).expect("the wagon is read");

    let wagon_lines = 11;
    assert_eq!(vehicles.len(), 1);
    assert_eq!(
        instances_of(&vehicles[0]),
        (0..wagon_lines).collect::<Vec<_>>()
    );
}

#[test]
fn my_wagon_seated_into_its_rails_under_a_crane_stand_rolls_alone_and_leaves_the_yard_standing() {
    let vehicles = Pipeline::new()
        .vehicles(MY_WAGON_IN_A_CRANE_YARD)
        .expect("the yard is read");

    let wagon_lines = 3..14;
    assert_eq!(
        vehicles.iter().map(instances_of).collect::<Vec<_>>(),
        vec![wagon_lines.collect::<Vec<_>>()]
    );
}

#[test]
fn a_wagon_with_a_brick_hanging_down_into_its_track_holds_the_track_and_does_not_roll() {
    let text = format!("{FIRST_WAGON}{TRACK_UNDER_IT}{BRICK_HANGING_INTO_THE_TRACK}");

    assert_eq!(Pipeline::new().vehicles(&text), Ok(Vec::new()));
}

#[test]
fn wheels_from_my_own_parts_ride_the_rails_by_their_flanges_and_plain_rollers_do_not() {
    let flanged = with_my_wheelsets(FLANGED_WHEEL)
        .vehicles(WAGON_ON_MY_WHEELSETS)
        .expect("the flanged wagon is read");
    let plain = with_my_wheelsets(PLAIN_WHEEL)
        .vehicles(WAGON_ON_MY_WHEELSETS)
        .expect("the plain wagon is read");

    let axle_height = 46.0;
    let flange_radius = 29.0;
    assert_eq!(
        (
            flanged.len(),
            ends(&flanged[0]),
            flanged[0].fixed_axles.len()
        ),
        (1, [End::Axle, End::Axle], 2)
    );
    assert!(flanged[0]
        .rail_contacts
        .iter()
        .all(|contact| contact.rail_top_y > axle_height - flange_radius));
    assert_eq!(plain, Vec::new());
}

#[test]
fn a_jumper_on_the_floor_of_a_fixed_axle_wagon_is_no_bogie_pivot() {
    let vehicles = Pipeline::new()
        .vehicles(JUMPER_ON_A_FIXED_AXLE_WAGON)
        .expect("the wagon is read");

    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (ends(vehicle), vehicle.bogies.len(), vehicle.wheelsets.len()))
            .collect::<Vec<_>>(),
        vec![([End::Axle, End::Axle], 0, 2)]
    );
}

#[test]
fn an_articulated_well_car_runs_as_two_halves_turning_on_the_truck_they_share() {
    let vehicles = Pipeline::new()
        .vehicles(&omr("10170-1.mpd"))
        .expect("10170-1 is read");

    let shape: Vec<_> = vehicles
        .iter()
        .map(|vehicle| (ends(vehicle), couplings(vehicle), vehicle.fixed_axles.len()))
        .collect();
    assert_eq!(
        shape,
        vec![
            ([End::SharedBogie, End::Bogie], [false, true], 0),
            ([End::Bogie, End::SharedBogie], [true, false], 0),
        ]
    );
    let shared: Vec<&Bogie> = vehicles
        .iter()
        .flat_map(|vehicle| {
            vehicle
                .guides
                .iter()
                .filter(|guide| guide.articulated)
                .filter_map(|guide| guide.bogie.map(|b| &vehicle.bogies[b]))
        })
        .collect();
    assert_eq!(
        shared
            .iter()
            .map(|bogie| (bogie.axles.len(), bogie.instances.is_empty()))
            .collect::<Vec<_>>(),
        vec![(2, false), (2, true)]
    );
}

#[test]
fn bodies_articulated_on_turntable_trucks_run_as_a_chain_joined_where_they_share_a_truck() {
    let vehicles = Pipeline::new()
        .vehicles(THREE_BODIES_ON_TURNTABLE_TRUCKS)
        .expect("the articulated train is read");

    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (ends(vehicle), couplings(vehicle)))
            .collect::<Vec<_>>(),
        vec![
            ([End::SharedBogie, End::Bogie], [false, true]),
            ([End::SharedBogie, End::SharedBogie], [false, false]),
            ([End::Bogie, End::SharedBogie], [true, false]),
        ]
    );
    let drawn: Vec<usize> = vehicles.iter().flat_map(instances_of).collect();
    let mut once = drawn.clone();
    once.sort_unstable();
    once.dedup();
    assert_eq!(drawn.len(), once.len());
}

#[test]
fn trucks_that_turn_on_turntables_are_bogies() {
    let vehicles = Pipeline::new()
        .vehicles(&omr("10183-1_Diesel-electric-American-locomotive.mpd"))
        .expect("the Hobby Train diesel is read");

    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (
                ends(vehicle),
                vehicle.bogies.len(),
                vehicle.fixed_axles.len()
            ))
            .collect::<Vec<_>>(),
        vec![([End::Bogie, End::Bogie], 2, 0)]
    );
}

#[test]
fn a_part_with_a_single_stud_up_is_no_pivot_where_its_group_is_clutched_to_the_body() {
    let snow_remover = Pipeline::new()
        .vehicles(&omr("4533-1.mpd"))
        .expect("4533-1 is read");
    let wagon = Pipeline::new()
        .vehicles(&omr("7819-1.mpd"))
        .expect("7819-1 is read");

    assert_eq!(
        [&snow_remover, &wagon].map(|vehicles| vehicles
            .iter()
            .map(|vehicle| (ends(vehicle), vehicle.bogies.len()))
            .collect::<Vec<_>>()),
        [
            vec![([End::Axle, End::Axle], 0)],
            vec![([End::Bogie, End::Bogie], 2)],
        ]
    );
}

#[test]
fn a_body_turns_on_a_bogie_at_one_end_and_rides_a_fixed_axle_at_the_other() {
    let text = format!("{BOGIE_AT_ONE_END_FIXED_AXLE_AT_THE_OTHER}{COUPLERS_AT_240}");
    let vehicles = Pipeline::new().vehicles(&text).expect("the wagon is read");

    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (ends(vehicle), couplings(vehicle), vehicle.fixed_axles.len()))
            .collect::<Vec<_>>(),
        vec![([End::Bogie, End::Axle], [true, true], 1)]
    );
}

#[test]
fn running_gear_that_cannot_stay_on_the_rails_is_refused_with_why() {
    let one_wheelset = format!("0 A body on one wheelset\n1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat\n{FIXED_AXLE_UNDER_THE_MIDDLE}{COUPLERS_AT_240}");
    let long_and_rigid = format!("0 A long body on three fixed axles\n1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat\n{FIXED_AXLES_UNDER_BOTH_ENDS}{FIXED_AXLE_UNDER_THE_MIDDLE}{COUPLERS_AT_240}");

    assert_eq!(
        refusal(&one_wheelset),
        VehicleError::TooFewGuides { guides: 1 }
    );
    match refusal(&long_and_rigid) {
        VehicleError::OffTheRails(clearance) => {
            assert_eq!(clearance.along, 0.0);
            assert!(clearance.offset > clearance.reach);
        }
        other => {
            panic!("the long rigid body should leave the rails on a curve, but reads {other:?}")
        }
    }
}
