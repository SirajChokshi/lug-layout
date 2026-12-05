use core::cmp::Ordering;

const TINY: f64 = 1e-280;
const SPLITTER: f64 = 134_217_729.0;
const SPLIT_LIMIT: f64 = 1e290;
const SPLIT_FLOOR: f64 = 1e-270;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Real {
    lo: f64,
    hi: f64,
}

pub const ENTIRE: Real = Real {
    lo: f64::NEG_INFINITY,
    hi: f64::INFINITY,
};

fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let bb = s - a;
    let e = (a - (s - bb)) + (b - bb);
    (s, e)
}

fn rounding_unsure(value: f64) -> bool {
    !value.is_finite() || (value != 0.0 && value.abs() < TINY)
}

fn sum_down(a: f64, b: f64) -> f64 {
    let (s, e) = two_sum(a, b);
    if s.is_nan() {
        return f64::NEG_INFINITY;
    }
    if rounding_unsure(s) || e.is_nan() {
        return s.next_down();
    }
    if e < 0.0 {
        s.next_down()
    } else {
        s
    }
}

fn sum_up(a: f64, b: f64) -> f64 {
    let (s, e) = two_sum(a, b);
    if s.is_nan() {
        return f64::INFINITY;
    }
    if rounding_unsure(s) || e.is_nan() {
        return s.next_up();
    }
    if e > 0.0 {
        s.next_up()
    } else {
        s
    }
}

fn split(value: f64) -> (f64, f64) {
    let scaled = SPLITTER * value;
    let high = scaled - (scaled - value);
    (high, value - high)
}

fn residual(x: f64, y: f64, z: f64) -> f64 {
    let p = x * y;
    let splittable = x.abs() < SPLIT_LIMIT
        && y.abs() < SPLIT_LIMIT
        && p.abs() >= SPLIT_FLOOR
        && p.is_finite()
        && z.is_finite();
    let within_double =
        (p >= 0.0) == (z >= 0.0) && z.abs() / 2.0 <= p.abs() && p.abs() <= 2.0 * z.abs();
    if !(splittable && within_double) {
        return libm::fma(x, y, -z);
    }
    let (x_high, x_low) = split(x);
    let (y_high, y_low) = split(y);
    let error = ((x_high * y_high - p) + x_high * y_low + x_low * y_high) + x_low * y_low;
    (p - z) + error
}

fn product_error(a: f64, b: f64, p: f64) -> Option<f64> {
    if rounding_unsure(p) || rounding_unsure(a) || rounding_unsure(b) {
        return None;
    }
    Some(residual(a, b, p))
}

fn product_down(a: f64, b: f64) -> f64 {
    if a == 0.0 || b == 0.0 {
        return 0.0;
    }
    let p = a * b;
    if p.is_nan() {
        return f64::NEG_INFINITY;
    }
    match product_error(a, b, p) {
        Some(e) if e >= 0.0 => p,
        _ => p.next_down(),
    }
}

fn product_up(a: f64, b: f64) -> f64 {
    if a == 0.0 || b == 0.0 {
        return 0.0;
    }
    let p = a * b;
    if p.is_nan() {
        return f64::INFINITY;
    }
    match product_error(a, b, p) {
        Some(e) if e <= 0.0 => p,
        _ => p.next_up(),
    }
}

fn quotient_excess(a: f64, b: f64, q: f64) -> Option<f64> {
    if rounding_unsure(q) || rounding_unsure(a) || rounding_unsure(b) {
        return None;
    }
    let remainder = -residual(q, b, a);
    Some(if b > 0.0 { remainder } else { -remainder })
}

fn quotient_down(a: f64, b: f64) -> f64 {
    if a == 0.0 {
        return 0.0;
    }
    let q = a / b;
    if q.is_nan() {
        return f64::NEG_INFINITY;
    }
    match quotient_excess(a, b, q) {
        Some(e) if e >= 0.0 => q,
        _ => q.next_down(),
    }
}

fn quotient_up(a: f64, b: f64) -> f64 {
    if a == 0.0 {
        return 0.0;
    }
    let q = a / b;
    if q.is_nan() {
        return f64::INFINITY;
    }
    match quotient_excess(a, b, q) {
        Some(e) if e <= 0.0 => q,
        _ => q.next_up(),
    }
}

fn root_down(a: f64) -> f64 {
    if a <= 0.0 {
        return 0.0;
    }
    let r = a.sqrt();
    if rounding_unsure(r) || rounding_unsure(a) {
        return r.next_down();
    }
    if residual(r, r, a) > 0.0 {
        r.next_down()
    } else {
        r
    }
}

fn root_up(a: f64) -> f64 {
    if a <= 0.0 {
        return 0.0;
    }
    let r = a.sqrt();
    if rounding_unsure(r) || rounding_unsure(a) {
        return r.next_up();
    }
    if residual(r, r, a) < 0.0 {
        r.next_up()
    } else {
        r
    }
}

