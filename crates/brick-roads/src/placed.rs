use std::rc::Rc;

use crate::fit::RoadFit;
use crate::meeting::{RoadMeeting, Surroundings};
use crate::network::RoadNetwork;
use crate::surface::{cos_of, sin_of, PoseError, RoadSurface, HALF_STUD, STUD};

const BUCKET_LDU: f64 = 32.0 * STUD as f64;
const BUCKET_SPAN: i64 = 1 << 21;
const SERVE_REACH_LDU: f64 = 2.0 * STUD as f64;
const COVERING_CELLS: usize = 80_000;

#[derive(Clone)]
pub struct RoadPlacement {
    pub id: i32,
    pub x: i32,
    pub z: i32,
    pub y_ldu: i32,
    pub rot: u8,
    pub surface: Rc<RoadSurface>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CellExtent {
    pub min_x: f64,
    pub max_x: f64,
    pub min_z: f64,
    pub max_z: f64,
}

impl CellExtent {
    pub fn is_finite(&self) -> bool {
        self.min_x.is_finite()
            && self.max_x.is_finite()
            && self.min_z.is_finite()
            && self.max_z.is_finite()
    }

    pub fn overlaps(&self, min_x: f64, max_x: f64, min_z: f64, max_z: f64) -> bool {
        min_x < self.max_x && max_x > self.min_x && min_z < self.max_z && max_z > self.min_z
    }
}

fn corner_step(count: usize) -> usize {
    count.saturating_sub(1).max(1)
}

pub(crate) fn cell_extent_of(surface: &RoadSurface, x: f64, z: f64, rot: u8) -> CellExtent {
    let cos = cos_of(rot) as f64;
    let sin = sin_of(rot) as f64;
    let half = HALF_STUD as f64;
    let mut extent = CellExtent {
        min_x: f64::INFINITY,
        max_x: f64::NEG_INFINITY,
        min_z: f64::INFINITY,
        max_z: f64::NEG_INFINITY,
    };
    let mut row = 0;
    while row < surface.rows {
        let mut column = 0;
        while column < surface.columns {
            let local_x = (surface.min_x + column as i64 * STUD + HALF_STUD) as f64;
            let local_z = (surface.min_z + row as i64 * STUD + HALF_STUD) as f64;
            let centre_x = x + cos * local_x + sin * local_z;
            let centre_z = z - sin * local_x + cos * local_z;
            extent.min_x = extent.min_x.min(centre_x - half);
            extent.max_x = extent.max_x.max(centre_x + half);
            extent.min_z = extent.min_z.min(centre_z - half);
            extent.max_z = extent.max_z.max(centre_z + half);
            column += corner_step(surface.columns);
        }
        row += corner_step(surface.rows);
    }
    extent
}

pub fn cell_extent(placement: &RoadPlacement) -> CellExtent {
    cell_extent_of(
        &placement.surface,
        f64::from(placement.x),
        f64::from(placement.z),
        placement.rot,
    )
}

fn bucket_of(ldu: f64) -> i64 {
    (ldu / BUCKET_LDU).floor() as i64
}

fn bucket_key(bucket_x: i64, bucket_z: i64) -> i64 {
    (bucket_x + BUCKET_SPAN / 2) * BUCKET_SPAN + (bucket_z + BUCKET_SPAN / 2)
}

#[derive(Default)]
pub(crate) struct RoadIndex {
    keys: Vec<i64>,
    starts: Vec<u32>,
    members: Vec<u32>,
}

impl RoadIndex {
    pub fn of(extents: &[CellExtent]) -> RoadIndex {
        let mut entries: Vec<(i64, u32)> = Vec::new();
        for (placement, extent) in extents.iter().enumerate() {
            if !extent.is_finite() {
                continue;
            }
            for bx in bucket_of(extent.min_x)..=bucket_of(extent.max_x) {
                for bz in bucket_of(extent.min_z)..=bucket_of(extent.max_z) {
                    entries.push((bucket_key(bx, bz), placement as u32));
                }
            }
        }
        entries.sort_unstable();
        let mut index = RoadIndex::default();
        for (e, &(key, placement)) in entries.iter().enumerate() {
            if index.keys.last() != Some(&key) {
                index.keys.push(key);
                index.starts.push(e as u32);
            }
            index.members.push(placement);
        }
        index.starts.push(entries.len() as u32);
        index
    }

