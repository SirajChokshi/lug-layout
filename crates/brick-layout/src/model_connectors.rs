use brick_connect::constants::{axis, cap, free, gender};
use brick_connect::{box_mirrors, box_roll, EngagedOffsets, Mate, SnapShape};
use brick_math::identify::identifies;
use brick_math::units::SIXTEENTHS_PER_LDU;
use rustc_hash::FxHashMap;

pub const FREE_AXIS: i8 = free::AXIS as i8;
pub const NO_PART: u32 = u32::MAX;
pub const MODEL_ROOT: i32 = -1;
pub const TRANSFORM_FLOATS: usize = 12;
pub const PASS_MODEL: u8 = 0;
pub const PASS_SUBMODEL: u8 = 1;
pub const PASS_PART: u8 = 2;
pub const CLIP_TO_END: i32 = i32::MAX;

const DIMENSIONS: usize = 3;
const ROW: usize = 4;
const TRANSLATION: usize = 3;
const PER_LDU: f64 = SIXTEENTHS_PER_LDU as f64;
const LAST_AXIS: i8 = axis::NEG_Z as i8;
const PART_FRAME: Transform = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

pub type Transform = [f64; TRANSFORM_FLOATS];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TableFace {
    pub shape: u32,
    pub gender: u8,
    pub axis: i8,
    pub origin: [i32; DIMENSIONS],
    pub free_origin: [f64; DIMENSIONS],
    pub free_axis: [f64; DIMENSIONS],
    pub piece: u16,
}

pub struct TableParts<'a> {
    pub faces: &'a [TableFace],
    pub starts: &'a [u32],
}

impl TableParts<'_> {
    fn count(&self) -> usize {
        self.starts.len().saturating_sub(1)
    }

    fn faces(&self, part: usize) -> &[TableFace] {
        &self.faces[self.starts[part] as usize..self.starts[part + 1] as usize]
    }
}

pub struct Submodels<'a> {
    pub parent: &'a [i32],
    pub matrices: &'a [f64],
    pub of_part: &'a [i32],
}