impl Real {
    pub const ZERO: Real = Real { lo: 0.0, hi: 0.0 };
    pub const ONE: Real = Real { lo: 1.0, hi: 1.0 };

    pub fn exact(value: f64) -> Real {
        if value.is_finite() {
            Real {
                lo: value,
                hi: value,
            }
        } else {
            ENTIRE
        }
    }

    pub fn between(lo: f64, hi: f64) -> Real {
        if lo.is_nan() || hi.is_nan() || lo > hi {
            ENTIRE
        } else {
            Real { lo, hi }
        }
    }

    pub fn widened_ulps(value: f64, ulps: u32) -> Real {
        let mut lo = value;
        let mut hi = value;
        for _ in 0..ulps {
            lo = lo.next_down();
            hi = hi.next_up();
        }
        Real::between(lo, hi)
    }

    pub fn lo(self) -> f64 {
        self.lo
    }

    pub fn hi(self) -> f64 {
        self.hi
    }

    pub fn mid(self) -> f64 {
        if self.lo.is_finite() && self.hi.is_finite() {
            self.lo + (self.hi - self.lo) / 2.0
        } else {
            0.0
        }
    }

    pub fn width(self) -> f64 {
        self.hi - self.lo
    }

    pub fn is_exact(self) -> bool {
        self.lo == self.hi
    }

    pub fn is_bounded(self) -> bool {
        self.lo.is_finite() && self.hi.is_finite()
    }

    pub fn plus(self, other: Real) -> Real {
        Real::between(sum_down(self.lo, other.lo), sum_up(self.hi, other.hi))
    }

    pub fn minus(self, other: Real) -> Real {
        Real::between(sum_down(self.lo, -other.hi), sum_up(self.hi, -other.lo))
    }

    pub fn negated(self) -> Real {
        Real {
            lo: -self.hi,
            hi: -self.lo,
        }
    }

    pub fn times(self, other: Real) -> Real {
        let pairs = [
            (self.lo, other.lo),
            (self.lo, other.hi),
            (self.hi, other.lo),
            (self.hi, other.hi),
        ];
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for (a, b) in pairs {
            lo = lo.min(product_down(a, b));
            hi = hi.max(product_up(a, b));
        }
        Real::between(lo, hi)
    }

    pub fn scale(self, factor: f64) -> Real {
        self.times(Real::exact(factor))
    }

    pub fn square(self) -> Real {
        if self.lo >= 0.0 {
            Real::between(product_down(self.lo, self.lo), product_up(self.hi, self.hi))
        } else if self.hi <= 0.0 {
            Real::between(product_down(self.hi, self.hi), product_up(self.lo, self.lo))
        } else {
            let top = product_up(self.lo, self.lo).max(product_up(self.hi, self.hi));
            Real::between(0.0, top)
        }
    }

    pub fn over(self, other: Real) -> Real {
        if other.lo <= 0.0 && other.hi >= 0.0 {
            return ENTIRE;
        }
        let pairs = [
            (self.lo, other.lo),
            (self.lo, other.hi),
            (self.hi, other.lo),
            (self.hi, other.hi),
        ];
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for (a, b) in pairs {
            lo = lo.min(quotient_down(a, b));
            hi = hi.max(quotient_up(a, b));
        }
        Real::between(lo, hi)
    }

    pub fn sqrt(self) -> Real {
        if self.hi < 0.0 || self.hi.is_nan() {
            return ENTIRE;
        }
        Real::between(root_down(self.lo.max(0.0)), root_up(self.hi))
    }

    pub fn hull(self, other: Real) -> Real {
        Real {
            lo: self.lo.min(other.lo),
            hi: self.hi.max(other.hi),
        }
    }

    pub fn sign(self) -> Option<Ordering> {
        if self.lo > 0.0 {
            Some(Ordering::Greater)
        } else if self.hi < 0.0 {
            Some(Ordering::Less)
        } else if self.lo == 0.0 && self.hi == 0.0 {
            Some(Ordering::Equal)
        } else {
            None
        }
    }

    pub fn certainly_positive(self) -> bool {
        self.lo > 0.0
    }

    pub fn certainly_negative(self) -> bool {
        self.hi < 0.0
    }

    pub fn certainly_below(self, other: Real) -> bool {
        self.hi < other.lo
    }

    pub fn certainly_at_most(self, other: Real) -> bool {
        self.hi <= other.lo
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: Real,
    pub z: Real,
}

impl Point {
    pub fn exact(x: f64, z: f64) -> Point {
        Point {
            x: Real::exact(x),
            z: Real::exact(z),
        }
    }

    pub fn plus(self, other: Point) -> Point {
        Point {
            x: self.x.plus(other.x),
            z: self.z.plus(other.z),
        }
    }

    pub fn minus(self, other: Point) -> Point {
        Point {
            x: self.x.minus(other.x),
            z: self.z.minus(other.z),
        }
    }

