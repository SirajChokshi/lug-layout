#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use brick_compile::authored::Rational;
use brick_compile::bake::{
    known_parts, translated, KeptParts, LatticeShape, ModelBaker, RecordShelf,
};
use brick_compile::bluebrick::read_bbm;
use brick_compile::compile::rolling_mode_from_studs;
use brick_compile::cover::{CoverShard, ModelCover};
use brick_compile::flatten::{Flattener, Library};
use brick_compile::glyph::{GlyphBaker, StudMeshes};
use brick_compile::inline::compare_inline_part;
use brick_compile::lattice::LatticeInstance;
use brick_compile::mesh::WELD_EPSILON_LDU;
use brick_compile::model::{
    bake_model_with, submodel_index, AuthoredLineKind, BakeOptions, ModelInstance,
    RecordedIdentification, RecordedRow,
};
use brick_compile::record::{BakeRecord, RecordError};
use brick_compile::studio::read_io;
use brick_compile::track_geometry::{reach_track_geometry, track_geometry};
use brick_compile::vehicle::{
    measured_members, part_bounds, wheelset_rides_json, PartFace, RunningGear, Vehicle,
};
use brick_compile::{
    compile_part, CompileError, CompileOptions, CompiledPart, Lod, TechnicPrimitives,
};

const BAKE_RECORD_LOD: &str = "bake records exist only at the standard LOD";
const GLYPH_LOD: &str = "plan glyphs exist only at the standard LOD";
const PIPELINE_ONLY_SOURCES: &str =
    "third-party curve sources are measured only by the asset pipeline";
const MS_PER_SECOND: f64 = 1000.0;

fn ms(elapsed: Duration) -> f64 {
    elapsed.as_secs_f64() * MS_PER_SECOND
}
static NO_RECORDS: std::sync::LazyLock<RecordShelf> = std::sync::LazyLock::new(RecordShelf::new);

use crate::connectors::ConnectorInference;
use crate::faces::DrawnFaces;
use crate::frame::{respond, split, Body, Request};
use crate::reply::{
    AuthoredIdentification, BakePhases, BogieHeader, Cover, Failure, InlineOutcome, InlinePair,
    Lattice, LooseGeometry, PartOutcome, Reply, SeatRefusal, Section, VehicleHeader,
};
use crate::request::{
    GlyphInputs, InlineCheck, Operation, Range, RationalInput, RecordedIdentificationInput,
    VehicleInputs,
};
use crate::tracking::TrackingLibrary;

#[derive(Default)]
pub struct Session {
    library: TrackingLibrary,
    records: RecordShelf,
    other_format_records: HashSet<String>,
    records_key: String,
    records_offered: bool,
    decoded_since_bake: Duration,
    kept: Option<KeptBake>,
}

struct KeptBake {
    library: String,
    offered: Vec<String>,
    parts: KeptParts,
}

impl KeptBake {
    fn resumable(
        self,
        library: &str,
        offered: &[String],
        inputs: &BakeInputs,
    ) -> Option<KeptParts> {
        let serves = self.parts.serves(
            inputs.stud_primitives,
            inputs.unofficial_allowlist,
            &inputs.translucent,
            inputs.table_depth,
        );
        (self.library == library && self.offered == offered && serves).then_some(self.parts)
    }
}

struct BakeInputs<'a> {
    stud_primitives: &'a [String],
    unofficial_allowlist: &'a [String],
    translucent: HashSet<u32>,
    table_depth: f64,
    vehicles: Option<&'a VehicleInputs>,
    shard: CoverShard,
    faces: Option<DrawnFaces>,
    glyph: bool,
    piece: Option<Vec<bool>>,
    seat_offset: Option<[f64; 2]>,
}

struct PartGlyphs {
    studs: StudMeshes,
    translucent: HashSet<u32>,
}

impl PartGlyphs {
    fn compile(
        library: &TrackingLibrary,
        stud_primitives: &[String],
        unofficial_allowlist: &[String],
        inputs: &GlyphInputs,
    ) -> Result<Self, CompileError> {
        Ok(PartGlyphs {
            studs: StudMeshes::compile(library, stud_primitives, unofficial_allowlist)?,
            translucent: inputs.translucent_colors.iter().copied().collect(),
        })
    }

    fn encoded(&self, part: &CompiledPart) -> Result<Vec<u8>, String> {
        GlyphBaker::new(&self.studs, &self.translucent)
            .part(&part.mesh, &part.studs)
            .map(|glyph| glyph.encode())
            .map_err(|e| e.to_string())
    }
}

fn placed_glyph(
    body: &mut Body,
    encoded: Option<Result<Vec<u8>, String>>,
) -> (Option<Range>, Option<String>) {
    match encoded {
        None => (None, None),
        Some(Ok(bytes)) => (Some(body.bytes(&bytes)), None),
        Some(Err(issue)) => (None, Some(issue)),
    }
}

