use crate::path::{excess, fast_excess, Ahead, Excess, Path};
use crate::real::{Point, Real};
use crate::section::{Bogie, Guide, LocalBox, Rigid, Section};

mod passing;

pub use passing::{PassingCheck, PassingOutcome};

const MAX_DEPTH: u32 = 56;
const SMALLEST_STEP: f64 = 1e-12;
const STEER_RATIO: f64 = 0.75;
const BLURRED_RATIO: f64 = 2.0;
const RIGIDS: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WorldBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

impl WorldBox {
    pub fn meets_plan(&self, other: &WorldBox) -> bool {
        self.min[0] < other.max[0]
            && other.min[0] < self.max[0]
            && self.min[2] < other.max[2]
            && other.min[2] < self.max[2]
    }

    pub fn meets(&self, other: &WorldBox) -> bool {
        self.meets_plan(other) && self.min[1] < other.max[1] && other.min[1] < self.max[1]
    }

    pub fn hull(&self, other: &WorldBox) -> WorldBox {
        WorldBox {
            min: [0, 1, 2].map(|axis| self.min[axis].min(other.min[axis])),
            max: [0, 1, 2].map(|axis| self.max[axis].max(other.max[axis])),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailBand {
    pub low: Real,
    pub high: Real,
    pub slope: f64,
}

impl RailBand {
    pub fn level(top: f64) -> RailBand {
        RailBand {
            low: Real::exact(top),
            high: Real::exact(top),
            slope: 0.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Window {
    pub path: Path,
    pub rear_end: f64,
    pub open_end: bool,
    pub rail: RailBand,
    pub min_radius: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Outcome {
    Clear,
    Conflict { s: f64 },
    Unsure,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Exists {
    Yes,
    Maybe,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Span {
    lo: f64,
    hi: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Config {
    Placed {
        exists: Exists,
        rear_lead: Option<Span>,
        front: Span,
        front_lead: Option<Span>,
    },
    Infeasible,
    Unknown,
}

#[derive(Clone)]
struct Near {
    world: usize,
    rigid: usize,
    boxes: Option<Vec<usize>>,
}

struct Stretch {
    a: f64,
    b: f64,
    start: Config,
    finish: Config,
    live: Vec<Near>,
    depth: u32,
}

impl Stretch {
    fn blurred(&self) -> bool {
        match (self.start, self.finish) {
            (Config::Placed { front: from, .. }, Config::Placed { front: to, .. }) => {
                let blur = (from.hi - from.lo).min(to.hi - to.lo);
                to.hi - from.lo < BLURRED_RATIO * blur
            }
            (Config::Unknown, Config::Unknown) => true,
            _ => false,
        }
    }
}

enum Examined {
    Clear,
    Unsure,
    Conflict(f64),
    Blurred(Stretch),
    Split(Box<[Stretch; 2]>),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Swept {
    Pending,
    Blurred,
    Done,
    Conflict { s: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Effort {
    pub budget: u32,
    pub units: usize,
    pub unsure: bool,
}

#[derive(Default)]
pub struct RangeCheck {
    stack: Vec<Stretch>,
    blurred: Vec<Stretch>,
    resolving: bool,
}

#[derive(Clone, Copy, Debug)]
struct Frame {
    centre: Point,
    axis: Point,
    mid: [f64; 2],
}

#[derive(Clone, Copy)]
struct TrackGuide<'a> {
    trail: (f64, f64),
    lead: (f64, f64),
    bogie: Option<&'a Bogie>,
}

#[derive(Clone, Copy)]
struct FrameGuides<'a> {
    path: &'a Path,
    front: TrackGuide<'a>,
    rear: TrackGuide<'a>,
}

struct Placed<'a> {
    frame: Frame,
    rigid: &'a Rigid,
    guides: FrameGuides<'a>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Contact {
    Apart,
    Overlap,
    Harmless { reaches: bool },
    Unsure,
}

fn pivot(bogie: &Bogie, trail: Point, lead: Point) -> Point {
    let d = lead.minus(trail);
    let [u, w] = bogie.pivot_offset();
    let spacing = Real::exact(bogie.spacing());
    let offset = d
        .scale(Real::exact(u))
        .plus(d.perp().scale(Real::exact(w)))
        .scale(Real::ONE.over(spacing));
    lead.plus(trail).scale(Real::exact(0.5)).plus(offset)
}

fn signed_like(magnitude: Real, like: Real) -> Real {
    if like.certainly_positive() {
        magnitude
    } else if like.certainly_negative() {
        magnitude.negated()
    } else {
        magnitude.negated().hull(magnitude)
    }
}

fn on_unit_circle(along: Real, across: Real) -> Real {
    let bound = signed_like(Real::ONE.minus(across.square()).sqrt(), along);
    let lo = along.lo().max(bound.lo());
    let hi = along.hi().min(bound.hi());
    if lo <= hi {
        Real::between(lo, hi)
    } else {
        along
    }
}

fn unit_axis(d: Point, spacing: f64) -> Point {
    let length = Real::exact(spacing);
    let x = d.x.over(length);
    let z = d.z.over(length);
    let x = on_unit_circle(x, z);
    let z = on_unit_circle(z, x);
    Point { x, z }
}

fn fast_pivot(bogie: &Bogie, trail: [f64; 2], lead: [f64; 2]) -> [f64; 2] {
    let dx = lead[0] - trail[0];
    let dz = lead[1] - trail[1];
    let [u, w] = bogie.pivot_offset();
    let spacing = bogie.spacing();
    [
        (lead[0] + trail[0]) / 2.0 + (u * dx - w * dz) / spacing,
        (lead[1] + trail[1]) / 2.0 + (u * dz + w * dx) / spacing,
    ]
}

fn frame(front: Point, rear: Point, spacing: f64, mid: [f64; 2]) -> Frame {
    Frame {
        centre: front.plus(rear).scale(Real::exact(0.5)),
        axis: unit_axis(front.minus(rear), spacing),
        mid,
    }
}

fn ends(values: &[Real]) -> (Real, Real) {
    let mut low = Real::between(f64::INFINITY, f64::INFINITY);
    let mut high = Real::between(f64::NEG_INFINITY, f64::NEG_INFINITY);
    let mut first = true;
    for value in values {
        if first {
            low = *value;
            high = *value;
            first = false;
            continue;
        }
        low = Real::between(low.lo().min(value.lo()), low.hi().min(value.hi()));
        high = Real::between(high.lo().max(value.lo()), high.hi().max(value.hi()));
    }
    (low, high)
}

fn axis_apart(low: Real, high: Real, from: f64, to: f64) -> bool {
    high.hi() <= from || to <= low.lo()
}

fn axis_overlap(low: Real, high: Real, from: f64, to: f64) -> bool {
    low.hi() < to && from < high.lo()
}

struct Seen {
    x: (Real, Real),
    z: (Real, Real),
}

fn seen_from(frame: &Frame, world: &WorldBox) -> Seen {
    let Frame { centre, axis, mid } = *frame;
    let mx = Real::exact(mid[0]);
    let mz = Real::exact(mid[1]);
    let mut x = [Real::ZERO; 4];
    let mut z = [Real::ZERO; 4];
    let [ox0, _, oz0] = world.min;
    let [ox1, _, oz1] = world.max;
    for (corner, (qx, qz)) in [(ox0, oz0), (ox1, oz0), (ox0, oz1), (ox1, oz1)]
        .into_iter()
        .enumerate()
    {
        let dx = Real::exact(qx).minus(centre.x);
        let dz = Real::exact(qz).minus(centre.z);
        x[corner] = dx.times(axis.x).plus(dz.times(axis.z)).plus(mx);
        z[corner] = dz.times(axis.x).minus(dx.times(axis.z)).plus(mz);
    }
    Seen {
        x: ends(&x),
        z: ends(&z),
    }
}

fn hollow([bx0, bx1, bz0, bz1]: [f64; 4]) -> bool {
    bx0 >= bx1 || bz0 >= bz1
}

fn plan_contact(frame: &Frame, seen: &Seen, local: [f64; 4], world: &WorldBox) -> (bool, bool) {
    let [bx0, bx1, bz0, bz1] = local;
    if hollow(local) {
        return (false, false);
    }
    let Frame { centre, axis, mid } = *frame;
    let mx = Real::exact(mid[0]);
    let mz = Real::exact(mid[1]);
    let mut world_x = [Real::ZERO; 4];
    let mut world_z = [Real::ZERO; 4];
    for (corner, (bx, bz)) in [(bx0, bz0), (bx1, bz0), (bx0, bz1), (bx1, bz1)]
        .into_iter()
        .enumerate()
    {
        let ex = Real::exact(bx).minus(mx);
        let ez = Real::exact(bz).minus(mz);
        world_x[corner] = centre.x.plus(ex.times(axis.x)).minus(ez.times(axis.z));
        world_z[corner] = centre.z.plus(ex.times(axis.z)).plus(ez.times(axis.x));
    }
    let checks = [
        (ends(&world_x), world.min[0], world.max[0]),
        (ends(&world_z), world.min[2], world.max[2]),
        (seen.x, bx0, bx1),
        (seen.z, bz0, bz1),
    ];
    let apart = checks
        .iter()
        .any(|&((low, high), from, to)| axis_apart(low, high, from, to));
    let overlap = checks
        .iter()
        .all(|&((low, high), from, to)| axis_overlap(low, high, from, to));
    (apart, overlap && !apart)
}

struct Lean {
    plan: f64,
    rise: f64,
}

fn lean(rigid: &Rigid, mid: [f64; 2], slope: f64) -> Lean {
    if slope == 0.0 {
        return Lean {
            plan: 0.0,
            rise: 0.0,
        };
    }
    let outline = rigid.outline();
    let along = (outline.min[0] - mid[0])
        .abs()
        .max((outline.max[0] - mid[0]).abs());
    let height = outline.min[1].abs().max(outline.max[1].abs());
    Lean {
        plan: height * slope + along * slope * slope / 2.0,
        rise: along * slope,
    }
}

fn box_contact(
    placed: &Placed<'_>,
    seen: &Seen,
    local: &LocalBox,
    world: &WorldBox,
    rail: &RailBand,
    lean: &Lean,
) -> Contact {
    let bottom_low = rail.low.plus(Real::exact(local.min[1] - lean.rise));
    let top_high = rail.high.plus(Real::exact(local.max[1] + lean.rise));
    if top_high.hi() <= world.min[1] || world.max[1] <= bottom_low.lo() {
        return Contact::Apart;
    }
    let top_low = rail.low.plus(Real::exact(local.max[1] - lean.rise));
    let bottom_high = rail.high.plus(Real::exact(local.min[1] + lean.rise));
    let rises = world.min[1] < top_low.lo() && bottom_high.hi() < world.max[1];
    let grown = [
        local.min[0] - lean.plan,
        local.max[0] + lean.plan,
        local.min[2] - lean.plan,
        local.max[2] + lean.plan,
    ];
    let (apart, reaches) = plan_contact(&placed.frame, seen, grown, world);
    if apart {
        return Contact::Apart;
    }
    let (misses, overlap) = if lean.plan == 0.0 {
        (hollow(grown), reaches)
    } else {
        let shrunk = [
            local.min[0] + lean.plan,
            local.max[0] - lean.plan,
            local.min[2] + lean.plan,
            local.max[2] - lean.plan,
        ];
        let (misses, overlap) = plan_contact(&placed.frame, seen, shrunk, world);
        (misses || hollow(shrunk), overlap)
    };
    if overlap && rises {
        Contact::Overlap
    } else if misses || !rises {
        Contact::Harmless { reaches }
    } else {
        Contact::Unsure
    }
}

pub struct Sweep<'a> {
    window: &'a Window,
    section: &'a Section,
}

impl<'a> Sweep<'a> {
    pub fn new(window: &'a Window, section: &'a Section) -> Sweep<'a> {
        Sweep { window, section }
    }

    pub fn steerable(&self) -> bool {
        self.section.longest_chord() * STEER_RATIO < self.window.min_radius
    }

    fn beyond(&self) -> Option<Config> {
        if self.window.open_end {
            None
        } else {
            Some(Config::Infeasible)
        }
    }

    fn located(&self, found: Ahead) -> Result<(Span, Exists), Option<Config>> {
        let end = self.window.path.end();
        match found {
            Ahead::Found { lo, hi } => Ok((Span { lo, hi }, Exists::Yes)),
            Ahead::Within { lo } => Ok((Span { lo, hi: end }, Exists::Maybe)),
            Ahead::Beyond => Err(self.beyond()),
            Ahead::Unsure => Err(None),
        }
    }

    fn front_bogie(
        &self,
        bogie: &Bogie,
        rear_point: Point,
        from: f64,
    ) -> Result<(Span, Exists), Option<Config>> {
        let path = &self.window.path;
        let span = self.section.span();
        let rear_fast = rear_point.mid();
        let found = path.solve(
            from,
            |t| {
                let trail = path.fast_point(t);
                let lead = path.fast_point(path.fast_ahead(trail, t, bogie.spacing())?);
                Some(fast_excess(fast_pivot(bogie, trail, lead), rear_fast, span))
            },
            |t| {
                let trail = path.point(t);
                match path.ahead(trail, t, bogie.spacing()) {
                    Ahead::Found { lo, hi } => Excess::Value(excess(
                        pivot(bogie, trail, path.piece(lo, hi)),
                        rear_point,
                        span,
                    )),
                    Ahead::Beyond => Excess::Beyond,
                    Ahead::Within { .. } | Ahead::Unsure => Excess::Unsure,
                }
            },
        );
        match found {
            Ahead::Found { .. } | Ahead::Beyond => self.located(found),
            Ahead::Within { .. } | Ahead::Unsure => {
                if self.runs_out_before(bogie, rear_point, from) {
                    return Err(self.beyond());
                }
                self.located(found)
            }
        }
    }

    fn runs_out_before(&self, bogie: &Bogie, rear_point: Point, from: f64) -> bool {
        let path = &self.window.path;
        if self.window.open_end {
            return false;
        }
        let end_point = path.point(path.end());
        let chord = bogie.spacing();
        let last = path.solve(
            from,
            |t| {
                let [ex, ez] = end_point.mid();
                let [px, pz] = path.fast_point(t);
                Some(chord * chord - ((ex - px) * (ex - px) + (ez - pz) * (ez - pz)))
            },
            |t| {
                Excess::Value(
                    Real::exact(chord)
                        .square()
                        .minus(end_point.minus(path.point(t)).norm_squared()),
                )
            },
        );
        let Ahead::Found { lo, hi } = last else {
            return false;
        };
        let boundary = pivot(bogie, path.piece(lo, hi), end_point);
        excess(boundary, rear_point, self.section.span()).certainly_negative()
    }

    fn configure(&self, s: f64) -> Config {
        let path = &self.window.path;
        let section = self.section;
        let end = path.end();
        let trail = path.point(s);
        let mut exists = Exists::Yes;
        let (rear_point, from, rear_lead) = match section.rear() {
            Guide::Axle { .. } => (trail, s, None),
            Guide::Bogie(index) => {
                let bogie = section.bogie(index);
                match self.located(path.ahead(trail, s, bogie.spacing())) {
                    Ok((lead, known)) => {
                        if known == Exists::Maybe {
                            exists = Exists::Maybe;
                        }
                        (
                            pivot(bogie, trail, path.piece(lead.lo, lead.hi)),
                            lead.lo,
                            Some(lead),
                        )
                    }
                    Err(config) => return config.unwrap_or(Config::Unknown),
                }
            }
        };
        let located = match section.front() {
            Guide::Axle { .. } => self.located(path.ahead(rear_point, from, section.span())),
            Guide::Bogie(index) => self.front_bogie(section.bogie(index), rear_point, from),
        };
        let (front, known) = match located {
            Ok(found) => found,
            Err(config) => return config.unwrap_or(Config::Unknown),
        };
        if known == Exists::Maybe {
            exists = Exists::Maybe;
        }
        let front_lead = match section.front() {
            Guide::Axle { .. } => None,
            Guide::Bogie(index) => {
                let spacing = section.bogie(index).spacing();
                let first = path.ahead(path.point(front.lo), front.lo, spacing);
                let last = path.ahead(path.point(front.hi), front.hi, spacing);
                let lead_lo = match first {
                    Ahead::Found { lo, .. } | Ahead::Within { lo } => lo,
                    Ahead::Beyond | Ahead::Unsure => front.lo,
                };
                let lead_hi = match last {
                    Ahead::Found { hi, .. } => hi,
                    _ => end,
                };
                if !matches!((first, last), (Ahead::Found { .. }, Ahead::Found { .. })) {
                    exists = Exists::Maybe;
                }
                Some(Span {
                    lo: lead_lo,
                    hi: lead_hi,
                })
            }
        };
        Config::Placed {
            exists,
            rear_lead,
            front,
            front_lead,
        }
    }

    fn placed(
        &self,
        a: f64,
        b: f64,
        start: Config,
        finish: Config,
    ) -> Option<[Option<Placed<'a>>; RIGIDS]> {
        let path = &self.window.path;
        let end = path.end();
        let section = self.section;
        let (low_rear_lead, low_front, low_front_lead) = match start {
            Config::Placed {
                rear_lead,
                front,
                front_lead,
                ..
            } => (
                rear_lead.map_or(a, |r| r.lo),
                front.lo,
                front_lead.map_or(a, |r| r.lo),
            ),
            Config::Infeasible => return None,
            Config::Unknown => (a, a, a),
        };
        let (high_rear_lead, high_front, high_front_lead) = match finish {
            Config::Placed {
                rear_lead,
                front,
                front_lead,
                ..
            } => (
                rear_lead.map_or(end, |r| r.hi),
                front.hi,
                front_lead.map_or(end, |r| r.hi),
            ),
            Config::Infeasible | Config::Unknown => (end, end, end),
        };
        let rear_trail = path.piece(a, b);
        let lead_piece = |guide: Guide, low: f64, high: f64| -> Option<Point> {
            match guide {
                Guide::Axle { .. } => None,
                Guide::Bogie(_) => Some(path.piece(low, high)),
            }
        };
        let rear_lead_piece = lead_piece(section.rear(), low_rear_lead, high_rear_lead);
        let front_trail = path.piece(low_front, high_front);
        let front_lead_piece = lead_piece(section.front(), low_front_lead, high_front_lead);
        let guide_point = |guide: Guide, trail: Point, lead: Option<Point>| -> Option<Point> {
            match guide {
                Guide::Axle { .. } => Some(trail),
                Guide::Bogie(index) => lead.map(|lead| pivot(section.bogie(index), trail, lead)),
            }
        };
        let rear_point = guide_point(section.rear(), rear_trail, rear_lead_piece)?;
        let front_point = guide_point(section.front(), front_trail, front_lead_piece)?;
        let track_guide = |guide: Guide, trail: (f64, f64), lead: (f64, f64)| -> TrackGuide<'a> {
            TrackGuide {
                trail,
                lead,
                bogie: match guide {
                    Guide::Axle { .. } => None,
                    Guide::Bogie(index) => Some(section.bogie(index)),
                },
            }
        };
        let rear_guides = track_guide(section.rear(), (a, b), (low_rear_lead, high_rear_lead));
        let front_guides = track_guide(
            section.front(),
            (low_front, high_front),
            (low_front_lead, high_front_lead),
        );
        let body = Placed {
            frame: frame(front_point, rear_point, section.span(), section.mid()),
            rigid: section.body(),
            guides: FrameGuides {
                path,
                front: front_guides,
                rear: rear_guides,
            },
        };
        let bogie_placed = |guide: Guide,
                            trail: Point,
                            lead: Option<Point>,
                            source: TrackGuide<'a>|
         -> Option<Placed<'a>> {
            let Guide::Bogie(index) = guide else {
                return None;
            };
            let bogie = section.bogie(index);
            let rigid = bogie.rigid.as_ref()?;
            let [u, w] = bogie.pivot_offset();
            Some(Placed {
                frame: frame(lead?, trail, bogie.spacing(), [-u, -w]),
                rigid,
                guides: FrameGuides {
                    path,
                    front: TrackGuide {
                        trail: source.lead,
                        lead: source.lead,
                        bogie: None,
                    },
                    rear: TrackGuide {
                        trail: source.trail,
                        lead: source.trail,
                        bogie: None,
                    },
                },
            })
        };
        Some([
            Some(body),
            bogie_placed(section.front(), front_trail, front_lead_piece, front_guides),
            bogie_placed(section.rear(), rear_trail, rear_lead_piece, rear_guides),
        ])
    }

    pub fn check(&self, boxes: &[WorldBox], budget: &mut u32) -> Outcome {
        self.check_range(0.0, self.window.rear_end, boxes, budget)
    }

    pub fn check_range(&self, a: f64, b: f64, boxes: &[WorldBox], budget: &mut u32) -> Outcome {
        let mut effort = Effort {
            budget: *budget,
            units: usize::MAX,
            unsure: false,
        };
        let mut range = self.begin_range(a, b, boxes, &mut effort);
        let outcome = loop {
            match self.advance_range(&mut range, boxes, &mut effort) {
                Swept::Pending | Swept::Blurred => {}
                Swept::Done if effort.unsure => break Outcome::Unsure,
                Swept::Done => break Outcome::Clear,
                Swept::Conflict { s } => break Outcome::Conflict { s },
            }
        };
        *budget = effort.budget;
        outcome
    }

    pub fn begin_range(
        &self,
        a: f64,
        b: f64,
        boxes: &[WorldBox],
        effort: &mut Effort,
    ) -> RangeCheck {
        if boxes.is_empty() {
            return RangeCheck::default();
        }
        if !self.steerable() {
            effort.unsure = true;
            return RangeCheck::default();
        }
        RangeCheck {
            stack: vec![Stretch {
                a,
                b,
                start: self.configure(a),
                finish: self.configure(b),
                live: (0..boxes.len())
                    .flat_map(|world| {
                        (0..RIGIDS).map(move |rigid| Near {
                            world,
                            rigid,
                            boxes: None,
                        })
                    })
                    .collect(),
                depth: 0,
            }],
            ..RangeCheck::default()
        }
    }

    pub fn advance_range(
        &self,
        range: &mut RangeCheck,
        boxes: &[WorldBox],
        effort: &mut Effort,
    ) -> Swept {
        while let Some(stretch) = range.stack.pop() {
            if effort.units == 0 {
                range.stack.push(stretch);
                return Swept::Pending;
            }
            effort.units -= 1;
            match self.examine(stretch, boxes, range.resolving, effort) {
                Examined::Clear => {}
                Examined::Unsure => effort.unsure = true,
                Examined::Conflict(s) => return Swept::Conflict { s },
                Examined::Blurred(stretch) => range.blurred.push(stretch),
                Examined::Split(halves) => {
                    let [left, right] = *halves;
                    range.stack.push(right);
                    range.stack.push(left);
                }
            }
        }
        if range.blurred.is_empty() {
            return Swept::Done;
        }
        range.stack = range.blurred.drain(..).rev().collect();
        range.resolving = true;
        Swept::Blurred
    }

    fn examine(
        &self,
        stretch: Stretch,
        boxes: &[WorldBox],
        resolving: bool,
        effort: &mut Effort,
    ) -> Examined {
        let Stretch {
            a,
            b,
            start,
            finish,
            live,
            depth,
        } = stretch;
        if effort.budget == 0 {
            return Examined::Unsure;
        }
        effort.budget -= 1;
        let splittable = depth < MAX_DEPTH && b - a > SMALLEST_STEP * b.abs().max(1.0);
        let Some(placed) = self.placed(a, b, start, finish) else {
            return Examined::Clear;
        };
        let certain = matches!(
            start,
            Config::Placed {
                exists: Exists::Yes,
                ..
            }
        );
        let rail = &self.window.rail;
        let mut still = Vec::new();
        for Near {
            world,
            rigid,
            boxes: open,
        } in live
        {
            let Some(body) = &placed[rigid] else {
                continue;
            };
            let obstacle = &boxes[world];
            let seen = seen_from(&body.frame, obstacle);
            let lean = lean(body.rigid, body.frame.mid, rail.slope);
            let outline = body.rigid.outline();
            if box_contact(body, &seen, outline, obstacle, rail, &lean) == Contact::Apart {
                continue;
            }
            let mut kept = Vec::new();
            let mut open = open.unwrap_or_else(|| (0..body.rigid.parts().len()).collect());
            while let Some(at) = open.pop() {
                let contact = box_contact(body, &seen, body.rigid.local(at), obstacle, rail, &lean);
                let columns = body.rigid.columns_of(at);
                match contact {
                    Contact::Apart => {}
                    _ if !columns.is_empty() => open.extend(columns),
                    Contact::Overlap if certain => return Examined::Conflict(a),
                    Contact::Harmless { reaches } => {
                        effort.unsure |= reaches && certain;
                        if !effort.unsure {
                            kept.push(at);
                        }
                    }
                    Contact::Overlap | Contact::Unsure => kept.push(at),
                }
            }
            if !kept.is_empty() {
                still.push(Near {
                    world,
                    rigid,
                    boxes: Some(kept),
                });
            }
        }
        if still.is_empty() {
            return Examined::Clear;
        }
        if !splittable {
            return Examined::Unsure;
        }
        let stretch = Stretch {
            a,
            b,
            start,
            finish,
            live: still,
            depth,
        };
        if !resolving && stretch.blurred() {
            return Examined::Blurred(stretch);
        }
        let middle = a + (b - a) / 2.0;
        let centre = self.configure(middle);
        Examined::Split(Box::new([
            Stretch {
                b: middle,
                finish: centre,
                live: stretch.live.clone(),
                depth: depth + 1,
                ..stretch
            },
            Stretch {
                a: middle,
                start: centre,
                depth: depth + 1,
                ..stretch
            },
        ]))
    }

    pub fn bounds(&self, a: f64, b: f64) -> Option<WorldBox> {
        self.bounds_between(a, b, self.configure(a), self.configure(b))
    }

    pub fn bounds_along(&self, cuts: &[f64]) -> Vec<Option<WorldBox>> {
        let configs: Vec<Config> = cuts.iter().map(|&s| self.configure(s)).collect();
        cuts.windows(2)
            .zip(configs.windows(2))
            .map(|(s, config)| self.bounds_between(s[0], s[1], config[0], config[1]))
            .collect()
    }

    fn bounds_between(&self, a: f64, b: f64, start: Config, finish: Config) -> Option<WorldBox> {
        let rail = &self.window.rail;
        let placed = self.placed(a, b, start, finish)?;
        let mut hull: Option<WorldBox> = None;
        for rigid in placed.iter().flatten() {
            let lean = lean(rigid.rigid, rigid.frame.mid, rail.slope);
            let outline = rigid.rigid.outline();
            let world = outline_bounds(&rigid.frame, outline, rail, &lean);
            hull = Some(hull.map_or(world, |h| h.hull(&world)));
        }
        hull
    }

    fn fast_guide(&self, guide: Guide, from: f64, rear: Option<[f64; 2]>) -> Option<FastGuide> {
        let path = &self.window.path;
        let trail_at = match (guide, rear) {
            (_, None) => from,
            (Guide::Axle { .. }, Some(rear)) => path.fast_ahead(rear, from, self.section.span())?,
            (Guide::Bogie(index), Some(rear)) => {
                let bogie = self.section.bogie(index);
                let span = self.section.span();
                path.fast_solve(from, |t| {
                    let trail = path.fast_point(t);
                    let lead = path.fast_point(path.fast_ahead(trail, t, bogie.spacing())?);
                    Some(fast_excess(fast_pivot(bogie, trail, lead), rear, span))
                })?
            }
        };
        let trail = path.fast_point(trail_at);
        match guide {
            Guide::Axle { .. } => Some(FastGuide {
                point: trail,
                trail,
                lead: None,
                lead_at: trail_at,
            }),
            Guide::Bogie(index) => {
                let bogie = self.section.bogie(index);
                let lead_at = path.fast_ahead(trail, trail_at, bogie.spacing())?;
                let lead = path.fast_point(lead_at);
                Some(FastGuide {
                    point: fast_pivot(bogie, trail, lead),
                    trail,
                    lead: Some(lead),
                    lead_at,
                })
            }
        }
    }

    pub fn outline_at(&self, s: f64) -> Option<Vec<[f64; 8]>> {
        let section = self.section;
        let rear = self.fast_guide(section.rear(), s, None)?;
        let front = self.fast_guide(section.front(), rear.lead_at, Some(rear.point))?;
        let mut corners = vec![plan_corners(
            &FastFrame::between(front.point, rear.point, section.span(), section.mid()),
            section.body().outline(),
        )];
        for (guide, placed) in [(section.front(), &front), (section.rear(), &rear)] {
            let Guide::Bogie(index) = guide else {
                continue;
            };
            let bogie = section.bogie(index);
            let (Some(rigid), Some(lead)) = (bogie.rigid.as_ref(), placed.lead) else {
                continue;
            };
            let [u, w] = bogie.pivot_offset();
            corners.push(plan_corners(
                &FastFrame::between(lead, placed.trail, bogie.spacing(), [-u, -w]),
                rigid.outline(),
            ));
        }
        Some(corners)
    }
}

struct FastGuide {
    point: [f64; 2],
    trail: [f64; 2],
    lead: Option<[f64; 2]>,
    lead_at: f64,
}

struct FastFrame {
    centre: [f64; 2],
    axis: [f64; 2],
    mid: [f64; 2],
}

impl FastFrame {
    fn between(front: [f64; 2], rear: [f64; 2], spacing: f64, mid: [f64; 2]) -> FastFrame {
        FastFrame {
            centre: [(front[0] + rear[0]) / 2.0, (front[1] + rear[1]) / 2.0],
            axis: [
                (front[0] - rear[0]) / spacing,
                (front[1] - rear[1]) / spacing,
            ],
            mid,
        }
    }
}

fn plan_corners(frame: &FastFrame, outline: &LocalBox) -> [f64; 8] {
    let [cx, cz] = frame.centre;
    let [ux, uz] = frame.axis;
    let mut corners = [0.0; 8];
    let local = [
        (outline.min[0], outline.min[2]),
        (outline.max[0], outline.min[2]),
        (outline.max[0], outline.max[2]),
        (outline.min[0], outline.max[2]),
    ];
    for (k, (bx, bz)) in local.into_iter().enumerate() {
        let ex = bx - frame.mid[0];
        let ez = bz - frame.mid[1];
        corners[2 * k] = cx + ex * ux - ez * uz;
        corners[2 * k + 1] = cz + ex * uz + ez * ux;
    }
    corners
}

fn outline_bounds(frame: &Frame, outline: &LocalBox, rail: &RailBand, lean: &Lean) -> WorldBox {
    let Frame { centre, axis, mid } = *frame;
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for bx in [outline.min[0] - lean.plan, outline.max[0] + lean.plan] {
        for bz in [outline.min[2] - lean.plan, outline.max[2] + lean.plan] {
            let ex = Real::exact(bx).minus(Real::exact(mid[0]));
            let ez = Real::exact(bz).minus(Real::exact(mid[1]));
            let x = centre.x.plus(ex.times(axis.x)).minus(ez.times(axis.z));
            let z = centre.z.plus(ex.times(axis.z)).plus(ez.times(axis.x));
            min[0] = min[0].min(x.lo());
            max[0] = max[0].max(x.hi());
            min[2] = min[2].min(z.lo());
            max[2] = max[2].max(z.hi());
        }
    }
    min[1] = rail.low.plus(Real::exact(outline.min[1] - lean.rise)).lo();
    max[1] = rail.high.plus(Real::exact(outline.max[1] + lean.rise)).hi();
    WorldBox { min, max }
}
