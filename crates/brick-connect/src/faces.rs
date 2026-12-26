use crate::constants;
use brick_math::affine::Vec3;
use brick_math::identify::sixteenths;

use crate::model::{
    column, direction_code, Bounding, Connector, Gender, GenericMatch, Mirror, SectionShape, Shape,
    Source, Status,
};

pub const CAP_ROOT: u8 = constants::cap::ROOT;
pub const CAP_FAR: u8 = constants::cap::FAR;
pub const CAP_DIRECTED: u8 = 4;
pub const CAP_GROUP_ONLY: u8 = 8;

pub const ROUND: u8 = constants::section::ROUND;
pub const AXLE: u8 = constants::section::AXLE;
pub const SQUARE: u8 = constants::section::SQUARE;
pub const FLARE_JOINS_PREVIOUS: u8 = constants::section::FLARE_JOINS_PREVIOUS;
pub const FLARE_JOINS_NEXT: u8 = constants::section::FLARE_JOINS_NEXT;
pub const MALE_FINGER: u8 = constants::section::MALE_FINGER;
pub const FEMALE_FINGER: u8 = constants::section::FEMALE_FINGER;
pub const SPHERE: u8 = constants::section::SPHERE;
const BALL_AXIS: Vec3 = [1.0, 0.0, 0.0];
pub const BOX: u8 = constants::section::BOX;
pub const REFUSED_BOX_ROLL: f64 = -1.0;
pub const FINGER_RADIUS_UNSTATED: f64 = constants::section_size::FINGER_RADIUS_UNSTATED;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FaceSection {
    pub code: u8,
    pub size: f64,
    pub length: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MatingFace {
    pub source: Source,
    pub status: Status,
    pub group: Option<String>,
    pub gender: Gender,
    pub origin: Vec3,
    pub axis: Vec3,
    pub sixteenths: Option<[i32; 3]>,
    pub direction: Option<u8>,
    pub sections: Vec<FaceSection>,
    pub caps: u8,
    pub slide: bool,
    pub piece: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unreadable {
    Generic,
    ClosedAtBothEnds,
}

fn code(shape: SectionShape) -> u8 {
    match shape {
        SectionShape::Round => ROUND,
        SectionShape::Axle => AXLE,
        SectionShape::Square => SQUARE,
        SectionShape::FlexibleEnd => FLARE_JOINS_PREVIOUS,
        SectionShape::FlexibleStart => FLARE_JOINS_NEXT,
    }
}

fn finger_sections(first: Gender, widths: &[f64], radius: Option<f64>) -> Vec<FaceSection> {
    widths
        .iter()
        .enumerate()
        .map(|(k, &width)| FaceSection {
            code: if (k % 2 == 0) == (first == Gender::Male) {
                MALE_FINGER
            } else {
                FEMALE_FINGER
            },
            size: radius.unwrap_or(FINGER_RADIUS_UNSTATED),
            length: width,
        })
        .collect()
}

fn reversed_section(section: &FaceSection) -> FaceSection {
    let code = match section.code {
        FLARE_JOINS_PREVIOUS => FLARE_JOINS_NEXT,
        FLARE_JOINS_NEXT => FLARE_JOINS_PREVIOUS,
        other => other,
    };
    FaceSection { code, ..*section }
}

fn along(point: Vec3, direction: Vec3, distance: f64) -> Vec3 {
    [0, 1, 2].map(|k| point[k] + direction[k] * distance + 0.0)
}

fn reversed(direction: Vec3) -> Vec3 {
    direction.map(|c| -c + 0.0)
}

struct Cylinder<'a> {
    source: Source,
    status: Status,
    group: &'a Option<String>,
    gender: Gender,
    sections: &'a [FaceSection],
    closed: (bool, bool),
    slide: bool,
    piece: u16,
}

impl Cylinder<'_> {
    fn faces(&self, start: Vec3, direction: Vec3) -> Result<Vec<MatingFace>, Unreadable> {
        let total: f64 = self.sections.iter().map(|s| s.length).sum();
        let far = along(start, direction, total);
        let in_order = self.sections.to_vec();
        let backwards: Vec<FaceSection> =
            self.sections.iter().rev().map(reversed_section).collect();
        let face = |origin, axis, sections, caps| MatingFace {
            source: self.source,
            status: self.status,
            group: self.group.clone(),
            gender: self.gender,
            origin,
            axis,
            sixteenths: on_grid(origin),
            direction: direction_code(axis),
            sections,
            caps,
            slide: self.slide,
            piece: self.piece,
        };
        let (start_closed, far_closed) = self.closed;
        Ok(match self.gender {
            Gender::Male if far_closed && !start_closed => {
                vec![face(far, reversed(direction), backwards, CAP_ROOT)]
            }
            Gender::Male if !start_closed && !far_closed => vec![
                face(start, direction, in_order, 0),
                face(far, reversed(direction), backwards, 0),
            ],
            Gender::Male => {
                let caps = if far_closed {
                    CAP_ROOT | CAP_FAR
                } else {
                    CAP_ROOT
                };
                vec![face(start, direction, in_order, caps)]
            }
            Gender::Female if start_closed && far_closed => {
                return Err(Unreadable::ClosedAtBothEnds)
            }
            Gender::Female => {
                let mut out = Vec::new();
                if !start_closed {
                    let caps = if far_closed { CAP_FAR } else { 0 };
                    out.push(face(start, reversed(direction), in_order, caps));
                }
                if !far_closed {
                    let caps = if start_closed { CAP_FAR } else { 0 };
                    out.push(face(far, direction, backwards, caps));
                }
                out
            }
        })
    }
}

