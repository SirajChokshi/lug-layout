use std::collections::BTreeMap;
use std::ops::Range;
use std::rc::Rc;

use brick_connect::{FaceSection, SnapShape, AXLE, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::bridge::{group_member, GROUP_FRAME, GROUP_HELD};
use brick_layout::check::{
    CheckOp, CheckQuery, CheckWorlds, Checked, Checker, HeldPins, PluginMate,
};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::stud_clearance::StudSolids;
use brick_layout::technic_fit::{TechnicSet, NO_TECHNIC_ITEM};
use brick_layout::units::{PLATE_SIXTEENTHS as PLATE, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS as CELL};
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::{
    Axis, Block, Bridge, ConnectorId, FlatTop, Gender, LatticePose, LayoutPlugin, LayoutPlugins,
    PartKey, PlacedFace, PlacementId, PluginRefusal, Probes, Proposals, QuarterTurn, RecordFace,
    Region, Rest, RestFaces, World, WorldView,
};
use brick_plugin::{Described, Descriptor, PluginId, Registry};

pub const TABLE: i32 = 0;
pub const HALF: i32 = CELL / 2;
pub const STUD: u16 = 0;
pub const TUBE: u16 = 1;
pub const PIN: u16 = 2;
pub const HOLE: u16 = 3;
pub const CROSS: u16 = 4;
pub const CROSS_HOLE: u16 = 5;
pub const PEG: i32 = 6 * SIXTEENTHS_PER_LDU;
const HOLE_HEIGHT: i32 = 12 * SIXTEENTHS_PER_LDU;
pub const PIN_LENGTH: i32 = 20 * SIXTEENTHS_PER_LDU;
const TONGUE: i32 = 3 * SIXTEENTHS_PER_LDU;
const ITEM: u32 = 0;
const HELD: PlacementId = PlacementId(1 << 30);

pub type Point = [i32; 3];

#[derive(Clone, Copy)]
struct End {
    at: Point,
    out: i32,
    instance: i32,
}

#[derive(Clone, Default)]
pub struct Part {
    cells: BTreeMap<([i32; 2], i32), (Block, bool)>,
    pub connectors: Vec<SolverConnector>,
    ends: Vec<End>,
    pub from: Point,
    pub instance: i32,
}

impl Part {
    pub fn fill(&mut self, low: Point, high: Point, flat: bool) {
        let [low, high] = [low, high].map(|corner| plus(corner, self.from));
        let columns = |d: usize| low[d].div_euclid(CELL)..=(high[d] - 1).div_euclid(CELL);
        for (cell_x, cell_z) in columns(0).flat_map(|x| columns(2).map(move |z| (x, z))) {
            let clip = |at: Point| {
                [at[0] - cell_x * CELL, at[2] - cell_z * CELL].map(|along| along.clamp(0, CELL))
            };
            let ([x0, z0], [x1, z1]) = (clip(low), clip(high));
            let made = Block {
                cell_x,
                cell_z,
                across: [x0, z0, x1, z1],
                bottom: low[1],
                top: high[1],
            };
            let cell = self.cells.entry(([cell_x, cell_z], self.instance));
            let (kept, flat_top) = cell.or_insert((made, flat));
            if made.top > kept.top {
                *flat_top = flat;
            }
            let [a, b, c, d] = kept.across;
            kept.across = [a.min(x0), b.min(z0), c.max(x1), d.max(z1)];
            kept.bottom = kept.bottom.min(made.bottom);
            kept.top = kept.top.max(made.top);
        }
    }

    pub fn joint(&mut self, origin: Point, axis: Axis, shape: u16) {
        self.connectors.push(SolverConnector {
            origin: plus(origin, self.from),
            axis: axis.code(),
            gender: [Gender::Male, Gender::Female][usize::from(shape % 2)],
            source: 1,
            status: 0,
            instance: self.instance,
            shape,
        });
    }

    pub fn slab(&mut self, x: Range<i32>, z: Range<i32>, plates: i32) {
        let low = [x.start * CELL, 0, z.start * CELL];
        self.fill(low, [x.end * CELL, plates * PLATE, z.end * CELL], true);
    }

    pub fn side_holes(&mut self, x: i32, z: i32) {
        self.joint([x - HALF, HOLE_HEIGHT, z], Axis::NegX, HOLE);
        self.joint([x + HALF, HOLE_HEIGHT, z], Axis::PosX, HOLE);
    }

    pub fn peg(&mut self) {
        let low = [0, HOLE_HEIGHT - PEG, HALF - PEG];
        self.fill(low, [2 * CELL, HOLE_HEIGHT + PEG, HALF + PEG], false);
        self.joint([CELL, HOLE_HEIGHT, HALF], Axis::PosX, PIN);
        self.joint([CELL, HOLE_HEIGHT, HALF], Axis::NegX, PIN);
    }

    pub fn post(&mut self, at: i32, round: i32, shape: u16) {
        let (low, high) = (at - round, at + round);
        self.fill([low, 0, low], [high, 2 * PIN_LENGTH, high], false);
        self.joint([at, PIN_LENGTH, at], Axis::PosY, shape);
        self.joint([at, PIN_LENGTH, at], Axis::NegY, shape);
    }

    pub fn track(&mut self, x: Range<i32>, z: i32) {
        for (x, out) in [(x.start * CELL, -1), (x.end * CELL, 1)] {
            let tip = x + out * TONGUE;
            let low = [x.min(tip), 0, z - PEG];
            self.fill(low, [x.max(tip), PLATE, z + PEG], false);
            self.ends.push(End {
                at: plus([x, 0, z], self.from),
                out,
                instance: self.instance,
            });
        }
    }

    pub fn instances(&self) -> Range<i32> {
        let last = self.cells.keys().map(|&(_, instance)| instance).max();
        0..last.unwrap() + 1
    }

    pub fn solids(&self, pose: LatticePose) -> Vec<Solid> {
        let turned = LatticePose::new(0, 0, 0, pose.turn);
        let solid = |(&(column, instance), (block, _)): (&([i32; 2], i32), &(Block, bool))| {
            let [x0, z0, x1, z1] = block.across.map(|along| along - HALF);
            let (a, b) = (lifted(turned, [x0, 0, z0]), lifted(turned, [x1, 0, z1]));
            let [x, up, z] = lifted(pose, [middle(column[0]), 0, middle(column[1])]);
            let column = [x, z].map(|at| at.div_euclid(CELL));
            let middle = [middle(column[0]), up, middle(column[1])];
            let across = |of: fn(i32, i32) -> i32, y| [of(a[0], b[0]), y, of(a[2], b[2])];
            Solid {
                column,
                instance,
                low: plus(middle, across(i32::min, block.bottom)),
                high: plus(middle, across(i32::max, block.top)),
            }
        };
        self.cells.iter().map(solid).collect()
    }
}

pub struct Solid {
    pub column: [i32; 2],
    pub instance: i32,
    pub low: Point,
    pub high: Point,
}

impl Solid {
    pub fn meets(&self, other: &Solid) -> bool {
        (0..3).all(|d| self.low[d] < other.high[d] && other.low[d] < self.high[d])
    }
}

pub fn extent<'a>(solids: impl Iterator<Item = &'a Solid>) -> [Point; 2] {
    bounds(solids.flat_map(|solid| [solid.low, solid.high])).unwrap()
}

