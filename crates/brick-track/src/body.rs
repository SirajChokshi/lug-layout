use crate::polygon::{plane_hypot, MIN_POLYGON_POINTS};

fn convex_contains(outline: &[f64], x: f64, z: f64) -> bool {
    let points = outline.as_chunks::<2>().0;
    let mut left = false;
    let mut right = false;
    for (&[ax, az], &[bx, bz]) in points.iter().zip(points.iter().cycle().skip(1)) {
        let cross = (bx - ax) * (z - az) - (bz - az) * (x - ax);
        left |= cross > 0.0;
        right |= cross < 0.0;
    }
    points.len() >= MIN_POLYGON_POINTS && !(left && right)
}

pub struct Body<'a> {
    points: &'a [f64],
    lengths: &'a [u32],
}

impl<'a> Body<'a> {
    pub fn new(points: &'a [f64], lengths: &'a [u32]) -> Option<Body<'a>> {
        let mut total = 0usize;
        for &length in lengths {
            if !length.is_multiple_of(2) {
                return None;
            }
            total = total.checked_add(length as usize)?;
        }
        (total == points.len()).then_some(Body { points, lengths })
    }

    pub fn covers(&self, x: f64, z: f64) -> bool {
        let mut rest = self.points;
        self.lengths.iter().any(|&length| {
            let (outline, after) = rest.split_at(length as usize);
            rest = after;
            convex_contains(outline, x, z)
        })
    }

    pub fn radius_around(&self, x: f64, z: f64) -> f64 {
        self.points
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[px, pz]| plane_hypot(px - x, pz - z))
            .fold(0.0, f64::max)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POINTS: [f64; 14] = [
        0.0, 0.0, 20.0, 0.0, 20.0, 20.0, 0.0, 20.0, 40.0, 0.0, 60.0, 0.0, 40.0, 20.0,
    ];

    #[test]
    fn a_body_covers_its_outlines_and_nothing_between_them() {
        let body = Body::new(&POINTS, &[8, 6]).unwrap();
        assert!(body.covers(10.0, 10.0));
        assert!(body.covers(45.0, 5.0));
        assert!(!body.covers(30.0, 10.0));
        assert!(!body.covers(58.0, 18.0));
        assert_eq!(body.radius_around(20.0, 0.0), 40.0);
    }

    #[test]
    fn a_body_whose_lengths_miss_its_points_is_refused() {
        assert!(Body::new(&POINTS, &[8]).is_none());
        assert!(Body::new(&POINTS, &[7, 7]).is_none());
    }
}
