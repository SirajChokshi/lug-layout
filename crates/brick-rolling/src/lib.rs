#![doc = include_str!("../README.md")]

pub mod edges;
pub mod element;
pub mod envelope;
pub mod gear;
pub mod guideway;
pub mod motion;
pub mod motion_plugin;
pub mod path;
pub mod play_clearance;
pub mod play_obstacles;
pub mod real;
pub mod riding;
pub mod routes;
pub mod section;
pub mod sweep;

pub use brick_math::exact::ExactRational;
pub use brick_solid::coaxial::BandStep;
pub use element::{Element, ElementError};
pub use envelope::{
    Check, Envelope, Outline, Passing, PassingGroup, Progress, Train, Verdict, Witness,
};
pub use guideway::{reachable, runs_from, GuideEdge, Guideway, Run};
pub use path::{Ahead, Path};
pub use real::{Point, Real};
pub use riding::{
    riding_trains, AuthoredVehicle, Contact, Coupler, CouplerFace, EdgeRail, Link, Matrix,
    ModelFrame, RailBandSpan, RidingReport, RidingTrain, RollingRow, Spot, Wheel, WheelBand,
    WheelProfile, WheelSource,
};
pub use routes::{Follow, Motion, RouteKind, Router, TrackGraph, TrainRoute};
pub use section::{Bogie, Guide, LocalBox, Rigid, Section, SectionError};
pub use sweep::{Effort, Outcome, RailBand, RangeCheck, Sweep, Swept, Window, WorldBox};
