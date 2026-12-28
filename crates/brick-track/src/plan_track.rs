use std::cell::{OnceCell, RefCell};
use std::cmp::Ordering;
use std::sync::OnceLock;

use brick_geom::cover::{
    certified_cover, uncovered_areas, Cover, ExactArea, Lattice, Rect as CoverRect, UNDECIDED,
};
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{
    compose_pose16, normalize_heading, unit, wide, wide_add, wide_conjugate, wide_multiply,
    wide_plane, wide_rotate, wide_scale, wide_subtract, Pose16, WideZeta16,
};
use brick_rolling::real::Real;
use num_bigint::{BigInt, Sign};
const HALF_ORDER: i64 = 8;
const QUARTER_TURN: i64 = 4;
const ROUNDING: f64 = 16.0 * f64::EPSILON;
const FIRST_PRECISION_BITS: u32 = 64;
const PRECISION_LEVELS: usize = 8;
const CONVERT_BITS: u64 = 60;

pub const OVERHANGS_TABLES: u32 = 1;
pub const OFF_TABLES: u32 = 2;
pub const OVER_OBSTACLE: u32 = 4;
pub const CROSSES_SEAM: u32 = 8;
pub const OUT_OF_REACH: u32 = 16;
pub const CROSSES_PLAN_EDGE: u32 = 32;
pub const MEETS_TABLE: u32 = 64;
pub const SEAM_CROSSED: u32 = 1;
pub const SEAM_JOINED: u32 = 2;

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

    pub(crate) fn finite(&self) -> bool {
        self.values().iter().all(|value| value.is_finite())
    }

    fn spans_area(&self) -> bool {
        self.min_x < self.max_x && self.min_z < self.max_z
    }

    pub(crate) fn overlaps(&self, other: &Rect) -> bool {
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
    pub walls: Vec<Rect>,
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
    pub units_per_ldu: i64,
    pub points: Vec<[i64; 2]>,
    pub edges: Vec<OutlineEdge>,
    pub ends: Vec<Pose16>,
}

