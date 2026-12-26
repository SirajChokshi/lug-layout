use brick_rolling::{
    Element, Envelope, Guide, GuideEdge, Guideway, LocalBox, Point, RailBand, Rigid, Section, Train,
};

struct Network {
    edges: Vec<GuideEdge>,
    next: Vec<Vec<u32>>,
}

impl Guideway for Network {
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

fn vehicle(half_width: f64) -> Section {
    Section::new(
        Guide::Axle { x: 50.0, z: 0.0 },
        Guide::Axle { x: -30.0, z: 0.0 },
        Vec::new(),
        Rigid::new(vec![LocalBox {
            min: [-90.0, 8.0, -half_width],
            max: [130.0, 120.0, half_width],
        }])
        .unwrap(),
    )
    .unwrap()
}

fn reverse(element: Element) -> Element {
    match element {
        Element::Line { from, to } => Element::line(to, from),
        Element::Arc { .. } => {
            let t = element.tangent(1.0);
            Element::arc(
                element.end(),
                Point {
                    x: t.x.negated(),
                    z: t.z.negated(),
                },
                element.point(0.0),
            )
            .unwrap()
        }
    }
}

fn network(lines: Vec<(Vec<Element>, f64)>) -> Network {
    let mut edges = Vec::new();
    let mut next = Vec::new();
    let mut owner = 0;
    for (line, height) in lines {
        let first = edges.len();
        let count = line.len();
        for (i, element) in line.into_iter().enumerate() {
            for shape in [element, reverse(element)] {
                edges.push(GuideEdge {
                    elements: vec![shape],
                    rail: RailBand::level(height),
                    owner,
                });
            }
            let forward = first + 2 * i;
            next.push(if i + 1 < count {
                vec![(forward + 2) as u32]
            } else {
                Vec::new()
            });
            next.push(if i > 0 {
                vec![(forward - 1) as u32]
            } else {
                Vec::new()
            });
            owner += 1;
        }
    }
    Network { edges, next }
}

fn line(x0: f64, z0: f64, x1: f64, z1: f64) -> Element {
    Element::line(Point::exact(x0, z0), Point::exact(x1, z1))
}

fn straight(offset: f64, diagonal: bool) -> Vec<Element> {
    (0..3)
        .map(|i| {
            let a = f64::from(i) * 320.0;
            let b = a + 320.0;
            if diagonal {
                line(a - offset, a + offset, b - offset, b + offset)
            } else {
                line(a, offset, b, offset)
            }
        })
        .collect()
}

fn groups(net: &Network, half_width: f64) -> Vec<brick_rolling::PassingGroup> {
    let envelope = Envelope::new(
        net,
        vec![Train {
            section: vehicle(half_width),
            starts: vec![0],
        }],
    );
    let mut job = envelope.begin_passing(net, 20_000);
    while !envelope.advance_passing(net, &mut job, 64) {}
    job.groups(net)
}

#[test]
fn parallel_lines_warn_once_when_the_vehicles_swept_along_them_overlap() {
    for diagonal in [false, true] {
        let close = if diagonal { 70.0 } else { 100.0 };
        let net = network(vec![
            (straight(0.0, diagonal), 0.0),
            (straight(close, diagonal), 0.0),
        ]);
        let found = groups(&net, 60.0);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].proved);
        let mut owners = found[0].owners.clone();
        owners.sort_unstable();
        assert_eq!(owners, vec![0, 1, 2, 3, 4, 5]);
        assert!(groups(&net, 40.0).is_empty(), "{:?}", groups(&net, 40.0));
    }
}

#[test]
fn touching_vehicles_raised_lines_and_lines_end_to_end_give_no_conflict() {
    let touching = network(vec![
        (straight(0.0, false), 0.0),
        (straight(120.0, false), 0.0),
    ]);
    assert!(groups(&touching, 60.0).iter().all(|group| !group.proved));

    let raised = network(vec![
        (straight(0.0, false), 0.0),
        (straight(100.0, false), 400.0),
    ]);
    assert!(groups(&raised, 60.0).is_empty());

    let end_to_end = network(vec![
        (vec![line(0.0, 0.0, 960.0, 0.0)], 0.0),
        (vec![line(960.0, 0.0, 1920.0, 0.0)], 0.0),
        (vec![line(1920.0, 100.0, 2880.0, 100.0)], 0.0),
    ]);
    assert!(groups(&end_to_end, 60.0).is_empty());
}

#[test]
fn concentric_curves_warn_when_vehicles_overlap() {
    let curve = |radius: f64| {
        vec![Element::arc(
            Point::exact(radius, 0.0),
            Point::exact(0.0, 1.0),
            Point::exact(0.0, radius),
        )
        .unwrap()]
    };
    let close = network(vec![(curve(800.0), 0.0), (curve(900.0), 0.0)]);
    let found = groups(&close, 60.0);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].proved);
    let clear = network(vec![(curve(800.0), 0.0), (curve(1120.0), 0.0)]);
    assert!(groups(&clear, 60.0).is_empty());
}

#[test]
fn warnings_name_every_original_vehicle_when_vehicles_repeat() {
    let net = network(vec![
        (straight(0.0, false), 0.0),
        (straight(100.0, false), 0.0),
    ]);
    let envelope = Envelope::new(
        &net,
        [40.0, 60.0, 40.0, 60.0]
            .into_iter()
            .map(|half_width| Train {
                section: vehicle(half_width),
                starts: vec![0],
            })
            .collect(),
    );
    let mut job = envelope.begin_passing(&net, 20_000);
    while !envelope.advance_passing(&net, &mut job, 64) {}
    let found = job.groups(&net);
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(envelope.origins(&found[0].sections), vec![1, 3]);
}
