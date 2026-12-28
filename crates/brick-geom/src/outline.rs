use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use num_bigint::BigInt;

pub type PlanPoint = [i64; 2];

const COORDINATE_LIMIT: i64 = 1 << 40;
const FEWEST_CELLS_ACROSS: i64 = 32;
const MOST_CELLS_ACROSS: i64 = 1024;
const MOST_CELLS_FILLED: usize = 1 << 23;
const MOST_CHORDS_TRIED: usize = 1 << 21;

type Triangle = [PlanPoint; 3];
type Span = (Ratio, Ratio);

fn cross(a: [i64; 2], b: [i64; 2]) -> i128 {
    i128::from(a[0]) * i128::from(b[1]) - i128::from(a[1]) * i128::from(b[0])
}

fn from_to(a: PlanPoint, b: PlanPoint) -> [i64; 2] {
    [b[0] - a[0], b[1] - a[1]]
}

fn gcd(a: i128, b: i128) -> i128 {
    let (mut p, mut q) = (a.abs(), b.abs());
    while q != 0 {
        (p, q) = (q, p % q);
    }
    p
}

#[derive(Clone, Copy, Debug)]
struct Ratio {
    over: i128,
    under: i128,
}

impl Ratio {
    fn of(over: i128, under: i128) -> Ratio {
        if under < 0 {
            Ratio {
                over: -over,
                under: -under,
            }
        } else {
            Ratio { over, under }
        }
    }

    fn compare(self, other: Ratio) -> Ordering {
        let products = (
            self.over.checked_mul(other.under),
            other.over.checked_mul(self.under),
        );
        if let (Some(a), Some(b)) = products {
            return a.cmp(&b);
        }
        (BigInt::from(self.over) * other.under).cmp(&(BigInt::from(other.over) * self.under))
    }

    fn max(self, other: Ratio) -> Ratio {
        if self.compare(other) == Ordering::Less {
            other
        } else {
            self
        }
    }
}

fn joined(mut spans: Vec<Span>) -> Vec<Span> {
    spans.sort_by(|a, b| a.0.compare(b.0));
    let mut out: Vec<Span> = Vec::new();
    for (from, to) in spans {
        match out.last_mut() {
            Some(last) if from.compare(last.1) != Ordering::Greater => last.1 = last.1.max(to),
            _ => out.push((from, to)),
        }
    }
    out
}

fn without(spans: &[Span], cuts: &[Span]) -> Vec<Span> {
    let mut out = Vec::new();
    for &(from, to) in spans {
        let mut at = from;
        for &(low, high) in cuts {
            if high.compare(at) != Ordering::Greater {
                continue;
            }
            if low.compare(to) != Ordering::Less {
                break;
            }
            if low.compare(at) == Ordering::Greater {
                out.push((at, low));
            }
            at = high;
        }
        if at.compare(to) == Ordering::Less {
            out.push((at, to));
        }
    }
    out
}

struct Line {
    base: PlanPoint,
    along: [i64; 2],
    left: Vec<Span>,
    right: Vec<Span>,
}

impl Line {
    fn step_of(&self, point: PlanPoint) -> Ratio {
        let axis = usize::from(self.along[0] == 0);
        let steps = (point[axis] - self.base[axis]) / self.along[axis];
        Ratio::of(i128::from(steps), 1)
    }

    fn step_across(&self, from: PlanPoint, to: PlanPoint) -> Ratio {
        let edge = from_to(from, to);
        Ratio::of(
            cross(from_to(self.base, from), edge),
            cross(self.along, edge),
        )
    }

    fn chord(&self, triangle: &Triangle) -> Option<Span> {
        let sides = triangle.map(|corner| cross(self.along, from_to(self.base, corner)).signum());
        if !(sides.contains(&1) && sides.contains(&-1)) {
            return None;
        }
        let mut ends = (0..3).filter_map(|k| {
            let next = (k + 1) % 3;
            if sides[k] == 0 {
                Some(self.step_of(triangle[k]))
            } else if sides[k] * sides[next] < 0 {
                Some(self.step_across(triangle[k], triangle[next]))
            } else {
                None
            }
        });
        let (a, b) = (ends.next()?, ends.next()?);
        Some(if a.compare(b) == Ordering::Less {
            (a, b)
        } else {
            (b, a)
        })
    }

    fn corner(&self, step: Ratio) -> Corner {
        let shared = gcd(step.over, step.under);
        let (over, under) = (step.over / shared, step.under / shared);
        let along =
            |axis: usize| i128::from(self.base[axis]) * under + over * i128::from(self.along[axis]);
        Corner {
            over: [along(0), along(1)],
            under,
        }
    }

    fn ends_of(&self, (from, to): &Span) -> [PlanPoint; 2] {
        [self.corner(*from).nearest(), self.corner(*to).nearest()]
    }

