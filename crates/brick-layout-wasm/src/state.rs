#[cfg(feature = "rolling")]
use crate::envelope::Envelopes;
use crate::faces::{Shapes, StagedShapes, StagingError};
#[cfg(feature = "track")]
use crate::network::Network;
#[cfg(feature = "track")]
use crate::track::Tracks;
use brick_layout::exact_pose::COEFFICIENTS;
use brick_layout::solid_contact::{
    Bounds, Matrix, Triangle, BOX_FLOATS, MATRIX_FLOATS, PROBE_RAY_FLOATS, TRIANGLE_FLOATS,
};
#[cfg(feature = "track")]
use brick_layout::{units::SIXTEENTHS_PER_LDU, OverQuery};
use brick_layout::{
    Candidate, Connector, ConnectorKind, Held, HoldError, LatticeId, LatticePose, Layout,
    LayoutPlugins, PartKey, PartSolid, PlaceError, PlacedFace, PlacementId, PluginLoadError, Pose,
    Probes, Proposals, QuarterTurn, RecordFace, Region, ScreenReach, SnapQuery, SolidTable,
    StudSolid, World, WorldError, CANDIDATES,
};
#[cfg(feature = "track")]
use brick_math::zeta16::to_studs;
#[cfg(feature = "track")]
use lug_engine::track::Body;

pub const PROTOCOL: u32 = 167;
pub const LOADED: i32 = 0;
pub const UNKNOWN_PLUGIN: i32 = -1;
pub const FORMAT_MISMATCH: i32 = -2;
pub const REFUSED: i32 = -3;
pub const BAD_TRACK_STAGING: i32 = -43;
pub const BAD_ID: i32 = -4;
pub const REGISTRY_BROKEN: i32 = -5;
pub const NO_SUCH_PLUGIN: i32 = -6;
pub const UNKNOWN_KIND: i32 = -7;
pub const PLACED: i32 = -8;
pub const NOT_PLACED: i32 = -9;
pub const UNKNOWN_LATTICE: i32 = -10;
pub const UNKNOWN_PLACEMENT: i32 = -11;
pub const BAD_POSE: i32 = -12;
pub const POSE_OUT_OF_REACH: i32 = -13;
pub const FACES_REFUSED: i32 = -14;
pub const PART_PLACED: i32 = -15;
pub const UNKNOWN_PART: i32 = -16;
pub const PLACED_TWICE: i32 = -17;
pub const NO_ANCHOR: i32 = -18;
pub const NO_TARGET: i32 = -19;
pub const NOT_LOADED: i32 = -48;
pub const SHAPES_OUT_OF_STEP: i32 = -110;
pub const PART_LOADED: i32 = -111;
pub const CLEAR: i32 = 0;
pub const CROSSES: i32 = 1;
pub const CONNECTOR_WORDS: usize = 4 + COEFFICIENTS;
pub const CANDIDATE_WORDS: usize = 7 + COEFFICIENTS;
const PROPOSAL_HEADER_WORDS: usize = 2;
const COMPLETION_WORDS: usize = 18;
const UNMET_WORDS: usize = 4;

pub struct State {
    pub(crate) layout: Option<Layout>,
    pub(crate) words: Vec<u32>,
    pub(crate) staged_words: usize,
    pub(crate) floats: Vec<f64>,
    text: Vec<u8>,
    pub(crate) out: Vec<u32>,
    pub(crate) changes: Vec<f64>,
    pub(crate) held_changes: Vec<brick_layout::changes::Footprint>,
    pub(crate) solvers: crate::solver::Solvers,
    pub(crate) seam: crate::seam::Seam,
    #[cfg(feature = "track")]
    pub(crate) tracks: Tracks,
    #[cfg(feature = "rolling")]
    pub(crate) envelopes: Envelopes,
    #[cfg(feature = "rolling")]
    pub(crate) routes: crate::routes::Routes,
    #[cfg(feature = "rolling")]
    pub(crate) obstacles: Option<lug_engine::rolling::play_obstacles::Index>,
    #[cfg(feature = "track")]
    pub(crate) network: Network,
    pub(crate) rests: crate::rest::Rests,
    pub(crate) support: brick_layout::support::SupportChains,
    pub(crate) covers: crate::cover::Covers,
    #[cfg(feature = "roads")]
    pub(crate) roads: crate::roads::Roads,
    pub(crate) volumes: crate::volumes::VolumeWorlds,
    pub(crate) detail: u32,
    pub(crate) shapes: Shapes,
    pub(crate) world: World,
    pub(crate) proposals: Proposals,
    pub(crate) probes: Probes,
    tip_faces: Vec<PlacedFace>,
    pub(crate) checker: brick_layout::check::Checker,
    pub(crate) edits: crate::edits::Edits,
    pub(crate) joined: brick_layout::joined::JoinedComponents,
    pub(crate) check_mates: Vec<brick_layout::check::PluginMate>,
    pub(crate) unseatable_staging: crate::check::UnseatableStaging,
    pub(crate) walkers: crate::walk::Walkers,
    connectors: Vec<Connector>,
    candidates: Vec<i32>,
    pub(crate) solids: Option<std::rc::Rc<std::cell::RefCell<SolidTable>>>,
    pub(crate) models: crate::model::Models,
}

fn bounds_at(floats: &[f64]) -> Option<Bounds> {
    floats.get(..BOX_FLOATS)?.try_into().ok()
}

fn triangles_of(floats: &[f64]) -> Vec<Triangle> {
    floats.as_chunks::<TRIANGLE_FLOATS>().0.to_vec()
}

fn stud_solid(floats: &[f64], triangles: usize) -> Option<(StudSolid, usize)> {
    let length = triangles
        .checked_mul(TRIANGLE_FLOATS)?
        .checked_add(BOX_FLOATS)?;
    let staged = floats.get(..length)?;
    let solid = StudSolid {
        bounds: bounds_at(staged)?,
        triangles: triangles_of(&staged[BOX_FLOATS..]),
    };
    Some((solid, length))
}

pub fn part_key(low: u32, high: u32) -> PartKey {
    PartKey(u64::from(high) << 32 | u64::from(low))
}

pub fn lattice_pose(x: i32, z: i32, y_plates: i32, turn: u32) -> Option<LatticePose> {
    let turn = QuarterTurn::from_index(u8::try_from(turn).ok()?)?;
    Some(LatticePose::new(x, z, y_plates, turn))
}

fn signed(word: u32) -> i64 {
    i64::from(word as i32)
}

fn connector_of(words: &[u32; CONNECTOR_WORDS]) -> Option<Connector> {
    let kind = u16::try_from(words[0]).ok()?;
    let mut position = [0; COEFFICIENTS];
    for (coefficient, &word) in position.iter_mut().zip(&words[4..]) {
        *coefficient = signed(word);
    }
    Some(Connector {
        kind: ConnectorKind(kind),
        group: words[1],
        frame: Pose::new(position, signed(words[2]), signed(words[3])),
    })
}

fn staging_refusal(detail: &mut u32, error: StagingError) -> i32 {
    if error == StagingError::Unstaged {
        return BAD_ID;
    }
    *detail = error.code();
    FACES_REFUSED
}

fn plugin_refusal(detail: &mut u32, error: PluginLoadError) -> i32 {
    match error {
        PluginLoadError::Unknown => UNKNOWN_PLUGIN,
        PluginLoadError::Format { speaks } => {
            *detail = speaks;
            FORMAT_MISMATCH
        }
        PluginLoadError::Refused(refusal) => {
            *detail = refusal.0;
            REFUSED
        }
    }
}

fn load_into_every_plugin(
    layout: &mut Layout,
    part: PartKey,
    record: &[RecordFace],
) -> Result<(), PluginLoadError> {
    let plugins = layout.plugins_mut();
    for index in 0..plugins.len() {
        let Some(descriptor) = plugins.descriptor(index) else {
            continue;
        };
        if let Err(error) = plugins.load(descriptor.id.as_str(), descriptor.format, part, record) {
            unload_from_every_plugin(layout, part);
            return Err(error);
        }
    }
    Ok(())
}

fn unload_from_every_plugin(layout: &mut Layout, part: PartKey) {
    let plugins = layout.plugins_mut();
    for index in 0..plugins.len() {
        if let Some(descriptor) = plugins.descriptor(index) {
            let _ = plugins.unload(descriptor.id.as_str(), part);
        }
    }
}

fn write_candidate(candidate: &Candidate, out: &mut [i32]) -> Option<()> {
    out[0] = i32::try_from(candidate.held).ok()?;
    out[1] = i32::try_from(candidate.placement.0).ok()?;
    out[2] = i32::try_from(candidate.target).ok()?;
    out[3] = i32::try_from(candidate.joins).ok()?;
    out[4] = i32::try_from(candidate.gap.round() as i64).ok()?;
    out[5] = i32::from(candidate.pose.heading());
    out[6] = i32::try_from(candidate.pose.height()).ok()?;
    for (word, coefficient) in out[7..].iter_mut().zip(candidate.pose.position()) {
        *word = i32::try_from(coefficient).ok()?;
    }
    Some(())
}

fn write_candidates(found: &[Candidate], out: &mut [i32]) -> i32 {
    let mut written = 0;
    for candidate in found {
        let at = written * CANDIDATE_WORDS;
        if write_candidate(candidate, &mut out[at..at + CANDIDATE_WORDS]).is_some() {
            written += 1;
        }
    }
    written as i32
}

impl State {
    pub fn new(layout: Option<Layout>) -> Self {
        Self {
            layout,
            joined: brick_layout::joined::JoinedComponents::default(),
            words: Vec::new(),
            staged_words: 0,
            floats: Vec::new(),
            text: Vec::new(),
            out: Vec::new(),
            changes: Vec::new(),
            held_changes: Vec::new(),
            solvers: crate::solver::Solvers::default(),
            seam: crate::seam::Seam::default(),
            #[cfg(feature = "track")]
            tracks: Tracks::default(),
            #[cfg(feature = "rolling")]
            envelopes: Envelopes::default(),
            #[cfg(feature = "rolling")]
            routes: crate::routes::Routes::default(),
            #[cfg(feature = "rolling")]
            obstacles: None,
            #[cfg(feature = "track")]
            network: Network::default(),
            rests: crate::rest::Rests::default(),
            support: brick_layout::support::SupportChains::default(),
            covers: crate::cover::Covers::default(),
            #[cfg(feature = "roads")]
            roads: crate::roads::Roads::default(),
            volumes: crate::volumes::VolumeWorlds::default(),
            detail: 0,
            shapes: Shapes::default(),
            world: World::default(),
            proposals: Proposals::default(),
            probes: Probes::default(),
            tip_faces: Vec::new(),
            checker: brick_layout::check::Checker::default(),
            edits: crate::edits::Edits::default(),
            check_mates: Vec::new(),
            unseatable_staging: Default::default(),
            walkers: crate::walk::Walkers::default(),
            connectors: Vec::new(),
            candidates: vec![0; CANDIDATES * CANDIDATE_WORDS],
            solids: None,
            models: crate::model::Models::default(),
        }
    }

    pub fn from_plugins(plugins: Option<LayoutPlugins>) -> Self {
        Self::new(plugins.and_then(|plugins| Layout::new(plugins).ok()))
    }

    pub fn solids_reset(&mut self, primitives: usize) -> i32 {
        let (Some(counts), Some(rays)) = (
            self.words.get(..primitives),
            self.floats.get(..PROBE_RAY_FLOATS),
        ) else {
            return BAD_ID;
        };
        let Ok(rays) = <[f64; PROBE_RAY_FLOATS]>::try_from(rays) else {
            return BAD_ID;
        };
        let mut at = PROBE_RAY_FLOATS;
        let mut solids = Vec::with_capacity(primitives);
        for &triangles in counts {
            let Some((solid, length)) = self
                .floats
                .get(at..)
                .and_then(|staged| stud_solid(staged, triangles as usize))
            else {
                return BAD_ID;
            };
            solids.push(solid);
            at += length;
        }
        let table = std::rc::Rc::new(std::cell::RefCell::new(SolidTable::new(rays, solids)));
        for world in self.volumes.worlds.iter_mut().flatten() {
            world.share_solids(table.clone());
        }
        self.solids = Some(table);
        LOADED
    }

    pub fn part_solid(
        &mut self,
        part: u32,
        triangles: usize,
        body_triangles: usize,
        studs: usize,
    ) -> i32 {
        let Some(shared) = &self.solids else {
            return NOT_LOADED;
        };
        let mut table = shared.borrow_mut();
        let triangle_floats = triangles.checked_mul(TRIANGLE_FLOATS);
        let frame_floats = studs.checked_mul(MATRIX_FLOATS);
        let length = triangle_floats
            .zip(frame_floats)
            .and_then(|(body, frames)| body.checked_add(frames))
            .and_then(|staged| staged.checked_add(BOX_FLOATS));
        let (Some(triangle_floats), Some(length)) = (triangle_floats, length) else {
            return BAD_ID;
        };
        let (Some(staged), Some(primitives)) = (self.floats.get(..length), self.words.get(..studs))
        else {
            return BAD_ID;
        };
        let Some(bounds) = bounds_at(staged) else {
            return BAD_ID;
        };
        if body_triangles > triangles {
            return BAD_ID;
        }
        let (triangle_part, frame_part) = staged[BOX_FLOATS..].split_at(triangle_floats);
        table.load(
            part as usize,
            PartSolid {
                bounds,
                triangles: triangles_of(triangle_part),
                body_triangles,
                stud_frames: frame_part.as_chunks::<MATRIX_FLOATS>().0.to_vec(),
                stud_primitive: primitives.to_vec(),
            },
        );
        LOADED
    }

