use std::collections::{BTreeMap, HashMap};

use brick_geom::circle::{covers_circle, span, ArcSpan, Bearing, Direction};
use brick_ldraw::flatten::{ExactTriangle, Triangle};
use brick_math::affine::Vec3;
use brick_math::exact::Exact;
use brick_math::identify::{identified, identifies, sixteenths, IDENTIFY_LDU};
use brick_math::trig::planar_length;

use super::solid::{plan_axes, RoundShape, RoundSurface};

const KEY_STEPS: f64 = 1.0 / IDENTIFY_LDU;
const COARSEST_CHORD_SQUARED: f64 = 2.0 - std::f64::consts::SQRT_2;
const AREA_TOLERANCE: f64 = 1e-9;
const AXES: [usize; 3] = [0, 1, 2];

type PointKey = [i64; 2];
type ChordKey = [PointKey; 2];
type LevelKey = (usize, i64, i64);
type CircleKey = (usize, i64, i64, i64);

#[derive(Clone, Debug, PartialEq)]
pub(super) struct FacetedRound {
    pub surface: RoundSurface,
    pub exact_center: Direction,
    pub ends: Option<(Exact, Exact)>,
}

#[derive(Clone, Copy, PartialEq)]
enum Facing {
    Unseen,
    Toward(f64),
    Mixed,
}

impl Facing {
    fn seen(self, sign: Option<f64>) -> Facing {
        match (self, sign) {
            (Facing::Unseen, Some(sign)) if sign != 0.0 => Facing::Toward(sign),
            (Facing::Toward(kept), Some(sign)) if kept == sign => self,
            _ => Facing::Mixed,
        }
    }

    fn known(self) -> Option<f64> {
        match self {
            Facing::Toward(sign) => Some(sign),
            Facing::Unseen | Facing::Mixed => None,
        }
    }
}

struct Chord {
    ends: [[f64; 2]; 2],
    normal: [f64; 2],
    sided: bool,
    pairs_at: [u8; 2],
    facets: Vec<usize>,
}

#[derive(Default)]
struct Level {
    low: f64,
    high: f64,
    chords: BTreeMap<ChordKey, Chord>,
}

struct Circle {
    axis: usize,
    center: [f64; 2],
    radius: f64,
    area: f64,
    arcs: Vec<ArcSpan>,
}

#[derive(Clone, Copy)]
struct Patch {
    area: f64,
    facing: Facing,
    piece: u16,
    at: f64,
}

fn key(value: f64) -> i64 {
    (identified(value) * KEY_STEPS).round() as i64
}

fn plan(axis: usize, point: Vec3) -> [f64; 2] {
    let (i, j) = plan_axes(axis);
    [point[i], point[j]]
}

fn point_key(point: [f64; 2]) -> PointKey {
    point.map(key)
}

fn normal(points: &[Vec3; 3]) -> Vec3 {
    let [a, b, c] = points;
    let e1 = AXES.map(|k| b[k] - a[k]);
    let e2 = AXES.map(|k| c[k] - a[k]);
    [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
    ]
}

fn wall_facet(axis: usize, points: &[Vec3; 3]) -> Option<([usize; 2], usize)> {
    let level = |k: usize| points[k][axis];
    let same = |a: usize, b: usize| (level(a) - level(b)).abs() <= IDENTIFY_LDU;
    let (pair, apex) = match (same(0, 1), same(1, 2), same(0, 2)) {
        (true, false, false) => ([0, 1], 2),
        (false, true, false) => ([1, 2], 0),
        (false, false, true) => ([0, 2], 1),
        _ => return None,
    };
    let at = |k: usize| point_key(plan(axis, points[k]));
    let stands_over_the_pair = at(apex) == at(pair[0]) || at(apex) == at(pair[1]);
    (at(pair[0]) != at(pair[1]) && stands_over_the_pair).then_some((pair, apex))
}

fn fitted_circle(points: &[[f64; 2]]) -> Option<([f64; 2], f64)> {
    let count = points.len() as f64;
    let mean = [0, 1].map(|k| points.iter().map(|p| p[k]).sum::<f64>() / count);
    let (mut uu, mut uv, mut vv, mut uz, mut vz) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for point in points {
        let (u, v) = (point[0] - mean[0], point[1] - mean[1]);
        let z = u * u + v * v;
        uu += u * u;
        uv += u * v;
        vv += v * v;
        uz += u * z;
        vz += v * z;
    }
    let determinant = uu * vv - uv * uv;
    if determinant <= 0.0 {
        return None;
    }
    let offset = [
        (uz * vv - vz * uv) / (2.0 * determinant),
        (vz * uu - uz * uv) / (2.0 * determinant),
    ];
    let center = [0, 1].map(|k| identified(mean[k] + offset[k]));
    let radius = identified(
        points
            .iter()
            .map(|p| planar_length(p[0] - center[0], p[1] - center[1]))
            .sum::<f64>()
            / count,
    );
    Some((center, radius))
}

