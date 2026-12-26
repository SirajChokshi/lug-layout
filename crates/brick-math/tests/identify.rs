use brick_math::identify::{
    decimal_sixteenths, identified, sixteenths, IDENTIFY_TEN_THOUSANDTHS, TEN_THOUSANDTHS_PER_LDU,
};

const PER_LDU: i128 = 16;
const MOST_PLACES: u32 = 5;

fn sixteenth_within_the_limit(units: i128, per_ldu: i128) -> Option<i64> {
    let around = units * PER_LDU / per_ldu;
    (around - 2..=around + 2)
        .find(|steps| {
            let apart = (units * PER_LDU - steps * per_ldu).abs();
            apart * TEN_THOUSANDTHS_PER_LDU <= IDENTIFY_TEN_THOUSANDTHS * PER_LDU * per_ldu
        })
        .map(|steps| steps as i64)
}

#[test]
fn every_decimal_of_up_to_five_places_identifies_the_one_sixteenth_within_the_limit() {
    for places in 0..=MOST_PLACES {
        let per_ldu = 10i128.pow(places);
        for units in -per_ldu..=per_ldu {
            let expected = sixteenth_within_the_limit(units, per_ldu);
            for whole in [0, 7, -320, 1 << 40] {
                assert_eq!(
                    decimal_sixteenths(units + whole * per_ldu, places),
                    Ok(expected.map(|steps| steps + (whole * PER_LDU) as i64)),
                    "{units} at {places} places, {whole} LDU along"
                );
            }
        }
    }
}

#[test]
fn a_length_too_long_to_count_in_sixteenths_is_left_as_it_is() {
    assert_eq!(sixteenths(1e300), None);
    assert_eq!(identified(-1e300), -1e300);
}
