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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Admission {
    Refused,
    Mesh,
    TopSurface,
}

pub trait FactsLedger {
    fn admits(&self, records: &PartRecords) -> Admission;
    fn note(&mut self, part: FactsPart<'_>);
    fn finish(self: Box<Self>) -> Value;
}

pub trait PartFacts: Described {
    fn op(&self) -> &'static str;
    fn ledger(&self, known: &Value) -> Result<Box<dyn FactsLedger>, String>;
    fn remember(&self, known: &Value, measured: &Value) -> Value;
}
