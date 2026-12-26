use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

use brick_layout::LatticePose;
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};

use crate::placed::RoadPlacement;
use crate::surface::{cos_of, sin_of, RoadSurface, HALF_STUD, NO_STUD, NO_TOP, STUD};

const SIXTEENTHS: i64 = SIXTEENTHS_PER_LDU as i64;

#[derive(Clone, Debug, Default)]
pub struct HeldColumns {
    pub min_x: i32,
    pub min_z: i32,
    pub columns: usize,
    pub rows: usize,
    pub start: Vec<u32>,
    pub spans: Vec<[i32; 2]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Edge {
    side: u8,
    line: i64,
    along: i64,
    high: i64,
    low: i64,
}

#[derive(Clone, Debug)]
struct Run {
    side: u8,
    line: i64,
    from: i64,
    to: i64,
    high: i64,
    low: i64,
}

#[derive(Clone, Debug, Default)]
pub struct CrossingEdges {
    runs: Vec<Run>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CrossingSnap {
    pub pose: LatticePose,
    pub track_joins: u32,
    pub road_cells: u32,
    centring: i64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Cell {
    Open,
    Blocked,
    Covered(i64),
}

const DX: [i64; 4] = [-1, 1, 0, 0];
const DZ: [i64; 4] = [0, 0, -1, 1];

fn rotate(rot: u8, x: i64, z: i64) -> (i64, i64) {
    let (cos, sin) = (cos_of(rot), sin_of(rot));
    (cos * x + sin * z, -sin * x + cos * z)
}

fn unrotate(rot: u8, x: i64, z: i64) -> (i64, i64) {
    let (cos, sin) = (cos_of(rot), sin_of(rot));
    (cos * x - sin * z, sin * x + cos * z)
}

fn index(surface: &RoadSurface, column: i64, row: i64) -> Option<usize> {
    (column >= 0 && row >= 0 && column < surface.columns as i64 && row < surface.rows as i64)
        .then(|| row as usize * surface.columns + column as usize)
}

fn road_at(placed: &RoadPlacement, x: i64, z: i64) -> Option<i64> {
    let (lx, lz) = unrotate(placed.rot, x - i64::from(placed.x), z - i64::from(placed.z));
    let surface = &placed.surface;
    let cell = index(
        surface,
        (lx - surface.min_x).div_euclid(STUD),
        (lz - surface.min_z).div_euclid(STUD),
    )?;
    if surface.road[cell] != 1 || surface.top[cell] == NO_TOP {
        return None;
    }
    Some(i64::from(placed.y_ldu) * SIXTEENTHS + i64::from(surface.top[cell]))
}

impl HeldColumns {
    fn spans_at(&self, x: i64, z: i64) -> Option<&[[i32; 2]]> {
        let column = (x - i64::from(self.min_x)).div_euclid(STUD);
        let row = (z - i64::from(self.min_z)).div_euclid(STUD);
        if column < 0 || row < 0 || column >= self.columns as i64 || row >= self.rows as i64 {
            return Some(&[]);
        }
        let cell = row as usize * self.columns + column as usize;
        let from = *self.start.get(cell)? as usize;
        let to = *self.start.get(cell + 1)? as usize;
        self.spans.get(from..to)
    }
}

impl CrossingEdges {
    pub fn of(surface: &RoadSurface, columns: &HeldColumns, across: [bool; 2]) -> CrossingEdges {
        let mut votes: BTreeMap<i64, usize> = BTreeMap::new();
        for row in 0..surface.rows {
            for column in 0..surface.columns {
                let cell = row * surface.columns + column;
                if surface.road[cell] != 1 || surface.top[cell] == NO_TOP {
                    continue;
                }
                let x = surface.min_x + column as i64 * STUD + HALF_STUD;
                let z = surface.min_z + row as i64 * STUD + HALF_STUD;
                for &[_, top] in columns.spans_at(x, z).unwrap_or(&[]) {
                    *votes
                        .entry(i64::from(surface.top[cell]) - i64::from(top))
                        .or_default() += 1;
                }
            }
        }
        let up = votes
            .into_iter()
            .max_by_key(|&(offset, count)| (count, Reverse(offset.abs())))
            .map_or(0, |(offset, _)| offset);
        let aligned = HeldColumns {
            spans: columns
                .spans
                .iter()
                .map(|&[bottom, top]| {
                    [
                        i32::try_from(i64::from(bottom) + up).unwrap_or(bottom),
                        i32::try_from(i64::from(top) + up).unwrap_or(top),
                    ]
                })
                .collect(),
            ..columns.clone()
        };
        let columns = &aligned;
        let mut edges = BTreeSet::new();
        for row in 0..surface.rows as i64 {
            for column in 0..surface.columns as i64 {
                let Some(cell) = index(surface, column, row) else {
                    continue;
                };
                if surface.road[cell] != 1 || surface.top[cell] == NO_TOP {
                    continue;
                }
                let high = i64::from(surface.top[cell]);
                for side in 0..4u8 {
                    let (dx, dz) = (DX[usize::from(side)], DZ[usize::from(side)]);
                    let mut low = high;
                    let (mut c, mut r) = (column, row);
                    loop {
                        let (nc, nr) = (c + dx, r + dz);
                        let x = surface.min_x + nc * STUD + HALF_STUD;
                        let z = surface.min_z + nr * STUD + HALF_STUD;
                        let next = index(surface, nc, nr);
                        let state = match next {
                            None => Cell::Open,
                            Some(n) => {
                                if surface.road[n] == 1 && i64::from(surface.top[n]) == high {
                                    Cell::Blocked
                                } else if let Some(spans) = columns.spans_at(x, z) {
                                    let mut top: Option<i64> = None;
                                    let mut blocked = false;
                                    for &[bottom, upper] in spans {
                                        if i64::from(bottom) > high {
                                            continue;
                                        }
                                        if i64::from(upper) > high {
                                            blocked = true;
                                        }
                                        top =
                                            Some(top.map_or(i64::from(upper), |t| {
                                                t.max(i64::from(upper))
                                            }));
                                    }
                                    match (blocked, top) {
                                        (true, _) => Cell::Blocked,
                                        (false, Some(top)) => Cell::Covered(top),
                                        (false, None) => Cell::Open,
                                    }
                                } else {
                                    Cell::Blocked
                                }
                            }
                        };
                        match state {
                            Cell::Open => {
                                let ex = surface.min_x + c * STUD + HALF_STUD;
                                let ez = surface.min_z + r * STUD + HALF_STUD;
                                let (line, along) = if dx != 0 {
                                    (ex + dx * HALF_STUD, ez)
                                } else {
                                    (ez + dz * HALF_STUD, ex)
                                };
                                edges.insert(Edge {
                                    side,
                                    line,
                                    along,
                                    high,
                                    low,
                                });
                                break;
                            }
                            Cell::Covered(top) => {
                                let axis = usize::from(dx == 0);
                                let studded = next.is_some_and(|n| {
                                    surface.stud[n] != NO_STUD && i64::from(surface.stud[n]) <= high
                                });
                                if !across[axis] || studded || top > low {
                                    break;
                                }
                                low = top;
                                c = nc;
                                r = nr;
                            }
                            Cell::Blocked => break,
                        }
                    }
                }
            }
        }
        let mut runs: Vec<Run> = Vec::new();
        for edge in edges {
            if let Some(last) = runs.last_mut() {
                if last.side == edge.side
                    && last.line == edge.line
                    && last.high == edge.high
                    && last.to == edge.along - HALF_STUD
                    && (last.low < last.high) == (edge.low < edge.high)
                {
                    last.to = edge.along + HALF_STUD;
                    last.low = last.low.min(edge.low);
                    continue;
                }
            }
            runs.push(Run {
                side: edge.side,
                line: edge.line,
                from: edge.along - HALF_STUD,
                to: edge.along + HALF_STUD,
                high: edge.high,
                low: edge.low,
            });
        }
        CrossingEdges { runs }
    }

    pub fn is_empty(&self) -> bool {
        self.runs.is_empty()
    }
}

impl Run {
    fn outside(&self, along: i64) -> (i64, i64) {
        let side = usize::from(self.side);
        let (dx, dz) = (DX[side], DZ[side]);
        if dx != 0 {
            (self.line + dx * HALF_STUD, along)
        } else {
            (along, self.line + dz * HALF_STUD)
        }
    }

    fn meets(&self, y_ldu: i64, other: i64) -> bool {
        let high = y_ldu * SIXTEENTHS + self.high;
        if self.low == self.high {
            other == high
        } else {
            other <= high && other >= y_ldu * SIXTEENTHS
        }
    }
}

fn world(pose: LatticePose, x: i64, z: i64) -> (i64, i64) {
    let (rx, rz) = rotate(pose.turn.index(), x, z);
    (i64::from(pose.x) + rx, i64::from(pose.z) + rz)
}

fn meeting_road<'a>(
    roads: &'a [&'a RoadPlacement],
    x: i64,
    z: i64,
    run: &Run,
    y_ldu: i64,
) -> Option<i64> {
    roads
        .iter()
        .filter_map(|placed| road_at(placed, x, z))
        .find(|&top| run.meets(y_ldu, top))
}

fn fit(
    edges: &CrossingEdges,
    surface: &RoadSurface,
    placed: &[&RoadPlacement],
    pose: LatticePose,
) -> Option<(u32, i64)> {
    let y = i64::from(pose.y_plates) * i64::from(PLATE_LDU);
    let mut count = 0u32;
    let mut centring = 0i64;
    for run in &edges.runs {
        let side = usize::from(run.side);
        let tangent = if DX[side] != 0 { (0, 1) } else { (1, 0) };
        let tangent = rotate(pose.turn.index(), tangent.0, tangent.1);
        let mut matched = 0u32;
        let mut anchor = None;
        let mut along = run.from + HALF_STUD;
        while along < run.to {
            let (lx, lz) = run.outside(along);
            let (x, z) = world(pose, lx, lz);
            if let Some(top) = meeting_road(placed, x, z, run, y) {
                matched += 1;
                if anchor.is_none() {
                    anchor = Some((x, z, along, top));
                }
            }
            along += STUD;
        }
        if let Some((x, z, along, top)) = anchor {
            count += matched;
            let same = |step: i64| {
                placed.iter().any(|p| {
                    road_at(p, x + tangent.0 * step * STUD, z + tangent.1 * step * STUD)
                        == Some(top)
                })
            };
            let mut before = 0i64;
            while same(-before - 1) {
                before += 1;
            }
            let mut after = 0i64;
            while same(after + 1) {
                after += 1;
            }
            let other_centre = 2 * (along + (after - before) * HALF_STUD);
            let own_centre = run.from + run.to;
            centring += (other_centre - own_centre).abs();
        }
    }
    if count == 0 {
        return None;
    }
    for row in 0..surface.rows {
        for column in 0..surface.columns {
            let cell = row * surface.columns + column;
            if surface.road[cell] != 1 {
                continue;
            }
            let (x, z) = world(
                pose,
                surface.min_x + column as i64 * STUD + HALF_STUD,
                surface.min_z + row as i64 * STUD + HALF_STUD,
            );
            let top = y * SIXTEENTHS + i64::from(surface.top[cell]);
            if placed.iter().any(|p| {
                road_at(p, x, z).is_some_and(|other| other >= y * SIXTEENTHS && other <= top)
            }) {
                return None;
            }
        }
    }
    Some((count, centring))
}

pub struct CrossingQuery<'a> {
    pub surface: &'a RoadSurface,
    pub edges: &'a CrossingEdges,
    pub cursor: LatticePose,
    pub track: Vec<(LatticePose, u32)>,
}

