use std::cmp::Ordering;

use num_bigint::BigInt;

use brick_ldraw::exact_tree::{FlatPolygon, PlanPoint};
use brick_math::exact::{Exact, ExactRational};

const SCAN_INWARD_LDU: i64 = 20;
const PAIR: usize = 2;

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
    brick_math::sort_by(&mut sorted, |a, b| a.from.compare(&b.from));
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

fn level_surface(crossed: &[(&FlatPolygon, Interval)]) -> Vec<Interval> {
    let flat: Vec<Interval> = crossed
        .iter()
        .filter(|(polygon, _)| !polygon.sloped)
        .map(|(_, interval)| interval.clone())
        .collect();
    let sloped: Vec<Interval> = crossed
        .iter()
        .filter(|(polygon, _)| polygon.sloped)
        .map(|(_, interval)| interval.clone())
        .collect();
    if sloped.is_empty() {
        return flat;
    }
    let tops = merged_intervals(&flat);
    let ridges = merged_intervals(&sloped);
    let standing = ridges
        .iter()
        .filter(|ridge| !tops.iter().any(|top| meets(top, ridge)))
        .cloned();
    let bridged = tops
        .windows(PAIR)
        .map(|pair| Interval {
            from: pair[0].to.clone(),
            to: pair[1].from.clone(),
        })
        .filter(|gap| {
            ridges.iter().any(|ridge| {
                ridge.from.compare(&gap.from) != Ordering::Greater
                    && gap.to.compare(&ridge.to) != Ordering::Greater
            })
        })
        .collect::<Vec<_>>();
    flat.into_iter().chain(standing).chain(bridged).collect()
}

