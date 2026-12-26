use std::cmp::Ordering;

use brick_math::exact::{Exact, ExactRational};
use num_bigint::BigInt;

pub const SUBPLACEMENT_IDENTIFICATION: &str = "officialSubplacementIdentification";
pub const SUBPLACEMENTS: &str = "subplacements";

#[derive(Clone, Debug, Default)]
pub struct SubplacementMode {
    pub identify: bool,
    pub recorded: Vec<RecordedPart>,
    pub found: std::rc::Rc<std::cell::RefCell<Vec<serde_json::Value>>>,
}

#[derive(Clone, Debug)]
pub struct RecordedPart {
    pub part: String,
    pub placements: Vec<RecordedPlacement>,
}

#[derive(Clone, Debug)]
pub struct RecordedPlacement {
    pub node: usize,
    pub subfile: String,
    pub printed: [String; 12],
    pub placement: ExactPlacement,
}

impl SubplacementMode {
    pub fn from_request(request: &serde_json::Value) -> SubplacementMode {
        SubplacementMode {
            identify: request[SUBPLACEMENT_IDENTIFICATION]
                .as_bool()
                .unwrap_or(false),
            recorded: recorded_parts(&request[SUBPLACEMENTS]),
            found: Default::default(),
        }
    }

    pub fn without_identification(request: &serde_json::Value) -> serde_json::Value {
        let mut asked = request.clone();
        if let Some(map) = asked.as_object_mut() {
            map.remove(SUBPLACEMENT_IDENTIFICATION);
        }
        asked
    }
}

pub fn recorded_parts(value: &serde_json::Value) -> Vec<RecordedPart> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| {
            let placements = part["placements"]
                .as_array()?
                .iter()
                .filter_map(recorded_placement)
                .collect();
            Some(RecordedPart {
                part: bare_file(part["part"].as_str()?),
                placements,
            })
        })
        .collect()
}

fn recorded_placement(value: &serde_json::Value) -> Option<RecordedPlacement> {
    let coordinates = value["coordinates"].as_array()?;
    let exact = value["exact"].as_array()?;
    if coordinates.len() != 12 || exact.len() != 12 {
        return None;
    }
    let mut printed: [String; 12] = std::array::from_fn(|_| String::new());
    let mut matrix: [Cyclotomic; 12] = std::array::from_fn(|_| Cyclotomic::zero());
    for index in 0..12 {
        printed[index] = coordinates[index]["printed"].as_str()?.to_string();
        let coefficients = exact[index].as_array()?;
        if coefficients.len() != ORDER {
            return None;
        }
        let mut coefficients_exact: [ExactRational; ORDER] =
            std::array::from_fn(|_| zero_rational());
        for (slot, coefficient) in coefficients_exact.iter_mut().zip(coefficients) {
            *slot = ExactRational::parse(
                coefficient["numerator"].as_str()?,
                coefficient["denominator"].as_str()?,
            )?;
        }
        matrix[index] = Cyclotomic {
            coefficients: coefficients_exact,
        };
    }
    Some(RecordedPlacement {
        node: value["node"].as_u64()? as usize,
        subfile: bare_file(value["subfile"].as_str()?),
        printed,
        placement: ExactPlacement { matrix },
    })
}

const ORDER: usize = 16;
const HALF_ORDER: i64 = 32;
const SCALE_BITS: u32 = 192;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cyclotomic {
    coefficients: [ExactRational; ORDER],
}

fn rational(value: i64) -> ExactRational {
    ExactRational::integer(value)
}

fn zero_rational() -> ExactRational {
    ExactRational::integer(0)
}

impl Cyclotomic {
    pub fn zero() -> Cyclotomic {
        Cyclotomic {
            coefficients: std::array::from_fn(|_| zero_rational()),
        }
    }

    pub fn rational(value: ExactRational) -> Cyclotomic {
        let mut out = Cyclotomic::zero();
        out.coefficients[0] = value;
        out
    }

    pub fn from_exact(value: &Exact) -> Cyclotomic {
        Cyclotomic::rational(ExactRational::from_exact(value))
    }

    pub fn integer(value: i64) -> Cyclotomic {
        Cyclotomic::rational(rational(value))
    }

    pub fn zeta(power: i64) -> Cyclotomic {
        let mut out = Cyclotomic::zero();
        let power = power.rem_euclid(HALF_ORDER);
        if power >= ORDER as i64 {
            out.coefficients[(power - ORDER as i64) as usize] = rational(-1);
        } else {
            out.coefficients[power as usize] = rational(1);
        }
        out
    }

