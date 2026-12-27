use brick_math::zeta16;

use crate::connector::{Connector, ConnectorKind};
use crate::exact_pose::{Pose, HEADINGS};
use crate::ids::PlacementId;
use crate::mating::{Mates, MatingError, PoseLattice, QuarterTurnLattice, QUARTER_TURN_LATTICE};
use crate::plugin::LayoutPlugins;
use crate::snap::{
    Candidate, Candidates, ConnectorWorld, OverQuery, PlaceError, SnapQuery, Snapper,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LatticeId(pub u16);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LayoutError {
    Mating(MatingError),
    LatticeNamed(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldError {
    UnknownLattice(u16),
    UnknownKind(u16),
}

#[derive(Debug, Clone, Copy)]
enum LatticeSource {
    QuarterTurn,
    Plugin(&'static str),
}

pub struct Layout {
    plugins: LayoutPlugins,
    mates: Mates,
    lattices: Vec<(&'static str, LatticeSource)>,
    directions: [[f64; 2]; HEADINGS as usize],
    world: ConnectorWorld,
    held: Vec<Connector>,
    held_lattice: Option<LatticeSource>,
    candidates: Candidates,
}

impl Layout {
    pub fn new(plugins: LayoutPlugins) -> Result<Layout, LayoutError> {
        let mates = Mates::new(plugins.iter().filter_map(|(descriptor, plugin)| {
            plugin.mating_rule().map(|rule| (descriptor.id, rule))
        }))
        .map_err(LayoutError::Mating)?;
        let mut lattices = vec![(QUARTER_TURN_LATTICE, LatticeSource::QuarterTurn)];
        for (descriptor, plugin) in plugins.iter() {
            if plugin.pose_lattice().is_none() {
                continue;
            }
            let name = descriptor.id.as_str();
            if name == QUARTER_TURN_LATTICE {
                return Err(LayoutError::LatticeNamed(name));
            }
            lattices.push((name, LatticeSource::Plugin(name)));
        }
        let directions = std::array::from_fn(|heading| {
            let unit = zeta16::direction(heading as i64);
            [unit.x, unit.z]
        });
        Ok(Layout {
            plugins,
            mates,
            lattices,
            directions,
            world: ConnectorWorld::default(),
            held: Vec::new(),
            held_lattice: None,
            candidates: Candidates::default(),
        })
    }

    pub fn plugins(&self) -> &LayoutPlugins {
        &self.plugins
    }

    pub fn plugins_mut(&mut self) -> &mut LayoutPlugins {
        &mut self.plugins
    }

    pub fn kind(&self, qualified: &str) -> Option<ConnectorKind> {
        self.mates.kind(qualified)
    }

    pub fn lattice(&self, name: &str) -> Option<LatticeId> {
        let index = self.lattices.iter().position(|(named, _)| *named == name)?;
        u16::try_from(index).ok().map(LatticeId)
    }

    pub fn place(
        &mut self,
        placement: PlacementId,
        connectors: &[Connector],
    ) -> Result<(), PlaceError> {
        self.world.place(&self.mates, placement, connectors)
    }

    pub fn unplace(&mut self, placement: PlacementId) -> bool {
        self.world.unplace(&self.mates, placement)
    }

    pub fn clear(&mut self) {
        self.world.clear();
    }

    pub fn free_connectors(&self) -> impl Iterator<Item = (PlacementId, u32)> + '_ {
        self.world.free_connectors()
    }

    pub fn hold(&mut self, lattice: LatticeId, connectors: &[Connector]) -> Result<(), HoldError> {
        let source = self
            .lattices
            .get(usize::from(lattice.0))
            .map(|(_, source)| *source)
            .ok_or(HoldError::UnknownLattice(lattice.0))?;
        if let Some(unknown) = connectors
            .iter()
            .find(|connector| usize::from(connector.kind.0) >= self.mates.len())
        {
            return Err(HoldError::UnknownKind(unknown.kind.0));
        }
        self.held.clear();
        self.held.extend_from_slice(connectors);
        self.held_lattice = Some(source);
        Ok(())
    }

    pub fn release(&mut self) {
        self.held.clear();
        self.held_lattice = None;
    }

    pub fn snap(&mut self, query: &SnapQuery) -> &[Candidate] {
        self.solve(|snapper, out| snapper.solve(query, out))
    }

    pub fn snap_over(
        &mut self,
        query: &OverQuery,
        covers: impl Fn([f64; 2]) -> bool,
    ) -> &[Candidate] {
        self.solve(|snapper, out| snapper.solve_over(query, covers, out))
    }

    fn solve(&mut self, search: impl FnOnce(&Snapper<'_>, &mut Candidates)) -> &[Candidate] {
        let lattice: Option<&dyn PoseLattice> = match self.held_lattice {
            None => None,
            Some(LatticeSource::QuarterTurn) => Some(&QuarterTurnLattice),
            Some(LatticeSource::Plugin(name)) => self
                .plugins
                .named(name)
                .and_then(|plugin| plugin.pose_lattice()),
        };
        let Some(lattice) = lattice else {
            return &[];
        };
        let snapper = Snapper {
            world: &self.world,
            mates: &self.mates,
            lattice,
            held: &self.held,
            directions: &self.directions,
        };
        search(&snapper, &mut self.candidates);
        self.candidates.as_slice()
    }

    pub fn held(&self) -> &[Connector] {
        &self.held
    }

    pub fn snap_joins(&self, pose: &Pose) -> u32 {
        self.world.joins(&self.mates, pose, &self.held)
    }

    pub fn held(&self) -> &[Connector] {
        &self.held
    }

    pub fn lattice_joins(
        &self,
        cursor: crate::LatticePose,
        reach: i64,
    ) -> Vec<(crate::LatticePose, u32)> {
        self.world
            .lattice_joins(&self.mates, &self.held, cursor, reach)
    }
}
