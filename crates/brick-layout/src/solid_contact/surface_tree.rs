use std::f64::consts::PI;

use brick_math::trig::atan2;
use brick_math::vec3::{cross, dot, norm, sub};

use super::{
    around, centroid, js_max, js_min, nearest_hit, posed_box_bounds, triangle_bounds, Bounds,
    Matrix, Point, Triangle, AXES, MAX, NOWHERE,
};

const LEAF_TRIANGLES: usize = 4;
const FAR_IN_RADII: f64 = 2.0;

struct Facet {
    index: usize,
    bounds: Bounds,
    triangle: Triangle,
    area: Option<Point>,
}

struct Patch {
    bounds: Bounds,
    centre: Point,
    reach: f64,
    area: Point,
    from: usize,
    to: usize,
    after: usize,
}

pub(super) struct SurfaceTree {
    facets: Vec<Facet>,
    patches: Vec<Patch>,
}

impl SurfaceTree {
    pub(super) fn new(triangles: &[Triangle], body_triangles: usize) -> Self {
        let facet = |(t, triangle): (usize, &Triangle)| Facet {
            index: t,
            bounds: triangle_bounds(triangle),
            triangle: *triangle,
            area: (t < body_triangles).then(|| area_of(triangle)),
        };
        let mut tree = Self {
            facets: triangles.iter().enumerate().map(facet).collect(),
            patches: Vec::new(),
        };
        tree.split(0, triangles.len());
        tree
    }

    fn split(&mut self, from: usize, to: usize) {
        let own = &mut self.facets[from..to];
        let mut bounds = NOWHERE;
        let mut centre = [0.0; AXES];
        let mut area = [0.0; AXES];
        let mut size = 0.0;
        for facet in own.iter() {
            bounds = around(&bounds, &facet.bounds);
            let Some(part) = facet.area else {
                continue;
            };
            let middle = centroid(&facet.triangle);
            let part_size = norm(part);
            size += part_size;
            for axis in 0..AXES {
                area[axis] += part[axis];
                centre[axis] += middle[axis] * part_size;
            }
        }
        if size > 0.0 {
            centre = centre.map(|sum| sum / size);
        }
        let mut reach = 0.0;
        for facet in own.iter().filter(|facet| facet.area.is_some()) {
            for corner in facet.triangle.as_chunks::<AXES>().0 {
                reach = js_max(reach, norm(sub(*corner, centre)));
            }
        }
        let at = self.patches.len();
        self.patches.push(Patch {
            bounds,
            centre,
            reach,
            area,
            from,
            to,
            after: at + 1,
        });
        if own.len() <= LEAF_TRIANGLES {
            return;
        }
        let axis = widest(&bounds);
        let half = own.len() / 2;
        own.select_nth_unstable_by(half, |a, b| {
            let [a, b] = [a, b].map(|facet| facet.bounds[axis] + facet.bounds[MAX + axis]);
            a.total_cmp(&b)
        });
        self.split(from, from + half);
        self.split(from + half, to);
        self.patches[at].after = self.patches.len();
    }

    pub(super) fn gap(&self, other: &Self, to_self: &Matrix, reach: f64) -> f64 {
        let mut nearest = reach;
        let mut open = vec![(0, 0)];
        while let Some((i, j)) = open.pop() {
            let (a, b) = (&self.patches[i], &other.patches[j]);
            let b_bounds = posed_box_bounds(to_self, &b.bounds);
            if apart(&a.bounds, &b_bounds) >= nearest {
                continue;
            }
            let (a_leaf, b_leaf) = (a.after == i + 1, b.after == j + 1);
            if a_leaf && b_leaf {
                for facet in &other.facets[b.from..b.to] {
                    let posed = posed_box_bounds(to_self, &facet.bounds);
                    for own in &self.facets[a.from..a.to] {
                        nearest = js_min(nearest, apart(&own.bounds, &posed));
                    }
                }
                if nearest <= 0.0 {
                    return 0.0;
                }
            } else if b_leaf || (!a_leaf && width(&a.bounds) > width(&b_bounds)) {
                open.push((i + 1, j));
                open.push((self.patches[i + 1].after, j));
            } else {
                open.push((i, j + 1));
                open.push((i, other.patches[j + 1].after));
            }
        }
        nearest
    }