    pub fn add(&self, other: &Cyclotomic) -> Cyclotomic {
        Cyclotomic {
            coefficients: std::array::from_fn(|k| self.coefficients[k].add(&other.coefficients[k])),
        }
    }

    pub fn sub(&self, other: &Cyclotomic) -> Cyclotomic {
        Cyclotomic {
            coefficients: std::array::from_fn(|k| self.coefficients[k].sub(&other.coefficients[k])),
        }
    }

    pub fn neg(&self) -> Cyclotomic {
        Cyclotomic {
            coefficients: std::array::from_fn(|k| self.coefficients[k].neg()),
        }
    }

    pub fn mul(&self, other: &Cyclotomic) -> Cyclotomic {
        let mut sum: [ExactRational; ORDER] = std::array::from_fn(|_| zero_rational());
        for (i, left) in self.coefficients.iter().enumerate() {
            if left.sign() == Ordering::Equal {
                continue;
            }
            for (j, right) in other.coefficients.iter().enumerate() {
                let product = left.mul(right);
                let at = i + j;
                if at >= ORDER {
                    sum[at - ORDER] = sum[at - ORDER].sub(&product);
                } else {
                    sum[at] = sum[at].add(&product);
                }
            }
        }
        Cyclotomic { coefficients: sum }
    }

    pub fn scale(&self, factor: &ExactRational) -> Cyclotomic {
        Cyclotomic {
            coefficients: std::array::from_fn(|k| self.coefficients[k].mul(factor)),
        }
    }

    pub fn conjugate(&self) -> Cyclotomic {
        let mut out = Cyclotomic::zero();
        out.coefficients[0] = self.coefficients[0].clone();
        for k in 1..ORDER {
            out.coefficients[ORDER - k] = self.coefficients[k].neg();
        }
        out
    }

    pub fn real(&self) -> Cyclotomic {
        self.add(&self.conjugate())
            .scale(&ExactRational::ratio(1, 2).expect("two"))
    }

    pub fn imaginary(&self) -> Cyclotomic {
        self.sub(&self.conjugate())
            .mul(&Cyclotomic::zeta(-8))
            .scale(&ExactRational::ratio(1, 2).expect("two"))
    }

    pub fn cosine(half_steps: i64) -> Cyclotomic {
        Cyclotomic::zeta(half_steps).real()
    }

    pub fn sine(half_steps: i64) -> Cyclotomic {
        Cyclotomic::zeta(half_steps).imaginary()
    }

    pub fn to_f64(&self) -> f64 {
        let mut total = 0.0;
        for (k, coefficient) in self.coefficients.iter().enumerate() {
            let angle = k as f64 * std::f64::consts::PI / 16.0;
            total += coefficient.to_f64() * brick_math::trig::cos(angle);
        }
        total
    }

    pub fn coefficients(&self) -> &[ExactRational; ORDER] {
        &self.coefficients
    }

    pub fn is_zero(&self) -> bool {
        self.coefficients
            .iter()
            .all(|c| c.sign() == Ordering::Equal)
    }

    pub fn sign(&self) -> Ordering {
        if self.is_zero() {
            return Ordering::Equal;
        }
        let mut bits = SCALE_BITS;
        loop {
            let (low, high) = self.enclosure(bits);
            if low.sign() == Ordering::Greater {
                return Ordering::Greater;
            }
            if high.sign() == Ordering::Less {
                return Ordering::Less;
            }
            bits *= 2;
            if bits > 4096 {
                return Ordering::Equal;
            }
        }
    }

    pub fn compare(&self, other: &Cyclotomic) -> Ordering {
        self.sub(other).sign()
    }

    pub fn within(&self, other: &Cyclotomic, bound: &ExactRational) -> bool {
        let difference = self.sub(other);
        let bound = Cyclotomic::rational(bound.clone());
        difference.compare(&bound) != Ordering::Greater
            && difference.neg().compare(&bound) != Ordering::Greater
    }

    fn enclosure(&self, bits: u32) -> (ExactRational, ExactRational) {
        let mut low = zero_rational();
        let mut high = zero_rational();
        for (k, coefficient) in self.coefficients.iter().enumerate() {
            if coefficient.sign() == Ordering::Equal {
                continue;
            }
            let (cos_low, cos_high) = cosine_bounds(k as i64, bits);
            let a = coefficient.mul(&cos_low);
            let b = coefficient.mul(&cos_high);
            if a.compare(&b) == Ordering::Less {
                low = low.add(&a);
                high = high.add(&b);
            } else {
                low = low.add(&b);
                high = high.add(&a);
            }
        }
        (low, high)
    }
}

