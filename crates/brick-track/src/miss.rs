use brick_math::zeta16::{add, normalize_heading, rotate, subtract, HALF_TURN, ORDER};

use crate::wide::Position;

const QUARTER_TURN: i64 = ORDER / 4;
const QUARTER_TURNS: i64 = 4;
const ALONG: usize = 0;
const ASIDE: usize = QUARTER_TURN as usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelAt {
    pub x: i64,
    pub z: i64,
    pub plates: i64,
    pub rot: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EndFit {
    pub along: i64,
    pub aside: i64,
    pub skewed: bool,
    pub rise: i64,
    pub turn: i64,
    pub quarter: i64,
    pub fit: Option<ModelAt>,
}

fn model_heading(rot: i64) -> i64 {
    normalize_heading(-rot * QUARTER_TURN)
}

fn on_axes(offset: &Position) -> bool {
    offset
        .iter()
        .enumerate()
        .all(|(power, &coefficient)| power == ALONG || power == ASIDE || coefficient == 0)
}

fn placed(model: &ModelAt, local: &EndAt) -> EndAt {
    let heading = model_heading(model.rot);
    let mut origin: Position = [0; 8];
    origin[ALONG] = i128::from(model.x);
    origin[ASIDE] = i128::from(model.z);
    EndAt {
        position: add(&origin, &rotate(&local.position, heading)),
        heading: normalize_heading(heading + local.heading),
        plates: model.plates + local.plates,
    }
}

fn fitting_model(local: &EndAt, open: &EndAt) -> Option<ModelAt> {
    let heading = normalize_heading(open.heading + HALF_TURN - local.heading);
    if heading % QUARTER_TURN != 0 {
        return None;
    }
    let origin = subtract(&open.position, &rotate(&local.position, heading));
    if !on_axes(&origin) {
        return None;
    }
    Some(ModelAt {
        x: i64::try_from(origin[ALONG]).ok()?,
        z: i64::try_from(origin[ASIDE]).ok()?,
        plates: open.plates - local.plates,
        rot: ((QUARTER_TURNS - heading / QUARTER_TURN) % QUARTER_TURNS),
    })
}

pub fn end_fit(model: &ModelAt, local: &EndAt, open: &EndAt) -> Option<EndFit> {
    let held = placed(model, local);
    let offset = rotate(&subtract(&open.position, &held.position), -held.heading);
    let skewed = !on_axes(&offset);
    let along = i64::try_from(offset[ALONG]).ok()?;
    let aside = i64::try_from(offset[ASIDE]).ok()?;
    let turned = signed_turn(open.heading - held.heading - HALF_TURN);
    let quarter = if turned >= 0 {
        (turned + QUARTER_TURN / 2) / QUARTER_TURN
    } else {
        (turned - QUARTER_TURN / 2) / QUARTER_TURN
    };
    let turn = turned - quarter * QUARTER_TURN;
    let rise = open.plates - held.plates;
    if along == 0 && aside == 0 && !skewed && rise == 0 && turned == 0 {
        return None;
    }
    Some(EndFit {
        along: if skewed { 0 } else { along },
        aside: if skewed { 0 } else { aside },
        skewed,
        rise,
        turn,
        quarter,
        fit: fitting_model(local, open),
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EndAt {
    pub position: Position,
    pub heading: i64,
    pub plates: i64,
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

    const ORIGIN: ModelAt = ModelAt {
        x: 0,
        z: 0,
        plates: 0,
        rot: 0,
    };

    fn offsets(found: Option<EndFit>) -> Option<(i64, i64, i64, i64, i64)> {
        found.map(|f| (f.along, f.aside, f.rise, f.turn, f.quarter))
    }

    #[test]
    fn a_held_end_facing_a_laid_end_names_every_way_it_misses() {
        let held = end(0, 0, 0, 0);
        let miss = |open: EndAt| offsets(end_fit(&ORIGIN, &held, &open));
        assert_eq!(miss(end(1, 0, HALF_TURN, 0)), Some((1, 0, 0, 0, 0)));
        assert_eq!(miss(end(0, 0, HALF_TURN, 1)), Some((0, 0, 1, 0, 0)));
        assert_eq!(miss(end(0, 0, HALF_TURN, -2)), Some((0, 0, -2, 0, 0)));
        assert_eq!(miss(end(3, 0, HALF_TURN + 1, 0)), Some((3, 0, 0, 1, 0)));
        assert_eq!(miss(end(0, 0, HALF_TURN, 0)), None);
        assert_eq!(miss(end(1, 1, HALF_TURN, 0)), Some((1, 1, 0, 0, 0)));
        assert_eq!(miss(end(-1, 0, HALF_TURN, 0)), Some((-1, 0, 0, 0, 0)));
        assert_eq!(miss(end(1, 0, HALF_TURN, 1)), Some((1, 0, 1, 0, 0)));
        assert_eq!(miss(end(1, 0, 0, 0)), Some((1, 0, 0, 0, 2)));
    }

    #[test]
    fn a_held_model_end_reports_every_offset_and_its_exact_fit() {
        let local = end(-16, 0, HALF_TURN, 3);
        let model = ModelAt {
            x: 1,
            z: 2,
            plates: 0,
            rot: 0,
        };
        let open = end(-16, 0, 0, 4);
        let found = end_fit(&model, &local, &open);
        assert_eq!(
            found,
            Some(EndFit {
                along: 1,
                aside: 2,
                skewed: false,
                rise: 1,
                turn: 0,
                quarter: 0,
                fit: Some(ModelAt {
                    x: 0,
                    z: 0,
                    plates: 1,
                    rot: 0,
                }),
            })
        );
    }

    #[test]
    fn a_fit_turns_the_model_and_an_angled_end_has_none() {
        let local = end(-16, 0, HALF_TURN, 0);
        let model = ModelAt {
            x: 0,
            z: 0,
            plates: 0,
            rot: 0,
        };
        let quartered = end_fit(&model, &local, &end(0, -16, QUARTER_TURN, 0));
        assert_eq!(
            quartered.and_then(|m| m.fit),
            Some(ModelAt {
                x: 0,
                z: 0,
                plates: 0,
                rot: 3,
            })
        );
        let angled = end_fit(&model, &local, &end(-16, 0, 1, 0));
        assert_eq!(angled.map(|m| (m.turn, m.fit)), Some((1, None)));
        assert_eq!(end_fit(&model, &local, &end(-16, 0, 0, 0)), None);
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
            offsets(end_fit(&ORIGIN, &held, &end(far + 1, -far, HALF_TURN, 0))),
            Some((1, 0, 0, 0, 0))
        );
        assert_eq!(
            offsets(end_fit(&ORIGIN, &held, &end(far, -far, HALF_TURN, 2))),
            Some((0, 0, 2, 0, 0))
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
            end_fit(&ORIGIN, &held, &end(i128::from(i64::MAX), 0, HALF_TURN, 0)),
            None
        );
    }
}
