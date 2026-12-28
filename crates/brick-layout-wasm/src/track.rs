use brick_geom::cover::{Cover, Rect as CoverRect};
use brick_layout::carry::{tables_holding, TableSubject};
use brick_layout::table_seam::Seam;
use brick_math::zeta16::Pose16;
use lug_engine::track::branch_side::{
    same_side_branches, straight_run, BranchChoice, LaidRuns, Point, StrokeSide, NO_PARTNER,
};
use lug_engine::track::plan_room::{laid_room, on_one_table};
use lug_engine::track::plan_track::{
    laid_findings, laid_outline_reach, laid_place, laid_reach, laid_run_moves, laid_seams,
    Axis as PlanAxis, Edge as PlanEdge, LaidPiece, MoveFinding, Outline as PlanOutline,
    OutlineEdge as PlanOutlineEdge, PlanRegion, Reach as PlanReach, Rect as PlanRect, RunMoves,
};
use lug_engine::track::polygon::{edge_normals, outline_box, Polygon, MIN_POLYGON_POINTS};
use lug_engine::track::table_drag::{moved_marks, EndPiece};
use lug_engine::track::{
    beside_sites, branch_end, descent_count, end_fit, fit_miss, plan_descent, rail_meetings,
    rests_on_studded_top, run_clear, yard_ladder, Algebraic, ArrangedPiece, Arrangement,
    BesideCandidate, BesideEnd, BesidePiece, BesideRole, BesideRoute, BesideSite, BranchAim,
    BranchEnd, ClearClosure, Clearance, ClosureEnds, DescentError, DescentStart, EndAt, EndRail,
    Entry, Exchange, Frame, InsertionEnd, InsertionPlacement, Insertions, KitFrames, LaidAt,
    LaidTrackPiece, ModelAt, ModelEnd, Outcome, OuterChoice, OuterLoopKit, OuterLoops,
    OuterRefusal, PieceMove, Placed, RailFit, SeamFrame, SeamKit, SeamLine, SeamScene, Step,
    StraightThrough, SupportQuery, Turnout, WidePose, DESCENT_CANDIDATES, HEADINGS,
};

use crate::network::{pose_of, position_of, POSE_WORDS, POSITION_WORDS};
use crate::state::{OverAim, State};
use crate::STATE;

pub const AIM_OPEN_GROUND: u32 = 0;
pub const AIM_LAID_TRACK: u32 = 1;
pub const AIM_OPEN_END: u32 = 2;
pub const BRANCH_KEEP: i32 = 0;
pub const BRANCH_DROP: i32 = 1;
pub const END_FIT_NONE: i32 = 0;
pub const FIT_MISS_NONE: i32 = 0;
pub const FIT_MISS_FOUND: i32 = 1;
pub const CLOSURE_EXACT: i32 = 0;
pub const CLOSURE_BLOCKED: i32 = 1;
pub const CLOSURE_LIMIT: i32 = 2;
pub const CLOSURE_NEEDS_SUPPORT: i32 = 3;
pub const CLOSURE_PENDING: i32 = 4;
pub const CLOSURE_NEEDS_CLEARING: i32 = 5;
const CLEARING_ASKED: u32 = 1;
pub const UNKNOWN_CLEARANCE: i32 = -40;
pub const UNKNOWN_KIT: i32 = -41;
pub const UNKNOWN_CLOSURE: i32 = -42;
pub use crate::state::BAD_TRACK_STAGING;
pub const CELL_OUT_OF_RANGE: i32 = -44;
pub const NOTHING_ASKED: i32 = -45;
pub const FRAME_NOT_IN_KIT: i32 = -46;
pub const ODD_OUTLINE: i32 = -47;
pub const OUTER_LOOP_NONE: i32 = 0;
pub const OUTER_LOOP_WONT_CLOSE: i32 = -182;
pub const OUTER_LOOP_NO_SPACING: i32 = -183;
pub const OUTER_LOOP_UNEVEN_SIDE: i32 = -184;
pub const OUTER_LOOP_OFF_LATTICE: i32 = -185;

const COEFFICIENTS: usize = 8;
pub(crate) const KIT_HEADER_FLOATS: usize = 2 + 2 * COEFFICIENTS;
pub(crate) const ENTRY_FLOATS: usize = COEFFICIENTS + 1;
pub(crate) const FRAME_FLOATS: usize = COEFFICIENTS + 2 + HEADINGS * 4;
pub(crate) const ENDS_FLOATS: usize = 2 + COEFFICIENTS + 1;
pub(crate) const NO_RUN: u32 = u32::MAX;
const BESIDE_STANDING: u32 = 0;
const BESIDE_TURNOUT: u32 = 0;
const BESIDE_CROSSING: u32 = 1;
const BESIDE_LIFTABLE: u32 = 1;
const BESIDE_ATTACHED: u32 = 2;
const BESIDE_REACHED: u32 = 3;
const RUN_MIN_WORDS: usize = 1;
const SEAM_FLOATS: usize = 4;
const SEAM_POSE_FLOATS: usize = COEFFICIENTS + 1;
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

pub(crate) struct Job {
    pub(crate) kit: u32,
    pub(crate) clearance: u32,
    pub(crate) studless_tops: u32,
    pub(crate) work: Work,
    pub(crate) saved: lug_engine::track::ClearanceTail,
}

pub(crate) enum Work {
    Closure(ClearClosure),
    Drag(crate::drag::Drag),
}

#[derive(Default)]
pub struct Tracks {
    pub(crate) clearances: Vec<Option<Clearance>>,
    pub(crate) kits: Vec<Option<KitFrames>>,
    pub(crate) jobs: Vec<Option<Job>>,
    pub(crate) query: crate::drag::QueryScratch,
    pub(crate) seam_kits: Vec<Option<SeamKit>>,
    pub(crate) seam_of_kit: Vec<Option<u32>>,
    pub(crate) seams: Vec<SeamLine>,
    pub(crate) siding_drag: Option<[f64; 2]>,
    pub(crate) ramps: lug_engine::track::ramp_rest::RampScene,
    pub(crate) ramp_covering: Vec<i32>,
    pub(crate) insertions: Option<Insertions>,
    pub(crate) outer_loops: OuterLoops,
    pub(crate) stroke_lines: lug_engine::track::stroke_lines::StrokeLines,
    pub(crate) held_models: lug_engine::track::held_models::HeldModels,
}

pub(crate) fn taken<T>(
    slots: &mut [Option<T>],
    first: u32,
    second: u32,
) -> Option<(&mut T, &mut T)> {
    let (a, b) = (first as usize, second as usize);
    if a == b || a >= slots.len() || b >= slots.len() {
        return None;
    }
    if a < b {
        let (low, high) = slots.split_at_mut(b);
        Some((low.get_mut(a)?.as_mut()?, high.first_mut()?.as_mut()?))
    } else {
        let (low, high) = slots.split_at_mut(a);
        Some((high.first_mut()?.as_mut()?, low.get_mut(b)?.as_mut()?))
    }
}

pub const INSERTIONS_PREPARE: u32 = 0;
pub const INSERTIONS_QUERY: u32 = 1;
pub const INSERTIONS_STRAIGHT: u32 = 2;
pub const INSERTIONS_MODEL_QUERY: u32 = 3;
const NO_OFF_JOINT: u32 = u32::MAX;