pub struct TableInstances<'a> {
    pub part: &'a [u32],
    pub matrices: &'a [f64],
    pub submodels: Option<Submodels<'a>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exposed {
    pub instance: u32,
    pub connector: u32,
    pub axis: i8,
    pub origin: [i32; DIMENSIONS],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Clip {
    pub row: u32,
    pub from: i32,
    pub to: i32,
    pub closes: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InternalMate {
    pub male_instance: u32,
    pub female_instance: u32,
    pub male_connector: u32,
    pub female_connector: u32,
    pub pass: u8,
    pub axis: i8,
    pub offset: i32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelTable {
    pub exposed: Vec<Exposed>,
    pub clips: Vec<Clip>,
    pub mates: Vec<InternalMate>,
    pub instance_start: Vec<u32>,
    pub off_lattice: u32,
    pub without_connectors: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TableError {
    Matrices,
    PartStarts,
    Face { face: u32 },
    Part { instance: u32 },
    Parent { submodel: u32 },
    Owner { instance: u32 },
}

pub fn model_table(
    shapes: &[SnapShape],
    parts: &TableParts<'_>,
    instances: &TableInstances<'_>,
) -> Result<ModelTable, TableError> {
    check_parts(shapes, parts)?;
    let tree = Tree::new(instances)?;
    let mut builder = Builder::new(shapes, parts, instances, tree)?;
    builder.mate_in_model_frame();
    builder.mate_in_submodel_frames();
    builder.mate_in_part_frames();
    Ok(builder.table())
}

fn check_parts(shapes: &[SnapShape], parts: &TableParts<'_>) -> Result<(), TableError> {
    let ordered = parts.starts.first() == Some(&0)
        && parts.starts.windows(2).all(|pair| pair[0] <= pair[1])
        && parts.starts.last().map(|&end| end as usize) == Some(parts.faces.len());
    if !ordered {
        return Err(TableError::PartStarts);
    }
    let readable = |face: &TableFace| {
        (face.shape as usize) < shapes.len()
            && (face.gender == gender::MALE || face.gender == gender::FEMALE)
            && (FREE_AXIS..=LAST_AXIS).contains(&face.axis)
    };
    match parts.faces.iter().position(|face| !readable(face)) {
        Some(face) => Err(TableError::Face { face: face as u32 }),
        None => Ok(()),
    }
}

fn dimension(axis: i8) -> usize {
    (axis >> 1) as usize
}

fn sign(axis: i8) -> i64 {
    if axis & 1 == 0 {
        1
    } else {
        -1
    }
}

fn extent_sign(gender_code: u8, axis: i8) -> i64 {
    if gender_code == gender::MALE {
        sign(axis)
    } else {
        -sign(axis)
    }
}

fn invert(m: &[f64]) -> Option<Transform> {
    let (a, b, c) = (m[0], m[1], m[2]);
    let (d, e, f) = (m[4], m[5], m[6]);
    let (g, h, i) = (m[8], m[9], m[10]);
    let cofactor_a = e * i - f * h;
    let cofactor_b = f * g - d * i;
    let cofactor_c = d * h - e * g;
    let determinant = a * cofactor_a + b * cofactor_b + c * cofactor_c;
    if determinant == 0.0 || !determinant.is_finite() {
        return None;
    }
    let mut out = [0.0; TRANSFORM_FLOATS];
    out[0] = cofactor_a / determinant;
    out[1] = (c * h - b * i) / determinant;
    out[2] = (b * f - c * e) / determinant;
    out[4] = cofactor_b / determinant;
    out[5] = (a * i - c * g) / determinant;
    out[6] = (c * d - a * f) / determinant;
    out[8] = cofactor_c / determinant;
    out[9] = (b * g - a * h) / determinant;
    out[10] = (a * e - b * d) / determinant;
    let (tx, ty, tz) = (m[3], m[7], m[11]);
    for r in 0..DIMENSIONS {
        let row = r * ROW;
        out[row + TRANSLATION] = -(out[row] * tx + out[row + 1] * ty + out[row + 2] * tz);
    }
    Some(out)
}

fn compose(outer: &Transform, inner: &[f64]) -> Transform {
    let mut out = [0.0; TRANSFORM_FLOATS];
    for r in 0..DIMENSIONS {
        let row = r * ROW;
        let (a0, a1, a2) = (outer[row], outer[row + 1], outer[row + 2]);
        for k in 0..ROW {
            let translation = if k == TRANSLATION {
                outer[row + TRANSLATION]
            } else {
                0.0
            };
            out[row + k] =
                a0 * inner[k] + a1 * inner[ROW + k] + a2 * inner[2 * ROW + k] + translation;
        }
    }
    out
}

fn transform_at(matrices: &[f64], index: usize) -> Transform {
    let mut out = [0.0; TRANSFORM_FLOATS];
    out.copy_from_slice(&matrices[index * TRANSFORM_FLOATS..(index + 1) * TRANSFORM_FLOATS]);
    out
}

fn identified_axis(x: f64, y: f64, z: f64) -> i8 {
    let (ux, uy, uz) = (x.round(), y.round(), z.round());
    let unit = ux.abs() + uy.abs() + uz.abs() == 1.0;
    let close = identifies(x - ux) && identifies(y - uy) && identifies(z - uz);
    if !unit || !close {
        return FREE_AXIS;
    }
    let along = if ux != 0.0 {
        0
    } else if uy != 0.0 {
        1
    } else {
        2
    };
    let negative = i8::from(ux + uy + uz < 0.0);
    along * 2 + negative
}

fn identified_point(t: &Transform, [x, y, z]: [f64; DIMENSIONS]) -> Option<[i32; DIMENSIONS]> {
    let scaled = [
        (t[0] * x + t[1] * y + t[2] * z + t[3]) * PER_LDU,
        (t[4] * x + t[5] * y + t[6] * z + t[7]) * PER_LDU,
        (t[8] * x + t[9] * y + t[10] * z + t[11]) * PER_LDU,
    ];
    let mut point = [0; DIMENSIONS];
    for (coordinate, value) in point.iter_mut().zip(scaled) {
        let whole = value.round();
        if !identifies((value - whole) / PER_LDU) || whole.abs() > f64::from(i32::MAX) {
            return None;
        }
        *coordinate = whole as i32;
    }
    Some(point)
}

fn direction(face: &TableFace) -> [f64; DIMENSIONS] {
    if face.axis == FREE_AXIS {
        return face.free_axis;
    }
    let mut vector = [0.0; DIMENSIONS];
    vector[dimension(face.axis)] = sign(face.axis) as f64;
    vector
}

fn origin_ldu(face: &TableFace) -> [f64; DIMENSIONS] {
    if face.axis == FREE_AXIS {
        face.free_origin
    } else {
        face.origin
            .map(|sixteenths| f64::from(sixteenths) / PER_LDU)
    }
}

fn ball_axes(shapes: &[SnapShape]) -> Vec<Option<[i8; 2]>> {
    shapes
        .iter()
        .map(|shape| {
            let profile = shape.twin_profile();
            profile
                .directionless
                .then(|| profile.axes.map(|axis| axis as i8))
        })
        .collect()
}

fn directionless(axis: i8) -> bool {
    axis > LAST_AXIS
}

fn identified(
    t: &Transform,
    face: &TableFace,
    balls: &[Option<[i8; 2]>],
) -> Option<(i8, [i32; DIMENSIONS])> {
    let ball =
        balls[face.shape as usize].map(|axes| axes[usize::from(face.gender != gender::MALE)]);
    let axis = ball.unwrap_or_else(|| {
        let [x, y, z] = direction(face);
        identified_axis(
            t[0] * x + t[1] * y + t[2] * z,
            t[4] * x + t[5] * y + t[6] * z,
            t[8] * x + t[9] * y + t[10] * z,
        )
    });
    if axis == FREE_AXIS {
        return None;
    }
    identified_point(t, origin_ldu(face)).map(|origin| (axis, origin))
}

struct Tree<'a> {
    matrices: &'a [f64],
    submodels: Option<&'a Submodels<'a>>,
    depth: Vec<u32>,
    inverse: Vec<Option<Transform>>,
}

impl<'a> Tree<'a> {
    fn new(instances: &'a TableInstances<'a>) -> Result<Tree<'a>, TableError> {
        let count = instances.part.len();
        if instances.matrices.len() < count * TRANSFORM_FLOATS {
            return Err(TableError::Matrices);
        }
        let submodels = instances.submodels.as_ref();
        let nodes = submodels.map_or(0, |submodels| submodels.parent.len());
        let mut tree = Tree {
            matrices: instances.matrices,
            submodels,
            depth: Vec::with_capacity(nodes),
            inverse: Vec::with_capacity(nodes),
        };
        let Some(submodels) = submodels else {
            return Ok(tree);
        };
        if submodels.matrices.len() < nodes * TRANSFORM_FLOATS {
            return Err(TableError::Matrices);
        }
        for (node, &parent) in submodels.parent.iter().enumerate() {
            if parent < MODEL_ROOT || parent >= node as i32 {
                return Err(TableError::Parent {
                    submodel: node as u32,
                });
            }
            tree.depth.push(tree.depth_of(parent) + 1);
            tree.inverse
                .push(invert(&submodels.matrices[node * TRANSFORM_FLOATS..]));
        }
        if submodels.of_part.len() != count {
            return Err(TableError::Owner {
                instance: submodels.of_part.len().min(count) as u32,
            });
        }
        if let Some(instance) = submodels
            .of_part
            .iter()
            .position(|&owner| owner < MODEL_ROOT || owner >= nodes as i32)
        {
            return Err(TableError::Owner {
                instance: instance as u32,
            });
        }
        Ok(tree)
    }

    fn nodes(&self) -> usize {
        self.depth.len()
    }

    fn frame_of(&self, instance: usize) -> i32 {
        self.submodels
            .map_or(MODEL_ROOT, |submodels| submodels.of_part[instance])
    }

    fn parent_of(&self, node: i32) -> i32 {
        self.submodels
            .map_or(MODEL_ROOT, |submodels| submodels.parent[node as usize])
    }

    fn depth_of(&self, node: i32) -> u32 {
        if node == MODEL_ROOT {
            0
        } else {
            self.depth[node as usize]
        }
    }

    fn lowest_common_frame(&self, a: usize, b: usize) -> i32 {
        let (mut x, mut y) = (self.frame_of(a), self.frame_of(b));
        while x != y {
            if self.depth_of(x) >= self.depth_of(y) {
                x = self.parent_of(x);
            } else {
                y = self.parent_of(y);
            }
        }
        x
    }

    fn relate(&self, instance: usize, node: usize) -> Option<Transform> {
        let inverse = self.inverse[node]?;
        Some(compose(
            &inverse,
            &self.matrices[instance * TRANSFORM_FLOATS..],
        ))
    }
}

struct Frame {
    shape: usize,
    gender: u8,
    axis: i8,
    part_axis: i8,
    origin: [i32; DIMENSIONS],
    instance: u32,
    connector: u32,
    piece: u16,
}

#[derive(Clone, Copy)]
struct Candidate {
    line: [i32; DIMENSIONS],
    along: i32,
    global: usize,
    axis: i8,
}

struct Record {
    male: usize,
    female: usize,
    pass: u8,
    offset: i32,
}

struct Piece {
    connector: usize,
    from: f64,
    to: f64,
    to_end: bool,
}

enum Stretch {
    Engaged,
    OffLattice,
    Free { from: f64, to: f64, to_end: bool },
}

struct Builder<'a> {
    shapes: &'a [SnapShape],
    balls: Vec<Option<[i8; 2]>>,
    parts: &'a TableParts<'a>,
    instances: &'a TableInstances<'a>,
    tree: Tree<'a>,
    frames: Vec<Frame>,
    first: Vec<usize>,
    mated: Vec<bool>,
    male_to: Vec<f64>,
    female_from: Vec<f64>,
    records: Vec<Record>,
    offsets: FxHashMap<(usize, usize), EngagedOffsets>,
    candidates: Vec<Candidate>,
    reach: i64,
}

