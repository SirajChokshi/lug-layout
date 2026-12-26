use brick_layout::units::{BRICK_LDU, PLATE_LDU, STUD_LDU};
use brick_layout::{LatticePose, QuarterTurn};
use brick_math::zeta16::{
    add, normalize_heading, rotate, Pose16, COEFFICIENTS, HALF_TURN, ORDER, ZERO,
};
use rustc_hash::FxHashMap;

use crate::miss::{end_gap, EndAt, EndGap};
pub use crate::wide::{Position, WidePose};

pub const WORLD_FRAME: u32 = 0;
pub const NO_INSTANCE: u32 = u32::MAX;

const NONE: u32 = u32::MAX;
const MIN_VACANT_SLOTS_DROPPED: usize = 256;
const HEADINGS: usize = ORDER as usize;
const REAL_AXIS: usize = 0;
const QUARTER_AXIS: usize = COEFFICIENTS / 2;
const STEPS_PER_QUARTER_TURN: i64 = ORDER / 4;
const STUD: i128 = STUD_LDU as i128;
const NEAR_MISS_STUDS: i128 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Member {
    pub owner: u32,
    pub piece: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EndPose {
    pub pose: WidePose,
    pub y_plates: i32,
    pub frame: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PieceEnd {
    pub pose: Pose16,
    pub rise_plates: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldEnd {
    pub pose: WidePose,
    pub y_plates: i32,
    pub instance: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EndRef {
    pub member: Member,
    pub end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mate {
    pub held_end: u32,
    pub owner: u32,
    pub held_instance: u32,
    pub instance: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SeamEnd {
    pub end: u32,
    pub owner: u32,
    pub gap: Option<EndGap>,
    pub source: MissSource,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MissSource {
    #[default]
    Near,
    Pinned,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub pose: LatticePose,
    pub turns: u8,
    pub cells: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkError {
    MemberTwice(Member),
    UnknownMember(Member),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NetworkProbes {
    pub slots_scanned: u32,
    pub joins_proposed: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Key {
    position: Position,
    heading: u8,
    y_plates: i32,
    frame: u32,
}

impl Key {
    fn of(end: &EndPose) -> Key {
        Key {
            position: end.pose.position,
            heading: heading_index(end.pose.heading),
            y_plates: end.y_plates,
            frame: end.frame,
        }
    }

    fn facing(self) -> Key {
        Key {
            heading: heading_index(i64::from(self.heading) + HALF_TURN),
            ..self
        }
    }

    fn headed(self, heading: u8) -> Key {
        Key { heading, ..self }
    }

    fn point(self) -> Point {
        Point {
            position: self.position,
            y_plates: self.y_plates,
            frame: self.frame,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Point {
    position: Position,
    y_plates: i32,
    frame: u32,
}

#[derive(Debug, Clone, Copy)]
struct Holder {
    member: Member,
    end: u32,
    instance: u32,
    next: u32,
}

#[derive(Default)]
pub struct HeldTrack {
    ends: Vec<HeldEnd>,
    turned: [Vec<WidePose>; 4],
    crowded: Vec<bool>,
}

impl HeldTrack {
    pub fn new(ends: &[HeldEnd]) -> HeldTrack {
        let mut held = HeldTrack::default();
        held.hold(ends);
        held
    }

    pub fn hold(&mut self, ends: &[HeldEnd]) {
        self.ends.clear();
        self.ends.extend_from_slice(ends);
        for (turn, turned) in QuarterTurn::ALL.into_iter().zip(self.turned.iter_mut()) {
            let frame = WidePose::of(&Pose16::new(ZERO, heading_of_turn(turn)));
            turned.clear();
            turned.extend(ends.iter().map(|end| frame.then(&end.pose)));
        }
        self.crowded.clear();
        self.crowded.extend(ends.iter().enumerate().map(|(e, end)| {
            ends.iter().enumerate().any(|(other, at)| {
                other != e && at.y_plates == end.y_plates && at.pose.position == end.pose.position
            })
        }));
    }

    pub fn len(&self) -> usize {
        self.ends.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ends.is_empty()
    }

    fn placed(&self, end: usize, pose: LatticePose) -> Option<Key> {
        let frame = lattice_frame(pose)?;
        let held = self.ends[end];
        Some(Key::of(&EndPose {
            pose: WidePose::of(&frame).then(&held.pose),
            y_plates: held.y_plates + pose.y_plates,
            frame: WORLD_FRAME,
        }))
    }
}

pub fn heading_of_turn(turn: QuarterTurn) -> i64 {
    normalize_heading(-i64::from(turn.index()) * STEPS_PER_QUARTER_TURN)
}

pub fn lattice_frame(pose: LatticePose) -> Option<Pose16> {
    if pose.x % STUD_LDU != 0 || pose.z % STUD_LDU != 0 {
        return None;
    }
    let mut position = ZERO;
    position[REAL_AXIS] = i64::from(pose.x / STUD_LDU);
    position[QUARTER_AXIS] = i64::from(pose.z / STUD_LDU);
    Some(Pose16::new(position, heading_of_turn(pose.turn)))
}

pub fn piece_end(
    owner_frame: &Pose16,
    piece: &Pose16,
    end: &PieceEnd,
    y_plates: i32,
    frame: u32,
) -> EndPose {
    EndPose {
        pose: WidePose::of(owner_frame)
            .then(&WidePose::of(piece))
            .then(&WidePose::of(&end.pose)),
        y_plates: y_plates + end.rise_plates,
        frame,
    }
}

fn turn_steps(steps: i64) -> i64 {
    let steps = normalize_heading(steps);
    steps.min(ORDER - steps)
}

fn heading_index(heading: i64) -> u8 {
    u8::try_from(normalize_heading(heading)).unwrap_or(0)
}

#[derive(Default)]
pub struct TrackNetwork {
    index: FxHashMap<Key, u32>,
    slot_key: Vec<Key>,
    slot_count: Vec<u32>,
    slot_head: Vec<u32>,
    slot_next_at_point: Vec<u32>,
    points: FxHashMap<Point, u32>,
    by_heading: [Vec<u32>; HEADINGS],
    by_place: FxHashMap<(Position, u8), Vec<u32>>,
    holders: Vec<Holder>,
    free: u32,
    members: FxHashMap<Member, Box<[u32]>>,
    owners: FxHashMap<u32, Vec<u32>>,
    vacant_slots: usize,
}

impl TrackNetwork {
    pub fn new() -> TrackNetwork {
        TrackNetwork {
            free: NONE,
            ..TrackNetwork::default()
        }
    }

    pub fn insert(
        &mut self,
        member: Member,
        instance: u32,
        ends: &[EndPose],
    ) -> Result<(), NetworkError> {
        if self.members.contains_key(&member) {
            return Err(NetworkError::MemberTwice(member));
        }
        self.drop_vacant_slots();
        let mut slots = Vec::with_capacity(ends.len());
        for (end, at) in ends.iter().enumerate() {
            let slot = self.slot(Key::of(at));
            let holder = self.allocate(Holder {
                member,
                end: u32::try_from(end).unwrap_or(NONE),
                instance,
                next: self.slot_head[slot as usize],
            });
            self.slot_head[slot as usize] = holder;
            if self.slot_count[slot as usize] == 0 {
                self.vacant_slots -= 1;
            }
            self.slot_count[slot as usize] += 1;
            slots.push(slot);
        }
        self.members.insert(member, slots.into());
        self.owners
            .entry(member.owner)
            .or_default()
            .push(member.piece);
        Ok(())
    }

    pub fn remove(&mut self, member: Member) -> Result<(), NetworkError> {
        let slots = self
            .members
            .remove(&member)
            .ok_or(NetworkError::UnknownMember(member))?;
        for (end, &slot) in slots.iter().enumerate() {
            self.unlink(slot, member, u32::try_from(end).unwrap_or(NONE));
            self.slot_count[slot as usize] -= 1;
            if self.slot_count[slot as usize] == 0 {
                self.vacant_slots += 1;
            }
        }
        if let Some(pieces) = self.owners.get_mut(&member.owner) {
            pieces.retain(|&piece| piece != member.piece);
            if pieces.is_empty() {
                self.owners.remove(&member.owner);
            }
        }
        Ok(())
    }

    pub fn remove_owner(&mut self, owner: u32) -> usize {
        let pieces = self.owners.get(&owner).cloned().unwrap_or_default();
        for &piece in &pieces {
            let _ = self.remove(Member { owner, piece });
        }
        pieces.len()
    }

    pub fn clear(&mut self) {
        self.clear_slots();
        self.holders.clear();
        self.free = NONE;
        self.members.clear();
        self.owners.clear();
    }

    fn clear_slots(&mut self) {
        self.index.clear();
        self.slot_key.clear();
        self.slot_count.clear();
        self.slot_head.clear();
        self.slot_next_at_point.clear();
        self.points.clear();
        for bucket in &mut self.by_heading {
            bucket.clear();
        }
        self.by_place.clear();
        self.vacant_slots = 0;
    }

    fn drop_vacant_slots(&mut self) {
        let held = self.slot_key.len() - self.vacant_slots;
        if self.vacant_slots <= held.max(MIN_VACANT_SLOTS_DROPPED) {
            return;
        }
        let keys = std::mem::take(&mut self.slot_key);
        let counts = std::mem::take(&mut self.slot_count);
        let heads = std::mem::take(&mut self.slot_head);
        self.clear_slots();
        let mut moved = vec![NONE; keys.len()];
        for (old, key) in keys.into_iter().enumerate() {
            if counts[old] == 0 {
                continue;
            }
            let slot = self.slot(key);
            self.slot_count[slot as usize] = counts[old];
            self.slot_head[slot as usize] = heads[old];
            moved[old] = slot;
        }
        self.vacant_slots = 0;
        for slot in self.members.values_mut().flat_map(|slots| slots.iter_mut()) {
            *slot = moved[*slot as usize];
        }
    }

    pub fn member_count(&self) -> usize {
        self.members.len()
    }

    pub fn contains(&self, member: Member) -> bool {
        self.members.contains_key(&member)
    }

    pub fn owner_partners(&self, owner: u32, out: &mut Vec<u32>) {
        let Some(pieces) = self.owners.get(&owner) else {
            return;
        };
        for &piece in pieces {
            let member = Member { owner, piece };
            let Some(slots) = self.members.get(&member) else {
                continue;
            };
            for end in 0..slots.len() {
                let Some(at) = self.partner(member, u32::try_from(end).unwrap_or(NONE)) else {
                    continue;
                };
                if at.member.owner != owner {
                    out.push(at.member.owner);
                }
            }
        }
    }

    pub fn partner(&self, member: Member, end: u32) -> Option<EndRef> {
        let slot = self.slot_of(member, end)?;
        if !self.joined(slot, None) {
            return None;
        }
        let across = *self.index.get(&self.slot_key[slot as usize].facing())?;
        let at = self.slot_head[across as usize];
        let holder = self.holders.get(at as usize)?;
        Some(EndRef {
            member: holder.member,
            end: holder.end,
        })
    }

    pub fn point_holders(&self, member: Member, end: u32, out: &mut Vec<EndRef>) {
        out.clear();
        let Some(slot) = self.slot_of(member, end) else {
            return;
        };
        let key = &self.slot_key[slot as usize];
        for heading in 0..HEADINGS {
            let Some(&at) = self.index.get(&key.headed(heading_index(heading as i64))) else {
                continue;
            };
            self.each_holder(at, |holder| {
                out.push(EndRef {
                    member: holder.member,
                    end: holder.end,
                });
            });
        }
    }

    fn slot_of(&self, member: Member, end: u32) -> Option<u32> {
        self.members.get(&member)?.get(end as usize).copied()
    }

    fn end_at(&self, member: Member, end: usize) -> Option<&Key> {
        let slot = *self.members.get(&member)?.get(end)?;
        self.slot_key.get(slot as usize)
    }

    fn end_count(&self, member: Member) -> usize {
        self.members.get(&member).map_or(0, |slots| slots.len())
    }

    fn ahead(&self, member: Member, from: usize, to: usize) -> bool {
        let (Some(from), Some(to)) = (self.end_at(member, from), self.end_at(member, to)) else {
            return false;
        };
        let delta = brick_math::zeta16::subtract(&to.position, &from.position);
        let inward = brick_math::zeta16::rotate(&delta, -(i64::from(from.heading) + HALF_TURN));
        let plane = brick_math::zeta16::to_studs(&inward.map(|c| c as i64));
        plane.x > 0.0
    }

    fn continuing(&self, member: Member, from: usize) -> Option<usize> {
        let entry = self.end_at(member, from)?;
        let ahead = i64::from(entry.heading) + HALF_TURN;
        let mut best: Option<(usize, i64)> = None;
        for to in 0..self.end_count(member) {
            if to == from || !self.ahead(member, from, to) {
                continue;
            }
            let Some(end) = self.end_at(member, to) else {
                continue;
            };
            let steps = turn_steps(i64::from(end.heading) - ahead);
            if best.is_none_or(|(_, fewest)| steps < fewest) {
                best = Some((to, steps));
            }
        }
        best.map(|(to, _)| to)
    }

    fn diverging(&self, member: Member, end: usize) -> bool {
        let count = self.end_count(member);
        if count <= 2 {
            return false;
        }
        let crossing = count.is_multiple_of(2)
            && (0..count).all(|at| {
                self.continuing(member, at)
                    .is_some_and(|other| self.continuing(member, other) == Some(at))
            });
        if crossing {
            return false;
        }
        (0..count).any(|points| {
            if points == end || !self.ahead(member, points, end) {
                return false;
            }
            let exits = (0..count)
                .filter(|&other| other != points && self.ahead(member, points, other))
                .count();
            if exits < 2 || self.continuing(member, end) != Some(points) {
                return false;
            }
            let Some(straight) = self.continuing(member, points) else {
                return false;
            };
            if end != straight {
                return true;
            }
            let ahead_heading = self
                .end_at(member, points)
                .map_or(0, |p| i64::from(p.heading) + HALF_TURN);
            let turn = |at: usize| {
                self.end_at(member, at)
                    .map_or(ORDER, |e| turn_steps(i64::from(e.heading) - ahead_heading))
            };
            (0..count).any(|other| {
                other != end
                    && other != points
                    && self.ahead(member, points, other)
                    && self.continuing(member, other) == Some(points)
                    && turn(other) == turn(end)
            })
        })
    }

    pub fn off_diverging_leg(&self, start: &Pose16) -> bool {
        self.members.iter().any(|(&member, slots)| {
            (0..slots.len()).any(|end| {
                let Some(slot) = slots.get(end).copied() else {
                    return false;
                };
                let key = &self.slot_key[slot as usize];
                key.position == start.position.map(i128::from)
                    && i64::from(key.heading) == normalize_heading(start.heading)
                    && self.is_open(slot, None)
                    && self.chain_off_diverging(member, end)
            })
        })
    }

    pub fn drag_off_diverging_leg(&self, start: &Pose16, origin: [f64; 2]) -> bool {
        let mut nearest: Option<(EndRef, f64)> = None;
        let mut start_laid = false;
        for (&member, slots) in &self.members {
            for (end, &slot) in slots.iter().enumerate() {
                let key = &self.slot_key[slot as usize];
                if !self.is_open(slot, None) {
                    continue;
                }
                if key.position == start.position.map(i128::from)
                    && i64::from(key.heading) == normalize_heading(start.heading)
                {
                    start_laid = true;
                }
                let at = brick_math::zeta16::to_studs(&key.position.map(|c| c as i64));
                let stud = f64::from(STUD_LDU);
                let distance = brick_math::trig::planar_length(
                    at.x * stud - origin[0],
                    at.z * stud - origin[1],
                );
                if nearest.is_none_or(|(_, best)| distance < best) {
                    nearest = Some((
                        EndRef {
                            member,
                            end: end as u32,
                        },
                        distance,
                    ));
                }
            }
        }
        if start_laid {
            return self.off_diverging_leg(start);
        }
        let Some((end, distance)) = nearest else {
            return false;
        };
        distance <= f64::from(STUD_LDU) && self.chain_off_diverging(end.member, end.end as usize)
    }

    fn chain_off_diverging(&self, member: Member, end: usize) -> bool {
        let mut seen: Vec<EndRef> = Vec::new();
        let mut member = member;
        let mut end = end;
        loop {
            let here = EndRef {
                member,
                end: end as u32,
            };
            if seen.contains(&here) {
                return false;
            }
            seen.push(here);
            if self.diverging(member, end) {
                return true;
            }
            let count = self.end_count(member);
            let exit = if count == 2 {
                Some(1 - end)
            } else if count > 2 {
                self.through_exit(member, end)
            } else {
                None
            };
            let Some(exit) = exit else {
                return false;
            };
            let Some(partner) = self.partner(member, exit as u32) else {
                return false;
            };
            member = partner.member;
            end = partner.end as usize;
        }
    }

    fn through_exit(&self, member: Member, end: usize) -> Option<usize> {
        let exit = self.continuing(member, end)?;
        (self.continuing(member, exit) == Some(end)).then_some(exit)
    }

    pub fn open_ends(&self, out: &mut Vec<EndRef>) {
        out.clear();
        let mut members: Vec<(&Member, &Box<[u32]>)> = self.members.iter().collect();
        brick_math::sort_by_key(&mut members, |(member, _)| **member);
        for (member, slots) in members {
            for (end, &slot) in slots.iter().enumerate() {
                if self.is_open(slot, None) {
                    out.push(EndRef {
                        member: *member,
                        end: u32::try_from(end).unwrap_or(NONE),
                    });
                }
            }
        }
    }

    pub fn joins(&self) -> usize {
        let half = u8::try_from(HALF_TURN).unwrap_or(0);
        (0..self.slot_key.len())
            .filter(|&slot| {
                let slot = u32::try_from(slot).unwrap_or(NONE);
                self.slot_key[slot as usize].heading < half && self.joined(slot, None)
            })
            .count()
    }

    pub fn propose(
        &self,
        held: &HeldTrack,
        window: Window,
        except: Option<u32>,
        out: &mut Vec<LatticePose>,
        probes: &mut NetworkProbes,
    ) {
        let reach = i128::from(window.cells) * STUD + NEAR_MISS_STUDS * STUD;
        let reach_squared = reach * reach;
        let wx = i128::from(window.pose.x);
        let wz = i128::from(window.pose.z);
        for t in 0..window.turns {
            let turn = window.pose.turn.then(QuarterTurn::ALL[usize::from(t % 4)]);
            let turned = &held.turned[usize::from(turn.index())];
            for (end, at) in turned.iter().enumerate() {
                if held.crowded[end] {
                    continue;
                }
                let facing = heading_index(at.heading + HALF_TURN);
                for &slot in &self.by_heading[usize::from(facing)] {
                    probes.slots_scanned += 1;
                    if self.live_except(slot, except) == 0 {
                        continue;
                    }
                    let key = &self.slot_key[slot as usize];
                    let Some((x, z)) = studs_between(&key.position, &at.position) else {
                        continue;
                    };
                    let dx = x * STUD - wx;
                    let dz = z * STUD - wz;
                    if dx.abs() > reach
                        || dz.abs() > reach
                        || dx * dx + dz * dz > reach_squared
                        || self.point_live(key, except) != 1
                    {
                        continue;
                    }
                    let (Ok(x), Ok(z)) = (i32::try_from(x * STUD), i32::try_from(z * STUD)) else {
                        continue;
                    };
                    probes.joins_proposed += 1;
                    out.push(LatticePose::new(
                        x,
                        z,
                        key.y_plates - held.ends[end].y_plates,
                        turn,
                    ));
                }
            }
        }
    }

    pub fn count(&self, held: &HeldTrack, pose: LatticePose, except: Option<u32>) -> u32 {
        let mut n = 0;
        for end in 0..held.len() {
            if let Some(across) = self.joinable(held, end, pose, except) {
                n += self.live_except(across, except);
            }
        }
        n
    }

    pub fn mates(
        &self,
        held: &HeldTrack,
        pose: LatticePose,
        except: Option<u32>,
        out: &mut Vec<Mate>,
    ) {
        out.clear();
        for end in 0..held.len() {
            let Some(across) = self.joinable(held, end, pose, except) else {
                continue;
            };
            let held_instance = held.ends[end].instance;
            self.each_holder(across, |holder| {
                if Some(holder.member.owner) == except {
                    return;
                }
                out.push(Mate {
                    held_end: u32::try_from(end).unwrap_or(NONE),
                    owner: holder.member.owner,
                    held_instance,
                    instance: holder.instance,
                });
            });
        }
    }

    pub fn joins_part(
        &self,
        held: &HeldTrack,
        pose: LatticePose,
        except: Option<u32>,
        instance: u32,
        partner: u32,
        partner_instance: u32,
    ) -> bool {
        (0..held.len()).any(|end| {
            if held.ends[end].instance != instance || Some(partner) == except {
                return false;
            }
            let Some(across) = self.joinable(held, end, pose, except) else {
                return false;
            };
            let mut found = false;
            self.each_holder(across, |holder| {
                found |= holder.member.owner == partner && holder.instance == partner_instance;
            });
            found
        })
    }

    pub fn seam(
        &self,
        held: &HeldTrack,
        pose: LatticePose,
        except: Option<u32>,
        pinned: &[u32],
        out: &mut Vec<SeamEnd>,
    ) {
        out.clear();
        for end in 0..held.len() {
            if held.crowded[end] {
                continue;
            }
            let Some(key) = held.placed(end, pose) else {
                continue;
            };
            if let Some(across) = self.joinable(held, end, pose, except) {
                out.push(SeamEnd {
                    end: u32::try_from(end).unwrap_or(NONE),
                    owner: self.live_owner(across, except),
                    gap: None,
                    source: MissSource::Near,
                });
            } else if self.point_live(&key, except) == 0 {
                let near = self.nearest_miss(&key, except);
                let pinned_miss = self.pinned_miss(&key, except, pinned);
                let miss = match (near, pinned_miss) {
                    (Some((_, kept)), Some(far)) if far.1.nearer_than(kept) => {
                        Some((far, MissSource::Pinned))
                    }
                    (None, far) => far.map(|far| (far, MissSource::Pinned)),
                    (kept, _) => kept.map(|kept| (kept, MissSource::Near)),
                };
                if let Some(((owner, gap), source)) = miss {
                    out.push(SeamEnd {
                        end: u32::try_from(end).unwrap_or(NONE),
                        owner,
                        gap: Some(gap),
                        source,
                    });
                }
            }
        }
    }

    fn nearest_miss(&self, key: &Key, except: Option<u32>) -> Option<(u32, EndGap)> {
        let heading = i64::from(key.heading);
        let facing = heading_index(heading + HALF_TURN);
        let reach = NEAR_MISS_STUDS as i64;
        let rise = i64::from(BRICK_LDU / PLATE_LDU);
        let mut nearest: Option<(u32, EndGap)> = None;
        for along in -reach..=reach {
            for aside in -reach..=reach {
                let mut step = [0i128; COEFFICIENTS];
                step[REAL_AXIS] = i128::from(along);
                step[QUARTER_AXIS] = i128::from(aside);
                let position = add(&key.position, &rotate(&step, heading));
                let Some(slots) = self.by_place.get(&(position, facing)) else {
                    continue;
                };
                for &slot in slots {
                    let open = &self.slot_key[slot as usize];
                    let plates = i64::from(open.y_plates) - i64::from(key.y_plates);
                    if plates.abs() > rise
                        || self.live_except(slot, except) != 1
                        || self.point_live(open, except) != 1
                    {
                        continue;
                    }
                    let gap = EndGap {
                        along,
                        aside,
                        plates,
                    };
                    let better = nearest.is_none_or(|(kept, best)| {
                        gap.nearer_than(best) || (!best.nearer_than(gap) && slot < kept)
                    });
                    if better {
                        nearest = Some((slot, gap));
                    }
                }
            }
        }
        nearest.map(|(slot, gap)| (self.live_owner(slot, except), gap))
    }

    fn pinned_miss(&self, key: &Key, except: Option<u32>, pinned: &[u32]) -> Option<(u32, EndGap)> {
        let held = EndAt {
            position: key.position,
            heading: i64::from(key.heading),
            plates: i64::from(key.y_plates),
        };
        let mut nearest: Option<(u32, u32, EndGap)> = None;
        for &owner in pinned {
            if Some(owner) == except {
                continue;
            }
            let Some(pieces) = self.owners.get(&owner) else {
                continue;
            };
            for &piece in pieces {
                let Some(slots) = self.members.get(&Member { owner, piece }) else {
                    continue;
                };
                for &slot in slots.iter() {
                    let open = &self.slot_key[slot as usize];
                    if open.frame != WORLD_FRAME
                        || self.live_except(slot, except) != 1
                        || self.point_live(open, except) != 1
                    {
                        continue;
                    }
                    let Some(gap) = end_gap(
                        &held,
                        &EndAt {
                            position: open.position,
                            heading: i64::from(open.heading),
                            plates: i64::from(open.y_plates),
                        },
                    ) else {
                        continue;
                    };
                    if gap.along != 0 {
                        continue;
                    }
                    let better = nearest.is_none_or(|(_, kept, best)| {
                        gap.nearer_than(best) || (!best.nearer_than(gap) && slot < kept)
                    });
                    if better {
                        nearest = Some((owner, slot, gap));
                    }
                }
            }
        }
        nearest.map(|(owner, _, gap)| (owner, gap))
    }

    fn live_owner(&self, slot: u32, except: Option<u32>) -> u32 {
        let mut owner = NONE;
        self.each_holder(slot, |holder| {
            if Some(holder.member.owner) != except {
                owner = holder.member.owner;
            }
        });
        owner
    }

    fn joinable(
        &self,
        held: &HeldTrack,
        end: usize,
        pose: LatticePose,
        except: Option<u32>,
    ) -> Option<u32> {
        if held.crowded[end] {
            return None;
        }
        let key = held.placed(end, pose)?;
        if self.point_live(&key, except) != 1 {
            return None;
        }
        let across = *self.index.get(&key.facing())?;
        (self.live_except(across, except) == 1).then_some(across)
    }

    fn live_except(&self, slot: u32, except: Option<u32>) -> u32 {
        let mut live = self.slot_count[slot as usize];
        if let Some(owner) = except {
            self.each_holder(slot, |holder| {
                if holder.member.owner == owner {
                    live -= 1;
                }
            });
        }
        live
    }

    fn live_at(&self, key: &Key, except: Option<u32>) -> u32 {
        self.index
            .get(key)
            .map_or(0, |&slot| self.live_except(slot, except))
    }

    fn point_live(&self, key: &Key, except: Option<u32>) -> u32 {
        let mut live = 0;
        let mut at = self.points.get(&key.point()).copied().unwrap_or(NONE);
        while at != NONE {
            live += self.live_except(at, except);
            at = self.slot_next_at_point[at as usize];
        }
        live
    }

    fn joined(&self, slot: u32, except: Option<u32>) -> bool {
        let key = &self.slot_key[slot as usize];
        self.live_except(slot, except) == 1
            && self.live_at(&key.facing(), except) == 1
            && self.point_live(key, except) == 2
    }

    fn is_open(&self, slot: u32, except: Option<u32>) -> bool {
        !self.joined(slot, except)
    }

    fn each_holder(&self, slot: u32, mut visit: impl FnMut(&Holder)) {
        let mut at = self.slot_head[slot as usize];
        while at != NONE {
            let holder = &self.holders[at as usize];
            visit(holder);
            at = holder.next;
        }
    }

    fn slot(&mut self, key: Key) -> u32 {
        if let Some(&slot) = self.index.get(&key) {
            return slot;
        }
        let slot = u32::try_from(self.slot_key.len()).unwrap_or(NONE);
        self.slot_key.push(key);
        self.slot_count.push(0);
        self.vacant_slots += 1;
        self.slot_head.push(NONE);
        let next = self.points.insert(key.point(), slot).unwrap_or(NONE);
        self.slot_next_at_point.push(next);
        if key.frame == WORLD_FRAME {
            self.by_heading[usize::from(key.heading)].push(slot);
            self.by_place
                .entry((key.position, key.heading))
                .or_default()
                .push(slot);
        }
        self.index.insert(key, slot);
        slot
    }

    fn allocate(&mut self, holder: Holder) -> u32 {
        if self.free != NONE {
            let at = self.free;
            self.free = self.holders[at as usize].next;
            self.holders[at as usize] = holder;
            return at;
        }
        self.holders.push(holder);
        u32::try_from(self.holders.len() - 1).unwrap_or(NONE)
    }

    fn unlink(&mut self, slot: u32, member: Member, end: u32) {
        let mut previous = NONE;
        let mut at = self.slot_head[slot as usize];
        while at != NONE {
            let holder = self.holders[at as usize];
            if holder.member == member && holder.end == end {
                if previous == NONE {
                    self.slot_head[slot as usize] = holder.next;
                } else {
                    self.holders[previous as usize].next = holder.next;
                }
                self.holders[at as usize].next = self.free;
                self.free = at;
                return;
            }
            previous = at;
            at = holder.next;
        }
    }
}

fn studs_between(to: &Position, from: &Position) -> Option<(i128, i128)> {
    for k in 0..COEFFICIENTS {
        if k != REAL_AXIS && k != QUARTER_AXIS && to[k] != from[k] {
            return None;
        }
    }
    Some((
        to[REAL_AXIS] - from[REAL_AXIS],
        to[QUARTER_AXIS] - from[QUARTER_AXIS],
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::miss::{end_gap, EndAt};
    use brick_math::zeta16::{attach_pose16, compose_pose16, inverse_pose16, poses_join16};

    const STRAIGHT: [PieceEnd; 2] = [
        PieceEnd {
            pose: Pose16 {
                position: [-8, 0, 0, 0, 0, 0, 0, 0],
                heading: 8,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [8, 0, 0, 0, 0, 0, 0, 0],
                heading: 0,
            },
            rise_plates: 0,
        },
    ];

    const CURVE: [PieceEnd; 2] = [
        PieceEnd {
            pose: Pose16 {
                position: [0, 0, 0, 0, 0, 0, 0, 0],
                heading: 8,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [0, 0, 0, 40, -40, 0, 0, 0],
                heading: 15,
            },
            rise_plates: 0,
        },
    ];

    fn laid(placement: Pose16, ends: &[PieceEnd]) -> Vec<EndPose> {
        ends.iter()
            .map(|end| piece_end(&Pose16::IDENTITY, &placement, end, 0, WORLD_FRAME))
            .collect()
    }

    fn narrow(pose: &WidePose) -> Pose16 {
        Pose16::new(
            pose.position.map(|c| i64::try_from(c).unwrap()),
            pose.heading,
        )
    }

    fn after(previous: &[EndPose], ends: &[PieceEnd]) -> Pose16 {
        attach_pose16(&ends[0].pose, &narrow(&previous[1].pose))
    }

    fn held_from(ends: &[EndPose]) -> HeldTrack {
        HeldTrack::new(
            &ends
                .iter()
                .enumerate()
                .map(|(k, end)| HeldEnd {
                    pose: end.pose,
                    y_plates: end.y_plates,
                    instance: u32::try_from(k).unwrap_or(0),
                })
                .collect::<Vec<_>>(),
        )
    }

    const SWITCH: [PieceEnd; 3] = [
        PieceEnd {
            pose: Pose16 {
                position: [0, 0, 0, 0, 0, 0, 0, 0],
                heading: 8,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [32, 0, 0, 0, 0, 0, 0, 0],
                heading: 0,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [48, 0, 0, 0, -24, 40, 0, 0],
                heading: 1,
            },
            rise_plates: 0,
        },
    ];

    const CROSSING: [PieceEnd; 4] = [
        PieceEnd {
            pose: Pose16 {
                position: [0, 0, 0, 0, 0, 0, 0, 0],
                heading: 8,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [16, 0, 0, 0, 0, 0, 0, 0],
                heading: 0,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [8, 0, 0, 0, 8, 0, 0, 0],
                heading: 4,
            },
            rise_plates: 0,
        },
        PieceEnd {
            pose: Pose16 {
                position: [8, 0, 0, 0, -8, 0, 0, 0],
                heading: 12,
            },
            rise_plates: 0,
        },
    ];

    fn facing(end: &EndPose) -> Pose16 {
        narrow(&end.pose)
    }

    #[test]
    fn only_the_chain_leaving_a_turnouts_diverging_leg_is_a_siding() {
        let mut network = TrackNetwork::new();
        let switch = laid(Pose16::IDENTITY, &SWITCH);
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &switch)
            .unwrap();
        let on_branch = laid(
            attach_pose16(&STRAIGHT[0].pose, &facing(&switch[2])),
            &STRAIGHT,
        );
        network
            .insert(Member { owner: 1, piece: 1 }, 0, &on_branch)
            .unwrap();
        let on_straight = laid(
            attach_pose16(&STRAIGHT[0].pose, &facing(&switch[1])),
            &STRAIGHT,
        );
        network
            .insert(Member { owner: 1, piece: 2 }, 0, &on_straight)
            .unwrap();
        let crossing = laid(Pose16::new([0, 0, 0, 0, 64, 0, 0, 0], 0), &CROSSING);
        network
            .insert(Member { owner: 2, piece: 0 }, 0, &crossing)
            .unwrap();

        assert!(network.off_diverging_leg(&facing(&on_branch[1])));
        assert!(!network.off_diverging_leg(&facing(&on_straight[1])));
        assert!(!network.off_diverging_leg(&facing(&switch[0])));
        for end in &crossing {
            assert!(!network.off_diverging_leg(&facing(end)));
        }
        assert!(!network.off_diverging_leg(&Pose16::new([200, 0, 0, 0, 200, 0, 0, 0], 0)));
    }

    #[test]
    fn a_straight_attached_to_another_joins_it_and_leaves_two_open_ends() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let second = laid(after(&first, &STRAIGHT), &STRAIGHT);
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &first)
            .unwrap();
        network
            .insert(Member { owner: 1, piece: 1 }, 0, &second)
            .unwrap();
        let mut open = Vec::new();
        network.open_ends(&mut open);
        let partner = network.partner(Member { owner: 1, piece: 0 }, 1);

        assert!(poses_join16(
            &narrow(&first[1].pose),
            &narrow(&second[0].pose)
        ));
        assert_eq!(network.joins(), 1);
        assert_eq!(
            open,
            [
                EndRef {
                    member: Member { owner: 1, piece: 0 },
                    end: 0
                },
                EndRef {
                    member: Member { owner: 1, piece: 1 },
                    end: 1
                },
            ]
        );
        assert_eq!(
            partner,
            Some(EndRef {
                member: Member { owner: 1, piece: 1 },
                end: 0
            })
        );
    }

    #[test]
    fn a_piece_moved_many_times_leaves_no_trail_for_a_held_piece_to_scan() {
        let at = |studs: i64| {
            let mut position = ZERO;
            position[REAL_AXIS] = studs;
            laid(Pose16::new(position, 0), &STRAIGHT)
        };
        let still = Member { owner: 1, piece: 0 };
        let moving = Member { owner: 2, piece: 0 };
        let mut network = TrackNetwork::new();
        network.insert(still, 0, &at(0)).unwrap();
        for step in 1..=10_000 {
            network.insert(moving, 0, &at(step * 100)).unwrap();
            network.remove(moving).unwrap();
        }
        network.insert(moving, 0, &at(16)).unwrap();

        let mut probes = NetworkProbes::default();
        let window = Window {
            pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
            turns: 1,
            cells: 100,
        };
        let mut proposed = Vec::new();
        network.propose(&held_from(&at(0)), window, None, &mut proposed, &mut probes);
        assert!(probes.slots_scanned < 1_000, "{probes:?}");
        assert_eq!(network.joins(), 1);
        assert_eq!(
            network.partner(still, 1),
            Some(EndRef {
                member: moving,
                end: 0
            })
        );
        assert_eq!(
            network.partner(moving, 0),
            Some(EndRef {
                member: still,
                end: 1
            })
        );
        network.remove(still).unwrap();
        network.remove(moving).unwrap();
        assert_eq!(network.joins(), 0);
    }

    fn scanned_miss(
        network: &TrackNetwork,
        key: &Key,
        except: Option<u32>,
    ) -> Option<(u32, EndGap)> {
        let at = |key: &Key| EndAt {
            position: key.position,
            heading: i64::from(key.heading),
            plates: i64::from(key.y_plates),
        };
        let held = at(key);
        let facing = heading_index(held.heading + HALF_TURN);
        let mut nearest: Option<(u32, EndGap)> = None;
        for &slot in &network.by_heading[usize::from(facing)] {
            let open = &network.slot_key[slot as usize];
            if network.live_except(slot, except) != 1 || network.point_live(open, except) != 1 {
                continue;
            }
            let Some(gap) = end_gap(&held, &at(open)) else {
                continue;
            };
            let near = i128::from(gap.along.abs()) <= NEAR_MISS_STUDS
                && i128::from(gap.aside.abs()) <= NEAR_MISS_STUDS
                && gap.plates.abs() <= i64::from(BRICK_LDU / PLATE_LDU);
            if near && nearest.is_none_or(|(_, best)| gap.nearer_than(best)) {
                nearest = Some((network.live_owner(slot, except), gap));
            }
        }
        nearest
    }

    #[test]
    fn the_indexed_near_miss_finds_what_a_scan_of_every_facing_end_finds() {
        let mut network = TrackNetwork::new();
        let placed = [
            (0, 0, 0, 0),
            (1, 1, 8, 1),
            (1, -1, 8, -1),
            (-3, 2, 4, 3),
            (2, 4, 12, -2),
            (0, 6, 8, 0),
            (5, 0, 8, 4),
            (-2, -2, 8, 0),
            (30, 2, 0, 0),
            (30, -2, 0, 0),
        ];
        for (owner, (x, z, heading, plates)) in (1u32..).zip(placed) {
            let mut position = ZERO;
            position[REAL_AXIS] = x;
            position[QUARTER_AXIS] = z;
            let piece = Pose16::new(position, heading);
            for (k, ends) in [&STRAIGHT[..], &CURVE[..]].into_iter().enumerate() {
                let ends: Vec<EndPose> = ends
                    .iter()
                    .map(|end| piece_end(&Pose16::IDENTITY, &piece, end, plates, WORLD_FRAME))
                    .collect();
                network
                    .insert(
                        Member {
                            owner,
                            piece: u32::try_from(k).unwrap(),
                        },
                        0,
                        &ends,
                    )
                    .unwrap();
            }
        }
        let held = held_from(&laid(Pose16::IDENTITY, &[STRAIGHT[0], CURVE[1]]));
        let mut compared = 0;
        let mut found = 0;
        for turn in QuarterTurn::ALL {
            for x in (-8..=8).chain(26..=34) {
                for z in -8..=8 {
                    for y_plates in [-4, -1, 0, 1, 4] {
                        let pose = LatticePose::new(x * STUD_LDU, z * STUD_LDU, y_plates, turn);
                        for end in 0..held.len() {
                            let key = held.placed(end, pose).unwrap();
                            if network.point_live(&key, None) != 0 {
                                continue;
                            }
                            for except in [None, Some(2)] {
                                let indexed = network.nearest_miss(&key, except);
                                assert_eq!(indexed, scanned_miss(&network, &key, except));
                                compared += 1;
                                found += usize::from(indexed.is_some());
                            }
                        }
                    }
                }
            }
        }
        assert!(found > 100 && found < compared);
    }

    #[test]
    fn every_spot_the_miss_rule_admits_is_found_and_none_a_brick_past_it() {
        let held = held_from(&laid(Pose16::IDENTITY, &[STRAIGHT[0], CURVE[1]]));
        let reach = NEAR_MISS_STUDS as i64;
        let rise = i64::from(BRICK_LDU / PLATE_LDU);
        for end in 0..held.len() {
            let key = held
                .placed(end, LatticePose::new(0, 0, 0, QuarterTurn::R0))
                .unwrap();
            let heading = i64::from(key.heading);
            for along in -reach..=reach {
                for aside in -reach..=reach {
                    for plates in [-rise - 1, -rise, 0, rise, rise + 1] {
                        if (along, aside, plates) == (0, 0, 0) {
                            continue;
                        }
                        let mut step = [0i128; COEFFICIENTS];
                        step[REAL_AXIS] = i128::from(along);
                        step[QUARTER_AXIS] = i128::from(aside);
                        let open = EndPose {
                            pose: WidePose {
                                position: add(&key.position, &rotate(&step, heading)),
                                heading: heading + HALF_TURN,
                            },
                            y_plates: key.y_plates + plates as i32,
                            frame: WORLD_FRAME,
                        };
                        let mut network = TrackNetwork::new();
                        network
                            .insert(Member { owner: 5, piece: 0 }, 0, &[open])
                            .unwrap();
                        let expected = (plates.abs() <= rise).then_some((
                            5,
                            EndGap {
                                along,
                                aside,
                                plates,
                            },
                        ));
                        assert_eq!(
                            network.nearest_miss(&key, None),
                            expected,
                            "held end {end} at {along} along, {aside} aside, {plates} plates"
                        );
                        assert_eq!(scanned_miss(&network, &key, None), expected);
                    }
                }
            }
        }
    }

    #[test]
    fn a_held_end_at_the_seam_joins_its_neighbour_or_names_how_far_it_misses() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        network
            .insert(Member { owner: 7, piece: 0 }, 0, &first)
            .unwrap();
        let held = held_from(&laid(after(&first, &STRAIGHT), &STRAIGHT));
        let seam = |x, z, y_plates, except| {
            let mut out = Vec::new();
            network.seam(
                &held,
                LatticePose::new(x, z, y_plates, QuarterTurn::R0),
                except,
                &[],
                &mut out,
            );
            out
        };
        let missed = |along, aside, plates| {
            vec![SeamEnd {
                end: 0,
                owner: 7,
                gap: Some(EndGap {
                    along,
                    aside,
                    plates,
                }),
                source: MissSource::Near,
            }]
        };

        assert_eq!(
            seam(0, 0, 0, None),
            [SeamEnd {
                end: 0,
                owner: 7,
                gap: None,
                source: MissSource::Near,
            }]
        );
        assert_eq!(seam(20, 0, 0, None), missed(1, 0, 0));
        assert_eq!(seam(0, 20, 0, None), missed(0, 1, 0));
        assert_eq!(seam(0, 0, 1, None), missed(0, 0, -1));
        assert_eq!(seam(100, 0, 0, None), []);
        assert_eq!(seam(0, 0, 0, Some(7)), []);
    }

    #[test]
    fn a_held_end_across_a_pinned_neighbour_s_seam_names_a_far_miss_of_its_track() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        network
            .insert(Member { owner: 7, piece: 0 }, 0, &first)
            .unwrap();
        let held = held_from(&laid(after(&first, &STRAIGHT), &STRAIGHT));
        let seam = |x, z, y_plates, pinned: &[u32]| {
            let mut out = Vec::new();
            network.seam(
                &held,
                LatticePose::new(x, z, y_plates, QuarterTurn::R0),
                None,
                pinned,
                &mut out,
            );
            out.into_iter()
                .map(
                    |SeamEnd {
                         owner, gap, source, ..
                     }| (owner, gap, source),
                )
                .collect::<Vec<_>>()
        };
        let far = Some(EndGap {
            along: 0,
            aside: 6,
            plates: -4,
        });

        assert_eq!(seam(0, 120, 4, &[7]), [(7, far, MissSource::Pinned)]);
        assert_eq!(seam(0, 120, 4, &[]), []);
        assert_eq!(seam(0, 120, 4, &[8]), []);
        assert_eq!(seam(100, 120, 4, &[7]), []);
        assert_eq!(
            seam(0, 20, 0, &[7]),
            [(
                7,
                Some(EndGap {
                    along: 0,
                    aside: 1,
                    plates: 0
                }),
                MissSource::Near
            )]
        );
    }

    #[test]
    fn a_held_model_whose_own_ends_crowd_a_point_joins_nothing_there() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &first)
            .unwrap();
        let next = laid(after(&first, &STRAIGHT), &STRAIGHT);
        let single = held_from(&next);
        let doubled = held_from(&[next.as_slice(), next.as_slice()].concat());
        let at = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        let window = Window {
            pose: at,
            cells: 40,
            turns: 1,
        };
        let mut single_proposals = Vec::new();
        let mut doubled_proposals = Vec::new();
        network.propose(
            &single,
            window,
            None,
            &mut single_proposals,
            &mut NetworkProbes::default(),
        );
        network.propose(
            &doubled,
            window,
            None,
            &mut doubled_proposals,
            &mut NetworkProbes::default(),
        );

        assert_eq!(network.count(&single, at, None), 1);
        assert_eq!(network.count(&doubled, at, None), 0);
        assert!(single_proposals.contains(&at));
        assert!(doubled_proposals.is_empty());
    }

    #[test]
    fn three_ends_at_one_point_join_none_of_them_and_a_held_end_never_joins_a_crowded_point() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let second = laid(after(&first, &STRAIGHT), &STRAIGHT);
        let third = laid(after(&first, &STRAIGHT), &STRAIGHT);
        for (piece, ends) in [&first, &second, &third].into_iter().enumerate() {
            network
                .insert(
                    Member {
                        owner: 1,
                        piece: u32::try_from(piece).unwrap_or(0),
                    },
                    0,
                    ends,
                )
                .unwrap();
        }
        let mut open = Vec::new();
        network.open_ends(&mut open);
        let mut crowd = Vec::new();
        network.point_holders(Member { owner: 1, piece: 0 }, 1, &mut crowd);
        let held = held_from(&laid(Pose16::IDENTITY, &STRAIGHT));
        let mut proposals = Vec::new();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
                cells: 40,
                turns: 1,
            },
            None,
            &mut proposals,
            &mut NetworkProbes::default(),
        );

        assert_eq!(network.joins(), 0);
        assert_eq!(network.partner(Member { owner: 1, piece: 0 }, 1), None);
        assert_eq!(open.len(), 6);
        assert_eq!(crowd.len(), 3);
        assert!(proposals
            .iter()
            .all(|pose| network.count(&held, *pose, None) == 0 || !(pose.x == 320 && pose.z == 0)));
    }

    #[test]
    fn sixteen_curves_close_a_circle_with_no_open_end_whoever_owns_each_piece() {
        let mut network = TrackNetwork::new();
        let mut placement = Pose16::IDENTITY;
        for k in 0..16u32 {
            let ends = laid(placement, &CURVE);
            network
                .insert(
                    Member {
                        owner: k % 3,
                        piece: k,
                    },
                    k,
                    &ends,
                )
                .unwrap();
            placement = after(&ends, &CURVE);
        }
        let mut open = Vec::new();
        network.open_ends(&mut open);

        assert_eq!(placement, Pose16::IDENTITY);
        assert_eq!(network.joins(), 16);
        assert!(open.is_empty());
    }

    #[test]
    fn every_point_answers_the_live_ends_its_sixteen_headings_hold_for_every_owner_left_out() {
        let mut network = TrackNetwork::new();
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = |bound: u64| {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % bound
        };
        let mut live: Vec<Member> = Vec::new();
        let mut crowded = 0;
        let mut shared = 0;
        for step in 0..600u32 {
            if !live.is_empty() && next(3) == 0 {
                let at = usize::try_from(next(live.len() as u64)).unwrap_or(0);
                network.remove(live.swap_remove(at)).unwrap();
            } else {
                let shape: &[PieceEnd] = if next(2) == 0 { &STRAIGHT } else { &CURVE };
                let mut position = ZERO;
                position[REAL_AXIS] = i64::try_from(next(5)).unwrap_or(0) * 8;
                let placement = Pose16::new(position, i64::try_from(next(2) * 8).unwrap_or(0));
                let member = Member {
                    owner: u32::try_from(next(4)).unwrap_or(0),
                    piece: step,
                };
                network.insert(member, 0, &laid(placement, shape)).unwrap();
                live.push(member);
            }
            for &key in &network.slot_key {
                let scanned = |except: Option<u32>| -> u32 {
                    (0..HEADINGS)
                        .map(|heading| {
                            network.live_at(&key.headed(heading_index(heading as i64)), except)
                        })
                        .sum()
                };
                for except in [None, Some(0), Some(1), Some(2), Some(3)] {
                    assert_eq!(network.point_live(&key, except), scanned(except));
                }
                crowded += usize::from(scanned(None) > 2);
                shared += usize::from(
                    (0..4)
                        .filter(|&owner| scanned(Some(owner)) < scanned(None))
                        .count()
                        > 1,
                );
            }
        }

        assert!(crowded > 0 && shared > 0);
    }

    #[test]
    fn ends_at_the_same_place_but_another_height_or_frame_never_join() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let mut raised = laid(after(&first, &STRAIGHT), &STRAIGHT);
        for end in &mut raised {
            end.y_plates = 1;
        }
        let mut framed = laid(after(&first, &STRAIGHT), &STRAIGHT);
        for end in &mut framed {
            end.frame = 7;
        }
        network
            .insert(Member { owner: 0, piece: 0 }, 0, &first)
            .unwrap();
        network
            .insert(Member { owner: 0, piece: 1 }, 0, &raised)
            .unwrap();
        network
            .insert(Member { owner: 0, piece: 2 }, 0, &framed)
            .unwrap();

        assert_eq!(network.joins(), 0);
    }

    #[test]
    fn removing_a_member_or_an_owner_takes_exactly_its_ends_out() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let second = laid(after(&first, &STRAIGHT), &STRAIGHT);
        let third = laid(after(&second, &STRAIGHT), &STRAIGHT);
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &first)
            .unwrap();
        network
            .insert(Member { owner: 2, piece: 0 }, 0, &second)
            .unwrap();
        network
            .insert(Member { owner: 2, piece: 1 }, 0, &third)
            .unwrap();

        assert_eq!(
            network.insert(Member { owner: 2, piece: 1 }, 0, &third),
            Err(NetworkError::MemberTwice(Member { owner: 2, piece: 1 }))
        );
        assert_eq!(network.joins(), 2);
        network.remove(Member { owner: 2, piece: 0 }).unwrap();
        assert_eq!(network.joins(), 0);
        assert_eq!(
            network.remove(Member { owner: 2, piece: 0 }),
            Err(NetworkError::UnknownMember(Member { owner: 2, piece: 0 }))
        );
        network
            .insert(Member { owner: 2, piece: 0 }, 0, &second)
            .unwrap();
        assert_eq!(network.remove_owner(2), 2);
        assert_eq!(network.member_count(), 1);
        assert_eq!(network.joins(), 0);
    }

    #[test]
    fn a_held_straight_is_proposed_exactly_where_its_end_meets_an_open_end_and_counts_one_joint() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        network
            .insert(Member { owner: 9, piece: 0 }, 4, &first)
            .unwrap();
        let held = held_from(&laid(Pose16::IDENTITY, &STRAIGHT));
        let mut out = Vec::new();
        let mut probes = NetworkProbes::default();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(300, 20, 0, QuarterTurn::R0),
                turns: 1,
                cells: 2,
            },
            None,
            &mut out,
            &mut probes,
        );
        let mut mates = Vec::new();
        network.mates(
            &held,
            LatticePose::new(320, 0, 0, QuarterTurn::R0),
            None,
            &mut mates,
        );

        assert_eq!(out, [LatticePose::new(320, 0, 0, QuarterTurn::R0)]);
        assert_eq!(network.count(&held, out[0], None), 1);
        assert_eq!(
            network.count(&held, LatticePose::new(300, 0, 0, QuarterTurn::R0), None),
            0
        );
        assert_eq!(
            mates,
            [Mate {
                held_end: 0,
                owner: 9,
                held_instance: 0,
                instance: 4
            }]
        );
        assert!(network.joins_part(&held, out[0], None, 0, 9, 4));
        assert!(!network.joins_part(&held, out[0], None, 1, 9, 4));
    }

    #[test]
    fn a_held_end_never_joins_an_end_another_piece_already_joins() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let second = laid(after(&first, &STRAIGHT), &STRAIGHT);
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &first)
            .unwrap();
        network
            .insert(Member { owner: 1, piece: 1 }, 0, &second)
            .unwrap();
        let held = held_from(&laid(Pose16::IDENTITY, &STRAIGHT));
        let mut out = Vec::new();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(320, 0, 0, QuarterTurn::R0),
                turns: 1,
                cells: 1,
            },
            None,
            &mut out,
            &mut NetworkProbes::default(),
        );

        assert!(out.is_empty());
        assert_eq!(
            network.count(&held, LatticePose::new(320, 0, 0, QuarterTurn::R0), None),
            0
        );
    }

    #[test]
    fn a_placed_model_asked_about_in_place_sees_its_partners_past_its_own_ends() {
        let mut network = TrackNetwork::new();
        let first = laid(Pose16::IDENTITY, &STRAIGHT);
        let second = laid(after(&first, &STRAIGHT), &STRAIGHT);
        network
            .insert(Member { owner: 1, piece: 0 }, 3, &first)
            .unwrap();
        network
            .insert(Member { owner: 2, piece: 0 }, 0, &second)
            .unwrap();
        let held = held_from(&laid(Pose16::IDENTITY, &STRAIGHT));
        let at = LatticePose::new(320, 0, 0, QuarterTurn::R0);
        let mut mates = Vec::new();
        network.mates(&held, at, Some(2), &mut mates);

        assert_eq!(network.count(&held, at, None), 0);
        assert_eq!(network.count(&held, at, Some(2)), 1);
        assert_eq!(
            mates,
            [Mate {
                held_end: 0,
                owner: 1,
                held_instance: 0,
                instance: 3
            }]
        );
        assert!(network.joins_part(&held, at, Some(2), 0, 1, 3));
        assert!(!network.joins_part(&held, at, Some(1), 0, 1, 3));
    }

    #[test]
    fn a_held_end_is_proposed_only_within_the_window_and_only_on_whole_studs() {
        let mut network = TrackNetwork::new();
        let curve = laid(Pose16::IDENTITY, &CURVE);
        network
            .insert(Member { owner: 3, piece: 0 }, 0, &curve)
            .unwrap();
        let held = held_from(&laid(Pose16::IDENTITY, &STRAIGHT));
        let mut out = Vec::new();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
                turns: 4,
                cells: 64,
            },
            None,
            &mut out,
            &mut NetworkProbes::default(),
        );

        assert_eq!(
            out,
            [
                LatticePose::new(-160, 0, 0, QuarterTurn::R0),
                LatticePose::new(-160, 0, 0, QuarterTurn::R180),
            ]
        );
        let mut far = Vec::new();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(2000, 0, 0, QuarterTurn::R0),
                turns: 4,
                cells: 2,
            },
            None,
            &mut far,
            &mut NetworkProbes::default(),
        );
        assert!(far.is_empty());
    }

    #[test]
    fn a_model_piece_is_placed_through_its_lattice_frame_as_the_pose_ops_compose_it() {
        let pose = LatticePose::new(40, -60, 2, QuarterTurn::R90);
        let frame = lattice_frame(pose).unwrap();
        let piece = Pose16::new([3, 0, 0, 0, 1, 0, 0, 0], 4);
        let end = piece_end(&frame, &piece, &STRAIGHT[1], pose.y_plates, WORLD_FRAME);

        assert_eq!(frame, Pose16::new([2, 0, 0, 0, -3, 0, 0, 0], 12));
        assert_eq!(
            end.pose,
            WidePose::of(&compose_pose16(
                &compose_pose16(&frame, &piece),
                &STRAIGHT[1].pose
            ))
        );
        assert_eq!(
            compose_pose16(&inverse_pose16(&frame), &narrow(&end.pose)),
            compose_pose16(&piece, &STRAIGHT[1].pose)
        );
        assert_eq!(end.y_plates, 2);
        assert_eq!(
            lattice_frame(LatticePose::new(10, 0, 0, QuarterTurn::R0)),
            None
        );
    }

    #[test]
    fn straights_whose_ends_pass_64_bits_join_exactly_once_composed_from_frames_at_the_coefficient_limits(
    ) {
        let mut network = TrackNetwork::new();
        let frame = Pose16::new([i64::MIN, 0, 0, 0, i64::MAX, 0, 0, 0], 0);
        let first_at = Pose16::new([i64::MIN + 4, 0, 0, 0, 0, 0, 0, 0], 0);
        let second_at = Pose16::new([i64::MIN + 20, 0, 0, 0, 0, 0, 0, 0], 0);
        let ends = |placement: &Pose16| -> Vec<EndPose> {
            STRAIGHT
                .iter()
                .map(|end| piece_end(&frame, placement, end, 0, WORLD_FRAME))
                .collect()
        };
        let (first, second) = (ends(&first_at), ends(&second_at));
        network
            .insert(Member { owner: 1, piece: 0 }, 0, &first)
            .unwrap();
        network
            .insert(Member { owner: 1, piece: 1 }, 0, &second)
            .unwrap();
        let mut open = Vec::new();
        network.open_ends(&mut open);

        assert!(first
            .iter()
            .chain(&second)
            .any(|end| i64::try_from(end.pose.position[REAL_AXIS]).is_err()));
        assert_eq!(network.joins(), 1);
        assert_eq!(
            network.partner(Member { owner: 1, piece: 0 }, 1),
            Some(EndRef {
                member: Member { owner: 1, piece: 1 },
                end: 0
            })
        );
        assert_eq!(open.len(), 2);
    }

    #[test]
    fn a_held_end_at_the_most_negative_coefficient_turns_through_every_quarter_and_joins_nothing_far_from_it(
    ) {
        let mut network = TrackNetwork::new();
        network
            .insert(
                Member { owner: 1, piece: 0 },
                0,
                &laid(Pose16::IDENTITY, &STRAIGHT),
            )
            .unwrap();
        let held = HeldTrack::new(&[HeldEnd {
            pose: WidePose::of(&Pose16::new(
                [i64::MIN, i64::MIN, 0, 0, i64::MIN, 0, 0, 0],
                0,
            )),
            y_plates: 0,
            instance: 0,
        }]);
        let mut out = Vec::new();
        network.propose(
            &held,
            Window {
                pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
                turns: 4,
                cells: 64,
            },
            None,
            &mut out,
            &mut NetworkProbes::default(),
        );

        assert!(out.is_empty());
        assert_eq!(
            network.count(&held, LatticePose::new(0, 0, 0, QuarterTurn::R270), None),
            0
        );
    }

    fn held_ends(ends: &[EndPose]) -> Vec<HeldEnd> {
        ends.iter()
            .enumerate()
            .map(|(k, end)| HeldEnd {
                pose: end.pose,
                y_plates: end.y_plates,
                instance: u32::try_from(k).unwrap_or(0),
            })
            .collect()
    }

    #[test]
    fn holding_another_model_and_back_refills_the_held_buffers_in_place() {
        let straight = held_ends(&laid(Pose16::IDENTITY, &STRAIGHT));
        let curve = held_ends(&laid(Pose16::IDENTITY, &CURVE));
        let buffers = |held: &HeldTrack| {
            (
                held.ends.as_ptr(),
                held.turned.each_ref().map(|turned| turned.as_ptr()),
            )
        };
        let mut held = HeldTrack::new(&straight);
        let first = buffers(&held);
        held.hold(&curve);
        held.hold(&straight);
        let fresh = HeldTrack::new(&straight);

        assert_eq!(buffers(&held), first);
        assert_eq!(held.ends, fresh.ends);
        assert_eq!(held.turned, fresh.turned);
    }
}
