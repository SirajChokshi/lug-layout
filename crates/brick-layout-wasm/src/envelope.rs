use brick_connect::Gender;
use brick_layout::part_columns::{turned_columns, ColumnFrame, PartBox, PartColumn};
use lug_engine::rolling::{
    riding_trains, AuthoredVehicle, BandStep, Bogie, Check, Contact, Coupler, CouplerFace,
    EdgeRail, Envelope, ExactRational, Guide, Guideway, LocalBox, Matrix, ModelFrame, Outline,
    Passing, Progress, RailBand, RailBandSpan, Real, Rigid, RollingRow, Section, Train, Verdict,
    WheelProfile, WheelSource, WorldBox,
};
use lug_engine::track::laid::ZETA_COEFFICIENTS;
use lug_engine::track::{LaidTrack, Route, Segment, TrackPose};

use crate::faces::{Shapes, FACE_WORDS};
use crate::held_at;
use crate::lattice::BAD_POSE;
use crate::state::State;
use crate::volumes::{Held, VolumeWorlds};
use crate::STATE;

pub const ENVELOPE_CLEAR: i32 = 0;
pub const ENVELOPE_CONFLICT: i32 = 1;
pub const ENVELOPE_UNSURE: i32 = 2;
pub const UNKNOWN_GUIDEWAY: i32 = -80;
pub const UNKNOWN_ENVELOPE: i32 = -81;
pub const BAD_ENVELOPE_STAGING: i32 = -82;
pub const BAD_SECTION: i32 = -83;
pub const WORK_PENDING: i32 = -84;
pub const NO_CHECK: i32 = -85;
const EDGE_BIN_STEPS: f64 = 2.0;

pub(crate) const ROUTE_WORDS: usize = 2 * (ZETA_COEFFICIENTS + 1) + 2;
const ROUTE_FLOATS: usize = 5;
const SEGMENT_FLOATS: usize = 3;
const SEGMENT_ARC: f64 = 1.0;
const SECTION_WORDS: usize = 7;
const GUIDE_FLOATS: usize = 4;
const BOGIE_FLOATS: usize = 5;
const BOX_FLOATS: usize = 6;
const COLUMN_WORDS: usize = 8;
const COLUMN_FRAME_FLOATS: usize = 4;
const WHOLE_PARTS: u32 = 4;
const MODEL_WORDS: usize = 7;
const FORGOTTEN_CHECK: u32 = 0;
const GUIDE_BOGIE: u32 = 1;
const SEGMENT_OUT_FLOATS: usize = 4;

#[derive(Default)]
pub struct Envelopes {
    guideways: Vec<Option<LaidTrack>>,
    envelopes: Vec<Option<Envelope>>,
    outlines: Vec<Option<Outline>>,
    checks: Vec<Option<ModelCheck>>,
    passing: Vec<Option<Passing>>,
    pub(crate) out_floats: Vec<f64>,
    out_routes: Vec<u32>,
}

struct ModelParts {
    held: Held,
    boxes: Vec<(i32, PartBox)>,
}

struct Obstacles {
    world: u32,
    models: Vec<ModelParts>,
    stud_reach_ldu: f64,
}

impl Obstacles {
    fn columns(&self, volumes: &mut VolumeWorlds) -> Option<Vec<WorldBox>> {
        let world = volumes.world_mut(self.world)?;
        let mut split = false;
        let mut out = Vec::new();
        for ModelParts { held, boxes } in &self.models {
            match world.column_boxes(held.key, held.pose, boxes, self.stud_reach_ldu) {
                Some(columns) => {
                    split = true;
                    out.extend(columns.iter().map(world_box));
                }
                None => out.extend(boxes.iter().map(|(_, b)| world_box(b))),
            }
        }
        split.then_some(out)
    }
}

struct ModelCheck {
    check: Check,
    budget: u32,
    parts: Option<Obstacles>,
}

fn world_box(b: &PartBox) -> WorldBox {
    WorldBox {
        min: [b[0], b[1], b[2]],
        max: [b[3], b[4], b[5]],
    }
}

fn slot<T>(slots: &mut Vec<Option<T>>, value: T) -> i32 {
    match slots.iter().position(Option::is_none) {
        Some(free) => {
            slots[free] = Some(value);
            free as i32
        }
        None => {
            slots.push(Some(value));
            (slots.len() - 1) as i32
        }
    }
}

struct Reader<'a, T> {
    items: &'a [T],
    at: usize,
}

impl<'a, T: Copy> Reader<'a, T> {
    fn new(items: &'a [T]) -> Self {
        Reader { items, at: 0 }
    }

    fn holds(&self, count: usize, each: usize) -> bool {
        count
            .checked_mul(each)
            .is_some_and(|items| items <= self.items.len() - self.at)
    }

    fn take(&mut self, count: usize) -> Option<&'a [T]> {
        let taken = self.items.get(self.at..self.at.checked_add(count)?)?;
        self.at += count;
        Some(taken)
    }
}

