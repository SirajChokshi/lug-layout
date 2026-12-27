use brick_layout::solver::{
    stud_partner_source, stud_partner_status, ConnectionSolver, FamilyKind, MateRun, Mates, Placed,
    ProposalProgress, Removal, SnapWindow, SolverConnector, SolverError, Votes, Withdrawing,
};
use brick_layout::sparse::{PartnerFilter, WalkProgress};
use brick_layout::stud_lattice::MateClasses;
use brick_layout::{Gender, LatticePose, PartKey};

use crate::lattice::{BAD_POSE, BAD_STAGING};
use crate::mate::{gender, partner, unknown_shape};
use crate::state::{lattice_pose, part_key, State};

const ROTATION_FLOATS: usize = 9;
const BOX_SEAT_FLOATS: usize = 7;

pub const UNKNOWN: i32 = -130;
pub const ALREADY_WITHDRAWN: i32 = -131;
pub const UNKNOWN_FAMILY_KIND: i32 = -132;
pub const KEPT: i32 = 0;
pub const AFRESH: i32 = 1;
pub const REMOVED: i32 = 0;
pub const FORGOTTEN: i32 = 1;
const STUDS: u32 = 0;
const SPARSE: u32 = 1;
const CONNECTOR_WORDS: usize = 9;
const PLACED_WORDS: usize = 7;
const RANKED_WORDS: usize = 5;
const PROGRESS_WORDS: usize = 6;
const STUD_ROW_WORDS: u32 = 5;
const SPARSE_ROW_WORDS: u32 = 14;
const STATUS_SHIFT: u32 = 8;
const NO_BUDGET: i32 = -57;
const NO_STAGED_CANDIDATES: i32 = -58;
const NO_FAMILY: i32 = -59;
const DENSE_VOTES: u32 = 1;
const PROPOSED_VOTES: u32 = 2;
const REVISION_BITS: u32 = 0x7fff_ffff;

#[derive(Default)]
pub struct Solvers {
    solvers: Vec<ConnectionSolver>,
    connectors: Vec<SolverConnector>,
    placed: Vec<Placed>,
    staged: Vec<(LatticePose, u32)>,
    walked: Vec<[i32; 4]>,
}

impl Solvers {
    pub(crate) fn get(&mut self, handle: u32) -> Option<&mut ConnectionSolver> {
        self.solvers.get_mut(handle as usize)
    }
}

#[derive(Clone, Copy)]
pub struct Aim {
    pub part: PartKey,
    pub pose: Option<LatticePose>,
}

