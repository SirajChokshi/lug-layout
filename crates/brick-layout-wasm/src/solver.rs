use brick_layout::solver::{
    stud_partner_source, stud_partner_status, ConnectionSolver, Facing, FamilyKind, MateRun, Mates,
    Placed, ProposalProgress, Removal, SnapWindow, SolverConnector, SolverError, Votes,
    Withdrawing,
};
use brick_layout::sparse::{PartnerFilter, WalkProgress};
use brick_layout::stud_lattice::MateClasses;
use brick_layout::{Gender, LatticePose, PartKey, PlacementId};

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
const SPARSE_ROW_WORDS: u32 = 20;
const POS_Y_AXIS: u8 = 2;
const SIXTEENTHS: f64 = 16.0;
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

fn shape_length(shapes: &[brick_connect::SnapShape], shape: u32) -> f64 {
    shapes
        .get(shape as usize)
        .map_or(0.0, brick_connect::SnapShape::length)
        * SIXTEENTHS
}

fn engagement_span(
    classes: &MateClasses,
    shapes: &[brick_connect::SnapShape],
    row: &brick_layout::sparse::MateRow,
) -> [u32; 6] {
    let [own_shape, own_gender] = partner(classes, row.own_class);
    let own_male = own_gender == brick_layout::Gender::Male.code();
    let (male, female) = if own_male {
        (own_shape, u32::from(row.partner_shape))
    } else {
        (u32::from(row.partner_shape), own_shape)
    };
    let offset = f64::from(row.offset);
    let from = offset.max(0.0);
    let to = shape_length(shapes, male).min(offset + shape_length(shapes, female));
    let widest = shapes
        .get(male as usize)
        .map_or(0.0, brick_connect::SnapShape::widest_male)
        .max(
            shapes
                .get(female as usize)
                .map_or(0.0, brick_connect::SnapShape::widest_female),
        )
        * SIXTEENTHS;
    let male_axis = if own_male { row.axis } else { row.axis ^ 1 };
    let along = usize::from(male_axis >> 1);
    let sign = if male_axis & 1 == 0 { 1.0 } else { -1.0 };
    let root_at = if own_male { row.at } else { row.partner_at };
    let root = f64::from(root_at[along.min(2)]);
    let start = root + sign * from;
    let end = root + sign * to;
    let across = if along == 0 { root_at[1] } else { root_at[0] };
    let other = if along == 2 { root_at[1] } else { root_at[2] };
    [
        along as u32,
        across as u32,
        other as u32,
        start.min(end) as i32 as u32,
        start.max(end) as i32 as u32,
        widest as i32 as u32,
    ]
}

fn local_region(region: [i32; 6], pose: LatticePose) -> [i32; 6] {
    let rot = pose.turn as u8 & 3;
    let cos = match rot {
        0 => 1,
        2 => -1,
        _ => 0,
    };
    let sin = match rot {
        1 => 1,
        3 => -1,
        _ => 0,
    };
    let x0 = region[0] - pose.x * 16;
    let z0 = region[2] - pose.z * 16;
    let x1 = region[3] - pose.x * 16;
    let z1 = region[5] - pose.z * 16;
    let low_x = (cos * x0 - sin * z0).min(cos * x1 - sin * z1);
    let high_x = (cos * x0 - sin * z0).max(cos * x1 - sin * z1);
    let low_z = (sin * x0 + cos * z0).min(sin * x1 + cos * z1);
    let high_z = (sin * x0 + cos * z0).max(sin * x1 + cos * z1);
    [
        low_x,
        region[1] - pose.y_plates * 8 * 16,
        low_z,
        high_x,
        region[4] - pose.y_plates * 8 * 16,
        high_z,
    ]
}

fn reaches(
    fact: &brick_layout::solver::ConnectorFact,
    region: [i32; 6],
    shapes: &[brick_connect::SnapShape],
) -> bool {
    let mut low = fact.origin;
    let mut high = fact.origin;
    let axis = match fact.facing {
        Facing::LowestDown => 3,
        Facing::Toward(axis) => axis as u8,
        Facing::Free => u8::MAX,
    };
    let d = usize::from(axis >> 1);
    if d <= 2 {
        let sign = if axis & 1 == 0 { 1 } else { -1 };
        let reach = shape_length(shapes, u32::from(fact.shape)) as i32
            * if fact.gender == brick_layout::Gender::Male {
                sign
            } else {
                -sign
            };
        if reach < 0 {
            low[d] += reach;
        } else {
            high[d] += reach;
        }
    }
    !(high[0] < region[0]
        || low[0] > region[3]
        || high[1] < region[1]
        || low[1] > region[4]
        || high[2] < region[2]
        || low[2] > region[5])
}

