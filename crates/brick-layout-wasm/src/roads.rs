use std::rc::Rc;

use lug_engine::roads::{
    CellStatus, CellVolumes, CrossingEdges, CrossingQuery, Footprint, Heights, HeldColumns,
    LiftVerdict, PlacedPose, Pose, RoadPatch, RoadSurface, RoadWorld, Side, StagedParts,
    SurfaceCells, TopBox, WorldError,
};
use std::collections::BTreeMap;

use crate::state::State;
use crate::STATE;

pub const UNKNOWN_ROADS: i32 = -140;
pub const UNKNOWN_ROAD_SURFACE: i32 = -141;
pub const UNKNOWN_ROAD_BODY: i32 = -142;
pub const UNKNOWN_ROAD_VIEW: i32 = -143;
pub const UNKNOWN_ROAD_PLACEMENT: i32 = -144;
pub const BAD_ROAD_STAGING: i32 = -145;
pub const BAD_ROAD_POSE: i32 = -146;

const SURFACE_CELL_WORDS: usize = 3;
const OCCUPIED_SHIFT: u32 = 8;
const ROAD_MASK: u32 = 0xff;
const TOP_BOX_FLOATS: usize = 5;
const CELL_VOLUME_WORDS: usize = 4;
const PLACED_BOX_FLOATS: usize = 4;
const FOOTPRINT_WORDS: usize = 5;
const STEP_WORDS: usize = 2;
const PLATE_WORDS: usize = 2;
const FIXED_HEIGHT: u32 = 1;

type CachedCrossing = (Rc<HeldColumns>, [bool; 2], Rc<CrossingEdges>);

#[derive(Default)]
pub struct Roads {
    worlds: Vec<Option<RoadWorld>>,
    surfaces: BTreeMap<u64, Rc<RoadSurface>>,
    crossing: BTreeMap<u64, CachedCrossing>,
    next_surface: u32,
    footprints: Vec<Footprint>,
    plates: Vec<u64>,
    steps: Vec<(i64, i64)>,
    verdicts: Vec<LiftVerdict>,
    exempt: Vec<i32>,
}

fn code(error: WorldError) -> i32 {
    match error {
        WorldError::Pose(_) | WorldError::BadRotation => BAD_ROAD_POSE,
        WorldError::UnknownBody | WorldError::UnknownCells => UNKNOWN_ROAD_BODY,
        WorldError::UnknownView => UNKNOWN_ROAD_VIEW,
        WorldError::UnknownPlacement => UNKNOWN_ROAD_PLACEMENT,
        WorldError::BadBody => BAD_ROAD_STAGING,
    }
}

fn key(low: u32, high: u32) -> u64 {
    u64::from(high) << 32 | u64::from(low)
}

fn side_code(side: Side) -> u32 {
    match side {
        Side::MinX => 0,
        Side::MaxX => 1,
        Side::MinZ => 2,
        Side::MaxZ => 3,
    }
}

fn status_code(status: CellStatus) -> u32 {
    match status {
        CellStatus::Joined => 0,
        CellStatus::Open => 1,
        CellStatus::Flush => 2,
        CellStatus::Mismatch => 3,
    }
}

fn verdict_code(verdict: LiftVerdict) -> u32 {
    match verdict {
        LiftVerdict::Apart => 0,
        LiftVerdict::Covered => 1,
        LiftVerdict::Exposed => 2,
    }
}

fn rot_of(rot: u32) -> Result<u8, i32> {
    u8::try_from(rot).map_err(|_| BAD_ROAD_POSE)
}

pub struct RoadPose {
    pub x: i32,
    pub z: i32,
    pub y: i32,
    pub rot: u32,
}

impl RoadPose {
    fn pose(&self) -> Result<Pose, i32> {
        Ok(Pose {
            x: self.x,
            z: self.z,
            y_ldu: self.y,
            rot: rot_of(self.rot)?,
        })
    }
}

fn status(result: Result<(), WorldError>) -> i32 {
    match result {
        Ok(()) => 0,
        Err(error) => code(error),
    }
}

fn held_columns(words: &[u32]) -> Option<HeldColumns> {
    let (&[min_x, min_z, columns, rows, up], rest) = words.split_first_chunk::<5>()?;
    let columns = columns as usize;
    let rows = rows as usize;
    let cells = columns.checked_mul(rows)?;
    let (start, spans) = rest.split_at_checked(cells.checked_add(1)?)?;
    if spans.len() % 2 != 0 {
        return None;
    }
    let mut previous = 0;
    for &at in start {
        if at < previous || at as usize > spans.len() / 2 {
            return None;
        }
        previous = at;
    }
    let spans = spans
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[bottom, top]| {
            [
                (bottom as i32).saturating_add(up as i32),
                (top as i32).saturating_add(up as i32),
            ]
        })
        .collect();
    Some(HeldColumns {
        min_x: min_x as i32,
        min_z: min_z as i32,
        columns,
        rows,
        start: start.to_vec(),
        spans,
    })
}

