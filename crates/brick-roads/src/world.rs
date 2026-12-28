use std::rc::Rc;

use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};
use rustc_hash::FxHashMap;

use crate::fit::RoadFit;
use crate::lift::{shape_of, LiftCover, LiftRefill, LiftVerdict, RefillTile, Shape};
use crate::meeting::{RoadMeeting, Surroundings};
use crate::network::{RoadNetwork, RoadReport, Segment, Side};
use crate::placed::{cell_extent, FitSource, Nearby, NearbyNetwork, PlacedRoads, RoadPlacement};
use crate::snap::{
    overlapping_road_cells, road_snaps_near, RestingHeights, RoadSnap, SnapQuery, SnapScratch,
};
use crate::surface::{PoseError, RoadSurface, QUARTER_TURNS};
use crate::tops::{CellVolumes, PlacedPose, PlacedTops, TopBox, TopsBody};

pub const LIVE_VIEW: u32 = 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorldError {
    Pose(PoseError),
    UnknownBody,
    UnknownCells,
    UnknownView,
    UnknownPlacement,
    BadBody,
    BadRotation,
}

impl From<PoseError> for WorldError {
    fn from(error: PoseError) -> Self {
        WorldError::Pose(error)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heights {
    Resting { table_plates: i32 },
    Fixed { y_ldu: i32 },
}

struct Resting<'a> {
    tops: &'a PlacedTops,
    table_plates: i32,
}

impl RestingHeights for Resting<'_> {
    fn resting_y_ldu(&self, x: i32, z: i32) -> i32 {
        self.tops.resting_y_plates(x, z, self.table_plates) * PLATE_LDU
    }
}

struct Fixed(i32);

impl RestingHeights for Fixed {
    fn resting_y_ldu(&self, _: i32, _: i32) -> i32 {
        self.0
    }
}

struct View {
    roads: PlacedRoads,
    nearby: NearbyNetwork,
}

pub struct Pose {
    pub x: i32,
    pub z: i32,
    pub y_ldu: i32,
    pub rot: u8,
}

pub struct Footprint {
    pub cells: u64,
    pub x: i32,
    pub z: i32,
    pub rot: u32,
}

#[derive(Default)]
pub struct RoadWorld {
    bodies: FxHashMap<u64, Rc<TopsBody>>,
    cells: FxHashMap<u64, (CellVolumes, Shape)>,
    tops: PlacedTops,
    network: RoadNetwork,
    live: Vec<RoadPlacement>,
    live_roads: Option<PlacedRoads>,
    views: Vec<Option<View>>,
    scratch: SnapScratch,
    meeting: RoadMeeting,
    lift: LiftCover,
    refill: LiftRefill,
}

fn checked_rot(rot: u32) -> Result<u8, WorldError> {
    u8::try_from(rot)
        .ok()
        .filter(|&rot| rot < QUARTER_TURNS)
        .ok_or(WorldError::BadRotation)
}

impl RoadWorld {
    pub fn new() -> RoadWorld {
        RoadWorld::default()
    }

    pub fn body(&mut self, key: u64, boxes: Vec<TopBox>, road: bool) -> Result<(), WorldError> {
        let body = TopsBody::new(boxes, road).ok_or(WorldError::BadBody)?;
        self.bodies.insert(key, Rc::new(body));
        Ok(())
    }

    pub fn drop_body(&mut self, key: u64) {
        self.bodies.remove(&key);
    }

    pub fn cells(&mut self, key: u64, volumes: CellVolumes) -> Result<(), WorldError> {
        let count = volumes.cell_x.len();
        if volumes.cell_z.len() != count
            || volumes.bottom_ldu.len() != count
            || volumes.top_ldu.len() != count
        {
            return Err(WorldError::BadBody);
        }
        let shape = shape_of(&volumes);
        self.cells.insert(key, (volumes, shape));
        Ok(())
    }

    pub fn drop_cells(&mut self, key: u64) {
        self.cells.remove(&key);
    }

    pub fn place(&mut self, id: i32, body: u64, pose: &PlacedPose) -> Result<(), WorldError> {
        checked_rot(u32::from(pose.rot))?;
        let body = self
            .bodies
            .get(&body)
            .cloned()
            .ok_or(WorldError::UnknownBody)?;
        self.tops.place(id, body, pose);
        Ok(())
    }

    pub fn unplace(&mut self, id: i32) -> bool {
        self.tops.remove(id)
    }

    pub fn unplace_all(&mut self) {
        self.tops.clear();
    }

