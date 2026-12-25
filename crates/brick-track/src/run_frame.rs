use core::cmp::Ordering;

use brick_math::exact::{Exact, ExactRational};
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{add, normalize_heading, rotate, COEFFICIENTS, HALF_TURN, ORDER};

use crate::wide::{Position, WidePose};

const OUTLINE_UNITS_PER_LDU: i64 = 1_000_000;
const QUARTER_TURN: i64 = ORDER / 4;

pub const CLEAR: f64 = 0.0;
pub const FAULT: f64 = 1.0;
pub const UNDECIDED: f64 = 2.0;

#[derive(Clone, Debug, PartialEq, Eq)]
struct Field {
    a: ExactRational,
    b: ExactRational,
    c: ExactRational,
    d: ExactRational,
}

fn rational(value: f64) -> ExactRational {
    ExactRational::from_exact(&Exact::from_f64(value))
}

fn integer(value: i64) -> ExactRational {
    ExactRational::integer(value)
}

fn zero() -> ExactRational {
    ExactRational::integer(0)
}

fn half() -> ExactRational {
    ExactRational::ratio(1, 2).unwrap_or_else(zero)
}

fn quadrant_sign(p: &ExactRational, q: &ExactRational) -> Ordering {
    let sp = p.sign();
    let sq = q.sign();
    if sq == Ordering::Equal {
        return sp;
    }
    if sp == Ordering::Equal || sp == sq {
        return sq;
    }
    let pp = p.mul(p);
    let qq = q.mul(q).mul(&integer(2));
    match pp.compare(&qq) {
        Ordering::Greater => sp,
        Ordering::Less => sq,
        Ordering::Equal => Ordering::Equal,
    }
}

impl Field {
    fn of(value: ExactRational) -> Field {
        Field {
            a: value,
            b: zero(),
            c: zero(),
            d: zero(),
        }
    }

    fn add(&self, other: &Field) -> Field {
        Field {
            a: self.a.add(&other.a),
            b: self.b.add(&other.b),
            c: self.c.add(&other.c),
            d: self.d.add(&other.d),
        }
    }

    fn sub(&self, other: &Field) -> Field {
        Field {
            a: self.a.sub(&other.a),
            b: self.b.sub(&other.b),
            c: self.c.sub(&other.c),
            d: self.d.sub(&other.d),
        }
    }

    fn mul(&self, other: &Field) -> Field {
        let h = half();
        let bb = self.b.mul(&other.b);
        let dd = self.d.mul(&other.d);
        let cc = self.c.mul(&other.c);
        let bd = self.b.mul(&other.d).add(&self.d.mul(&other.b));
        let bc = self.b.mul(&other.c).add(&self.c.mul(&other.b));
        let cd = self.c.mul(&other.d).add(&self.d.mul(&other.c));
        Field {
            a: self.a.mul(&other.a).add(&bb.add(&cc).add(&dd).mul(&h)),
            b: self
                .a
                .mul(&other.b)
                .add(&self.b.mul(&other.a))
                .add(&bc.add(&cd).mul(&h)),
            c: self
                .a
                .mul(&other.c)
                .add(&self.c.mul(&other.a))
                .add(&bb.sub(&dd).add(&bd).mul(&h)),
            d: self
                .a
                .mul(&other.d)
                .add(&self.d.mul(&other.a))
                .add(&bc.sub(&cd).mul(&h)),
        }
    }

    fn sign(&self) -> Ordering {
        let plain = quadrant_sign(&self.a, &self.c.mul(&half()));
        let turned = self.turned_sign();
        if turned == Ordering::Equal {
            return plain;
        }
        if plain == Ordering::Equal || plain == turned {
            return turned;
        }
        let plain_square_a = self.a.mul(&self.a).add(&self.c.mul(&self.c).mul(&half()));
        let plain_square_c = self.a.mul(&self.c);
        let bb = self.b.mul(&self.b);
        let dd = self.d.mul(&self.d);
        let bd = self.b.mul(&self.d);
        let turned_square_a = bb.add(&dd).mul(&half());
        let turned_square_c = bb.sub(&dd).mul(&half()).mul(&half()).add(&bd.mul(&half()));
        let difference_a = plain_square_a.sub(&turned_square_a);
        let difference_c = plain_square_c.sub(&turned_square_c);
        match quadrant_sign(&difference_a, &difference_c) {
            Ordering::Greater => plain,
            Ordering::Less => turned,
            Ordering::Equal => Ordering::Equal,
        }
    }

    fn turned_sign(&self) -> Ordering {
        let sb = self.b.sign();
        let sd = self.d.sign();
        if sd == Ordering::Equal {
            return sb;
        }
        if sb == Ordering::Equal || sb == sd {
            return sd;
        }
        let bb = self.b.mul(&self.b);
        let dd = self.d.mul(&self.d);
        match quadrant_sign(
            &bb.sub(&dd).mul(&half()),
            &bb.add(&dd).mul(&half()).mul(&half()),
        ) {
            Ordering::Equal => Ordering::Equal,
            Ordering::Greater => sb,
            Ordering::Less => sd,
        }
    }

    fn compare(&self, other: &Field) -> Ordering {
        self.sub(other).sign()
    }

    fn approx(&self) -> f64 {
        let eighth = brick_math::trig::cos(core::f64::consts::PI / 8.0);
        let eighth_sin = brick_math::trig::sin(core::f64::consts::PI / 8.0);
        self.a.to_f64()
            + self.b.to_f64() * eighth
            + self.c.to_f64() * core::f64::consts::FRAC_1_SQRT_2
            + self.d.to_f64() * eighth_sin
    }
}

