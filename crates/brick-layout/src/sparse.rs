use rustc_hash::{FxHashMap, FxHashSet};

use crate::axis::Axis;
use crate::ids::PartKey;
use crate::model_cache::{Counted, ModelCache};
use crate::stud_lattice::MateClassTable;
use crate::units::{
    CHUNK_LDU, PLATE_SIXTEENTHS, REACH_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS,
};

const CELL: i32 = STUD_SIXTEENTHS;
const REGION: i32 = 8 * STUD_SIXTEENTHS;
const CHUNK: i32 = CHUNK_LDU * SIXTEENTHS_PER_LDU;
const REGIONS_PER_CHUNK: i32 = CHUNK / REGION;
const WALKS_PER_PROBE: i64 = 8;
const AXIS_CODES: usize = 6;
const GATHER_MARGIN: i32 = 2 * STUD_SIXTEENTHS;
const QUARTER_TURNS: usize = 4;
const NO_SLOT: i32 = -1;
const AXIAL_GROUP: i32 = -1;
const STUD_CENTRE: i32 = STUD_SIXTEENTHS / 2;
const PHASE_RADIX: i32 = STUD_SIXTEENTHS;
const DIMENSIONS: usize = 3;
const TURNED_DIMENSIONS: usize = QUARTER_TURNS * DIMENSIONS;
const Y: usize = 1;
const X: usize = 0;
pub const NO_ROLL: u8 = 0;
pub const REFUSED_ROLL: u8 = u8::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SparseError {
    UnknownPart(PartKey),
    BadAxis(u32),
    BadInstance(u32),
    NothingToRemove([i32; 3]),
    MovedWhilePaused,
    BadInstanceStart(u32),
    PoseOutOfReach(SparsePose),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SparseConnector {
    pub origin: [i32; 3],
    pub axis: u8,
    pub roll: u8,
    pub class: u32,
    pub source: u8,
    pub status: u8,
    pub instance: i32,
    pub shape: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SparsePose {
    pub x: i32,
    pub z: i32,
    pub y_plates: i32,
    pub rot: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SparseWindow {
    pub pose: SparsePose,
    pub cells: i32,
    pub plates: i32,
    pub turns: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WalkProgress {
    pub turn: u32,
    pub cell: u32,
    pub slot: i32,
    pub resumed: bool,
    pub revision: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MateRow {
    pub connector: u32,
    pub partner_class: u32,
    pub partner_source: u8,
    pub partner_status: u8,
    pub partner_owner: i32,
    pub partner_instance: i32,
    pub partner_shape: u16,
    pub offset: i32,
    pub axis: u8,
    pub at: [i32; 3],
    pub partner_at: [i32; 3],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeamPair {
    pub owner: i32,
    pub class: u32,
    pub partner_class: u32,
    pub axis: u8,
    pub at: [i32; 3],
    pub partner_at: [i32; 3],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartnerFilter {
    pub owner: Option<i32>,
    pub instance: Option<i32>,
}

pub const EVERY: i32 = -1;

const EVERY_PARTNER: PartnerFilter = PartnerFilter {
    owner: None,
    instance: None,
};

impl PartnerFilter {
    pub fn of(owner: i32, instance: i32) -> Self {
        Self {
            owner: (owner != EVERY).then_some(owner),
            instance: (instance != EVERY).then_some(instance),
        }
    }
}

fn bad_instance_start(instance_start: &[u32], count: usize) -> Option<u32> {
    if instance_start.first() != Some(&0) {
        return Some(0);
    }
    let mut previous = 0;
    for (at, &start) in instance_start.iter().enumerate() {
        if start < previous || start as usize > count {
            return Some(at as u32);
        }
        previous = start;
    }
    match instance_start.last() {
        Some(&last) if last as usize == count => None,
        _ => Some(instance_start.len().saturating_sub(1) as u32),
    }
}

struct Part {
    connectors: Vec<SparseConnector>,
    instance_start: Vec<u32>,
    line_shared: Vec<u8>,
    transient: bool,
}

fn dimension(axis: u8) -> usize {
    usize::from(axis >> 1)
}

fn sign(axis: u8) -> i32 {
    if axis & 1 == 0 {
        1
    } else {
        -1
    }
}

fn opposite(axis: u8) -> u8 {
    axis ^ 1
}

fn axis_step(axis: u8, along: usize) -> i32 {
    if dimension(axis) == along {
        sign(axis)
    } else {
        0
    }
}

fn vertical(axis: u8) -> bool {
    dimension(axis) == Y
}

fn cell_of(value: i32, size: i32) -> i32 {
    value.div_euclid(size)
}

fn phase_of(value: i32) -> i32 {
    value.rem_euclid(STUD_SIXTEENTHS)
}

fn plate_phase_of(value: i32) -> i32 {
    value.rem_euclid(PLATE_SIXTEENTHS)
}

fn phase_key(x: i32, z: i32) -> i32 {
    phase_of(x) * STUD_SIXTEENTHS + phase_of(z)
}

fn lattice_key(pose: SparsePose) -> i32 {
    phase_key(
        STUD_CENTRE - pose.x * SIXTEENTHS_PER_LDU,
        STUD_CENTRE - pose.z * SIXTEENTHS_PER_LDU,
    )
}

fn within_reach(pose: SparsePose) -> Result<(), SparseError> {
    spanning_within_reach(pose, 0, 0)
}

fn spanning_within_reach(pose: SparsePose, cells: i32, plates: i32) -> Result<(), SparseError> {
    let within = |centre: i32, per_unit: i32, span: i32, per_span: i32| {
        let centre = i64::from(centre) * i64::from(per_unit);
        let span = i64::from(span) * i64::from(per_span);
        centre.abs() + span.abs() <= i64::from(REACH_SIXTEENTHS)
    };
    if within(pose.x, SIXTEENTHS_PER_LDU, cells, STUD_SIXTEENTHS)
        && within(pose.z, SIXTEENTHS_PER_LDU, cells, STUD_SIXTEENTHS)
        && within(pose.y_plates, PLATE_SIXTEENTHS, plates, PLATE_SIXTEENTHS)
    {
        Ok(())
    } else {
        Err(SparseError::PoseOutOfReach(pose))
    }
}

fn is_lattice_stud(axis: u8, x: i32, z: i32) -> bool {
    vertical(axis)
        && (x - STUD_CENTRE) % STUD_SIXTEENTHS == 0
        && (z - STUD_CENTRE) % STUD_SIXTEENTHS == 0
}

fn turn_cos(rot: usize) -> i32 {
    [1, 0, -1, 0][rot]
}

fn turn_sin(rot: usize) -> i32 {
    [0, 1, 0, -1][rot]
}

fn turned_roll(roll: u8, rot: usize) -> u8 {
    match roll {
        NO_ROLL | REFUSED_ROLL => roll,
        _ => turned_axis(roll - 1, rot) + 1,
    }
}

fn rolls_match(a: u8, b: u8) -> bool {
    a == b && a != REFUSED_ROLL
}

fn turned_axis(axis: u8, rot: usize) -> u8 {
    let axis = Axis::from_code(axis).map_or(axis, Axis::code);
    let along = dimension(axis);
    if along == Y {
        return axis;
    }
    let s = sign(axis);
    let (x, z) = if along == X { (s, 0) } else { (0, s) };
    let tx = turn_cos(rot) * x + turn_sin(rot) * z;
    let tz = -turn_sin(rot) * x + turn_cos(rot) * z;
    if tx != 0 {
        u8::from(tx < 0)
    } else {
        4 + u8::from(tz < 0)
    }
}

fn shift_fits_window(shift: [i32; 3], plan_step: i32, span_xz: i32, plates: i32) -> bool {
    shift[0] % plan_step == 0
        && shift[2] % plan_step == 0
        && shift[1] % PLATE_SIXTEENTHS == 0
        && shift[0].abs() <= span_xz
        && shift[2].abs() <= span_xz
        && (shift[1] / PLATE_SIXTEENTHS).abs() <= plates
}

fn first_at_least(values: &[i32], from: usize, to: usize, value: i32) -> usize {
    from + values[from..to].partition_point(|&at| at < value)
}

#[derive(Default)]
struct LineIndex {
    lines: FxHashMap<[i32; 4], u32>,
    start: Vec<u32>,
    order: Vec<u32>,
    along: Vec<i32>,
    keys: Vec<[i32; 4]>,
}

impl LineIndex {
    fn build(position: &[[i32; 3]], axis: &[u8], ball: &[bool], n: usize, size: i32) -> Self {
        let total = QUARTER_TURNS * n;
        let mut lines: FxHashMap<[i32; 4], u32> = FxHashMap::default();
        let mut entries: Vec<(u32, i32, u32)> = Vec::with_capacity(total);
        for m in 0..total {
            let own = dimension(axis[m]);
            let alongs = if ball[m % n.max(1)] {
                0..DIMENSIONS
            } else {
                own..own + 1
            };
            for along in alongs {
                let key = [
                    (m / n) as i32,
                    along as i32,
                    cell_of(position[m][(along + 1) % DIMENSIONS], size),
                    cell_of(position[m][(along + 2) % DIMENSIONS], size),
                ];
                let count = lines.len() as u32;
                let line = *lines.entry(key).or_insert(count);
                entries.push((line, position[m][along], m as u32));
            }
        }
        let count = lines.len();
        entries.sort_unstable();
        let mut start = vec![0u32; count + 1];
        for &(line, _, _) in &entries {
            start[line as usize + 1] += 1;
        }
        for line in 0..count {
            start[line + 1] += start[line];
        }
        let mut keys = vec![[0i32; 4]; count];
        for (&key, &line) in &lines {
            keys[line as usize] = key;
        }
        Self {
            lines,
            start,
            order: entries.iter().map(|&(_, _, m)| m).collect(),
            along: entries.iter().map(|&(_, along, _)| along).collect(),
            keys,
        }
    }
}

struct Rows {
    dimension_row_start: Vec<u32>,
    row_across: Vec<i32>,
    row_start: Vec<u32>,
    row_beyond: Vec<i32>,
    row_line: Vec<u32>,
}

struct Turned {
    count: usize,
    position: Vec<[i32; 3]>,
    axis: Vec<u8>,
    roll: Vec<u8>,
    connector_class: Vec<u32>,
    ball: Vec<bool>,
    classes: Vec<u32>,
    class_count: u32,
    axis_classes: Vec<u8>,
    axes_of_turn: [u8; QUARTER_TURNS],
    bounds: [[i32; 6]; QUARTER_TURNS],
    pairable: Vec<u8>,
    pairs_with: Vec<u8>,
    order: Vec<u32>,
    connector_group_key: Vec<i32>,
    group_key: Vec<i32>,
    group_end: Vec<u32>,
    groups_of_turn: [u32; QUARTER_TURNS + 1],
    exact: LineIndex,
    column: LineIndex,
    off_axis_phases: Option<Vec<i32>>,
    rows: Option<Rows>,
    line_shared: Vec<u8>,
    instance: Vec<i32>,
    instance_start: Vec<u32>,
}

impl Counted for Turned {
    fn connectors(&self) -> usize {
        self.count
    }
}

fn off_axis_phase_key(rot: usize, axis: u8, at: [i32; 3]) -> i32 {
    let along = dimension(axis);
    let across = (along + 1) % DIMENSIONS;
    let beyond = (along + 2) % DIMENSIONS;
    let phase = |d: usize| {
        if d == Y {
            plate_phase_of(at[Y])
        } else {
            phase_of(at[d])
        }
    };
    ((rot as i32 * AXIS_CODES as i32 + i32::from(axis)) * PHASE_RADIX + phase(across)) * PHASE_RADIX
        + phase(beyond)
}

impl Turned {
    fn build(part: &Part, classes: &MateClassTable) -> Self {
        let n = part.connectors.len();
        let class_count = classes.classes();
        let connector_class: Vec<u32> = part.connectors.iter().map(|c| c.class).collect();
        let ball: Vec<bool> = connector_class
            .iter()
            .map(|&class| classes.ball(class))
            .collect();
        let mut distinct = Vec::new();
        let mut seen = FxHashSet::default();
        for &class in &connector_class {
            if seen.insert(class) {
                distinct.push(class);
            }
        }
        let cc = class_count as usize;
        let mut position = vec![[0i32; 3]; QUARTER_TURNS * n];
        let mut axis = vec![0u8; QUARTER_TURNS * n];
        let mut roll = vec![NO_ROLL; QUARTER_TURNS * n];
        let mut axis_classes = vec![0u8; QUARTER_TURNS * AXIS_CODES * cc];
        let mut axes_of_turn = [0u8; QUARTER_TURNS];
        let mut bounds = [[0i32; 6]; QUARTER_TURNS];
        for rot in 0..QUARTER_TURNS {
            let (cos, sin) = (turn_cos(rot), turn_sin(rot));
            for (i, connector) in part.connectors.iter().enumerate() {
                let m = rot * n + i;
                let [mx, my, mz] = connector.origin;
                let at = [cos * mx + sin * mz, my, -sin * mx + cos * mz];
                position[m] = at;
                axis[m] = turned_axis(connector.axis, rot);
                roll[m] = turned_roll(connector.roll, rot);
                let class = connector_class[i] as usize;
                let faces_from = if ball[i] { 0 } else { usize::from(axis[m]) };
                let faces_to = if ball[i] { AXIS_CODES } else { faces_from + 1 };
                for code in faces_from..faces_to {
                    if class < cc {
                        axis_classes[(rot * AXIS_CODES + code) * cc + class] = 1;
                    }
                    axes_of_turn[rot] |= 1 << code;
                }
                let b = &mut bounds[rot];
                if i == 0 {
                    *b = [at[0], at[1], at[2], at[0], at[1], at[2]];
                } else {
                    for d in 0..DIMENSIONS {
                        b[d] = b[d].min(at[d]);
                        b[d + 3] = b[d + 3].max(at[d]);
                    }
                }
            }
        }
        let mut pairs_with = vec![0u8; cc * cc];
        for &own in &distinct {
            for p in classes.pairs_of(own) {
                let partner = classes.partner(p) as usize;
                if (own as usize) < cc && partner < cc {
                    pairs_with[own as usize * cc + partner] = 1;
                }
            }
        }
        let mut pairable = vec![0u8; QUARTER_TURNS * cc * AXIS_CODES];
        for rot in 0..QUARTER_TURNS {
            for &own in &distinct {
                if own as usize >= cc {
                    continue;
                }
                for code in 0..AXIS_CODES {
                    if axis_classes[(rot * AXIS_CODES + code) * cc + own as usize] != 1 {
                        continue;
                    }
                    let slot_axis = opposite(code as u8) as usize;
                    for p in classes.pairs_of(own) {
                        let partner = classes.partner(p) as usize;
                        if partner < cc {
                            pairable[(rot * cc + partner) * AXIS_CODES + slot_axis] = 1;
                        }
                    }
                }
            }
        }
        let connector_group_key: Vec<i32> = (0..QUARTER_TURNS * n)
            .map(|m| {
                if vertical(axis[m]) && !ball[m % n] && roll[m] == NO_ROLL {
                    phase_key(position[m][0], position[m][2])
                } else {
                    AXIAL_GROUP
                }
            })
            .collect();
        let mut order: Vec<u32> = (0..(QUARTER_TURNS * n) as u32).collect();
        let mut group_key = Vec::new();
        let mut group_end = Vec::new();
        let mut groups_of_turn = [0u32; QUARTER_TURNS + 1];
        for rot in 0..QUARTER_TURNS {
            groups_of_turn[rot] = group_key.len() as u32;
            let turn = &mut order[rot * n..(rot + 1) * n];
            turn.sort_by_key(|&m| connector_group_key[m as usize]);
            for (k, &m) in turn.iter().enumerate() {
                let key = connector_group_key[m as usize];
                let end = (rot * n + k + 1) as u32;
                if k == 0 || Some(&key) != group_key.last() {
                    group_key.push(key);
                    group_end.push(end);
                } else if let Some(last) = group_end.last_mut() {
                    *last = end;
                }
            }
        }
        groups_of_turn[QUARTER_TURNS] = group_key.len() as u32;
        let exact = LineIndex::build(&position, &axis, &ball, n, 1);
        let column = LineIndex::build(&position, &axis, &ball, n, CELL);
        let line_shared = part.line_shared.clone();
        let instance = part.connectors.iter().map(|c| c.instance).collect();
        Self {
            count: n,
            position,
            axis,
            roll,
            connector_class,
            ball,
            classes: distinct,
            class_count,
            axis_classes,
            axes_of_turn,
            bounds,
            pairable,
            pairs_with,
            order,
            connector_group_key,
            group_key,
            group_end,
            groups_of_turn,
            exact,
            column,
            off_axis_phases: None,
            rows: None,
            line_shared,
            instance,
            instance_start: part.instance_start.clone(),
        }
    }

    fn build_lattice_indexes(&mut self) {
        let n = self.count;
        if self.off_axis_phases.is_none() {
            let mut keys: Vec<i32> = (0..QUARTER_TURNS * n)
                .flat_map(|m| {
                    let own = usize::from(self.axis[m]);
                    let codes = if self.ball[m % n.max(1)] {
                        0..AXIS_CODES
                    } else {
                        own..own + 1
                    };
                    let at = self.position[m];
                    codes.map(move |code| off_axis_phase_key(m / n.max(1), code as u8, at))
                })
                .collect();
            keys.sort_unstable();
            keys.dedup();
            self.off_axis_phases = Some(keys);
        }
        if self.rows.is_none() {
            self.rows = Some(self.row_index());
        }
    }

    fn row_index(&self) -> Rows {
        let lines = self.column.start.len() - 1;
        let mut line_turned_dimension = vec![0i32; lines];
        let mut line_across = vec![0i32; lines];
        let mut line_beyond = vec![0i32; lines];
        for line in 0..lines {
            let key = self.column.keys[line];
            line_turned_dimension[line] = key[0] * DIMENSIONS as i32 + key[1];
            line_across[line] = key[2];
            line_beyond[line] = key[3];
        }
        let mut order: Vec<u32> = (0..lines as u32).collect();
        order.sort_by(|&a, &b| {
            let (a, b) = (a as usize, b as usize);
            line_turned_dimension[a]
                .cmp(&line_turned_dimension[b])
                .then(line_across[a].cmp(&line_across[b]))
                .then(line_beyond[a].cmp(&line_beyond[b]))
        });
        let mut dimension_row_start = vec![0u32; TURNED_DIMENSIONS + 1];
        let mut row_across: Vec<i32> = Vec::new();
        let mut row_start: Vec<u32> = Vec::new();
        let mut row_turned_dimension = -1;
        let mut filled = 0usize;
        for (k, &line) in order.iter().enumerate() {
            let line = line as usize;
            let turned_dimension = line_turned_dimension[line];
            let across = line_across[line];
            if turned_dimension == row_turned_dimension
                && across == row_across.last().copied().unwrap_or(0)
            {
                continue;
            }
            while filled as i32 <= turned_dimension {
                dimension_row_start[filled] = row_across.len() as u32;
                filled += 1;
            }
            row_turned_dimension = turned_dimension;
            row_across.push(across);
            row_start.push(k as u32);
        }
        while filled <= TURNED_DIMENSIONS {
            dimension_row_start[filled] = row_across.len() as u32;
            filled += 1;
        }
        row_start.push(lines as u32);
        Rows {
            dimension_row_start,
            row_across,
            row_start,
            row_beyond: order
                .iter()
                .map(|&line| line_beyond[line as usize])
                .collect(),
            row_line: order,
        }
    }

    fn has_off_axis_phase(&self, rot: usize, wanted: u8, at: [i32; 3]) -> bool {
        let key = off_axis_phase_key(rot, wanted, at);
        self.off_axis_phases
            .as_ref()
            .is_some_and(|keys| keys.binary_search(&key).is_ok())
    }

    fn lattice_group_size(&self, rot: usize, key: i32) -> usize {
        let first = self.groups_of_turn[rot] as usize;
        let last = self.groups_of_turn[rot + 1] as usize;
        match self.group_key[first..last].binary_search(&key) {
            Ok(found) => {
                let middle = first + found;
                let from = if middle == first {
                    (rot * self.count) as u32
                } else {
                    self.group_end[middle - 1]
                };
                (self.group_end[middle] - from) as usize
            }
            Err(_) => 0,
        }
    }
}

fn line_of(c: &SparseConnector) -> [i32; 3] {
    let along = dimension(c.axis);
    [
        along as i32,
        c.origin[(along + 1) % DIMENSIONS],
        c.origin[(along + 2) % DIMENSIONS],
    ]
}

fn shared_lines(connectors: &[SparseConnector]) -> Vec<u8> {
    let mut shared = vec![0; connectors.len()];
    let mut lines: Vec<([i32; 3], u32)> = Vec::new();
    let mut previous: Option<i32> = None;
    let mut start = 0;
    for run in connectors.chunk_by(|a, b| a.instance == b.instance) {
        let instance = run[0].instance;
        if previous.is_some_and(|before| before >= instance) {
            return shared_lines_by_hash(connectors);
        }
        previous = Some(instance);
        if run.len() > 1 {
            lines.clear();
            lines.extend(
                run.iter()
                    .enumerate()
                    .map(|(k, c)| (line_of(c), (start + k) as u32)),
            );
            lines.sort_unstable();
            for same in lines.chunk_by(|a, b| a.0 == b.0) {
                if same.len() > 1 {
                    for &(_, i) in same {
                        shared[i as usize] = 1;
                    }
                }
            }
        }
        start += run.len();
    }
    shared
}

fn shared_lines_by_hash(connectors: &[SparseConnector]) -> Vec<u8> {
    let key = |c: &SparseConnector| {
        let [along, a, b] = line_of(c);
        [c.instance, along, a, b]
    };
    let mut counts: FxHashMap<[i32; 4], u32> = FxHashMap::default();
    for c in connectors {
        *counts.entry(key(c)).or_insert(0) += 1;
    }
    connectors
        .iter()
        .map(|c| u8::from(counts.get(&key(c)).copied().unwrap_or(0) > 1))
        .collect()
}

#[derive(Clone, Copy)]
struct Walk {
    window: SparseWindow,
    travel: i32,
    lattice_only: bool,
}

#[derive(Clone, Copy)]
struct PlacedConnector {
    index: u32,
    at: [i32; 3],
    axis: u8,
    connector: SparseConnector,
    line_shared: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BoxSeat {
    pub offset: [i32; 3],
    pub pose: SparsePose,
}

fn nearest_to_zero(value: i32, step: i32) -> i32 {
    let remainder = value.rem_euclid(step);
    if remainder > step / 2 {
        remainder - step
    } else {
        remainder
    }
}

impl BoxSeat {
    fn of([tx, ty, tz]: [i32; 3], rot: usize) -> Self {
        let (cos, sin) = (turn_cos(rot), turn_sin(rot));
        let ox = nearest_to_zero(cos * tx - sin * tz, STUD_SIXTEENTHS);
        let oy = nearest_to_zero(ty, PLATE_SIXTEENTHS);
        let oz = nearest_to_zero(sin * tx + cos * tz, STUD_SIXTEENTHS);
        BoxSeat {
            offset: [ox, oy, oz],
            pose: SparsePose {
                x: (tx - (cos * ox + sin * oz)) / SIXTEENTHS_PER_LDU,
                z: (tz - (-sin * ox + cos * oz)) / SIXTEENTHS_PER_LDU,
                y_plates: (ty - oy) / PLATE_SIXTEENTHS,
                rot: rot as u8,
            },
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Slot {
    at: [i32; 3],
    axis: u8,
    roll: u8,
    class: u32,
    source: u8,
    status: u8,
    next: i32,
    region_next: i32,
    region_prev: i32,
    owner: i32,
    connector: u32,
    instance: i32,
    shape: u16,
    line_shared: u8,
}

pub struct SparseFinder {
    classes: MateClassTable,
    line_low: Vec<i32>,
    line_high: Vec<i32>,
    parts: FxHashMap<PartKey, Part>,
    cells: FxHashMap<[i32; 3], i32>,
    regions: FxHashMap<[i32; 3], i32>,
    chunks: FxHashMap<[i32; 3], i32>,
    turned: Option<(PartKey, Turned)>,
    cache: ModelCache<Turned>,
    slots: Vec<Slot>,
    used: usize,
    free: i32,
    placing: Vec<PlacedConnector>,
    joints: FxHashSet<[i32; 6]>,
    nearby: Vec<i32>,
    candidates: Vec<u32>,
    gathered: [Vec<i32>; QUARTER_TURNS],
    gathered_box: [[i32; 6]; QUARTER_TURNS],
    gathered_dense: [bool; QUARTER_TURNS],
    gathered_revision: [Option<u32>; QUARTER_TURNS],
    gathered_reach: [i32; QUARTER_TURNS],
    revision: u32,
}

impl Default for SparseFinder {
    fn default() -> Self {
        Self::new()
    }
}

impl SparseFinder {
    pub fn new() -> Self {
        Self {
            classes: MateClassTable::default(),
            line_low: Vec::new(),
            line_high: Vec::new(),
            parts: FxHashMap::default(),
            cells: FxHashMap::default(),
            regions: FxHashMap::default(),
            chunks: FxHashMap::default(),
            turned: None,
            cache: ModelCache::default(),
            slots: Vec::new(),
            used: 0,
            free: NO_SLOT,
            placing: Vec::new(),
            joints: FxHashSet::default(),
            nearby: Vec::new(),
            candidates: Vec::new(),
            gathered: Default::default(),
            gathered_box: [[0; 6]; QUARTER_TURNS],
            gathered_dense: [false; QUARTER_TURNS],
            gathered_revision: [None; QUARTER_TURNS],
            gathered_reach: [0; QUARTER_TURNS],
            revision: 0,
        }
    }

    pub fn set_classes(&mut self, classes: MateClassTable) {
        let count = classes.classes() as usize;
        self.line_low = vec![1; count];
        self.line_high = vec![0; count];
        for own in 0..count {
            let mut opened = false;
            for p in classes.pairs_of(own as u32) {
                let (first, last) = classes.reach(p);
                self.line_low[own] = if opened {
                    self.line_low[own].min(first)
                } else {
                    first
                };
                self.line_high[own] = if opened {
                    self.line_high[own].max(last)
                } else {
                    last
                };
                opened = true;
            }
        }
        self.classes = classes;
    }

    pub fn load(
        &mut self,
        part: PartKey,
        connectors: Vec<SparseConnector>,
        instance_start: Vec<u32>,
        transient: bool,
    ) -> Result<(), SparseError> {
        if let Some(bad) = connectors
            .iter()
            .find(|c| usize::from(c.axis) >= AXIS_CODES)
        {
            return Err(SparseError::BadAxis(u32::from(bad.axis)));
        }
        if let Some(bad) = connectors.iter().find(|c| c.instance < 0) {
            return Err(SparseError::BadInstance(bad.instance as u32));
        }
        if let Some(at) = bad_instance_start(&instance_start, connectors.len()) {
            return Err(SparseError::BadInstanceStart(at));
        }
        let line_shared = shared_lines(&connectors);
        self.parts.insert(
            part,
            Part {
                connectors,
                instance_start,
                line_shared,
                transient,
            },
        );
        self.forget(part);
        Ok(())
    }

    pub fn unload(&mut self, part: PartKey) {
        self.parts.remove(&part);
        self.forget(part);
    }

    fn forget(&mut self, part: PartKey) {
        self.cache.forget(part);
        if self.turned.as_ref().is_some_and(|(key, _)| *key == part) {
            self.turned = None;
        }
    }

    pub fn pin(&mut self, parts: &[PartKey]) {
        self.cache.pin(parts);
    }

    pub fn revision(&self) -> u32 {
        self.revision
    }

    fn travel_of(&self, class: u32) -> i32 {
        let at = class as usize;
        let (Some(&low), Some(&high)) = (self.line_low.get(at), self.line_high.get(at)) else {
            return 0;
        };
        if low > high {
            0
        } else {
            low.abs().max(high.abs())
        }
    }

    fn model_travel(&self, turned: &Turned) -> i32 {
        turned
            .classes
            .iter()
            .map(|&class| self.travel_of(class))
            .max()
            .unwrap_or(0)
    }

    fn take_turned(&mut self, part: PartKey) -> Result<Turned, SparseError> {
        let class_count = self.classes.classes();
        if let Some((key, turned)) = self.turned.take() {
            if key == part && turned.class_count == class_count {
                return Ok(turned);
            }
            self.cache.checkin(key, turned);
        }
        let cached = if self.cache.touch(part) {
            self.cache.checkout(part)
        } else {
            None
        };
        let turned = match cached {
            Some(turned) if turned.class_count == class_count => turned,
            _ => {
                let loaded = self
                    .parts
                    .get(&part)
                    .ok_or(SparseError::UnknownPart(part))?;
                let built = Turned::build(loaded, &self.classes);
                if loaded.transient {
                    built
                } else {
                    self.cache.keep(part, built);
                    self.cache
                        .checkout(part)
                        .ok_or(SparseError::UnknownPart(part))?
                }
            }
        };
        self.gathered_revision = [None; QUARTER_TURNS];
        Ok(turned)
    }

    fn allocate(&mut self) -> usize {
        if self.free != NO_SLOT {
            let slot = self.free as usize;
            self.free = self.slots[slot].next;
            return slot;
        }
        if self.used == self.slots.len() {
            self.slots.push(Slot::default());
        }
        self.used += 1;
        self.used - 1
    }

    fn count_chunk(&mut self, at: [i32; 3], delta: i32) {
        let key = [
            cell_of(at[0], CHUNK),
            cell_of(at[1], CHUNK),
            cell_of(at[2], CHUNK),
        ];
        let count = self.chunks.entry(key).or_insert(0);
        *count = (*count).max(0) + delta;
    }

    fn placed_at(turned: &Turned, rot: usize, i: usize, pose: SparsePose) -> [i32; 3] {
        let at = turned.position[rot * turned.count + i];
        [
            at[0] + pose.x * SIXTEENTHS_PER_LDU,
            at[1] + pose.y_plates * PLATE_SIXTEENTHS,
            at[2] + pose.z * SIXTEENTHS_PER_LDU,
        ]
    }

    fn placed(
        &self,
        part: PartKey,
        pose: SparsePose,
        placing: &mut Vec<PlacedConnector>,
    ) -> Result<(), SparseError> {
        within_reach(pose)?;
        let loaded = self
            .parts
            .get(&part)
            .ok_or(SparseError::UnknownPart(part))?;
        let rot = usize::from(pose.rot);
        let (cos, sin) = (turn_cos(rot), turn_sin(rot));
        placing.clear();
        placing.extend(
            loaded
                .connectors
                .iter()
                .zip(&loaded.line_shared)
                .enumerate()
                .filter_map(|(i, (&connector, &line_shared))| {
                    let [mx, my, mz] = connector.origin;
                    let at = [
                        cos * mx + sin * mz + pose.x * SIXTEENTHS_PER_LDU,
                        my + pose.y_plates * PLATE_SIXTEENTHS,
                        -sin * mx + cos * mz + pose.z * SIXTEENTHS_PER_LDU,
                    ];
                    let axis = turned_axis(connector.axis, rot);
                    let connector = SparseConnector {
                        roll: turned_roll(connector.roll, rot),
                        ..connector
                    };
                    (self.classes.ball(connector.class)
                        || connector.roll != NO_ROLL
                        || !is_lattice_stud(axis, at[0], at[2]))
                    .then_some(PlacedConnector {
                        index: i as u32,
                        at,
                        axis,
                        connector,
                        line_shared,
                    })
                }),
        );
        Ok(())
    }

    pub fn insert(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        owner: i32,
    ) -> Result<(), SparseError> {
        let mut placing = std::mem::take(&mut self.placing);
        let inserted = self
            .placed(part, pose, &mut placing)
            .map(|()| self.link(&placing, owner));
        self.placing = placing;
        inserted
    }

    fn link(&mut self, placing: &[PlacedConnector], owner: i32) {
        for &placed in placing {
            let PlacedConnector {
                index,
                at,
                axis,
                connector,
                line_shared,
            } = placed;
            let slot = self.allocate();
            let cell = [
                cell_of(at[0], CELL),
                cell_of(at[1], CELL),
                cell_of(at[2], CELL),
            ];
            let region = [
                cell_of(at[0], REGION),
                cell_of(at[1], REGION),
                cell_of(at[2], REGION),
            ];
            let next = self.cells.get(&cell).copied().unwrap_or(NO_SLOT);
            self.cells.insert(cell, slot as i32);
            let head = self.regions.get(&region).copied().unwrap_or(NO_SLOT);
            if head != NO_SLOT {
                self.slots[head as usize].region_prev = slot as i32;
            }
            self.regions.insert(region, slot as i32);
            self.slots[slot] = Slot {
                at,
                axis,
                roll: connector.roll,
                class: connector.class,
                source: connector.source,
                status: connector.status,
                next,
                region_next: head,
                region_prev: NO_SLOT,
                owner,
                connector: index,
                instance: connector.instance,
                shape: connector.shape,
                line_shared,
            };
            self.count_chunk(at, 1);
        }
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn remove(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        owner: i32,
    ) -> Result<(), SparseError> {
        let mut placing = std::mem::take(&mut self.placing);
        let removed = self
            .placed(part, pose, &mut placing)
            .and_then(|()| self.unlink(&placing, owner));
        self.placing = placing;
        removed
    }

    fn unlink(&mut self, placing: &[PlacedConnector], owner: i32) -> Result<(), SparseError> {
        for &PlacedConnector { index, at, .. } in placing {
            let Some(slot) = self.unlink_cell(at, owner, index) else {
                self.gathered_revision = [None; QUARTER_TURNS];
                return Err(SparseError::NothingToRemove(at));
            };
            self.unlink_region(slot);
            self.count_chunk(at, -1);
            self.slots[slot].next = self.free;
            self.free = slot as i32;
        }
        self.revision = self.revision.wrapping_add(1);
        Ok(())
    }

    fn unlink_cell(&mut self, at: [i32; 3], owner: i32, connector: u32) -> Option<usize> {
        let key = [
            cell_of(at[0], CELL),
            cell_of(at[1], CELL),
            cell_of(at[2], CELL),
        ];
        let mut previous = NO_SLOT;
        let mut slot = self.cells.get(&key).copied().unwrap_or(NO_SLOT);
        while slot != NO_SLOT {
            let here = self.slots[slot as usize];
            if here.owner != owner || here.connector != connector {
                previous = slot;
                slot = here.next;
                continue;
            }
            if previous == NO_SLOT {
                self.cells.insert(key, here.next);
            } else {
                self.slots[previous as usize].next = here.next;
            }
            return Some(slot as usize);
        }
        None
    }

    fn unlink_region(&mut self, target: usize) {
        let Slot {
            region_prev,
            region_next,
            at,
            ..
        } = self.slots[target];
        if region_prev == NO_SLOT {
            let key = [
                cell_of(at[0], REGION),
                cell_of(at[1], REGION),
                cell_of(at[2], REGION),
            ];
            self.regions.insert(key, region_next);
        } else {
            self.slots[region_prev as usize].region_next = region_next;
        }
        if region_next != NO_SLOT {
            self.slots[region_next as usize].region_prev = region_prev;
        }
    }

    pub fn clear(&mut self) {
        self.cells.clear();
        self.regions.clear();
        self.chunks.clear();
        self.used = 0;
        self.free = NO_SLOT;
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn placed_changed(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }

    fn reachable(&self, slot: usize, bounds: &[i32; 6], reach: i32) -> bool {
        let here = &self.slots[slot];
        let along = dimension(here.axis);
        let travel = reach.min(self.travel_of(here.class));
        let s = |d: usize| if along == d { travel } else { 0 };
        (0..DIMENSIONS)
            .all(|d| here.at[d] >= bounds[d] - s(d) && here.at[d] <= bounds[d + 3] + s(d))
    }

    fn pairs_with_turn(&self, turned: &Turned, slot: usize, rot: usize) -> bool {
        let here = &self.slots[slot];
        let cc = turned.class_count as usize;
        let row = (rot * AXIS_CODES + usize::from(opposite(here.axis))) * cc;
        self.classes.pairs_of(here.class).any(|p| {
            let partner = self.classes.partner(p) as usize;
            partner < cc && turned.axis_classes[row + partner] == 1
        })
    }

    fn pairable_slot(turned: &Turned, slot: &Slot, rot: usize) -> bool {
        let cc = turned.class_count as usize;
        let class = slot.class as usize;
        class < cc && turned.pairable[(rot * cc + class) * AXIS_CODES + usize::from(slot.axis)] == 1
    }

    fn gathered_covers(&self, rot: usize, reach: i32, bounds: &[i32; 6]) -> bool {
        let wide = &self.gathered_box[rot];
        self.gathered_revision[rot] == Some(self.revision)
            && self.gathered_reach[rot] == reach
            && (0..DIMENSIONS).all(|d| bounds[d] >= wide[d] && bounds[d + 3] <= wide[d + 3])
    }

    fn regather(&mut self, turned: &Turned, rot: usize, reach: i32, bounds: &[i32; 6], own: usize) {
        let mut wide = [0i32; 6];
        for d in 0..DIMENSIONS {
            wide[d] = bounds[d] - GATHER_MARGIN;
            wide[d + 3] = bounds[d + 3] + GATHER_MARGIN;
        }
        self.gathered_box[rot] = wide;
        self.gathered_revision[rot] = Some(self.revision);
        self.gathered_reach[rot] = reach;
        self.gathered_dense[rot] = false;
        let mut list = std::mem::take(&mut self.gathered[rot]);
        list.clear();
        let limit = own as i64 * WALKS_PER_PROBE;
        let low = [wide[0] - reach, wide[1] - reach, wide[2] - reach];
        let high = [wide[3] + reach, wide[4] + reach, wide[5] + reach];
        'chunks: for cx in cell_of(low[0], CHUNK)..=cell_of(high[0], CHUNK) {
            for cy in cell_of(low[1], CHUNK)..=cell_of(high[1], CHUNK) {
                for cz in cell_of(low[2], CHUNK)..=cell_of(high[2], CHUNK) {
                    if self.chunks.get(&[cx, cy, cz]).copied().unwrap_or(0) <= 0 {
                        continue;
                    }
                    let chunk = [cx, cy, cz];
                    let mut r0 = [0i32; 3];
                    let mut r1 = [0i32; 3];
                    for d in 0..DIMENSIONS {
                        r0[d] = (chunk[d] * REGIONS_PER_CHUNK).max(cell_of(low[d], REGION));
                        r1[d] =
                            ((chunk[d] + 1) * REGIONS_PER_CHUNK - 1).min(cell_of(high[d], REGION));
                    }
                    for rx in r0[0]..=r1[0] {
                        for ry in r0[1]..=r1[1] {
                            for rz in r0[2]..=r1[2] {
                                let mut slot =
                                    self.regions.get(&[rx, ry, rz]).copied().unwrap_or(NO_SLOT);
                                while slot != NO_SLOT {
                                    let s = slot as usize;
                                    let next = self.slots[s].region_next;
                                    if self.reachable(s, &wide, reach)
                                        && self.pairs_with_turn(turned, s, rot)
                                    {
                                        if list.len() as i64 >= limit {
                                            self.gathered_dense[rot] = true;
                                            list.clear();
                                            break 'chunks;
                                        }
                                        list.push(slot);
                                    }
                                    slot = next;
                                }
                            }
                        }
                    }
                }
            }
        }
        self.gathered[rot] = list;
    }

    fn gather_near(&mut self, turned: &Turned, pose: SparsePose, own: usize) -> Option<usize> {
        let reach = self.model_travel(turned);
        let rot = usize::from(pose.rot);
        let b = turned.bounds[rot];
        let base = [
            pose.x * SIXTEENTHS_PER_LDU,
            pose.y_plates * PLATE_SIXTEENTHS,
            pose.z * SIXTEENTHS_PER_LDU,
        ];
        let bounds = [
            base[0] + b[0],
            base[1] + b[1],
            base[2] + b[2],
            base[0] + b[3],
            base[1] + b[4],
            base[2] + b[5],
        ];
        if !self.gathered_covers(rot, reach, &bounds) {
            self.regather(turned, rot, reach, &bounds, own);
        }
        if self.gathered_dense[rot] {
            return None;
        }
        let mut budget = own as i64 * WALKS_PER_PROBE;
        self.nearby.clear();
        for j in 0..self.gathered[rot].len() {
            budget -= 1;
            if budget < 0 {
                return None;
            }
            let slot = self.gathered[rot][j];
            if !self.reachable(slot as usize, &bounds, reach) {
                continue;
            }
            budget -= WALKS_PER_PROBE;
            if budget < 0 {
                return None;
            }
            self.nearby.push(slot);
        }
        Some(self.nearby.len())
    }

    pub fn count(&mut self, part: PartKey, pose: SparsePose) -> Result<u32, SparseError> {
        self.mates_at(part, pose, None)
    }

    pub fn mates(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        out: &mut Vec<MateRow>,
    ) -> Result<u32, SparseError> {
        out.clear();
        self.mates_at(part, pose, Some(out))
    }

    pub fn joins_part(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        instance: u32,
        partner: PartnerFilter,
    ) -> Result<bool, SparseError> {
        within_reach(pose)?;
        let turned = self.take_turned(part)?;
        let result = self.joins_part_with(&turned, pose, instance, partner);
        self.turned = Some((part, turned));
        Ok(result)
    }

    pub fn seam(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        except: Option<i32>,
        out: &mut Vec<SeamPair>,
    ) -> Result<(), SparseError> {
        within_reach(pose)?;
        let turned = self.take_turned(part)?;
        self.seam_with(&turned, pose, except, out);
        self.turned = Some((part, turned));
        Ok(())
    }

    fn seam_with(
        &mut self,
        turned: &Turned,
        pose: SparsePose,
        except: Option<i32>,
        out: &mut Vec<SeamPair>,
    ) {
        out.clear();
        if turned.count == 0 {
            return;
        }
        let rot = usize::from(pose.rot);
        let reach = self.model_travel(turned);
        let b = turned.bounds[rot];
        let base = [
            pose.x * SIXTEENTHS_PER_LDU,
            pose.y_plates * PLATE_SIXTEENTHS,
            pose.z * SIXTEENTHS_PER_LDU,
        ];
        let low = [0, 1, 2].map(|d| base[d] + b[d]);
        let high = [0, 1, 2].map(|d| base[d] + b[d + 3]);
        let mut near = std::mem::take(&mut self.nearby);
        near.clear();
        for rx in cell_of(low[0] - reach, REGION)..=cell_of(high[0] + reach, REGION) {
            for ry in cell_of(low[Y], REGION)..=cell_of(high[Y], REGION) {
                for rz in cell_of(low[2] - reach, REGION)..=cell_of(high[2] + reach, REGION) {
                    let mut slot = self.regions.get(&[rx, ry, rz]).copied().unwrap_or(NO_SLOT);
                    while slot != NO_SLOT {
                        let here = &self.slots[slot as usize];
                        let within = (0..DIMENSIONS).all(|d| {
                            let margin = if d == Y { 0 } else { reach };
                            here.at[d] >= low[d] - margin && here.at[d] <= high[d] + margin
                        });
                        if within && !vertical(here.axis) && Some(here.owner) != except {
                            near.push(slot);
                        }
                        slot = here.region_next;
                    }
                }
            }
        }
        for i in 0..turned.count {
            let axis = turned.axis[rot * turned.count + i];
            if vertical(axis) {
                continue;
            }
            let class = turned.connector_class[i];
            let at = Self::placed_at(turned, rot, i, pose);
            let along = dimension(axis);
            let aside = DIMENSIONS - 1 - along;
            for &slot in &near {
                let here = &self.slots[slot as usize];
                if here.axis != opposite(axis)
                    || here.at[Y] != at[Y]
                    || here.at[aside] < low[aside]
                    || here.at[aside] > high[aside]
                    || !self.engages_at(
                        class,
                        here.class,
                        (here.at[along] - at[along]) * sign(axis),
                    )
                {
                    continue;
                }
                out.push(SeamPair {
                    owner: here.owner,
                    class,
                    partner_class: here.class,
                    axis,
                    at,
                    partner_at: here.at,
                });
            }
        }
        self.nearby = near;
    }

    fn joins_part_with(
        &mut self,
        turned: &Turned,
        pose: SparsePose,
        instance: u32,
        partner: PartnerFilter,
    ) -> bool {
        let skipped = lattice_key(pose);
        let first = usize::from(pose.rot) * turned.count;
        self.joints.clear();
        let at = instance as usize;
        let from = turned.instance_start.get(at).copied().unwrap_or(0) as usize;
        let to = turned.instance_start.get(at + 1).copied().unwrap_or(0) as usize;
        for i in from..to {
            let m = first + i;
            if turned.connector_group_key[m] == skipped {
                continue;
            }
            if self.connector_mates(turned, m, pose, None, partner) > 0 {
                return true;
            }
        }
        false
    }

    fn mates_at(
        &mut self,
        part: PartKey,
        pose: SparsePose,
        out: Option<&mut Vec<MateRow>>,
    ) -> Result<u32, SparseError> {
        within_reach(pose)?;
        let turned = self.take_turned(part)?;
        let n = self.mates_with(&turned, pose, out);
        self.turned = Some((part, turned));
        Ok(n)
    }

    fn mates_with(
        &mut self,
        turned: &Turned,
        pose: SparsePose,
        mut out: Option<&mut Vec<MateRow>>,
    ) -> u32 {
        self.joints.clear();
        let skipped = lattice_key(pose);
        let rot = usize::from(pose.rot);
        let own = turned.count - turned.lattice_group_size(rot, skipped);
        if own == 0 {
            return 0;
        }
        let Some(near) = self.gather_near(turned, pose, own) else {
            return self.mates_from_model(turned, pose, skipped, out);
        };
        let mut n = 0;
        for k in 0..near {
            let slot = self.nearby[k] as usize;
            n += self.slot_mates(turned, slot, pose, out.as_deref_mut());
        }
        n
    }

    fn mates_from_model(
        &mut self,
        turned: &Turned,
        pose: SparsePose,
        skipped: i32,
        mut out: Option<&mut Vec<MateRow>>,
    ) -> u32 {
        let rot = usize::from(pose.rot);
        let mut n = 0;
        let mut from = rot * turned.count;
        for g in turned.groups_of_turn[rot] as usize..turned.groups_of_turn[rot + 1] as usize {
            let to = turned.group_end[g] as usize;
            if turned.group_key[g] != skipped {
                for k in from..to {
                    let m = turned.order[k] as usize;
                    n += self.connector_mates(turned, m, pose, out.as_deref_mut(), EVERY_PARTNER);
                }
            }
            from = to;
        }
        n
    }

    fn connector_mates(
        &mut self,
        turned: &Turned,
        m: usize,
        pose: SparsePose,
        mut out: Option<&mut Vec<MateRow>>,
        partner: PartnerFilter,
    ) -> u32 {
        let i = m % turned.count;
        let own = turned.connector_class[i];
        let (low, high) = self.line_reach(own);
        if low > high {
            return 0;
        }
        let rot = usize::from(pose.rot);
        let at = Self::placed_at(turned, rot, i, pose);
        let axis = turned.axis[m];
        let partner_axis = opposite(axis);
        let along_dimension = dimension(axis);
        let step = [axis_step(axis, 0), axis_step(axis, 1), axis_step(axis, 2)];
        let along = at[along_dimension];
        let s = sign(axis);
        let first = along + (s.wrapping_mul(low)).min(s.wrapping_mul(high));
        let last = along + (s.wrapping_mul(low)).max(s.wrapping_mul(high));
        let mut key = [
            cell_of(at[0], CELL),
            cell_of(at[1], CELL),
            cell_of(at[2], CELL),
        ];
        let mut n = 0;
        for c in cell_of(first, CELL)..=cell_of(last, CELL) {
            key[along_dimension] = c;
            let mut slot = self.cells.get(&key).copied().unwrap_or(NO_SLOT);
            while slot != NO_SLOT {
                let here = self.slots[slot as usize];
                slot = here.next;
                if (here.axis != partner_axis && !(turned.ball[i] && self.classes.ball(here.class)))
                    || !rolls_match(here.roll, turned.roll[m])
                {
                    continue;
                }
                let shift = [here.at[0] - at[0], here.at[1] - at[1], here.at[2] - at[2]];
                let d = shift[0].wrapping_mul(step[0])
                    + shift[1].wrapping_mul(step[1])
                    + shift[2].wrapping_mul(step[2]);
                if (0..DIMENSIONS).any(|k| shift[k] != step[k] * d) {
                    continue;
                }
                if partner.owner.is_some_and(|owner| here.owner != owner) {
                    continue;
                }
                if partner
                    .instance
                    .is_some_and(|instance| here.instance != instance)
                {
                    continue;
                }
                if !self.engages_at(own, here.class, d) {
                    continue;
                }
                match out.as_deref_mut() {
                    None => {
                        n += if turned.line_shared[i] == 1 || here.line_shared == 1 {
                            self.new_joint(turned.instance[i], &here, axis, at)
                        } else {
                            1
                        };
                    }
                    Some(rows) => {
                        n += 1;
                        rows.push(Self::row(i, &here, d, axis, at));
                    }
                }
            }
        }
        n
    }

    fn row(i: usize, slot: &Slot, offset: i32, axis: u8, at: [i32; 3]) -> MateRow {
        MateRow {
            connector: i as u32,
            partner_class: slot.class,
            partner_source: slot.source,
            partner_status: slot.status,
            partner_owner: slot.owner,
            partner_instance: slot.instance,
            partner_shape: slot.shape,
            offset,
            axis,
            at,
            partner_at: slot.at,
        }
    }

    fn line_reach(&self, class: u32) -> (i32, i32) {
        let at = class as usize;
        (
            self.line_low.get(at).copied().unwrap_or(1),
            self.line_high.get(at).copied().unwrap_or(0),
        )
    }

    fn engages_at(&self, own: u32, partner: u32, offset: i32) -> bool {
        for p in self.classes.pairs_of(own) {
            if self.classes.partner(p) == partner {
                return self.classes.engages(p, offset);
            }
        }
        false
    }

    fn new_joint(&mut self, instance: i32, slot: &Slot, axis: u8, at: [i32; 3]) -> u32 {
        let along = dimension(axis);
        let key = [
            slot.owner,
            instance,
            slot.instance,
            along as i32,
            if along == X { at[1] } else { at[0] },
            if along == 2 { at[1] } else { at[2] },
        ];
        u32::from(self.joints.insert(key))
    }

    fn slot_mates(
        &mut self,
        turned: &Turned,
        slot: usize,
        pose: SparsePose,
        mut out: Option<&mut Vec<MateRow>>,
    ) -> u32 {
        let rot = usize::from(pose.rot);
        let here = self.slots[slot];
        let wanted = opposite(here.axis);
        if turned.axes_of_turn[rot] & (1 << wanted) == 0 {
            return 0;
        }
        let (low, high) = self.line_reach(here.class);
        if low > high {
            return 0;
        }
        let t = [
            here.at[0] - pose.x * SIXTEENTHS_PER_LDU,
            here.at[1] - pose.y_plates * PLATE_SIXTEENTHS,
            here.at[2] - pose.z * SIXTEENTHS_PER_LDU,
        ];
        let along_dimension = dimension(here.axis);
        let s = sign(here.axis);
        let across = (along_dimension + 1) % DIMENSIONS;
        let beyond = (along_dimension + 2) % DIMENSIONS;
        let along = t[along_dimension];
        let key = [rot as i32, along_dimension as i32, t[across], t[beyond]];
        let Some(&line) = turned.exact.lines.get(&key) else {
            return 0;
        };
        let first = along + (s.wrapping_mul(low)).min(s.wrapping_mul(high));
        let last = along + (s.wrapping_mul(low)).max(s.wrapping_mul(high));
        let line = line as usize;
        let end = turned.exact.start[line + 1] as usize;
        let base = rot * turned.count;
        let mut n = 0;
        let mut k = first_at_least(
            &turned.exact.along,
            turned.exact.start[line] as usize,
            end,
            first,
        );
        while k < end && turned.exact.along[k] <= last {
            let m = turned.exact.order[k] as usize;
            let offset = (turned.exact.along[k] - along).wrapping_mul(s);
            k += 1;
            let i = m - base;
            if (turned.axis[m] != wanted && !turned.ball[i])
                || !rolls_match(turned.roll[m], here.roll)
            {
                continue;
            }
            if !self.engages_at(here.class, turned.connector_class[i], offset) {
                continue;
            }
            let shares = turned.line_shared[i] == 1 || here.line_shared == 1;
            if out.is_none() && !shares {
                n += 1;
                continue;
            }
            let at = Self::placed_at(turned, rot, i, pose);
            match out.as_deref_mut() {
                None => n += self.new_joint(turned.instance[i], &here, wanted, at),
                Some(rows) => {
                    n += 1;
                    rows.push(Self::row(i, &here, offset, wanted, at));
                }
            }
        }
        n
    }

    pub fn box_seat(
        &mut self,
        part: PartKey,
        rot: u8,
        ray: [f64; 6],
        reach: f64,
        skip_owner: Option<i32>,
    ) -> Result<Option<BoxSeat>, SparseError> {
        let turned = self.take_turned(part)?;
        let seat = self.box_seat_of(
            &turned,
            usize::from(rot) % QUARTER_TURNS,
            ray,
            reach,
            skip_owner,
        );
        self.turned = Some((part, turned));
        Ok(seat)
    }

    fn box_seat_of(
        &self,
        turned: &Turned,
        rot: usize,
        ray: [f64; 6],
        reach: f64,
        skip_owner: Option<i32>,
    ) -> Option<BoxSeat> {
        let base = rot * turned.count;
        let held: Vec<usize> = (base..base + turned.count)
            .filter(|&m| {
                let roll = turned.roll[m];
                roll != NO_ROLL && roll != REFUSED_ROLL
            })
            .collect();
        if held.is_empty() {
            return None;
        }
        let length = (ray[3] * ray[3] + ray[4] * ray[4] + ray[5] * ray[5]).sqrt();
        if length == 0.0 {
            return None;
        }
        let unit = [ray[3] / length, ray[4] / length, ray[5] / length];
        let per = f64::from(SIXTEENTHS_PER_LDU);
        let mut best: Option<(f64, f64, BoxSeat)> = None;
        for &head in self.regions.values() {
            let mut slot = head;
            while slot != NO_SLOT {
                let here = &self.slots[slot as usize];
                slot = here.region_next;
                if here.roll == NO_ROLL
                    || here.roll == REFUSED_ROLL
                    || Some(here.owner) == skip_owner
                {
                    continue;
                }
                let p = here.at.map(|v| f64::from(v) / per);
                let d = [p[0] - ray[0], p[1] - ray[1], p[2] - ray[2]];
                let along = d[0] * unit[0] + d[1] * unit[1] + d[2] * unit[2];
                let gap = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - along * along).max(0.0);
                if along < 0.0
                    || gap > reach * reach
                    || best.is_some_and(|(g, a, _)| g < gap || (g == gap && a <= along))
                {
                    continue;
                }
                let wanted = opposite(here.axis);
                for &m in &held {
                    if turned.axis[m] != wanted || turned.roll[m] != here.roll {
                        continue;
                    }
                    let own = turned.connector_class[m - base];
                    let mates = self
                        .classes
                        .pairs_of(own)
                        .any(|pair| self.classes.partner(pair) == here.class);
                    if !mates {
                        continue;
                    }
                    let local = turned.position[m];
                    let t = [
                        here.at[0] - local[0],
                        here.at[1] - local[1],
                        here.at[2] - local[2],
                    ];
                    if t[1] < 0 {
                        continue;
                    }
                    best = Some((gap, along, BoxSeat::of(t, rot)));
                    break;
                }
            }
        }
        best.map(|(_, _, seat)| seat)
    }

    pub fn propose(
        &mut self,
        part: PartKey,
        window: SparseWindow,
        lattice_only: bool,
        progress: &mut WalkProgress,
        budget: Option<i64>,
        out: &mut Vec<[i32; 4]>,
    ) -> Result<bool, SparseError> {
        out.clear();
        spanning_within_reach(window.pose, window.cells, window.plates)?;
        if progress.resumed && progress.revision != self.revision {
            return Err(SparseError::MovedWhilePaused);
        }
        progress.revision = self.revision;
        let mut turned = self.take_turned(part)?;
        if lattice_only {
            turned.build_lattice_indexes();
        }
        let finished = self.propose_with(&turned, window, lattice_only, progress, budget, out);
        self.turned = Some((part, turned));
        Ok(finished)
    }

    fn propose_with(
        &mut self,
        turned: &Turned,
        window: SparseWindow,
        lattice_only: bool,
        progress: &mut WalkProgress,
        budget: Option<i64>,
        out: &mut Vec<[i32; 4]>,
    ) -> bool {
        let reach = self.model_travel(turned);
        let span_xz = window.cells * STUD_SIXTEENTHS + reach;
        let span_y = window.plates * PLATE_SIXTEENTHS + reach;
        let base = [
            window.pose.x * SIXTEENTHS_PER_LDU,
            window.pose.y_plates * PLATE_SIXTEENTHS,
            window.pose.z * SIXTEENTHS_PER_LDU,
        ];
        let mut left = budget;
        for t in progress.turn..u32::from(window.turns) {
            let rot = (usize::from(window.pose.rot) + t as usize) % QUARTER_TURNS;
            let b = turned.bounds[rot];
            let span = [span_xz, span_y, span_xz];
            let mut low = [0i32; 3];
            let mut high = [0i32; 3];
            for d in 0..DIMENSIONS {
                low[d] = base[d] + b[d] - span[d];
                high[d] = base[d] + b[d + 3] + span[d];
            }
            let from = [
                cell_of(low[0], REGION),
                cell_of(low[1], REGION),
                cell_of(low[2], REGION),
            ];
            let across_y = cell_of(high[1], REGION) - from[1] + 1;
            let across_z = cell_of(high[2], REGION) - from[2] + 1;
            let cells = ((cell_of(high[0], REGION) - from[0] + 1) * across_y * across_z) as u32;
            let near = [
                low[0] + reach,
                low[1] + reach,
                low[2] + reach,
                high[0] - reach,
                high[1] - reach,
                high[2] - reach,
            ];
            for c in progress.cell..cells {
                let c = c as i32;
                let key = [
                    from[0] + c / (across_y * across_z),
                    from[1] + (c / across_z) % across_y,
                    from[2] + c % across_z,
                ];
                let mut slot = if progress.slot == NO_SLOT {
                    self.regions.get(&key).copied().unwrap_or(NO_SLOT)
                } else {
                    progress.slot
                };
                progress.slot = NO_SLOT;
                while slot != NO_SLOT {
                    if left.is_some_and(|remaining| remaining <= 0) {
                        progress.turn = t;
                        progress.cell = c as u32;
                        progress.slot = slot;
                        progress.resumed = true;
                        return false;
                    }
                    if let Some(remaining) = left.as_mut() {
                        *remaining -= 1;
                    }
                    let here = self.slots[slot as usize];
                    let next = here.region_next;
                    if (!lattice_only || Self::pairable_slot(turned, &here, rot))
                        && self.reachable(slot as usize, &near, reach)
                    {
                        let walk = Walk {
                            window,
                            travel: reach.min(self.travel_of(here.class)),
                            lattice_only,
                        };
                        self.propose_from_slot(turned, &here, rot, walk, out);
                    }
                    slot = next;
                }
            }
            progress.cell = 0;
        }
        true
    }

    fn propose_from_slot(
        &mut self,
        turned: &Turned,
        here: &Slot,
        rot: usize,
        walk: Walk,
        out: &mut Vec<[i32; 4]>,
    ) {
        let Walk {
            window,
            travel,
            lattice_only,
        } = walk;
        let wanted = opposite(here.axis);
        if turned.axes_of_turn[rot] & (1 << wanted) == 0 {
            return;
        }
        let s = [
            here.at[0] - window.pose.x * SIXTEENTHS_PER_LDU,
            here.at[1] - window.pose.y_plates * PLATE_SIXTEENTHS,
            here.at[2] - window.pose.z * SIXTEENTHS_PER_LDU,
        ];
        if lattice_only && !turned.has_off_axis_phase(rot, wanted, s) {
            return;
        }
        let span_xz = window.cells * STUD_SIXTEENTHS;
        let span_y = window.plates * PLATE_SIXTEENTHS;
        let a = [
            axis_step(wanted, 0).abs() * travel,
            axis_step(wanted, 1).abs() * travel,
            axis_step(wanted, 2).abs() * travel,
        ];
        let wanted_dimension = dimension(wanted);
        let wanted_sign = sign(wanted);
        let s_along = s[wanted_dimension];
        let span_along = if wanted_dimension == Y {
            span_y
        } else {
            span_xz
        };
        let lattice_step = if wanted_dimension == Y {
            PLATE_SIXTEENTHS
        } else if lattice_only {
            STUD_SIXTEENTHS
        } else {
            SIXTEENTHS_PER_LDU
        };
        let plan_step = if lattice_only {
            STUD_SIXTEENTHS
        } else {
            SIXTEENTHS_PER_LDU
        };
        let spans = [span_xz, span_y, span_xz];
        let mut block = [0i32; 6];
        for d in 0..DIMENSIONS {
            block[d] = cell_of(s[d] - spans[d] - a[d], CELL);
            block[d + 3] = cell_of(s[d] + spans[d] + a[d], CELL);
        }
        if lattice_only {
            self.in_block_pairing(turned, rot, wanted, here.roll, &block, here.class);
        } else {
            self.in_block(turned, rot, wanted, here.roll, &block);
        }
        let candidates = std::mem::take(&mut self.candidates);
        for &m in &candidates {
            let m = m as usize;
            let p = turned.position[m];
            let shift = [
                if wanted_dimension == 0 {
                    0
                } else {
                    s[0] - p[0]
                },
                if wanted_dimension == 1 {
                    0
                } else {
                    s[1] - p[1]
                },
                if wanted_dimension == 2 {
                    0
                } else {
                    s[2] - p[2]
                },
            ];
            if !shift_fits_window(shift, plan_step, span_xz, window.plates) {
                continue;
            }
            let i = m - rot * turned.count;
            let own = turned.connector_class[i];
            let along = s_along - p[wanted_dimension];
            let lowest = wanted_sign.wrapping_mul(along) - span_along;
            let highest = wanted_sign.wrapping_mul(along) + span_along;
            for pair in self.classes.pairs_of(own) {
                if self.classes.partner(pair) != here.class {
                    continue;
                }
                let ranges = self.classes.ranges_of(pair);
                let mut r = self.classes.first_range_reaching(pair, lowest);
                while r < ranges.end && self.classes.range_low(r) <= highest {
                    let top = self.classes.range_high(r).min(highest);
                    let from = self.classes.range_low(r).max(lowest);
                    let on_lattice = wanted_sign.wrapping_mul(along) - from;
                    let mut d = from + on_lattice.rem_euclid(lattice_step);
                    while d <= top {
                        let shift = [
                            s[0] - axis_step(wanted, 0) * d - p[0],
                            s[1] - axis_step(wanted, 1) * d - p[1],
                            s[2] - axis_step(wanted, 2) * d - p[2],
                        ];
                        if shift_fits_window(shift, plan_step, span_xz, window.plates) {
                            out.push([
                                window.pose.x + shift[0] / SIXTEENTHS_PER_LDU,
                                window.pose.z + shift[2] / SIXTEENTHS_PER_LDU,
                                window.pose.y_plates + shift[1] / PLATE_SIXTEENTHS,
                                rot as i32,
                            ]);
                        }
                        d += lattice_step;
                    }
                    r += 1;
                }
            }
        }
        self.candidates = candidates;
    }

    fn scans_before(turned: &Turned, a: u32, b: u32) -> bool {
        let pa = turned.position[a as usize];
        let pb = turned.position[b as usize];
        for d in 0..DIMENSIONS {
            let (ca, cb) = (cell_of(pa[d], CELL), cell_of(pb[d], CELL));
            if ca != cb {
                return ca < cb;
            }
        }
        a > b
    }

    fn in_block(&mut self, turned: &Turned, rot: usize, wanted: u8, roll: u8, block: &[i32; 6]) {
        self.candidates.clear();
        let along = dimension(wanted);
        let across = (along + 1) % DIMENSIONS;
        let beyond = (along + 2) % DIMENSIONS;
        let along_low = block[along] * CELL;
        let along_high = (block[along + 3] + 1) * CELL - 1;
        for a in block[across]..=block[across + 3] {
            for b in block[beyond]..=block[beyond + 3] {
                let key = [rot as i32, along as i32, a, b];
                let Some(&line) = turned.column.lines.get(&key) else {
                    continue;
                };
                let line = line as usize;
                let end = turned.column.start[line + 1] as usize;
                let mut k = first_at_least(
                    &turned.column.along,
                    turned.column.start[line] as usize,
                    end,
                    along_low,
                );
                while k < end && turned.column.along[k] <= along_high {
                    let m = turned.column.order[k];
                    k += 1;
                    let at = m as usize;
                    if (turned.axis[at] != wanted && !turned.ball[at % turned.count.max(1)])
                        || !rolls_match(turned.roll[at], roll)
                    {
                        continue;
                    }
                    let mut j = self.candidates.len();
                    self.candidates.push(m);
                    while j > 0 && Self::scans_before(turned, m, self.candidates[j - 1]) {
                        self.candidates[j] = self.candidates[j - 1];
                        j -= 1;
                    }
                    self.candidates[j] = m;
                }
            }
        }
    }

    fn in_block_pairing(
        &mut self,
        turned: &Turned,
        rot: usize,
        wanted: u8,
        roll: u8,
        block: &[i32; 6],
        slot_class: u32,
    ) {
        self.candidates.clear();
        let Some(rows) = turned.rows.as_ref() else {
            return;
        };
        let along = dimension(wanted);
        let across = (along + 1) % DIMENSIONS;
        let beyond = (along + 2) % DIMENSIONS;
        let along_low = block[along] * CELL;
        let along_high = (block[along + 3] + 1) * CELL - 1;
        let turned_dimension = rot * DIMENSIONS + along;
        let rows_end = rows.dimension_row_start[turned_dimension + 1] as usize;
        let cc = turned.class_count as usize;
        let mut r = first_at_least(
            &rows.row_across,
            rows.dimension_row_start[turned_dimension] as usize,
            rows_end,
            block[across],
        );
        while r < rows_end && rows.row_across[r] <= block[across + 3] {
            let row_end = rows.row_start[r + 1] as usize;
            let mut c = first_at_least(
                &rows.row_beyond,
                rows.row_start[r] as usize,
                row_end,
                block[beyond],
            );
            while c < row_end && rows.row_beyond[c] <= block[beyond + 3] {
                let line = rows.row_line[c] as usize;
                let end = turned.column.start[line + 1] as usize;
                let mut k = first_at_least(
                    &turned.column.along,
                    turned.column.start[line] as usize,
                    end,
                    along_low,
                );
                while k < end && turned.column.along[k] <= along_high {
                    let m = turned.column.order[k];
                    k += 1;
                    let at = m as usize;
                    if (turned.axis[at] != wanted && !turned.ball[at % turned.count.max(1)])
                        || !rolls_match(turned.roll[at], roll)
                    {
                        continue;
                    }
                    let own = turned.connector_class[m as usize - rot * turned.count] as usize;
                    if turned.pairs_with.get(own * cc + slot_class as usize) == Some(&1) {
                        self.candidates.push(m);
                    }
                }
                c += 1;
            }
            r += 1;
        }
    }
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::Gender;
    use crate::stud_lattice::round_table;
    use brick_connect::CAP_ROOT;

    const PIN: u32 = 0;
    const HOLE: u32 = 1;
    const POS_X: u8 = 0;
    const NEG_X: u8 = 1;
    const PINS: PartKey = PartKey(1);
    const HOLES: PartKey = PartKey(2);

    const UNCAPPED: u8 = 0;
    const PIN_LENGTH_LDU: f64 = 20.0;
    const HOLE_LENGTH_LDU: f64 = 10.0;

    fn pin_and_hole_classes() -> MateClassTable {
        round_table(&[
            (CAP_ROOT, PIN_LENGTH_LDU, Gender::Male),
            (UNCAPPED, HOLE_LENGTH_LDU, Gender::Female),
        ])
    }

    fn pin_only_classes() -> MateClassTable {
        round_table(&[(CAP_ROOT, PIN_LENGTH_LDU, Gender::Male)])
    }

    fn finder() -> SparseFinder {
        let mut finder = SparseFinder::new();
        finder.set_classes(pin_and_hole_classes());
        let connector = |x: i32, z: i32, axis: u8, class: u32, instance: i32| SparseConnector {
            origin: [x, 64, z],
            axis,
            roll: NO_ROLL,
            class,
            source: 0,
            status: 0,
            instance,
            shape: 0,
        };
        let pins = vec![
            connector(0, 0, POS_X, PIN, 0),
            connector(0, 320, POS_X, PIN, 0),
            connector(160, 640, POS_X, PIN, 1),
        ];
        let holes = vec![
            connector(0, 0, NEG_X, HOLE, 0),
            connector(0, 320, NEG_X, HOLE, 0),
        ];
        finder.load(PINS, pins, vec![0, 2, 3], false).unwrap();
        finder.load(HOLES, holes, vec![0, 2], false).unwrap();
        finder
    }

    fn pose(x: i32, z: i32) -> SparsePose {
        SparsePose {
            x,
            z,
            y_plates: 0,
            rot: 0,
        }
    }

    #[test]
    fn marks_the_connectors_that_share_a_line_within_one_instance_whatever_order_the_part_lists_them_in(
    ) {
        let at = |origin: [i32; 3], axis: u8, instance: i32| SparseConnector {
            origin,
            axis,
            roll: NO_ROLL,
            class: PIN,
            source: 0,
            status: 0,
            instance,
            shape: 0,
        };
        let along_z = 4;
        let grouped = [
            at([0, 64, 0], POS_X, 0),
            at([160, 64, 0], NEG_X, 0),
            at([0, 64, 320], POS_X, 0),
            at([320, 64, 0], POS_X, 1),
            at([0, 0, 0], along_z, 1),
            at([0, 0, 160], along_z + 1, 1),
        ];
        let shared = [1, 1, 0, 0, 1, 1];
        let order = [3, 0, 4, 1, 5, 2];
        let interleaved: Vec<SparseConnector> = order.iter().map(|&i| grouped[i]).collect();

        assert_eq!(shared_lines(&grouped), shared);
        assert_eq!(
            shared_lines(&interleaved),
            order.iter().map(|&i| shared[i]).collect::<Vec<u8>>()
        );
    }

    #[test]
    fn refuses_instance_starts_that_start_past_0_run_backwards_past_the_connectors_or_short_of_them(
    ) {
        let mut finder = finder();
        let connector = SparseConnector {
            origin: [0, 64, 0],
            axis: POS_X,
            roll: NO_ROLL,
            class: PIN,
            source: 0,
            status: 0,
            instance: 0,
            shape: 0,
        };
        for (count, starts, at) in [
            (3, vec![0, 4], 1),
            (3, vec![0, 2, 1, 3], 2),
            (3, vec![0, 2], 1),
            (3, vec![], 0),
            (2, vec![1, 2], 0),
            (3, vec![1, 3], 0),
        ] {
            assert_eq!(
                finder.load(PartKey(9), vec![connector; count], starts.clone(), false),
                Err(SparseError::BadInstanceStart(at)),
                "{count} connectors, {starts:?}"
            );
        }
        assert_eq!(
            finder.joins_part(PartKey(9), pose(0, 0), 0, EVERY_PARTNER),
            Err(SparseError::UnknownPart(PartKey(9)))
        );
        assert_eq!(
            finder.load(PartKey(9), vec![connector; 3], vec![0, 1, 3], false),
            Ok(())
        );
    }

    #[test]
    fn a_ball_joins_a_socket_at_its_centre_whatever_axis_either_carries() {
        use brick_connect::{FaceSection, SnapShape, SPHERE};
        let ball = SnapShape::new(
            0,
            false,
            None,
            &[FaceSection {
                code: SPHERE,
                size: 8.0,
                length: 0.0,
            }],
        )
        .expect("a ball reads");
        let shapes = [ball];
        let mut classes = crate::stud_lattice::MateClasses::default();
        let male = classes.class_of(&shapes, 0, Gender::Male).unwrap();
        let female = classes.class_of(&shapes, 0, Gender::Female).unwrap();
        let table = classes.refresh(&shapes).expect("new classes");
        for male_axis in 0..6u8 {
            for female_axis in 0..6u8 {
                let mut finder = SparseFinder::new();
                finder.set_classes(table.clone());
                let connector = |origin, axis, class| SparseConnector {
                    origin,
                    axis,
                    class,
                    source: 0,
                    status: 0,
                    instance: 0,
                    shape: 0,
                    roll: NO_ROLL,
                };
                finder
                    .load(
                        HOLES,
                        vec![connector([160, 0, 0], female_axis, female)],
                        vec![0, 1],
                        false,
                    )
                    .unwrap();
                finder
                    .load(
                        PINS,
                        vec![connector([0, 0, 0], male_axis, male)],
                        vec![0, 1],
                        false,
                    )
                    .unwrap();
                finder.insert(HOLES, pose(0, 0), 7).unwrap();
                let seated = SparsePose {
                    x: 10,
                    z: 0,
                    y_plates: 4,
                    rot: 0,
                };
                let level = pose(10, 0);
                assert_eq!(
                    finder.count(PINS, level).unwrap(),
                    1,
                    "{male_axis} {female_axis}"
                );
                assert!(finder.joins_part(PINS, level, 0, EVERY_PARTNER).unwrap());
                assert_eq!(finder.count(PINS, seated).unwrap(), 0);
                let mut out = Vec::new();
                let window = SparseWindow {
                    pose: pose(0, 0),
                    cells: 1,
                    plates: 4,
                    turns: 1,
                };
                finder
                    .propose(
                        PINS,
                        window,
                        false,
                        &mut WalkProgress {
                            turn: 0,
                            cell: 0,
                            slot: NO_SLOT,
                            resumed: false,
                            revision: 0,
                        },
                        None,
                        &mut out,
                    )
                    .unwrap();
                assert!(
                    out.contains(&[10, 0, 0, 0]),
                    "{male_axis} {female_axis}: {out:?}"
                );
            }
        }
    }

    #[test]
    fn joins_any_partner_owner_or_instance_where_the_filter_word_is_every() {
        let mut finder = finder();
        finder.insert(HOLES, pose(10, 0), 7).unwrap();
        let joins = |finder: &mut SparseFinder, owner, instance| {
            finder
                .joins_part(PINS, pose(5, 0), 0, PartnerFilter::of(owner, instance))
                .unwrap()
        };
        assert!(joins(&mut finder, 7, 0));
        assert!(joins(&mut finder, EVERY, 0));
        assert!(joins(&mut finder, 7, EVERY));
        assert!(joins(&mut finder, EVERY, EVERY));
        assert!(!joins(&mut finder, 8, EVERY));
        assert!(!joins(&mut finder, EVERY, 1));
    }

    #[test]
    fn placing_and_removing_parts_builds_no_held_index_for_them() {
        let mut finder = finder();
        finder.insert(PINS, pose(0, 0), 1).unwrap();
        finder.insert(HOLES, pose(320, 0), 2).unwrap();
        finder.remove(HOLES, pose(320, 0), 2).unwrap();
        assert!(finder.turned.is_none());
        assert!(finder.cache.get(PINS).is_none() && finder.cache.get(HOLES).is_none());
    }

    #[test]
    fn removing_what_was_inserted_leaves_nothing_to_mate_and_a_second_remove_is_refused() {
        let mut finder = finder();
        finder.insert(HOLES, pose(10, 0), 7).unwrap();
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(2));
        finder.remove(HOLES, pose(10, 0), 7).unwrap();
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(0));
        assert!(matches!(
            finder.remove(HOLES, pose(10, 0), 7),
            Err(SparseError::NothingToRemove(_))
        ));
    }

    fn pins_on_the_lattice_near(finder: &mut SparseFinder, x: i32) -> Vec<[i32; 4]> {
        let window = SparseWindow {
            pose: pose(x, 0),
            cells: 2,
            plates: 1,
            turns: 4,
        };
        let mut progress = WalkProgress {
            turn: 0,
            cell: 0,
            slot: NO_SLOT,
            resumed: false,
            revision: 0,
        };
        let mut proposed = Vec::new();
        assert_eq!(
            finder.propose(PINS, window, true, &mut progress, None, &mut proposed),
            Ok(true)
        );
        proposed
    }

    #[test]
    fn proposes_the_pins_onto_holes_whose_class_arrived_after_the_pins_were_last_turned_as_it_does_with_every_class_known_first(
    ) {
        let holes_at = 40;
        let mut known_first = finder();
        known_first.insert(HOLES, pose(holes_at, 0), 7).unwrap();
        let mut arrived_later = finder();
        arrived_later.set_classes(pin_only_classes());
        arrived_later.insert(HOLES, pose(holes_at, 0), 7).unwrap();
        let before_the_hole_class = pins_on_the_lattice_near(&mut arrived_later, holes_at);
        arrived_later.set_classes(pin_and_hole_classes());

        let proposed = pins_on_the_lattice_near(&mut arrived_later, holes_at);

        let expected = pins_on_the_lattice_near(&mut known_first, holes_at);
        assert!(before_the_hole_class.is_empty());
        assert!(!expected.is_empty());
        assert_eq!(proposed, expected);
    }

    #[test]
    fn a_remove_refused_partway_leaves_no_mate_on_the_connectors_it_took_out() {
        let mut finder = finder();
        let longer = PartKey(3);
        let mut connectors = finder.parts[&HOLES].connectors.clone();
        connectors.push(SparseConnector {
            origin: [0, 64, 960],
            ..connectors[0]
        });
        finder.load(longer, connectors, vec![0, 3], false).unwrap();
        finder.insert(HOLES, pose(10, 0), 7).unwrap();
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(2));
        assert!(matches!(
            finder.remove(longer, pose(10, 0), 7),
            Err(SparseError::NothingToRemove(_))
        ));
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(0));
    }

    #[test]
    fn a_walk_paused_after_every_slot_proposes_what_the_whole_walk_proposes() {
        let mut finder = finder();
        for (owner, x) in [(1, 10), (2, 50), (3, -30), (4, 90)] {
            finder.insert(HOLES, pose(x, 0), owner).unwrap();
        }
        let window = SparseWindow {
            pose: pose(20, 0),
            cells: 3,
            plates: 1,
            turns: 4,
        };
        let start = WalkProgress {
            turn: 0,
            cell: 0,
            slot: NO_SLOT,
            resumed: false,
            revision: 0,
        };
        let mut whole = Vec::new();
        let mut progress = start;
        assert_eq!(
            finder.propose(PINS, window, false, &mut progress, None, &mut whole),
            Ok(true)
        );
        let mut sliced = Vec::new();
        let mut slice = Vec::new();
        let mut progress = start;
        let mut pauses = 0;
        while !finder
            .propose(PINS, window, false, &mut progress, Some(1), &mut slice)
            .unwrap()
        {
            sliced.extend_from_slice(&slice);
            pauses += 1;
        }
        sliced.extend_from_slice(&slice);
        assert!(!whole.is_empty());
        assert!(pauses > 4);
        assert_eq!(sliced, whole);
    }

    #[test]
    fn a_pose_or_a_window_past_reach_is_refused_and_never_answered_as_the_near_pose_it_wraps_onto()
    {
        let reach = REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU;
        let wrap = 1 << 28;
        let mut finder = finder();
        finder.insert(HOLES, pose(10, 0), 7).unwrap();
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(2));
        let high = |y_plates: i32| SparsePose {
            y_plates,
            ..pose(5, 0)
        };
        let start = WalkProgress {
            turn: 0,
            cell: 0,
            slot: NO_SLOT,
            resumed: false,
            revision: 0,
        };
        let window = |pose: SparsePose, cells: i32, plates: i32| SparseWindow {
            pose,
            cells,
            plates,
            turns: 4,
        };
        let mut rows = Vec::new();
        let mut pairs = Vec::new();
        let mut walked = Vec::new();
        for far in [
            pose(5 + wrap, 0),
            pose(5, wrap),
            pose(reach + 1, 0),
            pose(0, -reach - 1),
            pose(i32::MIN, 0),
            high(REACH_SIXTEENTHS / PLATE_SIXTEENTHS + 1),
            high(i32::MAX),
        ] {
            let refused = SparseError::PoseOutOfReach(far);
            assert_eq!(finder.count(PINS, far), Err(refused));
            assert_eq!(finder.mates(PINS, far, &mut rows), Err(refused));
            assert_eq!(
                finder.joins_part(PINS, far, 0, PartnerFilter::of(EVERY, EVERY)),
                Err(refused)
            );
            assert_eq!(finder.seam(PINS, far, None, &mut pairs), Err(refused));
            assert_eq!(finder.insert(PINS, far, 9), Err(refused));
            assert_eq!(finder.remove(HOLES, far, 7), Err(refused));
            assert_eq!(
                finder.propose(
                    PINS,
                    window(far, 2, 1),
                    true,
                    &mut { start },
                    None,
                    &mut walked
                ),
                Err(refused)
            );
        }
        assert_eq!(finder.count(PINS, pose(5, 0)), Ok(2));

        for edge in [
            pose(reach, 0),
            pose(-reach, 0),
            pose(0, reach),
            pose(0, -reach),
        ] {
            assert_eq!(finder.count(PINS, edge), Ok(0), "{edge:?}");
        }
        let near_the_edge = pose(reach - 2 * STUD_SIXTEENTHS / SIXTEENTHS_PER_LDU, 0);
        assert_eq!(
            finder.propose(
                PINS,
                window(near_the_edge, 2, 1),
                true,
                &mut { start },
                None,
                &mut walked
            ),
            Ok(true)
        );
        for (cells, plates) in [(3, 1), (-3, 1), (i32::MAX, 1), (2, i32::MAX), (2, i32::MIN)] {
            assert_eq!(
                finder.propose(
                    PINS,
                    window(near_the_edge, cells, plates),
                    true,
                    &mut { start },
                    None,
                    &mut walked
                ),
                Err(SparseError::PoseOutOfReach(near_the_edge)),
                "{cells} cells, {plates} plates"
            );
        }
    }
}
