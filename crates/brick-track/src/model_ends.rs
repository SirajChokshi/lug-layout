use std::cmp::Reverse;
use std::f64::consts::SQRT_2;

use brick_math::identify::{IDENTIFY_ACCEPTED_LDU, IDENTIFY_LDU, JOIN_REPRESENTATION_EPSILON_LDU};
use brick_math::trig::{atan2, cos, planar_length, sin};
use brick_math::units::{PLATE_LDU, STUD_LDU};
use brick_math::zeta16::{
    add, attach_pose16, compose_pose16, direction, find_representation, inverse_pose16, js_round,
    normalize_heading, step_radians, subtract, to_studs, PlaneStuds, Pose16, Zeta16, COEFFICIENTS,
    HALF_TURN, ORDER, ZERO,
};
use rustc_hash::FxHashMap;

use crate::network::{EndPose, Member, TrackNetwork, WidePose, NO_INSTANCE, WORLD_FRAME};

pub type Transform = [f64; 12];

const STUD: f64 = STUD_LDU as f64;
const PLATE: f64 = PLATE_LDU as f64;
const UNROUNDED_TOLERANCE_LDU: f64 = JOIN_REPRESENTATION_EPSILON_LDU;
const RESIDUAL_LIMIT: f64 = IDENTIFY_ACCEPTED_LDU / STUD;
const ROTATION_RESIDUAL: f64 = IDENTIFY_ACCEPTED_LDU;
const PAIRED_REACH: f64 = 2.0 * RESIDUAL_LIMIT;
const NEAR_MISS_RADIUS: f64 = 4.0;
const AGREEING_OFF_LATTICE: u32 = 2;
const QUARTER_AXIS: usize = COEFFICIENTS / 2;
pub const WORLD_RUN: i32 = -1;
pub const NO_PIECE: i32 = -1;
pub const DUPLICATE_PIECE: i32 = -2;

#[derive(Clone, Debug, PartialEq)]
pub struct CatalogPiece {
    pub connectors: Vec<Pose16>,
    pub offset: PlaneStuds,
    pub half_steps: i64,
    local: Vec<[f64; 4]>,
}

impl CatalogPiece {
    pub fn new(connectors: Vec<Pose16>, part_x: f64, part_z: f64, half_steps: i64) -> Self {
        let half_step = step_radians() / 2.0;
        let offset = PlaneStuds {
            x: part_x / STUD,
            z: part_z / STUD,
        };
        let to_part = -(half_steps as f64) * half_step;
        let local = connectors
            .iter()
            .map(|pose| {
                let exact = to_studs(&pose.position);
                let at = rotated(exact.x - offset.x, exact.z - offset.z, to_part);
                let facing = direction(pose.heading);
                let facing = rotated(facing.x, facing.z, to_part);
                [at.0, at.1, facing.0, facing.1]
            })
            .collect();
        CatalogPiece {
            connectors,
            offset,
            half_steps,
            local,
        }
    }
}

