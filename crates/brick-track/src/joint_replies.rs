use std::collections::HashMap;

use brick_ldraw::exact_tree::TreeLibrary;
use brick_ldraw::ldraw::{header_of, parse_exact, Line};
use brick_ldraw::Library;
use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::trig::{atan2, cos, sin};
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{
    add, conjugate, encode, find_representation, js_round, normalize_heading, scale, step_radians,
    subtract, to_studs, unit, Pose16, HALF_TURN, ORDER, ZERO,
};
use num_bigint::BigInt;
use serde_json::{json, Value};

use crate::piece_outline::outline_pieces;
use crate::rail_joints::{
    loose_rail_of, rail_curve_of, rail_straight_of, RailBands, RailCurve, RailProfile,
};
use crate::subplacements::Cyclotomic;

const MODEL_PREFIX: &str = "brr-model-track-";
const PAIR_FILE: &str = "brr-loose-rail-pair";

struct PairLibrary<'a, L: Library> {
    library: &'a L,
    pair: String,
}

impl<L: Library> Library for PairLibrary<'_, L> {
    fn source(&self, path: &str) -> Option<&str> {
        if path == format!("parts/{PAIR_FILE}.dat") {
            Some(&self.pair)
        } else {
            self.library.source(path)
        }
    }
}

const MARKER: &str = "rail joints";
const HALF_STEPS_PER_TURN: f64 = 32.0;
const QUARTER: i64 = ORDER / 4;
const PLACEMENT_DIGITS: usize = 10;

pub struct JointReader<'a, L: Library> {
    library: &'a L,
    trees: TreeLibrary<'a, L>,
    curves: HashMap<String, Option<RailCurve>>,
    bands: RailBands,
}

fn rail_bands(request: &Value) -> RailBands {
    let number = |value: &Value| {
        value
            .as_str()
            .and_then(|text| text.parse::<f64>().ok())
            .or_else(|| value.as_f64())
    };
    let profiles = request["rails"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|rail| {
            let heads = rail["heads"]
                .as_array()
                .or_else(|| rail["railHeads"].as_array())?;
            let mut inner = f64::INFINITY;
            let mut outer = 0.0f64;
            for head in heads {
                let (from, to) = match head.as_array() {
                    Some(pair) => (number(pair.first()?)?, number(pair.get(1)?)?),
                    None => (number(&head["from"])?, number(&head["to"])?),
                };
                inner = inner.min(from.abs().min(to.abs()));
                outer = outer.max(from.abs().max(to.abs()));
            }
            (inner.is_finite() && outer > inner).then_some(RailProfile { inner, outer })
        })
        .collect();
    RailBands {
        profiles,
        subplacements: crate::subplacements::SubplacementMode::from_request(request),
    }
}

fn bare(part: &str) -> &str {
    part.strip_suffix(".dat").unwrap_or(part)
}

impl<'a, L: Library> JointReader<'a, L> {
    pub fn new(library: &'a L, bands: RailBands) -> Self {
        JointReader {
            library,
            trees: TreeLibrary::new(library),
            curves: HashMap::new(),
            bands,
        }
    }

    fn curve(&mut self, part: &str) -> Option<RailCurve> {
        let part = bare(part).to_lowercase();
        if let Some(known) = self.curves.get(&part) {
            return known.clone();
        }
        let found = if self.children(&part).is_empty() {
            None
        } else {
            rail_curve_of(&mut self.trees, &part, &self.bands)
        };
        self.curves.insert(part, found.clone());
        found
    }

    fn straight(&mut self, part: &str) -> Option<RailCurve> {
        let part = bare(part).to_lowercase();
        rail_straight_of(&mut self.trees, &part, &self.bands)
    }

    fn title(&self, part: &str) -> String {
        self.source(part)
            .map(|source| header_of(source).shown_title(part))
            .unwrap_or_else(|| part.to_string())
    }

    fn contact(&mut self, part: &str, contacts: &[u32]) -> Option<u32> {
        let tree = self.trees.placement_tree(bare(part), true).ok()?;
        tree.polygons
            .iter()
            .filter_map(|polygon| polygon.color)
            .find(|color| contacts.contains(color))
    }

    fn source(&self, part: &str) -> Option<&'a str> {
        let file = format!("{}.dat", bare(part));
        ["parts/", "p/", ""]
            .iter()
            .find_map(|folder| self.library.source(&format!("{folder}{file}")))
    }

    fn children(&self, part: &str) -> Vec<(String, [f64; 12])> {
        let Some(source) = self.source(part) else {
            return Vec::new();
        };
        parse_exact(source)
            .lines
            .iter()
            .filter_map(|line| match line {
                Line::Subfile {
                    reference, matrix, ..
                } => Some((bare(reference).to_lowercase(), matrix.m)),
                _ => None,
            })
            .collect()
    }
}

fn exit_ldraw(curve: &RailCurve) -> Pose16 {
    let chord = subtract(&unit(QUARTER), &unit(QUARTER + curve.turn));
    Pose16::new(
        scale(&chord, curve.turn.signum() * curve.radius_studs),
        curve.turn,
    )
}

fn bundle_exit(curve: &RailCurve) -> Pose16 {
    let exit = exit_ldraw(curve);
    Pose16::new(conjugate(&exit.position), normalize_heading(-exit.heading))
}

fn half_steps(radians: f64) -> f64 {
    let grid = step_radians() / 2.0;
    let rounded = js_round(radians / grid);
    ((rounded % HALF_STEPS_PER_TURN) + HALF_STEPS_PER_TURN) % HALF_STEPS_PER_TURN
}

fn part_frame(curve: &RailCurve) -> Value {
    let entry = &curve.entry;
    let inward = half_steps(atan2(-entry.outward.z, -entry.outward.x));
    let angle = -inward * step_radians() / 2.0;
    let (cosine, sine) = (cos(angle), sin(angle));
    let x = -entry.at.x * cosine + entry.at.z * sine;
    let z = -entry.at.x * sine - entry.at.z * cosine;
    json!({ "xLdu": x, "zLdu": -z, "headingHalfSteps": inward })
}

