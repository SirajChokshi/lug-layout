use rustc_hash::FxHashMap;

use crate::kit::{add_rotated, normalize_heading, Frame, COEFFICIENTS, HEADINGS};

const MOST_PIECES: u8 = 12;

type Offset = [i16; COEFFICIENTS];

#[derive(Debug, Clone, Copy)]
pub struct RunEnd {
    pub coefficients: [f64; COEFFICIENTS],
    pub heading: usize,
}

pub struct PiecesLeft {
    by_heading: [FxHashMap<Offset, u8>; HEADINGS],
    most: u8,
}

fn offset_of(coefficients: &[f64; COEFFICIENTS]) -> Option<Offset> {
    let mut offset = [0; COEFFICIENTS];
    for (slot, &c) in offset.iter_mut().zip(coefficients) {
        *slot = i16::try_from(c as i64).ok()?;
    }
    Some(offset)
}

impl PiecesLeft {
    pub fn new(frames: &[Frame]) -> Self {
        let mut by_heading: [FxHashMap<Offset, u8>; HEADINGS] = Default::default();
        by_heading[0].insert([0; COEFFICIENTS], 0);
        let mut reached = vec![RunEnd {
            coefficients: [0.0; COEFFICIENTS],
            heading: 0,
        }];
        for pieces in 1..=MOST_PIECES {
            let mut next = Vec::new();
            for end in &reached {
                for frame in frames {
                    let heading = normalize_heading(end.heading as i32 - frame.turn);
                    let mut coefficients = end.coefficients;
                    add_rotated(&frame.delta, heading as i32, &mut coefficients, -1.0);
                    let Some(offset) = offset_of(&coefficients) else {
                        return Self {
                            by_heading,
                            most: pieces - 1,
                        };
                    };
                    by_heading[heading].entry(offset).or_insert_with(|| {
                        if pieces < MOST_PIECES {
                            next.push(RunEnd {
                                coefficients,
                                heading,
                            });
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

    pub fn most(&self) -> u32 {
        self.most.into()
    }

    pub fn between(&self, from: &RunEnd, to: &RunEnd) -> Option<u32> {
        let ahead = std::array::from_fn(|k| from.coefficients[k] - to.coefficients[k]);
        let mut turned = [0.0; COEFFICIENTS];
        add_rotated(&ahead, -(to.heading as i32), &mut turned, 1.0);
        let heading = normalize_heading(from.heading as i32 - to.heading as i32);
        let offset = offset_of(&turned)?;
        self.by_heading[heading]
            .get(&offset)
            .copied()
            .map(u32::from)
    }
}
