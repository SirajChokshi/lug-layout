use core::cmp::Ordering;

use brick_math::exact::Exact;

use crate::surface::{cos_of, sin_of};

pub type Point = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub min_x: f64,
    pub min_z: f64,
    pub max_x: f64,
    pub max_z: f64,
}

impl Rect {
    pub fn overlaps(self, other: Self) -> bool {
        self.min_x < other.max_x
            && other.min_x < self.max_x
            && self.min_z < other.max_z
            && other.min_z < self.max_z
    }

    fn meets(self, other: Self) -> bool {
        self.min_x <= other.max_x
            && other.min_x <= self.max_x
            && self.min_z <= other.max_z
            && other.min_z <= self.max_z
    }

    pub fn shifted(self, x: f64, z: f64) -> Self {
        Self {
            min_x: self.min_x + x,
            min_z: self.min_z + z,
            max_x: self.max_x + x,
            max_z: self.max_z + z,
        }
    }

    pub fn turned(self, rot: usize) -> Self {
        let a = turn(rot, [self.min_x, self.min_z]);
        let b = turn(rot, [self.max_x, self.max_z]);
        Self {
            min_x: a[0].min(b[0]),
            min_z: a[1].min(b[1]),
            max_x: a[0].max(b[0]),
            max_z: a[1].max(b[1]),
        }
    }

    pub fn outline(self) -> Outline {
        Outline::new(vec![vec![
            [self.min_x, self.min_z],
            [self.max_x, self.min_z],
            [self.max_x, self.max_z],
            [self.min_x, self.max_z],
        ]])
    }
}

const LATTICE_PER_LDU: f64 = 1_000_000.0;

pub fn turn(rot: usize, p: Point) -> Point {
    let rot = (rot % 4) as u8;
    let whole = |v: f64| v.fract() == 0.0 && v.abs() < f64::from(1u32 << 31);
    if whole(p[0]) && whole(p[1]) {
        let (x, z) = super::rotate(rot, p[0] as i64, p[1] as i64);
        return [x as f64, z as f64];
    }
    let cos = cos_of(rot) as f64;
    let sin = sin_of(rot) as f64;
    [cos * p[0] + sin * p[1], -sin * p[0] + cos * p[1]]
}

type Lattice = [i64; 2];

#[derive(Clone, Debug)]
struct Edge {
    a: Lattice,
    b: Lattice,
    bounds: Rect,
}

#[derive(Clone, Debug)]
pub struct Outline {
    rings: Vec<Vec<Point>>,
    lattice: Vec<Edge>,
    pub bounds: Rect,
}

#[derive(Clone)]
struct Cut {
    n: Exact,
    d: Exact,
}

impl Cut {
    fn new(n: Exact, d: Exact) -> Self {
        if d.sign() == Ordering::Less {
            Self {
                n: n.neg(),
                d: d.neg(),
            }
        } else {
            Self { n, d }
        }
    }

    fn compare(&self, other: &Self) -> Ordering {
        self.n.mul(&other.d).compare(&other.n.mul(&self.d))
    }

    fn inside(&self) -> bool {
        self.n.sign() == Ordering::Greater && self.n.compare(&self.d) == Ordering::Less
    }
}

struct Sample {
    x: Exact,
    z: Exact,
    w: Exact,
}

fn e(v: i64) -> Exact {
    Exact::integer(v)
}

fn sub(a: &Exact, b: &Exact) -> Exact {
    a.sub(b)
}

fn delta(a: Lattice, b: Lattice) -> [Exact; 2] {
    [e(b[0]).sub(&e(a[0])), e(b[1]).sub(&e(a[1]))]
}

fn cross(a: &[Exact; 2], b: &[Exact; 2]) -> Exact {
    a[0].mul(&b[1]).sub(&a[1].mul(&b[0]))
}

fn orient(a: Lattice, b: Lattice, c: Lattice) -> Exact {
    cross(&delta(a, b), &delta(a, c))
}

fn infinitesimal(base: &Exact, change: &Exact) -> Ordering {
    match base.sign() {
        Ordering::Equal => change.sign(),
        sign => sign,
    }
}

impl Sample {
    fn relative(&self, p: Lattice) -> [Exact; 2] {
        [
            sub(&self.x, &e(p[0]).mul(&self.w)),
            sub(&self.z, &e(p[1]).mul(&self.w)),
        ]
    }
}

impl Outline {
    pub fn new(rings: Vec<Vec<Point>>) -> Self {
        let mut bounds = Rect {
            min_x: f64::INFINITY,
            min_z: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            max_z: f64::NEG_INFINITY,
        };
        for p in rings.iter().flatten() {
            bounds.min_x = bounds.min_x.min(p[0]);
            bounds.min_z = bounds.min_z.min(p[1]);
            bounds.max_x = bounds.max_x.max(p[0]);
            bounds.max_z = bounds.max_z.max(p[1]);
        }
        let to_lattice = |p: Point| -> Lattice {
            [
                (p[0] * LATTICE_PER_LDU).round() as i64,
                (p[1] * LATTICE_PER_LDU).round() as i64,
            ]
        };
        let mut lattice = Vec::new();
        for ring in &rings {
            for (a, b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
                let (la, lb) = (to_lattice(*a), to_lattice(*b));
                if la != lb {
                    lattice.push(Edge {
                        a: la,
                        b: lb,
                        bounds: Rect {
                            min_x: a[0].min(b[0]),
                            min_z: a[1].min(b[1]),
                            max_x: a[0].max(b[0]),
                            max_z: a[1].max(b[1]),
                        },
                    });
                }
            }
        }
        Self {
            rings,
            lattice,
            bounds,
        }
    }

