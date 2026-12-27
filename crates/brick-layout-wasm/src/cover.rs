use crate::lattice::BAD_STAGING;
use crate::state::State;
use crate::STATE;
use brick_geom::cover::{Cover, Held, Rect, UnitScale, UNDECIDED};
use brick_layout::table_seam::{crosses_after_move, seams_crossed, Seam};

const PLAN_UNITS: UnitScale = UnitScale {
    length_numerator: 4,
    length_divisor: 10.0,
    area_numerator: 4,
    area_denominator: 25,
};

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
pub const COVER_BOXES: u32 = 9;
pub const COVER_LOAD_SEAMS: u32 = 10;
pub const COVER_SEAMS: u32 = 11;
pub const COVER_SEAM_MOVES: u32 = 12;
const BOX_FLOATS: usize = 6;

pub const COVER_UNKNOWN_SET: i32 = -186;
const HELD_KEPT: i32 = 0;
const HELD_UNSETTLED: i32 = 1;
const HELD_OFF: i32 = 2;
const HELD_OVER: i32 = 3;

struct KeptSets<T> {
    sets: Vec<(u32, T)>,
    next_slot: usize,
}

impl<T> Default for KeptSets<T> {
    fn default() -> Self {
        Self {
            sets: Vec::new(),
            next_slot: 0,
        }
    }
}

impl<T> KeptSets<T> {
    fn keep(&mut self, set: u32, value: T) {
        if let Some(slot) = self.sets.iter_mut().find(|(id, _)| *id == set) {
            slot.1 = value;
        } else if self.sets.len() < KEEP_SETS {
            self.sets.push((set, value));
        } else {
            let slot = self.next_slot;
            self.sets[slot] = (set, value);
            self.next_slot = (slot + 1) % KEEP_SETS;
        }
    }

    fn get(&mut self, set: u32) -> Option<&mut T> {
        self.sets
            .iter_mut()
            .find(|(id, _)| *id == set)
            .map(|(_, value)| value)
    }
}

