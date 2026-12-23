use std::collections::BTreeSet;

use brick_connect::{Bounding, Connector, Gender, GenericMatch, Shape};
use brick_ldraw::flatten::Flattener;
use brick_ldraw::library::{Library, Lod};
use brick_math::affine::Vec3;
use serde_json::Value;

const SHELL_STEPS: [f64; 8] = [0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5];
const SHELL_THICKNESS: f64 = 0.1;
const SURROUNDING_OCTANTS: usize = 6;
const SPREAD_RESULTANT: f64 = 0.25;
const CORE: f64 = 0.6;
const CORE_SHARE: f64 = 0.25;
const LEAST_AXIS_SPREAD: f64 = 0.15;
const NO_DISTANCE: f64 = 1e-6;
pub const BALL_GROUPS_FILE: &str = "ball-groups.dat";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct BallGroups {
    groups: BTreeSet<(String, u64)>,
    declared: BTreeSet<(String, u64)>,
}

impl BallGroups {
    pub fn from_json(manifest: &Value) -> Self {
        let mut groups = Self::default();
        for entry in manifest["ballGroups"].as_array().into_iter().flatten() {
            if let (Some(group), Some(radius)) = (entry["group"].as_str(), entry["radius"].as_f64())
            {
                groups.insert(
                    group.to_string(),
                    radius,
                    entry["declaredFree"].as_bool().unwrap_or(false),
                );
            }
        }
        groups
    }

    pub fn insert(&mut self, group: String, radius: f64, declared_free: bool) {
        if declared_free {
            self.declared.insert((group.clone(), radius.to_bits()));
        }
        self.groups.insert((group, radius.to_bits()));
    }

    pub fn declared_free(&self, group: &str, radius: f64) -> bool {
        self.declared
            .contains(&(group.to_string(), radius.to_bits()))
    }

    pub fn extend(&mut self, other: &Self) {
        self.groups.extend(other.groups.iter().cloned());
        self.declared.extend(other.declared.iter().cloned());
    }

    pub fn pairs(&self, group: &str, radius: f64) -> bool {
        self.groups.contains(&(group.to_string(), radius.to_bits()))
    }
}

pub fn grouped_sphere(connector: &Connector) -> Option<(&str, Gender, f64)> {
    match connector.shape {
        Shape::Generic {
            gender,
            bounding: Bounding::Sphere { radius },
            matching: None | Some(GenericMatch::Size),
            free_placement: false,
        } if radius > 0.0 => Some((connector.group.as_deref()?, gender, radius)),
        _ => None,
    }
}

pub fn sphere_group(connector: &Connector) -> Option<(&str, Gender, f64)> {
    match connector.shape {
        Shape::Generic {
            gender,
            bounding: Bounding::Sphere { radius },
            matching: None | Some(GenericMatch::Size),
            ..
        } if radius > 0.0 => Some((connector.group.as_deref()?, gender, radius)),
        _ => None,
    }
}

struct Borrowed<'a, L: Library + ?Sized>(&'a L);

impl<L: Library + ?Sized> Library for Borrowed<'_, L> {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.source(path)
    }
}

pub fn part_points<L: Library + ?Sized>(library: &L, path: &str) -> Option<Vec<Vec3>> {
    let borrowed = Borrowed(library);
    let flattened = Flattener::new(&borrowed, Lod::Standard, &[])
        .flatten(path)
        .ok()?;
    Some(
        flattened
            .triangles
            .iter()
            .flat_map(|triangle| {
                let [a, b, c] = triangle.points;
                let centre = [0, 1, 2].map(|k| (a[k] + b[k] + c[k]) / 3.0);
                [a, b, c, centre]
            })
            .chain(flattened.hard_edges.iter().flatten().copied())
            .map(|[x, y, z]| [x, -y, z])
            .collect(),
    )
}

fn distance(a: Vec3, b: Vec3) -> f64 {
    let d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()
}

pub fn surrounds(points: &[Vec3], centre: Vec3, radius: f64) -> bool {
    let measured: Vec<(Vec3, f64)> = points
        .iter()
        .map(|&point| (point, distance(point, centre)))
        .filter(|&(_, d)| d > NO_DISTANCE)
        .collect();
    let mut best: (f64, Vec<(Vec3, f64)>) = (radius, Vec::new());
    for step in SHELL_STEPS {
        let shell = radius * step;
        let near: Vec<(Vec3, f64)> = measured
            .iter()
            .copied()
            .filter(|&(_, d)| (d - shell).abs() <= SHELL_THICKNESS * shell)
            .collect();
        if near.len() > best.1.len() {
            best = (shell, near);
        }
    }
    let (shell, near) = best;
    if near.is_empty() {
        return false;
    }
    let mut sum = [0.0; 3];
    let mut octants = BTreeSet::new();
    for &(point, d) in &near {
        let unit = [0, 1, 2].map(|k| (point[k] - centre[k]) / d);
        for k in 0..3 {
            sum[k] += unit[k];
        }
        octants.insert(unit.map(|c| c > 0.0));
    }
    let count = near.len() as f64;
    let mut spread = [0.0; 3];
    for &(point, d) in &near {
        for k in 0..3 {
            spread[k] += ((point[k] - centre[k]) / d).powi(2);
        }
    }
    let flattest = spread.iter().copied().fold(f64::INFINITY, f64::min) / count;
    let resultant = (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt() / count;
    let core = measured.iter().filter(|&&(_, d)| d < CORE * shell).count() as f64;
    octants.len() >= SURROUNDING_OCTANTS
        && flattest >= LEAST_AXIS_SPREAD
        && resultant < SPREAD_RESULTANT
        && core < CORE_SHARE * count
}

pub fn promote<L: Library + ?Sized>(
    library: &L,
    path: &str,
    groups: &BallGroups,
    connectors: &mut [Connector],
) {
    let paired_inside = |group: &str, gender: Gender, all: &[Connector]| {
        all.iter()
            .filter_map(sphere_group)
            .any(|(other, side, _)| other == group && side != gender)
    };
    let candidates: Vec<usize> = connectors
        .iter()
        .enumerate()
        .filter(|(_, connector)| {
            grouped_sphere(connector).is_some_and(|(group, gender, radius)| {
                groups.pairs(group, radius) && !paired_inside(group, gender, connectors)
            })
        })
        .map(|(index, _)| index)
        .collect();
    if candidates.is_empty() {
        return;
    }
    let Some(points) = part_points(library, path) else {
        return;
    };
    for index in candidates {
        let connector = &mut connectors[index];
        let Some((group, _, radius)) = grouped_sphere(connector) else {
            continue;
        };
        let centre = connector.placement.apply([0.0; 3]);
        if groups.declared_free(group, radius) || surrounds(&points, centre, radius) {
            if let Shape::Generic { free_placement, .. } = &mut connector.shape {
                *free_placement = true;
            }
        }
    }
}