impl<'a> Builder<'a> {
    fn new(
        shapes: &'a [SnapShape],
        parts: &'a TableParts<'a>,
        instances: &'a TableInstances<'a>,
        tree: Tree<'a>,
    ) -> Result<Builder<'a>, TableError> {
        let balls = ball_axes(shapes);
        let mut first = Vec::with_capacity(instances.part.len());
        let mut frames = Vec::new();
        for (instance, &part) in instances.part.iter().enumerate() {
            first.push(frames.len());
            if part == NO_PART {
                continue;
            }
            if part as usize >= parts.count() {
                return Err(TableError::Part {
                    instance: instance as u32,
                });
            }
            let transform = transform_at(instances.matrices, instance);
            for (connector, face) in parts.faces(part as usize).iter().enumerate() {
                let (axis, origin) =
                    identified(&transform, face, &balls).unwrap_or((FREE_AXIS, [0; 3]));
                frames.push(Frame {
                    shape: face.shape as usize,
                    gender: face.gender,
                    axis,
                    part_axis: face.axis,
                    origin,
                    instance: instance as u32,
                    connector: connector as u32,
                    piece: face.piece,
                });
            }
        }
        let longest = shapes.iter().map(SnapShape::length).fold(0.0, f64::max);
        let total = frames.len();
        Ok(Builder {
            shapes,
            balls,
            parts,
            instances,
            tree,
            frames,
            first,
            mated: vec![false; total],
            male_to: vec![0.0; total],
            female_from: vec![f64::INFINITY; total],
            records: Vec::new(),
            offsets: FxHashMap::default(),
            candidates: Vec::new(),
            reach: (longest * PER_LDU).ceil() as i64,
        })
    }

    fn part_faces(&self, instance: usize) -> Option<&'a [TableFace]> {
        match self.instances.part[instance] {
            NO_PART => None,
            part => Some(self.parts.faces(part as usize)),
        }
    }

    fn leaves_model_frame(&self, instance: usize) -> bool {
        let first = self.first[instance];
        let count = self.part_faces(instance).map_or(0, <[TableFace]>::len);
        self.frames[first..first + count]
            .iter()
            .any(|frame| frame.axis == FREE_AXIS)
    }

    fn add(&mut self, global: usize, axis: i8, origin: [i32; DIMENSIONS]) {
        let along = if directionless(axis) {
            DIMENSIONS - 1
        } else {
            dimension(axis)
        };
        self.candidates.push(Candidate {
            line: [
                i32::from(axis >> 1),
                origin[(along + 1) % DIMENSIONS],
                origin[(along + 2) % DIMENSIONS],
            ],
            along: origin[along],
            global,
            axis,
        });
    }

    fn add_in(&mut self, instance: usize, transform: &Transform) {
        let Some(faces) = self.part_faces(instance) else {
            return;
        };
        let first = self.first[instance];
        for (connector, face) in faces.iter().enumerate() {
            if let Some((axis, origin)) = identified(transform, face, &self.balls) {
                self.add(first + connector, axis, origin);
            }
        }
    }

    fn mate_in_model_frame(&mut self) {
        for global in 0..self.frames.len() {
            let frame = &self.frames[global];
            if frame.axis != FREE_AXIS {
                let (axis, origin) = (frame.axis, frame.origin);
                self.add(global, axis, origin);
            }
        }
        self.consume(PASS_MODEL, MODEL_ROOT);
    }

    fn mate_in_submodel_frames(&mut self) {
        let nodes = self.tree.nodes();
        let mut members: Vec<Vec<usize>> = vec![Vec::new(); nodes];
        for instance in 0..self.instances.part.len() {
            let mut node = self.tree.frame_of(instance);
            while node != MODEL_ROOT {
                members[node as usize].push(instance);
                node = self.tree.parent_of(node);
            }
        }
        for node in (0..nodes).rev() {
            let held = &members[node];
            if !held
                .iter()
                .any(|&instance| self.leaves_model_frame(instance))
            {
                continue;
            }
            for &instance in held {
                if let Some(transform) = self.tree.relate(instance, node) {
                    self.add_in(instance, &transform);
                }
            }
            self.consume(PASS_SUBMODEL, node as i32);
        }
    }

    fn mate_in_part_frames(&mut self) {
        for instance in 0..self.instances.part.len() {
            let Some(faces) = self.part_faces(instance) else {
                continue;
            };
            let pieced = faces.iter().any(|face| face.piece != faces[0].piece);
            if !pieced || !self.leaves_model_frame(instance) {
                continue;
            }
            self.add_in(instance, &PART_FRAME);
            self.consume(PASS_PART, MODEL_ROOT);
        }
    }

    fn consume(&mut self, pass: u8, pair_frame: i32) {
        let mut candidates = std::mem::take(&mut self.candidates);
        candidates.sort_unstable_by_key(|candidate| (candidate.line, candidate.along));
        let reach = self.reach;
        for line in candidates.chunk_by(|a, b| a.line == b.line) {
            for (at, male) in line.iter().enumerate() {
                if self.frames[male.global].gender != gender::MALE {
                    continue;
                }
                let near = |other: &&Candidate| {
                    (i64::from(other.along) - i64::from(male.along)).abs() <= reach
                };
                let before = line[..at].iter().rev().take_while(near);
                let after = line[at + 1..].iter().take_while(near);
                for female in before.chain(after) {
                    self.occupy(male, female, pass, pair_frame);
                }
            }
        }
        candidates.clear();
        self.candidates = candidates;
    }

    fn occupy(&mut self, male: &Candidate, female: &Candidate, pass: u8, pair_frame: i32) {
        let (m, f) = (male.global, female.global);
        if self.frames[f].gender != gender::FEMALE || female.axis != male.axis ^ 1 {
            return;
        }
        if !self.admits(m, f, pass, pair_frame) {
            return;
        }
        let offset = (i64::from(female.along) - i64::from(male.along)) * sign(male.axis);
        let Ok(offset) = i32::try_from(offset) else {
            return;
        };
        let (male_shape, female_shape) = (self.frames[m].shape, self.frames[f].shape);
        if !self.engages(male_shape, female_shape, offset) || !self.rolls_agree(m, f) {
            return;
        }
        let male_length = self.shapes[male_shape].length() * PER_LDU;
        let female_length = self.shapes[female_shape].length() * PER_LDU;
        let span_from = f64::from(offset.max(0));
        let span_to = male_length.min(f64::from(offset) + female_length);
        self.male_to[m] = self.male_to[m].max(span_to);
        self.female_from[f] = self.female_from[f].min(span_from - f64::from(offset));
        self.mated[m] = true;
        self.mated[f] = true;
        self.records.push(Record {
            male: m,
            female: f,
            pass,
            offset,
        });
    }

    fn admits(&self, m: usize, f: usize, pass: u8, pair_frame: i32) -> bool {
        let (male, female) = (&self.frames[m], &self.frames[f]);
        let (a, b) = (male.instance, female.instance);
        if a == b && male.piece == female.piece {
            return false;
        }
        let judged_in_model_frame = male.axis != FREE_AXIS && female.axis != FREE_AXIS;
        match pass {
            PASS_MODEL => true,
            PASS_PART => a == b && !judged_in_model_frame,
            _ => {
                a != b
                    && !judged_in_model_frame
                    && self.tree.lowest_common_frame(a as usize, b as usize) == pair_frame
            }
        }
    }

    fn engages(&mut self, male: usize, female: usize, offset: i32) -> bool {
        let shapes = self.shapes;
        self.offsets
            .entry((male, female))
            .or_insert_with(|| Mate::new(&shapes[male], &shapes[female]).offsets_at_any_roll())
            .contains(offset)
    }

    fn rolls_agree(&self, m: usize, f: usize) -> bool {
        let roll = |k: usize| box_roll(self.shapes[self.frames[k].shape].sections());
        let (Some(male), Some(female)) = (roll(m), roll(f)) else {
            return true;
        };
        match (self.turned_roll(m, male), self.turned_roll(f, female)) {
            (Some(male), Some(female)) => (0..DIMENSIONS).all(|k| identifies(male[k] - female[k])),
            _ => false,
        }
    }

    fn turned_roll(&self, k: usize, roll: u8) -> Option<[f64; DIMENSIONS]> {
        let frame = &self.frames[k];
        let t = transform_at(self.instances.matrices, frame.instance as usize);
        let determinant = t[0] * (t[5] * t[10] - t[6] * t[9]) - t[1] * (t[4] * t[10] - t[6] * t[8])
            + t[2] * (t[4] * t[9] - t[5] * t[8]);
        if determinant < 0.0 && !box_mirrors(self.shapes[frame.shape].sections()) {
            return None;
        }
        let roll = roll as i8;
        let along = sign(roll) as f64;
        Some([0, 1, 2].map(|row| along * t[row * ROW + dimension(roll)]))
    }

    fn free_stretch(&self, k: usize) -> Stretch {
        let frame = &self.frames[k];
        let shape = &self.shapes[frame.shape];
        let length = shape.length() * PER_LDU;
        if frame.gender == gender::MALE {
            let engaged_to = self.male_to[k];
            if shape.caps() & cap::FAR != 0 || engaged_to >= length {
                return Stretch::Engaged;
            }
            if engaged_to.fract() != 0.0 {
                return Stretch::OffLattice;
            }
            return Stretch::Free {
                from: engaged_to,
                to: length,
                to_end: true,
            };
        }
        let engaged_from = self.female_from[k];
        if engaged_from <= 0.0 || engaged_from >= length {
            return Stretch::Engaged;
        }
        Stretch::Free {
            from: 0.0,
            to: engaged_from,
            to_end: false,
        }
    }

    fn covers_whole(
        &self,
        k: usize,
        [from, to]: [f64; 2],
        other: usize,
        [other_from, other_to]: [f64; 2],
    ) -> bool {
        let (own, theirs) = (&self.frames[k], &self.frames[other]);
        if theirs.gender != own.gender || theirs.axis != own.axis || directionless(own.axis) {
            return false;
        }
        let along = dimension(own.axis);
        let across_agrees = (1..DIMENSIONS).all(|side| {
            let across = (along + side) % DIMENSIONS;
            theirs.origin[across] == own.origin[across]
        });
        if !across_agrees {
            return false;
        }
        let shift = ((i64::from(theirs.origin[along]) - i64::from(own.origin[along]))
            * extent_sign(own.gender, own.axis)) as f64;
        if from - shift < other_from || to - shift > other_to {
            return false;
        }
        same_sections_over(
            &self.shapes[own.shape],
            from / PER_LDU,
            &self.shapes[theirs.shape],
            (from - shift) / PER_LDU,
            (to - from) / PER_LDU,
        )
    }

    fn table(self) -> ModelTable {
        let mut pieces: Vec<Piece> = Vec::new();
        let mut off_lattice = 0;
        let mut without_connectors = 0;
        for instance in 0..self.instances.part.len() {
            let Some(faces) = self.part_faces(instance) else {
                without_connectors += 1;
                continue;
            };
            let first = self.first[instance];
            let end = first + faces.len();
            let first_piece = pieces.len();
            for k in first..end {
                let on_lattice = self.frames[k].axis != FREE_AXIS;
                if !self.mated[k] {
                    off_lattice += u32::from(!on_lattice);
                    continue;
                }
                if !on_lattice {
                    continue;
                }
                let (from, to, to_end) = match self.free_stretch(k) {
                    Stretch::Engaged => continue,
                    Stretch::OffLattice => {
                        off_lattice += 1;
                        continue;
                    }
                    Stretch::Free { from, to, to_end } => (from, to, to_end),
                };
                let covered_whole = (first..end).any(|j| {
                    j != k
                        && !self.mated[j]
                        && self.frames[j].axis != FREE_AXIS
                        && self.covers_whole(
                            k,
                            [from, to],
                            j,
                            [0.0, self.shapes[self.frames[j].shape].length() * PER_LDU],
                        )
                });
                let covered_by_piece = pieces[first_piece..].iter().any(|piece| {
                    self.covers_whole(k, [from, to], piece.connector, [piece.from, piece.to])
                });
                if !covered_whole && !covered_by_piece {
                    pieces.push(Piece {
                        connector: k,
                        from,
                        to,
                        to_end,
                    });
                }
            }
        }
        let mut table = ModelTable {
            off_lattice,
            without_connectors,
            ..ModelTable::default()
        };
        let mut piece = pieces.iter().peekable();
        for (k, frame) in self.frames.iter().enumerate() {
            if !self.mated[k] {
                if frame.axis != FREE_AXIS {
                    table.exposed.push(exposed(frame, 0));
                }
                continue;
            }
            while let Some(open) = piece.next_if(|open| open.connector == k) {
                let from = open.from as i32;
                table.clips.push(Clip {
                    row: table.exposed.len() as u32,
                    from,
                    to: if open.to_end {
                        CLIP_TO_END
                    } else {
                        open.to as i32
                    },
                    closes: if frame.gender == gender::MALE {
                        cap::ROOT
                    } else {
                        cap::FAR
                    },
                });
                table.exposed.push(exposed(frame, from));
            }
        }
        let mut row = 0;
        for instance in 0..self.instances.part.len() as u32 {
            table.instance_start.push(row as u32);
            while table
                .exposed
                .get(row)
                .is_some_and(|exposed| exposed.instance == instance)
            {
                row += 1;
            }
        }
        table.instance_start.push(table.exposed.len() as u32);
        let mut records = self.records;
        records.sort_unstable_by_key(|record| (record.male, record.female));
        table.mates = records
            .iter()
            .map(|record| {
                let (male, female) = (&self.frames[record.male], &self.frames[record.female]);
                InternalMate {
                    male_instance: male.instance,
                    female_instance: female.instance,
                    male_connector: male.connector,
                    female_connector: female.connector,
                    pass: record.pass,
                    axis: male.part_axis,
                    offset: record.offset,
                }
            })
            .collect();
        table
    }
}