fn integer_sqrt(value: &BigInt) -> BigInt {
    if value.sign() != num_bigint::Sign::Plus {
        return BigInt::from(0u32);
    }
    let mut x = BigInt::from(1u32) << ((value.bits() / 2 + 1) as usize);
    loop {
        let next = (&x + value / &x) / 2u32;
        if next >= x {
            let square = &x * &x;
            return if square > *value { x - 1u32 } else { x };
        }
        x = next;
    }
}

fn sqrt_bounds(
    low: &ExactRational,
    high: &ExactRational,
    bits: u32,
) -> (ExactRational, ExactRational) {
    let scale = BigInt::from(1u32) << bits;
    let lower_scaled =
        low.mul(&ExactRational::new(scale.clone(), BigInt::from(1u32)).expect("one"));
    let upper_scaled =
        high.mul(&ExactRational::new(scale.clone(), BigInt::from(1u32)).expect("one"));
    let lower_int = floor_integer(&lower_scaled);
    let upper_int = ceil_integer(&upper_scaled);
    let root_low = integer_sqrt(&(&lower_int * &scale));
    let root_high = integer_sqrt(&(&upper_int * &scale)) + 1u32;
    let denominator = scale;
    (
        ExactRational::new(root_low, denominator.clone()).expect("scale"),
        ExactRational::new(root_high, denominator).expect("scale"),
    )
}

fn floor_integer(value: &ExactRational) -> BigInt {
    let n = value.numerator();
    let d = value.denominator();
    let q = n / d;
    if n.sign() == num_bigint::Sign::Minus && n % d != BigInt::from(0u32) {
        q - 1u32
    } else {
        q
    }
}

fn ceil_integer(value: &ExactRational) -> BigInt {
    -floor_integer(&value.neg())
}

fn cosine_bounds(half_steps: i64, bits: u32) -> (ExactRational, ExactRational) {
    let half = half_steps.rem_euclid(HALF_ORDER);
    let folded = if half > 16 { HALF_ORDER - half } else { half };
    cosine_of_eighths(folded, bits)
}

fn cosine_of_eighths(half: i64, bits: u32) -> (ExactRational, ExactRational) {
    if half <= 8 {
        let angle_half = half;
        cosine_first_quadrant(angle_half, bits)
    } else {
        let (low, high) = cosine_first_quadrant(16 - half, bits);
        (low.neg(), high.neg())
    }
}

fn cosine_first_quadrant(half: i64, bits: u32) -> (ExactRational, ExactRational) {
    let (cos_low, cos_high) = match half {
        0 => (rational(1), rational(1)),
        8 => (zero_rational(), zero_rational()),
        4 => {
            let two = rational(2);
            let (a, b) = sqrt_bounds(&two, &two, bits);
            let half = ExactRational::ratio(1, 2).expect("two");
            (a.mul(&half), b.mul(&half))
        }
        2 => {
            let (c4_low, c4_high) = cosine_first_quadrant(4, bits);
            half_angle(&c4_low, &c4_high, bits)
        }
        1 => {
            let (c2_low, c2_high) = cosine_first_quadrant(2, bits);
            half_angle(&c2_low, &c2_high, bits)
        }
        3 => {
            let c2 = cosine_first_quadrant(2, bits);
            let c1 = cosine_first_quadrant(1, bits);
            let s2 = sine_first_quadrant(2, bits);
            let s1 = sine_first_quadrant(1, bits);
            product_difference(&c2, &c1, &s2, &s1)
        }
        5 => {
            let c4 = cosine_first_quadrant(4, bits);
            let c1 = cosine_first_quadrant(1, bits);
            let s4 = sine_first_quadrant(4, bits);
            let s1 = sine_first_quadrant(1, bits);
            product_difference(&c4, &c1, &s4, &s1)
        }
        6 => {
            let c4 = cosine_first_quadrant(4, bits);
            let c2 = cosine_first_quadrant(2, bits);
            let s4 = sine_first_quadrant(4, bits);
            let s2 = sine_first_quadrant(2, bits);
            product_difference(&c4, &c2, &s4, &s2)
        }
        7 => {
            let c4 = cosine_first_quadrant(4, bits);
            let c3 = cosine_first_quadrant(3, bits);
            let s4 = sine_first_quadrant(4, bits);
            let s3 = sine_first_quadrant(3, bits);
            product_difference(&c4, &c3, &s4, &s3)
        }
        _ => (zero_rational(), zero_rational()),
    };
    (cos_low, cos_high)
}

