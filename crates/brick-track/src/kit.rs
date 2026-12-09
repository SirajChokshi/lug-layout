use crate::polygon::{edge_normals, Polygon};
use brick_math::units::STUD_LDU;

pub const HEADINGS: usize = 16;
pub const COEFFICIENTS: usize = 8;

pub struct Frame {
    pub delta: [f64; COEFFICIENTS],
    pub turn: i32,
    pub length_ldu: f64,
    pub boxes: [[f64; 4]; HEADINGS],
    outlines: Vec<Vec<f64>>,
    normals: Vec<Vec<f64>>,
}

impl Frame {
    pub fn new(
        delta: [f64; COEFFICIENTS],
        turn: i32,
        length_ldu: f64,
        boxes: [[f64; 4]; HEADINGS],
        outlines: Vec<Vec<f64>>,
    ) -> Self {
        let normals = outlines
            .iter()
            .map(|outline| {
                let mut normals = Vec::with_capacity(outline.len());
                edge_normals(outline, &mut normals);
                normals
            })
            .collect();
        Self {
            delta,
            turn,
            length_ldu,
            boxes,
            outlines,
            normals,
        }
    }

    pub fn outline(&self, heading: usize) -> Polygon<'_> {
        Polygon {
            points: &self.outlines[heading],
            normals: &self.normals[heading],
        }
    }
}

pub struct KitFrames {
    pub frames: Vec<Frame>,
    pub max_step_ldu: f64,
    pub min_length_ldu: f64,
    pub basis_x: [f64; COEFFICIENTS],
    pub basis_z: [f64; COEFFICIENTS],
}

pub fn normalize_heading(steps: i32) -> usize {
    steps.rem_euclid(HEADINGS as i32) as usize
}

pub fn add_rotated(
    delta: &[f64; COEFFICIENTS],
    steps: i32,
    out: &mut [f64; COEFFICIENTS],
    sign: f64,
) {
    let turns = normalize_heading(steps) as i32;
    for (power, slot) in out.iter_mut().enumerate() {
        let source = power as i32 - turns;
        let value = if source >= 0 {
            delta[source as usize]
        } else if source + COEFFICIENTS as i32 >= 0 {
            -delta[(source + COEFFICIENTS as i32) as usize]
        } else {
            delta[(source + HEADINGS as i32) as usize]
        };
        *slot += sign * value;
    }
}

impl KitFrames {
    pub fn coefficients_ldu(&self, coefficients: &[f64; COEFFICIENTS]) -> (f64, f64) {
        let mut x = 0.0;
        let mut z = 0.0;
        for k in 0..COEFFICIENTS {
            x += coefficients[k] * self.basis_x[k];
            z += coefficients[k] * self.basis_z[k];
        }
        let stud = f64::from(STUD_LDU);
        (x * stud, z * stud)
    }
}
