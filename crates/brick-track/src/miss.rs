use brick_math::zeta16::{normalize_heading, rotate, subtract, Zeta16, HALF_TURN, ORDER};

const QUARTER_TURN: i64 = ORDER / 4;
const ALONG: usize = 0;
const ASIDE: usize = QUARTER_TURN as usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EndAt {
    pub position: Zeta16,
    pub heading: i64,
    pub plates: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndMiss {
    Higher(i64),
    Lower(i64),
    Turned(i64),
    Short(i64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FitMiss {
    pub aside: i64,
    pub along: i64,
    pub nearer: bool,
}

fn signed_turn(steps: i64) -> i64 {
    let turn = normalize_heading(steps);
    if turn > HALF_TURN {
        turn - ORDER
    } else {
        turn
    }
}

pub fn end_miss(end: &EndAt, open: &EndAt) -> Option<EndMiss> {
    let turned = signed_turn(open.heading - end.heading - HALF_TURN);
    if turned % QUARTER_TURN != 0 {
        return Some(EndMiss::Turned(turned.abs()));
    }
    if turned != 0 {
        return None;
    }
    let offset = rotate(&subtract(&open.position, &end.position), -end.heading);
    if offset[ALONG + 1..]
        .iter()
        .any(|&coefficient| coefficient != 0)
    {
        return None;
    }
    let along = offset[ALONG];
    let rise = open.plates - end.plates;
    match (along, rise) {
        (0, rise) if rise > 0 => Some(EndMiss::Higher(rise)),
        (0, rise) if rise < 0 => Some(EndMiss::Lower(-rise)),
        (along, 0) if along > 0 => Some(EndMiss::Short(along)),
        _ => None,
    }
}

pub fn fit_miss(
    (anchor, anchor_heading): (&Zeta16, i64),
    (entry, entry_heading): (&Zeta16, i64),
    straight: i64,
) -> Option<FitMiss> {
    if straight <= 0 || normalize_heading(entry_heading - anchor_heading - HALF_TURN) != 0 {
        return None;
    }
    let offset = rotate(&subtract(entry, anchor), -anchor_heading);
    let skew = offset
        .iter()
        .enumerate()
        .any(|(power, &coefficient)| power != ALONG && power != ASIDE && coefficient != 0);
    let along = offset[ALONG];
    if skew || along < 0 {
        return None;
    }
    let rest = along % straight;
    let nearer = rest <= straight - rest;
    let along = match (rest, nearer) {
        (0, _) => 0,
        (_, true) => rest,
        (_, false) => straight - rest,
    };
    let aside = offset[ASIDE];
    (aside != 0 || along != 0).then_some(FitMiss {
        aside,
        along,
        nearer,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::ZERO;

    const STRAIGHT_STUDS: i64 = 16;

    fn studs(x: i64, z: i64) -> Zeta16 {
        let mut at = ZERO;
        at[ALONG] = x;
        at[ASIDE] = z;
        at
    }

    fn end(x: i64, z: i64, heading: i64, plates: i64) -> EndAt {
        EndAt {
            position: studs(x, z),
            heading,
            plates,
        }
    }

    #[test]
    fn a_held_end_facing_a_laid_end_names_the_one_way_it_misses() {
        let held = end(0, 0, 0, 0);
        assert_eq!(
            end_miss(&held, &end(1, 0, HALF_TURN, 0)),
            Some(EndMiss::Short(1))
        );
        assert_eq!(
            end_miss(&held, &end(0, 0, HALF_TURN, 1)),
            Some(EndMiss::Higher(1))
        );
        assert_eq!(
            end_miss(&held, &end(0, 0, HALF_TURN, -2)),
            Some(EndMiss::Lower(2))
        );
        assert_eq!(
            end_miss(&held, &end(3, 0, HALF_TURN + 1, 0)),
            Some(EndMiss::Turned(1))
        );
        assert_eq!(end_miss(&held, &end(0, 0, HALF_TURN, 0)), None);
        assert_eq!(end_miss(&held, &end(1, 1, HALF_TURN, 0)), None);
        assert_eq!(end_miss(&held, &end(-1, 0, HALF_TURN, 0)), None);
        assert_eq!(end_miss(&held, &end(1, 0, HALF_TURN, 1)), None);
        assert_eq!(end_miss(&held, &end(1, 0, 0, 0)), None);
    }

    #[test]
    fn a_crossing_out_of_line_is_measured_in_the_run_s_own_frame() {
        let anchor = studs(0, 0);
        let entry = |x, z| (studs(x, z), HALF_TURN);
        let fit =
            |(at, heading): (Zeta16, i64)| fit_miss((&anchor, 0), (&at, heading), STRAIGHT_STUDS);
        assert_eq!(
            fit(entry(40, -5)),
            Some(FitMiss {
                aside: -5,
                along: 8,
                nearer: true
            })
        );
        assert_eq!(
            fit(entry(44, 3)),
            Some(FitMiss {
                aside: 3,
                along: 4,
                nearer: false
            })
        );
        assert_eq!(fit(entry(32, 0)), None);
        assert_eq!(fit(entry(-8, 0)), None);
        assert_eq!(fit((studs(40, 0), 0)), None);
    }
}
