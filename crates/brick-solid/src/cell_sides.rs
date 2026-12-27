use std::collections::{BTreeMap, HashMap, HashSet};

use crate::voxel::{cells_of, CellKey, CELL_LDU, CELL_MARGIN_LDU};
use brick_math::affine::Vec3;

const FACING: f64 = 1e-6;
const SIDES_SEEN: [Side; 5] = [
    Side::new(0, false),
    Side::new(0, true),
    Side::new(1, true),
    Side::new(2, false),
    Side::new(2, true),
];
const SAMPLES: [usize; 3] = [8, 4, 8];

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Side {
    axis: usize,
    positive: bool,
}

impl Side {
    const fn new(axis: usize, positive: bool) -> Self {
        Self { axis, positive }
    }

    const fn across(self) -> [usize; 2] {
        [(self.axis + 1) % 3, (self.axis + 2) % 3]
    }

    fn beside(self, cell: CellKey) -> CellKey {
        let mut beside = [cell.0, cell.1, cell.2];
        beside[self.axis] += if self.positive { 1 } else { -1 };
        (beside[0], beside[1], beside[2])
    }

    fn is_faced_by(self, outward: Vec3) -> bool {
        let along = outward[self.axis];
        FACING < if self.positive { along } else { -along }
    }
}

#[derive(Clone, Copy)]
struct Sample {
    depth: f64,
    color: Option<u32>,
}

struct SideView {
    side: Side,
    low: Vec3,
    samples: Vec<Sample>,
}

fn sample_spacing(axis: usize) -> f64 {
    CELL_LDU[axis] as f64 / SAMPLES[axis] as f64
}

fn samples_between(low: f64, high: f64, axis: usize) -> std::ops::Range<usize> {
    let count = SAMPLES[axis] as f64;
    let at = |along: f64| (along / sample_spacing(axis) - 0.5).clamp(0.0, count);
    at(low).ceil() as usize..((at(high).floor() + 1.0).min(count) as usize)
}

impl SideView {
    fn new(side: Side, cell: CellKey, phase: [i64; 3]) -> Self {
        let [u, v] = side.across();
        let nothing = Sample {
            depth: f64::INFINITY,
            color: None,
        };
        let cell = [cell.0, cell.1, cell.2];
        Self {
            side,
            low: [0, 1, 2].map(|axis| (phase[axis] + cell[axis] * CELL_LDU[axis]) as f64),
            samples: vec![nothing; SAMPLES[u] * SAMPLES[v]],
        }
    }

    fn show(&mut self, triangle: &[Vec3; 3], color: u32) {
        let Side { axis, positive } = self.side;
        let [u, v] = self.side.across();
        let deepest = CELL_LDU[axis] as f64;
        let corners = triangle.map(|point| {
            let along = point[axis] - self.low[axis];
            let depth = if positive { deepest - along } else { along };
            [point[u] - self.low[u], point[v] - self.low[v], depth]
        });
        let [a, b, c] = corners;
        let turn = |from: Vec3, to: Vec3, x: f64, y: f64| {
            (to[0] - from[0]) * (y - from[1]) - (to[1] - from[1]) * (x - from[0])
        };
        let area = turn(a, b, c[0], c[1]);
        if area == 0.0 {
            return;
        }
        let covered = |k: usize, axis: usize| {
            let along = corners.map(|corner| corner[k]);
            samples_between(
                along.into_iter().fold(f64::INFINITY, f64::min),
                along.into_iter().fold(f64::NEG_INFINITY, f64::max),
                axis,
            )
        };
        for row in covered(1, v) {
            let y = (row as f64 + 0.5) * sample_spacing(v);
            for column in covered(0, u) {
                let x = (column as f64 + 0.5) * sample_spacing(u);
                let shares =
                    [turn(b, c, x, y), turn(c, a, x, y), turn(a, b, x, y)].map(|part| part / area);
                if shares.iter().any(|&share| share < 0.0) {
                    continue;
                }
                let depth = shares[0] * a[2] + shares[1] * b[2] + shares[2] * c[2];
                let sample = &mut self.samples[column + SAMPLES[u] * row];
                let inside = (-CELL_MARGIN_LDU..=deepest + CELL_MARGIN_LDU).contains(&depth);
                if inside && depth < sample.depth {
                    *sample = Sample {
                        depth,
                        color: Some(color),
                    };
                }
            }
        }
    }

    fn area_per_sample(&self) -> i64 {
        let [u, v] = self.side.across();
        CELL_LDU[u] * CELL_LDU[v] * SAMPLES.iter().product::<usize>() as i64
            / self.samples.len() as i64
    }
}

fn outward_of(triangle: &[Vec3; 3], mirrored: bool) -> Option<Vec3> {
    let [a, b, c] = *triangle;
    let edge = |to: Vec3| [0, 1, 2].map(|axis| to[axis] - a[axis]);
    let (u, v) = (edge(b), edge(c));
    let cross = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ];
    let length = cross.iter().map(|value| value * value).sum::<f64>().sqrt();
    (length > 0.0).then(|| cross.map(|value| value / if mirrored { -length } else { length }))
}

fn moved_off_a_cell_plane(triangle: &[Vec3; 3], outward: Vec3, phase: [i64; 3]) -> [Vec3; 3] {
    let Some(axis) = (0..3).find(|&axis| outward[axis].abs() > 1.0 - FACING) else {
        return *triangle;
    };
    let size = CELL_LDU[axis] as f64;
    let planes = (triangle[0][axis] - phase[axis] as f64) / size;
    if (planes - planes.round()).abs() * size > CELL_MARGIN_LDU {
        return *triangle;
    }
    triangle.map(|mut point| {
        point[axis] -= outward[axis] * 2.0 * CELL_MARGIN_LDU;
        point
    })
}

pub(crate) struct CellSides {
    phase: [i64; 3],
    views: HashMap<(CellKey, Side), SideView>,
}

impl CellSides {
    pub(crate) fn open_on(solid: &HashSet<CellKey>, phase: [i64; 3]) -> Self {
        let views = solid
            .iter()
            .flat_map(|&cell| SIDES_SEEN.map(|side| (cell, side)))
            .filter(|&(cell, side)| !solid.contains(&side.beside(cell)))
            .map(|(cell, side)| ((cell, side), SideView::new(side, cell, phase)))
            .collect();
        Self { phase, views }
    }

    pub(crate) fn show(&mut self, triangle: &[Vec3; 3], mirrored: bool, color: u32) {
        let Some(outward) = outward_of(triangle, mirrored) else {
            return;
        };
        let triangle = moved_off_a_cell_plane(triangle, outward, self.phase);
        let [across, up, along] = cells_of(&triangle, self.phase);
        for side in SIDES_SEEN {
            if !side.is_faced_by(outward) {
                continue;
            }
            for i in across.0..=across.1 {
                for j in up.0..=up.1 {
                    for k in along.0..=along.1 {
                        if let Some(view) = self.views.get_mut(&((i, j, k), side)) {
                            view.show(&triangle, color);
                        }
                    }
                }
            }
        }
    }

    pub(crate) fn color_most_seen(&self, cell: CellKey) -> Option<u32> {
        let mut seen: BTreeMap<u32, i64> = BTreeMap::new();
        for side in SIDES_SEEN {
            let Some(view) = self.views.get(&(cell, side)) else {
                continue;
            };
            for color in view.samples.iter().filter_map(|sample| sample.color) {
                *seen.entry(color).or_default() += view.area_per_sample();
            }
        }
        let most = *seen.values().max()?;
        seen.into_iter()
            .find(|&(_, area)| area == most)
            .map(|(color, _)| color)
    }
}