impl Outline {
    pub fn coherent(&self) -> bool {
        self.units_per_ldu > 0
            && self
                .edges
                .iter()
                .all(|edge| edge.from < self.points.len() && edge.to < self.points.len())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LaidPiece {
    pub outline: usize,
    pub pose: Pose16,
    pub offset_ldu: [f64; 2],
    pub bounds: Rect,
}

pub const ON_STUD_GRID: [f64; 2] = [0.0; 2];

impl LaidPiece {
    fn on_stud_grid(&self) -> bool {
        self.offset_ldu == ON_STUD_GRID
    }
}

type Field = WideZeta16;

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

type ExactRect = ExactArea;

fn has_area(rect: &ExactRect) -> bool {
    rect.min_x < rect.max_x && rect.min_z < rect.max_z
}

fn overlaps(a: &ExactRect, b: &ExactRect) -> bool {
    a.min_x < b.max_x && b.min_x < a.max_x && a.min_z < b.max_z && b.min_z < a.max_z
}

fn clipped(a: &ExactRect, b: &ExactRect) -> ExactRect {
    ExactRect {
        min_x: larger(&a.min_x, &b.min_x),
        min_z: larger(&a.min_z, &b.min_z),
        max_x: smaller(&a.max_x, &b.max_x),
        max_z: smaller(&a.max_z, &b.max_z),
    }
}

fn scaled(rect: &ExactRect, by: &BigInt) -> ExactRect {
    ExactRect {
        min_x: &rect.min_x * by,
        min_z: &rect.min_z * by,
        max_x: &rect.max_x * by,
        max_z: &rect.max_z * by,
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

fn exact_rect(lattice: &Lattice, rect: Rect) -> ExactRect {
    let [min_x, min_z, max_x, max_z] = lattice.rect(CoverRect {
        min_x: rect.min_x,
        min_z: rect.min_z,
        max_x: rect.max_x,
        max_z: rect.max_z,
    });
    ExactRect {
        min_x,
        min_z,
        max_x,
        max_z,
    }
}

#[derive(Clone)]
struct Basis {
    bits: u32,
    cos_eighth: BigInt,
    half_root_two: BigInt,
    cos_three_eighths: BigInt,
}

fn basis_at(level: usize) -> &'static Basis {
    static KNOWN: [OnceLock<Basis>; PRECISION_LEVELS] =
        [const { OnceLock::new() }; PRECISION_LEVELS];
    KNOWN[level].get_or_init(|| basis_computed(FIRST_PRECISION_BITS << level))
}

fn basis_computed(bits: u32) -> Basis {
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

fn sign_of(value: &BigInt) -> Ordering {
    match value.sign() {
        Sign::Minus => Ordering::Less,
        Sign::NoSign => Ordering::Equal,
        Sign::Plus => Ordering::Greater,
    }
}

fn combined_sign(whole: &BigInt, terms: [&BigInt; 3]) -> Ordering {
    let [cos_eighth, half_root_two, cos_three_eighths] = terms;
    let slack =
        (magnitude(cos_eighth) + magnitude(half_root_two) + magnitude(cos_three_eighths)) * 2 + 1;
    for level in 0..PRECISION_LEVELS {
        let basis = basis_at(level);
        let scaled = (whole << basis.bits)
            + cos_eighth * &basis.cos_eighth
            + half_root_two * &basis.half_root_two
            + cos_three_eighths * &basis.cos_three_eighths;
        if magnitude(&scaled) > slack {
            return sign_of(&scaled);
        }
    }
    Ordering::Less
}

fn real_sign(value: &Field) -> Ordering {
    let [c0, c1, c2, c3, _, c5, c6, c7] = value;
    if c0.sign() == Sign::NoSign && c1 == c7 && c2 == c6 && c3 == c5 {
        return Ordering::Equal;
    }
    combined_sign(c0, [&(c1 - c7), &(c2 - c6), &(c3 - c5)])
}

fn imaginary_sign(value: &Field) -> Ordering {
    let [_, c1, c2, c3, c4, c5, c6, c7] = value;
    if c4.sign() == Sign::NoSign && *c3 == -c5 && *c2 == -c6 && *c1 == -c7 {
        return Ordering::Equal;
    }
    combined_sign(c4, [&(c3 + c5), &(c2 + c6), &(c1 + c7)])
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
        slack[k] = if exact[k].bits() > u64::from(f64::MANTISSA_DIGITS) {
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

struct Turn {
    along: Field,
    across: Field,
}

impl Turn {
    fn new(heading: i64) -> Turn {
        let heading = normalize_heading(heading);
        Turn {
            along: wide(&unit(heading)),
            across: wide(&unit(heading + QUARTER_TURN)),
        }
    }

    fn apply(&self, [px, pz]: [i64; 2], one: &BigInt) -> Field {
        wide_add(
            &wide_scale(&self.along, &(BigInt::from(px) * one)),
            &wide_scale(&self.across, &(BigInt::from(pz) * one)),
        )
    }
}

fn offset_by(at: Field, piece: &LaidPiece, units: &BigInt, lattice: &Lattice) -> Field {
    if piece.on_stud_grid() {
        return at;
    }
    let [x, z] = piece.offset_ldu.map(|ldu| lattice.int(ldu) * units);
    wide_add(&at, &wide_plane(x, z))
}

fn origin(piece: &LaidPiece, units: &BigInt, lattice: &Lattice) -> Field {
    let studs = wide_scale(
        &wide(&piece.pose.position),
        &(BigInt::from(STUD_LDU) * units * lattice.one()),
    );
    offset_by(studs, piece, units, lattice)
}

fn placed_side(
    placed: &Placed,
    axis: Axis,
    goal: f64,
    target: impl FnOnce() -> BigInt,
) -> Ordering {
    let (value, error) = match axis {
        Axis::X => (placed.x, placed.x_error),
        Axis::Z => (placed.z, placed.z_error),
    };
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
        Axis::X => real_sign(&wide_subtract(
            &placed.exact,
            &wide_plane(target(), BigInt::from(0)),
        )),
        Axis::Z => imaginary_sign(&wide_subtract(
            &placed.exact,
            &wide_plane(BigInt::from(0), target()),
        )),
    }
}

fn strictly_inside(outline: &Outline, [px, pz]: [i128; 2]) -> bool {
    let mut winding: i64 = 0;
    for edge in &outline.edges {
        let [ax, az] = outline.points[edge.from].map(i128::from);
        let [bx, bz] = outline.points[edge.to].map(i128::from);
        let side = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
        if side == 0 && ax.min(bx) <= px && px <= ax.max(bx) && az.min(bz) <= pz && pz <= az.max(bz)
        {
            return false;
        }
        let a_above = az > pz;
        let b_above = bz > pz;
        if a_above == b_above {
            continue;
        }
        if b_above && side > 0 {
            winding += i64::from(edge.weight);
        } else if a_above && side < 0 {
            winding -= i64::from(edge.weight);
        }
    }
    winding != 0
}

fn interior_point(outline: &Outline) -> Option<[i64; 2]> {
    if outline.units_per_ldu < 2 || !outline.coherent() {
        return None;
    }
    if strictly_inside(outline, [0, 0]) {
        return Some([0, 0]);
    }
    let low = outline.points.iter().map(|point| point[1]).min()?;
    let high = outline.points.iter().map(|point| point[1]).max()?;
    let mut z = low + (high - low) / 2;
    while outline.points.iter().any(|point| point[1] == z) {
        z += 1;
    }
    let mut crossings: Vec<(f64, i64)> = outline
        .edges
        .iter()
        .filter_map(|edge| {
            let [ax, az] = outline.points[edge.from];
            let [bx, bz] = outline.points[edge.to];
            ((az > z) != (bz > z)).then(|| {
                let t = (z - az) as f64 / (bz - az) as f64;
                let weight = i64::from(edge.weight);
                (
                    ax as f64 + t * (bx - ax) as f64,
                    if bz > z { weight } else { -weight },
                )
            })
        })
        .collect();
    brick_math::sort_by(&mut crossings, |a, b| b.0.total_cmp(&a.0));
    let mut winding = 0;
    let mut widest: Option<(f64, f64)> = None;
    for pair in crossings.windows(2) {
        winding += pair[0].1;
        let width = pair[0].0 - pair[1].0;
        if winding != 0 && widest.is_none_or(|(most, _)| width > most) {
            widest = Some((width, (pair[0].0 + pair[1].0) / 2.0));
        }
    }
    let x = libm::round(widest?.1) as i64;
    strictly_inside(outline, [i128::from(x), i128::from(z)]).then_some([x, z])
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
    fn new(outline: &'a Outline, piece: &LaidPiece, lattice: &'a Lattice) -> Posed<'a> {
        let one = lattice.one();
        let turn = Turn::new(piece.pose.heading);
        let offsets: Vec<Field> = outline
            .points
            .iter()
            .map(|&point| turn.apply(point, &one))
            .collect();
        Self::placed_at(outline, piece, lattice, &offsets)
    }

    fn placed_at(
        outline: &'a Outline,
        piece: &LaidPiece,
        lattice: &'a Lattice,
        offsets: &[Field],
    ) -> Posed<'a> {
        let one = lattice.one();
        let origin = origin(piece, &BigInt::from(outline.units_per_ldu), lattice);
        let vertices: Vec<Placed> = offsets
            .iter()
            .map(|offset| placed(wide_add(&origin, offset)))
            .collect();
        let end_step = BigInt::from(STUD_LDU) * &one;
        let whole_ldu = BigInt::from(1);
        let ends = outline
            .ends
            .iter()
            .map(|end| {
                let world = compose_pose16(&piece.pose, end);
                let studs = wide_scale(&wide(&world.position), &end_step);
                PlacedEnd {
                    heading: normalize_heading(world.heading),
                    position: offset_by(studs, piece, &whole_ldu, lattice),
                }
            })
            .collect();
        let bound = Self::bound_of(&vertices, &one, outline.units_per_ldu);
        Posed {
            outline,
            lattice,
            vertices,
            ends,
            bound,
        }
    }

    fn bound_of(vertices: &[Placed], one: &BigInt, units_per_ldu: i64) -> ExactRect {
        let unit = units_per_ldu as f64;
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
            min_x: low(min_x) * one,
            min_z: low(min_z) * one,
            max_x: high(max_x) * one,
            max_z: high(max_z) * one,
        }
    }

    fn coordinate(&self, vertex: usize, axis: Axis, target: &BigInt) -> Ordering {
        placed_side(&self.vertices[vertex], axis, approximate(target), || {
            target.clone()
        })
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
        let edge = wide_subtract(&vb.exact, &va.exact);
        let to = wide_subtract(&wide_plane(px.clone(), pz.clone()), &va.exact);
        imaginary_sign(&wide_multiply(&wide_conjugate(&edge), &to))
    }

    fn meets(&self, ldu_rect: &ExactRect) -> bool {
        if !has_area(ldu_rect) || !overlaps(&self.bound, ldu_rect) {
            return false;
        }
        let unit = BigInt::from(self.outline.units_per_ldu);
        let rect = scaled(ldu_rect, &unit);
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

    fn beyond_disks(&self, clip: &ExactRect, disks: &Disks) -> bool {
        if disks.x.is_empty() {
            return self.meets(clip);
        }
        let unit = BigInt::from(self.outline.units_per_ldu);
        let outline_clip = scaled(clip, &unit);
        let sides = sides(clip);
        let bisectors = disks.bisectors();
        let holders = self.holders(disks, &unit);
        self.outline.edges.iter().any(|edge| {
            holders[edge.from] & holders[edge.to] == 0
                && self.edge_meets(edge.from, edge.to, &outline_clip)
                && self.edge_beyond_disks(edge.from, edge.to, &sides, &bisectors, disks)
        }) || !peaks_hold(clip, disks, &mut |x, z, over| {
            disks.covered(x, z, over) || !self.surrounds(x, z, over, clip)
        })
    }

    fn holders(&self, disks: &Disks, unit: &BigInt) -> Vec<u64> {
        let radius = approximate(&(&disks.r2 * unit * unit)).sqrt();
        let centres: Vec<[f64; 2]> = disks
            .x
            .iter()
            .zip(&disks.z)
            .take(64)
            .map(|(x, z)| [approximate(&(x * unit)), approximate(&(z * unit))])
            .collect();
        self.vertices
            .iter()
            .map(|vertex| {
                centres.iter().enumerate().fold(0, |held, (k, &centre)| {
                    let inside = beyond_in_floats(vertex, centre, radius) == Some(false);
                    held | u64::from(inside) << k
                })
            })
            .collect()
    }

    fn edge_beyond_disks(
        &self,
        from: usize,
        to: usize,
        sides: &[Line],
        bisectors: &[Line],
        disks: &Disks,
    ) -> bool {
        let over = wide_plane(BigInt::from(self.outline.units_per_ldu), BigInt::from(0));
        let [a, b] = [from, to].map(|vertex| Spot {
            at: self.vertices[vertex].exact.clone(),
            over: over.clone(),
        });
        let beyond = |spot: &Spot| {
            sides
                .iter()
                .all(|side| real_sign(&side.past(spot)) != Ordering::Less)
                && disks.miss(spot)
        };
        beyond(&a)
            || beyond(&b)
            || sides
                .iter()
                .chain(bisectors)
                .filter_map(|line| line.crossing(&a, &b))
                .any(|spot| beyond(&spot))
    }

    fn surrounds(&self, x: &BigInt, z: &BigInt, over: &BigInt, clip: &ExactRect) -> bool {
        let unit = BigInt::from(self.outline.units_per_ldu);
        let point = wide_plane(x * &unit, z * &unit);
        let pz = approximate(&(z * &unit)) / approximate(over);
        let at_max_x = *x == &clip.max_x * over;
        let at_max_z = *z == &clip.max_z * over;
        let flipped = |side: Ordering, flip: bool| if flip { side.reverse() } else { side };
        let offset =
            |vertex: usize| wide_subtract(&wide_scale(&self.vertices[vertex].exact, over), &point);
        let above = |vertex: usize| {
            let placed = &self.vertices[vertex];
            let spread = placed.z_error + ROUNDING * (placed.z.abs() + pz.abs()) * 4.0;
            let gap = placed.z - pz;
            if gap > spread {
                return true;
            }
            if gap < -spread {
                return false;
            }
            match imaginary_sign(&offset(vertex)) {
                Ordering::Equal => at_max_z,
                side => side == Ordering::Greater,
            }
        };
        let mut winding: i64 = 0;
        for edge in &self.outline.edges {
            let (a_above, b_above) = (above(edge.from), above(edge.to));
            if a_above == b_above {
                continue;
            }
            let (a, b) = (offset(edge.from), offset(edge.to));
            let along = wide_subtract(&b, &a);
            let side = imaginary_sign(&wide_multiply(&wide_conjugate(&a), &b))
                .then_with(|| flipped(real_sign(&along), at_max_z))
                .then_with(|| flipped(imaginary_sign(&along), !at_max_x));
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
            Axis::X => real_sign(&wide_subtract(
                &end.position,
                &wide_plane(target.clone(), BigInt::from(0)),
            )),
            Axis::Z => imaginary_sign(&wide_subtract(
                &end.position,
                &wide_plane(BigInt::from(0), target.clone()),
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

    fn lies_within(&self, table: &Rect) -> bool {
        let sides = [
            (
                Edge {
                    along: Axis::X,
                    line: table.min_z,
                    from: table.min_x,
                    to: table.max_x,
                },
                -1,
            ),
            (
                Edge {
                    along: Axis::X,
                    line: table.max_z,
                    from: table.min_x,
                    to: table.max_x,
                },
                1,
            ),
            (
                Edge {
                    along: Axis::Z,
                    line: table.min_x,
                    from: table.min_z,
                    to: table.max_z,
                },
                -1,
            ),
            (
                Edge {
                    along: Axis::Z,
                    line: table.max_x,
                    from: table.min_z,
                    to: table.max_z,
                },
                1,
            ),
        ];
        !sides.iter().any(|(edge, outward)| {
            let facing = self.end_facing_off(edge);
            facing != 0 && facing != *outward
        })
    }

    fn off_tables(&self, region: &Prepared) -> bool {
        let grown = &region.exact().grown;
        if uncovered_areas(&self.bound, grown).is_empty() {
            return false;
        }
        let clip = self.untabbed(&region.region.tables);
        has_area(&clip) && self.leaves(&clip, grown)
    }

    fn leaves(&self, clip: &ExactRect, covers: &[ExactRect]) -> bool {
        uncovered_areas(clip, covers)
            .iter()
            .any(|piece| self.meets(piece))
    }

    fn meets_any(&self, rects: &[Rect]) -> bool {
        rects
            .iter()
            .any(|&rect| self.meets(&exact_rect(self.lattice, rect)))
    }

    fn entirely_off(&self, region: &Prepared) -> bool {
        !region.exact().tables.iter().any(|table| self.meets(table))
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
        if self.end_facing_off(seam) != 0 {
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
    Lattice::of([value.trunc()]).int(value.trunc()) / Lattice::of([value.trunc()]).one()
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

struct Spot {
    at: Field,
    over: Field,
}

struct Line {
    inward: Field,
    twice_at: BigInt,
}

impl Line {
    fn new(x: BigInt, z: BigInt, twice_at: BigInt) -> Line {
        Line {
            inward: wide_plane(x, z),
            twice_at,
        }
    }

    fn past(&self, spot: &Spot) -> Field {
        let along = wide_multiply(&wide_conjugate(&self.inward), &spot.at);
        wide_subtract(
            &wide_add(&along, &wide_conjugate(&along)),
            &wide_scale(&spot.over, &self.twice_at),
        )
    }

    fn crossing(&self, a: &Spot, b: &Spot) -> Option<Spot> {
        let (past_a, past_b) = (self.past(a), self.past(b));
        let (behind, past_behind, ahead, past_ahead) =
            match real_sign(&past_a).cmp(&real_sign(&past_b)) {
                Ordering::Equal => return None,
                Ordering::Less => (a, past_a, b, past_b),
                Ordering::Greater => (b, past_b, a, past_a),
            };
        let between = |of_behind: &Field, of_ahead: &Field| {
            wide_subtract(
                &wide_multiply(&past_ahead, of_behind),
                &wide_multiply(&past_behind, of_ahead),
            )
        };
        Some(Spot {
            at: between(&behind.at, &ahead.at),
            over: between(&behind.over, &ahead.over),
        })
    }
}

fn sides(rect: &ExactRect) -> [Line; 4] {
    let whole = |value: i32| BigInt::from(value);
    [
        Line::new(whole(1), whole(0), 2 * &rect.min_x),
        Line::new(whole(-1), whole(0), -2 * &rect.max_x),
        Line::new(whole(0), whole(1), 2 * &rect.min_z),
        Line::new(whole(0), whole(-1), -2 * &rect.max_z),
    ]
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

    fn miss(&self, spot: &Spot) -> bool {
        let limit = wide_scale(&wide_multiply(&spot.over, &spot.over), &self.r2);
        self.x.iter().zip(&self.z).all(|(x, z)| {
            let centre = wide_multiply(&wide_plane(x.clone(), z.clone()), &spot.over);
            let gap = wide_subtract(&spot.at, &centre);
            let squared = wide_multiply(&wide_conjugate(&gap), &gap);
            real_sign(&wide_subtract(&squared, &limit)) == Ordering::Greater
        })
    }

    fn bisectors(&self) -> Vec<Line> {
        let centres: Vec<(&BigInt, &BigInt)> = self.x.iter().zip(&self.z).collect();
        let squared = |(x, z): (&BigInt, &BigInt)| x * x + z * z;
        centres
            .iter()
            .enumerate()
            .flat_map(|(k, &from)| centres[k + 1..].iter().map(move |&to| (from, to)))
            .map(|(from, to)| Line::new(to.0 - from.0, to.1 - from.1, squared(to) - squared(from)))
            .collect()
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

type Peak<'a> = &'a mut dyn FnMut(&BigInt, &BigInt, &BigInt) -> bool;

fn bisectors_hold(rect: &ExactRect, disks: &Disks, holds: Peak<'_>) -> bool {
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
                        && !holds(&(edge * &den), &num, &den)
                    {
                        return false;
                    }
                }
            }
            if xj != xi {
                for edge in [&rect.min_z, &rect.max_z] {
                    let (num, den) = oriented(&rhs - &two * edge * (zj - zi), &two * (xj - xi));
                    if in_range(&rect.min_x, &rect.max_x, &num, &den)
                        && !holds(&num, &(edge * &den), &den)
                    {
                        return false;
                    }
                }
            }
        }
    }
    true
}

fn circumcentres_hold(rect: &ExactRect, disks: &Disks, holds: Peak<'_>) -> bool {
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
                if inside && !holds(&ux, &uz, &d) {
                    return false;
                }
            }
        }
    }
    true
}

fn corners_hold(rect: &ExactRect, holds: Peak<'_>) -> bool {
    let one = BigInt::from(1);
    for x in [&rect.min_x, &rect.max_x] {
        for z in [&rect.min_z, &rect.max_z] {
            if !holds(x, z, &one) {
                return false;
            }
        }
    }
    true
}

fn peaks_hold(rect: &ExactRect, disks: &Disks, holds: Peak<'_>) -> bool {
    corners_hold(rect, holds)
        && bisectors_hold(rect, disks, holds)
        && circumcentres_hold(rect, disks, holds)
}

fn squared_gap(low: &BigInt, high: &BigInt, at: &BigInt) -> BigInt {
    let gap = larger(&(low - at), &(at - high));
    let gap = larger(&gap, &BigInt::from(0));
    &gap * &gap
}

fn disks_near(rect: &ExactRect, centres: &[(BigInt, BigInt)], radius: &BigInt) -> Disks {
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
    disks
}

fn disks_cover(rect: &ExactRect, disks: &Disks) -> bool {
    !disks.x.is_empty() && peaks_hold(rect, disks, &mut |x, z, over| disks.covered(x, z, over))
}

struct ReachArea {
    strips: Vec<(Rect, Axis)>,
    centres: Vec<(f64, f64)>,
    limit_ldu: f64,
    float_strips: Option<Vec<Rect>>,
    cover: RefCell<Cover>,
}

impl ReachArea {
    fn float_reach(&self, tables: &[Rect], bounds: &Rect) -> bool {
        if self.float_strips.is_none() {
            return false;
        }
        let mut cover = self.cover.borrow_mut();
        if cover.uncovered(cover_rect(*bounds), 0.0) == UNDECIDED {
            return false;
        }
        cover.pieces().iter().all(|left| {
            tables.iter().all(|table| {
                let clip = Rect {
                    min_x: left.min_x.max(table.min_x),
                    min_z: left.min_z.max(table.min_z),
                    max_x: left.max_x.min(table.max_x),
                    max_z: left.max_z.min(table.max_z),
                };
                !(clip.min_x < clip.max_x && clip.min_z < clip.max_z) || self.near_disk(&clip)
            })
        })
    }

    fn near_disk(&self, bounds: &Rect) -> bool {
        let r = self.limit_ldu;
        if r.partial_cmp(&0.0) != Some(Ordering::Greater) {
            return false;
        }
        let size =
            bounds.min_x.abs() + bounds.min_z.abs() + bounds.max_x.abs() + bounds.max_z.abs();
        if (size + r).partial_cmp(&1.0e12) != Some(Ordering::Less) {
            return false;
        }
        let r2 = r * r * (1.0 - HULL_SLACK);
        let pad = f64::EPSILON * 8.0 * (size + r + 1.0);
        let inside = |x: f64, z: f64, cx: f64, cz: f64| {
            let dx = (x - cx).abs() + pad;
            let dz = (z - cz).abs() + pad;
            (dx * dx + dz * dz) * (1.0 + HULL_SLACK) <= r2
        };
        self.centres.iter().any(|&(cx, cz)| {
            inside(bounds.min_x, bounds.min_z, cx, cz)
                && inside(bounds.min_x, bounds.max_z, cx, cz)
                && inside(bounds.max_x, bounds.min_z, cx, cz)
                && inside(bounds.max_x, bounds.max_z, cx, cz)
        })
    }
}

struct ExactRegion {
    lattice: Lattice,
    tables: Vec<ExactRect>,
    grown: Vec<ExactRect>,
    walls: Vec<ExactRect>,
}

struct FloatCover {
    grown: Option<Vec<Rect>>,
    cover: RefCell<Cover>,
}

impl FloatCover {
    fn new(rects: &[Rect], by: f64) -> FloatCover {
        let grown: Option<Vec<Rect>> = rects.iter().map(|&rect| grown_float(rect, by)).collect();
        FloatCover {
            cover: RefCell::new(Cover::new(
                grown
                    .as_deref()
                    .unwrap_or(&[])
                    .iter()
                    .map(|&rect| cover_rect(rect))
                    .collect(),
            )),
            grown,
        }
    }

    fn holds(&self, hull: &Hull) -> bool {
        hull.x.is_bounded()
            && hull.z.is_bounded()
            && self.grown.as_ref().is_some_and(|grown| {
                grown.iter().any(|rect| {
                    rect.min_x <= hull.x.lo()
                        && hull.x.hi() <= rect.max_x
                        && rect.min_z <= hull.z.lo()
                        && hull.z.hi() <= rect.max_z
                }) || self.cover.borrow_mut().uncovered(
                    CoverRect {
                        min_x: hull.x.lo(),
                        min_z: hull.z.lo(),
                        max_x: hull.x.hi(),
                        max_z: hull.z.hi(),
                    },
                    0.0,
                ) == 0
            })
    }
}

struct Prepared<'a> {
    region: &'a PlanRegion,
    pieces: &'a [LaidPiece],
    exact: OnceCell<ExactRegion>,
    exact_reach: OnceCell<ExactReach>,
    reach_floats: OnceCell<ReachFloats>,
    on_tables: FloatCover,
    within_walls: FloatCover,
    reach: Option<ReachArea>,
    measurable: bool,
}

fn cover_rect(rect: Rect) -> CoverRect {
    CoverRect {
        min_x: rect.min_x,
        min_z: rect.min_z,
        max_x: rect.max_x,
        max_z: rect.max_z,
    }
}

fn grown_float(rect: Rect, by: f64) -> Option<Rect> {
    let grown = certified_cover(cover_rect(rect), by)?;
    Some(Rect {
        min_x: grown.min_x,
        min_z: grown.min_z,
        max_x: grown.max_x,
        max_z: grown.max_z,
    })
}

impl<'a> Prepared<'a> {
    fn new(region: &'a PlanRegion, pieces: &'a [LaidPiece]) -> Prepared<'a> {
        let reach = region.reach.as_ref().map(|reach| {
            let strips = reach
                .free
                .iter()
                .map(|edge| match edge.along {
                    Axis::X => (
                        Rect {
                            min_x: edge.from,
                            min_z: edge.line,
                            max_x: edge.to,
                            max_z: edge.line,
                        },
                        Axis::X,
                    ),
                    Axis::Z => (
                        Rect {
                            min_x: edge.line,
                            min_z: edge.from,
                            max_x: edge.line,
                            max_z: edge.to,
                        },
                        Axis::Z,
                    ),
                })
                .collect();
            let centres = reach
                .free
                .iter()
                .flat_map(|edge| match edge.along {
                    Axis::X => [(edge.from, edge.line), (edge.to, edge.line)],
                    Axis::Z => [(edge.line, edge.from), (edge.line, edge.to)],
                })
                .collect();
            let float_strips: Option<Vec<Rect>> = reach
                .free
                .iter()
                .map(|edge| {
                    let band = match edge.along {
                        Axis::X => Rect {
                            min_x: edge.from,
                            min_z: edge.line,
                            max_x: edge.to,
                            max_z: edge.line,
                        },
                        Axis::Z => Rect {
                            min_x: edge.line,
                            min_z: edge.from,
                            max_x: edge.line,
                            max_z: edge.to,
                        },
                    };
                    let grown = grown_float(band, reach.limit_ldu)?;
                    Some(match edge.along {
                        Axis::X => Rect {
                            min_x: edge.from,
                            max_x: edge.to,
                            ..grown
                        },
                        Axis::Z => Rect {
                            min_z: edge.from,
                            max_z: edge.to,
                            ..grown
                        },
                    })
                })
                .collect();
            ReachArea {
                strips,
                centres,
                limit_ldu: reach.limit_ldu,
                cover: RefCell::new(Cover::new(
                    float_strips
                        .as_deref()
                        .unwrap_or(&[])
                        .iter()
                        .map(|&strip| cover_rect(strip))
                        .collect(),
                )),
                float_strips,
            }
        });
        Prepared {
            region,
            pieces,
            exact: OnceCell::new(),
            exact_reach: OnceCell::new(),
            reach_floats: OnceCell::new(),
            on_tables: FloatCover::new(&region.tables, region.overhang_ldu),
            within_walls: FloatCover::new(&region.walls, 0.0),
            reach,
            measurable: !region.tables.is_empty() && region.tables.iter().all(Rect::finite),
        }
    }

    fn exact(&self) -> &ExactRegion {
        self.exact.get_or_init(|| {
            let region = self.region;
            let lattice = Lattice::of(region_values(region, self.pieces));
            let tables: Vec<ExactRect> = region
                .tables
                .iter()
                .map(|&table| exact_rect(&lattice, table))
                .collect();
            let by = lattice.int(region.overhang_ldu);
            let grown = tables
                .iter()
                .map(|table| ExactRect {
                    min_x: &table.min_x - &by,
                    min_z: &table.min_z - &by,
                    max_x: &table.max_x + &by,
                    max_z: &table.max_z + &by,
                })
                .collect();
            let walls = region
                .walls
                .iter()
                .map(|&wall| exact_rect(&lattice, wall))
                .collect();
            ExactRegion {
                lattice,
                tables,
                grown,
                walls,
            }
        })
    }

    fn in_reach(&self, bounds: &Rect) -> bool {
        self.reach.as_ref().is_none_or(|reach| {
            reach.float_strips.as_ref().is_some_and(|strips| {
                strips.iter().any(|strip| strip.contains(bounds))
                    || reach.cover.borrow_mut().uncovered(cover_rect(*bounds), 0.0) == 0
            }) || reach.near_disk(bounds)
                || reach.float_reach(&self.region.tables, bounds)
        })
    }

    fn exact_reach(&self) -> &ExactReach {
        self.exact_reach.get_or_init(|| {
            let exact = self.exact();
            let reach = self.reach.as_ref();
            let Some(reach) = reach else {
                return ExactReach {
                    strips: Vec::new(),
                    centres: Vec::new(),
                    radius: BigInt::from(0),
                };
            };
            let radius = exact.lattice.int(reach.limit_ldu);
            let strips = reach
                .strips
                .iter()
                .map(|(band, along)| {
                    let edge = exact_rect(&exact.lattice, *band);
                    match along {
                        Axis::X => ExactRect {
                            min_z: &edge.min_z - &radius,
                            max_z: &edge.max_z + &radius,
                            ..edge
                        },
                        Axis::Z => ExactRect {
                            min_x: &edge.min_x - &radius,
                            max_x: &edge.max_x + &radius,
                            ..edge
                        },
                    }
                })
                .collect();
            let centres = reach
                .centres
                .iter()
                .map(|&(x, z)| (exact.lattice.int(x), exact.lattice.int(z)))
                .collect();
            ExactReach {
                strips,
                centres,
                radius,
            }
        })
    }

    fn out_of_reach(&self, bounds: &Rect) -> bool {
        if self.reach.is_none() {
            return false;
        }
        let exact = self.exact();
        let reach = self.exact_reach();
        uncovered_areas(&exact_rect(&exact.lattice, *bounds), &reach.strips)
            .iter()
            .any(|piece| {
                exact.tables.iter().any(|table| {
                    overlaps(table, piece) && {
                        let clip = clipped(piece, table);
                        has_area(&clip)
                            && !disks_cover(
                                &clip,
                                &disks_near(&clip, &reach.centres, &reach.radius),
                            )
                    }
                })
            })
    }

    fn reach_floats(&self) -> &ReachFloats {
        self.reach_floats.get_or_init(|| {
            let exact = self.exact();
            let reach = self.exact_reach();
            let corners = |rect: &ExactRect| {
                [&rect.min_x, &rect.min_z, &rect.max_x, &rect.max_z].map(approximate)
            };
            ReachFloats {
                tables: exact.tables.iter().map(corners).collect(),
                strips: reach.strips.iter().map(corners).collect(),
                centres: reach
                    .centres
                    .iter()
                    .map(|(x, z)| [approximate(x), approximate(z)])
                    .collect(),
                radius: approximate(&reach.radius),
            }
        })
    }

    fn beyond_reach_at(&self, bounds: &Rect, point: &Placed, units_per_ldu: i64) -> bool {
        if self.reach.is_none() {
            return false;
        }
        let exact = self.exact();
        let reach = self.exact_reach();
        let floats = self.reach_floats();
        let unit = BigInt::from(units_per_ldu);
        let unit_f = units_per_ldu as f64;
        let side = |axis: Axis, goal: f64, target: &BigInt| {
            placed_side(point, axis, goal * unit_f, || target * &unit)
        };
        let within = |goals: &[f64; 4], rect: &ExactRect| {
            side(Axis::X, goals[0], &rect.min_x) == Ordering::Greater
                && side(Axis::X, goals[2], &rect.max_x) == Ordering::Less
                && side(Axis::Z, goals[1], &rect.min_z) == Ordering::Greater
                && side(Axis::Z, goals[3], &rect.max_z) == Ordering::Less
        };
        let clear = |goals: &[f64; 4], rect: &ExactRect| {
            side(Axis::X, goals[0], &rect.min_x) == Ordering::Less
                || side(Axis::X, goals[2], &rect.max_x) == Ordering::Greater
                || side(Axis::Z, goals[1], &rect.min_z) == Ordering::Less
                || side(Axis::Z, goals[3], &rect.max_z) == Ordering::Greater
        };
        let bounds = exact_rect(&exact.lattice, *bounds);
        let bound_goals =
            [&bounds.min_x, &bounds.min_z, &bounds.max_x, &bounds.max_z].map(approximate);
        within(&bound_goals, &bounds)
            && floats
                .strips
                .iter()
                .zip(&reach.strips)
                .all(|(goals, strip)| clear(goals, strip))
            && floats
                .tables
                .iter()
                .zip(&exact.tables)
                .any(|(goals, table)| within(goals, table))
            && (0..reach.centres.len()).all(|k| self.beyond_disk(point, k, &unit, unit_f))
    }

    fn beyond_disk(&self, point: &Placed, k: usize, unit: &BigInt, unit_f: f64) -> bool {
        let floats = self.reach_floats();
        let centre = floats.centres[k].map(|value| value * unit_f);
        let radius = floats.radius * unit_f;
        if let Some(beyond) = beyond_in_floats(point, centre, radius) {
            return beyond;
        }
        let reach = self.exact_reach();
        let (centre_x, centre_z) = &reach.centres[k];
        let gap = wide_subtract(&point.exact, &wide_plane(centre_x * unit, centre_z * unit));
        let squared = wide_multiply(&wide_conjugate(&gap), &gap);
        let radius = &reach.radius * unit;
        real_sign(&wide_subtract(
            &squared,
            &wide_plane(&radius * &radius, BigInt::from(0)),
        )) == Ordering::Greater
    }

    fn outline_out_of_reach<'o>(
        &self,
        bounds: &Rect,
        mut posed: impl FnMut() -> Posed<'o>,
    ) -> bool {
        if self.reach.is_none() {
            return false;
        }
        let exact = self.exact();
        let reach = self.exact_reach();
        let built = OnceCell::new();
        uncovered_areas(&exact_rect(&exact.lattice, *bounds), &reach.strips)
            .iter()
            .any(|piece| {
                exact.tables.iter().any(|table| {
                    overlaps(table, piece) && {
                        let clip = clipped(piece, table);
                        has_area(&clip) && {
                            let disks = disks_near(&clip, &reach.centres, &reach.radius);
                            !disks_cover(&clip, &disks)
                                && built.get_or_init(&mut posed).beyond_disks(&clip, &disks)
                        }
                    }
                })
            })
    }
}

fn beyond_in_floats(point: &Placed, [cx, cz]: [f64; 2], radius: f64) -> Option<bool> {
    let gap = |value: f64, error: f64, goal: f64| {
        (
            (value - goal).abs(),
            error + ROUNDING * goal.abs() * 4.0 + ROUNDING * (value.abs() + goal.abs()),
        )
    };
    let (dx, ex) = gap(point.x, point.x_error, cx);
    let (dz, ez) = gap(point.z, point.z_error, cz);
    let radius_error = ROUNDING * radius.abs() * 4.0;
    let low_x = (dx - ex).max(0.0);
    let low_z = (dz - ez).max(0.0);
    let near = (low_x * low_x + low_z * low_z) * (1.0 - ROUNDING);
    let far = ((dx + ex) * (dx + ex) + (dz + ez) * (dz + ez)) * (1.0 + ROUNDING);
    let low_radius = (radius - radius_error).max(0.0);
    let high_radius = radius + radius_error;
    if near > high_radius * high_radius * (1.0 + ROUNDING) {
        return Some(true);
    }
    if far <= low_radius * low_radius * (1.0 - ROUNDING) {
        return Some(false);
    }
    None
}

struct ReachFloats {
    tables: Vec<[f64; 4]>,
    strips: Vec<[f64; 4]>,
    centres: Vec<[f64; 2]>,
    radius: f64,
}

struct ExactReach {
    strips: Vec<ExactRect>,
    centres: Vec<(BigInt, BigInt)>,
    radius: BigInt,
}

#[derive(Clone, Copy)]
struct Hull {
    x: Real,
    z: Real,
}

fn turns() -> &'static [(Real, Real); 16] {
    static TURNS: OnceLock<[(Real, Real); 16]> = OnceLock::new();
    TURNS.get_or_init(|| std::array::from_fn(|k| turn(k as i64)))
}

fn turned(heading: i64) -> (Real, Real) {
    turns()[normalize_heading(heading) as usize]
}

fn turn(heading: i64) -> (Real, Real) {
    let w = Real::exact(2.0).sqrt();
    let cos_eighth = Real::exact(2.0).plus(w).sqrt().scale(0.5);
    let sin_eighth = Real::exact(2.0).minus(w).sqrt().scale(0.5);
    let half = Real::exact(0.5).sqrt();
    let k = normalize_heading(heading);
    let (c, s) = match k % QUARTER_TURN {
        0 => (Real::ONE, Real::ZERO),
        1 => (cos_eighth, sin_eighth),
        2 => (half, half),
        _ => (sin_eighth, cos_eighth),
    };
    match k / QUARTER_TURN {
        0 => (c, s),
        1 => (s.negated(), c),
        2 => (c.negated(), s.negated()),
        _ => (s, c.negated()),
    }
}

const HULL_SLACK: f64 = 1.0e-9;

#[derive(Clone, Copy)]
struct FloatTurn {
    c: f64,
    s: f64,
}

fn float_turn(heading: i64) -> FloatTurn {
    let (c, s) = turned(heading);
    FloatTurn {
        c: c.mid(),
        s: s.mid(),
    }
}

fn studs_float(position: &[i64; 8]) -> (f64, f64, f64) {
    let mut x = 0.0;
    let mut z = 0.0;
    let mut size = 0.0;
    for (power, &coefficient) in position.iter().enumerate() {
        if coefficient == 0 {
            continue;
        }
        let turn = float_turn(power as i64);
        let amount = coefficient as f64 * STUD_LDU as f64;
        x += amount * turn.c;
        z += amount * turn.s;
        size += amount.abs();
    }
    (x, z, size)
}

pub(crate) fn posed_studs(pose: &Pose16) -> [f64; 2] {
    let (x, z, _) = studs_float(&pose.position);
    [x, z]
}

fn origin_float(piece: &LaidPiece) -> (f64, f64, f64) {
    let (x, z, size) = studs_float(&piece.pose.position);
    let [dx, dz] = piece.offset_ldu;
    (x + dx, z + dz, size + dx.abs() + dz.abs())
}

pub(crate) fn posed_points(outline: &Outline, piece: &LaidPiece) -> Vec<[f64; 2]> {
    let (ox, oz, _) = origin_float(piece);
    let turn = float_turn(piece.pose.heading);
    let unit = outline.units_per_ldu as f64;
    outline
        .points
        .iter()
        .map(|&[px, pz]| {
            let lx = px as f64 / unit;
            let lz = pz as f64 / unit;
            [
                ox + lx * turn.c - lz * turn.s,
                oz + lx * turn.s + lz * turn.c,
            ]
        })
        .collect()
}

fn local_bounds(outline: &Outline, heading: i64) -> Rect {
    let turn = float_turn(heading);
    let unit = outline.units_per_ldu as f64;
    let mut bound = Rect {
        min_x: f64::INFINITY,
        min_z: f64::INFINITY,
        max_x: f64::NEG_INFINITY,
        max_z: f64::NEG_INFINITY,
    };
    for &[px, pz] in &outline.points {
        let lx = px as f64 / unit;
        let lz = pz as f64 / unit;
        let x = lx * turn.c - lz * turn.s;
        let z = lx * turn.s + lz * turn.c;
        bound.min_x = bound.min_x.min(x);
        bound.min_z = bound.min_z.min(z);
        bound.max_x = bound.max_x.max(x);
        bound.max_z = bound.max_z.max(z);
    }
    bound
}

fn hull(outline: &Outline, local: &Rect, piece: &LaidPiece) -> Hull {
    let (ox, oz, size) = origin_float(piece);
    let reach = local.min_x.abs() + local.max_x.abs() + local.min_z.abs() + local.max_z.abs();
    let slack = HULL_SLACK * (1.0 + size + reach) + (outline.points.len() as f64) * f64::EPSILON;
    Hull {
        x: Real::between(ox + local.min_x - slack, ox + local.max_x + slack),
        z: Real::between(oz + local.min_z - slack, oz + local.max_z + slack),
    }
}

fn region_values(region: &PlanRegion, pieces: &[LaidPiece]) -> Vec<f64> {
    let mut values = Vec::new();
    values.extend(region.room.values());
    for rect in [&region.tables, &region.obstacles, &region.walls]
        .into_iter()
        .flatten()
    {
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
    for piece in pieces {
        values.extend(piece.bounds.values());
        values.extend(piece.offset_ldu);
    }
    values
}

struct Locals {
    bounds: Vec<[Option<Rect>; 16]>,
    turned: Vec<[Option<TurnedOutline>; 16]>,
    interiors: Vec<Option<Option<[i64; 2]>>>,
}

#[derive(Clone)]
struct TurnedOutline {
    one: BigInt,
    offsets: Vec<Field>,
    interior: Option<Field>,
}

impl Locals {
    fn new(outlines: usize) -> Locals {
        Locals {
            bounds: vec![[None; 16]; outlines],
            turned: vec![std::array::from_fn(|_| None); outlines],
            interiors: vec![None; outlines],
        }
    }

    fn bound(&mut self, index: usize, outline: &Outline, heading: i64) -> Rect {
        let turn = normalize_heading(heading) as usize;
        let slot = &mut self.bounds[index][turn];
        *slot.get_or_insert_with(|| local_bounds(outline, heading))
    }

    fn turned(
        &mut self,
        index: usize,
        outline: &Outline,
        heading: i64,
        one: &BigInt,
    ) -> &TurnedOutline {
        let interior = *self.interiors[index].get_or_insert_with(|| interior_point(outline));
        let slot = &mut self.turned[index][normalize_heading(heading) as usize];
        if slot.as_ref().is_some_and(|turned| turned.one != *one) {
            *slot = None;
        }
        slot.get_or_insert_with(|| {
            let turn = Turn::new(heading);
            TurnedOutline {
                one: one.clone(),
                offsets: outline
                    .points
                    .iter()
                    .map(|&point| turn.apply(point, one))
                    .collect(),
                interior: interior.map(|point| turn.apply(point, one)),
            }
        })
    }

    fn posed<'a>(
        &mut self,
        outline: &'a Outline,
        piece: &LaidPiece,
        lattice: &'a Lattice,
    ) -> Posed<'a> {
        let turned = self.turned(piece.outline, outline, piece.pose.heading, &lattice.one());
        Posed::placed_at(outline, piece, lattice, &turned.offsets)
    }

