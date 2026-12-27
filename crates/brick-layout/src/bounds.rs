#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AxisGrowth {
    pub low_steps: f64,
    pub far_past: bool,
}

pub fn grow_axis(low: f64, high: f64, wanted_low: f64, wanted_high: f64, step: f64) -> AxisGrowth {
    let gap = low - wanted_low;
    AxisGrowth {
        low_steps: if gap > 0.0 { (gap / step).ceil() } else { 0.0 },
        far_past: wanted_high > high,
    }
}

#[cfg(test)]
mod tests {
    use super::{grow_axis, AxisGrowth};

    #[test]
    fn keeps_bounds_that_already_hold_what_is_wanted() {
        assert_eq!(
            grow_axis(0.0, 1280.0, 0.0, 1280.0, 640.0),
            AxisGrowth {
                low_steps: 0.0,
                far_past: false
            }
        );
    }

    #[test]
    fn grows_past_the_far_end_and_steps_back_in_whole_steps_before_the_low_end() {
        assert_eq!(
            grow_axis(0.0, 1280.0, 0.0, 2000.0, 640.0),
            AxisGrowth {
                low_steps: 0.0,
                far_past: true
            }
        );
        assert_eq!(
            grow_axis(0.0, 1280.0, -700.0, 500.0, 640.0),
            AxisGrowth {
                low_steps: 2.0,
                far_past: false
            }
        );
        assert_eq!(grow_axis(0.0, 1280.0, -640.0, 0.0, 640.0).low_steps, 1.0);
    }
}
