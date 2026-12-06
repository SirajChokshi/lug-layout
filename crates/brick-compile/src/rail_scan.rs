use std::cmp::Ordering;

use num_bigint::BigInt;

use brick_ldraw::exact_tree::{FlatPolygon, PlanPoint};
use brick_math::exact::{Exact, ExactRational};

const SCAN_INWARD_LDU: i64 = 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Interval {
    pub from: ExactRational,
    pub to: ExactRational,
}

#[derive(Clone, Debug)]
pub struct ScanLine {
    pub centre: PlanPoint,
    pub normal: PlanPoint,
    pub face_span: Interval,
}

#[derive(Clone, Debug)]
pub struct LevelScan {
    pub y: Exact,
    pub intervals: Vec<Interval>,
}

#[derive(Clone, Debug)]
pub struct TopRailPair {
    pub top_y: Exact,
    pub heads: [Interval; 2],
}

struct Fraction {
    numerator: BigInt,
    denominator: BigInt,
}

struct FractionVector {
    x: Fraction,
    z: Fraction,
}

pub fn lesser(a: &ExactRational, b: &ExactRational) -> ExactRational {
    if a.compare(b) != Ordering::Greater {
        a.clone()
    } else {
        b.clone()
    }
}

pub fn greater(a: &ExactRational, b: &ExactRational) -> ExactRational {
    if a.compare(b) != Ordering::Less {
        a.clone()
    } else {
        b.clone()
    }
}

fn integer(value: i64) -> ExactRational {
    ExactRational::integer(value)
}

pub fn plan_sub(a: &PlanPoint, b: &PlanPoint) -> PlanPoint {
    PlanPoint {
        x: a.x.sub(&b.x),
        z: a.z.sub(&b.z),
    }
}

pub fn plan_cross(a: &PlanPoint, b: &PlanPoint) -> ExactRational {
    a.x.mul(&b.z).sub(&a.z.mul(&b.x))
}

fn sign_of(value: &BigInt) -> i32 {
    match value.sign() {
        num_bigint::Sign::Minus => -1,
        num_bigint::Sign::NoSign => 0,
        num_bigint::Sign::Plus => 1,
    }
}

fn fraction_of(value: &ExactRational) -> Fraction {
    Fraction {
        numerator: value.numerator().clone(),
        denominator: value.denominator().clone(),
    }
}

fn difference(a: &ExactRational, b: &ExactRational) -> Fraction {
    let (a, b) = (fraction_of(a), fraction_of(b));
    Fraction {
        numerator: &a.numerator * &b.denominator - &b.numerator * &a.denominator,
        denominator: &a.denominator * &b.denominator,
    }
}

fn between(a: &PlanPoint, b: &PlanPoint) -> FractionVector {
    FractionVector {
        x: difference(&a.x, &b.x),
        z: difference(&a.z, &b.z),
    }
}

fn fraction_cross(a: &FractionVector, b: &FractionVector) -> Fraction {
    Fraction {
        numerator: &a.x.numerator * &b.z.numerator * &a.z.denominator * &b.x.denominator
            - &a.z.numerator * &b.x.numerator * &a.x.denominator * &b.z.denominator,
        denominator: &a.x.denominator * &b.z.denominator * &a.z.denominator * &b.x.denominator,
    }
}

fn plan_vector(point: &PlanPoint) -> FractionVector {
    FractionVector {
        x: fraction_of(&point.x),
        z: fraction_of(&point.z),
    }
}

fn side_of(point: &PlanPoint, centre: &PlanPoint, normal: &FractionVector) -> i32 {
    sign_of(&fraction_cross(&between(point, centre), normal).numerator)
}

