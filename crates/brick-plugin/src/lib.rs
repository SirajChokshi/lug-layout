#![doc = include_str!("../README.md")]

mod descriptor;
mod id;
mod registry;

pub use descriptor::{Described, Descriptor};
pub use id::{is_kebab, PluginId, MAX_ID_BYTES};
pub use registry::{Refusal, Registry, RegistryError, Sealed};
