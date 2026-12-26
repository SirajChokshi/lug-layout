use std::cmp::Ordering;

pub fn offset(p: [f64; 2], centre: [f64; 2]) -> [f64; 2] {
    [p[0] - centre[0], p[1] - centre[1]]
}

const ON_THE_CENTRE: f64 = -1.0;
const QUARTER_TURN: f64 = 1.0;

pub fn quarter_turns_from_x(v: [f64; 2]) -> f64 {
    let spread = v[0].abs() + v[1].abs();
    if spread == 0.0 {
        return ON_THE_CENTRE;
    }
    let toward_x = v[0] / spread;
    if v[1] >= 0.0 {
        QUARTER_TURN - toward_x
    } else {
        3.0 * QUARTER_TURN + toward_x
    }
}

pub fn by_angle(a: [f64; 2], b: [f64; 2]) -> Ordering {
    quarter_turns_from_x(a)
        .total_cmp(&quarter_turns_from_x(b))
        .then((a[0] * a[0] + a[1] * a[1]).total_cmp(&(b[0] * b[0] + b[1] * b[1])))
}

pub fn turn_cosine(a: [f64; 2], b: [f64; 2]) -> f64 {
    let lengths = (a[0] * a[0] + a[1] * a[1]).sqrt() * (b[0] * b[0] + b[1] * b[1]).sqrt();
    (a[0] * b[0] + a[1] * b[1]) / lengths
}

pub fn fitted_centre(points: &[[f64; 2]]) -> Option<[f64; 2]> {
    let n = points.len() as f64;
    let mean = points
        .iter()
        .fold([0.0; 2], |m, p| [m[0] + p[0] / n, m[1] + p[1] / n]);
    let (mut suu, mut suv, mut svv, mut su, mut sv) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for p in points {
        let (u, v) = (p[0] - mean[0], p[1] - mean[1]);
        suu += u * u;
        suv += u * v;
        svv += v * v;
        su += u * u * u + u * v * v;
        sv += v * v * v + v * u * u;
    }
    let det = suu * svv - suv * suv;
    (det != 0.0).then(|| {
        [
            mean[0] + (su * svv - sv * suv) / (2.0 * det),
            mean[1] + (sv * suu - su * suv) / (2.0 * det),
        ]
    })
}

pub struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    pub fn new(size: usize) -> Self {
        UnionFind {
            parent: (0..size).collect(),
        }
    }

    pub fn root(&mut self, mut i: usize) -> usize {
        while self.parent[i] != i {
            self.parent[i] = self.parent[self.parent[i]];
            i = self.parent[i];
        }
        i
    }

    pub fn join(&mut self, a: usize, b: usize) {
        let (ra, rb) = (self.root(a), self.root(b));
        if ra != rb {
            self.parent[ra.max(rb)] = ra.min(rb);
        }
    }
}

pub fn edge_key(a: u32, b: u32) -> u64 {
    (u64::from(a.min(b)) << 32) | u64::from(a.max(b))
}
