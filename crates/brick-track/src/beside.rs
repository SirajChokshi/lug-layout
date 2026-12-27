use brick_math::zeta16::{
    attach_pose16, compose_pose16, normalize_heading, poses_join16, Pose16, HALF_TURN, ORDER,
};
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BesideEnd {
    pub pose: Pose16,
    pub y_plates: i32,
    pub frame: u32,
    pub partner: Option<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BesideRoute {
    pub from: usize,
    pub to: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BesidePiece {
    pub liftable: bool,
    pub ends: Vec<BesideEnd>,
    pub routes: Vec<BesideRoute>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BesideCandidate {
    pub ends: Vec<Pose16>,
    pub routes: Vec<BesideRoute>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BesideRole {
    Turnout,
    Crossing,
}

pub type RouteEnds = [usize; 2];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BesideSite {
    Standing {
        piece: usize,
        role: BesideRole,
        matched: RouteEnds,
        carries: RouteEnds,
        frame: u32,
    },
    Liftable {
        piece: usize,
    },
    Reached {
        piece: usize,
    },
    Attached {
        piece: usize,
        end: usize,
        candidate: usize,
        join_end: usize,
        role: BesideRole,
        matched: RouteEnds,
        carries: RouteEnds,
        frame: u32,
        placement: Pose16,
    },
}

#[derive(Clone, Copy)]
enum Junction {
    Turnout {
        points: usize,
        straight: usize,
        branch: usize,
    },
    Crossing {
        routes: [RouteEnds; 2],
    },
}

fn turn_steps(heading: i64) -> i64 {
    let steps = normalize_heading(heading);
    steps.min(ORDER - steps)
}

fn continuing_exit(ends: &[Pose16], entry: usize) -> Option<usize> {
    let ahead = ends.get(entry)?.heading + HALF_TURN;
    let mut exit = None;
    let mut fewest = i64::MAX;
    for (index, end) in ends.iter().enumerate() {
        if index == entry {
            continue;
        }
        let steps = turn_steps(end.heading - ahead);
        if steps < fewest {
            exit = Some(index);
            fewest = steps;
        }
    }
    exit
}

fn turnout_of(ends: &[Pose16], routes: &[BesideRoute]) -> Option<Junction> {
    for route in routes {
        let exits: Vec<usize> = routes
            .iter()
            .filter(|other| other.from == route.from)
            .map(|other| other.to)
            .collect();
        let Some(straight) = continuing_exit(ends, route.from) else {
            continue;
        };
        let branch = exits.iter().copied().find(|&exit| exit != straight);
        if let Some(branch) = branch {
            if exits.len() == 2 && exits.contains(&straight) {
                return Some(Junction::Turnout {
                    points: route.from,
                    straight,
                    branch,
                });
            }
        }
    }
    None
}

fn crossing_of(routes: &[BesideRoute]) -> Option<Junction> {
    for (a, first) in routes.iter().enumerate() {
        for second in &routes[a + 1..] {
            let shared = [second.from, second.to]
                .iter()
                .any(|&end| end == first.from || end == first.to);
            if !shared {
                return Some(Junction::Crossing {
                    routes: [[first.from, first.to], [second.from, second.to]],
                });
            }
        }
    }
    None
}

type PointKey = ([i64; 8], i32);

fn same_plane(a: &BesideEnd, b: &BesideEnd) -> bool {
    a.y_plates == b.y_plates && a.frame == b.frame
}

struct Ends<'a> {
    all: Vec<(usize, &'a BesideEnd)>,
    points: FxHashMap<(PointKey, u32), Vec<usize>>,
}

impl<'a> Ends<'a> {
    fn of(pieces: &'a [BesidePiece]) -> Ends<'a> {
        let all: Vec<(usize, &'a BesideEnd)> = pieces
            .iter()
            .enumerate()
            .flat_map(|(piece, held)| held.ends.iter().map(move |at| (piece, at)))
            .collect();
        let mut points: FxHashMap<(PointKey, u32), Vec<usize>> = FxHashMap::default();
        for (index, (_, end)) in all.iter().enumerate() {
            points
                .entry(((end.pose.position, end.y_plates), end.frame))
                .or_default()
                .push(index);
        }
        Ends { all, points }
    }

    fn holders<'s>(&'s self, plane: &BesideEnd, pose: &Pose16) -> impl Iterator<Item = usize> + 's {
        let key = ((pose.position, plane.y_plates), plane.frame);
        self.points.get(&key).into_iter().flatten().copied()
    }

    fn end(&self, index: usize) -> &'a BesideEnd {
        self.all[index].1
    }
}

fn attachment_fits(
    ends: &Ends<'_>,
    open: &BesideEnd,
    candidate: &BesideCandidate,
    join_end: usize,
    placement: &Pose16,
) -> bool {
    let Some(local) = candidate.ends.get(join_end) else {
        return false;
    };
    if !poses_join16(&compose_pose16(placement, local), &open.pose) {
        return false;
    }
    let mut taken: FxHashSet<PointKey> = FxHashSet::default();
    taken.insert((open.pose.position, open.y_plates));
    for (index, local) in candidate.ends.iter().enumerate() {
        if index == join_end {
            continue;
        }
        let placed = compose_pose16(placement, local);
        if !taken.insert((placed.position, open.y_plates)) {
            return false;
        }
        let mut holders = ends.holders(open, &placed).peekable();
        if holders.peek().is_some()
            && !holders.any(|held| poses_join16(&placed, &ends.end(held).pose))
        {
            return false;
        }
    }
    true
}

fn reached(pieces: &[BesidePiece], ends: &Ends<'_>, start: usize) -> Vec<usize> {
    let mut seen = vec![false; pieces.len()];
    let mut order = vec![start];
    seen[start] = true;
    let mut at = 0;
    while let Some(&piece) = order.get(at) {
        at += 1;
        for held in &pieces[piece].ends {
            let Some(&(next, across)) = held.partner.and_then(|p| ends.all.get(p)) else {
                continue;
            };
            if seen[next] || !same_plane(held, across) || !poses_join16(&held.pose, &across.pose) {
                continue;
            }
            seen[next] = true;
            order.push(next);
        }
    }
    order
}

fn standing_sites(
    ends: &Ends<'_>,
    first_end: usize,
    piece: usize,
    held: &BesidePiece,
    end: usize,
    frame: u32,
    sites: &mut Vec<BesideSite>,
) {
    let poses: Vec<Pose16> = held.ends.iter().map(|e| e.pose).collect();
    if let Some(Junction::Turnout {
        points,
        straight,
        branch,
    }) = turnout_of(&poses, &held.routes)
    {
        if end == branch {
            sites.push(BesideSite::Standing {
                piece,
                role: BesideRole::Turnout,
                matched: [points, straight],
                carries: [end, end],
                frame,
            });
        }
        return;
    }
    let Some(Junction::Crossing {
        routes: [one, other],
    }) = crossing_of(&held.routes)
    else {
        return;
    };
    let (arm, opposite) = if one.contains(&end) {
        (one, other)
    } else {
        (other, one)
    };
    let across = if arm[0] == end { arm[1] } else { arm[0] };
    let open_across = held
        .ends
        .get(across)
        .is_some_and(|at| at.partner.is_none() && is_free(ends, first_end + across, at));
    sites.push(BesideSite::Standing {
        piece,
        role: BesideRole::Turnout,
        matched: opposite,
        carries: [end, end],
        frame,
    });
    if open_across && arm[0] == end {
        sites.push(BesideSite::Standing {
            piece,
            role: BesideRole::Crossing,
            matched: opposite,
            carries: [end, across],
            frame,
        });
    }
}

fn is_free(ends: &Ends<'_>, index: usize, at: &BesideEnd) -> bool {
    !ends.holders(at, &at.pose).any(|other| other != index)
}

fn attached_roles(
    offered: &BesideCandidate,
    join_end: usize,
) -> Vec<(BesideRole, RouteEnds, RouteEnds)> {
    let mut roles = Vec::new();
    if let Some(Junction::Turnout {
        points,
        straight,
        branch,
    }) = turnout_of(&offered.ends, &offered.routes)
    {
        if join_end != branch {
            let other = if join_end == points { straight } else { points };
            roles.push((BesideRole::Turnout, [join_end, other], [join_end, branch]));
        }
    }
    if let Some(Junction::Crossing {
        routes: [one, other],
    }) = crossing_of(&offered.routes)
    {
        let (matched, carries) = if one.contains(&join_end) {
            (one, other)
        } else {
            (other, one)
        };
        roles.push((BesideRole::Crossing, matched, carries));
    }
    roles
}

pub fn beside_sites(
    pieces: &[BesidePiece],
    candidates: &[BesideCandidate],
    start: usize,
) -> Vec<BesideSite> {
    if start >= pieces.len() {
        return Vec::new();
    }
    let ends = Ends::of(pieces);
    let mut sites = Vec::new();
    let mut placed: FxHashSet<(usize, BesideRole, u32, [i64; 8], i64)> = FxHashSet::default();
    for piece in reached(pieces, &ends, start) {
        let held = &pieces[piece];
        sites.push(if held.liftable {
            BesideSite::Liftable { piece }
        } else {
            BesideSite::Reached { piece }
        });
        let first_end: usize = pieces[..piece].iter().map(|p| p.ends.len()).sum();
        for (end, open) in held.ends.iter().enumerate() {
            if open.partner.is_some() || !is_free(&ends, first_end + end, open) {
                continue;
            }
            standing_sites(&ends, first_end, piece, held, end, open.frame, &mut sites);
            for (candidate, offered) in candidates.iter().enumerate() {
                for (join_end, local) in offered.ends.iter().enumerate() {
                    let roles = attached_roles(offered, join_end);
                    if roles.is_empty() {
                        continue;
                    }
                    let placement = attach_pose16(local, &open.pose);
                    if !attachment_fits(&ends, open, offered, join_end, &placement) {
                        continue;
                    }
                    for (role, matched, carries) in roles {
                        if !placed.insert((
                            candidate,
                            role,
                            open.frame,
                            placement.position,
                            placement.heading,
                        )) {
                            continue;
                        }
                        sites.push(BesideSite::Attached {
                            piece,
                            end,
                            candidate,
                            join_end,
                            role,
                            matched,
                            carries,
                            frame: open.frame,
                            placement,
                        });
                    }
                }
            }
        }
    }
    sites
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_math::zeta16::ZERO;

    fn pose(x: i64, z: i64, heading: i64) -> Pose16 {
        let mut position = ZERO;
        position[0] = x;
        position[4] = z;
        Pose16::new(position, heading)
    }

    fn end(pose: Pose16, partner: Option<usize>) -> BesideEnd {
        BesideEnd {
            pose,
            y_plates: 0,
            frame: 0,
            partner,
        }
    }

    fn run_routes() -> Vec<BesideRoute> {
        vec![BesideRoute { from: 0, to: 1 }]
    }

    fn model_run() -> Vec<BesidePiece> {
        vec![
            BesidePiece {
                liftable: false,
                ends: vec![end(pose(0, 0, 8), None), end(pose(16, 0, 0), Some(2))],
                routes: run_routes(),
            },
            BesidePiece {
                liftable: false,
                ends: vec![end(pose(16, 0, 8), Some(1)), end(pose(32, 0, 0), None)],
                routes: run_routes(),
            },
        ]
    }

    fn turnout() -> BesideCandidate {
        BesideCandidate {
            ends: vec![
                pose(0, 0, 8),
                pose(32, 0, 0),
                Pose16::new([48, 0, 0, 0, -24, 40, 0, 0], 1),
            ],
            routes: vec![
                BesideRoute { from: 0, to: 1 },
                BesideRoute { from: 0, to: 2 },
            ],
        }
    }

    #[test]
    fn a_switch_joins_either_open_end_of_a_model_run_by_its_points_or_its_straight() {
        let sites = beside_sites(&model_run(), &[turnout()], 0);
        assert!(!sites
            .iter()
            .any(|s| matches!(s, BesideSite::Standing { .. })));
        let attached: Vec<_> = sites
            .iter()
            .filter_map(|s| match s {
                BesideSite::Attached {
                    piece,
                    end,
                    join_end,
                    placement,
                    ..
                } => Some((*piece, *end, *join_end, *placement)),
                BesideSite::Standing { .. }
                | BesideSite::Liftable { .. }
                | BesideSite::Reached { .. } => None,
            })
            .collect();
        assert_eq!(attached.len(), 4);
        let run = model_run();
        for (piece, end, join_end, placement) in attached {
            let met = compose_pose16(&placement, &turnout().ends[join_end]);
            assert!(poses_join16(&met, &run[piece].ends[end].pose));
        }
    }

    #[test]
    fn laid_track_beyond_a_model_run_is_reached_and_a_joined_end_is_not_open() {
        let mut run = model_run();
        run[1].ends[1].partner = Some(4);
        run.push(BesidePiece {
            liftable: true,
            ends: vec![end(pose(32, 0, 8), Some(3)), end(pose(48, 0, 0), None)],
            routes: run_routes(),
        });
        let sites = beside_sites(&run, &[turnout()], 1);
        assert!(sites.contains(&BesideSite::Liftable { piece: 2 }));
        assert!(!sites.iter().any(|s| matches!(
            s,
            BesideSite::Attached {
                piece: 1,
                end: 1,
                ..
            }
        )));
        assert!(sites.iter().any(|s| matches!(
            s,
            BesideSite::Attached {
                piece: 2,
                end: 1,
                ..
            }
        )));
    }

    #[test]
    fn a_partner_that_does_not_join_exactly_does_not_carry_the_run_on() {
        let mut run = model_run();
        run[1].ends[0].pose = pose(16, 1, 8);
        let sites = beside_sites(&run, &[], 0);
        assert!(!sites
            .iter()
            .any(|s| matches!(s, BesideSite::Attached { piece: 1, .. })));
    }

    #[test]
    fn a_candidate_whose_far_end_lands_on_track_it_does_not_join_is_refused() {
        let mut run = model_run();
        run.push(BesidePiece {
            liftable: false,
            ends: vec![end(pose(-16, 0, 4), None), end(pose(-16, 16, 12), None)],
            routes: run_routes(),
        });
        let crossing = BesideCandidate {
            ends: vec![
                pose(0, 0, 8),
                pose(16, 0, 0),
                pose(8, 8, 4),
                pose(8, -8, 12),
            ],
            routes: vec![
                BesideRoute { from: 0, to: 1 },
                BesideRoute { from: 2, to: 3 },
            ],
        };
        let sites = beside_sites(&run, std::slice::from_ref(&crossing), 0);
        let from_west = sites
            .iter()
            .filter(|s| {
                matches!(
                    s,
                    BesideSite::Attached {
                        piece: 0,
                        end: 0,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(from_west, 0);
        let from_east = sites
            .iter()
            .filter(|s| {
                matches!(
                    s,
                    BesideSite::Attached {
                        piece: 1,
                        end: 1,
                        ..
                    }
                )
            })
            .count();
        assert_eq!(from_east, 4);
    }

    #[test]
    fn a_run_in_its_own_frame_offers_the_same_beside_joins_in_that_frame() {
        let world = beside_sites(&model_run(), &[turnout()], 0);
        let mut run = model_run();
        for piece in &mut run {
            for held in &mut piece.ends {
                held.frame = 7;
            }
        }
        let framed = beside_sites(&run, &[turnout()], 0);
        assert_eq!(framed.len(), world.len());
        for (framed, world) in framed.iter().zip(&world) {
            match (framed, world) {
                (
                    BesideSite::Attached {
                        frame: 7,
                        placement: a,
                        ..
                    },
                    BesideSite::Attached {
                        frame: 0,
                        placement: b,
                        ..
                    },
                ) => assert_eq!(a, b),
                (BesideSite::Reached { piece: a }, BesideSite::Reached { piece: b }) => {
                    assert_eq!(a, b);
                }
                _ => panic!("a framed run offers another site"),
            }
        }
    }

    #[test]
    fn a_switch_the_model_holds_offers_its_open_branch_as_a_standing_outlet() {
        let mut run = model_run();
        run[1].ends[1].partner = Some(4);
        let switch = turnout();
        run.push(BesidePiece {
            liftable: false,
            ends: vec![
                end(pose(32, 0, 8), Some(3)),
                end(pose(64, 0, 0), None),
                end(compose_pose16(&pose(32, 0, 0), &switch.ends[2]), None),
            ],
            routes: switch.routes.clone(),
        });
        let sites: Vec<_> = beside_sites(&run, &[], 0)
            .into_iter()
            .filter(|site| !matches!(site, BesideSite::Reached { .. }))
            .collect();
        assert_eq!(
            sites,
            [BesideSite::Standing {
                piece: 2,
                role: BesideRole::Turnout,
                matched: [0, 1],
                carries: [2, 2],
                frame: 0,
            }]
        );
    }
}
