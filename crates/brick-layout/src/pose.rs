use crate::turn::QuarterTurn;
use crate::units::{sixteenths, PLATE_SIXTEENTHS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct LatticePose {
    pub x: i32,
    pub z: i32,
    pub y_plates: i32,
    pub turn: QuarterTurn,
}

impl LatticePose {
    pub const fn new(x: i32, z: i32, y_plates: i32, turn: QuarterTurn) -> Self {
        Self {
            x,
            z,
            y_plates,
            turn,
        }
    }

    pub const fn origin_sixteenths(self) -> (i32, i32, i32) {
        (
            sixteenths(self.x),
            self.y_plates * PLATE_SIXTEENTHS,
            sixteenths(self.z),
        )
    }

    pub const fn place(self, local: (i32, i32, i32)) -> (i32, i32, i32) {
        let (x, y, z) = local;
        let (tx, tz) = self.turn.rotate(x, z);
        let (ox, oy, oz) = self.origin_sixteenths();
        (ox + tx, oy + y, oz + tz)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::units::{PLATE_LDU, STUD_SIXTEENTHS};

    #[test]
    fn places_a_part_local_point_by_turning_it_then_moving_it_to_the_pose() {
        let pose = LatticePose::new(40, -20, 3, QuarterTurn::R90);
        assert_eq!(pose.place((0, 0, 0)), pose.origin_sixteenths());
        assert_eq!(
            pose.place((STUD_SIXTEENTHS, 0, 0)),
            (40 * 16, 3 * PLATE_LDU * 16, -20 * 16 - STUD_SIXTEENTHS)
        );
    }

    #[test]
    fn placing_by_two_turns_matches_turning_the_pose_after_placing() {
        let local = (STUD_SIXTEENTHS / 2, 7, -3 * STUD_SIXTEENTHS);
        for first in QuarterTurn::ALL {
            for second in QuarterTurn::ALL {
                let turned = LatticePose::new(0, 0, 0, first.then(second)).place(local);
                let (x, y, z) = LatticePose::new(0, 0, 0, first).place(local);
                let (tx, tz) = second.rotate(x, z);
                assert_eq!(turned, (tx, y, tz));
            }
        }
    }
}
