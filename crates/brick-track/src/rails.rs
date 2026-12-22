use brick_math::exact::Decimal;

pub const UNMEASURED: &str = "-";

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
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RailMeeting {
    Unknown = 0,
    Same = 1,
    Mixed = 2,
}

impl EndRail {
    pub fn read(inner: &str, outer: &str, head: RailHead) -> Option<EndRail> {
        let band = match (inner, outer) {
            (UNMEASURED, UNMEASURED) => None,
            (inner, outer) => Some((Decimal::parse(inner)?, Decimal::parse(outer)?)),
        };
        Some(EndRail { band, head })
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
    if bands == Compared::Unlike || heads == Compared::Unlike {
        RailMeeting::Mixed
    } else if bands == Compared::Alike {
        RailMeeting::Same
    } else {
        RailMeeting::Unknown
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

    fn rail(inner: &str, outer: &str, head: RailHead) -> EndRail {
        EndRail::read(inner, outer, head).unwrap()
    }

    #[test]
    fn ends_mix_when_their_measured_bands_or_head_kinds_differ() {
        let narrow = rail("47.375", "53.625", RailHead::Contact);
        let same_band = rail("47.3750", "53.625", RailHead::Contact);
        let other_band = rail("46.9", "53.1", RailHead::Contact);
        let plain_head = rail("47.375", "53.625", RailHead::Plain);

        assert_eq!(rail_meeting(&narrow, &same_band), RailMeeting::Same);
        assert_eq!(rail_meeting(&narrow, &other_band), RailMeeting::Mixed);
        assert_eq!(rail_meeting(&narrow, &plain_head), RailMeeting::Mixed);
    }

    #[test]
    fn an_unmeasured_rail_mixes_with_nothing_and_a_half_read_end_compares_what_it_has() {
        let known = rail("46.9", "53.1", RailHead::Plain);
        let unread = rail(UNMEASURED, UNMEASURED, RailHead::Unread);
        let head_only = rail(UNMEASURED, UNMEASURED, RailHead::Plain);
        let contact_only = rail(UNMEASURED, UNMEASURED, RailHead::Contact);

        assert_eq!(rail_meeting(&known, &unread), RailMeeting::Unknown);
        assert_eq!(rail_meeting(&known, &head_only), RailMeeting::Unknown);
        assert_eq!(rail_meeting(&known, &contact_only), RailMeeting::Unknown);
        assert_eq!(
            rail_meeting(&head_only, &contact_only),
            RailMeeting::Unknown
        );
        assert!(EndRail::read(UNMEASURED, "53.1", RailHead::Plain).is_none());
        assert!(EndRail::read("x", "53.1", RailHead::Plain).is_none());
    }

    #[test]
    fn the_meeting_table_holds_every_ordered_pair() {
        let rails = [
            rail("47.375", "53.625", RailHead::Contact),
            rail("46.9", "53.1", RailHead::Plain),
        ];
        let mut out = Vec::new();
        rail_meetings(&rails, &mut out);
        assert_eq!(out, [1, 2, 2, 1]);
    }
}
