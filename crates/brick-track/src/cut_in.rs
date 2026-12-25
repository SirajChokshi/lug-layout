use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use brick_math::zeta16::{
    attach_pose16, compose_pose16, conjugate, normalize_heading, rotate, subtract, to_studs,
    Pose16, Zeta16, HALF_TURN,
};

const RUN_REACH: usize = 16;
const RUN_PIECE_ENDS: usize = 2;
const NO_END: usize = usize::MAX;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaidEnds {
    pub piece: u32,
    pub y_plates: i32,
    pub rise: i32,
    pub ends: Vec<Pose16>,
    pub partners: Vec<Option<usize>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeldBlueprint {
    pub pieces: Vec<u32>,
    pub ends: Vec<Pose16>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CutIn {
    pub placement: Pose16,
    pub y_plates: i32,
    pub replaces: Vec<usize>,
    pub joins: usize,
    pub ends: [usize; 2],
    pub other_runs: usize,
    pub off_joint_studs: Option<f64>,
}

#[derive(Clone, Copy)]
struct Link {
    placement: usize,
    entry: usize,
    exit: usize,
}

struct Laid<'a> {
    placements: &'a [LaidEnds],
    liftable: usize,
    start: Vec<usize>,
    owner: Vec<usize>,
    poses: Vec<Pose16>,
    partners: Vec<usize>,
    ends_at: HashMap<PoseKey, Vec<usize>>,
    pieces_along: HashMap<LineKey, Vec<usize>>,
}

type PoseKey = (Zeta16, i64);
type LineKey = (i64, Zeta16);

fn pose_key(pose: &Pose16) -> PoseKey {
    (pose.position, normalize_heading(pose.heading))
}

fn line_key(heading: i64, position: &Zeta16) -> LineKey {
    let along = normalize_heading(heading) % HALF_TURN;
    let turned = rotate(position, -along);
    (along, subtract(&turned, &conjugate(&turned)))
}

const WIDE_LIMBS: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Wide {
    negative: bool,
    limbs: [u64; WIDE_LIMBS],
}

impl Wide {
    fn of(value: i128) -> Wide {
        let magnitude = value.unsigned_abs();
        let mut limbs = [0; WIDE_LIMBS];
        limbs[0] = (magnitude & u128::from(u64::MAX)) as u64;
        limbs[1] = (magnitude >> 64) as u64;
        Wide {
            negative: value < 0,
            limbs,
        }
    }

    fn is_zero(&self) -> bool {
        self.limbs.iter().all(|&limb| limb == 0)
    }

    fn sign(&self) -> i8 {
        if self.is_zero() {
            0
        } else if self.negative {
            -1
        } else {
            1
        }
    }

    fn magnitude_order(&self, other: &Wide) -> Ordering {
        for k in (0..WIDE_LIMBS).rev() {
            match self.limbs[k].cmp(&other.limbs[k]) {
                Ordering::Equal => {}
                order => return order,
            }
        }
        Ordering::Equal
    }

    fn negate(self) -> Wide {
        Wide {
            negative: !self.negative && !self.is_zero(),
            limbs: self.limbs,
        }
    }

    fn add(self, other: Wide) -> Wide {
        if self.negative == other.negative {
            let mut limbs = [0; WIDE_LIMBS];
            let mut carry = 0u128;
            for k in 0..WIDE_LIMBS {
                let sum = u128::from(self.limbs[k]) + u128::from(other.limbs[k]) + carry;
                limbs[k] = (sum & u128::from(u64::MAX)) as u64;
                carry = sum >> 64;
            }
            return Wide {
                negative: self.negative,
                limbs,
            };
        }
        let (large, small) = if self.magnitude_order(&other) == Ordering::Less {
            (other, self)
        } else {
            (self, other)
        };
        let mut limbs = [0; WIDE_LIMBS];
        let mut borrow = 0i128;
        for k in 0..WIDE_LIMBS {
            let mut difference = i128::from(large.limbs[k]) - i128::from(small.limbs[k]) - borrow;
            borrow = 0;
            if difference < 0 {
                difference += 1i128 << 64;
                borrow = 1;
            }
            limbs[k] = difference as u64;
        }
        let result = Wide {
            negative: large.negative,
            limbs,
        };
        if result.is_zero() {
            Wide::of(0)
        } else {
            result
        }
    }

    fn sub(self, other: Wide) -> Wide {
        self.add(other.negate())
    }

    fn mul(self, other: Wide) -> Wide {
        let mut limbs = [0u64; WIDE_LIMBS];
        for i in 0..WIDE_LIMBS {
            let mut carry = 0u128;
            for j in 0..WIDE_LIMBS - i {
                let product = u128::from(self.limbs[i]) * u128::from(other.limbs[j])
                    + u128::from(limbs[i + j])
                    + carry;
                limbs[i + j] = (product & u128::from(u64::MAX)) as u64;
                carry = product >> 64;
            }
        }
        let result = Wide {
            negative: self.negative != other.negative,
            limbs,
        };
        if result.is_zero() {
            Wide::of(0)
        } else {
            result
        }
    }

    fn twice(self) -> Wide {
        self.add(self)
    }
}

#[derive(Clone, Copy)]
struct RootTwo {
    whole: Wide,
    root: Wide,
}

impl RootTwo {
    fn sign(self) -> i8 {
        let whole = self.whole.sign();
        let root = self.root.sign();
        if whole == 0 || root == 0 || whole == root {
            return if whole == 0 { root } else { whole };
        }
        let squares = self
            .whole
            .mul(self.whole)
            .sub(self.root.mul(self.root).twice())
            .sign();
        if squares > 0 {
            whole
        } else {
            root
        }
    }

    fn square(self) -> RootTwo {
        RootTwo {
            whole: self
                .whole
                .mul(self.whole)
                .add(self.root.mul(self.root).twice()),
            root: self.whole.mul(self.root).twice(),
        }
    }
}

fn real_sign(value: &Zeta16) -> i8 {
    let [c0, c1, c2, c3, _, c5, c6, c7] = value.map(i128::from);
    let a = c0;
    let b = c1 - c7;
    let c = c2 - c6;
    let d = c3 - c5;
    let flat = RootTwo {
        whole: Wide::of(2 * a),
        root: Wide::of(c),
    };
    let slanted_sign = {
        let b_sign = b.signum() as i8;
        let d_sign = d.signum() as i8;
        if b_sign == 0 || d_sign == 0 || b_sign == d_sign {
            if b_sign == 0 {
                d_sign
            } else {
                b_sign
            }
        } else {
            let bb = Wide::of(b).mul(Wide::of(b));
            let dd = Wide::of(d).mul(Wide::of(d));
            let gap = RootTwo {
                whole: bb.sub(dd).twice(),
                root: bb.add(dd),
            }
            .sign();
            if gap > 0 {
                b_sign
            } else {
                d_sign
            }
        }
    };
    let flat_sign = flat.sign();
    if slanted_sign == 0 || flat_sign == 0 || flat_sign == slanted_sign {
        return if flat_sign == 0 {
            slanted_sign
        } else {
            flat_sign
        };
    }
    let bb = Wide::of(b).mul(Wide::of(b));
    let dd = Wide::of(d).mul(Wide::of(d));
    let bd = Wide::of(b).mul(Wide::of(d));
    let slanted_square = RootTwo {
        whole: bb.add(dd).twice(),
        root: bb.sub(dd).add(bd.twice()),
    };
    let flat_square = flat.square();
    let gap = RootTwo {
        whole: flat_square.whole.sub(slanted_square.whole),
        root: flat_square.root.sub(slanted_square.root),
    }
    .sign();
    if gap > 0 {
        flat_sign
    } else {
        slanted_sign
    }
}

fn imaginary_is_zero(value: &Zeta16) -> bool {
    let [_, c1, c2, c3, c4, c5, c6, c7] = *value;
    c4 == 0 && c3 == -c5 && c2 == -c6 && c1 == -c7
}

impl<'a> Laid<'a> {
    fn of(placements: &'a [LaidEnds], liftable: usize) -> Laid<'a> {
        let mut start = Vec::with_capacity(placements.len() + 1);
        let mut owner = Vec::new();
        let mut poses = Vec::new();
        let mut partners = Vec::new();
        let mut ends_at: HashMap<PoseKey, Vec<usize>> = HashMap::new();
        for (index, placement) in placements.iter().enumerate() {
            start.push(poses.len());
            for (end, pose) in placement.ends.iter().enumerate() {
                ends_at.entry(pose_key(pose)).or_default().push(poses.len());
                owner.push(index);
                poses.push(*pose);
                partners.push(
                    placement
                        .partners
                        .get(end)
                        .copied()
                        .flatten()
                        .unwrap_or(NO_END),
                );
            }
        }
        start.push(poses.len());
        let mut laid = Laid {
            placements,
            liftable,
            start,
            owner,
            poses,
            partners,
            ends_at,
            pieces_along: HashMap::new(),
        };
        for placement in 0..placements.len() {
            if laid.end_count(placement) != RUN_PIECE_ENDS {
                continue;
            }
            let near = laid.poses[laid.start[placement]];
            let far = laid.poses[laid.start[placement] + 1];
            laid.pieces_along
                .entry(line_key(far.heading, &near.position))
                .or_default()
                .push(placement);
        }
        laid
    }

    fn end_count(&self, placement: usize) -> usize {
        self.start[placement + 1] - self.start[placement]
    }

    fn in_run(&self, placement: usize, y_plates: i32) -> bool {
        let laid = &self.placements[placement];
        placement < self.liftable
            && self.end_count(placement) == RUN_PIECE_ENDS
            && laid.rise == 0
            && laid.y_plates == y_plates
    }

    fn joined(&self, end: usize) -> usize {
        usize::from(self.partners[end] != NO_END)
    }

    fn walk(&self, from: usize, y_plates: i32, seen: &mut HashSet<usize>) -> Vec<Link> {
        let mut links = Vec::new();
        let mut end = from;
        while links.len() < RUN_REACH {
            let entry = self.partners[end];
            if entry == NO_END {
                break;
            }
            let placement = self.owner[entry];
            if seen.contains(&placement) || !self.in_run(placement, y_plates) {
                break;
            }
            let start = self.start[placement];
            let exit = if entry == start { start + 1 } else { start };
            links.push(Link {
                placement,
                entry,
                exit,
            });
            seen.insert(placement);
            end = exit;
        }
        links
    }

    fn run_through(&self, through: usize) -> Vec<Link> {
        let y_plates = self.placements[through].y_plates;
        if !self.in_run(through, y_plates) {
            return Vec::new();
        }
        let start = self.start[through];
        let mut seen = HashSet::from([through]);
        let ahead = self.walk(start + 1, y_plates, &mut seen);
        let behind = self.walk(start, y_plates, &mut seen);
        let mut links: Vec<Link> = behind
            .into_iter()
            .rev()
            .map(|link| Link {
                placement: link.placement,
                entry: link.exit,
                exit: link.entry,
            })
            .collect();
        links.push(Link {
            placement: through,
            entry: start,
            exit: start + 1,
        });
        links.extend(ahead);
        links
    }

    fn laid_end_at(&self, pose: &Pose16) -> usize {
        self.ends_at
            .get(&pose_key(pose))
            .and_then(|ends| {
                ends.iter()
                    .copied()
                    .find(|&end| self.owner[end] < self.liftable)
            })
            .unwrap_or(NO_END)
    }

    fn stretch_from(&self, start: usize, candidates: &[usize]) -> Option<(usize, Vec<usize>)> {
        let links = self.run_through(self.owner[start]);
        let from = links
            .iter()
            .position(|link| link.entry == start || link.exit == start)?;
        let forward = links[from].entry == start;
        for &end in candidates {
            let Some(to) = links.iter().position(|link| {
                if forward {
                    link.exit == end
                } else {
                    link.entry == end
                }
            }) else {
                continue;
            };
            if (forward && to < from) || (!forward && to > from) {
                continue;
            }
            let (low, high) = if forward { (from, to) } else { (to, from) };
            return Some((
                end,
                links[low..=high]
                    .iter()
                    .map(|link| link.placement)
                    .collect(),
            ));
        }
        None
    }

    fn other_runs(
        &self,
        placement: &Pose16,
        ends: &[Pose16],
        matched: [usize; 2],
    ) -> Option<Others> {
        let mut unmatched = Vec::new();
        for (c, local) in ends.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
            let end = self.laid_end_at(&compose_pose16(placement, local));
            if end != NO_END {
                unmatched.push(end);
            }
        }
        let mut others = Others::default();
        while !unmatched.is_empty() {
            let start = unmatched.remove(0);
            let (end, pieces) = self.stretch_from(start, &unmatched)?;
            if let Some(at) = unmatched.iter().position(|&candidate| candidate == end) {
                unmatched.remove(at);
            }
            others.replaces.extend(pieces);
            others.joins += self.joined(start) + self.joined(end);
            others.runs += 1;
        }
        Some(others)
    }

    fn off_joint(
        &self,
        y_plates: i32,
        placement: &Pose16,
        ends: &[Pose16],
        matched: [usize; 2],
    ) -> Option<f64> {
        let mut nearest: Option<f64> = None;
        for (c, local) in ends.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
            let pose = compose_pose16(placement, local);
            let Some(off) = self.off_joint_of(y_plates, &pose) else {
                continue;
            };
            if nearest.is_none_or(|known| off < known) {
                nearest = Some(off);
            }
        }
        nearest
    }

    fn off_joint_of(&self, y_plates: i32, pose: &Pose16) -> Option<f64> {
        for &placement in self
            .pieces_along
            .get(&line_key(pose.heading, &pose.position))
            .map(Vec::as_slice)
            .unwrap_or_default()
        {
            if !self.in_run(placement, y_plates) {
                continue;
            }
            let near = self.poses[self.start[placement]];
            let far = self.poses[self.start[placement] + 1];
            if normalize_heading(far.heading - near.heading) != HALF_TURN {
                continue;
            }
            if normalize_heading(pose.heading - far.heading) % HALF_TURN != 0 {
                continue;
            }
            let span = rotate(&subtract(&far.position, &near.position), -far.heading);
            let at = rotate(&subtract(&pose.position, &near.position), -far.heading);
            if !imaginary_is_zero(&span) || !imaginary_is_zero(&at) {
                continue;
            }
            if real_sign(&at) <= 0 || real_sign(&subtract(&span, &at)) <= 0 {
                continue;
            }
            let studs = to_studs(&at).x;
            return Some(studs.min(to_studs(&span).x - studs));
        }
        None
    }
}

