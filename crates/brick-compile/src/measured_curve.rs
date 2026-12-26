use std::collections::HashSet;
use std::f64::consts::PI;

use brick_ldraw::exact_tree::compose_floats;
use brick_ldraw::library::Library;
use brick_math::trig::{atan2, cos, sin};

const LONG_EDGE_LDU: f64 = 8.0;
const PARALLEL_BISECTORS: f64 = 0.02;
const VOTE_CELLS: usize = 1000;
const VOTE_REACH_PER_EXTENT: f64 = 20.0;
const VOTE_WINDOW_CELLS: f64 = 2.0;
const RING_GAP_LDU: f64 = 2e-4;
const RING_SPREAD_LDU: f64 = 2e-4;
const RING_MIN_VERTICES: usize = 6;
const REFINE_PASSES: usize = 8;
const PLAN_FLAT_LDU: f64 = 1e-3;
const RADIAL_FACE: f64 = 1e-3;
const PARALLEL_FACE: f64 = 1e-4;
const SEARCH_FOLDERS: [&str; 2] = ["parts", "p"];
const FLOAT_IDENTITY: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub z: f64,
}

#[derive(Clone, Debug)]
pub struct MeasuredEnd {
    pub radial_angle: f64,
    pub outward: f64,
    pub face_offset_ldu: f64,
    pub face_across: [Point; 2],
    pub face_span_ldu: [f64; 2],
}

#[derive(Clone, Debug)]
pub struct CurveMeasurement {
    pub centre: Point,
    pub innermost_ring_ldu: f64,
    pub outermost_ring_ldu: f64,
    pub rings: usize,
    pub ring_vertices: usize,
    pub centreline_radius_ldu: f64,
    pub mirrored_ring_pairs: usize,
    pub ends: [MeasuredEnd; 2],
}

#[derive(Clone, Copy, Debug)]
struct Face {
    from: Point,
    to: Point,
    height: f64,
}

struct PartGeometry {
    xs: Vec<f64>,
    zs: Vec<f64>,
    bisectors: Vec<[f64; 3]>,
    faces: Vec<Face>,
}

pub fn js_hypot(values: &[f64]) -> f64 {
    let magnitudes: Vec<f64> = values.iter().map(|value| value.abs()).collect();
    if magnitudes.iter().any(|value| value.is_infinite()) {
        return f64::INFINITY;
    }
    if magnitudes.iter().any(|value| value.is_nan()) {
        return f64::NAN;
    }
    let max = magnitudes.iter().copied().fold(0.0, f64::max);
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0;
    let mut compensation = 0.0;
    for value in magnitudes {
        let normalized = value / max;
        let summand = normalized * normalized - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

fn hypot2(a: f64, b: f64) -> f64 {
    js_hypot(&[a, b])
}

type PlanKey = (u64, u64);

fn plan_key(x: f64, z: f64) -> PlanKey {
    let normal = |value: f64| if value == 0.0 { 0u64 } else { value.to_bits() };
    (normal(x), normal(z))
}

fn vertical_face(vertices: &[[f64; 3]]) -> Option<Face> {
    let mut ends: Option<(Point, Point)> = None;
    let mut farthest = 0.0;
    for a in vertices {
        for b in vertices {
            let distance = hypot2(b[0] - a[0], b[2] - a[2]);
            if distance > farthest {
                farthest = distance;
                ends = Some((Point { x: a[0], z: a[2] }, Point { x: b[0], z: b[2] }));
            }
        }
    }
    let (from, to) = ends?;
    if farthest == 0.0 {
        return None;
    }
    let tx = (to.x - from.x) / farthest;
    let tz = (to.z - from.z) / farthest;
    let flat = vertices
        .iter()
        .all(|v| ((v[0] - from.x) * tz - (v[2] - from.z) * tx).abs() <= PLAN_FLAT_LDU);
    let ys: Vec<f64> = vertices.iter().map(|v| v[1]).collect();
    let height = max_of(&ys) - min_of(&ys);
    (flat && height > 0.0).then_some(Face { from, to, height })
}

fn max_of(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::NEG_INFINITY, |a, b| {
        if a.is_nan() || b.is_nan() {
            f64::NAN
        } else {
            a.max(b)
        }
    })
}

fn min_of(values: &[f64]) -> f64 {
    values.iter().copied().fold(f64::INFINITY, |a, b| {
        if a.is_nan() || b.is_nan() {
            f64::NAN
        } else {
            a.min(b)
        }
    })
}

fn apply(m: &[f64; 12], p: [f64; 3]) -> [f64; 3] {
    let [a, b, c, d, e, f, g, h, i, x, y, z] = *m;
    [
        a * p[0] + b * p[1] + c * p[2] + x,
        d * p[0] + e * p[1] + f * p[2] + y,
        g * p[0] + h * p[1] + i * p[2] + z,
    ]
}

fn numbers(tokens: &[&str]) -> Vec<f64> {
    tokens
        .iter()
        .map(|token| token.parse().unwrap_or(f64::NAN))
        .collect()
}

fn source<'a, L: Library>(library: &'a L, reference: &str) -> Option<&'a str> {
    SEARCH_FOLDERS
        .iter()
        .map(|folder| format!("{folder}/{reference}"))
        .chain(std::iter::once(reference.to_string()))
        .find_map(|path| library.source(&path))
}