fn sine_first_quadrant(half: i64, bits: u32) -> (ExactRational, ExactRational) {
    sine_from_cosine(cosine_first_quadrant(half, bits), bits)
}

fn sine_from_cosine(
    cosine: (ExactRational, ExactRational),
    bits: u32,
) -> (ExactRational, ExactRational) {
    let one = rational(1);
    let square = multiply_interval(&cosine, &cosine);
    sqrt_bounds(&one.sub(&square.1), &one.sub(&square.0), bits)
}

fn half_angle(
    low: &ExactRational,
    high: &ExactRational,
    bits: u32,
) -> (ExactRational, ExactRational) {
    let half = ExactRational::ratio(1, 2).expect("two");
    let one = rational(1);
    let inner_low = one.add(low).mul(&half);
    let inner_high = one.add(high).mul(&half);
    sqrt_bounds(&inner_low, &inner_high, bits)
}

fn product_difference(
    a: &(ExactRational, ExactRational),
    b: &(ExactRational, ExactRational),
    c: &(ExactRational, ExactRational),
    d: &(ExactRational, ExactRational),
) -> (ExactRational, ExactRational) {
    let ab = multiply_interval(a, b);
    let cd = multiply_interval(c, d);
    (ab.0.sub(&cd.1), ab.1.sub(&cd.0))
}

fn multiply_interval(
    a: &(ExactRational, ExactRational),
    b: &(ExactRational, ExactRational),
) -> (ExactRational, ExactRational) {
    let products = [a.0.mul(&b.0), a.0.mul(&b.1), a.1.mul(&b.0), a.1.mul(&b.1)];
    let mut low = products[0].clone();
    let mut high = products[0].clone();
    for product in &products[1..] {
        if product.compare(&low) == Ordering::Less {
            low = product.clone();
        }
        if product.compare(&high) == Ordering::Greater {
            high = product.clone();
        }
    }
    (low, high)
}

#[derive(Clone, Debug)]
pub struct ExactPlacement {
    pub matrix: [Cyclotomic; 12],
}

impl ExactPlacement {
    pub fn identity() -> ExactPlacement {
        ExactPlacement {
            matrix: std::array::from_fn(|k| {
                Cyclotomic::integer(i64::from(k == 0 || k == 4 || k == 8))
            }),
        }
    }

    pub fn from_exact(local: &[Exact; 12]) -> ExactPlacement {
        ExactPlacement {
            matrix: std::array::from_fn(|k| Cyclotomic::from_exact(&local[k])),
        }
    }

    pub fn compose(&self, inner: &ExactPlacement) -> ExactPlacement {
        let mut matrix: [Cyclotomic; 12] = std::array::from_fn(|_| Cyclotomic::zero());
        for row in 0..3 {
            for column in 0..3 {
                let mut sum = Cyclotomic::zero();
                for k in 0..3 {
                    sum = sum.add(&self.matrix[row * 3 + k].mul(&inner.matrix[k * 3 + column]));
                }
                matrix[row * 3 + column] = sum;
            }
            let mut shift = self.matrix[9 + row].clone();
            for k in 0..3 {
                shift = shift.add(&self.matrix[row * 3 + k].mul(&inner.matrix[9 + k]));
            }
            matrix[9 + row] = shift;
        }
        ExactPlacement { matrix }
    }

    pub fn point(&self, x: &Cyclotomic, y: &Cyclotomic, z: &Cyclotomic) -> [Cyclotomic; 3] {
        std::array::from_fn(|row| {
            self.matrix[row * 3]
                .mul(x)
                .add(&self.matrix[row * 3 + 1].mul(y))
                .add(&self.matrix[row * 3 + 2].mul(z))
                .add(&self.matrix[9 + row])
        })
    }

    pub fn floats(&self) -> [f64; 12] {
        std::array::from_fn(|k| self.matrix[k].to_f64())
    }
}

