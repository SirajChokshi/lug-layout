use std::fmt;

use serde::{Deserialize, Serialize};

use crate::code::{Code, CORE};
use crate::reason::Place;

pub const PLACEMENT: Code = Code::new(CORE, "placement");
pub const CONNECTOR: Code = Code::new(CORE, "connector");
pub const PART: Code = Code::new(CORE, "part");
pub const SECTION: Code = Code::new(CORE, "section");

pub const MAX_ID_BYTES: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "SubjectWire")]
pub struct Subject {
    kind: Code,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    at: Option<Place>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubjectWire {
    kind: Code,
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    at: Option<Place>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SubjectError {
    Id { kind: Code, bytes: usize },
}

impl fmt::Display for SubjectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SubjectError::Id { kind, bytes } => write!(
                f,
                "a {kind} subject's id is {bytes} bytes, not 1 to {MAX_ID_BYTES}"
            ),
        }
    }
}

impl std::error::Error for SubjectError {}

impl TryFrom<SubjectWire> for Subject {
    type Error = SubjectError;

    fn try_from(wire: SubjectWire) -> Result<Subject, SubjectError> {
        let subject = Subject::new(wire.kind, wire.id)?;
        Ok(Subject {
            name: wire.name,
            at: wire.at,
            ..subject
        })
    }
}

impl Subject {
    pub fn new(kind: Code, id: impl Into<String>) -> Result<Subject, SubjectError> {
        let id = id.into();
        if id.is_empty() || id.len() > MAX_ID_BYTES {
            return Err(SubjectError::Id {
                kind,
                bytes: id.len(),
            });
        }
        Ok(Subject {
            kind,
            id,
            name: None,
            at: None,
        })
    }

    pub fn placement(id: u32) -> Subject {
        Subject {
            kind: PLACEMENT,
            id: id.to_string(),
            name: None,
            at: None,
        }
    }

    pub fn connector(placement: u32, connector: u32) -> Subject {
        Subject {
            kind: CONNECTOR,
            id: format!("{placement}/{connector}"),
            name: None,
            at: None,
        }
    }

    pub fn part(name: &str) -> Result<Subject, SubjectError> {
        Subject::new(PART, name)
    }

    pub fn section(name: &str) -> Result<Subject, SubjectError> {
        Subject::new(SECTION, name)
    }

    pub fn named(self, name: impl Into<String>) -> Subject {
        Subject {
            name: Some(name.into()),
            ..self
        }
    }

    pub fn standing_at(self, place: Place) -> Subject {
        Subject {
            at: Some(place),
            ..self
        }
    }

    pub fn kind(&self) -> &Code {
        &self.kind
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    pub fn at(&self) -> Option<Place> {
        self.at
    }
}