impl Session {
    pub fn handle(&mut self, input: &[u8]) -> Vec<u8> {
        let mut body = Body::default();
        let reply = self
            .dispatch(input, &mut body)
            .unwrap_or_else(|message| Reply::Error { message });
        respond(&reply, &body.into_bytes())
    }

    fn dispatch(&mut self, input: &[u8], body: &mut Body) -> Result<Reply, String> {
        let request = split(input)?;
        self.extend_library(&request)?;
        self.shelve_records(&request)?;
        match &request.envelope.request {
            Operation::ReadModel {
                omr_authoring_identification,
                recorded_identification,
            } => {
                let recorded = recorded_identification
                    .as_ref()
                    .map(recorded_rows)
                    .transpose()?;
                read_model(
                    &request.text("source")?,
                    BakeOptions {
                        omr_authoring_identification: *omr_authoring_identification,
                        recorded: recorded.as_ref(),
                    },
                    body,
                )
            }
            Operation::ReadStudio => Ok(match read_io(request.segment("io")?) {
                Ok(archive) => Reply::from(archive),
                Err(error) => Reply::from(error),
            }),
            Operation::ReadBlueBrick => Ok(match read_bbm(request.segment("bbm")?) {
                Ok(map) => Reply::BlueBrickRead { map },
                Err(error) => Reply::from(error),
            }),
            Operation::WheelsetRides { surfaces, heads } => Ok(
                match wheelset_rides_json(
                    serde_json::json!({ "surfaces": surfaces, "heads": heads }),
                ) {
                    Ok(mut reply) => Reply::WheelsetRides {
                        wheelsets: reply["wheelsets"].take(),
                    },
                    Err(message) => Reply::Error { message },
                },
            ),
            Operation::TrackGeometry { query } => {
                reach_track_geometry(query, &self.library);
                let paths = self.library.take_requested();
                if !paths.is_empty() {
                    return Ok(Reply::Need { paths });
                }
                let result = track_geometry(query, &self.library, &|_| {
                    Err::<TrackingLibrary, String>(PIPELINE_ONLY_SOURCES.to_string())
                });
                let paths = self.library.take_requested();
                if !paths.is_empty() {
                    return Ok(Reply::Need { paths });
                }
                result.map(|result| Reply::TrackGeometry { result })
            }
            Operation::Compile {
                lod,
                stud_primitives,
                unofficial_allowlist,
                connectors,
                parts,
                inline_checks,
                records,
                glyphs,
            } => {
                if *records && Lod::from(*lod) != Lod::Standard {
                    return Err(BAKE_RECORD_LOD.to_string());
                }
                if glyphs.is_some() && Lod::from(*lod) != Lod::Standard {
                    return Err(GLYPH_LOD.to_string());
                }
                let rolling_mode = rolling_mode_from_studs(&self.library, stud_primitives);
                let part_glyphs = glyphs.as_ref().map(|inputs| {
                    PartGlyphs::compile(
                        &self.library,
                        stud_primitives,
                        unofficial_allowlist,
                        inputs,
                    )
                });
                let stud_needs = self.library.take_requested();
                let part_glyphs = match part_glyphs {
                    None => None,
                    Some(Ok(glyphs)) => Some(glyphs),
                    Some(Err(_)) if !stud_needs.is_empty() => None,
                    Some(Err(error)) => {
                        return Err(format!(
                            "the stud primitives don't compile for glyphs: {error}"
                        ))
                    }
                };
                let options = CompileOptions {
                    lod: Lod::from(*lod),
                    stud_primitives: stud_primitives.clone(),
                    unofficial_allowlist: unofficial_allowlist.clone(),
                    technic: connectors.primitives.as_ref().map_or_else(
                        || Ok(TechnicPrimitives::default()),
                        TechnicPrimitives::from_table,
                    )?,
                    rolling_mode,
                };
                let inference = ConnectorInference::new(connectors)?;
                let model = request.text("source")?;
                compile(
                    &self.library,
                    &options,
                    CompileWork {
                        references: parts,
                        inline_checks,
                        stud_needs: &stud_needs,
                        inference: &inference,
                        records: *records,
                        glyphs: part_glyphs.as_ref(),
                    },
                    &model,
                    body,
                )
            }
            Operation::BakeNeeds {
                stud_primitives,
                vehicles,
            } => {
                let drawn = drawn_instances(
                    &request.text("source")?,
                    request.segment("drawn")?,
                    BakeOptions::default(),
                )?;
                let faces = DrawnFaces::read(&request, drawn.len())?;
                let closure = BakeClosure {
                    stud_primitives,
                    records: self.offered(),
                    vehicles: vehicles
                        .as_ref()
                        .map(|inputs| (inputs, faces.of_instances())),
                };
                let paths = missing_bake_files(&self.library, &drawn, &closure)?;
                Ok(if paths.is_empty() {
                    Reply::Complete
                } else {
                    Reply::Need { paths }
                })
            }
            Operation::Bake {
                stud_primitives,
                unofficial_allowlist,
                translucent_colors,
                table_depth_ldu,
                vehicles,
                shard,
                keep_parts,
                omr_authoring_identification,
                recorded_identification,
                glyph,
                seat_offset,
            } => {
                let recorded = recorded_identification
                    .as_ref()
                    .map(recorded_rows)
                    .transpose()?;
                let drawn = drawn_instances(
                    &request.text("source")?,
                    request.segment("drawn")?,
                    BakeOptions {
                        omr_authoring_identification: *omr_authoring_identification,
                        recorded: recorded.as_ref(),
                    },
                )?;
                let piece = if request.has_segment(PIECE_SEGMENT) {
                    Some(piece_mask(request.segment(PIECE_SEGMENT)?, drawn.len())?)
                } else {
                    None
                };
                let visibility_only = shard.is_some_and(|shard| shard.visibility_only);
                let faces = if visibility_only {
                    None
                } else {
                    Some(DrawnFaces::read(&request, drawn.len())?)
                };
                let inputs = BakeInputs {
                    stud_primitives,
                    unofficial_allowlist,
                    translucent: translucent_colors.iter().copied().collect(),
                    table_depth: *table_depth_ldu,
                    vehicles: vehicles.as_ref(),
                    shard: shard.map_or(Ok(CoverShard::WHOLE), |shard| shard.cover())?,
                    faces,
                    glyph: *glyph,
                    piece,
                    seat_offset: *seat_offset,
                };
                let decoded = std::mem::take(&mut self.decoded_since_bake);
                let offered = self.offered_references();
                let kept = self
                    .kept
                    .take()
                    .and_then(|kept| kept.resumable(self.library.key(), &offered, &inputs));
                let (reply, parts) = bake(
                    &self.library,
                    self.offered(),
                    &drawn,
                    &inputs,
                    decoded,
                    kept,
                    body,
                );
                if *keep_parts {
                    self.kept = parts.map(|parts| KeptBake {
                        library: self.library.key().to_string(),
                        offered,
                        parts,
                    });
                }
                Ok(reply)
            }
        }
    }

