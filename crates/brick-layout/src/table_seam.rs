const EDGE_FLOATS: usize = 4;
const SEAM_FLOATS: usize = 5;
const RECT_FLOATS: usize = 4;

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
    fn a_rect_with_no_area_stands_on_neither_side_of_a_seam() {
        let seam = [0.0, 0.0, -100.0, 100.0, 0.0];
        let flush_above_and_flat_below = [-20.0, 0.0, 20.0, 10.0, -20.0, -10.0, 20.0, -10.0];
        assert!(!rects_cross_seam(&seam, &flush_above_and_flat_below));
    }
}