fn near(surface: &RoadSurface, cursor: LatticePose, pose: LatticePose) -> bool {
    let odd = !pose.turn.index().is_multiple_of(2);
    let (width, depth) = if odd {
        (surface.rows, surface.columns)
    } else {
        (surface.columns, surface.rows)
    };
    pose.x % STUD as i32 == 0
        && pose.z % STUD as i32 == 0
        && (i64::from(pose.x) - i64::from(cursor.x)).abs() * 2 <= width as i64 * STUD
        && (i64::from(pose.z) - i64::from(cursor.z)).abs() * 2 <= depth as i64 * STUD
}

pub(crate) fn crossing_snaps(
    placed: &[RoadPlacement],
    query: &CrossingQuery<'_>,
    joins: &dyn Fn(LatticePose) -> u32,
) -> Vec<CrossingSnap> {
    let surface = query.surface;
    let cursor = query.cursor;
    let reach = (surface.columns.max(surface.rows) as i64) * STUD * 2;
    let nearby: Vec<&RoadPlacement> = placed
        .iter()
        .filter(|p| {
            let extent = crate::placed::cell_extent(p);
            let (x, z) = (f64::from(cursor.x), f64::from(cursor.z));
            extent.max_x >= x - reach as f64
                && extent.min_x <= x + reach as f64
                && extent.max_z >= z - reach as f64
                && extent.min_z <= z + reach as f64
        })
        .collect();
    if nearby.is_empty() || query.edges.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<CrossingSnap> = Vec::new();
    for &(pose, track_joins) in &query.track {
        if !near(surface, cursor, pose) {
            continue;
        }
        if let Some((road_cells, centring)) = fit(query.edges, surface, &nearby, pose) {
            out.push(CrossingSnap {
                pose,
                track_joins,
                road_cells,
                centring,
            });
        }
    }
    if out.is_empty() {
        let mut tried: Vec<LatticePose> = Vec::new();
        for turn in brick_layout::QuarterTurn::ALL {
            let rot = turn.index();
            for run in &query.edges.runs {
                let side = usize::from(run.side);
                let normal = rotate(rot, DX[side], DZ[side]);
                let middle = (run.from + run.to) / 2;
                let (hx, hz) = if DX[side] != 0 {
                    (run.line, middle)
                } else {
                    (middle, run.line)
                };
                let held = rotate(rot, hx, hz);
                for p in &nearby {
                    for other in &p.surface.open_runs {
                        let other_normal = if other.across_x {
                            (other.outward, 0)
                        } else {
                            (0, other.outward)
                        };
                        let facing = rotate(p.rot, other_normal.0, other_normal.1);
                        if facing != (-normal.0, -normal.1) {
                            continue;
                        }
                        let other_middle = (other.from + other.to) / 2;
                        let (ox, oz) = if other.across_x {
                            (other.line, other_middle)
                        } else {
                            (other_middle, other.line)
                        };
                        let other_world = rotate(p.rot, ox, oz);
                        let x = i64::from(p.x) + other_world.0 - held.0;
                        let z = i64::from(p.z) + other_world.1 - held.1;
                        let (Ok(x), Ok(z)) = (i32::try_from(x), i32::try_from(z)) else {
                            continue;
                        };
                        let y_plates = if run.low == run.high {
                            let (ix, iz) = if other.across_x {
                                (
                                    other.line - other.outward * HALF_STUD,
                                    other.from + HALF_STUD,
                                )
                            } else {
                                (
                                    other.from + HALF_STUD,
                                    other.line - other.outward * HALF_STUD,
                                )
                            };
                            let inside = rotate(p.rot, ix, iz);
                            let Some(top) =
                                road_at(p, i64::from(p.x) + inside.0, i64::from(p.z) + inside.1)
                            else {
                                continue;
                            };
                            let y = top - run.high;
                            let plate = i64::from(PLATE_LDU) * SIXTEENTHS;
                            if y % plate != 0 {
                                continue;
                            }
                            let Ok(y) = i32::try_from(y / plate) else {
                                continue;
                            };
                            y
                        } else {
                            cursor.y_plates
                        };
                        let pose = LatticePose::new(x, z, y_plates, turn);
                        if !near(surface, cursor, pose) || tried.contains(&pose) {
                            continue;
                        }
                        tried.push(pose);
                        if let Some((road_cells, centring)) =
                            fit(query.edges, surface, &nearby, pose)
                        {
                            out.push(CrossingSnap {
                                pose,
                                track_joins: joins(pose),
                                road_cells,
                                centring,
                            });
                        }
                    }
                }
            }
        }
    }
    out.sort_by_key(|snap| {
        let turn = (snap.pose.turn.index() + 4 - cursor.turn.index()) % 4;
        let dx = i64::from(snap.pose.x) - i64::from(cursor.x);
        let dz = i64::from(snap.pose.z) - i64::from(cursor.z);
        (
            Reverse(snap.track_joins > 0),
            Reverse(snap.road_cells),
            Reverse(snap.track_joins),
            snap.centring,
            turn.min(4 - turn),
            dx * dx + dz * dz,
        )
    });
    out
}
