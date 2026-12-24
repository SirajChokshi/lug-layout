use std::f64::consts::PI;

use num_bigint::BigInt;

use crate::end_rails::{identify_end_rail, rational_from_f64, EndFaceLine, EndRail, MeasuredRail};
use crate::measured_curve::{CurveMeasurement, MeasuredEnd};
use crate::rail_scan::{rail_heads_at_end, rail_section, Interval, RailSection};
use crate::track_ends::{normalize_angle, EndPose, LDU_PER_STUD};
use crate::track_paths::{fit_route_path, FittedPath, FloatPoint, RoutePose};
use crate::track_piece::{
    entry_frame, no_path_message, part_frame_in_bundle, pose_in_entry_frame, scan_line_for,
    signed_turn, to_part_frame, unit, EntryFrame, PartFrame,
};
use brick_ldraw::exact_tree::{FlatPolygon, PlanPoint};
use brick_math::exact::ExactRational;
use brick_math::identify::{sixteenths, IDENTIFY_ACCEPTED_LDU};
use brick_math::trig::{atan2, cos, sin};
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::zeta16::{
    js_round, scale, step_radians, subtract, to_studs, Zeta16, HALF_TURN, ORDER, ZERO,
};

#[derive(Clone, Debug)]
pub enum MeasuredReason {
    NoCentre,
    RadiusNotWhole,
    UnsteppedTurn,
    NeedsThirtyTwo(f64),
    NoRailPairAtEntry,
    NoRailPairAcrossEntry,
    Offered,
}

#[derive(Clone, Debug)]
pub struct MeasuredEndResult {
    pub position: Zeta16,
    pub heading: i64,
    pub residual_ldu: f64,
    pub rail: EndRail,
    pub section: Option<RailSection>,
    pub face_span_ldu: [f64; 2],
    pub face_across: Option<Interval>,
}

#[derive(Clone, Debug)]
pub struct MeasuredPiece {
    pub exit_turn: i64,
    pub face_offsets_ldu: [f64; 2],
    pub ends: [MeasuredEndResult; 2],
    pub path: FittedPath,
    pub part_frame: PartFrame,
    pub rail_top_y: String,
}

#[derive(Clone, Debug)]
pub struct MeasuredOutcome {
    pub radius_studs: Option<f64>,
    pub turn: Option<f64>,
    pub reason: MeasuredReason,
    pub piece: Option<MeasuredPiece>,
}

fn identified_face_across(end: &MeasuredEnd, radius_ldu: f64) -> Option<Interval> {
    let across = |span: f64| {
        let steps = sixteenths(span - radius_ldu)?;
        ExactRational::new(BigInt::from(steps), BigInt::from(SIXTEENTHS_PER_LDU))
    };
    let [inner, outer] = end.face_span_ldu;
    Some(Interval {
        from: across(inner)?,
        to: across(outer)?,
    })
}

fn identified_steps(turn: f64, step: f64) -> Option<f64> {
    let steps = js_round(turn / step);
    let exact = steps * step;
    ((cos(turn) - cos(exact)).abs() <= IDENTIFY_ACCEPTED_LDU
        && (sin(turn) - sin(exact)).abs() <= IDENTIFY_ACCEPTED_LDU
        && steps != 0.0)
        .then_some(steps)
}

fn radial_joint(curve: &CurveMeasurement, end: &MeasuredEnd, radius_ldu: f64) -> EndPose {
    EndPose {
        provenance: "radial joint plane".to_string(),
        x: curve.centre.x + radius_ldu * cos(end.radial_angle),
        z: curve.centre.z + radius_ldu * sin(end.radial_angle),
        outward: end.outward,
        tolerance_ldu: 0.0,
    }
}

fn in_entry_frame(frame: &EntryFrame, point: FloatPoint) -> FloatPoint {
    let dx = point.x - frame.origin.x;
    let dz = point.z - frame.origin.z;
    let cosine = cos(-frame.inward);
    let sine = sin(-frame.inward);
    FloatPoint {
        x: dx * cosine - dz * sine,
        z: dx * sine + dz * cosine,
    }
}

