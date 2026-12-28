#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use brick_math::trig::{cos, planar_length, sin};
use brick_math::zeta16::{
    add, attach_pose16, compose_pose16, poses_join16, rotate, scale, step_radians, to_studs,
    Pose16, Zeta16, HALF_TURN,
};
use brick_track::model_ends::{
    model_track_ends, CatalogPiece, ModelTrackEnds, TrackInstance, Uncertified, DUPLICATE_PIECE,
    NO_PIECE, WORLD_RUN,
};
use random::Random;

const SCENES: u64 = 3_000;
const STUD: f64 = 20.0;
const PLATE: f64 = 8.0;
const RADIUS: i64 = 40;
const NEAR: f64 = 4.0;
const NUDGE_LDU: f64 = 0.0008;
const SLACK: f64 = 1e-3;
const SEARCH_BOX: i64 = 64;

fn plane(x: i64, z: i64) -> Zeta16 {
    [x, 0, 0, 0, z, 0, 0, 0]
}

fn bend(steps: i64, side: i64) -> Pose16 {
    let centre = plane(0, side * RADIUS);
    let end = add(&centre, &rotate(&scale(&centre, -1), side * steps));
    Pose16::new(end, side * steps)
}

fn catalog() -> Vec<CatalogPiece> {
    let end = |x, z, heading| Pose16::new(plane(x, z), heading);
    let back = end(0, 0, HALF_TURN);
    let shapes = [
        (vec![end(-8, 0, HALF_TURN), end(8, 0, 0)], 0.0, 0.0, 0),
        (vec![back, bend(1, 1)], 153.073, 15.0765, 1),
        (vec![back, bend(1, -1)], 153.073, -15.0765, -1),
        (vec![back, bend(2, 1)], 0.0, 40.0, 0),
        (vec![back, end(4, 0, 0)], 40.0, 0.0, 8),
        (vec![back, end(32, 0, 0), bend(1, 1)], 320.0, 0.0, 0),
        (
            vec![
                end(-8, 0, HALF_TURN),
                end(8, 0, 0),
                end(0, -8, 12),
                end(0, 8, 4),
            ],
            0.0,
            0.0,
            4,
        ),
    ];
    let piece = |(ends, x, z, half): (Vec<_>, f64, f64, i64)| CatalogPiece::new(ends, x, z, half);
    shapes.into_iter().map(piece).collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Ground {
    Studs,
    Between([f64; 2]),
    Askew(f64),
    Nudged,
}

struct Laid {
    piece: usize,
    pose: Pose16,
    plates: i32,
    group: usize,
}

struct Group {
    ground: Ground,
    decimals: Option<i32>,
}

struct Scene {
    groups: Vec<Group>,
    laid: Vec<Laid>,
}

fn ends(catalog: &[CatalogPiece], laid: &Laid) -> Vec<Pose16> {
    let connectors = catalog[laid.piece].connectors.iter();
    connectors.map(|c| compose_pose16(&laid.pose, c)).collect()
}

impl Scene {
    fn joined(&self, catalog: &[CatalogPiece], k: usize, end: &Pose16) -> Vec<usize> {
        let own = &self.laid[k];
        let joins = |other: &Laid| {
            let there = ends(catalog, other);
            there.iter().filter(|e| poses_join16(e, end)).count()
        };
        (0..self.laid.len())
            .filter(|&j| j != k && self.laid[j].group == own.group)
            .filter(|&j| self.laid[j].plates == own.plates)
            .flat_map(|j| vec![j; joins(&self.laid[j])])
            .collect()
    }

    fn facing_within(
        &self,
        catalog: &[CatalogPiece],
        k: usize,
        known: impl Fn(usize) -> bool,
        (turns, reach): (std::ops::Range<i64>, f64),
    ) -> bool {
        let own = &self.laid[k];
        let mut facing = false;
        for (j, other) in self.laid.iter().enumerate() {
            if j == k || !known(j) || other.plates != own.plates || other.group != own.group {
                continue;
            }
            for a in ends(catalog, own) {
                for b in ends(catalog, other) {
                    let apart = to_studs(&add(&a.position, &scale(&b.position, -1)));
                    facing |= turns.contains(&(a.heading - b.heading).rem_euclid(16))
                        && planar_length(apart.x, apart.z) <= reach;
                }
            }
        }
        facing
    }

    fn grow(&mut self, random: &mut Random, catalog: &[CatalogPiece], group: usize) {
        let start = plane(
            random.below(400) as i64 - 200,
            1_000 * group as i64 + random.below(400) as i64,
        );
        let plates = random.among(&[0, 0, 3, -2]);
        let from = self.laid.len();
        self.laid.push(Laid {
            piece: random.below(catalog.len()),
            pose: Pose16::new(start, random.below(16) as i64),
            plates,
            group,
        });
        let circle = random.below(6) == 0;
        let most = if circle {
            16
        } else {
            random.among(&[0, 3, 8, 12, 40])
        };
        if circle {
            self.laid[from].piece = 1;
        }
        for _ in 0..most {
            let k = if circle {
                self.laid.len() - 1
            } else {
                from + random.below(self.laid.len() - from)
            };
            let own = ends(catalog, &self.laid[k]);
            let end = if circle {
                own[1]
            } else {
                own[random.below(own.len())]
            };
            let full = !self.joined(catalog, k, &end).is_empty();
            if full && random.below(40) > 0 {
                continue;
            }
            let piece = if circle {
                1
            } else {
                random.below(catalog.len())
            };
            let connectors = &catalog[piece].connectors;
            let by = if circle {
                0
            } else {
                random.below(connectors.len())
            };
            self.laid.push(Laid {
                piece,
                pose: attach_pose16(&connectors[by], &end),
                plates: plates + i32::from(random.below(30) == 0),
                group,
            });
        }
    }

    fn nudge(&mut self, catalog: &[CatalogPiece], k: usize) {
        let group = self.laid[k].group;
        let own = ends(catalog, &self.laid[k]);
        let beside: Vec<_> = own
            .iter()
            .flat_map(|end| self.joined(catalog, k, end))
            .collect();
        let [beside] = beside[..] else {
            return;
        };
        self.laid[k].group = self.groups.len();
        let chains = self.connected(catalog);
        let chain = chains.iter().find(|chain| chain.contains(&beside)).unwrap();
        let seated = chain.iter().any(|&j| seated(catalog, &self.laid[j]));
        if seated && self.groups[group].ground == Ground::Studs {
            self.groups.push(Group {
                ground: Ground::Nudged,
                decimals: None,
            });
        } else {
            self.laid[k].group = group;
        }
    }

    fn parts(&self, catalog: &[CatalogPiece]) -> Vec<TrackInstance> {
        let instance = |(k, laid): (usize, &Laid)| {
            let piece = &catalog[laid.piece];
            let group = &self.groups[laid.group];
            let at = to_studs(&laid.pose.position);
            let level = laid.pose.heading as f64 * step_radians();
            let turn = level + piece.half_steps as f64 * step_radians() / 2.0;
            let (shift, askew) = match group.ground {
                Ground::Studs => ([0.0; 2], 0.0),
                Ground::Between(shift) => (shift, 0.0),
                Ground::Askew(radians) => ([0.0; 2], radians),
                Ground::Nudged => ([0.0, NUDGE_LDU / STUD], 0.0),
            };
            let x = at.x + cos(level) * piece.offset.x - sin(level) * piece.offset.z;
            let z = at.z + sin(level) * piece.offset.x + cos(level) * piece.offset.z;
            let (c, s) = (cos(askew), sin(askew));
            let [x, z] = [c * x - s * z + shift[0], s * x + c * z + shift[1]];
            let (across, along) = (cos(turn + askew), sin(turn + askew));
            let written = |v: f64| match group.decimals {
                Some(places) => (v * 10f64.powi(places)).round() / 10f64.powi(places),
                None => v,
            };
            let [across, along, x, z] = [across, along, x * STUD, z * STUD].map(written);
            let y = f64::from(laid.plates) * PLATE + 4.0;
            TrackInstance {
                piece: laid.piece as i32,
                owner: k as i32,
                bottom: -4.0,
                matrix: [
                    across, 0.0, -along, x, 0.0, 1.0, 0.0, y, along, 0.0, across, z,
                ],
                origin: k as u32,
                subpart: -1,
            }
        };
        self.laid.iter().enumerate().map(instance).collect()
    }

    fn connected(&self, catalog: &[CatalogPiece]) -> Vec<Vec<usize>> {
        let mut seen = vec![false; self.laid.len()];
        let mut out = Vec::new();
        for first in 0..self.laid.len() {
            if seen[first] {
                continue;
            }
            seen[first] = true;
            let mut chain = vec![first];
            let mut next = 0;
            while next < chain.len() {
                let k = chain[next];
                next += 1;
                for end in ends(catalog, &self.laid[k]) {
                    for j in self.joined(catalog, k, &end) {
                        if !seen[j] {
                            seen[j] = true;
                            chain.push(j);
                        }
                    }
                }
            }
            chain.sort_unstable();
            out.push(chain);
        }
        out
    }
}

fn scene(random: &mut Random, catalog: &[CatalogPiece]) -> Scene {
    let mut scene = Scene {
        groups: Vec::new(),
        laid: Vec::new(),
    };
    for group in 0..1 + random.below(3) {
        let ground = match random.below(8) {
            0..5 => Ground::Studs,
            5 | 6 => Ground::Between([random.among(&[0.5, 0.37, 0.013]), 0.21]),
            _ => Ground::Askew(random.among(&[0.1, 0.002])),
        };
        let decimals = random.among(&[None, None, Some(3), Some(4), Some(6)]);
        scene.groups.push(Group { ground, decimals });
        scene.grow(random, catalog, group);
    }
    scene.nudge(catalog, random.below(scene.laid.len()));
    scene
}

fn in_search_box(pose: &Pose16) -> bool {
    let at = to_studs(&pose.position);
    let whole = plane(-at.x.round() as i64, -at.z.round() as i64);
    let offset = add(&pose.position, &whole);
    offset.iter().all(|c| c.abs() <= SEARCH_BOX)
}

fn seated(catalog: &[CatalogPiece], laid: &Laid) -> bool {
    on_studs(&laid.pose) || ends(catalog, laid).iter().any(on_studs)
}

fn on_studs(pose: &Pose16) -> bool {
    let [_, a, b, c, _, d, e, f] = pose.position;
    pose.heading % 4 == 0 && [a, b, c, d, e, f] == [0; 6]
}

#[derive(Default, Debug)]
struct Counts {
    certified: usize,
    by_neighbours: usize,
    loops: usize,
    open: usize,
    runs: usize,
    alone: usize,
    near: usize,
    askew: usize,
    nudged: usize,
    crowded: usize,
    unseated: usize,
    printed_in_full: usize,
    lost_in_full: usize,
}

impl Counts {
    fn assert_every_branch(&self) {
        assert!(self.certified > 10_000 && self.by_neighbours > 10_000);
        assert!(self.loops > 200 && self.open > 8_000 && self.runs > 1_000);
        assert!(self.alone > 1_000 && self.near > 15 && self.askew > 500);
        assert!(self.crowded > 3_000 && self.unseated > 800 && self.nudged > 100);
        assert!(self.printed_in_full > 500);
        assert!(self.lost_in_full * 30 < self.printed_in_full);
    }
}

type Open = (Zeta16, i64, i32, i32, u32);

fn check(
    scene: &Scene,
    catalog: &[CatalogPiece],
    found: &ModelTrackEnds,
    counts: &mut Counts,
    seed: u64,
) {
    let mut placed = vec![None; scene.laid.len()];
    for piece in &found.pieces {
        assert!(placed[piece.instance as usize].is_none(), "scene {seed}");
        placed[piece.instance as usize] = Some(piece);
    }
    let mut run_of = vec![None; scene.laid.len()];
    for (r, run) in found.runs.iter().enumerate() {
        for piece in &run.pieces {
            assert!(
                run_of[piece.instance as usize].replace(r).is_none(),
                "scene {seed}"
            );
        }
    }
    let reason = |k: usize| {
        let of = |row: &&(u32, Uncertified)| found.sources[row.0 as usize].0 as usize == k;
        found.uncertified.iter().find(of).map(|row| row.1)
    };
    let sole = |k: usize, end: &Pose16| {
        let own = &scene.laid[k];
        let there = scene.laid.iter();
        let there = there.filter(|laid| (laid.plates, laid.group) == (own.plates, own.group));
        let there = there.flat_map(|laid| ends(catalog, laid));
        let meeting = there.filter(|other| other.position == end.position);
        meeting.count() == 2 && !scene.joined(catalog, k, end).is_empty()
    };
    let mut world = Vec::new();
    for chain in scene.connected(catalog) {
        let group = &scene.groups[scene.laid[chain[0]].group];
        let crowded = chain.iter().any(|&k| {
            let own = ends(catalog, &scene.laid[k]);
            own.iter()
                .any(|end| scene.joined(catalog, k, end).len() > 1)
        });
        let known: Vec<_> = chain.iter().filter(|&&k| placed[k].is_some()).collect();
        let seated = chain.iter().any(|&k| seated(catalog, &scene.laid[k]));
        let in_full = group.decimals.is_none_or(|places| places >= 6);
        let boxed = |k: &&usize| in_search_box(&scene.laid[**k].pose);
        let off_studs = group.ground == Ground::Studs && in_full && !seated && !crowded;
        if off_studs && chain.iter().filter(boxed).count() >= 2 {
            counts.printed_in_full += 1;
            counts.lost_in_full += usize::from(known.is_empty());
        }
        match group.ground {
            Ground::Askew(_) => {
                counts.askew += 1;
                assert!(
                    chain
                        .iter()
                        .all(|&k| reason(k) == Some(Uncertified::OverLimit)),
                    "scene {seed}"
                );
                continue;
            }
            Ground::Nudged => {
                counts.nudged += 1;
                assert_eq!(
                    reason(chain[0]),
                    Some(Uncertified::OverLimit),
                    "scene {seed}"
                );
                continue;
            }
            Ground::Studs if seated || !known.is_empty() => {
                assert_eq!(known.len(), chain.len(), "scene {seed}");
                counts.certified += chain.len();
                counts.unseated += usize::from(!seated);
                for &k in &chain {
                    let (laid, piece) = (&scene.laid[k], placed[k].unwrap());
                    assert_eq!(piece.placement, laid.pose, "scene {seed}");
                    assert_eq!(piece.catalog as usize, laid.piece, "scene {seed}");
                    assert_eq!(piece.y_plates, laid.plates, "scene {seed}");
                    counts.by_neighbours += usize::from(!self::seated(catalog, laid));
                    counts.crowded += usize::from(crowded);
                }
                counts.loops += usize::from(chain.len() == 16);
                world.extend(chain);
                continue;
            }
            Ground::Studs | Ground::Between(_) => assert!(known.is_empty()),
        }
        if chain.len() == 1 {
            counts.alone += 1;
            let known = |j: usize| placed[j].is_some();
            let [near, beside] = [(5..12, NEAR - SLACK), (4..13, NEAR + SLACK)]
                .map(|within| scene.facing_within(catalog, chain[0], known, within));
            let near = near.then_some(Uncertified::OverLimit);
            if near.is_some() == beside {
                let expected = near.unwrap_or(Uncertified::NoAnchor);
                assert_eq!(reason(chain[0]), Some(expected), "scene {seed}");
                counts.near += usize::from(near.is_some());
            }
            continue;
        }
        if crowded {
            assert!(
                chain
                    .iter()
                    .all(|&k| reason(k) == Some(Uncertified::Contradiction)),
                "scene {seed}"
            );
            continue;
        }
        counts.runs += 1;
        let run = &found.runs[run_of[chain[0]].unwrap()];
        let mut members: Vec<_> = run.pieces.iter().map(|p| p.instance as usize).collect();
        members.sort_unstable();
        assert_eq!(members, chain, "scene {seed}");
        let first = &scene.laid[run.pieces[0].instance as usize].pose;
        for piece in &run.pieces {
            let laid = &scene.laid[piece.instance as usize];
            assert_eq!(piece.placement.heading, laid.pose.heading, "scene {seed}");
            let across = add(&laid.pose.position, &scale(&first.position, -1));
            assert_eq!(piece.placement.position, across, "scene {seed}");
            assert_eq!(piece.catalog as usize, laid.piece, "scene {seed}");
            assert_eq!(piece.y_plates, laid.plates, "scene {seed}");
        }
        let at = to_studs(&first.position);
        let shift = match group.ground {
            Ground::Between(shift) => shift,
            _ => [0.0; 2],
        };
        let [low_x, high_x, low_z, high_z] = run.window;
        assert!(
            low_x <= at.x + shift[0] && at.x + shift[0] <= high_x,
            "scene {seed}"
        );
        assert!(
            low_z <= at.z + shift[1] && at.z + shift[1] <= high_z,
            "scene {seed}"
        );
    }
    let mut open: Vec<Open> = Vec::new();
    for &k in &world {
        let laid = &scene.laid[k];
        for (connector, end) in ends(catalog, laid).iter().enumerate() {
            if !sole(k, end) {
                let at = (end.position, end.heading);
                open.push((at.0, at.1, laid.plates, k as i32, connector as u32));
            }
        }
    }
    open.sort_unstable();
    counts.open += open.len();
    let mut offered: Vec<Open> = found
        .open
        .iter()
        .map(|e| {
            (
                e.pose.position,
                e.pose.heading,
                e.y_plates,
                e.instance,
                e.connector,
            )
        })
        .collect();
    offered.sort_unstable();
    assert_eq!(offered, open, "scene {seed}");
    for held in &found.held {
        let laid = &scene.laid[held.instance as usize];
        assert_eq!(held.y_plates, laid.plates, "scene {seed}");
        if held.run == WORLD_RUN {
            assert_eq!(held.ends, ends(catalog, laid), "scene {seed}");
        } else {
            assert_eq!(
                run_of[held.instance as usize],
                Some(held.run as usize),
                "scene {seed}"
            );
        }
    }
}

#[test]
fn a_models_track_is_found_where_it_was_laid_with_the_ends_that_meet_nothing_open() {
    let catalog = catalog();
    let mut counts = Counts::default();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let scene = scene(&mut random, &catalog);
        let mut parts = scene.parts(&catalog);
        let strange = parts.len() as u32;
        let mut tilted = parts[0];
        tilted.matrix.swap(4, 5);
        let mut sunk = parts[0];
        sunk.matrix[7] += 1.0;
        let mut twice = parts[0];
        twice.piece = DUPLICATE_PIECE;
        let mut brick = parts[0];
        brick.piece = NO_PIECE;
        for (k, mut part) in [tilted, sunk, twice, brick].into_iter().enumerate() {
            part.origin = strange + k as u32;
            let at = random.below(parts.len() + 1);
            parts.insert(at, part);
        }
        let found = model_track_ends(&catalog, &parts);
        let strangers: Vec<_> = found
            .uncertified
            .iter()
            .map(|&(source, reason)| (found.sources[source as usize].0, reason))
            .filter(|row| row.0 >= strange)
            .collect();
        assert_eq!(strangers.len(), 3, "scene {seed}");
        for (origin, reason) in strangers {
            let expected = match origin - strange {
                2 => Uncertified::Contradiction,
                _ => Uncertified::NotFlat,
            };
            assert_eq!(reason, expected);
        }
        check(&scene, &catalog, &found, &mut counts, seed);
    }
    counts.assert_every_branch();
}