#[derive(Default)]
struct Others {
    replaces: HashSet<usize>,
    joins: usize,
    runs: usize,
}

pub fn cut_in_choices(
    laid: &[LaidEnds],
    liftable: usize,
    through: usize,
    held: &[HeldBlueprint],
) -> Vec<Vec<CutIn>> {
    cut_in_survey(laid, liftable, through, held).0
}

fn cut_ins_on(index: &Laid<'_>, through: usize, held: &HeldBlueprint) -> Vec<CutIn> {
    let links = index.run_through(through);
    let Some(at) = links.iter().position(|link| link.placement == through) else {
        return Vec::new();
    };
    let y_plates = index.placements[through].y_plates;
    let mut exits_at: HashMap<PoseKey, Vec<usize>> = HashMap::new();
    for (last, link) in links.iter().enumerate().skip(at) {
        exits_at
            .entry(pose_key(&index.poses[link.exit]))
            .or_default()
            .push(last);
    }
    let lone = held.pieces.len() == 1 && held.pieces[0] == index.placements[through].piece;
    let mut found = Vec::new();
    for first in 0..=at {
        let entry = links[first].entry;
        let outward = index.poses[entry];
        let mate = Pose16::new(outward.position, outward.heading + HALF_TURN);
        for (near, local) in held.ends.iter().enumerate() {
            let placement = attach_pose16(local, &mate);
            let placed: Vec<Pose16> = held
                .ends
                .iter()
                .map(|far| compose_pose16(&placement, far))
                .collect();
            let mut exits: Vec<(usize, usize)> = Vec::new();
            for (other, far) in placed.iter().enumerate() {
                if other == near {
                    continue;
                }
                for &last in exits_at
                    .get(&pose_key(far))
                    .map(Vec::as_slice)
                    .unwrap_or_default()
                {
                    exits.push((last, other));
                }
            }
            exits.sort_unstable();
            for (last, other) in exits {
                let exit = links[last].exit;
                let mut along: Vec<usize> = links[first..=last]
                    .iter()
                    .map(|link| link.placement)
                    .collect();
                along.sort_unstable();
                if along.len() == 1 && lone {
                    continue;
                }
                let Some(others) = index.other_runs(&placement, &held.ends, [near, other]) else {
                    continue;
                };
                if others.replaces.iter().any(|piece| along.contains(piece)) {
                    continue;
                }
                let off_joint_studs = if others.replaces.is_empty() {
                    index.off_joint(y_plates, &placement, &held.ends, [near, other])
                } else {
                    None
                };
                along.extend(others.replaces.iter().copied());
                along.sort_unstable();
                along.dedup();
                found.push(CutIn {
                    placement,
                    y_plates,
                    replaces: along,
                    joins: index.joined(entry) + index.joined(exit) + others.joins,
                    ends: [near, other],
                    other_runs: others.runs,
                    off_joint_studs,
                });
            }
        }
    }
    found
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StraightThrough {
    Level { studs: f64 },
    Ramp,
}

impl Laid<'_> {
    fn straight_line(&self, link: Link) -> Option<LineKey> {
        let entry = self.poses[link.entry];
        let exit = self.poses[link.exit];
        if normalize_heading(exit.heading - entry.heading) != HALF_TURN {
            return None;
        }
        let span = rotate(&subtract(&exit.position, &entry.position), -exit.heading);
        if !imaginary_is_zero(&span) || real_sign(&span) <= 0 {
            return None;
        }
        Some(line_key(exit.heading, &entry.position))
    }

    fn climbing_straight(&self, placement: usize) -> bool {
        let laid = &self.placements[placement];
        let start = self.start[placement];
        placement < self.liftable
            && self.end_count(placement) == RUN_PIECE_ENDS
            && laid.rise != 0
            && self
                .straight_line(Link {
                    placement,
                    entry: start,
                    exit: start + 1,
                })
                .is_some()
    }

    fn straight_through(&self, through: usize) -> Option<StraightThrough> {
        let links = self.run_through(through);
        let Some(at) = links.iter().position(|link| link.placement == through) else {
            return self
                .climbing_straight(through)
                .then_some(StraightThrough::Ramp);
        };
        let line = self.straight_line(links[at])?;
        let mut first = at;
        while first > 0 && self.straight_line(links[first - 1]) == Some(line) {
            first -= 1;
        }
        let mut last = at;
        while last + 1 < links.len() && self.straight_line(links[last + 1]) == Some(line) {
            last += 1;
        }
        let from = self.poses[links[first].entry];
        let to = self.poses[links[last].exit];
        let span = rotate(&subtract(&to.position, &from.position), -to.heading);
        Some(StraightThrough::Level {
            studs: to_studs(&span).x,
        })
    }
}

