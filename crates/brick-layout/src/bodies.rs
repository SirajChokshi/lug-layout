use std::rc::Rc;

use rustc_hash::{FxHashMap, FxHashSet};

use brick_connect::SnapShape;

use crate::check::PluginMate;
use crate::mate_zones::{MateRow, MateZones, PosedParts};
use crate::slanted::{slanted_mates, SeatPose, SlantedConnector};
use crate::slanted_solids::world_matrix;
use crate::solid_contact::JointSpan;
use crate::stud_clearance::{clear_or_mated, BodyConnectors, PosedStuds, StudError, StudSolids};
use crate::stud_lattice::MateClassTable;
use crate::technic_fit::{TechnicError, TechnicSet, BOX_INTS};
use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use crate::volume::{
    posed_cell, unposed_cell, Exemptions, Ignore, LocalVolumes, OverlapHit, PartPair, PosedCells,
    VolumeError, VolumePose, VolumeWorld, NO_OVERLAP,
};

const CELL_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BodyError {
    Volumes(VolumeError),
    UnknownBody(u64),
    UnknownItem(u32),
    PlacedTwice(i32),
    Unplaced(i32),
    BadCell(usize),
    Technic(TechnicError),
    Studs(StudError),
}

impl From<VolumeError> for BodyError {
    fn from(error: VolumeError) -> Self {
        Self::Volumes(error)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Body {
    pub volumes: u64,
    pub boxes: Vec<[i32; BOX_INTS]>,
    pub technic: TechnicSet,
    pub studs: StudSolids,
    pub connectors: BodyConnectors,
}

impl Body {
    fn parts(&self, pose: VolumePose) -> PosedParts<'_> {
        PosedParts {
            boxes: &self.boxes,
            technic: &self.technic,
            pose,
        }
    }

    fn studs(&self, pose: VolumePose) -> PosedStuds<'_> {
        PosedStuds {
            studs: &self.studs,
            connectors: &self.connectors,
            pose,
        }
    }
}

struct Placed {
    key: u64,
    body: Rc<Body>,
    pose: VolumePose,
    item: Rc<[u16]>,
    reaches: bool,
    sequence: u64,
    extent: [i32; 4],
    slanted_world: Option<crate::slanted::SlantedGrid>,
}

fn extent_of(local: &LocalVolumes, pose: VolumePose) -> [i32; 4] {
    if local.count() == 0 {
        return [0, 0, -1, -1];
    }
    let x0 = local.cell_x.iter().copied().min().unwrap_or(0);
    let z0 = local.cell_z.iter().copied().min().unwrap_or(0);
    let x1 = local.cell_x.iter().copied().max().unwrap_or(-1);
    let z1 = local.cell_z.iter().copied().max().unwrap_or(-1);
    let a = posed_cell(x0, z0, pose);
    let b = posed_cell(x1, z1, pose);
    [a.0.min(b.0), a.1.min(b.1), a.0.max(b.0), a.1.max(b.1)]
}

fn before(a: &Placed, b: &Placed) -> bool {
    (a.pose.y_plates, a.pose.x, a.pose.z, a.pose.rot, &*a.item)
        < (b.pose.y_plates, b.pose.x, b.pose.z, b.pose.rot, &*b.item)
}

struct Order<'a>(&'a FxHashMap<i32, Placed>);

impl Order<'_> {
    fn ahead(&self, owner: i32, than: i32) -> bool {
        match (self.0.get(&owner), self.0.get(&than)) {
            (Some(a), Some(b)) => before(a, b),
            _ => false,
        }
    }

    fn precedes(&self, owner: i32, than: i32) -> bool {
        self.ahead(owner, than) || (!self.ahead(than, owner) && owner < than)
    }
}

fn region_of(cell_x: i32, cell_z: i32, pair: &PartPair) -> [i32; BOX_INTS] {
    let (x, z) = (cell_x * CELL_SIXTEENTHS, cell_z * CELL_SIXTEENTHS);
    let (held, placed) = (pair.held_box, pair.placed_box);
    [
        x + held[0].max(placed[0]),
        pair.bottom_sixteenths,
        z + held[1].max(placed[1]),
        x + held[2].min(placed[2]),
        pair.top_sixteenths,
        z + held[3].min(placed[3]),
    ]
}

fn copy_blocker(owner: i32, from: &OverlapHit, to: &mut OverlapHit) {
    *to = OverlapHit {
        owner,
        cell_x: to.cell_x,
        cell_z: to.cell_z,
        ..*from
    };
}

struct CellGrid {
    min: [i32; 2],
    max: [i32; 2],
    cells: Vec<Option<usize>>,
}

impl CellGrid {
    fn of(local: &LocalVolumes) -> Option<Self> {
        let xs = local.cell_x.iter().copied();
        let zs = local.cell_z.iter().copied();
        let min = [xs.clone().min()?, zs.clone().min()?];
        let max = [xs.max()?, zs.max()?];
        let width = (max[0] - min[0] + 1) as usize;
        let depth = (max[1] - min[1] + 1) as usize;
        let mut grid = Self {
            min,
            max,
            cells: vec![None; width * depth],
        };
        for c in 0..local.count() {
            let at = grid.index(local.cell_x[c], local.cell_z[c]);
            grid.cells[at] = Some(c);
        }
        Some(grid)
    }

