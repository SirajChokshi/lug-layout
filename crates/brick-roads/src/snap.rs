use std::cmp::Ordering;
use std::rc::Rc;

use crate::fit::RoadFit;
use crate::placed::{
    cell_extent, cell_extent_of, CellExtent, FitSource, PlacedRoads, RoadPlacement,
};
use crate::surface::{
    cos_of, sin_of, PoseError, RoadSurface, HALF_STUD, NO_TOP, QUARTER_TURNS, STUD,
};

pub const ANY_TURN: u32 = QUARTER_TURNS as u32;

const STUD_F: f64 = STUD as f64;
const HALF_STUD_F: f64 = HALF_STUD as f64;
const SIXTEENTHS_PER_LDU: i64 = brick_math::units::SIXTEENTHS_PER_LDU as i64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RoadSnap {
    pub x: i32,
    pub z: i32,
    pub rot: u8,
    pub met_cells: u32,
    pub joined_cells: u32,
    pub joined_road_cells: u32,
}

pub(crate) trait RestingHeights {
    fn resting_y_ldu(&self, x: i32, z: i32) -> i32;
}

#[derive(Clone, Copy)]
struct Candidate {
    snap: RoadSnap,
    distance: f64,
    turn: u32,
    y_ldu: i32,
    order: u32,
}

const FEWEST_TRIED_SLOTS: usize = 1 << 6;
const MOST_TRIED_SLOTS: usize = 1 << 16;
const FIT_MET: u8 = 1;
const CONTACT_JUDGED: u8 = 2;
const CONTACT_MET: u8 = 4;

const NO_FIT: RoadFit = RoadFit {
    met_cells: 0,
    equal_cells: 0,
    joined_cells: 0,
    joined_road_cells: 0,
    mismatched_cells: 0,
    overlapping_cells: 0,
};

#[derive(Clone, Copy)]
struct Tried {
    generation: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u8,
    judged: u8,
    fit: RoadFit,
}

impl Tried {
    fn fitted(&self) -> Option<RoadFit> {
        (self.judged & FIT_MET != 0).then_some(self.fit)
    }
}

struct TriedMemo {
    generation: u32,
    slots: Vec<Tried>,
    used: usize,
    full: bool,
}

impl Default for TriedMemo {
    fn default() -> TriedMemo {
        TriedMemo {
            generation: 1,
            slots: Vec::new(),
            used: 0,
            full: true,
        }
    }
}

const TRIED_EMPTY: Tried = Tried {
    generation: 0,
    x: 0,
    z: 0,
    y_ldu: 0,
    rot: 0,
    judged: 0,
    fit: NO_FIT,
};

fn tried_slot(x: i32, z: i32, rot: u8, slots: usize) -> usize {
    let mut hash = (x as u32).wrapping_mul(0x9e37_79b1);
    hash ^= (z as u32).wrapping_mul(0x85eb_ca77);
    hash ^= u32::from(rot).wrapping_mul(0xc2b2_ae3d);
    hash ^= hash >> 16;
    hash as usize & (slots - 1)
}

impl TriedMemo {
    fn size_for(&mut self, entries: usize) {
        let wanted = if entries == 0 {
            0
        } else {
            entries
                .saturating_mul(2)
                .next_power_of_two()
                .clamp(FEWEST_TRIED_SLOTS, MOST_TRIED_SLOTS)
        };
        if wanted == self.slots.len() {
            return;
        }
        self.slots = vec![TRIED_EMPTY; wanted];
        self.generation = 1;
        self.used = 0;
        self.full = wanted == 0;
    }

    fn next_query(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if self.generation == 0 {
            self.slots.fill(TRIED_EMPTY);
            self.generation = 1;
        }
        self.used = 0;
        self.full = self.slots.is_empty();
    }

    fn find(&self, x: i32, z: i32, rot: u8) -> usize {
        let mask = self.slots.len() - 1;
        let mut at = tried_slot(x, z, rot, self.slots.len());
        loop {
            let tried = &self.slots[at];
            if tried.generation != self.generation
                || (tried.x == x && tried.z == z && tried.rot == rot)
            {
                return at;
            }
            at = (at + 1) & mask;
        }
    }

    fn holds(&self, at: usize) -> bool {
        self.slots[at].generation == self.generation
    }

