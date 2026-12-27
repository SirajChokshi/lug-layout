use brick_plugin::Described;

use crate::motion::{Drive, Track, NO_EDGE};

pub const MODEL_FLOATS: usize = 7;
pub const LOCATION_FLOATS: usize = 2;
pub const NO_LIMIT: i32 = -1;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MotionLimit {
    pub distance: f64,
    pub index: i32,
}

impl Default for MotionLimit {
    fn default() -> Self {
        Self {
            distance: f64::INFINITY,
            index: NO_LIMIT,
        }
    }
}

pub struct PathAhead<'a> {
    pub track: &'a Track,
    pub switches: &'a [u8],
    pub drive: &'a Drive,
}

impl PathAhead<'_> {
    pub fn next(&self, edge: usize, step: usize) -> i32 {
        if self.drive.keeper {
            if let Some(held) = self.drive.held.get(step) {
                return held.edge;
            }
        }
        self.track.successor(edge, self.switches)
    }

    pub fn valid(&self, edge: i32) -> bool {
        edge != NO_EDGE && edge >= 0 && (edge as usize) < self.track.edges()
    }
}

pub trait MotionPlugin: Described {
    fn set_models(&mut self, track: &Track, models: &[[f64; MODEL_FLOATS]]);
    fn locations(&self) -> &[f64];
    fn limit(&self, path: &PathAhead<'_>, edge: usize, offset: f64, lookahead: f64) -> MotionLimit;
}
