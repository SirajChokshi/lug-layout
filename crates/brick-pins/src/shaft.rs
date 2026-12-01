use brick_compile::connect::{Gender, ShapeSet};
use brick_compile::identify::SIXTEENTHS_PER_LDU;
use brick_layout::{along, Axis, PartFace};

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
    pub faces: i32,
}

fn sign(axis: Axis) -> i32 {
    along(axis, axis.unit())
}

fn perpendicular(axis: Axis, at: (i32, i32, i32)) -> [i32; 2] {
    match axis.code() >> 1 {
        0 => [at.1, at.2],
        1 => [at.2, at.0],
        _ => [at.0, at.1],
    }
}

fn reach(face: &PartFace, shapes: &ShapeSet) -> i32 {
    let sixteenths = (shapes.length(face.shape) * f64::from(SIXTEENTHS_PER_LDU)).round() as i32;
    let outward = if face.gender == Gender::Male { 1 } else { -1 };
    sixteenths * sign(face.axis) * outward
}

pub fn shaft(faces: &[PartFace], shapes: &ShapeSet) -> Option<Shaft> {
    let first = faces.first()?;
    let dimension = first.axis.code() >> 1;
    let line = perpendicular(first.axis, first.origin);
    let mut low = i32::MAX;
    let mut high = i32::MIN;
    for face in faces {
        if face.axis.code() >> 1 != dimension || perpendicular(face.axis, face.origin) != line {
            return None;
        }
        let at = along(face.axis, face.origin);
        let end = at + reach(face, shapes);
        low = low.min(at.min(end));
        high = high.max(at.max(end));
    }
    let mut pairs = Vec::new();
    for (a, first) in faces.iter().enumerate() {
        for (b, second) in faces.iter().enumerate() {
            let opposed = second.axis == first.axis.opposite();
            if first.gender == Gender::Male && second.gender == Gender::Male && opposed {
                pairs.push(ShaftPair {
                    into: a,
                    across: b,
                    lambda: (along(second.axis, second.origin) - along(first.axis, first.origin))
                        * sign(first.axis),
                });
            }
        }
    }
    (!pairs.is_empty()).then_some(Shaft {
        pairs,
        extent: high - low,
        faces: i32::try_from(faces.len()).unwrap_or(i32::MAX),
    })
}