    fn interior(
        &mut self,
        outline: &Outline,
        piece: &LaidPiece,
        lattice: &Lattice,
    ) -> Option<Placed> {
        let interior = self
            .turned(piece.outline, outline, piece.pose.heading, &lattice.one())
            .interior
            .as_ref()?;
        Some(placed(wide_add(
            &origin(piece, &BigInt::from(outline.units_per_ldu), lattice),
            interior,
        )))
    }
}

fn rational_along(position: &[i64; 8], axis: Axis) -> bool {
    let [_, c1, c2, c3, _, c5, c6, c7] = *position;
    match axis {
        Axis::X => c1 == c7 && c2 == c6 && c3 == c5,
        Axis::Z => c3 == -c5 && c2 == -c6 && c1 == -c7,
    }
}

fn exact_ldu(position: &[i64; 8], axis: Axis) -> Option<f64> {
    if !rational_along(position, axis) {
        return None;
    }
    let whole = if axis == Axis::X {
        position[0]
    } else {
        position[4]
    };
    let ldu = whole.checked_mul(i64::from(STUD_LDU))?;
    (ldu.unsigned_abs() < (1 << 52)).then_some(ldu as f64)
}

fn end_float(position: &[i64; 8], axis: Axis) -> (f64, f64) {
    let (x, z, size) = studs_float(position);
    let slack = HULL_SLACK * (1.0 + size);
    (if axis == Axis::X { x } else { z }, slack)
}