    pub fn scale(self, factor: Real) -> Point {
        Point {
            x: self.x.times(factor),
            z: self.z.times(factor),
        }
    }

    pub fn dot(self, other: Point) -> Real {
        self.x.times(other.x).plus(self.z.times(other.z))
    }

    pub fn cross(self, other: Point) -> Real {
        self.x.times(other.z).minus(self.z.times(other.x))
    }

    pub fn perp(self) -> Point {
        Point {
            x: self.z.negated(),
            z: self.x,
        }
    }

    pub fn norm_squared(self) -> Real {
        self.x.square().plus(self.z.square())
    }

    pub fn hull(self, other: Point) -> Point {
        Point {
            x: self.x.hull(other.x),
            z: self.z.hull(other.z),
        }
    }

    pub fn mid(self) -> [f64; 2] {
        [self.x.mid(), self.z.mid()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contains(range: Real, value: f64) -> bool {
        range.lo() <= value && value <= range.hi()
    }

    #[test]
    fn exact_operations_on_dyadic_values_stay_exact() {
        let a = Real::exact(800.0);
        let b = Real::exact(0.0625);
        assert!(a.plus(b).is_exact());
        assert!(a.minus(b).is_exact());
        assert!(a.times(b).is_exact());
        assert!(a.over(Real::exact(16.0)).is_exact());
        assert!(Real::exact(640_000.0).sqrt().is_exact());
        assert_eq!(Real::exact(640_000.0).sqrt(), Real::exact(800.0));
    }

    #[test]
    fn inexact_operations_enclose_the_true_value() {
        let third = Real::ONE.over(Real::exact(3.0));
        assert!(!third.is_exact());
        assert!(third.times(Real::exact(3.0)).lo() <= 1.0);
        assert!(third.times(Real::exact(3.0)).hi() >= 1.0);
        let root = Real::exact(2.0).sqrt();
        assert!(root.square().lo() <= 2.0 && root.square().hi() >= 2.0);
        let tenth = Real::exact(0.1).plus(Real::exact(0.2));
        assert!(contains(tenth, 0.30000000000000004) || contains(tenth, 0.3));
        assert!(tenth.width() > 0.0);
    }

    #[test]
    fn sums_round_outward_whichever_way_the_error_goes() {
        let big = Real::exact(1.0);
        let small = Real::exact(1e-17);
        let sum = big.plus(small);
        assert!(sum.lo() <= 1.0 && sum.hi() > 1.0);
        let difference = big.minus(small);
        assert!(difference.lo() < 1.0 && difference.hi() >= 1.0);
    }

    #[test]
    fn signs_are_known_only_when_the_interval_excludes_zero() {
        assert_eq!(Real::exact(2.0).sign(), Some(Ordering::Greater));
        assert_eq!(Real::exact(-2.0).sign(), Some(Ordering::Less));
        assert_eq!(Real::ZERO.sign(), Some(Ordering::Equal));
        assert_eq!(Real::between(-1.0, 1.0).sign(), None);
        assert_eq!(Real::exact(1.0).over(Real::between(-1.0, 1.0)), ENTIRE);
    }

    #[test]
    fn residuals_have_the_sign_and_value_of_the_exact_one_across_the_whole_range() {
        let mut state = 0x9e37_79b9_7f4a_7c15_u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            let mantissa = state & 0x000f_ffff_ffff_ffff;
            let exponent = (state >> 52) % 2046 + 1;
            let magnitude = f64::from_bits((exponent << 52) | mantissa);
            if state & 1 == 0 {
                magnitude
            } else {
                -magnitude
            }
        };
        let sign = |value: f64| value.partial_cmp(&0.0);
        for _ in 0..200_000 {
            let (a, b) = (next(), next());
            let p = a * b;
            assert_eq!(residual(a, b, p), libm::fma(a, b, -p), "{a} * {b}");
            let q = a / b;
            assert_eq!(
                sign(residual(q, b, a)),
                sign(libm::fma(q, b, -a)),
                "{a} / {b}"
            );
            let r = a.abs().sqrt();
            assert_eq!(
                sign(residual(r, r, a.abs())),
                sign(libm::fma(r, r, -a.abs())),
                "{a}"
            );
        }
        for (x, y) in [
            (800.0, 0.0625),
            (1e-160, 1e-160),
            (1e300, 1e-300),
            (3.0, 1.0 / 3.0),
        ] {
            assert_eq!(residual(x, y, x * y), libm::fma(x, y, -(x * y)));
        }
    }

    #[test]
    fn a_square_of_an_interval_spanning_zero_starts_at_zero() {
        assert_eq!(Real::between(-2.0, 3.0).square(), Real::between(0.0, 9.0));
        assert_eq!(Real::between(-3.0, -2.0).square(), Real::between(4.0, 9.0));
    }
}
