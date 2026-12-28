use std::cmp::Ordering;
use std::collections::BTreeMap;

use serde_json::{json, Value};

use crate::rolling::step_json;
use brick_solid::coaxial::{
    mirror_centres, steeper, BandStep, RadicalSum, RollingSurface, MAX_MIRROR_READINGS,
};

const HALVES: i64 = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tread {
    pub from: BandStep,
    pub to: BandStep,
    pub radii: [BandStep; 2],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Flange {
    pub from: BandStep,
    pub to: BandStep,
    pub radius: BandStep,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Wheel {
    pub tread: Tread,
    pub flange: Flange,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WheelsetProfile {
    pub axis: usize,
    pub at: [i32; 2],
    pub centre_halves: i64,
    pub wheels: [Wheel; 2],
}

impl WheelsetProfile {
    pub fn holds(&self, surface: &RollingSurface) -> bool {
        surface.axis == self.axis && surface.at == self.at
    }

    pub fn grooved(&self, surfaces: &[RollingSurface]) -> bool {
        let [below, above] = &self.wheels;
        surfaces.iter().any(|surface| {
            let beyond = surface.to <= below.tread.from || surface.from >= above.tread.to;
            beyond && self.holds(surface) && surface.reaches(&above.flange.radius)
        })
    }

    pub fn to_json(&self) -> Value {
        let wheel = |wheel: &Wheel| {
            json!({
                "tread": {
                    "from": step_json(&wheel.tread.from),
                    "to": step_json(&wheel.tread.to),
                    "radii": wheel.tread.radii.each_ref().map(step_json),
                },
                "flange": {
                    "from": step_json(&wheel.flange.from),
                    "to": step_json(&wheel.flange.to),
                    "radius": step_json(&wheel.flange.radius),
                },
            })
        };
        json!({
            "axis": self.axis,
            "at": self.at,
            "centreHalves": self.centre_halves,
            "wheels": self.wheels.iter().map(wheel).collect::<Vec<_>>(),
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Below,
    Above,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct SideBand {
    inner: BandStep,
    outer: BandStep,
    inner_radius: BandStep,
    outer_radius: BandStep,
}

impl SideBand {
    fn widest_radius(&self) -> BandStep {
        self.inner_radius.clone().max(self.outer_radius.clone())
    }

    fn scaled_radius_at(&self, at: &BandStep) -> RadicalSum {
        RadicalSum::of(&self.inner_radius.mul(&self.outer.sub(at))).add(&RadicalSum::of(
            &self.outer_radius.mul(&at.sub(&self.inner)),
        ))
    }

    fn at_least_at(&self, other: &SideBand, at: &BandStep) -> bool {
        self.scaled_radius_at(at)
            .scale(other.outer.sub(&other.inner).rational())
            .compare(
                &other
                    .scaled_radius_at(at)
                    .scale(self.outer.sub(&self.inner).rational()),
            )
            != Ordering::Less
    }

    fn covers(&self, other: &SideBand) -> bool {
        self != other
            && self.inner <= other.inner
            && other.outer <= self.outer
            && self.at_least_at(other, &other.inner)
            && self.at_least_at(other, &other.outer)
    }

    fn continued_by(&self, next: &SideBand) -> bool {
        next.inner == self.outer
            && next.inner_radius == self.outer_radius
            && RadicalSum::of(&next.outer_radius)
                .sub(&RadicalSum::of(&next.inner_radius))
                .scale(self.outer.sub(&self.inner).rational())
                .compare(
                    &RadicalSum::of(&self.outer_radius)
                        .sub(&RadicalSum::of(&self.inner_radius))
                        .scale(next.outer.sub(&next.inner).rational()),
                )
                == Ordering::Equal
    }
}

#[derive(Clone, PartialEq, Eq)]
struct SideWheel {
    tread: [BandStep; 2],
    tread_radii: [BandStep; 2],
    flange: [BandStep; 2],
    flange_radius: BandStep,
}

fn merged(mut spans: Vec<[BandStep; 2]>) -> Vec<[BandStep; 2]> {
    brick_math::sort(&mut spans);
    let mut runs: Vec<[BandStep; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match runs.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].clone().max(to),
            _ => runs.push([from, to]),
        }
    }
    runs
}

fn tread_of(
    members: &[SideBand],
    flange_end: &BandStep,
    flange_radius: &BandStep,
    axle_radius: &BandStep,
) -> Option<SideBand> {
    let mut outboard: Vec<SideBand> = Vec::new();
    let mut open: Vec<&SideBand> = Vec::new();
    for starting in members.chunk_by(|a, b| a.inner == b.inner) {
        open.retain(|other| other.outer > starting[0].inner);
        open.extend(starting);
        let seen = starting.iter().filter(|band| {
            band.inner >= *flange_end
                && band.widest_radius() < *flange_radius
                && band.inner_radius.clone().min(band.outer_radius.clone()) > *axle_radius
                && !open.iter().any(|other| other.covers(band))
        });
        outboard.extend(seen.cloned());
    }
    brick_math::sort(&mut outboard);
    let mut chains: Vec<SideBand> = Vec::new();
    for band in outboard {
        match chains.last_mut() {
            Some(chain) if chain.continued_by(&band) => {
                chain.outer = band.outer;
                chain.outer_radius = band.outer_radius;
            }
            _ => chains.push(band),
        }
    }
    let width = |chain: &SideBand| chain.outer.sub(&chain.inner);
    let widest = chains.iter().map(width).max()?;
    let tied: Vec<usize> = chains
        .iter()
        .enumerate()
        .filter(|(_, chain)| width(chain) == widest)
        .map(|(index, _)| index)
        .collect();
    let (&first, &last) = (tied.first()?, tied.last()?);
    let contiguous = tied
        .windows(2)
        .all(|pair| pair[1] == pair[0] + 1 && chains[pair[1]].inner <= chains[pair[0]].outer);
    contiguous.then(|| SideBand {
        inner: chains[first].inner.clone(),
        outer: chains[last].outer.clone(),
        inner_radius: chains[first].inner_radius.clone(),
        outer_radius: chains[last].outer_radius.clone(),
    })
}

fn wheel_on_run(
    members: &[SideBand],
    run_start: &BandStep,
    axle_radius: BandStep,
) -> Option<SideWheel> {
    let flange_radius = members.iter().map(SideBand::widest_radius).max()?;
    let crests: Vec<[BandStep; 2]> = members
        .iter()
        .filter(|band| band.widest_radius() == flange_radius)
        .map(|band| {
            [
                if band.inner_radius == flange_radius {
                    band.inner.clone()
                } else {
                    band.outer.clone()
                },
                if band.outer_radius == flange_radius {
                    band.outer.clone()
                } else {
                    band.inner.clone()
                },
            ]
        })
        .collect();
    let flange = merged(crests).into_iter().next()?;
    if *run_start >= flange[0] {
        return None;
    }
    let axle_radius = members
        .iter()
        .filter(|band| band.outer <= flange[0])
        .map(SideBand::widest_radius)
        .fold(axle_radius, BandStep::max);
    let tread = tread_of(members, &flange[1], &flange_radius, &axle_radius)?;
    let flank = [&flange_radius, &tread.inner_radius];
    let along = [&tread.inner_radius, &tread.outer_radius];
    let widths = [tread.inner.sub(&flange[1]), tread.outer.sub(&tread.inner)];
    if !steeper(flank, &widths[0], along, &widths[1]) {
        return None;
    }
    Some(SideWheel {
        tread: [tread.inner, tread.outer],
        tread_radii: [tread.inner_radius, tread.outer_radius],
        flange,
        flange_radius,
    })
}

fn side_wheel(bands: &[RollingSurface], centre: i64, side: Side) -> Option<SideWheel> {
    let mut members: Vec<SideBand> = Vec::new();
    let mut spans: Vec<[BandStep; 2]> = Vec::new();
    let mut axle_radius = BandStep::from(0);
    let halves = BandStep::from(HALVES);
    let centre = BandStep::from(centre);
    let zero = BandStep::from(0);
    for band in bands {
        let from = halves.mul(&band.from);
        let to = halves.mul(&band.to);
        let (inner, outer, radii) = match side {
            Side::Above => (from.sub(&centre), to.sub(&centre), band.radii.clone()),
            Side::Below => (
                centre.sub(&to),
                centre.sub(&from),
                [band.radii[1].clone(), band.radii[0].clone()],
            ),
        };
        if inner >= zero {
            members.push(SideBand {
                inner: inner.clone(),
                outer: outer.clone(),
                inner_radius: radii[0].clone(),
                outer_radius: radii[1].clone(),
            });
            spans.push([inner, outer]);
        } else if outer > zero {
            spans.push([zero.clone(), outer]);
            axle_radius = axle_radius.max(band.radii[0].clone().max(band.radii[1].clone()));
        }
    }
    brick_math::sort(&mut members);
    members.dedup();
    let wheels: Vec<SideWheel> = merged(spans)
        .into_iter()
        .filter_map(|[start, end]| {
            let first = members.partition_point(|band| band.inner < start);
            let past = members.partition_point(|band| band.inner < end);
            let axle = if start == zero {
                axle_radius.clone()
            } else {
                zero.clone()
            };
            wheel_on_run(&members[first..past], &start, axle)
        })
        .collect();
    <[SideWheel; 1]>::try_from(wheels).ok().map(|[wheel]| wheel)
}

fn placed(wheel: SideWheel, centre: i64, side: Side) -> Option<Wheel> {
    let halves = BandStep::from(HALVES);
    let centre = BandStep::from(centre);
    let position = |distance: &BandStep| {
        let placed = match side {
            Side::Above => centre.add(distance),
            Side::Below => centre.sub(distance),
        };
        placed.div(&halves)
    };
    let span = |[inner, outer]: &[BandStep; 2]| -> Option<[BandStep; 2]> {
        let (inner, outer) = (position(inner)?, position(outer)?);
        Some([inner.clone().min(outer.clone()), inner.max(outer)])
    };
    let [tread_from, tread_to] = span(&wheel.tread)?;
    let [flange_from, flange_to] = span(&wheel.flange)?;
    let tread_radii = match side {
        Side::Above => wheel.tread_radii,
        Side::Below => [wheel.tread_radii[1].clone(), wheel.tread_radii[0].clone()],
    };
    Some(Wheel {
        tread: Tread {
            from: tread_from,
            to: tread_to,
            radii: tread_radii,
        },
        flange: Flange {
            from: flange_from,
            to: flange_to,
            radius: wheel.flange_radius,
        },
    })
}

fn about(
    axis: usize,
    at: [i32; 2],
    bands: &[RollingSurface],
    centre: i64,
) -> Option<WheelsetProfile> {
    let below = side_wheel(bands, centre, Side::Below)?;
    let above = side_wheel(bands, centre, Side::Above)?;
    if below != above {
        return None;
    }
    Some(WheelsetProfile {
        axis,
        at,
        centre_halves: centre,
        wheels: [
            placed(below, centre, Side::Below)?,
            placed(above, centre, Side::Above)?,
        ],
    })
}

pub fn wheelsets(surfaces: &[RollingSurface]) -> Vec<WheelsetProfile> {
    let mut lines: BTreeMap<(usize, [i32; 2]), Vec<RollingSurface>> = BTreeMap::new();
    for surface in surfaces.iter().filter(|surface| surface.from < surface.to) {
        lines
            .entry((surface.axis, surface.at))
            .or_default()
            .push(surface.clone());
    }
    let mut readings_left = MAX_MIRROR_READINGS;
    lines
        .into_iter()
        .filter_map(|((axis, at), bands)| {
            let found: Vec<WheelsetProfile> = mirror_centres(&bands, &mut readings_left)
                .into_iter()
                .filter_map(|centre| about(axis, at, &bands, centre))
                .collect();
            <[WheelsetProfile; 1]>::try_from(found)
                .ok()
                .map(|[profile]| profile)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn band(from: i32, to: i32, radii: [i32; 2]) -> RollingSurface {
        RollingSurface::grid(0, [-544, 0], from, to, radii)
    }

    fn mirrored(half: &[RollingSurface]) -> Vec<RollingSurface> {
        half.iter()
            .flat_map(|b| {
                [
                    b.clone(),
                    RollingSurface {
                        axis: b.axis,
                        at: b.at,
                        from: b.to.neg(),
                        to: b.from.neg(),
                        radii: [b.radii[1].clone(), b.radii[0].clone()],
                    },
                ]
            })
            .collect()
    }

    fn wheel(tread: (i32, i32, [i32; 2]), flange: (i32, i32, i32)) -> Wheel {
        Wheel {
            tread: Tread {
                from: tread.0.into(),
                to: tread.1.into(),
                radii: tread.2.map(BandStep::from),
            },
            flange: Flange {
                from: flange.0.into(),
                to: flange.1.into(),
                radius: flange.2.into(),
            },
        }
    }

    #[test]
    fn a_wheelset_is_a_mirrored_pair_on_one_axle_each_with_its_tread_outboard_of_its_flange() {
        let axle = band(-672, 672, [40, 40]);
        let conical = [
            mirrored(&[
                band(744, 832, [336, 328]),
                band(704, 744, [464, 336]),
                band(672, 704, [464, 464]),
            ]),
            vec![axle.clone()],
        ]
        .concat();
        let stepped = [
            mirrored(&[band(704, 784, [336, 336]), band(784, 832, [336, 336])]),
            mirrored(&[band(672, 704, [464, 464])]),
            vec![axle.clone()],
        ]
        .concat();

        assert_eq!(
            wheelsets(&conical),
            vec![WheelsetProfile {
                axis: 0,
                at: [-544, 0],
                centre_halves: 0,
                wheels: [
                    wheel((-832, -744, [328, 336]), (-704, -672, 464)),
                    wheel((744, 832, [336, 328]), (672, 704, 464)),
                ],
            }]
        );
        assert_eq!(
            wheelsets(&stepped)
                .iter()
                .map(|profile| profile.wheels.clone())
                .collect::<Vec<_>>(),
            vec![[
                wheel((-832, -704, [336, 336]), (-704, -672, 464)),
                wheel((704, 832, [336, 336]), (672, 704, 464)),
            ]]
        );
    }

    #[test]
    fn a_hub_under_the_tread_a_stub_or_outer_rim_beyond_it_leave_the_tread_and_an_axle_seen_only_as_stubs_still_joins_the_pair(
    ) {
        let rimmed = [mirrored(&[
            band(360, 672, [60, 60]),
            band(672, 704, [464, 464]),
            band(704, 744, [464, 336]),
            band(744, 832, [336, 336]),
            band(832, 848, [336, 464]),
            band(848, 880, [464, 464]),
        ])]
        .concat();
        assert_eq!(
            wheelsets(&rimmed)
                .iter()
                .map(|profile| profile.wheels.clone())
                .collect::<Vec<_>>(),
            vec![[
                wheel((-832, -744, [336, 336]), (-704, -672, 464)),
                wheel((744, 832, [336, 336]), (672, 704, 464)),
            ]]
        );
        let stubs = [mirrored(&[
            band(360, 672, [60, 60]),
            band(672, 704, [464, 464]),
            band(704, 744, [464, 336]),
            band(744, 832, [336, 336]),
            band(744, 832, [128, 128]),
            band(712, 960, [60, 60]),
        ])]
        .concat();

        assert_eq!(
            wheelsets(&stubs)
                .iter()
                .map(|profile| profile.wheels.clone())
                .collect::<Vec<_>>(),
            vec![[
                wheel((-832, -744, [336, 336]), (-704, -672, 464)),
                wheel((744, 832, [336, 336]), (672, 704, 464)),
            ]]
        );
    }

    #[test]
    fn rollers_wheels_without_an_axle_lopsided_pairs_outboard_flanges_and_a_lone_tyre_are_no_wheelsets(
    ) {
        let axle = band(-672, 672, [40, 40]);
        let rollers = [mirrored(&[band(672, 832, [336, 336])]), vec![axle.clone()]].concat();
        let no_axle = mirrored(&[band(744, 832, [336, 336]), band(672, 744, [464, 464])]);
        let lopsided = [
            vec![
                band(744, 832, [336, 336]),
                band(672, 744, [464, 464]),
                axle.clone(),
            ],
            vec![band(-840, -672, [336, 336])],
        ]
        .concat();
        let outboard_flanges = [
            mirrored(&[band(672, 760, [336, 336]), band(760, 832, [464, 464])]),
            vec![axle.clone()],
        ]
        .concat();
        let lone_tyre = [
            mirrored(&[band(64, 120, [480, 480]), band(120, 200, [400, 400])]),
            vec![band(-64, 64, [400, 400])],
        ]
        .concat();

        assert_eq!(wheelsets(&rollers), Vec::new());
        assert_eq!(wheelsets(&no_axle), Vec::new());
        assert_eq!(wheelsets(&lopsided), Vec::new());
        assert_eq!(wheelsets(&outboard_flanges), Vec::new());
        assert_eq!(wheelsets(&lone_tyre), Vec::new());
    }

    #[test]
    fn a_body_whose_ends_round_off_is_no_wheelset_though_its_rounding_rises_and_falls_like_a_flange_and_tread(
    ) {
        let body = band(-320, 320, [64, 64]);
        let rounded_ends = [
            mirrored(&[
                band(320, 324, [96, 94]),
                band(324, 330, [94, 84]),
                band(330, 333, [84, 70]),
            ]),
            vec![body],
        ]
        .concat();

        assert_eq!(wheelsets(&rounded_ends), Vec::new());
    }

    #[test]
    fn a_ribbed_hose_of_a_thousand_uneven_rings_is_read_without_trying_every_middle() {
        let ribs: Vec<RollingSurface> = (0..1_000)
            .map(|rib| 8 * rib * rib)
            .map(|from| band(from, from + 4, [64, 64]))
            .collect();

        assert_eq!(wheelsets(&ribs), Vec::new());
    }

    #[test]
    fn a_wheelset_whose_axle_is_drawn_as_two_hundred_rings_is_still_read() {
        let rings = (-96..96).map(|ring| band(7 * ring, 7 * (ring + 1), [40, 40]));
        let wheels = mirrored(&[
            band(744, 832, [336, 328]),
            band(704, 744, [464, 336]),
            band(672, 704, [464, 464]),
        ]);
        let ringed: Vec<RollingSurface> = wheels.iter().cloned().chain(rings).collect();
        let plain = [wheels, vec![band(-672, 672, [40, 40])]].concat();

        assert_eq!(wheelsets(&plain).len(), 1);
        assert_eq!(wheelsets(&ringed), wheelsets(&plain));
    }
}
