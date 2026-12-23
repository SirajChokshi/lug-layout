use brick_math::zeta16::{
    attach_pose16, compose_pose16, conjugate, imaginary_sign, normalize_heading, real_sign, rotate,
    subtract, to_studs, Pose16, Zeta16, HALF_TURN, ZERO,
};
use rustc_hash::FxHashMap;

pub const NO_END: i64 = -1;
const RUN_REACH: usize = 16;
const RUN_PIECE_ENDS: usize = 2;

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
    pub fit: EndFit,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EndFit {
    pub system: u32,
    pub rail: u32,
}

const UNKNOWN_FIT: u32 = 0;

impl EndFit {
    fn joins(self, other: EndFit) -> bool {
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

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Arrangement {
    pub ends: Vec<Pose16>,
    pub pieces: Vec<ArrangedPiece>,
    pub model_fits: Option<Vec<EndFit>>,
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
        if arrangement.model_fits.is_some() && arrangement.pieces.len() == 1 {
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
                for (last, other) in exits_matched(&exits_at, &placed_ends, held) {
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
                    let Some(others) =
                        self.other_runs_replaced(liftable, &placement, arrangement, [held, other])
                    else {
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
                            y_plates,
                            &placement,
                            connectors,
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

    fn end_fit(&self, end: usize) -> EndFit {
        let placement = self.end_placement(end);
        let start = self.start_of(placement);
        self.placements
            .get(placement)
            .and_then(|laid| laid.ends.get(end.wrapping_sub(start)))
            .map_or(EndFit::default(), |connector| connector.fit)
    }

    fn model_fits_line(&self, arrangement: &Arrangement, held: usize, laid: usize) -> bool {
        let Some(fits) = &arrangement.model_fits else {
            return true;
        };
        let Some(&fit) = fits.get(held) else {
            return false;
        };
        let partner = self.partner(laid);
        fit.joins(self.end_fit(laid)) && (partner < 0 || fit.joins(self.end_fit(partner as usize)))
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
        placement: &Pose16,
        arrangement: &Arrangement,
        matched: [usize; 2],
    ) -> Option<OtherRuns> {
        let mut unmatched = Vec::new();
        for (c, local) in arrangement.ends.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
            if let Some(end) = self.laid_end_at(liftable, &compose_pose16(placement, local)) {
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

    fn laid_end_at(&self, liftable: usize, pose: &Pose16) -> Option<usize> {
        self.ends_at
            .get(&pose_key(pose))?
            .iter()
            .copied()
            .find(|&end| self.end_placement(end) < liftable)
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
        y_plates: i32,
        placement: &Pose16,
        connectors: &[Pose16],
        matched: [usize; 2],
    ) -> Option<f64> {
        let mut nearest: Option<f64> = None;
        for (c, local) in connectors.iter().enumerate() {
            if matched.contains(&c) {
                continue;
            }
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

    const KIT: EndFit = EndFit { system: 1, rail: 1 };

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
            model_fits: None,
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
        model.model_fits = Some(vec![KIT, KIT]);
        assert_eq!(
            insertions.insertions(6, 2, &model),
            insertions.insertions(6, 2, &siding(&[16]))
        );
        for unfit in [
            EndFit { system: 2, rail: 1 },
            EndFit { system: 1, rail: 2 },
            EndFit { system: 1, rail: 0 },
            EndFit { system: 0, rail: 1 },
        ] {
            for end in 0..2 {
                let mut fits = vec![KIT, KIT];
                fits[end] = unfit;
                model.model_fits = Some(fits);
                assert_eq!(insertions.insertions(6, 2, &model), Vec::new());
            }
        }
        let lone = Arrangement {
            ends: vec![pose(0, 0, HALF_TURN), pose(16, 0, 0)],
            pieces: vec![ArrangedPiece {
                piece: 1,
                pose: pose(0, 0, 0),
            }],
            model_fits: Some(vec![KIT, KIT]),
        };
        assert_eq!(insertions.insertions(6, 2, &lone), Vec::new());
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
}
