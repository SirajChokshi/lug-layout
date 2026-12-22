use brick_ldraw::model::{bake_model, BakedModel};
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
const ROTATION_ENTRIES: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const UP_ROW: [usize; 3] = [4, 5, 6];
const UP_COLUMN: [usize; 3] = [1, 5, 9];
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
    pub bottom: f64,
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

fn content_off_grid(piece: &Piece, placed: Vec3, framed: &Framed) -> [f64; 2] {
    let Ok(model) = bake_model(&piece.text) else {
        return off_grid(placed);
    };
    let file_shift = sum(placed, sum(framed.frame.shift, framed.offset));
    let mut phases: Vec<[f64; 2]> = Vec::new();
    let mut counts: Vec<usize> = Vec::new();
    for instance in &model.instances {
        let at = [
            file_shift[X] + instance.matrix.m[3],
            0.0,
            file_shift[Z] + instance.matrix.m[11],
        ];
        let phase = off_grid(at);
        match phases.iter().position(|known| {
            known
                .iter()
                .zip(phase)
                .all(|(a, b)| (a - b).abs() <= IDENTIFY_ACCEPTED_LDU)
        }) {
            Some(index) => counts[index] += 1,
            None => {
                phases.push(phase);
                counts.push(1);
            }
        }
    }
    let most = counts
        .iter()
        .enumerate()
        .max_by_key(|&(index, &count)| (count, std::cmp::Reverse(index)))
        .map(|(index, _)| index);
    most.map_or([0.0; 2], |index| phases[index])
}

fn upright_quarter_turn(m: &[f64; 12]) -> bool {
    let signed = ROTATION_ENTRIES
        .iter()
        .all(|&at| m[at] == 0.0 || m[at] == 1.0 || m[at] == -1.0);
    let upright = UP_ROW
        .iter()
        .all(|&at| m[at] == if at == 5 { 1.0 } else { 0.0 })
        && UP_COLUMN
            .iter()
            .all(|&at| m[at] == if at == 5 { 1.0 } else { 0.0 });
    signed && upright
}

fn stands_upright(model: &BakedModel) -> bool {
    let tops: Vec<_> = model
        .submodels
        .iter()
        .filter(|submodel| submodel.parent.is_none())
        .collect();
    if model.instances.is_empty() {
        return false;
    }
    if tops.len() == 1
        && model
            .instances
            .iter()
            .all(|instance| instance.submodel.is_some())
    {
        return upright_quarter_turn(&tops[0].matrix.m);
    }
    model
        .instances
        .iter()
        .all(|instance| upright_quarter_turn(&instance.matrix.m))
}

fn frameable(piece: &Piece) -> bool {
    if piece.plain.is_some() {
        return true;
    }
    piece.plain_off_lattice && bake_model(&piece.text).is_ok_and(|model| stands_upright(&model))
}

fn file_name(line: &str) -> Option<&str> {
    let mut tokens = line.split_whitespace();
    (tokens.next() == Some("0") && tokens.next()?.eq_ignore_ascii_case("FILE")).then(|| {
        let rest = line.trim_start();
        let after_zero = rest[1..].trim_start();
        after_zero[4..].trim()
    })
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
    let inner = first_file.map_or_else(|| format!("brr-frame-{tag}.ldr"), str::to_owned);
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
    if first_file.is_none() {
        lines.push(format!("0 FILE {inner}"));
    }
    lines.push(body.to_owned());
    lines.push(String::new());
    lines.join("\n")
}

fn author_line(text: &str) -> Option<&str> {
    text.lines()
        .find(|line| line.trim_start().starts_with("0 Author:"))
}

struct Anchor {
    index: usize,
    shift: Vec3,
    framed: bool,
}

