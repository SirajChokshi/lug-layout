use brick_math::affine::{Affine, Vec3};
use brick_math::trig::{acos, atan2, cos, sin};

const META: &str = "!LDCAD";
const CONTENT: &str = "CONTENT";
const PATH_POINT: &str = "PATH_POINT";
const PATH_SKIN: &str = "PATH_SKIN";
const PATH_CAP: &str = "PATH_CAP";
const GENERATED: &str = "GENERATED";
const TYPE_PATH: &str = "path";
const CIRCLE: &str = "circle";
const DEFORM: &str = "deform";
const CLOCKWISE_NAME: &str = "CW";
const PERCENT: char = '%';
const OMR_SEPARATOR: &str = " - ";
const SAMPLES_PER_SPAN: usize = 32;
const SAME_POINT: f64 = 1e-9;
const DEFAULT_CONTROL: f64 = 25.0;
const TAU: f64 = std::f64::consts::TAU;

#[derive(Clone, Debug, PartialEq)]
pub struct FlexibleDonor {
    pub donor: String,
    pub part: String,
    pub placement: Affine,
    pub donor_from: f64,
    pub donor_to: f64,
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

impl FlexibleDonors {
    fn find(&self, reference: &str) -> Option<&FlexibleDonor> {
        let key = donor_key(reference);
        self.donors
            .iter()
            .find(|donor| donor_key(&donor.donor) == key)
    }

    fn is_private_donor(&self, reference: &str) -> bool {
        let key = donor_key(reference);
        self.private_donor_prefixes
            .iter()
            .any(|prefix| key.starts_with(&prefix.to_ascii_lowercase()))
    }

    pub fn is_fallback_primitive(&self, reference: &str) -> bool {
        let key = crate::ldraw::normalize_reference(reference);
        self.fallback_primitives
            .iter()
            .any(|primitive| crate::ldraw::normalize_reference(primitive) == key)
    }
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

    fn numbers(&self, key: &str) -> Option<Vec<f64>> {
        let values: Option<Vec<f64>> = self
            .get(key)?
            .split_whitespace()
            .map(|token| token.parse::<f64>().ok().filter(|v| v.is_finite()))
            .collect();
        values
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
    deform: bool,
}

#[derive(Clone, Debug)]
struct Cap {
    part: String,
    color: u32,
    pose: Affine,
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
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathRebuild {
    pub pieces: Vec<PathPiece>,
    pub dropped_lines: Vec<usize>,
    pub drop_loose: bool,
    pub mesh_section: Option<usize>,
    pub unresolved: bool,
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

fn color_of(value: Option<&str>) -> u32 {
    value
        .and_then(crate::ldraw::parse_color)
        .unwrap_or(crate::flatten::INHERIT_COLOR)
}

impl LdcadPath {
    pub fn read(body: &str, mut line_index: impl FnMut(usize) -> usize) -> Option<LdcadPath> {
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
                    let circle = (attributes.get("type") == Some(CIRCLE)).then(|| Circle {
                        radius: attributes.number("cirR", 0.0).abs(),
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
                        before: attributes.number("prevCPDist", DEFAULT_CONTROL),
                        after: attributes.number("nextCPDist", DEFAULT_CONTROL),
                        circle: circle.filter(|c| c.radius > SAME_POINT),
                    });
                }
                PATH_SKIN => {
                    let part = attributes.get("donPart")?.to_string();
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
                        centre_offset: attributes.number("donCenYOfs", 0.0),
                        pitch: 1.0,
                        count: attributes.number("segsCnt", 0.0).max(0.0) as usize,
                        deform: attributes.get("donPlace") == Some(DEFORM),
                    });
                }
                PATH_CAP => {
                    caps.push(Cap {
                        part: attributes.get("part")?.to_string(),
                        color: color_of(attributes.get("color")),
                        pose: attributes.frame("posOri", true)?,
                    });
                }
                GENERATED => generated_at = Some(line_index(index)),
                _ => {}
            }
        }
        let looped = looped?;
        if points.len() < 2 || skins.is_empty() {
            return None;
        }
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
            match self.samples.last() {
                Some(last) if length(sub(last.pose.at, pose.at)) <= SAME_POINT => {}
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
    Some((add(a.centre, scale(n, sa)), add(b.centre, scale(n, sb))))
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

struct ResolvedSkin<'a> {
    skin: &'a Skin,
    reference: String,
    placement: Affine,
    from: f64,
    to: f64,
}

fn resolve_skin<'a>(
    skin: &'a Skin,
    donors: &FlexibleDonors,
    embedded: &dyn Fn(&str) -> bool,
) -> Option<ResolvedSkin<'a>> {
    if let Some(donor) = donors.find(&skin.part) {
        if embedded(&skin.part) && donors.is_fallback_primitive(&donor.part) {
            return Some(ResolvedSkin {
                skin,
                reference: skin.part.clone(),
                placement: Affine::IDENTITY,
                from: donor.donor_from,
                to: donor.donor_to,
            });
        }
        let reference = donor.part.clone();
        return Some(ResolvedSkin {
            skin,
            reference,
            placement: donor.placement,
            from: donor.donor_from,
            to: donor.donor_to,
        });
    }
    if embedded(&skin.part) || !donors.is_private_donor(&skin.part) {
        return Some(ResolvedSkin {
            skin,
            reference: skin.part.clone(),
            placement: Affine::IDENTITY,
            from: 0.0,
            to: 1.0,
        });
    }
    None
}

