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

    pub fn meets(self, other: Self) -> bool {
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

pub fn turn(rot: usize, p: Point) -> Point {
    match rot % 4 {
        0 => p,
        1 => [p[1], -p[0]],
        2 => [-p[0], -p[1]],
        _ => [-p[1], p[0]],
    }
}

#[derive(Clone, Debug)]
pub struct Outline {
    pub rings: Vec<Vec<Point>>,
    pub bounds: Rect,
}

fn orient(a: Point, b: Point, c: Point) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn dot(a: Point, b: Point, c: Point, d: Point) -> f64 {
    (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])
}

fn edge_bounds(a: Point, b: Point) -> Rect {
    Rect {
        min_x: a[0].min(b[0]),
        min_z: a[1].min(b[1]),
        max_x: a[0].max(b[0]),
        max_z: a[1].max(b[1]),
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
        Self { rings, bounds }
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

    pub fn contains(&self, p: Point) -> bool {
        let mut inside = false;
        for (a, b) in self.edges() {
            if (a[1] > p[1]) != (b[1] > p[1]) {
                let x = a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
                if p[0] < x {
                    inside = !inside;
                }
            }
        }
        inside
    }

    fn on_boundary(&self, p: Point) -> bool {
        self.edges().any(|(a, b)| {
            orient(a, b, p) == 0.0
                && p[0] >= a[0].min(b[0])
                && p[0] <= a[0].max(b[0])
                && p[1] >= a[1].min(b[1])
                && p[1] <= a[1].max(b[1])
        })
    }

    fn enters(&self, other: &Self) -> bool {
        for (a, b) in self.edges() {
            let bounds = edge_bounds(a, b);
            if !bounds.meets(other.bounds) {
                continue;
            }
            let mut cuts = vec![0.0, 1.0];
            for (c, d) in other.edges() {
                if !bounds.meets(edge_bounds(c, d)) {
                    continue;
                }
                let o1 = orient(a, b, c);
                let o2 = orient(a, b, d);
                if o1 == 0.0 && o2 == 0.0 {
                    for p in [c, d] {
                        let t = dot(a, b, a, p) / dot(a, b, a, b);
                        if t > 0.0 && t < 1.0 {
                            cuts.push(t);
                        }
                    }
                } else if o1 != o2 {
                    let t = o1 / (o1 - o2);
                    if t > 0.0 && t < 1.0 {
                        cuts.push(t);
                    }
                }
            }
            cuts.sort_by(f64::total_cmp);
            for pair in cuts.windows(2) {
                let t = (pair[0] + pair[1]) * 0.5;
                let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                if other.contains(p) && !other.on_boundary(p) {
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
