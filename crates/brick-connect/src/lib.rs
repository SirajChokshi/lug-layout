#![doc = include_str!("../README.md")]

pub mod constants {
    include!(concat!(env!("OUT_DIR"), "/constants.rs"));
}
mod faces;
mod mating;
mod model;

pub use faces::{
    ball_direction, is_ball, mating_faces, FaceSection, MatingFace, Unreadable, AXLE, CAP_DIRECTED,
    CAP_FAR, CAP_GROUP_ONLY, CAP_ROOT, FEMALE_FINGER, FINGER_RADIUS_UNSTATED, FLARE_JOINS_NEXT,
    FLARE_JOINS_PREVIOUS, MALE_FINGER, ROUND, SPHERE, SQUARE,
};
pub use mating::{
    axial_offset, engaged_offset, separate_receptors, EngagedOffsets, FacePose, Mate, PosedFace,
    ShapeError, SnapShape, TwinProfile,
};
pub use model::{
    column, direction_code, joined_pieces, same_connector, Bounding, Caps, Connector, Gender,
    GenericMatch, Grid, Scaling, Section, SectionShape, Shape, Source, Status, NO_PIECE,
};
