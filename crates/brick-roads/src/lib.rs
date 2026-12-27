mod cells;
mod contact;
pub mod crossing;
mod fit;
mod grid;
mod lift;
mod meeting;
mod network;
mod placed;
mod snap;
mod street;
mod surface;
mod tops;
mod walkway;
mod world;

use brick_layout::{LayoutPlugin, PartKey, PluginRefusal, RecordFace};
use brick_plugin::{Described, Descriptor, PluginId};

pub use cells::{
    surface_of_parts, CellGrid, PartInstance, PartTop, PartsSurface, StagedParts, TopCells,
    CELL_FLAT, CELL_NONE, CELL_POCKET,
};
pub use contact::{RoadPatch, PATCH_FLOATS};
pub use crossing::{CrossingEdges, CrossingQuery, CrossingSnap, HeldColumns};
pub use fit::RoadFit;
pub use lift::{LiftCover, LiftVerdict, RefillTile};
pub use meeting::{RoadMeeting, Surroundings, NAMED_PARTNERS, UNNAMED_PARTNER};
pub use network::{CellStatus, RoadNetwork, RoadReport, Segment, Side};
pub use placed::{CellExtent, RoadPlacement};
pub use snap::{RoadSnap, ANY_TURN};
pub use street::StreetSide;
pub use surface::{closes_road_edge, PoseError, RoadSurface, SurfaceCells, NO_STUD, NO_TOP};
pub use tops::{CellVolumes, PlacedPose, TopBox, TopsBody};
pub use world::{Footprint, Heights, Pose, RoadWorld, WorldError, LIVE_VIEW};

pub const DESCRIPTOR: Descriptor = Descriptor::new(PluginId::new("roads"), 1);

pub struct RoadsLayout;

impl Described for RoadsLayout {
    fn descriptor(&self) -> Descriptor {
        DESCRIPTOR
    }
}

impl LayoutPlugin for RoadsLayout {
    fn load(&mut self, _: PartKey, _: &[RecordFace]) -> Result<(), PluginRefusal> {
        Ok(())
    }

    fn unload(&mut self, _: PartKey) {}
}