    fn offered_references(&self) -> Vec<String> {
        let mut references: Vec<String> = self.offered().keys().cloned().collect();
        references.sort_unstable();
        references
    }

    fn offered(&self) -> &RecordShelf {
        if self.records_offered {
            &self.records
        } else {
            &NO_RECORDS
        }
    }

    fn shelve_records(&mut self, request: &Request) -> Result<(), String> {
        let Some(records) = &request.envelope.records else {
            self.records_offered = false;
            return Ok(());
        };
        self.records_offered = true;
        if records.key != self.records_key {
            self.records.clear();
            self.other_format_records.clear();
            self.records_key.clone_from(&records.key);
        }
        let decoding = Instant::now();
        for file in &records.files {
            match BakeRecord::decode(request.range(file.bytes)?) {
                Ok(record) => {
                    self.records
                        .insert(file.reference.clone(), Arc::new(record));
                }
                Err(RecordError::Magic) => {
                    self.other_format_records.insert(file.reference.clone());
                }
                Err(error) => return Err(format!("bake record for {}: {error}", file.reference)),
            }
        }
        self.decoded_since_bake += decoding.elapsed();
        let offered: HashSet<&str> = records.references.iter().map(String::as_str).collect();
        self.records
            .retain(|reference, _| offered.contains(reference.as_str()));
        self.other_format_records
            .retain(|reference| offered.contains(reference.as_str()));
        if let Some(missing) = records.references.iter().find(|reference| {
            !self.records.contains_key(*reference)
                && !self.other_format_records.contains(*reference)
        }) {
            return Err(format!("the bake record for {missing} was never sent"));
        }
        Ok(())
    }

    fn extend_library(&mut self, request: &Request) -> Result<(), String> {
        let Some(library) = &request.envelope.library else {
            return Ok(());
        };
        let mut files = Vec::with_capacity(library.files.len());
        for file in &library.files {
            let text = String::from_utf8(request.range(file.bytes)?.to_vec())
                .map_err(|e| format!("library file {} is not UTF-8: {e}", file.path))?;
            files.push((file.path.clone(), text));
        }
        self.library
            .extend(&library.key, files, library.absent.iter().cloned());
        Ok(())
    }
}

fn wire_index(index: i64) -> Result<i32, String> {
    i32::try_from(index).map_err(|_| format!("sub-model index {index} does not fit an Int32"))
}

