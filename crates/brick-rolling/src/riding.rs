use std::cmp::Ordering;

use brick_connect::{engaged_offset, FacePose, Gender, PosedFace, SnapShape};
use brick_math::exact::ExactRational;
use brick_math::identify::{identifies, sixteenths};
use brick_math::trig::{cos, sin};
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};
use brick_solid::coaxial::{BandStep, RadicalSum};

use crate::element::Element;
use crate::guideway::Guideway;
use crate::path::element_length;

pub const REPRESENTATION_GUARD_LDU: f64 = 1e-6;
const STEP_LIMIT: usize = 1 << 16;
const QUARTER_TURNS: [[f64; 2]; 4] = [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]];
const POS_X: u8 = 0;
const NEG_X: u8 = 1;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Spot {
    pub edge: usize,
    pub offset: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Contact {
    pub rail: u32,
    pub top: f64,
    pub spread: f64,
    pub axles: Vec<f64>,
}

impl Contact {
    fn at(&self, axle: usize) -> Option<f64> {
        self.axles.get(axle).copied()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WheelBand {
    pub from: ExactRational,
    pub to: ExactRational,
    pub radii: [BandStep; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct Wheel {
    pub centre: ExactRational,
    pub bands: Vec<WheelBand>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RollingRow {
    pub axis: u32,
    pub at: [f64; 2],
    pub from: ExactRational,
    pub to: ExactRational,
    pub radii: [BandStep; 2],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WheelProfile {
    pub axis: u32,
    pub at: [f64; 2],
    pub centre_halves: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WheelSource {
    pub instance: Matrix,
    pub rows: Vec<RollingRow>,
    pub profiles: Vec<WheelProfile>,
}

fn across(axis: u32) -> [usize; 2] {
    match axis {
        0 => [1, 2],
        1 => [0, 2],
        _ => [0, 1],
    }
}

fn column_length(m: &Matrix, column: usize) -> f64 {
    (m[column] * m[column] + m[4 + column] * m[4 + column] + m[8 + column] * m[8 + column]).sqrt()
}

fn whole(value: f64) -> Option<i64> {
    (value.fract() == 0.0 && value.abs() < 9.0e15).then_some(value as i64)
}

fn identified_scale(length: f64) -> Option<ExactRational> {
    let steps = sixteenths(length)?;
    let per_squared = i64::from(SIXTEENTHS_PER_LDU) * i64::from(SIXTEENTHS_PER_LDU);
    (steps > 0).then(|| ExactRational::ratio(steps, per_squared))?
}

fn wheel_of(vehicle: &AuthoredVehicle, axle: [f64; 3], source: &WheelSource) -> Option<Wheel> {
    let per = f64::from(SIXTEENTHS_PER_LDU);
    let (c, s) = (cos(vehicle.yaw), sin(vehicle.yaw));
    let model_at = [
        vehicle.origin[0] + c * axle[0] - s * axle[2],
        axle[1],
        vehicle.origin[1] + s * axle[0] + c * axle[2],
    ];
    let same = |a: f64, b: f64| {
        matches!((sixteenths(a), sixteenths(b)), (Some(x), Some(y)) if x == y)
            || (a - b).abs() <= REPRESENTATION_GUARD_LDU
    };
    let mut matched = source.profiles.iter().filter(|profile| {
        if profile.axis >= 3 {
            return false;
        }
        let mut local = [0.0; 3];
        let [p, q] = across(profile.axis);
        local[profile.axis as usize] = profile.centre_halves / (2.0 * per);
        local[p] = profile.at[0] / per;
        local[q] = profile.at[1] / per;
        let at = instance_point(&source.instance, local);
        (0..3).all(|k| same(at[k], model_at[k]))
    });
    let profile = matched.next()?;
    if matched.next().is_some() {
        return None;
    }
    let along = identified_scale(column_length(&source.instance, profile.axis as usize))?;
    let [p, q] = across(profile.axis);
    let radial = identified_scale(
        column_length(&source.instance, p).max(column_length(&source.instance, q)),
    )?;
    let radial_step = BandStep::exact(radial);
    let centre_halves = whole(profile.centre_halves)?;
    let bands: Vec<WheelBand> = source
        .rows
        .iter()
        .filter(|row| row.axis == profile.axis && row.at == profile.at)
        .map(|row| WheelBand {
            from: row.from.mul(&along),
            to: row.to.mul(&along),
            radii: [
                row.radii[0].mul(&radial_step),
                row.radii[1].mul(&radial_step),
            ],
        })
        .collect();
    (!bands.is_empty()).then(|| Wheel {
        centre: ExactRational::ratio(centre_halves, 2)
            .expect("a positive denominator")
            .mul(&along),
        bands,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct RailBandSpan {
    pub inner: ExactRational,
    pub outer: ExactRational,
}

fn larger(a: ExactRational, b: ExactRational) -> ExactRational {
    if b.compare(&a) == Ordering::Greater {
        b
    } else {
        a
    }
}

fn larger_radius(a: RadicalSum, b: RadicalSum) -> RadicalSum {
    if b.compare(&a) == Ordering::Greater {
        b
    } else {
        a
    }
}

fn radius_at(band: &WheelBand, at: &ExactRational) -> Option<RadicalSum> {
    let span = band.to.sub(&band.from);
    let low = band.to.sub(at).div(&span)?;
    let high = at.sub(&band.from).div(&span)?;
    Some(
        RadicalSum::of(&band.radii[0])
            .scale(&low)
            .add(&RadicalSum::of(&band.radii[1]).scale(&high)),
    )
}

fn widest_within(band: &WheelBand, lo: &ExactRational, hi: &ExactRational) -> Option<RadicalSum> {
    let from = larger(band.from.clone(), lo.clone());
    let to = if hi.compare(&band.to) == Ordering::Less {
        hi.clone()
    } else {
        band.to.clone()
    };
    if from.compare(&to) != Ordering::Less {
        return None;
    }
    Some(larger_radius(
        radius_at(band, &from)?,
        radius_at(band, &to)?,
    ))
}

fn contact_radius(wheel: &Wheel, head: &RailBandSpan) -> Option<RadicalSum> {
    let lanes: Vec<&WheelBand> = wheel
        .bands
        .iter()
        .filter(|band| band.from.compare(&band.to) == Ordering::Less)
        .collect();
    let mut spans: Vec<[ExactRational; 2]> = lanes
        .iter()
        .map(|lane| [lane.from.clone(), lane.to.clone()])
        .collect();
    spans.sort_by(|a, b| a[0].compare(&b[0]).then(a[1].compare(&b[1])));
    let mut runs: Vec<[ExactRational; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match runs.last_mut() {
            Some(last) if from.compare(&last[1]) != Ordering::Greater => {
                last[1] = larger(last[1].clone(), to);
            }
            _ => runs.push([from, to]),
        }
    }
    let run_of = |at: &ExactRational| {
        runs.iter().position(|run| {
            run[0].compare(at) != Ordering::Greater && at.compare(&run[1]) != Ordering::Greater
        })
    };
    let mut deepest: Option<RadicalSum> = None;
    for outward in [true, false] {
        let place = |distance: &ExactRational| {
            if outward {
                wheel.centre.add(distance)
            } else {
                wheel.centre.sub(distance)
            }
        };
        let span = |near: ExactRational, far: ExactRational| {
            if outward {
                [near, far]
            } else {
                [far, near]
            }
        };
        let [lo, hi] = span(place(&head.inner), place(&head.outer));
        let [gauge_lo, gauge_hi] = span(wheel.centre.clone(), place(&head.inner));
        let mut contact: Option<(RadicalSum, &WheelBand)> = None;
        for lane in &lanes {
            let Some(radius) = widest_within(lane, &lo, &hi) else {
                continue;
            };
            if contact
                .as_ref()
                .is_none_or(|(widest, _)| radius.compare(widest) == Ordering::Greater)
            {
                contact = Some((radius, lane));
            }
        }
        let (radius, tread) = contact?;
        let run = run_of(&tread.from);
        let flanged = lanes.iter().any(|lane| {
            run_of(&lane.from) == run
                && widest_within(lane, &gauge_lo, &gauge_hi)
                    .is_some_and(|own| own.compare(&radius) == Ordering::Greater)
        });
        if radius.sign() != Ordering::Greater || !flanged {
            return None;
        }
        deepest = Some(match deepest {
            Some(known) => larger_radius(known, radius),
            None => radius,
        });
    }
    deepest
}

pub type Matrix = [f64; 12];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ModelFrame {
    pub x: f64,
    pub z: f64,
    pub y_plates: f64,
    pub rot: u32,
    pub shift: [f64; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct CouplerFace {
    pub gender: Gender,
    pub axis: [f64; 3],
    pub origin: [i32; 3],
    pub shape: SnapShape,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Coupler {
    pub instance: Matrix,
    pub faces: Vec<CouplerFace>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AuthoredVehicle {
    pub model: usize,
    pub origin: [f64; 2],
    pub yaw: f64,
    pub axles: Vec<[f64; 3]>,
    pub front: [f64; 3],
    pub rear: [f64; 3],
    pub front_coupler: Coupler,
    pub rear_coupler: Coupler,
    pub contacts: Vec<Contact>,
    pub front_joint: Option<[f64; 3]>,
    pub rear_joint: Option<[f64; 3]>,
    pub wheels: Vec<Wheel>,
    pub wheel_sources: Vec<Option<WheelSource>>,
}

fn with_wheel_contacts(
    vehicle: &AuthoredVehicle,
    bands: &[Option<RailBandSpan>],
) -> AuthoredVehicle {
    let mut own = vehicle.clone();
    let lowest = own
        .axles
        .iter()
        .map(|axle| axle[1])
        .fold(f64::INFINITY, f64::min);
    for contact in &mut own.contacts {
        if contact.axles.is_empty() {
            contact.axles = own
                .axles
                .iter()
                .map(|axle| contact.top + axle[1] - lowest)
                .collect();
        }
    }
    if own.wheels.is_empty() && own.wheel_sources.len() == own.axles.len() {
        let found: Option<Vec<Wheel>> = own
            .axles
            .iter()
            .zip(&own.wheel_sources)
            .map(|(&axle, source)| {
                source
                    .as_ref()
                    .and_then(|source| wheel_of(&own, axle, source))
            })
            .collect();
        own.wheels = found.unwrap_or_default();
    }
    if own.wheels.len() != own.axles.len() {
        for contact in &mut own.contacts {
            if contact.spread > REPRESENTATION_GUARD_LDU {
                contact.axles.clear();
            }
        }
        return own;
    }
    for contact in &mut own.contacts {
        let Some(Some(head)) = bands.get(contact.rail as usize) else {
            continue;
        };
        let tops: Option<Vec<f64>> = own
            .axles
            .iter()
            .zip(&own.wheels)
            .map(|(axle, wheel)| {
                contact_radius(wheel, head).map(|radius| axle[1] - radius.to_f64())
            })
            .collect();
        if contact.spread <= REPRESENTATION_GUARD_LDU {
            continue;
        }
        match tops {
            Some(tops)
                if exactly(
                    tops.iter().copied().fold(f64::INFINITY, f64::min),
                    contact.top,
                ) =>
            {
                contact.axles = tops;
            }
            _ => contact.axles.clear(),
        }
    }
    own
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Link {
    pub vehicle: usize,
    pub reversed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RidingTrain {
    pub head: Spot,
    pub links: Vec<Link>,
    pub legs: Vec<[u32; 2]>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RidingReport {
    pub trains: Vec<RidingTrain>,
    pub off_rails: Vec<usize>,
    pub unidentified: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EdgeRail {
    pub identified: bool,
    pub ldraw_top: f64,
    pub underside: f64,
    pub start_plates: f64,
    pub end_plates: f64,
    pub rise: f64,
}

#[derive(Clone, Copy, Debug)]
struct Unidentified {
    base: [f64; 2],
    rise: f64,
}

impl EdgeRail {
    fn heads(&self) -> Option<[f64; 2]> {
        if !self.identified {
            return None;
        }
        let top = self.underside - self.ldraw_top;
        let plate = f64::from(PLATE_LDU);
        Some([
            top + self.start_plates * plate,
            top + self.end_plates * plate,
        ])
    }
}

#[derive(Clone, Copy, Debug)]
struct Placed {
    x: f64,
    y: f64,
    z: f64,
    cos: f64,
    sin: f64,
}

impl Placed {
    fn of(frame: &ModelFrame) -> Option<Placed> {
        let [cos, sin] = *QUARTER_TURNS.get(frame.rot as usize)?;
        let [sx, sy, sz] = frame.shift;
        Some(Placed {
            x: frame.x + cos * sx + sin * sz,
            y: frame.y_plates * f64::from(PLATE_LDU) + sy,
            z: frame.z - sin * sx + cos * sz,
            cos,
            sin,
        })
    }

    fn point(&self, [mx, my, mz]: [f64; 3]) -> [f64; 3] {
        [
            self.x + self.cos * mx + self.sin * mz,
            self.y + my,
            self.z - self.sin * mx + self.cos * mz,
        ]
    }

    fn direction(&self, [mx, my, mz]: [f64; 3]) -> [f64; 3] {
        [
            self.cos * mx + self.sin * mz,
            my,
            -self.sin * mx + self.cos * mz,
        ]
    }
}

#[derive(Clone, Debug)]
struct WorldFace<'v> {
    gender: Gender,
    origin: [f64; 3],
    direction: [f64; 3],
    shape: &'v SnapShape,
}

#[derive(Clone)]
struct World<'v> {
    axles: Vec<[f64; 2]>,
    front: [f64; 2],
    rear: [f64; 2],
    front_faces: Vec<WorldFace<'v>>,
    rear_faces: Vec<WorldFace<'v>>,
    contacts: Vec<Contact>,
    model: usize,
    front_joint: Option<[f64; 3]>,
    rear_joint: Option<[f64; 3]>,
}

fn plan([x, _, z]: [f64; 3]) -> [f64; 2] {
    [x, z]
}

fn instance_point(m: &Matrix, [x, y, z]: [f64; 3]) -> [f64; 3] {
    [
        m[0] * x + m[1] * y + m[2] * z + m[3],
        m[4] * x + m[5] * y + m[6] * z + m[7],
        m[8] * x + m[9] * y + m[10] * z + m[11],
    ]
}

fn instance_direction(m: &Matrix, [x, y, z]: [f64; 3]) -> [f64; 3] {
    [
        m[0] * x + m[1] * y + m[2] * z,
        m[4] * x + m[5] * y + m[6] * z,
        m[8] * x + m[9] * y + m[10] * z,
    ]
}

fn faces_in<'v>(placed: &Placed, coupler: &'v Coupler) -> Vec<WorldFace<'v>> {
    let per = f64::from(SIXTEENTHS_PER_LDU);
    coupler
        .faces
        .iter()
        .map(|face| WorldFace {
            gender: face.gender,
            origin: placed.point(instance_point(
                &coupler.instance,
                face.origin.map(|step| f64::from(step) / per),
            )),
            direction: placed.direction(instance_direction(&coupler.instance, face.axis)),
            shape: &face.shape,
        })
        .collect()
}

fn world_of<'v>(models: &[Placed], vehicle: &'v AuthoredVehicle) -> Option<World<'v>> {
    let placed = models.get(vehicle.model)?;
    let (c, s) = (cos(vehicle.yaw), sin(vehicle.yaw));
    let local = |[u, v, w]: [f64; 3]| {
        plan(placed.point([
            vehicle.origin[0] + c * u - s * w,
            v,
            vehicle.origin[1] + s * u + c * w,
        ]))
    };
    let axis = placed.direction([
        c * (vehicle.front[0] - vehicle.rear[0]),
        0.0,
        s * (vehicle.front[0] - vehicle.rear[0]),
    ]);
    let norm = brick_math::trig::planar_length(axis[0], axis[2]);
    let outward = if norm > 0.0 {
        [axis[0] / norm, axis[2] / norm]
    } else {
        [1.0, 0.0]
    };
    let facing = |faces: Vec<WorldFace<'v>>, side: f64| -> Vec<WorldFace<'v>> {
        faces
            .into_iter()
            .filter(|face| {
                side * (face.direction[0] * outward[0] + face.direction[2] * outward[1]) > 0.0
            })
            .collect()
    };
    Some(World {
        axles: vehicle.axles.iter().copied().map(local).collect(),
        front: local(vehicle.front),
        rear: local(vehicle.rear),
        front_faces: facing(faces_in(placed, &vehicle.front_coupler), 1.0),
        rear_faces: facing(faces_in(placed, &vehicle.rear_coupler), -1.0),
        contacts: vehicle
            .contacts
            .iter()
            .map(|contact| Contact {
                rail: contact.rail,
                top: placed.y + contact.top,
                spread: contact.spread,
                axles: contact.axles.iter().map(|top| placed.y + top).collect(),
            })
            .collect(),
        model: vehicle.model,
        front_joint: vehicle.front_joint.map(|at| {
            placed.point([
                vehicle.origin[0] + c * at[0] - s * at[2],
                at[1],
                vehicle.origin[1] + s * at[0] + c * at[2],
            ])
        }),
        rear_joint: vehicle.rear_joint.map(|at| {
            placed.point([
                vehicle.origin[0] + c * at[0] - s * at[2],
                at[1],
                vehicle.origin[1] + s * at[0] + c * at[2],
            ])
        }),
    })
}

fn mated(a: &WorldFace<'_>, b: &WorldFace<'_>) -> bool {
    let (male, female) = match (a.gender, b.gender) {
        (Gender::Male, Gender::Female) => (a, b),
        (Gender::Female, Gender::Male) => (b, a),
        _ => return false,
    };
    let d = male.direction;
    if !(0..3).all(|k| identifies(d[k] + female.direction[k])) {
        return false;
    }
    let gap = [0, 1, 2].map(|k| female.origin[k] - male.origin[k]);
    let along = gap[0] * d[0] + gap[1] * d[1] + gap[2] * d[2];
    let across = (0..3).all(|k| sixteenths(gap[k] - along * d[k]) == Some(0));
    let Some(offset) = sixteenths(along).and_then(|steps| i32::try_from(steps).ok()) else {
        return false;
    };
    across
        && engaged_offset(
            PosedFace {
                gender: Gender::Male,
                pose: FacePose {
                    sixteenths: [0, 0, 0],
                    direction: POS_X,
                },
                shape: male.shape,
            },
            PosedFace {
                gender: Gender::Female,
                pose: FacePose {
                    sixteenths: [offset, 0, 0],
                    direction: NEG_X,
                },
                shape: female.shape,
            },
        )
        .is_some()
}

#[derive(Clone, Copy, Debug)]
struct Hit {
    spot: Spot,
    distance: f64,
    tangent: [f64; 2],
}

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    let dx = a[0] - b[0];
    let dz = a[1] - b[1];
    (dx * dx + dz * dz).sqrt()
}

fn edge_length(guideway: &dyn Guideway, edge: usize) -> f64 {
    guideway.edges()[edge]
        .elements
        .iter()
        .map(element_length)
        .sum()
}

fn element_hit(element: &Element, at: [f64; 2]) -> Option<(f64, f64, [f64; 2])> {
    match *element {
        Element::Line { from, to } => {
            let [ax, az] = from.mid();
            let [bx, bz] = to.mid();
            let dx = bx - ax;
            let dz = bz - az;
            let span = (dx * dx + dz * dz).sqrt();
            if span <= 0.0 {
                return None;
            }
            let along = ((at[0] - ax) * dx + (at[1] - az) * dz) / span;
            let clamped = along.clamp(0.0, span);
            let foot = [ax + dx / span * clamped, az + dz / span * clamped];
            Some((clamped, distance(foot, at), [dx / span, dz / span]))
        }
        Element::Arc {
            centre,
            start,
            radius,
            turn,
            ..
        } => {
            let [cx, cz] = centre.mid();
            let [sx, sz] = start.mid();
            let r = radius.mid();
            if r <= 0.0 {
                return None;
            }
            let [ex, ez] = element.end().mid();
            let begin = libm::atan2(sz, sx);
            let finish = libm::atan2(ez - cz, ex - cx);
            let here = libm::atan2(at[1] - cz, at[0] - cx);
            let tau = 2.0 * core::f64::consts::PI;
            let swept = ((finish - begin) * turn).rem_euclid(tau);
            let gone = ((here - begin) * turn).rem_euclid(tau);
            let radial = distance(at, [cx, cz]);
            if gone <= swept {
                let angle = begin + turn * gone;
                let (sin, cos) = (libm::sin(angle), libm::cos(angle));
                return Some((gone * r, (radial - r).abs(), [-sin * turn, cos * turn]));
            }
            let from_start = distance(at, [cx + sx, cz + sz]);
            let from_end = distance(at, [ex, ez]);
            let (offset, gap, angle) = if from_start <= from_end {
                (0.0, from_start, begin)
            } else {
                (swept * r, from_end, begin + turn * swept)
            };
            Some((
                offset,
                gap,
                [-libm::sin(angle) * turn, libm::cos(angle) * turn],
            ))
        }
    }
}

fn hit_edge(guideway: &dyn Guideway, edge: usize, at: [f64; 2]) -> Option<Hit> {
    let mut before = 0.0;
    let mut best: Option<Hit> = None;
    for element in &guideway.edges()[edge].elements {
        if let Some((along, gap, tangent)) = element_hit(element, at) {
            if best.is_none_or(|known| gap < known.distance) {
                best = Some(Hit {
                    spot: Spot {
                        edge,
                        offset: before + along,
                    },
                    distance: gap,
                    tangent,
                });
            }
        }
        before += element_length(element);
    }
    best
}

fn point_on(guideway: &dyn Guideway, spot: Spot) -> ([f64; 2], [f64; 2]) {
    let elements = &guideway.edges()[spot.edge].elements;
    let mut left = spot.offset;
    for (index, element) in elements.iter().enumerate() {
        let length = element_length(element);
        if left <= length || index + 1 == elements.len() {
            let v = if length > 0.0 {
                (left / length).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let point = element.point(v).mid();
            let [tx, tz] = element.tangent(v).mid();
            let norm = (tx * tx + tz * tz).sqrt();
            let tangent = if norm > 0.0 {
                [tx / norm, tz / norm]
            } else {
                [1.0, 0.0]
            };
            return (point, tangent);
        }
        left -= length;
    }
    ([0.0, 0.0], [1.0, 0.0])
}

fn next(guideway: &dyn Guideway, chosen: &[u32], edge: usize) -> Option<usize> {
    let picked = chosen.get(edge).copied();
    match picked {
        Some(next) if (next as usize) < guideway.edges().len() => Some(next as usize),
        Some(_) => None,
        None => guideway.successors(edge).first().map(|&next| next as usize),
    }
}

fn reversed(guideway: &dyn Guideway, spot: Spot) -> Spot {
    Spot {
        edge: guideway.reverse(spot.edge),
        offset: (edge_length(guideway, spot.edge) - spot.offset).max(0.0),
    }
}

fn exactly(a: f64, b: f64) -> bool {
    (a - b).abs() <= REPRESENTATION_GUARD_LDU
}

struct Rails<'a> {
    guideway: &'a dyn Guideway,
    rails: &'a [u32],
    heads: Vec<Option<[f64; 2]>>,
    unidentified: Vec<Option<Unidentified>>,
}

impl Rails<'_> {
    fn head(&self, spot: Spot) -> Option<f64> {
        let [start, end] = (*self.heads.get(spot.edge)?)?;
        let length = edge_length(self.guideway, spot.edge);
        let along = if length > 0.0 {
            (spot.offset / length).clamp(0.0, 1.0)
        } else {
            0.0
        };
        Some(start + (end - start) * along)
    }

    fn profile<'w>(&self, edge: usize, vehicle: &'w World<'_>) -> Option<&'w Contact> {
        (*self.heads.get(edge)?)?;
        let &rail = self.rails.get(edge)?;
        vehicle.contacts.iter().find(|contact| contact.rail == rail)
    }

    fn rides(&self, spot: Spot, vehicle: &World<'_>, axle: usize) -> bool {
        let Some(contact) = self.profile(spot.edge, vehicle) else {
            return false;
        };
        let (Some(head), Some(own)) = (self.head(spot), contact.at(axle)) else {
            return false;
        };
        exactly(own, head)
    }

    fn stands_unidentified(&self, vehicle: &World<'_>) -> bool {
        vehicle.axles.iter().enumerate().any(|(axle, &at)| {
            (0..self.guideway.edges().len()).any(|edge| {
                let Some(Some(rail)) = self.unidentified.get(edge) else {
                    return false;
                };
                if self.guideway.edges()[edge].elements.is_empty() {
                    return false;
                }
                let Some(hit) = hit_edge(self.guideway, edge, at) else {
                    return false;
                };
                if hit.distance > REPRESENTATION_GUARD_LDU {
                    return false;
                }
                let length = edge_length(self.guideway, edge);
                let along = if length > 0.0 {
                    (hit.spot.offset / length).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let base = rail.base[0] + (rail.base[1] - rail.base[0]) * along;
                vehicle
                    .contacts
                    .iter()
                    .filter_map(|contact| contact.at(axle))
                    .any(|own| own >= base - REPRESENTATION_GUARD_LDU && own <= base + rail.rise)
            })
        })
    }

    fn axle_hits(&self, vehicle: &World<'_>, axle: usize, seated: bool) -> Vec<Hit> {
        let at = vehicle.axles[axle];
        let mut hits = Vec::new();
        for edge in 0..self.guideway.edges().len() {
            if self.guideway.edges()[edge].elements.is_empty()
                || self.profile(edge, vehicle).is_none()
            {
                continue;
            }
            if let Some(hit) = hit_edge(self.guideway, edge, at) {
                if hit.distance <= REPRESENTATION_GUARD_LDU
                    && (!seated || self.rides(hit.spot, vehicle, axle))
                {
                    hits.push(hit);
                }
            }
        }
        hits
    }
}

struct Riding {
    front: Spot,
    rear: Spot,
    front_face: [f64; 2],
    rear_face: [f64; 2],
    front_axle: Spot,
    rear_axle: Spot,
    front_axle_at: [f64; 2],
    rear_axle_at: [f64; 2],
    route: Vec<u32>,
    walked: Vec<bool>,
}

struct Walked {
    spot: Spot,
    path: Vec<usize>,
}

fn along_path(
    guideway: &dyn Guideway,
    chosen: &[u32],
    from: Spot,
    target: [f64; 2],
    limit: f64,
) -> Option<Walked> {
    let mut pending = vec![(from, 0.0)];
    let mut best: Option<(Spot, f64)> = None;
    let mut came = vec![usize::MAX; guideway.edges().len()];
    let mut arrived = vec![f64::INFINITY; guideway.edges().len()];
    came[from.edge] = from.edge;
    arrived[from.edge] = 0.0;
    for _ in 0..STEP_LIMIT {
        let Some((spot, gone)) = pending.pop() else {
            break;
        };
        if gone > arrived[spot.edge] + REPRESENTATION_GUARD_LDU {
            continue;
        }
        let length = edge_length(guideway, spot.edge);
        if let Some(hit) = hit_edge(guideway, spot.edge, target) {
            if hit.spot.offset + REPRESENTATION_GUARD_LDU >= spot.offset
                && hit.distance <= REPRESENTATION_GUARD_LDU
            {
                let step = (hit.spot.offset - spot.offset).max(0.0);
                if gone + step <= limit + REPRESENTATION_GUARD_LDU
                    && best.is_none_or(|(_, known)| gone + step < known)
                {
                    best = Some((hit.spot, gone + step));
                }
                continue;
            }
        }
        let left = gone + length - spot.offset;
        if left > limit + REPRESENTATION_GUARD_LDU {
            continue;
        }
        let picked = next(guideway, chosen, spot.edge);
        let mut onward: Vec<usize> = guideway
            .successors(spot.edge)
            .iter()
            .map(|&edge| edge as usize)
            .filter(|&edge| edge < guideway.edges().len() && Some(edge) != picked)
            .collect();
        onward.extend(picked);
        for edge in onward {
            if edge != from.edge && left < arrived[edge] - REPRESENTATION_GUARD_LDU {
                came[edge] = spot.edge;
                arrived[edge] = left;
                pending.push((Spot { edge, offset: 0.0 }, left));
            }
        }
    }
    let (spot, _) = best?;
    let mut path = vec![spot.edge];
    let mut edge = spot.edge;
    while edge != from.edge {
        edge = came[edge];
        path.push(edge);
    }
    path.reverse();
    Some(Walked { spot, path })
}

fn route_along(
    guideway: &dyn Guideway,
    route: &mut [u32],
    walked: &mut [bool],
    path: &[usize],
) -> bool {
    if route.len() < guideway.edges().len() || walked.len() < guideway.edges().len() {
        return false;
    }
    path.windows(2).all(|pair| {
        let (before, edge) = (pair[0], pair[1]);
        let back = guideway.reverse(edge);
        let back_before = guideway.reverse(before);
        let clash = |at: usize, to: usize| walked[at] && route[at] as usize != to;
        if clash(before, edge) || clash(back, back_before) {
            return false;
        }
        route[before] = edge as u32;
        route[back] = back_before as u32;
        walked[before] = true;
        walked[back] = true;
        true
    })
}

fn face_spot(
    guideway: &dyn Guideway,
    chosen: &[u32],
    from: Spot,
    face: [f64; 2],
    reach: f64,
) -> Walked {
    let mut best = Walked {
        spot: from,
        path: vec![from.edge],
    };
    let mut best_gap = distance(point_on(guideway, from).0, face);
    let mut pending = vec![(from, 0.0, vec![from.edge])];
    for _ in 0..STEP_LIMIT {
        let Some((spot, gone, path)) = pending.pop() else {
            break;
        };
        let length = edge_length(guideway, spot.edge);
        let mut before = 0.0;
        for element in &guideway.edges()[spot.edge].elements {
            if let Some((along, gap, _)) = element_hit(element, face) {
                let offset = before + along;
                let travelled = gone + offset - spot.offset;
                if travelled >= -REPRESENTATION_GUARD_LDU
                    && travelled <= reach + REPRESENTATION_GUARD_LDU
                    && gap < best_gap - REPRESENTATION_GUARD_LDU
                {
                    best_gap = gap;
                    best = Walked {
                        spot: Spot {
                            edge: spot.edge,
                            offset,
                        },
                        path: path.clone(),
                    };
                }
            }
            before += element_length(element);
        }
        let left = gone + length - spot.offset;
        if left > reach {
            continue;
        }
        let picked = next(guideway, chosen, spot.edge);
        let mut onward: Vec<usize> = guideway
            .successors(spot.edge)
            .iter()
            .map(|&edge| edge as usize)
            .filter(|&edge| edge < guideway.edges().len() && Some(edge) != picked)
            .collect();
        onward.extend(picked);
        for edge in onward.into_iter().rev() {
            if !path.contains(&edge) {
                let mut further = path.clone();
                further.push(edge);
                pending.push((Spot { edge, offset: 0.0 }, left, further));
            }
        }
    }
    best
}

fn ride_on(track: &Rails<'_>, chosen: &[u32], vehicle: &World<'_>, seated: bool) -> Option<Riding> {
    let guideway = track.guideway;
    if vehicle.axles.len() < 2 {
        return None;
    }
    let direction = [
        vehicle.front[0] - vehicle.rear[0],
        vehicle.front[1] - vehicle.rear[1],
    ];
    let span = distance(vehicle.front, vehicle.rear);
    let reach = span + REPRESENTATION_GUARD_LDU;
    let along = |axle: [f64; 2]| {
        (axle[0] - vehicle.rear[0]) * direction[0] + (axle[1] - vehicle.rear[1]) * direction[1]
    };
    let rearmost_at = (0..vehicle.axles.len())
        .min_by(|&a, &b| along(vehicle.axles[a]).total_cmp(&along(vehicle.axles[b])))?;
    let rearmost = vehicle.axles[rearmost_at];
    let frontmost = vehicle
        .axles
        .iter()
        .copied()
        .max_by(|a, b| along(*a).total_cmp(&along(*b)))?;
    let reach = reach.max(distance(rearmost, frontmost) + REPRESENTATION_GUARD_LDU);
    let mut starts = track.axle_hits(vehicle, rearmost_at, seated);
    starts.sort_by_key(|a| a.spot.edge);
    for start in starts {
        let heading = start.tangent[0] * direction[0] + start.tangent[1] * direction[1];
        if heading <= 0.0 {
            continue;
        }
        let Some(lead) = along_path(guideway, chosen, start.spot, frontmost, reach) else {
            continue;
        };
        let mut route = chosen.to_vec();
        let mut walked = vec![false; guideway.edges().len()];
        if !route_along(guideway, &mut route, &mut walked, &lead.path) {
            continue;
        }
        let lead = lead.spot;
        let every_axle = vehicle.axles.iter().enumerate().all(|(index, &axle)| {
            along_path(guideway, &route, start.spot, axle, reach).is_some_and(|found| {
                route_along(guideway, &mut route, &mut walked, &found.path)
                    && (!seated || track.rides(found.spot, vehicle, index))
            })
        });
        if !every_axle {
            continue;
        }
        let chosen = route.as_slice();
        let front_reach = 2.0 * distance(frontmost, vehicle.front);
        let rear_reach = 2.0 * distance(rearmost, vehicle.rear);
        let ahead_of_axle = along(vehicle.front) >= along(frontmost);
        let nose = if ahead_of_axle {
            face_spot(guideway, chosen, lead, vehicle.front, front_reach)
        } else {
            face_spot(
                guideway,
                chosen,
                reversed(guideway, lead),
                vehicle.front,
                front_reach,
            )
        };
        let behind_axle = along(vehicle.rear) <= along(rearmost);
        let tail = if behind_axle {
            face_spot(
                guideway,
                chosen,
                reversed(guideway, start.spot),
                vehicle.rear,
                rear_reach,
            )
        } else {
            face_spot(guideway, chosen, start.spot, vehicle.rear, rear_reach)
        };
        let forward = |path: &[usize]| -> Vec<usize> {
            path.iter()
                .rev()
                .map(|&edge| guideway.reverse(edge))
                .collect()
        };
        let nose_path = if ahead_of_axle {
            nose.path.clone()
        } else {
            forward(&nose.path)
        };
        let tail_path = if behind_axle {
            forward(&tail.path)
        } else {
            tail.path.clone()
        };
        if !route_along(guideway, &mut route, &mut walked, &nose_path)
            || !route_along(guideway, &mut route, &mut walked, &tail_path)
        {
            continue;
        }
        let front = if ahead_of_axle {
            nose.spot
        } else {
            reversed(guideway, nose.spot)
        };
        let back = if behind_axle {
            tail.spot
        } else {
            reversed(guideway, tail.spot)
        };
        let rear = reversed(guideway, back);
        return Some(Riding {
            front,
            rear,
            front_face: vehicle.front,
            rear_face: vehicle.rear,
            front_axle: lead,
            rear_axle: start.spot,
            front_axle_at: frontmost,
            rear_axle_at: rearmost,
            route,
            walked,
        });
    }
    None
}

fn continues(guideway: &dyn Guideway, ahead: &Riding, behind: &Riding) -> bool {
    let back = reversed(guideway, ahead.rear_axle);
    let span = distance(ahead.rear_axle_at, behind.front_axle_at);
    let limit = span + span + REPRESENTATION_GUARD_LDU;
    let Some(found) = along_path(guideway, &ahead.route, back, behind.front_axle_at, limit) else {
        return false;
    };
    let reached = reversed(guideway, found.spot);
    if reached.edge != behind.front_axle.edge || !exactly(reached.offset, behind.front_axle.offset)
    {
        return false;
    }
    let mut route = ahead.route.clone();
    let mut walked = ahead.walked.clone();
    let forward: Vec<usize> = found
        .path
        .iter()
        .rev()
        .map(|&edge| guideway.reverse(edge))
        .collect();
    route_along(guideway, &mut route, &mut walked, &forward)
        && behind
            .walked
            .iter()
            .enumerate()
            .all(|(edge, &own)| !own || !walked[edge] || route[edge] == behind.route[edge])
}

fn end_axle(vehicle: &World<'_>, end: [f64; 2]) -> Option<[f64; 2]> {
    vehicle
        .axles
        .iter()
        .copied()
        .min_by(|a, b| distance(*a, end).total_cmp(&distance(*b, end)))
}

fn joined_bogie(ahead: &World<'_>, behind: &World<'_>) -> bool {
    if ahead.rear_joint.is_none() || behind.front_joint.is_none() || ahead.model != behind.model {
        return false;
    }
    let (Some(rear), Some(front)) = (end_axle(ahead, ahead.rear), end_axle(behind, behind.front))
    else {
        return false;
    };
    let holds = |vehicle: &World<'_>, axle: [f64; 2]| {
        vehicle
            .axles
            .iter()
            .any(|own| exactly(own[0], axle[0]) && exactly(own[1], axle[1]))
    };
    holds(behind, rear) && holds(ahead, front)
}

fn meets(ahead: &World<'_>, behind: &World<'_>) -> bool {
    if joined_bogie(ahead, behind) {
        return true;
    }
    ahead
        .rear_faces
        .iter()
        .any(|rear| behind.front_faces.iter().any(|front| mated(rear, front)))
}

fn turned(guideway: &dyn Guideway, riding: &Riding) -> Riding {
    Riding {
        front: reversed(guideway, riding.rear),
        rear: reversed(guideway, riding.front),
        front_face: riding.rear_face,
        rear_face: riding.front_face,
        front_axle: reversed(guideway, riding.rear_axle),
        rear_axle: reversed(guideway, riding.front_axle),
        front_axle_at: riding.rear_axle_at,
        rear_axle_at: riding.front_axle_at,
        route: riding.route.clone(),
        walked: riding.walked.clone(),
    }
}

fn swapped<'v>(vehicle: World<'v>) -> [World<'v>; 2] {
    let back = World {
        front: vehicle.rear,
        rear: vehicle.front,
        front_faces: vehicle.rear_faces.clone(),
        rear_faces: vehicle.front_faces.clone(),
        front_joint: vehicle.rear_joint,
        rear_joint: vehicle.front_joint,
        ..vehicle.clone()
    };
    [vehicle, back]
}

struct Oriented<'v> {
    riding: Riding,
    vehicle: World<'v>,
    reversed: bool,
}

pub fn riding_trains(
    guideway: &dyn Guideway,
    rails: &[u32],
    edges: &[EdgeRail],
    chosen: &[u32],
    models: &[ModelFrame],
    vehicles: &[AuthoredVehicle],
    bands: &[Option<RailBandSpan>],
) -> RidingReport {
    let wheeled: Vec<AuthoredVehicle> = vehicles
        .iter()
        .map(|vehicle| with_wheel_contacts(vehicle, bands))
        .collect();
    let vehicles = wheeled.as_slice();
    let track = Rails {
        guideway,
        rails,
        heads: edges.iter().map(EdgeRail::heads).collect(),
        unidentified: edges
            .iter()
            .map(|edge| {
                if edge.identified || edge.rise <= 0.0 || edge.rise.is_nan() {
                    return None;
                }
                let plate = f64::from(PLATE_LDU);
                Some(Unidentified {
                    base: [edge.start_plates * plate, edge.end_plates * plate],
                    rise: edge.rise + REPRESENTATION_GUARD_LDU,
                })
            })
            .collect(),
    };
    let placed: Vec<Placed> = models.iter().filter_map(Placed::of).collect();
    if placed.len() != models.len() {
        return RidingReport::default();
    }
    let mut off_rails = Vec::new();
    let mut unidentified = Vec::new();
    let oriented: Vec<Option<[Oriented; 2]>> = vehicles
        .iter()
        .enumerate()
        .map(|(index, vehicle)| {
            let world = world_of(&placed, vehicle)?;
            let Some(riding) = ride_on(&track, chosen, &world, true) else {
                if ride_on(&track, chosen, &world, false).is_some() {
                    off_rails.push(index);
                } else if track.stands_unidentified(&world) {
                    unidentified.push(index);
                }
                return None;
            };
            let back = turned(guideway, &riding);
            let [ahead, behind] = swapped(world);
            Some([
                Oriented {
                    riding,
                    vehicle: ahead,
                    reversed: false,
                },
                Oriented {
                    riding: back,
                    vehicle: behind,
                    reversed: true,
                },
            ])
        })
        .collect();
    let behind_of = |index: usize, way: usize| -> Option<(usize, usize)> {
        let ahead = &oriented[index].as_ref()?[way];
        let mut found = None;
        for (other, candidates) in oriented.iter().enumerate() {
            if other == index {
                continue;
            }
            let Some(candidates) = candidates else {
                continue;
            };
            for (candidate_way, candidate) in candidates.iter().enumerate() {
                if meets(&ahead.vehicle, &candidate.vehicle)
                    && (joined_bogie(&ahead.vehicle, &candidate.vehicle)
                        || continues(guideway, &ahead.riding, &candidate.riding))
                {
                    if found.is_some() {
                        return None;
                    }
                    found = Some((other, candidate_way));
                    break;
                }
            }
        }
        found
    };
    let ahead_of = |index: usize, way: usize| -> Option<(usize, usize)> {
        let behind = &oriented[index].as_ref()?[way];
        let mut found = None;
        for (other, candidates) in oriented.iter().enumerate() {
            if other == index {
                continue;
            }
            let Some(candidates) = candidates else {
                continue;
            };
            for (candidate_way, candidate) in candidates.iter().enumerate() {
                if meets(&candidate.vehicle, &behind.vehicle)
                    && (joined_bogie(&candidate.vehicle, &behind.vehicle)
                        || continues(guideway, &candidate.riding, &behind.riding))
                {
                    if found.is_some() {
                        return None;
                    }
                    found = Some((other, candidate_way));
                    break;
                }
            }
        }
        found
    };
    let mut taken = vec![false; vehicles.len()];
    let mut trains = Vec::new();
    for index in 0..vehicles.len() {
        if taken[index] || oriented[index].is_none() {
            continue;
        }
        let mut head = (index, 0usize);
        for _ in 0..vehicles.len() {
            match ahead_of(head.0, head.1) {
                Some(ahead) if ahead.0 != index => head = ahead,
                _ => break,
            }
        }
        let mut links = Vec::new();
        let mut at = Some(head);
        while let Some((vehicle, way)) = at {
            if taken[vehicle] {
                break;
            }
            taken[vehicle] = true;
            let link = &oriented[vehicle].as_ref().map(|pair| &pair[way]);
            let Some(link) = link else {
                break;
            };
            links.push(Link {
                vehicle,
                reversed: link.reversed,
            });
            at = behind_of(vehicle, way);
        }
        let Some(lead) = links.first() else {
            continue;
        };
        let way = if lead.reversed { 1 } else { 0 };
        if let Some(pair) = &oriented[lead.vehicle] {
            let mut legs: Vec<[u32; 2]> = Vec::new();
            for link in &links {
                let way = usize::from(link.reversed);
                if let Some(member) = &oriented[link.vehicle] {
                    for (edge, &next) in member[way].riding.route.iter().enumerate() {
                        if !member[way]
                            .riding
                            .walked
                            .get(edge)
                            .copied()
                            .unwrap_or(false)
                        {
                            continue;
                        }
                        let leg = [edge as u32, next];
                        if guideway.successors(edge).len() > 1 && !legs.contains(&leg) {
                            legs.push(leg);
                        }
                    }
                }
            }
            trains.push(RidingTrain {
                head: pair[way].riding.front,
                links,
                legs,
            });
        }
    }
    RidingReport {
        trains,
        off_rails,
        unidentified,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guideway::GuideEdge;
    use crate::real::Point;
    use crate::sweep::RailBand;

    const LENGTH: f64 = 2400.0;
    const HEAD: f64 = 24.0;
    const HALF: f64 = 60.0;

    struct Straight {
        edges: Vec<GuideEdge>,
    }

    impl Straight {
        fn new() -> Straight {
            let forward = Element::line(Point::exact(0.0, 0.0), Point::exact(LENGTH, 0.0));
            let backward = Element::line(Point::exact(LENGTH, 0.0), Point::exact(0.0, 0.0));
            Straight {
                edges: [forward, backward]
                    .into_iter()
                    .map(|element| GuideEdge {
                        elements: vec![element],
                        rail: RailBand::level(0.0),
                        owner: 0,
                    })
                    .collect(),
            }
        }
    }

    impl Guideway for Straight {
        fn edges(&self) -> &[GuideEdge] {
            &self.edges
        }

        fn successors(&self, _edge: usize) -> &[u32] {
            &[]
        }

        fn reverse(&self, edge: usize) -> usize {
            edge ^ 1
        }
    }

    fn rails(ldraw_top: f64, underside: f64) -> Vec<EdgeRail> {
        vec![
            EdgeRail {
                identified: true,
                ldraw_top,
                underside,
                start_plates: 0.0,
                end_plates: 0.0,
                rise: 32.0,
            };
            2
        ]
    }

    fn frame() -> ModelFrame {
        ModelFrame {
            x: 0.0,
            z: 0.0,
            y_plates: 0.0,
            rot: 0,
            shift: [0.0, 0.0, 0.0],
        }
    }

    fn car(centre: f64, rail: u32, top: f64) -> AuthoredVehicle {
        AuthoredVehicle {
            model: 0,
            origin: [centre, 0.0],
            yaw: 0.0,
            axles: vec![[40.0, 8.0, 0.0], [-40.0, 8.0, 0.0]],
            front: [HALF, 0.0, 0.0],
            rear: [-HALF, 0.0, 0.0],
            front_coupler: Coupler::default(),
            rear_coupler: Coupler::default(),
            contacts: vec![Contact {
                rail,
                top,
                spread: 0.0,
                axles: vec![top, top],
            }],
            front_joint: None,
            rear_joint: None,
            wheels: Vec::new(),
            wheel_sources: Vec::new(),
        }
    }

    fn with_axles(mut vehicle: AuthoredVehicle, axles: Vec<[f64; 3]>) -> AuthoredVehicle {
        let lowest = axles
            .iter()
            .map(|axle| axle[1])
            .fold(f64::INFINITY, f64::min);
        for contact in &mut vehicle.contacts {
            contact.axles = axles
                .iter()
                .map(|axle| contact.top + axle[1] - lowest)
                .collect();
        }
        vehicle.axles = axles;
        vehicle
    }

    fn run(vehicles: &[AuthoredVehicle], edges: &[EdgeRail], rail: u32) -> RidingReport {
        riding_trains(
            &Straight::new(),
            &[rail, rail],
            edges,
            &[u32::MAX, u32::MAX],
            &[frame()],
            vehicles,
            &[],
        )
    }

    fn linked(report: &RidingReport) -> Vec<Vec<usize>> {
        report
            .trains
            .iter()
            .map(|train| train.links.iter().map(|link| link.vehicle).collect())
            .collect()
    }

    #[test]
    fn articulated_cars_sharing_one_bogie_ride_as_one_train() {
        let mut ahead = car(400.0, 0, HEAD);
        let mut behind = car(400.0 - 2.0 * HALF, 0, HEAD);
        ahead.rear_joint = Some([-HALF, 0.0, 0.0]);
        behind.front_joint = Some([HALF - 20.0, 0.0, 0.0]);
        behind.axles[0] = [HALF + 20.0, 8.0, 0.0];
        let report = run(&[ahead, behind], &rails(-16.0, 8.0), 0);
        let trains = linked(&report);
        assert_eq!(trains.len(), 1);
        assert_eq!(trains[0], vec![0, 1]);
    }

    #[test]
    fn cars_on_different_bogies_stay_apart() {
        let mut ahead = car(400.0, 0, HEAD);
        let mut behind = car(400.0 - 2.0 * HALF, 0, HEAD);
        ahead.rear_joint = Some([-HALF, 0.0, 0.0]);
        behind.front_joint = Some([HALF - 20.0, 0.0, 0.0]);
        let report = run(&[ahead, behind], &rails(-16.0, 8.0), 0);
        assert_eq!(linked(&report).len(), 2);
    }

    #[test]
    fn a_car_two_others_could_join_is_left_uncoupled() {
        let mut ahead = car(400.0, 0, HEAD);
        let mut first = car(400.0 - 2.0 * HALF, 0, HEAD);
        let mut second = car(400.0 - 2.0 * HALF, 0, HEAD);
        ahead.rear_joint = Some([-HALF, 0.0, 0.0]);
        first.front_joint = Some([HALF, 0.0, 0.0]);
        second.front_joint = Some([HALF, 0.0, 0.0]);
        first.axles[0] = [HALF + 20.0, 8.0, 0.0];
        second.axles[0] = [HALF + 20.0, 8.0, 0.0];
        let report = run(&[ahead, first, second], &rails(-16.0, 8.0), 0);
        assert!(linked(&report).iter().all(|train| train.len() == 1));
    }

    #[test]
    fn a_car_rides_the_identified_head_of_its_own_rail_system() {
        let second_head = 24.05;
        let edges = rails(-16.05, 8.0);
        let on_second = run(&[car(400.0, 1, second_head)], &edges, 1);
        assert_eq!(linked(&on_second), vec![vec![0]]);
        let on_first_height = run(&[car(400.0, 1, HEAD)], &edges, 1);
        assert!(on_first_height.trains.is_empty());
        assert_eq!(on_first_height.off_rails, vec![0]);
        let other_profile = run(&[car(400.0, 0, second_head)], &edges, 1);
        assert!(other_profile.trains.is_empty());
    }

    #[test]
    fn an_articulated_body_whose_axles_reach_past_its_joints_still_rides() {
        let mut middle = car(400.0, 0, HEAD);
        middle.front = [HALF - 20.0, 0.0, 0.0];
        middle.rear = [-HALF + 20.0, 0.0, 0.0];
        middle = with_axles(
            middle,
            vec![
                [HALF + 20.0, 8.0, 0.0],
                [HALF - 10.0, 8.0, 0.0],
                [-HALF + 10.0, 8.0, 0.0],
                [-HALF - 20.0, 8.0, 0.0],
            ],
        );
        middle.front_joint = Some(middle.front);
        middle.rear_joint = Some(middle.rear);
        let report = run(&[middle], &rails(-16.0, 8.0), 0);
        assert_eq!(linked(&report), vec![vec![0]]);
    }

    #[test]
    fn three_articulated_bodies_on_shared_trucks_ride_as_one_train() {
        let body = |origin: f64, front: f64, rear: f64, axles: [f64; 4], joints: [bool; 2]| {
            let mut vehicle = car(origin, 0, HEAD);
            vehicle.front = [front, 0.0, 0.0];
            vehicle.rear = [rear, 0.0, 0.0];
            vehicle = with_axles(vehicle, axles.iter().map(|&x| [x, 8.0, 0.0]).collect());
            vehicle.front_joint = joints[0].then_some([front, 0.0, 0.0]);
            vehicle.rear_joint = joints[1].then_some([rear, 0.0, 0.0]);
            vehicle
        };
        let report = run(
            &[
                body(
                    420.0,
                    200.0,
                    -375.0,
                    [-230.0, -170.0, 210.0, 270.0],
                    [true, false],
                ),
                body(
                    960.0,
                    260.0,
                    -260.0,
                    [-330.0, -270.0, 270.0, 330.0],
                    [true, true],
                ),
                body(
                    1500.0,
                    375.0,
                    -200.0,
                    [-270.0, -210.0, 170.0, 230.0],
                    [false, true],
                ),
            ],
            &rails(-16.0, 8.0),
            0,
        );
        let trains = linked(&report);
        assert_eq!(trains.len(), 1);
        assert_eq!(
            trains[0].len(),
            3,
            "{trains:?} off {:?} un {:?}",
            report.off_rails,
            report.unidentified
        );
    }

    #[test]
    fn track_with_no_identified_rail_profile_is_reported_and_never_ridden() {
        let mut edges = rails(-16.0, 8.0);
        for edge in &mut edges {
            edge.identified = false;
        }
        let report = run(&[car(400.0, 0, HEAD)], &edges, 0);
        assert!(report.trains.is_empty());
        assert!(report.off_rails.is_empty());
        assert_eq!(report.unidentified, vec![0]);
        let above = run(&[car(400.0, 0, HEAD + 200.0)], &edges, 0);
        assert!(above.trains.is_empty());
        assert!(above.unidentified.is_empty());
    }

    #[test]
    fn each_axle_rides_when_its_own_contact_meets_the_head() {
        let mut uneven = car(400.0, 0, HEAD);
        uneven.axles = vec![[40.0, 10.0, 0.0], [-40.0, 8.0, 0.0]];
        uneven.contacts[0].axles = vec![HEAD, HEAD];
        let report = run(&[uneven.clone()], &rails(-16.0, 8.0), 0);
        assert_eq!(linked(&report), vec![vec![0]]);
        uneven.contacts[0].axles = vec![HEAD + 2.0, HEAD];
        let lifted = run(&[uneven], &rails(-16.0, 8.0), 0);
        assert!(lifted.trains.is_empty());
        assert_eq!(lifted.off_rails, vec![0]);
    }

    fn q(value: i64) -> ExactRational {
        ExactRational::integer(value)
    }

    fn step(value: i64) -> BandStep {
        BandStep::exact(q(value))
    }

    fn head_span() -> Option<RailBandSpan> {
        Some(RailBandSpan {
            inner: q(47),
            outer: q(53),
        })
    }

    fn wheel(tread: i64) -> Wheel {
        let band = |from: i64, to: i64, radius: i64| WheelBand {
            from: q(from),
            to: q(to),
            radii: [step(radius), step(radius)],
        };
        Wheel {
            centre: q(0),
            bands: vec![
                band(-54, -46, tread),
                band(-46, -42, tread + 2),
                band(-42, 42, 2),
                band(42, 46, tread + 2),
                band(46, 54, tread),
            ],
        }
    }

    fn rounded_wheel() -> Wheel {
        let root = |square: i64| BandStep::root(q(square));
        let band = |from: i64, to: i64, radii: [BandStep; 2]| WheelBand {
            from: q(from),
            to: q(to),
            radii,
        };
        Wheel {
            centre: q(0),
            bands: vec![
                band(-54, -46, [root(50), root(72)]),
                band(-46, -42, [step(10), step(10)]),
                band(-42, 42, [step(2), step(2)]),
                band(42, 46, [step(10), step(10)]),
                band(46, 54, [root(72), root(50)]),
            ],
        }
    }

    #[test]
    fn a_rounded_tread_meets_the_head_at_its_exact_radical_radius() {
        let head = head_span().expect("a known head");
        let contact = contact_radius(&rounded_wheel(), &head).expect("the tread meets the head");
        let exact = RadicalSum::of(&BandStep::root(q(2)))
            .scale(&ExactRational::ratio(47, 8).expect("a positive denominator"));
        assert_eq!(contact.compare(&exact), Ordering::Equal, "{contact:?}");
        assert!(contact.rational().is_none());
        let axle_height = HEAD + exact.to_f64();
        let mut rounded = car(400.0, 0, HEAD);
        rounded.axles = vec![[40.0, axle_height, 0.0], [-40.0, axle_height, 0.0]];
        rounded.contacts[0].spread = 2.0;
        rounded.contacts[0].axles = Vec::new();
        rounded.wheels = vec![rounded_wheel(), rounded_wheel()];
        let ride = |vehicle: AuthoredVehicle| {
            riding_trains(
                &Straight::new(),
                &[0, 0],
                &rails(-16.0, 8.0),
                &[u32::MAX, u32::MAX],
                &[frame()],
                &[vehicle],
                &[head_span()],
            )
        };
        let seated = with_wheel_contacts(&rounded, &[head_span()]);
        assert_eq!(seated.contacts[0].axles.len(), 2, "{seated:?}");
        assert!(!ride(rounded.clone()).off_rails.contains(&0));
        let mut lifted = rounded;
        lifted.contacts[0].top += 0.5;
        assert!(with_wheel_contacts(&lifted, &[head_span()]).contacts[0]
            .axles
            .is_empty());
    }

    #[test]
    fn wheels_of_different_radii_each_meet_the_head_on_their_own_tread() {
        let mut uneven = car(400.0, 0, HEAD);
        uneven.axles = vec![[40.0, HEAD + 10.0, 0.0], [-40.0, HEAD + 8.0, 0.0]];
        uneven.contacts[0].spread = 2.0;
        uneven.contacts[0].axles = vec![HEAD + 2.0, HEAD];
        uneven.wheels = vec![wheel(10), wheel(8)];
        let report = riding_trains(
            &Straight::new(),
            &[0, 0],
            &rails(-16.0, 8.0),
            &[u32::MAX, u32::MAX],
            &[frame()],
            &[uneven],
            &[head_span()],
        );
        assert_eq!(linked(&report), vec![vec![0]], "{report:?}");
    }

    fn scaled_source(tread: i64, scale: i64, at: [f64; 3]) -> WheelSource {
        let steps = 16 / scale;
        let row = |from: i64, to: i64, radius: i64| RollingRow {
            axis: 2,
            at: [0.0, 0.0],
            from: q(from * steps),
            to: q(to * steps),
            radii: [step(radius * steps), step(radius * steps)],
        };
        let scale = scale as f64;
        WheelSource {
            instance: [
                scale, 0.0, 0.0, at[0], 0.0, scale, 0.0, at[1], 0.0, 0.0, scale, at[2],
            ],
            rows: vec![
                row(-54, -46, tread),
                row(-46, -42, tread + 2),
                row(-42, 42, 2),
                row(42, 46, tread + 2),
                row(46, 54, tread),
            ],
            profiles: vec![WheelProfile {
                axis: 2,
                at: [0.0, 0.0],
                centre_halves: 0.0,
            }],
        }
    }

    #[test]
    fn a_scaled_wheelset_rides_on_its_scaled_tread() {
        let centre = 400.0;
        let mut uneven = car(centre, 0, HEAD);
        uneven.axles = vec![[40.0, HEAD + 16.0, 0.0], [-40.0, HEAD + 8.0, 0.0]];
        uneven.contacts[0].spread = 8.0;
        uneven.contacts[0].axles = Vec::new();
        uneven.wheel_sources = vec![
            Some(scaled_source(16, 2, [centre + 40.0, HEAD + 16.0, 0.0])),
            Some(scaled_source(8, 1, [centre - 40.0, HEAD + 8.0, 0.0])),
        ];
        let report = riding_trains(
            &Straight::new(),
            &[0, 0],
            &rails(-16.0, 8.0),
            &[u32::MAX, u32::MAX],
            &[frame()],
            &[uneven],
            &[head_span()],
        );
        assert_eq!(linked(&report), vec![vec![0]], "{report:?}");
    }

    struct Switch {
        edges: Vec<GuideEdge>,
    }

    impl Switch {
        fn new() -> Switch {
            let lines = [
                ([0.0, 0.0], [400.0, 0.0]),
                ([400.0, 0.0], [800.0, 0.0]),
                ([400.0, 0.0], [800.0, 120.0]),
            ];
            Switch {
                edges: lines
                    .iter()
                    .flat_map(|&(a, b)| {
                        [
                            Element::line(Point::exact(a[0], a[1]), Point::exact(b[0], b[1])),
                            Element::line(Point::exact(b[0], b[1]), Point::exact(a[0], a[1])),
                        ]
                    })
                    .map(|element| GuideEdge {
                        elements: vec![element],
                        rail: RailBand::level(0.0),
                        owner: 0,
                    })
                    .collect(),
            }
        }
    }

    impl Guideway for Switch {
        fn edges(&self) -> &[GuideEdge] {
            &self.edges
        }

        fn successors(&self, edge: usize) -> &[u32] {
            match edge {
                0 => &[2, 4],
                3 | 5 => &[1],
                _ => &[],
            }
        }

        fn reverse(&self, edge: usize) -> usize {
            edge ^ 1
        }
    }

    #[test]
    fn a_wheel_profile_off_the_axle_or_shared_by_two_gives_no_wheel() {
        let centre = 400.0;
        let mut uneven = car(centre, 0, HEAD);
        uneven.axles = vec![[40.0, HEAD + 16.0, 0.0], [-40.0, HEAD + 8.0, 0.0]];
        uneven.contacts[0].spread = 8.0;
        uneven.contacts[0].axles = Vec::new();
        let front = scaled_source(16, 2, [centre + 40.0, HEAD + 16.0, 0.0]);
        let rear = scaled_source(8, 1, [centre - 40.0, HEAD + 8.0, 0.0]);
        let mut shifted = front.clone();
        shifted.instance[3] += 1.0;
        let mut doubled = front.clone();
        doubled.profiles.push(doubled.profiles[0]);
        let run_with = |front: WheelSource| {
            let mut vehicle = uneven.clone();
            vehicle.wheel_sources = vec![Some(front), Some(rear.clone())];
            riding_trains(
                &Straight::new(),
                &[0, 0],
                &rails(-16.0, 8.0),
                &[u32::MAX, u32::MAX],
                &[frame()],
                &[vehicle],
                &[head_span()],
            )
        };
        assert_eq!(linked(&run_with(front)), vec![vec![0]]);
        assert_eq!(run_with(shifted).off_rails, vec![0]);
        assert_eq!(run_with(doubled).off_rails, vec![0]);
    }

    struct Loop {
        edges: Vec<GuideEdge>,
    }

    impl Loop {
        fn new() -> Loop {
            let lines = [
                ([0.0, 0.0], [100.0, 0.0]),
                ([100.0, 0.0], [100.0, 300.0]),
                ([100.0, 300.0], [300.0, 300.0]),
                ([300.0, 300.0], [300.0, 0.0]),
                ([100.0, 0.0], [300.0, 0.0]),
                ([300.0, 0.0], [500.0, 0.0]),
            ];
            Loop {
                edges: lines
                    .iter()
                    .flat_map(|&(a, b)| {
                        [
                            Element::line(Point::exact(a[0], a[1]), Point::exact(b[0], b[1])),
                            Element::line(Point::exact(b[0], b[1]), Point::exact(a[0], a[1])),
                        ]
                    })
                    .map(|element| GuideEdge {
                        elements: vec![element],
                        rail: RailBand::level(0.0),
                        owner: 0,
                    })
                    .collect(),
            }
        }
    }

    impl Guideway for Loop {
        fn edges(&self) -> &[GuideEdge] {
            &self.edges
        }

        fn successors(&self, edge: usize) -> &[u32] {
            match edge {
                0 => &[2, 8],
                2 => &[4],
                4 => &[6],
                6 | 8 => &[10],
                11 => &[7, 9],
                7 => &[5],
                5 => &[3],
                3 | 9 => &[1],
                _ => &[],
            }
        }

        fn reverse(&self, edge: usize) -> usize {
            edge ^ 1
        }
    }

    #[test]
    fn the_recorded_switch_leg_is_the_shortest_route_the_axles_took() {
        let mut long = car(250.0, 0, HEAD);
        long.axles = vec![[150.0, 8.0, 0.0], [-200.0, 8.0, 0.0]];
        long.front = [600.0, 0.0, 0.0];
        long.rear = [-600.0, 0.0, 0.0];
        let edges = vec![
            EdgeRail {
                identified: true,
                ldraw_top: -16.0,
                underside: 8.0,
                start_plates: 0.0,
                end_plates: 0.0,
                rise: 32.0,
            };
            12
        ];
        let chosen = [2, u32::MAX, 4, 1, 6, 3, 10, 5, 10, 1, u32::MAX, 7];
        let report = riding_trains(
            &Loop::new(),
            &[0; 12],
            &edges,
            &chosen,
            &[frame()],
            &[long],
            &[],
        );
        assert_eq!(linked(&report), vec![vec![0]], "{report:?}");
        let legs = &report.trains[0].legs;
        assert!(legs.contains(&[0, 8]), "{report:?}");
        assert!(!legs.contains(&[0, 2]), "{report:?}");
    }

    #[test]
    fn a_nose_overhanging_a_switch_takes_the_leg_it_lies_along() {
        let mut nose = car(380.0, 0, HEAD);
        nose.axles = vec![[10.0, 8.0, 0.0], [-40.0, 8.0, 0.0]];
        let reach = 120.0;
        let slope = 120.0 / 400.0;
        nose.front = [reach, 0.0, (reach - 20.0) * slope];
        let edges = vec![
            EdgeRail {
                identified: true,
                ldraw_top: -16.0,
                underside: 8.0,
                start_plates: 0.0,
                end_plates: 0.0,
                rise: 32.0,
            };
            6
        ];
        let report = riding_trains(
            &Switch::new(),
            &[0; 6],
            &edges,
            &[2, u32::MAX, u32::MAX, 1, u32::MAX, 1],
            &[frame()],
            &[nose],
            &[],
        );
        assert_eq!(linked(&report), vec![vec![0]], "{report:?}");
        let train = &report.trains[0];
        assert_eq!(train.head.edge, 4, "{report:?}");
        assert!(train.legs.contains(&[0, 4]), "{report:?}");
    }

    #[test]
    fn a_car_on_a_ramp_rides_when_each_axle_meets_the_rising_head() {
        let rise_plates = 1.0;
        let plate = f64::from(PLATE_LDU);
        let grade = rise_plates * plate / LENGTH;
        let edges = vec![
            EdgeRail {
                identified: true,
                ldraw_top: -16.0,
                underside: 8.0,
                start_plates: 0.0,
                end_plates: rise_plates,
                rise: 32.0,
            },
            EdgeRail {
                identified: true,
                ldraw_top: -16.0,
                underside: 8.0,
                start_plates: rise_plates,
                end_plates: 0.0,
                rise: 32.0,
            },
        ];
        let centre = 400.0;
        let mut pitched = car(centre, 0, HEAD + (centre - 40.0) * grade);
        pitched = with_axles(
            pitched,
            vec![[40.0, 8.0 + 80.0 * grade, 0.0], [-40.0, 8.0, 0.0]],
        );
        let report = run(&[pitched], &edges, 0);
        assert_eq!(linked(&report), vec![vec![0]]);
    }

    struct Curve {
        edges: Vec<GuideEdge>,
    }

    impl Curve {
        fn new(radius: f64) -> Curve {
            let from = Point::exact(radius, 0.0);
            let to = Point::exact(0.0, radius);
            let forward = Element::arc(from, Point::exact(0.0, 1.0), to).expect("a quarter arc");
            let backward = Element::arc(to, Point::exact(1.0, 0.0), from).expect("a quarter arc");
            Curve {
                edges: [forward, backward]
                    .into_iter()
                    .map(|element| GuideEdge {
                        elements: vec![element],
                        rail: RailBand::level(0.0),
                        owner: 0,
                    })
                    .collect(),
            }
        }
    }

    impl Guideway for Curve {
        fn edges(&self) -> &[GuideEdge] {
            &self.edges
        }

        fn successors(&self, _edge: usize) -> &[u32] {
            &[]
        }

        fn reverse(&self, edge: usize) -> usize {
            edge ^ 1
        }
    }

    fn coupler(gender: Gender, along: f64) -> Coupler {
        let shape = SnapShape::new(
            brick_connect::CAP_ROOT,
            false,
            None,
            &[brick_connect::FaceSection {
                code: brick_connect::ROUND,
                size: 8.0,
                length: 0.0,
            }],
        )
        .expect("a round coupler");
        let out = if along > 0.0 { 1.0 } else { -1.0 };
        Coupler {
            instance: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            faces: vec![CouplerFace {
                gender,
                axis: [out, 0.0, 0.0],
                origin: [(along * 16.0) as i32, 0, 0],
                shape,
            }],
        }
    }

    fn curved_car(radius: f64, angle: f64) -> AuthoredVehicle {
        let half_axle = 40.0;
        let chord_radius = (radius * radius - half_axle * half_axle).sqrt();
        let (sin, cos) = (brick_math::trig::sin(angle), brick_math::trig::cos(angle));
        let mut vehicle = car(0.0, 0, HEAD);
        vehicle.origin = [chord_radius * cos, chord_radius * sin];
        vehicle.yaw = angle + core::f64::consts::FRAC_PI_2;
        let (c, s) = (
            brick_math::trig::cos(vehicle.yaw),
            brick_math::trig::sin(vehicle.yaw),
        );
        let instance = [
            c,
            0.0,
            -s,
            vehicle.origin[0],
            0.0,
            1.0,
            0.0,
            0.0,
            s,
            0.0,
            c,
            vehicle.origin[1],
        ];
        vehicle.front_coupler = Coupler {
            instance,
            ..coupler(Gender::Male, HALF)
        };
        vehicle.rear_coupler = Coupler {
            instance,
            ..coupler(Gender::Female, -HALF)
        };
        vehicle
    }

    #[test]
    fn coupled_cars_on_a_straight_ride_as_one_train() {
        let mut ahead = car(400.0, 0, HEAD);
        let mut behind = car(400.0 - 2.0 * HALF, 0, HEAD);
        let place = |x: f64| [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        ahead.rear_coupler = Coupler {
            instance: place(ahead.origin[0]),
            ..coupler(Gender::Female, -HALF)
        };
        behind.front_coupler = Coupler {
            instance: place(behind.origin[0]),
            ..coupler(Gender::Male, HALF)
        };
        let report = run(&[ahead, behind], &rails(-16.0, 8.0), 0);
        assert_eq!(linked(&report), vec![vec![0, 1]], "{report:?}");
    }

    #[test]
    fn coupled_cars_on_a_curve_ride_as_one_train() {
        let radius = 800.0;
        let ahead = curved_car(radius, 0.6);
        let joint = instance_point(&ahead.rear_coupler.instance, [-HALF, 0.0, 0.0]);
        let axle_gap = |yaw: f64| {
            let (c, s) = (brick_math::trig::cos(yaw), brick_math::trig::sin(yaw));
            let at = |back: f64| [joint[0] - back * c, joint[2] - back * s];
            let [fx, fz] = at(HALF - 40.0);
            let [rx, rz] = at(HALF + 40.0);
            (fx * fx + fz * fz) - (rx * rx + rz * rz)
        };
        let (mut low, mut high) = (ahead.yaw - 0.3, ahead.yaw);
        for _ in 0..200 {
            let mid = (low + high) / 2.0;
            if axle_gap(mid) * axle_gap(low) <= 0.0 {
                high = mid;
            } else {
                low = mid;
            }
        }
        let yaw = (low + high) / 2.0;
        let (c, s) = (brick_math::trig::cos(yaw), brick_math::trig::sin(yaw));
        let mut behind = curved_car(radius, 0.6);
        behind.yaw = yaw;
        behind.origin = [joint[0] - HALF * c, joint[2] - HALF * s];
        let instance = [
            c,
            0.0,
            -s,
            behind.origin[0],
            0.0,
            1.0,
            0.0,
            0.0,
            s,
            0.0,
            c,
            behind.origin[1],
        ];
        behind.front_coupler.instance = instance;
        behind.rear_coupler.instance = instance;
        let rear_out = instance_direction(&ahead.rear_coupler.instance, [-1.0, 0.0, 0.0]);
        let toward = [-rear_out[0], -rear_out[2]];
        behind.front_coupler.faces[0].axis = [
            toward[0] * c + toward[1] * s,
            0.0,
            -toward[0] * s + toward[1] * c,
        ];
        let report = riding_trains(
            &Curve::new(radius),
            &[0, 0],
            &rails(-16.0, 8.0),
            &[u32::MAX, u32::MAX],
            &[frame()],
            &[ahead, behind],
            &[],
        );
        assert_eq!(linked(&report), vec![vec![0, 1]], "{report:?}");
    }
}
