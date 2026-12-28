use brick_connect::SnapShape;
use rustc_hash::{FxHashMap, FxHashSet};

use crate::bodies::BodyWorld;
use crate::ids::{PartKey, PlacementId};
use crate::pose::LatticePose;
use crate::rest::{Rest, RestError, RestFaces};
use crate::solver::{ConnectionSolver, Placed, SolverConnector, SolverError};
use crate::stud_rest::StudRest;
use crate::support::{Anchor, SupportChains};
use crate::units::{CHUNK_LDU, SIXTEENTHS_PER_LDU};

const BUCKET: i64 = CHUNK_LDU as i64 * SIXTEENTHS_PER_LDU as i64;

type Box6 = [i64; 6];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditError {
    Solver(SolverError),
    Rest(RestError),
    UnknownPlacement(i32),
}

impl From<SolverError> for EditError {
    fn from(error: SolverError) -> Self {
        Self::Solver(error)
    }
}

impl From<RestError> for EditError {
    fn from(error: RestError) -> Self {
        Self::Rest(error)
    }
}

pub trait Joints {
    fn has_ends(&self, owner: i32) -> bool;
    fn partners(&mut self, owner: i32, pose: LatticePose, out: &mut Vec<i32>);
}

pub struct NoJoints;

impl Joints for NoJoints {
    fn has_ends(&self, _owner: i32) -> bool {
        false
    }

    fn partners(&mut self, _owner: i32, _pose: LatticePose, out: &mut Vec<i32>) {
        out.clear();
    }
}

#[derive(Default)]
pub struct Owners {
    pub list: Vec<i32>,
    seen: FxHashSet<i32>,
}

impl Owners {
    pub fn clear(&mut self) {
        self.list.clear();
        self.seen.clear();
    }

    pub fn push(&mut self, owner: i32) {
        if self.seen.insert(owner) {
            self.list.push(owner);
        }
    }
}

#[derive(Default)]
pub struct ConnectorBoxes {
    local: FxHashMap<PartKey, Option<Box6>>,
    posed: FxHashMap<i32, Box6>,
    buckets: FxHashMap<(i64, i64), Vec<i32>>,
}

fn bucket(at: i64) -> i64 {
    at.div_euclid(BUCKET)
}

fn cells_of(boxed: &Box6) -> impl Iterator<Item = (i64, i64)> {
    let (x0, x1) = (bucket(boxed[0]), bucket(boxed[3]));
    let (z0, z1) = (bucket(boxed[2]), bucket(boxed[5]));
    (x0..=x1).flat_map(move |x| (z0..=z1).map(move |z| (x, z)))
}

impl ConnectorBoxes {
    pub fn load(&mut self, part: PartKey, connectors: &[SolverConnector]) {
        let local = connectors.iter().fold(None, |held: Option<Box6>, c| {
            let [x, y, z] = c.origin.map(i64::from);
            Some(match held {
                None => [x, y, z, x, y, z],
                Some(b) => [
                    b[0].min(x),
                    b[1].min(y),
                    b[2].min(z),
                    b[3].max(x),
                    b[4].max(y),
                    b[5].max(z),
                ],
            })
        });
        self.local.insert(part, local);
    }

    pub fn unload(&mut self, part: PartKey) {
        self.local.remove(&part);
    }

    pub fn insert(&mut self, placed: Placed) {
        self.remove(placed.owner);
        let Some(Some(local)) = self.local.get(&placed.part) else {
            return;
        };
        let Some((ox, oy, oz)) = placed.pose.origin_sixteenths() else {
            return;
        };
        let cos = i64::from(placed.pose.turn.cos());
        let sin = i64::from(placed.pose.turn.sin());
        let (x, y, z) = (i64::from(ox), i64::from(oy), i64::from(oz));
        let boxed = [
            (cos * local[0]).min(cos * local[3]) + (sin * local[2]).min(sin * local[5]) + x,
            local[1] + y,
            (-sin * local[0]).min(-sin * local[3]) + (cos * local[2]).min(cos * local[5]) + z,
            (cos * local[0]).max(cos * local[3]) + (sin * local[2]).max(sin * local[5]) + x,
            local[4] + y,
            (-sin * local[0]).max(-sin * local[3]) + (cos * local[2]).max(cos * local[5]) + z,
        ];
        for cell in cells_of(&boxed) {
            self.buckets.entry(cell).or_default().push(placed.owner);
        }
        self.posed.insert(placed.owner, boxed);
    }

