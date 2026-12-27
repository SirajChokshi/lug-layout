use brick_layout::carry::{CarryLayer, CarryLayers, LayerInput};
use brick_layout::exact_pose::HEADINGS;
use brick_layout::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};
use brick_layout::{
    LayoutPlugin, MatingRule, PartKey, PluginRefusal, Pose, PoseLattice, RecordFace, Turns,
};
use brick_plugin::{Described, Descriptor};

pub const END: &str = "end";
const KINDS: &[&str] = &[END];
const FACING: Turns = Turns::only(HEADINGS / 2);

pub struct TrackLayout;

impl Described for TrackLayout {
    fn descriptor(&self) -> Descriptor {
        crate::DESCRIPTOR
    }
}

impl LayoutPlugin for TrackLayout {
    fn load(&mut self, _: PartKey, _: &[RecordFace]) -> Result<(), PluginRefusal> {
        Ok(())
    }

    fn unload(&mut self, _: PartKey) {}

    fn mating_rule(&self) -> Option<&dyn MatingRule> {
        Some(self)
    }

    fn pose_lattice(&self) -> Option<&dyn PoseLattice> {
        Some(self)
    }

    fn carry_layers(&self) -> Option<&dyn CarryLayers> {
        Some(self)
    }
}

impl MatingRule for TrackLayout {
    fn kinds(&self) -> &'static [&'static str] {
        KINDS
    }

    fn turns(&self, _: usize, _: usize) -> Turns {
        FACING
    }
}

impl PoseLattice for TrackLayout {
    fn admits(&self, pose: &Pose) -> bool {
        pose.height() % i64::from(PLATE_SIXTEENTHS) == 0
            && pose
                .position()
                .iter()
                .all(|coefficient| coefficient % i64::from(STUD_SIXTEENTHS) == 0)
    }
}

impl CarryLayers for TrackLayout {
    fn layer(&self, input: LayerInput) -> CarryLayer {
        let mut undersides = vec![input.bottom, input.level];
        let mut tops = Vec::new();
        if input.surface.is_finite() {
            tops.push(input.surface);
        }
        tops.push(input.top);
        undersides.retain(|height| height.is_finite());
        tops.retain(|height| height.is_finite());
        CarryLayer {
            connector_owner: input.connector_owner,
            rings: input.rings,
            undersides,
            tops,
        }
    }
}
