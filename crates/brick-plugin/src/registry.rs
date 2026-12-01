use std::fmt;

use crate::descriptor::{Described, Descriptor};
use crate::id::PluginId;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegistryError {
    Duplicate(PluginId),
    Missing {
        plugin: PluginId,
        requires: PluginId,
    },
}

impl fmt::Display for RegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RegistryError::Duplicate(id) => write!(f, "plugin {id} is registered twice"),
            RegistryError::Missing { plugin, requires } => {
                write!(
                    f,
                    "plugin {plugin} requires {requires}, which isn't registered"
                )
            }
        }
    }
}

impl std::error::Error for RegistryError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Unknown {
        id: String,
    },
    Format {
        id: PluginId,
        expected: u32,
        found: u32,
    },
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refusal::Unknown { id } => write!(f, "no registered plugin is named {id}"),
            Refusal::Format {
                id,
                expected,
                found,
            } => write!(f, "plugin {id} reads format {expected}, not {found}"),
        }
    }
}

impl std::error::Error for Refusal {}

pub struct Registry<T: ?Sized> {
    entries: Vec<(Descriptor, Box<T>)>,
}

impl<T: ?Sized> Default for Registry<T> {
    fn default() -> Self {
        Registry {
            entries: Vec::new(),
        }
    }
}

impl<T: ?Sized + Described> Registry<T> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, entry: Box<T>) -> Result<(), RegistryError> {
        let descriptor = entry.descriptor();
        if self
            .entries
            .iter()
            .any(|(held, _)| held.id == descriptor.id)
        {
            return Err(RegistryError::Duplicate(descriptor.id));
        }
        self.entries.push((descriptor, entry));
        Ok(())
    }

    pub fn seal(mut self) -> Result<Sealed<T>, RegistryError> {
        self.entries.sort_by_key(|(descriptor, _)| descriptor.id);
        let ids: Vec<PluginId> = self.entries.iter().map(|(held, _)| held.id).collect();
        for (descriptor, _) in &self.entries {
            if let Some(&requires) = descriptor
                .requires
                .iter()
                .find(|required| ids.binary_search(required).is_err())
            {
                return Err(RegistryError::Missing {
                    plugin: descriptor.id,
                    requires,
                });
            }
        }
        Ok(Sealed {
            entries: self.entries,
        })
    }
}

pub struct Sealed<T: ?Sized> {
    entries: Vec<(Descriptor, Box<T>)>,
}

impl<T: ?Sized> Sealed<T> {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn descriptors(&self) -> impl Iterator<Item = Descriptor> + '_ {
        self.entries.iter().map(|(descriptor, _)| *descriptor)
    }

    pub fn iter(&self) -> impl Iterator<Item = &T> + '_ {
        self.entries.iter().map(|(_, entry)| entry.as_ref())
    }

    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut T> + '_ {
        self.entries.iter_mut().map(|(_, entry)| entry.as_mut())
    }

    pub fn get(&self, id: PluginId) -> Option<&T> {
        self.named(id.as_str())
    }

    pub fn get_mut(&mut self, id: PluginId) -> Option<&mut T> {
        self.named_mut(id.as_str())
    }

    pub fn named(&self, id: &str) -> Option<&T> {
        let at = self.position(id)?;
        Some(self.entries[at].1.as_ref())
    }

    pub fn named_mut(&mut self, id: &str) -> Option<&mut T> {
        let at = self.position(id)?;
        Some(self.entries[at].1.as_mut())
    }

    pub fn admit(&self, id: &str, format: u32) -> Result<&T, Refusal> {
        let at = self.admitted(id, format)?;
        Ok(self.entries[at].1.as_ref())
    }

    pub fn admit_mut(&mut self, id: &str, format: u32) -> Result<&mut T, Refusal> {
        let at = self.admitted(id, format)?;
        Ok(self.entries[at].1.as_mut())
    }

    fn admitted(&self, id: &str, format: u32) -> Result<usize, Refusal> {
        let at = self
            .position(id)
            .ok_or_else(|| Refusal::Unknown { id: id.to_string() })?;
        let descriptor = &self.entries[at].0;
        if descriptor.format == format {
            Ok(at)
        } else {
            Err(Refusal::Format {
                id: descriptor.id,
                expected: descriptor.format,
                found: format,
            })
        }
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.entries
            .binary_search_by(|(descriptor, _)| descriptor.id.as_str().cmp(id))
            .ok()
    }
}
