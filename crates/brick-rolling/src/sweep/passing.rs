use crate::element::Element;
use crate::path::Path;

use super::*;

const PASSING_DEPTH: u32 = 24;

#[derive(Clone, Copy)]
struct PoseRange {
    a: f64,
    b: f64,
    start: Config,
    finish: Config,
}

struct PassingStretch {
    first: PoseRange,
    second: PoseRange,
    depth: u32,
}

pub struct PassingCheck {
    stack: Vec<PassingStretch>,
    budget: u32,
    unsure: bool,
    settled: Option<PassingOutcome>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PassingOutcome {
    Clear,
    Conflict,
    Unsure,
}

fn intersect(a: Real, b: Real) -> Real {
    let lo = a.lo().max(b.lo());
    let hi = a.hi().min(b.hi());
    if lo <= hi {
        Real::between(lo, hi)
    } else {
        a
    }
}

fn path_projection(path: &Path, range: (f64, f64), axis: Point) -> Real {
    let elements = path.elements();
    if elements.is_empty() {
        return path.piece(range.0, range.1).dot(axis);
    }
    let locate = |s: f64| {
        let clamped = s.clamp(0.0, path.end());
        let index = (clamped.floor() as usize).min(elements.len() - 1);
        (index, clamped - index as f64)
    };
    let (first, v0) = locate(range.0);
    let (last, v1) = locate(range.1);
    let mut result: Option<Real> = None;
    for (index, element) in elements.iter().enumerate().take(last + 1).skip(first) {
        let from = if index == first { v0 } else { 0.0 };
        let to = if index == last { v1 } else { 1.0 };
        let projected = match *element {
            Element::Line { from: a, to: b } => {
                let pa = a.dot(axis);
                let pb = b.dot(axis);
                pa.plus(pb.minus(pa).times(Real::between(from, to)))
            }
            Element::Arc { .. } => element.piece(from, to).dot(axis),
        };
        result = Some(result.map_or(projected, |known| known.hull(projected)));
    }
    result.unwrap_or_else(|| path.piece(range.0, range.1).dot(axis))
}

fn guide_projection(path: &Path, guide: TrackGuide<'_>, axis: Point) -> Real {
    let trail = path_projection(path, guide.trail, axis);
    let Some(bogie) = guide.bogie else {
        return trail;
    };
    let lead = path_projection(path, guide.lead, axis);
    let [u, w] = bogie.pivot_offset();
    let across = Point {
        x: axis.z,
        z: axis.x.negated(),
    };
    let sideways =
        path_projection(path, guide.lead, across).minus(path_projection(path, guide.trail, across));
    let offset = lead.minus(trail).scale(u).plus(sideways.scale(w));
    lead.plus(trail)
        .scale(0.5)
        .plus(offset.over(Real::exact(bogie.spacing())))
}

fn tightened<'a>(mut placed: [Option<Placed<'a>>; 3]) -> [Option<Placed<'a>>; 3] {
    for body in placed.iter_mut().flatten() {
        let guides = body.guides;
        let straight = [guides.rear, guides.front].iter().all(|guide| {
            guide
                .bogie
                .is_none_or(|bogie| bogie.pivot_offset()[1] == 0.0)
        });
        if !straight {
            continue;
        }
        let elements = guides.path.elements();
        if elements.is_empty() {
            continue;
        }
        let low = guides.rear.trail.0.max(0.0).floor() as usize;
        let high = (guides
            .front
            .trail
            .1
            .max(guides.front.lead.1)
            .max(0.0)
            .floor() as usize)
            .min(elements.len() - 1);
        if low > high {
            continue;
        }
        let mut direction: Option<Point> = None;
        let mut valid = true;
        for element in &elements[low..=high] {
            let Element::Line { from, to } = *element else {
                valid = false;
                break;
            };
            let d = to.minus(from);
            match direction {
                None => direction = Some(d),
                Some(known) => {
                    let cross = known.cross(d);
                    if !(cross.lo() == 0.0 && cross.hi() == 0.0)
                        || !known.dot(d).certainly_positive()
                    {
                        valid = false;
                        break;
                    }
                }
            }
        }
        if valid {
            if let Some(d) = direction {
                let length = d.norm_squared().sqrt();
                let axis = Point {
                    x: intersect(body.frame.axis.x, d.x.over(length)),
                    z: intersect(body.frame.axis.z, d.z.over(length)),
                };
                body.frame.axis = axis;
            }
        }
    }
    placed
}

fn centre_projection(placed: &Placed<'_>, axis: Point) -> Real {
    let guides = placed.guides;
    let front = guide_projection(guides.path, guides.front, axis);
    let rear = guide_projection(guides.path, guides.rear, axis);
    intersect(placed.frame.centre.dot(axis), front.plus(rear).scale(0.5))
}