fn rational(value: f64) -> Value {
    let bits = value.to_bits();
    let biased = ((bits >> 52) & 0x7ff) as i64;
    let fraction = bits & ((1u64 << 52) - 1);
    let (mut mantissa, mut exponent) = if biased == 0 {
        (fraction, -1074)
    } else {
        (fraction | (1u64 << 52), biased - 1075)
    };
    if mantissa == 0 {
        return json!({ "numerator": "0", "denominator": "1" });
    }
    let twos = mantissa.trailing_zeros();
    mantissa >>= twos;
    exponent += i64::from(twos);
    let mut numerator = BigInt::from(mantissa);
    let mut denominator = BigInt::from(1);
    if exponent >= 0 {
        numerator <<= exponent as usize;
    } else {
        denominator <<= (-exponent) as usize;
    }
    if value.is_sign_negative() {
        numerator = -numerator;
    }
    json!({ "numerator": numerator.to_string(), "denominator": denominator.to_string() })
}

fn decimal(value: f64) -> String {
    let text = format!("{:.*}", PLACEMENT_DIGITS, value);
    let trimmed = text.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" || trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

struct Heads {
    bands: [[f64; 2]; 2],
    deviation: f64,
    nearest: Option<String>,
}

fn heads(curve: &RailCurve) -> Heads {
    let band = |head: [f64; 2]| [head[0].min(head[1]), head[0].max(head[1])];
    let mut bands = [band(curve.heads[0]), band(curve.heads[1])];
    if bands[0][0] > bands[1][0] {
        bands.swap(0, 1);
    }
    Heads {
        bands,
        deviation: 0.0,
        nearest: None,
    }
}

fn band_pairs(heads: &Heads) -> Value {
    json!(heads
        .bands
        .iter()
        .map(|band| [rational(band[0]), rational(band[1])])
        .collect::<Vec<_>>())
}

fn rail_deviation(rail: &Value, heads: &Heads) -> Option<f64> {
    let found = rail["railHeads"].as_array()?;
    if found.len() != 2 {
        return None;
    }
    let mut worst = 0.0f64;
    for (band, ours) in found.iter().zip(heads.bands) {
        let from = band["from"].as_str()?.parse::<f64>().ok()?;
        let to = band["to"].as_str()?.parse::<f64>().ok()?;
        worst = worst.max((from - ours[0]).abs()).max((to - ours[1]).abs());
    }
    Some(worst)
}

fn measured_rail(rails: &Value, heads: &Heads) -> Option<String> {
    let found: Vec<&Value> = rails
        .as_array()?
        .iter()
        .filter(|rail| rail_deviation(rail, heads).is_some_and(|d| d <= IDENTIFY_ACCEPTED_LDU))
        .collect();
    let first = found.first()?;
    let same = found
        .iter()
        .all(|rail| rail["railHeads"] == first["railHeads"]);
    same.then(|| {
        first["railPart"]
            .as_str()
            .or(first["part"].as_str())
            .unwrap_or_default()
            .to_string()
    })
}

fn heads_against(curve: &RailCurve, rails: &Value) -> Heads {
    let mut measured = heads(curve);
    let nearest = rails
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|rail| Some((rail_deviation(rail, &measured)?, rail["part"].as_str()?)))
        .min_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((deviation, part)) = nearest {
        measured.deviation = deviation;
        measured.nearest = Some(part.to_string());
    }
    measured
}

fn connector_rows(
    curve: &RailCurve,
    certified: bool,
    rail: Option<&str>,
    color: Option<u32>,
    import: bool,
) -> Vec<Value> {
    let exit = bundle_exit(curve);
    [
        (ZERO, HALF_TURN, curve.entry.residual),
        (
            exit.position,
            normalize_heading(exit.heading),
            curve.exit.residual,
        ),
    ]
    .into_iter()
    .map(|(position, heading, residual)| {
        let mut row = json!({
            "coefficients": encode(&position),
            "heading": heading,
            "residualLdu": residual,
            "railPart": rail,
            "railColor": color,
        });
        if import {
            row["status"] = json!("unverified");
        } else {
            row["certified"] = json!(certified);
        }
        row
    })
    .collect()
}

fn route(curve: &RailCurve, catalog: bool) -> Value {
    let radius = curve.radius_studs as f64 * f64::from(STUD_LDU);
    let sweep = -curve.turn as f64 * step_radians();
    let segments = json!([{ "kind": "arc", "radiusLdu": radius, "sweepRadians": sweep }]);
    if catalog {
        json!({
            "from": 0,
            "to": 1,
            "path": {
                "family": "arc",
                "lengthLdu": radius * sweep.abs(),
                "segments": segments,
                "railCoverage": [rational(1.0), rational(1.0)],
                "rejected": [],
            }
        })
    } else {
        json!({ "from": 0, "to": 1, "lengthLdu": radius * sweep.abs(), "segments": segments })
    }
}

fn size(curve: &RailCurve) -> Value {
    json!({ "radiusStuds": curve.radius_studs, "straightStuds": null, "turnSteps": -curve.turn })
}

fn check(
    curve: &RailCurve,
    exit: bool,
    rail: Option<&str>,
    color: Option<u32>,
    heads: &Heads,
) -> Value {
    let derivation = if exit {
        json!({
            "kind": "rail-joints",
            "radiusStuds": curve.radius_studs,
            "pivotX": curve.centre.x,
            "pivotZ": curve.centre.z,
            "turn": curve.turn,
        })
    } else {
        json!({ "kind": "reference" })
    };
    let half = (heads.bands[1][0] + heads.bands[1][1]) / 2.0;
    let deviation = heads.deviation;
    json!({
        "marker": MARKER,
        "derivation": derivation,
        "markerResidualLdu": if exit {
            curve.exit.residual
        } else {
            curve.entry.residual
        },
        "rail": {
            "bands": band_pairs(heads),
            "color": color,
            "deviation": rail.map(|_| rational(deviation)),
            "railPart": rail,
            "reason": if rail.is_some() {
                json!({ "kind": "identified" })
            } else {
                json!({
                    "kind": "unmatched",
                    "nearest": heads.nearest.as_ref().map(|part| json!({ "part": part, "deviation": rational(deviation) })),
                })
            },
        },
        "section": {
            "railCentreOffsetLdu": rational(0.0),
            "railHalfSpacingLdu": rational(half),
        }
    })
}

fn point(x: f64, z: f64) -> Value {
    json!({ "x": rational(x), "z": rational(z) })
}

