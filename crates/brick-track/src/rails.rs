use std::collections::BTreeSet;

use brick_math::exact::Decimal;

pub const UNMEASURED: &str = "-";
pub const RIDER_SEPARATOR: char = ',';

#[derive(Clone, Debug)]
pub struct EndRail {
    band: Option<(Decimal, Decimal)>,
    riders: Option<BTreeSet<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RailMeeting {
    Unknown = 0,
    Same = 1,
    Mixed = 2,
    BandOnly = 3,
}

impl EndRail {
    pub fn read(inner: &str, outer: &str, riders: &str) -> Option<EndRail> {
        let band = match (inner, outer) {
            (UNMEASURED, UNMEASURED) => None,
            (inner, outer) => Some((Decimal::parse(inner)?, Decimal::parse(outer)?)),
        };
        let riders = (riders != UNMEASURED)
            .then(|| riders.split(RIDER_SEPARATOR).map(str::to_owned).collect());
        Some(EndRail { band, riders })
    }
}

#[derive(PartialEq, Eq)]
enum Compared {
    Unread,
    Alike,
    Unlike,
}

fn compared<T: PartialEq>(first: Option<&T>, second: Option<&T>) -> Compared {
    match (first, second) {
        (Some(first), Some(second)) if first == second => Compared::Alike,
        (Some(_), Some(_)) => Compared::Unlike,
        _ => Compared::Unread,
    }
}

pub fn rail_meeting(first: &EndRail, second: &EndRail) -> RailMeeting {
    if first.band.is_none() || second.band.is_none() {
        return RailMeeting::Unknown;
    }
    let bands = compared(first.band.as_ref(), second.band.as_ref());
    let riders = compared(first.riders.as_ref(), second.riders.as_ref());
    if riders == Compared::Unlike {
        RailMeeting::Mixed
    } else if bands == Compared::Unlike {
        RailMeeting::BandOnly
    } else {
        RailMeeting::Same
    }
}

pub fn rail_meetings(rails: &[EndRail], out: &mut Vec<u32>) {
    out.clear();
    for first in rails {
        for second in rails {
            out.push(rail_meeting(first, second) as u32);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RIDERS: &str = "wheel-a,wheel-b";

    fn rail(inner: &str, outer: &str) -> EndRail {
        ridden(inner, outer, RIDERS)
    }

    fn ridden(inner: &str, outer: &str, riders: &str) -> EndRail {
        EndRail::read(inner, outer, riders).unwrap()
    }

    #[test]
    fn ends_mix_only_when_their_wheelsets_differ() {
        let narrow = rail("47.375", "53.625");
        let same_band = rail("47.3750", "53.625");
        let other_band = rail("46.9", "53.1");
        let more_riders = ridden("48", "52", "wheel-b,wheel-c,wheel-a");
        let reordered = ridden("47.375", "53.625", "wheel-b,wheel-a");

        assert_eq!(rail_meeting(&narrow, &same_band), RailMeeting::Same);
        assert_eq!(rail_meeting(&narrow, &reordered), RailMeeting::Same);
        assert_eq!(rail_meeting(&narrow, &other_band), RailMeeting::BandOnly);
        assert_eq!(rail_meeting(&narrow, &more_riders), RailMeeting::Mixed);
    }

    #[test]
    fn an_unmeasured_rail_mixes_with_nothing_and_unmeasured_riders_mix_nothing() {
        let known = rail("46.9", "53.1");
        let unread = rail(UNMEASURED, UNMEASURED);
        let unridden = ridden("48", "52", UNMEASURED);

        assert_eq!(rail_meeting(&known, &unread), RailMeeting::Unknown);
        assert_eq!(rail_meeting(&known, &unridden), RailMeeting::BandOnly);
        assert!(EndRail::read(UNMEASURED, "53.1", RIDERS).is_none());
        assert!(EndRail::read("x", "53.1", RIDERS).is_none());
    }

    #[test]
    fn the_meeting_table_holds_every_ordered_pair() {
        let rails = [
            rail("47.375", "53.625"),
            ridden("48", "52", "wheel-c"),
            rail("46.75", "53.75"),
        ];
        let mut out = Vec::new();
        rail_meetings(&rails, &mut out);
        assert_eq!(out, [1, 2, 3, 2, 1, 2, 3, 2, 1]);
    }
}
