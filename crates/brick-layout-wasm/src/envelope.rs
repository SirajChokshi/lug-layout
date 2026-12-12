use lug_engine::rolling::{
    Bogie, Check, Envelope, Guide, Guideway, LocalBox, Outline, Progress, RailBand, Real, Rigid,
    Section, Train, Verdict, WorldBox,
};
use lug_engine::track::laid::ZETA_COEFFICIENTS;
use lug_engine::track::{LaidTrack, Route, Segment, TrackPose};

use crate::state::State;
use crate::STATE;

pub const ENVELOPE_CLEAR: i32 = 0;
pub const ENVELOPE_CONFLICT: i32 = 1;
pub const ENVELOPE_UNSURE: i32 = 2;
pub const UNKNOWN_GUIDEWAY: i32 = -80;
pub const UNKNOWN_ENVELOPE: i32 = -81;
pub const BAD_ENVELOPE_STAGING: i32 = -82;
pub const BAD_SECTION: i32 = -83;
pub const WORK_PENDING: i32 = -84;
pub const NO_CHECK: i32 = -85;
const EDGE_BIN_STEPS: f64 = 2.0;

pub(crate) const ROUTE_WORDS: usize = 2 * (ZETA_COEFFICIENTS + 1) + 2;
const ROUTE_FLOATS: usize = 5;
const SEGMENT_FLOATS: usize = 3;
const SEGMENT_ARC: f64 = 1.0;
const SECTION_WORDS: usize = 7;
const GUIDE_FLOATS: usize = 4;
const BOGIE_FLOATS: usize = 5;
const BOX_FLOATS: usize = 6;
const GUIDE_BOGIE: u32 = 1;
const SEGMENT_OUT_FLOATS: usize = 4;

#[derive(Default)]
pub struct Envelopes {
    guideways: Vec<Option<LaidTrack>>,
    envelopes: Vec<Option<Envelope>>,
    outlines: Vec<Option<Outline>>,
    checks: Vec<Option<Check>>,
    pub(crate) out_floats: Vec<f64>,
}

fn slot<T>(slots: &mut Vec<Option<T>>, value: T) -> i32 {
    match slots.iter().position(Option::is_none) {
        Some(free) => {
            slots[free] = Some(value);
            free as i32
        }
        None => {
            slots.push(Some(value));
            (slots.len() - 1) as i32
        }
    }
}

struct Reader<'a, T> {
    items: &'a [T],
    at: usize,
}

impl<'a, T: Copy> Reader<'a, T> {
    fn new(items: &'a [T]) -> Self {
        Reader { items, at: 0 }
    }

    fn holds(&self, count: usize, each: usize) -> bool {
        count
            .checked_mul(each)
            .is_some_and(|items| items <= self.items.len() - self.at)
    }

    fn take(&mut self, count: usize) -> Option<&'a [T]> {
        let taken = self.items.get(self.at..self.at.checked_add(count)?)?;
        self.at += count;
        Some(taken)
    }
}

fn pose(words: &[u32]) -> Option<TrackPose> {
    let mut coefficients = [0i64; ZETA_COEFFICIENTS];
    for (k, word) in words.get(..ZETA_COEFFICIENTS)?.iter().enumerate() {
        coefficients[k] = i64::from(*word as i32);
    }
    Some(TrackPose {
        coefficients,
        heading: u8::try_from(*words.get(ZETA_COEFFICIENTS)?).ok()?,
    })
}

fn rail(floats: &[f64]) -> Option<RailBand> {
    let [low, high, slope] = <[f64; 3]>::try_from(floats.get(..3)?).ok()?;
    if !(low.is_finite() && high.is_finite() && slope.is_finite()) || low > high || slope < 0.0 {
        return None;
    }
    Some(RailBand {
        low: Real::exact(low),
        high: Real::exact(high),
        slope,
    })
}

fn routes_of(
    count: usize,
    words: &mut Reader<'_, u32>,
    floats: &mut Reader<'_, f64>,
) -> Option<Vec<Route>> {
    if !words.holds(count, ROUTE_WORDS) || !floats.holds(count, ROUTE_FLOATS) {
        return None;
    }
    let mut routes = Vec::with_capacity(count);
    for _ in 0..count {
        let record = words.take(ROUTE_WORDS)?;
        let start = pose(&record[..=ZETA_COEFFICIENTS])?;
        let end = pose(&record[ZETA_COEFFICIENTS + 1..2 * (ZETA_COEFFICIENTS + 1)])?;
        let owner = record[2 * (ZETA_COEFFICIENTS + 1)];
        let segments = record[2 * (ZETA_COEFFICIENTS + 1) + 1] as usize;
        let record_floats = floats.take(ROUTE_FLOATS)?;
        let band = rail(record_floats)?;
        let frame = [record_floats[3], record_floats[4]];
        if !(frame[0].is_finite() && frame[1].is_finite()) {
            return None;
        }
        if !floats.holds(segments, SEGMENT_FLOATS) {
            return None;
        }
        let mut shapes = Vec::with_capacity(segments);
        for _ in 0..segments {
            let segment = floats.take(SEGMENT_FLOATS)?;
            shapes.push(if segment[0] == SEGMENT_ARC {
                Segment::Arc {
                    radius: segment[1],
                    sweep: segment[2],
                }
            } else {
                Segment::Straight { length: segment[1] }
            });
        }
        routes.push(Route {
            start,
            end,
            segments: shapes,
            rail: band,
            frame,
            owner,
        });
    }
    Some(routes)
}