pub(crate) fn slot<T>(slots: &mut Vec<Option<T>>, value: T) -> i32 {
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

pub(crate) fn get<T>(slots: &[Option<T>], handle: u32) -> Option<&T> {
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
    let entries = &floats[at..];
    if entries.len() != frames * ENTRY_FLOATS {
        return None;
    }
    for (frame, staged) in built.iter_mut().zip(entries.as_chunks::<ENTRY_FLOATS>().0) {
        frame.entry = Entry {
            coefficients: coefficients(staged)?,
            heading: staged[COEFFICIENTS] as i32,
        };
    }
    Some(KitFrames {
        frames: built,
        max_step_ldu: header[0],
        min_length_ldu: header[1],
        basis_x: coefficients(&header[2..])?,
        basis_z: coefficients(&header[2 + COEFFICIENTS..])?,
        pieces_left: Default::default(),
    })
}

fn seam_pose(floats: &[f64]) -> Option<Pose16> {
    let block = floats.get(..SEAM_POSE_FLOATS)?;
    if block.iter().any(|v| v.fract() != 0.0) {
        return None;
    }
    let mut position = [0i64; COEFFICIENTS];
    for (slot, value) in position.iter_mut().zip(block) {
        *slot = *value as i64;
    }
    Some(Pose16::new(position, block[COEFFICIENTS] as i64))
}

struct SeamReader<'a> {
    floats: &'a [f64],
    at: usize,
}

impl SeamReader<'_> {
    fn next(&mut self) -> Option<f64> {
        let value = *self.floats.get(self.at)?;
        self.at += 1;
        Some(value)
    }

    fn whole(&mut self) -> Option<i64> {
        let value = self.next()?;
        (value.is_finite() && value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0)
            .then_some(value as i64)
    }

    fn count(&mut self) -> Option<usize> {
        let value = self.next()?;
        (value >= 0.0 && value.fract() == 0.0).then_some(value as usize)
    }

    fn pose(&mut self) -> Option<Pose16> {
        let pose = seam_pose(self.floats.get(self.at..)?)?;
        self.at += SEAM_POSE_FLOATS;
        Some(pose)
    }
}

