use std::cmp::Ordering;
use std::f64::consts::PI;

use num_bigint::BigInt;

use crate::rail_scan::{
    crosses_scan, level_scans_from_top, merged_intervals, scan_line_along, Interval, ScanLine,
};
use brick_ldraw::exact_tree::{FlatPolygon, PlanPoint};
use brick_math::exact::{Decimal, ExactRational};
use brick_math::identify::{IDENTIFY_TEN_THOUSANDTHS, TEN_THOUSANDTHS_PER_LDU};
use brick_math::trig::{cos, sin};

const SCAN_LEAD_LDU: i64 = 20;
const BANDS_PER_PAIR: usize = 2;

#[derive(Clone, Debug)]
pub struct MeasuredRail {
    pub part: String,
    pub band_ends: Vec<ExactRational>,
}

#[derive(Clone, Debug)]
pub struct EndFaceLine {
    pub centre: PlanPoint,
    pub outward: f64,
    pub extremes: [PlanPoint; 2],
    pub rail_ends: Vec<[PlanPoint; 2]>,
}

#[derive(Clone, Debug)]
pub enum RailReason {
    NoRailHead,
    BandCount(usize),
    Identified,
    Ambiguous(usize),
    Unmatched(Option<(String, ExactRational)>),
}

#[derive(Clone, Debug)]
pub struct EndRail {
    pub rail_part: Option<String>,
    pub color: Option<u32>,
    pub unmeasured_color: Option<Vec<Option<u32>>>,
    pub bands: Vec<Interval>,
    pub deviation: Option<ExactRational>,
    pub reason: RailReason,
}

pub fn residual_limit() -> ExactRational {
    ExactRational::ratio(
        IDENTIFY_TEN_THOUSANDTHS as i64,
        TEN_THOUSANDTHS_PER_LDU as i64,
    )
    .expect("the residual limit is a ratio of ten-thousandths")
}

pub fn rational_from_f64(value: f64) -> ExactRational {
    if value == 0.0 || !value.is_finite() {
        return ExactRational::integer(0);
    }
    let bits = value.to_bits();
    let negative = bits >> 63 == 1;
    let exponent = i64::try_from((bits >> 52) & 0x7ff).unwrap_or(0);
    let fraction = bits & ((1u64 << 52) - 1);
    let (mantissa, power) = if exponent == 0 {
        (fraction, -1074)
    } else {
        (fraction | (1u64 << 52), exponent - 1075)
    };
    let mantissa = BigInt::from(mantissa);
    let signed = if negative { -mantissa } else { mantissa };
    let (numerator, denominator) = if power >= 0 {
        (signed << power.unsigned_abs(), BigInt::from(1u32))
    } else {
        (signed, BigInt::from(1u32) << power.unsigned_abs())
    };
    ExactRational::new(numerator, denominator).expect("a power of two is never zero")
}

pub fn measured_rails(profiles: &[(String, Vec<(String, String)>)]) -> Vec<MeasuredRail> {
    let mut seen: Vec<String> = Vec::new();
    let mut rails = Vec::new();
    for (part, heads) in profiles {
        let key = heads
            .iter()
            .map(|(from, to)| format!("{from} {to}"))
            .collect::<Vec<_>>()
            .join(" ");
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        rails.push(MeasuredRail {
            part: part.clone(),
            band_ends: heads
                .iter()
                .flat_map(|(from, to)| [from, to])
                .map(|text| {
                    ExactRational::from_exact(
                        &Decimal::parse(text)
                            .expect("a measured rail head is a decimal")
                            .exact(),
                    )
                })
                .collect(),
        });
    }
    rails
}

fn absolute(value: &ExactRational) -> ExactRational {
    if value.sign() == Ordering::Less {
        value.neg()
    } else {
        value.clone()
    }
}

