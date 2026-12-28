use rustc_hash::{FxHashMap, FxHashSet};

use crate::ids::{PartKey, PlacementId};
use crate::pose::LatticePose;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};

const HALF_CELL: i32 = STUD_SIXTEENTHS / 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlatTop {
    pub cell_x: i32,
    pub cell_z: i32,
    pub top: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Block {
    pub cell_x: i32,
    pub cell_z: i32,
    pub across: [i32; 4],
    pub bottom: i32,
    pub top: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rest {
    Untouched,
    Tips,
    Rests,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestError {
    UnknownPart(PartKey),
    UnknownPlacement(PlacementId),
    PlacedTwice(PlacementId),
    PartPlaced(PartKey),
    BadBlock(usize),
    PoseOutOfReach(LatticePose),
}

#[derive(Debug, Clone, Copy)]
struct Footing {
    cell_x: i32,
    cell_z: i32,
    bottom: i32,
    area: [i32; 4],
}

#[derive(Debug, Default)]
struct Shape {
    tops: Box<[FlatTop]>,
    footings: Box<[Footing]>,
    bottoms: Box<[i32]>,
    weight: i128,
    moment: [i128; 2],
    placed: u32,
    released: bool,
}

#[derive(Debug, Clone, Copy)]
struct Top {
    top: i32,
    owner: PlacementId,
}

const FOOTING_BUCKET_CELLS: i32 = 16;

#[derive(Debug)]
struct FootingBounds {
    stood: Box<[(i32, i32, i32)]>,
    min: (i32, i32),
    max: (i32, i32),
}

fn footing_bucket(cell: i32) -> i32 {
    cell.div_euclid(FOOTING_BUCKET_CELLS)
}

fn buckets_of(min: (i32, i32), max: (i32, i32)) -> impl Iterator<Item = (i32, i32)> {
    (footing_bucket(min.0)..=footing_bucket(max.0))
        .flat_map(move |x| (footing_bucket(min.1)..=footing_bucket(max.1)).map(move |z| (x, z)))
}

#[derive(Debug, Default)]
pub struct RestFaces {
    shapes: FxHashMap<PartKey, Shape>,
    placed: FxHashMap<PlacementId, (PartKey, LatticePose)>,
    cells: FxHashMap<(i32, i32), Vec<Top>>,
    footings: FxHashMap<PlacementId, FootingBounds>,
    footing_buckets: FxHashMap<(i32, i32), Vec<PlacementId>>,
    footings_dirty: Vec<PlacementId>,
    marked: FxHashSet<PlacementId>,
    withheld: FxHashSet<PlacementId>,
    corners: Vec<[i64; 2]>,
    hull: Vec<[i64; 2]>,
    under: Vec<PlacementId>,
}

fn world_cell(pose: LatticePose, cell_x: i32, cell_z: i32) -> Option<(i32, i32)> {
    let (x, _, z) = pose.place((
        cell_x * STUD_SIXTEENTHS + HALF_CELL,
        0,
        cell_z * STUD_SIXTEENTHS + HALF_CELL,
    ))?;
    Some((x.div_euclid(STUD_SIXTEENTHS), z.div_euclid(STUD_SIXTEENTHS)))
}

fn reach(pose: LatticePose) -> Result<(i32, i32, i32), RestError> {
    pose.origin_sixteenths()
        .ok_or(RestError::PoseOutOfReach(pose))
}

fn posed_area(pose: LatticePose, area: [i32; 4]) -> Option<[i32; 4]> {
    let (ax, _, az) = pose.place((area[0], 0, area[1]))?;
    let (bx, _, bz) = pose.place((area[2], 0, area[3]))?;
    Some([ax.min(bx), az.min(bz), ax.max(bx), az.max(bz)])
}

fn turned(turn: QuarterTurn, x: i128, z: i128) -> (i128, i128) {
    let cos = i128::from(turn.cos());
    let sin = i128::from(turn.sin());
    (cos * x + sin * z, -sin * x + cos * z)
}

fn cross(o: [i64; 2], a: [i64; 2], b: [i64; 2]) -> i128 {
    let ax = i128::from(a[0] - o[0]);
    let az = i128::from(a[1] - o[1]);
    let bx = i128::from(b[0] - o[0]);
    let bz = i128::from(b[1] - o[1]);
    ax * bz - az * bx
}

fn convex_hull(points: &mut [[i64; 2]], hull: &mut Vec<[i64; 2]>) {
    points.sort_unstable();
    hull.clear();
    for &point in points.iter() {
        while hull.len() >= 2 && cross(hull[hull.len() - 2], hull[hull.len() - 1], point) <= 0 {
            hull.pop();
        }
        hull.push(point);
    }
    let lower = hull.len() + 1;
    for &point in points.iter().rev().skip(1) {
        while hull.len() >= lower && cross(hull[hull.len() - 2], hull[hull.len() - 1], point) <= 0 {
            hull.pop();
        }
        hull.push(point);
    }
    hull.pop();
}

fn holds(hull: &[[i64; 2]], scale: i128, point: [i128; 2]) -> bool {
    if hull.len() < 3 {
        return false;
    }
    (0..hull.len()).all(|i| {
        let a = hull[i];
        let b = hull[(i + 1) % hull.len()];
        let ex = i128::from(b[0] - a[0]);
        let ez = i128::from(b[1] - a[1]);
        let px = point[0] - scale * i128::from(a[0]);
        let pz = point[1] - scale * i128::from(a[1]);
        ex * pz - ez * px >= 0
    })
}

impl Shape {
    fn of(tops: &[FlatTop], blocks: &[Block]) -> Result<Shape, RestError> {
        let mut lowest: FxHashMap<(i32, i32), Footing> = FxHashMap::default();
        let mut weight = 0_i128;
        let mut moment = [0_i128; 2];
        for (index, block) in blocks.iter().enumerate() {
            let [x0, z0, x1, z1] = block.across;
            let inside = |v: i32| (0..=STUD_SIXTEENTHS).contains(&v);
            if !(inside(x0) && inside(z0) && inside(x1) && inside(z1)) || x1 < x0 || z1 < z0 {
                return Err(RestError::BadBlock(index));
            }
            if x1 == x0 || z1 == z0 || block.top <= block.bottom {
                continue;
            }
            let ox = block.cell_x * STUD_SIXTEENTHS;
            let oz = block.cell_z * STUD_SIXTEENTHS;
            let area = [ox + x0, oz + z0, ox + x1, oz + z1];
            let w =
                i128::from(x1 - x0) * i128::from(z1 - z0) * i128::from(block.top - block.bottom);
            weight += w;
            moment[0] += w * i128::from(area[0] + area[2]);
            moment[1] += w * i128::from(area[1] + area[3]);
            let footing = lowest
                .entry((block.cell_x, block.cell_z))
                .or_insert(Footing {
                    cell_x: block.cell_x,
                    cell_z: block.cell_z,
                    bottom: block.bottom,
                    area,
                });
            if block.bottom < footing.bottom {
                footing.bottom = block.bottom;
                footing.area = area;
            } else if block.bottom == footing.bottom {
                footing.area = [
                    footing.area[0].min(area[0]),
                    footing.area[1].min(area[1]),
                    footing.area[2].max(area[2]),
                    footing.area[3].max(area[3]),
                ];
            }
        }
        let mut footings: Vec<Footing> = lowest.into_values().collect();
        footings.sort_unstable_by_key(|footing| (footing.cell_z, footing.cell_x));
        let mut bottoms: Vec<i32> = footings.iter().map(|footing| footing.bottom).collect();
        bottoms.sort_unstable();
        bottoms.dedup();
        Ok(Shape {
            tops: tops.into(),
            footings: footings.into(),
            bottoms: bottoms.into(),
            weight,
            moment,
            placed: 0,
            released: false,
        })
    }
}

impl RestFaces {
    pub fn load(
        &mut self,
        part: PartKey,
        tops: &[FlatTop],
        blocks: &[Block],
    ) -> Result<(), RestError> {
        if self.shapes.get(&part).is_some_and(|shape| shape.placed > 0) {
            return Err(RestError::PartPlaced(part));
        }
        let shape = Shape::of(tops, blocks)?;
        self.shapes.insert(part, shape);
        Ok(())
    }

    pub fn unload(&mut self, part: PartKey) -> Result<bool, RestError> {
        match self.shapes.get_mut(&part) {
            None => Ok(false),
            Some(shape) if shape.placed > 0 => {
                shape.released = true;
                Ok(true)
            }
            Some(_) => Ok(self.shapes.remove(&part).is_some()),
        }
    }

    pub fn loaded(&self, part: PartKey) -> bool {
        self.shapes.get(&part).is_some_and(|shape| !shape.released)
    }

    pub fn insert(
        &mut self,
        placement: PlacementId,
        part: PartKey,
        pose: LatticePose,
    ) -> Result<(), RestError> {
        let (_, base, _) = reach(pose)?;
        if self.placed.contains_key(&placement) {
            return Err(RestError::PlacedTwice(placement));
        }
        let shape = self
            .shapes
            .get_mut(&part)
            .filter(|shape| !shape.released)
            .ok_or(RestError::UnknownPart(part))?;
        let posed = shape
            .tops
            .iter()
            .map(|face| {
                Some((
                    world_cell(pose, face.cell_x, face.cell_z)?,
                    base.checked_add(face.top)?,
                ))
            })
            .collect::<Option<Vec<_>>>()
            .ok_or(RestError::PoseOutOfReach(pose))?;
        shape.placed += 1;
        for (cell, top) in posed {
            self.cells.entry(cell).or_default().push(Top {
                top,
                owner: placement,
            });
        }
        self.mark(placement);
        self.placed.insert(placement, (part, pose));
        Ok(())
    }

    pub fn withhold(&mut self, placements: impl IntoIterator<Item = PlacementId>) {
        self.withheld.clear();
        self.withheld.extend(placements);
    }

    pub fn placement(&self, placement: PlacementId) -> Option<(PartKey, LatticePose)> {
        if self.withheld.contains(&placement) {
            return None;
        }
        self.placed.get(&placement).copied()
    }

    fn mark(&mut self, placement: PlacementId) {
        if self.marked.insert(placement) {
            self.footings_dirty.push(placement);
        }
    }

    fn drop_footings(&mut self, placement: PlacementId) {
        let Some(bounds) = self.footings.remove(&placement) else {
            return;
        };
        for bucket in buckets_of(bounds.min, bounds.max) {
            if let Some(near) = self.footing_buckets.get_mut(&bucket) {
                if let Some(at) = near.iter().position(|&other| other == placement) {
                    near.swap_remove(at);
                }
                if near.is_empty() {
                    self.footing_buckets.remove(&bucket);
                }
            }
        }
    }

    fn refresh_footings(&mut self) {
        let mut dirty = std::mem::take(&mut self.footings_dirty);
        for &placement in &dirty {
            self.drop_footings(placement);
            let Some(&(part, pose)) = self.placed.get(&placement) else {
                continue;
            };
            let Some(shape) = self.shapes.get(&part) else {
                continue;
            };
            let Ok((_, base, _)) = reach(pose) else {
                continue;
            };
            let mut stood: Vec<(i32, i32, i32)> = shape
                .footings
                .iter()
                .filter_map(|footing| {
                    let (x, z) = world_cell(pose, footing.cell_x, footing.cell_z)?;
                    Some((x, z, base.checked_add(footing.bottom)?))
                })
                .collect();
            let Some(&(x0, z0, _)) = stood.first() else {
                continue;
            };
            stood.sort_unstable();
            let mut min = (x0, z0);
            let mut max = min;
            for &(x, z, _) in &stood {
                min = (min.0.min(x), min.1.min(z));
                max = (max.0.max(x), max.1.max(z));
            }
            for bucket in buckets_of(min, max) {
                self.footing_buckets
                    .entry(bucket)
                    .or_default()
                    .push(placement);
            }
            self.footings.insert(
                placement,
                FootingBounds {
                    stood: stood.into(),
                    min,
                    max,
                },
            );
        }
        dirty.clear();
        self.marked.clear();
        self.footings_dirty = dirty;
    }

    pub fn standing_on(&mut self, placement: PlacementId, out: &mut Vec<PlacementId>) {
        self.refresh_footings();
        let Some((part, pose)) = self.placement(placement) else {
            return;
        };
        let Some(shape) = self.shapes.get(&part) else {
            return;
        };
        let Ok((_, base, _)) = reach(pose) else {
            return;
        };
        let mut tops: Vec<(i32, i32, i32)> = shape
            .tops
            .iter()
            .filter_map(|face| {
                let cell = world_cell(pose, face.cell_x, face.cell_z)?;
                Some((cell.0, cell.1, base.checked_add(face.top)?))
            })
            .collect();
        let Some(first) = tops.first().copied() else {
            return;
        };
        tops.sort_unstable();
        let mut min = (first.0, first.1);
        let mut max = min;
        for &(x, z, _) in &tops {
            min = (min.0.min(x), min.1.min(z));
            max = (max.0.max(x), max.1.max(z));
        }
        let start = out.len();
        for bucket in buckets_of(min, max) {
            let Some(near) = self.footing_buckets.get(&bucket) else {
                continue;
            };
            for &other in near {
                if other == placement
                    || self.withheld.contains(&other)
                    || out[start..].contains(&other)
                {
                    continue;
                }
                let Some(bounds) = self.footings.get(&other) else {
                    continue;
                };
                if bounds.max.0 < min.0
                    || bounds.min.0 > max.0
                    || bounds.max.1 < min.1
                    || bounds.min.1 > max.1
                {
                    continue;
                }
                let rests = bounds
                    .stood
                    .iter()
                    .any(|footing| tops.binary_search(footing).is_ok());
                if rests {
                    out.push(other);
                }
            }
        }
    }

    pub fn remove(&mut self, placement: PlacementId) -> Result<(), RestError> {
        let (part, pose) = self
            .placed
            .remove(&placement)
            .ok_or(RestError::UnknownPlacement(placement))?;
        let Some(shape) = self.shapes.get_mut(&part) else {
            return Err(RestError::UnknownPart(part));
        };
        shape.placed -= 1;
        for face in shape.tops.iter() {
            let Some(cell) = world_cell(pose, face.cell_x, face.cell_z) else {
                continue;
            };
            if let Some(tops) = self.cells.get_mut(&cell) {
                tops.retain(|top| top.owner != placement);
                if tops.is_empty() {
                    self.cells.remove(&cell);
                }
            }
        }
        if self.marked.insert(placement) {
            self.footings_dirty.push(placement);
        }
        if shape.released && shape.placed == 0 {
            self.shapes.remove(&part);
        }
        Ok(())
    }

    pub fn clear(&mut self) {
        self.placed.clear();
        self.cells.clear();
        self.footings.clear();
        self.footing_buckets.clear();
        self.footings_dirty.clear();
        self.marked.clear();
        self.withheld.clear();
        self.shapes.retain(|_, shape| !shape.released);
        for shape in self.shapes.values_mut() {
            shape.placed = 0;
        }
    }

    pub fn placed(&self, placement: PlacementId) -> Option<(PartKey, LatticePose)> {
        self.placement(placement)
    }

    pub fn rests(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        except: Option<PlacementId>,
        owners: &mut Vec<PlacementId>,
    ) -> Result<Rest, RestError> {
        self.rests_on(part, pose, |owner| Some(owner) != except, owners)
    }

    pub fn rests_among(
        &mut self,
        placement: PlacementId,
        among: impl Fn(PlacementId) -> bool,
    ) -> bool {
        let Some((part, pose)) = self.placement(placement) else {
            return false;
        };
        let mut owners = std::mem::take(&mut self.under);
        let rest = self.rests_on(
            part,
            pose,
            |owner| owner != placement && among(owner),
            &mut owners,
        );
        self.under = owners;
        rest == Ok(Rest::Rests)
    }

    pub fn stands_on(&mut self, placement: PlacementId) -> &[PlacementId] {
        if self.rests_among(placement, |_| true) {
            &self.under
        } else {
            &[]
        }
    }

    pub fn resting_on(&mut self, owner: PlacementId, out: &mut Vec<PlacementId>) {
        out.clear();
        self.standing_on(owner, out);
        out.retain(|&above| {
            self.rests_among(above, |_| true) && self.under.binary_search(&owner).is_ok()
        });
    }

    fn rests_on(
        &mut self,
        part: PartKey,
        pose: LatticePose,
        carries: impl Fn(PlacementId) -> bool,
        owners: &mut Vec<PlacementId>,
    ) -> Result<Rest, RestError> {
        owners.clear();
        self.corners.clear();
        let (ox, base, oz) = reach(pose)?;
        let shape = self.shapes.get(&part).ok_or(RestError::UnknownPart(part))?;
        let past_reach = RestError::PoseOutOfReach(pose);
        for footing in shape.footings.iter() {
            let cell = world_cell(pose, footing.cell_x, footing.cell_z).ok_or(past_reach)?;
            let Some(tops) = self.cells.get(&cell) else {
                continue;
            };
            let bottom = base.checked_add(footing.bottom).ok_or(past_reach)?;
            let before = owners.len();
            owners.extend(
                tops.iter()
                    .filter(|top| {
                        top.top == bottom
                            && carries(top.owner)
                            && !self.withheld.contains(&top.owner)
                    })
                    .map(|top| top.owner),
            );
            if owners.len() == before {
                continue;
            }
            let [x0, z0, x1, z1] = posed_area(pose, footing.area)
                .ok_or(past_reach)?
                .map(i64::from);
            self.corners
                .extend_from_slice(&[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
        }
        if owners.is_empty() {
            return Ok(Rest::Untouched);
        }
        owners.sort_unstable();
        owners.dedup();
        if shape.weight == 0 {
            return Ok(Rest::Rests);
        }
        let scale = 2 * shape.weight;
        let (mx, mz) = turned(pose.turn, shape.moment[0], shape.moment[1]);
        let centre = [mx + scale * i128::from(ox), mz + scale * i128::from(oz)];
        convex_hull(&mut self.corners, &mut self.hull);
        Ok(if holds(&self.hull, scale, centre) {
            Rest::Rests
        } else {
            Rest::Tips
        })
    }

    pub fn levels(
        &self,
        part: PartKey,
        window: LatticePose,
        cells: i32,
        plates: i32,
        except: Option<PlacementId>,
        out: &mut Vec<i32>,
    ) -> Result<(), RestError> {
        out.clear();
        reach(window)?;
        let past_reach = RestError::PoseOutOfReach(window);
        let shape = self.shapes.get(&part).ok_or(RestError::UnknownPart(part))?;
        let Some(first) = shape.footings.first() else {
            return Ok(());
        };
        let start = world_cell(window, first.cell_x, first.cell_z).ok_or(past_reach)?;
        let (mut x0, mut z0, mut x1, mut z1) = (start.0, start.1, start.0, start.1);
        for footing in shape.footings.iter() {
            let (x, z) = world_cell(window, footing.cell_x, footing.cell_z).ok_or(past_reach)?;
            x0 = x0.min(x);
            z0 = z0.min(z);
            x1 = x1.max(x);
            z1 = z1.max(z);
        }
        let low = window.y_plates.checked_sub(plates).ok_or(past_reach)?;
        let high = window.y_plates.checked_add(plates).ok_or(past_reach)?;
        let span = |low: i32, high: i32| Some((low.checked_sub(cells)?, high.checked_add(cells)?));
        let (x_low, x_high) = span(x0, x1).ok_or(past_reach)?;
        let (z_low, z_high) = span(z0, z1).ok_or(past_reach)?;
        for z in z_low..=z_high {
            for x in x_low..=x_high {
                let Some(tops) = self.cells.get(&(x, z)) else {
                    continue;
                };
                let standing =
                    |top: &&Top| Some(top.owner) != except && !self.withheld.contains(&top.owner);
                for top in tops.iter().filter(standing) {
                    for &bottom in shape.bottoms.iter() {
                        let rise = top.top - bottom;
                        if rise.rem_euclid(PLATE_SIXTEENTHS) != 0 {
                            continue;
                        }
                        let level = rise.div_euclid(PLATE_SIXTEENTHS);
                        if (low..=high).contains(&level) {
                            out.push(level);
                        }
                    }
                }
            }
        }
        out.sort_unstable();
        out.dedup();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLATE: i32 = PLATE_SIXTEENTHS;
    const FULL: [i32; 4] = [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS];
    const TILE: PartKey = PartKey(1);
    const FIGURE: PartKey = PartKey(2);
    const BEAM: PartKey = PartKey(3);

    fn tops(cells: &[(i32, i32)], top: i32) -> Vec<FlatTop> {
        cells
            .iter()
            .map(|&(cell_x, cell_z)| FlatTop {
                cell_x,
                cell_z,
                top,
            })
            .collect()
    }

    fn column(cell_x: i32, cell_z: i32, bottom: i32, top: i32) -> Block {
        Block {
            cell_x,
            cell_z,
            across: FULL,
            bottom,
            top,
        }
    }

    fn platform() -> RestFaces {
        let mut faces = RestFaces::default();
        let cells = [(0, 0), (1, 0), (0, 1), (1, 1)];
        let blocks: Vec<Block> = cells
            .iter()
            .map(|&(x, z)| column(x, z, 0, 3 * PLATE))
            .collect();
        faces.load(TILE, &tops(&cells, 3 * PLATE), &blocks).unwrap();
        let figure = [
            column(0, 0, 0, 5 * PLATE),
            column(1, 0, 0, 5 * PLATE),
            column(0, 0, 5 * PLATE, 12 * PLATE),
            column(1, 0, 5 * PLATE, 12 * PLATE),
        ];
        faces.load(FIGURE, &[], &figure).unwrap();
        let beam: Vec<Block> = (0..8).map(|x| column(x, 0, 0, PLATE)).collect();
        faces.load(BEAM, &[], &beam).unwrap();
        faces
    }

    fn pose(x: i32, z: i32, y_plates: i32, turn: QuarterTurn) -> LatticePose {
        LatticePose::new(x, z, y_plates, turn)
    }

    #[test]
    fn moving_a_group_many_times_marks_each_placement_once_until_the_next_check() {
        let mut faces = platform();
        let group: Vec<PlacementId> = (0..4).map(PlacementId).collect();
        for (&id, x) in group.iter().zip((0..).step_by(40)) {
            faces
                .insert(id, TILE, pose(x, 0, 0, QuarterTurn::R0))
                .unwrap();
        }
        for step in 0..100 {
            let dx = if step % 2 == 0 { 20 } else { -20 };
            for &id in &group {
                let (part, at) = faces.placement(id).unwrap();
                faces.remove(id).unwrap();
                faces
                    .insert(id, part, pose(at.x + dx, at.z, at.y_plates, at.turn))
                    .unwrap();
            }
        }
        let marked_before_the_check = faces.footings_dirty.len();
        let mut standing = Vec::new();
        faces.standing_on(group[0], &mut standing);
        assert_eq!(
            (marked_before_the_check, faces.footings_dirty.len()),
            (group.len(), 0)
        );
    }

    #[test]
    fn a_figure_stands_on_a_flat_top_only_at_its_exact_height() {
        let mut faces = platform();
        faces
            .insert(PlacementId(7), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        let mut owners = Vec::new();
        let on = faces
            .rests(FIGURE, pose(0, 0, 3, QuarterTurn::R0), None, &mut owners)
            .unwrap();
        assert_eq!((on, owners.clone()), (Rest::Rests, vec![PlacementId(7)]));
        for y_plates in [2, 4] {
            let off = faces
                .rests(
                    FIGURE,
                    pose(0, 0, y_plates, QuarterTurn::R0),
                    None,
                    &mut owners,
                )
                .unwrap();
            assert_eq!((off, owners.is_empty()), (Rest::Untouched, true));
        }
    }

    #[test]
    fn turning_the_platform_and_the_figure_together_keeps_the_verdict() {
        for turn in QuarterTurn::ALL {
            let mut faces = platform();
            faces
                .insert(PlacementId(1), TILE, pose(40, -20, 2, turn))
                .unwrap();
            let mut owners = Vec::new();
            let mut verdicts = Vec::new();
            for dz in -3..=3 {
                for dx in -3..=3 {
                    let (tx, tz) = turn.rotate(dx * 20, dz * 20);
                    let held = pose(40 + tx, -20 + tz, 5, turn);
                    verdicts.push(faces.rests(FIGURE, held, None, &mut owners).unwrap());
                }
            }
            let mut reference = platform();
            reference
                .insert(PlacementId(1), TILE, pose(0, 0, 2, QuarterTurn::R0))
                .unwrap();
            let mut expected = Vec::new();
            for dz in -3..=3 {
                for dx in -3..=3 {
                    let held = pose(dx * 20, dz * 20, 5, QuarterTurn::R0);
                    expected.push(reference.rests(FIGURE, held, None, &mut owners).unwrap());
                }
            }
            assert_eq!(verdicts, expected, "turned by {turn:?}");
            assert!(expected.contains(&Rest::Rests));
            assert!(expected.contains(&Rest::Untouched));
        }
    }

    #[test]
    fn a_beam_tips_off_unless_its_middle_is_over_what_it_touches() {
        let mut faces = platform();
        faces
            .insert(PlacementId(3), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        let mut owners = Vec::new();
        let one_end = faces
            .rests(
                BEAM,
                pose(-20 * 7, 0, 3, QuarterTurn::R0),
                None,
                &mut owners,
            )
            .unwrap();
        assert_eq!(
            (one_end, owners.clone()),
            (Rest::Tips, vec![PlacementId(3)])
        );
        let short_of_middle = faces
            .rests(
                BEAM,
                pose(-20 * 5, 0, 3, QuarterTurn::R0),
                None,
                &mut owners,
            )
            .unwrap();
        assert_eq!(short_of_middle, Rest::Tips);
        let middle_on_edge = faces
            .rests(
                BEAM,
                pose(-20 * 4, 0, 3, QuarterTurn::R0),
                None,
                &mut owners,
            )
            .unwrap();
        assert_eq!(middle_on_edge, Rest::Rests);
        faces
            .insert(PlacementId(4), TILE, pose(20 * 6, 0, 0, QuarterTurn::R0))
            .unwrap();
        let bridged = faces
            .rests(BEAM, pose(0, 0, 3, QuarterTurn::R0), None, &mut owners)
            .unwrap();
        assert_eq!(
            (bridged, owners.clone()),
            (Rest::Rests, vec![PlacementId(3), PlacementId(4)])
        );
    }

    #[test]
    fn refuses_a_pose_past_its_reach_when_placing_resting_or_listing_levels_and_rests_at_the_last_stud_in_reach(
    ) {
        let reach_ldu = crate::units::REACH_SIXTEENTHS / crate::units::SIXTEENTHS_PER_LDU;
        let edge = reach_ldu - reach_ldu % crate::units::STUD_LDU;
        let far = pose(1 << 30, 0, 3, QuarterTurn::R0);
        let mut owners = Vec::new();
        let mut levels = Vec::new();
        let mut at_origin = platform();
        at_origin
            .insert(PlacementId(7), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        let on_origin = at_origin
            .rests(FIGURE, pose(0, 0, 3, QuarterTurn::R0), None, &mut owners)
            .unwrap();
        let mut faces = platform();
        faces
            .insert(PlacementId(7), TILE, pose(edge, 0, 0, QuarterTurn::R0))
            .unwrap();
        assert_eq!(
            faces.insert(PlacementId(8), TILE, far),
            Err(RestError::PoseOutOfReach(far))
        );
        assert_eq!(
            faces.remove(PlacementId(8)),
            Err(RestError::UnknownPlacement(PlacementId(8)))
        );
        assert_eq!(
            faces.rests(FIGURE, far, None, &mut owners),
            Err(RestError::PoseOutOfReach(far))
        );
        assert_eq!(
            faces.levels(FIGURE, far, 1, 4, None, &mut levels),
            Err(RestError::PoseOutOfReach(far))
        );
        let tall = pose(edge, 0, 3, QuarterTurn::R0);
        assert_eq!(
            faces.levels(FIGURE, tall, 1, i32::MAX, None, &mut levels),
            Err(RestError::PoseOutOfReach(tall))
        );
        let on_edge = faces.rests(FIGURE, tall, None, &mut owners).unwrap();
        assert_eq!(
            (on_origin, on_edge, owners),
            (Rest::Rests, Rest::Rests, vec![PlacementId(7)])
        );
    }

    #[test]
    fn a_placement_never_rests_on_itself_and_removing_it_takes_its_tops() {
        let mut faces = platform();
        faces
            .insert(PlacementId(9), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        let mut owners = Vec::new();
        let held = pose(0, 0, 3, QuarterTurn::R0);
        let excepted = faces
            .rests(FIGURE, held, Some(PlacementId(9)), &mut owners)
            .unwrap();
        assert_eq!(excepted, Rest::Untouched);
        faces.remove(PlacementId(9)).unwrap();
        assert_eq!(
            faces.rests(FIGURE, held, None, &mut owners).unwrap(),
            Rest::Untouched
        );
        assert!(faces.cells.is_empty());
        assert_eq!(
            faces.remove(PlacementId(9)),
            Err(RestError::UnknownPlacement(PlacementId(9)))
        );
    }

    fn scattered(random: &mut u64, below: i32) -> i32 {
        *random ^= *random << 13;
        *random ^= *random >> 7;
        *random ^= *random << 17;
        (*random % below as u64) as i32
    }

    fn sorted(mut ids: Vec<PlacementId>) -> Vec<PlacementId> {
        ids.sort_unstable();
        ids
    }

    fn assert_reads_alike(
        withheld: &mut RestFaces,
        taken: &mut RestFaces,
        random: &mut u64,
        count: u32,
    ) -> usize {
        let mut resting = 0;
        for id in (0..=count).map(PlacementId) {
            assert_eq!(withheld.placement(id), taken.placement(id));
            assert_eq!(withheld.placed(id), taken.placed(id));
            let [mut left, mut right] = [Vec::new(), Vec::new()];
            withheld.standing_on(id, &mut left);
            taken.standing_on(id, &mut right);
            assert_eq!(sorted(left), sorted(right), "standing on {id:?}");
            let [mut left, mut right] = [Vec::new(), Vec::new()];
            withheld.resting_on(id, &mut left);
            taken.resting_on(id, &mut right);
            assert_eq!(sorted(left), sorted(right), "resting on {id:?}");
            assert_eq!(
                withheld.rests_among(id, |owner| owner.0 % 3 != 0),
                taken.rests_among(id, |owner| owner.0 % 3 != 0)
            );
        }
        for _ in 0..40 {
            let part = [TILE, FIGURE, BEAM][scattered(random, 3) as usize];
            let at = scattered_pose(random);
            let except = Some(PlacementId(scattered(random, 2 * count as i32) as u32))
                .filter(|except| except.0 < count);
            let [mut left, mut right] = [Vec::new(), Vec::new()];
            let rest = withheld.rests(part, at, except, &mut left);
            assert_eq!(rest, taken.rests(part, at, except, &mut right));
            assert_eq!(left, right, "{part:?} at {at:?}");
            resting += usize::from(rest == Ok(Rest::Rests));
            let [mut left, mut right] = [Vec::new(), Vec::new()];
            assert_eq!(
                withheld.levels(part, at, 2, 6, except, &mut left),
                taken.levels(part, at, 2, 6, except, &mut right)
            );
            assert_eq!(left, right, "levels of {part:?} at {at:?}");
        }
        resting
    }

    fn scattered_pose(random: &mut u64) -> LatticePose {
        let turn = QuarterTurn::ALL[scattered(random, 4) as usize];
        let [x, z] = [(); 2].map(|()| 20 * (scattered(random, 13) - 6));
        pose(x, z, 3 * scattered(random, 4), turn)
    }

    #[test]
    fn withholding_placements_reads_like_taking_them_out_until_the_next_group_is_withheld() {
        let mut random = 0x10_2e_77_u64;
        let mut resting = 0;
        for _ in 0..200 {
            let count = 4 + scattered(&mut random, 30) as u32;
            let [mut withheld, mut standing] = [platform(), platform()];
            let mut placed = Vec::new();
            for id in (0..count).map(PlacementId) {
                let part = [TILE, TILE, FIGURE, BEAM][scattered(&mut random, 4) as usize];
                let at = scattered_pose(&mut random);
                withheld.insert(id, part, at).unwrap();
                standing.insert(id, part, at).unwrap();
                placed.push((id, part, at));
            }
            for groups in (0..4).rev() {
                let gone: Vec<_> = placed
                    .iter()
                    .copied()
                    .filter(|_| groups > 0 && scattered(&mut random, 3) == 0)
                    .collect();
                for &(id, ..) in &gone {
                    standing.remove(id).unwrap();
                }
                let unplaced = PlacementId(count + 5);
                withheld.withhold(gone.iter().map(|&(id, ..)| id).chain([unplaced]));
                resting += assert_reads_alike(&mut withheld, &mut standing, &mut random, count);
                for (id, part, at) in gone {
                    standing.insert(id, part, at).unwrap();
                }
            }
        }
        assert!(resting > 1000, "only {resting} rested");
    }

    #[test]
    fn a_withheld_platform_carries_nothing_while_the_ones_beside_it_still_do() {
        let mut faces = platform();
        let [floor, deck, figure, beside] = [1, 2, 3, 4].map(PlacementId);
        let flat = |x, y_plates| pose(x, 0, y_plates, QuarterTurn::R0);
        faces.insert(floor, TILE, flat(0, 0)).unwrap();
        faces.insert(deck, TILE, flat(0, 3)).unwrap();
        faces.insert(figure, FIGURE, flat(0, 6)).unwrap();
        faces.insert(beside, TILE, flat(200, 0)).unwrap();
        let mut seen = |withheld: &[PlacementId]| {
            faces.withhold(withheld.iter().copied());
            let mut owners = Vec::new();
            let carried = [(0, 3), (0, 6), (200, 3)].map(|(x, y_plates)| {
                faces
                    .rests(FIGURE, flat(x, y_plates), None, &mut owners)
                    .unwrap()
                    == Rest::Rests
            });
            let mut levels = Vec::new();
            faces
                .levels(FIGURE, flat(0, 3), 0, 6, None, &mut levels)
                .unwrap();
            let mut on_deck = Vec::new();
            faces.resting_on(deck, &mut on_deck);
            (carried, levels, on_deck, faces.rests_among(deck, |_| true))
        };
        let all = ([true, true, true], vec![3, 6], vec![figure], true);
        assert_eq!(seen(&[]), all);
        assert_eq!(seen(&[deck]), ([true, false, true], vec![3], vec![], false));
        assert_eq!(
            seen(&[floor]),
            ([false, true, true], vec![6], vec![figure], false)
        );
        assert_eq!(
            seen(&[floor, deck]),
            ([false, false, true], vec![], vec![], false)
        );
        assert_eq!(
            seen(&[deck, figure]),
            ([true, false, true], vec![3], vec![], false)
        );
        assert_eq!(seen(&[]), all);
    }

    #[test]
    fn withholding_placements_leaves_their_footings_in_order() {
        let mut faces = platform();
        faces
            .insert(PlacementId(1), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        faces
            .insert(PlacementId(2), FIGURE, pose(0, 0, 3, QuarterTurn::R0))
            .unwrap();
        let mut standing = Vec::new();
        faces.standing_on(PlacementId(1), &mut standing);
        for _ in 0..3 {
            faces.withhold([PlacementId(2)]);
            faces.withhold([]);
        }
        assert_eq!(
            (standing, faces.footings_dirty.len()),
            (vec![PlacementId(2)], 0)
        );
    }

    #[test]
    fn proposes_every_level_where_a_footing_meets_a_top_in_the_window() {
        let mut faces = platform();
        faces
            .insert(PlacementId(1), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        faces
            .insert(PlacementId(2), TILE, pose(200, 0, 4, QuarterTurn::R0))
            .unwrap();
        let mut levels = Vec::new();
        faces
            .levels(
                FIGURE,
                pose(0, 0, 5, QuarterTurn::R0),
                3,
                6,
                None,
                &mut levels,
            )
            .unwrap();
        assert_eq!(levels, vec![3]);
        faces
            .levels(
                FIGURE,
                pose(160, 0, 5, QuarterTurn::R0),
                3,
                6,
                None,
                &mut levels,
            )
            .unwrap();
        assert_eq!(levels, vec![7]);
        faces
            .levels(
                FIGURE,
                pose(160, 0, 5, QuarterTurn::R0),
                3,
                1,
                None,
                &mut levels,
            )
            .unwrap();
        assert!(levels.is_empty());
    }

    #[test]
    fn keeps_a_placed_shape_and_refuses_bad_staging() {
        let mut faces = platform();
        faces
            .insert(PlacementId(1), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        assert_eq!(faces.load(TILE, &[], &[]), Err(RestError::PartPlaced(TILE)));
        assert_eq!(
            faces.insert(PlacementId(1), FIGURE, pose(0, 0, 0, QuarterTurn::R0)),
            Err(RestError::PlacedTwice(PlacementId(1)))
        );
        let outside = Block {
            across: [0, 0, STUD_SIXTEENTHS + 1, STUD_SIXTEENTHS],
            ..column(0, 0, 0, PLATE)
        };
        assert_eq!(
            faces.load(PartKey(5), &[], &[outside]),
            Err(RestError::BadBlock(0))
        );
        faces.clear();
        assert_eq!(faces.unload(TILE), Ok(true));
    }

    #[test]
    fn releases_a_placed_shape_with_its_last_placement() {
        let mut faces = platform();
        let at = pose(0, 0, 0, QuarterTurn::R0);
        faces.insert(PlacementId(1), TILE, at).unwrap();
        faces
            .insert(PlacementId(2), TILE, pose(200, 0, 0, QuarterTurn::R0))
            .unwrap();
        assert_eq!(faces.unload(TILE), Ok(true));
        assert!(!faces.loaded(TILE));
        assert_eq!(
            faces.insert(PlacementId(3), TILE, at),
            Err(RestError::UnknownPart(TILE))
        );
        let mut owners = Vec::new();
        let on_tile = pose(0, 0, 3, QuarterTurn::R0);
        assert_eq!(
            faces.rests(FIGURE, on_tile, None, &mut owners),
            Ok(Rest::Rests)
        );
        faces.remove(PlacementId(1)).unwrap();
        assert_eq!(
            faces.rests(FIGURE, on_tile, None, &mut owners),
            Ok(Rest::Untouched)
        );
        assert_eq!(faces.load(TILE, &[], &[]), Err(RestError::PartPlaced(TILE)));
        faces.remove(PlacementId(2)).unwrap();
        assert_eq!(faces.unload(TILE), Ok(false));
        assert_eq!(faces.load(TILE, &[], &[]), Ok(()));
    }

    #[test]
    fn clear_drops_the_shapes_released_while_placed() {
        let mut faces = platform();
        faces
            .insert(PlacementId(1), TILE, pose(0, 0, 0, QuarterTurn::R0))
            .unwrap();
        assert_eq!(faces.unload(TILE), Ok(true));
        faces.clear();
        assert_eq!(faces.unload(TILE), Ok(false));
    }

    #[test]
    fn clear_forgets_who_was_withheld() {
        let mut faces = platform();
        let at = pose(0, 0, 0, QuarterTurn::R0);
        faces.withhold([PlacementId(1)]);
        faces.clear();
        faces.insert(PlacementId(1), TILE, at).unwrap();
        assert_eq!(faces.placement(PlacementId(1)), Some((TILE, at)));
    }
}