pub fn decimal_text(value: &Cyclotomic, places: u32) -> String {
    let scale = BigInt::from(10u32).pow(places);
    let scaled = value.scale(&ExactRational::new(scale.clone(), BigInt::from(1u32)).expect("one"));
    let (low, high) = scaled.enclosure(SCALE_BITS);
    let middle = low
        .add(&high)
        .mul(&ExactRational::ratio(1, 2).expect("two"));
    let rounded = if middle.sign() == Ordering::Less {
        -floor_integer(&middle.neg().add(&ExactRational::ratio(1, 2).expect("two")))
    } else {
        floor_integer(&middle.add(&ExactRational::ratio(1, 2).expect("two")))
    };
    let negative = rounded.sign() == num_bigint::Sign::Minus;
    let digits = rounded.magnitude().to_string();
    let places = places as usize;
    let padded = if digits.len() <= places {
        format!("{}{}", "0".repeat(places + 1 - digits.len()), digits)
    } else {
        digits
    };
    let split = padded.len() - places;
    let whole = &padded[..split];
    let fraction = padded[split..].trim_end_matches('0');
    let mut text = String::new();
    if negative {
        text.push('-');
    }
    text.push_str(whole);
    if !fraction.is_empty() {
        text.push('.');
        text.push_str(fraction);
    }
    if text == "-0" {
        return "0".to_string();
    }
    text
}

pub fn official(org: Option<&str>) -> bool {
    org.is_some_and(|org| {
        let kind = org.split_whitespace().next().unwrap_or("");
        matches!(
            kind,
            "Part"
                | "Subpart"
                | "Primitive"
                | "Shortcut"
                | "Official_Part"
                | "Official_Subpart"
                | "Official_Primitive"
                | "Official_Shortcut"
        )
    })
}

pub fn identification_bound(printed: &Exact) -> ExactRational {
    let (_, places) = printed.units_and_places();
    if places == 0 {
        return ExactRational::ratio(5, 10_000).expect("the identification residual");
    }
    ExactRational::new(BigInt::from(1u32), BigInt::from(10u32).pow(places))
        .expect("a power of ten is never zero")
}

pub(crate) fn nearest_half_step(cosine: f64, sine: f64) -> i64 {
    let angle = brick_math::trig::atan2(sine, cosine);
    let steps = (angle / (std::f64::consts::PI / 16.0)).round() as i64;
    steps.rem_euclid(HALF_ORDER)
}

pub(crate) fn turn(half_steps: i64) -> ExactPlacement {
    let cosine = Cyclotomic::cosine(half_steps);
    let sine = Cyclotomic::sine(half_steps);
    ExactPlacement {
        matrix: [
            cosine.clone(),
            Cyclotomic::zero(),
            sine.clone(),
            Cyclotomic::zero(),
            Cyclotomic::integer(1),
            Cyclotomic::zero(),
            sine.neg(),
            Cyclotomic::zero(),
            cosine,
            Cyclotomic::zero(),
            Cyclotomic::zero(),
            Cyclotomic::zero(),
        ],
    }
}

pub(crate) fn placement_of(local: &[Exact; 12]) -> ExactPlacement {
    ExactPlacement::from_exact(local)
}

fn nearest_lattice(x: f64, z: f64) -> Option<Cyclotomic> {
    let stud = 20.0;
    let mut best: Option<(f64, Cyclotomic)> = None;
    for half in 0..2 {
        let angle = half as f64 * std::f64::consts::PI / 16.0;
        let (cosine, sine) = (brick_math::trig::cos(angle), brick_math::trig::sin(angle));
        let along = (x * cosine + z * sine) / stud;
        let across = (-x * sine + z * cosine) / stud;
        let Some(found) = brick_math::zeta16::find_representation(along, across, 0.001 / stud)
        else {
            continue;
        };
        let mut point = Cyclotomic::zero();
        for (k, coefficient) in found.coefficients.iter().enumerate() {
            let term =
                Cyclotomic::integer(*coefficient * 20).mul(&Cyclotomic::zeta(2 * k as i64 + half));
            point = point.add(&term);
        }
        let residual = (point.real().to_f64() - x)
            .abs()
            .max((point.imaginary().to_f64() - z).abs());
        if residual <= 0.001
            && best
                .as_ref()
                .is_none_or(|(best_residual, _)| residual < *best_residual)
        {
            best = Some((residual, point));
        }
    }
    best.map(|(_, point)| point)
}

fn exact_point(x: f64, z: f64) -> Option<Cyclotomic> {
    nearest_lattice(x, z)
}

fn printed_placement(local: &[Exact; 12]) -> ExactPlacement {
    placement_of(local)
}