    fn placement(
        id: i32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
    ) -> Result<RoadPlacement, WorldError> {
        checked_rot(u32::from(pose.rot))?;
        Ok(RoadPlacement {
            id,
            x: pose.x,
            z: pose.z,
            y_ldu: pose.y_ldu,
            rot: pose.rot,
            surface: Rc::clone(surface),
        })
    }

    pub fn network_add(
        &mut self,
        id: i32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
    ) -> Result<(), WorldError> {
        let placement = Self::placement(id, surface, pose)?;
        self.network.add(&placement)?;
        self.live.push(placement);
        self.live_roads = None;
        Ok(())
    }

    pub fn network_remove(&mut self, id: i32) -> Result<(), WorldError> {
        if !self.network.remove(id) {
            return Err(WorldError::UnknownPlacement);
        }
        if let Some(rank) = self.live.iter().position(|placement| placement.id == id) {
            self.live.remove(rank);
        }
        self.live_roads = None;
        Ok(())
    }

    pub fn network_clear(&mut self) {
        self.network.clear();
        self.live.clear();
        self.live_roads = None;
    }

    pub fn network_touch(
        &mut self,
        min_cell_x: i32,
        min_cell_z: i32,
        max_cell_x: i32,
        max_cell_z: i32,
    ) {
        self.network
            .touch(min_cell_x, min_cell_z, max_cell_x, max_cell_z);
    }

    pub fn network_report(&mut self) -> RoadReport {
        let surroundings: &dyn Surroundings = &self.tops;
        self.network.report(Some(surroundings))
    }

    pub fn ends_road(&self, segment: &Segment) -> bool {
        let Some(placement) = self
            .live
            .iter()
            .find(|placement| placement.id == segment.placement)
        else {
            return false;
        };
        let Some(lowest) = placement.surface.lowest_road_top else {
            return false;
        };
        let lowest = lowest + i64::from(placement.y_ldu) * i64::from(SIXTEENTHS_PER_LDU);
        let extent = cell_extent(placement);
        let line = segment.line as f64;
        let on_outer_edge = match segment.side {
            Side::MinX => line == extent.min_x,
            Side::MaxX => line == extent.max_x,
            Side::MinZ => line == extent.min_z,
            Side::MaxZ => line == extent.max_z,
        };
        segment.top_sixteenths == lowest && on_outer_edge
    }

    pub fn view_new(&mut self, exempt: &[i32], carry: f64) -> u32 {
        let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
        let (mut min_z, mut max_z) = (f64::INFINITY, f64::NEG_INFINITY);
        let mut largest_side = 0.0f64;
        for placement in self
            .live
            .iter()
            .filter(|placement| exempt.contains(&placement.id))
        {
            let (x, z) = (f64::from(placement.x), f64::from(placement.z));
            min_x = min_x.min(x);
            max_x = max_x.max(x);
            min_z = min_z.min(z);
            max_z = max_z.max(z);
            let extent = cell_extent(placement);
            largest_side = largest_side
                .max(extent.max_x - extent.min_x)
                .max(extent.max_z - extent.min_z);
        }
        let origin_span = (max_x - min_x).max(max_z - min_z);
        let placements = self
            .live
            .iter()
            .filter(|placement| !exempt.contains(&placement.id))
            .cloned()
            .collect();
        let view = View {
            roads: PlacedRoads::of(placements),
            nearby: NearbyNetwork::new(origin_span + largest_side + carry),
        };
        let slot = match self.views.iter().position(Option::is_none) {
            Some(slot) => slot,
            None => {
                self.views.push(None);
                self.views.len() - 1
            }
        };
        self.views[slot] = Some(view);
        slot as u32 + 1
    }

    pub fn view_drop(&mut self, view: u32) {
        if let Some(slot) = (view as usize)
            .checked_sub(1)
            .and_then(|slot| self.views.get_mut(slot))
        {
            *slot = None;
        }
    }

    fn live_roads(&mut self) -> &PlacedRoads {
        self.live_roads
            .get_or_insert_with(|| PlacedRoads::of(self.live.clone()))
    }

    fn check_view(&self, view: u32) -> Result<(), WorldError> {
        if view == LIVE_VIEW {
            return Ok(());
        }
        let slot = view as usize - 1;
        match self.views.get(slot) {
            Some(Some(_)) => Ok(()),
            _ => Err(WorldError::UnknownView),
        }
    }

