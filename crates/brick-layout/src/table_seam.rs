const SEAM_FLOATS: usize = 5;

pub type FootprintRect = [f64; 4];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seam {
    along_x: bool,
    line: f64,
    from: f64,
    to: f64,
}

impl Seam {
    pub fn of_edge([axis, line, from, to]: [f64; 4]) -> Self {
        Self {
            along_x: axis == 0.0,
            line,
            from,
            to,
        }
    }

    pub fn is_crossed_by(&self, rects: &[FootprintRect], slack: f64) -> bool {
        let mut below = false;
        let mut above = false;
        for rect in rects {
            let (along_min, across_min, along_max, across_max) = if self.along_x {
                (rect[0], rect[1], rect[2], rect[3])
            } else {
                (rect[1], rect[0], rect[3], rect[2])
            };
            let solid = along_min < along_max && across_min < across_max;
            let overlaps = along_min.max(self.from) < along_max.min(self.to);
            if !solid || !overlaps {
                continue;
            }
            if across_min < self.line - slack {
                below = true;
            }
            if across_max > self.line + slack {
                above = true;
            }
        }
        below && above
    }
}

pub fn seams_crossed<'a>(
    seams: &'a [Seam],
    rects: &'a [FootprintRect],
    slack: f64,
) -> impl Iterator<Item = usize> + 'a {
    seams
        .iter()
        .enumerate()
        .filter(move |(_, seam)| seam.is_crossed_by(rects, slack))
        .map(|(index, _)| index)
}

pub fn crosses_after_move(
    seams: &[Seam],
    rects: &[FootprintRect],
    slack: f64,
    axis: f64,
    step: f64,
) -> bool {
    let along_x = axis == 0.0;
    seams
        .iter()
        .filter(|seam| seam.along_x == along_x)
        .any(|seam| {
            Seam {
                line: seam.line - step,
                ..*seam
            }
            .is_crossed_by(rects, slack)
        })
}

fn nan_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

fn nan_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

pub fn bounds_meet_seam(seams: &[f64], bounds: [f64; 4]) -> bool {
    let [min_x, min_z, max_x, max_z] = bounds;
    seams.as_chunks::<SEAM_FLOATS>().0.iter().any(|seam| {
        let along_x = seam[0] == 0.0;
        let line = seam[1];
        let from = nan_max(seam[2], if along_x { min_x } else { min_z });
        let to = nan_min(seam[3], if along_x { max_x } else { max_z });
        let across_min = if along_x { min_z } else { min_x };
        let across_max = if along_x { max_z } else { max_x };
        from < to && across_min < line && line < across_max
    })
}

pub fn staged_bounds_meet_seam(floats: &[f64], seam_count: usize) -> Option<bool> {
    let &[min_x, min_z, max_x, max_z, ..] = floats else {
        return None;
    };
    let end = 4usize.checked_add(seam_count.checked_mul(SEAM_FLOATS)?)?;
    Some(bounds_meet_seam(
        floats.get(4..end)?,
        [min_x, min_z, max_x, max_z],
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NO_SLACK: f64 = 0.0;
    const ALONG_X: Seam = Seam {
        along_x: true,
        line: 0.0,
        from: -100.0,
        to: 100.0,
    };

    #[test]
    fn a_rect_straddling_a_seam_crosses_it_and_one_flush_with_it_does_not() {
        assert!(ALONG_X.is_crossed_by(&[[-20.0, -10.0, 20.0, 10.0]], NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&[[-20.0, 0.0, 20.0, 10.0]], NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&[[-20.0, -10.0, 20.0, 0.0]], NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&[[100.0, -10.0, 120.0, 10.0]], NO_SLACK));
    }

    #[test]
    fn a_seam_along_z_is_crossed_only_by_a_rect_straddling_its_line_in_x() {
        let seam = Seam::of_edge([1.0, 0.0, -100.0, 100.0]);
        assert!(seam.is_crossed_by(&[[-10.0, -20.0, 10.0, 20.0]], NO_SLACK));
        assert!(!seam.is_crossed_by(&[[5.0, -20.0, 25.0, 20.0]], NO_SLACK));
    }

    #[test]
    fn bounds_meet_a_seam_only_when_they_straddle_its_span() {
        let seams = [0.0, 0.0, -100.0, 100.0, 0.0];
        assert!(bounds_meet_seam(&seams, [-20.0, -10.0, 20.0, 10.0]));
        assert!(!bounds_meet_seam(&seams, [-20.0, 0.0, 20.0, 10.0]));
        assert!(!bounds_meet_seam(&seams, [100.0, -10.0, 120.0, 10.0]));
        let along_z = [1.0, 0.0, -100.0, 100.0, 0.0];
        assert!(bounds_meet_seam(&along_z, [-10.0, -20.0, 10.0, 20.0]));
    }

    #[test]
    fn a_rect_with_no_area_stands_on_neither_side_of_a_seam() {
        let flush_above_and_flat_below = [[-20.0, 0.0, 20.0, 10.0], [-20.0, -10.0, 20.0, -10.0]];
        assert!(!ALONG_X.is_crossed_by(&flush_above_and_flat_below, NO_SLACK));
    }

    #[test]
    fn a_rect_reaching_past_a_seam_by_no_more_than_the_slack_stays_on_its_side() {
        let reaching = [[-20.0, -40.0, 20.0, 8.0]];
        assert!(ALONG_X.is_crossed_by(&reaching, NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&reaching, 8.0));
        assert!(ALONG_X.is_crossed_by(&reaching, 7.0));
    }

    #[test]
    fn rects_on_both_sides_of_a_seam_cross_it_together() {
        let sides = [[-60.0, -40.0, -20.0, -20.0], [20.0, 20.0, 60.0, 40.0]];
        assert!(ALONG_X.is_crossed_by(&sides, NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&sides[..1], NO_SLACK));
        assert!(!ALONG_X.is_crossed_by(&sides[1..], NO_SLACK));
    }

    #[test]
    fn every_crossed_seam_is_named_by_its_place_in_the_list() {
        let seams = [
            [0.0, 0.0, -100.0, 100.0],
            [0.0, 0.0, 100.0, 300.0],
            [1.0, 0.0, -100.0, 100.0],
            [1.0, 80.0, -100.0, 100.0],
        ]
        .map(Seam::of_edge);
        let crossed = |rect: FootprintRect| -> Vec<usize> {
            seams_crossed(&seams, &[rect], NO_SLACK).collect()
        };
        assert_eq!(crossed([-20.0, -20.0, 20.0, 20.0]), [0, 2]);
        assert_eq!(crossed([60.0, -20.0, 120.0, 20.0]), [0, 1, 3]);
        assert_eq!(crossed([10.0, 10.0, 60.0, 60.0]), []);
    }

    #[test]
    fn a_move_is_judged_only_against_seams_along_its_axis() {
        let seams = [[0.0, 0.0, -100.0, 100.0], [1.0, 0.0, -100.0, 100.0]].map(Seam::of_edge);
        let rects = [[-20.0, -10.0, 20.0, 30.0]];
        let crosses =
            |axis: f64, step: f64| crosses_after_move(&seams, &rects, NO_SLACK, axis, step);
        assert!(crosses(0.0, 0.0));
        assert!(!crosses(0.0, 10.0));
        assert!(crosses(0.0, -20.0));
        assert!(!crosses(0.0, -30.0));
        assert!(crosses(1.0, 10.0));
        assert!(!crosses(1.0, 20.0));
    }
}
