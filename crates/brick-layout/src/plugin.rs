use brick_plugin::{Described, Descriptor, Refusal, Sealed};

use crate::bridge::Bridge;
use crate::ids::PartKey;
use crate::mating::{MatingRule, PoseLattice};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PluginRefusal(pub u32);

pub trait LayoutPlugin: Described {
    fn load(&mut self, part: PartKey, words: &[u32]) -> Result<(), PluginRefusal>;
    fn unload(&mut self, part: PartKey);

    fn bridge(&self) -> Option<&dyn Bridge> {
        None
    }

    fn mating_rule(&self) -> Option<&dyn MatingRule> {
        None
    }

    fn pose_lattice(&self) -> Option<&dyn PoseLattice> {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginLoadError {
    Unknown,
    Format { speaks: u32 },
    Refused(PluginRefusal),
}

impl From<Refusal> for PluginLoadError {
    fn from(refusal: Refusal) -> Self {
        match refusal {
            Refusal::Unknown { .. } => PluginLoadError::Unknown,
            Refusal::Format { expected, .. } => PluginLoadError::Format { speaks: expected },
        }
    }
}

pub struct LayoutPlugins(Sealed<dyn LayoutPlugin>);

impl LayoutPlugins {
    pub fn new(sealed: Sealed<dyn LayoutPlugin>) -> Self {
        Self(sealed)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn descriptor(&self, index: usize) -> Option<Descriptor> {
        self.0.descriptors().nth(index)
    }

    pub fn iter(&self) -> impl Iterator<Item = (Descriptor, &dyn LayoutPlugin)> + '_ {
        self.0.descriptors().zip(self.0.iter())
    }

    pub fn named(&self, id: &str) -> Option<&dyn LayoutPlugin> {
        self.0.named(id)
    }

    pub fn admits(&self, id: &str, format: u32) -> Result<(), PluginLoadError> {
        self.0.admit(id, format)?;
        Ok(())
    }

    pub fn load(
        &mut self,
        id: &str,
        format: u32,
        part: PartKey,
        words: &[u32],
    ) -> Result<(), PluginLoadError> {
        self.0
            .admit_mut(id, format)?
            .load(part, words)
            .map_err(PluginLoadError::Refused)
    }

    pub fn unload(&mut self, id: &str, part: PartKey) -> Result<(), PluginLoadError> {
        self.0
            .named_mut(id)
            .ok_or(PluginLoadError::Unknown)?
            .unload(part);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_plugin::{PluginId, Registry};
    use std::cell::RefCell;
    use std::rc::Rc;

    type Log = Rc<RefCell<Vec<(&'static str, u64, Vec<u32>)>>>;

    struct Recording {
        descriptor: Descriptor,
        log: Log,
    }

    impl Described for Recording {
        fn descriptor(&self) -> Descriptor {
            self.descriptor
        }
    }

    impl LayoutPlugin for Recording {
        fn load(&mut self, part: PartKey, words: &[u32]) -> Result<(), PluginRefusal> {
            if words.is_empty() {
                return Err(PluginRefusal(7));
            }
            self.log
                .borrow_mut()
                .push((self.descriptor.id.as_str(), part.0, words.to_vec()));
            Ok(())
        }

        fn unload(&mut self, part: PartKey) {
            self.log
                .borrow_mut()
                .push((self.descriptor.id.as_str(), part.0, Vec::new()));
        }
    }

    fn plugins(log: &Log) -> LayoutPlugins {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        for (id, format) in [("roads", 1), ("pins", 3)] {
            let descriptor = Descriptor::new(PluginId::new(id), format);
            registry
                .add(Box::new(Recording {
                    descriptor,
                    log: Rc::clone(log),
                }))
                .unwrap();
        }
        LayoutPlugins::new(registry.seal().unwrap())
    }

    #[test]
    fn hands_a_part_s_words_only_to_the_plugin_named_in_the_format_it_reads() {
        let log = Log::default();
        let mut plugins = plugins(&log);
        assert_eq!(plugins.load("pins", 3, PartKey(9), &[1, 2]), Ok(()));
        assert_eq!(
            plugins.load("pins", 2, PartKey(9), &[1]),
            Err(PluginLoadError::Format { speaks: 3 })
        );
        assert_eq!(
            plugins.load("tracks", 1, PartKey(9), &[1]),
            Err(PluginLoadError::Unknown)
        );
        assert_eq!(
            plugins.load("roads", 1, PartKey(4), &[]),
            Err(PluginLoadError::Refused(PluginRefusal(7)))
        );
        assert_eq!(plugins.unload("pins", PartKey(9)), Ok(()));
        assert_eq!(
            plugins.unload("tracks", PartKey(9)),
            Err(PluginLoadError::Unknown)
        );
        assert_eq!(
            *log.borrow(),
            [("pins", 9, vec![1, 2]), ("pins", 9, Vec::new())]
        );
    }
}
