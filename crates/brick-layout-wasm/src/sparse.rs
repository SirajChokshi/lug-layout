use brick_layout::sparse::{
    MateRow, PartnerFilter, SparseConnector, SparseError, SparseFinder, SparsePose, SparseWindow,
    WalkProgress,
};
use brick_layout::stud_lattice::MateClasses;
use brick_layout::PartKey;

use crate::lattice::{BAD_POSE, BAD_STAGING};
use crate::mate::{add_shapes, classes_of, partner};
use crate::state::{part_key, State};

pub const UNKNOWN_SPARSE: i32 = -50;
pub const SPARSE_UNKNOWN_PART: i32 = -51;
pub const SPARSE_BAD_AXIS: i32 = -52;
pub const SPARSE_BAD_INSTANCE: i32 = -53;
pub const SPARSE_NOTHING_TO_REMOVE: i32 = -54;
pub const SPARSE_MOVED_WHILE_PAUSED: i32 = -55;
pub const SPARSE_BAD_INSTANCE_START: i32 = -56;

const CONNECTOR_WORDS: usize = 8;
const ROW_WORDS: usize = 15;
const PROGRESS_WORDS: usize = 5;
const NO_BUDGET: i32 = -57;

struct Slot {
    finder: SparseFinder,
    classes: MateClasses,
}

#[derive(Default)]
pub struct Sparse {
    finders: Vec<Option<Slot>>,
    rows: Vec<MateRow>,
    poses: Vec<[i32; 4]>,
}

impl Sparse {
    fn slot_mut(&mut self, handle: u32) -> Option<&mut Slot> {
        self.finders
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }

    fn finder_mut(&mut self, handle: u32) -> Option<&mut SparseFinder> {
        self.slot_mut(handle).map(|slot| &mut slot.finder)
    }
}

pub fn sparse_pose(x: i32, z: i32, y_plates: i32, rot: u32) -> Option<SparsePose> {
    let rot = u8::try_from(rot).ok().filter(|&rot| rot < 4)?;
    Some(SparsePose {
        x,
        z,
        y_plates,
        rot,
    })
}

fn report(out: &mut Vec<u32>, error: SparseError) -> i32 {
    out.clear();
    match error {
        SparseError::UnknownPart(part) => {
            out.extend_from_slice(&[part.0 as u32, (part.0 >> 32) as u32]);
            SPARSE_UNKNOWN_PART
        }
        SparseError::BadAxis(axis) => {
            out.push(axis);
            SPARSE_BAD_AXIS
        }
        SparseError::BadInstance(instance) => {
            out.push(instance);
            SPARSE_BAD_INSTANCE
        }
        SparseError::NothingToRemove(at) => {
            out.extend(at.iter().map(|&value| value as u32));
            SPARSE_NOTHING_TO_REMOVE
        }
        SparseError::MovedWhilePaused => SPARSE_MOVED_WHILE_PAUSED,
        SparseError::BadInstanceStart(at) => {
            out.push(at);
            SPARSE_BAD_INSTANCE_START
        }
    }
}

fn staged_connectors(words: &[u32]) -> &[[u32; CONNECTOR_WORDS]] {
    words.as_chunks::<CONNECTOR_WORDS>().0
}

fn connectors_of(words: &[u32], classes: &[u32]) -> Vec<SparseConnector> {
    staged_connectors(words)
        .iter()
        .zip(classes)
        .map(
            |(&[x, y, z, axis, _, provenance, instance, shape], &class)| SparseConnector {
                origin: [x as i32, y as i32, z as i32],
                axis: u8::try_from(axis).unwrap_or(u8::MAX),
                class,
                source: (provenance & 0xff) as u8,
                status: (provenance >> 8) as u8,
                instance: instance as i32,
                shape: shape as u16,
            },
        )
        .collect()
}

pub struct Load {
    pub part: PartKey,
    pub count: usize,
    pub instances: usize,
    pub transient: bool,
}

pub struct Propose {
    pub part: PartKey,
    pub window: SparseWindow,
    pub lattice_only: bool,
    pub budget: i32,
}

impl State {
    pub fn sparse_new(&mut self) -> i32 {
        let finders = &mut self.sparse.finders;
        let finder = Some(Slot {
            finder: SparseFinder::new(),
            classes: MateClasses::default(),
        });
        match finders.iter().position(Option::is_none) {
            Some(free) => {
                finders[free] = finder;
                free as i32
            }
            None => {
                finders.push(finder);
                (finders.len() - 1) as i32
            }
        }
    }

