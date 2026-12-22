use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};

use brick_solid::coaxial::RollingSurface;

const HALVES: i64 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tread {
    pub from: i32,
    pub to: i32,
    pub radii: [i32; 2],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flange {
    pub from: i32,
    pub to: i32,
    pub radius: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wheel {
    pub tread: Tread,
    pub flange: Flange,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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

    pub fn to_json(&self) -> Value {
        let wheel = |wheel: &Wheel| {
            json!({
                "tread": {
                    "from": wheel.tread.from,
                    "to": wheel.tread.to,
                    "radii": wheel.tread.radii,
                },
                "flange": {
                    "from": wheel.flange.from,
                    "to": wheel.flange.to,
                    "radius": wheel.flange.radius,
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

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SideBand {
    inner: i64,
    outer: i64,
    inner_radius: i32,
    outer_radius: i32,
}

impl SideBand {
    fn widest_radius(&self) -> i32 {
        self.inner_radius.max(self.outer_radius)
    }

    fn scaled_radius_at(&self, at: i64) -> i128 {
        i128::from(self.inner_radius) * i128::from(self.outer - at)
            + i128::from(self.outer_radius) * i128::from(at - self.inner)
    }

    fn at_least_at(&self, other: &SideBand, at: i64) -> bool {
        self.scaled_radius_at(at) * i128::from(other.outer - other.inner)
            >= other.scaled_radius_at(at) * i128::from(self.outer - self.inner)
    }

    fn covers(&self, other: &SideBand) -> bool {
        self != other
            && self.inner <= other.inner
            && other.outer <= self.outer
            && self.at_least_at(other, other.inner)
            && self.at_least_at(other, other.outer)
    }

    fn continued_by(&self, next: &SideBand) -> bool {
        next.inner == self.outer
            && next.inner_radius == self.outer_radius
            && i64::from(next.outer_radius - next.inner_radius) * (self.outer - self.inner)
                == i64::from(self.outer_radius - self.inner_radius) * (next.outer - next.inner)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct SideWheel {
    tread: [i64; 2],
    tread_radii: [i32; 2],
    flange: [i64; 2],
    flange_radius: i32,
}

fn mirror_centres(bands: &[RollingSurface]) -> BTreeSet<i64> {
    let mut centres = BTreeSet::new();
    for left in bands {
        for right in bands {
            let mirrored = left.to <= right.from
                && right.to - right.from == left.to - left.from
                && right.radii == [left.radii[1], left.radii[0]];
            if mirrored {
                centres.insert(i64::from(left.from) + i64::from(right.to));
            }
        }
    }
    centres
}

fn merged(mut spans: Vec<[i64; 2]>) -> Vec<[i64; 2]> {
    spans.sort_unstable();
    let mut runs: Vec<[i64; 2]> = Vec::with_capacity(spans.len());
    for [from, to] in spans {
        match runs.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].max(to),
            _ => runs.push([from, to]),
        }
    }
    runs
}

fn tread_of(
    members: &[SideBand],
    flange_end: i64,
    flange_radius: i32,
    axle_radius: i32,
) -> Option<SideBand> {
    let mut outboard: Vec<SideBand> = members
        .iter()
        .filter(|band| {
            band.inner >= flange_end
                && band.widest_radius() < flange_radius
                && band.inner_radius.min(band.outer_radius) > axle_radius
                && !members.iter().any(|other| other.covers(band))
        })
        .copied()
        .collect();
    outboard.sort_unstable();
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
    let width = |chain: &SideBand| chain.outer - chain.inner;
    let widest = chains.iter().map(width).max()?;
    match chains
        .iter()
        .filter(|chain| width(chain) == widest)
        .collect::<Vec<_>>()[..]
    {
        [tread] => Some(*tread),
        _ => None,
    }
}

fn wheel_on_run(members: &[SideBand], run_start: i64, axle_radius: i32) -> Option<SideWheel> {
    let flange_radius = members.iter().map(SideBand::widest_radius).max()?;
    let mut crests: Vec<[i64; 2]> = members
        .iter()
        .filter_map(|band| {
            let inner = if band.inner_radius == flange_radius {
                band.inner
            } else if band.outer_radius == flange_radius {
                band.outer
            } else {
                return None;
            };
            let outer = if band.outer_radius == flange_radius {
                band.outer
            } else {
                band.inner
            };
            Some([inner, outer])
        })
        .collect();
    crests.sort_unstable();
    let flange = merged(crests).into_iter().next()?;
    if run_start >= flange[0] {
        return None;
    }
    let axle_radius = members
        .iter()
        .filter(|band| band.outer <= flange[0])
        .map(SideBand::widest_radius)
        .fold(axle_radius, i32::max);
    let tread = tread_of(members, flange[1], flange_radius, axle_radius)?;
    Some(SideWheel {
        tread: [tread.inner, tread.outer],
        tread_radii: [tread.inner_radius, tread.outer_radius],
        flange,
        flange_radius,
    })
}

fn side_wheel(bands: &[RollingSurface], centre: i64, side: Side) -> Option<SideWheel> {
    let mut members: Vec<SideBand> = Vec::new();
    let mut spans: Vec<[i64; 2]> = Vec::new();
    let mut axle_radius = 0;
    for band in bands {
        let from = HALVES * i64::from(band.from);
        let to = HALVES * i64::from(band.to);
        let (inner, outer, radii) = match side {
            Side::Above => (from - centre, to - centre, band.radii),
            Side::Below => (centre - to, centre - from, [band.radii[1], band.radii[0]]),
        };
        if inner >= 0 {
            members.push(SideBand {
                inner,
                outer,
                inner_radius: radii[0],
                outer_radius: radii[1],
            });
            spans.push([inner, outer]);
        } else if outer > 0 {
            spans.push([0, outer]);
            axle_radius = axle_radius.max(band.radii[0].max(band.radii[1]));
        }
    }
    members.sort_unstable();
    members.dedup();
    let wheels: Vec<SideWheel> = merged(spans)
        .into_iter()
        .filter_map(|[start, end]| {
            let on_run: Vec<SideBand> = members
                .iter()
                .filter(|band| start <= band.inner && band.outer <= end)
                .copied()
                .collect();
            wheel_on_run(&on_run, start, if start == 0 { axle_radius } else { 0 })
        })
        .collect();
    match wheels[..] {
        [wheel] => Some(wheel),
        _ => None,
    }
}

fn placed(wheel: SideWheel, centre: i64, side: Side) -> Option<Wheel> {
    let position = |distance: i64| {
        let halves = match side {
            Side::Above => centre + distance,
            Side::Below => centre - distance,
        };
        (halves % HALVES == 0)
            .then(|| i32::try_from(halves / HALVES).ok())
            .flatten()
    };
    let span = |[inner, outer]: [i64; 2]| -> Option<[i32; 2]> {
        let (inner, outer) = (position(inner)?, position(outer)?);
        Some([inner.min(outer), inner.max(outer)])
    };
    let [tread_from, tread_to] = span(wheel.tread)?;
    let [flange_from, flange_to] = span(wheel.flange)?;
    let tread_radii = match side {
        Side::Above => wheel.tread_radii,
        Side::Below => [wheel.tread_radii[1], wheel.tread_radii[0]],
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
            .push(*surface);
    }
    lines
        .into_iter()
        .filter_map(|((axis, at), bands)| {
            let found: Vec<WheelsetProfile> = mirror_centres(&bands)
                .into_iter()
                .filter_map(|centre| about(axis, at, &bands, centre))
                .collect();
            match found[..] {
                [profile] => Some(profile),
                _ => None,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn band(from: i32, to: i32, radii: [i32; 2]) -> RollingSurface {
        RollingSurface {
            axis: 0,
            at: [-544, 0],
            from,
            to,
            radii,
        }
    }

    fn mirrored(half: &[RollingSurface]) -> Vec<RollingSurface> {
        half.iter()
            .flat_map(|b| [*b, band(-b.to, -b.from, [b.radii[1], b.radii[0]])])
            .collect()
    }

    fn wheel(tread: (i32, i32, [i32; 2]), flange: (i32, i32, i32)) -> Wheel {
        Wheel {
            tread: Tread {
                from: tread.0,
                to: tread.1,
                radii: tread.2,
            },
            flange: Flange {
                from: flange.0,
                to: flange.1,
                radius: flange.2,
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
            vec![axle],
        ]
        .concat();
        let stepped = [
            mirrored(&[band(704, 784, [336, 336]), band(784, 832, [336, 336])]),
            mirrored(&[band(672, 704, [464, 464])]),
            vec![axle],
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
                .map(|profile| profile.wheels)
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
                .map(|profile| profile.wheels)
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
                .map(|profile| profile.wheels)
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
        let rollers = [mirrored(&[band(672, 832, [336, 336])]), vec![axle]].concat();
        let no_axle = mirrored(&[band(744, 832, [336, 336]), band(672, 744, [464, 464])]);
        let lopsided = [
            vec![band(744, 832, [336, 336]), band(672, 744, [464, 464]), axle],
            vec![band(-840, -672, [336, 336])],
        ]
        .concat();
        let outboard_flanges = [
            mirrored(&[band(672, 760, [336, 336]), band(760, 832, [464, 464])]),
            vec![axle],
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
}
