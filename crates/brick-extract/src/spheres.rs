use std::collections::{BTreeSet, HashMap};

use brick_connect::Gender;
use brick_ldraw::flatten::{Flattened, Triangle};
use brick_math::affine::Vec3;
use brick_math::identify::{identifies, sixteenth, IDENTIFY_LDU};

use crate::grouped_balls::surrounds;
use crate::inferred::SectionVocabulary;

const RADIAL: f64 = 0.9;
const MAJORITY: f64 = 0.8;
const SMALLEST_RADIUS: f64 = 2.0;
const LARGEST_RADIUS: f64 = 60.0;
const SAMPLED_TRIANGLES: usize = 48;
const MEETING: f64 = 0.05;
const DEGENERATE: f64 = 1e-9;
const CUP_SHARE: f64 = 1.0 / 3.0;
const BALL_SHARE: f64 = 0.5;
const CUP_OCTANTS: usize = 6;
const CUP_SPREAD: f64 = 0.15;
const CUP_RESULTANT: f64 = 0.6;
const CORE: f64 = 0.6;
const CORE_SHARE: f64 = 0.25;
const CUP_CAPTURE: f64 = 0.5;

#[derive(Clone, Debug, PartialEq)]
pub struct Shell {
    pub centre: Vec3,
    pub gender: Gender,
    pub size: Option<f64>,
    pub inner: f64,
    pub outer: f64,
    pub area: f64,
    pub outward: f64,
}

struct Facet {
    centre: Vec3,
    normal: Vec3,
    area: f64,
    points: [Vec3; 3],
}

struct Wall {
    radii: [f64; 3],
    corners: [[i64; 3]; 3],
    area: f64,
    facing: f64,
    direction: Vec3,
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

fn facet(triangle: &Triangle) -> Option<Facet> {
    if triangle.double_sided {
        return None;
    }
    let [a, b, c] = triangle.points;
    let n = cross(sub(b, a), sub(c, a));
    let twice = length(n);
    if twice < DEGENERATE {
        return None;
    }
    Some(Facet {
        centre: [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) / 3.0),
        normal: n.map(|v| v / twice),
        area: twice / 2.0,
        points: triangle.points,
    })
}

fn facets(flat: &Flattened) -> Vec<Facet> {
    flat.triangles.iter().filter_map(facet).collect()
}

fn meeting(a: &Facet, b: &Facet) -> Option<Vec3> {
    let w = sub(a.centre, b.centre);
    let ab = dot(a.normal, b.normal);
    let denominator = 1.0 - ab * ab;
    if denominator < 0.1 {
        return None;
    }
    let aw = dot(a.normal, w);
    let bw = dot(b.normal, w);
    let s = (ab * bw - aw) / denominator;
    let t = (bw - ab * aw) / denominator;
    let on_a = [0, 1, 2].map(|k| a.centre[k] + a.normal[k] * s);
    let on_b = [0, 1, 2].map(|k| b.centre[k] + b.normal[k] * t);
    let reach = s.abs().max(t.abs());
    if !(SMALLEST_RADIUS..=LARGEST_RADIUS).contains(&reach) {
        return None;
    }
    if length(sub(on_a, on_b)) > MEETING * reach {
        return None;
    }
    Some([0, 1, 2].map(|k| (on_a[k] + on_b[k]) / 2.0))
}

fn on_grid(point: Vec3) -> Option<Vec3> {
    Some([
        sixteenth(point[0])?,
        sixteenth(point[1])?,
        sixteenth(point[2])?,
    ])
}

fn candidates(flat: &Flattened, facets: &[Facet]) -> Vec<Vec3> {
    let mut found: Vec<Vec3> = vec![[0.0; 3]];
    for span in &flat.spans {
        found.push(span.matrix.apply([0.0; 3]));
    }
    let mut largest: Vec<&Facet> = facets.iter().collect();
    brick_math::sort_by(&mut largest, |a, b| b.area.total_cmp(&a.area));
    largest.truncate(SAMPLED_TRIANGLES);
    for (i, a) in largest.iter().enumerate() {
        for b in &largest[i + 1..] {
            if let Some(point) = meeting(a, b) {
                found.push(point);
            }
        }
    }
    let mut grid: Vec<Vec3> = found.into_iter().filter_map(on_grid).collect();
    brick_math::sort_by(&mut grid, |a, b| {
        a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
    });
    grid.dedup();
    grid
}

