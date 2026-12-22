use std::collections::BTreeSet;

use brick_math::exact::Decimal;

pub const UNMEASURED: &str = "-";
pub const RIDER_SEPARATOR: char = ',';

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RailHead {
    Unread,
    Contact,
    Plain,
}

#[derive(Clone, Debug)]
pub struct EndRail {
    band: Option<(Decimal, Decimal)>,
    head: RailHead,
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
    pub fn read(inner: &str, outer: &str, head: RailHead, riders: &str) -> Option<EndRail> {
        let band = match (inner, outer) {
            (UNMEASURED, UNMEASURED) => None,
            (inner, outer) => Some((Decimal::parse(inner)?, Decimal::parse(outer)?)),
        };
        let riders = (riders != UNMEASURED)
            .then(|| riders.split(RIDER_SEPARATOR).map(str::to_owned).collect());
        Some(EndRail { band, head, riders })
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

fn head_of(rail: &EndRail) -> Option<&RailHead> {
    (rail.head != RailHead::Unread).then_some(&rail.head)
}

pub fn rail_meeting(first: &EndRail, second: &EndRail) -> RailMeeting {
    if first.band.is_none() || second.band.is_none() {
        return RailMeeting::Unknown;
    }
    let bands = compared(first.band.as_ref(), second.band.as_ref());
    let heads = compared(head_of(first), head_of(second));
    let riders = compared(first.riders.as_ref(), second.riders.as_ref());
    if riders == Compared::Unlike || heads == Compared::Unlike {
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

    fn rail(inner: &str, outer: &str, head: RailHead) -> EndRail {
        ridden(inner, outer, head, RIDERS)
    }

    fn ridden(inner: &str, outer: &str, head: RailHead, riders: &str) -> EndRail {
        EndRail::read(inner, outer, head, riders).unwrap()
    }

    #[test]
    fn ends_mix_when_their_wheelsets_or_head_kinds_differ_and_only_bands_differ_otherwise() {
        let narrow = rail("47.375", "53.625", RailHead::Contact);
        let same_band = rail("47.3750", "53.625", RailHead::Contact);
        let other_band = rail("46.75", "53.75", RailHead::Contact);
        let plain_head = rail("47.375", "53.625", RailHead::Plain);
        let more_riders = ridden("48", "52", RailHead::Contact, "wheel-b,wheel-c,wheel-a");
        let reordered = ridden("47.375", "53.625", RailHead::Contact, "wheel-b,wheel-a");

        assert_eq!(rail_meeting(&narrow, &same_band), RailMeeting::Same);
        assert_eq!(rail_meeting(&narrow, &reordered), RailMeeting::Same);
        assert_eq!(rail_meeting(&narrow, &other_band), RailMeeting::BandOnly);
        assert_eq!(rail_meeting(&narrow, &plain_head), RailMeeting::Mixed);
        assert_eq!(rail_meeting(&narrow, &more_riders), RailMeeting::Mixed);
    }

    #[test]
    fn an_unmeasured_rail_mixes_with_nothing_and_unmeasured_riders_mix_nothing() {
        let known = rail("46.9", "53.1", RailHead::Plain);
        let unread = rail(UNMEASURED, UNMEASURED, RailHead::Unread);
        let head_only = rail(UNMEASURED, UNMEASURED, RailHead::Plain);
        let contact_only = rail(UNMEASURED, UNMEASURED, RailHead::Contact);
        let unridden = ridden("48", "52", RailHead::Plain, UNMEASURED);

        assert_eq!(rail_meeting(&known, &unread), RailMeeting::Unknown);
        assert_eq!(rail_meeting(&known, &head_only), RailMeeting::Unknown);
        assert_eq!(rail_meeting(&known, &contact_only), RailMeeting::Unknown);
        assert_eq!(
            rail_meeting(&head_only, &contact_only),
            RailMeeting::Unknown
        );
        assert_eq!(rail_meeting(&known, &unridden), RailMeeting::BandOnly);
        assert!(EndRail::read(UNMEASURED, "53.1", RailHead::Plain, RIDERS).is_none());
        assert!(EndRail::read("x", "53.1", RailHead::Plain, RIDERS).is_none());
    }

    #[test]
    fn the_meeting_table_holds_every_ordered_pair() {
        let rails = [
            rail("47.375", "53.625", RailHead::Contact),
            rail("46.9", "53.1", RailHead::Plain),
            rail("46.75", "53.75", RailHead::Contact),
        ];
        let mut out = Vec::new();
        rail_meetings(&rails, &mut out);
        assert_eq!(out, [1, 2, 3, 2, 1, 2, 3, 2, 1]);
    }
}