    fn insert(&mut self, at: usize, tried: Tried) {
        self.slots[at] = tried;
        self.used += 1;
        if (self.used + 1) * 2 > self.slots.len() {
            self.full = true;
        }
    }
}

#[derive(Default)]
pub(crate) struct SnapScratch {
    near: Vec<u32>,
    nearby: Vec<u32>,
    reachable: Vec<u32>,
    seen: Vec<u32>,
    stamp: u32,
    candidates: Vec<Candidate>,
    tried: TriedMemo,
    measuring: bool,
    pub snaps: Vec<RoadSnap>,
}

const MEASURED_CURSORS: usize = 24;

struct Counted;
impl RestingHeights for Counted {
    fn resting_y_ldu(&self, _: i32, _: i32) -> i32 {
        0
    }
}

impl FitSource for Counted {
    fn fit(&mut self, _: &RoadPlacement) -> Result<RoadFit, PoseError> {
        Ok(NO_FIT)
    }
    fn clean_fit(&mut self, _: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        Ok(None)
    }
    fn clean_contact(&mut self, _: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        Ok(None)
    }
    fn describe(
        &mut self,
        _: &RoadPlacement,
        _: Option<&dyn crate::meeting::Surroundings>,
        _: &mut crate::meeting::RoadMeeting,
    ) -> Result<(), PoseError> {
        Ok(())
    }
}

impl SnapScratch {
    #[cfg(test)]
    pub fn memo_slots(&self) -> usize {
        self.tried.slots.len()
    }

    pub fn size_memo(&mut self, roads: &PlacedRoads, held: Option<&Rc<RoadSurface>>) {
        let Some(held) =
            held.filter(|held| !roads.placements.is_empty() && held.columns > 0 && held.rows > 0)
        else {
            self.tried.size_for(0);
            return;
        };
        let mut measure = SnapScratch {
            measuring: true,
            ..SnapScratch::default()
        };
        measure.tried.size_for(MOST_TRIED_SLOTS);
        let mut most = 0usize;
        let samples = roads.placements.len().min(MEASURED_CURSORS);
        for sample in 0..samples {
            let extent = &roads.extents[sample * roads.placements.len() / samples];
            if !extent.is_finite() {
                continue;
            }
            let cursor_x = ((extent.min_x + extent.max_x) / 2.0 / STUD_F).round() * STUD_F;
            let cursor_z = ((extent.min_z + extent.max_z) / 2.0 / STUD_F).round() * STUD_F;
            let query = SnapQuery {
                surface: held,
                preferred_rot: 0,
                direction: 1,
                cursor_x,
                cursor_z,
                turns: ANY_TURN,
            };
            if road_snaps_near(roads, &mut Counted, &Counted, &query, &mut measure).is_ok() {
                most = most.max(measure.tried.used);
            }
        }
        self.tried.size_for(most.saturating_add(most / 4));
    }
}

pub(crate) fn plane_hypot(dx: f64, dz: f64) -> f64 {
    let x = dx.abs();
    let z = dz.abs();
    if x == f64::INFINITY {
        return x;
    }
    if z == f64::INFINITY {
        return z;
    }
    if x.is_nan() || z.is_nan() {
        return x + z;
    }
    let largest = if x > z { x } else { z };
    if largest == 0.0 {
        return largest;
    }
    let a = x / largest;
    let b = z / largest;
    (a * a + b * b).sqrt() * largest
}

fn quarter_turned(rot: u8, turns: i64) -> u8 {
    let quarter = i64::from(QUARTER_TURNS);
    (((i64::from(rot) + turns) % quarter + quarter) % quarter) as u8
}

fn better(candidate: &Candidate, best: &Candidate) -> bool {
    if candidate.snap.joined_road_cells != best.snap.joined_road_cells {
        return candidate.snap.joined_road_cells > best.snap.joined_road_cells;
    }
    if candidate.distance != best.distance {
        return candidate.distance < best.distance;
    }
    candidate.turn < best.turn
}

fn ranked(a: &Candidate, b: &Candidate) -> Ordering {
    if better(a, b) {
        Ordering::Less
    } else if better(b, a) {
        Ordering::Greater
    } else {
        a.order.cmp(&b.order)
    }
}

