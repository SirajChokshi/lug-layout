use brick_connect::Mate;
use brick_math::units::SIXTEENTHS_PER_LDU;

use crate::shapes::{Snap, Snaps};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub from: i32,
    pub to: i32,
}

pub fn deepest(snaps: &Snaps, male: Snap, hole: Snap) -> i32 {
    let spare = (snaps.length(male) - snaps.length(hole)) * f64::from(SIXTEENTHS_PER_LDU);
    spare.floor() as i32
}

pub fn seats(snaps: &Snaps, male: Snap, hole: Snap) -> Vec<Seat> {
    let deepest = deepest(snaps, male, hole);
    Mate::new(snaps.snap(male), snaps.snap(hole))
        .offsets()
        .ranges()
        .iter()
        .map(|&[from, to]| Seat {
            from: from.max(0),
            to: to.min(deepest),
        })
        .filter(|seat| seat.from <= seat.to)
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Centred {
    pub offset: i32,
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
                off_centre: (2 * offset - reach).abs(),
            };
            if best.is_none_or(|held| {
                (found.off_centre, found.offset) < (held.off_centre, held.offset)
            }) {
                best = Some(found);
            }
        }
    }
    best
}
