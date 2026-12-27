use brick_math::zeta16::{
    attach_pose16, compose_pose16, inverse_pose16, normalize_heading, Pose16, HALF_TURN, ORDER,
    ZERO,
};

const MIN_SIDINGS: usize = 2;
const MAX_SIDINGS: usize = 6;
const MAX_RUNG_MOVES: usize = 4;
const STUB_STRAIGHTS: i64 = 2;
const QUARTER_TURN: usize = (ORDER / 4) as usize;
const ALONG: usize = 0;
const ASIDE: usize = QUARTER_TURN;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PieceMove {
    pub piece: usize,
    pub from: usize,
    pub to: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Turnout {
    pub piece: usize,
    pub points: usize,
    pub straight: usize,
    pub branch: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LaidPiece {
    pub piece: usize,
    pub placement: Pose16,
}

pub(crate) struct Laying<'a> {
    pub(crate) pieces: &'a [Vec<Pose16>],
    pub(crate) laid: Vec<LaidPiece>,
}

impl Laying<'_> {
    pub(crate) fn end(&self, piece: usize, connector: usize) -> Option<&Pose16> {
        self.pieces.get(piece)?.get(connector)
    }

    pub(crate) fn lay(&mut self, from: &Pose16, step: PieceMove) -> Option<Pose16> {
        let placement = attach_pose16(self.end(step.piece, step.from)?, from);
        let exit = compose_pose16(&placement, self.end(step.piece, step.to)?);
        self.laid.push(LaidPiece {
            piece: step.piece,
            placement,
        });
        Some(exit)
    }

    pub(crate) fn lay_all(&mut self, from: &Pose16, steps: &[PieceMove]) -> Option<Pose16> {
        steps
            .iter()
            .try_fold(*from, |end, &step| self.lay(&end, step))
    }

    fn switch_through(&mut self, from: &Pose16, turnout: Turnout) -> Option<(Pose16, Pose16)> {
        let through = self.lay(
            from,
            PieceMove {
                piece: turnout.piece,
                from: turnout.points,
                to: turnout.straight,
            },
        )?;
        let placement = self.laid.last()?.placement;
        let branch = compose_pose16(&placement, self.end(turnout.piece, turnout.branch)?);
        Some((through, branch))
    }
}

pub(crate) fn signed_turn(steps: i64) -> i64 {
    let turn = normalize_heading(steps);
    if turn > HALF_TURN {
        turn - ORDER
    } else {
        turn
    }
}

pub(crate) fn along_line(main: &Pose16, pose: &Pose16) -> Option<(i64, i64)> {
    let local = compose_pose16(&inverse_pose16(main), pose);
    let lattice = local.heading == 0
        && local
            .position
            .iter()
            .enumerate()
            .all(|(power, &c)| power % QUARTER_TURN == 0 || c == 0);
    lattice.then(|| (local.position[ALONG], local.position[ASIDE]))
}

fn rung(
    pieces: &[Vec<Pose16>],
    moves: &[PieceMove],
    main: &Pose16,
    branch: &Pose16,
) -> Option<Vec<PieceMove>> {
    let side = signed_turn(branch.heading - main.heading).signum();
    if side == 0 || moves.is_empty() {
        return None;
    }
    for length in 1..=MAX_RUNG_MOVES {
        let mut choice = vec![0; length];
        loop {
            let steps: Vec<PieceMove> = choice.iter().map(|&k| moves[k]).collect();
            let mut laying = Laying {
                pieces,
                laid: Vec::new(),
            };
            let landed = laying
                .lay_all(branch, &steps)
                .and_then(|end| along_line(main, &end));
            if let Some((along, aside)) = landed {
                if along > 0 && aside.signum() == side {
                    return Some(steps);
                }
            }
            let Some(digit) = choice.iter().rposition(|&k| k + 1 < moves.len()) else {
                break;
            };
            choice[digit] += 1;
            choice[digit + 1..].fill(0);
        }
    }
    None
}

