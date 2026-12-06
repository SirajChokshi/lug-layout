#![doc = include_str!("../README.md")]

mod change;
mod code;
mod outcome;
mod reason;
mod subject;

pub use change::Change;
pub use code::{Code, CodeError, CORE, MAX_NAME_BYTES};
pub use outcome::{IfNothing, Outcome, OutcomeError, Status};
pub use reason::{Place, Reason};
pub use subject::{Subject, SubjectError, CONNECTOR, MAX_ID_BYTES, PART, PLACEMENT};
