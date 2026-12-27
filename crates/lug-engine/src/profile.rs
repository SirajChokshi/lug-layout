use std::fmt;

use brick_plugin::{Described, Descriptor, PluginId, Registry, RegistryError, Sealed};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Profile {
    plugins: Vec<Descriptor>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProfileError {
    Registry(RegistryError),
    Unlisted(PluginId),
    Mismatch {
        listed: Descriptor,
        registered: Descriptor,
    },
}

impl fmt::Display for ProfileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ProfileError::Registry(error) => error.fmt(f),
            ProfileError::Unlisted(id) => write!(f, "plugin {id} isn't in the profile"),
            ProfileError::Mismatch { listed, registered } => write!(
                f,
                "plugin {} registers format {} requiring {:?}, but the profile lists format {} requiring {:?}",
                listed.id, registered.format, registered.requires, listed.format, listed.requires
            ),
        }
    }
}

impl std::error::Error for ProfileError {}

impl From<RegistryError> for ProfileError {
    fn from(error: RegistryError) -> Self {
        ProfileError::Registry(error)
    }
}

impl Profile {
    pub fn new(mut plugins: Vec<Descriptor>) -> Result<Profile, ProfileError> {
        plugins.sort_by_key(|descriptor| descriptor.id);
        if let Some(pair) = plugins.windows(2).find(|pair| pair[0].id == pair[1].id) {
            return Err(RegistryError::Duplicate(pair[0].id).into());
        }
        for descriptor in &plugins {
            if let Some(&requires) = descriptor.requires.iter().find(|required| {
                plugins
                    .binary_search_by_key(*required, |listed| listed.id)
                    .is_err()
            }) {
                return Err(RegistryError::Missing {
                    plugin: descriptor.id,
                    requires,
                }
                .into());
            }
        }
        Ok(Profile { plugins })
    }

    pub fn plugins(&self) -> &[Descriptor] {
        &self.plugins
    }

    fn listed(&self, id: PluginId) -> Option<&Descriptor> {
        self.plugins
            .binary_search_by_key(&id, |listed| listed.id)
            .ok()
            .map(|at| &self.plugins[at])
    }
}

pub fn profile() -> Result<Profile, ProfileError> {
    Profile::new(vec![
        #[cfg(feature = "pins")]
        brick_pins::DESCRIPTOR,
        #[cfg(feature = "roads")]
        brick_roads::DESCRIPTOR,
        #[cfg(feature = "signals")]
        brick_signals::DESCRIPTOR,
        #[cfg(any(feature = "track", feature = "track-facts"))]
        brick_track::DESCRIPTOR,
    ])
}

pub fn seal<T: ?Sized + Described>(
    profile: &Profile,
    extensions: Vec<Box<T>>,
) -> Result<Sealed<T>, ProfileError> {
    let mut registry = Registry::new();
    for extension in extensions {
        let registered = extension.descriptor();
        let listed = profile
            .listed(registered.id)
            .ok_or(ProfileError::Unlisted(registered.id))?;
        if *listed != registered {
            return Err(ProfileError::Mismatch {
                listed: *listed,
                registered,
            });
        }
        registry.add(extension)?;
    }
    Ok(registry.seal()?)
}
