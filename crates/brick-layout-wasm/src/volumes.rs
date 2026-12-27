use std::rc::Rc;

#[cfg(test)]
use brick_layout::bodies::HeldBody;
use brick_layout::bodies::{Body, BodyError, BodyWorld};
#[cfg(test)]
use brick_layout::mate_zones::{Engagement, MateRow};
use brick_layout::stud_clearance::{BodyConnector, BodyConnectors, StudError, StudSolids};
use brick_layout::stud_lattice::MateClasses;
use brick_layout::surface_contact::{SharedMeshes, Surfaces, MATRIX_FLOATS, NO_MESH};
use brick_layout::technic_fit::{Feature, TechnicError, TechnicKind, TechnicSet};
use brick_layout::units::STUD_LDU;
use brick_layout::volume::{
    CellParts, Ignore, LocalVolumes, OverlapHit, PosedCells, VolumeError, VolumePose, NO_OVERLAP,
};
use brick_layout::Axis;

use crate::lattice::{BAD_POSE, BAD_STAGING};
use crate::mate::classes_of;
use crate::state::State;

pub const UNKNOWN_VOLUMES_WORLD: i32 = -60;
pub const UNKNOWN_VOLUMES: i32 = -61;
pub const VOLUMES_NOT_INDEXED: i32 = -62;
pub const VOLUMES_OUTSIDE_FOOTPRINT: i32 = -63;
pub const VOLUMES_SHAPE_CHANGED: i32 = -64;
pub const VOLUMES_MISSING_FROM_BUCKET: i32 = -65;
pub const VOLUMES_BAD_PARTS: i32 = -66;
pub const UNKNOWN_BODY: i32 = -100;
pub const UNKNOWN_ITEM: i32 = -101;
pub const BODY_PLACED_TWICE: i32 = -102;
pub const BODY_UNPLACED: i32 = -103;
pub const BAD_HELD_CELL: i32 = -104;
pub const BAD_TECHNIC: i32 = -105;
pub const BAD_STUDS: i32 = -106;

const CELL_WORDS: usize = 5;
#[cfg(test)]
const HIT_WORDS: usize = 9;
const BODY_HEADER_WORDS: usize = 8;
const BOX_WORDS: usize = 6;
const FEATURE_WORDS: usize = 6;
const CONNECTOR_WORDS: usize = 6;
#[cfg(test)]
const ROW_WORDS: usize = 6;
#[cfg(test)]
const ROW_FLOATS: usize = 5;
const NO_AXIS: u32 = u32::MAX;
#[cfg(test)]
const NOT_ENGAGED: u32 = u32::MAX;
const KIND_HOLE: u32 = 1;
const KIND_SHAFT: u32 = 2;
const NO_MOVING: i32 = i32::MIN;
#[cfg(test)]
const UNWRITTEN: i32 = i32::MIN;