    pub fn solids_cross(&mut self, a: u32, b: u32) -> i32 {
        let Some(shared) = &self.solids else {
            return NOT_LOADED;
        };
        let mut table = shared.borrow_mut();
        let Some((ma, mb)) = self
            .floats
            .get(..2 * MATRIX_FLOATS)
            .map(|staged| staged.split_at(MATRIX_FLOATS))
        else {
            return BAD_ID;
        };
        let (Ok(ma), Ok(mb)) = (<&Matrix>::try_from(ma), <&Matrix>::try_from(mb)) else {
            return BAD_ID;
        };
        match table.cross(a as usize, ma, b as usize, mb) {
            Some(true) => CROSSES,
            Some(false) => CLEAR,
            None => {
                self.detail = if table.holds(a as usize) { b } else { a };
                NOT_LOADED
            }
        }
    }

    pub fn out(&mut self) -> usize {
        self.out.as_mut_ptr() as usize
    }

    pub(crate) fn world_refusal(error: WorldError) -> i32 {
        match error {
            WorldError::PartPlaced(_) => PART_PLACED,
            WorldError::UnknownPart(_) => UNKNOWN_PART,
            WorldError::PlacedTwice(_) => PLACED_TWICE,
            WorldError::UnknownPlacement(_) => UNKNOWN_PLACEMENT,
            WorldError::PoseOutOfReach(_) => POSE_OUT_OF_REACH,
        }
    }

    pub fn shapes_load(
        &mut self,
        first: u32,
        shapes: usize,
        sections: usize,
        group_units: usize,
    ) -> i32 {
        let held = self.shapes.len();
        if first as usize != held {
            self.detail = held as u32;
            return SHAPES_OUT_OF_STEP;
        }
        let staged = StagedShapes {
            words: &self.words,
            floats: &self.floats,
            shapes,
            sections,
            group_units,
        };
        match self.shapes.extend(&staged) {
            Ok(()) => {
                crate::faces::twin_profiles(&self.shapes.all()[held..], &mut self.out);
                i32::try_from(self.shapes.len()).unwrap_or(i32::MAX)
            }
            Err(error) => staging_refusal(&mut self.detail, error),
        }
    }

    pub fn part_load(&mut self, part_low: u32, part_high: u32, faces: usize) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let part = part_key(part_low, part_high);
        if self.world.faces(part).is_some() {
            return PART_LOADED;
        }
        let record = match self.shapes.faces(&self.words, faces) {
            Ok(record) => record,
            Err(error) => return staging_refusal(&mut self.detail, error),
        };
        let loaded = match self.world.load_part(part, &record) {
            Ok(loaded) => loaded,
            Err(error) => return Self::world_refusal(error),
        };
        if let Err(error) = load_into_every_plugin(layout, part, &record) {
            self.world.unload_part(part);
            return plugin_refusal(&mut self.detail, error);
        }
        i32::try_from(loaded).unwrap_or(i32::MAX)
    }

    pub fn part_unload(&mut self, part_low: u32, part_high: u32) -> i32 {
        let part = part_key(part_low, part_high);
        if self.world.faces(part).is_none() {
            return UNKNOWN_PART;
        }
        if !self.world.unload_part(part) {
            return PART_PLACED;
        }
        if let Some(layout) = &mut self.layout {
            unload_from_every_plugin(layout, part);
        }
        LOADED
    }

    pub fn place_part(&mut self, placement: u32, part: PartKey, pose: Option<LatticePose>) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        match self.world.place(PlacementId(placement), part, pose) {
            Ok(()) => LOADED,
            Err(error) => Self::world_refusal(error),
        }
    }

    pub fn unplace_part(&mut self, placement: u32) -> i32 {
        match self.world.unplace(PlacementId(placement)) {
            Ok(()) => LOADED,
            Err(error) => Self::world_refusal(error),
        }
    }

    pub fn propose(&mut self, near: Region) -> i32 {
        let Some(plugins) = self.layout.as_ref().map(Layout::plugins) else {
            return REGISTRY_BROKEN;
        };
        self.world
            .propose(plugins, near, &mut self.proposals, &mut self.probes);
        self.write_proposals()
    }

    pub fn propose_held(
        &mut self,
        placement: u32,
        part: PartKey,
        pose: Option<LatticePose>,
        near: Region,
    ) -> i32 {
        let Some(plugins) = self.layout.as_ref().map(Layout::plugins) else {
            return REGISTRY_BROKEN;
        };
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let held = Held {
            placement: PlacementId(placement),
            part,
            pose,
        };
        match self
            .world
            .propose_held(plugins, held, near, &mut self.proposals, &mut self.probes)
        {
            Ok(()) => self.write_proposals(),
            Err(error) => Self::world_refusal(error),
        }
    }

    pub fn built_studs_up(&self, part: PartKey) -> i32 {
        match self.world.built_studs_up(part) {
            Ok(studs_up) => i32::from(studs_up),
            Err(error) => Self::world_refusal(error),
        }
    }

    pub fn tip_held(&mut self, part: PartKey, onto: u32, near: Region) -> i32 {
        match self
            .world
            .tip_held(part, PlacementId(onto), near, &mut self.tip_faces)
        {
            Ok(None) => 0,
            Ok(Some(tip)) => i32::from(tip.orientation.index()) + 1,
            Err(error) => Self::world_refusal(error),
        }
    }

    pub fn count_held(
        &mut self,
        placement: u32,
        part: PartKey,
        pose: Option<LatticePose>,
        near: Region,
    ) -> i32 {
        let Some(plugins) = self.layout.as_ref().map(Layout::plugins) else {
            return REGISTRY_BROKEN;
        };
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let held = Held {
            placement: PlacementId(placement),
            part,
            pose,
        };
        match self
            .world
            .count_held(plugins, held, near, &mut self.proposals, &mut self.probes)
        {
            Ok(count) => i32::try_from(count).unwrap_or(i32::MAX),
            Err(error) => Self::world_refusal(error),
        }
    }

    fn write_proposals(&mut self) -> i32 {
        let Proposals { completions, unmet } = &self.proposals;
        self.out.clear();
        self.out.reserve(
            PROPOSAL_HEADER_WORDS
                + completions.len() * COMPLETION_WORDS
                + unmet.len() * UNMET_WORDS,
        );
        self.out
            .extend_from_slice(&[completions.len() as u32, unmet.len() as u32]);
        for completion in completions {
            let [ox, oy, oz] = completion.frame.offset;
            let [first, second] = completion.joins;
            let [r0, r1, r2, r3] = completion.rank;
            self.out.extend_from_slice(&[
                completion.part.0 as u32,
                (completion.part.0 >> 32) as u32,
                completion.pose.x as u32,
                completion.pose.z as u32,
                completion.pose.y_plates as u32,
                u32::from(completion.pose.turn.index()),
                u32::from(completion.frame.orientation.index()),
                ox as u32,
                oy as u32,
                oz as u32,
                first.0 .0,
                first.1 .0,
                second.0 .0,
                second.1 .0,
                r0 as u32,
                r1 as u32,
                r2 as u32,
                r3 as u32,
            ]);
        }
        for join in unmet {
            let [first, second] = join.joins;
            self.out
                .extend_from_slice(&[first.0 .0, first.1 .0, second.0 .0, second.1 .0]);
        }
        completions.len() as i32
    }

    pub fn words(&mut self, length: usize) -> usize {
        self.staged_words = length;
        if self.words.len() < length {
            self.words.resize(length, 0);
        }
        self.words.as_mut_ptr() as usize
    }

    #[cfg(feature = "track")]
    pub fn run_frame(&mut self, length: usize) -> i32 {
        let Some(input) = self.floats.get(..length) else {
            return REFUSED;
        };
        let Some(answer) = lug_engine::track::run_frame::judge(input) else {
            return REFUSED;
        };
        let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
        self.floats = answer;
        count
    }

    #[cfg(not(feature = "track"))]
    pub fn curve_outline_crosses_seam(&mut self, _words: usize, _floats: usize) -> i32 {
        NO_SUCH_PLUGIN
    }

    #[cfg(feature = "track")]
    pub fn track_stroke_lines(&mut self, length: usize) -> i32 {
        let Some(answer) = self
            .floats
            .get(..length)
            .and_then(|input| self.tracks.stroke_lines.find(input))
        else {
            return REFUSED;
        };
        let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
        self.floats = answer;
        count
    }

    #[cfg(feature = "track")]
    pub fn track_held_models(&mut self, op: u32, length: usize) -> i32 {
        use lug_engine::track::held_models::HeldModelsError;
        let Some(input) = self.floats.get(..length) else {
            return REFUSED;
        };
        let held = &mut self.tracks.held_models;
        let mut answer = Vec::new();
        let done = match op {
            0 => held.set_scene(input),
            1 => held.set_model(input),
            2 => held.check(&self.tracks.clearances, input, &mut answer),
            4 => held.set_piece(input, f64::from(brick_connect::SQUARE)),
            3 => {
                held.clear();
                Ok(())
            }
            _ => Err(HeldModelsError::Staging),
        };
        match done {
            Ok(()) => {
                let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
                if op == 2 {
                    self.floats = answer;
                }
                count
            }
            Err(HeldModelsError::UnknownClearance) => crate::track::UNKNOWN_CLEARANCE,
            Err(HeldModelsError::Clearance(_)) => crate::track::CELL_OUT_OF_RANGE,
            Err(HeldModelsError::Staging | HeldModelsError::UnknownModel) => {
                crate::track::BAD_TRACK_STAGING
            }
        }
    }

    #[cfg(not(feature = "track"))]
    pub fn track_held_models(&mut self, _op: u32, _length: usize) -> i32 {
        NO_SUCH_PLUGIN
    }

    #[cfg(not(feature = "track"))]
    pub fn track_stroke_lines(&mut self, _length: usize) -> i32 {
        NO_SUCH_PLUGIN
    }

    #[cfg(not(feature = "track"))]
    pub fn run_frame(&mut self, length: usize) -> i32 {
        if self.floats.get(..length).is_none() {
            return REFUSED;
        }
        NO_SUCH_PLUGIN
    }

    pub fn every_turn(&mut self, x: f64, z: f64) -> i32 {
        self.floats = brick_layout::QuarterTurn::every_turn(x, z);
        i32::try_from(self.floats.len()).unwrap_or(REFUSED)
    }

    pub fn fit_surfaces(&mut self, length: usize) -> i32 {
        let Some(input) = self.floats.get(..length) else {
            return REFUSED;
        };
        let Some(answer) = brick_layout::rect_fit::fit_surfaces(input) else {
            return REFUSED;
        };
        let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
        self.floats = answer;
        count
    }

    #[cfg(feature = "roads")]
    pub fn crossing_check(&mut self, length: usize) -> i32 {
        let Some(input) = self.floats.get(..length) else {
            return REFUSED;
        };
        let Some(answer) = lug_engine::roads::crossing::check(input) else {
            return REFUSED;
        };
        let count = i32::try_from(answer.len()).unwrap_or(REFUSED);
        self.floats = answer;
        count
    }

    #[cfg(not(feature = "roads"))]
    pub fn crossing_check(&mut self, length: usize) -> i32 {
        if self.floats.get(..length).is_none() {
            return REFUSED;
        }
        NO_SUCH_PLUGIN
    }

    pub fn floats(&mut self, length: usize) -> usize {
        if self.floats.len() < length {
            self.floats.resize(length, 0.0);
        }
        self.floats.as_mut_ptr() as usize
    }

    pub fn text(&mut self, length: usize) -> usize {
        if self.text.len() < length {
            self.text.resize(length, 0);
        }
        self.text.as_mut_ptr() as usize
    }

    pub fn detail(&self) -> u32 {
        self.detail
    }

    pub fn plugins(&self) -> i32 {
        self.layout
            .as_ref()
            .map_or(REGISTRY_BROKEN, |layout| layout.plugins().len() as i32)
    }

    pub fn plugin_id(&mut self, index: u32) -> i32 {
        let Some(layout) = &self.layout else {
            return REGISTRY_BROKEN;
        };
        let Some(descriptor) = layout.plugins().descriptor(index as usize) else {
            return NO_SUCH_PLUGIN;
        };
        let id = descriptor.id.as_str().as_bytes();
        self.text.clear();
        self.text.extend_from_slice(id);
        id.len() as i32
    }

    pub fn plugin_format(&self, index: u32) -> i32 {
        let Some(layout) = &self.layout else {
            return REGISTRY_BROKEN;
        };
        layout
            .plugins()
            .descriptor(index as usize)
            .map_or(NO_SUCH_PLUGIN, |descriptor| descriptor.format as i32)
    }

    pub fn kind(&self, name_length: usize) -> i32 {
        let Some(layout) = &self.layout else {
            return REGISTRY_BROKEN;
        };
        let Some(name) = self.staged_text(name_length) else {
            return BAD_ID;
        };
        layout
            .kind(name)
            .map_or(UNKNOWN_KIND, |kind| i32::from(kind.0))
    }

    pub fn lattice(&self, name_length: usize) -> i32 {
        let Some(layout) = &self.layout else {
            return REGISTRY_BROKEN;
        };
        let Some(name) = self.staged_text(name_length) else {
            return BAD_ID;
        };
        layout
            .lattice(name)
            .map_or(UNKNOWN_LATTICE, |lattice| i32::from(lattice.0))
    }

    pub fn place(&mut self, placement: u32, count: usize) -> i32 {
        if !self.stage_connectors(count) {
            return BAD_ID;
        }
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        match layout.place(PlacementId(placement), &self.connectors) {
            Ok(()) => LOADED,
            Err(PlaceError::Placed(_)) => PLACED,
            Err(PlaceError::UnknownKind(kind)) => {
                self.detail = u32::from(kind);
                UNKNOWN_KIND
            }
        }
    }

    pub fn unplace(&mut self, placement: u32) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        if layout.unplace(PlacementId(placement)) {
            LOADED
        } else {
            NOT_PLACED
        }
    }

    pub fn clear(&mut self) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        layout.clear();
        LOADED
    }

    pub fn hold(&mut self, lattice: u32, count: usize) -> i32 {
        if !self.stage_connectors(count) {
            return BAD_ID;
        }
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let Ok(lattice) = u16::try_from(lattice) else {
            return UNKNOWN_LATTICE;
        };
        match layout.hold(LatticeId(lattice), &self.connectors) {
            Ok(()) => LOADED,
            Err(HoldError::UnknownLattice(_)) => UNKNOWN_LATTICE,
            Err(HoldError::UnknownKind(kind)) => {
                self.detail = u32::from(kind);
                UNKNOWN_KIND
            }
        }
    }

    pub fn release(&mut self) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        layout.release();
        LOADED
    }

    fn staged_screen(&self) -> Option<ScreenReach> {
        const SCREEN_FLOATS: usize = 5;
        let &[x_to_x, z_to_x, x_to_y, z_to_y, px] = self.floats.get(..SCREEN_FLOATS)? else {
            return None;
        };
        let finite = [x_to_x, z_to_x, x_to_y, z_to_y, px]
            .iter()
            .all(|v| v.is_finite());
        (finite && px > 0.0).then_some(ScreenReach {
            x_to_x,
            z_to_x,
            x_to_y,
            z_to_y,
            px,
        })
    }

    pub fn snap(&mut self, aim: &Aim) -> i32 {
        let screen = if aim.reach < 0.0 {
            self.staged_screen()
        } else {
            None
        };
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let mut position = [0; COEFFICIENTS];
        position[0] = i64::from(aim.x);
        position[COEFFICIENTS / 2] = i64::from(aim.z);
        let query = SnapQuery {
            cursor: Pose::new(position, i64::from(aim.heading), i64::from(aim.height)),
            anchor: usize::try_from(aim.anchor).ok(),
            reach: aim.reach.abs(),
            reach_behind: aim.reach_behind,
            rise: i64::from(aim.rise),
            target: u32::try_from(aim.target_placement)
                .ok()
                .zip(u32::try_from(aim.target).ok())
                .map(|(placement, target)| (PlacementId(placement), target)),
            screen,
        };
        write_candidates(layout.snap(&query), &mut self.candidates)
    }

    #[cfg(feature = "track")]
    pub fn track_snap_over(&mut self, aim: &OverAim, outlines: usize, floats: usize) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let body = self
            .floats
            .get(..floats)
            .zip(self.words.get(..outlines))
            .and_then(|(points, lengths)| Body::new(points, lengths));
        let Some(body) = body else {
            return crate::track::BAD_TRACK_STAGING;
        };
        let sixteenths = f64::from(SIXTEENTHS_PER_LDU);
        let reach = layout
            .held()
            .iter()
            .map(|connector| {
                let at = to_studs(&connector.frame.position());
                body.radius_around(at.x / sixteenths, at.z / sixteenths)
            })
            .fold(0.0, f64::max);
        let mut position = [0; COEFFICIENTS];
        position[0] = i64::from(aim.x);
        position[COEFFICIENTS / 2] = i64::from(aim.z);
        let query = OverQuery {
            cursor: Pose::new(position, i64::from(aim.heading), i64::from(aim.height)),
            anchor: usize::try_from(aim.anchor).ok(),
            reach: reach * sixteenths,
        };
        let found = layout.snap_over(&query, |[x, z]| body.covers(x / sixteenths, z / sixteenths));
        write_candidates(found, &mut self.candidates)
    }

    pub fn snap_joins(&self, x: i32, z: i32, height: i32, heading: i32) -> i32 {
        let Some(layout) = &self.layout else {
            return REGISTRY_BROKEN;
        };
        let mut position = [0; COEFFICIENTS];
        position[0] = i64::from(x);
        position[COEFFICIENTS / 2] = i64::from(z);
        let pose = Pose::new(position, i64::from(heading), i64::from(height));
        layout.snap_joins(&pose) as i32
    }

    pub fn candidates(&mut self) -> usize {
        self.candidates.as_mut_ptr() as usize
    }

    pub(crate) fn staged_text(&self, length: usize) -> Option<&str> {
        self.text
            .get(..length)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
    }

    fn stage_connectors(&mut self, count: usize) -> bool {
        let Some(words) = count
            .checked_mul(CONNECTOR_WORDS)
            .and_then(|length| self.words.get(..length))
        else {
            return false;
        };
        self.connectors.clear();
        for connector in words.as_chunks::<CONNECTOR_WORDS>().0 {
            let Some(connector) = connector_of(connector) else {
                return false;
            };
            self.connectors.push(connector);
        }
        true
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg(feature = "track")]
pub struct OverAim {
    pub x: i32,
    pub z: i32,
    pub height: i32,
    pub heading: i32,
    pub anchor: i32,
}

