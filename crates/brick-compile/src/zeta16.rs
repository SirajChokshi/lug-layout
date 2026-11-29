use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::{FRAC_1_SQRT_2, PI};
use std::rc::Rc;

use crate::trig::{cos, sin};

pub const ORDER: i64 = 16;
pub const COEFFICIENTS: usize = 8;
pub const HALF_TURN: i64 = ORDER / 2;
pub const COEFFICIENT_BOUND: i64 = 64;
pub const CERTIFIED_RESIDUAL_LIMIT_LDU: f64 = 0.0005;
pub const IDENTIFICATION_REPRESENTATION_GUARD_LDU: f64 = 1e-9;
pub const IDENTIFICATION_ACCEPTED_DEVIATION_LDU: f64 =
    CERTIFIED_RESIDUAL_LIMIT_LDU + IDENTIFICATION_REPRESENTATION_GUARD_LDU;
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

pub fn add(a: &Zeta16, b: &Zeta16) -> Zeta16 {
    std::array::from_fn(|k| a[k] + b[k])
}

pub fn subtract(a: &Zeta16, b: &Zeta16) -> Zeta16 {
    std::array::from_fn(|k| a[k] - b[k])
}

pub fn scale(value: &Zeta16, factor: i64) -> Zeta16 {
    std::array::from_fn(|k| value[k] * factor)
}

pub fn rotate(value: &Zeta16, steps: i64) -> Zeta16 {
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

pub fn encode(value: &Zeta16) -> Vec<String> {
    value.iter().map(ToString::to_string).collect()
}

#[derive(Clone, Debug)]
pub struct FieldRepresentation {
    pub coefficients: Zeta16,
    pub residual: f64,
    pub solution_count: usize,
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
    order.sort_by(|&a, &b| {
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
    hits.sort_by_key(|hit| (hit.first, hit.second, hit.third));
    hits
}

fn same_parity(a: i64, b: i64) -> bool {
    (a - b) % 2 == 0
}

fn combine(real: &AxisHit, imaginary: &AxisHit) -> Option<Zeta16> {
    if !same_parity(real.first, imaginary.first)
        || !same_parity(real.second, imaginary.second)
        || !same_parity(real.third, imaginary.third)
    {
        return None;
    }
    Some([
        real.rational,
        (real.first + imaginary.first) / 2,
        (real.second + imaginary.second) / 2,
        (real.third + imaginary.third) / 2,
        imaginary.rational,
        (imaginary.third - real.third) / 2,
        (imaginary.second - real.second) / 2,
        (imaginary.first - real.first) / 2,
    ])
}

fn l1_norm(coefficients: &Zeta16) -> i64 {
    coefficients.iter().map(|value| value.abs()).sum()
}

pub fn find_representation(x: f64, y: f64, tolerance: f64) -> Option<FieldRepresentation> {
    let step = step_radians();
    let real_basis = [cos(step), cos(2.0 * step), cos(3.0 * step)];
    let imaginary_basis = [sin(step), sin(2.0 * step), sin(3.0 * step)];
    let real_hits = axis_hits(x, real_basis, COEFFICIENT_BOUND, tolerance);
    let imaginary_hits = axis_hits(y, imaginary_basis, COEFFICIENT_BOUND, tolerance);
    let mut solutions: Vec<Zeta16> = Vec::new();
    for real in &real_hits {
        for imaginary in &imaginary_hits {
            if let Some(coefficients) = combine(real, imaginary) {
                solutions.push(coefficients);
            }
        }
    }
    let mut best: Option<Zeta16> = None;
    for candidate in &solutions {
        if best.is_none_or(|best| l1_norm(candidate) < l1_norm(&best)) {
            best = Some(*candidate);
        }
    }
    let best = best?;
    let exact = to_studs(&best);
    Some(FieldRepresentation {
        coefficients: best,
        residual: (exact.x - x).abs().max((exact.z - y).abs()),
        solution_count: solutions.len(),
    })
}
