#![doc = include_str!("../README.md")]

pub mod constants {
    include!(concat!(env!("OUT_DIR"), "/constants.rs"));
}
mod faces;
mod mating;
mod model;

pub use faces::{
    ball_direction, box_mirrors, box_roll, box_roll_code, is_ball, lattice_rotation, mating_faces,
    turn_box_roll, turned_box_roll, turned_box_roll_through, turned_box_sections, FaceSection,
    MatingFace, Unreadable, AXLE, BOX, BOX_COR_Z, CAP_DIRECTED, CAP_FAR, CAP_GROUP_ONLY, CAP_ROOT,
    FEMALE_FINGER, FINGER_RADIUS_UNSTATED, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS, IDENTITY_TURN,
    MALE_FINGER, REFUSED_BOX_ROLL, ROUND, SPHERE, SQUARE,
};
pub fn turned_shape(
    caps: u8,
    slide: bool,
    group: Option<&str>,
    sections: &[FaceSection],
    turn: Option<[i32; 9]>,
) -> Option<SnapShape> {
    SnapShape::turned(caps, slide, group, sections, turn)
}

pub use mating::{
    axial_offset, engaged_offset, separate_receptors, EngagedOffsets, FacePose, Mate, PosedFace,
    ShapeError, SnapShape, TwinProfile,
};
pub use model::{
    column, direction_code, joined_pieces, same_connector, Bounding, Caps, Connector, Gender,
    GenericMatch, Grid, Mirror, Scaling, Section, SectionShape, Shape, Source, Status, NO_PIECE,
};
