use std::ops::RangeInclusive;

use brick_math::vec3::{cross, dot, norm, sub};

use super::{js_max, Bounds, Point, Triangle, MAX};

const FACINGS_PER_UNIT: f64 = 65536.0;
const EDGE_ON_FACINGS: f64 = 2.0;
const WINDOW_FACINGS: f64 = 12.0;
const FARTHEST_EXTENTS: f64 = 3.0;
const SLACK_EXTENTS: f64 = 1e-5;
const LONGEST_SHAPE: f64 = 1024.0;
const EXACT_SQUARES: RangeInclusive<f64> = 1e-200..=1e200;

struct Facing {
    normal: Point,
    from: usize,
    to: usize,
}

struct Face {
    offset: f64,
    triangle: u32,
}

pub(super) struct FacePlanes {
    extent: f64,
    facings: Vec<Facing>,
    faces: Vec<Face>,
    slivers: Vec<u32>,
}

impl FacePlanes {
    pub(super) fn new(triangles: &[Triangle], bounds: &Bounds) -> Self {
        let farthest = [0, 1, 2].map(|axis| js_max(bounds[axis].abs(), bounds[MAX + axis].abs()));
        let mut slivers = Vec::new();
        let mut faced = Vec::with_capacity(triangles.len());
        for (t, triangle) in triangles.iter().enumerate() {
            let [ax, ay, az, bx, by, bz, cx, cy, cz] = *triangle;
            let corner = [ax, ay, az];
            let (e1, e2) = (sub([bx, by, bz], corner), sub([cx, cy, cz], corner));
            let normal = cross(e1, e2);
            let size = norm(normal);
            let longest = dot(e1, e1).max(dot(e2, e2));
            let triangle = t as u32;
            if EXACT_SQUARES.contains(&(size * size)) && longest <= LONGEST_SHAPE * size {
                let facing = normal.map(|part| (part / size * FACINGS_PER_UNIT).round() as i32);
                let offset = dot(unit(facing), corner);
                faced.push((facing, Face { offset, triangle }));
            } else {
                slivers.push(triangle);
            }
        }
        faced.sort_unstable_by(|(a, p), (b, q)| a.cmp(b).then(p.offset.total_cmp(&q.offset)));
        let mut facings: Vec<Facing> = Vec::new();
        for alike in faced.chunk_by(|a, b| a.0 == b.0) {
            let from = facings.last().map_or(0, |facing| facing.to);
            facings.push(Facing {
                normal: unit(alike[0].0),
                from,
                to: from + alike.len(),
            });
        }
        let mut faces: Vec<Face> = faced.into_iter().map(|(_, face)| face).collect();
        faces.shrink_to_fit();
        Self {
            extent: norm(farthest) * 2.0,
            facings,
            faces,
            slivers,
        }
    }

    pub(super) fn slack(&self) -> f64 {
        self.extent * SLACK_EXTENTS
    }

    pub(super) fn farthest(&self, d: Point) -> Option<f64> {
        let squares = [dot(d, d), self.extent * self.extent];
        let exact = squares.iter().all(|size| EXACT_SQUARES.contains(size));
        exact.then(|| self.extent * FARTHEST_EXTENTS / norm(d))
    }

    pub(super) fn edge_on(&self, p: Point, d: Point) -> impl Iterator<Item = usize> + '_ {
        let turned = norm(d) * EDGE_ON_FACINGS / FACINGS_PER_UNIT;
        let window = self.extent * WINDOW_FACINGS / FACINGS_PER_UNIT;
        let edge_on = move |facing: &&Facing| dot(facing.normal, d).abs() <= turned;
        let near = move |facing: &Facing| {
            let faces = &self.faces[facing.from..facing.to];
            let at = dot(facing.normal, p);
            let first = faces.partition_point(|face| face.offset < at - window);
            let ahead = faces[first..].iter();
            ahead.take_while(move |face| face.offset <= at + window)
        };
        let faces = self.facings.iter().filter(edge_on).flat_map(near);
        let faces = faces.map(|face| face.triangle);
        faces
            .chain(self.slivers.iter().copied())
            .map(|t| t as usize)
    }
}

fn unit(facing: [i32; 3]) -> Point {
    facing.map(|steps| f64::from(steps) / FACINGS_PER_UNIT)
}