fn partners_of(run: MateRun<'_>, out: &mut Vec<i32>) {
    match run {
        MateRun::Studs(studs) => {
            for stud in studs {
                out.push(stud.partner.0 as i32);
            }
        }
        MateRun::Sparse(rows) => {
            for row in rows {
                out.push(row.partner_owner);
            }
        }
    }
}

fn before_pose(a: LatticePose, b: LatticePose) -> bool {
    (a.y_plates, a.x, a.z, a.turn as u8) < (b.y_plates, b.x, b.z, b.turn as u8)
}

fn write_holding(out: &mut Vec<u32>, solver_axes: &[Option<u8>], run: MateRun<'_>) {
    match run {
        MateRun::Studs(studs) => {
            for stud in studs {
                if solver_axes.get(stud.connector as usize).copied().flatten() == Some(POS_Y_AXIS) {
                    continue;
                }
                out.push(stud.partner.0);
            }
        }
        MateRun::Sparse(rows) => {
            for row in rows {
                if row.axis == POS_Y_AXIS {
                    continue;
                }
                out.push(row.partner_owner as u32);
            }
        }
    }
}

fn write_run(
    out: &mut Vec<u32>,
    classes: &MateClasses,
    shapes: &[brick_connect::SnapShape],
    family: u32,
    run: MateRun<'_>,
) {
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
                out.extend_from_slice(&engagement_span(classes, shapes, row));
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

    pub fn solver_reaching(&mut self, handle: u32, aim: Aim) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        let Some(facts) = solver.facts(aim.part) else {
            return UNKNOWN;
        };
        let word = |k: usize| self.words.get(k).copied().unwrap_or(0) as i32;
        let region = local_region([word(0), word(1), word(2), word(3), word(4), word(5)], pose);
        let out = &mut self.out;
        out.clear();
        for (index, fact) in facts.iter().enumerate() {
            if reaches(fact, region, self.shapes.all()) {
                out.push(index as u32);
            }
        }
        out.len() as i32
    }

    fn track_partners(&self, owner: i32, partners: &mut Vec<i32>) {
        #[cfg(feature = "track")]
        {
            let mut found = Vec::new();
            self.network.index.owner_partners(owner as u32, &mut found);
            partners.extend(found.into_iter().map(|partner| partner as i32));
        }
        #[cfg(not(feature = "track"))]
        let _ = (owner, partners);
    }

    pub fn solver_stranded(&mut self, solver: u32, volumes: u32, rests: u32, count: usize) -> i32 {
        let Some(staged) = self.words.get(..count * 2) else {
            return BAD_STAGING;
        };
        let mut removed = Vec::with_capacity(count);
        let mut on_table = Vec::new();
        for pair in staged.as_chunks::<2>().0 {
            removed.push(pair[0] as i32);
        }
        let table_count = self.words.get(count * 2).copied().unwrap_or(0) as usize;
        for k in 0..table_count {
            on_table.push(self.words.get(count * 2 + 1 + k).copied().unwrap_or(0) as i32);
        }
        let Some(placed_owners) = self.solvers.get(solver).map(|s| s.owners()) else {
            return UNKNOWN;
        };
        let mut candidates = Vec::new();
        for &removed_owner in &removed {
            let Some((part, pose)) = self
                .solvers
                .get(solver)
                .and_then(|s| s.owner_pose(removed_owner))
            else {
                continue;
            };
            let mut partners = Vec::new();
            if let Some(solver) = self.solvers.get(solver) {
                let _ = solver.mates(part, pose, Mates::All, |_, run, _| {
                    partners_of(run, &mut partners);
                });
            }
            self.track_partners(removed_owner, &mut partners);
            for partner in partners {
                if !removed.contains(&partner) && !candidates.contains(&partner) {
                    candidates.push(partner);
                }
            }
            for &other in &placed_owners {
                if removed.contains(&other) || candidates.contains(&other) {
                    continue;
                }
                let meets = self
                    .volume_world(volumes)
                    .is_some_and(|world| world.footprints_meet(other, removed_owner));
                if !meets {
                    continue;
                }
                let mut owners = Vec::new();
                let rests_on = self.rests_of(rests, other, &mut owners);
                if rests_on == Some(brick_layout::Rest::Rests)
                    && owners.iter().any(|owner| owner.0 as i32 == removed_owner)
                {
                    candidates.push(other);
                }
            }
        }
        let mut rests_on_removed = 0;
        let mut kept = Vec::new();
        self.out.clear();
        self.out.push(0);
        for &other in &candidates {
            let Some((part, pose)) = self.solvers.get(solver).and_then(|s| s.owner_pose(other))
            else {
                continue;
            };
            self.out.push(other as u32);
            self.out[0] += 1;
            let mut partners = Vec::new();
            if let Some(solver) = self.solvers.get(solver) {
                let _ = solver.mates(part, pose, Mates::All, |_, run, _| {
                    partners_of(run, &mut partners);
                });
            }
            self.track_partners(other, &mut partners);
            let outside = partners.iter().any(|partner| !removed.contains(partner));
            if !partners.is_empty() && outside {
                continue;
            }
            let mut owners = Vec::new();
            let verdict = self.rests_of(rests, other, &mut owners);
            let resting = verdict == Some(brick_layout::Rest::Rests);
            if resting
                && !owners
                    .iter()
                    .any(|owner| removed.contains(&(owner.0 as i32)))
            {
                continue;
            }
            if partners.is_empty() && !resting {
                continue;
            }
            if resting {
                rests_on_removed += 1;
            }
            kept.push(other);
        }
        let mut withdrawn_rests = Vec::new();
        if rests_on_removed > 0 {
            for &removed_owner in &removed {
                let id = PlacementId(removed_owner as u32);
                if let Some(entry) = self
                    .rests
                    .index_mut(rests)
                    .and_then(|index| index.placed(id))
                {
                    withdrawn_rests.push((id, entry));
                }
                self.rest_remove(rests, removed_owner as u32);
            }
        }
        let mut stranded: Option<i32> = None;
        for &other in &kept {
            let Some((_, placed)) = self.solvers.get(solver).and_then(|s| s.owner_pose(other))
            else {
                continue;
            };
            if let Some(current) = stranded {
                if let Some((_, held)) =
                    self.solvers.get(solver).and_then(|s| s.owner_pose(current))
                {
                    if !before_pose(placed, held) {
                        continue;
                    }
                }
            }
            if on_table.contains(&other) {
                continue;
            }
            if rests_on_removed > 0 {
                let mut owners = Vec::new();
                if self.rests_of(rests, other, &mut owners) == Some(brick_layout::Rest::Rests) {
                    continue;
                }
            }
            stranded = Some(other);
        }
        if let Some(index) = self.rests.index_mut(rests) {
            for (id, (part, pose)) in withdrawn_rests {
                let _ = index.insert(id, part, pose);
            }
        }
        stranded.map_or(0, |owner| owner.saturating_add(1))
    }

    fn rests_of(
        &mut self,
        rests: u32,
        owner: i32,
        owners: &mut Vec<PlacementId>,
    ) -> Option<brick_layout::Rest> {
        let index = self.rests.index_mut(rests)?;
        let id = PlacementId(owner as u32);
        let (part, pose) = index.placed(id)?;
        index.rests(part, pose, Some(id), owners).ok()
    }

    pub fn solver_holding_mates(&mut self, handle: u32, aim: Aim) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        let axes: Vec<Option<u8>> = (0..)
            .map(|connector| solver.connector_axis(aim.part, connector))
            .take_while(Option::is_some)
            .collect();
        let out = &mut self.out;
        out.clear();
        match solver.mates(aim.part, pose, Mates::All, |_, run, _| {
            write_holding(out, &axes, run);
        }) {
            Ok(()) => out.len() as i32,
            Err(error) => report(out, error),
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
        let shapes = self.shapes.all();
        out.clear();
        match solver.mates(aim.part, pose, which, |family, run, classes| {
            write_run(out, classes, shapes, family, run)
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
