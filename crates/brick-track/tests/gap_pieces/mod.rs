use std::f64::consts::TAU;

use brick_math::trig::{cos, sin};

pub const STUD: f64 = 20.0;
pub const TOUCHING: f64 = 1e-6;
const HALF_WIDTH: f64 = 80.0;
pub const STRAIGHT: f64 = 320.0;
const RADIUS: f64 = 800.0;

pub type Lattice = [i64; 8];
pub type Outline = Vec<[f64; 2]>;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct At {
    pub position: Lattice,
    pub heading: i64,
}

#[derive(Clone, Copy)]
pub struct Move {
    pub exit: At,
    pub entry: At,
    pub length: f64,
}

pub const OFF: Lattice = [0; 8];
const CURVED: Lattice = [0, 0, 0, 0, 40, -40, 0, 0];
const BEHIND: At = At {
    position: OFF,
    heading: 8,
};
pub const MOVES: [Move; 3] = [
    Move {
        exit: At {
            position: [16, 0, 0, 0, 0, 0, 0, 0],
            heading: 0,
        },
        entry: BEHIND,
        length: STRAIGHT,
    },
    Move {
        exit: At {
            position: CURVED,
            heading: 1,
        },
        entry: BEHIND,
        length: RADIUS * TAU / 16.0,
    },
    Move {
        exit: At {
            position: [0, 0, 0, 40, -40, 0, 0, 0],
            heading: 15,
        },
        entry: At {
            position: CURVED,
            heading: 1,
        },
        length: RADIUS * TAU / 16.0,
    },
];

pub fn sin_cos(turns: f64) -> (f64, f64) {
    (sin(TAU * turns), cos(TAU * turns))
}

pub fn plane(position: &Lattice) -> [f64; 2] {
    let mut at = [0.0; 2];
    for (power, &c) in position.iter().enumerate() {
        let (sin, cos) = sin_cos(power as f64 / 16.0);
        at = [at[0] + c as f64 * cos * STUD, at[1] + c as f64 * sin * STUD];
    }
    at
}

pub fn turned(position: &Lattice, heading: i64) -> Lattice {
    let mut out = OFF;
    for (power, &c) in position.iter().enumerate() {
        let to = (power + heading.rem_euclid(16) as usize) % 16;
        out[to % 8] += if to < 8 { c } else { -c };
    }
    out
}

pub fn placed(from: At, local: At) -> At {
    let moved = turned(&local.position, from.heading);
    At {
        position: std::array::from_fn(|k| from.position[k] + moved[k]),
        heading: (from.heading + local.heading).rem_euclid(16),
    }
}

pub fn inverse(at: At) -> At {
    At {
        position: turned(&at.position, 8 - at.heading),
        heading: (-at.heading).rem_euclid(16),
    }
}

pub fn after(at: At, step: usize) -> At {
    placed(at, MOVES[step].exit)
}

pub fn before(at: At, step: usize) -> At {
    placed(at, inverse(MOVES[step].exit))
}

pub fn laid_at(at: At, step: usize) -> At {
    placed(placed(at, BEHIND), inverse(MOVES[step].entry))
}

fn part_outline(step: usize) -> Outline {
    if step == 0 {
        let [half, end] = [HALF_WIDTH, STRAIGHT];
        return vec![[0.0, -half], [end, -half], [end, half], [0.0, half]];
    }
    let on_arc = |radius: f64, turns: f64| {
        let (sin, cos) = sin_cos(turns);
        [radius * sin, RADIUS - radius * cos]
    };
    let outer = (0..=4).map(|k| on_arc(RADIUS + HALF_WIDTH, f64::from(k) / 64.0));
    let inner = [1.0 / 16.0, 0.0].map(|turns| on_arc(RADIUS - HALF_WIDTH, turns));
    outer.chain(inner).collect()
}

fn moved(outline: &Outline, at: At) -> Outline {
    let (sin, cos) = sin_cos(at.heading as f64 / 16.0);
    let [dx, dz] = plane(&at.position);
    let turn = |[x, z]: &[f64; 2]| [cos * x - sin * z + dx, sin * x + cos * z + dz];
    outline.iter().map(turn).collect()
}

pub fn laid(at: At, step: usize) -> Outline {
    moved(&part_outline(step), laid_at(at, step))
}

pub fn shared(a: &Outline, b: &Outline) -> Outline {
    let mut kept = a.clone();
    for (i, &[ax, az]) in b.iter().enumerate() {
        let [bx, bz] = b[(i + 1) % b.len()];
        let side = |[x, z]: [f64; 2]| (bx - ax) * (z - az) - (bz - az) * (x - ax);
        let mut next = Vec::new();
        for (j, &p) in kept.iter().enumerate() {
            let q = kept[(j + 1) % kept.len()];
            let (here, there) = (side(p), side(q));
            if here >= 0.0 {
                next.push(p);
            }
            if (here >= 0.0) != (there >= 0.0) {
                let t = here / (here - there);
                next.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
            }
        }
        kept = next;
    }
    kept
}

pub fn area(outline: &Outline) -> f64 {
    let around = outline.iter().zip(outline.iter().cycle().skip(1));
    around.map(|(a, b)| a[0] * b[1] - b[0] * a[1]).sum::<f64>() / 2.0
}

pub fn meet(a: &Outline, b: &Outline) -> bool {
    let apart = |axis: usize| {
        let low = |o: &Outline| o.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
        let high = |o: &Outline| o.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
        high(a) <= low(b) || high(b) <= low(a)
    };
    !apart(0) && !apart(1) && area(&shared(a, b)) > TOUCHING
}
