use std::collections::HashSet;

use brick_math::units::PLATE_LDU;

use super::BoxLdu;
use crate::turn::QuarterTurn;

const MODEL_FLOATS: usize = 5;
const PART_FLOATS: usize = 6;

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
            let block = BoxLdu {
                min_x: ax.min(bx) as i32,
                min_z: az.min(bz) as i32,
                max_x: ax.max(bx) as i32,
                max_z: az.max(bz) as i32,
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
    fn refuses_incomplete_models() {
        assert_eq!(footing(&[12.0]), Some(vec![]));
        assert_eq!(footing(&[12.0, 0.0, 0.0]), None);
        assert_eq!(footing(&[12.0, 0.0, 0.0, 0.0, 0.0, 1.0]), None);
        assert_eq!(footing(&[12.0, 0.0, 0.0, 0.0, 4.0, 0.0]), None);
    }
}
