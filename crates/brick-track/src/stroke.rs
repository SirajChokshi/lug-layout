use brick_math::trig::{atan2, cos, sin};

use crate::clearance::{
    studless_top_blocker, Clearance, ClearanceError, Placed, NO_OBSTACLE, RUN_CROSSING,
};
use crate::kit::{add_rotated, normalize_heading, KitFrames, COEFFICIENTS, HEADINGS};
use crate::polygon::{plane_hypot, HEADING_RADIANS};
use crate::ramp_rest::{piece_heights, ramp_rises, RampBands, RampDrag, RampPose, RampScene};
use crate::seams::SeamLine;
use crate::seams::{exit_of, SeamKit};
use brick_math::zeta16::Pose16;

pub const LOOKAHEAD_PIECES: usize = 3;
pub const MAX_FOLLOWED_PIECES: usize = 512;
const HEADING_WEIGHT_PIECES_PER_RADIAN: f64 = 0.5;
const HALF_TURN: i32 = 8;
const LEAST_TURN_BACK_PIECES: f64 = 4.0;
const POINT_FLOATS: usize = 3;
pub(crate) const NO_FRAME: i32 = -1;

#[derive(Debug, Clone, PartialEq)]
pub enum StrokeError {
    Staging,
    Frame,
    Clearance(ClearanceError),
}

impl From<ClearanceError> for StrokeError {
    fn from(error: ClearanceError) -> Self {
        StrokeError::Clearance(error)
    }
}

#[derive(Clone, Debug, Default)]
pub struct StrokePath {
    points: Vec<[f64; 3]>,
}

#[derive(Clone, Copy, Debug)]
struct Projection {
    distance: f64,
    arc: f64,
    tangent: f64,
}

pub const CROSSING_APPROACH_FLOATS: usize = 9;
const SHORT_CROSSING_REACH: f64 = 2.0;

impl StrokePath {
    pub fn short_crossing_out_of_reach(&self, crossing: &[f64]) -> bool {
        let Ok([lx, lz, mx, mz, ex, ez, xx, xz, _]) =
            <[f64; CROSSING_APPROACH_FLOATS]>::try_from(crossing)
        else {
            return false;
        };
        let line_length = plane_hypot(mx - lx, mz - lz);
        if self.length() <= 0.0 || line_length <= 0.0 {
            return false;
        }
        let ux = (mx - lx) / line_length;
        let uz = (mz - lz) / line_length;
        let side = |x: f64, z: f64| ux * (z - lz) - uz * (x - lx);
        let along = |x: f64, z: f64| ux * (x - lx) + uz * (z - lz);
        let [sx, sz] = self.origin();
        let [end_x, end_z] = self.point_at(self.length());
        let start_side = side(sx, sz);
        let end_side = side(end_x, end_z);
        if end_side.abs() >= start_side.abs()
            || !self
                .points
                .iter()
                .all(|&[x, z, _]| side(x, z) * start_side > 0.0)
        {
            return false;
        }
        let mut low = f64::INFINITY;
        let mut high = f64::NEG_INFINITY;
        let mut include = |value: f64| {
            low = low.min(value);
            high = high.max(value);
        };
        for &[x, z, _] in &self.points {
            include(along(x, z));
        }
        let reach = start_side / (start_side - end_side);
        include(along(sx + (end_x - sx) * reach, sz + (end_z - sz) * reach));
        let crossing_at = along((ex + xx) / 2.0, (ez + xz) / 2.0);
        let distance = (low - crossing_at).max(crossing_at - high).max(0.0);
        distance > SHORT_CROSSING_REACH * line_length
    }

    pub fn short_crossing_approach(&self, crossing: &[f64]) -> Option<[f64; 2]> {
        let [lx, lz, mx, mz, ex, ez, xx, xz, exit_arc] =
            <[f64; CROSSING_APPROACH_FLOATS]>::try_from(crossing).ok()?;
        if self.length() <= 0.0 || exit_arc >= self.length() {
            return None;
        }
        let side = |x: f64, z: f64| (mx - lx) * (z - lz) - (mz - lz) * (x - lx);
        let entry_side = side(ex, ez);
        let exit_side = side(xx, xz);
        if entry_side * exit_side >= 0.0 {
            return None;
        }
        let stays_on_entry_side = self
            .points
            .iter()
            .all(|&[x, z, _]| side(x, z) * entry_side > 0.0);
        if !stays_on_entry_side {
            return None;
        }
        let [sx, sz] = self.origin();
        let end = self.end();
        if side(end[0], end[1]).abs() >= side(sx, sz).abs() {
            return None;
        }
        Some([ex - end[0], ez - end[1]])
    }

    pub fn of(floats: &[f64]) -> Option<StrokePath> {
        let points: Vec<[f64; 3]> = floats
            .as_chunks::<POINT_FLOATS>()
            .0
            .iter()
            .map(|&[x, z, arc]| [x, z, arc])
            .collect();
        (!points.is_empty() && floats.len().is_multiple_of(POINT_FLOATS))
            .then_some(StrokePath { points })
    }

    fn end(&self) -> [f64; 2] {
        self.point_at(self.length())
    }

    fn count(&self) -> usize {
        self.points.len()
    }

    pub fn length(&self) -> f64 {
        self.points[self.count() - 1][2]
    }

    pub fn origin(&self) -> [f64; 2] {
        [self.points[0][0], self.points[0][1]]
    }

