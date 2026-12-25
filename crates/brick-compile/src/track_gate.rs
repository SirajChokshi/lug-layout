use std::cmp::Ordering;

use crate::vehicle::wheelset_rides;
use crate::wheelset::{wheelsets, Wheel, WheelsetProfile};
use brick_math::exact::ExactRational;
use brick_solid::coaxial::RollingSurface;

const HALVES: i64 = 2;

#[derive(Clone, Copy, Debug)]
struct Ratio {
    numerator: i128,
    denominator: i128,
}

impl Ratio {
    fn whole(value: i128) -> Ratio {
        Ratio {
            numerator: value,
            denominator: 1,
        }
    }

    fn new(numerator: i128, denominator: i128) -> Ratio {
        if denominator < 0 {
            Ratio {
                numerator: -numerator,
                denominator: -denominator,
            }
        } else {
            Ratio {
                numerator,
                denominator,
            }
        }
    }

    fn compare(self, other: Ratio) -> Ordering {
        (self.numerator * other.denominator).cmp(&(other.numerator * self.denominator))
    }

    fn min(self, other: Ratio) -> Ratio {
        if other.compare(self) == Ordering::Less {
            other
        } else {
            self
        }
    }

    fn max(self, other: Ratio) -> Ratio {
        if other.compare(self) == Ordering::Greater {
            other
        } else {
            self
        }
    }
}

struct Band {
    from: i128,
    to: i128,
    radii: [i128; 2],
}

impl Band {
    fn of(surface: &RollingSurface) -> Band {
        Band {
            from: i128::from(surface.from),
            to: i128::from(surface.to),
            radii: surface.radii.map(i128::from),
        }
    }

    fn scaled_radius(&self, at: i128) -> i128 {
        self.radii[0] * (self.to - at) + self.radii[1] * (at - self.from)
    }

    fn length(&self) -> i128 {
        self.to - self.from
    }

    fn rises_above(&self, lo: i128, hi: i128, radius: i128) -> bool {
        let start = self.from.max(lo);
        let end = self.to.min(hi);
        start < end
            && [start, end]
                .iter()
                .any(|&at| self.scaled_radius(at) > radius * self.length())
    }
}

fn runs(bands: &[Band]) -> Vec<[i128; 2]> {
    let mut spans: Vec<[i128; 2]> = bands.iter().map(|band| [band.from, band.to]).collect();
    brick_math::sort(&mut spans);
    let mut merged: Vec<[i128; 2]> = Vec::new();
    for [from, to] in spans {
        match merged.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].max(to),
            _ => merged.push([from, to]),
        }
    }
    merged
}

fn breakpoints(bands: &[Band], lo: i128, hi: i128) -> Vec<i128> {
    let mut points: Vec<i128> = bands
        .iter()
        .flat_map(|band| [band.from, band.to])
        .filter(|&at| lo < at && at < hi)
        .chain([lo, hi])
        .collect();
    brick_math::sort(&mut points);
    points.dedup();
    points
}

fn dips_below(bands: &[Band], lo: i128, hi: i128, radius: i128) -> bool {
    breakpoints(bands, lo, hi).windows(2).any(|pair| {
        let (start, end) = (pair[0], pair[1]);
        let mut low = Ratio::whole(start);
        let mut high = Ratio::whole(end);
        for band in bands
            .iter()
            .filter(|band| band.from <= start && end <= band.to)
        {
            let at_start = band.scaled_radius(start);
            let at_end = band.scaled_radius(end);
            let level = radius * band.length();
            if at_start >= level && at_end >= level {
                return false;
            }
            if at_start < level && at_end < level {
                continue;
            }
            let crossing = Ratio::new(
                start * (at_end - at_start) + (level - at_start) * (end - start),
                at_end - at_start,
            );
            if at_start < level {
                high = high.min(crossing);
            } else {
                low = low.max(crossing);
            }
        }
        low.compare(high) == Ordering::Less
    })
}

fn railway_wheel(centre_halves: i64, wheel: &Wheel, bands: &[Band]) -> bool {
    let tread = wheel.tread;
    let flange = wheel.flange;
    let above = i64::from(tread.from) * HALVES >= centre_halves;
    let radius = i128::from(if above {
        tread.radii[0]
    } else {
        tread.radii[1]
    });
    let (gap_from, gap_to) = if above {
        (i128::from(flange.to), i128::from(tread.from))
    } else {
        (i128::from(tread.to), i128::from(flange.from))
    };
    if gap_from < gap_to && dips_below(bands, gap_from, gap_to, radius) {
        return false;
    }
    let tread_from = i128::from(tread.from);
    let Some(run) = runs(bands)
        .into_iter()
        .find(|run| run[0] <= tread_from && tread_from <= run[1])
    else {
        return false;
    };
    let (outboard_from, outboard_to) = if above {
        (i128::from(tread.to), run[1])
    } else {
        (run[0], tread_from)
    };
    !bands
        .iter()
        .filter(|band| run[0] <= band.from && band.from <= run[1])
        .any(|band| band.rises_above(outboard_from, outboard_to, radius))
}

pub fn is_railway_wheelset(surfaces: &[RollingSurface], set: &WheelsetProfile) -> bool {
    let line: Vec<Band> = surfaces
        .iter()
        .filter(|surface| set.holds(surface) && surface.from < surface.to)
        .map(Band::of)
        .collect();
    set.wheels
        .iter()
        .all(|wheel| railway_wheel(set.centre_halves, wheel, &line))
}

pub fn railway_wheelsets(surfaces: &[RollingSurface]) -> Vec<WheelsetProfile> {
    wheelsets(surfaces)
        .into_iter()
        .filter(|set| is_railway_wheelset(surfaces, set))
        .collect()
}

pub type HeadBand = (ExactRational, ExactRational);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndRefusal {
    NoRailHead,
    CrossesCentreline,
    OneSided,
}

impl EndRefusal {
    pub fn reason(self) -> &'static str {
        match self {
            EndRefusal::NoRailHead => "its end face carries no rail head",
            EndRefusal::CrossesCentreline => "a rail head band crosses the end's centreline",
            EndRefusal::OneSided => "its rail heads lie on one side of the end's centreline",
        }
    }
}

pub fn outward_heads(bands: &[HeadBand]) -> Result<Vec<HeadBand>, EndRefusal> {
    if bands.is_empty() {
        return Err(EndRefusal::NoRailHead);
    }
    let heads: Vec<HeadBand> = bands
        .iter()
        .filter(|(from, _)| from.sign() == Ordering::Greater)
        .cloned()
        .collect();
    let inward = bands
        .iter()
        .filter(|(_, to)| to.sign() == Ordering::Less)
        .count();
    if heads.len() + inward != bands.len() {
        return Err(EndRefusal::CrossesCentreline);
    }
    if heads.is_empty() || inward == 0 {
        return Err(EndRefusal::OneSided);
    }
    Ok(heads)
}

pub struct RailwayRide {
    pub wheelset: usize,
    pub contacts: Vec<Option<ExactRational>>,
}

pub fn railway_rides(surfaces: &[RollingSurface], heads: &[Vec<HeadBand>]) -> Vec<RailwayRide> {
    wheelset_rides(surfaces, heads)
        .into_iter()
        .enumerate()
        .filter(|(_, riding)| is_railway_wheelset(surfaces, &riding.profile))
        .map(|(wheelset, riding)| RailwayRide {
            wheelset,
            contacts: riding.contacts,
        })
        .collect()
}
