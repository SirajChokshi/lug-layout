#[path = "support/library_archive.rs"]
mod library_archive;
#[path = "support/running_gear.rs"]
mod running_gear;

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use brick_compile::bake::VehiclesError;
use brick_compile::vehicle::{
    face_reach, parts_join, Bogie, PartFace, Supports, Vehicle, VehicleError,
};
use brick_ldraw::model::{bake_model, BakedModel};
use running_gear::{ArchiveParts, Pipeline};

const MY_WAGONS: &str =
    include_str!("../../../packages/import/test-data/my-container-and-tank-wagons.ldr");

const MAIN_FLATBED_WAGON: &str =
    include_str!("../../../packages/import/test-data/my-unseated-flatbed-wagon.ldr");

const MAIN_LOG_TRAIN: &str =
    include_str!("../../../packages/import/test-data/my-unseated-log-train.ldr");

const MAIN_CONTAINER_AND_TANK_WAGONS: &str =
    include_str!("../../../packages/import/test-data/my-unseated-container-and-tank-wagons.ldr");

const MY_COACH_MAGNET_OFF: &str =
    include_str!("../../../packages/import/test-data/my-coach-magnet-off.ldr");

const MY_WAGONS_SECOND_BOGIE_BARE: &str =
    include_str!("../../../packages/import/test-data/my-wagons-second-bogie-bare.ldr");

const MY_WAGON_IN_A_CRANE_YARD: &str =
    include_str!("../../../packages/import/test-data/my-wagon-in-a-crane-yard.ldr");

const MY_PUSHED_TOGETHER_TRAIN: &str =
    include_str!("../../../packages/import/test-data/my-pushed-together-train.mpd");

const COACH_LINES: usize = 29;

const FIRST_WAGON: &str = "0 The first of my wagons, alone
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 90 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 190 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 200 -71 0 1 0 0 0 1 0 0 0 1 3034.dat
1 0 220 -79 0 0 0 -1 0 1 0 1 0 0 4022.dat
1 0 250 -63 0 0 0 -1 0 1 0 1 0 0 2920.dat
1 0 282 -59 0 0 0 -1 0 1 0 1 0 0 73092.dat
1 0 -140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 -190 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -90 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -200 -71 0 1 0 0 0 1 0 0 0 1 3034.dat
1 0 -220 -79 0 0 0 1 0 1 0 -1 0 0 4022.dat
1 0 -250 -63 0 0 0 1 0 1 0 -1 0 0 2920.dat
1 0 -282 -59 0 0 0 1 0 1 0 -1 0 0 73092.dat
";

const TRACK_UNDER_IT: &str = "1 71 160 16 0 1 0 0 0 1 0 0 0 1 53401.dat
1 71 -160 16 0 1 0 0 0 1 0 0 0 1 53401.dat
";

const BRICK_HANGING_INTO_THE_TRACK: &str = "1 4 240 -71 0 1 0 0 0 1 0 0 0 1 2453b.dat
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

const CROWNED_TREAD_WHEEL: &str = "1 16 6 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat
1 16 3.663 0 0 0 18.7 0 18.7 0 0 0 0 18.7 t04o1250.dat
1 16 3.663 0 0 0 18.7 0 0 0 -18.7 18.7 0 0 t04o1250.dat
1 16 3.663 0 0 0 18.7 0 -18.7 0 0 0 0 -18.7 t04o1250.dat
1 16 3.663 0 0 0 18.7 0 0 0 18.7 -18.7 0 0 t04o1250.dat
0 BFC INVERTNEXT
1 16 3.663 0 0 0 -18.7 0 18.7 0 0 0 0 18.7 t04o1250.dat
0 BFC INVERTNEXT
1 16 3.663 0 0 0 -18.7 0 0 0 -18.7 18.7 0 0 t04o1250.dat
0 BFC INVERTNEXT
1 16 3.663 0 0 0 -18.7 0 -18.7 0 0 0 0 -18.7 t04o1250.dat
0 BFC INVERTNEXT
1 16 3.663 0 0 0 -18.7 0 0 0 18.7 -18.7 0 0 t04o1250.dat
1 16 0 0 0 0 1.525 0 19.3 0 0 0 0 19.3 4-4cyli.dat
";

const WHEELS_ON_AN_AXLE: &str = "1 16 52 0 0 -1 0 0 0 1 0 0 0 -1 my-wheel.dat
1 16 -52 0 0 1 0 0 0 1 0 0 0 1 my-wheel.dat
1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-axle.dat
";

const WHEELSET_IN_ONE_FILE: &str = "1 16 -44 0 0 0 88 0 2.5 0 0 0 0 2.5 4-4cyli.dat
1 16 -52 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat
1 16 -46 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat
1 16 52 0 0 0 -6 0 21 0 0 0 0 -21 4-4cyli.dat
1 16 46 0 0 0 -2 0 29 0 0 0 0 -29 4-4cyli.dat
";

const AXLE_WITH_ONE_WHEEL_MOULDED_ON: &str = "1 16 -44 0 0 0 88 0 2.5 0 0 0 0 2.5 4-4cyli.dat
1 16 -52 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat
1 16 -46 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat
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

const COUPLERS_AT_240: &str = "1 0 200 -71 0 1 0 0 0 1 0 0 0 1 3034.dat
1 0 220 -79 0 0 0 -1 0 1 0 1 0 0 4022.dat
1 0 250 -63 0 0 0 -1 0 1 0 1 0 0 2920.dat
1 0 282 -59 0 0 0 -1 0 1 0 1 0 0 73092.dat
1 0 -200 -71 0 1 0 0 0 1 0 0 0 1 3034.dat
1 0 -220 -79 0 0 0 1 0 1 0 -1 0 0 4022.dat
1 0 -250 -63 0 0 0 1 0 1 0 -1 0 0 2920.dat
1 0 -282 -59 0 0 0 1 0 1 0 -1 0 0 73092.dat
";

const BOGIE_AT_ONE_END_FIXED_AXLE_AT_THE_OTHER: &str =
    "0 A wagon on a bogie at one end and a fixed axle at the other
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 90 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 190 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -40 -71 0 1 0 0 0 1 0 0 0 1 3034.dat
1 0 -100 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -110 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const FIXED_AXLE_UNDER_THE_MIDDLE: &str = "1 0 0 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 0 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -10 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const FIXED_AXLES_UNDER_BOTH_ENDS: &str = "1 0 -220 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -220 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -230 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 220 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 220 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 210 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const MY_SEPARATE_WHEEL_FLATBED: &str =
    include_str!("../../../packages/import/test-data/my-separate-wheel-flatbed.ldr");

const MY_FLATBED: &str = include_str!("../../../packages/import/test-data/my-flatbed-wagon.ldr");

const MY_ARTICULATED_TRAIN: &str =
    include_str!("../../../packages/import/test-data/my-articulated-turntable-train.ldr");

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

