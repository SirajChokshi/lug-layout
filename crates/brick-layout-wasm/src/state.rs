use brick_layout::exact_pose::COEFFICIENTS;
use brick_layout::solid_contact::{
    Bounds, Matrix, Triangle, BOX_FLOATS, MATRIX_FLOATS, PROBE_RAY_FLOATS, TRIANGLE_FLOATS,
};
use brick_layout::{
    Candidate, Connector, ConnectorKind, HoldError, LatticeId, Layout, LayoutPlugins, PartKey,
    PartSolid, PlaceError, PlacementId, PluginLoadError, Pose, SnapQuery, SolidTable, StudSolid,
    CANDIDATES,
};

pub const PROTOCOL: u32 = 4;
pub const LOADED: i32 = 0;
pub const UNKNOWN_PLUGIN: i32 = -1;
pub const FORMAT_MISMATCH: i32 = -2;
pub const REFUSED: i32 = -3;
pub const BAD_ID: i32 = -4;
pub const REGISTRY_BROKEN: i32 = -5;
pub const NO_SUCH_PLUGIN: i32 = -6;
pub const UNKNOWN_KIND: i32 = -7;
pub const PLACED: i32 = -8;
pub const NOT_PLACED: i32 = -9;
pub const UNKNOWN_LATTICE: i32 = -10;
pub const NOT_LOADED: i32 = -20;
pub const CLEAR: i32 = 0;
pub const CROSSES: i32 = 1;
pub const NO_ANCHOR: i32 = -1;
pub const NO_TARGET: i32 = -1;
pub const CONNECTOR_WORDS: usize = 4 + COEFFICIENTS;
pub const CANDIDATE_WORDS: usize = 7 + COEFFICIENTS;