fn line(catalog: &[CatalogPiece], heading: i64, turns: &str, decimals: i32) -> Scene {
    let mut end = Pose16::new(plane(0, 0), heading);
    let laid = turns
        .chars()
        .map(|turn| {
            let (piece, by) = match turn {
                'L' => (1, 0),
                'R' => (2, 0),
                'B' => (1, 1),
                _ => (0, 0),
            };
            let connectors = &catalog[piece].connectors;
            let pose = attach_pose16(&connectors[by], &end);
            end = compose_pose16(&pose, &connectors[1 - by]);
            Laid {
                piece,
                pose,
                plates: 0,
                group: 0,
            }
        })
        .collect();
    let ground = Ground::Studs;
    let decimals = Some(decimals);
    Scene {
        groups: vec![Group { ground, decimals }],
        laid,
    }
}

#[test]
fn a_run_keeps_its_track_from_either_end_and_past_chance_matches() {
    let catalog = catalog();
    for (heading, turns, decimals) in [
        (0, "LLRSR", 4),
        (1, "BLS", 6),
        (0, "RBRLBSRLSSSRSBBBSSBBRBBB", 12),
        (0, "B", 3),
        (0, "BSSLLSSLSSSSLBBLBLLLLBLLSLLBLBLBL", 6),
    ] {
        let scene = line(&catalog, heading, turns, decimals);
        let found = model_track_ends(&catalog, &scene.parts(&catalog));
        assert_eq!(found.uncertified, vec![], "{turns}");
        let placed: Vec<_> = found.pieces.iter().map(|piece| piece.placement).collect();
        let laid: Vec<_> = scene.laid.iter().map(|laid| laid.pose).collect();
        assert_eq!(placed, laid, "{turns}");
    }
    for (heading, turns, decimals) in [
        (2, "SBBBSLSS", 3),
        (1, "LSSSSSLSS", 12),
        (1, "SSSRLSRSS", 3),
        (5, "RRBRBSRRBSLBBBRLLLLS", 5),
    ] {
        let scene = line(&catalog, heading, turns, decimals);
        let found = model_track_ends(&catalog, &scene.parts(&catalog));
        assert_eq!(found.pieces, vec![], "{turns}");
        assert_eq!(found.uncertified, vec![], "{turns}");
        assert_eq!(found.runs.len(), 1, "{turns}");
        assert_eq!(found.runs[0].pieces.len(), turns.len(), "{turns}");
    }
}