fn pose(words: &[u32]) -> Option<TrackPose> {
    let mut coefficients = [0i64; ZETA_COEFFICIENTS];
    for (k, word) in words.get(..ZETA_COEFFICIENTS)?.iter().enumerate() {
        coefficients[k] = i64::from(*word as i32);
    }
    Some(TrackPose {
        coefficients,
        heading: u8::try_from(*words.get(ZETA_COEFFICIENTS)?).ok()?,
    })
}

fn rail(floats: &[f64]) -> Option<RailBand> {
    let [low, high, slope] = <[f64; 3]>::try_from(floats.get(..3)?).ok()?;
    if !(low.is_finite() && high.is_finite() && slope.is_finite()) || low > high || slope < 0.0 {
        return None;
    }
    Some(RailBand {
        low: Real::exact(low),
        high: Real::exact(high),
        slope,
    })
}

fn routes_of(
    count: usize,
    words: &mut Reader<'_, u32>,
    floats: &mut Reader<'_, f64>,
) -> Option<Vec<Route>> {
    if !words.holds(count, ROUTE_WORDS) || !floats.holds(count, ROUTE_FLOATS) {
        return None;
    }
    let mut routes = Vec::with_capacity(count);
    for _ in 0..count {
        let record = words.take(ROUTE_WORDS)?;
        let start = pose(&record[..=ZETA_COEFFICIENTS])?;
        let end = pose(&record[ZETA_COEFFICIENTS + 1..2 * (ZETA_COEFFICIENTS + 1)])?;
        let owner = record[2 * (ZETA_COEFFICIENTS + 1)];
        let segments = record[2 * (ZETA_COEFFICIENTS + 1) + 1] as usize;
        let record_floats = floats.take(ROUTE_FLOATS)?;
        let band = rail(record_floats)?;
        let frame = [record_floats[3], record_floats[4]];
        if !(frame[0].is_finite() && frame[1].is_finite()) {
            return None;
        }
        if !floats.holds(segments, SEGMENT_FLOATS) {
            return None;
        }
        let mut shapes = Vec::with_capacity(segments);
        for _ in 0..segments {
            let segment = floats.take(SEGMENT_FLOATS)?;
            shapes.push(if segment[0] == SEGMENT_ARC {
                Segment::Arc {
                    radius: segment[1],
                    sweep: segment[2],
                }
            } else {
                Segment::Straight { length: segment[1] }
            });
        }
        routes.push(Route {
            start,
            end,
            segments: shapes,
            rail: band,
            frame,
            owner,
        });
    }
    Some(routes)
}

fn boxes_of(count: usize, floats: &mut Reader<'_, f64>) -> Option<Vec<LocalBox>> {
    if !floats.holds(count, BOX_FLOATS) {
        return None;
    }
    let mut boxes = Vec::with_capacity(count);
    for _ in 0..count {
        let b = floats.take(BOX_FLOATS)?;
        boxes.push(LocalBox {
            min: [b[0], b[1], b[2]],
            max: [b[3], b[4], b[5]],
        });
    }
    Some(boxes)
}

fn local_box(b: &PartBox) -> LocalBox {
    LocalBox {
        min: [b[0], b[1], b[2]],
        max: [b[3], b[4], b[5]],
    }
}

fn with_columns(
    rigid: Rigid,
    words: &mut Reader<'_, u32>,
    floats: &mut Reader<'_, f64>,
) -> Option<Rigid> {
    let &[turn] = words.take(1)? else {
        return None;
    };
    if turn == WHOLE_PARTS {
        return Some(rigid);
    }
    let &[x, y, z, stud_reach_ldu] = floats.take(COLUMN_FRAME_FLOATS)? else {
        return None;
    };
    let frame = ColumnFrame {
        turn: u8::try_from(turn).ok().filter(|&turn| turn < 4)?,
        offset_ldu: [x, y, z],
        stud_reach_ldu,
    };
    let counts = words.take(rigid.parts().len())?;
    let mut columns = Vec::with_capacity(counts.len());
    for (whole, &count) in rigid.parts().iter().zip(counts) {
        let staged = words.take((count as usize).checked_mul(COLUMN_WORDS)?)?;
        let whole = [whole.min, whole.max].concat().try_into().ok()?;
        let (staged, _) = staged.as_chunks::<COLUMN_WORDS>();
        let own = staged.iter().map(|words| {
            let [x, z, x0, z0, x1, z1, bottom, top] = words.map(|word| word as i32);
            PartColumn {
                cell: [x, z],
                plan: [x0, z0, x1, z1],
                height: [bottom, top],
            }
        });
        columns.push(
            turned_columns(own, &whole, &frame)
                .iter()
                .map(local_box)
                .collect(),
        );
    }
    rigid.with_columns(columns).ok()
}