fn read_model(source: &str, options: BakeOptions, body: &mut Body) -> Result<Reply, String> {
    let model = bake_model_with(source, options).map_err(|e| e.to_string())?;
    let mut part_ids: Vec<String> = Vec::new();
    let mut part_index: HashMap<&str, u32> = HashMap::new();
    let count = model.instances.len();
    let mut parts = Vec::with_capacity(count);
    let mut colors = Vec::with_capacity(count);
    let mut transforms: Vec<f64> = Vec::with_capacity(count * 12);
    let mut holders = Vec::with_capacity(count);
    for instance in &model.instances {
        let key = instance.inline.as_deref().unwrap_or(&instance.part);
        let next = u32::try_from(part_ids.len()).map_err(|e| e.to_string())?;
        let index = *part_index.entry(key).or_insert_with(|| {
            part_ids.push(key.to_string());
            next
        });
        parts.push(index);
        colors.push(instance.color);
        transforms.extend(instance.matrix.m);
        holders.push(wire_index(submodel_index(instance.submodel))?);
    }
    let parents = model
        .submodel_parents()
        .into_iter()
        .map(wire_index)
        .collect::<Result<Vec<_>, _>>()?;
    body.blob("instancePart", &parts);
    body.blob("instanceColor", &colors);
    body.blob("instanceTransform", &transforms);
    body.blob("instanceSubmodel", &holders);
    body.blob("submodelParent", &parents);
    body.blob("submodelMatrix", &model.submodel_matrices());
    Ok(Reply::ModelRead {
        sections: model.sections.iter().map(Section::from).collect(),
        submodel_names: model.submodel_names(),
        parts: part_ids,
        inline_parts: model
            .inline_parts
            .into_iter()
            .map(|part| InlinePair {
                inline: part.inline,
                official: part.official,
            })
            .collect(),
        loose_geometry: model
            .loose_geometry
            .into_iter()
            .map(|loose| LooseGeometry {
                section: loose.section,
                triangles: loose.triangles,
                quads: loose.quads,
                occurrences: loose.occurrences,
            })
            .collect(),
        instances: count,
        authored_identification: model
            .authored_identification
            .as_ref()
            .map(|authored| AuthoredIdentification::from(authored.columns(Some))),
        blobs: body.take_blobs(),
    })
}

struct CompileWork<'a> {
    references: &'a [String],
    inline_checks: &'a [InlineCheck],
    stud_needs: &'a [String],
    inference: &'a ConnectorInference<'a>,
    records: bool,
    glyphs: Option<&'a PartGlyphs>,
}

fn compiled_part(
    library: &TrackingLibrary,
    reference: &str,
    options: &CompileOptions,
    records: bool,
) -> Result<(CompiledPart, Option<BakeRecord>), CompileError> {
    let compiled = compile_part(library, reference, options)?;
    if !records {
        return Ok((compiled, None));
    }
    let bounds = part_bounds(library, reference)?;
    let record = BakeRecord::of(&compiled, bounds);
    Ok((compiled, Some(record)))
}

fn compile(
    library: &TrackingLibrary,
    options: &CompileOptions,
    work: CompileWork,
    model: &str,
    body: &mut Body,
) -> Result<Reply, String> {
    let CompileWork {
        references,
        inline_checks,
        stud_needs,
        inference,
        records,
        glyphs,
    } = work;
    let mut parts = Vec::with_capacity(references.len());
    for reference in references {
        let result = compiled_part(library, reference, options, records);
        let mut requested = library.take_requested();
        requested.extend(stud_needs.iter().cloned());
        let connectors = match &result {
            Ok((compiled, _)) if requested.is_empty() && inference.wants(reference) => {
                let header = &compiled.flattened_files[0].header;
                let license = header.license.as_deref().unwrap_or_default();
                let record = inference.record(library, reference, &compiled.path, license);
                requested = library.take_requested();
                if requested.is_empty() {
                    Some(record?)
                } else {
                    None
                }
            }
            _ => None,
        };
        let reference = reference.clone();
        parts.push(match result {
            _ if !requested.is_empty() => PartOutcome::Need {
                reference,
                paths: requested,
            },
            Ok((compiled, record)) => {
                let (glyph, glyph_issue) =
                    placed_glyph(body, glyphs.map(|glyphs| glyphs.encoded(&compiled)));
                PartOutcome::Compiled {
                    glb: body.bytes(&compiled.to_glb()),
                    record: match record {
                        Some(record) => Some(
                            body.bytes(&record.encode().map_err(|e| format!("{reference}: {e}"))?),
                        ),
                        None => None,
                    },
                    glyph,
                    glyph_issue,
                    reference,
                    file: compiled.path.clone(),
                    header: Section::from(
                        &compiled.flattened_files[0]
                            .header
                            .with_shown_title(&compiled.path),
                    ),
                    files: compiled.flattened_files.len(),
                    connectors,
                }
            }
            Err(error) => PartOutcome::Failed {
                reference,
                failure: Failure::from(&error),
            },
        });
    }
    let mut inline = Vec::with_capacity(inline_checks.len());
    for check in inline_checks {
        let result = compare_inline_part(library, model, &check.inline, &check.official);
        let requested = library.take_requested();
        let pair = InlinePair {
            inline: check.inline.clone(),
            official: check.official.clone(),
        };
        inline.push(match result {
            _ if !requested.is_empty() => InlineOutcome::Need {
                pair,
                paths: requested,
            },
            Ok(comparison) => InlineOutcome::measured(pair, &comparison),
            Err(error) => InlineOutcome::Failed {
                pair,
                failure: Failure::from(&error),
            },
        });
    }
    Ok(Reply::Compiled {
        parts,
        inline,
        weld_epsilon_ldu: WELD_EPSILON_LDU,
    })
}

