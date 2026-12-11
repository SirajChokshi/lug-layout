use brick_math::zeta16::{add, normalize_heading, rotate, Pose16, COEFFICIENTS};

pub type Position = [i128; COEFFICIENTS];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct WidePose {
    pub position: Position,
    pub heading: i64,
}

impl WidePose {
    pub fn of(pose: &Pose16) -> WidePose {
        WidePose {
            position: pose.position.map(i128::from),
            heading: pose.heading,
        }
    }

    pub fn then(&self, local: &WidePose) -> WidePose {
        WidePose {
            position: add(&self.position, &rotate(&local.position, self.heading)),
            heading: normalize_heading(self.heading + local.heading),
        }
    }
}
