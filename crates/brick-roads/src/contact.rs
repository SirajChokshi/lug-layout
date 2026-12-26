use brick_math::identify::IDENTIFY_ACCEPTED_LDU;

pub const PATCH_FLOATS: usize = 7;
const MAX_POINTS: usize = 24;

type Point = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoadPatch {
    pub origin: Point,
    pub u: Point,
    pub v: Point,
    pub top: f64,
}

#[derive(Clone, Copy)]
struct Polygon {
    points: [Point; MAX_POINTS],
    len: usize,
}

impl Polygon {
    fn push(&mut self, p: Point) {
        if self.len < MAX_POINTS {
            self.points[self.len] = p;
            self.len += 1;
        }
    }

    fn clip(&mut self, a: Point, b: Point, orientation: f64) {
        let (dx, dz) = (b[0] - a[0], b[1] - a[1]);
        let length = (dx * dx + dz * dz).sqrt();
        if length == 0.0 || self.len == 0 {
            return;
        }
        let distance = |p: Point| {
            orientation * (dx * (p[1] - a[1]) - dz * (p[0] - a[0])) / length + IDENTIFY_ACCEPTED_LDU
        };
        let mut out = Polygon {
            points: [[0.0; 2]; MAX_POINTS],
            len: 0,
        };
        let mut previous = self.points[self.len - 1];
        let mut previous_d = distance(previous);
        for &current in self.points.iter().take(self.len) {
            let current_d = distance(current);
            if (previous_d >= 0.0) != (current_d >= 0.0) {
                let t = previous_d / (previous_d - current_d);
                out.push([
                    previous[0] + t * (current[0] - previous[0]),
                    previous[1] + t * (current[1] - previous[1]),
                ]);
            }
            if current_d >= 0.0 {
                out.push(current);
            }
            previous = current;
            previous_d = current_d;
        }
        *self = out;
    }

    fn within(&mut self, patch: &RoadPatch) {
        let corners = patch.corners();
        let cross = patch.u[0] * patch.v[1] - patch.u[1] * patch.v[0];
        let orientation = if cross < 0.0 { -1.0 } else { 1.0 };
        for i in 0..4 {
            self.clip(corners[i], corners[(i + 1) % 4], orientation);
        }
    }
}

impl RoadPatch {
    pub fn decode(values: &[f64]) -> Option<Vec<RoadPatch>> {
        if !values.len().is_multiple_of(PATCH_FLOATS) || values.iter().any(|v| !v.is_finite()) {
            return None;
        }
        Some(
            values
                .as_chunks::<PATCH_FLOATS>()
                .0
                .iter()
                .map(|p| RoadPatch {
                    origin: [p[0], p[1]],
                    u: [p[2], p[3]],
                    v: [p[4], p[5]],
                    top: p[6],
                })
                .collect(),
        )
    }

    pub fn encode(&self) -> [f64; PATCH_FLOATS] {
        [
            self.origin[0],
            self.origin[1],
            self.u[0],
            self.u[1],
            self.v[0],
            self.v[1],
            self.top,
        ]
    }

    pub fn rectangle(min_x: f64, min_z: f64, max_x: f64, max_z: f64, top: f64) -> RoadPatch {
        RoadPatch {
            origin: [min_x, min_z],
            u: [max_x - min_x, 0.0],
            v: [0.0, max_z - min_z],
            top,
        }
    }

    fn corners(&self) -> [Point; 4] {
        let [x, z] = self.origin;
        [
            [x, z],
            [x + self.u[0], z + self.u[1]],
            [x + self.u[0] + self.v[0], z + self.u[1] + self.v[1]],
            [x + self.v[0], z + self.v[1]],
        ]
    }

    pub fn placed(&self, x: f64, z: f64, cos: f64, sin: f64, y: f64) -> RoadPatch {
        let vector = |p: Point| [cos * p[0] + sin * p[1], -sin * p[0] + cos * p[1]];
        let o = vector(self.origin);
        RoadPatch {
            origin: [x + o[0], z + o[1]],
            u: vector(self.u),
            v: vector(self.v),
            top: self.top + y,
        }
    }

    pub fn meets_region(&self, region: &RoadPatch) -> bool {
        if self.top != region.top {
            return false;
        }
        let a = self.corners();
        let b = region.corners();
        for axis in 0..2 {
            let min_a = a.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
            let max_a = a.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
            let min_b = b.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
            let max_b = b.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
            if max_a + IDENTIFY_ACCEPTED_LDU < min_b || max_b + IDENTIFY_ACCEPTED_LDU < min_a {
                return false;
            }
        }
        true
    }
}

pub fn contact(a: &RoadPatch, b: &RoadPatch, region: &RoadPatch) -> bool {
    if !a.meets_region(region) || !b.meets_region(region) || !a.meets_region(b) {
        return false;
    }
    let mut polygon = Polygon {
        points: [[0.0; 2]; MAX_POINTS],
        len: 0,
    };
    for p in a.corners() {
        polygon.push(p);
    }
    polygon.within(region);
    polygon.within(b);
    if polygon.len < 2 {
        return false;
    }
    let first = polygon.points[0];
    polygon.points[..polygon.len].iter().any(|p| {
        (p[0] - first[0]).abs() > 4.0 * IDENTIFY_ACCEPTED_LDU
            || (p[1] - first[1]).abs() > 4.0 * IDENTIFY_ACCEPTED_LDU
    })
}
