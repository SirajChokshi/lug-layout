use crate::id::PluginId;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Descriptor {
    pub id: PluginId,
    pub format: u32,
    pub requires: &'static [PluginId],
}

impl Descriptor {
    pub const fn new(id: PluginId, format: u32) -> Descriptor {
        Descriptor {
            id,
            format,
            requires: &[],
        }
    }

    pub const fn requiring(self, requires: &'static [PluginId]) -> Descriptor {
        Descriptor { requires, ..self }
    }
}

pub trait Described {
    fn descriptor(&self) -> Descriptor;
}