    pub(super) fn nearest_along(
        &self,
        skip: usize,
        p: Point,
        d: Point,
        slack: f64,
        mut nearest: f64,
    ) -> f64 {
        let mut at = 0;
        while let Some(patch) = self.patches.get(at) {
            if passes_by(&patch.bounds, slack, p, d, nearest) {
                at = patch.after;
                continue;
            }
            at += 1;
            if patch.after == at {
                let own = self.facets[patch.from..patch.to].iter();
                let own = own.map(|facet| (facet.index, &facet.triangle));
                nearest = nearest_hit(own, skip, nearest, p, d);
            }
        }
        nearest
    }

    pub(super) fn surrounds(&self, p: Point) -> bool {
        let mut near = Turn::NONE;
        let mut far = 0.0;
        let mut at = 0;
        while let Some(patch) = self.patches.get(at) {
            let away = sub(patch.centre, p);
            let distance = norm(away);
            if distance > patch.reach * FAR_IN_RADII {
                far += dot(patch.area, away) / (distance * distance * distance);
                at = patch.after;
                continue;
            }
            at += 1;
            if patch.after == at {
                let own = &self.facets[patch.from..patch.to];
                for facet in own.iter().filter(|facet| facet.area.is_some()) {
                    near.add(&facet.triangle, p);
                }
            }
        }
        (near.half_angle() + far / 2.0).abs() > PI
    }
}

struct Turn {
    heading: [f64; 2],
    turns: f64,
}

impl Turn {
    const NONE: Self = Self {
        heading: [1.0, 0.0],
        turns: 0.0,
    };

    fn add(&mut self, triangle: &Triangle, p: Point) {
        let [ax, ay, az, bx, by, bz, cx, cy, cz] = *triangle;
        let [a, b, c] = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]].map(|corner| sub(corner, p));
        let (la, lb, lc) = (norm(a), norm(b), norm(c));
        let sine = dot(a, cross(b, c));
        let cosine = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
        let [x, y] = self.heading;
        let turned = [x * cosine - y * sine, x * sine + y * cosine];
        let ahead = y > 0.0 || (y == 0.0 && x < 0.0);
        if sine > 0.0 && ahead && turned[1] < 0.0 {
            self.turns += 1.0;
        } else if sine < 0.0 && y < 0.0 && turned[1] >= 0.0 {
            self.turns -= 1.0;
        }
        let longer = js_max(turned[0].abs(), turned[1].abs());
        if longer > 0.0 {
            self.heading = turned.map(|part| part / longer);
        }
    }

    fn half_angle(&self) -> f64 {
        self.turns * 2.0 * PI + atan2(self.heading[1], self.heading[0])
    }
}

fn passes_by(bounds: &Bounds, slack: f64, p: Point, d: Point, farthest: f64) -> bool {
    let (mut near, mut far) = (0.0, farthest);
    for axis in 0..AXES {
        let a = (bounds[axis] - slack - p[axis]) / d[axis];
        let b = (bounds[MAX + axis] + slack - p[axis]) / d[axis];
        near = js_max(near, js_min(a, b));
        far = js_min(far, js_max(a, b));
    }
    near > far
}

fn area_of(triangle: &Triangle) -> Point {
    let [ax, ay, az, bx, by, bz, cx, cy, cz] = *triangle;
    let from = [ax, ay, az];
    cross(sub([bx, by, bz], from), sub([cx, cy, cz], from)).map(|part| part / 2.0)
}

fn widest(bounds: &Bounds) -> usize {
    let mut widest = 0;
    for axis in 1..AXES {
        if bounds[MAX + axis] - bounds[axis] > bounds[MAX + widest] - bounds[widest] {
            widest = axis;
        }
    }
    widest
}

fn width(bounds: &Bounds) -> f64 {
    let axis = widest(bounds);
    bounds[MAX + axis] - bounds[axis]
}

fn apart(a: &Bounds, b: &Bounds) -> f64 {
    norm([0, 1, 2].map(|axis| {
        let past = js_max(b[axis] - a[MAX + axis], a[axis] - b[MAX + axis]);
        js_max(past, 0.0)
    }))
}
