use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;

use crate::pose::inverse;
use brick_connect::{FaceSection, AXLE};
use brick_ldraw::flatten::{ExactTriangle, Triangle};
use brick_math::affine::{Affine, Vec3, TRANSLATION_ENTRIES};
use brick_math::exact::{Exact, ExactRational, ExactVec3};
use brick_math::identify::{identifies, sixteenths};
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::vec3::{axis_unit, direction_sign, dot};

pub use crate::band::{steeper, BandStep, RadicalSum};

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

    pub fn reaches(&self, radius: &BandStep) -> bool {
        self.radii.iter().any(|own| own >= radius)
    }
}

pub fn keyed_bands(
    origin: [i32; 3],
    direction: u8,
    sections: &[FaceSection],
) -> Vec<RollingSurface> {
    if !sections.iter().any(|section| section.code == AXLE) {
        return Vec::new();
    }
    let axis = usize::from(direction / 2);
    let [p, q] = across(axis);
    let at = [origin[p], origin[q]];
    let mut root = origin[axis];
    let mut bands = Vec::new();
    for section in sections {
        let Some(length) = grid_of(section.length) else {
            break;
        };
        let tip = root + direction_sign(direction) * length;
        if let (AXLE, Some(size)) = (section.code, grid_of(section.size)) {
            bands.push(RollingSurface::grid(
                axis,
                at,
                root.min(tip),
                root.max(tip),
                [size, size],
            ));
        }
        root = tip;
    }
    bands
}

pub fn keyed_spindle(
    instance: usize,
    surfaces: Rc<Vec<RollingSurface>>,
    keyed: Vec<RollingSurface>,
) -> Option<(Spindle, Rc<Vec<RollingSurface>>)> {
    let Some(found) = spindle(instance, &surfaces) else {
        return Some((spindle(instance, &keyed)?, Rc::new(keyed)));
    };
    let along: Vec<RollingSurface> = keyed
        .into_iter()
        .filter(|band| on_spindle(&found, band))
        .collect();
    if along.is_empty() {
        return Some((found, surfaces));
    }
    let mut bands = Rc::unwrap_or_clone(surfaces);
    bands.extend(along);
    Some((spindle(instance, &bands)?, Rc::new(bands)))
}

pub const MAX_MIRROR_READINGS: usize = 1_000_000;

pub fn mirror_centres(bands: &[RollingSurface], readings_left: &mut usize) -> BTreeSet<i64> {
    let mut spend = |readings: usize| {
        let left = readings_left.checked_sub(readings);
        *readings_left = left.unwrap_or(*readings_left);
        left.is_some()
    };
    let mut centres = BTreeSet::new();
    if !spend(bands.len().saturating_mul(bands.len())) {
        return centres;
    }
    for left in bands {
        for right in bands {
            let mirrored = left.to <= right.from
                && right.to.sub(&right.from) == left.to.sub(&left.from)
                && right.radii == [left.radii[1].clone(), left.radii[0].clone()];
            if mirrored {
                let doubled = left.from.add(&right.to);
                if let Some(halves) = doubled.grid() {
                    centres.insert(i64::from(halves));
                }
            }
        }
    }
    let readings = [bands.len(), deepest_overlap(bands)]
        .into_iter()
        .fold(centres.len(), usize::saturating_mul);
    if !spend(readings) {
        centres.clear();
    }
    centres
}

fn deepest_overlap(bands: &[RollingSurface]) -> usize {
    let mut starts: Vec<&BandStep> = bands.iter().map(|band| &band.from).collect();
    let mut ends: Vec<&BandStep> = bands.iter().map(|band| &band.to).collect();
    brick_math::sort(&mut starts);
    brick_math::sort(&mut ends);
    starts
        .iter()
        .enumerate()
        .map(|(opened, start)| opened + 1 - ends.partition_point(|end| end <= start))
        .max()
        .unwrap_or(0)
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
    (&surface.radii[0]).max(&surface.radii[1])
}