fn looped(chords: &[(&ChordKey, &Chord)]) -> Option<Vec<[f64; 2]>> {
    let mut neighbours: HashMap<PointKey, Vec<(PointKey, [f64; 2])>> = HashMap::new();
    for (key, chord) in chords {
        neighbours
            .entry(key[0])
            .or_default()
            .push((key[1], chord.ends[1]));
        neighbours
            .entry(key[1])
            .or_default()
            .push((key[0], chord.ends[0]));
    }
    if neighbours.values().any(|found| found.len() != 2) {
        return None;
    }
    let (start, first) = chords.first().map(|(key, chord)| (key[0], chord.ends[0]))?;
    let mut points = vec![first];
    let (mut previous, mut here) = (start, start);
    loop {
        let (next, point) = neighbours[&here]
            .iter()
            .copied()
            .find(|(next, _)| *next != previous || here == start && points.len() == 1)?;
        if next == start {
            break;
        }
        points.push(point);
        (previous, here) = (here, next);
        if points.len() > chords.len() {
            return None;
        }
    }
    (points.len() == chords.len()).then_some(points)
}

fn winds_once(points: &[[f64; 2]], center: [f64; 2]) -> bool {
    let around = |k: usize| {
        let p = points[k % points.len()];
        [p[0] - center[0], p[1] - center[1]]
    };
    let mut turning = 0.0;
    let mut crossings = 0;
    for k in 0..points.len() {
        let (a, b) = (around(k), around(k + 1));
        let cross = a[0] * b[1] - a[1] * b[0];
        if cross == 0.0 || turning != 0.0 && cross.signum() != turning {
            return false;
        }
        turning = cross.signum();
        if (a[1] < 0.0) != (b[1] < 0.0) && a[0] + (b[0] - a[0]) * (-a[1] / (b[1] - a[1])) > 0.0 {
            crossings += 1;
        }
    }
    crossings == 1
}

fn polygon_area(points: &[[f64; 2]]) -> f64 {
    let doubled: f64 = (0..points.len())
        .map(|k| {
            let (a, b) = (points[k], points[(k + 1) % points.len()]);
            a[0] * b[1] - a[1] * b[0]
        })
        .sum();
    doubled.abs() / 2.0
}

fn bearing(point: [f64; 2], center: [f64; 2]) -> Bearing {
    Bearing::Raw([
        Exact::from_f64(point[0] - center[0]),
        Exact::from_f64(point[1] - center[1]),
    ])
}

fn exact_level(
    axis: usize,
    at: f64,
    facets: &[usize],
    triangles: &[Triangle],
    exact: &[Option<ExactTriangle>],
) -> Option<Exact> {
    let mut shared: Option<Exact> = None;
    for &facet in facets {
        let Some(points) = exact.get(facet).and_then(Option::as_ref) else {
            return sixteenths(at).map(|_| Exact::from_f64(at));
        };
        for (point, placed) in points.points().iter().zip(&triangles[facet].points) {
            if (placed[axis] - at).abs() > IDENTIFY_LDU {
                continue;
            }
            match &shared {
                Some(kept) if *kept != point[axis] => {
                    return sixteenths(at).map(|_| Exact::from_f64(at));
                }
                Some(_) => {}
                None => shared = Some(point[axis].clone()),
            }
        }
    }
    shared
}