#[derive(Clone, Debug)]
struct Point {
    x: Field,
    z: Field,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Axis {
    X,
    Z,
}

impl Point {
    fn on(&self, axis: Axis) -> &Field {
        match axis {
            Axis::X => &self.x,
            Axis::Z => &self.z,
        }
    }
}

fn other(axis: Axis) -> Axis {
    match axis {
        Axis::X => Axis::Z,
        Axis::Z => Axis::X,
    }
}

#[derive(Clone, Debug)]
struct Rect {
    min_x: Field,
    min_z: Field,
    max_x: Field,
    max_z: Field,
}

impl Rect {
    fn floats(values: [f64; 4]) -> Rect {
        Rect {
            min_x: Field::of(rational(values[0])),
            min_z: Field::of(rational(values[1])),
            max_x: Field::of(rational(values[2])),
            max_z: Field::of(rational(values[3])),
        }
    }

    fn min(&self, axis: Axis) -> &Field {
        match axis {
            Axis::X => &self.min_x,
            Axis::Z => &self.min_z,
        }
    }

    fn max(&self, axis: Axis) -> &Field {
        match axis {
            Axis::X => &self.max_x,
            Axis::Z => &self.max_z,
        }
    }

    fn min_mut(&mut self, axis: Axis) -> &mut Field {
        match axis {
            Axis::X => &mut self.min_x,
            Axis::Z => &mut self.min_z,
        }
    }

    fn max_mut(&mut self, axis: Axis) -> &mut Field {
        match axis {
            Axis::X => &mut self.max_x,
            Axis::Z => &mut self.max_z,
        }
    }

    fn nonempty(&self) -> bool {
        self.min_x.compare(&self.max_x) == Ordering::Less
            && self.min_z.compare(&self.max_z) == Ordering::Less
    }
}

#[derive(Clone, Copy, Debug)]
struct Span {
    low: f64,
    high: f64,
}

#[derive(Clone, Debug)]
struct Shift {
    x: Span,
    z: Span,
}

impl Shift {
    fn on(&self, axis: Axis) -> Span {
        match axis {
            Axis::X => self.x,
            Axis::Z => self.z,
        }
    }

    fn grown(&self, rect: &Rect) -> Rect {
        Rect {
            min_x: rect.min_x.sub(&Field::of(rational(self.x.high))),
            min_z: rect.min_z.sub(&Field::of(rational(self.z.high))),
            max_x: rect.max_x.sub(&Field::of(rational(self.x.low))),
            max_z: rect.max_z.sub(&Field::of(rational(self.z.low))),
        }
    }

    fn shrunk(&self, rect: &Rect) -> Rect {
        Rect {
            min_x: rect.min_x.sub(&Field::of(rational(self.x.low))),
            min_z: rect.min_z.sub(&Field::of(rational(self.z.low))),
            max_x: rect.max_x.sub(&Field::of(rational(self.x.high))),
            max_z: rect.max_z.sub(&Field::of(rational(self.z.high))),
        }
    }
}

#[derive(Clone, Debug)]
struct End {
    at: Point,
    heading: i64,
}

#[derive(Clone, Debug)]
struct Outline {
    points: Vec<Point>,
    edges: Vec<(usize, usize, i64)>,
    ends: Vec<End>,
    bounds: Rect,
}

fn field_of_position(position: &Position, shift: &Point) -> Point {
    let unit = ExactRational::ratio(1, OUTLINE_UNITS_PER_LDU).unwrap_or_else(zero);
    let at = |k: usize| big(position[k]).mul(&unit);
    let c = [at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7)];
    Point {
        x: Field {
            a: c[0].clone(),
            b: c[1].sub(&c[7]),
            c: c[2].sub(&c[6]),
            d: c[3].sub(&c[5]),
        }
        .add(&shift.x),
        z: Field {
            a: c[4].clone(),
            b: c[3].add(&c[5]),
            c: c[2].add(&c[6]),
            d: c[1].add(&c[7]),
        }
        .add(&shift.z),
    }
}

fn big(value: i128) -> ExactRational {
    let high = i64::try_from(value >> 32).unwrap_or(0);
    let low = i64::try_from(value & 0xffff_ffff).unwrap_or(0);
    integer(high).mul(&integer(1 << 32)).add(&integer(low))
}

struct Reader<'a> {
    floats: &'a [f64],
    at: usize,
}

impl Reader<'_> {
    fn next(&mut self) -> Option<f64> {
        let value = *self.floats.get(self.at)?;
        self.at += 1;
        Some(value)
    }

    fn count(&mut self) -> Option<usize> {
        let value = self.next()?;
        if value < 0.0 || value.fract() != 0.0 || value > 1.0e7 {
            return None;
        }
        Some(value as usize)
    }

    fn int(&mut self) -> Option<i64> {
        let value = self.next()?;
        if value.fract() != 0.0 || value.abs() > 9.0e15 {
            return None;
        }
        Some(value as i64)
    }

    fn pose(&mut self) -> Option<WidePose> {
        let mut position: Position = [0; COEFFICIENTS];
        let per_stud = i128::from(STUD_LDU) * i128::from(OUTLINE_UNITS_PER_LDU);
        for slot in &mut position {
            *slot = i128::from(self.int()?) * per_stud;
        }
        Some(WidePose {
            position,
            heading: normalize_heading(self.int()?),
        })
    }
}

impl Outline {
    fn meets(&self, rect: &Rect) -> bool {
        if !rect.nonempty() {
            return false;
        }
        if self.bounds.max_x.compare(&rect.min_x) != Ordering::Greater
            || self.bounds.min_x.compare(&rect.max_x) != Ordering::Less
            || self.bounds.max_z.compare(&rect.min_z) != Ordering::Greater
            || self.bounds.min_z.compare(&rect.max_z) != Ordering::Less
        {
            return false;
        }
        for &(i, j, _) in &self.edges {
            if edge_meets(&self.points[i], &self.points[j], rect) {
                return true;
            }
        }
        self.holds_middle(rect)
    }