fn guide(kind: u32, bogie: u32, x: f64, z: f64) -> Guide {
    if kind == GUIDE_BOGIE {
        Guide::Bogie(bogie as usize)
    } else {
        Guide::Axle { x, z }
    }
}

enum Staged {
    Train(Train),
    Bad,
    Refused,
}

fn train_of(words: &mut Reader<'_, u32>, floats: &mut Reader<'_, f64>) -> Staged {
    let Some(header) = words.take(SECTION_WORDS) else {
        return Staged::Bad;
    };
    let [front_kind, front_bogie, rear_kind, rear_bogie, bogies, body_boxes, starts] =
        <[u32; SECTION_WORDS]>::try_from(header).unwrap_or([0; SECTION_WORDS]);
    let (Some(bogie_boxes), Some(guides)) =
        (words.take(bogies as usize), floats.take(GUIDE_FLOATS))
    else {
        return Staged::Bad;
    };
    let mut gear = Vec::with_capacity(bogies as usize);
    for _ in 0..bogies {
        let Some(b) = floats.take(BOGIE_FLOATS) else {
            return Staged::Bad;
        };
        gear.push(Bogie {
            lead: b[0],
            trail: b[1],
            axle_z: b[2],
            pivot: [b[3], b[4]],
            rigid: None,
        });
    }
    let Some(body) = boxes_of(body_boxes as usize, floats) else {
        return Staged::Bad;
    };
    for (bogie, &count) in gear.iter_mut().zip(bogie_boxes) {
        let Some(boxes) = boxes_of(count as usize, floats) else {
            return Staged::Bad;
        };
        if !boxes.is_empty() {
            match Rigid::new(boxes) {
                Ok(rigid) => bogie.rigid = Some(rigid),
                Err(_) => return Staged::Refused,
            }
        }
    }
    let Some(start_edges) = words.take(starts as usize) else {
        return Staged::Bad;
    };
    let Ok(body) = Rigid::new(body) else {
        return Staged::Refused;
    };
    let Some(body) = with_columns(body, words, floats) else {
        return Staged::Bad;
    };
    for bogie in &mut gear {
        if let Some(rigid) = bogie.rigid.take() {
            let Some(rigid) = with_columns(rigid, words, floats) else {
                return Staged::Bad;
            };
            bogie.rigid = Some(rigid);
        }
    }
    let section = Section::new(
        guide(front_kind, front_bogie, guides[0], guides[1]),
        guide(rear_kind, rear_bogie, guides[2], guides[3]),
        gear,
        body,
    );
    match section {
        Ok(section) => Staged::Train(Train {
            section,
            starts: start_edges.iter().map(|&edge| edge as usize).collect(),
        }),
        Err(_) => Staged::Refused,
    }
}

const RIDING_HEADER_WORDS: usize = 7;
const RIDING_FLOATS: usize = 9;
const EDGE_RAIL_FLOATS: usize = 5;
const PROFILE_FLOATS: usize = 4;
const MODEL_FLOATS: usize = 6;
const MATRIX_FLOATS: usize = 12;

struct RidingStaged {
    rails: Vec<u32>,
    edges: Vec<EdgeRail>,
    chosen: Vec<u32>,
    models: Vec<ModelFrame>,
    vehicles: Vec<AuthoredVehicle>,
    bands: Vec<Option<RailBandSpan>>,
}

const ROOT_MARK: &str = "r:";

fn unsigned_whole(digits: &str) -> bool {
    !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
}

fn canonical_integer(text: &str) -> bool {
    text != "-0" && unsigned_whole(text.strip_prefix('-').unwrap_or(text))
}

fn canonical_decimal(text: &str) -> bool {
    match text.split_once('.') {
        None => canonical_integer(text),
        Some((whole, fraction)) => {
            unsigned_whole(whole.strip_prefix('-').unwrap_or(whole))
                && !fraction.is_empty()
                && fraction.bytes().all(|byte| byte.is_ascii_digit())
                && !fraction.ends_with('0')
        }
    }
}

fn exact_token(token: &str) -> Option<ExactRational> {
    if let Some((numerator, denominator)) = token.split_once('/') {
        let positive = canonical_integer(denominator) && !denominator.starts_with(['-', '0']);
        if !canonical_integer(numerator) || !positive {
            return None;
        }
        let value = ExactRational::parse(numerator, denominator)?;
        let reduced = value.numerator().to_string() == numerator
            && value.denominator().to_string() == denominator;
        return reduced.then_some(value);
    }
    if !canonical_decimal(token) {
        return None;
    }
    let (sign, unsigned) = token
        .strip_prefix('-')
        .map_or(("", token), |rest| ("-", rest));
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let denominator = format!("1{}", "0".repeat(fraction.len()));
    ExactRational::parse(&format!("{sign}{whole}{fraction}"), &denominator)
}

