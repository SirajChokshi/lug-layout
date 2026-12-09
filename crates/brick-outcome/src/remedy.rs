use std::fmt;

use serde::{Deserialize, Serialize};

use crate::code::{Code, CORE};
use crate::subject::Subject;

pub const TURN: Code = Code::new(CORE, "turn");
pub const CLEAR: Code = Code::new(CORE, "clear");
pub const COPY_AGAIN: Code = Code::new(CORE, "copy-again");

pub const SIXTEENTHS_OF_A_TURN: u8 = 16;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "RemedyWire")]
pub struct Remedy {
    code: Code,
    subjects: Vec<Subject>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RemedyWire {
    code: Code,
    subjects: Vec<Subject>,
    #[serde(default)]
    turn: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RemedyError {
    Turn(u8),
}

impl fmt::Display for RemedyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RemedyError::Turn(turn) => write!(
                f,
                "a remedy turns by 1 to {} sixteenths of a turn, not {turn}",
                SIXTEENTHS_OF_A_TURN - 1
            ),
        }
    }
}

impl std::error::Error for RemedyError {}

impl TryFrom<RemedyWire> for Remedy {
    type Error = RemedyError;

    fn try_from(wire: RemedyWire) -> Result<Remedy, RemedyError> {
        let remedy = Remedy {
            code: wire.code,
            subjects: wire.subjects,
            turn: None,
        };
        match wire.turn {
            Some(turn) => remedy.turned(turn),
            None => Ok(remedy),
        }
    }
}

impl Remedy {
    pub fn new(code: Code) -> Remedy {
        Remedy {
            code,
            subjects: Vec::new(),
            turn: None,
        }
    }

    pub fn about(mut self, subject: Subject) -> Remedy {
        self.subjects.push(subject);
        self
    }

    pub fn turned(self, sixteenths: u8) -> Result<Remedy, RemedyError> {
        if sixteenths == 0 || sixteenths >= SIXTEENTHS_OF_A_TURN {
            return Err(RemedyError::Turn(sixteenths));
        }
        Ok(Remedy {
            turn: Some(sixteenths),
            ..self
        })
    }

    pub fn code(&self) -> &Code {
        &self.code
    }

    pub fn subjects(&self) -> &[Subject] {
        &self.subjects
    }

    pub fn turn(&self) -> Option<u8> {
        self.turn
    }
}
