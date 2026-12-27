mod random;
mod random_parts;

use std::collections::{BTreeMap, BTreeSet};

use brick_connect::{Mate, SnapShape};
use brick_layout::bodies::BodyWorld;
use brick_layout::edit_checks::{EditChecks, EditWorlds, Joints};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed};
use brick_layout::support::{LooseNode, SupportChains, SupportVerdict};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU};
use brick_layout::volume::VolumePose;
use brick_layout::{Gender, LatticePose, PartKey, PlacementId, QuarterTurn, Rest, RestFaces};
use random::Random;
use random_parts::{
    any_part, connector, faces, load, posed, rests_of, round_rise, shapes, Face, Part, PartCell,
    FULL, HALF, NEG_Y, POS_Y, STUD, TUBE,
};

const SCENES: u64 = 2_500;
const TURNS: usize = 12;
const PARTS: usize = 6;
const OWNERS: usize = 10;
const NOBODY: i32 = OWNERS as i32;
const ORIGIN: LatticePose = LatticePose {
    x: 0,
    y_plates: 0,
    z: 0,
    turn: QuarterTurn::R0,
};
const ITEMS: [&str; 2] = ["plate", "brick"];

#[derive(Clone, Copy)]
struct Stood {
    placed: Placed,
    body: bool,
    item: usize,
    added: usize,
    on_table: bool,
}

type Seen = BTreeMap<&'static str, usize>;

fn note(seen: &mut Seen, what: &'static str, met: bool) {
    *seen.entry(what).or_default() += usize::from(met);
}

fn part_of(parts: &[Part], placed: Placed) -> &Part {
    &parts[placed.part.0 as usize]
}

struct Ends {
    of: BTreeMap<i32, Vec<([i32; 2], i32)>>,
    lifted: BTreeSet<i32>,
}

impl Ends {
    fn joined(&self, owner: i32) -> Vec<i32> {
        let mine = &self.of[&owner];
        let others = self
            .of
            .iter()
            .filter(|(other, _)| **other != owner && !self.lifted.contains(other));
        others
            .flat_map(|(other, ends)| {
                let shared = ends.iter().filter(|end| mine.contains(end));
                shared.map(|_| *other)
            })
            .collect()
    }
}

impl Joints for Ends {
    fn has_ends(&self, owner: i32) -> bool {
        !self.of[&owner].is_empty()
    }

    fn partners(&mut self, owner: i32, _pose: LatticePose, out: &mut Vec<i32>) {
        *out = self.joined(owner);
    }
}

fn besides(standing: &[Stood], owner: i32) -> Vec<Stood> {
    let others = standing.iter().filter(|other| other.placed.owner != owner);
    others.copied().collect()
}

struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    checks: EditChecks,
    shapes: [SnapShape; 6],
    parts: Vec<Part>,
    middle: LatticePose,
    stood: BTreeMap<i32, Stood>,
    lifted: BTreeSet<i32>,
    added: usize,
    chains: SupportChains,
    verdicts: BTreeMap<i32, u32>,
}

impl Scene {
    fn any(random: &mut Random) -> Self {
        let [x, z] = [0; 2].map(|_| random.among(&[0, 0, 320, -320, 640, -640]));
        let mut scene = Self::of((0..PARTS).map(|_| any_part(random)).collect());
        scene.middle = LatticePose::new(x, z, 0, QuarterTurn::R0);
        scene.fill(random);
        scene
    }