fn step_token(token: &str) -> Option<BandStep> {
    match token.strip_prefix(ROOT_MARK) {
        Some(square) => {
            let square = exact_token(square)?;
            (square.sign() != std::cmp::Ordering::Less).then(|| BandStep::root(square))
        }
        None => exact_token(token).map(BandStep::exact),
    }
}

fn whole_token<T: std::str::FromStr>(token: &str) -> Option<T> {
    canonical_integer(token)
        .then(|| token.parse::<T>().ok())
        .flatten()
}

fn row_of<'a>(tokens: &mut impl Iterator<Item = &'a str>) -> Option<RollingRow> {
    let axis = whole_token::<u32>(tokens.next()?)?;
    let at = [
        f64::from(whole_token::<i32>(tokens.next()?)?),
        f64::from(whole_token::<i32>(tokens.next()?)?),
    ];
    let from = exact_token(tokens.next()?)?;
    let to = exact_token(tokens.next()?)?;
    let radii = [step_token(tokens.next()?)?, step_token(tokens.next()?)?];
    Some(RollingRow {
        axis,
        at,
        from,
        to,
        radii,
    })
}

fn wheels_of(
    vehicles: &mut [AuthoredVehicle],
    words: &mut Reader<'_, u32>,
    floats: &mut Reader<'_, f64>,
    text: &str,
) -> Option<Vec<Option<RailBandSpan>>> {
    let mut tokens = text.split_ascii_whitespace();
    let rails = *words.take(1)?.first()? as usize;
    let mut bands = Vec::with_capacity(rails.min(words.items.len()));
    for _ in 0..rails {
        let known = *words.take(1)?.first()? == 1;
        bands.push(if known {
            let inner = exact_token(tokens.next()?)?;
            let outer = exact_token(tokens.next()?)?;
            Some(RailBandSpan { inner, outer })
        } else {
            None
        });
    }
    for vehicle in vehicles.iter_mut() {
        let sources = *words.take(1)?.first()? as usize;
        for _ in 0..sources {
            let present = *words.take(1)?.first()? == 1;
            if !present {
                vehicle.wheel_sources.push(None);
                continue;
            }
            let rows = *words.take(1)?.first()? as usize;
            let profiles = *words.take(1)?.first()? as usize;
            let instance: Matrix = floats.take(MATRIX_FLOATS)?.try_into().ok()?;
            let staged_profiles = floats.take(profiles.checked_mul(PROFILE_FLOATS)?)?;
            if instance
                .iter()
                .chain(staged_profiles)
                .any(|value| !value.is_finite())
            {
                return None;
            }
            let rows = (0..rows)
                .map(|_| row_of(&mut tokens))
                .collect::<Option<Vec<RollingRow>>>()?;
            vehicle.wheel_sources.push(Some(WheelSource {
                instance,
                rows,
                profiles: staged_profiles
                    .as_chunks::<PROFILE_FLOATS>()
                    .0
                    .iter()
                    .map(|p| WheelProfile {
                        axis: p[0] as u32,
                        at: [p[1], p[2]],
                        centre_halves: p[3],
                    })
                    .collect(),
            }));
        }
    }
    tokens.next().is_none().then_some(bands)
}

fn triple(values: &[f64]) -> [f64; 3] {
    [values[0], values[1], values[2]]
}

fn coupler_of(
    shapes: &Shapes,
    count: usize,
    words: &mut Reader<'_, u32>,
    floats: &mut Reader<'_, f64>,
) -> Option<Coupler> {
    let staged = words.take(count.checked_mul(FACE_WORDS)?)?;
    let faces = shapes
        .faces(staged, count)
        .ok()?
        .into_iter()
        .map(|face| {
            let (x, y, z) = face.axis.unit();
            CouplerFace {
                gender: match face.gender {
                    brick_layout::Gender::Male => Gender::Male,
                    brick_layout::Gender::Female => Gender::Female,
                },
                axis: [f64::from(x), f64::from(y), f64::from(z)],
                origin: face.origin,
                shape: face.shape,
            }
        })
        .collect();
    let instance: Matrix = floats.take(MATRIX_FLOATS)?.try_into().ok()?;
    instance
        .iter()
        .all(|value| value.is_finite())
        .then_some(Coupler { instance, faces })
}

