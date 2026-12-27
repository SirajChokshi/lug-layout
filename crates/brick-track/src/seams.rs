use std::cell::{Cell, RefCell};

use brick_math::zeta16::{attach_pose16, connector_pose, Pose16};
use rustc_hash::FxHashMap;

use crate::plan_track::{
    laid_piece_findings, Axis, Edge, LaidPiece, Outline, PlanRegion, Rect, CROSSES_SEAM,
    ON_STUD_GRID,
};

const BOUNDS_MARGIN_LDU: f64 = 1.0;

pub struct SeamLine {
    pub along_x: bool,
    pub line: f64,
    pub from: f64,
    pub to: f64,
}

fn bounds_of(outline: &Outline, pose: &Pose16) -> Rect {
    let origin = brick_math::zeta16::to_studs(&pose.position);
    let stud = f64::from(brick_math::units::STUD_LDU);
    let unit = outline.units_per_ldu as f64;
    let reach = outline
        .points
        .iter()
        .map(|[x, z]| (x.abs() + z.abs()) as f64 / unit)
        .fold(0.0, f64::max);
    let (x, z) = (origin.x * stud, origin.z * stud);
    Rect {
        min_x: x - reach - BOUNDS_MARGIN_LDU,
        min_z: z - reach - BOUNDS_MARGIN_LDU,
        max_x: x + reach + BOUNDS_MARGIN_LDU,
        max_z: z + reach + BOUNDS_MARGIN_LDU,
    }
}

fn region_of(seams: &[SeamLine]) -> PlanRegion {
    let everywhere = Rect {
        min_x: -1.0e12,
        min_z: -1.0e12,
        max_x: 1.0e12,
        max_z: 1.0e12,
    };
    PlanRegion {
        room: everywhere,
        walls: Vec::new(),
        tables: vec![everywhere],
        obstacles: Vec::new(),
        seams: seams
            .iter()
            .map(|seam| Edge {
                along: if seam.along_x { Axis::X } else { Axis::Z },
                line: seam.line,
                from: seam.from,
                to: seam.to,
            })
            .collect(),
        overhang_ldu: 0.0,
        reach: None,
    }
}

pub struct SeamFrame {
    pub entry: Pose16,
    pub exit: Pose16,
    pub outline: Outline,
}

type VerdictKey = (usize, [i64; 8], i64);

pub struct SeamKit {
    pub frames: Vec<SeamFrame>,
    verdicts: RefCell<FxHashMap<VerdictKey, bool>>,
    judged: Cell<u64>,
}

impl SeamKit {
    pub fn new(frames: Vec<SeamFrame>) -> SeamKit {
        SeamKit {
            frames,
            verdicts: RefCell::new(FxHashMap::default()),
            judged: Cell::new(0),
        }
    }

    pub fn clear(&self, frame: usize, travel: &Pose16, seams: &[SeamLine], scene: u64) -> bool {
        if self.judged.get() != scene {
            self.verdicts.borrow_mut().clear();
            self.judged.set(scene);
        }
        let key = (frame, travel.position, travel.heading);
        if let Some(&known) = self.verdicts.borrow().get(&key) {
            return known;
        }
        let verdict = frame_clear(&self.frames[frame], travel, seams);
        self.verdicts.borrow_mut().insert(key, verdict);
        verdict
    }
}

pub fn placement_of(frame: &SeamFrame, travel: &Pose16) -> Pose16 {
    attach_pose16(&frame.entry, travel)
}

pub fn exit_of(frame: &SeamFrame, travel: &Pose16) -> Pose16 {
    connector_pose(&placement_of(frame, travel), &frame.exit)
}

pub fn frame_clear(frame: &SeamFrame, travel: &Pose16, seams: &[SeamLine]) -> bool {
    if seams.is_empty() {
        return true;
    }
    let pose = placement_of(frame, travel);
    let piece = LaidPiece {
        outline: 0,
        pose,
        offset_ldu: ON_STUD_GRID,
        bounds: bounds_of(&frame.outline, &pose),
    };
    laid_piece_findings(&region_of(seams), &frame.outline, &piece) & CROSSES_SEAM == 0
}