pub struct State {
    layout: Option<Layout>,
    words: Vec<u32>,
    text: Vec<u8>,
    floats: Vec<f64>,
    detail: u32,
    connectors: Vec<Connector>,
    candidates: Vec<i32>,
    solids: Option<SolidTable>,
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

fn part_key(low: u32, high: u32) -> PartKey {
    PartKey(u64::from(high) << 32 | u64::from(low))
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

impl State {
    pub fn new(layout: Option<Layout>) -> Self {
        Self {
            layout,
            words: Vec::new(),
            text: Vec::new(),
            floats: Vec::new(),
            detail: 0,
            connectors: Vec::new(),
            candidates: vec![0; CANDIDATES * CANDIDATE_WORDS],
            solids: None,
        }
    }

    pub fn from_plugins(plugins: Option<LayoutPlugins>) -> Self {
        Self::new(plugins.and_then(|plugins| Layout::new(plugins).ok()))
    }

    pub fn floats(&mut self, length: usize) -> usize {
        if self.floats.len() < length {
            self.floats.resize(length, 0.0);
        }
        self.floats.as_mut_ptr() as usize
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
        self.solids = Some(SolidTable::new(rays, solids));
        LOADED
    }

    pub fn part_solid(
        &mut self,
        part: u32,
        triangles: usize,
        body_triangles: usize,
        studs: usize,
    ) -> i32 {
        let Some(table) = &mut self.solids else {
            return NOT_LOADED;
        };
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
        let Some(table) = &mut self.solids else {
            return NOT_LOADED;
        };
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

    pub fn words(&mut self, length: usize) -> usize {
        if self.words.len() < length {
            self.words.resize(length, 0);
        }
        self.words.as_mut_ptr() as usize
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

    pub fn plugin_load(
        &mut self,
        id_length: usize,
        part_low: u32,
        part_high: u32,
        words: usize,
        format: u32,
    ) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let Some(id) = self
            .text
            .get(..id_length)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            return BAD_ID;
        };
        let Some(words) = self.words.get(..words) else {
            return BAD_ID;
        };
        match layout
            .plugins_mut()
            .load(id, format, part_key(part_low, part_high), words)
        {
            Ok(()) => LOADED,
            Err(PluginLoadError::Unknown) => UNKNOWN_PLUGIN,
            Err(PluginLoadError::Format { speaks }) => {
                self.detail = speaks;
                FORMAT_MISMATCH
            }
            Err(PluginLoadError::Refused(refusal)) => {
                self.detail = refusal.0;
                REFUSED
            }
        }
    }

    pub fn plugin_unload(&mut self, id_length: usize, part_low: u32, part_high: u32) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let Some(id) = self
            .text
            .get(..id_length)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            return BAD_ID;
        };
        match layout
            .plugins_mut()
            .unload(id, part_key(part_low, part_high))
        {
            Ok(()) => LOADED,
            Err(_) => UNKNOWN_PLUGIN,
        }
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

    pub fn snap(&mut self, aim: &Aim) -> i32 {
        let Some(layout) = &mut self.layout else {
            return REGISTRY_BROKEN;
        };
        let mut position = [0; COEFFICIENTS];
        position[0] = i64::from(aim.x);
        position[COEFFICIENTS / 2] = i64::from(aim.z);
        let query = SnapQuery {
            cursor: Pose::new(position, i64::from(aim.heading), i64::from(aim.height)),
            anchor: usize::try_from(aim.anchor).ok(),
            reach: aim.reach,
            reach_behind: aim.reach_behind,
            rise: i64::from(aim.rise),
            target: u32::try_from(aim.target_placement)
                .ok()
                .zip(u32::try_from(aim.target).ok())
                .map(|(placement, target)| (PlacementId(placement), target)),
        };
        let mut written = 0;
        for candidate in layout.snap(&query) {
            let at = written * CANDIDATE_WORDS;
            if write_candidate(candidate, &mut self.candidates[at..at + CANDIDATE_WORDS]).is_some()
            {
                written += 1;
            }
        }
        written as i32
    }

    pub fn candidates(&mut self) -> usize {
        self.candidates.as_mut_ptr() as usize
    }

    fn staged_text(&self, length: usize) -> Option<&str> {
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
mod tests {
    use super::*;
    use brick_layout::{LayoutPlugin, PluginRefusal};
    use brick_plugin::{Described, Descriptor, PluginId, Registry};

    struct Keeps(Vec<(u64, Vec<u32>)>);

    impl Described for Keeps {
        fn descriptor(&self) -> Descriptor {
            Descriptor::new(PluginId::new("keeps"), 2)
        }
    }

    impl LayoutPlugin for Keeps {
        fn load(&mut self, part: PartKey, words: &[u32]) -> Result<(), PluginRefusal> {
            if words.first() == Some(&0) {
                return Err(PluginRefusal(11));
            }
            self.0.push((part.0, words.to_vec()));
            Ok(())
        }

        fn unload(&mut self, part: PartKey) {
            self.0.retain(|(kept, _)| *kept != part.0);
        }
    }

    fn keeping() -> State {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(Keeps(Vec::new()))).unwrap();
        State::from_plugins(Some(LayoutPlugins::new(registry.seal().unwrap())))
    }

    fn stage(state: &mut State, id: &str, words: &[u32]) {
        state.text(id.len());
        state.text[..id.len()].copy_from_slice(id.as_bytes());
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(words);
    }

    #[test]
    fn routes_staged_words_to_the_named_plugin_with_the_part_key_split_in_two_halves() {
        let mut state = keeping();
        assert_eq!(state.plugins(), 1);
        assert_eq!(state.plugin_id(0), 5);
        assert_eq!(&state.text[..5], b"keeps");
        assert_eq!(state.plugin_format(0), 2);
        assert_eq!(state.plugin_id(1), NO_SUCH_PLUGIN);
        stage(&mut state, "keeps", &[4, 5, 6]);
        assert_eq!(state.plugin_load(5, 7, 1, 3, 2), LOADED);
        stage(&mut state, "keeps", &[0]);
        assert_eq!(state.plugin_load(5, 8, 0, 1, 2), REFUSED);
        assert_eq!(state.detail(), 11);
        assert_eq!(state.plugin_load(5, 8, 0, 1, 3), FORMAT_MISMATCH);
        assert_eq!(state.detail(), 2);
        stage(&mut state, "other", &[1]);
        assert_eq!(state.plugin_load(5, 8, 0, 1, 2), UNKNOWN_PLUGIN);
        assert_eq!(state.plugin_load(9, 8, 0, 1, 2), BAD_ID);
        assert_eq!(part_key(7, 1), PartKey((1 << 32) | 7));
    }

    #[test]
    fn answers_every_plugin_call_with_registry_broken_when_the_profile_did_not_seal() {
        let mut state = State::new(None);
        assert_eq!(state.plugins(), REGISTRY_BROKEN);
        assert_eq!(state.plugin_id(0), REGISTRY_BROKEN);
        stage(&mut state, "keeps", &[1]);
        assert_eq!(state.plugin_load(5, 0, 0, 1, 2), REGISTRY_BROKEN);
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
        stage(&mut state, "", &[]);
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
        stage(&mut state, "", &[]);
        assert_eq!(state.solids_reset(1), BAD_ID);
    }

    #[test]
    fn seals_the_lug_layout_profile_for_the_layout_module() {
        assert!(lug_engine::layout_plugins().is_ok());
    }

    fn stage_text(state: &mut State, text: &str) -> usize {
        state.text(text.len());
        state.text[..text.len()].copy_from_slice(text.as_bytes());
        text.len()
    }

    fn stage_connectors(state: &mut State, connectors: &[[i32; CONNECTOR_WORDS]]) -> usize {
        let words: Vec<u32> = connectors.iter().flatten().map(|&w| w as u32).collect();
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(&words);
        connectors.len()
    }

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
}
