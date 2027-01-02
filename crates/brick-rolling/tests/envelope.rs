use brick_rolling::{
    Bogie, Element, Envelope, Guide, GuideEdge, Guideway, LocalBox, Outcome, Outline, Path, Point,
    Progress, RailBand, Real, Rigid, Section, Sweep, Train, Verdict, Window, WorldBox,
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
    wagon_with_roof(30.0)
}

fn wagon_with_roof(half_width: f64) -> Section {
    let body = Rigid::new(vec![
        LocalBox {
            min: [-90.0, 8.0, -50.0],
            max: [130.0, 64.0, 50.0],
        },
        LocalBox {
            min: [-40.0, 64.0, -half_width],
            max: [60.0, 96.0, half_width],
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

const HEADINGS: [(f64, f64); 4] = [(1.0, 0.0), (0.0, 1.0), (-1.0, 0.0), (0.0, -1.0)];
const STRAIGHT: f64 = 320.0;
const OUTLINE_STEP: f64 = 320.0;
const OUTLINE_BIN: f64 = 80.0;

#[derive(Clone, Copy, Debug, PartialEq)]
struct End {
    at: (f64, f64),
    heading: usize,
}

#[derive(Clone, Copy, Debug)]
struct Piece {
    owner: u32,
    from: End,
    turn: f64,
}

impl Piece {
    fn to(&self) -> End {
        let ((x, z), (dx, dz)) = (self.from.at, HEADINGS[self.from.heading]);
        if self.turn == 0.0 {
            return End {
                at: (x + STRAIGHT * dx, z + STRAIGHT * dz),
                heading: self.from.heading,
            };
        }
        let (nx, nz) = (-dz * self.turn, dx * self.turn);
        End {
            at: (x + R40 * (dx + nx), z + R40 * (dz + nz)),
            heading: (self.from.heading + if self.turn > 0.0 { 1 } else { 3 }) % 4,
        }
    }

    fn element(&self) -> Element {
        let (from, to) = (self.from, self.to());
        if self.turn == 0.0 {
            Element::line(
                Point::exact(from.at.0, from.at.1),
                Point::exact(to.at.0, to.at.1),
            )
        } else {
            arc(from.at, HEADINGS[from.heading], to.at)
        }
    }
}

fn turned(end: End) -> End {
    End {
        at: end.at,
        heading: (end.heading + 2) % 4,
    }
}

fn joined(pieces: &[Piece]) -> Loop {
    let mut edges = Vec::new();
    let mut ends = Vec::new();
    for piece in pieces {
        let forward = piece.element();
        for element in [forward, reversed(&forward)] {
            edges.push(GuideEdge {
                elements: vec![element],
                rail: RailBand::level(0.0),
                owner: piece.owner,
            });
        }
        ends.push((piece.from, piece.to()));
        ends.push((turned(piece.to()), turned(piece.from)));
    }
    let next = ends
        .iter()
        .map(|(_, to)| {
            (0..ends.len())
                .filter(|&edge| ends[edge].0 == *to)
                .map(|edge| edge as u32)
                .collect()
        })
        .collect();
    Loop { edges, next }
}

fn row_of(count: u32) -> Vec<Piece> {
    (0..count)
        .map(|owner| Piece {
            owner,
            from: End {
                at: (f64::from(owner) * STRAIGHT, 0.0),
                heading: 0,
            },
            turn: 0.0,
        })
        .collect()
}

fn standing_on(pieces: &[Piece], owner: u32, section: Section) -> Train {
    let index = pieces
        .iter()
        .position(|piece| piece.owner == owner)
        .unwrap();
    Train {
        section,
        starts: vec![2 * index],
    }
}

fn asked(envelope: &mut Envelope, question: u32, boxes: &[WorldBox]) -> Verdict {
    let mut check = envelope
        .begin_check(boxes, SMALL_BUDGET)
        .remembered_as(question);
    loop {
        if let Progress::Done(verdict) = envelope.advance_check(&mut check, usize::MAX) {
            return verdict;
        }
    }
}

#[test]
fn a_piece_laid_onto_the_line_asks_again_only_about_the_model_it_brings_the_train_to() {
    let mut pieces = row_of(8);
    let far = 7.0 * STRAIGHT;
    let trackside = [plan_box(100.0, 200.0, 70.0, 140.0, 0.0, 100.0)];
    let beyond_the_end = [plan_box(far + 700.0, far + 760.0, -20.0, 20.0, 0.0, 100.0)];
    let train = |pieces: &[Piece]| vec![standing_on(pieces, 0, coach())];
    let mut envelope = Envelope::new(&joined(&pieces), train(&pieces));
    assert_eq!(asked(&mut envelope, 1, &trackside), Verdict::Clear);
    assert_eq!(asked(&mut envelope, 2, &beyond_the_end), Verdict::Clear);

    let apart = Piece {
        owner: 90,
        from: End {
            at: (0.0, 9000.0),
            heading: 0,
        },
        turn: 0.0,
    };
    pieces.push(apart);
    let mut beside = Envelope::new(&joined(&pieces), train(&pieces));
    beside.take_over(envelope, vec![1, 2], None);
    assert_eq!(beside.settle(usize::MAX), Some(vec![1, 2]));

    pieces.extend(row_of(10).drain(8..));
    let mut longer = Envelope::new(&joined(&pieces), train(&pieces));
    longer.take_over(beside, vec![1, 2], None);
    assert_eq!(longer.settle(usize::MAX), Some(vec![1]));
    assert!(matches!(
        asked(&mut longer, 3, &beyond_the_end),
        Verdict::Conflict(_)
    ));
}

#[test]
fn a_wagon_swapped_for_one_with_a_wider_roof_on_the_same_track_is_asked_about_again() {
    let pieces = row_of(4);
    let swept_by =
        |section: Section| Envelope::new(&joined(&pieces), vec![standing_on(&pieces, 0, section)]);
    let beside = [plan_box(500.0, 560.0, 35.0, 45.0, 70.0, 90.0)];
    let mut envelope = swept_by(wagon());
    assert_eq!(asked(&mut envelope, 1, &beside), Verdict::Clear);
    let mut same = swept_by(wagon());
    same.take_over(envelope, vec![1], None);
    assert_eq!(same.settle(usize::MAX), Some(vec![1]));
    let mut other = swept_by(wagon_with_roof(48.0));
    other.take_over(same, vec![1], None);
    assert_eq!(other.settle(usize::MAX), Some(Vec::new()));
    assert!(matches!(
        asked(&mut other, 2, &beside),
        Verdict::Conflict(_)
    ));
}

#[test]
fn many_track_changes_before_any_answer_is_compared_are_compared_with_the_answers_themselves() {
    let pieces = row_of(8);
    let longer = row_of(10);
    let far = 7.0 * STRAIGHT;
    let trackside = [plan_box(100.0, 200.0, 70.0, 140.0, 0.0, 100.0)];
    let beyond_the_end = [plan_box(far + 700.0, far + 760.0, -20.0, 20.0, 0.0, 100.0)];
    let on =
        |pieces: &[Piece]| Envelope::new(&joined(pieces), vec![standing_on(pieces, 0, coach())]);
    let mut envelope = on(&pieces);
    assert_eq!(asked(&mut envelope, 1, &trackside), Verdict::Clear);
    assert_eq!(asked(&mut envelope, 2, &beyond_the_end), Verdict::Clear);
    let mut unfinished = 0;
    for change in 1..=100 {
        let mut next = on(if change % 2 == 0 { &pieces } else { &longer });
        next.take_over(envelope, vec![1, 2], None);
        unfinished += usize::from(next.settle(1).is_none());
        envelope = next;
    }
    assert_eq!(unfinished, 100);
    assert_eq!(envelope.settle(usize::MAX), Some(vec![1, 2]));
    let mut last = on(&longer);
    last.take_over(envelope, vec![1, 2], None);
    assert_eq!(last.settle(usize::MAX), Some(vec![1]));
}

#[test]
fn a_model_in_the_way_is_asked_about_again_after_every_track_change() {
    let pieces = row_of(8);
    let on_the_rails = [plan_box(1000.0, 1100.0, -20.0, 20.0, 0.0, 100.0)];
    let train = || vec![standing_on(&row_of(8), 0, coach())];
    let mut envelope = Envelope::new(&joined(&pieces), train());
    assert!(matches!(
        asked(&mut envelope, 1, &on_the_rails),
        Verdict::Conflict(_)
    ));
    let mut again = Envelope::new(&joined(&pieces), train());
    again.take_over(envelope, vec![1], None);
    assert_eq!(again.settle(usize::MAX), Some(Vec::new()));
}

#[test]
fn an_answer_refined_by_columns_stands_only_while_both_passes_meet_the_same_trains() {
    let pieces = row_of(8);
    let longer = row_of(10);
    let far = 7.0 * STRAIGHT;
    let on =
        |pieces: &[Piece]| Envelope::new(&joined(pieces), vec![standing_on(pieces, 0, coach())]);
    let arch = [plan_box(1000.0, far + 760.0, -200.0, 200.0, 0.0, 300.0)];
    let feet = [
        plan_box(1000.0, 1100.0, -200.0, -100.0, 0.0, 300.0),
        plan_box(1000.0, 1100.0, 100.0, 200.0, 0.0, 300.0),
    ];
    let mut envelope = on(&pieces);
    let mut whole = envelope.begin_check(&arch, SMALL_BUDGET).remembered_as(1);
    assert!(matches!(
        envelope.advance_check(&mut whole, usize::MAX),
        Progress::Done(Verdict::Conflict(_))
    ));
    let mut columns = envelope.refine_check(&whole, &feet, SMALL_BUDGET);
    assert_eq!(
        envelope.advance_check(&mut columns, usize::MAX),
        Progress::Done(Verdict::Clear)
    );
    let mut same = on(&pieces);
    same.take_over(envelope, vec![1], None);
    assert_eq!(same.settle(usize::MAX), Some(vec![1]));
    let mut extended = on(&longer);
    extended.take_over(same, vec![1], None);
    assert_eq!(extended.settle(usize::MAX), Some(Vec::new()));
}

#[test]
fn a_train_whose_columns_changed_is_asked_about_again() {
    let pieces = row_of(4);
    let whole = LocalBox {
        min: [-20.0, 0.0, -50.0],
        max: [20.0, 40.0, 50.0],
    };
    let side = |z: [f64; 2]| LocalBox {
        min: [-20.0, 0.0, z[0]],
        max: [20.0, 40.0, z[1]],
    };
    let swept_by = |columns: Vec<LocalBox>| {
        let body = Rigid::new(vec![whole])
            .unwrap()
            .with_columns(vec![columns])
            .unwrap();
        let section = Section::new(
            Guide::Axle { x: 10.0, z: 0.0 },
            Guide::Axle { x: -10.0, z: 0.0 },
            Vec::new(),
            body,
        )
        .unwrap();
        Envelope::new(&joined(&pieces), vec![standing_on(&pieces, 0, section)])
    };
    let deck = [plan_box(500.0, 560.0, -10.0, 10.0, 0.0, 20.0)];
    let mut envelope = swept_by(vec![side([-50.0, -30.0]), side([30.0, 50.0])]);
    assert_eq!(asked(&mut envelope, 1, &deck), Verdict::Clear);
    let mut solid = swept_by(vec![whole]);
    solid.take_over(envelope, vec![1], None);
    assert_eq!(solid.settle(usize::MAX), Some(Vec::new()));
    assert!(matches!(asked(&mut solid, 2, &deck), Verdict::Conflict(_)));
}

#[test]
fn an_outline_carried_over_two_track_changes_before_it_is_swept_again_equals_a_fresh_one() {
    let straight = row_of(4);
    let and_then = |pieces: &[Piece], turn: f64| {
        let end = pieces[pieces.len() - 1];
        let next = Piece {
            owner: end.owner + 1,
            from: end.to(),
            turn,
        };
        [pieces, &[next]].concat()
    };
    let curved = and_then(&straight, 1.0);
    let longer = and_then(&curved, 0.0);
    let on =
        |pieces: &[Piece]| Envelope::new(&joined(pieces), vec![standing_on(pieces, 0, coach())]);
    let mut envelope = on(&curved);
    let mut outline = Outline::new(OUTLINE_STEP, OUTLINE_BIN);
    assert!(envelope.advance_outline(&mut outline, usize::MAX));
    for pieces in [&longer, &straight] {
        let mut next = on(pieces);
        outline = next.take_over(envelope, Vec::new(), Some(outline)).unwrap();
        envelope = next;
    }
    assert!(envelope.advance_outline(&mut outline, usize::MAX));
    let (mut carried, mut fresh) = (Vec::new(), Vec::new());
    envelope.outline_segments(&outline, &mut carried, &mut Vec::new());
    on(&straight).edges(OUTLINE_STEP, OUTLINE_BIN, &mut fresh);
    assert_eq!(carried, fresh);
}

struct Dice(u64);

impl Dice {
    fn below(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }

    fn between(&mut self, low: f64, high: f64) -> f64 {
        low + (high - low) * self.below(4097) as f64 / 4096.0
    }
}

struct Model {
    boxes: Vec<WorldBox>,
    question: u32,
    verdict: Verdict,
}

fn random_boxes(dice: &mut Dice, pieces: &[Piece]) -> Vec<WorldBox> {
    let (x, z) = pieces[dice.below(pieces.len())].from.at;
    let (x, z) = (
        x + dice.between(-400.0, 400.0),
        z + dice.between(-400.0, 400.0),
    );
    (0..=dice.below(3))
        .map(|_| {
            let (x, z) = (x + dice.between(-90.0, 90.0), z + dice.between(-90.0, 90.0));
            let (wide, deep) = (dice.between(4.0, 160.0), dice.between(4.0, 160.0));
            let low = dice.between(0.0, 130.0);
            plan_box(x, x + wide, z, z + deep, low, low + 80.0)
        })
        .collect()
}

#[test]
fn answers_kept_over_random_track_and_train_changes_equal_a_full_check() {
    let mut dice = Dice(0x1234_5678_9abc_def1);
    let (mut kept, mut lost, mut changed) = (0, 0, 0);
    for _ in 0..12 {
        let mut pieces = row_of(6);
        let mut owner = pieces.len() as u32;
        let mut second = None;
        let trains = |pieces: &[Piece], second: Option<u32>| {
            let mut trains = vec![standing_on(pieces, 0, coach())];
            trains.extend(second.map(|owner| standing_on(pieces, owner, wagon())));
            trains
        };
        let mut envelope = Envelope::new(&joined(&pieces), trains(&pieces, second));
        let mut outline = Outline::new(OUTLINE_STEP, OUTLINE_BIN);
        let mut question = 0;
        let mut models: Vec<Model> = (0..16)
            .map(|_| {
                let boxes = random_boxes(&mut dice, &pieces);
                question += 1;
                Model {
                    verdict: asked(&mut envelope, question, &boxes),
                    boxes,
                    question,
                }
            })
            .collect();
        for _ in 0..14 {
            for _ in 0..=dice.below(4) {
                match dice.below(5) {
                    0 | 1 => {
                        let from = pieces[dice.below(pieces.len())];
                        let from = if dice.below(4) == 0 {
                            turned(from.from)
                        } else {
                            from.to()
                        };
                        let piece = Piece {
                            owner,
                            from,
                            turn: [0.0, 0.0, 1.0, -1.0][dice.below(4)],
                        };
                        owner += 1;
                        let index = dice.below(pieces.len() + 1);
                        pieces.insert(index, piece);
                    }
                    2 | 3 => {
                        let index = dice.below(pieces.len());
                        let gone = pieces[index].owner;
                        if gone != 0 && second != Some(gone) {
                            pieces.remove(index);
                        }
                    }
                    _ => {
                        second = match second {
                            Some(_) => None,
                            None => Some(pieces[dice.below(pieces.len())].owner),
                        };
                    }
                }
                let mut next = Envelope::new(&joined(&pieces), trains(&pieces, second));
                let questions = models.iter().map(|model| model.question).collect();
                outline = next
                    .take_over(envelope, questions, Some(outline))
                    .unwrap_or_else(|| Outline::new(OUTLINE_STEP, OUTLINE_BIN));
                envelope = next;
            }
            let mut fresh = Envelope::new(&joined(&pieces), trains(&pieces, second));
            if dice.below(3) > 0 {
                while !envelope.advance_outline(&mut outline, 1 + dice.below(9)) {}
                let (mut drawn, mut full) = (Vec::new(), Vec::new());
                envelope.outline_segments(&outline, &mut drawn, &mut Vec::new());
                fresh.edges(OUTLINE_STEP, OUTLINE_BIN, &mut full);
                assert_eq!(drawn, full);
            } else {
                envelope.advance_outline(&mut outline, dice.below(60));
            }
            let units = 1 + dice.below(40);
            let standing = loop {
                if let Some(standing) = envelope.settle(units) {
                    break standing;
                }
            };
            for model in &mut models {
                let full = fresh.check(&model.boxes, SMALL_BUDGET);
                if standing.contains(&model.question) {
                    kept += 1;
                    assert_eq!(model.verdict, full);
                    continue;
                }
                lost += 1;
                if model.verdict != full {
                    changed += 1;
                }
                question += 1;
                model.question = question;
                model.verdict = asked(&mut envelope, question, &model.boxes);
                assert_eq!(model.verdict, full);
            }
        }
    }
    assert!(
        kept > 1000 && lost > 200 && changed > 50,
        "{kept} answers kept, {lost} asked again, {changed} of them different"
    );
}