fn face_frame(face: &EndFaceLine) -> (PlanPoint, PlanPoint) {
    let inward = face.outward + PI;
    let direction = PlanPoint {
        x: rational_from_f64(cos(inward)),
        z: rational_from_f64(sin(inward)),
    };
    let lead = ExactRational::integer(SCAN_LEAD_LDU);
    let start = PlanPoint {
        x: face.centre.x.sub(&direction.x.mul(&lead)),
        z: face.centre.z.sub(&direction.z.mul(&lead)),
    };
    (start, direction)
}

fn face_scan(face: &EndFaceLine) -> ScanLine {
    let (start, direction) = face_frame(face);
    scan_line_along(&start, &direction, &face.extremes)
}

pub fn face_bands(flat: &[FlatPolygon], face: &EndFaceLine) -> Vec<Interval> {
    let (start, direction) = face_frame(face);
    let line = scan_line_along(&start, &direction, &face.extremes);
    if !face.rail_ends.is_empty() {
        return merged_intervals(
            &face
                .rail_ends
                .iter()
                .map(|ends| {
                    let line = scan_line_along(&start, &direction, ends);
                    line.face_span
                })
                .collect::<Vec<_>>(),
        );
    }
    let all: Vec<&FlatPolygon> = flat.iter().collect();
    let levels = level_scans_from_top(&all, &line);
    let heads = levels
        .first()
        .map(|top| merged_intervals(&top.intervals))
        .unwrap_or_default();
    outermost_each_side(heads)
}

