use std::cmp::Reverse;

use brick_connect::{
    box_mirrors, box_roll, lattice_rotation, turned_box_roll_through, Mate, SnapShape, BOX,
};

use crate::stud_rest::{StudSurface, StudWorld};
use rustc_hash::{FxHashMap, FxHashSet};

use crate::axis::Axis;
use crate::face::Gender;
use crate::ids::{PartKey, PlacementId};
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::sparse::{
    BoxSeat, MateRow, PartnerFilter, SeamPair, SparseConnector, SparseError, SparseFinder,
    SparsePose, SparseWindow, WalkProgress, NO_ROLL, REFUSED_ROLL,
};
use crate::stud_lattice::{
    MateClasses, StudConnectors, StudFacts, StudLatticeError, StudLatticeFinder, StudMate,
    UnknownShape,
};
use crate::turn::QuarterTurn;
use crate::units::{PLATE_LDU, STUD_LDU};

pub const FREE_AXIS: u8 = u8::MAX;
pub const NO_INSTANCE: i32 = -1;
const SOURCE_KINDS: u8 = 4;
const STATUS_KINDS: u8 = 2;
const PROVENANCES: u8 = SOURCE_KINDS * STATUS_KINDS;
const UNKNOWN_PROVENANCE: u8 = u8::MAX;
const UNPAUSED: i32 = -1;
const QUARTER_TURNS: i32 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FamilyKind {
    Studs,
    Sparse,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SolverError {
    Studs(StudLatticeError),
    Sparse(SparseError),
    UnknownShape(UnknownShape),
    AlreadyWithdrawn,
}

impl From<StudLatticeError> for SolverError {
    fn from(error: StudLatticeError) -> Self {
        Self::Studs(error)
    }
}

impl From<SparseError> for SolverError {
    fn from(error: SparseError) -> Self {
        Self::Sparse(error)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Facing {
    Free,
    Toward(Axis),
    LowestDown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectorFact {
    pub origin: [i32; 3],
    pub instance: i32,
    pub shape: u16,
    pub gender: Gender,
    pub facing: Facing,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StudTops {
    start: Vec<u32>,
    origins: Vec<[i32; 3]>,
}

impl StudTops {
    fn of(connectors: &[SolverConnector], rolls: &[Option<u8>], instance_start: &[u32]) -> Self {
        let mut tops = Self::default();
        for range in instance_start.windows(2) {
            tops.start.push(tops.origins.len() as u32);
            let (from, to) = (range[0] as usize, range[1] as usize);
            let (Some(instance), Some(rolled)) = (
                connectors.get(from..to.max(from)),
                rolls.get(from..to.max(from)),
            ) else {
                continue;
            };
            tops.origins.extend(
                instance
                    .iter()
                    .zip(rolled)
                    .filter(|(c, roll)| {
                        roll.is_none() && c.gender == Gender::Male && c.axis == Axis::PosY.code()
                    })
                    .map(|(c, _)| c.origin),
            );
        }
        tops.start.push(tops.origins.len() as u32);
        tops
    }

    pub fn of_instance(&self, instance: i32) -> &[[i32; 3]] {
        let Ok(instance) = usize::try_from(instance) else {
            return &[];
        };
        match (self.start.get(instance), self.start.get(instance + 1)) {
            (Some(&from), Some(&to)) => &self.origins[from as usize..to as usize],
            _ => &[],
        }
    }
}

const ROTATION_FLOATS: usize = 9;

fn posed_roll(roll: u8, mirrors: bool, rotations: &[f64], instance: i32) -> Option<u8> {
    let Ok(instance) = usize::try_from(instance) else {
        return None;
    };
    let Some(m) = rotations.get(instance * ROTATION_FLOATS..(instance + 1) * ROTATION_FLOATS)
    else {
        return rotations.is_empty().then_some(roll);
    };
    let rotation = lattice_rotation(m.try_into().ok()?)?;
    turned_box_roll_through(roll, rotation, mirrors)
}

fn unoccupied_box_rolls(
    connectors: &[SolverConnector],
    mut rolls: Vec<Option<u8>>,
    shapes: &[SnapShape],
) -> Vec<Option<u8>> {
    let boxes: Vec<usize> = (0..connectors.len())
        .filter(|&i| rolls[i].is_some_and(|roll| roll != REFUSED_ROLL))
        .collect();
    let mut taken = vec![false; connectors.len()];
    for &a in &boxes {
        let male = &connectors[a];
        if male.gender != Gender::Male || taken[a] {
            continue;
        }
        let group = shapes[usize::from(male.shape)].group();
        let partner = boxes.iter().copied().find(|&b| {
            let female = &connectors[b];
            !taken[b]
                && female.gender == Gender::Female
                && female.origin == male.origin
                && female.axis == male.axis ^ 1
                && rolls[b] == rolls[a]
                && shapes[usize::from(female.shape)].group() == group
                && Mate::new(
                    &shapes[usize::from(male.shape)],
                    &shapes[usize::from(female.shape)],
                )
                .offsets()
                .contains(0)
        });
        if let Some(b) = partner {
            taken[a] = true;
            taken[b] = true;
        }
    }
    for (roll, taken) in rolls.iter_mut().zip(taken) {
        if taken {
            *roll = Some(REFUSED_ROLL);
        }
    }
    rolls
}

fn facts_of(connectors: &[SolverConnector]) -> Vec<ConnectorFact> {
    let down = |c: &SolverConnector| Axis::from_code(c.axis) == Some(Axis::NegY);
    let lowest = connectors
        .iter()
        .filter(|c| down(c))
        .map(|c| c.origin[1])
        .min();
    connectors
        .iter()
        .map(|c| ConnectorFact {
            origin: c.origin,
            instance: c.instance,
            shape: c.shape,
            gender: c.gender,
            facing: match Axis::from_code(c.axis) {
                _ if down(c) && Some(c.origin[1]) == lowest => Facing::LowestDown,
                Some(axis) => Facing::Toward(axis),
                None => Facing::Free,
            },
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SolverConnector {
    pub origin: [i32; 3],
    pub axis: u8,
    pub gender: Gender,
    pub source: u8,
    pub status: u8,
    pub instance: i32,
    pub shape: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Placed {
    pub owner: i32,
    pub part: PartKey,
    pub pose: LatticePose,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SnapWindow {
    pub pose: LatticePose,
    pub cells: i32,
    pub plates: i32,
    pub turns: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProposalProgress {
    pub family: u32,
    pub walk: WalkProgress,
}

impl Default for ProposalProgress {
    fn default() -> Self {
        Self {
            family: 0,
            walk: WalkProgress {
                turn: 0,
                cell: 0,
                slot: UNPAUSED,
                resumed: false,
                revision: 0,
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Votes {
    All,
    Dense,
    Proposed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mates {
    All,
    NamingParts,
    Family(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Removal {
    Removed,
    Forgotten,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Withdrawing {
    Kept,
    Afresh,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeamJoins {
    pub owner: i32,
    pub met: u32,
    pub places: u32,
}

#[derive(Debug, Clone, Copy)]
struct SeamSite {
    owner: i32,
    held: bool,
    axis: u8,
    line: [i32; 2],
    met: bool,
}

impl SeamSite {
    fn key(&self) -> (i32, bool, u8, [i32; 2]) {
        (self.owner, self.held, self.axis, self.line)
    }
}

#[derive(Debug, Clone, Copy)]
pub enum MateRun<'a> {
    Studs(&'a [StudMate]),
    Sparse(&'a [MateRow]),
}

pub fn stud_partner_source(mate: &StudMate) -> u8 {
    1 << (mate.provenance / STATUS_KINDS)
}

pub fn stud_partner_status(mate: &StudMate) -> u8 {
    mate.provenance % STATUS_KINDS
}

#[derive(Debug, Default)]
pub struct Candidates {
    poses: Vec<LatticePose>,
    votes: Vec<u32>,
    seen: FxHashSet<LatticePose>,
    order: Vec<(Reverse<u32>, i64, i32, usize)>,
    ranked: Vec<(LatticePose, u32)>,
}

impl Candidates {
    pub fn clear(&mut self) {
        self.poses.clear();
        self.votes.clear();
        self.seen.clear();
    }

    pub fn add(&mut self, pose: LatticePose, votes: u32) {
        if self.seen.insert(pose) {
            self.poses.push(pose);
            self.votes.push(votes);
        }
    }

    pub fn len(&self) -> usize {
        self.poses.len()
    }

    pub fn is_empty(&self) -> bool {
        self.poses.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = (LatticePose, u32)> + '_ {
        self.poses.iter().copied().zip(self.votes.iter().copied())
    }

    fn rank(&mut self, window: &SnapWindow) {
        let Self {
            poses,
            votes,
            order,
            ranked,
            ..
        } = self;
        order.clear();
        order.extend(
            poses
                .iter()
                .zip(votes.iter())
                .enumerate()
                .map(|(index, (&pose, &count))| {
                    (
                        Reverse(count),
                        distance(window.pose, pose),
                        turns_from(window.pose, pose),
                        index,
                    )
                }),
        );
        order.sort_unstable();
        ranked.clear();
        ranked.extend(
            order
                .iter()
                .map(|&(_, _, _, index)| (poses[index], votes[index])),
        );
        for (k, &(pose, count)) in ranked.iter().enumerate() {
            poses[k] = pose;
            votes[k] = count;
        }
    }
}

fn distance(window: LatticePose, pose: LatticePose) -> i64 {
    let apart = |a: i32, b: i32| (i64::from(a) - i64::from(b)).abs();
    apart(pose.x, window.x)
        + apart(pose.z, window.z)
        + apart(pose.y_plates, window.y_plates) * i64::from(PLATE_LDU)
}

fn turns_from(window: LatticePose, pose: LatticePose) -> i32 {
    (i32::from(pose.turn.index()) - i32::from(window.turn.index())).rem_euclid(QUARTER_TURNS)
}

fn provenance(source: u8, status: u8) -> u8 {
    let kind = source.trailing_zeros();
    if source.is_power_of_two() && kind < u32::from(SOURCE_KINDS) && status < STATUS_KINDS {
        kind as u8 * STATUS_KINDS + status
    } else {
        UNKNOWN_PROVENANCE
    }
}

fn sparse_pose(pose: LatticePose) -> SparsePose {
    SparsePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

fn sparse_window(window: &SnapWindow) -> SparseWindow {
    SparseWindow {
        pose: sparse_pose(window.pose),
        cells: window.cells,
        plates: window.plates,
        turns: window.turns,
    }
}

fn walked_pose([x, z, y_plates, rot]: [i32; 4]) -> LatticePose {
    let turn =
        QuarterTurn::from_index(rot.rem_euclid(QUARTER_TURNS) as u8).unwrap_or(QuarterTurn::R0);
    LatticePose::new(x, z, y_plates, turn)
}

enum Family {
    Studs(Box<StudLatticeFinder>),
    Sparse(Box<SparseFinder>),
}

impl Family {
    fn proposes_every_pose(&self) -> bool {
        matches!(self, Self::Studs(_))
    }

    fn names_partner_parts(&self) -> bool {
        matches!(self, Self::Sparse(_))
    }

    fn place(&mut self, placed: Placed, inserting: bool) -> Result<(), SolverError> {
        match self {
            Self::Studs(studs) => {
                let placement = PlacementId(placed.owner as u32);
                if inserting {
                    studs.insert(placement, placed.part, placed.pose)?;
                } else {
                    studs.remove(placement, placed.part, placed.pose)?;
                }
            }
            Self::Sparse(sparse) => {
                let pose = sparse_pose(placed.pose);
                if inserting {
                    sparse.insert(placed.part, pose, placed.owner)?;
                } else {
                    sparse.remove(placed.part, pose, placed.owner)?;
                }
            }
        }
        Ok(())
    }

    fn placed_changed(&mut self) {
        if let Self::Sparse(sparse) = self {
            sparse.placed_changed();
        }
    }
}

#[derive(Default)]
struct Scratch {
    probes: Probes,
    studs: Vec<StudMate>,
    rows: Vec<MateRow>,
    levels: Vec<(QuarterTurn, i32)>,
    walked: Vec<[i32; 4]>,
    pairs: Vec<SeamPair>,
    sites: Vec<SeamSite>,
}

pub struct ConnectionSolver {
    families: Vec<Family>,
    mates: MateClasses,
    withdrawn: Vec<Placed>,
    owed: bool,
    held_back: bool,
    revision: u32,
    scratch: Scratch,
    candidates: Candidates,
    facts: FxHashMap<PartKey, Vec<ConnectorFact>>,
    stud_tops: FxHashMap<PartKey, StudTops>,
    surfaces: FxHashMap<PartKey, StudSurface>,
    held_back_owners: FxHashSet<i32>,
    placed: FxHashMap<i32, (PartKey, LatticePose)>,
    boxes: crate::edit_checks::ConnectorBoxes,
}

impl StudWorld for ConnectionSolver {
    fn owners_over(&self, low: [i32; 2], high: [i32; 2], out: &mut Vec<i32>) {
        self.boxes.over(low, high, out);
    }

    fn surface_of(&self, owner: i32) -> Option<(&StudSurface, LatticePose)> {
        if self.held_back_owners.contains(&owner) {
            return None;
        }
        self.stud_surface(owner)
    }
}

impl ConnectionSolver {
    pub fn new(kinds: &[FamilyKind]) -> Self {
        Self {
            families: kinds
                .iter()
                .map(|kind| match kind {
                    FamilyKind::Studs => {
                        Family::Studs(Box::new(StudLatticeFinder::new(PROVENANCES)))
                    }
                    FamilyKind::Sparse => Family::Sparse(Box::default()),
                })
                .collect(),
            mates: MateClasses::default(),
            withdrawn: Vec::new(),
            owed: false,
            held_back: false,
            revision: 0,
            scratch: Scratch::default(),
            candidates: Candidates::default(),
            facts: FxHashMap::default(),
            stud_tops: FxHashMap::default(),
            surfaces: FxHashMap::default(),
            held_back_owners: FxHashSet::default(),
            placed: FxHashMap::default(),
            boxes: crate::edit_checks::ConnectorBoxes::default(),
        }
    }

    pub fn placed_at(&self, owner: i32) -> Option<Placed> {
        let &(part, pose) = self.placed.get(&owner)?;
        Some(Placed { owner, part, pose })
    }

    pub fn reaching(&self, owner: i32, out: &mut crate::edit_checks::Owners) {
        self.boxes.reaching(owner, i64::from(self.reach()), out);
    }

    pub fn without<T>(
        &mut self,
        placed: Placed,
        during: impl FnOnce(&mut Self) -> Result<T, SolverError>,
    ) -> Result<T, SolverError> {
        self.withdraw(&[placed])?;
        self.held_back = true;
        let answer = during(self);
        self.held_back = false;
        self.withdrawn_until_next_edit();
        self.restore()?;
        answer
    }

    pub fn facts(&self, part: PartKey) -> Option<&[ConnectorFact]> {
        self.facts.get(&part).map(Vec::as_slice)
    }

    pub fn stud_surface(&self, owner: i32) -> Option<(&StudSurface, LatticePose)> {
        let &(part, pose) = self.placed.get(&owner)?;
        Some((self.surfaces.get(&part)?, pose))
    }

    pub fn placed_stud_tops(&self, owner: i32) -> Option<(&StudTops, LatticePose)> {
        let &(part, pose) = self.placed.get(&owner)?;
        Some((self.stud_tops.get(&part)?, pose))
    }

    pub fn families(&self) -> usize {
        self.families.len()
    }

    pub fn revision(&self) -> u32 {
        self.revision
    }

    pub fn candidates(&self) -> &Candidates {
        &self.candidates
    }

    pub fn owners(&self) -> Vec<i32> {
        self.placed.keys().copied().collect()
    }

    pub fn owner_pose(&self, owner: i32) -> Option<(PartKey, LatticePose)> {
        self.placed.get(&owner).copied()
    }

    pub fn connector_axis(&self, part: PartKey, connector: u32) -> Option<u8> {
        let fact = self.facts.get(&part)?.get(connector as usize)?;
        Some(match fact.facing {
            Facing::Toward(axis) => axis as u8,
            Facing::LowestDown => Axis::NegY as u8,
            Facing::Free => FREE_AXIS,
        })
    }

    pub fn reach(&self) -> i32 {
        self.mates.reach()
    }

    pub fn load(
        &mut self,
        part: PartKey,
        connectors: &[SolverConnector],
        instance_start: &[u32],
        transient: bool,
        shapes: &[SnapShape],
    ) -> Result<(), SolverError> {
        self.load_rotated(part, connectors, instance_start, &[], transient, shapes)
    }

    pub fn load_rotated(
        &mut self,
        part: PartKey,
        connectors: &[SolverConnector],
        instance_start: &[u32],
        rotations: &[f64],
        transient: bool,
        shapes: &[SnapShape],
    ) -> Result<(), SolverError> {
        let classes = connectors
            .iter()
            .map(|c| self.mates.class_of(shapes, u32::from(c.shape), c.gender))
            .collect::<Result<Vec<u32>, UnknownShape>>()
            .map_err(SolverError::UnknownShape)?;
        if let Some(table) = self.mates.refresh(shapes) {
            for family in &mut self.families {
                match family {
                    Family::Studs(studs) => studs.set_classes(table.clone()),
                    Family::Sparse(sparse) => sparse.set_classes(table.clone()),
                }
            }
        }
        let rolls: Vec<Option<u8>> = connectors
            .iter()
            .map(|c| {
                let shape = &shapes[usize::from(c.shape)];
                shape
                    .sections()
                    .any(|section| section.code == BOX)
                    .then(|| {
                        box_roll(shape.sections()).map_or(REFUSED_ROLL, |roll| {
                            posed_roll(roll, box_mirrors(shape.sections()), rotations, c.instance)
                                .map_or(REFUSED_ROLL, |r| r + 1)
                        })
                    })
            })
            .collect();
        let rolls = unoccupied_box_rolls(connectors, rolls, shapes);
        for family in &mut self.families {
            match family {
                Family::Studs(studs) => {
                    let mut posed = StudConnectors::with_capacity(connectors.len());
                    for (connector, roll) in connectors.iter().zip(&rolls) {
                        let ball = shapes
                            .get(usize::from(connector.shape))
                            .is_some_and(brick_connect::SnapShape::ball);
                        let axis = match connector.axis {
                            _ if ball => None,
                            FREE_AXIS => None,
                            code => Some(
                                Axis::from_code(code)
                                    .ok_or(SparseError::BadAxis(u32::from(code)))?,
                            ),
                        };
                        posed.push(
                            connector.origin,
                            axis.filter(|_| roll.is_none()),
                            provenance(connector.source, connector.status),
                        );
                    }
                    studs.load(
                        part,
                        &StudFacts {
                            connectors: &posed,
                            classes: &classes,
                            transient,
                        },
                    )?;
                }
                Family::Sparse(sparse) => sparse.load(
                    part,
                    connectors
                        .iter()
                        .zip(&classes)
                        .zip(&rolls)
                        .map(|((c, &class), &roll)| SparseConnector {
                            origin: c.origin,
                            axis: c.axis,
                            roll: roll.unwrap_or(NO_ROLL),
                            class,
                            source: c.source,
                            status: c.status,
                            instance: c.instance,
                            shape: c.shape,
                        })
                        .collect(),
                    instance_start.to_vec(),
                    transient,
                )?,
            }
        }
        self.facts.insert(part, facts_of(connectors));
        self.boxes.load(part, connectors);
        self.stud_tops
            .insert(part, StudTops::of(connectors, &rolls, instance_start));
        self.surfaces
            .insert(part, StudSurface::of(connectors, shapes));
        Ok(())
    }

    pub fn unload(&mut self, part: PartKey) {
        self.facts.remove(&part);
        self.boxes.unload(part);
        self.stud_tops.remove(&part);
        self.surfaces.remove(&part);
        for family in &mut self.families {
            match family {
                Family::Studs(studs) => studs.unload(part),
                Family::Sparse(sparse) => sparse.unload(part),
            }
        }
    }

    pub fn pin(&mut self, parts: &[PartKey]) {
        for family in &mut self.families {
            match family {
                Family::Studs(studs) => studs.pin(parts),
                Family::Sparse(sparse) => sparse.pin(parts),
            }
        }
    }

    pub fn insert(&mut self, placed: Placed) -> Result<(), SolverError> {
        self.restore()?;
        self.revision = self.revision.wrapping_add(1);
        for index in 0..self.families.len() {
            if let Err(refused) = self.families[index].place(placed, true) {
                for family in &mut self.families[..index] {
                    family.place(placed, false)?;
                }
                return Err(refused);
            }
        }
        self.placed.insert(placed.owner, (placed.part, placed.pose));
        self.boxes.insert(placed);
        Ok(())
    }

    pub fn remove(&mut self, placed: Placed) -> Result<Removal, SolverError> {
        if self.owed {
            if let Some(at) = self.withdrawn.iter().position(|&held| held == placed) {
                self.withdrawn.remove(at);
                self.owed = !self.withdrawn.is_empty();
                self.changed();
                self.placed.remove(&placed.owner);
                self.boxes.remove(placed.owner);
                self.held_back_owners.remove(&placed.owner);
                return Ok(Removal::Forgotten);
            }
        }
        self.restore()?;
        self.revision = self.revision.wrapping_add(1);
        for family in &mut self.families {
            family.place(placed, false)?;
        }
        self.placed.remove(&placed.owner);
        self.boxes.remove(placed.owner);
        Ok(Removal::Removed)
    }

    pub fn clear(&mut self) {
        self.placed.clear();
        self.boxes.clear();
        self.held_back_owners.clear();
        self.withdrawn.clear();
        self.owed = false;
        self.revision = self.revision.wrapping_add(1);
        for family in &mut self.families {
            match family {
                Family::Studs(studs) => studs.clear(),
                Family::Sparse(sparse) => sparse.clear(),
            }
        }
    }

    pub fn withdraw(&mut self, placements: &[Placed]) -> Result<Withdrawing, SolverError> {
        if self.owed && self.withdrawn == placements {
            self.owed = false;
            self.changed();
            return Ok(Withdrawing::Kept);
        }
        if !self.withdrawn.is_empty() && !self.owed {
            return Err(SolverError::AlreadyWithdrawn);
        }
        self.restore()?;
        self.revision = self.revision.wrapping_add(1);
        for &placed in placements {
            for family in &mut self.families {
                family.place(placed, false)?;
            }
            self.held_back_owners.insert(placed.owner);
        }
        self.withdrawn.extend_from_slice(placements);
        Ok(Withdrawing::Afresh)
    }

    pub fn withdrawn_until_next_edit(&mut self) {
        self.owed = !self.withdrawn.is_empty();
    }

    pub fn restore(&mut self) -> Result<(), SolverError> {
        if !self.owed || self.held_back {
            return Ok(());
        }
        self.owed = false;
        self.revision = self.revision.wrapping_add(1);
        let mut withdrawn = std::mem::take(&mut self.withdrawn);
        self.held_back_owners.clear();
        let restored = withdrawn.iter().try_for_each(|&placed| {
            self.families
                .iter_mut()
                .try_for_each(|family| family.place(placed, true))
        });
        withdrawn.clear();
        self.withdrawn = withdrawn;
        restored
    }

    fn changed(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        for family in &mut self.families {
            family.placed_changed();
        }
    }

    pub fn votes(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        votes: Votes,
    ) -> Result<u32, SolverError> {
        self.restore()?;
        let Self {
            families, scratch, ..
        } = self;
        count(families, scratch, part, pose, votes)
    }

    pub fn joins_part(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        instance: u32,
        partner: PartnerFilter,
    ) -> Result<bool, SolverError> {
        self.restore()?;
        for family in &mut self.families {
            if let Family::Sparse(sparse) = family {
                if sparse.joins_part(part, sparse_pose(pose), instance, partner)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    pub(crate) fn studs_mate_with(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        partner: i32,
        group: impl Fn(&StudMate, &ConnectorFact, &MateClasses) -> bool,
        member: impl Fn(&StudMate, &ConnectorFact, &MateClasses) -> bool,
    ) -> Result<bool, SolverError> {
        self.restore()?;
        let Self {
            families,
            mates,
            scratch,
            facts,
            ..
        } = self;
        let facts = facts.get(&part).map_or(&[][..], Vec::as_slice);
        let fact_of = |stud: &StudMate| facts.get(stud.connector as usize);
        for family in families.iter() {
            if let Family::Studs(studs) = family {
                if studs.mates_with(
                    part,
                    pose,
                    partner,
                    &mut scratch.probes,
                    |stud| fact_of(stud).is_some_and(|fact| group(stud, fact, mates)),
                    |stud| fact_of(stud).is_some_and(|fact| member(stud, fact, mates)),
                )? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    pub fn mates(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        which: Mates,
        mut each: impl FnMut(u32, MateRun<'_>, &MateClasses),
    ) -> Result<(), SolverError> {
        self.restore()?;
        let Self {
            families,
            mates,
            scratch,
            ..
        } = self;
        for (f, family) in families.iter_mut().enumerate() {
            let wanted = match which {
                Mates::All => true,
                Mates::NamingParts => family.names_partner_parts(),
                Mates::Family(only) => only as usize == f,
            };
            if !wanted {
                continue;
            }
            match family {
                Family::Studs(studs) => {
                    scratch.studs.clear();
                    studs.mates(part, pose, &mut scratch.studs, &mut scratch.probes)?;
                    each(f as u32, MateRun::Studs(&scratch.studs), mates);
                }
                Family::Sparse(sparse) => {
                    sparse.mates(part, sparse_pose(pose), &mut scratch.rows)?;
                    each(f as u32, MateRun::Sparse(&scratch.rows), mates);
                }
            }
        }
        Ok(())
    }

    pub fn mating(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        mut each: impl FnMut(i32, bool),
    ) -> Result<(), SolverError> {
        self.restore()?;
        let Self {
            families,
            scratch,
            facts,
            ..
        } = self;
        let facts = facts.get(&part).map_or(&[][..], Vec::as_slice);
        let holding = |connector: u32| {
            facts
                .get(connector as usize)
                .is_some_and(|fact| fact.facing != Facing::Toward(Axis::PosY))
        };
        for family in families.iter_mut() {
            match family {
                Family::Studs(studs) => {
                    scratch.studs.clear();
                    studs.mates(part, pose, &mut scratch.studs, &mut scratch.probes)?;
                    for mate in &scratch.studs {
                        each(mate.partner.0 as i32, holding(mate.connector));
                    }
                }
                Family::Sparse(sparse) => {
                    sparse.mates(part, sparse_pose(pose), &mut scratch.rows)?;
                    for row in &scratch.rows {
                        each(row.partner_owner, holding(row.connector));
                    }
                }
            }
        }
        Ok(())
    }

    pub fn box_seat(
        &mut self,
        part: PartKey,
        rot: u8,
        ray: [f64; 6],
        reach: f64,
        skip_owner: Option<i32>,
    ) -> Result<Option<BoxSeat>, SolverError> {
        self.restore()?;
        for family in &mut self.families {
            if let Family::Sparse(sparse) = family {
                return sparse
                    .box_seat(part, rot, ray, reach, skip_owner)
                    .map_err(SolverError::from);
            }
        }
        Ok(None)
    }

    pub fn propose(
        &mut self,
        part: PartKey,
        window: &SnapWindow,
    ) -> Result<&Candidates, SolverError> {
        self.restore()?;
        let Self {
            families,
            scratch,
            candidates,
            ..
        } = self;
        candidates.clear();
        propose_into(families, scratch, part, window, candidates)?;
        Ok(candidates)
    }

    pub fn rank(
        &mut self,
        part: PartKey,
        window: &SnapWindow,
        staged: Option<&[(LatticePose, u32)]>,
    ) -> Result<&Candidates, SolverError> {
        self.restore()?;
        let Self {
            families,
            scratch,
            candidates,
            ..
        } = self;
        candidates.clear();
        match staged {
            None => {
                candidates.add(window.pose, 0);
                propose_into(families, scratch, part, window, candidates)?;
            }
            Some(staged) => {
                for &(pose, votes) in staged {
                    candidates.add(pose, votes);
                }
            }
        }
        for k in 0..candidates.poses.len() {
            let counted = count(families, scratch, part, candidates.poses[k], Votes::All)?;
            candidates.votes[k] += counted;
        }
        candidates.rank(window);
        Ok(candidates)
    }

    pub fn propose_from(
        &mut self,
        part: PartKey,
        window: &SnapWindow,
        progress: &mut ProposalProgress,
        budget: Option<i64>,
        out: &mut Vec<[i32; 4]>,
    ) -> Result<bool, SolverError> {
        self.restore()?;
        out.clear();
        let Self {
            families, scratch, ..
        } = self;
        while (progress.family as usize) < families.len() {
            if let Family::Sparse(sparse) = &mut families[progress.family as usize] {
                let finished = sparse.propose(
                    part,
                    sparse_window(window),
                    true,
                    &mut progress.walk,
                    budget,
                    &mut scratch.walked,
                )?;
                out.extend_from_slice(&scratch.walked);
                if !finished {
                    return Ok(false);
                }
            }
            progress.family += 1;
            progress.walk = WalkProgress {
                revision: progress.walk.revision,
                ..ProposalProgress::default().walk
            };
        }
        Ok(true)
    }

    pub fn seam(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        except: Option<i32>,
        out: &mut Vec<SeamJoins>,
    ) -> Result<(), SolverError> {
        self.restore()?;
        let Self {
            families,
            mates,
            scratch,
            ..
        } = self;
        out.clear();
        scratch.sites.clear();
        let male = |class: u32| {
            mates
                .member(class)
                .is_some_and(|(_, gender)| gender == Gender::Male)
        };
        for family in families.iter_mut() {
            let Family::Sparse(sparse) = family else {
                continue;
            };
            sparse.seam(part, sparse_pose(pose), except, &mut scratch.pairs)?;
            for pair in &scratch.pairs {
                let (held, axis, at) = if male(pair.class) {
                    (true, pair.axis, pair.at)
                } else if male(pair.partner_class) {
                    (false, pair.axis ^ 1, pair.partner_at)
                } else {
                    continue;
                };
                let along = usize::from(axis >> 1);
                let met = (0..3).all(|k| k == along || pair.at[k] == pair.partner_at[k]);
                let line = [at[1], at[2 - along]];
                scratch.sites.push(SeamSite {
                    owner: pair.owner,
                    held,
                    axis,
                    line,
                    met,
                });
            }
        }
        scratch.sites.sort_unstable_by_key(SeamSite::key);
        for group in scratch.sites.chunk_by(|a, b| a.key() == b.key()) {
            let owner = group[0].owner;
            let met = group.iter().any(|site| site.met);
            match out.last_mut() {
                Some(joins) if joins.owner == owner => {
                    joins.places += 1;
                    joins.met += u32::from(met);
                }
                _ => out.push(SeamJoins {
                    owner,
                    met: u32::from(met),
                    places: 1,
                }),
            }
        }
        Ok(())
    }
}

fn count(
    families: &mut [Family],
    scratch: &mut Scratch,
    part: PartKey,
    pose: LatticePose,
    votes: Votes,
) -> Result<u32, SolverError> {
    let mut total = 0;
    for family in families.iter_mut() {
        let wanted = match votes {
            Votes::All => true,
            Votes::Dense => family.proposes_every_pose(),
            Votes::Proposed => !family.proposes_every_pose(),
        };
        if !wanted {
            continue;
        }
        total += match family {
            Family::Studs(studs) => studs.count(part, pose, &mut scratch.probes)?,
            Family::Sparse(sparse) => sparse.count(part, sparse_pose(pose))?,
        };
    }
    Ok(total)
}

fn propose_into(
    families: &mut [Family],
    scratch: &mut Scratch,
    part: PartKey,
    window: &SnapWindow,
    candidates: &mut Candidates,
) -> Result<(), SolverError> {
    for family in families.iter_mut() {
        match family {
            Family::Studs(studs) => {
                scratch.levels.clear();
                studs.propose_levels(
                    part,
                    window.pose,
                    window.turns,
                    window.plates,
                    &mut scratch.levels,
                    &mut scratch.probes,
                )?;
                for &(turn, y_plates) in &scratch.levels {
                    for dz in -window.cells..=window.cells {
                        for dx in -window.cells..=window.cells {
                            let pose = LatticePose::new(
                                window.pose.x + dx * STUD_LDU,
                                window.pose.z + dz * STUD_LDU,
                                y_plates,
                                turn,
                            );
                            candidates.add(pose, 0);
                        }
                    }
                }
            }
            Family::Sparse(sparse) => {
                let mut walk = ProposalProgress::default().walk;
                sparse.propose(
                    part,
                    sparse_window(window),
                    false,
                    &mut walk,
                    None,
                    &mut scratch.walked,
                )?;
                for &walked in &scratch.walked {
                    candidates.add(walked_pose(walked), 0);
                }
            }
        }
    }
    Ok(())
}

#[cfg(kani)]
mod proofs;
