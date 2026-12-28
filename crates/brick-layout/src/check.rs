use brick_connect::{SnapShape, BOX};
use rustc_hash::FxHashMap;

use crate::axis::Axis;
use crate::bodies::{BodyError, BodyWorld, CellScan, HeldBody};
use crate::bridge::Proposals;
use crate::face::Gender;
use crate::ids::{PartKey, PlacementId};
use crate::mate_zones::{holds_the_line, Engagement, MateRow, ANY_INSTANCE};
use crate::placed::Region;
use crate::plugin::LayoutPlugins;
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::rest::{Rest, RestError, RestFaces};
use crate::solver::{
    ConnectionSolver, ConnectorFact, Facing, MateRun, Mates, SolverError, Votes, NO_INSTANCE,
};
use crate::sparse::PartnerFilter;
use crate::stud_lattice::{MateClasses, StudMate};
use crate::units::SIXTEENTHS_PER_LDU;
use crate::volume::{OverlapHit, VolumePose, NO_OVERLAP};
use crate::world::{Held, World, WorldError};

const HINTS: usize = 8;
const UNWRITTEN: i32 = i32::MIN;
const NO_PARTNER: i32 = -1;
pub const NO_PLACEMENT: i32 = -1;
const UP: usize = 1;
const SIXTEENTHS: f64 = SIXTEENTHS_PER_LDU as f64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckError {
    Solver(SolverError),
    Body(BodyError),
    Rest(RestError),
    World(WorldError),
    UnknownConnector { part: PartKey, connector: u32 },
}

impl From<SolverError> for CheckError {
    fn from(error: SolverError) -> Self {
        Self::Solver(error)
    }
}

impl From<BodyError> for CheckError {
    fn from(error: BodyError) -> Self {
        Self::Body(error)
    }
}

