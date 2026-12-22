use num_bigint::BigInt;

const CERTIFIED_MAGNITUDE: f64 = f64::from_bits((1021u64 + 1023) << 52);
const EXPONENT_MASK: u64 = 0x7ff;
const EXPONENT_BIAS_WITH_MANTISSA: i32 = 1075;
const SUBNORMAL_EXPONENT: i32 = -1074;
const FRACTION_MASK: u64 = 0xf_ffff_ffff_ffff;
const HIDDEN_BIT: u64 = 0x10_0000_0000_0000;
const SAFE_BITS: u64 = 60;
const LDU_PER_TENTH_MM_NUMERATOR: i64 = 4;
const MM2_PER_LDU2_NUMERATOR: i64 = 4;
const MM2_PER_LDU2_DENOMINATOR: i64 = 25;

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

fn at_least(a: f64, b: f64) -> bool {
    a >= b
}

fn below(a: f64, b: f64) -> bool {
    a < b
}

fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == 0.0 && b == 0.0 {
        return if a.is_sign_negative() { b } else { a };
    }
    if a > b {
        a
    } else {
        b
    }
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

#[derive(Debug, Clone)]
enum Int {
    Small(i128),
    Big(BigInt),
}

impl Ord for Int {
    fn cmp(&self, other: &Int) -> std::cmp::Ordering {
        match (self, other) {
            (Int::Small(a), Int::Small(b)) => a.cmp(b),
            (a, b) => a.big().cmp(&b.big()),
        }
    }
}

impl PartialOrd for Int {
    fn partial_cmp(&self, other: &Int) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Int {
    fn eq(&self, other: &Int) -> bool {
        self.cmp(other).is_eq()
    }
}

impl Eq for Int {}

impl Int {
    fn of(value: i128) -> Int {
        Int::Small(value)
    }

    fn big(&self) -> BigInt {
        match self {
            Int::Small(value) => BigInt::from(*value),
            Int::Big(value) => value.clone(),
        }
    }

    fn settle(value: BigInt) -> Int {
        i128::try_from(&value).map_or(Int::Big(value), Int::Small)
    }

    fn add(&self, other: &Int) -> Int {
        if let (Int::Small(a), Int::Small(b)) = (self, other) {
            if let Some(sum) = a.checked_add(*b) {
                return Int::Small(sum);
            }
        }
        Int::settle(self.big() + other.big())
    }

    fn sub(&self, other: &Int) -> Int {
        if let (Int::Small(a), Int::Small(b)) = (self, other) {
            if let Some(difference) = a.checked_sub(*b) {
                return Int::Small(difference);
            }
        }
        Int::settle(self.big() - other.big())
    }

    fn mul(&self, other: &Int) -> Int {
        if let (Int::Small(a), Int::Small(b)) = (self, other) {
            if let Some(product) = a.checked_mul(*b) {
                return Int::Small(product);
            }
        }
        Int::settle(self.big() * other.big())
    }

    fn div(&self, other: &Int) -> Int {
        if let (Int::Small(a), Int::Small(b)) = (self, other) {
            if let Some(quotient) = a.checked_div(*b) {
                return Int::Small(quotient);
            }
        }
        Int::settle(self.big() / other.big())
    }

    fn shl(&self, bits: u32) -> Int {
        if let Int::Small(value) = self {
            let room = 127 - value.unsigned_abs().max(1).ilog2();
            if bits < room {
                return Int::Small(value << bits);
            }
        }
        Int::settle(self.big() << bits)
    }

    fn shr(&self, bits: u32) -> Int {
        match self {
            Int::Small(value) => Int::Small(if bits >= 127 {
                if *value < 0 {
                    -1
                } else {
                    0
                }
            } else {
                value >> bits
            }),
            Int::Big(value) => Int::settle(value >> bits),
        }
    }

    fn is_positive(&self) -> bool {
        *self > Int::Small(0)
    }

    fn bit_length(&self) -> u64 {
        match self {
            Int::Small(0) => 1,
            Int::Small(value) => u64::from(value.unsigned_abs().ilog2()) + 1,
            Int::Big(value) => value.bits(),
        }
    }