fn walk<L: Library>(
    library: &L,
    name: &str,
    world: &[f64; 12],
    missing: &mut Vec<String>,
    polygon: &mut dyn FnMut(Vec<[f64; 3]>),
) {
    let Some(text) = source(library, name) else {
        if !missing.iter().any(|known| known == name) {
            missing.push(name.to_string());
        }
        return;
    };
    for raw in text.split('\n') {
        let tokens: Vec<&str> = raw
            .strip_suffix('\r')
            .unwrap_or(raw)
            .split_whitespace()
            .collect();
        let Some((&kind, rest)) = tokens.split_first() else {
            continue;
        };
        match kind {
            "3" | "4" => {
                let count = if kind == "3" { 3 } else { 4 };
                let values = numbers(rest.get(1..1 + count * 3).unwrap_or(&[]));
                let vertices = values
                    .chunks(3)
                    .filter(|chunk| chunk.len() == 3)
                    .map(|chunk| apply(world, [chunk[0], chunk[1], chunk[2]]))
                    .collect();
                polygon(vertices);
            }
            "1" if rest.len() > 13 => {
                let n = numbers(&rest[1..13]);
                let local = [
                    n[3], n[4], n[5], n[6], n[7], n[8], n[9], n[10], n[11], n[0], n[1], n[2],
                ];
                let reference =
                    brick_ldraw::exact_tree::normalized_reference(&rest[13..].join(" "));
                walk(
                    library,
                    &reference,
                    &compose_floats(world, &local),
                    missing,
                    polygon,
                );
            }
            _ => {}
        }
    }
}