pub struct PathContent<'a> {
    pub loose: bool,
    pub references: Vec<(usize, &'a str)>,
}

impl LdcadPath {
    pub fn rebuild(
        &self,
        content: &PathContent,
        donors: &FlexibleDonors,
        embedded: &dyn Fn(&str) -> bool,
        fallback_section: &dyn Fn(&str) -> bool,
    ) -> Option<PathRebuild> {
        let line = centreline(self)?;
        let total = line.length();
        let resolved: Vec<Option<ResolvedSkin>> = self
            .skins
            .iter()
            .map(|skin| resolve_skin(skin, donors, embedded))
            .collect();
        let cap_names: Vec<String> = self
            .caps
            .iter()
            .map(|cap| crate::ldraw::normalize_reference(&cap.part))
            .collect();
        let mut dropped = Vec::new();
        let mut placed: Vec<String> = Vec::new();
        let mut fallback = content.loose;
        for &(index, reference) in &content.references {
            if fallback_section(reference) || donors.is_fallback_primitive(reference) {
                dropped.push(index);
                fallback = true;
            } else {
                placed.push(crate::ldraw::normalize_reference(reference));
            }
        }
        let generated = self.generated_at.is_some();
        let body_placed = placed.iter().any(|name| !cap_names.contains(name));
        if generated && !fallback && body_placed && !self.skins.iter().any(|s| s.deform) {
            return None;
        }
        let mut rebuild = PathRebuild {
            dropped_lines: dropped,
            ..PathRebuild::default()
        };
        let extents: Vec<f64> = resolved
            .iter()
            .map(|r| r.as_ref().map_or(1.0, |r| (r.to - r.from).abs()))
            .collect();
        let nominal: Vec<f64> = self
            .skins
            .iter()
            .zip(&extents)
            .map(|(skin, extent)| {
                let size = extent * skin.y_size;
                if skin.pitch < 0.0 {
                    -skin.pitch
                } else {
                    size * skin.pitch
                }
            })
            .collect();
        let fixed: f64 = self
            .skins
            .iter()
            .zip(&nominal)
            .filter(|(skin, _)| skin.count > 0)
            .map(|(skin, pitch)| pitch * skin.count as f64)
            .sum();
        let free = self.skins.iter().filter(|s| s.count == 0).count();
        let squeeze = if fixed > total && fixed > SAME_POINT {
            total / fixed
        } else {
            1.0
        };
        let left = (total - fixed * squeeze).max(0.0);
        let free_weight: f64 = self
            .skins
            .iter()
            .zip(&nominal)
            .filter(|(skin, _)| skin.count == 0)
            .map(|(_, pitch)| *pitch)
            .sum();
        let mut cursor = 0.0;
        let mut unresolved = false;
        for (index, skin) in self.skins.iter().enumerate() {
            let pitch = nominal[index];
            let span = if skin.count > 0 {
                pitch * skin.count as f64 * squeeze
            } else if free > 0 && free_weight > SAME_POINT {
                left * pitch / free_weight
            } else {
                0.0
            };
            let start = cursor;
            cursor += span;
            if span <= SAME_POINT {
                continue;
            }
            let already = placed
                .iter()
                .any(|name| *name == crate::ldraw::normalize_reference(&skin.part));
            if already && !skin.deform {
                continue;
            }
            let Some(found) = resolved[index].as_ref() else {
                unresolved = true;
                continue;
            };
            let count = if skin.count > 0 {
                skin.count
            } else {
                (span / pitch.max(SAME_POINT)).round().max(1.0) as usize
            };
            for k in 0..count {
                let s0 = start + span * k as f64 / count as f64;
                let s1 = start + span * (k + 1) as f64 / count as f64;
                rebuild.pieces.push(PathPiece {
                    reference: found.reference.clone(),
                    color: skin.color,
                    matrix: segment_matrix(&line, s0, s1, found),
                });
            }
        }
        if !generated {
            for cap in &self.caps {
                rebuild.pieces.push(PathPiece {
                    reference: cap.part.clone(),
                    color: cap.color,
                    matrix: cap.pose,
                });
            }
        }
        if unresolved {
            rebuild.pieces.clear();
            rebuild.dropped_lines.clear();
            rebuild.unresolved = true;
            return Some(rebuild);
        }
        rebuild.drop_loose = content.loose;
        (!rebuild.pieces.is_empty() || rebuild.drop_loose).then_some(rebuild)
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
    let extent = skin.to - skin.from;
    let chord_length = length(chord);
    let y_scaled = scale(
        unit(y).unwrap_or(y),
        chord_length / extent.abs().max(SAME_POINT) * extent.signum(),
    );
    let centre_in_donor = 0.5 * (skin.from + skin.to) + skin.skin.centre_offset;
    let at = sub(path.at, scale(y_scaled, centre_in_donor));
    let donor = affine(at, x, y_scaled, z);
    donor.then(&skin.placement)
}