fn riding_of(
    edges: usize,
    vehicles: usize,
    shapes: &Shapes,
    words: &[u32],
    floats: &[f64],
    text: &str,
) -> Option<RidingStaged> {
    let mut words = Reader::new(words);
    let mut floats = Reader::new(floats);
    let rails = words.take(edges)?.to_vec();
    let chosen = words.take(edges)?.to_vec();
    let identified = words.take(edges)?.to_vec();
    let staged_edges = floats
        .take(edges.checked_mul(EDGE_RAIL_FLOATS)?)?
        .as_chunks::<EDGE_RAIL_FLOATS>()
        .0
        .iter()
        .zip(identified)
        .map(|(values, identified)| EdgeRail {
            identified: identified == 1,
            ldraw_top: values[0],
            underside: values[1],
            start_plates: values[2],
            end_plates: values[3],
            rise: values[4],
        })
        .collect::<Vec<_>>();
    if staged_edges.iter().any(|edge| {
        ![
            edge.ldraw_top,
            edge.underside,
            edge.start_plates,
            edge.end_plates,
            edge.rise,
        ]
        .iter()
        .all(|value| value.is_finite())
    }) {
        return None;
    }
    let model_count = *words.take(1)?.first()? as usize;
    let mut models = Vec::with_capacity(model_count.min(words.items.len()));
    for _ in 0..model_count {
        let rot = *words.take(1)?.first()?;
        let frame = floats.take(MODEL_FLOATS)?;
        if rot > 3 || frame.iter().any(|value| !value.is_finite()) {
            return None;
        }
        models.push(ModelFrame {
            x: frame[0],
            z: frame[1],
            y_plates: frame[2],
            rot,
            shift: [frame[3], frame[4], frame[5]],
        });
    }
    let mut authored = Vec::with_capacity(vehicles.min(words.items.len()));
    for _ in 0..vehicles {
        let header = words.take(RIDING_HEADER_WORDS)?;
        let model = header[0] as usize;
        let (axles, contacts) = (header[1] as usize, header[2] as usize);
        let (front_faces, rear_faces) = (header[3] as usize, header[4] as usize);
        let has_front_joint = header[5] == 1;
        let has_rear_joint = header[6] == 1;
        if model >= models.len() {
            return None;
        }
        let contact_rails = words.take(contacts)?.to_vec();
        let head = floats.take(RIDING_FLOATS)?.to_vec();
        let axle_points = floats
            .take(axles.checked_mul(3)?)?
            .as_chunks::<3>()
            .0
            .to_vec();
        let tops = floats.take(contacts)?.to_vec();
        let spreads = floats.take(contacts)?.to_vec();
        let joint_points = floats.take(6)?.to_vec();
        let front_joint = has_front_joint.then(|| triple(&joint_points[0..3]));
        let rear_joint = has_rear_joint.then(|| triple(&joint_points[3..6]));
        if head
            .iter()
            .chain(axle_points.iter().flatten())
            .chain(tops.iter())
            .chain(spreads.iter())
            .chain(joint_points.iter())
            .any(|value| !value.is_finite())
        {
            return None;
        }
        let front_coupler = coupler_of(shapes, front_faces, &mut words, &mut floats)?;
        let rear_coupler = coupler_of(shapes, rear_faces, &mut words, &mut floats)?;
        authored.push(AuthoredVehicle {
            model,
            origin: [head[0], head[1]],
            yaw: head[2],
            front: triple(&head[3..6]),
            rear: triple(&head[6..9]),
            axles: axle_points,
            front_coupler,
            rear_coupler,
            contacts: contact_rails
                .into_iter()
                .zip(tops)
                .zip(spreads)
                .map(|((rail, top), spread)| Contact {
                    rail,
                    top,
                    spread,
                    axles: Vec::new(),
                })
                .collect(),
            front_joint,
            rear_joint,
            wheels: Vec::new(),
            wheel_sources: Vec::new(),
        });
    }
    let bands = wheels_of(&mut authored, &mut words, &mut floats, text)?;
    Some(RidingStaged {
        rails,
        edges: staged_edges,
        chosen,
        models,
        vehicles: authored,
        bands,
    })
}

impl State {
    pub fn guideway_new(&mut self, routes: usize, successors: usize) -> i32 {
        let mut words = Reader::new(&self.words);
        let mut floats = Reader::new(&self.floats);
        let Some(parsed) = routes_of(routes, &mut words, &mut floats) else {
            return BAD_ENVELOPE_STAGING;
        };
        let Some(start) = words.take(2 * routes + 1) else {
            return BAD_ENVELOPE_STAGING;
        };
        let start = start.to_vec();
        let Some(list) = words.take(successors) else {
            return BAD_ENVELOPE_STAGING;
        };
        let track = LaidTrack::new(&parsed, start, list.to_vec());
        slot(&mut self.envelopes.guideways, track)
    }

    pub fn guideway_refused(&mut self, handle: u32) -> i32 {
        let Some(track) = self
            .envelopes
            .guideways
            .get(handle as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_GUIDEWAY;
        };
        self.out.clear();
        self.out
            .extend(track.refused().iter().map(|&(route, _)| route));
        track.refused().len() as i32
    }

