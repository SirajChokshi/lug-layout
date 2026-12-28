use lug_engine::track::drawn_join::DrawnJoin;
use lug_engine::track::polygon::{edge_normals, outline_box, rotated, Polygon};
use lug_engine::track::ramp_rest::{
    layout_seats, RampBand, RampBands, RampDrag, RampEnd, RampPiece, RampPose,
};
use lug_engine::track::stroke::{
    Asked, Entry, Follow, FollowStart, Followed, Goal, RampSite, StrokeError, StrokePath,
    StrokeSite, StudlessScan,
};
use lug_engine::track::{KitFrames, Placed, SeamKit, SeamLine, SeamScene, HEADINGS};

use crate::state::State;
use crate::track::{
    get, slot, taken, Begin, Job, Tracks, Work, BAD_TRACK_STAGING, CELL_OUT_OF_RANGE,
    FRAME_NOT_IN_KIT, NOTHING_ASKED, UNKNOWN_CLEARANCE, UNKNOWN_CLOSURE, UNKNOWN_KIT,
};
use brick_math::zeta16::Pose16;

pub const DRAG_CHANNEL: u32 = u32::MAX - 1;
const OP_FOLLOW: u32 = 0;
const OP_STUDLESS: u32 = 1;
const OP_JOIN: u32 = 2;
const OP_BLOCKER: u32 = 3;
const OP_COVERS: u32 = 4;
const OP_PROJECT: u32 = 5;
const OP_SHORT_CROSSING_APPROACH: u32 = 11;
const OP_RAMP_KIT: u32 = 6;
const OP_RAMP_BAND: u32 = 7;
const OP_RAMP_DRAG: u32 = 8;
const OP_RAMP_REST: u32 = 9;
const OP_RAMP_END: u32 = 10;
const RAMP_PIECE_HEAD: usize = 5;
const RAMP_END_FLOATS: usize = COEFFICIENTS + 1;
const RAMP_BAND_HEAD: usize = 5;
const FLAG_GOAL: u32 = 1;
const FLAG_CLEARS: u32 = 2;
const FLAG_BOX: u32 = 4;
const FLAG_BESIDE: u32 = 8;
const COEFFICIENTS: usize = 8;
const ENTRY_FLOATS: usize = COEFFICIENTS + 1;
const BOX_FLOATS: usize = 4;
const POINT_FLOATS: usize = 3;
pub const DRAG_DONE: i32 = 16;
pub const DRAG_NEEDS_SUPPORT: i32 = 17;
pub const DRAG_NEEDS_CLEAR: i32 = 18;

pub fn opens(words: &[u32]) -> bool {
    words.first() == Some(&DRAG_CHANNEL)
}

#[derive(Default)]
pub(crate) struct QueryScratch {
    points: Vec<f64>,
    normals: Vec<f64>,
    joined: Vec<i32>,
    skipped: Vec<i32>,
    stroke: StrokePath,
}

pub enum Drag {
    Follow(Box<Follow>),
    Studless(StudlessScan),
    Join(Box<DrawnJoin>),
}

impl QueryScratch {
    pub(crate) fn reserve(&mut self) {
        const ROOM: usize = 1 << 12;
        for room in [&mut self.points, &mut self.normals] {
            room.reserve(ROOM.saturating_sub(room.len()));
        }
        for room in [&mut self.joined, &mut self.skipped] {
            room.reserve(ROOM.saturating_sub(room.len()));
        }
    }
}

impl Drag {
    fn followed(&self) -> Option<&Followed> {
        match self {
            Drag::Follow(follow) => follow.followed(),
            Drag::Join(join) => join.followed(),
            Drag::Studless(_) => None,
        }
    }

    fn mark(&self) -> usize {
        match self {
            Drag::Follow(follow) => follow.mark(),
            Drag::Studless(scan) => scan.mark(),
            Drag::Join(join) => join.mark(),
        }
    }
}

fn blocker_input(
    words: &[u32],
    floats: &[f64],
    joined: &mut Vec<i32>,
    skipped: &mut Vec<i32>,
) -> Option<(u32, [f64; 2], Option<[f64; 4]>)> {
    let flags = *words.get(3)?;
    let joined_count = *words.get(4)? as usize;
    let skipped_count = *words.get(5)? as usize;
    let ids = words.get(6..6 + joined_count + skipped_count)?;
    joined.clear();
    skipped.clear();
    joined.extend(ids[..joined_count].iter().map(|&id| id as i32));
    skipped.extend(ids[joined_count..].iter().map(|&id| id as i32));
    let shift = [*floats.first()?, *floats.get(1)?];
    let given = if flags & FLAG_BOX != 0 {
        Some(floats.get(2..2 + BOX_FLOATS)?.try_into().ok()?)
    } else {
        None
    };
    Some((flags, shift, given))
}

fn failure(error: StrokeError) -> i32 {
    match error {
        StrokeError::Staging => BAD_TRACK_STAGING,
        StrokeError::Frame => FRAME_NOT_IN_KIT,
        StrokeError::Clearance(_) => CELL_OUT_OF_RANGE,
    }
}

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

    fn frames(&mut self, count: usize) -> Option<Vec<usize>> {
        let frames = self.words.get(self.at..self.at + count)?;
        self.at += count;
        Some(frames.iter().map(|&frame| frame as usize).collect())
    }
}

fn coefficients(floats: &[f64]) -> Option<[f64; COEFFICIENTS]> {
    floats.get(..COEFFICIENTS)?.try_into().ok()
}

