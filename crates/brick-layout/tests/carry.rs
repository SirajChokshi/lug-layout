mod random;
mod random_parts;

use std::collections::{BTreeMap, BTreeSet};

use brick_connect::SnapShape;
use brick_layout::bodies::BodyWorld;
use brick_layout::carry::{carried, CarryItem, CarryLayer};
use brick_layout::edit_checks::{EditChecks, EditWorlds, Joints};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_layout::volume::VolumePose;
use brick_layout::{LatticePose, PartKey, QuarterTurn, RestFaces};
use random::Random;
use random_parts::{
    any_part, connector, faces, lies_on_studs, load, mates, part_of, posed, rests_of, shapes, Part,
    PartCell, FULL, HALF, HOLE, HOLE_HEIGHT, NEG_X, PIN, POS_X,
};

const SCENES: u64 = 1_500;
const TURNS: usize = 12;
const PARTS: usize = 6;
const OWNERS: i32 = 12;
const FIRST_LAID: i32 = 100;
const UNKNOWN: i32 = 77;
const RING_STEP: i32 = 5 * SIXTEENTHS_PER_LDU;
const ORIGIN: LatticePose = LatticePose {
    x: 0,
    y_plates: 0,
    z: 0,
    turn: QuarterTurn::R0,
};

type Seen = BTreeMap<&'static str, usize>;

fn note(seen: &mut Seen, what: &'static str, met: bool) {
    *seen.entry(what).or_default() += usize::from(met);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Solid {
    low: [i32; 3],
    high: [i32; 3],
}

fn solids(part: &Part, pose: LatticePose) -> Vec<Solid> {
    let rise = pose.y_plates * PLATE_SIXTEENTHS;
    let boxes = part.cells.iter().flat_map(|PartCell { cell, boxes, .. }| {
        boxes.iter().map(|b| {
            let corner = cell.map(|along| along * FULL);
            let a = posed(pose, [corner[0] + b[0], corner[1] + b[1]]);
            let c = posed(pose, [corner[0] + b[2], corner[1] + b[3]]);
            Solid {
                low: [a[0].min(c[0]), b[4] + rise, a[1].min(c[1])],
                high: [a[0].max(c[0]), b[5] + rise, a[1].max(c[1])],
            }
        })
    });
    boxes.collect()
}

fn enters(from: [i32; 2], to: [i32; 2], solid: &Solid) -> bool {
    let (mut first, mut last) = ([0, 1], [1, 1]);
    for (axis, up) in [(0, 0), (1, 2)] {
        let by = i64::from(to[axis] - from[axis]);
        let [near, far] = [solid.low[up], solid.high[up]].map(|edge| i64::from(edge - from[axis]));
        if by == 0 {
            if near >= 0 || far <= 0 {
                return false;
            }
            continue;
        }
        let [enter, leave] = if by > 0 {
            [[near, by], [far, by]]
        } else {
            [[-far, -by], [-near, -by]]
        };
        if enter[0] * first[1] > first[0] * enter[1] {
            first = enter;
        }
        if leave[0] * last[1] < last[0] * leave[1] {
            last = leave;
        }
    }
    first[0] * last[1] < last[0] * first[1]
}

fn covers(ring: &[[i32; 2]], solid: &Solid) -> bool {
    let corner_after = |i: usize| ring[(i + 1) % ring.len()];
    let narrow = ring.iter().all(|corner| corner[0] == ring[0][0])
        || ring.iter().all(|corner| corner[1] == ring[0][1]);
    if narrow || solid.low[0] >= solid.high[0] || solid.low[2] >= solid.high[2] {
        return false;
    }
    if (0..ring.len()).any(|i| enters(ring[i], corner_after(i), solid)) {
        return true;
    }
    let [x, z] = [0, 2].map(|d| i64::from(solid.low[d] + solid.high[d]));
    let crossings = (0..ring.len()).filter(|&i| {
        let [a, b] = [ring[i], corner_after(i)].map(|corner| corner.map(|v| 2 * i64::from(v)));
        let side = (x - a[0]) * (b[1] - a[1]) - (z - a[1]) * (b[0] - a[0]);
        (a[1] > z) != (b[1] > z) && (side < 0) == (b[1] > a[1])
    });
    crossings.count() % 2 == 1
}

struct Rails(Vec<i32>);

impl Joints for Rails {
    fn has_ends(&self, owner: i32) -> bool {
        self.0.contains(&owner)
    }

    fn partners(&mut self, _owner: i32, _pose: LatticePose, out: &mut Vec<i32>) {
        out.clone_from(&self.0);
    }
}

#[derive(Clone, Debug)]
struct Laid {
    studs: Option<i32>,
    rings: Vec<Vec<[i32; 2]>>,
    undersides: Vec<i32>,
    tops: Vec<i32>,
}

impl Laid {
    fn over(&self, solid: &Solid, heights: &[i32], height: i32) -> bool {
        heights.contains(&height)
            && solid.low[1] < solid.high[1]
            && self.rings.iter().any(|ring| covers(ring, solid))
    }

    fn layer(&self) -> CarryLayer {
        let ldu = |v: i32| f64::from(v) / f64::from(SIXTEENTHS_PER_LDU);
        CarryLayer {
            connector_owner: self.studs,
            rings: self
                .rings
                .iter()
                .map(|ring| ring.iter().flatten().map(|&v| ldu(v)).collect())
                .collect(),
            undersides: self.undersides.iter().map(|&v| ldu(v)).collect(),
            tops: self.tops.iter().map(|&v| ldu(v)).collect(),
        }
    }
}

#[derive(Default)]
struct Ties {
    under: BTreeMap<CarryItemKey, BTreeSet<CarryItemKey>>,
    joints: BTreeMap<CarryItemKey, BTreeSet<(CarryItemKey, bool)>>,
}

type CarryItemKey = (u8, i32);

fn key(item: CarryItem) -> CarryItemKey {
    match item {
        CarryItem::Model(owner) => (0, owner),
        CarryItem::Layer(index) => (1, index as i32),
        CarryItem::Free => (2, 0),
    }
}

struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    checks: EditChecks,
    shapes: [SnapShape; 6],
    parts: Vec<Part>,
    middle: LatticePose,
    stood: Vec<Placed>,
    laid: Vec<Laid>,
    laid_studs: Vec<Placed>,
}

