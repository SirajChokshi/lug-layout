use std::cell::OnceCell;

use crate::pieces_left::PiecesLeft;
use crate::polygon::{edge_normals, Polygon};
use brick_math::units::STUD_LDU;

pub const HEADINGS: usize = 16;
pub const COEFFICIENTS: usize = 8;

pub struct Frame {
    pub delta: [f64; COEFFICIENTS],
    pub turn: i32,
    pub length_ldu: f64,
    pub boxes: [[f64; 4]; HEADINGS],
    pub entry: Entry,
    outlines: Vec<Vec<f64>>,
    normals: Vec<Vec<f64>>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Entry {
    pub coefficients: [f64; COEFFICIENTS],
    pub heading: i32,
}

impl Default for Entry {
    fn default() -> Self {
        Self {
            coefficients: [0.0; COEFFICIENTS],
            heading: (HEADINGS / 2) as i32,
        }
    }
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
            entry: Entry::default(),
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
    pub pieces_left: OnceCell<PiecesLeft>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub heading: usize,
    pub x_studs: f64,
    pub z_studs: f64,
}

impl KitFrames {
    pub(crate) fn pieces_left(&self) -> &PiecesLeft {
        self.pieces_left
            .get_or_init(|| PiecesLeft::new(&self.frames))
    }

    pub fn placement(
        &self,
        frame: usize,
        heading: i32,
        coefficients: &[f64; COEFFICIENTS],
        origin_x: f64,
        origin_z: f64,
    ) -> Placement {
        let entry = self.frames[frame].entry;
        let placed = normalize_heading(heading + (HEADINGS / 2) as i32 - entry.heading);
        let mut shift = *coefficients;
        add_rotated(&entry.coefficients, placed as i32, &mut shift, -1.0);
        let (x, z) = self.coefficients_ldu(&shift);
        let stud = f64::from(STUD_LDU);
        Placement {
            heading: placed,
            x_studs: (origin_x + x) / stud,
            z_studs: (origin_z + z) / stud,
        }
    }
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
