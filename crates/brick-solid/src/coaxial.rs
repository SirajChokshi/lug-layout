use crate::pose::{identified_pose, inverse};
use brick_math::affine::{Affine, Vec3, TRANSLATION_ENTRIES};
use brick_math::identify::{identifies, sixteenths};
use brick_math::units::SIXTEENTHS_PER_LDU;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct RollingSurface {
    pub axis: usize,
    pub at: [i32; 2],
    pub from: i32,
    pub to: i32,
    pub radii: [i32; 2],
}

pub fn across(axis: usize) -> [usize; 2] {
    match axis {
        0 => [1, 2],
        1 => [0, 2],
        _ => [0, 1],
    }
}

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
    pub members: Vec<Spindle>,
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

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit_of(axis: usize) -> Vec3 {
    let mut unit = [0.0; 3];
    unit[axis] = 1.0;
    unit
}

pub fn relative(frame: &Affine, other: &Affine) -> Option<Affine> {
    let pose = inverse(frame)?.then(other);
    let columns = [0, 1, 2].map(|axis| pose.rotate(unit_of(axis)));
    let rigid = columns.iter().all(|&c| identifies(dot(c, c) - 1.0))
        && identifies(dot(columns[0], columns[1]))
        && identifies(dot(columns[0], columns[2]))
        && identifies(dot(columns[1], columns[2]));
    rigid.then_some(pose)
}

pub fn aligned(frame: &Affine, member: &Affine, axis: usize, at: [i32; 2]) -> Option<Affine> {
    let pose = relative(frame, member)?;
    let line = map_line(member, frame, axis, at)?;
    let [u0, u1] = across(axis);
    let [v0, v1] = across(line.axis);
    let mut m = [0.0; 12];
    m[line.axis * 4 + axis] = f64::from(line.sign);
    m[v0 * 4 + u0] = 1.0;
    m[v1 * 4 + u1] = 1.0;
    if (Affine { m }.determinant() < 0.0) != (pose.determinant() < 0.0) {
        m[v1 * 4 + u1] = -1.0;
    }
    let mut point = [0.0; 3];
    point[u0] = f64::from(at[0]) / f64::from(SIXTEENTHS_PER_LDU);
    point[u1] = f64::from(at[1]) / f64::from(SIXTEENTHS_PER_LDU);
    let [p, q] = across(line.axis);
    let mut target = [0.0; 3];
    target[line.axis] = f64::from(line.shift) / f64::from(SIXTEENTHS_PER_LDU);
    target[p] = f64::from(line.at[0]) / f64::from(SIXTEENTHS_PER_LDU);
    target[q] = f64::from(line.at[1]) / f64::from(SIXTEENTHS_PER_LDU);
    let turned = Affine { m }.rotate(point);
    for (k, &entry) in TRANSLATION_ENTRIES.iter().enumerate() {
        m[entry] = target[k] - turned[k];
    }
    Some(identified_pose(Affine { m }))
}

pub fn level(matrix: &Affine, axis: usize) -> bool {
    matrix.rotate(unit_of(axis))[1] == 0.0
}

pub struct MappedLine {
    pub axis: usize,
    pub at: [i32; 2],
    sign: i32,
    shift: i32,
}

pub fn map_line(from: &Affine, to: &Affine, axis: usize, at: [i32; 2]) -> Option<MappedLine> {
    let pose = relative(to, from)?;
    let direction = pose.rotate(unit_of(axis));
    let target = (0..3).find(|&k| identifies(direction[k].abs() - 1.0))?;
    if (0..3).any(|k| k != target && !identifies(direction[k])) {
        return None;
    }
    let mut point = [0.0; 3];
    for (k, &a) in across(axis).iter().enumerate() {
        point[a] = f64::from(at[k]) / f64::from(SIXTEENTHS_PER_LDU);
    }
    let image = pose.apply(point);
    let [p, q] = across(target);
    Some(MappedLine {
        axis: target,
        at: [
            i32::try_from(sixteenths(image[p])?).ok()?,
            i32::try_from(sixteenths(image[q])?).ok()?,
        ],
        sign: if direction[target] < 0.0 { -1 } else { 1 },
        shift: i32::try_from(sixteenths(image[target])?).ok()?,
    })
}

impl MappedLine {
    fn along(&self, t: i32) -> Option<i32> {
        self.sign.checked_mul(t)?.checked_add(self.shift)
    }

    pub fn band(&self, surface: &RollingSurface) -> Option<RollingSurface> {
        let (a, b) = (self.along(surface.from)?, self.along(surface.to)?);
        Some(RollingSurface {
            axis: self.axis,
            at: self.at,
            from: a.min(b),
            to: a.max(b),
            radii: if self.sign < 0 {
                [surface.radii[1], surface.radii[0]]
            } else {
                surface.radii
            },
        })
    }

    pub fn halves(&self, centre: i64) -> i64 {
        i64::from(self.sign) * centre + 2 * i64::from(self.shift)
    }
}

struct Member<'b> {
    own: Spindle,
    instance: usize,
    axis: usize,
    at: [i32; 2],
    from: i32,
    to: i32,
    bands: &'b [RollingSurface],
}

fn placed_on<'b>(
    frame: &Affine,
    spindle: &Spindle,
    bands: &'b [RollingSurface],
    matrix: &Affine,
) -> Option<Member<'b>> {
    let line = map_line(matrix, frame, spindle.axis, spindle.at)?;
    let (a, b) = (line.along(spindle.from)?, line.along(spindle.to)?);
    Some(Member {
        own: *spindle,
        instance: spindle.instance,
        axis: line.axis,
        at: line.at,
        from: a.min(b),
        to: a.max(b),
        bands,
    })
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
            own: anchor,
            instance: anchor.instance,
            axis: anchor.axis,
            at: anchor.at,
            from: anchor.from,
            to: anchor.to,
            bands: anchor_bands,
        }];
        for other in seed + 1..spindles.len() {
            if used[other] {
                continue;
            }
            let (spindle, bands) = spindles[other];
            let Some(member) = placed_on(frame, &spindle, bands, matrices[spindle.instance]) else {
                continue;
            };
            if member.axis != anchor.axis || member.at != anchor.at {
                continue;
            }
            used[other] = true;
            members.push(member);
        }
        members.sort_by_key(|member| (member.from, member.instance));
        let mut chain: Vec<Member> = Vec::new();
        let mut reach = i32::MIN;
        for member in members {
            if !chain.is_empty() && member.from > reach {
                close_chain(matrices, std::mem::take(&mut chain), &mut found);
                reach = i32::MIN;
            }
            reach = reach.max(member.to);
            chain.push(member);
        }
        close_chain(matrices, chain, &mut found);
    }
    found
}

fn close_chain(matrices: &[&Affine], chain: Vec<Member>, found: &mut Vec<Cluster>) {
    if chain.len() < 2 {
        return;
    }
    let Some(owner) = chain
        .iter()
        .max_by_key(|member| (member.to - member.from, std::cmp::Reverse(member.instance)))
    else {
        return;
    };
    let owner = owner.instance;
    let mut members = Vec::with_capacity(chain.len());
    let mut bands = Vec::new();
    for member in chain {
        let Some(first) = member.bands.first() else {
            return;
        };
        let Some(line) = map_line(
            matrices[member.instance],
            matrices[owner],
            first.axis,
            first.at,
        ) else {
            return;
        };
        for band in member.bands {
            let Some(mapped) = line.band(band) else {
                return;
            };
            bands.push(mapped);
        }
        members.push(member.own);
    }
    found.push(Cluster {
        frame: owner,
        members,
        bands,
    });
}