fn anchor_of(pieces: &[Piece]) -> Option<Anchor> {
    let mut best: Option<(Anchor, u32)> = None;
    for (index, piece) in pieces.iter().enumerate() {
        let candidate = match (&piece.plain, &piece.framed) {
            (Some(plain), _) => Some((
                Anchor {
                    index,
                    shift: plain.shift,
                    framed: false,
                },
                plain.parts,
            )),
            (None, Some(framed)) if frameable(piece) => Some((
                Anchor {
                    index,
                    shift: sum(framed.frame.shift, framed.offset),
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

fn frame_member(piece: &Piece, offset: Vec3, anchor: Vec3) -> Member {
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
    let delta = difference(anchor, sum(framed.frame.shift, framed.offset));
    match storable(delta) {
        Some(pose) => Member::Frame {
            offset,
            text,
            pose: Some(pose),
            off_grid: content_off_grid(piece, delta, framed),
        },
        None => Member::Out,
    }
}

fn wanted_offset(piece: &Piece, anchor: Vec3) -> Vec3 {
    match &piece.framed {
        Some(framed) => remainder(difference(anchor, framed.frame.shift)),
        None => [0.0; 3],
    }
}

fn member_of(piece: &Piece, anchor: &Anchor, index: usize) -> Member {
    if let Some(plain) = &piece.plain {
        let delta = difference(anchor.shift, plain.shift);
        if let Some(pose) = storable(delta) {
            return Member::Plain { pose };
        }
    }
    if !frameable(piece) {
        return Member::Out;
    }
    if anchor.framed && index == anchor.index {
        let offset = piece
            .framed
            .as_ref()
            .map_or([0.0; 3], |framed| framed.offset);
        return frame_member(piece, offset, anchor.shift);
    }
    frame_member(piece, wanted_offset(piece, anchor.shift), anchor.shift)
}

pub fn layout_frames(pieces: &[Piece]) -> Layout {
    let Some(anchor) = anchor_of(pieces) else {
        return Layout {
            anchor: None,
            members: pieces
                .iter()
                .map(|piece| {
                    if frameable(piece) && piece.framed.is_none() && piece.plain.is_none() {
                        frame_member(piece, [0.0; 3], [0.0; 3])
                    } else {
                        Member::Out
                    }
                })
                .collect(),
        };
    };
    let mut members: Vec<Member> = pieces
        .iter()
        .enumerate()
        .map(|(index, piece)| member_of(piece, &anchor, index))
        .collect();
    settle_on_table(pieces, &mut members);
    Layout {
        anchor: Some(anchor.index),
        members,
    }
}

fn bottom_of(piece: &Piece, member: &Member) -> Option<(f64, i32)> {
    match member {
        Member::Plain { pose } => piece.plain.as_ref().map(|frame| (frame.bottom, pose[Y])),
        Member::Frame {
            pose: Some(pose), ..
        } => piece
            .framed
            .as_ref()
            .map(|framed| (framed.frame.bottom, pose[Y])),
        Member::Frame { pose: None, .. } | Member::Out => None,
    }
}

fn settle_on_table(pieces: &[Piece], members: &mut [Member]) {
    let plate = f64::from(PLATE_LDU);
    let lowest = pieces
        .iter()
        .zip(members.iter())
        .filter_map(|(piece, member)| bottom_of(piece, member))
        .map(|(bottom, y)| y + ((bottom + IDENTIFY_ACCEPTED_LDU) / plate).floor() as i32)
        .min();
    let Some(lowest) = lowest else {
        return;
    };
    let lift = -lowest;
    for member in members {
        match member {
            Member::Plain { pose }
            | Member::Frame {
                pose: Some(pose), ..
            } => pose[Y] += lift,
            Member::Frame { pose: None, .. } | Member::Out => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BRICK: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";

    fn piece(plain: Option<Vec3>, framed: Option<(Vec3, Vec3)>) -> Piece {
        Piece {
            name: "shed.ldr".to_owned(),
            text: format!("0 FILE shed.ldr\n{BRICK}"),
            plain: plain.map(|shift| Frame {
                parts: 1,
                shift,
                bottom: 0.0,
            }),
            plain_off_lattice: false,
            framed: framed.map(|(shift, offset)| Framed {
                frame: Frame {
                    parts: 1,
                    shift,
                    bottom: 0.0,
                },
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
        assert_eq!(layout.members[0], Member::Plain { pose: [0, 0, 0] });
        let Member::Frame { offset, pose, .. } = &layout.members[1] else {
            panic!("the half-LDU shed is framed");
        };
        assert_eq!((*offset, *pose), ([0.0; 3], Some([140, 0, 0])));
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
    fn only_upright_quarter_turns_without_a_lattice_are_framed() {
        let mut turned = piece(None, None);
        turned.plain_off_lattice = true;
        turned.text = format!(
            "0 FILE turned.ldr\n1 16 0 0 0 0.707107 0 0.707107 0 1 0 -0.707107 0 0.707107 inner.ldr\n0 FILE inner.ldr\n{BRICK}"
        );
        let mut tipped = piece(None, None);
        tipped.plain_off_lattice = true;
        tipped.text = format!(
            "0 FILE tipped.ldr\n1 16 0 0 0 1 0 0 0 0 -1 0 1 0 inner.ldr\n0 FILE inner.ldr\n{BRICK}"
        );
        let mut upright = piece(None, None);
        upright.plain_off_lattice = true;
        upright.text = format!(
            "0 FILE upright.ldr\n1 16 0.5 0 0 0 0 1 0 1 0 -1 0 0 inner.ldr\n0 FILE inner.ldr\n{BRICK}"
        );
        assert_eq!(
            [turned, tipped, upright].each_ref().map(frameable),
            [false, false, true]
        );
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