fn on_grid(origin: Vec3) -> Option<[i32; 3]> {
    let steps = |value: f64| sixteenths(value).and_then(|steps| i32::try_from(steps).ok());
    Some([steps(origin[0])?, steps(origin[1])?, steps(origin[2])?])
}

fn determinant(connector: &Connector) -> f64 {
    let x = column(&connector.placement, 0);
    let y = column(&connector.placement, 1);
    let z = column(&connector.placement, 2);
    x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0])
        + x[2] * (y[0] * z[1] - y[1] * z[0])
}

const BOX_DIMENSIONS: usize = 3;

fn box_extent(size: f64) -> Result<FaceSection, Unreadable> {
    if !(size.is_finite() && size >= 0.0) {
        return Err(Unreadable::Generic);
    }
    Ok(FaceSection {
        code: BOX,
        size: size + 0.0,
        length: 0.0,
    })
}

fn box_faces(
    connector: &Connector,
    gender: Gender,
    size: [f64; BOX_DIMENSIONS],
    matching: Option<GenericMatch>,
    mirror: Mirror,
) -> Result<Vec<MatingFace>, Unreadable> {
    let mut frame = connector.placement;
    let det = determinant(connector);
    if det == 0.0 {
        return Err(Unreadable::Generic);
    }
    if det < 0.0 {
        match mirror {
            Mirror::CorZ => {
                for row in 0..3 {
                    frame.m[row * 4 + 2] = -frame.m[row * 4 + 2] + 0.0;
                }
            }
            Mirror::None | Mirror::Cor | Mirror::CorX | Mirror::CorY => {
                return Err(Unreadable::Generic)
            }
        }
    }
    let roll = direction_code(column(&frame, 0)).ok_or(Unreadable::Generic)?;
    let mirrored_ok = if mirror == Mirror::CorZ {
        BOX_COR_Z
    } else {
        0.0
    };
    let mut sections = vec![FaceSection {
        code: BOX,
        size: f64::from(roll) + mirrored_ok,
        length: 0.0,
    }];
    let extents = size
        .map(box_extent)
        .into_iter()
        .collect::<Result<Vec<_>, _>>()?;
    if matching != Some(GenericMatch::Group) {
        sections.extend(extents);
    }
    let direction = column(&frame, 1);
    let axis = match gender {
        Gender::Male => reversed(direction),
        Gender::Female => direction,
    };
    Ok(connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets())
        .into_iter()
        .map(|offset| frame.apply(offset))
        .map(|origin| MatingFace {
            source: connector.source,
            status: connector.status,
            group: connector.group.clone(),
            gender,
            origin,
            axis,
            sixteenths: on_grid(origin),
            direction: direction_code(axis),
            sections: sections.clone(),
            caps: 0,
            slide: false,
            piece: connector.piece(),
        })
        .collect())
}

pub const BOX_COR_Z: f64 = 8.0;

pub fn box_roll_code(size: f64) -> Option<u8> {
    let roll = if size >= BOX_COR_Z {
        size - BOX_COR_Z
    } else {
        size
    };
    (roll.fract() == 0.0 && (0.0..6.0).contains(&roll)).then_some(roll as u8)
}

