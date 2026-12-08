use brick_layout::solver::{
    ConnectionSolver, FamilyKind, FamilyMate, Mates, Placed, ProposalProgress, Removal, SnapWindow,
    SolverConnector, SolverError, SolverMate, Votes, Withdrawing,
};
use brick_layout::sparse::{PartnerFilter, WalkProgress};
use brick_layout::{LatticePose, PartKey};

use crate::lattice::{class_table, BAD_POSE, BAD_STAGING};
use crate::state::{lattice_pose, part_key, State};

pub const UNKNOWN_SOLVER: i32 = -100;
pub const ALREADY_WITHDRAWN: i32 = -101;
pub const UNKNOWN_FAMILY_KIND: i32 = -102;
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
const MATE_WORDS: usize = 17;
const ALL_FAMILIES: i32 = -1;
const NAMING_FAMILIES: i32 = -2;
const DENSE_VOTES: u32 = 1;
const PROPOSED_VOTES: u32 = 2;
const NO_BUDGET: i32 = -1;
const REVISION_BITS: u32 = 0x7fff_ffff;

#[derive(Default)]
pub struct Solvers {
    solvers: Vec<Option<ConnectionSolver>>,
    connectors: Vec<SolverConnector>,
    placed: Vec<Placed>,
    staged: Vec<(LatticePose, u32)>,
    walked: Vec<[i32; 4]>,
}

impl Solvers {
    fn get(&mut self, handle: u32) -> Option<&mut ConnectionSolver> {
        self.solvers
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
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

fn report(out: &mut Vec<u32>, error: SolverError) -> i32 {
    match error {
        SolverError::Studs(error) => crate::lattice::report(out, error),
        SolverError::Sparse(error) => crate::sparse::report(out, error),
        SolverError::AlreadyWithdrawn => ALREADY_WITHDRAWN,
    }
}

fn connector_of(words: &[u32; CONNECTOR_WORDS]) -> SolverConnector {
    let [x, y, z, axis, class, source, status, instance, shape] = *words;
    SolverConnector {
        origin: [x as i32, y as i32, z as i32],
        axis: u8::try_from(axis).unwrap_or(u8::MAX),
        class,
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

fn mate_words(mate: &SolverMate) -> [u32; MATE_WORDS] {
    let mut row = [0; MATE_WORDS];
    row[..7].copy_from_slice(&[
        mate.family,
        mate.connector(),
        mate.partner_class(),
        u32::from(mate.partner_source()),
        u32::from(mate.partner_status()),
        mate.partner() as u32,
        mate.partner_instance() as u32,
    ]);
    if let FamilyMate::Sparse(sparse) = mate.mate {
        let [x, y, z] = sparse.at;
        let [px, py, pz] = sparse.partner_at;
        row[7..].copy_from_slice(&[
            1,
            u32::from(sparse.partner_shape),
            sparse.offset as u32,
            u32::from(sparse.axis),
            x as u32,
            y as u32,
            z as u32,
            px as u32,
            py as u32,
            pz as u32,
        ]);
    }
    row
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
        let solver = Some(ConnectionSolver::new(&kinds));
        match solvers.iter().position(Option::is_none) {
            Some(free) => {
                solvers[free] = solver;
                free as i32
            }
            None => {
                solvers.push(solver);
                (solvers.len() - 1) as i32
            }
        }
    }

    pub fn solver_drop(&mut self, handle: u32) {
        if let Some(slot) = self.solvers.solvers.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn solver_classes(
        &mut self,
        handle: u32,
        classes: usize,
        pairs: usize,
        ranges: usize,
    ) -> i32 {
        let table = match class_table(&self.words, classes, pairs, ranges) {
            Ok(table) => table,
            Err(code) => return code,
        };
        match self.solvers.get(handle) {
            None => UNKNOWN_SOLVER,
            Some(solver) => {
                solver.set_classes(table);
                0
            }
        }
    }

    pub fn solver_load(
        &mut self,
        handle: u32,
        part: PartKey,
        count: usize,
        instances: usize,
        transient: bool,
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
        connectors.clear();
        connectors.extend(
            connector_words
                .as_chunks::<CONNECTOR_WORDS>()
                .0
                .iter()
                .map(connector_of),
        );
        let Some(solver) = solvers.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_SOLVER;
        };
        match solver.load(part, connectors, instance_start, transient) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_unload(&mut self, handle: u32, part: PartKey) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN_SOLVER,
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
            None => UNKNOWN_SOLVER,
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
            return UNKNOWN_SOLVER;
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
            None => UNKNOWN_SOLVER,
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
        for staged in words.as_chunks::<PLACED_WORDS>().0 {
            let Some(at) = placed_of(staged) else {
                return BAD_POSE;
            };
            placed.push(at);
        }
        let Some(solver) = solvers.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_SOLVER;
        };
        match solver.withdraw(placed) {
            Ok(Withdrawing::Kept) => KEPT,
            Ok(Withdrawing::Afresh) => AFRESH,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_withdrawn(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN_SOLVER,
            Some(solver) => {
                solver.withdrawn_until_next_edit();
                0
            }
        }
    }

    pub fn solver_restore(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle).map(ConnectionSolver::restore) {
            None => UNKNOWN_SOLVER,
            Some(Ok(())) => 0,
            Some(Err(error)) => report(&mut self.out, error),
        }
    }

    pub fn solver_revision(&mut self, handle: u32) -> i32 {
        match self.solvers.get(handle) {
            None => UNKNOWN_SOLVER,
            Some(solver) => (solver.revision() & REVISION_BITS) as i32,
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
            None => UNKNOWN_SOLVER,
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
            None => UNKNOWN_SOLVER,
            Some(Ok(joins)) => i32::from(joins),
            Some(Err(error)) => report(&mut self.out, error),
        }
    }

    pub fn solver_mates(&mut self, handle: u32, aim: Aim, which: i32) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let which = match which {
            ALL_FAMILIES => Mates::All,
            NAMING_FAMILIES => Mates::NamingParts,
            family => Mates::Family(family as u32),
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN_SOLVER;
        };
        match solver.mates(aim.part, pose, which) {
            Ok(mates) => {
                self.out.clear();
                for mate in mates {
                    self.out.extend_from_slice(&mate_words(mate));
                }
                mates.len() as i32
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn solver_propose(&mut self, handle: u32, aim: Aim, reach: Reach) -> i32 {
        let Some(window) = aim.pose.and_then(|pose| reach.around(pose)) else {
            return BAD_POSE;
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN_SOLVER;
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
        if let Ok(count) = usize::try_from(staged) {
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
        let Some(solver) = solvers.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_SOLVER;
        };
        let staged = (staged >= 0).then_some(from.as_slice());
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
        let Some(solver) = solvers.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_SOLVER;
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