fn whole(ldu: f64) -> Option<i32> {
    (ldu.fract() == 0.0 && ldu >= f64::from(i32::MIN) && ldu <= f64::from(i32::MAX))
        .then_some(ldu as i32)
}

fn steps_between(from: f64, to: f64) -> u32 {
    ((to - from) / STUD_F).ceil().max(0.0) as u32
}

fn side_x(placed: &CellExtent, ghost: &CellExtent, index: u32, z_steps: u32) -> f64 {
    if index < 2 * z_steps {
        return if index.is_multiple_of(2) {
            placed.max_x - ghost.min_x
        } else {
            placed.min_x - ghost.max_x
        };
    }
    let step = f64::from((index - 2 * z_steps) / 2);
    placed.min_x - ghost.max_x + STUD_F + step * STUD_F
}

fn side_z(placed: &CellExtent, ghost: &CellExtent, index: u32, z_steps: u32) -> f64 {
    if index < 2 * z_steps {
        return placed.min_z - ghost.max_z + STUD_F + f64::from(index / 2) * STUD_F;
    }
    if (index - 2 * z_steps).is_multiple_of(2) {
        placed.max_z - ghost.min_z
    } else {
        placed.min_z - ghost.max_z
    }
}

fn keeps_cursor_along(
    placed: &CellExtent,
    ghost: &CellExtent,
    x: f64,
    z: f64,
    cursor_x: f64,
    cursor_z: f64,
) -> bool {
    let beside_x = x + ghost.min_x == placed.max_x || x + ghost.max_x == placed.min_x;
    if beside_x {
        z == cursor_z
    } else {
        x == cursor_x
    }
}

fn within(extent: &CellExtent, ghost: &CellExtent, x: f64, z: f64) -> bool {
    let width = ghost.max_x - ghost.min_x;
    let depth = ghost.max_z - ghost.min_z;
    x >= extent.min_x - width
        && x <= extent.max_x + width
        && z >= extent.min_z - depth
        && z <= extent.max_z + depth
}

pub(crate) struct SnapQuery<'a> {
    pub surface: &'a Rc<RoadSurface>,
    pub preferred_rot: u8,
    pub direction: i64,
    pub cursor_x: f64,
    pub cursor_z: f64,
    pub turns: u32,
}

struct Turned<'a> {
    query: &'a SnapQuery<'a>,
    turn: u32,
    rot: u8,
    ghost: CellExtent,
}

pub(crate) fn road_snaps_near(
    roads: &PlacedRoads,
    network: &mut dyn FitSource,
    heights: &dyn RestingHeights,
    query: &SnapQuery<'_>,
    scratch: &mut SnapScratch,
) -> Result<(), PoseError> {
    scratch.candidates.clear();
    scratch.snaps.clear();
    scratch.tried.next_query();
    for turn in 0..query.turns {
        let rot = quarter_turned(query.preferred_rot, query.direction * i64::from(turn));
        let ghost = cell_extent_of(query.surface, 0.0, 0.0, rot);
        let turned = Turned {
            query,
            turn,
            rot,
            ghost,
        };
        let width = ghost.max_x - ghost.min_x;
        let depth = ghost.max_z - ghost.min_z;
        roads.index.near(
            query.cursor_x - width,
            query.cursor_x + width,
            query.cursor_z - depth,
            query.cursor_z + depth,
            &mut scratch.near,
        );
        scratch.nearby.clear();
        for n in 0..scratch.near.len() {
            let placement = scratch.near[n];
            let extent = &roads.extents[placement as usize];
            if !within(extent, &ghost, query.cursor_x, query.cursor_z) {
                continue;
            }
            if !scratch.nearby.contains(&placement) {
                scratch.nearby.push(placement);
            }
        }
        for n in 0..scratch.nearby.len() {
            let placement = scratch.nearby[n] as usize;
            beside_extent(
                &turned,
                &roads.extents[placement],
                network,
                heights,
                scratch,
            )?;
            along_open_runs(
                &turned,
                &roads.placements[placement],
                network,
                heights,
                scratch,
            )?;
        }
    }
    scratch.candidates.sort_unstable_by(ranked);
    for c in 0..scratch.candidates.len() {
        let candidate = scratch.candidates[c];
        let snap = candidate.snap;
        if scratch
            .snaps
            .iter()
            .any(|other| other.x == snap.x && other.z == snap.z && other.rot == snap.rot)
        {
            continue;
        }
        let probe = RoadPlacement {
            id: -1,
            x: snap.x,
            z: snap.z,
            y_ldu: candidate.y_ldu,
            rot: snap.rot,
            surface: Rc::clone(query.surface),
        };
        if overlapping_road_cells(roads, &probe, u32::MAX, scratch) == 0 {
            scratch.snaps.push(snap);
        }
    }
    scratch.candidates.clear();
    Ok(())
}