impl Aim {
    pub fn of(part_low: u32, part_high: u32, x: i32, z: i32, y_plates: i32, rot: u32) -> Self {
        Self {
            part: part_key(part_low, part_high),
            pose: lattice_pose(x, z, y_plates, rot),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Reach {
    pub turns: u32,
    pub cells: i32,
    pub plates: i32,
}

impl Reach {
    fn around(self, pose: LatticePose) -> Option<SnapWindow> {
        Some(SnapWindow {
            pose,
            cells: self.cells,
            plates: self.plates,
            turns: u8::try_from(self.turns).ok()?,
        })
    }
}

pub(crate) fn report(out: &mut Vec<u32>, error: SolverError) -> i32 {
    match error {
        SolverError::Studs(error) => crate::lattice::report(out, error),
        SolverError::Sparse(error) => crate::sparse::report(out, error),
        SolverError::UnknownShape(unknown) => unknown_shape(out, unknown),
        SolverError::AlreadyWithdrawn => ALREADY_WITHDRAWN,
    }
}

fn connector_of(words: &[u32; CONNECTOR_WORDS], gender: Gender) -> SolverConnector {
    let [x, y, z, axis, _, source, status, instance, shape] = *words;
    SolverConnector {
        origin: [x as i32, y as i32, z as i32],
        axis: u8::try_from(axis)
            .ok()
            .and_then(brick_layout::Axis::from_code)
            .map_or(u8::MAX, brick_layout::Axis::code),
        gender,
        source: source as u8,
        status: status as u8,
        instance: instance as i32,
        shape: shape as u16,
    }
}

fn placed_of(words: &[u32; PLACED_WORDS]) -> Option<Placed> {
    let [owner, part_low, part_high, x, z, y_plates, rot] = *words;
    Some(Placed {
        owner: owner as i32,
        part: part_key(part_low, part_high),
        pose: lattice_pose(x as i32, z as i32, y_plates as i32, rot)?,
    })
}

fn provenance(source: u8, status: u8) -> u32 {
    u32::from(source) | u32::from(status) << STATUS_SHIFT
}

fn write_run(out: &mut Vec<u32>, classes: &MateClasses, family: u32, run: MateRun<'_>) {
    match run {
        MateRun::Studs(studs) if !studs.is_empty() => {
            out.extend_from_slice(&[family, studs.len() as u32, STUD_ROW_WORDS]);
            for stud in studs {
                let [shape, gender] = partner(classes, stud.partner_class);
                out.extend_from_slice(&[
                    stud.connector,
                    shape,
                    gender,
                    provenance(stud_partner_source(stud), stud_partner_status(stud)),
                    stud.partner.0,
                ]);
            }
        }
        MateRun::Sparse(rows) if !rows.is_empty() => {
            out.extend_from_slice(&[family, rows.len() as u32, SPARSE_ROW_WORDS]);
            for row in rows {
                let [x, y, z] = row.at;
                let [px, py, pz] = row.partner_at;
                let [shape, gender] = partner(classes, row.partner_class);
                out.extend_from_slice(&[
                    row.connector,
                    shape,
                    gender,
                    provenance(row.partner_source, row.partner_status),
                    row.partner_owner as u32,
                    row.partner_instance as u32,
                    row.offset as u32,
                    u32::from(row.axis),
                    x as u32,
                    y as u32,
                    z as u32,
                    px as u32,
                    py as u32,
                    pz as u32,
                ]);
            }
        }
        MateRun::Studs(_) | MateRun::Sparse(_) => {}
    }
}

impl State {
    pub fn solver_new(&mut self, count: usize) -> i32 {
        let Some(staged) = self.words.get(..count) else {
            return BAD_STAGING;
        };
        let mut kinds = Vec::with_capacity(count);
        for &kind in staged {
            kinds.push(match kind {
                STUDS => FamilyKind::Studs,
                SPARSE => FamilyKind::Sparse,
                _ => return UNKNOWN_FAMILY_KIND,
            });
        }
        let solvers = &mut self.solvers.solvers;
        solvers.push(ConnectionSolver::new(&kinds));
        (solvers.len() - 1) as i32
    }

    pub fn solver_reach(&self, handle: u32) -> i32 {
        self.solvers
            .solvers
            .get(handle as usize)
            .map_or(UNKNOWN, ConnectionSolver::reach)
    }

    pub fn solver_load(
        &mut self,
        handle: u32,
        part: PartKey,
        count: usize,
        instances: usize,
        transient: bool,
    ) -> i32 {
        self.solver_load_with(handle, part, count, instances, transient, false)
    }

    pub fn solver_load_rotated(
        &mut self,
        handle: u32,
        part: PartKey,
        count: usize,
        instances: usize,
        transient: bool,
    ) -> i32 {
        self.solver_load_with(handle, part, count, instances, transient, true)
    }

    fn solver_load_with(
        &mut self,
        handle: u32,
        part: PartKey,
        count: usize,
        instances: usize,
        transient: bool,
        rotated: bool,
    ) -> i32 {
        let Some(connector_words) = count.checked_mul(CONNECTOR_WORDS) else {
            return BAD_STAGING;
        };
        let Some(words) = connector_words
            .checked_add(instances)
            .and_then(|end| end.checked_add(1))
            .and_then(|end| self.words.get(..end))
        else {
            return BAD_STAGING;
        };
        let (connector_words, instance_start) = words.split_at(connector_words);
        let Solvers {
            solvers,
            connectors,
            ..
        } = &mut self.solvers;
        let Some(solver) = solvers.get_mut(handle as usize) else {
            return UNKNOWN;
        };
        connectors.clear();
        for words in connector_words.as_chunks::<CONNECTOR_WORDS>().0 {
            match gender(words[4], &mut self.out) {
                Ok(gender) => connectors.push(connector_of(words, gender)),
                Err(code) => return code,
            }
        }
        let rotations = if !rotated {
            &[]
        } else {
            let Some(rotations) = instances
                .checked_mul(ROTATION_FLOATS)
                .and_then(|end| self.floats.get(..end))
            else {
                return BAD_STAGING;
            };
            rotations
        };
        match solver.load_rotated(
            part,
            connectors,
            instance_start,
            rotations,
            transient,
            self.shapes.all(),
        ) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_unload(&mut self, handle: u32, part: PartKey) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN,
            Some(solver) => {
                solver.unload(part);
                0
            }
        }
    }

    pub fn solver_pin(&mut self, handle: u32, count: usize) -> i32 {
        let Some(words) = count.checked_mul(2).and_then(|end| self.words.get(..end)) else {
            return BAD_STAGING;
        };
        let parts: Vec<PartKey> = words
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[low, high]| part_key(low, high))
            .collect();
        match self.solvers.get(handle) {
            None => UNKNOWN,
            Some(solver) => {
                solver.pin(&parts);
                0
            }
        }
    }

    pub fn solver_place(&mut self, handle: u32, aim: Aim, owner: i32, inserting: bool) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let placed = Placed {
            owner,
            part: aim.part,
            pose,
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        let answer = if inserting {
            solver.insert(placed).map(|()| REMOVED)
        } else {
            solver.remove(placed).map(|removal| match removal {
                Removal::Removed => REMOVED,
                Removal::Forgotten => FORGOTTEN,
            })
        };
        answer.unwrap_or_else(|error| report(&mut self.out, error))
    }

    pub fn solver_clear(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN,
            Some(solver) => {
                solver.clear();
                0
            }
        }
    }