fn identified_turn(local: &[Exact; 12]) -> Option<i64> {
    let cosine = local[0].to_f64();
    let sine = local[2].to_f64();
    let half = nearest_half_step(cosine, sine);
    let candidate = turn(half);
    for index in [0usize, 2, 6, 8] {
        let printed = Cyclotomic::from_exact(&local[index]);
        let bound = identification_bound(&local[index]);
        if !printed.within(&candidate.matrix[index], &bound) {
            return None;
        }
    }
    Some(half)
}

fn lifted(at: crate::rail_joints::Plan) -> Option<Cyclotomic> {
    exact_point(at.x, at.z)
}

fn child_end(segment: &crate::rail_joints::Segment, end: usize) -> Option<Cyclotomic> {
    let joint = if end == 0 {
        &segment.curve.entry
    } else {
        &segment.curve.exit
    };
    let centre = lifted(segment.curve.centre)?;
    let radial_x = joint.at.x - segment.curve.centre.x;
    let radial_z = joint.at.z - segment.curve.centre.z;
    let half = nearest_half_step(radial_x, radial_z);
    let radius = Cyclotomic::integer(segment.curve.radius_studs * 20);
    Some(centre.add(&radius.mul(&Cyclotomic::zeta(half))))
}

fn world_end(placement: &ExactPlacement, local: &Cyclotomic) -> Cyclotomic {
    let [x, _, z] = placement.point(&local.real(), &Cyclotomic::zero(), &local.imaginary());
    x.add(&z.mul(&Cyclotomic::zeta(8)))
}

fn identified_placement(
    printed: &[Exact; 12],
    candidate: &ExactPlacement,
) -> Option<ExactPlacement> {
    let mut matrix = std::array::from_fn(|_| Cyclotomic::zero());
    for index in 0..12 {
        let authored = Cyclotomic::from_exact(&printed[index]);
        let bound = identification_bound(&printed[index]);
        if !authored.within(&candidate.matrix[index], &bound) {
            return None;
        }
        matrix[index] = candidate.matrix[index].clone();
    }
    Some(ExactPlacement { matrix })
}

fn with_origin(rotation: &ExactPlacement, origin: &Cyclotomic) -> ExactPlacement {
    let mut placed = rotation.clone();
    placed.matrix[9] = origin.real();
    placed.matrix[10] = Cyclotomic::zero();
    placed.matrix[11] = origin.imaginary();
    placed
}

fn rotated_origin(rotation: &ExactPlacement, local: &Cyclotomic) -> Cyclotomic {
    let [x, _, z] = rotation.point(&local.real(), &Cyclotomic::zero(), &local.imaginary());
    x.add(&z.mul(&Cyclotomic::zeta(8)))
}

fn same_chain(a: &[ExactPlacement], b: &[ExactPlacement]) -> bool {
    a.iter().zip(b).all(|(one, two)| {
        one.matrix
            .iter()
            .zip(two.matrix.iter())
            .all(|(left, right)| left.sub(right).is_zero())
    })
}

