use std::f64::consts::PI;

use crate::end_faces::FaceEnd;
use crate::end_rails::{identify_end_rail, rational_from_f64, EndRail, MeasuredRail};
use crate::measured_curve::js_hypot;
use crate::rail_scan::{
    rail_heads_at_end, rail_section, scan_line_along, RailHeads, RailSection, ScanLine,
};
use crate::track_ends::{
    entry_inward_angle, part_frame_heading_grid, relative_to_entry, EndPose, RelativeEnd,
    LDU_PER_STUD,
};
use crate::track_paths::{fit_route_path, FittedPath, FloatPoint, NoPath, RoutePose, Segment};
use brick_ldraw::exact_tree::{FlatPolygon, PlanPoint};
use brick_math::trig::{cos, sin};
use brick_math::zeta16::{
    conjugate, direction, js_round, normalize_heading, scale, step_radians, subtract, to_studs,
    unit, Zeta16, HALF_TURN, ORDER, ZERO,
};

const ROUTE_HEADING_DIFFERENCES: [i64; 3] = [HALF_TURN - 1, HALF_TURN, HALF_TURN + 1];
const HALF_STEPS_PER_TURN: f64 = 32.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PieceKind {
    Straight,
    Curve,
    Switch,
    Crossing,
}

impl PieceKind {
    pub fn name(self) -> &'static str {
        match self {
            PieceKind::Straight => "straight",
            PieceKind::Curve => "curve",
            PieceKind::Switch => "switch",
            PieceKind::Crossing => "crossing",
        }
    }
}

#[derive(Clone, Debug)]
pub enum Derivation {
    FieldTest,
    Reference,
    ArcFromHelp {
        radius_studs: f64,
        pivot_x: f64,
        pivot_z: f64,
        turn: i64,
        line: usize,
        text: String,
        stated_in: Option<String>,
    },
}

