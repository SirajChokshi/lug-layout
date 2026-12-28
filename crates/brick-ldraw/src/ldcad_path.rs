use std::collections::{HashMap, HashSet};

use crate::malformed::unplaceable;
use brick_math::affine::{Affine, Vec3};
use brick_math::trig::{acos, atan2, cos, sin};

use crate::ldraw::Line;

const META: &str = "!LDCAD";
const CONTENT: &str = "CONTENT";
const PATH_POINT: &str = "PATH_POINT";
const PATH_SKIN: &str = "PATH_SKIN";
const PATH_CAP: &str = "PATH_CAP";
const GENERATED: &str = "GENERATED";
const TYPE_PATH: &str = "path";
const DONOR_PART: &str = "donPart";
const CAP_PART: &str = "part";
const CIRCLE: &str = "circle";
const NO_SCALE: &str = "none";
const PART_CENTRE: &str = "partCen";
const END_GROUP: &str = "end";
const MILLIMETRE: &str = "mm";
const LDU_PER_MILLIMETRE: f64 = 2.5;
const CLOCKWISE_NAME: &str = "CW";
const PERCENT: char = '%';
const OMR_SEPARATOR: &str = " - ";
const SAMPLES_PER_SPAN: usize = 32;
const SKEW_STEPS: usize = 24;
const CAP_MATCH: f64 = 1e-3;
const AUTHORED_MESH_PROVENANCE: &str = "drawn as the builder's own mesh";
const CAPS_AS_SAVED: &str = "only the end caps the file holds shapes for are drawn";
const SAME_POINT: f64 = 1e-9;
const DEFAULT_CONTROL: f64 = 25.0;
const TAU: f64 = std::f64::consts::TAU;
pub const MAX_PATH_PIECES: usize = 50_000;
pub const MAX_FILE_PATH_PIECES: usize = 200_000;
pub const MAX_PATH_CAPS: usize = 1_000;

#[derive(Clone, Debug, PartialEq)]
pub struct DonorPiece {
    pub part: String,
    pub placement: Affine,
    pub inverted: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FlexibleDonor {
    pub donor: String,
    pub pieces: Vec<DonorPiece>,
    pub donor_from: f64,
    pub donor_to: f64,
    pub provenance: String,
    pub unverified: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct FlexibleDonors {
    pub donors: Vec<FlexibleDonor>,
    pub fallback_primitives: Vec<String>,
    pub private_donor_prefixes: Vec<String>,
}

pub fn donor_key(reference: &str) -> String {
    let lower = crate::ldraw::normalize_reference(reference);
    match lower.rsplit_once(OMR_SEPARATOR) {
        Some((_, tail)) => tail.trim().to_string(),
        None => lower,
    }
}

pub struct DonorIndex<'a> {
    donors: HashMap<String, &'a FlexibleDonor>,
    fallback_primitives: HashSet<String>,
    private_donor_prefixes: Vec<String>,
}

impl<'a> DonorIndex<'a> {
    pub fn new(table: &'a FlexibleDonors) -> Self {
        let mut donors = HashMap::new();
        for donor in &table.donors {
            donors.entry(donor_key(&donor.donor)).or_insert(donor);
        }
        DonorIndex {
            donors,
            fallback_primitives: table
                .fallback_primitives
                .iter()
                .map(|primitive| crate::ldraw::normalize_reference(primitive))
                .collect(),
            private_donor_prefixes: table
                .private_donor_prefixes
                .iter()
                .map(|prefix| prefix.to_ascii_lowercase())
                .collect(),
        }
    }

    fn find(&self, reference: &str) -> Option<&'a FlexibleDonor> {
        self.donors.get(&donor_key(reference)).copied()
    }

    pub fn extent(&self, reference: &str) -> Option<(f64, f64)> {
        self.find(reference)
            .map(|donor| (donor.donor_from, donor.donor_to))
    }

    fn is_private_donor(&self, reference: &str) -> bool {
        let key = donor_key(reference);
        self.private_donor_prefixes
            .iter()
            .any(|prefix| key.starts_with(prefix))
    }

    pub fn is_fallback_primitive(&self, reference: &str) -> bool {
        self.fallback_primitives
            .contains(&crate::ldraw::normalize_reference(reference))
    }
}

fn resolvable(value: f64) -> Option<f64> {
    unplaceable(&[value]).is_none().then_some(value)
}

#[derive(Clone, Debug, PartialEq)]
struct Attributes(Vec<(String, String)>);

impl Attributes {
    fn parse(text: &str) -> Attributes {
        let mut out = Vec::new();
        let mut rest = text;
        while let Some(open) = rest.find('[') {
            let Some(close) = rest[open..].find(']') else {
                break;
            };
            let body = &rest[open + 1..open + close];
            if let Some((key, value)) = body.split_once('=') {
                out.push((key.trim().to_string(), value.trim().to_string()));
            }
            rest = &rest[open + close + 1..];
        }
        Attributes(out)
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    fn number(&self, key: &str, default: f64) -> f64 {
        self.get(key)
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|value| value.is_finite())
            .unwrap_or(default)
    }

    fn distance(&self, key: &str, default: f64) -> Option<f64> {
        resolvable(self.number(key, default))
    }

    fn numbers(&self, key: &str) -> Option<Vec<f64>> {
        self.get(key)?
            .split_whitespace()
            .map(|token| token.parse::<f64>().ok().and_then(resolvable))
            .collect()
    }

    fn frame(&self, key: &str, translation: bool) -> Option<Affine> {
        let values = self.numbers(key)?;
        let (offset, rotation) = if translation {
            if values.len() != 12 {
                return None;
            }
            ([values[0], values[1], values[2]], &values[3..])
        } else {
            if values.len() != 9 {
                return None;
            }
            ([0.0; 3], &values[..])
        };
        let r: [f64; 9] = rotation.try_into().ok()?;
        Some(Affine::from_ldraw(offset, r))
    }