fn part_geometry<L: Library>(library: &L, part: &str) -> Result<PartGeometry, String> {
    let mut point_order: Vec<Point> = Vec::new();
    let mut point_seen: HashSet<PlanKey> = HashSet::new();
    let mut edge_order: Vec<(Point, Point)> = Vec::new();
    let mut edge_seen: HashSet<(PlanKey, PlanKey)> = HashSet::new();
    let mut faces = Vec::new();
    let mut missing = Vec::new();
    let root = format!("{part}.dat").to_lowercase();
    walk(
        library,
        &root,
        &FLOAT_IDENTITY,
        &mut missing,
        &mut |vertices| {
            for (index, vertex) in vertices.iter().enumerate() {
                let a = Point {
                    x: vertex[0],
                    z: vertex[2],
                };
                let key = plan_key(a.x, a.z);
                if point_seen.insert(key) {
                    point_order.push(a);
                }
                let next = vertices[(index + 1) % vertices.len()];
                let b = Point {
                    x: next[0],
                    z: next[2],
                };
                if hypot2(b.x - a.x, b.z - a.z) < LONG_EDGE_LDU {
                    continue;
                }
                let (ka, kb) = (plan_key(a.x, a.z), plan_key(b.x, b.z));
                let key = if ka <= kb { (ka, kb) } else { (kb, ka) };
                if edge_seen.insert(key) {
                    edge_order.push((a, b));
                }
            }
            if let Some(face) = vertical_face(&vertices) {
                faces.push(face);
            }
        },
    );
    if !missing.is_empty() {
        return Err(format!(
            "{part} needs files the library lacks: {}",
            missing.join(", ")
        ));
    }
    let bisectors = edge_order
        .iter()
        .map(|(a, b)| {
            let length = hypot2(b.x - a.x, b.z - a.z);
            let dx = (b.x - a.x) / length;
            let dz = (b.z - a.z) / length;
            [dx, dz, (dx * (a.x + b.x)) / 2.0 + (dz * (a.z + b.z)) / 2.0]
        })
        .collect();
    Ok(PartGeometry {
        xs: point_order.iter().map(|p| p.x).collect(),
        zs: point_order.iter().map(|p| p.z).collect(),
        bisectors,
        faces,
    })
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    brick_math::sort_by(&mut sorted, |a, b| {
        (a - b)
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    sorted.get(sorted.len() / 2).copied().unwrap_or(f64::NAN)
}

fn for_each_intersection(bisectors: &[[f64; 3]], visit: &mut dyn FnMut(f64, f64)) {
    for (i, a) in bisectors.iter().enumerate() {
        for b in &bisectors[i + 1..] {
            let det = a[0] * b[1] - a[1] * b[0];
            if det.abs() <= PARALLEL_BISECTORS {
                continue;
            }
            visit(
                (a[2] * b[1] - b[2] * a[1]) / det,
                (a[0] * b[2] - b[0] * a[2]) / det,
            );
        }
    }
}

fn voted_centre(geometry: &PartGeometry) -> Option<Point> {
    let (xs, zs) = (&geometry.xs, &geometry.zs);
    let mid_x = (max_of(xs) + min_of(xs)) / 2.0;
    let mid_z = (max_of(zs) + min_of(zs)) / 2.0;
    let extent = (max_of(xs) - min_of(xs)).max(max_of(zs) - min_of(zs));
    let reach = extent * VOTE_REACH_PER_EXTENT;
    let cell = (2.0 * reach) / VOTE_CELLS as f64;
    let mut votes = vec![0u32; VOTE_CELLS * VOTE_CELLS];
    let cell_of = |x: f64, z: f64| -> Option<usize> {
        let i = ((x - mid_x + reach) / cell).floor();
        let k = ((z - mid_z + reach) / cell).floor();
        let cells = VOTE_CELLS as f64;
        if !(i >= 0.0 && k >= 0.0 && i < cells && k < cells) {
            return None;
        }
        Some(i as usize * VOTE_CELLS + k as usize)
    };
    for_each_intersection(&geometry.bisectors, &mut |x, z| {
        if let Some(index) = cell_of(x, z) {
            votes[index] += 1;
        }
    });
    let mut best = 0;
    for index in 1..votes.len() {
        if votes[index] > votes[best] {
            best = index;
        }
    }
    if votes[best] == 0 {
        return None;
    }
    let peak_x = mid_x - reach + ((best / VOTE_CELLS) as f64 + 0.5) * cell;
    let peak_z = mid_z - reach + ((best % VOTE_CELLS) as f64 + 0.5) * cell;
    let window = VOTE_WINDOW_CELLS * cell;
    let mut near_x = Vec::new();
    let mut near_z = Vec::new();
    for_each_intersection(&geometry.bisectors, &mut |x, z| {
        if (x - peak_x).abs() <= window && (z - peak_z).abs() <= window {
            near_x.push(x);
            near_z.push(z);
        }
    });
    Some(Point {
        x: median(&near_x),
        z: median(&near_z),
    })
}

struct Rings {
    members: Vec<Vec<usize>>,
    radii: Vec<f64>,
}

fn axis_angle(geometry: &PartGeometry, centre: Point) -> f64 {
    let mut sum_x = 0.0;
    let mut sum_z = 0.0;
    for (x, z) in geometry.xs.iter().zip(&geometry.zs) {
        sum_x += x - centre.x;
        sum_z += z - centre.z;
    }
    atan2(sum_z, sum_x)
}

fn wrapped(angle: f64) -> f64 {
    atan2(sin(angle), cos(angle))
}

fn relative_angles(geometry: &PartGeometry, centre: Point) -> Vec<f64> {
    let axis = axis_angle(geometry, centre);
    geometry
        .xs
        .iter()
        .zip(&geometry.zs)
        .map(|(x, z)| wrapped(atan2(z - centre.z, x - centre.x) - axis))
        .collect()
}

fn clean_rings(geometry: &PartGeometry, centre: Point) -> Rings {
    let radius: Vec<f64> = geometry
        .xs
        .iter()
        .zip(&geometry.zs)
        .map(|(x, z)| hypot2(x - centre.x, z - centre.z))
        .collect();
    let angle = relative_angles(geometry, centre);
    let span = max_of(&angle) - min_of(&angle);
    let mut order: Vec<usize> = (0..radius.len()).collect();
    brick_math::sort_by(&mut order, |&a, &b| {
        (radius[a] - radius[b])
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut members: Vec<Vec<usize>> = Vec::new();
    let mut run: Vec<usize> = Vec::new();
    let close = |run: &mut Vec<usize>, members: &mut Vec<Vec<usize>>| {
        let radii: Vec<f64> = run.iter().map(|&i| radius[i]).collect();
        let angles: Vec<f64> = run.iter().map(|&i| angle[i]).collect();
        if run.len() >= RING_MIN_VERTICES
            && max_of(&angles) - min_of(&angles) >= span / 2.0
            && max_of(&radii) - min_of(&radii) <= RING_SPREAD_LDU
        {
            members.push(run.clone());
        }
        run.clear();
    };
    for &index in &order {
        if let Some(&last) = run.last() {
            if radius[index] - radius[last] > RING_GAP_LDU {
                close(&mut run, &mut members);
            }
        }
        run.push(index);
    }
    close(&mut run, &mut members);
    let radii = members
        .iter()
        .map(|ring| ring.iter().fold(0.0, |sum, &i| sum + radius[i]) / ring.len() as f64)
        .collect();
    Rings { members, radii }
}

fn shared_centre(geometry: &PartGeometry, rings: &Rings, near: Point) -> Point {
    let (mut xx, mut xz, mut zz, mut xs2, mut zs2) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for ring in &rings.members {
        let local: Vec<(f64, f64, f64)> = ring
            .iter()
            .map(|&i| {
                let x = geometry.xs[i] - near.x;
                let z = geometry.zs[i] - near.z;
                (x, z, x * x + z * z)
            })
            .collect();
        let count = local.len() as f64;
        let mean_x = local.iter().fold(0.0, |sum, p| sum + p.0) / count;
        let mean_z = local.iter().fold(0.0, |sum, p| sum + p.1) / count;
        let mean_s = local.iter().fold(0.0, |sum, p| sum + p.2) / count;
        for p in &local {
            let x = p.0 - mean_x;
            let z = p.1 - mean_z;
            let s = p.2 - mean_s;
            xx += x * x;
            xz += x * z;
            zz += z * z;
            xs2 += x * s;
            zs2 += z * s;
        }
    }
    let det = xx * zz - xz * xz;
    Point {
        x: near.x + (xs2 * zz - zs2 * xz) / det / 2.0,
        z: near.z + (zs2 * xx - xs2 * xz) / det / 2.0,
    }
}

fn mirrored_radius(radii: &[f64]) -> (f64, usize) {
    let mut midpoints = Vec::new();
    for (i, a) in radii.iter().enumerate() {
        for b in &radii[i + 1..] {
            midpoints.push((a + b) / 2.0);
        }
    }
    brick_math::sort_by(&mut midpoints, |a, b| {
        (a - b)
            .partial_cmp(&0.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let (mut best_from, mut best_to) = (0usize, 0usize);
    let mut from = 0usize;
    for to in 0..midpoints.len() {
        while midpoints[to] - midpoints[from] > RING_GAP_LDU {
            from += 1;
        }
        if to - from > best_to - best_from {
            best_from = from;
            best_to = to;
        }
    }
    let window = if midpoints.is_empty() {
        Vec::new()
    } else {
        midpoints[best_from..=best_to].to_vec()
    };
    (median(&window), best_to - best_from + 1)
}

struct RadialFace {
    angle: f64,
    direction: f64,
    offset: f64,
    weight: f64,
    face: Face,
}

fn radial_faces(faces: &[Face], centre: Point, axis: f64) -> Vec<RadialFace> {
    faces
        .iter()
        .filter_map(|face| {
            let mid_x = (face.from.x + face.to.x) / 2.0 - centre.x;
            let mid_z = (face.from.z + face.to.z) / 2.0 - centre.z;
            let distance = hypot2(mid_x, mid_z);
            let length = hypot2(face.to.x - face.from.x, face.to.z - face.from.z);
            let mut tx = (face.to.x - face.from.x) / length;
            let mut tz = (face.to.z - face.from.z) / length;
            if tx * mid_x + tz * mid_z < 0.0 {
                tx = -tx;
                tz = -tz;
            }
            let across = (tx * mid_z - tz * mid_x) / distance;
            if across.abs() > RADIAL_FACE {
                return None;
            }
            let angle = atan2(mid_z, mid_x) - axis;
            Some(RadialFace {
                angle: atan2(sin(angle), cos(angle)),
                direction: atan2(tz, tx),
                offset: tx * mid_z - tz * mid_x,
                weight: length * face.height,
                face: *face,
            })
        })
        .collect()
}

fn face_span(parallel: &[&RadialFace], centre: Point, direction: f64) -> [f64; 2] {
    let (tx, tz) = (cos(direction), sin(direction));
    let along = |point: Point| (point.x - centre.x) * tx + (point.z - centre.z) * tz;
    parallel
        .iter()
        .flat_map(|face| [along(face.face.from), along(face.face.to)])
        .fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], value| {
            [low.min(value), high.max(value)]
        })
}

fn measured_end(
    faces: &[RadialFace],
    extreme: &RadialFace,
    sign: f64,
    centre: Point,
) -> MeasuredEnd {
    let parallel: Vec<&RadialFace> = faces
        .iter()
        .filter(|face| wrapped(face.direction - extreme.direction).abs() <= PARALLEL_FACE)
        .collect();
    let weight = parallel.iter().fold(0.0, |sum, face| sum + face.weight);
    let direction = extreme.direction
        + parallel.iter().fold(0.0, |sum, face| {
            sum + wrapped(face.direction - extreme.direction) * face.weight
        }) / weight;
    let main = parallel
        .iter()
        .skip(1)
        .fold(parallel[0], |a, b| if b.weight > a.weight { b } else { a });
    MeasuredEnd {
        radial_angle: direction,
        outward: wrapped(direction + (sign * PI) / 2.0),
        face_offset_ldu: -sign * main.offset,
        face_across: [main.face.from, main.face.to],
        face_span_ldu: face_span(&parallel, centre, direction),
    }
}

pub fn measure_curve<L: Library>(
    library: &L,
    part: &str,
) -> Result<Option<CurveMeasurement>, String> {
    let geometry = part_geometry(library, part)?;
    let Some(voted) = voted_centre(&geometry) else {
        return Ok(None);
    };
    let mut centre = voted;
    let mut rings = clean_rings(&geometry, centre);
    let mut pass = 0;
    while pass < REFINE_PASSES && rings.members.len() > 1 {
        centre = shared_centre(&geometry, &rings, centre);
        rings = clean_rings(&geometry, centre);
        pass += 1;
    }
    if rings.members.len() < 2 {
        return Ok(None);
    }
    let faces = radial_faces(&geometry.faces, centre, axis_angle(&geometry, centre));
    let Some(first) = faces.first() else {
        return Ok(None);
    };
    let low = faces
        .iter()
        .skip(1)
        .fold(first, |a, b| if b.angle < a.angle { b } else { a });
    let high = faces
        .iter()
        .skip(1)
        .fold(first, |a, b| if b.angle > a.angle { b } else { a });
    let (radius, pairs) = mirrored_radius(&rings.radii);
    Ok(Some(CurveMeasurement {
        centre,
        innermost_ring_ldu: min_of(&rings.radii),
        outermost_ring_ldu: max_of(&rings.radii),
        rings: rings.members.len(),
        ring_vertices: rings.members.iter().map(Vec::len).sum(),
        centreline_radius_ldu: radius,
        mirrored_ring_pairs: pairs,
        ends: [
            measured_end(&faces, low, -1.0, centre),
            measured_end(&faces, high, 1.0, centre),
        ],
    }))
}
