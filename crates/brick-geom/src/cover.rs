use num_bigint::{BigInt, Sign};
use num_traits::ToPrimitive;

const CERTIFIED_MAGNITUDE: f64 = f64::from_bits((1021u64 + 1023) << 52);
const EXPONENT_MASK: u64 = 0x7ff;
const EXPONENT_BIAS_WITH_MANTISSA: i32 = 1075;
const SUBNORMAL_EXPONENT: i32 = -1074;
const FRACTION_MASK: u64 = 0xf_ffff_ffff_ffff;
const HIDDEN_BIT: u64 = 0x10_0000_0000_0000;
const SAFE_BITS: u64 = 60;

pub const UNDECIDED: i32 = -1;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
}

impl Rect {
    pub fn values(self) -> [f64; 4] {
        [self.min_x, self.min_z, self.max_x, self.max_z]
    }

    fn meets(self, other: Rect) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn inside(self, cover: Rect) -> bool {
        self.min_x >= cover.min_x
            && self.min_z >= cover.min_z
            && self.max_x <= cover.max_x
            && self.max_z <= cover.max_z
    }
}

fn certified_edge(edge: f64, grow: f64) -> Option<f64> {
    let grown = edge + grow;
    if edge.abs() > CERTIFIED_MAGNITUDE || grow.abs() > CERTIFIED_MAGNITUDE {
        return None;
    }
    if edge.is_nan() || grow.is_nan() || !grown.is_finite() {
        return None;
    }
    let back = grown - edge;
    if edge - (grown - back) + (grow - back) != 0.0 {
        return None;
    }
    Some(grown)
}

fn grow(cover: Rect, by: f64) -> Option<Rect> {
    Some(Rect {
        min_x: certified_edge(cover.min_x, -by)?,
        min_z: certified_edge(cover.min_z, -by)?,
        max_x: certified_edge(cover.max_x, by)?,
        max_z: certified_edge(cover.max_z, by)?,
    })
}

fn subtract(from: &[Rect], into: &mut Vec<Rect>, cut: Rect) {
    into.clear();
    for &piece in from {
        if !piece.meets(cut) {
            into.push(piece);
            continue;
        }
        if piece.min_x < cut.min_x {
            into.push(Rect {
                max_x: cut.min_x,
                ..piece
            });
        }
        if cut.max_x < piece.max_x {
            into.push(Rect {
                min_x: cut.max_x,
                ..piece
            });
        }
        let min_x = if piece.min_x > cut.min_x {
            piece.min_x
        } else {
            cut.min_x
        };
        let max_x = if piece.max_x < cut.max_x {
            piece.max_x
        } else {
            cut.max_x
        };
        if piece.min_z < cut.min_z {
            into.push(Rect {
                min_x,
                min_z: piece.min_z,
                max_x,
                max_z: cut.min_z,
            });
        }
        if cut.max_z < piece.max_z {
            into.push(Rect {
                min_x,
                min_z: cut.max_z,
                max_x,
                max_z: piece.max_z,
            });
        }
    }
}

fn as_f64(value: &BigInt) -> f64 {
    ToPrimitive::to_f64(value).unwrap_or(f64::NAN)
}

fn ceil_div(numerator: &BigInt, denominator: &BigInt) -> BigInt {
    let quotient = numerator / denominator;
    if &quotient * denominator < *numerator {
        quotient + 1
    } else {
        quotient
    }
}

fn mantissa_parts(value: f64) -> (u64, bool, i32) {
    let bits = value.to_bits();
    let negative = bits >> 63 == 1;
    let biased = ((bits >> 52) & EXPONENT_MASK) as i32;
    let fraction = bits & FRACTION_MASK;
    let mantissa = fraction | if biased == 0 { 0 } else { HIDDEN_BIT };
    let exponent = if biased == 0 {
        SUBNORMAL_EXPONENT
    } else {
        biased - EXPONENT_BIAS_WITH_MANTISSA
    };
    (mantissa, negative, exponent)
}