fn ends_row(curve: &RailCurve) -> (Vec<Value>, Vec<Value>, f64) {
    let ends: Vec<Value> = [&curve.entry, &curve.exit]
        .iter()
        .map(|end| {
            json!({
                "provenance": MARKER,
                "x": end.at.x,
                "z": end.at.z,
                "outward": atan2(end.outward.z, end.outward.x),
                "toleranceLdu": IDENTIFY_ACCEPTED_LDU,
                "face": [
                    point(end.face[0].x, end.face[0].z),
                    point(end.face[1].x, end.face[1].z),
                ],
                "outwardNormal": point(end.outward.x, end.outward.z),
            })
        })
        .collect();
    let exit = exit_ldraw(curve);
    let at = to_studs(&exit.position);
    let solutions = find_representation(at.x, at.z, IDENTIFY_ACCEPTED_LDU / f64::from(STUD_LDU))
        .map_or(0, |found| found.solution_count);
    let entry_heading = HALF_TURN;
    let degrees = 180.0 / std::f64::consts::PI;
    let relative = vec![
        json!({
            "marker": MARKER, "xStuds": 0.0, "zStuds": 0.0, "headingSteps": entry_heading as f64,
            "headingResidualDegrees": curve.entry.heading_residual * degrees, "toleranceLdu": IDENTIFY_ACCEPTED_LDU,
            "fieldSearch": { "bestResidualLdu": curve.entry.residual, "solutionCount": 1 },
            "fieldCertified": true, "coefficients": encode(&ZERO),
        }),
        json!({
            "marker": MARKER, "xStuds": at.x, "zStuds": at.z,
            "headingSteps": normalize_heading(exit.heading) as f64,
            "headingResidualDegrees": curve.exit.heading_residual * degrees, "toleranceLdu": IDENTIFY_ACCEPTED_LDU,
            "fieldSearch": { "bestResidualLdu": curve.exit.residual, "solutionCount": solutions },
            "fieldCertified": true, "coefficients": encode(&exit.position),
        }),
    ];
    let inward =
        half_steps(atan2(-curve.entry.outward.z, -curve.entry.outward.x)) * step_radians() / 2.0;
    (ends, relative, inward)
}

const IDENTITY: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn y_up(m: &[f64; 12]) -> [f64; 12] {
    [
        m[0], m[1], -m[2], m[3], m[4], m[5], -m[6], -m[7], -m[8], -m[9], m[10], -m[11],
    ]
}

fn compose_affine(outer: &[f64; 12], inner: &[f64; 12]) -> [f64; 12] {
    let mut out = [0.0; 12];
    for row in 0..3 {
        for column in 0..4 {
            out[row * 4 + column] = (0..3)
                .map(|k| outer[row * 4 + k] * inner[k * 4 + column])
                .sum::<f64>()
                + if column == 3 { outer[row * 4 + 3] } else { 0.0 };
        }
    }
    out
}

impl<L: Library> JointReader<'_, L> {
    fn nested_curves(
        &mut self,
        owner: &str,
        outer: [f64; 12],
        depth: usize,
        out: &mut Vec<(String, [f64; 12])>,
    ) {
        if depth > 16 {
            return;
        }
        for (child, local) in self.children(owner) {
            let world = compose_affine(&outer, &local);
            if self.curve(&child).is_some() {
                out.push((child, world));
            } else {
                self.nested_curves(&child, world, depth + 1, out);
            }
        }
    }

    fn curves_inside(&mut self, owner: &str) -> Vec<(String, [f64; 12])> {
        let mut out = Vec::new();
        self.nested_curves(owner, IDENTITY, 0, &mut out);
        out
    }

    fn merge_curves(&mut self, owner: &str, current: &Value) -> Value {
        let mut merged = current.as_array().cloned().unwrap_or_default();
        if self.curve(owner).is_some() {
            return Value::Array(merged);
        }
        for curve in self.placed_curves(owner) {
            if !merged.iter().any(|known| same_placement(known, &curve)) {
                merged.push(curve);
            }
        }
        Value::Array(merged)
    }

    fn loose_rail(&mut self, part: &str) -> bool {
        self.curve(part).is_none() && loose_rail_of(&mut self.trees, part, &self.bands)
    }

    fn paired_curve(
        &mut self,
        a: &(String, [f64; 12]),
        b: &(String, [f64; 12]),
    ) -> Option<RailCurve> {
        let frame = a.1;
        let inverse = [
            frame[0], frame[4], frame[8], 0.0, frame[1], frame[5], frame[9], 0.0, frame[2],
            frame[6], frame[10], 0.0,
        ];
        let inverse = {
            let mut inverse = inverse;
            inverse[3] = -(inverse[0] * frame[3] + inverse[1] * frame[7] + inverse[2] * frame[11]);
            inverse[7] = -(inverse[4] * frame[3] + inverse[5] * frame[7] + inverse[6] * frame[11]);
            inverse[11] =
                -(inverse[8] * frame[3] + inverse[9] * frame[7] + inverse[10] * frame[11]);
            inverse
        };
        let line = |(part, m): &(String, [f64; 12])| {
            let m = compose_affine(&inverse, m);
            format!(
                "1 16 {} {} {} {} {} {} {} {} {} {} {} {} {}.dat",
                m[3], m[7], m[11], m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10], part
            )
        };
        let library = PairLibrary {
            library: self.library,
            pair: format!("0 Loose rail pair\n{}\n{}\n", line(a), line(b)),
        };
        let mut trees = TreeLibrary::new(&library);
        let mut curve = rail_curve_of(&mut trees, PAIR_FILE, &self.bands)
            .or_else(|| rail_straight_of(&mut trees, PAIR_FILE, &self.bands))?;
        let shift = |at: &mut crate::rail_joints::Plan| {
            let (x, z) = (at.x, at.z);
            at.x = frame[0] * x + frame[2] * z + frame[3];
            at.z = frame[8] * x + frame[10] * z + frame[11];
        };
        let turn_way = |at: &mut crate::rail_joints::Plan| {
            let (x, z) = (at.x, at.z);
            at.x = frame[0] * x + frame[2] * z;
            at.z = frame[8] * x + frame[10] * z;
        };
        shift(&mut curve.centre);
        for joint in [&mut curve.entry, &mut curve.exit] {
            shift(&mut joint.at);
            shift(&mut joint.face[0]);
            shift(&mut joint.face[1]);
            turn_way(&mut joint.outward);
        }
        Some(curve)
    }

    fn carrier_curve(
        &mut self,
        catalog: &[Carrier],
        pair: &RailCurve,
    ) -> Option<(String, RailCurve)> {
        catalog.iter().find_map(|carrier| {
            if !carrier.matches(pair) {
                return None;
            }
            let part = &carrier.part;
            let curve = if pair.turn == 0 {
                self.straight(part)?
            } else {
                self.curve(part)?
            };
            let same_colors = curve.rail_colors == pair.rail_colors
                || curve.rail_colors == [pair.rail_colors[1], pair.rail_colors[0]];
            (curve.radius_studs == pair.radius_studs
                && curve.turn.abs() == pair.turn.abs()
                && same_colors
                && (pair.turn != 0
                    || (brick_math::trig::planar_length(
                        curve.exit.at.x - curve.entry.at.x,
                        curve.exit.at.z - curve.entry.at.z,
                    ) - brick_math::trig::planar_length(
                        pair.exit.at.x - pair.entry.at.x,
                        pair.exit.at.z - pair.entry.at.z,
                    ))
                    .abs()
                        <= IDENTIFY_ACCEPTED_LDU))
                .then(|| (bare(part).to_string(), curve))
        })
    }

    fn model_pairs(&mut self, model: &str, catalog: &[Carrier]) -> (Vec<Value>, Option<String>) {
        let Some(source) = self.library.source(&format!("parts/{}.dat", bare(model))) else {
            return (Vec::new(), None);
        };
        let instances: Vec<(String, [f64; 12])> = parse_exact(source)
            .lines
            .iter()
            .filter_map(|line| match line {
                Line::Subfile {
                    reference, matrix, ..
                } => Some((bare(&reference.to_lowercase()).to_string(), matrix.m)),
                _ => None,
            })
            .collect();
        let loose: Vec<usize> = (0..instances.len())
            .filter(|&index| self.loose_rail(&instances[index].0))
            .collect();
        if loose.is_empty() {
            return (Vec::new(), None);
        }
        let mut used = vec![false; instances.len()];
        let mut out = Vec::new();
        let mut refusal = None;
        for (k, &i) in loose.iter().enumerate() {
            if used[i] {
                continue;
            }
            for &j in &loose[k + 1..] {
                if used[j] {
                    continue;
                }
                let (a, b) = (&instances[i].1, &instances[j].1);
                let apart = brick_math::trig::planar_length(a[3] - b[3], a[11] - b[11]);
                if (a[7] - b[7]).abs() > IDENTIFY_ACCEPTED_LDU || apart > self.bands_reach() * 2.0 {
                    continue;
                }
                let Some(pair) = self.paired_curve(&instances[i], &instances[j]) else {
                    continue;
                };
                let Some((carrier, curve)) = self.carrier_curve(catalog, &pair) else {
                    continue;
                };
                let matrix = match curve_placement(&pair, &curve, a[7]) {
                    Placement::Placed(matrix) => matrix,
                    Placement::OffLattice => {
                        refusal = Some(OFF_LATTICE.to_string());
                        continue;
                    }
                };
                used[i] = true;
                used[j] = true;
                out.push(json!({
                    "part": carrier,
                    "matrix": y_up(&matrix).iter().map(|v| decimal(*v)).collect::<Vec<_>>(),
                    "rails": [i, j],
                }));
                break;
            }
        }
        (out, refusal)
    }

    fn bands_reach(&self) -> f64 {
        self.bands
            .profiles
            .iter()
            .map(|profile| 2.0 * profile.outer)
            .fold(0.0, f64::max)
    }

    fn placed_curves(&mut self, owner: &str) -> Vec<Value> {
        self.curves_inside(owner)
            .into_iter()
            .map(|(child, m)| {
                json!({ "part": child, "matrix": y_up(&m).iter().map(|v| decimal(*v)).collect::<Vec<_>>() })
            })
            .collect()
    }
}

