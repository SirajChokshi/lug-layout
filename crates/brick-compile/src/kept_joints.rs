use std::collections::{BTreeMap, BTreeSet, VecDeque};

use brick_ldraw::model::{
    bake_model_with, AuthoredCoordinate, AuthoredIdentification, AuthoredLineKind, BakeOptions,
    BakedModel, Carry, ModelError, ModelInstance,
};
use brick_math::affine::TRANSLATION_ENTRIES;
use brick_math::identify::IDENTIFY_REPRESENTATION_GUARD_LDU;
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

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KeptJoints {
    pub kept_authored: BTreeSet<AuthoredCoordinate>,
    pub carried: Vec<Carry>,
}

impl KeptJoints {
    pub fn options<'a>(self, options: &BakeOptions<'a>) -> BakeOptions<'a> {
        BakeOptions {
            kept_authored: self.kept_authored,
            carried: self.carried,
            ..options.clone()
        }
    }
}

pub fn keep_authored_joints(
    source: &str,
    options: &BakeOptions,
    drawn: &[bool],
    faces: &[&[PartFace]],
) -> Result<KeptJoints, KeptJointsError> {
    if !options.omr_authoring_identification {
        return Ok(KeptJoints {
            kept_authored: options.kept_authored.clone(),
            carried: options.carried.clone(),
        });
    }
    let options = &BakeOptions {
        carried: Vec::new(),
        ..options.clone()
    };
    let mut kept = options.kept_authored.clone();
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
    let world: Vec<Vec<PartFace>> = parts
        .iter()
        .zip(faces)
        .map(|(&instance, part_faces)| world_box_rolls(&authored.instances[instance], part_faces))
        .collect();
    let world_refs: Vec<&[PartFace]> = world.iter().map(Vec::as_slice).collect();
    let faces = world_refs.as_slice();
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
            break;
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
    kept.extend(holds_that_keep_every_dust_only_joint(
        source, options, &kept, &drawn,
    )?);
    let carried = carried_onto_authored_partners(source, options, &kept, &drawn)?;
    Ok(KeptJoints {
        kept_authored: kept,
        carried,
    })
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

    fn joined_either_way(&self, model: &BakedModel, a: usize, b: usize) -> bool {
        self.join(model, a, b) || self.join(model, b, a)
    }

    fn moved(&self, model: &BakedModel, reference: &BakedModel, a: usize) -> bool {
        let instance = self.parts[a];
        translation(&model.instances[instance]) != translation(&reference.instances[instance])
    }

    fn offset(&self, model: &BakedModel, a: usize, b: usize) -> [f64; 3] {
        let [from, to] = [a, b].map(|at| translation(&model.instances[self.parts[at]]));
        difference(to, from)
    }

    fn neighbour_pairs(&self) -> Vec<Joint> {
        let mut boxed: Vec<(usize, [[f64; 3]; 2])> = self
            .reach
            .iter()
            .enumerate()
            .filter_map(|(a, reach)| reach.map(|own| (a, own)))
            .collect();
        brick_math::sort_by(&mut boxed, |(a, x), (b, y)| {
            x[0][0].total_cmp(&y[0][0]).then(a.cmp(b))
        });
        let mut pairs = Vec::new();
        for (at, &(a, own)) in boxed.iter().enumerate() {
            for &(b, other) in boxed[at + 1..]
                .iter()
                .take_while(|(_, other)| other[0][0] <= own[1][0])
            {
                if overlaps(&own, &other) {
                    pairs.push((a.min(b), a.max(b)));
                }
            }
        }
        brick_math::sort(&mut pairs);
        pairs
    }
}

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
    forbidden: &BTreeSet<AuthoredCoordinate>,
) -> Result<BTreeSet<AuthoredCoordinate>, KeptJointsError> {
    let mut holds = BTreeSet::new();
    loop {
        let identified = identified_keeping(source, options, kept.union(&holds).copied())?;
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
                    if !forbidden.contains(&coordinate) {
                        added |= holds.insert(coordinate);
                    }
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
) -> Result<BTreeSet<AuthoredCoordinate>, KeptJointsError> {
    let unheld = identified_keeping(source, options, kept.iter().copied())?;
    let mut forbidden = BTreeSet::new();
    loop {
        let holds = holds_beside_unmoved_partners(source, options, kept, drawn, &forbidden)?;
        if holds.is_empty() {
            return Ok(holds);
        }
        let identified = identified_keeping(source, options, kept.union(&holds).copied())?;
        let breaking: BTreeSet<(AuthoredLineKind, usize)> = (0..drawn.parts.len())
            .filter(|&a| {
                drawn.moved(&identified, &unheld, a)
                    && (0..drawn.parts.len()).any(|b| {
                        drawn.near(a, b)
                            && drawn.join(drawn.dust_only, a, b)
                            && !drawn.join(&identified, a, b)
                    })
            })
            .flat_map(|a| line_chain(&identified, drawn.parts[a]))
            .collect();
        if breaking.is_empty() {
            return Ok(holds);
        }
        forbidden.extend(
            holds
                .iter()
                .filter(|coordinate| breaking.contains(&(coordinate.kind, coordinate.line))),
        );
    }
}

fn carried_onto_authored_partners(
    source: &str,
    options: &BakeOptions,
    kept: &BTreeSet<AuthoredCoordinate>,
    drawn: &Drawn,
) -> Result<Vec<Carry>, KeptJointsError> {
    let identified = identified_keeping(source, options, kept.iter().copied())?;
    let pairs = drawn.neighbour_pairs();
    let broken: Vec<Joint> = pairs
        .iter()
        .copied()
        .filter(|&(a, b)| {
            drawn.offset(&identified, a, b) != drawn.offset(drawn.authored, a, b)
                && drawn.joined_either_way(drawn.authored, a, b)
                && !drawn.joined_either_way(&identified, a, b)
        })
        .collect();
    if broken.is_empty() {
        return Ok(Vec::new());
    }
    let mut partners = vec![Vec::new(); drawn.parts.len()];
    for &(a, b) in &pairs {
        if drawn.joined_either_way(&identified, a, b) {
            partners[a].push(b);
            partners[b].push(a);
        }
    }
    let group = joined_groups(&partners);
    let (within, across): (Vec<Joint>, Vec<Joint>) =
        broken.into_iter().partition(|&(a, b)| group[a] == group[b]);
    let mut carried = carried_groups(drawn, &identified, &group, &across);
    carried.extend(carried_alike(drawn, &identified, &partners, &within));
    Ok(carried)
}

type Joint = (usize, usize);

fn joined_groups(partners: &[Vec<usize>]) -> Vec<usize> {
    let mut group: Vec<Option<usize>> = vec![None; partners.len()];
    for start in 0..partners.len() {
        if group[start].is_some() {
            continue;
        }
        group[start] = Some(start);
        let mut frontier = vec![start];
        while let Some(at) = frontier.pop() {
            for &other in &partners[at] {
                if group[other].is_none() {
                    group[other] = Some(start);
                    frontier.push(other);
                }
            }
        }
    }
    group.into_iter().flatten().collect()
}

fn carried_groups(
    drawn: &Drawn,
    identified: &BakedModel,
    group: &[usize],
    across: &[Joint],
) -> Vec<Carry> {
    let mut members: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (at, &root) in group.iter().enumerate() {
        members.entry(root).or_default().push(at);
    }
    let mut joints: BTreeMap<usize, Vec<Joint>> = BTreeMap::new();
    for &(a, b) in across {
        joints.entry(group[a]).or_default().push((a, b));
        joints.entry(group[b]).or_default().push((b, a));
    }
    let mut roots: Vec<usize> = joints.keys().copied().collect();
    brick_math::sort_by_key(&mut roots, |root| {
        (std::cmp::Reverse(members[root].len()), *root)
    });
    let mut shifts: BTreeMap<usize, [f64; 3]> = BTreeMap::new();
    let mut carried = Vec::new();
    for root in roots {
        if shifts.contains_key(&root) {
            continue;
        }
        shifts.insert(root, [0.0; 3]);
        let mut frontier = VecDeque::from([root]);
        while let Some(holder) = frontier.pop_front() {
            for &(onto, via) in &joints[&holder] {
                let follower = group[via];
                if shifts.contains_key(&follower) {
                    continue;
                }
                let authored = drawn.offset(drawn.authored, onto, via);
                let now = drawn.offset(identified, onto, via);
                let shift: [f64; 3] =
                    std::array::from_fn(|axis| shifts[&holder][axis] + authored[axis] - now[axis]);
                shifts.insert(follower, shift);
                frontier.push_back(follower);
                if shift != [0.0; 3] {
                    carried.push(Carry {
                        parts: members[&follower]
                            .iter()
                            .map(|&at| drawn.parts[at])
                            .collect(),
                        via: drawn.parts[via],
                        onto: drawn.parts[onto],
                    });
                }
            }
        }
    }
    carried
}

fn carried_alike(
    drawn: &Drawn,
    identified: &BakedModel,
    partners: &[Vec<usize>],
    within: &[Joint],
) -> Vec<Carry> {
    let moved_by = |at: usize| {
        let instance = drawn.parts[at];
        difference(
            translation(&identified.instances[instance]),
            translation(&drawn.authored.instances[instance]),
        )
    };
    let pose = |at: usize, shifts: &BTreeMap<usize, [f64; 3]>| {
        let mut instance = identified.instances[drawn.parts[at]].clone();
        for (entry, delta) in TRANSLATION_ENTRIES
            .into_iter()
            .zip(shifts.get(&at).into_iter().flatten())
        {
            instance.matrix.m[entry] += delta;
        }
        instance
    };
    let holds = |a: usize, b: usize, shifts: &BTreeMap<usize, [f64; 3]>| {
        let [x, y] = [a, b].map(|at| pose(at, shifts));
        parts_join(&x, drawn.faces[a], &y, drawn.faces[b])
            || parts_join(&y, drawn.faces[b], &x, drawn.faces[a])
    };
    let mut shifts: BTreeMap<usize, [f64; 3]> = BTreeMap::new();
    let mut carried = Vec::new();
    for &(a, b) in within {
        for (onto, via) in [(a, b), (b, a)] {
            if holds(onto, via, &shifts) {
                break;
            }
            let mut together = BTreeSet::from([via]);
            let mut frontier = vec![via];
            while let Some(at) = frontier.pop() {
                for &other in &partners[at] {
                    let alike = difference(moved_by(other), moved_by(at))
                        .iter()
                        .all(|delta| delta.abs() <= IDENTIFY_REPRESENTATION_GUARD_LDU);
                    if other != onto && alike && together.insert(other) {
                        frontier.push(other);
                    }
                }
            }
            let authored = drawn.offset(drawn.authored, onto, via);
            let now = difference(
                translation(&pose(via, &shifts)),
                translation(&pose(onto, &shifts)),
            );
            let mut moved = shifts.clone();
            for &at in &together {
                let total = moved.entry(at).or_insert([0.0; 3]);
                *total = std::array::from_fn(|axis| total[axis] + authored[axis] - now[axis]);
            }
            let keeps_every_joint = holds(onto, via, &moved)
                && together.iter().all(|&at| {
                    partners[at]
                        .iter()
                        .all(|&other| together.contains(&other) || holds(at, other, &moved))
                });
            if keeps_every_joint {
                shifts = moved;
                carried.push(Carry {
                    parts: together.iter().map(|&at| drawn.parts[at]).collect(),
                    via: drawn.parts[via],
                    onto: drawn.parts[onto],
                });
                break;
            }
        }
    }
    carried
}

fn difference(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|axis| a[axis] - b[axis])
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
    TRANSLATION_ENTRIES.map(|entry| instance.matrix.m[entry])
}

