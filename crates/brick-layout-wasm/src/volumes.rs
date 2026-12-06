use std::rc::Rc;

use brick_layout::volume::{
    CellParts, Exemptions, Ignore, LocalVolumes, OverlapHit, PartVisit, PosedCells, VolumeError,
    VolumePose, VolumeWorld, ZoneCover, NO_OVERLAP,
};

use crate::lattice::{BAD_POSE, BAD_STAGING};
use crate::state::State;

pub const UNKNOWN_VOLUMES_WORLD: i32 = -60;
pub const UNKNOWN_VOLUMES: i32 = -61;
pub const VOLUMES_NOT_INDEXED: i32 = -62;
pub const VOLUMES_OUTSIDE_FOOTPRINT: i32 = -63;
pub const VOLUMES_SHAPE_CHANGED: i32 = -64;
pub const VOLUMES_MISSING_FROM_BUCKET: i32 = -65;
pub const VOLUMES_BAD_PARTS: i32 = -66;

const CELL_WORDS: usize = 5;
const ZONE_WORDS: usize = 5;
const PAIR_WORDS: usize = 20;
const FOOTPRINT_WORDS: usize = 5;
const NO_MOVING: i32 = i32::MIN;
const UNWRITTEN: i32 = i32::MIN;

#[derive(Default)]
pub struct VolumeWorlds {
    worlds: Vec<Option<VolumeWorld>>,
    exemptions: Exemptions,
    held: PosedCells,
    held_as: Option<(u32, u64, VolumePose)>,
    owners: Vec<i32>,
}

pub struct Held {
    pub key: u64,
    pub pose: VolumePose,
}

pub fn volume_pose(x: i32, z: i32, y_plates: i32, rot: u32) -> Option<VolumePose> {
    let rot = u8::try_from(rot).ok().filter(|&rot| rot < 4)?;
    Some(VolumePose {
        x,
        z,
        y_plates,
        rot,
    })
}

fn report(out: &mut Vec<u32>, error: VolumeError) -> i32 {
    out.clear();
    match error {
        VolumeError::UnknownVolumes(key) => {
            out.extend_from_slice(&[key as u32, (key >> 32) as u32]);
            UNKNOWN_VOLUMES
        }
        VolumeError::NotIndexed(row) => {
            out.push(row);
            VOLUMES_NOT_INDEXED
        }
        VolumeError::OutsideFootprint { cell_x, cell_z } => {
            out.extend_from_slice(&[cell_x as u32, cell_z as u32]);
            VOLUMES_OUTSIDE_FOOTPRINT
        }
        VolumeError::ShapeChanged => VOLUMES_SHAPE_CHANGED,
        VolumeError::MissingFromBucket { row } => {
            out.push(row);
            VOLUMES_MISSING_FROM_BUCKET
        }
        VolumeError::BadParts => VOLUMES_BAD_PARTS,
    }
}

fn push_hit(out: &mut Vec<u32>, hit: &OverlapHit) {
    out.extend(
        [
            hit.owner,
            hit.instance,
            hit.bottom_sixteenths,
            hit.top_sixteenths,
            hit.cell_x,
            hit.cell_z,
            hit.candidate_instance,
            hit.candidate_bottom_sixteenths,
            hit.candidate_top_sixteenths,
        ]
        .map(|value| value as u32),
    );
}

pub struct LoadVolumes {
    pub key: u64,
    pub cells: usize,
    pub groups: usize,
    pub entries: usize,
    pub turn: u8,
    pub sixteenths_up: i32,
}

