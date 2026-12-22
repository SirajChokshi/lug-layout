use std::cmp::Ordering;

use brick_math::units::STUD_LDU;
use brick_math::zeta16::{compose_pose16, normalize_heading, Pose16};
use num_bigint::{BigInt, Sign};

pub const OUTLINE_UNITS_PER_LDU: i64 = 1_000_000;
const HALF_ORDER: i64 = 8;
const QUARTER_TURN: i64 = 4;
const ROUNDING: f64 = 16.0 * f64::EPSILON;
const FIRST_PRECISION_BITS: u32 = 64;
const MOST_PRECISION_BITS: u32 = 8192;
const MANTISSA_BITS: i32 = 52;
const FLOAT_BIAS: i32 = 1075;
const EXPONENT_MASK: u64 = 0x7ff;
const MANTISSA_MASK: u64 = (1 << 52) - 1;
const CONVERT_BITS: u64 = 60;

pub const OVERHANGS_TABLES: u32 = 1;
pub const OFF_TABLES: u32 = 2;
pub const OVER_OBSTACLE: u32 = 4;
pub const CROSSES_SEAM: u32 = 8;
pub const OUT_OF_REACH: u32 = 16;
pub const CROSSES_PLAN_EDGE: u32 = 32;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
}

impl Rect {
    fn values(&self) -> [f64; 4] {
        [self.min_x, self.min_z, self.max_x, self.max_z]
    }

    fn finite(&self) -> bool {
        self.values().iter().all(|value| value.is_finite())
    }

