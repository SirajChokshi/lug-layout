use brick_math::exact::{Decimal, Exact, ExactRational};
use num_bigint::{BigInt, BigUint};

const FINEST: u32 = 80;
const LONGEST_LITERAL: usize = 6;

fn ten_to(places: u32) -> BigInt {
    BigInt::from(10u32).pow(places)
}

fn at_scale(value: &Exact, places: u32) -> BigInt {
    let (units, own) = value.units_and_places();
    units * ten_to(places - own)
}

fn numbers_around_the_small_route_limits() -> Vec<Exact> {
    let mut units = vec![BigInt::from(0u32)];
    for edge in [
        BigInt::from(1u32),
        BigInt::from(10u32),
        BigInt::from(1u64 << 53),
        BigInt::from(i64::MAX),
        ten_to(19),
        BigInt::from(i128::MAX) / 10,
        ten_to(38),
        BigInt::from(i128::MAX),
        ten_to(45),
    ] {
        for step in -1i64..=1 {
            units.extend([&edge + step, -(&edge + BigInt::from(step))]);
        }
    }
    units
        .iter()
        .flat_map(|units| [0, 1, 19, 38, 40].map(|places| format!("{units}e-{places}")))
        .map(|text| Decimal::parse(&text).expect(&text).exact())
        .collect()
}

#[test]
fn small_and_big_numbers_compute_as_integers_at_a_common_scale() {
    let numbers = numbers_around_the_small_route_limits();
    for a in &numbers {
        let x = at_scale(a, FINEST);
        assert_eq!(a.sign(), x.cmp(&BigInt::from(0u32)));
        assert_eq!(at_scale(&a.neg(), FINEST), -&x);
        assert_eq!(
            at_scale(&a.abs(), FINEST),
            BigInt::from(x.magnitude().clone())
        );
        for b in &numbers {
            let y = at_scale(b, FINEST);
            assert_eq!(at_scale(&a.add(b), FINEST), &x + &y);
            assert_eq!(at_scale(&a.sub(b), FINEST), &x - &y);
            assert_eq!(at_scale(&a.mul(b), 2 * FINEST), &x * &y);
            assert_eq!(a.compare(b), x.cmp(&y));
        }
    }
}

#[test]
fn a_remainder_is_a_whole_number_of_moduli_away_and_never_negative() {
    let zero = BigInt::from(0u32);
    for value in numbers_around_the_small_route_limits() {
        for modulus in [1, 7, 20, 360] {
            let remainder = at_scale(&value.rem_euclid(modulus), FINEST);
            let moduli = BigInt::from(modulus) * ten_to(FINEST);
            assert!(remainder >= zero && remainder < moduli);
            assert_eq!((at_scale(&value, FINEST) - remainder) % moduli, zero);
        }
    }
}

#[test]
fn rationals_compute_as_cross_multiplied_integers_in_lowest_terms() {
    let whole = |value: i64| BigInt::from(value);
    for a in -12..=12 {
        for b in (-12..=12).filter(|&b| b != 0) {
            let left = ExactRational::ratio(a, b).unwrap();
            assert!(left.denominator() > &whole(0));
            assert_eq!(left.numerator() * b, left.denominator() * a);
            assert!((2..=12).all(|by| {
                left.numerator() % by != whole(0) || left.denominator() % by != whole(0)
            }));
            for c in -6..=6 {
                for d in 1..=6 {
                    let right = ExactRational::ratio(c, d).unwrap();
                    let is = |value: &ExactRational, over: i64, under: i64| {
                        value.numerator() * under == value.denominator() * over
                    };
                    assert!(is(&left.add(&right), a * d + c * b, b * d));
                    assert!(is(&left.sub(&right), a * d - c * b, b * d));
                    assert!(is(&left.mul(&right), a * c, b * d));
                    match left.div(&right) {
                        Some(quotient) => assert!(is(&quotient, a * d, b * c)),
                        None => assert_eq!(c, 0),
                    }
                    assert_eq!(
                        left.compare(&right),
                        (a * d * b.signum()).cmp(&(c * b.abs()))
                    );
                }
            }
        }
    }
}

fn common_divisor(a: &BigInt, b: &BigInt) -> BigUint {
    let (mut a, mut b) = (a.magnitude().clone(), b.magnitude().clone());
    while b != BigUint::from(0u32) {
        (a, b) = (b.clone(), a % b);
    }
    a
}

