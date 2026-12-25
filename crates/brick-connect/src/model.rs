use crate::constants;
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::identifies;

pub const NO_PIECE: u16 = 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Source {
    Shadow,
    Primitive,
    Inferred,
    Patch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Status {
    Verified,
    Unverified,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Gender {
    Male,
    Female,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SectionShape {
    Round,
    Axle,
    Square,
    FlexibleEnd,
    FlexibleStart,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Section {
    pub shape: SectionShape,
    pub radius: f64,
    pub length: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Caps {
    None,
    One,
    Two,
    A,
    B,
}

impl Caps {
    pub fn closed_ends(self, gender: Gender) -> (bool, bool) {
        match (self, gender) {
            (Caps::None, _) => (false, false),
            (Caps::Two, _) => (true, true),
            (Caps::A, _) | (Caps::One, Gender::Male) => (true, false),
            (Caps::B, _) | (Caps::One, Gender::Female) => (false, true),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Scaling {
    Fixed,
    AlongAxis,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bounding {
    Sphere { radius: f64 },
    Cube { size: f64 },
    Box { size: [f64; 3] },
    Cylinder { radius: f64, length: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum GenericMatch {
    Size,
    Group,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Mirror {
    None,
    Cor,
    CorX,
    CorY,
    CorZ,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    Cylinder {
        gender: Gender,
        sections: Vec<Section>,
        caps: Caps,
        center: bool,
        slide: bool,
        scaling: Scaling,
    },
    Clip {
        radius: f64,
        length: f64,
        center: bool,
        slide: bool,
    },
    Finger {
        first: Gender,
        widths: Vec<f64>,
        radius: Option<f64>,
        center: bool,
    },
    Generic {
        gender: Gender,
        bounding: Bounding,
        matching: Option<GenericMatch>,
        free_placement: bool,
        mirror: Mirror,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grid {
    pub counts: [u32; 3],
    pub centered: [bool; 3],
    pub steps: [f64; 3],
}

impl Grid {
    pub fn offsets(&self) -> Vec<Vec3> {
        let along = |axis: usize| -> Vec<f64> {
            let count = self.counts[axis];
            let start = if self.centered[axis] {
                -(f64::from(count) - 1.0) * self.steps[axis] / 2.0
            } else {
                0.0
            };
            (0..count)
                .map(|i| start + f64::from(i) * self.steps[axis] + 0.0)
                .collect()
        };
        let (xs, ys, zs) = (along(0), along(1), along(2));
        let mut out = Vec::with_capacity(xs.len() * ys.len() * zs.len());
        for &x in &xs {
            for &y in &ys {
                for &z in &zs {
                    out.push([x, y, z]);
                }
            }
        }
        out
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Connector {
    pub source: Source,
    pub status: Status,
    pub id: Option<String>,
    pub group: Option<String>,
    pub shape: Shape,
    pub placement: Affine,
    pub grid: Option<Grid>,
    pub pieces: Vec<u16>,
}

impl Connector {
    pub fn piece(&self) -> u16 {
        self.pieces.first().copied().unwrap_or(NO_PIECE)
    }
}

pub fn same_connector(a: &Connector, b: &Connector) -> bool {
    let Connector {
        source,
        status,
        id,
        group,
        shape,
        placement,
        grid,
        pieces: _,
    } = a;
    *source == b.source
        && *status == b.status
        && *id == b.id
        && *group == b.group
        && *shape == b.shape
        && *placement == b.placement
        && *grid == b.grid
}

pub fn joined_pieces(a: &[u16], b: &[u16]) -> Vec<u16> {
    let mut pieces: Vec<u16> = a.iter().chain(b).copied().collect();
    pieces.sort_unstable();
    pieces.dedup();
    pieces
}

pub fn column(m: &Affine, c: usize) -> Vec3 {
    [m.m[c], m.m[4 + c], m.m[8 + c]]
}

const DIRECTION_CODES: [[u8; 2]; 3] = [
    [constants::axis::POS_X, constants::axis::NEG_X],
    [constants::axis::POS_Y, constants::axis::NEG_Y],
    [constants::axis::POS_Z, constants::axis::NEG_Z],
];

pub fn direction_code(axis: Vec3) -> Option<u8> {
    (0..3).find_map(|k| {
        let aligned = (0..3).all(|j| j == k || identifies(axis[j]));
        let sign = axis[k];
        let [positive, negative] = DIRECTION_CODES[k];
        match aligned && identifies(sign.abs() - 1.0) {
            true if sign > 0.0 => Some(positive),
            true => Some(negative),
            false => None,
        }
    })
}

#[cfg(kani)]
mod proofs;