    fn sized(&self, key: &str, unit: f64) -> f64 {
        match self.get(key) {
            Some(value) if value.ends_with(PERCENT) => value
                .trim_end_matches(PERCENT)
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v > 0.0)
                .map_or(unit, |percent| unit * percent / 100.0),
            Some(value) => value
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(unit),
            None => unit,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct Pose {
    at: Vec3,
    x: Vec3,
    y: Vec3,
    z: Vec3,
}

fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(a: Vec3, k: f64) -> Vec3 {
    [a[0] * k, a[1] * k, a[2] * k]
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

fn unit(a: Vec3) -> Option<Vec3> {
    let l = length(a);
    (l > SAME_POINT).then(|| scale(a, 1.0 / l))
}

fn lerp(a: Vec3, b: Vec3, t: f64) -> Vec3 {
    add(a, scale(sub(b, a), t))
}

fn columns(m: &Affine) -> [Vec3; 3] {
    let v = m.m;
    [[v[0], v[4], v[8]], [v[1], v[5], v[9]], [v[2], v[6], v[10]]]
}

fn origin(m: &Affine) -> Vec3 {
    [m.m[3], m.m[7], m.m[11]]
}

fn affine(at: Vec3, x: Vec3, y: Vec3, z: Vec3) -> Affine {
    Affine {
        m: [
            x[0], y[0], z[0], at[0], x[1], y[1], z[1], at[1], x[2], y[2], z[2], at[2],
        ],
    }
}

impl Pose {
    fn of(m: &Affine) -> Option<Pose> {
        let [x, y, z] = columns(m);
        let x = unit(x)?;
        let y = unit(y)?;
        let z = unit(z)?;
        Some(Pose {
            at: origin(m),
            x,
            y,
            z,
        })
    }

    fn travel(&self) -> Vec3 {
        scale(self.y, -1.0)
    }

    fn frame(&self) -> Affine {
        affine([0.0; 3], self.x, self.y, self.z)
    }
}

#[derive(Clone, Debug)]
struct PathPoint {
    pose: Pose,
    before: f64,
    after: f64,
    roll_before: f64,
    roll_after: f64,
    circle: Option<Circle>,
}

#[derive(Clone, Copy, Debug)]
struct Circle {
    radius: f64,
    turn: f64,
}

#[derive(Clone, Debug)]
struct Skin {
    part: String,
    color: u32,
    orientation: Affine,
    y_size: f64,
    centre_offset: f64,
    pitch: f64,
    count: usize,
    stretch: bool,
    group: u32,
    part_centre: bool,
    align: f64,
}

#[derive(Clone, Debug)]
struct Cap {
    part: String,
    color: u32,
    pose: Affine,
    end: bool,
    extra: f64,
}

#[derive(Clone, Debug)]
pub struct LdcadPath {
    points: Vec<PathPoint>,
    skins: Vec<Skin>,
    caps: Vec<Cap>,
    looped: bool,
    pub generated_at: Option<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PathPiece {
    pub reference: String,
    pub color: u32,
    pub matrix: Affine,
    pub inverted: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathRebuild {
    pub pieces: Vec<PathPiece>,
    pub caps: Vec<PathPiece>,
    pub dropped_lines: Vec<usize>,
    pub authored_mesh: bool,
    pub unverified: bool,
    pub provenance: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PathRefusal {
    Unreadable,
    NoSection,
    UnknownSection { part: String },
    NoLength,
    TooManyPieces,
    TooManyPiecesInFile,
    TooManyCaps,
}

impl PathRefusal {
    pub fn told_beside_saved_shapes(&self) -> bool {
        match self {
            PathRefusal::Unreadable
            | PathRefusal::NoSection
            | PathRefusal::UnknownSection { .. }
            | PathRefusal::NoLength => false,
            PathRefusal::TooManyPieces
            | PathRefusal::TooManyPiecesInFile
            | PathRefusal::TooManyCaps => true,
        }
    }
}

impl std::fmt::Display for PathRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PathRefusal::Unreadable => write!(f, "its path lines can't be read"),
            PathRefusal::NoSection => write!(f, "it names no section to draw along its path"),
            PathRefusal::UnknownSection { part } => {
                write!(f, "no shape is known for its section {part}")
            }
            PathRefusal::NoLength => write!(f, "its path or its sections have no length"),
            PathRefusal::TooManyPieces => {
                write!(f, "its path takes more than {MAX_PATH_PIECES} pieces")
            }
            PathRefusal::TooManyPiecesInFile => write!(
                f,
                "the file's paths take more than {MAX_FILE_PATH_PIECES} pieces together"
            ),
            PathRefusal::TooManyCaps => {
                write!(f, "its path has more than {MAX_PATH_CAPS} end caps")
            }
        }
    }
}

fn meta_words(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_start();
    let rest = trimmed.strip_prefix('0')?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix(META)?;
    let rest = rest.trim_start();
    let (word, tail) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
    Some((word, tail))
}

pub fn generated_master(body: &str) -> bool {
    body.lines().any(|line| {
        meta_words(line).is_some_and(|(word, tail)| {
            word.eq_ignore_ascii_case(GENERATED) && Attributes::parse(tail).get("master").is_some()
        })
    })
}

fn length_of(value: Option<&str>) -> Option<f64> {
    let value = value.unwrap_or("0");
    let (number, scale) = match value.strip_suffix(MILLIMETRE) {
        Some(number) => (number, LDU_PER_MILLIMETRE),
        None => (value, 1.0),
    };
    let length = number.trim().parse::<f64>().ok().filter(|v| v.is_finite());
    resolvable(length.map_or(0.0, |length| length.max(0.0) * scale))
}

fn color_of(value: Option<&str>) -> u32 {
    value
        .and_then(crate::ldraw::parse_color)
        .unwrap_or(crate::flatten::INHERIT_COLOR)
}

fn declares_path(body: &str) -> bool {
    body.lines().filter_map(meta_words).any(|(word, tail)| {
        word.eq_ignore_ascii_case(CONTENT) && Attributes::parse(tail).get("type") == Some(TYPE_PATH)
    })
}

pub fn holds_path(body: &str) -> bool {
    declares_path(body)
        && body
            .lines()
            .filter_map(meta_words)
            .any(|(word, _)| word.eq_ignore_ascii_case(PATH_POINT))
}

pub fn path_part_names(body: &str) -> impl Iterator<Item = String> + '_ {
    body.lines().filter_map(meta_words).flat_map(|(_, tail)| {
        let attributes = Attributes::parse(tail);
        [DONOR_PART, CAP_PART]
            .into_iter()
            .filter_map(|key| attributes.get(key).map(crate::ldraw::normalize_reference))
            .collect::<Vec<_>>()
    })
}

impl LdcadPath {
    pub fn read(
        body: &str,
        line_index: impl FnMut(usize) -> usize,
    ) -> Option<Result<LdcadPath, PathRefusal>> {
        declares_path(body).then(|| {
            let path = LdcadPath::parsed(body, line_index).ok_or(PathRefusal::Unreadable)?;
            if path.skins.is_empty() {
                return Err(PathRefusal::NoSection);
            }
            if path.points.len() < 2 {
                return Err(PathRefusal::NoLength);
            }
            Ok(path)
        })
    }

    fn parsed(body: &str, mut line_index: impl FnMut(usize) -> usize) -> Option<LdcadPath> {
        let mut looped = None;
        let mut points = Vec::new();
        let mut skins = Vec::new();
        let mut skin_sizes = Vec::new();
        let mut caps = Vec::new();
        let mut generated_at = None;
        for (index, line) in body.lines().enumerate() {
            let Some((word, tail)) = meta_words(line) else {
                continue;
            };
            let attributes = Attributes::parse(tail);
            match word.to_ascii_uppercase().as_str() {
                CONTENT if attributes.get("type") == Some(TYPE_PATH) => {
                    looped = Some(attributes.get("looped") == Some("true"));
                }
                PATH_POINT => {
                    let pose = Pose::of(&attributes.frame("posOri", true)?)?;
                    let radius = attributes.distance("cirR", 0.0)?;
                    let circle = (attributes.get("type") == Some(CIRCLE)).then(|| Circle {
                        radius: radius.abs(),
                        turn: if attributes
                            .get("cirDir")
                            .is_some_and(|dir| dir.ends_with(CLOCKWISE_NAME))
                        {
                            1.0
                        } else {
                            -1.0
                        },
                    });
                    points.push(PathPoint {
                        pose,
                        before: attributes.distance("prevCPDist", DEFAULT_CONTROL)?,
                        after: attributes.distance("nextCPDist", DEFAULT_CONTROL)?,
                        roll_before: attributes.distance("prevYRoll", 0.0)?.to_radians(),
                        roll_after: attributes.distance("nextYRoll", 0.0)?.to_radians(),
                        circle: circle.filter(|c| c.radius > SAME_POINT),
                    });
                }
                PATH_SKIN => {
                    let part = attributes.get(DONOR_PART)?.to_string();
                    skin_sizes.push((
                        attributes.get("donYSize").map(str::to_string),
                        attributes.get("segSize").map(str::to_string),
                    ));
                    skins.push(Skin {
                        part,
                        color: color_of(attributes.get("donCol")),
                        orientation: attributes
                            .frame("donOri", false)
                            .unwrap_or(Affine::IDENTITY),
                        y_size: 1.0,
                        centre_offset: attributes.distance("donCenYOfs", 0.0)?,
                        pitch: 1.0,
                        count: attributes.number("segsCnt", 0.0).max(0.0) as usize,
                        stretch: attributes.get("donFinScale") != Some(NO_SCALE),
                        group: attributes.number("segsGrp", 0.0).max(0.0) as u32,
                        part_centre: attributes.get("donCen") == Some(PART_CENTRE),
                        align: attributes.number("donYAlign", 0.0).clamp(-1.0, 1.0),
                    });
                }
                PATH_CAP => {
                    caps.push(Cap {
                        part: attributes.get(CAP_PART)?.to_string(),
                        color: color_of(attributes.get("color")),
                        pose: attributes.frame("posOri", true)?,
                        end: attributes.get("group") == Some(END_GROUP),
                        extra: length_of(attributes.get("extraLen"))?,
                    });
                }
                GENERATED => generated_at = Some(line_index(index)),
                _ => {}
            }
        }
        let looped = looped?;
        for (skin, (y_size, seg_size)) in skins.iter_mut().zip(skin_sizes) {
            let sizes = Attributes(vec![
                (
                    "y".to_string(),
                    y_size.unwrap_or_else(|| "100%".to_string()),
                ),
                (
                    "s".to_string(),
                    seg_size.unwrap_or_else(|| "100%".to_string()),
                ),
            ]);
            skin.y_size = sizes.sized("y", 1.0);
            skin.pitch = sizes.sized("s", 1.0);
            if !sizes.get("s").is_some_and(|v| v.ends_with(PERCENT)) {
                skin.pitch = -skin.pitch;
            }
        }
        Some(LdcadPath {
            points,
            skins,
            caps,
            looped,
            generated_at,
        })
    }
}

#[derive(Clone, Copy, Debug)]
struct Sample {
    pose: Pose,
    arc: f64,
}

struct Centreline {
    samples: Vec<Sample>,
}

impl Centreline {
    fn length(&self) -> f64 {
        self.samples.last().map_or(0.0, |s| s.arc)
    }

    fn at(&self, arc: f64) -> Pose {
        let samples = &self.samples;
        let arc = arc.clamp(0.0, self.length());
        let next = samples
            .partition_point(|s| s.arc < arc)
            .clamp(1, samples.len() - 1);
        let (a, b) = (samples[next - 1], samples[next]);
        let span = b.arc - a.arc;
        let t = if span > SAME_POINT {
            (arc - a.arc) / span
        } else {
            0.0
        };
        let at = lerp(a.pose.at, b.pose.at, t);
        let chord = unit(sub(b.pose.at, a.pose.at)).unwrap_or(a.pose.travel());
        let x_hint = lerp(a.pose.x, b.pose.x, t);
        frame_along(at, chord, x_hint)
    }
}

fn frame_along(at: Vec3, travel: Vec3, x_hint: Vec3) -> Pose {
    let y = scale(travel, -1.0);
    let x = unit(sub(x_hint, scale(y, dot(x_hint, y))))
        .or_else(|| unit(cross(y, [0.0, 0.0, 1.0])))
        .unwrap_or([1.0, 0.0, 0.0]);
    let z = cross(x, y);
    Pose { at, x, y, z }
}

fn bezier(p0: Vec3, c0: Vec3, c1: Vec3, p1: Vec3, u: f64) -> Vec3 {
    let v = 1.0 - u;
    add(
        add(scale(p0, v * v * v), scale(c0, 3.0 * v * v * u)),
        add(scale(c1, 3.0 * v * u * u), scale(p1, u * u * u)),
    )
}

fn roll_angle(from: Pose, to_x: Vec3, end_x: Vec3) -> f64 {
    let axis = from.y;
    let a = unit(sub(to_x, scale(axis, dot(to_x, axis)))).unwrap_or(from.x);
    let b = unit(sub(end_x, scale(axis, dot(end_x, axis)))).unwrap_or(from.x);
    atan2(dot(cross(a, b), axis), dot(a, b))
}

fn rotate_about(v: Vec3, axis: Vec3, angle: f64) -> Vec3 {
    let (s, c) = (sin(angle), cos(angle));
    add(
        add(scale(v, c), scale(cross(axis, v), s)),
        scale(axis, dot(axis, v) * (1.0 - c)),
    )
}

fn rolled(pose: Pose, angle: f64) -> Pose {
    if angle == 0.0 {
        return pose;
    }
    frame_along(pose.at, pose.travel(), rotate_about(pose.x, pose.y, angle))
}

struct Run {
    points: Vec<(Vec3, Vec3)>,
    x_start: Vec3,
    x_end: Vec3,
}

impl Centreline {
    fn push_run(&mut self, run: &Run) {
        let n = run.points.len();
        if n == 0 {
            return;
        }
        let mut local: Vec<Pose> = Vec::with_capacity(n);
        let mut x = run.x_start;
        for (i, &(at, travel)) in run.points.iter().enumerate() {
            let pose = frame_along(at, travel, x);
            x = pose.x;
            local.push(pose);
            if i + 1 == n {
                let carried = local[i];
                let twist = roll_angle(carried, carried.x, run.x_end);
                for (j, pose) in local.iter_mut().enumerate() {
                    let share = if n > 1 {
                        j as f64 / (n - 1) as f64
                    } else {
                        0.0
                    };
                    let turned = rotate_about(pose.x, pose.y, twist * share);
                    *pose = frame_along(pose.at, pose.travel(), turned);
                }
            }
        }
        for pose in local {
            match self.samples.last_mut() {
                Some(last) if length(sub(last.pose.at, pose.at)) <= SAME_POINT => {
                    last.pose = pose;
                }
                Some(last) => {
                    let arc = last.arc + length(sub(last.pose.at, pose.at));
                    self.samples.push(Sample { pose, arc });
                }
                None => self.samples.push(Sample { pose, arc: 0.0 }),
            }
        }
    }
}

fn bezier_run(from: &PathPoint, start: Pose, to: &PathPoint, end: Pose) -> Run {
    let c0 = add(start.at, scale(start.travel(), from.after));
    let c1 = sub(end.at, scale(end.travel(), to.before));
    let mut points = Vec::with_capacity(SAMPLES_PER_SPAN + 1);
    let raw: Vec<Vec3> = (0..=SAMPLES_PER_SPAN)
        .map(|i| bezier(start.at, c0, c1, end.at, i as f64 / SAMPLES_PER_SPAN as f64))
        .collect();
    for i in 0..raw.len() {
        let a = raw[i.saturating_sub(1)];
        let b = raw[(i + 1).min(raw.len() - 1)];
        let travel = unit(sub(b, a)).unwrap_or(start.travel());
        points.push((raw[i], travel));
    }
    Run {
        points,
        x_start: start.x,
        x_end: end.x,
    }
}

struct Ring {
    centre: Vec3,
    x: Vec3,
    y: Vec3,
    z: Vec3,
    radius: f64,
    turn: f64,
}

impl Ring {
    fn of(point: &PathPoint) -> Option<Ring> {
        let circle = point.circle?;
        Some(Ring {
            centre: point.pose.at,
            x: point.pose.x,
            y: point.pose.y,
            z: point.pose.z,
            radius: circle.radius,
            turn: circle.turn,
        })
    }

    fn on(&self, angle: f64) -> Vec3 {
        add(
            self.centre,
            add(
                scale(self.x, self.radius * cos(angle)),
                scale(self.y, self.radius * sin(angle)),
            ),
        )
    }

    fn angle(&self, at: Vec3) -> f64 {
        let v = sub(at, self.centre);
        atan2(dot(v, self.y), dot(v, self.x))
    }

    fn travel(&self, at: Vec3) -> Vec3 {
        let radial = unit(sub(at, self.centre)).unwrap_or(self.x);
        scale(cross(self.z, radial), self.turn)
    }

    fn pose(&self, at: Vec3) -> Pose {
        let travel = self.travel(at);
        let y = scale(travel, -1.0);
        let x = cross(y, self.z);
        Pose {
            at,
            x,
            y,
            z: self.z,
        }
    }

    fn arc(&self, from: Vec3, to: Vec3) -> Run {
        let a0 = self.angle(from);
        let mut sweep = (self.angle(to) - a0) * self.turn;
        sweep = sweep.rem_euclid(TAU);
        if sweep <= SAME_POINT {
            sweep += TAU;
        }
        let count = ((sweep / TAU) * 4.0 * SAMPLES_PER_SPAN as f64)
            .ceil()
            .max(2.0) as usize;
        let points = (0..=count)
            .map(|i| {
                let at = self.on(a0 + self.turn * sweep * i as f64 / count as f64);
                (at, self.travel(at))
            })
            .collect();
        Run {
            points,
            x_start: self.pose(from).x,
            x_end: self.pose(to).x,
        }
    }
}

fn coplanar(a: &Ring, b: &Ring) -> bool {
    let d = sub(b.centre, a.centre);
    dot(d, a.z).abs() <= SAME_POINT * (1.0 + length(d)) && length(cross(a.z, b.z)) <= SAME_POINT
}

fn skew_link(a: &Ring, b: &Ring, mut ta: Vec3, mut tb: Vec3) -> (Vec3, Vec3) {
    for _ in 0..SKEW_STEPS {
        let chord = unit(sub(tb, ta)).unwrap_or(sub(b.centre, a.centre));
        let radial_a = scale(cross(chord, a.z), a.turn);
        let radial_b = scale(cross(chord, b.z), b.turn);
        if let Some(r) = unit(radial_a) {
            ta = add(a.centre, scale(r, a.radius));
        }
        if let Some(r) = unit(radial_b) {
            tb = add(b.centre, scale(r, b.radius));
        }
    }
    (ta, tb)
}

fn ring_link(a: &Ring, b: &Ring) -> Option<(Vec3, Vec3)> {
    let d = sub(b.centre, a.centre);
    let (dx, dy) = (dot(d, a.x), dot(d, a.y));
    let span = brick_math::trig::planar_length(dx, dy);
    if span <= SAME_POINT {
        return None;
    }
    let (sa, sb) = (a.turn * a.radius, b.turn * b.radius);
    let k = ((sa - sb) / span).clamp(-1.0, 1.0);
    let angle = atan2(dy, dx) - acos(k);
    let n = add(scale(a.x, cos(angle)), scale(a.y, sin(angle)));
    let (ta, tb) = (add(a.centre, scale(n, sa)), add(b.centre, scale(n, sb)));
    if coplanar(a, b) {
        return Some((ta, tb));
    }
    let ta = ring_point(a, ta);
    let tb = ring_point(b, tb);
    Some(skew_link(a, b, ta, tb))
}

fn ring_point(ring: &Ring, at: Vec3) -> Vec3 {
    let v = sub(at, ring.centre);
    let flat = sub(v, scale(ring.z, dot(v, ring.z)));
    add(
        ring.centre,
        scale(unit(flat).unwrap_or(ring.x), ring.radius),
    )
}

fn point_link(ring: &Ring, at: Vec3, leaving: bool) -> Option<Vec3> {
    let d = sub(at, ring.centre);
    let (dx, dy) = (dot(d, ring.x), dot(d, ring.y));
    let span = brick_math::trig::planar_length(dx, dy);
    if span <= ring.radius {
        let radial = unit(d)?;
        return Some(add(ring.centre, scale(radial, ring.radius)));
    }
    let base = atan2(dy, dx);
    let offset = acos((ring.radius / span).clamp(-1.0, 1.0));
    let pick = if leaving {
        base + ring.turn * offset
    } else {
        base - ring.turn * offset
    };
    Some(ring.on(pick))
}

fn straight_run(from: Pose, to: Pose) -> Run {
    let travel = unit(sub(to.at, from.at)).unwrap_or(from.travel());
    let points = (0..=4)
        .map(|i| (lerp(from.at, to.at, i as f64 / 4.0), travel))
        .collect();
    Run {
        points,
        x_start: from.x,
        x_end: to.x,
    }
}

fn centreline(path: &LdcadPath) -> Option<Centreline> {
    let points = &path.points;
    let mut line = Centreline {
        samples: Vec::new(),
    };
    let n = points.len();
    let spans = if path.looped { n } else { n - 1 };

    let mut entry: Vec<Option<Vec3>> = vec![None; n];
    let mut exit: Vec<Option<Vec3>> = vec![None; n];
    for i in 0..spans {
        let j = (i + 1) % n;
        let (a, b) = (&points[i], &points[j]);
        match (Ring::of(a), Ring::of(b)) {
            (Some(ra), Some(rb)) => {
                let (ta, tb) = ring_link(&ra, &rb)?;
                exit[i] = Some(ta);
                entry[j] = Some(tb);
            }
            (Some(ra), None) => exit[i] = Some(point_link(&ra, b.pose.at, true)?),
            (None, Some(rb)) => entry[j] = Some(point_link(&rb, a.pose.at, false)?),
            (None, None) => {}
        }
    }
    if !path.looped {
        if let Some(ring) = Ring::of(&points[0]) {
            entry[0] = Some(open_start(&ring));
        }
        if let Some(ring) = Ring::of(&points[n - 1]) {
            exit[n - 1] = Some(open_start(&ring));
        }
    }
    for i in 0..n {
        let point = &points[i];
        if let Some(ring) = Ring::of(point) {
            let from = entry[i]?;
            let to = exit[i]?;
            line.push_run(&ring.arc(from, to));
        }
        if i < spans {
            let j = (i + 1) % n;
            let next = &points[j];
            let start = match (Ring::of(point), exit[i]) {
                (Some(ring), Some(at)) => ring.pose(at),
                _ => point.pose,
            };
            let end = match (Ring::of(next), entry[j]) {
                (Some(ring), Some(at)) => ring.pose(at),
                _ => next.pose,
            };
            let start = rolled(start, point.roll_after);
            let end = rolled(end, next.roll_before);
            if point.circle.is_some() && next.circle.is_some() {
                line.push_run(&straight_run(start, end));
            } else {
                line.push_run(&bezier_run(point, start, next, end));
            }
        }
    }
    (line.samples.len() >= 2 && line.length() > SAME_POINT).then_some(line)
}

fn open_start(ring: &Ring) -> Vec3 {
    let travel = scale(ring.y, -1.0);
    add(
        ring.centre,
        scale(cross(ring.z, travel), -ring.radius * ring.turn),
    )
}

struct ResolvedDonor {
    pieces: Vec<DonorPiece>,
    from: f64,
    to: f64,
    unverified: bool,
    provenance: Option<String>,
}

struct ResolvedSkin<'a> {
    skin: &'a Skin,
    donor: ResolvedDonor,
}

fn own_piece(reference: &str) -> Vec<DonorPiece> {
    vec![DonorPiece {
        part: reference.to_string(),
        placement: Affine::IDENTITY,
        inverted: false,
    }]
}

fn resolve_donor(
    reference: &str,
    donors: &DonorIndex,
    embedded: &dyn Fn(&str) -> Option<(f64, f64)>,
) -> Option<ResolvedDonor> {
    if let Some((from, to)) = embedded(reference) {
        return Some(ResolvedDonor {
            pieces: own_piece(reference),
            from,
            to,
            unverified: donors.find(reference).is_some_and(|d| d.unverified),
            provenance: donors.find(reference).map(|d| d.provenance.clone()),
        });
    }
    donors.find(reference).map(|donor| ResolvedDonor {
        pieces: donor.pieces.clone(),
        from: donor.donor_from,
        to: donor.donor_to,
        unverified: donor.unverified,
        provenance: Some(donor.provenance.clone()),
    })
}

fn standing_keys<'a>(
    donor: &str,
    found: Option<&'a ResolvedDonor>,
) -> impl Iterator<Item = String> + 'a {
    let pieces = found.map_or(&[][..], |found| &found.pieces);
    std::iter::once(donor_key(donor)).chain(pieces.iter().map(|piece| donor_key(&piece.part)))
}