const HALF_STUD_LDU: f64 = STUD_LDU as f64 / 2.0;
const OFF_LATTICE: &str = "loose rail pair is off the half-stud lattice";

enum Placement {
    Placed([f64; 12]),
    OffLattice,
}

fn half_stud_lattice(x: f64, z: f64, half: i64) -> Option<Cyclotomic> {
    let angle = half as f64 * step_radians() / 2.0;
    let (cosine, sine) = (cos(angle), sin(angle));
    let along = (x * cosine + z * sine) / HALF_STUD_LDU;
    let across = (-x * sine + z * cosine) / HALF_STUD_LDU;
    let whole_along = js_round(along);
    let whole_across = js_round(across);
    let found = find_representation(
        along - whole_along,
        across - whole_across,
        IDENTIFY_ACCEPTED_LDU / HALF_STUD_LDU,
    )?;
    let mut whole = ZERO;
    whole[0] = whole_along as i64;
    whole[4] = whole_across as i64;
    let coefficients = add(&whole, &found.coefficients);
    let mut point = Cyclotomic::zero();
    for (k, coefficient) in coefficients.iter().enumerate() {
        let term = Cyclotomic::integer(*coefficient * (STUD_LDU as i64 / 2))
            .mul(&Cyclotomic::zeta(2 * k as i64 + half));
        point = point.add(&term);
    }
    ((point.real().to_f64() - x).abs() <= IDENTIFY_ACCEPTED_LDU
        && (point.imaginary().to_f64() - z).abs() <= IDENTIFY_ACCEPTED_LDU)
        .then_some(point)
}

fn lattice_candidates(at: crate::rail_joints::Plan) -> Vec<(i64, Cyclotomic)> {
    (0..2)
        .filter_map(|half| half_stud_lattice(at.x, at.z, half).map(|point| (half, point)))
        .collect()
}

fn heading_half_steps(way: crate::rail_joints::Plan) -> Option<i64> {
    let length = brick_math::trig::planar_length(way.x, way.z);
    if length == 0.0 {
        return None;
    }
    let steps = crate::subplacements::nearest_half_step(way.x / length, way.z / length);
    let exact = Cyclotomic::zeta(steps);
    ((exact.real().to_f64() - way.x / length).abs() * HALF_STUD_LDU <= IDENTIFY_ACCEPTED_LDU
        && (exact.imaginary().to_f64() - way.z / length).abs() * HALF_STUD_LDU
            <= IDENTIFY_ACCEPTED_LDU)
        .then_some(steps)
}

fn exact_ldu(value: &Cyclotomic) -> f64 {
    let coefficients = value.coefficients();
    if coefficients[1..]
        .iter()
        .all(|c| c.sign() == std::cmp::Ordering::Equal)
    {
        coefficients[0].to_f64()
    } else {
        value.to_f64()
    }
}

fn turn_matrix(half_steps: i64) -> (f64, f64) {
    match half_steps.rem_euclid(32) {
        0 => (1.0, 0.0),
        8 => (0.0, 1.0),
        16 => (-1.0, 0.0),
        24 => (0.0, -1.0),
        other => (
            Cyclotomic::cosine(other).to_f64(),
            Cyclotomic::sine(other).to_f64(),
        ),
    }
}