fn consider(
    turned: &Turned<'_>,
    x: f64,
    z: f64,
    contact_with: Option<&CellExtent>,
    network: &mut dyn FitSource,
    heights: &dyn RestingHeights,
    scratch: &mut SnapScratch,
) -> Result<(), PoseError> {
    let Turned {
        query, ghost, rot, ..
    } = turned;
    let (cursor_x, cursor_z) = (query.cursor_x, query.cursor_z);
    let inside = cursor_x >= x + ghost.min_x
        && cursor_x <= x + ghost.max_x
        && cursor_z >= z + ghost.min_z
        && cursor_z <= z + ghost.max_z;
    if !inside {
        return Ok(());
    }
    let (Some(at_x), Some(at_z)) = (whole(x), whole(z)) else {
        return Err(PoseError::Lattice);
    };
    let contact = contact_with
        .is_some_and(|placed| keeps_cursor_along(placed, ghost, x, z, cursor_x, cursor_z));
    let remembered = !scratch.tried.full;
    if scratch.measuring {
        if remembered {
            let at = scratch.tried.find(at_x, at_z, *rot);
            if !scratch.tried.holds(at) {
                let counted = Tried {
                    generation: scratch.tried.generation,
                    x: at_x,
                    z: at_z,
                    rot: *rot,
                    ..TRIED_EMPTY
                };
                scratch.tried.insert(at, counted);
            }
        }
        return Ok(());
    }
    let at = if remembered {
        scratch.tried.find(at_x, at_z, *rot)
    } else {
        0
    };
    let tried = if remembered && scratch.tried.holds(at) {
        scratch.tried.slots[at]
    } else {
        let y_ldu = heights.resting_y_ldu(at_x, at_z);
        let probe = RoadPlacement {
            id: -1,
            x: at_x,
            z: at_z,
            y_ldu,
            rot: *rot,
            surface: Rc::clone(query.surface),
        };
        let fit = network.clean_fit(&probe)?;
        let judged = Tried {
            generation: scratch.tried.generation,
            x: at_x,
            z: at_z,
            y_ldu,
            rot: *rot,
            judged: if fit.is_some() { FIT_MET } else { 0 },
            fit: fit.unwrap_or(NO_FIT),
        };
        if remembered {
            scratch.tried.insert(at, judged);
        }
        judged
    };
    let y_ldu = tried.y_ldu;
    let fit = match tried.fitted() {
        Some(fit) => Some(fit),
        None if contact && tried.judged & CONTACT_JUDGED != 0 => {
            (tried.judged & CONTACT_MET != 0).then_some(tried.fit)
        }
        None if contact => {
            let probe = RoadPlacement {
                id: -1,
                x: at_x,
                z: at_z,
                y_ldu,
                rot: *rot,
                surface: Rc::clone(query.surface),
            };
            let met = network.clean_contact(&probe)?;
            if remembered {
                let slot = &mut scratch.tried.slots[at];
                slot.judged |= CONTACT_JUDGED;
                if let Some(met) = met {
                    slot.judged |= CONTACT_MET;
                    slot.fit = met;
                }
            }
            met
        }
        None => None,
    };
    let Some(fit) = fit else {
        return Ok(());
    };
    scratch.candidates.push(Candidate {
        snap: RoadSnap {
            x: at_x,
            z: at_z,
            rot: *rot,
            met_cells: fit.met_cells,
            joined_cells: fit.joined_cells,
            joined_road_cells: fit.joined_road_cells,
        },
        distance: plane_hypot(cursor_x - x, cursor_z - z),
        turn: turned.turn,
        y_ldu,
        order: scratch.candidates.len() as u32,
    });
    Ok(())
}