    fn segment_at(&self, arc: f64) -> usize {
        let mut lo = 0;
        let mut hi = self.count() - 1;
        while hi - lo > 1 {
            let mid = (lo + hi) >> 1;
            if self.points[mid][2] <= arc {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        lo
    }

    pub(crate) fn point_at(&self, arc: f64) -> [f64; 2] {
        if self.count() == 1 {
            return [self.points[0][0], self.points[0][1]];
        }
        let clamped = arc.min(self.length()).max(0.0);
        let i = self.segment_at(clamped);
        let [ax, az, a] = self.points[i];
        let [bx, bz, b] = self.points[i + 1];
        let span = b - a;
        let t = if span > 0.0 {
            (clamped - a) / span
        } else {
            0.0
        };
        [ax + t * (bx - ax), az + t * (bz - az)]
    }

    pub fn read(&mut self, floats: &[f64]) -> bool {
        self.points.clear();
        if floats.is_empty() || !floats.len().is_multiple_of(POINT_FLOATS) {
            return false;
        }
        self.points
            .extend(floats.as_chunks::<POINT_FLOATS>().0.iter().copied());
        true
    }

    pub fn projection(
        &self,
        x: f64,
        z: f64,
        from_arc: f64,
        to_arc: f64,
        half_span: f64,
    ) -> [f64; 3] {
        let p = self.project(x, z, from_arc, to_arc, half_span);
        [p.distance, p.arc, p.tangent]
    }

    fn project(&self, x: f64, z: f64, from_arc: f64, to_arc: f64, half_span: f64) -> Projection {
        if self.count() == 1 {
            let [px, pz, _] = self.points[0];
            return Projection {
                distance: plane_hypot(x - px, z - pz),
                arc: 0.0,
                tangent: f64::NAN,
            };
        }
        let length = self.length();
        let from = from_arc.min(length).max(0.0);
        let to = to_arc.min(length).max(from);
        let mut best_distance = f64::INFINITY;
        let mut best_arc = from;
        for i in self.segment_at(from)..self.count() - 1 {
            let [ax, az, a] = self.points[i];
            if a > to {
                break;
            }
            let [bx, bz, b] = self.points[i + 1];
            let span = b - a;
            if span <= 0.0 {
                continue;
            }
            let dx = (bx - ax) / span;
            let dz = (bz - az) / span;
            let along = (x - ax) * dx + (z - az) * dz;
            let t = along.max(from - a).max(0.0).min(to - a).min(span);
            let distance = plane_hypot(x - (ax + t * dx), z - (az + t * dz));
            if distance < best_distance {
                best_distance = distance;
                best_arc = a + t;
            }
        }
        Projection {
            distance: best_distance,
            arc: best_arc,
            tangent: self.tangent_at(best_arc, half_span),
        }
    }

    pub(crate) fn tangent_at(&self, arc: f64, half_span: f64) -> f64 {
        let behind = self.point_at(arc - half_span);
        let ahead = self.point_at(arc + half_span);
        let (dx, dz) = (ahead[0] - behind[0], ahead[1] - behind[1]);
        if dx == 0.0 && dz == 0.0 {
            f64::NAN
        } else {
            atan2(dz, dx)
        }
    }
}

pub(crate) fn heading_error(heading: usize, tangent: f64) -> f64 {
    if tangent.is_nan() {
        return 0.0;
    }
    let d = heading as f64 * HEADING_RADIANS - tangent;
    atan2(sin(d), cos(d)).abs()
}

pub(crate) fn tightest_radius(kit: &KitFrames) -> f64 {
    kit.frames
        .iter()
        .map(|frame| {
            let left = normalize_heading(frame.turn);
            let steps = left.min(HEADINGS - left);
            frame.length_ldu / (steps as f64 * HEADING_RADIANS)
        })
        .fold(f64::INFINITY, f64::min)
}

pub fn exit_ldu(kit: &KitFrames, frame: usize, heading: usize) -> (f64, f64) {
    let mut turned = [0.0; COEFFICIENTS];
    add_rotated(&kit.frames[frame].delta, heading as i32, &mut turned, 1.0);
    studs_scaled(kit, &turned)
}

fn studs_scaled(kit: &KitFrames, c: &[f64; COEFFICIENTS]) -> (f64, f64) {
    let [x, z] = studs(kit, c);
    let stud = f64::from(brick_math::units::STUD_LDU);
    (x * stud, z * stud)
}

fn studs(kit: &KitFrames, c: &[f64; COEFFICIENTS]) -> [f64; 2] {
    let (cos_eighth, sin_eighth) = (kit.basis_x[1], kit.basis_z[1]);
    let root = kit.basis_x[2];
    [
        c[0] + (c[1] - c[7]) * cos_eighth + (c[2] - c[6]) * root + (c[3] - c[5]) * sin_eighth,
        c[4] + (c[3] + c[5]) * cos_eighth + (c[2] + c[6]) * root + (c[1] + c[7]) * sin_eighth,
    ]
}

#[derive(Clone, Copy)]
struct Branch<'a> {
    at: [f64; 2],
    heading: usize,
    progress: f64,
    depth: usize,
    seams: Option<(&'a SeamScene<'a>, Pose16)>,
}

pub struct SeamScene<'a> {
    pub kit: &'a SeamKit,
    pub seams: &'a [SeamLine],
}

impl SeamScene<'_> {
    pub fn clear(&self, frame: usize, travel: &Pose16) -> bool {
        frame >= self.kit.frames.len() || self.kit.clear(frame, travel, self.seams)
    }
}

pub struct StrokeSite<'a> {
    pub kit: &'a KitFrames,
    pub clearance: &'a mut Clearance,
    pub studless_tops: &'a Clearance,
    pub seams: Option<SeamScene<'a>>,
    pub ramps: Option<RampSite<'a>>,
}

pub struct RampSite<'a> {
    pub scene: &'a RampScene,
    pub clearances: &'a [Option<Clearance>],
    pub drag: RampDrag,
}