fn seam_kit_of(floats: &[f64]) -> Option<SeamKit> {
    let mut read = SeamReader { floats, at: 0 };
    let count = read.count()?;
    let mut frames = Vec::with_capacity(count);
    for _ in 0..count {
        let entry = read.pose()?;
        let exit = read.pose()?;
        let units_per_ldu = read.whole()?;
        let point_count = read.count()?;
        let edge_count = read.count()?;
        let end_count = read.count()?;
        let mut points = Vec::with_capacity(point_count);
        for _ in 0..point_count {
            points.push([read.whole()?, read.whole()?]);
        }
        let mut edges = Vec::with_capacity(edge_count);
        for _ in 0..edge_count {
            edges.push(PlanOutlineEdge {
                from: read.count()?,
                to: read.count()?,
                weight: i32::try_from(read.whole()?).ok()?,
            });
        }
        let mut ends = Vec::with_capacity(end_count);
        for _ in 0..end_count {
            ends.push(read.pose()?);
        }
        let outline = PlanOutline {
            units_per_ldu,
            points,
            edges,
            ends,
        };
        if !outline.coherent() {
            return None;
        }
        frames.push(SeamFrame {
            entry,
            exit,
            outline,
        });
    }
    (read.at == floats.len()).then_some(SeamKit::new(frames))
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

fn algebraic_of(
    words: &[u32],
    fewest_pieces: f64,
    arc_left_ldu: f64,
    consumed: &mut usize,
) -> Option<Algebraic> {
    let at = consumed;
    *at = 0;
    let run = if *words.first()? == NO_RUN {
        *at = 1;
        None
    } else {
        Some(run_of(words, at)?)
    };
    let count = *words.get(*at)? as usize;
    *at += 1;
    if count > (words.len() - *at) / RUN_MIN_WORDS {
        return None;
    }
    let mut within_turns = Vec::with_capacity(count);
    for _ in 0..count {
        within_turns.push(run_of(words, at)?);
    }
    Some(Algebraic {
        run,
        fewest_pieces,
        within_turns,
        arc_left_ldu,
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
    pub arc_left_ldu: f64,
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

const STROKE_SIDE_FLOATS: usize = 5;
const BRANCH_CHOICE_FLOATS: usize = 12;

fn point_at(floats: &[f64], at: usize) -> Point {
    [floats[at], floats[at + 1]]
}

fn branch_side_input(floats: &[f64]) -> Option<(StrokeSide, Vec<BranchChoice>)> {
    let header = floats.get(..STROKE_SIDE_FLOATS)?;
    let rest = &floats[STROKE_SIDE_FLOATS..];
    if !rest.len().is_multiple_of(BRANCH_CHOICE_FLOATS) {
        return None;
    }
    let stroke = StrokeSide {
        side: point_at(header, 0),
        travel: point_at(header, 2),
    };
    let merges = header[4] != 0.0;
    let mut choices = Vec::with_capacity(rest.len() / BRANCH_CHOICE_FLOATS);
    for at in (0..rest.len()).step_by(BRANCH_CHOICE_FLOATS) {
        let c = &rest[at..at + BRANCH_CHOICE_FLOATS];
        let (entry, exit) = (point_at(c, 6), point_at(c, 8));
        choices.push(BranchChoice {
            line_from: point_at(c, 0),
            line_to: point_at(c, 2),
            free: point_at(c, 4),
            entry: if merges { exit } else { entry },
            exit: if merges { entry } else { exit },
            cost: c[10],
            clear: c[11] != 0.0,
        });
    }
    Some((stroke, choices))
}

const RUN_HEADER_WORDS: usize = 3;
const RUN_PLACEMENT_HEADER: usize = 2;

fn straight_run_of(words: &[u32]) -> Option<Vec<u32>> {
    let &[start, placements, ends] = words.get(..RUN_HEADER_WORDS)? else {
        return None;
    };
    let (placements, ends) = (placements as usize, ends as usize);
    if start as usize >= placements || placements > words.len() {
        return None;
    }
    let mut end_start = Vec::with_capacity(placements + 1);
    let mut straight = Vec::with_capacity(placements);
    let mut at = RUN_HEADER_WORDS;
    for _ in 0..placements {
        let header = words.get(at..at.checked_add(RUN_PLACEMENT_HEADER)?)?;
        end_start.push(header[0]);
        let routes = header[1] as usize;
        at += RUN_PLACEMENT_HEADER;
        let block = words.get(at..at.checked_add(routes.checked_mul(POSE_WORDS)?)?)?;
        straight.push(
            block
                .as_chunks::<POSE_WORDS>()
                .0
                .iter()
                .map(|pose| pose_of(pose))
                .collect::<Option<Vec<_>>>()?,
        );
        at += block.len();
    }
    end_start.push(*words.get(at)?);
    let partner_at = at + 1;
    let owner_at = partner_at.checked_add(ends)?;
    if words.len() != owner_at.checked_add(ends)? {
        return None;
    }
    let end_partner = &words[partner_at..owner_at];
    let end_placement = &words[owner_at..];
    let ordered = end_start.windows(2).all(|pair| pair[0] <= pair[1])
        && end_start[placements] as usize == ends;
    let joined = end_partner
        .iter()
        .all(|&partner| partner == NO_PARTNER || (partner as usize) < ends);
    if !ordered || !joined {
        return None;
    }
    Some(straight_run(
        &LaidRuns {
            end_start: &end_start,
            end_partner,
            end_placement,
            straight: &straight,
        },
        start,
    ))
}

const UNMATCHED: u32 = 0;
const SWAPPED: u32 = 1;
const SWAP_WORDS: usize = 1 + POSE_WORDS + 2;

const SWAP_MIRRORED: u32 = 1;

struct SwapInput {
    fresh_ends: Vec<WidePose>,
    laid_ends: Vec<WidePose>,
    laid: Vec<LaidAt>,
    mirrored: bool,
}

impl Staged<'_> {
    fn signed(&mut self) -> Option<i32> {
        let word = *self.words.get(self.at)?;
        self.at += 1;
        Some(i32::from_ne_bytes(word.to_ne_bytes()))
    }

    fn wide(&mut self) -> Option<WidePose> {
        self.pose().map(|pose| WidePose::of(&pose))
    }

    fn ends(&mut self) -> Option<Vec<WidePose>> {
        let count = self.word()?;
        if count > (self.words.len() - self.at) / POSE_WORDS {
            return None;
        }
        (0..count).map(|_| self.wide()).collect()
    }

    fn laid_at(&mut self) -> Option<LaidAt> {
        Some(LaidAt {
            placement: self.wide()?,
            y_plates: self.signed()?,
            rise: self.signed()?,
        })
    }
}

fn swap_input(words: &[u32]) -> Option<SwapInput> {
    let mut staged = Staged { words, at: 0 };
    let fresh_ends = staged.ends()?;
    let laid_ends = staged.ends()?;
    let count = staged.word()?;
    if count > (words.len() - staged.at) / (POSE_WORDS + 2) {
        return None;
    }
    let laid = (0..count)
        .map(|_| staged.laid_at())
        .collect::<Option<Vec<LaidAt>>>()?;
    let mirrored = match words.get(staged.at..)? {
        [] => false,
        [SWAP_MIRRORED] => true,
        _ => return None,
    };
    Some(SwapInput {
        fresh_ends,
        laid_ends,
        laid,
        mirrored,
    })
}

fn push_laid(out: &mut Vec<u32>, laid: &LaidAt) -> Option<()> {
    out.push(SWAPPED);
    for &coefficient in &laid.placement.position {
        let bits = u64::from_ne_bytes(i64::try_from(coefficient).ok()?.to_ne_bytes());
        out.push(bits as u32);
        out.push((bits >> 32) as u32);
    }
    out.push(u32::from_ne_bytes(
        i32::try_from(laid.placement.heading).ok()?.to_ne_bytes(),
    ));
    out.push(u32::from_ne_bytes(laid.y_plates.to_ne_bytes()));
    out.push(u32::from_ne_bytes(laid.rise.to_ne_bytes()));
    Some(())
}

fn end_rails(text: &str, count: usize) -> Option<Vec<EndRail>> {
    let mut tokens = text.split_ascii_whitespace();
    let mut rails = Vec::new();
    for _ in 0..count {
        let inner = tokens.next()?;
        let outer = tokens.next()?;
        let riders = tokens.next()?;
        rails.push(EndRail::read(inner, outer, riders)?);
    }
    tokens.next().is_none().then_some(rails)
}

const STRAIGHT_NONE: u32 = 0;
const STRAIGHT_LEVEL: u32 = 1;
const STRAIGHT_RAMP: u32 = 2;

fn outer_loop_input(
    words: &[u32],
) -> Option<(Vec<Vec<Pose16>>, OuterLoopKit, Vec<LaidTrackPiece>)> {
    let mut staged = Staged { words, at: 0 };
    let pieces = (0..staged.word()?)
        .map(|_| (0..staged.word()?).map(|_| staged.pose()).collect())
        .collect::<Option<Vec<Vec<Pose16>>>>()?;
    let mut turnout = || {
        Some(Turnout {
            piece: staged.word()?,
            points: staged.word()?,
            straight: staged.word()?,
            branch: staged.word()?,
        })
    };
    let first = turnout()?;
    let mirror = turnout()?;
    let moves = (0..staged.word()?)
        .map(|_| staged.piece_move())
        .collect::<Option<Vec<PieceMove>>>()?;
    let [straight, left, right] = moves[..] else {
        return None;
    };
    let laid = (0..staged.word()?)
        .map(|_| {
            let piece = staged.word()?;
            let placement = staged.pose()?;
            let plates = (staged.word()? as u32).cast_signed();
            let mut frame_ldu = [0.0; 2];
            for offset in &mut frame_ldu {
                let low = u64::from(staged.word()? as u32);
                let high = u64::from(staged.word()? as u32);
                *offset = f64::from_bits(low | (high << 32));
            }
            Some(LaidTrackPiece {
                piece,
                placement,
                plates,
                frame_ldu,
            })
        })
        .collect::<Option<Vec<LaidTrackPiece>>>()?;
    (staged.at == words.len()).then_some((
        pieces,
        OuterLoopKit {
            straight,
            left,
            right,
            turnout: first,
            mirror,
        },
        laid,
    ))
}

impl State {
    pub fn track_swap(&mut self, words: usize) -> i32 {
        let Some(input) = self.words.get(..words).and_then(swap_input) else {
            return BAD_TRACK_STAGING;
        };
        let exchange = Exchange {
            laid_ends: &input.laid_ends,
            fresh_ends: &input.fresh_ends,
        };
        self.out.clear();
        for laid in &input.laid {
            let swapped = if input.mirrored {
                exchange.mirrored(laid)
            } else {
                exchange.swap(laid)
            };
            match swapped {
                Some(swapped) => {
                    if push_laid(&mut self.out, &swapped).is_none() {
                        return BAD_TRACK_STAGING;
                    }
                }
                None => self.out.resize(self.out.len() + SWAP_WORDS, UNMATCHED),
            }
        }
        i32::try_from(input.laid.len()).unwrap_or(BAD_TRACK_STAGING)
    }

    pub fn track_rail_meetings(&mut self, rails: usize, text: usize) -> i32 {
        let Some(ends) = self
            .staged_text(text)
            .and_then(|staged| end_rails(staged, rails))
        else {
            return BAD_TRACK_STAGING;
        };
        rail_meetings(&ends, &mut self.out);
        i32::try_from(ends.len()).unwrap_or(i32::MAX)
    }
}

struct Floats<'a> {
    floats: &'a [f64],
    at: usize,
}

impl Floats<'_> {
    fn float(&mut self) -> Option<f64> {
        let value = *self.floats.get(self.at)?;
        self.at += 1;
        Some(value)
    }

    fn rect(&mut self) -> Option<PlanRect> {
        Some(PlanRect {
            min_x: self.float()?,
            min_z: self.float()?,
            max_x: self.float()?,
            max_z: self.float()?,
        })
    }

    fn edge(&mut self) -> Option<PlanEdge> {
        let along = match self.float()? {
            0.0 => PlanAxis::X,
            1.0 => PlanAxis::Z,
            _ => return None,
        };
        Some(PlanEdge {
            along,
            line: self.float()?,
            from: self.float()?,
            to: self.float()?,
        })
    }

    fn whole(&mut self) -> Option<i64> {
        let value = self.float()?;
        (value.fract() == 0.0 && value.abs() <= MOST_WHOLE_FLOAT).then_some(value as i64)
    }
}

const MOST_WHOLE_FLOAT: f64 = 9_007_199_254_740_991.0;

fn repeated<T>(count: usize, mut read: impl FnMut() -> Option<T>) -> Option<Vec<T>> {
    (0..count).map(|_| read()).collect()
}

const PLAN_FINDINGS: usize = 0;
const PLAN_SEAMS: usize = 1;
const PLAN_REACH: usize = 2;
const PLAN_ONE_TABLE: usize = 3;
const PLAN_PLACE: usize = 4;
const PLAN_TABLES: usize = 5;
const PLAN_MARKS: usize = 6;
const PLAN_RUN_MOVES: usize = 11;

struct PlanInput {
    asks: usize,
    regions: Vec<PlanRegion>,
    outlines: Vec<PlanOutline>,
    pieces: Vec<LaidPiece>,
    words_read: usize,
    floats_read: usize,
}

fn plan_outline(words: &mut Staged<'_>, floats: &mut Floats<'_>) -> Option<PlanOutline> {
    let points = words.word()?;
    let edges = words.word()?;
    let ends = words.word()?;
    let outline = PlanOutline {
        units_per_ldu: floats.whole()?,
        points: repeated(points, || Some([floats.whole()?, floats.whole()?]))?,
        edges: repeated(edges, || {
            Some(PlanOutlineEdge {
                from: words.word()?,
                to: words.word()?,
                weight: u32::try_from(words.word()?).ok()? as i32,
            })
        })?,
        ends: repeated(ends, || words.pose())?,
    };
    outline.coherent().then_some(outline)
}

fn plan_region(words: &mut Staged<'_>, floats: &mut Floats<'_>) -> Option<PlanRegion> {
    let tables = words.word()?;
    let obstacles = words.word()?;
    let seams = words.word()?;
    let free = words.word()?;
    let reaches = words.word()? != 0;
    let walls = words.word()?;
    let room = floats.rect()?;
    let overhang_ldu = floats.float()?;
    let limit_ldu = floats.float()?;
    let reach_free = repeated(free, || floats.edge())?;
    Some(PlanRegion {
        room,
        tables: repeated(tables, || floats.rect())?,
        obstacles: repeated(obstacles, || floats.rect())?,
        seams: repeated(seams, || floats.edge())?,
        walls: repeated(walls, || floats.rect())?,
        overhang_ldu,
        reach: reaches.then_some(PlanReach {
            limit_ldu,
            free: reach_free,
        }),
    })
}

fn plan_input(words: &[u32], floats: &[f64]) -> Option<PlanInput> {
    let mut words = Staged { words, at: 0 };
    let mut floats = Floats { floats, at: 0 };
    let outline_count = words.word()?;
    let piece_count = words.word()?;
    let region_count = words.word()?;
    let asks = words.word()?;
    let outlines = repeated(outline_count, || plan_outline(&mut words, &mut floats))?;
    let pieces = repeated(piece_count, || {
        Some(LaidPiece {
            outline: words.word()?,
            pose: words.pose()?,
            bounds: floats.rect()?,
            offset_ldu: [floats.float()?, floats.float()?],
        })
    })?;
    let regions = repeated(region_count, || plan_region(&mut words, &mut floats))?;
    Some(PlanInput {
        regions,
        outlines,
        pieces,
        asks,
        words_read: words.at,
        floats_read: floats.at,
    })
}

fn plan_tables(input: &PlanInput, words: &[u32], floats: &[f64]) -> Option<Vec<u32>> {
    let [region] = input.regions.as_slice() else {
        return None;
    };
    let mut words = Staged {
        words: words.get(input.words_read..)?,
        at: 0,
    };
    let mut floats = Floats {
        floats: floats.get(input.floats_read..)?,
        at: 0,
    };
    let carrying = match words.word()? {
        0 => false,
        1 => true,
        _ => return None,
    };
    let count = words.word()?;
    let on_track = if input.pieces.is_empty() {
        Vec::new()
    } else {
        lug_engine::track::plan_track::tables_under_pieces(region, &input.outlines, &input.pieces)?
    };
    let array = |r: PlanRect| [r.min_x, r.min_z, r.max_x, r.max_z];
    let mut subjects = Vec::new();
    for _ in 0..count {
        let footing_count = words.word()?;
        let kind = words.word()?;
        let start = words.word()?;
        let end = words.word()?;
        let anchor = [floats.float()?, floats.float()?];
        let footing = repeated(footing_count, || floats.rect())?
            .into_iter()
            .map(array)
            .collect();
        let min_x = floats.float()?;
        floats.float()?;
        let min_z = floats.float()?;
        let max_x = floats.float()?;
        floats.float()?;
        let max_z = floats.float()?;
        let fallback = match kind {
            0 | 3 => Some([min_x, min_z, max_x, max_z]),
            1 | 2 => None,
            _ => return None,
        };
        if start > end {
            return None;
        }
        let covered_tables = on_track
            .get(start..end)?
            .iter()
            .flatten()
            .copied()
            .collect();
        subjects.push(TableSubject {
            anchor,
            footing,
            fallback,
            covered_tables,
        });
    }
    if words.at != words.words.len() || floats.at != floats.floats.len() {
        return None;
    }
    let tables: Vec<_> = region.tables.iter().copied().map(array).collect();
    Some(tables_holding(
        &tables,
        region.overhang_ldu,
        &subjects,
        carrying,
    ))
}

fn cover_of(tables: &[PlanRect]) -> Cover {
    Cover::new(
        tables
            .iter()
            .map(|table| CoverRect {
                min_x: table.min_x,
                min_z: table.min_z,
                max_x: table.max_x,
                max_z: table.max_z,
            })
            .collect(),
    )
}

struct Footing<'a> {
    rects: &'a [[f64; 4]],
    subjects: Vec<CoverRect>,
}