fn walls(facets: &[Facet], centre: Vec3) -> Vec<Wall> {
    facets
        .iter()
        .filter_map(|facet| {
            let offset = sub(facet.centre, centre);
            let distance = length(offset);
            if !(SMALLEST_RADIUS..=LARGEST_RADIUS).contains(&distance) {
                return None;
            }
            let direction = offset.map(|c| c / distance);
            let facing = dot(facet.normal, direction);
            (facing.abs() >= RADIAL).then(|| Wall {
                radii: facet.points.map(|p| length(sub(p, centre))),
                corners: facet
                    .points
                    .map(|p| p.map(|c| (c / IDENTIFY_LDU).round() as i64)),
                area: facet.area,
                facing,
                direction,
            })
        })
        .collect()
}

fn points_of(facets: &[Facet]) -> Vec<Vec3> {
    facets
        .iter()
        .flat_map(|facet| {
            let [a, b, c] = facet.points;
            [a, b, c, facet.centre]
        })
        .collect()
}

fn ball_at(
    walls: &[Wall],
    points: &[Vec3],
    centre: Vec3,
    vocabulary: &SectionVocabulary,
) -> Option<Shell> {
    let mut sizes: Vec<(f64, f64)> = Vec::new();
    for wall in walls.iter().filter(|wall| wall.facing > 0.0) {
        let Some(size) = vocabulary.sphere_size(Gender::Male, wall.radii[0]) else {
            continue;
        };
        if !wall.radii.iter().all(|&r| identifies(r - size)) {
            continue;
        }
        match sizes.iter_mut().find(|(s, _)| *s == size) {
            Some((_, area)) => *area += wall.area,
            None => sizes.push((size, wall.area)),
        }
    }
    brick_math::sort_by(&mut sizes, |a, b| b.1.total_cmp(&a.1));
    let &(size, area) = sizes.first()?;
    if area < BALL_SHARE * 4.0 * std::f64::consts::PI * size * size {
        return None;
    }
    let on_size: Vec<&Wall> = walls
        .iter()
        .filter(|wall| wall.radii.iter().all(|&r| identifies(r - size)))
        .collect();
    let total: f64 = on_size.iter().map(|w| w.area).sum();
    let outward = on_size
        .iter()
        .filter(|w| w.facing > 0.0)
        .map(|w| w.area)
        .sum::<f64>()
        / total;
    if outward < MAJORITY || !surrounds(points, centre, size) {
        return None;
    }
    Some(Shell {
        centre,
        gender: Gender::Male,
        size: Some(size),
        inner: size,
        outer: size,
        area: total,
        outward,
    })
}

fn cup_walls(walls: &[Wall]) -> Vec<&Wall> {
    let inward: Vec<&Wall> = walls.iter().filter(|w| w.facing < 0.0).collect();
    let mut parent: Vec<usize> = (0..inward.len()).collect();
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    let mut owner: HashMap<[i64; 3], usize> = HashMap::new();
    for (i, wall) in inward.iter().enumerate() {
        for corner in wall.corners {
            match owner.get(&corner) {
                Some(&other) => {
                    let (a, b) = (root(&mut parent, i), root(&mut parent, other));
                    parent[a] = b;
                }
                None => {
                    owner.insert(corner, i);
                }
            }
        }
    }
    let mut areas: HashMap<usize, f64> = HashMap::new();
    for (i, wall) in inward.iter().enumerate() {
        *areas.entry(root(&mut parent, i)).or_default() += wall.area;
    }
    let Some(largest) = areas
        .into_iter()
        .max_by(|a, b| a.1.total_cmp(&b.1).then(b.0.cmp(&a.0)))
        .map(|(index, _)| index)
    else {
        return Vec::new();
    };
    inward
        .into_iter()
        .enumerate()
        .filter(|(i, _)| root(&mut parent, *i) == largest)
        .map(|(_, wall)| wall)
        .collect()
}

