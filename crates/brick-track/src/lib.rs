#![doc = include_str!("../README.md")]

pub mod clear_closure;
pub mod clearance;
pub mod kit;
pub mod polygon;

#[cfg(feature = "layout")]
mod layout;

pub use clear_closure::{Algebraic, ClearClosure, ClosureEnds, Outcome, Step, SupportQuery};
pub use clearance::{Clearance, ClearanceError, Placed, NO_OBSTACLE, RUN_CROSSING};
pub use kit::{Frame, KitFrames, HEADINGS};

#[cfg(feature = "layout")]
pub use layout::{TrackLayout, DESCRIPTOR, END};
