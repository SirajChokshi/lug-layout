use brick_plugin::Sealed;
use brick_solid::part_facts::PartFacts;

use crate::profile::{profile, seal, ProfileError};

pub fn part_facts() -> Result<Sealed<dyn PartFacts>, ProfileError> {
    seal(&profile()?, registered())
}

fn registered() -> Vec<Box<dyn PartFacts>> {
    vec![
        #[cfg(any(feature = "track", feature = "track-facts"))]
        Box::new(brick_track::pier_course::PierFacts),
    ]
}