pub(crate) fn identify_chain(
    tree: &brick_ldraw::exact_tree::PlacementTree,
    mode: &SubplacementMode,
    segments: &mut [crate::rail_joints::Segment],
    official_part: bool,
) {
    if !mode.identify || !official_part {
        apply_recorded(tree, mode, segments);
        return;
    }
    let count = segments.len();
    let mut printed = Vec::with_capacity(count);
    let mut turns = Vec::with_capacity(count);
    for segment in segments.iter() {
        let local = &tree.nodes[segment.node].local;
        let Some(half) = identified_turn(local) else {
            return;
        };
        printed.push(printed_placement(local));
        turns.push(half);
    }
    let continuation =
        |previous: &ExactPlacement, leaving: &Cyclotomic, index: usize, arrives: usize| {
            let joint = world_end(previous, leaving);
            let arriving = child_end(&segments[index], arrives)?;
            let rotation = turn(turns[index]);
            let origin = joint.sub(&rotated_origin(&rotation, &arriving));
            identified_placement(
                &tree.nodes[segments[index].node].local,
                &with_origin(&rotation, &origin),
            )
        };
    let mut exact: Option<Vec<ExactPlacement>> = None;
    for start in 0..count {
        for outer_end in 0..2 {
            let first_turn = turn(turns[start]);
            let Some(outer) = child_end(&segments[start], outer_end) else {
                continue;
            };
            let measured = world_end(&printed[start], &outer);
            let Some(anchor) = lifted(crate::rail_joints::Plan {
                x: measured.real().to_f64(),
                z: measured.imaginary().to_f64(),
            }) else {
                continue;
            };
            let start_origin = anchor.sub(&rotated_origin(&first_turn, &outer));
            let Some(first) = identified_placement(
                &tree.nodes[segments[start].node].local,
                &with_origin(&first_turn, &start_origin),
            ) else {
                continue;
            };
            let mut chain: Vec<Option<ExactPlacement>> = vec![None; count];
            chain[start] = Some(first);
            let mut current = start;
            let mut leaving_end = 1 - outer_end;
            let mut placed = 1;
            while placed < count {
                let Some(previous) = chain[current].clone() else {
                    break;
                };
                let Some(leaving) = child_end(&segments[current], leaving_end) else {
                    break;
                };
                let mut next = None;
                let mut choices = 0;
                for index in (0..count).filter(|&index| chain[index].is_none()) {
                    for arrives in 0..2 {
                        if let Some(identified) = continuation(&previous, &leaving, index, arrives)
                        {
                            choices += 1;
                            next = Some((index, arrives, identified));
                        }
                    }
                }
                if choices != 1 {
                    break;
                }
                let Some((index, arrives, identified)) = next else {
                    break;
                };
                chain[index] = Some(identified);
                current = index;
                leaving_end = 1 - arrives;
                placed += 1;
            }
            if placed != count {
                continue;
            }
            let Some(chain) = chain.into_iter().collect::<Option<Vec<_>>>() else {
                continue;
            };
            match &exact {
                Some(known) if !same_chain(known, &chain) => return,
                Some(_) => {}
                None => exact = Some(chain),
            }
        }
    }
    let Some(exact) = exact else {
        return;
    };
    for (index, placement) in exact.into_iter().map(Some).enumerate() {
        let Some(placement) = placement else {
            return;
        };
        segments[index].world = placement.floats();
        if mode.identify {
            remember(mode, tree, segments[index].node, &placement);
        }
    }
}

fn apply_recorded(
    tree: &brick_ldraw::exact_tree::PlacementTree,
    mode: &SubplacementMode,
    segments: &mut [crate::rail_joints::Segment],
) {
    let owner = bare_file(&tree.nodes[0].file);
    let matching = mode.recorded.iter().find(|part| {
        part.part == owner
            && segments.iter().all(|segment| {
                let node = &tree.nodes[segment.node];
                part.placements.iter().any(|placement| {
                    placement.node == segment.node && printed_matches(node, placement)
                })
            })
    });
    let matching = matching.or_else(|| {
        mode.recorded.iter().find(|part| {
            segments.iter().all(|segment| {
                let node = &tree.nodes[segment.node];
                part.placements.iter().any(|placement| {
                    placement.node == segment.node
                        && placement.subfile == bare_file(&node.file)
                        && printed_matches(node, placement)
                })
            })
        })
    });
    let Some(record) = matching else {
        return;
    };
    for segment in segments.iter_mut() {
        let node = &tree.nodes[segment.node];
        let Some(recorded) = record
            .placements
            .iter()
            .find(|placement| placement.node == segment.node && printed_matches(node, placement))
        else {
            continue;
        };
        segment.world = recorded.placement.floats();
    }
}

fn printed_matches(
    node: &brick_ldraw::exact_tree::PlacementNode,
    recorded: &RecordedPlacement,
) -> bool {
    node.local
        .iter()
        .zip(recorded.printed.iter())
        .all(|(authored, printed)| authored.canonical() == *printed)
}

fn bare_file(file: &str) -> String {
    file.strip_suffix(".dat").unwrap_or(file).to_lowercase()
}