#[derive(Default)]
pub struct VolumeWorlds {
    pub(crate) worlds: Vec<Option<BodyWorld>>,
    classes: Vec<MateClasses>,
    #[cfg(test)]
    rows: Vec<MateRow>,
    owners: Vec<i32>,
    passed: Vec<i32>,
    slab: PosedCells,
    units: Vec<u16>,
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

fn moving_of(moving: i32) -> Option<i32> {
    (moving != NO_MOVING).then_some(moving)
}

fn report_volumes(out: &mut Vec<u32>, error: VolumeError) -> i32 {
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

pub(crate) fn report(out: &mut Vec<u32>, error: BodyError) -> i32 {
    out.clear();
    match error {
        BodyError::Volumes(error) => report_volumes(out, error),
        BodyError::UnknownBody(key) => {
            out.extend_from_slice(&[key as u32, (key >> 32) as u32]);
            UNKNOWN_BODY
        }
        BodyError::UnknownItem(item) => {
            out.push(item);
            UNKNOWN_ITEM
        }
        BodyError::PlacedTwice(owner) => {
            out.push(owner as u32);
            BODY_PLACED_TWICE
        }
        BodyError::Unplaced(owner) => {
            out.push(owner as u32);
            BODY_UNPLACED
        }
        BodyError::BadCell(cell) => {
            out.push(cell as u32);
            BAD_HELD_CELL
        }
        BodyError::Technic(error) => {
            out.push(match error {
                TechnicError::BadItem => 0,
                TechnicError::BadFeature => 1,
                TechnicError::BadRadii => 2,
            });
            BAD_TECHNIC
        }
        BodyError::Studs(error) => {
            out.push(match error {
                StudError::BadStuds => 0,
                StudError::BadLines => 1,
            });
            BAD_STUDS
        }
    }
}

#[cfg(test)]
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

#[cfg(test)]
fn hit_of(words: &[u32; HIT_WORDS]) -> OverlapHit {
    let [owner, instance, bottom, top, cell_x, cell_z, candidate, candidate_bottom, candidate_top] =
        words.map(|word| word as i32);
    OverlapHit {
        owner,
        instance,
        bottom_sixteenths: bottom,
        top_sixteenths: top,
        cell_x,
        cell_z,
        candidate_instance: candidate,
        candidate_bottom_sixteenths: candidate_bottom,
        candidate_top_sixteenths: candidate_top,
    }
}

pub struct LoadVolumes {
    pub key: u64,
    pub cells: usize,
    pub groups: usize,
    pub entries: usize,
    pub turn: u8,
    pub sixteenths_up: i32,
}

const SURFACES_MARK: u32 = 0x5355_5246;
const SURFACE_HEADER: usize = 5;

fn surface_tail(tail: &[u32]) -> &[u32] {
    match tail.split_first() {
        Some((&SURFACES_MARK, rest)) => rest,
        _ => &[],
    }
}

fn surfaces_of(tail: &[u32]) -> Option<Rc<Surfaces>> {
    if tail.is_empty() {
        return Some(Rc::default());
    }
    let header = tail.get(..SURFACE_HEADER)?;
    let [vertex_words, index_words, mesh_words, instance_words] =
        [1, 2, 3, 4].map(|k| header[k] as usize);
    let mut taken = Taken {
        words: tail.get(SURFACE_HEADER..)?,
    };
    let floats = |words: &[u32]| {
        words
            .iter()
            .map(|&w| f32::from_bits(w))
            .collect::<Vec<f32>>()
    };
    let vertices = floats(taken.take(vertex_words)?);
    let indices = taken.take(index_words)?.to_vec();
    let meshes = taken.take(mesh_words)?.to_vec();
    let instance_mesh = taken.take(instance_words)?.to_vec();
    let matrix_words = instance_mesh
        .iter()
        .filter(|&&mesh| mesh != NO_MESH)
        .count()
        .checked_mul(MATRIX_FLOATS)?;
    let instance_matrix = floats(taken.take(matrix_words)?);
    Surfaces::shared(SharedMeshes {
        vertices,
        indices,
        meshes,
        instance_mesh,
        instance_matrix,
    })
    .map(Rc::new)
}

fn payload_words(load: &LoadVolumes) -> Option<usize> {
    load.cells
        .checked_mul(CELL_WORDS)?
        .checked_add(load.groups)?
        .checked_add(1)?
        .checked_add(load.entries.checked_mul(7)?)
}

fn volumes_of(words: &[u32], load: &LoadVolumes) -> Option<LocalVolumes> {
    let cell_words = load.cells.checked_mul(CELL_WORDS)?;
    let needed = payload_words(load)?;
    let tail = surface_tail(words.get(needed..)?);
    let surfaces = surfaces_of(tail)?;
    let width = if surfaces.is_empty() {
        0
    } else {
        tail.first().copied().unwrap_or(0) as i32
    };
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
            surfaces,
            owners: Rc::from([]),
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
    if width > 0 && !local.parts_at.is_empty() {
        let group = local.parts_at[0];
        let (i, j) = (group.rem_euclid(width), group.div_euclid(width));
        let (cos, sin) = match local.turn % 4 {
            0 => (1, 0),
            1 => (0, 1),
            2 => (-1, 0),
            _ => (0, -1),
        };
        let half = STUD_LDU / 2;
        let cx = cos * (i * STUD_LDU + half) + sin * (j * STUD_LDU + half);
        let cz = -sin * (i * STUD_LDU + half) + cos * (j * STUD_LDU + half);
        let dx = local.cell_x[0] - cx.div_euclid(STUD_LDU);
        let dz = local.cell_z[0] - cz.div_euclid(STUD_LDU);
        let origin_x = (cos * dx - sin * dz) * STUD_LDU;
        let origin_z = (sin * dx + cos * dz) * STUD_LDU;
        local.parts = Rc::new(CellParts {
            surfaces: Rc::new(
                local
                    .parts
                    .surfaces
                    .shifted(f64::from(origin_x), f64::from(origin_z)),
            ),
            owners: Rc::clone(&local.parts.owners),
            start: local.parts.start.clone(),
            instance: local.parts.instance.clone(),
            cell_box: local.parts.cell_box.clone(),
            height_box: local.parts.height_box.clone(),
        });
    }
    Some(local)
}

struct Taken<'a> {
    words: &'a [u32],
}

impl<'a> Taken<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u32]> {
        if count > self.words.len() {
            return None;
        }
        let (taken, rest) = self.words.split_at(count);
        self.words = rest;
        Some(taken)
    }

    fn boxes(&mut self, count: usize) -> Option<Vec<[i32; BOX_WORDS]>> {
        Some(
            self.take(count.checked_mul(BOX_WORDS)?)?
                .as_chunks::<BOX_WORDS>()
                .0
                .iter()
                .map(|b| b.map(|word| word as i32))
                .collect(),
        )
    }
}