    fn bare_on_one_side(&mut self) -> Vec<Span> {
        self.left = joined(std::mem::take(&mut self.left));
        self.right = joined(std::mem::take(&mut self.right));
        let mut bare = without(&self.left, &self.right);
        bare.append(&mut without(&self.right, &self.left));
        bare
    }

    fn boundary(self) -> Vec<Edge> {
        let back = self.along.map(|along| -along);
        let left = joined(self.left.clone());
        let right = joined(self.right.clone());
        let forward = without(&left, &right).into_iter().map(|(from, to)| Edge {
            from: self.corner(from),
            to: self.corner(to),
            heading: self.along,
        });
        let backward = without(&right, &left).into_iter().map(|(from, to)| Edge {
            from: self.corner(to),
            to: self.corner(from),
            heading: back,
        });
        forward.chain(backward).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Corner {
    over: [i128; 2],
    under: i128,
}

impl Corner {
    fn nearest(&self) -> PlanPoint {
        self.over.map(|over| {
            let half = if over < 0 { -self.under } else { self.under };
            ((2 * over + half) / (2 * self.under)) as i64
        })
    }
}

struct Edge {
    from: Corner,
    to: Corner,
    heading: [i64; 2],
}

fn plan_triangles(polygons: &[Vec<PlanPoint>]) -> Option<Vec<Triangle>> {
    let mut known = HashSet::new();
    let mut triangles = Vec::new();
    for polygon in polygons {
        let in_range = |value: &i64| (-COORDINATE_LIMIT..=COORDINATE_LIMIT).contains(value);
        if !polygon.iter().flatten().all(in_range) {
            return None;
        }
        let Some((&first, rest)) = polygon.split_first() else {
            continue;
        };
        for pair in rest.windows(2) {
            let turn = cross(from_to(first, pair[0]), from_to(first, pair[1]));
            let triangle = match turn.signum() {
                1 => [first, pair[0], pair[1]],
                -1 => [first, pair[1], pair[0]],
                _ => continue,
            };
            let mut corners = triangle;
            corners.sort_unstable();
            if known.insert(corners) {
                triangles.push(triangle);
            }
        }
    }
    Some(triangles)
}

fn edge_lines(triangles: &[Triangle]) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    let mut index = HashMap::new();
    for triangle in triangles {
        for k in 0..3 {
            let (from, to) = (triangle[k], triangle[(k + 1) % 3]);
            let edge = from_to(from, to);
            let shared = gcd(i128::from(edge[0]), i128::from(edge[1])) as i64;
            let sign = if edge[0] < 0 || (edge[0] == 0 && edge[1] < 0) {
                -shared
            } else {
                shared
            };
            let along = [edge[0] / sign, edge[1] / sign];
            let at = *index.entry((along, cross(along, from))).or_insert_with(|| {
                lines.push(Line {
                    base: from,
                    along,
                    left: Vec::new(),
                    right: Vec::new(),
                });
                lines.len() - 1
            });
            let line = &mut lines[at];
            let (start, end) = (line.step_of(from), line.step_of(to));
            if sign > 0 {
                line.left.push((start, end));
            } else {
                line.right.push((end, start));
            }
        }
    }
    lines
}

#[derive(Clone, Copy)]
struct Cells {
    low: PlanPoint,
    side: i64,
}

impl Cells {
    fn at(&self, value: i64, axis: usize) -> i64 {
        (value - self.low[axis]).div_euclid(self.side)
    }

