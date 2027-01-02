use std::collections::HashMap;
use std::rc::Rc;

use serde_json::Value;

use brick_ldraw::ldraw::{self, Line};
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_ldraw::malformed::{non_finite, record, unplaceable, Malformation, MalformedGeometry};
use brick_ldraw::pieces::{PieceMap, PieceNumbering};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenth;

use super::inferred::FacetedCopy;
use super::meta::{parse_metas, Meta};
use super::{
    finished, grid_cell, length, linear_part, malformed_shape, placeable_cells, translation, Issue,
    Traced,
};
use brick_connect::{
    column, joined_pieces, Caps, Connector, Gender, Scaling, Section, SectionShape, Shape, Source,
    Status,
};

const MAX_DEPTH: usize = 64;
const COAXIAL_LDU: f64 = 1e-3;
const OPPOSED_COSINE: f64 = 1e-6;
const CYLINDER_KIND: &str = "cyli";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct HoleEnd {
    pub(super) counterbore_radius: f64,
    counterbore_length: f64,
    pub(super) bore_radius: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PrimitiveTable {
    connectors: HashMap<String, Vec<Connector>>,
    where_open: HashMap<String, Vec<Connector>>,
    hole_ends: HashMap<String, HoleEnd>,
}

fn snap_list(entry: &Value, key: &str, file: &str) -> Result<Option<Vec<Connector>>, String> {
    let Some(snaps) = entry[key].as_array() else {
        return Ok(None);
    };
    let mut connectors = Vec::new();
    for snap in snaps {
        let line = snap
            .as_str()
            .ok_or(format!("{file}: {key} must be strings"))?;
        for parsed in parse_metas(&format!("0 !LDCAD {line}")) {
            match parsed.map_err(|e| format!("{file}: {e:?}"))?.meta {
                Meta::Snap(connector) => connectors.push(Connector {
                    source: Source::Primitive,
                    ..connector
                }),
                _ => return Err(format!("{file}: only snap descriptors are allowed")),
            }
        }
    }
    Ok(Some(connectors))
}

fn number(value: &Value, key: &str, entry: &str) -> Result<f64, String> {
    value[key]
        .as_f64()
        .ok_or(format!("{entry}: {key} must be a number"))
}

impl PrimitiveTable {
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let mut table = PrimitiveTable::default();
        let entries = value["primitives"]
            .as_array()
            .ok_or("primitive table: primitives must be an array")?;
        for entry in entries {
            let file = entry["file"]
                .as_str()
                .ok_or("primitive table: every entry needs a file")?
                .to_string();
            if let Some(connectors) = snap_list(entry, "snaps", &file)? {
                table.connectors.insert(file.clone(), connectors);
            }
            if let Some(connectors) = snap_list(entry, "whereOpen", &file)? {
                table.where_open.insert(file.clone(), connectors);
            }
            let hole = &entry["holeEnd"];
            if hole.is_object() {
                table.hole_ends.insert(
                    file.clone(),
                    HoleEnd {
                        counterbore_radius: number(&hole["counterbore"], "radius", &file)?,
                        counterbore_length: number(&hole["counterbore"], "length", &file)?,
                        bore_radius: number(hole, "boreRadius", &file)?,
                    },
                );
            }
        }
        Ok(table)
    }

    pub(super) fn hole_ends(&self) -> Vec<HoleEnd> {
        let mut ends: Vec<(&String, &HoleEnd)> = self.hole_ends.iter().collect();
        brick_math::sort_by_key(&mut ends, |&(primitive, _)| primitive);
        ends.into_iter().map(|(_, end)| *end).collect()
    }
}

#[derive(Clone, Debug)]
struct PlacedEnd {
    primitive: String,
    end: HoleEnd,
    placement: Affine,
    trail: Vec<u32>,
}