    fn overlaps(&self, other: &Rect) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn contains(&self, inner: &Rect) -> bool {
        inner.min_x >= self.min_x
            && inner.max_x <= self.max_x
            && inner.min_z >= self.min_z
            && inner.max_z <= self.max_z
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    X,
    Z,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Edge {
    pub along: Axis,
    pub line: f64,
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Reach {
    pub limit_ldu: f64,
    pub free: Vec<Edge>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PlanRegion {
    pub room: Rect,
    pub tables: Vec<Rect>,
    pub obstacles: Vec<Rect>,
    pub seams: Vec<Edge>,
    pub overhang_ldu: f64,
    pub reach: Option<Reach>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutlineEdge {
    pub from: usize,
    pub to: usize,
    pub weight: i32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Outline {
    pub points: Vec<[i64; 2]>,
    pub edges: Vec<OutlineEdge>,
    pub ends: Vec<Pose16>,
}

impl Outline {
    pub fn coherent(&self) -> bool {
        self.edges
            .iter()
            .all(|edge| edge.from < self.points.len() && edge.to < self.points.len())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LaidPiece {
    pub outline: usize,
    pub pose: Pose16,
    pub bounds: Rect,
}

type Field = [BigInt; 8];

fn dyadic(value: f64) -> (i64, i32) {
    if value == 0.0 || !value.is_finite() {
        return (0, 0);
    }
    let bits = value.to_bits();
    let biased = ((bits >> MANTISSA_BITS) & EXPONENT_MASK) as i32;
    let fraction = (bits & MANTISSA_MASK) as i64;
    let (mantissa, exponent) = if biased == 0 {
        (fraction, 1 - FLOAT_BIAS)
    } else {
        (fraction | (1 << MANTISSA_BITS), biased - FLOAT_BIAS)
    };
    let trailing = mantissa.trailing_zeros();
    let odd = mantissa >> trailing;
    let signed = if value < 0.0 { -odd } else { odd };
    (signed, exponent + trailing as i32)
}

struct Lattice {
    scale: u32,
}

impl Lattice {
    fn of(values: impl IntoIterator<Item = f64>) -> Lattice {
        let mut lowest = 0;
        for value in values {
            lowest = lowest.min(dyadic(value).1);
        }
        Lattice {
            scale: u32::try_from(1 - lowest).unwrap_or(1),
        }
    }

    fn int(&self, value: f64) -> BigInt {
        let (mantissa, exponent) = dyadic(value);
        let shift = u32::try_from(exponent + self.scale as i32).unwrap_or(0);
        BigInt::from(mantissa) << shift
    }

    fn rect(&self, rect: &Rect) -> ExactRect {
        ExactRect {
            min_x: self.int(rect.min_x),
            min_z: self.int(rect.min_z),
            max_x: self.int(rect.max_x),
            max_z: self.int(rect.max_z),
        }
    }

    fn one(&self) -> BigInt {
        BigInt::from(1) << self.scale
    }
}

fn f64_power_of_two(bits: u32) -> f64 {
    libm::ldexp(1.0, bits as i32)
}

fn approximate(value: &BigInt) -> f64 {
    let bits = value.bits();
    if bits <= CONVERT_BITS {
        return i64::try_from(value).map_or(0.0, |small| small as f64);
    }
    let drop = u32::try_from(bits - CONVERT_BITS).unwrap_or(0);
    let high = value >> drop;
    i64::try_from(&high).map_or(0.0, |small| small as f64) * f64_power_of_two(drop)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ExactRect {
    min_x: BigInt,
    min_z: BigInt,
    max_x: BigInt,
    max_z: BigInt,
}

impl ExactRect {
    fn has_area(&self) -> bool {
        self.min_x < self.max_x && self.min_z < self.max_z
    }

    fn overlaps(&self, other: &ExactRect) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn clip(&self, other: &ExactRect) -> ExactRect {
        ExactRect {
            min_x: larger(&self.min_x, &other.min_x),
            min_z: larger(&self.min_z, &other.min_z),
            max_x: smaller(&self.max_x, &other.max_x),
            max_z: smaller(&self.max_z, &other.max_z),
        }
    }

    fn grown(&self, by: &BigInt) -> ExactRect {
        ExactRect {
            min_x: &self.min_x - by,
            min_z: &self.min_z - by,
            max_x: &self.max_x + by,
            max_z: &self.max_z + by,
        }
    }

    fn times(&self, by: &BigInt) -> ExactRect {
        ExactRect {
            min_x: &self.min_x * by,
            min_z: &self.min_z * by,
            max_x: &self.max_x * by,
            max_z: &self.max_z * by,
        }
    }

    fn subtract(&self, cut: &ExactRect, into: &mut Vec<ExactRect>) {
        if !self.overlaps(cut) {
            into.push(self.clone());
            return;
        }
        if self.min_x < cut.min_x {
            into.push(ExactRect {
                max_x: cut.min_x.clone(),
                ..self.clone()
            });
        }
        if cut.max_x < self.max_x {
            into.push(ExactRect {
                min_x: cut.max_x.clone(),
                ..self.clone()
            });
        }
        let min_x = larger(&self.min_x, &cut.min_x);
        let max_x = smaller(&self.max_x, &cut.max_x);
        if self.min_z < cut.min_z {
            into.push(ExactRect {
                min_x: min_x.clone(),
                min_z: self.min_z.clone(),
                max_x: max_x.clone(),
                max_z: cut.min_z.clone(),
            });
        }
        if cut.max_z < self.max_z {
            into.push(ExactRect {
                min_x,
                min_z: cut.max_z.clone(),
                max_x,
                max_z: self.max_z.clone(),
            });
        }
    }
}

fn larger(a: &BigInt, b: &BigInt) -> BigInt {
    if a >= b {
        a.clone()
    } else {
        b.clone()
    }
}

fn smaller(a: &BigInt, b: &BigInt) -> BigInt {
    if a <= b {
        a.clone()
    } else {
        b.clone()
    }
}

fn uncovered(rect: ExactRect, covers: &[ExactRect]) -> Vec<ExactRect> {
    let mut remaining = vec![rect];
    for cover in covers {
        let mut next = Vec::with_capacity(remaining.len());
        for piece in &remaining {
            piece.subtract(cover, &mut next);
        }
        remaining = next;
        if remaining.is_empty() {
            break;
        }
    }
    remaining.retain(ExactRect::has_area);
    remaining
}

struct Basis {
    bits: u32,
    cos_eighth: BigInt,
    half_root_two: BigInt,
    cos_three_eighths: BigInt,
}

fn basis_at(bits: u32) -> Basis {
    let one = BigInt::from(1);
    let square = &one << (2 * bits);
    let half = &square >> 1u32;
    let root_two_quarter = ((&square * &square) >> 3u32).sqrt();
    Basis {
        bits,
        cos_eighth: (&half + &root_two_quarter).sqrt(),
        half_root_two: half.sqrt(),
        cos_three_eighths: (&half - &root_two_quarter - &one).sqrt(),
    }
}

fn magnitude(value: &BigInt) -> BigInt {
    if value.sign() == Sign::Minus {
        -value
    } else {
        value.clone()
    }
}

fn floor_of(whole: &BigInt, terms: [&BigInt; 3]) -> BigInt {
    let [cos_eighth, half_root_two, cos_three_eighths] = terms;
    if terms.iter().all(|term| term.sign() == Sign::NoSign) {
        return whole.clone();
    }
    let slack =
        (magnitude(cos_eighth) + magnitude(half_root_two) + magnitude(cos_three_eighths)) * 2 + 1;
    let mut bits = FIRST_PRECISION_BITS;
    let mut last = whole.clone();
    while bits <= MOST_PRECISION_BITS {
        let basis = basis_at(bits);
        let scaled = (whole << basis.bits)
            + cos_eighth * &basis.cos_eighth
            + half_root_two * &basis.half_root_two
            + cos_three_eighths * &basis.cos_three_eighths;
        let low = (&scaled - &slack) >> basis.bits;
        if low == (&scaled + &slack) >> basis.bits {
            return low;
        }
        last = low;
        bits *= 2;
    }
    last
}

fn sign_of(value: &BigInt) -> Ordering {
    match value.sign() {
        Sign::Minus => Ordering::Less,
        Sign::NoSign => Ordering::Equal,
        Sign::Plus => Ordering::Greater,
    }
}

fn real_sign(value: &Field) -> Ordering {
    let [c0, c1, c2, c3, _, c5, c6, c7] = value;
    if c0.sign() == Sign::NoSign && c1 == c7 && c2 == c6 && c3 == c5 {
        return Ordering::Equal;
    }
    if sign_of(&floor_of(c0, [&(c1 - c7), &(c2 - c6), &(c3 - c5)])) == Ordering::Less {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

fn imaginary_sign(value: &Field) -> Ordering {
    let [_, c1, c2, c3, c4, c5, c6, c7] = value;
    if c4.sign() == Sign::NoSign && *c3 == -c5 && *c2 == -c6 && *c1 == -c7 {
        return Ordering::Equal;
    }
    if sign_of(&floor_of(c4, [&(c3 + c5), &(c2 + c6), &(c1 + c7)])) == Ordering::Less {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

fn zero_field() -> Field {
    std::array::from_fn(|_| BigInt::from(0))
}

fn field_of(value: &[i64; 8]) -> Field {
    std::array::from_fn(|k| BigInt::from(value[k]))
}

fn field_add(a: &Field, b: &Field) -> Field {
    std::array::from_fn(|k| &a[k] + &b[k])
}

fn field_sub(a: &Field, b: &Field) -> Field {
    std::array::from_fn(|k| &a[k] - &b[k])
}

fn field_scale(a: &Field, by: &BigInt) -> Field {
    std::array::from_fn(|k| &a[k] * by)
}

fn field_mul(a: &Field, b: &Field) -> Field {
    let mut out = zero_field();
    for (i, left) in a.iter().enumerate() {
        if left.sign() == Sign::NoSign {
            continue;
        }
        for (j, right) in b.iter().enumerate() {
            let product = left * right;
            let power = i + j;
            if power < 8 {
                out[power] += product;
            } else {
                out[power - 8] -= product;
            }
        }
    }
    out
}

fn conjugate(a: &Field) -> Field {
    std::array::from_fn(|k| if k == 0 { a[0].clone() } else { -&a[8 - k] })
}

fn unit_field(steps: i64) -> Field {
    let turn = normalize_heading(steps);
    let mut out = zero_field();
    if turn < HALF_ORDER {
        out[turn as usize] = BigInt::from(1);
    } else {
        out[(turn - HALF_ORDER) as usize] = BigInt::from(-1);
    }
    out
}

fn plane_field(x: BigInt, z: BigInt) -> Field {
    let mut out = zero_field();
    out[0] = x;
    out[4] = z;
    out
}

#[derive(Clone, Copy)]
struct Weights {
    cos_eighth: f64,
    half_root_two: f64,
    cos_three_eighths: f64,
}

fn weights() -> Weights {
    let root_two = libm::sqrt(2.0);
    Weights {
        cos_eighth: libm::sqrt(2.0 + root_two) / 2.0,
        half_root_two: libm::sqrt(0.5),
        cos_three_eighths: libm::sqrt(2.0 - root_two) / 2.0,
    }
}

#[derive(Clone)]
struct Placed {
    exact: Field,
    x: f64,
    z: f64,
    x_error: f64,
    z_error: f64,
}

fn placed(exact: Field) -> Placed {
    let w = weights();
    let mut slack = [0.0f64; 8];
    let c: [f64; 8] = std::array::from_fn(|k| {
        let value = approximate(&exact[k]);
        slack[k] = if exact[k].bits() > CONVERT_BITS {
            value.abs() * 2.0 * f64::EPSILON * f64_power_of_two(2)
        } else {
            0.0
        };
        value
    });
    let slack_sum: f64 = slack.iter().sum::<f64>() * 2.0;
    let d1 = c[1] - c[7];
    let d2 = c[2] - c[6];
    let d3 = c[3] - c[5];
    let e1 = c[3] + c[5];
    let e2 = c[2] + c[6];
    let e3 = c[1] + c[7];
    Placed {
        x: c[0] + d1 * w.cos_eighth + d2 * w.half_root_two + d3 * w.cos_three_eighths,
        z: c[4] + e1 * w.cos_eighth + e2 * w.half_root_two + e3 * w.cos_three_eighths,
        x_error: ROUNDING * (c[0].abs() + d1.abs() + d2.abs() + d3.abs()) + slack_sum,
        z_error: ROUNDING * (c[4].abs() + e1.abs() + e2.abs() + e3.abs()) + slack_sum,
        exact,
    }
}

struct PlacedEnd {
    heading: i64,
    position: Field,
}

struct Posed<'a> {
    outline: &'a Outline,
    lattice: &'a Lattice,
    vertices: Vec<Placed>,
    ends: Vec<PlacedEnd>,
    bound: ExactRect,
}

struct Probe {
    x: BigInt,
    z: BigInt,
}

impl<'a> Posed<'a> {
    fn new(outline: &'a Outline, pose: &Pose16, lattice: &'a Lattice) -> Posed<'a> {
        let heading = normalize_heading(pose.heading);
        let unit = BigInt::from(OUTLINE_UNITS_PER_LDU);
        let one = lattice.one();
        let origin = field_scale(
            &field_of(&pose.position),
            &(BigInt::from(STUD_LDU) * &unit * &one),
        );
        let along = unit_field(heading);
        let across = unit_field(heading + QUARTER_TURN);
        let vertices: Vec<Placed> = outline
            .points
            .iter()
            .map(|&[px, pz]| {
                let x = field_scale(&along, &(BigInt::from(px) * &one));
                let z = field_scale(&across, &(BigInt::from(pz) * &one));
                placed(field_add(&origin, &field_add(&x, &z)))
            })
            .collect();
        let end_step = BigInt::from(STUD_LDU) * &one;
        let ends = outline
            .ends
            .iter()
            .map(|end| {
                let world = compose_pose16(pose, end);
                PlacedEnd {
                    heading: normalize_heading(world.heading),
                    position: field_scale(&field_of(&world.position), &end_step),
                }
            })
            .collect();
        let bound = Self::bound_of(&vertices, &one);
        Posed {
            outline,
            lattice,
            vertices,
            ends,
            bound,
        }
    }

    fn bound_of(vertices: &[Placed], one: &BigInt) -> ExactRect {
        let unit = OUTLINE_UNITS_PER_LDU as f64;
        let mut min_x = f64::INFINITY;
        let mut min_z = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_z = f64::NEG_INFINITY;
        for v in vertices {
            min_x = min_x.min(v.x - v.x_error);
            max_x = max_x.max(v.x + v.x_error);
            min_z = min_z.min(v.z - v.z_error);
            max_z = max_z.max(v.z + v.z_error);
        }
        let lattice_one = approximate(one);
        let low = |value: f64| whole((value / (unit * lattice_one)).floor()) - 1;
        let high = |value: f64| whole((value / (unit * lattice_one)).ceil()) + 1;
        ExactRect {
            min_x: low(min_x),
            min_z: low(min_z),
            max_x: high(max_x),
            max_z: high(max_z),
        }
        .times(one)
    }

    fn coordinate(&self, vertex: usize, axis: Axis, target: &BigInt) -> Ordering {
        let v = &self.vertices[vertex];
        let (value, error) = match axis {
            Axis::X => (v.x, v.x_error),
            Axis::Z => (v.z, v.z_error),
        };
        let goal = approximate(target);
        let goal_error = ROUNDING * goal.abs() * 4.0;
        let difference = value - goal;
        let spread = error + goal_error + ROUNDING * (value.abs() + goal.abs());
        if difference > spread {
            return Ordering::Greater;
        }
        if difference < -spread {
            return Ordering::Less;
        }
        match axis {
            Axis::X => real_sign(&field_sub(
                &v.exact,
                &plane_field(target.clone(), BigInt::from(0)),
            )),
            Axis::Z => imaginary_sign(&field_sub(
                &v.exact,
                &plane_field(BigInt::from(0), target.clone()),
            )),
        }
    }

    fn orient(&self, a: usize, b: usize, px: &BigInt, pz: &BigInt) -> Ordering {
        let va = &self.vertices[a];
        let vb = &self.vertices[b];
        let cx = approximate(px);
        let cz = approximate(pz);
        let cx_error = ROUNDING * cx.abs() * 4.0;
        let cz_error = ROUNDING * cz.abs() * 4.0;
        let ux = vb.x - va.x;
        let uz = vb.z - va.z;
        let wx = cx - va.x;
        let wz = cz - va.z;
        let ux_error = va.x_error + vb.x_error + ROUNDING * ux.abs();
        let uz_error = va.z_error + vb.z_error + ROUNDING * uz.abs();
        let wx_error = va.x_error + cx_error + ROUNDING * wx.abs();
        let wz_error = va.z_error + cz_error + ROUNDING * wz.abs();
        let value = ux * wz - uz * wx;
        let spread = ux.abs() * wz_error
            + wz.abs() * ux_error
            + uz.abs() * wx_error
            + wx.abs() * uz_error
            + 2.0 * (ux_error * wz_error + uz_error * wx_error)
            + ROUNDING * ((ux * wz).abs() + (uz * wx).abs());
        if value > spread {
            return Ordering::Greater;
        }
        if value < -spread {
            return Ordering::Less;
        }
        let edge = field_sub(&vb.exact, &va.exact);
        let to = field_sub(&plane_field(px.clone(), pz.clone()), &va.exact);
        imaginary_sign(&field_mul(&conjugate(&edge), &to))
    }

    fn meets(&self, ldu_rect: &ExactRect) -> bool {
        if !ldu_rect.has_area() || !self.bound.overlaps(ldu_rect) {
            return false;
        }
        let unit = BigInt::from(OUTLINE_UNITS_PER_LDU);
        let rect = ldu_rect.times(&unit);
        let edges = &self.outline.edges;
        for edge in edges {
            if self.edge_meets(edge.from, edge.to, &rect) {
                return true;
            }
        }
        let probe = Probe {
            x: (&rect.min_x + &rect.max_x) / 2,
            z: (&rect.min_z + &rect.max_z) / 2,
        };
        self.contains(&probe)
    }

    fn edge_meets(&self, i: usize, j: usize, rect: &ExactRect) -> bool {
        let below = |axis: Axis, target: &BigInt| {
            self.coordinate(i, axis, target) != Ordering::Greater
                && self.coordinate(j, axis, target) != Ordering::Greater
        };
        let above = |axis: Axis, target: &BigInt| {
            self.coordinate(i, axis, target) != Ordering::Less
                && self.coordinate(j, axis, target) != Ordering::Less
        };
        if below(Axis::X, &rect.min_x)
            || above(Axis::X, &rect.max_x)
            || below(Axis::Z, &rect.min_z)
            || above(Axis::Z, &rect.max_z)
        {
            return false;
        }
        let corners = [
            (&rect.min_x, &rect.min_z),
            (&rect.max_x, &rect.min_z),
            (&rect.max_x, &rect.max_z),
            (&rect.min_x, &rect.max_z),
        ];
        let mut positive = false;
        let mut negative = false;
        for (x, z) in corners {
            match self.orient(i, j, x, z) {
                Ordering::Greater => positive = true,
                Ordering::Less => negative = true,
                Ordering::Equal => {}
            }
            if positive && negative {
                return true;
            }
        }
        false
    }

    fn contains(&self, probe: &Probe) -> bool {
        let mut winding: i64 = 0;
        for edge in &self.outline.edges {
            let a_above = self.coordinate(edge.from, Axis::Z, &probe.z) == Ordering::Greater;
            let b_above = self.coordinate(edge.to, Axis::Z, &probe.z) == Ordering::Greater;
            if a_above == b_above {
                continue;
            }
            let side = self.orient(edge.from, edge.to, &probe.x, &probe.z);
            if b_above && side == Ordering::Greater {
                winding += i64::from(edge.weight);
            } else if a_above && side == Ordering::Less {
                winding -= i64::from(edge.weight);
            }
        }
        winding != 0
    }

    fn end_against(&self, end: &PlacedEnd, axis: Axis, target: &BigInt) -> Ordering {
        match axis {
            Axis::X => real_sign(&field_sub(
                &end.position,
                &plane_field(target.clone(), BigInt::from(0)),
            )),
            Axis::Z => imaginary_sign(&field_sub(
                &end.position,
                &plane_field(BigInt::from(0), target.clone()),
            )),
        }
    }

    fn end_on(&self, end: &PlacedEnd, edge: &Edge) -> bool {
        let (across, along) = axes(edge.along);
        if !normal_to(end.heading, edge.along) {
            return false;
        }
        let line = self.lattice.int(edge.line);
        if self.end_against(end, across, &line) != Ordering::Equal {
            return false;
        }
        let from = self.lattice.int(edge.from);
        let to = self.lattice.int(edge.to);
        self.end_against(end, along, &from) != Ordering::Less
            && self.end_against(end, along, &to) != Ordering::Greater
    }

    fn joint_on_seam(&self, seam: &Edge) -> bool {
        self.ends.iter().any(|end| self.end_on(end, seam))
    }

    fn end_facing_off(&self, edge: &Edge) -> i32 {
        let (across, _) = axes(edge.along);
        let line = self.lattice.int(edge.line);
        for end in &self.ends {
            if !self.end_on(end, edge) {
                continue;
            }
            let forward = match edge.along {
                Axis::X => QUARTER_TURN,
                Axis::Z => 0,
            };
            let facing = if end.heading == forward { 1 } else { -1 };
            let behind = if facing > 0 {
                Ordering::Less
            } else {
                Ordering::Greater
            };
            let all_behind = self.ends.iter().all(|other| {
                std::ptr::eq(other, end) || self.end_against(other, across, &line) == behind
            });
            if all_behind {
                return facing;
            }
        }
        0
    }

    fn untabbed(&self, tables: &[Rect]) -> ExactRect {
        let mut clip = self.bound.clone();
        for table in tables {
            let sides = [
                Edge {
                    along: Axis::X,
                    line: table.min_z,
                    from: table.min_x,
                    to: table.max_x,
                },
                Edge {
                    along: Axis::X,
                    line: table.max_z,
                    from: table.min_x,
                    to: table.max_x,
                },
                Edge {
                    along: Axis::Z,
                    line: table.min_x,
                    from: table.min_z,
                    to: table.max_z,
                },
                Edge {
                    along: Axis::Z,
                    line: table.max_x,
                    from: table.min_z,
                    to: table.max_z,
                },
            ];
            for side in sides {
                let line = self.lattice.int(side.line);
                let from = self.lattice.int(side.from);
                let to = self.lattice.int(side.to);
                let (across_min, across_max, along_min, along_max) = match side.along {
                    Axis::X => (
                        &self.bound.min_z,
                        &self.bound.max_z,
                        &self.bound.min_x,
                        &self.bound.max_x,
                    ),
                    Axis::Z => (
                        &self.bound.min_x,
                        &self.bound.max_x,
                        &self.bound.min_z,
                        &self.bound.max_z,
                    ),
                };
                if !(across_min < &line
                    && &line < across_max
                    && along_min < &to
                    && &from < along_max)
                {
                    continue;
                }
                let facing = self.end_facing_off(&side);
                if facing == 0 {
                    continue;
                }
                match (side.along, facing > 0) {
                    (Axis::X, true) => clip.max_z = smaller(&clip.max_z, &line),
                    (Axis::X, false) => clip.min_z = larger(&clip.min_z, &line),
                    (Axis::Z, true) => clip.max_x = smaller(&clip.max_x, &line),
                    (Axis::Z, false) => clip.min_x = larger(&clip.min_x, &line),
                }
            }
        }
        clip
    }

    fn off_tables(&self, region: &PlanRegion) -> bool {
        let tables: Vec<ExactRect> = region
            .tables
            .iter()
            .map(|table| self.lattice.rect(table))
            .collect();
        let reach = self.lattice.int(region.overhang_ldu);
        let grown: Vec<ExactRect> = tables.iter().map(|table| table.grown(&reach)).collect();
        if uncovered(self.bound.clone(), &grown).is_empty() {
            return false;
        }
        let clip = self.untabbed(&region.tables);
        if !clip.has_area() {
            return false;
        }
        uncovered(clip, &grown)
            .iter()
            .any(|piece| self.meets(piece))
    }

    fn entirely_off(&self, region: &PlanRegion) -> bool {
        !region
            .tables
            .iter()
            .any(|table| self.meets(&self.lattice.rect(table)))
    }

    fn crosses(&self, seam: &Edge) -> bool {
        let lattice = self.lattice;
        let line = lattice.int(seam.line);
        let seam_from = lattice.int(seam.from);
        let seam_to = lattice.int(seam.to);
        let (along_min, along_max, across_min, across_max) = match seam.along {
            Axis::X => (
                &self.bound.min_x,
                &self.bound.max_x,
                &self.bound.min_z,
                &self.bound.max_z,
            ),
            Axis::Z => (
                &self.bound.min_z,
                &self.bound.max_z,
                &self.bound.min_x,
                &self.bound.max_x,
            ),
        };
        let from = larger(&seam_from, along_min);
        let to = smaller(&seam_to, along_max);
        if !(from < to && across_min < &line && &line < across_max) {
            return false;
        }
        if self.joint_on_seam(seam) {
            return false;
        }
        let side = |low: &BigInt, high: &BigInt| match seam.along {
            Axis::X => ExactRect {
                min_x: from.clone(),
                min_z: low.clone(),
                max_x: to.clone(),
                max_z: high.clone(),
            },
            Axis::Z => ExactRect {
                min_x: low.clone(),
                min_z: from.clone(),
                max_x: high.clone(),
                max_z: to.clone(),
            },
        };
        self.meets(&side(across_min, &line)) && self.meets(&side(&line, across_max))
    }
}

fn whole(value: f64) -> BigInt {
    let (mantissa, exponent) = dyadic(value);
    if exponent >= 0 {
        BigInt::from(mantissa) << (exponent as u32)
    } else {
        BigInt::from(mantissa >> ((-exponent) as u32).min(63))
    }
}

fn axes(along: Axis) -> (Axis, Axis) {
    match along {
        Axis::X => (Axis::Z, Axis::X),
        Axis::Z => (Axis::X, Axis::Z),
    }
}

fn normal_to(heading: i64, along: Axis) -> bool {
    let across = match along {
        Axis::X => QUARTER_TURN,
        Axis::Z => 0,
    };
    heading == across || heading == across + HALF_ORDER
}

struct Disks {
    x: Vec<BigInt>,
    z: Vec<BigInt>,
    r2: BigInt,
}

impl Disks {
    fn covered(&self, nx: &BigInt, nz: &BigInt, d: &BigInt) -> bool {
        let limit = &self.r2 * d * d;
        self.x.iter().zip(&self.z).any(|(cx, cz)| {
            let dx = nx - cx * d;
            let dz = nz - cz * d;
            &dx * &dx + &dz * &dz <= limit
        })
    }
}

fn in_range(low: &BigInt, high: &BigInt, num: &BigInt, den: &BigInt) -> bool {
    low * den <= *num && *num <= high * den
}

fn oriented(num: BigInt, den: BigInt) -> (BigInt, BigInt) {
    if den.sign() == Sign::Minus {
        (-num, -den)
    } else {
        (num, den)
    }
}

fn bisectors_covered(rect: &ExactRect, disks: &Disks) -> bool {
    let count = disks.x.len();
    let two = BigInt::from(2);
    for i in 0..count {
        for j in i + 1..count {
            let (xi, zi, xj, zj) = (&disks.x[i], &disks.z[i], &disks.x[j], &disks.z[j]);
            let rhs = xj * xj + zj * zj - xi * xi - zi * zi;
            if zj != zi {
                for edge in [&rect.min_x, &rect.max_x] {
                    let (num, den) = oriented(&rhs - &two * edge * (xj - xi), &two * (zj - zi));
                    if in_range(&rect.min_z, &rect.max_z, &num, &den)
                        && !disks.covered(&(edge * &den), &num, &den)
                    {
                        return false;
                    }
                }
            }
            if xj != xi {
                for edge in [&rect.min_z, &rect.max_z] {
                    let (num, den) = oriented(&rhs - &two * edge * (zj - zi), &two * (xj - xi));
                    if in_range(&rect.min_x, &rect.max_x, &num, &den)
                        && !disks.covered(&num, &(edge * &den), &den)
                    {
                        return false;
                    }
                }
            }
        }
    }
    true
}

fn circumcentres_covered(rect: &ExactRect, disks: &Disks) -> bool {
    let count = disks.x.len();
    let two = BigInt::from(2);
    for a in 0..count {
        for b in a + 1..count {
            for c in b + 1..count {
                let (ax, az) = (&disks.x[a], &disks.z[a]);
                let (bx, bz) = (&disks.x[b], &disks.z[b]);
                let (cx, cz) = (&disks.x[c], &disks.z[c]);
                let d = &two * (ax * (bz - cz) + bx * (cz - az) + cx * (az - bz));
                if d.sign() == Sign::NoSign {
                    continue;
                }
                let sa = ax * ax + az * az;
                let sb = bx * bx + bz * bz;
                let sc = cx * cx + cz * cz;
                let ux = &sa * (bz - cz) + &sb * (cz - az) + &sc * (az - bz);
                let uz = &sa * (cx - bx) + &sb * (ax - cx) + &sc * (bx - ax);
                let (ux, uz, d) = if d.sign() == Sign::Minus {
                    (-ux, -uz, -d)
                } else {
                    (ux, uz, d)
                };
                let inside = in_range(&rect.min_x, &rect.max_x, &ux, &d)
                    && in_range(&rect.min_z, &rect.max_z, &uz, &d);
                if inside && !disks.covered(&ux, &uz, &d) {
                    return false;
                }
            }
        }
    }
    true
}

fn squared_gap(low: &BigInt, high: &BigInt, at: &BigInt) -> BigInt {
    let gap = larger(&(low - at), &(at - high));
    let gap = larger(&gap, &BigInt::from(0));
    &gap * &gap
}

fn disks_cover(rect: &ExactRect, centres: &[(BigInt, BigInt)], radius: &BigInt) -> bool {
    let r2 = radius * radius;
    let mut disks = Disks {
        x: Vec::new(),
        z: Vec::new(),
        r2: r2.clone(),
    };
    for (cx, cz) in centres {
        if squared_gap(&rect.min_x, &rect.max_x, cx) + squared_gap(&rect.min_z, &rect.max_z, cz)
            > r2
        {
            continue;
        }
        disks.x.push(cx.clone());
        disks.z.push(cz.clone());
    }
    if disks.x.is_empty() {
        return false;
    }
    let one = BigInt::from(1);
    for x in [&rect.min_x, &rect.max_x] {
        for z in [&rect.min_z, &rect.max_z] {
            if !disks.covered(x, z, &one) {
                return false;
            }
        }
    }
    bisectors_covered(rect, &disks) && circumcentres_covered(rect, &disks)
}

fn out_of_reach(lattice: &Lattice, region: &PlanRegion, reach: &Reach, bounds: &Rect) -> bool {
    let radius = lattice.int(reach.limit_ldu);
    let strips: Vec<ExactRect> = reach
        .free
        .iter()
        .map(|edge| {
            let line = lattice.int(edge.line);
            let from = lattice.int(edge.from);
            let to = lattice.int(edge.to);
            match edge.along {
                Axis::X => ExactRect {
                    min_x: from,
                    min_z: &line - &radius,
                    max_x: to,
                    max_z: &line + &radius,
                },
                Axis::Z => ExactRect {
                    min_x: &line - &radius,
                    min_z: from,
                    max_x: &line + &radius,
                    max_z: to,
                },
            }
        })
        .collect();
    let mut centres = Vec::with_capacity(reach.free.len() * 2);
    for edge in &reach.free {
        let line = lattice.int(edge.line);
        let from = lattice.int(edge.from);
        let to = lattice.int(edge.to);
        match edge.along {
            Axis::X => {
                centres.push((from, line.clone()));
                centres.push((to, line));
            }
            Axis::Z => {
                centres.push((line.clone(), from));
                centres.push((line, to));
            }
        }
    }
    let tables: Vec<ExactRect> = region.tables.iter().map(|t| lattice.rect(t)).collect();
    uncovered(lattice.rect(bounds), &strips)
        .iter()
        .any(|piece| {
            tables.iter().any(|table| {
                table.overlaps(piece) && {
                    let clip = piece.clip(table);
                    clip.has_area() && !disks_cover(&clip, &centres, &radius)
                }
            })
        })
}

fn region_values(region: &PlanRegion, piece: &LaidPiece) -> Vec<f64> {
    let mut values = Vec::new();
    values.extend(region.room.values());
    values.extend(piece.bounds.values());
    for rect in region.tables.iter().chain(&region.obstacles) {
        values.extend(rect.values());
    }
    for seam in &region.seams {
        values.extend([seam.line, seam.from, seam.to]);
    }
    values.push(region.overhang_ldu);
    if let Some(reach) = &region.reach {
        values.push(reach.limit_ldu);
        for edge in &reach.free {
            values.extend([edge.line, edge.from, edge.to]);
        }
    }
    values
}

fn measurable(region: &PlanRegion, piece: &LaidPiece) -> bool {
    !region.tables.is_empty() && piece.bounds.finite() && region.tables.iter().all(Rect::finite)
}

pub fn laid_piece_findings(region: &PlanRegion, outline: &Outline, piece: &LaidPiece) -> u32 {
    if !region.room.overlaps(&piece.bounds) {
        return 0;
    }
    let mut found = 0;
    if !region.room.contains(&piece.bounds) {
        found |= CROSSES_PLAN_EDGE;
    }
    if region.obstacles.iter().any(|o| o.overlaps(&piece.bounds)) {
        found |= OVER_OBSTACLE;
    }
    if !measurable(region, piece) {
        return found | OVER_OBSTACLE;
    }
    if !outline.coherent() || outline.points.is_empty() {
        return found;
    }
    let lattice = Lattice::of(region_values(region, piece));
    let posed = Posed::new(outline, &piece.pose, &lattice);
    if posed.off_tables(region) {
        found |= if posed.entirely_off(region) {
            OFF_TABLES
        } else {
            OVERHANGS_TABLES
        };
    }
    if region.seams.iter().any(|seam| posed.crosses(seam)) {
        found |= CROSSES_SEAM;
    }
    if let Some(reach) = &region.reach {
        if out_of_reach(&lattice, region, reach, &piece.bounds) {
            found |= OUT_OF_REACH;
        }
    }
    found
}

pub fn laid_findings(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            Some(regions.iter().fold(0, |all, region| {
                all | laid_piece_findings(region, outline, piece)
            }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::ZERO;

    const UNIT: i64 = OUTLINE_UNITS_PER_LDU;

    fn rect(min_x: f64, min_z: f64, max_x: f64, max_z: f64) -> Rect {
        Rect {
            min_x,
            min_z,
            max_x,
            max_z,
        }
    }

    fn straight(length: i64, half_width: i64, tab: i64) -> Outline {
        let w = half_width * UNIT;
        let l = length * UNIT;
        let t = tab * UNIT;
        Outline {
            points: vec![[-t, -w], [l + t, -w], [l + t, w], [-t, w]],
            edges: (0..4)
                .map(|i| OutlineEdge {
                    from: i,
                    to: (i + 1) % 4,
                    weight: 1,
                })
                .collect(),
            ends: vec![
                Pose16::new(ZERO, HALF_ORDER),
                Pose16::new([length / i64::from(STUD_LDU), 0, 0, 0, 0, 0, 0, 0], 0),
            ],
        }
    }

    fn two_tables(overhang_ldu: f64) -> PlanRegion {
        PlanRegion {
            room: rect(0.0, 0.0, 4000.0, 4000.0),
            tables: vec![
                rect(1000.0, 1000.0, 2000.0, 3000.0),
                rect(2000.0, 1000.0, 3000.0, 3000.0),
            ],
            obstacles: vec![rect(1200.0, 2400.0, 1400.0, 2600.0)],
            seams: vec![Edge {
                along: Axis::Z,
                line: 2000.0,
                from: 1000.0,
                to: 3000.0,
            }],
            overhang_ldu,
            reach: None,
        }
    }

    fn at(studs_x: i64, studs_z: i64, heading: i64) -> LaidPiece {
        LaidPiece {
            outline: 0,
            pose: Pose16::new([studs_x, 0, 0, 0, studs_z, 0, 0, 0], heading),
            bounds: rect(
                (studs_x * 20) as f64 - 400.0,
                (studs_z * 20) as f64 - 400.0,
                (studs_x * 20) as f64 + 400.0,
                (studs_z * 20) as f64 + 400.0,
            ),
        }
    }

    #[test]
    fn a_straight_moved_across_a_seam_or_off_the_tables_reads_as_the_plan_rows_do() {
        let outline = straight(320, 60, 0);
        let region = two_tables(0.0);
        let findings = |piece: LaidPiece| {
            laid_piece_findings(
                &region,
                &outline,
                &LaidPiece {
                    bounds: rect(
                        (piece.pose.position[0] * 20) as f64,
                        (piece.pose.position[4] * 20) as f64 - 60.0,
                        (piece.pose.position[0] * 20) as f64 + 320.0,
                        (piece.pose.position[4] * 20) as f64 + 60.0,
                    ),
                    ..piece
                },
            )
        };
        assert_eq!(findings(at(60, 100, 0)), 0);
        assert_eq!(findings(at(92, 100, 0)), CROSSES_SEAM);
        assert_eq!(findings(at(84, 100, 0)), 0);
        assert_eq!(findings(at(60, 50, 0)), OVERHANGS_TABLES);
        assert_eq!(findings(at(60, 20, 0)), OFF_TABLES);
        assert_eq!(findings(at(60, 125, 0)), OVER_OBSTACLE);
        assert_eq!(findings(at(60, 0, 0)), OFF_TABLES | CROSSES_PLAN_EDGE);
    }

    #[test]
    fn a_tab_facing_off_a_table_edge_is_excused_and_a_corner_turned_piece_is_judged_by_its_outline()
    {
        let tabbed = straight(320, 60, 8);
        let region = two_tables(0.0);
        let facing_off = LaidPiece {
            outline: 0,
            pose: Pose16::new([150, 0, 0, 0, 100, 0, 0, 0], HALF_ORDER),
            bounds: rect(2680.0, 1940.0, 3008.0, 2060.0),
        };
        assert_eq!(laid_piece_findings(&region, &tabbed, &facing_off), 0);
        let plain = straight(320, 60, 0);
        let diagonal = at(60, 52, 2);
        let turned = laid_piece_findings(
            &region,
            &plain,
            &LaidPiece {
                bounds: rect(1100.0, 1000.0, 1500.0, 1400.0),
                ..diagonal
            },
        );
        assert_eq!(turned, OVERHANGS_TABLES);
    }

    #[test]
    fn pieces_on_every_heading_and_off_the_lattice_are_placed_where_their_outline_lies() {
        let outline = straight(320, 60, 0);
        let region = two_tables(0.0);
        for heading in 0..16 {
            for origin in [
                [70, 0, 0, 0, 100, 0, 0, 0],
                [70, 2, 0, 3, 100, -1, 1, 2],
                [70, 0, -3, 1, 100, 2, 0, -1],
            ] {
                let piece = LaidPiece {
                    outline: 0,
                    pose: Pose16::new(origin, heading),
                    bounds: rect(1000.0, 1300.0, 2000.0, 2300.0),
                };
                let lattice = Lattice::of(region_values(&region, &piece));
                let posed = Posed::new(&outline, &piece.pose, &lattice);
                for vertex in &posed.vertices {
                    let exact = &vertex.exact;
                    let value = |k: usize| approximate(&exact[k]);
                    let (mut x, mut z) = (0.0, 0.0);
                    for k in 0..8 {
                        let angle = k as f64 * std::f64::consts::FRAC_PI_8;
                        x += value(k) * libm::cos(angle);
                        z += value(k) * libm::sin(angle);
                    }
                    assert!((vertex.x - x).abs() <= vertex.x_error, "heading {heading}");
                    assert!((vertex.z - z).abs() <= vertex.z_error, "heading {heading}");
                }
                assert_eq!(
                    laid_piece_findings(&region, &outline, &piece),
                    0,
                    "heading {heading} at {origin:?}"
                );
                let low = LaidPiece {
                    pose: Pose16::new(
                        [
                            origin[0], origin[1], origin[2], origin[3], 44, origin[5], origin[6],
                            origin[7],
                        ],
                        heading,
                    ),
                    ..piece
                };
                let low_findings = laid_piece_findings(&region, &outline, &low);
                assert_ne!(
                    low_findings & (OVERHANGS_TABLES | OFF_TABLES),
                    0,
                    "heading {heading} at {origin:?}"
                );
            }
        }
    }

    #[test]
    fn a_piece_over_an_obstacle_or_beyond_reach_reads_so() {
        let outline = straight(320, 60, 0);
        let mut region = two_tables(0.0);
        region.reach = Some(Reach {
            limit_ldu: 300.0,
            free: vec![Edge {
                along: Axis::X,
                line: 1000.0,
                from: 1000.0,
                to: 3000.0,
            }],
        });
        let beside_obstacle = LaidPiece {
            bounds: rect(1200.0, 1800.0, 1520.0, 1920.0),
            ..at(60, 93, 0)
        };
        assert_eq!(
            laid_piece_findings(&region, &outline, &beside_obstacle),
            OUT_OF_REACH
        );
        let on_obstacle = LaidPiece {
            bounds: rect(1100.0, 2440.0, 1420.0, 2560.0),
            ..at(55, 125, 0)
        };
        assert_eq!(
            laid_piece_findings(&region, &outline, &on_obstacle),
            OVER_OBSTACLE | OUT_OF_REACH
        );
        let in_reach = LaidPiece {
            bounds: rect(1200.0, 1040.0, 1520.0, 1160.0),
            ..at(60, 55, 0)
        };
        assert_eq!(laid_piece_findings(&region, &outline, &in_reach), 0);
    }
}