fn projection(placed: &Placed<'_>, local: &LocalBox, grow: f64, axis: Point) -> (Real, Real) {
    let frame = &placed.frame;
    let centre = centre_projection(placed, axis);
    let along = frame.axis.dot(axis);
    let across = frame.axis.perp().dot(axis);
    let mut xs = [Real::ZERO; 4];
    let mut k = 0;
    for x in [local.min[0] - grow, local.max[0] + grow] {
        for z in [local.min[2] - grow, local.max[2] + grow] {
            let ex = Real::exact(x).minus(Real::exact(frame.mid[0]));
            let ez = Real::exact(z).minus(Real::exact(frame.mid[1]));
            xs[k] = centre.plus(ex.times(along)).plus(ez.times(across));
            k += 1;
        }
    }
    ends(&xs)
}

fn moving_contact(
    first: &Placed<'_>,
    a: &LocalBox,
    first_rail: &RailBand,
    second: &Placed<'_>,
    b: &LocalBox,
    second_rail: &RailBand,
) -> Contact {
    let la = lean(first.rigid, first.frame.mid, first_rail.slope);
    let lb = lean(second.rigid, second.frame.mid, second_rail.slope);
    let a_low = first_rail.low.plus(Real::exact(a.min[1] - la.rise));
    let a_high = first_rail.high.plus(Real::exact(a.max[1] + la.rise));
    let b_low = second_rail.low.plus(Real::exact(b.min[1] - lb.rise));
    let b_high = second_rail.high.plus(Real::exact(b.max[1] + lb.rise));
    if a_high.hi() <= b_low.lo() || b_high.hi() <= a_low.lo() {
        return Contact::Apart;
    }
    let axes = [
        first.frame.axis,
        first.frame.axis.perp(),
        second.frame.axis,
        second.frame.axis.perp(),
    ];
    for axis in axes {
        let [x, z] = axis.mid();
        if x == 0.0 && z == 0.0 {
            continue;
        }
        let axis = Point::exact(x, z);
        let (a0, a1) = projection(first, a, la.plan, axis);
        let (b0, b1) = projection(second, b, lb.plan, axis);
        if a1.hi() <= b0.lo() || b1.hi() <= a0.lo() {
            return Contact::Apart;
        }
    }
    let solid = |local: &LocalBox, grow: f64| {
        local.min[0] + grow < local.max[0] - grow && local.min[2] + grow < local.max[2] - grow
    };
    if !solid(a, la.plan) || !solid(b, lb.plan) {
        return Contact::Unsure;
    }
    let a_bottom = first_rail.high.plus(Real::exact(a.min[1] + la.rise));
    let a_top = first_rail.low.plus(Real::exact(a.max[1] - la.rise));
    let b_bottom = second_rail.high.plus(Real::exact(b.min[1] + lb.rise));
    let b_top = second_rail.low.plus(Real::exact(b.max[1] - lb.rise));
    if !(a_bottom.hi() < b_top.lo() && b_bottom.hi() < a_top.lo()) {
        return Contact::Unsure;
    }
    for axis in axes {
        let (a0, a1) = projection(first, a, -la.plan, axis);
        let (b0, b1) = projection(second, b, -lb.plan, axis);
        if !(a0.hi() < b1.lo() && b0.hi() < a1.lo()) {
            return Contact::Unsure;
        }
    }
    Contact::Overlap
}