fn faceted_wall(
    (axis, level): (usize, &Level),
    chords: &[(&ChordKey, &Chord)],
    triangles: &[Triangle],
    exact: &[Option<ExactTriangle>],
    pieces: &[u16],
) -> Option<(FacetedRound, Circle)> {
    if chords.iter().any(|(_, chord)| chord.pairs_at != [1, 1]) {
        return None;
    }
    let points = looped(chords)?;
    let (center, radius) = fitted_circle(&points)?;
    let on_circle =
        |p: &[f64; 2]| identifies(planar_length(p[0] - center[0], p[1] - center[1]) - radius);
    let reach = radius * COARSEST_CHORD_SQUARED.sqrt() + 2.0 * IDENTIFY_LDU;
    let round_enough = chords.iter().all(|(_, chord)| {
        let [a, b] = chord.ends;
        planar_length(a[0] - b[0], a[1] - b[1]) <= reach
    });
    if !points.iter().all(on_circle) || !round_enough || !winds_once(&points, center) {
        return None;
    }
    let arcs: Vec<ArcSpan> = chords
        .iter()
        .filter_map(|(_, chord)| span(chord.ends.map(|end| bearing(end, center)).to_vec()))
        .collect();
    if !covers_circle(&arcs) {
        return None;
    }
    let facing = chords
        .iter()
        .fold(Facing::Unseen, |facing, (_, chord)| {
            let middle = [0, 1].map(|k| (chord.ends[0][k] + chord.ends[1][k]) / 2.0 - center[k]);
            let outward = chord.normal[0] * middle[0] + chord.normal[1] * middle[1];
            facing.seen(chord.sided.then_some(outward.signum()))
        })
        .known();
    let facets: Vec<usize> = chords
        .iter()
        .flat_map(|(_, chord)| chord.facets.iter().copied())
        .collect();
    let end = |at: f64| exact_level(axis, at, &facets, triangles, exact);
    let round = FacetedRound {
        surface: RoundSurface {
            axis,
            center,
            shape: RoundShape::Wall {
                radius,
                from: level.low,
                to: level.high,
            },
            full: true,
            arcs: Some(arcs.clone()),
            facing,
            piece: pieces[facets[0]],
        },
        exact_center: center.map(Exact::from_f64),
        ends: end(level.low).zip(end(level.high)),
    };
    let circle = Circle {
        axis,
        center,
        radius,
        area: polygon_area(&points),
        arcs,
    };
    Some((round, circle))
}

fn components(level: &Level) -> Vec<Vec<(&ChordKey, &Chord)>> {
    let mut group_of: HashMap<PointKey, usize> = HashMap::new();
    let mut groups: Vec<Vec<(&ChordKey, &Chord)>> = Vec::new();
    for (key, chord) in &level.chords {
        let found = [
            group_of.get(&key[0]).copied(),
            group_of.get(&key[1]).copied(),
        ];
        let group = match found {
            [Some(a), Some(b)] if a != b => {
                let (kept, merged) = (a.min(b), a.max(b));
                let moved = std::mem::take(&mut groups[merged]);
                for (moved_key, _) in &moved {
                    group_of.insert(moved_key[0], kept);
                    group_of.insert(moved_key[1], kept);
                }
                groups[kept].extend(moved);
                kept
            }
            [Some(a), _] | [None, Some(a)] => a,
            [None, None] => {
                groups.push(Vec::new());
                groups.len() - 1
            }
        };
        group_of.insert(key[0], group);
        group_of.insert(key[1], group);
        groups[group].push((key, chord));
    }
    groups.retain(|group| !group.is_empty());
    for group in &mut groups {
        group.sort_by_key(|(key, _)| **key);
    }
    groups
}

fn walls(
    triangles: &[Triangle],
    exact: &[Option<ExactTriangle>],
    pieces: &[u16],
) -> Vec<(FacetedRound, Circle)> {
    let mut levels: BTreeMap<LevelKey, Level> = BTreeMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        for axis in AXES {
            let Some((pair, apex)) = wall_facet(axis, &triangle.points) else {
                continue;
            };
            let at = |k: usize| identified(triangle.points[k][axis]);
            let (low, high) = (at(pair[0]).min(at(apex)), at(pair[0]).max(at(apex)));
            let level = levels.entry((axis, key(low), key(high))).or_default();
            (level.low, level.high) = (low, high);
            let mut ends = pair.map(|k| plan(axis, triangle.points[k]));
            if point_key(ends[0]) > point_key(ends[1]) {
                ends.swap(0, 1);
            }
            let (i, j) = plan_axes(axis);
            let across = normal(&triangle.points);
            let chord = level
                .chords
                .entry(ends.map(point_key))
                .or_insert_with(|| Chord {
                    ends,
                    normal: [across[i], across[j]],
                    sided: true,
                    pairs_at: [0, 0],
                    facets: Vec::new(),
                });
            let agrees = chord.normal[0] * across[i] + chord.normal[1] * across[j] > 0.0;
            chord.sided &= !triangle.double_sided && agrees;
            let side = usize::from(at(pair[0]) > at(apex));
            chord.pairs_at[side] = chord.pairs_at[side].saturating_add(1);
            chord.facets.push(index);
        }
    }
    let mut found = Vec::new();
    for ((axis, _, _), level) in &levels {
        for chords in components(level) {
            found.extend(faceted_wall(
                (*axis, level),
                &chords,
                triangles,
                exact,
                pieces,
            ));
        }
    }
    found
}

fn flat_facet(axis: usize, points: &[Vec3; 3]) -> Option<f64> {
    let at = points[0][axis];
    points
        .iter()
        .all(|p| (p[axis] - at).abs() <= IDENTIFY_LDU)
        .then(|| identified(at))
}