    pub fn remove(&mut self, owner: i32) {
        let Some(boxed) = self.posed.remove(&owner) else {
            return;
        };
        for cell in cells_of(&boxed) {
            if let Some(owners) = self.buckets.get_mut(&cell) {
                if let Some(at) = owners.iter().position(|&o| o == owner) {
                    owners.swap_remove(at);
                }
                if owners.is_empty() {
                    self.buckets.remove(&cell);
                }
            }
        }
    }

    pub fn clear(&mut self) {
        self.posed.clear();
        self.buckets.clear();
    }

    pub fn over(&self, low: [i32; 2], high: [i32; 2], out: &mut Vec<i32>) {
        let boxed: Box6 = [
            i64::from(low[0]),
            0,
            i64::from(low[1]),
            i64::from(high[0]),
            0,
            i64::from(high[1]),
        ];
        let start = out.len();
        for cell in cells_of(&boxed) {
            let Some(owners) = self.buckets.get(&cell) else {
                continue;
            };
            for &other in owners {
                let Some(theirs) = self.posed.get(&other) else {
                    continue;
                };
                if theirs[0] <= boxed[3]
                    && theirs[3] >= boxed[0]
                    && theirs[2] <= boxed[5]
                    && theirs[5] >= boxed[2]
                {
                    out.push(other);
                }
            }
        }
        out[start..].sort_unstable();
        let mut kept = start;
        for at in start..out.len() {
            if at == start || out[at] != out[at - 1] {
                out[kept] = out[at];
                kept += 1;
            }
        }
        out.truncate(kept);
    }

    pub fn reaching(&self, owner: i32, reach: i64, out: &mut Owners) {
        let Some(boxed) = self.posed.get(&owner) else {
            return;
        };
        let reached: Box6 = std::array::from_fn(|d| {
            if d < 3 {
                boxed[d] - reach
            } else {
                boxed[d] + reach
            }
        });
        for cell in cells_of(&reached) {
            let Some(owners) = self.buckets.get(&cell) else {
                continue;
            };
            for &other in owners {
                if other == owner {
                    continue;
                }
                let Some(theirs) = self.posed.get(&other) else {
                    continue;
                };
                let meets =
                    (0..3).all(|d| theirs[d + 3] >= reached[d] && theirs[d] <= reached[d + 3]);
                if meets {
                    out.push(other);
                }
            }
        }
    }
}

fn id_of(owner: i32) -> PlacementId {
    PlacementId(owner as u32)
}

#[derive(Default)]
pub struct EditChecks {
    removed: FxHashSet<i32>,
    candidates: Owners,
    kept: Vec<i32>,
    joints: Vec<i32>,
    standing: Vec<PlacementId>,
    resting: Vec<PlacementId>,
    withdrawn: Vec<(i32, PartKey, LatticePose)>,
    holders: Vec<u32>,
    stud_rest: StudRest,
    stud_holders: Vec<i32>,
    slanted_holders: Vec<i32>,
    stands_on: Vec<u32>,
    nodes: Vec<u32>,
    partners: Vec<i32>,
}

pub struct EditWorlds<'a> {
    pub solver: &'a mut ConnectionSolver,
    pub rests: &'a mut RestFaces,
    pub bodies: &'a BodyWorld,
    pub joints: &'a mut dyn Joints,
    pub shapes: &'a [SnapShape],
}