pub fn scene_key(seams: &[SeamLine]) -> u64 {
    seams.iter().fold(0xcbf2_9ce4_8422_2325_u64, |hash, seam| {
        [
            u64::from(seam.along_x),
            seam.line.to_bits(),
            seam.from.to_bits(),
            seam.to.to_bits(),
        ]
        .iter()
        .fold(hash, |h, &v| (h ^ v).wrapping_mul(0x0100_0000_01b3))
    })
}

pub fn run_clear(kit: &SeamKit, start: Pose16, run: &[u8], seams: &[SeamLine]) -> usize {
    let mut travel = start;
    for (i, &frame) in run.iter().enumerate() {
        let piece = &kit.frames[usize::from(frame)];
        if !kit.clear(usize::from(frame), &travel, seams, scene_key(seams)) {
            return i;
        }
        travel = exit_of(piece, &travel);
    }
    run.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_track::OutlineEdge;
    use brick_math::zeta16::ZERO;

    const UNITS: i64 = 1_000_000;

    fn pose(x: i64, z: i64, heading: i64) -> Pose16 {
        let mut position = ZERO;
        position[0] = x;
        position[4] = z;
        Pose16::new(position, heading)
    }

    fn outline(min_x: i64, min_z: i64, max_x: i64, max_z: i64, ends: Vec<Pose16>) -> Outline {
        Outline {
            units_per_ldu: UNITS,
            points: vec![
                [min_x * UNITS, min_z * UNITS],
                [max_x * UNITS, min_z * UNITS],
                [max_x * UNITS, max_z * UNITS],
                [min_x * UNITS, max_z * UNITS],
            ],
            edges: (0..4)
                .map(|k| OutlineEdge {
                    from: k,
                    to: (k + 1) % 4,
                    weight: 1,
                })
                .collect(),
            ends,
        }
    }

    fn kit() -> SeamKit {
        let straight_entry = pose(-8, 0, 8);
        let straight_exit = pose(8, 0, 0);
        let straight = SeamFrame {
            entry: straight_entry,
            exit: straight_exit,
            outline: outline(-160, -80, 160, 80, vec![straight_entry, straight_exit]),
        };
        let mut curve_exit = ZERO;
        curve_exit[1] = 16;
        let curve_entry = pose(0, 0, 8);
        let curve_out = Pose16::new(curve_exit, 1);
        let curve = SeamFrame {
            entry: curve_entry,
            exit: curve_out,
            outline: outline(0, -80, 340, 200, vec![curve_entry, curve_out]),
        };
        SeamKit::new(vec![straight, curve])
    }

    fn seam(line: f64) -> SeamLine {
        SeamLine {
            along_x: false,
            line,
            from: -2000.0,
            to: 2000.0,
        }
    }

    #[test]
    fn a_run_whose_joint_falls_on_the_seam_is_kept() {
        let kit = kit();
        assert_eq!(
            run_clear(&kit, pose(0, 0, 0), &[0, 0, 0], &[seam(320.0)]),
            3
        );
    }

    #[test]
    fn a_run_stops_short_of_a_seam_no_piece_lands_on() {
        let kit = kit();
        assert_eq!(
            run_clear(&kit, pose(0, 0, 0), &[0, 0, 0], &[seam(500.0)]),
            1
        );
    }

    #[test]
    fn a_curve_that_would_cross_is_refused_where_a_straight_is_clear() {
        let kit = kit();
        let seams = [seam(320.0)];
        assert_eq!(run_clear(&kit, pose(0, 0, 0), &[1], &seams), 0);
        assert_eq!(run_clear(&kit, pose(0, 0, 0), &[0], &seams), 1);
    }
}
