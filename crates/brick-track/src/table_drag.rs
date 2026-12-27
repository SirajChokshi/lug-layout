use brick_math::units::STUD_LDU;
use brick_math::zeta16::{add, compose_pose16, to_studs, Pose16, ZERO};

pub struct EndPiece {
    pub placement: Pose16,
    pub connectors: Vec<Pose16>,
    pub frame: [f64; 2],
    pub moving: bool,
}

fn end_at(pose: &Pose16, connector: &Pose16, frame: [f64; 2]) -> [f64; 2] {
    let end = to_studs(&compose_pose16(pose, connector).position);
    [
        end.x * f64::from(STUD_LDU) + frame[0],
        end.z * f64::from(STUD_LDU) + frame[1],
    ]
}

pub fn moved_marks(
    marks: &[[f64; 2]],
    translation: [f64; 2],
    pieces: &[EndPiece],
) -> Option<Vec<u32>> {
    let stud = f64::from(STUD_LDU);
    let steps = translation.map(|by| by / stud);
    if steps
        .iter()
        .any(|step| !step.is_finite() || step.fract() != 0.0)
    {
        return None;
    }
    let mut shift = ZERO;
    shift[0] = steps[0] as i64;
    shift[4] = steps[1] as i64;
    let mut out = Vec::with_capacity(marks.len() * 5);
    for mark in marks {
        let mut landed: Option<[f64; 2]> = None;
        'ends: for piece in pieces {
            for connector in &piece.connectors {
                if end_at(&piece.placement, connector, piece.frame) != *mark {
                    continue;
                }
                if !piece.moving {
                    landed = None;
                    break 'ends;
                }
                let moved = Pose16 {
                    position: add(&piece.placement.position, &shift),
                    heading: piece.placement.heading,
                };
                landed = Some(end_at(&moved, connector, piece.frame));
            }
        }
        match landed {
            Some([x, z]) => {
                out.push(1);
                for value in [x, z] {
                    let bits = value.to_bits();
                    out.extend([bits as u32, (bits >> 32) as u32]);
                }
            }
            None => out.extend([0; 5]),
        }
    }
    Some(out)
}