#[derive(Default)]
struct Found {
    connectors: Vec<Traced>,
    where_open: Vec<Traced>,
    ends: Vec<PlacedEnd>,
    cylinders: Vec<Affine>,
    full_cylinders: Vec<Affine>,
    cylinder_facings: Vec<Facing>,
    full_facings: Vec<Facing>,
    outward_cylinders: Vec<Affine>,
    malformed: Vec<MalformedGeometry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Facing {
    Inward,
    Outward,
    Unknown,
}

impl Facing {
    fn inverted(self, invert_next: bool) -> Facing {
        match (self, invert_next) {
            (Facing::Inward, true) => Facing::Outward,
            (Facing::Outward, true) => Facing::Inward,
            (facing, _) => facing,
        }
    }
}

fn open_cells(found: &Found, pieces: &PieceMap) -> Vec<(Option<Malformation>, Connector)> {
    let mut ignored = Vec::new();
    let mut cells = Vec::new();
    for traced in &found.where_open {
        let raw = &traced.connector;
        let raw_finding =
            non_finite(&linear_part(&raw.placement)).then_some(Malformation::NonFinite);
        let connector = Connector {
            pieces: vec![pieces.piece(&traced.trail)],
            ..finished(raw, &mut ignored)
        };
        let offsets = connector
            .grid
            .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets());
        for offset in offsets {
            let cell = grid_cell(&connector, offset);
            let finding = raw_finding
                .or_else(|| unplaceable(&cell.placement.m))
                .or_else(|| malformed_shape(&cell));
            cells.push((finding, cell));
        }
    }
    cells
}

fn cylinder_fraction(path: &str) -> Option<(&str, &str)> {
    let name = path
        .strip_prefix("p/")
        .map(|rest| rest.rsplit('/').next().unwrap_or(rest))?;
    let (numerator, rest) = name.split_once('-')?;
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    let (denominator, kind) = rest.split_at(digits);
    let suffix = kind
        .strip_prefix(CYLINDER_KIND)
        .and_then(|tail| tail.strip_suffix(".dat"))?;
    (!numerator.is_empty()
        && numerator.chars().all(|c| c.is_ascii_digit())
        && !denominator.is_empty()
        && suffix.chars().all(|c| c.is_ascii_digit()))
    .then_some((numerator, denominator))
}

fn placeable(cylinders: &[Affine]) -> Vec<Affine> {
    cylinders
        .iter()
        .filter(|cylinder| unplaceable(&cylinder.m).is_none())
        .copied()
        .collect()
}

fn is_cylinder_primitive(path: &str) -> bool {
    cylinder_fraction(path).is_some()
}

fn is_full_cylinder_primitive(path: &str) -> bool {
    cylinder_fraction(path).is_some_and(|(numerator, denominator)| numerator == denominator)
}

pub struct PrimitiveConnectors<'a, L: Library + ?Sized> {
    library: &'a L,
    table: PrimitiveTable,
    found: HashMap<String, Rc<Found>>,
    numbering: PieceNumbering<'a, L>,
}

fn cylinder_facing<L: Library + ?Sized>(library: &L, path: &str) -> Facing {
    cylinder_facing_at(library, path, 0)
}

fn cylinder_facing_at<L: Library + ?Sized>(library: &L, path: &str, depth: usize) -> Facing {
    let Some(parsed) = library.parsed(path) else {
        return Facing::Unknown;
    };
    if depth > MAX_DEPTH {
        return Facing::Unknown;
    }
    let mut certified = false;
    let mut winding = ldraw::Winding::Ccw;
    let mut invert_next = false;
    let mut found = None;
    for line in &parsed.lines {
        let facing = match line {
            Line::Certify(w) => {
                certified = true;
                winding = *w;
                continue;
            }
            Line::NoCertify => {
                certified = false;
                continue;
            }
            Line::SetWinding(w) => {
                winding = *w;
                continue;
            }
            Line::SetClipping {
                winding: turned, ..
            } => {
                winding = turned.unwrap_or(winding);
                continue;
            }
            Line::InvertNext => {
                invert_next = true;
                continue;
            }
            Line::Edge { .. } => continue,
            Line::Triangle { points, .. } => face_direction(points, winding),
            Line::Quad { points, .. } => face_direction(points, winding),
            Line::Subfile { reference, .. } => {
                let inverted = std::mem::take(&mut invert_next);
                resolve_reference(library, Lod::Standard, reference)
                    .map_or(Facing::Unknown, |child| {
                        cylinder_facing_at(library, &child, depth + 1).inverted(inverted)
                    })
            }
        };
        if !certified || facing == Facing::Unknown || found.is_some_and(|f| f != facing) {
            return Facing::Unknown;
        }
        found = Some(facing);
    }
    found.unwrap_or(Facing::Unknown)
}

