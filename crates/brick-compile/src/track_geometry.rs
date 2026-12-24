use serde_json::{json, Value};

use crate::end_faces::{end_faces_of, find_end_faces, FaceEnd};
use crate::end_rails::{
    end_face_bands, measured_rails, EndFaceLine, EndRail, MeasuredRail, RailReason,
};
use crate::interlock::{
    bands_identify, end_shape, interlock_classes, interlocking_system, published_ends, EndShape,
    FaceRefusal, FaceTriangle, InterlockClasses, PublishedEnd,
};
use crate::measured_curve::{measure_curve, CurveMeasurement};
use crate::measured_piece::{
    build_measured_curve, measured_curve_faces, MeasuredEndResult, MeasuredOutcome, MeasuredPiece,
    MeasuredReason,
};
use crate::moves::moved_target;
use crate::rail_profile::{measure_rail_profile, RailProfile};
use crate::rail_scan::{Interval, RailSection};
use crate::stud_surface::stud_surface;
use crate::track_ends::{entry_inward_angle, relative_to_entry, EndPose, RelativeEnd};
use crate::track_gate::{outward_heads, HeadBand};
use crate::track_paths::{FittedPath, Segment};
use crate::track_piece::{
    build_track_piece, help_rotation_centre, help_rotation_point, mirror_segment, BuiltPiece,
    Derivation, PieceKind, RotationPoint,
};
use crate::vehicle::{surfaces_from_json, wheelset_rides};
use brick_ldraw::exact_tree::{
    flat_polygons_of, rational_to_f64, top_polygons_of, ExactMatrix, FlatPolygon, PlacementTree,
    PlanPoint, TreeLibrary,
};
use brick_ldraw::ldraw::header_of;
use brick_ldraw::library::Library;
use brick_math::exact::ExactRational;
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{
    conjugate, encode, normalize_heading, rotate, subtract, Zeta16, HALF_TURN, ORDER,
};
use brick_solid::coaxial::RollingSurface;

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
    let mut rail = json!({
        "railPart": value.rail_part,
        "color": value.color,
        "bands": value.bands.iter().map(interval).collect::<Vec<_>>(),
        "deviation": value.deviation.as_ref().map(rational),
        "reason": reason,
    });
    note_unmeasured_rail_color(&mut rail, "colorReason", &value.unmeasured_color);
    rail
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
            line,
            text,
            stated_in,
        } => {
            let mut row = json!({ "kind": "arc-from-help", "radiusStuds": radius_studs, "pivotX": pivot_x, "pivotZ": pivot_z, "turn": turn, "line": line, "text": text });
            if let Some(file) = stated_in {
                row["statedIn"] = json!(file);
            }
            row
        }
    }
}

fn straight_studs(ends: &[(Zeta16, i64)], from: usize, to: usize) -> Option<i64> {
    let (entry, entry_heading) = ends.get(from)?;
    let (exit, exit_heading) = ends.get(to)?;
    let frame = HALF_TURN - entry_heading;
    if normalize_heading(frame + exit_heading) != 0 {
        return None;
    }
    let [along, rest @ ..] = rotate(&subtract(exit, entry), frame);
    (along > 0 && rest.iter().all(|&coefficient| coefficient == 0)).then_some(along)
}

fn turn_steps(ends: &[(Zeta16, i64)]) -> Option<i64> {
    let [(_, entry_heading), (_, exit_heading), ..] = ends else {
        return None;
    };
    let turn = normalize_heading(HALF_TURN - entry_heading + exit_heading);
    Some(turn.min(ORDER - turn))
}

fn piece_size(ends: &[(Zeta16, i64)], routes: &[(usize, usize, &FittedPath)]) -> Value {
    let straight = routes
        .iter()
        .filter(|(_, _, path)| {
            path.segments
                .iter()
                .all(|segment| matches!(segment, Segment::Straight { .. }))
        })
        .find_map(|&(from, to, _)| straight_studs(ends, from, to));
    let radius = routes
        .iter()
        .flat_map(|(_, _, path)| &path.segments)
        .find_map(|segment| match segment {
            Segment::Arc { radius_ldu, .. } => {
                Some((radius_ldu / f64::from(STUD_LDU)).round() as i64)
            }
            Segment::Straight { .. } => None,
        });
    json!({ "straightStuds": straight, "turnSteps": turn_steps(ends), "radiusStuds": radius })
}

