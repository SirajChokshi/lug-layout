use brick_math::trig::{atan2, cos, sin, sincos};
use brick_math::units::{CHUNK_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use rustc_hash::{FxHashMap, FxHashSet};

use crate::clearance::{Clearance, NO_OBSTACLE};
use crate::kit::{add_rotated, normalize_heading, KitFrames, COEFFICIENTS};
use crate::polygon::HEADING_RADIANS;

const QUARTER_TURN: i32 = 4;
const HALF_STEPS_PER_QUARTER_TURN: i32 = 8;
const RAMP_HIGH_END: usize = 1;
const RAMP_ENDS: usize = 2;
const QUARTER_COS: [f64; 4] = [1.0, 0.0, -1.0, 0.0];
const QUARTER_SIN: [f64; 4] = [0.0, 1.0, 0.0, -1.0];
const STUD_SIXTEENTHS: f64 = (STUD_LDU * SIXTEENTHS_PER_LDU) as f64;
const STUD_CENTRE_SIXTEENTHS: f64 = STUD_SIXTEENTHS / 2.0;
const ROW_SIXTEENTHS: f64 = STUD_SIXTEENTHS / 2.0;
const STUD: f64 = STUD_LDU as f64;
const HALF_STUD: f64 = STUD / 2.0;
const CHUNK: f64 = CHUNK_LDU as f64;
const ON_LATTICE: u32 = 1;
const NO_SEAT_OWNER: i32 = -1;
const SEAT_MODEL_FLOATS: usize = 7;
const SEAT_STUD_WORDS: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RampRest {
    pub rise: i32,
    pub seats_low: bool,
    pub seats_high: bool,
    pub above_ends: bool,
    pub in_ramp_band: bool,
}

pub fn ramp_rests_on(rest: RampRest) -> bool {
    if rest.rise == 0 {
        return false;
    }
    if rest.above_ends {
        return false;
    }
    rest.seats_low || rest.seats_high || !rest.in_ramp_band
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RampEnd {
    pub position: [f64; COEFFICIENTS],
    pub heading: i32,
}

#[derive(Debug, Clone, Default)]
pub struct RampPiece {
    pub frame_x: f64,
    pub frame_z: f64,
    pub frame_half_steps: i32,
    pub ends: Vec<RampEnd>,
    pub origins: Vec<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct RampBand {
    pub low: i32,
    pub high: i32,
    pub clearance: u32,
    pub flat_tops: u32,
    pub owners: Vec<i32>,
    pub flat_owners: Vec<i32>,
    pub seats: FxHashMap<(i32, i32), i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RampDrag {
    pub kit: u32,
    pub clearance: u32,
    pub from: i32,
    pub toward: i32,
    pub rise_per_piece: i32,
}

#[derive(Debug, Clone, Default)]
pub struct RampScene {
    pub pieces: Vec<RampPiece>,
    pub kit: u32,
    pub frame_pieces: Vec<usize>,
    pub frame_enters_low: Vec<bool>,
    pub bands: Vec<RampBand>,
    pub drag: Option<RampDrag>,
}

impl RampScene {
    pub fn band(&self, low: i32, high: i32) -> Option<&RampBand> {
        self.bands
            .iter()
            .find(|band| band.low == low && band.high == high)
    }

    pub fn band_of_clearance(&self, clearance: u32) -> Option<&RampBand> {
        self.bands.iter().find(|band| band.clearance == clearance)
    }

    pub fn put_band(&mut self, band: RampBand) {
        match self
            .bands
            .iter_mut()
            .find(|held| held.low == band.low && held.high == band.high)
        {
            Some(held) => *held = band,
            None => self.bands.push(band),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RampPose {
    pub position: [f64; COEFFICIENTS],
    pub heading: i32,
}

pub struct RampBands<'a> {
    pub scene: &'a RampScene,
    pub kit: &'a KitFrames,
    pub clearances: &'a [Option<Clearance>],
    pub here_handle: u32,
    pub here: &'a Clearance,
}

impl RampBands<'_> {
    fn clearance(&self, handle: u32) -> Option<&Clearance> {
        if handle == self.here_handle {
            Some(self.here)
        } else {
            self.clearances.get(handle as usize)?.as_ref()
        }
    }

    pub fn owner_of(&self, clearance: u32, blocker: i32) -> i32 {
        let Some(band) = self.scene.band_of_clearance(clearance) else {
            return NO_OBSTACLE;
        };
        usize::try_from(blocker)
            .ok()
            .and_then(|id| band.owners.get(id).copied())
            .unwrap_or(NO_OBSTACLE)
    }

    pub fn owner_ids(&self, clearance: u32, owner: i32, into: &mut Vec<i32>) {
        let Some(band) = self.scene.band_of_clearance(clearance) else {
            return;
        };
        for (id, &held) in band.owners.iter().enumerate() {
            if held == owner && !into.contains(&(id as i32)) {
                into.push(id as i32);
            }
        }
    }

    fn holds(&self, low: i32, high: i32, owner: i32) -> bool {
        self.scene
            .band(low, high)
            .is_some_and(|band| band.owners.contains(&owner))
    }

    fn seats_end(
        &self,
        piece: &RampPiece,
        pose: RampPose,
        end: usize,
        plates: i32,
        owner: i32,
        covering: &mut Vec<i32>,
    ) -> bool {
        let Some(band) = self.scene.band(plates, plates) else {
            return false;
        };
        let local = piece.ends[end];
        let mut end_at = pose.position;
        add_rotated(&local.position, pose.heading, &mut end_at, 1.0);
        let (end_x, end_z) = self.kit.coefficients_ldu(&end_at);
        let end_heading = normalize_heading(pose.heading + local.heading);
        let (dir_x, dir_z) = direction(end_heading);
        let part = part_pose(self.kit, piece, pose);
        let origins = piece.origins.as_chunks::<2>().0;
        let along = |o: &[f64; 2]| {
            let x =
                part.x + part.cos * o[0] - part.sin * o[1] - end_x * f64::from(SIXTEENTHS_PER_LDU);
            let z =
                part.z + part.sin * o[0] + part.cos * o[1] - end_z * f64::from(SIXTEENTHS_PER_LDU);
            (x * dir_x + z * dir_z).abs()
        };
        let mut nearest = f64::INFINITY;
        for o in origins {
            if part.exact && !on_lattice(&part, o) {
                continue;
            }
            nearest = nearest.min(along(o));
        }
        let flat = self.clearance(band.flat_tops);
        for o in origins {
            if part.exact && !on_lattice(&part, o) {
                continue;
            }
            if along(o) >= nearest + ROW_SIXTEENTHS {
                continue;
            }
            let x = part.x + part.cos * o[0] - part.sin * o[1];
            let z = part.z + part.sin * o[0] + part.cos * o[1];
            if part.exact {
                let cell = (stud_cell(x) as i32, stud_cell(z) as i32);
                if band.seats.get(&cell) == Some(&owner) {
                    return true;
                }
            }
            let Some(flat) = flat else {
                continue;
            };
            let scale = f64::from(SIXTEENTHS_PER_LDU);
            if flat.covering(x / scale, z / scale, covering).is_err() {
                continue;
            }
            for &id in covering.iter() {
                if band.flat_owners.get(id as usize) == Some(&owner) {
                    return true;
                }
            }
        }
        false
    }

    pub fn end_seated(
        &self,
        piece: usize,
        pose: RampPose,
        end: usize,
        plates: i32,
        covering: &mut Vec<i32>,
    ) -> bool {
        let Some(piece) = self.scene.pieces.get(piece) else {
            return false;
        };
        let Some(band) = self.scene.band(plates, plates) else {
            return false;
        };
        if end >= piece.ends.len() {
            return false;
        }
        let seated = band
            .seats
            .values()
            .copied()
            .any(|owner| self.seats_end(piece, pose, end, plates, owner, covering));
        seated
            || band
                .flat_owners
                .iter()
                .copied()
                .filter(|&owner| owner != NO_OBSTACLE)
                .any(|owner| self.seats_end(piece, pose, end, plates, owner, covering))
    }

    pub fn level_rests_on(
        &self,
        piece: usize,
        pose: RampPose,
        y_plates: i32,
        owner: i32,
        covering: &mut Vec<i32>,
    ) -> bool {
        if owner == NO_OBSTACLE {
            return false;
        }
        let Some(piece) = self.scene.pieces.get(piece) else {
            return false;
        };
        if piece.origins.is_empty() || piece.ends.len() < RAMP_ENDS {
            return false;
        }
        if self.holds(y_plates + 1, y_plates + 1, owner) {
            return false;
        }
        let seats = self.seats_end(piece, pose, 0, y_plates, owner, covering)
            || self.seats_end(piece, pose, RAMP_HIGH_END, y_plates, owner, covering);
        seats || !self.holds(y_plates, y_plates, owner)
    }

    pub fn rests_on(
        &self,
        piece: usize,
        pose: RampPose,
        y_plates: i32,
        rise: i32,
        owner: i32,
        covering: &mut Vec<i32>,
    ) -> bool {
        if rise == 0 || owner == NO_OBSTACLE {
            return false;
        }
        let Some(piece) = self.scene.pieces.get(piece) else {
            return false;
        };
        if piece.origins.is_empty() || piece.ends.len() < RAMP_ENDS {
            return false;
        }
        let top = y_plates.max(y_plates + rise);
        let above_ends = self.holds(top + 1, top + 1, owner);
        if above_ends {
            return false;
        }
        let seats_low = self.seats_end(piece, pose, 0, y_plates, owner, covering);
        let seats_high = !seats_low
            && self.seats_end(piece, pose, RAMP_HIGH_END, y_plates + rise, owner, covering);
        let in_ramp_band =
            !seats_low && !seats_high && self.holds(y_plates.min(y_plates + rise), top, owner);
        ramp_rests_on(RampRest {
            rise,
            seats_low,
            seats_high,
            above_ends,
            in_ramp_band,
        })
    }
}

#[derive(Clone, Copy)]
struct PartPose {
    x: f64,
    z: f64,
    cos: f64,
    sin: f64,
    exact: bool,
}

fn direction(heading: usize) -> (f64, f64) {
    let (s, c) = sincos(heading as f64 * HEADING_RADIANS);
    (c, s)
}

fn stud_cell(sixteenths: f64) -> f64 {
    (sixteenths - STUD_CENTRE_SIXTEENTHS) / STUD_SIXTEENTHS
}

fn on_lattice(part: &PartPose, o: &[f64; 2]) -> bool {
    let x = stud_cell(part.x + part.cos * o[0] - part.sin * o[1]);
    let z = stud_cell(part.z + part.sin * o[0] + part.cos * o[1]);
    part.exact && x.fract() == 0.0 && z.fract() == 0.0
}

fn lattice_pose(pose: RampPose) -> bool {
    normalize_heading(pose.heading) as i32 % QUARTER_TURN == 0
        && pose
            .position
            .iter()
            .enumerate()
            .all(|(power, &c)| power as i32 % QUARTER_TURN == 0 || c == 0.0)
}

fn part_pose(kit: &KitFrames, piece: &RampPiece, pose: RampPose) -> PartPose {
    let scale = f64::from(SIXTEENTHS_PER_LDU);
    let (at_x, at_z) = kit.coefficients_ldu(&pose.position);
    let frame_x = piece.frame_x * scale;
    let frame_z = piece.frame_z * scale;
    let heading = normalize_heading(pose.heading) as i32;
    if lattice_pose(pose)
        && piece.frame_half_steps % HALF_STEPS_PER_QUARTER_TURN == 0
        && frame_x.fract() == 0.0
        && frame_z.fract() == 0.0
    {
        let piece_quarter = (heading / QUARTER_TURN).rem_euclid(4) as usize;
        let part_quarter = (piece_quarter as i32
            + piece.frame_half_steps / HALF_STEPS_PER_QUARTER_TURN)
            .rem_euclid(4) as usize;
        let (piece_cos, piece_sin) = (QUARTER_COS[piece_quarter], QUARTER_SIN[piece_quarter]);
        return PartPose {
            x: (at_x * scale).round() + piece_cos * frame_x - piece_sin * frame_z,
            z: (at_z * scale).round() + piece_sin * frame_x + piece_cos * frame_z,
            cos: QUARTER_COS[part_quarter],
            sin: QUARTER_SIN[part_quarter],
            exact: true,
        };
    }
    let (c, s) = direction(heading as usize);
    let angle = atan2(s, c) + f64::from(piece.frame_half_steps) * HEADING_RADIANS / 2.0;
    PartPose {
        x: (at_x + c * piece.frame_x - s * piece.frame_z) * scale,
        z: (at_z + s * piece.frame_x + c * piece.frame_z) * scale,
        cos: cos(angle),
        sin: sin(angle),
        exact: false,
    }
}

pub fn ramp_rises(
    from: i32,
    toward: i32,
    rise_per_piece: i32,
    straights: &[bool],
    rises: &mut Vec<i32>,
) {
    let direction = (toward - from).signum();
    let mut remaining = (toward - from).abs();
    rises.clear();
    rises.resize(straights.len(), 0);
    for wanted in [true, false] {
        for (piece, &straight) in straights.iter().enumerate() {
            if remaining == 0 {
                return;
            }
            if straight != wanted {
                continue;
            }
            let step = rise_per_piece.min(remaining);
            rises[piece] = direction * step;
            remaining -= step;
        }
    }
}

pub fn piece_heights(
    from: i32,
    rises: &[i32],
    enters_low: impl Fn(usize) -> bool,
    at: usize,
) -> (i32, i32) {
    let height = from + rises[..at].iter().sum::<i32>();
    let step = rises[at];
    if enters_low(at) {
        (height, step)
    } else {
        (height + step, -step)
    }
}

struct SeatingModel {
    owner: i32,
    min_x: f64,
    min_z: f64,
    max_x: f64,
    max_z: f64,
    x: f64,
    z: f64,
    cos: f64,
    sin: f64,
    studs: FxHashSet<(i32, i32)>,
}

impl SeatingModel {
    fn seats_at(&self, cell_x: i32, cell_z: i32) -> bool {
        let dx = f64::from(cell_x) * STUD + HALF_STUD - self.x;
        let dz = f64::from(cell_z) * STUD + HALF_STUD - self.z;
        let local_x = ((self.cos * dx - self.sin * dz) / STUD).floor() as i32;
        let local_z = ((self.sin * dx + self.cos * dz) / STUD).floor() as i32;
        self.studs.contains(&(local_x, local_z))
    }
}

fn chunk_of(ldu: f64) -> i32 {
    (ldu / CHUNK).floor() as i32
}

struct SeatIndex {
    models: Vec<SeatingModel>,
    chunks: Vec<Vec<usize>>,
    chunk_at: FxHashMap<(i32, i32), usize>,
}

impl SeatIndex {
    fn owner_at(&self, cell_x: i32, cell_z: i32) -> i32 {
        let chunk = (
            chunk_of(f64::from(cell_x) * STUD + HALF_STUD),
            chunk_of(f64::from(cell_z) * STUD + HALF_STUD),
        );
        let Some(&at) = self.chunk_at.get(&chunk) else {
            return NO_SEAT_OWNER;
        };
        for &model in &self.chunks[at] {
            let model = &self.models[model];
            if model.seats_at(cell_x, cell_z) {
                return model.owner;
            }
        }
        NO_SEAT_OWNER
    }

    fn enumerate(&self) -> FxHashMap<(i32, i32), i32> {
        let mut seats = FxHashMap::default();
        for chunk in &self.chunks {
            for &model in chunk {
                let model = &self.models[model];
                let z0 = (model.min_z / STUD).floor() as i32;
                let z1 = (model.max_z / STUD).ceil() as i32;
                let x0 = (model.min_x / STUD).floor() as i32;
                let x1 = (model.max_x / STUD).ceil() as i32;
                for z in z0..z1 {
                    for x in x0..x1 {
                        if self.owner_at(x, z) == model.owner {
                            seats.insert((x, z), model.owner);
                        }
                    }
                }
            }
        }
        seats
    }
}

pub fn layout_seats(words: &[u32], floats: &[f64]) -> Option<FxHashMap<(i32, i32), i32>> {
    let model_count = *words.first()? as usize;
    let base = *floats.first()?;
    let mut at = 1;
    let mut float_at = 1;
    let mut index = SeatIndex {
        models: Vec::with_capacity(model_count),
        chunks: Vec::new(),
        chunk_at: FxHashMap::default(),
    };
    for _ in 0..model_count {
        let owner = *words.get(at)? as i32;
        let rot = *words.get(at + 1)? as usize;
        let stud_count = *words.get(at + 2)? as usize;
        at += 3;
        let stud_words =
            words.get(at..at.checked_add(stud_count.checked_mul(SEAT_STUD_WORDS)?)?)?;
        at += stud_words.len();
        let frame = floats.get(float_at..float_at + SEAT_MODEL_FLOATS)?;
        float_at += SEAT_MODEL_FLOATS;
        let local_base = base - frame[6];
        let mut studs = FxHashSet::default();
        for stud in stud_words.as_chunks::<SEAT_STUD_WORDS>().0 {
            if stud[0] == ON_LATTICE && f64::from(stud[3] as i32) == local_base {
                studs.insert((stud[1] as i32, stud[2] as i32));
            }
        }
        let turn = rot % 4;
        let model = SeatingModel {
            owner,
            min_x: frame[0],
            min_z: frame[1],
            max_x: frame[2],
            max_z: frame[3],
            x: frame[4],
            z: frame[5],
            cos: QUARTER_COS[turn],
            sin: QUARTER_SIN[turn],
            studs,
        };
        let id = index.models.len();
        let cz0 = chunk_of(model.min_z);
        let cz1 = chunk_of(model.max_z);
        let cx0 = chunk_of(model.min_x);
        let cx1 = chunk_of(model.max_x);
        for cz in cz0..=cz1 {
            for cx in cx0..=cx1 {
                let slot = *index.chunk_at.entry((cx, cz)).or_insert_with(|| {
                    index.chunks.push(Vec::new());
                    index.chunks.len() - 1
                });
                index.chunks[slot].push(id);
            }
        }
        index.models.push(model);
    }
    Some(index.enumerate())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rest(rise: i32, seats_low: bool, seats_high: bool, in_ramp_band: bool) -> RampRest {
        RampRest {
            rise,
            seats_low,
            seats_high,
            above_ends: false,
            in_ramp_band,
        }
    }

    #[test]
    fn a_pier_standing_above_the_ramp_end_it_seats_still_blocks() {
        let taller = RampRest {
            above_ends: true,
            ..rest(2, false, true, true)
        };
        assert!(!ramp_rests_on(taller));
    }

    #[test]
    fn a_ramp_rests_on_a_pier_that_seats_one_of_its_ends() {
        assert!(ramp_rests_on(rest(2, false, true, true)));
        assert!(ramp_rests_on(rest(-2, true, false, true)));
    }

    #[test]
    fn a_ramp_passes_over_what_stays_below_it_and_meets_what_stands_in_it() {
        assert!(ramp_rests_on(rest(1, false, false, false)));
        assert!(!ramp_rests_on(rest(1, false, false, true)));
    }

    #[test]
    fn level_track_keeps_its_own_clearance() {
        assert!(!ramp_rests_on(rest(0, true, true, false)));
    }

    struct StagedSeats {
        words: Vec<u32>,
        floats: Vec<f64>,
    }

    impl StagedSeats {
        fn new(base: f64) -> Self {
            Self {
                words: vec![0],
                floats: vec![base],
            }
        }

        fn model(&mut self, owner: i32, bounds: [f64; 4], pose: [f64; 4], studs: &[[i32; 4]]) {
            self.words[0] += 1;
            self.words
                .extend([owner as u32, pose[3] as u32, studs.len() as u32]);
            for stud in studs {
                self.words.extend(stud.iter().map(|&value| value as u32));
            }
            self.floats.extend(bounds);
            self.floats.extend(&pose[..3]);
        }
    }

    #[test]
    fn layout_seats_name_the_first_model_whose_stud_is_at_the_band() {
        let mut staged = StagedSeats::new(16.0);
        staged.model(
            3,
            [0.0, 0.0, 40.0, 20.0],
            [0.0, 0.0, 16.0, 0.0],
            &[[1, 0, 0, 0], [1, 1, 0, 0], [0, 0, 1, 0]],
        );
        staged.model(
            5,
            [20.0, 0.0, 60.0, 20.0],
            [20.0, 0.0, 16.0, 0.0],
            &[[1, 0, 0, 0], [1, 1, 0, 0], [1, 0, 0, 8]],
        );
        let seats = layout_seats(&staged.words, &staged.floats).unwrap();
        assert_eq!(seats.get(&(0, 0)), Some(&3));
        assert_eq!(seats.get(&(1, 0)), Some(&3));
        assert_eq!(seats.get(&(2, 0)), Some(&5));
        assert_eq!(seats.len(), 3);
    }

    #[test]
    fn layout_seats_follow_a_quarter_turn_and_a_raised_base() {
        let mut staged = StagedSeats::new(24.0);
        staged.model(
            1,
            [0.0, -40.0, 20.0, 0.0],
            [0.0, 0.0, 8.0, 1.0],
            &[[1, 0, 0, 16], [1, 1, 0, 16], [1, 0, 0, 0]],
        );
        let seats = layout_seats(&staged.words, &staged.floats).unwrap();
        assert_eq!(seats.get(&(0, -1)), Some(&1));
        assert_eq!(seats.get(&(0, -2)), Some(&1));
        assert_eq!(seats.len(), 2);
    }
}