    fn index(&self, x: i32, z: i32) -> usize {
        let width = (self.max[0] - self.min[0] + 1) as usize;
        (z - self.min[1]) as usize * width + (x - self.min[0]) as usize
    }
}

fn contains(rect: &[i32; 4], x: i32, z: i32) -> bool {
    rect[0] <= x && x <= rect[2] && rect[1] <= z && z <= rect[3]
}

#[derive(Default)]
pub struct CellScan {
    near: Vec<[i32; 4]>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct HeldBody {
    pub body: u64,
    pub pose: VolumePose,
}

#[derive(Default)]
pub struct BodyWorld {
    pub volumes: VolumeWorld,
    reach: VolumeWorld,
    reaching: usize,
    bodies: FxHashMap<u64, Rc<Body>>,
    placed: FxHashMap<i32, Placed>,
    items: FxHashMap<u32, Rc<[u16]>>,
    classes: MateClassTable,
    zones: MateZones,
    exemptions: Exemptions,
    held: PosedCells,
    held_as: Option<(u64, VolumePose)>,
    studs: PosedCells,
    studs_as: Option<(u64, VolumePose)>,
    grids: FxHashMap<u64, Option<CellGrid>>,
    sequence: u64,
    slanted: FxHashMap<u64, SlantedBody>,
    slanted_parts: PartShapes,
    solids: Option<Rc<std::cell::RefCell<crate::solid_contact::SolidTable>>>,
    shapes: ShapeRequests,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct WantedShape {
    pub body: u64,
    pub instance: i32,
}

#[derive(Default)]
struct ShapeRequests {
    asked: FxHashSet<WantedShape>,
    wanted: Vec<WantedShape>,
    revision: u32,
}

type PartShapes = FxHashMap<u64, Rc<Vec<crate::slanted_solids::SlantedPart>>>;

struct JoinedShapes<'a> {
    solids: Option<&'a Rc<std::cell::RefCell<crate::solid_contact::SolidTable>>>,
    parts: &'a PartShapes,
    held: HeldBody,
    requests: &'a mut ShapeRequests,
}

impl JoinedShapes<'_> {
    fn part(&mut self, body: u64, instance: i32) -> Option<crate::slanted_solids::SlantedPart> {
        let at = usize::try_from(instance).ok()?;
        let part = self.parts.get(&body).and_then(|parts| parts.get(at));
        let ready = part.filter(|part| {
            self.solids
                .is_some_and(|solids| solids.borrow().holds(part.part as usize))
        });
        let wanted = WantedShape { body, instance };
        if ready.is_none() && self.requests.asked.insert(wanted) {
            self.requests.wanted.push(wanted);
        }
        ready.copied()
    }

    fn clear(&mut self, pair: &PartPair, other: (u64, VolumePose), joints: &[JointSpan]) -> bool {
        let own = self.part(self.held.body, pair.held_instance);
        let theirs = self.part(other.0, pair.placed_instance);
        let (Some(own), Some(theirs), Some(solids)) = (own, theirs, self.solids) else {
            return false;
        };
        solids.borrow_mut().cross_outside(
            own.part as usize,
            &world_matrix(self.held.pose, &own),
            theirs.part as usize,
            &world_matrix(other.1, &theirs),
            joints,
        ) == Some(false)
    }
}

struct SlantedBody {
    connectors: Vec<SlantedConnector>,
    slanted_connectors: Vec<SlantedConnector>,
    grid: crate::slanted::SlantedGrid,
}