fn face_centre(curve: &CurveMeasurement, end: &MeasuredEnd, radius_ldu: f64) -> FloatPoint {
    let joint = radial_joint(curve, end, radius_ldu);
    let inward = end.outward + PI;
    FloatPoint {
        x: joint.x + end.face_offset_ldu * cos(inward),
        z: joint.z + end.face_offset_ldu * sin(inward),
    }
}

fn exact_point(point: FloatPoint) -> PlanPoint {
    PlanPoint {
        x: rational_from_f64(point.x),
        z: rational_from_f64(point.z),
    }
}

fn face_extremes(curve: &CurveMeasurement, end: &MeasuredEnd) -> [PlanPoint; 2] {
    let across = |radius: f64| {
        exact_point(FloatPoint {
            x: curve.centre.x + radius * cos(end.radial_angle),
            z: curve.centre.z + radius * sin(end.radial_angle),
        })
    };
    [
        across(curve.innermost_ring_ldu),
        across(curve.outermost_ring_ldu),
    ]
}

fn end_face(curve: &CurveMeasurement, end: &MeasuredEnd, radius_ldu: f64) -> EndFaceLine {
    EndFaceLine {
        centre: exact_point(face_centre(curve, end, radius_ldu)),
        outward: end.outward,
        extremes: face_extremes(curve, end),
        rail_ends: Vec::new(),
    }
}

pub fn measured_curve_faces(curve: &CurveMeasurement) -> Vec<EndFaceLine> {
    let whole_studs = js_round(curve.centreline_radius_ldu / LDU_PER_STUD) * LDU_PER_STUD;
    let radius_ldu = if (curve.centreline_radius_ldu - whole_studs).abs() <= IDENTIFY_ACCEPTED_LDU {
        whole_studs
    } else {
        curve.centreline_radius_ldu
    };
    curve
        .ends
        .iter()
        .map(|end| end_face(curve, end, radius_ldu))
        .collect()
}

fn arc_exit(radius_studs: f64, turn: i64) -> Zeta16 {
    let quarter = ORDER / 4;
    scale(
        &subtract(&unit(quarter), &unit(quarter + turn)),
        turn.signum() * radius_studs as i64,
    )
}

fn heading_from(from: &EndPose, to: &EndPose) -> i64 {
    let frame = entry_frame(from);
    (js_round(normalize_angle(to.outward - frame.inward) / step_radians()) % (ORDER as f64)) as i64
}

fn skipped(
    radius_studs: Option<f64>,
    turn: Option<f64>,
    reason: MeasuredReason,
) -> MeasuredOutcome {
    MeasuredOutcome {
        radius_studs,
        turn,
        reason,
        piece: None,
    }
}

