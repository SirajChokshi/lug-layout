use std::collections::HashSet;

use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};

use super::BoxLdu;
use crate::model_volumes::{high_sixteenths, low_sixteenths};
use crate::turn::QuarterTurn;

const MODEL_FLOATS: usize = 5;
const PART_FLOATS: usize = 6;
const PER_LDU: f64 = SIXTEENTHS_PER_LDU as f64;

fn blocked_span(low: f64, high: f64, beside_plate: bool) -> (i32, i32) {
    let (low, high) = if beside_plate {
        (
            (low_sixteenths(low) / PER_LDU).floor(),
            (high_sixteenths(high) / PER_LDU).ceil(),
        )
    } else {
        (low.ceil(), high.floor())
    };
    (low as i32, high as i32)
}

pub fn footing(input: &[f64]) -> Option<Vec<BoxLdu>> {
    let (&top, mut rest) = input.split_first()?;
    if !top.is_finite() {
        return None;
    }
    let mut blocked = Vec::new();
    let mut seen = HashSet::new();
    while !rest.is_empty() {
        let (model, parts) = rest.split_at_checked(MODEL_FLOATS)?;
        let &[x, y_plates, z, rot, count] = model else {
            return None;
        };
        if !model.iter().all(|v| v.is_finite()) || count < 0.0 || count.fract() != 0.0 {
            return None;
        }
        if !(0.0..=3.0).contains(&rot) || rot.fract() != 0.0 {
            return None;
        }
        let turn = QuarterTurn::from_index(rot as u8)?;
        let cos = f64::from(turn.cos());
        let sin = f64::from(turn.sin());
        let y = y_plates * f64::from(PLATE_LDU);
        let (parts, next) = parts.split_at_checked((count as usize).checked_mul(PART_FLOATS)?)?;
        for &[min_x, min_y, min_z, max_x, _, max_z] in parts.as_chunks::<PART_FLOATS>().0 {
            if y + min_y > top {
                continue;
            }
            let ax = x + cos * min_x + sin * min_z;
            let az = z - sin * min_x + cos * min_z;
            let bx = x + cos * max_x + sin * max_z;
            let bz = z - sin * max_x + cos * max_z;
            let beside_plate = low_sixteenths(y + min_y) < top * PER_LDU;
            let (min_x, max_x) = blocked_span(ax.min(bx), ax.max(bx), beside_plate);
            let (min_z, max_z) = blocked_span(az.min(bz), az.max(bz), beside_plate);
            let block = BoxLdu {
                min_x,
                min_z,
                max_x,
                max_z,
            };
            if seen.insert((block.min_x, block.min_z, block.max_x, block.max_z)) {
                blocked.push(block);
            }
        }
        rest = next;
    }
    Some(blocked)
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
    fn turns_each_part_and_leaves_out_parts_above_the_fill() {
        let input = [
            12.0, 100.0, 1.0, 200.0, 1.0, 4.0, -40.0, -8.0, -20.0, 40.0, 0.0, 20.0, -40.0, 0.0,
            -20.0, 40.0, 4.0, 20.0, 40.0, 4.0, -10.0, 60.0, 8.0, 10.0, -40.0, 5.0, 20.0, 40.0,
            24.0, 60.0,
        ];
        assert_eq!(
            footing(&input),
            Some(vec![rect(80, 160, 120, 240), rect(90, 140, 110, 160)])
        );
    }

    #[test]
    fn keeps_a_round_brick_a_hair_over_its_stud_lines_to_its_own_studs_on_every_side() {
        let round_brick = [-20.0005, 0.0, -20.0005, 20.0005, 24.0, 20.0005];
        for at in [-100.0, 100.0] {
            let input = [&[0.0, at, 0.0, at, 0.0, 1.0][..], &round_brick].concat();
            let own = at as i32;
            assert_eq!(
                footing(&input),
                Some(vec![rect(own - 20, own - 20, own + 20, own + 20)])
            );
        }
    }

    #[test]
    fn a_turned_brick_poking_over_its_stud_lines_stops_a_flat_plate_but_no_baseplate_under_it() {
        let turned_brick = [-20.6, 0.0, -20.6, 20.6, 24.0, 20.6];
        for (plate_top, reach) in [(0.0, 20), (8.0, 21)] {
            let input = [&[plate_top, 0.0, 0.0, 0.0, 0.0, 1.0][..], &turned_brick].concat();
            assert_eq!(
                footing(&input),
                Some(vec![rect(-reach, -reach, reach, reach)])
            );
        }
    }

    #[test]
    fn refuses_incomplete_models() {
        assert_eq!(footing(&[12.0]), Some(vec![]));
        assert_eq!(footing(&[12.0, 0.0, 0.0]), None);
        assert_eq!(footing(&[12.0, 0.0, 0.0, 0.0, 0.0, 1.0]), None);
        assert_eq!(footing(&[12.0, 0.0, 0.0, 0.0, 4.0, 0.0]), None);
    }
}
