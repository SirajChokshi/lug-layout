use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BTreeSet;

use rustc_hash::FxHashSet;

use brick_layout::LatticePose;
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};

use crate::placed::{PlacedRoads, RoadIndex, RoadPlacement};
use crate::surface::OpenRun;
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
    bottom: i64,
    edge: i64,
}

#[derive(Clone, Debug)]
struct Run {
    side: u8,
    line: i64,
    from: i64,
    to: i64,
    high: i64,
    low: i64,
    bottom: i64,
    edge: i64,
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
                    let mut previous = high;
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
                                let mut bottom = low;
                                let mut edge = low;
                                let inner_is_road = c - dx == column && r - dz == row;
                                if low < high && previous > low && !inner_is_road {
                                    let at = |c: i64, r: i64| {
                                        columns
                                            .spans_at(
                                                surface.min_x + c * STUD + HALF_STUD,
                                                surface.min_z + r * STUD + HALF_STUD,
                                            )
                                            .unwrap_or(&[])
                                    };
                                    let outer = at(c, r);
                                    let inner = at(c - dx, r - dz);
                                    edge = low - (previous - low);
                                    bottom = outer
                                        .iter()
                                        .filter(|&&[_, t]| i64::from(t) == low)
                                        .map(|&[b, _]| i64::from(b))
                                        .min()
                                        .unwrap_or(low);
                                    loop {
                                        let below = outer
                                            .iter()
                                            .filter(|&&[b, t]| {
                                                i64::from(b) < bottom && i64::from(t) >= bottom
                                            })
                                            .max_by_key(|&&[b, t]| (t, -b));
                                        let Some(&[b, t]) = below else {
                                            break;
                                        };
                                        let support = i64::from(t) <= edge
                                            && inner.iter().any(|&[ib, it]| {
                                                it == t
                                                    && ib < it
                                                    && inner
                                                        .iter()
                                                        .any(|&[ab, at]| ab >= it && at > it)
                                            });
                                        if support {
                                            bottom = i64::from(t);
                                            break;
                                        }
                                        bottom = i64::from(b);
                                    }
                                    bottom = bottom.min(low);
                                    edge = edge.max(bottom);
                                }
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
                                    bottom,
                                    edge,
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
                                previous = low;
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
                    && last.low == edge.low
                    && last.bottom == edge.bottom
                    && last.edge == edge.edge
                {
                    last.to = edge.along + HALF_STUD;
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
                bottom: edge.bottom,
                edge: edge.edge,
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
        let base = y_ldu * SIXTEENTHS;
        let relative = other - base;
        relative == self.low
            || (self.low < self.high
                && (relative == self.bottom || (relative >= self.edge && relative <= self.low)))
    }
}

fn world(pose: LatticePose, x: i64, z: i64) -> (i64, i64) {
    let (rx, rz) = rotate(pose.turn.index(), x, z);
    (i64::from(pose.x) + rx, i64::from(pose.z) + rz)
}

struct NearbyRoads<'a> {
    roads: Vec<&'a RoadPlacement>,
    index: RoadIndex,
    scratch: RefCell<Vec<u32>>,
}

impl NearbyRoads<'_> {
    fn find(&self, x: i64, z: i64, test: impl Fn(i64) -> bool) -> Option<i64> {
        let mut scratch = self.scratch.borrow_mut();
        self.index
            .near(x as f64, x as f64, z as f64, z as f64, &mut scratch);
        scratch
            .iter()
            .filter_map(|&i| road_at(self.roads[i as usize], x, z))
            .find(|&top| test(top))
    }
}

fn meeting_road(roads: &NearbyRoads<'_>, x: i64, z: i64, run: &Run, y_ldu: i64) -> Option<i64> {
    roads.find(x, z, |top| run.meets(y_ldu, top))
}

