use brick_math::trig::planar_length;
use brick_math::zeta16::{
    add, compose_pose16, normalize_heading, poses_join16, to_studs, Pose16, HALF_TURN, ORDER, ZERO,
};
use rustc_hash::FxHashMap;
use std::cmp::Reverse;

use crate::ladder::{along_line, signed_turn, LaidPiece, Laying, PieceMove, Turnout};

const MAX_CROSSOVER_MOVES: usize = 4;
const QUARTER_TURN: i64 = ORDER / 4;
const STUD_LDU: f64 = 20.0;
const CORNERS: usize = 2;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LaidTrackPiece {
    pub piece: usize,
    pub placement: Pose16,
    pub plates: i32,
    pub frame_ldu: [f64; 2],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OuterRefusal {
    WontClose,
    NoSpacing,
    UnevenSide,
    OffLattice,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OuterChoice {
    None,
    Chosen(usize),
    Refused(OuterRefusal),
}

#[derive(Clone, Debug)]
struct Candidate {
    steps: Vec<Walked>,
    outer: Result<OuterLoop, OuterRefusal>,
}

#[derive(Clone, Debug, Default)]
pub struct OuterLoops {
    candidates: Vec<Candidate>,
    reach: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OuterLoopKit {
    pub straight: PieceMove,
    pub left: PieceMove,
    pub right: PieceMove,
    pub turnout: Turnout,
    pub mirror: Turnout,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OuterLoop {
    pub apart: usize,
    pub pieces: Vec<LaidPiece>,
}

#[derive(Clone, Copy, Debug)]
struct Walked {
    laid: usize,
    step: PieceMove,
    entry: Pose16,
    exit: Pose16,
    turn: i64,
    straights: usize,
    fault: Option<OuterRefusal>,
    frame_ldu: [f64; 2],
}

fn whole_studs(ldu: f64) -> Option<i64> {
    let studs = ldu / STUD_LDU;
    (studs.is_finite() && studs == studs.trunc() && studs.abs() < i64::MAX as f64)
        .then_some(studs as i64)
}

fn framed(laid: LaidTrackPiece) -> Option<LaidTrackPiece> {
    let [x, z] = laid.frame_ldu;
    let mut offset = ZERO;
    offset[0] = whole_studs(x)?;
    offset[4] = whole_studs(z)?;
    Some(LaidTrackPiece {
        placement: Pose16::new(
            add(&laid.placement.position, &offset),
            laid.placement.heading,
        ),
        frame_ldu: [0.0, 0.0],
        ..laid
    })
}

fn scratch<'a>(pieces: &'a [Vec<Pose16>]) -> Laying<'a> {
    Laying {
        pieces,
        laid: Vec::new(),
    }
}

fn is_lattice(pose: &Pose16) -> bool {
    normalize_heading(pose.heading) % QUARTER_TURN == 0
        && pose
            .position
            .iter()
            .enumerate()
            .all(|(power, &c)| power % QUARTER_TURN as usize == 0 || c == 0)
}

fn moves_of_length(moves: &[PieceMove], length: usize) -> Vec<Vec<PieceMove>> {
    if length == 0 {
        return vec![Vec::new()];
    }
    let shorter = moves_of_length(moves, length - 1);
    moves
        .iter()
        .flat_map(|&first| {
            shorter.iter().map(move |rest| {
                let mut steps = Vec::with_capacity(length);
                steps.push(first);
                steps.extend_from_slice(rest);
                steps
            })
        })
        .collect()
}

fn crossover_apart(
    pieces: &[Vec<Pose16>],
    kit: OuterLoopKit,
    turnout: Turnout,
    straight_studs: i64,
) -> Option<usize> {
    let moves = [kit.straight, kit.left, kit.right];
    let mut laying = scratch(pieces);
    let along_first = laying.lay(
        &Pose16::IDENTITY,
        PieceMove {
            piece: turnout.piece,
            from: turnout.points,
            to: turnout.straight,
        },
    )?;
    let first = laying.laid.first()?.placement;
    let from = compose_pose16(&first, laying.end(turnout.piece, turnout.branch)?);
    let into = PieceMove {
        piece: turnout.piece,
        from: turnout.branch,
        to: turnout.points,
    };
    for length in 0..=MAX_CROSSOVER_MOVES {
        for between in moves_of_length(&moves, length) {
            let mut steps = between;
            steps.push(into);
            let mut probe = scratch(pieces);
            let Some(end) = probe.lay_all(&from, &steps) else {
                continue;
            };
            if normalize_heading(end.heading) != normalize_heading(along_first.heading)
                || !is_lattice(&end)
            {
                continue;
            }
            let line = Pose16::new(along_first.position, along_first.heading);
            let (_, aside) = along_line(&line, &end)?;
            let studs = aside.abs();
            if studs == 0 || straight_studs <= 0 || studs % straight_studs != 0 {
                return None;
            }
            return usize::try_from(studs / straight_studs).ok();
        }
    }
    None
}

fn straight_studs(pieces: &[Vec<Pose16>], straight: PieceMove) -> Option<i64> {
    let mut probe = scratch(pieces);
    let end = probe.lay(&Pose16::IDENTITY, straight)?;
    let (along, aside) = along_line(&Pose16::IDENTITY, &end)?;
    (along > 0 && aside == 0).then_some(along)
}

fn move_turn(pieces: &[Vec<Pose16>], step: PieceMove) -> Option<i64> {
    let mut probe = scratch(pieces);
    let end = probe.lay(&Pose16::IDENTITY, step)?;
    Some(signed_turn(end.heading))
}

fn walk_of(
    pieces: &[Vec<Pose16>],
    kit: OuterLoopKit,
    laid: LaidTrackPiece,
    from: usize,
) -> Option<Walked> {
    let connectors = pieces.get(laid.piece)?;
    let candidates: Vec<PieceMove> =
        if laid.piece == kit.turnout.piece || laid.piece == kit.mirror.piece {
            let turnout = if laid.piece == kit.turnout.piece {
                kit.turnout
            } else {
                kit.mirror
            };
            vec![
                PieceMove {
                    piece: turnout.piece,
                    from: turnout.points,
                    to: turnout.straight,
                },
                PieceMove {
                    piece: turnout.piece,
                    from: turnout.straight,
                    to: turnout.points,
                },
            ]
        } else if connectors.len() == 2 {
            let to = 1 - from.min(1);
            vec![PieceMove {
                piece: laid.piece,
                from,
                to,
            }]
        } else {
            return None;
        };
    let step = candidates.into_iter().find(|step| step.from == from)?;
    let local_from = *connectors.get(step.from)?;
    let local_to = *connectors.get(step.to)?;
    let from_world = compose_pose16(&laid.placement, &local_from);
    let entry = Pose16::new(from_world.position, from_world.heading + HALF_TURN);
    let exit = compose_pose16(&laid.placement, &local_to);
    let turn = move_turn(pieces, step)?;
    let length = straight_studs(pieces, kit.straight)?;
    let (straights, fault) = if laid.frame_ldu != [0.0, 0.0] {
        (0, Some(OuterRefusal::OffLattice))
    } else if turn == 0 {
        match along_line(&entry, &exit) {
            Some((along, 0)) if along > 0 && along % length == 0 => {
                (usize::try_from(along / length).ok()?, None)
            }
            Some((along, 0)) if along > 0 => (0, Some(OuterRefusal::UnevenSide)),
            _ => (0, Some(OuterRefusal::WontClose)),
        }
    } else if turn.abs() != 1 {
        (0, Some(OuterRefusal::WontClose))
    } else {
        (0, None)
    };
    Some(Walked {
        laid: 0,
        step,
        entry,
        exit,
        turn,
        straights,
        fault,
        frame_ldu: laid.frame_ldu,
    })
}

struct Cycle {
    steps: Vec<Walked>,
    plates: i32,
}

fn cycles(
    pieces: &[Vec<Pose16>],
    kit: OuterLoopKit,
    staged: &[LaidTrackPiece],
    plates: i32,
) -> Vec<Cycle> {
    let laid: Vec<LaidTrackPiece> = staged
        .iter()
        .map(|&piece| framed(piece).unwrap_or(piece))
        .collect();
    let laid = laid.as_slice();
    let mut ends: FxHashMap<_, Vec<(usize, usize)>> = FxHashMap::default();
    let mut world: Vec<Vec<Pose16>> = Vec::with_capacity(laid.len());
    for (index, piece) in laid.iter().enumerate() {
        let connectors = pieces.get(piece.piece).map(Vec::as_slice).unwrap_or(&[]);
        let placed: Vec<Pose16> = connectors
            .iter()
            .map(|end| compose_pose16(&piece.placement, end))
            .collect();
        if piece.plates == plates {
            for (end, pose) in placed.iter().enumerate() {
                ends.entry((pose.position, piece.frame_ldu.map(f64::to_bits)))
                    .or_default()
                    .push((index, end));
            }
        }
        world.push(placed);
    }
    let partner = |index: usize, end: usize| -> Option<(usize, usize)> {
        let here = *world.get(index)?.get(end)?;
        let mut found = None;
        let frame = laid.get(index)?.frame_ldu.map(f64::to_bits);
        for &(other, other_end) in ends.get(&(here.position, frame))? {
            if other == index {
                continue;
            }
            let there = *world.get(other)?.get(other_end)?;
            if poses_join16(&here, &there) {
                if found.is_some() {
                    return None;
                }
                found = Some((other, other_end));
            }
        }
        found
    };
    let mut seen = vec![false; laid.len()];
    let mut found = Vec::new();
    for start in 0..laid.len() {
        if seen[start] || laid[start].plates != plates {
            continue;
        }
        if walk_of(pieces, kit, laid[start], 0).is_none() {
            continue;
        }
        let mut steps = Vec::new();
        let mut current = (start, 0usize);
        let mut closed = false;
        let mut walked_here = Vec::new();
        loop {
            let (index, from) = current;
            if walked_here.contains(&index) {
                closed = index == start && from == 0;
                break;
            }
            let Some(mut walked) = walk_of(pieces, kit, laid[index], from) else {
                break;
            };
            walked.laid = index;
            walked_here.push(index);
            let next = partner(index, walked.step.to);
            steps.push(walked);
            let Some(next) = next else {
                break;
            };
            current = next;
            if steps.len() > laid.len() {
                break;
            }
        }
        for &index in &walked_here {
            seen[index] = true;
        }
        if !closed || steps.len() < CORNERS {
            continue;
        }
        let total: i64 = steps.iter().map(|step| step.turn).sum();
        if total.abs() != ORDER {
            continue;
        }
        if total < 0 {
            let mut reversed = Vec::with_capacity(steps.len());
            for step in steps.iter().rev() {
                let back = PieceMove {
                    piece: step.step.piece,
                    from: step.step.to,
                    to: step.step.from,
                };
                let Some(mut walked) = walk_of(pieces, kit, laid[step.laid], back.from) else {
                    reversed.clear();
                    break;
                };
                walked.laid = step.laid;
                reversed.push(walked);
            }
            steps = reversed;
            if steps.is_empty() {
                continue;
            }
        }
        found.push(Cycle { steps, plates });
    }
    found
}

enum Run {
    Straight(Vec<Walked>),
    Corner(Vec<Walked>),
}

fn first_side(steps: &[Walked]) -> Option<usize> {
    let count = steps.len();
    let line = |step: &Walked| (normalize_heading(step.entry.heading) % QUARTER_TURN) as usize;
    let mut straights_along = [0; QUARTER_TURN as usize];
    for step in steps {
        straights_along[line(step)] += step.straights;
    }
    (0..count)
        .filter(|&k| steps[k].turn == 0 && steps[(k + count - 1) % count].turn != 0)
        .min_by_key(|&k| {
            let side = &steps[k];
            (
                !is_lattice(&side.entry),
                Reverse(straights_along[line(side)]),
                normalize_heading(side.entry.heading),
            )
        })
}

fn runs(steps: &[Walked], start: usize) -> Option<Vec<Run>> {
    let count = steps.len();
    let ordered: Vec<Walked> = (0..count).map(|k| steps[(start + k) % count]).collect();
    let mut runs = Vec::new();
    let mut k = 0;
    while k < count {
        if ordered[k].turn == 0 {
            let mut run = Vec::new();
            while k < count && ordered[k].turn == 0 {
                run.push(ordered[k]);
                k += 1;
            }
            runs.push(Run::Straight(run));
        } else {
            let mut corner = Vec::new();
            let mut turned = 0;
            while k < count && turned < HALF_TURN {
                let step = ordered[k];
                if step.turn < 0 {
                    return None;
                }
                turned += step.turn;
                corner.push(step);
                k += 1;
                if turned == HALF_TURN {
                    break;
                }
            }
            if turned != HALF_TURN || corner.last()?.turn == 0 {
                return None;
            }
            runs.push(Run::Corner(corner));
        }
    }
    let corners = runs
        .iter()
        .filter(|run| matches!(run, Run::Corner(_)))
        .count();
    (corners == CORNERS).then_some(runs)
}

fn shift(
    pieces: &[Vec<Pose16>],
    straight: PieceMove,
    from: Pose16,
    heading: i64,
    count: usize,
) -> Option<Pose16> {
    let mut probe = scratch(pieces);
    let start = Pose16::new(ZERO, heading);
    let end = probe.lay_all(&start, &vec![straight; count])?;
    Some(Pose16::new(
        add(&from.position, &end.position),
        from.heading,
    ))
}

fn outer_of(
    pieces: &[Vec<Pose16>],
    kit: OuterLoopKit,
    cycle: &Cycle,
    apart: usize,
) -> Option<Vec<LaidPiece>> {
    let start = first_side(&cycle.steps)?;
    let runs = runs(&cycle.steps, start)?;
    let inner_start = cycle.steps[start].entry;
    let backward = shift(
        pieces,
        kit.straight,
        inner_start,
        inner_start.heading + HALF_TURN,
        apart,
    )?;
    let start = shift(
        pieces,
        kit.straight,
        backward,
        inner_start.heading - QUARTER_TURN,
        apart,
    )?;
    let mut outer = Vec::new();
    for run in &runs {
        match run {
            Run::Straight(run) => {
                let count: usize = run.iter().map(|step| step.straights).sum();
                outer.extend(std::iter::repeat_n(kit.straight, count + 2 * apart));
            }
            Run::Corner(corner) => {
                let mut turned = 0;
                let mut inserted = false;
                for step in corner {
                    if !inserted && turned == QUARTER_TURN {
                        outer.extend(std::iter::repeat_n(kit.straight, 2 * apart));
                        inserted = true;
                    }
                    if step.turn == 0 {
                        outer.extend(std::iter::repeat_n(kit.straight, step.straights));
                    } else {
                        outer.push(step.step);
                    }
                    turned += step.turn;
                }
                if !inserted {
                    return None;
                }
            }
        }
    }
    let mut laying = scratch(pieces);
    let end = laying.lay_all(&start, &outer)?;
    (end == start).then_some(laying.laid)
}

fn point(pose: &Pose16, frame_ldu: [f64; 2]) -> (f64, f64) {
    let at = to_studs(&pose.position);
    (
        at.x + frame_ldu[0] / STUD_LDU,
        at.z + frame_ldu[1] / STUD_LDU,
    )
}

fn segment_distance(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dz) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dz * dz;
    let t = if length == 0.0 {
        0.0
    } else {
        (((p.0 - a.0) * dx + (p.1 - a.1) * dz) / length).clamp(0.0, 1.0)
    };
    planar_length(p.0 - (a.0 + t * dx), p.1 - (a.1 + t * dz))
}

fn inside(p: (f64, f64), steps: &[Walked]) -> bool {
    let mut winding = 0i32;
    for step in steps {
        let a = point(&step.entry, step.frame_ldu);
        let b = point(&step.exit, step.frame_ldu);
        if a.1 <= p.1 {
            if b.1 > p.1 && (b.0 - a.0) * (p.1 - a.1) - (p.0 - a.0) * (b.1 - a.1) > 0.0 {
                winding += 1;
            }
        } else if b.1 <= p.1 && (b.0 - a.0) * (p.1 - a.1) - (p.0 - a.0) * (b.1 - a.1) < 0.0 {
            winding -= 1;
        }
    }
    winding != 0
}

fn distance(p: (f64, f64), steps: &[Walked]) -> f64 {
    steps
        .iter()
        .map(|step| {
            segment_distance(
                p,
                point(&step.entry, step.frame_ldu),
                point(&step.exit, step.frame_ldu),
            )
        })
        .fold(f64::INFINITY, f64::min)
}

impl OuterLoops {
    pub fn new(
        pieces: &[Vec<Pose16>],
        kit: OuterLoopKit,
        laid: &[LaidTrackPiece],
        plates: i32,
    ) -> OuterLoops {
        let Some(length) = straight_studs(pieces, kit.straight) else {
            return OuterLoops::default();
        };
        let apart = crossover_apart(pieces, kit, kit.turnout, length)
            .filter(|&apart| crossover_apart(pieces, kit, kit.mirror, length) == Some(apart));
        let reach = (apart.unwrap_or(1) as f64 + 1.0) * length as f64;
        let candidates = cycles(pieces, kit, laid, plates)
            .into_iter()
            .filter(|cycle| cycle.plates == plates)
            .map(|cycle| {
                let fault = [OuterRefusal::OffLattice, OuterRefusal::UnevenSide]
                    .into_iter()
                    .find(|&fault| cycle.steps.iter().any(|step| step.fault == Some(fault)));
                let outer = match (apart, fault) {
                    (_, Some(fault)) => Err(fault),
                    (None, None) => Err(OuterRefusal::NoSpacing),
                    (Some(_), None) if cycle.steps.iter().any(|step| step.fault.is_some()) => {
                        Err(OuterRefusal::WontClose)
                    }
                    (Some(apart), None) => outer_of(pieces, kit, &cycle, apart)
                        .map(|pieces| OuterLoop { apart, pieces })
                        .ok_or(OuterRefusal::WontClose),
                };
                Candidate {
                    steps: cycle.steps,
                    outer,
                }
            })
            .collect();
        OuterLoops { candidates, reach }
    }

    pub fn len(&self) -> usize {
        self.candidates.len()
    }

    pub fn is_empty(&self) -> bool {
        self.candidates.is_empty()
    }

    pub fn outer(&self, index: usize) -> Option<&OuterLoop> {
        self.candidates.get(index)?.outer.as_ref().ok()
    }

    pub fn choose(&self, cursor_x_ldu: i32, cursor_z_ldu: i32) -> OuterChoice {
        let cursor = (
            f64::from(cursor_x_ldu) / STUD_LDU,
            f64::from(cursor_z_ldu) / STUD_LDU,
        );
        let mut best: Option<(f64, usize)> = None;
        for (index, candidate) in self.candidates.iter().enumerate() {
            if inside(cursor, &candidate.steps) {
                continue;
            }
            let gap = distance(cursor, &candidate.steps);
            if gap > self.reach {
                continue;
            }
            if best.is_some_and(|(known, _)| known <= gap) {
                continue;
            }
            best = Some((gap, index));
        }
        match best {
            None => OuterChoice::None,
            Some((_, index)) => match self.candidates[index].outer {
                Ok(_) => OuterChoice::Chosen(index),
                Err(refusal) => OuterChoice::Refused(refusal),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::conjugate;

    fn pose(position: [i64; 8], heading: i64) -> Pose16 {
        Pose16::new(position, heading)
    }

    fn mirrored(pose: Pose16) -> Pose16 {
        Pose16::new(conjugate(&pose.position), -pose.heading)
    }

    fn kit_of(straight_studs: i64) -> (Vec<Vec<Pose16>>, OuterLoopKit) {
        let straight = vec![
            pose([0; 8], 8),
            pose([straight_studs, 0, 0, 0, 0, 0, 0, 0], 0),
        ];
        let curve = vec![pose([0; 8], 8), pose([0, 0, 0, 0, 40, -40, 0, 0], 1)];
        let switch = vec![
            pose([0; 8], 8),
            pose([32, 0, 0, 0, 0, 0, 0, 0], 0),
            pose([48, 0, 0, 0, -24, 40, 0, 0], 1),
        ];
        let mirror = switch.iter().copied().map(mirrored).collect();
        let kit = OuterLoopKit {
            straight: PieceMove {
                piece: 0,
                from: 0,
                to: 1,
            },
            left: PieceMove {
                piece: 1,
                from: 0,
                to: 1,
            },
            right: PieceMove {
                piece: 1,
                from: 1,
                to: 0,
            },
            turnout: Turnout {
                piece: 2,
                points: 0,
                straight: 1,
                branch: 2,
            },
            mirror: Turnout {
                piece: 3,
                points: 0,
                straight: 1,
                branch: 2,
            },
        };
        (vec![straight, curve, switch, mirror], kit)
    }

    fn oval(pieces: &[Vec<Pose16>], kit: OuterLoopKit, straights: usize) -> Vec<LaidTrackPiece> {
        let mut side = vec![kit.straight; straights];
        side.extend(std::iter::repeat_n(kit.left, 8));
        laid_loop(pieces, &side.repeat(2))
    }

    fn loop_with_cut_corners(
        pieces: &[Vec<Pose16>],
        kit: OuterLoopKit,
        side: usize,
        corner: usize,
    ) -> Vec<LaidTrackPiece> {
        let mut quarter = vec![kit.straight; side];
        quarter.extend([kit.left; 2]);
        quarter.extend(vec![kit.straight; corner]);
        quarter.extend([kit.left; 2]);
        laid_loop(pieces, &quarter.repeat(4))
    }

    fn laid_loop(pieces: &[Vec<Pose16>], steps: &[PieceMove]) -> Vec<LaidTrackPiece> {
        let mut laying = scratch(pieces);
        let end = laying.lay_all(&Pose16::IDENTITY, steps).unwrap();
        assert_eq!(end, Pose16::IDENTITY);
        laying
            .laid
            .into_iter()
            .map(|laid| LaidTrackPiece {
                piece: laid.piece,
                placement: laid.placement,
                plates: 0,
                frame_ldu: [0.0, 0.0],
            })
            .collect()
    }

    fn chosen(loops: &OuterLoops, x: f64, z: f64) -> OuterLoop {
        match loops.choose((x * STUD_LDU) as i32, (z * STUD_LDU) as i32) {
            OuterChoice::Chosen(index) => loops.outer(index).unwrap().clone(),
            other => panic!("no outer loop chosen: {other:?}"),
        }
    }

    #[test]
    fn a_second_loop_beside_a_laid_oval_lands_at_the_crossover_spacing() {
        for (straight, straights) in [(16, 4), (8, 6), (4, 8)] {
            let (pieces, kit) = kit_of(straight);
            assert_ne!(pieces[kit.turnout.piece], pieces[kit.mirror.piece]);
            let laid = oval(&pieces, kit, straights);
            let length = straight_studs(&pieces, kit.straight).unwrap();
            let apart = crossover_apart(&pieces, kit, kit.turnout, length).unwrap();
            assert_eq!(
                crossover_apart(&pieces, kit, kit.mirror, length),
                Some(apart)
            );
            let inner = &laid[0];
            let beside = compose_pose16(&inner.placement, &pieces[0][0]);
            let at = to_studs(&beside.position);
            let spacing = (apart as i64 * length) as f64;
            let loops = OuterLoops::new(&pieces, kit, &laid, 0);
            let outer = chosen(&loops, at.x, at.z - spacing);
            assert_eq!(outer.apart, apart);
            assert_eq!(outer.pieces.len(), laid.len() + 8 * apart);
            let inner_cycle = cycles(&pieces, kit, &laid, 0).pop().unwrap();
            let outer_laid: Vec<LaidTrackPiece> = outer
                .pieces
                .iter()
                .map(|piece| LaidTrackPiece {
                    piece: piece.piece,
                    placement: piece.placement,
                    plates: 0,
                    frame_ldu: [0.0, 0.0],
                })
                .collect();
            let outer_cycle = cycles(&pieces, kit, &outer_laid, 0).pop().unwrap();
            for step in &inner_cycle.steps {
                let gap = distance(point(&step.entry, step.frame_ldu), &outer_cycle.steps);
                if step.turn == 0 {
                    assert!((gap - spacing).abs() < 1e-9);
                } else {
                    assert!(gap >= spacing - 1e-9);
                }
            }
            let far = at.z - 4.0 * spacing;
            assert_eq!(
                loops.choose((at.x * STUD_LDU) as i32, (far * STUD_LDU) as i32),
                OuterChoice::None
            );
            let alone = OuterLoops::new(&pieces, kit, &outer_laid, 0);
            assert_eq!(
                alone.choose((at.x * STUD_LDU) as i32, (far * STUD_LDU) as i32),
                OuterChoice::None
            );
            let mut both = laid.clone();
            both.extend(outer_laid.iter().copied());
            let next = chosen(
                &OuterLoops::new(&pieces, kit, &both, 0),
                at.x,
                at.z - 2.0 * spacing,
            );
            assert_eq!(next.pieces.len(), outer.pieces.len() + 8 * apart);
        }
    }

    #[test]
    fn a_loop_carried_in_a_frame_lands_its_outer_loop_at_the_same_world_spacing() {
        let (pieces, kit) = kit_of(16);
        let laid = oval(&pieces, kit, 4);
        let frame_ldu = [600.0, -200.0];
        let carried: Vec<LaidTrackPiece> = laid
            .iter()
            .map(|&piece| LaidTrackPiece { frame_ldu, ..piece })
            .collect();
        let shifted: Vec<LaidTrackPiece> = laid
            .iter()
            .map(|&piece| LaidTrackPiece {
                placement: Pose16::new(
                    add(&piece.placement.position, &[30, 0, 0, 0, -10, 0, 0, 0]),
                    piece.placement.heading,
                ),
                ..piece
            })
            .collect();
        let at = to_studs(&compose_pose16(&laid[0].placement, &pieces[0][0]).position);
        let in_frame = chosen(
            &OuterLoops::new(&pieces, kit, &carried, 0),
            at.x + 30.0,
            at.z - 10.0 - 32.0,
        );
        let in_world = chosen(
            &OuterLoops::new(&pieces, kit, &shifted, 0),
            at.x + 30.0,
            at.z - 10.0 - 32.0,
        );
        assert_eq!(in_frame, in_world);
    }

    fn turned(laid: &[LaidTrackPiece], heading: i64) -> Vec<LaidTrackPiece> {
        laid.iter()
            .map(|&piece| LaidTrackPiece {
                placement: compose_pose16(&pose([0; 8], heading), &piece.placement),
                ..piece
            })
            .collect()
    }

    fn laid_from(laid: &[LaidTrackPiece], first: usize) -> Vec<LaidTrackPiece> {
        let mut order = laid.to_vec();
        order.rotate_left(first);
        order
    }

    fn outer_beside_first_side(
        pieces: &[Vec<Pose16>],
        kit: OuterLoopKit,
        laid: &[LaidTrackPiece],
        heading: i64,
    ) -> OuterLoop {
        let beside = compose_pose16(&pose([0; 8], heading), &pose([8, 0, 0, 0, -20, 0, 0, 0], 0));
        let at = to_studs(&beside.position);
        chosen(&OuterLoops::new(pieces, kit, laid, 0), at.x, at.z)
    }

    #[test]
    fn a_loop_with_cut_corners_gets_its_outer_sides_on_the_studs_at_the_crossover_spacing() {
        let (pieces, kit) = kit_of(16);
        for (side, corner) in [(4, 1), (1, 4)] {
            let laid = loop_with_cut_corners(&pieces, kit, side, corner);
            for first in 0..laid.len() {
                let outer = outer_beside_first_side(&pieces, kit, &laid_from(&laid, first), 0);
                let beside_first_side: Vec<f64> = outer
                    .pieces
                    .iter()
                    .filter(|piece| {
                        piece.piece == kit.straight.piece && is_lattice(&piece.placement)
                    })
                    .map(|piece| to_studs(&piece.placement.position).z)
                    .filter(|&z| z < 0.0)
                    .collect();
                assert_eq!(outer.apart * 16, 32);
                assert_eq!(
                    beside_first_side,
                    vec![-32.0; side + 4],
                    "sides of {side} and corners of {corner}, piece {first} laid first"
                );
            }
        }
    }

    #[test]
    fn a_loop_with_cut_corners_gets_the_same_outer_loop_whichever_piece_was_laid_first() {
        let (pieces, kit) = kit_of(16);
        for heading in 0..ORDER {
            let laid = turned(&loop_with_cut_corners(&pieces, kit, 4, 1), heading);
            let outer = outer_beside_first_side(&pieces, kit, &laid, heading);
            for first in 1..laid.len() {
                assert_eq!(
                    outer_beside_first_side(&pieces, kit, &laid_from(&laid, first), heading),
                    outer,
                    "heading {heading}, piece {first} laid first"
                );
            }
        }
    }

    #[test]
    fn the_long_sides_of_a_loop_turned_to_any_heading_get_their_outer_line_at_the_crossover_spacing(
    ) {
        let (pieces, kit) = kit_of(16);
        for (shape, laid) in [
            ("oval", oval(&pieces, kit, 4)),
            (
                "loop with cut corners",
                loop_with_cut_corners(&pieces, kit, 4, 1),
            ),
        ] {
            for heading in 0..ORDER {
                let outer = outer_beside_first_side(&pieces, kit, &turned(&laid, heading), heading);
                let first_outer_piece = compose_pose16(
                    &pose([0; 8], heading),
                    &pose([-32, 0, 0, 0, -32, 0, 0, 0], 0),
                );
                assert!(
                    outer
                        .pieces
                        .iter()
                        .any(|piece| piece.placement == first_outer_piece),
                    "{shape} at heading {heading}"
                );
            }
        }
    }

    #[test]
    fn a_loop_whose_side_is_not_whole_straights_says_so() {
        let (mut pieces, kit) = kit_of(16);
        pieces.push(vec![pose([0; 8], 8), pose([24, 0, 0, 0, 0, 0, 0, 0], 0)]);
        let odd_kit = OuterLoopKit {
            straight: PieceMove {
                piece: 4,
                from: 0,
                to: 1,
            },
            ..kit
        };
        let laid = oval(&pieces, odd_kit, 4);
        let at = to_studs(&compose_pose16(&laid[0].placement, &pieces[0][0]).position);
        let loops = OuterLoops::new(&pieces, kit, &laid, 0);
        assert_eq!(
            loops.choose((at.x * STUD_LDU) as i32, ((at.z - 8.0) * STUD_LDU) as i32),
            OuterChoice::Refused(OuterRefusal::UnevenSide)
        );
    }

    #[test]
    fn a_loop_a_fraction_of_an_ldu_off_the_lattice_is_refused() {
        let (pieces, kit) = kit_of(16);
        let laid: Vec<LaidTrackPiece> = oval(&pieces, kit, 4)
            .into_iter()
            .map(|piece| LaidTrackPiece {
                frame_ldu: [0.3, 0.0],
                ..piece
            })
            .collect();
        let at = to_studs(&compose_pose16(&laid[0].placement, &pieces[0][0]).position);
        let loops = OuterLoops::new(&pieces, kit, &laid, 0);
        assert_eq!(
            loops.choose((at.x * STUD_LDU) as i32, ((at.z - 8.0) * STUD_LDU) as i32),
            OuterChoice::Refused(OuterRefusal::OffLattice)
        );
    }

    #[test]
    fn hands_that_disagree_on_the_crossover_spacing_refuse_the_outer_loop() {
        let (mut pieces, kit) = kit_of(16);
        let laid = oval(&pieces, kit, 4);
        let branch = pieces[kit.mirror.piece][2];
        pieces[kit.mirror.piece][2] = Pose16::new(
            add(&branch.position, &[0, 0, 0, 0, 16, 0, 0, 0]),
            branch.heading,
        );
        let length = straight_studs(&pieces, kit.straight).unwrap();
        assert_ne!(
            crossover_apart(&pieces, kit, kit.turnout, length),
            crossover_apart(&pieces, kit, kit.mirror, length)
        );
        let at = to_studs(&compose_pose16(&laid[0].placement, &pieces[0][0]).position);
        let loops = OuterLoops::new(&pieces, kit, &laid, 0);
        assert_eq!(
            loops.choose((at.x * STUD_LDU) as i32, ((at.z - 8.0) * STUD_LDU) as i32),
            OuterChoice::Refused(OuterRefusal::NoSpacing)
        );
    }
}
