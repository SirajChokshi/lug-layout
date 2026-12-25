use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;

use brick_ldraw::flatten::Triangle;
use brick_math::affine::Vec3;
use brick_math::trig::{cos, sin};

const HEMISPHERE_RAYS: usize = 1024;
const HORIZON_RAYS: usize = 64;
const SIDE_OFFSET_LDU: f64 = 1e-3;
const HIT_EPSILON: f64 = 1e-9;
const GOLDEN_ANGLE: f64 = 2.399_963_229_728_653;
const SAMPLE_PULL_TO_CENTROID: f64 = 0.1;
const LEAF_TRIANGLES: usize = 4;
const TRIANGLES_PER_CLAIM: usize = 16;
const FREQUENT_BLOCKERS: usize = 64;

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    [0, 1, 2].map(|axis| a[axis] + (b[axis] - a[axis]) * t)
}

fn upward_directions() -> Vec<Vec3> {
    let hemisphere = (0..HEMISPHERE_RAYS).map(|i| {
        let y = (i as f64 + 0.5) / HEMISPHERE_RAYS as f64;
        let radius = (1.0 - y * y).sqrt();
        let angle = GOLDEN_ANGLE * i as f64;
        [radius * cos(angle), y, radius * sin(angle)]
    });
    let horizon = (0..HORIZON_RAYS).map(|i| {
        let angle = std::f64::consts::TAU * i as f64 / HORIZON_RAYS as f64;
        [cos(angle), 0.0, sin(angle)]
    });
    hemisphere.chain(horizon).collect()
}

fn directions() -> Vec<Direction> {
    upward_directions()
        .into_iter()
        .map(|along| Direction {
            along,
            inverse: along.map(|v| 1.0 / v),
        })
        .collect()
}

fn sample_points(points: &[Vec3; 3]) -> [Vec3; 7] {
    let [a, b, c] = *points;
    let centroid = [0, 1, 2].map(|axis| (a[axis] + b[axis] + c[axis]) / 3.0);
    let toward = |p: Vec3| lerp(p, centroid, SAMPLE_PULL_TO_CENTROID);
    [
        centroid,
        toward(a),
        toward(b),
        toward(c),
        toward(lerp(a, b, 0.5)),
        toward(lerp(b, c, 0.5)),
        toward(lerp(c, a, 0.5)),
    ]
}

#[derive(Clone, Copy)]
struct Bounds {
    min: Vec3,
    max: Vec3,
}

impl Bounds {
    const EMPTY: Bounds = Bounds {
        min: [f64::INFINITY; 3],
        max: [f64::NEG_INFINITY; 3],
    };

    fn of(points: &[Vec3; 3]) -> Self {
        points.iter().fold(Bounds::EMPTY, |b, p| b.grow(*p))
    }

    fn grow(self, p: Vec3) -> Self {
        Bounds {
            min: [0, 1, 2].map(|axis| self.min[axis].min(p[axis])),
            max: [0, 1, 2].map(|axis| self.max[axis].max(p[axis])),
        }
    }

    fn union(self, other: Bounds) -> Self {
        self.grow(other.min).grow(other.max)
    }

    fn ray_entry(&self, origin: Vec3, inverse: Vec3) -> Option<f64> {
        let mut near = 0.0_f64;
        let mut far = f64::INFINITY;
        for axis in 0..3 {
            let a = (self.min[axis] - origin[axis]) * inverse[axis];
            let b = (self.max[axis] - origin[axis]) * inverse[axis];
            let (lo, hi) = if a.is_nan() || b.is_nan() {
                if origin[axis] < self.min[axis] || origin[axis] > self.max[axis] {
                    return None;
                }
                (f64::NEG_INFINITY, f64::INFINITY)
            } else {
                (a.min(b), a.max(b))
            };
            near = near.max(lo);
            far = far.min(hi);
            if near > far {
                return None;
            }
        }
        Some(near)
    }
}

#[derive(Clone, Copy)]
struct Direction {
    along: Vec3,
    inverse: Vec3,
}

struct Ray {
    origin: Vec3,
    direction: Vec3,
    inverse: Vec3,
}

struct Facet {
    corner: Vec3,
    edges: [Vec3; 2],
}

impl Facet {
    fn of(points: &[Vec3; 3]) -> Self {
        Facet {
            corner: points[0],
            edges: [sub(points[1], points[0]), sub(points[2], points[0])],
        }
    }