fn fast_end_on(end: &Pose16, seam: &Edge) -> Option<bool> {
    let (across, along) = axes(seam.along);
    if !normal_to(normalize_heading(end.heading), seam.along) {
        return Some(false);
    }
    if !rational_along(&end.position, across) {
        return Some(false);
    }
    let line = exact_ldu(&end.position, across)?;
    if line != seam.line {
        return Some(false);
    }
    let (at, slack) = end_float(&end.position, along);
    if let Some(exact) = exact_ldu(&end.position, along) {
        return Some(seam.from <= exact && exact <= seam.to);
    }
    if at - slack > seam.from && at + slack < seam.to {
        Some(true)
    } else if at + slack < seam.from || at - slack > seam.to {
        Some(false)
    } else {
        None
    }
}

fn fast_seams(
    prepared: &Prepared,
    outline: &Outline,
    piece: &LaidPiece,
    hull: &Hull,
) -> Option<bool> {
    if !(hull.x.is_bounded() && hull.z.is_bounded()) {
        return None;
    }
    for seam in &prepared.region.seams {
        let (along, across) = match seam.along {
            Axis::X => (hull.x, hull.z),
            Axis::Z => (hull.z, hull.x),
        };
        if across.hi() <= seam.line
            || seam.line <= across.lo()
            || along.hi() <= seam.from
            || seam.to <= along.lo()
        {
            continue;
        }
        if !piece.on_stud_grid() {
            return None;
        }
        let mut joint = false;
        for end in &outline.ends {
            if fast_end_on(&compose_pose16(&piece.pose, end), seam)? {
                joint = true;
                break;
            }
        }
        if joint {
            return None;
        }
        let (low, high) = match seam.along {
            Axis::X => (hull.x.lo(), hull.x.hi()),
            Axis::Z => (hull.z.lo(), hull.z.hi()),
        };
        if !(seam.from <= low && high <= seam.to) {
            return None;
        }
        let mut below = false;
        let mut above = false;
        for index in 0..outline.points.len() {
            let (at, slack) = vertex_across(outline, piece, index, seam.along);
            below |= at < seam.line - slack;
            above |= at > seam.line + slack;
        }
        if !(below && above) {
            return None;
        }
        return Some(true);
    }
    Some(false)
}

fn vertex_across(outline: &Outline, piece: &LaidPiece, index: usize, along: Axis) -> (f64, f64) {
    let (ox, oz, size) = origin_float(piece);
    let turn = float_turn(piece.pose.heading);
    let unit = outline.units_per_ldu as f64;
    let [px, pz] = outline.points[index];
    let lx = px as f64 / unit;
    let lz = pz as f64 / unit;
    let value = match along {
        Axis::X => oz + lx * turn.s + lz * turn.c,
        Axis::Z => ox + lx * turn.c - lz * turn.s,
    };
    let slack = HULL_SLACK * (1.0 + size + lx.abs() + lz.abs());
    (value, slack)
}

fn fast_meets(rects: &[Rect], outline: &Outline, piece: &LaidPiece, hull: &Hull) -> Option<bool> {
    let apart = rects.iter().all(|rect| {
        !rect.spans_area()
            || hull.x.hi() < rect.min_x
            || rect.max_x < hull.x.lo()
            || hull.z.hi() < rect.min_z
            || rect.max_z < hull.z.lo()
    });
    if apart {
        return Some(false);
    }
    if outline.edges.is_empty() {
        return None;
    }
    let inside = rects.iter().any(|rect| {
        rect.spans_area()
            && rect.min_x <= hull.x.lo()
            && hull.x.hi() <= rect.max_x
            && rect.min_z <= hull.z.lo()
            && hull.z.hi() <= rect.max_z
    });
    if inside {
        return Some(true);
    }
    let (ox, oz, size) = origin_float(piece);
    let turn = float_turn(piece.pose.heading);
    let unit = outline.units_per_ldu as f64;
    let on_rect = |index: usize| {
        let [px, pz] = outline.points[index];
        let lx = px as f64 / unit;
        let lz = pz as f64 / unit;
        let x = ox + lx * turn.c - lz * turn.s;
        let z = oz + lx * turn.s + lz * turn.c;
        let slack = HULL_SLACK * (1.0 + size + lx.abs() + lz.abs());
        rects.iter().any(|rect| {
            rect.spans_area()
                && rect.min_x + slack <= x
                && x <= rect.max_x - slack
                && rect.min_z + slack <= z
                && z <= rect.max_z - slack
        })
    };
    outline
        .edges
        .iter()
        .any(|edge| on_rect(edge.from) || on_rect(edge.to))
        .then_some(true)
}

