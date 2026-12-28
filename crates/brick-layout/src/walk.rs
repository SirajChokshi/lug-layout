use rustc_hash::{FxHashMap, FxHashSet};

use crate::bodies::BodyError;
use crate::check::{
    CheckError, CheckOp, CheckQuery, CheckWorlds, Checked, Checker, Footing, HeldPins, PluginMate,
    Support, WalkExempt, NO_PLACEMENT,
};
use crate::ids::{PartKey, PlacementId};
use crate::pose::LatticePose;
use crate::rest::{Rest, RestError};
use crate::side_flush::SideFlush;
use crate::solver::{Candidates, ProposalProgress, SnapWindow, SolverError, StudTops, Votes};
use crate::sparse::WalkProgress;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_LDU, PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_LDU, STUD_SIXTEENTHS};
use crate::volume::{turned_cell_box, PartVisit, PosedCells, VolumePose, NO_PART_INSTANCE};
use crate::world::{Group, HeldPart, WorldError};

const TURNS: i32 = 4;
const TURN_KEYS: u64 = 3 * TURNS as u64;
const NO_REGION: i32 = -1;
const COVER_ATTEMPTS: u32 = 2;
const PROPOSAL_SLOTS: i64 = 64;
const RESTARTS_BEFORE_UNSLICED_WALK: u32 = 2;
const MEMO_SIZE: usize = 1 << 15;
const MEMO_MASK: usize = MEMO_SIZE - 1;
const MEMO_FULL: usize = MEMO_SIZE >> 1;
const UNKNOWN: i32 = -1;
const FREE: i8 = 1;
const BLOCKED: i8 = 2;
const NO_LIFT: i32 = 0x3fff_ffff;
const MOST_CELLS: i32 = 256;
const MOST_PLATES: i32 = 256;
const HASH_X: u32 = 0x9e37_79b1;
const HASH_Z: u32 = 0x85eb_ca77;
const HASH_Y: u32 = 0xc2b2_ae3d;
const HASH_ROT: u32 = 0x27d4_eb2f;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalkError {
    Check(CheckError),
    Window,
    Idle,
    MemoFull,
}

impl From<CheckError> for WalkError {
    fn from(error: CheckError) -> Self {
        Self::Check(error)
    }
}

impl From<SolverError> for WalkError {
    fn from(error: SolverError) -> Self {
        Self::Check(CheckError::Solver(error))
    }
}

impl From<BodyError> for WalkError {
    fn from(error: BodyError) -> Self {
        Self::Check(CheckError::Body(error))
    }
}

impl From<RestError> for WalkError {
    fn from(error: RestError) -> Self {
        Self::Check(CheckError::Rest(error))
    }
}

