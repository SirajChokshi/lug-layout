use brick_layout::exact_pose::COEFFICIENTS;
use brick_layout::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};
use brick_layout::{
    joined_ends, LatticePose, LayoutPlugins, OpenEnd, PartKey, PluginLoadError, Pose, QuarterTurn,
};

pub const PROTOCOL: u32 = 2;
pub const HELD_END_WORDS: usize = COEFFICIENTS + 2;
pub const OPEN_END_WORDS: usize = HELD_END_WORDS + 1;
pub const LOADED: i32 = 0;
pub const UNKNOWN_PLUGIN: i32 = -1;
pub const FORMAT_MISMATCH: i32 = -2;
pub const REFUSED: i32 = -3;
pub const BAD_ID: i32 = -4;
pub const REGISTRY_BROKEN: i32 = -5;
pub const NO_SUCH_PLUGIN: i32 = -6;

pub struct State {
    plugins: Option<LayoutPlugins>,
    words: Vec<u32>,
    text: Vec<u8>,
    detail: u32,
    open_ends: Vec<OpenEnd>,
    held_ends: Vec<Pose>,
    moving: Vec<i32>,
    joined: Vec<u32>,
}

fn signed_word(word: u32) -> i32 {
    i32::from_ne_bytes(word.to_ne_bytes())
}

fn end_pose(words: &[u32]) -> Pose {
    let mut position = [0; COEFFICIENTS];
    for (coefficient, &word) in position.iter_mut().zip(words) {
        *coefficient = i64::from(signed_word(word)) * i64::from(STUD_SIXTEENTHS);
    }
    let heading = words.get(COEFFICIENTS).copied().map_or(0, signed_word);
    let plates = words.get(COEFFICIENTS + 1).copied().map_or(0, signed_word);
    Pose::new(
        position,
        i64::from(heading),
        i64::from(plates) * i64::from(PLATE_SIXTEENTHS),
    )
}

fn part_key(low: u32, high: u32) -> PartKey {
    PartKey(u64::from(high) << 32 | u64::from(low))
}

impl State {
    pub fn new(plugins: Option<LayoutPlugins>) -> Self {
        Self {
            plugins,
            words: Vec::new(),
            text: Vec::new(),
            detail: 0,
            open_ends: Vec::new(),
            held_ends: Vec::new(),
            moving: Vec::new(),
            joined: Vec::new(),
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
        self.plugins
            .as_ref()
            .map_or(REGISTRY_BROKEN, |plugins| plugins.len() as i32)
    }

    pub fn plugin_id(&mut self, index: u32) -> i32 {
        let Some(plugins) = &self.plugins else {
            return REGISTRY_BROKEN;
        };
        let Some(descriptor) = plugins.descriptor(index as usize) else {
            return NO_SUCH_PLUGIN;
        };
        let id = descriptor.id.as_str().as_bytes();
        self.text.clear();
        self.text.extend_from_slice(id);
        id.len() as i32
    }

    pub fn plugin_format(&self, index: u32) -> i32 {
        let Some(plugins) = &self.plugins else {
            return REGISTRY_BROKEN;
        };
        plugins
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
        let Some(plugins) = &mut self.plugins else {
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
        match plugins.load(id, format, part_key(part_low, part_high), words) {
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

    pub fn end_joins(
        &mut self,
        open_count: usize,
        held_count: usize,
        moving_count: usize,
        x_ldu: i32,
        z_ldu: i32,
        rise_plates: i32,
    ) -> i32 {
        let open_words = open_count.checked_mul(OPEN_END_WORDS);
        let held_words = held_count.checked_mul(HELD_END_WORDS);
        let total = open_words
            .zip(held_words)
            .and_then(|(open, held)| open.checked_add(held))
            .and_then(|staged| staged.checked_add(moving_count));
        let (Some(open_words), Some(held_words), Some(total)) = (open_words, held_words, total)
        else {
            return BAD_ID;
        };
        let Some(staged) = self.words.get(..total) else {
            return BAD_ID;
        };
        let (open, rest) = staged.split_at(open_words);
        let (held, moving) = rest.split_at(held_words);
        self.open_ends.clear();
        self.open_ends.extend(
            open.as_chunks::<OPEN_END_WORDS>()
                .0
                .iter()
                .map(|end| OpenEnd {
                    pose: end_pose(end),
                    owner: signed_word(end[HELD_END_WORDS]),
                }),
        );
        self.held_ends.clear();
        self.held_ends.extend(
            held.as_chunks::<HELD_END_WORDS>()
                .0
                .iter()
                .map(|end| end_pose(end)),
        );
        self.moving.clear();
        self.moving.extend(moving.iter().copied().map(signed_word));
        joined_ends(
            &self.open_ends,
            &self.held_ends,
            LatticePose::new(x_ldu, z_ldu, rise_plates, QuarterTurn::R0),
            &self.moving,
            &mut self.joined,
        );
        let count = self.joined.len();
        let Some(out) = self.words.get_mut(..count) else {
            return BAD_ID;
        };
        out.copy_from_slice(&self.joined);
        i32::try_from(count).unwrap_or(BAD_ID)
    }

    pub fn plugin_unload(&mut self, id_length: usize, part_low: u32, part_high: u32) -> i32 {
        let Some(plugins) = &mut self.plugins else {
            return REGISTRY_BROKEN;
        };
        let Some(id) = self
            .text
            .get(..id_length)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            return BAD_ID;
        };
        match plugins.unload(id, part_key(part_low, part_high)) {
            Ok(()) => LOADED,
            Err(_) => UNKNOWN_PLUGIN,
        }
    }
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
        State::new(Some(LayoutPlugins::new(registry.seal().unwrap())))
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

    fn words_of(values: &[i32]) -> Vec<u32> {
        values
            .iter()
            .map(|value| u32::from_ne_bytes(value.to_ne_bytes()))
            .collect()
    }

    #[test]
    fn joins_staged_held_ends_to_staged_open_ends_in_whole_studs_and_plates_and_writes_the_joined_indices_back(
    ) {
        let mut state = State::new(None);
        let staged = words_of(&[
            12, 0, 0, 0, 3, 0, 0, 0, 8, 2, 7, 5, 0, 0, 0, 0, 0, 0, 0, 8, 1, 4, 2, 0, 0, 0, 1, 0, 0,
            0, 0, 1, -5, 0, 0, 0, -2, 0, 0, 0, 0, 0, 4,
        ]);
        stage(&mut state, "", &staged);
        assert_eq!(state.end_joins(2, 2, 0, 200, 40, 1), 2);
        assert_eq!(&state.words[..2], &[0, 1]);
        stage(&mut state, "", &staged);
        assert_eq!(state.end_joins(2, 2, 1, 200, 40, 1), 1);
        assert_eq!(&state.words[..1], &[0]);
        stage(&mut state, "", &staged);
        assert_eq!(state.end_joins(2, 2, 0, 220, 40, 1), 0);
        assert_eq!(state.end_joins(3, 2, 0, 200, 40, 1), BAD_ID);
        assert_eq!(state.end_joins(usize::MAX, 1, 0, 0, 0, 0), BAD_ID);
    }

    #[test]
    fn seals_the_lug_layout_profile_for_the_layout_module() {
        assert!(lug_engine::layout_plugins().is_ok());
    }
}
