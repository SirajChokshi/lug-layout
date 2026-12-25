use super::{Coefficient, Exact};
use num_bigint::BigInt;

const MOST_PLACES: u32 = 3;
const TENS: [i128; 4] = [1, 10, 100, 1_000];

fn no_big(_: &Coefficient) -> BigInt {
    unreachable!("small numbers stay on the small route")
}

fn any_units(reach: i128) -> i128 {
    let units: i64 = kani::any();
    let units = i128::from(units);
    kani::assume(units >= -reach && units <= reach);
    units
}

fn exact(units: i128, places: u32) -> Exact {
    Exact {
        coefficient: Coefficient::Small(units),
        places,
    }
}

fn holds(value: &Exact, units: i128, places: u32) -> bool {
    value.places == places
        && matches!(value.coefficient, Coefficient::Small(found) if found == units)
}

#[kani::proof]
#[kani::stub(Coefficient::big, no_big)]
#[kani::unwind(6)]
fn restating_a_decimal_at_a_finer_scale_multiplies_its_units_by_ten_a_place() {
    let units = any_units(1 << 30);
    for places in 0..=MOST_PLACES {
        let scaled = Coefficient::Small(units).scaled(places);
        assert!(
            matches!(scaled, Coefficient::Small(found) if found == units * TENS[places as usize])
        );
    }
}

#[kani::proof]
#[kani::stub(Coefficient::big, no_big)]
#[kani::unwind(6)]
fn decimals_add_subtract_and_order_as_integers_at_the_finer_scale() {
    let (coarse, fine) = (any_units(1 << 24), any_units(1 << 24));
    let (a, b) = (exact(coarse, 1), exact(fine, 3));
    let restated = coarse * 100;
    assert!(holds(&a.add(&b), restated + fine, 3));
    assert!(holds(&a.sub(&b), restated - fine, 3));
    assert!(holds(&b.sub(&a), fine - restated, 3));
    assert!(a.compare(&b) == restated.cmp(&fine));
}

#[kani::proof]
#[kani::stub(Coefficient::big, no_big)]
#[kani::unwind(6)]
fn a_decimal_negates_and_loses_its_sign_in_place() {
    let units = any_units(i128::from(i64::MAX));
    let value = exact(units, 2);
    assert!(value.sign() == units.cmp(&0));
    assert!(holds(&value.neg(), -units, 2));
    assert!(holds(&value.abs(), units.abs(), 2));
}

#[kani::proof]
#[kani::stub(Coefficient::big, no_big)]
fn decimals_multiply_as_integers_and_add_their_places() {
    let (a, b): (i16, i16) = (kani::any(), kani::any());
    let product = exact(i128::from(a), 2).mul(&exact(i128::from(b), 3));
    assert!(product.places == 5);
    assert!(holds(&product, i128::from(i32::from(a) * i32::from(b)), 5));
}
