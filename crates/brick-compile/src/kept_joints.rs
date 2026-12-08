use std::collections::{BTreeMap, BTreeSet};

use brick_ldraw::model::{
    bake_model_with, AuthoredCoordinate, AuthoredIdentification, AuthoredLineKind, BakeOptions,
    BakedModel, ModelError, ModelInstance,
};
use brick_math::units::SIXTEENTHS_PER_LDU;

use crate::vehicle::{face_reach, parts_join, PartFace};

const IDENTIFIED_MOVE_MARGIN_LDU: f64 = 1.0;

#[derive(Debug)]
pub enum KeptJointsError {
    Model(ModelError),
    FacesForDrawn { drawn: usize, faces: usize },
    MaskForInstances { mask: usize, instances: usize },
}

impl std::fmt::Display for KeptJointsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            KeptJointsError::Model(error) => write!(f, "{error}"),
            KeptJointsError::FacesForDrawn { drawn, faces } => write!(
                f,
                "keeping authored joints got faces for {faces} parts, but {drawn} are drawn"
            ),
            KeptJointsError::MaskForInstances { mask, instances } => write!(
                f,
                "keeping authored joints got a drawn mask for {mask} instances, but the model has {instances}"
            ),
        }
    }
}

impl From<ModelError> for KeptJointsError {
    fn from(error: ModelError) -> Self {
        KeptJointsError::Model(error)
    }
}

pub fn keep_authored_joints(
    source: &str,
    options: &BakeOptions,
    drawn: &[bool],
    faces: &[&[PartFace]],
) -> Result<BTreeSet<AuthoredCoordinate>, KeptJointsError> {
    let mut kept = options.kept_authored.clone();
    if !options.omr_authoring_identification {
        return Ok(kept);
    }
    let authored = bake_model_with(
        source,
        BakeOptions {
            omr_authoring_identification: false,
            ..options.clone()
        },
    )?;
    if drawn.len() != authored.instances.len() {
        return Err(KeptJointsError::MaskForInstances {
            mask: drawn.len(),
            instances: authored.instances.len(),
        });
    }
    let parts: Vec<usize> = drawn
        .iter()
        .enumerate()
        .filter_map(|(at, &is_drawn)| is_drawn.then_some(at))
        .collect();
    if parts.len() != faces.len() {
        return Err(KeptJointsError::FacesForDrawn {
            drawn: parts.len(),
            faces: faces.len(),
        });
    }
    let reach: Vec<Option<[[f64; 3]; 2]>> = parts
        .iter()
        .zip(faces)
        .map(|(&instance, part_faces)| faces_box(&authored.instances[instance], part_faces))
        .collect();
    let dust_only = dust_only_identification(source, options)?;
    let references = [&authored, &dust_only];
    loop {
        let identified = bake_model_with(
            source,
            BakeOptions {
                kept_authored: kept.clone(),
                ..options.clone()
            },
        )?;
        let Some(provenance) = identified.authored_identification.as_ref() else {
            return Ok(kept);
        };
        let moved = moved_lines(provenance);
        let mut added = false;
        for reference in references {
            let shifted: Vec<bool> = parts
                .iter()
                .map(|&i| {
                    translation(&reference.instances[i]) != translation(&identified.instances[i])
                })
                .collect();
            for a in (0..parts.len()).filter(|&a| shifted[a]) {
                let Some(own) = reach[a] else {
                    continue;
                };
                for b in 0..parts.len() {
                    if b == a || (shifted[b] && b < a) {
                        continue;
                    }
                    if !reach[b].is_some_and(|other| overlaps(&own, &other)) {
                        continue;
                    }
                    let (i, j) = (parts[a], parts[b]);
                    let held = parts_join(
                        &reference.instances[i],
                        faces[a],
                        &reference.instances[j],
                        faces[b],
                    );
                    if !held
                        || parts_join(
                            &identified.instances[i],
                            faces[a],
                            &identified.instances[j],
                            faces[b],
                        )
                    {
                        continue;
                    }
                    for coordinate in nearest_moves(&identified, &moved, [i, j], Print::Exact) {
                        added |= kept.insert(coordinate);
                    }
                }
            }
        }
        if !added {
            break;
        }
    }
    let drawn = Drawn {
        authored: &authored,
        dust_only: &dust_only,
        parts: &parts,
        faces,
        reach: &reach,
    };
    let holds = holds_beside_unmoved_partners(source, options, &kept, &drawn)?;
    let guarded = holds_that_keep_every_dust_only_joint(source, options, &kept, &drawn, holds)?;
    kept.extend(guarded);
    Ok(kept)
}