    fn with_view<T>(
        &mut self,
        view: u32,
        run: impl FnOnce(
            &PlacedRoads,
            &mut dyn FitSource,
            &PlacedTops,
            &mut SnapScratch,
            &mut RoadMeeting,
        ) -> Result<T, WorldError>,
    ) -> Result<T, WorldError> {
        self.check_view(view)?;
        if view == LIVE_VIEW {
            self.live_roads();
            let roads = self.live_roads.as_ref().ok_or(WorldError::UnknownView)?;
            return run(
                roads,
                &mut self.network,
                &self.tops,
                &mut self.scratch,
                &mut self.meeting,
            );
        }
        let Some(View { roads, nearby }) = self.views[view as usize - 1].as_mut() else {
            return Err(WorldError::UnknownView);
        };
        let mut source = Nearby {
            network: nearby,
            roads,
        };
        run(
            roads,
            &mut source,
            &self.tops,
            &mut self.scratch,
            &mut self.meeting,
        )
    }

    pub fn fit(
        &mut self,
        view: u32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
    ) -> Result<RoadFit, WorldError> {
        let probe = Self::placement(-1, surface, pose)?;
        self.with_view(view, |_, network, _, _, _| Ok(network.fit(&probe)?))
    }

    pub fn clean(
        &mut self,
        view: u32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
        contact: bool,
    ) -> Result<Option<RoadFit>, WorldError> {
        let probe = Self::placement(-1, surface, pose)?;
        self.with_view(view, |_, network, _, _, _| {
            Ok(if contact {
                network.clean_contact(&probe)?
            } else {
                network.clean_fit(&probe)?
            })
        })
    }

    pub fn overlap(
        &mut self,
        view: u32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
        enough: u32,
    ) -> Result<u32, WorldError> {
        let probe = Self::placement(-1, surface, pose)?;
        self.with_view(view, |roads, _, _, scratch, _| {
            Ok(overlapping_road_cells(roads, &probe, enough, scratch))
        })
    }

