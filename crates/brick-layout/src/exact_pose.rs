use brick_math::zeta16;

use crate::pose::LatticePose;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU};

pub const HEADINGS: u8 = 16;
pub const COEFFICIENTS: usize = 8;
const QUARTER_TURN_HEADINGS: u8 = HEADINGS / 4;
const REAL: usize = 0;
const IMAGINARY: usize = COEFFICIENTS / 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Pose {
    heading: u8,
    position: [i64; COEFFICIENTS],
    height: i64,
}

impl Pose {
    pub const IDENTITY: Pose = Pose {
        heading: 0,
        position: [0; COEFFICIENTS],
        height: 0,
    };

    pub fn new(position: [i64; COEFFICIENTS], heading: i64, height: i64) -> Self {
        let heading = heading.rem_euclid(i64::from(HEADINGS));
        Self {
            heading: u8::try_from(heading).unwrap_or_default(),
            position,
            height,
        }
    }

    pub const fn heading(self) -> u8 {
        self.heading
    }

    pub const fn position(self) -> [i64; COEFFICIENTS] {
        self.position
    }

    pub const fn height(self) -> i64 {
        self.height
    }

    pub fn then(self, local: Pose) -> Pose {
        Pose::new(
            zeta16::add(
                &self.position,
                &zeta16::rotate(&local.position, i64::from(self.heading)),
            ),
            i64::from(self.heading) + i64::from(local.heading),
            self.height + local.height,
        )
    }

    pub fn carrying(self, local: Pose, turn: i64) -> Pose {
        let heading = i64::from(self.heading) + turn - i64::from(local.heading);
        Pose::new(
            zeta16::subtract(&self.position, &zeta16::rotate(&local.position, heading)),
            heading,
            self.height - local.height,
        )
    }

    pub fn lattice(self) -> Option<LatticePose> {
        if !self.heading.is_multiple_of(QUARTER_TURN_HEADINGS) {
            return None;
        }
        let quarter_turns = (HEADINGS - self.heading) / QUARTER_TURN_HEADINGS % 4;
        let turn = QuarterTurn::from_index(quarter_turns)?;
        let off_axis = self
            .position
            .iter()
            .enumerate()
            .any(|(power, coefficient)| power != REAL && power != IMAGINARY && *coefficient != 0);
        if off_axis {
            return None;
        }
        let whole_ldu = |sixteenths: i64| {
            let per_ldu = i64::from(SIXTEENTHS_PER_LDU);
            (sixteenths % per_ldu == 0)
                .then(|| i32::try_from(sixteenths / per_ldu).ok())
                .flatten()
        };
        let plates = i64::from(PLATE_SIXTEENTHS);
        let y_plates = (self.height % plates == 0)
            .then(|| i16::try_from(self.height / plates).ok())
            .flatten()
            .map(i32::from)?;
        Some(LatticePose::new(
            whole_ldu(self.position[REAL])?,
            whole_ldu(self.position[IMAGINARY])?,
            y_plates,
            turn,
        ))
    }
}

impl From<LatticePose> for Pose {
    fn from(lattice: LatticePose) -> Self {
        let per_ldu = i64::from(SIXTEENTHS_PER_LDU);
        let mut position = [0; COEFFICIENTS];
        position[REAL] = i64::from(lattice.x) * per_ldu;
        position[IMAGINARY] = i64::from(lattice.z) * per_ldu;
        Pose::new(
            position,
            -i64::from(QUARTER_TURN_HEADINGS) * i64::from(lattice.turn.index()),
            i64::from(lattice.y_plates) * i64::from(PLATE_SIXTEENTHS),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lattice_pose_and_its_exact_pose_turn_a_part_local_point_alike() {
        let along = i64::from(SIXTEENTHS_PER_LDU);
        let point = Pose::new([along * 7, 0, 0, 0, -along * 3, 0, 0, 0], 0, 5);
        for turn in QuarterTurn::ALL {
            let lattice = LatticePose::new(40, -20, 3, turn);
            let placed = Pose::from(lattice).then(point);
            let (x, y, z) = lattice
                .place((SIXTEENTHS_PER_LDU * 7, 5, -SIXTEENTHS_PER_LDU * 3))
                .expect("a part-local point near the origin is in reach");
            let mut expected = [0; COEFFICIENTS];
            expected[REAL] = i64::from(x);
            expected[IMAGINARY] = i64::from(z);
            assert_eq!(placed.position(), expected, "{turn:?}");
            assert_eq!(placed.height(), i64::from(y), "{turn:?}");
        }
    }
}

#[cfg(kani)]
mod proofs;