fn face_direction(points: &[Vec3], winding: ldraw::Winding) -> Facing {
    let (mut normal, mut centroid) = ([0.0; 3], [0.0; 3]);
    for k in 1..points.len() - 1 {
        let (u, v) = (sub(points[k], points[0]), sub(points[k + 1], points[0]));
        normal[0] += u[1] * v[2] - u[2] * v[1];
        normal[1] += u[2] * v[0] - u[0] * v[2];
        normal[2] += u[0] * v[1] - u[1] * v[0];
    }
    for p in points {
        for k in 0..3 {
            centroid[k] += p[k];
        }
    }
    let radial = normal[0] * centroid[0] + normal[2] * centroid[2];
    let radial = match winding {
        ldraw::Winding::Ccw => radial,
        ldraw::Winding::Cw => -radial,
    };
    if radial > 0.0 {
        Facing::Outward
    } else if radial < 0.0 {
        Facing::Inward
    } else {
        Facing::Unknown
    }
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(v: Vec3) -> Vec3 {
    let size = length(v);
    v.map(|c| c / size)
}

fn inward(end: &PlacedEnd) -> Vec3 {
    unit(column(&end.placement, 1))
}

fn across(placement: &Affine) -> f64 {
    length(column(placement, 0))
}

fn drawn_radius(placement: &Affine, radius: f64) -> Option<f64> {
    let along_x = sixteenth(radius * across(placement))?;
    let along_z = sixteenth(radius * length(column(placement, 2)))?;
    (along_x == along_z).then_some(along_x)
}

fn draws_radius(cylinder: &Affine, radius: f64) -> bool {
    let drawn = across(cylinder);
    (drawn - radius).abs() <= COAXIAL_LDU || sixteenth(drawn) == Some(radius)
}

fn drawn_end(end: &PlacedEnd) -> Option<PlacedEnd> {
    Some(PlacedEnd {
        end: HoleEnd {
            counterbore_radius: drawn_radius(&end.placement, end.end.counterbore_radius)?,
            counterbore_length: end.end.counterbore_length * length(column(&end.placement, 1)),
            bore_radius: drawn_radius(&end.placement, end.end.bore_radius)?,
        },
        ..end.clone()
    })
}

fn through(a: &PlacedEnd, b: &PlacedEnd, bore: Vec<Section>, pieces: &PieceMap) -> Connector {
    let along = inward(a);
    let start = translation(&a.placement);
    let end = translation(&b.placement);
    let middle = [0, 1, 2].map(|k| (start[k] + end[k]) / 2.0);
    let x = unit(column(&a.placement, 0));
    let z = unit(column(&a.placement, 2));
    let placement = Affine::from_ldraw(
        middle,
        [
            x[0], -along[0], -z[0], x[1], -along[1], -z[1], x[2], -along[2], -z[2],
        ],
    );
    let status = if bore.iter().all(|s| s.radius == a.end.bore_radius) {
        Status::Verified
    } else {
        Status::Unverified
    };
    Connector {
        source: Source::Primitive,
        status,
        id: None,
        group: None,
        shape: Shape::Cylinder {
            gender: Gender::Female,
            sections: merged(
                std::iter::once(Section {
                    shape: SectionShape::Round,
                    radius: a.end.counterbore_radius,
                    length: a.end.counterbore_length,
                })
                .chain(bore)
                .chain(std::iter::once(Section {
                    shape: SectionShape::Round,
                    radius: b.end.counterbore_radius,
                    length: b.end.counterbore_length,
                })),
            ),
            caps: Caps::None,
            center: true,
            slide: true,
            scaling: Scaling::Fixed,
        },
        placement,
        grid: None,
        pieces: joined_pieces(&[pieces.piece(&a.trail)], &[pieces.piece(&b.trail)]),
    }
}

fn span(a: &PlacedEnd, b: &PlacedEnd) -> f64 {
    dot(
        sub(translation(&b.placement), translation(&a.placement)),
        inward(a),
    )
}

fn drawn_runs(
    a: &PlacedEnd,
    cylinders: &[Affine],
    radius: f64,
    (from, to): (f64, f64),
) -> Vec<(f64, f64)> {
    let along = inward(a);
    let start = translation(&a.placement);
    let mut pieces: Vec<(f64, f64)> = cylinders
        .iter()
        .filter_map(|m| {
            let axis = column(m, 1);
            let size = length(axis);
            if size == 0.0
                || dot(axis, along).abs() < size * (1.0 - OPPOSED_COSINE)
                || !draws_radius(m, radius)
            {
                return None;
            }
            let offset = sub(translation(m), start);
            let near = dot(offset, along);
            if length(sub(offset, along.map(|c| c * near))) > COAXIAL_LDU {
                return None;
            }
            let far = near + dot(axis, along);
            let (low, high) = (near.min(far).max(from), near.max(far).min(to));
            (high > low).then_some((low, high))
        })
        .collect();
    brick_math::sort_by(&mut pieces, |p, q| p.0.total_cmp(&q.0));
    let mut runs: Vec<(f64, f64)> = Vec::new();
    for (low, high) in pieces {
        match runs.last_mut() {
            Some(run) if low <= run.1 + COAXIAL_LDU => run.1 = run.1.max(high),
            _ => runs.push((low, high)),
        }
    }
    runs
}

fn merged(sections: impl IntoIterator<Item = Section>) -> Vec<Section> {
    let mut out: Vec<Section> = Vec::new();
    for section in sections {
        match out.last_mut() {
            Some(last) if last.shape == section.shape && last.radius == section.radius => {
                last.length += section.length
            }
            _ => out.push(section),
        }
    }
    out
}

#[derive(Clone, Copy)]
struct Run {
    low: f64,
    high: f64,
    radius: f64,
}

fn chained(runs: &[Run], from: f64, forward: bool) -> (Vec<Section>, f64, usize) {
    let mut sections: Vec<Section> = Vec::new();
    let mut reached = from;
    let mut used = vec![false; runs.len()];
    loop {
        let mut next = runs.iter().enumerate().filter(|(k, run)| {
            !used[*k]
                && if forward {
                    (run.low - reached).abs() <= COAXIAL_LDU
                } else {
                    (run.high - reached).abs() <= COAXIAL_LDU
                }
        });
        let (Some((k, run)), None) = (next.next(), next.next()) else {
            break;
        };
        used[k] = true;
        sections.push(Section {
            shape: SectionShape::Round,
            radius: run.radius,
            length: if forward {
                run.high - reached
            } else {
                reached - run.low
            },
        });
        reached = if forward { run.high } else { run.low };
    }
    (
        sections,
        reached,
        used.iter().filter(|&&taken| taken).count(),
    )
}

struct Stop {
    sections: Vec<Section>,
    depth: f64,
}

enum Bore {
    Drawn(Vec<Section>),
    Split { a: Stop, b: Stop },
    Undrawn,
}

#[derive(Clone, Copy)]
struct Walls<'c> {
    cylinders: &'c [Affine],
    full: &'c [Affine],
    outward: &'c [Affine],
}

