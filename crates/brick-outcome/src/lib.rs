#![doc = include_str!("../README.md")]

mod change;
mod code;
mod outcome;
mod reason;
mod remedy;
mod subject;

pub use change::Change;
pub use code::{Code, CodeError, CORE, MAX_NAME_BYTES};
pub use outcome::{IfNothing, Outcome, OutcomeError, Status};
pub use reason::{
    Place, Reason, ReasonError, COLLIDES, CONNECTORS_PENDING, NO_SUPPORT, SHAPES_PENDING,
    SHAPE_MISSING,
};
pub use remedy::{Remedy, RemedyError, CLEAR, COPY_AGAIN, SIXTEENTHS_OF_A_TURN, TURN};
pub use subject::{Subject, SubjectError, CONNECTOR, MAX_ID_BYTES, PART, PLACEMENT, SECTION};
