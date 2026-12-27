use brick_connect::{Mate, SnapShape, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS, ROUND};
use rustc_hash::FxHashMap;

use crate::slanted_exact::{
    composed_origin, lattice_axis, opposed, printed, printed_vector, seat as exact_seat, to_vector,
};
use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};

const AXES: usize = 3;
const MALE: u8 = 0;
const FEMALE: u8 = 1;
const JOIN_EPSILON_LDU: f64 = 1e-6;
const JOINT_REACH_LDU: f64 = 64.0;

pub type Vector = [f64; AXES];
pub type Turn = [[f64; AXES]; AXES];

pub const UNTURNED: Turn = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlantedConnector {
    pub origin: Vector,
    pub axis: Vector,
    pub shape: u32,
    pub gender: u8,
    pub instance: u32,
    pub owner: i32,
    pub slanted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rigid {
    pub turn: Turn,
    pub shift: Vector,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeatPose {
    pub x: i32,
    pub z: i32,
    pub y_plates: i32,
    pub rot: u8,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlantedSeat {
    pub frame: Rigid,
    pub pose: SeatPose,
    pub held_instance: u32,
    pub owner: i32,
    pub placed_instance: u32,
    pub wrapped: bool,
}

fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vector, b: Vector) -> Vector {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn sub(a: Vector, b: Vector) -> Vector {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn along(origin: Vector, axis: Vector, by: f64) -> Vector {
    [
        origin[0] + axis[0] * by,
        origin[1] + axis[1] * by,
        origin[2] + axis[2] * by,
    ]
}

pub fn turned(turn: &Turn, v: Vector) -> Vector {
    [dot(turn[0], v), dot(turn[1], v), dot(turn[2], v)]
}

fn quarter_turn(rot: u8) -> Turn {
    let (c, s) = match rot % 4 {
        0 => (1.0, 0.0),
        1 => (0.0, 1.0),
        2 => (-1.0, 0.0),
        _ => (0.0, -1.0),
    };
    [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]]
}

pub fn posed(connector: &SlantedConnector, pose: SeatPose) -> SlantedConnector {
    let turn = quarter_turn(pose.rot);
    let at = [
        f64::from(pose.x),
        f64::from(pose.y_plates * PLATE_LDU),
        f64::from(pose.z),
    ];
    let origin = turned(&turn, connector.origin);
    SlantedConnector {
        origin: [origin[0] + at[0], origin[1] + at[1], origin[2] + at[2]],
        axis: turned(&turn, connector.axis),
        ..*connector
    }
}

pub(crate) fn round_only(shape: &SnapShape) -> bool {
    shape.sections().all(|section| {
        matches!(
            section.code,
            ROUND | FLARE_JOINS_PREVIOUS | FLARE_JOINS_NEXT
        )
    })
}

thread_local! {
    static ENGAGEMENTS: std::cell::RefCell<std::collections::HashMap<(u32, u32, usize), Option<f64>>> =
        std::cell::RefCell::new(std::collections::HashMap::new());
}

fn engaged_offset(male: &SnapShape, female: &SnapShape) -> Option<f64> {
    let key = (
        male.length().to_bits() as u32,
        female.length().to_bits() as u32,
        (male as *const SnapShape as usize) ^ (female as *const SnapShape as usize).rotate_left(1),
    );
    if let Some(known) = ENGAGEMENTS.with_borrow(|cache| cache.get(&key).copied()) {
        return known;
    }
    let found = engaged_offset_now(male, female);
    ENGAGEMENTS.with_borrow_mut(|cache| cache.insert(key, found));
    found
}

fn engaged_offset_now(male: &SnapShape, female: &SnapShape) -> Option<f64> {
    if !round_only(male) || !round_only(female) {
        return None;
    }
    let offsets = Mate::new(male, female).offsets();
    let nearest = offsets
        .ranges()
        .iter()
        .map(|&[low, high]| 0.clamp(low, high))
        .min_by_key(|at| at.abs())?;
    Some(f64::from(nearest) / f64::from(SIXTEENTHS_PER_LDU))
}

fn pair(held: &SlantedConnector, placed: &SlantedConnector, shapes: &[SnapShape]) -> Option<f64> {
    if !held.slanted && !placed.slanted {
        return None;
    }
    let (male, female) = match (held.gender, placed.gender) {
        (MALE, FEMALE) => (held, placed),
        (FEMALE, MALE) => (placed, held),
        _ => return None,
    };
    engaged_offset(
        shapes.get(male.shape as usize)?,
        shapes.get(female.shape as usize)?,
    )
}

fn opposed_axes(held: Vector, placed: Vector) -> bool {
    if held.iter().any(|v| *v != 0.0) && (0..AXES).all(|k| held[k] == -placed[k]) {
        return true;
    }
    OPPOSED_AXES.with_borrow_mut(|known| {
        let key = [
            held[0].to_bits(),
            held[1].to_bits(),
            held[2].to_bits(),
            placed[0].to_bits(),
            placed[1].to_bits(),
            placed[2].to_bits(),
        ];
        if let Some(&answer) = known.get(&key) {
            return answer;
        }
        let answer = opposed(&printed_vector(held), &printed_vector(placed));
        if known.len() < OPPOSED_AXES_LIMIT {
            known.insert(key, answer);
        }
        answer
    })
}

const OPPOSED_AXES_LIMIT: usize = 4096;

thread_local! {
    static OPPOSED_AXES: std::cell::RefCell<std::collections::HashMap<[u64; 6], bool>> =
        std::cell::RefCell::new(std::collections::HashMap::with_capacity(OPPOSED_AXES_LIMIT));
}

fn joins(held: &SlantedConnector, placed: &SlantedConnector) -> Option<f64> {
    if dot(held.axis, placed.axis) >= 0.0 {
        return None;
    }
    let gap_f = sub(held.origin, placed.origin);
    let reach_f = dot(gap_f, gap_f).sqrt();
    if reach_f > JOINT_REACH_LDU {
        return None;
    }
    if !opposed_axes(held.axis, placed.axis) {
        return None;
    }
    let (male, female) = if held.gender == MALE {
        (held, placed)
    } else {
        (placed, held)
    };
    let l = dot(male.axis, male.axis).sqrt();
    let unit = [male.axis[0] / l, male.axis[1] / l, male.axis[2] / l];
    let g = sub(female.origin, male.origin);
    let reach = dot(g, unit);
    let across = along(g, unit, -reach);
    across
        .iter()
        .all(|v| v.abs() <= JOIN_EPSILON_LDU)
        .then_some(reach)
}

pub fn mated(held: &SlantedConnector, placed: &SlantedConnector, shapes: &[SnapShape]) -> bool {
    let Some(axial) = joins(held, placed) else {
        return false;
    };
    if pair(held, placed, shapes).is_none() {
        return false;
    };
    let (male, female) = if held.gender == MALE {
        (held, placed)
    } else {
        (placed, held)
    };
    let sixteenths = (axial * f64::from(SIXTEENTHS_PER_LDU)).round() as i32;
    let (Some(m), Some(f)) = (
        shapes.get(male.shape as usize),
        shapes.get(female.shape as usize),
    ) else {
        return false;
    };
    ENGAGED_OFFSETS.with_borrow_mut(|known| {
        known
            .entry((male.shape, female.shape))
            .or_insert_with(|| Mate::new(m, f).offsets())
            .contains(sixteenths)
    })
}

thread_local! {
    static ENGAGED_OFFSETS: std::cell::RefCell<
        std::collections::HashMap<(u32, u32), brick_connect::EngagedOffsets>,
    > = std::cell::RefCell::new(std::collections::HashMap::new());
}

#[cfg(test)]
thread_local! {
    static SEAT_TRANSFORMS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn seat_transform(held: &SlantedConnector, placed: &SlantedConnector, offset: f64) -> Rigid {
    #[cfg(test)]
    SEAT_TRANSFORMS.with(|count| count.set(count.get() + 1));
    exact_seat(
        &printed_vector(held.origin),
        &printed_vector(held.axis),
        &printed_vector(placed.origin),
        &printed_vector(placed.axis),
        &printed(offset),
    )
}

fn ray_distance(ray: &[f64; 6], at: Vector) -> f64 {
    let origin = [ray[0], ray[1], ray[2]];
    let direction = [ray[3], ray[4], ray[5]];
    let gap = sub(at, origin);
    let side = cross(gap, direction);
    (dot(side, side) / dot(direction, direction)).sqrt()
}

fn composed(outer: &Turn, inner: &Turn) -> Turn {
    let mut out = [[0.0; AXES]; AXES];
    for (r, row) in out.iter_mut().enumerate() {
        for (c, cell) in row.iter_mut().enumerate() {
            *cell = (0..AXES).map(|k| outer[r][k] * inner[k][c]).sum();
        }
    }
    out
}

fn stands_on(connector: &SlantedConnector, shapes: &[SnapShape]) -> bool {
    connector.gender == FEMALE
        && !connector.slanted
        && connector.axis[1] < 0.0
        && connector.axis[0] == 0.0
        && connector.axis[2] == 0.0
        && shapes.get(connector.shape as usize).is_some_and(round_only)
}

fn lattice_turn(turn: &Turn) -> Option<u8> {
    (0..4).find(|&rot| {
        let lattice = quarter_turn(rot);
        (0..AXES).all(|r| (0..AXES).all(|c| printed(turn[r][c]) == printed(lattice[r][c])))
    })
}

fn occupied(target: &SlantedConnector, nearby: Option<&CellIndex>, shapes: &[SnapShape]) -> bool {
    let Some(nearby) = nearby else {
        return false;
    };
    let mut taken = false;
    nearby.around(target.origin, |entry| {
        let c = &entry.connector;
        if !taken && c.owner != target.owner && mated(c, target, shapes) {
            taken = true;
        }
    });
    taken
}

fn placed_index(placed: &[SlantedConnector]) -> Option<CellIndex> {
    let first = placed.first()?.owner;
    if placed.iter().all(|c| c.owner == first) {
        return None;
    }
    let mut cells = CellIndex::empty();
    for connector in placed {
        cells.push(GridCell {
            connector: *connector,
            round: true,
        });
    }
    cells.index();
    Some(cells)
}

fn seat_representatives(held: &[SlantedConnector], held_turn: &Turn) -> Vec<SlantedConnector> {
    let mut representatives: Vec<SlantedConnector> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for connector in held {
        let oriented = SlantedConnector {
            origin: turned(held_turn, connector.origin),
            axis: turned(held_turn, connector.axis),
            ..*connector
        };
        let key = (
            oriented.axis.map(f64::to_bits),
            oriented.gender,
            oriented.shape,
        );
        if seen.insert(key) {
            representatives.push(oriented);
        }
    }
    representatives
}

pub fn slanted_seat(
    held: &[SlantedConnector],
    held_rot: u8,
    placed: &[SlantedConnector],
    ray: &[f64; 6],
    reach: f64,
    shapes: &[SnapShape],
) -> Option<SlantedSeat> {
    let held_turn = quarter_turn(held_rot);
    if held.iter().any(|c| stands_on(c, shapes)) {
        return None;
    }
    let representatives = seat_representatives(held, &held_turn);
    let nearby = placed_index(placed);
    let mut best: Option<((f64, f64), SlantedSeat)> = None;
    for target in placed {
        if !target.slanted {
            continue;
        }
        let distance = ray_distance(ray, target.origin);
        if distance > reach
            || best
                .as_ref()
                .is_some_and(|(nearest, _)| distance > nearest.0)
        {
            continue;
        }
        if occupied(target, nearby.as_ref(), shapes) {
            continue;
        }
        for oriented in &representatives {
            let Some((turned_away, candidate)) =
                seat_candidate(oriented, target, &held_turn, shapes)
            else {
                continue;
            };
            let rank = (distance, turned_away);
            if best.as_ref().is_none_or(|(nearest, _)| rank < *nearest) {
                best = Some((rank, candidate));
            }
        }
    }
    best.map(|(_, seat)| seat)
}

fn seat_candidate(
    oriented: &SlantedConnector,
    target: &SlantedConnector,
    held_turn: &Turn,
    shapes: &[SnapShape],
) -> Option<(f64, SlantedSeat)> {
    let offset = pair(oriented, target, shapes)?;
    let seat = seat_transform(oriented, target, offset);
    let turn = composed(&seat.turn, held_turn);
    let x = seat.shift[0].floor();
    let z = seat.shift[2].floor();
    let plates = (seat.shift[1] / f64::from(PLATE_LDU)).floor();
    let residual = [
        seat.shift[0] - x,
        seat.shift[1] - plates * f64::from(PLATE_LDU),
        seat.shift[2] - z,
    ];
    let direct =
        lattice_turn(&turn).filter(|_| residual.iter().all(|v| v.abs() <= JOIN_EPSILON_LDU));
    let candidate = SlantedSeat {
        frame: Rigid {
            turn: if direct.is_some() { UNTURNED } else { turn },
            shift: if direct.is_some() {
                [0.0; AXES]
            } else {
                residual
            },
        },
        pose: SeatPose {
            x: x as i32,
            z: z as i32,
            y_plates: plates as i32,
            rot: direct.unwrap_or(0),
        },
        held_instance: oriented.instance,
        owner: target.owner,
        placed_instance: target.instance,
        wrapped: direct.is_none(),
    };
    let turned_away = -(seat.turn[0][0] + seat.turn[1][1] + seat.turn[2][2]);
    Some((turned_away, candidate))
}

const MATRIX_FLOATS: usize = 12;

pub fn model_connector(
    matrix: &[f64; MATRIX_FLOATS],
    origin: Vector,
    axis: Vector,
    shape: u32,
    gender: u8,
    instance: u32,
) -> SlantedConnector {
    let lattice_matrix = matrix.iter().enumerate().all(|(k, v)| {
        if k % 4 == 3 {
            v.fract() == 0.0
        } else {
            *v == -1.0 || *v == 0.0 || *v == 1.0
        }
    });
    if lattice_matrix {
        let place = |v: Vector, shift: bool| {
            [0, 1, 2].map(|r| {
                matrix[r * 4] * v[0]
                    + matrix[r * 4 + 1] * v[1]
                    + matrix[r * 4 + 2] * v[2]
                    + if shift { matrix[r * 4 + 3] } else { 0.0 }
            })
        };
        let placed_axis = place(axis, false);
        return SlantedConnector {
            origin: place(origin, true),
            slanted: placed_axis.iter().filter(|&&v| v != 0.0).count() != 1,
            axis: placed_axis,
            shape,
            gender,
            instance,
            owner: -1,
        };
    }
    let axis = composed_origin(matrix, &printed_vector(axis), false);
    SlantedConnector {
        origin: to_vector(&composed_origin(matrix, &printed_vector(origin), true)),
        slanted: !lattice_axis(&axis),
        axis: to_vector(&axis),
        shape,
        gender,
        instance,
        owner: -1,
    }
}

fn inside_mated(a: &SlantedConnector, b: &SlantedConnector, shapes: &[SnapShape]) -> bool {
    #[cfg(test)]
    INSIDE_TRIES.with(|count| count.set(count.get() + 1));
    if a.instance == b.instance || a.gender == b.gender {
        return false;
    }
    let Some(axial) = joins(a, b) else {
        return false;
    };
    let (male, female) = if a.gender == MALE { (a, b) } else { (b, a) };
    let (Some(m), Some(f)) = (
        shapes.get(male.shape as usize),
        shapes.get(female.shape as usize),
    ) else {
        return false;
    };
    let sixteenths = (axial * f64::from(SIXTEENTHS_PER_LDU)).round() as i32;
    ENGAGED_OFFSETS.with_borrow_mut(|known| {
        known
            .entry((male.shape, female.shape))
            .or_insert_with(|| Mate::new(m, f).offsets())
            .contains(sixteenths)
    })
}

const MATE_CELL_LDU: f64 = 16.0;
const MATE_SLACK_LDU: f64 = 1e-3;
const ENGAGED_ROUNDING_LDU: f64 = 1.0;
const NO_FEMALE: u32 = u32::MAX;

fn cell_of(origin: Vector, cell: f64) -> [i64; AXES] {
    origin.map(|v| (v / cell).floor() as i64)
}

#[cfg(test)]
thread_local! {
    static INSIDE_TRIES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

struct Females {
    first: FxHashMap<[i64; AXES], u32>,
    next: Vec<u32>,
}

impl Females {
    fn of(all: &[SlantedConnector]) -> Self {
        let mut first = FxHashMap::default();
        let mut next = vec![NO_FEMALE; all.len()];
        for (at, connector) in all.iter().enumerate() {
            if connector.gender == MALE {
                continue;
            }
            let head = first
                .entry(cell_of(connector.origin, MATE_CELL_LDU))
                .or_insert(NO_FEMALE);
            next[at] = std::mem::replace(head, at as u32);
        }
        Self { first, next }
    }

    fn on_line(&self, male: &SlantedConnector, reach: f64, mut each: impl FnMut(usize)) {
        let length = dot(male.axis, male.axis).sqrt();
        if length.is_nan() || length <= 0.0 {
            return;
        }
        let unit = male.axis.map(|v| v / length);
        let lead = (0..AXES).fold(0, |best, k| {
            if unit[k].abs() > unit[best].abs() {
                k
            } else {
                best
            }
        });
        let cells = |k: usize, from: f64, to: f64| {
            let ends = [from, to].map(|by| male.origin[k] + unit[k] * by);
            let low = ends[0].min(ends[1]) - MATE_SLACK_LDU;
            let high = ends[0].max(ends[1]) + MATE_SLACK_LDU;
            (low / MATE_CELL_LDU).floor() as i64..=(high / MATE_CELL_LDU).floor() as i64
        };
        let [second, third] = [(lead + 1) % AXES, (lead + 2) % AXES];
        for slab in cells(lead, -reach, reach) {
            let edges = [slab, slab + 1]
                .map(|edge| (edge as f64 * MATE_CELL_LDU - male.origin[lead]) / unit[lead]);
            let from = (edges[0].min(edges[1]) - MATE_SLACK_LDU).max(-reach);
            let to = (edges[0].max(edges[1]) + MATE_SLACK_LDU).min(reach);
            for across in cells(second, from, to) {
                for beside in cells(third, from, to) {
                    let mut cell = [slab; AXES];
                    cell[second] = across;
                    cell[third] = beside;
                    let mut at = self.first.get(&cell).copied().unwrap_or(NO_FEMALE);
                    while at != NO_FEMALE {
                        each(at as usize);
                        at = self.next[at as usize];
                    }
                }
            }
        }
    }
}

pub fn open_connectors(all: Vec<SlantedConnector>, shapes: &[SnapShape]) -> Vec<SlantedConnector> {
    let mut closed = vec![false; all.len()];
    let reach = all
        .iter()
        .filter_map(|c| shapes.get(c.shape as usize))
        .map(SnapShape::length)
        .fold(0.0, f64::max)
        .min(JOINT_REACH_LDU)
        + ENGAGED_ROUNDING_LDU;
    let females = Females::of(&all);
    for (i, male) in all.iter().enumerate() {
        if male.gender != MALE {
            continue;
        }
        females.on_line(male, reach, |j| {
            if inside_mated(&all[i.min(j)], &all[i.max(j)], shapes) {
                closed[i] = true;
                closed[j] = true;
            }
        });
    }
    all.into_iter()
        .zip(closed)
        .filter_map(|(connector, closed)| {
            (!closed && shapes.get(connector.shape as usize).is_some_and(round_only))
                .then_some(connector)
        })
        .collect()
}

pub fn wrapper_shift(seat: &SlantedSeat, source_shift: Vector) -> Vector {
    let moved = turned(&seat.frame.turn, source_shift);
    [
        seat.frame.shift[0] + moved[0],
        seat.frame.shift[1] + moved[1],
        seat.frame.shift[2] + moved[2],
    ]
}

fn lattice_part(value: f64, step: f64) -> f64 {
    (value / step).round() * step
}

pub fn folded_shift(variant_shift: Vector) -> Vector {
    [
        variant_shift[0] - lattice_part(variant_shift[0], 1.0),
        variant_shift[1] - lattice_part(variant_shift[1], f64::from(PLATE_LDU)),
        variant_shift[2] - lattice_part(variant_shift[2], 1.0),
    ]
}

pub fn fold_moved(next: Vector, folded: Vector) -> bool {
    (0..AXES).any(|k| (next[k] - folded[k]).abs() > JOIN_EPSILON_LDU)
}

pub fn settled_pose(pose: SeatPose, variant_shift: Vector, folded: Vector) -> SeatPose {
    let left = sub(variant_shift, folded);
    SeatPose {
        x: pose.x - lattice_part(left[0], 1.0) as i32,
        z: pose.z - lattice_part(left[2], 1.0) as i32,
        y_plates: pose.y_plates
            - (lattice_part(left[1], f64::from(PLATE_LDU)) / f64::from(PLATE_LDU)) as i32,
        rot: pose.rot,
    }
}

#[derive(Debug, Clone, Copy)]
struct GridCell {
    connector: SlantedConnector,
    round: bool,
}

const EMPTY_BUCKET: Bucket = Bucket {
    cell: [0; AXES],
    start: u32::MAX,
    end: u32::MAX,
    near: 0,
};

const NEAR_START: u32 = u32::MAX - 1;

#[derive(Debug, Clone, Copy)]
struct Bucket {
    cell: [i32; AXES],
    start: u32,
    end: u32,
    near: u32,
}

#[derive(Debug, Clone, Default)]
struct CellIndex {
    cells: Vec<GridCell>,
    buckets: Vec<Bucket>,
    low: Vector,
    high: Vector,
}

fn grid_cell(origin: Vector) -> [i32; AXES] {
    cell_of(origin, JOINT_REACH_LDU).map(|c| c as i32)
}

fn bucket_slot(cell: [i32; AXES], mask: usize) -> usize {
    let mut h = (cell[0] as u32).wrapping_mul(0x9E37_79B1)
        ^ (cell[1] as u32).wrapping_mul(0x85EB_CA77)
        ^ (cell[2] as u32).wrapping_mul(0xC2B2_AE3D);
    h ^= h >> 15;
    (h as usize) & mask
}

impl CellIndex {
    fn empty() -> Self {
        Self {
            cells: Vec::new(),
            buckets: Vec::new(),
            low: [f64::INFINITY; AXES],
            high: [f64::NEG_INFINITY; AXES],
        }
    }

    fn push(&mut self, entry: GridCell) {
        for k in 0..AXES {
            self.low[k] = self.low[k].min(entry.connector.origin[k]);
            self.high[k] = self.high[k].max(entry.connector.origin[k]);
        }
        self.cells.push(entry);
    }

    fn index(&mut self) {
        let mut order: Vec<([i32; AXES], u32)> = self
            .cells
            .iter()
            .enumerate()
            .map(|(at, entry)| (grid_cell(entry.connector.origin), at as u32))
            .collect();
        order.sort_by_key(|&(cell, at)| (cell, at));
        let sorted: Vec<GridCell> = order
            .iter()
            .map(|&(_, at)| self.cells[at as usize])
            .collect();
        self.cells = sorted;
        let mut occupied = 0usize;
        let mut last = None;
        for &(cell, _) in &order {
            if last != Some(cell) {
                occupied += 1;
                last = Some(cell);
            }
        }
        let size = (occupied * 27 * 2).max(1).next_power_of_two();
        self.buckets = vec![EMPTY_BUCKET; size];
        let mask = size - 1;
        let mut occupied_cells = Vec::with_capacity(occupied);
        let mut at = 0usize;
        while at < order.len() {
            let cell = order[at].0;
            let start = at;
            while at < order.len() && order[at].0 == cell {
                at += 1;
            }
            let mut slot = bucket_slot(cell, mask);
            while self.buckets[slot].start != u32::MAX {
                slot = (slot + 1) & mask;
            }
            self.buckets[slot] = Bucket {
                cell,
                start: start as u32,
                end: at as u32,
                near: 0,
            };
            occupied_cells.push(cell);
        }
        for &[cx, cy, cz] in &occupied_cells {
            for dx in -1..=1 {
                for dy in -1..=1 {
                    for dz in -1..=1 {
                        let cell = [cx + dx, cy + dy, cz + dz];
                        let bit = ((1 - dx) * 9 + (1 - dy) * 3 + (1 - dz)) as u32;
                        let mut slot = bucket_slot(cell, mask);
                        loop {
                            if self.buckets[slot].start == u32::MAX {
                                self.buckets[slot] = Bucket {
                                    cell,
                                    start: NEAR_START,
                                    end: NEAR_START,
                                    near: 0,
                                };
                            }
                            if self.buckets[slot].cell == cell {
                                self.buckets[slot].near |= 1 << bit;
                                break;
                            }
                            slot = (slot + 1) & mask;
                        }
                    }
                }
            }
        }
    }

    fn bucket(&self, cell: [i32; AXES]) -> Option<Bucket> {
        if self.buckets.is_empty() {
            return None;
        }
        let mask = self.buckets.len() - 1;
        let mut slot = bucket_slot(cell, mask);
        loop {
            let bucket = self.buckets[slot];
            if bucket.start == u32::MAX {
                return None;
            }
            if bucket.cell == cell {
                return Some(bucket);
            }
            slot = (slot + 1) & mask;
        }
    }

    fn outside(&self, origin: Vector) -> bool {
        (0..AXES).any(|k| {
            origin[k] + JOINT_REACH_LDU < self.low[k] || origin[k] - JOINT_REACH_LDU > self.high[k]
        })
    }

    fn around(&self, origin: Vector, mut each: impl FnMut(&GridCell)) {
        let [cx, cy, cz] = grid_cell(origin);
        let Some(centre) = self.bucket([cx, cy, cz]) else {
            return;
        };
        let mut near = centre.near;
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    let occupied = near & 1 == 1;
                    near >>= 1;
                    if !occupied {
                        continue;
                    }
                    let Some(bucket) = self.bucket([cx + dx, cy + dy, cz + dz]) else {
                        continue;
                    };
                    for entry in &self.cells[bucket.start as usize..bucket.end as usize] {
                        each(entry);
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct SlantedGrid {
    cells: CellIndex,
    low: Vector,
    high: Vector,
    pose: SeatPose,
    slanted: bool,
}

impl SlantedGrid {
    pub fn bounds_of(connectors: &[SlantedConnector]) -> Self {
        let mut grid = Self {
            cells: CellIndex::empty(),
            low: [f64::INFINITY; AXES],
            high: [f64::NEG_INFINITY; AXES],
            pose: SeatPose {
                x: 0,
                z: 0,
                y_plates: 0,
                rot: 0,
            },
            slanted: false,
        };
        for local in connectors.iter().filter(|c| c.slanted) {
            for k in 0..AXES {
                grid.low[k] = grid.low[k].min(local.origin[k]);
                grid.high[k] = grid.high[k].max(local.origin[k]);
            }
            grid.slanted = true;
        }
        grid
    }

    pub fn posed_at(connectors: &[SlantedConnector], pose: SeatPose) -> Self {
        Self::posed_with(connectors, pose, None)
    }

    pub fn posed_with(
        connectors: &[SlantedConnector],
        pose: SeatPose,
        shapes: Option<&[SnapShape]>,
    ) -> Self {
        let mut grid = Self {
            cells: CellIndex::empty(),
            low: [f64::INFINITY; AXES],
            high: [f64::NEG_INFINITY; AXES],
            pose,
            slanted: false,
        };
        for local in connectors.iter().filter(|c| c.slanted) {
            let p = posed(local, pose);
            for k in 0..AXES {
                grid.low[k] = grid.low[k].min(p.origin[k]);
                grid.high[k] = grid.high[k].max(p.origin[k]);
            }
            grid.slanted = true;
            grid.cells.push(GridCell {
                connector: p,
                round: shapes
                    .is_none_or(|shapes| shapes.get(p.shape as usize).is_some_and(round_only)),
            });
        }
        grid.cells.index();
        grid
    }

    pub fn slanted(&self) -> bool {
        self.slanted
    }

    pub fn meets(&self, held_pose: SeatPose, placed: &SlantedGrid) -> bool {
        if !(self.slanted && placed.slanted) {
            return false;
        }
        let (held_low, held_high) = world_bounds(self, held_pose);
        !(0..AXES).any(|k| {
            held_high[k] + JOINT_REACH_LDU < placed.low[k]
                || placed.high[k] + JOINT_REACH_LDU < held_low[k]
        })
    }
}

fn shift_of(pose: SeatPose) -> Vector {
    [
        f64::from(pose.x),
        f64::from(pose.y_plates * PLATE_LDU),
        f64::from(pose.z),
    ]
}

fn world_bounds(grid: &SlantedGrid, pose: SeatPose) -> (Vector, Vector) {
    let turn = quarter_turn(pose.rot);
    let at = shift_of(pose);
    let a = turned(&turn, grid.low);
    let b = turned(&turn, grid.high);
    let mut low = [0.0; AXES];
    let mut high = [0.0; AXES];
    for k in 0..AXES {
        low[k] = a[k].min(b[k]) + at[k];
        high[k] = a[k].max(b[k]) + at[k];
    }
    (low, high)
}

#[derive(Debug, Clone, Copy)]
pub struct PosedSlanted {
    connector: SlantedConnector,
    local: Vector,
}

pub fn pose_slanted(
    held: &[SlantedConnector],
    held_pose: SeatPose,
    shapes: &[SnapShape],
    out: &mut Vec<PosedSlanted>,
) {
    out.clear();
    out.extend(
        held.iter()
            .filter(|local| {
                local.slanted && shapes.get(local.shape as usize).is_some_and(round_only)
            })
            .map(|local| PosedSlanted {
                connector: posed(local, held_pose),
                local: local.origin,
            }),
    );
}

pub fn slanted_mates(
    held: &[PosedSlanted],
    held_grid: &SlantedGrid,
    held_pose: SeatPose,
    placed: &SlantedGrid,
    shapes: &[SnapShape],
    mut each: impl FnMut(&SlantedConnector, &SlantedConnector, Vector, Vector),
) {
    if !held_grid.meets(held_pose, placed) {
        return;
    }
    for held_cell in held {
        let h = &held_cell.connector;
        if !h.slanted {
            continue;
        }
        let mut visit = |placed_cell: &GridCell| {
            let p = &placed_cell.connector;
            if h.gender == p.gender
                || !placed_cell.round
                || (h.origin[0] - p.origin[0]).abs() > JOINT_REACH_LDU
                || (h.origin[1] - p.origin[1]).abs() > JOINT_REACH_LDU
                || (h.origin[2] - p.origin[2]).abs() > JOINT_REACH_LDU
            {
                return;
            }
            if mated(h, p, shapes) {
                let back = SeatPose {
                    x: 0,
                    z: 0,
                    y_plates: 0,
                    rot: (4 - placed.pose.rot % 4) % 4,
                };
                let shift = shift_of(placed.pose);
                let local = turned(
                    &quarter_turn(back.rot),
                    [
                        p.origin[0] - shift[0],
                        p.origin[1] - shift[1],
                        p.origin[2] - shift[2],
                    ],
                );
                each(h, p, held_cell.local, local);
            }
        };
        if !placed.cells.outside(h.origin) {
            placed.cells.around(h.origin, &mut visit);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::{FaceSection, CAP_FAR, CAP_ROOT};

    fn shape(cap: u8, sections: &[(f64, f64)]) -> SnapShape {
        SnapShape::new(
            cap,
            false,
            None,
            sections
                .iter()
                .map(|&(size, length)| FaceSection {
                    code: ROUND,
                    size,
                    length,
                })
                .collect::<Vec<_>>()
                .as_slice(),
        )
        .expect("a round shape")
    }

    fn shapes() -> Vec<SnapShape> {
        vec![
            shape(CAP_FAR, &[(5.0, 2.0), (6.0, 5.0)]),
            shape(CAP_ROOT, &[(5.0, 2.0), (6.0, 5.0)]),
        ]
    }

    fn socket() -> SlantedConnector {
        SlantedConnector {
            origin: [-15.552, 31.0, 0.0],
            axis: [-0.9854312211386536, 0.1700744201965189, 0.0],
            shape: 0,
            gender: FEMALE,
            instance: 3,
            owner: 7,
            slanted: true,
        }
    }

    fn pin() -> SlantedConnector {
        SlantedConnector {
            origin: [0.0, 2.0, 0.0],
            axis: [1.0, 0.0, 0.0],
            shape: 1,
            gender: MALE,
            instance: 0,
            owner: -1,
            slanted: false,
        }
    }

    #[test]
    fn a_pin_seats_in_a_slanted_socket_at_the_sockets_own_angle() {
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        let seat = slanted_seat(&[pin()], 0, &[socket()], &ray, 10.0, &shapes()).expect("a seat");
        assert_eq!(
            (seat.held_instance, seat.owner, seat.placed_instance),
            (0, 7, 3)
        );
        let origin = turned(&seat.frame.turn, pin().origin);
        let in_frame = SlantedConnector {
            origin: [
                origin[0] + seat.frame.shift[0],
                origin[1] + seat.frame.shift[1],
                origin[2] + seat.frame.shift[2],
            ],
            axis: turned(&seat.frame.turn, pin().axis),
            ..pin()
        };
        let world = posed(&in_frame, seat.pose);
        assert!(mated(&world, &socket(), &shapes()), "{world:?}");
        let up = turned(&seat.frame.turn, [0.0, 1.0, 0.0]);
        assert!(up[1] > 0.9, "{up:?}");
    }

    #[test]
    fn a_seated_variant_is_recognized_by_the_mate_check() {
        let arm = [
            SlantedConnector {
                origin: [0.0, 24.0, 0.0],
                axis: [1.0, 0.0, 0.0],
                shape: 1,
                gender: MALE,
                instance: 0,
                owner: -1,
                slanted: false,
            },
            SlantedConnector {
                origin: [2.0, 24.0, 0.0],
                axis: [-1.0, 0.0, 0.0],
                shape: 1,
                gender: MALE,
                instance: 0,
                owner: -1,
                slanted: false,
            },
        ];
        let shoulder = SlantedConnector {
            origin: [15.552, 63.0, 9.0],
            axis: [0.9854312211386536, 0.1700744201965189, 0.0],
            ..socket()
        };
        let ray = [15.552, 200.0, 9.0, 0.0, -1.0, 0.0];
        let seat = slanted_seat(&arm, 0, &[shoulder], &ray, 10.0, &shapes()).expect("a seat");
        let framed: Vec<SlantedConnector> = arm
            .iter()
            .map(|c| {
                let o = turned(&seat.frame.turn, c.origin);
                let a = turned(&seat.frame.turn, c.axis);
                SlantedConnector {
                    origin: [
                        o[0] + seat.frame.shift[0],
                        o[1] + seat.frame.shift[1],
                        o[2] + seat.frame.shift[2],
                    ],
                    axis: a,
                    slanted: true,
                    ..*c
                }
            })
            .collect();
        let mut found = 0;
        let mut posed_framed = Vec::new();
        pose_slanted(&framed, seat.pose, &shapes(), &mut posed_framed);
        slanted_mates(
            &posed_framed,
            &SlantedGrid::bounds_of(&framed),
            seat.pose,
            &SlantedGrid::posed_at(
                &[shoulder],
                SeatPose {
                    x: 0,
                    z: 0,
                    y_plates: 0,
                    rot: 0,
                },
            ),
            &shapes(),
            |_, _, _, _| found += 1,
        );
        assert!(found > 0, "{seat:?} {framed:?}");
        let up = turned(&seat.frame.turn, [0.0, 1.0, 0.0]);
        assert!(up[1] > 0.9, "{seat:?}");
    }

    fn framed(connector: SlantedConnector, seat: &SlantedSeat) -> SlantedConnector {
        let o = turned(&seat.frame.turn, connector.origin);
        SlantedConnector {
            origin: [
                o[0] + seat.frame.shift[0],
                o[1] + seat.frame.shift[1],
                o[2] + seat.frame.shift[2],
            ],
            axis: turned(&seat.frame.turn, connector.axis),
            slanted: true,
            ..connector
        }
    }

    #[test]
    fn a_seat_keeps_the_roll_the_builder_holds() {
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        for rot in 0..4 {
            let seat =
                slanted_seat(&[pin()], rot, &[socket()], &ray, 10.0, &shapes()).expect("a seat");
            let held_turn = quarter_turn(rot);
            let from = turned(&held_turn, pin().axis);
            let to = [-socket().axis[0], -socket().axis[1], -socket().axis[2]];
            let align = composed(&seat.frame.turn, &quarter_turn((4 - rot) % 4));
            let plane = cross(from, to);
            let kept = turned(&align, plane);
            let size = dot(plane, plane).sqrt().max(1.0);
            for k in 0..AXES {
                assert!(
                    (kept[k] - plane[k]).abs() <= JOIN_EPSILON_LDU * size,
                    "rot {rot}: {seat:?}"
                );
            }
        }
    }

    #[test]
    fn a_saved_seated_copy_seats_again_without_another_copy() {
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        let first = slanted_seat(&[pin()], 0, &[socket()], &ray, 10.0, &shapes()).expect("a seat");
        let copy = framed(pin(), &first);
        let again =
            slanted_seat(&[copy], 0, &[socket()], &ray, 10.0, &shapes()).expect("a seat again");
        assert!(!again.wrapped, "{again:?}");
        assert_eq!(again.pose, first.pose);
    }

    #[test]
    fn an_occupied_socket_or_an_upright_target_offers_no_seat() {
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        let first = slanted_seat(&[pin()], 0, &[socket()], &ray, 10.0, &shapes()).expect("a seat");
        let taken = SlantedConnector {
            owner: 9,
            ..posed(&framed(pin(), &first), first.pose)
        };
        assert!(slanted_seat(&[pin()], 0, &[socket(), taken], &ray, 10.0, &shapes()).is_none());
        let upright_target = SlantedConnector {
            axis: [1.0, 0.0, 0.0],
            slanted: false,
            ..socket()
        };
        let slanted_hand = SlantedConnector {
            slanted: true,
            axis: [
                0.0,
                -std::f64::consts::FRAC_1_SQRT_2,
                std::f64::consts::FRAC_1_SQRT_2,
            ],
            ..pin()
        };
        assert!(
            slanted_seat(&[slanted_hand], 0, &[upright_target], &ray, 10.0, &shapes()).is_none()
        );
    }

    #[test]
    fn a_socket_away_from_the_cursor_or_a_like_gender_never_seats() {
        let far = [200.0, 200.0, 0.0, 0.0, -1.0, 0.0];
        assert!(slanted_seat(&[pin()], 0, &[socket()], &far, 10.0, &shapes()).is_none());
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        let other_socket = SlantedConnector {
            gender: FEMALE,
            ..pin()
        };
        assert!(slanted_seat(&[other_socket], 0, &[socket()], &ray, 10.0, &shapes()).is_none());
    }

    fn exhaustive_seat(
        held: &[SlantedConnector],
        held_rot: u8,
        placed: &[SlantedConnector],
        ray: &[f64; 6],
        reach: f64,
        shapes: &[SnapShape],
    ) -> Option<SlantedSeat> {
        let held_turn = quarter_turn(held_rot);
        if held.iter().any(|c| stands_on(c, shapes)) {
            return None;
        }
        let mut best: Option<((f64, f64), SlantedSeat)> = None;
        for (index, target) in placed.iter().enumerate() {
            if !target.slanted {
                continue;
            }
            let distance = ray_distance(ray, target.origin);
            if distance > reach {
                continue;
            }
            let taken = placed.iter().enumerate().any(|(other, c)| {
                other != index && c.owner != target.owner && mated(c, target, shapes)
            });
            if taken {
                continue;
            }
            for connector in held {
                let oriented = SlantedConnector {
                    origin: turned(&held_turn, connector.origin),
                    axis: turned(&held_turn, connector.axis),
                    ..*connector
                };
                let Some((turned_away, candidate)) =
                    seat_candidate(&oriented, target, &held_turn, shapes)
                else {
                    continue;
                };
                let rank = (distance, turned_away);
                if best.as_ref().is_none_or(|(nearest, _)| rank < *nearest) {
                    best = Some((rank, candidate));
                }
            }
        }
        best.map(|(_, seat)| seat)
    }

    struct Draws(u64);

    impl Draws {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1);
            self.0 >> 33
        }

        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }

        fn pick<T: Copy>(&mut self, values: &[T]) -> T {
            values[self.below(values.len() as u64) as usize]
        }
    }

    const CUSTOM_AXES: [Vector; 8] = [
        [0.0, 1.0, 0.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, -1.0],
        [-0.9854312211386536, 0.1700744201965189, 0.0],
        [0.9854312211386536, 0.1700744201965189, 0.0],
        [0.0, -0.6, 0.8],
        [0.6, 0.0, 0.8],
        [-0.6, 0.8, 0.0],
    ];

    fn drawn_connector(
        draws: &mut Draws,
        instance: u32,
        owner: i32,
        slanted_only: bool,
    ) -> SlantedConnector {
        let axis = if slanted_only {
            draws.pick(&CUSTOM_AXES[3..])
        } else {
            draws.pick(&CUSTOM_AXES)
        };
        let slanted = axis.iter().filter(|&&v| v != 0.0).count() != 1;
        let gender = draws.below(2) as u8;
        SlantedConnector {
            origin: [
                draws.below(9) as f64 * 10.0 - 40.0,
                draws.below(5) as f64 * 8.0,
                draws.below(9) as f64 * 10.0 - 40.0,
            ],
            axis,
            shape: u32::from(gender ^ 1),
            gender,
            instance,
            owner,
            slanted,
        }
    }

    #[test]
    fn bounded_slanted_seats_match_trying_every_held_connector() {
        let shapes = shapes();
        let mut draws = Draws(1730);
        let mut seated = 0;
        for case in 0..120 {
            let held_count = 4 + draws.below(20) as u32;
            let mut held: Vec<SlantedConnector> = (0..held_count)
                .map(|i| drawn_connector(&mut draws, i, -1, false))
                .collect();
            for connector in &mut held {
                if connector.gender == FEMALE && !connector.slanted && connector.axis[1] < 0.0 {
                    connector.axis = [0.0, 1.0, 0.0];
                }
            }
            let placed_count = 3 + draws.below(12) as u32;
            let mut placed: Vec<SlantedConnector> = (0..placed_count)
                .map(|i| {
                    let owner = draws.below(3) as i32;
                    let slanted_only = draws.below(3) != 0;
                    drawn_connector(&mut draws, 100 + i, owner, slanted_only)
                })
                .collect();
            if case % 3 == 0 {
                let target = placed[0];
                if target.slanted {
                    let mate = SlantedConnector {
                        origin: target.origin,
                        axis: target.axis.map(|v| -v),
                        shape: target.shape ^ 1,
                        gender: target.gender ^ 1,
                        instance: 900,
                        owner: target.owner + 1,
                        slanted: true,
                    };
                    placed.push(mate);
                }
            }
            let anchor = placed[0].origin;
            let ray = [anchor[0], 200.0, anchor[2], 0.0, -1.0, 0.0];
            let rot = draws.below(4) as u8;
            let reach = 30.0;
            let bounded = slanted_seat(&held, rot, &placed, &ray, reach, &shapes);
            let exhaustive = exhaustive_seat(&held, rot, &placed, &ray, reach, &shapes);
            assert_eq!(bounded, exhaustive, "case {case}");
            seated += usize::from(bounded.is_some());
        }
        assert!(seated > 20, "{seated}");
    }

    #[test]
    fn repeated_held_connectors_seat_once_per_axis_and_shape() {
        let shapes = shapes();
        let mut held = Vec::new();
        for x in 0..16 {
            for z in 0..16 {
                held.push(SlantedConnector {
                    origin: [f64::from(x) * 20.0, 4.0, f64::from(z) * 20.0],
                    axis: [0.0, 1.0, 0.0],
                    shape: 1,
                    gender: MALE,
                    instance: held.len() as u32,
                    owner: -1,
                    slanted: false,
                });
            }
        }
        let placed = [
            socket(),
            SlantedConnector {
                origin: [-5.552, 31.0, 0.0],
                instance: 4,
                ..socket()
            },
        ];
        let ray = [-15.552, 200.0, 0.0, 0.0, -1.0, 0.0];
        SEAT_TRANSFORMS.with(|count| count.set(0));
        let bounded = slanted_seat(&held, 0, &placed, &ray, 20.0, &shapes);
        let transforms = SEAT_TRANSFORMS.with(std::cell::Cell::get);
        assert_eq!(
            bounded,
            exhaustive_seat(&held, 0, &placed, &ray, 20.0, &shapes)
        );
        assert_eq!(bounded.map(|seat| seat.held_instance), Some(0));
        assert!(transforms <= placed.len(), "{transforms}");
    }

    #[test]
    fn a_cell_lookup_reaches_each_of_the_twenty_seven_neighbouring_cells() {
        let origin = [-3.0, 70.0, 129.0];
        let centre = grid_cell(origin);
        let mut connectors = Vec::new();
        for dx in -2..=2 {
            for dy in -2..=2 {
                for dz in -2..=2 {
                    let cell = [centre[0] + dx, centre[1] + dy, centre[2] + dz];
                    let at = cell.map(|c| (f64::from(c) + 0.5) * JOINT_REACH_LDU);
                    connectors.push(SlantedConnector {
                        origin: at,
                        instance: connectors.len() as u32,
                        slanted: (dx + dy + dz) % 2 == 0,
                        ..socket()
                    });
                }
            }
        }
        let grid = SlantedGrid::posed_at(
            &connectors,
            SeatPose {
                x: 0,
                z: 0,
                y_plates: 0,
                rot: 0,
            },
        );
        for qx in -3..=3 {
            for qy in -3..=3 {
                for qz in -3..=3 {
                    let query = [centre[0] + qx, centre[1] + qy, centre[2] + qz];
                    let from = query.map(|c| (f64::from(c) + 0.5) * JOINT_REACH_LDU);
                    let mut seen = Vec::new();
                    grid.cells.around(from, |entry| seen.push(entry.connector));
                    let expected = connectors
                        .iter()
                        .filter(|c| {
                            let cell = grid_cell(c.origin);
                            (0..AXES).all(|k| (cell[k] - query[k]).abs() <= 1) && c.slanted
                        })
                        .count();
                    assert_eq!(seen.len(), expected);
                    assert!(seen.iter().all(|c| {
                        let cell = grid_cell(c.origin);
                        (0..AXES).all(|k| (cell[k] - query[k]).abs() <= 1) && c.slanted
                    }));
                }
            }
        }
    }

    fn open_by_every_pair(all: &[SlantedConnector], shapes: &[SnapShape]) -> Vec<SlantedConnector> {
        let joined = |i: usize| {
            (0..all.len()).any(|j| j != i && inside_mated(&all[i.min(j)], &all[i.max(j)], shapes))
        };
        (0..all.len())
            .filter(|&i| round_only(&shapes[all[i].shape as usize]) && !joined(i))
            .map(|i| all[i])
            .collect()
    }

    #[test]
    fn inside_joints_match_trying_every_pair() {
        let shapes = shapes();
        let mut draws = Draws(0x51ab_77e0_c3d2_1f09);
        let mut closed = 0;
        for case in 0..60 {
            let mut all: Vec<SlantedConnector> = Vec::new();
            for _ in 0..60 {
                let axis = draws.pick(&CUSTOM_AXES);
                let mut coordinate = || draws.below(240) as f64 * 0.5 - 60.0;
                let origin = [coordinate(), coordinate(), coordinate()];
                let gender = draws.pick(&[MALE, FEMALE]);
                let connector = SlantedConnector {
                    origin,
                    axis,
                    shape: u32::from(gender == MALE),
                    gender,
                    instance: all.len() as u32,
                    owner: -1,
                    slanted: axis.iter().filter(|v| **v != 0.0).count() != 1,
                };
                all.push(connector);
                if draws.below(2) == 0 {
                    let by = draws.below(33) as f64 * 0.25 - 4.0;
                    all.push(SlantedConnector {
                        origin: along(origin, axis, by * f64::from(draws.pick(&[0u8, 1]))),
                        axis: axis.map(|v| -v),
                        shape: connector.shape ^ 1,
                        gender: gender ^ 1,
                        instance: all.len() as u32 - draws.pick(&[0, 1]),
                        ..connector
                    });
                }
            }
            let open = open_connectors(all.clone(), &shapes);
            assert_eq!(open, open_by_every_pair(&all, &shapes), "case {case}");
            closed += all.len() - open.len();
        }
        assert!(closed > 300, "{closed}");
    }

    fn sliding(length: f64) -> SnapShape {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length,
        };
        SnapShape::new(0, true, None, &[section]).expect("a sliding shape")
    }

    #[test]
    fn inside_joints_on_the_edge_of_the_line_match_trying_every_pair() {
        let shapes = [sliding(8.0), sliding(40.0), sliding(40.0)];
        let edges = [-32.0, 0.0, 16.0, 47.999_999_5, 16.000_000_5];
        let slides = [
            -32.04, -32.0, -16.0, -0.03, 0.0, 0.03, 15.999, 16.0, 31.97, 32.0, 32.04, 33.5,
        ];
        let strays = [0.0, 9.9e-7, 1.0e-6, 1.01e-6, 5.0e-4, 2.0e-3];
        let (mut joined, mut apart) = ([0; 6], [0; 6]);
        for (turn, axis) in CUSTOM_AXES.into_iter().enumerate() {
            let side = CUSTOM_AXES
                .into_iter()
                .map(|other| cross(axis, other))
                .find(|v| dot(*v, *v) > 0.1)
                .expect("a direction across");
            let widest = side.iter().fold(0.0f64, |w, v| w.max(v.abs()));
            for (place, &edge) in edges.iter().enumerate() {
                for (step, &by) in slides.iter().enumerate() {
                    for (k, &stray) in strays.iter().enumerate() {
                        let case = turn + place + step + k;
                        let origin = [edge, -edges[(place + 1) % edges.len()], edge * 3.0];
                        let first = SlantedConnector {
                            origin,
                            axis,
                            shape: 1,
                            gender: MALE,
                            instance: 0,
                            owner: -1,
                            slanted: turn >= 3,
                        };
                        let second = SlantedConnector {
                            origin: along(along(origin, axis, by), side, stray / widest),
                            axis: axis.map(|v| -v),
                            shape: u32::from(case % 2 == 0) * 2,
                            gender: FEMALE,
                            instance: 1,
                            ..first
                        };
                        let pair = if case % 3 == 0 {
                            [second, first]
                        } else {
                            [first, second]
                        };
                        let open = open_connectors(pair.to_vec(), &shapes);
                        assert_eq!(
                            open,
                            open_by_every_pair(&pair, &shapes),
                            "axis {axis:?} at {origin:?} by {by} stray {stray}"
                        );
                        if open.is_empty() {
                            joined[k] += 1;
                        } else {
                            apart[k] += 1;
                        }
                    }
                }
            }
        }
        assert!(joined[0] > 100 && joined[1] > 50, "{joined:?}");
        assert!(
            apart[4] > 400 && joined[4] == 0 && joined[5] == 0,
            "{joined:?} {apart:?}"
        );
    }

    #[test]
    fn a_dense_model_tries_only_the_connectors_on_one_line() {
        let mut all = Vec::new();
        for x in 0..24 {
            for z in 0..24 {
                for layer in 0..6 {
                    let stud = SlantedConnector {
                        origin: [x, layer, z].map(|k| f64::from(k) * 20.0),
                        axis: [0.0, 1.0, 0.0],
                        shape: 1,
                        gender: MALE,
                        instance: layer as u32,
                        owner: -1,
                        slanted: false,
                    };
                    all.push(stud);
                    all.push(SlantedConnector {
                        axis: [0.0, -1.0, 0.0],
                        shape: 0,
                        gender: FEMALE,
                        instance: layer as u32 + 1,
                        ..stud
                    });
                }
            }
        }
        let connectors = all.len();
        INSIDE_TRIES.with(|count| count.set(0));
        assert!(open_connectors(all, &shapes()).is_empty());
        let tries = INSIDE_TRIES.with(std::cell::Cell::get);
        assert!(tries <= connectors * 2, "{tries} of {connectors}");
    }
}
