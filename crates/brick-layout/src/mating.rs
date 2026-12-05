use brick_plugin::PluginId;

use crate::connector::{ConnectorKind, Turns};
use crate::exact_pose::{Pose, HEADINGS};

pub const KIND_SEPARATOR: char = '.';
pub const QUARTER_TURN_LATTICE: &str = "quarter-turn";

pub trait MatingRule {
    fn kinds(&self) -> &'static [&'static str];
    fn turns(&self, held: usize, placed: usize) -> Turns;
}

pub trait PoseLattice {
    fn admits(&self, pose: &Pose) -> bool;
}

pub struct QuarterTurnLattice;

impl PoseLattice for QuarterTurnLattice {
    fn admits(&self, pose: &Pose) -> bool {
        pose.lattice().is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatingError {
    Asymmetric {
        plugin: PluginId,
        held: &'static str,
        placed: &'static str,
    },
    DuplicateKind {
        plugin: PluginId,
        kind: &'static str,
    },
    TooManyKinds,
}

#[derive(Debug, Clone, Copy)]
struct KindName {
    plugin: PluginId,
    name: &'static str,
}

#[derive(Debug, Default)]
pub(crate) struct Mates {
    kinds: Vec<KindName>,
    turns: Vec<Turns>,
}

impl Mates {
    pub(crate) fn new<'r>(
        rules: impl IntoIterator<Item = (PluginId, &'r dyn MatingRule)>,
    ) -> Result<Mates, MatingError> {
        let mut kinds = Vec::new();
        let mut owned = Vec::new();
        for (plugin, rule) in rules {
            let names = rule.kinds();
            let first = kinds.len();
            for (index, &name) in names.iter().enumerate() {
                if names[..index].contains(&name) {
                    return Err(MatingError::DuplicateKind { plugin, kind: name });
                }
                kinds.push(KindName { plugin, name });
            }
            owned.push((first, rule));
        }
        if kinds.len() > usize::from(u16::MAX) {
            return Err(MatingError::TooManyKinds);
        }
        let count = kinds.len();
        let mut turns = vec![Turns::NONE; count * count];
        for (first, rule) in owned {
            let own = rule.kinds().len();
            for held in 0..own {
                for placed in 0..own {
                    let forward = rule.turns(held, placed);
                    if forward.mirrored() != rule.turns(placed, held) {
                        return Err(MatingError::Asymmetric {
                            plugin: kinds[first + held].plugin,
                            held: kinds[first + held].name,
                            placed: kinds[first + placed].name,
                        });
                    }
                    turns[(first + held) * count + first + placed] = forward;
                }
            }
        }
        Ok(Mates { kinds, turns })
    }

    pub(crate) fn len(&self) -> usize {
        self.kinds.len()
    }

    pub(crate) fn kind(&self, qualified: &str) -> Option<ConnectorKind> {
        let (plugin, name) = qualified.split_once(KIND_SEPARATOR)?;
        let index = self
            .kinds
            .iter()
            .position(|kind| kind.plugin.as_str() == plugin && kind.name == name)?;
        u16::try_from(index).ok().map(ConnectorKind)
    }

    pub(crate) fn turns(&self, held: ConnectorKind, placed: ConnectorKind) -> Turns {
        let count = self.kinds.len();
        let (held, placed) = (usize::from(held.0), usize::from(placed.0));
        if held >= count || placed >= count {
            return Turns::NONE;
        }
        self.turns[held * count + placed]
    }

    pub(crate) fn mate(&self, held: ConnectorKind, placed: ConnectorKind, turn: i64) -> bool {
        let heading = turn.rem_euclid(i64::from(HEADINGS));
        u8::try_from(heading).is_ok_and(|heading| self.turns(held, placed).contains(heading))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::turn::QuarterTurn;
    use crate::LatticePose;

    struct Plugs;

    impl MatingRule for Plugs {
        fn kinds(&self) -> &'static [&'static str] {
            &["plug", "socket"]
        }

        fn turns(&self, held: usize, placed: usize) -> Turns {
            match (held, placed) {
                (0, 1) => Turns::only(3),
                (1, 0) => Turns::only(13),
                _ => Turns::NONE,
            }
        }
    }

    struct Ends;

    impl MatingRule for Ends {
        fn kinds(&self) -> &'static [&'static str] {
            &["end"]
        }

        fn turns(&self, _: usize, _: usize) -> Turns {
            Turns::only(8)
        }
    }

    struct Lopsided;

    impl MatingRule for Lopsided {
        fn kinds(&self) -> &'static [&'static str] {
            &["hook", "eye"]
        }

        fn turns(&self, held: usize, placed: usize) -> Turns {
            if (held, placed) == (0, 1) {
                Turns::only(2)
            } else {
                Turns::NONE
            }
        }
    }

