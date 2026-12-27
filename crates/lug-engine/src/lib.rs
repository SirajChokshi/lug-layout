#![doc = include_str!("../README.md")]

mod facts;
#[cfg(feature = "layout")]
mod layout;
mod profile;
#[cfg(feature = "rolling")]
mod rolling_plugins;

#[cfg(feature = "roads")]
pub use brick_roads as roads;
#[cfg(feature = "rolling")]
pub use brick_rolling as rolling;
#[cfg(any(feature = "track", feature = "track-facts"))]
pub use brick_track as track;
pub use facts::part_facts;
#[cfg(feature = "layout")]
pub use layout::layout_plugins;
pub use profile::{profile, seal, Profile, ProfileError};
#[cfg(feature = "rolling")]
pub use rolling_plugins::motion_plugins;
