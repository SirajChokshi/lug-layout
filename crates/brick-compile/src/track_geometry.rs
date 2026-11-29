use serde_json::{json, Value};

use crate::end_faces::{end_faces_of, find_end_faces, FaceEnd};
use crate::end_rails::{
    end_face_bands, measured_rails, midpoint_of, EndFaceLine, EndRail, MeasuredRail, RailReason,
};
use crate::exact::ExactRational;
use crate::exact_tree::{flat_polygons_of, PlanPoint, TreeLibrary};
use crate::flatten::Library;
use crate::measured_curve::{measure_curve, CurveMeasurement};
use crate::measured_piece::{
    build_measured_curve, measured_curve_faces, MeasuredOutcome, MeasuredReason,
};
use crate::rail_profile::{measure_rail_profile, RailProfile};
use crate::rail_scan::{Interval, RailSection};
use crate::track_ends::{entry_inward_angle, relative_to_entry, EndPose, RelativeEnd};
use crate::track_paths::{FittedPath, Segment};
use crate::track_piece::{build_track_piece, mirror_segment, BuiltPiece, Derivation};
use crate::zeta16::{conjugate, encode, normalize_heading};

fn rational(value: &ExactRational) -> Value {
    json!({ "numerator": value.numerator().to_string(), "denominator": value.denominator().to_string() })
}

fn point(value: &PlanPoint) -> Value {
    json!({ "x": rational(&value.x), "z": rational(&value.z) })
}

fn interval(value: &Interval) -> Value {
    json!([rational(&value.from), rational(&value.to)])
}

fn face_end(value: &FaceEnd) -> Value {
    json!({
        "provenance": value.provenance,
        "x": value.x,
        "z": value.z,
        "outward": value.outward,
        "toleranceLdu": value.tolerance_ldu,
        "face": [point(&value.face[0]), point(&value.face[1])],
        "outwardNormal": point(&value.outward_normal),
    })
}

fn relative_end(value: &RelativeEnd) -> Value {
    json!({
        "marker": value.marker,
        "xStuds": value.x_studs,
        "zStuds": value.z_studs,
        "headingSteps": value.heading_steps,
        "headingResidualDegrees": value.heading_residual_degrees,
        "toleranceLdu": value.tolerance_ldu,
        "fieldSearch": value.field_search.as_ref().map(|field| json!({
            "bestResidualLdu": field.best_residual_ldu,
            "solutionCount": field.solution_count,
        })),
        "fieldCertified": value.field_certified,
        "coefficients": value.coefficients,
    })
}

fn rail_profile(value: &RailProfile) -> Value {
    json!({
        "part": value.part,
        "section": { "x": value.section_x, "z": value.section_z, "across": value.section_across },
        "railTopY": value.rail_top_y,
        "railHeads": value.rail_heads.iter().map(|(from, to)| json!({ "from": from, "to": to })).collect::<Vec<_>>(),
        "railCentreSpacingLdu": value.rail_centre_spacing_ldu,
        "innerGaugeLdu": value.inner_gauge_ldu,
        "innerGaugeMm": value.inner_gauge_mm,
        "railHeadWidthLdu": value.rail_head_width_ldu,
        "trackWidthLdu": value.track_width_ldu,
        "railTopAboveUndersideLdu": value.rail_top_above_underside_ldu,
    })
}

fn end_rail(value: &EndRail) -> Value {
    let reason = match &value.reason {
        RailReason::NoRailHead => json!({ "kind": "no-rail-head" }),
        RailReason::BandCount(count) => json!({ "kind": "band-count", "count": count }),
        RailReason::Identified => json!({ "kind": "identified" }),
        RailReason::Ambiguous(count) => json!({ "kind": "ambiguous", "count": count }),
        RailReason::Unmatched(nearest) => json!({
            "kind": "unmatched",
            "nearest": nearest.as_ref().map(|(part, deviation)| json!({ "part": part, "deviation": rational(deviation) })),
        }),
    };
    json!({
        "railPart": value.rail_part,
        "bands": value.bands.iter().map(interval).collect::<Vec<_>>(),
        "deviation": value.deviation.as_ref().map(rational),
        "reason": reason,
    })
}

