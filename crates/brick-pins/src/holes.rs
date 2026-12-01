use brick_compile::connect::ROUND;
use brick_layout::Shape;

const COUNTERBORE_SECTIONS: usize = 3;

pub fn is_pin_hole(shape: &Shape) -> bool {
    let sections = &shape.sections;
    if !shape.slide || sections.len() < COUNTERBORE_SECTIONS {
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
