use brick_layout::changes::{compare, Change, Footing, Footprint};
use brick_layout::QuarterTurn;
use brick_math::zeta16::{Zeta16, COEFFICIENTS};

use crate::state::State;
use crate::STATE;

pub const BAD_CHANGES_STAGING: i32 = -200;
const LATTICE: u32 = 0;
const FIELD: u32 = 1;
const ITEM_WORDS: usize = 2 + 2 * COEFFICIENTS + 8;
const SEGMENT_FLOATS: usize = 7;

struct Words<'a> {
    words: &'a [u32],
    at: usize,
}

impl Words<'_> {
    fn next(&mut self) -> Option<u32> {
        let word = *self.words.get(self.at)?;
        self.at += 1;
        Some(word)
    }

    fn signed(&mut self) -> Option<i32> {
        self.next().map(|word| word as i32)
    }

    fn wide(&mut self) -> Option<i64> {
        let low = u64::from(self.next()?);
        let high = u64::from(self.next()?);
        Some((high << 32 | low) as i64)
    }
}

struct Floats<'a> {
    floats: &'a [f64],
    at: usize,
}

impl Floats<'_> {
    fn point(&mut self, units_per_ldu: f64) -> Option<[f64; 2]> {
        let x = *self.floats.get(self.at)?;
        let z = *self.floats.get(self.at + 1)?;
        self.at += 2;
        (x.is_finite() && z.is_finite()).then_some([x / units_per_ldu, z / units_per_ldu])
    }
}

fn footprint(words: &mut Words<'_>, floats: &mut Floats<'_>) -> Option<Footprint> {
    let item = words.next()?;
    let frame = words.next()?;
    let mut position: Zeta16 = [0; COEFFICIENTS];
    for slot in &mut position {
        *slot = words.wide()?;
    }
    let turn = words.signed()?;
    let y_plates = words.signed()?;
    let rise_plates = words.signed()?;
    let units_per_ldu = words.next()?;
    if units_per_ldu == 0 {
        return None;
    }
    let footing = match frame {
        LATTICE => {
            let [x, _, _, _, z, ..] = position;
            let turn = QuarterTurn::from_index(u8::try_from(turn).ok()?)?;
            let mut footing = Footing::on_lattice(
                i32::try_from(x).ok()?,
                i32::try_from(z).ok()?,
                turn,
                y_plates,
            );
            footing.rise_plates = rise_plates;
            footing
        }
        FIELD => Footing::in_field(position, i64::from(turn), y_plates, rise_plates)?,
        _ => return None,
    };
    let mut footing = footing;
    footing.along_ldu = words.signed()?;
    footing.seat = words.next()?;
    let placed = match words.next()? {
        0 => false,
        1 => true,
        _ => return None,
    };
    let ring_count = words.next()? as usize;
    if ring_count > words.words.len() - words.at {
        return None;
    }
    let mut rings = Vec::with_capacity(ring_count);
    for _ in 0..ring_count {
        let vertices = words.next()? as usize;
        if vertices > (floats.floats.len() - floats.at) / 2 {
            return None;
        }
        let ring = (0..vertices)
            .map(|_| floats.point(f64::from(units_per_ldu)))
            .collect::<Option<Vec<_>>>()?;
        rings.push(ring);
    }
    Some(Footprint {
        item,
        footing,
        rings,
        placed,
    })
}

fn kind(change: Change) -> f64 {
    match change {
        Change::Added => 0.0,
        Change::Removed => 1.0,
        Change::Moved => 2.0,
    }
}

fn side(words: &[u32], floats: &[f64]) -> Option<Vec<Footprint>> {
    let mut reader = Words { words, at: 0 };
    let mut points = Floats { floats, at: 0 };
    let count = reader.next()? as usize;
    if count > (reader.words.len() - reader.at) / ITEM_WORDS {
        return None;
    }
    let mut side = Vec::with_capacity(count);
    for _ in 0..count {
        side.push(footprint(&mut reader, &mut points)?);
    }
    (reader.at == words.len() && points.at == floats.len()).then_some(side)
}

impl State {
    pub fn changes_hold(&mut self, words: usize, floats: usize) -> i32 {
        let held = self
            .words
            .get(..words)
            .zip(self.floats.get(..floats))
            .and_then(|(words, floats)| side(words, floats));
        match held {
            Some(held) => {
                self.held_changes = held;
                0
            }
            None => BAD_CHANGES_STAGING,
        }
    }

    pub fn changes_compare(&mut self, words: usize, floats: usize, guide_y: f64) -> i32 {
        let after = self
            .words
            .get(..words)
            .zip(self.floats.get(..floats))
            .and_then(|(words, floats)| side(words, floats));
        let Some(after) = after.filter(|_| guide_y.is_finite()) else {
            return BAD_CHANGES_STAGING;
        };
        let changes = compare(&self.held_changes, &after);
        self.out.clear();
        self.out
            .extend_from_slice(&[changes.added, changes.removed, changes.moved]);
        self.changes.clear();
        for segment in &changes.segments {
            self.changes.extend_from_slice(&[
                kind(segment.change),
                segment.from[0],
                guide_y,
                segment.from[1],
                segment.to[0],
                guide_y,
                segment.to[1],
            ]);
        }
        i32::try_from(self.changes.len() / SEGMENT_FLOATS).unwrap_or(i32::MAX)
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_changes_hold(words: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.changes_hold(words, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_changes_release() {
    STATE.with_borrow_mut(|state| state.held_changes = Vec::new());
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_changes_compare(words: usize, floats: usize, guide_y: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.changes_compare(words, floats, guide_y))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_changes_out() -> usize {
    STATE.with_borrow_mut(|state| state.changes.as_mut_ptr() as usize)
}
