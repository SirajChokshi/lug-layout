use std::fmt;

use serde::{Deserialize, Serialize};

use crate::code::{Code, CORE};
use crate::remedy::Remedy;
use crate::subject::Subject;

pub const COLLIDES: Code = Code::new(CORE, "collides");
pub const NO_SUPPORT: Code = Code::new(CORE, "no-support");
pub const SHAPES_PENDING: Code = Code::new(CORE, "shapes-pending");
pub const SHAPE_MISSING: Code = Code::new(CORE, "shape-missing");
pub const CONNECTORS_PENDING: Code = Code::new(CORE, "connectors-pending");

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Place {
    pub x: i64,
    pub y: i64,
    pub z: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "ReasonWire")]
pub struct Reason {
    code: Code,
    subjects: Vec<Subject>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<Place>,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    remedies: Vec<Remedy>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReasonWire {
    code: Code,
    subjects: Vec<Subject>,
    #[serde(default)]
    at: Option<Place>,
    #[serde(default)]
    count: Option<u32>,
    #[serde(default)]
    detail: Option<String>,
    #[serde(default)]
    remedies: Option<Vec<Remedy>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReasonError {
    NoRemedies(Code),
}

impl fmt::Display for ReasonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ReasonError::NoRemedies(code) => write!(
                f,
                "reason {code} lists no remedies; leave the list out when there are none"
            ),
        }
    }
}

impl std::error::Error for ReasonError {}

impl TryFrom<ReasonWire> for Reason {
    type Error = ReasonError;

    fn try_from(wire: ReasonWire) -> Result<Reason, ReasonError> {
        let remedies = match wire.remedies {
            Some(remedies) if remedies.is_empty() => {
                return Err(ReasonError::NoRemedies(wire.code));
            }
            Some(remedies) => remedies,
            None => Vec::new(),
        };
        Ok(Reason {
            code: wire.code,
            subjects: wire.subjects,
            at: wire.at,
            count: wire.count,
            detail: wire.detail,
            remedies,
        })
    }
}

impl Reason {
    pub fn new(code: Code) -> Reason {
        Reason {
            code,
            subjects: Vec::new(),
            at: None,
            count: None,
            detail: None,
            remedies: Vec::new(),
        }
    }

    pub fn about(mut self, subject: Subject) -> Reason {
        self.subjects.push(subject);
        self
    }

    pub fn located(self, place: Place) -> Reason {
        Reason {
            at: Some(place),
            ..self
        }
    }

    pub fn counted(self, count: u32) -> Reason {
        Reason {
            count: Some(count),
            ..self
        }
    }

    pub fn explained(self, detail: impl Into<String>) -> Reason {
        Reason {
            detail: Some(detail.into()),
            ..self
        }
    }

    pub fn remedied(mut self, remedy: Remedy) -> Reason {
        self.remedies.push(remedy);
        self
    }

    pub fn code(&self) -> &Code {
        &self.code
    }

    pub fn subjects(&self) -> &[Subject] {
        &self.subjects
    }

    pub fn at(&self) -> Option<Place> {
        self.at
    }

    pub fn count(&self) -> Option<u32> {
        self.count
    }

    pub fn detail(&self) -> Option<&str> {
        self.detail.as_deref()
    }

    pub fn remedies(&self) -> &[Remedy] {
        &self.remedies
    }
}