fn boxes_of(count: usize, floats: &mut Reader<'_, f64>) -> Option<Vec<LocalBox>> {
    if !floats.holds(count, BOX_FLOATS) {
        return None;
    }
    let mut boxes = Vec::with_capacity(count);
    for _ in 0..count {
        let b = floats.take(BOX_FLOATS)?;
        boxes.push(LocalBox {
            min: [b[0], b[1], b[2]],
            max: [b[3], b[4], b[5]],
        });
    }
    Some(boxes)
}

fn guide(kind: u32, bogie: u32, x: f64, z: f64) -> Guide {
    if kind == GUIDE_BOGIE {
        Guide::Bogie(bogie as usize)
    } else {
        Guide::Axle { x, z }
    }
}

enum Staged {
    Train(Train),
    Bad,
    Refused,
}

fn train_of(words: &mut Reader<'_, u32>, floats: &mut Reader<'_, f64>) -> Staged {
    let Some(header) = words.take(SECTION_WORDS) else {
        return Staged::Bad;
    };
    let [front_kind, front_bogie, rear_kind, rear_bogie, bogies, body_boxes, starts] =
        <[u32; SECTION_WORDS]>::try_from(header).unwrap_or([0; SECTION_WORDS]);
    let (Some(bogie_boxes), Some(guides)) =
        (words.take(bogies as usize), floats.take(GUIDE_FLOATS))
    else {
        return Staged::Bad;
    };
    let mut gear = Vec::with_capacity(bogies as usize);
    for _ in 0..bogies {
        let Some(b) = floats.take(BOGIE_FLOATS) else {
            return Staged::Bad;
        };
        gear.push(Bogie {
            lead: b[0],
            trail: b[1],
            axle_z: b[2],
            pivot: [b[3], b[4]],
            rigid: None,
        });
    }
    let Some(body) = boxes_of(body_boxes as usize, floats) else {
        return Staged::Bad;
    };
    for (bogie, &count) in gear.iter_mut().zip(bogie_boxes) {
        let Some(boxes) = boxes_of(count as usize, floats) else {
            return Staged::Bad;
        };
        if !boxes.is_empty() {
            match Rigid::new(boxes) {
                Ok(rigid) => bogie.rigid = Some(rigid),
                Err(_) => return Staged::Refused,
            }
        }
    }
    let Some(start_edges) = words.take(starts as usize) else {
        return Staged::Bad;
    };
    let body = match Rigid::new(body) {
        Ok(body) => body,
        Err(_) => return Staged::Refused,
    };
    let section = Section::new(
        guide(front_kind, front_bogie, guides[0], guides[1]),
        guide(rear_kind, rear_bogie, guides[2], guides[3]),
        gear,
        body,
    );
    match section {
        Ok(section) => Staged::Train(Train {
            section,
            starts: start_edges.iter().map(|&edge| edge as usize).collect(),
        }),
        Err(_) => Staged::Refused,
    }
}

impl State {
    pub fn guideway_new(&mut self, routes: usize, successors: usize) -> i32 {
        let mut words = Reader::new(&self.words);
        let mut floats = Reader::new(&self.floats);
        let Some(parsed) = routes_of(routes, &mut words, &mut floats) else {
            return BAD_ENVELOPE_STAGING;
        };
        let Some(start) = words.take(2 * routes + 1) else {
            return BAD_ENVELOPE_STAGING;
        };
        let start = start.to_vec();
        let Some(list) = words.take(successors) else {
            return BAD_ENVELOPE_STAGING;
        };
        let track = LaidTrack::new(&parsed, start, list.to_vec());
        slot(&mut self.envelopes.guideways, track)
    }

    pub fn guideway_refused(&mut self, handle: u32) -> i32 {
        let Some(track) = self
            .envelopes
            .guideways
            .get(handle as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_GUIDEWAY;
        };
        self.out.clear();
        self.out
            .extend(track.refused().iter().map(|&(route, _)| route));
        track.refused().len() as i32
    }

