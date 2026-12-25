use super::*;
use crate::pose::proofs::{any_along_in_reach, any_pose, any_pose_in_reach};

#[kani::proof]
#[kani::unwind(9)]
fn an_exact_pose_reads_back_as_the_lattice_pose_it_came_from() {
    let pose = any_pose();
    let read = Pose::from(pose).lattice();
    if i16::try_from(pose.y_plates).is_ok() {
        assert!(read == Some(pose));
    } else {
        assert!(read.is_none());
    }
}

#[kani::proof]
#[kani::unwind(9)]
fn the_exact_and_the_lattice_pose_place_every_point_alike() {
    let pose = any_pose_in_reach();
    let local = (
        any_along_in_reach(),
        any_along_in_reach(),
        any_along_in_reach(),
    );
    let mut position = [0; COEFFICIENTS];
    position[REAL] = i64::from(local.0);
    position[IMAGINARY] = i64::from(local.2);
    let placed = Pose::from(pose).then(Pose::new(position, 0, i64::from(local.1)));
    if let Some((x, y, z)) = pose.place(local) {
        assert!(placed.height() == i64::from(y));
        for (power, coefficient) in placed.position().into_iter().enumerate() {
            let expected = match power {
                REAL => i64::from(x),
                IMAGINARY => i64::from(z),
                _ => 0,
            };
            assert!(coefficient == expected);
        }
    }
}

#[kani::proof]
#[kani::unwind(9)]
fn a_carried_connector_lands_exactly_on_its_target_turned_as_asked() {
    let any = || {
        let position: [i8; COEFFICIENTS] = kani::any();
        let (heading, height): (u8, i32) = (kani::any(), kani::any());
        kani::assume(heading < HEADINGS);
        Pose::new(
            position.map(i64::from),
            i64::from(heading),
            i64::from(height),
        )
    };
    let (target, local) = (any(), any());
    let turn: u8 = kani::any();
    kani::assume(turn < HEADINGS);
    let landed = target.carrying(local, i64::from(turn)).then(local);
    let k: usize = kani::any();
    kani::assume(k < COEFFICIENTS);
    assert!(landed.position()[k] == target.position()[k]);
    assert!(landed.height() == target.height());
    assert!(landed.heading() == (target.heading() + turn) % HEADINGS);
}
