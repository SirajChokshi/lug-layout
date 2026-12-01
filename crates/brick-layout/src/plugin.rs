use crate::ids::PartKey;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PluginRefusal(pub u32);

pub trait LayoutPlugin {
    fn id(&self) -> &'static str;
    fn format(&self) -> u32;
    fn load(&mut self, part: PartKey, words: &[u32]) -> Result<(), PluginRefusal>;
    fn unload(&mut self, part: PartKey);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginLoadError {
    Unknown,
    Format { speaks: u32 },
    Refused(PluginRefusal),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DuplicatePlugin(pub &'static str);

pub struct LayoutPlugins {
    plugins: Vec<Box<dyn LayoutPlugin>>,
}

impl LayoutPlugins {
    pub fn new(mut plugins: Vec<Box<dyn LayoutPlugin>>) -> Result<Self, DuplicatePlugin> {
        plugins.sort_by_key(|plugin| plugin.id());
        if let Some(pair) = plugins.windows(2).find(|pair| pair[0].id() == pair[1].id()) {
            return Err(DuplicatePlugin(pair[0].id()));
        }
        Ok(Self { plugins })
    }

    pub fn len(&self) -> usize {
        self.plugins.len()
    }

    pub fn is_empty(&self) -> bool {
        self.plugins.is_empty()
    }

    pub fn get(&self, index: usize) -> Option<&dyn LayoutPlugin> {
        self.plugins.get(index).map(AsRef::as_ref)
    }

    pub fn load(
        &mut self,
        id: &str,
        format: u32,
        part: PartKey,
        words: &[u32],
    ) -> Result<(), PluginLoadError> {
        let plugin = self.find(id).ok_or(PluginLoadError::Unknown)?;
        if plugin.format() != format {
            return Err(PluginLoadError::Format {
                speaks: plugin.format(),
            });
        }
        plugin.load(part, words).map_err(PluginLoadError::Refused)
    }

    pub fn unload(&mut self, id: &str, part: PartKey) -> Result<(), PluginLoadError> {
        self.find(id).ok_or(PluginLoadError::Unknown)?.unload(part);
        Ok(())
    }

    fn find(&mut self, id: &str) -> Option<&mut Box<dyn LayoutPlugin>> {
        let at = self
            .plugins
            .binary_search_by(|plugin| plugin.id().cmp(id))
            .ok()?;
        self.plugins.get_mut(at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    type Log = Rc<RefCell<Vec<(&'static str, u64, Vec<u32>)>>>;

    struct Recording {
        id: &'static str,
        format: u32,
        log: Log,
    }

    impl LayoutPlugin for Recording {
        fn id(&self) -> &'static str {
            self.id
        }

        fn format(&self) -> u32 {
            self.format
        }

        fn load(&mut self, part: PartKey, words: &[u32]) -> Result<(), PluginRefusal> {
            if words.is_empty() {
                return Err(PluginRefusal(7));
            }
            self.log
                .borrow_mut()
                .push((self.id, part.0, words.to_vec()));
            Ok(())
        }

        fn unload(&mut self, part: PartKey) {
            self.log.borrow_mut().push((self.id, part.0, Vec::new()));
        }
    }

    fn recording(id: &'static str, format: u32, log: &Log) -> Box<dyn LayoutPlugin> {
        Box::new(Recording {
            id,
            format,
            log: Rc::clone(log),
        })
    }

    #[test]
    fn lists_plugins_by_id_whatever_order_they_were_registered_in() {
        let log = Log::default();
        let plugins = LayoutPlugins::new(vec![
            recording("pins", 1, &log),
            recording("bridges", 1, &log),
            recording("roads", 2, &log),
        ])
        .unwrap();
        let ids: Vec<&str> = (0..plugins.len())
            .filter_map(|at| plugins.get(at))
            .map(|plugin| plugin.id())
            .collect();
        assert_eq!(ids, ["bridges", "pins", "roads"]);
    }

    #[test]
    fn refuses_two_plugins_with_one_id() {
        let log = Log::default();
        let twice =
            LayoutPlugins::new(vec![recording("pins", 1, &log), recording("pins", 2, &log)]);
        assert_eq!(twice.err(), Some(DuplicatePlugin("pins")));
    }

    #[test]
    fn hands_a_part_s_words_only_to_the_plugin_named_in_the_format_it_speaks() {
        let log = Log::default();
        let mut plugins = LayoutPlugins::new(vec![
            recording("pins", 3, &log),
            recording("roads", 1, &log),
        ])
        .unwrap();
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
            *log.borrow(),
            [("pins", 9, vec![1, 2]), ("pins", 9, Vec::new())]
        );
    }
}
