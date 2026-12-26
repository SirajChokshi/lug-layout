#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use brick_layout::{LatticePose, QuarterTurn};
use brick_track::{
    EndPose, EndRef, HeldEnd, HeldTrack, Mate, Member, MissSource, NetworkProbes, SeamEnd,
    TrackNetwork, WidePose, Window, WORLD_FRAME,
};
use random::Random;

const SCENES: u64 = 200;
const QUERIES: usize = 12;
const OWNERS: usize = 4;
const STUD: i32 = 20;
const REACH: i64 = 4;
const BRICK_PLATES: i64 = 3;

#[derive(Clone)]
struct Laid {
    member: Member,
    instance: u32,
    ends: Vec<EndPose>,
}

#[derive(Clone, Copy)]
struct Live<'a> {
    laid: &'a Laid,
    end: u32,
    at: EndPose,
}

fn any_wide(random: &mut Random) -> WidePose {
    let mut position = [0; 8];
    position[0] = random.among(&[0, 0, 0, 1, 2]);
    position[4] = random.among(&[0, 0, 0, 1, -2]);
    position[3] = random.among(&[0, 0, 0, 0, 1]);
    WidePose {
        position,
        heading: random.among(&[0, 0, 8, 8, 4, 12, 3, 11]),
    }
}

fn any_end(random: &mut Random) -> EndPose {
    EndPose {
        pose: any_wide(random),
        y_plates: random.among(&[0, 0, 0, 0, 1, 4]),
        frame: random.among(&[WORLD_FRAME, WORLD_FRAME, WORLD_FRAME, WORLD_FRAME, 5]),
    }
}

fn same_point(a: &EndPose, b: &EndPose) -> bool {
    a.pose.position == b.pose.position && a.y_plates == b.y_plates && a.frame == b.frame
}

fn faces(a: &EndPose, b: &EndPose) -> bool {
    same_point(a, b) && (a.pose.heading - b.pose.heading).rem_euclid(16) == 8
}

fn live(world: &[Laid], except: Option<u32>) -> Vec<Live<'_>> {
    world
        .iter()
        .filter(|laid| Some(laid.member.owner) != except)
        .flat_map(|laid| {
            (0..)
                .zip(&laid.ends)
                .map(move |(end, &at)| Live { laid, end, at })
        })
        .collect()
}

fn only<'a>(world: &[Live<'a>], pick: impl Fn(&EndPose) -> bool) -> Option<Live<'a>> {
    let mut picked = world.iter().filter(|end| pick(&end.at));
    let first = picked.next().copied();
    first.filter(|_| picked.next().is_none())
}

fn partner<'a>(world: &[Live<'a>], end: &EndPose) -> Option<Live<'a>> {
    let at_point = world.iter().filter(|other| same_point(&other.at, end));
    (at_point.count() == 2)
        .then(|| only(world, |other| faces(other, end)))
        .flatten()
}

fn posed(end: &HeldEnd, pose: LatticePose) -> Option<EndPose> {
    if pose.x % STUD != 0 || pose.z % STUD != 0 {
        return None;
    }
    let mut position = end.pose.position;
    let mut heading = end.pose.heading;
    for _ in 0..pose.turn.index() {
        let [a, b, c, d, e, f, g, h] = position;
        position = [e, f, g, h, -a, -b, -c, -d];
        heading = (heading + 12) % 16;
    }
    position[0] += i128::from(pose.x / STUD);
    position[4] += i128::from(pose.z / STUD);
    Some(EndPose {
        pose: WidePose { position, heading },
        y_plates: end.y_plates + pose.y_plates,
        frame: WORLD_FRAME,
    })
}

fn crowded(held: &[HeldEnd], end: usize) -> bool {
    let own = held[end];
    held.iter().enumerate().any(|(other, at)| {
        other != end && at.pose.position == own.pose.position && at.y_plates == own.y_plates
    })
}

fn join<'a>(
    world: &[Live<'a>],
    held: &[HeldEnd],
    end: usize,
    pose: LatticePose,
) -> Option<Live<'a>> {
    let at = posed(&held[end], pose).filter(|_| !crowded(held, end))?;
    only(world, |other| same_point(other, &at)).filter(|other| faces(&other.at, &at))
}