fn curve_placement(pair: &RailCurve, carrier: &RailCurve, y: f64) -> Placement {
    let joints = [&pair.entry, &pair.exit, &carrier.entry, &carrier.exit];
    let headings = joints.map(|joint| heading_half_steps(joint.outward));
    let [Some(pair_entry_h), Some(pair_exit_h), Some(carrier_entry_h), Some(_)] = headings else {
        return Placement::OffLattice;
    };
    let candidates = joints.map(|joint| lattice_candidates(joint.at));
    if candidates.iter().any(Vec::is_empty) {
        return Placement::OffLattice;
    }
    let mut placed: Vec<[f64; 12]> = Vec::new();
    let mut origins: Vec<Cyclotomic> = Vec::new();
    for (from_index, to_index, from_heading) in [(0, 1, pair_entry_h), (1, 0, pair_exit_h)] {
        let turn = (from_heading - carrier_entry_h).rem_euclid(32);
        let rotation = Cyclotomic::zeta(turn);
        for (_, from) in &candidates[from_index] {
            for (_, carrier_entry) in &candidates[2] {
                let origin = from.sub(&carrier_entry.mul(&rotation));
                for (_, carrier_exit) in &candidates[3] {
                    let exit = origin.add(&carrier_exit.mul(&rotation));
                    if !candidates[to_index].iter().any(|(_, to)| *to == exit) {
                        continue;
                    }
                    let (cosine, sine) = turn_matrix(turn);
                    let matrix = [
                        cosine,
                        0.0,
                        -sine,
                        exact_ldu(&origin.real()),
                        0.0,
                        1.0,
                        0.0,
                        y,
                        sine,
                        0.0,
                        cosine,
                        exact_ldu(&origin.imaginary()),
                    ];
                    if !placed.contains(&matrix) {
                        placed.push(matrix);
                        origins.push(origin.clone());
                    }
                }
            }
        }
    }
    let Some(first) = placed.first().copied() else {
        return Placement::OffLattice;
    };
    let same_origin = placed
        .iter()
        .all(|matrix| matrix[3] == first[3] && matrix[11] == first[11]);
    if same_origin {
        return Placement::Placed(first);
    }
    let complexity = |origin: &Cyclotomic| {
        let coefficients = origin.coefficients();
        let terms = coefficients
            .iter()
            .filter(|coefficient| coefficient.sign() != std::cmp::Ordering::Equal)
            .count();
        let norm: BigInt = coefficients
            .iter()
            .map(|coefficient| {
                let numerator = coefficient.numerator();
                if numerator.sign() == num_bigint::Sign::Minus {
                    -numerator
                } else {
                    numerator.clone()
                }
            })
            .sum();
        (terms, norm)
    };
    let Some(least) = origins.iter().map(complexity).min() else {
        return Placement::OffLattice;
    };
    let mut simplest = placed
        .iter()
        .zip(&origins)
        .filter(|(_, origin)| complexity(origin) == least);
    let Some((&chosen, origin)) = simplest.next() else {
        return Placement::OffLattice;
    };
    if simplest.any(|(_, other)| other != origin) {
        return Placement::OffLattice;
    }
    let nearby = placed.iter().all(|matrix| {
        (matrix[3] - chosen[3]).abs() <= IDENTIFY_ACCEPTED_LDU
            && (matrix[11] - chosen[11]).abs() <= IDENTIFY_ACCEPTED_LDU
    });
    if nearby {
        Placement::Placed(chosen)
    } else {
        Placement::OffLattice
    }
}

fn same_placement(a: &Value, b: &Value) -> bool {
    let part = |row: &Value| {
        row["part"]
            .as_str()
            .map(|part| bare(part.strip_prefix("ldraw:").unwrap_or(part)).to_lowercase())
    };
    let entries = |row: &Value| -> Option<Vec<f64>> {
        row["matrix"]
            .as_array()?
            .iter()
            .map(|value| value.as_str()?.parse::<f64>().ok().or(value.as_f64()))
            .collect()
    };
    part(a) == part(b)
        && matches!((entries(a), entries(b)), (Some(x), Some(y))
            if x.len() == y.len() && x.iter().zip(&y).all(|(p, q)| (p - q).abs() <= 1e-9))
}

struct Carrier {
    part: String,
    recorded: Option<RecordedCarrier>,
}

struct RecordedCarrier {
    radius_studs: i64,
    turn: i64,
    straight_studs: Option<i64>,
    rail_colors: Vec<Option<u32>>,
}

impl Carrier {
    fn matches(&self, pair: &RailCurve) -> bool {
        let Some(recorded) = &self.recorded else {
            return true;
        };
        if recorded.radius_studs != pair.radius_studs || recorded.turn.abs() != pair.turn.abs() {
            return false;
        }
        let colors: Vec<Option<u32>> = recorded.rail_colors.clone();
        let same_colors = colors.len() == 2
            && (colors == pair.rail_colors || colors == [pair.rail_colors[1], pair.rail_colors[0]]);
        if !same_colors {
            return false;
        }
        if pair.turn != 0 {
            return true;
        }
        let Some(studs) = recorded.straight_studs else {
            return false;
        };
        let length = brick_math::trig::planar_length(
            pair.exit.at.x - pair.entry.at.x,
            pair.exit.at.z - pair.entry.at.z,
        );
        (studs as f64 * f64::from(STUD_LDU) - length).abs() <= IDENTIFY_ACCEPTED_LDU
    }
}

fn carriers(request: &Value) -> Vec<Carrier> {
    if let Some(recorded) = request["catalogCarriers"].as_array() {
        return recorded
            .iter()
            .filter_map(|carrier| {
                let part = carrier["part"].as_str()?.to_string();
                let kind = carrier["kind"].as_str()?;
                if (kind != "curve" && kind != "straight")
                    || carrier["railJoint"].as_bool() != Some(true)
                {
                    return None;
                }
                let turn = carrier["turnSteps"].as_i64().unwrap_or(0);
                let radius_studs = if turn == 0 {
                    0
                } else {
                    carrier["radiusStuds"].as_i64()?
                };
                let rail_colors = carrier["railColors"]
                    .as_array()?
                    .iter()
                    .map(|color| color.as_u64().map(|color| color as u32))
                    .collect();
                Some(Carrier {
                    part,
                    recorded: Some(RecordedCarrier {
                        radius_studs,
                        turn,
                        straight_studs: carrier["straightStuds"].as_i64(),
                        rail_colors,
                    }),
                })
            })
            .collect();
    }
    parts(request, "catalogParts")
        .into_iter()
        .map(|part| Carrier {
            part,
            recorded: None,
        })
        .collect()
}

