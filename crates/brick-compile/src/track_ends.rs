use std::f64::consts::PI;

use crate::end_faces::FaceEnd;
use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::trig::{cos, sin};
use brick_math::units;
use brick_math::zeta16::{encode, find_representation, js_round, step_radians, ORDER};

pub const LDU_PER_STUD: f64 = units::STUD_LDU as f64;
pub const HALF_STEPS_PER_TURN: f64 = 32.0;

#[derive(Clone, Debug)]
pub struct FieldSearch {
    pub best_residual_ldu: f64,
    pub solution_count: u64,
}

#[derive(Clone, Debug)]
pub struct RelativeEnd {
    pub marker: String,
    pub x_studs: f64,
    pub z_studs: f64,
    pub heading_steps: f64,
    pub heading_residual_degrees: f64,
    pub tolerance_ldu: f64,
    pub field_search: Option<FieldSearch>,
    pub field_certified: bool,
    pub coefficients: Option<Vec<String>>,
    pub field_coefficients: Option<brick_math::zeta16::Zeta16>,
}

pub fn part_frame_heading_grid() -> f64 {
    step_radians() / 2.0
}

pub fn normalize_angle(angle: f64) -> f64 {
    let turn = 2.0 * PI;
    ((angle % turn) + turn) % turn
}

pub fn entry_inward_angle(outward: f64) -> f64 {
    let grid = part_frame_heading_grid();
    let half_steps = js_round((outward + PI) / grid);
    (((half_steps % HALF_STEPS_PER_TURN) + HALF_STEPS_PER_TURN) % HALF_STEPS_PER_TURN) * grid
}

#[derive(Clone, Debug)]
pub struct EndPose {
    pub provenance: String,
    pub x: f64,
    pub z: f64,
    pub outward: f64,
    pub tolerance_ldu: f64,
}

impl From<&FaceEnd> for EndPose {
    fn from(end: &FaceEnd) -> EndPose {
        EndPose {
            provenance: end.provenance.clone(),
            x: end.x,
            z: end.z,
            outward: end.outward,
            tolerance_ldu: end.tolerance_ldu,
        }
    }
}

pub fn relative_to_entry(ends: &[EndPose]) -> Vec<RelativeEnd> {
    let Some(entry) = ends.first() else {
        return Vec::new();
    };
    let inward = entry_inward_angle(entry.outward);
    let cosine = cos(-inward);
    let sine = sin(-inward);
    let step = step_radians();
    ends.iter()
        .map(|end| {
            let dx = end.x - entry.x;
            let dz = end.z - entry.z;
            let x_studs = (dx * cosine - dz * sine) / LDU_PER_STUD;
            let z_studs = (dx * sine + dz * cosine) / LDU_PER_STUD;
            let steps = normalize_angle(end.outward - inward) / step;
            let rounded = js_round(steps);
            let heading_steps = rounded % (ORDER as f64);
            let tolerance_ldu = end.tolerance_ldu.max(entry.tolerance_ldu);
            let field = find_representation(x_studs, z_studs, tolerance_ldu / LDU_PER_STUD);
            let certified = field.as_ref().is_some_and(|field| {
                field.solution_count == 1 && field.residual * LDU_PER_STUD <= IDENTIFY_ACCEPTED_LDU
            });
            RelativeEnd {
                marker: end.provenance.clone(),
                x_studs,
                z_studs,
                heading_steps,
                heading_residual_degrees: ((steps - rounded) * step * 180.0) / PI,
                tolerance_ldu,
                field_search: field.as_ref().map(|field| FieldSearch {
                    best_residual_ldu: field.residual * LDU_PER_STUD,
                    solution_count: field.solution_count,
                }),
                field_certified: certified,
                coefficients: if certified {
                    field.as_ref().map(|field| encode(&field.coefficients))
                } else {
                    None
                },
                field_coefficients: field.as_ref().map(|field| field.coefficients),
            }
        })
        .collect()
}