fn gap(from: &EndPose, to: &EndPose) -> Option<(i64, i64, i64)> {
    let near = -REACH..=REACH;
    let plates = i64::from(to.y_plates - from.y_plates);
    near.clone()
        .flat_map(|along| near.clone().map(move |aside| (along, aside)))
        .find(|&(along, aside)| {
            let mut reached = from.pose.position;
            for (step, quarter) in [(along, 0), (aside, 4)] {
                let turned = (from.pose.heading as usize + quarter) % 16;
                let sign = if turned < 8 { 1 } else { -1 };
                reached[turned % 8] += sign * i128::from(step);
            }
            reached == to.pose.position
        })
        .map(|(along, aside)| (along, aside, plates))
        .filter(|_| plates.abs() <= BRICK_PLATES && from.frame == to.frame)
        .filter(|_| (from.pose.heading - to.pose.heading).rem_euclid(16) == 8)
}

fn sorted(mut refs: Vec<EndRef>) -> Vec<EndRef> {
    refs.sort_unstable_by_key(|at| (at.member, at.end));
    refs
}

fn refer(end: Live<'_>) -> EndRef {
    EndRef {
        member: end.laid.member,
        end: end.end,
    }
}

#[test]
fn a_network_edited_at_random_joins_what_a_count_of_every_end_joins() {
    let (mut joined, mut mated, mut missed, mut proposed_joins) = (0, 0, 0, 0);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut network = TrackNetwork::new();
        let mut world: Vec<Laid> = Vec::new();
        let mut track = HeldTrack::default();
        for _ in 0..QUERIES {
            match random.below(12) {
                0 => {
                    let owner = random.below(OWNERS) as u32;
                    let left = world.iter().filter(|laid| laid.member.owner != owner);
                    let left: Vec<Laid> = left.cloned().collect();
                    assert_eq!(network.remove_owner(owner), world.len() - left.len());
                    world = left;
                }
                1 if random.below(4) == 0 => {
                    network.clear();
                    world.clear();
                }
                2..5 if !world.is_empty() => {
                    let gone = world.swap_remove(random.below(world.len()));
                    network.remove(gone.member).unwrap();
                    assert!(network.remove(gone.member).is_err());
                }
                _ => {
                    for _ in 0..1 + random.below(4) {
                        let laid = Laid {
                            member: Member {
                                owner: random.below(OWNERS) as u32,
                                piece: random.below(4) as u32,
                            },
                            instance: random.below(2) as u32,
                            ends: (0..random.below(4)).map(|_| any_end(&mut random)).collect(),
                        };
                        let taken = world.iter().any(|other| other.member == laid.member);
                        let inserted = network.insert(laid.member, laid.instance, &laid.ends);
                        assert_eq!(inserted.is_err(), taken);
                        if !taken {
                            world.push(laid);
                        }
                    }
                }
            }
            assert_eq!(network.member_count(), world.len());

            let all = live(&world, None);
            let mut out = Vec::new();
            for &end in &all {
                let direct = partner(&all, &end.at).map(refer);
                assert_eq!(
                    network.partner(end.laid.member, end.end),
                    direct,
                    "scene {seed}"
                );
                joined += usize::from(direct.is_some());
                network.point_holders(end.laid.member, end.end, &mut out);
                let here = all.iter().filter(|other| same_point(&other.at, &end.at));
                assert_eq!(
                    sorted(out.clone()),
                    sorted(here.copied().map(refer).collect()),
                    "scene {seed}"
                );
            }
            let (paired, open): (Vec<_>, Vec<_>) =
                all.iter().partition(|end| partner(&all, &end.at).is_some());
            assert_eq!(2 * network.joins(), paired.len(), "scene {seed}");
            network.open_ends(&mut out);
            assert_eq!(
                out,
                sorted(open.into_iter().map(refer).collect()),
                "scene {seed}"
            );

            let held: Vec<HeldEnd> = (0..random.below(5))
                .map(|_| HeldEnd {
                    pose: any_wide(&mut random),
                    y_plates: random.among(&[0, 0, 0, 1]),
                    instance: random.below(2) as u32,
                })
                .collect();
            track.hold(&held);
            let except = (random.below(2) == 0).then(|| random.below(OWNERS) as u32);
            let world = live(&world, except);
            for turn in QuarterTurn::ALL {
                let pose = LatticePose::new(
                    random.among(&[0, 0, 0, STUD, -STUD, 7]),
                    random.among(&[0, 0, 0, STUD, -STUD]),
                    random.among(&[0, 0, 0, 1, -1]),
                    turn,
                );
                let joins: Vec<(usize, Live<'_>)> = (0..held.len())
                    .filter_map(|end| Some((end, join(&world, &held, end, pose)?)))
                    .collect();
                let mates: Vec<Mate> = joins
                    .iter()
                    .map(|&(end, across)| Mate {
                        held_end: end as u32,
                        owner: across.laid.member.owner,
                        held_instance: held[end].instance,
                        instance: across.laid.instance,
                    })
                    .collect();
                mated += mates.len();
                let mut found = Vec::new();
                network.mates(&track, pose, except, &mut found);
                assert_eq!(found, mates, "scene {seed}");
                assert_eq!(network.count(&track, pose, except) as usize, mates.len());
                for (instance, across, owner) in
                    (0..2).flat_map(|i| (0..2).flat_map(move |j| (0..4).map(move |o| (i, j, o))))
                {
                    let direct = mates.iter().any(|mate| {
                        (mate.held_instance, mate.instance, mate.owner) == (instance, across, owner)
                    });
                    assert_eq!(
                        network.joins_part(&track, pose, except, instance, owner, across),
                        direct,
                        "scene {seed}"
                    );
                }

                let mut seam = Vec::new();
                network.seam(&track, pose, except, &[], &mut seam);
                let mut named = seam.iter().peekable();
                for end in 0..held.len() {
                    let told = named.next_if(|told| told.end as usize == end);
                    if let Some(&(_, across)) = joins.iter().find(|&&(joined, _)| joined == end) {
                        let owner = across.laid.member.owner;
                        let end = end as u32;
                        assert_eq!(
                            told,
                            Some(&SeamEnd {
                                end,
                                owner,
                                gap: None,
                                source: MissSource::Near,
                            })
                        );
                        continue;
                    }
                    let at = posed(&held[end], pose).filter(|at| {
                        !crowded(&held, end) && !world.iter().any(|w| same_point(&w.at, at))
                    });
                    let misses: Vec<_> = world
                        .iter()
                        .filter(|w| only(&world, |other| same_point(other, &w.at)).is_some())
                        .filter_map(|w| Some((w.laid.member.owner, gap(at.as_ref()?, &w.at)?)))
                        .collect();
                    let Some(told) = told else {
                        assert!(misses.is_empty(), "scene {seed}");
                        continue;
                    };
                    let told_gap = told.gap.unwrap();
                    let told_gap = (told_gap.along, told_gap.aside, told_gap.plates);
                    assert!(misses.contains(&(told.owner, told_gap)), "scene {seed}");
                    let far = |(along, aside, plates): (i64, i64, i64)| {
                        (along * along + aside * aside, plates.abs())
                    };
                    assert!(
                        misses.iter().all(|&(_, miss)| far(told_gap) <= far(miss)),
                        "scene {seed}"
                    );
                    missed += 1;
                }
                assert_eq!(named.next(), None, "scene {seed}");
            }

            let window = Window {
                pose: LatticePose::new(
                    random.among(&[0, 13, -45]),
                    random.among(&[0, 13]),
                    0,
                    QuarterTurn::ALL[random.below(4)],
                ),
                turns: random.among(&[1, 4]),
                cells: random.among(&[0, 1]),
            };
            let mut proposals = Vec::new();
            network.propose(
                &track,
                window,
                except,
                &mut proposals,
                &mut NetworkProbes::default(),
            );
            for &pose in &proposals {
                let joins = (0..held.len()).any(|end| join(&world, &held, end, pose).is_some());
                assert!(joins, "scene {seed}");
            }
            let reach = (window.cells + REACH as i32) * STUD;
            for turn in
                (0..window.turns).map(|t| window.pose.turn.then(QuarterTurn::ALL[t as usize]))
            {
                for (x, z) in (-9..=9).flat_map(|x| (-9..=9).map(move |z| (x * STUD, z * STUD))) {
                    let [dx, dz] = [x - window.pose.x, z - window.pose.z];
                    for y in -5..=5 {
                        let pose = LatticePose::new(x, z, y, turn);
                        let direct = dx * dx + dz * dz <= reach * reach
                            && (0..held.len()).any(|end| join(&world, &held, end, pose).is_some());
                        assert_eq!(proposals.contains(&pose), direct, "scene {seed} {pose:?}");
                        proposed_joins += usize::from(direct);
                    }
                }
            }
        }
    }
    assert!(
        joined > 500 && mated > 100 && missed > 1_000 && proposed_joins > 1_000,
        "{joined} {mated} {missed} {proposed_joins}"
    );
}