#[derive(Default, Clone, Copy)]
struct MatesSeen {
    count: u32,
    outside: bool,
    holding: u32,
}

impl EditChecks {
    fn mates(
        &mut self,
        solver: &mut ConnectionSolver,
        joints: &mut dyn Joints,
        at: Placed,
        removed: Option<&FxHashSet<i32>>,
        holders: &mut Vec<u32>,
    ) -> Result<MatesSeen, EditError> {
        let mut seen = MatesSeen::default();
        let is_removed = |partner: i32| removed.is_some_and(|r| r.contains(&partner));
        solver.mating(at.part, at.pose, |partner, holding| {
            seen.count += 1;
            seen.outside |= !is_removed(partner);
            if holding {
                seen.holding += 1;
                holders.push(partner as u32);
            }
        })?;
        joints.partners(at.owner, at.pose, &mut self.joints);
        for &partner in &self.joints {
            seen.count += 1;
            seen.outside |= !is_removed(partner);
        }
        Ok(seen)
    }

    pub fn strand(
        &mut self,
        worlds: &mut EditWorlds<'_>,
        removed: &[i32],
        out: &mut Vec<i32>,
    ) -> Result<(), EditError> {
        out.clear();
        self.removed.clear();
        self.removed.extend(removed.iter().copied());
        self.candidates.clear();
        let mut holders = std::mem::take(&mut self.holders);
        for &gone in removed {
            let Some(at) = worlds.solver.placed_at(gone) else {
                return Err(EditError::UnknownPlacement(gone));
            };
            if !worlds.bodies.holds(gone) {
                self.partner_list(worlds, at)?;
                for &partner in &self.partners {
                    if !self.removed.contains(&partner) && worlds.bodies.holds(partner) {
                        self.candidates.push(partner);
                    }
                }
                continue;
            }
            worlds.solver.reaching(gone, &mut self.candidates);
            worlds
                .bodies
                .slanted_holders_into(gone, worlds.shapes, &mut self.slanted_holders);
            for &tilted in &self.slanted_holders {
                self.candidates.push(tilted);
            }
            self.standing.clear();
            worlds.rests.standing_on(id_of(gone), &mut self.standing);
            for &other in &self.standing {
                let other = other.0 as i32;
                if self.removed.contains(&other)
                    || !worlds.bodies.holds(other)
                    || !worlds.bodies.footprints_meet(other, gone)
                {
                    continue;
                }
                let Some((part, pose)) = worlds.rests.placement(id_of(other)) else {
                    continue;
                };
                let rest = worlds
                    .rests
                    .rests(part, pose, Some(id_of(other)), &mut self.resting)?;
                if rest == Rest::Rests && self.resting.contains(&id_of(gone)) {
                    self.candidates.push(other);
                }
            }
            if worlds.joints.has_ends(gone) {
                worlds.joints.partners(gone, at.pose, &mut self.joints);
                for &partner in &self.joints {
                    if !self.removed.contains(&partner) && worlds.bodies.holds(partner) {
                        self.candidates.push(partner);
                    }
                }
            }
        }
        let reaching = std::mem::take(&mut self.candidates.list);
        self.kept.clear();
        let mut rests_on_removed = false;
        for other in reaching {
            if self.removed.contains(&other) || !worlds.bodies.holds(other) {
                continue;
            }
            let Some(at) = worlds.solver.placed_at(other) else {
                continue;
            };
            let Some((rest_part, rest_pose)) = worlds.rests.placement(id_of(other)) else {
                continue;
            };
            let removed_set = std::mem::take(&mut self.removed);
            holders.clear();
            let mut seen = self.mates(
                worlds.solver,
                worlds.joints,
                at,
                Some(&removed_set),
                &mut holders,
            )?;
            self.removed = removed_set;
            worlds
                .bodies
                .slanted_holders_into(other, worlds.shapes, &mut self.slanted_holders);
            for tilted in &self.slanted_holders {
                seen.count += 1;
                seen.outside |= !self.removed.contains(tilted);
            }
            if seen.count > 0 && seen.outside {
                continue;
            }
            let rest =
                worlds
                    .rests
                    .rests(rest_part, rest_pose, Some(id_of(other)), &mut self.resting)?;
            let on_removed = self
                .resting
                .iter()
                .any(|owner| self.removed.contains(&(owner.0 as i32)));
            if rest == Rest::Rests && !on_removed {
                continue;
            }
            if seen.count == 0 && rest != Rest::Rests {
                continue;
            }
            self.stud_top_holders(worlds, other);
            if self
                .stud_holders
                .iter()
                .any(|holder| !self.removed.contains(holder))
            {
                continue;
            }
            rests_on_removed |= rest == Rest::Rests;
            self.kept.push(other);
        }
        self.holders = holders;
        self.candidates.clear();
        if rests_on_removed {
            self.withdrawn.clear();
            for &gone in removed {
                if !worlds.bodies.holds(gone) {
                    continue;
                }
                if let Some((part, pose)) = worlds.rests.placement(id_of(gone)) {
                    worlds.rests.remove(id_of(gone))?;
                    self.withdrawn.push((gone, part, pose));
                }
            }
        }
        let bodies = worlds.bodies;
        self.kept.sort_unstable_by(|&a, &b| {
            if bodies.precedes_in_stranding(a, b) {
                std::cmp::Ordering::Less
            } else if bodies.precedes_in_stranding(b, a) {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        });
        let mut result = Ok(());
        for &other in &self.kept {
            if rests_on_removed {
                let Some((part, pose)) = worlds.rests.placement(id_of(other)) else {
                    continue;
                };
                match worlds
                    .rests
                    .rests(part, pose, Some(id_of(other)), &mut self.resting)
                {
                    Ok(Rest::Rests) => continue,
                    Ok(_) => {}
                    Err(error) => {
                        result = Err(EditError::Rest(error));
                        break;
                    }
                }
            }
            out.push(other);
        }
        for &(gone, part, pose) in &self.withdrawn {
            worlds.rests.insert(id_of(gone), part, pose)?;
        }
        self.withdrawn.clear();
        result
    }

    fn partner_list(&mut self, worlds: &mut EditWorlds<'_>, at: Placed) -> Result<(), EditError> {
        self.partners.clear();
        let partners = &mut self.partners;
        worlds
            .solver
            .mating(at.part, at.pose, |partner, _| partners.push(partner))?;
        worlds.joints.partners(at.owner, at.pose, &mut self.joints);
        partners.extend_from_slice(&self.joints);
        worlds
            .bodies
            .slanted_holders_into(at.owner, worlds.shapes, &mut self.slanted_holders);
        partners.extend_from_slice(&self.slanted_holders);
        Ok(())
    }

    pub fn holders(
        &mut self,
        worlds: &mut EditWorlds<'_>,
        owner: i32,
        out: &mut Vec<u32>,
        connections: &mut u32,
    ) -> Result<u32, EditError> {
        out.clear();
        let at = worlds
            .solver
            .placed_at(owner)
            .filter(|_| worlds.bodies.holds(owner))
            .ok_or(EditError::UnknownPlacement(owner))?;
        let seen = self.mates(worlds.solver, worlds.joints, at, None, out)?;
        *connections = seen.count - self.joints.len() as u32;
        Ok(seen.holding)
    }

    pub(crate) fn stud_top_holders(&mut self, worlds: &EditWorlds<'_>, owner: i32) -> &[i32] {
        self.stud_holders.clear();
        if let (Some(volumes), Some((surface, pose))) = (
            worlds.bodies.local_volumes(owner),
            worlds.solver.stud_surface(owner),
        ) {
            self.stud_rest.holders(
                &*worlds.solver,
                owner,
                (surface, volumes, pose),
                &mut self.stud_holders,
            );
        }
        &self.stud_holders
    }

    pub fn support(
        &mut self,
        worlds: &mut EditWorlds<'_>,
        support: &mut SupportChains,
        asked: &[(i32, bool)],
        connections: &mut Vec<u32>,
    ) -> Result<(), EditError> {
        connections.clear();
        let mut holders = std::mem::take(&mut self.holders);
        for &(owner, anchored) in asked {
            let at = worlds
                .solver
                .placed_at(owner)
                .filter(|_| worlds.bodies.holds(owner))
                .ok_or(EditError::UnknownPlacement(owner))?;
            holders.clear();
            let seen = self.mates(worlds.solver, worlds.joints, at, None, &mut holders)?;
            connections.push(seen.count - self.joints.len() as u32);
            let connectorless = worlds
                .solver
                .facts(at.part)
                .is_some_and(|facts| facts.is_empty())
                && !worlds.joints.has_ends(owner);
            let mut rooted = anchored || connectorless;
            self.nodes.clear();
            self.stands_on.clear();
            if !rooted {
                for &holder in &holders {
                    if holder == owner as u32 {
                        continue;
                    }
                    if !worlds.bodies.holds(holder as i32) {
                        rooted = true;
                    }
                    self.nodes.push(holder);
                }
                self.stud_top_holders(worlds, owner);
                for &holder in &self.stud_holders {
                    if !worlds.bodies.holds(holder) {
                        rooted = true;
                    }
                    self.nodes.push(holder as u32);
                }
                worlds
                    .bodies
                    .slanted_holders_into(owner, worlds.shapes, &mut self.slanted_holders);
                for &holder in &self.slanted_holders {
                    if !worlds.bodies.holds(holder) {
                        rooted = true;
                    }
                    if !self.nodes.contains(&(holder as u32)) {
                        self.nodes.push(holder as u32);
                    }
                }
                for under in worlds.rests.stands_on(id_of(owner)) {
                    if !worlds.bodies.holds(under.0 as i32) {
                        rooted = true;
                    }
                    self.stands_on.push(under.0);
                }
            }
            let anchor = if anchored {
                Anchor::Standing
            } else if rooted {
                Anchor::Assumed
            } else {
                Anchor::None
            };
            support.set_standing_on(owner as u32, anchor, &self.nodes, &self.stands_on);
        }
        self.holders = holders;
        Ok(())
    }

    pub fn partners(
        &mut self,
        worlds: &mut EditWorlds<'_>,
        owners: &[i32],
        out: &mut Vec<i32>,
    ) -> Result<(), EditError> {
        out.clear();
        for &owner in owners {
            let at = worlds
                .solver
                .placed_at(owner)
                .filter(|_| worlds.bodies.holds(owner))
                .ok_or(EditError::UnknownPlacement(owner))?;
            self.partner_list(worlds, at)?;
            out.extend_from_slice(&self.partners);
        }
        Ok(())
    }

    pub fn keeps(
        &mut self,
        worlds: &mut EditWorlds<'_>,
        owner: i32,
        dx: i32,
        dz: i32,
    ) -> Result<bool, EditError> {
        let at = worlds
            .solver
            .placed_at(owner)
            .filter(|_| worlds.bodies.holds(owner))
            .ok_or(EditError::UnknownPlacement(owner))?;
        let answer = worlds.solver.without(at, |solver| {
            let now = connections(solver, at)?;
            if now == 0 {
                return Ok(true);
            }
            let moved = Placed {
                pose: LatticePose {
                    x: at.pose.x.wrapping_add(dx),
                    z: at.pose.z.wrapping_add(dz),
                    ..at.pose
                },
                ..at
            };
            Ok(connections(solver, moved)? >= now)
        })?;
        Ok(answer)
    }
}

fn connections(solver: &mut ConnectionSolver, at: Placed) -> Result<u32, SolverError> {
    let mut count = 0;
    solver.mating(at.part, at.pose, |_, _| count += 1)?;
    Ok(count)
}