fn section(value: &Option<RailSection>) -> Value {
    value.as_ref().map_or(Value::Null, |section| {
        json!({
            "railCentreOffsetLdu": rational(&section.rail_centre_offset),
            "railHalfSpacingLdu": rational(&section.rail_half_spacing),
        })
    })
}

fn segment(value: &Segment) -> Value {
    match value {
        Segment::Straight { length_ldu } => json!({ "kind": "straight", "lengthLdu": length_ldu }),
        Segment::Arc {
            radius_ldu,
            sweep_radians,
        } => json!({ "kind": "arc", "radiusLdu": radius_ldu, "sweepRadians": sweep_radians }),
    }
}

fn fitted(value: &FittedPath) -> Value {
    json!({
        "family": value.family.name(),
        "segments": value.segments.iter().map(|s| segment(&mirror_segment(s))).collect::<Vec<_>>(),
        "lengthLdu": value.length_ldu,
        "railCoverage": [rational(&value.rail_coverage[0]), rational(&value.rail_coverage[1])],
        "rejected": value.rejected.iter().map(|rejected| json!({
            "family": rejected.family.name(),
            "worseRailCoverage": rational(&rejected.worse_rail_coverage),
        })).collect::<Vec<_>>(),
    })
}

fn derivation(value: &Derivation) -> Value {
    match value {
        Derivation::FieldTest => json!({ "kind": "field-test" }),
        Derivation::Reference => json!({ "kind": "reference" }),
        Derivation::ArcFromHelp {
            radius_studs,
            pivot_x,
            pivot_z,
            turn,
        } => {
            json!({ "kind": "arc-from-help", "radiusStuds": radius_studs, "pivotX": pivot_x, "pivotZ": pivot_z, "turn": turn })
        }
    }
}

fn built_piece(value: &BuiltPiece) -> Value {
    json!({
        "part": value.part,
        "title": value.title,
        "kind": value.kind.name(),
        "system": value.system,
        "certified": value.certified,
        "connectors": value.connectors.iter().map(|connector| json!({
            "coefficients": encode(&connector.coefficients),
            "heading": connector.heading,
            "certified": connector.certified,
            "residualLdu": connector.residual_ldu,
            "railPart": connector.rail_part,
        })).collect::<Vec<_>>(),
        "routes": value.routes.iter().map(|route| json!({ "from": route.from, "to": route.to, "path": fitted(&route.path) })).collect::<Vec<_>>(),
        "partFrame": {
            "xLdu": value.part_frame.x_ldu,
            "zLdu": value.part_frame.z_ldu,
            "headingHalfSteps": value.part_frame.heading_half_steps,
        },
        "railTopY": value.rail_top_y,
        "checks": value.checks.iter().map(|check| json!({
            "marker": check.marker,
            "derivation": derivation(&check.derivation),
            "markerResidualLdu": check.marker_residual_ldu,
            "section": section(&check.section),
            "rail": end_rail(&check.rail),
        })).collect::<Vec<_>>(),
    })
}

fn curve_json(value: &CurveMeasurement) -> Value {
    json!({
        "centre": [value.centre.x, value.centre.z],
        "innermostRingLdu": value.innermost_ring_ldu,
        "outermostRingLdu": value.outermost_ring_ldu,
        "rings": value.rings,
        "ringVertices": value.ring_vertices,
        "centrelineRadiusLdu": value.centreline_radius_ldu,
        "mirroredRingPairs": value.mirrored_ring_pairs,
        "endFaceOffsetsLdu": [value.ends[0].face_offset_ldu, value.ends[1].face_offset_ldu],
    })
}

