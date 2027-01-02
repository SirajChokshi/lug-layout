#![forbid(unsafe_code)]

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use brick_compile::bake::{
    known_parts, translated, KeptParts, LatticeShape, ModelBaker, RecordShelf,
};
use brick_compile::bluebrick::read_bbm;
use brick_compile::bluebrick::relay::relay;
use brick_compile::compile::{compile_stud_meshes, rolling_mode_from_studs};
use brick_compile::file_reasons::{model_reason, seating_reason};
use brick_compile::inline::compare_inline_part;
use brick_compile::kept_joints::keep_authored_joints;
use brick_compile::layout_frames::layout_frames;
use brick_compile::record::{BakeRecord, RecordError};
use brick_compile::track_geometry::{reach_track_geometry, track_geometry};
use brick_compile::vehicle::{
    measured_members, part_bounds, wheelset_rides_json, PartFace, RunningGear, Vehicle,
};
use brick_compile::{compile_part, CompileError, CompileOptions, CompiledPart};
use brick_extract::TechnicPrimitives;
use brick_glyph::{GlyphBaker, StudMeshes};
use brick_ldraw::authored::Rational;
use brick_ldraw::colors::ColourTable;
use brick_ldraw::flatten::Flattener;
use brick_ldraw::layout_parts::{layout_parts, LayoutParts};
use brick_ldraw::ldcad_path::FlexibleDonors;
use brick_ldraw::library::{resolve_reference, Library};
use brick_ldraw::model::{
    mpd_sections, submodel_index, AuthoredLineKind, BakeOptions, FileColour, ModelError,
    ModelInstance, ModelSource, RecordedIdentification, RecordedRow, UndrawnSections,
};
use brick_ldraw::part_files::{assemble_part_files, ChosenFile};
use brick_ldraw::shape::{model_shape, source_shape};
use brick_ldraw::Lod;
use brick_solid::cover::{CoverShard, ModelCover};
use brick_solid::lattice::LatticeInstance;
use brick_solid::mesh::WELD_EPSILON_LDU;
#[cfg(feature = "studio")]
use brick_studio::{read_io, StudioArchive, StudioError};

#[cfg(feature = "studio")]
pub const MAX_STUDIO_HEADER_BYTES: usize = 0x1fff_ffe8;
const BAKE_RECORD_LOD: &str = "bake records exist only at the standard LOD";
const GLYPH_LOD: &str = "plan glyphs exist only at the standard LOD";
#[cfg(not(feature = "studio"))]
const WITHOUT_STUDIO: &str =
    "this compiler module was built without the Studio reader (the studio feature)";
const PIPELINE_ONLY_SOURCES: &str =
    "third-party curve sources are measured only by the asset pipeline";
static NO_RECORDS: std::sync::LazyLock<RecordShelf> = std::sync::LazyLock::new(RecordShelf::new);

use crate::clock::Stopwatch;
use crate::connectors::{ConnectorInference, InferenceFiles, PartInference};
use crate::faces::DrawnFaces;
#[cfg(feature = "studio")]
use crate::frame::header_fits;
use brick_ldraw::export::write_layout;

use crate::frame::{respond, split, Body, Request};
use crate::layout_file::layout_file;
use crate::reply::{
    AssembledFileReply, AuthoredIdentification, BakePhases, Cover, Failure, FileColor,
    InlineOutcome, InlinePair, Lattice, LayoutPartReply, LooseGeometry, LsynthGroup, PartOutcome,
    Reply, SeatRefusal, Section, Unseatable,
};
use crate::request::{
    colour_table, FlexibleDonorsInput, FreeConnector, GlyphInputs, InlineCheck, KeptAuthored,
    Operation, Range, RationalInput, RecordedIdentificationInput, VehicleInputs,
};
use crate::tracking::TrackingLibrary;
use crate::wire;

#[derive(Default)]
pub struct Session {
    pub(crate) library: TrackingLibrary,
    records: RecordShelf,
    other_format_records: HashSet<String>,
    records_key: String,
    records_offered: bool,
    decoded_since_bake: f64,
    kept: Option<KeptBake>,
    model: LastModel,
}

struct ReadModel {
    text: String,
    flexible_donors: Option<FlexibleDonors>,
    source: ModelSource,
}

