use brick_connect::{column, Bounding, Connector, Shape};
use brick_geom::clip::clip_to_box;
use brick_math::affine::Vec3;
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::vec3::{cross, dot, planar_distance, sub, unit};

use super::profile::{area, clip, Point};

const SIXTEENTH_LDU: f64 = 1.0 / SIXTEENTHS_PER_LDU as f64;
const SAME_SURFACE_LDU: f64 = SIXTEENTH_LDU / 2.0;
const TOUCHING_SQUARE_LDU: f64 = 1e-9;
const SQUARE_TOLERANCE: f64 = 1e-3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SeatBox {
    pub at: Vec3,
    axes: [Vec3; 3],
    low: Vec3,
    high: Vec3,
}

impl SeatBox {
    fn local(&self, point: Vec3) -> Vec3 {
        self.axes.map(|axis| dot(sub(point, self.at), axis))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SeatSurface {
    pub drawn: f64,
    pub apart: f64,
}

impl SeatSurface {
    pub fn is_same(&self) -> bool {
        self.drawn > 0.0 && self.apart == 0.0
    }
}

struct Facet {
    points: Vec<Vec3>,
    normal: Vec3,
}

fn local_box(shape: &Shape) -> Option<[Vec3; 2]> {
    let along = |radius: f64, length: f64, center: bool| {
        let start = if center { -length / 2.0 } else { 0.0 };
        [[-radius, start, -radius], [radius, start + length, radius]]
    };
    let around = |size: Vec3| [size.map(|c| -c), size];
    Some(match shape {
        Shape::Cylinder {
            sections, center, ..
        } => along(
            sections.iter().map(|s| s.radius).fold(0.0, f64::max),
            sections.iter().map(|s| s.length).sum(),
            *center,
        ),
        Shape::Clip {
            radius,
            length,
            center,
            ..
        } => along(*radius, *length, *center),
        Shape::Finger {
            widths,
            radius,
            center,
            ..
        } => along((*radius)?, widths.iter().sum(), *center),
        Shape::Generic { bounding, .. } => match *bounding {
            Bounding::Sphere { radius } => around([radius; 3]),
            Bounding::Cube { size } => around([size; 3]),
            Bounding::Box { size } => around(size),
            Bounding::Cylinder { radius, length } => along(radius, length, false),
        },
    })
}

pub fn seat_boxes(connector: &Connector) -> Option<Vec<SeatBox>> {
    let [low, high] = local_box(&connector.shape)?;
    let axes = [0, 1, 2].map(|k| column(&connector.placement, k));
    let square = [(0, 1), (1, 2), (2, 0)]
        .iter()
        .all(|&(a, b)| dot(axes[a], axes[b]).abs() <= SQUARE_TOLERANCE);
    let offsets = connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets());
    square.then(|| {
        offsets
            .into_iter()
            .map(|offset| SeatBox {
                at: connector.placement.apply(offset),
                axes,
                low: low.map(|c| c - SIXTEENTH_LDU),
                high: high.map(|c| c + SIXTEENTH_LDU),
            })
            .collect()
    })
}

fn facets(seat: &SeatBox, triangles: &[[Vec3; 3]]) -> Vec<Facet> {
    triangles
        .iter()
        .filter_map(|points| {
            let local = points.map(|point| seat.local(point));
            let [a, b, c] = local;
            let normal = unit(cross(sub(b, a), sub(c, a)))?;
            let (clipped, count) = clip_to_box(&local, seat.low, seat.high);
            (count > 2).then(|| Facet {
                points: clipped[..count].to_vec(),
                normal,
            })
        })
        .collect()
}

fn flat(points: &[Vec3], dropped: usize) -> Vec<Point> {
    let [u, v] = [(dropped + 1) % 3, (dropped + 2) % 3];
    let mut out: Vec<Point> = points.iter().map(|p| [p[u], p[v]]).collect();
    if area(&out) < 0.0 {
        out.reverse();
    }
    out
}

fn outside(piece: Vec<Point>, cover: &[Point]) -> Vec<Vec<Point>> {
    let mut left = Vec::new();
    let mut inside = piece.clone();
    for (k, a) in cover.iter().enumerate() {
        let b = cover[(k + 1) % cover.len()];
        if *a == b {
            continue;
        }
        left.push(clip(&inside, b, *a, 0.0));
        inside = clip(&inside, *a, b, 0.0);
    }
    if area(&inside) <= TOUCHING_SQUARE_LDU {
        return vec![piece];
    }
    left.retain(|points| !is_sliver(points));
    left
}

fn is_sliver(points: &[Point]) -> bool {
    let around: f64 = points
        .iter()
        .enumerate()
        .map(|(k, a)| planar_distance(*a, points[(k + 1) % points.len()]))
        .sum();
    2.0 * area(points) <= SAME_SURFACE_LDU * around + TOUCHING_SQUARE_LDU
}

fn steepest(normal: Vec3) -> usize {
    (1..3).fold(0, |best, k| {
        if normal[k].abs() > normal[best].abs() {
            k
        } else {
            best
        }
    })
}

fn uncovered(facet: &Facet, covers: &[Facet]) -> f64 {
    let dropped = steepest(facet.normal);
    let mut left = vec![flat(&facet.points, dropped)];
    for cover in covers {
        let coplanar = cover
            .points
            .iter()
            .all(|&p| dot(sub(p, facet.points[0]), facet.normal).abs() <= SAME_SURFACE_LDU);
        if coplanar {
            let over = flat(&cover.points, dropped);
            left = left
                .into_iter()
                .flat_map(|piece| outside(piece, &over))
                .collect();
        }
    }
    left.iter()
        .filter(|points| !is_sliver(points))
        .map(|points| area(points))
        .sum::<f64>()
        / facet.normal[dropped].abs()
}

pub fn seat_surface(seat: &SeatBox, source: &[[Vec3; 3]], target: &[[Vec3; 3]]) -> SeatSurface {
    let [here, there] = [facets(seat, source), facets(seat, target)];
    let missing =
        |of: &[Facet], by: &[Facet]| of.iter().map(|facet| uncovered(facet, by)).sum::<f64>();
    SeatSurface {
        drawn: here.iter().map(|facet| uncovered(facet, &[])).sum(),
        apart: missing(&here, &there) + missing(&there, &here),
    }
}
