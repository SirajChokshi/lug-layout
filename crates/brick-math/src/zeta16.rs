use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::{FRAC_1_SQRT_2, PI};
use std::ops::{Add, Neg, Sub};
use std::rc::Rc;

use num_bigint::{BigInt, Sign};

use crate::trig::{cos, sin};

pub const ORDER: i64 = 16;
pub const COEFFICIENTS: usize = 8;
pub const HALF_TURN: i64 = ORDER / 2;
pub const COEFFICIENT_BOUND: i64 = 64;
const PAIR_WINDOW_SLACK: f64 = 1e-9;

pub type Zeta16 = [i64; COEFFICIENTS];

pub const ZERO: Zeta16 = [0; COEFFICIENTS];
pub const ONE: Zeta16 = [1, 0, 0, 0, 0, 0, 0, 0];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlaneStuds {
    pub x: f64,
    pub z: f64,
}

pub fn step_radians() -> f64 {
    (2.0 * PI) / 16.0
}

pub fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    let rounded = if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    };
    if rounded == 0.0 && (value < 0.0 || value.is_sign_negative()) {
        -0.0
    } else {
        rounded
    }
}

pub fn normalize_heading(steps: i64) -> i64 {
    steps.rem_euclid(ORDER)
}

pub fn add<T: Copy + Add<Output = T>>(
    a: &[T; COEFFICIENTS],
    b: &[T; COEFFICIENTS],
) -> [T; COEFFICIENTS] {
    std::array::from_fn(|k| a[k] + b[k])
}

pub fn subtract<T: Copy + Sub<Output = T>>(
    a: &[T; COEFFICIENTS],
    b: &[T; COEFFICIENTS],
) -> [T; COEFFICIENTS] {
    std::array::from_fn(|k| a[k] - b[k])
}

pub fn scale(value: &Zeta16, factor: i64) -> Zeta16 {
    std::array::from_fn(|k| value[k] * factor)
}

pub fn rotate<T: Copy + Neg<Output = T>>(
    value: &[T; COEFFICIENTS],
    steps: i64,
) -> [T; COEFFICIENTS] {
    let turns = normalize_heading(steps);
    let count = i64::try_from(COEFFICIENTS).unwrap_or(8);
    std::array::from_fn(|power| {
        let source = i64::try_from(power).unwrap_or(0) - turns;
        if source >= 0 {
            return value[usize::try_from(source).unwrap_or(0)];
        }
        let wrapped = source + count;
        if wrapped >= 0 {
            return -value[usize::try_from(wrapped).unwrap_or(0)];
        }
        value[usize::try_from(wrapped + count).unwrap_or(0)]
    })
}

pub fn conjugate(value: &Zeta16) -> Zeta16 {
    std::array::from_fn(|power| {
        if power == 0 {
            value[0]
        } else {
            -value[COEFFICIENTS - power]
        }
    })
}

pub fn unit(steps: i64) -> Zeta16 {
    rotate(&ONE, steps)
}

pub type WideZeta16 = [BigInt; COEFFICIENTS];

pub fn wide(value: &Zeta16) -> WideZeta16 {
    std::array::from_fn(|k| BigInt::from(value[k]))
}

pub fn wide_plane(x: BigInt, z: BigInt) -> WideZeta16 {
    let mut out = wide(&ZERO);
    out[0] = x;
    out[COEFFICIENTS / 2] = z;
    out
}

pub fn wide_add(a: &WideZeta16, b: &WideZeta16) -> WideZeta16 {
    std::array::from_fn(|k| &a[k] + &b[k])
}

pub fn wide_subtract(a: &WideZeta16, b: &WideZeta16) -> WideZeta16 {
    std::array::from_fn(|k| &a[k] - &b[k])
}

pub fn wide_scale(value: &WideZeta16, factor: &BigInt) -> WideZeta16 {
    std::array::from_fn(|k| &value[k] * factor)
}

pub fn wide_rotate(value: &WideZeta16, steps: i64) -> WideZeta16 {
    let order = COEFFICIENTS as i64;
    let turns = normalize_heading(steps);
    std::array::from_fn(|power| {
        let source = (power as i64 - turns).rem_euclid(2 * order);
        if source < order {
            value[source as usize].clone()
        } else {
            -&value[(source - order) as usize]
        }
    })
}

