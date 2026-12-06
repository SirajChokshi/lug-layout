#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Probes {
    pub faces_visited: u32,
    pub pairs_tested: u32,
    pub engagements_built: u32,
    pub planes_scanned: u32,
}
