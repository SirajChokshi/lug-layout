pub const SIXTEENTHS_PER_LDU: i32 = brick_math::units::SIXTEENTHS_PER_LDU;
pub const STUD_LDU: i32 = brick_math::units::STUD_LDU;
pub const PLATE_LDU: i32 = brick_math::units::PLATE_LDU;
pub const BRICK_LDU: i32 = brick_math::units::BRICK_LDU;
pub const CHUNK_LDU: i32 = brick_math::units::CHUNK_LDU;
pub const STUD_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
pub const PLATE_SIXTEENTHS: i32 = PLATE_LDU * SIXTEENTHS_PER_LDU;

pub const REACH_SIXTEENTHS: i32 = 1 << 30;

pub const fn sixteenths(ldu: i32) -> i32 {
    ldu * SIXTEENTHS_PER_LDU
}

pub fn sixteenths_within_reach(units: i32, sixteenths_per_unit: i32) -> Option<i32> {
    units
        .checked_mul(sixteenths_per_unit)
        .filter(|along| along.unsigned_abs() <= REACH_SIXTEENTHS.unsigned_abs())
}

pub const fn stud_phase(sixteenths_along: i32) -> i32 {
    sixteenths_along.rem_euclid(STUD_SIXTEENTHS)
}

pub const fn stud_cell(sixteenths_along: i32) -> i32 {
    sixteenths_along.div_euclid(STUD_SIXTEENTHS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_every_coordinate_into_a_stud_cell_and_a_phase_inside_it() {
        for along in -3 * STUD_SIXTEENTHS..3 * STUD_SIXTEENTHS {
            let phase = stud_phase(along);
            assert!((0..STUD_SIXTEENTHS).contains(&phase));
            assert_eq!(stud_cell(along) * STUD_SIXTEENTHS + phase, along);
        }
    }

    #[test]
    fn converts_to_sixteenths_only_within_reach_and_never_wraps() {
        let reach_ldu = REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU;
        let reach_plates = REACH_SIXTEENTHS / PLATE_SIXTEENTHS;
        assert_eq!(
            sixteenths_within_reach(reach_ldu, SIXTEENTHS_PER_LDU),
            Some(REACH_SIXTEENTHS)
        );
        assert_eq!(
            sixteenths_within_reach(-reach_ldu, SIXTEENTHS_PER_LDU),
            Some(-REACH_SIXTEENTHS)
        );
        assert_eq!(
            sixteenths_within_reach(reach_ldu + 1, SIXTEENTHS_PER_LDU),
            None
        );
        assert_eq!(
            sixteenths_within_reach(134_217_740, SIXTEENTHS_PER_LDU),
            None
        );
        assert_eq!(sixteenths_within_reach(i32::MIN, SIXTEENTHS_PER_LDU), None);
        assert_eq!(
            sixteenths_within_reach(reach_plates, PLATE_SIXTEENTHS),
            Some(REACH_SIXTEENTHS)
        );
        assert_eq!(
            sixteenths_within_reach(reach_plates + 1, PLATE_SIXTEENTHS),
            None
        );
    }

    #[test]
    fn measures_the_canonical_units_in_sixteenths() {
        assert_eq!(sixteenths(STUD_LDU), STUD_SIXTEENTHS);
        assert_eq!(sixteenths(PLATE_LDU), PLATE_SIXTEENTHS);
        assert_eq!(BRICK_LDU, 3 * PLATE_LDU);
        assert_eq!(CHUNK_LDU, 32 * STUD_LDU);
    }
}