fn exposed(frame: &Frame, from: i32) -> Exposed {
    let mut origin = frame.origin;
    if !directionless(frame.axis) {
        let along = dimension(frame.axis);
        origin[along] += (extent_sign(frame.gender, frame.axis) * i64::from(from)) as i32;
    }
    Exposed {
        instance: frame.instance,
        connector: frame.connector,
        axis: frame.axis,
        origin,
    }
}

fn section_at(shape: &SnapShape, at: f64) -> Option<(u8, f64, f64)> {
    let mut end = 0.0;
    for section in shape.sections() {
        end += section.length;
        if at < end {
            return Some((section.code, section.size, end));
        }
    }
    None
}

fn same_sections_over(a: &SnapShape, a_from: f64, b: &SnapShape, b_from: f64, length: f64) -> bool {
    if a.group() != b.group() {
        return false;
    }
    let mut at = 0.0;
    while at < length {
        let (Some((a_code, a_size, a_end)), Some((b_code, b_size, b_end))) =
            (section_at(a, a_from + at), section_at(b, b_from + at))
        else {
            return true;
        };
        if a_code != b_code || a_size != b_size {
            return false;
        }
        let next = (a_end - a_from).min(b_end - b_from).min(length);
        if next.is_nan() || next <= at {
            return false;
        }
        at = next;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::{FaceSection, BOX, BOX_COR_Z, ROUND};

    const STUD: u32 = 0;
    const RECEPTOR: u32 = 1;
    const LONG_PIN: u32 = 2;
    const THROUGH_HOLE: u32 = 3;
    const UP: i8 = axis::POS_Y as i8;
    const DOWN: i8 = axis::NEG_Y as i8;
    const PLATE_SIXTEENTHS: i32 = 8 * SIXTEENTHS_PER_LDU;
    const TILT: f64 = std::f64::consts::FRAC_1_SQRT_2;
    const DUST_LDU: f64 = 0.3;

    fn round(caps: u8, length: f64) -> SnapShape {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, false, None, &[section]).expect("a round shape")
    }

    fn shapes() -> Vec<SnapShape> {
        vec![
            round(cap::ROOT, 4.0),
            round(cap::FAR, 4.0),
            round(cap::ROOT, 8.0),
            round(0, 4.0),
        ]
    }

    fn face(shape: u32, gender_code: u8, axis: i8, y: i32, piece: u16) -> TableFace {
        TableFace {
            shape,
            gender: gender_code,
            axis,
            origin: [0, y, 0],
            free_origin: [0.0; 3],
            free_axis: [0.0; 3],
            piece,
        }
    }

    fn plate() -> [TableFace; 2] {
        [
            face(STUD, gender::MALE, UP, 0, 0),
            face(RECEPTOR, gender::FEMALE, DOWN, -PLATE_SIXTEENTHS, 0),
        ]
    }

    fn lifted(y: f64) -> Transform {
        [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, 0.0]
    }

    fn turned(y: f64) -> Transform {
        [
            TILT, 0.0, TILT, DUST_LDU, 0.0, 1.0, 0.0, y, -TILT, 0.0, TILT, 0.0,
        ]
    }

    fn build(
        faces: &[TableFace],
        starts: &[u32],
        part: &[u32],
        matrices: &[Transform],
        submodels: Option<Submodels<'_>>,
    ) -> Result<ModelTable, TableError> {
        let matrices = matrices.concat();
        let instances = TableInstances {
            part,
            matrices: &matrices,
            submodels,
        };
        model_table(&shapes(), &TableParts { faces, starts }, &instances)
    }

    #[test]
    fn stacked_plates_mate_the_stud_and_receptor_that_meet_and_expose_only_the_outer_pair() {
        let table = build(
            &plate(),
            &[0, 2],
            &[0, 0, NO_PART],
            &[lifted(0.0), lifted(8.0), lifted(0.0)],
            None,
        )
        .expect("a table");
        assert_eq!(
            table.mates,
            [InternalMate {
                male_instance: 0,
                female_instance: 1,
                male_connector: 0,
                female_connector: 1,
                pass: PASS_MODEL,
                axis: UP,
                offset: 0,
            }]
        );
        assert_eq!(
            table.exposed,
            [
                Exposed {
                    instance: 0,
                    connector: 1,
                    axis: DOWN,
                    origin: [0, -PLATE_SIXTEENTHS, 0],
                },
                Exposed {
                    instance: 1,
                    connector: 0,
                    axis: UP,
                    origin: [0, PLATE_SIXTEENTHS, 0],
                },
            ]
        );
        assert_eq!(table.instance_start, [0, 1, 2, 2]);
        assert!(table.clips.is_empty());
        assert_eq!((table.off_lattice, table.without_connectors), (0, 1));
    }

    #[test]
    fn a_pin_through_a_short_hole_exposes_its_free_end_clipped_from_where_the_hole_stops() {
        let faces = [
            face(LONG_PIN, gender::MALE, UP, 0, 0),
            face(THROUGH_HOLE, gender::FEMALE, DOWN, 0, 0),
        ];
        let table = build(
            &faces,
            &[0, 1, 2],
            &[0, 1],
            &[lifted(0.0), lifted(0.0)],
            None,
        )
        .expect("a table");
        let engaged = 4 * SIXTEENTHS_PER_LDU;
        assert_eq!(
            table.exposed,
            [Exposed {
                instance: 0,
                connector: 0,
                axis: UP,
                origin: [0, engaged, 0],
            }]
        );
        assert_eq!(
            table.clips,
            [Clip {
                row: 0,
                from: engaged,
                to: CLIP_TO_END,
                closes: cap::ROOT,
            }]
        );
        assert_eq!(table.mates.len(), 1);
    }

    #[test]
    fn a_window_is_filled_by_the_glass_that_lines_up_once_both_parts_are_turned() {
        let across = |roll: f64| {
            let section = FaceSection {
                code: BOX,
                size: roll,
                length: 0.0,
            };
            SnapShape::new(0, false, Some("window"), &[section]).expect("a box shape")
        };
        let right = f64::from(axis::POS_X);
        let left = f64::from(axis::NEG_X);
        let shapes = [across(right), across(left), across(left + BOX_COR_Z)];
        let ahead = axis::POS_Z as i8;
        let half_turned = [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0];
        let mirrored = [
            -1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0, -1.0, 0.0,
        ];
        let filled = |window: u32, glass: u32, turn: Transform| {
            let faces = [
                face(window, gender::FEMALE, ahead, 0, 0),
                face(glass, gender::MALE, ahead, 0, 0),
            ];
            let parts = TableParts {
                faces: &faces,
                starts: &[0, 1, 2],
            };
            let instances = TableInstances {
                part: &[0, 1],
                matrices: &[lifted(0.0), turn].concat(),
                submodels: None,
            };
            model_table(&shapes, &parts, &instances)
                .expect("a table")
                .exposed
                .is_empty()
        };
        assert_eq!(
            [
                filled(0, 1, half_turned),
                filled(1, 0, half_turned),
                filled(0, 0, half_turned),
                filled(1, 1, half_turned),
                filled(0, 1, mirrored),
                filled(0, 2, mirrored),
            ],
            [true, true, false, false, false, true]
        );
    }

    #[test]
    fn plates_stacked_off_the_lattice_mate_in_their_lowest_common_sub_model_frame() {
        let frame = turned(0.0);
        let nested = Submodels {
            parent: &[MODEL_ROOT],
            matrices: &frame,
            of_part: &[0, 0],
        };
        let placed = [turned(0.0), turned(8.0)];
        let pairs = |table: &ModelTable| -> Vec<(u32, u32, u8)> {
            table
                .mates
                .iter()
                .map(|mate| (mate.male_instance, mate.female_instance, mate.pass))
                .collect()
        };
        let table = build(&plate(), &[0, 2], &[0, 0], &placed, Some(nested)).expect("a table");
        assert_eq!(pairs(&table), [(0, 1, PASS_SUBMODEL)]);
        assert!(table.exposed.is_empty());
        assert_eq!(table.off_lattice, 2);
        let three_frames = [frame, frame, frame].concat();
        let one_plate_in_each_child = Submodels {
            parent: &[MODEL_ROOT, 0, 0],
            matrices: &three_frames,
            of_part: &[1, 2],
        };
        let siblings = build(
            &plate(),
            &[0, 2],
            &[0, 0],
            &placed,
            Some(one_plate_in_each_child),
        )
        .expect("a table");
        assert_eq!(pairs(&siblings), [(0, 1, PASS_SUBMODEL)]);
        let loose = build(&plate(), &[0, 2], &[0, 0], &placed, None).expect("a table");
        assert_eq!((loose.mates.len(), loose.off_lattice), (0, 4));
    }

    #[test]
    fn a_part_mates_its_own_pieces_in_its_frame_off_the_lattice_and_never_a_piece_with_itself() {
        let hinge = [
            face(STUD, gender::MALE, UP, 0, 0),
            face(RECEPTOR, gender::FEMALE, DOWN, 0, 1),
        ];
        let solid = [
            face(STUD, gender::MALE, UP, 0, 0),
            face(RECEPTOR, gender::FEMALE, DOWN, 0, 0),
        ];
        let passes = |faces: &[TableFace], matrix: Transform| -> Vec<u8> {
            let table = build(faces, &[0, 2], &[0], &[matrix], None).expect("a table");
            table.mates.iter().map(|mate| mate.pass).collect()
        };
        assert_eq!(passes(&hinge, turned(0.0)), [PASS_PART]);
        assert_eq!(passes(&hinge, lifted(0.0)), [PASS_MODEL]);
        assert_eq!(passes(&solid, turned(0.0)), []);
        assert_eq!(passes(&solid, lifted(0.0)), []);
    }

    #[test]
    fn refuses_staging_that_names_parts_shapes_or_sub_models_it_lacks() {
        let plate = plate();
        let identity = lifted(0.0);
        let one = [identity];
        let nested = |parent: &'static [i32], of_part: &'static [i32]| Submodels {
            parent,
            matrices: &identity,
            of_part,
        };
        let refusal = |faces: &[TableFace], starts: &[u32], part: &[u32], submodels| {
            build(faces, starts, part, &one, submodels).err()
        };
        assert_eq!(
            refusal(&plate, &[0, 2], &[1], None),
            Some(TableError::Part { instance: 0 })
        );
        assert_eq!(
            refusal(&plate, &[0, 3], &[0], None),
            Some(TableError::PartStarts)
        );
        let unknown_shape = [face(9, gender::MALE, UP, 0, 0)];
        assert_eq!(
            refusal(&unknown_shape, &[0, 1], &[0], None),
            Some(TableError::Face { face: 0 })
        );
        assert_eq!(
            refusal(&plate, &[0, 2], &[0], Some(nested(&[0], &[0]))),
            Some(TableError::Parent { submodel: 0 })
        );
        assert_eq!(
            refusal(&plate, &[0, 2], &[0], Some(nested(&[MODEL_ROOT], &[1]))),
            Some(TableError::Owner { instance: 0 })
        );
        assert_eq!(
            build(&plate, &[0, 2], &[0, 0], &one, None).err(),
            Some(TableError::Matrices)
        );
    }
}