    fn to_f64(&self) -> f64 {
        match self {
            Int::Small(value) => i64::try_from(*value).map_or_else(
                |_| value.to_string().parse().unwrap_or(f64::NAN),
                |small| small as f64,
            ),
            Int::Big(value) => value.to_string().parse().unwrap_or(f64::NAN),
        }
    }
}

fn ceil_div(numerator: &Int, denominator: &Int) -> Int {
    let quotient = numerator.div(denominator);
    if quotient.mul(denominator) < *numerator {
        quotient.add(&Int::of(1))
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
    min_x: Int,
    min_z: Int,
    max_x: Int,
    max_z: Int,
}

impl ExactRect {
    fn overlaps(&self, other: &ExactRect) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn grown(&self, by: &Int) -> ExactRect {
        ExactRect {
            min_x: self.min_x.sub(by),
            min_z: self.min_z.sub(by),
            max_x: self.max_x.add(by),
            max_z: self.max_z.add(by),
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

    fn of(&self, value: f64) -> Int {
        let exponent = dyadic_exponent(value) + self.shift as i32;
        Int::of(i128::from(odd_mantissa(value))).shl(u32::try_from(exponent).unwrap_or(0))
    }

    fn rect(&self, rect: Rect) -> ExactRect {
        ExactRect {
            min_x: self.of(rect.min_x),
            min_z: self.of(rect.min_z),
            max_x: self.of(rect.max_x),
            max_z: self.of(rect.max_z),
        }
    }

    fn unscaled(&self, value: &Int, shift: u32) -> f64 {
        let drop = value.bit_length().saturating_sub(SAFE_BITS) as u32;
        value.shr(drop).to_f64() * pow2(drop as i32 - shift as i32)
    }

    fn to_ldu(&self, value: &Int) -> f64 {
        self.unscaled(value, self.shift)
    }

    fn to_mm2(&self, value: &Int) -> f64 {
        (self.unscaled(value, 2 * self.shift) * MM2_PER_LDU2_NUMERATOR as f64)
            / MM2_PER_LDU2_DENOMINATOR as f64
    }

    fn ceil_tenths_of_mm(&self, value: &Int) -> f64 {
        let numerator = value.mul(&Int::of(i128::from(LDU_PER_TENTH_MM_NUMERATOR)));
        ceil_div(&numerator, &Int::of(1).shl(self.shift)).to_f64() / 10.0
    }

    fn ceil_mm2(&self, value: &Int) -> f64 {
        let numerator = value.mul(&Int::of(i128::from(MM2_PER_LDU2_NUMERATOR)));
        let denominator = Int::of(i128::from(MM2_PER_LDU2_DENOMINATOR)).shl(2 * self.shift);
        ceil_div(&numerator, &denominator).to_f64()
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

fn exact_covered_within(subject: &ExactRect, covers: &[ExactRect], grow: &Int) -> bool {
    let grown: Vec<ExactRect> = covers.iter().map(|cover| cover.grown(grow)).collect();
    exact_uncovered(subject, &grown).is_empty()
}

fn exact_reach(subject: &ExactRect, covers: &[ExactRect]) -> Int {
    let zero = Int::of(0);
    let two = Int::of(2);
    let mut candidates = vec![zero.clone()];
    let mut add = |value: Int| {
        if value.is_positive() && !candidates.contains(&value) {
            candidates.push(value);
        }
    };
    for (i, cover) in covers.iter().enumerate() {
        for (low, high, cover_low, cover_high) in [
            (&subject.min_x, &subject.max_x, &cover.min_x, &cover.max_x),
            (&subject.min_z, &subject.max_z, &cover.min_z, &cover.max_z),
        ] {
            add(cover_low.sub(low));
            add(high.sub(cover_high));
            add(cover_low.sub(high));
            add(low.sub(cover_high));
        }
        for other in &covers[i + 1..] {
            add(other.min_x.sub(&cover.max_x).div(&two));
            add(cover.min_x.sub(&other.max_x).div(&two));
            add(other.min_z.sub(&cover.max_z).div(&two));
            add(cover.min_z.sub(&other.max_z).div(&two));
        }
    }
    let covering = candidates
        .iter()
        .filter(|reach| exact_covered_within(subject, covers, reach))
        .min()
        .cloned();
    covering.unwrap_or_else(|| candidates.into_iter().max().unwrap_or(zero))
}

fn exact_nearest(subject: &ExactRect, covers: &[ExactRect]) -> Int {
    let zero = Int::of(0);
    covers
        .iter()
        .map(|cover| {
            let gap_x = cover
                .min_x
                .sub(&subject.max_x)
                .max(subject.min_x.sub(&cover.max_x))
                .max(zero.clone());
            let gap_z = cover
                .min_z
                .sub(&subject.max_z)
                .max(subject.min_z.sub(&cover.max_z))
                .max(zero.clone());
            gap_x.max(gap_z)
        })
        .min()
        .unwrap_or(zero)
}

fn exact_area(pieces: &[ExactRect]) -> Int {
    pieces.iter().fold(Int::of(0), |sum, piece| {
        sum.add(
            &piece
                .max_x
                .sub(&piece.min_x)
                .mul(&piece.max_z.sub(&piece.min_z)),
        )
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

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Held {
    Kept,
    Unsettled,
    Off,
    Over(f64),
}

pub const OVERHANG_FLOATS: usize = 6;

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
            .any(|&subject| match self.uncovered(subject, by) {
                UNDECIDED => !self.fits_exactly(subject, by),
                pieces => pieces != 0,
            })
    }

    fn overlaps_any(&self, subject: Rect) -> bool {
        self.covers.iter().any(|&cover| subject.meets(cover))
    }

    fn difference(&mut self, a: f64, less: f64, halved: bool) -> bool {
        let q = -less;
        if !at_least(CERTIFIED_MAGNITUDE, a.abs()) || !at_least(CERTIFIED_MAGNITUDE, q.abs()) {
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
            largest = js_max(largest, candidate);
            if !below(candidate, covering) {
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
        if !at_least(by, 0.0) {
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
            reach = js_max(reach, found);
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
            .unwrap_or(Int::of(0));
        let nearest = subject_exact
            .iter()
            .map(|subject| exact_nearest(subject, &cover_exact))
            .min()
            .unwrap_or(Int::of(0));
        let off_area = subject_exact.iter().fold(Int::of(0), |sum, subject| {
            sum.add(&exact_area(&exact_uncovered(subject, &cover_exact)))
        });
        let entirely_off = !subject_exact
            .iter()
            .any(|subject| cover_exact.iter().any(|cover| cover.overlaps(subject)));
        Some([
            frame.to_ldu(&reach),
            frame.ceil_tenths_of_mm(&reach),
            frame.to_ldu(&nearest),
            frame.ceil_mm2(&off_area),
            if entirely_off { 1.0 } else { 0.0 },
            frame.to_mm2(&off_area),
        ])
    }
}
