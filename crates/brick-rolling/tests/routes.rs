use brick_rolling::{Follow, Motion, RouteKind, Router, TrackGraph};

struct Builder {
    next: Vec<Vec<u32>>,
    placement: Vec<u32>,
    length: Vec<f64>,
}

impl Builder {
    fn new(pieces: usize) -> Builder {
        Builder {
            next: vec![Vec::new(); pieces * 2],
            placement: (0..pieces * 2).map(|e| (e / 2) as u32).collect(),
            length: vec![320.0; pieces * 2],
        }
    }

    fn join(&mut self, from: u32, to: u32) {
        self.next[from as usize].push(to);
        self.next[(to ^ 1) as usize].push(from ^ 1);
    }

    fn build(self) -> TrackGraph {
        let mut start = vec![0u32];
        let mut list = Vec::new();
        for n in &self.next {
            list.extend_from_slice(n);
            start.push(list.len() as u32);
        }
        TrackGraph::new(start, list, self.placement, self.length).unwrap()
    }
}

fn ring(pieces: usize) -> TrackGraph {
    let mut b = Builder::new(pieces);
    for p in 0..pieces as u32 {
        b.join(2 * p, 2 * ((p + 1) % pieces as u32));
    }
    b.build()
}

fn siding() -> TrackGraph {
    let mut b = Builder::new(8);
    let main = [0u32, 1, 2, 3, 4, 5];
    for k in 0..main.len() {
        let from = 2 * main[k];
        let to = 2 * main[(k + 1) % main.len()];
        b.join(from, to);
    }
    b.join(2, 2 * 6);
    b.join(2 * 6, 2 * 7);
    b.join(2 * 7, 2 * 3);
    b.build()
}

fn ring_with_shortcuts() -> TrackGraph {
    let ring = 24u32;
    let shortcuts = [
        (15u32, 0u32, 4u32, false),
        (11, 15, 1, false),
        (9, 10, 7, true),
    ];
    let pieces = ring + shortcuts.iter().map(|s| s.2).sum::<u32>();
    let mut b = Builder::new(pieces as usize);
    let mut starts = Vec::new();
    let mut chord = ring;
    for &(_, _, length, _) in &shortcuts {
        starts.push(chord);
        chord += length;
    }
    for p in 0..ring {
        let mut later = Vec::new();
        for (&(from, to, length, ahead), &first) in shortcuts.iter().zip(&starts) {
            if from != p {
                continue;
            }
            let mut seq = vec![2 * from];
            seq.extend((0..length).map(|m| 2 * (first + m)));
            seq.push(2 * to);
            for w in seq.windows(2) {
                if ahead {
                    b.join(w[0], w[1]);
                } else {
                    later.push((w[0], w[1]));
                }
            }
        }
        b.join(2 * p, 2 * ((p + 1) % ring));
        for (from, to) in later {
            b.join(from, to);
        }
    }
    b.build()
}

fn crossover_ladder(rungs: u32) -> TrackGraph {
    let mut b = Builder::new(3 * rungs as usize);
    for p in 0..rungs - 1 {
        b.join(2 * p, 2 * (p + 1));
        b.join(2 * (rungs + p), 2 * (rungs + p + 1));
    }
    for p in 0..rungs {
        let crossover = 2 * rungs + p;
        b.join(2 * p, 2 * crossover);
        b.join(2 * crossover, 2 * (rungs + (p + 1) % rungs));
    }
    b.build()
}

fn line(pieces: usize) -> TrackGraph {
    let mut b = Builder::new(pieces);
    for p in 0..pieces as u32 - 1 {
        b.join(2 * p, 2 * (p + 1));
    }
    b.build()
}

fn pieces(edges: &[u32]) -> Vec<u32> {
    let mut out: Vec<u32> = edges.iter().map(|e| e / 2).collect();
    out.sort_unstable();
    out.dedup();
    out
}

