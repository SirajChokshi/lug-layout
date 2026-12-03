use std::fmt;

use serde::{Deserialize, Serialize};

use crate::change::Change;
use crate::reason::Reason;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Applied,
    PartlyApplied,
    Refused,
    NoChange,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IfNothing {
    Refused,
    Unchanged,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "OutcomeWire")]
pub struct Outcome {
    status: Status,
    changes: Vec<Change>,
    reasons: Vec<Reason>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OutcomeWire {
    status: Status,
    changes: Vec<Change>,
    reasons: Vec<Reason>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OutcomeError {
    NothingApplied(Status),
    ChangedWithout(Status),
    SkippedWhenApplied {
        at: usize,
    },
    NothingSkipped,
    Unexplained(Status),
    EmptySkip {
        at: usize,
    },
    SkipReason {
        at: usize,
        reason: u32,
        reasons: usize,
    },
    CoreExtension {
        at: usize,
    },
}

impl fmt::Display for OutcomeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            OutcomeError::NothingApplied(status) => {
                write!(f, "an outcome marked {} changes nothing", status.word())
            }
            OutcomeError::ChangedWithout(status) => {
                write!(f, "an outcome marked {} carries a change", status.word())
            }
            OutcomeError::SkippedWhenApplied { at } => write!(
                f,
                "change {at} skips something, so the outcome is partly applied, not applied"
            ),
            OutcomeError::NothingSkipped => {
                write!(f, "an outcome marked partly applied skips nothing")
            }
            OutcomeError::Unexplained(status) => {
                write!(f, "an outcome marked {} gives no reason", status.word())
            }
            OutcomeError::EmptySkip { at } => write!(f, "change {at} skips nothing"),
            OutcomeError::SkipReason {
                at,
                reason,
                reasons,
            } => write!(
                f,
                "change {at} names reason {reason}, but the outcome lists {reasons}"
            ),
            OutcomeError::CoreExtension { at } => write!(
                f,
                "change {at} is an extension in the core namespace; core kinds have their own variants"
            ),
        }
    }
}

impl std::error::Error for OutcomeError {}

impl Status {
    pub fn word(self) -> &'static str {
        match self {
            Status::Applied => "applied",
            Status::PartlyApplied => "partly applied",
            Status::Refused => "refused",
            Status::NoChange => "no change",
        }
    }

    pub fn changed(self) -> bool {
        matches!(self, Status::Applied | Status::PartlyApplied)
    }
}

impl TryFrom<OutcomeWire> for Outcome {
    type Error = OutcomeError;

    fn try_from(wire: OutcomeWire) -> Result<Outcome, OutcomeError> {
        Outcome::new(wire.status, wire.changes, wire.reasons)
    }
}

impl Outcome {
    pub fn new(
        status: Status,
        changes: Vec<Change>,
        reasons: Vec<Reason>,
    ) -> Result<Outcome, OutcomeError> {
        check_changes(&changes, reasons.len())?;
        let effective = changes.iter().any(Change::is_effective);
        let skipped = changes.iter().position(|change| !change.is_effective());
        match status {
            Status::Applied => {
                if !effective {
                    return Err(OutcomeError::NothingApplied(status));
                }
                if let Some(at) = skipped {
                    return Err(OutcomeError::SkippedWhenApplied { at });
                }
            }
            Status::PartlyApplied => {
                if !effective {
                    return Err(OutcomeError::NothingApplied(status));
                }
                if skipped.is_none() {
                    return Err(OutcomeError::NothingSkipped);
                }
            }
            Status::Refused | Status::NoChange => {
                if effective {
                    return Err(OutcomeError::ChangedWithout(status));
                }
                if reasons.is_empty() {
                    return Err(OutcomeError::Unexplained(status));
                }
            }
        }
        Ok(Outcome {
            status,
            changes,
            reasons,
        })
    }

    pub fn settle(
        changes: Vec<Change>,
        reasons: Vec<Reason>,
        if_nothing: IfNothing,
    ) -> Result<Outcome, OutcomeError> {
        let effective = changes.iter().any(Change::is_effective);
        let skipped = changes.iter().any(|change| !change.is_effective());
        let status = match (effective, skipped, if_nothing) {
            (true, true, _) => Status::PartlyApplied,
            (true, false, _) => Status::Applied,
            (false, _, IfNothing::Refused) => Status::Refused,
            (false, _, IfNothing::Unchanged) => Status::NoChange,
        };
        Outcome::new(status, changes, reasons)
    }

    pub fn refused(reason: Reason) -> Outcome {
        Outcome {
            status: Status::Refused,
            changes: Vec::new(),
            reasons: vec![reason],
        }
    }

    pub fn unchanged(reason: Reason) -> Outcome {
        Outcome {
            status: Status::NoChange,
            changes: Vec::new(),
            reasons: vec![reason],
        }
    }

    pub fn status(&self) -> Status {
        self.status
    }

    pub fn changes(&self) -> &[Change] {
        &self.changes
    }

    pub fn reasons(&self) -> &[Reason] {
        &self.reasons
    }

    pub fn into_parts(self) -> (Status, Vec<Change>, Vec<Reason>) {
        (self.status, self.changes, self.reasons)
    }
}

fn check_changes(changes: &[Change], reasons: usize) -> Result<(), OutcomeError> {
    for (at, change) in changes.iter().enumerate() {
        match change {
            Change::Skipped { count, reason, .. } => {
                if *count == 0 {
                    return Err(OutcomeError::EmptySkip { at });
                }
                if usize::try_from(*reason).map_or(true, |index| index >= reasons) {
                    return Err(OutcomeError::SkipReason {
                        at,
                        reason: *reason,
                        reasons,
                    });
                }
            }
            Change::Extension { code, .. } if code.is_core() => {
                return Err(OutcomeError::CoreExtension { at });
            }
            _ => {}
        }
    }
    Ok(())
}
