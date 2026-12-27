use std::collections::{BTreeMap, BTreeSet};

use brick_connect::{Gender, SnapShape};
use brick_extract::{published_faces, Extraction};
use brick_math::affine::{Affine, Vec3};
pub use brick_math::identify::IDENTIFY_LDU;
use brick_math::identify::{identifies, sixteenths};
use brick_math::units::{self, SIXTEENTHS_PER_LDU};
use rustc_hash::FxHashMap;

const STUD_LDU: f64 = units::STUD_LDU as f64;
const ORIGIN_ON_CELL_CORNER: [u32; 2] = [STUD_LDU as u32 / 2; 2];
const LAYER_KEY_SCALE: f64 = 1_000.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AxisPose {
    pub origin: Vec3,
    pub axis: Vec3,
}

impl AxisPose {
    pub fn of(matrix: &Affine) -> AxisPose {
        AxisPose {
            origin: [matrix.m[3], matrix.m[7], matrix.m[11]],
            axis: [matrix.m[1], matrix.m[5], matrix.m[9]],
        }
    }

    pub fn of_face(sixteenths: [i32; 3], direction: u8) -> Option<AxisPose> {
        let dimension = usize::from(direction / 2);
        if dimension >= 3 {
            return None;
        }
        let mut axis = [0.0; 3];
        axis[dimension] = if direction.is_multiple_of(2) {
            1.0
        } else {
            -1.0
        };
        Some(AxisPose {
            origin: sixteenths.map(|steps| f64::from(steps) / f64::from(SIXTEENTHS_PER_LDU)),
            axis,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LatticeReceptor {
    pub pose: AxisPose,
    pub shape: SnapShape,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LatticeInstance<'a> {
    pub matrix: &'a Affine,
    pub studs: &'a [AxisPose],
    pub receptors: &'a [AxisPose],
    pub bounds_min: Vec3,
    pub bounds_max: Vec3,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelLattice {
    pub phase: [u32; 2],
    pub phase_layer_y: f64,
    pub phase_layer_votes: usize,
    pub phase_layer_agreeing: usize,
    pub aabb_min: Vec3,
    pub aabb_max: Vec3,
    pub framed: bool,
    pub seat_offset: [f64; 2],
    pub base_studs: Option<[u32; 2]>,
    pub seats_at_underside: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StudPhases {
    Exact,
    Identified,
}

#[derive(Clone, Debug, PartialEq)]
pub enum LatticeError {
    NoInstances,
    NoIntegerPhase,
    TiedPhase { layer_y: f64, phases: Vec<[u32; 2]> },
}

impl std::fmt::Display for LatticeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LatticeError::NoInstances => write!(f, "model has no part instances"),
            LatticeError::NoIntegerPhase => write!(
                f,
                "model has no stud on an integer lattice phase, and stands on no receptor that seats on a stud field"
            ),
            LatticeError::TiedPhase { layer_y, phases } => write!(
                f,
                "lowest stud layer at y = {layer_y} has tied lattice phases {phases:?}, and no receptor phase the model stands on seats"
            ),
        }
    }
}

type PhaseLayers = BTreeMap<i64, BTreeMap<[u32; 2], usize>>;
type PhaseSpans = BTreeMap<(i64, [u32; 2]), StudSpan>;

#[derive(Clone, Copy)]
struct StudSpan {
    min: [f64; 2],
    max: [f64; 2],
}

impl StudSpan {
    fn at(x: f64, z: f64) -> StudSpan {
        StudSpan {
            min: [x, z],
            max: [x, z],
        }
    }

    fn with(self, x: f64, z: f64) -> StudSpan {
        StudSpan {
            min: [self.min[0].min(x), self.min[1].min(z)],
            max: [self.max[0].max(x), self.max[1].max(z)],
        }
    }

    fn studs(self) -> Option<[u32; 2]> {
        let counts =
            [0, 1].map(|axis| ((self.max[axis] - self.min[axis]) / STUD_LDU).round() + 1.0);
        counts
            .iter()
            .all(|&count| count <= f64::from(u32::MAX))
            .then(|| counts.map(|count| count as u32))
    }
}

struct LayerPhase {
    phase: [u32; 2],
    votes: usize,
    agreeing: usize,
}

struct Standing {
    floor_y: f64,
    phase: LayerPhase,
}

fn vertical(axis: Vec3) -> bool {
    axis[0] == 0.0 && axis[2] == 0.0 && axis[1] != 0.0
}

pub(crate) fn downward(axis: Vec3) -> bool {
    axis[0] == 0.0 && axis[2] == 0.0 && axis[1] < 0.0
}

fn integer_phase(value: f64, phases: StudPhases) -> Option<u32> {
    let phase = value.rem_euclid(STUD_LDU);
    let whole = match phases {
        StudPhases::Exact => (phase.fract() == 0.0).then_some(phase),
        StudPhases::Identified => identifies(phase - phase.round()).then_some(phase.round()),
    };
    whole.map(|whole| whole as u32 % STUD_LDU as u32)
}

fn circular_gap(a: f64, b: f64) -> f64 {
    let gap = (a - b).rem_euclid(STUD_LDU);
    gap.min(STUD_LDU - gap)
}

fn same_phase(a: [f64; 2], b: [f64; 2]) -> bool {
    identifies(circular_gap(a[0], b[0])) && identifies(circular_gap(a[1], b[1]))
}

fn majority_phase(phases: &[[f64; 2]]) -> Option<[f64; 2]> {
    let mut index: FxHashMap<[u64; 2], usize> = FxHashMap::default();
    let mut groups: Vec<([f64; 2], usize)> = Vec::new();
    for &phase in phases {
        let key = phase.map(|value| (value + 0.0).to_bits());
        let at = *index.entry(key).or_insert_with(|| {
            groups.push((phase, 0));
            groups.len() - 1
        });
        groups[at].1 += 1;
    }
    let agreeing: Vec<usize> = groups
        .iter()
        .map(|&(a, _)| {
            groups
                .iter()
                .filter(|&&(b, _)| same_phase(a, b))
                .map(|&(_, count)| count)
                .sum()
        })
        .collect();
    let best = agreeing.iter().copied().max()?;
    let mut winners = groups
        .iter()
        .zip(&agreeing)
        .filter(|(_, &count)| count == best)
        .map(|(&(phase, _), _)| phase);
    let first = winners.next()?;
    winners
        .all(|other| same_phase(first, other))
        .then_some(first)
}

fn plan_phase(p: Vec3) -> [f64; 2] {
    [p[0].rem_euclid(STUD_LDU), p[2].rem_euclid(STUD_LDU)]
}

fn lowest_upright_stud_phases(instances: &[LatticeInstance]) -> Option<Vec<[f64; 2]>> {
    let mut layers: BTreeMap<i64, Vec<[f64; 2]>> = BTreeMap::new();
    for instance in instances {
        for pose in instance.studs {
            if !vertical(instance.matrix.rotate(pose.axis)) {
                continue;
            }
            let p = instance.matrix.apply(pose.origin);
            layers
                .entry(layer_key(p[1]))
                .or_default()
                .push(plan_phase(p));
        }
    }
    layers.into_values().next()
}

fn standing_spots(instances: &[LatticeInstance], underside: i64) -> Vec<Vec3> {
    let mut taken = BTreeSet::new();
    let mut spots = Vec::new();
    for instance in instances {
        for receptor in instance.receptors {
            if !downward(instance.matrix.rotate(receptor.axis)) {
                continue;
            }
            let p = instance.matrix.apply(receptor.origin);
            if sixteenths(p[1]) != Some(underside) {
                continue;
            }
            let shared = matches!(
                (sixteenths(p[0]), sixteenths(p[2])),
                (Some(x), Some(z)) if !taken.insert([x, z])
            );
            if !shared {
                spots.push(p);
            }
        }
    }
    spots
}

fn standing_receptor_phases(instances: &[LatticeInstance]) -> Vec<[f64; 2]> {
    let mut floor_y = f64::INFINITY;
    for instance in instances {
        for corner in corners(instance.bounds_min, instance.bounds_max) {
            floor_y = floor_y.min(instance.matrix.apply(corner)[1]);
        }
    }
    let Some(underside) = sixteenths(floor_y) else {
        return Vec::new();
    };
    standing_spots(instances, underside)
        .into_iter()
        .map(plan_phase)
        .collect()
}

fn offset_to_whole(phase: [f64; 2]) -> Option<[f64; 2]> {
    let offset = phase.map(|value| value.round() - value + 0.0);
    (offset != [0.0, 0.0]).then_some(offset)
}

pub fn seat_offset(instances: &[LatticeInstance]) -> Option<[f64; 2]> {
    let phase = majority_phase(&standing_receptor_phases(instances)).or_else(|| {
        lowest_upright_stud_phases(instances).and_then(|phases| majority_phase(&phases))
    })?;
    offset_to_whole(phase)
}

pub fn standing_offset_off_whole_ldu(instances: &[LatticeInstance]) -> Option<[f64; 2]> {
    let phase = majority_phase(&standing_receptor_phases(instances))?;
    let on_whole_ldu = phase.iter().all(|value| identifies(value - value.round()));
    if on_whole_ldu {
        return None;
    }
    offset_to_whole(phase)
}

fn sixteenth_phase(steps: i64) -> Option<u32> {
    let per_ldu = i64::from(SIXTEENTHS_PER_LDU);
    let stud_steps = STUD_LDU as i64 * per_ldu;
    let phase = steps.rem_euclid(stud_steps);
    (phase % per_ldu == 0).then_some((phase / per_ldu) as u32)
}

fn layer_key(y: f64) -> i64 {
    (y * LAYER_KEY_SCALE).round() as i64
}

fn count_vertical(
    layers: &mut PhaseLayers,
    spans: &mut PhaseSpans,
    matrix: &Affine,
    poses: &[AxisPose],
    phases: StudPhases,
) {
    for pose in poses {
        if !vertical(matrix.rotate(pose.axis)) {
            continue;
        }
        let p = matrix.apply(pose.origin);
        let (Some(px), Some(pz)) = (integer_phase(p[0], phases), integer_phase(p[2], phases))
        else {
            continue;
        };
        let layer = layer_key(p[1]);
        *layers
            .entry(layer)
            .or_default()
            .entry([px, pz])
            .or_default() += 1;
        spans
            .entry((layer, [px, pz]))
            .and_modify(|span| *span = span.with(p[0], p[2]))
            .or_insert_with(|| StudSpan::at(p[0], p[2]));
    }
}

fn majority(phases: &BTreeMap<[u32; 2], usize>) -> Result<LayerPhase, Vec<[u32; 2]>> {
    let best = phases.values().copied().max().unwrap_or(0);
    let winners: Vec<[u32; 2]> = phases
        .iter()
        .filter(|(_, &count)| count == best)
        .map(|(&phase, _)| phase)
        .collect();
    match winners.as_slice() {
        [phase] => Ok(LayerPhase {
            phase: *phase,
            votes: phases.values().sum(),
            agreeing: best,
        }),
        _ => Err(winners),
    }
}

fn has_upright_stud(instances: &[LatticeInstance]) -> bool {
    instances.iter().any(|instance| {
        instance
            .studs
            .iter()
            .any(|pose| vertical(instance.matrix.rotate(pose.axis)))
    })
}

fn instance_faces_down_at(instance: &LatticeInstance, underside: i64) -> bool {
    instance.receptors.iter().any(|receptor| {
        downward(instance.matrix.rotate(receptor.axis))
            && sixteenths(instance.matrix.apply(receptor.origin)[1]) == Some(underside)
    })
}

fn faces_down_at(instances: &[LatticeInstance], underside: i64) -> bool {
    instances
        .iter()
        .any(|instance| instance_faces_down_at(instance, underside))
}

fn lowest_y(instance: &LatticeInstance) -> f64 {
    corners(instance.bounds_min, instance.bounds_max)
        .iter()
        .map(|&corner| instance.matrix.apply(corner)[1])
        .fold(f64::INFINITY, f64::min)
}

fn every_part_at_underside_faces_down(instances: &[LatticeInstance], underside: i64) -> bool {
    instances
        .iter()
        .filter(|instance| sixteenths(lowest_y(instance)) == Some(underside))
        .all(|instance| instance_faces_down_at(instance, underside))
}

fn stood_on(instances: &[LatticeInstance], underside: i64) -> Option<Standing> {
    let mut phases: BTreeMap<[u32; 2], usize> = BTreeMap::new();
    for p in standing_spots(instances, underside) {
        let phase = |along: f64| sixteenths(along).and_then(sixteenth_phase);
        if let (Some(px), Some(pz)) = (phase(p[0]), phase(p[2])) {
            *phases.entry([px, pz]).or_default() += 1;
        }
    }
    let phase = majority(&phases).ok()?;
    Some(Standing {
        floor_y: underside as f64 / f64::from(SIXTEENTHS_PER_LDU),
        phase,
    })
}

fn corners(min: Vec3, max: Vec3) -> [Vec3; 8] {
    let mut out = [[0.0; 3]; 8];
    for (i, corner) in out.iter_mut().enumerate() {
        *corner = [
            if i & 1 == 0 { min[0] } else { max[0] },
            if i & 2 == 0 { min[1] } else { max[1] },
            if i & 4 == 0 { min[2] } else { max[2] },
        ];
    }
    out
}

pub fn instances_aabb(instances: &[LatticeInstance]) -> [Vec3; 2] {
    let mut aabb_min = [f64::INFINITY; 3];
    let mut aabb_max = [f64::NEG_INFINITY; 3];
    for instance in instances {
        for corner in corners(instance.bounds_min, instance.bounds_max) {
            let p = instance.matrix.apply(corner);
            for axis in 0..3 {
                aabb_min[axis] = aabb_min[axis].min(p[axis]);
                aabb_max[axis] = aabb_max[axis].max(p[axis]);
            }
        }
    }
    [aabb_min, aabb_max]
}

impl ModelLattice {
    pub fn around(&self, instances: &[LatticeInstance]) -> ModelLattice {
        let [aabb_min, aabb_max] = instances_aabb(instances);
        ModelLattice {
            aabb_min: aabb_min.map(|v| v + 0.0),
            aabb_max: aabb_max.map(|v| v + 0.0),
            ..self.clone()
        }
    }
}

pub fn framed_by_origin(instances: &[LatticeInstance]) -> Option<ModelLattice> {
    if instances.is_empty() || has_upright_stud(instances) {
        return None;
    }
    let [aabb_min, aabb_max] = instances_aabb(instances);
    Some(ModelLattice {
        phase: ORIGIN_ON_CELL_CORNER,
        phase_layer_y: 0.0,
        phase_layer_votes: 0,
        phase_layer_agreeing: 0,
        aabb_min: aabb_min.map(|v| v + 0.0),
        aabb_max: aabb_max.map(|v| v + 0.0),
        framed: true,
        seat_offset: [0.0, 0.0],
        base_studs: None,
        seats_at_underside: false,
    })
}

pub fn model_lattice(
    instances: &[LatticeInstance],
    collides: impl FnMut([u32; 2], f64) -> bool,
) -> Result<ModelLattice, LatticeError> {
    model_lattice_by(instances, StudPhases::Exact, collides)
}

pub fn model_lattice_by(
    instances: &[LatticeInstance],
    phases: StudPhases,
    mut collides: impl FnMut([u32; 2], f64) -> bool,
) -> Result<ModelLattice, LatticeError> {
    if instances.is_empty() {
        return Err(LatticeError::NoInstances);
    }
    let [aabb_min, aabb_max] = instances_aabb(instances);
    let mut studs = PhaseLayers::new();
    let mut spans = PhaseSpans::new();
    for instance in instances {
        count_vertical(
            &mut studs,
            &mut spans,
            instance.matrix,
            instance.studs,
            phases,
        );
    }
    let underside = sixteenths(aabb_min[1]);
    let seats_at_underside =
        underside.is_some_and(|underside| every_part_at_underside_faces_down(instances, underside));
    let lattice = |layer_y: f64, phase: LayerPhase| ModelLattice {
        phase: phase.phase,
        phase_layer_y: layer_y + 0.0,
        phase_layer_votes: phase.votes,
        phase_layer_agreeing: phase.agreeing,
        aabb_min: aabb_min.map(|v| v + 0.0),
        aabb_max: aabb_max.map(|v| v + 0.0),
        framed: false,
        seat_offset: [0.0, 0.0],
        base_studs: None,
        seats_at_underside,
    };
    let standing = underside.and_then(|underside| stood_on(instances, underside));
    let Some((&layer, phases)) = studs.iter().next() else {
        return match standing {
            Some(receptors) if !collides(receptors.phase.phase, receptors.floor_y) => {
                Ok(lattice(receptors.floor_y, receptors.phase))
            }
            None if !underside.is_some_and(|underside| faces_down_at(instances, underside)) => {
                framed_by_origin(instances).ok_or(LatticeError::NoIntegerPhase)
            }
            _ => Err(LatticeError::NoIntegerPhase),
        };
    };
    let layer_y = layer as f64 / LAYER_KEY_SCALE;
    let stud = match majority(phases) {
        Ok(stud) => stud,
        Err(tied) => {
            return match standing {
                Some(receptors) if !collides(receptors.phase.phase, receptors.floor_y) => {
                    Ok(lattice(layer_y, receptors.phase))
                }
                _ => Err(LatticeError::TiedPhase {
                    layer_y,
                    phases: tied,
                }),
            };
        }
    };
    match standing {
        Some(receptors)
            if receptors.phase.phase != stud.phase
                && collides(stud.phase, receptors.floor_y)
                && !collides(receptors.phase.phase, receptors.floor_y) =>
        {
            Ok(lattice(layer_y, receptors.phase))
        }
        _ => {
            let base_studs = spans
                .get(&(layer, stud.phase))
                .and_then(|span| span.studs());
            Ok(ModelLattice {
                base_studs,
                ..lattice(layer_y, stud)
            })
        }
    }
}

pub fn lattice_receptors(extraction: &Extraction) -> Vec<LatticeReceptor> {
    published_faces(extraction)
        .iter()
        .map(|published| &published.face)
        .filter(|face| face.gender == Gender::Female)
        .filter_map(|face| {
            Some(LatticeReceptor {
                pose: AxisPose::of_face(face.sixteenths?, face.direction?)?,
                shape: SnapShape::of_face(face).ok()?,
            })
        })
        .collect()
}

pub fn origin_frame(instances: &[LatticeInstance]) -> Result<ModelLattice, LatticeError> {
    if instances.is_empty() {
        return Err(LatticeError::NoInstances);
    }
    let mut aabb_min = [f64::INFINITY; 3];
    let mut aabb_max = [f64::NEG_INFINITY; 3];
    for instance in instances {
        for corner in corners(instance.bounds_min, instance.bounds_max) {
            let p = instance.matrix.apply(corner);
            for axis in 0..3 {
                aabb_min[axis] = aabb_min[axis].min(p[axis]);
                aabb_max[axis] = aabb_max[axis].max(p[axis]);
            }
        }
    }
    Ok(ModelLattice {
        phase: ORIGIN_ON_CELL_CORNER,
        phase_layer_y: 0.0,
        phase_layer_votes: 0,
        phase_layer_agreeing: 0,
        aabb_min: aabb_min.map(|v| v + 0.0),
        aabb_max: aabb_max.map(|v| v + 0.0),
        framed: true,
        seat_offset: [0.0, 0.0],
        base_studs: None,
        seats_at_underside: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, y: f64, z: f64) -> Affine {
        Affine {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z],
        }
    }

    fn no_collision(_: [u32; 2], _: f64) -> bool {
        false
    }

    const UP: Vec3 = [0.0, 1.0, 0.0];
    const DOWN: Vec3 = [0.0, -1.0, 0.0];
    const NONE: [AxisPose; 0] = [];
    const BRICK_STUDS: [AxisPose; 2] = [
        AxisPose {
            origin: [-10.0, 24.0, 0.0],
            axis: UP,
        },
        AxisPose {
            origin: [10.0, 24.0, 0.0],
            axis: UP,
        },
    ];

    fn brick(matrix: &Affine) -> LatticeInstance<'_> {
        LatticeInstance {
            matrix,
            studs: &BRICK_STUDS,
            receptors: &NONE,
            bounds_min: [-20.0, 0.0, -10.0],
            bounds_max: [20.0, 28.0, 10.0],
        }
    }

    #[test]
    fn the_lowest_integer_stud_layer_decides_the_phase_over_a_larger_upper_layer() {
        let base = at(0.0, 0.0, 0.0);
        let upper = [at(5.0, 24.0, 0.0), at(45.0, 24.0, 0.0), at(85.0, 24.0, 0.0)];
        let mut instances = vec![brick(&base)];
        instances.extend(upper.iter().map(brick));
        let lattice = model_lattice(&instances, no_collision).expect("lattice");
        assert_eq!(lattice.phase, [10, 0]);
        assert_eq!(lattice.phase_layer_y, 24.0);
        assert_eq!(lattice.aabb_min, [-20.0, 0.0, -10.0]);
        assert_eq!(lattice.aabb_max, [105.0, 52.0, 10.0]);
    }

    #[test]
    fn the_base_stud_field_spans_the_lowest_layer_only_and_ignores_parts_that_reach_past_it() {
        let row = [at(0.0, 0.0, 0.0), at(40.0, 0.0, 0.0), at(80.0, 0.0, 20.0)];
        let pin = LatticeInstance {
            matrix: &row[0],
            studs: &NONE,
            receptors: &NONE,
            bounds_min: [-60.0, 0.0, -10.0],
            bounds_max: [-20.0, 8.0, 10.0],
        };
        let above = at(200.0, 24.0, 200.0);
        let mut instances: Vec<LatticeInstance> = row.iter().map(brick).collect();
        instances.push(pin);
        instances.push(brick(&above));
        let lattice = model_lattice(&instances, no_collision).expect("lattice");
        assert_eq!(
            (lattice.base_studs, lattice.aabb_min[0], lattice.aabb_max[0]),
            (Some([6, 2]), -60.0, 220.0)
        );
    }

    #[test]
    fn a_model_framed_by_what_it_stands_on_has_no_base_stud_field() {
        let origin = at(0.0, 0.0, 0.0);
        let hub = LatticeInstance {
            matrix: &origin,
            studs: &NONE,
            receptors: &NONE,
            bounds_min: [-10.0, 0.0, -10.0],
            bounds_max: [10.0, 20.0, 10.0],
        };
        let lattice = model_lattice(&[hub], no_collision).expect("lattice");
        assert_eq!((lattice.framed, lattice.base_studs), (true, None));
    }

    const HUB_STUDS: [AxisPose; 2] = [
        AxisPose {
            origin: [0.0, 0.0, -12.0],
            axis: [0.0, 0.0, -1.0],
        },
        AxisPose {
            origin: [0.0, 0.0, 12.0],
            axis: [0.0, 0.0, 1.0],
        },
    ];

    fn wheel(matrix: &Affine) -> LatticeInstance<'_> {
        LatticeInstance {
            matrix,
            studs: &HUB_STUDS,
            receptors: &NONE,
            bounds_min: [-9.0, -9.0, -12.0],
            bounds_max: [9.0, 9.0, 12.0],
        }
    }

    #[test]
    fn studs_off_the_vertical_never_phase_the_lattice_though_they_lie_lowest() {
        let wheels = [at(-27.0, 9.0, 40.0), at(33.0, 9.0, -40.0)];
        let body = at(5.0, 12.0, 0.0);
        let mut instances: Vec<LatticeInstance> = wheels.iter().map(wheel).collect();
        instances.push(brick(&body));
        let lattice = model_lattice(&instances, no_collision).expect("lattice");
        assert_eq!(lattice.phase, [15, 0]);
        assert_eq!(lattice.phase_layer_y, 36.0);
        assert_eq!(lattice.phase_layer_votes, 2);
    }

    #[test]
    fn downward_studs_phase_the_lattice_like_upward_ones() {
        let inverted = Affine {
            m: [
                1.0, 0.0, 0.0, 5.0, 0.0, -1.0, 0.0, 30.0, 0.0, 0.0, -1.0, 0.0,
            ],
        };
        let lattice = model_lattice(&[brick(&inverted)], no_collision).expect("lattice");
        assert_eq!(lattice.phase, [15, 0]);
        assert_eq!(lattice.phase_layer_y, 6.0);
    }

    #[test]
    fn a_tie_in_the_lowest_layer_is_an_error_not_a_guess() {
        let a = at(0.0, 0.0, 0.0);
        let b = at(5.0, 0.0, 0.0);
        let error = model_lattice(&[brick(&a), brick(&b)], no_collision).expect_err("tie");
        assert!(matches!(error, LatticeError::TiedPhase { .. }));
    }

    #[test]
    fn a_tied_stud_layer_takes_the_receptor_phase_where_it_seats_and_stays_an_error_where_it_does_not(
    ) {
        const ONE_BY_ONE_STUD: [AxisPose; 1] = [AxisPose {
            origin: [0.0, 8.0, 0.0],
            axis: UP,
        }];
        const ONE_BY_ONE_UNDERSIDE: [AxisPose; 1] = [AxisPose {
            origin: [0.0, 0.0, 0.0],
            axis: DOWN,
        }];
        let jumper = at(0.0, 0.0, 0.0);
        let plate = at(10.0, 0.0, 20.0);
        let instances = [
            one_by_two(&jumper, &CENTRE_STUD, &ONE_BY_TWO_UNDERSIDE),
            LatticeInstance {
                matrix: &plate,
                studs: &ONE_BY_ONE_STUD,
                receptors: &ONE_BY_ONE_UNDERSIDE,
                bounds_min: [-10.0, 0.0, -10.0],
                bounds_max: [10.0, 8.0, 10.0],
            },
        ];
        let seated = model_lattice(&instances, no_collision).expect("its receptors frame it");
        assert_eq!((seated.phase, seated.phase_layer_y), ([10, 0], 8.0));
        let refused = model_lattice(&instances, |_, _| true).expect_err("nothing seats");
        assert!(matches!(refused, LatticeError::TiedPhase { .. }));
    }

    const ONE_BY_TWO_UNDERSIDE: [AxisPose; 2] = [
        AxisPose {
            origin: [-10.0, 0.0, 0.0],
            axis: DOWN,
        },
        AxisPose {
            origin: [10.0, 0.0, 0.0],
            axis: DOWN,
        },
    ];
    const CENTRE_STUD: [AxisPose; 1] = [AxisPose {
        origin: [0.0, 8.0, 0.0],
        axis: UP,
    }];

    fn one_by_two<'a>(
        matrix: &'a Affine,
        studs: &'static [AxisPose],
        receptors: &'static [AxisPose],
    ) -> LatticeInstance<'a> {
        LatticeInstance {
            matrix,
            studs,
            receptors,
            bounds_min: [-20.0, 0.0, -10.0],
            bounds_max: [20.0, 8.0, 10.0],
        }
    }

    #[test]
    fn a_part_without_studs_takes_its_phase_and_height_from_the_receptors_it_stands_on() {
        let tile = at(0.0, 0.0, 0.0);
        let mut seen = Vec::new();
        let lattice = model_lattice(
            &[one_by_two(&tile, &NONE, &ONE_BY_TWO_UNDERSIDE)],
            |phase, floor_y| {
                seen.push((phase, floor_y));
                false
            },
        )
        .expect("the tile stands on its two receptors");
        assert_eq!(lattice.phase, [10, 0]);
        assert_eq!(lattice.phase_layer_y, 0.0);
        assert_eq!(
            (lattice.phase_layer_votes, lattice.phase_layer_agreeing),
            (2, 2)
        );
        assert_eq!(seen, vec![([10, 0], 0.0)]);
    }

    #[test]
    fn a_part_without_studs_whose_receptor_frame_collides_with_a_stud_field_gets_no_lattice() {
        let tile = at(0.0, 0.0, 0.0);
        let error = model_lattice(
            &[one_by_two(&tile, &NONE, &ONE_BY_TWO_UNDERSIDE)],
            |_, _| true,
        )
        .expect_err("no frame seats");
        assert_eq!(error, LatticeError::NoIntegerPhase);
    }

    #[test]
    fn a_part_keeps_its_stud_phase_wherever_that_phase_seats_on_a_stud_field() {
        let jumper = at(0.0, 0.0, 0.0);
        let instances = [one_by_two(&jumper, &CENTRE_STUD, &ONE_BY_TWO_UNDERSIDE)];
        let seats = model_lattice(&instances, no_collision).expect("lattice");
        let both_collide = model_lattice(&instances, |_, _| true).expect("lattice");
        assert_eq!((seats.phase, seats.phase_layer_y), ([0, 0], 8.0));
        assert_eq!(
            (both_collide.phase, both_collide.phase_layer_y),
            ([0, 0], 8.0)
        );
    }

    #[test]
    fn a_part_takes_its_receptor_phase_where_only_that_phase_seats_and_keeps_its_stud_height() {
        let jumper = at(0.0, 0.0, 0.0);
        let lattice = model_lattice(
            &[one_by_two(&jumper, &CENTRE_STUD, &ONE_BY_TWO_UNDERSIDE)],
            |phase, _| phase == [0, 0],
        )
        .expect("the jumper seats on its receptors");
        assert_eq!(lattice.phase, [10, 0]);
        assert_eq!(lattice.phase_layer_y, 8.0);
    }

    #[test]
    fn receptors_that_point_up_or_lie_above_the_underside_never_stand_and_leave_the_part_framed_by_its_own_origin(
    ) {
        const UPWARD: [AxisPose; 2] = [
            AxisPose {
                origin: [-10.0, 0.0, 0.0],
                axis: UP,
            },
            AxisPose {
                origin: [10.0, 0.0, 0.0],
                axis: UP,
            },
        ];
        const RAISED: [AxisPose; 2] = [
            AxisPose {
                origin: [-10.0, 4.0, 0.0],
                axis: DOWN,
            },
            AxisPose {
                origin: [10.0, 4.0, 0.0],
                axis: DOWN,
            },
        ];
        let tile = at(0.0, 0.0, 0.0);
        for receptors in [&UPWARD, &RAISED] {
            let lattice = model_lattice(&[one_by_two(&tile, &NONE, receptors)], no_collision)
                .expect("nothing stands, so its own origin frames it");
            assert_eq!(
                (lattice.framed, lattice.phase, lattice.phase_layer_votes),
                (true, ORIGIN_ON_CELL_CORNER, 0)
            );
        }
    }

    const PIN_ENDS: [AxisPose; 2] = [
        AxisPose {
            origin: [0.0, 0.0, 0.0],
            axis: [1.0, 0.0, 0.0],
        },
        AxisPose {
            origin: [0.0, 0.0, 0.0],
            axis: [-1.0, 0.0, 0.0],
        },
    ];

    fn pin(matrix: &Affine) -> LatticeInstance<'_> {
        LatticeInstance {
            matrix,
            studs: &NONE,
            receptors: &NONE,
            bounds_min: [-16.0, -6.3, -6.3],
            bounds_max: [16.0, 6.3, 6.3],
        }
    }

    #[test]
    fn a_part_with_no_upright_stud_and_no_receptor_facing_down_is_framed_by_its_own_origin_wherever_it_lies(
    ) {
        for (x, y, z) in [(0.0, 0.0, 0.0), (3.0, 6.0, -10.0), (0.0625, 0.5, 7.0)] {
            let matrix = at(x, y, z);
            let lattice = model_lattice(&[pin(&matrix)], |_, _| true).expect("framed");
            assert_eq!(
                (
                    lattice.framed,
                    lattice.phase,
                    lattice.phase_layer_y,
                    lattice.phase_layer_votes
                ),
                (true, ORIGIN_ON_CELL_CORNER, 0.0, 0)
            );
            assert_eq!(lattice.aabb_min, [x - 16.0, y - 6.3, z - 6.3]);
        }
    }

    #[test]
    fn studs_lying_on_their_side_frame_nothing_but_a_single_upright_stud_off_every_phase_still_refuses(
    ) {
        let side = at(0.0, 0.0, 0.0);
        let instance = LatticeInstance {
            studs: &PIN_ENDS,
            ..pin(&side)
        };
        assert!(
            model_lattice(&[instance], no_collision)
                .expect("framed")
                .framed
        );
        const OFF_PHASE: [AxisPose; 1] = [AxisPose {
            origin: [0.5, 6.3, 0.0],
            axis: UP,
        }];
        let instance = LatticeInstance {
            studs: &OFF_PHASE,
            ..pin(&side)
        };
        assert_eq!(
            model_lattice(&[instance], no_collision),
            Err(LatticeError::NoIntegerPhase)
        );
    }

    #[test]
    fn receptors_that_share_a_spot_stand_on_one_stud_and_vote_once() {
        const A_SOCKET_AROUND_A_BORE_BESIDE_TWO_RECEPTORS: [AxisPose; 4] = [
            AxisPose {
                origin: [-10.0, 0.0, 0.0],
                axis: DOWN,
            },
            AxisPose {
                origin: [10.0, 0.0, 0.0],
                axis: DOWN,
            },
            AxisPose {
                origin: [0.0, 0.0, 10.0],
                axis: DOWN,
            },
            AxisPose {
                origin: [0.0, 0.0, 10.0],
                axis: DOWN,
            },
        ];
        let tile = at(0.0, 0.0, 0.0);
        let instances = [one_by_two(
            &tile,
            &NONE,
            &A_SOCKET_AROUND_A_BORE_BESIDE_TWO_RECEPTORS,
        )];
        let lattice = model_lattice(&instances, no_collision)
            .expect("two spots outvote the one spot two receptors share");
        assert_eq!(lattice.phase, [10, 0]);
        assert_eq!(
            (lattice.phase_layer_votes, lattice.phase_layer_agreeing),
            (3, 2)
        );
    }

    #[test]
    fn receptors_facing_down_at_the_underside_that_tie_refuse_rather_than_frame() {
        const TIED: [AxisPose; 2] = [
            AxisPose {
                origin: [-10.0, 0.0, 0.0],
                axis: DOWN,
            },
            AxisPose {
                origin: [5.0, 0.0, 0.0],
                axis: DOWN,
            },
        ];
        let tile = at(0.0, 0.0, 0.0);
        assert_eq!(
            model_lattice(&[one_by_two(&tile, &NONE, &TIED)], no_collision),
            Err(LatticeError::NoIntegerPhase)
        );
    }

    #[test]
    fn a_receptor_stands_when_it_and_the_underside_identify_to_one_sixteenth_and_reports_it_exactly_and_otherwise_the_part_is_framed(
    ) {
        let identified = |box_y: f64, receptor_y: f64| {
            let receptors = [AxisPose {
                origin: [10.0, receptor_y, 10.0],
                axis: DOWN,
            }];
            let matrix = at(0.0, 0.0, 0.0);
            let instance = LatticeInstance {
                matrix: &matrix,
                studs: &NONE,
                receptors: &receptors,
                bounds_min: [0.0, box_y, 0.0],
                bounds_max: [20.0, box_y + 8.0, 20.0],
            };
            model_lattice(&[instance], no_collision)
                .map(|lattice| (!lattice.framed).then_some(lattice.phase_layer_y))
        };
        assert_eq!(identified(0.0625, 0.0625), Ok(Some(0.0625)));
        assert_eq!(identified(8.0625, 8.0625), Ok(Some(8.0625)));
        assert_eq!(identified(-0.0004, 0.0004), Ok(Some(0.0)));
        assert_eq!(identified(23.9995, 24.0), Ok(Some(24.0)));
        assert_eq!(identified(0.0, 0.0625), Ok(None));
        assert_eq!(identified(0.0, 0.03), Ok(None));
    }

    #[test]
    fn receptors_that_tie_on_the_underside_leave_the_phase_to_the_lowest_studs() {
        const ONE_BY_ONE_UNDERSIDE: [AxisPose; 1] = [AxisPose {
            origin: [0.0, 0.0, 0.0],
            axis: DOWN,
        }];
        let tiles = [at(0.0, 0.0, 0.0), at(25.0, 0.0, 0.0)];
        let mut instances: Vec<LatticeInstance> = tiles
            .iter()
            .map(|matrix| LatticeInstance {
                matrix,
                studs: &NONE,
                receptors: &ONE_BY_ONE_UNDERSIDE,
                bounds_min: [-10.0, 0.0, -10.0],
                bounds_max: [10.0, 8.0, 10.0],
            })
            .collect();
        let plate = at(0.0, 8.0, 0.0);
        const PLATE_STUDS: [AxisPose; 2] = [
            AxisPose {
                origin: [-10.0, 8.0, 0.0],
                axis: UP,
            },
            AxisPose {
                origin: [10.0, 8.0, 0.0],
                axis: UP,
            },
        ];
        instances.push(one_by_two(&plate, &PLATE_STUDS, &NONE));
        let lattice = model_lattice(&instances, |_, _| true).expect("the plate's studs phase it");
        assert_eq!(lattice.phase, [10, 0]);
        assert_eq!(lattice.phase_layer_y, 16.0);
    }

    #[test]
    fn a_seat_offset_counts_studs_within_the_identification_residual_as_one_phase_and_no_further() {
        let offset = |gap: f64| {
            let a = at(0.3, 0.0, 0.0);
            let b = at(0.3 + gap, 0.0, 40.0);
            seat_offset(&[brick(&a), brick(&b)])
        };
        let identified = offset(0.0005).expect("one phase");
        assert!((identified[0] + 0.3).abs() < 1e-12 && identified[1] == 0.0);
        assert_eq!(offset(0.0006), None);
    }

    #[test]
    fn a_model_already_on_whole_ldu_phases_needs_no_seat_offset() {
        let a = at(5.0, 0.0, 0.0);
        let b = at(45.0, 24.0, 0.0);
        assert_eq!(seat_offset(&[brick(&a), brick(&b)]), None);
    }

    #[test]
    fn a_face_direction_names_a_signed_axis_and_its_origin_counts_sixteenths() {
        assert_eq!(
            AxisPose::of_face([-160, -128, 8], 3),
            Some(AxisPose {
                origin: [-10.0, -8.0, 0.5],
                axis: DOWN,
            })
        );
        assert_eq!(
            AxisPose::of_face([0, 0, 0], 4).map(|face| face.axis),
            Some([0.0, 0.0, 1.0])
        );
        assert_eq!(AxisPose::of_face([0, 0, 0], 6), None);
    }
}