pub fn straight_through(
    laid: &[LaidEnds],
    liftable: usize,
    through: usize,
) -> Option<StraightThrough> {
    if through >= laid.len() {
        return None;
    }
    Laid::of(laid, liftable.min(laid.len())).straight_through(through)
}

pub fn cut_in_survey(
    laid: &[LaidEnds],
    liftable: usize,
    through: usize,
    held: &[HeldBlueprint],
) -> (Vec<Vec<CutIn>>, Option<StraightThrough>) {
    if through >= laid.len() {
        return (held.iter().map(|_| Vec::new()).collect(), None);
    }
    let index = Laid::of(laid, liftable.min(laid.len()));
    (
        held.iter()
            .map(|arrangement| cut_ins_on(&index, through, arrangement))
            .collect(),
        index.straight_through(through),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::poses_join16;

    const LENGTH: i64 = 16;
    const STRAIGHT: u32 = 1;
    const CORNER: u32 = 2;
    const SIDING: u32 = 3;
    const SWITCH: u32 = 4;
    const EAST: i64 = 0;
    const WEST: i64 = HALF_TURN;
    const SIDE: i64 = 6;

    fn at(x: i64, z: i64, heading: i64) -> Pose16 {
        let mut position = [0; 8];
        position[0] = x;
        position[4] = z;
        Pose16::new(position, heading)
    }

    fn piece(id: u32, ends: Vec<Pose16>) -> LaidEnds {
        LaidEnds {
            piece: id,
            y_plates: 0,
            rise: 0,
            partners: vec![None; ends.len()],
            ends,
        }
    }

    fn join(laid: &mut [LaidEnds]) {
        let mut flat = Vec::new();
        for (p, placement) in laid.iter().enumerate() {
            for (e, end) in placement.ends.iter().enumerate() {
                flat.push((p, e, *end));
            }
        }
        for (i, &(p, e, end)) in flat.iter().enumerate() {
            for (j, &(_, _, other)) in flat.iter().enumerate() {
                if i != j && poses_join16(&end, &other) {
                    laid[p].partners[e] = Some(j);
                }
            }
        }
    }

    fn closed_loop() -> Vec<LaidEnds> {
        let span = SIDE * LENGTH;
        let mut laid = Vec::new();
        for k in 0..SIDE {
            laid.push(piece(
                STRAIGHT,
                vec![at(k * LENGTH, 0, WEST), at((k + 1) * LENGTH, 0, EAST)],
            ));
        }
        laid.push(piece(CORNER, vec![at(span, 0, WEST), at(span, span, WEST)]));
        for k in 0..SIDE {
            laid.push(piece(
                STRAIGHT,
                vec![
                    at(span - k * LENGTH, span, EAST),
                    at(span - (k + 1) * LENGTH, span, WEST),
                ],
            ));
        }
        laid.push(piece(CORNER, vec![at(0, span, EAST), at(0, 0, EAST)]));
        join(&mut laid);
        laid
    }

    fn siding(straights: i64, extra: Vec<Pose16>) -> HeldBlueprint {
        let mut ends = vec![at(0, 0, WEST), at(straights * LENGTH, 0, EAST)];
        ends.extend(extra);
        HeldBlueprint {
            pieces: vec![SWITCH, SIDING, SWITCH],
            ends,
        }
    }

    fn summary(found: &[CutIn]) -> Vec<(Pose16, Vec<usize>, usize, [usize; 2])> {
        found
            .iter()
            .map(|cut| (cut.placement, cut.replaces.clone(), cut.joins, cut.ends))
            .collect()
    }

    fn cuts(
        laid: &[LaidEnds],
        liftable: usize,
        through: usize,
        held: &HeldBlueprint,
    ) -> Vec<CutIn> {
        cut_in_choices(laid, liftable, through, std::slice::from_ref(held)).remove(0)
    }

    #[test]
    fn a_blueprint_spanning_whole_straights_cuts_into_a_closed_loop_exactly() {
        let laid = closed_loop();
        assert!(laid
            .iter()
            .all(|laid| laid.partners.iter().all(Option::is_some)));
        let found = cuts(&laid, laid.len(), 2, &siding(3, Vec::new()));
        assert_eq!(
            summary(&found),
            vec![
                (at(2 * LENGTH, 0, EAST), vec![2, 3, 4], 2, [0, 1]),
                (at(5 * LENGTH, 0, WEST), vec![2, 3, 4], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn an_exit_one_step_off_the_joint_cuts_nothing() {
        let laid = closed_loop();
        let mut held = siding(3, Vec::new());
        held.ends[1].position[0] += 1;
        assert_eq!(cuts(&laid, laid.len(), 2, &held), Vec::new());
        held.ends[1].position[0] -= 2;
        assert_eq!(cuts(&laid, laid.len(), 2, &held), Vec::new());
    }

    #[test]
    fn a_second_line_is_cut_in_beside_the_first_and_one_overlapping_it_is_refused() {
        let mut laid = closed_loop();
        let beside = LENGTH;
        let first_beside = laid.len();
        for k in 0..SIDE {
            laid.push(piece(
                STRAIGHT,
                vec![
                    at(k * LENGTH, beside, WEST),
                    at((k + 1) * LENGTH, beside, EAST),
                ],
            ));
        }
        join(&mut laid);
        let crossover = siding(3, vec![at(0, beside, WEST), at(3 * LENGTH, beside, EAST)]);
        let found = cuts(&laid, laid.len(), 2, &crossover);
        let beside_cuts: Vec<(Vec<usize>, usize, usize)> = found
            .iter()
            .map(|cut| (cut.replaces.clone(), cut.other_runs, cut.joins))
            .collect();
        let both = vec![
            2,
            3,
            4,
            first_beside + 2,
            first_beside + 3,
            first_beside + 4,
        ];
        assert_eq!(
            beside_cuts,
            vec![
                (both.clone(), 1, 4),
                (vec![2, 3, 4], 0, 2),
                (vec![2, 3, 4], 0, 2),
                (both, 1, 4),
            ]
        );

        let overlapping = siding(3, vec![at(LENGTH, 0, WEST), at(2 * LENGTH, 0, EAST)]);
        assert_eq!(cuts(&laid, laid.len(), 2, &overlapping), Vec::new());
    }

    #[test]
    fn a_lone_piece_like_the_one_laid_is_skipped_and_a_different_one_is_cut_in() {
        let laid = closed_loop();
        let same = HeldBlueprint {
            pieces: vec![STRAIGHT],
            ends: vec![at(0, 0, WEST), at(LENGTH, 0, EAST)],
        };
        assert_eq!(cuts(&laid, laid.len(), 2, &same), Vec::new());
        let other = HeldBlueprint {
            pieces: vec![SIDING],
            ends: same.ends.clone(),
        };
        let found = cuts(&laid, laid.len(), 2, &other);
        assert_eq!(
            summary(&found),
            vec![
                (at(2 * LENGTH, 0, EAST), vec![2], 2, [0, 1]),
                (at(3 * LENGTH, 0, WEST), vec![2], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn track_inside_an_imported_model_is_never_replaced() {
        let laid = closed_loop();
        assert_eq!(cuts(&laid, 0, 2, &siding(3, Vec::new())), Vec::new());
        let found = cuts(&laid, 3, 2, &siding(3, Vec::new()));
        assert_eq!(
            summary(&found),
            vec![
                (at(0, 0, EAST), vec![0, 1, 2], 2, [0, 1]),
                (at(3 * LENGTH, 0, WEST), vec![0, 1, 2], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn the_straight_through_a_loop_side_is_measured_corner_to_corner() {
        let laid = closed_loop();
        assert_eq!(
            straight_through(&laid, laid.len(), 0),
            Some(StraightThrough::Level {
                studs: (SIDE * LENGTH) as f64
            })
        );
        assert_eq!(straight_through(&laid, laid.len(), SIDE as usize), None);
    }

    #[test]
    fn the_real_sign_is_exact_where_floats_lose_it() {
        assert_eq!(real_sign(&[0; 8]), 0);
        assert_eq!(real_sign(&[1, 0, 0, 0, 0, 0, 0, 0]), 1);
        assert_eq!(real_sign(&[-1, 0, 1, 0, 0, 0, -1, 0]), 1);
        assert_eq!(real_sign(&[1, 0, -1, 0, 0, 0, 1, 0]), -1);
        let big = i64::MAX / 4;
        assert_eq!(real_sign(&[big, 0, 0, 0, 0, 0, 0, 0]), 1);
        assert_eq!(real_sign(&[-big, 1, 0, 0, 0, 0, 0, -1]), -1);
        assert_eq!(
            real_sign(&[
                -1_414_213_562_373_098,
                0,
                1_000_000_000_000_002,
                0,
                0,
                0,
                -1_000_000_000_000_002,
                0,
            ]),
            -1
        );
        assert_eq!(real_sign(&[0, 1, 0, -1, 0, 1, 0, -1]), 1);
        assert_eq!(real_sign(&[0, -1, 0, 1, 0, -1, 0, 1]), -1);
    }
}