fn beside_extent(
    turned: &Turned<'_>,
    extent: &CellExtent,
    network: &mut dyn FitSource,
    heights: &dyn RestingHeights,
    scratch: &mut SnapScratch,
) -> Result<(), PoseError> {
    let ghost = &turned.ghost;
    let z_steps = steps_between(
        extent.min_z - ghost.max_z + STUD_F,
        extent.max_z - ghost.min_z,
    );
    let x_steps = steps_between(
        extent.min_x - ghost.max_x + STUD_F,
        extent.max_x - ghost.min_x,
    );
    for p in 0..2 * z_steps + 2 * x_steps {
        let x = side_x(extent, ghost, p, z_steps);
        let z = side_z(extent, ghost, p, z_steps);
        consider(turned, x, z, Some(extent), network, heights, scratch)?;
    }
    Ok(())
}

fn along_open_runs(
    turned: &Turned<'_>,
    placed: &RoadPlacement,
    network: &mut dyn FitSource,
    heights: &dyn RestingHeights,
    scratch: &mut SnapScratch,
) -> Result<(), PoseError> {
    let ghost = &turned.ghost;
    let (cursor_x, cursor_z) = (turned.query.cursor_x, turned.query.cursor_z);
    let cos = cos_of(placed.rot);
    let sin = sin_of(placed.rot);
    let (px, pz) = (i64::from(placed.x), i64::from(placed.z));
    for run in &placed.surface.open_runs {
        let (ax, az) = if run.across_x {
            (run.line, run.from)
        } else {
            (run.from, run.line)
        };
        let (bx, bz) = if run.across_x {
            (run.line, run.to)
        } else {
            (run.to, run.line)
        };
        let (normal_x, normal_z) = if run.across_x {
            (run.outward, 0)
        } else {
            (0, run.outward)
        };
        let world_normal_x = cos * normal_x + sin * normal_z;
        let world_normal_z = -sin * normal_x + cos * normal_z;
        let from_x = px + cos * ax + sin * az;
        let from_z = pz - sin * ax + cos * az;
        let to_x = px + cos * bx + sin * bz;
        let to_z = pz - sin * bx + cos * bz;
        let across_x = world_normal_x != 0;
        let outward = if across_x {
            world_normal_x
        } else {
            world_normal_z
        };
        let line = (if across_x { from_x } else { from_z }) as f64;
        let from = (if across_x {
            from_z.min(to_z)
        } else {
            from_x.min(to_x)
        }) as f64;
        let to = (if across_x {
            from_z.max(to_z)
        } else {
            from_x.max(to_x)
        }) as f64;
        let near = if across_x { ghost.min_x } else { ghost.min_z };
        let far = if across_x { ghost.max_x } else { ghost.max_z };
        let low_along = if across_x { ghost.min_z } else { ghost.min_x };
        let high_along = if across_x { ghost.max_z } else { ghost.max_x };
        let across = if outward > 0 { line - near } else { line - far };
        let cursor_along = if across_x { cursor_z } else { cursor_x };
        let first = from - high_along + STUD_F;
        let low = first.max(cursor_along - high_along);
        let high = (to - low_along - STUD_F).min(cursor_along - low_along);
        let mut along = first + ((low - first) / STUD_F).ceil() * STUD_F;
        while along <= high {
            if across_x {
                consider(turned, across, along, None, network, heights, scratch)?;
            } else {
                consider(turned, along, across, None, network, heights, scratch)?;
            }
            along += STUD_F;
        }
    }
    Ok(())
}

fn reachable_placements(
    roads: &PlacedRoads,
    reach: &CellExtent,
    scratch: &mut SnapScratch,
) -> usize {
    roads.index.near(
        reach.min_x,
        reach.max_x,
        reach.min_z,
        reach.max_z,
        &mut scratch.near,
    );
    if scratch.seen.len() < roads.placements.len() {
        scratch.seen.clear();
        scratch.seen.resize(roads.placements.len(), 0);
        scratch.stamp = 0;
    }
    scratch.stamp = scratch.stamp.wrapping_add(1);
    if scratch.stamp == 0 {
        scratch.seen.fill(0);
        scratch.stamp = 1;
    }
    scratch.reachable.clear();
    for n in 0..scratch.near.len() {
        let p = scratch.near[n] as usize;
        if scratch.seen[p] == scratch.stamp {
            continue;
        }
        scratch.seen[p] = scratch.stamp;
        if roads.extents[p].overlaps(reach.min_x, reach.max_x, reach.min_z, reach.max_z) {
            scratch.reachable.push(p as u32);
        }
    }
    scratch.reachable.len()
}