#[derive(Default)]
struct LastModel(Option<ReadModel>);

impl LastModel {
    fn read(&mut self, text: String, flexible_donors: Option<&FlexibleDonors>) -> &ReadModel {
        let kept = self
            .0
            .take()
            .filter(|kept| kept.text == text && kept.flexible_donors.as_ref() == flexible_donors);
        self.0.insert(kept.unwrap_or_else(|| ReadModel {
            source: ModelSource::read(&text, flexible_donors),
            flexible_donors: flexible_donors.cloned(),
            text,
        }))
    }
}

struct KeptBake {
    library: String,
    records: String,
    offered: Vec<String>,
    parts: KeptParts,
}

impl KeptBake {
    fn resumable(
        self,
        library: &str,
        records: &str,
        offered: &[String],
        inputs: &BakeInputs,
    ) -> Option<KeptParts> {
        let serves = self.parts.serves(
            inputs.stud_primitives,
            inputs.unofficial_allowlist,
            &inputs.colours,
            inputs.table_depth,
        );
        (self.library == library && self.records == records && self.offered == offered && serves)
            .then_some(self.parts)
    }
}

struct BakeInputs<'a> {
    stud_primitives: &'a [String],
    unofficial_allowlist: &'a [String],
    colours: ColourTable,
    table_depth: f64,
    vehicles: Option<&'a VehicleInputs>,
    shard: CoverShard,
    faces: Option<DrawnFaces>,
    glyph: bool,
    piece: Option<Vec<bool>>,
    seat_offset: Option<[f64; 2]>,
    free_connectors: &'a [FreeConnector],
    framed_by_origin: bool,
    file_colours: Vec<FileColour>,
}

struct PartGlyphs {
    studs: StudMeshes,
    colours: ColourTable,
}

impl PartGlyphs {
    fn compile(
        library: &TrackingLibrary,
        stud_primitives: &[String],
        unofficial_allowlist: &[String],
        colours: ColourTable,
    ) -> Result<Self, CompileError> {
        Ok(PartGlyphs {
            studs: compile_stud_meshes(library, stud_primitives, unofficial_allowlist)?,
            colours,
        })
    }

    fn encoded(&self, part: &CompiledPart) -> Result<Vec<u8>, String> {
        GlyphBaker::new(&self.studs, &self.colours)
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
        let reply = self.dispatch(input, &mut body).unwrap_or_else(Reply::error);
        self.library.release_temporary();
        respond(&reply, &body.into_bytes())
    }