impl State {
    fn road_world(&mut self, handle: u32) -> Result<&mut RoadWorld, i32> {
        self.roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
            .ok_or(UNKNOWN_ROADS)
    }

    pub fn roads_new(&mut self) -> i32 {
        let worlds = &mut self.roads.worlds;
        let slot = match worlds.iter().position(Option::is_none) {
            Some(slot) => slot,
            None => {
                worlds.push(None);
                worlds.len() - 1
            }
        };
        worlds[slot] = Some(RoadWorld::new());
        slot as i32
    }

    pub fn roads_drop(&mut self, handle: u32) {
        if let Some(world) = self.roads.worlds.get_mut(handle as usize) {
            *world = None;
        }
    }

    fn road_surface(&self, surface: u64) -> Result<Rc<RoadSurface>, i32> {
        self.roads
            .surfaces
            .get(&surface)
            .cloned()
            .ok_or(UNKNOWN_ROAD_SURFACE)
    }

    pub fn roads_surface(
        &mut self,
        surface: u64,
        origin: [i32; 2],
        columns: usize,
        rows: usize,
    ) -> i32 {
        let Some(count) = columns.checked_mul(rows) else {
            return BAD_ROAD_STAGING;
        };
        let Some(staged) = count
            .checked_mul(SURFACE_CELL_WORDS)
            .and_then(|words| self.words.get(..words))
        else {
            return BAD_ROAD_STAGING;
        };
        let mut cells = SurfaceCells {
            top: Vec::with_capacity(count),
            stud: Vec::with_capacity(count),
            road: Vec::with_capacity(count),
            occupied: Vec::with_capacity(count),
        };
        for cell in staged.as_chunks::<SURFACE_CELL_WORDS>().0 {
            let [top, stud, flags] = *cell;
            cells.top.push(top as i32);
            cells.stud.push(stud as i32);
            cells.road.push((flags & ROAD_MASK) as u8);
            cells
                .occupied
                .push(((flags >> OCCUPIED_SHIFT) & ROAD_MASK) as u8);
        }
        let roads = &mut self.roads;
        let Some(built) = RoadSurface::new(
            roads.next_surface,
            origin[0],
            origin[1],
            columns,
            rows,
            cells,
        ) else {
            return BAD_ROAD_STAGING;
        };
        roads.next_surface = roads.next_surface.wrapping_add(1);
        roads.crossing.remove(&surface);
        roads.surfaces.insert(surface, Rc::new(built));
        0
    }

    pub fn roads_parts(&mut self, floats: usize, words: usize) -> i32 {
        let (Some(staged_floats), Some(staged_words)) =
            (self.floats.get(..floats), self.words.get(..words))
        else {
            return BAD_ROAD_STAGING;
        };
        let Some(staged) = StagedParts::read(staged_floats, staged_words) else {
            return BAD_ROAD_STAGING;
        };
        let Some(built) = staged.surface() else {
            return BAD_ROAD_STAGING;
        };
        let out = &mut self.out;
        out.clear();
        out.push(built.skipped_parts.min(u32::MAX as usize) as u32);
        let Some(cells) = built.cells else {
            return out.len() as i32;
        };
        for cell in 0..cells.top.len() {
            out.extend_from_slice(&[
                cells.top[cell] as u32,
                cells.stud[cell] as u32,
                u32::from(cells.road[cell]) | u32::from(cells.occupied[cell]) << OCCUPIED_SHIFT,
            ]);
        }
        for patch in &built.patches {
            for value in patch.encode() {
                let bits = value.to_bits();
                out.extend_from_slice(&[bits as u32, (bits >> 32) as u32]);
            }
        }
        out.len().min(i32::MAX as usize) as i32
    }

    pub fn roads_surface_patches(&mut self, surface: u64, count: usize) -> i32 {
        let Some(patches) = self.floats.get(..count).and_then(RoadPatch::decode) else {
            return BAD_ROAD_STAGING;
        };
        let Some(stored) = self.roads.surfaces.get_mut(&surface) else {
            return UNKNOWN_ROAD_SURFACE;
        };
        let Some(surface) = Rc::get_mut(stored) else {
            return BAD_ROAD_STAGING;
        };
        surface.set_patches(patches);
        0
    }

