use std::cmp::Ordering;

use num_bigint::BigInt;

use crate::end_faces::FaceEnd;
use crate::rail_scan::{
    level_scans_from_top, running_rails, scan_line_along, Interval, ScanLine, TopRailPair,
};
use brick_ldraw::exact_tree::{FlatPolygon, PlacementTree, PlanPoint};
use brick_math::exact::{Decimal, Exact, ExactRational};
use brick_math::units;

const STUD_LDU: i64 = units::STUD_LDU as i64;
const MM_PER_LDU: &str = "0.4";
const HALF: &str = "0.5";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RailProfile {
    pub part: String,
    pub section_x: String,
    pub section_z: String,
    pub section_across: String,
    pub rail_top_y: String,
    pub rail_heads: Vec<(String, String)>,
    pub rail_centre_spacing_ldu: String,
    pub inner_gauge_ldu: String,
    pub inner_gauge_mm: String,
    pub rail_head_width_ldu: String,
    pub track_width_ldu: String,
    pub rail_top_above_underside_ldu: String,
}

struct Section {
    line: ScanLine,
    pair: TopRailPair,
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum PartAxis {
    X,
    Z,
}

fn decimal(text: &str) -> Exact {
    Decimal::parse(text).expect("a constant decimal").exact()
}

fn factors_out(value: &BigInt, factor: u32) -> (BigInt, u32) {
    let zero = BigInt::from(0u32);
    let factor = BigInt::from(factor);
    let mut rest = value.clone();
    let mut count = 0;
    while &rest % &factor == zero {
        rest /= &factor;
        count += 1;
    }
    (rest, count)
}

pub fn decimal_of(value: &ExactRational) -> Option<Exact> {
    let (rest, twos) = factors_out(value.denominator(), 2);
    let (rest, fives) = factors_out(&rest, 5);
    if rest != BigInt::from(1u32) {
        return None;
    }
    let places = twos.max(fives);
    let coefficient = value.numerator() * BigInt::from(10u32).pow(places) / value.denominator();
    Decimal::parse(&format!("{coefficient}e-{places}")).map(|decimal| decimal.exact())
}

fn axis_of(normal: &PlanPoint) -> Option<PartAxis> {
    if normal.z.sign() == Ordering::Equal {
        return Some(PartAxis::X);
    }
    if normal.x.sign() == Ordering::Equal {
        return Some(PartAxis::Z);
    }
    None
}

fn midpoint(a: &PlanPoint, b: &PlanPoint) -> PlanPoint {
    let two = ExactRational::integer(2);
    PlanPoint {
        x: a.x.add(&b.x).div(&two).expect("two is not zero"),
        z: a.z.add(&b.z).div(&two).expect("two is not zero"),
    }
}

fn section_at(flat: &[FlatPolygon], end: &FaceEnd, studs_past_first: i64) -> Option<Section> {
    let inward = PlanPoint {
        x: end.outward_normal.x.neg(),
        z: end.outward_normal.z.neg(),
    };
    let centre = midpoint(&end.face[0], &end.face[1]);
    let past = ExactRational::integer(studs_past_first);
    let start = PlanPoint {
        x: centre.x.add(&inward.x.mul(&past)),
        z: centre.z.add(&inward.z.mul(&past)),
    };
    let line = scan_line_along(&start, &inward, &end.span);
    let all: Vec<&FlatPolygon> = flat.iter().collect();
    let rails = running_rails(&level_scans_from_top(&all, &line))?;
    Some(Section {
        line,
        pair: TopRailPair {
            top_y: rails.levels.first()?.clone(),
            heads: rails.heads,
        },
    })
}

fn same_interval(a: &Interval, b: &Interval) -> bool {
    a.from.compare(&b.from) == Ordering::Equal && a.to.compare(&b.to) == Ordering::Equal
}

fn runs_straight_in(first: &Section, second: &Section) -> bool {
    first.pair.top_y.compare(&second.pair.top_y) == Ordering::Equal
        && first
            .pair
            .heads
            .iter()
            .zip(&second.pair.heads)
            .all(|(a, b)| same_interval(a, b))
}

fn decimal_head(head: &Interval) -> Option<(Exact, Exact)> {
    Some((decimal_of(&head.from)?, decimal_of(&head.to)?))
}

fn middle(head: &(Exact, Exact)) -> Exact {
    head.0.add(&head.1).mul(&decimal(HALF))
}

fn absolute(value: &Exact) -> Exact {
    if value.sign() == Ordering::Less {
        value.neg()
    } else {
        value.clone()
    }
}

fn lowest_y(tree: &PlacementTree) -> Option<Exact> {
    tree.polygons
        .iter()
        .flat_map(|polygon| polygon.vertices.iter().map(|vertex| &vertex[1]))
        .fold(None, |lowest: Option<Exact>, y| match lowest {
            Some(current) if y.compare(&current) != Ordering::Greater => Some(current),
            _ => Some(y.clone()),
        })
}

pub fn rail_top_above_underside(tree: &PlacementTree, rail_top_y: &str) -> Option<f64> {
    let above = lowest_y(tree)?.sub(&decimal(rail_top_y));
    above.canonical().parse().ok()
}

fn profile_at(part: &str, lowest: &Exact, end: &FaceEnd, section: &Section) -> Option<RailProfile> {
    let along = axis_of(&end.outward_normal)?;
    let centre_x = decimal_of(&section.line.centre.x)?;
    let centre_z = decimal_of(&section.line.centre.z)?;
    let face_width = decimal_of(&match along {
        PartAxis::X => end.span[1].z.sub(&end.span[0].z),
        PartAxis::Z => end.span[1].x.sub(&end.span[0].x),
    })?;
    let near = decimal_head(&section.pair.heads[0])?;
    let far = decimal_head(&section.pair.heads[1])?;
    let inner_gauge = far.0.sub(&near.1);
    Some(RailProfile {
        part: part.to_string(),
        section_x: centre_x.canonical(),
        section_z: centre_z.canonical(),
        section_across: match along {
            PartAxis::X => "z",
            PartAxis::Z => "x",
        }
        .to_string(),
        rail_top_y: section.pair.top_y.canonical(),
        rail_heads: [&near, &far]
            .iter()
            .map(|head| (head.0.canonical(), head.1.canonical()))
            .collect(),
        rail_centre_spacing_ldu: middle(&far).sub(&middle(&near)).canonical(),
        inner_gauge_ldu: inner_gauge.canonical(),
        inner_gauge_mm: inner_gauge.mul(&decimal(MM_PER_LDU)).canonical(),
        rail_head_width_ldu: near.1.sub(&near.0).canonical(),
        track_width_ldu: absolute(&face_width).canonical(),
        rail_top_above_underside_ldu: lowest.sub(&section.pair.top_y).canonical(),
    })
}

pub fn measure_rail_profile(
    part: &str,
    tree: &PlacementTree,
    flat: &[FlatPolygon],
    ends: &[FaceEnd],
) -> Option<RailProfile> {
    let lowest = lowest_y(tree)?;
    for end in ends {
        if axis_of(&end.outward_normal).is_none() {
            continue;
        }
        let (Some(first), Some(second)) =
            (section_at(flat, end, 0), section_at(flat, end, STUD_LDU))
        else {
            continue;
        };
        if !runs_straight_in(&first, &second) {
            continue;
        }
        if let Some(profile) = profile_at(part, &lowest, end, &first) {
            return Some(profile);
        }
    }
    None
}
