use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use num_bigint::{BigInt, Sign};
use num_traits::{One, ToPrimitive, Zero};

const MAX_UNITS: f64 = 4_503_599_627_370_496.0;
const REPORTED_LDU_STEPS: f64 = 1e12;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Coordinates {
    x: BigInt,
    z: BigInt,
    d: BigInt,
}

type Point = Rc<Coordinates>;
type Triangle = [Point; 3];

struct Segment {
    a: Point,
    b: Point,
    splits: Vec<Point>,
}

struct Directed {
    from: Point,
    to: Point,
    used: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProjectedOutline {
    pub rings: Vec<Vec<[f64; 2]>>,
    pub rounded_ldu: f64,
}

fn round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn coordinate_text(value: f64) -> String {
    let magnitude = value.abs();
    if value.is_infinite() {
        return if value.is_sign_negative() {
            "-Infinity".to_string()
        } else {
            "Infinity".to_string()
        };
    }
    if magnitude >= 1e21 || (magnitude > 0.0 && magnitude < 1e-6) {
        let text = format!("{value:e}");
        if let Some((mantissa, exponent)) = text.split_once('e') {
            let plus = if exponent.starts_with('-') { "" } else { "+" };
            return format!("{mantissa}e{plus}{exponent}");
        }
    }
    value.to_string()
}

fn sign(value: &BigInt) -> i32 {
    match value.sign() {
        Sign::Minus => -1,
        Sign::NoSign => 0,
        Sign::Plus => 1,
    }
}

fn point(x: BigInt, z: BigInt, d: BigInt) -> Point {
    Rc::new(Coordinates { x, z, d })
}

fn whole(x: i64, z: i64) -> Point {
    point(BigInt::from(x), BigInt::from(z), BigInt::one())
}

fn abs(value: &BigInt) -> BigInt {
    if value.sign() == Sign::Minus {
        -value
    } else {
        value.clone()
    }
}

fn gcd(mut p: BigInt, mut q: BigInt) -> BigInt {
    p = abs(&p);
    q = abs(&q);
    while !q.is_zero() {
        let remainder = p % &q;
        p = q;
        q = remainder;
    }
    p
}

fn normalized(x: BigInt, z: BigInt, d: BigInt) -> Point {
    let g = gcd(gcd(x.clone(), z.clone()), d.clone());
    let g = if g.is_zero() { BigInt::one() } else { g };
    let g = if d.sign() == Sign::Minus { -g } else { g };
    if g.is_one() {
        return point(x, z, d);
    }
    point(x / &g, z / &g, d / &g)
}

fn key(p: &Point) -> String {
    format!("{}/{}/{}", p.x, p.z, p.d)
}

fn canonical(p: &Point, q: &Point) -> (Point, Point) {
    if key(p) < key(q) {
        (p.clone(), q.clone())
    } else {
        (q.clone(), p.clone())
    }
}

fn orient(a: &Point, b: &Point, c: &Point) -> i32 {
    if a.d.is_one() && b.d.is_one() && c.d.is_one() {
        if let (Some(ax), Some(az), Some(bx), Some(bz), Some(cx), Some(cz)) = (
            a.x.to_i64(),
            a.z.to_i64(),
            b.x.to_i64(),
            b.z.to_i64(),
            c.x.to_i64(),
            c.z.to_i64(),
        ) {
            let abx = i128::from(bx) - i128::from(ax);
            let abz = i128::from(bz) - i128::from(az);
            let acx = i128::from(cx) - i128::from(ax);
            let acz = i128::from(cz) - i128::from(az);
            if let (Some(left), Some(right)) = (abx.checked_mul(acz), abz.checked_mul(acx)) {
                return match left.cmp(&right) {
                    Ordering::Less => -1,
                    Ordering::Equal => 0,
                    Ordering::Greater => 1,
                };
            }
        }
    }
    let abx = &b.x * &a.d - &a.x * &b.d;
    let abz = &b.z * &a.d - &a.z * &b.d;
    let acx = &c.x * &a.d - &a.x * &c.d;
    let acz = &c.z * &a.d - &a.z * &c.d;
    sign(&(abx * acz - abz * acx)) * sign(&b.d) * sign(&c.d)
}

fn compare_along(a: &Point, b: &Point, p: &Point, q: &Point) -> i32 {
    let dx = &b.x * &a.d - &a.x * &b.d;
    let dz = &b.z * &a.d - &a.z * &b.d;
    let along = |r: &Point| (&r.x * &a.d - &a.x * &r.d) * &dx + (&r.z * &a.d - &a.z * &r.d) * &dz;
    sign(&(along(p) * &q.d - along(q) * &p.d)) * sign(&p.d) * sign(&q.d)
}

fn strictly_between(a: &Point, b: &Point, p: &Point) -> bool {
    compare_along(a, b, a, p) < 0 && compare_along(a, b, p, b) < 0
}

fn same_spot(p: &Point, q: &Point) -> bool {
    Rc::ptr_eq(p, q) || (&p.x * &q.d == &q.x * &p.d && &p.z * &q.d == &q.z * &p.d)
}

fn crossing(s: &Segment, t: &Segment) -> Option<Point> {
    let rx = &s.b.x - &s.a.x;
    let rz = &s.b.z - &s.a.z;
    let qx = &t.b.x - &t.a.x;
    let qz = &t.b.z - &t.a.z;
    let denominator = &rx * &qz - &rz * &qx;
    if denominator.is_zero() {
        return None;
    }
    let ax = &t.a.x - &s.a.x;
    let az = &t.a.z - &s.a.z;
    let numerator = ax * qz - az * qx;
    Some(normalized(
        &s.a.x * &denominator + &numerator * rx,
        &s.a.z * &denominator + &numerator * rz,
        denominator,
    ))
}

fn split_pair(s: &mut Segment, t: &mut Segment) {
    let o1 = orient(&s.a, &s.b, &t.a);
    let o2 = orient(&s.a, &s.b, &t.b);
    let o3 = orient(&t.a, &t.b, &s.a);
    let o4 = orient(&t.a, &t.b, &s.b);
    if o1 == 0 && o2 == 0 {
        for p in [&t.a, &t.b] {
            if strictly_between(&s.a, &s.b, p) {
                s.splits.push(p.clone());
            }
        }
        for p in [&s.a, &s.b] {
            if strictly_between(&t.a, &t.b, p) {
                t.splits.push(p.clone());
            }
        }
        return;
    }
    if o1 * o2 > 0 || o3 * o4 > 0 {
        return;
    }
    if o1 == 0 {
        if strictly_between(&s.a, &s.b, &t.a) {
            s.splits.push(t.a.clone());
        }
    } else if o2 == 0 {
        if strictly_between(&s.a, &s.b, &t.b) {
            s.splits.push(t.b.clone());
        }
    } else if o3 == 0 {
        if strictly_between(&t.a, &t.b, &s.a) {
            t.splits.push(s.a.clone());
        }
    } else if o4 == 0 {
        if strictly_between(&t.a, &t.b, &s.b) {
            t.splits.push(s.b.clone());
        }
    } else if let Some(p) = crossing(s, t) {
        s.splits.push(p.clone());
        t.splits.push(p);
    }
}

fn float(value: &BigInt) -> f64 {
    value.to_f64().unwrap_or(f64::NAN)
}

type Bounds = [i64; 4];

fn bounds(points: &[&Point], cell: f64) -> Bounds {
    let mut min_x = f64::INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for p in points {
        let d = float(&p.d);
        let x = float(&p.x) / d;
        let z = float(&p.z) / d;
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
    }
    [
        ((min_x - 1.0) / cell).floor() as i64,
        ((min_z - 1.0) / cell).floor() as i64,
        ((max_x + 1.0) / cell).floor() as i64,
        ((max_z + 1.0) / cell).floor() as i64,
    ]
}

#[derive(Default)]
struct Grid {
    cells: HashMap<(i64, i64), Vec<usize>>,
    seen: Vec<usize>,
    query: usize,
}

impl Grid {
    fn new(count: usize) -> Self {
        Self {
            cells: HashMap::new(),
            seen: vec![0; count],
            query: 0,
        }
    }