fn bounds(points: impl Iterator<Item = Point>) -> Option<[Point; 2]> {
    points.map(|at| [at, at]).reduce(|[low, high], [at, _]| {
        let low = [0, 1, 2].map(|d| low[d].min(at[d]));
        [low, [0, 1, 2].map(|d| high[d].max(at[d]))]
    })
}

pub fn middle(cell: i32) -> i32 {
    cell * CELL + HALF
}

fn plus(a: Point, b: Point) -> Point {
    [0, 1, 2].map(|d| a[d] + b[d])
}

pub fn lifted(pose: LatticePose, [x, y, z]: Point) -> Point {
    let (x, z) = (0..pose.turn.index()).fold((x, z), |(x, z), _| (z, -x));
    let [to_x, to_z] = [pose.x, pose.z].map(|along| along * SIXTEENTHS_PER_LDU);
    [x + to_x, y + pose.y_plates * PLATE, z + to_z]
}

fn volume_pose(pose: LatticePose) -> VolumePose {
    VolumePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

pub struct Edge {
    pub faces: usize,
    pub out: i32,
    pub plane: i32,
    pub at: i32,
    pub height: [i32; 2],
    pub run: [i32; 2],
    pub corner: [bool; 2],
    pub owner: i32,
}

pub fn edges(part: &Part, pose: LatticePose, owner: i32, above: i32) -> Vec<Edge> {
    let mut feet = part.solids(pose);
    let [low, _] = extent(feet.iter());
    feet.retain(|solid| solid.low[1] == low[1] && solid.high[1] > above);
    if feet.is_empty() {
        return Vec::new();
    }
    let [near, far] = extent(feet.iter());
    let covered = |at: Point| {
        let covers = |d: usize, foot: &Solid| foot.low[d] <= at[d] && at[d] < foot.high[d];
        feet.iter().any(|foot| covers(0, foot) && covers(2, foot))
    };
    let mut edges = Vec::new();
    for (foot, (faces, out)) in feet
        .iter()
        .flat_map(|foot| [(0, 1), (0, -1), (2, 1), (2, -1)].map(|side| (foot, side)))
    {
        let plane = if out > 0 { foot.high } else { foot.low }[faces];
        let along = foot.low[2 - faces]..foot.high[2 - faces];
        let outline = if out > 0 { far } else { near }[faces];
        let ends = [near[2 - faces], far[2 - faces]];
        for at in along.step_by(SIXTEENTHS_PER_LDU as usize) {
            let mut outside = [at; 3];
            outside[faces] = plane.min(plane + out * SIXTEENTHS_PER_LDU);
            if !covered(outside) {
                let run = [at, at + SIXTEENTHS_PER_LDU];
                edges.push(Edge {
                    faces,
                    out,
                    plane,
                    at,
                    height: [foot.low[1], foot.high[1]],
                    run,
                    corner: run.map(|end| plane == outline && ends.contains(&end)),
                    owner,
                });
            }
        }
    }
    edges.sort_unstable_by_key(|edge| (edge.faces, edge.out, edge.plane, edge.at));
    for run in edges.chunk_by_mut(|a, b| {
        (a.faces, a.out, a.plane) == (b.faces, b.out, b.plane) && b.at <= a.run[1]
    }) {
        let whole = [run[0].at, run[run.len() - 1].run[1]];
        run.iter_mut().for_each(|edge| edge.run = whole);
    }
    edges
}

struct FacingHoles;

impl Described for FacingHoles {
    fn descriptor(&self) -> Descriptor {
        Descriptor::new(PluginId::new("pins"), 1)
    }
}

impl LayoutPlugin for FacingHoles {
    fn load(&mut self, _part: PartKey, _faces: &[RecordFace]) -> Result<(), PluginRefusal> {
        Ok(())
    }

    fn unload(&mut self, _part: PartKey) {}

    fn bridge(&self) -> Option<&dyn Bridge> {
        Some(self)
    }
}

impl Bridge for FacingHoles {
    fn propose(&self, _: &WorldView<'_>, _: Region, _: &mut Proposals, _: &mut Probes) {}

    fn count(&self, world: &WorldView<'_>, near: Region, _: &mut Probes) -> Option<u32> {
        let held = world.held.as_ref()?;
        let mut placed = Vec::new();
        world.connectors.in_region(&near, &mut placed);
        let carried = held.carried.iter().flat_map(|member| {
            let at = member.at(held.pose);
            let faces = member.faces.iter();
            faces.filter_map(move |face| PlacedFace::posed(member.placement, at?, face))
        });
        let facing = |mine: PlacedFace| {
            let theirs = placed.iter().filter(|face| face.origin == mine.origin);
            let facing = theirs.filter(|face| face.axis == mine.axis.opposite());
            facing.count() as u32
        };
        Some(held.posed().chain(carried).map(facing).sum())
    }
}

fn shapes() -> [SnapShape; 6] {
    let shape = |code, caps, slide, length| {
        let size = 6.0;
        let section = FaceSection { code, size, length };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    [
        shape(ROUND, CAP_ROOT, false, 4.0),
        shape(ROUND, CAP_FAR, false, 4.0),
        shape(ROUND, 0, true, 20.0),
        shape(ROUND, 0, true, 20.0),
        shape(AXLE, 0, true, 20.0),
        shape(AXLE, 0, true, 20.0),
    ]
}

pub struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    world: World,
    plugins: LayoutPlugins,
    proposals: Proposals,
    probes: Probes,
    shapes: [SnapShape; 6],
    parts: Rc<Vec<Part>>,
    pub placed: Vec<Placed>,
    pub laid: Vec<Placed>,
    pub held: PartKey,
    pub lifted: Vec<Placed>,
    pub group: Vec<Placed>,
    pub revision: u32,
}

impl Scene {
    pub fn of(parts: Rc<Vec<Part>>) -> Self {
        let mut registry: Registry<dyn LayoutPlugin> = Registry::new();
        registry.add(Box::new(FacingHoles)).unwrap();
        let mut scene = Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies: BodyWorld::default(),
            rests: RestFaces::default(),
            world: World::default(),
            plugins: LayoutPlugins::new(registry.seal().unwrap()),
            proposals: Proposals::default(),
            probes: Probes::default(),
            shapes: shapes(),
            parts: Rc::clone(&parts),
            placed: Vec::new(),
            laid: Vec::new(),
            held: PartKey(0),
            lifted: Vec::new(),
            group: Vec::new(),
            revision: 0,
        };
        scene.bodies.name_item(ITEM, &[]);
        for (key, part) in (0..).zip(parts.iter()) {
            scene.load(key, part);
        }
        scene
    }

    pub fn afresh(&self) -> Self {
        let mut scene = Self::of(Rc::clone(&self.parts));
        self.standing().for_each(|&placed| scene.stand_as(placed));
        scene.laid.clone_from(&self.laid);
        scene.held = self.held;
        scene.carry(self.group.clone());
        scene
    }

    pub fn part(&self, key: PartKey) -> &Part {
        &self.parts[key.0 as usize]
    }

    fn load(&mut self, key: u64, part: &Part) {
        let mut parts = CellParts::default();
        let mut columns: BTreeMap<[i32; 2], [i32; 2]> = BTreeMap::new();
        for (&(at, instance), (block, _)) in &part.cells {
            let [low, high] = columns.entry(at).or_insert_with(|| {
                parts.start.push(parts.instance.len() as u32);
                [block.bottom, block.top]
            });
            (*low, *high) = (block.bottom.min(*low), block.top.max(*high));
            parts.instance.push(instance);
            parts.cell_box.push(block.across);
            parts.height_box.push([block.bottom, block.top]);
        }
        parts.start.push(parts.instance.len() as u32);
        let ldu = |end: usize| {
            let ends = columns.values().map(move |column| column[end]);
            ends.map(|end| end.div_euclid(SIXTEENTHS_PER_LDU)).collect()
        };
        let volumes = LocalVolumes {
            cell_x: columns.keys().map(|at| at[0]).collect(),
            cell_z: columns.keys().map(|at| at[1]).collect(),
            bottom_ldu: ldu(0),
            top_ldu: ldu(1),
            parts_at: (0..columns.len() as i32).collect(),
            parts: Rc::new(parts),
            turn: 0,
            sixteenths_up: 0,
        };
        self.bodies.load_volumes(key, volumes).unwrap();
        let solids = part.solids(along_x(0, 0));
        let boxes = part.instances().map(|instance| {
            let own = solids.iter().filter(|solid| solid.instance == instance);
            let [low, high] = extent(own);
            [low[0], low[1], low[2], high[0], high[1], high[2]]
        });
        let body = Body {
            volumes: key,
            boxes: boxes.collect(),
            technic: TechnicSet {
                item_of_instance: part.instances().map(|_| NO_TECHNIC_ITEM).collect(),
                feature_start: vec![0],
                ..TechnicSet::default()
            },
            studs: StudSolids {
                line_start: vec![0],
                ..StudSolids::default()
            },
            ..Body::default()
        };
        self.bodies.load_body(key, body).unwrap();
        let blocks: Vec<Block> = part.cells.values().map(|&(block, _)| block).collect();
        let flat = part.cells.values().filter(|(_, flat)| *flat);
        let tops = flat.map(|&(block, _)| FlatTop {
            cell_x: block.cell_x,
            cell_z: block.cell_z,
            top: block.top,
        });
        let key = PartKey(key);
        self.rests
            .load(key, &tops.collect::<Vec<_>>(), &blocks)
            .unwrap();
        let made = &part.connectors;
        let before = |instance| made.partition_point(|made| made.instance < instance) as u32;
        let starts: Vec<u32> = (0..=part.instances().end).map(before).collect();
        self.solver
            .load(key, made, &starts, false, &self.shapes)
            .unwrap();
        let holes = (0..).zip(made).filter(|(_, made)| made.shape == HOLE);
        let faces = holes.map(|(connector, made)| RecordFace {
            connector: ConnectorId(connector),
            gender: made.gender,
            axis: Axis::from_code(made.axis).unwrap(),
            origin: made.origin,
            shape: self.shapes[usize::from(HOLE)].clone(),
        });
        self.world
            .load_part(key, &faces.collect::<Vec<_>>())
            .unwrap();
    }

    pub fn standing(&self) -> impl Iterator<Item = &Placed> {
        let stands = |placed: &&Placed| !self.lifted.contains(placed);
        self.placed.iter().filter(stands)
    }

    pub fn stand(&mut self, part: PartKey, pose: LatticePose) {
        let owner = self.revision as i32;
        self.stand_as(Placed { owner, part, pose });
    }

    fn stand_as(&mut self, placed: Placed) {
        let Placed { owner, part, pose } = placed;
        self.revision += 1;
        self.solver.insert(placed).unwrap();
        let at = volume_pose(pose);
        self.bodies.add(owner, part.0, at, ITEM).unwrap();
        self.show(placed);
        self.placed.push(placed);
    }

    pub fn take_away(&mut self, at: usize) {
        let gone = self.placed.swap_remove(at);
        self.revision += 1;
        self.solver.remove(gone).unwrap();
        self.bodies.remove(gone.owner).unwrap();
        self.hide(gone);
    }

    fn show(&mut self, Placed { owner, part, pose }: Placed) {
        let placement = PlacementId(owner as u32);
        self.rests.insert(placement, part, pose).unwrap();
        self.world.place(placement, part, pose).unwrap();
    }

    fn hide(&mut self, placed: Placed) {
        let placement = PlacementId(placed.owner as u32);
        self.rests.remove(placement).unwrap();
        self.world.unplace(placement).unwrap();
    }

    pub fn carry(&mut self, group: Vec<Placed>) -> Vec<Placed> {
        let id = |at: u32| at.checked_sub(1).map_or(GROUP_FRAME, group_member);
        for at in 0..self.group.len() as u32 {
            self.world.unplace(id(at)).unwrap();
        }
        for (at, Placed { part, pose, .. }) in (0..).zip(&group) {
            self.world.place(id(at), *part, *pose).unwrap();
        }
        self.held = group.first().map_or(self.held, |grabbed| grabbed.part);
        std::mem::replace(&mut self.group, group)
    }

    pub fn lift(&mut self, lifted: Vec<Placed>) -> Vec<Placed> {
        let before = std::mem::take(&mut self.lifted);
        before.iter().for_each(|&placed| self.show(placed));
        self.solver.withdrawn_until_next_edit();
        if !lifted.is_empty() {
            self.solver.withdraw(&lifted).unwrap();
        }
        let owners = lifted.iter().map(|placed| placed.owner);
        self.bodies.withhold(owners);
        lifted.iter().for_each(|&placed| self.hide(placed));
        self.lifted = lifted;
        before
    }

    pub fn worlds(&mut self) -> CheckWorlds<'_> {
        CheckWorlds {
            solver: &mut self.solver,
            bodies: &mut self.bodies,
            rests: &mut self.rests,
            world: &self.world,
            plugins: &self.plugins,
            proposals: &mut self.proposals,
            probes: &mut self.probes,
            shapes: &self.shapes,
        }
    }

    pub fn pins(&self) -> Option<HeldPins> {
        let holes = self.standing().flat_map(|placed| {
            let made = self.part(placed.part).connectors.iter();
            let holes = made.filter(|made| made.shape == HOLE);
            holes.map(|hole| lifted(placed.pose, hole.origin))
        });
        let [min, max] = bounds(holes)?;
        let alone = self.group.is_empty();
        Some(HeldPins {
            placement: if alone { HELD } else { GROUP_HELD },
            part: self.held,
            near: Region { min, max },
        })
    }

    pub fn joins(&self, pose: LatticePose) -> Vec<PluginMate> {
        let ends = |key: PartKey, pose: LatticePose| {
            self.part(key).ends.iter().map(move |end| {
                let [at, to] = [0, end.out].map(|out| lifted(pose, plus(end.at, [out, 0, 0])));
                (end.instance as u32, at, plus(to, at.map(|along| -along)))
            })
        };
        let mut joins = Vec::new();
        for (held_instance, at, out) in ends(self.held, pose) {
            let all = self.standing().chain(&self.laid).flat_map(|placed| {
                let owner = placed.owner as u32;
                ends(placed.part, placed.pose).map(move |end| (owner, end))
            });
            let there: Vec<_> = all
                .filter(|&(_, (_, their_at, _))| their_at == at)
                .collect();
            let &[(owner, (instance, _, their_out))] = &there[..] else {
                continue;
            };
            if plus(out, their_out) == [0; 3] {
                joins.push(PluginMate {
                    held_instance,
                    owner,
                    instance,
                });
            }
        }
        joins
    }

    pub fn asked(&mut self, checker: &mut Checker, pose: LatticePose, op: CheckOp) -> Checked {
        let joins = self.joins(pose);
        let query = CheckQuery {
            solver_part: self.held,
            body: self.held.0,
            rest_part: self.held,
            pose,
            table_y_plates: TABLE,
            moving: None,
            plugin_votes: joins.len() as u32,
            plugin_mates: &joins,
            pins: self.pins(),
        };
        checker.check(&mut self.worlds(), &query, op).unwrap()
    }

    pub fn checked(&mut self, pose: LatticePose) -> Checked {
        let op = CheckOp::Cursor { support: true };
        self.asked(&mut Checker::default(), pose, op)
    }

    pub fn stands_on(&mut self, pose: LatticePose) -> Option<i32> {
        let mut owners = Vec::new();
        let rest = self.rests.rests(self.held, pose, None, &mut owners);
        (rest.unwrap() == Rest::Rests).then(|| owners[0].0 as i32)
    }
}

pub fn along_x(x: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(x, 0, y_plates, QuarterTurn::R0)
}

pub fn along_z(z: i32, y_plates: i32) -> LatticePose {
    LatticePose::new(0, z, y_plates, QuarterTurn::R0)
}