    fn is_hit_by(&self, ray: &Ray) -> bool {
        let [edge1, edge2] = self.edges;
        let p = cross(ray.direction, edge2);
        let determinant = dot(edge1, p);
        if determinant.abs() < HIT_EPSILON {
            return false;
        }
        let inverse = 1.0 / determinant;
        let s = sub(ray.origin, self.corner);
        let u = dot(s, p) * inverse;
        if !(0.0..=1.0).contains(&u) {
            return false;
        }
        let q = cross(s, edge1);
        let v = dot(ray.direction, q) * inverse;
        if v < 0.0 || u + v > 1.0 {
            return false;
        }
        dot(edge2, q) * inverse > HIT_EPSILON
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Leaf { first: usize, count: usize },
    Branch { children: [usize; 2] },
}

struct Node {
    bounds: Bounds,
    kind: Kind,
}

#[derive(Clone, Copy)]
struct Blocker {
    leaf: usize,
    triangle: usize,
}

struct Tree<'a> {
    mesh: &'a [Triangle],
    facets: Vec<Facet>,
    nodes: Vec<Node>,
    members: Vec<usize>,
}

impl<'a> Tree<'a> {
    const ROOT: usize = 0;

    fn of(mesh: &'a [Triangle]) -> Self {
        let bounds: Vec<Bounds> = mesh.iter().map(|t| Bounds::of(&t.points)).collect();
        let centroids: Vec<Vec3> = mesh
            .iter()
            .map(|t| [0, 1, 2].map(|axis| t.points.iter().map(|p| p[axis]).sum::<f64>() / 3.0))
            .collect();
        let mut tree = Tree {
            mesh,
            facets: mesh.iter().map(|t| Facet::of(&t.points)).collect(),
            nodes: Vec::new(),
            members: Vec::with_capacity(mesh.len()),
        };
        tree.build((0..mesh.len()).collect(), &bounds, &centroids);
        tree
    }

    fn build(&mut self, mut triangles: Vec<usize>, bounds: &[Bounds], centroids: &[Vec3]) -> usize {
        let all = triangles
            .iter()
            .fold(Bounds::EMPTY, |b, &t| b.union(bounds[t]));
        let index = self.nodes.len();
        if triangles.len() <= LEAF_TRIANGLES {
            self.nodes.push(Node {
                bounds: all,
                kind: Kind::Leaf {
                    first: self.members.len(),
                    count: triangles.len(),
                },
            });
            self.members.extend(triangles);
            return index;
        }
        self.nodes.push(Node {
            bounds: all,
            kind: Kind::Branch {
                children: [index; 2],
            },
        });
        let extent = sub(all.max, all.min);
        let axis = (0..3)
            .max_by(|&a, &b| extent[a].total_cmp(&extent[b]))
            .unwrap_or(0);
        triangles.sort_by(|&a, &b| centroids[a][axis].total_cmp(&centroids[b][axis]));
        let upper = triangles.split_off(triangles.len() / 2);
        let children = [
            self.build(triangles, bounds, centroids),
            self.build(upper, bounds, centroids),
        ];
        self.nodes[index].kind = Kind::Branch { children };
        index
    }

    fn enters(&self, node: usize, ray: &Ray) -> Option<f64> {
        self.nodes[node].bounds.ray_entry(ray.origin, ray.inverse)
    }

    fn is_blocked_by(&self, blocker: Blocker, ray: &Ray, own: usize) -> bool {
        blocker.triangle != own
            && self.facets[blocker.triangle].is_hit_by(ray)
            && self.enters(blocker.leaf, ray).is_some()
    }

    fn blocker(&self, ray: &Ray, own: usize, entered: &mut Vec<usize>) -> Option<Blocker> {
        entered.clear();
        if self.enters(Self::ROOT, ray).is_some() {
            entered.push(Self::ROOT);
        }
        while let Some(node) = entered.pop() {
            match self.nodes[node].kind {
                Kind::Leaf { first, count } => {
                    let hit = self.members[first..first + count]
                        .iter()
                        .find(|&&t| t != own && self.facets[t].is_hit_by(ray));
                    if let Some(&triangle) = hit {
                        return Some(Blocker {
                            leaf: node,
                            triangle,
                        });
                    }
                }
                Kind::Branch { children } => match children.map(|child| self.enters(child, ray)) {
                    [Some(first), Some(second)] if second < first => {
                        entered.extend(children);
                    }
                    [Some(_), Some(_)] => entered.extend([children[1], children[0]]),
                    [Some(_), None] => entered.push(children[0]),
                    [None, Some(_)] => entered.push(children[1]),
                    [None, None] => {}
                },
            }
        }
        None
    }
}

