use brick_math::zeta16::{normalize_heading, rotate, subtract, COEFFICIENTS};

use crate::wide::WidePose;

const RAMP_HIGH_END: usize = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LaidAt {
    pub placement: WidePose,
    pub y_plates: i32,
    pub rise: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exchange<'a> {
    pub laid_ends: &'a [WidePose],
    pub fresh_ends: &'a [WidePose],
}

fn end_plates(at: &LaidAt, end: usize) -> i64 {
    i64::from(at.y_plates)
        + if end == RAMP_HIGH_END {
            i64::from(at.rise)
        } else {
            0
        }
}

fn coinciding(local: &WidePose, end: &WidePose) -> WidePose {
    let heading = normalize_heading(end.heading - local.heading);
    WidePose {
        position: subtract(&end.position, &rotate(&local.position, heading)),
        heading,
    }
}

fn same(a: &WidePose, b: &WidePose) -> bool {
    a.position == b.position && normalize_heading(a.heading) == normalize_heading(b.heading)
}

impl Exchange<'_> {
    pub fn swap(&self, laid: &LaidAt) -> Option<LaidAt> {
        let anchor = self.fresh_ends.first()?;
        if self.laid_ends.len() != self.fresh_ends.len() {
            return None;
        }
        let old: Vec<WidePose> = self
            .laid_ends
            .iter()
            .map(|end| laid.placement.then(end))
            .collect();
        let mut matched = Vec::with_capacity(old.len());
        old.iter().find_map(|target| {
            let placement = coinciding(anchor, target);
            matched.clear();
            for local in self.fresh_ends {
                let at = placement.then(local);
                let found =
                    (0..old.len()).find(|&end| !matched.contains(&end) && same(&old[end], &at))?;
                matched.push(found);
            }
            self.raised(laid, placement, &matched)
        })
    }

    pub fn mirrored(&self, laid: &LaidAt) -> Option<LaidAt> {
        let old: Vec<WidePose> = self
            .laid_ends
            .iter()
            .map(|end| laid.placement.then(end))
            .collect();
        let mut best: Option<(usize, WidePose)> = None;
        for (local, end) in self.laid_ends.iter().zip(&old) {
            let heading = normalize_heading(end.heading + local.heading);
            let reflected: [i128; COEFFICIENTS] = std::array::from_fn(|power| {
                if power == 0 {
                    local.position[0]
                } else {
                    -local.position[COEFFICIENTS - power]
                }
            });
            let placement = WidePose {
                position: subtract(&end.position, &rotate(&reflected, heading)),
                heading,
            };
            let placed: Vec<WidePose> = self
                .fresh_ends
                .iter()
                .map(|other| placement.then(other))
                .collect();
            let kept = old
                .iter()
                .filter(|at| placed.iter().any(|other| same(other, at)))
                .count();
            if best.as_ref().is_none_or(|(most, _)| kept > *most) {
                best = Some((kept, placement));
            }
        }
        best.map(|(_, placement)| LaidAt {
            placement,
            y_plates: laid.y_plates,
            rise: laid.rise,
        })
    }

    fn raised(&self, laid: &LaidAt, placement: WidePose, matched: &[usize]) -> Option<LaidAt> {
        let low = end_plates(laid, *matched.first()?);
        let rise = matched
            .get(RAMP_HIGH_END)
            .map_or(0, |&end| end_plates(laid, end) - low);
        let fits = matched
            .iter()
            .skip(RAMP_HIGH_END + 1)
            .all(|&end| end_plates(laid, end) == low);
        if !fits {
            return None;
        }
        Some(LaidAt {
            placement,
            y_plates: i32::try_from(low).ok()?,
            rise: i32::try_from(rise).ok()?,
        })
    }
}