pub struct Aim {
    pub x: i32,
    pub z: i32,
    pub height: i32,
    pub heading: i32,
    pub anchor: i32,
    pub reach: f64,
    pub reach_behind: f64,
    pub rise: i32,
    pub target_placement: i32,
    pub target: i32,
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    #[cfg(feature = "rolling")]
    use crate::envelope::{BAD_ENVELOPE_STAGING, ROUTE_WORDS};
    use crate::faces::{StagingError, FACE_WORDS, SHAPE_WORDS};
    #[cfg(feature = "track")]
    use crate::network::{Insert, BAD_NETWORK_STAGING, POSE_WORDS as NETWORK_POSE_WORDS};
    #[cfg(feature = "track")]
    use crate::track::{
        Begin, BAD_TRACK_STAGING, CLOSURE_BLOCKED, CLOSURE_EXACT, ENDS_FLOATS, ENTRY_FLOATS,
        FRAME_FLOATS, FRAME_NOT_IN_KIT, INSERTIONS_PREPARE, INSERTIONS_STRAIGHT, KIT_HEADER_FLOATS,
        NO_RUN, ODD_OUTLINE,
    };
    use brick_connect::{FaceSection, SnapShape, CAP_FAR, CAP_ROOT, ROUND};
    use brick_layout::units::REACH_SIXTEENTHS;
    use brick_layout::{
        Axis, Bridge, Completion, ConnectorId, Gender, LayoutPlugin, Orientation, PluginRefusal,
        RecordFace, WorldView,
    };
    use brick_plugin::{Described, Descriptor, PluginId, Registry};
    #[cfg(feature = "track")]
    use lug_engine::track::HEADINGS;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    struct CountingAllocator;

    thread_local! {
        static COUNTING: Cell<bool> = const { Cell::new(false) };
        static ALLOCATED: Cell<usize> = const { Cell::new(0) };
    }

    fn record_allocation(bytes: usize) {
        let _ = COUNTING.try_with(|counting| {
            if counting.get() {
                let _ = ALLOCATED.try_with(|allocated| allocated.set(allocated.get() + bytes));
            }
        });
    }

