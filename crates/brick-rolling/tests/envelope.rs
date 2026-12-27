use brick_rolling::{
    Bogie, Element, Envelope, Guide, GuideEdge, Guideway, LocalBox, Outcome, Path, Point, Progress,
    RailBand, Real, Rigid, Section, Sweep, Train, Verdict, Window, WorldBox,
};

const R40: f64 = 800.0;
const PIVOT: f64 = 250.0;
const HALF_AXLES: f64 = 15.0;
const HALF_WIDTH: f64 = 60.0;
const HALF_LENGTH: f64 = 350.0;
const BUDGET: u32 = 100_000;
const SMALL_BUDGET: u32 = 1_000;

fn car_body(half_length: f64) -> Rigid {
    Rigid::new(vec![LocalBox {
        min: [-half_length, 8.0, -HALF_WIDTH],
        max: [half_length, 120.0, HALF_WIDTH],
    }])
    .unwrap()
}

fn bogie(at: f64) -> Bogie {
    Bogie {
        lead: at + HALF_AXLES,
        trail: at - HALF_AXLES,
        axle_z: 0.0,
        pivot: [at, 0.0],
        rigid: Some(
            Rigid::new(vec![LocalBox {
                min: [-20.0, -4.0, -40.0],
                max: [20.0, 20.0, 40.0],
            }])
            .unwrap(),
        ),
    }
}

fn coach() -> Section {
    Section::new(
        Guide::Bogie(0),
        Guide::Bogie(1),
        vec![bogie(PIVOT), bogie(-PIVOT)],
        car_body(HALF_LENGTH),
    )
    .unwrap()
}

fn wagon() -> Section {
    let body = Rigid::new(vec![
        LocalBox {
            min: [-90.0, 8.0, -50.0],
            max: [130.0, 64.0, 50.0],
        },
        LocalBox {
            min: [-40.0, 64.0, -30.0],
            max: [60.0, 96.0, 30.0],
        },
    ])
    .unwrap();
    Section::new(
        Guide::Axle { x: 50.0, z: 0.0 },
        Guide::Axle { x: -30.0, z: 0.0 },
        Vec::new(),
        body,
    )
    .unwrap()
}

fn level(path: Path) -> Window {
    Window {
        rear_end: path.end(),
        path,
        open_end: false,
        rail: RailBand::level(0.0),
        min_radius: R40,
    }
}

fn straight() -> Window {
    level(Path::new(vec![Element::line(
        Point::exact(-2000.0, 0.0),
        Point::exact(2000.0, 0.0),
    )]))
}

fn straight_curve_straight() -> Window {
    let first = Element::line(Point::exact(0.0, 0.0), Point::exact(1000.0, 0.0));
    let curve = Element::arc(
        Point::exact(1000.0, 0.0),
        Point::exact(1.0, 0.0),
        Point::exact(1000.0 + R40, R40),
    )
    .unwrap();
    let last = Element::line(
        Point::exact(1000.0 + R40, R40),
        Point::exact(1000.0 + R40, R40 + 1000.0),
    );
    level(Path::new(vec![first, curve, last]))
}

fn onto_a_loosely_placed_joint() -> Window {
    let loose = |value: f64| Real::between(value - 1e-7, value + 1e-7);
    let first = Element::line(Point::exact(0.0, 0.0), Point::exact(1000.0, 0.0));
    let curve = Element::arc(
        Point::exact(1000.0, 0.0),
        Point::exact(1.0, 0.0),
        Point {
            x: loose(1000.0 + R40),
            z: loose(R40),
        },
    )
    .unwrap();
    level(Path::new(vec![first, curve]))
}

fn uphill() -> Window {
    Window {
        rail: RailBand {
            low: Real::exact(0.0),
            high: Real::exact(200.0),
            slope: 0.05,
        },
        ..straight()
    }
}