impl Scene {
    fn any(random: &mut Random) -> Self {
        let mut scene = Self::of((0..PARTS).map(|_| any_part(random)).collect());
        let [x, z] = [0; 2].map(|_| random.among(&[0, 0, 640, -640, 320, -320]));
        scene.middle = LatticePose::new(x, z, 0, QuarterTurn::R0);
        for owner in 0..OWNERS {
            if random.below(4) > 0 {
                scene.stand_any(random, owner);
            }
        }
        for _ in 0..random.below(4) {
            scene.lay_any(random);
        }
        scene
    }

    fn of(parts: Vec<Part>) -> Self {
        let mut solver = ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]);
        let mut bodies = BodyWorld::default();
        bodies.name_item(0, &[1]);
        load(&parts, &mut solver, &mut bodies);
        Self {
            solver,
            bodies,
            rests: rests_of(&parts),
            checks: EditChecks::default(),
            shapes: shapes(),
            parts,
            middle: ORIGIN,
            stood: Vec::new(),
            laid: Vec::new(),
            laid_studs: Vec::new(),
        }
    }

    fn any_seat(&self, random: &mut Random) -> Option<(PartKey, LatticePose)> {
        let near = match random.below(3) {
            0 => *self.stood.last()?,
            _ => *self.stood.get(random.below(self.stood.len() + 1))?,
        };
        let part = PartKey(random.below(PARTS) as u64);
        let turn = random.among(&QuarterTurn::ALL);
        let at = LatticePose { turn, ..ORIGIN };
        let [x, y, z] = if random.below(3) == 0 {
            let (own, theirs) = (
                solids(&self.parts[part.0 as usize], at),
                solids(part_of(&self.parts, near), near.pose),
            );
            let own = own.get(random.below(own.len() + 1))?;
            let theirs = theirs.get(random.below(theirs.len() + 1))?;
            [
                theirs.low[0] - own.low[0],
                theirs.high[1] - own.low[1],
                theirs.low[2] - own.low[2],
            ]
        } else {
            let own = faces(&self.parts[part.0 as usize], at);
            let theirs = faces(part_of(&self.parts, near), near.pose);
            let own = own.get(random.below(own.len() + 1))?;
            let theirs = theirs.get(random.below(theirs.len() + 1))?;
            [0, 1, 2].map(|d| theirs.at[d] - own.at[d])
        };
        let to_stud = |along: i32| along.div_euclid(FULL) * STUD_LDU;
        let y = y.div_euclid(PLATE_SIXTEENTHS);
        let pose = LatticePose::new(to_stud(x), to_stud(z), y, turn);
        let held = Placed {
            owner: UNKNOWN,
            part,
            pose,
        };
        let sits = self.under(held).next().is_some()
            || !mates(&self.parts, &self.shapes, held, &self.stood).is_empty();
        (sits || random.below(8) == 0).then_some((part, pose))
    }

    fn stand_any(&mut self, random: &mut Random, owner: i32) {
        let seat = match random.below(5) {
            0 => None,
            _ => (0..20).find_map(|_| self.any_seat(random)),
        };
        let (part, pose) = seat.unwrap_or_else(|| {
            let along = [-3, -2, -1, 0, 1, 2, 3].map(|studs| studs * STUD_LDU);
            let pose = LatticePose::new(
                self.middle.x + random.among(&along),
                self.middle.z + random.among(&along),
                random.among(&[0, 0, 0, 1, 3]),
                random.among(&QuarterTurn::ALL),
            );
            (PartKey(random.below(PARTS) as u64), pose)
        });
        self.stand(Placed { owner, part, pose });
    }

    fn stand(&mut self, placed: Placed) {
        let Placed { owner, part, pose } = placed;
        let at = VolumePose {
            x: pose.x,
            z: pose.z,
            y_plates: pose.y_plates,
            rot: pose.turn.index(),
        };
        self.solver.insert(placed).unwrap();
        self.bodies.add(owner, part.0, at, 0).unwrap();
        self.stood.push(placed);
    }

    fn take(&mut self, owner: i32) {
        if let Some(at) = self.stood.iter().position(|placed| placed.owner == owner) {
            self.solver.remove(self.stood.remove(at)).unwrap();
            self.bodies.remove(owner).unwrap();
        }
    }

    fn lay_any(&mut self, random: &mut Random) {
        let (mut undersides, mut tops) = (Vec::new(), Vec::new());
        let mut corner = [0, 0];
        for _ in 0..2 {
            let Some(&near) = self.stood.get(random.below(self.stood.len() + 1)) else {
                continue;
            };
            let around = solids(part_of(&self.parts, near), near.pose);
            if let Some(solid) = around.get(random.below(around.len() + 1)) {
                corner = [solid.low[0], solid.low[2]];
                if random.below(2) == 0 {
                    undersides.push(solid.high[1]);
                } else {
                    tops.push(solid.low[1]);
                }
            }
        }
        undersides.push(random.among(&[0, 0, PLATE_SIXTEENTHS, 3 * PLATE_SIXTEENTHS]));
        tops.push(random.among(&[1, 2, 4]) * PLATE_SIXTEENTHS);
        let rings = (0..random.among(&[0, 1, 1, 1, 1, 2]))
            .map(|_| any_ring(random, corner))
            .collect();
        let studs = (random.below(3) > 0).then_some(FIRST_LAID + self.laid.len() as i32);
        if let (Some(owner), Some((part, pose))) = (
            studs.filter(|_| random.below(6) > 0),
            (0..20).find_map(|_| self.any_seat(random)),
        ) {
            let placed = Placed { owner, part, pose };
            self.solver.insert(placed).unwrap();
            self.laid_studs.push(placed);
        }
        self.laid.push(Laid {
            studs,
            rings,
            undersides,
            tops,
        });
    }

    fn lift_track(&mut self) {
        self.laid.clear();
        for placed in self.laid_studs.drain(..) {
            self.solver.remove(placed).unwrap();
        }
    }

    fn edit(&mut self, random: &mut Random) {
        let owner = random.below(OWNERS as usize) as i32;
        match random.below(6) {
            0 => self.take(owner),
            1 => {
                self.lift_track();
                for _ in 0..random.below(4) {
                    self.lay_any(random);
                }
            }
            2 => {
                let mut lifted = self.stood.clone();
                lifted.retain(|_| random.below(3) == 0);
                self.solver.withdraw(&lifted).unwrap();
                self.solver.withdrawn_until_next_edit();
            }
            _ => {
                self.take(owner);
                self.stand_any(random, owner);
            }
        }
    }

    fn under(&self, held: Placed) -> impl Iterator<Item = i32> + '_ {
        let own = solids(part_of(&self.parts, held), held.pose);
        let flush = move |other: &&Placed| {
            let theirs = solids(part_of(&self.parts, **other), other.pose);
            other.owner != held.owner
                && own.iter().any(|a| {
                    theirs.iter().any(|b| {
                        b.high[1] == a.low[1]
                            && [0, 2]
                                .iter()
                                .all(|&d| a.low[d].max(b.low[d]) < a.high[d].min(b.high[d]))
                    })
                })
        };
        self.stood.iter().filter(flush).map(|other| other.owner)
    }

    fn ties(&self) -> Ties {
        let mut ties = Ties::default();
        for (index, laid) in self.laid.iter().enumerate() {
            let mine = (1, index as i32);
            for other in &self.stood {
                let theirs = (0, other.owner);
                for solid in solids(part_of(&self.parts, *other), other.pose) {
                    if laid.over(&solid, &laid.undersides, solid.high[1]) {
                        ties.under.entry(mine).or_default().insert(theirs);
                    }
                    if laid.over(&solid, &laid.tops, solid.low[1]) {
                        ties.under.entry(theirs).or_default().insert(mine);
                    }
                }
            }
        }
        for held in &self.stood {
            let mine = (0, held.owner);
            let flush = self.under(*held).map(|owner| (0, owner));
            let mut under: BTreeSet<CarryItemKey> = flush.collect();
            let others = self.stood.iter().filter(|other| other.owner != held.owner);
            let lain_on = others
                .clone()
                .filter(|other| lies_on_studs(&self.parts, *held, **other));
            under.extend(lain_on.map(|other| (0, other.owner)));
            let joints = mates(&self.parts, &self.shapes, *held, &self.stood)
                .into_iter()
                .filter(|&(partner, _)| partner != held.owner)
                .map(|(partner, holding)| ((0, partner), holding));
            ties.joints.insert(mine, joints.collect());
            for laid in &self.laid_studs {
                let index = (1, laid.owner - FIRST_LAID);
                let on_top = |ties: &Ties| {
                    ties.under
                        .get(&index)
                        .is_some_and(|under| under.contains(&mine))
                };
                if (lies_on_studs(&self.parts, *held, *laid)
                    || !mates(&self.parts, &self.shapes, *held, &[*laid]).is_empty())
                    && !on_top(&ties)
                {
                    under.insert(index);
                }
            }
            ties.under.entry(mine).or_default().extend(under);
        }
        ties
    }

    fn on_the_table(&self, item: CarryItemKey) -> bool {
        let stood = self.stood.iter().find(|placed| (0, placed.owner) == item);
        stood.is_none_or(|placed| {
            let solids = solids(part_of(&self.parts, *placed), placed.pose);
            solids.is_empty() || solids.iter().any(|solid| solid.low[1] <= 0)
        })
    }

    fn staying(
        &self,
        candidates: &BTreeSet<CarryItemKey>,
        seen: &mut Seen,
    ) -> BTreeSet<CarryItemKey> {
        let ties = self.ties();
        let nothing = BTreeSet::new();
        let under = |item: &CarryItemKey| ties.under.get(item).unwrap_or(&nothing);
        let no_joints = BTreeSet::new();
        let joints = |item: &CarryItemKey| ties.joints.get(item).unwrap_or(&no_joints);
        let mut staying = BTreeSet::new();
        loop {
            let stays = |item: &CarryItemKey| staying.contains(item) || !candidates.contains(item);
            let mut more: BTreeSet<CarryItemKey> = candidates
                .iter()
                .filter(|item| {
                    !stays(item)
                        && under(item)
                            .iter()
                            .any(|below| below != *item && stays(below))
                })
                .copied()
                .collect();
            if more.is_empty() {
                let mut going: BTreeSet<CarryItemKey> = candidates
                    .iter()
                    .filter(|item| !stays(item) && self.on_the_table(**item))
                    .copied()
                    .collect();
                for _ in candidates {
                    for item in candidates.iter().filter(|item| !stays(item)) {
                        let held = under(item).iter().any(|below| going.contains(below))
                            || joints(item)
                                .iter()
                                .any(|(by, holding)| *holding && going.contains(by));
                        if held {
                            going.insert(*item);
                        }
                    }
                }
                let joined = |item: &&CarryItemKey| joints(item).iter().any(|(by, _)| stays(by));
                note(
                    seen,
                    "carried off a joint",
                    going.iter().any(|item| joined(&item)),
                );
                more = candidates
                    .iter()
                    .filter(|item| !stays(item) && !going.contains(item))
                    .filter(joined)
                    .copied()
                    .collect();
                note(seen, "hangs from what stays", !more.is_empty());
                if more.is_empty() {
                    return staying;
                }
            } else {
                note(seen, "stands on what stays", true);
                note(
                    seen,
                    "a track piece stays",
                    more.iter().any(|item| item.0 == 1),
                );
            }
            staying.extend(more);
        }
    }

    fn carried(&mut self, candidates: &[CarryItem]) -> Vec<u32> {
        let layers: Vec<CarryLayer> = self.laid.iter().map(Laid::layer).collect();
        let railed = |placed: &&Placed| !part_of(&self.parts, **placed).ends.is_empty();
        let railed = self.stood.iter().filter(railed);
        let mut worlds = EditWorlds {
            solver: &mut self.solver,
            rests: &mut self.rests,
            bodies: &self.bodies,
            joints: &mut Rails(railed.map(|placed| placed.owner).collect()),
            shapes: &self.shapes,
        };
        carried(&mut self.checks, &mut worlds, candidates, &layers).unwrap()
    }

    fn leaves_behind_what_stands_on_what_stays(&mut self, random: &mut Random, seen: &mut Seen) {
        let chance = random.among(&[2, 5, 8, 9]);
        let mut candidates: Vec<CarryItem> = self
            .stood
            .iter()
            .map(|placed| CarryItem::Model(placed.owner))
            .chain((0..self.laid.len()).map(CarryItem::Layer))
            .chain([CarryItem::Free, CarryItem::Model(UNKNOWN)])
            .collect();
        candidates.retain(|_| random.below(10) < chance);
        for at in (1..candidates.len()).rev() {
            candidates.swap(at, random.below(at + 1));
        }
        let answer = self.carried(&candidates);
        let staying = self.staying(&candidates.iter().map(|&item| key(item)).collect(), seen);
        let expected: Vec<u32> = candidates
            .iter()
            .map(|&item| u32::from(!staying.contains(&key(item))))
            .collect();
        note(seen, "all go", !candidates.is_empty() && staying.is_empty());
        note(
            seen,
            "some go",
            !staying.is_empty() && staying.len() < candidates.len(),
        );
        assert_eq!(
            answer, expected,
            "{candidates:?} {:?} {:?}",
            self.stood, self.laid
        );
    }
}

