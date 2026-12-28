use rustc_hash::FxHashMap;

use crate::kit::{add_rotated, normalize_heading, Frame, COEFFICIENTS, HEADINGS};

const MOST_PIECES: u8 = 12;

type Coefficients = [f64; COEFFICIENTS];
type Offset = [i16; COEFFICIENTS];

pub struct PiecesLeft {
    by_heading: [FxHashMap<Offset, u8>; HEADINGS],
    most: u8,
}

fn offset_of(coefficients: &Coefficients) -> Option<Offset> {
    let mut offset = [0; COEFFICIENTS];
    for (slot, &c) in offset.iter_mut().zip(coefficients) {
        *slot = i16::try_from(c as i64).ok()?;
    }
    Some(offset)
}

impl PiecesLeft {
    pub(crate) fn new(frames: &[Frame]) -> Self {
        let mut by_heading: [FxHashMap<Offset, u8>; HEADINGS] = Default::default();
        by_heading[0].insert([0; COEFFICIENTS], 0);
        let mut reached: Vec<(Coefficients, usize)> = vec![([0.0; COEFFICIENTS], 0)];
        for pieces in 1..=MOST_PIECES {
            let mut next = Vec::new();
            for &(end, end_heading) in &reached {
                for frame in frames {
                    let heading = normalize_heading(end_heading as i32 - frame.turn);
                    let mut coefficients = end;
                    add_rotated(&frame.delta, heading as i32, &mut coefficients, -1.0);
                    let Some(offset) = offset_of(&coefficients) else {
                        return Self {
                            by_heading,
                            most: pieces - 1,
                        };
                    };
                    by_heading[heading].entry(offset).or_insert_with(|| {
                        if pieces < MOST_PIECES {
                            next.push((coefficients, heading));
                        }
                        pieces
                    });
                }
            }
            reached = next;
        }
        Self {
            by_heading,
            most: MOST_PIECES,
        }
    }

    pub(crate) fn most(&self) -> u32 {
        self.most.into()
    }

    pub(crate) fn between(
        &self,
        (from, from_heading): (&Coefficients, usize),
        (to, to_heading): (&Coefficients, usize),
    ) -> Option<u32> {
        let ahead = std::array::from_fn(|k| from[k] - to[k]);
        let mut turned = [0.0; COEFFICIENTS];
        add_rotated(&ahead, -(to_heading as i32), &mut turned, 1.0);
        let heading = normalize_heading(from_heading as i32 - to_heading as i32);
        self.by_heading[heading]
            .get(&offset_of(&turned)?)
            .map(|&pieces| u32::from(pieces))
    }
}
