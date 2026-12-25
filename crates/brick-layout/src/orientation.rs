use crate::axis::Axis;
use crate::turn::QuarterTurn;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Orientation {
    x: Axis,
    y: Axis,
}

const fn dot(a: (i32, i32, i32), b: (i32, i32, i32)) -> i32 {
    a.0 * b.0 + a.1 * b.1 + a.2 * b.2
}

const fn cross(a: (i32, i32, i32), b: (i32, i32, i32)) -> (i32, i32, i32) {
    (
        a.1 * b.2 - a.2 * b.1,
        a.2 * b.0 - a.0 * b.2,
        a.0 * b.1 - a.1 * b.0,
    )
}

const fn axis_of(unit: (i32, i32, i32)) -> Axis {
    match Axis::from_unit(unit) {
        Some(axis) => axis,
        None => Axis::PosX,
    }
}

const fn perpendicular(a: Axis, b: Axis) -> bool {
    dot(a.unit(), b.unit()) == 0
}

const fn build_all() -> [Orientation; 24] {
    let mut all = [Orientation::IDENTITY; 24];
    let mut n = 0;
    let mut i = 0;
    while i < 6 {
        let mut j = 0;
        while j < 6 {
            if perpendicular(Axis::ALL[i], Axis::ALL[j]) {
                all[n] = Orientation {
                    x: Axis::ALL[i],
                    y: Axis::ALL[j],
                };
                n += 1;
            }
            j += 1;
        }
        i += 1;
    }
    all
}

impl Orientation {
    pub const IDENTITY: Orientation = Orientation {
        x: Axis::PosX,
        y: Axis::PosY,
    };

    pub const ALL: [Orientation; 24] = build_all();

    pub const fn from_axes(x: Axis, y: Axis) -> Option<Orientation> {
        if perpendicular(x, y) {
            Some(Orientation { x, y })
        } else {
            None
        }
    }

    pub const fn from_index(index: u8) -> Option<Orientation> {
        if (index as usize) < Self::ALL.len() {
            Some(Self::ALL[index as usize])
        } else {
            None
        }
    }

    pub const fn index(self) -> u8 {
        let x = self.x.code();
        let y = self.y.code();
        let rank = if y / 2 > x / 2 { y - 2 } else { y };
        x * 4 + rank
    }

    pub const fn z(self) -> Axis {
        axis_of(cross(self.x.unit(), self.y.unit()))
    }

    pub const fn apply(self, vector: (i32, i32, i32)) -> (i32, i32, i32) {
        let (x, y, z) = vector;
        let ix = self.x.unit();
        let iy = self.y.unit();
        let iz = self.z().unit();
        (
            x * ix.0 + y * iy.0 + z * iz.0,
            x * ix.1 + y * iy.1 + z * iz.1,
            x * ix.2 + y * iy.2 + z * iz.2,
        )
    }

    pub const fn axis(self, axis: Axis) -> Axis {
        axis_of(self.apply(axis.unit()))
    }

    pub const fn then(self, next: Orientation) -> Orientation {
        Orientation {
            x: next.axis(self.x),
            y: next.axis(self.y),
        }
    }

    pub const fn inverse(self) -> Orientation {
        Orientation {
            x: self.preimage(Axis::PosX),
            y: self.preimage(Axis::PosY),
        }
    }

    const fn preimage(self, image: Axis) -> Axis {
        let mut i = 0;
        while i < Axis::ALL.len() {
            if self.axis(Axis::ALL[i]) as u8 == image as u8 {
                return Axis::ALL[i];
            }
            i += 1;
        }
        image
    }

    pub fn taking(from: Axis, to: Axis) -> [Orientation; 4] {
        let mut taking = [Self::IDENTITY; 4];
        let mut n = 0;
        for orientation in Self::ALL {
            if orientation.axis(from) == to {
                taking[n] = orientation;
                n += 1;
            }
        }
        taking
    }

    pub const fn quarter_turn(self) -> Option<QuarterTurn> {
        if !matches!(self.y, Axis::PosY) {
            return None;
        }
        match self.x {
            Axis::PosX => Some(QuarterTurn::R0),
            Axis::NegZ => Some(QuarterTurn::R90),
            Axis::NegX => Some(QuarterTurn::R180),
            Axis::PosZ => Some(QuarterTurn::R270),
            _ => None,
        }
    }
}

