use brick_math::zeta16::Pose16;
use lug_engine::track::polygon::{edge_normals, outline_box, Polygon, MIN_POLYGON_POINTS};
use lug_engine::track::{
    end_miss, fit_miss, rests_on_studded_top, yard_ladder, Algebraic, ArrangedPiece, Arrangement,
    ClearClosure, Clearance, ClosureEnds, EndAt, EndFit, EndMiss, Frame, InsertionEnd,
    InsertionPlacement, Insertions, KitFrames, Outcome, PieceMove, Placed, Step, Turnout, HEADINGS,
};

use crate::network::{pose_of, position_of, POSE_WORDS, POSITION_WORDS};
use crate::state::State;
use crate::STATE;

pub const END_MISS_NONE: i32 = 0;
pub const END_MISS_HIGHER: i32 = 1;
pub const END_MISS_LOWER: i32 = 2;
pub const END_MISS_TURNED: i32 = 3;
pub const END_MISS_SHORT: i32 = 4;
pub const FIT_MISS_NONE: i32 = 0;
pub const FIT_MISS_FOUND: i32 = 1;
pub const CLOSURE_EXACT: i32 = 0;
pub const CLOSURE_BLOCKED: i32 = 1;
pub const CLOSURE_LIMIT: i32 = 2;
pub const CLOSURE_NEEDS_SUPPORT: i32 = 3;
pub const CLOSURE_PENDING: i32 = 4;
pub const UNKNOWN_CLEARANCE: i32 = -40;
pub const UNKNOWN_KIT: i32 = -41;
pub const UNKNOWN_CLOSURE: i32 = -42;
pub const BAD_TRACK_STAGING: i32 = -43;
pub const CELL_OUT_OF_RANGE: i32 = -44;
pub const NOTHING_ASKED: i32 = -45;
pub const FRAME_NOT_IN_KIT: i32 = -46;
pub const ODD_OUTLINE: i32 = -47;

const COEFFICIENTS: usize = 8;
pub(crate) const KIT_HEADER_FLOATS: usize = 2 + 2 * COEFFICIENTS;
pub(crate) const FRAME_FLOATS: usize = COEFFICIENTS + 2 + HEADINGS * 4;
pub(crate) const ENDS_FLOATS: usize = 2 + COEFFICIENTS + 1;
pub(crate) const NO_RUN: u32 = u32::MAX;
const RUN_MIN_WORDS: usize = 1;
const POINT_FLOATS: usize = 2;

fn odd_outline(lengths: &[u32]) -> bool {
    lengths
        .iter()
        .any(|&length| !(length as usize).is_multiple_of(POINT_FLOATS))
}

fn names_frames_within(algebraic: &Algebraic, frames: usize) -> bool {
    algebraic
        .run
        .iter()
        .chain(&algebraic.within_turns)
        .flatten()
        .all(|&frame| usize::from(frame) < frames)
}

struct Job {
    kit: u32,
    clearance: u32,
    studless_tops: u32,
    closure: ClearClosure,
}

#[derive(Default)]
pub struct Tracks {
    clearances: Vec<Option<Clearance>>,
    kits: Vec<Option<KitFrames>>,
    jobs: Vec<Option<Job>>,
    insertions: Option<Insertions>,
}

pub const INSERTIONS_PREPARE: u32 = 0;
pub const INSERTIONS_QUERY: u32 = 1;
pub const INSERTIONS_MODEL_QUERY: u32 = 2;
const NO_OFF_JOINT: u32 = u32::MAX;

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

fn get<T>(slots: &[Option<T>], handle: u32) -> Option<&T> {
    slots.get(handle as usize).and_then(Option::as_ref)
}

fn coefficients(floats: &[f64]) -> Option<[f64; COEFFICIENTS]> {
    floats.get(..COEFFICIENTS)?.try_into().ok()
}