impl Footing<'_> {
    fn crosses_seam(&self, region: &PlanRegion, slack: f64) -> bool {
        region.seams.iter().any(|seam| {
            let axis = f64::from(u8::from(seam.along == PlanAxis::Z));
            Seam::of_edge([axis, seam.line, seam.from, seam.to]).is_crossed_by(self.rects, slack)
        })
    }
}

fn plan_run_moves(input: &PlanInput, words: &[u32], floats: &[f64]) -> Option<Vec<u32>> {
    let [region] = input.regions.as_slice() else {
        return None;
    };
    let (&[along, nearest_only], counts) = words.get(input.words_read..)?.split_first_chunk()?;
    let along = match along {
        0 => PlanAxis::X,
        1 => PlanAxis::Z,
        _ => return None,
    };
    let (&slack, mut tail) = floats.get(input.floats_read..)?.split_first()?;
    let mut footings = Vec::with_capacity(counts.len());
    for &count in counts {
        let (rects, rest) = tail.split_at_checked((count as usize).checked_mul(4)?)?;
        tail = rest;
        let rects = rects.as_chunks::<4>().0;
        let subjects = rects
            .iter()
            .map(|&[min_x, min_z, max_x, max_z]| CoverRect {
                min_x,
                min_z,
                max_x,
                max_z,
            })
            .collect();
        footings.push(Footing { rects, subjects });
    }
    let overhang = region.overhang_ldu;
    let mut here = cover_of(&region.tables);
    let mut standing: Vec<&Footing> = footings
        .iter()
        .filter(|footing| !here.overhangs(&footing.subjects, overhang))
        .collect();
    let judge = |moved: &PlanRegion| {
        if footings
            .iter()
            .any(|footing| footing.crosses_seam(moved, slack))
        {
            return MoveFinding::CrossesSeam;
        }
        if standing.is_empty() {
            return MoveFinding::Fits;
        }
        let mut tables = cover_of(&moved.tables);
        match standing
            .iter()
            .position(|footing| tables.overhangs(&footing.subjects, overhang))
        {
            Some(k) => {
                standing.swap(0, k);
                MoveFinding::OffTables
            }
            None => MoveFinding::Fits,
        }
    };
    let asked = RunMoves {
        along,
        nearest_only: nearest_only != 0,
        moves: tail,
    };
    laid_run_moves(region, &input.outlines, &input.pieces, asked, judge)
        .map(|found| found.into_iter().map(|finding| finding as u32).collect())
}

