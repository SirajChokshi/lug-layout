use std::cmp::Ordering;

use brick_math::exact::{Decimal, ExactRational};

use crate::slanted::{Rigid, Turn, Vector, UNTURNED};

const AXES: usize = 3;

pub type Rational = ExactRational;
pub type RationalVector = [Rational; AXES];

pub fn printed(value: f64) -> Rational {
    let text = format!("{value}");
    Decimal::parse(&text)
        .map(|decimal| Rational::from_exact(&decimal.exact()))
        .unwrap_or_else(|| Rational::integer(0))
}

pub fn printed_vector(v: Vector) -> RationalVector {
    v.map(printed)
}

fn zero() -> Rational {
    Rational::integer(0)
}

fn one() -> Rational {
    Rational::integer(1)
}

fn is_zero(v: &Rational) -> bool {
    v.sign() == Ordering::Equal
}

pub fn dot(a: &RationalVector, b: &RationalVector) -> Rational {
    a[0].mul(&b[0]).add(&a[1].mul(&b[1])).add(&a[2].mul(&b[2]))
}

pub fn cross(a: &RationalVector, b: &RationalVector) -> RationalVector {
    [
        a[1].mul(&b[2]).sub(&a[2].mul(&b[1])),
        a[2].mul(&b[0]).sub(&a[0].mul(&b[2])),
        a[0].mul(&b[1]).sub(&a[1].mul(&b[0])),
    ]
}

pub fn sub(a: &RationalVector, b: &RationalVector) -> RationalVector {
    [a[0].sub(&b[0]), a[1].sub(&b[1]), a[2].sub(&b[2])]
}

pub fn neg(a: &RationalVector) -> RationalVector {
    [a[0].neg(), a[1].neg(), a[2].neg()]
}

pub fn scale(a: &RationalVector, k: &Rational) -> RationalVector {
    [a[0].mul(k), a[1].mul(k), a[2].mul(k)]
}

pub fn add(a: &RationalVector, b: &RationalVector) -> RationalVector {
    [a[0].add(&b[0]), a[1].add(&b[1]), a[2].add(&b[2])]
}

pub fn to_vector(a: &RationalVector) -> Vector {
    [a[0].to_f64(), a[1].to_f64(), a[2].to_f64()]
}

#[derive(Clone, Debug)]
struct Quad {
    a: Rational,
    b: Rational,
}

impl Quad {
    fn rational(a: Rational) -> Quad {
        Quad { a, b: zero() }
    }

    fn add(&self, o: &Quad) -> Quad {
        Quad {
            a: self.a.add(&o.a),
            b: self.b.add(&o.b),
        }
    }

    fn sub(&self, o: &Quad) -> Quad {
        Quad {
            a: self.a.sub(&o.a),
            b: self.b.sub(&o.b),
        }
    }

    fn mul(&self, o: &Quad, d: &Rational) -> Quad {
        Quad {
            a: self.a.mul(&o.a).add(&self.b.mul(&o.b).mul(d)),
            b: self.a.mul(&o.b).add(&self.b.mul(&o.a)),
        }
    }

    fn div(&self, o: &Quad, d: &Rational) -> Quad {
        let norm = o.a.mul(&o.a).sub(&o.b.mul(&o.b).mul(d));
        let conjugate = Quad {
            a: o.a.clone(),
            b: o.b.neg(),
        };
        let product = self.mul(&conjugate, d);
        Quad {
            a: product.a.div(&norm).unwrap_or_else(zero),
            b: product.b.div(&norm).unwrap_or_else(zero),
        }
    }

    fn to_f64(&self, d: &Rational) -> f64 {
        self.a.to_f64() + self.b.to_f64() * d.to_f64().sqrt()
    }
}

fn parallel(u: &RationalVector, v: &RationalVector) -> bool {
    cross(u, v).iter().all(is_zero)
}

fn half_turn(axis: &RationalVector) -> Turn {
    let length = dot(axis, axis);
    let two = Rational::integer(2);
    let mut turn = UNTURNED;
    for (r, row) in turn.iter_mut().enumerate() {
        for (c, cell) in row.iter_mut().enumerate() {
            let mut value = two
                .mul(&axis[r])
                .mul(&axis[c])
                .div(&length)
                .unwrap_or_else(zero);
            if r == c {
                value = value.sub(&one());
            }
            *cell = value.to_f64();
        }
    }
    turn
}

fn held_perpendicular(u: &RationalVector) -> RationalVector {
    let basis = [
        [one(), zero(), zero()],
        [zero(), one(), zero()],
        [zero(), zero(), one()],
    ];
    let mut best: Option<(Rational, RationalVector)> = None;
    for e in &basis {
        let p = cross(u, e);
        let length = dot(&p, &p);
        if is_zero(&length) {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|(longest, _)| length.compare(longest) == Ordering::Greater)
        {
            best = Some((length, p));
        }
    }
    best.map(|(_, p)| p).unwrap_or_else(|| basis[0].clone())
}