pub fn wide_conjugate(value: &WideZeta16) -> WideZeta16 {
    std::array::from_fn(|power| {
        if power == 0 {
            value[0].clone()
        } else {
            -&value[COEFFICIENTS - power]
        }
    })
}

pub fn wide_multiply(a: &WideZeta16, b: &WideZeta16) -> WideZeta16 {
    let mut out = wide(&ZERO);
    for (power, coefficient) in a.iter().enumerate() {
        if coefficient.sign() == Sign::NoSign {
            continue;
        }
        let turned = wide_rotate(&wide_scale(b, coefficient), power as i64);
        out = wide_add(&out, &turned);
    }
    out
}

fn eighth_turn() -> (f64, f64) {
    (cos(PI / 8.0), sin(PI / 8.0))
}

fn number(value: i64) -> f64 {
    value as f64
}

pub fn to_studs(value: &Zeta16) -> PlaneStuds {
    let [c0, c1, c2, c3, c4, c5, c6, c7] = *value;
    let (cos_eighth, sin_eighth) = eighth_turn();
    PlaneStuds {
        x: number(c0)
            + number(c1 - c7) * cos_eighth
            + number(c2 - c6) * FRAC_1_SQRT_2
            + number(c3 - c5) * sin_eighth,
        z: number(c4)
            + number(c3 + c5) * cos_eighth
            + number(c2 + c6) * FRAC_1_SQRT_2
            + number(c1 + c7) * sin_eighth,
    }
}