    pub fn guideway_drop(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.guideways.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn envelope_new(&mut self, guideway: u32, trains: usize) -> i32 {
        let Some(track) = self
            .envelopes
            .guideways
            .get(guideway as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_GUIDEWAY;
        };
        let mut words = Reader::new(&self.words);
        let mut floats = Reader::new(&self.floats);
        if !words.holds(trains, SECTION_WORDS) {
            return BAD_ENVELOPE_STAGING;
        }
        let mut parsed = Vec::with_capacity(trains);
        let edges = track.edges().len();
        for _ in 0..trains {
            match train_of(&mut words, &mut floats) {
                Staged::Train(train) => {
                    if train.starts.iter().any(|&edge| edge >= edges) {
                        return BAD_ENVELOPE_STAGING;
                    }
                    parsed.push(train);
                }
                Staged::Bad => return BAD_ENVELOPE_STAGING,
                Staged::Refused => return BAD_SECTION,
            }
        }
        let envelope = Envelope::new(track, parsed);
        let handle = slot(&mut self.envelopes.envelopes, envelope);
        self.forget_outline(handle as u32);
        handle
    }

    pub fn envelope_follow(&mut self, handle: u32, before: u32, jobs: usize) -> i32 {
        let Some(jobs) = self.words.get(..jobs).map(<[u32]>::to_vec) else {
            return BAD_ENVELOPE_STAGING;
        };
        let envelopes = &mut self.envelopes.envelopes;
        if handle == before || !matches!(envelopes.get(handle as usize), Some(Some(_))) {
            return UNKNOWN_ENVELOPE;
        }
        let Some(earlier) = envelopes.get_mut(before as usize).and_then(Option::take) else {
            return UNKNOWN_ENVELOPE;
        };
        let outlines = &mut self.envelopes.outlines;
        let drawn = outlines.get_mut(before as usize).and_then(Option::take);
        if let Some(envelope) = envelopes.get_mut(handle as usize).and_then(Option::as_mut) {
            if let Some(outline) = envelope.take_over(earlier, jobs, drawn) {
                if outlines.len() <= handle as usize {
                    outlines.resize_with(handle as usize + 1, || None);
                }
                outlines[handle as usize] = Some(outline);
            }
        }
        self.forget_outline(before);
        0
    }

    pub fn envelope_settle(&mut self, handle: u32, units: u32) -> i32 {
        let Some(envelope) = self
            .envelopes
            .envelopes
            .get_mut(handle as usize)
            .and_then(Option::as_mut)
        else {
            return UNKNOWN_ENVELOPE;
        };
        let Some(standing) = envelope.settle(units as usize) else {
            return WORK_PENDING;
        };
        self.out.clear();
        self.out.extend_from_slice(&standing);
        standing.len() as i32
    }

    pub fn envelope_drop(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.envelopes.get_mut(handle as usize) {
            *entry = None;
        }
        self.forget_outline(handle);
    }

    fn forget_outline(&mut self, handle: u32) {
        if let Some(entry) = self.envelopes.outlines.get_mut(handle as usize) {
            *entry = None;
        }
        if let Some(entry) = self.envelopes.checks.get_mut(handle as usize) {
            *entry = None;
        }
        if let Some(entry) = self.envelopes.passing.get_mut(handle as usize) {
            *entry = None;
        }
    }

    pub fn envelope_size(&self, handle: u32) -> i32 {
        self.envelopes
            .envelopes
            .get(handle as usize)
            .and_then(Option::as_ref)
            .map_or(UNKNOWN_ENVELOPE, |envelope| {
                i32::try_from(envelope.len()).unwrap_or(i32::MAX)
            })
    }

    pub fn envelope_check(
        &mut self,
        handle: u32,
        boxes: usize,
        models: usize,
        world: u32,
        budget: u32,
        units: u32,
    ) -> i32 {
        let mut floats = Reader::new(&self.floats);
        let mut words = Reader::new(&self.words);
        if !floats.holds(boxes, BOX_FLOATS) || !words.holds(models, MODEL_WORDS) {
            return BAD_ENVELOPE_STAGING;
        }
        let (Some(staged), Some(&[stud_reach_ldu]), Some(&[job]), Some(instances), Some(records)) = (
            floats.take(boxes * BOX_FLOATS),
            floats.take(1),
            words.take(1),
            words.take(boxes),
            words.take(models * MODEL_WORDS),
        ) else {
            return BAD_ENVELOPE_STAGING;
        };
        let staged = staged.as_chunks::<BOX_FLOATS>().0;
        let obstacles: Vec<WorldBox> = staged.iter().map(world_box).collect();
        let mut owned = instances
            .iter()
            .map(|&instance| instance as i32)
            .zip(staged.iter().copied());
        let mut parts = Obstacles {
            world,
            models: Vec::with_capacity(models),
            stud_reach_ldu,
        };
        for &[count, key_low, key_high, x, z, y_plates, rot] in records.as_chunks::<MODEL_WORDS>().0
        {
            let Some(held) = held_at(key_low, key_high, x as i32, z as i32, y_plates as i32, rot)
            else {
                return BAD_POSE;
            };
            let count = count as usize;
            if count > owned.len() {
                return BAD_ENVELOPE_STAGING;
            }
            parts.models.push(ModelParts {
                held,
                boxes: owned.by_ref().take(count).collect(),
            });
        }
        if owned.len() > 0 {
            return BAD_ENVELOPE_STAGING;
        }
        let Envelopes {
            envelopes, checks, ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_ENVELOPE;
        };
        if checks.len() <= handle as usize {
            checks.resize_with(handle as usize + 1, || None);
        }
        checks[handle as usize] = Some(ModelCheck {
            check: if job == FORGOTTEN_CHECK {
                envelope.begin_check(&obstacles, budget)
            } else {
                envelope.begin_check(&obstacles, budget).remembered_as(job)
            },
            budget,
            parts: Some(parts),
        });
        self.envelope_resume(handle, units)
    }

    pub fn envelope_resume(&mut self, handle: u32, units: u32) -> i32 {
        let Envelopes {
            envelopes,
            checks,
            out_floats,
            ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get_mut(handle as usize).and_then(Option::as_mut) else {
            return UNKNOWN_ENVELOPE;
        };
        let Some(entry) = checks.get_mut(handle as usize) else {
            return NO_CHECK;
        };
        let Some(running) = entry.as_mut() else {
            return NO_CHECK;
        };
        let Progress::Done(verdict) =
            envelope.advance_check(&mut running.check, units.max(1) as usize)
        else {
            return WORK_PENDING;
        };
        if !matches!(verdict, Verdict::Clear) {
            let parts = running.parts.take();
            if let Some(columns) = parts.and_then(|parts| parts.columns(&mut self.volumes)) {
                running.check = envelope.refine_check(&running.check, &columns, running.budget);
                return WORK_PENDING;
            }
        }
        *entry = None;
        self.out.clear();
        out_floats.clear();
        match verdict {
            Verdict::Clear => ENVELOPE_CLEAR,
            Verdict::Unsure => ENVELOPE_UNSURE,
            Verdict::Conflict(witness) => {
                let run = &envelope.runs()[witness.run as usize];
                let [x, z] = run.window.path.fast_point(witness.s);
                let reached_by = envelope.reached_by(&witness);
                self.out
                    .extend_from_slice(&[witness.edge, witness.run, reached_by.len() as u32]);
                self.out.extend_from_slice(reached_by);
                out_floats.extend_from_slice(&[witness.s, x, z]);
                ENVELOPE_CONFLICT
            }
        }
    }

    pub fn envelope_outline(&mut self, handle: u32, step: f64, pairs: u32) -> i32 {
        let Envelopes {
            envelopes,
            outlines,
            out_floats,
            out_routes,
            ..
        } = &mut self.envelopes;
        let Some(envelope) = envelopes.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_ENVELOPE;
        };
        if !(step.is_finite() && step > 0.0) {
            return BAD_ENVELOPE_STAGING;
        }
        if outlines.len() <= handle as usize {
            outlines.resize_with(handle as usize + 1, || None);
        }
        let entry = &mut outlines[handle as usize];
        if entry.as_ref().is_none_or(|outline| outline.step() != step) {
            *entry = Some(Outline::new(step, step * EDGE_BIN_STEPS));
        }
        let Some(outline) = entry.as_mut() else {
            return UNKNOWN_ENVELOPE;
        };
        if !envelope.advance_outline(outline, pairs.max(1) as usize) {
            return WORK_PENDING;
        }
        out_floats.clear();
        out_routes.clear();
        envelope.outline_segments(outline, out_floats, out_routes);
        (out_floats.len() / SEGMENT_OUT_FLOATS) as i32
    }

    pub fn guideway_riding(&mut self, handle: u32, vehicles: usize, text: usize) -> i32 {
        let Some(track) = self
            .envelopes
            .guideways
            .get(handle as usize)
            .and_then(Option::as_ref)
        else {
            return UNKNOWN_GUIDEWAY;
        };
        let Some(staged) = self.staged_text(text).and_then(|text| {
            riding_of(
                track.edges().len(),
                vehicles,
                &self.shapes,
                &self.words,
                &self.floats,
                text,
            )
        }) else {
            return BAD_ENVELOPE_STAGING;
        };
        let report = riding_trains(
            track,
            &staged.rails,
            &staged.edges,
            &staged.chosen,
            &staged.models,
            &staged.vehicles,
            &staged.bands,
        );
        let trains = report.trains;
        let out = &mut self.out;
        let out_floats = &mut self.envelopes.out_floats;
        out.clear();
        out_floats.clear();
        for train in &trains {
            out.extend_from_slice(&[
                train.head.edge as u32,
                train.links.len() as u32,
                train.legs.len() as u32,
            ]);
            for link in &train.links {
                out.extend_from_slice(&[link.vehicle as u32, u32::from(link.reversed)]);
            }
            for leg in &train.legs {
                out.extend_from_slice(leg);
            }
            out_floats.push(train.head.offset);
        }
        out.push(report.off_rails.len() as u32);
        out.extend(report.off_rails.iter().map(|&vehicle| vehicle as u32));
        out.push(report.unidentified.len() as u32);
        out.extend(report.unidentified.iter().map(|&vehicle| vehicle as u32));
        i32::try_from(trains.len()).unwrap_or(BAD_ENVELOPE_STAGING)
    }

    pub fn envelope_passing(&mut self, handle: u32, guideway: u32, budget: u32, units: u32) -> i32 {
        let Envelopes {
            guideways,
            envelopes,
            passing,
            out_floats,
            ..
        } = &mut self.envelopes;
        let Some(track) = guideways.get(guideway as usize).and_then(Option::as_ref) else {
            return UNKNOWN_GUIDEWAY;
        };
        let Some(envelope) = envelopes.get(handle as usize).and_then(Option::as_ref) else {
            return UNKNOWN_ENVELOPE;
        };
        if passing.len() <= handle as usize {
            passing.resize_with(handle as usize + 1, || None);
        }
        let entry = &mut passing[handle as usize];
        let job = entry.get_or_insert_with(|| envelope.begin_passing(track, budget));
        if !envelope.advance_passing(track, job, units.max(1) as usize) {
            return WORK_PENDING;
        }
        out_floats.clear();
        for group in job.groups(track) {
            let origins = envelope.origins(&group.sections);
            out_floats.extend_from_slice(&[
                group.owners.len() as f64,
                origins.len() as f64,
                group.distance,
                if group.proved { 1.0 } else { 0.0 },
            ]);
            out_floats.extend(group.owners.iter().map(|&owner| f64::from(owner)));
            out_floats.extend(origins.iter().map(|&origin| f64::from(origin)));
        }
        *entry = None;
        i32::try_from(out_floats.len()).unwrap_or(BAD_ENVELOPE_STAGING)
    }

    pub fn out_floats(&mut self) -> usize {
        self.envelopes.out_floats.as_mut_ptr() as usize
    }

    pub fn out_routes(&mut self) -> usize {
        self.envelopes.out_routes.as_mut_ptr() as usize
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_new(routes: usize, successors: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_new(routes, successors))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_refused(handle: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_refused(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_riding(handle: u32, vehicles: usize, text: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.guideway_riding(handle, vehicles, text))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_guideway_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.guideway_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_new(guideway: u32, trains: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_new(guideway, trains))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_follow(handle: u32, before: u32, jobs: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_follow(handle, before, jobs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_settle(handle: u32, units: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_settle(handle, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_size(handle: u32) -> i32 {
    STATE.with_borrow(|state| state.envelope_size(handle))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_check(
    handle: u32,
    boxes: usize,
    models: usize,
    world: u32,
    budget: u32,
    units: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_check(handle, boxes, models, world, budget, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_resume(handle: u32, units: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_resume(handle, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_outline(handle: u32, step: f64, pairs: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_outline(handle, step, pairs))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_outline_routes() -> usize {
    STATE.with_borrow_mut(|state| state.out_routes())
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_passing(
    handle: u32,
    guideway: u32,
    budget: u32,
    units: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.envelope_passing(handle, guideway, budget, units))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_envelope_drop(handle: u32) {
    STATE.with_borrow_mut(|state| state.envelope_drop(handle));
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_out_floats() -> usize {
    STATE.with_borrow_mut(State::out_floats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_tokens_read_whole_rational_decimal_and_root_values_without_rounding() {
        let rational = |n: i64, d: i64| ExactRational::ratio(n, d).expect("a positive denominator");
        assert_eq!(exact_token("-12"), Some(rational(-12, 1)));
        assert_eq!(exact_token("7/3"), Some(rational(7, 3)));
        assert_eq!(exact_token("3.125"), Some(rational(25, 8)));
        assert_eq!(exact_token("-0.1"), Some(rational(-1, 10)));
        assert_eq!(step_token("r:2"), Some(BandStep::root(rational(2, 1))));
        assert_eq!(step_token("r:9/4"), Some(BandStep::exact(rational(3, 2))));
        assert_eq!(step_token("r:-2"), None);
        assert_eq!(exact_token("1e3"), None);
        assert_eq!(exact_token("."), None);
        assert_eq!(exact_token("1."), None);
        assert_eq!(exact_token("1/-2"), None);
        assert_eq!(exact_token("007"), None);
        assert_eq!(exact_token("-0"), None);
        assert_eq!(exact_token("2/4"), None);
        assert_eq!(exact_token("1.50"), None);
        assert_eq!(exact_token("0"), Some(rational(0, 1)));
        assert_eq!(exact_token("0.5"), Some(rational(1, 2)));
        assert_eq!(exact_token("-0.5"), Some(rational(-1, 2)));
        assert_eq!(whole_token::<i32>("+5"), None);
        assert_eq!(whole_token::<i32>("05"), None);
        assert_eq!(whole_token::<u32>("-1"), None);
        assert_eq!(whole_token::<i32>("-5"), Some(-5));
    }
}