    pub fn roads_surface_unload(&mut self, surface: u64) -> i32 {
        self.roads.crossing.remove(&surface);
        self.roads.surfaces.remove(&surface);
        0
    }

    pub fn roads_crossing(
        &mut self,
        handle: u32,
        view: u32,
        surface: u64,
        cursor: &RoadPose,
        words: usize,
    ) -> i32 {
        let Some(layout) = self.layout.as_ref() else {
            return crate::state::REGISTRY_BROKEN;
        };
        let held = layout.held();
        self.out.clear();
        let mut across = [false; 2];
        for connector in held {
            let direction = brick_math::zeta16::direction(i64::from(connector.frame.heading()));
            if direction.x.abs() > direction.z.abs() {
                across[1] = true;
            } else if direction.z.abs() > direction.x.abs() {
                across[0] = true;
            }
        }
        let plate = brick_math::units::PLATE_LDU;
        if cursor.y % plate != 0 {
            return BAD_ROAD_POSE;
        }
        let cursor =
            match crate::state::lattice_pose(cursor.x, cursor.z, cursor.y / plate, cursor.rot) {
                Some(cursor) => cursor,
                None => return BAD_ROAD_POSE,
            };
        let road = match self.road_surface(surface) {
            Ok(road) => road,
            Err(code) => return code,
        };
        let cached = self.roads.crossing.get(&surface).cloned();
        let edges = match cached {
            Some((_, known, edges)) if known == across && words == 0 => edges,
            cached => {
                let columns = if words == 0 {
                    match cached {
                        Some((columns, _, _)) => columns,
                        None => return BAD_ROAD_STAGING,
                    }
                } else {
                    let Some(columns) = self.words.get(..words).and_then(held_columns) else {
                        return BAD_ROAD_STAGING;
                    };
                    Rc::new(columns)
                };
                let edges = Rc::new(CrossingEdges::of(&road, &columns, across));
                self.roads
                    .crossing
                    .insert(surface, (columns, across, Rc::clone(&edges)));
                edges
            }
        };
        let Some(layout) = self.layout.as_ref() else {
            return crate::state::REGISTRY_BROKEN;
        };
        if layout.held().is_empty() {
            return 0;
        }
        let reach = i64::try_from(road.reach_ldu()).unwrap_or(i64::MAX);
        let track = || layout.lattice_joins(cursor, reach);
        let query = CrossingQuery {
            surface: &road,
            edges: &edges,
            cursor,
            track: &track,
        };
        let Some(world) = self
            .roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let joins =
            |pose: brick_layout::LatticePose| layout.snap_joins(&brick_layout::Pose::from(pose));
        match world.crossing_snaps(view, &query, &joins) {
            Ok(snaps) => {
                for snap in &snaps {
                    self.out.extend_from_slice(&[
                        snap.pose.x as u32,
                        snap.pose.z as u32,
                        snap.pose.y_plates as u32,
                        u32::from(snap.pose.turn.index()),
                        snap.track_joins,
                        snap.road_cells,
                    ]);
                }
                snaps.len() as i32
            }
            Err(error) => code(error),
        }
    }

    pub fn roads_street_sides(&mut self, surface: u64) -> i32 {
        let Some(surface) = self.roads.surfaces.get(&surface) else {
            return UNKNOWN_ROAD_SURFACE;
        };
        let out = &mut self.out;
        out.clear();
        for street in surface.street_sides() {
            out.extend_from_slice(&[
                side_code(street.side),
                street.line as i32 as u32,
                street.from as i32 as u32,
                street.to as i32 as u32,
                street.top as i32 as u32,
                street.cells,
            ]);
        }
        out.len() as i32
    }

    pub fn roads_body(&mut self, handle: u32, body: u64, boxes: usize, road: bool) -> i32 {
        let Some(staged) = boxes
            .checked_mul(TOP_BOX_FLOATS)
            .and_then(|floats| self.floats.get(..floats))
        else {
            return BAD_ROAD_STAGING;
        };
        let boxes = staged
            .as_chunks::<TOP_BOX_FLOATS>()
            .0
            .iter()
            .map(|&[min_x, min_z, max_x, max_z, rest_top]| TopBox {
                min_x,
                min_z,
                max_x,
                max_z,
                rest_top,
            })
            .collect();
        match self.road_world(handle) {
            Ok(world) => status(world.body(body, boxes, road)),
            Err(code) => code,
        }
    }