    struct Twice;

    impl MatingRule for Twice {
        fn kinds(&self) -> &'static [&'static str] {
            &["end", "end"]
        }

        fn turns(&self, _: usize, _: usize) -> Turns {
            Turns::NONE
        }
    }

    const PLUGS: PluginId = PluginId::new("plugs");
    const ENDS: PluginId = PluginId::new("ends");

    fn mates() -> Mates {
        Mates::new([(ENDS, &Ends as &dyn MatingRule), (PLUGS, &Plugs)]).unwrap()
    }

    #[test]
    fn names_each_kind_by_its_plugin_and_mates_kinds_only_within_the_plugin_that_owns_both() {
        let mates = mates();
        let end = mates.kind("ends.end").unwrap();
        let plug = mates.kind("plugs.plug").unwrap();
        let socket = mates.kind("plugs.socket").unwrap();
        assert_eq!(
            (end, plug, socket),
            (ConnectorKind(0), ConnectorKind(1), ConnectorKind(2))
        );
        assert_eq!(mates.kind("plugs.end"), None);
        assert_eq!(mates.kind("ends"), None);
        assert!(mates.mate(end, end, 8) && mates.mate(end, end, -8));
        assert!(!mates.mate(end, end, 0));
        assert!(mates.mate(plug, socket, 3) && mates.mate(socket, plug, -3));
        assert!(!mates.mate(plug, socket, -3) && !mates.mate(plug, plug, 3));
        assert_eq!(mates.turns(end, plug), Turns::NONE);
        assert_eq!(mates.turns(ConnectorKind(9), end), Turns::NONE);
    }

    #[test]
    fn refuses_a_rule_whose_turns_differ_when_held_and_placed_swap_and_a_kind_named_twice() {
        assert_eq!(
            Mates::new([(PLUGS, &Lopsided as &dyn MatingRule)]).err(),
            Some(MatingError::Asymmetric {
                plugin: PLUGS,
                held: "hook",
                placed: "eye"
            })
        );
        assert_eq!(
            Mates::new([(ENDS, &Twice as &dyn MatingRule)]).err(),
            Some(MatingError::DuplicateKind {
                plugin: ENDS,
                kind: "end"
            })
        );
    }

    #[test]
    fn the_quarter_turn_lattice_admits_exactly_the_poses_a_lattice_pose_names() {
        let lattice = QuarterTurnLattice;
        for turn in QuarterTurn::ALL {
            assert!(lattice.admits(&Pose::from(LatticePose::new(40, -20, 3, turn))));
        }
        assert!(!lattice.admits(&Pose::new([0; 8], 1, 0)));
        assert!(!lattice.admits(&Pose::new([16, 1, 0, 0, 0, 0, 0, 0], 0, 0)));
        assert!(!lattice.admits(&Pose::new([8, 0, 0, 0, 0, 0, 0, 0], 0, 0)));
        assert!(!lattice.admits(&Pose::new([0; 8], 0, 64)));
    }
}