pub fn build_measured_curve(
    label: &str,
    curve: Option<&CurveMeasurement>,
    flat: &[FlatPolygon],
    rails: &[MeasuredRail],
    contacts: &[u32],
) -> Result<MeasuredOutcome, String> {
    let Some(curve) = curve else {
        return Ok(skipped(None, None, MeasuredReason::NoCentre));
    };
    let [low, high] = &curve.ends;
    let turn = atan2(
        sin(high.radial_angle - low.radial_angle),
        cos(high.radial_angle - low.radial_angle),
    );
    let step = step_radians();
    let steps16 = identified_steps(turn, step);
    let radius_studs = js_round(curve.centreline_radius_ldu / LDU_PER_STUD);
    let radius_residual = (curve.centreline_radius_ldu - radius_studs * LDU_PER_STUD).abs();
    if radius_residual > IDENTIFY_ACCEPTED_LDU {
        return Ok(skipped(None, Some(turn), MeasuredReason::RadiusNotWhole));
    }
    if steps16.is_none() {
        let reason = match identified_steps(turn, step / 2.0) {
            None => MeasuredReason::UnsteppedTurn,
            Some(half_steps) => MeasuredReason::NeedsThirtyTwo(half_steps),
        };
        return Ok(skipped(Some(radius_studs), Some(turn), reason));
    }
    let radius_ldu = radius_studs * LDU_PER_STUD;
    let low_joint = radial_joint(curve, low, radius_ldu);
    let high_joint = radial_joint(curve, high, radius_ldu);
    let low_first = signed_turn(heading_from(&low_joint, &high_joint)) < 0;
    let (entry, other, entry_end, exit_end) = if low_first {
        (&low_joint, &high_joint, low, high)
    } else {
        (&high_joint, &low_joint, high, low)
    };
    let frame = entry_frame(entry);
    let exit_heading = heading_from(entry, other);
    let exit_turn = signed_turn(exit_heading);
    let exit_position = arc_exit(radius_studs, exit_turn);
    let measured_entry = in_entry_frame(&frame, face_centre(curve, entry_end, radius_ldu));
    let measured_exit = in_entry_frame(&frame, face_centre(curve, exit_end, radius_ldu));
    let exit_studs = to_studs(&exit_position);
    let reference_residual = measured_entry.x.abs().max(measured_entry.z.abs());
    let exit_residual = (exit_studs.x * LDU_PER_STUD - measured_exit.x)
        .abs()
        .max((exit_studs.z * LDU_PER_STUD - measured_exit.z).abs());
    let scan = |position: &Zeta16, heading: i64, measured: &MeasuredEnd| {
        let pose = pose_in_entry_frame(position, heading);
        scan_line_for(
            to_part_frame(
                &frame,
                FloatPoint {
                    x: pose.x,
                    z: pose.z,
                },
            ),
            pose.heading + PI + frame.inward,
            &face_extremes(curve, measured),
        )
    };
    let scans = [
        scan(&ZERO, HALF_TURN, entry_end),
        scan(&exit_position, exit_heading, exit_end),
    ];
    let rails_at = [entry_end, exit_end]
        .map(|end| identify_end_rail(flat, &end_face(curve, end, radius_ldu), rails, contacts));
    let Some(heads) = rail_heads_at_end(flat, &scans[0]) else {
        return Ok(skipped(
            Some(radius_studs),
            Some(turn),
            MeasuredReason::NoRailPairAtEntry,
        ));
    };
    let sections = [
        rail_section(&heads, &scans[0]),
        rail_section(&heads, &scans[1]),
    ];
    let Some(entry_section) = &sections[0] else {
        return Ok(skipped(
            Some(radius_studs),
            Some(turn),
            MeasuredReason::NoRailPairAcrossEntry,
        ));
    };
    let start_pose = pose_in_entry_frame(&ZERO, HALF_TURN);
    let to_part = |point: FloatPoint| to_part_frame(&frame, point);
    let path = fit_route_path(
        &heads,
        &to_part,
        RoutePose {
            heading: start_pose.heading + PI,
            ..start_pose
        },
        pose_in_entry_frame(&exit_position, exit_heading),
        brick_ldraw::exact_tree::rational_to_f64(&entry_section.rail_half_spacing),
    )
    .map_err(|failure| no_path_message(&format!("{label} route 0→1"), &failure))?;
    let [entry_rail, exit_rail] = rails_at;
    let [entry_section, exit_section] = sections;
    Ok(MeasuredOutcome {
        radius_studs: Some(radius_studs),
        turn: Some(turn),
        reason: MeasuredReason::Offered,
        piece: Some(MeasuredPiece {
            exit_turn,
            face_offsets_ldu: [entry_end.face_offset_ldu, exit_end.face_offset_ldu],
            ends: [
                MeasuredEndResult {
                    position: ZERO,
                    heading: HALF_TURN,
                    residual_ldu: reference_residual,
                    rail: entry_rail,
                    section: entry_section,
                    face_span_ldu: entry_end.face_span_ldu,
                    face_across: identified_face_across(entry_end, radius_ldu),
                },
                MeasuredEndResult {
                    position: exit_position,
                    heading: exit_heading,
                    residual_ldu: exit_residual,
                    rail: exit_rail,
                    section: exit_section,
                    face_span_ldu: exit_end.face_span_ldu,
                    face_across: identified_face_across(exit_end, radius_ldu),
                },
            ],
            path,
            part_frame: part_frame_in_bundle(&frame),
            rail_top_y: heads.top_y.canonical(),
        }),
    })
}
