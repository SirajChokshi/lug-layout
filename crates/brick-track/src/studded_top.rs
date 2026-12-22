use brick_math::units::STUD_LDU;

use crate::clearance::{Clearance, ClearanceError, Placed, NO_OBSTACLE};

fn stud_centre(cell: i32) -> f64 {
    f64::from(cell * STUD_LDU + STUD_LDU / 2)
}

fn outline_contains(piece: Placed<'_>, x: f64, z: f64) -> bool {
    let points = piece.outline.points.as_chunks::<2>().0;
    let (x, z) = (x - piece.x, z - piece.z);
    let mut inside = false;
    let mut previous = points.last().copied().unwrap_or_default();
    for &[px, pz] in points {
        let [qx, qz] = previous;
        if (pz > z) != (qz > z) {
            let cross = (qx - px) * (z - pz) - (x - px) * (qz - pz);
            if (cross > 0.0) == (qz > pz) {
                inside = !inside;
            }
        }
        previous = [px, pz];
    }
    inside
}

pub fn rests_on_studded_top(
    piece: Placed<'_>,
    studs: &[[i32; 2]],
    studless_tops: &Clearance,
) -> Result<bool, ClearanceError> {
    if studless_tops.blocker(piece, [NO_OBSTACLE; 2])? != NO_OBSTACLE {
        return Ok(false);
    }
    Ok(studs
        .iter()
        .any(|&[cell_x, cell_z]| outline_contains(piece, stud_centre(cell_x), stud_centre(cell_z))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::polygon::{edge_normals, outline_box, Polygon};

    const STUD: f64 = STUD_LDU as f64;

    fn rests(outline: &[f64], studs: &[[i32; 2]], studless_tops: &Clearance) -> bool {
        let mut normals = Vec::new();
        edge_normals(outline, &mut normals);
        let bounds = outline_box(outline);
        let piece = Placed {
            outline: Polygon {
                points: outline,
                normals: &normals,
            },
            bounds: &bounds,
            x: 0.0,
            z: 0.0,
        };
        rests_on_studded_top(piece, studs, studless_tops).unwrap()
    }

    fn slanted_sleeper() -> [f64; 8] {
        [
            3.0,
            1.0,
            3.0 * STUD + 7.0,
            0.5 * STUD,
            3.0 * STUD + 4.0,
            1.5 * STUD + 3.0,
            0.5,
            STUD + 2.0,
        ]
    }

    #[test]
    fn a_piece_off_the_stud_grid_rests_on_a_stud_standing_under_it() {
        let sleeper = slanted_sleeper();
        assert!(rests(&sleeper, &[[1, 0]], &Clearance::default()));
        assert!(rests(&sleeper, &[[7, 7], [2, 0]], &Clearance::default()));
    }

    #[test]
    fn a_stud_beside_the_piece_or_no_stud_at_all_holds_nothing() {
        let sleeper = slanted_sleeper();
        assert!(!rests(&sleeper, &[[0, 1], [4, 0]], &Clearance::default()));
        assert!(!rests(&sleeper, &[], &Clearance::default()));
    }

    #[test]
    fn a_studless_top_under_the_piece_keeps_it_off_the_studs() {
        let sleeper = slanted_sleeper();
        let mut tile = Clearance::default();
        tile.add(&[
            2.0 * STUD,
            STUD,
            3.0 * STUD,
            STUD,
            3.0 * STUD,
            2.0 * STUD,
            2.0 * STUD,
            2.0 * STUD,
        ])
        .unwrap();
        assert!(!rests(&sleeper, &[[1, 0]], &tile));
        let mut beside = Clearance::default();
        beside
            .add(&[
                5.0 * STUD,
                0.0,
                6.0 * STUD,
                0.0,
                6.0 * STUD,
                STUD,
                5.0 * STUD,
                STUD,
            ])
            .unwrap();
        assert!(rests(&sleeper, &[[1, 0]], &beside));
    }
}