thread_local! {
    static POSED_HELD: std::cell::RefCell<Vec<crate::slanted::PosedSlanted>> =
        const { std::cell::RefCell::new(Vec::new()) };
    static JOINTS: std::cell::RefCell<Vec<(PluginMate, crate::mate_zones::SlantedJoint)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

impl BodyWorld {
    pub fn load_volumes(&mut self, key: u64, volumes: LocalVolumes) -> Result<(), BodyError> {
        self.held_as = None;
        self.grids.remove(&key);
        Ok(self.volumes.load(key, volumes)?)
    }

    pub fn unload_volumes(&mut self, key: u64) {
        self.held_as = None;
        self.grids.remove(&key);
        self.volumes.unload(key);
    }

    pub fn load_body(&mut self, key: u64, body: Body) -> Result<(), BodyError> {
        body.technic.check().map_err(BodyError::Technic)?;
        body.studs
            .check(body.connectors.len())
            .map_err(BodyError::Studs)?;
        if self.volumes.volumes(body.volumes).is_none() {
            return Err(BodyError::Volumes(VolumeError::UnknownVolumes(
                body.volumes,
            )));
        }
        self.studs_as = None;
        let mut reach = body.studs.reach_cells();
        if let Some(volumes) = self.volumes.volumes(body.volumes) {
            reach.parts = Rc::new(crate::volume::CellParts {
                start: reach.parts.start.clone(),
                instance: reach.parts.instance.clone(),
                cell_box: reach.parts.cell_box.clone(),
                height_box: reach.parts.height_box.clone(),
                surfaces: Rc::clone(&volumes.parts.surfaces),
                owners: Rc::from(body.studs.instance.as_slice()),
            });
        }
        self.reach.load(key, reach)?;
        self.bodies.insert(key, Rc::new(body));
        Ok(())
    }

    pub fn unload_body(&mut self, key: u64) {
        self.studs_as = None;
        self.bodies.remove(&key);
        self.slanted.remove(&key);
        self.slanted_parts.remove(&key);
        self.shapes.asked.retain(|wanted| wanted.body != key);
        self.shapes.wanted.retain(|wanted| wanted.body != key);
        self.reach.unload(key);
    }

    pub fn load_slanted(
        &mut self,
        key: u64,
        mut connectors: Vec<SlantedConnector>,
        shapes: &[SnapShape],
    ) -> Result<(), BodyError> {
        self.body(key)?;
        let slanted = connectors.iter().filter(|c| c.slanted).count();
        POSED_HELD.with_borrow_mut(|held| held.reserve(slanted));
        JOINTS.with_borrow_mut(|joints| joints.reserve(slanted));
        connectors.retain(|c| {
            shapes
                .get(c.shape as usize)
                .is_some_and(crate::slanted::round_only)
        });
        let grid = crate::slanted::SlantedGrid::bounds_of(&connectors);
        for placed in self.placed.values_mut().filter(|placed| placed.key == key) {
            placed.slanted_world = Some(crate::slanted::SlantedGrid::posed_with(
                &connectors,
                SeatPose {
                    x: placed.pose.x,
                    z: placed.pose.z,
                    y_plates: placed.pose.y_plates,
                    rot: placed.pose.rot,
                },
                Some(shapes),
            ));
        }
        let slanted_connectors = connectors.iter().filter(|c| c.slanted).copied().collect();
        self.slanted.insert(
            key,
            SlantedBody {
                connectors,
                slanted_connectors,
                grid,
            },
        );
        Ok(())
    }

    pub fn slanted_connectors(&self, key: u64) -> Option<&[SlantedConnector]> {
        self.slanted
            .get(&key)
            .map(|body| body.connectors.as_slice())
    }

    pub fn load_slanted_parts(
        &mut self,
        key: u64,
        parts: Vec<crate::slanted_solids::SlantedPart>,
    ) -> Result<(), BodyError> {
        self.body(key)?;
        self.slanted_parts.insert(key, Rc::new(parts));
        self.shapes.revision = self.shapes.revision.wrapping_add(1);
        Ok(())
    }

    pub fn share_solids(
        &mut self,
        solids: Rc<std::cell::RefCell<crate::solid_contact::SolidTable>>,
    ) {
        self.solids = Some(solids);
    }

    pub fn shapes_revision(&self) -> u32 {
        self.shapes.revision
    }

    pub fn drain_wanted_shapes(&mut self) -> std::vec::Drain<'_, WantedShape> {
        self.shapes.wanted.drain(..)
    }

    pub fn slanted_mates(
        &self,
        held: HeldBody,
        moving: Option<i32>,
        shapes: &[SnapShape],
    ) -> Vec<PluginMate> {
        let mut mates = Vec::new();
        JOINTS.with_borrow_mut(|joints| {
            self.slanted_joints_into(held, moving, shapes, joints);
            mates.extend(joints.iter().map(|(mate, _)| *mate));
        });
        mates
    }

    pub fn slanted_holders(&self, owner: i32, shapes: &[SnapShape]) -> Vec<i32> {
        let mut owners = Vec::new();
        self.slanted_holders_into(owner, shapes, &mut owners);
        owners
    }

    pub fn slanted_holders_into(&self, owner: i32, shapes: &[SnapShape], owners: &mut Vec<i32>) {
        owners.clear();
        let Some(placed) = self.placed.get(&owner) else {
            return;
        };
        JOINTS.with_borrow_mut(|joints| {
            self.slanted_joints_into(
                HeldBody {
                    body: placed.key,
                    pose: placed.pose,
                },
                Some(owner),
                shapes,
                joints,
            );
            owners.extend(joints.iter().map(|(mate, _)| mate.owner as i32));
        });
    }

    pub fn slanted_joints_into(
        &self,
        held: HeldBody,
        moving: Option<i32>,
        shapes: &[SnapShape],
        mates: &mut Vec<(PluginMate, crate::mate_zones::SlantedJoint)>,
    ) {
        mates.clear();
        self.slanted_joints_now(held, moving, shapes, mates);
    }

    fn slanted_joints_now(
        &self,
        held: HeldBody,
        moving: Option<i32>,
        shapes: &[SnapShape],
        mates: &mut Vec<(PluginMate, crate::mate_zones::SlantedJoint)>,
    ) {
        let Some(mine) = self.slanted.get(&held.body) else {
            return;
        };
        if !mine.grid.slanted() {
            return;
        }
        let seat = |pose: VolumePose| SeatPose {
            x: pose.x,
            z: pose.z,
            y_plates: pose.y_plates,
            rot: pose.rot,
        };
        let held_pose = seat(held.pose);
        let mut posed_held = false;
        POSED_HELD.with_borrow_mut(|held_posed| {
            for (owner, other) in &self.placed {
                if moving == Some(*owner) {
                    continue;
                }
                let Some(placed_grid) = other.slanted_world.as_ref() else {
                    continue;
                };
                if !mine.grid.meets(held_pose, placed_grid) {
                    continue;
                }
                if !posed_held {
                    crate::slanted::pose_slanted(
                        &mine.slanted_connectors,
                        held_pose,
                        shapes,
                        held_posed,
                    );
                    posed_held = true;
                }
                slanted_mates(
                    held_posed,
                    &mine.grid,
                    seat(held.pose),
                    placed_grid,
                    shapes,
                    |held_connector, placed_connector, held_local, placed_local| {
                        mates.push((
                            PluginMate {
                                held_instance: held_connector.instance,
                                owner: *owner as u32,
                                instance: placed_connector.instance,
                            },
                            crate::mate_zones::SlantedJoint {
                                at: placed_connector
                                    .origin
                                    .map(|v| v * f64::from(SIXTEENTHS_PER_LDU)),
                                axis: placed_connector.axis,
                                held_shape: held_connector.shape,
                                held_gender: held_connector.gender,
                                shape: placed_connector.shape,
                                gender: placed_connector.gender,
                                radius: [held_connector.shape, placed_connector.shape]
                                    .into_iter()
                                    .filter_map(|s| shapes.get(s as usize))
                                    .flat_map(|s| s.sections().map(|section| section.size / 2.0))
                                    .fold(0.0, f64::max),
                                held_local,
                                placed_local,
                                reach: shapes
                                    .get(held_connector.shape as usize)
                                    .map_or(0.0, |s| s.length())
                                    + shapes
                                        .get(placed_connector.shape as usize)
                                        .map_or(0.0, |s| s.length()),
                            },
                        ));
                    },
                );
            }
        });
    }

    pub fn name_item(&mut self, item: u32, units: &[u16]) {
        self.items.insert(item, Rc::from(units));
    }

    pub fn set_classes(&mut self, classes: MateClassTable) {
        self.classes = classes;
    }

    pub fn withhold(&mut self, owners: impl IntoIterator<Item = i32>) {
        self.exemptions.withheld.clear();
        self.exemptions.withheld.extend(owners);
    }

    pub fn withheld(&self) -> &FxHashSet<i32> {
        &self.exemptions.withheld
    }

    fn body(&self, key: u64) -> Result<Rc<Body>, BodyError> {
        self.bodies
            .get(&key)
            .cloned()
            .ok_or(BodyError::UnknownBody(key))
    }

    pub fn add(
        &mut self,
        owner: i32,
        body: u64,
        pose: VolumePose,
        item: u32,
    ) -> Result<u32, BodyError> {
        if self.placed.contains_key(&owner) {
            return Err(BodyError::PlacedTwice(owner));
        }
        let parts = self.body(body)?;
        let item = self
            .items
            .get(&item)
            .cloned()
            .ok_or(BodyError::UnknownItem(item))?;
        let row = self.volumes.add(owner, parts.volumes, pose)?;
        let extent = self
            .volumes
            .volumes(parts.volumes)
            .map_or([0, 0, -1, -1], |local| extent_of(local, pose));
        self.sequence += 1;
        let reaches = self
            .reach
            .volumes(body)
            .is_some_and(|cells| cells.count() > 0);
        if reaches {
            self.reach.add(owner, body, pose)?;
            self.reaching += 1;
        }
        self.placed.insert(
            owner,
            Placed {
                key: body,
                body: parts,
                pose,
                item,
                reaches,
                sequence: self.sequence,
                extent,
                slanted_world: self.slanted.get(&body).map(|slanted| {
                    crate::slanted::SlantedGrid::posed_at(
                        &slanted.connectors,
                        SeatPose {
                            x: pose.x,
                            z: pose.z,
                            y_plates: pose.y_plates,
                            rot: pose.rot,
                        },
                    )
                }),
            },
        );
        Ok(row)
    }

    pub fn holds(&self, owner: i32) -> bool {
        self.placed.contains_key(&owner)
    }

    pub fn footprints_meet(&self, a: i32, b: i32) -> bool {
        let (Some(a), Some(b)) = (self.placed.get(&a), self.placed.get(&b)) else {
            return false;
        };
        a.extent[0] <= b.extent[2]
            && b.extent[0] <= a.extent[2]
            && a.extent[1] <= b.extent[3]
            && b.extent[1] <= a.extent[3]
    }

    pub fn precedes_in_stranding(&self, a: i32, b: i32) -> bool {
        match (self.placed.get(&a), self.placed.get(&b)) {
            (Some(first), Some(second)) => {
                if before(first, second) {
                    true
                } else if before(second, first) {
                    false
                } else {
                    first.sequence < second.sequence
                }
            }
            (Some(_), None) => true,
            _ => false,
        }
    }

    pub fn ends_under(&self, owner: i32, [min_x, min_z, max_x, max_z, bottom]: [f64; 5]) -> bool {
        let (Some(placed), Some(local)) = (self.placed.get(&owner), self.local_volumes(owner))
        else {
            return false;
        };
        let stud = f64::from(STUD_LDU);
        (0..local.count()).any(|c| {
            let (x, z) = posed_cell(local.cell_x[c], local.cell_z[c], placed.pose);
            let (x, z) = (f64::from(x), f64::from(z));
            let top = placed.pose.y_plates * PLATE_LDU + local.top_ldu[c];
            x >= (min_x / stud).floor()
                && x * stud < max_x
                && z >= (min_z / stud).floor()
                && z * stud < max_z
                && (f64::from(top) - bottom).abs() < f64::from(PLATE_LDU) / 2.0
        })
    }

    pub fn local_volumes(&self, owner: i32) -> Option<&LocalVolumes> {
        let placed = self.placed.get(&owner)?;
        self.volumes.volumes(placed.body.volumes)
    }

    pub fn posed_cells(&self, owner: i32) -> Option<PosedCells> {
        let placed = self.placed.get(&owner)?;
        let local = self.volumes.volumes(placed.body.volumes)?;
        let mut posed = PosedCells::default();
        posed.place(local, placed.pose);
        Some(posed)
    }

    pub fn resting_under(&self, owner: i32) -> Vec<i32> {
        let mut passed = vec![owner];
        let Some(posed) = self.posed_cells(owner) else {
            return Vec::new();
        };
        let mut contact = OverlapHit::default();
        for c in 0..posed.count() {
            if posed.top_ldu[c] <= posed.bottom_ldu[c] {
                continue;
            }
            while self.volumes.index.first_contact_below(
                posed.cell_x[c],
                posed.cell_z[c],
                &posed,
                c,
                &passed,
                &mut contact,
            ) {
                passed.push(contact.owner);
            }
        }
        passed.remove(0);
        passed
    }

    pub fn remove(&mut self, owner: i32) -> Result<(), BodyError> {
        self.volumes.remove(owner)?;
        if let Some(placed) = self.placed.remove(&owner) {
            if placed.reaches {
                self.reach.remove(owner)?;
                self.reaching -= 1;
            }
        }
        Ok(())
    }

    pub fn clear(&mut self) {
        self.volumes.clear();
        self.reach.clear();
        self.reaching = 0;
        self.placed.clear();
    }

    fn pose_held(&mut self, volumes: u64, pose: VolumePose) -> Result<(), BodyError> {
        if self.held_as == Some((volumes, pose)) {
            return Ok(());
        }
        self.held_as = None;
        let local = self
            .volumes
            .volumes(volumes)
            .ok_or(BodyError::Volumes(VolumeError::UnknownVolumes(volumes)))?;
        self.held.place(local, pose);
        self.held_as = Some((volumes, pose));
        Ok(())
    }

    fn pose_studs(&mut self, body: u64, pose: VolumePose) -> Result<(), BodyError> {
        if self.studs_as == Some((body, pose)) {
            return Ok(());
        }
        self.studs_as = None;
        let local = self
            .reach
            .volumes(body)
            .ok_or(BodyError::UnknownBody(body))?;
        self.studs.place(local, pose);
        self.studs_as = Some((body, pose));
        Ok(())
    }

    pub fn split_held(
        &mut self,
        volumes: u64,
        pose: VolumePose,
    ) -> Result<(&VolumeWorld, &PosedCells, &mut Exemptions), BodyError> {
        self.pose_held(volumes, pose)?;
        Ok((&self.volumes, &self.held, &mut self.exemptions))
    }

    pub fn body_volumes(&self, body: u64) -> Result<u64, BodyError> {
        self.bodies
            .get(&body)
            .map(|body| body.volumes)
            .ok_or(BodyError::UnknownBody(body))
    }

    pub fn recheck_neighbours(&mut self, owner: i32, out: &mut Vec<i32>) -> Result<(), BodyError> {
        out.clear();
        let Some(placed) = self.placed.get(&owner) else {
            return Ok(());
        };
        let (volumes, pose) = (placed.body.volumes, placed.pose);
        self.pose_held(volumes, pose)?;
        let BodyWorld {
            volumes: world,
            held,
            ..
        } = self;
        for c in 0..held.count() {
            if held.top_ldu[c] <= held.bottom_ldu[c] {
                continue;
            }
            world
                .index
                .pairs_at(held.cell_x[c], held.cell_z[c], held, c, |pair| {
                    if pair.owner != owner && !out.contains(&pair.owner) {
                        out.push(pair.owner);
                    }
                    false
                });
        }
        out.sort_unstable();
        Ok(())
    }

    pub fn first_overlapping_cell(
        &mut self,
        volumes: u64,
        pose: VolumePose,
        moving: Option<i32>,
        scan: &mut CellScan,
        out: &mut OverlapHit,
    ) -> Result<i32, BodyError> {
        self.pose_held(volumes, pose)?;
        self.exemptions.moving = moving;
        let BodyWorld {
            volumes: world,
            held,
            exemptions,
            grids,
            ..
        } = self;
        let grid = grids
            .entry(volumes)
            .or_insert_with(|| world.volumes(volumes).and_then(CellGrid::of));
        let Some(grid) = grid.as_ref() else {
            return Ok(NO_OVERLAP);
        };
        let (ax, az) = posed_cell(grid.min[0], grid.min[1], pose);
        let (bx, bz) = posed_cell(grid.max[0], grid.max[1], pose);
        let extent = [ax.min(bx), az.min(bz), ax.max(bx), az.max(bz)];
        let near = &mut scan.near;
        near.clear();
        world.index.footprints_meeting(
            extent[0],
            extent[1],
            extent[2],
            extent[3],
            |owner, rect| {
                if !exemptions.bystands(owner) {
                    near.push(rect);
                }
            },
        );
        if near.is_empty() {
            return Ok(NO_OVERLAP);
        }
        let mut window = [extent[2], extent[3], extent[0], extent[1]];
        for rect in near.iter() {
            window[0] = window[0].min(rect[0].max(extent[0]));
            window[1] = window[1].min(rect[1].max(extent[1]));
            window[2] = window[2].max(rect[2].min(extent[2]));
            window[3] = window[3].max(rect[3].min(extent[3]));
        }
        let (ax, az) = unposed_cell(window[0], window[1], pose);
        let (bx, bz) = unposed_cell(window[2], window[3], pose);
        for local_z in az.min(bz).max(grid.min[1])..=az.max(bz).min(grid.max[1]) {
            for local_x in ax.min(bx).max(grid.min[0])..=ax.max(bx).min(grid.max[0]) {
                let Some(c) = grid.cells[grid.index(local_x, local_z)] else {
                    continue;
                };
                let (x, z) = (held.cell_x[c], held.cell_z[c]);
                if held.top_ldu[c] <= held.bottom_ldu[c]
                    || !near.iter().any(|rect| contains(rect, x, z))
                {
                    continue;
                }
                let mut hit = OverlapHit::default();
                let mut ignore = Ignore::Bystanders(exemptions);
                if world
                    .index
                    .first_overlap(x, z, held, c, &mut ignore, &mut hit)
                {
                    hit.cell_x = x;
                    hit.cell_z = z;
                    *out = hit;
                    return Ok(c as i32);
                }
            }
        }
        Ok(NO_OVERLAP)
    }

    pub fn first_hinted_overlap(
        &mut self,
        volumes: u64,
        pose: VolumePose,
        moving: Option<i32>,
        hints: &[i32],
    ) -> Result<bool, BodyError> {
        self.pose_held(volumes, pose)?;
        self.exemptions.moving = moving;
        let BodyWorld {
            volumes: world,
            held,
            exemptions,
            ..
        } = self;
        let mut ignore = Ignore::Bystanders(exemptions);
        let mut hit = OverlapHit::default();
        Ok(hints.iter().any(|&cell| {
            usize::try_from(cell).is_ok_and(|cell| {
                cell < held.count() && world.index.overlaps_at(held, cell, &mut ignore, &mut hit)
            })
        }))
    }

    pub fn first_overlap_at(
        &mut self,
        volumes: u64,
        pose: VolumePose,
        cell: [i32; 2],
        held_cell: usize,
        moving: Option<i32>,
        out: &mut OverlapHit,
    ) -> Result<bool, BodyError> {
        self.pose_held(volumes, pose)?;
        if held_cell >= self.held.count() {
            return Err(BodyError::BadCell(held_cell));
        }
        self.exemptions.moving = moving;
        let mut ignore = Ignore::Bystanders(&self.exemptions);
        Ok(self.volumes.index.first_overlap(
            cell[0],
            cell[1],
            &self.held,
            held_cell,
            &mut ignore,
            out,
        ))
    }

    pub fn placed_part_box(&self, owner: i32, instance: i32) -> Option<[f64; BOX_INTS]> {
        self.placed
            .get(&owner)
            .map(|other| other.body.parts(other.pose).posed_box(instance))
    }

    pub fn collect_zones(
        &mut self,
        held: HeldBody,
        rows: &[MateRow],
        joints: usize,
    ) -> Result<usize, BodyError> {
        let body = self.body(held.body)?;
        let placed = &self.placed;
        let zones = self
            .zones
            .collect(rows, joints, body.parts(held.pose), |owner| {
                placed.get(&owner).map(|other| other.body.parts(other.pose))
            });
        self.zones.cover_rects(&mut self.exemptions.zones);
        self.exemptions.deferred.clear();
        self.settle_slanted_solids(held, rows);
        Ok(zones)
    }

    fn settle_slanted_solids(&mut self, held: HeldBody, rows: &[MateRow]) {
        let scene = self.slanted_scene(held, rows);
        self.zones.settle_solids(scene);
    }

    fn slanted_scene(
        &self,
        held: HeldBody,
        rows: &[MateRow],
    ) -> Option<crate::slanted_solids::SolidScene> {
        if !rows.iter().any(|row| row.slanted.is_some()) {
            return None;
        }
        let mine = self.slanted_parts.get(&held.body)?;
        let solids = self.solids.as_ref()?.clone();
        let mut placed = Vec::new();
        let mut engaged = Vec::new();
        for row in rows {
            let Some(joint) = row.slanted else {
                continue;
            };
            engaged.push((row.partner, row.instance, row.partner_instance, joint));
            if placed.iter().any(|(owner, _)| *owner == row.partner) {
                continue;
            }
            let Some(other) = self.placed.get(&row.partner) else {
                continue;
            };
            let Some(theirs) = self.slanted_parts.get(&other.key) else {
                continue;
            };
            placed.push((
                row.partner,
                crate::slanted_solids::SolidSide {
                    parts: theirs.clone(),
                    pose: other.pose,
                },
            ));
        }
        Some(crate::slanted_solids::SolidScene {
            solids,
            held: crate::slanted_solids::SolidSide {
                parts: mine.clone(),
                pose: held.pose,
            },
            placed,
            engaged,
            known: std::collections::HashMap::new(),
        })
    }

    pub fn blocking_cell(
        &mut self,
        held: HeldBody,
        moving: Option<i32>,
        out: &mut OverlapHit,
    ) -> Result<i32, BodyError> {
        let body = self.body(held.body)?;
        self.pose_held(body.volumes, held.pose)?;
        let BodyWorld {
            volumes,
            placed,
            zones,
            exemptions,
            held: cells,
            solids,
            slanted_parts,
            shapes,
            ..
        } = self;
        let mut joined = JoinedShapes {
            solids: solids.as_ref(),
            parts: slanted_parts,
            held,
            requests: shapes,
        };
        exemptions.moving = moving;
        exemptions.deferred.clear();
        let uncovered = volumes.index.first_overlap_from(
            cells,
            &mut Ignore::Exempt(exemptions),
            out,
            NO_OVERLAP,
        );
        if uncovered != NO_OVERLAP {
            return Ok(uncovered);
        }
        let own = body.parts(held.pose);
        for deferred in &exemptions.deferred {
            let Some(other) = placed.get(&deferred.owner) else {
                return Err(BodyError::Unplaced(deferred.owner));
            };
            let theirs = other.body.parts(other.pose);
            let (cell_x, cell_z) = (deferred.cell_x, deferred.cell_z);
            let found = volumes.index.first_unexcused(
                [cell_x, cell_z],
                cells,
                deferred.held_cell as usize,
                |owner| owner != deferred.owner,
                |pair| {
                    let within = zones.engages(pair.owner, cell_x, cell_z);
                    (within
                        && zones.excused(
                            pair.owner,
                            pair.held_instance,
                            pair.placed_instance,
                            &region_of(cell_x, cell_z, pair),
                            own,
                            theirs,
                        ))
                        || zones.clear_outside_joints(
                            pair.owner,
                            pair.held_instance,
                            pair.placed_instance,
                            |joints| joined.clear(pair, (other.key, other.pose), joints),
                        )
                },
                out,
            );
            if found {
                out.cell_x = cell_x;
                out.cell_z = cell_z;
                return Ok(deferred.held_cell);
            }
        }
        Ok(NO_OVERLAP)
    }

    pub fn name_blocker(
        &mut self,
        held: HeldBody,
        held_cell: usize,
        zoned: bool,
        moving: Option<i32>,
        hit: &mut OverlapHit,
    ) -> Result<(), BodyError> {
        let body = self.body(held.body)?;
        self.pose_held(body.volumes, held.pose)?;
        if held_cell >= self.held.count() {
            return Err(BodyError::BadCell(held_cell));
        }
        let (cell_x, cell_z) = (hit.cell_x, hit.cell_z);
        if zoned && self.zones.covers(hit.owner, cell_x, cell_z) {
            self.least_overlap_at(&body, held, held_cell, hit);
            return Ok(());
        }
        let BodyWorld {
            volumes,
            placed,
            zones,
            exemptions,
            held: cells,
            ..
        } = self;
        let order = Order(placed);
        let mut leader = hit.owner;
        volumes
            .index
            .each_first_pair(cell_x, cell_z, cells, held_cell, |owner, pair| {
                if owner == leader || Some(owner) == moving {
                    return;
                }
                if order.ahead(owner, leader)
                    && !exemptions.withheld.contains(&owner)
                    && !(zoned && zones.covers(owner, cell_x, cell_z))
                {
                    copy_blocker(owner, pair, hit);
                    leader = owner;
                }
            });
        Ok(())
    }

    fn least_overlap_at(
        &mut self,
        body: &Body,
        held: HeldBody,
        held_cell: usize,
        hit: &mut OverlapHit,
    ) {
        let BodyWorld {
            volumes,
            placed,
            zones,
            exemptions,
            held: cells,
            solids,
            slanted_parts,
            shapes,
            ..
        } = self;
        let mut joined = JoinedShapes {
            solids: solids.as_ref(),
            parts: slanted_parts,
            held,
            requests: shapes,
        };
        let order = Order(placed);
        let own = body.parts(held.pose);
        let (cell_x, cell_z) = (hit.cell_x, hit.cell_z);
        let mut tested = None;
        loop {
            let mut next: Option<i32> = None;
            for deferred in &exemptions.deferred {
                if deferred.held_cell as usize != held_cell {
                    continue;
                }
                let owner = deferred.owner;
                if !order.ahead(owner, hit.owner) {
                    continue;
                }
                if tested.is_some_and(|tested| !order.precedes(tested, owner)) {
                    continue;
                }
                if next.is_none_or(|next| order.precedes(owner, next)) {
                    next = Some(owner);
                }
            }
            let Some(owner) = next else {
                return;
            };
            let Some(other) = placed.get(&owner) else {
                return;
            };
            let theirs = other.body.parts(other.pose);
            let mut rival = OverlapHit::default();
            let found = volumes.index.first_unexcused(
                [cell_x, cell_z],
                cells,
                held_cell,
                |candidate| candidate != owner,
                |pair| {
                    let within = zones.engages(pair.owner, cell_x, cell_z);
                    (within
                        && zones.excused(
                            pair.owner,
                            pair.held_instance,
                            pair.placed_instance,
                            &region_of(cell_x, cell_z, pair),
                            own,
                            theirs,
                        ))
                        || zones.clear_outside_joints(
                            pair.owner,
                            pair.held_instance,
                            pair.placed_instance,
                            |joints| joined.clear(pair, (other.key, other.pose), joints),
                        )
                },
                &mut rival,
            );
            if found {
                copy_blocker(owner, &rival, hit);
                return;
            }
            tested = Some(owner);
        }
    }

    pub fn pushes_in(
        &mut self,
        held: HeldBody,
        moving: Option<i32>,
        out: &mut OverlapHit,
    ) -> Result<bool, BodyError> {
        let body = self.body(held.body)?;
        self.exemptions.moving = moving;
        self.pose_studs(held.body, held.pose)?;
        if self.held_studs_push_in(&body, held.pose, out) {
            return Ok(true);
        }
        if self.reaching == 0 {
            return Ok(false);
        }
        self.pose_held(body.volumes, held.pose)?;
        Ok(self.placed_studs_push_in(&body, held.pose, out))
    }

    fn held_studs_push_in(&self, body: &Body, pose: VolumePose, out: &mut OverlapHit) -> bool {
        let order = Order(&self.placed);
        let own = body.studs(pose);
        let cells = &self.studs;
        for e in 0..cells.count() {
            let (cell_x, cell_z) = (cells.cell_x[e], cells.cell_z[e]);
            let excused = |pair: &PartPair| {
                self.placed.get(&pair.owner).is_some_and(|other| {
                    clear_or_mated(
                        own,
                        pair.held_instance as usize,
                        other.body.studs(other.pose),
                        &region_of(cell_x, cell_z, pair),
                        &self.classes,
                    )
                })
            };
            let scan = |skips: &dyn Fn(i32) -> bool, hit: &mut OverlapHit| {
                self.volumes
                    .index
                    .first_unexcused([cell_x, cell_z], cells, e, skips, excused, hit)
            };
            if !scan(&|owner| self.exemptions.bystands(owner), out) {
                continue;
            }
            self.least_at(&order, scan, out);
            out.cell_x = cell_x;
            out.cell_z = cell_z;
            out.candidate_instance = usize::try_from(out.candidate_instance)
                .ok()
                .and_then(|stud| body.studs.instance.get(stud))
                .copied()
                .unwrap_or(crate::volume::NO_PART_INSTANCE);
            return true;
        }
        false
    }

    fn placed_studs_push_in(&self, body: &Body, pose: VolumePose, out: &mut OverlapHit) -> bool {
        let order = Order(&self.placed);
        let own = body.studs(pose);
        let cells = &self.held;
        for c in 0..cells.count() {
            if cells.top_ldu[c] <= cells.bottom_ldu[c] {
                continue;
            }
            let (cell_x, cell_z) = (cells.cell_x[c], cells.cell_z[c]);
            let excused = |pair: &PartPair| {
                self.placed.get(&pair.owner).is_some_and(|other| {
                    clear_or_mated(
                        other.body.studs(other.pose),
                        pair.placed_instance as usize,
                        own,
                        &region_of(cell_x, cell_z, pair),
                        &self.classes,
                    )
                })
            };
            let scan = |skips: &dyn Fn(i32) -> bool, hit: &mut OverlapHit| {
                self.reach
                    .index
                    .first_unexcused([cell_x, cell_z], cells, c, skips, excused, hit)
            };
            if !scan(&|owner| self.exemptions.bystands(owner), out) {
                continue;
            }
            self.least_at(&order, scan, out);
            out.cell_x = cell_x;
            out.cell_z = cell_z;
            out.instance = self
                .placed
                .get(&out.owner)
                .and_then(|placed| {
                    let stud = usize::try_from(out.instance).ok()?;
                    placed.body.studs.instance.get(stud).copied()
                })
                .unwrap_or(crate::volume::NO_PART_INSTANCE);
            return true;
        }
        false
    }

    fn least_at(
        &self,
        order: &Order<'_>,
        scan: impl Fn(&dyn Fn(i32) -> bool, &mut OverlapHit) -> bool,
        out: &mut OverlapHit,
    ) {
        let mut leader = out.owner;
        let mut rival = OverlapHit::default();
        while scan(
            &|owner| self.exemptions.bystands(owner) || !order.ahead(owner, leader),
            &mut rival,
        ) {
            copy_blocker(rival.owner, &rival, out);
            leader = rival.owner;
        }
    }
}
