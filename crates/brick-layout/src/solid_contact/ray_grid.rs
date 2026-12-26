use brick_math::vec3::norm;

use super::{js_max, js_min, Point, RayTerms, Triangle, AXES};

const MAX_SIDE: usize = 128;
const MARGIN_LDU: f64 = 1e-3;
const EDGE_ON: f64 = 1e-7;

type Shadow = [f64; 4];

pub(super) struct RayGrid {
    ray: Point,
    along: usize,
    low: [f64; 2],
    cells_per_ldu: [f64; 2],
    side: usize,
    start: Vec<u32>,
    items: Vec<u32>,
}

impl RayGrid {
    pub(super) fn new(triangles: &[Triangle], terms: &[RayTerms], ray: Point) -> Self {
        let mut along = 0;
        for axis in 1..AXES {
            if ray[axis].abs() > ray[along].abs() {
                along = axis;
            }
        }
        let shadows: Vec<Option<Shadow>> = triangles
            .iter()
            .zip(terms)
            .map(|(triangle, terms)| shadow(triangle, terms, along, &ray))
            .collect();
        let mut low = [f64::INFINITY; 2];
        let mut high = [f64::NEG_INFINITY; 2];
        for shadow in shadows.iter().flatten() {
            for axis in 0..2 {
                low[axis] = js_min(low[axis], shadow[axis]);
                high[axis] = js_max(high[axis], shadow[2 + axis]);
            }
        }
        let side = ((triangles.len() as f64).sqrt().ceil() as usize).clamp(1, MAX_SIDE);
        let cells_per_ldu = [0, 1].map(|axis| {
            let wide = high[axis] - low[axis];
            if wide > 0.0 && wide.is_finite() {
                side as f64 / wide
            } else {
                0.0
            }
        });
        let mut grid = Self {
            ray,
            along,
            low,
            cells_per_ldu,
            side,
            start: vec![0; side * side + 1],
            items: Vec::new(),
        };
        for shadow in &shadows {
            for cell in grid.cells(shadow) {
                grid.start[cell + 1] += 1;
            }
        }
        for cell in 0..side * side {
            grid.start[cell + 1] += grid.start[cell];
        }
        let mut next = grid.start.clone();
        grid.items = vec![0; grid.start[side * side] as usize];
        for (t, shadow) in shadows.iter().enumerate() {
            for cell in grid.cells(shadow) {
                grid.items[next[cell] as usize] = t as u32;
                next[cell] += 1;
            }
        }
        grid
    }

    pub(super) fn met_from(&self, p: &Point) -> &[u32] {
        let [x, y] = dropped(p, self.along, &self.ray);
        let cell = self.slot(1, y) * self.side + self.slot(0, x);
        &self.items[self.start[cell] as usize..self.start[cell + 1] as usize]
    }

    fn slot(&self, axis: usize, at: f64) -> usize {
        let slot = (at - self.low[axis]) * self.cells_per_ldu[axis];
        (slot.max(0.0) as usize).min(self.side - 1)
    }

    fn cells(&self, shadow: &Option<Shadow>) -> impl Iterator<Item = usize> {
        let side = self.side;
        let [from_x, from_y, to_x, to_y] = match shadow {
            Some([from_x, from_y, to_x, to_y]) => [
                self.slot(0, *from_x),
                self.slot(1, *from_y),
                self.slot(0, *to_x),
                self.slot(1, *to_y),
            ],
            None => [0, 0, side - 1, side - 1],
        };
        (from_y..=to_y).flat_map(move |y| (from_x..=to_x).map(move |x| y * side + x))
    }
}

fn dropped(p: &Point, along: usize, ray: &Point) -> [f64; 2] {
    let far = p[along] / ray[along];
    let (x, y) = ((along + 1) % AXES, (along + 2) % AXES);
    [p[x] - far * ray[x], p[y] - far * ray[y]]
}

fn shadow(triangle: &Triangle, terms: &RayTerms, along: usize, ray: &Point) -> Option<Shadow> {
    let [_, _, _, e1x, e1y, e1z, e2x, e2y, e2z, .., det] = *terms;
    if det.abs() <= EDGE_ON * norm([e1x, e1y, e1z]) * norm([e2x, e2y, e2z]) {
        return None;
    }
    let corners = triangle
        .as_chunks::<AXES>()
        .0
        .iter()
        .map(|corner| dropped(corner, along, ray));
    let mut out = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for corner in corners {
        for axis in 0..2 {
            out[axis] = js_min(out[axis], corner[axis] - MARGIN_LDU);
            out[2 + axis] = js_max(out[2 + axis], corner[axis] + MARGIN_LDU);
        }
    }
    Some(out)
}