fn measured_outcome(value: &MeasuredOutcome) -> Value {
    let reason = match &value.reason {
        MeasuredReason::NoCentre => json!({ "kind": "no-centre" }),
        MeasuredReason::RadiusNotWhole => json!({ "kind": "radius-not-whole" }),
        MeasuredReason::UnsteppedTurn => json!({ "kind": "unstepped-turn" }),
        MeasuredReason::NeedsThirtyTwo(half_steps) => {
            json!({ "kind": "needs-32", "halfSteps": half_steps })
        }
        MeasuredReason::NoRailPairAtEntry => json!({ "kind": "no-rail-pair-at-entry" }),
        MeasuredReason::NoRailPairAcrossEntry => json!({ "kind": "no-rail-pair-across-entry" }),
        MeasuredReason::Offered => json!({ "kind": "offered" }),
    };
    json!({
        "radiusStuds": value.radius_studs,
        "turn": value.turn,
        "reason": reason,
        "piece": value.piece.as_ref().map(|piece| json!({
            "exitTurn": piece.exit_turn,
            "faceOffsetsLdu": piece.face_offsets_ldu,
            "ends": piece.ends.iter().map(|end| json!({
                "coefficients": encode(&conjugate(&end.position)),
                "heading": normalize_heading(-end.heading),
                "residualLdu": end.residual_ldu,
                "rail": end_rail(&end.rail),
                "section": section(&end.section),
            })).collect::<Vec<_>>(),
            "path": fitted(&piece.path),
            "partFrame": {
                "xLdu": piece.part_frame.x_ldu,
                "zLdu": piece.part_frame.z_ldu,
                "headingHalfSteps": piece.part_frame.heading_half_steps,
            },
            "railTopY": piece.rail_top_y,
        })),
    })
}

fn strings(request: &Value, key: &str) -> Vec<String> {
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

fn title_of(source: &str) -> String {
    let first = source.split('\n').next().unwrap_or("");
    let tokens: Vec<&str> = first.split_whitespace().collect();
    if tokens.first() == Some(&"0") {
        tokens[1..].join(" ")
    } else {
        String::new()
    }
}

fn part_source<'a, L: Library>(library: &'a L, part: &str) -> Option<&'a str> {
    let name = format!("{part}.dat").to_lowercase();
    ["parts", "p"]
        .iter()
        .map(|folder| format!("{folder}/{name}"))
        .chain(std::iter::once(name.clone()))
        .find_map(|path| library.source(&path))
}

struct Geometry<'a, L: Library> {
    library: &'a L,
    trees: TreeLibrary<'a, L>,
}

impl<'a, L: Library> Geometry<'a, L> {
    fn ends(&mut self, part: &str) -> Result<Vec<FaceEnd>, String> {
        find_end_faces(&mut self.trees, part).map_err(|e| e.to_string())
    }

    fn profile(&mut self, part: &str) -> Result<Option<RailProfile>, String> {
        let tree = self
            .trees
            .placement_tree(part, true)
            .map_err(|e| e.to_string())?;
        let flat = flat_polygons_of(&tree);
        let ends = end_faces_of(&tree);
        Ok(measure_rail_profile(part, &tree, &flat, &ends))
    }

    fn piece(&mut self, part: &str, rails: &[MeasuredRail]) -> Result<BuiltPiece, String> {
        let tree = self
            .trees
            .placement_tree(part, true)
            .map_err(|e| e.to_string())?;
        let flat = flat_polygons_of(&tree);
        let ends = end_faces_of(&tree);
        let source = part_source(self.library, part).unwrap_or("");
        build_track_piece(part, source, &title_of(source), &ends, &flat, rails)
    }
}

fn rails_from(profiles: &[RailProfile]) -> Vec<MeasuredRail> {
    measured_rails(
        &profiles
            .iter()
            .map(|profile| (profile.part.clone(), profile.rail_heads.clone()))
            .collect::<Vec<_>>(),
    )
}

fn face_line(end: &FaceEnd) -> EndFaceLine {
    EndFaceLine {
        centre: midpoint_of(&end.face),
        outward: end.outward,
        extremes: end.face.clone(),
    }
}

pub fn reach_track_geometry<L: Library>(request: &Value, library: &L) {
    let mut trees = TreeLibrary::new(library);
    for part in strings(request, "parts") {
        trees.reach(&part, true);
    }
}