    #[allow(unsafe_code)]
    unsafe impl GlobalAlloc for CountingAllocator {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            record_allocation(layout.size());
            System.alloc(layout)
        }

        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            record_allocation(layout.size());
            System.alloc_zeroed(layout)
        }

        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
            record_allocation(new_size);
            System.realloc(ptr, layout, new_size)
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            System.dealloc(ptr, layout);
        }
    }

    #[allow(unsafe_code)]
    #[global_allocator]
    static ALLOCATOR: CountingAllocator = CountingAllocator;

    pub(crate) fn bytes_allocated_by<T>(run: impl FnOnce() -> T) -> (T, usize) {
        ALLOCATED.with(|allocated| allocated.set(0));
        COUNTING.with(|counting| counting.set(true));
        let result = run();
        COUNTING.with(|counting| counting.set(false));
        (result, ALLOCATED.with(Cell::get))
    }

    type Kept = Rc<RefCell<Vec<(&'static str, u64)>>>;

    struct Keeps {
        id: &'static str,
        fewest: usize,
        kept: Kept,
    }

    impl Described for Keeps {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new(self.id), 2)
        }
    }

    impl LayoutPlugin for Keeps {
        fn load(&mut self, part: PartKey, faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            if faces.len() < self.fewest {
                return Err(PluginRefusal(11));
            }
            self.kept.borrow_mut().push((self.id, part.0));
            Ok(())
        }

        fn unload(&mut self, part: PartKey) {
            let id = self.id;
            self.kept
                .borrow_mut()
                .retain(|&(holder, kept)| (holder, kept) != (id, part.0));
        }
    }

    fn keeping(kept: &Kept) -> State {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        for (id, fewest) in [("keeps", 1), ("keeps-too", 2)] {
            let kept = Rc::clone(kept);
            registry.add(Box::new(Keeps { id, fewest, kept })).unwrap();
        }
        State::from_plugins(Some(LayoutPlugins::new(registry.seal().unwrap())))
    }

    fn record(holes: u32) -> Vec<RecordFace> {
        (0..holes)
            .map(|n| RecordFace {
                connector: ConnectorId(n),
                gender: Gender::Female,
                axis: Axis::PosX,
                origin: [n as i32 * 320, 0, 0],
                shape: round_shape(0, true, 16.0),
            })
            .collect()
    }

    fn round_shape(caps: u8, slide: bool, length: f64) -> SnapShape {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    }

    struct StagedCounts {
        shapes: usize,
        sections: usize,
        units: usize,
    }

    fn stage_shapes(state: &mut State, shapes: &[SnapShape]) -> StagedCounts {
        let mut words = Vec::new();
        let mut codes = Vec::new();
        let mut floats = Vec::new();
        let mut units = Vec::new();
        for shape in shapes {
            let group: Vec<u32> = shape
                .group()
                .unwrap_or_default()
                .encode_utf16()
                .map(u32::from)
                .collect();
            words.extend([
                u32::from(shape.caps()),
                u32::from(shape.slides()),
                shape.sections().len() as u32,
                group.len() as u32,
            ]);
            units.extend(group);
            for section in shape.sections() {
                codes.push(u32::from(section.code));
                floats.extend([section.size, section.length]);
            }
        }
        let counts = StagedCounts {
            shapes: shapes.len(),
            sections: codes.len(),
            units: units.len(),
        };
        words.extend(codes);
        words.extend(units);
        staged(state, &words);
        stage_floats(state, &floats);
        counts
    }

    fn load_shapes(state: &mut State, shapes: &[SnapShape]) -> i32 {
        let first = state.shapes.len() as u32;
        let counts = stage_shapes(state, shapes);
        state.shapes_load(first, counts.shapes, counts.sections, counts.units)
    }

    fn face_words(faces: &[RecordFace], first_shape: usize) -> Vec<u32> {
        faces
            .iter()
            .enumerate()
            .flat_map(|(k, face)| {
                let [x, y, z] = face.origin;
                [
                    face.connector.0,
                    (first_shape + k) as u32,
                    face.gender.code(),
                    u32::from(face.axis.code()),
                    x as u32,
                    y as u32,
                    z as u32,
                ]
            })
            .collect()
    }

    fn load_part(state: &mut State, part: PartKey, faces: &[RecordFace]) -> i32 {
        let first = state.shapes.len();
        let shapes: Vec<SnapShape> = faces.iter().map(|face| face.shape.clone()).collect();
        assert_eq!(
            load_shapes(state, &shapes),
            (first + shapes.len()) as i32,
            "the faces' shapes load"
        );
        staged(state, &face_words(faces, first));
        state.part_load(part.0 as u32, (part.0 >> 32) as u32, faces.len())
    }

    #[test]
    fn loads_staged_faces_into_the_world_and_every_plugin_with_the_part_key_split_in_two_halves_and_unloads_them_from_all(
    ) {
        let kept = Kept::default();
        let mut state = keeping(&kept);
        assert_eq!(state.plugins(), 2);
        assert_eq!(state.plugin_id(0), 5);
        assert_eq!(&state.text[..5], b"keeps");
        assert_eq!(state.plugin_format(0), 2);
        assert_eq!(state.plugin_id(2), NO_SUCH_PLUGIN);
        let part = part_key(7, 1);
        assert_eq!(part, PartKey((1 << 32) | 7));
        assert_eq!(load_part(&mut state, part, &record(2)), 2);
        assert_eq!(
            state.world.faces(part).map(<[_]>::len),
            Some(2),
            "the world holds the part"
        );
        assert_eq!(*kept.borrow(), [("keeps", part.0), ("keeps-too", part.0)]);
        assert_eq!(load_part(&mut state, part, &record(3)), PART_LOADED);
        assert_eq!(state.world.faces(part).map(<[_]>::len), Some(2));
        assert_eq!(state.place_part(1, part, lattice_pose(0, 0, 0, 0)), LOADED);
        assert_eq!(state.part_unload(7, 1), PART_PLACED);
        assert_eq!(kept.borrow().len(), 2);
        assert_eq!(state.unplace_part(1), LOADED);
        assert_eq!(state.part_unload(7, 1), LOADED);
        assert!(kept.borrow().is_empty());
        assert_eq!(state.part_unload(7, 1), UNKNOWN_PART);
    }

    #[test]
    fn a_load_any_plugin_refuses_leaves_neither_the_world_nor_any_plugin_holding_the_part() {
        let kept = Kept::default();
        let mut state = keeping(&kept);
        let part = part_key(8, 0);
        assert_eq!(load_part(&mut state, part, &record(1)), REFUSED);
        assert_eq!(state.detail(), 11);
        assert_eq!(state.world.faces(part), None);
        assert!(kept.borrow().is_empty());
        assert_eq!(load_part(&mut state, part, &record(2)), 2);
    }

    #[test]
    fn answers_every_plugin_call_with_registry_broken_when_the_profile_did_not_seal() {
        let mut state = State::new(None);
        assert_eq!(state.plugins(), REGISTRY_BROKEN);
        assert_eq!(state.plugin_id(0), REGISTRY_BROKEN);
        assert_eq!(
            load_part(&mut state, part_key(5, 0), &record(1)),
            REGISTRY_BROKEN
        );
        assert_eq!(state.world.faces(part_key(5, 0)), None);
        assert_eq!(
            state.propose(Region {
                min: [0; 3],
                max: [0; 3]
            }),
            REGISTRY_BROKEN
        );
        assert_eq!(
            state.propose_held(
                1,
                part_key(5, 0),
                lattice_pose(0, 0, 0, 0),
                Region {
                    min: [0; 3],
                    max: [0; 3]
                }
            ),
            REGISTRY_BROKEN
        );
    }

    struct EchoesHeld;

    impl Described for EchoesHeld {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new("echoes-held"), 1)
        }
    }

    impl LayoutPlugin for EchoesHeld {
        fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }

        fn unload(&mut self, _part: PartKey) {}

        fn bridge(&self) -> Option<&dyn Bridge> {
            Some(self)
        }
    }

    impl Bridge for EchoesHeld {
        fn propose(
            &self,
            world: &WorldView<'_>,
            _near: Region,
            out: &mut Proposals,
            _probes: &mut Probes,
        ) {
            let Some(held) = world.held else {
                return;
            };
            let Some((x, y, z)) = held.pose.origin_sixteenths() else {
                return;
            };
            let last = held.faces.len() as u32 - 1;
            out.completions.push(Completion::at(
                held.part,
                [x, y, z],
                Orientation::from(held.pose.turn),
                [
                    (held.placement, held.faces[0].connector),
                    (held.placement, ConnectorId(last)),
                ],
                [held.faces.len() as i32, 0, 0, 0],
            ));
        }
    }

    #[test]
    fn hands_bridges_the_held_part_and_pose_and_writes_what_they_propose() {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(EchoesHeld)).unwrap();
        let mut state = State::from_plugins(Some(LayoutPlugins::new(registry.seal().unwrap())));
        let part = (6, 1);
        assert_eq!(
            load_part(&mut state, part_key(part.0, part.1), &record(3)),
            3
        );
        let near = Region {
            min: [-640; 3],
            max: [640; 3],
        };
        assert_eq!(
            state.propose_held(
                9,
                part_key(part.0, part.1),
                lattice_pose(40, -20, 3, 1),
                near
            ),
            1
        );
        assert_eq!(
            &state.out[..PROPOSAL_HEADER_WORDS + COMPLETION_WORDS],
            &[
                1,
                0,
                part.0,
                part.1,
                40,
                (-20i32) as u32,
                3,
                0,
                u32::from(Orientation::from(QuarterTurn::R90).index()),
                0,
                0,
                0,
                9,
                0,
                9,
                2,
                3,
                0,
                0,
                0
            ]
        );
        assert_eq!(state.propose(near), 0);
        assert_eq!(
            state.propose_held(9, part_key(7, 0), lattice_pose(0, 0, 0, 0), near),
            UNKNOWN_PART
        );
        assert_eq!(
            state.propose_held(9, part_key(part.0, part.1), lattice_pose(0, 0, 0, 4), near),
            BAD_POSE
        );
        assert_eq!(
            state.count_held(
                9,
                part_key(part.0, part.1),
                lattice_pose(40, -20, 3, 1),
                near
            ),
            1
        );
    }

    #[test]
    fn places_loaded_parts_and_writes_proposals_behind_a_two_word_header() {
        let mut state = keeping(&Kept::default());
        assert_eq!(load_part(&mut state, part_key(4, 0), &record(2)), 2);
        assert_eq!(
            state.place_part(1, part_key(5, 0), lattice_pose(0, 0, 0, 0)),
            UNKNOWN_PART
        );
        assert_eq!(
            state.place_part(1, part_key(4, 0), lattice_pose(0, 0, 0, 4)),
            BAD_POSE
        );
        assert_eq!(
            state.place_part(1, part_key(4, 0), lattice_pose(0, 0, 0, 1)),
            LOADED
        );
        assert_eq!(
            state.place_part(1, part_key(4, 0), lattice_pose(20, 0, 0, 0)),
            PLACED_TWICE
        );
        assert_eq!(state.part_unload(4, 0), PART_PLACED);
        assert_eq!(
            state.propose(Region {
                min: [-640; 3],
                max: [640; 3]
            }),
            0
        );
        assert_eq!(&state.out[..2], &[0, 0]);
        assert_eq!(state.unplace_part(1), LOADED);
        assert_eq!(state.unplace_part(1), UNKNOWN_PLACEMENT);
        assert_eq!(state.part_unload(4, 0), LOADED);
        assert_eq!(state.part_unload(4, 0), UNKNOWN_PART);
    }

    fn stage_floats(state: &mut State, floats: &[f64]) {
        state.floats(floats.len());
        state.floats[..floats.len()].copy_from_slice(floats);
    }

    fn cube_floats(half: f64) -> Vec<f64> {
        let corner = |index: usize| -> [f64; 3] {
            [0, 1, 2].map(|axis| if index >> axis & 1 == 1 { half } else { -half })
        };
        let mut floats = vec![-half, -half, -half, half, half, half];
        for corners in [
            [0, 2, 1],
            [1, 2, 3],
            [4, 5, 6],
            [5, 7, 6],
            [0, 1, 4],
            [1, 5, 4],
            [2, 6, 3],
            [3, 6, 7],
            [0, 4, 2],
            [2, 4, 6],
            [1, 3, 5],
            [3, 7, 5],
        ] {
            for index in corners {
                floats.extend(corner(index));
            }
        }
        floats
    }

    fn pair(x: f64) -> Vec<f64> {
        let mut floats = vec![1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        floats.extend([1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        floats
    }

    #[test]
    fn loads_staged_part_solids_and_answers_whether_a_staged_pair_of_poses_crosses() {
        let mut state = State::new(None);
        stage_floats(&mut state, &pair(0.0));
        assert_eq!(state.solids_cross(0, 1), NOT_LOADED);
        staged(&mut state, &[]);
        stage_floats(&mut state, &[0.3, 0.9, 0.3, -0.4, 0.8, 0.4, 0.4, 0.7, -0.6]);
        assert_eq!(state.solids_reset(0), LOADED);
        stage_floats(&mut state, &cube_floats(10.0));
        assert_eq!(state.part_solid(4, 12, 12, 0), LOADED);
        stage_floats(&mut state, &pair(15.0));
        assert_eq!(state.solids_cross(4, 7), NOT_LOADED);
        assert_eq!(state.detail(), 7);
        stage_floats(&mut state, &cube_floats(10.0));
        assert_eq!(state.part_solid(7, 12, 12, 0), LOADED);
        stage_floats(&mut state, &pair(15.0));
        assert_eq!(state.solids_cross(4, 7), CROSSES);
        stage_floats(&mut state, &pair(25.0));
        assert_eq!(state.solids_cross(7, 4), CLEAR);
        assert_eq!(state.part_solid(5, 12, 13, 0), BAD_ID);
        assert_eq!(state.part_solid(5, 400, 12, 0), BAD_ID);
        assert_eq!(state.part_solid(5, usize::MAX, 12, 0), BAD_ID);
        staged(&mut state, &[]);
        assert_eq!(state.solids_reset(1), BAD_ID);
    }

    #[test]
    fn seals_the_lug_layout_profile_for_the_layout_module() {
        assert!(lug_engine::layout_plugins().is_ok());
    }

    #[test]
    fn refuses_staged_shape_and_face_counts_past_what_is_staged_without_reserving_and_keeps_loading(
    ) {
        let mut state = keeping(&Kept::default());
        staged(&mut state, &[0; 8]);
        stage_floats(&mut state, &[0.0; 4]);
        for (shapes, sections, units) in [
            (0x1000_0000, 0, 0),
            (usize::MAX / 2, 0, 0),
            (0, usize::MAX, 0),
            (0, 0, usize::MAX),
            (1, 1, usize::MAX),
        ] {
            let (status, bytes) =
                bytes_allocated_by(|| state.shapes_load(0, shapes, sections, units));
            assert_eq!(
                (status, bytes),
                (BAD_ID, 0),
                "{shapes} shapes, {sections} sections, {units} group units"
            );
        }
        staged(&mut state, &[0, 0, u32::MAX, 0]);
        let (status, bytes) = bytes_allocated_by(|| state.shapes_load(0, 1, 0, 0));
        assert_eq!(
            (status, state.detail(), bytes),
            (FACES_REFUSED, StagingError::Counts.code(), 0),
            "a shape counting more sections than are staged"
        );
        for faces in [0x1000_0000, usize::MAX / 2] {
            let (status, bytes) = bytes_allocated_by(|| state.part_load(4, 0, faces));
            assert_eq!((status, bytes), (BAD_ID, 0), "{faces} faces");
        }
        assert_eq!(state.shapes.len(), 0);
        assert_eq!(load_part(&mut state, part_key(4, 0), &record(2)), 2);
        assert_eq!(
            state.place_part(1, part_key(4, 0), lattice_pose(0, 0, 0, 0)),
            LOADED
        );
        assert_eq!(
            state.propose(Region {
                min: [-640; 3],
                max: [640; 3]
            }),
            0
        );
    }

    enum Edit {
        Word(usize, u32),
        Float(usize, f64),
        Unit(u32),
        Nothing,
    }

    fn shape_refusal(state: &mut State, edit: Edit) -> (i32, u32, usize) {
        let hole = record(1)[0].shape.clone();
        let sections: Vec<FaceSection> = hole.sections().collect();
        let pin = SnapShape::new(hole.caps(), hole.slides(), Some("pin"), &sections).unwrap();
        let counts = stage_shapes(state, &[hole, pin]);
        match edit {
            Edit::Word(at, value) => state.words[at] = value,
            Edit::Float(at, value) => state.floats[at] = value,
            Edit::Unit(value) => state.words[2 * SHAPE_WORDS + 2] = value,
            Edit::Nothing => {}
        }
        let status = state.shapes_load(0, counts.shapes, counts.sections, counts.units);
        let detail = if status < 0 { state.detail() } else { 0 };
        (status, detail, state.shapes.len())
    }

    #[test]
    fn refuses_a_staging_of_shapes_out_of_step_or_with_any_field_out_of_range_whole_and_names_what_is_wrong(
    ) {
        let mut state = keeping(&Kept::default());
        let second_shape = SHAPE_WORDS;
        let second_code = 2 * SHAPE_WORDS + 1;
        let second_size = 2;
        let refused = |code: StagingError| (FACES_REFUSED, code.code(), 0);
        for (what, edit, expected) in [
            (
                "caps past the known bits",
                Edit::Word(second_shape, 16),
                refused(StagingError::Caps { shape: 1 }),
            ),
            (
                "slide neither 0 nor 1",
                Edit::Word(second_shape + 1, 2),
                refused(StagingError::Slide { shape: 1 }),
            ),
            (
                "a section code past the vocabulary",
                Edit::Word(second_code, brick_connect::BOX as u32 + 1),
                refused(StagingError::SectionCode { section: 1 }),
            ),
            (
                "a size that isn't finite",
                Edit::Float(second_size, f64::NAN),
                refused(StagingError::SectionSize { section: 1 }),
            ),
            (
                "a negative length",
                Edit::Float(second_size + 1, -1.0),
                refused(StagingError::SectionSize { section: 1 }),
            ),
            (
                "a group holding a lone surrogate",
                Edit::Unit(0xd800),
                refused(StagingError::GroupText { shape: 1 }),
            ),
            (
                "a group unit past 16 bits",
                Edit::Unit(0x1_0070),
                refused(StagingError::GroupText { shape: 1 }),
            ),
            ("nothing wrong", Edit::Nothing, (2, 0, 2)),
        ] {
            assert_eq!(shape_refusal(&mut state, edit), expected, "{what}");
        }
        let counts = stage_shapes(&mut state, &[record(1)[0].shape.clone()]);
        assert_eq!(
            (
                state.shapes_load(0, counts.shapes, counts.sections, counts.units),
                state.detail()
            ),
            (SHAPES_OUT_OF_STEP, 2)
        );
        stage_shapes(&mut state, &[record(1)[0].shape.clone()]);
        state.words[2] = 0;
        assert_eq!(
            (state.shapes_load(2, 1, 0, 0), state.detail()),
            (FACES_REFUSED, StagingError::Sections { shape: 0 }.code())
        );
        assert_eq!(state.shapes.len(), 2);
    }

    #[test]
    fn refuses_staged_faces_naming_a_shape_it_lacks_or_a_gender_axis_or_origin_out_of_range_and_holds_no_part(
    ) {
        let mut state = keeping(&Kept::default());
        let faces = record(2);
        let shapes: Vec<SnapShape> = faces.iter().map(|face| face.shape.clone()).collect();
        assert_eq!(load_shapes(&mut state, &shapes), 2);
        let words = face_words(&faces, 0);
        let second = FACE_WORDS;
        for (what, at, value, code) in [
            (
                "a shape past the mirror",
                second + 1,
                2,
                StagingError::Shape { face: 1 },
            ),
            (
                "a gender past female",
                second + 2,
                2,
                StagingError::Gender { face: 1 },
            ),
            (
                "an axis past the directionless axes",
                second + 3,
                8,
                StagingError::Axis { face: 1 },
            ),
            (
                "an origin at the reach",
                second + 4,
                REACH_SIXTEENTHS as u32,
                StagingError::Origin { face: 1 },
            ),
            (
                "an origin at minus the reach",
                second + 6,
                REACH_SIXTEENTHS.wrapping_neg() as u32,
                StagingError::Origin { face: 1 },
            ),
        ] {
            let mut changed = words.clone();
            changed[at] = value;
            staged(&mut state, &changed);
            assert_eq!(
                (
                    state.part_load(9, 0, 2),
                    state.detail(),
                    state.world.faces(part_key(9, 0))
                ),
                (FACES_REFUSED, code.code(), None),
                "{what}"
            );
        }
        staged(&mut state, &words);
        assert_eq!(state.part_load(9, 0, 2), 2);
        assert_eq!(
            state.world.faces(part_key(9, 0)).map(|faces| faces
                .iter()
                .map(|face| (face.connector, face.origin))
                .collect::<Vec<_>>()),
            Some(
                faces
                    .iter()
                    .map(|face| (face.connector, face.origin))
                    .collect()
            )
        );
    }

    #[test]
    fn refuses_a_solver_part_naming_a_shape_the_module_lacks_or_a_gender_it_has_not_before_sizing_buckets(
    ) {
        let mut state = State::new(None);
        let solver = new_solver(&mut state, &[0]);
        let stud = round_shape(CAP_ROOT, false, 4.0);
        let receptor = round_shape(CAP_FAR, false, 4.0);
        assert_eq!(load_shapes(&mut state, std::slice::from_ref(&stud)), 1);
        let part = part_key(9, 0);
        let receptor_at_origin = [0, 0, 0, POS_Y, FEMALE, SHADOW, 0, 0, 1];
        staged(
            &mut state,
            &[receptor_at_origin.as_slice(), &[0, 1]].concat(),
        );
        assert_eq!(
            (
                state.solver_load(solver, part, 1, 1, false),
                &state.out[..2]
            ),
            (crate::mate::UNKNOWN_SHAPE, &[1, 1][..])
        );
        let ungendered = [0, 0, 0, POS_Y, 2, SHADOW, 0, 0, 0];
        staged(&mut state, &[ungendered.as_slice(), &[0, 1]].concat());
        assert_eq!(
            (state.solver_load(solver, part, 1, 1, false), state.out[0]),
            (crate::mate::BAD_GENDER, 2)
        );
        let (inserted, bytes) =
            bytes_allocated_by(|| state.solver_place(solver, aim(part, 0, 0), 1, true));
        assert_eq!(inserted, crate::lattice::UNKNOWN_PART);
        assert!(bytes < 1024, "{bytes} bytes allocated");
        assert_eq!(load_shapes(&mut state, std::slice::from_ref(&receptor)), 2);
        load(
            &mut state,
            solver,
            part,
            &[receptor_at_origin],
            &[0, 1],
            false,
        );
        assert_eq!(state.solver_place(solver, aim(part, 0, 0), 1, true), 0);
        assert_eq!(state.solver_reach(solver), 0);
    }

    const PIN: u32 = 0;
    const HOLE: u32 = 1;
    const OTHER_HOLE: u32 = 2;
    const POS_X: u32 = 0;
    const NEG_X: u32 = 1;
    const POS_Y: u32 = 2;
    const SHADOW: u32 = 1;
    const MALE: u32 = 0;
    const FEMALE: u32 = 1;
    const PIN_LENGTH_LDU: f64 = 20.0;
    const HOLE_LENGTH_LDU: f64 = 10.0;
    const PIN_IN_HOLE_REACH: i32 = 160;
    const WARM_COUNTS: usize = 8;
    const REPEATED_COUNTS: usize = 100;

    fn staged(state: &mut State, words: &[u32]) {
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(words);
    }

    fn new_solver(state: &mut State, families: &[u32]) -> u32 {
        staged(state, families);
        let solver = state.solver_new(families.len());
        assert!(solver >= 0, "{solver}");
        solver as u32
    }

    fn connector(x: u32, z: u32, axis: u32, shape: u32, instance: u32) -> [u32; 9] {
        let gender = if shape == PIN { MALE } else { FEMALE };
        [x, 64, z, axis, gender, SHADOW, 0, instance, shape]
    }

    fn stage_pin_and_holes(state: &mut State) {
        let pin = round_shape(CAP_ROOT, false, PIN_LENGTH_LDU);
        let hole = round_shape(0, false, HOLE_LENGTH_LDU);
        assert_eq!(load_shapes(state, &[pin, hole.clone(), hole]), 3);
    }

    fn load(
        state: &mut State,
        solver: u32,
        part: PartKey,
        connectors: &[[u32; 9]],
        instance_start: &[u32],
        transient: bool,
    ) {
        let words: Vec<u32> = connectors
            .iter()
            .flatten()
            .chain(instance_start)
            .copied()
            .collect();
        staged(state, &words);
        let instances = instance_start.len() - 1;
        assert_eq!(
            state.solver_load(solver, part, connectors.len(), instances, transient),
            0
        );
    }

    fn aim(part: PartKey, x: i32, z: i32) -> crate::solver::Aim {
        crate::solver::Aim::of(part.0 as u32, (part.0 >> 32) as u32, x, z, 0, 0)
    }

    #[test]
    fn counts_a_transient_held_model_again_and_again_without_allocating_and_rebuilds_it_once_when_the_class_table_grows(
    ) {
        let mut state = State::new(None);
        let solver = new_solver(&mut state, &[1]);
        stage_pin_and_holes(&mut state);
        let (pins, holes, other_holes) = (part_key(1, 0), part_key(2, 0), part_key(3, 0));
        let pin_connectors = [
            connector(0, 0, POS_X, PIN, 0),
            connector(0, 320, POS_X, PIN, 0),
            connector(160, 640, POS_X, PIN, 1),
        ];
        let hole_connectors = [
            connector(0, 0, NEG_X, HOLE, 0),
            connector(0, 320, NEG_X, HOLE, 0),
        ];
        load(&mut state, solver, holes, &hole_connectors, &[0, 2], false);
        load(&mut state, solver, pins, &pin_connectors, &[0, 2, 3], true);
        assert_eq!(state.solver_place(solver, aim(holes, 10, 0), 7, true), 0);
        let counted = |state: &mut State, times: usize| {
            bytes_allocated_by(|| {
                let mut seen = (i32::MAX, i32::MIN);
                for _ in 0..times {
                    let count = state.solver_votes(solver, aim(pins, 5, 0), 0);
                    seen = (seen.0.min(count), seen.1.max(count));
                }
                seen
            })
        };
        counted(&mut state, WARM_COUNTS);
        let repeated = counted(&mut state, REPEATED_COUNTS);
        let reach_before_growing = state.solver_reach(solver);
        let other_hole = [connector(0, 0, NEG_X, OTHER_HOLE, 0)];
        load(&mut state, solver, other_holes, &other_hole, &[0, 1], false);
        let after_growing = counted(&mut state, 1);
        let repeated_after_growing = counted(&mut state, REPEATED_COUNTS);
        load(&mut state, solver, pins, &pin_connectors, &[0, 2, 3], true);
        let (_, one_build) = counted(&mut state, 1);
        assert!(one_build > 0);
        assert_eq!(
            (repeated, after_growing, repeated_after_growing),
            (((2, 2), 0), ((2, 2), one_build), ((2, 2), 0))
        );
        assert_eq!(
            (reach_before_growing, state.solver_reach(solver)),
            (PIN_IN_HOLE_REACH, PIN_IN_HOLE_REACH)
        );
    }

    #[test]
    fn answers_held_moves_through_the_solver_without_allocating_once_warm() {
        let mut state = State::new(None);
        let solver = new_solver(&mut state, &[0, 1]);
        stage_pin_and_holes(&mut state);
        let (pins, holes) = (part_key(1, 0), part_key(2, 0));
        let hole_row: Vec<[u32; 9]> = (0..6)
            .map(|k| connector(0, 160 + k * 320, NEG_X, HOLE, 0))
            .collect();
        let pin_row: Vec<[u32; 9]> = (0..4)
            .map(|k| connector(0, 160 + k * 320, POS_X, PIN, 0))
            .collect();
        load(&mut state, solver, holes, &hole_row, &[0, 6], false);
        load(&mut state, solver, pins, &pin_row, &[0, 4], false);
        for owner in 0..4 {
            let placed = state.solver_place(solver, aim(holes, 10, owner * 200), owner, true);
            assert_eq!(placed, 0);
        }
        let reach = crate::solver::Reach {
            turns: 2,
            cells: 2,
            plates: 1,
        };
        let moved = [3, holes.0 as u32, 0, 10, 600, 0, 0];
        let fresh_walk = [0, 0, 0, u32::MAX, 0, 0];
        let hover = |state: &mut State, x: i32| {
            staged(state, &moved);
            let withdrawal = state.solver_withdraw(solver, 1);
            let votes = state.solver_votes(solver, aim(pins, x, 0), 0);
            let mates = state.solver_mates(solver, aim(pins, x, 0), -59, false);
            staged(state, &fresh_walk);
            let walked = state.solver_propose_from(solver, aim(pins, x, 0), reach, 7);
            assert_eq!(state.solver_withdrawn(solver), 0);
            [withdrawal, votes, mates, walked]
        };
        let positions = |k: usize| (k % WARM_COUNTS) as i32 * 5;
        let warm: Vec<[i32; 4]> = (0..WARM_COUNTS)
            .map(|k| hover(&mut state, positions(k)))
            .collect();
        let (answers, bytes) = bytes_allocated_by(|| {
            (0..REPEATED_COUNTS).fold([0; 4], |seen, k| {
                let answer = hover(&mut state, positions(k));
                std::array::from_fn(|at| seen[at] + answer[at].signum())
            })
        });
        assert!(warm
            .iter()
            .all(|answer| answer.iter().all(|&word| word >= 0)));
        assert_eq!(warm[0][0], crate::solver::AFRESH);
        let [withdrawn_afresh, voted, mated, proposed] = answers;
        assert!(voted > 0 && mated > 0 && proposed > 0, "{answers:?}");
        assert_eq!((withdrawn_afresh, bytes), (0, 0));
    }

    #[test]
    fn withdraws_and_restores_the_same_overlapping_group_again_and_again_without_allocating_once_warm(
    ) {
        let mut state = State::new(None);
        let solver = new_solver(&mut state, &[0, 1]);
        stage_pin_and_holes(&mut state);
        let plate = part_key(4, 0);
        let studs = (0..16).flat_map(|i| {
            (0..16).map(move |j| connector(160 + i * 320, 160 + j * 320, POS_Y, PIN, 0))
        });
        let holes = (0..4).map(|k| connector(0, 160 + k * 320, NEG_X, HOLE, 0));
        let connectors: Vec<[u32; 9]> = studs.chain(holes).collect();
        load(
            &mut state,
            solver,
            plate,
            &connectors,
            &[0, connectors.len() as u32],
            false,
        );
        let owners_and_offsets = [(1, 0), (2, 40)];
        for (owner, x) in owners_and_offsets {
            assert_eq!(state.solver_place(solver, aim(plate, x, 0), owner, true), 0);
        }
        let group: Vec<u32> = owners_and_offsets
            .iter()
            .flat_map(|&(owner, x)| [owner as u32, plate.0 as u32, 0, x as u32, 0, 0, 0])
            .collect();
        let cycle = |state: &mut State| {
            staged(state, &group);
            let withdrawal = state.solver_withdraw(solver, owners_and_offsets.len());
            assert_eq!(state.solver_withdrawn(solver), 0);
            [withdrawal, state.solver_restore(solver)]
        };
        assert_eq!(cycle(&mut state), [crate::solver::AFRESH, 0]);
        let (every_cycle_withdrew_afresh, bytes) = bytes_allocated_by(|| {
            (0..REPEATED_COUNTS).all(|_| cycle(&mut state) == [crate::solver::AFRESH, 0])
        });
        assert_eq!((every_cycle_withdrew_afresh, bytes), (true, 0));
    }

    #[test]
    fn refuses_load_counts_whose_words_overflow_without_reserving_and_keeps_loading() {
        let mut state = State::new(None);
        let solver = new_solver(&mut state, &[0, 1]);
        staged(&mut state, &[0]);
        for (count, instances) in [
            (usize::MAX / 2 + 1, 0),
            (0, usize::MAX),
            (1, usize::MAX - 1),
        ] {
            let (status, bytes) = bytes_allocated_by(|| {
                state.solver_load(solver, part_key(3, 0), count, instances, false)
            });
            assert_eq!(
                (status, bytes),
                (crate::lattice::BAD_STAGING, 0),
                "{count} connectors, {instances} instances"
            );
        }
        assert_eq!(state.solver_load(solver, part_key(3, 0), 0, 0, false), 0);
    }

    #[test]
    fn refuses_a_rest_pose_past_the_reach_with_the_shared_pose_out_of_reach_code() {
        let mut state = State::new(None);
        let index = state.rest_new() as u32;
        let part = part_key(5, 0);
        let plate = [0, 0, 128, 0, 0, 0, 0, 320, 320, 0, 128];
        state.words(plate.len());
        state.words[..plate.len()].copy_from_slice(&plate);
        assert_eq!(state.rest_load(index, part, 1, 1), 0);
        let far = 1 << 30;
        let at = |x, y_plates| crate::lattice::At::of(part, x, 0, y_plates, 0);
        assert_eq!(state.rest_insert(index, 1, at(far, 0)), POSE_OUT_OF_REACH);
        assert_eq!(state.rest_insert(index, 1, at(0, 0)), 0);
        assert_eq!(state.rest_query(index, at(far, 1), -1), POSE_OUT_OF_REACH);
        assert_eq!(
            state.rest_levels(index, at(far, 1), 1, 4, -1),
            POSE_OUT_OF_REACH
        );
        assert_eq!(state.rest_query(index, at(0, 1), -1), 1);
    }

    #[test]
    fn withholding_a_placement_hides_its_top_until_another_group_is_withheld() {
        let mut state = State::new(None);
        let index = state.rest_new() as u32;
        let part = part_key(5, 0);
        let plate = [0, 0, 128, 0, 0, 0, 0, 320, 320, 0, 128];
        state.words(plate.len());
        state.words[..plate.len()].copy_from_slice(&plate);
        assert_eq!(state.rest_load(index, part, 1, 1), 0);
        let at = |y_plates| crate::lattice::At::of(part, 0, 0, y_plates, 0);
        assert_eq!(state.rest_insert(index, 7, at(0)), 0);
        assert_eq!(state.rest_query(index, at(1), -1), 1);
        state.words[0] = 7;
        assert_eq!(state.rest_withhold(index, 1), 0);
        assert_eq!(state.rest_query(index, at(1), -1), 0);
        assert_eq!(state.rest_levels(index, at(1), 1, 4, -1), 0);
        assert_eq!(state.rest_withhold(index, 0), 0);
        assert_eq!(state.rest_query(index, at(1), -1), 1);
        assert_ne!(state.rest_withhold(index + 1, 0), 0);
        for withheld in [usize::MAX, 1 << 20] {
            let (status, bytes) = bytes_allocated_by(|| state.rest_withhold(index, withheld));
            assert_eq!((status, bytes), (crate::lattice::BAD_STAGING, 0));
        }
    }

    #[test]
    fn refuses_volume_counts_whose_words_overflow_without_reserving_and_keeps_loading() {
        let mut state = State::new(None);
        let world = state.volumes_new() as u32;
        state.words(1);
        state.words[0] = 0;
        let load = |cells, groups, entries| crate::volumes::LoadVolumes {
            key: 3,
            cells,
            groups,
            entries,
            turn: 0,
            sixteenths_up: 0,
        };
        for (cells, groups, entries) in [
            (usize::MAX / 2 + 1, 0, 0),
            (0, usize::MAX, 0),
            (0, 0, usize::MAX / 2 + 1),
            (1, usize::MAX - 5, 0),
        ] {
            let (status, bytes) =
                bytes_allocated_by(|| state.volumes_load(world, load(cells, groups, entries)));
            assert_eq!(
                (status, bytes),
                (crate::lattice::BAD_STAGING, 0),
                "{cells} cells, {groups} groups, {entries} entries"
            );
        }
        for withheld in [usize::MAX, 2] {
            let (status, bytes) = bytes_allocated_by(|| state.volumes_withhold(world, withheld));
            assert_eq!(
                (status, bytes),
                (crate::lattice::BAD_STAGING, 0),
                "{withheld} withheld"
            );
        }
        for header in [
            [u32::MAX, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, u32::MAX, 0, 0],
        ] {
            state.words(header.len());
            state.words[..header.len()].copy_from_slice(&header);
            let (status, bytes) =
                bytes_allocated_by(|| state.volumes_body(world, 4, 3, header.len()));
            assert_eq!(
                (status, bytes),
                (crate::lattice::BAD_STAGING, 0),
                "{header:?}"
            );
        }
        state.words[0] = 0;
        assert_eq!(state.volumes_load(world, load(0, 0, 0)), 0);
        assert_eq!(state.volumes_withhold(world, 1), 0);
    }

    #[test]
    fn a_volume_load_without_surfaces_ignores_the_surfaces_an_earlier_load_staged() {
        let mut state = State::new(None);
        let world = state.volumes_new() as u32;
        let payload = [0, 0, 0, 24, 0, 0];
        let mark = 0x5355_5246;
        let broken_tail = [mark, 1, 1, 5, 0];
        state.words(payload.len() + broken_tail.len());
        state.words[..payload.len()].copy_from_slice(&payload);
        state.words[payload.len()..payload.len() + broken_tail.len()].copy_from_slice(&broken_tail);
        let load = |key| crate::volumes::LoadVolumes {
            key,
            cells: 1,
            groups: 0,
            entries: 0,
            turn: 0,
            sixteenths_up: 0,
        };
        assert_eq!(
            state.volumes_load(world, load(3)),
            crate::lattice::BAD_STAGING
        );
        state.words[..payload.len()].copy_from_slice(&payload);
        assert_eq!(state.volumes_load(world, load(4)), 0);
    }

    fn slanted_meshes(instances: usize) -> brick_layout::surface_contact::SharedMeshes {
        let mut shared = brick_layout::surface_contact::SharedMeshes::default();
        for k in 0..40 {
            let a = k as f32 * 0.5;
            let quad = [
                [a, 0.0, 0.0],
                [a + 10.0, 8.0, 0.0],
                [a + 10.0, 8.0, 10.0],
                [a, 0.0, 10.0],
            ];
            let base = (shared.vertices.len() / 3) as u32;
            for p in quad {
                shared.vertices.extend(p);
            }
            shared
                .indices
                .extend([base, base + 1, base + 2, base, base + 2, base + 3]);
        }
        shared.meshes.extend([
            0,
            (shared.vertices.len() / 3) as u32,
            0,
            shared.indices.len() as u32,
        ]);
        for _ in 0..instances {
            shared.instance_mesh.push(0);
            shared
                .instance_matrix
                .extend([1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        }
        shared
    }

    #[test]
    fn surface_checks_while_the_pointer_moves_allocate_nothing() {
        use brick_layout::surface_contact::{box_meets_part, parts_cross, Frame, Surfaces};
        let a = std::rc::Rc::new(Surfaces::shared(slanted_meshes(2)).unwrap());
        let b = std::rc::Rc::new(Surfaces::shared(slanted_meshes(2)).unwrap());
        let frame = |x: f64| Frame {
            cos: 1.0,
            sin: 0.0,
            x,
            y: 0.0,
            z: 0.0,
        };
        let ident = frame(0.0);
        let hover = |from: f64| {
            let mut crosses = 0;
            for k in 0..200 {
                let x = from + f64::from(k) * 0.125;
                if parts_cross(&a, &ident, 0, &b, &frame(x), 1) == Some(true) {
                    crosses += 1;
                }
                if box_meets_part([x, 1.0, 1.0], [x + 3.0, 4.0, 4.0], &a, &ident, 0) == Some(true) {
                    crosses += 1;
                }
            }
            crosses
        };
        hover(1.0);
        let (crosses, bytes) = bytes_allocated_by(|| hover(1.0) + hover(5.0) + hover(-3.0));
        assert!(crosses > 0);
        assert_eq!(bytes, 0);
    }

    #[test]
    fn shared_surface_meshes_are_kept_once_however_many_instances_place_them() {
        use brick_layout::surface_contact::Surfaces;
        let one = Surfaces::shared(slanted_meshes(1)).unwrap();
        let many = Surfaces::shared(slanted_meshes(101)).unwrap();
        let per_instance = 4 * 13 + 48;
        assert_eq!(many.stored_bytes() - one.stored_bytes(), 100 * per_instance);
    }

    #[test]
    fn finds_slanted_joints_without_allocating_once_warm() {
        let mut state = State::new(None);
        stage_pin_and_holes(&mut state);
        let world = state.volumes_new() as u32;
        let floor = [0, 0, 0, 24, 0, 1, 0, 8, 24, 0, 0, 0];
        state.words(floor.len());
        state.words[..floor.len()].copy_from_slice(&floor);
        for key in [3u64, 4] {
            assert_eq!(
                state.volumes_load(
                    world,
                    crate::volumes::LoadVolumes {
                        key,
                        cells: 2,
                        groups: 1,
                        entries: 0,
                        turn: 0,
                        sixteenths_up: 0,
                    },
                ),
                0
            );
        }
        state.words(10);
        state.words[..10].copy_from_slice(&[0; 10]);
        assert_eq!(state.volumes_body(world, 3, 3, 10), 0);
        assert_eq!(state.volumes_body(world, 4, 4, 10), 0);
        let count = 64usize;
        for (key, gender, shape, sign) in [(3u64, 0.0, 0.0, 1.0), (4u64, 1.0, 1.0, -1.0)] {
            state.floats(count * 11);
            for i in 0..count {
                let at = i * 11;
                let connector = [
                    (i as f64) * 20.0,
                    0.0,
                    0.0,
                    0.6 * sign * if key == 4 { 2.0 } else { 1.0 },
                    0.8 * sign * if key == 4 { 2.0 } else { 1.0 },
                    0.0,
                    shape,
                    gender,
                    i as f64,
                    0.0,
                    1.0,
                ];
                state.floats[at..at + 11].copy_from_slice(&connector);
            }
            assert_eq!(state.slanted_body(world, key, count, count * 11), 0);
        }
        state.words[0] = 97;
        assert_eq!(state.volumes_item(world, 0, 1), 0);
        let placed = crate::volumes::volume_pose(0, 0, 0, 0)
            .map(|pose| crate::volumes::Held { key: 4, pose });
        assert!(state.volumes_add(world, 1, placed, 0) >= 0);
        let mut warm = Vec::new();
        for k in 0..4 {
            warm.push(state.slanted_joints(world, 3, k, 0, 0, 0));
        }
        assert!(warm.iter().any(|&found| found > 0), "{warm:?}");
        let (found, bytes) = bytes_allocated_by(|| {
            let mut total = 0;
            for k in 0..20 {
                total += state.slanted_joints(world, 3, k % 4, 0, 0, 0);
            }
            total
        });
        assert_eq!(found, warm.iter().sum::<i32>() * 5);
        assert_eq!(bytes, 0);
    }

    #[test]
    fn a_dragged_model_over_the_spot_it_left_rests_on_what_is_beside_it_and_not_on_itself() {
        let mut state = State::new(None);
        let world = state.volumes_new() as u32;
        let brick = [
            0, 0, 0, 24, 0, 1, 0, 0, 24, 0, 0, 1, 7, 0, 0, 320, 320, 0, 384,
        ];
        state.words(brick.len());
        state.words[..brick.len()].copy_from_slice(&brick);
        let load = crate::volumes::LoadVolumes {
            key: 3,
            cells: 2,
            groups: 1,
            entries: 1,
            turn: 0,
            sixteenths_up: 0,
        };
        assert_eq!(state.volumes_load(world, load), 0);
        state.words(10);
        state.words[..10].copy_from_slice(&[0; 10]);
        assert_eq!(state.volumes_body(world, 3, 3, 10), 0);
        state.words[0] = 97;
        assert_eq!(state.volumes_item(world, 0, 1), 0);
        let at = |x: i32, y_plates: i32| {
            crate::volumes::volume_pose(x, 0, y_plates, 0)
                .map(|pose| crate::volumes::Held { key: 3, pose })
        };
        let (dragged, beside) = (1, 2);
        assert!(state.volumes_add(world, dragged, at(0, 0), 0) >= 0);
        assert!(state.volumes_add(world, beside, at(40, 0), 0) >= 0);
        let resting_at = |state: &mut State, x: i32| {
            let count = state.volumes_resting_on(world, at(x, 3), -1);
            assert!(count >= 0, "{count}");
            let mut owners: Vec<i32> = state.out.iter().map(|&owner| owner as i32).collect();
            owners.sort_unstable();
            owners
        };
        assert_eq!(resting_at(&mut state, 0), [dragged]);
        assert_eq!(resting_at(&mut state, 20), [dragged, beside]);
        state.words[0] = dragged as u32;
        assert_eq!(state.volumes_withhold(world, 1), 0);
        assert_eq!(resting_at(&mut state, 0), [] as [i32; 0]);
        assert_eq!(resting_at(&mut state, 20), [beside]);
        assert_eq!(state.volumes_withhold(world, 0), 0);
        assert_eq!(resting_at(&mut state, 20), [dragged, beside]);
    }

    #[test]
    fn names_the_first_cell_from_a_start_that_stands_on_the_table_and_none_past_the_last() {
        let mut state = State::new(None);
        let world = state.volumes_new() as u32;
        let floor_and_plate_up = [0, 0, 0, 24, 0, 1, 0, 8, 24, 0, 0, 0];
        state.words(floor_and_plate_up.len());
        state.words[..floor_and_plate_up.len()].copy_from_slice(&floor_and_plate_up);
        let load = crate::volumes::LoadVolumes {
            key: 3,
            cells: 2,
            groups: 1,
            entries: 0,
            turn: 0,
            sixteenths_up: 0,
        };
        assert_eq!(state.volumes_load(world, load), 0);
        let mut standing_cell = |table_ldu: i32, from: usize| {
            let held = crate::volumes::volume_pose(0, 0, 0, 0)
                .map(|pose| crate::volumes::Held { key: 3, pose });
            state.volumes_standing_cell(world, held, -1, table_ldu, from)
        };
        assert_eq!(standing_cell(0, 0), 0);
        assert_eq!(standing_cell(0, 1), brick_layout::volume::NO_OVERLAP);
        assert_eq!(standing_cell(8, 1), 1);
        assert_eq!(standing_cell(8, 2), brick_layout::volume::NO_OVERLAP);
        assert_eq!(
            standing_cell(8, usize::MAX),
            brick_layout::volume::NO_OVERLAP
        );
    }

    #[test]
    fn answers_whether_a_model_stands_on_the_bare_table() {
        use crate::{
            brr_layout_volumes_drop, brr_layout_volumes_load, brr_layout_volumes_new,
            brr_layout_volumes_standing,
        };
        let world = brr_layout_volumes_new() as u32;
        let stage = |words: &[u32]| {
            crate::STATE.with_borrow_mut(|state| {
                state.words(words.len());
                state.words[..words.len()].copy_from_slice(words);
            });
        };
        let cells = [0, 0, 0, 24, 0, 1, 0, 8, 24, 0, 0, 0];
        stage(&cells);
        assert_eq!(brr_layout_volumes_load(world, 3, 0, 2, 1, 0, 0, 0), 0);

        let ask = |world: u32, y_plates: i32, rot: u32, input: &[u32]| {
            stage(input);
            let status =
                brr_layout_volumes_standing(world, 3, 0, 0, 0, y_plates, rot, 0, input.len());
            let answer = (status == 0).then(|| crate::STATE.with_borrow(|state| state.out.clone()));
            (status, answer)
        };
        let bare = [u32::MAX, u32::MAX, 0];
        assert_eq!(ask(world, 0, 0, &bare), (0, Some(vec![1, 0])));
        assert_eq!(ask(world, 3, 0, &bare), (0, Some(vec![0, 0])));
        assert_eq!(ask(world, 0, 4, &bare), (crate::lattice::BAD_POSE, None));
        assert_eq!(
            ask(world, 0, 0, &[u32::MAX, u32::MAX]),
            (crate::state::BAD_TRACK_STAGING, None)
        );
        assert_eq!(
            ask(world + 100, 0, 0, &bare),
            (crate::volumes::UNKNOWN_VOLUMES_WORLD, None)
        );

        brr_layout_volumes_drop(world);
    }

    const REPEATED_JOINS: u32 = 40;

    struct Repeats(&'static str);

    impl Described for Repeats {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new(self.0), 1)
        }
    }

    impl LayoutPlugin for Repeats {
        fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
            Ok(())
        }

        fn unload(&mut self, _part: PartKey) {}

        fn bridge(&self) -> Option<&dyn Bridge> {
            Some(self)
        }
    }

    impl Bridge for Repeats {
        fn propose(
            &self,
            world: &WorldView<'_>,
            _near: Region,
            out: &mut Proposals,
            _probes: &mut Probes,
        ) {
            let Some(held) = world.held else {
                return;
            };
            for face in held.posed() {
                for other in 0..REPEATED_JOINS {
                    out.completions.push(Completion::at(
                        held.part,
                        face.origin,
                        Orientation::from(held.pose.turn),
                        [
                            (face.placement, face.connector),
                            (PlacementId(0), ConnectorId(other)),
                        ],
                        [0; 4],
                    ));
                }
            }
        }
    }

    #[test]
    fn counts_what_every_bridge_would_propose_once_without_allocating_per_call() {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(Repeats("repeats"))).unwrap();
        registry.add(Box::new(Repeats("repeats-too"))).unwrap();
        let mut state = State::from_plugins(Some(LayoutPlugins::new(registry.seal().unwrap())));
        let part = part_key(6, 0);
        assert_eq!(load_part(&mut state, part, &record(3)), 3);
        let near = Region {
            min: [-640; 3],
            max: [640; 3],
        };
        let pose = lattice_pose(40, -20, 3, 1);
        let proposed = state.propose_held(9, part, pose, near);
        assert_eq!(proposed, 3 * REPEATED_JOINS as i32);
        assert_eq!(state.count_held(9, part, pose, near), proposed);

        let (answers, bytes) = bytes_allocated_by(|| {
            let mut answers = [i32::MAX, i32::MIN];
            for _ in 0..50 {
                let one = state.count_held(9, part, pose, near);
                answers = [answers[0].min(one), answers[1].max(one)];
            }
            answers
        });
        assert_eq!((answers, bytes), ([proposed, proposed], 0));
    }

    #[cfg(feature = "track")]
    fn stage_text(state: &mut State, text: &str) -> usize {
        state.text(text.len());
        state.text[..text.len()].copy_from_slice(text.as_bytes());
        text.len()
    }

    #[cfg(feature = "track")]
    fn stage_connectors(state: &mut State, connectors: &[[i32; CONNECTOR_WORDS]]) -> usize {
        let words: Vec<u32> = connectors.iter().flatten().map(|&w| w as u32).collect();
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(&words);
        connectors.len()
    }

    #[cfg(feature = "track")]
    #[test]
    fn places_holds_and_snaps_through_staged_words_and_writes_each_candidate_in_its_word_layout() {
        let mut state =
            State::from_plugins(lug_engine::layout_plugins().ok().map(LayoutPlugins::new));
        let end = stage_text(&mut state, "track.end");
        let kind = state.kind(end);
        assert!(kind >= 0);
        let missing = stage_text(&mut state, "track.rail");
        assert_eq!(state.kind(missing), UNKNOWN_KIND);
        let track = stage_text(&mut state, "track");
        let lattice = state.lattice(track);
        assert!(lattice >= 0);
        let stud = 320;
        let laid = [kind, 0, 1, 0, 0, 0, 0, 0, 40 * stud, -40 * stud, 0, 0];
        let count = stage_connectors(&mut state, &[laid]);
        assert_eq!(state.place(3, count), LOADED);
        assert_eq!(state.place(3, count), PLACED);
        let held = [kind, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let count = stage_connectors(&mut state, &[held]);
        assert_eq!(state.hold(lattice as u32, count), LOADED);
        assert_eq!(state.hold(999, count), UNKNOWN_LATTICE);
        assert_eq!(state.hold(lattice as u32, count), LOADED);

        let aim = Aim {
            x: 0,
            z: 0,
            height: 0,
            heading: 0,
            anchor: 0,
            reach: 1e9,
            reach_behind: 1e9,
            rise: i32::MAX,
            target_placement: NO_TARGET,
            target: NO_TARGET,
        };
        assert_eq!(state.snap(&aim), 1);
        let words = &state.candidates[..CANDIDATE_WORDS];
        assert_eq!(&words[..4], [0, 3, 0, 1]);
        assert_eq!(&words[5..7], [1, 0]);
        assert_eq!(&words[7..], [0, 0, 0, 0, 40 * stud, -40 * stud, 0, 0]);

        assert_eq!(state.unplace(3), LOADED);
        assert_eq!(state.unplace(3), NOT_PLACED);
        assert_eq!(state.snap(&aim), 0);
        assert_eq!(state.release(), LOADED);
        assert_eq!(state.clear(), LOADED);
        assert_eq!(state.place(1, 2), BAD_ID);
    }

    #[cfg(feature = "track")]
    const STAGED_FRAMES: usize = 4096;

    #[cfg(feature = "track")]
    fn begin_on(kit: i32, clearance: i32, studless_tops: i32, words: usize) -> Begin {
        Begin {
            kit: kit as u32,
            clearance: clearance as u32,
            studless_tops: studless_tops as u32,
            start_heading: 0,
            final_heading: 0,
            start_owner: -1,
            goal_owner: -1,
            words,
            arc_left_ldu: f64::INFINITY,
        }
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_track_staging_counting_more_frames_or_runs_than_it_holds_without_reserving_and_keeps_beginning(
    ) {
        let mut state = State::new(None);
        let lengths = STAGED_FRAMES * HEADINGS;
        state.words(lengths);
        state.words[..lengths].fill(0);
        state.floats(KIT_HEADER_FLOATS.max(ENDS_FLOATS));
        let (status, bytes) =
            bytes_allocated_by(|| state.track_kit_new(STAGED_FRAMES, KIT_HEADER_FLOATS));
        assert_eq!(
            (status, bytes),
            (BAD_TRACK_STAGING, 0),
            "frames past the floats"
        );
        let kit = state.track_kit_new(0, KIT_HEADER_FLOATS);
        let clearance = state.clearance_new();
        let studless_tops = state.clearance_new();
        assert!(kit >= 0 && clearance >= 0 && studless_tops >= 0);
        for runs in [0x1000_0000, u32::MAX] {
            let staged = [NO_RUN, runs];
            state.words[..staged.len()].copy_from_slice(&staged);
            let (status, bytes) = bytes_allocated_by(|| {
                state.closure_begin(begin_on(kit, clearance, studless_tops, staged.len()))
            });
            assert_eq!((status, bytes), (BAD_TRACK_STAGING, 0), "{runs} runs");
        }
        let no_runs = [NO_RUN, 0];
        state.words[..no_runs.len()].copy_from_slice(&no_runs);
        assert!(state.closure_begin(begin_on(kit, clearance, studless_tops, no_runs.len())) >= 0);
    }

    #[cfg(feature = "track")]
    fn insertion_pose(words: &mut Vec<u32>, x: i64, heading: u32) {
        for coefficient in [x, 0, 0, 0, 0, 0, 0, 0] {
            let bits = coefficient.cast_unsigned();
            words.extend([(bits & 0xffff_ffff) as u32, (bits >> 32) as u32]);
        }
        words.push(heading);
    }

    #[cfg(feature = "track")]
    fn two_joined_straights(far_partner: u32) -> Vec<u32> {
        const UNKNOWN_FIT: [u32; 2] = [0, 0];
        let west = HEADINGS as u32 / 2;
        let mut words = vec![2];
        for (k, partners) in [[u32::MAX, 2], [1, far_partner]].into_iter().enumerate() {
            let near = 16 * k as i64;
            words.extend([0, 0, 0]);
            insertion_pose(&mut words, near, 0);
            words.push(2);
            insertion_pose(&mut words, near, west);
            words.push(partners[0]);
            words.extend(UNKNOWN_FIT);
            insertion_pose(&mut words, near + 16, 0);
            words.push(partners[1]);
            words.extend(UNKNOWN_FIT);
        }
        words
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_an_insertion_layout_joined_past_its_ends_and_measures_the_straight_through_a_prepared_run(
    ) {
        let mut state = State::new(None);
        let stage = |state: &mut State, words: &[u32]| {
            state.words(words.len());
            state.words[..words.len()].copy_from_slice(words);
            words.len()
        };
        let past = two_joined_straights(4);
        let length = stage(&mut state, &past);
        assert_eq!(
            state.track_insertions(INSERTIONS_PREPARE, 0, 0, length),
            BAD_TRACK_STAGING
        );
        assert_eq!(
            state.track_insertions(INSERTIONS_STRAIGHT, 0, 2, 0),
            BAD_TRACK_STAGING
        );
        let joined = two_joined_straights(u32::MAX);
        let length = stage(&mut state, &joined);
        assert_eq!(state.track_insertions(INSERTIONS_PREPARE, 0, 0, length), 0);
        assert_eq!(state.track_insertions(INSERTIONS_STRAIGHT, 1, 2, 0), 0);
        let studs = (f64::from(32_u32)).to_bits();
        assert_eq!(
            state.out,
            [4, 1, (studs & 0xffff_ffff) as u32, (studs >> 32) as u32]
        );
        assert_eq!(state.track_insertions(INSERTIONS_STRAIGHT, 1, 0, 0), 0);
        assert_eq!(state.out[1], 0);
    }

    #[cfg(feature = "track")]
    const MORE_THAN_STAGED: u32 = 1_000_000;
    #[cfg(feature = "rolling")]
    const STAGED_ENVELOPE_ITEMS: usize = 64;
    #[cfg(feature = "track")]
    const BODY_BOXES_WORD: usize = 5;

    #[cfg(feature = "rolling")]
    fn refused_without_reserving_per_item(what: &str, (status, bytes): (i32, usize)) {
        assert!(
            status == BAD_ENVELOPE_STAGING && bytes < MORE_THAN_STAGED as usize,
            "{what}: status {status} after allocating {bytes} bytes"
        );
    }

    #[cfg(feature = "rolling")]
    #[test]
    fn refuses_envelope_staging_counting_more_routes_segments_trains_or_boxes_than_it_holds_without_reserving_for_them(
    ) {
        let mut state = State::new(None);
        state.words(STAGED_ENVELOPE_ITEMS);
        state.floats(STAGED_ENVELOPE_ITEMS);
        let many = MORE_THAN_STAGED as usize;
        refused_without_reserving_per_item(
            "routes past the words",
            bytes_allocated_by(|| state.guideway_new(many, 0)),
        );
        state.words[ROUTE_WORDS - 1] = MORE_THAN_STAGED;
        refused_without_reserving_per_item(
            "segments past the floats",
            bytes_allocated_by(|| state.guideway_new(1, 0)),
        );
        state.words[..ROUTE_WORDS].fill(0);
        let guideway = state.guideway_new(0, 0);
        assert!(guideway >= 0);
        refused_without_reserving_per_item(
            "trains past the words",
            bytes_allocated_by(|| state.envelope_new(guideway as u32, many)),
        );
        state.words[BODY_BOXES_WORD] = MORE_THAN_STAGED;
        refused_without_reserving_per_item(
            "boxes past the floats",
            bytes_allocated_by(|| state.envelope_new(guideway as u32, 1)),
        );
        state.words[BODY_BOXES_WORD] = 0;
        assert!(state.envelope_new(guideway as u32, 0) >= 0);
    }

    #[cfg(feature = "track")]
    const PIECE_POSES_WORDS: usize = 2 * NETWORK_POSE_WORDS;

    #[cfg(feature = "track")]
    fn piece_staged_in(words: usize) -> Insert {
        Insert {
            owner: 0,
            piece: 0,
            instance: 0,
            frame: 0,
            y_plates: 0,
            words,
            x: 0,
            z: 0,
            rot: 0,
            owned: false,
        }
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_network_staging_counting_more_ends_than_it_holds_without_reserving_and_keeps_staging(
    ) {
        let mut state = State::new(None);
        let staged = PIECE_POSES_WORDS + 1;
        state.words(staged);
        for ends in [0x0100_0000, u32::MAX] {
            state.words[..PIECE_POSES_WORDS].fill(0);
            state.words[PIECE_POSES_WORDS] = ends;
            let (status, bytes) =
                bytes_allocated_by(|| state.network_insert(piece_staged_in(staged)));
            assert_eq!(
                (status, bytes),
                (BAD_NETWORK_STAGING, 0),
                "a piece counting {ends} ends"
            );
            state.words[0] = ends;
            let (status, bytes) = bytes_allocated_by(|| state.network_hold(1));
            assert_eq!(
                (status, bytes),
                (BAD_NETWORK_STAGING, 0),
                "a held part counting {ends} ends"
            );
        }
        state.words[..staged].fill(0);
        assert_eq!(state.network_insert(piece_staged_in(staged)), 0);
        assert_eq!(state.network_hold(1), 0);
    }

    #[cfg(feature = "track")]
    const KIT_FRAMES: usize = 1;
    #[cfg(feature = "track")]
    const SQUARE: [f64; 8] = [0.0, 0.0, 20.0, 0.0, 20.0, 20.0, 0.0, 20.0];

    #[cfg(feature = "track")]
    fn stage_kit(state: &mut State, first_outline: usize) -> usize {
        let lengths = KIT_FRAMES * HEADINGS;
        state.words(lengths);
        state.words[..lengths].fill(0);
        state.words[0] = first_outline as u32;
        let floats = KIT_HEADER_FLOATS + KIT_FRAMES * (FRAME_FLOATS + ENTRY_FLOATS) + first_outline;
        state.floats(floats);
        state.floats[..floats].fill(0.0);
        floats
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_a_staged_run_naming_a_frame_the_kit_lacks_and_keeps_beginning_runs_within_it() {
        let mut state = State::new(None);
        let floats = stage_kit(&mut state, 0);
        let kit = state.track_kit_new(KIT_FRAMES, floats);
        let clearance = state.clearance_new();
        let studless_tops = state.clearance_new();
        assert!(kit >= 0 && clearance >= 0 && studless_tops >= 0);
        let lacked = KIT_FRAMES as u32;
        let stagings: [(&str, Vec<u32>, bool); 3] = [
            ("the algebraic run", vec![1, lacked, 0], false),
            ("a run within the turns", vec![NO_RUN, 1, 1, lacked], false),
            ("runs within the kit", vec![1, 0, 1, 1, 0], true),
        ];
        state.floats(ENDS_FLOATS);
        for (named_by, staged, accepted) in stagings {
            state.words(staged.len());
            state.words[..staged.len()].copy_from_slice(&staged);
            let status = state.closure_begin(begin_on(kit, clearance, studless_tops, staged.len()));
            assert_eq!(
                (named_by, status >= 0, status.min(0)),
                (
                    named_by,
                    accepted,
                    if accepted { 0 } else { FRAME_NOT_IN_KIT }
                )
            );
        }
    }

    #[cfg(feature = "track")]
    const STRAIGHT_STUDS: f64 = 16.0;
    #[cfg(feature = "track")]
    const STRAIGHT_LDU: f64 = 320.0;
    #[cfg(feature = "track")]
    const STRAIGHT_OUTLINE: [f64; 8] = [
        0.0,
        -10.0,
        STRAIGHT_LDU,
        -10.0,
        STRAIGHT_LDU,
        10.0,
        0.0,
        10.0,
    ];
    #[cfg(feature = "track")]
    const STRAIGHT_BOX: [f64; 4] = [0.0, -10.0, STRAIGHT_LDU, 10.0];

    #[cfg(feature = "track")]
    fn straight_kit(state: &mut State) -> i32 {
        state.words(HEADINGS);
        state.words[..HEADINGS].fill(STRAIGHT_OUTLINE.len() as u32);
        let floats =
            KIT_HEADER_FLOATS + FRAME_FLOATS + HEADINGS * STRAIGHT_OUTLINE.len() + ENTRY_FLOATS;
        state.floats(floats);
        state.floats[..floats].fill(0.0);
        state.floats[0] = STRAIGHT_LDU;
        state.floats[1] = STRAIGHT_LDU;
        state.floats[2] = 1.0;
        state.floats[2 + COEFFICIENTS + 4] = 1.0;
        state.floats[KIT_HEADER_FLOATS] = STRAIGHT_STUDS;
        state.floats[KIT_HEADER_FLOATS + COEFFICIENTS + 1] = STRAIGHT_LDU;
        for heading in 0..HEADINGS {
            let at = KIT_HEADER_FLOATS + COEFFICIENTS + 2 + heading * 4;
            state.floats[at..at + 4].copy_from_slice(&STRAIGHT_BOX);
            let outline = KIT_HEADER_FLOATS + FRAME_FLOATS + heading * STRAIGHT_OUTLINE.len();
            state.floats[outline..outline + STRAIGHT_OUTLINE.len()]
                .copy_from_slice(&STRAIGHT_OUTLINE);
        }
        state.track_kit_new(1, floats)
    }

    #[cfg(feature = "track")]
    fn closed_straights(straights: f64, fewest_pieces: f64, arc_left_ldu: f64) -> (i32, u32) {
        let mut state = State::new(None);
        let kit = straight_kit(&mut state);
        let clearance = state.clearance_new();
        let studless_tops = state.clearance_new();
        assert!(kit >= 0 && clearance >= 0 && studless_tops >= 0);
        state.floats(ENDS_FLOATS);
        state.floats[..ENDS_FLOATS].fill(0.0);
        state.floats[2] = STRAIGHT_STUDS * straights;
        state.floats[2 + COEFFICIENTS] = fewest_pieces;
        let staged = [NO_RUN, 0];
        state.words(staged.len());
        state.words[..staged.len()].copy_from_slice(&staged);
        let job = state.closure_begin(Begin {
            arc_left_ldu,
            ..begin_on(kit, clearance, studless_tops, staged.len())
        });
        assert!(job >= 0);
        let status = state.closure_advance(job as u32, u32::MAX);
        (status, state.out[0])
    }

    #[cfg(feature = "track")]
    #[test]
    fn a_closure_begun_with_a_minimum_of_five_and_ten_pieces_of_budget_lays_ten_and_refuses_eleven()
    {
        let minimum = 5.0;
        let eight_pieces_of_arc = 8.0 * STRAIGHT_LDU;
        assert_eq!(
            closed_straights(10.0, minimum, eight_pieces_of_arc),
            (CLOSURE_EXACT, 10)
        );
        assert_eq!(
            closed_straights(11.0, minimum, eight_pieces_of_arc).0,
            CLOSURE_BLOCKED
        );
        assert_eq!(
            closed_straights(11.0, minimum, f64::INFINITY),
            (CLOSURE_EXACT, 11)
        );
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_a_clearance_outline_or_float_count_of_odd_length_and_keeps_the_outlines_it_had() {
        let mut state = State::new(None);
        let clearance = state.clearance_new() as u32;
        state.floats(SQUARE.len() + 1);
        state.floats[..SQUARE.len()].copy_from_slice(&SQUARE);
        state.words(1);
        let whole = SQUARE.len();
        for (length, floats) in [
            (whole - 1, whole - 1),
            (whole - 1, whole),
            (whole, whole + 1),
        ] {
            state.words[0] = length as u32;
            assert_eq!(
                (
                    state.clearance_add(clearance, 1, floats),
                    state.clearance_count(clearance)
                ),
                (ODD_OUTLINE, 0),
                "an outline of {length} floats in {floats}"
            );
        }
        state.words[0] = whole as u32;
        assert_eq!(state.clearance_add(clearance, 1, whole), 1);
    }

    #[cfg(feature = "track")]
    #[test]
    fn refuses_a_kit_staging_an_outline_of_odd_length_and_keeps_making_kits() {
        let mut state = State::new(None);
        let odd = stage_kit(&mut state, SQUARE.len() - 1);
        assert_eq!(state.track_kit_new(KIT_FRAMES, odd), ODD_OUTLINE);
        let even = stage_kit(&mut state, SQUARE.len());
        assert!(state.track_kit_new(KIT_FRAMES, even) >= 0);
    }
}
