use brick_connect::SnapShape;
use brick_layout::stud_lattice::{MateClasses, UnknownShape};
use brick_layout::Gender;

pub const UNKNOWN_SHAPE: i32 = -120;
pub const BAD_GENDER: i32 = -121;

fn refused(out: &mut Vec<u32>, code: i32, detail: [u32; 2]) -> i32 {
    out.clear();
    out.extend_from_slice(&detail);
    code
}

pub fn classes_of(
    classes: &mut MateClasses,
    shapes: &[SnapShape],
    faces: impl Iterator<Item = (u32, u32)>,
    out: &mut Vec<u32>,
) -> Result<Vec<u32>, i32> {
    let mut last = None;
    faces
        .map(|face| {
            if let Some((_, class)) = last.filter(|&(seen, _)| seen == face) {
                return Ok(class);
            }
            let (shape, gender) = face;
            let gender =
                Gender::from_code(gender).ok_or_else(|| refused(out, BAD_GENDER, [gender, 0]))?;
            let class = classes.class_of(shapes, shape, gender).map_err(
                |UnknownShape { shape, shapes }| refused(out, UNKNOWN_SHAPE, [shape, shapes]),
            )?;
            last = Some((face, class));
            Ok(class)
        })
        .collect()
}

pub fn partner(classes: &MateClasses, class: u32) -> [u32; 2] {
    classes
        .member(class)
        .map_or([u32::MAX; 2], |(shape, gender)| [shape, gender.code()])
}
