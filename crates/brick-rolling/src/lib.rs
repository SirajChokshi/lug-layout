#![doc = include_str!("../README.md")]

pub mod edges;
pub mod element;
pub mod envelope;
pub mod guideway;
pub mod path;
pub mod real;
pub mod section;
pub mod sweep;

pub use element::{Element, ElementError};
pub use envelope::{Check, Envelope, Outline, Progress, Train, Verdict, Witness};
pub use guideway::{reachable, runs_from, GuideEdge, Guideway, Run};
pub use path::{Ahead, Path};
pub use real::{Point, Real};
pub use section::{Bogie, Guide, LocalBox, Rigid, Section, SectionError};
pub use sweep::{Outcome, RailBand, RangeCheck, Sweep, Window, WorldBox};