pub fn box_roll(sections: impl IntoIterator<Item = FaceSection>) -> Option<u8> {
    sections
        .into_iter()
        .find(|section| section.code == BOX)
        .and_then(|section| box_roll_code(section.size))
}

pub fn box_mirrors(sections: impl IntoIterator<Item = FaceSection>) -> bool {
    sections
        .into_iter()
        .find(|section| section.code == BOX)
        .is_some_and(|section| section.size >= BOX_COR_Z)
}

pub fn turned_box_roll(roll: u8, rotation: [i32; 9]) -> Option<u8> {
    turned_box_roll_through(roll, rotation, false)
}

pub fn turned_box_roll_through(roll: u8, rotation: [i32; 9], mirrors: bool) -> Option<u8> {
    let [a, b, c, d, e, f, g, h, i] = rotation;
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    if det == 0 || (det < 0 && !mirrors) {
        return None;
    }
    if roll >= 2 * BOX_DIMENSIONS as u8 {
        return None;
    }
    let mut local = [0; BOX_DIMENSIONS];
    local[usize::from(roll >> 1)] = if roll & 1 == 0 { 1 } else { -1 };
    let turned = [0, 1, 2].map(|row| {
        f64::from(
            (0..BOX_DIMENSIONS)
                .map(|column| rotation[row * BOX_DIMENSIONS + column] * local[column])
                .sum::<i32>(),
        )
    });
    direction_code(turned)
}

pub fn turned_box_sections(sections: &[FaceSection], rotation: [i32; 9]) -> Vec<FaceSection> {
    let mut turned = sections.to_vec();
    if let Some(section) = turned.first_mut().filter(|s| s.code == BOX) {
        let mirrors = section.size >= BOX_COR_Z;
        let flag = if mirrors { BOX_COR_Z } else { 0.0 };
        section.size = box_roll_code(section.size)
            .and_then(|roll| turned_box_roll_through(roll, rotation, mirrors))
            .map_or(REFUSED_BOX_ROLL, |roll| f64::from(roll) + flag);
    }
    turned
}

pub fn turn_box_roll(face: &mut MatingFace, rotation: [i32; 9]) {
    face.sections = turned_box_sections(&face.sections, rotation);
}

pub const IDENTITY_TURN: [i32; 9] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

pub fn lattice_rotation(m: [f64; 9]) -> Option<[i32; 9]> {
    let mut rotation = [0; 9];
    for (slot, value) in rotation.iter_mut().zip(m) {
        let rounded = value.round();
        if rounded.abs() > 1.0 || !brick_math::identify::identifies(value - rounded) {
            return None;
        }
        *slot = rounded as i32;
    }
    Some(rotation)
}

fn contact_faces(connector: &Connector, gender: Gender, radius: f64) -> Vec<MatingFace> {
    let direction = column(&connector.placement, 1);
    let axis = match gender {
        Gender::Male => direction,
        Gender::Female => reversed(direction),
    };
    connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets())
        .into_iter()
        .map(|offset| connector.placement.apply(offset))
        .map(|origin| MatingFace {
            source: connector.source,
            status: connector.status,
            group: connector.group.clone(),
            gender,
            origin,
            axis,
            sixteenths: on_grid(origin),
            direction: direction_code(axis),
            sections: vec![FaceSection {
                code: ROUND,
                size: radius,
                length: 0.0,
            }],
            caps: 0,
            slide: false,
            piece: connector.piece(),
        })
        .collect()
}

pub fn ball_direction(sections: &[FaceSection], caps: u8, gender: Gender) -> Option<u8> {
    (matches!(sections, [only] if only.code == SPHERE) && caps & CAP_DIRECTED == 0).then_some(
        match gender {
            Gender::Male => 0,
            Gender::Female => 1,
        },
    )
}

pub fn is_ball(connector: &Connector) -> bool {
    matches!(
        connector.shape,
        Shape::Generic {
            bounding: Bounding::Sphere { .. },
            matching: None | Some(GenericMatch::Size),
            free_placement,
            ..
        } if free_placement || connector.group.is_none()
    )
}

pub fn is_directed_sphere(connector: &Connector) -> bool {
    matches!(
        connector.shape,
        Shape::Generic {
            bounding: Bounding::Sphere { .. },
            free_placement: false,
            ..
        } if connector.group.is_some()
    )
}