fn built_size(piece: &BuiltPiece) -> Value {
    let ends: Vec<(Zeta16, i64)> = piece
        .connectors
        .iter()
        .map(|connector| (connector.coefficients, connector.heading))
        .collect();
    let routes: Vec<(usize, usize, &FittedPath)> = piece
        .routes
        .iter()
        .map(|route| (route.from, route.to, &route.path))
        .collect();
    piece_size(&ends, &routes)
}

fn measured_size(piece: &MeasuredPiece) -> Value {
    let ends: Vec<(Zeta16, i64)> = piece
        .ends
        .iter()
        .map(|end| (conjugate(&end.position), normalize_heading(-end.heading)))
        .collect();
    piece_size(&ends, &[(0, 1, &piece.path)])
}

fn built_piece(value: &BuiltPiece, system: &str) -> Value {
    json!({
        "part": value.part,
        "title": value.title,
        "kind": value.kind.name(),
        "system": system,
        "certified": value.certified,
        "connectors": value.connectors.iter().map(|connector| {
            let mut built = json!({
                "coefficients": encode(&connector.coefficients),
                "heading": connector.heading,
                "certified": connector.certified,
                "residualLdu": connector.residual_ldu,
                "railPart": connector.rail_part,
                "railColor": connector.rail_color,
            });
            note_unmeasured_rail_color(&mut built, "railColorReason", &connector.unmeasured_rail_color);
            built
        }).collect::<Vec<_>>(),
        "routes": value.routes.iter().map(|route| json!({ "from": route.from, "to": route.to, "path": fitted(&route.path) })).collect::<Vec<_>>(),
        "size": built_size(value),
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
                "faceSpanLdu": end.face_span_ldu,
                "faceAcross": end.face_across.as_ref().map(interval),
            })).collect::<Vec<_>>(),
            "path": fitted(&piece.path),
            "size": measured_size(piece),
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

fn file_source<'a, L: Library>(library: &'a L, name: &str) -> Option<&'a str> {
    ["parts", "p"]
        .iter()
        .map(|folder| format!("{folder}/{name}"))
        .chain(std::iter::once(name.to_string()))
        .find_map(|path| library.source(&path))
}

fn part_source<'a, L: Library>(library: &'a L, part: &str) -> Option<&'a str> {
    file_source(library, &format!("{part}.dat").to_lowercase())
}

fn rotation_point_of<L: Library>(
    library: &L,
    tree: &PlacementTree,
    source: &str,
) -> Option<RotationPoint> {
    if let Some(point) = help_rotation_point(source) {
        return Some(point);
    }
    tree.nodes.iter().skip(1).find_map(|node| {
        let stated = help_rotation_centre(file_source(library, &node.file)?)?;
        let [x, y, z] = stated.centre;
        let world = &node.float_world;
        Some(RotationPoint {
            x: world[0] * x + world[1] * y + world[2] * z + world[9],
            z: world[6] * x + world[7] * y + world[8] * z + world[11],
            line: stated.line,
            text: stated.text,
            stated_in: Some(node.file.clone()),
        })
    })
}

struct Geometry<'a, L: Library> {
    library: &'a L,
    trees: TreeLibrary<'a, L>,
}

struct PartFaces {
    tree: PlacementTree,
    flat: Vec<FlatPolygon>,
    ends: Vec<FaceEnd>,
}

fn profile_of(part: &str, faces: &PartFaces) -> Option<RailProfile> {
    measure_rail_profile(part, &faces.tree, &faces.flat, &faces.ends)
}

impl<'a, L: Library> Geometry<'a, L> {
    fn ends(&mut self, part: &str) -> Result<Vec<FaceEnd>, String> {
        find_end_faces(&mut self.trees, part).map_err(|e| e.to_string())
    }