    pub fn solver_withdraw(&mut self, handle: u32, count: usize) -> i32 {
        let Some(words) = count
            .checked_mul(PLACED_WORDS)
            .and_then(|end| self.words.get(..end))
        else {
            return BAD_STAGING;
        };
        let Solvers {
            solvers, placed, ..
        } = &mut self.solvers;
        placed.clear();
        placed.reserve(count);
        for staged in words.as_chunks::<PLACED_WORDS>().0 {
            let Some(at) = placed_of(staged) else {
                return BAD_POSE;
            };
            placed.push(at);
        }
        let Some(solver) = solvers.get_mut(handle as usize) else {
            return UNKNOWN;
        };
        match solver.withdraw(placed) {
            Ok(Withdrawing::Kept) => KEPT,
            Ok(Withdrawing::Afresh) => AFRESH,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_withdrawn(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN,
            Some(solver) => {
                solver.withdrawn_until_next_edit();
                0
            }
        }
    }

    pub fn solver_restore(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle).map(ConnectionSolver::restore) {
            None => UNKNOWN,
            Some(Ok(())) => 0,
            Some(Err(error)) => report(&mut self.out, error),
        }
    }

    pub fn solver_revision(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN,
            Some(solver) => (solver.revision() & REVISION_BITS) as i32,
        }
    }

    pub fn solver_box_seat(
        &mut self,
        handle: u32,
        part: PartKey,
        rot: u8,
        skip_owner: Option<i32>,
    ) -> i32 {
        let Some(&[x, y, z, dx, dy, dz, reach]) = self.floats.get(..BOX_SEAT_FLOATS) else {
            return BAD_STAGING;
        };
        let ray = [x, y, z, dx, dy, dz];
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        match solver.box_seat(part, rot, ray, reach, skip_owner) {
            Ok(None) => 0,
            Ok(Some(seat)) => {
                self.out.clear();
                self.out.extend(
                    [
                        seat.offset[0],
                        seat.offset[1],
                        seat.offset[2],
                        seat.pose.x,
                        seat.pose.y_plates,
                        seat.pose.z,
                        i32::from(seat.pose.rot),
                    ]
                    .map(|v| v as u32),
                );
                1
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_votes(&mut self, handle: u32, aim: Aim, which: u32) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let votes = match which {
            DENSE_VOTES => Votes::Dense,
            PROPOSED_VOTES => Votes::Proposed,
            _ => Votes::All,
        };
        match self
            .solvers
            .get(handle)
            .map(|s| s.votes(aim.part, pose, votes))
        {
            None => UNKNOWN,
            Some(Ok(count)) => count as i32,
            Some(Err(error)) => report(&mut self.out, error),
        }
    }

    pub fn solver_joins(
        &mut self,
        handle: u32,
        aim: Aim,
        instance: u32,
        partner: PartnerFilter,
    ) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let joined = self
            .solvers
            .get(handle)
            .map(|solver| solver.joins_part(aim.part, pose, instance, partner));
        match joined {
            None => UNKNOWN,
            Some(Ok(joins)) => i32::from(joins),
            Some(Err(error)) => report(&mut self.out, error),
        }
    }

    pub fn solver_mates(&mut self, handle: u32, aim: Aim, family: i32, naming: bool) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let which = match (family, naming) {
            (NO_FAMILY, false) => Mates::All,
            (NO_FAMILY, true) => Mates::NamingParts,
            (family, _) => Mates::Family(family as u32),
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        let out = &mut self.out;
        out.clear();
        match solver.mates(aim.part, pose, which, |family, run, classes| {
            write_run(out, classes, family, run)
        }) {
            Ok(()) => out.len() as i32,
            Err(error) => report(out, error),
        }
    }

    pub fn solver_propose(&mut self, handle: u32, aim: Aim, reach: Reach) -> i32 {
        let Some(window) = aim.pose.and_then(|pose| reach.around(pose)) else {
            return BAD_POSE;
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        match solver.propose(aim.part, &window) {
            Ok(candidates) => {
                self.out.clear();
                for (pose, _) in candidates.iter() {
                    self.out.extend_from_slice(&[
                        pose.x as u32,
                        pose.z as u32,
                        pose.y_plates as u32,
                        u32::from(pose.turn.index()),
                    ]);
                }
                candidates.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_rank(&mut self, handle: u32, aim: Aim, reach: Reach, staged: i32) -> i32 {
        let Some(window) = aim.pose.and_then(|pose| reach.around(pose)) else {
            return BAD_POSE;
        };
        let Solvers {
            solvers,
            staged: from,
            ..
        } = &mut self.solvers;
        from.clear();
        if staged != NO_STAGED_CANDIDATES {
            let Ok(count) = usize::try_from(staged) else {
                return BAD_STAGING;
            };
            let Some(words) = count
                .checked_mul(RANKED_WORDS)
                .and_then(|end| self.words.get(..end))
            else {
                return BAD_STAGING;
            };
            for &[x, z, y_plates, rot, votes] in words.as_chunks::<RANKED_WORDS>().0 {
                let Some(pose) = lattice_pose(x as i32, z as i32, y_plates as i32, rot) else {
                    return BAD_POSE;
                };
                from.push((pose, votes));
            }
        }
        let Some(solver) = solvers.get_mut(handle as usize) else {
            return UNKNOWN;
        };
        let staged = (staged != NO_STAGED_CANDIDATES).then_some(from.as_slice());
        match solver.rank(aim.part, &window, staged) {
            Ok(candidates) => {
                self.out.clear();
                for (pose, votes) in candidates.iter() {
                    self.out.extend_from_slice(&[
                        pose.x as u32,
                        pose.z as u32,
                        pose.y_plates as u32,
                        u32::from(pose.turn.index()),
                        votes,
                    ]);
                }
                candidates.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_propose_from(&mut self, handle: u32, aim: Aim, reach: Reach, budget: i32) -> i32 {
        let Some(window) = aim.pose.and_then(|pose| reach.around(pose)) else {
            return BAD_POSE;
        };
        let Some(&[family, turn, cell, slot, resumed, revision]) = self
            .words
            .get(..PROGRESS_WORDS)
            .and_then(|words| words.as_array::<PROGRESS_WORDS>())
        else {
            return BAD_STAGING;
        };
        let mut progress = ProposalProgress {
            family,
            walk: WalkProgress {
                turn,
                cell,
                slot: slot as i32,
                resumed: resumed != 0,
                revision,
            },
        };
        let budget = (budget != NO_BUDGET).then_some(i64::from(budget));
        let Solvers {
            solvers, walked, ..
        } = &mut self.solvers;
        let Some(solver) = solvers.get_mut(handle as usize) else {
            return UNKNOWN;
        };
        let finished = match solver.propose_from(aim.part, &window, &mut progress, budget, walked) {
            Ok(finished) => finished,
            Err(error) => return report(&mut self.out, error),
        };
        self.out.clear();
        self.out.extend_from_slice(&[
            u32::from(finished),
            progress.family,
            progress.walk.turn,
            progress.walk.cell,
            progress.walk.slot as u32,
            u32::from(progress.walk.resumed),
            progress.walk.revision,
        ]);
        for pose in walked.iter() {
            self.out.extend(pose.iter().map(|&value| value as u32));
        }
        walked.len() as i32
    }
}
