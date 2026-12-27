use brick_rolling::{Element, GuideEdge, Guideway, Point, RailBand, Real};

pub const ZETA_COEFFICIENTS: usize = 8;
const HEADINGS: usize = 16;
const STUD_LDU: f64 = 20.0;
const JOINT_SLACK_LDU: f64 = 1e-7;
const JOINT_AGREEMENT_LDU: f64 = 0.01;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackPose {
    pub coefficients: [i64; ZETA_COEFFICIENTS],
    pub heading: u8,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Segment {
    Straight { length: f64 },
    Arc { radius: f64, sweep: f64 },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Route {
    pub start: TrackPose,
    pub end: TrackPose,
    pub segments: Vec<Segment>,
    pub rail: RailBand,
    pub frame: [f64; 2],
    pub owner: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouteError {
    NoSegments,
    BadHeading,
    JointsDisagree,
    NotAnArc,
}

struct Basis {
    cos_eighth: Real,
    root_half: Real,
    sin_eighth: Real,
}

fn basis() -> Basis {
    let two = Real::exact(2.0);
    let root_two = two.sqrt();
    Basis {
        cos_eighth: two.plus(root_two).sqrt().scale(0.5),
        root_half: root_two.scale(0.5),
        sin_eighth: two.minus(root_two).sqrt().scale(0.5),
    }
}

fn coefficient(value: i64) -> Real {
    Real::exact(value as f64)
}

pub fn zeta_point(coefficients: &[i64; ZETA_COEFFICIENTS], unit: f64) -> Point {
    let [c0, c1, c2, c3, c4, c5, c6, c7] = *coefficients;
    let b = basis();
    let x = coefficient(c0)
        .plus(coefficient(c1 - c7).times(b.cos_eighth))
        .plus(coefficient(c2 - c6).times(b.root_half))
        .plus(coefficient(c3 - c5).times(b.sin_eighth));
    let z = coefficient(c4)
        .plus(coefficient(c3 + c5).times(b.cos_eighth))
        .plus(coefficient(c2 + c6).times(b.root_half))
        .plus(coefficient(c1 + c7).times(b.sin_eighth));
    Point {
        x: x.scale(unit),
        z: z.scale(unit),
    }
}

pub fn heading_direction(heading: u8) -> Point {
    let turn = usize::from(heading) % HEADINGS;
    let mut coefficients = [0i64; ZETA_COEFFICIENTS];
    if turn < ZETA_COEFFICIENTS {
        coefficients[turn] = 1;
    } else {
        coefficients[turn - ZETA_COEFFICIENTS] = -1;
    }
    zeta_point(&coefficients, 1.0)
}

fn widened(point: [f64; 2]) -> Point {
    let slack = |value: f64| Real::between(value - JOINT_SLACK_LDU, value + JOINT_SLACK_LDU);
    Point {
        x: slack(point[0]),
        z: slack(point[1]),
    }
}

fn walk(from: [f64; 2], heading: f64, segment: Segment) -> ([f64; 2], f64) {
    match segment {
        Segment::Straight { length } => (
            [
                from[0] + length * libm::cos(heading),
                from[1] + length * libm::sin(heading),
            ],
            heading,
        ),
        Segment::Arc { radius, sweep } => {
            let turned = heading + sweep;
            let side = sweep.signum();
            (
                [
                    from[0] + side * radius * (libm::sin(turned) - libm::sin(heading)),
                    from[1] - side * radius * (libm::cos(turned) - libm::cos(heading)),
                ],
                turned,
            )
        }
    }
}

fn element(
    from: Point,
    tangent: Point,
    to: Point,
    segment: Segment,
) -> Result<Element, RouteError> {
    match segment {
        Segment::Straight { .. } => Ok(Element::line(from, to)),
        Segment::Arc { .. } => Element::arc(from, tangent, to).map_err(|_| RouteError::NotAnArc),
    }
}

impl Route {
    pub fn elements(&self) -> Result<Vec<Element>, RouteError> {
        if self.segments.is_empty() {
            return Err(RouteError::NoSegments);
        }
        if usize::from(self.start.heading) >= HEADINGS || usize::from(self.end.heading) >= HEADINGS
        {
            return Err(RouteError::BadHeading);
        }
        let offset = Point::exact(self.frame[0], self.frame[1]);
        let start = zeta_point(&self.start.coefficients, STUD_LDU).plus(offset);
        let end = zeta_point(&self.end.coefficients, STUD_LDU).plus(offset);
        let mut joints = vec![start];
        let mut at = start.mid();
        let mut heading = f64::from(self.start.heading) * core::f64::consts::PI / 8.0;
        let last = self.segments.len() - 1;
        for segment in &self.segments[..last] {
            let (next, turned) = walk(at, heading, *segment);
            joints.push(widened(next));
            at = next;
            heading = turned;
        }
        let (reached, _) = walk(at, heading, self.segments[last]);
        let [ex, ez] = end.mid();
        if (reached[0] - ex).abs() > JOINT_AGREEMENT_LDU
            || (reached[1] - ez).abs() > JOINT_AGREEMENT_LDU
        {
            return Err(RouteError::JointsDisagree);
        }
        joints.push(end);
        let mut tangent = heading_direction(self.start.heading);
        let mut elements = Vec::with_capacity(self.segments.len());
        for (index, segment) in self.segments.iter().enumerate() {
            let built = element(joints[index], tangent, joints[index + 1], *segment)?;
            tangent = built.tangent(1.0);
            elements.push(built);
        }
        Ok(elements)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LaidTrack {
    edges: Vec<GuideEdge>,
    successor_start: Vec<u32>,
    successors: Vec<u32>,
    refused: Vec<(u32, RouteError)>,
}

impl LaidTrack {
    pub fn new(routes: &[Route], successor_start: Vec<u32>, successors: Vec<u32>) -> LaidTrack {
        let mut edges = Vec::with_capacity(routes.len() * 2);
        let mut refused = Vec::new();
        for (index, route) in routes.iter().enumerate() {
            let built = route.elements().map(|forward| {
                let backward = forward.iter().rev().map(Element::reversed).collect();
                (forward, backward)
            });
            let (forward, backward) = built.unwrap_or_else(|error| {
                refused.push((index as u32, error));
                (Vec::new(), Vec::new())
            });
            for elements in [forward, backward] {
                edges.push(GuideEdge {
                    elements,
                    rail: route.rail,
                    owner: route.owner,
                });
            }
        }
        LaidTrack {
            edges,
            successor_start,
            successors,
            refused,
        }
    }

    pub fn refused(&self) -> &[(u32, RouteError)] {
        &self.refused
    }
}

impl Guideway for LaidTrack {
    fn edges(&self) -> &[GuideEdge] {
        &self.edges
    }

    fn successors(&self, edge: usize) -> &[u32] {
        let from = self.successor_start.get(edge).copied().unwrap_or(0) as usize;
        let to = self.successor_start.get(edge + 1).copied().unwrap_or(0) as usize;
        self.successors.get(from..to.max(from)).unwrap_or(&[])
    }

    fn reverse(&self, edge: usize) -> usize {
        edge ^ 1
    }
}

#[cfg(test)]
mod tests {
    use brick_rolling::{Ahead, Path};

    use super::*;

    const R40_STUDS: i64 = 40;

    fn pose(coefficients: [i64; 8], heading: u8) -> TrackPose {
        TrackPose {
            coefficients,
            heading,
        }
    }

    fn inside(range: Real, value: f64) -> bool {
        range.lo() <= value && value <= range.hi()
    }

    #[test]
    fn whole_stud_positions_on_the_axes_are_exact() {
        let point = zeta_point(&[16, 0, 0, 0, -40, 0, 0, 0], STUD_LDU);
        assert_eq!(point, Point::exact(320.0, -800.0));
        assert_eq!(heading_direction(4), Point::exact(0.0, 1.0));
        assert_eq!(heading_direction(8), Point::exact(-1.0, 0.0));
    }

    #[test]
    fn a_diagonal_position_whose_irrational_parts_cancel_is_exact_on_the_axis_they_cancel() {
        let point = zeta_point(&[0, 1, 0, 0, 0, 0, 0, 1], STUD_LDU);
        assert_eq!(point.x, Real::ZERO);
        assert!(inside(
            point.z,
            40.0 * libm::sin(core::f64::consts::PI / 8.0)
        ));
    }

    #[test]
    fn an_r40_curve_route_becomes_one_arc_of_radius_800_through_its_exact_ends() {
        let route = Route {
            start: pose([0; 8], 0),
            end: pose([0, 0, 0, 0, R40_STUDS, -R40_STUDS, 0, 0], 1),
            segments: vec![Segment::Arc {
                radius: 799.999_999_999_999_3,
                sweep: core::f64::consts::PI / 8.0,
            }],
            rail: RailBand::level(0.0),
            frame: [0.0, 0.0],
            owner: 0,
        };
        let elements = route.elements().unwrap();
        assert_eq!(elements.len(), 1);
        let radius = elements[0].radius().unwrap();
        assert!(inside(radius, 800.0));
        assert!(radius.width() < 1e-9);
        let turned = elements[0].tangent(1.0).cross(heading_direction(1));
        assert!(turned.lo() <= 0.0 && turned.hi() >= 0.0);
    }

    #[test]
    fn a_route_whose_segments_miss_its_end_is_refused() {
        let route = Route {
            start: pose([0; 8], 0),
            end: pose([16, 0, 0, 0, 0, 0, 0, 0], 0),
            segments: vec![Segment::Straight { length: 300.0 }],
            rail: RailBand::level(0.0),
            frame: [0.0, 0.0],
            owner: 0,
        };
        assert_eq!(route.elements(), Err(RouteError::JointsDisagree));
    }

    #[test]
    fn a_switch_s_curve_becomes_two_tangent_arcs_ending_on_the_exact_diverging_end() {
        let elements = switch_s_curve().elements().unwrap();
        assert_eq!(elements.len(), 2);
        for element in &elements {
            let radius = element.radius().unwrap();
            assert!(inside(radius, 800.0), "{radius:?}");
        }
        let joint = elements[0].end().minus(elements[1].point(0.0));
        assert!(joint.x.lo() <= 0.0 && joint.x.hi() >= 0.0);
        let bend = elements[0].tangent(1.0).cross(elements[1].tangent(0.0));
        assert!(bend.lo() <= 0.0 && bend.hi() >= 0.0);
        let exact_end = zeta_point(&[48, 0, 0, 0, -24, 40, 0, 0], STUD_LDU);
        let reached = elements[1].end();
        assert!(reached.x.lo() <= exact_end.x.hi() && exact_end.x.lo() <= reached.x.hi());
        assert!(reached.z.lo() <= exact_end.z.hi() && exact_end.z.lo() <= reached.z.hi());
    }

    fn switch_s_curve() -> Route {
        Route {
            start: pose([0; 8], 0),
            end: pose([48, 0, 0, 0, -24, 40, 0, 0], 1),
            segments: vec![
                Segment::Arc {
                    radius: 800.000_000_000_000_9,
                    sweep: 0.643_501_108_793_284,
                },
                Segment::Arc {
                    radius: 800.000_000_000_000_9,
                    sweep: -0.250_802_027_094_559_45,
                },
            ],
            rail: RailBand::level(0.0),
            frame: [0.0, 0.0],
            owner: 0,
        }
    }

    #[test]
    fn every_position_backing_through_a_switchs_s_curve_is_located_to_a_thousandth_of_a_piece() {
        let track = LaidTrack::new(&[switch_s_curve()], vec![0; 3], Vec::new());
        for edge in track.edges() {
            let path = Path::new(edge.elements.clone());
            for step in 0..16 {
                let s = f64::from(step) / 16.0;
                let ahead = path.ahead(path.point(s), s, 200.0);
                assert!(
                    matches!(ahead, Ahead::Found { lo, hi } if hi - lo < 1e-3),
                    "{ahead:?} from {s}"
                );
            }
        }
    }
}
