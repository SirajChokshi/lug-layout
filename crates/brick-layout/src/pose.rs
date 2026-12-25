use crate::turn::QuarterTurn;
use crate::units::{sixteenths_within_reach, PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU};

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

    pub fn origin_sixteenths(self) -> Option<(i32, i32, i32)> {
        Some((
            sixteenths_within_reach(self.x, SIXTEENTHS_PER_LDU)?,
            sixteenths_within_reach(self.y_plates, PLATE_SIXTEENTHS)?,
            sixteenths_within_reach(self.z, SIXTEENTHS_PER_LDU)?,
        ))
    }

    pub fn place(self, local: (i32, i32, i32)) -> Option<(i32, i32, i32)> {
        let (x, y, z) = local;
        let (ox, oy, oz) = self.origin_sixteenths()?;
        let (tx, tz) = self.turn.checked_rotate(x, z)?;
        Some((ox.checked_add(tx)?, oy.checked_add(y)?, oz.checked_add(tz)?))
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
            Some((
                40 * SIXTEENTHS_PER_LDU,
                3 * PLATE_LDU * SIXTEENTHS_PER_LDU,
                -20 * SIXTEENTHS_PER_LDU - STUD_SIXTEENTHS
            ))
        );
    }

    #[test]
    fn placing_by_two_turns_matches_turning_the_pose_after_placing() {
        let local = (STUD_SIXTEENTHS / 2, 7, -3 * STUD_SIXTEENTHS);
        for first in QuarterTurn::ALL {
            for second in QuarterTurn::ALL {
                let turned = LatticePose::new(0, 0, 0, first.then(second)).place(local);
                let placed = LatticePose::new(0, 0, 0, first).place(local);
                let rotated = placed.map(|(x, y, z)| {
                    let (tx, tz) = second.rotate(x, z);
                    (tx, y, tz)
                });
                assert_eq!(turned, rotated);
            }
        }
    }
}

#[cfg(kani)]
pub(crate) mod proofs;