fn kit_of(floats: &[f64], lengths: &[u32], frames: usize) -> Option<KitFrames> {
    let header = floats.get(..KIT_HEADER_FLOATS)?;
    let mut at = KIT_HEADER_FLOATS;
    let frame_floats = frames.checked_mul(FRAME_FLOATS)?;
    if frame_floats > floats.len() - at {
        return None;
    }
    let mut parsed = Vec::with_capacity(frames);
    for _ in 0..frames {
        let block = floats.get(at..at + FRAME_FLOATS)?;
        at += FRAME_FLOATS;
        let mut boxes = [[0.0; 4]; HEADINGS];
        for (heading, bounds) in boxes.iter_mut().enumerate() {
            let start = COEFFICIENTS + 2 + heading * 4;
            *bounds = block.get(start..start + 4)?.try_into().ok()?;
        }
        parsed.push((
            coefficients(block)?,
            block[COEFFICIENTS] as i32,
            block[COEFFICIENTS + 1],
            boxes,
        ));
    }
    let mut built = Vec::with_capacity(frames);
    for (index, (delta, turn, length_ldu, boxes)) in parsed.into_iter().enumerate() {
        let mut outlines = Vec::with_capacity(HEADINGS);
        for heading in 0..HEADINGS {
            let length = *lengths.get(index * HEADINGS + heading)? as usize;
            outlines.push(floats.get(at..at + length)?.to_vec());
            at += length;
        }
        built.push(Frame::new(delta, turn, length_ldu, boxes, outlines));
    }
    Some(KitFrames {
        frames: built,
        max_step_ldu: header[0],
        min_length_ldu: header[1],
        basis_x: coefficients(&header[2..])?,
        basis_z: coefficients(&header[2 + COEFFICIENTS..])?,
    })
}

fn run_of(words: &[u32], at: &mut usize) -> Option<Vec<u8>> {
    let length = *words.get(*at)? as usize;
    *at += 1;
    let moves = words
        .get(*at..*at + length)?
        .iter()
        .map(|&frame| u8::try_from(frame).ok())
        .collect::<Option<Vec<u8>>>()?;
    *at += length;
    Some(moves)
}

fn algebraic_of(words: &[u32], fewest_pieces: f64) -> Option<Algebraic> {
    let mut at = 0;
    let run = if *words.first()? == NO_RUN {
        at = 1;
        None
    } else {
        Some(run_of(words, &mut at)?)
    };
    let count = *words.get(at)? as usize;
    at += 1;
    if count > (words.len() - at) / RUN_MIN_WORDS {
        return None;
    }
    let mut within_turns = Vec::with_capacity(count);
    for _ in 0..count {
        within_turns.push(run_of(words, &mut at)?);
    }
    Some(Algebraic {
        run,
        fewest_pieces,
        within_turns,
    })
}

pub struct Begin {
    pub kit: u32,
    pub clearance: u32,
    pub studless_tops: u32,
    pub start_heading: u32,
    pub final_heading: u32,
    pub start_owner: i32,
    pub goal_owner: i32,
    pub words: usize,
}

struct Staged<'a> {
    words: &'a [u32],
    at: usize,
}

impl Staged<'_> {
    fn word(&mut self) -> Option<usize> {
        let word = *self.words.get(self.at)?;
        self.at += 1;
        usize::try_from(word).ok()
    }

    fn pose(&mut self) -> Option<Pose16> {
        let pose = pose_of(self.words.get(self.at..)?)?;
        self.at += POSE_WORDS;
        Some(pose)
    }

    fn piece_move(&mut self) -> Option<PieceMove> {
        Some(PieceMove {
            piece: self.word()?,
            from: self.word()?,
            to: self.word()?,
        })
    }
}

fn ladder_input(words: &[u32]) -> Option<(Vec<Vec<Pose16>>, Turnout, Vec<PieceMove>)> {
    let mut staged = Staged { words, at: 0 };
    let pieces = (0..staged.word()?)
        .map(|_| (0..staged.word()?).map(|_| staged.pose()).collect())
        .collect::<Option<Vec<Vec<Pose16>>>>()?;
    let turnout = Turnout {
        piece: staged.word()?,
        points: staged.word()?,
        straight: staged.word()?,
        branch: staged.word()?,
    };
    let moves = (0..staged.word()?)
        .map(|_| staged.piece_move())
        .collect::<Option<Vec<PieceMove>>>()?;
    Some((pieces, turnout, moves))
}