    pub fn sparse_drop(&mut self, handle: u32) {
        if let Some(slot) = self.sparse.finders.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn sparse_shapes(&mut self, handle: u32, first: u32, count: usize) -> i32 {
        let Some(words) = self.words.get(..count) else {
            return BAD_STAGING;
        };
        match self.sparse.slot_mut(handle) {
            None => UNKNOWN_SPARSE,
            Some(slot) => add_shapes(&mut slot.classes, first, words, &mut self.out),
        }
    }

    pub fn sparse_reach(&self, handle: u32) -> i32 {
        self.sparse
            .finders
            .get(handle as usize)
            .and_then(Option::as_ref)
            .map_or(UNKNOWN_SPARSE, |slot| slot.classes.reach())
    }

    pub fn sparse_load(&mut self, handle: u32, load: Load) -> i32 {
        let Some(connector_words) = load.count.checked_mul(CONNECTOR_WORDS) else {
            return BAD_STAGING;
        };
        let Some(words) = connector_words
            .checked_add(load.instances)
            .and_then(|end| end.checked_add(1))
            .and_then(|end| self.words.get(..end))
        else {
            return BAD_STAGING;
        };
        let staged = &words[..connector_words];
        let Some(slot) = self.sparse.slot_mut(handle) else {
            return UNKNOWN_SPARSE;
        };
        let faces = staged_connectors(staged)
            .iter()
            .map(|&[_, _, _, _, gender, _, _, shape]| (shape, gender));
        let classes = match classes_of(&mut slot.classes, faces, &mut self.out) {
            Ok(classes) => classes,
            Err(code) => return code,
        };
        if let Some(table) = slot.classes.refresh() {
            slot.finder.set_classes(table);
        }
        let connectors = connectors_of(staged, &classes);
        let instance_start = words[connector_words..].to_vec();
        match slot
            .finder
            .load(load.part, connectors, instance_start, load.transient)
        {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn sparse_unload(&mut self, handle: u32, part: PartKey) -> i32 {
        match self.sparse.finder_mut(handle) {
            None => UNKNOWN_SPARSE,
            Some(finder) => {
                finder.unload(part);
                0
            }
        }
    }

    pub fn sparse_pin(&mut self, handle: u32, count: usize) -> i32 {
        let Some(words) = count.checked_mul(2).and_then(|end| self.words.get(..end)) else {
            return BAD_STAGING;
        };
        let parts: Vec<PartKey> = words
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[low, high]| part_key(low, high))
            .collect();
        match self.sparse.finder_mut(handle) {
            None => UNKNOWN_SPARSE,
            Some(finder) => {
                finder.pin(&parts);
                0
            }
        }
    }

    pub fn sparse_place(
        &mut self,
        handle: u32,
        part: PartKey,
        pose: Option<SparsePose>,
        owner: i32,
        insert: bool,
    ) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let Some(finder) = self.sparse.finder_mut(handle) else {
            return UNKNOWN_SPARSE;
        };
        let placed = if insert {
            finder.insert(part, pose, owner)
        } else {
            finder.remove(part, pose, owner)
        };
        match placed {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn sparse_clear(&mut self, handle: u32, changed_only: bool) -> i32 {
        match self.sparse.finder_mut(handle) {
            None => UNKNOWN_SPARSE,
            Some(finder) => {
                if changed_only {
                    finder.placed_changed();
                } else {
                    finder.clear();
                }
                0
            }
        }
    }

    pub fn sparse_count(&mut self, handle: u32, part: PartKey, pose: Option<SparsePose>) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let Some(finder) = self.sparse.finder_mut(handle) else {
            return UNKNOWN_SPARSE;
        };
        match finder.count(part, pose) {
            Ok(count) => count as i32,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn sparse_mates(&mut self, handle: u32, part: PartKey, pose: Option<SparsePose>) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let Sparse { finders, rows, .. } = &mut self.sparse;
        let Some(slot) = finders.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_SPARSE;
        };
        if let Err(error) = slot.finder.mates(part, pose, rows) {
            return report(&mut self.out, error);
        }
        self.out.clear();
        self.out.reserve(rows.len() * ROW_WORDS);
        for row in rows.iter() {
            let [_, partner_gender] = partner(&slot.classes, row.partner_class);
            self.out.extend_from_slice(&[
                row.connector,
                partner_gender,
                u32::from(row.partner_source) | u32::from(row.partner_status) << 8,
                row.partner_owner as u32,
                row.partner_instance as u32,
                u32::from(row.partner_shape),
                row.offset as u32,
                u32::from(row.axis),
                row.at[0] as u32,
                row.at[1] as u32,
                row.at[2] as u32,
                row.partner_at[0] as u32,
                row.partner_at[1] as u32,
                row.partner_at[2] as u32,
                0,
            ]);
        }
        rows.len() as i32
    }

    pub fn sparse_joins(
        &mut self,
        handle: u32,
        part: PartKey,
        pose: Option<SparsePose>,
        instance: u32,
        partner: PartnerFilter,
    ) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let Some(finder) = self.sparse.finder_mut(handle) else {
            return UNKNOWN_SPARSE;
        };
        match finder.joins_part(part, pose, instance, partner) {
            Ok(joins) => i32::from(joins),
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn sparse_propose(&mut self, handle: u32, propose: Propose) -> i32 {
        let Some(&[turn, cell, slot, resumed, revision]) = self
            .words
            .get(..PROGRESS_WORDS)
            .and_then(|words| words.as_array::<PROGRESS_WORDS>())
        else {
            return BAD_STAGING;
        };
        let mut progress = WalkProgress {
            turn,
            cell,
            slot: slot as i32,
            resumed: resumed != 0,
            revision,
        };
        let budget = (propose.budget != NO_BUDGET).then_some(i64::from(propose.budget));
        let Sparse { finders, poses, .. } = &mut self.sparse;
        let Some(finder) = finders
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
            .map(|slot| &mut slot.finder)
        else {
            return UNKNOWN_SPARSE;
        };
        let finished = match finder.propose(
            propose.part,
            propose.window,
            propose.lattice_only,
            &mut progress,
            budget,
            poses,
        ) {
            Ok(finished) => finished,
            Err(error) => return report(&mut self.out, error),
        };
        self.out.clear();
        self.out.extend_from_slice(&[
            u32::from(finished),
            progress.turn,
            progress.cell,
            progress.slot as u32,
            u32::from(progress.resumed),
            progress.revision,
        ]);
        for pose in poses.iter() {
            self.out.extend(pose.iter().map(|&value| value as u32));
        }
        poses.len() as i32
    }
}
