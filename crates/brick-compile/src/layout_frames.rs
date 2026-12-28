use std::cell::OnceCell;
use std::collections::HashMap;

use brick_ldraw::model::{bake_model, bake_model_with, declared_as_model, BakeOptions, BakedModel};
use brick_math::identify::{sixteenth, IDENTIFY_ACCEPTED_LDU, IDENTIFY_REPRESENTATION_GUARD_LDU};
use brick_math::units::{PLATE_LDU, STUD_LDU};
use serde::{Deserialize, Serialize};

const FRAME_META: &str = "0 !BRR FRAME ORIGIN";
const IDENTITY_ROTATION: &str = "1 0 0 0 1 0 0 0 1";
const INHERITED_COLOUR: u32 = 16;
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;
const INT32_MIN: f64 = i32::MIN as f64;
const INT32_MAX: f64 = i32::MAX as f64;
const INT16_MIN: f64 = i16::MIN as f64;
const INT16_MAX: f64 = i16::MAX as f64;

type Vec3 = [f64; 3];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Frame {
    pub parts: u32,
    pub shift: Vec3,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Framed {
    pub frame: Frame,
    pub offset: Vec3,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Piece {
    pub name: String,
    pub text: String,
    pub moved: Vec3,
    pub plain: Option<Frame>,
    pub plain_off_lattice: bool,
    pub framed: Option<Framed>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Member {
    Plain {
        pose: [i32; 3],
        off_grid: [f64; 2],
    },
    Frame {
        offset: Vec3,
        text: String,
        pose: Option<[i32; 3]>,
        off_grid: [f64; 2],
    },
    Out,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub anchor: Option<usize>,
    pub members: Vec<Member>,
    pub origin_frames: Vec<Option<OriginFrame>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OriginFrame {
    pub offset: Vec3,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wrapper: bool,
}

const WRAPPER_PREFIX: &str = "brr-frame-";
const WRAPPER_OFFSET_SUFFIX: &str = " LDU from its own origin";

fn wrapper_file(line: &str) -> bool {
    let Some(name) = file_name(line) else {
        return false;
    };
    let Some(rest) = name
        .strip_prefix(WRAPPER_PREFIX)
        .and_then(|rest| rest.strip_suffix(".ldr"))
    else {
        return false;
    };
    let Some((tag, counts)) = rest.split_once('-') else {
        return false;
    };
    !tag.is_empty()
        && tag
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && !counts.is_empty()
        && !counts.contains(char::is_whitespace)
}

fn wrapper_offset_line(line: &str) -> bool {
    let Some(comment) = line.trim().strip_prefix('0') else {
        return false;
    };
    if !comment.starts_with([' ', '\t']) {
        return false;
    }
    let Some(described) = comment.trim_start().strip_suffix(WRAPPER_OFFSET_SUFFIX) else {
        return false;
    };
    let Some((name, offset)) = described.rsplit_once(", ") else {
        return false;
    };
    let axes: Vec<&str> = offset.split(' ').collect();
    !name.is_empty()
        && axes.len() == 3
        && axes
            .iter()
            .all(|axis| axis.parse::<f64>().is_ok_and(f64::is_finite))
}

pub fn generated_wrapper(text: &str) -> bool {
    let mut head = text.lines();
    let (Some(file), Some(offset), Some(_), Some(meta)) =
        (head.next(), head.next(), head.next(), head.next())
    else {
        return false;
    };
    wrapper_file(file) && meta.trim() == FRAME_META && wrapper_offset_line(offset)
}

pub fn origin_frame_record(text: &str, model: &BakedModel) -> Option<OriginFrame> {
    model.origin_frame.map(|offset| OriginFrame {
        offset,
        wrapper: generated_wrapper(text),
    })
}

fn steps() -> Vec3 {
    [1.0, f64::from(PLATE_LDU), 1.0]
}

fn whole_steps(value: f64, step: f64, within: f64) -> Option<f64> {
    let count = (value / step).round();
    ((value - count * step).abs() <= within).then_some(count)
}

fn storable(delta: Vec3) -> Option<[i32; 3]> {
    let [sx, sy, sz] = steps();
    let x = whole_steps(delta[X], sx, IDENTIFY_REPRESENTATION_GUARD_LDU)?;
    let y = whole_steps(delta[Y], sy, IDENTIFY_ACCEPTED_LDU)?;
    let z = whole_steps(delta[Z], sz, IDENTIFY_REPRESENTATION_GUARD_LDU)?;
    let inside = (INT32_MIN..=INT32_MAX).contains(&x)
        && (INT16_MIN..=INT16_MAX).contains(&y)
        && (INT32_MIN..=INT32_MAX).contains(&z);
    inside.then_some([x as i32, y as i32, z as i32])
}

fn difference(a: Vec3, b: Vec3) -> Vec3 {
    [a[X] - b[X], a[Y] - b[Y], a[Z] - b[Z]]
}

fn sum(a: Vec3, b: Vec3) -> Vec3 {
    [a[X] + b[X], a[Y] + b[Y], a[Z] + b[Z]]
}

fn remainder(delta: Vec3) -> Vec3 {
    let step = steps();
    std::array::from_fn(|axis| {
        let s = step[axis];
        let left = delta[axis] - (delta[axis] / s).round() * s;
        let identified = sixteenth(left).unwrap_or(left);
        if identified.abs() <= IDENTIFY_REPRESENTATION_GUARD_LDU {
            0.0
        } else {
            identified
        }
    })
}

fn same_offset(a: Vec3, b: Vec3) -> bool {
    a.iter()
        .zip(b)
        .all(|(left, right)| (left - right).abs() <= IDENTIFY_REPRESENTATION_GUARD_LDU)
}

fn off_grid(moved: Vec3) -> [f64; 2] {
    let stud = f64::from(STUD_LDU);
    [X, Z].map(|axis| {
        let phase = moved[axis].rem_euclid(stud);
        let off = phase.min(stud - phase);
        if off <= IDENTIFY_REPRESENTATION_GUARD_LDU {
            0.0
        } else {
            sixteenth(off).unwrap_or(off)
        }
    })
}

fn signed_phase(moved: Vec3) -> [f64; 2] {
    let stud = f64::from(STUD_LDU);
    [X, Z].map(|axis| {
        let phase = moved[axis].rem_euclid(stud);
        let signed = if phase > stud / 2.0 {
            phase - stud
        } else {
            phase
        };
        if signed.abs() <= IDENTIFY_REPRESENTATION_GUARD_LDU {
            0.0
        } else {
            sixteenth(signed).unwrap_or(signed)
        }
    })
}

fn identified_model(text: &str) -> Option<BakedModel> {
    bake_model_with(
        text,
        BakeOptions {
            omr_authoring_identification: true,
            ..BakeOptions::default()
        },
    )
    .ok()
}

struct Content {
    framed_by_origin: bool,
    plan: Vec<[f64; 2]>,
}

struct Read<'a> {
    text: &'a str,
    origin_frame: Option<OriginFrame>,
    draws: bool,
    content: OnceCell<Option<Content>>,
}

impl<'a> Read<'a> {
    fn of(text: &'a str) -> Self {
        let model = bake_model(text).ok();
        Read {
            text,
            origin_frame: model
                .as_ref()
                .and_then(|model| origin_frame_record(text, model)),
            draws: model.is_some_and(|model| !model.instances.is_empty()),
            content: OnceCell::new(),
        }
    }

    fn content(&self) -> Option<&Content> {
        self.content
            .get_or_init(|| {
                identified_model(self.text).map(|model| Content {
                    framed_by_origin: model.framed_by_origin,
                    plan: model
                        .instances
                        .iter()
                        .map(|instance| [instance.matrix.m[3], instance.matrix.m[11]])
                        .collect(),
                })
            })
            .as_ref()
    }
}

fn content_off_grid(content: &Content, placed: Vec3, shift: Vec3) -> [f64; 2] {
    let mut phases: Vec<[f64; 2]> = Vec::new();
    let mut signed: Vec<[f64; 2]> = Vec::new();
    let mut counts: Vec<usize> = Vec::new();
    for [x, z] in &content.plan {
        let local = [shift[X] + x, 0.0, shift[Z] + z];
        let phase = off_grid(sum(placed, local));
        match phases.iter().position(|known| {
            known
                .iter()
                .zip(phase)
                .all(|(a, b)| (a - b).abs() <= IDENTIFY_ACCEPTED_LDU)
        }) {
            Some(index) => counts[index] += 1,
            None => {
                phases.push(phase);
                signed.push(signed_phase(local));
                counts.push(1);
            }
        }
    }
    let most = counts
        .iter()
        .enumerate()
        .max_by_key(|&(index, &count)| (count, std::cmp::Reverse(index)))
        .map(|(index, _)| index);
    most.map_or([0.0; 2], |index| signed[index])
}

fn frameable(piece: &Piece, read: &Read) -> bool {
    piece.plain.is_some() || (piece.plain_off_lattice && read.draws)
}

fn file_name(line: &str) -> Option<&str> {
    let mut tokens = line.split_whitespace();
    (tokens.next() == Some("0") && tokens.next()?.eq_ignore_ascii_case("FILE")).then(|| {
        let rest = line.trim_start();
        let after_zero = rest[1..].trim_start();
        after_zero[4..].trim()
    })
}

fn draws(line: &str) -> bool {
    matches!(line.split_whitespace().next(), Some("1" | "2" | "3" | "4"))
}

fn preamble_draws(text: &str) -> bool {
    text.lines()
        .take_while(|line| file_name(line).is_none())
        .any(draws)
}

fn digest(text: &str) -> u64 {
    text.bytes().fold(FNV_OFFSET, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME)
    })
}

fn printed(value: f64) -> String {
    format!("{}", value + 0.0)
}

fn sixteenth_count(value: f64) -> String {
    let sixteenths = value * 16.0;
    if sixteenths == sixteenths.round() {
        printed(sixteenths)
    } else {
        printed(value).replace(['-', '.'], "_")
    }
}

pub fn origin_frame(name: &str, text: &str, offset: Vec3) -> String {
    let tag = format!("{:016x}", digest(text));
    let counts = offset.map(sixteenth_count);
    let wrapper = format!("brr-frame-{tag}-{}.ldr", counts.join("_").replace('-', "m"));
    let shown = offset.map(printed).join(" ");
    let [x, y, z] = offset;
    let placement = [printed(x), printed(-y), printed(-z)].join(" ");
    let body = text.strip_suffix('\n').unwrap_or(text);
    let first_file = body.lines().find_map(file_name);
    let wrapped_file = first_file.filter(|_| !preamble_draws(body));
    let inner = wrapped_file.map_or_else(|| format!("brr-frame-{tag}.ldr"), str::to_owned);
    let mut lines = vec![
        format!("0 FILE {wrapper}"),
        format!("0 {name}, {shown} LDU from its own origin"),
        format!("0 Name: {wrapper}"),
        FRAME_META.to_owned(),
        format!("1 {INHERITED_COLOUR} {placement} {IDENTITY_ROTATION} {inner}"),
    ];
    if let Some(author) = author_line(text) {
        lines.push(author.trim().to_owned());
    }
    if wrapped_file.is_none() {
        lines.push(format!("0 FILE {inner}"));
    }
    lines.push(declared_as_model(body, &inner).into_owned());
    lines.push(String::new());
    lines.join("\n")
}

fn author_line(text: &str) -> Option<&str> {
    text.lines()
        .find(|line| line.trim_start().starts_with("0 Author:"))
}

fn as_authored(piece: &Piece, shift: Vec3) -> Vec3 {
    difference(shift, piece.moved)
}

struct Anchor {
    index: usize,
    shift: Vec3,
    framed: bool,
}

fn anchor_of(pieces: &[Piece], reads: &[&Read]) -> Option<Anchor> {
    let mut best: Option<(Anchor, u32)> = None;
    for (index, (piece, read)) in pieces.iter().zip(reads).enumerate() {
        let candidate = match (&piece.plain, &piece.framed) {
            (Some(plain), _) => Some((
                Anchor {
                    index,
                    shift: as_authored(piece, plain.shift),
                    framed: false,
                },
                plain.parts,
            )),
            (None, Some(framed)) if frameable(piece, read) => Some((
                Anchor {
                    index,
                    shift: as_authored(piece, sum(framed.frame.shift, framed.offset)),
                    framed: true,
                },
                framed.frame.parts,
            )),
            _ => None,
        };
        if let Some((anchor, parts)) = candidate {
            if best.as_ref().is_none_or(|(_, most)| parts > *most) {
                best = Some((anchor, parts));
            }
        }
    }
    best.map(|(anchor, _)| anchor)
}

fn plain_member(read: &Read, plain: &Frame, pose: [i32; 3]) -> Member {
    let placed = [f64::from(pose[X]), 0.0, f64::from(pose[Z])];
    let off_grid = match read.content() {
        Some(content) if content.framed_by_origin => content_off_grid(content, placed, plain.shift),
        _ => [0.0; 2],
    };
    Member::Plain { pose, off_grid }
}

fn frame_member(piece: &Piece, read: &Read, offset: Vec3, anchor: Vec3) -> Member {
    let text = origin_frame(&piece.name, &piece.text, offset);
    let measured = piece
        .framed
        .as_ref()
        .filter(|framed| same_offset(framed.offset, offset));
    let Some(framed) = measured else {
        return Member::Frame {
            offset,
            text,
            pose: None,
            off_grid: [0.0; 2],
        };
    };
    let shift = sum(framed.frame.shift, framed.offset);
    let delta = difference(anchor, as_authored(piece, shift));
    match storable(delta) {
        Some(pose) => Member::Frame {
            offset,
            text,
            pose: Some(pose),
            off_grid: read
                .content()
                .map_or([0.0; 2], |content| content_off_grid(content, delta, shift)),
        },
        None => Member::Out,
    }
}

fn wanted_offset(piece: &Piece, anchor: Vec3) -> Vec3 {
    match &piece.framed {
        Some(framed) => remainder(difference(anchor, as_authored(piece, framed.frame.shift))),
        None => [0.0; 3],
    }
}

fn member_of(piece: &Piece, read: &Read, anchor: &Anchor, index: usize) -> Member {
    if let Some(plain) = &piece.plain {
        let delta = difference(anchor.shift, as_authored(piece, plain.shift));
        if let Some(pose) = storable(delta) {
            return plain_member(read, plain, pose);
        }
    }
    if !frameable(piece, read) {
        return Member::Out;
    }
    if anchor.framed && index == anchor.index {
        let offset = piece
            .framed
            .as_ref()
            .map_or([0.0; 3], |framed| framed.offset);
        return frame_member(piece, read, offset, anchor.shift);
    }
    frame_member(
        piece,
        read,
        wanted_offset(piece, anchor.shift),
        anchor.shift,
    )
}

pub fn layout_frames(pieces: &[Piece]) -> Layout {
    let mut known: HashMap<&str, Read> = HashMap::new();
    for piece in pieces {
        known
            .entry(piece.text.as_str())
            .or_insert_with_key(|text| Read::of(text));
    }
    let reads: Vec<&Read> = pieces
        .iter()
        .map(|piece| &known[piece.text.as_str()])
        .collect();
    let origin_frames = reads.iter().map(|read| read.origin_frame).collect();
    let Some(anchor) = anchor_of(pieces, &reads) else {
        return Layout {
            anchor: None,
            origin_frames,
            members: pieces
                .iter()
                .zip(&reads)
                .map(|(piece, read)| {
                    if frameable(piece, read) && piece.framed.is_none() && piece.plain.is_none() {
                        frame_member(piece, read, [0.0; 3], [0.0; 3])
                    } else {
                        Member::Out
                    }
                })
                .collect(),
        };
    };
    let members: Vec<Member> = pieces
        .iter()
        .zip(&reads)
        .enumerate()
        .map(|(index, (piece, read))| member_of(piece, read, &anchor, index))
        .collect();
    Layout {
        anchor: Some(anchor.index),
        members,
        origin_frames,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OffGridInstance {
    pub instance: u32,
    pub at: [i32; 3],
    pub heading: u8,
}

const STUD_SIXTEENTHS: i32 = STUD_LDU * 16;
const HEADING_STEPS: i64 = 16;

fn exact_sixteenths(value: f64) -> Option<i32> {
    brick_math::identify::sixteenths(value).and_then(|steps| i32::try_from(steps).ok())
}

fn flat_heading(m: &[f64; 12]) -> Option<u8> {
    if m[1] != 0.0 || m[4] != 0.0 || m[5] != 1.0 || m[6] != 0.0 || m[9] != 0.0 {
        return None;
    }
    let step = brick_math::zeta16::step_radians();
    let radians = brick_math::trig::atan2(m[8], m[0]);
    let heading =
        brick_math::zeta16::normalize_heading(brick_math::zeta16::js_round(radians / step) as i64);
    let (sin, cos) = brick_math::trig::sincos(heading as f64 * step);
    let fits = [m[0] - cos, m[2] + sin, m[8] - sin, m[10] - cos]
        .iter()
        .all(|residual| brick_math::identify::identifies(*residual));
    fits.then(|| u8::try_from(heading.rem_euclid(HEADING_STEPS)).unwrap_or(0))
}

pub fn off_grid_instances(matrices: &[[f64; 12]]) -> Vec<OffGridInstance> {
    matrices
        .iter()
        .enumerate()
        .filter_map(|(index, m)| {
            let heading = flat_heading(m)?;
            let at = [
                exact_sixteenths(m[3])?,
                exact_sixteenths(m[7])?,
                exact_sixteenths(m[11])?,
            ];
            let off =
                at[X].rem_euclid(STUD_SIXTEENTHS) != 0 || at[Z].rem_euclid(STUD_SIXTEENTHS) != 0;
            off.then_some(OffGridInstance {
                instance: u32::try_from(index).ok()?,
                at,
                heading,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BRICK: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";

    #[test]
    fn off_grid_instances_record_exact_sixteenths_and_skip_the_rest() {
        let at = |x: f64, z: f64| [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, -8.0, 0.0, 0.0, 1.0, z];
        let turned = [0.0, 0.0, 1.0, 10.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0];
        let recorded = off_grid_instances(&[
            at(-150.0, 0.0),
            at(-160.0, 0.0),
            at(-150.03, 0.0),
            at(0.0, 2.5),
            turned,
        ]);
        assert_eq!(
            recorded,
            vec![
                OffGridInstance {
                    instance: 0,
                    at: [-2400, -128, 0],
                    heading: 0,
                },
                OffGridInstance {
                    instance: 3,
                    at: [0, -128, 40],
                    heading: 0,
                },
                OffGridInstance {
                    instance: 4,
                    at: [160, 0, 0],
                    heading: 12,
                },
            ]
        );
    }

    fn piece(plain: Option<Vec3>, framed: Option<(Vec3, Vec3)>) -> Piece {
        Piece {
            name: "shed.ldr".to_owned(),
            text: format!("0 FILE shed.ldr\n{BRICK}"),
            moved: [0.0; 3],
            plain: plain.map(|shift| Frame { parts: 1, shift }),
            plain_off_lattice: false,
            framed: framed.map(|(shift, offset)| Framed {
                frame: Frame { parts: 1, shift },
                offset,
            }),
        }
    }

    #[test]
    fn a_piece_half_an_ldu_off_keeps_its_authored_offset_inside_its_own_frame() {
        let mut anchor = piece(Some([0.0, 8.0, 0.0]), None);
        anchor.plain.as_mut().expect("plain").parts = 3;
        let shed = piece(
            Some([-140.5, 8.0, 0.0]),
            Some(([-140.0, 8.0, 0.0], [0.0; 3])),
        );
        let layout = layout_frames(&[anchor, shed]);
        assert_eq!(layout.anchor, Some(0));
        assert_eq!(
            layout.members[0],
            Member::Plain {
                pose: [0, 0, 0],
                off_grid: [0.0, 0.0],
            }
        );
        let Member::Frame { offset, pose, .. } = &layout.members[1] else {
            panic!("the half-LDU shed is framed");
        };
        assert_eq!((*offset, *pose), ([0.0; 3], Some([140, 0, 0])));
    }

    #[test]
    fn copies_of_one_text_stand_where_each_was_authored() {
        let mut anchor = piece(Some([0.0, 8.0, 0.0]), None);
        anchor.plain.as_mut().expect("plain").parts = 3;
        let whole = piece(Some([0.0, 8.0, 0.0]), None);
        let half = piece(Some([-0.5, 8.0, 0.0]), Some(([0.0, 8.0, 0.0], [0.0; 3])));
        let moved = |piece: &Piece, moved: Vec3| Piece {
            moved,
            ..piece.clone()
        };
        let layout = layout_frames(&[
            anchor,
            moved(&whole, [140.0, 0.0, -60.0]),
            moved(&whole, [-2000.0, 24.0, 0.0]),
            moved(&half, [140.0, 0.0, 0.0]),
            moved(&half, [280.0, 0.0, 0.0]),
        ]);
        let plain = |pose| Member::Plain {
            pose,
            off_grid: [0.0; 2],
        };
        assert_eq!(layout.anchor, Some(0));
        assert_eq!(layout.members[1], plain([140, 0, -60]));
        assert_eq!(layout.members[2], plain([-2000, 3, 0]));
        let framed = |member: &Member| match member {
            Member::Frame {
                offset, text, pose, ..
            } => (*offset, text.clone(), *pose),
            _ => panic!("the half-LDU copy is framed"),
        };
        let (offset, text, pose) = framed(&layout.members[3]);
        assert_eq!((offset, pose), ([0.0; 3], Some([140, 0, 0])));
        assert_eq!(
            framed(&layout.members[4]),
            (offset, text, Some([280, 0, 0]))
        );
    }

    #[test]
    fn a_seated_anchor_moves_a_framed_piece_by_its_own_seat() {
        let mut anchor = piece(Some([-0.375, 8.0, 0.0]), None);
        anchor.plain.as_mut().expect("plain").parts = 3;
        let probe = piece(Some([150.0, 8.0, 0.0]), Some(([140.0, 8.0, 0.0], [0.0; 3])));
        let first = layout_frames(&[anchor.clone(), probe]);
        let Member::Frame {
            offset, pose, text, ..
        } = &first.members[1]
        else {
            panic!("the lamp is framed");
        };
        assert_eq!((*offset, *pose), ([-0.375, 0.0, 0.0], None));
        assert!(text.contains("1 16 -0.375 0 0 1 0 0 0 1 0 0 0 1 shed.ldr"));
        let settled = piece(
            Some([150.0, 8.0, 0.0]),
            Some(([140.0, 8.0, 0.0], [-0.375, 0.0, 0.0])),
        );
        let second = layout_frames(&[anchor, settled]);
        let Member::Frame { pose, .. } = &second.members[1] else {
            panic!("the lamp is framed");
        };
        assert_eq!(*pose, Some([-140, 0, 0]));
    }

    #[test]
    fn a_piece_without_a_lattice_is_framed_however_its_parts_are_turned() {
        let mut loose = piece(None, None);
        loose.plain_off_lattice = true;
        loose.text =
            "0 FILE loose.ldr\n1 16 0.4375 0 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 3001.dat\n1 16 0.4375 0 60 1 0 0 0 0 -1 0 1 0 3001.dat\n".to_owned();
        let mut turned = piece(None, None);
        turned.plain_off_lattice = true;
        turned.text = format!(
            "0 FILE turned.ldr\n1 16 0 0 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 inner.ldr\n0 FILE inner.ldr\n{BRICK}"
        );
        let mut empty = piece(None, None);
        empty.plain_off_lattice = true;
        empty.text = "0 FILE empty.ldr\n0 nothing drawn\n".to_owned();
        let mut refused = piece(None, None);
        refused.text = format!("0 FILE refused.ldr\n{BRICK}");
        assert_eq!(
            [loose, turned, empty, refused]
                .each_ref()
                .map(|piece| frameable(piece, &Read::of(&piece.text))),
            [true, true, false, false]
        );
    }

    #[test]
    fn only_a_generated_wrapper_is_marked_as_one() {
        let authored =
            format!("0 FILE shed.ldr\n{FRAME_META}\n1 16 100 0 60 1 0 0 0 1 0 0 0 1 3001.dat\n");
        let wrapped = origin_frame(
            "shed.ldr",
            &format!("0 FILE shed.ldr\n{BRICK}"),
            [-0.5, 0.0, 0.25],
        );
        let record = |text: &str| {
            let model = bake_model(text).expect("bakes");
            origin_frame_record(text, &model)
        };
        assert_eq!(
            record(&authored),
            Some(OriginFrame {
                offset: [100.0, 0.0, -60.0],
                wrapper: false,
            })
        );
        assert_eq!(
            record(&wrapped),
            Some(OriginFrame {
                offset: [-0.5, 0.0, 0.25],
                wrapper: true,
            })
        );
        let layout = layout_frames(&[
            Piece {
                text: authored,
                ..piece(None, None)
            },
            Piece {
                text: wrapped,
                ..piece(None, None)
            },
        ]);
        assert_eq!(
            layout
                .origin_frames
                .iter()
                .map(|frame| frame.map(|frame| frame.wrapper))
                .collect::<Vec<_>>(),
            [Some(false), Some(true)]
        );
    }

    #[test]
    fn an_origin_frame_wraps_the_model_before_an_appended_custom_part() {
        let source = "0 Shed\n1 4 30 0 0 1 0 0 0 1 0 0 0 1 mycustom.dat\n0 FILE mycustom.dat\n0 Custom\n3 16 0 0 0 10 0 0 0 0 10\n";
        let text = origin_frame("shed.ldr", source, [0.5, 0.0, 0.0]);
        let model = bake_model(&text).expect("bakes");
        let placed: Vec<[f64; 3]> = model
            .instances
            .iter()
            .map(|instance| {
                [
                    instance.matrix.m[3],
                    instance.matrix.m[7],
                    instance.matrix.m[11],
                ]
            })
            .collect();
        assert!(model.framed_by_origin);
        assert_eq!(placed, [[30.5, 0.0, 0.0]]);
        let preamble = origin_frame(
            "shed.ldr",
            &format!("0 !LDRAW_ORG Unofficial_Model\n0 FILE shed.ldr\n{BRICK}"),
            [0.5, 0.0, 0.0],
        );
        assert_eq!(
            preamble.lines().nth(4),
            Some("1 16 0.5 0 0 1 0 0 0 1 0 0 0 1 shed.ldr")
        );
    }

    #[test]
    fn an_origin_frame_keeps_the_parts_of_a_model_that_draws_shapes_or_is_named_as_a_part() {
        let decal = "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n";
        let lid = "0 FILE lid.dat\n0 !LDRAW_ORG Unofficial_Part\n";
        let brick_on_lid = BRICK.replace("3001", "lid");
        for source in [
            format!("{BRICK}{decal}"),
            format!("0 FILE shed.ldr\r\n{BRICK}{decal}"),
            format!("0 FILE shed.dat\n0 Shed\n{BRICK}"),
            format!(
                "0 FILE shed.dat\n0 Shed\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 inner.dat\n0 FILE inner.dat\n0 Inner\n{BRICK}"
            ),
            format!(
                "0 FILE shed.ldr\n0 !LDRAW_ORG Unofficial_Part\n{BRICK}{brick_on_lid}{lid}{decal}"
            ),
        ] {
            let parts = |text: &str| {
                bake_model(text)
                    .expect("bakes")
                    .instances
                    .into_iter()
                    .map(|instance| (instance.part, instance.inline))
                    .collect::<Vec<_>>()
            };
            let framed = origin_frame("shed.ldr", &source, [0.5, 0.0, 0.0]);
            assert_eq!(parts(&framed), parts(&source), "{framed}");
            assert_eq!(parts(&framed)[0], ("3001.dat".to_owned(), None));
        }
    }

    #[test]
    fn an_origin_frame_keeps_the_offset_on_its_own_line_and_reads_as_framed() {
        let text = origin_frame("my shed.ldr", BRICK, [0.5, 4.0, -0.4375]);
        let model = bake_model(&text).expect("bakes");
        assert!(model.framed_by_origin);
        assert_eq!(
            [
                model.instances[0].matrix.m[3],
                model.instances[0].matrix.m[7],
                model.instances[0].matrix.m[11]
            ],
            [0.5, 4.0, -0.4375]
        );
        assert!(text
            .lines()
            .nth(1)
            .is_some_and(|line| line == "0 my shed.ldr, 0.5 4 -0.4375 LDU from its own origin"));
    }
}