const PIECE_SEGMENT: &str = "piece";

fn recorded_rows(input: &RecordedIdentificationInput) -> Result<RecordedIdentification, String> {
    let rows = input;
    let count = rows.line.len();
    if [
        rows.line_kind.len(),
        rows.axis.len(),
        rows.printed.len(),
        rows.identified.len(),
    ]
    .iter()
    .any(|&len| len != count)
    {
        return Err("the recorded identification's columns have different lengths".to_string());
    }
    let mut keyed = Vec::with_capacity(count);
    for row in 0..count {
        let kind = match rows.line_kind[row].as_str() {
            "instance" => AuthoredLineKind::Instance,
            "placement" => AuthoredLineKind::Placement,
            other => {
                return Err(format!(
                    "the recorded identification names a {other} line, not an instance or placement"
                ))
            }
        };
        let identified = rows.identified[row]
            .as_ref()
            .map(recorded_rational)
            .transpose()?;
        keyed.push((
            (kind, rows.line[row], rows.axis[row]),
            RecordedRow {
                printed: rows.printed[row].clone(),
                identified,
            },
        ));
    }
    RecordedIdentification::new(&input.model, keyed)
}

fn recorded_rational(input: &RationalInput) -> Result<Rational, String> {
    let parse = |text: &str| {
        text.parse::<i128>().map_err(|e| {
            format!("the recorded identification has a value {text} that isn't an integer: {e}")
        })
    };
    let denominator = parse(&input.denominator)?;
    if denominator <= 0 {
        return Err(format!(
            "the recorded identification has a denominator {denominator} that isn't positive"
        ));
    }
    Ok(Rational {
        numerator: parse(&input.numerator)?,
        denominator,
    })
}

fn piece_mask(mask: &[u8], drawn: usize) -> Result<Vec<bool>, String> {
    if mask.len() != drawn {
        return Err(format!(
            "bake got a piece mask for {} instances, but {drawn} are drawn",
            mask.len()
        ));
    }
    let piece: Vec<bool> = mask.iter().map(|&kept| kept != 0).collect();
    if !piece.contains(&true) {
        return Err("bake got a piece mask that keeps no drawn instance".to_string());
    }
    Ok(piece)
}

fn drawn_instances(
    source: &str,
    mask: &[u8],
    options: BakeOptions,
) -> Result<Vec<ModelInstance>, String> {
    let model = bake_model_with(source, options).map_err(|e| e.to_string())?;
    if mask.len() != model.instances.len() {
        return Err(format!(
            "bake got a drawn mask for {} instances, but the model has {}",
            mask.len(),
            model.instances.len()
        ));
    }
    Ok(model
        .instances
        .into_iter()
        .zip(mask)
        .filter(|(_, &drawn)| drawn != 0)
        .map(|(instance, _)| instance)
        .collect())
}

struct BakeClosure<'a> {
    stud_primitives: &'a [String],
    records: &'a RecordShelf,
    vehicles: Option<(&'a VehicleInputs, Vec<&'a [PartFace]>)>,
}

fn scan_closures<'r, L: Library>(
    library: &L,
    lod: Lod,
    references: impl IntoIterator<Item = &'r str>,
) {
    let mut scan = Flattener::new(library, lod, &[]);
    let mut scanned: HashSet<&str> = HashSet::new();
    for reference in references {
        if scanned.insert(reference) {
            scan.closure(reference);
        }
    }
}

fn missing_bake_files(
    library: &TrackingLibrary,
    drawn: &[ModelInstance],
    closure: &BakeClosure,
) -> Result<Vec<String>, String> {
    scan_closures(
        library,
        Lod::Standard,
        drawn
            .iter()
            .map(|instance| instance.part.as_str())
            .filter(|reference| !closure.records.contains_key(*reference))
            .chain(closure.stud_primitives.iter().map(String::as_str)),
    );
    if let Some((vehicles, faces)) = &closure.vehicles {
        scan_closures(
            library,
            Lod::Low,
            closure.stud_primitives.iter().map(String::as_str),
        );
        let recorded: Vec<usize> = (0..drawn.len())
            .filter(|&i| closure.records.contains_key(drawn[i].part.as_str()))
            .collect();
        let instances: Vec<ModelInstance> = recorded.iter().map(|&i| drawn[i].clone()).collect();
        let recorded_faces: Vec<&[PartFace]> = recorded
            .iter()
            .map(|&i| faces.get(i).copied().unwrap_or_default())
            .collect();
        let gear = RunningGear {
            rails: &vehicles.rails()?,
            stud_primitives: closure.stud_primitives,
        };
        if let Ok(members) = measured_members(
            library,
            &instances,
            &recorded_faces,
            gear,
            known_parts(closure.records),
        ) {
            scan_closures(
                library,
                Lod::Standard,
                members
                    .iter()
                    .map(|&member| instances[member].part.as_str()),
            );
        }
    }
    Ok(library.take_requested())
}