fn corrected_omr(file: &str) -> String {
    let mut lines: Vec<String> = omr(file).lines().map(str::to_owned).collect();
    let errata: serde_json::Value = serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../tools/asset-pipeline/omr-errata.json"),
        )
        .expect("the OMR errata read"),
    )
    .expect("the OMR errata parse");
    for erratum in errata["errata"].as_array().expect("errata list") {
        if erratum["file"].as_str() != Some(file) {
            continue;
        }
        let line = erratum["line"].as_u64().expect("an erratum line") as usize - 1;
        assert_eq!(
            lines[line],
            erratum["from"].as_str().expect("erratum source")
        );
        lines[line] = erratum["to"]
            .as_str()
            .expect("erratum correction")
            .to_owned();
    }
    lines.join("\n")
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
            vec![90.0, 190.0, -190.0, -90.0],
            [Some((290.0, None)), Some((-290.0, None))],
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
    let fixed = format!("0 FILE my-fixed-axle-wagon.ldr\n{JUMPER_ON_A_FIXED_AXLE_WAGON}0 NOFILE\n");
    let trains = [
        ("my-pushed-together-train.ldr", MY_PUSHED_TOGETHER_TRAIN, 2),
        ("my-wagons.ldr", wagons.as_str(), 2),
        ("my-fixed-axle-wagon.ldr", fixed.as_str(), 1),
    ];
    for (name, file, count) in trains {
        let unturned = cars(file, name);
        assert_eq!(
            unturned.len(),
            count,
            "{name} reads as {count} cars as authored"
        );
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

const STUDDED_BOGIE_PLATE_FRAMES: [(&str, &str, [&str; 2]); 3] = [
    (
        "1 0 0 0 1 0 0 0 1",
        "1 0 0 0 1 0 0 0 1",
        ["30 0 0", "-30 0 0"],
    ),
    (
        "1 0 0 0 -1 0 0 0 -1",
        "1 0 0 0 -1 0 0 0 -1",
        ["30 0 0", "-30 0 0"],
    ),
    (
        "0 -1 0 1 0 0 0 0 1",
        "0 1 0 -1 0 0 0 0 1",
        ["0 30 0", "0 -30 0"],
    ),
];

#[test]
fn a_bogie_plate_with_studs_beside_its_pin_turns_on_that_pin_however_its_own_file_is_turned() {
    for (inside, placed, studs) in STUDDED_BOGIE_PLATE_FRAMES {
        let plate = format!(
            "1 16 0 0 0 {inside} 4092a.dat\n{}",
            studs
                .map(|at| format!("1 16 {at} {inside} stud.dat\n"))
                .concat()
        );
        let text = FIRST_WAGON.replace(
            "1 0 0 0 1 0 0 0 1 4092a.dat",
            &format!("{placed} my-studded-bogie-plate.dat"),
        );
        let vehicles = Pipeline::new()
            .with_part(
                "parts/my-studded-bogie-plate.dat",
                &part("my-studded-bogie-plate.dat", &plate),
            )
            .vehicles(&text)
            .expect("the wagon is read");

        assert_eq!(
            vehicles
                .iter()
                .map(|vehicle| (
                    vehicle
                        .bogies
                        .iter()
                        .map(|bogie| (bogie.pivot[0], bogie.axles.len()))
                        .collect::<Vec<_>>(),
                    vehicle.fixed_axles.len()
                ))
                .collect::<Vec<_>>(),
            vec![(vec![(140.0, 2), (-140.0, 2)], 0)],
            "a plate whose own file is turned by {inside}"
        );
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
            let buffer = line.ends_with("3034.dat") || line.ends_with("4022.dat");
            !(-282.0..=-80.0).contains(&x) && !buffer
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
fn my_wagons_whose_wheelsets_miss_their_holders_are_refused_naming_the_holder() {
    for (name, text) in [
        ("my-flatbed-wagon.ldr", MAIN_FLATBED_WAGON),
        ("my-log-train.ldr", MAIN_LOG_TRAIN),
        (
            "my-container-and-tank-wagons.ldr",
            MAIN_CONTAINER_AND_TANK_WAGONS,
        ),
    ] {
        match refusal(text) {
            VehicleError::Misjoined { miss, .. } => {
                let mut named = [miss.part.as_str(), miss.other.as_str()];
                named.sort_unstable();
                assert_eq!(
                    (named, miss.across, miss.along),
                    (["2878c01.dat", "4092a.dat"], 10.0, 0.0),
                    "{name}"
                );
            }
            other => panic!("{name} should name the unattached wheelset, but reads as {other:?}"),
        }
    }
}

#[test]
fn saved_older_wagons_keep_their_supporting_wheelsets_and_couplers() {
    let pipeline = Pipeline::new();
    for text in [
        MAIN_FLATBED_WAGON,
        MAIN_LOG_TRAIN,
        MAIN_CONTAINER_AND_TANK_WAGONS,
    ] {
        assert!(pipeline.vehicles(text).is_err());
        let (vehicles, _) = pipeline
            .saved_vehicles(text)
            .expect("the saved wagon runs on its supporting wheelsets");
        let parts: Vec<&str> = text
            .lines()
            .filter(|line| line.starts_with("1 "))
            .map(|line| line.split_whitespace().last().unwrap())
            .collect();
        let carried: Vec<usize> = vehicles.iter().flat_map(instances_of).collect();
        for (i, part) in parts.iter().enumerate() {
            if matches!(*part, "2878c01.dat" | "73092.dat") {
                assert!(carried.contains(&i), "{part} {i} is carried");
            }
        }
        for vehicle in &vehicles {
            assert_eq!(couplings(vehicle), [true, true]);
            assert_eq!(vehicle.front_coupler.as_ref().unwrap().face[0].abs(), 315.0);
            assert_eq!(vehicle.rear_coupler.as_ref().unwrap().face[0].abs(), 315.0);
        }

        let spare = format!("{text}\n1 0 2000 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat\n");
        let (with_spare, _) = pipeline
            .saved_vehicles(&spare)
            .expect("a spare wheelset doesn't stop the saved wagon");
        assert_eq!(with_spare.len(), vehicles.len());

        for (axis, offset) in [(3, 30), (4, 120)] {
            let separated: String = text
                .lines()
                .map(|line| {
                    if line.starts_with("1 ") && line.ends_with("2878c01.dat") {
                        let mut fields: Vec<String> =
                            line.split_whitespace().map(str::to_owned).collect();
                        fields[axis] = (fields[axis].parse::<i32>().unwrap() + offset).to_string();
                        fields.join(" ") + "\n"
                    } else {
                        format!("{line}\n")
                    }
                })
                .collect();
            assert!(pipeline.saved_vehicles(&separated).is_none());
        }
    }

    let first: String = MAIN_CONTAINER_AND_TANK_WAGONS
        .lines()
        .filter(|line| line.starts_with("1 "))
        .take(11)
        .map(|line| format!("{line}\n"))
        .collect();
    let second: String = MAIN_CONTAINER_AND_TANK_WAGONS
        .lines()
        .filter(|line| line.starts_with("1 "))
        .skip(59)
        .take(11)
        .map(|line| {
            let mut fields: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
            if fields.last().unwrap() == "2878c01.dat" {
                fields[4] = "120".into();
            }
            fields.join(" ") + "\n"
        })
        .collect();
    let mixed = format!("0 Two wagons\n{first}{second}");
    let (vehicles, issue) = pipeline
        .saved_vehicles(&mixed)
        .expect("one separated wagon doesn't stop the other saved wagon");
    assert_eq!(vehicles.len(), 1);
    assert!(vehicles[0].body.contains(&0));
    assert!(issue.is_some());
}

#[test]
fn a_wagon_standing_on_its_track_leaves_the_track_on_the_ground() {
    let text = format!("{FIRST_WAGON}{TRACK_UNDER_IT}");
    let vehicles = Pipeline::new().vehicles(&text).expect("the wagon is read");

    let wagon_lines = 15;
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

    let wagon_lines = 3..18;
    assert_eq!(
        vehicles.iter().map(instances_of).collect::<Vec<_>>(),
        vec![wagon_lines.collect::<Vec<_>>()]
    );
}

#[test]
fn a_wagon_with_a_brick_hanging_down_into_its_track_rolls_with_only_its_joined_parts() {
    let text = format!("{FIRST_WAGON}{TRACK_UNDER_IT}{BRICK_HANGING_INTO_THE_TRACK}");
    let vehicles = Pipeline::new().vehicles(&text).expect("the wagon is read");

    assert_eq!(
        vehicles.iter().map(instances_of).collect::<Vec<_>>(),
        vec![[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 17].to_vec()]
    );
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
    let crowned = with_my_wheelsets(CROWNED_TREAD_WHEEL)
        .vehicles(WAGON_ON_MY_WHEELSETS)
        .expect("the crowned wagon is read");
    assert_eq!(
        (crowned.len(), crowned[0].fixed_axles.len()),
        (1, 2),
        "a tread drawn off the sixteenth grid still rides the rails"
    );
    let crown_radius = 18.7 * 1.125;
    assert!(!crowned[0].rail_contacts.is_empty());
    for contact in &crowned[0].rail_contacts {
        assert!(
            (contact.rail_top_y - (axle_height - crown_radius)).abs() < 0.01,
            "{contact:?}"
        );
    }
}

#[test]
fn my_wheelset_rides_the_same_whether_its_wheels_and_axle_are_drawn_apart_or_run_together_in_one_piece(
) {
    let drawn_apart = with_my_wheelsets(FLANGED_WHEEL)
        .vehicles(WAGON_ON_MY_WHEELSETS)
        .expect("the wheels drawn apart are read");
    let in_one_file = Pipeline::new().with_part(
        "parts/my-wheelset.dat",
        &part("my-wheelset.dat", WHEELSET_IN_ONE_FILE),
    );
    let without_part_headers = [
        ("parts/my-wheel.dat", FLANGED_WHEEL),
        ("parts/my-axle.dat", AXLE),
        ("parts/my-wheelset.dat", WHEELS_ON_AN_AXLE),
    ]
    .into_iter()
    .fold(Pipeline::new(), |pipeline, (path, body)| {
        pipeline.with_part(
            path,
            &format!("0 My printed part\n0 BFC CERTIFY CCW\n{body}"),
        )
    });
    let one_wheel_moulded_on = with_my_wheelsets(FLANGED_WHEEL).with_part(
        "parts/my-axle.dat",
        &part("my-axle.dat", AXLE_WITH_ONE_WHEEL_MOULDED_ON),
    );
    let pressed_together = [120, -120].iter().fold(
        "0 A wagon on my own axles, each with one wheel moulded on\n1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat\n"
            .to_string(),
        |text, x| {
            format!(
                "{text}1 0 {x} -46 0 0 0 1 0 1 0 -1 0 0 my-axle.dat\n\
                 1 0 {x} -46 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat\n"
            )
        },
    );
    let ride = |vehicles: &[Vehicle]| {
        vehicles
            .iter()
            .map(|vehicle| {
                (
                    vehicle.fixed_axles.len(),
                    vehicle
                        .rail_contacts
                        .iter()
                        .map(|contact| {
                            (
                                contact.rail_part.clone(),
                                (contact.rail_top_y * 1e9).round(),
                            )
                        })
                        .collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>()
    };

    for (pipeline, wagon) in [
        (in_one_file, WAGON_ON_MY_WHEELSETS),
        (without_part_headers, WAGON_ON_MY_WHEELSETS),
        (one_wheel_moulded_on, pressed_together.as_str()),
    ] {
        let read = pipeline
            .vehicles(wagon)
            .expect("the wheelset run together is read");
        assert_eq!(ride(&read), ride(&drawn_apart));
        let parts = wagon.lines().filter(|line| line.starts_with("1 ")).count();
        assert_eq!(
            read.iter().map(instances_of).collect::<Vec<_>>(),
            vec![(0..parts).collect::<Vec<_>>()]
        );
    }
}

#[test]
fn custom_wheelsets_carry_only_the_custom_bodies_whose_surfaces_they_support() {
    let wheelset = WHEELSET_IN_ONE_FILE.replace(
        "-44 0 0 0 88 0 2.5 0 0 0 0 2.5",
        "-44 0 0 0 88 0 3 0 0 0 0 3",
    );
    let body = "4 16 -200 -75 -60 200 -75 -60 200 -75 60 -200 -75 60
4 16 -200 -83 -60 200 -83 -60 200 -83 60 -200 -83 60
4 16 -200 -83 -60 200 -83 -60 200 -63 -60 -200 -63 -60
4 16 -200 -83 60 200 -83 60 200 -63 60 -200 -63 60
";
    let car = |dx: i32, dz: i32, gap: f64| {
        format!(
            "1 4 {dx} 0 {dz} 1 0 0 0 1 0 0 0 1 custom-body.dat\n\
             1 0 {} {} {dz} 0 0 1 0 1 0 -1 0 0 custom-wheelset.dat\n\
             1 0 {} {} {dz} 0 0 1 0 1 0 -1 0 0 custom-wheelset.dat\n",
            dx + 100,
            -46.0 + gap,
            dx - 100,
            -46.0 + gap
        )
    };
    let pipeline = Pipeline::new()
        .with_part("parts/custom-body.dat", &part("custom-body.dat", body))
        .with_part(
            "parts/custom-wheelset.dat",
            &part("custom-wheelset.dat", &wheelset),
        )
        .with_part(
            "parts/custom-panel.dat",
            &part(
                "custom-panel.dat",
                "4 16 -20 -83 -20 20 -83 -20 20 -83 20 -20 -83 20\n",
            ),
        );
    let read = |text: &str| -> Vec<Vec<usize>> {
        match pipeline.vehicles(text) {
            Ok(vehicles) => vehicles.iter().map(instances_of).collect(),
            Err(VehiclesError::Detection(
                VehicleError::TooFewGuides { .. } | VehicleError::Misjoined { .. },
            )) => Vec::new(),
            Err(error) => panic!("{error:?}"),
        }
    };

    let original = car(0, 0, 0.0);
    assert_eq!(read(&original), vec![vec![0, 1, 2]]);
    for (heading, cos, sin) in TURNED_HEADINGS {
        let file = format!("0 FILE custom-car.ldr\n{original}0 NOFILE\n");
        assert_eq!(
            read(&turned("custom-car.ldr", &file, cos, sin)),
            vec![vec![0, 1, 2]],
            "{heading}"
        );
    }

    for gap in [0.0625, 1.0, 10.0, 40.0] {
        assert_eq!(
            read(&car(0, 0, gap)),
            Vec::<Vec<usize>>::new(),
            "gap of {gap} LDU"
        );
    }

    let loose = format!(
        "{original}1 2 0 15 0 1 0 0 0 1 0 0 0 1 custom-panel.dat\n\
         1 2 0 -100 300 1 0 0 0 1 0 0 0 1 custom-panel.dat\n"
    );
    assert_eq!(read(&loose), vec![vec![0, 1, 2]]);

    for (dx, dz) in [(400, 0), (0, 120)] {
        let pair = format!("{original}{}", car(dx, dz, 0.0));
        assert_eq!(read(&pair), vec![vec![0, 1, 2], vec![3, 4, 5]]);
    }
}

fn running_shape(vehicle: &Vehicle) -> impl PartialEq + std::fmt::Debug {
    (
        ends(vehicle),
        vehicle
            .bogies
            .iter()
            .map(|bogie| (bogie.pivot, bogie.axles.clone()))
            .collect::<Vec<_>>(),
        vehicle
            .wheelsets
            .iter()
            .map(|wheelset| wheelset.centre)
            .collect::<Vec<_>>(),
        vehicle
            .rail_contacts
            .iter()
            .map(|contact| {
                (
                    contact.rail_part.clone(),
                    (contact.rail_top_y * 1e9).round(),
                    (contact.spread * 1e9).round(),
                )
            })
            .collect::<Vec<_>>(),
        [&vehicle.front_coupler, &vehicle.rear_coupler]
            .map(|coupler| coupler.as_ref().map(|c| (c.face, c.bogie))),
        vehicle.ends,
    )
}

#[test]
fn a_wagon_whose_axles_and_wheels_are_separate_parts_runs_as_the_same_wagon_on_whole_wheelsets() {
    let pipeline = Pipeline::new();
    let separate = pipeline
        .identified_vehicles(MY_SEPARATE_WHEEL_FLATBED)
        .expect("the separate-wheel flatbed is read");
    let whole = pipeline
        .identified_vehicles(MY_FLATBED)
        .expect("the flatbed is read");
    let parts = bake_model(MY_SEPARATE_WHEEL_FLATBED)
        .expect("the flatbed reads")
        .instances
        .len();

    assert_eq!(
        separate.iter().map(running_shape).collect::<Vec<_>>(),
        whole.iter().map(running_shape).collect::<Vec<_>>()
    );
    assert_eq!(
        separate.iter().map(instances_of).collect::<Vec<_>>(),
        vec![(0..parts).collect::<Vec<_>>()]
    );
    assert_eq!(
        separate[0]
            .bogies
            .iter()
            .map(|bogie| bogie.instances.len())
            .collect::<Vec<_>>(),
        [9, 9],
        "a frame, two holders, two axles and four wheels turn together"
    );
    for (heading, cos, sin) in TURNED_HEADINGS {
        let file =
            format!("0 FILE my-separate-wheel-flatbed.ldr\n{MY_SEPARATE_WHEEL_FLATBED}0 NOFILE\n");
        let turned_wagon = pipeline
            .vehicles(&turned("my-separate-wheel-flatbed.ldr", &file, cos, sin))
            .unwrap_or_else(|e| panic!("the flatbed turned to {heading} is read: {e:?}"));
        assert_eq!(
            turned_wagon
                .iter()
                .map(|vehicle| (ends(vehicle), vehicle.wheelsets.len()))
                .collect::<Vec<_>>(),
            vec![([End::Bogie, End::Bogie], 4)],
            "{heading}"
        );
    }
}

const MY_WAGON_ON_TECHNIC_AXLES: &str = "0 My wagon on Technic axles held in its own beams
1 4 100 0 30 1 0 0 0 1 0 0 0 1 3702.dat
1 4 100 0 -30 1 0 0 0 1 0 0 0 1 3702.dat
1 4 -100 0 30 1 0 0 0 1 0 0 0 1 3702.dat
1 4 -100 0 -30 1 0 0 0 1 0 0 0 1 3702.dat
1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3035.dat
1 0 100 10 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 0 -100 10 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 16 100 10 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 100 10 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
1 16 -100 10 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 -100 10 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
";

#[test]
fn my_wagon_on_wheels_pushed_onto_technic_axles_rides_on_them_and_never_on_bare_axles_or_tyre_rims()
{
    let flanged = with_my_wheelsets(FLANGED_WHEEL);
    let rimmed = with_my_wheelsets(&format!(
        "{FLANGED_WHEEL}1 16 -2 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat\n"
    ));
    let wheelsets = |pipeline: &Pipeline, text: &str| -> usize {
        match pipeline.vehicles(text) {
            Ok(vehicles) => vehicles.iter().map(|vehicle| vehicle.wheelsets.len()).sum(),
            Err(VehiclesError::Detection(_)) => 0,
            Err(error) => panic!("the wagon is read: {error:?}"),
        }
    };
    let wagon = flanged
        .vehicles(MY_WAGON_ON_TECHNIC_AXLES)
        .expect("the wagon is read");
    let bare = MY_WAGON_ON_TECHNIC_AXLES
        .lines()
        .filter(|line| !line.ends_with("my-wheel.dat"))
        .collect::<Vec<_>>()
        .join("\n");
    let short_of_the_wheels = MY_WAGON_ON_TECHNIC_AXLES.replace("3706.dat", "3705.dat");
    let stopped = MY_WAGON_ON_TECHNIC_AXLES.replace("3706.dat", "55013.dat");

    assert_eq!(
        wagon
            .iter()
            .map(|vehicle| (
                ends(vehicle),
                vehicle.fixed_axles.len(),
                instances_of(vehicle)
            ))
            .collect::<Vec<_>>(),
        vec![([End::Axle, End::Axle], 2, (0..11).collect())]
    );
    assert_eq!(
        [
            wheelsets(&flanged, &bare),
            wheelsets(&flanged, &short_of_the_wheels),
            wheelsets(&rimmed, MY_WAGON_ON_TECHNIC_AXLES),
            wheelsets(&flanged, &stopped),
        ],
        [0, 0, 0, 2]
    );
}

const MY_WAGON_ON_BRICK_BUILT_TRUCKS: &str = "0 My wagon on two trucks built from bricks
1 4 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 140 -55 30 1 0 0 0 1 0 0 0 1 3702.dat
1 0 140 -55 -30 1 0 0 0 1 0 0 0 1 3702.dat
1 0 180 -45 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 16 180 -45 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 180 -45 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
1 0 100 -45 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 16 100 -45 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 100 -45 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
1 0 -140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 -140 -55 30 1 0 0 0 1 0 0 0 1 3702.dat
1 0 -140 -55 -30 1 0 0 0 1 0 0 0 1 3702.dat
1 0 -100 -45 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 16 -100 -45 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 -100 -45 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
1 0 -180 -45 0 0 0 1 0 1 0 -1 0 0 3706.dat
1 16 -180 -45 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat
1 16 -180 -45 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat
";

#[test]
fn a_truck_built_from_bricks_carries_along_the_wheels_and_axles_that_spin_in_its_beams() {
    let wagon = with_my_wheelsets(FLANGED_WHEEL)
        .vehicles(MY_WAGON_ON_BRICK_BUILT_TRUCKS)
        .expect("the wagon is read");

    assert_eq!(
        wagon
            .iter()
            .map(|vehicle| (
                ends(vehicle),
                vehicle.fixed_axles.len(),
                instances_of(vehicle)
            ))
            .collect::<Vec<_>>(),
        vec![([End::Bogie, End::Bogie], 0, (0..19).collect())]
    );
    let trucks: Vec<(Vec<f64>, Vec<usize>)> = wagon[0]
        .bogies
        .iter()
        .map(|bogie| {
            let mut along: Vec<f64> = bogie.axles.iter().map(|at| at[0].round()).collect();
            along.sort_by(f64::total_cmp);
            let mut instances = bogie.instances.clone();
            instances.sort_unstable();
            (along, instances)
        })
        .collect();
    assert_eq!(
        trucks,
        vec![
            (vec![100.0, 180.0], (1..10).collect()),
            (vec![-180.0, -100.0], (10..19).collect()),
        ]
    );
}

#[test]
fn my_own_wheels_pushed_onto_my_own_axles_ride_the_rails_and_a_wheel_off_its_axle_does_not() {
    let loose = [120, -120].iter().fold(
        "0 A wagon on my own loose axles and wheels\n1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat\n"
            .to_string(),
        |text, x| {
            format!(
                "{text}1 16 {x} -46 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat\n\
                 1 16 {x} -46 -52 0 0 -1 0 1 0 1 0 0 my-wheel.dat\n\
                 1 16 {x} -46 0 0 0 1 0 1 0 -1 0 0 my-axle.dat\n"
            )
        },
    );
    let pipeline = with_my_wheelsets(FLANGED_WHEEL);
    let read = pipeline
        .vehicles(&loose)
        .expect("the loose wheels are read");
    let off_its_axle = loose.replacen(
        "1 16 120 -46 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat",
        "1 16 120 -42 52 0 0 1 0 1 0 -1 0 0 my-wheel.dat",
        1,
    );
    let a_sixteenth_out = with_my_wheelsets(FLANGED_WHEEL).with_part(
        "parts/my-axle.dat",
        &part(
            "my-axle.dat",
            "1 16 -43.9375 0 0 0 87.875 0 2.5 0 0 0 0 2.5 4-4cyli.dat\n",
        ),
    );

    assert_eq!(
        read.iter()
            .map(|vehicle| (ends(vehicle), vehicle.fixed_axles.len()))
            .collect::<Vec<_>>(),
        vec![([End::Axle, End::Axle], 2)]
    );
    assert!(read[0]
        .rail_contacts
        .iter()
        .all(|contact| contact.rail_top_y > 46.0 - 29.0));
    match pipeline.vehicles(&off_its_axle) {
        Err(VehiclesError::Detection(
            VehicleError::TooFewGuides { guides: 1 } | VehicleError::Misjoined { .. },
        )) => {}
        read => assert!(read
            .expect("a wheel off its axle is no new error")
            .iter()
            .all(|vehicle| vehicle.wheelsets.len() < 2)),
    }
    match a_sixteenth_out.vehicles(&loose) {
        Err(VehiclesError::Detection(VehicleError::TooFewGuides { guides: 0 })) => {}
        read => assert!(read
            .expect("wheels a sixteenth off their axles are no new error")
            .iter()
            .all(|vehicle| vehicle.wheelsets.is_empty())),
    }
    let quarter = loose
        .replace(
            " 0 0 1 0 1 0 -1 0 0 my-wheel.dat",
            " 0 1 0 0 0 -1 -1 0 0 my-wheel.dat",
        )
        .replace(
            " 0 0 -1 0 1 0 1 0 0 my-wheel.dat",
            " 0 -1 0 0 0 -1 1 0 0 my-wheel.dat",
        );
    let thirty = loose
        .replace(
            " 0 0 1 0 1 0 -1 0 0 my-wheel.dat",
            " 0 0.5 0.86602540378 0 0.86602540378 -0.5 -1 0 0 my-wheel.dat",
        )
        .replace(
            " 0 0 -1 0 1 0 1 0 0 my-wheel.dat",
            " 0 -0.5 -0.86602540378 0 0.86602540378 -0.5 1 0 0 my-wheel.dat",
        );
    for spun in [quarter, thirty] {
        let spun = pipeline
            .vehicles(&spun)
            .expect("the wheels spun on their axles are read");
        assert_eq!(
            spun.iter()
                .map(|vehicle| (ends(vehicle), vehicle.fixed_axles.len()))
                .collect::<Vec<_>>(),
            vec![([End::Axle, End::Axle], 2)]
        );
        assert_eq!(spun[0].rail_contacts.len(), read[0].rail_contacts.len());
    }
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
    let authored = omr("10170-1.mpd");
    let off_seat = "1 16 -103.75 -42.5 -0.01 0 0 1 0 1 0 -1 0 0 73092.DAT";
    assert_eq!(authored.matches(off_seat).count(), 1);
    let pipeline = Pipeline::new();
    let as_authored = pipeline
        .identified_vehicles(&authored)
        .expect("10170-1 is read");
    assert_eq!(
        as_authored.iter().map(couplings).collect::<Vec<_>>(),
        vec![[false, false], [false, false]]
    );
    let seated = authored.replace(off_seat, "1 16 -102 -43 0 0 0 1 0 1 0 -1 0 0 73092.DAT");
    let vehicles = pipeline
        .identified_vehicles(&seated)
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
        .vehicles(MY_ARTICULATED_TRAIN)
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
fn a_shared_turntable_shifted_off_its_studs_does_not_join_the_bodies_it_sits_between() {
    let seated = "1 7 -260 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat";
    assert_eq!(MY_ARTICULATED_TRAIN.matches(seated).count(), 1);
    for shifted in [
        "1 7 -260 -71 4 1 0 0 0 1 0 0 0 1 3680c01.dat",
        "1 7 -256 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat",
    ] {
        let (vehicles, issue) =
            Pipeline::new().reported(&MY_ARTICULATED_TRAIN.replace(seated, shifted));
        assert!(!vehicles.is_empty(), "{shifted}: the seated cars still run");
        let issue = issue.unwrap_or_default();
        assert!(
            issue
                .contains("3680c01.dat sits 4 LDU across and 0 LDU along its joint from 4093b.dat"),
            "{shifted}: {issue}"
        );
    }
}

#[test]
fn a_shared_turntable_joins_the_bodies_it_sits_between_for_every_miss_up_to_the_dust_bound_and_none_beyond_whatever_its_print(
) {
    let seated = "1 7 -260 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat";
    assert_eq!(MY_ARTICULATED_TRAIN.matches(seated).count(), 1);
    let misses = [
        "0.05", "0.0625", "0.1", "0.125", "0.2", "0.25", "0.27", "0.2999", "0.3", "0.3001", "0.31",
        "0.3125", "0.35", "0.4", "0.5", "1", "4",
    ];
    let beyond_the_dust_bound = misses
        .iter()
        .position(|&miss| miss == "0.3001")
        .expect("listed");
    let expected: Vec<bool> = (0..misses.len())
        .map(|at| at < beyond_the_dust_bound)
        .collect();
    let pipeline = Pipeline::new();
    let joins = |x: &str, z: &str| {
        let line = format!("1 7 {x} -71 {z} 1 0 0 0 1 0 0 0 1 3680c01.dat");
        pipeline
            .identified_vehicles(&MY_ARTICULATED_TRAIN.replace(seated, &line))
            .is_ok_and(|vehicles| vehicles.len() == 3)
    };
    for direction in [1, -1] {
        let across: Vec<bool> = misses
            .iter()
            .map(|miss| joins("-260", &moved(0, direction, miss)))
            .collect();
        let along: Vec<bool> = misses
            .iter()
            .map(|miss| joins(&moved(-260, direction, miss), "0"))
            .collect();
        assert_eq!(
            across, expected,
            "across, direction {direction}, {misses:?}"
        );
        assert_eq!(along, expected, "along, direction {direction}, {misses:?}");
    }
}

fn moved(whole: i64, direction: i64, miss: &str) -> String {
    let (units, fraction) = miss.split_once('.').unwrap_or((miss, ""));
    let scale = 10i64.pow(fraction.len() as u32);
    let digits: i64 = format!("{units}{fraction}")
        .parse()
        .expect("a decimal miss");
    let at = whole * scale + direction * digits;
    let sign = if at < 0 { "-" } else { "" };
    let (whole_part, fraction_part) = (at.abs() / scale, at.abs() % scale);
    if fraction.is_empty() {
        format!("{sign}{whole_part}")
    } else {
        format!(
            "{sign}{whole_part}.{fraction_part:0width$}",
            width = fraction.len()
        )
    }
}

#[test]
fn a_refusal_names_the_running_gear_miss_that_blocks_it_not_a_smaller_miss_in_a_load() {
    let seated = "1 7 -260 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat";
    let a_plate_low = "1 7 -260 -70 0 1 0 0 0 1 0 0 0 1 3680c01.dat";
    assert_eq!(MY_ARTICULATED_TRAIN.matches(seated).count(), 1);
    let loaded = format!(
        "0 FILE my-loaded-articulated-train.mpd\n{}1 4 0.416 0 0 1 0 0 0 1 0 0 0 1 my-turntable-load.ldr\n0 FILE my-turntable-load.ldr\n0 My turntable load\n1 4 -0.406 -87 0 1 0 0 0 1 0 0 0 1 3680c01.dat\n",
        MY_ARTICULATED_TRAIN.replace(seated, a_plate_low)
    );
    let (vehicles, issue) = Pipeline::new().reported(&loaded);
    assert!(!vehicles.is_empty(), "the seated cars still run");
    let issue = issue.unwrap_or_default();
    assert!(
        issue.contains("3680c01.dat sits 0 LDU across and 1 LDU along its joint from 4093b.dat")
            || issue.contains(
                "3680c01.dat sits 0 LDU across and -1 LDU along its joint from 4093b.dat"
            ),
        "the lowered truck should be named with its miss, but reads as {issue}"
    );
}

#[test]
fn trucks_that_turn_on_turntables_are_bogies() {
    let vehicles = Pipeline::new()
        .identified_vehicles(&omr("10183-1_Diesel-electric-American-locomotive.mpd"))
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
        .identified_vehicles(&omr("4533-1.mpd"))
        .expect("4533-1 is read");
    let wagon = Pipeline::new()
        .identified_vehicles(&omr("7819-1.mpd"))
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

#[test]
fn a_users_recoloured_copy_of_an_official_train_reads_the_running_gear_the_official_file_does() {
    let official = corrected_omr("10014-1.mpd");
    let recoloured = official
        .replace("10014 - ", "my blue caboose - ")
        .split('\n')
        .map(|line| match line.strip_prefix("1 0 ") {
            Some(rest) => format!("1 1 {rest}"),
            None => line.to_owned(),
        })
        .collect::<Vec<_>>()
        .join("\n");
    let pipeline = Pipeline::new();
    let read = |text: &str| {
        pipeline
            .identified_vehicles(text)
            .unwrap_or_else(|e| panic!("the caboose is read: {e}"))
    };

    let mine = read(&recoloured);

    assert_ne!(recoloured, official);
    assert_eq!(mine, read(&official));
    assert_eq!(
        mine.iter().map(ends).collect::<Vec<_>>(),
        vec![[End::Axle, End::Axle]]
    );
}

fn joined(pipeline: &Pipeline, model: &BakedModel, a: usize, b: usize) -> bool {
    let faces = pipeline.faces(&model.instances);
    parts_join(
        &model.instances[a],
        &faces[a],
        &model.instances[b],
        &faces[b],
    )
}

fn translation(model: &BakedModel, instance: usize) -> [f64; 3] {
    let m = &model.instances[instance].matrix.m;
    [m[3], m[7], m[11]]
}

fn keeps_the_joint(text: &str, a: usize, b: usize) -> BakedModel {
    let pipeline = Pipeline::new();
    let authored = bake_model(text).expect("the model reads");
    assert!(
        joined(&pipeline, &authored, a, b),
        "the two join where the file puts them"
    );
    let identified = pipeline.identified_model(text);
    assert!(
        joined(&pipeline, &identified, a, b),
        "the identification moved them apart: {:?} and {:?}",
        translation(&identified, a),
        translation(&identified, b)
    );
    identified
}

const MY_DOOR: &str = "0 FILE my-door.ldr
0 !LDRAW_ORG Model
1 47 -32 0 -5 1 0 0 0 1 0 0 0 1 60616a.dat
1 0 25 70 -16.75 1 0 0 0 0 -1 0 1 0 6141.dat
";

#[test]
fn a_round_plate_on_a_door_handle_s_quarter_ldu_stud_keeps_its_seat() {
    let identified = keeps_the_joint(MY_DOOR, 1, 0);

    assert_eq!(translation(&identified, 1)[2], 16.75);
}

const MY_BALL_JOINT: &str = "0 FILE my-ball-joint.ldr
0 !LDRAW_ORG Model
1 29 -70 -24 30 -1 0 0 0 1 0 0 0 -1 3005.dat
1 29 -70 -48 30 -1 0 0 0 1 0 0 0 -1 3005.dat
1 4 -70 -57.25 30 -1 0 0 0 1 0 0 0 -1 32474.dat
";

#[test]
fn a_ball_joint_seated_9_25_ldu_above_its_brick_keeps_its_seat() {
    keeps_the_joint(MY_BALL_JOINT, 2, 1);
}

const MY_WING: &str = "0 FILE my-wing.ldr
0 !LDRAW_ORG Model
1 6 -150 -232 50 -1 0 0 0 1 0 0 0 -1 6541.dat
1 19 -274.9 -122 60 0 -1 0 -1 0 0 0 0 -1 my-fan.ldr
0 FILE my-fan.ldr
0 !LDRAW_ORG Model
1 0 100 -124.9 0 0 -0.781 0.625 0 -0.625 -0.781 1 0 0 2780.dat
";

#[test]
fn a_fan_placed_an_exact_tenth_off_keeps_its_turned_pin_in_the_brick_s_hole_and_moves_onto_whole_ldu_with_nothing_to_join(
) {
    keeps_the_joint(MY_WING, 1, 0);

    let alone = MY_WING.replace("1 6 -150 -232 50 -1 0 0 0 1 0 0 0 -1 6541.dat\n", "");
    let identified = Pipeline::new().identified_model(&alone);
    assert_eq!(translation(&identified, 0)[0], -150.1);
}

const MY_CRANE: &str = "0 FILE my-crane.ldr
0 !LDRAW_ORG Model
1 0 25 48 -96 0 -1 0 -0.8 0 -0.6 0.6 0 -0.8 41677.dat
1 71 15 48 -96 0 0 -1 -0.8 0.6 0 0.6 0.8 0 32123a.dat
1 71 -25 32 -96 1 0 0 0 0.6 -0.8 0 0.8 0.6 my-boom.ldr
0 FILE my-boom.ldr
0 !LDRAW_ORG Model
1 71 25 9.6 -12.8 1 0 0 0 0 -1 0 1 0 4519.dat
";

#[test]
fn an_axle_in_a_3_4_5_frame_stays_in_the_liftarm_and_bush_its_frame_puts_it_through() {
    keeps_the_joint(MY_CRANE, 2, 0);
    keeps_the_joint(MY_CRANE, 2, 1);
}

const MY_CRANE_ARM: &str = "0 FILE my-crane-arm.ldr
0 !LDRAW_ORG Model
1 1 216.937 -20 26.937 0 -0.983 0.184 -1 0 0 0 -0.184 -0.983 2780.dat
1 72 216.937 0 26.937 -1 0 0 0 1 0 0 0 -1 18654.dat
";

#[test]
fn a_liftarm_printed_beside_its_turned_pin_keeps_the_pin_in_its_hole() {
    keeps_the_joint(MY_CRANE_ARM, 1, 0);
}

const MY_HINGED_ROOF: &str = "0 FILE my-hinged-roof.ldr
0 !LDRAW_ORG Model
1 15 739.99 -712 -289.996 -1 0 0 0 1 0 0 0 -1 2430.dat
1 15 739.99 -712 -289.996 -0.69 0 0.724 0 1 0 -0.724 0 -0.69 2429.dat
1 71 710 -720 -290 0 0 1 0 1 0 -1 0 0 2540.dat
1 71 730 -720 -290 0 0 -1 0 1 0 1 0 0 3023.dat
";

#[test]
fn a_hinge_plate_s_dust_is_removed_onto_the_plates_beside_it_and_its_turned_partner_is_carried_with_it(
) {
    let pipeline = Pipeline::new();
    let identified = pipeline.identified_model(MY_HINGED_ROOF);

    assert_eq!(translation(&identified, 0), [740.0, 712.0, 290.0]);
    assert!(joined(&pipeline, &identified, 0, 2));
    assert!(joined(&pipeline, &identified, 0, 3));
    assert!(joined(&pipeline, &identified, 0, 1));
}

const MY_STACK_IN_A_SUBMODEL: &str = "0 FILE my-stack.ldr
0 !LDRAW_ORG Model
1 4 0.12 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 4 0.42 -24 0 1 0 0 0 1 0 0 0 1 my-top.ldr
0 FILE my-top.ldr
0 !LDRAW_ORG Model
1 1 -0.30 0 0 1 0 0 0 1 0 0 0 1 3001.dat
";

#[test]
fn a_brick_in_a_sub_model_placed_past_the_dust_bound_is_carried_onto_the_brick_it_stands_on() {
    let identified = keeps_the_joint(MY_STACK_IN_A_SUBMODEL, 1, 0);

    assert_eq!(translation(&identified, 0)[0], 0.0);
    assert_eq!(translation(&identified, 1)[0], 0.0);
}

fn authored_joints_the_identification_breaks(text: &str) -> Vec<(String, String)> {
    let pipeline = Pipeline::new();
    let authored = bake_model(text).expect("the model reads");
    let identified = pipeline.identified_model(text);
    let faces: Vec<Vec<PartFace>> = pipeline
        .drawn_faces(&authored.instances)
        .into_iter()
        .map(Option::unwrap_or_default)
        .collect();
    let reach: Vec<Option<[[f64; 3]; 2]>> = authored
        .instances
        .iter()
        .zip(&faces)
        .map(|(instance, part_faces)| {
            part_faces.iter().fold(None, |found, face| {
                let origin = instance
                    .matrix
                    .apply(face.origin.map(|steps| f64::from(steps) / 16.0));
                let pad = face_reach(face) + 1.0;
                let [low, high] = [origin.map(|v| v - pad), origin.map(|v| v + pad)];
                Some(found.map_or([low, high], |[min, max]: [[f64; 3]; 2]| {
                    [
                        std::array::from_fn(|axis| min[axis].min(low[axis])),
                        std::array::from_fn(|axis| max[axis].max(high[axis])),
                    ]
                }))
            })
        })
        .collect();
    let joined = |model: &BakedModel, a: usize, b: usize| {
        let [x, y] = [a, b].map(|at| &model.instances[at]);
        parts_join(x, &faces[a], y, &faces[b]) || parts_join(y, &faces[b], x, &faces[a])
    };
    let offset = |model: &BakedModel, a: usize, b: usize| {
        let [from, to] = [a, b].map(|at| translation(model, at));
        [0, 1, 2].map(|axis| to[axis] - from[axis])
    };
    let mut broken = Vec::new();
    for a in 0..reach.len() {
        for b in a + 1..reach.len() {
            let (Some([low, high]), Some([other_low, other_high])) = (reach[a], reach[b]) else {
                continue;
            };
            let near =
                (0..3).all(|axis| low[axis] <= other_high[axis] && other_low[axis] <= high[axis]);
            if near
                && offset(&identified, a, b) != offset(&authored, a, b)
                && joined(&authored, a, b)
                && !joined(&identified, a, b)
            {
                broken.push((
                    authored.instances[a].part.clone(),
                    authored.instances[b].part.clone(),
                ));
            }
        }
    }
    broken
}

#[test]
fn official_sets_keep_every_joint_their_files_make_through_the_identification() {
    for set in ["10218-1.mpd", "10025-1_Baggage-Car.mpd"] {
        assert_eq!(
            authored_joints_the_identification_breaks(&corrected_omr(set)),
            Vec::<(String, String)>::new(),
            "{set}"
        );
    }
}

const MY_FIGURE: &str = "0 FILE my-figure.ldr
0 !LDRAW_ORG Model
1 14 0 -76.300003 0 1 0 0 0 1 0 0 0 1 3626bp03.dat
1 1 0 -52.299999 0 1 0 0 0 1 0 0 0 1 973p82.dat
1 1 0 -20.299999 0 1 0 0 0 1 0 0 0 1 3815.dat
1 1 15.499 -44.299999 0 1 0.17 0 -0.17 1 0 0 0 1 3819.dat
1 1 -15.501 -44.299999 0 1 -0.17 0 0.17 1 0 0 0 1 3818.dat
1 1 0 -8.3 0 1 0 0 0 0 1 0 -1 0 3817.dat
1 1 0 -8.3 0 1 0 0 0 0 1 0 -1 0 3816.dat
";

#[test]
fn a_figure_whose_head_sits_just_past_the_dust_bound_keeps_head_torso_hips_and_legs_together() {
    for (a, b) in [(1, 0), (1, 2), (2, 5), (2, 6)] {
        keeps_the_joint(MY_FIGURE, a, b);
    }
}

const PONY_TRUCK_AHEAD_OF_TWO_FIXED_AXLES: &str =
    "0 A locomotive on two fixed axles with a pony truck
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 -200 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -200 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -210 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -40 -71 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -40 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 -50 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 7 200 -71 0 1 0 0 0 1 0 0 0 1 3680c01.dat
1 0 200 -63 0 0 0 1 0 1 0 -1 0 0 3020.dat
1 0 190 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

#[test]
fn a_truck_no_body_receives_is_refused_naming_its_offset_instead_of_left_behind() {
    let whole = refusal(PONY_TRUCK_AHEAD_OF_TWO_FIXED_AXLES);
    assert!(matches!(whole, VehicleError::OffTheRails(_)), "{whole:?}");
    let seated = "1 7 200 -71 0 1";
    let shifted = PONY_TRUCK_AHEAD_OF_TWO_FIXED_AXLES.replace(seated, "1 7 200 -71 4 1");
    assert_ne!(shifted, PONY_TRUCK_AHEAD_OF_TWO_FIXED_AXLES);
    match refusal(&shifted) {
        VehicleError::Misjoined { reason, miss } => {
            assert_eq!(
                *reason,
                VehicleError::RunningGearCannotCarry {
                    supports: Supports::Axles
                }
            );
            assert_eq!(
                (miss.part.as_str(), miss.other.as_str(), miss.across),
                ("3680c01.dat", "4093b.dat", 4.0)
            );
        }
        other => panic!("the truck should be refused, but reads as {other:?}"),
    }
}

#[test]
fn a_lost_coupler_and_a_refused_car_are_reported_while_the_other_cars_run() {
    let pipeline = Pipeline::new();
    let (coach, coach_issue) = pipeline.reported(MY_COACH_MAGNET_OFF);
    assert_eq!(coach.len(), 1);
    assert_eq!(
        coach_issue.as_deref(),
        Some("a coupler in it is lost: 73092.dat is not joined to the car it belongs on")
    );

    let (wagons, wagons_issue) = pipeline.reported(MY_WAGONS_SECOND_BOGIE_BARE);
    assert_eq!(wagons.len(), 1, "the seated car still runs");
    assert_eq!(
        wagons_issue.as_deref(),
        Some(
            "a car in it won't run on the rails: a vehicle in it can't be carried by its running gear as read: its outermost axles stand to one side of the middle of its length"
        )
    );

    let (yard, yard_issue) = pipeline.reported(MY_WAGON_IN_A_CRANE_YARD);
    assert_eq!(yard.len(), 1);
    assert_eq!(yard_issue, None);
}

#[test]
fn the_well_car_carries_the_containers_resting_in_its_wells_once_its_magnet_is_seated() {
    let pipeline = Pipeline::new();
    let authored = omr("10170-1.mpd");
    let (as_authored, authored_issue) = pipeline.reported(&authored);
    assert_eq!(as_authored.len(), 2);
    let authored_issue = authored_issue.unwrap_or_default();
    assert_eq!(
        authored_issue
            .matches("a coupler in it is lost: 2920.dat sits 2.062 LDU across and 0 LDU along its joint from 73092.dat, so the two don't join")
            .count(),
        2,
        "{authored_issue}"
    );
    assert!(
        !authored_issue.contains("left off the car"),
        "{authored_issue}"
    );

    let seated = authored.replace(
        "1 16 -103.75 -42.5 -0.01 0 0 1 0 1 0 -1 0 0 73092.DAT",
        "1 16 -102 -43 0 0 0 1 0 1 0 -1 0 0 73092.DAT",
    );
    let (vehicles, issue) = pipeline.reported(&seated);
    assert_eq!(issue, None);
    let drawn = pipeline.identified_model(&seated).instances.len();
    let carried: usize = vehicles
        .iter()
        .map(|vehicle| instances_of(vehicle).len())
        .sum();
    assert_eq!(carried, drawn);
    assert_eq!(
        vehicles.iter().map(couplings).collect::<Vec<_>>(),
        vec![[false, true], [true, false]]
    );
}

fn top_assembly(model: &BakedModel, mut submodel: Option<usize>) -> Option<usize> {
    while let Some(parent) = submodel.and_then(|s| model.submodels[s].parent) {
        submodel = Some(parent);
    }
    submodel
}

struct OfficialTrain {
    read_as: String,
    left_off: Vec<String>,
}

fn official_train(file: &str, text: &str, archive: &ArchiveParts) -> Option<OfficialTrain> {
    let mut pipeline = Pipeline::new().with_archive_parts(archive);
    pipeline.add_inline_parts(text);
    let (text, skipped) = pipeline.without_missing(text, archive);
    let (vehicles, issue) = pipeline.reported(&text);
    if vehicles.is_empty() && issue.is_none() {
        return None;
    }
    assert!(!vehicles.is_empty(), "{file} has rolling stock: {issue:?}");
    let mut left_off: Vec<String> = issue
        .iter()
        .map(|issue| format!("{file}: {issue}"))
        .collect();
    let model = pipeline.identified_model(&text);
    let carried: Vec<usize> = vehicles.iter().flat_map(instances_of).collect();
    let assemblies: Vec<Option<usize>> = carried
        .iter()
        .map(|&i| top_assembly(&model, model.instances[i].submodel))
        .collect();
    let loose: Vec<&str> = model
        .instances
        .iter()
        .enumerate()
        .filter(|(i, instance)| {
            !carried.contains(i) && assemblies.contains(&top_assembly(&model, instance.submodel))
        })
        .map(|(_, instance)| instance.part.as_str())
        .collect();
    if !loose.is_empty() {
        left_off.push(format!(
            "{file}: {} parts left off the car: {}",
            loose.len(),
            loose.join(", ")
        ));
    }
    Some(OfficialTrain {
        read_as: if skipped.is_empty() {
            file.to_string()
        } else {
            format!(
                "{file} (skipping {}, which the pinned library lacks)",
                skipped.join(", ")
            )
        },
        left_off,
    })
}

#[test]
fn every_pinned_official_train_keeps_its_parts_on_their_cars() {
    let mut files: Vec<String> = fs::read_dir(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/omr"),
    )
    .expect("the pinned OMR fixture models are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`")
    .map(|entry| entry.expect("an OMR entry").file_name().into_string().expect("an OMR name"))
    .filter(|file| file.ends_with(".mpd"))
    .collect();
    files.sort();
    let texts: Vec<(String, String)> = files
        .iter()
        .map(|file| (file.clone(), corrected_omr(file)))
        .collect();
    let archive = ArchiveParts::for_models(texts.iter().map(|(_, text)| text.as_str()));
    let next = AtomicUsize::new(0);
    let read = || {
        let mut trains = Vec::new();
        while let Some((file, text)) = texts.get(next.fetch_add(1, Ordering::Relaxed)) {
            trains.push((file.clone(), official_train(file, text, &archive)));
        }
        trains
    };
    let workers = thread::available_parallelism().map_or(1, usize::from);
    let mut trains: Vec<(String, Option<OfficialTrain>)> = thread::scope(|scope| {
        let helpers: Vec<_> = (1..workers)
            .filter_map(|_| thread::Builder::new().spawn_scoped(scope, read).ok())
            .collect();
        let mut trains = read();
        for helper in helpers {
            trains.extend(helper.join().expect("an official train reads"));
        }
        trains
    });
    trains.sort_by(|a, b| a.0.cmp(&b.0));
    let trains: Vec<OfficialTrain> = trains.into_iter().filter_map(|(_, train)| train).collect();
    eprintln!(
        "{} pinned OMR trains read:\n{}",
        trains.len(),
        trains
            .iter()
            .map(|train| train.read_as.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    );
    assert!(trains.len() >= 10, "every pinned OMR train is read");
    let left_off: Vec<&String> = trains.iter().flat_map(|train| &train.left_off).collect();
    assert_eq!(left_off, Vec::<&String>::new());
}