fn fit(
    edges: &CrossingEdges,
    surface: &RoadSurface,
    placed: &NearbyRoads<'_>,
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
                placed
                    .find(
                        x + tangent.0 * step * STUD,
                        z + tangent.1 * step * STUD,
                        |other| other == top,
                    )
                    .is_some()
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
            if placed
                .find(x, z, |other| other >= y * SIXTEENTHS && other <= top)
                .is_some()
            {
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
    pub track: &'a dyn Fn() -> Vec<(LatticePose, u32)>,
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
    placed: &PlacedRoads,
    query: &CrossingQuery<'_>,
    joins: &dyn Fn(LatticePose) -> u32,
) -> Vec<CrossingSnap> {
    let surface = query.surface;
    let cursor = query.cursor;
    if query.edges.is_empty() {
        return Vec::new();
    }
    let reach = surface.reach_ldu() as f64;
    let (x, z) = (f64::from(cursor.x), f64::from(cursor.z));
    let mut found = Vec::new();
    placed
        .index
        .near(x - reach, x + reach, z - reach, z + reach, &mut found);
    found.sort_unstable();
    found.dedup();
    let mut roads = Vec::new();
    let mut extents = Vec::new();
    for i in found {
        let extent = placed.extents[i as usize];
        if extent.max_x >= x - reach
            && extent.min_x <= x + reach
            && extent.max_z >= z - reach
            && extent.min_z <= z + reach
        {
            roads.push(&placed.placements[i as usize]);
            extents.push(extent);
        }
    }
    if roads.is_empty() {
        return Vec::new();
    }
    let nearby = NearbyRoads {
        roads,
        index: RoadIndex::of(&extents),
        scratch: RefCell::new(Vec::new()),
    };
    let mut out: Vec<CrossingSnap> = Vec::new();
    for (pose, track_joins) in (query.track)() {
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
    {
        let mut tried: FxHashSet<LatticePose> = out.iter().map(|snap| snap.pose).collect();
        let mut facing_runs: [Vec<(&RoadPlacement, &OpenRun)>; 4] = Default::default();
        let direction = |normal: (i64, i64)| match normal {
            (-1, 0) => 0,
            (1, 0) => 1,
            (0, -1) => 2,
            _ => 3,
        };
        for &p in &nearby.roads {
            for other in &p.surface.open_runs {
                let other_normal = if other.across_x {
                    (other.outward, 0)
                } else {
                    (0, other.outward)
                };
                facing_runs[direction(rotate(p.rot, other_normal.0, other_normal.1))]
                    .push((p, other));
            }
        }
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
                for &(p, other) in &facing_runs[direction((-normal.0, -normal.1))] {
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
                    if !near(
                        surface,
                        cursor,
                        LatticePose::new(x, z, cursor.y_plates, turn),
                    ) {
                        continue;
                    }
                    let y_plates = {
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
                        let y = top - run.low;
                        let plate = i64::from(PLATE_LDU) * SIXTEENTHS;
                        let exact = if y % plate == 0 {
                            i32::try_from(y / plate).ok()
                        } else {
                            None
                        };
                        let current = run
                            .meets(i64::from(cursor.y_plates) * i64::from(PLATE_LDU), top)
                            .then_some(cursor.y_plates);
                        [current, exact.filter(|exact| Some(*exact) != current)]
                    };
                    for y_plates in y_plates.into_iter().flatten() {
                        let pose = LatticePose::new(x, z, y_plates, turn);
                        if !near(surface, cursor, pose) || !tried.insert(pose) {
                            continue;
                        }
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
    let mut tracked = 0;
    let mut road_only = 0;
    out.retain(|snap| {
        let count = if snap.track_joins > 0 {
            &mut tracked
        } else {
            &mut road_only
        };
        *count += 1;
        *count <= brick_layout::CANDIDATES
    });
    out
}

mod outline;
mod ramps;

pub use ramps::check;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Height {
    Lattice(i64),
    Unidentified(u64),
}

impl Height {
    fn of(y: f64) -> Self {
        match brick_math::identify::sixteenths(y) {
            Some(steps) => Self::Lattice(steps),
            None => Self::Unidentified((y + 0.0).to_bits()),
        }
    }

    fn ldu(self) -> f64 {
        match self {
            Self::Lattice(steps) => steps as f64 / SIXTEENTHS as f64,
            Self::Unidentified(bits) => f64::from_bits(bits),
        }
    }

    fn add(self, other: Self) -> Self {
        match (self, other) {
            (Self::Lattice(a), Self::Lattice(b)) => Self::Lattice(a.saturating_add(b)),
            _ => Self::of(self.ldu() + other.ldu()),
        }
    }

    fn sub(self, other: Self) -> Self {
        match (self, other) {
            (Self::Lattice(a), Self::Lattice(b)) => Self::Lattice(a.saturating_sub(b)),
            _ => Self::of(self.ldu() - other.ldu()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::SurfaceCells;

    fn right_edge(cells: &[Vec<[i32; 2]>]) -> Run {
        let n = cells.len();
        let mut top = vec![NO_TOP; n];
        let mut road = vec![0; n];
        top[0] = 24 * 16;
        road[0] = 1;
        let surface = RoadSurface::new(
            1,
            0,
            0,
            n,
            1,
            SurfaceCells {
                top,
                stud: vec![NO_STUD; n],
                road,
                occupied: vec![1; n],
            },
        )
        .unwrap();
        let mut columns = HeldColumns {
            columns: n,
            rows: 1,
            start: vec![0],
            ..HeldColumns::default()
        };
        for cell in cells {
            columns.spans.extend(cell);
            columns.start.push(columns.spans.len() as u32);
        }
        CrossingEdges::of(&surface, &columns, [true, false])
            .runs
            .into_iter()
            .find(|run| run.side == 1)
            .unwrap()
    }

    #[test]
    fn ramps_meet_roads_at_their_lower_surface_or_their_own_base() {
        let ramp = right_edge(&[
            vec![[0, 384]],
            vec![[0, 232]],
            vec![[0, 181]],
            vec![[0, 128], [128, 130]],
        ]);
        for height in [0, 80, 96, 128, 130] {
            assert!(ramp.meets(0, height), "{height}");
        }
        for height in [-16, 16, 32, 64, 160, 384] {
            assert!(!ramp.meets(0, height), "{height}");
        }
    }

    #[test]
    fn flat_steps_and_raised_ramps_reject_roads_below_their_ends() {
        let step = right_edge(&[vec![[0, 384]], vec![[128, 256]]]);
        assert!(step.meets(0, 256));
        assert!(!step.meets(0, 128));
        assert!(!step.meets(0, 192));

        let wide_step = right_edge(&[vec![[0, 384]], vec![[128, 256]], vec![[128, 256]]]);
        assert!(wide_step.meets(0, 256));
        assert!(!wide_step.meets(0, 128));

        let raised = right_edge(&[
            vec![[0, 128], [128, 384]],
            vec![[0, 128], [128, 304]],
            vec![[0, 128], [128, 256]],
            vec![[32, 128], [128, 208]],
        ]);
        assert!(raised.meets(0, 128));
        assert!(raised.meets(0, 160));
        assert!(!raised.meets(0, 0));
        assert!(!raised.meets(0, 32));
        assert!(!raised.meets(0, 144));
    }
}
