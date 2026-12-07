use serde::{Deserialize, Serialize};

use crate::code::Code;
use crate::subject::Subject;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Place {
    pub x: i64,
    pub y: i64,
    pub z: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reason {
    code: Code,
    subjects: Vec<Subject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    at: Option<Place>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

impl Reason {
    pub fn new(code: Code) -> Reason {
        Reason {
            code,
            subjects: Vec::new(),
            at: None,
            detail: None,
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

    pub fn explained(self, detail: impl Into<String>) -> Reason {
        Reason {
            detail: Some(detail.into()),
            ..self
        }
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

    pub fn detail(&self) -> Option<&str> {
        self.detail.as_deref()
    }
}