fn directed_axis(connector: &Connector, gender: Gender) -> Vec3 {
    let up = column(&connector.placement, 1);
    let length = (up[0] * up[0] + up[1] * up[1] + up[2] * up[2]).sqrt();
    let unit = if length > 0.0 {
        up.map(|c| c / length + 0.0)
    } else {
        BALL_AXIS
    };
    match gender {
        Gender::Male => unit,
        Gender::Female => reversed(unit),
    }
}

fn sphere_faces(connector: &Connector, gender: Gender, radius: f64) -> Vec<MatingFace> {
    let directed = is_directed_sphere(connector);
    let group_only = matches!(
        connector.shape,
        Shape::Generic {
            matching: Some(GenericMatch::Group),
            ..
        }
    );
    let axis = if directed {
        directed_axis(connector, gender)
    } else {
        BALL_AXIS
    };
    let caps =
        if directed { CAP_DIRECTED } else { 0 } | if group_only { CAP_GROUP_ONLY } else { 0 };
    connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets())
        .into_iter()
        .map(|offset| connector.placement.apply(offset))
        .map(|origin| MatingFace {
            source: connector.source,
            status: connector.status,
            group: connector.group.clone(),
            gender,
            origin,
            axis,
            sixteenths: on_grid(origin),
            direction: direction_code(axis),
            sections: vec![FaceSection {
                code: SPHERE,
                size: radius,
                length: 0.0,
            }],
            caps,
            slide: false,
            piece: connector.piece(),
        })
        .collect()
}

pub fn mating_faces(connector: &Connector) -> Result<Vec<MatingFace>, Unreadable> {
    let (genders, sections, closed, center, slide) = match &connector.shape {
        Shape::Cylinder {
            gender,
            sections,
            caps,
            center,
            slide,
            ..
        } => (
            vec![*gender],
            sections
                .iter()
                .map(|s| FaceSection {
                    code: code(s.shape),
                    size: s.radius,
                    length: s.length,
                })
                .collect::<Vec<_>>(),
            caps.closed_ends(*gender),
            *center,
            *slide,
        ),
        Shape::Clip {
            radius,
            length,
            center,
            slide,
        } => (
            vec![Gender::Female],
            vec![FaceSection {
                code: ROUND,
                size: *radius,
                length: *length,
            }],
            (false, false),
            *center,
            *slide,
        ),
        Shape::Finger {
            first,
            widths,
            radius,
            center,
        } => (
            vec![Gender::Male, Gender::Female],
            finger_sections(*first, widths, *radius),
            (false, false),
            *center,
            false,
        ),
        Shape::Generic {
            gender,
            bounding: Bounding::Cylinder { radius, length },
            matching: Some(GenericMatch::Group),
            free_placement: false,
            ..
        } if connector.group.is_some() && *length == 0.0 => {
            return Ok(contact_faces(connector, *gender, *radius))
        }
        Shape::Generic {
            gender,
            bounding: Bounding::Sphere { radius },
            ..
        } if (is_ball(connector) || is_directed_sphere(connector)) && *radius > 0.0 => {
            return Ok(sphere_faces(connector, *gender, *radius))
        }
        Shape::Generic {
            gender,
            bounding: Bounding::Box { size },
            matching: matching @ (None | Some(GenericMatch::Group)),
            free_placement: false,
            mirror,
        } if connector.group.is_some() => {
            return box_faces(connector, *gender, *size, *matching, *mirror)
        }
        Shape::Generic { .. } => return Err(Unreadable::Generic),
    };
    let cylinders: Vec<Cylinder> = genders
        .into_iter()
        .map(|gender| Cylinder {
            source: connector.source,
            status: connector.status,
            group: &connector.group,
            gender,
            sections: &sections,
            closed,
            slide,
            piece: connector.piece(),
        })
        .collect();
    let total: f64 = sections.iter().map(|s| s.length).sum();
    let direction = column(&connector.placement, 1);
    let offsets = connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets());
    let mut out = Vec::new();
    for offset in offsets {
        let anchor = connector.placement.apply(offset);
        let start = if center {
            along(anchor, direction, -total / 2.0)
        } else {
            anchor
        };
        for cylinder in &cylinders {
            out.extend(cylinder.faces(start, direction)?);
        }
    }
    Ok(out)
}
