#[path = "support/wheel_profiles.rs"]
mod wheel_profiles;

use brick_compile::exact::ExactRational;
use brick_compile::rolling::RollingSurface;
use brick_compile::track_gate::{
    outward_heads, railway_rides, railway_wheelsets, EndRefusal, HeadBand,
};
use brick_compile::vehicle::wheelset_rides;
use brick_compile::wheelset::wheelsets;
use wheel_profiles::{mirrored, TRAIN_WHEELSET};

const TECHNIC_RIM: [(i32, i32, [i32; 2]); 4] = [
    (0, 64, [368, 368]),
    (64, 120, [480, 480]),
    (120, 200, [368, 368]),
    (200, 240, [400, 400]),
];

#[test]
fn a_train_wheelset_whose_flange_rises_straight_from_its_tread_is_a_railway_wheelset() {
    let surfaces = mirrored(0, [-544, 0], &TRAIN_WHEELSET);
    assert_eq!(wheelsets(&surfaces).len(), 1);
    assert_eq!(railway_wheelsets(&surfaces).len(), 1);
}

#[test]
fn a_rim_whose_tyre_seat_dips_below_both_lips_is_a_wheelset_but_no_railway_wheelset() {
    let surfaces = mirrored(2, [0, 0], &TECHNIC_RIM);
    assert_eq!(wheelsets(&surfaces).len(), 1);
    assert!(railway_wheelsets(&surfaces).is_empty());
}

const HAND_MADE_WHEEL: [(i32, i32, [i32; 2]); 4] = [
    (0, 320, [32, 32]),
    (320, 352, [400, 400]),
    (352, 368, [400, 320]),
    (368, 480, [320, 304]),
];

fn ldu(numerator: i64, denominator: i64) -> ExactRational {
    ExactRational::ratio(numerator, denominator).expect("a non-zero denominator")
}

fn rail_pair(inner: ExactRational, outer: ExactRational) -> Vec<HeadBand> {
    vec![(outer.neg(), inner.neg()), (inner, outer)]
}

fn ridden(surfaces: &[RollingSurface], end: &[HeadBand]) -> Vec<bool> {
    let heads = outward_heads(end).expect("a rail pair either side of the centreline");
    railway_rides(surfaces, &[heads])
        .iter()
        .map(|ride| ride.contacts[0].is_some())
        .collect()
}

#[test]
fn a_train_wheelset_rides_the_rail_heads_measured_on_the_9v_straight() {
    let surfaces = mirrored(0, [-544, 0], &TRAIN_WHEELSET);
    let end = rail_pair(ldu(379, 8), ldu(429, 8));
    assert_eq!(ridden(&surfaces, &end), vec![true]);
}

#[test]
fn a_rim_that_fits_between_12v_conductor_rails_rides_them_but_is_no_railway_wheelset() {
    let surfaces = mirrored(2, [0, 0], &TECHNIC_RIM);
    let heads = outward_heads(&rail_pair(ldu(8, 1), ldu(16, 1))).expect("a rail pair");
    let rides = wheelset_rides(&surfaces, std::slice::from_ref(&heads));
    assert!(rides.iter().any(|ride| ride.contacts[0].is_some()));
    assert!(railway_rides(&surfaces, &[heads]).is_empty());
}

#[test]
fn a_hand_made_railway_wheel_rides_a_hand_made_rail_pair_only_under_its_tread() {
    let surfaces = mirrored(1, [40, -60], &HAND_MADE_WHEEL);
    assert_eq!(
        ridden(&surfaces, &rail_pair(ldu(24, 1), ldu(28, 1))),
        vec![true]
    );
    assert_eq!(
        ridden(&surfaces, &rail_pair(ldu(12, 1), ldu(16, 1))),
        vec![false]
    );
    assert_eq!(
        ridden(&surfaces, &rail_pair(ldu(40, 1), ldu(44, 1))),
        vec![false]
    );
}

#[test]
fn an_end_whose_bands_cross_the_centreline_or_lie_on_one_side_has_no_heads() {
    let one = ldu(1, 1);
    let two = ldu(2, 1);
    assert_eq!(outward_heads(&[]), Err(EndRefusal::NoRailHead));
    assert_eq!(
        outward_heads(&[(two.neg(), two.clone())]),
        Err(EndRefusal::CrossesCentreline)
    );
    assert_eq!(
        outward_heads(&[(one.clone(), two.clone())]),
        Err(EndRefusal::OneSided)
    );
    assert_eq!(
        outward_heads(&rail_pair(one.clone(), two.clone())),
        Ok(vec![(one, two)])
    );
}

#[test]
fn a_hand_made_wheel_keeps_its_railway_profile_until_a_lip_rises_outboard_of_its_tread() {
    let plain = mirrored(1, [0, 0], &HAND_MADE_WHEEL);
    let mut with_lip = HAND_MADE_WHEEL.to_vec();
    with_lip.push((480, 496, [352, 352]));
    let lipped = mirrored(1, [0, 0], &with_lip);
    assert_eq!(railway_wheelsets(&plain).len(), 1);
    assert_eq!(wheelsets(&lipped).len(), 1);
    assert!(railway_wheelsets(&lipped).is_empty());
}
