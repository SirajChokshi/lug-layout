use brick_connect::{
    FaceSection, Gender, Mate, MatingFace, SnapShape, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS, ROUND,
};
use brick_ldraw::model::ModelInstance;
use brick_math::affine::Affine;
use brick_math::identify::sixteenths;
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::vec3::{direction_sign, direction_unit, lattice_direction, rotate};

use crate::coaxial::across;
use crate::pose::{identified_pose, inverse};

const UPWARD: u8 = 2;
const LATTICE_AXES: usize = 3;

#[derive(Clone, Debug, PartialEq)]
pub struct PartFace {
    pub gender: Gender,
    pub origin: [i32; 3],
    pub direction: u8,
    pub caps: u8,
    pub slide: bool,
    pub group: Option<String>,
    pub sections: Vec<FaceSection>,
    pub piece: u16,
}

impl PartFace {
    pub fn of(face: &MatingFace) -> Option<PartFace> {
        Some(PartFace {
            gender: face.gender,
            origin: face.sixteenths?,
            direction: face.direction?,
            caps: face.caps,
            slide: face.slide,
            group: face.group.clone().filter(|token| !token.is_empty()),
            sections: face.sections.clone(),
            piece: face.piece,
        })
    }

    pub fn shape(&self) -> Option<SnapShape> {
        SnapShape::new(self.caps, self.slide, self.group.as_deref(), &self.sections).ok()
    }

    pub fn touches_only(&self) -> bool {
        !self.sections.is_empty() && self.sections.iter().all(|section| section.length == 0.0)
    }

    pub fn spins_freely(&self) -> bool {
        !self.sections.is_empty()
            && self.sections.iter().all(|section| {
                matches!(
                    section.code,
                    ROUND | FLARE_JOINS_PREVIOUS | FLARE_JOINS_NEXT
                )
            })
    }
}

#[derive(Clone, Copy)]
pub struct FaceLine<'f> {
    pub part: usize,
    pub axis: usize,
    pub upward: bool,
    pub at: [f64; 2],
    pub span: [f64; 2],
    pub face: &'f PartFace,
}

pub struct Poses<'a> {
    pub instances: &'a [ModelInstance],
    pub inverses: Vec<Option<Affine>>,
}

impl Poses<'_> {
    pub fn new(instances: &[ModelInstance]) -> Poses<'_> {
        Poses {
            instances,
            inverses: instances
                .iter()
                .map(|placed| inverse(&placed.matrix))
                .collect(),
        }
    }

    pub fn seen_from(&self, frame: usize, other: usize) -> Option<Affine> {
        let inverse = self.inverses[frame]?;
        Some(identified_pose(inverse.then(&self.instances[other].matrix)))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct SeenFace {
    origin: [i64; 3],
    direction: u8,
}

impl SeenFace {
    pub fn own(face: &PartFace) -> SeenFace {
        SeenFace {
            origin: face.origin.map(i64::from),
            direction: face.direction,
        }
    }

    pub fn seen(pose: &Affine, face: &PartFace) -> Option<SeenFace> {
        let origin = pose.apply(
            face.origin
                .map(|steps| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU)),
        );
        Some(SeenFace {
            origin: [
                sixteenths(origin[0])?,
                sixteenths(origin[1])?,
                sixteenths(origin[2])?,
            ],
            direction: lattice_direction(rotate(pose, direction_unit(face.direction)?))?,
        })
    }

    pub fn line(self) -> (u8, [i64; 2]) {
        let axis = self.direction / 2;
        let [p, q] = across(usize::from(axis));
        (axis, [self.origin[p], self.origin[q]])
    }
}

pub fn mates(male: &PartFace, root: SeenFace, female: &PartFace, mouth: SeenFace) -> bool {
    if root.line() != mouth.line() || root.direction == mouth.direction {
        return false;
    }
    let axis = usize::from(root.direction / 2);
    let offset =
        (mouth.origin[axis] - root.origin[axis]) * i64::from(direction_sign(root.direction));
    let (Some(male_shape), Some(female_shape)) = (male.shape(), female.shape()) else {
        return false;
    };
    i32::try_from(offset).is_ok_and(|offset| {
        Mate::new(&male_shape, &female_shape)
            .offsets()
            .contains(offset)
    })
}