fn outermost_each_side(heads: Vec<Interval>) -> Vec<Interval> {
    let below = heads
        .iter()
        .filter(|head| head.to.sign() == Ordering::Less)
        .count();
    let above = heads
        .iter()
        .filter(|head| head.from.sign() == Ordering::Greater)
        .count();
    let last = heads.len().saturating_sub(1);
    heads
        .into_iter()
        .enumerate()
        .filter(|(at, head)| {
            if head.to.sign() == Ordering::Less {
                below == 1 || *at == 0
            } else if head.from.sign() == Ordering::Greater {
                above == 1 || *at == last
            } else {
                true
            }
        })
        .map(|(_, head)| head)
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FaceColor {
    NoHead,
    Read(u32),
    Unmeasured(Vec<Option<u32>>),
}

impl FaceColor {
    fn split(self) -> (Option<u32>, Option<Vec<Option<u32>>>) {
        match self {
            FaceColor::NoHead => (None, None),
            FaceColor::Read(color) => (Some(color), None),
            FaceColor::Unmeasured(colors) => (None, Some(colors)),
        }
    }
}

pub fn face_rail_color(flat: &[FlatPolygon], face: &EndFaceLine, contacts: &[u32]) -> FaceColor {
    let line = face_scan(face);
    let crossing: Vec<&FlatPolygon> = flat
        .iter()
        .filter(|polygon| crosses_scan(polygon, &line))
        .collect();
    let Some(top) = crossing
        .iter()
        .map(|polygon| &polygon.y)
        .min_by(|a, b| a.compare(b))
    else {
        return FaceColor::NoHead;
    };
    let mut colors: Vec<Option<u32>> = crossing
        .iter()
        .filter(|polygon| polygon.y.compare(top) == Ordering::Equal)
        .map(|polygon| polygon.color)
        .collect();
    brick_math::sort(&mut colors);
    colors.dedup();
    if let [Some(only)] = colors.as_slice() {
        return FaceColor::Read(*only);
    }
    let conductors: Vec<u32> = colors
        .iter()
        .flatten()
        .copied()
        .filter(|color| contacts.contains(color))
        .collect();
    match conductors.as_slice() {
        [conductor] => FaceColor::Read(*conductor),
        _ => FaceColor::Unmeasured(colors),
    }
}

pub fn closed_under_half_turn(bands: &[Interval]) -> Vec<Interval> {
    let residual = residual_limit();
    let images = bands.iter().map(|band| Interval {
        from: band.to.neg(),
        to: band.from.neg(),
    });
    let mut all: Vec<Interval> = bands.iter().cloned().chain(images).collect();
    brick_math::sort_by(&mut all, |a, b| a.from.compare(&b.from));
    let mut closed: Vec<Interval> = Vec::new();
    for band in all {
        match closed.last_mut() {
            Some(last) if band.from.sub(&last.to).compare(&residual) != Ordering::Greater => {
                if band.to.compare(&last.to) == Ordering::Greater {
                    last.to = band.to;
                }
            }
            _ => closed.push(band),
        }
    }
    closed
}

pub fn end_face_bands(flat: &[FlatPolygon], face: &EndFaceLine) -> Vec<Interval> {
    closed_under_half_turn(&face_bands(flat, face))
}

fn largest_deviation(bands: &[Interval], rail: &MeasuredRail) -> ExactRational {
    bands
        .iter()
        .flat_map(|band| [&band.from, &band.to])
        .enumerate()
        .fold(ExactRational::integer(0), |largest, (at, end)| {
            let deviation = absolute(&end.sub(rail.band_ends.get(at).unwrap_or(end)));
            if deviation.compare(&largest) == Ordering::Greater {
                deviation
            } else {
                largest
            }
        })
}

pub fn identify_end_rail(
    flat: &[FlatPolygon],
    face: &EndFaceLine,
    rails: &[MeasuredRail],
    contacts: &[u32],
) -> EndRail {
    let raw = face_bands(flat, face);
    if raw.is_empty() {
        return EndRail {
            rail_part: None,
            color: None,
            unmeasured_color: None,
            bands: Vec::new(),
            deviation: None,
            reason: RailReason::NoRailHead,
        };
    }
    let bands = closed_under_half_turn(&raw);
    let (color, unmeasured_color) = face_rail_color(flat, face, contacts).split();
    if bands.len() != BANDS_PER_PAIR {
        let count = bands.len();
        return EndRail {
            rail_part: None,
            color,
            unmeasured_color: unmeasured_color.clone(),
            bands,
            deviation: None,
            reason: RailReason::BandCount(count),
        };
    }
    let residual = residual_limit();
    let deviations: Vec<(&MeasuredRail, ExactRational)> = rails
        .iter()
        .map(|rail| (rail, largest_deviation(&bands, rail)))
        .collect();
    let within: Vec<&(&MeasuredRail, ExactRational)> = deviations
        .iter()
        .filter(|(_, deviation)| deviation.compare(&residual) != Ordering::Greater)
        .collect();
    if let [only] = within.as_slice() {
        return EndRail {
            rail_part: Some(only.0.part.clone()),
            color,
            unmeasured_color: unmeasured_color.clone(),
            bands,
            deviation: Some(only.1.clone()),
            reason: RailReason::Identified,
        };
    }
    if within.len() > 1 {
        let count = within.len();
        return EndRail {
            rail_part: None,
            color,
            unmeasured_color: unmeasured_color.clone(),
            bands,
            deviation: None,
            reason: RailReason::Ambiguous(count),
        };
    }
    let mut sorted: Vec<&(&MeasuredRail, ExactRational)> = deviations.iter().collect();
    brick_math::sort_by(&mut sorted, |a, b| a.1.compare(&b.1));
    let nearest = sorted
        .first()
        .map(|(rail, deviation)| (rail.part.clone(), deviation.clone()));
    EndRail {
        rail_part: None,
        color,
        unmeasured_color,
        bands,
        deviation: None,
        reason: RailReason::Unmatched(nearest),
    }
}

pub fn midpoint_of(extremes: &[PlanPoint; 2]) -> PlanPoint {
    let two = ExactRational::integer(2);
    PlanPoint {
        x: extremes[0]
            .x
            .add(&extremes[1].x)
            .div(&two)
            .expect("two is not zero"),
        z: extremes[0]
            .z
            .add(&extremes[1].z)
            .div(&two)
            .expect("two is not zero"),
    }
}
