#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum QuarterTurn {
    R0,
    R90,
    R180,
    R270,
}

impl QuarterTurn {
    pub const ALL: [QuarterTurn; 4] = [Self::R0, Self::R90, Self::R180, Self::R270];

    pub const fn from_index(index: u8) -> Option<Self> {
        match index {
            0 => Some(Self::R0),
            1 => Some(Self::R90),
            2 => Some(Self::R180),
            3 => Some(Self::R270),
            _ => None,
        }
    }

    pub const fn index(self) -> u8 {
        self as u8
    }

    pub const fn cos(self) -> i32 {
        match self {
            Self::R0 => 1,
            Self::R90 | Self::R270 => 0,
            Self::R180 => -1,
        }
    }

    pub const fn sin(self) -> i32 {
        match self {
            Self::R0 | Self::R180 => 0,
            Self::R90 => 1,
            Self::R270 => -1,
        }
    }

    pub const fn then(self, next: QuarterTurn) -> QuarterTurn {
        Self::ALL[((self.index() + next.index()) % 4) as usize]
    }

    pub const fn inverse(self) -> QuarterTurn {
        Self::ALL[((4 - self.index()) % 4) as usize]
    }

    pub const fn rotate(self, x: i32, z: i32) -> (i32, i32) {
        (
            self.cos() * x + self.sin() * z,
            -self.sin() * x + self.cos() * z,
        )
    }

    pub fn rotate_float(self, x: f64, z: f64) -> (f64, f64) {
        let (cos, sin) = (f64::from(self.cos()), f64::from(self.sin()));
        (cos * x + sin * z + 0.0, -sin * x + cos * z + 0.0)
    }

    pub fn every_turn(x: f64, z: f64) -> Vec<f64> {
        Self::ALL
            .iter()
            .flat_map(|turn| {
                let (x, z) = turn.rotate_float(x, z);
                [x, z]
            })
            .collect()
    }

    pub const fn checked_rotate(self, x: i32, z: i32) -> Option<(i32, i32)> {
        if x == i32::MIN || z == i32::MIN {
            return None;
        }
        Some(self.rotate(x, z))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POINTS: [(i32, i32); 6] = [(0, 0), (1, 0), (0, 1), (-7, 3), (320, -160), (5, 5)];

    #[test]
    fn every_turn_of_a_float_point_follows_the_quarter_turns() {
        let (x, z) = (-587.8209008072236, 241.22939671365745);
        assert_eq!(QuarterTurn::every_turn(x, z), [x, z, z, -x, -x, -z, -z, x]);
        assert!(QuarterTurn::every_turn(0.0, 0.0)
            .iter()
            .all(|v| v.is_sign_positive()));
    }

    #[test]
    fn a_quarter_turn_takes_plus_x_to_minus_z() {
        assert_eq!(QuarterTurn::R90.rotate(1, 0), (0, -1));
        assert_eq!(QuarterTurn::R90.rotate(0, 1), (1, 0));
    }

    #[test]
    fn turning_by_two_turns_is_turning_by_one_then_the_other() {
        for a in QuarterTurn::ALL {
            for b in QuarterTurn::ALL {
                for (x, z) in POINTS {
                    let (ax, az) = a.rotate(x, z);
                    assert_eq!(a.then(b).rotate(x, z), b.rotate(ax, az));
                }
            }
        }
    }

    #[test]
    fn a_turn_and_its_inverse_leave_every_point_where_it_was() {
        for turn in QuarterTurn::ALL {
            assert_eq!(turn.then(turn.inverse()), QuarterTurn::R0);
            for (x, z) in POINTS {
                let (tx, tz) = turn.rotate(x, z);
                assert_eq!(turn.inverse().rotate(tx, tz), (x, z));
                assert_eq!(tx * tx + tz * tz, x * x + z * z);
            }
        }
    }

    #[test]
    fn names_each_turn_by_its_index_and_refuses_any_other() {
        for turn in QuarterTurn::ALL {
            assert_eq!(QuarterTurn::from_index(turn.index()), Some(turn));
        }
        assert_eq!(QuarterTurn::from_index(4), None);
    }
}

#[cfg(kani)]
pub(crate) mod proofs;
