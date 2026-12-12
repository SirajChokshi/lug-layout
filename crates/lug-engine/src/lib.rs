#![doc = include_str!("../README.md")]

mod layout;
mod profile;

#[cfg(feature = "roads")]
pub use brick_roads as roads;
#[cfg(feature = "rolling")]
pub use brick_rolling as rolling;
#[cfg(feature = "track")]
pub use brick_track as track;
pub use layout::layout_plugins;
pub use profile::{profile, seal, Profile, ProfileError};
