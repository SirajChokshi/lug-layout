use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;
use brick_geom::cover::{Cover, Held, Rect, UNDECIDED};

const KEEP_SETS: usize = 8;
const RECT_FLOATS: usize = 4;

pub const COVER_LOAD: u32 = 0;
pub const COVER_PIECES: u32 = 1;
pub const COVER_OVERHANGS: u32 = 2;
pub const COVER_FITS_EXACTLY: u32 = 3;
pub const COVER_HELD: u32 = 4;
pub const COVER_HELD_FOOTING: u32 = 5;
pub const COVER_REPORT: u32 = 6;
pub const COVER_REPORT_UNGROWN: u32 = 7;
pub const COVER_EACH: u32 = 8;

pub const COVER_UNKNOWN_SET: i32 = -160;
const HELD_KEPT: i32 = 0;
const HELD_UNSETTLED: i32 = 1;
const HELD_OFF: i32 = 2;
const HELD_OVER: i32 = 3;

#[derive(Default)]
pub struct Covers {
    sets: Vec<(u32, Cover)>,
    next_slot: usize,
    subjects: Vec<Rect>,
}

fn rects(floats: &[f64], count: usize, into: &mut Vec<Rect>) -> bool {
    let Some(staged) = count.checked_mul(RECT_FLOATS).and_then(|n| floats.get(..n)) else {
        return false;
    };
    into.clear();
    into.extend(
        staged
            .as_chunks::<RECT_FLOATS>()
            .0
            .iter()
            .map(|values| Rect {
                min_x: values[0],
                min_z: values[1],
                max_x: values[2],
                max_z: values[3],
            }),
    );
    true
}

fn write(floats: &mut Vec<f64>, values: impl IntoIterator<Item = f64>) {
    for (at, value) in values.into_iter().enumerate() {
        if at == floats.len() {
            floats.push(value);
        } else {
            floats[at] = value;
        }
    }
}

impl State {
    pub fn cover(&mut self, op: u32, set: u32, count: usize, by: f64) -> i32 {
        let covers = &mut self.covers;
        if op == COVER_LOAD {
            let mut loaded = Vec::new();
            if !rects(&self.floats, count, &mut loaded) {
                return BAD_STAGING;
            }
            let cover = Cover::new(loaded);
            if let Some(slot) = covers.sets.iter_mut().find(|(id, _)| *id == set) {
                slot.1 = cover;
            } else if covers.sets.len() < KEEP_SETS {
                covers.sets.push((set, cover));
            } else {
                let slot = covers.next_slot;
                covers.sets[slot] = (set, cover);
                covers.next_slot = (slot + 1) % KEEP_SETS;
            }
            return 0;
        }
        if !rects(&self.floats, count, &mut covers.subjects) {
            return BAD_STAGING;
        }
        let Some(at) = covers.sets.iter().position(|(id, _)| *id == set) else {
            return COVER_UNKNOWN_SET;
        };
        let subjects = std::mem::take(&mut covers.subjects);
        let cover = &mut covers.sets[at].1;
        let answer = match op {
            COVER_PIECES => match subjects.first() {
                Some(&subject) => {
                    let pieces = cover.uncovered(subject, by);
                    if pieces != UNDECIDED {
                        write(
                            &mut self.floats,
                            cover.pieces().iter().flat_map(|p| p.values()),
                        );
                    }
                    pieces
                }
                None => BAD_STAGING,
            },
            COVER_OVERHANGS => i32::from(cover.overhangs(&subjects, by)),
            COVER_FITS_EXACTLY => match subjects.first() {
                Some(&subject) => i32::from(cover.fits_exactly(subject, by)),
                None => BAD_STAGING,
            },
            COVER_HELD | COVER_HELD_FOOTING => {
                match cover.held(&subjects, by, op == COVER_HELD_FOOTING) {
                    Held::Kept => HELD_KEPT,
                    Held::Unsettled => HELD_UNSETTLED,
                    Held::Off => HELD_OFF,
                    Held::Over(reach) => {
                        write(&mut self.floats, [reach]);
                        HELD_OVER
                    }
                }
            }
            COVER_REPORT | COVER_REPORT_UNGROWN => {
                match cover.overhang(&subjects, by, op == COVER_REPORT) {
                    Some(report) => {
                        write(&mut self.floats, report);
                        1
                    }
                    None => 0,
                }
            }
            COVER_EACH => {
                if self.floats.len() < subjects.len() {
                    self.floats.resize(subjects.len(), 0.0);
                }
                for (at, &subject) in subjects.iter().enumerate() {
                    self.floats[at] = f64::from(u8::from(cover.overhangs(&[subject], by)));
                }
                0
            }
            _ => BAD_STAGING,
        };
        covers.subjects = subjects;
        answer
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_cover(op: u32, set: u32, count: usize, by: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.cover(op, set, count, by))
}