#[derive(Clone, Copy, Debug)]
pub struct Entry {
    pub connector: [f64; COEFFICIENTS],
    pub heading: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub frame: usize,
    pub heading: usize,
    pub studs: [f64; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct Followed {
    pub frames: Vec<usize>,
    pub progress: Vec<f64>,
    pub blocked: i32,
    pub blocker: i32,
    pub joined: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Asked {
    Clear {
        blocker: i32,
        placement: Placement,
    },
    Support {
        frame: usize,
        heading: usize,
        coefficients: [f64; COEFFICIENTS],
    },
}

enum Phase {
    Choose,
    Retry {
        frame: usize,
        except: [i32; 2],
        hit: i32,
    },
    Done(Followed),
}

pub struct Goal {
    pub coefficients: [f64; COEFFICIENTS],
    pub heading: usize,
    pub owner: i32,
}

pub struct Follow {
    stroke: StrokePath,
    origin: [f64; 2],
    start: [f64; COEFFICIENTS],
    entries: Vec<Entry>,
    goal: Option<Goal>,
    start_owner: i32,
    clears: bool,
    max_length: f64,
    window: f64,
    tangent_span: f64,
    heading_weight: f64,
    mark: usize,
    coefficients: [f64; COEFFICIENTS],
    heading: usize,
    at: [f64; 2],
    progress: f64,
    laid: f64,
    alongside: f64,
    full_turn: f64,
    end: [f64; 2],
    nearest: usize,
    nearest_distance: f64,
    chosen: Vec<usize>,
    chosen_progress: Vec<f64>,
    skips: Vec<i32>,
    plan: Vec<usize>,
    plan_straights: Vec<bool>,
    plan_rises: Vec<i32>,
    covering: Vec<i32>,
    phase: Phase,
    travel: Pose16,
}

pub struct FollowStart {
    pub stroke: StrokePath,
    pub start: [f64; COEFFICIENTS],
    pub heading: usize,
    pub entries: Vec<Entry>,
    pub goal: Option<Goal>,
    pub start_owner: i32,
    pub clears: bool,
    pub from_arc: f64,
}

impl Follow {
    pub fn new(site: &mut StrokeSite<'_>, from: FollowStart) -> Result<Follow, StrokeError> {
        if from.entries.len() != site.kit.frames.len() {
            return Err(StrokeError::Staging);
        }
        let max_length = site
            .kit
            .frames
            .iter()
            .fold(f64::NEG_INFINITY, |most, frame| most.max(frame.length_ldu));
        let origin = pose_ldu(site.kit, &from.start, &[0.0; COEFFICIENTS]);
        let laid = from.from_arc.min(from.stroke.length());
        let radius = tightest_radius(site.kit);
        let mut follow = Follow {
            laid,
            alongside: laid,
            full_turn: if radius.is_finite() {
                std::f64::consts::TAU * radius
            } else {
                0.0
            },
            end: from.stroke.end(),
            nearest: 0,
            nearest_distance: f64::INFINITY,
            stroke: from.stroke,
            origin,
            start: from.start,
            entries: from.entries,
            goal: from.goal,
            start_owner: from.start_owner,
            clears: from.clears,
            max_length,
            window: 2.0 * max_length,
            tangent_span: max_length / 2.0,
            heading_weight: HEADING_WEIGHT_PIECES_PER_RADIAN * max_length,
            mark: site.clearance.count(),
            coefficients: [0.0; COEFFICIENTS],
            heading: from.heading,
            at: origin,
            progress: 0.0,
            chosen: Vec::new(),
            chosen_progress: Vec::new(),
            skips: Vec::new(),
            plan: Vec::with_capacity(MAX_FOLLOWED_PIECES),
            plan_straights: Vec::with_capacity(MAX_FOLLOWED_PIECES),
            plan_rises: Vec::with_capacity(MAX_FOLLOWED_PIECES),
            covering: Vec::with_capacity(8),
            phase: Phase::Choose,
            travel: Pose16::new(from.start.map(|c| c as i64), from.heading as i64),
        };
        follow.progress = follow.progress_of(origin, from.from_arc);
        follow.chosen_progress.push(follow.progress);
        Ok(follow)
    }

    pub fn mark(&self) -> usize {
        self.mark
    }

    pub fn release(&self, clearance: &mut Clearance) {
        clearance.truncate(self.mark);
    }

    fn projection(&self, at: [f64; 2], from: f64) -> Projection {
        self.stroke
            .project(at[0], at[1], from, from + self.window, self.tangent_span)
    }

    fn progress_of(&self, at: [f64; 2], from: f64) -> f64 {
        from.max(self.projection(at, from).arc)
    }

    fn branch_cost(&self, kit: &KitFrames, frame: usize, from: Branch<'_>) -> f64 {
        let Branch {
            at,
            heading,
            progress,
            depth,
            seams,
        } = from;
        let mut next_seams = seams;
        if let Some((scene, travel)) = seams {
            if let Some(piece) = scene.kit.frames.get(frame) {
                if !scene.clear(frame, &travel) {
                    return f64::INFINITY;
                }
                next_seams = Some((scene, exit_of(piece, &travel)));
            }
        }
        let (ex, ez) = exit_ldu(kit, frame, heading);
        let exit = [at[0] + ex, at[1] + ez];
        let exit_heading = normalize_heading(heading as i32 + kit.frames[frame].turn);
        let p = self.projection(exit, progress);
        let arc = progress.max(p.arc);
        let cost = p.distance + self.heading_weight * heading_error(exit_heading, p.tangent);
        if depth == 1 || arc >= self.stroke.length() {
            return cost;
        }
        let mut best_child = f64::INFINITY;
        for g in 0..kit.frames.len() {
            let child = self.branch_cost(
                kit,
                g,
                Branch {
                    at: exit,
                    heading: exit_heading,
                    progress: arc,
                    depth: depth - 1,
                    seams: next_seams,
                },
            );
            if child < best_child {
                best_child = child;
            }
        }
        cost + best_child
    }

    fn branch_from<'s>(&self, seams: Option<(&'s SeamScene<'s>, Pose16)>) -> Branch<'s> {
        Branch {
            at: self.at,
            heading: self.heading,
            progress: self.progress,
            depth: LOOKAHEAD_PIECES,
            seams,
        }
    }

    fn seam_clear(&self, site: &StrokeSite<'_>, frame: usize) -> bool {
        site.seams
            .as_ref()
            .is_none_or(|scene| scene.clear(frame, &self.travel))
    }

    fn choose(&self, site: &StrokeSite<'_>) -> Option<usize> {
        let kit = site.kit;
        let seams = site.seams.as_ref().map(|scene| (scene, self.travel));
        let mut best = None;
        let mut best_cost = f64::INFINITY;
        for f in 0..kit.frames.len() {
            let cost = self.branch_cost(kit, f, self.branch_from(seams));
            if cost < best_cost {
                best_cost = cost;
                best = Some(f);
            }
        }
        if best.is_some() || seams.is_none() {
            return best.or((!kit.frames.is_empty()).then_some(0));
        }
        for f in 0..kit.frames.len() {
            if !self.seam_clear(site, f) {
                continue;
            }
            let cost = self.branch_cost(kit, f, self.branch_from(None));
            if cost < best_cost {
                best_cost = cost;
                best = Some(f);
            }
        }
        best
    }

    fn placement_pose(&self, frame: usize) -> RampPose {
        let entry = self.entries[frame];
        let heading = normalize_heading(self.heading as i32 + HALF_TURN - entry.heading);
        let mut position = self.start;
        for k in 0..COEFFICIENTS {
            position[k] += self.coefficients[k];
        }
        add_rotated(&entry.connector, heading as i32, &mut position, -1.0);
        RampPose {
            position,
            heading: heading as i32,
        }
    }

    fn step_cursor(&mut self, kit: &KitFrames, frame: usize) {
        let piece = &kit.frames[frame];
        add_rotated(
            &piece.delta,
            self.heading as i32,
            &mut self.coefficients,
            1.0,
        );
        self.heading = normalize_heading(self.heading as i32 + piece.turn);
        let (sx, sz) = kit.coefficients_ldu(&self.coefficients);
        self.at = [self.origin[0] + sx, self.origin[1] + sz];
        self.go_on(piece.length_ldu);
    }

    fn go_on(&mut self, piece_length: f64) {
        let here = self.projection(self.at, self.progress);
        self.progress = self.progress.max(here.arc);
        self.laid += piece_length;
        if here.distance <= self.max_length / 2.0 {
            self.alongside = self.laid;
        }
    }

    fn most_drawn(&self) -> f64 {
        self.stroke.length() + self.max_length
    }

    fn note_end(&mut self) {
        let distance = plane_hypot(self.at[0] - self.end[0], self.at[1] - self.end[1]);
        if self.laid <= self.most_drawn() || distance < self.nearest_distance {
            self.nearest = self.chosen.len();
            self.nearest_distance = distance;
        }
    }

    fn ends_before(&self, piece_length: f64) -> bool {
        let length = self.stroke.length();
        let most = if self.goal.is_some() || length < LEAST_TURN_BACK_PIECES * self.max_length {
            self.most_drawn()
        } else {
            self.most_drawn().max(self.alongside + self.full_turn)
        };
        length - self.progress < piece_length / 2.0 || self.laid + piece_length > most
    }

    fn plan_along(&mut self, site: &StrokeSite<'_>, frame: usize) {
        let kit = site.kit;
        let saved = (
            self.coefficients,
            self.heading,
            self.at,
            self.progress,
            self.laid,
            self.alongside,
        );
        self.plan.clear();
        self.plan.extend_from_slice(&self.chosen);
        self.plan.push(frame);
        self.step_cursor(kit, frame);
        while self.plan.len() < MAX_FOLLOWED_PIECES {
            if let Some(goal) = &self.goal {
                if self.heading == goal.heading && self.coefficients == goal.coefficients {
                    break;
                }
            }
            let Some(next) = self.choose(site) else {
                break;
            };
            let piece_length = kit.frames[next].length_ldu;
            if self.ends_before(piece_length) {
                break;
            }
            self.plan.push(next);
            self.step_cursor(kit, next);
        }
        (
            self.coefficients,
            self.heading,
            self.at,
            self.progress,
            self.laid,
            self.alongside,
        ) = saved;
    }

    fn rests_on(&mut self, site: &StrokeSite<'_>, frame: usize, hit: i32) -> bool {
        let Some(ramps) = &site.ramps else {
            return false;
        };
        let scene = ramps.scene;
        let bands = RampBands {
            scene,
            kit: site.kit,
            clearances: ramps.clearances,
            here_handle: ramps.drag.clearance,
            here: &*site.clearance,
        };
        let owner = bands.owner_of(ramps.drag.clearance, hit);
        if owner == NO_OBSTACLE {
            return false;
        }
        let Some(&piece) = scene.frame_pieces.get(frame) else {
            return false;
        };
        let pose = self.placement_pose(frame);
        let at = self.chosen.len();
        self.plan_along(site, frame);
        self.plan_straights.clear();
        self.plan_straights
            .extend(self.plan.iter().map(|&f| site.kit.frames[f].turn == 0));
        ramp_rises(
            ramps.drag.from,
            ramps.drag.toward,
            ramps.drag.rise_per_piece,
            &self.plan_straights,
            &mut self.plan_rises,
        );
        let plan = &self.plan;
        let (y_plates, rise) = piece_heights(
            ramps.drag.from,
            &self.plan_rises,
            |i| scene.frame_enters_low.get(plan[i]).copied().unwrap_or(true),
            at,
        );
        let carried = if rise == 0 && y_plates > ramps.drag.from {
            bands.level_rests_on(piece, pose, y_plates, owner, &mut self.covering)
        } else {
            bands.rests_on(piece, pose, y_plates, rise, owner, &mut self.covering)
        };
        if !carried {
            return false;
        }
        if !self.skips.contains(&hit) {
            self.skips.push(hit);
        }
        bands.owner_ids(ramps.drag.clearance, owner, &mut self.skips);
        true
    }

    fn blocker(
        &self,
        site: &StrokeSite<'_>,
        frame: usize,
        except: [i32; 2],
    ) -> Result<i32, StrokeError> {
        let piece = &site.kit.frames[frame];
        let placed = Placed {
            outline: piece.outline(self.heading),
            bounds: &piece.boxes[self.heading],
            x: self.at[0],
            z: self.at[1],
        };
        Ok(site
            .clearance
            .blocker_except(placed, &except, &self.skips)?)
    }

    fn finish(&mut self, site: &mut StrokeSite<'_>, blocked: i32, blocker: i32, joined: bool) {
        site.clearance.truncate(self.mark);
        self.phase = Phase::Done(self.nearest_run(blocked, blocker, joined));
    }

    fn nearest_run(&self, blocked: i32, blocker: i32, joined: bool) -> Followed {
        let cut = !joined && self.nearest < self.chosen.len();
        let pieces = if cut { self.nearest } else { self.chosen.len() };
        Followed {
            frames: self.chosen[..pieces].to_vec(),
            progress: self.chosen_progress[..=pieces].to_vec(),
            blocked: if cut { NO_FRAME } else { blocked },
            blocker: if cut { NO_OBSTACLE } else { blocker },
            joined,
        }
    }

    pub fn advance(&mut self, site: &mut StrokeSite<'_>) -> Result<Option<Asked>, StrokeError> {
        loop {
            let (frame, except, hit) = match self.phase {
                Phase::Done(_) => return Ok(None),
                Phase::Retry { frame, except, hit } => (frame, except, hit),
                Phase::Choose => {
                    if self.chosen.len() >= MAX_FOLLOWED_PIECES || site.kit.frames.is_empty() {
                        self.finish(site, NO_FRAME, NO_OBSTACLE, false);
                        return Ok(None);
                    }
                    let Some(frame) = self.choose(site) else {
                        self.finish(site, 0, NO_OBSTACLE, false);
                        return Ok(None);
                    };
                    let piece_length = site.kit.frames[frame].length_ldu;
                    if self.ends_before(piece_length) {
                        self.finish(site, NO_FRAME, NO_OBSTACLE, false);
                        return Ok(None);
                    }
                    let except = [
                        if self.chosen.is_empty() {
                            self.start_owner
                        } else {
                            (self.mark + self.chosen.len() - 1) as i32
                        },
                        match &self.goal {
                            Some(goal) if self.lands(site.kit, frame) => goal.owner,
                            _ => NO_OBSTACLE,
                        },
                    ];
                    self.skips.clear();
                    let hit = self.blocker(site, frame, except)?;
                    (frame, except, hit)
                }
            };
            if hit != NO_OBSTACLE && (hit as usize) < self.mark && self.rests_on(site, frame, hit) {
                let next = self.blocker(site, frame, except)?;
                self.phase = Phase::Retry {
                    frame,
                    except,
                    hit: next,
                };
                continue;
            }
            if hit != NO_OBSTACLE && (hit as usize) < self.mark && self.clears {
                self.phase = Phase::Retry { frame, except, hit };
                return Ok(Some(Asked::Clear {
                    blocker: hit,
                    placement: piece_placement(
                        site.kit,
                        &self.entries,
                        &self.start,
                        &self.coefficients,
                        self.heading,
                        frame,
                    ),
                }));
            }
            if hit != NO_OBSTACLE {
                let blocker = if hit as usize >= self.mark {
                    RUN_CROSSING
                } else {
                    hit
                };
                self.finish(site, frame as i32, blocker, false);
                return Ok(None);
            }
            lay(site, frame, self.heading, self.at)?;
            self.chosen.push(frame);
            if let Some(piece) = site
                .seams
                .as_ref()
                .and_then(|scene| scene.kit.frames.get(frame))
            {
                self.travel = exit_of(piece, &self.travel);
            }
            let piece = &site.kit.frames[frame];
            add_rotated(
                &piece.delta,
                self.heading as i32,
                &mut self.coefficients,
                1.0,
            );
            self.heading = normalize_heading(self.heading as i32 + piece.turn);
            let (sx, sz) = site.kit.coefficients_ldu(&self.coefficients);
            self.at = [self.origin[0] + sx, self.origin[1] + sz];
            self.go_on(piece.length_ldu);
            self.chosen_progress.push(self.progress);
            self.note_end();
            self.phase = Phase::Choose;
            if let Some(goal) = &self.goal {
                if self.heading == goal.heading && self.coefficients == goal.coefficients {
                    self.finish(site, NO_FRAME, NO_OBSTACLE, true);
                    return Ok(None);
                }
            }
        }
    }

    fn lands(&self, kit: &KitFrames, frame: usize) -> bool {
        let Some(goal) = &self.goal else {
            return false;
        };
        let piece = &kit.frames[frame];
        let mut next = self.coefficients;
        add_rotated(&piece.delta, self.heading as i32, &mut next, 1.0);
        normalize_heading(self.heading as i32 + piece.turn) == goal.heading
            && next == goal.coefficients
    }

    pub fn answer(&mut self, site: &StrokeSite<'_>, cleared: bool, skips: &[u32]) -> bool {
        let Phase::Retry { frame, except, hit } = self.phase else {
            return false;
        };
        if cleared {
            for id in std::iter::once(hit).chain(skips.iter().map(|&id| id as i32)) {
                if !self.skips.contains(&id) {
                    self.skips.push(id);
                }
            }
        }
        if !cleared {
            let blocker = if hit as usize >= self.mark {
                RUN_CROSSING
            } else {
                hit
            };
            self.phase = Phase::Done(self.nearest_run(frame as i32, blocker, false));
            return true;
        }
        let next = self.blocker(site, frame, except).unwrap_or(hit);
        self.phase = Phase::Retry {
            frame,
            except,
            hit: next,
        };
        true
    }

    pub fn followed(&self) -> Option<&Followed> {
        match &self.phase {
            Phase::Done(followed) => Some(followed),
            _ => None,
        }
    }
}

pub fn lay(
    site: &mut StrokeSite<'_>,
    frame: usize,
    heading: usize,
    at: [f64; 2],
) -> Result<(), StrokeError> {
    let piece = &site.kit.frames[frame];
    site.clearance
        .add_shifted(piece.outline(heading).points, at[0], at[1])?;
    Ok(())
}

pub(crate) fn piece_placement(
    kit: &KitFrames,
    entries: &[Entry],
    start: &[f64; COEFFICIENTS],
    offset: &[f64; COEFFICIENTS],
    heading: usize,
    frame: usize,
) -> Placement {
    let entry = entries[frame];
    let placed = normalize_heading(heading as i32 + HALF_TURN - entry.heading);
    let mut shift = *offset;
    add_rotated(&entry.connector, placed as i32, &mut shift, -1.0);
    let mut sum = *start;
    for k in 0..COEFFICIENTS {
        sum[k] += shift[k];
    }
    Placement {
        frame,
        heading: placed,
        studs: studs(kit, &sum),
    }
}

pub fn pose_ldu(
    kit: &KitFrames,
    start: &[f64; COEFFICIENTS],
    offset: &[f64; COEFFICIENTS],
) -> [f64; 2] {
    let mut sum = *start;
    for k in 0..COEFFICIENTS {
        sum[k] += offset[k];
    }
    let (x, z) = studs_scaled(kit, &sum);
    [x, z]
}

pub fn run_frames(kit: &KitFrames, frames: &[usize]) -> Result<(), StrokeError> {
    if frames.iter().all(|&frame| frame < kit.frames.len()) {
        Ok(())
    } else {
        Err(StrokeError::Frame)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Studless {
    pub supported: usize,
    pub blocker: i32,
}

pub struct StudlessScan {
    frames: Vec<usize>,
    start: [f64; COEFFICIENTS],
    coefficients: [f64; COEFFICIENTS],
    heading: usize,
    start_owner: i32,
    last_owner: i32,
    mark: usize,
    at: usize,
    done: Option<Studless>,
}

impl StudlessScan {
    pub fn new(
        site: &StrokeSite<'_>,
        frames: Vec<usize>,
        start: [f64; COEFFICIENTS],
        heading: usize,
        owners: [i32; 2],
    ) -> Result<StudlessScan, StrokeError> {
        run_frames(site.kit, &frames)?;
        Ok(StudlessScan {
            frames,
            start,
            coefficients: [0.0; COEFFICIENTS],
            heading,
            start_owner: owners[0],
            last_owner: owners[1],
            mark: site.clearance.count(),
            at: 0,
            done: None,
        })
    }

    fn position(&self, kit: &KitFrames) -> [f64; 2] {
        pose_ldu(kit, &self.start, &self.coefficients)
    }

    pub fn advance(&mut self, site: &mut StrokeSite<'_>) -> Result<Option<Asked>, StrokeError> {
        while self.done.is_none() {
            if self.at >= self.frames.len() {
                site.clearance.truncate(self.mark);
                self.done = Some(Studless {
                    supported: self.frames.len(),
                    blocker: NO_OBSTACLE,
                });
                break;
            }
            let frame = self.frames[self.at];
            let last = self.at + 1 == self.frames.len();
            let except = [
                if self.at == 0 {
                    self.start_owner
                } else {
                    (self.mark + self.at - 1) as i32
                },
                if last { self.last_owner } else { NO_OBSTACLE },
            ];
            let at = self.position(site.kit);
            let piece = &site.kit.frames[frame];
            let placed = Placed {
                outline: piece.outline(self.heading),
                bounds: &piece.boxes[self.heading],
                x: at[0],
                z: at[1],
            };
            let top = site
                .studless_tops
                .blocker_beside_joins(placed, site.clearance, except)?;
            if top != NO_OBSTACLE {
                return Ok(Some(Asked::Support {
                    frame,
                    heading: self.heading,
                    coefficients: self.coefficients,
                }));
            }
            self.step(site)?;
        }
        Ok(None)
    }

    fn step(&mut self, site: &mut StrokeSite<'_>) -> Result<(), StrokeError> {
        let frame = self.frames[self.at];
        let at = self.position(site.kit);
        lay(site, frame, self.heading, at)?;
        let piece = &site.kit.frames[frame];
        add_rotated(
            &piece.delta,
            self.heading as i32,
            &mut self.coefficients,
            1.0,
        );
        self.heading = normalize_heading(self.heading as i32 + piece.turn);
        self.at += 1;
        Ok(())
    }

    pub fn answer(
        &mut self,
        site: &mut StrokeSite<'_>,
        supported: bool,
        top: i32,
    ) -> Result<bool, StrokeError> {
        if self.done.is_some() || self.at >= self.frames.len() {
            return Ok(false);
        }
        if supported {
            self.step(site)?;
        } else {
            site.clearance.truncate(self.mark);
            self.done = Some(Studless {
                supported: self.at,
                blocker: studless_top_blocker(top),
            });
        }
        Ok(true)
    }

    pub fn top(&self, site: &StrokeSite<'_>) -> Result<i32, StrokeError> {
        let frame = self.frames[self.at];
        let last = self.at + 1 == self.frames.len();
        let except = [
            if self.at == 0 {
                self.start_owner
            } else {
                (self.mark + self.at - 1) as i32
            },
            if last { self.last_owner } else { NO_OBSTACLE },
        ];
        let at = self.position(site.kit);
        let piece = &site.kit.frames[frame];
        let placed = Placed {
            outline: piece.outline(self.heading),
            bounds: &piece.boxes[self.heading],
            x: at[0],
            z: at[1],
        };
        Ok(site
            .studless_tops
            .blocker_beside_joins(placed, site.clearance, except)?)
    }

    pub fn mark(&self) -> usize {
        self.mark
    }

    pub fn release(&self, clearance: &mut Clearance) {
        clearance.truncate(self.mark);
    }

    pub fn scanned(&self) -> Option<&Studless> {
        self.done.as_ref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LENGTH: f64 = 160.0;
    const HALF_WIDTH: f64 = 40.0;

    fn basis(k: usize) -> (f64, f64) {
        let turn = k as f64 * HEADING_RADIANS;
        (cos(turn), sin(turn))
    }

    fn straight_kit() -> KitFrames {
        let outlines: Vec<Vec<f64>> = (0..16)
            .map(|heading| {
                let (c, s) = basis(heading);
                [
                    [0.0, -HALF_WIDTH],
                    [LENGTH, -HALF_WIDTH],
                    [LENGTH, HALF_WIDTH],
                    [0.0, HALF_WIDTH],
                ]
                .iter()
                .flat_map(|&[x, z]| [c * x - s * z, s * x + c * z])
                .collect()
            })
            .collect();
        let mut boxes = [[0.0; 4]; 16];
        for (heading, bounds) in boxes.iter_mut().enumerate() {
            *bounds = crate::polygon::outline_box(&outlines[heading]);
        }
        let mut delta = [0.0; COEFFICIENTS];
        delta[0] = LENGTH / 20.0;
        KitFrames {
            frames: vec![crate::kit::Frame::new(delta, 0, LENGTH, boxes, outlines)],
            max_step_ldu: LENGTH,
            min_length_ldu: LENGTH,
            basis_x: std::array::from_fn(|k| basis(k).0),
            basis_z: std::array::from_fn(|k| basis(k).1),
        }
    }

    fn line(length: f64) -> StrokePath {
        let mut floats = Vec::new();
        let mut x = 0.0;
        while x <= length {
            floats.extend([x, 0.0, x]);
            x += 10.0;
        }
        StrokePath::of(&floats).unwrap()
    }

    fn rect(x0: f64, x1: f64) -> Vec<f64> {
        vec![x0, -10.0, x1, -10.0, x1, 10.0, x0, 10.0]
    }

    fn start(clears: bool, goal: Option<Goal>) -> FollowStart {
        FollowStart {
            stroke: line(4.0 * LENGTH),
            start: [0.0; COEFFICIENTS],
            heading: 0,
            entries: vec![Entry {
                connector: [0.0; COEFFICIENTS],
                heading: 8,
            }],
            goal,
            start_owner: NO_OBSTACLE,
            clears,
            from_arc: 0.0,
        }
    }

    #[test]
    fn follows_a_straight_stroke_and_lands_on_its_goal() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut goal = [0.0; COEFFICIENTS];
        goal[0] = 2.0 * LENGTH / 20.0;
        let mut follow = Follow::new(
            &mut site,
            start(
                false,
                Some(Goal {
                    coefficients: goal,
                    heading: 0,
                    owner: NO_OBSTACLE,
                }),
            ),
        )
        .unwrap();
        assert_eq!(follow.advance(&mut site).unwrap(), None);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames, vec![0, 0]);
        assert!(followed.joined);
        assert_eq!(followed.blocker, NO_OBSTACLE);
        assert_eq!(followed.progress.len(), 3);
        assert_eq!(site.clearance.count(), 0);
    }

    #[test]
    fn keeps_every_cleared_obstacle_skipped_for_one_piece() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        clearance.add(&rect(1.2 * LENGTH, 1.4 * LENGTH)).unwrap();
        clearance.add(&rect(1.5 * LENGTH, 1.7 * LENGTH)).unwrap();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut follow = Follow::new(&mut site, start(true, None)).unwrap();
        let mut asked = Vec::new();
        while let Some(Asked::Clear { blocker, .. }) = follow.advance(&mut site).unwrap() {
            asked.push(blocker);
            assert!(asked.len() <= 2);
            assert!(follow.answer(&site, true, &[blocker as u32]));
        }
        assert_eq!(asked, vec![0, 1]);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames.len(), 4);
        assert_eq!(followed.blocker, NO_OBSTACLE);
    }

    #[test]
    fn a_cleared_blocker_takes_its_siblings_with_it() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        clearance.add(&rect(1.2 * LENGTH, 1.4 * LENGTH)).unwrap();
        clearance.add(&rect(1.5 * LENGTH, 1.7 * LENGTH)).unwrap();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut follow = Follow::new(&mut site, start(true, None)).unwrap();
        let mut asked = Vec::new();
        while let Some(Asked::Clear { blocker, .. }) = follow.advance(&mut site).unwrap() {
            asked.push(blocker);
            assert!(asked.len() <= 1);
            assert!(follow.answer(&site, true, &[1]));
        }
        assert_eq!(asked, vec![0]);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames.len(), 4);
        assert_eq!(followed.blocker, NO_OBSTACLE);
    }