fn axis_of(word: u32) -> Option<Option<Axis>> {
    if word == NO_AXIS {
        return Some(None);
    }
    u8::try_from(word).ok().and_then(Axis::from_code).map(Some)
}

type StagedConnector = [u32; CONNECTOR_WORDS];

fn body_of(words: &[u32], volumes: u64) -> Option<(Body, Vec<StagedConnector>)> {
    let mut taken = Taken { words };
    let [instances, items, features, radii, technic_instances, studs, lines, connectors] = taken
        .take(BODY_HEADER_WORDS)?
        .as_chunks::<BODY_HEADER_WORDS>()
        .0[0]
        .map(|word| word as usize);
    let boxes = taken.boxes(instances)?;
    let item_of_instance = taken
        .take(technic_instances)?
        .iter()
        .map(|&word| word as i32)
        .collect();
    let kind = taken
        .take(items)?
        .iter()
        .map(|&word| match word {
            KIND_HOLE => Some(TechnicKind::Hole),
            KIND_SHAFT => Some(TechnicKind::Shaft),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    let technic_boxes = taken.boxes(items)?;
    let feature_start = taken.take(items.checked_add(1)?)?.to_vec();
    let features = taken
        .take(features.checked_mul(FEATURE_WORDS)?)?
        .as_chunks::<FEATURE_WORDS>()
        .0
        .iter()
        .map(|&[axis, at_u, at_v, from, bins, radius_start]| {
            Some(Feature {
                axis: u8::try_from(axis).ok()?,
                at_u: at_u as i32,
                at_v: at_v as i32,
                from: from as i32,
                bins,
                radius_start,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let radii = taken.take(radii)?.iter().map(|&word| word as i32).collect();
    let instance = taken.take(studs)?.iter().map(|&word| word as i32).collect();
    let solid = taken.boxes(studs)?;
    let axis = taken
        .take(studs)?
        .iter()
        .map(|&word| axis_of(word))
        .collect::<Option<Vec<_>>>()?;
    let line_start = taken.take(studs.checked_add(1)?)?.to_vec();
    let line_connector = taken.take(lines)?.to_vec();
    let connectors = taken
        .take(connectors.checked_mul(CONNECTOR_WORDS)?)?
        .as_chunks::<CONNECTOR_WORDS>()
        .0
        .to_vec();
    let body = Body {
        volumes,
        boxes,
        technic: TechnicSet {
            item_of_instance,
            kind,
            boxes: technic_boxes,
            feature_start,
            features,
            radii,
        },
        studs: StudSolids {
            instance,
            solid,
            axis,
            line_start,
            line_connector,
        },
        connectors: BodyConnectors::new(Vec::new()),
    };
    Some((body, connectors))
}

fn body_connectors(staged: &[StagedConnector], classes: &[u32]) -> Option<BodyConnectors> {
    let connectors = staged
        .iter()
        .zip(classes)
        .map(|(&[x, y, z, axis, gender, _], &class)| {
            Some(BodyConnector {
                origin: [x as i32, y as i32, z as i32],
                axis: axis_of(axis)?,
                male: gender == 0,
                class,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(BodyConnectors::new(connectors))
}

#[cfg(test)]
fn rows_of(words: &[u32], floats: &[f64], out: &mut Vec<MateRow>) -> Option<()> {
    out.clear();
    let rows = words.as_chunks::<ROW_WORDS>().0;
    let engaged = floats.as_chunks::<ROW_FLOATS>().0;
    for (row, &[u, v, from, to, radius]) in rows.iter().zip(engaged) {
        let [partner, instance, partner_instance, joint, gender, _] = row.map(|w| w as i32);
        let engaged = match row[5] {
            NOT_ENGAGED => None,
            along @ 0..=2 => Some(Engagement {
                along: along as usize,
                u,
                v,
                from,
                to,
                radius,
                whole_parts: false,
            }),
            _ => return None,
        };
        out.push(MateRow {
            partner,
            instance,
            partner_instance,
            joint: joint as u32,
            male: gender == 0,
            engaged,
            whole: false,
            slanted: None,
        });
    }
    Some(())
}

impl VolumeWorlds {
    pub(crate) fn world_mut(&mut self, handle: u32) -> Option<&mut BodyWorld> {
        self.worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }
}

impl State {
    pub(crate) fn volume_world(&mut self, handle: u32) -> Option<&mut BodyWorld> {
        self.volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
    }

    pub fn volumes_new(&mut self) -> i32 {
        let VolumeWorlds {
            worlds, classes, ..
        } = &mut self.volumes;
        let mut fresh = BodyWorld::default();
        if let Some(solids) = &self.solids {
            fresh.share_solids(solids.clone());
        }
        let world = Some(fresh);
        match worlds.iter().position(Option::is_none) {
            Some(free) => {
                worlds[free] = world;
                classes[free] = MateClasses::default();
                free as i32
            }
            None => {
                worlds.push(world);
                classes.push(MateClasses::default());
                (worlds.len() - 1) as i32
            }
        }
    }

    pub fn volumes_drop(&mut self, handle: u32) {
        if let Some(slot) = self.volumes.worlds.get_mut(handle as usize) {
            *slot = None;
            self.volumes.classes[handle as usize] = MateClasses::default();
        }
    }

    pub fn volumes_load(&mut self, handle: u32, load: LoadVolumes) -> i32 {
        let local = volumes_of(&self.words, &load);
        if let Some(mark) = payload_words(&load).and_then(|at| self.words.get_mut(at)) {
            if *mark == SURFACES_MARK {
                *mark = 0;
            }
        }
        let Some(local) = local else {
            return BAD_STAGING;
        };
        let key = load.key;
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        match world.load_volumes(key, local) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_unload(&mut self, handle: u32, key: u64) -> i32 {
        match self.volume_world(handle) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.unload_volumes(key);
                0
            }
        }
    }

    pub fn volumes_body(&mut self, handle: u32, key: u64, volumes: u64, words: usize) -> i32 {
        let Some((mut body, staged)) = self.words.get(..words).and_then(|w| body_of(w, volumes))
        else {
            return BAD_STAGING;
        };
        let VolumeWorlds {
            worlds, classes, ..
        } = &mut self.volumes;
        let (Some(Some(world)), Some(classes)) = (
            worlds.get_mut(handle as usize),
            classes.get_mut(handle as usize),
        ) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let shapes = self.shapes.all();
        let faces = staged
            .iter()
            .map(|&[_, _, _, _, gender, shape]| (shape, gender));
        let ids = match classes_of(classes, shapes, faces, &mut self.out) {
            Ok(ids) => ids,
            Err(code) => return code,
        };
        let Some(connectors) = body_connectors(&staged, &ids) else {
            return BAD_STAGING;
        };
        body.connectors = connectors;
        if let Some(table) = classes.refresh(shapes) {
            world.set_classes(table);
        }
        match world.load_body(key, body) {
            Ok(()) => 0,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_body_unload(&mut self, handle: u32, key: u64) -> i32 {
        match self.volume_world(handle) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.unload_body(key);
                0
            }
        }
    }

    pub fn volumes_item(&mut self, handle: u32, item: u32, units: usize) -> i32 {
        let VolumeWorlds {
            worlds, units: own, ..
        } = &mut self.volumes;
        let Some(staged) = self.words.get(..units) else {
            return BAD_STAGING;
        };
        own.clear();
        for &word in staged {
            let Ok(unit) = u16::try_from(word) else {
                return BAD_STAGING;
            };
            own.push(unit);
        }
        match worlds.get_mut(handle as usize).and_then(Option::as_mut) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.name_item(item, own);
                0
            }
        }
    }

    pub fn volumes_add(&mut self, handle: u32, owner: i32, held: Option<Held>, item: u32) -> i32 {
        let Some(Held { key, pose }) = held else {
            return BAD_POSE;
        };
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        match world.add(owner, key, pose, item) {
            Ok(row) => row as i32,
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_recheck(&mut self, handle: u32, owner: i32) -> i32 {
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut neighbours = Vec::new();
        match world.recheck_neighbours(owner, &mut neighbours) {
            Ok(()) => {
                self.out.clear();
                self.out
                    .extend(neighbours.iter().map(|&neighbour| neighbour as u32));
                self.out.len() as i32
            }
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

    pub fn volumes_footprints_meet(&mut self, handle: u32, a: i32, b: i32) -> i32 {
        match self.volume_world(handle) {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => i32::from(world.footprints_meet(a, b)),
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

    pub fn volumes_withhold(&mut self, handle: u32, owners: usize) -> i32 {
        let Some(staged) = self.words.get(..owners) else {
            return BAD_STAGING;
        };
        match self
            .volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        {
            None => UNKNOWN_VOLUMES_WORLD,
            Some(world) => {
                world.withhold(staged.iter().map(|&word| word as i32));
                0
            }
        }
    }

    #[cfg(test)]
    pub fn volumes_first_overlap(
        &mut self,
        handle: u32,
        held: Option<Held>,
        moving: i32,
        hints: usize,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        if hints > self.words.len() {
            return BAD_STAGING;
        }
        let Some(world) = self
            .volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let (volumes, posed, exemptions) = match world.split_held(held.key, held.pose) {
            Ok(split) => split,
            Err(error) => return report(&mut self.out, error),
        };
        exemptions.moving = moving_of(moving);
        let mut hit = OverlapHit {
            instance: UNWRITTEN,
            ..OverlapHit::default()
        };
        let mut ignore = Ignore::Bystanders(exemptions);
        let found = self.words[..hints]
            .iter()
            .map(|&cell| cell as i32)
            .find(|&cell| {
                cell >= 0
                    && (cell as usize) < posed.count()
                    && volumes
                        .index
                        .overlaps_at(posed, cell as usize, &mut ignore, &mut hit)
            })
            .unwrap_or(NO_OVERLAP);
        self.out.clear();
        push_hit(&mut self.out, &hit);
        self.out.push(u32::from(hit.instance != UNWRITTEN));
        found
    }

    #[cfg(test)]
    pub fn volumes_overlap_at(
        &mut self,
        handle: u32,
        held: Option<Held>,
        cell: [i32; 2],
        held_cell: i32,
        moving: i32,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let Ok(held_cell) = usize::try_from(held_cell) else {
            return BAD_STAGING;
        };
        let Some(world) = self
            .volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut hit = OverlapHit::default();
        let found = world.first_overlap_at(
            held.key,
            held.pose,
            cell,
            held_cell,
            moving_of(moving),
            &mut hit,
        );
        self.out.clear();
        match found {
            Ok(found) => {
                push_hit(&mut self.out, &hit);
                i32::from(found)
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    #[cfg(test)]
    pub fn volumes_zones(
        &mut self,
        handle: u32,
        held: Option<Held>,
        rows: usize,
        joints: u32,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let (Some(words), Some(floats)) = (
            rows.checked_mul(ROW_WORDS)
                .and_then(|end| self.words.get(..end)),
            rows.checked_mul(ROW_FLOATS)
                .and_then(|end| self.floats.get(..end)),
        ) else {
            return BAD_STAGING;
        };
        let VolumeWorlds {
            worlds,
            rows: mates,
            ..
        } = &mut self.volumes;
        if rows_of(words, floats, mates).is_none() {
            return BAD_STAGING;
        }
        let Some(world) = worlds.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let held = HeldBody {
            body: held.key,
            pose: held.pose,
        };
        match world.collect_zones(held, mates, joints as usize) {
            Ok(zones) => zones as i32,
            Err(error) => report(&mut self.out, error),
        }
    }

    #[cfg(test)]
    pub fn volumes_blocking(&mut self, handle: u32, held: Option<Held>, moving: i32) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut hit = OverlapHit {
            instance: UNWRITTEN,
            ..OverlapHit::default()
        };
        let held = HeldBody {
            body: held.key,
            pose: held.pose,
        };
        let cell = world.blocking_cell(held, moving_of(moving), &mut hit);
        self.out.clear();
        match cell {
            Ok(cell) => {
                push_hit(&mut self.out, &hit);
                cell
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    #[cfg(test)]
    pub fn volumes_name_blocker(
        &mut self,
        handle: u32,
        held: Option<Held>,
        held_cell: i32,
        zoned: bool,
        moving: i32,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let (Ok(held_cell), Some(staged)) = (
            usize::try_from(held_cell),
            self.words
                .get(..HIT_WORDS)
                .and_then(|words| words.as_chunks::<HIT_WORDS>().0.first()),
        ) else {
            return BAD_STAGING;
        };
        let mut hit = hit_of(staged);
        let Some(world) = self
            .volumes
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let held = HeldBody {
            body: held.key,
            pose: held.pose,
        };
        let named = world.name_blocker(held, held_cell, zoned, moving_of(moving), &mut hit);
        self.out.clear();
        match named {
            Ok(()) => {
                push_hit(&mut self.out, &hit);
                0
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    #[cfg(test)]
    pub fn volumes_pushes_in(&mut self, handle: u32, held: Option<Held>, moving: i32) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let Some(world) = self.volume_world(handle) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let mut hit = OverlapHit::default();
        let held = HeldBody {
            body: held.key,
            pose: held.pose,
        };
        let pushed = world.pushes_in(held, moving_of(moving), &mut hit);
        self.out.clear();
        match pushed {
            Ok(pushed) => {
                push_hit(&mut self.out, &hit);
                i32::from(pushed)
            }
            Err(error) => report(&mut self.out, error),
        }
    }

    pub fn volumes_resting_on(&mut self, handle: u32, held: Option<Held>, moving: i32) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let VolumeWorlds {
            worlds,
            owners,
            passed,
            ..
        } = &mut self.volumes;
        let Some(world) = worlds.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let (volumes, posed, exemptions) = match world.split_held(held.key, held.pose) {
            Ok(split) => split,
            Err(error) => return report(&mut self.out, error),
        };
        owners.clear();
        passed.clear();
        passed.extend(moving_of(moving));
        passed.extend(&exemptions.withheld);
        let mut contact = OverlapHit::default();
        for c in 0..posed.count() {
            if posed.top_ldu[c] <= posed.bottom_ldu[c] {
                continue;
            }
            let (x, z) = (posed.cell_x[c], posed.cell_z[c]);
            while volumes
                .index
                .first_contact_below(x, z, posed, c, passed, &mut contact)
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
        let VolumeWorlds { worlds, slab, .. } = &mut self.volumes;
        let Some(world) = worlds.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_VOLUMES_WORLD;
        };
        let (volumes, posed, _) = match world.split_held(held.key, held.pose) {
            Ok(split) => split,
            Err(error) => return report(&mut self.out, error),
        };
        let mut hit = OverlapHit::default();
        for c in from..posed.count() {
            let bottom = posed.bottom_ldu[c];
            if bottom > table_ldu || posed.top_ldu[c] <= bottom {
                continue;
            }
            let (x, z) = (posed.cell_x[c], posed.cell_z[c]);
            slab.slab_under(x, z, bottom);
            let mut ignore = Ignore::Owner(standing);
            if !volumes
                .index
                .first_overlap(x, z, slab, 0, &mut ignore, &mut hit)
            {
                self.out.clear();
                self.out.push(x as u32);
                self.out.push(z as u32);
                return c as i32;
            }
        }
        NO_OVERLAP
    }

    #[cfg(not(feature = "track"))]
    pub(crate) fn standing_on_table(
        &mut self,
        handle: u32,
        held: Option<Held>,
        table_ldu: i32,
        word_count: usize,
    ) -> i32 {
        let Some(held) = held else {
            return BAD_POSE;
        };
        let Some(&[standing, clearance, _, ..]) = self.words.get(..word_count) else {
            return crate::state::BAD_TRACK_STAGING;
        };
        let next = self.volumes_standing_cell(handle, Some(held), standing as i32, table_ldu, 0);
        let stands = if next == NO_OVERLAP {
            false
        } else if next < 0 {
            return next;
        } else if (clearance as i32) < 0 {
            true
        } else {
            return crate::state::REFUSED;
        };
        self.out.clear();
        self.out.extend_from_slice(&[u32::from(stands), 0]);
        0
    }
}
