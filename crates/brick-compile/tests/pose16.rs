use std::fs;
use std::path::PathBuf;

use brick_compile::zeta16::{
    attach_pose16, compose_pose16, connector_pose, inverse_pose16, poses_join16, Pose16, Zeta16,
    ORDER, ZERO,
};
use serde_json::Value;

const CASES: usize = 2000;
const COEFFICIENT_RANGE: i64 = 101;
const COEFFICIENT_OFFSET: i64 = 50;
const CURVES_IN_A_CIRCLE: usize = 16;

struct Cases(u64);

impl Cases {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 11
    }

    fn below(&mut self, bound: i64) -> i64 {
        i64::try_from(self.next() % u64::try_from(bound).unwrap_or(1)).unwrap_or(0)
    }

    fn pose(&mut self) -> Pose16 {
        let position: Zeta16 =
            std::array::from_fn(|_| self.below(COEFFICIENT_RANGE) - COEFFICIENT_OFFSET);
        Pose16::new(position, self.below(ORDER * 3) - ORDER)
    }
}

fn catalog_end(part: &str, end: usize) -> Pose16 {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/verified-facts/track-catalog.json");
    let catalog: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("the track catalog is committed"))
            .expect("the track catalog is JSON");
    let piece = catalog["pieces"]
        .as_array()
        .expect("pieces")
        .iter()
        .find(|piece| piece["id"] == part)
        .expect("the piece is in the catalog");
    let connector = &piece["connectors"][end];
    let position: Zeta16 = std::array::from_fn(|k| {
        connector["coefficients"][k]
            .as_str()
            .and_then(|text| text.parse().ok())
            .or_else(|| connector["coefficients"][k].as_i64())
            .expect("a coefficient")
    });
    Pose16::new(position, connector["heading"].as_i64().expect("a heading"))
}

#[test]
fn a_9v_straight_attached_to_another_continues_it_by_16_studs_and_their_ends_join() {
    let start = catalog_end("ldraw:74746", 0);
    let finish = catalog_end("ldraw:74746", 1);
    let first = Pose16::IDENTITY;
    let second = attach_pose16(&start, &connector_pose(&first, &finish));

    assert_eq!(second, Pose16::new([16, 0, 0, 0, 0, 0, 0, 0], 0));
    assert_eq!(
        connector_pose(&second, &finish),
        Pose16::new([32, 0, 0, 0, 0, 0, 0, 0], 0)
    );
    assert!(poses_join16(
        &connector_pose(&first, &finish),
        &connector_pose(&second, &start)
    ));
}

#[test]
fn sixteen_9v_curves_laid_end_to_end_close_a_circle_exactly() {
    let entry = catalog_end("ldraw:74747", 0);
    let exit = catalog_end("ldraw:74747", 1);
    let first = Pose16::IDENTITY;
    let mut placement = first;
    for _ in 1..CURVES_IN_A_CIRCLE {
        placement = attach_pose16(&entry, &connector_pose(&placement, &exit));
    }

    assert!(poses_join16(
        &connector_pose(&placement, &exit),
        &connector_pose(&first, &entry)
    ));
}

#[test]
fn composing_poses_is_associative_with_the_identity_as_unit() {
    let mut cases = Cases(1);
    for _ in 0..CASES {
        let (a, b, c) = (cases.pose(), cases.pose(), cases.pose());
        assert_eq!(
            compose_pose16(&compose_pose16(&a, &b), &c),
            compose_pose16(&a, &compose_pose16(&b, &c))
        );
        assert_eq!(compose_pose16(&Pose16::IDENTITY, &a), a);
        assert_eq!(compose_pose16(&a, &Pose16::IDENTITY), a);
    }
}

#[test]
fn every_pose_composed_with_its_inverse_is_the_identity_either_way() {
    let mut cases = Cases(2);
    for _ in 0..CASES {
        let pose = cases.pose();
        let inverse = inverse_pose16(&pose);
        assert_eq!(compose_pose16(&pose, &inverse), Pose16::IDENTITY);
        assert_eq!(compose_pose16(&inverse, &pose), Pose16::IDENTITY);
    }
}

#[test]
fn joining_is_symmetric_and_needs_equal_positions_facing_opposite_ways() {
    let mut cases = Cases(3);
    for _ in 0..CASES {
        let (a, b) = (cases.pose(), cases.pose());
        assert_eq!(poses_join16(&a, &b), poses_join16(&b, &a));
        let facing = Pose16::new(a.position, a.heading + ORDER / 2);
        assert!(poses_join16(&a, &facing));
        assert!(!poses_join16(&a, &a));
        if a.position != ZERO {
            assert!(!poses_join16(&a, &Pose16::new(ZERO, facing.heading)));
        }
    }
}

#[test]
fn a_piece_attached_by_one_end_to_a_target_has_that_end_join_the_target() {
    let mut cases = Cases(4);
    for _ in 0..CASES {
        let (local_end, target) = (cases.pose(), cases.pose());
        let placement = attach_pose16(&local_end, &target);
        assert!(poses_join16(
            &connector_pose(&placement, &local_end),
            &target
        ));
        assert!((0..ORDER).contains(&placement.heading));
    }
}