    pub fn roads_body_unload(&mut self, handle: u32, body: u64) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.drop_body(body);
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_cells(&mut self, handle: u32, cells: u64, count: usize) -> i32 {
        let Some(staged) = count
            .checked_mul(CELL_VOLUME_WORDS)
            .and_then(|words| self.words.get(..words))
        else {
            return BAD_ROAD_STAGING;
        };
        let mut volumes = CellVolumes::default();
        for &[x, z, bottom, top] in staged.as_chunks::<CELL_VOLUME_WORDS>().0 {
            volumes.cell_x.push(x as i32);
            volumes.cell_z.push(z as i32);
            volumes.bottom_ldu.push(bottom as i32);
            volumes.top_ldu.push(top as i32);
        }
        match self.road_world(handle) {
            Ok(world) => status(world.cells(cells, volumes)),
            Err(code) => code,
        }
    }

    pub fn roads_cells_unload(&mut self, handle: u32, cells: u64) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.drop_cells(cells);
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_place(&mut self, handle: u32, id: i32, body: u64, at: &RoadPose) -> i32 {
        let Some(&[min_x, max_x, min_z, max_z]) = self
            .floats
            .get(..PLACED_BOX_FLOATS)
            .and_then(|floats| <&[f64; PLACED_BOX_FLOATS]>::try_from(floats).ok())
        else {
            return BAD_ROAD_STAGING;
        };
        let Ok(rot) = rot_of(at.rot) else {
            return BAD_ROAD_POSE;
        };
        let pose = PlacedPose {
            x: at.x,
            z: at.z,
            y_plates: at.y,
            rot,
            min_x,
            max_x,
            min_z,
            max_z,
        };
        match self.road_world(handle) {
            Ok(world) => status(world.place(id, body, &pose)),
            Err(code) => code,
        }
    }

