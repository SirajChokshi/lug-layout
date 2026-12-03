#![doc = include_str!("../README.md")]

mod profile;

pub use profile::{profile, seal, Profile, ProfileError};