    fn of(parts: Vec<Part>) -> Self {
        let mut solver = ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]);
        let mut bodies = BodyWorld::default();
        for (item, name) in (0..).zip(ITEMS) {
            let units: Vec<u16> = name.encode_utf16().collect();
            bodies.name_item(item, &units);
        }
        load(&parts, &mut solver, &mut bodies);
        Self {
            solver,
            bodies,
            rests: rests_of(&parts),
            checks: EditChecks::default(),
            shapes: shapes(),
            parts,
            middle: ORIGIN,
            stood: BTreeMap::new(),
            lifted: BTreeSet::new(),
            added: 0,
            chains: SupportChains::default(),
            verdicts: BTreeMap::new(),
        }
    }

    fn fill(&mut self, random: &mut Random) {
        for owner in 0..NOBODY {
            if random.below(3) > 0 {
                self.stand_any(random, owner);
            }
        }
    }

    fn stand_any(&mut self, random: &mut Random, owner: i32) {
        let near = match random.below(4) {
            1.. => self.stood.values().max_by_key(|stood| stood.added),
            0 => self.stood.values().nth(random.below(self.stood.len() + 1)),
        };
        let any_part = PartKey(random.below(PARTS) as u64);
        let (part, pose) = match (near, random.below(10)) {
            (Some(Stood { placed: near, .. }), 0) => {
                let turn = random.among(&[near.pose.turn, QuarterTurn::R90]);
                (near.part, LatticePose { turn, ..near.pose })
            }
            (Some(near), 1..=7) => (0..30)
                .find_map(|_| self.any_seat(random, near))
                .unwrap_or_else(|| (any_part, any_pose(random, near.placed.pose))),
            _ => (any_part, any_pose(random, self.middle)),
        };
        let placed = Placed { owner, part, pose };
        self.stand(Stood {
            placed,
            body: random.below(6) > 0,
            item: random.below(ITEMS.len()),
            added: 0,
            on_table: random.below(8) == 0,
        });
    }

    fn any_seat(&self, random: &mut Random, near: &Stood) -> Option<(PartKey, LatticePose)> {
        let part = PartKey(random.below(PARTS) as u64);
        let turn = random.among(&QuarterTurn::ALL);
        let own = faces(&self.parts[part.0 as usize], LatticePose { turn, ..ORIGIN });
        let theirs = faces(part_of(&self.parts, near.placed), near.placed.pose);
        let own = own.get(random.below(own.len() + 1))?;
        let theirs = theirs.get(random.below(theirs.len() + 1))?;
        let [x, y, z] = [0, 1, 2].map(|d| theirs.at[d] - own.at[d]);
        let pose = LatticePose::new(
            x / SIXTEENTHS_PER_LDU,
            z / SIXTEENTHS_PER_LDU,
            y.div_euclid(PLATE_SIXTEENTHS),
            turn,
        );
        let placed = Placed {
            owner: NOBODY,
            part,
            pose,
        };
        let sits = own.along[1] <= 0 && !self.mates(placed, &[*near]).is_empty();
        (sits || random.below(20) == 0).then_some((part, pose))
    }

    fn stand(&mut self, stood: Stood) {
        let Placed { owner, part, pose } = stood.placed;
        self.solver.insert(stood.placed).unwrap();
        if stood.body {
            let at = VolumePose {
                x: pose.x,
                z: pose.z,
                y_plates: pose.y_plates,
                rot: pose.turn.index(),
            };
            let item = stood.item as u32;
            self.bodies.add(owner, part.0, at, item).unwrap();
            let owner = PlacementId(owner as u32);
            self.rests.insert(owner, part, pose).unwrap();
        }
        self.added += 1;
        let added = self.added;
        self.stood.insert(owner, Stood { added, ..stood });
    }

    fn take(&mut self, owner: i32) -> Option<Stood> {
        let stood = self.stood.remove(&owner)?;
        self.solver.remove(stood.placed).unwrap();
        if stood.body {
            self.bodies.remove(owner).unwrap();
            self.rests.remove(PlacementId(owner as u32)).unwrap();
            self.chains.remove(owner as u32);
            self.verdicts.remove(&owner);
        }
        Some(stood)
    }

    fn edit(&mut self, random: &mut Random, dropped: Option<i32>) {
        let owner = dropped.unwrap_or(random.below(OWNERS) as i32);
        match (random.below(6), self.take(owner)) {
            (0, _) => {}
            (1 | 2, Some(mut moved)) => {
                moved.placed.pose.x += random.among(&[-20, -10, 0, 10, 20]);
                moved.placed.pose.z += random.among(&[-20, -10, 0, 10, 20]);
                self.stand(moved);
            }
            _ => self.stand_any(random, owner),
        }
        if random.below(60) == 0 {
            self.solver.clear();
            self.bodies.clear();
            self.rests.clear();
            self.chains.clear();
            self.verdicts.clear();
            self.stood.clear();
            self.fill(random);
        }
    }

    fn lift(&mut self, random: &mut Random) {
        let mut lifted: Vec<Placed> = self.stood.values().map(|stood| stood.placed).collect();
        let most = random.among(&[1, 1, OWNERS]);
        lifted.retain(|_| random.below(3) == 0);
        lifted.truncate(most);
        self.solver.withdraw(&lifted).unwrap();
        self.lifted = lifted.iter().map(|placed| placed.owner).collect();
    }

    fn put_back(&mut self) -> Option<i32> {
        self.solver.withdrawn_until_next_edit();
        std::mem::take(&mut self.lifted).pop_first()
    }

    fn standing(&self, gone: &BTreeSet<i32>) -> Vec<Stood> {
        let mut standing: Vec<Stood> = self.stood.values().copied().collect();
        standing.retain(|Stood { placed, .. }| {
            !gone.contains(&placed.owner) && !self.lifted.contains(&placed.owner)
        });
        standing
    }

    fn some_owners(&self, random: &mut Random) -> BTreeSet<i32> {
        let chance = random.among(&[2, 4, 8]);
        let mut owners: BTreeSet<i32> = self.stood.keys().copied().collect();
        owners.retain(|_| random.below(10) < chance);
        owners
    }

    fn some_body(&self, random: &mut Random) -> Option<Placed> {
        let stood = self.stood.get(&(random.below(OWNERS) as i32))?;
        stood.body.then_some(stood.placed)
    }

    fn ends(&self) -> Ends {
        let ends = self.stood.values().map(|Stood { placed, .. }| {
            let ends = part_of(&self.parts, *placed).ends.iter();
            let at = ends.map(|&end| (posed(placed.pose, end), placed.pose.y_plates));
            (placed.owner, at.collect())
        });
        Ends {
            of: ends.collect(),
            lifted: self.lifted.clone(),
        }
    }

    fn ask<T>(&mut self, ask: impl FnOnce(&mut EditChecks, &mut EditWorlds<'_>) -> T) -> T {
        let mut ends = self.ends();
        let mut worlds = EditWorlds {
            solver: &mut self.solver,
            rests: &mut self.rests,
            bodies: &self.bodies,
            joints: &mut ends,
            shapes: &self.shapes,
        };
        ask(&mut self.checks, &mut worlds)
    }

    fn mates(&self, held: Placed, standing: &[Stood]) -> Vec<(i32, bool)> {
        let meet = |own: &Face, theirs: &Face| {
            let apart = [0, 1, 2].map(|d| theirs.at[d] - own.at[d]);
            let offset: i32 = (0..3).map(|d| apart[d] * own.along[d]).sum();
            let [male, female] = match own.gender {
                Gender::Male => [own, theirs],
                _ => [theirs, own],
            }
            .map(|face| &self.shapes[usize::from(face.shape)]);
            own.gender != theirs.gender
                && theirs.along == own.along.map(|step| -step)
                && apart == own.along.map(|step| step * offset)
                && Mate::new(male, female).offsets().contains(offset)
        };
        let own = faces(part_of(&self.parts, held), held.pose);
        let mut mates = Vec::new();
        for Stood { placed: other, .. } in standing {
            for theirs in faces(part_of(&self.parts, *other), other.pose) {
                let meeting = own.iter().filter(|own| meet(own, &theirs));
                mates.extend(meeting.map(|own| (other.owner, own.along[1] <= 0)));
            }
        }
        mates
    }

    fn lies_on_studs(&self, held: Placed, under: Placed) -> bool {
        let upward = faces(part_of(&self.parts, under), under.pose);
        let upward = upward.iter().filter(|face| face.along[1] == 1);
        let studs: Vec<[i32; 3]> = upward
            .filter_map(|face| {
                let [x, y, z] = face.at;
                Some([x, y + round_rise(face.shape)?, z])
            })
            .collect();
        let part = part_of(&self.parts, held);
        part.cells.iter().any(|PartCell { cell, boxes, .. }| {
            let corner = cell.map(|along| along * FULL);
            let lowest = |b: &&[i32; 6]| boxes.iter().all(|other| b[4] <= other[4]);
            let hollow = part.connectors.iter().any(|c| {
                c.axis == NEG_Y
                    && (0..FULL).contains(&(c.origin[0] - corner[0]))
                    && (0..FULL).contains(&(c.origin[2] - corner[1]))
                    && boxes.iter().filter(lowest).any(|b| c.origin[1] < b[5])
            });
            let mut undersides = boxes.iter().filter(lowest);
            !hollow
                && undersides.any(|&[x0, z0, x1, z1, bottom, _]| {
                    let a = posed(held.pose, [corner[0] + x0, corner[1] + z0]);
                    let b = posed(held.pose, [corner[0] + x1, corner[1] + z1]);
                    let bottom = held.pose.y_plates * PLATE_SIXTEENTHS + bottom;
                    studs.iter().any(|&[x, top, z]| {
                        top == bottom
                            && (x - a[0]) * (x - b[0]) <= 0
                            && (z - a[1]) * (z - b[1]) <= 0
                    })
                })
        })
    }

    fn resting(&self, on: &[Stood]) -> BTreeMap<i32, Vec<i32>> {
        let mut rests = rests_of(&self.parts);
        for Stood { placed, .. } in on.iter().filter(|stood| stood.body) {
            let owner = PlacementId(placed.owner as u32);
            rests.insert(owner, placed.part, placed.pose).unwrap();
        }
        let mut resting = BTreeMap::new();
        for Stood { placed, .. } in self.stood.values().filter(|stood| stood.body) {
            let mut under = Vec::new();
            let owner = Some(PlacementId(placed.owner as u32));
            let rest = rests.rests(placed.part, placed.pose, owner, &mut under);
            if rest == Ok(Rest::Rests) {
                let under = under.iter().map(|under| under.0 as i32);
                resting.insert(placed.owner, under.collect());
            }
        }
        resting
    }

    fn holders(&self, held: Placed, standing: &[Stood]) -> BTreeSet<i32> {
        let others = besides(standing, held.owner);
        let mates = self.mates(held, &others);
        let clipped = mates.iter().filter(|(_, holding)| *holding);
        let under = others.iter().map(|other| other.placed);
        let lain_on = under.filter(|&under| self.lies_on_studs(held, under));
        clipped
            .map(|&(partner, _)| partner)
            .chain(lain_on.map(|under| under.owner))
            .collect()
    }

    fn joined_or_resting(&self, standing: &[Stood]) -> BTreeSet<i32> {
        let ends = self.ends();
        let mut held: BTreeSet<i32> = self.resting(standing).into_keys().collect();
        for Stood { placed, .. } in standing {
            let others = besides(standing, placed.owner);
            let stays = |partner: &i32| others.iter().any(|other| other.placed.owner == *partner);
            if !self.mates(*placed, &others).is_empty()
                || ends.joined(placed.owner).iter().any(stays)
            {
                held.insert(placed.owner);
            }
        }
        held
    }

    fn stranded(&self, gone: &BTreeSet<i32>) -> Vec<i32> {
        let left = self.standing(gone);
        let before = self.joined_or_resting(&self.standing(&BTreeSet::new()));
        let after = self.joined_or_resting(&left);
        let mut stranded = left.clone();
        stranded.retain(|&Stood { placed, body, .. }| {
            body && before.contains(&placed.owner)
                && !after.contains(&placed.owner)
                && self.holders(placed, &left).is_empty()
        });
        stranded.sort_by_key(|stood| {
            let pose = stood.placed.pose;
            let turn = pose.turn.index();
            let item = ITEMS[stood.item];
            (pose.y_plates, pose.x, pose.z, turn, item, stood.added)
        });
        stranded.iter().map(|stood| stood.placed.owner).collect()
    }

    fn strands_what_nothing_holds_any_more(&mut self, random: &mut Random, seen: &mut Seen) {
        let gone = self.some_owners(random);
        let expected = self.stranded(&gone);
        let mut stranded = vec![NOBODY];
        let removed: Vec<i32> = gone.iter().copied().collect();
        self.ask(|checks, worlds| checks.strand(worlds, &removed, &mut stranded))
            .unwrap();
        assert_eq!(stranded, expected, "without {gone:?}");
        note(seen, "a part stranded", !stranded.is_empty());
        note(seen, "several stranded", stranded.len() > 1);
    }

    fn keeps_its_joints_when_moved(&mut self, random: &mut Random, seen: &mut Seen) {
        let Some(held) = self.some_body(random) else {
            return;
        };
        let [dx, dz] = [0; 2].map(|_| random.among(&[-20, -10, 0, 0, 10, 20]));
        let mut moved = held;
        moved.pose.x += dx;
        moved.pose.z += dz;
        let others = self.standing(&BTreeSet::from([held.owner]));
        let [now, then] = [held, moved].map(|placed| self.mates(placed, &others).len());
        let kept = self
            .ask(|checks, worlds| checks.keeps(worlds, held.owner, dx, dz))
            .unwrap();
        assert_eq!(kept, then >= now, "{held:?} by {dx}, {dz}");
        note(seen, "a move that keeps", now > 0 && kept);
        note(seen, "a move that breaks", !kept);
    }

    fn names_every_joint(&mut self, random: &mut Random) {
        let standing = self.standing(&BTreeSet::new());
        let Some(held) = self.some_body(random) else {
            return;
        };
        let mates = self.mates(held, &besides(&standing, held.owner));
        let holding = mates.iter().filter(|(_, holding)| *holding);
        let mut expected: Vec<u32> = holding.map(|&(partner, _)| partner as u32).collect();
        expected.sort_unstable();
        let (mut holders, mut connections) = (vec![7], 7);
        self.ask(|checks, worlds| {
            checks.holders(worlds, held.owner, &mut holders, &mut connections)
        })
        .unwrap();
        holders.sort_unstable();
        assert_eq!((holders, connections), (expected, mates.len() as u32));

        let mut owners: Vec<i32> = self.some_owners(random).into_iter().collect();
        owners.retain(|owner| self.stood[owner].body);
        let (ends, mut expected) = (self.ends(), Vec::new());
        for owner in &owners {
            let mates = self.mates(self.stood[owner].placed, &standing);
            expected.extend(mates.iter().map(|&(partner, _)| partner));
            expected.extend(ends.joined(*owner));
        }
        expected.sort_unstable();
        let mut partners = vec![NOBODY];
        self.ask(|checks, worlds| checks.partners(worlds, &owners, &mut partners))
            .unwrap();
        partners.sort_unstable();
        assert_eq!(partners, expected, "{owners:?}");
    }

    fn records_what_holds(&mut self, random: &mut Random, seen: &mut Seen) {
        let standing = self.standing(&BTreeSet::new());
        let (mut asked, mut connections) = (Vec::new(), Vec::new());
        let mut links: BTreeMap<i32, BTreeSet<i32>> = BTreeMap::new();
        let mut held = BTreeSet::new();
        for stood in standing.iter().filter(|stood| stood.body) {
            let owner = stood.placed.owner;
            let part = part_of(&self.parts, stood.placed);
            let mates = self.mates(stood.placed, &besides(&standing, owner));
            asked.push((owner, stood.on_table));
            connections.push(mates.len() as u32);
            let mut holders = BTreeSet::new();
            if stood.on_table || part.connectors.is_empty() && part.ends.is_empty() {
                held.insert(owner);
            } else {
                holders = self.holders(stood.placed, &standing);
            }
            let clipped: BTreeSet<i32> = mates.iter().map(|&(partner, _)| partner).collect();
            note(seen, "lying on studs", !holders.is_subset(&clipped));
            links.insert(owner, holders);
        }
        for _ in &asked {
            for (&owner, holders) in &links {
                let holds = |holder: &i32| held.contains(holder) || !links.contains_key(holder);
                if holders.iter().any(holds) {
                    held.insert(owner);
                }
            }
        }
        let verdict = |(&owner, holders): (&i32, &BTreeSet<i32>)| {
            let verdict = match (held.contains(&owner), holders.is_empty()) {
                (true, _) => SupportVerdict::Held,
                (false, true) => SupportVerdict::NotHeld,
                (false, false) => SupportVerdict::HeldByUnheld,
            };
            (owner, verdict as u32)
        };
        let expected: BTreeMap<i32, u32> = links.iter().map(verdict).collect();
        let (mut counts, mut chains) = (vec![7], std::mem::take(&mut self.chains));
        self.ask(|checks, worlds| checks.support(worlds, &mut chains, &asked, &mut counts))
            .unwrap();
        assert_eq!(counts, connections, "{asked:?}");
        let mut settled = Vec::new();
        chains.settle(&mut settled);
        for verdict in settled.chunks(2) {
            self.verdicts.insert(verdict[0] as i32, verdict[1]);
        }
        assert_eq!(self.verdicts, expected, "{links:?}");
        self.chains = chains;
        for _ in 0..3 {
            self.takes_along_what_only_it_holds(random, links.clone(), seen);
        }
    }

    fn takes_along_what_only_it_holds(
        &mut self,
        random: &mut Random,
        mut holders: BTreeMap<i32, BTreeSet<i32>>,
        seen: &mut Seen,
    ) {
        let standing = self.standing(&BTreeSet::new());
        let (mut moving, mut staying) = (self.some_owners(random), self.some_owners(random));
        if random.below(2) == 0 {
            moving = moving.pop_first().into_iter().collect();
        }
        if random.below(2) == 0 {
            staying.clear();
        }
        let list = |owners: &BTreeSet<i32>| -> Vec<u32> {
            owners.iter().map(|&owner| owner as u32).collect()
        };
        let mut loose = Vec::new();
        for &Stood { placed, body, .. } in &standing {
            if !body && !moving.contains(&placed.owner) && random.below(4) > 0 {
                let under = self.holders(placed, &standing);
                loose.push(LooseNode {
                    node: placed.owner as u32,
                    holders: list(&under).into(),
                });
                holders.insert(placed.owner, under);
            }
        }
        let mut riding: BTreeSet<i32> = holders.keys().copied().collect();
        riding.retain(|owner| {
            let anchored = self.stood[owner].body && self.stood[owner].on_table;
            !anchored && !moving.contains(owner) && !staying.contains(owner)
        });
        let resting = self.resting(&standing);
        loop {
            let leaving = &riding | &moving;
            let resting_still = self.resting(&self.standing(&leaving));
            let mut reached = moving.clone();
            for _ in &riding {
                for owner in &riding {
                    let rests_on = resting.get(owner).into_iter().flatten();
                    let mut under = rests_on.chain(&holders[owner]);
                    if under.any(|under| reached.contains(under)) {
                        reached.insert(*owner);
                    }
                }
            }
            let before = riding.len();
            riding.retain(|owner| {
                reached.contains(owner)
                    && holders[owner].is_subset(&leaving)
                    && !resting_still.contains_key(owner)
            });
            if riding.len() == before {
                break;
            }
        }
        let mut riders = vec![7];
        let (moving, staying) = (list(&moving), list(&staying));
        self.chains
            .riders(&moving, &staying, &loose, &mut self.rests, &mut riders);
        note(seen, "a rider", !riding.is_empty());
        note(seen, "several riders", riding.len() > 1);
        assert_eq!(
            riders,
            list(&riding),
            "with {moving:?} but not {staying:?}: {holders:?} {resting:?}"
        );
    }
}