#[test]
fn a_ring_offers_a_loop_each_way_and_the_train_runs_round_it() {
    let mut router = Router::new(ring(6), 1);
    let routes = router.find(0, 0).unwrap().to_vec();
    assert_eq!(routes.len(), 2);
    assert!(routes.iter().all(|r| r.kind == RouteKind::Loop));
    assert!(!routes[0].behind && routes[1].behind);
    assert_eq!(routes[0].length, 6.0 * 320.0);
    assert!(router.assign(0, Some(0), 0));
    let mut edge = 0;
    for _ in 0..12 {
        assert_eq!(router.motion(0, edge, 300.0, false), Motion::Run);
        match router.follow(0, edge) {
            Follow::Next(next) => edge = next,
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(edge, 0);
}

#[test]
fn a_loop_behind_the_train_turns_it_first() {
    let mut router = Router::new(ring(4), 1);
    router.find(0, 2).unwrap();
    assert!(router.assign(0, Some(1), 2));
    assert_eq!(router.motion(0, 2, 300.0, false), Motion::Hold);
    assert_eq!(router.motion(0, 2, 300.0, true), Motion::Turn);
    router.turned(0, 3);
    assert_eq!(router.motion(0, 3, 300.0, true), Motion::Run);
    assert_eq!(router.follow(0, 3), Follow::Next(1));
}

#[test]
fn two_trains_on_a_passing_siding_get_different_loops() {
    let mut router = Router::new(siding(), 2);
    router.find(0, 2 * 2).unwrap();
    router.find(1, 2 * 4).unwrap();
    assert_eq!(router.dispatch(&[2 * 2, 2 * 4]), 2);
    let first = router.routes(0)[router.chosen(0).unwrap()].clone();
    let second = router.routes(1)[router.chosen(1).unwrap()].clone();
    assert_ne!(pieces(&first.edges), pieces(&second.edges));
    assert!(!first.behind && !second.behind);
}

#[test]
fn a_dead_end_line_shuttles_and_turns_at_both_ends() {
    let mut router = Router::new(line(3), 1);
    let routes = router.find(0, 2).unwrap().to_vec();
    assert_eq!(routes.len(), 1);
    assert_eq!(routes[0].kind, RouteKind::Shuttle);
    assert_eq!(routes[0].length, 3.0 * 320.0);
    assert!(router.assign(0, Some(0), 2));
    assert_eq!(router.follow(0, 2), Follow::Next(4));
    assert_eq!(router.follow(0, 4), Follow::Turn);
    assert_eq!(router.motion(0, 4, 0.0, false), Motion::Run);
    assert_eq!(router.motion(0, 4, 300.0, false), Motion::Hold);
    assert_eq!(router.motion(0, 4, 300.0, true), Motion::Turn);
    router.turned(0, 5);
    assert_eq!(router.motion(0, 5, 300.0, true), Motion::Run);
    assert_eq!(router.follow(0, 5), Follow::Next(3));
    assert_eq!(router.follow(0, 3), Follow::Next(1));
    assert_eq!(router.follow(0, 1), Follow::Turn);
    router.turned(0, 0);
    assert_eq!(router.follow(0, 0), Follow::Next(2));
}

#[test]
fn a_ring_with_shortcuts_offers_its_shortest_loop() {
    let mut router = Router::new(ring_with_shortcuts(), 1);
    let routes = router.find(0, 0).unwrap().to_vec();
    let shortest = routes
        .iter()
        .filter(|r| r.kind == RouteKind::Loop)
        .map(|r| r.length)
        .fold(f64::INFINITY, f64::min);
    assert_eq!(shortest, 18.0 * 320.0);
}

#[test]
fn a_crossover_ladder_still_offers_shuttles_when_the_loop_search_runs_out() {
    let mut router = Router::new(crossover_ladder(2_000), 1);
    let routes = router.find(0, 2 * 1_000).unwrap().to_vec();
    assert!(!routes.is_empty());
    assert!(routes.iter().all(|r| r.kind == RouteKind::Shuttle));
}

#[test]
fn releasing_a_route_hands_the_train_back() {
    let mut router = Router::new(ring(4), 1);
    router.find(0, 0).unwrap();
    assert!(router.assign(0, Some(0), 0));
    assert!(router.assign(0, None, 0));
    assert_eq!(router.motion(0, 0, 300.0, true), Motion::Manual);
    assert_eq!(router.follow(0, 0), Follow::Off);
    assert!(!router.assign(0, Some(9), 0));
}

#[test]
fn starting_every_train_gives_one_on_the_siding_a_loop_through_the_siding() {
    let mut router = Router::new(siding(), 1);
    router.find(0, 0).unwrap();
    let siding_piece = 6;
    assert_eq!(router.dispatch(&[2 * siding_piece]), 1);
    let taken = &router.routes(0)[router.chosen(0).unwrap()];
    assert!(pieces(&taken.edges).contains(&siding_piece));
}

#[test]
fn a_train_too_long_to_leave_the_end_it_turned_at_does_not_turn_again() {
    let mut router = Router::new(line(2), 1);
    router.find(0, 2).unwrap();
    assert!(router.assign(0, Some(0), 2));
    assert_eq!(router.motion(0, 2, 300.0, true), Motion::Turn);
    router.turned(0, 1);
    assert_eq!(router.motion(0, 1, 290.0, true), Motion::Run);
    assert_eq!(router.motion(0, 1, 290.0, true), Motion::Run);
    assert_eq!(router.motion(0, 1, 295.0, false), Motion::Run);
    assert_eq!(router.motion(0, 1, 300.0, true), Motion::Turn);
}
