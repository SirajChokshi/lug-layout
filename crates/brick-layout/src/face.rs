use brick_connect::SnapShape;

use crate::axis::Axis;
use crate::ids::ConnectorId;
use crate::shapes::ShapeId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Gender {
    Male,
    Female,
}

impl Gender {
    pub const fn from_code(code: u32) -> Option<Gender> {
        match code {
            0 => Some(Gender::Male),
            1 => Some(Gender::Female),
            _ => None,
        }
    }

    pub const fn code(self) -> u32 {
        self as u32
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Face {
    pub connector: ConnectorId,
    pub gender: Gender,
    pub axis: Axis,
    pub origin: [i32; 3],
    pub shape: ShapeId,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RecordFace {
    pub connector: ConnectorId,
    pub gender: Gender,
    pub axis: Axis,
    pub origin: [i32; 3],
    pub shape: SnapShape,
}
