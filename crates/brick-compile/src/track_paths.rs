use std::cmp::Ordering;

use crate::end_rails::rational_from_f64;
use crate::rail_scan::{lesser, on_rail_head, RailHeads};
use brick_ldraw::exact_tree::PlanPoint;
use brick_math::exact::ExactRational;
use brick_math::trig::{atan2, cos, planar_length, sin};
use brick_math::zeta16::step_radians;

const SAMPLE_STEP_LDU: f64 = 2.0;
const ENDPOINT_TOLERANCE_LDU: f64 = 1e-6;
const DEGENERATE_SEGMENT_LDU: f64 = 1e-6;
const ANGLE_EPSILON: f64 = 1e-9;
const DIAGONAL_STEPS: [f64; 3] = [1.0, 2.0, 3.0];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathFamily {
    Straight,
    Arc,
    ArcThenStraight,
    StraightThenArc,
    ReversedArcs,
    ArcStraightArc,
}

impl PathFamily {
    pub fn name(self) -> &'static str {
        match self {
            PathFamily::Straight => "straight",
            PathFamily::Arc => "arc",
            PathFamily::ArcThenStraight => "arc-then-straight",
            PathFamily::StraightThenArc => "straight-then-arc",
            PathFamily::ReversedArcs => "reversed-arcs",
            PathFamily::ArcStraightArc => "arc-straight-arc",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Segment {
    Straight { length_ldu: f64 },
    Arc { radius_ldu: f64, sweep_radians: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoutePose {
    pub x: f64,
    pub z: f64,
    pub heading: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct FloatPoint {
    pub x: f64,
    pub z: f64,
}

struct Candidate {
    family: PathFamily,
    segments: Vec<Segment>,
}

#[derive(Clone, Debug)]
pub struct Rejected {
    pub family: PathFamily,
    pub worse_rail_coverage: ExactRational,
}

#[derive(Clone, Debug)]
pub struct FittedPath {
    pub family: PathFamily,
    pub segments: Vec<Segment>,
    pub length_ldu: f64,
    pub rail_coverage: [ExactRational; 2],
    pub rejected: Vec<Rejected>,
}

#[derive(Clone, Debug)]
pub struct NoPath {
    pub scored: Vec<(PathFamily, ExactRational)>,
}

pub fn wrap_angle(angle: f64) -> f64 {
    atan2(sin(angle), cos(angle))
}

fn js_sign(value: f64) -> f64 {
    if value > 0.0 {
        1.0
    } else if value < 0.0 {
        -1.0
    } else {
        value
    }
}

pub fn segment_length(segment: &Segment) -> f64 {
    match *segment {
        Segment::Straight { length_ldu } => length_ldu,
        Segment::Arc {
            radius_ldu,
            sweep_radians,
        } => radius_ldu * sweep_radians.abs(),
    }
}

fn advance(pose: RoutePose, segment: &Segment, distance: f64) -> RoutePose {
    match *segment {
        Segment::Straight { .. } => RoutePose {
            x: pose.x + cos(pose.heading) * distance,
            z: pose.z + sin(pose.heading) * distance,
            heading: pose.heading,
        },
        Segment::Arc {
            radius_ldu,
            sweep_radians,
        } => {
            let curvature = js_sign(sweep_radians) / radius_ldu;
            let heading = pose.heading + curvature * distance;
            RoutePose {
                x: pose.x + (sin(heading) - sin(pose.heading)) / curvature,
                z: pose.z + (cos(pose.heading) - cos(heading)) / curvature,
                heading,
            }
        }
    }
}

pub fn walk_path(start: RoutePose, segments: &[Segment]) -> RoutePose {
    segments.iter().fold(start, |pose, segment| {
        advance(pose, segment, segment_length(segment))
    })
}

pub fn sample_path(start: RoutePose, segments: &[Segment], step: f64) -> Vec<RoutePose> {
    let mut samples = Vec::new();
    let mut pose = start;
    for segment in segments {
        let length = segment_length(segment);
        let count = (length / step).ceil().max(1.0);
        let mut index = 0.0;
        while index < count {
            samples.push(advance(pose, segment, (index * length) / count));
            index += 1.0;
        }
        pose = advance(pose, segment, length);
    }
    samples.push(pose);
    samples
}

fn arc(radius: f64, sweep: f64) -> Segment {
    Segment::Arc {
        radius_ldu: radius.abs(),
        sweep_radians: sweep,
    }
}

fn diagonal(x: f64, z: f64, steps: f64) -> Candidate {
    let sweep = (steps * step_radians()).copysign(z);
    let (sine, cosine) = (sin(sweep), cos(sweep));
    let radius = (x * sine - z * cosine) / (2.0 * (1.0 - cosine));
    let length_ldu = x * cosine + z * sine - 2.0 * radius * sine;
    let between = Segment::Straight { length_ldu };
    Candidate {
        family: PathFamily::ArcStraightArc,
        segments: vec![arc(radius, sweep), between, arc(radius, -sweep)],
    }
}

fn candidates(x: f64, z: f64, turn: f64) -> Vec<Candidate> {
    let mut found = Vec::new();
    let sine = sin(turn);
    let cosine = cos(turn);
    if turn.abs() < ANGLE_EPSILON {
        found.push(Candidate {
            family: PathFamily::Straight,
            segments: vec![Segment::Straight { length_ldu: x }],
        });
        found.extend(DIAGONAL_STEPS.map(|steps| diagonal(x, z, steps)));
    } else {
        let signed_radius = x / sine;
        if signed_radius * turn > 0.0 {
            found.push(Candidate {
                family: PathFamily::Arc,
                segments: vec![arc(signed_radius, turn)],
            });
        }
        let determinant = sine * sine - cosine * (1.0 - cosine);
        if determinant.abs() > ANGLE_EPSILON {
            let radius = (x * sine - z * cosine) / determinant;
            let straight = (z * sine - x * (1.0 - cosine)) / determinant;
            if radius * turn > 0.0 && straight > 0.0 {
                found.push(Candidate {
                    family: PathFamily::ArcThenStraight,
                    segments: vec![
                        arc(radius, turn),
                        Segment::Straight {
                            length_ldu: straight,
                        },
                    ],
                });
            }
        }
        let radius_after = z / (1.0 - cosine);
        let straight_before = x - radius_after * sine;
        if radius_after * turn > 0.0 && straight_before > 0.0 {
            found.push(Candidate {
                family: PathFamily::StraightThenArc,
                segments: vec![
                    Segment::Straight {
                        length_ldu: straight_before,
                    },
                    arc(radius_after, turn),
                ],
            });
        }
    }
    let tail = 1.0 + cosine;
    let a = x * x + z * z;
    let b = 2.0 * (x * sine - z * tail);
    let c = sine * sine + tail * tail - 4.0;
    let discriminant = b * b - 4.0 * a * c;
    if discriminant >= 0.0 {
        for root in [
            (-b + discriminant.sqrt()) / (2.0 * a),
            (-b - discriminant.sqrt()) / (2.0 * a),
        ] {
            if root.abs() < ANGLE_EPSILON {
                continue;
            }
            let first = atan2((x * root + sine) / 2.0, (tail - z * root) / 2.0);
            let second = wrap_angle(turn - first);
            let radius = 1.0 / root;
            if first * radius > 0.0 && second * radius < 0.0 {
                found.push(Candidate {
                    family: PathFamily::ReversedArcs,
                    segments: vec![arc(radius, first), arc(radius, second)],
                });
            }
        }
    }
    found
}

fn rail_coverage(
    heads: &RailHeads,
    to_part: &dyn Fn(FloatPoint) -> FloatPoint,
    start: RoutePose,
    segments: &[Segment],
    half_spacing: f64,
) -> [ExactRational; 2] {
    let samples = sample_path(start, segments, SAMPLE_STEP_LDU);
    let mut covered = [0i64; 2];
    for sample in &samples {
        for (index, side) in [-1.0, 1.0].iter().enumerate() {
            let point = to_part(FloatPoint {
                x: sample.x - sin(sample.heading) * side * half_spacing,
                z: sample.z + cos(sample.heading) * side * half_spacing,
            });
            let exact = PlanPoint {
                x: rational_from_f64(point.x),
                z: rational_from_f64(point.z),
            };
            if on_rail_head(heads, &exact) {
                covered[index] += 1;
            }
        }
    }
    let count = i64::try_from(samples.len()).unwrap_or(1);
    covered.map(|hits| ExactRational::ratio(hits, count).expect("a path has samples"))
}

fn worse([left, right]: &[ExactRational; 2]) -> ExactRational {
    lesser(left, right)
}

pub fn fit_route_path(
    heads: &RailHeads,
    to_part: &dyn Fn(FloatPoint) -> FloatPoint,
    start: RoutePose,
    end: RoutePose,
    half_spacing: f64,
) -> Result<FittedPath, NoPath> {
    let dx = end.x - start.x;
    let dz = end.z - start.z;
    let x = dx * cos(start.heading) + dz * sin(start.heading);
    let z = -dx * sin(start.heading) + dz * cos(start.heading);
    let turn = wrap_angle(end.heading - start.heading);
    let local = RoutePose {
        x: 0.0,
        z: 0.0,
        heading: 0.0,
    };
    let to_part_from_local = |point: FloatPoint| {
        to_part(FloatPoint {
            x: start.x + point.x * cos(start.heading) - point.z * sin(start.heading),
            z: start.z + point.x * sin(start.heading) + point.z * cos(start.heading),
        })
    };
    let mut scored: Vec<(Candidate, [ExactRational; 2])> = candidates(x, z, turn)
        .into_iter()
        .filter(|candidate| {
            candidate
                .segments
                .iter()
                .all(|segment| segment_length(segment) > DEGENERATE_SEGMENT_LDU)
        })
        .filter(|candidate| {
            let reached = walk_path(local, &candidate.segments);
            planar_length(reached.x - x, reached.z - z) <= ENDPOINT_TOLERANCE_LDU
                && wrap_angle(reached.heading - turn).abs() <= ANGLE_EPSILON
        })
        .map(|candidate| {
            let coverage = rail_coverage(
                heads,
                &to_part_from_local,
                local,
                &candidate.segments,
                half_spacing,
            );
            (candidate, coverage)
        })
        .collect();
    brick_math::sort_by(&mut scored, |p, q| worse(&q.1).compare(&worse(&p.1)));
    let minimum = ExactRational::ratio(4, 5).expect("five is not zero");
    let acceptable = scored
        .first()
        .is_some_and(|(_, coverage)| worse(coverage).compare(&minimum) != Ordering::Less);
    if !acceptable {
        return Err(NoPath {
            scored: scored
                .iter()
                .map(|(candidate, coverage)| (candidate.family, worse(coverage)))
                .collect(),
        });
    }
    let mut scored = scored.into_iter();
    let (best, coverage) = scored.next().expect("an acceptable path exists");
    Ok(FittedPath {
        family: best.family,
        length_ldu: best
            .segments
            .iter()
            .fold(0.0, |sum, segment| sum + segment_length(segment)),
        segments: best.segments,
        rail_coverage: coverage,
        rejected: scored
            .map(|(candidate, coverage)| Rejected {
                family: candidate.family,
                worse_rail_coverage: worse(&coverage),
            })
            .collect(),
    })
}