    fn touching<'a>(&'a self, shape: &'a [PlanPoint]) -> impl Iterator<Item = [i64; 2]> + 'a {
        let across = shape.iter().map(|corner| corner[0]);
        let first = across.clone().min().map_or(0, |x| self.at(x - 1, 0));
        let last = across.max().map_or(-1, |x| self.at(x + 1, 0));
        (first..=last).flat_map(move |column| {
            let west = self.low[0] + column * self.side;
            let (low, high) = rows_between(shape, west - 1, west + self.side + 1);
            (self.at(low, 1)..=self.at(high, 1)).map(move |row| [column, row])
        })
    }
}

struct Grid {
    cells: Cells,
    triangles: HashMap<[i64; 2], Vec<usize>>,
}

impl Grid {
    fn new(triangles: &[Triangle]) -> Option<Grid> {
        let corners = || triangles.iter().flatten();
        let low = [0, 1].map(|axis| corners().map(|corner| corner[axis]).min());
        let high = [0, 1].map(|axis| corners().map(|corner| corner[axis]).max());
        let (low, high) = ([low[0]?, low[1]?], [high[0]?, high[1]?]);
        let across = (triangles.len().isqrt() as i64).clamp(FEWEST_CELLS_ACROSS, MOST_CELLS_ACROSS);
        let cells = Cells {
            low,
            side: (high[0] - low[0]).max(high[1] - low[1]) / across + 1,
        };
        let mut held: HashMap<[i64; 2], Vec<usize>> = HashMap::new();
        let mut filled = 0;
        for (at, triangle) in triangles.iter().enumerate() {
            for cell in cells.touching(triangle) {
                held.entry(cell).or_default().push(at);
                filled += 1;
            }
            if filled > MOST_CELLS_FILLED {
                return None;
            }
        }
        Some(Grid {
            cells,
            triangles: held,
        })
    }
}

fn rows_between(shape: &[PlanPoint], west: i64, east: i64) -> (i64, i64) {
    let (mut low, mut high) = (i64::MAX, i64::MIN);
    for (at, &a) in shape.iter().enumerate() {
        let b = shape[(at + 1) % shape.len()];
        let (a, b) = if a[0] <= b[0] { (a, b) } else { (b, a) };
        if b[0] < west || a[0] > east {
            continue;
        }
        let height = |x: i64| {
            let along = (x - a[0]) as f64 / (b[0] - a[0]) as f64;
            a[1] + (along * (b[1] - a[1]) as f64).round() as i64
        };
        let from = if a[0] < west { height(west) } else { a[1] };
        let to = if b[0] > east { height(east) } else { b[1] };
        low = low.min(from - 1).min(to - 1);
        high = high.max(from + 1).max(to + 1);
    }
    (low, high)
}

fn boundary_edges(triangles: &[Triangle]) -> Option<Vec<Edge>> {
    if triangles.is_empty() {
        return Some(Vec::new());
    }
    let grid = Grid::new(triangles)?;
    let mut tried = 0;
    let mut seen = vec![usize::MAX; triangles.len()];
    let mut edges = Vec::new();
    for (serial, mut line) in edge_lines(triangles).into_iter().enumerate() {
        for span in line.bare_on_one_side() {
            for cell in grid.cells.touching(&line.ends_of(&span)) {
                for &at in grid.triangles.get(&cell).into_iter().flatten() {
                    if seen[at] == serial {
                        continue;
                    }
                    seen[at] = serial;
                    tried += 1;
                    if let Some(chord) = line.chord(&triangles[at]) {
                        line.left.push(chord);
                        line.right.push(chord);
                    }
                }
            }
        }
        if tried > MOST_CHORDS_TRIED {
            return None;
        }
        edges.extend(line.boundary());
    }
    Some(edges)
}

fn clockwise_half(from: [i64; 2], to: [i64; 2]) -> bool {
    match cross(from, to).signum() {
        -1 => false,
        1 => true,
        _ => {
            let along =
                i128::from(from[0]) * i128::from(to[0]) + i128::from(from[1]) * i128::from(to[1]);
            along > 0
        }
    }
}

fn clockwise_from(back: [i64; 2], a: [i64; 2], b: [i64; 2]) -> Ordering {
    clockwise_half(back, a)
        .cmp(&clockwise_half(back, b))
        .then_with(|| cross(a, b).cmp(&0))
}

fn rings(edges: &[Edge]) -> Option<Vec<Vec<PlanPoint>>> {
    let mut leaving: HashMap<Corner, Vec<usize>> = HashMap::new();
    for (at, edge) in edges.iter().enumerate() {
        leaving.entry(edge.from).or_default().push(at);
    }
    let mut used = vec![false; edges.len()];
    let mut rings = Vec::new();
    for start in 0..edges.len() {
        if used[start] {
            continue;
        }
        let mut ring = Vec::new();
        let mut at = start;
        loop {
            used[at] = true;
            ring.push(edges[at].from.nearest());
            if edges[at].to == edges[start].from {
                break;
            }
            let back = edges[at].heading.map(|along| -along);
            at = leaving
                .get(&edges[at].to)?
                .iter()
                .copied()
                .filter(|&next| !used[next])
                .min_by(|&a, &b| clockwise_from(back, edges[a].heading, edges[b].heading))?;
        }
        rings.push(ring);
    }
    Some(rings)
}

pub fn outline(polygons: &[Vec<PlanPoint>]) -> Option<Vec<Vec<PlanPoint>>> {
    rings(&boundary_edges(&plan_triangles(polygons)?)?)
}

pub fn without_degenerate_points(mut points: Vec<PlanPoint>) -> Option<Vec<PlanPoint>> {
    let mut at = 0;
    while points.len() >= 3 && at < points.len() {
        let count = points.len();
        let previous = points[(at + count - 1) % count];
        let point = points[at];
        let next = points[(at + 1) % count];
        let into = from_to(previous, point);
        let out = from_to(point, next);
        let along =
            i128::from(into[0]) * i128::from(out[0]) + i128::from(into[1]) * i128::from(out[1]);
        if previous == point || (cross(into, out) == 0 && along < 0) {
            points.remove(at);
            at = at.saturating_sub(1);
        } else {
            at += 1;
        }
    }
    (points.len() >= 3).then_some(points)
}