fn bore(a: &PlacedEnd, b: &PlacedEnd, walls: Walls) -> Bore {
    let span = span(a, b);
    let from = a.end.counterbore_length;
    let to = span - b.end.counterbore_length;
    if !drawn_runs(a, walls.outward, a.end.bore_radius, (from, to)).is_empty() {
        return Bore::Undrawn;
    }
    let bores = drawn_runs(a, walls.cylinders, a.end.bore_radius, (from, to));
    if let [(low, high)] = bores.as_slice() {
        if *low <= from + COAXIAL_LDU && *high >= to - COAXIAL_LDU {
            return Bore::Drawn(vec![Section {
                shape: SectionShape::Round,
                radius: a.end.bore_radius,
                length: span - from - b.end.counterbore_length,
            }]);
        }
    }
    let counterbores = drawn_runs(a, walls.full, a.end.counterbore_radius, (from, to));
    let tagged = |runs: Vec<(f64, f64)>, radius: f64| {
        runs.into_iter()
            .map(move |(low, high)| Run { low, high, radius })
    };
    let mut runs: Vec<Run> = tagged(bores, a.end.bore_radius)
        .chain(tagged(counterbores, a.end.counterbore_radius))
        .collect();
    brick_math::sort_by(&mut runs, |p, q| p.low.total_cmp(&q.low));
    let bored = |sections: &[Section]| sections.iter().any(|s| s.radius == a.end.bore_radius);
    let (mut a_sections, a_reach, a_used) = chained(&runs, from, true);
    if a_reach >= to - COAXIAL_LDU && a_used == runs.len() {
        if let Some(last) = a_sections.last_mut() {
            last.length += to - a_reach;
        }
        for section in &mut a_sections {
            match sixteenth(section.length) {
                Some(length) => section.length = length,
                None => return Bore::Undrawn,
            }
        }
        return if bored(&a_sections) {
            Bore::Drawn(a_sections)
        } else {
            Bore::Undrawn
        };
    }
    let (b_sections, b_reach, b_used) = chained(&runs, to, false);
    if a_used + b_used != runs.len()
        || a_reach >= b_reach - COAXIAL_LDU
        || !bored(&a_sections)
        || !bored(&b_sections)
    {
        return Bore::Undrawn;
    }
    Bore::Split {
        a: Stop {
            sections: a_sections,
            depth: a_reach,
        },
        b: Stop {
            sections: b_sections,
            depth: span - b_reach,
        },
    }
}

