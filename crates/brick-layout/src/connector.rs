use crate::exact_pose::{Pose, HEADINGS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ConnectorKind(pub u16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Turns(u16);

impl Turns {
    pub const NONE: Turns = Turns(0);
    pub const ALL: Turns = Turns(u16::MAX);

    pub const fn only(heading: u8) -> Turns {
        Turns(1 << (heading % HEADINGS))
    }

    pub const fn with(self, heading: u8) -> Turns {
        Turns(self.0 | Turns::only(heading).0)
    }

    pub const fn contains(self, heading: u8) -> bool {
        self.0 & Turns::only(heading).0 != 0
    }

    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    pub const fn mirrored(self) -> Turns {
        let mut mirrored = Turns::NONE;
        let mut heading = 0;
        while heading < HEADINGS {
            if self.contains(heading) {
                mirrored = mirrored.with((HEADINGS - heading) % HEADINGS);
            }
            heading += 1;
        }
        mirrored
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Connector {
    pub kind: ConnectorKind,
    pub group: u32,
    pub frame: Pose,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_set_holds_exactly_the_headings_added_to_it_modulo_a_whole_turn() {
        let turns = Turns::only(8).with(3).with(HEADINGS + 1);
        let held: Vec<u8> = (0..HEADINGS).filter(|&h| turns.contains(h)).collect();
        assert_eq!(held, [1, 3, 8]);
        assert!(Turns::NONE.is_empty());
        assert!((0..HEADINGS).all(|h| Turns::ALL.contains(h)));
    }

    #[test]
    fn mirroring_a_turn_set_negates_every_heading_and_twice_gives_it_back() {
        let turns = Turns::only(0).with(3).with(8).with(15);
        let mirrored = turns.mirrored();
        let held: Vec<u8> = (0..HEADINGS).filter(|&h| mirrored.contains(h)).collect();
        assert_eq!(held, [0, 1, 8, 13]);
        assert_eq!(mirrored.mirrored(), turns);
    }
}

#[cfg(kani)]
mod proofs;
