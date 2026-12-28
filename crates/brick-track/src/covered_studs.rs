use brick_layout::tiling::{BoxLdu, TilingPlate};
use brick_math::units::STUD_LDU;

use crate::polygon::{edge_normals, outline_box, polygons_overlap, Polygon, MIN_POLYGON_POINTS};

pub fn covered_studs(
    input: &[f64],
    regions: &[BoxLdu],
    plates: &[TilingPlate],
) -> Option<Vec<BoxLdu>> {
    let (&top, mut rest) = input.split_first()?;
    if !top.is_finite() {
        return None;
    }
    let longest = plates
        .iter()
        .map(|p| p.size.width.max(p.size.depth))
        .max()
        .unwrap_or(0);
    let reach = i32::try_from(longest.saturating_add(1))
        .unwrap_or(i32::MAX)
        .saturating_mul(STUD_LDU);
    let Some(&first) = regions.first() else {
        return Some(Vec::new());
    };
    let all = regions.iter().fold(first, |a, r| BoxLdu {
        min_x: a.min_x.min(r.min_x),
        min_z: a.min_z.min(r.min_z),
        max_x: a.max_x.max(r.max_x),
        max_z: a.max_z.max(r.max_z),
    });
    let within = BoxLdu {
        min_x: all.min_x.saturating_sub(reach),
        min_z: all.min_z.saturating_sub(reach),
        max_x: all.max_x.saturating_add(reach),
        max_z: all.max_z.saturating_add(reach),
    };
    let cell = f64::from(STUD_LDU);
    let square = [0.0, 0.0, cell, 0.0, cell, cell, 0.0, cell];
    let mut square_normals = Vec::new();
    edge_normals(&square, &mut square_normals);
    let stud = Polygon {
        points: &square,
        normals: &square_normals,
    };
    let mut normals = Vec::new();
    let mut covered = Vec::new();
    while !rest.is_empty() {
        let (&[bottom, points], outline) = rest.split_first_chunk::<2>()?;
        if !bottom.is_finite() || points < 0.0 || points.fract() != 0.0 {
            return None;
        }
        let (points, next) = outline.split_at_checked((points as usize).checked_mul(2)?)?;
        rest = next;
        if !points.iter().all(|v| v.is_finite()) {
            return None;
        }
        if bottom >= top || points.len() < 2 * MIN_POLYGON_POINTS {
            continue;
        }
        normals.clear();
        edge_normals(points, &mut normals);
        let shape = Polygon {
            points,
            normals: &normals,
        };
        let [min_x, min_z, max_x, max_z] = outline_box(points);
        let span = |low: f64, high: f64, from: i32, to: i32| {
            let first = (low.max(f64::from(from)) / cell).floor() as i32;
            let end = (high.min(f64::from(to)) / cell).ceil() as i32;
            first..end
        };
        let columns = span(min_x, max_x, within.min_x, within.max_x);
        for row in span(min_z, max_z, within.min_z, within.max_z) {
            let z = row * STUD_LDU;
            let mut column = columns.start;
            while column < columns.end {
                let start = column;
                while column < columns.end
                    && polygons_overlap(
                        stud,
                        f64::from(column * STUD_LDU),
                        f64::from(z),
                        shape,
                        0.0,
                        0.0,
                    )
                {
                    column += 1;
                }
                if column > start {
                    covered.push(BoxLdu {
                        min_x: start * STUD_LDU,
                        min_z: z,
                        max_x: column * STUD_LDU,
                        max_z: z + STUD_LDU,
                    });
                }
                column += 1;
            }
        }
    }
    Some(covered)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(min_x: i32, min_z: i32, max_x: i32, max_z: i32) -> BoxLdu {
        BoxLdu {
            min_x,
            min_z,
            max_x,
            max_z,
        }
    }

    #[test]
    fn covers_every_stud_an_outline_beside_the_plate_reaches_into_and_none_under_it() {
        let triangle = [0.0, 3.0, 0.0, 0.0, 40.0004, 0.0, 0.0, 40.0];
        let cells = |top: f64| {
            covered_studs(
                &[&[top][..], &triangle].concat(),
                &[rect(0, 0, 80, 80)],
                &[],
            )
        };
        assert_eq!(
            cells(8.0),
            Some(vec![rect(0, 0, 60, 20), rect(0, 20, 40, 40)])
        );
        assert_eq!(cells(0.0), Some(vec![]));
    }
}