fn captured_size(cup: &[&Wall], area: f64, vocabulary: &SectionVocabulary) -> Option<f64> {
    vocabulary
        .sphere_sizes(Gender::Female)
        .into_iter()
        .filter(|&radius| {
            let outside: f64 = cup
                .iter()
                .filter(|wall| wall.radii.iter().all(|&r| r >= radius - IDENTIFY_LDU))
                .map(|wall| wall.area)
                .sum();
            outside >= CUP_CAPTURE * area
        })
        .max_by(f64::total_cmp)
}

fn cup_at(
    walls: &[Wall],
    points: &[Vec3],
    centre: Vec3,
    vocabulary: &SectionVocabulary,
) -> Option<Shell> {
    let cup = cup_walls(walls);
    let area: f64 = cup.iter().map(|w| w.area).sum();
    if area <= 0.0 {
        return None;
    }
    let inner = cup
        .iter()
        .flat_map(|w| w.radii)
        .fold(f64::INFINITY, f64::min);
    let outer = cup
        .iter()
        .flat_map(|w| w.radii)
        .fold(f64::NEG_INFINITY, f64::max);
    if area < CUP_SHARE * 4.0 * std::f64::consts::PI * inner * inner {
        return None;
    }
    let mut sum = [0.0; 3];
    let mut spread = [0.0; 3];
    let mut octants = BTreeSet::new();
    for wall in &cup {
        for k in 0..3 {
            sum[k] += wall.direction[k] * wall.area;
            spread[k] += wall.direction[k] * wall.direction[k] * wall.area;
        }
        octants.insert(wall.direction.map(|c| c > 0.0));
    }
    let flattest = spread.iter().copied().fold(f64::INFINITY, f64::min) / area;
    let resultant = length(sum) / area;
    let core = points
        .iter()
        .filter(|&&p| length(sub(p, centre)) < CORE * inner)
        .count() as f64;
    if octants.len() < CUP_OCTANTS
        || flattest < CUP_SPREAD
        || resultant >= CUP_RESULTANT
        || core >= CORE_SHARE * points.len() as f64
    {
        return None;
    }
    let size = captured_size(&cup, area, vocabulary);
    Some(Shell {
        centre,
        gender: Gender::Female,
        size,
        inner,
        outer,
        area,
        outward: 0.0,
    })
}

fn measure(facets: &[Facet], centre: Vec3, vocabulary: &SectionVocabulary) -> Option<Shell> {
    let walls = walls(facets, centre);
    if walls.is_empty() {
        return None;
    }
    let points = points_of(facets);
    ball_at(&walls, &points, centre, vocabulary)
        .or_else(|| cup_at(&walls, &points, centre, vocabulary))
}

pub fn shell_at(flat: &Flattened, centre: Vec3, vocabulary: &SectionVocabulary) -> Option<Shell> {
    measure(&facets(flat), centre, vocabulary)
}

pub fn shells(flat: &Flattened, vocabulary: &SectionVocabulary) -> Vec<Shell> {
    let facets = facets(flat);
    let mut found: Vec<Shell> = candidates(flat, &facets)
        .into_iter()
        .filter_map(|centre| measure(&facets, centre, vocabulary))
        .collect();
    brick_math::sort_by(&mut found, |a, b| b.area.total_cmp(&a.area));
    let mut kept: Vec<Shell> = Vec::new();
    for shell in found {
        let overlaps = kept
            .iter()
            .any(|other| length(sub(other.centre, shell.centre)) < other.inner.min(shell.inner));
        if !overlaps {
            kept.push(shell);
        }
    }
    brick_math::sort_by(&mut kept, |a, b| {
        a.centre
            .partial_cmp(&b.centre)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    kept
}