#[derive(Clone, Debug)]
pub struct RotationPoint {
    pub x: f64,
    pub z: f64,
    pub line: usize,
    pub text: String,
    pub stated_in: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ExactEnd {
    pub position: Zeta16,
    pub heading: i64,
    pub certified: bool,
    pub derivation: Derivation,
    pub residual_ldu: f64,
}

#[derive(Clone, Debug)]
pub struct Connector {
    pub coefficients: Zeta16,
    pub heading: i64,
    pub certified: bool,
    pub residual_ldu: f64,
    pub rail_part: Option<String>,
    pub rail_color: Option<u32>,
    pub unmeasured_rail_color: Option<Vec<Option<u32>>>,
}

#[derive(Clone, Debug)]
pub struct Route {
    pub from: usize,
    pub to: usize,
    pub path: FittedPath,
}

#[derive(Clone, Copy, Debug)]
pub struct PartFrame {
    pub x_ldu: f64,
    pub z_ldu: f64,
    pub heading_half_steps: f64,
}

#[derive(Clone, Debug)]
pub struct ConnectorCheck {
    pub marker: String,
    pub derivation: Derivation,
    pub marker_residual_ldu: f64,
    pub section: Option<RailSection>,
    pub rail: EndRail,
}

#[derive(Clone, Debug)]
pub struct BuiltPiece {
    pub part: String,
    pub title: String,
    pub kind: PieceKind,
    pub certified: bool,
    pub connectors: Vec<Connector>,
    pub routes: Vec<Route>,
    pub part_frame: PartFrame,
    pub rail_top_y: String,
    pub checks: Vec<ConnectorCheck>,
}

#[derive(Clone, Copy, Debug)]
pub struct EntryFrame {
    pub origin: FloatPoint,
    pub inward: f64,
}

pub fn entry_frame(entry: &EndPose) -> EntryFrame {
    EntryFrame {
        origin: FloatPoint {
            x: entry.x,
            z: entry.z,
        },
        inward: entry_inward_angle(entry.outward),
    }
}

pub fn to_part_frame(frame: &EntryFrame, point: FloatPoint) -> FloatPoint {
    let cosine = cos(frame.inward);
    let sine = sin(frame.inward);
    FloatPoint {
        x: frame.origin.x + point.x * cosine - point.z * sine,
        z: frame.origin.z + point.x * sine + point.z * cosine,
    }
}

pub fn pose_in_entry_frame(position: &Zeta16, heading: i64) -> RoutePose {
    let studs = to_studs(position);
    RoutePose {
        x: studs.x * LDU_PER_STUD,
        z: studs.z * LDU_PER_STUD,
        heading: heading as f64 * step_radians(),
    }
}

pub fn scan_line_for(origin: FloatPoint, heading: f64, extremes: &[PlanPoint; 2]) -> ScanLine {
    scan_line_along(
        &PlanPoint {
            x: rational_from_f64(origin.x),
            z: rational_from_f64(origin.z),
        },
        &PlanPoint {
            x: rational_from_f64(cos(heading)),
            z: rational_from_f64(sin(heading)),
        },
        extremes,
    )
}

pub fn end_scan_line(
    frame: &EntryFrame,
    position: &Zeta16,
    heading: i64,
    extremes: &[PlanPoint; 2],
) -> ScanLine {
    let pose = pose_in_entry_frame(position, heading);
    scan_line_for(
        to_part_frame(
            frame,
            FloatPoint {
                x: pose.x,
                z: pose.z,
            },
        ),
        pose.heading + PI + frame.inward,
        extremes,
    )
}

fn residual_ldu(position: &Zeta16, end: &RelativeEnd) -> f64 {
    let exact = to_studs(position);
    (exact.x - end.x_studs)
        .abs()
        .max((exact.z - end.z_studs).abs())
        * LDU_PER_STUD
}

pub fn arc_exit(radius_studs: f64, turn: i64) -> Zeta16 {
    let quarter = ORDER / 4;
    scale(
        &subtract(&unit(quarter), &unit(quarter + turn)),
        turn.signum() * radius_studs as i64,
    )
}

pub fn signed_turn(heading: i64) -> i64 {
    if heading > HALF_TURN {
        heading - ORDER
    } else {
        heading
    }
}

pub fn help_rotation_point(source: &str) -> Option<RotationPoint> {
    const KEY: &str = "rotation point is at ";
    for (index, raw) in source.split('\n').enumerate() {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        if tokens.first() != Some(&"0") || tokens.get(1) != Some(&"!HELP") {
            continue;
        }
        let text = tokens[2..].join(" ");
        let lower = text.to_ascii_lowercase();
        let Some(at) = lower.find(KEY) else {
            continue;
        };
        let rest = &text[at + KEY.len()..];
        let word: String = rest.chars().take_while(|c| !c.is_whitespace()).collect();
        let parts: Vec<&str> = word.split('/').collect();
        if parts.len() < 3 {
            continue;
        }
        let x = parts[..parts.len() - 2].join("/");
        let (y, z) = (parts[parts.len() - 2], parts[parts.len() - 1]);
        if x.is_empty() || y.is_empty() || z.is_empty() {
            continue;
        }
        return Some(RotationPoint {
            x: x.parse().unwrap_or(f64::NAN),
            z: z.parse().unwrap_or(f64::NAN),
            line: index + 1,
            text: raw.trim().to_string(),
            stated_in: None,
        });
    }
    None
}

pub struct HelpRotationCentre {
    pub centre: [f64; 3],
    pub line: usize,
    pub text: String,
}

pub fn help_rotation_centre(source: &str) -> Option<HelpRotationCentre> {
    const KEY: [&str; 2] = ["ROTATION", "CENTER"];
    source.split('\n').enumerate().find_map(|(index, raw)| {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        if tokens.first() != Some(&"0") || tokens.get(1) != Some(&"!HELP") {
            return None;
        }
        let at = tokens.windows(KEY.len()).position(|pair| pair == KEY)?;
        let numbers: Vec<f64> = tokens
            .get(at + KEY.len()..at + KEY.len() + 3)?
            .iter()
            .map(|token| token.parse::<f64>())
            .collect::<Result<_, _>>()
            .ok()?;
        Some(HelpRotationCentre {
            centre: [numbers[0], numbers[1], numbers[2]],
            line: index + 1,
            text: raw.trim().to_string(),
        })
    })
}

fn arc_from_help(
    rotation: Option<&RotationPoint>,
    ends: &[EndPose],
    exit: &RelativeEnd,
) -> Option<ExactEnd> {
    let rotation = rotation?;
    let (pivot_x, pivot_z) = (rotation.x, rotation.z);
    let heading = exit.heading_steps as i64;
    let turn = signed_turn(heading);
    if ends.len() != 2 || turn.abs() != 1 {
        return None;
    }
    let distances: Vec<f64> = ends
        .iter()
        .map(|end| js_hypot(&[end.x - pivot_x, end.z - pivot_z]))
        .collect();
    let radius_studs = js_round(distances[0] / LDU_PER_STUD);
    let fits = distances
        .iter()
        .zip(ends)
        .all(|(distance, end)| (distance - radius_studs * LDU_PER_STUD).abs() <= end.tolerance_ldu);
    if !fits {
        return None;
    }
    let position = arc_exit(radius_studs, turn);
    Some(ExactEnd {
        residual_ldu: residual_ldu(&position, exit),
        position,
        heading,
        certified: rotation.stated_in.is_none(),
        derivation: Derivation::ArcFromHelp {
            radius_studs,
            pivot_x,
            pivot_z,
            turn,
            line: rotation.line,
            text: rotation.text.clone(),
            stated_in: rotation.stated_in.clone(),
        },
    })
}

fn exact_end(
    rotation: Option<&RotationPoint>,
    ends: &[EndPose],
    end: &RelativeEnd,
    index: usize,
) -> Result<ExactEnd, String> {
    if end.field_certified {
        if let Some(position) = end.field_coefficients {
            return Ok(ExactEnd {
                residual_ldu: residual_ldu(&position, end),
                position,
                heading: end.heading_steps as i64,
                certified: true,
                derivation: Derivation::FieldTest,
            });
        }
    }
    if index == 0 {
        return Ok(ExactEnd {
            position: ZERO,
            heading: end.heading_steps as i64,
            certified: false,
            derivation: Derivation::Reference,
            residual_ldu: 0.0,
        });
    }
    arc_from_help(rotation, ends, end).ok_or_else(|| {
        format!(
            "track end {index} ({}) has no certified or derivable pose",
            end.marker
        )
    })
}

fn heading_difference(a: i64, b: i64) -> i64 {
    normalize_heading(a - b)
}

fn order_connectors(ends: &[ExactEnd]) -> Vec<usize> {
    let Some(entry) = ends.first() else {
        return Vec::new();
    };
    let others: Vec<usize> = (1..ends.len()).collect();
    let opposite: Vec<usize> = others
        .iter()
        .copied()
        .filter(|&index| heading_difference(ends[index].heading, entry.heading) == HALF_TURN)
        .collect();
    let rest: Vec<usize> = others
        .iter()
        .copied()
        .filter(|index| !opposite.contains(index))
        .collect();
    std::iter::once(0).chain(opposite).chain(rest).collect()
}

pub fn routes_of(headings: &[i64]) -> Vec<(usize, usize)> {
    let mut pairs = Vec::new();
    for (i, a) in headings.iter().enumerate() {
        for (j, b) in headings.iter().enumerate() {
            if j > i && ROUTE_HEADING_DIFFERENCES.contains(&heading_difference(*a, *b)) {
                pairs.push((i, j));
            }
        }
    }
    pairs
}

fn kind_of(headings: &[i64], routes: &[(usize, usize)]) -> Result<PieceKind, String> {
    let shape = routes
        .iter()
        .map(|(a, b)| format!("{a}-{b}"))
        .collect::<Vec<_>>()
        .join(",");
    match (headings.len(), shape.as_str()) {
        (2, "0-1") => Ok(if headings[1] == 0 {
            PieceKind::Straight
        } else {
            PieceKind::Curve
        }),
        (3, "0-1,0-2") => Ok(PieceKind::Switch),
        (4, "0-1,2-3") => Ok(PieceKind::Crossing),
        (count, shape) => Err(format!(
            "{count} ends with routes {shape} match no track piece kind"
        )),
    }
}

fn half_step_rotation(half_steps: f64) -> (f64, f64) {
    let whole = direction((half_steps / 2.0).floor() as i64);
    if half_steps % 2.0 == 0.0 {
        return (whole.x, whole.z);
    }
    let grid = part_frame_heading_grid();
    let (cos_half, sin_half) = (cos(grid), sin(grid));
    (
        whole.x * cos_half - whole.z * sin_half,
        whole.z * cos_half + whole.x * sin_half,
    )
}

pub fn part_frame_in_bundle(frame: &EntryFrame) -> PartFrame {
    let rounded = js_round(frame.inward / part_frame_heading_grid());
    let half_steps = ((rounded % HALF_STEPS_PER_TURN) + HALF_STEPS_PER_TURN) % HALF_STEPS_PER_TURN;
    let (cosine, sine) = half_step_rotation(HALF_STEPS_PER_TURN - half_steps);
    let x = -frame.origin.x * cosine + frame.origin.z * sine;
    let z = -frame.origin.x * sine - frame.origin.z * cosine;
    PartFrame {
        x_ldu: x,
        z_ldu: -z,
        heading_half_steps: half_steps,
    }
}

pub fn mirror_segment(segment: &Segment) -> Segment {
    match *segment {
        Segment::Straight { .. } => *segment,
        Segment::Arc {
            radius_ldu,
            sweep_radians,
        } => Segment::Arc {
            radius_ldu,
            sweep_radians: -sweep_radians,
        },
    }
}

pub fn no_path_message(label: &str, failure: &NoPath) -> String {
    format!(
        "{label}: no path family keeps both rails on rail heads ({})",
        failure
            .scored
            .iter()
            .map(|(family, coverage)| format!(
                "{} {:.3}",
                family.name(),
                brick_ldraw::exact_tree::rational_to_f64(coverage)
            ))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

pub fn build_track_piece(
    part: &str,
    rotation: Option<&RotationPoint>,
    title: &str,
    face_ends: &[FaceEnd],
    flat: &[FlatPolygon],
    rails: &[MeasuredRail],
    contacts: &[u32],
) -> Result<BuiltPiece, String> {
    let ends: Vec<EndPose> = face_ends.iter().map(EndPose::from).collect();
    let relative = relative_to_entry(&ends);
    let measured = relative
        .iter()
        .enumerate()
        .map(|(index, end)| exact_end(rotation, &ends, end, index))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("{part}: {e}"))?;
    let order = order_connectors(&measured);
    let ordered: Vec<&ExactEnd> = order.iter().map(|&index| &measured[index]).collect();
    let headings: Vec<i64> = ordered.iter().map(|end| end.heading).collect();
    let routes = routes_of(&headings);
    let kind = kind_of(&headings, &routes).map_err(|e| format!("{part}: {e}"))?;
    let first = ends
        .first()
        .ok_or_else(|| format!("{part}: no track ends"))?;
    let frame = entry_frame(first);
    let scans: Vec<ScanLine> = ordered
        .iter()
        .zip(&order)
        .map(|(end, &index)| {
            end_scan_line(&frame, &end.position, end.heading, &face_ends[index].span)
        })
        .collect();
    let end_rails: Vec<EndRail> = order
        .iter()
        .map(|&index| {
            let found = &face_ends[index];
            identify_end_rail(flat, &found.line(), rails, contacts)
        })
        .collect();
    let heads: RailHeads = rail_heads_at_end(flat, &scans[0])
        .ok_or_else(|| format!("{part}: no rail pair at the reference end"))?;
    let sections: Vec<Option<RailSection>> = scans
        .iter()
        .map(|scan| rail_section(&heads, scan))
        .collect();
    let reference = sections[0]
        .as_ref()
        .ok_or_else(|| format!("{part}: no rail pair at the reference end"))?;
    let half_spacing = brick_ldraw::exact_tree::rational_to_f64(&reference.rail_half_spacing);
    let to_part = |point: FloatPoint| to_part_frame(&frame, point);
    let fitted = routes
        .iter()
        .map(|&(from, to)| {
            let start_pose = pose_in_entry_frame(&ordered[from].position, ordered[from].heading);
            let finish = pose_in_entry_frame(&ordered[to].position, ordered[to].heading);
            fit_route_path(
                &heads,
                &to_part,
                RoutePose {
                    heading: start_pose.heading + PI,
                    ..start_pose
                },
                finish,
                half_spacing,
            )
            .map(|path| Route { from, to, path })
            .map_err(|failure| no_path_message(&format!("{part} route {from}→{to}"), &failure))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let certified = ordered
        .iter()
        .enumerate()
        .all(|(index, end)| index == 0 || end.certified);
    let connectors = ordered
        .iter()
        .zip(&end_rails)
        .enumerate()
        .map(|(index, (end, rail))| Connector {
            coefficients: conjugate(&end.position),
            heading: normalize_heading(-end.heading),
            certified: if index == 0 { certified } else { end.certified },
            residual_ldu: end.residual_ldu,
            rail_part: rail.rail_part.clone(),
            rail_color: rail.color,
            unmeasured_rail_color: rail.unmeasured_color.clone(),
        })
        .collect();
    let checks = order
        .iter()
        .enumerate()
        .map(|(connector, &index)| ConnectorCheck {
            marker: relative[index].marker.clone(),
            derivation: ordered[connector].derivation.clone(),
            marker_residual_ldu: ordered[connector].residual_ldu,
            section: sections[connector].clone(),
            rail: end_rails[connector].clone(),
        })
        .collect();
    Ok(BuiltPiece {
        part: part.to_string(),
        title: title.to_string(),
        kind,
        certified,
        connectors,
        routes: fitted,
        part_frame: part_frame_in_bundle(&frame),
        rail_top_y: heads.top_y.canonical(),
        checks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rotation_point_is_read_after_letters_whose_lowercase_is_longer() {
        for letters in ["", "\u{130}\u{130}", &"\u{130}".repeat(12)] {
            let source = format!("0 Part\n0 !HELP {letters} Rotation Point is at 1/0/-800\n");
            let point = help_rotation_point(&source).unwrap();
            assert_eq!((point.x, point.z, point.line), (1.0, -800.0, 2));
        }
    }
}