fn plan_box(x0: f64, x1: f64, z0: f64, z1: f64, y0: f64, y1: f64) -> WorldBox {
    WorldBox {
        min: [x0, y0, z0],
        max: [x1, y1, z1],
    }
}

fn check(window: &Window, section: &Section, obstacle: WorldBox) -> Outcome {
    let mut budget = BUDGET;
    Sweep::new(window, section).check(&[obstacle], &mut budget)
}

fn conflicts(outcome: Outcome) -> bool {
    matches!(outcome, Outcome::Conflict { .. })
}

#[test]
fn a_platform_flush_with_the_car_side_on_a_straight_is_clear_and_a_sixteenth_closer_is_not() {
    let window = straight();
    let section = coach();
    let flush = plan_box(-100.0, 100.0, HALF_WIDTH, 140.0, 0.0, 40.0);
    assert_eq!(check(&window, &section, flush), Outcome::Clear);
    let closer = plan_box(-100.0, 100.0, HALF_WIDTH - 0.0625, 140.0, 0.0, 40.0);
    assert!(conflicts(check(&window, &section, closer)));
}

#[test]
fn a_deck_resting_on_the_car_roof_is_clear_and_one_lower_is_too_low() {
    let window = straight();
    let section = coach();
    let resting = plan_box(-200.0, 200.0, -300.0, 300.0, 120.0, 150.0);
    assert_eq!(check(&window, &section, resting), Outcome::Clear);
    let low = plan_box(-200.0, 200.0, -300.0, 300.0, 119.0, 150.0);
    assert!(conflicts(check(&window, &section, low)));
}

fn along_bisector(radius: f64) -> [f64; 2] {
    let centre = [1000.0, R40];
    let half = core::f64::consts::FRAC_1_SQRT_2;
    [centre[0] + radius * half, centre[1] - radius * half]
}

fn post_at(radius: f64) -> WorldBox {
    let [x, z] = along_bisector(radius);
    plan_box(x - 2.0, x + 2.0, z - 2.0, z + 2.0, 0.0, 100.0)
}

#[test]
fn a_post_inside_the_curve_that_a_straight_would_clear_is_hit_by_the_car_middle() {
    let window = straight_curve_straight();
    let section = coach();
    let pivot_radius = (R40 * R40 - HALF_AXLES * HALF_AXLES).sqrt();
    let chord_distance = (pivot_radius * pivot_radius - PIVOT * PIVOT).sqrt();
    let inner = chord_distance - HALF_WIDTH;
    assert!(R40 - inner > 2.0 * HALF_WIDTH * 0.8);
    assert!(conflicts(check(&window, &section, post_at(inner + 5.0))));
    assert_eq!(
        check(&window, &section, post_at(inner - 10.0)),
        Outcome::Clear
    );
}

#[test]
fn a_post_the_car_reaches_on_a_curve_ending_at_a_loosely_placed_joint_is_in_the_way_within_a_small_budget(
) {
    let window = onto_a_loosely_placed_joint();
    let section = coach();
    let pivot_radius = (R40 * R40 - HALF_AXLES * HALF_AXLES).sqrt();
    let chord_distance = (pivot_radius * pivot_radius - PIVOT * PIVOT).sqrt();
    let inner = chord_distance - HALF_WIDTH;
    let mut budget = SMALL_BUDGET;
    let outcome = Sweep::new(&window, &section).check(&[post_at(inner + 5.0)], &mut budget);
    assert!(conflicts(outcome), "{outcome:?} with {budget} left");
}

#[test]
fn a_box_only_reached_if_the_car_leans_on_a_slope_stays_unsure_without_spending_the_budget() {
    let window = uphill();
    let section = coach();
    let mut budget = BUDGET;
    let beside = plan_box(-100.0, 100.0, HALF_WIDTH + 2.0, 140.0, 80.0, 240.0);
    let outcome = Sweep::new(&window, &section).check(&[beside], &mut budget);
    assert_eq!(outcome, Outcome::Unsure);
    assert!(BUDGET - budget < SMALL_BUDGET, "used {}", BUDGET - budget);
}