fn world_box_rolls(instance: &ModelInstance, faces: &[PartFace]) -> Vec<PartFace> {
    let m = &instance.matrix.m;
    let turn =
        brick_connect::lattice_rotation([m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
    faces
        .iter()
        .map(|face| {
            let mut turned = face.clone();
            if brick_connect::box_roll(face.sections.iter().copied()).is_some() {
                turned.sections = match turn {
                    Some(turn) => brick_connect::turned_box_sections(&face.sections, turn),
                    None => {
                        let mut refused = face.sections.clone();
                        refused[0].size = brick_connect::REFUSED_BOX_ROLL;
                        refused
                    }
                };
            }
            turned
        })
        .collect()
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

impl PartFace {
    pub(crate) fn paired_direction(&self) -> u8 {
        brick_connect::ball_direction(&self.sections, self.caps, self.gender)
            .unwrap_or(self.direction)
    }

    pub(crate) fn turned_direction(&self, pose: &brick_math::affine::Affine) -> Option<u8> {
        if let Some(ball) = brick_connect::ball_direction(&self.sections, self.caps, self.gender) {
            return Some(ball);
        }
        let axis = usize::from(self.direction / 2);
        if axis >= 3 {
            return None;
        }
        let sign = if self.direction.is_multiple_of(2) {
            1.0
        } else {
            -1.0
        };
        let m = &pose.m;
        let turned = [0, 1, 2].map(|row| m[row * 4 + axis] * sign);
        (0..3).find_map(|along| {
            let alone = (0..3).all(|other| other == along || turned[other] == 0.0);
            let code = u8::try_from(2 * along).ok()?;
            match turned[along] {
                1.0 if alone => Some(code),
                -1.0 if alone => Some(code + 1),
                _ => None,
            }
        })
    }
}
