use brick_math::zeta16::{normalize_heading, rotate, subtract, HALF_TURN, ORDER};

use crate::wide::Position;

const QUARTER_TURN: i64 = ORDER / 4;
const ALONG: usize = 0;
const ASIDE: usize = QUARTER_TURN as usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EndAt {
    pub position: Position,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EndGap {
    pub along: i64,
    pub aside: i64,
    pub plates: i64,
}

impl EndGap {
    pub fn nearer_than(self, other: EndGap) -> bool {
        let plan = |gap: EndGap| i128::from(gap.along).pow(2) + i128::from(gap.aside).pow(2);
        (plan(self), self.plates.abs()) < (plan(other), other.plates.abs())
    }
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
    let along = i64::try_from(offset[ALONG]).ok()?;
    let rise = open.plates - end.plates;
    match (along, rise) {
        (0, rise) if rise > 0 => Some(EndMiss::Higher(rise)),
        (0, rise) if rise < 0 => Some(EndMiss::Lower(-rise)),
        (along, 0) if along > 0 => Some(EndMiss::Short(along)),
        _ => None,
    }
}

pub fn end_gap(end: &EndAt, open: &EndAt) -> Option<EndGap> {
    if normalize_heading(open.heading - end.heading - HALF_TURN) != 0 {
        return None;
    }
    let offset = rotate(&subtract(&open.position, &end.position), -end.heading);
    if offset
        .iter()
        .enumerate()
        .any(|(power, &coefficient)| power != ALONG && power != ASIDE && coefficient != 0)
    {
        return None;
    }
    Some(EndGap {
        along: i64::try_from(offset[ALONG]).ok()?,
        aside: i64::try_from(offset[ASIDE]).ok()?,
        plates: open.plates - end.plates,
    })
}

pub fn fit_miss(
    (anchor, anchor_heading): (&Position, i64),
    (entry, entry_heading): (&Position, i64),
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
    let (Ok(along), Ok(aside)) = (i64::try_from(offset[ALONG]), i64::try_from(offset[ASIDE]))
    else {
        return None;
    };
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
    (aside != 0 || along != 0).then_some(FitMiss {
        aside,
        along,
        nearer,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const STRAIGHT_STUDS: i64 = 16;

    fn studs(x: i128, z: i128) -> Position {
        let mut at = [0; 8];
        at[ALONG] = x;
        at[ASIDE] = z;
        at
    }

    fn end(x: i128, z: i128, heading: i64, plates: i64) -> EndAt {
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
            |(at, heading): (Position, i64)| fit_miss((&anchor, 0), (&at, heading), STRAIGHT_STUDS);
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

    #[test]
    fn ends_and_runs_past_the_int64_coefficients_miss_by_the_same_measures() {
        let far = i128::from(i64::MAX) + 9;
        let held = end(far, -far, 0, 0);
        let anchor = studs(far, -far);

        assert_eq!(
            end_miss(&held, &end(far + 1, -far, HALF_TURN, 0)),
            Some(EndMiss::Short(1))
        );
        assert_eq!(
            end_miss(&held, &end(far, -far, HALF_TURN, 2)),
            Some(EndMiss::Higher(2))
        );
        assert_eq!(
            fit_miss(
                (&anchor, 0),
                (&studs(far + 40, -far - 5), HALF_TURN),
                STRAIGHT_STUDS
            ),
            Some(FitMiss {
                aside: -5,
                along: 8,
                nearer: true
            })
        );
    }

    #[test]
    fn ends_a_whole_int64_apart_are_no_near_miss() {
        let held = end(-i128::from(i64::MAX), 0, 0, 0);

        assert_eq!(
            end_miss(&held, &end(i128::from(i64::MAX), 0, HALF_TURN, 0)),
            None
        );
    }
}
