use brick_layout::LayoutPlugin;
use brick_plugin::Sealed;

use crate::profile::{profile, seal, ProfileError};

pub fn layout_plugins() -> Result<Sealed<dyn LayoutPlugin>, ProfileError> {
    seal(
        &profile()?,
        vec![
            #[cfg(feature = "pins")]
            pins(),
        ],
    )
}

#[cfg(feature = "pins")]
fn pins() -> Box<dyn LayoutPlugin> {
    Box::new(brick_pins::Pins::new())
}