    fn dispatch(&mut self, input: &[u8], body: &mut Body) -> Result<Reply, String> {
        let request = split(input)?;
        let flexible_donors = request
            .envelope
            .flexible_donors
            .as_ref()
            .map(FlexibleDonorsInput::table);
        self.extend_library(&request)?;
        if let Some(donors) = flexible_donors.as_ref() {
            self.library.rebuild_paths(donors);
        }
        self.shelve_records(&request)?;
        match &request.envelope.request {
            Operation::ReadModel {
                omr_authoring_identification,
                authored_pose_parts,
                kept_authored,
                recorded_identification,
            } => {
                let recorded = recorded_identification
                    .as_ref()
                    .map(recorded_rows)
                    .transpose()?;
                read_model(
                    self.model.read(
                        request.text(wire::segment::SOURCE)?,
                        flexible_donors.as_ref(),
                    ),
                    kept_authored
                        .as_ref()
                        .map(KeptAuthored::joints)
                        .transpose()?
                        .unwrap_or_default()
                        .options(&BakeOptions {
                            omr_authoring_identification: *omr_authoring_identification,
                            authored_pose_parts: authored_pose_parts.iter().cloned().collect(),
                            recorded: recorded.as_ref(),
                            ..BakeOptions::default()
                        }),
                    body,
                )
            }
            #[cfg(feature = "studio")]
            Operation::ReadStudio {} => Ok(match read_io(request.segment(wire::segment::IO)?) {
                Ok(archive) => studio_read(archive, MAX_STUDIO_HEADER_BYTES),
                Err(error) => Reply::from(error),
            }),
            #[cfg(not(feature = "studio"))]
            Operation::ReadStudio {} => Ok(Reply::error(WITHOUT_STUDIO.to_string())),
            Operation::WriteLayout {} => {
                let layout = layout_file(&request.text(wire::segment::SOURCE)?)?;
                write_layout(&layout, &self.library.loaded_paths())
                    .map(|text| Reply::LayoutWritten { text })
            }
            Operation::LayoutParts { file_name } => split_layout(
                file_name,
                self.model.read(
                    request.text(wire::segment::SOURCE)?,
                    flexible_donors.as_ref(),
                ),
            ),
            Operation::AssemblePartFiles { files } => {
                let files: Vec<ChosenFile> = files.iter().map(ChosenFile::from).collect();
                Ok(Reply::PartFilesAssembled {
                    files: assemble_part_files(&files)
                        .into_iter()
                        .map(AssembledFileReply::from)
                        .collect(),
                })
            }
            Operation::ReadBlueBrick {} => {
                Ok(match read_bbm(request.segment(wire::segment::BBM)?) {
                    Ok(map) => Reply::BlueBrickRead { map },
                    Err(error) => Reply::from(error),
                })
            }
            Operation::RelayBlueBrick { query } => {
                Ok(match read_bbm(request.segment(wire::segment::BBM)?) {
                    Ok(map) => match relay(&map, query) {
                        Ok(relay) => Reply::BlueBrickRelayed { relay },
                        Err(message) => Reply::error(message),
                    },
                    Err(error) => Reply::from(error),
                })
            }
            Operation::LayoutFrames { pieces } => Ok(Reply::LayoutFramed {
                layout: layout_frames(pieces),
            }),
            Operation::WheelsetRides { surfaces, heads } => Ok(
                match wheelset_rides_json(
                    serde_json::json!({ "surfaces": surfaces, "heads": heads }),
                ) {
                    Ok(mut reply) => Reply::WheelsetRides {
                        wheelsets: reply["wheelsets"].take(),
                    },
                    Err(message) => Reply::error(message),
                },
            ),
            Operation::TrackGeometry { query } if crate::facts::handles(query) => {
                let baked = if self.records_offered {
                    &self.records
                } else {
                    &NO_RECORDS
                };
                let kept = self
                    .kept
                    .as_ref()
                    .filter(|kept| kept.library == self.library.key())
                    .map(|kept| &kept.parts);
                let result = crate::facts::measure(query, &self.library, baked, kept);
                let paths = self.library.take_requested();
                if !paths.is_empty() {
                    return Ok(Reply::Need {
                        paths,
                        optional: Vec::new(),
                    });
                }
                result.map(|result| Reply::TrackGeometry { result })
            }
            Operation::TrackGeometry { query } => {
                reach_track_geometry(query, &self.library);
                let paths = self.library.take_requested();
                if !paths.is_empty() {
                    return Ok(Reply::Need {
                        paths,
                        optional: Vec::new(),
                    });
                }
                #[cfg(feature = "plugins")]
                let mut asked = lug_engine::track::joint_replies::without_models(
                    &lug_engine::track::subplacements::SubplacementMode::without_identification(
                        query,
                    ),
                );
                #[cfg(not(feature = "plugins"))]
                let asked = query.clone();
                #[cfg(feature = "plugins")]
                let mut result = track_geometry(&asked, &self.library, &|_| {
                    Err::<TrackingLibrary, String>(PIPELINE_ONLY_SOURCES.to_string())
                });
                #[cfg(not(feature = "plugins"))]
                let result = track_geometry(&asked, &self.library, &|_| {
                    Err::<TrackingLibrary, String>(PIPELINE_ONLY_SOURCES.to_string())
                });
                #[cfg(feature = "plugins")]
                let mut failure = None;
                #[cfg(feature = "plugins")]
                while let Err(error) = &result {
                    let Some(next) = lug_engine::track::joint_replies::without_joint_curves(
                        &asked,
                        &self.library,
                        error,
                    ) else {
                        if let Some(first) = failure.take() {
                            result = Err(first);
                        }
                        break;
                    };
                    failure.get_or_insert_with(|| error.clone());
                    asked = next;
                    result = track_geometry(&asked, &self.library, &|_| {
                        Err::<TrackingLibrary, String>(PIPELINE_ONLY_SOURCES.to_string())
                    });
                }
                #[cfg(feature = "plugins")]
                let result = match (result, failure) {
                    (Ok(reply), Some(first))
                        if !lug_engine::track::joint_replies::recovered_joint_curves(
                            query,
                            &asked,
                            &reply,
                            &self.library,
                        ) =>
                    {
                        Err(first)
                    }
                    (result, _) => result,
                };
                #[cfg(feature = "plugins")]
                let result = result.map(|reply| {
                    let probe = lug_engine::track::joint_replies::gate_probe(query, &self.library)
                        .and_then(|probe| {
                            track_geometry(&probe, &self.library, &|_| {
                                Err::<TrackingLibrary, String>(PIPELINE_ONLY_SOURCES.to_string())
                            })
                            .ok()
                        });
                    lug_engine::track::joint_replies::complete(
                        &lug_engine::track::subplacements::SubplacementMode::without_identification(
                            query,
                        ),
                        reply,
                        probe.as_ref(),
                        &self.library,
                        &wheelset_rides_json,
                    )
                });
                let paths = self.library.take_requested();
                if !paths.is_empty() {
                    return Ok(Reply::Need {
                        paths,
                        optional: Vec::new(),
                    });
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
                let glyph_colours = glyphs
                    .as_ref()
                    .map(|inputs: &GlyphInputs| colour_table(&inputs.colors))
                    .transpose()?;
                let part_glyphs = glyph_colours.map(|colours| {
                    PartGlyphs::compile(
                        &self.library,
                        stud_primitives,
                        unofficial_allowlist,
                        colours,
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
                    ..CompileOptions::default()
                };
                let inference = ConnectorInference::new(connectors)?;
                let model = request.text(wire::segment::SOURCE)?;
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
                let model = self.model.read(
                    request.text(wire::segment::SOURCE)?,
                    flexible_donors.as_ref(),
                );
                let drawn = drawn_instances(
                    model,
                    request.segment(wire::segment::DRAWN)?,
                    BakeOptions::default(),
                )?
                .instances;
                let faces = DrawnFaces::read(&request, drawn.len())?;
                let closure = BakeClosure {
                    stud_primitives,
                    records: self.offered(),
                    vehicles: vehicles
                        .as_ref()
                        .map(|inputs| (inputs, faces.of_instances())),
                };
                let (paths, optional) = missing_bake_files(&self.library, &drawn, &closure)?;
                Ok(if paths.is_empty() {
                    Reply::Complete
                } else {
                    Reply::Need { paths, optional }
                })
            }
            Operation::Bake {
                stud_primitives,
                unofficial_allowlist,
                colors,
                table_depth_ldu,
                vehicles,
                shard,
                keep_parts,
                omr_authoring_identification,
                authored_pose_parts,
                kept_authored,
                recorded_identification,
                glyph,
                seat_offset,
                free_connectors,
            } => {
                let model = self.model.read(
                    request.text(wire::segment::SOURCE)?,
                    flexible_donors.as_ref(),
                );
                let mask = request.segment(wire::segment::DRAWN)?;
                let recorded = recorded_identification
                    .as_ref()
                    .map(recorded_rows)
                    .transpose()?;
                let visibility_only = shard.is_some_and(|shard| shard.visibility_only);
                let faces = if visibility_only {
                    None
                } else {
                    Some(DrawnFaces::read(
                        &request,
                        mask.iter().filter(|&&drawn| drawn != 0).count(),
                    )?)
                };
                let identification = BakeOptions {
                    omr_authoring_identification: *omr_authoring_identification,
                    authored_pose_parts: authored_pose_parts.iter().cloned().collect(),
                    recorded: recorded.as_ref(),
                    ..BakeOptions::default()
                };
                let given = kept_authored
                    .as_ref()
                    .map(KeptAuthored::joints)
                    .transpose()?
                    .unwrap_or_default();
                let kept_joints = match (kept_authored, &faces, &recorded) {
                    (None, Some(faces), None) => keep_authored_joints(
                        &model.source,
                        &identification,
                        &mask.iter().map(|&drawn| drawn != 0).collect::<Vec<_>>(),
                        &faces.of_instances(),
                    )
                    .map_err(|e| e.to_string())?,
                    _ => given,
                };
                let Drawn {
                    instances: drawn,
                    framed_by_origin,
                    origin_frame,
                    file_colours,
                } = drawn_instances(model, mask, kept_joints.clone().options(&identification))?;
                let piece = if request.has_segment(wire::segment::PIECE) {
                    Some(piece_mask(
                        request.segment(wire::segment::PIECE)?,
                        drawn.len(),
                    )?)
                } else {
                    None
                };
                let inputs = BakeInputs {
                    stud_primitives,
                    unofficial_allowlist,
                    colours: colour_table(colors)?,
                    table_depth: *table_depth_ldu,
                    vehicles: vehicles.as_ref(),
                    shard: shard.map_or(Ok(CoverShard::WHOLE), |shard| shard.cover())?,
                    faces,
                    glyph: *glyph,
                    piece,
                    seat_offset: *seat_offset,
                    free_connectors,
                    framed_by_origin,
                    file_colours,
                };
                let decoded = std::mem::take(&mut self.decoded_since_bake);
                let offered = self.offered_references();
                let kept = self.kept.take().and_then(|kept| {
                    kept.resumable(self.library.key(), &self.records_key, &offered, &inputs)
                });
                let (mut reply, parts) = bake(
                    &self.library,
                    self.offered(),
                    &drawn,
                    &inputs,
                    decoded,
                    kept,
                    body,
                );
                if let Reply::Baked {
                    origin_frame: reported,
                    ..
                } = &mut reply
                {
                    *reported = origin_frame;
                }
                if *omr_authoring_identification {
                    if let Reply::Baked {
                        kept_authored: reported,
                        ..
                    } = &mut reply
                    {
                        *reported = Some(KeptAuthored::from(&kept_joints));
                    }
                }
                if *keep_parts {
                    self.kept = parts.map(|parts| KeptBake {
                        library: self.library.key().to_string(),
                        records: self.records_key.clone(),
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
        brick_math::sort(&mut references);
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
        let decoding = Stopwatch::start();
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
        self.decoded_since_bake += decoding.elapsed_ms();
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

fn split_layout(file_name: &str, read: &ReadModel) -> Result<Reply, String> {
    let model = match read.source.bake(BakeOptions::default()) {
        Ok(model) => model,
        Err(error) => return Ok(unread_model(&error)),
    };
    let LayoutParts { texts, parts } = layout_parts(file_name, &read.text, &model.inline_parts)?;
    Ok(Reply::LayoutSplit {
        texts,
        parts: parts.into_iter().map(LayoutPartReply::from).collect(),
    })
}

fn unread_model(error: &ModelError) -> Reply {
    Reply::Error {
        message: error.to_string(),
        reason: model_reason(error),
    }
}

fn read_model(read: &ReadModel, options: BakeOptions, body: &mut Body) -> Result<Reply, String> {
    let pose_parts = options.authored_pose_parts.clone();
    let rebake = !options.omr_authoring_identification
        || !options.kept_authored.is_empty()
        || !options.carried.is_empty()
        || options.recorded.is_some();
    let model = match read.source.bake(options) {
        Ok(model) => model,
        Err(error) => return Ok(unread_model(&error)),
    };
    let shape = if rebake {
        source_shape(&read.text, &pose_parts)
    } else {
        model_shape(&model)
    };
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
    body.blob(wire::blob::INSTANCE_PART, &parts);
    body.blob(wire::blob::INSTANCE_COLOR, &colors);
    body.blob(wire::blob::INSTANCE_TRANSFORM, &transforms);
    body.blob(wire::blob::INSTANCE_SUBMODEL, &holders);
    body.blob(wire::blob::SUBMODEL_PARENT, &parents);
    body.blob(wire::blob::SUBMODEL_MATRIX, &model.submodel_matrices());
    body.blob(wire::blob::INSTANCE_LSYNTH, &model.lsynth.instance_element);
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
        damaged_lines: model.damaged_lines,
        file_colors: model
            .file_colours
            .into_iter()
            .map(FileColor::from)
            .collect(),
        instances: count,
        shape,
        lsynth: model
            .lsynth
            .labels
            .iter()
            .enumerate()
            .map(|(at, label)| LsynthGroup {
                label: label.clone(),
                color: model.lsynth.colors[at],
                unverified: model.lsynth.unverified[at],
                provenance: model.lsynth.provenance[at].clone(),
            })
            .collect(),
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
    let inference_files = InferenceFiles::of(library);
    let mut inferring = None;
    let mut parts = Vec::with_capacity(references.len());
    for reference in references {
        let wanted = inference.wants(reference);
        if wanted {
            inferring = inferring.or_else(|| inference.over(&inference_files).ok());
            if let (Some(ready), Some(path)) = (
                inferring.as_mut(),
                resolve_reference(library, options.lod, reference),
            ) {
                PartInference::reach(ready, &path);
            }
            let mut missing = library.take_requested();
            missing.extend(stud_needs.iter().cloned());
            if !missing.is_empty() {
                inferring = None;
                parts.push(PartOutcome::Need {
                    reference: reference.clone(),
                    paths: missing,
                });
                continue;
            }
        }
        let result = compiled_part(library, reference, options, records);
        let mut requested = library.take_requested();
        requested.extend(stud_needs.iter().cloned());
        let connectors = match &result {
            Ok((compiled, _)) if requested.is_empty() && wanted => {
                let header = &compiled.flattened_files[0].header;
                let license = header.license.as_deref().unwrap_or_default();
                let mut ready = match inferring.take() {
                    Some(ready) => ready,
                    None => inference.over(&inference_files)?,
                };
                let record = ready.record(reference, &compiled.path, license);
                requested = library.take_requested();
                if requested.is_empty() {
                    inferring = Some(ready);
                    Some(record)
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
    let sections = if inline_checks.is_empty() {
        HashMap::new()
    } else {
        mpd_sections(model)
    };
    let mut inline = Vec::with_capacity(inline_checks.len());
    for check in inline_checks {
        let result = compare_inline_part(library, &sections, &check.inline, &check.official);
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
    Ok(
        RecordedIdentification::new(&input.model, keyed, input.carried.groups()?)?
            .published_without(UndrawnSections::new(&input.undrawn_sections)),
    )
}

#[cfg(feature = "studio")]
pub fn studio_read(archive: StudioArchive, header_bytes: usize) -> Reply {
    let reply = Reply::from(archive);
    if header_fits(&reply, header_bytes) {
        reply
    } else {
        Reply::from(StudioError::TooLong)
    }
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

struct Drawn {
    instances: Vec<ModelInstance>,
    framed_by_origin: bool,
    origin_frame: Option<brick_compile::layout_frames::OriginFrame>,
    file_colours: Vec<FileColour>,
}

fn drawn_instances(read: &ReadModel, mask: &[u8], options: BakeOptions) -> Result<Drawn, String> {
    let model = read.source.bake(options).map_err(|e| e.to_string())?;
    if mask.len() != model.instances.len() {
        return Err(format!(
            "bake got a drawn mask for {} instances, but the model has {}",
            mask.len(),
            model.instances.len()
        ));
    }
    Ok(Drawn {
        framed_by_origin: model.framed_by_origin,
        origin_frame: brick_compile::layout_frames::origin_frame_record(&read.text, &model),
        file_colours: model.file_colours,
        instances: model
            .instances
            .into_iter()
            .zip(mask)
            .filter(|(_, &drawn)| drawn != 0)
            .map(|(instance, _)| instance)
            .collect(),
    })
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
) -> Result<(Vec<String>, Vec<String>), String> {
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
        let mut required: BTreeSet<String> = library.take_requested().into_iter().collect();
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
        let optional: Vec<String> = library
            .take_requested()
            .into_iter()
            .filter(|path| !required.contains(path))
            .collect();
        required.extend(optional.iter().cloned());
        return Ok((required.into_iter().collect(), optional));
    }
    Ok((library.take_requested(), Vec::new()))
}

fn bake(
    library: &TrackingLibrary,
    records: &RecordShelf,
    drawn: &[ModelInstance],
    inputs: &BakeInputs,
    decoded: f64,
    kept: Option<KeptParts>,
    body: &mut Body,
) -> (Reply, Option<KeptParts>) {
    let closure = BakeClosure {
        stud_primitives: inputs.stud_primitives,
        records,
        vehicles: None,
    };
    let requested = match missing_bake_files(library, drawn, &closure).map(|(paths, _)| paths) {
        Ok(requested) => requested,
        Err(message) => return (Reply::BakeFailed { message }, None),
    };
    if !requested.is_empty() {
        return (
            Reply::Need {
                paths: requested,
                optional: Vec::new(),
            },
            None,
        );
    }
    let baked = bake_drawn(library, records, drawn, inputs, decoded, kept, body);
    let requested = library.take_requested();
    if !requested.is_empty() {
        return (
            Reply::Need {
                paths: requested,
                optional: Vec::new(),
            },
            None,
        );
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
    decoded: f64,
    kept: Option<KeptParts>,
    body: &mut Body,
) -> Result<(Reply, KeptParts), String> {
    let mut phases = BakePhases {
        decode_ms: decoded,
        ..BakePhases::default()
    };
    let resumed_parts = kept.as_ref().map_or(0, KeptParts::part_count);
    let baker = match kept {
        Some(parts) => ModelBaker::resume(library, parts),
        None => ModelBaker::new(
            library,
            inputs.stud_primitives.to_vec(),
            inputs.unofficial_allowlist.to_vec(),
            inputs.colours.clone(),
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
        let resolving = Stopwatch::start();
        let shape = baker
            .lattice_shape(&instance.part)
            .map_err(|e| format!("{}: {e}", instance.part))?;
        let receptors = match (&inputs.faces, part) {
            (Some(faces), Some(part)) => faces.receptors_of_part(part),
            _ => Vec::new(),
        };
        let resolved = resolving.elapsed_ms();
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
    let latticing = Stopwatch::start();
    let seated = inputs.faces.as_ref().map(|_| {
        if inputs.framed_by_origin {
            baker.framed_by_origin(drawn, &drawn_shapes)
        } else {
            baker.seated(drawn, &drawn_shapes)
        }
    });
    let seated_lattice_ms = latticing.elapsed_ms();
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
                .glyph(geometry, &inputs.file_colours)
                .map(|glyph| glyph.encode())
                .map_err(|e| e.to_string())
        }),
    );
    let Some(faces) = &inputs.faces else {
        let covering = Stopwatch::start();
        let cover = baker
            .cover(geometry, &[], None, inputs.shard)
            .map_err(|e| e.to_string())?;
        phases.cover_ms = covering.elapsed_ms();
        put_cover(body, &cover)?;
        let reply = Reply::Baked {
            kept_authored: None,
            instances: geometry.len(),
            recorded_parts: baker.recorded_parts(),
            resumed_parts,
            lattice: None,
            origin_frame: None,
            lattice_issue: None,
            lattice_reason: None,
            off_grid_instances: Vec::new(),
            seat_refusals: Vec::new(),
            unseatable: Unseatable::default(),
            cover: Cover::from(&cover),
            vehicles: None,
            vehicle_issue: None,
            saved_vehicles: None,
            saved_vehicle_issue: None,
            glyph,
            glyph_issue,
            phases,
            blobs: body.take_blobs(),
        };
        return Ok((reply, baker.keep()));
    };
    let (lattice, lattice_issue, lattice_reason, seat_refusals) = match &seated {
        Some(Ok(seated)) => (
            seated.seating.lattice.as_ref().ok().cloned(),
            seated.seating.issue(),
            seating_reason(&seated.seating),
            seated
                .seating
                .refused
                .iter()
                .map(SeatRefusal::from)
                .collect(),
        ),
        Some(Err(error)) => (
            None,
            Some(error.to_string()),
            Some(error.reason()),
            Vec::new(),
        ),
        None => (None, None, None, Vec::new()),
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
    let covering = Stopwatch::start();
    let cover = baker
        .cover_resting_on(
            geometry,
            &geometry
                .iter()
                .map(|instance| &shapes[instance.part.as_str()].1)
                .collect::<Vec<&LatticeShape>>(),
            lattice.as_ref(),
            underside,
            inputs.shard,
        )
        .map_err(|e| e.to_string())?;
    phases.cover_ms = covering.elapsed_ms();
    put_cover(body, &cover)?;
    let detecting = Stopwatch::start();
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
    let unseatable = Unseatable::from(&faces.connector_sites(
        inputs.free_connectors,
        geometry,
        inputs.piece.as_deref(),
    ));
    let mut saved = None;
    let (vehicles, vehicle_issue, saved_vehicles, saved_vehicle_issue) = match inputs.vehicles {
        None => (None, None, None, None),
        Some(vehicles) => {
            let strict = baker.read_running(
                geometry,
                &geometry_faces,
                &vehicles.rails()?,
                Some(&mut saved),
            );
            let (detected, issue) = match strict {
                Ok((detected, issue)) => (Some(detected), issue),
                Err(error) => (None, Some(error.to_string())),
            };
            match saved {
                Some((saved, saved_issue)) => {
                    let has_strict = detected.is_some();
                    let strict_count = detected.as_ref().map_or(0, Vec::len);
                    let mut all = detected.unwrap_or_default();
                    all.extend(saved);
                    let mut headers = vehicle_headers(body, &all)?;
                    let saved_headers = headers.split_off(strict_count);
                    (
                        has_strict.then_some(headers),
                        issue,
                        Some(saved_headers),
                        saved_issue,
                    )
                }
                None => (
                    detected
                        .map(|detected| vehicle_headers(body, &detected))
                        .transpose()?,
                    issue,
                    None,
                    None,
                ),
            }
        }
    };
    phases.vehicles_ms = detecting.elapsed_ms();
    let reply = Reply::Baked {
        kept_authored: None,
        instances: geometry.len(),
        recorded_parts: baker.recorded_parts(),
        resumed_parts,
        lattice: lattice.as_ref().map(Lattice::from),
        off_grid_instances: brick_compile::layout_frames::off_grid_instances(
            &geometry
                .iter()
                .map(|instance| instance.matrix.m)
                .collect::<Vec<_>>(),
        ),
        origin_frame: None,
        lattice_issue,
        lattice_reason: lattice_reason.map(Box::new),
        seat_refusals,
        unseatable,
        cover: Cover::from(&cover),
        vehicles,
        vehicle_issue,
        saved_vehicles,
        saved_vehicle_issue,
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

fn vehicle_headers(body: &mut Body, vehicles: &[Vehicle]) -> Result<Vec<Vehicle<Range>>, String> {
    let mut members = Vec::new();
    let mut bogie_instances = Vec::new();
    let mut headers = Vec::with_capacity(vehicles.len());
    for vehicle in vehicles {
        let members_range = index_range(&vehicle.body, &mut members)?;
        let bogies = vehicle
            .bogies
            .iter()
            .map(|bogie| index_range(&bogie.instances, &mut bogie_instances))
            .collect::<Result<Vec<_>, String>>()?;
        headers.push(vehicle.with_instances(members_range, bogies));
    }
    body.blob(wire::blob::VEHICLE_BODY, &members);
    body.blob(wire::blob::BOGIE_INSTANCES, &bogie_instances);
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
        body.blob(wire::blob::FOOTPRINT, &u32_indices(&cells.footprint)?);
        body.blob(wire::blob::FLAT, &u32_indices(&cells.flat)?);
        body.blob(wire::blob::UNENCLOSED, &u32_indices(&cells.unenclosed)?);
        body.blob(wire::blob::COLUMN_BOTTOM, &plates(&cells.column_bottom)?);
        body.blob(wire::blob::COLUMN_TOP, &plates(&cells.column_top)?);
        body.blob(
            wire::blob::FOOTING_INSTANCE,
            &u32_indices(&cells.footing.instance)?,
        );
        body.blob(wire::blob::FOOTING_CELL, &u32_indices(&cells.footing.cell)?);
        body.blob(wire::blob::PART_CELL, &cells.part_cells.cell);
        body.blob(wire::blob::PART_INSTANCE, &cells.part_cells.instance);
        body.blob(wire::blob::PART_BOXES, &cells.part_cells.boxes);
        let meshes = &cells.part_cells.surface_meshes;
        body.blob(wire::blob::PART_SURFACE_VERTICES, &meshes.vertices);
        body.blob(wire::blob::PART_SURFACE_INDICES, &meshes.indices);
        body.blob(wire::blob::PART_SURFACE_MESHES, &meshes.meshes);
        body.blob(
            wire::blob::PART_SURFACE_INSTANCE_MESH,
            &meshes.instance_mesh,
        );
        body.blob(
            wire::blob::PART_SURFACE_INSTANCE_MATRIX,
            &meshes.instance_matrix,
        );
        body.blob(wire::blob::PART_AIMS, &cells.part_cells.aims);
    }
    body.blob(wire::blob::VISIBLE_BITS, &cover.visible_bits());
    Ok(())
}
