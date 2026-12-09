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

pub fn gender(word: u32, out: &mut Vec<u32>) -> Result<Gender, i32> {
    Gender::from_code(word).ok_or_else(|| refused(out, BAD_GENDER, [word, 0]))
}

pub fn unknown_shape(out: &mut Vec<u32>, UnknownShape { shape, shapes }: UnknownShape) -> i32 {
    refused(out, UNKNOWN_SHAPE, [shape, shapes])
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
            let (shape, word) = face;
            let gender = gender(word, out)?;
            let class = classes
                .class_of(shapes, shape, gender)
                .map_err(|unknown| unknown_shape(out, unknown))?;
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