fn any_pose(random: &mut Random, near: LatticePose) -> LatticePose {
    let along = [-20, 0, 0, 0, 0, 0, 20, 20, -20, 10, -10, 5, -7];
    LatticePose::new(
        near.x + random.among(&along),
        near.z + random.among(&along),
        near.y_plates + random.among(&[-1, 0, 1, 1, 1, 2, 3, 3]),
        random.among(&QuarterTurn::ALL),
    )
}

#[test]
fn an_edit_leaves_behind_what_asking_about_every_pair_of_parts_again_finds() {
    let mut seen = Seen::default();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut scene = Scene::any(&mut random);
        for _ in 0..TURNS {
            let dropped = scene.put_back();
            if random.below(3) > 0 {
                scene.edit(&mut random, dropped);
            }
            if random.below(3) == 0 {
                scene.lift(&mut random);
            }
            for _ in 0..4 {
                match random.below(4) {
                    0 if scene.lifted.is_empty() => {
                        scene.strands_what_nothing_holds_any_more(&mut random, &mut seen)
                    }
                    3 if scene.lifted.is_empty() => {
                        scene.records_what_holds(&mut random, &mut seen)
                    }
                    0 | 1 if scene.lifted.is_empty() => {
                        scene.keeps_its_joints_when_moved(&mut random, &mut seen)
                    }
                    _ => scene.names_every_joint(&mut random),
                }
            }
        }
    }
    assert!(seen.values().all(|&count| count > 50), "{seen:?}");
}

#[test]
fn a_part_with_its_own_stud_in_its_own_tube_floats_once_what_it_is_clipped_to_goes() {
    let stud = connector([HALF, 0, HALF], POS_Y, STUD);
    let tube = connector([HALF, 0, HALF], NEG_Y, TUBE);
    let bare = |connectors| Part {
        cells: vec![],
        connectors,
        ends: vec![],
    };
    let mut scene = Scene::of(vec![bare(vec![stud]), bare(vec![stud, tube])]);
    for (owner, part) in [(0, PartKey(0)), (1, PartKey(1))] {
        scene.stand(Stood {
            placed: Placed {
                owner,
                part,
                pose: ORIGIN,
            },
            body: true,
            item: 0,
            added: 0,
            on_table: false,
        });
    }
    let mut stranded = Vec::new();
    scene
        .ask(|checks, worlds| checks.strand(worlds, &[0], &mut stranded))
        .unwrap();
    assert_eq!(stranded, [1]);
}
