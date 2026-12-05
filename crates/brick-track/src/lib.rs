#![doc = include_str!("../README.md")]

#[cfg(feature = "layout")]
mod layout;

#[cfg(feature = "layout")]
pub use layout::{TrackLayout, DESCRIPTOR, END};
