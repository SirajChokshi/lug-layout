use crate::clearance::{Clearance, ClearanceError, Placed, NO_OBSTACLE};
use crate::kit::{add_rotated, normalize_heading, KitFrames, COEFFICIENTS};

pub const DESCENT_STRAIGHT: usize = 0;
pub const DESCENT_LEFT: usize = 1;
pub const DESCENT_RIGHT: usize = 2;
pub const DESCENT_CANDIDATES: usize = 3;
const TABLE_PLATES: i32 = 0;
const NEIGHBOUR: usize = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DescentStart {
    pub plates: i32,
    pub rise_per_piece: i32,
    pub heading: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DescentCandidate {
    pub frame: usize,
    pub loops_at: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DescentPlan {
    pub y_plates: Vec<i32>,
    pub rises: Vec<i32>,
    pub candidates: [DescentCandidate; DESCENT_CANDIDATES],
    pub chosen: usize,
}

pub fn descent_count(plates: i32, rise_per_piece: i32) -> usize {
    if plates <= TABLE_PLATES || rise_per_piece <= 0 {
        return 0;
    }
    ((plates - TABLE_PLATES) as usize).div_ceil(rise_per_piece as usize)
}

fn descent_heights(start: DescentStart) -> (Vec<i32>, Vec<i32>) {
    let count = descent_count(start.plates, start.rise_per_piece);
    let mut y_plates = Vec::with_capacity(count);
    let mut rises = Vec::with_capacity(count);
    let mut height = start.plates;
    for _ in 0..count {
        let rise = -start.rise_per_piece.min(height - TABLE_PLATES);
        y_plates.push(height);
        rises.push(rise);
        height += rise;
    }
    (y_plates, rises)
}

fn loops_at(
    kit: &KitFrames,
    frame: usize,
    start: DescentStart,
    count: usize,
) -> Result<Option<usize>, ClearanceError> {
    let piece = &kit.frames[frame];
    let mut own = Clearance::default();
    let mut coefficients = [0.0; COEFFICIENTS];
    let mut heading = start.heading;
    for at in 0..count {
        let (x, z) = kit.coefficients_ldu(&coefficients);
        let placed = Placed {
            outline: piece.outline(heading),
            bounds: &piece.boxes[heading],
            x,
            z,
        };
        let neighbour: [i32; 1] = [at as i32 - NEIGHBOUR as i32];
        if own.blocker_except(placed, &[], &neighbour)? != NO_OBSTACLE {
            return Ok(Some(at));
        }
        let outline: Vec<f64> = piece
            .outline(heading)
            .points
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&[px, pz]| [px + x, pz + z])
            .collect();
        own.add(&outline)?;
        add_rotated(&piece.delta, heading as i32, &mut coefficients, 1.0);
        heading = normalize_heading(heading as i32 + piece.turn);
    }
    Ok(None)
}

pub fn plan_descent(
    kit: &KitFrames,
    start: DescentStart,
    blocked: Option<&[bool]>,
) -> Result<Option<DescentPlan>, DescentError> {
    if kit.frames.len() < DESCENT_CANDIDATES {
        return Err(DescentError::KitIncomplete);
    }
    if start.plates <= TABLE_PLATES {
        return Ok(None);
    }
    let (y_plates, rises) = descent_heights(start);
    let count = y_plates.len();
    if blocked.is_some_and(|flags| flags.len() != DESCENT_CANDIDATES * count) {
        return Err(DescentError::BadObstacles);
    }
    let mut candidates = [DescentCandidate {
        frame: DESCENT_STRAIGHT,
        loops_at: None,
    }; DESCENT_CANDIDATES];
    for (frame, candidate) in candidates.iter_mut().enumerate() {
        *candidate = DescentCandidate {
            frame,
            loops_at: loops_at(kit, frame, start, count)?,
        };
    }
    let clear = |c: usize| {
        candidates[c].loops_at.is_none()
            && blocked.is_none_or(|flags| !flags[c * count..(c + 1) * count].iter().any(|&b| b))
    };
    let chosen = (0..DESCENT_CANDIDATES)
        .find(|&c| clear(c))
        .unwrap_or(DESCENT_STRAIGHT);
    Ok(Some(DescentPlan {
        y_plates,
        rises,
        candidates,
        chosen,
    }))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DescentError {
    KitIncomplete,
    BadObstacles,
    Clearance(ClearanceError),
}

impl From<ClearanceError> for DescentError {
    fn from(error: ClearanceError) -> Self {
        DescentError::Clearance(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::Frame;
    use crate::polygon::{outline_box, HEADING_RADIANS};

    const STEP_STUDS: f64 = 16.0;
    const HALF_WIDTH: f64 = 40.0;

    fn frame(turn: i32) -> Frame {
        let mut delta = [0.0; COEFFICIENTS];
        let half = libm::cos(f64::from(turn) * HEADING_RADIANS / 2.0);
        let chord = STEP_STUDS * half;
        let direction = f64::from(turn) * HEADING_RADIANS / 2.0;
        let dx = chord * libm::cos(direction);
        let dz = chord * libm::sin(direction);
        delta[0] = dx;
        delta[4] = dz;
        let mut boxes = [[0.0; 4]; crate::kit::HEADINGS];
        let mut outlines = Vec::new();
        for (heading, bounds) in boxes.iter_mut().enumerate() {
            let angle = heading as f64 * HEADING_RADIANS;
            let (c, s) = (libm::cos(angle), libm::sin(angle));
            let ex = (dx * c - dz * s) * 20.0;
            let ez = (dx * s + dz * c) * 20.0;
            let length = libm::hypot(ex, ez);
            let (nx, nz) = (-ez / length * HALF_WIDTH, ex / length * HALF_WIDTH);
            let outline = vec![nx, nz, ex + nx, ez + nz, ex - nx, ez - nz, -nx, -nz];
            *bounds = outline_box(&outline);
            outlines.push(outline);
        }
        Frame::new(delta, turn, STEP_STUDS * 20.0, boxes, outlines)
    }

    fn kit() -> KitFrames {
        let mut basis_x = [0.0; COEFFICIENTS];
        let mut basis_z = [0.0; COEFFICIENTS];
        for k in 0..COEFFICIENTS {
            basis_x[k] = libm::cos(k as f64 * HEADING_RADIANS);
            basis_z[k] = libm::sin(k as f64 * HEADING_RADIANS);
        }
        KitFrames {
            frames: vec![frame(0), frame(1), frame(-1)],
            max_step_ldu: 320.0,
            min_length_ldu: 320.0,
            basis_x,
            basis_z,
            pieces_left: Default::default(),
        }
    }

    fn start(plates: i32, rise_per_piece: i32) -> DescentStart {
        DescentStart {
            plates,
            rise_per_piece,
            heading: 0,
        }
    }

    #[test]
    fn an_odd_height_comes_down_with_a_shorter_last_step() {
        let plan = plan_descent(&kit(), start(7, 2), None).unwrap().unwrap();
        assert_eq!(plan.y_plates, vec![7, 5, 3, 1]);
        assert_eq!(plan.rises, vec![-2, -2, -2, -1]);
        assert_eq!(plan.chosen, DESCENT_STRAIGHT);
        assert!(plan.candidates.iter().all(|c| c.loops_at.is_none()));
    }

    #[test]
    fn a_curved_descent_that_comes_back_round_onto_itself_is_refused() {
        let short = plan_descent(&kit(), start(6, 1), None).unwrap().unwrap();
        assert!(short.candidates.iter().all(|c| c.loops_at.is_none()));

        let tall = plan_descent(&kit(), start(17, 1), None).unwrap().unwrap();
        assert_eq!(tall.candidates[DESCENT_STRAIGHT].loops_at, None);
        assert!(tall.candidates[DESCENT_LEFT].loops_at.is_some());
        assert!(tall.candidates[DESCENT_RIGHT].loops_at.is_some());

        let count = tall.y_plates.len();
        let mut walled = vec![false; DESCENT_CANDIDATES * count];
        walled[2] = true;
        let chosen = plan_descent(&kit(), start(17, 1), Some(&walled))
            .unwrap()
            .unwrap();
        assert_eq!(chosen.chosen, DESCENT_STRAIGHT);

        let short_count = short.y_plates.len();
        let mut short_walled = vec![false; DESCENT_CANDIDATES * short_count];
        short_walled[2] = true;
        let turned = plan_descent(&kit(), start(6, 1), Some(&short_walled))
            .unwrap()
            .unwrap();
        assert_eq!(turned.chosen, DESCENT_LEFT);
    }

    #[test]
    fn a_descent_is_offered_only_from_above_the_table() {
        assert_eq!(plan_descent(&kit(), start(0, 1), None).unwrap(), None);
    }
}