fn rotated(x: f64, z: f64, radians: f64) -> (f64, f64) {
    let (c, s) = (cos(radians), sin(radians));
    (c * x - s * z, s * x + c * z)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TrackInstance {
    pub piece: i32,
    pub owner: i32,
    pub bottom: f64,
    pub matrix: Transform,
    pub origin: u32,
    pub subpart: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Uncertified {
    NotFlat = 0,
    NoAnchor = 1,
    OverLimit = 2,
    Contradiction = 3,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CertifiedPiece {
    pub catalog: u32,
    pub placement: Pose16,
    pub y_plates: i32,
    pub instance: i32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct HeldPiece {
    pub ends: Vec<Pose16>,
    pub y_plates: i32,
    pub run: i32,
    pub instance: i32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OpenEnd {
    pub pose: Pose16,
    pub y_plates: i32,
    pub instance: i32,
    pub connector: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub pieces: Vec<CertifiedPiece>,
    pub origin: PlaneStuds,
    pub window: [f64; 4],
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelTrackEnds {
    pub pieces: Vec<CertifiedPiece>,
    pub open: Vec<OpenEnd>,
    pub held: Vec<HeldPiece>,
    pub runs: Vec<Run>,
    pub uncertified: Vec<(u32, Uncertified)>,
    pub sources: Vec<(u32, i32)>,
}

#[derive(Clone, Debug)]
struct Candidate {
    instance: i32,
    catalog: u32,
    piece: usize,
    source: u32,
    heading: i64,
    plates: i32,
    placement: PlaneStuds,
    ends: Vec<[f64; 4]>,
}

fn lies_flat(m: &Transform) -> bool {
    m[1] == 0.0 && m[4] == 0.0 && m[5] == 1.0 && m[6] == 0.0 && m[9] == 0.0
}

fn exact_turn(m: &Transform, piece: &CatalogPiece) -> Option<(i64, f64, f64)> {
    let step = step_radians();
    let half = step / 2.0;
    let radians = atan2(m[8], m[0]) - piece.half_steps as f64 * half;
    let heading = normalize_heading(js_round(radians / step) as i64);
    let turn = heading as f64 * step + piece.half_steps as f64 * half;
    let (c, s) = (cos(turn), sin(turn));
    let residuals = [m[0] - c, m[2] + s, m[8] - s, m[10] - c];
    residuals
        .iter()
        .all(|r| r.abs() <= ROTATION_RESIDUAL)
        .then_some((heading, c, s))
}

fn candidate_of(
    instance: &TrackInstance,
    index: usize,
    piece: &CatalogPiece,
) -> Result<Candidate, Uncertified> {
    let m = &instance.matrix;
    let plates = (m[7] + instance.bottom) / PLATE;
    if !lies_flat(m) || !(plates.is_finite() && plates.trunc() == plates) {
        return Err(Uncertified::NotFlat);
    }
    let (heading, c, s) = exact_turn(m, piece).ok_or(Uncertified::OverLimit)?;
    let facing = direction(heading);
    let (ox, oz) = (piece.offset.x, piece.offset.z);
    let placement = PlaneStuds {
        x: m[3] / STUD - (facing.x * ox - facing.z * oz),
        z: m[11] / STUD - (facing.z * ox + facing.x * oz),
    };
    let ends = piece
        .local
        .iter()
        .map(|&[x, z, dx, dz]| {
            [
                c * x - s * z + m[3] / STUD,
                s * x + c * z + m[11] / STUD,
                c * dx - s * dz,
                s * dx + c * dz,
            ]
        })
        .collect();
    Ok(Candidate {
        instance: instance.owner,
        source: 0,
        catalog: instance.piece as u32,
        piece: index,
        heading,
        plates: plates as i32,
        placement,
        ends,
    })
}

fn within(dx: f64, dz: f64) -> bool {
    dx.abs() <= RESIDUAL_LIMIT && dz.abs() <= RESIDUAL_LIMIT
}

fn lattice(x: f64, z: f64) -> Zeta16 {
    let mut out = ZERO;
    out[0] = x as i64;
    out[QUARTER_AXIS] = z as i64;
    out
}

fn is_lattice(pose: &Pose16) -> bool {
    normalize_heading(pose.heading) % (ORDER / 4) == 0
        && pose
            .position
            .iter()
            .enumerate()
            .all(|(power, &c)| power % 4 == 0 || c == 0)
}

struct Scene<'a> {
    catalog: &'a [CatalogPiece],
    candidates: Vec<Candidate>,
    cells: FxHashMap<(i64, i64), Vec<(usize, usize)>>,
}

impl Scene<'_> {
    fn connectors(&self, i: usize) -> &[Pose16] {
        &self.catalog[self.candidates[i].piece].connectors
    }

    fn within(&self, x: f64, z: f64, radius: f64, visit: &mut dyn FnMut(usize, usize)) {
        let (cx, cz) = (x.floor(), z.floor());
        let reach = radius.ceil() as i64;
        for dx in -reach..=reach {
            for dz in -reach..=reach {
                let Some(cell) = self.cells.get(&(cx as i64 + dx, cz as i64 + dz)) else {
                    continue;
                };
                for &(i, c) in cell {
                    let e = self.candidates[i].ends[c];
                    if planar_length(e[0] - x, e[1] - z) <= radius {
                        visit(i, c);
                    }
                }
            }
        }
    }

    fn near(&self, x: f64, z: f64, visit: &mut dyn FnMut(usize, usize)) {
        self.within(x, z, SQRT_2 * PAIRED_REACH, &mut |i, c| {
            let e = self.candidates[i].ends[c];
            if (e[0] - x).abs() <= PAIRED_REACH && (e[1] - z).abs() <= PAIRED_REACH {
                visit(i, c);
            }
        });
    }

    fn ends_match(&self, i: usize, placement: &Pose16) -> bool {
        let candidate = &self.candidates[i];
        self.connectors(i).iter().enumerate().all(|(c, connector)| {
            let end = compose_pose16(placement, connector);
            let at = to_studs(&end.position);
            let facing = direction(end.heading);
            let e = candidate.ends[c];
            within(e[0] - at.x, e[1] - at.z) && within(e[2] - facing.x, e[3] - facing.z)
        })
    }

    fn printed_at(&self, i: usize, position: &Zeta16) -> bool {
        let (at, printed) = (to_studs(position), self.candidates[i].placement);
        let near = |a: f64, b: f64| (a - b).abs() * STUD <= UNROUNDED_TOLERANCE_LDU;
        near(at.x, printed.x) && near(at.z, printed.z)
    }

    fn seat(&self, i: usize) -> Option<Pose16> {
        let candidate = &self.candidates[i];
        let origin = [candidate.placement.x, candidate.placement.z];
        let ends = candidate.ends.iter().map(|&[x, z, ..]| [x, z]);
        let mut points = std::iter::once(&Pose16::IDENTITY)
            .chain(self.connectors(i))
            .zip(std::iter::once(origin).chain(ends));
        points.find_map(|(point, [x, z])| {
            let (stud_x, stud_z) = (js_round(x), js_round(z));
            let heading = candidate.heading + point.heading;
            let stud = Pose16::new(lattice(stud_x, stud_z), heading);
            let seated = is_lattice(&stud) && within(x - stud_x, z - stud_z);
            seated.then(|| compose_pose16(&stud, &inverse_pose16(point)))
        })
    }

    fn anchor(&self, i: usize) -> Option<(Pose16, bool)> {
        if let Some(seat) = self.seat(i) {
            return Some((seat, true));
        }
        let candidate = &self.candidates[i];
        let (x, z) = (
            js_round(candidate.placement.x),
            js_round(candidate.placement.z),
        );
        let field = find_representation(
            candidate.placement.x - x,
            candidate.placement.z - z,
            UNROUNDED_TOLERANCE_LDU / STUD,
        )?;
        if field.solution_count != 1 || field.residual * STUD > IDENTIFY_LDU {
            return None;
        }
        Some((
            Pose16::new(add(&lattice(x, z), &field.coefficients), candidate.heading),
            false,
        ))
    }
}

struct Certified {
    placements: Vec<Option<Pose16>>,
    ambiguous: Vec<bool>,
    over_limit: Vec<bool>,
}

fn implied(scene: &Scene<'_>, state: &mut Certified, i: usize) -> Vec<Pose16> {
    let mut options = Vec::new();
    let candidate = scene.candidates[i].clone();
    let connectors = scene.connectors(i).to_vec();
    for (c, connector) in connectors.iter().enumerate() {
        let e = candidate.ends[c];
        let mut found = Vec::new();
        scene.near(e[0], e[1], &mut |j, d| found.push((j, d)));
        for (j, d) in found {
            let other = &scene.candidates[j];
            let Some(at) = state.placements[j] else {
                continue;
            };
            if j == i || other.plates != candidate.plates {
                continue;
            }
            let theirs = scene.connectors(j)[d];
            let end = compose_pose16(&at, &theirs);
            if normalize_heading(candidate.heading + connector.heading - end.heading) != HALF_TURN {
                continue;
            }
            let option = attach_pose16(connector, &end);
            if !scene.ends_match(i, &option) {
                state.over_limit[i] = true;
                continue;
            }
            if !options.contains(&option) {
                options.push(option);
            }
        }
    }
    options
}

fn spread(scene: &Scene<'_>, state: &mut Certified, from: usize) -> Vec<usize> {
    let mut group = vec![from];
    let mut queue = vec![from];
    while let Some(j) = queue.pop() {
        let placed = scene.candidates[j].clone();
        for e in &placed.ends {
            let mut found = Vec::new();
            scene.near(e[0], e[1], &mut |i, _| found.push(i));
            for i in found {
                if state.placements[i].is_some() || state.ambiguous[i] {
                    continue;
                }
                let options = implied(scene, state, i);
                if options.len() > 1 {
                    state.ambiguous[i] = true;
                }
                if options.len() != 1 {
                    continue;
                }
                state.placements[i] = Some(options[0]);
                group.push(i);
                queue.push(i);
            }
        }
    }
    group
}

struct Vote {
    shift: Zeta16,
    seated: bool,
    spots: u32,
    anchors: u32,
    exact: bool,
}

impl Vote {
    fn settles(&self) -> bool {
        self.seated && self.exact
    }

    fn weight(&self) -> (bool, bool, u32) {
        let votes = if self.exact { self.anchors } else { self.spots };
        (self.seated, self.settles(), votes)
    }
}

fn settle(
    scene: &Scene<'_>,
    state: &mut Certified,
    anchors: &[Option<(Pose16, bool)>],
    uncorroborated: &mut [bool],
    group: &[usize],
    before: (Vec<bool>, Vec<bool>),
) {
    let mut votes: Vec<Vote> = Vec::new();
    let mut heard: Vec<(Zeta16, Zeta16)> = Vec::new();
    for &i in group {
        let (Some((anchor, seated)), Some(placed)) = (anchors[i], state.placements[i]) else {
            continue;
        };
        if anchor.heading != placed.heading {
            continue;
        }
        let shift = subtract(&anchor.position, &placed.position);
        let mut spot = anchor.position;
        spot[0] = 0;
        spot[QUARTER_AXIS] = 0;
        let new_spot = u32::from(seated || !heard.contains(&(shift, spot)));
        heard.push((shift, spot));
        match votes.iter_mut().find(|vote| vote.shift == shift) {
            Some(vote) => {
                vote.seated |= seated;
                vote.spots += new_spot;
                vote.anchors += 1;
            }
            None => votes.push(Vote {
                shift,
                seated,
                spots: new_spot,
                anchors: 1,
                exact: false,
            }),
        }
    }
    let whole_run = state.over_limit == before.1;
    for vote in &mut votes {
        let printed = |&i: &usize| {
            state.placements[i]
                .is_none_or(|placed| scene.printed_at(i, &add(&placed.position, &vote.shift)))
        };
        vote.exact = whole_run && group.iter().all(printed);
    }
    votes.sort_by_key(|vote| Reverse(vote.weight()));
    let tied = votes
        .get(1)
        .is_some_and(|vote| vote.weight() == votes[0].weight());
    let settled = votes.first().is_some_and(Vote::settles);
    let rivals: Vec<Zeta16> = votes
        .iter()
        .skip(1)
        .filter(|vote| vote.settles() || (!settled && (vote.seated || vote.exact)))
        .map(|vote| subtract(&vote.shift, &votes[0].shift))
        .collect();
    let winner = votes.first().filter(|vote| {
        vote.seated || (vote.weight().2 >= AGREEING_OFF_LATTICE && !tied && rivals.is_empty())
    });
    let Some(winner) = winner else {
        state.ambiguous = before.0;
        state.over_limit = before.1;
        for &i in group {
            state.placements[i] = None;
            uncorroborated[i] = true;
        }
        return;
    };
    for &i in group {
        let moved = match state.placements[i] {
            Some(placed) if !tied => Some(Pose16::new(
                add(&placed.position, &winner.shift),
                placed.heading,
            )),
            _ => None,
        };
        let unique = moved.is_some_and(|moved| {
            scene.ends_match(i, &moved)
                && !rivals.iter().any(|rival| {
                    scene.ends_match(i, &Pose16::new(add(&moved.position, rival), moved.heading))
                })
        });
        state.placements[i] = if unique { moved } else { None };
        if !unique {
            state.ambiguous[i] = true;
        }
    }
}

fn misses_certified(scene: &Scene<'_>, state: &Certified, i: usize) -> bool {
    let candidate = &scene.candidates[i];
    let mut missed = false;
    for e in &candidate.ends {
        scene.within(e[0], e[1], NEAR_MISS_RADIUS, &mut |j, d| {
            let other = &scene.candidates[j];
            let Some(at) = state.placements[j] else {
                return;
            };
            if j == i || other.plates != candidate.plates {
                return;
            }
            let theirs = scene.connectors(j)[d];
            let facing = direction(compose_pose16(&at, &theirs).heading);
            if e[2] * facing.x + e[3] * facing.z < 0.0 {
                missed = true;
            }
        });
    }
    missed
}

fn certify(scene: &Scene<'_>) -> (Vec<Result<Pose16, Uncertified>>, Vec<bool>) {
    let n = scene.candidates.len();
    let mut state = Certified {
        placements: vec![None; n],
        ambiguous: vec![false; n],
        over_limit: vec![false; n],
    };
    let mut uncorroborated = vec![false; n];
    let mut anchors = Vec::with_capacity(n);
    for (i, over) in state.over_limit.iter_mut().enumerate() {
        match scene.anchor(i) {
            Some((pose, seated)) if scene.ends_match(i, &pose) => {
                anchors.push(Some((pose, seated)))
            }
            Some(_) => {
                *over = true;
                anchors.push(None);
            }
            None => anchors.push(None),
        }
    }
    let mut seated_first: Vec<usize> = (0..n).filter(|&i| anchors[i].is_some()).collect();
    seated_first.sort_by_key(|&i| !anchors[i].is_some_and(|a| a.1));
    for a in seated_first {
        if state.placements[a].is_some() || state.ambiguous[a] || uncorroborated[a] {
            continue;
        }
        let before = (state.ambiguous.clone(), state.over_limit.clone());
        state.placements[a] = anchors[a].map(|anchor| anchor.0);
        let group = spread(scene, &mut state, a);
        settle(
            scene,
            &mut state,
            &anchors,
            &mut uncorroborated,
            &group,
            before,
        );
    }
    let mut unanchored_only = vec![false; n];
    let mut outcomes = Vec::with_capacity(n);
    for i in 0..n {
        let Some(placement) = state.placements[i] else {
            outcomes.push(Err(if state.ambiguous[i] {
                Uncertified::Contradiction
            } else if state.over_limit[i] {
                Uncertified::OverLimit
            } else {
                unanchored_only[i] = true;
                if misses_certified(scene, &state, i) {
                    Uncertified::OverLimit
                } else {
                    Uncertified::NoAnchor
                }
            }));
            continue;
        };
        let agreed = implied(scene, &mut state, i)
            .iter()
            .all(|o| *o == placement);
        outcomes.push(if agreed {
            Ok(placement)
        } else {
            Err(Uncertified::Contradiction)
        });
    }
    (outcomes, unanchored_only)
}

struct RunFrame {
    members: Vec<usize>,
    relative: Vec<Pose16>,
    origin: PlaneStuds,
    window: [f64; 4],
}

fn run_frames(scene: &Scene<'_>, eligible: &[bool]) -> (Vec<RunFrame>, Vec<bool>) {
    let n = scene.candidates.len();
    let mut partners: Vec<Vec<Vec<(usize, usize)>>> = Vec::with_capacity(n);
    for (i, &open) in eligible.iter().enumerate() {
        let candidate = &scene.candidates[i];
        let mut ends = Vec::new();
        for (c, connector) in scene.connectors(i).iter().enumerate() {
            let mut found = Vec::new();
            if open {
                let e = candidate.ends[c];
                let facing = normalize_heading(candidate.heading + connector.heading);
                scene.near(e[0], e[1], &mut |j, d| {
                    let other = &scene.candidates[j];
                    if j == i || !eligible[j] || other.plates != candidate.plates {
                        return;
                    }
                    let theirs = scene.connectors(j)[d];
                    if normalize_heading(facing - other.heading - theirs.heading) == HALF_TURN {
                        found.push((j, d));
                    }
                });
            }
            ends.push(found);
        }
        partners.push(ends);
    }
    let mut contradicted = vec![false; n];
    for (i, ends) in partners.iter().enumerate() {
        for end in ends {
            if end.len() <= 1 {
                continue;
            }
            contradicted[i] = true;
            for &(j, _) in end {
                contradicted[j] = true;
            }
        }
    }
    let mut relative: Vec<Option<Pose16>> = vec![None; n];
    let mut runs = Vec::new();
    for r in 0..n {
        if !eligible[r] || relative[r].is_some() {
            continue;
        }
        relative[r] = Some(Pose16::new(ZERO, scene.candidates[r].heading));
        let mut members = vec![r];
        let mut consistent = true;
        let mut q = 0;
        while q < members.len() {
            let i = members[q];
            q += 1;
            let Some(at) = relative[i] else { continue };
            for (c, connector) in scene.connectors(i).to_vec().iter().enumerate() {
                for &(j, d) in &partners[i][c] {
                    let theirs = scene.connectors(j)[d];
                    let implied = attach_pose16(&theirs, &compose_pose16(&at, connector));
                    match relative[j] {
                        None => {
                            relative[j] = Some(implied);
                            members.push(j);
                        }
                        Some(known) if known != implied => consistent = false,
                        Some(_) => {}
                    }
                }
            }
        }
        if members.len() < 2 {
            continue;
        }
        let (mut low_x, mut high_x) = (f64::NEG_INFINITY, f64::INFINITY);
        let (mut low_z, mut high_z) = (f64::NEG_INFINITY, f64::INFINITY);
        for &i in &members {
            let Some(at) = relative[i] else { continue };
            let offset = to_studs(&at.position);
            let p = scene.candidates[i].placement;
            low_x = low_x.max(p.x - offset.x - RESIDUAL_LIMIT);
            high_x = high_x.min(p.x - offset.x + RESIDUAL_LIMIT);
            low_z = low_z.max(p.z - offset.z - RESIDUAL_LIMIT);
            high_z = high_z.min(p.z - offset.z + RESIDUAL_LIMIT);
        }
        let fits = low_x <= high_x && low_z <= high_z;
        if !consistent || !fits || members.iter().any(|&i| contradicted[i]) {
            for &i in &members {
                contradicted[i] = true;
            }
            continue;
        }
        runs.push(RunFrame {
            relative: members
                .iter()
                .map(|&i| relative[i].unwrap_or(Pose16::IDENTITY))
                .collect(),
            members,
            origin: PlaneStuds {
                x: (low_x + high_x) / 2.0,
                z: (low_z + high_z) / 2.0,
            },
            window: [low_x, high_x, low_z, high_z],
        });
    }
    (runs, contradicted)
}

fn open_ends(held: &[HeldPiece]) -> Vec<OpenEnd> {
    let mut among = TrackNetwork::new();
    let mut ends = Vec::new();
    for piece in held {
        let frame = if piece.run == WORLD_RUN {
            WORLD_FRAME
        } else {
            (piece.run + 1) as u32
        };
        for (connector, pose) in piece.ends.iter().enumerate() {
            let member = Member {
                owner: 0,
                piece: ends.len() as u32,
            };
            let _ = among.insert(
                member,
                NO_INSTANCE,
                &[EndPose {
                    pose: WidePose::of(pose),
                    y_plates: piece.y_plates,
                    frame,
                }],
            );
            ends.push((*pose, piece, connector as u32));
        }
    }
    ends.iter()
        .enumerate()
        .filter(|&(k, (_, piece, _))| {
            piece.run == WORLD_RUN
                && among
                    .partner(
                        Member {
                            owner: 0,
                            piece: k as u32,
                        },
                        0,
                    )
                    .is_none()
        })
        .map(|(_, &(pose, piece, connector))| OpenEnd {
            pose,
            y_plates: piece.y_plates,
            instance: piece.instance,
            connector,
        })
        .collect()
}

pub fn model_track_ends(catalog: &[CatalogPiece], instances: &[TrackInstance]) -> ModelTrackEnds {
    let mut candidates = Vec::new();
    let mut out = ModelTrackEnds::default();
    let mut counted = 0u32;
    for instance in instances {
        if instance.piece == NO_PIECE {
            continue;
        }
        let source = counted;
        counted += 1;
        if instance.piece == DUPLICATE_PIECE {
            out.uncertified.push((source, Uncertified::Contradiction));
            continue;
        }
        let index = instance.piece as usize;
        let Some(piece) = catalog.get(index) else {
            continue;
        };
        match candidate_of(instance, index, piece) {
            Ok(mut candidate) => {
                candidate.source = source;
                candidates.push(candidate);
            }
            Err(reason) => out.uncertified.push((source, reason)),
        }
    }
    let mut cells: FxHashMap<(i64, i64), Vec<(usize, usize)>> = FxHashMap::default();
    for (i, candidate) in candidates.iter().enumerate() {
        for (c, e) in candidate.ends.iter().enumerate() {
            cells
                .entry((e[0].floor() as i64, e[1].floor() as i64))
                .or_default()
                .push((i, c));
        }
    }
    let scene = Scene {
        catalog,
        candidates,
        cells,
    };
    let (outcomes, unanchored_only) = certify(&scene);
    let (runs, contradicted) = run_frames(&scene, &unanchored_only);
    let mut in_run = vec![false; scene.candidates.len()];
    for run in &runs {
        for &i in &run.members {
            in_run[i] = true;
        }
    }
    for (i, outcome) in outcomes.iter().enumerate() {
        let candidate = &scene.candidates[i];
        if in_run[i] {
            continue;
        }
        match outcome {
            Err(reason) => out.uncertified.push((
                candidate.source,
                if contradicted[i] {
                    Uncertified::Contradiction
                } else {
                    *reason
                },
            )),
            Ok(placement) => {
                out.pieces.push(CertifiedPiece {
                    catalog: candidate.catalog,
                    placement: *placement,
                    y_plates: candidate.plates,
                    instance: candidate.instance,
                });
                out.held.push(HeldPiece {
                    ends: scene
                        .connectors(i)
                        .iter()
                        .map(|connector| compose_pose16(placement, connector))
                        .collect(),
                    y_plates: candidate.plates,
                    run: WORLD_RUN,
                    instance: candidate.instance,
                });
            }
        }
    }
    for (r, run) in runs.iter().enumerate() {
        let mut pieces = Vec::new();
        for (k, &i) in run.members.iter().enumerate() {
            let candidate = &scene.candidates[i];
            let placement = run.relative[k];
            out.held.push(HeldPiece {
                ends: scene
                    .connectors(i)
                    .iter()
                    .map(|connector| compose_pose16(&placement, connector))
                    .collect(),
                y_plates: candidate.plates,
                run: r as i32,
                instance: candidate.instance,
            });
            pieces.push(CertifiedPiece {
                catalog: candidate.catalog,
                placement,
                y_plates: candidate.plates,
                instance: candidate.instance,
            });
        }
        out.runs.push(Run {
            pieces,
            origin: run.origin,
            window: run.window,
        });
    }
    out.open = open_ends(&out.held);
    out.sources = instances_sources(instances);
    out
}

fn instances_sources(instances: &[TrackInstance]) -> Vec<(u32, i32)> {
    instances
        .iter()
        .filter(|instance| instance.piece != NO_PIECE)
        .map(|instance| (instance.origin, instance.subpart))
        .collect()
}

pub fn pose_words(pose: &Pose16, words: &mut Vec<u32>) {
    for &c in &pose.position {
        let bits = c as u64;
        words.push(bits as u32);
        words.push((bits >> 32) as u32);
    }
    words.push(pose.heading as i32 as u32);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: i64, z: i64) -> Zeta16 {
        [x, 0, 0, 0, z, 0, 0, 0]
    }

    fn straight() -> CatalogPiece {
        CatalogPiece::new(
            vec![Pose16::new(at(-8, 0), HALF_TURN), Pose16::new(at(8, 0), 0)],
            0.0,
            0.0,
            0,
        )
    }

    fn placed(x: f64, origin: u32) -> TrackInstance {
        TrackInstance {
            piece: 0,
            owner: origin as i32,
            bottom: 0.0,
            matrix: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            origin,
            subpart: -1,
        }
    }

    #[test]
    fn joins_two_straights_end_to_end_and_leaves_the_outer_ends_open() {
        let ends = model_track_ends(&[straight()], &[placed(0.0, 0), placed(320.0, 1)]);
        assert_eq!(ends.pieces.len(), 2);
        assert_eq!(ends.open.len(), 2);
        assert!(ends.uncertified.is_empty());
    }

    #[test]
    fn reports_a_tilted_piece_and_a_duplicated_catalog_part() {
        let mut tilted = placed(0.0, 0);
        tilted.matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
        let mut duplicate = placed(0.0, 1);
        duplicate.piece = DUPLICATE_PIECE;
        let ends = model_track_ends(&[straight()], &[tilted, duplicate]);
        assert_eq!(
            ends.uncertified,
            vec![(0, Uncertified::NotFlat), (1, Uncertified::Contradiction)]
        );
        assert!(ends.pieces.is_empty());
    }

    const STRAIGHT: usize = 0;
    const LEFT: usize = 1;
    const RIGHT: usize = 2;
    const LEFT_LAID_BACKWARDS: usize = 3;

    fn curve(side: i64) -> CatalogPiece {
        let mut end = ZERO;
        end[QUARTER_AXIS] = 40 * side;
        end[QUARTER_AXIS + 1] = -40;
        if side < 0 {
            end[QUARTER_AXIS + 1] = 0;
            end[QUARTER_AXIS - 1] = 40;
        }
        CatalogPiece::new(
            vec![Pose16::new(ZERO, HALF_TURN), Pose16::new(end, side)],
            153.073,
            15.0765 * side as f64,
            side,
        )
    }

    fn laid_backwards(piece: CatalogPiece) -> CatalogPiece {
        let ends = piece.connectors.into_iter().rev().collect();
        let PlaneStuds { x, z } = piece.offset;
        CatalogPiece::new(ends, x * STUD, z * STUD, piece.half_steps)
    }

    fn laid_from(heading: i64, pieces: &[usize], decimals: i32) -> (ModelTrackEnds, Vec<Pose16>) {
        let catalog = [straight(), curve(1), curve(-1), laid_backwards(curve(1))];
        let mut end = Pose16::new(ZERO, heading);
        let mut poses = Vec::new();
        let mut instances = Vec::new();
        for (k, &piece) in pieces.iter().enumerate() {
            let CatalogPiece {
                connectors, offset, ..
            } = &catalog[piece];
            let pose = attach_pose16(&connectors[0], &end);
            end = compose_pose16(&pose, &connectors[1]);
            let at = to_studs(&pose.position);
            let facing = direction(pose.heading);
            let turn =
                (pose.heading as f64 + catalog[piece].half_steps as f64 / 2.0) * step_radians();
            let written = [
                cos(turn),
                sin(turn),
                (at.x + facing.x * offset.x - facing.z * offset.z) * STUD,
                (at.z + facing.z * offset.x + facing.x * offset.z) * STUD,
            ];
            let places = 10f64.powi(decimals);
            let [c, s, x, z] = written.map(|v| (v * places).round() / places);
            let mut instance = placed(x, k as u32);
            instance.piece = piece as i32;
            instance.matrix = [c, 0.0, -s, x, 0.0, 1.0, 0.0, 0.0, s, 0.0, c, z];
            instances.push(instance);
            poses.push(pose);
        }
        (model_track_ends(&catalog, &instances), poses)
    }

    #[test]
    fn a_run_on_the_studs_keeps_its_track_when_a_curve_also_fits_a_chance_place() {
        let (ends, poses) = laid_from(0, &[LEFT, LEFT, RIGHT, STRAIGHT, RIGHT], 4);
        assert_eq!(ends.uncertified, vec![]);
        let found: Vec<Pose16> = ends.pieces.iter().map(|piece| piece.placement).collect();
        assert_eq!(found, poses);
    }

    #[test]
    fn a_curve_is_seated_by_whichever_end_is_on_the_studs() {
        for (curves, decimals) in [(1, 3), (2, 3), (3, 4), (3, 5)] {
            let (ends, poses) = laid_from(0, &vec![LEFT_LAID_BACKWARDS; curves], decimals);
            let found: Vec<Pose16> = ends.pieces.iter().map(|piece| piece.placement).collect();
            assert_eq!(found, poses);
        }
    }

    #[test]
    fn a_run_printed_in_full_keeps_its_place_when_its_far_end_is_near_a_stud_by_chance() {
        let run: Vec<usize> = "RSSLLSSLSSSSLRRLRLLLLRLLSLLRLRLRL"
            .chars()
            .map(|turn| match turn {
                'L' => LEFT,
                'R' => LEFT_LAID_BACKWARDS,
                _ => STRAIGHT,
            })
            .collect();
        let (ends, poses) = laid_from(0, &run, 6);
        let found: Vec<Pose16> = ends.pieces.iter().map(|piece| piece.placement).collect();
        assert_eq!(found, poses);
    }

    #[test]
    fn a_double_bend_from_a_stud_is_placed_though_its_curves_share_their_origin() {
        let (ends, poses) = laid_from(0, &[LEFT_LAID_BACKWARDS, LEFT, STRAIGHT], 6);
        let found: Vec<Pose16> = ends.pieces.iter().map(|piece| piece.placement).collect();
        assert_eq!(found, poses);
    }

    #[test]
    fn two_straights_that_part_from_their_run_at_a_chance_place_are_not_placed_there() {
        let mut run = [STRAIGHT; 8];
        run[1..4].fill(LEFT_LAID_BACKWARDS);
        run[5] = LEFT;
        let (ends, _) = laid_from(2, &run, 3);
        assert_eq!(ends.pieces, vec![]);
        assert_eq!(ends.uncertified, vec![]);
        assert_eq!(ends.runs[0].pieces.len(), run.len());
    }

    #[test]
    fn a_turned_run_that_fits_two_places_stays_joined_in_its_own_frame() {
        let mut run = [STRAIGHT; 9];
        run[0] = LEFT;
        run[6] = LEFT;
        let (ends, _) = laid_from(1, &run, 12);
        assert_eq!(ends.uncertified, vec![]);
        assert_eq!(ends.runs.len(), 1);
        assert_eq!(ends.runs[0].pieces.len(), run.len());
    }

    #[test]
    fn straights_in_line_do_not_vouch_for_one_anothers_chance_place() {
        let mut run = [STRAIGHT; 9];
        run[3] = RIGHT;
        run[4] = LEFT;
        run[6] = RIGHT;
        let (ends, _) = laid_from(1, &run, 3);
        assert_eq!(ends.pieces, vec![]);
        assert_eq!(ends.uncertified, vec![]);
        assert_eq!(ends.runs[0].pieces.len(), run.len());
    }
}