fn road_at_top(
    other: &RoadPlacement,
    min_x: f64,
    max_x: f64,
    min_z: f64,
    max_z: f64,
    top: i64,
) -> bool {
    let cos = cos_of(other.rot) as f64;
    let sin = sin_of(other.rot) as f64;
    let (ox, oz) = (f64::from(other.x), f64::from(other.z));
    let (from_x, to_x, from_z, to_z) = (min_x - ox, max_x - ox, min_z - oz, max_z - oz);
    let ax = cos * from_x - sin * from_z;
    let bx = cos * to_x - sin * to_z;
    let az = sin * from_x + cos * from_z;
    let bz = sin * to_x + cos * to_z;
    let surface = &other.surface;
    let (surface_x, surface_z) = (surface.min_x as f64, surface.min_z as f64);
    let from_column = ((ax.min(bx) - surface_x) / STUD_F).floor().max(0.0);
    let to_column =
        (((ax.max(bx) - surface_x) / STUD_F).ceil() - 1.0).min(surface.columns as f64 - 1.0);
    let from_row = ((az.min(bz) - surface_z) / STUD_F).floor().max(0.0);
    let to_row = (((az.max(bz) - surface_z) / STUD_F).ceil() - 1.0).min(surface.rows as f64 - 1.0);
    if to_column < from_column || to_row < from_row {
        return false;
    }
    let lift = i64::from(other.y_ldu) * SIXTEENTHS_PER_LDU;
    for row in from_row as usize..=to_row as usize {
        for column in from_column as usize..=to_column as usize {
            let cell = row * surface.columns + column;
            if surface.road[cell] != 1 {
                continue;
            }
            let cell_top = surface.top[cell];
            if cell_top != NO_TOP && lift + i64::from(cell_top) == top {
                return true;
            }
        }
    }
    false
}

fn road_under(
    roads: &PlacedRoads,
    reachable: &[u32],
    centre_x: f64,
    centre_z: f64,
    top: i64,
) -> bool {
    let (min_x, max_x) = (centre_x - HALF_STUD_F, centre_x + HALF_STUD_F);
    let (min_z, max_z) = (centre_z - HALF_STUD_F, centre_z + HALF_STUD_F);
    reachable.iter().any(|&p| {
        let p = p as usize;
        roads.extents[p].overlaps(min_x, max_x, min_z, max_z)
            && road_at_top(&roads.placements[p], min_x, max_x, min_z, max_z, top)
    })
}

