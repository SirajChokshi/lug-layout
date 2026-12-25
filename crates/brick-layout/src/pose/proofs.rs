use super::*;
use crate::turn::proofs::any_turn;
use crate::units::REACH_SIXTEENTHS;

pub(crate) fn any_pose() -> LatticePose {
    LatticePose::new(kani::any(), kani::any(), kani::any(), any_turn())
}

pub(crate) fn any_pose_in_reach() -> LatticePose {
    let pose = any_pose();
    kani::assume(pose.origin_sixteenths().is_some());
    pose
}

pub(crate) fn any_along_in_reach() -> i32 {
    let along: i32 = kani::any();
    kani::assume((-REACH_SIXTEENTHS..=REACH_SIXTEENTHS).contains(&along));
    along
}

#[kani::proof]
fn placing_any_point_is_exact_or_refused() {
    let pose = any_pose();
    let (x, y, z): (i32, i32, i32) = kani::any();
    let Some(placed) = pose.place((x, y, z)) else {
        return;
    };
    let (cos, sin) = (i64::from(pose.turn.cos()), i64::from(pose.turn.sin()));
    let (x, y, z) = (i64::from(x), i64::from(y), i64::from(z));
    let per_ldu = i64::from(SIXTEENTHS_PER_LDU);
    assert!(i64::from(placed.0) == i64::from(pose.x) * per_ldu + cos * x + sin * z);
    assert!(i64::from(placed.1) == i64::from(pose.y_plates) * i64::from(PLATE_SIXTEENTHS) + y);
    assert!(i64::from(placed.2) == i64::from(pose.z) * per_ldu - sin * x + cos * z);
}

#[kani::proof]
fn every_point_and_pose_in_reach_is_placed() {
    let pose = any_pose_in_reach();
    let local = (
        any_along_in_reach(),
        any_along_in_reach(),
        any_along_in_reach(),
    );
    kani::assume(
        local.0 != REACH_SIXTEENTHS && local.1 != REACH_SIXTEENTHS && local.2 != REACH_SIXTEENTHS,
    );
    kani::assume(local.0 != -REACH_SIXTEENTHS && local.2 != -REACH_SIXTEENTHS);
    assert!(pose.place(local).is_some());
}
