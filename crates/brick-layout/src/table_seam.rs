use crate::units::STUD_LDU;

const EDGE_FLOATS: usize = 4;
const SEAM_FLOATS: usize = 5;
const RECT_FLOATS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SeamOutline {
    pub curved: bool,
    pub crosses: bool,
}

pub fn curve_outline_crosses_seam(seam: &[f64], outlines: &[SeamOutline]) -> bool {
    let &[_, line, ..] = seam else {
        return false;
    };
    line % f64::from(STUD_LDU) == 0.0
        && outlines
            .iter()
            .any(|outline| outline.curved && outline.crosses)
}

pub fn rects_cross_seam(seam: &[f64], rects: &[f64]) -> bool {
    let &[axis, line, from, to, ..] = seam else {
        return false;
    };
    let along_x = axis == 0.0;
    let mut below = false;
    let mut above = false;
    for rect in rects.as_chunks::<RECT_FLOATS>().0 {
        let (along_min, across_min, along_max, across_max) = if along_x {
            (rect[0], rect[1], rect[2], rect[3])
        } else {
            (rect[1], rect[0], rect[3], rect[2])
        };
        let solid = along_min < along_max && across_min < across_max;
        let overlaps = along_min.max(from) < along_max.min(to);
        if !solid || !overlaps {
            continue;
        }
        if across_min < line {
            below = true;
        }
        if across_max > line {
            above = true;
        }
    }
    below && above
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

pub fn staged_rects_cross_seam(floats: &[f64], rect_count: usize) -> Option<bool> {
    let seam = floats.get(..EDGE_FLOATS)?;
    let start = SEAM_FLOATS;
    let end = start.checked_add(rect_count.checked_mul(RECT_FLOATS)?)?;
    Some(rects_cross_seam(seam, floats.get(start..end)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rect_straddling_a_seam_crosses_it_and_one_flush_with_it_does_not() {
        let seam = [0.0, 0.0, -100.0, 100.0, 0.0];
        assert!(rects_cross_seam(&seam, &[-20.0, -10.0, 20.0, 10.0]));
        assert!(!rects_cross_seam(&seam, &[-20.0, 0.0, 20.0, 10.0]));
        assert!(!rects_cross_seam(&seam, &[-20.0, -10.0, 20.0, 0.0]));
        assert!(!rects_cross_seam(&seam, &[100.0, -10.0, 120.0, 10.0]));
    }

    #[test]
    fn a_seam_along_z_is_crossed_only_by_a_rect_straddling_its_line_in_x() {
        let seam = [1.0, 0.0, -100.0, 100.0, 0.0];
        assert!(rects_cross_seam(&seam, &[-10.0, -20.0, 10.0, 20.0]));
        assert!(!rects_cross_seam(&seam, &[5.0, -20.0, 25.0, 20.0]));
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
    fn a_curved_outline_across_a_grid_seam_is_the_only_curve_crossing() {
        let on_grid = [0.0, 40.0, -100.0, 100.0];
        let off_grid = [0.0, 50.0, -100.0, 100.0];
        let curve = SeamOutline {
            curved: true,
            crosses: true,
        };
        let straight = SeamOutline {
            curved: false,
            crosses: true,
        };
        let clear_curve = SeamOutline {
            curved: true,
            crosses: false,
        };
        assert!(curve_outline_crosses_seam(&on_grid, &[straight, curve]));
        assert!(!curve_outline_crosses_seam(
            &on_grid,
            &[straight, clear_curve]
        ));
        assert!(!curve_outline_crosses_seam(&off_grid, &[curve]));
        assert!(!curve_outline_crosses_seam(&on_grid, &[]));
    }

    #[test]
    fn a_rect_with_no_area_stands_on_neither_side_of_a_seam() {
        let seam = [0.0, 0.0, -100.0, 100.0, 0.0];
        let flush_above_and_flat_below = [-20.0, 0.0, 20.0, 10.0, -20.0, -10.0, 20.0, -10.0];
        assert!(!rects_cross_seam(&seam, &flush_above_and_flat_below));
    }
}
