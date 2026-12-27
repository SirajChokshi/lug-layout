use brick_math::zeta16::{
    attach_pose16, compose_pose16, conjugate, imaginary_sign, normalize_heading, real_sign, rotate,
    subtract, to_studs, Pose16, Zeta16, HALF_TURN, ZERO,
};
use rustc_hash::FxHashMap;

pub const NO_END: i64 = -1;
const RUN_REACH: usize = 16;
const RUN_PIECE_ENDS: usize = 2;
const RAMP_HIGH_END: usize = 1;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InsertionPlacement {
    pub piece: u32,
    pub y_plates: i32,
    pub rise: i32,
    pub pose: Pose16,
    pub ends: Vec<InsertionEnd>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InsertionEnd {
    pub pose: Pose16,
    pub partner: i64,
    pub fit: RailFit,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RailFit {
    pub system: u32,
    pub rail: u32,
}

const UNKNOWN_FIT: u32 = 0;

impl RailFit {
    fn joins(self, other: RailFit) -> bool {
        self.system != UNKNOWN_FIT
            && self.system == other.system
            && self.rail != UNKNOWN_FIT
            && self.rail == other.rail
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArrangedPiece {
    pub piece: u32,
    pub pose: Pose16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelEnd {
    pub fit: RailFit,
    pub y_plates: i32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Arrangement {
    pub ends: Vec<Pose16>,
    pub pieces: Vec<ArrangedPiece>,
    pub model_ends: Option<Vec<ModelEnd>>,
}

impl Arrangement {
    fn end_y_plates(&self, end: usize) -> i32 {
        self.model_ends
            .as_ref()
            .and_then(|ends| ends.get(end))
            .map_or(0, |end| end.y_plates)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TrackInsertion {
    pub placement: Pose16,
    pub y_plates: i32,
    pub replaces: Vec<u32>,
    pub joins: u32,
    pub ends: [u32; 2],
    pub other_runs: u32,
    pub off_joint_studs: Option<f64>,
    pub line: Pose16,
    pub bypass: i8,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StraightThrough {
    Level { studs: f64 },
    Ramp,
}

#[derive(Clone, Copy)]
struct RunLink {
    placement: usize,
    entry: usize,
    exit: usize,
}

#[derive(Default)]
pub struct Insertions {
    placements: Vec<InsertionPlacement>,
    end_start: Vec<usize>,
    ends_at: FxHashMap<(i64, Zeta16), Vec<usize>>,
    pieces_along: FxHashMap<(i64, Zeta16), Vec<usize>>,
}

fn pose_key(pose: &Pose16) -> (i64, Zeta16) {
    (normalize_heading(pose.heading), pose.position)
}

fn line_key(heading: i64, position: &Zeta16) -> (i64, Zeta16) {
    let along = normalize_heading(heading) % HALF_TURN;
    let turned = rotate(position, -along);
    (along, subtract(&turned, &conjugate(&turned)))
}

fn sideways(from: &Pose16, at: &Zeta16) -> Zeta16 {
    let along = rotate(&subtract(at, &from.position), -from.heading);
    subtract(&along, &conjugate(&along))
}

impl Insertions {
    pub fn new(placements: Vec<InsertionPlacement>) -> Self {
        let mut ends_at: FxHashMap<(i64, Zeta16), Vec<usize>> = FxHashMap::default();
        let mut pieces_along: FxHashMap<(i64, Zeta16), Vec<usize>> = FxHashMap::default();
        let mut end_start = Vec::with_capacity(placements.len() + 1);
        let mut end = 0;
        for (placement, laid) in placements.iter().enumerate() {
            end_start.push(end);
            for connector in &laid.ends {
                ends_at
                    .entry(pose_key(&connector.pose))
                    .or_default()
                    .push(end);
                end += 1;
            }
            if laid.ends.len() == RUN_PIECE_ENDS {
                let near = &laid.ends[0].pose;
                let far = &laid.ends[1].pose;
                pieces_along
                    .entry(line_key(far.heading, &near.position))
                    .or_default()
                    .push(placement);
            }
        }
        end_start.push(end);
        Insertions {
            placements,
            end_start,
            ends_at,
            pieces_along,
        }
    }

    pub fn insertions(
        &self,
        liftable: usize,
        through: usize,
        arrangement: &Arrangement,
    ) -> Vec<TrackInsertion> {
        if arrangement.model_ends.is_some() && arrangement.pieces.len() == 1 {
            return Vec::new();
        }
        let links = self.run_through(liftable, through);
        let Some(at) = links.iter().position(|link| link.placement == through) else {
            return Vec::new();
        };
        let connectors = &arrangement.ends;
        let y_plates = self.placements[through].y_plates;
        let mut found = Vec::new();
        let mut exits_at: FxHashMap<(i64, Zeta16), Vec<usize>> = FxHashMap::default();
        for (last, link) in links.iter().enumerate().skip(at) {
            let target = self.end_pose(link.exit);
            exits_at.entry(pose_key(&target)).or_default().push(last);
        }
        let bypass = bypass_side(arrangement);
        for first in 0..=at {
            let entry = links[first].entry;
            let outward = self.end_pose(entry);
            let mate = Pose16::new(outward.position, outward.heading + HALF_TURN);
            for (held, local) in connectors.iter().enumerate() {
                let placement = attach_pose16(local, &mate);
                let placed_ends: Vec<Pose16> = connectors
                    .iter()
                    .map(|far| compose_pose16(&placement, far))
                    .collect();
                let model_y_plates = y_plates - arrangement.end_y_plates(held);
                for (last, other) in exits_matched(&exits_at, &placed_ends, held) {
                    if arrangement.end_y_plates(other) != arrangement.end_y_plates(held) {
                        continue;
                    }
                    let exit = links[last].exit;
                    let along = replaced_by(&links, first, last);
                    if along.len() == 1
                        && arrangement.pieces.len() == 1
                        && self.placements[through].piece == arrangement.pieces[0].piece
                    {
                        continue;
                    }
                    if !self.model_fits_line(arrangement, held, entry)
                        || !self.model_fits_line(arrangement, other, exit)
                    {
                        continue;
                    }
                    let Some(others) = self.other_runs_replaced(
                        liftable,
                        model_y_plates,
                        &placement,
                        arrangement,
                        [held, other],
                    ) else {
                        continue;
                    };
                    if others.replaces.iter().any(|p| along.contains(p)) {
                        continue;
                    }
                    let mut replaces: Vec<u32> = along
                        .iter()
                        .chain(others.replaces.iter())
                        .map(|&p| p as u32)
                        .collect();
                    replaces.sort_unstable();
                    replaces.dedup();
                    let off_joint_studs = if others.replaces.is_empty() {
                        self.off_joint_studs(
                            liftable,
                            model_y_plates,
                            &placement,
                            arrangement,
                            [held, other],
                        )
                    } else {
                        None
                    };
                    let line = compose_pose16(&placement, local);
                    let side = if bypass == 0 {
                        0
                    } else {
                        bypass_of(arrangement, local)
                    };
                    found.push(TrackInsertion {
                        placement,
                        y_plates,
                        replaces,
                        joins: self.joined(entry) + self.joined(exit) + others.joins,
                        ends: [held as u32, other as u32],
                        other_runs: others.runs,
                        off_joint_studs,
                        line,
                        bypass: side,
                    });
                }
            }
        }
        found
    }

    pub fn straight_through(&self, liftable: usize, through: usize) -> Option<StraightThrough> {
        let links = self.run_through(liftable, through);
        let Some(at) = links.iter().position(|link| link.placement == through) else {
            return self
                .climbing_straight(liftable, through)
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
        let from = self.end_pose(links[first].entry);
        let to = self.end_pose(links[last].exit);
        let span = rotate(&subtract(&to.position, &from.position), -to.heading);
        Some(StraightThrough::Level {
            studs: to_studs(&span).x,
        })
    }

    fn straight_line(&self, link: RunLink) -> Option<(i64, Zeta16)> {
        let entry = self.end_pose(link.entry);
        let exit = self.end_pose(link.exit);
        if normalize_heading(exit.heading - entry.heading) != HALF_TURN {
            return None;
        }
        let span = rotate(&subtract(&exit.position, &entry.position), -exit.heading);
        if imaginary_sign(&span) != 0 || real_sign(&span) <= 0 {
            return None;
        }
        Some(line_key(exit.heading, &entry.position))
    }

    fn climbing_straight(&self, liftable: usize, placement: usize) -> bool {
        let Some(laid) = self.placements.get(placement) else {
            return false;
        };
        let start = self.start_of(placement);
        placement < liftable
            && laid.ends.len() == RUN_PIECE_ENDS
            && laid.rise != 0
            && self
                .straight_line(RunLink {
                    placement,
                    entry: start,
                    exit: start + 1,
                })
                .is_some()
    }

    fn end_pose(&self, end: usize) -> Pose16 {
        let placement = self.end_placement(end);
        let start = self.start_of(placement);
        self.placements
            .get(placement)
            .and_then(|laid| laid.ends.get(end - start))
            .map_or(Pose16::IDENTITY, |connector| connector.pose)
    }

    fn end_placement(&self, end: usize) -> usize {
        let after = self.end_start.partition_point(|&start| start <= end);
        if after == 0 || after > self.placements.len() {
            return 0;
        }
        after - 1
    }

    fn rail_fit(&self, end: usize) -> RailFit {
        let placement = self.end_placement(end);
        let start = self.start_of(placement);
        self.placements
            .get(placement)
            .and_then(|laid| laid.ends.get(end.wrapping_sub(start)))
            .map_or(RailFit::default(), |connector| connector.fit)
    }

    fn model_fits_line(&self, arrangement: &Arrangement, held: usize, laid: usize) -> bool {
        let Some(ends) = &arrangement.model_ends else {
            return true;
        };
        let Some(&ModelEnd { fit, .. }) = ends.get(held) else {
            return false;
        };
        let partner = self.partner(laid);
        fit.joins(self.rail_fit(laid))
            && (partner < 0 || fit.joins(self.rail_fit(partner as usize)))
    }

    fn partner(&self, end: usize) -> i64 {
        let placement = self.end_placement(end);
        let start = self.start_of(placement);
        self.placements[placement].ends[end - start].partner
    }

    fn start_of(&self, placement: usize) -> usize {
        self.end_start.get(placement).copied().unwrap_or(0)
    }

    fn in_run(&self, liftable: usize, placement: usize, y_plates: i32) -> bool {
        placement < liftable
            && placement < self.placements.len()
            && self.placements[placement].ends.len() == RUN_PIECE_ENDS
            && self.placements[placement].rise == 0
            && self.placements[placement].y_plates == y_plates
    }

    fn run_through(&self, liftable: usize, through: usize) -> Vec<RunLink> {
        if through >= self.placements.len() {
            return Vec::new();
        }
        let y_plates = self.placements[through].y_plates;
        if !self.in_run(liftable, through, y_plates) {
            return Vec::new();
        }
        let start = self.start_of(through);
        let mut seen = vec![through];
        let ahead = self.walk(liftable, start + 1, y_plates, &mut seen);
        let behind = self.walk(liftable, start, y_plates, &mut seen);
        let mut links: Vec<RunLink> = behind
            .into_iter()
            .rev()
            .map(|link| RunLink {
                placement: link.placement,
                entry: link.exit,
                exit: link.entry,
            })
            .collect();
        links.push(RunLink {
            placement: through,
            entry: start,
            exit: start + 1,
        });
        links.extend(ahead);
        links
    }

    fn walk(
        &self,
        liftable: usize,
        from: usize,
        y_plates: i32,
        seen: &mut Vec<usize>,
    ) -> Vec<RunLink> {
        let mut links = Vec::new();
        let mut end = from;
        while links.len() < RUN_REACH {
            let partner = self.partner(end);
            if partner < 0 {
                break;
            }
            let entry = partner as usize;
            let placement = self.end_placement(entry);
            if seen.contains(&placement) || !self.in_run(liftable, placement, y_plates) {
                break;
            }
            let start = self.start_of(placement);
            let exit = if entry == start { start + 1 } else { start };
            seen.push(placement);
            links.push(RunLink {
                placement,
                entry,
                exit,
            });
            end = exit;
        }
        links
    }

    fn joined(&self, end: usize) -> u32 {
        u32::from(self.partner(end) >= 0)
    }

    fn other_runs_replaced(
        &self,
        liftable: usize,
        model_y_plates: i32,
        placement: &Pose16,
        arrangement: &Arrangement,
        matched: [usize; 2],
    ) -> Option<OtherRuns> {
        let mut unmatched = Vec::new();
        for (c, local) in arrangement.ends.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
            let y_plates = model_y_plates + arrangement.end_y_plates(c);
            if let Some(end) =
                self.laid_end_at(liftable, y_plates, &compose_pose16(placement, local))
            {
                if !self.model_fits_line(arrangement, c, end) {
                    return None;
                }
                unmatched.push(end);
            }
        }
        if unmatched.is_empty() {
            return Some(OtherRuns {
                replaces: Vec::new(),
                joins: 0,
                runs: 0,
            });
        }
        let mut replaces = Vec::new();
        let mut joins = 0;
        let mut runs = 0;
        while !unmatched.is_empty() {
            let start = unmatched.remove(0);
            let stretch = self.stretch_from(liftable, start, &unmatched)?;
            if let Some(index) = unmatched.iter().position(|&end| end == stretch.end) {
                unmatched.remove(index);
            }
            replaces.extend(stretch.pieces);
            joins += self.joined(start) + self.joined(stretch.end);
            runs += 1;
        }
        Some(OtherRuns {
            replaces,
            joins,
            runs,
        })
    }

    fn laid_end_at(&self, liftable: usize, y_plates: i32, pose: &Pose16) -> Option<usize> {
        self.ends_at
            .get(&pose_key(pose))?
            .iter()
            .copied()
            .find(|&end| self.end_placement(end) < liftable && self.end_y_plates(end) == y_plates)
    }

    fn end_y_plates(&self, end: usize) -> i32 {
        let placement = self.end_placement(end);
        let laid = &self.placements[placement];
        if end - self.start_of(placement) == RAMP_HIGH_END {
            laid.y_plates + laid.rise
        } else {
            laid.y_plates
        }
    }

    fn stretch_from(&self, liftable: usize, start: usize, candidates: &[usize]) -> Option<Stretch> {
        let links = self.run_through(liftable, self.end_placement(start));
        let from = links
            .iter()
            .position(|link| link.entry == start || link.exit == start)?;
        let forward = links[from].entry == start;
        for &end in candidates {
            let Some(to) = links
                .iter()
                .position(|link| (if forward { link.exit } else { link.entry }) == end)
            else {
                continue;
            };
            if (forward && to < from) || (!forward && to > from) {
                continue;
            }
            let (low, high) = if forward { (from, to) } else { (to, from) };
            return Some(Stretch {
                end,
                pieces: links[low..=high]
                    .iter()
                    .map(|link| link.placement)
                    .collect(),
            });
        }
        None
    }

    fn off_joint_studs(
        &self,
        liftable: usize,
        model_y_plates: i32,
        placement: &Pose16,
        arrangement: &Arrangement,
        matched: [usize; 2],
    ) -> Option<f64> {
        let mut nearest: Option<f64> = None;
        for (c, local) in arrangement.ends.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
            let y_plates = model_y_plates + arrangement.end_y_plates(c);
            if let Some(off) =
                self.off_joint_of(liftable, y_plates, &compose_pose16(placement, local))
            {
                if nearest.is_none_or(|known| off < known) {
                    nearest = Some(off);
                }
            }
        }
        nearest
    }

    fn off_joint_of(&self, liftable: usize, y_plates: i32, pose: &Pose16) -> Option<f64> {
        let along = self
            .pieces_along
            .get(&line_key(pose.heading, &pose.position))?;
        for &placement in along {
            if !self.in_run(liftable, placement, y_plates) {
                continue;
            }
            let near = &self.placements[placement].ends[0].pose;
            let far = &self.placements[placement].ends[1].pose;
            if let Some(off) = studs_from_nearer_end(near, far, pose) {
                return Some(off);
            }
        }
        None
    }
}

struct OtherRuns {
    replaces: Vec<usize>,
    joins: u32,
    runs: u32,
}

struct Stretch {
    end: usize,
    pieces: Vec<usize>,
}

fn exits_matched(
    exits_at: &FxHashMap<(i64, Zeta16), Vec<usize>>,
    placed_ends: &[Pose16],
    held: usize,
) -> Vec<(usize, usize)> {
    let mut matches = Vec::new();
    for (other, placed_far) in placed_ends.iter().enumerate() {
        if other == held {
            continue;
        }
        if let Some(lasts) = exits_at.get(&pose_key(placed_far)) {
            for &last in lasts {
                matches.push((last, other));
            }
        }
    }
    matches.sort_unstable();
    matches
}

fn replaced_by(links: &[RunLink], first: usize, last: usize) -> Vec<usize> {
    let mut replaced: Vec<usize> = links[first..=last]
        .iter()
        .map(|link| link.placement)
        .collect();
    replaced.sort_unstable();
    replaced
}

fn studs_from_nearer_end(near: &Pose16, far: &Pose16, pose: &Pose16) -> Option<f64> {
    if normalize_heading(far.heading - near.heading) != HALF_TURN {
        return None;
    }
    if normalize_heading(pose.heading - far.heading) % HALF_TURN != 0 {
        return None;
    }
    let span = rotate(&subtract(&far.position, &near.position), -far.heading);
    let at = rotate(&subtract(&pose.position, &near.position), -far.heading);
    if imaginary_sign(&span) != 0 || imaginary_sign(&at) != 0 {
        return None;
    }
    if real_sign(&at) <= 0 || real_sign(&subtract(&span, &at)) <= 0 {
        return None;
    }
    let studs = to_studs(&at).x;
    Some(studs.min(to_studs(&span).x - studs))
}

fn bypass_side(arrangement: &Arrangement) -> i8 {
    let Some(first) = arrangement.ends.first() else {
        return 0;
    };
    if arrangement.ends.len() != RUN_PIECE_ENDS {
        return 0;
    }
    let parallel = arrangement
        .ends
        .iter()
        .all(|end| normalize_heading(end.heading - first.heading) % HALF_TURN == 0);
    if !parallel {
        return 0;
    }
    let lines = arrangement
        .ends
        .iter()
        .all(|end| sideways(first, &end.position) == ZERO);
    if !lines {
        return 0;
    }
    let mut along = false;
    let mut side = 0i8;
    for piece in &arrangement.pieces {
        let off = sideways(first, &piece.pose.position);
        let here = imaginary_sign(&off);
        if here == 0 {
            along = true;
        } else if side == 0 {
            side = here;
        } else if side != here {
            return 0;
        }
    }
    if along {
        side
    } else {
        0
    }
}

fn bypass_of(arrangement: &Arrangement, entry: &Pose16) -> i8 {
    let side = bypass_side(arrangement);
    if side == 0 {
        return 0;
    }
    let first = arrangement.ends[0];
    if normalize_heading(entry.heading - first.heading) == 0 {
        side
    } else {
        -side
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(x: i64, z: i64, heading: i64) -> Pose16 {
        Pose16::new([x, 0, 0, 0, z, 0, 0, 0], heading)
    }

    const KIT: RailFit = RailFit { system: 1, rail: 1 };
    const LEVEL_END: ModelEnd = ModelEnd {
        fit: KIT,
        y_plates: 0,
    };

    fn straight(x: i64, z: i64) -> InsertionPlacement {
        InsertionPlacement {
            piece: 0,
            y_plates: 0,
            rise: 0,
            pose: pose(x, z, 0),
            ends: vec![
                InsertionEnd {
                    pose: pose(x, z, HALF_TURN),
                    partner: NO_END,
                    fit: KIT,
                },
                InsertionEnd {
                    pose: pose(x + 16, z, 0),
                    partner: NO_END,
                    fit: KIT,
                },
            ],
        }
    }

    fn run(count: i64) -> Insertions {
        let mut placements = Vec::new();
        for i in 0..count {
            let mut laid = straight(i * 16, 0);
            if i > 0 {
                laid.ends[0].partner = 2 * i - 1;
            }
            if i + 1 < count {
                laid.ends[1].partner = 2 * i + 2;
            }
            placements.push(laid);
        }
        Insertions::new(placements)
    }

    fn siding(sides: &[i64]) -> Arrangement {
        let mut pieces = vec![
            ArrangedPiece {
                piece: 1,
                pose: pose(0, 0, 0),
            },
            ArrangedPiece {
                piece: 1,
                pose: pose(32, 0, 0),
            },
        ];
        for &side in sides {
            pieces.push(ArrangedPiece {
                piece: 0,
                pose: pose(16, side, 0),
            });
        }
        Arrangement {
            ends: vec![pose(0, 0, HALF_TURN), pose(48, 0, 0)],
            pieces,
            model_ends: None,
        }
    }

    fn known(
        placement: Pose16,
        replaces: &[u32],
        joins: u32,
        ends: [u32; 2],
        line: Pose16,
        bypass: i8,
        off_joint_studs: Option<f64>,
    ) -> TrackInsertion {
        TrackInsertion {
            placement,
            y_plates: 0,
            replaces: replaces.to_vec(),
            joins,
            ends,
            other_runs: 0,
            off_joint_studs,
            line,
            bypass,
        }
    }

    #[test]
    fn an_imported_model_inserts_only_where_its_ends_fit_the_laid_line() {
        let insertions = run(6);
        let mut model = siding(&[16]);
        model.model_ends = Some(vec![LEVEL_END, LEVEL_END]);
        assert_eq!(
            insertions.insertions(6, 2, &model),
            insertions.insertions(6, 2, &siding(&[16]))
        );
        for unfit in [
            RailFit { system: 2, rail: 1 },
            RailFit { system: 1, rail: 2 },
            RailFit { system: 1, rail: 0 },
            RailFit { system: 0, rail: 1 },
        ] {
            for end in 0..2 {
                let mut ends = vec![LEVEL_END, LEVEL_END];
                ends[end].fit = unfit;
                model.model_ends = Some(ends);
                assert_eq!(insertions.insertions(6, 2, &model), Vec::new());
            }
        }
        let lone = Arrangement {
            ends: vec![pose(0, 0, HALF_TURN), pose(16, 0, 0)],
            pieces: vec![ArrangedPiece {
                piece: 1,
                pose: pose(0, 0, 0),
            }],
            model_ends: Some(vec![LEVEL_END, LEVEL_END]),
        };
        assert_eq!(insertions.insertions(6, 2, &lone), Vec::new());
    }

    fn model_with_ends(ends: &[(Pose16, i32)]) -> Arrangement {
        Arrangement {
            ends: ends.iter().map(|&(pose, _)| pose).collect(),
            model_ends: Some(
                ends.iter()
                    .map(|&(_, y_plates)| ModelEnd { fit: KIT, y_plates })
                    .collect(),
            ),
            ..siding(&[16])
        }
    }

    #[test]
    fn a_users_model_that_climbs_along_the_line_is_never_cut_into_a_level_run() {
        let climbing = model_with_ends(&[(pose(0, 0, HALF_TURN), 0), (pose(48, 0, 0), 12)]);
        assert_eq!(run(6).insertions(6, 2, &climbing), Vec::new());
        let raised = model_with_ends(&[(pose(0, 0, HALF_TURN), 12), (pose(48, 0, 0), 12)]);
        assert_eq!(
            run(6).insertions(6, 2, &raised),
            run(6).insertions(6, 2, &siding(&[16]))
        );
    }

    #[test]
    fn a_users_two_level_model_meets_a_second_run_only_at_the_height_of_its_own_line() {
        let bridge = |rise| {
            model_with_ends(&[
                (pose(0, 0, HALF_TURN), 0),
                (pose(48, 0, 0), 0),
                (pose(0, 32, HALF_TURN), rise),
                (pose(48, 32, 0), rise),
            ])
        };
        let beside_at = |y_plates, along| {
            let mut laid = Vec::new();
            for (z, y_plates, along) in [(0, 0, 0), (32, y_plates, along)] {
                laid.extend((0..4).map(|k| InsertionPlacement {
                    y_plates,
                    ..straight(k * 16 + along, z)
                }));
            }
            Insertions::new(joined_up(laid))
        };
        let first_cut = |laid: Insertions, model: &Arrangement| {
            let cut = laid.insertions(8, 1, model).remove(0);
            (cut.ends, cut.replaces, cut.other_runs, cut.off_joint_studs)
        };
        let both = vec![0, 1, 2, 4, 5, 6];
        let one = vec![0, 1, 2];
        assert_eq!(
            [
                first_cut(beside_at(12, 0), &bridge(12)),
                first_cut(beside_at(0, 0), &bridge(12)),
                first_cut(beside_at(12, 0), &bridge(0)),
                first_cut(beside_at(12, 4), &bridge(12)),
                first_cut(beside_at(0, 4), &bridge(12)),
            ],
            [
                ([0, 1], both, 1, None),
                ([0, 1], one.clone(), 0, None),
                ([0, 1], one.clone(), 0, None),
                ([0, 1], one.clone(), 0, Some(4.0)),
                ([0, 1], one, 0, None),
            ]
        );
    }

    #[test]
    fn a_siding_beside_a_run_reports_its_exact_insertions() {
        let insertions = run(6);
        assert_eq!(
            insertions.insertions(6, 2, &siding(&[16])),
            vec![
                known(
                    pose(0, 0, 0),
                    &[0, 1, 2],
                    1,
                    [0, 1],
                    pose(0, 0, HALF_TURN),
                    -1,
                    None
                ),
                known(
                    pose(48, 0, HALF_TURN),
                    &[0, 1, 2],
                    1,
                    [1, 0],
                    pose(0, 0, HALF_TURN),
                    1,
                    None
                ),
                known(
                    pose(16, 0, 0),
                    &[1, 2, 3],
                    2,
                    [0, 1],
                    pose(16, 0, HALF_TURN),
                    -1,
                    None
                ),
                known(
                    pose(64, 0, HALF_TURN),
                    &[1, 2, 3],
                    2,
                    [1, 0],
                    pose(16, 0, HALF_TURN),
                    1,
                    None
                ),
                known(
                    pose(32, 0, 0),
                    &[2, 3, 4],
                    2,
                    [0, 1],
                    pose(32, 0, HALF_TURN),
                    -1,
                    None
                ),
                known(
                    pose(80, 0, HALF_TURN),
                    &[2, 3, 4],
                    2,
                    [1, 0],
                    pose(32, 0, HALF_TURN),
                    1,
                    None
                ),
            ]
        );
        assert_eq!(
            insertions.insertions(6, 2, &siding(&[-16])),
            vec![
                known(
                    pose(0, 0, 0),
                    &[0, 1, 2],
                    1,
                    [0, 1],
                    pose(0, 0, HALF_TURN),
                    1,
                    None
                ),
                known(
                    pose(48, 0, HALF_TURN),
                    &[0, 1, 2],
                    1,
                    [1, 0],
                    pose(0, 0, HALF_TURN),
                    -1,
                    None
                ),
                known(
                    pose(16, 0, 0),
                    &[1, 2, 3],
                    2,
                    [0, 1],
                    pose(16, 0, HALF_TURN),
                    1,
                    None
                ),
                known(
                    pose(64, 0, HALF_TURN),
                    &[1, 2, 3],
                    2,
                    [1, 0],
                    pose(16, 0, HALF_TURN),
                    -1,
                    None
                ),
                known(
                    pose(32, 0, 0),
                    &[2, 3, 4],
                    2,
                    [0, 1],
                    pose(32, 0, HALF_TURN),
                    1,
                    None
                ),
                known(
                    pose(80, 0, HALF_TURN),
                    &[2, 3, 4],
                    2,
                    [1, 0],
                    pose(32, 0, HALF_TURN),
                    -1,
                    None
                ),
            ]
        );
    }

    #[test]
    fn a_bypass_on_both_sides_or_off_the_line_reports_no_side() {
        let insertions = run(6);
        let both = insertions.insertions(6, 2, &siding(&[16, -16]));
        assert!(!both.is_empty());
        assert!(both.iter().all(|insertion| insertion.bypass == 0));
        let mut floating = siding(&[16]);
        for piece in &mut floating.pieces {
            piece.pose = pose(piece.pose.position[0], 16, 0);
        }
        let off = insertions.insertions(6, 2, &floating);
        assert!(!off.is_empty());
        assert!(off.iter().all(|insertion| insertion.bypass == 0));
    }

    #[test]
    fn an_open_end_beside_a_parallel_piece_reports_the_nearer_joint() {
        let mut placements = Vec::new();
        for i in 0..6 {
            let mut laid = straight(i * 16, 0);
            if i > 0 {
                laid.ends[0].partner = 2 * i - 1;
            }
            if i + 1 < 6 {
                laid.ends[1].partner = 2 * i + 2;
            }
            placements.push(laid);
        }
        placements.push(straight(4, 16));
        let insertions = Insertions::new(placements);
        let mut arrangement = siding(&[16]);
        arrangement.ends.push(pose(8, 16, 0));
        assert_eq!(
            insertions.insertions(7, 2, &arrangement),
            vec![
                known(
                    pose(0, 0, 0),
                    &[0, 1, 2],
                    1,
                    [0, 1],
                    pose(0, 0, HALF_TURN),
                    0,
                    Some(4.0)
                ),
                known(
                    pose(48, 0, HALF_TURN),
                    &[0, 1, 2],
                    1,
                    [1, 0],
                    pose(0, 0, HALF_TURN),
                    0,
                    None
                ),
                known(
                    pose(16, 0, 0),
                    &[1, 2, 3],
                    2,
                    [0, 1],
                    pose(16, 0, HALF_TURN),
                    0,
                    None
                ),
                known(
                    pose(64, 0, HALF_TURN),
                    &[1, 2, 3],
                    2,
                    [1, 0],
                    pose(16, 0, HALF_TURN),
                    0,
                    None
                ),
                known(
                    pose(32, 0, 0),
                    &[2, 3, 4],
                    2,
                    [0, 1],
                    pose(32, 0, HALF_TURN),
                    0,
                    None
                ),
                known(
                    pose(80, 0, HALF_TURN),
                    &[2, 3, 4],
                    2,
                    [1, 0],
                    pose(32, 0, HALF_TURN),
                    0,
                    None
                ),
            ]
        );
    }

    const LENGTH: i64 = 16;
    const LOOP_STRAIGHT: u32 = 1;
    const CORNER: u32 = 2;
    const SIDING: u32 = 3;
    const SWITCH: u32 = 4;
    const EAST: i64 = 0;
    const WEST: i64 = HALF_TURN;
    const SIDE: i64 = 6;

    fn laid_piece(piece: u32, ends: &[Pose16]) -> InsertionPlacement {
        InsertionPlacement {
            piece,
            y_plates: 0,
            rise: 0,
            pose: ends[0],
            ends: ends
                .iter()
                .map(|&pose| InsertionEnd {
                    pose,
                    partner: NO_END,
                    fit: KIT,
                })
                .collect(),
        }
    }

    fn joined_up(mut laid: Vec<InsertionPlacement>) -> Vec<InsertionPlacement> {
        let flat: Vec<(usize, usize, Pose16)> = laid
            .iter()
            .enumerate()
            .flat_map(|(p, placement)| {
                placement
                    .ends
                    .iter()
                    .enumerate()
                    .map(move |(e, end)| (p, e, end.pose))
            })
            .collect();
        for (i, &(p, e, end)) in flat.iter().enumerate() {
            for (j, &(_, _, other)) in flat.iter().enumerate() {
                if i != j && brick_math::zeta16::poses_join16(&end, &other) {
                    laid[p].ends[e].partner = j as i64;
                }
            }
        }
        laid
    }

    fn loop_pieces() -> Vec<InsertionPlacement> {
        let span = SIDE * LENGTH;
        let mut laid = Vec::new();
        for k in 0..SIDE {
            laid.push(laid_piece(
                LOOP_STRAIGHT,
                &[pose(k * LENGTH, 0, WEST), pose((k + 1) * LENGTH, 0, EAST)],
            ));
        }
        laid.push(laid_piece(
            CORNER,
            &[pose(span, 0, WEST), pose(span, span, WEST)],
        ));
        for k in 0..SIDE {
            laid.push(laid_piece(
                LOOP_STRAIGHT,
                &[
                    pose(span - k * LENGTH, span, EAST),
                    pose(span - (k + 1) * LENGTH, span, WEST),
                ],
            ));
        }
        laid.push(laid_piece(CORNER, &[pose(0, span, EAST), pose(0, 0, EAST)]));
        joined_up(laid)
    }

    fn held(pieces: &[u32], ends: Vec<Pose16>) -> Arrangement {
        Arrangement {
            ends,
            pieces: pieces
                .iter()
                .map(|&piece| ArrangedPiece {
                    piece,
                    pose: Pose16::IDENTITY,
                })
                .collect(),
            model_ends: None,
        }
    }

    fn loop_siding(straights: i64, extra: Vec<Pose16>) -> Arrangement {
        let mut ends = vec![pose(0, 0, WEST), pose(straights * LENGTH, 0, EAST)];
        ends.extend(extra);
        held(&[SWITCH, SIDING, SWITCH], ends)
    }

    fn summary(found: &[TrackInsertion]) -> Vec<(Pose16, Vec<u32>, u32, [u32; 2])> {
        found
            .iter()
            .map(|cut| (cut.placement, cut.replaces.clone(), cut.joins, cut.ends))
            .collect()
    }

    #[test]
    fn a_blueprint_spanning_whole_straights_cuts_into_a_closed_loop_exactly() {
        let laid = loop_pieces();
        assert!(laid
            .iter()
            .all(|laid| laid.ends.iter().all(|end| end.partner != NO_END)));
        let count = laid.len();
        let found = Insertions::new(laid).insertions(count, 2, &loop_siding(3, Vec::new()));
        assert_eq!(
            summary(&found),
            vec![
                (pose(2 * LENGTH, 0, EAST), vec![2, 3, 4], 2, [0, 1]),
                (pose(5 * LENGTH, 0, WEST), vec![2, 3, 4], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn an_exit_one_step_off_the_joint_cuts_nothing() {
        let laid = loop_pieces();
        let count = laid.len();
        let insertions = Insertions::new(laid);
        let mut siding = loop_siding(3, Vec::new());
        siding.ends[1].position[0] += 1;
        assert_eq!(insertions.insertions(count, 2, &siding), Vec::new());
        siding.ends[1].position[0] -= 2;
        assert_eq!(insertions.insertions(count, 2, &siding), Vec::new());
    }

    #[test]
    fn a_second_line_is_cut_in_beside_the_first_and_one_overlapping_it_is_refused() {
        let mut laid = loop_pieces();
        let beside = LENGTH;
        let first_beside = laid.len() as u32;
        for k in 0..SIDE {
            laid.push(laid_piece(
                LOOP_STRAIGHT,
                &[
                    pose(k * LENGTH, beside, WEST),
                    pose((k + 1) * LENGTH, beside, EAST),
                ],
            ));
        }
        let laid = joined_up(laid);
        let count = laid.len();
        let insertions = Insertions::new(laid);
        let crossover = loop_siding(
            3,
            vec![pose(0, beside, WEST), pose(3 * LENGTH, beside, EAST)],
        );
        let beside_cuts: Vec<(Vec<u32>, u32, u32)> = insertions
            .insertions(count, 2, &crossover)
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

        let overlapping = loop_siding(3, vec![pose(LENGTH, 0, WEST), pose(2 * LENGTH, 0, EAST)]);
        assert_eq!(insertions.insertions(count, 2, &overlapping), Vec::new());
    }

    #[test]
    fn a_line_beside_at_another_height_is_left_alone_by_a_crossover() {
        let mut laid = loop_pieces();
        let beside = LENGTH;
        let first_beside = laid.len();
        for k in 0..SIDE {
            let mut raised = laid_piece(
                LOOP_STRAIGHT,
                &[
                    pose(k * LENGTH, beside, WEST),
                    pose((k + 1) * LENGTH, beside, EAST),
                ],
            );
            raised.y_plates = 3;
            laid.push(raised);
        }
        let mut laid = joined_up(laid);
        for (index, placement) in laid.iter_mut().enumerate() {
            for end in &mut placement.ends {
                if end.partner >= 0 {
                    let partner = end.partner as usize;
                    if (index >= first_beside) != (partner >= first_beside) {
                        end.partner = NO_END;
                    }
                }
            }
        }
        let count = laid.len();
        let crossover = loop_siding(
            3,
            vec![pose(0, beside, WEST), pose(3 * LENGTH, beside, EAST)],
        );
        let cuts: Vec<(Vec<u32>, u32)> = Insertions::new(laid)
            .insertions(count, 2, &crossover)
            .iter()
            .map(|cut| (cut.replaces.clone(), cut.other_runs))
            .collect();
        assert!(!cuts.is_empty());
        assert!(cuts.iter().all(|(replaces, other_runs)| {
            *other_runs == 0
                && replaces
                    .iter()
                    .all(|&piece| (piece as usize) < first_beside)
        }));
    }

    #[test]
    fn a_lone_piece_like_the_one_laid_is_skipped_and_a_different_one_is_cut_in() {
        let laid = loop_pieces();
        let count = laid.len();
        let insertions = Insertions::new(laid);
        let ends = vec![pose(0, 0, WEST), pose(LENGTH, 0, EAST)];
        let same = held(&[LOOP_STRAIGHT], ends.clone());
        assert_eq!(insertions.insertions(count, 2, &same), Vec::new());
        let other = held(&[SIDING], ends);
        assert_eq!(
            summary(&insertions.insertions(count, 2, &other)),
            vec![
                (pose(2 * LENGTH, 0, EAST), vec![2], 2, [0, 1]),
                (pose(3 * LENGTH, 0, WEST), vec![2], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn track_inside_an_imported_model_is_never_replaced() {
        let insertions = Insertions::new(loop_pieces());
        let siding = loop_siding(3, Vec::new());
        assert_eq!(insertions.insertions(0, 2, &siding), Vec::new());
        assert_eq!(
            summary(&insertions.insertions(3, 2, &siding)),
            vec![
                (pose(0, 0, EAST), vec![0, 1, 2], 2, [0, 1]),
                (pose(3 * LENGTH, 0, WEST), vec![0, 1, 2], 2, [1, 0]),
            ]
        );
    }

    #[test]
    fn the_straight_through_a_loop_side_is_measured_corner_to_corner() {
        let laid = loop_pieces();
        let count = laid.len();
        let insertions = Insertions::new(laid);
        assert_eq!(
            insertions.straight_through(count, 0),
            Some(StraightThrough::Level {
                studs: (SIDE * LENGTH) as f64
            })
        );
        assert_eq!(insertions.straight_through(count, SIDE as usize), None);
        assert_eq!(insertions.straight_through(count, count), None);
    }
}
