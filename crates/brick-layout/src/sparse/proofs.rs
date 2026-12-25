use super::{
    is_lattice_stud, lattice_key, off_axis_phase_key, phase_key, turned_axis, SparsePose,
    AXIS_CODES, STUD_CENTRE,
};
use crate::axis::Axis;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};

const PART_SIXTEENTHS: i32 = 1 << 14;
const FAR_LDU: i32 = 1 << 12;
const FAR_SIXTEENTHS: i32 = 1 << 24;

fn any_at() -> [i32; 3] {
    let at: [i32; 3] = kani::any();
    kani::assume(
        at.iter()
            .all(|at| (-FAR_SIXTEENTHS..=FAR_SIXTEENTHS).contains(at)),
    );
    at
}

#[kani::proof]
fn the_axle_search_turns_an_axis_as_every_other_part_of_the_engine_does() {
    let (axis, turns): (u8, u8) = (kani::any(), kani::any());
    let (Some(facing), Some(turn)) = (Axis::from_code(axis), QuarterTurn::from_index(turns)) else {
        return;
    };
    assert!(turned_axis(axis, usize::from(turns)) == facing.turned(turn).code());
}

#[kani::proof]
fn a_connector_is_left_to_the_stud_search_exactly_when_its_phase_says_so() {
    let (at, moved): (i32, i32) = (kani::any(), kani::any());
    kani::assume((-PART_SIXTEENTHS..=PART_SIXTEENTHS).contains(&at));
    kani::assume((-FAR_LDU..=FAR_LDU).contains(&moved));
    let pose = SparsePose {
        x: moved,
        z: 0,
        y_plates: 0,
        rot: 0,
    };
    let up = Axis::PosY.code();
    let on_lattice = is_lattice_stud(up, at + moved * SIXTEENTHS_PER_LDU, STUD_CENTRE);
    assert!(on_lattice == (phase_key(at, STUD_CENTRE) == lattice_key(pose)));
}

#[kani::proof]
#[kani::unwind(4)]
fn two_connectors_share_an_off_axis_phase_exactly_when_whole_studs_and_plates_part_them() {
    let (a, b) = (any_at(), any_at());
    let (axis, other): (u8, u8) = (kani::any(), kani::any());
    let (rot, turned): (usize, usize) = (kani::any(), kani::any());
    kani::assume(usize::from(axis) < AXIS_CODES && usize::from(other) < AXIS_CODES);
    kani::assume(rot < 4 && turned < 4);
    let along = usize::from(axis / 2);
    let grid = |d: usize| {
        if d == 1 {
            PLATE_SIXTEENTHS
        } else {
            STUD_SIXTEENTHS
        }
    };
    let apart = (0..3).all(|d| d == along || a[d].rem_euclid(grid(d)) == b[d].rem_euclid(grid(d)));
    let alike = off_axis_phase_key(rot, axis, a) == off_axis_phase_key(turned, other, b);
    assert!(alike == (rot == turned && axis == other && apart));
}