#[test]
fn a_post_outside_the_curve_is_hit_by_the_car_ends_swinging_out() {
    let window = straight_curve_straight();
    let section = coach();
    let pivot_radius = (R40 * R40 - HALF_AXLES * HALF_AXLES).sqrt();
    let chord_distance = (pivot_radius * pivot_radius - PIVOT * PIVOT).sqrt();
    let outer = (HALF_LENGTH * HALF_LENGTH
        + (chord_distance + HALF_WIDTH) * (chord_distance + HALF_WIDTH))
        .sqrt();
    assert!(outer - R40 > HALF_WIDTH + 20.0);
    assert!(conflicts(check(&window, &section, post_at(outer - 6.0))));
    assert_eq!(
        check(&window, &section, post_at(outer + 6.0)),
        Outcome::Clear
    );
}

#[test]
fn a_short_car_on_the_same_curve_clears_the_post_the_long_car_hits() {
    let window = straight_curve_straight();
    let short = Section::new(
        Guide::Bogie(0),
        Guide::Bogie(1),
        vec![bogie(100.0), bogie(-100.0)],
        car_body(150.0),
    )
    .unwrap();
    let long = coach();
    let post = post_at(R40 + 80.0);
    assert!(conflicts(check(&window, &long, post)));
    assert_eq!(check(&window, &short, post), Outcome::Clear);
}

#[test]
fn a_fixed_axle_wagon_swings_its_long_overhang_outward() {
    let window = straight_curve_straight();
    let section = wagon();
    let mut budget = BUDGET;
    let sweep = Sweep::new(&window, &section);
    let far = post_at(R40 + 200.0);
    assert_eq!(sweep.check(&[far], &mut budget), Outcome::Clear);
    let static_side = post_at(R40 + 52.0);
    assert!(conflicts(sweep.check(&[static_side], &mut budget)));
}

struct Loop {
    edges: Vec<GuideEdge>,
    next: Vec<Vec<u32>>,
}

impl Guideway for Loop {
    fn edges(&self) -> &[GuideEdge] {
        &self.edges
    }

    fn successors(&self, edge: usize) -> &[u32] {
        &self.next[edge]
    }

    fn reverse(&self, edge: usize) -> usize {
        edge ^ 1
    }
}

fn reversed(element: &Element) -> Element {
    match *element {
        Element::Line { from, to } => Element::line(to, from),
        Element::Arc { .. } => {
            let tangent = element.tangent(1.0);
            let back = Point {
                x: tangent.x.negated(),
                z: tangent.z.negated(),
            };
            Element::arc(element.end(), back, element.point(0.0)).unwrap()
        }
    }
}

fn arc(from: (f64, f64), heading: (f64, f64), to: (f64, f64)) -> Element {
    Element::arc(
        Point::exact(from.0, from.1),
        Point::exact(heading.0, heading.1),
        Point::exact(to.0, to.1),
    )
    .unwrap()
}

fn oval() -> Loop {
    let straight = 1600.0;
    let top = 2.0 * R40;
    let forward = [
        Element::line(Point::exact(0.0, 0.0), Point::exact(straight, 0.0)),
        arc((straight, 0.0), (1.0, 0.0), (straight + R40, R40)),
        arc((straight + R40, R40), (0.0, 1.0), (straight, top)),
        Element::line(Point::exact(straight, top), Point::exact(0.0, top)),
        arc((0.0, top), (-1.0, 0.0), (-R40, R40)),
        arc((-R40, R40), (0.0, -1.0), (0.0, 0.0)),
    ];
    let count = forward.len();
    let mut edges = Vec::new();
    let mut next = Vec::new();
    for (index, element) in forward.iter().enumerate() {
        edges.push(GuideEdge {
            elements: vec![*element],
            rail: RailBand::level(0.0),
            owner: index as u32,
        });
        edges.push(GuideEdge {
            elements: vec![reversed(element)],
            rail: RailBand::level(0.0),
            owner: index as u32,
        });
        next.push(vec![(2 * ((index + 1) % count)) as u32]);
        next.push(vec![(2 * ((index + count - 1) % count) + 1) as u32]);
    }
    Loop { edges, next }
}