fn remember(
    mode: &SubplacementMode,
    tree: &brick_ldraw::exact_tree::PlacementTree,
    node: usize,
    placement: &ExactPlacement,
) {
    let node_ref = &tree.nodes[node];
    let coordinates: Vec<serde_json::Value> = (0..12)
        .map(|index| {
            let authored = Cyclotomic::from_exact(&node_ref.local[index]);
            serde_json::json!({
                "coordinate": COORDINATES[index],
                "printed": node_ref.local[index].canonical(),
                "identified": decimal_text(&placement.matrix[index], IDENTIFIED_PLACES),
                "identifiedExactly": authored.sub(&placement.matrix[index]).is_zero(),
                "bound": decimal_text(&Cyclotomic::rational(identification_bound(&node_ref.local[index])), IDENTIFIED_PLACES),
            })
        })
        .collect();
    let coefficients: Vec<serde_json::Value> = placement
        .matrix
        .iter()
        .map(|value| {
            serde_json::json!(value
                .coefficients()
                .iter()
                .map(|coefficient| serde_json::json!({
                    "numerator": coefficient.numerator().to_string(),
                    "denominator": coefficient.denominator().to_string(),
                }))
                .collect::<Vec<_>>())
        })
        .collect();
    mode.found.borrow_mut().push(serde_json::json!({
        "part": tree.nodes[0].file,
        "subfile": node_ref.file,
        "node": node,
        "coordinates": coordinates,
        "exact": coefficients,
    }));
}

const IDENTIFIED_PLACES: u32 = 24;

const COORDINATES: [&str; 12] = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "x", "y", "z"];

pub(crate) fn refuse_far_end(
    file: &str,
    derived: crate::rail_joints::Plan,
    measured: crate::rail_joints::Plan,
) {
    REFUSALS.with(|refusals| {
        refusals.borrow_mut().insert(
            bare_file(file),
            format!(
                "the derived far end ({}, {}) differs from the measured end ({}, {})",
                decimal_text(
                    &Cyclotomic::from_exact(&Exact::from_f64(derived.x)),
                    IDENTIFIED_PLACES
                ),
                decimal_text(
                    &Cyclotomic::from_exact(&Exact::from_f64(derived.z)),
                    IDENTIFIED_PLACES
                ),
                decimal_text(
                    &Cyclotomic::from_exact(&Exact::from_f64(measured.x)),
                    IDENTIFIED_PLACES
                ),
                decimal_text(
                    &Cyclotomic::from_exact(&Exact::from_f64(measured.z)),
                    IDENTIFIED_PLACES
                ),
            ),
        );
    });
}

pub(crate) fn refuse_chain(file: &str) {
    REFUSALS.with(|refusals| {
        refusals
            .borrow_mut()
            .entry(bare_file(file))
            .or_insert_with(|| {
                "the part carries more than one rail pair and its sub-curves do not chain"
                    .to_string()
            });
    });
}

thread_local! {
    static REFUSALS: std::cell::RefCell<std::collections::HashMap<String, String>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
}

pub fn take_refusal(file: &str) -> Option<String> {
    REFUSALS.with(|refusals| refusals.borrow_mut().remove(&bare_file(file)))
}

pub fn report_identified(reply: &mut serde_json::Value, found: &[serde_json::Value]) {
    let grouped = group_found(found);
    let Some(rows) = reply.as_array_mut() else {
        if let Some(map) = reply.as_object_mut() {
            map.insert(SUBPLACEMENTS.to_string(), serde_json::Value::Array(grouped));
        }
        return;
    };
    for row in rows.iter_mut() {
        let Some(part) = row["part"].as_str().map(bare_file) else {
            continue;
        };
        if let Some(own) = grouped
            .iter()
            .find(|record| record["part"].as_str().map(bare_file).as_deref() == Some(part.as_str()))
        {
            row[SUBPLACEMENTS] = own["placements"].clone();
        }
    }
}

fn group_found(found: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut grouped: Vec<serde_json::Value> = Vec::new();
    for record in found {
        let part = record["part"].as_str().map(bare_file).unwrap_or_default();
        let placement = serde_json::json!({
            "subfile": record["subfile"],
            "node": record["node"],
            "coordinates": record["coordinates"],
            "exact": record["exact"],
        });
        if let Some(existing) = grouped
            .iter_mut()
            .find(|known| known["part"].as_str() == Some(part.as_str()))
        {
            if let Some(placements) = existing["placements"].as_array_mut() {
                placements.push(placement);
            }
        } else {
            grouped.push(serde_json::json!({ "part": part, "placements": [placement] }));
        }
    }
    grouped
}

pub fn report_refusals(reply: &mut serde_json::Value) {
    let Some(rows) = reply.as_array_mut() else {
        return;
    };
    for row in rows.iter_mut() {
        let Some(part) = row["part"].as_str().map(str::to_string) else {
            continue;
        };
        if let Some(refusal) = take_refusal(&part) {
            row["refusal"] = serde_json::Value::String(refusal);
        }
    }
    REFUSALS.with(|refusals| refusals.borrow_mut().clear());
}
