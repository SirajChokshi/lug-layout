use std::rc::Rc;

use crate::pose::inverse;
use brick_ldraw::flatten::Triangle;
use brick_math::affine::{Affine, TRANSLATION_ENTRIES};
use brick_math::identify::{identifies, sixteenths};
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::vec3::{axis_unit, dot};

pub use crate::band::{BandStep, RadicalSum};

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct RollingSurface {
    pub axis: usize,
    pub at: [i32; 2],
    pub from: BandStep,
    pub to: BandStep,
    pub radii: [BandStep; 2],
}

impl RollingSurface {
    pub fn grid(axis: usize, at: [i32; 2], from: i32, to: i32, radii: [i32; 2]) -> RollingSurface {
        RollingSurface {
            axis,
            at,
            from: from.into(),
            to: to.into(),
            radii: radii.map(BandStep::from),
        }
    }

    pub fn on_grid(&self) -> bool {
        [&self.from, &self.to, &self.radii[0], &self.radii[1]]
            .iter()
            .all(|step| step.grid().is_some())
    }
}

pub fn across(axis: usize) -> [usize; 2] {
    match axis {
        0 => [1, 2],
        1 => [0, 2],
        _ => [0, 1],
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Spindle {
    pub instance: usize,
    pub axis: usize,
    pub at: [i32; 2],
    pub from: BandStep,
    pub to: BandStep,
}

pub struct Cluster {
    pub frame: usize,
    pub members: Vec<Spindle>,
    pub bands: Vec<RollingSurface>,
}

fn outer_radius(surface: &RollingSurface) -> &BandStep {
    surface.radii[0].max(&surface.radii[1])
}

fn round_band(surface: &RollingSurface) -> bool {
    surface.radii.iter().all(|radius| *radius > BandStep::from(0))
}

pub fn on_spindle(spindle: &Spindle, surface: &RollingSurface) -> bool {
    surface.axis == spindle.axis && surface.at == spindle.at
}

pub fn spindle(instance: usize, surfaces: &[RollingSurface]) -> Option<Spindle> {
    let outer = surfaces
        .iter()
        .filter(|surface| round_band(surface))
        .max_by_key(|surface| outer_radius(surface))?;
    let mut found = Spindle {
        instance,
        axis: outer.axis,
        at: outer.at,
        from: outer.from.clone(),
        to: outer.to.clone(),
    };
    for surface in surfaces {
        if on_spindle(&found, surface) {
            found.from = found.from.min(surface.from.clone());
            found.to = found.to.max(surface.to.clone());
        } else if round_band(surface) && outer_radius(surface) == outer_radius(outer) {
            return None;
        }
    }
    Some(found)
}

fn relative(frame: &Affine, other: &Affine) -> Option<Affine> {
    let pose = inverse(frame)?.then(other);
    let columns = [0, 1, 2].map(|axis| pose.rotate(axis_unit(axis)));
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
    Some(Affine { m })
}

pub struct MappedLine {
    pub axis: usize,
    pub at: [i32; 2],
    sign: i32,
    shift: i32,
}

pub fn map_line(from: &Affine, to: &Affine, axis: usize, at: [i32; 2]) -> Option<MappedLine> {
    let pose = relative(to, from)?;
    let direction = pose.rotate(axis_unit(axis));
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
    fn along(&self, t: &BandStep) -> BandStep {
        t.mul(&BandStep::from(self.sign))
            .add(&BandStep::from(self.shift))
    }

    pub fn band(&self, surface: &RollingSurface) -> Option<RollingSurface> {
        let (a, b) = (self.along(&surface.from), self.along(&surface.to));
        Some(RollingSurface {
            axis: self.axis,
            at: self.at,
            from: a.clone().min(b.clone()),
            to: a.max(b),
            radii: if self.sign < 0 {
                [surface.radii[1].clone(), surface.radii[0].clone()]
            } else {
                surface.radii.clone()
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
    from: BandStep,
    to: BandStep,
    bands: &'b [RollingSurface],
}

fn placed_on<'b>(
    frame: &Affine,
    spindle: &Spindle,
    bands: &'b [RollingSurface],
    matrix: &Affine,
) -> Option<Member<'b>> {
    let line = map_line(matrix, frame, spindle.axis, spindle.at)?;
    let (a, b) = (line.along(&spindle.from), line.along(&spindle.to));
    Some(Member {
        own: spindle.clone(),
        instance: spindle.instance,
        axis: line.axis,
        at: line.at,
        from: a.clone().min(b.clone()),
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
        let (anchor, anchor_bands) = &spindles[seed];
        let frame = matrices[anchor.instance];
        let mut members = vec![Member {
            own: anchor.clone(),
            instance: anchor.instance,
            axis: anchor.axis,
            at: anchor.at,
            from: anchor.from.clone(),
            to: anchor.to.clone(),
            bands: anchor_bands,
        }];
        for other in seed + 1..spindles.len() {
            if used[other] {
                continue;
            }
            let (spindle, bands) = &spindles[other];
            let Some(member) = placed_on(frame, spindle, bands, matrices[spindle.instance]) else {
                continue;
            };
            if member.axis != anchor.axis || member.at != anchor.at {
                continue;
            }
            used[other] = true;
            members.push(member);
        }
        members.sort_by(|a, b| (&a.from, a.instance).cmp(&(&b.from, b.instance)));
        let mut chain: Vec<Member> = Vec::new();
        let mut reach: Option<BandStep> = None;
        for member in members {
            if reach.as_ref().is_some_and(|reach| member.from > *reach) {
                close_chain(matrices, std::mem::take(&mut chain), &mut found);
                reach = None;
            }
            reach = Some(match reach {
                Some(reach) => reach.max(member.to.clone()),
                None => member.to.clone(),
            });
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
    let Some(owner) = chain.iter().max_by(|a, b| {
        a.to.sub(&a.from)
            .cmp(&b.to.sub(&b.from))
            .then(b.instance.cmp(&a.instance))
    }) else {
        return;
    };
    let owner = owner.instance;
    let mut members = Vec::with_capacity(chain.len());
    let mut bands = Vec::new();
    for member in chain {
        let Some(line) = map_line(
            matrices[member.instance],
            matrices[owner],
            member.own.axis,
            member.own.at,
        ) else {
            return;
        };
        for band in member
            .bands
            .iter()
            .filter(|band| on_spindle(&member.own, band))
        {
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

#[derive(Clone)]
pub struct Assembly {
    pub members: Vec<Spindle>,
    pub owner: usize,
}

impl Assembly {
    pub fn holds(&self, part: usize) -> bool {
        self.members.iter().any(|spindle| spindle.instance == part)
    }

    pub fn holder(&self, members: &[usize], contact: impl Fn(usize, usize) -> bool) -> usize {
        let touches = |part: usize| {
            members
                .iter()
                .filter(|&&other| !self.holds(other) && contact(part, other))
                .count()
        };
        self.members
            .iter()
            .map(|spindle| spindle.instance)
            .filter(|part| members.binary_search(part).is_ok())
            .max_by_key(|&part| (touches(part), part == self.owner))
            .unwrap_or(self.owner)
    }
}

pub fn joined_assemblies(
    groups: Vec<Vec<usize>>,
    assemblies: &[Option<Assembly>],
) -> Vec<Vec<usize>> {
    let mut joined: Vec<Vec<usize>> = Vec::new();
    for group in groups {
        let owners: Vec<usize> = group
            .iter()
            .filter_map(|&i| assemblies[i].as_ref().map(|a| a.owner))
            .collect();
        let mut merged = group;
        joined.retain_mut(|other| {
            let shares = other.iter().any(|&i| {
                assemblies[i]
                    .as_ref()
                    .is_some_and(|a| owners.contains(&a.owner))
            });
            if shares {
                merged.append(other);
            }
            !shares
        });
        merged.sort_unstable();
        joined.push(merged);
    }
    joined
}

#[derive(Clone)]
pub struct Piece {
    pub path: String,
    pub matrix: Affine,
    pub triangles: Vec<Triangle>,
}

pub fn assembled_pieces<E>(
    matrices: &[&Affine],
    assembly: &Assembly,
    mut pieces_of: impl FnMut(usize) -> Result<Rc<Vec<Piece>>, E>,
) -> Result<Vec<Piece>, E> {
    let frame = matrices[assembly.owner];
    let mut pieces = Vec::new();
    for &Spindle {
        instance, axis, at, ..
    } in &assembly.members
    {
        let Some(into_frame) =
            aligned(frame, matrices[instance], axis, at).map(|r| r.ldraw_to_y_up())
        else {
            continue;
        };
        for piece in pieces_of(instance)?.iter() {
            pieces.push(Piece {
                path: piece.path.clone(),
                matrix: into_frame.then(&piece.matrix),
                triangles: piece
                    .triangles
                    .iter()
                    .map(|triangle| Triangle {
                        points: triangle.points.map(|p| into_frame.apply(p)),
                        ..*triangle
                    })
                    .collect(),
            });
        }
    }
    Ok(pieces)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_with_rolling_bands_on_two_lines_is_no_spindle() {
        let band = |at: [i32; 2], radius: i32| RollingSurface {
            axis: 0,
            at,
            from: 0,
            to: 96,
            radii: [radius, radius],
        };
        let main = band([0, 0], 336);

        assert!(spindle(0, &[main, band([0, 0], 160)]).is_some());
        assert_eq!(spindle(0, &[main, band([400, 0], 80)]), spindle(0, &[main]));
        assert_eq!(spindle(0, &[main, band([400, 0], 336)]), None);
        assert_eq!(
            spindle(
                0,
                &[
                    main,
                    RollingSurface {
                        axis: 1,
                        ..band([0, 0], 336)
                    }
                ]
            ),
            None
        );
    }

    #[test]
    fn bands_a_sixteenth_apart_along_one_line_form_no_cluster() {
        let axle = RollingSurface {
            axis: 0,
            at: [0, 0],
            from: -704,
            to: 704,
            radii: [40, 40],
        };
        let wheel = RollingSurface {
            axis: 0,
            at: [0, 0],
            from: 0,
            to: 128,
            radii: [336, 336],
        };
        let placed = |x: f64| Affine {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        let clusters_at = |x: f64| {
            let (a, w) = (placed(0.0), placed(x));
            let spindles = [
                (spindle(0, &[axle]).unwrap(), &[axle][..]),
                (spindle(1, &[wheel]).unwrap(), &[wheel][..]),
            ];
            clusters(&spindles, &[&a, &w]).len()
        };

        assert_eq!(clusters_at(44.0), 1);
        assert_eq!(clusters_at(44.0625), 0);
    }
}