#[test]
fn a_rational_is_in_lowest_terms_on_both_sides_of_the_sixty_four_bit_limit() {
    let zero = BigInt::from(0u32);
    let limit = BigInt::from(u64::MAX);
    let around: Vec<BigInt> = (-2..=2).map(|step| &limit + step).collect();
    let tops: Vec<BigInt> = around
        .iter()
        .flat_map(|top| [top.clone(), -top])
        .chain([zero.clone(), BigInt::from(6)])
        .collect();
    let bottoms: Vec<BigInt> = around
        .iter()
        .cloned()
        .chain([BigInt::from(1), BigInt::from(-9)])
        .collect();
    for top in &tops {
        for bottom in &bottoms {
            for factor in [BigInt::from(1), BigInt::from(-6), limit.clone()] {
                let reduced = ExactRational::new(top * &factor, bottom * &factor).unwrap();
                assert!(reduced.denominator() > &zero, "{top}/{bottom} by {factor}");
                assert_eq!(
                    reduced.numerator() * bottom,
                    reduced.denominator() * top,
                    "{top}/{bottom} by {factor}"
                );
                assert_eq!(
                    common_divisor(reduced.numerator(), reduced.denominator()),
                    BigUint::from(1u32),
                    "{top}/{bottom} by {factor}"
                );
            }
        }
    }
}

#[test]
fn every_short_literal_reads_as_its_digits_over_its_places_or_is_refused() {
    let mut literals = vec![String::new()];
    for from in 0.. {
        let Some(literal) = literals.get(from).cloned() else {
            break;
        };
        let read = Decimal::parse(&literal).map(|read| read.exact().units_and_places());
        assert_eq!(read, by_hand(&literal), "{literal:?}");
        if literal.len() < LONGEST_LITERAL {
            literals.extend(['-', '+', '.', 'e', '0', '7', ' '].map(|c| format!("{literal}{c}")));
        }
    }
}

#[test]
fn a_literal_of_any_length_around_the_small_route_limit_keeps_every_digit() {
    for digits in 30..=45 {
        for point in [0, 1, digits / 2, digits] {
            let nines = "9".repeat(digits);
            let (whole, fraction) = nines.split_at(point);
            for literal in [
                format!("{whole}.{fraction}"),
                format!("-{whole}.{fraction}e3"),
            ] {
                let read = Decimal::parse(&literal).map(|read| read.exact().units_and_places());
                assert_eq!(read, by_hand(&literal), "{literal}");
            }
        }
    }
}

fn by_hand(literal: &str) -> Option<(BigInt, u32)> {
    let unsigned = literal.strip_prefix(['-', '+']).unwrap_or(literal);
    let (mantissa, power) = match unsigned.split_once('e') {
        Some((mantissa, power)) => {
            let digits = power.strip_prefix(['-', '+']).unwrap_or(power);
            let shaped = !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit());
            (mantissa, shaped.then(|| power.parse::<i64>().ok())??)
        }
        None => (unsigned, 0),
    };
    let points = mantissa.matches('.').count();
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    if points > 1 || digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    if power.abs() > 1100 {
        return None;
    }
    let fraction = mantissa.find('.').map_or(0, |at| mantissa.len() - at - 1);
    let mut units: BigInt = digits.parse().ok()?;
    if literal.starts_with('-') {
        units = -units;
    }
    let mut places = fraction as i64 - power;
    if places < 0 {
        units *= ten_to(places.unsigned_abs() as u32);
        places = 0;
    }
    let zero = BigInt::from(0u32);
    while places > 0 && &units % 10 == zero {
        units /= 10;
        places = if units == zero { 0 } else { places - 1 };
    }
    Some((units, places as u32))
}

#[test]
fn a_float_becomes_the_decimal_that_reads_back_as_that_float_at_every_exponent() {
    const MANTISSA_BITS: u64 = 52;
    const FINITE_EXPONENTS: u64 = 2047;
    let fractions = [0, 1, 0x5_5555_5555_5555, (1 << MANTISSA_BITS) - 1];
    for exponent in 0..FINITE_EXPONENTS {
        for fraction in fractions {
            let value = f64::from_bits(exponent << MANTISSA_BITS | fraction);
            for value in [value, -value] {
                let exact = Exact::from_f64(value);
                assert_eq!(exact.to_f64(), value, "{value:e}");
                assert_eq!(
                    exact.canonical().parse::<f64>().unwrap(),
                    value,
                    "{value:e}"
                );
            }
        }
    }
}
