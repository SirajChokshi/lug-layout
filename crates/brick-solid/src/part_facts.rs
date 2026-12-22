use brick_extract::PartRecords;
use brick_ldraw::flatten::StudReference;
use brick_plugin::Described;
use serde_json::Value;

use crate::mesh::Mesh;
use crate::top_surface::TopSurface;

pub struct FactsPart<'a> {
    pub id: &'a str,
    pub records: PartRecords,
    pub mesh: &'a Mesh,
    pub studs: &'a [StudReference],
    pub top_surface: Option<&'a TopSurface>,
}

pub trait PartFacts: Described {
    fn op(&self) -> &'static str;
    fn measure(&self, parts: &[FactsPart<'_>]) -> Value;
}