fn push_float(out: &mut Vec<u32>, value: f64) {
    let bits = value.to_bits();
    out.push(bits as u32);
    out.push((bits >> 32) as u32);
}

fn seam_scene<'a>(
    seam_kits: &'a [Option<SeamKit>],
    seam_of_kit: &[Option<u32>],
    seams: &'a [SeamLine],
    kit: u32,
    siding: Option<[f64; 2]>,
) -> Option<SeamScene<'a>> {
    let seam_kit = (*seam_of_kit.get(kit as usize)?)?;
    let kit = seam_kits.get(seam_kit as usize)?.as_ref()?;
    let offset_ldu = siding?;
    (!seams.is_empty()).then_some(SeamScene {
        kit,
        seams,
        offset_ldu,
    })
}

fn with_site<R>(
    tracks: &mut Tracks,
    handles: [u32; 3],
    work: impl FnOnce(&mut StrokeSite<'_>) -> R,
) -> Result<R, i32> {
    let [kit_handle, clearance_handle, tops_handle] = handles;
    let Tracks {
        clearances,
        kits,
        seam_kits,
        seam_of_kit,
        seams,
        siding_drag,
        ramps,
        ..
    } = tracks;
    let scene = seam_scene(seam_kits, seam_of_kit, seams, kit_handle, *siding_drag);
    let kit: &KitFrames = get(kits, kit_handle).ok_or(UNKNOWN_KIT)?;
    taken(clearances, clearance_handle, tops_handle).ok_or(UNKNOWN_CLEARANCE)?;
    let mut clearance = clearances[clearance_handle as usize]
        .take()
        .ok_or(UNKNOWN_CLEARANCE)?;
    let mut studless_tops = clearances[tops_handle as usize]
        .take()
        .ok_or(UNKNOWN_CLEARANCE)?;
    let ramp_site = ramps
        .drag
        .filter(|drag| {
            drag.clearance == clearance_handle && drag.kit == kit_handle && ramps.kit == kit_handle
        })
        .map(|drag| RampSite {
            scene: &*ramps,
            clearances: &*clearances,
            drag,
        });
    let result = work(&mut StrokeSite {
        kit,
        clearance: &mut clearance,
        studless_tops: &mut studless_tops,
        seams: scene,
        ramps: ramp_site,
    });
    clearances[clearance_handle as usize] = Some(clearance);
    clearances[tops_handle as usize] = Some(studless_tops);
    Ok(result)
}

impl State {
    pub(crate) fn drag_begin(&mut self, begin: Begin) -> i32 {
        let words = match self.words.get(..begin.words) {
            Some(words) => words,
            None => return BAD_TRACK_STAGING,
        };
        let mut read = Words { words, at: 1 };
        let Some(op) = read.next() else {
            return BAD_TRACK_STAGING;
        };
        let Some(float_count) = read.next() else {
            return BAD_TRACK_STAGING;
        };
        let floats = match self.floats.get(..float_count as usize) {
            Some(floats) => floats,
            None => return BAD_TRACK_STAGING,
        };
        match op {
            OP_FOLLOW | OP_JOIN => self.follow_begin(begin, op),
            OP_STUDLESS => self.studless_begin(begin),
            OP_BLOCKER => self.blocker_query(begin),
            OP_COVERS => self.covers_query(begin),
            OP_PROJECT => self.project_query(begin),
            OP_SHORT_CROSSING_APPROACH => self.short_crossing_approach_query(begin),
            OP_RAMP_KIT => self.ramp_kit(begin),
            OP_RAMP_BAND => self.ramp_band(begin),
            OP_RAMP_DRAG => self.ramp_drag(begin),
            OP_RAMP_REST => self.ramp_rest(begin),
            OP_RAMP_END => self.ramp_end(begin),
            _ => {
                let _ = floats;
                BAD_TRACK_STAGING
            }
        }
    }

    fn staged(&self, words: usize) -> Option<(Vec<u32>, Vec<f64>)> {
        let staged = self.words.get(..words)?;
        let floats = self.floats.get(..*staged.get(2)? as usize)?;
        Some((staged.to_vec(), floats.to_vec()))
    }

    fn follow_begin(&mut self, begin: Begin, op: u32) -> i32 {
        let Some((words, floats)) = self.staged(begin.words) else {
            return BAD_TRACK_STAGING;
        };
        let parsed = (|| {
            let mut read = Words {
                words: &words,
                at: 3,
            };
            let flags = read.next()?;
            let frames = read.next()? as usize;
            let points = read.next()? as usize;
            let start = coefficients(&floats)?;
            let mut at = COEFFICIENTS;
            let goal = coefficients(&floats[at..])?;
            at += COEFFICIENTS;
            let &[from_arc, x_ldu, z_ldu] = floats.get(at..)?.first_chunk()?;
            at += 3;
            let mut entries = Vec::with_capacity(frames);
            for _ in 0..frames {
                let block = floats.get(at..at + ENTRY_FLOATS)?;
                entries.push(Entry {
                    connector: coefficients(block)?,
                    heading: block[COEFFICIENTS] as i32,
                });
                at += ENTRY_FLOATS;
            }
            let stroke = StrokePath::of(floats.get(at..at + points * POINT_FLOATS)?)?;
            let from = FollowStart {
                stroke,
                start,
                heading: begin.start_heading as usize,
                entries,
                goal: (flags & FLAG_GOAL != 0).then_some(Goal {
                    coefficients: goal,
                    heading: begin.final_heading as usize,
                    owner: begin.goal_owner,
                }),
                start_owner: begin.start_owner,
                clears: flags & FLAG_CLEARS != 0,
                from_arc,
            };
            Some((from, [x_ldu, z_ldu]))
        })();
        let Some((from, offset_ldu)) = parsed else {
            return BAD_TRACK_STAGING;
        };
        if begin.start_heading as usize >= HEADINGS || begin.final_heading as usize >= HEADINGS {
            return BAD_TRACK_STAGING;
        }
        let start = Pose16::new(from.start.map(|c| c as i64), from.heading as i64);
        self.tracks.siding_drag = self
            .network
            .index
            .drag_off_diverging_leg(&start, from.stroke.origin())
            .then_some(offset_ldu);
        let handles = [begin.kit, begin.clearance, begin.studless_tops];
        let made = with_site(&mut self.tracks, handles, |site| {
            if op == OP_JOIN {
                DrawnJoin::new(site, from).map(|join| Drag::Join(Box::new(join)))
            } else {
                Follow::new(site, from).map(|follow| Drag::Follow(Box::new(follow)))
            }
        });
        match made {
            Err(code) => code,
            Ok(Err(error)) => failure(error),
            Ok(Ok(drag)) => self.keep(begin, drag),
        }
    }

    fn keep(&mut self, begin: Begin, drag: Drag) -> i32 {
        slot(
            &mut self.tracks.jobs,
            Job {
                kit: begin.kit,
                clearance: begin.clearance,
                studless_tops: begin.studless_tops,
                work: Work::Drag(drag),
                saved: Default::default(),
            },
        )
    }

    fn run_input(&self, words: usize) -> Option<(Vec<usize>, [f64; COEFFICIENTS])> {
        let (words, floats) = self.staged(words)?;
        let mut read = Words {
            words: &words,
            at: 3,
        };
        let count = read.next()? as usize;
        Some((read.frames(count)?, coefficients(&floats)?))
    }

    fn studless_begin(&mut self, begin: Begin) -> i32 {
        let Some((frames, start)) = self.run_input(begin.words) else {
            return BAD_TRACK_STAGING;
        };
        if begin.start_heading as usize >= HEADINGS {
            return BAD_TRACK_STAGING;
        }
        let handles = [begin.kit, begin.clearance, begin.studless_tops];
        let made = with_site(&mut self.tracks, handles, |site| {
            StudlessScan::new(
                site,
                frames,
                start,
                begin.start_heading as usize,
                [begin.start_owner, begin.goal_owner],
            )
        });
        match made {
            Err(code) => code,
            Ok(Err(error)) => failure(error),
            Ok(Ok(scan)) => self.keep(begin, Drag::Studless(scan)),
        }
    }

    fn blocker_query(&mut self, begin: Begin) -> i32 {
        let Some(words) = self.words.get(..begin.words) else {
            return BAD_TRACK_STAGING;
        };
        let Some(floats) = words
            .get(2)
            .and_then(|&count| self.floats.get(..count as usize))
        else {
            return BAD_TRACK_STAGING;
        };
        let QueryScratch {
            points,
            normals,
            joined,
            skipped,
            ..
        } = &mut self.tracks.query;
        let Some((flags, shift, given)) = blocker_input(words, floats, joined, skipped) else {
            return BAD_TRACK_STAGING;
        };
        let outline = &floats[if given.is_some() { 2 + BOX_FLOATS } else { 2 }..];
        if !outline.len().is_multiple_of(2) {
            return BAD_TRACK_STAGING;
        }
        let (x, z) = if given.is_some() {
            points.clear();
            points.extend_from_slice(outline);
            (shift[0], shift[1])
        } else {
            rotated(
                outline,
                begin.start_heading as i32,
                shift[0],
                shift[1],
                points,
            );
            (0.0, 0.0)
        };
        let bounds = given.unwrap_or_else(|| outline_box(points));
        normals.clear();
        edge_normals(points, normals);
        let placed = Placed {
            outline: Polygon { points, normals },
            bounds: &bounds,
            x,
            z,
        };
        let clearances = &self.tracks.clearances;
        let Some(clearance) = get(clearances, begin.clearance) else {
            return UNKNOWN_CLEARANCE;
        };
        let found = if flags & FLAG_BESIDE != 0 {
            let Some(joined_in) = get(clearances, begin.studless_tops) else {
                return UNKNOWN_CLEARANCE;
            };
            let pair = [
                joined.first().copied().unwrap_or(-1),
                joined.get(1).copied().unwrap_or(-1),
            ];
            clearance.blocker_beside_joins(placed, joined_in, pair)
        } else {
            clearance.blocker_except(placed, joined, skipped)
        };
        match found {
            Ok(hit) => {
                self.out.clear();
                self.out.push(hit as u32);
                0
            }
            Err(_) => CELL_OUT_OF_RANGE,
        }
    }

    pub(crate) fn standing_on_table(
        &mut self,
        handle: u32,
        held: Option<crate::volumes::Held>,
        table_ldu: i32,
        word_count: usize,
    ) -> i32 {
        let Some(held) = held else {
            return crate::lattice::BAD_POSE;
        };
        let Some(&[standing, clearance, track_count, ref skipped @ ..]) =
            self.words.get(..word_count)
        else {
            return BAD_TRACK_STAGING;
        };
        let (standing, clearance, track_count) =
            (standing as i32, clearance as i32, track_count as i32);
        let mut scratch = std::mem::take(&mut self.tracks.query);
        scratch.skipped.clear();
        scratch.skipped.extend(skipped.iter().map(|&id| id as i32));
        let result = (|| -> Result<(bool, bool), i32> {
            let mut from = 0;
            let mut covered = false;
            loop {
                let next = self.volumes_standing_cell(
                    handle,
                    Some(crate::volumes::Held {
                        key: held.key,
                        pose: held.pose,
                    }),
                    standing,
                    table_ldu,
                    from,
                );
                if next == brick_layout::volume::NO_OVERLAP {
                    return Ok((false, covered));
                }
                if next < 0 {
                    return Err(next);
                }
                if clearance < 0 {
                    return Ok((true, covered));
                }
                let x = f64::from(self.out[0] as i32) * f64::from(brick_math::units::STUD_LDU);
                let z = f64::from(self.out[1] as i32) * f64::from(brick_math::units::STUD_LDU);
                let max_x =
                    (f64::from(self.out[0] as i32) + 1.0) * f64::from(brick_math::units::STUD_LDU);
                let max_z =
                    (f64::from(self.out[1] as i32) + 1.0) * f64::from(brick_math::units::STUD_LDU);
                let bounds = [x, z, max_x, max_z];
                scratch.points.clear();
                scratch
                    .points
                    .extend_from_slice(&[x, z, max_x, z, max_x, max_z, x, max_z]);
                scratch.normals.clear();
                edge_normals(&scratch.points, &mut scratch.normals);
                let placed = Placed {
                    outline: Polygon {
                        points: &scratch.points,
                        normals: &scratch.normals,
                    },
                    bounds: &bounds,
                    x: 0.0,
                    z: 0.0,
                };
                let Some(field) = get(&self.tracks.clearances, clearance as u32) else {
                    return Err(UNKNOWN_CLEARANCE);
                };
                let hit = field
                    .blocker_except(placed, &[], &scratch.skipped)
                    .map_err(|_| CELL_OUT_OF_RANGE)?;
                if hit >= 0 && hit < track_count {
                    covered = true;
                } else {
                    return Ok((true, covered));
                }
                from = next as usize + 1;
            }
        })();
        self.tracks.query = scratch;
        match result {
            Ok((stands, covered)) => {
                self.out.clear();
                self.out
                    .extend_from_slice(&[u32::from(stands), u32::from(covered)]);
                0
            }
            Err(code) => code,
        }
    }

    fn covers_query(&mut self, begin: Begin) -> i32 {
        let Some(clearance) = get(&self.tracks.clearances, begin.clearance) else {
            return UNKNOWN_CLEARANCE;
        };
        let points = self
            .words
            .get(..begin.words)
            .and_then(|words| words.get(2))
            .and_then(|&count| self.floats.get(..count as usize));
        let Some(points) = points else {
            return BAD_TRACK_STAGING;
        };
        self.out.clear();
        for &[x, z] in points.as_chunks::<2>().0 {
            match clearance.covers(x, z) {
                Ok(covered) => self.out.push(u32::from(covered)),
                Err(_) => return CELL_OUT_OF_RANGE,
            }
        }
        self.out.len() as i32
    }

    fn project_query(&mut self, begin: Begin) -> i32 {
        let floats = self
            .words
            .get(..begin.words)
            .and_then(|words| words.get(2))
            .and_then(|&count| self.floats.get(..count as usize));
        let Some((query, points)) = floats.and_then(|floats| floats.split_at_checked(5)) else {
            return BAD_TRACK_STAGING;
        };
        let stroke = &mut self.tracks.query.stroke;
        if !stroke.read(points) {
            return BAD_TRACK_STAGING;
        }
        let [distance, arc, tangent] =
            stroke.projection(query[0], query[1], query[2], query[3], query[4]);
        self.out.clear();
        for value in [distance, arc, tangent] {
            push_float(&mut self.out, value);
        }
        0
    }

    fn short_crossing_approach_query(&mut self, begin: Begin) -> i32 {
        let floats = self
            .words
            .get(..begin.words)
            .and_then(|words| words.get(2))
            .and_then(|&count| self.floats.get(..count as usize));
        let Some((crossing, points)) = floats.and_then(|floats| {
            floats.split_at_checked(lug_engine::track::stroke::CROSSING_APPROACH_FLOATS)
        }) else {
            return BAD_TRACK_STAGING;
        };
        let stroke = &mut self.tracks.query.stroke;
        if !stroke.read(points) {
            return BAD_TRACK_STAGING;
        }
        let shift = stroke.short_crossing_approach(crossing);
        let status = if stroke.short_crossing_out_of_reach(crossing) {
            2.0
        } else if shift.is_some() {
            1.0
        } else {
            0.0
        };
        self.out.clear();
        let [x, z] = shift.unwrap_or([0.0, 0.0]);
        for value in [status, x, z] {
            push_float(&mut self.out, value);
        }
        0
    }

    fn ramp_kit(&mut self, begin: Begin) -> i32 {
        let (Some(words), Some(float_count)) = (
            self.words.get(..begin.words),
            self.words.get(2).map(|&count| count as usize),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let Some(floats) = self.floats.get(..float_count) else {
            return BAD_TRACK_STAGING;
        };
        let Some(kit) = get(&self.tracks.kits, begin.kit) else {
            return UNKNOWN_KIT;
        };
        let parsed = (|| {
            let piece_count = *words.get(3)? as usize;
            let frame_count = *words.get(4)? as usize;
            if frame_count != kit.frames.len() {
                return None;
            }
            let mut frame_pieces = Vec::with_capacity(frame_count);
            let mut frame_enters_low = Vec::with_capacity(frame_count);
            for f in 0..frame_count {
                let piece = *words.get(5 + 2 * f)? as usize;
                if piece >= piece_count {
                    return None;
                }
                frame_pieces.push(piece);
                frame_enters_low.push(*words.get(6 + 2 * f)? != 0);
            }
            let mut at = 0;
            let mut pieces = Vec::with_capacity(piece_count);
            for _ in 0..piece_count {
                let head = floats.get(at..at + RAMP_PIECE_HEAD)?;
                at += RAMP_PIECE_HEAD;
                let end_count = head[3] as usize;
                let origin_count = head[4] as usize;
                let mut ends = Vec::with_capacity(end_count);
                for _ in 0..end_count {
                    let block = floats.get(at..at + RAMP_END_FLOATS)?;
                    ends.push(RampEnd {
                        position: coefficients(block)?,
                        heading: block[COEFFICIENTS] as i32,
                    });
                    at += RAMP_END_FLOATS;
                }
                let origins = floats.get(at..at + 2 * origin_count)?.to_vec();
                at += 2 * origin_count;
                pieces.push(RampPiece {
                    frame_x: head[0],
                    frame_z: head[1],
                    frame_half_steps: head[2] as i32,
                    ends,
                    origins,
                });
            }
            Some((pieces, frame_pieces, frame_enters_low))
        })();
        let Some((pieces, frame_pieces, frame_enters_low)) = parsed else {
            return BAD_TRACK_STAGING;
        };
        let ramps = &mut self.tracks.ramps;
        ramps.pieces = pieces;
        ramps.kit = begin.kit;
        ramps.frame_pieces = frame_pieces;
        ramps.frame_enters_low = frame_enters_low;
        ramps.bands.clear();
        ramps.drag = None;
        0
    }

    fn ramp_band(&mut self, begin: Begin) -> i32 {
        let Some(words) = self.words.get(..begin.words) else {
            return BAD_TRACK_STAGING;
        };
        if get(&self.tracks.clearances, begin.clearance).is_none()
            || get(&self.tracks.clearances, begin.studless_tops).is_none()
        {
            return UNKNOWN_CLEARANCE;
        }
        let parsed = (|| {
            let low = *words.get(3)? as i32;
            let high = *words.get(4)? as i32;
            let mut at = RAMP_BAND_HEAD;
            let list = |count_at: usize| -> Option<(Vec<i32>, usize)> {
                let count = *words.get(count_at)? as usize;
                let ids = words.get(count_at + 1..count_at + 1 + count)?;
                Some((
                    ids.iter().map(|&id| id as i32).collect(),
                    count_at + 1 + count,
                ))
            };
            let (owners, next) = list(at)?;
            at = next;
            let (flat_owners, next) = list(at)?;
            at = next;
            let float_count = *words.get(2)? as usize;
            let floats = self.floats.get(..float_count)?;
            let seats = layout_seats(words.get(at..)?, floats)?;
            Some(RampBand {
                low,
                high,
                clearance: begin.clearance,
                flat_tops: begin.studless_tops,
                owners,
                flat_owners,
                seats,
            })
        })();
        let Some(band) = parsed else {
            return BAD_TRACK_STAGING;
        };
        self.tracks.ramps.put_band(band);
        0
    }

    fn ramp_drag(&mut self, begin: Begin) -> i32 {
        let Some(words) = self.words.get(..begin.words) else {
            return BAD_TRACK_STAGING;
        };
        let (Some(&armed), Some(&from), Some(&toward), Some(&rise)) =
            (words.get(3), words.get(4), words.get(5), words.get(6))
        else {
            return BAD_TRACK_STAGING;
        };
        self.tracks.ramps.drag = (armed != 0).then_some(RampDrag {
            kit: begin.kit,
            clearance: begin.clearance,
            from: from as i32,
            toward: toward as i32,
            rise_per_piece: rise as i32,
        });
        0
    }

    fn ramp_rest(&mut self, begin: Begin) -> i32 {
        let Some(words) = self.words.get(..begin.words) else {
            return BAD_TRACK_STAGING;
        };
        let (Some(&piece), Some(&y_plates), Some(&rise), Some(position)) = (
            words.get(3),
            words.get(4),
            words.get(5),
            coefficients(&self.floats),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let Tracks {
            clearances,
            kits,
            ramps,
            ramp_covering,
            ..
        } = &mut self.tracks;
        let Some(kit) = get(kits, begin.kit) else {
            return UNKNOWN_KIT;
        };
        let Some(here) = get(clearances, begin.clearance) else {
            return UNKNOWN_CLEARANCE;
        };
        let bands = RampBands {
            scene: ramps,
            kit,
            clearances,
            here_handle: begin.clearance,
            here,
        };
        let owner = bands.owner_of(begin.clearance, begin.start_owner);
        let pose = RampPose {
            position,
            heading: begin.start_heading as i32,
        };
        i32::from(bands.rests_on(
            piece as usize,
            pose,
            y_plates as i32,
            rise as i32,
            owner,
            ramp_covering,
        ))
    }

    fn ramp_end(&mut self, begin: Begin) -> i32 {
        let Some(words) = self.words.get(..begin.words) else {
            return BAD_TRACK_STAGING;
        };
        let (Some(&piece), Some(&end), Some(&plates), Some(position)) = (
            words.get(3),
            words.get(4),
            words.get(5),
            coefficients(&self.floats),
        ) else {
            return BAD_TRACK_STAGING;
        };
        let Tracks {
            clearances,
            kits,
            ramps,
            ramp_covering,
            ..
        } = &mut self.tracks;
        let Some(kit) = get(kits, begin.kit) else {
            return UNKNOWN_KIT;
        };
        let Some(here) = get(clearances, begin.clearance) else {
            return UNKNOWN_CLEARANCE;
        };
        let bands = RampBands {
            scene: ramps,
            kit,
            clearances,
            here_handle: begin.clearance,
            here,
        };
        let pose = RampPose {
            position,
            heading: begin.start_heading as i32,
        };
        i32::from(bands.end_seated(
            piece as usize,
            pose,
            end as usize,
            plates as i32,
            ramp_covering,
        ))
    }

    pub(crate) fn drag_advance(&mut self, handle: u32) -> i32 {
        let Tracks {
            clearances,
            kits,
            jobs,
            seam_kits,
            seam_of_kit,
            seams,
            siding_drag,
            ramps,
            ..
        } = &mut self.tracks;
        let Some(Job {
            kit: kit_handle,
            clearance,
            studless_tops,
            work: Work::Drag(drag),
            saved,
            ..
        }) = jobs.get_mut(handle as usize).and_then(Option::as_mut)
        else {
            return UNKNOWN_CLOSURE;
        };
        let Some(kit) = get(kits, *kit_handle) else {
            return UNKNOWN_KIT;
        };
        let (clearance_handle, tops_handle) = (*clearance, *studless_tops);
        if taken(clearances, clearance_handle, tops_handle).is_none() {
            return UNKNOWN_CLEARANCE;
        }
        let Some(mut clearance) = clearances[clearance_handle as usize].take() else {
            return UNKNOWN_CLEARANCE;
        };
        let Some(mut studless_tops) = clearances[tops_handle as usize].take() else {
            clearances[clearance_handle as usize] = Some(clearance);
            return UNKNOWN_CLEARANCE;
        };
        let ramp_site = ramps
            .drag
            .filter(|armed| {
                armed.clearance == clearance_handle
                    && armed.kit == *kit_handle
                    && ramps.kit == *kit_handle
            })
            .map(|armed| RampSite {
                scene: &*ramps,
                clearances: &*clearances,
                drag: armed,
            });
        let mut site = StrokeSite {
            kit,
            clearance: &mut clearance,
            studless_tops: &mut studless_tops,
            seams: seam_scene(seam_kits, seam_of_kit, seams, *kit_handle, *siding_drag),
            ramps: ramp_site,
        };
        let out = &mut self.out;
        out.clear();
        let status = 'site: {
            let resumed = site.clearance.attach_tail(drag.mark(), saved);
            let asked = match resumed {
                Err(error) => Err(error.into()),
                Ok(()) => match drag {
                    Drag::Follow(follow) => follow.advance(&mut site),
                    Drag::Studless(scan) => scan.advance(&mut site),
                    Drag::Join(join) => join.advance(&site),
                },
            };
            match asked {
                Err(error) => failure(error),
                Ok(Some(Asked::Clear { blocker, placement })) => {
                    out.extend([
                        blocker as u32,
                        placement.frame as u32,
                        placement.heading as u32,
                    ]);
                    push_float(out, placement.studs[0]);
                    push_float(out, placement.studs[1]);
                    DRAG_NEEDS_CLEAR
                }
                Ok(Some(Asked::Support {
                    frame,
                    heading,
                    coefficients,
                })) => {
                    out.extend([frame as u32, heading as u32]);
                    for coefficient in coefficients {
                        push_float(out, coefficient);
                    }
                    DRAG_NEEDS_SUPPORT
                }
                Ok(None) => {
                    if let Drag::Studless(scan) = drag {
                        let Some(scanned) = scan.scanned() else {
                            break 'site NOTHING_ASKED;
                        };
                        out.extend([scanned.supported as u32, scanned.blocker as u32]);
                        break 'site DRAG_DONE;
                    }
                    let Some(followed) = drag.followed() else {
                        break 'site NOTHING_ASKED;
                    };
                    out.extend([
                        followed.frames.len() as u32,
                        followed.blocked as u32,
                        followed.blocker as u32,
                        u32::from(followed.joined),
                    ]);
                    out.extend(followed.frames.iter().map(|&frame| frame as u32));
                    for &progress in &followed.progress {
                        push_float(out, progress);
                    }
                    DRAG_DONE
                }
            }
        };
        clearance.detach_tail(drag.mark(), saved);
        clearances[clearance_handle as usize] = Some(clearance);
        clearances[tops_handle as usize] = Some(studless_tops);
        status
    }

    pub(crate) fn drag_answer(&mut self, handle: u32, yes: bool, skips: usize) -> i32 {
        let Some(skips) = self.words.get(..skips) else {
            return BAD_TRACK_STAGING;
        };
        let Tracks {
            clearances,
            kits,
            jobs,
            seam_kits,
            seam_of_kit,
            seams,
            siding_drag,
            ..
        } = &mut self.tracks;
        let Some(Job {
            kit,
            clearance,
            studless_tops,
            work: Work::Drag(drag),
            saved,
            ..
        }) = jobs.get_mut(handle as usize).and_then(Option::as_mut)
        else {
            return UNKNOWN_CLOSURE;
        };
        let kit_handle = *kit;
        let Some(kit) = get(kits, *kit) else {
            return UNKNOWN_KIT;
        };
        let Some((clearance, studless_tops)) = taken(clearances, *clearance, *studless_tops) else {
            return UNKNOWN_CLEARANCE;
        };
        let mut site = StrokeSite {
            kit,
            clearance,
            studless_tops,
            seams: seam_scene(seam_kits, seam_of_kit, seams, kit_handle, *siding_drag),
            ramps: None,
        };
        let answered = match site.clearance.attach_tail(drag.mark(), saved) {
            Err(error) => Err(error.into()),
            Ok(()) => match drag {
                Drag::Follow(follow) => Ok(follow.answer(&site, yes, skips)),
                Drag::Join(join) => Ok(join.answer(yes, skips)),
                Drag::Studless(scan) => scan
                    .top(&site)
                    .and_then(|top| scan.answer(&mut site, yes, top)),
            },
        };
        site.clearance.detach_tail(drag.mark(), saved);
        match answered {
            Ok(true) => 0,
            Ok(false) => NOTHING_ASKED,
            Err(error) => failure(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::{ENTRY_FLOATS, FRAME_FLOATS, KIT_HEADER_FLOATS};

    const LENGTH: f64 = 160.0;
    const NONE: i32 = -1;

    struct World {
        state: State,
        kit: u32,
        clearance: u32,
        tops: u32,
    }

    fn world() -> World {
        let mut state = State::new(None);
        let square = |x0: f64, z0: f64, x1: f64, z1: f64| vec![x0, z0, x1, z0, x1, z1, x0, z1];
        let outline = square(0.0, -40.0, LENGTH, 40.0);
        let mut floats = vec![LENGTH, LENGTH];
        for k in 0..COEFFICIENTS {
            floats.push(f64::from(u8::from(k == 0)));
        }
        for k in 0..COEFFICIENTS {
            floats.push(f64::from(u8::from(k == 4)));
        }
        assert_eq!(floats.len(), KIT_HEADER_FLOATS);
        let mut frame = vec![0.0; FRAME_FLOATS];
        frame[0] = LENGTH / 20.0;
        frame[COEFFICIENTS + 1] = LENGTH;
        for heading in 0..HEADINGS {
            let at = COEFFICIENTS + 2 + heading * 4;
            frame[at..at + 4].copy_from_slice(&[0.0, -40.0, LENGTH, 40.0]);
        }
        floats.extend(frame);
        for _ in 0..HEADINGS {
            floats.extend(&outline);
        }
        floats.extend([0.0; ENTRY_FLOATS]);
        state.floats = floats;
        state.words = vec![outline.len() as u32; HEADINGS];
        let kit = state.track_kit_new(1, state.floats.len()) as u32;
        let clearance = state.clearance_new() as u32;
        let tops = state.clearance_new() as u32;
        World {
            state,
            kit,
            clearance,
            tops,
        }
    }

    fn obstacles(world: &mut World, handle: u32, rects: &[[f64; 2]]) {
        world.state.words = vec![8; rects.len()];
        world.state.floats = rects
            .iter()
            .flat_map(|&[x0, x1]| [x0, -10.0, x1, -10.0, x1, 10.0, x0, 10.0])
            .collect();
        let count = world.state.floats.len();
        assert!(world.state.clearance_add(handle, rects.len(), count) >= 0);
    }

    fn request(world: &mut World, words: &[u32], floats: &[f64]) -> i32 {
        let mut staged = vec![DRAG_CHANNEL, words[0], floats.len() as u32];
        staged.extend_from_slice(&words[1..]);
        world.state.words = staged;
        world.state.floats = floats.to_vec();
        let begin = Begin {
            kit: world.kit,
            clearance: world.clearance,
            studless_tops: world.tops,
            start_heading: 0,
            final_heading: 0,
            start_owner: NONE,
            goal_owner: NONE,
            words: world.state.words.len(),
            arc_left_ldu: f64::INFINITY,
        };
        world.state.closure_begin(begin)
    }

    fn follow_floats() -> Vec<f64> {
        let mut floats = vec![0.0; COEFFICIENTS * 2 + 3];
        floats.extend([0.0; COEFFICIENTS]);
        floats.push(8.0);
        for k in 0..=64 {
            let x = f64::from(k) * 10.0;
            floats.extend([x, 0.0, x]);
        }
        floats
    }

    #[test]
    fn only_the_channel_word_opens_the_drag() {
        assert!(opens(&[DRAG_CHANNEL]));
        assert!(!opens(&[]));
        assert!(!opens(&[u32::MAX]));
        assert!(!opens(&[0]));
    }

    #[test]
    fn refuses_an_unknown_op_and_a_short_staging() {
        let mut world = world();
        assert_eq!(request(&mut world, &[99], &[]), BAD_TRACK_STAGING);
        assert_eq!(
            request(&mut world, &[OP_FOLLOW, FLAG_CLEARS, 1, 65], &[0.0; 4]),
            BAD_TRACK_STAGING
        );
        assert_eq!(
            request(&mut world, &[OP_STUDLESS, 1, 7], &[0.0; COEFFICIENTS]),
            FRAME_NOT_IN_KIT
        );
    }

    #[test]
    fn a_follow_asks_once_per_cleared_obstacle_and_reports_with_drag_codes() {
        let mut world = world();
        let clearance = world.clearance;
        obstacles(
            &mut world,
            clearance,
            &[[1.2 * LENGTH, 1.4 * LENGTH], [1.5 * LENGTH, 1.7 * LENGTH]],
        );
        let handle = request(
            &mut world,
            &[OP_FOLLOW, FLAG_CLEARS, 1, 65],
            &follow_floats(),
        ) as u32;
        let mut asked = Vec::new();
        while world.state.closure_advance(handle, 0) == DRAG_NEEDS_CLEAR {
            let blocker = world.state.out[0];
            asked.push(blocker);
            assert_eq!(world.state.out.len(), 7);
            world.state.words = vec![blocker];
            assert_eq!(
                world.state.closure_answer(handle, true, 2),
                BAD_TRACK_STAGING
            );
            assert_eq!(world.state.closure_answer(handle, true, 1), 0);
            assert!(asked.len() <= 2);
        }
        assert_eq!(asked, vec![0, 1]);
        assert_eq!(world.state.closure_advance(handle, 0), DRAG_DONE);
        assert_eq!(world.state.out[0], 4);
        assert_eq!(world.state.out[2] as i32, NONE);
        world.state.closure_drop(handle);
        assert_eq!(world.state.clearance_count(clearance), 2);
    }

    #[test]
    fn a_new_ramp_kit_forgets_the_heights_and_the_climb_of_the_one_before() {
        let mut world = world();
        let clearance = world.clearance;
        obstacles(&mut world, clearance, &[[1.2 * LENGTH, 1.4 * LENGTH]]);
        let mut piece = vec![0.0, 0.0, 0.0, 2.0, 1.0];
        piece.extend([0.0; 2 * RAMP_END_FLOATS + 2]);
        let kit = [OP_RAMP_KIT, 1, 1, 0, 1];
        let of_nothing = [OP_RAMP_BAND, 0, 2, 0, 0, 0];
        let of_a_pier = [OP_RAMP_BAND, 8, 8, 1, 5, 0, 0];
        let climbing = [OP_RAMP_DRAG, 1, 8, 14, 3];
        let followed = |world: &mut World| {
            let handle = request(world, &[OP_FOLLOW, 0, 1, 65], &follow_floats()) as u32;
            assert_eq!(world.state.closure_advance(handle, 0), DRAG_DONE);
            world.state.closure_drop(handle);
            (world.state.out[0], world.state.out[2] as i32)
        };
        assert_eq!(request(&mut world, &kit, &piece), 0);
        assert_eq!(request(&mut world, &of_nothing, &[0.0]), 0);
        assert_eq!(request(&mut world, &kit, &piece), 0);
        assert_eq!(request(&mut world, &of_a_pier, &[0.0]), 0);
        assert_eq!(request(&mut world, &climbing, &[]), 0);
        assert_eq!(followed(&mut world), (4, NONE));
        assert_eq!(request(&mut world, &kit, &piece), 0);
        assert_eq!(request(&mut world, &of_a_pier, &[0.0]), 0);
        assert_eq!(followed(&mut world), (1, 0));
    }

    #[test]
    fn a_studless_scan_asks_for_support_with_its_own_code() {
        let mut world = world();
        let tops = world.tops;
        obstacles(&mut world, tops, &[[1.2 * LENGTH, 1.4 * LENGTH]]);
        let handle = request(&mut world, &[OP_STUDLESS, 3, 0, 0, 0], &[0.0; COEFFICIENTS]) as u32;
        assert_eq!(world.state.closure_advance(handle, 0), DRAG_NEEDS_SUPPORT);
        assert_eq!(world.state.out[0], 0);
        assert_eq!(world.state.closure_answer(handle, false, 0), 0);
        assert_eq!(world.state.closure_advance(handle, 0), DRAG_DONE);
        assert_eq!(world.state.out[0], 1);
        assert_eq!(world.state.closure_answer(handle, true, 0), NOTHING_ASKED);
        world.state.closure_drop(handle);
    }

    #[test]
    fn blocker_and_covers_queries_answer_from_the_staged_outline() {
        let mut world = world();
        let clearance = world.clearance;
        obstacles(&mut world, clearance, &[[0.0, LENGTH], [20.0, LENGTH]]);
        let outline = [0.0, -5.0, 30.0, -5.0, 30.0, 5.0, 0.0, 5.0];
        let mut floats = vec![10.0, 0.0, 0.0, -5.0, 30.0, 5.0];
        floats.extend(outline);
        assert_eq!(
            request(
                &mut world,
                &[OP_BLOCKER, FLAG_BOX, 2, 0, NONE as u32, NONE as u32],
                &floats
            ),
            0
        );
        assert_eq!(world.state.out[0], 0);
        assert_eq!(
            request(
                &mut world,
                &[OP_BLOCKER, FLAG_BOX, 2, 1, 0, NONE as u32, 1],
                &floats
            ),
            0
        );
        assert_eq!(world.state.out[0] as i32, NONE);
        assert_eq!(
            request(
                &mut world,
                &[OP_COVERS],
                &[30.0, 0.0, 500.0, 0.0, 10.0, 0.0]
            ),
            3
        );
        assert_eq!(&world.state.out[..3], &[1, 0, 1]);
    }
}