struct Drawn<'a> {
    authored: &'a BakedModel,
    dust_only: &'a BakedModel,
    parts: &'a [usize],
    faces: &'a [&'a [PartFace]],
    reach: &'a [Option<[[f64; 3]; 2]>],
}

impl Drawn<'_> {
    fn near(&self, a: usize, b: usize) -> bool {
        a != b
            && matches!(
                (self.reach[a], self.reach[b]),
                (Some(own), Some(other)) if overlaps(&own, &other)
            )
    }

    fn join(&self, model: &BakedModel, a: usize, b: usize) -> bool {
        parts_join(
            &model.instances[self.parts[a]],
            self.faces[a],
            &model.instances[self.parts[b]],
            self.faces[b],
        )
    }

    fn moved(&self, model: &BakedModel, reference: &BakedModel, a: usize) -> bool {
        let instance = self.parts[a];
        translation(&model.instances[instance]) != translation(&reference.instances[instance])
    }
}

type Holds = BTreeMap<AuthoredCoordinate, BTreeSet<usize>>;

fn identified_keeping(
    source: &str,
    options: &BakeOptions,
    kept: impl IntoIterator<Item = AuthoredCoordinate>,
) -> Result<BakedModel, KeptJointsError> {
    Ok(bake_model_with(
        source,
        BakeOptions {
            kept_authored: kept.into_iter().collect(),
            ..options.clone()
        },
    )?)
}

fn holds_beside_unmoved_partners(
    source: &str,
    options: &BakeOptions,
    kept: &BTreeSet<AuthoredCoordinate>,
    drawn: &Drawn,
) -> Result<Holds, KeptJointsError> {
    let mut holds: Holds = BTreeMap::new();
    loop {
        let identified =
            identified_keeping(source, options, kept.iter().chain(holds.keys()).copied())?;
        let Some(provenance) = identified.authored_identification.as_ref() else {
            return Ok(holds);
        };
        let moved_lines = moved_lines(provenance);
        let moved: Vec<bool> = (0..drawn.parts.len())
            .map(|a| drawn.moved(&identified, drawn.authored, a))
            .collect();
        let mut added = false;
        for a in (0..drawn.parts.len()).filter(|&a| moved[a]) {
            let parted_from_an_unmoved_partner = (0..drawn.parts.len()).any(|b| {
                !moved[b]
                    && drawn.near(a, b)
                    && drawn.join(drawn.authored, a, b)
                    && !drawn.join(&identified, a, b)
            });
            if !parted_from_an_unmoved_partner {
                continue;
            }
            let instance = drawn.parts[a];
            for print in [Print::Dust, Print::Exact] {
                for coordinate in
                    nearest_moves(&identified, &moved_lines, [instance, instance], print)
                {
                    let requesters = holds.entry(coordinate).or_default();
                    added |= requesters.is_empty();
                    requesters.insert(a);
                }
            }
        }
        if !added {
            return Ok(holds);
        }
    }
}

fn holds_that_keep_every_dust_only_joint(
    source: &str,
    options: &BakeOptions,
    kept: &BTreeSet<AuthoredCoordinate>,
    drawn: &Drawn,
    mut holds: Holds,
) -> Result<BTreeSet<AuthoredCoordinate>, KeptJointsError> {
    if holds.is_empty() {
        return Ok(BTreeSet::new());
    }
    let unheld = identified_keeping(source, options, kept.iter().copied())?;
    loop {
        let identified =
            identified_keeping(source, options, kept.iter().chain(holds.keys()).copied())?;
        let held: Vec<usize> = (0..drawn.parts.len())
            .filter(|&a| drawn.moved(&identified, &unheld, a))
            .collect();
        let breaking: Vec<usize> = held
            .iter()
            .copied()
            .filter(|&a| {
                (0..drawn.parts.len()).any(|b| {
                    drawn.near(a, b)
                        && drawn.join(drawn.dust_only, a, b)
                        && !drawn.join(&identified, a, b)
                })
            })
            .collect();
        if breaking.is_empty() {
            return Ok(holds.into_keys().collect());
        }
        let dropped = groups_joined_where_authored(drawn, &held, &breaking);
        let before = holds.len();
        holds.retain(|_, requesters| requesters.is_disjoint(&dropped));
        if holds.len() == before {
            return Ok(BTreeSet::new());
        }
    }
}