    fn holds_middle(&self, rect: &Rect) -> bool {
        let h = Field::of(half());
        let probe = Point {
            x: rect.min_x.add(&rect.max_x).mul(&h),
            z: rect.min_z.add(&rect.max_z).mul(&h),
        };
        let mut winding = 0i64;
        for &(i, j, weight) in &self.edges {
            let p = &self.points[i];
            let q = &self.points[j];
            let p_above = p.z.compare(&probe.z) == Ordering::Greater;
            let q_above = q.z.compare(&probe.z) == Ordering::Greater;
            if p_above == q_above {
                continue;
            }
            let side = orient(p, q, &probe);
            if q_above && side == Ordering::Greater {
                winding += weight;
            } else if p_above && side == Ordering::Less {
                winding -= weight;
            }
        }
        winding != 0
    }
}

fn orient(p: &Point, q: &Point, r: &Point) -> Ordering {
    let dx = q.x.sub(&p.x);
    let dz = q.z.sub(&p.z);
    let ex = r.x.sub(&p.x);
    let ez = r.z.sub(&p.z);
    dx.mul(&ez).sub(&dz.mul(&ex)).sign()
}

fn edge_meets(p: &Point, q: &Point, rect: &Rect) -> bool {
    for axis in [Axis::X, Axis::Z] {
        if p.on(axis).compare(rect.min(axis)) != Ordering::Greater
            && q.on(axis).compare(rect.min(axis)) != Ordering::Greater
        {
            return false;
        }
        if p.on(axis).compare(rect.max(axis)) != Ordering::Less
            && q.on(axis).compare(rect.max(axis)) != Ordering::Less
        {
            return false;
        }
    }
    let corners = [
        Point {
            x: rect.min_x.clone(),
            z: rect.min_z.clone(),
        },
        Point {
            x: rect.min_x.clone(),
            z: rect.max_z.clone(),
        },
        Point {
            x: rect.max_x.clone(),
            z: rect.min_z.clone(),
        },
        Point {
            x: rect.max_x.clone(),
            z: rect.max_z.clone(),
        },
    ];
    let mut positive = false;
    let mut negative = false;
    for corner in &corners {
        match orient(p, q, corner) {
            Ordering::Greater => positive = true,
            Ordering::Less => negative = true,
            Ordering::Equal => {}
        }
    }
    positive && negative
}

#[derive(Clone, Debug)]
struct Seam {
    across: Axis,
    line: Field,
    from: Field,
    to: Field,
}

#[derive(Clone, Debug)]
struct Scene {
    tables: Vec<Rect>,
    reach: Field,
    seams: Vec<Seam>,
}

#[derive(Clone, Debug)]
struct Run {
    shift: Shift,
    outlines: Vec<Outline>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Verdict {
    Clear,
    Fault,
    Undecided,
}

impl Verdict {
    fn code(self) -> f64 {
        match self {
            Verdict::Clear => CLEAR,
            Verdict::Fault => FAULT,
            Verdict::Undecided => UNDECIDED,
        }
    }

