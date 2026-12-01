use brick_compile::connect::{ShapeId, ShapeSet, ROUND};

const COUNTERBORE_SECTIONS: usize = 3;

pub fn is_pin_hole(shapes: &ShapeSet, shape: ShapeId) -> bool {
    let sections = shapes.sections(shape);
    if !shapes.slides(shape) || sections.len() < COUNTERBORE_SECTIONS {
        return false;
    }
    if sections.iter().any(|section| section.code != ROUND) {
        return false;
    }
    let narrowest = sections[1..sections.len() - 1]
        .iter()
        .map(|section| section.size)
        .fold(f64::INFINITY, f64::min);
    narrowest < sections[0].size && narrowest < sections[sections.len() - 1].size
}