pub fn level_scans_from_top(flat: &[&FlatPolygon], line: &ScanLine) -> Vec<LevelScan> {
    let crossed: Vec<(&FlatPolygon, Interval)> = flat
        .iter()
        .filter_map(|polygon| scan_intervals(&polygon.outline, line).map(|i| (*polygon, i)))
        .collect();
    let mut levels: Vec<&Exact> = crossed.iter().map(|(polygon, _)| &polygon.y).collect();
    brick_math::sort_by(&mut levels, |a, b| a.compare(b));
    levels.dedup_by(|a, b| a.compare(b) == Ordering::Equal);
    levels
        .into_iter()
        .map(|y| {
            let at: Vec<(&FlatPolygon, Interval)> = crossed
                .iter()
                .filter(|(polygon, _)| polygon.y.compare(y) == Ordering::Equal)
                .cloned()
                .collect();
            LevelScan {
                y: y.clone(),
                intervals: level_surface(&at),
            }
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

fn meets(a: &Interval, b: &Interval) -> bool {
    a.from.compare(&b.to) != Ordering::Greater && b.from.compare(&a.to) != Ordering::Greater
}

fn half_turn_image(interval: &Interval) -> Interval {
    Interval {
        from: interval.to.neg(),
        to: interval.from.neg(),
    }
}

pub fn outermost_pair(heads: &[Interval]) -> Option<[Interval; 2]> {
    if let [near, far] = heads {
        return Some([near.clone(), far.clone()]);
    }
    heads.iter().enumerate().find_map(|(at, near)| {
        heads[at + 1..]
            .iter()
            .rev()
            .find(|far| meets(near, &half_turn_image(far)))
            .map(|far| [near.clone(), far.clone()])
    })
}

fn strictly_outboard(interval: &Interval, heads: &[Interval]) -> bool {
    let (Some(first), Some(last)) = (heads.first(), heads.last()) else {
        return false;
    };
    interval.to.compare(&first.from) == Ordering::Less
        || interval.from.compare(&last.to) == Ordering::Greater
}

#[derive(Clone, Debug)]
pub struct RunningRails {
    pub levels: Vec<Exact>,
    pub rail_y: Exact,
    pub heads: [Interval; 2],
}

fn level_of(levels: &[LevelScan], head: &Interval) -> Option<Exact> {
    levels
        .iter()
        .find(|level| level.intervals.iter().any(|part| meets(part, head)))
        .map(|level| level.y.clone())
}

fn run_heads(levels: &[LevelScan]) -> Vec<Interval> {
    merged_intervals(
        &levels
            .iter()
            .flat_map(|level| level.intervals.iter().cloned())
            .collect::<Vec<_>>(),
    )
}

fn running_from(levels: &[LevelScan], run: usize) -> Option<RunningRails> {
    let mut length = run;
    let mut heads = run_heads(&levels[..length]);
    while let Some(next) = levels.get(length) {
        let added = merged_intervals(&next.intervals);
        if added.is_empty() || !added.iter().all(|part| strictly_outboard(part, &heads)) {
            break;
        }
        heads = merged_intervals(&[heads, added].concat());
        length += 1;
    }
    let used = &levels[..length];
    let rails = |rail_y: Exact, heads: [Interval; 2]| RunningRails {
        levels: used.iter().map(|level| level.y.clone()).collect(),
        rail_y,
        heads,
    };
    if let [near, far] = heads.as_slice() {
        if length == run {
            return Some(rails(levels[0].y.clone(), [near.clone(), far.clone()]));
        }
    }
    let pair = outermost_pair(&heads)?;
    let near = level_of(used, &pair[0])?;
    let far = level_of(used, &pair[1])?;
    (near.compare(&far) == Ordering::Equal).then(|| rails(near, pair))
}

pub fn running_rails(levels: &[LevelScan]) -> Option<RunningRails> {
    let run = (1..=levels.len()).find(|&length| run_heads(&levels[..length]).len() >= PAIR)?;
    running_from(levels, run)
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
    pub polygons: Vec<FlatPolygon>,
}

#[derive(Clone, Debug)]
pub struct RailSection {
    pub rail_centres: [ExactRational; 2],
    pub rail_half_spacing: ExactRational,
    pub rail_centre_offset: ExactRational,
}

fn first_pair_run(levels: &[LevelScan]) -> Option<RunningRails> {
    (1..=levels.len()).find_map(|length| {
        (0..=levels.len() - length).find_map(|start| {
            rail_pair_intervals(&run_heads(&levels[start..start + length]))
                .and_then(|_| running_from(&levels[start..], length))
        })
    })
}

pub fn rail_heads_at_end(flat: &[FlatPolygon], line: &ScanLine) -> Option<RailHeads> {
    let all: Vec<&FlatPolygon> = flat.iter().collect();
    let levels = level_scans_from_top(&all, line);
    let top_heads = levels
        .first()
        .map_or(0, |level| merged_intervals(&level.intervals).len());
    let top_run = (1..=levels.len()).find(|&length| run_heads(&levels[..length]).len() >= PAIR);
    let rails = match top_run {
        Some(length) if top_heads > PAIR || run_heads(&levels[..length]).len() == PAIR => {
            running_from(&levels, length)
        }
        _ => first_pair_run(&levels),
    }?;
    Some(RailHeads {
        top_y: rails.levels.first()?.clone(),
        polygons: rails
            .levels
            .iter()
            .flat_map(|y| {
                flat.iter()
                    .filter(|polygon| polygon.y.compare(y) == Ordering::Equal)
                    .cloned()
            })
            .collect(),
    })
}

pub fn rail_section(heads: &RailHeads, line: &ScanLine) -> Option<RailSection> {
    let polygons: Vec<&FlatPolygon> = heads.polygons.iter().collect();
    let intervals: Vec<Interval> = level_scans_from_top(&polygons, line)
        .into_iter()
        .flat_map(|level| level.intervals)
        .collect();
    let [near, far] = outermost_pair(&merged_intervals(&intervals))?;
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
        .any(|polygon| inside_polygon(&polygon.outline, point))
}
