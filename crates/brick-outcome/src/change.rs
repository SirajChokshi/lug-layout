use serde::{Deserialize, Serialize};

use crate::code::Code;
use crate::subject::Subject;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Change {
    Added {
        subject: Subject,
    },
    Removed {
        subject: Subject,
    },
    Replaced {
        subject: Subject,
        by: Subject,
    },
    Moved {
        subject: Subject,
    },
    Joined {
        subject: Subject,
        with: Subject,
    },
    Unjoined {
        subject: Subject,
        with: Subject,
    },
    Skipped {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        subject: Option<Subject>,
        count: u32,
        reason: u32,
    },
    Extension {
        code: Code,
        subjects: Vec<Subject>,
    },
}

impl Change {
    pub fn is_effective(&self) -> bool {
        !matches!(self, Change::Skipped { .. })
    }

    pub fn skipped(subject: Option<Subject>, count: u32, reason: u32) -> Change {
        Change::Skipped {
            subject,
            count,
            reason,
        }
    }
}
