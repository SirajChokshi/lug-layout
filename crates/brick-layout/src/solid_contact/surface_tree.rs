use brick_math::vec3::norm;

use super::{
    around, js_max, js_min, posed_box_bounds, triangle_bounds, Bounds, Matrix, Triangle, AXES, MAX,
    NOWHERE,
};

const LEAF_TRIANGLES: usize = 4;

struct Patch {
    bounds: Bounds,
    from: usize,
    to: usize,
    after: usize,
}

pub(super) struct SurfaceTree {
    facets: Vec<Bounds>,
    patches: Vec<Patch>,
}

impl SurfaceTree {
    pub(super) fn new(triangles: &[Triangle]) -> Self {
        let mut tree = Self {
            facets: triangles.iter().map(triangle_bounds).collect(),
            patches: Vec::new(),
        };
        tree.split(0, triangles.len());
        tree
    }

    fn split(&mut self, from: usize, to: usize) {
        let own = &mut self.facets[from..to];
        let bounds = own.iter().fold(NOWHERE, |all, facet| around(&all, facet));
        let at = self.patches.len();
        self.patches.push(Patch {
            bounds,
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
            (a[axis] + a[MAX + axis]).total_cmp(&(b[axis] + b[MAX + axis]))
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
                    let posed = posed_box_bounds(to_self, facet);
                    for own in &self.facets[a.from..a.to] {
                        nearest = js_min(nearest, apart(own, &posed));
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