fn parts(request: &Value, key: &str) -> Vec<String> {
    request[key]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn contacts(request: &Value) -> Vec<u32> {
    request["contactColors"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_u64)
                .map(|c| c as u32)
                .collect()
        })
        .unwrap_or_default()
}

pub fn without_models(request: &Value) -> Value {
    let mut asked = request.clone();
    if request["op"].as_str() == Some("import-pieces") {
        let kept: Vec<String> = parts(request, "parts")
            .into_iter()
            .filter(|part| !bare(part).starts_with(MODEL_PREFIX))
            .collect();
        asked["parts"] = json!(kept);
    }
    asked
}

pub fn without_joint_curves<L: Library>(
    request: &Value,
    library: &L,
    failed: &str,
) -> Option<Value> {
    if request["op"].as_str() != Some("catalog") {
        return None;
    }
    let bands = rail_bands(request);
    let measured = !bands.profiles.is_empty();
    let mut reader = JointReader::new(library, bands);
    let listed = parts(request, "parts");
    let kept: Vec<String> = listed
        .iter()
        .filter(|part| {
            !(failed.starts_with(&format!("{part}: "))
                && (!measured || reader.curve(part).is_some()))
        })
        .cloned()
        .collect();
    if kept.len() == listed.len() {
        return None;
    }
    let mut stripped = request.clone();
    stripped["parts"] = json!(kept);
    Some(stripped)
}

pub fn recovered_joint_curves<L: Library>(
    request: &Value,
    asked: &Value,
    reply: &Value,
    library: &L,
) -> bool {
    let mut bands = rail_bands(request);
    if bands.profiles.is_empty() {
        bands = rail_bands(reply);
    }
    let mut reader = JointReader::new(library, bands);
    let kept = parts(asked, "parts");
    parts(request, "parts")
        .iter()
        .filter(|part| !kept.contains(part))
        .all(|part| reader.curve(part).is_some())
}

pub fn gate_probe<L: Library>(request: &Value, library: &L) -> Option<Value> {
    if request["op"].as_str() != Some("import-pieces") {
        return None;
    }
    let listed = parts(request, "parts");
    let rails = reply_rails(request);
    let mut reader = JointReader::new(library, rail_bands(request));
    let identified = listed.iter().any(|part| {
        !bare(part).starts_with(MODEL_PREFIX)
            && reader.curve(part).is_some_and(|curve| {
                measured_rail(&rails, &heads_against(&curve, &rails)).is_some()
            })
    });
    if !identified {
        return None;
    }
    let missing: Vec<String> = parts(request, "catalogParts")
        .into_iter()
        .filter(|part| !listed.contains(part))
        .collect();
    if missing.is_empty() {
        return None;
    }
    let mut probe = request.clone();
    probe["parts"] = json!(missing);
    Some(probe)
}

pub type WheelsetRides<'a> = &'a dyn Fn(Value) -> Result<Value, String>;

