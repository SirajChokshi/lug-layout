use brick_plugin::Sealed;
use brick_rolling::motion_plugin::MotionPlugin;

use crate::profile::{profile, seal, ProfileError};

pub fn motion_plugins() -> Result<Sealed<dyn MotionPlugin>, ProfileError> {
    seal(
        &profile()?,
        vec![
            #[cfg(feature = "signals")]
            Box::new(brick_signals::Signals::default()),
        ],
    )
}
