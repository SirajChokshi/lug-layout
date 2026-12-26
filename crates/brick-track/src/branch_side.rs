use brick_math::zeta16::{conjugate, normalize_heading, rotate, subtract, Pose16, HALF_TURN, ZERO};

pub type Point = [f64; 2];

pub const NO_PARTNER: u32 = u32::MAX;

#[derive(Clone, Copy, Debug)]
pub struct LaidRuns<'a> {
    pub end_start: &'a [u32],
    pub end_partner: &'a [u32],
    pub end_placement: &'a [u32],
    pub straight: &'a [Vec<Pose16>],
}

pub fn on_line(line: &Pose16, other: &Pose16) -> bool {
    let along = rotate(&subtract(&other.position, &line.position), -line.heading);
    let sideways = subtract(&along, &conjugate(&along));
    normalize_heading(line.heading - other.heading) % HALF_TURN == 0 && sideways == ZERO
}

pub fn straight_run(runs: &LaidRuns<'_>, placement: u32) -> Vec<u32> {
    let count = runs.straight.len();
    let Some(line) = runs
        .straight
        .get(placement as usize)
        .and_then(|routes| routes.first())
    else {
        return Vec::new();
    };
    let mut seen = vec![false; count];
    seen[placement as usize] = true;
    let mut found = vec![placement];
    let mut at = 0;
    while at < found.len() {
        let piece = found[at] as usize;
        at += 1;
        let first = runs.end_start[piece] as usize;
        let last = runs.end_start[piece + 1] as usize;
        for end in first..last {
            let partner = runs.end_partner[end];
            if partner == NO_PARTNER {
                continue;
            }
            let next = runs.end_placement[partner as usize] as usize;
            if next >= count || seen[next] {
                continue;
            }
            if runs.straight[next].iter().any(|along| on_line(line, along)) {
                seen[next] = true;
                found.push(next as u32);
            }
        }
    }
    found
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StrokeSide {
    pub side: Point,
    pub travel: Point,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BranchChoice {
    pub line_from: Point,
    pub line_to: Point,
    pub free: Point,
    pub entry: Point,
    pub exit: Point,
    pub cost: f64,
    pub clear: bool,
}

fn lateral(from: Point, to: Point, at: Point) -> f64 {
    (to[0] - from[0]) * (at[1] - from[1]) - (to[1] - from[1]) * (at[0] - from[0])
}

fn side_of(from: Point, to: Point, at: Point) -> i8 {
    let value = lateral(from, to, at);
    if value > 0.0 {
        1
    } else if value < 0.0 {
        -1
    } else {
        0
    }
}

pub fn leaves_toward(choice: &BranchChoice, stroke: &StrokeSide) -> bool {
    let asked = side_of(choice.line_from, choice.line_to, stroke.side);
    asked != 0 && asked == side_of(choice.line_from, choice.line_to, choice.free)
}

fn trails(choice: &BranchChoice, stroke: &StrokeSide) -> bool {
    let dx = choice.exit[0] - choice.entry[0];
    let dz = choice.exit[1] - choice.entry[1];
    stroke.travel[0] * dx + stroke.travel[1] * dz < 0.0
}

pub fn same_side_branches(choices: &[BranchChoice], stroke: &StrokeSide) -> Vec<usize> {
    let mut kept: Vec<usize> = (0..choices.len())
        .filter(|&at| {
            let choice = &choices[at];
            choice.clear && !choice.cost.is_nan() && leaves_toward(choice, stroke)
        })
        .collect();
    brick_math::sort_by(&mut kept, |&a, &b| {
        trails(&choices[a], stroke)
            .cmp(&trails(&choices[b], stroke))
            .then(choices[a].cost.total_cmp(&choices[b].cost))
            .then(a.cmp(&b))
    });
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turnout(along: f64, aside: f64, backward: bool, cost: f64, clear: bool) -> BranchChoice {
        let (entry, exit) = if backward {
            ([along + 640.0, 0.0], [along, aside])
        } else {
            ([along, 0.0], [along + 640.0, aside])
        };
        BranchChoice {
            line_from: [along, 0.0],
            line_to: [along + 640.0, 0.0],
            free: exit,
            entry,
            exit,
            cost,
            clear,
        }
    }

    const TOWARD_SOUTH: StrokeSide = StrokeSide {
        side: [200.0, 80.0],
        travel: [800.0, 300.0],
    };

    #[test]
    fn keeps_only_clear_branches_on_the_stroke_side_forward_ones_first() {
        let choices = [
            turnout(0.0, 160.0, false, 0.0, false),
            turnout(320.0, -160.0, false, 0.0, true),
            turnout(640.0, 160.0, true, 0.0, true),
            turnout(960.0, 160.0, false, 9.0, true),
            turnout(1280.0, 160.0, false, 3.0, true),
        ];
        assert_eq!(same_side_branches(&choices, &TOWARD_SOUTH), vec![4, 3, 2]);
    }

    #[test]
    fn gives_nothing_when_every_branch_on_the_stroke_side_is_blocked() {
        let choices = [
            turnout(0.0, 160.0, false, 0.0, false),
            turnout(320.0, -160.0, false, 1.0, true),
            turnout(640.0, 160.0, true, 2.0, false),
        ];
        assert!(same_side_branches(&choices, &TOWARD_SOUTH).is_empty());
    }

    fn chain(straights: &[Vec<Pose16>]) -> Vec<u32> {
        let ends = 2 * straights.len();
        let end_start: Vec<u32> = (0..=straights.len() as u32).map(|p| 2 * p).collect();
        let end_partner: Vec<u32> = (0..ends as u32)
            .map(|end| match end {
                0 => NO_PARTNER,
                e if e == ends as u32 - 1 => NO_PARTNER,
                e if e % 2 == 1 => e + 1,
                e => e - 1,
            })
            .collect();
        let end_placement: Vec<u32> = (0..ends as u32).map(|end| end / 2).collect();
        straight_run(
            &LaidRuns {
                end_start: &end_start,
                end_partner: &end_partner,
                end_placement: &end_placement,
                straight: straights,
            },
            0,
        )
    }

    #[test]
    fn straight_run_follows_joined_pieces_on_the_same_line_until_the_line_bends() {
        let ahead = |x: i64, heading: i64| {
            let mut position = ZERO;
            position[0] = x;
            vec![Pose16::new(position, heading)]
        };
        let crossing = |x: i64| {
            let mut routes = ahead(x, HALF_TURN / 2);
            routes.extend(ahead(x, 0));
            routes
        };
        assert_eq!(
            chain(&[
                ahead(0, 0),
                ahead(32, HALF_TURN),
                crossing(48),
                ahead(64, 0),
                Vec::new(),
                ahead(80, 0)
            ]),
            vec![0, 1, 2, 3]
        );
        assert_eq!(chain(&[ahead(0, 0), ahead(16, 2), ahead(32, 0)]), vec![0]);
        let beside = |x: i64, z: i64, heading: i64| {
            let mut position = ZERO;
            position[0] = x;
            position[4] = z;
            vec![Pose16::new(position, heading)]
        };
        assert_eq!(
            chain(&[
                ahead(0, 0),
                ahead(16, 0),
                beside(32, 8, 0),
                ahead(48, 0),
                ahead(64, 0)
            ]),
            vec![0, 1]
        );
        assert_eq!(
            chain(&[ahead(0, 0), beside(16, -8, HALF_TURN), ahead(32, 0)]),
            vec![0]
        );
    }

    #[test]
    fn gives_nothing_when_the_stroke_stays_on_the_line() {
        let choices = [turnout(0.0, 160.0, false, 0.0, true)];
        let along = StrokeSide {
            side: [300.0, 0.0],
            travel: [600.0, 0.0],
        };
        assert!(same_side_branches(&choices, &along).is_empty());
    }
}