enum Pairing {
    Through(usize, usize, Vec<Section>),
    Split {
        a: usize,
        b: usize,
        a_stop: Stop,
        b_stop: Stop,
    },
    Undrawn(usize, usize),
    Unpaired(usize),
}

fn pairings(ends: &[PlacedEnd], walls: Walls) -> Vec<Pairing> {
    let mut used = vec![false; ends.len()];
    let mut out = Vec::new();
    for (i, a) in ends.iter().enumerate() {
        if used[i] {
            continue;
        }
        let along = inward(a);
        let start = translation(&a.placement);
        let partner = ends
            .iter()
            .enumerate()
            .filter(|(j, b)| {
                let offset = sub(translation(&b.placement), start);
                let depth = dot(offset, along);
                let off_axis = length(sub(offset, along.map(|c| c * depth)));
                *j != i
                    && !used[*j]
                    && dot(inward(b), along) <= -1.0 + OPPOSED_COSINE
                    && depth > a.end.counterbore_length + b.end.counterbore_length
                    && off_axis <= COAXIAL_LDU
            })
            .min_by(|(_, p), (_, q)| {
                let d = |e: &PlacedEnd| dot(sub(translation(&e.placement), start), along);
                d(p).total_cmp(&d(q))
            })
            .map(|(j, _)| j);
        let Some(j) = partner else {
            out.push(Pairing::Unpaired(i));
            continue;
        };
        used[i] = true;
        used[j] = true;
        out.push(match bore(a, &ends[j], walls) {
            Bore::Drawn(bore) => Pairing::Through(i, j, bore),
            Bore::Split {
                a: a_stop,
                b: b_stop,
            } => Pairing::Split {
                a: i,
                b: j,
                a_stop,
                b_stop,
            },
            Bore::Undrawn => Pairing::Undrawn(i, j),
        });
    }
    out
}