fn resolve_skin<'a>(
    skin: &'a Skin,
    donors: &DonorIndex,
    embedded: &dyn Fn(&str) -> Option<(f64, f64)>,
) -> Option<ResolvedSkin<'a>> {
    resolve_donor(&skin.part, donors, embedded).map(|donor| ResolvedSkin { skin, donor })
}

pub fn placed_part(line: &str) -> Option<std::ops::Range<usize>> {
    let (word, tail) = meta_words(line)?;
    let attribute = match word.to_ascii_uppercase().as_str() {
        PATH_SKIN => DONOR_PART,
        PATH_CAP => CAP_PART,
        _ => return None,
    };
    let mut from = line.len() - tail.len();
    while let Some(open) = line[from..].find('[') {
        let start = from + open + 1;
        let end = start + line[start..].find(']')?;
        match line[start..end].split_once('=') {
            Some((name, value)) if name.trim() == attribute => return Some(end - value.len()..end),
            _ => from = end + 1,
        }
    }
    None
}

pub struct CapPlace {
    pub keys: [String; 2],
    pub color: u32,
    pub matrix: Affine,
}

pub fn same_place(a: &Affine, b: &Affine) -> bool {
    a.m.iter()
        .zip(b.m)
        .all(|(one, other)| (one - other).abs() <= CAP_MATCH)
}