    pub fn guideway_drop(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.guideways.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn envelope_new(&mut self, guideway: u32, trains: usize) -> i32 {
        let Some(track) = self
            .envelopes
            .guideways
            .get(guideway as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_GUIDEWAY;
        };
        let mut words = Reader::new(&self.words);
        let mut floats = Reader::new(&self.floats);
        if !words.holds(trains, SECTION_WORDS) {
            return BAD_ENVELOPE_STAGING;
        }
        let mut parsed = Vec::with_capacity(trains);
        let edges = track.edges().len();
        for _ in 0..trains {
            match train_of(&mut words, &mut floats) {
                Staged::Train(train) => {
                    if train.starts.iter().any(|&edge| edge >= edges) {
                        return BAD_ENVELOPE_STAGING;
                    }
                    parsed.push(train);
                }
                Staged::Bad => return BAD_ENVELOPE_STAGING,
                Staged::Refused => return BAD_SECTION,
            }
        }
        let envelope = Envelope::new(track, parsed);
        let handle = slot(&mut self.envelopes.envelopes, envelope);
        self.forget_outline(handle as u32);
        handle
    }

    pub fn envelope_drop(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.envelopes.get_mut(handle as usize) {
            *entry = None;
        }
        self.forget_outline(handle);
    }

    fn forget_outline(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.outlines.get_mut(handle as usize) {
            *entry = None;
        }
        if let Some(entry) = self.envelopes.checks.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn envelope_size(&self, handle: u32) -> i32 {
        self.envelopes
            .envelopes
            .get(handle as usize)
            .and_then(Option::as_ref)
            .map_or(UNKNOWN_ENVELOPE, |envelope| {
                i32::try_from(envelope.len()).unwrap_or(i32::MAX)
            })
    }

    pub fn envelope_check(&mut self, handle: u32, boxes: usize, budget: u32, units: u32) -> i32 {
        let Some(staged) = boxes
            .checked_mul(BOX_FLOATS)
            .and_then(|floats| self.floats.get(..floats))
        else {
            return BAD_ENVELOPE_STAGING;
        };
        let obstacles: Vec<WorldBox> = staged
            .as_chunks::<BOX_FLOATS>()
            .0
            .iter()
            .map(|b| WorldBox {
                min: [b[0], b[1], b[2]],
                max: [b[3], b[4], b[5]],
            })
            .collect();
        let Envelopes {
            envelopes, checks, ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_ENVELOPE;
        };
        if checks.len() <= handle as usize {
            checks.resize_with(handle as usize + 1, || None);
        }
        checks[handle as usize] = Some(envelope.begin_check(&obstacles, budget));
        self.envelope_resume(handle, units)
    }

    pub fn envelope_resume(&mut self, handle: u32, units: u32) -> i32 {
        let Envelopes {
            envelopes,
            checks,
            out_floats,
            ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_ENVELOPE;
        };
        let Some(entry) = checks.get_mut(handle as usize) else {
            return NO_CHECK;
        };
        let Some(check) = entry.as_mut() else {
            return NO_CHECK;
        };
        let Progress::Done(verdict) = envelope.advance_check(check, units.max(1) as usize) else {
            return WORK_PENDING;
        };
        *entry = None;
        self.out.clear();
        out_floats.clear();
        match verdict {
            Verdict::Clear => ENVELOPE_CLEAR,
            Verdict::Unsure => ENVELOPE_UNSURE,
            Verdict::Conflict(witness) => {
                let run = &envelope.runs()[witness.run as usize];
                let [x, z] = run.window.path.fast_point(witness.s);
                let reached_by = envelope.reached_by(&witness);
                self.out
                    .extend_from_slice(&[witness.edge, witness.run, reached_by.len() as u32]);
                self.out.extend_from_slice(reached_by);
                out_floats.extend_from_slice(&[witness.s, x, z]);
                ENVELOPE_CONFLICT
            }
        }
    }

    pub fn envelope_outline(&mut self, handle: u32, step: f64, pairs: u32) -> i32 {
        let Envelopes {
            envelopes,
            outlines,
            out_floats,
            ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_ENVELOPE;
        };
        if !(step.is_finite() && step > 0.0) {
            return BAD_ENVELOPE_STAGING;
        }
        if outlines.len() <= handle as usize {
            outlines.resize_with(handle as usize + 1, || None);
        }
        let entry = &mut outlines[handle as usize];
        if entry.as_ref().is_none_or(|outline| outline.step() != step) {
            *entry = Some(Outline::new(step, step * EDGE_BIN_STEPS));
        }
        let Some(outline) = entry.as_mut() else {
            return UNKNOWN_ENVELOPE;
        };
        if !envelope.advance_outline(outline, pairs.max(1) as usize) {
            return WORK_PENDING;
        }
        out_floats.clear();
        envelope.outline_segments(outline, out_floats);
        *entry = None;
        (out_floats.len() / SEGMENT_OUT_FLOATS) as i32
    }

    pub fn out_floats(&mut self) -> usize {
        self.envelopes.out_floats.as_mut_ptr() as usize
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_new(routes: usize, successors: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_new(routes, successors))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_refused(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_refused(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.guideway_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_new(guideway: u32, trains: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_new(guideway, trains))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_size(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.envelope_size(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_check(
    handle: u32,
    boxes: usize,
    budget: u32,
    units: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_check(handle, boxes, budget, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_resume(handle: u32, units: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_resume(handle, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_outline(handle: u32, step: f64, pairs: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_outline(handle, step, pairs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.envelope_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_out_floats() -> usize {
    STATE.with_borrow_mut(State::out_floats)
}