fn findings(prepared: &Prepared, outline: &Outline, piece: &LaidPiece, locals: &mut Locals) -> u32 {
    let region = prepared.region;
    if !region.room.overlaps(&piece.bounds) {
        return 0;
    }
    let measured = prepared.measurable && piece.bounds.finite();
    let mut found = if measured { 0 } else { OVER_OBSTACLE };
    if !outline.coherent() || outline.points.is_empty() {
        return found;
    }
    let local = locals.bound(piece.outline, outline, piece.pose.heading);
    let surveyed = hull(outline, &local, piece);
    let built = OnceCell::new();
    let mut posed =
        || built.get_or_init(|| locals.posed(outline, piece, &prepared.exact().lattice));
    if !region.walls.is_empty() && !prepared.within_walls.holds(&surveyed) {
        let posed = posed();
        if posed.leaves(&posed.bound, &prepared.exact().walls) {
            found |= CROSSES_PLAN_EDGE;
        }
    }
    if fast_meets(&region.obstacles, outline, piece, &surveyed)
        .unwrap_or_else(|| posed().meets_any(&region.obstacles))
    {
        found |= OVER_OBSTACLE;
    }
    if !measured {
        return found;
    }
    let seam_fast = fast_seams(prepared, outline, piece, &surveyed);
    let on_tables = prepared.on_tables.holds(&surveyed);
    let seam_free = seam_fast.is_some();
    let meets_fast = if on_tables {
        fast_meets(&region.tables, outline, piece, &surveyed)
    } else {
        None
    };
    if meets_fast == Some(true) {
        found |= MEETS_TABLE;
    }
    if seam_fast == Some(true) {
        found |= CROSSES_SEAM;
    }
    if !(on_tables && seam_free && meets_fast.is_some()) {
        let posed = posed();
        if on_tables && meets_fast.is_none() && !posed.entirely_off(prepared) {
            found |= MEETS_TABLE;
        }
        if !on_tables && posed.off_tables(prepared) {
            found |= if posed.entirely_off(prepared) {
                OFF_TABLES
            } else {
                OVERHANGS_TABLES | MEETS_TABLE
            };
        } else if !on_tables && !posed.entirely_off(prepared) {
            found |= MEETS_TABLE;
        }
        if !seam_free && region.seams.iter().any(|seam| posed.crosses(seam)) {
            found |= CROSSES_SEAM;
        }
    }
    if !prepared.in_reach(&piece.bounds)
        && (locals
            .interior(outline, piece, &prepared.exact().lattice)
            .is_some_and(|point| {
                prepared.beyond_reach_at(&piece.bounds, &point, outline.units_per_ldu)
            })
            || prepared.outline_out_of_reach(&piece.bounds, || {
                locals.posed(outline, piece, &prepared.exact().lattice)
            }))
    {
        found |= OUT_OF_REACH;
    }
    found
}

pub fn laid_piece_findings(region: &PlanRegion, outline: &Outline, piece: &LaidPiece) -> u32 {
    let mut locals = Locals::new(piece.outline + 1);
    findings(
        &Prepared::new(region, std::slice::from_ref(piece)),
        outline,
        piece,
        &mut locals,
    )
}

pub fn laid_findings(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    let mut locals = Locals::new(outlines.len());
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            Some(prepared.iter().fold(0, |all, region| {
                all | findings(region, outline, piece, &mut locals)
            }))
        })
        .collect()
}

pub fn laid_seams(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    let mut out = Vec::new();
    for piece in pieces {
        let outline = outlines.get(piece.outline)?;
        let readable = outline.coherent() && !outline.points.is_empty();
        for region in &prepared {
            let posed = readable.then(|| Posed::new(outline, piece, &region.exact().lattice));
            for seam in &region.region.seams {
                out.push(posed.as_ref().map_or(0, |posed| {
                    (if posed.crosses(seam) { SEAM_CROSSED } else { 0 })
                        | (if posed.joint_on_seam(seam) {
                            SEAM_JOINED
                        } else {
                            0
                        })
                }));
            }
        }
    }
    Some(out)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum MoveFinding {
    Unread = 0,
    Fits = 1,
    CrossesSeam = 2,
    OffTables = 3,
}

#[derive(Clone, Copy, Debug)]
pub struct RunMoves<'a> {
    pub along: Axis,
    pub nearest_only: bool,
    pub moves: &'a [f64],
}

fn moved_back(region: &PlanRegion, along: Axis, by: f64) -> PlanRegion {
    PlanRegion {
        room: region.room,
        walls: Vec::new(),
        tables: region
            .tables
            .iter()
            .map(|table| match along {
                Axis::X => Rect {
                    min_z: table.min_z - by,
                    max_z: table.max_z - by,
                    ..*table
                },
                Axis::Z => Rect {
                    min_x: table.min_x - by,
                    max_x: table.max_x - by,
                    ..*table
                },
            })
            .collect(),
        obstacles: Vec::new(),
        seams: region
            .seams
            .iter()
            .filter(|seam| seam.along == along)
            .map(|seam| Edge {
                line: seam.line - by,
                ..*seam
            })
            .collect(),
        overhang_ldu: region.overhang_ldu,
        reach: None,
    }
}

struct RunPiece<'a> {
    outline: &'a Outline,
    piece: &'a LaidPiece,
    hull: Hull,
}

impl RunPiece<'_> {
    fn crosses_seam(&self, prepared: &Prepared, locals: &mut Locals) -> bool {
        let Self {
            outline,
            piece,
            hull,
        } = self;
        fast_seams(prepared, outline, piece, hull).unwrap_or_else(|| {
            let lattice = &prepared.exact().lattice;
            let posed = locals.posed(outline, piece, lattice);
            prepared.region.seams.iter().any(|seam| posed.crosses(seam))
        })
    }

    fn off_tables(&self, prepared: &Prepared, locals: &mut Locals) -> bool {
        let Self {
            outline,
            piece,
            hull,
        } = self;
        prepared.measurable
            && piece.bounds.finite()
            && prepared.region.room.overlaps(&piece.bounds)
            && !prepared.on_tables.holds(hull)
            && locals
                .posed(outline, piece, &prepared.exact().lattice)
                .off_tables(prepared)
    }
}

pub fn laid_run_moves(
    region: &PlanRegion,
    outlines: &[Outline],
    pieces: &[LaidPiece],
    asked: RunMoves,
    mut footing: impl FnMut(&PlanRegion) -> MoveFinding,
) -> Option<Vec<MoveFinding>> {
    let mut locals = Locals::new(outlines.len());
    let mut run = Vec::with_capacity(pieces.len());
    for piece in pieces {
        let outline = outlines.get(piece.outline)?;
        if !outline.coherent() || outline.points.is_empty() {
            continue;
        }
        let local = locals.bound(piece.outline, outline, piece.pose.heading);
        run.push(RunPiece {
            outline,
            piece,
            hull: hull(outline, &local, piece),
        });
    }
    let here = Prepared::new(region, pieces);
    let mut off_here: Vec<Option<bool>> = vec![None; run.len()];
    let mut last_across = 0;
    let mut last_off = 0;
    let mut settled = [false; 2];
    let mut judge = |by: f64| {
        let moved = moved_back(region, asked.along, by);
        let standing = footing(&moved);
        if standing == MoveFinding::CrossesSeam {
            return standing;
        }
        let prepared = Prepared::new(&moved, pieces);
        let across =
            in_turn(run.len(), last_across).find(|&k| run[k].crosses_seam(&prepared, &mut locals));
        if let Some(k) = across {
            last_across = k;
            return MoveFinding::CrossesSeam;
        }
        if standing == MoveFinding::OffTables {
            return standing;
        }
        let off = in_turn(run.len(), last_off).find(|&k| {
            run[k].off_tables(&prepared, &mut locals)
                && !*off_here[k].get_or_insert_with(|| run[k].off_tables(&here, &mut locals))
        });
        if let Some(k) = off {
            last_off = k;
            return MoveFinding::OffTables;
        }
        MoveFinding::Fits
    };
    let found = asked.moves.iter().map(|&by| {
        let side = usize::from(by > 0.0);
        if by == 0.0 || by.is_nan() || (asked.nearest_only && settled[side]) {
            return MoveFinding::Unread;
        }
        let finding = judge(by);
        settled[side] |= finding == MoveFinding::Fits;
        finding
    });
    Some(found.collect())
}

fn in_turn(count: usize, first: usize) -> impl Iterator<Item = usize> {
    (first..count).chain(0..first)
}

fn ends_turn(ends: &[Pose16]) -> bool {
    let [from, to] = ends else {
        return false;
    };
    let opposed = normalize_heading(to.heading - from.heading) == HALF_ORDER;
    let along = wide_rotate(
        &wide_subtract(&wide(&to.position), &wide(&from.position)),
        -from.heading,
    );
    let [_, c1, c2, c3, c4, c5, c6, c7] = along;
    let zero = BigInt::from(0);
    let on_axis = c4 == zero && c3 + c5 == zero && c2 + c6 == zero && c1 + c7 == zero;
    !(opposed && on_axis)
}

pub fn curve_outline_crosses_seam(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<bool> {
    let found = laid_seams(regions, outlines, pieces)?;
    if found.len() != pieces.len() {
        return None;
    }
    for (piece, flags) in pieces.iter().zip(found) {
        let outline = outlines.get(piece.outline)?;
        if flags & SEAM_CROSSED != 0 && ends_turn(&outline.ends) {
            return Some(true);
        }
    }
    Some(false)
}

pub fn laid_outline_reach(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            Some(u32::from(prepared.iter().any(|region| {
                !piece.bounds.finite()
                    || (!region.in_reach(&piece.bounds)
                        && region.outline_out_of_reach(&piece.bounds, || {
                            Posed::new(outline, piece, &region.exact().lattice)
                        }))
            })))
        })
        .collect()
}

pub fn on_one_table(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    let bare = regions.iter().all(|region| region.tables.is_empty());
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            let held = outline.coherent()
                && prepared.iter().any(|region| {
                    let exact = region.exact();
                    let posed = Posed::new(outline, piece, &exact.lattice);
                    exact
                        .tables
                        .iter()
                        .any(|table| !posed.leaves(&posed.bound, std::slice::from_ref(table)))
                });
            Some(u32::from(bare || held))
        })
        .collect()
}

pub const LIES_ON_TABLE: u32 = 1;
pub const MEETS_OBSTACLE: u32 = 2;

fn clear_of(region: &PlanRegion, bounds: &Rect) -> bool {
    bounds.finite()
        && !region.tables.iter().any(|table| table.overlaps(bounds))
        && !region
            .obstacles
            .iter()
            .any(|obstacle| obstacle.overlaps(bounds))
}

pub fn laid_place(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            let readable = outline.coherent() && !outline.points.is_empty();
            Some(prepared.iter().fold(0, |all, region| {
                if !readable || clear_of(region.region, &piece.bounds) {
                    return all;
                }
                let posed = Posed::new(outline, piece, &region.exact().lattice);
                let exact = region.exact();
                let mut found = 0;
                if region
                    .region
                    .tables
                    .iter()
                    .zip(exact.tables.iter())
                    .any(|(table, at)| posed.meets(at) && posed.lies_within(table))
                {
                    found |= LIES_ON_TABLE;
                }
                if posed.meets_any(&region.region.obstacles) {
                    found |= MEETS_OBSTACLE;
                }
                all | found
            }))
        })
        .collect()
}