    pub fn near(&self, min_x: f64, max_x: f64, min_z: f64, max_z: f64, out: &mut Vec<u32>) {
        out.clear();
        if !(min_x.is_finite() && max_x.is_finite() && min_z.is_finite() && max_z.is_finite()) {
            return;
        }
        for bx in bucket_of(min_x)..=bucket_of(max_x) {
            for bz in bucket_of(min_z)..=bucket_of(max_z) {
                let Ok(bucket) = self.keys.binary_search(&bucket_key(bx, bz)) else {
                    continue;
                };
                let (from, to) = (self.starts[bucket], self.starts[bucket + 1]);
                out.extend_from_slice(&self.members[from as usize..to as usize]);
            }
        }
    }
}

pub(crate) trait FitSource {
    fn fit(&mut self, candidate: &RoadPlacement) -> Result<RoadFit, PoseError>;
    fn clean_fit(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError>;
    fn clean_contact(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError>;
    fn describe(
        &mut self,
        candidate: &RoadPlacement,
        surroundings: Option<&dyn Surroundings>,
        into: &mut RoadMeeting,
    ) -> Result<(), PoseError>;
}

impl FitSource for RoadNetwork {
    fn fit(&mut self, candidate: &RoadPlacement) -> Result<RoadFit, PoseError> {
        RoadNetwork::fit(self, candidate)
    }

    fn clean_fit(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        RoadNetwork::clean_fit(self, candidate)
    }

    fn clean_contact(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        RoadNetwork::clean_contact(self, candidate)
    }

    fn describe(
        &mut self,
        candidate: &RoadPlacement,
        surroundings: Option<&dyn Surroundings>,
        into: &mut RoadMeeting,
    ) -> Result<(), PoseError> {
        RoadNetwork::describe(self, candidate, surroundings, into)
    }
}

pub(crate) struct PlacedRoads {
    pub placements: Vec<RoadPlacement>,
    pub extents: Vec<CellExtent>,
    pub index: RoadIndex,
}

impl PlacedRoads {
    pub fn of(placements: Vec<RoadPlacement>) -> PlacedRoads {
        let extents: Vec<CellExtent> = placements.iter().map(cell_extent).collect();
        let index = RoadIndex::of(&extents);
        PlacedRoads {
            placements,
            extents,
            index,
        }
    }
}

pub(crate) struct NearbyNetwork {
    network: RoadNetwork,
    margin: f64,
    region: CellExtent,
    filled: bool,
    covers_recorded: bool,
    near: Vec<u32>,
    picked: Vec<u32>,
}

impl NearbyNetwork {
    pub fn new(margin: f64) -> NearbyNetwork {
        NearbyNetwork {
            network: RoadNetwork::new(),
            margin,
            region: CellExtent {
                min_x: 0.0,
                max_x: 0.0,
                min_z: 0.0,
                max_z: 0.0,
            },
            filled: false,
            covers_recorded: false,
            near: Vec::new(),
            picked: Vec::new(),
        }
    }

    pub fn serving(
        &mut self,
        roads: &PlacedRoads,
        candidate: &RoadPlacement,
    ) -> Result<&mut RoadNetwork, PoseError> {
        if self.covers_recorded {
            return Ok(&mut self.network);
        }
        let query = cell_extent(candidate);
        if !query.min_x.is_finite() || self.serves(&query) {
            return Ok(&mut self.network);
        }
        self.refill(roads, &query)?;
        Ok(&mut self.network)
    }

    fn serves(&self, query: &CellExtent) -> bool {
        let region = &self.region;
        self.filled
            && query.min_x - SERVE_REACH_LDU >= region.min_x
            && query.max_x + SERVE_REACH_LDU <= region.max_x
            && query.min_z - SERVE_REACH_LDU >= region.min_z
            && query.max_z + SERVE_REACH_LDU <= region.max_z
    }

    fn refill(&mut self, roads: &PlacedRoads, query: &CellExtent) -> Result<(), PoseError> {
        let grow = self.margin.max(SERVE_REACH_LDU);
        self.region = CellExtent {
            min_x: query.min_x - grow,
            max_x: query.max_x + grow,
            min_z: query.min_z - grow,
            max_z: query.max_z + grow,
        };
        self.filled = true;
        let region = self.region;
        roads.index.near(
            region.min_x,
            region.max_x,
            region.min_z,
            region.max_z,
            &mut self.near,
        );
        self.picked.clear();
        for &p in &self.near {
            if roads.extents[p as usize].overlaps(
                region.min_x,
                region.max_x,
                region.min_z,
                region.max_z,
            ) {
                self.picked.push(p);
            }
        }
        self.picked.sort_unstable();
        self.picked.dedup();
        let cells: usize = self
            .picked
            .iter()
            .map(|&p| roads.placements[p as usize].surface.present_cells)
            .sum();
        self.network.clear();
        if cells >= COVERING_CELLS {
            for placement in &roads.placements {
                self.network.add(placement)?;
            }
            self.covers_recorded = true;
            return Ok(());
        }
        for &p in &self.picked {
            self.network.add(&roads.placements[p as usize])?;
        }
        Ok(())
    }
}

pub(crate) struct Nearby<'a> {
    pub network: &'a mut NearbyNetwork,
    pub roads: &'a PlacedRoads,
}

impl FitSource for Nearby<'_> {
    fn fit(&mut self, candidate: &RoadPlacement) -> Result<RoadFit, PoseError> {
        self.network.serving(self.roads, candidate)?.fit(candidate)
    }

    fn clean_fit(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        self.network
            .serving(self.roads, candidate)?
            .clean_fit(candidate)
    }

    fn clean_contact(&mut self, candidate: &RoadPlacement) -> Result<Option<RoadFit>, PoseError> {
        self.network
            .serving(self.roads, candidate)?
            .clean_contact(candidate)
    }

    fn describe(
        &mut self,
        candidate: &RoadPlacement,
        surroundings: Option<&dyn Surroundings>,
        into: &mut RoadMeeting,
    ) -> Result<(), PoseError> {
        self.network
            .serving(self.roads, candidate)?
            .describe(candidate, surroundings, into)
    }
}