pub fn cap_places(body: &str) -> Vec<Vec<CapPlace>> {
    let Some(path) = LdcadPath::read(body, |raw| raw)
        .and_then(Result::ok)
        .filter(|path| !path.caps.is_empty() && path.caps.len() <= MAX_PATH_CAPS)
    else {
        return Vec::new();
    };
    let file = crate::ldraw::parse(body);
    let generated_at = path.generated_at.unwrap_or(0);
    path.caps
        .iter()
        .map(|cap| {
            let place = |reference: &str, color: u32, matrix: Affine| CapPlace {
                keys: [donor_key(&cap.part), donor_key(reference)],
                color,
                matrix,
            };
            let (named, others): (Vec<CapPlace>, Vec<CapPlace>) = file
                .lines
                .iter()
                .zip(&file.source_lines)
                .filter(|(_, &at)| at >= generated_at)
                .filter_map(|(line, _)| match line {
                    Line::Subfile {
                        color,
                        matrix,
                        reference,
                        ..
                    } if length(sub(origin(matrix), origin(&cap.pose))) <= CAP_MATCH => {
                        Some(place(reference, *color, *matrix))
                    }
                    _ => None,
                })
                .partition(|place| place.keys[0] == place.keys[1]);
            named
                .into_iter()
                .chain([place(&cap.part, cap.color, cap.pose)])
                .chain(others)
                .collect()
        })
        .collect()
}