pub fn direction(heading: i64) -> PlaneStuds {
    to_studs(&rotate(&ONE, heading))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Pose16 {
    pub position: Zeta16,
    pub heading: i64,
}

impl Pose16 {
    pub const IDENTITY: Pose16 = Pose16 {
        position: ZERO,
        heading: 0,
    };

    pub fn new(position: Zeta16, heading: i64) -> Pose16 {
        Pose16 {
            position,
            heading: normalize_heading(heading),
        }
    }
}

pub fn compose_pose16(frame: &Pose16, local: &Pose16) -> Pose16 {
    Pose16::new(
        add(&frame.position, &rotate(&local.position, frame.heading)),
        frame.heading + local.heading,
    )
}

pub fn inverse_pose16(pose: &Pose16) -> Pose16 {
    Pose16::new(
        rotate(&scale(&pose.position, -1), -pose.heading),
        -pose.heading,
    )
}

pub fn connector_pose(placement: &Pose16, local_end: &Pose16) -> Pose16 {
    compose_pose16(placement, local_end)
}

pub fn attach_pose16(local_end: &Pose16, target: &Pose16) -> Pose16 {
    let heading = target.heading + HALF_TURN - local_end.heading;
    Pose16::new(
        subtract(&target.position, &rotate(&local_end.position, heading)),
        heading,
    )
}

pub fn poses_join16(a: &Pose16, b: &Pose16) -> bool {
    a.position == b.position && normalize_heading(a.heading - b.heading) == HALF_TURN
}

pub fn encode(value: &Zeta16) -> Vec<String> {
    value.iter().map(ToString::to_string).collect()
}

fn integer_sign(value: &num_bigint::BigInt) -> i8 {
    match value.sign() {
        num_bigint::Sign::Minus => -1,
        num_bigint::Sign::NoSign => 0,
        num_bigint::Sign::Plus => 1,
    }
}

fn quadratic_sign(rational: &num_bigint::BigInt, root_two: &num_bigint::BigInt) -> i8 {
    let rational_sign = integer_sign(rational);
    let root_two_sign = integer_sign(root_two);
    if rational_sign == 0 {
        return root_two_sign;
    }
    if root_two_sign == 0 || rational_sign == root_two_sign {
        return rational_sign;
    }
    let difference = rational * rational - 2 * root_two * root_two;
    match integer_sign(&difference) {
        0 => 0,
        1 => rational_sign,
        _ => root_two_sign,
    }
}

fn basis_sign(whole: i128, cos_eighth: i128, half_root_two: i128, cos_three_eighths: i128) -> i8 {
    use num_bigint::BigInt;
    let a0 = BigInt::from(2 * whole);
    let a1 = BigInt::from(half_root_two);
    let b0 = BigInt::from(cos_eighth - cos_three_eighths);
    let b1 = BigInt::from(cos_three_eighths);
    let a_sign = quadratic_sign(&a0, &a1);
    let b_sign = quadratic_sign(&b0, &b1);
    if a_sign == 0 {
        return b_sign;
    }
    if b_sign == 0 || a_sign == b_sign {
        return a_sign;
    }
    let a_square0 = &a0 * &a0 + 2 * &a1 * &a1;
    let a_square1 = 2 * &a0 * &a1;
    let b_square0 = &b0 * &b0 + 2 * &b1 * &b1;
    let b_square1 = 2 * &b0 * &b1;
    let difference0 = a_square0 - (2 * &b_square0 + 2 * &b_square1);
    let difference1 = a_square1 - (&b_square0 + 2 * &b_square1);
    match quadratic_sign(&difference0, &difference1) {
        0 => 0,
        1 => a_sign,
        _ => b_sign,
    }
}

pub fn real_sign(value: &Zeta16) -> i8 {
    let [c0, c1, c2, c3, _, c5, c6, c7] = value.map(i128::from);
    if c0 == 0 && c1 == c7 && c2 == c6 && c3 == c5 {
        return 0;
    }
    basis_sign(c0, c1 - c7, c2 - c6, c3 - c5)
}

pub fn imaginary_sign(value: &Zeta16) -> i8 {
    let [_, c1, c2, c3, c4, c5, c6, c7] = value.map(i128::from);
    if c4 == 0 && c3 == -c5 && c2 == -c6 && c1 == -c7 {
        return 0;
    }
    basis_sign(c4, c3 + c5, c2 + c6, c1 + c7)
}

#[derive(Clone, Debug)]
pub struct FieldRepresentation {
    pub coefficients: Zeta16,
    pub residual: f64,
    pub solution_count: u64,
}

#[derive(Clone, Copy, Debug)]
struct AxisHit {
    rational: i64,
    first: i64,
    second: i64,
    third: i64,
}

struct PairTable {
    fractions: Vec<f64>,
    first: Vec<i64>,
    second: Vec<i64>,
}

thread_local! {
    static PAIR_TABLES: RefCell<HashMap<(u64, u64, i64), Rc<PairTable>>> = RefCell::new(HashMap::new());
}

fn fraction(value: f64) -> f64 {
    value - value.floor()
}

fn pair_table(b1: f64, b2: f64, bound: i64) -> Rc<PairTable> {
    let key = (b1.to_bits(), b2.to_bits(), bound);
    if let Some(table) = PAIR_TABLES.with(|tables| tables.borrow().get(&key).cloned()) {
        return table;
    }
    let side = 2 * bound + 1;
    let count = side * side;
    let first_of = |i: i64| i.div_euclid(side) - bound;
    let second_of = |i: i64| i.rem_euclid(side) - bound;
    let values: Vec<f64> = (0..count)
        .map(|i| fraction(number(first_of(i)) * b1 + number(second_of(i)) * b2))
        .collect();
    let mut order: Vec<i64> = (0..count).collect();
    crate::sorting::sort_by(&mut order, |&a, &b| {
        let (a, b) = (
            values[usize::try_from(a).unwrap_or(0)],
            values[usize::try_from(b).unwrap_or(0)],
        );
        (a - b)
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let table = Rc::new(PairTable {
        fractions: order
            .iter()
            .map(|&i| values[usize::try_from(i).unwrap_or(0)])
            .collect(),
        first: order.iter().map(|&i| first_of(i)).collect(),
        second: order.iter().map(|&i| second_of(i)).collect(),
    });
    PAIR_TABLES.with(|tables| tables.borrow_mut().insert(key, table.clone()));
    table
}

fn first_at_least(sorted: &[f64], value: f64) -> usize {
    let (mut low, mut high) = (0, sorted.len());
    while low < high {
        let middle = (low + high) / 2;
        if sorted[middle] < value {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low
}

fn axis_hits(target: f64, basis: [f64; 3], bound: i64, tolerance: f64) -> Vec<AxisHit> {
    let [b1, b2, b3] = basis;
    let table = pair_table(b1, b2, bound);
    let window = tolerance + PAIR_WINDOW_SLACK;
    let mut hits = Vec::new();
    let mut consider = |index: usize, third: i64| {
        let first = table.first[index];
        let second = table.second[index];
        let irrational = number(first) * b1 + number(second) * b2 + number(third) * b3;
        let rational = js_round(target - irrational);
        if rational.abs() > number(bound) {
            return;
        }
        let residual = (target - irrational - rational).abs();
        if residual <= tolerance {
            hits.push(AxisHit {
                rational: rational as i64,
                first,
                second,
                third,
            });
        }
    };
    let scan = |low: f64, high: f64, third: i64, consider: &mut dyn FnMut(usize, i64)| {
        let end = first_at_least(&table.fractions, high);
        for index in first_at_least(&table.fractions, low)..end {
            consider(index, third);
        }
    };
    for third in -bound..=bound {
        if 2.0 * window >= 1.0 {
            scan(0.0, f64::INFINITY, third, &mut consider);
            continue;
        }
        let wanted = fraction(target - number(third) * b3);
        scan(
            (wanted - window).max(0.0),
            wanted + window,
            third,
            &mut consider,
        );
        if wanted - window < 0.0 {
            scan(1.0 + wanted - window, 1.0, third, &mut consider);
        }
        if wanted + window >= 1.0 {
            scan(0.0, wanted + window - 1.0, third, &mut consider);
        }
    }
    crate::sorting::sort_by_key(&mut hits, |hit| (hit.first, hit.second, hit.third));
    hits
}

const PARITY_CLASSES: usize = 8;

fn parity_class(hit: &AxisHit) -> usize {
    [hit.first, hit.second, hit.third]
        .iter()
        .enumerate()
        .map(|(bit, value)| usize::from(value.rem_euclid(2) == 1) << bit)
        .sum()
}

fn combine(real: &AxisHit, imaginary: &AxisHit) -> Zeta16 {
    [
        real.rational,
        (real.first + imaginary.first) / 2,
        (real.second + imaginary.second) / 2,
        (real.third + imaginary.third) / 2,
        imaginary.rational,
        (imaginary.third - real.third) / 2,
        (imaginary.second - real.second) / 2,
        (imaginary.first - real.first) / 2,
    ]
}

fn combined_l1_norm(real: &AxisHit, imaginary: &AxisHit) -> i64 {
    real.rational.abs()
        + imaginary.rational.abs()
        + real.first.abs().max(imaginary.first.abs())
        + real.second.abs().max(imaginary.second.abs())
        + real.third.abs().max(imaginary.third.abs())
}

fn hit_l1_norm(hit: &AxisHit) -> i64 {
    hit.rational.abs() + hit.first.abs() + hit.second.abs() + hit.third.abs()
}

fn by_parity(hits: &[AxisHit]) -> [Vec<&AxisHit>; PARITY_CLASSES] {
    let mut classes: [Vec<&AxisHit>; PARITY_CLASSES] = Default::default();
    for hit in hits {
        classes[parity_class(hit)].push(hit);
    }
    classes
}

fn by_norm<'a>(hits: &[&'a AxisHit]) -> Vec<&'a AxisHit> {
    let mut sorted = hits.to_vec();
    crate::sorting::sort_by_key(&mut sorted, |hit| hit_l1_norm(hit));
    sorted
}

fn least_combined_norm(
    reals: &[Vec<&AxisHit>; PARITY_CLASSES],
    imaginaries: &[Vec<&AxisHit>; PARITY_CLASSES],
) -> Option<i64> {
    let mut least: Option<i64> = None;
    for (class_reals, class_imaginaries) in reals.iter().zip(imaginaries) {
        let class_imaginaries = by_norm(class_imaginaries);
        for real in by_norm(class_reals) {
            if least.is_some_and(|least| hit_l1_norm(real) > least) {
                break;
            }
            for imaginary in &class_imaginaries {
                if least.is_some_and(|least| hit_l1_norm(imaginary) > least) {
                    break;
                }
                let norm = combined_l1_norm(real, imaginary);
                if least.is_none_or(|least| norm < least) {
                    least = Some(norm);
                }
            }
        }
    }
    least
}

pub fn find_representation(x: f64, y: f64, tolerance: f64) -> Option<FieldRepresentation> {
    let step = step_radians();
    let real_basis = [cos(step), cos(2.0 * step), cos(3.0 * step)];
    let imaginary_basis = [sin(step), sin(2.0 * step), sin(3.0 * step)];
    let real_hits = axis_hits(x, real_basis, COEFFICIENT_BOUND, tolerance);
    let imaginary_hits = axis_hits(y, imaginary_basis, COEFFICIENT_BOUND, tolerance);
    let reals = by_parity(&real_hits);
    let imaginaries = by_parity(&imaginary_hits);
    let solution_count = reals
        .iter()
        .zip(&imaginaries)
        .map(|(class_reals, class_imaginaries)| {
            class_reals.len() as u64 * class_imaginaries.len() as u64
        })
        .sum();
    let least = least_combined_norm(&reals, &imaginaries)?;
    let within = |hit: &&AxisHit| hit_l1_norm(hit) <= least;
    let candidates: Vec<Vec<&AxisHit>> = imaginaries
        .iter()
        .map(|class| class.iter().copied().filter(within).collect())
        .collect();
    let best = real_hits
        .iter()
        .filter(|hit| within(hit))
        .find_map(|real| {
            candidates[parity_class(real)]
                .iter()
                .find(|imaginary| combined_l1_norm(real, imaginary) == least)
                .map(|imaginary| combine(real, imaginary))
        })?;
    let exact = to_studs(&best);
    Some(FieldRepresentation {
        coefficients: best,
        residual: (exact.x - x).abs().max((exact.z - y).abs()),
        solution_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIGN_CASES: [(Zeta16, i8, i8); 28] = [
        ([0, 0, 0, 0, 0, 0, 0, 0], 0, 0),
        ([1, 0, 0, 0, 0, 0, 0, 0], 1, 0),
        ([-1, 0, 0, 0, 0, 0, 0, 0], -1, 0),
        ([0, 0, 0, 0, 1, 0, 0, 0], 0, 1),
        ([0, 0, 0, 0, -1, 0, 0, 0], 0, -1),
        ([0, 5, 7, 3, 0, 3, 7, 5], 0, 1),
        ([0, 5, 7, 3, 0, -3, -7, -5], 1, 0),
        ([1, 1, 0, 0, 0, 0, 0, 0], 1, 1),
        ([1, 0, 0, 0, 0, 0, 0, -1], 1, -1),
        ([-1, 1, 0, 0, 0, 0, 0, 0], -1, 1),
        ([1, -1, 0, 0, 0, 0, 0, 0], 1, -1),
        ([0, 8, 28, 56, 70, 56, 28, 8], 0, 1),
        ([0, -8, -28, -56, -70, -56, -28, -8], 0, -1),
        ([-68, 0, -48, 0, 0, 0, 48, 0], -1, 0),
        (
            [
                2_682_904, 2_451_616, 1_826_384, 961_376, 0, -961_376, -1_826_384, -2_451_616,
            ],
            1,
            0,
        ),
        (
            [
                -2_682_904, -2_451_616, -1_826_384, -961_376, 0, 961_376, 1_826_384, 2_451_616,
            ],
            -1,
            0,
        ),
        ([3_880_899, 0, -5_488_420, 0, 0, 0, 0, 0], 1, -1),
        ([-3_880_899, 0, 5_488_420, 0, 0, 0, 0, 0], -1, 1),
        ([0, 0, 0, 0, 3_880_899, 0, -5_488_420, 0], 1, 1),
        ([0, 0, 0, 0, -3_880_899, 0, 5_488_420, 0], -1, -1),
        ([-494, -208, 0, 208, 494, 792, 924, 792], -1, 1),
        ([-494, -792, -924, -792, -494, -208, 0, 208], -1, -1),
        ([-494, -208, 924, -208, -494, 792, 0, -792], 1, 1),
        ([-494, 792, 0, -792, 494, 208, -924, 208], 1, -1),
        ([0, 0, -560, 0, -792, 0, -560, 0], 0, -1),
        ([0, 0, 560, 0, 792, 0, 560, 0], 0, 1),
        (
            [
                4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
            ],
            1,
            -1,
        ),
        (
            [
                -4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                4_611_686_018_427_387_904,
                -4_611_686_018_427_387_904,
            ],
            -1,
            1,
        ),
    ];

    #[test]
    fn the_real_sign_is_exact_where_floats_lose_it() {
        assert_eq!(real_sign(&[-1, 0, 1, 0, 0, 0, -1, 0]), 1);
        assert_eq!(real_sign(&[1, 0, -1, 0, 0, 0, 1, 0]), -1);
        assert_eq!(real_sign(&[i64::MAX / 4, 0, 0, 0, 0, 0, 0, 0]), 1);
        assert_eq!(real_sign(&[-(i64::MAX / 4), 1, 0, 0, 0, 0, 0, -1]), -1);
        assert_eq!(
            real_sign(&[
                -1_414_213_562_373_098,
                0,
                1_000_000_000_000_002,
                0,
                0,
                0,
                -1_000_000_000_000_002,
                0,
            ]),
            -1
        );
        assert_eq!(real_sign(&[0, 1, 0, -1, 0, 1, 0, -1]), 1);
        assert_eq!(real_sign(&[0, -1, 0, 1, 0, -1, 0, 1]), -1);
    }

    #[test]
    fn real_and_imaginary_signs_match_the_exact_rule() {
        for (value, real, imaginary) in SIGN_CASES {
            assert_eq!(
                (real_sign(&value), imaginary_sign(&value)),
                (real, imaginary),
                "{value:?}"
            );
        }
    }
    use crate::identify::JOIN_REPRESENTATION_EPSILON_LDU;
    use crate::units::STUD_LDU;

    const GENERATED_POINTS: u64 = 12;
    const STUD_SPAN: f64 = 24.0;
    const TOLERANCES_STUDS: [f64; 4] = [
        JOIN_REPRESENTATION_EPSILON_LDU / STUD_LDU as f64,
        2e-6,
        2e-5,
        1e-4,
    ];

    fn every_pair(x: f64, y: f64, tolerance: f64) -> Option<(Zeta16, u64)> {
        let step = step_radians();
        let real_hits = axis_hits(
            x,
            [cos(step), cos(2.0 * step), cos(3.0 * step)],
            COEFFICIENT_BOUND,
            tolerance,
        );
        let imaginary_hits = axis_hits(
            y,
            [sin(step), sin(2.0 * step), sin(3.0 * step)],
            COEFFICIENT_BOUND,
            tolerance,
        );
        let mut count = 0;
        let mut best: Option<Zeta16> = None;
        for real in &real_hits {
            for imaginary in &imaginary_hits {
                if parity_class(real) != parity_class(imaginary) {
                    continue;
                }
                count += 1;
                let candidate = combine(real, imaginary);
                let norm = |value: &Zeta16| value.iter().map(|c| c.abs()).sum::<i64>();
                if best.is_none_or(|best| norm(&candidate) < norm(&best)) {
                    best = Some(candidate);
                }
            }
        }
        best.map(|best| (best, count))
    }

    fn generated(seed: u64) -> f64 {
        let mixed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        ((mixed >> 11) as f64 / (1u64 << 53) as f64 - 0.5) * 2.0 * STUD_SPAN
    }

    #[test]
    fn finds_the_first_least_pair_and_counts_every_pair() {
        let mut lattice = to_studs(&[3, 1, 0, -2, 1, 0, 1, 0]);
        lattice.x += 1e-7;
        let mut points = vec![(lattice.x, lattice.z)];
        points.extend((0..GENERATED_POINTS).map(|i| (generated(2 * i), generated(2 * i + 1))));
        for (x, y) in points {
            for tolerance in TOLERANCES_STUDS {
                let found = find_representation(x, y, tolerance)
                    .map(|field| (field.coefficients, field.solution_count));
                assert_eq!(
                    found,
                    every_pair(x, y, tolerance),
                    "({x}, {y}) within {tolerance}"
                );
            }
        }
    }
}

#[cfg(kani)]
mod proofs;