fn crossing_interval(
    polygon: &[PlanPoint],
    centre: &PlanPoint,
    normal: &PlanPoint,
) -> Option<Interval> {
    let normal_vector = plan_vector(normal);
    let sides: Vec<i32> = polygon
        .iter()
        .map(|point| side_of(point, centre, &normal_vector))
        .collect();
    if sides.iter().all(|&side| side > 0) || sides.iter().all(|&side| side < 0) {
        return None;
    }
    let mut crossings: Vec<ExactRational> = Vec::new();
    for (i, a) in polygon.iter().enumerate() {
        let b = &polygon[(i + 1) % polygon.len()];
        let edge = between(b, a);
        let to_start = between(a, centre);
        let denominator = fraction_cross(&normal_vector, &edge);
        if sign_of(&denominator.numerator) == 0 {
            continue;
        }
        let along = fraction_cross(&to_start, &normal_vector);
        let along_numerator = &along.numerator * &denominator.denominator;
        let along_denominator = &along.denominator * &denominator.numerator;
        if sign_of(&along_numerator) * sign_of(&along_denominator) < 0 {
            continue;
        }
        if sign_of(&(&along_numerator - &along_denominator)) * sign_of(&along_denominator) > 0 {
            continue;
        }
        let offset = fraction_cross(&to_start, &edge);
        if let Some(crossing) = ExactRational::new(
            offset.numerator * denominator.denominator,
            offset.denominator * denominator.numerator,
        ) {
            crossings.push(crossing);
        }
    }
    let (first, rest) = crossings.split_first()?;
    Some(Interval {
        from: rest
            .iter()
            .fold(first.clone(), |least, value| lesser(&least, value)),
        to: rest
            .iter()
            .fold(first.clone(), |most, value| greater(&most, value)),
    })
}

pub fn merged_intervals(intervals: &[Interval]) -> Vec<Interval> {
    let mut sorted: Vec<&Interval> = intervals.iter().collect();
    sorted.sort_by(|a, b| a.from.compare(&b.from));
    let mut merged: Vec<Interval> = Vec::new();
    for interval in sorted {
        match merged.last_mut() {
            Some(last) if interval.from.compare(&last.to) != Ordering::Greater => {
                last.to = greater(&last.to, &interval.to);
            }
            _ => merged.push(interval.clone()),
        }
    }
    merged
        .into_iter()
        .filter(|interval| interval.from.compare(&interval.to) == Ordering::Less)
        .collect()
}

fn offset_across(
    point: &PlanPoint,
    centre: &PlanPoint,
    normal: &PlanPoint,
    direction: &PlanPoint,
) -> ExactRational {
    plan_cross(&plan_sub(point, centre), direction)
        .div(&plan_cross(normal, direction))
        .expect("a scan normal is never parallel to its direction")
}

pub fn scan_line_along(
    start: &PlanPoint,
    direction: &PlanPoint,
    face_extremes: &[PlanPoint; 2],
) -> ScanLine {
    let normal = PlanPoint {
        x: integer(0).sub(&direction.z),
        z: direction.x.clone(),
    };
    let inward = integer(SCAN_INWARD_LDU);
    let centre = PlanPoint {
        x: start.x.add(&direction.x.mul(&inward)),
        z: start.z.add(&direction.z.mul(&inward)),
    };
    let first = offset_across(&face_extremes[0], &centre, &normal, direction);
    let second = offset_across(&face_extremes[1], &centre, &normal, direction);
    ScanLine {
        face_span: Interval {
            from: lesser(&first, &second),
            to: greater(&first, &second),
        },
        centre,
        normal,
    }
}

pub fn scan_intervals(polygon: &[PlanPoint], line: &ScanLine) -> Option<Interval> {
    let interval = crossing_interval(polygon, &line.centre, &line.normal)?;
    let clipped = Interval {
        from: greater(&interval.from, &line.face_span.from),
        to: lesser(&interval.to, &line.face_span.to),
    };
    (clipped.from.compare(&clipped.to) != Ordering::Greater).then_some(clipped)
}

pub fn crosses_scan(polygon: &FlatPolygon, line: &ScanLine) -> bool {
    scan_intervals(&polygon.outline, line).is_some()
}

pub fn level_scans_from_top(flat: &[&FlatPolygon], line: &ScanLine) -> Vec<LevelScan> {
    let crossed: Vec<(&Exact, Interval)> = flat
        .iter()
        .filter_map(|polygon| scan_intervals(&polygon.outline, line).map(|i| (&polygon.y, i)))
        .collect();
    let mut levels: Vec<&Exact> = crossed.iter().map(|(y, _)| *y).collect();
    levels.sort_by(|a, b| a.compare(b));
    levels.dedup_by(|a, b| a.compare(b) == Ordering::Equal);
    levels
        .into_iter()
        .map(|y| LevelScan {
            y: y.clone(),
            intervals: crossed
                .iter()
                .filter(|(at, _)| at.compare(y) == Ordering::Equal)
                .map(|(_, interval)| interval.clone())
                .collect(),
        })
        .collect()
}