fn bake(
    library: &TrackingLibrary,
    records: &RecordShelf,
    drawn: &[ModelInstance],
    inputs: &BakeInputs,
    decoded: Duration,
    kept: Option<KeptParts>,
    body: &mut Body,
) -> (Reply, Option<KeptParts>) {
    let closure = BakeClosure {
        stud_primitives: inputs.stud_primitives,
        records,
        vehicles: None,
    };
    let requested = match missing_bake_files(library, drawn, &closure) {
        Ok(requested) => requested,
        Err(message) => return (Reply::BakeFailed { message }, None),
    };
    if !requested.is_empty() {
        return (Reply::Need { paths: requested }, None);
    }
    let baked = bake_drawn(library, records, drawn, inputs, decoded, kept, body);
    let requested = library.take_requested();
    if !requested.is_empty() {
        return (Reply::Need { paths: requested }, None);
    }
    match baked {
        Ok((reply, parts)) => (reply, Some(parts)),
        Err(message) => (Reply::BakeFailed { message }, None),
    }
}

fn bake_drawn(
    library: &TrackingLibrary,
    records: &RecordShelf,
    drawn: &[ModelInstance],
    inputs: &BakeInputs,
    decoded: Duration,
    kept: Option<KeptParts>,
    body: &mut Body,
) -> Result<(Reply, KeptParts), String> {
    let mut phases = BakePhases {
        decode_ms: ms(decoded),
        ..BakePhases::default()
    };
    let resumed_parts = kept.as_ref().map_or(0, KeptParts::part_count);
    let baker = match kept {
        Some(parts) => ModelBaker::resume(library, parts),
        None => ModelBaker::new(
            library,
            inputs.stud_primitives.to_vec(),
            inputs.unofficial_allowlist.to_vec(),
            inputs.translucent.clone(),
            inputs.table_depth,
        )
        .map_err(|e| e.to_string())?,
    };
    let mut baker = baker.with_records(records);
    let mut shapes: HashMap<&str, (Option<usize>, LatticeShape)> = HashMap::new();
    for (index, instance) in drawn.iter().enumerate() {
        let part = inputs.faces.as_ref().map(|faces| faces.part_of(index));
        if let Some((first, _)) = shapes.get(instance.part.as_str()) {
            if *first != part {
                return Err(format!(
                    "instances of {} name different connector face parts",
                    instance.part
                ));
            }
            continue;
        }
        let resolving = Instant::now();
        let shape = baker
            .lattice_shape(&instance.part)
            .map_err(|e| format!("{}: {e}", instance.part))?;
        let receptors = match (&inputs.faces, part) {
            (Some(faces), Some(part)) => faces.receptors_of_part(part),
            _ => Vec::new(),
        };
        let resolved = ms(resolving.elapsed());
        if records.contains_key(&instance.part) {
            phases.decode_ms += resolved;
        } else {
            phases.compile_ms += resolved;
        }
        shapes.insert(&instance.part, (part, shape.with_receptors(receptors)));
    }
    let drawn_shapes: Vec<&LatticeShape> = drawn
        .iter()
        .map(|instance| &shapes[instance.part.as_str()].1)
        .collect();
    let latticing = Instant::now();
    let seated = inputs.faces.as_ref().map(|_| {
        baker
            .seated(drawn, &drawn_shapes)
            .map_err(|error| error.to_string())
    });
    let seated_lattice_ms = ms(latticing.elapsed());
    let moved_for_visibility = match (&seated, inputs.seat_offset) {
        (None, Some(offset)) => Some(translated(drawn, offset)),
        _ => None,
    };
    let drawn: &[ModelInstance] = match (&seated, &moved_for_visibility) {
        (Some(Ok(seated)), _) => &seated.instances,
        (_, Some(moved)) => moved,
        _ => drawn,
    };
    let kept_piece: Vec<ModelInstance>;
    let geometry: &[ModelInstance] = match &inputs.piece {
        Some(mask) => {
            kept_piece = drawn
                .iter()
                .zip(mask)
                .filter(|(_, &kept)| kept)
                .map(|(instance, _)| instance.clone())
                .collect();
            &kept_piece
        }
        None => drawn,
    };
    let (glyph, glyph_issue) = placed_glyph(
        body,
        inputs.glyph.then(|| {
            baker
                .glyph(geometry)
                .map(|glyph| glyph.encode())
                .map_err(|e| e.to_string())
        }),
    );
    let Some(faces) = &inputs.faces else {
        let covering = Instant::now();
        let cover = baker
            .cover(geometry, None, inputs.shard)
            .map_err(|e| e.to_string())?;
        phases.cover_ms = ms(covering.elapsed());
        put_cover(body, &cover)?;
        let reply = Reply::Baked {
            instances: geometry.len(),
            recorded_parts: baker.recorded_parts(),
            resumed_parts,
            lattice: None,
            lattice_issue: None,
            seat_refusals: Vec::new(),
            cover: Cover::from(&cover),
            vehicles: None,
            vehicle_issue: None,
            glyph,
            glyph_issue,
            phases,
            blobs: body.take_blobs(),
        };
        return Ok((reply, baker.keep()));
    };
    let (lattice, lattice_issue, seat_refusals) = match &seated {
        Some(Ok(seated)) => (
            seated.seating.lattice.as_ref().ok().cloned(),
            seated.seating.issue(),
            seated
                .seating
                .refused
                .iter()
                .map(SeatRefusal::from)
                .collect(),
        ),
        Some(Err(error)) => (None, Some(error.clone()), Vec::new()),
        None => (None, None, Vec::new()),
    };
    phases.lattice_ms = seated_lattice_ms;
    let (lattice, underside) = match &inputs.piece {
        Some(_) => {
            let around: Vec<LatticeInstance> = geometry
                .iter()
                .map(|instance| {
                    let shape = &shapes[instance.part.as_str()].1;
                    LatticeInstance {
                        matrix: &instance.matrix,
                        studs: &shape.studs,
                        receptors: &[],
                        bounds_min: shape.bounds[0],
                        bounds_max: shape.bounds[1],
                    }
                })
                .collect();
            (
                lattice.map(|whole| whole.around(&around)),
                Some(baker.underside(drawn).map_err(|e| e.to_string())?),
            )
        }
        None => (lattice, None),
    };
    let covering = Instant::now();
    let cover = baker
        .cover_resting_on(geometry, lattice.as_ref(), underside, inputs.shard)
        .map_err(|e| e.to_string())?;
    phases.cover_ms = ms(covering.elapsed());
    put_cover(body, &cover)?;
    let detecting = Instant::now();
    let drawn_faces = faces.of_instances();
    let geometry_faces: Vec<&[PartFace]> = match &inputs.piece {
        Some(mask) => drawn_faces
            .iter()
            .zip(mask)
            .filter(|(_, &kept)| kept)
            .map(|(faces, _)| *faces)
            .collect(),
        None => drawn_faces,
    };
    let (vehicles, vehicle_issue) = match inputs.vehicles {
        None => (None, None),
        Some(vehicles) => match baker.vehicles(geometry, &geometry_faces, &vehicles.rails()?) {
            Ok(detected) => (Some(vehicle_headers(body, &detected)?), None),
            Err(error) => (None, Some(error.to_string())),
        },
    };
    phases.vehicles_ms = ms(detecting.elapsed());
    let reply = Reply::Baked {
        instances: geometry.len(),
        recorded_parts: baker.recorded_parts(),
        resumed_parts,
        lattice: lattice.as_ref().map(Lattice::from),
        lattice_issue,
        seat_refusals,
        cover: Cover::from(&cover),
        vehicles,
        vehicle_issue,
        glyph,
        glyph_issue,
        phases,
        blobs: body.take_blobs(),
    };
    Ok((reply, baker.keep()))
}