#[test]
fn an_envelope_over_a_loop_names_the_curve_where_a_post_inside_it_is_hit() {
    let track = oval();
    let mut envelope = Envelope::new(
        &track,
        vec![Train {
            section: coach(),
            starts: vec![0],
        }],
    );
    let centre = [1600.0, R40];
    let half = core::f64::consts::FRAC_1_SQRT_2;
    let at = [centre[0] + 720.0 * half, centre[1] - 720.0 * half];
    let post = plan_box(
        at[0] - 2.0,
        at[0] + 2.0,
        at[1] - 2.0,
        at[1] + 2.0,
        0.0,
        100.0,
    );
    let Verdict::Conflict(witness) = envelope.check(&[post], BUDGET) else {
        panic!("expected the post inside the curve to be in the envelope");
    };
    let owner = track.edges[witness.edge as usize].owner;
    assert!(owner <= 2, "named piece {owner}");
    let infield = plan_box(200.0, 1400.0, 300.0, 1300.0, 0.0, 100.0);
    assert_eq!(envelope.check(&[infield], BUDGET), Verdict::Clear);
}

#[test]
fn a_check_advanced_a_unit_at_a_time_reaches_the_verdict_of_one_run_to_the_end() {
    let track = oval();
    let trains = || {
        vec![Train {
            section: coach(),
            starts: vec![0],
        }]
    };
    let centre = [1600.0, R40];
    let half = core::f64::consts::FRAC_1_SQRT_2;
    let at = [centre[0] + 720.0 * half, centre[1] - 720.0 * half];
    let post = plan_box(
        at[0] - 2.0,
        at[0] + 2.0,
        at[1] - 2.0,
        at[1] + 2.0,
        0.0,
        100.0,
    );
    let infield = plan_box(200.0, 1400.0, 300.0, 1300.0, 0.0, 100.0);
    for obstacles in [vec![post], vec![infield], vec![infield, post]] {
        let whole = Envelope::new(&track, trains()).check(&obstacles, BUDGET);
        let mut sliced = Envelope::new(&track, trains());
        let mut check = sliced.begin_check(&obstacles, BUDGET);
        let mut calls = 0;
        let verdict = loop {
            calls += 1;
            if let Progress::Done(verdict) = sliced.advance_check(&mut check, 1) {
                break verdict;
            }
        };
        assert_eq!(verdict, whole);
        assert!(calls > 1, "{calls} call");
    }
}

#[test]
fn a_deck_between_the_wheels_is_clear_and_one_under_a_wheel_or_up_at_the_axle_is_not() {
    let part = |x: f64, y: [f64; 2], z: [f64; 2]| LocalBox {
        min: [-x, y[0], z[0]],
        max: [x, y[1], z[1]],
    };
    let wheels = part(20.0, [-8.0, 40.0], [-52.0, 52.0]);
    let apart = vec![
        part(20.0, [-8.0, 40.0], [-52.0, -42.0]),
        part(4.0, [12.0, 20.0], [-42.0, 42.0]),
        part(20.0, [-8.0, 40.0], [42.0, 52.0]),
    ];
    let wagon = |body: Rigid| {
        Section::new(
            Guide::Axle { x: 10.0, z: 0.0 },
            Guide::Axle { x: -10.0, z: 0.0 },
            Vec::new(),
            body,
        )
        .unwrap()
    };
    let solid = wagon(Rigid::new(vec![wheels]).unwrap());
    let open = wagon(
        Rigid::new(vec![wheels])
            .unwrap()
            .with_columns(vec![apart])
            .unwrap(),
    );
    let window = straight();
    let deck = |half: f64, top: f64| plan_box(-40.0, 40.0, -half, half, -16.0, top);

    assert!(conflicts(check(&window, &solid, deck(40.0, 0.0))));
    assert_eq!(check(&window, &open, deck(40.0, 0.0)), Outcome::Clear);
    assert_eq!(check(&window, &open, deck(42.0, 12.0)), Outcome::Clear);
    assert!(conflicts(check(&window, &open, deck(43.0, 0.0))));
    assert!(conflicts(check(&window, &open, deck(40.0, 13.0))));
}