fn any_ring(random: &mut Random, corner: [i32; 2]) -> Vec<[i32; 2]> {
    let mut along =
        |low: i32, high: i32| RING_STEP * (low + random.below((high - low + 1) as usize) as i32);
    let (wide, deep) = (along(0, 16), along(1, 8));
    let (x, z) = (along(-8, 4), along(-8, 4));
    let mut ring = match random.below(4) {
        0 => vec![[0, 0], [wide, 0], [wide, deep], [0, deep]],
        1 => vec![
            [0, 0],
            [wide, 0],
            [wide, deep],
            [wide / 2, deep],
            [wide / 2, 2 * deep],
            [0, 2 * deep],
        ],
        2 => vec![[0, 0], [wide, deep], [wide, 2 * deep], [0, deep]],
        _ => vec![[0, 0], [wide, 0], [wide / 2, deep]],
    };
    if random.below(2) == 0 {
        ring.reverse();
    }
    let turns = random.below(4);
    for [a, b] in &mut ring {
        for _ in 0..turns {
            [*a, *b] = [*b, -*a];
        }
        *a += corner[0] + x;
        *b += corner[1] + z;
    }
    ring
}

#[test]
fn a_dragged_table_leaves_what_stands_on_or_hangs_from_something_that_stays() {
    let mut seen = Seen::default();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = Scene::any(&mut random);
        for _ in 0..TURNS {
            scene.leaves_behind_what_stands_on_what_stays(&mut random, &mut seen);
            scene.edit(&mut random);
        }
    }
    assert!(seen.values().all(|&count| count > 100), "{seen:?}");
}