fn round_band(surface: &RollingSurface) -> bool {
    surface
        .radii
        .iter()
        .all(|radius| radius.rational().sign() == Ordering::Greater)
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
        brick_math::sort_by(&mut members, |a, b| {
            (&a.from, a.instance).cmp(&(&b.from, b.instance))
        });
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
        brick_math::sort(&mut merged);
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

struct PrintedVertex {
    float: Vec3,
    exact: ExactVec3,
}

pub struct PrintedVertices {
    levels: HashMap<(usize, u64), Vec<usize>>,
    vertices: Vec<PrintedVertex>,
}

impl PrintedVertices {
    pub fn of(triangles: &[Triangle], exact: &[Option<ExactTriangle>]) -> PrintedVertices {
        let mut levels: HashMap<(usize, u64), Vec<usize>> = HashMap::new();
        let mut vertices = Vec::new();
        let mut seen = HashMap::new();
        for (triangle, printed) in triangles.iter().zip(exact) {
            let Some(printed) = printed else { continue };
            let corners = printed.points().map(|[x, y, z]| [x, y.neg(), z.neg()]);
            for (float, exact) in triangle.points.into_iter().zip(corners) {
                if seen
                    .insert(float.map(|v| (v + 0.0).to_bits()), ())
                    .is_some()
                {
                    continue;
                }
                let index = vertices.len();
                for (axis, along) in float.iter().enumerate() {
                    levels
                        .entry((axis, (along + 0.0).to_bits()))
                        .or_default()
                        .push(index);
                }
                vertices.push(PrintedVertex { float, exact });
            }
        }
        PrintedVertices { levels, vertices }
    }

    pub fn ring(
        &self,
        axis: usize,
        at: [i32; 2],
        along: f64,
        radius: f64,
    ) -> Option<[BandStep; 2]> {
        let level = self.levels.get(&(axis, (along + 0.0).to_bits()))?;
        let plane = across(axis);
        let per = f64::from(SIXTEENTHS_PER_LDU);
        let centre = at.map(|step| f64::from(step) / per);
        let mut radial: Vec<(f64, &PrintedVertex)> = level
            .iter()
            .map(|&index| &self.vertices[index])
            .map(|vertex| {
                let p = [vertex.float[plane[0]], vertex.float[plane[1]]];
                (
                    brick_math::trig::planar_length(p[0] - centre[0], p[1] - centre[1]),
                    vertex,
                )
            })
            .collect();
        radial.sort_by(|a, b| a.0.total_cmp(&b.0));
        let nearest = radial
            .iter()
            .map(|(r, _)| *r)
            .min_by(|a, b| (a - radius).abs().total_cmp(&(b - radius).abs()))?;
        let mut clusters: Vec<f64> = Vec::new();
        for (r, _) in &radial {
            if clusters
                .last()
                .is_none_or(|last| r - last > RING_CLUSTER_LDU)
            {
                clusters.push(*r);
            }
        }
        let home = clusters
            .iter()
            .rposition(|start| *start <= nearest + RING_CLUSTER_LDU)?;
        let low = clusters[home];
        let high = clusters.get(home + 1).copied().unwrap_or(f64::INFINITY);
        let ring: Vec<&PrintedVertex> = radial
            .iter()
            .filter(|(r, _)| *r >= low && *r < high)
            .map(|(_, vertex)| *vertex)
            .collect();
        let end = &ring.first()?.exact[axis];
        if ring
            .iter()
            .any(|vertex| vertex.exact[axis].compare(end) != Ordering::Equal)
        {
            return None;
        }
        let steps = ExactRational::integer(i64::from(SIXTEENTHS_PER_LDU));
        let centre = at.map(|step| ExactRational::from_exact(&Exact::integer(i64::from(step))));
        let mut square: Option<ExactRational> = None;
        for vertex in &ring {
            let offset = [0, 1].map(|k| {
                ExactRational::from_exact(&vertex.exact[plane[k]])
                    .mul(&steps)
                    .sub(&centre[k])
            });
            let squared = offset[0].mul(&offset[0]).add(&offset[1].mul(&offset[1]));
            if square
                .as_ref()
                .is_none_or(|largest| squared.compare(largest) == Ordering::Greater)
            {
                square = Some(squared);
            }
        }
        let exact_radius = BandStep::root(square?).identified();
        let exact_end = BandStep::exact(ExactRational::from_exact(end).mul(&steps)).identified();
        let keep = |read: f64, exact: BandStep| {
            sixteenths(read)
                .and_then(|steps| i32::try_from(steps).ok())
                .map_or(exact, BandStep::from)
        };
        Some([keep(along, exact_end), keep(radius, exact_radius)])
    }
}

const RING_CLUSTER_LDU: f64 = 0.01;

pub fn step_json(step: &BandStep) -> serde_json::Value {
    let text = serde_json::json!({
        "numerator": step.rational().numerator().to_string(),
        "denominator": step.rational().denominator().to_string(),
    });
    match step.grid() {
        Some(grid) => serde_json::json!(grid),
        None if step.is_root() => serde_json::json!({ "root": text }),
        None => text,
    }
}

fn grid_of(value: f64) -> Option<i32> {
    sixteenths(value).and_then(|steps| i32::try_from(steps).ok())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReadBand {
    pub axis: usize,
    pub at: [i32; 2],
    pub lo: f64,
    pub hi: f64,
    pub radii: [i32; 2],
    pub raw_radii: [f64; 2],
}

impl ReadBand {
    fn off_grid_radii(&self) -> [f64; 2] {
        self.raw_radii.map(|radius| {
            if grid_of(radius).is_some() {
                0.0
            } else {
                radius
            }
        })
    }

    fn continues_into(&self, next: &ReadBand) -> bool {
        if self.axis != next.axis
            || self.at != next.at
            || self.hi.to_bits() != next.lo.to_bits()
            || self.radii[1] != next.radii[0]
            || [self, next]
                .iter()
                .any(|band| band.raw_radii.iter().any(|&r| grid_of(r).is_none()))
        {
            return false;
        }
        let both_cylinders = self.radii[0] == self.radii[1] && next.radii[0] == next.radii[1];
        if both_cylinders {
            return true;
        }
        match [self.lo, self.hi, next.hi].map(grid_of) {
            [Some(t0), Some(t1), Some(t2)] => {
                let [r0, r1, r2] = [self.radii[0], self.radii[1], next.radii[1]].map(i64::from);
                let [t0, t1, t2] = [t0, t1, t2].map(i64::from);
                (r1 - r0) * (t2 - t1) == (r2 - r1) * (t1 - t0)
            }
            _ => false,
        }
    }

    pub fn surface(&self, printed: &PrintedVertices) -> Option<RollingSurface> {
        let identified = self.raw_radii.iter().all(|&r| grid_of(r).is_some());
        let cylinder = self.radii[0] == self.radii[1] && identified;
        let exact_ends = grid_of(self.lo).is_some() && grid_of(self.hi).is_some();
        if identified && (cylinder || exact_ends) {
            let from = end_sixteenths(self.lo, cylinder, f64::ceil)?;
            let to = end_sixteenths(self.hi, cylinder, f64::floor)?;
            return (from < to)
                .then(|| RollingSurface::grid(self.axis, self.at, from, to, self.radii));
        }
        let [from, r0] = printed.ring(self.axis, self.at, self.lo, self.raw_radii[0])?;
        let [to, r1] = printed.ring(self.axis, self.at, self.hi, self.raw_radii[1])?;
        (from < to).then_some(RollingSurface {
            axis: self.axis,
            at: self.at,
            from,
            to,
            radii: [r0, r1],
        })
    }
}

fn end_sixteenths(end: f64, cylinder: bool, inward: fn(f64) -> f64) -> Option<i32> {
    grid_of(end).or_else(|| cylinder.then(|| inward(end * f64::from(SIXTEENTHS_PER_LDU)) as i32))
}

pub fn merged_bands(mut bands: Vec<ReadBand>) -> Vec<ReadBand> {
    brick_math::sort_by(&mut bands, |a, b| {
        (a.axis, a.at)
            .cmp(&(b.axis, b.at))
            .then(a.lo.total_cmp(&b.lo))
            .then(a.radii.cmp(&b.radii))
            .then(a.hi.total_cmp(&b.hi))
            .then(a.off_grid_radii()[0].total_cmp(&b.off_grid_radii()[0]))
            .then(a.off_grid_radii()[1].total_cmp(&b.off_grid_radii()[1]))
    });
    bands.dedup_by(|b, a| {
        a.axis == b.axis
            && a.at == b.at
            && a.lo == b.lo
            && a.hi == b.hi
            && a.radii == b.radii
            && a.off_grid_radii() == b.off_grid_radii()
    });
    let mut out: Vec<ReadBand> = Vec::new();
    for band in bands {
        match out.iter_mut().rev().find(|open| open.continues_into(&band)) {
            Some(open) => {
                open.hi = band.hi;
                open.radii[1] = band.radii[1];
                open.raw_radii[1] = band.raw_radii[1];
            }
            None => out.push(band),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_with_rolling_bands_on_two_lines_is_no_spindle() {
        let band = |at: [i32; 2], radius: i32| RollingSurface::grid(0, at, 0, 96, [radius, radius]);
        let main = band([0, 0], 336);

        assert!(spindle(0, &[main.clone(), band([0, 0], 160)]).is_some());
        assert_eq!(
            spindle(0, &[main.clone(), band([400, 0], 80)]),
            spindle(0, std::slice::from_ref(&main))
        );
        assert_eq!(spindle(0, &[main.clone(), band([400, 0], 336)]), None);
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
        let axle = RollingSurface::grid(0, [0, 0], -704, 704, [40, 40]);
        let wheel = RollingSurface::grid(0, [0, 0], 0, 128, [336, 336]);
        let placed = |x: f64| Affine {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        let clusters_at = |x: f64| {
            let (a, w) = (placed(0.0), placed(x));
            let spindles = [
                (
                    spindle(0, std::slice::from_ref(&axle)).unwrap(),
                    &[axle.clone()][..],
                ),
                (
                    spindle(1, std::slice::from_ref(&wheel)).unwrap(),
                    &[wheel.clone()][..],
                ),
            ];
            clusters(&spindles, &[&a, &w]).len()
        };

        assert_eq!(clusters_at(44.0), 1);
        assert_eq!(clusters_at(44.0625), 0);
    }
}