#[test]
fn an_envelope_with_no_trains_is_empty_and_clear() {
    let track = oval();
    let mut envelope = Envelope::new(&track, Vec::new());
    assert!(envelope.is_empty());
    let anything = plan_box(0.0, 100.0, -100.0, 100.0, 0.0, 100.0);
    assert_eq!(envelope.check(&[anything], BUDGET), Verdict::Clear);
}

#[test]
fn a_train_reaches_only_the_track_joined_to_where_it_stands() {
    let mut track = oval();
    let detached = Element::line(Point::exact(0.0, 5000.0), Point::exact(2000.0, 5000.0));
    track.edges.push(GuideEdge {
        elements: vec![detached],
        rail: RailBand::level(0.0),
        owner: 99,
    });
    track.edges.push(GuideEdge {
        elements: vec![reversed(&detached)],
        rail: RailBand::level(0.0),
        owner: 99,
    });
    track.next.push(Vec::new());
    track.next.push(Vec::new());
    let mut envelope = Envelope::new(
        &track,
        vec![Train {
            section: coach(),
            starts: vec![0],
        }],
    );
    let on_detached = plan_box(900.0, 1100.0, 4990.0, 5010.0, 0.0, 100.0);
    assert_eq!(envelope.check(&[on_detached], BUDGET), Verdict::Clear);
}

#[test]
fn track_between_two_pieces_that_cannot_be_read_is_still_swept() {
    let middle = Element::line(Point::exact(0.0, 0.0), Point::exact(2000.0, 0.0));
    let edge = |elements: Vec<Element>, owner: u32| GuideEdge {
        elements,
        rail: RailBand::level(0.0),
        owner,
    };
    let track = Loop {
        edges: vec![
            edge(vec![middle], 0),
            edge(vec![reversed(&middle)], 0),
            edge(Vec::new(), 1),
            edge(Vec::new(), 1),
            edge(Vec::new(), 2),
            edge(Vec::new(), 2),
        ],
        next: vec![vec![2], vec![5], Vec::new(), vec![1], vec![0], Vec::new()],
    };
    let mut envelope = Envelope::new(
        &track,
        vec![Train {
            section: coach(),
            starts: vec![0],
        }],
    );
    let on_the_rails = plan_box(900.0, 1100.0, -10.0, 10.0, 0.0, 100.0);
    assert!(matches!(
        envelope.check(&[on_the_rails], BUDGET),
        Verdict::Conflict(_)
    ));
}