pub fn rail_pair_intervals(intervals: &[Interval]) -> Option<[Interval; 2]> {
    let merged = merged_intervals(intervals);
    match merged.as_slice() {
        [near, far] => Some([near.clone(), far.clone()]),
        _ => None,
    }
}

pub fn top_rail_pair(levels: &[LevelScan]) -> Option<TopRailPair> {
    (1..=levels.len()).find_map(|length| {
        let run = &levels[..length];
        let intervals: Vec<Interval> = run
            .iter()
            .flat_map(|level| level.intervals.iter().cloned())
            .collect();
        rail_pair_intervals(&intervals).map(|heads| TopRailPair {
            top_y: run[0].y.clone(),
            heads,
        })
    })
}

#[derive(Clone, Debug)]
pub struct RailHeads {
    pub top_y: Exact,
    pub polygons: Vec<Vec<PlanPoint>>,
}

#[derive(Clone, Debug)]
pub struct RailSection {
    pub rail_centres: [ExactRational; 2],
    pub rail_half_spacing: ExactRational,
    pub rail_centre_offset: ExactRational,
}

pub fn rail_heads_at_end(flat: &[FlatPolygon], line: &ScanLine) -> Option<RailHeads> {
    let crossed: Vec<(&Exact, Interval)> = flat
        .iter()
        .filter_map(|polygon| scan_intervals(&polygon.outline, line).map(|i| (&polygon.y, i)))
        .collect();
    let mut levels: Vec<&Exact> = crossed.iter().map(|(y, _)| *y).collect();
    levels.sort_by(|a, b| a.compare(b));
    levels.dedup_by(|a, b| a.compare(b) == Ordering::Equal);
    let intervals_at = |y: &Exact| -> Vec<Interval> {
        crossed
            .iter()
            .filter(|(at, _)| at.compare(y) == Ordering::Equal)
            .map(|(_, interval)| interval.clone())
            .collect()
    };
    for length in 1..=levels.len() {
        for start in 0..=levels.len() - length {
            let run = &levels[start..start + length];
            let intervals: Vec<Interval> = run.iter().flat_map(|y| intervals_at(y)).collect();
            if rail_pair_intervals(&intervals).is_none() {
                continue;
            }
            return Some(RailHeads {
                top_y: run[0].clone(),
                polygons: run
                    .iter()
                    .flat_map(|y| {
                        flat.iter()
                            .filter(|polygon| polygon.y.compare(y) == Ordering::Equal)
                            .map(|polygon| polygon.outline.clone())
                    })
                    .collect(),
            });
        }
    }
    None
}

pub fn rail_section(heads: &RailHeads, line: &ScanLine) -> Option<RailSection> {
    let intervals: Vec<Interval> = heads
        .polygons
        .iter()
        .filter_map(|polygon| scan_intervals(polygon, line))
        .collect();
    let [near, far] = rail_pair_intervals(&intervals)?;
    let two = integer(2);
    let middle = |interval: &Interval| {
        interval
            .from
            .add(&interval.to)
            .div(&two)
            .expect("two is not zero")
    };
    let near_centre = middle(&near);
    let far_centre = middle(&far);
    Some(RailSection {
        rail_half_spacing: far_centre
            .sub(&near_centre)
            .div(&two)
            .expect("two is not zero"),
        rail_centre_offset: far_centre
            .add(&near_centre)
            .div(&two)
            .expect("two is not zero"),
        rail_centres: [near_centre, far_centre],
    })
}

fn inside_polygon(polygon: &[PlanPoint], point: &PlanPoint) -> bool {
    let mut inside = false;
    let count = polygon.len();
    for i in 0..count {
        let a = &polygon[i];
        let b = &polygon[(i + count - 1) % count];
        let a_above = a.z.compare(&point.z) == Ordering::Greater;
        let b_above = b.z.compare(&point.z) == Ordering::Greater;
        if a_above == b_above {
            continue;
        }
        let crossing_x =
            b.x.sub(&a.x)
                .mul(&point.z.sub(&a.z))
                .div(&b.z.sub(&a.z))
                .expect("an edge that crosses a level is not level")
                .add(&a.x);
        if point.x.compare(&crossing_x) == Ordering::Less {
            inside = !inside;
        }
    }
    inside
}

pub fn on_rail_head(heads: &RailHeads, point: &PlanPoint) -> bool {
    heads
        .polygons
        .iter()
        .any(|polygon| inside_polygon(polygon, point))
}