fn insertion_layout(staged: &mut Staged<'_>) -> Option<Insertions> {
    let count = staged.word()?;
    let mut placements = Vec::new();
    for _ in 0..count {
        let piece = staged.word()? as u32;
        let y_plates = staged.word()? as u32 as i32;
        let rise = staged.word()? as u32 as i32;
        let pose = staged.pose()?;
        let ends = (0..staged.word()?)
            .map(|_| {
                let pose = staged.pose()?;
                let partner = staged.word()? as u32 as i32;
                let fit = insertion_fit(staged)?;
                Some(InsertionEnd {
                    pose,
                    partner: i64::from(partner),
                    fit,
                })
            })
            .collect::<Option<Vec<_>>>()?;
        placements.push(InsertionPlacement {
            piece,
            y_plates,
            rise,
            pose,
            ends,
        });
    }
    Some(Insertions::new(placements))
}

fn insertion_fit(staged: &mut Staged<'_>) -> Option<EndFit> {
    Some(EndFit {
        system: staged.word()? as u32,
        rail: staged.word()? as u32,
    })
}

fn insertion_arrangement(staged: &mut Staged<'_>, model: bool) -> Option<Arrangement> {
    let count = staged.word()?;
    let mut ends = Vec::new();
    let mut fits = Vec::new();
    for _ in 0..count {
        ends.push(staged.pose()?);
        if model {
            fits.push(insertion_fit(staged)?);
        }
    }
    let pieces = (0..staged.word()?)
        .map(|_| {
            Some(ArrangedPiece {
                piece: staged.word()? as u32,
                pose: staged.pose()?,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Arrangement {
        ends,
        pieces,
        model_fits: model.then_some(fits),
    })
}

fn push_pose(out: &mut Vec<u32>, pose: &Pose16) {
    for coefficient in pose.position {
        out.push(coefficient as u32);
        out.push((coefficient >> 32) as u32);
    }
    out.push(pose.heading as u32);
}

impl State {
    pub fn track_insertions(
        &mut self,
        mode: u32,
        through: u32,
        liftable: u32,
        words: usize,
    ) -> i32 {
        let Some(staged_words) = self.words.get(..words) else {
            return BAD_TRACK_STAGING;
        };
        let mut staged = Staged {
            words: staged_words,
            at: 0,
        };
        if mode == INSERTIONS_PREPARE {
            let Some(insertions) = insertion_layout(&mut staged) else {
                return BAD_TRACK_STAGING;
            };
            self.tracks.insertions = Some(insertions);
            return 0;
        }
        if mode != INSERTIONS_QUERY && mode != INSERTIONS_MODEL_QUERY {
            return BAD_TRACK_STAGING;
        }
        let Some(arrangement) = insertion_arrangement(&mut staged, mode == INSERTIONS_MODEL_QUERY)
        else {
            return BAD_TRACK_STAGING;
        };
        let Some(insertions) = self.tracks.insertions.as_ref() else {
            return BAD_TRACK_STAGING;
        };
        let found = insertions.insertions(liftable as usize, through as usize, &arrangement);
        self.out.clear();
        self.out.push(0);
        for insertion in &found {
            push_pose(&mut self.out, &insertion.placement);
            self.out.push(insertion.y_plates as u32);
            self.out.push(insertion.joins);
            self.out.push(insertion.ends[0]);
            self.out.push(insertion.ends[1]);
            self.out.push(insertion.other_runs);
            match insertion.off_joint_studs {
                Some(studs) => {
                    let bits = studs.to_bits();
                    self.out.push(1);
                    self.out.push(bits as u32);
                    self.out.push((bits >> 32) as u32);
                }
                None => {
                    self.out.push(0);
                    self.out.push(NO_OFF_JOINT);
                    self.out.push(NO_OFF_JOINT);
                }
            }
            push_pose(&mut self.out, &insertion.line);
            self.out.push(insertion.bypass as i32 as u32);
            self.out.push(insertion.replaces.len() as u32);
            self.out.extend(insertion.replaces.iter().copied());
        }
        self.out[0] = self.out.len() as u32;
        found.len() as i32
    }

    pub fn track_ladder(&mut self, sidings: u32, words: usize) -> i32 {
        let Some((pieces, turnout, moves)) = self.words.get(..words).and_then(ladder_input) else {
            return BAD_TRACK_STAGING;
        };
        let Some(&straight) = moves.first() else {
            return BAD_TRACK_STAGING;
        };
        let Some(laid) = yard_ladder(&pieces, turnout, straight, &moves, sidings as usize) else {
            return 0;
        };
        self.out.clear();
        for piece in &laid {
            self.out.push(piece.piece as u32);
            for &coefficient in &piece.placement.position {
                let Ok(coefficient) = i32::try_from(coefficient) else {
                    return BAD_TRACK_STAGING;
                };
                self.out.push(coefficient.cast_unsigned());
            }
            self.out.push(piece.placement.heading as u32);
        }
        laid.len() as i32
    }

    pub fn track_end_miss(&mut self, held: [i32; 2], open: [i32; 2]) -> i32 {
        let (Some(held_at), Some(open_at)) = (
            self.words.get(..POSITION_WORDS).and_then(position_of),
            self.words.get(POSITION_WORDS..).and_then(position_of),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let at = |position, [heading, plates]: [i32; 2]| EndAt {
            position,
            heading: i64::from(heading),
            plates: i64::from(plates),
        };
        let (code, count) = match end_miss(&at(held_at, held), &at(open_at, open)) {
            None => return END_MISS_NONE,
            Some(EndMiss::Higher(plates)) => (END_MISS_HIGHER, plates),
            Some(EndMiss::Lower(plates)) => (END_MISS_LOWER, plates),
            Some(EndMiss::Turned(sixteenths)) => (END_MISS_TURNED, sixteenths),
            Some(EndMiss::Short(studs)) => (END_MISS_SHORT, studs),
        };
        let Ok(count) = u32::try_from(count) else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        self.out.push(count);
        code
    }

    pub fn track_fit_miss(
        &mut self,
        anchor_heading: i32,
        entry_heading: i32,
        straight: i32,
    ) -> i32 {
        let (Some(anchor), Some(entry)) = (
            self.words.get(..POSITION_WORDS).and_then(position_of),
            self.words.get(POSITION_WORDS..).and_then(position_of),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let Some(miss) = fit_miss(
            (&anchor, i64::from(anchor_heading)),
            (&entry, i64::from(entry_heading)),
            i64::from(straight),
        ) else {
            return FIT_MISS_NONE;
        };
        let (Ok(aside), Ok(along)) = (i32::try_from(miss.aside), u32::try_from(miss.along)) else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        self.out
            .extend([aside.cast_unsigned(), along, u32::from(miss.nearer)]);
        FIT_MISS_FOUND
    }

    pub fn clearance_new(&mut self) -> i32 {
        slot(&mut self.tracks.clearances, Clearance::default())
    }

    pub fn clearance_drop(&mut self, handle: u32) {
        if let Some(entry) = self.tracks.clearances.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn clearance_count(&self, handle: u32) -> i32 {
        get(&self.tracks.clearances, handle).map_or(UNKNOWN_CLEARANCE, |c| c.count() as i32)
    }

    pub fn clearance_truncate(&mut self, handle: u32, count: usize) -> i32 {
        match self
            .tracks
            .clearances
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        {
            None => UNKNOWN_CLEARANCE,
            Some(clearance) => {
                clearance.truncate(count);
                clearance.count() as i32
            }
        }
    }

    pub fn clearance_add(&mut self, handle: u32, outlines: usize, floats: usize) -> i32 {
        let (Some(lengths), Some(points)) = (self.words.get(..outlines), self.floats.get(..floats))
        else {
            return BAD_TRACK_STAGING;
        };
        if !floats.is_multiple_of(POINT_FLOATS) || odd_outline(lengths) {
            return ODD_OUTLINE;
        }
        let Some(clearance) = self
            .tracks
            .clearances
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_CLEARANCE;
        };
        let mut at = 0;
        for &length in lengths {
            let Some(outline) = points.get(at..at + length as usize) else {
                return BAD_TRACK_STAGING;
            };
            at += length as usize;
            if clearance.add(outline).is_err() {
                return CELL_OUT_OF_RANGE;
            }
        }
        clearance.count() as i32
    }

    pub fn track_studded_rest(&self, studless_tops: u32, floats: usize, studs: usize) -> i32 {
        let (Some(outline), Some(cells)) = (
            self.floats.get(..floats),
            studs
                .checked_mul(POINT_FLOATS)
                .and_then(|words| self.words.get(..words)),
        ) else {
            return BAD_TRACK_STAGING;
        };
        if !floats.is_multiple_of(POINT_FLOATS) || floats < MIN_POLYGON_POINTS * POINT_FLOATS {
            return ODD_OUTLINE;
        }
        let Some(tops) = get(&self.tracks.clearances, studless_tops) else {
            return UNKNOWN_CLEARANCE;
        };
        let cells: Vec<[i32; 2]> = cells
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&[x, z]| [x.cast_signed(), z.cast_signed()])
            .collect();
        let mut normals = Vec::new();
        edge_normals(outline, &mut normals);
        let bounds = outline_box(outline);
        let piece = Placed {
            outline: Polygon {
                points: outline,
                normals: &normals,
            },
            bounds: &bounds,
            x: 0.0,
            z: 0.0,
        };
        match rests_on_studded_top(piece, &cells, tops) {
            Ok(rests) => i32::from(rests),
            Err(_) => CELL_OUT_OF_RANGE,
        }
    }

    pub fn track_kit_new(&mut self, frames: usize, floats: usize) -> i32 {
        let lengths = frames
            .checked_mul(HEADINGS)
            .and_then(|count| self.words.get(..count));
        let points = self.floats.get(..floats);
        match (lengths, points) {
            (Some(lengths), _) if odd_outline(lengths) => ODD_OUTLINE,
            (Some(lengths), Some(points)) => match kit_of(points, lengths, frames) {
                Some(kit) => slot(&mut self.tracks.kits, kit),
                None => BAD_TRACK_STAGING,
            },
            _ => BAD_TRACK_STAGING,
        }
    }

    pub fn track_kit_drop(&mut self, handle: u32) {
        if let Some(entry) = self.tracks.kits.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn closure_begin(&mut self, begin: Begin) -> i32 {
        let Some(kit) = get(&self.tracks.kits, begin.kit) else {
            return UNKNOWN_KIT;
        };
        let frames = kit.frames.len();
        if get(&self.tracks.clearances, begin.clearance).is_none()
            || get(&self.tracks.clearances, begin.studless_tops).is_none()
        {
            return UNKNOWN_CLEARANCE;
        }
        let (Some(floats), Some(words)) = (
            self.floats.get(..ENDS_FLOATS),
            self.words.get(..begin.words),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let (Some(final_coefficients), Some(algebraic)) = (
            coefficients(&floats[2..]),
            algebraic_of(words, floats[2 + COEFFICIENTS]),
        ) else {
            return BAD_TRACK_STAGING;
        };
        if begin.start_heading as usize >= HEADINGS || begin.final_heading as usize >= HEADINGS {
            return BAD_TRACK_STAGING;
        }
        if !names_frames_within(&algebraic, frames) {
            return FRAME_NOT_IN_KIT;
        }
        let ends = ClosureEnds {
            start_heading: begin.start_heading as usize,
            origin_x: floats[0],
            origin_z: floats[1],
            final_coefficients,
            final_heading: begin.final_heading as usize,
            start_owner: begin.start_owner,
            goal_owner: begin.goal_owner,
        };
        let job = Job {
            kit: begin.kit,
            clearance: begin.clearance,
            studless_tops: begin.studless_tops,
            closure: ClearClosure::new(ends, algebraic),
        };
        slot(&mut self.tracks.jobs, job)
    }

    pub fn closure_drop(&mut self, handle: u32) {
        if let Some(entry) = self.tracks.jobs.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn closure_answer(&mut self, handle: u32, supported: bool) -> i32 {
        match self
            .tracks
            .jobs
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        {
            None => UNKNOWN_CLOSURE,
            Some(job) => {
                if job.closure.answer(supported) {
                    0
                } else {
                    NOTHING_ASKED
                }
            }
        }
    }

    pub fn closure_advance(&mut self, handle: u32, budget: u32) -> i32 {
        let Tracks {
            clearances,
            kits,
            jobs,
            ..
        } = &mut self.tracks;
        let Some(job) = jobs.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_CLOSURE;
        };
        let Some(kit) = get(kits, job.kit) else {
            return UNKNOWN_KIT;
        };
        let (Some(clearance), Some(studless_tops)) = (
            get(clearances, job.clearance),
            get(clearances, job.studless_tops),
        ) else {
            return UNKNOWN_CLEARANCE;
        };
        let mut left = budget;
        let step = job
            .closure
            .advance(kit, clearance, studless_tops, &mut left);
        self.out.clear();
        match step {
            Step::Pending => CLOSURE_PENDING,
            Step::NeedSupport(query) => {
                self.out
                    .extend_from_slice(&[u32::from(query.frame), u32::from(query.heading)]);
                self.out
                    .extend(query.coefficients.iter().map(|&c| c as i32 as u32));
                self.out.push(left);
                CLOSURE_NEEDS_SUPPORT
            }
            Step::Done(Outcome::Exact(moves)) => {
                self.out.push(moves.len() as u32);
                self.out.extend(moves.iter().map(|&frame| u32::from(frame)));
                CLOSURE_EXACT
            }
            Step::Done(Outcome::Blocked(blocker)) => {
                self.out.push(blocker as u32);
                CLOSURE_BLOCKED
            }
            Step::Done(Outcome::Limit) => CLOSURE_LIMIT,
            Step::Done(Outcome::Refused(_)) => CELL_OUT_OF_RANGE,
        }
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_insertions(
    mode: u32,
    through: u32,
    liftable: u32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| state.track_insertions(mode, through, liftable, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_ladder(sidings: u32, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_ladder(sidings, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_new() -> i32 {
    STATE.with_borrow_mut(State::clearance_new)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.clearance_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_count(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.clearance_count(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_truncate(handle: u32, count: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.clearance_truncate(handle, count))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_clearance_add(handle: u32, outlines: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.clearance_add(handle, outlines, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_studded_rest(
    studless_tops: u32,
    floats: usize,
    studs: usize,
) -> i32 {
    STATE.with_borrow(|state| state.track_studded_rest(studless_tops, floats, studs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_kit_new(frames: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_kit_new(frames, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_kit_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.track_kit_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_end_miss(
    held_heading: i32,
    held_plates: i32,
    open_heading: i32,
    open_plates: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.track_end_miss([held_heading, held_plates], [open_heading, open_plates])
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_fit_miss(
    anchor_heading: i32,
    entry_heading: i32,
    straight_studs: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.track_fit_miss(anchor_heading, entry_heading, straight_studs)
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_begin(
    kit: u32,
    clearance: u32,
    studless_tops: u32,
    start_heading: u32,
    final_heading: u32,
    start_owner: i32,
    goal_owner: i32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.closure_begin(Begin {
            kit,
            clearance,
            studless_tops,
            start_heading,
            final_heading,
            start_owner,
            goal_owner,
            words,
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_advance(handle: u32, budget: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_advance(handle, budget))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_answer(handle: u32, supported: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_answer(handle, supported != 0))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.closure_drop(handle));
}
