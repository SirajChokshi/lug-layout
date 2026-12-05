use crate::exact_pose::{Pose, HEADINGS};
use crate::pose::LatticePose;

const HALF_TURN: u8 = HEADINGS / 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenEnd {
    pub pose: Pose,
    pub owner: i32,
}

pub fn faces(open: Pose, end: Pose) -> bool {
    open.position() == end.position()
        && open.height() == end.height()
        && open.heading() == (end.heading() + HALF_TURN) % HEADINGS
}

pub fn joined_ends(
    open: &[OpenEnd],
    held: &[Pose],
    frame: LatticePose,
    moving: &[i32],
    joined: &mut Vec<u32>,
) {
    joined.clear();
    let frame = Pose::from(frame);
    for &end in held {
        let placed = frame.then(end);
        for (index, open_end) in open.iter().enumerate() {
            let Ok(index) = u32::try_from(index) else {
                break;
            };
            if faces(open_end.pose, placed)
                && !moving.contains(&open_end.owner)
                && !joined.contains(&index)
            {
                joined.push(index);
            }
        }
    }
    joined.sort_unstable();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::exact_pose::COEFFICIENTS;
    use crate::turn::QuarterTurn;
    use crate::units::{PLATE_SIXTEENTHS, STUD_LDU, STUD_SIXTEENTHS};

    const NOBODY: i32 = -1;

    fn end(studs: [i64; COEFFICIENTS], heading: i64, plates: i64) -> Pose {
        Pose::new(
            studs.map(|coefficient| coefficient * i64::from(STUD_SIXTEENTHS)),
            heading,
            plates * i64::from(PLATE_SIXTEENTHS),
        )
    }

    fn open(studs: [i64; COEFFICIENTS], heading: i64, plates: i64, owner: i32) -> OpenEnd {
        OpenEnd {
            pose: end(studs, heading, plates),
            owner,
        }
    }

    fn shift(x_studs: i32, z_studs: i32, rise_plates: i32) -> LatticePose {
        LatticePose::new(
            x_studs * STUD_LDU,
            z_studs * STUD_LDU,
            rise_plates,
            QuarterTurn::R0,
        )
    }

    fn joins_of(open: &[OpenEnd], held: &[Pose], frame: LatticePose, moving: &[i32]) -> Vec<u32> {
        let mut joined = Vec::new();
        joined_ends(open, held, frame, moving, &mut joined);
        joined
    }

    #[test]
    fn joins_an_open_end_only_where_the_shifted_held_end_meets_it_head_on_at_its_height() {
        let laid = [open([12, 0, 0, 0, 3, 0, 0, 0], 8, 2, 7)];
        let held = [end([2, 0, 0, 0, 1, 0, 0, 0], 0, 1)];
        assert_eq!(joins_of(&laid, &held, shift(10, 2, 1), &[]), [0]);
        assert_eq!(
            joins_of(&laid, &held, shift(11, 2, 1), &[]),
            Vec::<u32>::new()
        );
        assert_eq!(
            joins_of(&laid, &held, shift(10, 2, 0), &[]),
            Vec::<u32>::new()
        );
        let same_heading = [end([2, 0, 0, 0, 1, 0, 0, 0], 8, 1)];
        assert_eq!(
            joins_of(&laid, &same_heading, shift(10, 2, 1), &[]),
            Vec::<u32>::new()
        );
    }

    #[test]
    fn matches_off_lattice_curve_ends_only_on_every_coefficient() {
        let curve = [0, 0, 0, 40, -40, 0, 0, 0];
        let laid = [open(curve, 2, 0, 3)];
        let held = [end([-10, 0, 0, 40, -40, 0, 0, 0], 10, 0)];
        assert_eq!(joins_of(&laid, &held, shift(10, 0, 0), &[]), [0]);
        let nudged = [end([-10, 0, 0, 40, -39, 0, 0, 0], 10, 0)];
        assert_eq!(
            joins_of(&laid, &nudged, shift(10, 0, 0), &[]),
            Vec::<u32>::new()
        );
    }

    #[test]
    fn leaves_out_ends_whose_owner_is_moving_and_lists_each_joined_end_once_in_order() {
        let laid = [
            open([5, 0, 0, 0, 0, 0, 0, 0], 8, 0, 4),
            open([1, 0, 0, 0, 0, 0, 0, 0], 8, 0, NOBODY),
            open([5, 0, 0, 0, 0, 0, 0, 0], 8, 0, 9),
        ];
        let held = [
            end([5, 0, 0, 0, 0, 0, 0, 0], 0, 0),
            end([1, 0, 0, 0, 0, 0, 0, 0], 0, 0),
            end([5, 0, 0, 0, 0, 0, 0, 0], 0, 0),
        ];
        assert_eq!(joins_of(&laid, &held, shift(0, 0, 0), &[]), [0, 1, 2]);
        assert_eq!(joins_of(&laid, &held, shift(0, 0, 0), &[9]), [0, 1]);
        assert_eq!(joins_of(&laid, &held, shift(0, 0, 0), &[4, 9]), [1]);
    }

    #[test]
    fn reuses_the_joined_buffer_from_call_to_call() {
        let laid = [open([3, 0, 0, 0, 0, 0, 0, 0], 8, 0, 1)];
        let held = [end([3, 0, 0, 0, 0, 0, 0, 0], 0, 0)];
        let mut joined = Vec::with_capacity(4);
        let capacity = joined.capacity();
        for _ in 0..3 {
            joined_ends(&laid, &held, shift(0, 0, 0), &[], &mut joined);
            assert_eq!(joined, [0]);
            joined_ends(&laid, &held, shift(1, 0, 0), &[], &mut joined);
            assert!(joined.is_empty());
        }
        assert_eq!(joined.capacity(), capacity);
    }
}
