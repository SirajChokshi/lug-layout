#![doc = include_str!("../README.md")]

pub mod beside;
pub mod body;
pub mod branch_end;
pub mod branch_side;
pub mod clear_closure;
pub mod clearance;
#[cfg(feature = "facts")]
mod closed_sides;
#[cfg(feature = "layout")]
pub mod covered_studs;
pub mod descent;
pub mod drawn_join;
pub mod held_models;
pub mod insertion;
pub mod join_targets;
#[cfg(feature = "joints")]
pub mod joint_replies;
pub mod kit;
pub mod ladder;
pub mod laid;
pub mod miss;
#[cfg(feature = "layout")]
pub mod model_ends;
#[cfg(feature = "layout")]
pub mod network;
pub mod outer_loop;
#[cfg(feature = "joints")]
mod piece_outline;
mod pieces_left;
#[cfg(feature = "facts")]
pub mod pier_course;
pub mod plan_room;
pub mod plan_track;
pub mod polygon;
#[cfg(feature = "joints")]
pub mod rail_joints;
pub mod rails;
pub mod ramp_rest;
pub mod run_frame;
pub mod seams;
#[cfg(feature = "layout")]
pub mod seat;
pub mod stroke;
pub mod stroke_lines;
pub mod studded_top;
#[cfg(feature = "joints")]
pub mod subplacements;
pub mod swap;
pub mod table_drag;
pub mod wide;

#[cfg(feature = "layout")]
mod layout;

pub use beside::{
    beside_sites, BesideCandidate, BesideEnd, BesidePiece, BesideRole, BesideRoute, BesideSite,
};
pub use body::Body;
pub use branch_end::{branch_end, BranchAim, BranchEnd};
pub use clear_closure::{
    Algebraic, ClearClosure, ClearQuery, ClosureEnds, Outcome, Step, SupportQuery,
};
pub use clearance::{Clearance, ClearanceError, ClearanceTail, Placed, NO_OBSTACLE, RUN_CROSSING};
pub use descent::{
    descent_count, plan_descent, DescentCandidate, DescentError, DescentPlan, DescentStart,
    DESCENT_CANDIDATES, DESCENT_LEFT, DESCENT_RIGHT, DESCENT_STRAIGHT,
};
pub use insertion::{
    ArrangedPiece, Arrangement, InsertionEnd, InsertionPlacement, Insertions, ModelEnd, RailFit,
    StraightThrough, TrackInsertion,
};
pub use kit::{Entry, Frame, KitFrames, Placement, HEADINGS};
pub use ladder::{yard_ladder, LaidPiece, PieceMove, Turnout};
pub use laid::{LaidTrack, Route, RouteError, Segment, TrackPose};
pub use miss::{end_fit, end_gap, fit_miss, EndAt, EndFit, EndGap, FitMiss, ModelAt};
#[cfg(feature = "layout")]
pub use network::{
    EndPose, EndRef, HeldEnd, HeldTrack, Mate, Member, MissSource, NetworkError, NetworkProbes,
    PieceEnd, SeamEnd, TrackNetwork, Window, NO_INSTANCE, WORLD_FRAME,
};
pub use outer_loop::{
    LaidTrackPiece, OuterChoice, OuterLoop, OuterLoopKit, OuterLoops, OuterRefusal,
};
pub use rails::{rail_meeting, rail_meetings, EndRail, RailMeeting, UNMEASURED};
pub use ramp_rest::{ramp_rests_on, RampRest};
pub use seams::{frame_clear, run_clear, SeamFrame, SeamKit, SeamLine, SeamScene};
#[cfg(feature = "layout")]
pub use seat::{ModelSeats, RecordedPiece, SeatOffset, TrackSeat};
pub use studded_top::rests_on_studded_top;
pub use swap::{Exchange, LaidAt};
pub use wide::{Position, WidePose};

#[cfg(feature = "layout")]
pub use layout::{TrackLayout, END};

#[cfg(any(feature = "layout", feature = "facts"))]
pub const DESCRIPTOR: brick_plugin::Descriptor =
    brick_plugin::Descriptor::new(brick_plugin::PluginId::new("track"), 1);
