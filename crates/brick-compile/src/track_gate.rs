use std::cmp::Ordering;

use crate::vehicle::wheelset_rides;
use crate::wheelset::{wheelsets, Wheel, WheelsetProfile};
use brick_math::exact::ExactRational;
use brick_solid::coaxial::{BandStep, RadicalSum, RollingSurface};

const HALVES: i64 = 2;

#[derive(Clone, Debug)]
struct Band {
    from: BandStep,
    to: BandStep,
    radii: [BandStep; 2],
}

impl Band {
    fn of(surface: &RollingSurface) -> Band {
        Band {
            from: surface.from.clone(),
            to: surface.to.clone(),
            radii: surface.radii.clone(),
        }
    }

    fn scaled_radius(&self, at: &BandStep) -> RadicalSum {
        RadicalSum::of(&self.radii[0].mul(&self.to.sub(at)))
            .add(&RadicalSum::of(&self.radii[1].mul(&at.sub(&self.from))))
    }

    fn length(&self) -> BandStep {
        self.to.sub(&self.from)
    }

    fn rises_above(&self, lo: &BandStep, hi: &BandStep, radius: &BandStep) -> bool {
        let start = self.from.clone().max(lo.clone());
        let end = self.to.clone().min(hi.clone());
        start < end
            && [start, end].iter().any(|at| {
                self.scaled_radius(at)
                    .compare(&RadicalSum::of(&radius.mul(&self.length())))
                    == Ordering::Greater
            })
    }
}

fn runs(bands: &[Band]) -> Vec<[BandStep; 2]> {
    let mut spans: Vec<[BandStep; 2]> = bands
        .iter()
        .map(|band| [band.from.clone(), band.to.clone()])
        .collect();
    brick_math::sort(&mut spans);
    let mut merged: Vec<[BandStep; 2]> = Vec::new();
    for [from, to] in spans {
        match merged.last_mut() {
            Some(last) if from <= last[1] => last[1] = last[1].clone().max(to),
            _ => merged.push([from, to]),
        }
    }
    merged
}

fn breakpoints(bands: &[Band], lo: &BandStep, hi: &BandStep) -> Vec<BandStep> {
    let mut points: Vec<BandStep> = bands
        .iter()
        .flat_map(|band| [band.from.clone(), band.to.clone()])
        .filter(|at| lo < at && at < hi)
        .chain([lo.clone(), hi.clone()])
        .collect();
    brick_math::sort(&mut points);
    points.dedup();
    points
}

fn dips_below(bands: &[Band], lo: &BandStep, hi: &BandStep, radius: &BandStep) -> bool {
    breakpoints(bands, lo, hi).windows(2).any(|pair| {
        let (start, end) = (&pair[0], &pair[1]);
        let mut low = RadicalSum::of(start);
        let mut high = RadicalSum::of(end);
        for band in bands
            .iter()
            .filter(|band| band.from <= *start && *end <= band.to)
        {
            let at_start = band.scaled_radius(start);
            let at_end = band.scaled_radius(end);
            let level = RadicalSum::of(&radius.mul(&band.length()));
            let (from_level, to_level) = (at_start.compare(&level), at_end.compare(&level));
            if from_level != Ordering::Less && to_level != Ordering::Less {
                return false;
            }
            if from_level == Ordering::Less && to_level == Ordering::Less {
                continue;
            }
            let Some(inverse) = at_end.sub(&at_start).inverse() else {
                continue;
            };
            let crossing = RadicalSum::of(start).add(
                &RadicalSum::of(&end.sub(start))
                    .mul(&level.sub(&at_start))
                    .mul(&inverse),
            );
            if from_level == Ordering::Less {
                if crossing.compare(&high) == Ordering::Less {
                    high = crossing;
                }
            } else if crossing.compare(&low) == Ordering::Greater {
                low = crossing;
            }
        }
        low.compare(&high) == Ordering::Less
    })
}

fn railway_wheel(centre_halves: i64, wheel: &Wheel, bands: &[Band]) -> bool {
    let tread = &wheel.tread;
    let flange = &wheel.flange;
    let above = tread.from.mul(&BandStep::from(HALVES)) >= BandStep::from(centre_halves);
    let radius = if above {
        &tread.radii[0]
    } else {
        &tread.radii[1]
    };
    let (gap_from, gap_to) = if above {
        (&flange.to, &tread.from)
    } else {
        (&tread.to, &flange.from)
    };
    if gap_from < gap_to && dips_below(bands, gap_from, gap_to, radius) {
        return false;
    }
    let tread_from = &tread.from;
    let Some(run) = runs(bands)
        .into_iter()
        .find(|run| run[0] <= *tread_from && *tread_from <= run[1])
    else {
        return false;
    };
    let (outboard_from, outboard_to) = if above {
        (&tread.to, &run[1])
    } else {
        (&run[0], tread_from)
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
    pub contacts: Vec<Option<RadicalSum>>,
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