pub fn parts_join(
    a: &ModelInstance,
    a_faces: &[PartFace],
    b: &ModelInstance,
    b_faces: &[PartFace],
) -> bool {
    let Some(inverse_a) = inverse(&a.matrix) else {
        return false;
    };
    let pose = identified_pose(inverse_a.then(&b.matrix));
    a_faces.iter().any(|x| {
        let own = SeenFace::own(x);
        b_faces.iter().any(|y| {
            SeenFace::seen(&pose, y).is_some_and(|other| match (x.gender, y.gender) {
                (Gender::Male, Gender::Female) => mates(x, own, y, other),
                (Gender::Female, Gender::Male) => mates(y, other, x, own),
                _ => false,
            })
        })
    })
}

pub fn face_reach(face: &PartFace) -> f64 {
    face.sections.iter().map(|section| section.length).sum()
}

pub fn face_lines<'f>(
    instances: &[ModelInstance],
    part: usize,
    placed: &[PlacedFace<'f>],
) -> Vec<FaceLine<'f>> {
    let ldu = |steps: i32| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU);
    let mut lines = Vec::new();
    for placed_face in placed {
        let face = placed_face.face;
        let direction = placed_face.direction.unwrap_or(face.direction);
        let axis = usize::from(direction / 2);
        let origin = instances[part].matrix.apply(face.origin.map(ldu));
        let length: f64 = face.sections.iter().map(|section| section.length).sum();
        let outward = f64::from(direction_sign(direction)) * length;
        let end = origin[axis]
            + if face.gender == Gender::Male {
                outward
            } else {
                -outward
            };
        let [p, q] = across(axis);
        lines.push(FaceLine {
            part,
            axis: placed_face.direction.map_or(LATTICE_AXES, |_| axis),
            upward: placed_face.direction == Some(UPWARD),
            at: [origin[p], origin[q]],
            span: [origin[axis].min(end), origin[axis].max(end)],
            face,
        });
    }
    lines
}

pub fn engages_seen(pose: Option<&Affine>, a: &FaceLine, b: &FaceLine) -> bool {
    let Some(other) = pose.and_then(|pose| SeenFace::seen(pose, b.face)) else {
        return false;
    };
    let own = SeenFace::own(a.face);
    match (a.face.gender, b.face.gender) {
        (Gender::Male, Gender::Female) => mates(a.face, own, b.face, other),
        (Gender::Female, Gender::Male) => mates(b.face, other, a.face, own),
        _ => false,
    }
}

pub fn engages(poses: &Poses, a: &FaceLine, b: &FaceLine) -> bool {
    engages_seen(poses.seen_from(a.part, b.part).as_ref(), a, b)
}

pub fn on_one_spinning_line(poses: &Poses, engaged: &[(&FaceLine, &FaceLine)]) -> bool {
    let Some(&(first, _)) = engaged.first() else {
        return false;
    };
    let line_of = |face: &FaceLine| {
        poses
            .seen_from(first.part, face.part)
            .and_then(|pose| SeenFace::seen(&pose, face.face))
            .map(SeenFace::line)
    };
    let Some(line) = line_of(first) else {
        return false;
    };
    engaged
        .iter()
        .all(|&(a, b)| line_of(a) == Some(line) && (a.face.spins_freely() || b.face.spins_freely()))
}

pub fn rigidly_joined(poses: &Poses, a: &[FaceLine], b: &[FaceLine]) -> bool {
    let (Some(first), Some(other)) = (a.first(), b.first()) else {
        return false;
    };
    let pose = poses.seen_from(first.part, other.part);
    let engaged: Vec<(&FaceLine, &FaceLine)> = a
        .iter()
        .flat_map(|line| b.iter().map(move |other| (line, other)))
        .filter(|(line, other)| engages_seen(pose.as_ref(), line, other))
        .collect();
    !engaged.is_empty() && !on_one_spinning_line(poses, &engaged)
}

pub struct PlacedFace<'f> {
    pub face: &'f PartFace,
    pub direction: Option<u8>,
}

impl PlacedFace<'_> {
    pub fn pivots(&self) -> bool {
        self.direction == Some(UPWARD) && self.face.spins_freely()
    }
}

pub fn placed_faces<'f>(placed: &ModelInstance, faces: &'f [PartFace]) -> Vec<PlacedFace<'f>> {
    faces
        .iter()
        .map(|face| PlacedFace {
            face,
            direction: direction_unit(face.direction)
                .and_then(|unit| lattice_direction(rotate(&placed.matrix, unit))),
        })
        .collect()
}