fn groups_joined_where_authored(drawn: &Drawn, held: &[usize], seeds: &[usize]) -> BTreeSet<usize> {
    let mut group: BTreeSet<usize> = seeds.iter().copied().collect();
    let mut frontier: Vec<usize> = seeds.to_vec();
    while let Some(a) = frontier.pop() {
        for &b in held {
            if !group.contains(&b) && drawn.near(a, b) && drawn.join(drawn.authored, a, b) {
                group.insert(b);
                frontier.push(b);
            }
        }
    }
    group
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Print {
    Exact,
    Dust,
}

type MovedLines = BTreeMap<(AuthoredLineKind, usize), Vec<(AuthoredCoordinate, Print)>>;

fn moved_lines(provenance: &AuthoredIdentification) -> MovedLines {
    let mut moved: MovedLines = BTreeMap::new();
    for (coordinate, row) in provenance.moved_rows() {
        let print = if row.printed.exact() {
            Print::Exact
        } else {
            Print::Dust
        };
        moved
            .entry((coordinate.kind, coordinate.line))
            .or_default()
            .push((coordinate, print));
    }
    moved
}

fn dust_only_identification(
    source: &str,
    options: &BakeOptions,
) -> Result<BakedModel, KeptJointsError> {
    let every_print = bake_model_with(source, options.clone())?;
    let mut kept = options.kept_authored.clone();
    if let Some(provenance) = every_print.authored_identification.as_ref() {
        kept.extend(
            provenance
                .moved_rows()
                .filter(|(_, row)| row.printed.exact())
                .map(|(coordinate, _)| coordinate),
        );
    }
    Ok(bake_model_with(
        source,
        BakeOptions {
            kept_authored: kept,
            ..options.clone()
        },
    )?)
}

fn translation(instance: &ModelInstance) -> [f64; 3] {
    [
        instance.matrix.m[3],
        instance.matrix.m[7],
        instance.matrix.m[11],
    ]
}

fn faces_box(instance: &ModelInstance, faces: &[PartFace]) -> Option<[[f64; 3]; 2]> {
    faces.iter().fold(None, |found, face| {
        let origin = instance.matrix.apply(
            face.origin
                .map(|steps| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU)),
        );
        let pad = face_reach(face) + IDENTIFIED_MOVE_MARGIN_LDU;
        let low = origin.map(|v| v - pad);
        let high = origin.map(|v| v + pad);
        Some(match found {
            None => [low, high],
            Some([min, max]) => [
                [0, 1, 2].map(|axis| min[axis].min(low[axis])),
                [0, 1, 2].map(|axis| max[axis].max(high[axis])),
            ],
        })
    })
}

fn overlaps(a: &[[f64; 3]; 2], b: &[[f64; 3]; 2]) -> bool {
    (0..3).all(|axis| a[0][axis] <= b[1][axis] && b[0][axis] <= a[1][axis])
}

fn line_chain(model: &BakedModel, instance: usize) -> Vec<(AuthoredLineKind, usize)> {
    let mut chain = vec![(AuthoredLineKind::Instance, instance)];
    let mut holder = model.instances[instance].submodel;
    while let Some(placement) = holder {
        chain.push((AuthoredLineKind::Placement, placement));
        holder = model
            .submodels
            .get(placement)
            .and_then(|submodel| submodel.parent);
    }
    chain
}

fn nearest_moves(
    model: &BakedModel,
    moved: &MovedLines,
    pair: [usize; 2],
    wanted: Print,
) -> Vec<AuthoredCoordinate> {
    let chains = pair.map(|instance| line_chain(model, instance));
    let deepest = chains.iter().map(Vec::len).max().unwrap_or_default();
    (0..deepest)
        .map(|level| {
            let coordinates: Vec<AuthoredCoordinate> = chains
                .iter()
                .filter_map(|chain| chain.get(level))
                .filter_map(|line| moved.get(line))
                .flatten()
                .filter(|(_, print)| *print == wanted)
                .map(|(coordinate, _)| *coordinate)
                .collect();
            coordinates
        })
        .find(|coordinates| !coordinates.is_empty())
        .unwrap_or_default()
}