fn dyadic_exponent(value: f64) -> i32 {
    if value == 0.0 {
        return 0;
    }
    let (mantissa, _, exponent) = mantissa_parts(value);
    exponent + mantissa.trailing_zeros() as i32
}

fn odd_mantissa(value: f64) -> i64 {
    if value == 0.0 {
        return 0;
    }
    let (mantissa, negative, _) = mantissa_parts(value);
    let odd = (mantissa >> mantissa.trailing_zeros()) as i64;
    if negative {
        -odd
    } else {
        odd
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ExactRect {
    min_x: BigInt,
    min_z: BigInt,
    max_x: BigInt,
    max_z: BigInt,
}

impl ExactRect {
    fn overlaps(&self, other: &ExactRect) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn grown(&self, by: &BigInt) -> ExactRect {
        ExactRect {
            min_x: &self.min_x - by,
            min_z: &self.min_z - by,
            max_x: &self.max_x + by,
            max_z: &self.max_z + by,
        }
    }
}

struct Frame {
    shift: u32,
}

impl Frame {
    fn new<'a>(values: impl IntoIterator<Item = &'a f64>) -> Frame {
        let lowest = values
            .into_iter()
            .map(|&v| dyadic_exponent(v))
            .fold(0, i32::min);
        Frame {
            shift: u32::try_from(1 - lowest).unwrap_or(0),
        }
    }

    fn of(&self, value: f64) -> BigInt {
        let exponent = dyadic_exponent(value) + self.shift as i32;
        BigInt::from(odd_mantissa(value)) << u32::try_from(exponent).unwrap_or(0)
    }

    fn rect(&self, rect: Rect) -> ExactRect {
        ExactRect {
            min_x: self.of(rect.min_x),
            min_z: self.of(rect.min_z),
            max_x: self.of(rect.max_x),
            max_z: self.of(rect.max_z),
        }
    }

    fn unscaled(&self, value: &BigInt, shift: u32) -> f64 {
        let drop = value.bits().max(1).saturating_sub(SAFE_BITS) as u32;
        as_f64(&(value >> drop)) * pow2(drop as i32 - shift as i32)
    }

    fn to_ldu(&self, value: &BigInt) -> f64 {
        self.unscaled(value, self.shift)
    }

    fn scaled_area(&self, value: &BigInt, units: UnitScale) -> f64 {
        (self.unscaled(value, 2 * self.shift) * units.area_numerator as f64)
            / units.area_denominator as f64
    }

    fn ceil_length(&self, value: &BigInt, units: UnitScale) -> f64 {
        let numerator = value * units.length_numerator;
        as_f64(&ceil_div(&numerator, &(BigInt::from(1) << self.shift))) / units.length_divisor
    }

    fn ceil_area(&self, value: &BigInt, units: UnitScale) -> f64 {
        let numerator = value * units.area_numerator;
        let denominator = BigInt::from(units.area_denominator) << (2 * self.shift);
        as_f64(&ceil_div(&numerator, &denominator))
    }
}

fn pow2(exponent: i32) -> f64 {
    if exponent > 1023 {
        2f64.powi(1023) * pow2(exponent - 1023)
    } else if exponent < -1022 {
        f64::MIN_POSITIVE * pow2(exponent + 1022)
    } else {
        f64::from_bits(((exponent + 1023) as u64) << 52)
    }
}

fn exact_uncovered(subject: &ExactRect, covers: &[ExactRect]) -> Vec<ExactRect> {
    let mut remaining = vec![subject.clone()];
    let mut next = Vec::new();
    for cover in covers {
        next.clear();
        for piece in &remaining {
            if !piece.overlaps(cover) {
                next.push(piece.clone());
                continue;
            }
            if piece.min_x < cover.min_x {
                next.push(ExactRect {
                    max_x: cover.min_x.clone(),
                    ..piece.clone()
                });
            }
            if cover.max_x < piece.max_x {
                next.push(ExactRect {
                    min_x: cover.max_x.clone(),
                    ..piece.clone()
                });
            }
            let min_x = piece.min_x.clone().max(cover.min_x.clone());
            let max_x = piece.max_x.clone().min(cover.max_x.clone());
            if piece.min_z < cover.min_z {
                next.push(ExactRect {
                    min_x: min_x.clone(),
                    max_x: max_x.clone(),
                    min_z: piece.min_z.clone(),
                    max_z: cover.min_z.clone(),
                });
            }
            if cover.max_z < piece.max_z {
                next.push(ExactRect {
                    min_x,
                    max_x,
                    min_z: cover.max_z.clone(),
                    max_z: piece.max_z.clone(),
                });
            }
        }
        std::mem::swap(&mut remaining, &mut next);
        if remaining.is_empty() {
            break;
        }
    }
    remaining
}

fn exact_covered_within(subject: &ExactRect, covers: &[ExactRect], grow: &BigInt) -> bool {
    let grown: Vec<ExactRect> = covers.iter().map(|cover| cover.grown(grow)).collect();
    exact_uncovered(subject, &grown).is_empty()
}

fn exact_reach(subject: &ExactRect, covers: &[ExactRect]) -> BigInt {
    let zero = BigInt::from(0);
    let two = BigInt::from(2);
    let mut candidates = vec![zero.clone()];
    let mut add = |value: BigInt| {
        if value.sign() == Sign::Plus && !candidates.contains(&value) {
            candidates.push(value);
        }
    };
    for (i, cover) in covers.iter().enumerate() {
        for (low, high, cover_low, cover_high) in [
            (&subject.min_x, &subject.max_x, &cover.min_x, &cover.max_x),
            (&subject.min_z, &subject.max_z, &cover.min_z, &cover.max_z),
        ] {
            add(cover_low - low);
            add(high - cover_high);
            add(cover_low - high);
            add(low - cover_high);
        }
        for other in &covers[i + 1..] {
            add((&other.min_x - &cover.max_x) / &two);
            add((&cover.min_x - &other.max_x) / &two);
            add((&other.min_z - &cover.max_z) / &two);
            add((&cover.min_z - &other.max_z) / &two);
        }
    }
    let covering = candidates
        .iter()
        .filter(|reach| exact_covered_within(subject, covers, reach))
        .min()
        .cloned();
    covering.unwrap_or_else(|| candidates.into_iter().max().unwrap_or(zero))
}

fn exact_nearest(subject: &ExactRect, covers: &[ExactRect]) -> BigInt {
    let zero = BigInt::from(0);
    covers
        .iter()
        .map(|cover| {
            let gap_x = (&cover.min_x - &subject.max_x)
                .max(&subject.min_x - &cover.max_x)
                .max(zero.clone());
            let gap_z = (&cover.min_z - &subject.max_z)
                .max(&subject.min_z - &cover.max_z)
                .max(zero.clone());
            gap_x.max(gap_z)
        })
        .min()
        .unwrap_or(zero)
}

fn exact_area(pieces: &[ExactRect]) -> BigInt {
    pieces.iter().fold(BigInt::from(0), |sum, piece| {
        sum + (&piece.max_x - &piece.min_x) * (&piece.max_z - &piece.min_z)
    })
}

fn scaled_frame(
    subjects: &[Rect],
    covers: &[Rect],
    extra: f64,
) -> (Frame, Vec<ExactRect>, Vec<ExactRect>) {
    let values = subjects
        .iter()
        .chain(covers)
        .flat_map(|rect| [rect.min_x, rect.min_z, rect.max_x, rect.max_z])
        .chain(std::iter::once(extra))
        .collect::<Vec<f64>>();
    let frame = Frame::new(values.iter());
    let subjects = subjects.iter().map(|&rect| frame.rect(rect)).collect();
    let covers = covers.iter().map(|&rect| frame.rect(rect)).collect();
    (frame, subjects, covers)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lattice {
    shift: u32,
}

impl Lattice {
    pub fn of(values: impl IntoIterator<Item = f64>) -> Lattice {
        let values: Vec<f64> = values
            .into_iter()
            .map(|value| if value.is_finite() { value } else { 0.0 })
            .collect();
        Lattice {
            shift: Frame::new(values.iter()).shift,
        }
    }

    pub fn int(&self, value: f64) -> BigInt {
        let value = if value.is_finite() { value } else { 0.0 };
        Frame { shift: self.shift }.of(value)
    }

    pub fn one(&self) -> BigInt {
        BigInt::from(1) << self.shift
    }

    pub fn rect(&self, rect: Rect) -> [BigInt; 4] {
        let exact = Frame { shift: self.shift }.rect(if rect.finite() {
            rect
        } else {
            Rect {
                min_x: 0.0,
                min_z: 0.0,
                max_x: 0.0,
                max_z: 0.0,
            }
        });
        [exact.min_x, exact.min_z, exact.max_x, exact.max_z]
    }
}

impl Rect {
    pub fn finite(self) -> bool {
        self.values().iter().all(|value| value.is_finite())
    }
}

pub fn certified_cover(cover: Rect, by: f64) -> Option<Rect> {
    grow(cover, by)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExactArea {
    pub min_x: BigInt,
    pub min_z: BigInt,
    pub max_x: BigInt,
    pub max_z: BigInt,
}

impl ExactArea {
    fn of(rect: &ExactRect) -> ExactArea {
        ExactArea {
            min_x: rect.min_x.clone(),
            min_z: rect.min_z.clone(),
            max_x: rect.max_x.clone(),
            max_z: rect.max_z.clone(),
        }
    }

    fn int(&self) -> ExactRect {
        ExactRect {
            min_x: self.min_x.clone(),
            min_z: self.min_z.clone(),
            max_x: self.max_x.clone(),
            max_z: self.max_z.clone(),
        }
    }
}

pub fn uncovered_areas(subject: &ExactArea, covers: &[ExactArea]) -> Vec<ExactArea> {
    let covers: Vec<ExactRect> = covers.iter().map(ExactArea::int).collect();
    exact_uncovered(&subject.int(), &covers)
        .iter()
        .filter(|piece| piece.min_x < piece.max_x && piece.min_z < piece.max_z)
        .map(ExactArea::of)
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Held {
    Kept,
    Unsettled,
    Off,
    Over(f64),
}

pub const OVERHANG_FLOATS: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UnitScale {
    pub length_numerator: i64,
    pub length_divisor: f64,
    pub area_numerator: i64,
    pub area_denominator: i64,
}

#[derive(Debug, Default)]
pub struct Cover {
    covers: Vec<Rect>,
    grown: Vec<Rect>,
    grown_by: Option<f64>,
    grown_certified: bool,
    pieces: Vec<Rect>,
    spare: Vec<Rect>,
    candidates: Vec<f64>,
}

impl Cover {
    pub fn new(covers: Vec<Rect>) -> Cover {
        Cover {
            covers,
            ..Cover::default()
        }
    }

    pub fn pieces(&self) -> &[Rect] {
        &self.pieces
    }

    fn certify(&mut self, by: f64) -> bool {
        if self
            .grown_by
            .is_some_and(|known| known.to_bits() == by.to_bits())
        {
            return self.grown_certified;
        }
        self.grown.clear();
        self.grown_certified = true;
        for &cover in &self.covers {
            match grow(cover, by) {
                Some(grown) => self.grown.push(grown),
                None => {
                    self.grown_certified = false;
                    break;
                }
            }
        }
        self.grown_by = Some(by);
        self.grown_certified
    }

    pub fn uncovered(&mut self, subject: Rect, by: f64) -> i32 {
        if !self.certify(by) {
            return UNDECIDED;
        }
        self.pieces.clear();
        if subject.min_x < subject.max_x
            && subject.min_z < subject.max_z
            && self.grown.iter().any(|&cover| subject.inside(cover))
        {
            return 0;
        }
        self.pieces.push(subject);
        for &cut in &self.grown {
            if self.pieces.is_empty() {
                break;
            }
            subtract(&self.pieces, &mut self.spare, cut);
            std::mem::swap(&mut self.pieces, &mut self.spare);
        }
        i32::try_from(self.pieces.len()).unwrap_or(i32::MAX)
    }

    pub fn fits_exactly(&self, subject: Rect, by: f64) -> bool {
        let (frame, subjects, covers) = scaled_frame(&[subject], &self.covers, by);
        exact_covered_within(&subjects[0], &covers, &frame.of(by))
    }

    pub fn overhangs(&mut self, subjects: &[Rect], by: f64) -> bool {
        subjects
            .iter()
            .any(|&subject| self.overhangs_one(subject, by))
    }

    pub fn overhangs_one(&mut self, subject: Rect, by: f64) -> bool {
        match self.uncovered(subject, by) {
            UNDECIDED => !self.fits_exactly(subject, by),
            pieces => pieces != 0,
        }
    }

    pub fn entirely_beyond(&self, subjects: &[Rect], by: f64) -> bool {
        !subjects.is_empty()
            && subjects.iter().all(|subject| {
                subject.values().iter().all(|value| value.is_finite())
                    && self.covers.iter().all(|cover| {
                        subject.min_x > cover.max_x + by
                            || subject.max_x < cover.min_x - by
                            || subject.min_z > cover.max_z + by
                            || subject.max_z < cover.min_z - by
                    })
            })
    }

    fn overlaps_any(&self, subject: Rect) -> bool {
        self.covers.iter().any(|&cover| subject.meets(cover))
    }

    fn difference(&mut self, a: f64, less: f64, halved: bool) -> bool {
        let q = -less;
        if a.abs()
            .partial_cmp(&CERTIFIED_MAGNITUDE)
            .is_none_or(|o| o.is_gt())
            || q.abs()
                .partial_cmp(&CERTIFIED_MAGNITUDE)
                .is_none_or(|o| o.is_gt())
        {
            return false;
        }
        let s = a + q;
        let bb = s - a;
        if a - (s - bb) + (q - bb) != 0.0 {
            return false;
        }
        let value = if halved { s / 2.0 } else { s };
        if halved && value * 2.0 != s {
            return false;
        }
        if value > 0.0 {
            self.candidates.push(value);
        }
        true
    }

    fn certified_reach(&mut self, subject: Rect) -> Option<f64> {
        self.candidates.clear();
        self.candidates.push(0.0);
        for i in 0..self.covers.len() {
            let cover = self.covers[i];
            let kept = self.difference(cover.min_x, subject.min_x, false)
                && self.difference(subject.max_x, cover.max_x, false)
                && self.difference(cover.min_x, subject.max_x, false)
                && self.difference(subject.min_x, cover.max_x, false)
                && self.difference(cover.min_z, subject.min_z, false)
                && self.difference(subject.max_z, cover.max_z, false)
                && self.difference(cover.min_z, subject.max_z, false)
                && self.difference(subject.min_z, cover.max_z, false);
            if !kept {
                return None;
            }
            for j in i + 1..self.covers.len() {
                let other = self.covers[j];
                let kept = self.difference(other.min_x, cover.max_x, true)
                    && self.difference(cover.min_x, other.max_x, true)
                    && self.difference(other.min_z, cover.max_z, true)
                    && self.difference(cover.min_z, other.max_z, true);
                if !kept {
                    return None;
                }
            }
        }
        let candidates = std::mem::take(&mut self.candidates);
        let mut covering = f64::INFINITY;
        let mut largest = 0.0;
        let mut decided = true;
        for &candidate in &candidates {
            largest = f64::max(largest, candidate);
            if candidate.partial_cmp(&covering) != Some(std::cmp::Ordering::Less) {
                continue;
            }
            match self.uncovered(subject, candidate) {
                UNDECIDED => {
                    decided = false;
                    break;
                }
                0 => covering = candidate,
                _ => {}
            }
        }
        self.candidates = candidates;
        decided.then_some(if covering == f64::INFINITY {
            largest
        } else {
            covering
        })
    }

    pub fn held(&mut self, subjects: &[Rect], by: f64, footing: bool) -> Held {
        if by.partial_cmp(&0.0).is_none_or(|o| o.is_lt()) {
            return Held::Unsettled;
        }
        let mut uncovered = false;
        let mut on_cover = false;
        for &subject in subjects {
            match self.uncovered(subject, by) {
                UNDECIDED => return Held::Unsettled,
                0 => {}
                _ => uncovered = true,
            }
            if self.overlaps_any(subject) {
                on_cover = true;
            }
            if !footing {
                break;
            }
        }
        if !uncovered {
            return Held::Kept;
        }
        if !on_cover {
            return Held::Off;
        }
        let mut reach = f64::NEG_INFINITY;
        for &subject in subjects {
            let Some(found) = self.certified_reach(subject) else {
                return Held::Unsettled;
            };
            reach = f64::max(reach, found);
            if !footing {
                break;
            }
        }
        Held::Over(reach)
    }

    pub fn overhang(
        &self,
        subjects: &[Rect],
        by: f64,
        grow_allowed: bool,
        units: UnitScale,
    ) -> Option<[f64; OVERHANG_FLOATS]> {
        if subjects.is_empty() {
            return None;
        }
        if grow_allowed
            && subjects.iter().all(|&subject| {
                subject.min_x < subject.max_x
                    && subject.min_z < subject.max_z
                    && self.covers.iter().any(|&cover| subject.inside(cover))
            })
        {
            return None;
        }
        let (frame, subject_exact, cover_exact) = scaled_frame(subjects, &self.covers, by);
        let grow = frame.of(by);
        if subject_exact
            .iter()
            .all(|subject| exact_covered_within(subject, &cover_exact, &grow))
        {
            return None;
        }
        let reach = subject_exact
            .iter()
            .map(|subject| exact_reach(subject, &cover_exact))
            .max()
            .unwrap_or(BigInt::from(0));
        let nearest = subject_exact
            .iter()
            .map(|subject| exact_nearest(subject, &cover_exact))
            .min()
            .unwrap_or(BigInt::from(0));
        let off_area = subject_exact.iter().fold(BigInt::from(0), |sum, subject| {
            sum + exact_area(&exact_uncovered(subject, &cover_exact))
        });
        let entirely_off = !subject_exact
            .iter()
            .any(|subject| cover_exact.iter().any(|cover| cover.overlaps(subject)));
        Some([
            frame.to_ldu(&reach),
            frame.ceil_length(&reach, units),
            frame.to_ldu(&nearest),
            frame.ceil_area(&off_area, units),
            if entirely_off { 1.0 } else { 0.0 },
            frame.scaled_area(&off_area, units),
        ])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(min_x: f64, min_z: f64, max_x: f64, max_z: f64) -> Rect {
        Rect {
            min_x,
            min_z,
            max_x,
            max_z,
        }
    }

    #[test]
    fn two_butted_covers_cover_a_box_across_their_seam() {
        let mut cover = Cover::new(vec![
            rect(0.0, 0.0, 100.0, 100.0),
            rect(100.0, 0.0, 200.0, 100.0),
        ]);
        assert_eq!(cover.uncovered(rect(50.0, 10.0, 150.0, 90.0), 0.0), 0);
        assert_eq!(cover.uncovered(rect(50.0, 10.0, 230.0, 90.0), 0.0), 1);
        assert_eq!(cover.pieces(), &[rect(200.0, 10.0, 230.0, 90.0)]);
    }

    #[test]
    fn an_unrepresentable_growth_still_decides_exactly() {
        let edge = 2f64.powi(54);
        let mut cover = Cover::new(vec![rect(edge, 0.0, edge + 64.0, 64.0)]);
        assert_eq!(
            cover.uncovered(rect(edge, 0.0, edge + 32.0, 32.0), 0.5),
            UNDECIDED
        );
        assert!(!cover.overhangs(&[rect(edge, 0.0, edge + 32.0, 32.0)], 0.5));
        assert!(cover.overhangs(&[rect(edge - 8.0, 0.0, edge + 32.0, 32.0)], 0.5));
    }
}
