use std::f64::consts::{FRAC_1_SQRT_2, PI};

use brick_math::trig::{cos, sin};
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{
    add, direction, normalize_heading, rotate, subtract, PlaneStuds, HALF_TURN,
};

use crate::polygon::plane_hypot;
use crate::wide::{Position, WidePose};

const REACH_STUDS: f64 = 96.0;
const AHEAD_TARGETS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JoinTarget {
    pub index: usize,
    pub distance_ldu: f64,
}

fn studs(value: &Position) -> PlaneStuds {
    let [c0, c1, c2, c3, c4, c5, c6, c7] = *value;
    let cos_eighth = cos(PI / 8.0);
    let sin_eighth = sin(PI / 8.0);
    PlaneStuds {
        x: c0 as f64
            + (c1 - c7) as f64 * cos_eighth
            + (c2 - c6) as f64 * FRAC_1_SQRT_2
            + (c3 - c5) as f64 * sin_eighth,
        z: c4 as f64
            + (c3 + c5) as f64 * cos_eighth
            + (c2 + c6) as f64 * FRAC_1_SQRT_2
            + (c1 + c7) as f64 * sin_eighth,
    }
}

fn half_circle(curve: &Position) -> f64 {
    let mut sum = [0; 8];
    for step in 0..HALF_TURN {
        sum = add(&sum, &rotate(curve, step));
    }
    studs(&sum).z.abs()
}

fn beside(start: &WidePose, end: &WidePose, half_circle_studs: f64) -> Option<f64> {
    if normalize_heading(end.heading) != normalize_heading(start.heading) {
        return None;
    }
    let local = rotate(&subtract(&end.position, &start.position), -start.heading);
    let count = local.len();
    let perpendicular = local.iter().enumerate().all(|(power, &coefficient)| {
        coefficient == if power == 0 { 0 } else { local[count - power] }
    });
    if !perpendicular {
        return None;
    }
    let across = studs(&local).z.abs();
    (across >= half_circle_studs && across <= REACH_STUDS).then_some(across * f64::from(STUD_LDU))
}

fn by_distance(a: &JoinTarget, b: &JoinTarget) -> std::cmp::Ordering {
    a.distance_ldu
        .partial_cmp(&b.distance_ldu)
        .unwrap_or(std::cmp::Ordering::Equal)
}

pub fn join_targets(
    ends: &[WidePose],
    curve: &Position,
    selected: Option<usize>,
) -> Option<Vec<Vec<JoinTarget>>> {
    if selected.is_some_and(|from| from >= ends.len()) {
        return None;
    }
    let half = half_circle(curve);
    let planes: Vec<PlaneStuds> = ends.iter().map(|end| studs(&end.position)).collect();
    let range = match selected {
        Some(from) => from..from + 1,
        None => 0..ends.len(),
    };
    Some(
        range
            .map(|from| {
                let start = &ends[from];
                let origin = planes[from];
                let facing = direction(start.heading);
                let mut ahead = Vec::new();
                let mut turns = Vec::new();
                for (index, end) in ends.iter().enumerate() {
                    if index == from {
                        continue;
                    }
                    let dx = planes[index].x - origin.x;
                    let dz = planes[index].z - origin.z;
                    if dx * facing.x + dz * facing.z > 0.0 {
                        let distance_ldu = plane_hypot(dx, dz) * f64::from(STUD_LDU);
                        if distance_ldu <= REACH_STUDS * f64::from(STUD_LDU) {
                            ahead.push(JoinTarget {
                                index,
                                distance_ldu,
                            });
                        }
                    }
                    if let Some(distance_ldu) = beside(start, end, half) {
                        turns.push(JoinTarget {
                            index,
                            distance_ldu,
                        });
                    }
                }
                ahead.sort_by(by_distance);
                ahead.truncate(AHEAD_TARGETS);
                turns.sort_by(by_distance);
                for turn in turns {
                    if !ahead.iter().any(|target| target.index == turn.index) {
                        ahead.push(turn);
                    }
                }
                ahead
            })
            .collect(),
    )
}