fn moving_parts(
    first: &[Option<Placed<'_>>; 3],
    first_rail: &RailBand,
    second: &[Option<Placed<'_>>; 3],
    second_rail: &RailBand,
) -> Contact {
    let mut unsure = false;
    for a in first.iter().flatten() {
        for b in second.iter().flatten() {
            match moving_contact(
                a,
                a.rigid.outline(),
                first_rail,
                b,
                b.rigid.outline(),
                second_rail,
            ) {
                Contact::Apart => continue,
                Contact::Overlap | Contact::Unsure | Contact::Harmless { .. } => {}
            }
            for pa in a.rigid.boxes() {
                if moving_contact(a, pa, first_rail, b, b.rigid.outline(), second_rail)
                    == Contact::Apart
                {
                    continue;
                }
                for pb in b.rigid.boxes() {
                    match moving_contact(a, pa, first_rail, b, pb, second_rail) {
                        Contact::Apart => {}
                        Contact::Overlap => return Contact::Overlap,
                        Contact::Unsure | Contact::Harmless { .. } => unsure = true,
                    }
                }
            }
        }
    }
    if unsure {
        Contact::Unsure
    } else {
        Contact::Apart
    }
}

impl Sweep<'_> {
    fn pose_range(&self, a: f64, b: f64) -> PoseRange {
        PoseRange {
            a,
            b,
            start: self.configure(a),
            finish: self.configure(b),
        }
    }

    fn split_pose(&self, range: PoseRange) -> [PoseRange; 2] {
        let middle = range.a + (range.b - range.a) / 2.0;
        let config = self.configure(middle);
        [
            PoseRange {
                a: range.a,
                b: middle,
                start: range.start,
                finish: config,
            },
            PoseRange {
                a: middle,
                b: range.b,
                start: config,
                finish: range.finish,
            },
        ]
    }

    fn witness_at(&self, s: f64, other: &Sweep<'_>, t: f64) -> bool {
        let a = self.configure(s);
        let b = other.configure(t);
        if !certain(a) || !certain(b) {
            return false;
        }
        match (self.placed(s, s, a, a), other.placed(t, t, b, b)) {
            (Some(first), Some(second)) => {
                moving_parts(&first, &self.window.rail, &second, &other.window.rail)
                    == Contact::Overlap
            }
            _ => false,
        }
    }

    fn beside(&self, s: f64, other: &Sweep<'_>, range: PoseRange) -> f64 {
        let centre = |sweep: &Sweep<'_>, at: f64| -> Option<[f64; 2]> {
            let config = sweep.configure(at);
            let placed = sweep.placed(at, at, config, config)?;
            placed[0].as_ref().map(|body| body.frame.centre.mid())
        };
        let Some(target) = centre(self, s) else {
            return range.a + (range.b - range.a) / 2.0;
        };
        let mut low = range.a;
        let mut high = range.b;
        let distance = |at: f64| -> f64 {
            centre(other, at).map_or(f64::INFINITY, |p| {
                (p[0] - target[0]) * (p[0] - target[0]) + (p[1] - target[1]) * (p[1] - target[1])
            })
        };
        for _ in 0..12 {
            let third = (high - low) / 3.0;
            let left = low + third;
            let right = high - third;
            if distance(left) < distance(right) {
                high = right;
            } else {
                low = left;
            }
        }
        low + (high - low) / 2.0
    }

    pub fn begin_passing(
        &self,
        first: (f64, f64),
        other: &Sweep<'_>,
        second: (f64, f64),
        budget: u32,
    ) -> PassingCheck {
        if !self.steerable() || !other.steerable() {
            return PassingCheck {
                stack: Vec::new(),
                budget,
                unsure: true,
                settled: Some(PassingOutcome::Unsure),
            };
        }
        PassingCheck {
            stack: vec![PassingStretch {
                first: self.pose_range(first.0, first.1),
                second: other.pose_range(second.0, second.1),
                depth: 0,
            }],
            budget,
            unsure: false,
            settled: None,
        }
    }

    pub fn advance_passing(
        &self,
        other: &Sweep<'_>,
        check: &mut PassingCheck,
        units: &mut usize,
    ) -> Option<PassingOutcome> {
        if let Some(settled) = check.settled {
            return Some(settled);
        }
        while let Some(stretch) = check.stack.pop() {
            if *units == 0 {
                check.stack.push(stretch);
                return None;
            }
            *units -= 1;
            if check.budget == 0 {
                check.unsure = true;
                check.stack.clear();
                break;
            }
            check.budget -= 1;
            let PassingStretch {
                first,
                second,
                depth,
            } = stretch;
            let Some(a) = self
                .placed(first.a, first.b, first.start, first.finish)
                .map(tightened)
            else {
                continue;
            };
            let Some(b) = other
                .placed(second.a, second.b, second.start, second.finish)
                .map(tightened)
            else {
                continue;
            };
            match moving_parts(&a, &self.window.rail, &b, &other.window.rail) {
                Contact::Apart => continue,
                Contact::Overlap if certain(first.start) && certain(second.start) => {
                    check.settled = Some(PassingOutcome::Conflict);
                    return check.settled;
                }
                Contact::Overlap | Contact::Unsure | Contact::Harmless { .. } => {}
            }
            if depth < 3 {
                let middle = first.a + (first.b - first.a) / 2.0;
                let beside = self.beside(middle, other, second);
                if self.witness_at(middle, other, beside) {
                    check.settled = Some(PassingOutcome::Conflict);
                    return check.settled;
                }
            }
            if depth >= PASSING_DEPTH {
                check.unsure = true;
                continue;
            }
            let extent = |sweep: &Sweep<'_>, range: PoseRange| -> f64 {
                let p = sweep.window.path.fast_point(range.a);
                let q = sweep.window.path.fast_point(range.b);
                let m = sweep
                    .window
                    .path
                    .fast_point(range.a + (range.b - range.a) / 2.0);
                let d = |u: [f64; 2], v: [f64; 2]| {
                    ((u[0] - v[0]) * (u[0] - v[0]) + (u[1] - v[1]) * (u[1] - v[1])).sqrt()
                };
                d(p, m) + d(m, q)
            };
            if extent(self, first) >= extent(other, second) {
                let [left, right] = self.split_pose(first);
                for half in [right, left] {
                    check.stack.push(PassingStretch {
                        first: half,
                        second,
                        depth: depth + 1,
                    });
                }
            } else {
                let [left, right] = other.split_pose(second);
                for half in [right, left] {
                    check.stack.push(PassingStretch {
                        first,
                        second: half,
                        depth: depth + 1,
                    });
                }
            }
        }
        check.settled = Some(if check.unsure {
            PassingOutcome::Unsure
        } else {
            PassingOutcome::Clear
        });
        check.settled
    }
}

fn certain(config: Config) -> bool {
    matches!(
        config,
        Config::Placed {
            exists: Exists::Yes,
            ..
        }
    )
}
