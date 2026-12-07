#[path = "support/running_gear.rs"]
mod running_gear;

use brick_compile::vehicle::{GuideKind, Vehicle};
use running_gear::Pipeline;

const MY_WAGONS: &str =
    include_str!("../../../packages/import/test-data/my-container-and-tank-wagons.ldr");

const MY_WAGON_IN_A_CRANE_YARD: &str =
    include_str!("../../../packages/import/test-data/my-wagon-in-a-crane-yard.ldr");

const MY_PUSHED_TOGETHER_TRAIN: &str =
    include_str!("../../../packages/import/test-data/my-pushed-together-train.mpd");

const COACH_LINES: usize = 29;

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
                vehicle.guide_kind,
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
    let wagon = (
        GuideKind::BogiePivot,
        vec![(140.0, 71.0, 2), (-140.0, 71.0, 2)],
        vec![80.0, 200.0, -200.0, -80.0],
        [Some((315.0, None)), Some((-315.0, None))],
    );
    assert_eq!(summary, vec![wagon.clone(), wagon]);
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
                vehicle.guide_kind,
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
            GuideKind::BogiePivot,
            vec![2, 2],
            4,
            [Some(None), Some(None)]
        )]
    );
}

#[test]
fn my_coaches_pushed_together_until_their_magnets_overlap_part_where_the_magnets_meet() {
    let vehicles = Pipeline::new()
        .vehicles(MY_PUSHED_TOGETHER_TRAIN)
        .expect("the train is read");

    assert_eq!(
        vehicles.iter().map(instances_of).collect::<Vec<_>>(),
        vec![
            (0..COACH_LINES).collect::<Vec<_>>(),
            (COACH_LINES..2 * COACH_LINES).collect::<Vec<_>>()
        ]
    );
}

const TURNED_HEADINGS: [(&str, &str, &str); 2] =
    [("30°", "0.866025", "0.5"), ("45°", "0.707107", "0.707107")];

fn turned(name: &str, file: &str, cos: &str, sin: &str) -> String {
    format!(
        "0 FILE turned.ldr\n\
         1 16 0 0 0 {cos} 0 {sin} 0 1 0 -{sin} 0 {cos} {name}\n\
         0 NOFILE\n\
         {file}"
    )
}

fn cars(text: &str, read_as: &str) -> Vec<Vec<usize>> {
    Pipeline::new()
        .vehicles(text)
        .unwrap_or_else(|error| panic!("{read_as} is refused: {error:?}"))
        .iter()
        .map(instances_of)
        .collect()
}

#[test]
fn my_trains_turned_to_thirty_and_forty_five_degrees_part_into_the_same_cars_where_their_magnets_meet(
) {
    let wagons = format!("0 FILE my-wagons.ldr\n{MY_WAGONS}0 NOFILE\n");
    let trains = [
        ("my-pushed-together-train.ldr", MY_PUSHED_TOGETHER_TRAIN),
        ("my-wagons.ldr", wagons.as_str()),
    ];
    for (name, file) in trains {
        let unturned = cars(file, name);
        assert_eq!(unturned.len(), 2, "{name} parts into two cars as authored");
        for (heading, cos, sin) in TURNED_HEADINGS {
            let read_as = format!("{name} turned {heading}");
            assert_eq!(
                cars(&turned(name, file, cos, sin), &read_as),
                unturned,
                "{read_as}"
            );
        }
    }
}

#[test]
fn a_buffer_beam_pinned_on_a_bogie_turns_with_that_bogie() {
    let text = format!(
        "0 FILE alone.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-coach.ldr\n0 NOFILE\n{MY_PUSHED_TOGETHER_TRAIN}"
    );
    let pipeline = Pipeline::new();
    let vehicles = pipeline.vehicles(&text).expect("the coach is read");

    let plate = pipeline.part_bounds("4092a.dat");
    let plate_centre = (plate[0][0] + plate[1][0]) / 2.0;
    let mut bogie_plate_pivots: Vec<f64> = MY_PUSHED_TOGETHER_TRAIN
        .split("0 FILE my-coach.ldr")
        .nth(1)
        .expect("the train holds my coach")
        .lines()
        .filter(|line| line.ends_with(" 4092a.dat"))
        .map(|line| {
            let fields: Vec<f64> = line
                .split_whitespace()
                .skip(2)
                .take(4)
                .map(|field| field.parse().expect("a placement number"))
                .collect();
            fields[0] + fields[3] * plate_centre
        })
        .collect();
    bogie_plate_pivots.sort_by(f64::total_cmp);
    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (
                vehicle
                    .bogies
                    .iter()
                    .map(|b| b.pivot[0])
                    .collect::<Vec<_>>(),
                [&vehicle.front_coupler, &vehicle.rear_coupler]
                    .map(|coupler| coupler.as_ref().and_then(|c| c.bogie).is_some())
            ))
            .collect::<Vec<_>>(),
        vec![(bogie_plate_pivots, [true, true])]
    );
}

#[test]
fn my_car_riding_on_one_bogie_and_nothing_else_is_refused_because_its_running_gear_cannot_carry_it()
{
    let one_bogie: String = FIRST_WAGON
        .lines()
        .filter(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            let x: f64 = fields.get(2).and_then(|x| x.parse().ok()).unwrap_or(0.0);
            !(-200.0..=-80.0).contains(&x)
        })
        .map(|line| format!("{line}\n"))
        .collect();

    let refusal = Pipeline::new()
        .vehicles(&one_bogie)
        .expect_err("a car on one bogie has nothing under its other end")
        .to_string();

    assert_eq!(
        refusal,
        "a vehicle in it can't be carried by its running gear as read: its outermost axles stand to one side of the middle of its length"
    );
}

#[test]
fn a_wagon_without_couplers_ends_where_its_own_parts_end() {
    let text: String = FIRST_WAGON
        .lines()
        .filter(|line| !line.ends_with("2920.dat") && !line.ends_with("73092.dat"))
        .map(|line| format!("{line}\n"))
        .collect();
    let pipeline = Pipeline::new();
    let vehicles = pipeline.vehicles(&text).expect("the wagon is read");

    let train_base = pipeline.part_bounds("4093b.dat");
    assert_eq!(
        vehicles
            .iter()
            .map(|vehicle| (vehicle.front_coupler.is_none(), vehicle.ends))
            .collect::<Vec<_>>(),
        vec![(true, [train_base[1][0], train_base[0][0]])]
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
            flanged[0].guide_kind,
            flanged[0].fixed_axles.len()
        ),
        (1, GuideKind::FixedAxle, 2)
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
            .map(|vehicle| (
                vehicle.guide_kind,
                vehicle.bogies.len(),
                vehicle.wheelsets.len()
            ))
            .collect::<Vec<_>>(),
        vec![(GuideKind::FixedAxle, 0, 2)]
    );
}