    fn faces(&mut self, part: &str) -> Result<PartFaces, String> {
        let tree = self
            .trees
            .placement_tree(part, true)
            .map_err(|e| e.to_string())?;
        let flat = top_polygons_of(&tree);
        let ends = end_faces_of(&tree);
        Ok(PartFaces { tree, flat, ends })
    }

    fn profile(&mut self, part: &str) -> Result<Option<RailProfile>, String> {
        Ok(profile_of(part, &self.faces(part)?))
    }

    fn piece(
        &self,
        part: &str,
        faces: &PartFaces,
        rails: &[MeasuredRail],
        contacts: &[u32],
    ) -> Result<(BuiltPiece, Vec<EndShape>), String> {
        let source = part_source(self.library, part).unwrap_or("");
        let rotation = rotation_point_of(self.library, &faces.tree, source);
        let piece = build_track_piece(
            part,
            rotation.as_ref(),
            &header_of(source).shown_title(part),
            &faces.ends,
            &faces.flat,
            rails,
            contacts,
        )?;
        let shapes = faces
            .ends
            .iter()
            .map(|end| end_shape(&faces.tree, &faces.flat, end))
            .collect();
        Ok((piece, shapes))
    }
}

fn class_systems(pieces: &[BuiltPiece], classes: &InterlockClasses) -> Vec<(String, &'static str)> {
    let count = classes.class_of.iter().max().map_or(0, |last| last + 1);
    (0..count)
        .map(|class| {
            let members: Vec<&BuiltPiece> = pieces
                .iter()
                .zip(&classes.class_of)
                .filter(|(_, of)| **of == class)
                .map(|(piece, _)| piece)
                .collect();
            match members
                .iter()
                .find(|piece| piece.kind == PieceKind::Straight)
            {
                Some(straight) => (straight.part.clone(), "its first straight"),
                None => (
                    members[0].part.clone(),
                    "its first piece, having no straight",
                ),
            }
        })
        .collect()
}

