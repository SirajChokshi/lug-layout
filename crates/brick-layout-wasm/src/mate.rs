use brick_layout::connector_words::decode;
use brick_layout::stud_lattice::{MateClasses, UnknownShape};
use brick_layout::Gender;

pub const UNKNOWN_SHAPE: i32 = -120;
pub const SHAPE_OUT_OF_ORDER: i32 = -121;
pub const SHAPE_WORDS_REFUSED: i32 = -122;
pub const BAD_GENDER: i32 = -123;

fn refused(out: &mut Vec<u32>, code: i32, detail: [u32; 2]) -> i32 {
    out.clear();
    out.extend_from_slice(&detail);
    code
}

pub fn add_shapes(classes: &mut MateClasses, first: u32, words: &[u32], out: &mut Vec<u32>) -> i32 {
    let next = classes.shapes() as u32;
    if first != next {
        return refused(out, SHAPE_OUT_OF_ORDER, [next, first]);
    }
    let record = match decode(words) {
        Ok(record) => record,
        Err(error) => return refused(out, SHAPE_WORDS_REFUSED, [error.code(), 0]),
    };
    for face in record {
        classes.add_shape(face.shape);
    }
    classes.shapes() as i32
}

pub fn classes_of(
    classes: &mut MateClasses,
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
            let class =
                classes
                    .class_of(shape, gender)
                    .map_err(|UnknownShape { shape, shapes }| {
                        refused(out, UNKNOWN_SHAPE, [shape, shapes])
                    })?;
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