fn plan_marks(input: &PlanInput, words: &[u32], floats: &[f64]) -> Option<Vec<u32>> {
    let mut words = Staged {
        words: words.get(input.words_read..)?,
        at: 0,
    };
    let mut floats = Floats {
        floats: floats.get(input.floats_read..)?,
        at: 0,
    };
    let translation = [floats.float()?, floats.float()?];
    let mark_count = floats.whole()?;
    let marks = repeated(usize::try_from(mark_count).ok()?, || {
        Some([floats.float()?, floats.float()?])
    })?;
    let count = words.word()?;
    let mut pieces = Vec::new();
    for _ in 0..count {
        let moving = match words.word()? {
            0 => false,
            1 => true,
            _ => return None,
        };
        let connectors = words.word()?;
        let placement = words.pose()?;
        let connectors = repeated(connectors, || words.pose())?;
        pieces.push(EndPiece {
            placement,
            connectors,
            frame: [floats.float()?, floats.float()?],
            moving,
        });
    }
    if words.at != words.words.len() || floats.at != floats.floats.len() {
        return None;
    }
    moved_marks(&marks, translation, &pieces)
}

fn word_signed(word: usize) -> i32 {
    i32::from_ne_bytes((word as u32).to_ne_bytes())
}

fn routes_of(staged: &mut Staged<'_>) -> Option<Vec<BesideRoute>> {
    let count = staged.word()?;
    let mut routes = Vec::with_capacity(count.min(staged.words.len()));
    for _ in 0..count {
        routes.push(BesideRoute {
            from: staged.word()?,
            to: staged.word()?,
        });
    }
    Some(routes)
}

fn routes_within(routes: &[BesideRoute], ends: usize) -> bool {
    routes
        .iter()
        .all(|route| route.from < ends && route.to < ends)
}

fn beside_input(words: &[u32]) -> Option<(Vec<BesidePiece>, Vec<BesideCandidate>)> {
    let mut staged = Staged { words, at: 0 };
    let piece_count = staged.word()?;
    let candidate_count = staged.word()?;
    let mut end_total = 0usize;
    let mut pieces = Vec::with_capacity(piece_count.min(words.len()));
    for _ in 0..piece_count {
        let liftable = staged.word()? != 0;
        let routes = routes_of(&mut staged)?;
        let count = staged.word()?;
        let mut ends = Vec::with_capacity(count.min(words.len()));
        for _ in 0..count {
            let pose = staged.pose()?;
            let y_plates = word_signed(staged.word()?);
            let frame = u32::try_from(staged.word()?).ok()?;
            let partner = u32::try_from(staged.word()?).ok()?;
            ends.push(BesideEnd {
                pose,
                y_plates,
                frame,
                partner: (partner != NO_PARTNER).then_some(partner as usize),
            });
        }
        if !routes_within(&routes, ends.len()) {
            return None;
        }
        end_total += ends.len();
        pieces.push(BesidePiece {
            liftable,
            ends,
            routes,
        });
    }
    let mut candidates = Vec::with_capacity(candidate_count.min(words.len()));
    for _ in 0..candidate_count {
        let routes = routes_of(&mut staged)?;
        let count = staged.word()?;
        let mut ends = Vec::with_capacity(count.min(words.len()));
        for _ in 0..count {
            ends.push(staged.pose()?);
        }
        if !routes_within(&routes, ends.len()) {
            return None;
        }
        candidates.push(BesideCandidate { ends, routes });
    }
    let partners_known = pieces
        .iter()
        .flat_map(|piece| &piece.ends)
        .all(|end| end.partner.is_none_or(|partner| partner < end_total));
    (partners_known && staged.at == words.len()).then_some((pieces, candidates))
}

fn push_pose(out: &mut Vec<u32>, pose: &Pose16) {
    for &coefficient in &pose.position {
        let bits = coefficient.cast_unsigned();
        out.push(bits as u32);
        out.push((bits >> 32) as u32);
    }
    out.push(pose.heading as u32);
}

fn role_word(role: BesideRole) -> u32 {
    match role {
        BesideRole::Turnout => BESIDE_TURNOUT,
        BesideRole::Crossing => BESIDE_CROSSING,
    }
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
    let total: usize = placements
        .iter()
        .map(|placement| placement.ends.len())
        .sum();
    let partners = placements.iter().flat_map(|placement| &placement.ends);
    if partners.into_iter().any(|end| end.partner >= total as i64) {
        return None;
    }
    Some(Insertions::new(placements))
}

fn insertion_fit(staged: &mut Staged<'_>) -> Option<RailFit> {
    Some(RailFit {
        system: staged.word()? as u32,
        rail: staged.word()? as u32,
    })
}

fn insertion_arrangement(staged: &mut Staged<'_>, model: bool) -> Option<Arrangement> {
    let count = staged.word()?;
    let mut ends = Vec::new();
    let mut model_ends = Vec::new();
    for _ in 0..count {
        ends.push(staged.pose()?);
        if model {
            model_ends.push(ModelEnd {
                fit: insertion_fit(staged)?,
                y_plates: staged.word()? as u32 as i32,
            });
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
        model_ends: model.then_some(model_ends),
    })
}

impl State {
    pub fn track_join_targets(&mut self, selected: u32, words: usize) -> i32 {
        let Some(rest) = self.words.get(..words) else {
            return BAD_TRACK_STAGING;
        };
        let Some(curve) = position_of(rest) else {
            return BAD_TRACK_STAGING;
        };
        let rest = &rest[POSITION_WORDS..];
        if !rest.len().is_multiple_of(POSE_WORDS) {
            return BAD_TRACK_STAGING;
        }
        let Some(ends) = rest
            .as_chunks::<POSE_WORDS>()
            .0
            .iter()
            .map(|block| pose_of(block).map(|pose| WidePose::of(&pose)))
            .collect::<Option<Vec<_>>>()
        else {
            return BAD_TRACK_STAGING;
        };
        let selected = (selected != u32::MAX).then_some(selected as usize);
        let Some(found) = lug_engine::track::join_targets::join_targets(&ends, &curve, selected)
        else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        for targets in found {
            self.out.push(targets.len() as u32);
            for target in targets {
                let bits = target.distance_ldu.to_bits();
                self.out
                    .extend([target.index as u32, bits as u32, (bits >> 32) as u32]);
            }
        }
        i32::try_from(self.out.len()).unwrap_or(CELL_OUT_OF_RANGE)
    }

