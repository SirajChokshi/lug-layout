use crate::rolling::{across, RollingSurface};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenths;
use brick_solid::pose::{identified_pose, inverse};

const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const TRANSLATION_ENTRIES: [usize; 3] = [3, 7, 11];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spindle {
    pub instance: usize,
    pub axis: usize,
    pub at: [i32; 2],
    pub from: i32,
    pub to: i32,
}

pub struct Cluster {
    pub frame: usize,
    pub members: Vec<usize>,
    pub bands: Vec<RollingSurface>,
}

pub fn spindle(instance: usize, surfaces: &[RollingSurface]) -> Option<Spindle> {
    let first = surfaces.first()?;
    let mut found = Spindle {
        instance,
        axis: first.axis,
        at: first.at,
        from: first.from,
        to: first.to,
    };
    for surface in surfaces {
        if surface.axis != found.axis || surface.at != found.at {
            return None;
        }
        found.from = found.from.min(surface.from);
        found.to = found.to.max(surface.to);
    }
    Some(found)
}

pub fn seen_from(frame: &Affine, other: &Affine) -> Option<Affine> {
    let pose = identified_pose(inverse(frame)?.then(other));
    let exact = ROTATION_ENTRIES
        .iter()
        .all(|&entry| matches!(pose.m[entry], -1.0 | 0.0 | 1.0))
        && TRANSLATION_ENTRIES
            .iter()
            .all(|&entry| sixteenths(pose.m[entry]).is_some());
    exact.then_some(pose)
}

struct Lattice {
    target: [usize; 3],
    sign: [i32; 3],
    shift: [i32; 3],
}

fn lattice(relative: &Affine) -> Option<Lattice> {
    let m = &relative.m;
    let mut target = [0; 3];
    let mut sign = [0; 3];
    for column in 0..3 {
        let row = (0..3).find(|&row| m[row * 4 + column] != 0.0)?;
        target[column] = row;
        sign[column] = if m[row * 4 + column] < 0.0 { -1 } else { 1 };
    }
    let mut shift = [0; 3];
    for (row, entry) in TRANSLATION_ENTRIES.into_iter().enumerate() {
        shift[row] = i32::try_from(sixteenths(m[entry])?).ok()?;
    }
    Some(Lattice {
        target,
        sign,
        shift,
    })
}

impl Lattice {
    fn point(&self, local: [i32; 3]) -> [i32; 3] {
        let mut out = self.shift;
        for column in 0..3 {
            out[self.target[column]] += self.sign[column] * local[column];
        }
        out
    }

    fn band(&self, surface: &RollingSurface) -> RollingSurface {
        let mut start = [0; 3];
        for (k, &axis) in across(surface.axis).iter().enumerate() {
            start[axis] = surface.at[k];
        }
        let mut end = start;
        start[surface.axis] = surface.from;
        end[surface.axis] = surface.to;
        let (a, b) = (self.point(start), self.point(end));
        let axis = self.target[surface.axis];
        let flipped = self.sign[surface.axis] < 0;
        RollingSurface {
            axis,
            at: across(axis).map(|k| a[k]),
            from: if flipped { b[axis] } else { a[axis] },
            to: if flipped { a[axis] } else { b[axis] },
            radii: if flipped {
                [surface.radii[1], surface.radii[0]]
            } else {
                surface.radii
            },
        }
    }
}

pub fn level(matrix: &Affine, axis: usize) -> bool {
    let mut unit: Vec3 = [0.0; 3];
    unit[axis] = 1.0;
    matrix.rotate(unit)[1] == 0.0
}

struct Member {
    spindle: Spindle,
    bands: Vec<RollingSurface>,
}

pub fn clusters(spindles: &[(Spindle, &[RollingSurface])], matrices: &[&Affine]) -> Vec<Cluster> {
    let mut used = vec![false; spindles.len()];
    let mut found = Vec::new();
    for seed in 0..spindles.len() {
        if used[seed] {
            continue;
        }
        used[seed] = true;
        let (anchor, anchor_bands) = spindles[seed];
        let frame = matrices[anchor.instance];
        let mut members = vec![Member {
            spindle: anchor,
            bands: anchor_bands.to_vec(),
        }];
        for other in seed + 1..spindles.len() {
            if used[other] {
                continue;
            }
            let (spindle, bands) = spindles[other];
            let Some(lattice) =
                seen_from(frame, matrices[spindle.instance]).and_then(|pose| lattice(&pose))
            else {
                continue;
            };
            let mapped: Vec<RollingSurface> = bands.iter().map(|band| lattice.band(band)).collect();
            let Some(first) = mapped.first() else {
                continue;
            };
            if first.axis != anchor.axis || first.at != anchor.at {
                continue;
            }
            used[other] = true;
            members.push(Member {
                spindle: Spindle {
                    instance: spindle.instance,
                    axis: first.axis,
                    at: first.at,
                    from: mapped.iter().map(|band| band.from).min().unwrap_or(0),
                    to: mapped.iter().map(|band| band.to).max().unwrap_or(0),
                },
                bands: mapped,
            });
        }
        members.sort_by_key(|member| (member.spindle.from, member.spindle.instance));
        let mut chain: Vec<Member> = Vec::new();
        let mut reach = i32::MIN;
        for member in members {
            if !chain.is_empty() && member.spindle.from > reach {
                close_chain(
                    anchor.instance,
                    matrices,
                    std::mem::take(&mut chain),
                    &mut found,
                );
                reach = i32::MIN;
            }
            reach = reach.max(member.spindle.to);
            chain.push(member);
        }
        close_chain(anchor.instance, matrices, chain, &mut found);
    }
    found
}

fn close_chain(frame: usize, matrices: &[&Affine], chain: Vec<Member>, found: &mut Vec<Cluster>) {
    let Some(owner) = chain
        .iter()
        .map(|member| member.spindle)
        .max_by_key(|spindle| {
            (
                spindle.to - spindle.from,
                std::cmp::Reverse(spindle.instance),
            )
        })
    else {
        return;
    };
    if chain.len() < 2 {
        return;
    }
    let Some(rebase) =
        seen_from(matrices[owner.instance], matrices[frame]).and_then(|pose| lattice(&pose))
    else {
        return;
    };
    let mut members = Vec::with_capacity(chain.len());
    let mut bands = Vec::new();
    for member in chain {
        let mapped: Vec<RollingSurface> = member.bands.iter().map(|b| rebase.band(b)).collect();
        members.push(member.spindle.instance);
        bands.extend(mapped);
    }
    found.push(Cluster {
        frame: owner.instance,
        members,
        bands,
    });
}

pub struct MappedLine {
    pub axis: usize,
    pub at: [i32; 2],
    pub sign: i64,
    pub shift: i64,
}

pub fn map_line(from: &Affine, to: &Affine, axis: usize, at: [i32; 2]) -> Option<MappedLine> {
    let lattice = lattice(&seen_from(to, from)?)?;
    let probe = RollingSurface {
        axis,
        at,
        from: 0,
        to: 1,
        radii: [0, 0],
    };
    let mapped = lattice.band(&probe);
    let sign = i64::from(lattice.sign[axis]);
    Some(MappedLine {
        axis: mapped.axis,
        at: mapped.at,
        sign,
        shift: i64::from(lattice.shift[lattice.target[axis]]),
    })
}

impl MappedLine {
    pub fn halves(&self, centre: i64) -> i64 {
        self.sign * centre + 2 * self.shift
    }
}