    pub fn describe(
        &mut self,
        view: u32,
        surface: &Rc<RoadSurface>,
        pose: &Pose,
        with_surroundings: bool,
    ) -> Result<&RoadMeeting, WorldError> {
        let probe = Self::placement(-1, surface, pose)?;
        self.with_view(view, |_, network, tops, _, meeting| {
            let surroundings: Option<&dyn Surroundings> =
                if with_surroundings { Some(tops) } else { None };
            Ok(network.describe(&probe, surroundings, meeting)?)
        })?;
        Ok(&self.meeting)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn snaps(
        &mut self,
        view: u32,
        surface: &Rc<RoadSurface>,
        preferred_rot: u32,
        direction: i64,
        cursor_x: i32,
        cursor_z: i32,
        turns: u32,
        heights: Heights,
    ) -> Result<&[RoadSnap], WorldError> {
        let preferred_rot = checked_rot(preferred_rot)?;
        let query = SnapQuery {
            surface,
            preferred_rot,
            direction,
            cursor_x: f64::from(cursor_x),
            cursor_z: f64::from(cursor_z),
            turns,
        };
        self.with_view(view, |roads, network, tops, scratch, _| {
            match heights {
                Heights::Resting { table_plates } => {
                    let resting = Resting { tops, table_plates };
                    road_snaps_near(roads, network, &resting, &query, scratch)?;
                }
                Heights::Fixed { y_ldu } => {
                    road_snaps_near(roads, network, &Fixed(y_ldu), &query, scratch)?;
                }
            }
            Ok(())
        })?;
        Ok(&self.scratch.snaps)
    }

    pub fn crossing_snaps(
        &mut self,
        view: u32,
        query: &crate::crossing::CrossingQuery<'_>,
        joins: &dyn Fn(brick_layout::LatticePose) -> u32,
    ) -> Result<Vec<crate::crossing::CrossingSnap>, WorldError> {
        self.with_view(view, |roads, _, _, _, _| {
            Ok(crate::crossing::crossing_snaps(roads, query, joins))
        })
    }

    pub fn resting_y_plates(&self, x: i32, z: i32, table_plates: i32) -> i32 {
        self.tops.resting_y_plates(x, z, table_plates)
    }

    pub fn lift_cover(
        &mut self,
        held: &Footprint,
        footprints: &[Footprint],
        steps: &[(i64, i64)],
        verdicts: &mut Vec<LiftVerdict>,
    ) -> Result<(), WorldError> {
        let (held_cells, held_shape) = self
            .cells
            .get(&held.cells)
            .ok_or(WorldError::UnknownCells)?;
        self.lift
            .cover_with(held_cells, held_shape, held.x, held.z, held.rot);
        for footprint in footprints {
            let (cells, shape) = self
                .cells
                .get(&footprint.cells)
                .ok_or(WorldError::UnknownCells)?;
            self.lift
                .add_footprint(cells, shape, footprint.x, footprint.z, footprint.rot);
        }
        verdicts.clear();
        for &(dx, dz) in steps {
            for f in 0..footprints.len() {
                verdicts.push(self.lift.verdict(f, dx, dz));
            }
        }
        Ok(())
    }

    pub fn lift_refill(
        &mut self,
        held: &Footprint,
        lifted: &[Footprint],
        plates: &[u64],
        steps: &[(i64, i64)],
    ) -> Result<Option<(usize, &[RefillTile])>, WorldError> {
        let cells = &self.cells;
        let of = |key: u64| cells.get(&key).ok_or(WorldError::UnknownCells);
        let refill = &mut self.refill;
        let (held_cells, _) = of(held.cells)?;
        refill.begin(held_cells, held.x, held.z, held.rot);
        for footprint in lifted {
            let (cells, shape) = of(footprint.cells)?;
            if !refill.hole(cells, shape, footprint.x, footprint.z, footprint.rot) {
                return Ok(None);
            }
        }
        for (plate, &key) in plates.iter().enumerate() {
            let (cells, shape) = of(key)?;
            refill.plate(plate, cells, shape);
        }
        Ok(refill.search(steps).map(|step| (step, refill.tiles())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snap::ANY_TURN;
    use crate::surface::{SurfaceCells, NO_STUD};

    fn road(id: u32, studs: usize) -> Rc<RoadSurface> {
        let n = studs * studs;
        let mut cells = SurfaceCells {
            top: vec![0; n],
            stud: vec![NO_STUD; n],
            road: vec![0u8; n],
            occupied: vec![1u8; n],
        };
        for r in 0..studs {
            for c in 0..studs {
                let i = r * studs + c;
                if (r % 32) >= 13 && (r % 32) < 19 {
                    cells.road[i] = 1;
                } else {
                    cells.stud[i] = 0;
                }
            }
        }
        Rc::new(RoadSurface::new(id, 0, 0, studs, studs, cells).unwrap())
    }

    fn block(id: i32, across: i32) -> Pose {
        Pose {
            x: (id % across) * 640,
            z: (id / across) * 640,
            y_ldu: 0,
            rot: 0,
        }
    }

    fn laid_block(straight: &Rc<RoadSurface>, count: i32) -> RoadWorld {
        let mut world = RoadWorld::new();
        for id in 0..count {
            world.network_add(id, straight, &block(id, 6)).unwrap();
            world.network_report();
        }
        world
    }

    fn held_over(world: &mut RoadWorld, view: u32, held: &Rc<RoadSurface>, at: i32) {
        let Pose { x, z, .. } = block(at, 6);
        world
            .snaps(
                view,
                held,
                0,
                1,
                x + 320,
                z + 320,
                ANY_TURN,
                Heights::Fixed { y_ldu: 0 },
            )
            .unwrap();
    }

    fn stand_beside(world: &mut RoadWorld, id: i32, min: [i32; 2]) {
        let wall = TopBox {
            min_x: 0.0,
            min_z: 0.0,
            max_x: 20.0,
            max_z: 40.0,
            rest_top: 24.0,
        };
        world.body(id as u64, vec![wall], false).unwrap();
        let [x, z] = min;
        let pose = PlacedPose {
            x,
            z,
            y_plates: 0,
            rot: 0,
            min_x: f64::from(x),
            max_x: f64::from(x + 20),
            min_z: f64::from(z),
            max_z: f64::from(z + 40),
        };
        world.place(id, id as u64, &pose).unwrap();
        world.network_touch(
            x.div_euclid(20),
            z.div_euclid(20),
            (x + 19).div_euclid(20),
            (z + 39).div_euclid(20),
        );
    }

    #[test]
    fn sees_the_walls_beside_a_road_laid_half_a_stud_off_the_grid_and_no_wall_past_its_corner() {
        let tile = SurfaceCells {
            top: vec![128; 4],
            stud: vec![NO_STUD; 4],
            road: vec![1; 4],
            occupied: vec![1; 4],
        };
        let tile = Rc::new(RoadSurface::new(1, 0, 0, 2, 2, tile).unwrap());
        let half_off = Pose {
            x: 10,
            z: 0,
            y_ldu: 0,
            rot: 0,
        };
        let mut world = RoadWorld::new();
        stand_beside(&mut world, 1, [-10, 0]);
        stand_beside(&mut world, 2, [50, 40]);
        let meeting = world.describe(LIVE_VIEW, &tile, &half_off, true).unwrap();
        assert_eq!(
            (meeting.rows, meeting.partner[0], meeting.ends[0]),
            (1, 1, 2)
        );

        world.network_add(3, &tile, &half_off).unwrap();
        assert_eq!(world.network_report().flush_cells, 2);
        stand_beside(&mut world, 4, [60, 0]);
        assert_eq!(world.network_report().flush_cells, 4);
    }

    #[test]
    fn grows_the_snap_memo_in_the_search_that_needs_it_and_not_when_roads_are_laid_or_a_view_opens()
    {
        let straight = road(1, 32);
        let mut world = laid_block(&straight, 36);
        let view = world.view_new(&[0], 0.0);
        world.view_drop(view);
        assert_eq!(world.scratch.memo_slots(), 0);

        held_over(&mut world, LIVE_VIEW, &straight, 14);
        let placed = world.scratch.memo_slots();
        assert!(placed > 0);

        held_over(&mut world, LIVE_VIEW, &road(2, 192), 14);
        let held = world.scratch.memo_slots();
        assert!(held > placed);
        let view = world.view_new(&[1], 0.0);
        world.view_drop(view);
        assert_eq!(world.scratch.memo_slots(), held);
    }

    #[test]
    fn leaves_the_snap_memo_as_grown_while_roads_are_laid_and_taken_up_after_a_wide_layout_is_held()
    {
        let straight = road(1, 32);
        let mut world = laid_block(&straight, 36);
        held_over(&mut world, LIVE_VIEW, &road(2, 192), 14);
        let grown = world.scratch.memo_slots();
        assert!(grown > 0);

        for id in 0..36 {
            world.network_remove(id).unwrap();
            world.network_report();
            assert_eq!(world.scratch.memo_slots(), grown);
        }
        for id in 0..36 {
            world.network_add(id, &straight, &block(id, 6)).unwrap();
            world.network_report();
            assert_eq!(world.scratch.memo_slots(), grown);
        }
        world.network_clear();
        world.network_report();
        assert_eq!(world.scratch.memo_slots(), grown);
    }

    #[test]
    fn grows_the_snap_memo_for_the_roads_laid_since_in_the_next_search_that_needs_room() {
        let straight = road(1, 32);
        let mut world = RoadWorld::new();
        for (id, at) in [(0, 0), (1, 1)] {
            world.network_add(id, &straight, &block(at, 6)).unwrap();
        }
        held_over(&mut world, LIVE_VIEW, &straight, 0);
        let few = world.scratch.memo_slots();
        assert!(few > 0);

        for id in 2..38 {
            world
                .network_add(id, &straight, &block(id + 60, 6))
                .unwrap();
            world.network_report();
        }
        assert_eq!(world.scratch.memo_slots(), few);

        held_over(&mut world, LIVE_VIEW, &straight, 74);
        let many = world.scratch.memo_slots();
        assert!(many > few);
        let mut laid_at_once = RoadWorld::new();
        for (id, at) in [(0, 0), (1, 1)]
            .into_iter()
            .chain((2..38).map(|id| (id, id + 60)))
        {
            laid_at_once
                .network_add(id, &straight, &block(at, 6))
                .unwrap();
        }
        held_over(&mut laid_at_once, LIVE_VIEW, &straight, 74);
        assert_eq!(laid_at_once.scratch.memo_slots(), many);

        for id in 2..38 {
            world.network_remove(id).unwrap();
            world.network_report();
        }
        held_over(&mut world, LIVE_VIEW, &straight, 0);
        assert_eq!(world.scratch.memo_slots(), many);
    }

    #[test]
    fn keeps_the_snap_memo_it_has_when_a_road_layout_is_picked_up_again_after_road_edits() {
        let straight = road(1, 32);
        let layout = road(2, 192);
        let mut world = laid_block(&straight, 36);
        held_over(&mut world, LIVE_VIEW, &layout, 14);
        let grown = world.scratch.memo_slots();
        let filled = world.scratch.memo_filled();
        assert!(filled > 0);

        for id in 6..36 {
            world.network_remove(id).unwrap();
            world.network_report();
        }
        assert_eq!(world.scratch.memo_filled(), filled);
        held_over(&mut world, LIVE_VIEW, &layout, 2);
        let view = world.view_new(&[0], 0.0);
        held_over(&mut world, view, &straight, 2);
        world.view_drop(view);
        assert_eq!(world.scratch.memo_slots(), grown);
        assert!(world.scratch.memo_filled() >= filled);
    }
}