fn block(low: i32, high: i32, sides: Vec<SolverConnector>) -> Part {
    let cell = PartCell {
        cell: [0, 0],
        boxes: vec![[0, 0, FULL, FULL, low, high]],
        flat_top: None,
    };
    Part {
        cells: vec![cell],
        connectors: sides,
        ends: vec![],
    }
}

#[test]
fn a_window_that_stays_keeps_its_glass_and_a_building_on_the_table_lets_go_of_its_neighbour() {
    let middle = |x| [x, HOLE_HEIGHT, HALF];
    let base = block(-PLATE_SIXTEENTHS, 0, vec![]);
    let window = block(0, FULL, vec![connector(middle(FULL), POS_X, HOLE)]);
    let glass = block(HALF, FULL, vec![connector(middle(0), NEG_X, PIN)]);
    let mut scene = Scene::of(vec![base, window, glass]);
    let [stays, window, glass, building, neighbours_pin] = [0, 1, 2, 3, 4];
    for (owner, part, x) in [
        (stays, 0, 0),
        (window, 1, 0),
        (glass, 2, STUD_LDU),
        (building, 1, 10 * STUD_LDU),
        (neighbours_pin, 2, 11 * STUD_LDU),
    ] {
        let pose = LatticePose { x, ..ORIGIN };
        let part = PartKey(part);
        scene.stand(Placed { owner, part, pose });
    }
    let moved = |scene: &mut Scene, owners: &[i32]| {
        let items: Vec<CarryItem> = owners
            .iter()
            .map(|&owner| CarryItem::Model(owner))
            .collect();
        scene.carried(&items)
    };
    assert_eq!(moved(&mut scene, &[window, glass, building]), [0, 0, 1]);
    assert_eq!(moved(&mut scene, &[stays, window, glass]), [1, 1, 1]);
}