pub fn aligning(from: &RationalVector, to: &RationalVector) -> Turn {
    let c = dot(from, to);
    if parallel(from, to) {
        if c.sign() != Ordering::Less {
            return UNTURNED;
        }
        return half_turn(&held_perpendicular(from));
    }
    let d = dot(from, from).mul(&dot(to, to));
    let n = cross(from, to);
    let w = Quad { a: c, b: one() };
    let [x, y, z] = n.map(Quad::rational);
    let sq = |q: &Quad| q.mul(q, &d);
    let norm = sq(&w).add(&sq(&x)).add(&sq(&y)).add(&sq(&z));
    let two = Quad::rational(Rational::integer(2));
    let entry = |q: Quad| q.div(&norm, &d).to_f64(&d);
    [
        [
            entry(sq(&w).add(&sq(&x)).sub(&sq(&y)).sub(&sq(&z))),
            entry(two.mul(&x.mul(&y, &d).sub(&w.mul(&z, &d)), &d)),
            entry(two.mul(&x.mul(&z, &d).add(&w.mul(&y, &d)), &d)),
        ],
        [
            entry(two.mul(&x.mul(&y, &d).add(&w.mul(&z, &d)), &d)),
            entry(sq(&w).sub(&sq(&x)).add(&sq(&y)).sub(&sq(&z))),
            entry(two.mul(&y.mul(&z, &d).sub(&w.mul(&x, &d)), &d)),
        ],
        [
            entry(two.mul(&x.mul(&z, &d).sub(&w.mul(&y, &d)), &d)),
            entry(two.mul(&y.mul(&z, &d).add(&w.mul(&x, &d)), &d)),
            entry(sq(&w).sub(&sq(&x)).sub(&sq(&y)).add(&sq(&z))),
        ],
    ]
}

fn lattice_column(axis: &RationalVector) -> Option<(usize, bool)> {
    let mut found = None;
    for (k, v) in axis.iter().enumerate() {
        if is_zero(v) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some((k, v.sign() == Ordering::Less));
    }
    found
}

fn pin_image(turn: &mut Turn, held_axis: &RationalVector, target_axis: &RationalVector) {
    let Some((column, reversed)) = lattice_column(held_axis) else {
        return;
    };
    let length = dot(target_axis, target_axis);
    let image = match rational_root(&length) {
        Some(root) => to_vector(&scale(target_axis, &one().div(&root).unwrap_or_else(one))),
        None => {
            let f = to_vector(target_axis);
            let l = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
            if l == 1.0 {
                f
            } else {
                return;
            }
        }
    };
    let image = if reversed { image.map(|v| -v) } else { image };
    for r in 0..AXES {
        turn[r][column] = image[r];
    }
}

pub fn seat(
    held_origin: &RationalVector,
    held_axis: &RationalVector,
    placed_origin: &RationalVector,
    placed_axis: &RationalVector,
    offset: &Rational,
) -> Rigid {
    let target_axis = neg(placed_axis);
    let mut turn = aligning(held_axis, &target_axis);
    pin_image(&mut turn, held_axis, &target_axis);
    let unit_placed = unit(placed_axis);
    let target = add(placed_origin, &scale(&unit_placed, offset));
    let moved = apply(&turn, held_origin);
    let t = to_vector(&target);
    Rigid {
        turn,
        shift: [t[0] - moved[0], t[1] - moved[1], t[2] - moved[2]],
    }
}

fn unit(v: &RationalVector) -> RationalVector {
    let length = dot(v, v);
    if let Some(root) = rational_root(&length) {
        return scale(v, &one().div(&root).unwrap_or_else(one));
    }
    let f = to_vector(v);
    let l = (f[0] * f[0] + f[1] * f[1] + f[2] * f[2]).sqrt();
    [
        Rational::from_exact(&brick_math::exact::Exact::from_f64(f[0] / l)),
        Rational::from_exact(&brick_math::exact::Exact::from_f64(f[1] / l)),
        Rational::from_exact(&brick_math::exact::Exact::from_f64(f[2] / l)),
    ]
}

fn rational_root(v: &Rational) -> Option<Rational> {
    let n = v.numerator().clone();
    let d = v.denominator().clone();
    let rn = n.sqrt();
    let rd = d.sqrt();
    if &rn * &rn == n && &rd * &rd == d {
        Rational::new(rn, rd)
    } else {
        None
    }
}

fn apply(turn: &Turn, v: &RationalVector) -> Vector {
    let f = to_vector(v);
    [
        turn[0][0] * f[0] + turn[0][1] * f[1] + turn[0][2] * f[2],
        turn[1][0] * f[0] + turn[1][1] * f[1] + turn[1][2] * f[2],
        turn[2][0] * f[0] + turn[2][1] * f[1] + turn[2][2] * f[2],
    ]
}

pub fn composed_origin(matrix: &[f64; 12], v: &RationalVector, shift: bool) -> RationalVector {
    let m = matrix.map(printed);
    [0, 1, 2].map(|r| {
        let linear = m[r * 4]
            .mul(&v[0])
            .add(&m[r * 4 + 1].mul(&v[1]))
            .add(&m[r * 4 + 2].mul(&v[2]));
        if shift {
            linear.add(&m[r * 4 + 3])
        } else {
            linear
        }
    })
}

pub fn lattice_axis(axis: &RationalVector) -> bool {
    axis.iter().filter(|v| !is_zero(v)).count() == 1
}

pub fn opposed(a: &RationalVector, b: &RationalVector) -> bool {
    parallel(a, b) && dot(a, b).sign() == Ordering::Less
}
