#![doc = include_str!("../README.md")]

mod axle;
pub mod bands;
pub mod bore;
mod covered;
mod depth_bands;
pub mod ends;
mod faceted;
mod geometry_copy;
pub mod grouped_balls;
mod inferred;
mod meta;
mod primitive;
mod profile;
mod records;
pub mod seats;
mod shadow;
mod solid;
pub mod spheres;
mod stretched;
pub mod technic;

use std::collections::{HashMap, HashSet};

use brick_connect::{
    column, direction_code, joined_pieces, mating_faces, separate_receptors, Bounding, Connector,
    Gender, Grid, MatingFace, Scaling, Shape, Source, Status, CAP_FAR, NO_PIECE,
};
use brick_ldraw::library::Library;
use brick_ldraw::malformed::{non_finite, unplaceable, Malformation, MalformedGeometry};
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::{identifies, sixteenths};
pub use covered::CoveredFloor;
pub use geometry_copy::{canonical, faces_path, GeometryCopy};
pub use inferred::{
    DrawnReceptor, DrawnWall, EntranceClosure, FacetedCopy, Inference, InferredFeatures, Openness,
    SectionVocabulary, Uninferred,
};
pub use meta::{parse_metas, Meta, MetaError, ParsedMeta};
pub use primitive::{PrimitiveConnectors, PrimitiveTable};
pub use records::{
    is_connectivity, published_faces, record_json, source_code, status_code, PartRecords,
    PublishedFace, TierRecord, CONNECTIVITY_LICENSE,
};
pub use shadow::{patch_path, verified_patch_paths, IncludeRefusal, ShadowPatches, ShadowSnaps};
pub use technic::TechnicPrimitives;

use stretched::Stretched;

const UNIT_SCALE_TOLERANCE: f64 = 1e-3;
const ROTATION_DUST: f64 = 1e-9;

pub(crate) fn grid_cell(connector: &Connector, offset: Vec3) -> Connector {
    let at = connector.placement.apply(offset);
    let mut m = connector.placement.m;
    m[3] = at[0] + 0.0;
    m[7] = at[1] + 0.0;
    m[11] = at[2] + 0.0;
    Connector {
        placement: Affine { m },
        grid: None,
        ..connector.clone()
    }
}

pub(crate) fn placeable_cells(connector: &Connector) -> (Vec<Connector>, Vec<Malformation>) {
    let Some(grid) = connector.grid else {
        return match unplaceable(&connector.placement.m) {
            Some(malformation) => (Vec::new(), vec![malformation]),
            None => (vec![connector.clone()], Vec::new()),
        };
    };
    let mut kept = Vec::new();
    let mut findings = Vec::new();
    for offset in grid.offsets() {
        let cell = grid_cell(connector, offset);
        match unplaceable(&cell.placement.m) {
            Some(malformation) if !findings.contains(&malformation) => findings.push(malformation),
            Some(_) => {}
            None => kept.push(cell),
        }
    }
    if findings.is_empty() {
        (vec![connector.clone()], findings)
    } else {
        (kept, findings)
    }
}

pub(crate) fn malformed_shape(connector: &Connector) -> Option<Malformation> {
    let steps = connector.grid.map_or([0.0; 3], |grid| grid.steps);
    if non_finite(&steps) {
        return Some(Malformation::NonFinite);
    }
    let sizes: Vec<f64> = match &connector.shape {
        Shape::Cylinder { sections, .. } => sections
            .iter()
            .flat_map(|section| [section.radius, section.length])
            .collect(),
        Shape::Clip { radius, length, .. } => vec![*radius, *length],
        Shape::Finger { widths, radius, .. } => widths.iter().copied().chain(*radius).collect(),
        Shape::Generic { bounding, .. } => match bounding {
            Bounding::Sphere { radius } => vec![*radius],
            Bounding::Cube { size } => vec![*size],
            Bounding::Box { size } => size.to_vec(),
            Bounding::Cylinder { radius, length } => vec![*radius, *length],
        },
    };
    unplaceable(&sizes)
}

pub(crate) fn linear_part(placement: &Affine) -> [f64; 9] {
    let m = &placement.m;
    [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]
}

#[derive(Clone)]
pub(crate) struct Traced {
    pub(crate) connector: Connector,
    pub(crate) trail: Vec<u32>,
}

impl Traced {
    pub(crate) fn declared(connector: Connector) -> Self {
        Traced {
            connector,
            trail: Vec::new(),
        }
    }