fn pool_riders(request: &Value, heads: &Value, rides: WheelsetRides<'_>) -> Value {
    let riders: Vec<usize> = request["wheelsets"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter(|(_, pool)| {
            let Some(wheelset) = pool["wheelset"].as_u64() else {
                return false;
            };
            rides(json!({ "surfaces": pool["surfaces"], "heads": [heads] })).is_ok_and(|reply| {
                reply["wheelsets"]
                    .get(wheelset as usize)
                    .and_then(|riding| riding["contacts"].get(0))
                    .is_some_and(|contact| !contact.is_null())
            })
        })
        .map(|(index, _)| index)
        .collect();
    json!(riders)
}

fn outward(heads: &Heads) -> Value {
    let bands: Vec<Value> = heads
        .bands
        .iter()
        .filter(|[from, _]| *from > 0.0)
        .map(|[from, to]| json!({ "inner": rational(*from), "outer": rational(*to) }))
        .collect();
    json!({ "bands": bands })
}

pub fn complete<L: Library>(
    request: &Value,
    reply: Value,
    probe: Option<&Value>,
    library: &L,
    rides: WheelsetRides<'_>,
) -> Value {
    let mut bands = rail_bands(request);
    if bands.profiles.is_empty() {
        let mut measured = rail_bands(&reply);
        measured.subplacements = bands.subplacements.clone();
        bands = measured;
    }
    let found = bands.subplacements.found.clone();
    let identifying = bands.subplacements.identify;
    let reader = JointReader::new(library, bands);
    let mut reply = complete_identified(request, reply, probe, &rides, reader);
    if identifying {
        crate::subplacements::report_identified(&mut reply, &found.borrow());
    }
    crate::subplacements::report_refusals(&mut reply);
    reply
}

fn complete_identified<L: Library>(
    request: &Value,
    reply: Value,
    probe: Option<&Value>,
    rides: &WheelsetRides<'_>,
    reader: JointReader<'_, L>,
) -> Value {
    match request["op"].as_str() {
        Some("ends") => reader.ends(reply),
        Some("gate-candidates") => reader.gate(reply),
        Some("catalog") => reader.catalog(request, reply),
        Some("library-survey") => reader.survey(request, reply),
        Some("import-pieces") => reader.import(request, reply, probe, &|heads| {
            pool_riders(request, heads, rides)
        }),
        _ => reply,
    }
}

impl<L: Library> JointReader<'_, L> {
    fn ends(mut self, mut reply: Value) -> Value {
        if let Some(rows) = reply.as_array_mut() {
            for row in rows {
                let Some(part) = row["part"].as_str().map(str::to_string) else {
                    continue;
                };
                let Some(curve) = self.curve(&part) else {
                    continue;
                };
                let (ends, relative, inward) = ends_row(&curve);
                row["ends"] = json!(ends);
                row["relative"] = json!(relative);
                row["entryInward"] = json!(inward);
            }
        }
        reply
    }

    fn gate(mut self, mut reply: Value) -> Value {
        if let Some(rows) = reply.as_array_mut() {
            for row in rows {
                if row.get("namespace").is_some() {
                    continue;
                }
                let Some(part) = row["part"].as_str().map(str::to_string) else {
                    continue;
                };
                let Some(curve) = self.curve(&part) else {
                    continue;
                };
                let bands = band_pairs(&heads(&curve));
                row["ends"] = json!([bands.clone(), bands]);
            }
        }
        reply
    }

    fn system_for(reply: &Value, heads: &Heads, color: Option<u32>) -> Option<String> {
        reply["pieces"].as_array()?.iter().find_map(|piece| {
            if piece["kind"].as_str() != Some("straight") {
                return None;
            }
            let connector = piece["connectors"].get(0)?;
            let rail = &piece["checks"][0]["rail"];
            let bands = rail["bands"].as_array()?;
            let value = |v: &Value| {
                let n: f64 = v["numerator"].as_str()?.parse().ok()?;
                let d: f64 = v["denominator"].as_str()?.parse().ok()?;
                Some(n / d)
            };
            let same = bands.len() == 2
                && bands.iter().zip(heads.bands).all(|(band, ours)| {
                    matches!((value(&band[0]), value(&band[1])), (Some(f), Some(t))
                        if (f - ours[0]).abs() <= IDENTIFY_ACCEPTED_LDU && (t - ours[1]).abs() <= IDENTIFY_ACCEPTED_LDU)
                });
            let same_power = connector["railColor"].as_u64() == color.map(u64::from);
            (same && same_power).then(|| piece["system"].as_str().unwrap_or_default().to_string())
        })
    }

    fn catalog_piece(
        &mut self,
        part: &str,
        curve: &RailCurve,
        rails: &Value,
        contacts: &[u32],
        system: &str,
    ) -> Value {
        let heads = heads_against(curve, rails);
        let rail = measured_rail(rails, &heads);
        let color = self.contact(part, contacts).or(curve.rail_colors[0]);
        json!({
            "part": part,
            "title": self.title(part),
            "kind": "curve",
            "system": system,
            "certified": rail.is_some(),
            "connectors": connector_rows(curve, rail.is_some(), rail.as_deref(), color, false),
            "routes": [route(curve, true)],
            "size": size(curve),
            "partFrame": part_frame(curve),
            "railTopY": decimal(curve.rail_top_y),
            "form": null,
            "checks": [
                check(curve, false, rail.as_deref(), color, &heads),
                check(curve, true, rail.as_deref(), color, &heads),
            ],
        })
    }

    fn catalog(mut self, request: &Value, mut reply: Value) -> Value {
        let rails = reply["rails"].clone();
        let contacts = contacts(request);
        for part in parts(request, "parts") {
            let Some(curve) = self.curve(&part) else {
                continue;
            };
            let heads = heads_against(&curve, &rails);
            let color = self.contact(&part, &contacts).or(curve.rail_colors[0]);
            let existing = reply["pieces"].as_array().and_then(|pieces| {
                pieces
                    .iter()
                    .position(|piece| piece["part"].as_str() == Some(part.as_str()))
            });
            if let Some(index) = existing {
                if reply["pieces"][index]["certified"].as_bool() == Some(true) {
                    continue;
                }
                let system = reply["pieces"][index]["system"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let straight = Self::system_for(&reply, &heads, color);
                let joined = straight.filter(|candidate| *candidate != system);
                let measured = reply["pieces"][index]["checks"].clone();
                let mut piece = self.catalog_piece(
                    &part,
                    &curve,
                    &rails,
                    &contacts,
                    joined.as_deref().unwrap_or(&system),
                );
                if let (Some(checks), Some(kept)) =
                    (piece["checks"].as_array_mut(), measured.as_array())
                {
                    for (check, old) in checks.iter_mut().zip(kept) {
                        if old["rail"]["bands"].is_array() {
                            check["rail"] = old["rail"].clone();
                            check["section"] = old["section"].clone();
                        }
                    }
                }
                reply["pieces"][index] = piece;
                if let Some(joined) = joined {
                    Self::move_system(&mut reply, &part, &system, &joined);
                }
                continue;
            }
            let system = Self::system_for(&reply, &heads, color).unwrap_or_else(|| part.clone());
            let piece = self.catalog_piece(&part, &curve, &rails, &contacts, &system);
            if let Some(pieces) = reply["pieces"].as_array_mut() {
                pieces.push(piece);
            }
            Self::add_system(&mut reply, &part, &system);
        }
        let order = parts(request, "parts");
        let mut marked = Vec::new();
        for part in &order {
            let kind = reply["pieces"]
                .as_array()
                .and_then(|pieces| {
                    pieces
                        .iter()
                        .find(|piece| piece["part"].as_str() == Some(part.as_str()))
                })
                .and_then(|piece| piece["kind"].as_str());
            let carrier = match kind {
                Some("curve") => self.curve(part).is_some(),
                Some("straight") => self.straight(part).is_some(),
                _ => false,
            };
            if carrier {
                marked.push(part.clone());
            }
        }
        if let Some(pieces) = reply["pieces"].as_array_mut() {
            for piece in pieces.iter_mut() {
                if piece["part"]
                    .as_str()
                    .is_some_and(|part| marked.iter().any(|known| known == part))
                {
                    piece["railJoint"] = json!(true);
                }
            }
            pieces.sort_by_key(|piece| {
                order
                    .iter()
                    .position(|part| piece["part"].as_str() == Some(part.as_str()))
                    .unwrap_or(usize::MAX)
            });
        }
        reply
    }

    fn add_system(reply: &mut Value, part: &str, system: &str) {
        let Some(classes) = reply["systems"]["classes"].as_array_mut() else {
            return;
        };
        match classes
            .iter_mut()
            .find(|class| class["system"].as_str() == Some(system))
        {
            Some(class) => {
                if let Some(members) = class["pieces"].as_array_mut() {
                    members.push(json!(part));
                }
            }
            None => classes.push(json!({
                "system": system,
                "namedAfter": "its first piece, having no straight",
                "pieces": [part],
            })),
        }
    }

    fn move_system(reply: &mut Value, part: &str, from: &str, to: &str) {
        if let Some(classes) = reply["systems"]["classes"].as_array_mut() {
            for class in classes.iter_mut() {
                if let Some(members) = class["pieces"].as_array_mut() {
                    members.retain(|member| member.as_str() != Some(part));
                }
            }
            classes.retain(|class| {
                class["system"].as_str() != Some(from)
                    || class["pieces"].as_array().is_some_and(|m| !m.is_empty())
            });
        }
        Self::add_system(reply, part, to);
    }

    fn survey(mut self, request: &Value, mut reply: Value) -> Value {
        let Some(rows) = reply.as_array().cloned() else {
            return reply;
        };
        let mut rows = rows;
        for part in parts(request, "parts") {
            let known = rows
                .iter()
                .position(|row| row["part"].as_str() == Some(part.as_str()));
            let placed = self.placed_curves(&part);
            match known {
                Some(index) => {
                    if self.loose_rail(&part) {
                        rows[index]["looseRail"] = json!(true);
                    }
                    if self.curve(&part).is_some() {
                        rows[index]["placed"] = json!([]);
                        rows[index]["faceEnds"] = json!(2);
                    } else {
                        let current = rows[index]["placed"].clone();
                        let merged = self.merge_curves(&part, &current);
                        if merged.as_array().is_some_and(|list| !list.is_empty()) {
                            rows[index]["placed"] = merged;
                        }
                    }
                }
                None => {
                    if !placed.is_empty() {
                        let placed = Value::Array(placed);
                        rows.push(json!({ "part": part, "faceEnds": 0, "placed": placed }));
                    } else if self.curve(&part).is_some() {
                        rows.push(json!({ "part": part, "faceEnds": 2, "placed": [] }));
                    } else if self.loose_rail(&part) {
                        rows.push(
                            json!({ "part": part, "faceEnds": 0, "placed": [], "looseRail": true }),
                        );
                    }
                }
            }
        }
        let order = parts(request, "parts");
        rows.sort_by_key(|row| {
            order
                .iter()
                .position(|part| row["part"].as_str() == Some(part.as_str()))
                .unwrap_or(usize::MAX)
        });
        *reply.as_array_mut().expect("survey rows") = rows;
        reply
    }

    fn import(
        mut self,
        request: &Value,
        mut reply: Value,
        probe: Option<&Value>,
        riders: &dyn Fn(&Value) -> Value,
    ) -> Value {
        let known = reply.clone();
        let probe = Some(Value::Array(
            known
                .as_array()
                .into_iter()
                .flatten()
                .chain(probe.and_then(Value::as_array).into_iter().flatten())
                .cloned()
                .collect(),
        ));
        let probe = probe.as_ref();
        let rails = reply_rails(request);
        let contacts = contacts(request);
        let Some(rows) = reply.as_array_mut() else {
            return reply;
        };
        for model in parts(request, "parts") {
            if bare(&model).starts_with(MODEL_PREFIX) {
                let catalog = carriers(request);
                let (placed, refusal) = self.model_pairs(&model, &catalog);
                let mut row = json!({ "part": model, "faceEnds": 0, "gate": [], "placed": placed });
                if let Some(refusal) = refusal {
                    row["refusal"] = json!(refusal);
                }
                rows.push(row);
            }
        }
        for row in rows.iter_mut() {
            let Some(part) = row["part"].as_str().map(str::to_string) else {
                continue;
            };
            if bare(&part).starts_with(MODEL_PREFIX) || bare(&part).starts_with(PAIR_FILE) {
                continue;
            }
            if self.loose_rail(&part) {
                row["looseRail"] = json!(true);
            }
            if self.curve(&part).is_some() {
                row["placed"] = json!([]);
            } else if row["placed"]
                .as_array()
                .is_some_and(|list| !list.is_empty())
            {
                let current = row["placed"].clone();
                row["placed"] = self.merge_curves(&part, &current);
                continue;
            }
            let placed = if self.curve(&part).is_some() {
                Vec::new()
            } else {
                self.placed_curves(&part)
            };
            if !placed.is_empty() {
                row["placed"] = Value::Array(placed);
                if let Some(map) = row.as_object_mut() {
                    map.remove("piece");
                    map.remove("system");
                    map.remove("refusal");
                    map.remove("measuredEnds");
                }
                row["gate"] = json!([]);
                continue;
            }
            let Some(curve) = self.curve(&part) else {
                continue;
            };
            let heads = heads_against(&curve, &rails);
            let rail = measured_rail(&rails, &heads);
            let color = self.contact(&part, &contacts).or(curve.rail_colors[0]);
            let found = probe.and_then(|probe| Self::riders_of(probe, &rails, &heads, color));
            let carrier = found
                .as_ref()
                .map(|(_, carrier)| carrier.clone())
                .unwrap_or_else(|| part.clone());
            let own = riders(&outward(&heads));
            let gate = if own.as_array().is_some_and(|list| !list.is_empty()) {
                json!({ "riders": own, "reason": null })
            } else {
                json!({
                    "riders": [],
                    "reason": "no railway wheelset of the pool rides its rail heads",
                })
            };
            row["faceEnds"] = json!(2);
            row["gate"] = json!([gate.clone(), gate]);
            if let Some(map) = row.as_object_mut() {
                map.remove("refusal");
                map.remove("measuredEnds");
            }
            row["piece"] = json!({
                "title": self.title(&part),
                "kind": "curve",
                "status": "unverified",
                "connectors": connector_rows(&curve, false, rail.as_deref(), color, true),
                "routes": [route(&curve, false)],
                "size": size(&curve),
                "partFrame": part_frame(&curve),
                "railTopY": decimal(curve.rail_top_y),
            });
            let system = if found.is_some() {
                json!({ "catalog": carrier })
            } else {
                json!({ "own": carrier })
            };
            row["system"] = system;
        }
        outline_pieces(&mut self.trees, rows);
        reply
    }
}

impl<L: Library> JointReader<'_, L> {
    fn riders_of(
        probe: &Value,
        rails: &Value,
        heads: &Heads,
        color: Option<u32>,
    ) -> Option<(Value, String)> {
        probe.as_array()?.iter().find_map(|row| {
            let piece = row.get("piece")?;
            if piece["kind"].as_str() != Some("straight") {
                return None;
            }
            let connector = piece["connectors"].get(0)?;
            let rail = connector["railPart"].as_str()?;
            let measured = measured_rail(rails, heads)?;
            let same_rail = rail_bands_equal(rails, rail, &measured);
            let same_power = connector["railColor"].as_u64() == color.map(u64::from);
            if !same_rail || !same_power {
                return None;
            }
            let riders = row["gate"].get(0)?["riders"].clone();
            if riders.as_array().is_none_or(Vec::is_empty) {
                return None;
            }
            let carrier = row["system"]["catalog"].as_str()?.to_string();
            Some((riders, carrier))
        })
    }
}

fn rail_bands_equal(rails: &Value, a: &str, b: &str) -> bool {
    let find = |name: &str| {
        rails
            .as_array()?
            .iter()
            .find(|rail| rail["part"].as_str().map(bare) == Some(bare(name)))
            .map(|rail| rail["railHeads"].clone())
    };
    matches!((find(a), find(b)), (Some(x), Some(y)) if x == y)
}

fn reply_rails(request: &Value) -> Value {
    let rails: Vec<Value> = request["rails"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|rail| {
            let heads: Vec<Value> = rail["heads"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|band| json!({ "from": band[0], "to": band[1] }))
                .collect();
            json!({ "part": rail["part"], "railHeads": heads })
        })
        .collect();
    json!(rails)
}