struct Sky<'a> {
    tree: &'a Tree<'a>,
    directions: &'a [Direction],
    frequent: Vec<Blocker>,
    last: Vec<Option<Blocker>>,
    entered: Vec<usize>,
}

impl<'a> Sky<'a> {
    fn new(tree: &'a Tree<'a>, directions: &'a [Direction]) -> Self {
        Sky {
            tree,
            directions,
            frequent: Vec::with_capacity(FREQUENT_BLOCKERS),
            last: vec![None; directions.len()],
            entered: Vec::new(),
        }
    }

    fn is_open(&mut self, origin: Vec3, at: usize, own: usize) -> bool {
        let Direction { along, inverse } = self.directions[at];
        let ray = Ray {
            origin,
            direction: along,
            inverse,
        };
        let tree = self.tree;
        if let Some(found) = self
            .frequent
            .iter()
            .position(|blocker| tree.is_blocked_by(*blocker, &ray, own))
        {
            if found > 0 {
                self.frequent.swap(found, found - 1);
            }
            return false;
        }
        if self.last[at].is_some_and(|blocker| tree.is_blocked_by(blocker, &ray, own)) {
            return false;
        }
        let Some(blocker) = tree.blocker(&ray, own, &mut self.entered) else {
            return true;
        };
        self.last[at] = Some(blocker);
        if self.frequent.len() == FREQUENT_BLOCKERS {
            self.frequent.pop();
        }
        self.frequent.push(blocker);
        false
    }

    fn shows(&mut self, i: usize) -> bool {
        let points = &self.tree.mesh[i].points;
        let [a, b, c] = *points;
        let normal = cross(sub(b, a), sub(c, a));
        let length = dot(normal, normal).sqrt();
        if length < HIT_EPSILON {
            return false;
        }
        let unit = normal.map(|v| v / length);
        let samples = sample_points(points);
        [unit, unit.map(|v| -v)].iter().any(|side| {
            samples.iter().any(|sample| {
                let origin = [0, 1, 2].map(|axis| sample[axis] + side[axis] * SIDE_OFFSET_LDU);
                (0..self.directions.len()).any(|at| {
                    dot(self.directions[at].along, *side) > 0.0 && self.is_open(origin, at, i)
                })
            })
        })
    }
}

pub fn visible_from_above(triangles: &[Triangle]) -> Vec<bool> {
    if triangles.is_empty() {
        return Vec::new();
    }
    let directions = directions();
    let tree = Tree::of(triangles);
    let workers = thread::available_parallelism().map_or(1, |n| n.get());
    if workers == 1 {
        let mut sky = Sky::new(&tree, &directions);
        return (0..triangles.len()).map(|i| sky.shows(i)).collect();
    }
    let next = AtomicUsize::new(0);
    let visible: Vec<AtomicBool> = triangles.iter().map(|_| AtomicBool::new(false)).collect();
    thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                let mut sky = Sky::new(&tree, &directions);
                loop {
                    let start = next.fetch_add(TRIANGLES_PER_CLAIM, Ordering::Relaxed);
                    let end = triangles.len().min(start + TRIANGLES_PER_CLAIM);
                    if start >= end {
                        return;
                    }
                    for (i, shown) in (start..end).zip(&visible[start..end]) {
                        shown.store(sky.shows(i), Ordering::Relaxed);
                    }
                }
            });
        }
    });
    visible.into_iter().map(AtomicBool::into_inner).collect()
}