impl From<WorldError> for WalkError {
    fn from(error: WorldError) -> Self {
        Self::Check(CheckError::World(error))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WalkWindow {
    pub pose: LatticePose,
    pub cells: i32,
    pub plates: i32,
    pub turns: u8,
    pub first_turn: u8,
    pub radius: f64,
}

impl WalkWindow {
    fn valid(&self) -> bool {
        (0..=MOST_CELLS).contains(&self.cells)
            && (0..=MOST_PLATES).contains(&self.plates)
            && (1..=TURNS as u8).contains(&self.turns)
            && self.first_turn < TURNS as u8
            && !self.radius.is_nan()
    }

    fn reaches_beyond_cursor(&self) -> bool {
        self.radius > 0.0 || self.plates > 0 || self.turns > 1
    }

    fn across(&self) -> i32 {
        2 * self.cells + 1
    }

    fn levels(&self) -> i32 {
        2 * self.plates + 1
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Aim {
    pub solver: u32,
    pub solver_part: PartKey,
    pub body: u64,
    pub rest_part: PartKey,
    pub window: WalkWindow,
    pub table_y_plates: i32,
    pub moving: Option<i32>,
    pub revision: u32,
    pub pins: Option<HeldPins>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Settled,
    Running,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Aimed {
    pub step: Step,
    pub checked: Checked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Chosen {
    pub pose: LatticePose,
    pub votes: u32,
    pub footing: Footing,
    pub footed_by: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Advanced {
    pub step: Step,
    pub walked: u32,
    pub chosen: Option<Chosen>,
}

#[derive(Default)]
pub struct PluginStage {
    cursor_votes: u32,
    cursor_mates: Vec<PluginMate>,
    held: Vec<LatticePose>,
    turned: Vec<LatticePose>,
    at: FxHashMap<LatticePose, (u32, usize, usize)>,
    mates: Vec<PluginMate>,
}

impl PluginStage {
    pub fn clear(&mut self) {
        self.cursor_votes = 0;
        self.cursor_mates.clear();
        self.held.clear();
        self.turned.clear();
        self.at.clear();
        self.mates.clear();
    }

    pub fn cursor(&mut self, votes: u32, mates: impl IntoIterator<Item = PluginMate>) {
        self.cursor_votes = votes;
        self.cursor_mates.extend(mates);
    }

    pub fn propose(&mut self, turned: bool, pose: LatticePose) {
        if turned {
            self.turned.push(pose);
        } else {
            self.held.push(pose);
        }
    }

    pub fn at(
        &mut self,
        pose: LatticePose,
        votes: u32,
        mates: impl IntoIterator<Item = PluginMate>,
    ) {
        let from = self.mates.len();
        self.mates.extend(mates);
        self.at.insert(pose, (votes, from, self.mates.len()));
    }

    fn votes_at(&self, pose: LatticePose) -> u32 {
        self.at.get(&pose).map_or(0, |&(votes, _, _)| votes)
    }

    fn mates_at(&self, pose: LatticePose) -> &[PluginMate] {
        self.at
            .get(&pose)
            .map_or(&[], |&(_, from, to)| &self.mates[from..to])
    }
}

pub trait Pauses {
    fn cut(&mut self) -> bool;
}

pub struct Budget(pub Option<u32>);

impl Pauses for Budget {
    fn cut(&mut self) -> bool {
        match &mut self.0 {
            None => false,
            Some(0) => true,
            Some(left) => {
                *left -= 1;
                false
            }
        }
    }
}

fn hash_pose(pose: LatticePose) -> usize {
    let h = (pose.x as u32).wrapping_mul(HASH_X)
        ^ (pose.z as u32).wrapping_mul(HASH_Z)
        ^ (pose.y_plates as u32).wrapping_mul(HASH_Y)
        ^ u32::from(pose.turn.index()).wrapping_mul(HASH_ROT);
    ((h ^ (h >> 15)) & 0x3fff_ffff) as usize
}

struct PoseMemo {
    dense: Vec<i32>,
    proposal: Vec<i32>,
    proposed: Vec<bool>,
    verdict: Vec<i8>,
    poses: Vec<LatticePose>,
    epochs: Vec<u32>,
    epoch: u32,
    used: usize,
}

impl Default for PoseMemo {
    fn default() -> Self {
        Self {
            dense: Vec::new(),
            proposal: Vec::new(),
            proposed: Vec::new(),
            verdict: Vec::new(),
            poses: Vec::new(),
            epochs: Vec::new(),
            epoch: 1,
            used: 0,
        }
    }
}

impl PoseMemo {
    fn reset(&mut self) {
        if self.epochs.is_empty() {
            let origin = LatticePose::new(0, 0, 0, QuarterTurn::R0);
            self.dense = vec![UNKNOWN; MEMO_SIZE];
            self.proposal = vec![UNKNOWN; MEMO_SIZE];
            self.proposed = vec![false; MEMO_SIZE];
            self.verdict = vec![0; MEMO_SIZE];
            self.poses = vec![origin; MEMO_SIZE];
            self.epochs = vec![0; MEMO_SIZE];
        }
        if self.epoch == u32::MAX {
            self.epochs.fill(0);
            self.epoch = 0;
        }
        self.epoch += 1;
        self.used = 0;
    }

    fn room_for(&self, entries: usize) -> bool {
        self.used + entries <= MEMO_FULL
    }

    fn slot(&mut self, pose: LatticePose) -> Result<usize, WalkError> {
        let mut h = hash_pose(pose) & MEMO_MASK;
        for _ in 0..MEMO_SIZE {
            if self.epochs[h] != self.epoch {
                self.epochs[h] = self.epoch;
                self.poses[h] = pose;
                self.dense[h] = UNKNOWN;
                self.proposal[h] = UNKNOWN;
                self.proposed[h] = false;
                self.verdict[h] = 0;
                self.used += 1;
                return Ok(h);
            }
            if self.poses[h] == pose {
                return Ok(h);
            }
            h = (h + 1) & MEMO_MASK;
        }
        Err(WalkError::MemoFull)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Region {
    pose: LatticePose,
    cells: i32,
    plates: i32,
    turns: i32,
}

impl Region {
    const NONE: Self = Self {
        pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
        cells: NO_REGION,
        plates: 0,
        turns: 1,
    };

    fn covers(&self, window: &WalkWindow, turn: QuarterTurn, turns: i32) -> bool {
        let reach = |cells: i32| cells * STUD_LDU;
        self.cells != NO_REGION
            && self.pose.turn == turn
            && self.turns >= turns
            && on_one_stud_grid(self.pose, window.pose)
            && (window.pose.x - self.pose.x).abs() + reach(window.cells) <= reach(self.cells)
            && (window.pose.z - self.pose.z).abs() + reach(window.cells) <= reach(self.cells)
            && (window.pose.y_plates - self.pose.y_plates).abs() + window.plates <= self.plates
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct Ranked {
    found: bool,
    key: u64,
    rise: i32,
    reach: u64,
    joints: u32,
    votes: u32,
}

impl Ranked {
    fn consider(&mut self, key: u64, rise: i32, reach: u64, joints: u32, votes: u32) {
        if self.found && !self.outranked_by(rise, reach, joints, votes) {
            return;
        }
        *self = Self {
            found: true,
            key,
            rise,
            reach,
            joints,
            votes,
        };
    }

    fn outranked_by(&self, rise: i32, reach: u64, joints: u32, votes: u32) -> bool {
        if rise != self.rise {
            return rise < self.rise;
        }
        if reach != self.reach {
            return reach < self.reach;
        }
        joints > self.joints || (joints == self.joints && votes > self.votes)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Cover,
    Walk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Held,
    Turned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Covered {
    Done,
    Running,
    NoRoom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MemoKey {
    solver: u32,
    part: PartKey,
    revision: u32,
    shapes: u32,
    moving: Option<i32>,
}

#[derive(Debug, Clone, Copy)]
struct Flight {
    aim: Aim,
    stud_top_y_plates: i32,
    key_count: usize,
    next_key: usize,
    resting: Ranked,
    loose: Ranked,
    cover_attempt: u32,
    stage: Stage,
    covering: bool,
    besides: bool,
    cover_revision: u32,
    cover_restarts: u32,
    phase: Phase,
    walked: u32,
}

#[derive(Default)]
struct StudTopLift {
    stamp: Vec<u32>,
    boxes: Vec<[i32; 5]>,
    generation: u32,
    meets: FxHashSet<(i32, i32)>,
    pairs: FxHashSet<(i32, i32, i32)>,
    meeting: Vec<i32>,
}

impl StudTopLift {
    fn lowest(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        body: u64,
        pose: VolumePose,
        moving: Option<i32>,
    ) -> Result<Option<i32>, WalkError> {
        self.meets.clear();
        self.pairs.clear();
        if self.generation == u32::MAX {
            self.stamp.fill(0);
            self.generation = 0;
        }
        self.generation += 1;
        let volumes = worlds.bodies.body_volumes(body)?;
        let (world, held, exemptions) = worlds.bodies.split_held(volumes, pose)?;
        exemptions.moving = moving;
        let Self {
            stamp,
            boxes,
            generation,
            meets,
            pairs,
            meeting,
        } = self;
        for c in 0..held.count() {
            if held.top_ldu[c] <= held.bottom_ldu[c] {
                continue;
            }
            span_parts(held, c, *generation, stamp, boxes);
            let mut owner = NO_PLACEMENT;
            let mut ignored = true;
            world
                .index
                .overlapping_parts(
                    held.cell_x[c],
                    held.cell_z[c],
                    held,
                    c,
                    |visit| match visit {
                        PartVisit::Row(row) => {
                            owner = row;
                            ignored = exemptions.bystands(row);
                        }
                        PartVisit::Pair(held_instance, placed_instance) => {
                            if !ignored
                                && held_instance != NO_PART_INSTANCE
                                && placed_instance != NO_PART_INSTANCE
                            {
                                meets.insert((owner, held_instance));
                            }
                        }
                        PartVisit::Part(_) => {}
                    },
                );
        }
        let mut lowest = NO_LIFT;
        if meets.is_empty() {
            return Ok(None);
        }
        let solver = &*worlds.solver;
        for c in 0..held.count() {
            if held.top_ldu[c] <= held.bottom_ldu[c] {
                continue;
            }
            let parts = held.parts.range(held.parts_at[c]);
            let mut owner = NO_PLACEMENT;
            let mut studs = None;
            world
                .index
                .placed_parts_at(held.cell_x[c], held.cell_z[c], |visit| match visit {
                    PartVisit::Row(row) => {
                        owner = row;
                        studs = None;
                        meeting.clear();
                        if exemptions.bystands(row) {
                            return;
                        }
                        studs = solver.placed_stud_tops(row);
                        if studs.is_some() {
                            for h in parts.clone() {
                                let held_instance = held.parts.instance[h];
                                if held_instance != NO_PART_INSTANCE
                                    && meets.contains(&(owner, held_instance))
                                {
                                    meeting.push(held_instance);
                                }
                            }
                        }
                    }
                    PartVisit::Part(placed_instance) => {
                        let Some((tops, placed)) = studs else {
                            return;
                        };
                        if placed_instance == NO_PART_INSTANCE
                            || meeting.is_empty()
                            || tops.of_instance(placed_instance).is_empty()
                        {
                            return;
                        }
                        for &held_instance in meeting.iter() {
                            if pairs.insert((owner, held_instance, placed_instance)) {
                                lowest = lowest_stud_above(
                                    tops,
                                    placed,
                                    placed_instance,
                                    boxes[held_instance as usize],
                                    lowest,
                                );
                            }
                        }
                    }
                    PartVisit::Pair(..) => {}
                });
        }
        Ok((lowest != NO_LIFT).then(|| lowest.div_euclid(PLATE_SIXTEENTHS)))
    }
}

fn span_parts(
    held: &PosedCells,
    cell: usize,
    generation: u32,
    stamp: &mut Vec<u32>,
    boxes: &mut Vec<[i32; 5]>,
) {
    let parts = &held.parts;
    let cell_x = held.cell_x[cell] * STUD_SIXTEENTHS;
    let cell_z = held.cell_z[cell] * STUD_SIXTEENTHS;
    for h in parts.range(held.parts_at[cell]) {
        let instance = parts.instance[h];
        if instance == NO_PART_INSTANCE {
            continue;
        }
        let at = instance as usize;
        if stamp.len() <= at {
            stamp.resize(at + 1, 0);
            boxes.resize(at + 1, [0; 5]);
        }
        let turned = turned_cell_box(parts.cell_box[h], held.turn);
        let spanned = [
            cell_x + turned[0],
            cell_z + turned[1],
            cell_x + turned[2],
            cell_z + turned[3],
            parts.height_box[h][0] + held.sixteenths_up,
        ];
        if stamp[at] != generation {
            stamp[at] = generation;
            boxes[at] = spanned;
            continue;
        }
        let kept = &mut boxes[at];
        kept[0] = kept[0].min(spanned[0]);
        kept[1] = kept[1].min(spanned[1]);
        kept[2] = kept[2].max(spanned[2]);
        kept[3] = kept[3].max(spanned[3]);
        kept[4] = kept[4].min(spanned[4]);
    }
}

fn lowest_stud_above(
    tops: &StudTops,
    pose: LatticePose,
    placed_instance: i32,
    [x0, z0, x1, z1, bottom]: [i32; 5],
    below: i32,
) -> i32 {
    let (pose_x, pose_z) = (pose.x * SIXTEENTHS_PER_LDU, pose.z * SIXTEENTHS_PER_LDU);
    let pose_y = pose.y_plates * PLATE_SIXTEENTHS;
    let mut lowest = below;
    for &[local_x, local_y, local_z] in tops.of_instance(placed_instance) {
        let lift = local_y + pose_y - bottom;
        if lift <= 0 || lift >= lowest {
            continue;
        }
        let (turned_x, turned_z) = pose.turn.rotate(local_x, local_z);
        let (x, z) = (pose_x + turned_x, pose_z + turned_z);
        if x < x0 || x > x1 || z < z0 || z > z1 {
            continue;
        }
        lowest = lift;
    }
    lowest
}

fn volume_pose(pose: LatticePose) -> VolumePose {
    VolumePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

fn excepted(moving: Option<i32>) -> Option<PlacementId> {
    moving
        .and_then(|moving| u32::try_from(moving).ok())
        .map(PlacementId)
}

fn turned(turn: QuarterTurn, by: i32) -> QuarterTurn {
    QuarterTurn::ALL[(i32::from(turn.index()) + by).rem_euclid(TURNS) as usize]
}

fn on_one_stud_grid(a: LatticePose, b: LatticePose) -> bool {
    (a.x - b.x) % STUD_LDU == 0 && (a.z - b.z) % STUD_LDU == 0
}

fn quarter_turns_apart(turn: i32) -> i32 {
    let turns = turn.rem_euclid(TURNS);
    turns.min(TURNS - turns)
}

fn walked_pose([x, z, y_plates, rot]: [i32; 4]) -> LatticePose {
    LatticePose::new(x, z, y_plates, turned(QuarterTurn::R0, rot))
}

fn decode(window: &WalkWindow, key: u64) -> (LatticePose, u64) {
    let across = window.across() as u64;
    let levels = window.levels() as u64;
    let j = key % across;
    let rest = key / across;
    let i = rest % across;
    let rest = rest / across;
    let level = rest % levels;
    let rest = rest / levels;
    let turn_rank = rest % TURN_KEYS;
    let pose = LatticePose::new(
        window.pose.x + (i as i32 - window.cells) * STUD_LDU,
        window.pose.z + (j as i32 - window.cells) * STUD_LDU,
        window.pose.y_plates + level as i32 - window.plates,
        turned(window.pose.turn, (turn_rank % TURNS as u64) as i32),
    );
    (pose, rest / TURN_KEYS)
}

fn reach_of(dx: i32, dz: i32, dy: i32) -> i64 {
    let [dx, dz, dy] = [dx, dz, dy].map(i64::from);
    dx * dx + dz * dz + dy * dy
}

pub struct Walker {
    pub plugin: PluginStage,
    memo: PoseMemo,
    memo_key: Option<MemoKey>,
    memo_withheld: FxHashSet<i32>,
    memo_group: Group,
    held_region: Region,
    turned_region: Region,
    proposing: Region,
    progress: ProposalProgress,
    progress_started: bool,
    proposals: Candidates,
    walked: Vec<[i32; 4]>,
    keys: Vec<u64>,
    rest_levels: Vec<bool>,
    levels_found: Vec<i32>,
    owners: Vec<PlacementId>,
    level_slots: Vec<usize>,
    level_poses: Vec<LatticePose>,
    bridged: Vec<u32>,
    lift: StudTopLift,
    sides: SideFlush,
    flight: Option<Flight>,
}

impl Default for Walker {
    fn default() -> Self {
        Self {
            plugin: PluginStage::default(),
            memo: PoseMemo::default(),
            memo_key: None,
            memo_withheld: FxHashSet::default(),
            memo_group: Group::default(),
            held_region: Region::NONE,
            turned_region: Region::NONE,
            proposing: Region::NONE,
            progress: ProposalProgress::default(),
            progress_started: false,
            proposals: Candidates::default(),
            walked: Vec::new(),
            keys: Vec::new(),
            rest_levels: Vec::new(),
            levels_found: Vec::new(),
            owners: Vec::new(),
            level_slots: Vec::new(),
            level_poses: Vec::new(),
            bridged: Vec::new(),
            lift: StudTopLift::default(),
            sides: SideFlush::default(),
            flight: None,
        }
    }
}

impl Walker {
    pub fn aim(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        aim: Aim,
    ) -> Result<Aimed, WalkError> {
        self.flight = None;
        let window = aim.window;
        if !window.valid() {
            return Err(WalkError::Window);
        }
        let reaches = window.reaches_beyond_cursor();
        let query = CheckQuery {
            solver_part: aim.solver_part,
            body: aim.body,
            rest_part: aim.rest_part,
            pose: window.pose,
            table_y_plates: aim.table_y_plates,
            moving: aim.moving,
            plugin_votes: self.plugin.cursor_votes,
            plugin_mates: &self.plugin.cursor_mates,
            pins: aim.pins,
        };
        let checked = checker.check(worlds, &query, CheckOp::Cursor { support: reaches })?;
        let mated = checked.accepted && checked.votes > 0;
        if !reaches || (mated && self.stands(worlds, &aim, window.pose, checked.support)?) {
            return Ok(Aimed {
                step: Step::Settled,
                checked,
            });
        }
        let overlaps = checked.blocked && window.pose.y_plates >= aim.table_y_plates;
        let lift = if overlaps {
            self.lift
                .lowest(worlds, aim.body, volume_pose(window.pose), aim.moving)?
        } else {
            None
        };
        let key_count = self.reach_order(&window, aim.table_y_plates);
        self.mark_rest_levels(worlds, &aim, checked.accepted)?;
        self.prepare_memo(
            MemoKey {
                solver: aim.solver,
                part: aim.solver_part,
                revision: aim.revision,
                shapes: worlds.bodies.shapes_revision(),
                moving: aim.moving,
            },
            worlds.bodies.withheld(),
            worlds.world.group(),
            key_count,
        );
        self.flight = Some(Flight {
            aim,
            stud_top_y_plates: window.pose.y_plates + lift.unwrap_or(0),
            key_count,
            next_key: 0,
            resting: Ranked::default(),
            loose: Ranked::default(),
            cover_attempt: 0,
            stage: Stage::Held,
            covering: false,
            besides: window.radius > 0.0
                && window.first_turn == 0
                && window.pose.y_plates == aim.table_y_plates
                && checked.accepted
                && checked.footing == Footing::Table,
            cover_revision: 0,
            cover_restarts: 0,
            phase: Phase::Cover,
            walked: 1,
        });
        Ok(Aimed {
            step: Step::Running,
            checked,
        })
    }

    pub fn advance(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        pauses: &mut impl Pauses,
    ) -> Result<Advanced, WalkError> {
        let mut flight = self.flight.ok_or(WalkError::Idle)?;
        let advanced = self.advance_flight(worlds, checker, &mut flight, pauses);
        self.flight = Some(flight);
        let settled = advanced?;
        if !settled {
            return Ok(Advanced {
                step: Step::Running,
                walked: flight.walked,
                chosen: None,
            });
        }
        let chosen = self.finish_walk(worlds, checker, &flight)?;
        self.flight = None;
        Ok(Advanced {
            step: Step::Settled,
            walked: flight.walked,
            chosen,
        })
    }

    fn advance_flight(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        flight: &mut Flight,
        pauses: &mut impl Pauses,
    ) -> Result<bool, WalkError> {
        if flight.phase == Phase::Cover && self.cover_step(worlds, flight, pauses)? {
            flight.phase = Phase::Walk;
        }
        Ok(flight.phase == Phase::Walk && self.walk_step(worlds, checker, flight, pauses)?)
    }

    fn reach_order(&mut self, window: &WalkWindow, table_y_plates: i32) -> usize {
        let (across, levels) = (window.across(), window.levels());
        let radius_squared = window.radius * window.radius;
        self.keys.clear();
        for turn in i32::from(window.first_turn)..i32::from(window.turns) {
            let turn_rank = (quarter_turns_apart(turn) * TURNS + turn) as u64;
            for level in 0..levels {
                let dy = level - window.plates;
                if window.pose.y_plates + dy < table_y_plates {
                    continue;
                }
                for i in 0..across {
                    let dx = (i - window.cells) * STUD_LDU;
                    for j in 0..across {
                        let dz = (j - window.cells) * STUD_LDU;
                        let reach = reach_of(dx, dz, dy * PLATE_LDU);
                        if reach as f64 > radius_squared || (reach == 0 && turn == 0) {
                            continue;
                        }
                        let key = (((reach as u64 * TURN_KEYS + turn_rank) * levels as u64
                            + level as u64)
                            * across as u64
                            + i as u64)
                            * across as u64
                            + j as u64;
                        self.keys.push(key);
                    }
                }
            }
        }
        self.keys.sort_unstable();
        self.keys.len()
    }

    fn mark_rest_levels(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        aim: &Aim,
        rests_at_cursor: bool,
    ) -> Result<(), WalkError> {
        let window = aim.window;
        let levels = window.levels() as usize;
        self.rest_levels.clear();
        self.rest_levels.resize(TURNS as usize * levels, false);
        if rests_at_cursor {
            return Ok(());
        }
        for turn in i32::from(window.first_turn)..i32::from(window.turns) {
            let at = LatticePose {
                turn: turned(window.pose.turn, turn),
                ..window.pose
            };
            worlds.rests.levels(
                aim.rest_part,
                at,
                window.cells,
                window.plates,
                excepted(aim.moving),
                &mut self.levels_found,
            )?;
            for &y in &self.levels_found {
                let level = (y - window.pose.y_plates + window.plates) as usize;
                self.rest_levels[usize::from(at.turn.index()) * levels + level] = true;
            }
        }
        Ok(())
    }

    fn rest_level_at(&self, window: &WalkWindow, pose: LatticePose) -> bool {
        let level = (pose.y_plates - window.pose.y_plates + window.plates) as usize;
        self.rest_levels[usize::from(pose.turn.index()) * window.levels() as usize + level]
    }

    fn prepare_memo(
        &mut self,
        key: MemoKey,
        withheld: &FxHashSet<i32>,
        group: &Group,
        count: usize,
    ) {
        let known = self.memo_key == Some(key)
            && self.memo_withheld == *withheld
            && self.memo_group == *group;
        if known && self.memo.room_for(count) {
            return;
        }
        self.memo.reset();
        self.memo_key = Some(key);
        self.memo_withheld.clone_from(withheld);
        self.memo_group.clone_from(group);
        self.held_region = Region::NONE;
        self.turned_region = Region::NONE;
    }

    fn placed_revision(worlds: &mut CheckWorlds<'_>) -> Result<u32, WalkError> {
        worlds.solver.restore()?;
        Ok(worlds.solver.revision())
    }

    fn cover_step(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        flight: &mut Flight,
        pauses: &mut impl Pauses,
    ) -> Result<bool, WalkError> {
        let window = flight.aim.window;
        loop {
            let held = flight.stage == Stage::Held;
            let turns = if held { 1 } else { i32::from(window.turns) - 1 };
            if (held && window.first_turn != 0) || turns <= 0 {
                if !held {
                    return Ok(true);
                }
                flight.stage = Stage::Turned;
                continue;
            }
            let turn = if held {
                window.pose.turn
            } else {
                turned(window.pose.turn, 1)
            };
            match self.cover_region(worlds, flight, held, turn, turns, pauses)? {
                Covered::Running => return Ok(false),
                Covered::NoRoom => {
                    self.memo.reset();
                    self.held_region = Region::NONE;
                    self.turned_region = Region::NONE;
                    flight.cover_attempt += 1;
                    flight.stage = Stage::Held;
                }
                Covered::Done if !held => return Ok(true),
                Covered::Done => flight.stage = Stage::Turned,
            }
        }
    }

    fn cover_region(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        flight: &mut Flight,
        held: bool,
        turn: QuarterTurn,
        turns: i32,
        pauses: &mut impl Pauses,
    ) -> Result<Covered, WalkError> {
        let window = flight.aim.window;
        if flight.covering && Self::placed_revision(worlds)? != flight.cover_revision {
            flight.covering = false;
            flight.cover_restarts += 1;
        }
        let pausable = flight.cover_restarts < RESTARTS_BEFORE_UNSLICED_WALK;
        if !flight.covering {
            let region = if held {
                &self.held_region
            } else {
                &self.turned_region
            };
            if region.covers(&window, turn, turns) {
                return Ok(Covered::Done);
            }
            self.proposing = Region {
                pose: LatticePose {
                    turn,
                    ..window.pose
                },
                cells: window.cells,
                plates: window.plates,
                turns,
            };
            self.progress = ProposalProgress {
                family: 0,
                walk: WalkProgress {
                    revision: self.progress.walk.revision,
                    ..ProposalProgress::default().walk
                },
            };
            self.progress_started = false;
            flight.cover_revision = Self::placed_revision(worlds)?;
            flight.covering = true;
        }
        while !self.propose_mates_from(worlds, flight.aim.solver_part, held)? {
            if pausable && pauses.cut() {
                return Ok(Covered::Running);
            }
        }
        flight.covering = false;
        flight.cover_restarts = 0;
        let last_attempt = flight.cover_attempt >= COVER_ATTEMPTS - 1;
        if !last_attempt && !self.memo.room_for(flight.key_count + self.proposals.len()) {
            return Ok(Covered::NoRoom);
        }
        if held {
            self.held_region = self.proposing;
        } else {
            self.turned_region = self.proposing;
        }
        for (pose, _) in self.proposals.iter() {
            if !on_one_stud_grid(pose, window.pose) {
                continue;
            }
            let slot = self.memo.slot(pose)?;
            self.memo.proposed[slot] = true;
        }
        Ok(Covered::Done)
    }

    fn propose_mates_from(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        part: PartKey,
        held: bool,
    ) -> Result<bool, WalkError> {
        if !self.progress_started {
            self.proposals.clear();
            self.progress_started = true;
        }
        if (self.progress.family as usize) < worlds.solver.families() {
            let proposing = self.proposing;
            let window = SnapWindow {
                pose: proposing.pose,
                cells: proposing.cells,
                plates: proposing.plates,
                turns: proposing.turns as u8,
            };
            let finished = worlds.solver.propose_from(
                part,
                &window,
                &mut self.progress,
                Some(PROPOSAL_SLOTS),
                &mut self.walked,
            )?;
            for &walked in &self.walked {
                self.proposals.add(walked_pose(walked), 0);
            }
            if !finished {
                return Ok(false);
            }
        }
        let plugin = if held {
            &self.plugin.held
        } else {
            &self.plugin.turned
        };
        for &pose in plugin {
            self.proposals.add(pose, 0);
        }
        Ok(true)
    }

    fn walk_step(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        flight: &mut Flight,
        pauses: &mut impl Pauses,
    ) -> Result<bool, WalkError> {
        let window = flight.aim.window;
        let mut first = true;
        while flight.next_key < flight.key_count {
            if !first && pauses.cut() {
                return Ok(false);
            }
            first = false;
            let key = self.keys[flight.next_key];
            flight.next_key += 1;
            let (pose, reach) = decode(&window, key);
            if flight.resting.found && flight.resting.rise == 0 && reach > flight.resting.reach {
                flight.next_key = flight.key_count;
                return Ok(true);
            }
            let slot = self.memo.slot(pose)?;
            if self.memo.dense[slot] == UNKNOWN {
                self.count_level(worlds, &flight.aim, pose.turn, pose.y_plates)?;
            }
            let dense = self.memo.dense[slot];
            let plugged = self.plugin.votes_at(pose);
            let proposed = self.memo.proposed[slot] || plugged > 0;
            let rest_level = self.rest_level_at(&window, pose);
            if dense == 0 && !proposed && !rest_level {
                continue;
            }
            let mut verdict = self.memo.verdict[slot];
            if verdict == 0 || plugged > 0 {
                let op = CheckOp::Walk {
                    exempt: if proposed {
                        WalkExempt::Joined
                    } else if dense > 0 {
                        WalkExempt::Studded
                    } else {
                        WalkExempt::Never
                    },
                };
                let checked = self.check_at(worlds, checker, &flight.aim, pose, op)?;
                verdict = if checked.blocked { BLOCKED } else { FREE };
                self.memo.verdict[slot] = if plugged > 0 { 0 } else { verdict };
            }
            if verdict == BLOCKED {
                continue;
            }
            let votes =
                dense as u32 + plugged + self.proposal_at(worlds, &flight.aim, pose, slot)?;
            if votes == 0 && !rest_level {
                continue;
            }
            flight.walked += 1;
            let rise = (pose.y_plates - window.pose.y_plates)
                .abs()
                .min((pose.y_plates - flight.stud_top_y_plates).abs());
            if votes > 0 {
                if let Some(joints) = self.carried_at(worlds, checker, &flight.aim, pose)? {
                    flight.resting.consider(key, rise, reach, joints, votes);
                    continue;
                }
            }
            if votes == 0
                && !flight.loose.found
                && self.rests_loose_at(worlds, &flight.aim, pose)?
            {
                flight.loose.consider(key, rise, reach, 0, 0);
            }
        }
        Ok(true)
    }

    fn flush_beside(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        aim: &Aim,
    ) -> Result<Option<Chosen>, WalkError> {
        let window = aim.window;
        let volumes = worlds.bodies.body_volumes(aim.body)?;
        let (world, held, exemptions) = worlds
            .bodies
            .split_held(volumes, volume_pose(window.pose))?;
        exemptions.moving = aim.moving;
        self.sides.rank(
            &world.index,
            held,
            exemptions,
            window.cells,
            window.radius * window.radius,
        );
        for k in 0..self.sides.ranked.len() {
            let flush = self.sides.ranked[k];
            let pose = LatticePose::new(
                window.pose.x + flush.dx,
                window.pose.z + flush.dz,
                window.pose.y_plates,
                window.pose.turn,
            );
            let checked = self.check_at(worlds, checker, aim, pose, CheckOp::Verdict)?;
            if !checked.accepted || checked.footing != Footing::Table {
                continue;
            }
            if flush.dx == 0 && flush.dz == 0 {
                return Ok(None);
            }
            return Ok(Some(Chosen {
                pose,
                votes: 0,
                footing: checked.footing,
                footed_by: checked.footed_by,
            }));
        }
        Ok(None)
    }

    fn check_at(
        &self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        aim: &Aim,
        pose: LatticePose,
        op: CheckOp,
    ) -> Result<Checked, WalkError> {
        let query = CheckQuery {
            solver_part: aim.solver_part,
            body: aim.body,
            rest_part: aim.rest_part,
            pose,
            table_y_plates: aim.table_y_plates,
            moving: aim.moving,
            plugin_votes: 0,
            plugin_mates: self.plugin.mates_at(pose),
            pins: None,
        };
        Ok(checker.check(worlds, &query, op)?)
    }

    fn carried_at(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        aim: &Aim,
        pose: LatticePose,
    ) -> Result<Option<u32>, WalkError> {
        let checked = self.check_at(worlds, checker, aim, pose, CheckOp::Support)?;
        let carried = checked.support != Support::RestsPressingUp
            && self.stands(worlds, aim, pose, checked.support)?;
        Ok(carried.then_some(checked.joints))
    }

    fn stands(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        aim: &Aim,
        pose: LatticePose,
        support: Support,
    ) -> Result<bool, WalkError> {
        match support {
            Support::Rests | Support::RestsPressingUp => Ok(true),
            Support::Hangs => self.rests_loose_at(worlds, aim, pose),
        }
    }

    fn rests_loose_at(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        aim: &Aim,
        pose: LatticePose,
    ) -> Result<bool, WalkError> {
        let rest =
            worlds
                .rests
                .rests(aim.rest_part, pose, excepted(aim.moving), &mut self.owners)?;
        Ok(rest == Rest::Rests)
    }

    fn proposal_at(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        aim: &Aim,
        pose: LatticePose,
        slot: usize,
    ) -> Result<u32, WalkError> {
        if !self.memo.proposed[slot] {
            return Ok(0);
        }
        if self.memo.proposal[slot] == UNKNOWN {
            let votes = worlds
                .solver
                .votes(aim.solver_part, pose, Votes::Proposed)?;
            self.memo.proposal[slot] = votes as i32;
        }
        Ok(self.memo.proposal[slot] as u32)
    }

    fn count_level(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        aim: &Aim,
        turn: QuarterTurn,
        y_plates: i32,
    ) -> Result<(), WalkError> {
        let window = aim.window;
        let radius_squared = window.radius * window.radius;
        let dy = (y_plates - window.pose.y_plates) * PLATE_LDU;
        self.level_slots.clear();
        self.level_poses.clear();
        for i in -window.cells..=window.cells {
            let dx = i * STUD_LDU;
            for j in -window.cells..=window.cells {
                let dz = j * STUD_LDU;
                if reach_of(dx, dz, dy) as f64 > radius_squared {
                    continue;
                }
                let pose = LatticePose::new(window.pose.x + dx, window.pose.z + dz, y_plates, turn);
                let slot = self.memo.slot(pose)?;
                if self.memo.dense[slot] != UNKNOWN {
                    continue;
                }
                self.memo.dense[slot] =
                    worlds.solver.votes(aim.solver_part, pose, Votes::Dense)? as i32;
                self.level_slots.push(slot);
                self.level_poses.push(pose);
            }
        }
        let Some(pins) = aim.pins.filter(|_| !self.level_poses.is_empty()) else {
            return Ok(());
        };
        let held = HeldPart {
            placement: pins.placement,
            part: pins.part,
        };
        match worlds.world.count_held_poses(
            worlds.plugins,
            held,
            &self.level_poses,
            pins.near,
            &mut self.bridged,
            worlds.proposals,
            worlds.probes,
        ) {
            Ok(()) => {
                for (&slot, &bridged) in self.level_slots.iter().zip(&self.bridged) {
                    self.memo.dense[slot] += bridged as i32;
                }
                Ok(())
            }
            Err(WorldError::UnknownPart(_)) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    fn finish_walk(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        checker: &mut Checker,
        flight: &Flight,
    ) -> Result<Option<Chosen>, WalkError> {
        if !flight.resting.found && flight.besides {
            if let Some(flush) = self.flush_beside(worlds, checker, &flight.aim)? {
                return Ok(Some(flush));
            }
        }
        let chosen = if flight.resting.found {
            flight.resting
        } else {
            flight.loose
        };
        if !chosen.found {
            return Ok(None);
        }
        let (pose, _) = decode(&flight.aim.window, chosen.key);
        if chosen.votes > 0 {
            return Ok(Some(Chosen {
                pose,
                votes: chosen.votes,
                footing: Footing::Mated,
                footed_by: NO_PLACEMENT,
            }));
        }
        let rest = worlds.rests.rests(
            flight.aim.rest_part,
            pose,
            excepted(flight.aim.moving),
            &mut self.owners,
        )?;
        Ok(Some(Chosen {
            pose,
            votes: 0,
            footing: match rest {
                Rest::Rests => Footing::Loose,
                Rest::Tips => Footing::Tips,
                Rest::Untouched => Footing::Nothing,
            },
            footed_by: self
                .owners
                .first()
                .map_or(NO_PLACEMENT, |owner| owner.0 as i32),
        }))
    }
}