impl From<RestError> for CheckError {
    fn from(error: RestError) -> Self {
        Self::Rest(error)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PluginMate {
    pub held_instance: u32,
    pub owner: u32,
    pub instance: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldPins {
    pub placement: PlacementId,
    pub part: PartKey,
    pub near: Region,
}

pub struct CheckQuery<'a> {
    pub solver_part: PartKey,
    pub body: u64,
    pub rest_part: PartKey,
    pub pose: LatticePose,
    pub table_y_plates: i32,
    pub moving: Option<i32>,
    pub plugin_votes: u32,
    pub plugin_mates: &'a [PluginMate],
    pub pins: Option<HeldPins>,
}

pub struct CheckWorlds<'a> {
    pub solver: &'a mut ConnectionSolver,
    pub bodies: &'a mut BodyWorld,
    pub rests: &'a mut RestFaces,
    pub world: &'a World,
    pub plugins: &'a LayoutPlugins,
    pub proposals: &'a mut Proposals,
    pub probes: &'a mut Probes,
    pub shapes: &'a [SnapShape],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckOp {
    Cursor { support: bool },
    Verdict,
    Overlap,
    Walk { exempt: WalkExempt },
    Support,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalkExempt {
    Never,
    Studded,
    Joined,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Footing {
    Mated,
    Table,
    Loose,
    Tips,
    BelowTable,
    Nothing,
}

impl Footing {
    fn accepts(self) -> bool {
        matches!(self, Self::Mated | Self::Table | Self::Loose)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Support {
    Hangs,
    Rests,
    RestsPressingUp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Checked {
    pub votes: u32,
    pub accepted: bool,
    pub blocked: bool,
    pub footing: Footing,
    pub footed_by: i32,
    pub support: Support,
    pub joints: u32,
    pub hit: OverlapHit,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Blockers<'a> {
    pub found: &'a [OverlapHit],
    pub stands_without: bool,
}

#[derive(Clone, Copy)]
enum Exempt {
    Never,
    Studded,
    Always,
    Mated { bridges: bool },
}

#[derive(Clone, Copy)]
struct Spanned {
    partner_shape: u32,
    offset: i32,
    axis: u8,
    at: [i32; 3],
    partner_at: [i32; 3],
}

#[derive(Clone, Copy)]
struct Mate {
    connector: u32,
    partner: i32,
    partner_instance: i32,
    spanned: Option<Spanned>,
}

#[derive(Default)]
struct Joints {
    total: u32,
    lines: FxHashMap<[i32; 6], u32>,
}

impl Joints {
    fn restart(&mut self) {
        self.total = 0;
        self.lines.clear();
    }

    fn fresh(&mut self) -> u32 {
        self.total += 1;
        self.total - 1
    }

    fn of(
        &mut self,
        partner: i32,
        instance: i32,
        partner_instance: i32,
        engaged: Option<&Engagement>,
    ) -> u32 {
        let identified = partner != NO_PARTNER
            && instance != NO_INSTANCE
            && partner_instance != NO_INSTANCE
            && partner_instance != ANY_INSTANCE;
        let Some(engaged) = engaged.filter(|_| identified) else {
            return self.fresh();
        };
        let key = [
            partner,
            instance,
            partner_instance,
            engaged.along as i32,
            engaged.u as i32,
            engaged.v as i32,
        ];
        let next = self.total;
        let joint = *self.lines.entry(key).or_insert(next);
        if joint == next {
            self.total += 1;
        }
        joint
    }
}

fn shape_length(shapes: &[SnapShape], shape: u32) -> f64 {
    shapes.get(shape as usize).map_or(0.0, SnapShape::length) * SIXTEENTHS
}

fn sphere_mate(fact: &ConnectorFact, spanned: &Spanned, shapes: &[SnapShape]) -> bool {
    shapes
        .get(usize::from(fact.shape))
        .is_some_and(SnapShape::sphere)
        && shapes
            .get(spanned.partner_shape as usize)
            .is_some_and(SnapShape::sphere)
}

fn engagement(fact: &ConnectorFact, spanned: &Spanned, shapes: &[SnapShape]) -> Engagement {
    let own_male = fact.gender == Gender::Male;
    let own = u32::from(fact.shape);
    let (male, female) = if own_male {
        (own, spanned.partner_shape)
    } else {
        (spanned.partner_shape, own)
    };
    let offset = f64::from(spanned.offset);
    let ball = shapes.get(male as usize).is_some_and(SnapShape::sphere)
        && shapes.get(female as usize).is_some_and(SnapShape::sphere);
    let widest = shapes
        .get(male as usize)
        .map_or(0.0, SnapShape::widest_male)
        .max(
            shapes
                .get(female as usize)
                .map_or(0.0, SnapShape::widest_female),
        )
        * SIXTEENTHS;
    let from = if ball { -widest } else { offset.max(0.0) };
    let to = if ball {
        widest
    } else {
        shape_length(shapes, male).min(offset + shape_length(shapes, female))
    };
    let axis = if own_male {
        spanned.axis
    } else {
        spanned.axis ^ 1
    };
    let along = usize::from(axis >> 1);
    let sign = if axis & 1 == 0 { 1.0 } else { -1.0 };
    let point = if own_male {
        spanned.at
    } else {
        spanned.partner_at
    };
    let root = f64::from(point[along]);
    let (start, end) = (root + sign * from, root + sign * to);
    Engagement {
        along,
        u: f64::from(if along == 0 { point[1] } else { point[0] }),
        v: f64::from(if along == 2 { point[1] } else { point[2] }),
        from: start.min(end),
        to: start.max(end),
        radius: widest,
        whole_parts: shapes
            .get(own as usize)
            .is_some_and(|shape| shape.sections().any(|section| section.code == BOX)),
    }
}

fn stud_engagement(
    stud: &StudMate,
    fact: &ConnectorFact,
    classes: &MateClasses,
    shapes: &[SnapShape],
) -> Engagement {
    let spanned = Spanned {
        partner_shape: classes
            .member(stud.partner_class)
            .map_or(u32::MAX, |(shape, _)| shape),
        offset: stud.offset,
        axis: stud.axis.code(),
        at: stud.at,
        partner_at: stud.partner_at,
    };
    engagement(fact, &spanned, shapes)
}

fn spans_hit(hit: OverlapHit, engaged: &Engagement) -> bool {
    let bottom = f64::from(hit.bottom_sixteenths.max(hit.candidate_bottom_sixteenths));
    let top = f64::from(hit.top_sixteenths.min(hit.candidate_top_sixteenths));
    engaged.along == UP && engaged.from <= bottom && top <= engaged.to
}

fn volume_pose(pose: LatticePose) -> VolumePose {
    VolumePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

fn excepted(moving: Option<i32>) -> Option<PlacementId> {
    moving
        .and_then(|moving| u32::try_from(moving).ok())
        .map(PlacementId)
}

fn fact_of(
    facts: &[ConnectorFact],
    part: PartKey,
    connector: u32,
) -> Result<ConnectorFact, CheckError> {
    facts
        .get(connector as usize)
        .copied()
        .ok_or(CheckError::UnknownConnector { part, connector })
}

pub struct Checker {
    hints: [i32; HINTS],
    next_hint: usize,
    hit: OverlapHit,
    scan: CellScan,
    mates: Vec<Mate>,
    rows: Vec<MateRow>,
    joints: Joints,
    owners: Vec<PlacementId>,
    slanted: Vec<(PluginMate, crate::mate_zones::SlantedJoint)>,
    blockers: Vec<OverlapHit>,
}

impl Default for Checker {
    fn default() -> Self {
        Self {
            hints: [NO_OVERLAP; HINTS],
            next_hint: 0,
            hit: OverlapHit::default(),
            scan: CellScan::default(),
            mates: Vec::new(),
            rows: Vec::new(),
            joints: Joints::default(),
            owners: Vec::new(),
            slanted: Vec::new(),
            blockers: Vec::new(),
        }
    }
}

impl Checker {
    pub fn blockers(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
    ) -> Result<Blockers<'_>, CheckError> {
        let held = HeldBody {
            body: query.body,
            pose: volume_pose(query.pose),
        };
        worlds
            .bodies
            .slanted_joints_into(held, query.moving, worlds.shapes, &mut self.slanted);
        self.zones(worlds, query, held)?;
        if worlds.bodies.zones_hang_on_order() {
            return Ok(Blockers::default());
        }
        worlds
            .bodies
            .blockers(held, query.moving, &mut self.blockers)?;
        Ok(Blockers {
            found: &self.blockers,
            stands_without: query.pose.y_plates == query.table_y_plates,
        })
    }

    pub fn check(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        op: CheckOp,
    ) -> Result<Checked, CheckError> {
        let held = HeldBody {
            body: query.body,
            pose: volume_pose(query.pose),
        };
        let mut checked = Checked {
            votes: 0,
            accepted: false,
            blocked: false,
            footing: Footing::Nothing,
            footed_by: NO_PLACEMENT,
            support: Support::Hangs,
            joints: 0,
            hit: OverlapHit::default(),
        };
        worlds
            .bodies
            .slanted_joints_into(held, query.moving, worlds.shapes, &mut self.slanted);
        let mut votes = None;
        match op {
            CheckOp::Cursor { support } => {
                checked.votes = self.voted(worlds, query, true, &mut votes)?;
                checked.blocked = self.blocked(
                    worlds,
                    query,
                    held,
                    Exempt::Mated { bridges: true },
                    false,
                    &mut votes,
                )?;
                self.foot(worlds, query, &mut checked, &mut votes)?;
                if support && checked.accepted && checked.votes > 0 {
                    (checked.support, checked.joints) = self.support(worlds, query)?;
                }
            }
            CheckOp::Verdict => {
                checked.blocked = self.blocked(
                    worlds,
                    query,
                    held,
                    Exempt::Mated { bridges: true },
                    false,
                    &mut votes,
                )?;
                self.foot(worlds, query, &mut checked, &mut votes)?;
            }
            CheckOp::Overlap => {
                checked.blocked = self.blocked(
                    worlds,
                    query,
                    held,
                    Exempt::Mated { bridges: false },
                    false,
                    &mut votes,
                )?;
            }
            CheckOp::Walk { exempt } => {
                let exempt = match exempt {
                    WalkExempt::Never => Exempt::Never,
                    WalkExempt::Studded if self.slanted.is_empty() => Exempt::Studded,
                    WalkExempt::Studded | WalkExempt::Joined => Exempt::Always,
                };
                checked.blocked = self.blocked(worlds, query, held, exempt, true, &mut votes)?;
            }
            CheckOp::Support => {
                (checked.support, checked.joints) = self.support(worlds, query)?;
            }
        }
        checked.hit = self.hit;
        Ok(checked)
    }

    fn voted(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        bridges: bool,
        votes: &mut Option<u32>,
    ) -> Result<u32, CheckError> {
        if let Some(counted) = *votes {
            return Ok(counted);
        }
        let mut counted = worlds
            .solver
            .votes(query.solver_part, query.pose, Votes::All)?
            + query.plugin_votes
            + self.slanted.len() as u32;
        if bridges {
            counted += self.bridged(worlds, query)?;
        }
        *votes = Some(counted);
        Ok(counted)
    }

    fn bridged(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
    ) -> Result<u32, CheckError> {
        let Some(pins) = query.pins else {
            return Ok(0);
        };
        let held = Held {
            placement: pins.placement,
            part: pins.part,
            pose: query.pose,
        };
        match worlds.world.count_held(
            worlds.plugins,
            held,
            pins.near,
            worlds.proposals,
            worlds.probes,
        ) {
            Ok(count) => Ok(count),
            Err(WorldError::UnknownPart(_)) => Ok(0),
            Err(error) => Err(CheckError::World(error)),
        }
    }

    fn remember(&mut self, cell: i32) {
        if self.hints.contains(&cell) {
            return;
        }
        self.hints[self.next_hint] = cell;
        self.next_hint = (self.next_hint + 1) % HINTS;
    }

    fn blocked(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        held: HeldBody,
        exempt: Exempt,
        hinted: bool,
        votes: &mut Option<u32>,
    ) -> Result<bool, CheckError> {
        let volumes = worlds.bodies.body_volumes(held.body)?;
        if hinted && matches!(exempt, Exempt::Never | Exempt::Studded) {
            if let Some(hit) =
                worlds
                    .bodies
                    .first_hinted_overlap(volumes, held.pose, query.moving, &self.hints)?
            {
                if matches!(exempt, Exempt::Never) || !Self::stud_joins_hit(worlds, query, hit)? {
                    return Ok(true);
                }
            }
        }
        let overlapping = worlds.bodies.first_overlapping_cell(
            volumes,
            held.pose,
            query.moving,
            &mut self.scan,
            &mut self.hit,
        )?;
        if overlapping != NO_OVERLAP {
            self.remember(overlapping);
            let zoned = match exempt {
                Exempt::Never => false,
                Exempt::Studded if !Self::stud_joins_hit(worlds, query, self.hit)? => {
                    return Ok(true);
                }
                Exempt::Always if hinted && !self.hit_pair_joins(worlds, query)? => {
                    return Ok(true);
                }
                Exempt::Always | Exempt::Studded => self.zones(worlds, query, held)? > 0,
                Exempt::Mated { bridges } if votes.is_some() => {
                    self.voted(worlds, query, bridges, votes)? > 0
                        && self.zones(worlds, query, held)? > 0
                }
                Exempt::Mated { bridges } => {
                    self.zones(worlds, query, held)? > 0
                        && self.voted(worlds, query, bridges, votes)? > 0
                }
            };
            let blocking = if zoned {
                let mut hit = OverlapHit {
                    instance: UNWRITTEN,
                    ..OverlapHit::default()
                };
                let cell = worlds.bodies.blocking_cell(held, query.moving, &mut hit)?;
                if cell != NO_OVERLAP {
                    self.hit = hit;
                }
                cell
            } else {
                overlapping
            };
            if blocking != NO_OVERLAP {
                if !hinted {
                    worlds.bodies.name_blocker(
                        held,
                        blocking as usize,
                        zoned,
                        query.moving,
                        &mut self.hit,
                    )?;
                }
                return Ok(true);
            }
        }
        let mut hit = OverlapHit::default();
        if worlds.bodies.pushes_in(held, query.moving, &mut hit)? {
            self.hit = hit;
            return Ok(true);
        }
        Ok(false)
    }

    fn hit_pair_joins(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
    ) -> Result<bool, CheckError> {
        let hit = self.hit;
        let instance = hit.candidate_instance as u32;
        if worlds.solver.joins_part(
            query.solver_part,
            query.pose,
            instance,
            PartnerFilter::of(hit.owner, hit.instance),
        )? {
            return Ok(true);
        }
        let mut named = query
            .plugin_mates
            .iter()
            .chain(self.slanted.iter().map(|(mate, _)| mate));
        if named.any(|mate| {
            mate.held_instance == instance
                && mate.owner == hit.owner as u32
                && mate.instance == hit.instance as u32
        }) {
            return Ok(true);
        }
        if Self::stud_joins_hit(worlds, query, hit)? {
            return Ok(true);
        }
        self.gather(worlds.solver, query, Mates::NamingParts)?;
        let part = query.solver_part;
        let facts = worlds.solver.facts(part).unwrap_or_default();
        for mate in self.mates.iter().filter(|mate| mate.partner == hit.owner) {
            let fact = fact_of(facts, part, mate.connector)?;
            if mate
                .spanned
                .is_some_and(|spanned| spans_hit(hit, &engagement(&fact, &spanned, worlds.shapes)))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn stud_joins_hit(
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        hit: OverlapHit,
    ) -> Result<bool, CheckError> {
        let shapes = worlds.shapes;
        let theirs = worlds.bodies.placed_part_box(hit.owner, hit.instance);
        Ok(worlds.solver.studs_mate_with(
            query.solver_part,
            query.pose,
            hit.owner,
            |stud, fact, classes| spans_hit(hit, &stud_engagement(stud, fact, classes, shapes)),
            |stud, fact, classes| {
                fact.instance == hit.candidate_instance
                    && theirs.as_ref().is_some_and(|theirs| {
                        holds_the_line(theirs, &stud_engagement(stud, fact, classes, shapes))
                    })
            },
        )?)
    }

    fn gather(
        &mut self,
        solver: &mut ConnectionSolver,
        query: &CheckQuery<'_>,
        which: Mates,
    ) -> Result<(), CheckError> {
        let mates = &mut self.mates;
        mates.clear();
        solver.mates(
            query.solver_part,
            query.pose,
            which,
            |_, run, classes| match run {
                MateRun::Studs(studs) => mates.extend(studs.iter().map(|stud| {
                    Mate {
                        connector: stud.connector,
                        partner: stud.partner.0 as i32,
                        partner_instance: ANY_INSTANCE,
                        spanned: Some(Spanned {
                            partner_shape: classes
                                .member(stud.partner_class)
                                .map_or(u32::MAX, |(shape, _)| shape),
                            offset: stud.offset,
                            axis: stud.axis.code(),
                            at: stud.at,
                            partner_at: stud.partner_at,
                        }),
                    }
                })),
                MateRun::Sparse(rows) => mates.extend(rows.iter().map(|row| {
                    Mate {
                        connector: row.connector,
                        partner: row.partner_owner,
                        partner_instance: row.partner_instance,
                        spanned: Some(Spanned {
                            partner_shape: classes
                                .member(row.partner_class)
                                .map_or(u32::MAX, |(shape, _)| shape),
                            offset: row.offset,
                            axis: row.axis,
                            at: row.at,
                            partner_at: row.partner_at,
                        }),
                    }
                })),
            },
        )?;
        Ok(())
    }

    fn zones(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        held: HeldBody,
    ) -> Result<usize, CheckError> {
        self.gather(worlds.solver, query, Mates::All)?;
        let part = query.solver_part;
        let facts = worlds.solver.facts(part).unwrap_or_default();
        self.rows.clear();
        self.joints.restart();
        for mate in &self.mates {
            let fact = fact_of(facts, part, mate.connector)?;
            let engaged = mate
                .spanned
                .filter(|spanned| !sphere_mate(&fact, spanned, worlds.shapes))
                .map(|spanned| engagement(&fact, &spanned, worlds.shapes));
            let joint = self.joints.of(
                mate.partner,
                fact.instance,
                mate.partner_instance,
                engaged.as_ref(),
            );
            self.rows.push(MateRow {
                partner: mate.partner,
                instance: fact.instance,
                partner_instance: mate.partner_instance,
                joint,
                male: fact.gender == Gender::Male,
                engaged,
                whole: mate
                    .spanned
                    .is_some_and(|spanned| sphere_mate(&fact, &spanned, worlds.shapes)),
                slanted: None,
            });
        }
        for mate in query.plugin_mates {
            let joint = self.joints.fresh();
            self.rows.push(MateRow {
                partner: mate.owner as i32,
                instance: mate.held_instance as i32,
                partner_instance: mate.instance as i32,
                joint,
                male: true,
                engaged: None,
                whole: false,
                slanted: None,
            });
        }
        for (mate, slanted) in &self.slanted {
            let joint = self.joints.fresh();
            self.rows.push(MateRow {
                partner: mate.owner as i32,
                instance: mate.held_instance as i32,
                partner_instance: mate.instance as i32,
                joint,
                male: true,
                engaged: None,
                whole: false,
                slanted: Some(*slanted),
            });
        }
        let joints = self.joints.total as usize;
        Ok(worlds.bodies.collect_zones(held, &self.rows, joints)?)
    }

    fn support(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
    ) -> Result<(Support, u32), CheckError> {
        self.gather(worlds.solver, query, Mates::All)?;
        let part = query.solver_part;
        let facts = worlds.solver.facts(part).unwrap_or_default();
        let mut carried = query.pose.y_plates == query.table_y_plates || !self.slanted.is_empty();
        let mut presses_up = false;
        self.joints.restart();
        for mate in &self.mates {
            let fact = fact_of(facts, part, mate.connector)?;
            let engaged = mate
                .spanned
                .filter(|spanned| !sphere_mate(&fact, spanned, worlds.shapes))
                .map(|spanned| engagement(&fact, &spanned, worlds.shapes));
            self.joints.of(
                mate.partner,
                fact.instance,
                mate.partner_instance,
                engaged.as_ref(),
            );
            match fact.facing {
                Facing::LowestDown => carried = true,
                Facing::Toward(Axis::PosY) => presses_up = true,
                Facing::Toward(axis) if usize::from(axis.code() >> 1) != UP => carried = true,
                Facing::Toward(_) | Facing::Free => {}
            }
        }
        for _ in 0..query.plugin_mates.len() + self.slanted.len() {
            self.joints.fresh();
        }
        let support = if !carried {
            Support::Hangs
        } else if presses_up {
            Support::RestsPressingUp
        } else {
            Support::Rests
        };
        Ok((support, self.joints.total))
    }

    fn foot(
        &mut self,
        worlds: &mut CheckWorlds<'_>,
        query: &CheckQuery<'_>,
        checked: &mut Checked,
        votes: &mut Option<u32>,
    ) -> Result<(), CheckError> {
        let (y, table) = (query.pose.y_plates, query.table_y_plates);
        checked.footing = if y < table {
            Footing::BelowTable
        } else if checked.blocked {
            Footing::Nothing
        } else if votes.is_some_and(|counted| counted > 0) {
            Footing::Mated
        } else if y == table {
            Footing::Table
        } else if self.voted(worlds, query, true, votes)? > 0 {
            Footing::Mated
        } else {
            let rest = worlds.rests.rests(
                query.rest_part,
                query.pose,
                excepted(query.moving),
                &mut self.owners,
            )?;
            checked.footed_by = self
                .owners
                .first()
                .map_or(NO_PLACEMENT, |owner| owner.0 as i32);
            match rest {
                Rest::Rests => Footing::Loose,
                Rest::Tips => Footing::Tips,
                Rest::Untouched => Footing::Nothing,
            }
        };
        checked.accepted = checked.footing.accepts();
        Ok(())
    }
}
