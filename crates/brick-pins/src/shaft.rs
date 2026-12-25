use brick_layout::{Axis, ConnectorId, Gender};
use brick_math::units::SIXTEENTHS_PER_LDU;

use crate::shapes::{Snap, Snaps};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PinFace {
    pub connector: ConnectorId,
    pub gender: Gender,
    pub axis: Axis,
    pub origin: [i32; 3],
    pub snap: Snap,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShaftPair {
    pub into: usize,
    pub across: usize,
    pub lambda: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shaft {
    pub pairs: Vec<ShaftPair>,
    pub extent: i32,
}

pub fn across(axis: Axis, at: [i32; 3]) -> [i32; 2] {
    let d = axis.dimension();
    [at[(d + 1) % 3], at[(d + 2) % 3]]
}

pub fn reach(snaps: &Snaps, snap: Snap) -> i32 {
    (snaps.length(snap) * f64::from(SIXTEENTHS_PER_LDU)).round() as i32
}

pub fn shaft(faces: &[PinFace], snaps: &Snaps) -> Option<Shaft> {
    let first = faces.first()?;
    let d = first.axis.dimension();
    let line = across(first.axis, first.origin);
    let mut low = i32::MAX;
    let mut high = i32::MIN;
    for face in faces {
        if face.axis.dimension() != d || across(face.axis, face.origin) != line {
            return None;
        }
        let at = face.origin[d];
        let outward = if face.gender == Gender::Male { 1 } else { -1 };
        let end = at + reach(snaps, face.snap) * face.axis.sign() * outward;
        low = low.min(at.min(end));
        high = high.max(at.max(end));
    }
    let mut pairs = Vec::new();
    for (a, first) in faces.iter().enumerate() {
        for (b, second) in faces.iter().enumerate() {
            if first.gender == Gender::Male
                && second.gender == Gender::Male
                && second.axis == first.axis.opposite()
            {
                pairs.push(ShaftPair {
                    into: a,
                    across: b,
                    lambda: (second.origin[d] - first.origin[d]) * first.axis.sign(),
                });
            }
        }
    }
    (!pairs.is_empty()).then_some(Shaft {
        pairs,
        extent: high - low,
    })
}
