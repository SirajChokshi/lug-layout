use brick_connect::{SnapShape, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS, ROUND};

const COUNTERBORE_SECTIONS: usize = 3;

pub fn is_pin_hole(shape: &SnapShape) -> bool {
    let count = shape.sections().len();
    if !shape.slides() || count < COUNTERBORE_SECTIONS {
        return false;
    }
    if shape.sections().any(|section| section.code != ROUND) {
        return false;
    }
    let size = |at: usize| shape.sections().nth(at).map_or(0.0, |section| section.size);
    let narrowest = shape
        .sections()
        .skip(1)
        .take(count - 2)
        .map(|section| section.size)
        .fold(f64::INFINITY, f64::min);
    narrowest < size(0) && narrowest < size(count - 1)
}

pub fn turns_round(shape: &SnapShape) -> bool {
    shape.sections().all(|section| {
        matches!(
            section.code,
            ROUND | FLARE_JOINS_PREVIOUS | FLARE_JOINS_NEXT
        )
    })
}
