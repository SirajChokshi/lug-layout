use crate::turn::QuarterTurn;

pub const DIRECTIONLESS_MALE: u8 = 6;
pub const DIRECTIONLESS_FEMALE: u8 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Axis {
    PosX,
    NegX,
    PosY,
    NegY,
    PosZ,
    NegZ,
}

impl Axis {
    pub const ALL: [Axis; 6] = [
        Self::PosX,
        Self::NegX,
        Self::PosY,
        Self::NegY,
        Self::PosZ,
        Self::NegZ,
    ];

    pub const fn from_code(code: u8) -> Option<Self> {
        match code {
            0 | DIRECTIONLESS_MALE => Some(Self::PosX),
            1 | DIRECTIONLESS_FEMALE => Some(Self::NegX),
            2 => Some(Self::PosY),
            3 => Some(Self::NegY),
            4 => Some(Self::PosZ),
            5 => Some(Self::NegZ),
            _ => None,
        }
    }

    pub const fn code(self) -> u8 {
        self as u8
    }

    pub const fn dimension(self) -> usize {
        self as usize / 2
    }

    pub const fn unit(self) -> (i32, i32, i32) {
        match self {
            Self::PosX => (1, 0, 0),
            Self::NegX => (-1, 0, 0),
            Self::PosY => (0, 1, 0),
            Self::NegY => (0, -1, 0),
            Self::PosZ => (0, 0, 1),
            Self::NegZ => (0, 0, -1),
        }
    }

    pub const fn from_unit(unit: (i32, i32, i32)) -> Option<Self> {
        match unit {
            (1, 0, 0) => Some(Self::PosX),
            (-1, 0, 0) => Some(Self::NegX),
            (0, 1, 0) => Some(Self::PosY),
            (0, -1, 0) => Some(Self::NegY),
            (0, 0, 1) => Some(Self::PosZ),
            (0, 0, -1) => Some(Self::NegZ),
            _ => None,
        }
    }

    pub const fn sign(self) -> i32 {
        if self.code() & 1 == 0 {
            1
        } else {
            -1
        }
    }

    pub const fn opposite(self) -> Axis {
        match self {
            Self::PosX => Self::NegX,
            Self::NegX => Self::PosX,
            Self::PosY => Self::NegY,
            Self::NegY => Self::PosY,
            Self::PosZ => Self::NegZ,
            Self::NegZ => Self::PosZ,
        }
    }

    pub const fn vertical_sign(self) -> i32 {
        match self {
            Self::PosY => 1,
            Self::NegY => -1,
            _ => 0,
        }
    }

    pub fn turned(self, turn: QuarterTurn) -> Axis {
        let (x, y, z) = self.unit();
        let (tx, tz) = turn.rotate(x, z);
        Self::from_unit((tx, y, tz)).unwrap_or(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_every_axis_through_its_code_and_its_unit_vector() {
        for axis in Axis::ALL {
            assert_eq!(Axis::from_code(axis.code()), Some(axis));
            assert_eq!(Axis::from_unit(axis.unit()), Some(axis));
        }
        assert_eq!(Axis::from_code(DIRECTIONLESS_MALE), Some(Axis::PosX));
        assert_eq!(Axis::from_code(DIRECTIONLESS_FEMALE), Some(Axis::NegX));
        assert_eq!(Axis::from_code(8), None);
        assert_eq!(Axis::from_unit((1, 1, 0)), None);
    }

    #[test]
    fn turns_axes_as_their_unit_vectors_turn_and_never_moves_a_vertical_axis() {
        for turn in QuarterTurn::ALL {
            for axis in Axis::ALL {
                let (x, y, z) = axis.unit();
                let (tx, tz) = turn.rotate(x, z);
                assert_eq!(axis.turned(turn).unit(), (tx, y, tz));
                assert_eq!(axis.turned(turn).opposite(), axis.opposite().turned(turn));
            }
            assert_eq!(Axis::PosY.turned(turn), Axis::PosY);
            assert_eq!(Axis::NegY.turned(turn), Axis::NegY);
        }
    }

    #[test]
    fn opposes_each_axis_with_the_one_pointing_back() {
        for axis in Axis::ALL {
            let (x, y, z) = axis.unit();
            assert_eq!(axis.opposite().unit(), (-x, -y, -z));
            assert_eq!(axis.opposite().opposite(), axis);
            assert_eq!(axis.opposite().vertical_sign(), -axis.vertical_sign());
        }
    }
}