impl From<QuarterTurn> for Orientation {
    fn from(turn: QuarterTurn) -> Self {
        Orientation {
            x: Axis::PosX.turned(turn),
            y: Axis::PosY,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POINTS: [(i32, i32, i32); 5] =
        [(1, 2, 3), (-7, 0, 5), (0, 0, 0), (320, -8, 160), (4, -4, 4)];

    fn det(o: Orientation) -> i32 {
        dot(o.x.unit(), cross(o.y.unit(), o.z().unit()))
    }

    #[test]
    fn lists_the_twenty_four_distinct_proper_rotations_once_each() {
        for (n, orientation) in Orientation::ALL.into_iter().enumerate() {
            assert_eq!(det(orientation), 1);
            assert_eq!(usize::from(orientation.index()), n);
            assert_eq!(
                Orientation::from_index(orientation.index()),
                Some(orientation)
            );
            for other in &Orientation::ALL[..n] {
                assert_ne!(*other, orientation);
            }
        }
        assert_eq!(Orientation::from_index(24), None);
        assert_eq!(Orientation::from_axes(Axis::PosX, Axis::NegX), None);
        assert_eq!(Orientation::ALL[0], Orientation::IDENTITY);
    }

    #[test]
    fn applies_as_a_length_keeping_linear_map_that_sends_each_axis_to_its_image() {
        for orientation in Orientation::ALL {
            for axis in Axis::ALL {
                assert_eq!(
                    orientation.apply(axis.unit()),
                    orientation.axis(axis).unit()
                );
                assert_eq!(
                    orientation.axis(axis.opposite()),
                    orientation.axis(axis).opposite()
                );
            }
            for (a, b) in POINTS.into_iter().zip(POINTS.into_iter().rev()) {
                let sum = (a.0 + b.0, a.1 + b.1, a.2 + b.2);
                let (ra, rb) = (orientation.apply(a), orientation.apply(b));
                assert_eq!(
                    orientation.apply(sum),
                    (ra.0 + rb.0, ra.1 + rb.1, ra.2 + rb.2)
                );
                assert_eq!(dot(ra, ra), dot(a, a));
                assert_eq!(dot(ra, rb), dot(a, b));
            }
        }
    }

    #[test]
    fn composes_like_applying_one_rotation_then_the_other_and_inverts_exactly() {
        for first in Orientation::ALL {
            assert_eq!(first.then(first.inverse()), Orientation::IDENTITY);
            assert_eq!(first.inverse().then(first), Orientation::IDENTITY);
            for second in Orientation::ALL {
                let both = first.then(second);
                assert!(Orientation::ALL.contains(&both));
                for point in POINTS {
                    assert_eq!(both.apply(point), second.apply(first.apply(point)));
                }
            }
        }
    }

    #[test]
    fn finds_the_four_rotations_taking_any_axis_to_any_other() {
        for from in Axis::ALL {
            let mut covered = Vec::new();
            for to in Axis::ALL {
                let taking = Orientation::taking(from, to);
                for (n, orientation) in taking.into_iter().enumerate() {
                    assert_eq!(orientation.axis(from), to);
                    assert!(!taking[..n].contains(&orientation));
                    covered.push(orientation);
                }
            }
            covered.sort();
            covered.dedup();
            assert_eq!(covered.len(), Orientation::ALL.len());
        }
    }

    #[test]
    fn keeps_the_quarter_turns_as_exactly_the_rotations_that_fix_plus_y() {
        let upright: Vec<Orientation> = Orientation::ALL
            .into_iter()
            .filter(|orientation| orientation.axis(Axis::PosY) == Axis::PosY)
            .collect();
        assert_eq!(upright.len(), QuarterTurn::ALL.len());
        for turn in QuarterTurn::ALL {
            let orientation = Orientation::from(turn);
            assert!(upright.contains(&orientation));
            assert_eq!(orientation.quarter_turn(), Some(turn));
            for axis in Axis::ALL {
                assert_eq!(orientation.axis(axis), axis.turned(turn));
            }
            for (x, y, z) in POINTS {
                let (tx, tz) = turn.rotate(x, z);
                assert_eq!(orientation.apply((x, y, z)), (tx, y, tz));
            }
            for next in QuarterTurn::ALL {
                assert_eq!(
                    orientation.then(Orientation::from(next)),
                    Orientation::from(turn.then(next))
                );
            }
        }
        assert_eq!(
            Orientation::taking(Axis::PosY, Axis::PosY).len(),
            upright.len()
        );
        for orientation in Orientation::ALL {
            assert_eq!(
                orientation.quarter_turn().is_some(),
                upright.contains(&orientation)
            );
        }
    }
}

#[cfg(kani)]
mod proofs;