    pub fn track_straight_run(&mut self, words: usize) -> i32 {
        let Some(found) = self.words.get(..words).and_then(straight_run_of) else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        self.out.extend(found);
        i32::try_from(self.out.len()).unwrap_or(CELL_OUT_OF_RANGE)
    }

    pub fn track_branch_side(&mut self, floats: usize) -> i32 {
        let Some((stroke, choices)) = self.floats.get(..floats).and_then(branch_side_input) else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        for at in same_side_branches(&choices, &stroke) {
            let Ok(index) = u32::try_from(at) else {
                return CELL_OUT_OF_RANGE;
            };
            self.out.push(index);
        }
        i32::try_from(self.out.len()).unwrap_or(CELL_OUT_OF_RANGE)
    }

    pub fn track_plan(&mut self, words: usize, floats: usize) -> i32 {
        let (Some(words), Some(floats)) = (self.words.get(..words), self.floats.get(..floats))
        else {
            return BAD_TRACK_STAGING;
        };
        let Some(input) = plan_input(words, floats) else {
            return BAD_TRACK_STAGING;
        };
        let found = match input.asks {
            PLAN_FINDINGS => laid_findings(&input.regions, &input.outlines, &input.pieces),
            PLAN_SEAMS => laid_seams(&input.regions, &input.outlines, &input.pieces),
            PLAN_REACH if input.outlines.is_empty() => {
                Some(laid_reach(&input.regions, &input.pieces))
            }
            PLAN_REACH => laid_outline_reach(&input.regions, &input.outlines, &input.pieces),
            PLAN_ONE_TABLE => on_one_table(&input.regions, &input.outlines, &input.pieces),
            PLAN_PLACE => laid_place(&input.regions, &input.outlines, &input.pieces),
            PLAN_TABLES => plan_tables(&input, words, floats),
            PLAN_MARKS => plan_marks(&input, words, floats),
            PLAN_RUN_MOVES => plan_run_moves(&input, words, floats),
            _ => None,
        };
        let Some(found) = found else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        self.out.extend(found);
        self.out.len() as i32
    }

    pub fn curve_outline_crosses_seam(&mut self, words: usize, floats: usize) -> i32 {
        let (Some(staged), Some(planes)) = (self.words.get(..words), self.floats.get(..floats))
        else {
            return BAD_TRACK_STAGING;
        };
        let Some(input) = plan_input(staged, planes) else {
            return BAD_TRACK_STAGING;
        };
        let [region] = input.regions.as_slice() else {
            return BAD_TRACK_STAGING;
        };
        if region.seams.len() != 1 {
            return BAD_TRACK_STAGING;
        }
        match lug_engine::track::plan_track::curve_outline_crosses_seam(
            &input.regions,
            &input.outlines,
            &input.pieces,
        ) {
            Some(crosses) => i32::from(crosses),
            None => BAD_TRACK_STAGING,
        }
    }

    pub fn track_beside(&mut self, start: u32, words: usize) -> i32 {
        let Some((pieces, candidates)) = self.words.get(..words).and_then(beside_input) else {
            return BAD_TRACK_STAGING;
        };
        let sites = beside_sites(&pieces, &candidates, start as usize);
        self.out.clear();
        for site in &sites {
            match *site {
                BesideSite::Standing {
                    piece,
                    role,
                    matched,
                    carries,
                    frame,
                } => {
                    self.out.extend_from_slice(&[
                        BESIDE_STANDING,
                        piece as u32,
                        0,
                        role_word(role),
                        matched[0] as u32,
                        matched[1] as u32,
                        carries[0] as u32,
                        carries[1] as u32,
                        frame,
                    ]);
                    push_pose(&mut self.out, &Pose16::IDENTITY);
                }
                BesideSite::Liftable { piece } => {
                    self.out.extend_from_slice(&[
                        BESIDE_LIFTABLE,
                        piece as u32,
                        0,
                        0,
                        0,
                        0,
                        0,
                        0,
                        0,
                    ]);
                    push_pose(&mut self.out, &Pose16::IDENTITY);
                }
                BesideSite::Reached { piece } => {
                    self.out.extend_from_slice(&[
                        BESIDE_REACHED,
                        piece as u32,
                        0,
                        0,
                        0,
                        0,
                        0,
                        0,
                        0,
                    ]);
                    push_pose(&mut self.out, &Pose16::IDENTITY);
                }
                BesideSite::Attached {
                    piece,
                    candidate,
                    role,
                    matched,
                    carries,
                    frame,
                    placement,
                    ..
                } => {
                    self.out.extend_from_slice(&[
                        BESIDE_ATTACHED,
                        piece as u32,
                        candidate as u32,
                        role_word(role),
                        matched[0] as u32,
                        matched[1] as u32,
                        carries[0] as u32,
                        carries[1] as u32,
                        frame,
                    ]);
                    push_pose(&mut self.out, &placement);
                }
            }
        }
        i32::try_from(sites.len()).unwrap_or(i32::MAX)
    }