fn systems_json(
    pieces: &[BuiltPiece],
    shapes: &[Vec<EndShape>],
    classes: &InterlockClasses,
    systems: &[(String, &'static str)],
) -> Value {
    let end_name =
        |(piece, end): &(usize, usize)| json!({ "part": pieces[*piece].part, "end": end });
    json!({
        "classes": systems.iter().enumerate().map(|(class, (system, named))| json!({
            "system": system,
            "namedAfter": named,
            "pieces": pieces
                .iter()
                .zip(&classes.class_of)
                .filter(|(_, of)| **of == class)
                .map(|(piece, _)| piece.part.clone())
                .collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "faces": classes.shapes.iter().map(|shape| json!({
            "holders": shape.holders,
            "areaLdu2": rational_to_f64(&shape.area),
            "mirrorDifferenceLdu2": rational_to_f64(&shape.mirror_difference),
            "ends": shape.ends.iter().map(end_name).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "faceDifferences": classes.differences.iter().map(|(a, b, area)| json!({
            "faces": [a, b],
            "ldu2": rational_to_f64(area),
        })).collect::<Vec<_>>(),
        "unreadFaces": shapes.iter().enumerate().flat_map(|(piece, ends)| {
            ends.iter().enumerate().filter_map(move |(end, shape)| {
                shape.face.as_ref().err().map(|refusal| json!({
                    "part": pieces[piece].part,
                    "end": end,
                    "reason": refusal.reason(),
                }))
            })
        }).collect::<Vec<_>>(),
    })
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
    end.line()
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
        "stud-surfaces" => {
            let studs = strings(request, "studPrimitives");
            let rows: Vec<Value> = strings(request, "files")
                .iter()
                .map(|file| match stud_surface(library, file, &studs) {
                    Ok(surface) => json!({
                        "file": file,
                        "surface": surface.map(|found| json!({
                            "yLdu": found.y_ldu,
                            "polygons": found.polygons,
                        })),
                    }),
                    Err(error) => json!({ "file": file, "error": error }),
                })
                .collect();
            Ok(json!(rows))
        }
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
                let flat = top_polygons_of(&tree);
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
            let faces = parts
                .iter()
                .map(|part| geometry.faces(part))
                .collect::<Result<Vec<_>, _>>()?;
            let profiles: Vec<RailProfile> = parts
                .iter()
                .zip(&faces)
                .filter_map(|(part, faces)| profile_of(part, faces))
                .collect();
            let rails = rails_from(&profiles);
            let contacts = contact_colors(request)?;
            let mut built_pieces = Vec::new();
            let mut shapes = Vec::new();
            for (part, faces) in parts.iter().zip(&faces) {
                let (piece, ends) = geometry.piece(part, faces, &rails, &contacts)?;
                built_pieces.push(piece);
                shapes.push(ends);
            }
            let classes = interlock_classes(&shapes);
            let systems = class_systems(&built_pieces, &classes);
            let pieces: Vec<Value> = built_pieces
                .iter()
                .zip(&classes.class_of)
                .map(|(piece, class)| built_piece(piece, &systems[*class].0))
                .collect();
            let official_bands: Vec<&[Interval]> = shapes
                .iter()
                .flatten()
                .map(|shape| shape.bands.as_slice())
                .collect();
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
                    let outcome =
                        build_measured_curve(&part, curve.as_ref(), &flat, &rails, &contacts)?;
                    let bands_identify = outcome.piece.as_ref().is_some_and(|piece| {
                        piece.ends.iter().any(|end| {
                            official_bands
                                .iter()
                                .any(|bands| bands_identify(&end.rail.bands, bands))
                        })
                    });
                    built.push(json!({
                        "part": part,
                        "curve": curve.as_ref().map(curve_json),
                        "outcome": measured_outcome(&outcome),
                        "interlock": {
                            "face": FaceRefusal::Measured.reason(),
                            "bandsIdentify": bands_identify,
                        },
                    }));
                }
                curves.push(json!({ "id": source["id"], "parts": built }));
            }
            let names: Vec<String> = systems.iter().map(|(name, _)| name.clone()).collect();
            Ok(json!({
                "rails": profiles.iter().map(rail_profile).collect::<Vec<_>>(),
                "pieces": pieces,
                "curves": curves,
                "systems": systems_json(&built_pieces, &shapes, &classes, &systems),
                "interlock": interlock_json(&classes.faces, &published_ends(&shapes, &classes, &names)),
            }))
        }
        "import-pieces" => import_pieces(request, &mut geometry),
        "library-survey" => Ok(library_survey(request, &mut geometry)),
        "library-moves" => Ok(library_moves(request, library)),
        other => Err(format!("unknown op {other}")),
    }
}

fn triangle_json(triangle: &FaceTriangle) -> Value {
    json!(triangle
        .iter()
        .map(|(across, height)| json!([rational(across), rational(height)]))
        .collect::<Vec<_>>())
}

fn band_json(band: &Interval) -> Value {
    json!({ "from": rational(&band.from), "to": rational(&band.to) })
}

fn interlock_json(faces: &[Vec<FaceTriangle>], ends: &[PublishedEnd]) -> Value {
    json!({
        "faces": faces
            .iter()
            .map(|face| face.iter().map(triangle_json).collect::<Vec<_>>())
            .collect::<Vec<_>>(),
        "ends": ends.iter().map(|end| json!({
            "system": end.system,
            "face": end.face,
            "bands": end.bands.iter().map(band_json).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
    })
}

fn rational_from(value: &Value) -> Result<ExactRational, String> {
    let numerator = value["numerator"]
        .as_str()
        .ok_or("a rational needs a numerator")?;
    let denominator = value["denominator"]
        .as_str()
        .ok_or("a rational needs a denominator")?;
    ExactRational::parse(numerator, denominator)
        .ok_or_else(|| format!("{numerator}/{denominator} is not an exact rational"))
}

fn band_from(value: &Value) -> Result<Interval, String> {
    Ok(Interval {
        from: rational_from(&value["from"])?,
        to: rational_from(&value["to"])?,
    })
}

fn triangle_from(value: &Value) -> Result<FaceTriangle, String> {
    let points: Vec<(ExactRational, ExactRational)> = value
        .as_array()
        .ok_or("a face triangle is a list of points")?
        .iter()
        .map(|point| Ok((rational_from(&point[0])?, rational_from(&point[1])?)))
        .collect::<Result<_, String>>()?;
    let [a, b, c]: [(ExactRational, ExactRational); 3] = points
        .try_into()
        .map_err(|_| "a face triangle has three points".to_string())?;
    Ok([a, b, c])
}

fn contact_colors(request: &Value) -> Result<Vec<u32>, String> {
    listed(&request["contactColors"], |color| {
        color
            .as_u64()
            .and_then(|code| u32::try_from(code).ok())
            .ok_or_else(|| "a contact colour is not an LDraw colour code".to_string())
    })
}

fn listed<T>(value: &Value, read: impl Fn(&Value) -> Result<T, String>) -> Result<Vec<T>, String> {
    value
        .as_array()
        .map(|items| items.iter().map(&read).collect())
        .unwrap_or_else(|| Ok(Vec::new()))
}

fn index_from(value: &Value, what: &str) -> Result<usize, String> {
    value
        .as_u64()
        .and_then(|index| usize::try_from(index).ok())
        .ok_or_else(|| format!("{what} is not an index"))
}

struct ImportInputs {
    rails: Vec<MeasuredRail>,
    contacts: Vec<u32>,
    wheelsets: Vec<(Vec<RollingSurface>, usize)>,
    faces: Vec<Vec<FaceTriangle>>,
    published: Vec<PublishedEnd>,
    catalog_files: Vec<String>,
}

fn rail_from(rail: &Value) -> Result<(String, Vec<(String, String)>), String> {
    let part = rail["part"]
        .as_str()
        .ok_or("a rail needs its part")?
        .to_string();
    let heads = listed(&rail["heads"], |head| {
        let text = |at: usize| {
            head[at]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| "a rail head is two decimals".to_string())
        };
        Ok((text(0)?, text(1)?))
    })?;
    Ok((part, heads))
}

fn published_end_from(end: &Value) -> Result<PublishedEnd, String> {
    Ok(PublishedEnd {
        system: end["system"]
            .as_str()
            .ok_or("an end needs its system")?
            .to_string(),
        face: index_from(&end["face"], "an end's face")?,
        bands: listed(&end["bands"], band_from)?,
    })
}

fn catalog_files(request: &Value) -> Vec<String> {
    strings(request, "catalogParts")
        .iter()
        .map(|part| format!("{part}.dat").to_lowercase())
        .collect()
}

fn library_moves<L: Library>(request: &Value, library: &L) -> Value {
    let rows: Vec<Value> = strings(request, "parts")
        .iter()
        .filter_map(|part| {
            moved_target(library, part).map(|target| json!({ "part": part, "movedTo": target }))
        })
        .collect();
    json!(rows)
}

fn library_survey<L: Library>(request: &Value, geometry: &mut Geometry<L>) -> Value {
    let catalog = catalog_files(request);
    let rows: Vec<Value> = strings(request, "parts")
        .iter()
        .filter_map(|part| match geometry.trees.placement_tree(part, true) {
            Err(error) => Some(json!({ "part": part, "error": error.to_string() })),
            Ok(tree) => {
                let face_ends = end_faces_of(&tree).len();
                let placed = placed_catalog_parts(&tree, &catalog);
                (face_ends > 0 || !placed.is_empty())
                    .then(|| json!({ "part": part, "faceEnds": face_ends, "placed": placed }))
            }
        })
        .collect();
    json!(rows)
}

fn import_inputs(request: &Value) -> Result<ImportInputs, String> {
    let rails = listed(&request["rails"], rail_from)?;
    let wheelsets = listed(&request["wheelsets"], |pool| {
        Ok((
            surfaces_from_json(&pool["surfaces"])?,
            index_from(&pool["wheelset"], "a pool wheelset")?,
        ))
    })?;
    let interlock = &request["interlock"];
    Ok(ImportInputs {
        rails: measured_rails(&rails),
        contacts: contact_colors(request)?,
        wheelsets,
        faces: listed(&interlock["faces"], |face| listed(face, triangle_from))?,
        published: listed(&interlock["ends"], published_end_from)?,
        catalog_files: catalog_files(request),
    })
}

fn riders_of(heads: &[HeadBand], inputs: &ImportInputs) -> Vec<usize> {
    let heads = [heads.to_vec()];
    inputs
        .wheelsets
        .iter()
        .enumerate()
        .filter(|(_, (surfaces, wheelset))| {
            wheelset_rides(surfaces, &heads)
                .get(*wheelset)
                .is_some_and(|ride| ride.contacts.first().is_some_and(Option::is_some))
        })
        .map(|(index, _)| index)
        .collect()
}

fn gate_json(flat: &[FlatPolygon], faces: &[EndFaceLine], inputs: &ImportInputs) -> Vec<Value> {
    faces
        .iter()
        .map(|face| {
            let bands: Vec<HeadBand> = end_face_bands(flat, face)
                .into_iter()
                .map(|band| (band.from, band.to))
                .collect();
            match outward_heads(&bands) {
                Err(refusal) => json!({ "riders": [], "reason": refusal.reason() }),
                Ok(heads) => {
                    let riders = riders_of(&heads, inputs);
                    let reason = riders
                        .is_empty()
                        .then_some("no railway wheelset of the pool rides its rail heads");
                    json!({ "riders": riders, "reason": reason })
                }
            }
        })
        .collect()
}

fn placed_catalog_parts(tree: &PlacementTree, catalog_files: &[String]) -> Vec<Value> {
    let catalog = |node: usize| catalog_files.contains(&tree.nodes[node].file);
    let below_catalog = |mut node: usize| {
        while let Some(parent) = tree.nodes[node].parent {
            if catalog(parent) {
                return true;
            }
            node = parent;
        }
        false
    };
    (1..tree.nodes.len())
        .filter(|&node| catalog(node) && !below_catalog(node))
        .map(|node| {
            let file = &tree.nodes[node].file;
            json!({
                "part": file.strip_suffix(".dat").unwrap_or(file),
                "matrix": y_up_rows(&tree.nodes[node].world),
            })
        })
        .collect()
}

const CURVE_ENDS: usize = 2;
const Y_UP_ROWS: [(usize, bool); 12] = [
    (0, false),
    (1, true),
    (2, true),
    (9, false),
    (3, true),
    (4, false),
    (5, false),
    (10, true),
    (6, true),
    (7, false),
    (8, false),
    (11, true),
];

fn y_up_rows(world: &ExactMatrix) -> Vec<String> {
    Y_UP_ROWS
        .iter()
        .map(|&(at, flipped)| {
            let entry = if flipped {
                world[at].neg()
            } else {
                world[at].clone()
            };
            entry.canonical()
        })
        .collect()
}

fn note_unmeasured_rail_color(value: &mut Value, key: &str, colors: &Option<Vec<Option<u32>>>) {
    if let Some(colors) = colors {
        value[key] = json!({ "kind": "mixed-heads", "colors": colors });
    }
}

fn wire_piece(piece: &BuiltPiece) -> Value {
    json!({
        "title": piece.title,
        "kind": piece.kind.name(),
        "status": "unverified",
        "connectors": piece.connectors.iter().map(|connector| {
            let mut wire = json!({
                "coefficients": encode(&connector.coefficients),
                "heading": connector.heading,
                "status": "unverified",
                "residualLdu": connector.residual_ldu,
                "railPart": connector.rail_part,
                "railColor": connector.rail_color,
            });
            note_unmeasured_rail_color(&mut wire, "railColorReason", &connector.unmeasured_rail_color);
            wire
        }).collect::<Vec<_>>(),
        "routes": piece.routes.iter().map(|route| json!({
            "from": route.from,
            "to": route.to,
            "lengthLdu": route.path.length_ldu,
            "segments": route.path.segments.iter().map(|s| segment(&mirror_segment(s))).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "size": built_size(piece),
        "partFrame": {
            "xLdu": piece.part_frame.x_ldu,
            "zLdu": piece.part_frame.z_ldu,
            "headingHalfSteps": piece.part_frame.heading_half_steps,
        },
    })
}

fn measured_connector(end: &MeasuredEndResult) -> Value {
    let mut connector = json!({
        "coefficients": encode(&conjugate(&end.position)),
        "heading": normalize_heading(-end.heading),
        "status": "unverified",
        "residualLdu": end.residual_ldu,
        "railPart": end.rail.rail_part,
        "railColor": end.rail.color,
    });
    note_unmeasured_rail_color(
        &mut connector,
        "railColorReason",
        &end.rail.unmeasured_color,
    );
    if let Some(across) = &end.face_across {
        connector["endFace"] = json!({
            "from": rational(&across.from),
            "to": rational(&across.to),
            "status": "unverified",
        });
    }
    connector
}

fn measured_wire_piece(title: &str, piece: &MeasuredPiece) -> Value {
    json!({
        "title": title,
        "kind": PieceKind::Curve.name(),
        "status": "unverified",
        "connectors": piece.ends.iter().map(measured_connector).collect::<Vec<_>>(),
        "routes": [{
            "from": 0,
            "to": 1,
            "lengthLdu": piece.path.length_ldu,
            "segments": piece.path.segments.iter().map(|s| segment(&mirror_segment(s))).collect::<Vec<_>>(),
        }],
        "size": measured_size(piece),
        "partFrame": {
            "xLdu": piece.part_frame.x_ldu,
            "zLdu": piece.part_frame.z_ldu,
            "headingHalfSteps": piece.part_frame.heading_half_steps,
        },
    })
}

fn measured_refusal(reason: &MeasuredReason) -> &'static str {
    match reason {
        MeasuredReason::NoCentre => "its rails share no centre",
        MeasuredReason::RadiusNotWhole => "its radius isn't a whole number of studs",
        MeasuredReason::UnsteppedTurn => "it doesn't turn a whole number of sixteenths of a circle",
        MeasuredReason::NeedsThirtyTwo(_) => {
            "it turns a half step of a sixteenth of a circle, and track joins only at whole ones"
        }
        MeasuredReason::NoRailPairAtEntry => "one end has no pair of rails",
        MeasuredReason::NoRailPairAcrossEntry => "its other end has no pair of rails",
        MeasuredReason::Offered => "it can't be placed as track",
    }
}

struct ImportedPart {
    row: Value,
    offered: Option<(BuiltPiece, Vec<EndShape>)>,
}

fn measured_import<L: Library>(
    part: &str,
    geometry: &Geometry<L>,
    inputs: &ImportInputs,
    tree: &PlacementTree,
) -> Option<ImportedPart> {
    let curve = measure_curve(geometry.library, part).ok().flatten()?;
    let flat = flat_polygons_of(tree);
    let faces = measured_curve_faces(&curve);
    let built = build_measured_curve(part, Some(&curve), &flat, &inputs.rails, &inputs.contacts);
    let gate = gate_json(&flat, &faces, inputs);
    let rides = ridden(&gate);
    let mut row = json!({
        "part": part,
        "faceEnds": 0,
        "measuredEnds": faces.len(),
        "gate": gate,
        "placed": [],
    });
    match built {
        Err(refusal) => row["refusal"] = json!(refusal),
        Ok(MeasuredOutcome {
            piece: None,
            reason,
            ..
        }) => {
            if !rides {
                return None;
            }
            row["refusal"] = json!(measured_refusal(&reason));
        }
        Ok(MeasuredOutcome {
            piece: Some(piece), ..
        }) => {
            let source = part_source(geometry.library, part).unwrap_or("");
            row["piece"] = measured_wire_piece(&header_of(source).shown_title(part), &piece);
            row["system"] = json!({ "own": part });
        }
    }
    Some(ImportedPart { row, offered: None })
}

fn ridden(gate: &[Value]) -> bool {
    gate.iter().any(|end| {
        end["riders"]
            .as_array()
            .is_some_and(|riders| !riders.is_empty())
    })
}

fn import_part<L: Library>(
    part: &str,
    geometry: &mut Geometry<L>,
    inputs: &ImportInputs,
) -> ImportedPart {
    let tree = match geometry.trees.placement_tree(part, true) {
        Ok(tree) => tree,
        Err(error) => {
            return ImportedPart {
                row: json!({ "part": part, "unreadable": error.to_string() }),
                offered: None,
            }
        }
    };
    let ends = end_faces_of(&tree);
    let placed = placed_catalog_parts(&tree, &inputs.catalog_files);
    if ends.len() < CURVE_ENDS && placed.is_empty() {
        if let Some(measured) = measured_import(part, geometry, inputs, &tree) {
            return measured;
        }
    }
    if ends.is_empty() || !placed.is_empty() {
        return ImportedPart {
            row: json!({ "part": part, "faceEnds": ends.len(), "gate": [], "placed": placed }),
            offered: None,
        };
    }
    let flat = top_polygons_of(&tree);
    let faces: Vec<EndFaceLine> = ends.iter().map(face_line).collect();
    let gate = gate_json(&flat, &faces, inputs);
    let source = part_source(geometry.library, part).unwrap_or("");
    let rotation = rotation_point_of(geometry.library, &tree, source);
    let built = build_track_piece(
        part,
        rotation.as_ref(),
        &header_of(source).shown_title(part),
        &ends,
        &flat,
        &inputs.rails,
        &inputs.contacts,
    );
    let mut row = json!({ "part": part, "faceEnds": ends.len(), "gate": gate, "placed": placed });
    let offered = match built {
        Err(refusal) => {
            row["refusal"] = json!(refusal);
            None
        }
        Ok(piece) => {
            row["piece"] = wire_piece(&piece);
            ridden(&gate).then(|| {
                let shapes = ends
                    .iter()
                    .map(|end| end_shape(&tree, &flat, end))
                    .collect();
                (piece, shapes)
            })
        }
    };
    ImportedPart { row, offered }
}

fn own_system(members: &[usize], pieces: &[&BuiltPiece]) -> Value {
    let named = members
        .iter()
        .find(|&&i| pieces[i].kind == PieceKind::Straight)
        .or(members.first())
        .map(|&i| pieces[i].part.clone());
    json!({ "own": named })
}

fn import_pieces<L: Library>(request: &Value, geometry: &mut Geometry<L>) -> Result<Value, String> {
    let inputs = import_inputs(request)?;
    let imported: Vec<ImportedPart> = strings(request, "parts")
        .iter()
        .map(|part| import_part(part, geometry, &inputs))
        .collect();
    let offered: Vec<(usize, &BuiltPiece, &Vec<EndShape>)> = imported
        .iter()
        .enumerate()
        .filter_map(|(index, part)| {
            part.offered
                .as_ref()
                .map(|(piece, shapes)| (index, piece, shapes))
        })
        .collect();
    let shapes: Vec<Vec<EndShape>> = offered
        .iter()
        .map(|(_, _, shapes)| (*shapes).clone())
        .collect();
    let pieces: Vec<&BuiltPiece> = offered.iter().map(|(_, piece, _)| *piece).collect();
    let classes = interlock_classes(&shapes);
    let count = classes.class_of.iter().max().map_or(0, |last| last + 1);
    let systems: Vec<Value> = (0..count)
        .map(|class| {
            let members: Vec<usize> = (0..offered.len())
                .filter(|&i| classes.class_of[i] == class)
                .collect();
            members
                .iter()
                .find_map(|&i| interlocking_system(&shapes[i], &inputs.faces, &inputs.published))
                .map_or_else(
                    || own_system(&members, &pieces),
                    |system| json!({ "catalog": system }),
                )
        })
        .collect();
    let assignments: Vec<(usize, Value)> = offered
        .iter()
        .enumerate()
        .map(|(i, (index, _, _))| (*index, systems[classes.class_of[i]].clone()))
        .collect();
    let mut rows: Vec<Value> = imported.into_iter().map(|part| part.row).collect();
    for (index, system) in assignments {
        rows[index]["system"] = system;
    }
    Ok(json!(rows))
}