#[derive(Default)]
pub struct Covers {
    tables: KeptSets<Cover>,
    seams: KeptSets<Vec<Seam>>,
    subjects: Vec<Rect>,
    pieces: Vec<f64>,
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

fn staged_rects(floats: &[f64], count: usize) -> Option<&[[f64; RECT_FLOATS]]> {
    Some(floats.get(..count.checked_mul(RECT_FLOATS)?)?.as_chunks().0)
}

fn write(floats: &mut Vec<f64>, values: &[f64]) {
    if floats.len() < values.len() {
        floats.resize(values.len(), 0.0);
    }
    floats[..values.len()].copy_from_slice(values);
}

impl State {
    pub fn cover(&mut self, op: u32, set: u32, count: usize, by: f64) -> i32 {
        let covers = &mut self.covers;
        if op == COVER_LOAD {
            let mut loaded = Vec::new();
            if !rects(&self.floats, count, &mut loaded) {
                return BAD_STAGING;
            }
            covers.tables.keep(set, Cover::new(loaded));
            return 0;
        }
        if matches!(op, COVER_LOAD_SEAMS | COVER_SEAMS | COVER_SEAM_MOVES) {
            return self.seams(op, set, count, by);
        }
        if op == COVER_EACH || op == COVER_BOXES {
            let stride = if op == COVER_BOXES {
                BOX_FLOATS
            } else {
                RECT_FLOATS
            };
            let Some(length) = count.checked_mul(stride) else {
                return BAD_STAGING;
            };
            if self.floats.len() < length {
                return BAD_STAGING;
            }
            let Some(cover) = covers.tables.get(set) else {
                return COVER_UNKNOWN_SET;
            };
            let (z_min, x_max, z_max) = if op == COVER_BOXES {
                (2, 3, 5)
            } else {
                (1, 2, 3)
            };
            let mut packed = 0u64;
            for at in 0..count {
                let from = at * stride;
                let subject = Rect {
                    min_x: self.floats[from],
                    min_z: self.floats[from + z_min],
                    max_x: self.floats[from + x_max],
                    max_z: self.floats[from + z_max],
                };
                packed |= u64::from(u8::from(cover.overhangs_one(subject, by))) << ((at % 8) * 8);
                if at % 8 == 7 || at + 1 == count {
                    self.floats[at / 8] = f64::from_bits(packed);
                    packed = 0;
                }
            }
            return 0;
        }
        if op == COVER_OVERHANGS && count == 1 {
            let Some(staged) = self.floats.get(..RECT_FLOATS) else {
                return BAD_STAGING;
            };
            let subject = Rect {
                min_x: staged[0],
                min_z: staged[1],
                max_x: staged[2],
                max_z: staged[3],
            };
            let Some(cover) = covers.tables.get(set) else {
                return COVER_UNKNOWN_SET;
            };
            return i32::from(cover.overhangs_one(subject, by));
        }
        let staged = rects(&self.floats, count, &mut covers.subjects);
        if !staged {
            return BAD_STAGING;
        }
        let Some(cover) = covers.tables.get(set) else {
            return COVER_UNKNOWN_SET;
        };
        let subjects = std::mem::take(&mut covers.subjects);
        let answer = match op {
            COVER_PIECES => match subjects.first() {
                Some(&subject) => {
                    let pieces = cover.uncovered(subject, by);
                    if pieces != UNDECIDED {
                        covers.pieces.clear();
                        covers
                            .pieces
                            .extend(cover.pieces().iter().flat_map(|p| p.values()));
                        write(&mut self.floats, &covers.pieces);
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
                        write(&mut self.floats, &[reach]);
                        HELD_OVER
                    }
                }
            }
            COVER_REPORT | COVER_REPORT_UNGROWN => {
                match cover.overhang(&subjects, by, op == COVER_REPORT, PLAN_UNITS) {
                    Some(report) => {
                        write(&mut self.floats, &report);
                        1
                    }
                    None => 0,
                }
            }
            _ => BAD_STAGING,
        };
        covers.subjects = subjects;
        answer
    }

    fn seams(&mut self, op: u32, set: u32, count: usize, slack: f64) -> i32 {
        let Covers { seams, pieces, .. } = &mut self.covers;
        if op == COVER_LOAD_SEAMS {
            let Some(edges) = staged_rects(&self.floats, count) else {
                return BAD_STAGING;
            };
            seams.keep(set, edges.iter().copied().map(Seam::of_edge).collect());
            return 0;
        }
        let Some(seams) = seams.get(set) else {
            return COVER_UNKNOWN_SET;
        };
        pieces.clear();
        if op == COVER_SEAMS {
            let Some(rects) = staged_rects(&self.floats, count) else {
                return BAD_STAGING;
            };
            pieces.extend(seams_crossed(seams, rects, slack).map(|seam| seam as f64));
            write(&mut self.floats, pieces);
            return pieces.len() as i32;
        }
        let Some((&[axis, step_count], staged)) = self.floats.split_first_chunk() else {
            return BAD_STAGING;
        };
        let Some((steps, staged)) = staged.split_at_checked(step_count as usize) else {
            return BAD_STAGING;
        };
        let Some(rects) = staged_rects(staged, count) else {
            return BAD_STAGING;
        };
        pieces.extend(steps.chunks(8).map(|steps| {
            f64::from_bits(steps.iter().enumerate().fold(0, |packed, (at, &step)| {
                let crosses = crosses_after_move(seams, rects, slack, axis, step);
                packed | u64::from(crosses) << (at * 8)
            }))
        }));
        write(&mut self.floats, pieces);
        0
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_cover(op: u32, set: u32, count: usize, by: f64) -> i32 {
    STATE.with_borrow_mut(|state| state.cover(op, set, count, by))
}