    pub fn roads_unplace(&mut self, handle: u32, id: i32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => i32::from(world.unplace(id)),
            Err(code) => code,
        }
    }

    pub fn roads_unplace_all(&mut self, handle: u32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.unplace_all();
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_add(&mut self, handle: u32, id: i32, surface: u64, at: &RoadPose) -> i32 {
        let pose = match at.pose() {
            Ok(pose) => pose,
            Err(code) => return code,
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        match self.road_world(handle) {
            Ok(world) => status(world.network_add(id, &surface, &pose)),
            Err(code) => code,
        }
    }

    pub fn roads_remove(&mut self, handle: u32, id: i32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => status(world.network_remove(id)),
            Err(code) => code,
        }
    }

    pub fn roads_clear(&mut self, handle: u32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.network_clear();
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_touch(&mut self, handle: u32, cells: [i32; 4]) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.network_touch(cells[0], cells[1], cells[2], cells[3]);
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_report(&mut self, handle: u32) -> i32 {
        let Some(world) = self
            .roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let report = world.network_report();
        let out = &mut self.out;
        out.clear();
        out.extend_from_slice(&[
            report.placements as u32,
            report.joined_cells,
            report.open_cells,
            report.flush_cells,
            report.mismatched_cells,
            report.overlaps.len() as u32,
            report.segments.len() as u32,
        ]);
        for cells in &report.placement_cells {
            out.extend_from_slice(cells);
        }
        for &(a, b) in &report.overlaps {
            out.extend_from_slice(&[a as u32, b as u32]);
        }
        for segment in &report.segments {
            out.extend_from_slice(&[
                segment.placement as u32,
                side_code(segment.side),
                segment.line as i32 as u32,
                segment.from as i32 as u32,
                segment.to as i32 as u32,
                segment.top_sixteenths as i32 as u32,
                status_code(segment.status),
                u32::from(world.ends_road(segment)),
            ]);
        }
        out.len() as i32
    }

    pub fn roads_view(&mut self, handle: u32, exempt: usize, carry: f64) -> i32 {
        let Some(staged) = self.words.get(..exempt) else {
            return BAD_ROAD_STAGING;
        };
        self.roads.exempt.clear();
        self.roads.exempt.extend(staged.iter().map(|&id| id as i32));
        let exempt = std::mem::take(&mut self.roads.exempt);
        let view = match self.road_world(handle) {
            Ok(world) => world.view_new(&exempt, carry) as i32,
            Err(code) => code,
        };
        self.roads.exempt = exempt;
        view
    }

    pub fn roads_view_drop(&mut self, handle: u32, view: u32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => {
                world.view_drop(view);
                0
            }
            Err(code) => code,
        }
    }

    pub fn roads_fit(&mut self, handle: u32, view: u32, surface: u64, at: &RoadPose) -> i32 {
        let pose = match at.pose() {
            Ok(pose) => pose,
            Err(code) => return code,
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        let fit = match self.road_world(handle) {
            Ok(world) => world.fit(view, &surface, &pose),
            Err(code) => return code,
        };
        match fit {
            Ok(fit) => {
                self.out.clear();
                self.out.extend_from_slice(&[
                    fit.met_cells,
                    fit.equal_cells,
                    fit.joined_cells,
                    fit.joined_road_cells,
                    fit.mismatched_cells,
                    fit.overlapping_cells,
                ]);
                0
            }
            Err(error) => code(error),
        }
    }

    pub fn roads_clean(
        &mut self,
        handle: u32,
        view: u32,
        surface: u64,
        at: &RoadPose,
        contact: bool,
    ) -> i32 {
        let pose = match at.pose() {
            Ok(pose) => pose,
            Err(code) => return code,
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        let clean = match self.road_world(handle) {
            Ok(world) => world.clean(view, &surface, &pose, contact),
            Err(code) => return code,
        };
        match clean {
            Ok(Some(fit)) => {
                self.out.clear();
                self.out.extend_from_slice(&[
                    fit.met_cells,
                    fit.equal_cells,
                    fit.joined_cells,
                    fit.joined_road_cells,
                    fit.mismatched_cells,
                    fit.overlapping_cells,
                ]);
                1
            }
            Ok(None) => 0,
            Err(error) => code(error),
        }
    }

    pub fn roads_overlap(
        &mut self,
        handle: u32,
        view: u32,
        surface: u64,
        at: &RoadPose,
        enough: u32,
    ) -> i32 {
        let pose = match at.pose() {
            Ok(pose) => pose,
            Err(code) => return code,
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        match self.road_world(handle) {
            Ok(world) => match world.overlap(view, &surface, &pose, enough) {
                Ok(cells) => cells.min(i32::MAX as u32) as i32,
                Err(error) => code(error),
            },
            Err(code) => code,
        }
    }

    pub fn roads_describe(
        &mut self,
        handle: u32,
        view: u32,
        surface: u64,
        at: &RoadPose,
        surroundings: bool,
    ) -> i32 {
        let pose = match at.pose() {
            Ok(pose) => pose,
            Err(code) => return code,
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        let Some(world) = self
            .roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let meeting = match world.describe(view, &surface, &pose, surroundings) {
            Ok(meeting) => meeting,
            Err(error) => return code(error),
        };
        let out = &mut self.out;
        out.clear();
        for row in 0..meeting.rows {
            out.extend_from_slice(&[
                meeting.partner[row] as u32,
                meeting.continues[row],
                meeting.level[row],
                meeting.mismatched[row],
                meeting.ends[row],
                meeting.stepped[row],
                meeting.step_sixteenths[row] as u32,
                u32::from(meeting.uneven_steps[row]),
            ]);
        }
        meeting.rows as i32
    }

    #[allow(clippy::too_many_arguments)]
    pub fn roads_snaps(
        &mut self,
        handle: u32,
        view: u32,
        surface: u64,
        preferred_rot: u32,
        direction: i32,
        cursor: [i32; 2],
        turns: u32,
        height: [u32; 2],
    ) -> i32 {
        let heights = if height[0] == FIXED_HEIGHT {
            Heights::Fixed {
                y_ldu: height[1] as i32,
            }
        } else {
            Heights::Resting {
                table_plates: height[1] as i32,
            }
        };
        let surface = match self.road_surface(surface) {
            Ok(surface) => surface,
            Err(code) => return code,
        };
        let Some(world) = self
            .roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let snaps = match world.snaps(
            view,
            &surface,
            preferred_rot,
            i64::from(direction),
            cursor[0],
            cursor[1],
            turns,
            heights,
        ) {
            Ok(snaps) => snaps,
            Err(error) => return code(error),
        };
        let out = &mut self.out;
        out.clear();
        for snap in snaps {
            out.extend_from_slice(&[
                snap.x as u32,
                snap.z as u32,
                u32::from(snap.rot),
                snap.met_cells,
                snap.joined_cells,
                snap.joined_road_cells,
            ]);
        }
        snaps.len() as i32
    }

    pub fn roads_resting(&mut self, handle: u32, x: i32, z: i32, table_plates: i32) -> i32 {
        match self.road_world(handle) {
            Ok(world) => world.resting_y_plates(x, z, table_plates),
            Err(code) => code,
        }
    }

    fn stage_lift(&mut self, footprints: usize, plates: usize, steps: usize) -> Option<()> {
        let footprint_words = footprints.checked_mul(FOOTPRINT_WORDS)?;
        let plate_words = plates.checked_mul(PLATE_WORDS)?;
        let words = steps
            .checked_mul(STEP_WORDS)?
            .checked_add(footprint_words)?
            .checked_add(plate_words)?;
        let staged = self.words.get(..words)?;
        let (placed, rest) = staged.split_at(footprint_words);
        let (plate_keys, offsets) = rest.split_at(plate_words);
        let roads = &mut self.roads;
        roads.footprints.clear();
        for &[low, high, x, z, rot] in placed.as_chunks::<FOOTPRINT_WORDS>().0 {
            roads.footprints.push(Footprint {
                cells: key(low, high),
                x: x as i32,
                z: z as i32,
                rot,
            });
        }
        roads.plates.clear();
        for &[low, high] in plate_keys.as_chunks::<PLATE_WORDS>().0 {
            roads.plates.push(key(low, high));
        }
        roads.steps.clear();
        for &[dx, dz] in offsets.as_chunks::<STEP_WORDS>().0 {
            roads
                .steps
                .push((i64::from(dx as i32), i64::from(dz as i32)));
        }
        Some(())
    }

    pub fn roads_lift(
        &mut self,
        handle: u32,
        held: u64,
        at: [i32; 2],
        rot: u32,
        sizes: [usize; 2],
    ) -> i32 {
        let [footprints, steps] = sizes;
        if self.stage_lift(footprints, 0, steps).is_none() {
            return BAD_ROAD_STAGING;
        }
        let roads = &mut self.roads;
        let Some(world) = roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let held = Footprint {
            cells: held,
            x: at[0],
            z: at[1],
            rot,
        };
        if let Err(error) =
            world.lift_cover(&held, &roads.footprints, &roads.steps, &mut roads.verdicts)
        {
            return code(error);
        }
        self.out.clear();
        self.out
            .extend(roads.verdicts.iter().map(|&verdict| verdict_code(verdict)));
        self.out.len() as i32
    }

    pub fn roads_refill(
        &mut self,
        handle: u32,
        held: u64,
        at: [i32; 2],
        rot: u32,
        sizes: [usize; 3],
    ) -> i32 {
        let [lifted, plates, steps] = sizes;
        if self.stage_lift(lifted, plates, steps).is_none() {
            return BAD_ROAD_STAGING;
        }
        let roads = &mut self.roads;
        let Some(world) = roads
            .worlds
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ROADS;
        };
        let held = Footprint {
            cells: held,
            x: at[0],
            z: at[1],
            rot,
        };
        self.out.clear();
        match world.lift_refill(&held, &roads.footprints, &roads.plates, &roads.steps) {
            Err(error) => code(error),
            Ok(None) => 0,
            Ok(Some((step, tiles))) => {
                self.out.push(step as u32);
                for tile in tiles {
                    self.out.extend([
                        tile.plate as u32,
                        tile.x.cast_unsigned(),
                        tile.z.cast_unsigned(),
                        tile.rot,
                    ]);
                }
                self.out.len() as i32
            }
        }
    }
}

pub fn road_key(low: u32, high: u32) -> u64 {
    key(low, high)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_new() -> i32 {
    STATE.with_borrow_mut(State::roads_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.roads_drop(handle));
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_surface(
    key_low: u32,
    key_high: u32,
    min_x: i32,
    min_z: i32,
    columns: u32,
    rows: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_surface(key, [min_x, min_z], columns as usize, rows as usize)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_parts(floats: u32, words: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_parts(floats as usize, words as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_surface_patches(key_low: u32, key_high: u32, count: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_surface_patches(key, count as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_surface_unload(key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_surface_unload(key))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_street_sides(key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_street_sides(key))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_body(
    handle: u32,
    key_low: u32,
    key_high: u32,
    boxes: u32,
    road: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_body(handle, key, boxes as usize, road != 0))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_body_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_body_unload(handle, key))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_cells(
    handle: u32,
    key_low: u32,
    key_high: u32,
    count: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_cells(handle, key, count as usize))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_cells_unload(handle: u32, key_low: u32, key_high: u32) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| state.roads_cells_unload(handle, key))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_place(
    handle: u32,
    id: i32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_plates: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_plates,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_place(handle, id, key, &at))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_unplace(handle: u32, id: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_unplace(handle, id))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_unplace_all(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_unplace_all(handle))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_add(
    handle: u32,
    id: i32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_add(handle, id, key, &at))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_remove(handle: u32, id: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_remove(handle, id))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_clear(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_clear(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_touch(
    handle: u32,
    min_cell_x: i32,
    min_cell_z: i32,
    max_cell_x: i32,
    max_cell_z: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.roads_touch(handle, [min_cell_x, min_cell_z, max_cell_x, max_cell_z])
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_report(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_report(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_view(handle: u32, exempt: u32, carry: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_view(handle, exempt as usize, carry))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_view_drop(handle: u32, view: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_view_drop(handle, view))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_fit(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_fit(handle, view, key, &at))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_clean(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    contact: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_clean(handle, view, key, &at, contact != 0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_overlap(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    enough: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_overlap(handle, view, key, &at, enough))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_describe(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    y_ldu: i32,
    rot: u32,
    surroundings: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    let at = RoadPose {
        x,
        z,
        y: y_ldu,
        rot,
    };
    STATE.with_borrow_mut(|state| state.roads_describe(handle, view, key, &at, surroundings != 0))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_snaps(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    preferred_rot: u32,
    direction: i32,
    cursor_x: i32,
    cursor_z: i32,
    turns: u32,
    fixed: u32,
    height: i32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_snaps(
            handle,
            view,
            key,
            preferred_rot,
            direction,
            [cursor_x, cursor_z],
            turns,
            [fixed, height as u32],
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_crossing(
    handle: u32,
    view: u32,
    key_low: u32,
    key_high: u32,
    cursor_x: i32,
    cursor_z: i32,
    cursor_y: i32,
    cursor_rot: u32,
    words: u32,
) -> i32 {
    let cursor = RoadPose {
        x: cursor_x,
        z: cursor_z,
        y: cursor_y,
        rot: cursor_rot,
    };
    STATE.with_borrow_mut(|state| {
        state.roads_crossing(
            handle,
            view,
            road_key(key_low, key_high),
            &cursor,
            words as usize,
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_resting(handle: u32, x: i32, z: i32, table_plates: i32) -> i32 {
    STATE.with_borrow_mut(|state| state.roads_resting(handle, x, z, table_plates))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_lift(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    rot: u32,
    footprints: u32,
    steps: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_lift(
            handle,
            key,
            [x, z],
            rot,
            [footprints as usize, steps as usize],
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_roads_refill(
    handle: u32,
    key_low: u32,
    key_high: u32,
    x: i32,
    z: i32,
    rot: u32,
    lifted: u32,
    plates: u32,
    steps: u32,
) -> i32 {
    let key = road_key(key_low, key_high);
    STATE.with_borrow_mut(|state| {
        state.roads_refill(
            handle,
            key,
            [x, z],
            rot,
            [lifted as usize, plates as usize, steps as usize],
        )
    })
}

#[cfg(test)]
mod tests {
    use lug_engine::roads::NO_STUD;

    use super::{RoadPose, OCCUPIED_SHIFT};
    use crate::state::tests::bytes_allocated_by;
    use crate::state::State;

    const PLATE_CELLS: usize = 32;
    const PLATE_HALF: i32 = 320;
    const ROAD: u32 = 1;
    const SIDEWALK_COLUMNS: usize = 6;
    const REPEATS: usize = 40;

    fn surface_words(sidewalk: bool) -> Vec<u32> {
        let mut words = Vec::new();
        for _row in 0..PLATE_CELLS {
            for column in 0..PLATE_CELLS {
                let studded = sidewalk
                    && !(SIDEWALK_COLUMNS..PLATE_CELLS - SIDEWALK_COLUMNS).contains(&column);
                words.extend_from_slice(&[
                    0,
                    if studded { 0 } else { NO_STUD as u32 },
                    (u32::from(!studded) * ROAD) | (1 << OCCUPIED_SHIFT),
                ]);
            }
        }
        words
    }

    fn stage_words(state: &mut State, words: &[u32]) {
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(words);
    }

    fn stage_floats(state: &mut State, floats: &[f64]) {
        state.floats(floats.len());
        state.floats[..floats.len()].copy_from_slice(floats);
    }

    fn place(state: &mut State, world: u32, id: i32, body: u64, at: [i32; 2], half: f64) {
        let (x, z) = (f64::from(at[0]), f64::from(at[1]));
        stage_floats(state, &[x - half, x + half, z - half, z + half]);
        let pose = RoadPose {
            x: at[0],
            z: at[1],
            y: 0,
            rot: 0,
        };
        assert_eq!(state.roads_place(world, id, body, &pose), 0);
    }

    fn ask_everything(state: &mut State, world: u32, view: u32) {
        for &(x, z, rot) in &[(0, 960, 0), (1280, 0, 1), (660, 660, 2), (-640, 20, 3)] {
            let pose = RoadPose { x, z, y: 0, rot };
            assert!(state.roads_snaps(world, view, 1, 0, 1, [x, z], 4, [0, 0]) >= 0);
            assert!(state.roads_snaps(world, view, 2, rot, -1, [x, z], 1, [1, 0]) >= 0);
            assert_eq!(state.roads_fit(world, view, 2, &pose), 0);
            assert!(state.roads_clean(world, view, 1, &pose, false) >= 0);
            assert!(state.roads_clean(world, view, 2, &pose, true) >= 0);
            assert!(state.roads_overlap(world, view, 1, &pose, u32::MAX) >= 0);
            assert!(state.roads_describe(world, view, 2, &pose, true) >= 0);
            assert!(state.roads_resting(world, x, z, 0) >= 0);
        }
        stage_words(state, &[21, 0, 400, 400, 0, 21, 0, 0, 0, 1, 0, 0, 1, 1, 0]);
        assert!(state.roads_lift(world, 20, [380, 380], 0, [2, 3]) > 0);
    }

    fn plates_roads_and_a_carry_view(state: &mut State) -> (u32, u32) {
        let world = state.roads_new() as u32;
        let road_plate = surface_words(false);
        stage_words(state, &road_plate);
        assert_eq!(
            state.roads_surface(1, [-PLATE_HALF, -PLATE_HALF], PLATE_CELLS, PLATE_CELLS),
            0
        );
        let sidewalked = surface_words(true);
        stage_words(state, &sidewalked);
        assert_eq!(
            state.roads_surface(2, [-PLATE_HALF, -PLATE_HALF], PLATE_CELLS, PLATE_CELLS),
            0
        );
        for (id, surface, at) in [(1, 1, [0, 0]), (2, 2, [640, 0]), (3, 1, [0, 640])] {
            let pose = RoadPose {
                x: at[0],
                z: at[1],
                y: 0,
                rot: 0,
            };
            assert_eq!(state.roads_add(world, id, surface, &pose), 0);
        }
        let half = f64::from(PLATE_HALF);
        stage_floats(state, &[-half, -half, half, half, 8.0]);
        assert_eq!(state.roads_body(world, 10, 1, true), 0);
        stage_floats(state, &[-40.0, -40.0, 40.0, 40.0, 96.0]);
        assert_eq!(state.roads_body(world, 11, 1, false), 0);
        for (id, at) in [(1, [0, 0]), (2, [640, 0]), (3, [0, 640])] {
            place(state, world, id, 10, at, half);
        }
        place(state, world, 4, 11, [400, 400], 40.0);
        let held: Vec<u32> = (0..4u32)
            .flat_map(|x| (0..4u32).flat_map(move |z| [x, z, 0, 24]))
            .collect();
        stage_words(state, &held);
        assert_eq!(state.roads_cells(world, 20, 16), 0);
        stage_words(state, &[0, 0, 0, 8, 1, 0, 0, 8, 0, 1, 0, 8, 1, 1, 0, 8]);
        assert_eq!(state.roads_cells(world, 21, 4), 0);
        stage_words(state, &[2]);
        let moved = state.roads_view(world, 1, 1280.0);
        assert!(moved > 0);
        (world, moved as u32)
    }

    #[test]
    fn answers_road_snaps_fits_meetings_resting_heights_and_lift_cover_allocating_nothing_once_warm(
    ) {
        let mut state = State::new(None);
        let (world, moved) = plates_roads_and_a_carry_view(&mut state);
        for _ in 0..REPEATS {
            ask_everything(&mut state, world, 0);
            ask_everything(&mut state, world, moved);
        }
        let ((), bytes) = bytes_allocated_by(|| {
            for _ in 0..REPEATS {
                ask_everything(&mut state, world, 0);
                ask_everything(&mut state, world, moved);
            }
        });
        assert_eq!(bytes, 0);
    }

    const HOVER_SWEEP_STEPS: i32 = 200;
    const HOVER_SWEEP_LDU: i32 = 20;

    fn fit_along_a_hover_sweep(state: &mut State, world: u32, steps: std::ops::Range<i32>) {
        for step in steps {
            let pose = RoadPose {
                x: step * HOVER_SWEEP_LDU,
                z: 320,
                y: 0,
                rot: 0,
            };
            assert_eq!(state.roads_fit(world, 0, 2, &pose), 0);
        }
    }

    #[test]
    fn fits_a_hover_sweep_on_past_the_roads_at_poses_never_fitted_before_without_allocating_once_it_has_swept_across_them(
    ) {
        let mut state = State::new(None);
        let (world, _) = plates_roads_and_a_carry_view(&mut state);
        let half = HOVER_SWEEP_STEPS / 2;
        fit_along_a_hover_sweep(&mut state, world, 0..half);
        let ((), bytes) = bytes_allocated_by(|| {
            fit_along_a_hover_sweep(&mut state, world, half..HOVER_SWEEP_STEPS);
        });
        assert_eq!(bytes, 0);
    }
}