pub fn yard_ladder(
    pieces: &[Vec<Pose16>],
    turnout: Turnout,
    straight: PieceMove,
    moves: &[PieceMove],
    sidings: usize,
) -> Option<Vec<LaidPiece>> {
    if !(MIN_SIDINGS..=MAX_SIDINGS).contains(&sidings) {
        return None;
    }
    let mut laying = Laying {
        pieces,
        laid: Vec::new(),
    };
    let (main_exit, first_branch) = laying.switch_through(&Pose16::IDENTITY, turnout)?;
    let main = Pose16::new(ZERO, main_exit.heading);
    let rung = rung(pieces, moves, &main, &first_branch)?;
    let mut line = laying.lay_all(&first_branch, &rung)?;
    let mut stubs = Vec::with_capacity(sidings);
    for _ in 1..sidings {
        let (through, branch) = laying.switch_through(&line, turnout)?;
        stubs.push(through);
        line = laying.lay_all(&branch, &rung)?;
    }
    stubs.push(line);
    let mut probe = Laying {
        pieces,
        laid: Vec::new(),
    };
    let (straight_along, _) = along_line(&main, &probe.lay(&main, straight)?)?;
    let (last_along, _) = along_line(&main, &line)?;
    if straight_along <= 0 {
        return None;
    }
    let buffer = last_along + STUB_STRAIGHTS * straight_along;
    for stub in stubs {
        let (along, _) = along_line(&main, &stub)?;
        let reach = buffer - along;
        if reach % straight_along != 0 {
            return None;
        }
        let count = reach / straight_along;
        laying.lay_all(&stub, &vec![straight; usize::try_from(count).ok()?])?;
    }
    Some(laying.laid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::poses_join16;

    fn pose(position: [i64; 8], heading: i64) -> Pose16 {
        Pose16::new(position, heading)
    }

    fn nine_volt() -> (Vec<Vec<Pose16>>, Turnout, PieceMove, Vec<PieceMove>) {
        let straight = vec![pose([0; 8], 8), pose([16, 0, 0, 0, 0, 0, 0, 0], 0)];
        let curve = vec![pose([0; 8], 8), pose([0, 0, 0, 0, 40, -40, 0, 0], 1)];
        let switch = vec![
            pose([0; 8], 8),
            pose([32, 0, 0, 0, 0, 0, 0, 0], 0),
            pose([48, 0, 0, 0, -24, 40, 0, 0], 1),
        ];
        let moves = vec![
            PieceMove {
                piece: 0,
                from: 0,
                to: 1,
            },
            PieceMove {
                piece: 1,
                from: 0,
                to: 1,
            },
            PieceMove {
                piece: 1,
                from: 1,
                to: 0,
            },
        ];
        let turnout = Turnout {
            piece: 2,
            points: 0,
            straight: 1,
            branch: 2,
        };
        (vec![straight, curve, switch], turnout, moves[0], moves)
    }

    fn open_ends(pieces: &[Vec<Pose16>], laid: &[LaidPiece]) -> Vec<Pose16> {
        let ends: Vec<Pose16> = laid
            .iter()
            .flat_map(|l| {
                pieces[l.piece]
                    .iter()
                    .map(move |end| compose_pose16(&l.placement, end))
            })
            .collect();
        ends.iter()
            .filter(|a| !ends.iter().any(|b| poses_join16(a, b)))
            .copied()
            .collect()
    }

    #[test]
    fn every_siding_of_a_ladder_joins_exactly_and_ends_parallel_on_the_lattice_in_line_with_the_others(
    ) {
        let (pieces, turnout, straight, moves) = nine_volt();
        for sidings in MIN_SIDINGS..=MAX_SIDINGS {
            let laid = yard_ladder(&pieces, turnout, straight, &moves, sidings).unwrap();
            let open = open_ends(&pieces, &laid);
            let main = Pose16::IDENTITY;
            let switches = laid.iter().filter(|l| l.piece == turnout.piece).count();
            assert_eq!(switches, sidings);
            assert_eq!(open.len(), 2 + sidings);
            let mut buffers: Vec<(i64, i64)> = open
                .iter()
                .filter(|end| end.heading == 0)
                .map(|end| along_line(&main, end).unwrap())
                .filter(|&(_, aside)| aside != 0)
                .collect();
            buffers.sort_unstable();
            assert_eq!(buffers.len(), sidings);
            assert!(buffers.iter().all(|&(along, _)| along == buffers[0].0));
            let asides: Vec<i64> = buffers.iter().map(|&(_, aside)| aside).collect();
            let spacing = asides[0];
            assert!(spacing != 0);
            assert!(asides
                .iter()
                .enumerate()
                .all(|(k, &aside)| aside == spacing * (k as i64 + 1)));
        }
    }

    #[test]
    fn the_other_hand_fans_its_sidings_out_on_the_other_side() {
        let (mut pieces, turnout, straight, moves) = nine_volt();
        pieces[2][2] = pose([48, 0, 0, -40, 24, 0, 0, 0], 15);
        let right = yard_ladder(&nine_volt().0, turnout, straight, &moves, 3).unwrap();
        let left = yard_ladder(&pieces, turnout, straight, &moves, 3).unwrap();
        let aside = |pieces: &[Vec<Pose16>], laid: &[LaidPiece]| {
            open_ends(pieces, laid)
                .iter()
                .filter_map(|end| along_line(&Pose16::IDENTITY, end))
                .map(|(_, aside)| aside)
                .sum::<i64>()
        };
        assert!(aside(&nine_volt().0, &right) > 0);
        assert_eq!(aside(&pieces, &left), -aside(&nine_volt().0, &right));
    }

    #[test]
    fn refuses_a_ladder_of_one_siding_too_many_or_with_no_move_that_brings_a_branch_back_parallel()
    {
        let (pieces, turnout, straight, moves) = nine_volt();
        assert!(yard_ladder(&pieces, turnout, straight, &moves, MIN_SIDINGS - 1).is_none());
        assert!(yard_ladder(&pieces, turnout, straight, &moves, MAX_SIDINGS + 1).is_none());
        assert!(yard_ladder(&pieces, turnout, straight, &moves[..1], 3).is_none());
    }

    #[test]
    fn refuses_a_ladder_whose_sidings_cannot_end_in_line_with_whole_straights() {
        let (mut pieces, turnout, straight, moves) = nine_volt();
        pieces[0][1] = pose([20, 0, 0, 0, 0, 0, 0, 0], 0);
        assert!(yard_ladder(&pieces, turnout, straight, &moves, 3).is_none());
    }
}