pub struct PathReference<'a> {
    pub index: usize,
    pub reference: &'a str,
    pub color: u32,
    pub matrix: Affine,
}

struct PlacedReference<'a> {
    reference: &'a PathReference<'a>,
    key: String,
    primitive: bool,
    lifted: bool,
}

fn ordinary_cap(reference: &str, donors: &DonorIndex) -> bool {
    !donors.is_private_donor(reference) && !donors.is_fallback_primitive(reference)
}

pub struct PathContent<'a> {
    pub loose: bool,
    pub references: Vec<PathReference<'a>>,
}

struct SkinRun {
    members: Vec<usize>,
}

fn skin_runs(skins: &[Skin]) -> Vec<SkinRun> {
    let mut runs: Vec<SkinRun> = Vec::new();
    for (index, skin) in skins.iter().enumerate() {
        match runs.last_mut() {
            Some(run) if skin.group != 0 && skins[run.members[0]].group == skin.group => {
                run.members.push(index);
            }
            _ => runs.push(SkinRun {
                members: vec![index],
            }),
        }
    }
    runs
}

fn extended(line: &mut Centreline, before: f64, after: f64) {
    if before > SAME_POINT {
        let first = line.samples[0];
        let at = sub(first.pose.at, scale(first.pose.travel(), before));
        for sample in &mut line.samples {
            sample.arc += before;
        }
        line.samples.insert(
            0,
            Sample {
                pose: Pose { at, ..first.pose },
                arc: 0.0,
            },
        );
    }
    if after > SAME_POINT {
        let last = line.samples[line.samples.len() - 1];
        let at = add(last.pose.at, scale(last.pose.travel(), after));
        line.samples.push(Sample {
            pose: Pose { at, ..last.pose },
            arc: last.arc + after,
        });
    }
}