pub fn track_geometry<L: Library, V: Library>(
    request: &Value,
    library: &L,
    open_source: &dyn Fn(&Value) -> Result<V, String>,
) -> Result<Value, String> {
    let op = request["op"].as_str().ok_or("a request needs an op")?;
    let mut geometry = Geometry {
        library,
        trees: TreeLibrary::new(library),
    };
    match op {
        "ends" => {
            let rows: Vec<Value> = strings(request, "parts")
                .iter()
                .map(|part| match geometry.ends(part) {
                    Ok(ends) => {
                        let poses: Vec<EndPose> = ends.iter().map(EndPose::from).collect();
                        json!({
                            "part": part,
                            "ends": ends.iter().map(face_end).collect::<Vec<_>>(),
                            "relative": relative_to_entry(&poses).iter().map(relative_end).collect::<Vec<_>>(),
                            "entryInward": poses.first().map(|entry| entry_inward_angle(entry.outward)),
                        })
                    }
                    Err(error) => json!({ "part": part, "error": error }),
                })
                .collect();
            Ok(json!(rows))
        }
        "rail-profiles" => {
            let mut rows = Vec::new();
            for part in strings(request, "parts") {
                rows.push(json!({ "part": part, "profile": geometry.profile(&part)?.as_ref().map(rail_profile) }));
            }
            Ok(json!(rows))
        }
        "gate-candidates" => {
            let mut rows = Vec::new();
            for part in strings(request, "parts") {
                let tree = geometry
                    .trees
                    .placement_tree(&part, true)
                    .map_err(|e| e.to_string())?;
                let ends = end_faces_of(&tree);
                let flat = flat_polygons_of(&tree);
                let bands: Vec<Value> = ends
                    .iter()
                    .map(|end| {
                        json!(end_face_bands(&flat, &face_line(end))
                            .iter()
                            .map(interval)
                            .collect::<Vec<_>>())
                    })
                    .collect();
                rows.push(json!({ "part": part, "ends": bands }));
            }
            for source in request["curves"].as_array().cloned().unwrap_or_default() {
                let vendor_library = open_source(&source)?;
                let mut vendor_trees = TreeLibrary::new(&vendor_library);
                for part in strings(&source, "parts") {
                    let curve = measure_curve(&vendor_library, &part)?;
                    let faces = curve.as_ref().map(measured_curve_faces).unwrap_or_default();
                    let flat = if faces.is_empty() {
                        Vec::new()
                    } else {
                        vendor_trees
                            .flat_polygons(&part)
                            .map_err(|e| e.to_string())?
                    };
                    let bands: Vec<Value> = faces
                        .iter()
                        .map(|face| {
                            json!(end_face_bands(&flat, face)
                                .iter()
                                .map(interval)
                                .collect::<Vec<_>>())
                        })
                        .collect();
                    rows.push(
                        json!({ "part": part, "namespace": source["namespace"], "ends": bands }),
                    );
                }
            }
            Ok(json!(rows))
        }
        "catalog" => {
            let parts = strings(request, "parts");
            let mut profiles = Vec::new();
            for part in &parts {
                if let Some(profile) = geometry.profile(part)? {
                    profiles.push(profile);
                }
            }
            let rails = rails_from(&profiles);
            let mut pieces = Vec::new();
            for part in &parts {
                pieces.push(built_piece(&geometry.piece(part, &rails)?));
            }
            let mut curves = Vec::new();
            for source in request["curves"].as_array().cloned().unwrap_or_default() {
                let vendor_library = open_source(&source)?;
                let mut vendor_trees = TreeLibrary::new(&vendor_library);
                let mut built = Vec::new();
                for part in strings(&source, "parts") {
                    let curve = measure_curve(&vendor_library, &part)?;
                    let flat = vendor_trees
                        .flat_polygons(&part)
                        .map_err(|e| e.to_string())?;
                    let outcome = build_measured_curve(&part, curve.as_ref(), &flat, &rails)?;
                    built.push(json!({
                        "part": part,
                        "curve": curve.as_ref().map(curve_json),
                        "outcome": measured_outcome(&outcome),
                    }));
                }
                curves.push(json!({ "id": source["id"], "parts": built }));
            }
            Ok(json!({
                "rails": profiles.iter().map(rail_profile).collect::<Vec<_>>(),
                "pieces": pieces,
                "curves": curves,
            }))
        }
        other => Err(format!("unknown op {other}")),
    }
}