fn paired(
    ends: &[PlacedEnd],
    walls: Walls,
    pieces: &PieceMap,
    issues: &mut Vec<Issue>,
) -> Vec<Connector> {
    let mut out = Vec::new();
    for pairing in pairings(ends, walls) {
        match pairing {
            Pairing::Through(a, b, bore) => out.push(through(&ends[a], &ends[b], bore, pieces)),
            Pairing::Split { .. } => {}
            Pairing::Undrawn(a, _) => issues.push(Issue::UndrawnHoleInterior {
                primitive: ends[a].primitive.clone(),
                origin: translation(&ends[a].placement),
            }),
            Pairing::Unpaired(a) => issues.push(Issue::UnpairedHoleEnd {
                primitive: ends[a].primitive.clone(),
                origin: translation(&ends[a].placement),
            }),
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum InnerEnd {
    Open,
    Closed { beyond: f64 },
}

#[derive(Clone, Debug)]
pub struct HolePair {
    pub ends: [SplitHole; 2],
    pub split: bool,
}

#[derive(Clone, Debug)]
pub struct SplitHole {
    pub primitive: String,
    pub mouth: Vec3,
    pub inner_end: Vec3,
    pub into_gap: Vec3,
    pub gap: f64,
    pub bore_radius: f64,
    pub counterbore: Section,
    pub far: f64,
    bore: Section,
    sections: Vec<Section>,
    placement: Affine,
    piece: u16,
}

impl SplitHole {
    fn of(end: &PlacedEnd, stop: Stop, gap: f64, pieces: &PieceMap) -> SplitHole {
        let along = inward(end);
        let mouth = translation(&end.placement);
        let x = unit(column(&end.placement, 0));
        let z = unit(column(&end.placement, 2));
        let sections = merged(
            std::iter::once(Section {
                shape: SectionShape::Round,
                radius: end.end.counterbore_radius,
                length: end.end.counterbore_length,
            })
            .chain(stop.sections),
        );
        SplitHole {
            primitive: end.primitive.clone(),
            mouth,
            inner_end: [0, 1, 2].map(|k| mouth[k] + along[k] * stop.depth),
            into_gap: along,
            gap,
            bore_radius: end.end.bore_radius,
            counterbore: Section {
                shape: SectionShape::Round,
                radius: end.end.counterbore_radius,
                length: end.end.counterbore_length,
            },
            far: stop.depth + gap,
            bore: Section {
                shape: SectionShape::Round,
                radius: end.end.bore_radius,
                length: 0.0,
            },
            sections,
            placement: Affine::from_ldraw(
                mouth,
                [
                    x[0], -along[0], -z[0], x[1], -along[1], -z[1], x[2], -along[2], -z[2],
                ],
            ),
            piece: pieces.piece(&end.trail),
        }
    }

    pub fn measured(&self, sections: Vec<Section>, caps: Caps) -> Connector {
        Connector {
            source: Source::Inferred,
            status: Status::Unverified,
            id: None,
            group: None,
            shape: Shape::Cylinder {
                gender: Gender::Female,
                sections: merged(sections),
                caps,
                center: false,
                slide: true,
                scaling: Scaling::Fixed,
            },
            placement: self.placement,
            grid: None,
            pieces: vec![self.piece],
        }
    }

    pub fn measured_through(&self, other: &SplitHole, between: Vec<Section>) -> Connector {
        let along = self.into_gap;
        let drawn_back: Vec<Section> = other.sections.iter().skip(1).rev().copied().collect();
        let total: f64 = between.iter().chain(&drawn_back).map(|s| s.length).sum();
        let span = self.counterbore.length + total + other.counterbore.length;
        let middle = [0, 1, 2].map(|k| self.mouth[k] + along[k] * span / 2.0);
        let mut placement = self.placement;
        placement.m[3] = middle[0];
        placement.m[7] = middle[1];
        placement.m[11] = middle[2];
        let back = Section {
            shape: SectionShape::Round,
            radius: other.counterbore.radius,
            length: other.counterbore.length,
        };
        Connector {
            source: Source::Inferred,
            status: Status::Unverified,
            id: None,
            group: None,
            shape: Shape::Cylinder {
                gender: Gender::Female,
                sections: merged(
                    std::iter::once(self.counterbore)
                        .chain(between)
                        .chain(drawn_back)
                        .chain(std::iter::once(back)),
                ),
                caps: Caps::None,
                center: true,
                slide: true,
                scaling: Scaling::Fixed,
            },
            placement,
            grid: None,
            pieces: joined_pieces(&[self.piece], &[other.piece]),
        }
    }

    pub fn with_inner_end(self, end: InnerEnd) -> Connector {
        let (caps, beyond) = match end {
            InnerEnd::Open => (Caps::None, 0.0),
            InnerEnd::Closed { beyond } => (Caps::One, beyond),
        };
        let mut sections = self.sections;
        match sections.last_mut() {
            Some(last) if last.radius == self.bore.radius => last.length += beyond,
            _ if beyond > 0.0 => sections.push(Section {
                length: beyond,
                ..self.bore
            }),
            _ => {}
        }
        Connector {
            source: Source::Inferred,
            status: Status::Unverified,
            id: None,
            group: None,
            shape: Shape::Cylinder {
                gender: Gender::Female,
                sections,
                caps,
                center: false,
                slide: true,
                scaling: Scaling::Fixed,
            },
            placement: self.placement,
            grid: None,
            pieces: vec![self.piece],
        }
    }
}

impl<'a, L: Library + ?Sized> PrimitiveConnectors<'a, L> {
    pub fn new(library: &'a L, table: PrimitiveTable) -> Self {
        PrimitiveConnectors {
            library,
            table,
            found: HashMap::new(),
            numbering: PieceNumbering::new(library),
        }
    }

    pub(super) fn table(&self) -> &PrimitiveTable {
        &self.table
    }

    pub fn open_primitives(&self) -> Vec<String> {
        let mut primitives: Vec<String> = self.table.where_open.keys().cloned().collect();
        primitives.sort();
        primitives
    }

    pub fn where_open_at(&self, copies: &[FacetedCopy]) -> Vec<Connector> {
        let mut cells = Vec::new();
        for copy in copies {
            let templates = self.table.where_open.get(&copy.primitive);
            let found = Found {
                where_open: templates
                    .into_iter()
                    .flatten()
                    .map(|c| Traced::declared(c.clone()).through(0, &copy.placement))
                    .collect(),
                ..Found::default()
            };
            cells.extend(
                open_cells(&found, &PieceMap::default())
                    .into_iter()
                    .filter(|(finding, _)| finding.is_none())
                    .map(|(_, cell)| Connector {
                        pieces: vec![copy.piece],
                        ..cell
                    }),
            );
        }
        cells
    }

    pub fn connectors(&mut self, path: &str) -> (Vec<Connector>, Vec<Issue>) {
        let found = self.find(path, 0);
        let pieces = self.numbering.map(path);
        let mut malformed = found.malformed.clone();
        let mut kept = |finding: Option<Malformation>| match finding {
            Some(malformation) => {
                record(&mut malformed, path, malformation);
                false
            }
            None => true,
        };
        let mut raw: Vec<Connector> = Vec::with_capacity(found.connectors.len());
        for traced in &found.connectors {
            let (cells, findings) = placeable_cells(&traced.connector);
            for malformation in findings {
                kept(Some(malformation));
            }
            let piece = pieces.piece(&traced.trail);
            raw.extend(cells.into_iter().map(|cell| Connector {
                pieces: vec![piece],
                ..cell
            }));
        }
        let mut issues = Vec::new();
        let ends: Vec<PlacedEnd> = found
            .ends
            .iter()
            .filter(|end| kept(unplaceable(&end.placement.m)))
            .filter_map(|end| {
                let drawn = drawn_end(end);
                if drawn.is_none() {
                    issues.push(Issue::ScaledFixedShape {
                        source: Source::Primitive,
                        id: None,
                        scale: [0, 1, 2].map(|axis| length(column(&end.placement, axis))),
                    });
                }
                drawn
            })
            .collect();
        let cylinders: Vec<Affine> = found
            .cylinders
            .iter()
            .zip(&found.cylinder_facings)
            .filter(|(cylinder, facing)| {
                kept(unplaceable(&cylinder.m)) && **facing != Facing::Outward
            })
            .map(|(cylinder, _)| *cylinder)
            .collect();
        let full: Vec<Affine> = found
            .full_cylinders
            .iter()
            .zip(&found.full_facings)
            .filter(|(cylinder, facing)| {
                unplaceable(&cylinder.m).is_none() && **facing != Facing::Outward
            })
            .map(|(cylinder, _)| *cylinder)
            .collect();
        let outward = placeable(&found.outward_cylinders);
        for (finding, _) in open_cells(&found, &pieces) {
            kept(finding);
        }
        let walls = Walls {
            cylinders: &cylinders,
            full: &full,
            outward: &outward,
        };
        raw.extend(paired(&ends, walls, &pieces, &mut issues));
        let connectors = raw
            .iter()
            .map(|connector| finished(connector, &mut issues))
            .filter(|connector| kept(malformed_shape(connector)))
            .collect();
        issues.extend(malformed.into_iter().map(Issue::from));
        (connectors, issues)
    }

    pub fn unresolved_pairs(&mut self, path: &str) -> Vec<HolePair> {
        let found = self.find(path, 0);
        let pieces = self.numbering.map(path);
        let ends: Vec<PlacedEnd> = found
            .ends
            .iter()
            .filter(|end| unplaceable(&end.placement.m).is_none())
            .filter_map(drawn_end)
            .collect();
        let cylinders: Vec<Affine> = found
            .cylinders
            .iter()
            .zip(&found.cylinder_facings)
            .filter(|(cylinder, facing)| {
                unplaceable(&cylinder.m).is_none() && **facing != Facing::Outward
            })
            .map(|(cylinder, _)| *cylinder)
            .collect();
        let full: Vec<Affine> = found
            .full_cylinders
            .iter()
            .zip(&found.full_facings)
            .filter(|(cylinder, facing)| {
                unplaceable(&cylinder.m).is_none() && **facing != Facing::Outward
            })
            .map(|(cylinder, _)| *cylinder)
            .collect();
        let outward = placeable(&found.outward_cylinders);
        let walls = Walls {
            cylinders: &cylinders,
            full: &full,
            outward: &outward,
        };
        let mouth_only = |end: &PlacedEnd| Stop {
            sections: Vec::new(),
            depth: end.end.counterbore_length,
        };
        pairings(&ends, walls)
            .into_iter()
            .filter_map(|pairing| match pairing {
                Pairing::Split {
                    a,
                    b,
                    a_stop,
                    b_stop,
                } => {
                    let gap = span(&ends[a], &ends[b]) - a_stop.depth - b_stop.depth;
                    Some(HolePair {
                        ends: [
                            SplitHole::of(&ends[a], a_stop, gap, &pieces),
                            SplitHole::of(&ends[b], b_stop, gap, &pieces),
                        ],
                        split: true,
                    })
                }
                Pairing::Undrawn(a, b) => {
                    let (a, b) = (&ends[a], &ends[b]);
                    let gap = span(a, b) - a.end.counterbore_length - b.end.counterbore_length;
                    Some(HolePair {
                        ends: [
                            SplitHole::of(a, mouth_only(a), gap, &pieces),
                            SplitHole::of(b, mouth_only(b), gap, &pieces),
                        ],
                        split: false,
                    })
                }
                _ => None,
            })
            .collect()
    }

    pub fn where_open(&mut self, path: &str) -> Vec<Connector> {
        let found = self.find(path, 0);
        let pieces = self.numbering.map(path);
        open_cells(&found, &pieces)
            .into_iter()
            .filter_map(|(finding, cell)| finding.is_none().then_some(cell))
            .collect()
    }

    fn find(&mut self, path: &str, depth: usize) -> Rc<Found> {
        if let Some(found) = self.found.get(path) {
            return Rc::clone(found);
        }
        let mut out = Found::default();
        if depth <= MAX_DEPTH {
            if let Some(parsed) = self.library.parsed(path) {
                if !parsed.unparsed.is_empty() {
                    record(&mut out.malformed, path, Malformation::Unparsed);
                }
                let mut next_ordinal: u32 = 0;
                let mut certified = false;
                let mut invert_next = false;
                for line in &parsed.lines {
                    match line {
                        Line::Certify(_) => {
                            certified = true;
                            continue;
                        }
                        Line::NoCertify => {
                            certified = false;
                            continue;
                        }
                        Line::InvertNext => {
                            invert_next = true;
                            continue;
                        }
                        _ => {}
                    }
                    let Line::Subfile {
                        matrix, reference, ..
                    } = line
                    else {
                        continue;
                    };
                    let inverted = invert_next;
                    invert_next = false;
                    let matrix = *matrix;
                    let ordinal = next_ordinal;
                    next_ordinal += 1;
                    if non_finite(&matrix.m) {
                        record(&mut out.malformed, path, Malformation::NonFinite);
                        continue;
                    }
                    let Some(child) = resolve_reference(self.library, Lod::Standard, reference)
                    else {
                        continue;
                    };
                    let template =
                        |c: &Connector| Traced::declared(c.clone()).through(ordinal, &matrix);
                    if let Some(templates) = self.table.connectors.get(&child) {
                        out.connectors.extend(templates.iter().map(template));
                        continue;
                    }
                    if let Some(templates) = self.table.where_open.get(&child) {
                        out.where_open.extend(templates.iter().map(template));
                    }
                    if is_cylinder_primitive(&child) {
                        out.cylinders.push(matrix);
                        let facing = if certified && is_full_cylinder_primitive(&child) {
                            cylinder_facing(self.library, &child).inverted(inverted)
                        } else {
                            Facing::Unknown
                        };
                        if is_full_cylinder_primitive(&child) {
                            out.full_cylinders.push(matrix);
                            out.full_facings.push(facing);
                        }
                        out.cylinder_facings.push(facing);
                        if facing == Facing::Outward {
                            out.outward_cylinders.push(matrix);
                        }
                        continue;
                    }
                    if let Some(end) = self.table.hole_ends.get(&child) {
                        out.ends.push(PlacedEnd {
                            primitive: child.clone(),
                            end: *end,
                            placement: matrix,
                            trail: vec![ordinal],
                        });
                        continue;
                    }
                    let inner = self.find(&child, depth + 1);
                    out.connectors
                        .extend(inner.connectors.iter().map(|c| c.through(ordinal, &matrix)));
                    out.where_open
                        .extend(inner.where_open.iter().map(|c| c.through(ordinal, &matrix)));
                    out.ends.extend(inner.ends.iter().map(|e| {
                        PlacedEnd {
                            placement: matrix.then(&e.placement),
                            trail: std::iter::once(ordinal)
                                .chain(e.trail.iter().copied())
                                .collect(),
                            ..e.clone()
                        }
                    }));
                    out.cylinders
                        .extend(inner.cylinders.iter().map(|c| matrix.then(c)));
                    out.full_cylinders
                        .extend(inner.full_cylinders.iter().map(|c| matrix.then(c)));
                    let through = |facing: Facing| {
                        if certified {
                            facing.inverted(inverted)
                        } else {
                            Facing::Unknown
                        }
                    };
                    out.full_facings
                        .extend(inner.full_facings.iter().map(|&facing| through(facing)));
                    for (c, facing) in inner.cylinders.iter().zip(&inner.cylinder_facings) {
                        let facing = through(*facing);
                        out.cylinder_facings.push(facing);
                        if facing == Facing::Outward {
                            out.outward_cylinders.push(matrix.then(c));
                        }
                    }
                    for found in &inner.malformed {
                        record(&mut out.malformed, &found.file, found.malformation);
                    }
                }
            }
        }
        let found = Rc::new(out);
        self.found.insert(path.to_string(), Rc::clone(&found));
        found
    }
}