#[test]
fn a_model_only_one_train_reaches_names_that_train_even_when_both_trains_share_the_section() {
    let mut track = oval();
    let detached = Element::line(Point::exact(0.0, 5000.0), Point::exact(2000.0, 5000.0));
    track.edges.push(GuideEdge {
        elements: vec![detached],
        rail: RailBand::level(0.0),
        owner: 99,
    });
    track.edges.push(GuideEdge {
        elements: vec![reversed(&detached)],
        rail: RailBand::level(0.0),
        owner: 99,
    });
    track.next.push(Vec::new());
    track.next.push(Vec::new());
    let on_oval = Train {
        section: coach(),
        starts: vec![0],
    };
    let on_detached = Train {
        section: coach(),
        starts: vec![track.edges.len() - 2],
    };
    let mut envelope = Envelope::new(&track, vec![on_oval, on_detached]);
    let beside_detached = plan_box(900.0, 1100.0, 4990.0, 5010.0, 0.0, 100.0);
    let centre = [1600.0, R40];
    let half = core::f64::consts::FRAC_1_SQRT_2;
    let at = [centre[0] + 720.0 * half, centre[1] - 720.0 * half];
    let inside_curve = plan_box(
        at[0] - 2.0,
        at[0] + 2.0,
        at[1] - 2.0,
        at[1] + 2.0,
        0.0,
        100.0,
    );

    let Verdict::Conflict(detached_witness) = envelope.check(&[beside_detached], BUDGET) else {
        panic!("expected the box on the detached straight to be in the envelope");
    };
    let Verdict::Conflict(curve_witness) = envelope.check(&[inside_curve], BUDGET) else {
        panic!("expected the post inside the curve to be in the envelope");
    };
    assert_eq!(
        (
            envelope.sections().len(),
            envelope.reached_by(&detached_witness),
            envelope.reached_by(&curve_witness),
        ),
        (1, &[1][..], &[0][..])
    );
}

fn buffered_straight(pieces: u32) -> (Window, f64) {
    let elements = (0..pieces)
        .map(|k| {
            let x0 = 320.0 * f64::from(k);
            Element::line(Point::exact(x0, 0.0), Point::exact(x0 + 320.0, 0.0))
        })
        .collect();
    let path = Path::new(elements);
    let window = Window {
        rear_end: path.end(),
        path,
        open_end: false,
        rail: RailBand::level(24.0),
        min_radius: f64::INFINITY,
    };
    (window, 320.0 * f64::from(pieces))
}

fn measured_bogie(lead: f64, trail: f64, axle_z: f64, pivot: f64) -> Bogie {
    Bogie {
        lead,
        trail,
        axle_z,
        pivot: [pivot, 0.0],
        rigid: Some(
            Rigid::new(vec![LocalBox {
                min: [-50.0, -4.0, -40.0],
                max: [50.0, 20.0, 40.0],
            }])
            .unwrap(),
        ),
    }
}

fn measured_locomotive() -> Section {
    Section::new(
        Guide::Bogie(0),
        Guide::Bogie(1),
        vec![
            measured_bogie(
                230.000_014_494_598_5,
                110.000_027_874_225_96,
                -0.004_722,
                180.000_020_069_443_3,
            ),
            measured_bogie(
                -110.000_023_152_004_26,
                -230.000_009_772_376_84,
                -0.005_278,
                -180.000_020_069_443_3,
            ),
        ],
        Rigid::new(vec![LocalBox {
            min: [-330.028_263_480_647, 8.0, -88.791_481_187_196_2],
            max: [330.028_447_647_293_2, 120.0, 88.662_147_868_283_16],
        }])
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn at_a_buffer_the_last_stretch_and_the_front_overhang_are_in_the_way_and_beyond_them_is_clear() {
    let (window, end) = buffered_straight(4);
    let section = measured_locomotive();
    let beside = plan_box(end - 60.0, end - 20.0, 60.0, 120.0, 40.0, 80.0);
    assert!(conflicts(check(&window, &section, beside)));
    let overhang = plan_box(end + 10.0, end + 30.0, -20.0, 20.0, 40.0, 80.0);
    assert!(conflicts(check(&window, &section, overhang)));
    let mut budget = BUDGET;
    let past = plan_box(end + 300.0, end + 320.0, -20.0, 20.0, 40.0, 80.0);
    assert_eq!(
        Sweep::new(&window, &section).check(&[past], &mut budget),
        Outcome::Clear
    );
    assert!(BUDGET - budget < 100, "used {}", BUDGET - budget);
}