    #[test]
    fn a_yes_alone_skips_the_obstacle_it_answers() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        clearance.add(&rect(1.2 * LENGTH, 1.4 * LENGTH)).unwrap();
        clearance.add(&rect(1.5 * LENGTH, 1.7 * LENGTH)).unwrap();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut follow = Follow::new(&mut site, start(true, None)).unwrap();
        let mut asked = Vec::new();
        while let Some(Asked::Clear { blocker, .. }) = follow.advance(&mut site).unwrap() {
            asked.push(blocker);
            assert!(asked.len() <= 2);
            assert!(follow.answer(&site, true, &[]));
        }
        assert_eq!(asked, vec![0, 1]);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames.len(), 4);
        assert_eq!(followed.blocker, NO_OBSTACLE);
    }

    #[test]
    fn an_uncleared_obstacle_stops_the_stroke() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        clearance.add(&rect(1.2 * LENGTH, 1.4 * LENGTH)).unwrap();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut follow = Follow::new(&mut site, start(true, None)).unwrap();
        assert!(follow.advance(&mut site).unwrap().is_some());
        assert!(follow.answer(&site, false, &[]));
        assert_eq!(follow.advance(&mut site).unwrap(), None);
        follow.release(site.clearance);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames, vec![0]);
        assert_eq!(followed.blocked, 0);
        assert_eq!(followed.blocker, 0);
        assert_eq!(site.clearance.count(), 1);
    }

    #[test]
    fn an_unsupported_studless_top_refuses_the_piece_on_it() {
        let kit = straight_kit();
        let mut clearance = Clearance::default();
        let mut tops = Clearance::default();
        tops.add(&rect(2.2 * LENGTH, 2.4 * LENGTH)).unwrap();
        let mut site = StrokeSite {
            seams: None,
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut scan = StudlessScan::new(
            &site,
            vec![0, 0, 0],
            [0.0; COEFFICIENTS],
            0,
            [NO_OBSTACLE; 2],
        )
        .unwrap();
        assert!(matches!(
            scan.advance(&mut site).unwrap(),
            Some(Asked::Support {
                frame: 0,
                heading: 0,
                ..
            })
        ));
        let top = scan.top(&site).unwrap();
        assert!(scan.answer(&mut site, false, top).unwrap());
        assert_eq!(
            scan.scanned(),
            Some(&Studless {
                supported: 2,
                blocker: studless_top_blocker(0),
            })
        );
        let mut again = StudlessScan::new(
            &site,
            vec![0, 0, 0],
            [0.0; COEFFICIENTS],
            0,
            [NO_OBSTACLE; 2],
        )
        .unwrap();
        assert!(again.advance(&mut site).unwrap().is_some());
        assert!(again.answer(&mut site, true, 0).unwrap());
        assert_eq!(again.advance(&mut site).unwrap(), None);
        assert_eq!(
            again.scanned(),
            Some(&Studless {
                supported: 3,
                blocker: NO_OBSTACLE,
            })
        );
    }

    #[test]
    fn projects_onto_the_stroke_ahead_of_the_given_arc() {
        let path = line(LENGTH);
        let [distance, arc, tangent] = path.projection(50.0, 30.0, 0.0, LENGTH, 10.0);
        assert_eq!(distance, 30.0);
        assert_eq!(arc, 50.0);
        assert_eq!(tangent, 0.0);
        assert!(StrokePath::of(&[0.0, 0.0]).is_none());
    }

    fn seam_pose(x: i64, z: i64, heading: i64) -> Pose16 {
        let mut position = [0; COEFFICIENTS];
        position[0] = x;
        position[4] = z;
        Pose16::new(position, heading)
    }

    fn seam_frame(
        exit: Pose16,
        min_x: i64,
        min_z: i64,
        max_x: i64,
        max_z: i64,
    ) -> crate::seams::SeamFrame {
        use crate::plan_track::{Outline, OutlineEdge};
        let units = 1_000_000;
        crate::seams::SeamFrame {
            entry: seam_pose(0, 0, 8),
            exit,
            outline: Outline {
                units_per_ldu: units,
                points: vec![
                    [min_x * units, min_z * units],
                    [max_x * units, min_z * units],
                    [max_x * units, max_z * units],
                    [min_x * units, max_z * units],
                ],
                edges: (0..4)
                    .map(|k| OutlineEdge {
                        from: k,
                        to: (k + 1) % 4,
                        weight: 1,
                    })
                    .collect(),
                ends: vec![seam_pose(0, 0, 8), exit],
            },
        }
    }

    fn turning_kit() -> KitFrames {
        let mut kit = straight_kit();
        let mut delta = [0.0; COEFFICIENTS];
        delta[4] = LENGTH / 20.0;
        let outlines: Vec<Vec<f64>> = (0..16)
            .map(|heading| {
                let (c, s) = basis(heading);
                [
                    [-HALF_WIDTH, 0.0],
                    [HALF_WIDTH, 0.0],
                    [HALF_WIDTH, LENGTH],
                    [-HALF_WIDTH, LENGTH],
                ]
                .iter()
                .flat_map(|&[x, z]| [c * x - s * z, s * x + c * z])
                .collect()
            })
            .collect();
        let mut boxes = [[0.0; 4]; 16];
        for (heading, bounds) in boxes.iter_mut().enumerate() {
            *bounds = crate::polygon::outline_box(&outlines[heading]);
        }
        kit.frames
            .push(crate::kit::Frame::new(delta, 4, LENGTH, boxes, outlines));
        kit
    }

    #[test]
    fn lays_a_seam_clear_piece_when_nothing_can_continue_past_the_seam() {
        let kit = turning_kit();
        let seams = SeamKit::new(vec![
            seam_frame(seam_pose(8, 0, 0), 0, -40, 160, 40),
            seam_frame(seam_pose(0, 8, 4), -40, 0, 40, 160),
        ]);
        let lines = [
            SeamLine {
                along_x: false,
                line: 80.0,
                from: -2000.0,
                to: 2000.0,
            },
            SeamLine {
                along_x: true,
                line: 240.0,
                from: -2000.0,
                to: 2000.0,
            },
            SeamLine {
                along_x: false,
                line: -80.0,
                from: -2000.0,
                to: 2000.0,
            },
        ];
        let mut clearance = Clearance::default();
        let tops = Clearance::default();
        let mut site = StrokeSite {
            seams: Some(SeamScene {
                kit: &seams,
                seams: &lines,
            }),
            kit: &kit,
            clearance: &mut clearance,
            studless_tops: &tops,
            ramps: None,
        };
        let mut from = start(false, None);
        from.entries.push(Entry {
            connector: [0.0; COEFFICIENTS],
            heading: 8,
        });
        let mut follow = Follow::new(&mut site, from).unwrap();
        assert_eq!(follow.advance(&mut site).unwrap(), None);
        let followed = follow.followed().unwrap();
        assert_eq!(followed.frames, vec![1]);
    }
}