pub fn drop_hidden_from_above(triangles: &mut Vec<Triangle>) {
    let visible = visible_from_above(triangles);
    let mut keep = visible.into_iter();
    triangles.retain(|_| keep.next().unwrap_or(true));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quad(corners: [Vec3; 4]) -> [Triangle; 2] {
        let [a, b, c, d] = corners;
        [
            Triangle {
                color: 16,
                points: [a, b, c],
                double_sided: false,
            },
            Triangle {
                color: 16,
                points: [a, c, d],
                double_sided: false,
            },
        ]
    }

    #[test]
    fn a_floor_under_a_closed_lid_is_hidden_and_the_lid_is_not() {
        let mut triangles = Vec::new();
        let (lo, hi, top, bottom) = (-10.0, 10.0, 0.0, -24.0);
        triangles.extend(quad([
            [lo, top, lo],
            [hi, top, lo],
            [hi, top, hi],
            [lo, top, hi],
        ]));
        triangles.extend(quad([
            [lo, bottom, lo],
            [lo, bottom, hi],
            [hi, bottom, hi],
            [hi, bottom, lo],
        ]));
        for (x0, z0, x1, z1) in [
            (lo, lo, hi, lo),
            (hi, lo, hi, hi),
            (hi, hi, lo, hi),
            (lo, hi, lo, lo),
        ] {
            triangles.extend(quad([
                [x0, bottom, z0],
                [x1, bottom, z1],
                [x1, top, z1],
                [x0, top, z0],
            ]));
        }
        let inner = -12.0;
        triangles.extend(quad([
            [-5.0, inner, -5.0],
            [5.0, inner, -5.0],
            [5.0, inner, 5.0],
            [-5.0, inner, 5.0],
        ]));
        let visible = visible_from_above(&triangles);
        assert!(visible[0] && visible[1], "lid");
        assert!(
            !visible[2] && !visible[3],
            "floor faces down onto the support"
        );
        assert!(visible[4..12].iter().all(|v| *v), "outer walls");
        assert!(!visible[12] && !visible[13], "enclosed inner plate");
    }

    #[test]
    fn every_ray_among_slats_ribs_and_a_sealed_box_is_open_exactly_when_no_other_triangle_is_hit() {
        let mut triangles = Vec::new();
        for slat in 0..6 {
            let x = -27.0 + 9.0 * f64::from(slat);
            triangles.extend(quad([
                [x, 20.0, -30.0],
                [x + 7.5, 20.0, -30.0],
                [x + 7.5, 20.0, 30.0],
                [x, 20.0, 30.0],
            ]));
        }
        for rib in 0..5 {
            let z = -24.0 + 12.0 * f64::from(rib);
            let lean = 0.7 * f64::from(rib);
            triangles.extend(quad([
                [-26.0, 2.0, z],
                [26.0, 2.0, z + lean],
                [26.0, 14.0, z + lean],
                [-26.0, 14.0, z],
            ]));
        }
        let (lo, hi) = (40.0, 60.0);
        for y in [2.0, 18.0] {
            triangles.extend(quad([[lo, y, lo], [hi, y, lo], [hi, y, hi], [lo, y, hi]]));
        }
        for (x0, z0, x1, z1) in [
            (lo, lo, hi, lo),
            (hi, lo, hi, hi),
            (hi, hi, lo, hi),
            (lo, hi, lo, lo),
        ] {
            triangles.extend(quad([
                [x0, 2.0, z0],
                [x1, 2.0, z1],
                [x1, 18.0, z1],
                [x0, 18.0, z0],
            ]));
        }
        for shelf in 0..3 {
            let y = 5.0 + 4.0 * f64::from(shelf);
            triangles.extend(quad([
                [lo + 3.0, y, lo + 3.0],
                [hi - 3.0, y + 1.5, lo + 3.0],
                [hi - 3.0, y + 1.5, hi - 3.0],
                [lo + 3.0, y, hi - 3.0],
            ]));
        }
        let directions = directions();
        let tree = Tree::of(&triangles);
        let mut sky = Sky::new(&tree, &directions);
        let mut blocked = 0;
        for own in 0..triangles.len() {
            for sample in sample_points(&triangles[own].points) {
                for (at, &Direction { along, inverse }) in directions.iter().enumerate() {
                    let ray = Ray {
                        origin: sample,
                        direction: along,
                        inverse,
                    };
                    let open =
                        !(0..triangles.len()).any(|t| t != own && tree.facets[t].is_hit_by(&ray));
                    assert_eq!(sky.is_open(sample, at, own), open, "{own} {sample:?} {at}");
                    blocked += usize::from(!open);
                }
            }
        }
        let rays = triangles.len() * 7 * directions.len();
        assert!(
            (rays / 4..rays * 3 / 4).contains(&blocked),
            "{blocked} of {rays}"
        );
    }
}
