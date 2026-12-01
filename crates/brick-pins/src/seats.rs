use brick_compile::connect::{ShapeId, ShapeSet};
use brick_compile::identify::SIXTEENTHS_PER_LDU;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub from: i32,
    pub to: i32,
    pub grips: bool,
}

pub fn seats(shapes: &ShapeSet, male: ShapeId, hole: ShapeId) -> Vec<Seat> {
    let spare = (shapes.length(male) - shapes.length(hole)) * f64::from(SIXTEENTHS_PER_LDU);
    let deepest = spare.floor() as i32;
    let mate = shapes.mate(male, hole);
    let mut seats: Vec<Seat> = Vec::new();
    for &[from, to] in mate.offsets().ranges() {
        for offset in from.max(0)..=to.min(deepest) {
            let grips = mate.squeezes_at(i64::from(offset));
            match seats.last_mut() {
                Some(last) if last.to + 1 == offset && last.grips == grips => last.to = offset,
                _ => seats.push(Seat {
                    from: offset,
                    to: offset,
                    grips,
                }),
            }
        }
    }
    seats
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Centred {
    pub offset: i32,
    pub grips: bool,
    pub off_centre: i32,
}

pub fn centred_seat(near: &[Seat], far: &[Seat], reach: i32) -> Option<Centred> {
    let mut best: Option<Centred> = None;
    for n in near {
        for f in far {
            let low = n.from.max(reach - f.to);
            let high = n.to.min(reach - f.from);
            if low > high {
                continue;
            }
            let offset = reach.div_euclid(2).clamp(low, high);
            let found = Centred {
                offset,
                grips: n.grips && f.grips,
                off_centre: (2 * offset - reach).abs(),
            };
            let better = best.is_none_or(|held| {
                (!found.grips, found.off_centre, found.offset)
                    < (!held.grips, held.off_centre, held.offset)
            });
            if better {
                best = Some(found);
            }
        }
    }
    best
}