pub fn tables_under_pieces(
    region: &PlanRegion,
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<Vec<usize>>> {
    let mut found = vec![Vec::new(); pieces.len()];
    for (index, &table) in region.tables.iter().enumerate() {
        let single = PlanRegion {
            room: region.room,
            walls: Vec::new(),
            tables: vec![table],
            obstacles: Vec::new(),
            seams: Vec::new(),
            overhang_ldu: 0.0,
            reach: None,
        };
        let prepared = Prepared::new(&single, pieces);
        for (piece_index, piece) in pieces.iter().enumerate() {
            let outline = outlines.get(piece.outline)?;
            if !outline.coherent() || outline.points.is_empty() || clear_of(&single, &piece.bounds)
            {
                continue;
            }
            let posed = Posed::new(outline, piece, &prepared.exact().lattice);
            if prepared
                .exact()
                .tables
                .iter()
                .any(|at| posed.meets(at) && posed.lies_within(&table))
            {
                found[piece_index].push(index);
            }
        }
    }
    Some(found)
}

pub fn laid_reach(regions: &[PlanRegion], pieces: &[LaidPiece]) -> Vec<u32> {
    let prepared: Vec<Prepared> = regions
        .iter()
        .map(|region| Prepared::new(region, pieces))
        .collect();
    pieces
        .iter()
        .map(|piece| {
            u32::from(prepared.iter().any(|region| {
                !piece.bounds.finite()
                    || (!region.in_reach(&piece.bounds) && region.out_of_reach(&piece.bounds))
            }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_room::laid_room;
    use brick_math::zeta16::{wide_rotate, ZERO};

    const UNIT: i64 = 1 << 10;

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
            units_per_ldu: UNIT,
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
            walls: vec![rect(0.0, 0.0, 4000.0, 4000.0)],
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
            offset_ldu: ON_STUD_GRID,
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
    fn a_piece_whose_end_poses_turn_is_a_curve_across_a_seam() {
        let straight_ends = straight(320, 60, 0);
        let mut turned_ends = straight_ends.clone();
        turned_ends.ends[1] = Pose16::new([0, 0, 0, 0, 40, -40, 0, 0], 1);
        let mut offset_ends = straight_ends.clone();
        offset_ends.ends[1] = Pose16::new([16, 0, 0, 0, 2, 0, 0, 0], 0);
        let mut switched = turned_ends.clone();
        switched
            .ends
            .push(Pose16::new([16, 0, 0, 0, 0, 0, 0, 0], 0));
        let region = two_tables(0.0);
        let across = at(92, 100, 0);
        let clear = at(60, 100, 0);
        let ask = |outline: &Outline, piece: LaidPiece| {
            curve_outline_crosses_seam(
                std::slice::from_ref(&region),
                std::slice::from_ref(outline),
                std::slice::from_ref(&piece),
            )
        };
        assert_eq!(ask(&turned_ends, across), Some(true));
        assert_eq!(ask(&offset_ends, across), Some(true));
        assert_eq!(ask(&straight_ends, across), Some(false));
        assert_eq!(ask(&switched, across), Some(false));
        assert_eq!(ask(&turned_ends, clear), Some(false));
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
        assert_eq!(findings(at(60, 100, 0)), MEETS_TABLE);
        assert_eq!(findings(at(92, 100, 0)), CROSSES_SEAM | MEETS_TABLE);
        assert_eq!(findings(at(84, 100, 0)), MEETS_TABLE);
        assert_eq!(findings(at(60, 50, 0)), OVERHANGS_TABLES | MEETS_TABLE);
        assert_eq!(findings(at(60, 20, 0)), OFF_TABLES);
        assert_eq!(findings(at(60, 125, 0)), OVER_OBSTACLE | MEETS_TABLE);
        assert_eq!(findings(at(60, 0, 0)), OFF_TABLES | CROSSES_PLAN_EDGE);
    }

    fn placed_piece(outlines: &[Outline], outline: usize, pose: Pose16) -> LaidPiece {
        let turned = local_bounds(&outlines[outline], pose.heading);
        let unbounded = LaidPiece {
            outline,
            pose,
            offset_ldu: ON_STUD_GRID,
            bounds: turned,
        };
        let around = hull(&outlines[outline], &turned, &unbounded);
        LaidPiece {
            outline,
            pose,
            offset_ldu: ON_STUD_GRID,
            bounds: rect(
                around.x.lo().floor() - 1.0,
                around.z.lo().floor() - 1.0,
                around.x.hi().ceil() + 1.0,
                around.z.hi().ceil() + 1.0,
            ),
        }
    }

    #[test]
    fn a_run_is_offered_the_nearest_move_each_way_that_clears_the_seam_and_stays_on_the_tables() {
        let outlines = [straight(320, 60, 0)];
        let run: Vec<LaidPiece> = [62, 78, 94]
            .map(|x| placed_piece(&outlines, 0, Pose16::new([x, 0, 0, 0, 100, 0, 0, 0], 0)))
            .into();
        let region = two_tables(0.0);
        let moves = [0.0, 120.0, -200.0, 440.0, -520.0, -700.0, -840.0];
        let judged = |nearest_only: bool, footing: MoveFinding| {
            let asked = RunMoves {
                along: Axis::Z,
                nearest_only,
                moves: &moves,
            };
            laid_run_moves(&region, &outlines, &run, asked, |_| footing)
        };
        use MoveFinding::{CrossesSeam, Fits, OffTables, Unread};
        assert_eq!(
            judged(false, Fits),
            Some(vec![
                Unread, Fits, Fits, Fits, OffTables, OffTables, OffTables
            ])
        );
        assert_eq!(
            judged(true, Fits),
            Some(vec![Unread, Fits, Fits, Unread, Unread, Unread, Unread])
        );
        assert_eq!(
            judged(false, OffTables),
            Some(vec![
                Unread, OffTables, OffTables, OffTables, OffTables, OffTables, OffTables
            ])
        );
        assert_eq!(
            judged(false, CrossesSeam),
            Some(vec![
                Unread,
                CrossesSeam,
                CrossesSeam,
                CrossesSeam,
                CrossesSeam,
                CrossesSeam,
                CrossesSeam
            ])
        );
    }

    #[test]
    fn every_move_of_a_run_reads_as_its_pieces_do_one_by_one_over_the_moved_tables() {
        let mut random = Random(0x5eed_0b0e);
        let mut seen = [0; 4];
        for _ in 0..200 {
            let outlines: Vec<Outline> = (0..3)
                .map(|kind| match kind {
                    0 => straight(320, 60, 4),
                    kind => any_outline(&mut random, UNIT, kind),
                })
                .collect();
            let widths = [0, 1, 2].map(|_| random.between(20, 90) * 20);
            let mut tables = Vec::new();
            let mut seams = Vec::new();
            let mut left = 1000;
            for width in widths {
                tables.push(rect(
                    left as f64,
                    1000.0,
                    (left + width) as f64,
                    (1400 + random.between(0, 60) * 20) as f64,
                ));
                left += width;
                seams.push(Edge {
                    along: Axis::Z,
                    line: left as f64,
                    from: 1000.0,
                    to: 1400.0,
                });
            }
            seams.pop();
            let region = PlanRegion {
                room: rect(-1.0e300, -1.0e300, 1.0e300, 1.0e300),
                walls: Vec::new(),
                tables,
                obstacles: Vec::new(),
                seams,
                overhang_ldu: random.between(0, 2) as f64 * 12.5,
                reach: None,
            };
            let first = random.between(50, left / 20 - 10);
            let quarter = 4 * random.between(0, 3);
            let pieces: Vec<LaidPiece> = (0..random.between(1, 4))
                .map(|k| {
                    let outline =
                        usize::from(random.between(0, 3) == 0) * random.between(1, 2) as usize;
                    let x = first + k * 16;
                    let slant = i64::from(random.between(0, 5) == 0);
                    let z = random.between(52, 70);
                    let heading = if outline == 0 {
                        quarter
                    } else {
                        random.between(0, 15)
                    };
                    placed_piece(
                        &outlines,
                        outline,
                        Pose16::new([x, slant, 0, 0, z, 0, 0, 0], heading),
                    )
                })
                .collect();
            let moves: Vec<f64> = (0..24)
                .map(|_| (random.between(-60, 60) * 20) as f64)
                .collect();
            let along = [Axis::X, Axis::Z][random.between(0, 1) as usize];
            let asked = RunMoves {
                along,
                nearest_only: false,
                moves: &moves,
            };
            let found =
                laid_run_moves(&region, &outlines, &pieces, asked, |_| MoveFinding::Fits).unwrap();
            let off = |region: &PlanRegion| -> Vec<bool> {
                laid_findings(std::slice::from_ref(region), &outlines, &pieces)
                    .unwrap()
                    .iter()
                    .map(|flags| flags & (OVERHANGS_TABLES | OFF_TABLES) != 0)
                    .collect()
            };
            let off_here = off(&region);
            for (&by, &finding) in moves.iter().zip(&found) {
                let moved = moved_back(&region, along, by);
                let across = laid_seams(std::slice::from_ref(&moved), &outlines, &pieces)
                    .unwrap()
                    .iter()
                    .any(|flags| flags & SEAM_CROSSED != 0);
                let leaves = off(&moved)
                    .iter()
                    .zip(&off_here)
                    .any(|(now, was)| *now && !was);
                let expected = match (by == 0.0, across, leaves) {
                    (true, ..) => MoveFinding::Unread,
                    (_, true, _) => MoveFinding::CrossesSeam,
                    (_, _, true) => MoveFinding::OffTables,
                    _ => MoveFinding::Fits,
                };
                assert_eq!(finding, expected);
                seen[finding as usize] += 1;
            }
        }
        assert!(seen.iter().all(|&count| count > 20), "{seen:?}");
    }

    #[test]
    fn a_turned_piece_is_over_an_obstacle_only_where_its_outline_enters_it_not_its_box() {
        let outline = straight(320, 60, 0);
        let beside = LaidPiece {
            bounds: rect(1156.0, 1956.0, 1470.0, 2270.0),
            ..at(60, 100, 2)
        };
        let over = |obstacle: Rect| {
            let region = PlanRegion {
                obstacles: vec![obstacle],
                ..two_tables(0.0)
            };
            laid_piece_findings(&region, &outline, &beside) & OVER_OBSTACLE != 0
        };
        assert!(!over(rect(1400.0, 1980.0, 1480.0, 2040.0)));
        assert!(over(rect(1300.0, 2080.0, 1380.0, 2140.0)));
    }

    #[test]
    fn a_piece_crosses_the_plan_edge_only_where_it_or_its_tongue_leaves_the_rooms_drawn_for_it() {
        let outline = straight(320, 60, 8);
        let crosses = |walls: Vec<Rect>, studs_x: i64, studs_z: i64| {
            let ldu = |studs: i64| (studs * i64::from(STUD_LDU)) as f64;
            let region = PlanRegion {
                room: rect(1000.0, 1000.0, 3000.0, 3000.0),
                walls,
                ..two_tables(0.0)
            };
            let piece = LaidPiece {
                bounds: rect(
                    ldu(studs_x) - 8.0,
                    ldu(studs_z) - 60.0,
                    ldu(studs_x) + 328.0,
                    ldu(studs_z) + 60.0,
                ),
                ..at(studs_x, studs_z, 0)
            };
            laid_piece_findings(&region, &outline, &piece) & CROSSES_PLAN_EDGE != 0
        };
        let corner_missing = || {
            vec![
                rect(1000.0, 1000.0, 3000.0, 2000.0),
                rect(1000.0, 2000.0, 2000.0, 3000.0),
            ]
        };
        assert!(!crosses(Vec::new(), 134, 80));
        assert!(!crosses(Vec::new(), 142, 80));
        assert!(!crosses(corner_missing(), 133, 80));
        assert!(crosses(corner_missing(), 134, 80));
        assert!(crosses(corner_missing(), 142, 80));
        assert!(!crosses(corner_missing(), 60, 100));
        assert!(!crosses(corner_missing(), 83, 120));
        assert!(crosses(corner_missing(), 110, 120));
    }

    #[test]
    fn a_piece_wholly_in_the_allowed_overhang_band_meets_no_table() {
        let outline = straight(320, 60, 0);
        let region = two_tables(400.0);
        let in_band = at(60, 40, 0);
        let prepared = Prepared::new(&region, std::slice::from_ref(&in_band));
        let posed = Posed::new(&outline, &in_band, &prepared.exact().lattice);
        assert!(!posed.off_tables(&prepared));
        assert!(posed.entirely_off(&prepared));
        assert_eq!(laid_piece_findings(&region, &outline, &in_band), 0);
        for heading in 0..16 {
            for studs_z in [30, 40, 45, 50, 60] {
                let piece = at(92, studs_z, heading);
                let prepared = Prepared::new(&region, std::slice::from_ref(&piece));
                let posed = Posed::new(&outline, &piece, &prepared.exact().lattice);
                assert_eq!(
                    laid_piece_findings(&region, &outline, &piece) & MEETS_TABLE != 0,
                    !posed.entirely_off(&prepared),
                    "heading {heading} at stud {studs_z}"
                );
            }
        }
    }

    #[test]
    fn a_tab_facing_off_a_table_edge_is_excused_and_a_corner_turned_piece_is_judged_by_its_outline()
    {
        let tabbed = straight(320, 60, 8);
        let region = two_tables(0.0);
        let facing_off = LaidPiece {
            outline: 0,
            offset_ldu: ON_STUD_GRID,
            pose: Pose16::new([150, 0, 0, 0, 100, 0, 0, 0], HALF_ORDER),
            bounds: rect(2680.0, 1940.0, 3008.0, 2060.0),
        };
        assert_eq!(
            laid_piece_findings(&region, &tabbed, &facing_off),
            MEETS_TABLE
        );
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
        assert_eq!(turned, OVERHANGS_TABLES | MEETS_TABLE);
    }

    #[test]
    fn pieces_on_every_heading_and_off_the_lattice_are_placed_where_their_outline_lies() {
        let outline = straight(320, 60, 0);
        let region = PlanRegion {
            obstacles: Vec::new(),
            ..two_tables(0.0)
        };
        for heading in 0..16 {
            for origin in [
                [70, 0, 0, 0, 100, 0, 0, 0],
                [70, 2, 0, 3, 100, -1, 1, 2],
                [70, 0, -3, 1, 100, 2, 0, -1],
            ] {
                let piece = LaidPiece {
                    outline: 0,
                    offset_ldu: ON_STUD_GRID,
                    pose: Pose16::new(origin, heading),
                    bounds: rect(1000.0, 1300.0, 2000.0, 2300.0),
                };
                let lattice = Lattice::of(region_values(&region, std::slice::from_ref(&piece)));
                let posed = Posed::new(&outline, &piece, &lattice);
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
                    MEETS_TABLE,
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
    fn reach_disks_decide_a_circumcentre_that_is_no_dyadic_to_one_unit() {
        let k = BigInt::from(1) << 58u32;
        let centres = vec![
            (BigInt::from(0), BigInt::from(0)),
            (5 * &k, k.clone()),
            (2 * &k, 4 * &k),
        ];
        let area = ExactRect {
            min_x: 2 * &k,
            min_z: k.clone(),
            max_x: 3 * &k,
            max_z: 2 * &k,
        };
        let nine_squared: BigInt = 65 * &k * &k;
        let mut radius: BigInt = (&nine_squared / 9u32).sqrt();
        while 9 * &radius * &radius < nine_squared {
            radius += 1;
        }
        let covered = |radius: &BigInt| disks_cover(&area, &disks_near(&area, &centres, radius));
        assert!(covered(&radius));
        assert!(!covered(&(&radius - 1)));
    }

    fn aisle(from: f64, to: f64) -> Edge {
        Edge {
            along: Axis::Z,
            line: 1000.0,
            from,
            to,
        }
    }

    fn beside_aisles(table: Rect, limit_ldu: f64, free: Vec<Edge>) -> PlanRegion {
        PlanRegion {
            room: rect(0.0, 0.0, 7400.0, 6400.0),
            walls: vec![rect(0.0, 0.0, 7400.0, 6400.0)],
            tables: vec![table],
            obstacles: Vec::new(),
            seams: Vec::new(),
            overhang_ldu: 0.0,
            reach: Some(Reach { limit_ldu, free }),
        }
    }

    fn farthest_corner(region: &PlanRegion, outline: &Outline, piece: &LaidPiece) -> f64 {
        let free = region.reach.as_ref().map_or(&[][..], |reach| &reach.free);
        posed_points(outline, piece)
            .into_iter()
            .map(|[x, z]| {
                free.iter()
                    .map(|edge| libm::hypot(x - edge.line, z - z.clamp(edge.from, edge.to)))
                    .fold(f64::INFINITY, f64::min)
            })
            .fold(0.0, f64::max)
    }

    #[test]
    fn a_straight_past_the_end_of_an_aisle_is_beyond_reach_only_when_a_corner_of_it_is() {
        let outline = straight(320, 60, 0);
        let limit = 1875.0;
        let region = beside_aisles(
            rect(1000.0, 0.0, 7400.0, 6400.0),
            limit,
            vec![aisle(0.0, 2560.0)],
        );
        for (studs, beyond) in [([102, 191], false), ([106, 199], false), ([107, 200], true)] {
            let piece = at(studs[0], studs[1], 14);
            assert_eq!(farthest_corner(&region, &outline, &piece) > limit, beyond);
            let findings = laid_piece_findings(&region, &outline, &piece);
            assert_eq!(findings & OUT_OF_REACH != 0, beyond, "{studs:?}");
        }
    }

    #[test]
    fn a_straight_between_two_aisles_is_beyond_reach_when_only_the_middle_of_a_side_is() {
        let outline = straight(320, 60, 0);
        let piece = at(127, 149, 3);
        for (limit, beyond) in [(1875.0, true), (1899.0, false)] {
            let region = beside_aisles(
                rect(1000.0, 0.0, 7400.0, 6400.0),
                limit,
                vec![aisle(0.0, 2000.0), aisle(4000.0, 6000.0)],
            );
            assert!(farthest_corner(&region, &outline, &piece) < limit);
            let findings = laid_piece_findings(&region, &outline, &piece);
            assert_eq!(findings & OUT_OF_REACH != 0, beyond, "limit {limit}");
        }
    }

    #[test]
    fn a_straight_filling_a_table_corner_is_beyond_reach_when_only_that_corner_is() {
        let outline = straight(320, 60, 0);
        let mut piece = at(94, 198, 0);
        piece.bounds = rect(1880.0, 3900.0, 2200.0, 4020.0);
        for (limit, beyond) in [(1889.0, true), (1890.0, false)] {
            let region = beside_aisles(
                rect(1000.0, 0.0, 2200.0, 4020.0),
                limit,
                vec![aisle(0.0, 2560.0)],
            );
            let findings = laid_piece_findings(&region, &outline, &piece);
            assert_eq!(findings & OUT_OF_REACH != 0, beyond, "limit {limit}");
        }
    }

    struct Random(u64);

    impl Random {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn between(&mut self, low: i64, high: i64) -> i64 {
            low + (self.next() % (high - low + 1) as u64) as i64
        }
    }

    fn ring(points: &mut Vec<[i64; 2]>, edges: &mut Vec<OutlineEdge>, corners: &[[i64; 2]]) {
        let start = points.len();
        points.extend_from_slice(corners);
        edges.extend((0..corners.len()).map(|i| OutlineEdge {
            from: start + i,
            to: start + (i + 1) % corners.len(),
            weight: 1,
        }));
    }

    fn any_outline(random: &mut Random, unit: i64, kind: usize) -> Outline {
        let (long, wide) = if kind == 2 {
            (random.between(40, 320), random.between(20, 120))
        } else {
            (random.between(20, 60), random.between(10, 30))
        };
        let (x, z) = match kind {
            0 => (-long / 2, 0),
            1 => (random.between(5, 40), random.between(-10, 10)),
            _ => (random.between(-200, 60), random.between(-60, 60)),
        };
        let shape = if kind == 0 { 0 } else { random.between(0, 2) };
        let mut points = Vec::new();
        let mut edges = Vec::new();
        let corners: Vec<[i64; 2]> = if shape == 1 {
            vec![
                [x, z - wide],
                [x + long, z - wide],
                [x + long, z],
                [x + long / 2, z],
                [x + long / 2, z + wide],
                [x, z + wide],
            ]
        } else {
            vec![
                [x, z - wide],
                [x + long, z - wide],
                [x + long, z + wide],
                [x, z + wide],
            ]
        };
        let scaled = |corners: &[[i64; 2]]| -> Vec<[i64; 2]> {
            corners
                .iter()
                .map(|&[px, pz]| [px * unit, pz * unit])
                .collect()
        };
        ring(&mut points, &mut edges, &scaled(&corners));
        if shape == 2 {
            let hole = [
                [x + long / 4, z - wide / 2],
                [x + long / 4, z + wide / 2],
                [x + 3 * long / 4, z + wide / 2],
                [x + 3 * long / 4, z - wide / 2],
            ];
            ring(&mut points, &mut edges, &scaled(&hole));
        }
        Outline {
            units_per_ldu: unit,
            points,
            edges,
            ends: Vec::new(),
        }
    }

    struct AnyRegion {
        region: PlanRegion,
        midline: Option<(Rect, i64)>,
    }

    fn any_region(random: &mut Random) -> AnyRegion {
        let meeting = random.between(0, 2) == 0;
        let limit = if meeting {
            random.between(5, 30) * 20
        } else {
            random.between(100, 600)
        };
        let tables: Vec<Rect> = (0..random.between(1, 3))
            .map(|k| {
                let x = 1000 + k * 1600;
                let z = 1000 + random.between(-5, 5) * 20;
                let depth = if meeting && k == 0 {
                    2 * limit
                } else {
                    random.between(600, 2000)
                };
                rect(
                    x as f64,
                    z as f64,
                    (x + random.between(600, 1500)) as f64,
                    (z + depth) as f64,
                )
            })
            .collect();
        let free = tables
            .iter()
            .enumerate()
            .flat_map(|(k, table)| {
                [
                    (k, Axis::X, table.min_z, table.min_x, table.max_x),
                    (k, Axis::X, table.max_z, table.min_x, table.max_x),
                    (k, Axis::Z, table.min_x, table.min_z, table.max_z),
                    (k, Axis::Z, table.max_x, table.min_z, table.max_z),
                ]
            })
            .filter_map(|(k, along, line, from, to)| {
                if meeting && k == 0 && along == Axis::X {
                    return Some(Edge {
                        along,
                        line,
                        from,
                        to,
                    });
                }
                let span = (to - from) as i64;
                (random.between(0, 2) > 0).then(|| Edge {
                    along,
                    line,
                    from: from + random.between(0, span * 2 / 5) as f64,
                    to: to - random.between(0, span * 2 / 5) as f64,
                })
            })
            .collect();
        let half = if meeting {
            0.0
        } else {
            0.5 * random.between(0, 1) as f64
        };
        AnyRegion {
            midline: meeting.then(|| (tables[0], limit)),
            region: PlanRegion {
                room: rect(0.0, 0.0, 8000.0, 8000.0),
                walls: Vec::new(),
                tables,
                obstacles: Vec::new(),
                seams: Vec::new(),
                overhang_ldu: 0.0,
                reach: Some(Reach {
                    limit_ldu: limit as f64 + half,
                    free,
                }),
            },
        }
    }

    fn any_piece(random: &mut Random, outlines: &[Outline], any: &AnyRegion) -> LaidPiece {
        let region = &any.region;
        let mut index = random.between(0, outlines.len() as i64 - 1) as usize;
        let table = region.tables[random.between(0, region.tables.len() as i64 - 1) as usize];
        let mut position = [0; 8];
        position[0] = random.between(table.min_x as i64 / 20 - 8, table.max_x as i64 / 20 + 8);
        position[4] = random.between(table.min_z as i64 / 20 - 8, table.max_z as i64 / 20 + 8);
        let reach = region.reach.as_ref().filter(|reach| !reach.free.is_empty());
        let on_midline = any.midline.filter(|_| random.between(0, 3) == 0);
        if let Some((table, limit)) = on_midline {
            index = 0;
            position[0] = random.between(table.min_x as i64 / 20 + 3, table.max_x as i64 / 20 - 3);
            position[4] = (table.min_z as i64 + limit) / 20;
        } else if let Some(reach) = reach.filter(|_| random.between(0, 1) == 1) {
            let edge = &reach.free[random.between(0, reach.free.len() as i64 - 1) as usize];
            let limit = reach.limit_ldu as i64;
            let past = random.between(0, 2);
            let along = match past {
                0 => random.between(edge.from as i64, edge.to as i64),
                1 => edge.from as i64 - random.between(0, limit),
                _ => edge.to as i64 + random.between(0, limit),
            };
            let spread = if past == 0 { limit + 200 } else { limit / 2 };
            let across = edge.line as i64 + random.between(-spread, spread);
            let (x, z) = match edge.along {
                Axis::X => (along, across),
                Axis::Z => (across, along),
            };
            position[0] = x / 20;
            position[4] = z / 20;
        }
        if on_midline.is_none() && random.between(0, 1) == 1 {
            for coefficient in [1, 2, 3, 5, 6, 7] {
                position[coefficient] = random.between(-3, 3);
            }
        }
        let heading = random.between(0, 15);
        let outline = &outlines[index];
        let (x, z, _) = studs_float(&position);
        let angle = heading as f64 * std::f64::consts::FRAC_PI_8;
        let (cos, sin) = (libm::cos(angle), libm::sin(angle));
        let unit = outline.units_per_ldu as f64;
        let placed: Vec<(f64, f64)> = outline
            .points
            .iter()
            .map(|&[px, pz]| {
                let (px, pz) = (px as f64 / unit, pz as f64 / unit);
                (x + px * cos - pz * sin, z + px * sin + pz * cos)
            })
            .collect();
        let margin = random.between(-10, 60) as f64;
        let low =
            |pick: fn(&(f64, f64)) -> f64| placed.iter().map(pick).fold(f64::INFINITY, f64::min);
        let high = |pick: fn(&(f64, f64)) -> f64| {
            placed.iter().map(pick).fold(f64::NEG_INFINITY, f64::max)
        };
        LaidPiece {
            outline: index,
            offset_ldu: ON_STUD_GRID,
            pose: Pose16::new(position, heading),
            bounds: rect(
                (low(|p| p.0) - margin).floor(),
                (low(|p| p.1) - margin).floor(),
                (high(|p| p.0) + margin).ceil(),
                (high(|p| p.1) + margin).ceil(),
            ),
        }
    }

    #[test]
    fn reach_read_from_a_point_inside_the_outline_agrees_with_the_exact_outline() {
        let mut random = Random(0x5eed_7ac4_0b1e_c7ed);
        let (mut beyond, mut accepted) = (0, 0);
        for round in 0..128 {
            let any = any_region(&mut random);
            let region = &any.region;
            let unit = if round % 2 == 0 { UNIT } else { 1_000_000 };
            let outlines: Vec<Outline> = (0..3)
                .map(|kind| any_outline(&mut random, unit, kind))
                .collect();
            let pieces: Vec<LaidPiece> = (0..48)
                .map(|_| any_piece(&mut random, &outlines, &any))
                .collect();
            let together =
                laid_findings(std::slice::from_ref(region), &outlines, &pieces).unwrap_or_default();
            let prepared = Prepared::new(region, &pieces);
            let lattice = &prepared.exact().lattice;
            let mut locals = Locals::new(outlines.len());
            for (piece, found) in pieces.iter().zip(&together) {
                let outline = &outlines[piece.outline];
                let exact = prepared
                    .outline_out_of_reach(&piece.bounds, || Posed::new(outline, piece, lattice));
                let accept = locals
                    .interior(outline, piece, lattice)
                    .is_some_and(|point| {
                        prepared.beyond_reach_at(&piece.bounds, &point, outline.units_per_ldu)
                    });
                assert!(!accept || exact, "round {round}: {piece:?}");
                assert_eq!(
                    found & OUT_OF_REACH != 0,
                    !prepared.in_reach(&piece.bounds) && exact,
                    "round {round}: {piece:?}"
                );
                assert_eq!(
                    *found,
                    laid_piece_findings(
                        region,
                        outline,
                        &LaidPiece {
                            outline: 0,
                            ..*piece
                        }
                    ),
                    "round {round}: {piece:?}"
                );
                beyond += usize::from(exact);
                accepted += usize::from(accept);
            }
        }
        assert!(
            accepted * 2 > beyond && accepted < beyond,
            "{accepted} of {beyond} beyond reach read from the inner point"
        );
    }

    fn all_moved_back(region: &PlanRegion, [dx, dz]: [f64; 2]) -> PlanRegion {
        let rects = |rects: &[Rect]| -> Vec<Rect> {
            rects
                .iter()
                .map(|r| rect(r.min_x - dx, r.min_z - dz, r.max_x - dx, r.max_z - dz))
                .collect()
        };
        let edges = |edges: &[Edge]| -> Vec<Edge> {
            edges
                .iter()
                .map(|edge| {
                    let (across, along) = match edge.along {
                        Axis::X => (dz, dx),
                        Axis::Z => (dx, dz),
                    };
                    Edge {
                        along: edge.along,
                        line: edge.line - across,
                        from: edge.from - along,
                        to: edge.to - along,
                    }
                })
                .collect()
        };
        PlanRegion {
            room: rects(&[region.room])[0],
            walls: rects(&region.walls),
            tables: rects(&region.tables),
            obstacles: rects(&region.obstacles),
            seams: edges(&region.seams),
            overhang_ldu: region.overhang_ldu,
            reach: region.reach.as_ref().map(|reach| Reach {
                limit_ldu: reach.limit_ldu,
                free: edges(&reach.free),
            }),
        }
    }

    #[test]
    fn a_piece_off_the_stud_grid_is_judged_as_if_everything_else_had_moved_the_other_way() {
        let mut random = Random(0x0ff5_e7ab_1e5e_a111);
        let mut seen = 0;
        let mut seams_seen = 0;
        for round in 0..96 {
            let mut region = any_region(&mut random).region;
            let offset_ldu = [
                random.between(-160, 160) as f64 / 16.0,
                random.between(-160, 160) as f64 / 1024.0,
            ];
            let near = region.tables[0];
            let across_x = (random.between(near.min_x as i64 / 20, near.max_x as i64 / 20) * 20)
                as f64
                + offset_ldu[0];
            let across_z = (random.between(near.min_z as i64 / 20, near.max_z as i64 / 20) * 20)
                as f64
                + offset_ldu[1];
            region.seams = vec![
                Edge {
                    along: Axis::Z,
                    line: across_x,
                    from: near.min_z,
                    to: near.max_z,
                },
                Edge {
                    along: Axis::X,
                    line: across_z,
                    from: near.min_x,
                    to: near.max_x,
                },
            ];
            region.obstacles = vec![rect(
                across_x,
                across_z,
                across_x + random.between(10, 200) as f64,
                across_z + random.between(10, 200) as f64,
            )];
            region.walls = region.tables.clone();
            region.overhang_ldu = random.between(0, 3) as f64 * 10.0;
            let back = all_moved_back(&region, offset_ldu);
            let outlines: Vec<Outline> = (0..3)
                .map(|kind| Outline {
                    ends: vec![
                        Pose16::new([-2, 0, 0, 0, 0, 0, 0, 0], HALF_ORDER),
                        Pose16::new([2, 0, 0, 0, 0, 0, 0, 0], 0),
                    ],
                    ..any_outline(&mut random, UNIT, kind)
                })
                .collect();
            let any = AnyRegion {
                region: region.clone(),
                midline: None,
            };
            let on_grid: Vec<LaidPiece> = (0..32)
                .map(|k| {
                    let mut piece = any_piece(&mut random, &outlines, &any);
                    if k % 4 == 0 {
                        piece.pose.heading = 4 * (piece.pose.heading / 4);
                        piece.pose.position = [0; 8];
                        piece.pose.position[0] =
                            (across_x - offset_ldu[0]) as i64 / 20 + 2 * random.between(-1, 1);
                        piece.pose.position[4] =
                            (across_z - offset_ldu[1]) as i64 / 20 + random.between(-3, 3);
                        piece.bounds = near;
                    }
                    piece
                })
                .collect();
            let [dx, dz] = offset_ldu;
            let off_grid: Vec<LaidPiece> = on_grid
                .iter()
                .map(|piece| LaidPiece {
                    offset_ldu,
                    bounds: rect(
                        piece.bounds.min_x + dx,
                        piece.bounds.min_z + dz,
                        piece.bounds.max_x + dx,
                        piece.bounds.max_z + dz,
                    ),
                    ..*piece
                })
                .collect();
            let here = std::slice::from_ref(&region);
            let there = std::slice::from_ref(&back);
            let found = laid_findings(here, &outlines, &off_grid);
            assert_eq!(
                found,
                laid_findings(there, &outlines, &on_grid),
                "round {round}"
            );
            let seams = laid_seams(here, &outlines, &off_grid);
            assert_eq!(
                seams,
                laid_seams(there, &outlines, &on_grid),
                "round {round}"
            );
            assert_eq!(
                laid_outline_reach(here, &outlines, &off_grid),
                laid_outline_reach(there, &outlines, &on_grid),
                "round {round}"
            );
            assert_eq!(
                laid_place(here, &outlines, &off_grid),
                laid_place(there, &outlines, &on_grid),
                "round {round}"
            );
            assert_eq!(
                tables_under_pieces(&region, &outlines, &off_grid),
                tables_under_pieces(&back, &outlines, &on_grid),
                "round {round}"
            );
            assert_eq!(
                on_one_table(here, &outlines, &off_grid),
                on_one_table(there, &outlines, &on_grid),
                "round {round}"
            );
            for run in 0..4 {
                let run = run * 2..run * 2 + 2;
                assert_eq!(
                    laid_room(here, &outlines, &off_grid[run.clone()], true),
                    laid_room(there, &outlines, &on_grid[run], true),
                    "round {round}"
                );
            }
            seen |= found.into_iter().flatten().fold(0, |all, one| all | one);
            seams_seen |= seams.into_iter().flatten().fold(0, |all, one| all | one);
        }
        assert_eq!(
            seen,
            OVERHANGS_TABLES
                | OFF_TABLES
                | OVER_OBSTACLE
                | CROSSES_SEAM
                | OUT_OF_REACH
                | CROSSES_PLAN_EDGE
                | MEETS_TABLE
        );
        assert_eq!(seams_seen, SEAM_CROSSED | SEAM_JOINED);
    }

    fn reach_edges() -> PlanRegion {
        let edge = |along, line, from, to| Edge {
            along,
            line,
            from,
            to,
        };
        PlanRegion {
            room: rect(-1000.0, -1000.0, 5000.0, 5000.0),
            walls: Vec::new(),
            tables: vec![rect(0.0, 0.0, 4000.0, 4000.0)],
            obstacles: Vec::new(),
            seams: Vec::new(),
            overhang_ldu: 0.0,
            reach: Some(Reach {
                limit_ldu: 400.0,
                free: vec![
                    edge(Axis::Z, 1000.0, 1000.0, 3000.0),
                    edge(Axis::X, 3000.0, 2000.0, 3500.0),
                ],
            }),
        }
    }

    #[test]
    fn the_reach_accept_is_exact_on_strip_bound_and_disk_edges() {
        let region = reach_edges();
        let prepared = Prepared::new(&region, &[]);
        let one = prepared.exact().lattice.one();
        let scale = &one * UNIT;
        let ldu = |value: i64| BigInt::from(value) * &scale;
        let beyond = |bounds: Rect, x: BigInt, z: BigInt| {
            prepared.beyond_reach_at(&bounds, &placed(wide_plane(x, z)), UNIT)
        };
        let around = |x: i64, z: i64| {
            rect(
                x as f64 - 100.0,
                z as f64 - 100.0,
                x as f64 + 100.0,
                z as f64 + 100.0,
            )
        };
        for (bounds, [x, z], [out_x, out_z]) in [
            (around(600, 2000), [600, 2000], [-1, 0]),
            (around(1400, 2000), [1400, 2000], [1, 0]),
            (around(2750, 2600), [2750, 2600], [0, -1]),
            (around(2750, 3400), [2750, 3400], [0, 1]),
            (rect(2000.0, 1400.0, 2100.0, 1600.0), [2000, 1500], [1, 0]),
            (rect(1900.0, 1400.0, 2000.0, 1600.0), [2000, 1500], [-1, 0]),
            (rect(1900.0, 1500.0, 2100.0, 1600.0), [2000, 1500], [0, 1]),
            (rect(1900.0, 1400.0, 2100.0, 1500.0), [2000, 1500], [0, -1]),
        ] {
            let (x, z) = (ldu(x), ldu(z));
            assert!(
                !beyond(bounds, x.clone(), z.clone()),
                "on the edge at {x}, {z}"
            );
            assert!(
                beyond(bounds, &x + out_x, &z + out_z),
                "a step beyond {x}, {z}"
            );
            assert!(
                !beyond(bounds, &x - out_x, &z - out_z),
                "a step back from {x}, {z}"
            );
        }
        let reach = prepared.exact_reach();
        let centre = (BigInt::from(1000) * &one, BigInt::from(1000) * &one);
        let k = (0..reach.centres.len())
            .find(|&k| reach.centres[k] == centre)
            .unwrap_or_default();
        let unit = BigInt::from(UNIT);
        let beyond_disk = |offset: Field| {
            let point = placed(wide_add(&wide_plane(ldu(1000), ldu(1000)), &offset));
            prepared.beyond_disk(&point, k, &unit, UNIT as f64)
        };
        let [x, z] = [ldu(-320), ldu(-240)];
        assert!(!beyond_disk(wide_plane(x.clone(), z.clone())));
        assert!(beyond_disk(wide_plane(&x - 1, z.clone())));
        assert!(!beyond_disk(wide_plane(&x + 1, z)));
        for turn in 0..16 {
            let on_circle = |radius: BigInt| {
                let mut offset: Field = std::array::from_fn(|_| BigInt::from(0));
                offset[turn % 8] = if turn < 8 { radius } else { -radius };
                offset
            };
            assert!(
                !beyond_disk(on_circle(ldu(400))),
                "on the circle at turn {turn}"
            );
            assert!(
                beyond_disk(on_circle(ldu(400) + 1)),
                "a step outside at turn {turn}"
            );
            assert!(
                !beyond_disk(on_circle(ldu(400) - 1)),
                "a step inside at turn {turn}"
            );
        }
    }

    #[test]
    fn a_coordinate_within_rounding_of_its_target_is_compared_exactly() {
        let (mut p, mut q) = (BigInt::from(1), BigInt::from(1));
        for _ in 0..40 {
            (p, q) = (&p + 2 * &q, &p + &q);
            let above = 2 * &q * &q > &p * &p;
            for target in [BigInt::from(0), BigInt::from(1) << 40u32] {
                let zero = || BigInt::from(0);
                let along_x: Field = [
                    &target - &p,
                    zero(),
                    q.clone(),
                    zero(),
                    zero(),
                    zero(),
                    -q.clone(),
                    zero(),
                ];
                let along_z: Field = [
                    zero(),
                    zero(),
                    q.clone(),
                    zero(),
                    &target - &p,
                    zero(),
                    q.clone(),
                    zero(),
                ];
                for (axis, exact) in [(Axis::X, along_x), (Axis::Z, along_z)] {
                    let point = placed(exact);
                    let side =
                        |goal: BigInt| placed_side(&point, axis, approximate(&goal), || goal);
                    let expected = if above {
                        Ordering::Greater
                    } else {
                        Ordering::Less
                    };
                    assert_eq!(side(target.clone()), expected, "q {q}");
                    assert_eq!(side(&target + 1), Ordering::Less, "q {q}");
                    assert_eq!(side(&target - 1), Ordering::Greater, "q {q}");
                }
            }
        }
    }

    fn convex_outline(corners: &[[i64; 2]], unit: i64) -> Outline {
        let mut points = Vec::new();
        let mut edges = Vec::new();
        ring(&mut points, &mut edges, corners);
        Outline {
            units_per_ldu: unit,
            points,
            edges,
            ends: Vec::new(),
        }
    }

    fn strictly_within_convex(corners: &[[i64; 2]], [px, pz]: [i64; 2]) -> bool {
        let sides: Vec<i128> = (0..corners.len())
            .map(|i| {
                let [ax, az] = corners[i].map(i128::from);
                let [bx, bz] = corners[(i + 1) % corners.len()].map(i128::from);
                (bx - ax) * (i128::from(pz) - az) - (bz - az) * (i128::from(px) - ax)
            })
            .collect();
        sides.iter().all(|&side| side > 0) || sides.iter().all(|&side| side < 0)
    }

    #[test]
    fn the_point_read_for_reach_is_strictly_inside_its_outline_or_there_is_none() {
        let origin_on_an_edge = [[0, -40], [320, -40], [320, 40], [0, 40]];
        let point = interior_point(&convex_outline(&origin_on_an_edge, UNIT));
        assert!(point.is_some_and(|point| strictly_within_convex(&origin_on_an_edge, point)));
        let sliver = [[0, 0], [1, 0], [1000, 1000]];
        let point = interior_point(&convex_outline(&sliver, UNIT));
        assert!(point.is_none_or(|point| strictly_within_convex(&sliver, point)));
        let around_origin = [[-40, -40], [40, -40], [40, 40], [-40, 40]];
        assert_eq!(interior_point(&convex_outline(&around_origin, 1)), None);
    }

    #[test]
    fn a_sign_is_exact_however_close_to_zero_the_value_lies() {
        let (mut p, mut q) = (BigInt::from(1), BigInt::from(1));
        for _ in 0..600 {
            let above = &p * &p * 2 > &q * &q;
            let mut value = wide_plane(-&q, BigInt::from(0));
            value[2] = p.clone();
            value[6] = -&p;
            let expected = if above {
                Ordering::Greater
            } else {
                Ordering::Less
            };
            assert_eq!(real_sign(&value), expected);
            assert_eq!(imaginary_sign(&wide_rotate(&value, QUARTER_TURN)), expected);
            (p, q) = (&p + &q, &p * 2 + &q);
        }
    }

    #[test]
    fn a_placed_point_lies_within_its_own_error() {
        for bits in 40..200u32 {
            let large: BigInt = (BigInt::from(1) << bits) + 1;
            let mut value = wide_plane(BigInt::from(0), BigInt::from(0));
            value[1] = large.clone();
            value[7] = large - 1;
            let point = placed(value);
            assert!(
                (point.x - weights().cos_eighth).abs() <= point.x_error,
                "{bits} bits: {} within {}",
                point.x,
                point.x_error
            );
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
            OUT_OF_REACH | MEETS_TABLE
        );
        let on_obstacle = LaidPiece {
            bounds: rect(1100.0, 2440.0, 1420.0, 2560.0),
            ..at(55, 125, 0)
        };
        assert_eq!(
            laid_piece_findings(&region, &outline, &on_obstacle),
            OVER_OBSTACLE | OUT_OF_REACH | MEETS_TABLE
        );
        let in_reach = LaidPiece {
            bounds: rect(1200.0, 1040.0, 1520.0, 1160.0),
            ..at(60, 55, 0)
        };
        assert_eq!(
            laid_piece_findings(&region, &outline, &in_reach),
            MEETS_TABLE
        );
    }
}