impl LdcadPath {
    pub fn skin_colors(&self) -> Vec<u32> {
        self.skins.iter().map(|skin| skin.color).collect()
    }

    fn cap_fallback(&self, reference: &PathReference) -> bool {
        let at = origin(&reference.matrix);
        self.caps
            .iter()
            .any(|cap| length(sub(origin(&cap.pose), at)) <= CAP_MATCH)
    }

    pub fn rebuild(
        &self,
        content: &PathContent,
        donors: &DonorIndex,
        embedded: &dyn Fn(&str) -> Option<(f64, f64)>,
        fallback_section: &dyn Fn(&str) -> bool,
        mesh_section: &dyn Fn(&str) -> bool,
        pieces_left: usize,
    ) -> Result<Option<PathRebuild>, PathRefusal> {
        let authored_mesh =
            content.loose || content.references.iter().any(|r| mesh_section(r.reference));
        if authored_mesh {
            let mut rebuild = PathRebuild {
                authored_mesh: true,
                provenance: vec![AUTHORED_MESH_PROVENANCE.to_owned()],
                ..PathRebuild::default()
            };
            if self.caps.len() > MAX_PATH_CAPS {
                let told = format!("{CAPS_AS_SAVED}: {}", PathRefusal::TooManyCaps);
                rebuild.note(Some(&told));
            } else {
                self.lift_caps(content, donors, embedded, &mut rebuild);
            }
            return Ok(Some(rebuild));
        }
        if self.caps.len() > MAX_PATH_CAPS {
            return Err(PathRefusal::TooManyCaps);
        }
        if self.points.len().max(self.skins.len()) > MAX_PATH_PIECES {
            return Err(PathRefusal::TooManyPieces);
        }
        let mut line = centreline(self).ok_or(PathRefusal::NoLength)?;
        if !self.looped {
            let before = self
                .caps
                .iter()
                .filter(|cap| !cap.end)
                .map(|cap| cap.extra)
                .fold(0.0, f64::max);
            let after = self
                .caps
                .iter()
                .filter(|cap| cap.end)
                .map(|cap| cap.extra)
                .fold(0.0, f64::max);
            extended(&mut line, before, after);
        }
        let total = line.length();
        let resolved: Vec<Option<ResolvedSkin>> = self
            .skins
            .iter()
            .map(|skin| resolve_skin(skin, donors, embedded))
            .collect();
        let cap_keys: HashSet<String> = self.caps.iter().map(|cap| donor_key(&cap.part)).collect();
        let mut dropped = Vec::new();
        let mut placed: HashSet<String> = HashSet::new();
        let mut fallback = false;
        for reference in &content.references {
            let body_fallback = fallback_section(reference.reference)
                || (donors.is_fallback_primitive(reference.reference)
                    && !self.cap_fallback(reference));
            if body_fallback {
                dropped.push(reference.index);
                fallback = true;
            } else {
                placed.insert(donor_key(reference.reference));
            }
        }
        let generated = self.generated_at.is_some();
        let body_placed = placed.iter().any(|key| !cap_keys.contains(key));
        if generated && !fallback && body_placed {
            return Ok(None);
        }
        let mut rebuild = PathRebuild {
            dropped_lines: dropped,
            ..PathRebuild::default()
        };
        let standing: Vec<bool> = self
            .skins
            .iter()
            .zip(&resolved)
            .map(|(skin, found)| {
                let donor = found.as_ref().map(|found| &found.donor);
                standing_keys(&skin.part, donor).any(|key| placed.contains(&key))
            })
            .collect();
        let nominal: Vec<f64> = self
            .skins
            .iter()
            .zip(&resolved)
            .map(|(skin, found)| {
                let extent = found
                    .as_ref()
                    .map_or(1.0, |r| (r.donor.to - r.donor.from).abs());
                let size = extent * skin.y_size;
                if skin.pitch < 0.0 {
                    -skin.pitch
                } else {
                    size * skin.pitch
                }
            })
            .collect();
        let runs = skin_runs(&self.skins);
        let run_pitch = |run: &SkinRun| -> f64 {
            run.members.iter().map(|&m| nominal[m]).sum::<f64>() / run.members.len() as f64
        };
        let run_count = |run: &SkinRun| -> usize {
            run.members
                .iter()
                .fold(0, |count, &m| count.saturating_add(self.skins[m].count))
        };
        let fixed: f64 = runs
            .iter()
            .filter(|run| run_count(run) > 0)
            .map(|run| {
                run.members
                    .iter()
                    .map(|&m| nominal[m] * self.skins[m].count as f64)
                    .sum::<f64>()
            })
            .sum();
        let squeeze = if fixed > total && fixed > SAME_POINT {
            total / fixed
        } else {
            1.0
        };
        let left = (total - fixed * squeeze).max(0.0);
        let free_weight: f64 = runs
            .iter()
            .filter(|run| run_count(run) == 0)
            .map(run_pitch)
            .sum();
        let mut cursor = 0.0;
        let mut spans = Vec::with_capacity(runs.len());
        let mut pieces = 0usize;
        for run in &runs {
            let count_fixed = run_count(run);
            let pitch = run_pitch(run);
            let span = if count_fixed > 0 {
                run.members
                    .iter()
                    .map(|&m| nominal[m] * self.skins[m].count as f64)
                    .sum::<f64>()
                    * squeeze
            } else if free_weight > SAME_POINT {
                left * pitch / free_weight
            } else {
                0.0
            };
            let start = cursor;
            cursor += span;
            if span <= SAME_POINT {
                continue;
            }
            let count = if count_fixed > 0 {
                count_fixed
            } else {
                (span / pitch.max(SAME_POINT)).round().max(1.0) as usize
            };
            let most_donor_pieces = run
                .members
                .iter()
                .filter_map(|&m| resolved[m].as_ref())
                .map(|found| found.donor.pieces.len())
                .fold(1, usize::max);
            pieces = pieces.saturating_add(count.saturating_mul(most_donor_pieces));
            spans.push((run, start, span, count));
        }
        if pieces > MAX_PATH_PIECES {
            return Err(PathRefusal::TooManyPieces);
        }
        if pieces > pieces_left {
            return Err(PathRefusal::TooManyPiecesInFile);
        }
        for (run, start, span, count) in spans {
            let order: Vec<usize> = if run_count(run) > 0 {
                run.members
                    .iter()
                    .flat_map(|&m| std::iter::repeat_n(m, self.skins[m].count))
                    .collect()
            } else {
                (0..count)
                    .map(|k| run.members[k % run.members.len()])
                    .collect()
            };
            let weights: f64 = order.iter().map(|&m| nominal[m]).sum();
            let mut s = start;
            for &m in &order {
                let skin = &self.skins[m];
                let s0 = s;
                let s1 = s + span * nominal[m] / weights.max(SAME_POINT);
                s = s1;
                let found = resolved[m]
                    .as_ref()
                    .ok_or_else(|| PathRefusal::UnknownSection {
                        part: skin.part.clone(),
                    })?;
                if standing[m] {
                    continue;
                }
                rebuild.unverified |= found.donor.unverified;
                rebuild.note(found.donor.provenance.as_deref());
                let donor = segment_matrix(&line, s0, s1, found);
                for piece in &found.donor.pieces {
                    rebuild.pieces.push(PathPiece {
                        reference: piece.part.clone(),
                        color: skin.color,
                        matrix: donor.then(&piece.placement),
                        inverted: piece.inverted,
                    });
                }
            }
        }
        self.lift_caps(content, donors, embedded, &mut rebuild);
        if rebuild.pieces.is_empty() && rebuild.caps.is_empty() {
            return Err(PathRefusal::NoLength);
        }
        Ok(Some(rebuild))
    }

