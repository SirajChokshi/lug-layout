mod classes;
mod connectors;
mod phases;

use std::cell::RefCell;

use rustc_hash::FxHashMap;

#[cfg(test)]
pub(crate) use classes::round_table;
pub use classes::{MateClassTable, MateClasses, UnknownShape};
pub use connectors::StudConnectors;
pub use phases::StudPhases;
use phases::{centred_cell, partner_phase, Group, Member};

use crate::axis::Axis;
use crate::ids::{PartKey, PlacementId};
use crate::model_cache::{Counted, ModelCache};
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::stud_plane::{CellOwner, PlaneError, StudPlane};
use crate::turn::QuarterTurn;
use crate::units::{
    sixteenths_within_reach, stud_cell, stud_phase, PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU,
    STUD_SIXTEENTHS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StudFacts<'a> {
    pub connectors: &'a StudConnectors,
    pub classes: &'a [u32],
    pub transient: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StudMate {
    pub connector: u32,
    pub partner_class: u32,
    pub provenance: u8,
    pub partner: PlacementId,
    pub offset: i32,
    pub axis: Axis,
    pub at: [i32; 3],
    pub partner_at: [i32; 3],
}

const KEPT_ENGAGEMENT_LISTS: usize = 256;
const KEPT_ENGAGEMENTS: usize = 1 << 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StudLatticeError {
    UnknownPart(PartKey),
    UnknownPlacement(PlacementId),
    PlacedElsewhere(PlacementId),
    PlacedTwice(PlacementId),
    ProvenanceOutOfRange(u8),
    ClassesDisagree { connectors: usize, classes: usize },
    ClassOutOfRange { class: u32, classes: u32 },
    PoseOutOfReach(LatticePose),
    NoLevel { cell_x: i32, cell_z: i32 },
    Plane(PlaneError),
}

#[derive(Clone, Copy)]
struct Level {
    y: i32,
    plane: u32,
}

struct LevelPlane {
    bucket: u32,
    cells: StudPlane,
}

#[derive(Clone, Copy)]
struct Engagement {
    group: u32,
    plane: u32,
    partner_y: i32,
    partner_class: u32,
    provenance: u8,
}

impl Engagement {
    fn mate(&self, group: &Group, at: &Located, member: &Member, partner: i32) -> StudMate {
        let held_y = group.y + at.base_y;
        let centre_x = (at.cell_x + member.cell_x) * STUD_SIXTEENTHS + STUD_SIXTEENTHS / 2;
        let centre_z = (at.cell_z + member.cell_z) * STUD_SIXTEENTHS + STUD_SIXTEENTHS / 2;
        StudMate {
            connector: member.connector,
            partner_class: self.partner_class,
            provenance: self.provenance,
            partner: PlacementId(partner as u32),
            offset: (self.partner_y - held_y) * group.axis_sign,
            axis: if group.axis_sign < 0 {
                Axis::NegY
            } else {
                Axis::PosY
            },
            at: [centre_x, held_y, centre_z],
            partner_at: [centre_x, self.partner_y, centre_z],
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Placed {
    part: PartKey,
    pose: LatticePose,
}

struct Stamp {
    bucket: u32,
    y: i32,
    cell_x: i32,
    cell_z: i32,
    provenance: u8,
    pushed: u32,
}

struct Located {
    phase: usize,
    cell_x: i32,
    cell_z: i32,
    base_y: i32,
}

#[derive(Clone, Copy)]
struct Reached {
    x: i32,
    z: i32,
    y: i32,
}

#[derive(Default)]
struct EngagementLists {
    held: Option<u64>,
    epoch: u64,
    index: FxHashMap<(u32, i32), u32>,
    starts: Vec<u32>,
    engagements: Vec<Engagement>,
}

impl EngagementLists {
    fn reset(&mut self, held: u64, epoch: u64) {
        self.held = Some(held);
        self.epoch = epoch;
        self.index.clear();
        self.starts.clear();
        self.starts.push(0);
        self.engagements.clear();
    }

    fn list(&self, entry: u32) -> &[Engagement] {
        let at = entry as usize;
        &self.engagements[self.starts[at] as usize..self.starts[at + 1] as usize]
    }
}

impl Counted for StudPhases {
    fn connectors(&self) -> usize {
        StudPhases::connectors(self)
    }
}

struct Loaded {
    connectors: StudConnectors,
    classes: Vec<u32>,
    transient: bool,
}

pub struct StudLatticeFinder {
    provenances: u8,
    classes: MateClassTable,
    parts: FxHashMap<PartKey, Loaded>,
    placed: FxHashMap<PlacementId, Placed>,
    planes: Vec<LevelPlane>,
    empty_planes: usize,
    buckets: Vec<Vec<Level>>,
    uses: Vec<u32>,
    present: Vec<u8>,
    epoch: u64,
    phases: RefCell<ModelCache<StudPhases>>,
    transient: Option<PartKey>,
    transient_phases: RefCell<Option<(PartKey, StudPhases)>>,
    lists: RefCell<EngagementLists>,
    owners: RefCell<Vec<i32>>,
    stamps: Vec<Stamp>,
}

impl StudLatticeFinder {
    pub fn new(provenances: u8) -> Self {
        Self {
            provenances,
            classes: MateClassTable::default(),
            parts: FxHashMap::default(),
            placed: FxHashMap::default(),
            planes: Vec::new(),
            empty_planes: 0,
            buckets: Vec::new(),
            uses: vec![0; usize::from(provenances)],
            present: Vec::new(),
            epoch: 0,
            phases: RefCell::default(),
            transient: None,
            transient_phases: RefCell::default(),
            lists: RefCell::default(),
            owners: RefCell::default(),
            stamps: Vec::new(),
        }
    }

    pub fn set_classes(&mut self, classes: MateClassTable) {
        self.classes = classes;
        self.epoch += 1;
    }

    pub fn load(&mut self, part: PartKey, facts: &StudFacts<'_>) -> Result<(), StudLatticeError> {
        if facts.classes.len() != facts.connectors.len() {
            return Err(StudLatticeError::ClassesDisagree {
                connectors: facts.connectors.len(),
                classes: facts.classes.len(),
            });
        }
        for connector in 0..facts.connectors.len() {
            let provenance = facts.connectors.provenance(connector);
            if provenance >= self.provenances {
                return Err(StudLatticeError::ProvenanceOutOfRange(provenance));
            }
        }
        let classes = self.classes.classes();
        if let Some(&class) = facts.classes.iter().find(|&&class| class >= classes) {
            return Err(StudLatticeError::ClassOutOfRange { class, classes });
        }
        self.forget_phases(part);
        if facts.transient {
            if let Some(previous) = self.transient.replace(part) {
                if previous != part {
                    self.unload(previous);
                }
            }
        }
        self.parts.insert(
            part,
            Loaded {
                connectors: facts.connectors.clone(),
                classes: facts.classes.to_vec(),
                transient: facts.transient,
            },
        );
        Ok(())
    }

    fn forget_phases(&mut self, part: PartKey) {
        self.phases.get_mut().forget(part);
        let scratch = self.transient_phases.get_mut();
        if scratch.as_ref().is_some_and(|(held, _)| *held == part) {
            *scratch = None;
        }
    }

    pub fn pin(&mut self, parts: &[PartKey]) {
        self.phases.get_mut().pin(parts);
    }

    pub fn unload(&mut self, part: PartKey) {
        if self.placed.values().any(|placed| placed.part == part) {
            return;
        }
        self.parts.remove(&part);
        self.forget_phases(part);
        if self.transient == Some(part) {
            self.transient = None;
        }
    }

    pub fn insert(
        &mut self,
        placement: PlacementId,
        part: PartKey,
        pose: LatticePose,
    ) -> Result<(), StudLatticeError> {
        if self.placed.contains_key(&placement) {
            return Err(StudLatticeError::PlacedTwice(placement));
        }
        self.stamp(part, pose, placement, true)?;
        self.placed.insert(placement, Placed { part, pose });
        Ok(())
    }

    pub fn remove(
        &mut self,
        placement: PlacementId,
        part: PartKey,
        pose: LatticePose,
    ) -> Result<(), StudLatticeError> {
        let placed = self
            .placed
            .get(&placement)
            .ok_or(StudLatticeError::UnknownPlacement(placement))?;
        if *placed != (Placed { part, pose }) {
            return Err(StudLatticeError::PlacedElsewhere(placement));
        }
        self.placed.remove(&placement);
        self.stamp(part, pose, placement, false)
    }

    pub fn clear(&mut self) {
        self.planes.clear();
        self.empty_planes = 0;
        self.buckets.clear();
        self.placed.clear();
        self.uses.fill(0);
        self.present_changed();
    }

    pub fn count(
        &self,
        held: PartKey,
        pose: LatticePose,
        probes: &mut Probes,
    ) -> Result<u32, StudLatticeError> {
        let reached = reach(pose)?;
        self.with_phases(held, |finder, phases| {
            let Some(at) = locate(phases, pose.turn, reached) else {
                return 0;
            };
            let mut lists = finder.lists.borrow_mut();
            let entry = finder.engagements(&mut lists, phases, at.phase, at.base_y, probes);
            let mut n = 0;
            for engagement in lists.list(entry) {
                let group = phases.group(engagement.group as usize);
                probes.planes_scanned += 1;
                n += finder.planes[engagement.plane as usize].cells.count_under(
                    phases.raster(group),
                    group.rows,
                    group.words,
                    at.cell_x + group.min_x,
                    at.cell_z + group.min_z,
                );
            }
            n
        })
    }

    pub fn mates(
        &self,
        held: PartKey,
        pose: LatticePose,
        out: &mut Vec<StudMate>,
        probes: &mut Probes,
    ) -> Result<(), StudLatticeError> {
        let reached = reach(pose)?;
        self.with_phases(held, |finder, phases| {
            let Some(at) = locate(phases, pose.turn, reached) else {
                return;
            };
            let mut lists = finder.lists.borrow_mut();
            let entry = finder.engagements(&mut lists, phases, at.phase, at.base_y, probes);
            let list = lists.list(entry);
            let mut owners = finder.owners.borrow_mut();
            let mut next = 0;
            for g in phases.groups_of(at.phase) {
                let start = next;
                while next < list.len() && list[next].group as usize == g {
                    next += 1;
                }
                let run = &list[start..next];
                let group = phases.group(g);
                let has_studs = run.iter().any(|engagement| {
                    probes.planes_scanned += 1;
                    finder.planes[engagement.plane as usize].cells.count_under(
                        phases.raster(group),
                        group.rows,
                        group.words,
                        at.cell_x + group.min_x,
                        at.cell_z + group.min_z,
                    ) > 0
                });
                if !has_studs {
                    continue;
                }
                for member in phases.members_of(group) {
                    let x = at.cell_x + member.cell_x;
                    let z = at.cell_z + member.cell_z;
                    for engagement in run {
                        let plane = &finder.planes[engagement.plane as usize].cells;
                        let row = |partner: i32| engagement.mate(group, &at, member, partner);
                        match plane.owner_at(x, z) {
                            CellOwner::Nobody => {}
                            CellOwner::Sole(owner) => out.push(row(owner)),
                            CellOwner::Stacked => {
                                plane.stacked_owners(x, z, &mut owners);
                                out.extend(owners.iter().map(|&owner| row(owner)));
                            }
                        }
                    }
                }
            }
        })
    }

    pub(crate) fn mates_with(
        &self,
        held: PartKey,
        pose: LatticePose,
        partner: i32,
        probes: &mut Probes,
        mut spans: impl FnMut(&StudMate) -> bool,
    ) -> Result<bool, StudLatticeError> {
        let reached = reach(pose)?;
        self.with_phases(held, |finder, phases| {
            let Some(at) = locate(phases, pose.turn, reached) else {
                return false;
            };
            let mut lists = finder.lists.borrow_mut();
            let entry = finder.engagements(&mut lists, phases, at.phase, at.base_y, probes);
            let mut owners = finder.owners.borrow_mut();
            for engagement in lists.list(entry) {
                let group = phases.group(engagement.group as usize);
                let members = phases.members_of(group);
                let Some(first) = members.first() else {
                    continue;
                };
                let sample = engagement.mate(group, &at, first, partner);
                if !spans(&sample) {
                    continue;
                }
                let plane = &finder.planes[engagement.plane as usize].cells;
                probes.planes_scanned += 1;
                if plane.count_under(
                    phases.raster(group),
                    group.rows,
                    group.words,
                    at.cell_x + group.min_x,
                    at.cell_z + group.min_z,
                ) == 0
                {
                    continue;
                }
                for member in members {
                    let (x, z) = (at.cell_x + member.cell_x, at.cell_z + member.cell_z);
                    match plane.owner_at(x, z) {
                        CellOwner::Nobody => {}
                        CellOwner::Sole(owner) if owner == partner => return true,
                        CellOwner::Sole(_) => {}
                        CellOwner::Stacked => {
                            plane.stacked_owners(x, z, &mut owners);
                            if owners.contains(&partner) {
                                return true;
                            }
                        }
                    }
                }
            }
            false
        })
    }

    pub fn propose_levels(
        &self,
        held: PartKey,
        window: LatticePose,
        turns: u8,
        plates: i32,
        out: &mut Vec<(QuarterTurn, i32)>,
        probes: &mut Probes,
    ) -> Result<(), StudLatticeError> {
        let reached = reach(window)?;
        let (low, high) =
            level_span(window.y_plates, plates).ok_or(StudLatticeError::PoseOutOfReach(window))?;
        self.with_phases(held, |finder, phases| {
            let phase_x = stud_phase(reached.x);
            let phase_z = stud_phase(reached.z);
            let mut lists = finder.lists.borrow_mut();
            for step in 0..turns.min(4) {
                let Some(turn) = QuarterTurn::from_index(step) else {
                    continue;
                };
                let turn = window.turn.then(turn);
                let Some(phase) = phases.phase_at(turn, phase_x, phase_z) else {
                    continue;
                };
                for y in low..=high {
                    let entry =
                        finder.engagements(&mut lists, phases, phase, y * PLATE_SIXTEENTHS, probes);
                    if !lists.list(entry).is_empty() {
                        out.push((turn, y));
                    }
                }
            }
        })
    }

    fn with_phases<T>(
        &self,
        part: PartKey,
        query: impl FnOnce(&Self, &StudPhases) -> T,
    ) -> Result<T, StudLatticeError> {
        let loaded = self
            .parts
            .get(&part)
            .ok_or(StudLatticeError::UnknownPart(part))?;
        if loaded.transient {
            let mut scratch = self.transient_phases.borrow_mut();
            if scratch.as_ref().is_none_or(|(held, _)| *held != part) {
                *scratch = Some((part, StudPhases::build(&loaded.connectors, &loaded.classes)));
            }
            let (_, phases) = scratch
                .as_ref()
                .ok_or(StudLatticeError::UnknownPart(part))?;
            return Ok(query(self, phases));
        }
        let mut cache = self.phases.borrow_mut();
        if !cache.touch(part) {
            cache.keep(part, StudPhases::build(&loaded.connectors, &loaded.classes));
        }
        let phases = cache.get(part).ok_or(StudLatticeError::UnknownPart(part))?;
        Ok(query(self, phases))
    }

    fn engagements(
        &self,
        lists: &mut EngagementLists,
        phases: &StudPhases,
        phase: usize,
        base_y: i32,
        probes: &mut Probes,
    ) -> u32 {
        if lists.held != Some(phases.key()) || lists.epoch != self.epoch {
            lists.reset(phases.key(), self.epoch);
        }
        if let Some(&entry) = lists.index.get(&(phase as u32, base_y)) {
            return entry;
        }
        if lists.index.len() == KEPT_ENGAGEMENT_LISTS || lists.engagements.len() >= KEPT_ENGAGEMENTS
        {
            lists.reset(phases.key(), self.epoch);
        }
        probes.engagements_built += 1;
        let p = u32::from(self.provenances);
        for g in phases.groups_of(phase) {
            let group = phases.group(g);
            let y = group.y + base_y;
            for pair in self.classes.pairs_of(group.class) {
                let partner = self.classes.partner(pair);
                let (near, far) = self.classes.travel(pair, group.axis_sign);
                for &provenance in &self.present {
                    let bucket =
                        (partner * 2 + u32::from(group.axis_sign < 0)) * p + u32::from(provenance);
                    let Some(levels) = self.buckets.get(bucket as usize) else {
                        continue;
                    };
                    let from = levels.partition_point(|level| level.y < y.saturating_add(near));
                    for level in levels[from..]
                        .iter()
                        .take_while(|level| level.y <= y.saturating_add(far))
                    {
                        if self.classes.engages(pair, (level.y - y) * group.axis_sign) {
                            lists.engagements.push(Engagement {
                                group: g as u32,
                                plane: level.plane,
                                partner_y: level.y,
                                partner_class: partner,
                                provenance,
                            });
                        }
                    }
                }
            }
        }
        let entry = (lists.starts.len() - 1) as u32;
        lists.starts.push(lists.engagements.len() as u32);
        lists.index.insert((phase as u32, base_y), entry);
        entry
    }

    fn stamp(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        placement: PlacementId,
        adding: bool,
    ) -> Result<(), StudLatticeError> {
        let reached = reach(pose)?;
        let p = u32::from(self.provenances);
        let mut stamps = std::mem::take(&mut self.stamps);
        stamps.clear();
        let loaded = self
            .parts
            .get(&part)
            .ok_or(StudLatticeError::UnknownPart(part))?;
        let phase = partner_phase(stud_phase(reached.x)) * STUD_SIXTEENTHS
            + partner_phase(stud_phase(reached.z));
        for ((origin, axis, provenance), &class) in loaded.connectors.iter().zip(&loaded.classes) {
            let Some(axis) = axis else {
                continue;
            };
            let axis_sign = axis.vertical_sign();
            if axis_sign == 0 {
                continue;
            }
            let [x, y, z] = origin;
            let (tx, tz) = pose.turn.rotate(x, z);
            if stud_phase(tx) * STUD_SIXTEENTHS + stud_phase(tz) != phase {
                continue;
            }
            stamps.push(Stamp {
                bucket: (class * 2 + u32::from(axis_sign > 0)) * p + u32::from(provenance),
                y: y + reached.y,
                cell_x: stud_cell(reached.x) + centred_cell(tx),
                cell_z: stud_cell(reached.z) + centred_cell(tz),
                provenance,
                pushed: stamps.len() as u32,
            });
        }
        stamps.sort_unstable_by_key(|stamp| {
            (
                stamp.bucket - u32::from(stamp.provenance),
                stamp.y,
                stamp.pushed,
            )
        });
        let applied = self.apply(&stamps, placement.0 as i32, adding);
        self.stamps = stamps;
        applied
    }

    fn apply(
        &mut self,
        stamps: &[Stamp],
        owner: i32,
        adding: bool,
    ) -> Result<(), StudLatticeError> {
        for (index, stamp) in stamps.iter().enumerate() {
            if let Err(refused) = self.apply_one(stamp, owner, adding) {
                if adding {
                    self.apply(&stamps[..index], owner, false)?;
                }
                return Err(refused);
            }
        }
        Ok(())
    }

    fn apply_one(
        &mut self,
        stamp: &Stamp,
        owner: i32,
        adding: bool,
    ) -> Result<(), StudLatticeError> {
        let plane = match self.level_at(stamp.bucket, stamp.y) {
            Some(plane) => plane,
            None if adding => self.add_level(stamp.bucket, stamp.y),
            None => {
                return Err(StudLatticeError::NoLevel {
                    cell_x: stamp.cell_x,
                    cell_z: stamp.cell_z,
                })
            }
        };
        let plane = &mut self.planes[plane as usize].cells;
        let was_empty = plane.is_empty();
        if adding {
            plane.add(stamp.cell_x, stamp.cell_z, owner)
        } else {
            plane.remove(stamp.cell_x, stamp.cell_z, owner)
        }
        .map_err(StudLatticeError::Plane)?;
        self.empty_planes += usize::from(plane.is_empty());
        self.empty_planes -= usize::from(was_empty);
        self.use_provenance(stamp.provenance, adding);
        Ok(())
    }

    fn level_at(&self, bucket: u32, y: i32) -> Option<u32> {
        let levels = self.buckets.get(bucket as usize)?;
        let at = levels.partition_point(|level| level.y < y);
        levels
            .get(at)
            .filter(|level| level.y == y)
            .map(|level| level.plane)
    }

    fn add_level(&mut self, bucket: u32, y: i32) -> u32 {
        let b = bucket as usize;
        if self.buckets.len() <= b {
            self.buckets.resize_with(b + 1, Vec::new);
        }
        let plane = self.empty_plane(bucket);
        let levels = &mut self.buckets[b];
        let at = levels.partition_point(|level| level.y < y);
        levels.insert(at, Level { y, plane });
        self.epoch += 1;
        plane
    }

    fn empty_plane(&mut self, bucket: u32) -> u32 {
        if self.empty_planes > 0 {
            if let Some(at) = self.planes.iter().position(|plane| plane.cells.is_empty()) {
                let plane = &mut self.planes[at];
                self.buckets[plane.bucket as usize].retain(|level| level.plane != at as u32);
                plane.bucket = bucket;
                return at as u32;
            }
        }
        self.planes.push(LevelPlane {
            bucket,
            cells: StudPlane::new(),
        });
        self.empty_planes += 1;
        self.planes.len() as u32 - 1
    }

    fn use_provenance(&mut self, provenance: u8, adding: bool) {
        let uses = &mut self.uses[usize::from(provenance)];
        let before = *uses;
        *uses = if adding { before + 1 } else { before - 1 };
        if (before == 0) != (*uses == 0) {
            self.present_changed();
        }
    }

    fn present_changed(&mut self) {
        self.present.clear();
        self.present
            .extend((0..self.provenances).filter(|&p| self.uses[usize::from(p)] > 0));
        self.epoch += 1;
    }
}

fn reach(pose: LatticePose) -> Result<Reached, StudLatticeError> {
    match (
        sixteenths_within_reach(pose.x, SIXTEENTHS_PER_LDU),
        sixteenths_within_reach(pose.z, SIXTEENTHS_PER_LDU),
        sixteenths_within_reach(pose.y_plates, PLATE_SIXTEENTHS),
    ) {
        (Some(x), Some(z), Some(y)) => Ok(Reached { x, z, y }),
        _ => Err(StudLatticeError::PoseOutOfReach(pose)),
    }
}

fn level_span(y_plates: i32, plates: i32) -> Option<(i32, i32)> {
    let low = y_plates.checked_sub(plates)?;
    let high = y_plates.checked_add(plates)?;
    sixteenths_within_reach(low, PLATE_SIXTEENTHS)?;
    sixteenths_within_reach(high, PLATE_SIXTEENTHS)?;
    Some((low, high))
}

fn locate(phases: &StudPhases, turn: QuarterTurn, reached: Reached) -> Option<Located> {
    let phase = phases.phase_at(turn, stud_phase(reached.x), stud_phase(reached.z))?;
    Some(Located {
        phase,
        cell_x: stud_cell(reached.x),
        cell_z: stud_cell(reached.z),
        base_y: reached.y,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::axis::Axis;
    use crate::units::STUD_SIXTEENTHS;

    use crate::face::Gender;
    use brick_connect::{CAP_FAR, CAP_ROOT};

    const STUD: u32 = 0;
    const SOCKET: u32 = 1;
    const STUD_LENGTH_LDU: f64 = 4.0;
    const PLATE_PART: PartKey = PartKey(1);
    const HELD: PartKey = PartKey(2);

    struct Seeded(u64);

    impl Seeded {
        fn next(&mut self, below: u32) -> i32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 33) % u64::from(below)) as i32
        }
    }

    fn classes() -> MateClassTable {
        round_table(&[
            (CAP_ROOT, STUD_LENGTH_LDU, Gender::Male),
            (CAP_FAR, STUD_LENGTH_LDU, Gender::Female),
        ])
    }

    fn plate(wide: i32, deep: i32, provenance: u8) -> (StudConnectors, Vec<u32>) {
        let mut connectors = StudConnectors::with_capacity((2 * wide * deep) as usize);
        let mut classes = Vec::new();
        for i in 0..wide {
            for j in 0..deep {
                let x = i * STUD_SIXTEENTHS + STUD_SIXTEENTHS / 2;
                let z = j * STUD_SIXTEENTHS + STUD_SIXTEENTHS / 2;
                connectors.push([x, PLATE_SIXTEENTHS, z], Some(Axis::PosY), provenance);
                classes.push(STUD);
                connectors.push([x, 0, z], Some(Axis::NegY), provenance);
                classes.push(SOCKET);
            }
        }
        (connectors, classes)
    }

    fn finder() -> StudLatticeFinder {
        let mut finder = StudLatticeFinder::new(2);
        finder.set_classes(classes());
        for (part, (wide, deep, provenance)) in [(PLATE_PART, (4, 4, 0)), (HELD, (2, 3, 1))] {
            let (connectors, classes) = plate(wide, deep, provenance);
            finder
                .load(
                    part,
                    &StudFacts {
                        connectors: &connectors,
                        classes: &classes,
                        transient: false,
                    },
                )
                .unwrap();
        }
        finder
    }

    fn random_pose(random: &mut Seeded) -> LatticePose {
        LatticePose::new(
            (random.next(13) - 6) * 20,
            (random.next(13) - 6) * 20,
            random.next(4),
            QuarterTurn::ALL[random.next(4) as usize],
        )
    }

    fn turned(pose: LatticePose, turn: QuarterTurn) -> LatticePose {
        let (x, z) = turn.rotate(pose.x, pose.z);
        LatticePose::new(x, z, pose.y_plates, pose.turn.then(turn))
    }

    fn shifted(pose: LatticePose, studs: [i32; 2], plates: i32) -> LatticePose {
        LatticePose::new(
            pose.x + studs[0] * 20,
            pose.z + studs[1] * 20,
            pose.y_plates + plates,
            pose.turn,
        )
    }

    fn signature(finder: &StudLatticeFinder, pose: LatticePose) -> (u32, Vec<(u32, u32, u8, u32)>) {
        let mut probes = Probes::default();
        let count = finder.count(HELD, pose, &mut probes).unwrap_or(u32::MAX);
        let mut mates = Vec::new();
        finder.mates(HELD, pose, &mut mates, &mut probes).unwrap();
        let mut rows: Vec<_> = mates
            .iter()
            .map(|mate| {
                (
                    mate.connector,
                    mate.partner_class,
                    mate.provenance,
                    mate.partner.0,
                )
            })
            .collect();
        rows.sort_unstable();
        (count, rows)
    }

    fn world(
        seed: u64,
        map: impl Fn(LatticePose) -> LatticePose,
    ) -> (StudLatticeFinder, Vec<LatticePose>) {
        let mut random = Seeded(seed);
        let mut finder = finder();
        let placements = 1 + random.next(5);
        for placement in 0..placements {
            finder
                .insert(
                    PlacementId(placement as u32),
                    PLATE_PART,
                    map(random_pose(&mut random)),
                )
                .unwrap();
        }
        let held = (0..12).map(|_| map(random_pose(&mut random))).collect();
        (finder, held)
    }

    #[test]
    fn a_stamp_refused_partway_leaves_none_of_its_part_behind() {
        let mut finder = StudLatticeFinder::new(1);
        finder.set_classes(classes());
        let half = STUD_SIXTEENTHS / 2;
        let load = |finder: &mut StudLatticeFinder, part, connectors: &StudConnectors, classes| {
            finder
                .load(
                    part,
                    &StudFacts {
                        connectors,
                        classes,
                        transient: false,
                    },
                )
                .unwrap();
        };
        let mut filler = StudConnectors::with_capacity(1);
        filler.push([half, 0, half], Some(Axis::NegY), 0);
        let mut refused = StudConnectors::with_capacity(2);
        refused.push(
            [half + STUD_SIXTEENTHS, PLATE_SIXTEENTHS, half],
            Some(Axis::PosY),
            0,
        );
        refused.push([half, 0, half], Some(Axis::NegY), 0);
        let mut held = StudConnectors::with_capacity(1);
        held.push([half + STUD_SIXTEENTHS, 0, half], Some(Axis::NegY), 0);
        load(&mut finder, PLATE_PART, &filler, &[SOCKET]);
        load(&mut finder, PartKey(3), &refused, &[STUD, SOCKET]);
        load(&mut finder, HELD, &held, &[SOCKET]);
        let at = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        for owner in 0..255 {
            finder.insert(PlacementId(owner), PLATE_PART, at).unwrap();
        }
        assert!(finder.insert(PlacementId(999), PartKey(3), at).is_err());
        let mut mates = Vec::new();
        finder
            .mates(
                HELD,
                LatticePose::new(0, 0, 1, QuarterTurn::R0),
                &mut mates,
                &mut Probes::default(),
            )
            .unwrap();
        assert!(mates.is_empty());
    }

    #[test]
    fn counts_transient_parts_from_one_reused_slot_and_keeps_phases_only_for_the_held_part() {
        let mut finder = finder();
        finder
            .insert(
                PlacementId(1),
                PLATE_PART,
                LatticePose::new(0, 0, 0, QuarterTurn::R0),
            )
            .unwrap();
        let on_top = LatticePose::new(0, 0, 1, QuarterTurn::R0);
        let expected = finder.count(HELD, on_top, &mut Probes::default()).unwrap();
        assert!(expected > 0);
        let (connectors, classes) = plate(2, 3, 1);
        let subsets = 20_000;
        for k in 0..subsets {
            let subset = PartKey(1_000 + k);
            let facts = StudFacts {
                connectors: &connectors,
                classes: &classes,
                transient: true,
            };
            finder.load(subset, &facts).unwrap();
            assert_eq!(
                finder.count(subset, on_top, &mut Probes::default()),
                Ok(expected)
            );
        }
        let cache = finder.phases.borrow();
        assert!(cache.get(PLATE_PART).is_none() && cache.get(HELD).is_some());
        assert!((0..subsets).all(|k| cache.get(PartKey(1_000 + k)).is_none()));
        drop(cache);
        assert_eq!(finder.parts.len(), 3);
        let last = PartKey(1_000 + subsets - 1);
        assert!(finder
            .transient_phases
            .borrow()
            .as_ref()
            .is_some_and(|(part, _)| *part == last));
    }

    #[test]
    fn weighs_a_parts_phases_once_per_connector_as_the_typescript_model_cache_counts_a_model() {
        let (connectors, classes) = plate(4, 4, 0);
        let phases = StudPhases::build(&connectors, &classes);
        assert_eq!((connectors.len(), phases.connectors()), (32, 32));
    }

    #[test]
    fn refuses_poses_past_the_reach_of_its_sixteenths_instead_of_wrapping_them() {
        let mut lattice = finder();
        let past = 134_217_740;
        let far = LatticePose::new(past, 0, 0, QuarterTurn::R0);
        assert_eq!(
            lattice.insert(PlacementId(1), PLATE_PART, far),
            Err(StudLatticeError::PoseOutOfReach(far))
        );
        let far_above = LatticePose::new(past, 0, 1, QuarterTurn::R0);
        assert_eq!(
            lattice.count(HELD, far_above, &mut Probes::default()),
            Err(StudLatticeError::PoseOutOfReach(far_above))
        );
        assert_eq!(
            lattice.mates(HELD, far_above, &mut Vec::new(), &mut Probes::default()),
            Err(StudLatticeError::PoseOutOfReach(far_above))
        );
        let window = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        assert_eq!(
            lattice.propose_levels(
                HELD,
                window,
                4,
                i32::MAX,
                &mut Vec::new(),
                &mut Probes::default()
            ),
            Err(StudLatticeError::PoseOutOfReach(window))
        );
        let reach_ldu = crate::units::REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU;
        let edge = reach_ldu - reach_ldu % crate::units::STUD_LDU;
        let mut at_origin = finder();
        at_origin
            .insert(PlacementId(1), PLATE_PART, window)
            .unwrap();
        lattice
            .insert(
                PlacementId(1),
                PLATE_PART,
                LatticePose::new(edge, 0, 0, QuarterTurn::R0),
            )
            .unwrap();
        let near = signature(&at_origin, LatticePose::new(0, 0, 1, QuarterTurn::R0));
        assert!(near.0 > 0);
        assert_eq!(
            signature(&lattice, LatticePose::new(edge, 0, 1, QuarterTurn::R0)),
            near
        );
    }

    #[test]
    fn counts_one_engagement_per_mate_row_with_each_row_naming_the_placement_that_stamped_its_cell()
    {
        for seed in 0..200 {
            let mut random = Seeded(seed);
            let mut finder = finder();
            let base = random_pose(&mut random);
            finder.insert(PlacementId(7), PLATE_PART, base).unwrap();
            for _ in 0..12 {
                let pose = random_pose(&mut random);
                let (count, rows) = signature(&finder, pose);
                assert_eq!(count as usize, rows.len(), "seed {seed} at {pose:?}");
                assert!(
                    rows.iter().all(|row| row.3 == 7 && row.2 == 0),
                    "seed {seed}"
                );
            }
        }
    }

    #[test]
    fn answers_the_same_whichever_quarter_turn_the_whole_world_is_turned_by() {
        let mut engaged = 0;
        for seed in 0..100 {
            let (finder, held) = world(seed, |pose| pose);
            for turn in QuarterTurn::ALL {
                let (turned_finder, turned_held) = world(seed, |pose| turned(pose, turn));
                for (pose, turned_pose) in held.iter().zip(&turned_held) {
                    let signed = signature(&finder, *pose);
                    engaged += usize::from(signed.0 > 0);
                    assert_eq!(
                        signed,
                        signature(&turned_finder, *turned_pose),
                        "seed {seed}"
                    );
                }
            }
        }
        assert!(
            engaged > 400,
            "only {engaged} of 4800 held poses engaged anything"
        );
    }

    #[test]
    fn answers_the_same_after_moving_the_whole_world_by_whole_studs_and_plates() {
        for seed in 0..100 {
            let (finder, held) = world(seed, |pose| pose);
            let (moved, moved_held) = world(seed, |pose| shifted(pose, [7, -3], 2));
            for (pose, moved_pose) in held.iter().zip(&moved_held) {
                assert_eq!(
                    signature(&finder, *pose),
                    signature(&moved, *moved_pose),
                    "seed {seed}"
                );
            }
        }
    }

    #[test]
    fn names_every_owner_of_a_stacked_cell_newest_first_and_forgets_them_as_they_go() {
        let mut finder = finder();
        let base = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        for owner in [3, 5, 9] {
            finder.insert(PlacementId(owner), PLATE_PART, base).unwrap();
        }
        let on_top = LatticePose::new(0, 0, 1, QuarterTurn::R0);
        let owners = |finder: &StudLatticeFinder| {
            let mut mates = Vec::new();
            finder
                .mates(HELD, on_top, &mut mates, &mut Probes::default())
                .unwrap();
            mates
                .iter()
                .filter(|mate| mate.connector == 1)
                .map(|mate| mate.partner.0)
                .collect::<Vec<_>>()
        };
        assert_eq!(owners(&finder), [9, 5, 3]);
        finder.remove(PlacementId(5), PLATE_PART, base).unwrap();
        assert_eq!(owners(&finder), [9, 3]);
        finder.remove(PlacementId(9), PLATE_PART, base).unwrap();
        assert_eq!(owners(&finder), [3]);
        assert_eq!(
            finder.remove(PlacementId(9), PLATE_PART, base),
            Err(StudLatticeError::UnknownPlacement(PlacementId(9)))
        );
        assert_eq!(
            finder.remove(PlacementId(3), PLATE_PART, on_top),
            Err(StudLatticeError::PlacedElsewhere(PlacementId(3)))
        );
        assert_eq!(owners(&finder), [3]);
        finder.remove(PlacementId(3), PLATE_PART, base).unwrap();
        assert_eq!(signature(&finder, on_top), (0, Vec::new()));
    }

    #[test]
    fn a_part_carried_far_and_high_keeps_no_more_planes_than_placing_it_takes() {
        let mut finder = finder();
        let mut at = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        finder.insert(PlacementId(1), PLATE_PART, at).unwrap();
        let planes = finder.planes.len();
        for _ in 0..500 {
            finder.remove(PlacementId(1), PLATE_PART, at).unwrap();
            at = shifted(at, [70, 130], 1);
            finder.insert(PlacementId(1), PLATE_PART, at).unwrap();
        }
        assert_eq!(finder.planes.len(), planes);
        assert_eq!(finder.buckets.iter().map(Vec::len).sum::<usize>(), planes);
    }
}