fn faces(
    circles: &[Circle],
    rims: &HashMap<(usize, i64, PointKey), usize>,
    triangles: &[Triangle],
    pieces: &[u16],
) -> Vec<FacetedRound> {
    let mut patches: BTreeMap<(i64, usize, usize), Patch> = BTreeMap::new();
    for (index, triangle) in triangles.iter().enumerate() {
        for axis in AXES {
            let Some(at) = flat_facet(axis, &triangle.points) else {
                continue;
            };
            let points = triangle.points.map(|p| plan(axis, p));
            let on: [Option<usize>; 3] =
                points.map(|p| rims.get(&(axis, key(at), point_key(p))).copied());
            let mut held: Vec<usize> = on.iter().flatten().copied().collect();
            held.sort_unstable();
            held.dedup();
            let (inner, outer) = match held[..] {
                [only] => (only, only),
                [a, b] if circles[a].radius < circles[b].radius => (a, b),
                [a, b] => (b, a),
                _ => continue,
            };
            let center = circles[outer].center;
            let concentric = identifies(circles[inner].center[0] - center[0])
                && identifies(circles[inner].center[1] - center[1]);
            let at_center =
                |p: &[f64; 2]| identifies(p[0] - center[0]) && identifies(p[1] - center[1]);
            let elsewhere = points
                .iter()
                .zip(&on)
                .any(|(p, rim)| rim.is_none() && !(inner == outer && at_center(p)));
            if !concentric || elsewhere {
                continue;
            }
            let across = normal(&triangle.points);
            let patch = patches.entry((key(at), inner, outer)).or_insert(Patch {
                area: 0.0,
                facing: Facing::Unseen,
                piece: pieces[index],
                at,
            });
            patch.area += polygon_area(&points);
            patch.facing = patch
                .facing
                .seen((!triangle.double_sided).then_some(across[axis].signum()));
        }
    }
    let mut found = Vec::new();
    for (&(level, inner, outer), patch) in &patches {
        let (hole, rim) = (&circles[inner], &circles[outer]);
        let drawn = if inner == outer {
            rim.area
        } else {
            rim.area - hole.area
        };
        let ears = patches
            .get(&(level, outer, outer))
            .filter(|ears| inner != outer && ears.facing == patch.facing)
            .map_or(0.0, |ears| ears.area);
        let whole = |area: f64| (area - drawn).abs() <= AREA_TOLERANCE * drawn.max(1.0);
        if !whole(patch.area) && !whole(patch.area + ears) {
            continue;
        }
        found.push(FacetedRound {
            surface: RoundSurface {
                axis: rim.axis,
                center: rim.center,
                shape: RoundShape::Annulus {
                    inner: if inner == outer { 0.0 } else { hole.radius },
                    outer: rim.radius,
                    at: patch.at,
                },
                full: true,
                arcs: Some(rim.arcs.clone()),
                facing: patch.facing.known(),
                piece: patch.piece,
            },
            exact_center: rim.center.map(Exact::from_f64),
            ends: None,
        });
    }
    found
}

pub(super) fn faceted_rounds(
    triangles: &[Triangle],
    exact: &[Option<ExactTriangle>],
    pieces: &[u16],
) -> Vec<FacetedRound> {
    let mut rounds = Vec::new();
    let mut circles: Vec<Circle> = Vec::new();
    let mut circle_of: HashMap<CircleKey, usize> = HashMap::new();
    let mut rims: HashMap<(usize, i64, PointKey), usize> = HashMap::new();
    for (round, circle) in walls(triangles, exact, pieces) {
        let RoundShape::Wall { from, to, .. } = round.surface.shape else {
            continue;
        };
        let slot = (
            circle.axis,
            key(circle.center[0]),
            key(circle.center[1]),
            key(circle.radius),
        );
        let rim_points: Vec<PointKey> = circle
            .arcs
            .iter()
            .flat_map(|(low, high)| [low, high])
            .filter_map(|end| match end {
                Bearing::Raw(d) => Some(point_key([
                    d[0].to_f64() + circle.center[0],
                    d[1].to_f64() + circle.center[1],
                ])),
                Bearing::Turn(_) => None,
            })
            .collect();
        let axis = circle.axis;
        let index = *circle_of.entry(slot).or_insert_with(|| {
            circles.push(circle);
            circles.len() - 1
        });
        for at in [from, to] {
            for point in &rim_points {
                rims.insert((axis, key(at), *point), index);
            }
        }
        rounds.push(round);
    }
    rounds.extend(faces(&circles, &rims, triangles, pieces));
    rounds
}
