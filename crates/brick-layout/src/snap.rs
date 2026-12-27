use std::cmp::Ordering;
use std::collections::BTreeMap;

use brick_math::trig::planar_length;
use brick_math::zeta16;

use crate::connector::Connector;
use crate::exact_pose::{Pose, COEFFICIENTS, HEADINGS};
use crate::ids::PlacementId;
use crate::mating::{Mates, PoseLattice};
use crate::pose::LatticePose;
use crate::units::{CHUNK_LDU, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};

pub const CANDIDATES: usize = 16;
const CELL_SIXTEENTHS: f64 = (CHUNK_LDU * SIXTEENTHS_PER_LDU) as f64;
const HALF_TURN: u8 = HEADINGS / 2;
const FARTHEST_SCREEN_BOUND: f64 = 4096.0 * STUD_SIXTEENTHS as f64;

type Point = (i64, [i64; COEFFICIENTS]);
type Cell = (i64, i64);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnapQuery {
    pub cursor: Pose,
    pub anchor: Option<usize>,
    pub reach: f64,
    pub reach_behind: f64,
    pub rise: i64,
    pub target: Option<(PlacementId, u32)>,
    pub screen: Option<ScreenReach>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScreenReach {
    pub x_to_x: f64,
    pub z_to_x: f64,
    pub x_to_y: f64,
    pub z_to_y: f64,
    pub px: f64,
}

impl ScreenReach {
    fn px_of(&self, dx: f64, dz: f64) -> f64 {
        planar_length(
            self.x_to_x * dx + self.z_to_x * dz,
            self.x_to_y * dx + self.z_to_y * dz,
        )
    }

    fn ground_bound(&self) -> f64 {
        let (a, b, c, d) = (self.x_to_x, self.z_to_x, self.x_to_y, self.z_to_y);
        let xx = a * a + c * c;
        let zz = b * b + d * d;
        let xz = a * b + c * d;
        let half = (xx + zz) / 2.0;
        let spread = planar_length((xx - zz) / 2.0, xz);
        let least = (half - spread).max(0.0).sqrt();
        if least > 0.0 {
            (self.px / least).min(FARTHEST_SCREEN_BOUND)
        } else {
            FARTHEST_SCREEN_BOUND
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OverQuery {
    pub cursor: Pose,
    pub anchor: Option<usize>,
    pub reach: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Candidate {
    pub pose: Pose,
    pub held: u32,
    pub placement: PlacementId,
    pub target: u32,
    pub joins: u32,
    pub gap: f64,
    pub turned: u8,
}

const NO_CANDIDATE: Candidate = Candidate {
    pose: Pose::IDENTITY,
    held: 0,
    placement: PlacementId(0),
    target: 0,
    joins: 0,
    gap: 0.0,
    turned: 0,
};

fn rank(a: &Candidate, b: &Candidate) -> Ordering {
    a.gap
        .total_cmp(&b.gap)
        .then(a.turned.cmp(&b.turned))
        .then(a.held.cmp(&b.held))
        .then(a.placement.cmp(&b.placement))
        .then(a.target.cmp(&b.target))
        .then(a.pose.heading().cmp(&b.pose.heading()))
}

fn rank_over(free: &Pose, anchor: Option<usize>, a: &Candidate, b: &Candidate) -> Ordering {
    let off_level = |row: &Candidate| (row.pose.height() - free.height()).abs();
    let off_anchor = |row: &Candidate| anchor != Some(row.held as usize);
    off_level(a)
        .cmp(&off_level(b))
        .then(b.joins.cmp(&a.joins))
        .then(off_anchor(a).cmp(&off_anchor(b)))
        .then(a.turned.cmp(&b.turned))
        .then(rank(a, b))
}

pub(crate) struct Candidates {
    rows: [Candidate; CANDIDATES],
    len: usize,
}

impl Default for Candidates {
    fn default() -> Self {
        Self {
            rows: [NO_CANDIDATE; CANDIDATES],
            len: 0,
        }
    }
}

impl Candidates {
    pub(crate) fn as_slice(&self) -> &[Candidate] {
        &self.rows[..self.len]
    }

    fn clear(&mut self) {
        self.len = 0;
    }

    fn ranks_below_every_slot(&self, gap: f64) -> bool {
        self.len == CANDIDATES && gap > self.rows[CANDIDATES - 1].gap
    }

    fn offer(&mut self, candidate: Candidate, rank: impl Fn(&Candidate, &Candidate) -> Ordering) {
        if let Some(same) = self.rows[..self.len]
            .iter()
            .position(|row| row.pose == candidate.pose)
        {
            if rank(&candidate, &self.rows[same]).is_ge() {
                return;
            }
            self.rows.copy_within(same + 1..self.len, same);
            self.len -= 1;
        }
        let at = self.rows[..self.len].partition_point(|row| rank(row, &candidate).is_lt());
        if at >= CANDIDATES {
            return;
        }
        let kept = self.len.min(CANDIDATES - 1);
        self.rows.copy_within(at..kept, at + 1);
        self.rows[at] = candidate;
        self.len = kept + 1;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaceError {
    Placed(PlacementId),
    UnknownKind(u16),
}

fn plan(position: &[i64; COEFFICIENTS]) -> [f64; 2] {
    let at = zeta16::to_studs(position);
    [at.x, at.z]
}

fn cell_of(at: f64) -> i64 {
    (at / CELL_SIXTEENTHS).floor() as i64
}

fn cell(at: [f64; 2]) -> Cell {
    (cell_of(at[0]), cell_of(at[1]))
}

fn point_of(frame: &Pose) -> Point {
    (frame.height(), frame.position())
}

fn turned_by(from: u8, to: u8) -> u8 {
    let steps = (to + HEADINGS - from) % HEADINGS;
    steps.min(HEADINGS - steps)
}

fn turn_between(held: u8, placed: u8) -> i64 {
    i64::from(held) - i64::from(placed)
}

#[derive(Default)]
pub(crate) struct ConnectorWorld {
    placement: Vec<PlacementId>,
    index: Vec<u32>,
    connector: Vec<Option<Connector>>,
    plan: Vec<[f64; 2]>,
    mated: Vec<u32>,
    free: Vec<u32>,
    by_placement: BTreeMap<PlacementId, Vec<u32>>,
    by_point: BTreeMap<Point, Vec<u32>>,
    free_by_cell: BTreeMap<Cell, Vec<u32>>,
}

impl ConnectorWorld {
    pub(crate) fn place(
        &mut self,
        mates: &Mates,
        placement: PlacementId,
        connectors: &[Connector],
    ) -> Result<(), PlaceError> {
        if self.by_placement.contains_key(&placement) {
            return Err(PlaceError::Placed(placement));
        }
        if let Some(unknown) = connectors
            .iter()
            .find(|connector| usize::from(connector.kind.0) >= mates.len())
        {
            return Err(PlaceError::UnknownKind(unknown.kind.0));
        }
        let mut rows = Vec::with_capacity(connectors.len());
        for (index, connector) in connectors.iter().enumerate() {
            let row = self.allocate(placement, index, *connector);
            self.mate_at(mates, row, 1);
            rows.push(row);
        }
        self.by_placement.insert(placement, rows);
        Ok(())
    }

    pub(crate) fn unplace(&mut self, mates: &Mates, placement: PlacementId) -> bool {
        let Some(rows) = self.by_placement.remove(&placement) else {
            return false;
        };
        for row in rows {
            self.mate_at(mates, row, -1);
            self.deallocate(row);
        }
        true
    }

    pub(crate) fn clear(&mut self) {
        *self = ConnectorWorld::default();
    }

    pub(crate) fn free_connectors(&self) -> impl Iterator<Item = (PlacementId, u32)> + '_ {
        self.by_placement
            .iter()
            .flat_map(move |(&placement, rows)| {
                rows.iter()
                    .filter(move |&&row| self.mated[row as usize] == 0)
                    .map(move |&row| (placement, self.index[row as usize]))
            })
    }

    fn allocate(&mut self, placement: PlacementId, index: usize, connector: Connector) -> u32 {
        let at = plan(&connector.frame.position());
        let row = match self.free.pop() {
            Some(row) => {
                let slot = row as usize;
                self.placement[slot] = placement;
                self.index[slot] = index as u32;
                self.connector[slot] = Some(connector);
                self.plan[slot] = at;
                self.mated[slot] = 0;
                row
            }
            None => {
                let row = self.connector.len() as u32;
                self.placement.push(placement);
                self.index.push(index as u32);
                self.connector.push(Some(connector));
                self.plan.push(at);
                self.mated.push(0);
                row
            }
        };
        self.by_point
            .entry(point_of(&connector.frame))
            .or_default()
            .push(row);
        self.free_by_cell.entry(cell(at)).or_default().push(row);
        row
    }

    fn deallocate(&mut self, row: u32) {
        let slot = row as usize;
        let Some(connector) = self.connector[slot].take() else {
            return;
        };
        remove_row(&mut self.by_point, point_of(&connector.frame), row);
        if self.mated[slot] == 0 {
            remove_row(&mut self.free_by_cell, cell(self.plan[slot]), row);
        }
        self.mated[slot] = 0;
        self.free.push(row);
    }

    fn mate_at(&mut self, mates: &Mates, row: u32, change: i32) {
        let Some(connector) = self.connector[row as usize] else {
            return;
        };
        let partners: Vec<u32> = self
            .by_point
            .get(&point_of(&connector.frame))
            .into_iter()
            .flatten()
            .copied()
            .filter(|&other| self.mate(mates, row, &connector, other))
            .collect();
        for other in partners {
            self.count_mate(row, change);
            self.count_mate(other, change);
        }
    }

    fn mate(&self, mates: &Mates, row: u32, connector: &Connector, other: u32) -> bool {
        let other_slot = other as usize;
        if other == row || self.placement[other_slot] == self.placement[row as usize] {
            return false;
        }
        self.connector[other_slot].is_some_and(|placed| {
            placed.group == connector.group
                && mates.mate(
                    connector.kind,
                    placed.kind,
                    turn_between(connector.frame.heading(), placed.frame.heading()),
                )
        })
    }

    fn count_mate(&mut self, row: u32, change: i32) {
        let slot = row as usize;
        let was = self.mated[slot];
        let now = was.saturating_add_signed(change);
        self.mated[slot] = now;
        let at = cell(self.plan[slot]);
        if was == 0 && now > 0 {
            remove_row(&mut self.free_by_cell, at, row);
        } else if was > 0 && now == 0 {
            self.free_by_cell.entry(at).or_default().push(row);
        }
    }

    pub(crate) fn lattice_joins(
        &self,
        mates: &Mates,
        held: &[Connector],
        cursor: LatticePose,
        reach: i64,
    ) -> Vec<(LatticePose, u32)> {
        let mut poses: Vec<LatticePose> = Vec::new();
        let mut seen = rustc_hash::FxHashSet::default();
        let per_ldu = f64::from(SIXTEENTHS_PER_LDU);
        let cx = f64::from(cursor.x);
        let cz = f64::from(cursor.z);
        let low = cell([(cx - reach as f64) * per_ldu, (cz - reach as f64) * per_ldu]);
        let high = cell([(cx + reach as f64) * per_ldu, (cz + reach as f64) * per_ldu]);
        let width = high.0.saturating_sub(low.0).saturating_add(1);
        let mut rows: Vec<&Vec<u32>> = Vec::new();
        if width <= self.free_by_cell.len() as i64 {
            for x in low.0..=high.0 {
                rows.extend(
                    self.free_by_cell
                        .range((x, low.1)..=(x, high.1))
                        .map(|(_, found)| found),
                );
            }
        } else {
            rows.extend(
                self.free_by_cell
                    .range((low.0, i64::MIN)..=(high.0, i64::MAX))
                    .filter(|((_, z), _)| *z >= low.1 && *z <= high.1)
                    .map(|(_, found)| found),
            );
        }
        for row in rows.into_iter().flatten() {
            let slot = *row as usize;
            let Some(placed) = self.connector[slot] else {
                continue;
            };
            let [x, z] = self.plan[slot];
            if (x / per_ldu - cx).abs() > reach as f64 || (z / per_ldu - cz).abs() > reach as f64 {
                continue;
            }
            for connector in held {
                if placed.group != connector.group {
                    continue;
                }
                let turns = mates.turns(connector.kind, placed.kind);
                for turn in 0..HEADINGS {
                    if !turns.contains(turn) {
                        continue;
                    }
                    if let Some(pose) = placed
                        .frame
                        .carrying(connector.frame, i64::from(turn))
                        .lattice()
                    {
                        if seen.insert(pose) {
                            poses.push(pose);
                        }
                    }
                }
            }
        }
        poses
            .into_iter()
            .filter(|pose| {
                let dx = (i64::from(pose.x) - i64::from(cursor.x)).abs();
                let dz = (i64::from(pose.z) - i64::from(cursor.z)).abs();
                dx <= reach && dz <= reach
            })
            .filter_map(|pose| {
                let joins = self.joins(mates, &Pose::from(pose), held);
                (joins > 0).then_some((pose, joins))
            })
            .collect()
    }

    pub(crate) fn joins(&self, mates: &Mates, pose: &Pose, held: &[Connector]) -> u32 {
        let mut joins = 0;
        for connector in held {
            let frame = pose.then(connector.frame);
            let Some(&[row]) = self.by_point.get(&point_of(&frame)).map(Vec::as_slice) else {
                continue;
            };
            let slot = row as usize;
            let joined = self.mated[slot] == 0
                && self.connector[slot].is_some_and(|placed| {
                    placed.group == connector.group
                        && mates.mate(
                            connector.kind,
                            placed.kind,
                            turn_between(frame.heading(), placed.frame.heading()),
                        )
                });
            joins += u32::from(joined);
        }
        joins
    }
}

fn remove_row<K: Ord>(map: &mut BTreeMap<K, Vec<u32>>, key: K, row: u32) {
    let emptied = map.get_mut(&key).is_some_and(|rows| {
        rows.retain(|&kept| kept != row);
        rows.is_empty()
    });
    if emptied {
        map.remove(&key);
    }
}

struct Reaching<'c> {
    held: u32,
    connector: &'c Connector,
    at: [f64; 2],
}

pub(crate) struct Snapper<'a> {
    pub(crate) world: &'a ConnectorWorld,
    pub(crate) mates: &'a Mates,
    pub(crate) lattice: &'a dyn PoseLattice,
    pub(crate) held: &'a [Connector],
    pub(crate) directions: &'a [[f64; 2]; HEADINGS as usize],
}

fn free_pose(cursor: &Pose, anchor: Option<&Connector>) -> Pose {
    let Some(anchor) = anchor else {
        return *cursor;
    };
    cursor.carrying(anchor.frame, i64::from(HALF_TURN))
}

impl Snapper<'_> {
    pub(crate) fn solve(&self, query: &SnapQuery, out: &mut Candidates) {
        out.clear();
        let free = free_pose(&query.cursor, query.anchor.and_then(|a| self.held.get(a)));
        let reach = match query.screen {
            Some(screen) => query.reach_behind.max(screen.ground_bound()),
            None => query.reach.max(query.reach_behind),
        };
        for (held, connector) in self.held.iter().enumerate() {
            let reaching = Reaching {
                held: held as u32,
                connector,
                at: plan(&free.then(connector.frame).position()),
            };
            match query.target {
                Some((placement, target)) => {
                    let row = self.world.by_placement.get(&placement).and_then(|rows| {
                        rows.iter()
                            .copied()
                            .find(|&row| self.world.index[row as usize] == target)
                    });
                    if let Some(row) = row {
                        self.offer(query, &free, &reaching, row, out);
                    }
                }
                None => self.visit_cells(reaching.at, reach, |row| {
                    self.offer(query, &free, &reaching, row, out);
                }),
            }
        }
        let len = out.len;
        for candidate in &mut out.rows[..len] {
            candidate.joins = self.world.joins(self.mates, &candidate.pose, self.held);
        }
    }

    pub(crate) fn solve_over(
        &self,
        query: &OverQuery,
        covers: impl Fn([f64; 2]) -> bool,
        out: &mut Candidates,
    ) {
        out.clear();
        let free = free_pose(&query.cursor, query.anchor.and_then(|a| self.held.get(a)));
        let cursor = plan(&query.cursor.position());
        for (held, connector) in self.held.iter().enumerate() {
            self.visit_cells(cursor, query.reach, |row| {
                let slot = row as usize;
                let Some(placed) = self.world.connector[slot] else {
                    return;
                };
                let target = self.world.plan[slot];
                let gap = planar_length(cursor[0] - target[0], cursor[1] - target[1]);
                if gap > query.reach {
                    return;
                }
                self.visit_poses(connector, &placed, |pose| {
                    if !covers(self.point_in(&pose, cursor)) {
                        return;
                    }
                    let candidate = Candidate {
                        pose,
                        held: held as u32,
                        placement: self.world.placement[slot],
                        target: self.world.index[slot],
                        joins: self.world.joins(self.mates, &pose, self.held),
                        gap,
                        turned: turned_by(free.heading(), pose.heading()),
                    };
                    out.offer(candidate, |a, b| rank_over(&free, query.anchor, a, b));
                });
            });
        }
    }

    fn point_in(&self, pose: &Pose, at: [f64; 2]) -> [f64; 2] {
        let origin = plan(&pose.position());
        let (dx, dz) = (at[0] - origin[0], at[1] - origin[1]);
        let [along, across] = self.directions[usize::from(pose.heading())];
        [dx * along + dz * across, dz * along - dx * across]
    }

    fn visit_poses(&self, held: &Connector, placed: &Connector, mut visit: impl FnMut(Pose)) {
        if placed.group != held.group {
            return;
        }
        let turns = self.mates.turns(held.kind, placed.kind);
        for turn in 0..HEADINGS {
            if !turns.contains(turn) {
                continue;
            }
            let pose = placed.frame.carrying(held.frame, i64::from(turn));
            if self.lattice.admits(&pose) {
                visit(pose);
            }
        }
    }

    fn visit_cells(&self, at: [f64; 2], reach: f64, mut visit: impl FnMut(u32)) {
        let (x0, x1) = (cell_of(at[0] - reach), cell_of(at[0] + reach));
        let (z0, z1) = (cell_of(at[1] - reach), cell_of(at[1] + reach));
        let span = x1
            .saturating_sub(x0)
            .saturating_add(1)
            .saturating_mul(z1.saturating_sub(z0).saturating_add(1));
        if span > self.world.free_by_cell.len() as i64 {
            for (&(x, z), rows) in &self.world.free_by_cell {
                if (x0..=x1).contains(&x) && (z0..=z1).contains(&z) {
                    rows.iter().for_each(|&row| visit(row));
                }
            }
            return;
        }
        for x in x0..=x1 {
            for z in z0..=z1 {
                if let Some(rows) = self.world.free_by_cell.get(&(x, z)) {
                    rows.iter().for_each(|&row| visit(row));
                }
            }
        }
    }

    fn offer(
        &self,
        query: &SnapQuery,
        free: &Pose,
        reaching: &Reaching<'_>,
        row: u32,
        out: &mut Candidates,
    ) {
        let Reaching {
            held,
            connector,
            at,
        } = *reaching;
        let world = self.world;
        let slot = row as usize;
        let Some(placed) = world.connector[slot] else {
            return;
        };
        if world.mated[slot] > 0 || placed.group != connector.group {
            return;
        }
        if self.mates.turns(connector.kind, placed.kind).is_empty() {
            return;
        }
        let height = placed.frame.height() - connector.frame.height();
        if (height - free.height()).abs() > query.rise {
            return;
        }
        let target = world.plan[slot];
        let (dx, dz) = (at[0] - target[0], at[1] - target[1]);
        let gap = planar_length(dx, dz);
        let outward = self.directions[usize::from(placed.frame.heading())];
        let ahead = dx * outward[0] + dz * outward[1] >= 0.0;
        let (within, order) = match query.screen {
            Some(screen) => {
                let px = screen.px_of(dx, dz);
                (gap <= query.reach_behind || (ahead && px <= screen.px), px)
            }
            None => (
                gap <= if ahead {
                    query.reach
                } else {
                    query.reach_behind
                },
                gap,
            ),
        };
        if (query.target.is_none() && !within) || out.ranks_below_every_slot(order) {
            return;
        }
        self.visit_poses(connector, &placed, |pose| {
            out.offer(
                Candidate {
                    pose,
                    held,
                    placement: world.placement[slot],
                    target: world.index[slot],
                    joins: 0,
                    gap: order,
                    turned: turned_by(free.heading(), pose.heading()),
                },
                rank,
            );
        });
    }
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const STREAMS: u64 = 4_000;
    const OFFERS: u64 = 90;
    const POSES: u64 = 40;
    const GAPS: u64 = 6;

    fn offered(seed: u64) -> Candidate {
        let mixed = (seed + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        let drawn = mixed ^ (mixed >> 29);
        Candidate {
            pose: Pose::new([(drawn % POSES) as i64; COEFFICIENTS], 0, 0),
            gap: (drawn / POSES % GAPS) as f64,
            turned: (drawn / (POSES * GAPS) % 3) as u8,
            held: (drawn / (POSES * GAPS * 3) % 4) as u32,
            ..NO_CANDIDATE
        }
    }

    #[test]
    fn keeps_the_best_offer_of_each_pose_and_the_best_sixteen_poses_in_order() {
        for stream in 0..STREAMS {
            let mut kept = Candidates::default();
            let mut best: HashMap<Pose, Candidate> = HashMap::new();
            for offer in 0..OFFERS {
                let candidate = offered(stream * OFFERS + offer);
                kept.offer(candidate, rank);
                let known = best.entry(candidate.pose).or_insert(candidate);
                if rank(&candidate, known).is_lt() {
                    *known = candidate;
                }
            }
            let mut ranks: Vec<Candidate> = best.into_values().collect();
            ranks.sort_by(rank);
            let kept: Vec<_> = kept
                .as_slice()
                .iter()
                .map(|c| (c.gap, c.turned, c.held))
                .collect();
            let ranks: Vec<_> = ranks
                .iter()
                .map(|c| (c.gap, c.turned, c.held))
                .take(CANDIDATES)
                .collect();
            assert_eq!(kept, ranks, "stream {stream}");
        }
    }
}