    fn add(&mut self, item: usize, [min_x, min_z, max_x, max_z]: Bounds) {
        for x in min_x..=max_x {
            for z in min_z..=max_z {
                self.cells.entry((x, z)).or_default().push(item);
            }
        }
    }

    fn near(&mut self, [min_x, min_z, max_x, max_z]: Bounds, found: &mut Vec<usize>) {
        found.clear();
        self.query += 1;
        for x in min_x..=max_x {
            for z in min_z..=max_z {
                if let Some(items) = self.cells.get(&(x, z)) {
                    for &item in items {
                        if self.seen[item] != self.query {
                            self.seen[item] = self.query;
                            found.push(item);
                        }
                    }
                }
            }
        }
    }
}

fn unique_segments(triangles: &[Triangle]) -> Vec<Segment> {
    let mut seen = HashSet::new();
    let mut segments = Vec::new();
    for [a, b, c] in triangles {
        for (p, q) in [(a, b), (b, c), (c, a)] {
            let (lo, hi) = canonical(p, q);
            if seen.insert((lo.clone(), hi.clone())) {
                segments.push(Segment {
                    a: lo,
                    b: hi,
                    splits: Vec::new(),
                });
            }
        }
    }
    segments
}

fn split_all(segments: &mut [Segment], cell: f64) {
    let mut grid = Grid::new(segments.len());
    let segment_bounds: Vec<Bounds> = segments
        .iter()
        .map(|s| bounds(&[&s.a, &s.b], cell))
        .collect();
    for (index, &b) in segment_bounds.iter().enumerate() {
        grid.add(index, b);
    }
    let mut near = Vec::new();
    for (index, &b) in segment_bounds.iter().enumerate() {
        grid.near(b, &mut near);
        for &other in &near {
            if other > index {
                let (left, right) = segments.split_at_mut(other);
                split_pair(&mut left[index], &mut right[0]);
            }
        }
    }
}

fn pieces(segment: &Segment) -> Vec<(Point, Point)> {
    let mut seen = HashSet::new();
    let mut points: Vec<Point> = segment
        .splits
        .iter()
        .filter(|p| seen.insert((*p).clone()))
        .cloned()
        .collect();
    points.sort_by(|p, q| compare_along(&segment.a, &segment.b, p, q).cmp(&0));
    let mut chain = Vec::with_capacity(points.len() + 2);
    chain.push(segment.a.clone());
    chain.extend(points);
    chain.push(segment.b.clone());
    chain
        .windows(2)
        .filter(|pair| !same_spot(&pair[0], &pair[1]))
        .map(|pair| (pair[0].clone(), pair[1].clone()))
        .collect()
}

fn midpoint(p: &Point, q: &Point) -> Point {
    normalized(
        &p.x * &q.d + &q.x * &p.d,
        &p.z * &q.d + &q.z * &p.d,
        BigInt::from(2) * &p.d * &q.d,
    )
}

#[derive(PartialEq, Eq)]
enum Cover {
    Both,
    Left,
    Right,
    None,
}

fn cover_of([ta, tb, tc]: &Triangle, a: &Point, b: &Point, m: &Point) -> Cover {
    let o1 = orient(ta, tb, m);
    let o2 = orient(tb, tc, m);
    let o3 = orient(tc, ta, m);
    if o1 < 0 || o2 < 0 || o3 < 0 {
        return Cover::None;
    }
    if o1 > 0 && o2 > 0 && o3 > 0 {
        return Cover::Both;
    }
    let opposite = if o1 == 0 {
        tc
    } else if o2 == 0 {
        ta
    } else {
        tb
    };
    match orient(a, b, opposite) {
        1 => Cover::Left,
        -1 => Cover::Right,
        _ => Cover::None,
    }
}

fn boundary_edges(triangles: &[Triangle], segments: &[Segment], cell: f64) -> Vec<Directed> {
    let mut grid = Grid::new(triangles.len());
    for (index, [a, b, c]) in triangles.iter().enumerate() {
        grid.add(index, bounds(&[a, b, c], cell));
    }
    let mut seen = HashSet::new();
    let mut edges = Vec::new();
    let mut near = Vec::new();
    for segment in segments {
        for (a, b) in pieces(segment) {
            if !seen.insert(canonical(&a, &b)) {
                continue;
            }
            let m = midpoint(&a, &b);
            let mut left = false;
            let mut right = false;
            grid.near(bounds(&[&m], cell), &mut near);
            for &index in &near {
                match cover_of(&triangles[index], &a, &b, &m) {
                    Cover::Both => {
                        left = true;
                        right = true;
                    }
                    Cover::Left => left = true,
                    Cover::Right => right = true,
                    Cover::None => {}
                }
                if left && right {
                    break;
                }
            }
            if left != right {
                edges.push(if left {
                    Directed {
                        from: a,
                        to: b,
                        used: false,
                    }
                } else {
                    Directed {
                        from: b,
                        to: a,
                        used: false,
                    }
                });
            }
        }
    }
    edges
}

fn half_turn_from(origin: &Point, reference: &Point, p: &Point) -> i32 {
    let side = orient(origin, reference, p);
    if side < 0 {
        0
    } else if side > 0 {
        1
    } else {
        i32::from(compare_along(origin, reference, origin, p) < 0)
    }
}

fn turns_before(origin: &Point, reference: &Point, p: &Point, q: &Point) -> bool {
    let ph = half_turn_from(origin, reference, p);
    let qh = half_turn_from(origin, reference, q);
    if ph != qh {
        ph < qh
    } else {
        orient(origin, p, q) < 0
    }
}

fn chain_rings(mut edges: Vec<Directed>) -> Result<Vec<Vec<Point>>, String> {
    let mut outgoing: HashMap<Point, Vec<usize>> = HashMap::new();
    for (index, edge) in edges.iter().enumerate() {
        outgoing.entry(edge.from.clone()).or_default().push(index);
    }
    let mut rings = Vec::new();
    for start in 0..edges.len() {
        if edges[start].used {
            continue;
        }
        let mut ring = Vec::new();
        let mut edge = start;
        loop {
            edges[edge].used = true;
            ring.push(edges[edge].from.clone());
            if same_spot(&edges[edge].to, &edges[start].from) {
                break;
            }
            let corner = &edges[edge].to;
            let back = &edges[edge].from;
            let mut best: Option<usize> = None;
            if let Some(candidates) = outgoing.get(corner) {
                for &next in candidates {
                    if !edges[next].used
                        && best.is_none_or(|best| {
                            turns_before(corner, back, &edges[next].to, &edges[best].to)
                        })
                    {
                        best = Some(next);
                    }
                }
            }
            edge = best.ok_or_else(|| "the plan outline's boundary does not close".to_string())?;
        }
        rings.push(ring);
    }
    Ok(rings)
}

fn without_straight_vertices(mut points: Vec<Point>) -> Vec<Point> {
    let mut i = 0;
    while points.len() > 3 && i < points.len() {
        let n = points.len();
        if orient(&points[(i + n - 1) % n], &points[i], &points[(i + 1) % n]) == 0 {
            points.remove(i);
            i = 0;
        } else {
            i += 1;
        }
    }
    points
}

fn nearest_unit(numerator: &BigInt, denominator: &BigInt) -> BigInt {
    let twice = BigInt::from(2) * numerator;
    let twice = if numerator.sign() == Sign::Minus {
        twice - denominator
    } else {
        twice + denominator
    };
    twice / (BigInt::from(2) * denominator)
}

fn residual_ldu(numerator: &BigInt, denominator: &BigInt, unit: &BigInt, scale: f64) -> f64 {
    (float(&(numerator - unit * denominator)) / float(denominator)).abs() / scale
}

fn signed_area(ring: &[[f64; 2]]) -> f64 {
    let mut twice = 0.0;
    for (i, &[ax, az]) in ring.iter().enumerate() {
        let [bx, bz] = ring[(i + 1) % ring.len()];
        twice += ax * bz - bx * az;
    }
    twice / 2.0
}

fn is_spike_tip(previous: [f64; 2], tip: [f64; 2], next: [f64; 2]) -> bool {
    let integer = |v: f64| BigInt::from(v as i64);
    let in_x = integer(tip[0]) - integer(previous[0]);
    let in_z = integer(tip[1]) - integer(previous[1]);
    let out_x = integer(next[0]) - integer(tip[0]);
    let out_z = integer(next[1]) - integer(tip[1]);
    &in_x * &out_z == &in_z * &out_x && in_x * out_x + in_z * out_z < BigInt::zero()
}

fn without_degenerate_points(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    let mut index = 0;
    while points.len() >= 3 && index < points.len() {
        let n = points.len();
        let previous = points[(index + n - 1) % n];
        let point = points[index];
        let next = points[(index + 1) % n];
        if previous == point || is_spike_tip(previous, point, next) {
            points.remove(index);
            index = 0;
        } else {
            index += 1;
        }
    }
    points
}

pub fn union_projection(
    polygons: &[Vec<[f64; 2]>],
    units_per_ldu: f64,
) -> Result<ProjectedOutline, String> {
    let mut rounded_ldu = 0.0_f64;
    let mut vertices: HashMap<(i64, i64), Point> = HashMap::new();
    let mut triangles: Vec<Triangle> = Vec::new();
    let mut units = |coordinate: f64| -> Result<i64, String> {
        let scaled = round(coordinate * units_per_ldu);
        if !scaled.is_finite() || scaled.abs() >= MAX_UNITS {
            return Err(format!(
                "plan coordinate {} LDU is out of the outline's range",
                coordinate_text(coordinate)
            ));
        }
        rounded_ldu = rounded_ldu.max((coordinate - scaled / units_per_ldu).abs());
        Ok(scaled as i64)
    };
    for polygon in polygons {
        let mut plan = Vec::with_capacity(polygon.len());
        for &[x, z] in polygon {
            let x = units(x)?;
            let z = units(-z)?;
            plan.push(
                vertices
                    .entry((x, z))
                    .or_insert_with(|| whole(x, z))
                    .clone(),
            );
        }
        for i in 1..plan.len().saturating_sub(1) {
            let (a, b, c) = (&plan[0], &plan[i], &plan[i + 1]);
            match orient(a, b, c) {
                1 => triangles.push([a.clone(), b.clone(), c.clone()]),
                -1 => triangles.push([a.clone(), c.clone(), b.clone()]),
                _ => {}
            }
        }
    }
    let cell = 20.0 * units_per_ldu;
    let mut segments = unique_segments(&triangles);
    split_all(&mut segments, cell);
    let mut rings = Vec::new();
    for ring in chain_rings(boundary_edges(&triangles, &segments, cell))? {
        let rounded: Vec<[f64; 2]> = without_straight_vertices(ring)
            .iter()
            .map(|p| {
                let x = nearest_unit(&p.x, &p.d);
                let z = nearest_unit(&p.z, &p.d);
                rounded_ldu = rounded_ldu
                    .max(residual_ldu(&p.x, &p.d, &x, units_per_ldu))
                    .max(residual_ldu(&p.z, &p.d, &z, units_per_ldu));
                [float(&x), float(&z)]
            })
            .collect();
        let cleaned = without_degenerate_points(rounded);
        if cleaned.len() >= 3 {
            rings.push(cleaned);
        }
    }
    rings.sort_by(|a, b| {
        signed_area(b)
            .abs()
            .partial_cmp(&signed_area(a).abs())
            .unwrap_or(Ordering::Equal)
    });
    Ok(ProjectedOutline {
        rings,
        rounded_ldu: round(rounded_ldu * REPORTED_LDU_STEPS) / REPORTED_LDU_STEPS,
    })
}