    pub fn placed(&self, x: f64, z: f64, rot: usize) -> Self {
        Self::new(
            self.rings
                .iter()
                .map(|ring| {
                    ring.iter()
                        .map(|p| {
                            let q = turn(rot, *p);
                            [q[0] + x, q[1] + z]
                        })
                        .collect()
                })
                .collect(),
        )
    }

    pub fn edges(&self) -> impl Iterator<Item = (Point, Point)> + '_ {
        self.rings.iter().flat_map(|ring| {
            ring.iter()
                .zip(ring.iter().cycle().skip(1))
                .filter(|(a, b)| a != b)
                .map(|(a, b)| (*a, *b))
        })
    }

    fn on_boundary(&self, p: &Sample) -> bool {
        self.lattice.iter().any(|edge| {
            let r = p.relative(edge.a);
            let d = delta(edge.a, edge.b);
            if !cross(&d, &r).is_zero() {
                return false;
            }
            let q = p.relative(edge.b);
            (0..2).all(|axis| {
                r[axis].sign() == Ordering::Equal
                    || q[axis].sign() == Ordering::Equal
                    || r[axis].sign() != q[axis].sign()
            })
        })
    }

    fn contains(&self, p: &Sample, offset: &[Exact; 2]) -> bool {
        let mut inside = false;
        for edge in &self.lattice {
            let a = p.relative(edge.a);
            let b = p.relative(edge.b);
            let az = infinitesimal(&a[1].neg(), &offset[1].neg());
            let bz = infinitesimal(&b[1].neg(), &offset[1].neg());
            if (az == Ordering::Greater) != (bz == Ordering::Greater) {
                let d = delta(edge.a, edge.b);
                let base = a[0].mul(&d[1]).sub(&a[1].mul(&d[0]));
                let change = offset[0].mul(&d[1]).sub(&offset[1].mul(&d[0]));
                let side = infinitesimal(&base, &change);
                let left = if d[1].sign() == Ordering::Greater {
                    side == Ordering::Less
                } else {
                    side == Ordering::Greater
                };
                if left {
                    inside = !inside;
                }
            }
        }
        inside
    }

    fn enters(&self, other: &Self) -> bool {
        let zero = || [Exact::zero(), Exact::zero()];
        for edge in &self.lattice {
            if !edge.bounds.meets(other.bounds) {
                continue;
            }
            let (a, b) = (edge.a, edge.b);
            let r = delta(a, b);
            let mut cuts = vec![Cut::new(e(0), e(1)), Cut::new(e(1), e(1))];
            for other_edge in &other.lattice {
                if !edge.bounds.meets(other_edge.bounds) {
                    continue;
                }
                let (c, d) = (other_edge.a, other_edge.b);
                let s = delta(c, d);
                let denominator = cross(&r, &s);
                if denominator.is_zero() {
                    if orient(a, b, c).is_zero() {
                        let axis = usize::from(a[0] == b[0]);
                        for p in [c, d] {
                            let cut =
                                Cut::new(e(p[axis]).sub(&e(a[axis])), e(b[axis]).sub(&e(a[axis])));
                            if cut.inside() {
                                cuts.push(cut);
                            }
                        }
                    }
                } else {
                    let ac = delta(a, c);
                    let cut = Cut::new(cross(&ac, &s), denominator.clone());
                    let along_other = Cut::new(cross(&ac, &r), denominator);
                    let touches = along_other.n.sign() != Ordering::Less
                        && along_other.n.compare(&along_other.d) != Ordering::Greater;
                    if touches && cut.inside() {
                        cuts.push(cut);
                    }
                }
            }
            cuts.sort_by(Cut::compare);
            for pair in cuts.windows(2) {
                let (l, h) = (&pair[0], &pair[1]);
                if l.compare(h) == Ordering::Equal {
                    continue;
                }
                let denominator = l.d.mul(&h.d);
                let numerator = l.n.mul(&h.d).add(&h.n.mul(&l.d));
                let w = denominator.add(&denominator);
                let p = Sample {
                    x: e(a[0]).mul(&w).add(&r[0].mul(&numerator)),
                    z: e(a[1]).mul(&w).add(&r[1].mul(&numerator)),
                    w,
                };
                if other.on_boundary(&p) {
                    let normal = [r[1].neg(), r[0].clone()];
                    let opposite = [normal[0].neg(), normal[1].neg()];
                    for side in [normal, opposite] {
                        if self.contains(&p, &side) && other.contains(&p, &side) {
                            return true;
                        }
                    }
                } else if other.contains(&p, &zero()) {
                    return true;
                }
            }
        }
        false
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        if !self.bounds.overlaps(other.bounds) {
            return false;
        }
        self.enters(other) || other.enters(self)
    }
}