    pub(crate) fn through(&self, ordinal: u32, matrix: &Affine) -> Self {
        let mut trail = Vec::with_capacity(self.trail.len() + 1);
        trail.push(ordinal);
        trail.extend_from_slice(&self.trail);
        Traced {
            connector: placed(&self.connector, matrix),
            trail,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Issue {
    Meta {
        file: String,
        error: MetaError,
    },
    IgnoredParameter {
        file: String,
        parameter: String,
    },
    UnresolvedInclude {
        file: String,
        reference: String,
    },
    TooDeep {
        file: String,
    },
    MalformedGeometry {
        file: String,
        malformation: Malformation,
    },
    ScaledFixedShape {
        source: Source,
        id: Option<String>,
        scale: Vec3,
    },
    UnpairedHoleEnd {
        primitive: String,
        origin: Vec3,
    },
    UndrawnHoleInterior {
        primitive: String,
        origin: Vec3,
    },
    SectionDisagreement {
        origin: Vec3,
        kept: (Source, Shape),
        lower: (Source, Shape),
    },
    Uninferred {
        origin: Vec3,
        reason: Uninferred,
    },
    FreeFaceWithheld {
        origin: Vec3,
        reason: Withholding,
        shadow_closes: bool,
        mesh: EntranceClosure,
    },
    UndrawnPlug {
        plug: MatingFace,
    },
    CoveredInference {
        inferred: MatingFace,
        cover: MatingFace,
        floor: CoveredFloor,
    },
}

impl From<MalformedGeometry> for Issue {
    fn from(found: MalformedGeometry) -> Self {
        Issue::MalformedGeometry {
            file: found.file,
            malformation: found.malformation,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Extraction {
    pub connectors: Vec<Connector>,
    pub suppressed: Vec<Connector>,
    pub off_lattice: Vec<Connector>,
    pub curated: bool,
    pub issues: Vec<Issue>,
    pub withheld: Vec<WithheldFace>,
    pub(crate) stretched: Vec<Stretched>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WithheldFace {
    pub connector: usize,
    pub face: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Withholding {
    ClosedByGeometry,
    SourcesDisagree,
    NotProvenOpen,
}

fn translation(m: &Affine) -> Vec3 {
    [m.m[3], m.m[7], m.m[11]]
}

fn length(v: Vec3) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn clean(value: f64) -> f64 {
    let rounded = value.round();
    if (value - rounded).abs() <= ROTATION_DUST {
        rounded + 0.0
    } else {
        value + 0.0
    }
}

pub(crate) fn placed(connector: &Connector, at: &Affine) -> Connector {
    Connector {
        placement: at.then(&connector.placement),
        ..connector.clone()
    }
}

fn scale_of(placement: &Affine) -> Vec3 {
    [0, 1, 2].map(|c| length(column(placement, c)))
}

fn finished(connector: &Connector, issues: &mut Vec<Issue>) -> Connector {
    let p = &connector.placement;
    let scale = scale_of(p);
    let mut m = p.m;
    for (c, factor) in scale.iter().enumerate() {
        if *factor > 0.0 {
            for row in 0..3 {
                m[row * 4 + c] = clean(m[row * 4 + c] / factor);
            }
        }
    }
    let unit = scale
        .iter()
        .all(|factor| (factor - 1.0).abs() <= UNIT_SCALE_TOLERANCE);
    let mut shape = connector.shape.clone();
    match &mut shape {
        Shape::Cylinder {
            sections,
            scaling: Scaling::AlongAxis,
            ..
        } => {
            for section in sections.iter_mut() {
                section.length *= scale[1];
            }
        }
        _ if !unit => issues.push(Issue::ScaledFixedShape {
            source: connector.source,
            id: connector.id.clone(),
            scale,
        }),
        _ => {}
    }
    let up = Affine { m }.ldraw_to_y_up();
    Connector {
        shape,
        placement: Affine {
            m: up.m.map(|v| v + 0.0),
        },
        grid: connector.grid.map(|grid| Grid {
            steps: [
                grid.steps[0] * scale[0] + 0.0,
                -grid.steps[1] * scale[1] + 0.0,
                -grid.steps[2] * scale[2] + 0.0,
            ],
            ..grid
        }),
        ..connector.clone()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Slot {
    Lattice {
        polarity: u8,
        sixteenths: [i64; 3],
        axis: u8,
    },
    Free {
        polarity: u8,
        origin: [i64; 3],
        axis: [i64; 3],
    },
}

const FREE_ORIGIN_STEPS_PER_LDU: f64 = 1e3;
const FREE_AXIS_STEPS: f64 = 1e6;

fn polarity(shape: &Shape) -> u8 {
    match shape {
        Shape::Cylinder {
            gender: Gender::Male,
            ..
        } => 0,
        Shape::Cylinder {
            gender: Gender::Female,
            ..
        } => 1,
        Shape::Clip { .. } => 2,
        Shape::Finger {
            first: Gender::Male,
            ..
        } => 3,
        Shape::Finger {
            first: Gender::Female,
            ..
        } => 4,
        Shape::Generic {
            gender: Gender::Male,
            ..
        } => 5,
        Shape::Generic {
            gender: Gender::Female,
            ..
        } => 6,
    }
}

fn symmetric(shape: &Shape) -> bool {
    matches!(
        shape,
        Shape::Cylinder { center: true, .. }
            | Shape::Clip { center: true, .. }
            | Shape::Finger { center: true, .. }
    )
}

fn slots(connector: &Connector) -> Vec<Slot> {
    let mut axis = column(&connector.placement, 1);
    let first = axis.iter().copied().find(|&c| !identifies(c));
    if symmetric(&connector.shape) && first.is_some_and(|c| c < 0.0) {
        axis = axis.map(|c| -c);
    }
    let polarity = polarity(&connector.shape);
    let code = direction_code(axis);
    connector
        .grid
        .map_or_else(|| vec![[0.0; 3]], |grid| grid.offsets())
        .into_iter()
        .map(|offset| {
            let origin = connector.placement.apply(offset);
            let lattice = [0, 1, 2].map(|k| sixteenths(origin[k]));
            match (lattice, code) {
                ([Some(x), Some(y), Some(z)], Some(axis)) => Slot::Lattice {
                    polarity,
                    sixteenths: [x, y, z],
                    axis,
                },
                _ => Slot::Free {
                    polarity,
                    origin: origin.map(|c| (c * FREE_ORIGIN_STEPS_PER_LDU).round() as i64),
                    axis: axis.map(|c| (c * FREE_AXIS_STEPS).round() as i64),
                },
            }
        })
        .collect()
}

fn same_sections(a: &Shape, b: &Shape) -> bool {
    match (a, b) {
        (Shape::Cylinder { sections: x, .. }, Shape::Cylinder { sections: y, .. }) => {
            x.len() == y.len()
                && x.iter().zip(y).all(|(p, q)| {
                    p.shape == q.shape
                        && identifies(p.radius - q.radius)
                        && identifies(p.length - q.length)
                })
        }
        _ => a == b,
    }
}

#[derive(Clone, Copy)]
enum Occupant {
    Tier(usize),
    Cleared,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum SlotKey {
    Anchor(Slot),
    Face(Slot),
}

fn anchor_keys(connector: &Connector) -> Vec<SlotKey> {
    slots(connector).into_iter().map(SlotKey::Anchor).collect()
}

const SPHERE_POLARITY: u8 = 2;

fn face_slot(face: &MatingFace) -> Slot {
    let sphere = if records::sphere(face) {
        SPHERE_POLARITY
    } else {
        0
    };
    let polarity = sphere
        + match face.gender {
            Gender::Male => 0,
            Gender::Female => 1,
        };
    let lattice = face.origin.map(sixteenths);
    let direction = direction_code(face.axis).map(|axis| if sphere > 0 { 0 } else { axis });
    match (lattice, direction) {
        ([Some(x), Some(y), Some(z)], Some(axis)) => Slot::Lattice {
            polarity,
            sixteenths: [x, y, z],
            axis,
        },
        _ => Slot::Free {
            polarity,
            origin: face
                .origin
                .map(|c| (c * FREE_ORIGIN_STEPS_PER_LDU).round() as i64),
            axis: face.axis.map(|c| (c * FREE_AXIS_STEPS).round() as i64),
        },
    }
}

fn anchor_and_face_keys(connector: &Connector) -> Vec<SlotKey> {
    let mut keys = anchor_keys(connector);
    if let Ok(faces) = mating_faces(connector) {
        keys.extend(faces.iter().map(|face| SlotKey::Face(face_slot(face))));
    }
    keys
}

fn a_receptor_of_its_own(holder: &Connector, candidate: &Connector) -> bool {
    let (Ok(held), Ok(found)) = (mating_faces(holder), mating_faces(candidate)) else {
        return false;
    };
    let mut sharing = found
        .iter()
        .flat_map(|face| {
            held.iter()
                .filter(move |holder| face_slot(holder) == face_slot(face))
                .map(move |holder| (holder, face))
        })
        .peekable();
    sharing.peek().is_some() && sharing.all(|(holder, face)| separate_receptors(holder, face))
}

fn merge(
    extraction: &mut Extraction,
    candidates: Vec<Connector>,
    keys: fn(&Connector) -> Vec<SlotKey>,
) {
    let mut occupied: HashMap<SlotKey, Vec<Occupant>> = HashMap::new();
    for (index, connector) in extraction.connectors.iter().enumerate() {
        for key in keys(connector) {
            occupied.entry(key).or_default().push(Occupant::Tier(index));
        }
    }
    for connector in &extraction.suppressed {
        for key in keys(connector) {
            occupied.entry(key).or_default().push(Occupant::Cleared);
        }
    }
    for candidate in candidates {
        let candidate_keys = keys(&candidate);
        let holder = candidate_keys
            .iter()
            .filter_map(|key| occupied.get(key))
            .flatten()
            .copied()
            .find(|occupant| match occupant {
                Occupant::Tier(index) => {
                    !a_receptor_of_its_own(&extraction.connectors[*index], &candidate)
                }
                Occupant::Cleared => true,
            });
        match holder {
            Some(Occupant::Tier(index)) => {
                let kept = &mut extraction.connectors[index];
                if candidate.source != Source::Inferred || kept.source == Source::Inferred {
                    kept.pieces = joined_pieces(&kept.pieces, &candidate.pieces);
                }
                if !same_sections(&kept.shape, &candidate.shape) {
                    let disagreement = Issue::SectionDisagreement {
                        origin: translation(&candidate.placement),
                        kept: (kept.source, kept.shape.clone()),
                        lower: (candidate.source, candidate.shape.clone()),
                    };
                    extraction.issues.push(disagreement);
                }
            }
            Some(Occupant::Cleared) => {}
            None => {
                let index = extraction.connectors.len();
                for key in candidate_keys {
                    occupied.entry(key).or_default().push(Occupant::Tier(index));
                }
                extraction.connectors.push(candidate);
            }
        }
    }
}

fn closes_far_end_at(holder: &MatingFace, free: &MatingFace) -> bool {
    let (Some(at), Some(direction), Some(holder_direction)) =
        (free.sixteenths, free.direction, holder.direction)
    else {
        return false;
    };
    if holder.caps & CAP_FAR == 0 || holder_direction ^ 1 != direction {
        return false;
    }
    let length: f64 = holder.sections.iter().map(|section| section.length).sum();
    let far = [0, 1, 2].map(|k| holder.origin[k] - holder.axis[k] * length);
    far.map(sixteenths) == at.map(|steps| Some(i64::from(steps)))
}

pub struct ConnectorExtractor<'a, L: Library + ?Sized, S: Library + ?Sized> {
    shadow: ShadowSnaps<'a, L, S>,
    primitives: PrimitiveConnectors<'a, L>,
    inferred: InferredFeatures<'a, L>,
}

impl<'a, L: Library + ?Sized, S: Library + ?Sized> ConnectorExtractor<'a, L, S> {
    pub fn new(
        shadow: ShadowSnaps<'a, L, S>,
        primitives: PrimitiveConnectors<'a, L>,
        inferred: InferredFeatures<'a, L>,
    ) -> Self {
        let inferred = inferred.with_hole_ends(primitives.table());
        ConnectorExtractor {
            shadow,
            primitives,
            inferred,
        }
    }

    pub fn reach(&mut self, path: &str) {
        self.shadow.reach(path);
    }

    pub fn extract(&mut self, path: &str) -> Extraction {
        if self.shadow.is_path_part(path) {
            return Extraction {
                connectors: Vec::new(),
                suppressed: Vec::new(),
                off_lattice: Vec::new(),
                curated: false,
                issues: Vec::new(),
                withheld: Vec::new(),
                stretched: Vec::new(),
            };
        }
        let mut extraction = self.shadow.snaps(path);
        self.inferred
            .promote_grouped_balls(path, &mut extraction.connectors);
        stretched::root_stretched_studs(&mut self.inferred, path, &mut extraction);
        self.withhold_undrawn_plugs(path, &mut extraction);
        let (primitive, mut issues) = self.primitives.connectors(path);
        issues.retain(|issue| !matches!(issue, Issue::UndrawnHoleInterior { .. }));
        extraction.issues.extend(issues);
        merge(&mut extraction, primitive, anchor_keys);
        let mut candidates = self.primitives.where_open(path);
        let copies = self
            .inferred
            .faceted_copies(path, &self.primitives.open_primitives());
        candidates.extend(self.primitives.where_open_at(&copies));
        let opened = self.inferred.open(path, candidates);
        extraction.issues.extend(opened.issues);
        extraction.off_lattice.extend(opened.off_lattice);
        merge(&mut extraction, opened.connectors, anchor_and_face_keys);
        let holes = self.primitives.unresolved_pairs(path);
        let split = self.inferred.hole_inner_ends(path, holes);
        extraction.issues.extend(split.issues);
        extraction.off_lattice.extend(split.off_lattice);
        let holes = covered::drop_inferred_holes_in_pins(&extraction, split.connectors);
        merge(&mut extraction, holes, anchor_and_face_keys);
        let receptors: Vec<MatingFace> = extraction
            .connectors
            .iter()
            .filter_map(|connector| mating_faces(connector).ok())
            .flatten()
            .filter(|face| face.gender == Gender::Female)
            .collect();
        let inferred = self.inferred.infer_beside(path, &receptors);
        let held: HashSet<Slot> = extraction
            .connectors
            .iter()
            .filter_map(|c| mating_faces(c).ok())
            .flatten()
            .filter(|face| face.gender == Gender::Female)
            .map(|face| {
                face_slot(&MatingFace {
                    axis: [0.0; 3],
                    ..face
                })
            })
            .collect();
        extraction
            .issues
            .extend(inferred.issues.into_iter().filter(|issue| match issue {
                Issue::Uninferred {
                    origin,
                    reason:
                        Uninferred::LooseCavity { .. }
                        | Uninferred::SlidingCavity
                        | Uninferred::OffCentreCavity { .. },
                } => {
                    let entrance = MatingFace {
                        source: Source::Inferred,
                        status: Status::Unverified,
                        group: None,
                        gender: Gender::Female,
                        origin: [origin[0], -origin[1], -origin[2]].map(|c| c + 0.0),
                        axis: [0.0; 3],
                        sixteenths: None,
                        direction: None,
                        sections: Vec::new(),
                        caps: 0,
                        slide: false,
                        piece: NO_PIECE,
                    };
                    !held.contains(&face_slot(&entrance))
                }
                _ => true,
            }));
        extraction.off_lattice.extend(inferred.off_lattice);
        merge(&mut extraction, inferred.connectors, anchor_and_face_keys);
        covered::drop_covered_inferences(&mut extraction);
        for free in records::free_faces_of_partly_held(&extraction) {
            let face = WithheldFace {
                connector: free.connector,
                face: free.face,
            };
            if extraction.withheld.contains(&face) {
                continue;
            }
            let shadow_closes = free
                .holders
                .iter()
                .any(|holder| closes_far_end_at(holder, &free.mating));
            let mesh = self.inferred.entrance_closure(path, &free.mating);
            let reason = match (shadow_closes, mesh) {
                (false, EntranceClosure::Open) => continue,
                (_, EntranceClosure::Closed) => Withholding::ClosedByGeometry,
                (true, EntranceClosure::Open) => Withholding::SourcesDisagree,
                (_, EntranceClosure::Unmeasurable) => Withholding::NotProvenOpen,
            };
            extraction.withheld.push(face);
            extraction.issues.push(Issue::FreeFaceWithheld {
                origin: free.mating.origin,
                reason,
                shadow_closes,
                mesh,
            });
        }
        let mut reported: Vec<Issue> = Vec::new();
        extraction.issues.retain(|issue| match issue {
            Issue::MalformedGeometry { .. } if reported.contains(issue) => false,
            Issue::MalformedGeometry { .. } => {
                reported.push(issue.clone());
                true
            }
            _ => true,
        });
        extraction
    }

    fn withhold_undrawn_plugs(&mut self, path: &str, extraction: &mut Extraction) {
        for (index, connector) in extraction.connectors.iter().enumerate() {
            let plugs = mating_faces(connector).unwrap_or_default();
            for (face, plug) in plugs.into_iter().enumerate() {
                if plug.gender == Gender::Male && self.inferred.undrawn_plug(path, &plug) {
                    extraction.withheld.push(WithheldFace {
                        connector: index,
                        face,
                    });
                    extraction.issues.push(Issue::UndrawnPlug { plug });
                }
            }
        }
    }

    pub fn missing_drawn_receptors(
        &mut self,
        path: &str,
        extraction: &Extraction,
    ) -> Vec<DrawnReceptor> {
        let held: HashSet<Slot> = extraction
            .connectors
            .iter()
            .filter_map(|c| mating_faces(c).ok())
            .flatten()
            .filter(|face| face.gender == Gender::Female)
            .map(|face| face_slot(&face))
            .collect();
        self.inferred
            .drawn_receptors(path)
            .into_iter()
            .filter(|drawn| {
                mating_faces(&finished(&drawn.receptor, &mut Vec::new()))
                    .is_ok_and(|faces| faces.iter().any(|face| !held.contains(&face_slot(face))))
            })
            .collect()
    }
}