    fn lift_caps(
        &self,
        content: &PathContent,
        donors: &DonorIndex,
        embedded: &dyn Fn(&str) -> Option<(f64, f64)>,
        rebuild: &mut PathRebuild,
    ) {
        let mut placed: Vec<PlacedReference> = content
            .references
            .iter()
            .filter(|r| rebuild.dropped_lines.binary_search(&r.index).is_err())
            .map(|reference| PlacedReference {
                reference,
                key: donor_key(reference.reference),
                primitive: donors.is_fallback_primitive(reference.reference),
                lifted: false,
            })
            .collect();
        for cap in &self.caps {
            let found = resolve_donor(&cap.part, donors, embedded);
            let keys: Vec<String> = standing_keys(&cap.part, found.as_ref()).collect();
            let at = origin(&cap.pose);
            let mut kept: Vec<&mut PlacedReference> = placed
                .iter_mut()
                .filter(|r| {
                    !r.lifted
                        && length(sub(origin(&r.reference.matrix), at)) <= CAP_MATCH
                        && (r.primitive || keys.contains(&r.key))
                })
                .collect();
            let own = embedded(&cap.part).is_some() || ordinary_cap(&cap.part, donors);
            if own {
                let lifted = kept.first().map(|r| r.reference).map_or_else(
                    || PathPiece {
                        reference: cap.part.clone(),
                        color: cap.color,
                        matrix: cap.pose,
                        inverted: false,
                    },
                    |r| PathPiece {
                        reference: if ordinary_cap(r.reference, donors)
                            || embedded(r.reference).is_some()
                        {
                            r.reference.to_string()
                        } else {
                            cap.part.clone()
                        },
                        color: r.color,
                        matrix: r.matrix,
                        inverted: false,
                    },
                );
                for r in &mut kept {
                    r.lifted = true;
                    rebuild.dropped_lines.push(r.reference.index);
                }
                rebuild.caps.push(lifted);
                continue;
            }
            if !kept.is_empty() {
                continue;
            }
            if let Some(found) = found {
                rebuild.unverified |= found.unverified;
                rebuild.note(found.provenance.as_deref());
                for piece in &found.pieces {
                    let placed = PathPiece {
                        reference: piece.part.clone(),
                        color: cap.color,
                        matrix: cap.pose.then(&piece.placement),
                        inverted: piece.inverted,
                    };
                    if ordinary_cap(&piece.part, donors) && !piece.inverted {
                        rebuild.caps.push(placed);
                    } else {
                        rebuild.pieces.push(placed);
                    }
                }
            }
        }
        brick_math::sort(&mut rebuild.dropped_lines);
    }
}