fn volumes_of(words: &[u32], load: &LoadVolumes) -> Option<LocalVolumes> {
    let cell_words = load.cells.checked_mul(CELL_WORDS)?;
    let needed = cell_words
        .checked_add(load.groups)?
        .checked_add(1)?
        .checked_add(load.entries.checked_mul(7)?)?;
    let words = words.get(..needed)?;
    let (cells, rest) = words.split_at(cell_words);
    let (start, rest) = rest.split_at(load.groups + 1);
    let (instance, rest) = rest.split_at(load.entries);
    let (cell_box, height_box) = rest.split_at(load.entries * 4);
    let mut local = LocalVolumes {
        cell_x: Vec::with_capacity(load.cells),
        cell_z: Vec::with_capacity(load.cells),
        bottom_ldu: Vec::with_capacity(load.cells),
        top_ldu: Vec::with_capacity(load.cells),
        parts_at: Vec::with_capacity(load.cells),
        parts: Rc::new(CellParts {
            start: start.to_vec(),
            instance: instance.iter().map(|&word| word as i32).collect(),
            cell_box: cell_box
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| b.map(|word| word as i32))
                .collect(),
            height_box: height_box
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| b.map(|word| word as i32))
                .collect(),
        }),
        turn: load.turn,
        sixteenths_up: load.sixteenths_up,
    };
    for &[x, z, bottom, top, parts_at] in cells.as_chunks::<CELL_WORDS>().0 {
        local.cell_x.push(x as i32);
        local.cell_z.push(z as i32);
        local.bottom_ldu.push(bottom as i32);
        local.top_ldu.push(top as i32);
        local.parts_at.push(parts_at as i32);
    }
    Some(local)
}

impl State {
    fn volume_world(&mut self, handle: u32) -> Option<&mut VolumeWorld> {
        self.volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }

    pub fn volumes_new(&mut self) -> i32 {
        let worlds = &mut self.volumes.worlds;
        let world = Some(VolumeWorld::default());
        match worlds.iter().position(Option::is_none) {
            Some(free) => {
                worlds[free] = world;
                free as i32
            }
            None => {
                worlds.push(world);
                (worlds.len() - 1) as i32
            }
        }
    }

    pub fn volumes_drop(&mut self, handle: u32) {
        self.volumes.held_as = None;
        if let Some(slot) = self.volumes.worlds.get_mut(handle as usize) {
            *slot = None;
        }
    }