    pub fn track_room(&mut self, words: usize, floats: usize, turnable: u32) -> i32 {
        let (Some(words), Some(floats)) = (self.words.get(..words), self.floats.get(..floats))
        else {
            return BAD_TRACK_STAGING;
        };
        let Some(input) = plan_input(words, floats) else {
            return BAD_TRACK_STAGING;
        };
        let Some(found) = laid_room(
            &input.regions,
            &input.outlines,
            &input.pieces,
            turnable != 0,
        ) else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        self.out.extend(found);
        self.out.len() as i32
    }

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
        let Some(insertions) = self.tracks.insertions.as_ref() else {
            return BAD_TRACK_STAGING;
        };
        if mode == INSERTIONS_STRAIGHT {
            let (kind, studs) =
                match insertions.straight_through(liftable as usize, through as usize) {
                    None => (STRAIGHT_NONE, 0.0),
                    Some(StraightThrough::Level { studs }) => (STRAIGHT_LEVEL, studs),
                    Some(StraightThrough::Ramp) => (STRAIGHT_RAMP, 0.0),
                };
            let bits = studs.to_bits();
            self.out.clear();
            self.out.extend([4, kind, bits as u32, (bits >> 32) as u32]);
            return 0;
        }
        if mode != INSERTIONS_QUERY && mode != INSERTIONS_MODEL_QUERY {
            return BAD_TRACK_STAGING;
        }
        let Some(arrangement) = insertion_arrangement(&mut staged, mode == INSERTIONS_MODEL_QUERY)
        else {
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

    pub fn track_seam_kit_new(&mut self, kit: u32, floats: usize) -> i32 {
        if get(&self.tracks.kits, kit).is_none() {
            return UNKNOWN_KIT;
        }
        let Some(seam_kit) = self.floats.get(..floats).and_then(seam_kit_of) else {
            return BAD_TRACK_STAGING;
        };
        let handle = slot(&mut self.tracks.seam_kits, seam_kit);
        let at = kit as usize;
        if self.tracks.seam_of_kit.len() <= at {
            self.tracks.seam_of_kit.resize(at + 1, None);
        }
        if let Some(old) = self.tracks.seam_of_kit[at] {
            if let Some(cell) = self.tracks.seam_kits.get_mut(old as usize) {
                *cell = None;
            }
        }
        self.tracks.seam_of_kit[at] = Some(handle as u32);
        handle
    }

    pub fn track_seams_set(&mut self, floats: usize) -> i32 {
        let Some(floats) = self.floats.get(..floats) else {
            return BAD_TRACK_STAGING;
        };
        if !floats.len().is_multiple_of(SEAM_FLOATS) {
            return BAD_TRACK_STAGING;
        }
        self.tracks.seams = floats
            .as_chunks::<SEAM_FLOATS>()
            .0
            .iter()
            .map(|s| SeamLine {
                along_x: s[0] == 0.0,
                line: s[1],
                from: s[2],
                to: s[3],
            })
            .collect();
        self.tracks.seams.len() as i32
    }

    pub fn track_seam_runs(&mut self, kit: u32, floats: usize, words: usize) -> i32 {
        let seam_kit = self
            .tracks
            .seam_of_kit
            .get(kit as usize)
            .copied()
            .flatten()
            .and_then(|handle| get(&self.tracks.seam_kits, handle));
        let Some(kit) = seam_kit else {
            return UNKNOWN_KIT;
        };
        let (Some(floats), Some(words)) = (self.floats.get(..floats), self.words.get(..words))
        else {
            return BAD_TRACK_STAGING;
        };
        let start = seam_pose(floats).zip(floats.get(SEAM_POSE_FLOATS..));
        let Some((start, Some((&offset_ldu, rest)))) =
            start.map(|(start, rest)| (start, rest.split_first_chunk()))
        else {
            return BAD_TRACK_STAGING;
        };
        let goal = match rest {
            [] => None,
            rest => match seam_pose(rest) {
                Some(goal) => Some(goal),
                None => return BAD_TRACK_STAGING,
            },
        };
        let mut at = 0;
        let Some(run) = run_of(words, &mut at) else {
            return BAD_TRACK_STAGING;
        };
        if run
            .iter()
            .any(|&frame| usize::from(frame) >= kit.frames.len())
        {
            return FRAME_NOT_IN_KIT;
        }
        let index = &self.network.index;
        let siding = index.off_diverging_leg(&start)
            || goal.is_some_and(|goal| index.off_diverging_leg(&goal));
        let clear = if siding {
            let seams = &self.tracks.seams;
            let scene = SeamScene {
                kit,
                seams,
                offset_ldu,
            };
            run_clear(&scene, start, &run)
        } else {
            run.len()
        };
        self.out.clear();
        self.out.push(u32::from(clear == run.len()));
        self.out.push(clear as u32);
        self.out
            .extend(run[..clear].iter().map(|&frame| u32::from(frame)));
        1
    }

    pub fn track_descent(&mut self, kit: u32, start: DescentStart, words: usize) -> i32 {
        let Some(kit) = get(&self.tracks.kits, kit) else {
            return UNKNOWN_KIT;
        };
        let count = descent_count(start.plates, start.rise_per_piece);
        let staged = self.words.get(..words).unwrap_or(&[]);
        let obstacles: Option<Vec<bool>> = match staged.len() {
            0 => None,
            n if n == DESCENT_CANDIDATES * count => Some(staged.iter().map(|&w| w != 0).collect()),
            _ => return BAD_TRACK_STAGING,
        };
        let plan = match plan_descent(kit, start, obstacles.as_deref()) {
            Ok(Some(plan)) => plan,
            Ok(None) => {
                self.out.clear();
                self.out.push(0);
                return 0;
            }
            Err(DescentError::KitIncomplete | DescentError::BadObstacles) => {
                return BAD_TRACK_STAGING;
            }
            Err(DescentError::Clearance(_)) => return CELL_OUT_OF_RANGE,
        };
        self.out.clear();
        self.out.push(count as u32);
        self.out.push(plan.chosen as u32);
        for candidate in &plan.candidates {
            self.out
                .push(candidate.loops_at.map_or(NO_RUN, |at| at as u32));
        }
        for (&y, &rise) in plan.y_plates.iter().zip(&plan.rises) {
            self.out.push(y as u32);
            self.out.push(rise as u32);
        }
        count as i32
    }

    pub fn track_outer_loop(&mut self, plates: i32, words: usize) -> i32 {
        let Some((pieces, kit, laid)) = self.words.get(..words).and_then(outer_loop_input) else {
            return BAD_TRACK_STAGING;
        };
        self.tracks.outer_loops = OuterLoops::new(&pieces, kit, &laid, plates);
        self.out.clear();
        for index in 0..self.tracks.outer_loops.len() {
            let Some(outer) = self.tracks.outer_loops.outer(index) else {
                self.out.extend([0, 0]);
                continue;
            };
            let (Ok(apart), Ok(count)) = (
                u32::try_from(outer.apart),
                u32::try_from(outer.pieces.len()),
            ) else {
                self.out.clear();
                return BAD_TRACK_STAGING;
            };
            self.out.extend([apart, count]);
            for piece in &outer.pieces {
                self.out.push(piece.piece as u32);
                for &coefficient in &piece.placement.position {
                    let Ok(coefficient) = i32::try_from(coefficient) else {
                        self.out.clear();
                        return BAD_TRACK_STAGING;
                    };
                    self.out.push(coefficient.cast_unsigned());
                }
                self.out.push(piece.placement.heading as u32);
            }
        }
        i32::try_from(self.tracks.outer_loops.len()).unwrap_or(BAD_TRACK_STAGING)
    }

    pub fn track_outer_loop_at(&self, cursor_x: i32, cursor_z: i32) -> i32 {
        match self.tracks.outer_loops.choose(cursor_x, cursor_z) {
            OuterChoice::None => OUTER_LOOP_NONE,
            OuterChoice::Chosen(index) => i32::try_from(index + 1).unwrap_or(BAD_TRACK_STAGING),
            OuterChoice::Refused(OuterRefusal::WontClose) => OUTER_LOOP_WONT_CLOSE,
            OuterChoice::Refused(OuterRefusal::NoSpacing) => OUTER_LOOP_NO_SPACING,
            OuterChoice::Refused(OuterRefusal::UnevenSide) => OUTER_LOOP_UNEVEN_SIDE,
            OuterChoice::Refused(OuterRefusal::OffLattice) => OUTER_LOOP_OFF_LATTICE,
        }
    }

    pub fn track_end_fit(&mut self, local: [i32; 2], open: [i32; 2], model: [i32; 4]) -> i32 {
        let (Some(local_at), Some(open_at)) = (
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
        let [x, z, plates, rot] = model.map(i64::from);
        if !(0..4).contains(&rot) {
            return BAD_TRACK_STAGING;
        }
        let Some(found) = end_fit(
            &ModelAt { x, z, plates, rot },
            &at(local_at, local),
            &at(open_at, open),
        ) else {
            return END_FIT_NONE;
        };
        let fit = found.fit.unwrap_or(ModelAt { x, z, plates, rot });
        let values = [
            found.along,
            found.aside,
            found.rise,
            found.turn,
            found.quarter,
            i64::from(found.skewed) | (i64::from(found.fit.is_some()) << 1),
            fit.x,
            fit.z,
            fit.plates,
            fit.rot,
        ];
        self.out.clear();
        for value in values {
            let Ok(value) = i32::try_from(value) else {
                self.out.clear();
                return BAD_TRACK_STAGING;
            };
            self.out.push(value.cast_unsigned());
        }
        FIT_MISS_FOUND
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

    fn reserve_track_staging(&mut self) {
        const STAGING_WORDS: usize = 1 << 14;
        const STAGING_FLOATS: usize = 1 << 15;
        self.words
            .reserve(STAGING_WORDS.saturating_sub(self.words.len()));
        self.floats
            .reserve(STAGING_FLOATS.saturating_sub(self.floats.len()));
        self.out
            .reserve(STAGING_WORDS.saturating_sub(self.out.len()));
        self.tracks.jobs.reserve(STAGING_WORDS / 64);
        self.tracks.query.reserve();
    }

    pub(crate) fn drag_channel(&self, words: usize) -> bool {
        crate::drag::opens(self.words.get(..words).unwrap_or(&[]))
    }

    pub fn clearance_new(&mut self) -> i32 {
        self.reserve_track_staging();
        slot(&mut self.tracks.clearances, Clearance::with_room())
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
        if self.drag_channel(begin.words) {
            return self.drag_begin(begin);
        }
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
        let mut consumed = 0;
        let (Some(final_coefficients), Some(algebraic)) = (
            coefficients(&floats[2..]),
            algebraic_of(
                words,
                floats[2 + COEFFICIENTS],
                begin.arc_left_ldu,
                &mut consumed,
            ),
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
        let mut closure = ClearClosure::new(ends, algebraic);
        match &words[consumed..] {
            [] => {}
            [CLEARING_ASKED] => closure.ask_clearing(),
            _ => return BAD_TRACK_STAGING,
        }
        let job = Job {
            kit: begin.kit,
            clearance: begin.clearance,
            studless_tops: begin.studless_tops,
            work: Work::Closure(closure),
            saved: Default::default(),
        };
        slot(&mut self.tracks.jobs, job)
    }

    pub fn closure_clone(&mut self, handle: u32) -> i32 {
        let Some(job) = get(&self.tracks.jobs, handle) else {
            return UNKNOWN_CLOSURE;
        };
        let Work::Closure(closure) = &job.work else {
            return UNKNOWN_CLOSURE;
        };
        let copy = Job {
            kit: job.kit,
            clearance: job.clearance,
            studless_tops: job.studless_tops,
            work: Work::Closure(closure.clone()),
            saved: Default::default(),
        };
        slot(&mut self.tracks.jobs, copy)
    }

    pub fn closure_drop(&mut self, handle: u32) {
        if let Some(entry) = self.tracks.jobs.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn closure_answer(&mut self, handle: u32, supported: bool, skips: usize) -> i32 {
        let Some(staged) = self.words.get(..skips) else {
            return BAD_TRACK_STAGING;
        };
        match self
            .tracks
            .jobs
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        {
            None => UNKNOWN_CLOSURE,
            Some(Job {
                work: Work::Drag(_),
                ..
            }) => self.drag_answer(handle, supported, skips),
            Some(Job {
                work: Work::Closure(closure),
                ..
            }) => {
                if closure.answer(supported, staged) {
                    0
                } else {
                    NOTHING_ASKED
                }
            }
        }
    }

    fn stage_query(&mut self, query: SupportQuery, left: u32) {
        self.out
            .extend_from_slice(&[u32::from(query.frame), u32::from(query.heading)]);
        self.out
            .extend(query.coefficients.iter().map(|&c| c as i32 as u32));
        self.out.push(left);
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
        let Work::Closure(closure) = &mut job.work else {
            return self.drag_advance(handle);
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
        let step = closure.advance(kit, clearance, studless_tops, &mut left);
        self.out.clear();
        match step {
            Step::Pending => CLOSURE_PENDING,
            Step::NeedSupport(query) => {
                self.stage_query(query, left);
                CLOSURE_NEEDS_SUPPORT
            }
            Step::NeedClearing(query) => {
                let placement = closure.placement(kit, &query);
                self.stage_query(query.piece, left);
                self.out.push(query.blocker as u32);
                self.out.push(placement.heading as u32);
                for studs in [placement.x_studs, placement.z_studs] {
                    let bits = studs.to_bits();
                    self.out.push(bits as u32);
                    self.out.push((bits >> 32) as u32);
                }
                CLOSURE_NEEDS_CLEARING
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
pub extern "C" fn brr_layout_track_seam_runs(kit: u32, floats: usize, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_seam_runs(kit, floats, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_seam_kit_new(kit: u32, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_seam_kit_new(kit, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_seams_set(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_seams_set(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_plan(words: usize, floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_plan(words, floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_join_targets(selected: u32, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_join_targets(selected, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_straight_run(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_straight_run(words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_branch_side(floats: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_branch_side(floats))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_beside(start: u32, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_beside(start, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_room(words: usize, floats: usize, turnable: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.track_room(words, floats, turnable))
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
pub extern "C" fn brr_layout_track_swap(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_swap(words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_outer_loop(plates: i32, words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_outer_loop(plates, words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_descent(
    kit: u32,
    plates: i32,
    rise_per_piece: i32,
    heading: u32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        let start = DescentStart {
            plates,
            rise_per_piece,
            heading: heading as usize % HEADINGS,
        };
        state.track_descent(kit, start, words)
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_outer_loop_at(cursor_x: i32, cursor_z: i32) -> i32 {
    STATE.with_borrow(|state| state.track_outer_loop_at(cursor_x, cursor_z))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_snap_over(
    x: i32,
    z: i32,
    height: i32,
    heading: i32,
    anchor: i32,
    outlines: usize,
    floats: usize,
) -> i32 {
    let aim = OverAim {
        x,
        z,
        height,
        heading,
        anchor,
    };
    STATE.with_borrow_mut(|state| state.track_snap_over(&aim, outlines, floats))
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

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_track_rail_meetings(rails: usize, text: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.track_rail_meetings(rails, text))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_branch_end(branched: u32, aim: u32, finished: u32) -> i32 {
    let aim = match aim {
        AIM_OPEN_GROUND => BranchAim::OpenGround,
        AIM_LAID_TRACK => BranchAim::LaidTrack,
        AIM_OPEN_END => BranchAim::OpenEnd,
        _ => return BAD_TRACK_STAGING,
    };
    match branch_end(branched != 0, aim, finished != 0) {
        BranchEnd::Keep => BRANCH_KEEP,
        BranchEnd::Drop => BRANCH_DROP,
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_track_end_fit(
    local_heading: i32,
    local_plates: i32,
    open_heading: i32,
    open_plates: i32,
    model_x: i32,
    model_z: i32,
    model_plates: i32,
    model_rot: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.track_end_fit(
            [local_heading, local_plates],
            [open_heading, open_plates],
            [model_x, model_z, model_plates, model_rot],
        )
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
    arc_left_ldu: f64,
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
            arc_left_ldu,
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
pub extern "C" fn brr_layout_closure_answer(handle: u32, supported: u32, skips: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_answer(handle, supported != 0, skips))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_clone(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.closure_clone(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_closure_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.closure_drop(handle));
}