pub(crate) fn overlapping_road_cells(
    roads: &PlacedRoads,
    held: &RoadPlacement,
    enough: u32,
    scratch: &mut SnapScratch,
) -> u32 {
    let reach = cell_extent(held);
    if reachable_placements(roads, &reach, scratch) == 0 {
        return 0;
    }
    let surface = &held.surface;
    let cos = cos_of(held.rot) as f64;
    let sin = sin_of(held.rot) as f64;
    let lift = i64::from(held.y_ldu) * SIXTEENTHS_PER_LDU;
    let (hx, hz) = (f64::from(held.x), f64::from(held.z));
    let mut overlapping = 0;
    for row in 0..surface.rows {
        for column in 0..surface.columns {
            let cell = row * surface.columns + column;
            if surface.road[cell] != 1 {
                continue;
            }
            let top = surface.top[cell];
            if top == NO_TOP {
                continue;
            }
            let local_x = (surface.min_x + column as i64 * STUD + HALF_STUD) as f64;
            let local_z = (surface.min_z + row as i64 * STUD + HALF_STUD) as f64;
            let centre_x = hx + cos * local_x + sin * local_z;
            let centre_z = hz - sin * local_x + cos * local_z;
            if road_under(
                roads,
                &scratch.reachable,
                centre_x,
                centre_z,
                lift + i64::from(top),
            ) {
                overlapping += 1;
            }
            if overlapping >= enough {
                return overlapping;
            }
        }
    }
    overlapping
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::RoadNetwork;
    use crate::surface::{SurfaceCells, NO_STUD};

    const PLATE_STUDS: usize = 32;

    struct Flat;
    impl RestingHeights for Flat {
        fn resting_y_ldu(&self, _: i32, _: i32) -> i32 {
            0
        }
    }

    fn layout(
        id: u32,
        wide: usize,
        deep: usize,
        present: impl Fn(usize, usize) -> bool,
    ) -> Rc<RoadSurface> {
        let (columns, rows) = (wide * PLATE_STUDS, deep * PLATE_STUDS);
        let n = columns * rows;
        let mut cells = SurfaceCells {
            top: vec![0; n],
            stud: vec![NO_STUD; n],
            road: vec![0u8; n],
            occupied: vec![0u8; n],
        };
        for r in 0..rows {
            for c in 0..columns {
                let i = r * columns + c;
                if !present(c / PLATE_STUDS, r / PLATE_STUDS) {
                    cells.top[i] = NO_TOP;
                    continue;
                }
                cells.occupied[i] = 1;
                let lane = (r % PLATE_STUDS, c % PLATE_STUDS);
                if (13..19).contains(&lane.0) || (13..19).contains(&lane.1) {
                    cells.road[i] = 1;
                } else {
                    cells.stud[i] = 0;
                }
            }
        }
        Rc::new(
            RoadSurface::new(
                id,
                -(columns as i32) * HALF_STUD as i32,
                -(rows as i32) * HALF_STUD as i32,
                columns,
                rows,
                cells,
            )
            .unwrap(),
        )
    }

    fn snaps_over(
        roads: &PlacedRoads,
        network: &mut RoadNetwork,
        held: &Rc<RoadSurface>,
        scratch: &mut SnapScratch,
        cursors: &[(i32, i32)],
    ) -> Vec<Vec<RoadSnap>> {
        let mut all = Vec::new();
        for &(x, z) in cursors {
            for preferred_rot in 0..QUARTER_TURNS {
                let query = SnapQuery {
                    surface: held,
                    preferred_rot,
                    direction: 1,
                    cursor_x: f64::from(x),
                    cursor_z: f64::from(z),
                    turns: ANY_TURN,
                };
                road_snaps_near(roads, network, &Flat, &query, scratch).unwrap();
                all.push(scratch.snaps.clone());
            }
        }
        all
    }

    #[test]
    fn finds_the_same_snaps_for_a_builder_layout_when_its_search_is_larger_than_the_remembered_poses(
    ) {
        let crossing = layout(1, 1, 1, |_, _| true);
        let held = layout(2, 6, 5, |c, r| r == 1 || c == 4 || (c == 0 && r > 1));
        let speck = layout(3, 1, 1, |c, r| c == 0 && r == 0);
        let mut placements = Vec::new();
        let mut id = 0;
        for row in -7..7 {
            for column in -7..7 {
                if (row + column) % 5 == 0 {
                    continue;
                }
                id += 1;
                placements.push(RoadPlacement {
                    id,
                    x: column * 640,
                    z: row * 640,
                    y_ldu: 0,
                    rot: (id % 4) as u8,
                    surface: Rc::clone(&crossing),
                });
            }
        }
        let mut network = RoadNetwork::new();
        for placement in &placements {
            network.add(placement).unwrap();
        }
        let roads = PlacedRoads::of(placements);
        let mut roomy = SnapScratch::default();
        roomy.size_memo(&roads, Some(&held));
        let mut cramped = SnapScratch::default();
        cramped.size_memo(&roads, Some(&speck));
        assert!(cramped.tried.slots.len() < roomy.tried.slots.len());
        let cursors = [(0, 0), (320, -640), (-1280, 960), (700, 300), (4100, -3900)];
        let expected = snaps_over(&roads, &mut network, &held, &mut roomy, &cursors);
        let found = snaps_over(&roads, &mut network, &held, &mut cramped, &cursors);
        assert!(expected.iter().any(|snaps| !snaps.is_empty()));
        assert_eq!(found, expected);
        let unremembered = snaps_over(
            &roads,
            &mut network,
            &held,
            &mut SnapScratch::default(),
            &cursors,
        );
        assert_eq!(unremembered, expected);
    }
}