    pub fn volumes_load(&mut self, handle: u32, load: LoadVolumes) -> i32 {
        let Some(local) = volumes_of(&self.words, &load) else {
            return BAD_STAGING;
        };
        let key = load.key;
        self.volumes.held_as = None;
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        match world.load(key, local) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_unload(&mut self, handle: u32, key: u64) -> i32 {
        self.volumes.held_as = None;
        match self.volume_world(handle) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.unload(key);
                0
            }
        }
    }

    pub fn volumes_add(&mut self, handle: u32, owner: i32, held: Option<Held>) -> i32 {
        let Some(Held { key, pose }) = held else {
            return BAD_POSE;
        };
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        match world.add(owner, key, pose) {
            Ok(row) => row as i32,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_remove(&mut self, handle: u32, owner: i32) -> i32 {
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        match world.remove(owner) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_clear(&mut self, handle: u32) -> i32 {
        match self.volume_world(handle) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.clear();
                0
            }
        }
    }

    pub fn volumes_exemptions(&mut self, withheld: usize, zones: usize) -> i32 {
        let Some(words) = zones
            .checked_mul(ZONE_WORDS)
            .and_then(|zone_words| zone_words.checked_add(withheld))
            .and_then(|needed| self.words.get(..needed))
        else {
            return BAD_STAGING;
        };
        let (owners, covers) = words.split_at(withheld);
        let exemptions = &mut self.volumes.exemptions;
        exemptions.withheld = owners.iter().map(|&word| word as i32).collect();
        exemptions.zones = covers
            .as_chunks::<ZONE_WORDS>()
            .0
            .iter()
            .map(|&[owner, x0, z0, x1, z1]| ZoneCover {
                owner: owner as i32,
                cell_x0: x0 as i32,
                cell_z0: z0 as i32,
                cell_x1: x1 as i32,
                cell_z1: z1 as i32,
            })
            .collect();
        0
    }

    fn pose_held(&mut self, handle: u32, held: &Held) -> Result<(), i32> {
        let as_now = Some((handle, held.key, held.pose));
        if self.volumes.held_as == as_now {
            return Ok(());
        }
        self.volumes.held_as = None;
        let VolumeWorlds {
            worlds,
            held: cells,
            ..
        } = &mut self.volumes;
        let world = worlds
            .get(handle as usize)
            .and_then(Option::as_ref)
            .ok_or(UNKNOWN_VOLUMES_WORLD)?;
        let local = world
            .volumes(held.key)
            .ok_or_else(|| report(&mut self.out, VolumeError::UnknownVolumes(held.key)))?;
        cells.place(local, held.pose);
        self.volumes.held_as = as_now;
        Ok(())
    }

    pub fn volumes_first_overlap(
        &mut self,
        handle: u32,
        held: Option<Held>,
        moving: i32,
        hint: i32,
        cells: usize,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let Some(hints) = self.words.get(..cells).map(<[u32]>::to_vec) else {
            return BAD_STAGING;
        };
        if let Err(code) = self.pose_held(handle, &held) {
            return code;
        }
        let VolumeWorlds {
            worlds,
            exemptions,
            held: posed,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        exemptions.moving = (moving != NO_MOVING).then_some(moving);
        exemptions.deferred.clear();
        let mut hit = OverlapHit {
            instance: UNWRITTEN,
            ..OverlapHit::default()
        };
        let found = {
            let mut ignore = Ignore::Exempt(exemptions);
            if cells == 0 {
                world
                    .index
                    .first_overlap_from(posed, &mut ignore, &mut hit, hint)
            } else {
                hints
                    .iter()
                    .map(|&cell| cell as i32)
                    .find(|&cell| {
                        if cell < 0 || (cell as usize) >= posed.count() {
                            return false;
                        }
                        let Ignore::Exempt(exemptions) = &mut ignore else {
                            return false;
                        };
                        let before = exemptions.deferred.len();
                        let found =
                            world
                                .index
                                .overlaps_at(posed, cell as usize, &mut ignore, &mut hit);
                        if let Ignore::Exempt(exemptions) = &mut ignore {
                            for d in &mut exemptions.deferred[before..] {
                                d.held_cell = 0;
                            }
                        }
                        found
                    })
                    .unwrap_or(NO_OVERLAP)
            }
        };
        self.out.clear();
        push_hit(&mut self.out, &hit);
        self.out.push(u32::from(hit.instance != UNWRITTEN));
        self.out.push(exemptions.deferred.len() as u32);
        for d in &exemptions.deferred {
            self.out
                .extend([d.owner, d.cell_x, d.cell_z, d.held_cell].map(|value| value as u32));
        }
        found
    }

    pub fn volumes_resting_on(&mut self, handle: u32, held: Option<Held>, moving: i32) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        if let Err(code) = self.pose_held(handle, &held) {
            return code;
        }
        let VolumeWorlds {
            worlds,
            held: posed,
            owners,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        owners.clear();
        let mut passed: Vec<i32> = Vec::new();
        if moving != NO_MOVING {
            passed.push(moving);
        }
        let mut contact = OverlapHit::default();
        for c in 0..posed.count() {
            if posed.top_ldu[c] <= posed.bottom_ldu[c] {
                continue;
            }
            let (x, z) = (posed.cell_x[c], posed.cell_z[c]);
            while world
                .index
                .first_contact_below(x, z, posed, c, &passed, &mut contact)
            {
                owners.push(contact.owner);
                passed.push(contact.owner);
            }
        }
        self.out.clear();
        self.out.extend(owners.iter().map(|&owner| owner as u32));
        owners.len() as i32
    }

    pub fn volumes_standing_cell(
        &mut self,
        handle: u32,
        held: Option<Held>,
        standing: i32,
        table_ldu: i32,
        from: usize,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        if let Err(code) = self.pose_held(handle, &held) {
            return code;
        }
        let VolumeWorlds {
            worlds,
            held: posed,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut slab = PosedCells::default();
        let mut hit = OverlapHit::default();
        for c in from..posed.count() {
            let bottom = posed.bottom_ldu[c];
            if bottom > table_ldu || posed.top_ldu[c] <= bottom {
                continue;
            }
            let (x, z) = (posed.cell_x[c], posed.cell_z[c]);
            slab.slab_under(x, z, bottom);
            let mut ignore = Ignore::Owner(standing);
            if !world
                .index
                .first_overlap(x, z, &slab, 0, &mut ignore, &mut hit)
            {
                return c as i32;
            }
        }
        NO_OVERLAP
    }

    pub fn volumes_pairs(
        &mut self,
        handle: u32,
        held: Option<Held>,
        cell: [i32; 2],
        held_cell: i32,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        if let Err(code) = self.pose_held(handle, &held) {
            return code;
        }
        let VolumeWorlds {
            worlds,
            held: posed,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        if held_cell < 0 || held_cell as usize >= posed.count() {
            return BAD_STAGING;
        }
        let out = &mut self.out;
        out.clear();
        let mut pairs: usize = 0;
        world
            .index
            .pairs_at(cell[0], cell[1], posed, held_cell as usize, |pair| {
                pairs += 1;
                out.extend(
                    [
                        pair.owner,
                        pair.held_instance,
                        pair.placed_instance,
                        pair.held_box[0],
                        pair.held_box[1],
                        pair.held_box[2],
                        pair.held_box[3],
                        pair.placed_box[0],
                        pair.placed_box[1],
                        pair.placed_box[2],
                        pair.placed_box[3],
                        pair.bottom_sixteenths,
                        pair.top_sixteenths,
                    ]
                    .map(|value| value as u32),
                );
                let hit = pair.hit;
                out.extend(
                    [
                        hit.instance,
                        hit.bottom_sixteenths,
                        hit.top_sixteenths,
                        hit.candidate_instance,
                        hit.candidate_bottom_sixteenths,
                        hit.candidate_top_sixteenths,
                        0,
                    ]
                    .map(|value| value as u32),
                );
                false
            });
        (out.len() / PAIR_WORDS).min(pairs) as i32
    }

    pub fn volumes_overlapping_parts(
        &mut self,
        handle: u32,
        held: Option<Held>,
        cell: [i32; 2],
        held_cell: i32,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        if let Err(code) = self.pose_held(handle, &held) {
            return code;
        }
        let VolumeWorlds {
            worlds,
            held: posed,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        if held_cell < 0 || held_cell as usize >= posed.count() {
            return BAD_STAGING;
        }
        let out = &mut self.out;
        out.clear();
        let mut row_at = 0;
        world
            .index
            .overlapping_parts(cell[0], cell[1], posed, held_cell as usize, |visit| {
                write_part_visit(out, &mut row_at, visit)
            });
        out.len() as i32
    }

    pub fn volumes_placed_parts(&mut self, handle: u32, cell: [i32; 2]) -> i32 {
        let Some(world) = self
            .volumes
            .worlds
            .get(handle as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let out = &mut self.out;
        out.clear();
        let mut row_at = 0;
        world.index.placed_parts_at(cell[0], cell[1], |visit| {
            write_part_visit(out, &mut row_at, visit)
        });
        out.len() as i32
    }

    pub fn volumes_footprints_meeting(&mut self, handle: u32, window: [i32; 4]) -> i32 {
        let Some(world) = self
            .volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let out = &mut self.out;
        out.clear();
        world.index.footprints_meeting(
            window[0],
            window[1],
            window[2],
            window[3],
            |owner, rect| {
                out.extend([owner, rect[0], rect[1], rect[2], rect[3]].map(|value| value as u32));
            },
        );
        (out.len() / FOOTPRINT_WORDS) as i32
    }
}

fn write_part_visit(out: &mut Vec<u32>, row_at: &mut usize, visit: PartVisit) {
    match visit {
        PartVisit::Row(owner) => {
            out.push(owner as u32);
            *row_at = out.len();
            out.push(0);
        }
        PartVisit::Pair(held_instance, placed_instance) => {
            out[*row_at] += 1;
            out.push(held_instance as u32);
            out.push(placed_instance as u32);
        }
        PartVisit::Part(placed_instance) => {
            out[*row_at] += 1;
            out.push(placed_instance as u32);
        }
    }
}