fn index_range(indices: &[usize], out: &mut Vec<u32>) -> Result<Range, String> {
    let start = out.len();
    for &index in indices {
        out.push(u32::try_from(index).map_err(|e| e.to_string())?);
    }
    Ok((start, indices.len()))
}

fn vehicle_headers(body: &mut Body, vehicles: &[Vehicle]) -> Result<Vec<VehicleHeader>, String> {
    let mut members = Vec::new();
    let mut bogie_instances = Vec::new();
    let mut headers = Vec::with_capacity(vehicles.len());
    for vehicle in vehicles {
        let members_range = index_range(&vehicle.body, &mut members)?;
        let bogies = vehicle
            .bogies
            .iter()
            .map(|bogie| {
                Ok(BogieHeader {
                    instances: index_range(&bogie.instances, &mut bogie_instances)?,
                    pivot: bogie.pivot,
                    axles: bogie.axles.clone(),
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        headers.push(VehicleHeader::new(vehicle, members_range, bogies));
    }
    body.blob("vehicleBody", &members);
    body.blob("bogieInstances", &bogie_instances);
    Ok(headers)
}

fn plates(columns: &[i32]) -> Result<Vec<i16>, String> {
    columns
        .iter()
        .map(|&plates| i16::try_from(plates).map_err(|e| e.to_string()))
        .collect()
}

fn u32_indices(indices: &[usize]) -> Result<Vec<u32>, String> {
    indices
        .iter()
        .map(|&index| u32::try_from(index).map_err(|e| e.to_string()))
        .collect()
}

fn put_cover(body: &mut Body, cover: &ModelCover) -> Result<(), String> {
    if let Some(cells) = &cover.cells {
        body.blob("footprint", &u32_indices(&cells.footprint)?);
        body.blob("flat", &u32_indices(&cells.flat)?);
        body.blob("columnBottom", &plates(&cells.column_bottom)?);
        body.blob("columnTop", &plates(&cells.column_top)?);
        body.blob("footingInstance", &u32_indices(&cells.footing.instance)?);
        body.blob("footingCell", &u32_indices(&cells.footing.cell)?);
        body.blob("partCell", &cells.part_cells.cell);
        body.blob("partInstance", &cells.part_cells.instance);
        body.blob("partBoxes", &cells.part_cells.boxes);
    }
    body.blob("visibleBits", &cover.visible_bits());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const RECORDED: &str = "recorded.dat";
    const OTHER_FORMAT: &str = "other-format.dat";
    const PLATE: &str =
        "0 A one-quad test part\n0 Name: recorded.dat\n4 16 0 0 0 20 0 0 20 0 20 0 0 20\n";
    const OTHER_FORMAT_RECORD: &[u8] = b"BRRBAKE0 written by a compiler of another record format";
    const SPACING_LDU: usize = 40;
    const TRUNCATED_RECORD_BYTES: usize = 20;

    fn readable_record() -> Vec<u8> {
        let mut library = TrackingLibrary::default();
        library.extend(
            "plate",
            [(format!("parts/{RECORDED}"), PLATE.to_string())],
            [],
        );
        let options = CompileOptions {
            lod: Lod::Standard,
            ..CompileOptions::default()
        };
        let compiled = compile_part(&library, RECORDED, &options).expect("the plate compiles");
        let bounds = part_bounds(&library, RECORDED).expect("the plate has bounds");
        BakeRecord::of(&compiled, bounds)
            .encode()
            .expect("the record encodes")
    }

    fn bake_needs(offered: &[(&str, &[u8])]) -> Value {
        let source: String = offered
            .iter()
            .enumerate()
            .map(|(i, (reference, _))| {
                format!(
                    "1 16 {} 0 0 1 0 0 0 1 0 0 0 1 {reference}\n",
                    i * SPACING_LDU
                )
            })
            .collect();
        let mut payload = Vec::new();
        let mut range = |bytes: &[u8]| {
            let offset = payload.len();
            payload.extend_from_slice(bytes);
            json!([offset, bytes.len()])
        };
        let source_range = range(source.as_bytes());
        let drawn_range = range(&vec![1; offered.len()]);
        let files: Vec<Value> = offered
            .iter()
            .map(|(reference, bytes)| json!({ "reference": reference, "bytes": range(bytes) }))
            .collect();
        let references: Vec<&str> = offered.iter().map(|(reference, _)| *reference).collect();
        let header = serde_json::to_vec(&json!({
            "request": { "op": "bakeNeeds", "studPrimitives": [] },
            "segments": { "source": source_range, "drawn": drawn_range },
            "records": { "key": "records", "files": files, "references": references },
        }))
        .expect("the header encodes");
        let mut input = u32::try_from(header.len())
            .expect("the header fits")
            .to_le_bytes()
            .to_vec();
        input.extend_from_slice(&header);
        input.extend_from_slice(&payload);
        let reply = Session::default().handle(&input);
        let length = u32::from_le_bytes(reply[..4].try_into().expect("a length prefix")) as usize;
        serde_json::from_slice(&reply[4..4 + length]).expect("a JSON reply header")
    }

    #[test]
    fn a_bake_compiles_a_part_whose_record_is_in_another_format_and_bakes_the_rest_from_their_records(
    ) {
        let readable = readable_record();

        let reply = bake_needs(&[(RECORDED, &readable), (OTHER_FORMAT, OTHER_FORMAT_RECORD)]);

        assert_eq!(reply["status"], "need", "{reply}");
        let paths: Vec<&str> = reply["paths"]
            .as_array()
            .expect("the reply lists paths")
            .iter()
            .map(|path| path.as_str().expect("a path"))
            .collect();
        assert!(!paths.is_empty());
        assert!(
            paths.iter().all(|path| path.ends_with(OTHER_FORMAT)),
            "{paths:?}"
        );
    }

    #[test]
    fn a_bake_refuses_a_malformed_record_in_its_own_format() {
        let readable = readable_record();

        let reply = bake_needs(&[(RECORDED, &readable[..TRUNCATED_RECORD_BYTES])]);

        assert_eq!(reply["status"], "error", "{reply}");
        assert!(
            reply["message"]
                .as_str()
                .is_some_and(|message| message.starts_with(&format!("bake record for {RECORDED}"))),
            "{reply}"
        );
    }
}