impl PathRebuild {
    fn note(&mut self, provenance: Option<&str>) {
        if let Some(provenance) = provenance {
            if !self.provenance.iter().any(|known| known == provenance) {
                self.provenance.push(provenance.to_string());
            }
        }
    }
}

fn segment_matrix(line: &Centreline, s0: f64, s1: f64, skin: &ResolvedSkin) -> Affine {
    let a = line.at(s0);
    let b = line.at(s1);
    let mid = line.at(0.5 * (s0 + s1));
    let chord = sub(b.at, a.at);
    let travel = unit(chord).unwrap_or(mid.travel());
    let path = frame_along(lerp(a.at, b.at, 0.5), travel, mid.x);
    let oriented = path.frame().then(&skin.skin.orientation);
    let [x, y, z] = columns(&oriented);
    let extent = skin.donor.to - skin.donor.from;
    let along = if skin.skin.stretch {
        length(chord) / extent.abs().max(SAME_POINT)
    } else {
        skin.skin.y_size
    };
    let y_scaled = scale(unit(y).unwrap_or(y), along * extent.signum());
    let centre = if skin.skin.part_centre {
        0.0
    } else {
        0.5 * (skin.donor.from + skin.donor.to)
    };
    let centre_in_donor = centre + skin.skin.centre_offset;
    let shift = skin.skin.align * 0.5 * (length(chord) - along * extent.abs());
    let at = sub(
        add(path.at, scale(travel, shift)),
        scale(y_scaled, centre_in_donor),
    );
    affine(at, x, y_scaled, z)
}

pub fn path_offsets(body: &str, points: &[Vec3]) -> Option<Vec<f64>> {
    let path = LdcadPath::read(body, |raw| raw)?.ok()?;
    let line = centreline(&path)?;
    Some(
        points
            .iter()
            .map(|&p| {
                let mut best = f64::INFINITY;
                for pair in line.samples.windows(2) {
                    let (a, b) = (pair[0].pose.at, pair[1].pose.at);
                    let ab = sub(b, a);
                    let len2 = dot(ab, ab);
                    let t = if len2 > 0.0 {
                        (dot(sub(p, a), ab) / len2).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    best = best.min(length(sub(p, add(a, scale(ab, t)))));
                }
                best
            })
            .collect(),
    )
}