    fn join(self, other: Verdict) -> Verdict {
        match (self, other) {
            (Verdict::Fault, _) | (_, Verdict::Fault) => Verdict::Fault,
            (Verdict::Undecided, _) | (_, Verdict::Undecided) => Verdict::Undecided,
            _ => Verdict::Clear,
        }
    }
}

fn facing(end: &End, across: Axis) -> Option<i64> {
    let base = match across {
        Axis::X => 0,
        Axis::Z => QUARTER_TURN,
    };
    if end.heading == base {
        Some(1)
    } else if end.heading == base + HALF_TURN {
        Some(-1)
    } else {
        None
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Seat {
    Never,
    Sometimes,
    Always,
}

fn seat(end: &End, shift: &Shift, across: Axis, line: &Field, from: &Field, to: &Field) -> Seat {
    let span = shift.on(across);
    let low = end.at.on(across).add(&Field::of(rational(span.low)));
    let high = end.at.on(across).add(&Field::of(rational(span.high)));
    if low.compare(line) == Ordering::Greater || high.compare(line) == Ordering::Less {
        return Seat::Never;
    }
    let along = other(across);
    let along_span = shift.on(along);
    let along_low = end.at.on(along).add(&Field::of(rational(along_span.low)));
    let along_high = end.at.on(along).add(&Field::of(rational(along_span.high)));
    if along_low.compare(to) == Ordering::Greater || along_high.compare(from) == Ordering::Less {
        return Seat::Never;
    }
    let pinned = low.compare(line) == Ordering::Equal && high.compare(line) == Ordering::Equal;
    let inside =
        along_low.compare(from) != Ordering::Less && along_high.compare(to) != Ordering::Greater;
    if pinned && inside {
        Seat::Always
    } else {
        Seat::Sometimes
    }
}

fn moved_shift(shift: &Shift, axis: Axis, by: f64) -> Shift {
    let mut moved = shift.clone();
    let span = match axis {
        Axis::X => &mut moved.x,
        Axis::Z => &mut moved.z,
    };
    span.low += by;
    span.high += by;
    moved
}

fn seam_verdict(outline: &Outline, shift: &Shift, seam: &Seam) -> Verdict {
    let mut excuse = Seat::Never;
    for end in &outline.ends {
        if facing(end, seam.across).is_none() {
            continue;
        }
        match seat(end, shift, seam.across, &seam.line, &seam.from, &seam.to) {
            Seat::Always => return Verdict::Clear,
            Seat::Sometimes => excuse = Seat::Sometimes,
            Seat::Never => {}
        }
    }
    let along = other(seam.across);
    let swept_low = outline
        .bounds
        .min(seam.across)
        .add(&Field::of(rational(shift.on(seam.across).low)));
    let swept_high = outline
        .bounds
        .max(seam.across)
        .add(&Field::of(rational(shift.on(seam.across).high)));
    let margin = Field::of(integer(2));
    let low_side = side(seam, along, swept_low.sub(&margin), seam.line.clone());
    let high_side = side(seam, along, seam.line.clone(), swept_high.add(&margin));
    let maybe = outline.meets(&shift.grown(&low_side)) && outline.meets(&shift.grown(&high_side));
    if !maybe {
        return Verdict::Clear;
    }
    let sure = outline.meets(&shift.shrunk(&low_side)) && outline.meets(&shift.shrunk(&high_side));
    if sure && excuse == Seat::Never {
        Verdict::Fault
    } else {
        Verdict::Undecided
    }
}

fn side(seam: &Seam, along: Axis, across_low: Field, across_high: Field) -> Rect {
    let mut rect = Rect::floats([0.0; 4]);
    *rect.min_mut(along) = seam.from.clone();
    *rect.max_mut(along) = seam.to.clone();
    *rect.min_mut(seam.across) = across_low;
    *rect.max_mut(seam.across) = across_high;
    rect
}

fn table_edges(tables: &[Rect]) -> Vec<Seam> {
    let mut edges = Vec::new();
    for table in tables {
        edges.push(Seam {
            across: Axis::X,
            line: table.min_x.clone(),
            from: table.min_z.clone(),
            to: table.max_z.clone(),
        });
        edges.push(Seam {
            across: Axis::X,
            line: table.max_x.clone(),
            from: table.min_z.clone(),
            to: table.max_z.clone(),
        });
        edges.push(Seam {
            across: Axis::Z,
            line: table.min_z.clone(),
            from: table.min_x.clone(),
            to: table.max_x.clone(),
        });
        edges.push(Seam {
            across: Axis::Z,
            line: table.max_z.clone(),
            from: table.min_x.clone(),
            to: table.max_x.clone(),
        });
    }
    edges
}

struct Tabs {
    sure: [Option<Field>; 4],
    maybe: [Option<Field>; 4],
    unsettled: bool,
}

fn slot(axis: Axis, upper: bool) -> usize {
    match (axis, upper) {
        (Axis::X, false) => 0,
        (Axis::X, true) => 1,
        (Axis::Z, false) => 2,
        (Axis::Z, true) => 3,
    }
}

fn tighten(clip: &mut Option<Field>, line: &Field, upper: bool) {
    let keep = match clip {
        None => false,
        Some(known) => {
            if upper {
                known.compare(line) != Ordering::Greater
            } else {
                known.compare(line) != Ordering::Less
            }
        }
    };
    if !keep {
        *clip = Some(line.clone());
    }
}

fn tabs(outline: &Outline, shift: &Shift, edges: &[Seam]) -> Tabs {
    let mut found = Tabs {
        sure: [None, None, None, None],
        maybe: [None, None, None, None],
        unsettled: false,
    };
    for edge in edges {
        for (k, end) in outline.ends.iter().enumerate() {
            let Some(way) = facing(end, edge.across) else {
                continue;
            };
            let seated = seat(end, shift, edge.across, &edge.line, &edge.from, &edge.to);
            if seated == Seat::Never {
                continue;
            }
            let span = shift.on(edge.across);
            let mut all_behind = true;
            let mut maybe_behind = true;
            for (m, rest) in outline.ends.iter().enumerate() {
                if m == k {
                    continue;
                }
                let low = rest.at.on(edge.across).add(&Field::of(rational(span.low)));
                let high = rest.at.on(edge.across).add(&Field::of(rational(span.high)));
                if way > 0 {
                    all_behind &= high.compare(&edge.line) == Ordering::Less;
                    maybe_behind &= low.compare(&edge.line) == Ordering::Less;
                } else {
                    all_behind &= low.compare(&edge.line) == Ordering::Greater;
                    maybe_behind &= high.compare(&edge.line) == Ordering::Greater;
                }
            }
            if !maybe_behind {
                continue;
            }
            let at = slot(edge.across, way > 0);
            tighten(&mut found.maybe[at], &edge.line, way > 0);
            if seated == Seat::Always && all_behind {
                tighten(&mut found.sure[at], &edge.line, way > 0);
            } else {
                found.unsettled = true;
            }
        }
    }
    found
}

fn clipped(rect: &Rect, clip: &[Option<Field>; 4]) -> Rect {
    let mut out = rect.clone();
    for axis in [Axis::X, Axis::Z] {
        if let Some(line) = &clip[slot(axis, false)] {
            if line.compare(out.min(axis)) == Ordering::Greater {
                *out.min_mut(axis) = line.clone();
            }
        }
        if let Some(line) = &clip[slot(axis, true)] {
            if line.compare(out.max(axis)) == Ordering::Less {
                *out.max_mut(axis) = line.clone();
            }
        }
    }
    out
}

fn stops(values: Vec<Field>) -> Vec<Field> {
    let mut sorted = values;
    sorted.sort_by(|p, q| p.compare(q));
    sorted.dedup();
    sorted
}

fn uncovered(scene: &Scene, region: &Rect) -> Vec<Rect> {
    let grown: Vec<Rect> = scene
        .tables
        .iter()
        .map(|table| Rect {
            min_x: table.min_x.sub(&scene.reach),
            min_z: table.min_z.sub(&scene.reach),
            max_x: table.max_x.add(&scene.reach),
            max_z: table.max_z.add(&scene.reach),
        })
        .collect();
    let mut xs = vec![region.min_x.clone(), region.max_x.clone()];
    let mut zs = vec![region.min_z.clone(), region.max_z.clone()];
    for table in &grown {
        for value in [&table.min_x, &table.max_x] {
            if value.compare(&region.min_x) == Ordering::Greater
                && value.compare(&region.max_x) == Ordering::Less
            {
                xs.push(value.clone());
            }
        }
        for value in [&table.min_z, &table.max_z] {
            if value.compare(&region.min_z) == Ordering::Greater
                && value.compare(&region.max_z) == Ordering::Less
            {
                zs.push(value.clone());
            }
        }
    }
    let xs = stops(xs);
    let zs = stops(zs);
    let mut pieces = Vec::new();
    for i in 0..xs.len().saturating_sub(1) {
        for j in 0..zs.len().saturating_sub(1) {
            let cell = Rect {
                min_x: xs[i].clone(),
                min_z: zs[j].clone(),
                max_x: xs[i + 1].clone(),
                max_z: zs[j + 1].clone(),
            };
            let covered = grown.iter().any(|table| {
                table.min_x.compare(&cell.min_x) != Ordering::Greater
                    && table.max_x.compare(&cell.max_x) != Ordering::Less
                    && table.min_z.compare(&cell.min_z) != Ordering::Greater
                    && table.max_z.compare(&cell.max_z) != Ordering::Less
            });
            if !covered {
                pieces.push(cell);
            }
        }
    }
    pieces
}

fn swept(outline: &Outline, shift: &Shift) -> Rect {
    Rect {
        min_x: outline
            .bounds
            .min_x
            .add(&Field::of(rational(shift.x.low - 2.0))),
        min_z: outline
            .bounds
            .min_z
            .add(&Field::of(rational(shift.z.low - 2.0))),
        max_x: outline
            .bounds
            .max_x
            .add(&Field::of(rational(shift.x.high + 2.0))),
        max_z: outline
            .bounds
            .max_z
            .add(&Field::of(rational(shift.z.high + 2.0))),
    }
}

fn table_verdict(outline: &Outline, shift: &Shift, scene: &Scene, edges: &[Seam]) -> Verdict {
    if scene.tables.is_empty() {
        return Verdict::Clear;
    }
    let pieces = uncovered(scene, &swept(outline, shift));
    if pieces.is_empty() {
        return Verdict::Clear;
    }
    let clip = tabs(outline, shift, edges);
    let maybe = pieces
        .iter()
        .any(|piece| outline.meets(&shift.grown(&clipped(piece, &clip.sure))));
    if !maybe {
        return Verdict::Clear;
    }
    let sure = pieces
        .iter()
        .any(|piece| outline.meets(&shift.shrunk(&clipped(piece, &clip.sure))));
    if sure {
        if !clip.unsettled {
            return Verdict::Fault;
        }
        let still = pieces
            .iter()
            .any(|piece| outline.meets(&shift.shrunk(&clipped(piece, &clip.maybe))));
        if still {
            return Verdict::Fault;
        }
    }
    Verdict::Undecided
}

fn reaches_tables(outline: &Outline, shift: &Shift, scene: &Scene) -> bool {
    scene
        .tables
        .iter()
        .any(|table| outline.meets(&shift.grown(table)))
}

fn crossed(runs: &[Run], seam: &Seam) -> bool {
    runs.iter().any(|run| {
        run.outlines
            .iter()
            .any(|outline| seam_verdict(outline, &run.shift, seam) != Verdict::Clear)
    })
}

fn clearing(runs: &[Run], seams: &[Seam], seam: &Seam) -> (f64, f64) {
    let stud = f64::from(STUD_LDU);
    let mut lowest = seam.line.approx();
    let mut highest = lowest;
    for other_seam in seams
        .iter()
        .filter(|other_seam| other_seam.across == seam.across)
    {
        if crossed(runs, other_seam) {
            lowest = lowest.min(other_seam.line.approx());
            highest = highest.max(other_seam.line.approx());
        }
    }
    let mut low_extent = f64::NEG_INFINITY;
    let mut high_extent = f64::INFINITY;
    for run in runs {
        let span = run.shift.on(seam.across);
        for outline in &run.outlines {
            low_extent = low_extent.max(outline.bounds.max(seam.across).approx() + span.high);
            high_extent = high_extent.min(outline.bounds.min(seam.across).approx() + span.low);
        }
    }
    let toward_low = -((low_extent - lowest) / stud).ceil().max(1.0) * stud;
    let toward_high = ((highest - high_extent) / stud).ceil().max(1.0) * stud;
    (toward_low, toward_high)
}

fn clears_line(runs: &[Run], seams: &[Seam], seam: &Seam, by: f64) -> bool {
    for other_seam in seams {
        if other_seam.across != seam.across {
            continue;
        }
        for run in runs {
            let moved = moved_shift(&run.shift, seam.across, by);
            for outline in &run.outlines {
                if seam_verdict(outline, &moved, other_seam) != Verdict::Clear {
                    return false;
                }
            }
        }
    }
    true
}

fn stays(runs: &[Run], scene: &Scene, edges: &[Seam], axis: Axis, by: f64) -> bool {
    for run in runs {
        let moved = moved_shift(&run.shift, axis, by);
        for outline in &run.outlines {
            if table_verdict(outline, &run.shift, scene, edges) == Verdict::Clear
                && table_verdict(outline, &moved, scene, edges) != Verdict::Clear
            {
                return false;
            }
        }
    }
    true
}

fn keeps_seams(runs: &[Run], seams: &[Seam], axis: Axis, by: f64) -> bool {
    for seam in seams.iter().filter(|seam| seam.across == axis) {
        for run in runs {
            let moved = moved_shift(&run.shift, axis, by);
            for outline in &run.outlines {
                if seam_verdict(outline, &run.shift, seam) == Verdict::Clear
                    && seam_verdict(outline, &moved, seam) != Verdict::Clear
                {
                    return false;
                }
            }
        }
    }
    true
}

fn decode_outline(reader: &mut Reader<'_>, frame: &WidePose, offset: &Point) -> Option<Outline> {
    let local = reader.pose()?;
    let placement = frame.then(&local);
    let vertex_count = reader.count()?;
    let mut points = Vec::with_capacity(vertex_count);
    let x_step = [1, 0, 0, 0, 0, 0, 0, 0];
    let z_step = [0, 0, 0, 0, 1, 0, 0, 0];
    for _ in 0..vertex_count {
        let px = i128::from(reader.int()?);
        let pz = i128::from(reader.int()?);
        let along_x: Position = rotate(&x_step, placement.heading).map(|v: i128| v * px);
        let along_z: Position = rotate(&z_step, placement.heading).map(|v: i128| v * pz);
        let placed = add(&placement.position, &add(&along_x, &along_z));
        points.push(field_of_position(&placed, offset));
    }
    let edge_count = reader.count()?;
    let mut edges = Vec::with_capacity(edge_count);
    for _ in 0..edge_count {
        let from = reader.count()?;
        let to = reader.count()?;
        let weight = reader.int()?;
        if from >= points.len() || to >= points.len() {
            return None;
        }
        edges.push((from, to, weight));
    }
    let end_count = reader.count()?;
    let mut ends = Vec::with_capacity(end_count);
    for _ in 0..end_count {
        let end = placement.then(&reader.pose()?);
        ends.push(End {
            at: field_of_position(&end.position, offset),
            heading: end.heading,
        });
    }
    let first = points.first()?;
    let mut bounds = Rect {
        min_x: first.x.clone(),
        min_z: first.z.clone(),
        max_x: first.x.clone(),
        max_z: first.z.clone(),
    };
    for point in &points {
        if point.x.compare(&bounds.min_x) == Ordering::Less {
            bounds.min_x = point.x.clone();
        }
        if point.z.compare(&bounds.min_z) == Ordering::Less {
            bounds.min_z = point.z.clone();
        }
        if point.x.compare(&bounds.max_x) == Ordering::Greater {
            bounds.max_x = point.x.clone();
        }
        if point.z.compare(&bounds.max_z) == Ordering::Greater {
            bounds.max_z = point.z.clone();
        }
    }
    Some(Outline {
        points,
        edges,
        ends,
        bounds,
    })
}

fn axis_of(value: f64) -> Option<Axis> {
    if value == 0.0 {
        Some(Axis::Z)
    } else if value == 1.0 {
        Some(Axis::X)
    } else {
        None
    }
}

pub fn judge(input: &[f64]) -> Option<Vec<f64>> {
    let mut reader = Reader {
        floats: input,
        at: 0,
    };
    let table_count = reader.count()?;
    let mut tables = Vec::with_capacity(table_count);
    for _ in 0..table_count {
        tables.push(Rect::floats([
            reader.next()?,
            reader.next()?,
            reader.next()?,
            reader.next()?,
        ]));
    }
    let reach = Field::of(rational(reader.next()?));
    let seam_count = reader.count()?;
    let mut seams = Vec::with_capacity(seam_count);
    for _ in 0..seam_count {
        let across = axis_of(reader.next()?)?;
        seams.push(Seam {
            across,
            line: Field::of(rational(reader.next()?)),
            from: Field::of(rational(reader.next()?)),
            to: Field::of(rational(reader.next()?)),
        });
    }
    let move_count = reader.count()?;
    let mut moves = Vec::with_capacity(move_count);
    for _ in 0..move_count {
        moves.push((axis_of(reader.next()?)?, reader.next()?));
    }
    let frame = reader.pose()?;
    let run_count = reader.count()?;
    let mut runs = Vec::with_capacity(run_count);
    for _ in 0..run_count {
        let low_x = reader.next()?;
        let low_z = reader.next()?;
        let high_x = reader.next()?;
        let high_z = reader.next()?;
        let centre = Point {
            x: Field::of(rational(low_x + (high_x - low_x) / 2.0)),
            z: Field::of(rational(low_z + (high_z - low_z) / 2.0)),
        };
        let shift = world_shift(frame.heading, low_x, low_z, high_x, high_z);
        let placed_centre = world_point(frame.heading, &centre);
        let piece_count = reader.count()?;
        let mut outlines = Vec::with_capacity(piece_count);
        for _ in 0..piece_count {
            outlines.push(decode_outline(&mut reader, &frame, &placed_centre)?);
        }
        runs.push(Run { shift, outlines });
    }
    let body = if reader.at == input.len() {
        None
    } else {
        decode_body(&mut reader)?
    };
    if reader.at != input.len() {
        return None;
    }
    Some(answer(
        &Scene {
            tables,
            reach,
            seams,
        },
        &runs,
        body.as_ref(),
        &moves,
    ))
}

struct Body {
    outlines: Vec<Outline>,
    footing: Option<Vec<Rect>>,
    disconnected: Vec<(Axis, f64)>,
}

fn decode_body(reader: &mut Reader<'_>) -> Option<Option<Body>> {
    if reader.next()? == 0.0 {
        return Some(None);
    }
    let identity = WidePose {
        position: [0; COEFFICIENTS],
        heading: 0,
    };
    let origin = Point {
        x: Field::of(zero()),
        z: Field::of(zero()),
    };
    let outline_count = reader.count()?;
    let mut outlines = Vec::with_capacity(outline_count);
    for _ in 0..outline_count {
        outlines.push(decode_outline(reader, &identity, &origin)?);
    }
    let footing = if reader.next()? == 0.0 {
        None
    } else {
        let count = reader.count()?;
        let mut rects = Vec::with_capacity(count);
        for _ in 0..count {
            rects.push(Rect::floats([
                reader.next()?,
                reader.next()?,
                reader.next()?,
                reader.next()?,
            ]));
        }
        Some(rects)
    };
    let disconnected_count = reader.count()?;
    let mut disconnected = Vec::with_capacity(disconnected_count);
    for _ in 0..disconnected_count {
        disconnected.push((axis_of(reader.next()?)?, reader.next()?));
    }
    Some(Some(Body {
        outlines,
        footing,
        disconnected,
    }))
}

fn moved_rect(rect: &Rect, axis: Axis, by: f64) -> Rect {
    let mut moved = rect.clone();
    let delta = Field::of(rational(by));
    *moved.min_mut(axis) = moved.min(axis).add(&delta);
    *moved.max_mut(axis) = moved.max(axis).add(&delta);
    moved
}

fn footing_off_tables(footing: &[Rect], scene: &Scene, axis: Axis, by: f64) -> bool {
    if scene.tables.is_empty() {
        return false;
    }
    footing.iter().any(|rect| {
        let moved = moved_rect(rect, axis, by);
        moved.nonempty() && !uncovered(scene, &moved).is_empty()
    })
}

fn footing_crosses(footing: &[Rect], seam: &Seam, reach: &Field, by: f64) -> bool {
    let along = other(seam.across);
    let past_low = seam.line.sub(reach);
    let past_high = seam.line.add(reach);
    let mut below = false;
    let mut above = false;
    for rect in footing {
        let moved = moved_rect(rect, seam.across, by);
        if !moved.nonempty() {
            continue;
        }
        let from = if moved.min(along).compare(&seam.from) == Ordering::Greater {
            moved.min(along)
        } else {
            &seam.from
        };
        let to = if moved.max(along).compare(&seam.to) == Ordering::Less {
            moved.max(along)
        } else {
            &seam.to
        };
        if from.compare(to) != Ordering::Less {
            continue;
        }
        below |= moved.min(seam.across).compare(&past_low) == Ordering::Less;
        above |= moved.max(seam.across).compare(&past_high) == Ordering::Greater;
    }
    below && above
}

fn body_keeps(body: &Body, scene: &Scene, edges: &[Seam], axis: Axis, by: f64) -> bool {
    if body
        .disconnected
        .iter()
        .any(|&(refused, at)| refused == axis && at == by)
    {
        return false;
    }
    let still = Shift {
        x: Span {
            low: 0.0,
            high: 0.0,
        },
        z: Span {
            low: 0.0,
            high: 0.0,
        },
    };
    let moved = moved_shift(&still, axis, by);
    for outline in &body.outlines {
        if table_verdict(outline, &still, scene, edges) == Verdict::Clear
            && table_verdict(outline, &moved, scene, edges) != Verdict::Clear
        {
            return false;
        }
        for seam in scene.seams.iter().filter(|seam| seam.across == axis) {
            if seam_verdict(outline, &moved, seam) != Verdict::Clear {
                return false;
            }
        }
    }
    if let Some(footing) = &body.footing {
        if !footing_off_tables(footing, scene, axis, 0.0)
            && footing_off_tables(footing, scene, axis, by)
        {
            return false;
        }
        for seam in scene.seams.iter().filter(|seam| seam.across == axis) {
            if footing_crosses(footing, seam, &scene.reach, by) {
                return false;
            }
        }
    }
    true
}

fn world_point(heading: i64, local: &Point) -> Point {
    match normalize_heading(heading) / QUARTER_TURN {
        0 => local.clone(),
        1 => Point {
            x: Field::of(zero()).sub(&local.z),
            z: local.x.clone(),
        },
        2 => Point {
            x: Field::of(zero()).sub(&local.x),
            z: Field::of(zero()).sub(&local.z),
        },
        _ => Point {
            x: local.z.clone(),
            z: Field::of(zero()).sub(&local.x),
        },
    }
}

fn world_shift(heading: i64, low_x: f64, low_z: f64, high_x: f64, high_z: f64) -> Shift {
    let hx = (high_x - low_x) / 2.0;
    let hz = (high_z - low_z) / 2.0;
    let (rx, rz) = match normalize_heading(heading) / QUARTER_TURN {
        1 | 3 => (hz, hx),
        _ => (hx, hz),
    };
    Shift {
        x: Span { low: -rx, high: rx },
        z: Span { low: -rz, high: rz },
    }
}

fn answer(scene: &Scene, runs: &[Run], body: Option<&Body>, moves: &[(Axis, f64)]) -> Vec<f64> {
    let edges = table_edges(&scene.tables);
    let mut off = Verdict::Clear;
    let mut reaching = false;
    for run in runs {
        for outline in &run.outlines {
            off = off.join(table_verdict(outline, &run.shift, scene, &edges));
            reaching |= reaches_tables(outline, &run.shift, scene);
        }
    }
    let mut out = vec![off.code(), if reaching { 0.0 } else { 1.0 }];
    out.push(scene.seams.len() as f64);
    for seam in &scene.seams {
        let mut verdict = Verdict::Clear;
        for run in runs {
            for outline in &run.outlines {
                verdict = verdict.join(seam_verdict(outline, &run.shift, seam));
            }
        }
        let (toward_low, toward_high) = clearing(runs, &scene.seams, seam);
        let kept =
            |by: f64| body.is_some_and(|body| body_keeps(body, scene, &edges, seam.across, by));
        let low_ok = clears_line(runs, &scene.seams, seam, toward_low)
            && stays(runs, scene, &edges, seam.across, toward_low)
            && kept(toward_low);
        let high_ok = clears_line(runs, &scene.seams, seam, toward_high)
            && stays(runs, scene, &edges, seam.across, toward_high)
            && kept(toward_high);
        out.push(verdict.code());
        out.push(if low_ok { toward_low } else { f64::NAN });
        out.push(if high_ok { toward_high } else { f64::NAN });
    }
    out.push(moves.len() as f64);
    for &(axis, by) in moves {
        let allowed =
            stays(runs, scene, &edges, axis, by) && keeps_seams(runs, &scene.seams, axis, by);
        out.push(if allowed { 1.0 } else { 0.0 });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(heading: i64) -> Vec<f64> {
        let unit = OUTLINE_UNITS_PER_LDU as f64;
        let mut out = vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, heading as f64];
        out.push(4.0);
        for (x, z) in [
            (-170.0, -70.0),
            (170.0, -70.0),
            (170.0, 70.0),
            (-170.0, 70.0),
        ] {
            out.extend([x * unit, z * unit]);
        }
        out.push(4.0);
        out.extend([0.0, 1.0, 1.0, 1.0, 2.0, 1.0, 2.0, 3.0, 1.0, 3.0, 0.0, 1.0]);
        out.push(2.0);
        for (end, way) in [(-8.0, HALF_TURN), (8.0, 0)] {
            out.extend([end, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, way as f64]);
        }
        out
    }

    fn judge_line(frame_x: f64, low: f64, high: f64) -> Vec<f64> {
        let mut input = vec![
            2.0, -800.0, -400.0, 0.0, 400.0, 0.0, -400.0, 800.0, 400.0, 0.0, 1.0, 1.0, 0.0, -400.0,
            400.0, 0.0,
        ];
        input.extend([frame_x, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        input.push(1.0);
        input.extend([low, -0.0001, high, 0.0001, 1.0]);
        input.extend(line(0));
        input.extend(EMPTY_BODY);
        judge(&input).unwrap()
    }

    const EMPTY_BODY: [f64; 4] = [1.0, 0.0, 0.0, 0.0];

    #[test]
    fn a_run_ending_on_the_seam_is_excused_only_when_every_allowed_shift_keeps_its_end_there() {
        let on = judge_line(-8.0, 0.0, 0.0);
        assert_eq!(on[0], CLEAR);
        assert_eq!(on[3], CLEAR);
        let near = judge_line(-8.0, -0.0001, 0.0001);
        assert_eq!(near[3], UNDECIDED);
        let across = judge_line(-4.0, -0.0001, 0.0001);
        assert_eq!(across[3], FAULT);
        assert_eq!(across[4], -100.0);
    }

    #[test]
    fn a_run_across_two_parallel_seams_is_offered_a_move_past_both() {
        let mut input = vec![
            3.0, -1200.0, -400.0, 0.0, 400.0, 0.0, -400.0, 200.0, 400.0, 200.0, -400.0, 1200.0,
            400.0, 0.0, 2.0, 1.0, 0.0, -400.0, 400.0, 1.0, 200.0, -400.0, 400.0, 0.0,
        ];
        input.extend([0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        input.extend([1.0, -0.0001, -0.0001, 0.0001, 0.0001, 2.0]);
        input.extend(line(0));
        let mut second = line(0);
        second[0] = 10.0;
        input.extend(second);
        input.extend(EMPTY_BODY);
        let out = judge(&input).unwrap();
        assert_eq!(out[3], FAULT);
        assert_eq!(out[6], FAULT);
        assert_eq!(out[4], -380.0);
        assert_eq!(out[5], 380.0);
        assert_eq!(out[7], -380.0);
        assert_eq!(out[8], 380.0);
    }

    #[test]
    fn a_run_frame_move_is_refused_when_the_body_would_leave_the_tables_or_disconnect() {
        let mut input = vec![
            2.0, -800.0, -400.0, 0.0, 400.0, 0.0, -400.0, 800.0, 400.0, 0.0, 1.0, 1.0, 0.0, -400.0,
            400.0, 0.0,
        ];
        input.extend([-4.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
        input.extend([1.0, -0.0001, -0.0001, 0.0001, 0.0001, 1.0]);
        input.extend(line(0));
        let mut footed = input.clone();
        footed.extend([1.0, 0.0, 1.0, 1.0, 700.0, -100.0, 800.0, 100.0, 0.0]);
        let out = judge(&footed).unwrap();
        assert_eq!(out[4], -100.0);
        assert!(out[5].is_nan());
        let mut cut = input.clone();
        cut.extend([1.0, 0.0, 0.0, 1.0, 1.0, -100.0]);
        let out = judge(&cut).unwrap();
        assert!(out[4].is_nan());
        assert_eq!(out[5], 260.0);
        let out = judge(&input).unwrap();
        assert!(out[4].is_nan() && out[5].is_nan());
    }

    #[test]
    fn a_run_frame_move_may_leave_the_footing_past_the_seam_by_the_allowed_overhang_and_no_more() {
        let toward_low = |reach: f64| {
            let mut input = vec![
                2.0, -800.0, -400.0, 0.0, 400.0, 0.0, -400.0, 800.0, 400.0, reach, 1.0, 1.0, 0.0,
                -400.0, 400.0, 0.0,
            ];
            input.extend([-4.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
            input.extend([1.0, -0.0001, -0.0001, 0.0001, 0.0001, 1.0]);
            input.extend(line(0));
            input.extend([1.0, 0.0, 1.0, 1.0, 0.0, -100.0, 120.0, 100.0, 0.0]);
            judge(&input).unwrap()[4]
        };
        assert_eq!(toward_low(20.0), -100.0);
        assert!(toward_low(19.0).is_nan());
        assert!(toward_low(0.0).is_nan());
    }

    #[test]
    fn field_signs_hold_for_every_quarter_turn_of_the_basis() {
        let turn = Field {
            a: rational(1.0),
            b: rational(-1.0),
            c: rational(0.0),
            d: rational(0.0),
        };
        assert_eq!(turn.sign(), Ordering::Greater);
        let below = Field {
            a: rational(-1618.0),
            b: rational(1136.76),
            c: rational(0.0),
            d: rational(813.0),
        };
        assert_eq!(below.sign(), Ordering::Less);
        let mixed = turn.mul(&below);
        assert_eq!(mixed.sign(), Ordering::Less);
    }
}
