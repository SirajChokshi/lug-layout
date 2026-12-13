use brick_layout::LayoutPlugin;
use brick_plugin::Sealed;

use crate::profile::{profile, seal, ProfileError};

pub fn layout_plugins() -> Result<Sealed<dyn LayoutPlugin>, ProfileError> {
    seal(&profile()?, registered())
}

fn registered() -> Vec<Box<dyn LayoutPlugin>> {
    vec![
        #[cfg(feature = "pins")]
        Box::new(brick_pins::Pins::new()),
        #[cfg(feature = "roads")]
        Box::new(brick_roads::RoadsLayout),
        #[cfg(feature = "track")]
        Box::new(brick_track::TrackLayout),
    ]
}
