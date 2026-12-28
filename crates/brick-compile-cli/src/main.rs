use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::rc::Rc;

use brick_compile::bake::{
    translated, BakeError, FarVoxels, LatticeShape, ModelBaker, VehiclesError,
};
use brick_compile::compile::{
    modified_note, required_stud_roundness, stud_primitives_from_table, RollingMode, MODIFIED_NOTE,
};
use brick_compile::glb::{self, UintArray};
use brick_compile::glyph::Glyph;
use brick_compile::inline::compare_inline_part;
use brick_compile::kept_joints::{keep_authored_joints, KeptJoints};
use brick_compile::unseatable::{sites_of, unseatable, ConnectorSite, Unseatable, UnseatableSite};
use brick_compile::vehicle::{PartFace, Vehicle};
use brick_compile::{compile_part, CompileOptions, CompiledPart};
use brick_compile_cli::errata::{apply_omr_errata, OmrErratum, PinnedModel};
use brick_compile_cli::ldconfig::ldconfig_colors_json;
use brick_compile_cli::rails::{rail_head_texts, rail_heads};
use brick_compile_cli::shipped::{
    acknowledged_not_drawn, collect, read_errata, third_party_parts, FsLibrary, ThirdPartyInputs,
};
use brick_compile_cli::visibility_cache::FileVisibilityCache;
use brick_compile_cli::{
    read_json, read_section_vocabulary, stem, strings, verified_patch_paths, LazyLibrary,
};
use brick_extract::TechnicPrimitives;
use brick_extract::{
    published_faces, record_json, ConnectorExtractor, Extraction, GeometryCopy, InferredFeatures,
    PartRecords, PrimitiveConnectors, PrimitiveTable, ShadowPatches, ShadowSnaps, TierRecord,
    CONNECTIVITY_LICENSE,
};
use brick_ldraw::authored::AUTHORED_RULE_VERSION;
use brick_ldraw::colors::{parse_ldconfig, translucent_codes, ColourTable};
use brick_ldraw::ldraw::{normalize_reference, parse as parse_ldraw, Header};
use brick_ldraw::model::{
    bake_model_with, mpd_sections, official_reference, submodel_index, AuthoredColumns,
    BakeOptions, ModelInstance, ModelSource, RationalText, UndrawnSections,
};
use brick_ldraw::{Library, Lod};
use brick_solid::cover::{CoverShard, ModelCover};
use brick_solid::lattice::lattice_receptors;
use brick_solid::lattice::{LatticeError, ModelLattice};
use brick_solid::occlusion::with_visibility_cache;
use brick_solid::part_facts::{Admission, FactsLedger, FactsPart};
use brick_solid::voxel::{greedy_mesh, CELL_LDU, CELL_MARGIN_LDU, VOXEL_NOTE};
use serde_json::{json, Value};

const DISCLAIMER: &str =
    "LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this project.";
const LDCONFIG: &str = "ldconfig.ldr";
const CONNECTOR_INDEX_FILE: &str = "connector-index.json";
const CONNECTIVITY_INDEX_FILE: &str = "connectivity-index.json";
const ROLLING_DIAGNOSTICS_FILE: &str = "rolling-diagnostics.json";
const PATCH_MANIFEST: &str = "manifest.json";
const SHADOW_AUTHORS: &str = "Roland Melkert and the LDCad Shadow Library contributors";
const PATCH_ATTRIBUTION: &str =
    "Brick Railroad shadow patches (tools/asset-pipeline/shadow-patches), CC BY-SA 4.0";

struct Args {
    ldraw: PathBuf,
    geometry: PathBuf,
    fixtures: PathBuf,
    omr: PathBuf,
    omr_errata: PathBuf,
    palette: PathBuf,
    primitives: PathBuf,
    inferred: PathBuf,
    vocabulary: PathBuf,
    shadow: PathBuf,
    patches: PathBuf,
    out: PathBuf,
    lod: Lod,
    cover_cache: Option<PathBuf>,
    third_party: Option<PathBuf>,
    third_party_root: Option<PathBuf>,
    track_catalog: Option<PathBuf>,
    part_roles: PathBuf,
    joining_parts: PathBuf,
    library_files: Option<PathBuf>,
    visibility_cache: Option<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let mut values: HashMap<String, String> = HashMap::new();
    let mut raw = std::env::args().skip(1);
    while let Some(flag) = raw.next() {
        let value = raw.next().ok_or(format!("missing value for {flag}"))?;
        values.insert(flag, value);
    }
    let take = |key: &str| values.get(key).cloned().ok_or(format!("missing {key}"));
    let lod = match values.get("--lod").map(String::as_str) {
        None | Some("standard") => Lod::Standard,
        Some("low") => Lod::Low,
        Some("far") => Lod::Far,
        Some(other) => return Err(format!("unknown --lod {other}")),
    };
    Ok(Args {
        ldraw: take("--ldraw")?.into(),
        fixtures: take("--fixtures")?.into(),
        omr: take("--omr")?.into(),
        omr_errata: take("--omr-errata")?.into(),
        geometry: take("--geometry")?.into(),
        palette: take("--palette")?.into(),
        primitives: take("--primitives")?.into(),
        inferred: take("--inferred")?.into(),
        vocabulary: take("--vocabulary")?.into(),
        shadow: take("--shadow")?.into(),
        patches: take("--patches")?.into(),
        out: take("--out")?.into(),
        cover_cache: values.get("--cover-cache").map(PathBuf::from),
        lod,
        third_party: values.get("--third-party").map(PathBuf::from),
        third_party_root: values.get("--third-party-root").map(PathBuf::from),
        track_catalog: values.get("--track-catalog").map(PathBuf::from),
        part_roles: take("--part-roles")?.into(),
        joining_parts: take("--joining-parts")?.into(),
        library_files: values.get("--library-files").map(PathBuf::from),
        visibility_cache: values.get("--visibility-cache").map(PathBuf::from),
    })
}

fn errata_json(applied: &[&OmrErratum]) -> Value {
    json!(applied
        .iter()
        .map(|e| json!({ "line": e.line, "from": e.from, "to": e.to, "summary": e.summary }))
        .collect::<Vec<_>>())
}

fn rational_json(value: &Option<RationalText>) -> Value {
    value.as_ref().map_or(
        Value::Null,
        |value| json!({ "numerator": value.numerator, "denominator": value.denominator }),
    )
}

fn authored_identification_json(columns: &AuthoredColumns) -> Value {
    json!({
        "ruleVersion": AUTHORED_RULE_VERSION,
        "rows": {
            "line": columns.line,
            "lineKind": columns.line_kind,
            "axis": columns.axis,
            "printed": columns.printed,
            "grid": columns.grid,
            "identified": columns.identified.iter().map(rational_json).collect::<Vec<_>>(),
            "residual": columns.residual.iter().map(rational_json).collect::<Vec<_>>(),
        },
        "excludedRotated": {
            "line": columns.excluded_line,
            "lineKind": columns.excluded_line_kind,
        },
        "carried": {
            "part": columns.carried_part,
            "via": columns.carried_via,
            "onto": columns.carried_onto,
        },
    })
}

fn part_summary(part: &CompiledPart) -> Value {
    let [min, max] = part.bounds().unwrap_or([[0.0; 3]; 2]);
    json!({
        "triangles": part.mesh.triangle_count(),
        "vertices": part.mesh.vertex_count(),
        "studs": part.studs.len(),
        "bounds": { "min": min, "max": max },
        "colors": part.mesh.groups.iter().map(|g| g.color).collect::<Vec<_>>(),
    })
}

fn without_part_cells(mut cover: Value) -> Value {
    if let Some(cells) = cover.get_mut("cells").and_then(Value::as_object_mut) {
        cells.remove("partCells");
    }
    cover
}

fn base64_of(bytes: impl Iterator<Item = u8>) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = bytes.collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for k in 0..4 {
            if k <= chunk.len() {
                out.push(char::from(ALPHABET[((n >> (18 - 6 * k)) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn sites_json(sites: &[UnseatableSite]) -> Value {
    Value::Array(
        sites
            .iter()
            .map(|site| {
                let mut value = json!({
                    "male": site.male,
                    "origin": site.origin,
                    "axis": site.axis,
                    "caps": site.caps,
                    "slide": site.slide,
                    "sections": site
                        .sections
                        .iter()
                        .map(|section| json!({
                            "code": section.code,
                            "size": section.size,
                            "length": section.length,
                        }))
                        .collect::<Vec<Value>>(),
                });
                if let (Some(group), Some(object)) = (&site.group, value.as_object_mut()) {
                    object.insert("group".into(), json!(group));
                }
                value
            })
            .collect(),
    )
}

fn with_unseatable(mut cells: Value, found: &Unseatable) -> Value {
    if let Some(cells) = cells.as_object_mut() {
        if !found.sites.is_empty() {
            cells.insert(
                "unseatable".into(),
                json!({ "sites": sites_json(&found.sites) }),
            );
        }
    }
    cells
}

fn part_sites<L: Library, S: Library>(
    extractor: &mut ConnectorExtractor<'_, L, S>,
    extractions: &mut HashMap<String, Extraction>,
    path: &str,
) -> Vec<ConnectorSite> {
    let faces: Vec<_> = published_faces(extraction(extractor, extractions, path))
        .into_iter()
        .map(|published| published.face)
        .collect();
    sites_of(&faces)
}

fn mpd_section_texts(text: &str) -> Vec<(String, String)> {
    let mut sections: Vec<(String, String)> = Vec::new();
    for raw in text.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        let mut tokens = line.split_whitespace();
        let opens = tokens.next() == Some("0")
            && tokens
                .next()
                .is_some_and(|word| word.eq_ignore_ascii_case("FILE"));
        if opens {
            let name = normalize_reference(&tokens.collect::<Vec<_>>().join(" "));
            sections.push((name, String::new()));
        }
        if let Some((_, body)) = sections.last_mut() {
            body.push_str(raw);
        }
    }
    sections
}

fn path_part_references(line: &str) -> Vec<String> {
    let mut tokens = line.split_whitespace();
    let ldcad = tokens.next() == Some("0")
        && tokens
            .next()
            .is_some_and(|word| word.eq_ignore_ascii_case("!LDCAD"));
    if !ldcad {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut rest = line;
    while let Some(open) = rest.find('[') {
        rest = &rest[open + 1..];
        let Some(close) = rest.find(']') else {
            break;
        };
        let attribute = &rest[..close];
        let named = attribute
            .strip_prefix("part=")
            .or_else(|| attribute.strip_prefix("donPart="));
        if let Some(name) = named.filter(|name| !name.is_empty()) {
            found.push(normalize_reference(name.trim()));
        }
        rest = &rest[close + 1..];
    }
    found
}

fn referenced_sections(body: &str) -> Vec<String> {
    body.lines()
        .flat_map(|line| {
            let tokens: Vec<&str> = line.split_whitespace().collect();
            if tokens.first() == Some(&"1") && tokens.len() > 14 {
                vec![normalize_reference(&tokens[14..].join(" "))]
            } else {
                path_part_references(line)
            }
        })
        .collect()
}

fn undrawn_section_texts(text: &str, custom: &BTreeSet<String>) -> String {
    let sections = mpd_section_texts(text);
    let bodies: HashMap<&str, &str> = sections
        .iter()
        .map(|(name, body)| (name.as_str(), body.as_str()))
        .collect();
    let mut reached: HashSet<String> = HashSet::new();
    let mut pending: Vec<String> = custom.iter().cloned().collect();
    while let Some(name) = pending.pop() {
        let Some(body) = bodies.get(name.as_str()) else {
            continue;
        };
        if reached.insert(name) {
            pending.extend(referenced_sections(body));
        }
    }
    sections
        .iter()
        .filter(|(name, _)| reached.contains(name))
        .map(|(_, body)| body.as_str())
        .collect()
}

struct UndrawnOverlay {
    library: FsLibrary,
    allowlist: Vec<String>,
    instances: Vec<ModelInstance>,
}

fn undrawn_overlay(
    library: &FsLibrary,
    text: &str,
    whole: &[ModelInstance],
    is_drawn: &dyn Fn(&ModelInstance) -> bool,
    base_allowlist: &[String],
) -> UndrawnOverlay {
    let sections = mpd_section_texts(text);
    let inline_names: BTreeSet<String> = sections.iter().map(|(name, _)| name.clone()).collect();
    let alias = |name: &str| format!("brr-undrawn/{}.dat", name.replace(['/', ' '], "_"));
    let mut files = library.files.clone();
    let mut allowlist = base_allowlist.to_vec();
    for (name, body) in &sections {
        let rewritten: String = body
            .lines()
            .map(|line| {
                let tokens: Vec<&str> = line.split_whitespace().collect();
                if tokens.first() == Some(&"1") && tokens.len() > 14 {
                    let reference = normalize_reference(&tokens[14..].join(" "));
                    if inline_names.contains(&reference) {
                        return format!("{} {}\n", tokens[..14].join(" "), alias(&reference));
                    }
                }
                format!("{line}\n")
            })
            .collect();
        let path = format!("parts/{}", alias(name));
        files.insert(path.clone(), rewritten);
        allowlist.push(path);
    }
    let instances = whole
        .iter()
        .map(|instance| {
            let mut moved = instance.clone();
            if !is_drawn(instance) {
                if let Some(inline) = &instance.inline {
                    moved.part = alias(inline);
                }
            }
            moved
        })
        .collect();
    UndrawnOverlay {
        library: FsLibrary { files },
        allowlist,
        instances,
    }
}

fn cover_json(cover: &ModelCover) -> Value {
    let cells = cover.cells.as_ref().map(|cells| {
        json!({
            "origin": cells.origin,
            "size": [cells.width, cells.depth],
            "bottomY": cells.bottom_y,
            "footprint": cells.footprint,
            "flat": cells.flat,
            "unenclosed": cells.unenclosed,
            "columnBottom": cells.column_bottom,
            "columnTop": cells.column_top,
            "footing": { "instance": cells.footing.instance, "cell": cells.footing.cell },
            "partCells": {
                "cell": cells.part_cells.cell,
                "instance": cells.part_cells.instance,
                "boxes": cells.part_cells.boxes,
                "surfaceVertices": base64_of(cells.part_cells.surface_meshes.vertices.iter().flat_map(|v| v.to_le_bytes())),
                "surfaceIndices": base64_of(cells.part_cells.surface_meshes.indices.iter().flat_map(|v| v.to_le_bytes())),
                "surfaceMeshes": base64_of(cells.part_cells.surface_meshes.meshes.iter().flat_map(|v| v.to_le_bytes())),
                "surfaceInstanceMesh": base64_of(cells.part_cells.surface_meshes.instance_mesh.iter().flat_map(|v| v.to_le_bytes())),
                "surfaceInstanceMatrix": base64_of(cells.part_cells.surface_meshes.instance_matrix.iter().flat_map(|v| v.to_le_bytes())),
                "aims": cells.part_cells.aims,
            },
            "fieldStuds": cells.field_studs,
        })
    });
    json!({
        "studs": cover.visible.len(),
        "coveredStuds": cover.covered_count(),
        "keptOpenBelow": cover.open_below,
        "visibleBits": cover.visible_bits(),
        "cells": cells,
    })
}

fn seated_submodel_matrices(mut matrices: Vec<f64>, offset: [f64; 2]) -> Vec<f64> {
    for matrix in matrices.as_chunks_mut::<12>().0 {
        matrix[3] += offset[0];
        matrix[11] += offset[1];
    }
    matrices
}

fn bake_color(entry: &Value) -> Option<u64> {
    entry["displayColor"]["ldraw"]
        .as_u64()
        .or_else(|| entry["producedColors"]["colors"][0]["ldraw"].as_u64())
}

fn part_cells<'s, L: Library>(
    baker: &mut ModelBaker<'_, L>,
    shape_of: impl Fn(&str) -> Option<&'s LatticeShape>,
    reference: &str,
    color: u64,
    sites: &[ConnectorSite],
) -> Result<Value, String> {
    let line = format!("1 {color} 0 0 0 1 0 0 0 1 0 0 0 1 {reference}\n");
    let baked =
        bake_model_with(&line, BakeOptions::default()).map_err(|e| format!("{reference}: {e}"))?;
    let drawn_shapes = baked
        .instances
        .iter()
        .map(|instance| {
            shape_of(&instance.part)
                .ok_or_else(|| format!("{reference}: {} has no lattice shape", instance.part))
        })
        .collect::<Result<Vec<&LatticeShape>, String>>()?;
    let lattice = baker
        .lattice(&baked.instances, &drawn_shapes)
        .map_err(|e| format!("{reference}: {e}"))?;
    let cover = baker
        .cover(
            &baked.instances,
            &drawn_shapes,
            lattice.as_ref(),
            CoverShard::WHOLE,
        )
        .map_err(|e| format!("{reference}: {e}"))?;
    let per_instance = vec![sites; baked.instances.len()];
    let found = unseatable(&baked.instances, &per_instance);
    Ok(with_unseatable(cover_json(&cover)["cells"].clone(), &found))
}

fn cover_summary(cover: &ModelCover) -> Value {
    let cells = cover.cells.as_ref().map(|cells| {
        json!({
            "footprintCells": cells.footprint.len(),
            "fieldStuds": cells.field_studs,
            "flatCells": cells.flat.len(),
            "restY": cells.bottom_y,
            "size": [cells.width, cells.depth],
            "heightPlates": cells.height_plates(),
        })
    });
    json!({
        "studs": cover.visible.len(),
        "coveredStuds": cover.covered_count(),
        "keptOpenBelow": cover.open_below,
        "cells": cells,
    })
}

fn credit(path: &str, header: &Header) -> Value {
    json!({
        "path": path,
        "title": header.title,
        "author": header.author,
        "license": header.license,
    })
}

fn record_credits(credits: &mut BTreeMap<String, Value>, part: &CompiledPart) {
    for file in &part.flattened_files {
        credits
            .entry(file.path.clone())
            .or_insert_with(|| credit(&file.path, &file.header));
    }
}

fn distinct<'a>(values: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = Vec::new();
    for value in values {
        if !value.is_empty() && !seen.contains(&value) {
            seen.push(value);
        }
    }
    seen
}

const LDRAW_NAMESPACE: &str = "ldraw";
const TRACK_ROLE: &str = "track";

struct Compiled {
    summary: Value,
    shape: LatticeShape,
    dominant_color: Option<u32>,
    part: CompiledPart,
}

fn dominant_color(part: &CompiledPart) -> Option<u32> {
    let mut counts: BTreeMap<u32, usize> = BTreeMap::new();
    for group in &part.mesh.groups {
        *counts.entry(group.color).or_default() += group.indices.len();
    }
    counts
        .into_iter()
        .max_by_key(|&(color, count)| (count, std::cmp::Reverse(color)))
        .map(|(color, _)| color)
}

struct PartRef<'a> {
    namespace: &'a str,
    reference: &'a str,
}

fn compile_entry(
    library: &FsLibrary,
    PartRef {
        namespace,
        reference,
    }: PartRef<'_>,
    role: &Value,
    options: &CompileOptions,
    out: &Path,
    credits: &mut BTreeMap<String, Value>,
    diagnostics: &mut BTreeMap<String, Value>,
) -> Result<Compiled, String> {
    let compiled = compile_part(library, reference, options).map_err(|e| e.to_string())?;
    let id = stem(reference);
    let file = if namespace == LDRAW_NAMESPACE {
        format!("{id}.glb")
    } else {
        format!("{namespace}-{id}.glb")
    };
    fs::write(out.join(&file), compiled.to_glb()).map_err(|e| e.to_string())?;
    record_credits(credits, &compiled);
    let rows = compiled.rolling_diagnostics();
    if !rows.is_empty() {
        diagnostics.insert(format!("{namespace}:{id}"), json!(rows));
    }
    let header = &compiled.flattened_files[0].header;
    let mut summary = part_summary(&compiled);
    summary["id"] = json!(format!("{namespace}:{id}"));
    summary["path"] = json!(compiled.path);
    summary["role"] = role.clone();
    summary["file"] = json!(file);
    summary["title"] = json!(header.title);
    summary["author"] = json!(header.author);
    summary["license"] = json!(header.license);
    Ok(Compiled {
        summary,
        shape: LatticeShape::of(&compiled),
        dominant_color: dominant_color(&compiled),
        part: compiled,
    })
}

struct PierCourses {
    ledger: Box<dyn FactsLedger>,
}

impl PierCourses {
    fn new() -> Result<Self, String> {
        let facts = lug_engine::part_facts().map_err(|error| error.to_string())?;
        let ledger = facts
            .iter()
            .find(|extension| extension.op() == lug_engine::track::pier_course::PIER_COURSES_OP)
            .ok_or_else(|| "the engine ships no pier course facts".to_string())?
            .ledger(&Value::Null)?;
        Ok(PierCourses { ledger })
    }

    fn note<L: Library, S: Library>(
        &mut self,
        extractor: &mut ConnectorExtractor<'_, L, S>,
        extractions: &mut HashMap<String, Extraction>,
        summary: &Value,
        part: &CompiledPart,
    ) -> Result<(), String> {
        let (Some(id), Some(path)) = (summary["id"].as_str(), summary["path"].as_str()) else {
            return Err(format!("part summary {summary} needs an id and a path"));
        };
        let records = PartRecords::of(extraction(extractor, extractions, path));
        if self.ledger.admits(&records) != Admission::Refused {
            self.ledger.note(FactsPart {
                id,
                records,
                mesh: &part.mesh,
                studs: &part.studs,
                top_surface: part.top_surface.as_ref(),
            });
        }
        Ok(())
    }

    fn json(self) -> Value {
        self.ledger.finish()
    }
}

fn glyph_file(out: &Path, file: String, glyph: Result<Glyph, BakeError>) -> Result<Value, String> {
    let bytes = glyph.map_err(|e| format!("{file}: {e}"))?.encode();
    fs::write(out.join(&file), bytes).map_err(|e| format!("{file}: {e}"))?;
    Ok(json!({ "file": file }))
}

fn far_mesh(
    baker: &mut ModelBaker<FsLibrary>,
    out: &Path,
    name: &str,
    drawn: &[ModelInstance],
    lattice: Option<&ModelLattice>,
    model_ldraw: &Value,
    credits: &mut BTreeMap<String, Value>,
) -> Result<Option<Value>, String> {
    let grid = match baker.voxels(drawn, lattice).map_err(|e| e.to_string())? {
        FarVoxels::Grid(grid) => grid,
        FarVoxels::Omitted(reason) => {
            println!("{name}: no far mesh: {reason}");
            return Ok(None);
        }
    };
    let mut sources: BTreeMap<String, Value> = BTreeMap::new();
    for instance in drawn {
        let compiled = baker
            .standard_part(&instance.part)
            .map_err(|e| e.to_string())?;
        record_credits(credits, compiled);
        for file in &compiled.flattened_files {
            sources.entry(file.path.clone()).or_insert_with(|| {
                json!({ "path": file.path, "author": file.header.author, "license": file.header.license })
            });
        }
    }
    let mut ldraw = model_ldraw.clone();
    ldraw["note"] = json!(format!("{MODIFIED_NOTE}; {VOXEL_NOTE}"));
    ldraw["sources"] = json!(sources.into_values().collect::<Vec<_>>());
    let mesh = greedy_mesh(&grid);
    let dims = grid.dims.map(|d| d as u64);
    let voxels = json!({
        "cellLdu": CELL_LDU,
        "cellMarginLdu": CELL_MARGIN_LDU,
        "origin": grid.origin,
        "dims": dims,
        "count": grid.count(),
        "cellIndex": "x + dims[0] * (y + dims[1] * z)",
        "geometry": "standard LOD body triangles, studs excluded",
    });
    let file = format!("model-{}-far.glb", stem(name));
    let bytes = glb::write_with_arrays(
        &file,
        &mesh,
        json!({ "unit": "LDU", "upAxis": "+Y", "model": name, "ldraw": ldraw, "voxels": voxels }),
        &[
            UintArray {
                name: "voxelCells",
                values: &grid.cells,
            },
            UintArray {
                name: "voxelColors",
                values: &grid.colors,
            },
        ],
    );
    fs::write(out.join(&file), bytes).map_err(|e| e.to_string())?;
    Ok(Some(json!({
        "file": file,
        "voxels": grid.count(),
        "triangles": mesh.triangle_count(),
        "origin": grid.origin,
        "dims": dims,
    })))
}

struct ConnectorIndexes {
    connectors: BTreeMap<String, Value>,
    connector_licenses: BTreeSet<String>,
    connectivity: BTreeMap<String, Value>,
}

fn write_record(
    out: &Path,
    file: String,
    part: &str,
    license: &str,
    record: &TierRecord,
) -> Result<Value, String> {
    if record.is_empty() {
        return Ok(Value::Null);
    }
    let text =
        serde_json::to_string(&record_json(part, license, record)).map_err(|e| e.to_string())?;
    fs::write(out.join(&file), text).map_err(|e| format!("{file}: {e}"))?;
    Ok(json!({ "file": file }))
}

fn extraction<'e, L: Library, S: Library>(
    extractor: &mut ConnectorExtractor<'_, L, S>,
    extractions: &'e mut HashMap<String, Extraction>,
    path: &str,
) -> &'e Extraction {
    extractions
        .entry(path.to_string())
        .or_insert_with(|| extractor.extract(path))
}

fn with_lattice_receptors<L: Library, S: Library>(
    extractor: &mut ConnectorExtractor<'_, L, S>,
    extractions: &mut HashMap<String, Extraction>,
    summary: &Value,
    shape: LatticeShape,
) -> Result<LatticeShape, String> {
    let path = summary["path"]
        .as_str()
        .ok_or_else(|| format!("part summary {summary} needs a path"))?;
    Ok(shape.with_receptors(lattice_receptors(extraction(extractor, extractions, path))))
}

fn connector_records<L: Library, S: Library>(
    extractor: &mut ConnectorExtractor<'_, L, S>,
    extractions: &mut HashMap<String, Extraction>,
    parts: &[Value],
    out: &Path,
) -> Result<ConnectorIndexes, String> {
    let mut indexes = ConnectorIndexes {
        connectors: BTreeMap::new(),
        connector_licenses: BTreeSet::new(),
        connectivity: BTreeMap::new(),
    };
    for part in parts {
        let (Some(id), Some(path)) = (part["id"].as_str(), part["path"].as_str()) else {
            return Err(format!("part summary {part} needs an id and a path"));
        };
        let records = PartRecords::of(extraction(extractor, extractions, path));
        let part_license = part["license"].as_str().unwrap_or_default();
        if !records.connectors.is_empty() {
            indexes.connector_licenses.insert(part_license.to_string());
        }
        let name = stem(path.trim_start_matches("parts/"));
        indexes.connectors.insert(
            id.to_string(),
            write_record(
                out,
                format!("connectors-{name}.json"),
                id,
                part_license,
                &records.connectors,
            )?,
        );
        indexes.connectivity.insert(
            id.to_string(),
            write_record(
                out,
                format!("connectivity-{name}.json"),
                id,
                CONNECTIVITY_LICENSE,
                &records.connectivity,
            )?,
        );
    }
    Ok(indexes)
}

struct JoiningParts {
    ids: Vec<String>,
    unbundled: Vec<Value>,
}

fn joining_parts<L: Library>(
    library: &L,
    listing: &Value,
    bundled: &[Value],
    credits: &mut BTreeMap<String, Value>,
) -> Result<JoiningParts, String> {
    let known: BTreeSet<&str> = bundled
        .iter()
        .filter_map(|part| part["id"].as_str())
        .collect();
    let mut joining = JoiningParts {
        ids: Vec::new(),
        unbundled: Vec::new(),
    };
    for name in strings(listing, "joining")? {
        let id = format!("{LDRAW_NAMESPACE}:{name}");
        if !known.contains(id.as_str()) {
            let path = format!("parts/{name}.dat");
            let file = library
                .parsed(&path)
                .ok_or_else(|| format!("{path} joins pin holes but isn't pinned"))?;
            let entry = credit(&path, &file.header);
            joining
                .unbundled
                .push(json!({ "id": id, "path": path, "license": file.header.license }));
            credits.entry(path).or_insert(entry);
        }
        joining.ids.push(id);
    }
    Ok(joining)
}

fn derived_track_parts(
    catalog: &Option<PathBuf>,
    palette_parts: &[Value],
) -> Result<BTreeSet<String>, String> {
    let Some(catalog) = catalog else {
        return Ok(BTreeSet::new());
    };
    let prefix = format!("{LDRAW_NAMESPACE}:");
    let track: BTreeSet<String> = read_json(catalog)?["pieces"]
        .as_array()
        .ok_or("trackCatalog.pieces must be an array")?
        .iter()
        .filter_map(|piece| piece["part"].as_str()?.strip_prefix(&prefix))
        .map(str::to_string)
        .collect();
    let listed: BTreeSet<&str> = palette_parts
        .iter()
        .filter_map(|entry| entry["id"].as_str())
        .collect();
    let unlisted: Vec<&str> = track
        .iter()
        .map(String::as_str)
        .filter(|part| !listed.contains(part))
        .collect();
    if !unlisted.is_empty() {
        return Err(format!(
            "the track catalog derives track for {}, which the palette doesn't list",
            unlisted.join(", ")
        ));
    }
    Ok(track)
}

fn derived_roles(path: &Path) -> Result<HashMap<String, String>, String> {
    read_json(path)?["parts"]
        .as_array()
        .ok_or(format!("{}: parts must be an array", path.display()))?
        .iter()
        .map(
            |entry| match (entry["part"].as_str(), entry["role"].as_str()) {
                (Some(part), Some(role)) => Ok((part.to_string(), role.to_string())),
                _ => Err(format!(
                    "{}: every part needs a part id and a role",
                    path.display()
                )),
            },
        )
        .collect()
}

fn palette_role(
    id: &str,
    roles: &HashMap<String, String>,
    derived_track: &BTreeSet<String>,
) -> Result<Value, String> {
    let role = roles
        .get(&format!("{LDRAW_NAMESPACE}:{id}"))
        .ok_or(format!(
            "the derived part roles give palette part {id} no role"
        ))?;
    match (role == TRACK_ROLE, derived_track.contains(id)) {
        (true, false) => Err(format!(
            "palette part {id} has derived role track, but the track catalog derives no track piece from it"
        )),
        (false, true) => Err(format!(
            "palette part {id} has derived role {role}, but the track catalog derives a track piece from it"
        )),
        _ => Ok(json!(role)),
    }
}

fn run(args: &Args) -> Result<(), String> {
    let mut files = HashMap::new();
    collect(&args.ldraw, &args.ldraw, &mut files).map_err(|e| e.to_string())?;
    let third_party = third_party_parts(
        match (
            &args.third_party,
            &args.third_party_root,
            &args.track_catalog,
        ) {
            (Some(config), Some(root), Some(catalog)) => Some(ThirdPartyInputs {
                config,
                root,
                catalog,
            }),
            _ => None,
        },
        &mut files,
    )?;
    let mut library = FsLibrary { files };
    let palette: Value = serde_json::from_slice(
        &fs::read(&args.palette).map_err(|e| format!("{}: {e}", args.palette.display()))?,
    )
    .map_err(|e| e.to_string())?;
    let unofficial_allowlist: Vec<String> = palette["unofficialAllowlist"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let primitive_table: Value = serde_json::from_slice(
        &fs::read(&args.primitives).map_err(|e| format!("{}: {e}", args.primitives.display()))?,
    )
    .map_err(|e| format!("{}: {e}", args.primitives.display()))?;
    let technic = TechnicPrimitives::from_table(&primitive_table)?;
    let stud_primitives = stud_primitives_from_table(&primitive_table)?;
    let section_vocabulary = read_section_vocabulary(&args.vocabulary)?;
    let inferred: Value = serde_json::from_slice(
        &fs::read(&args.inferred).map_err(|e| format!("{}: {e}", args.inferred.display()))?,
    )
    .map_err(|e| format!("{}: {e}", args.inferred.display()))?;
    let probe_part = inferred["cavityProbe"].as_str().ok_or(format!(
        "{}: cavityProbe must be a part path",
        args.inferred.display()
    ))?;
    let ldconfig = library
        .source(LDCONFIG)
        .ok_or("LDConfig.ldr is missing from the LDraw library")?
        .to_string();
    let see_through = translucent_codes(&parse_ldconfig(&ldconfig));
    let primitive_options = CompileOptions {
        lod: args.lod,
        stud_primitives: Vec::new(),
        unofficial_allowlist: unofficial_allowlist.clone(),
        technic: TechnicPrimitives::default(),
        rolling_mode: RollingMode::Skip,
        see_through: see_through.clone(),
    };
    let compiler = json!({
        "unofficialAllowlist": unofficial_allowlist,
        "primitives": primitive_table,
        "cavityProbe": probe_part,
        "axleProbe": inferred["axleProbe"],
    });
    let mut part_options = CompileOptions {
        lod: args.lod,
        stud_primitives: stud_primitives.clone(),
        unofficial_allowlist: unofficial_allowlist.clone(),
        technic,
        rolling_mode: RollingMode::ReadBy(required_stud_roundness(&library, &stud_primitives)?),
        see_through,
    };
    fs::create_dir_all(&args.out).map_err(|e| e.to_string())?;
    let geometry: Value = serde_json::from_slice(
        &fs::read(&args.geometry).map_err(|e| format!("{}: {e}", args.geometry.display()))?,
    )
    .map_err(|e| e.to_string())?;
    let table_depth = geometry["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .ok_or("geometry.tablePlane.depthBelowTopLdu must be a number")?;
    let mut unofficial_allowlist = unofficial_allowlist;
    for entry in palette["models"].as_array().cloned().unwrap_or_default() {
        let (Some(name), Some(file)) = (entry["name"].as_str(), entry["file"].as_str()) else {
            continue;
        };
        let root = match entry["origin"].as_str() {
            Some("omr") => &args.omr,
            Some("generated") => &args.fixtures,
            _ => continue,
        };
        let Ok(source) = fs::read(root.join(file)) else {
            continue;
        };
        let pinned = PinnedModel {
            name,
            file,
            sha256: entry["sha256"].as_str().unwrap_or_default(),
        };
        let errata = read_errata(&args.omr_errata)?;
        let (text, _) = apply_omr_errata(&errata, pinned, &String::from_utf8_lossy(&source))
            .map_err(|e| format!("{name}: {e}"))?;
        for (section, part) in
            brick_ldraw::model::path_sources(&text, brick_compile_cli::flexible_donors())
        {
            let official = official_reference(&section);
            let path = format!("parts/{}", official.replace('\\', "/"));
            if !unofficial_allowlist.contains(&path) {
                unofficial_allowlist.push(path.clone());
                part_options.unofficial_allowlist.push(path.clone());
            }
            library.files.insert(path, part);
        }
    }
    let mut baker = ModelBaker::new(
        &library,
        stud_primitives.clone(),
        unofficial_allowlist,
        ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig)),
        table_depth,
    )
    .map_err(|e| e.to_string())?;

    let shadow = LazyLibrary::new(args.shadow.clone());
    let patch_files = LazyLibrary::new(args.patches.clone());
    let patch_manifest_path = args.patches.join(PATCH_MANIFEST);
    let patch_manifest: Value = serde_json::from_slice(
        &fs::read(&patch_manifest_path)
            .map_err(|e| format!("{}: {e}", patch_manifest_path.display()))?,
    )
    .map_err(|e| format!("{}: {e}", patch_manifest_path.display()))?;
    let verified = verified_patch_paths(&patch_manifest);
    let copies = GeometryCopy::of_manifest(&patch_manifest);
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patch_files,
            verified: &verified,
            copies: &copies,
        }),
        PrimitiveConnectors::new(&library, PrimitiveTable::from_json(&primitive_table)?),
        InferredFeatures::new(&library, section_vocabulary.clone(), probe_part)?
            .with_axle_config(&inferred)?,
    );
    let mut extractions: HashMap<String, Extraction> = HashMap::new();

    let mut credits: BTreeMap<String, Value> = BTreeMap::new();
    let mut diagnostics: BTreeMap<String, Value> = BTreeMap::new();

    let mut primitives = Vec::new();
    for name in &stud_primitives {
        let compiled =
            compile_part(&library, name, &primitive_options).map_err(|e| e.to_string())?;
        let file = format!("stud-primitive-{}.glb", stem(name));
        fs::write(args.out.join(&file), compiled.to_glb()).map_err(|e| e.to_string())?;
        record_credits(&mut credits, &compiled);
        let mut summary = part_summary(&compiled);
        summary["name"] = json!(name);
        summary["path"] = json!(compiled.path);
        summary["file"] = json!(file);
        primitives.push(summary);
    }

    let mut parts = Vec::new();
    let mut shapes: Vec<LatticeShape> = Vec::new();
    let mut part_index: HashMap<String, usize> = HashMap::new();
    let mut pier_courses = PierCourses::new()?;
    let palette_parts = palette["parts"]
        .as_array()
        .ok_or("palette.parts must be an array")?;
    let derived_track = derived_track_parts(&args.track_catalog, palette_parts)?;
    let roles = derived_roles(&args.part_roles)?;
    for entry in palette_parts {
        let id = entry["id"].as_str().ok_or("part id must be a string")?;
        let reference = format!("{id}.dat");
        let role = palette_role(id, &roles, &derived_track)?;
        let Compiled {
            mut summary,
            shape,
            part,
            ..
        } = compile_entry(
            &library,
            PartRef {
                namespace: LDRAW_NAMESPACE,
                reference: &reference,
            },
            &role,
            &part_options,
            &args.out,
            &mut credits,
            &mut diagnostics,
        )?;
        if !entry["displayColor"].is_null() {
            summary["displayColor"] = entry["displayColor"].clone();
        }
        if !entry["producedColors"].is_null() {
            summary["producedColors"] = entry["producedColors"].clone();
        }
        summary["glyph"] = glyph_file(
            &args.out,
            format!("{}.glyph", stem(&reference)),
            baker.part_glyph(&reference),
        )?;
        let shape = with_lattice_receptors(&mut extractor, &mut extractions, &summary, shape)?;
        pier_courses.note(&mut extractor, &mut extractions, &summary, &part)?;
        part_index.insert(reference, parts.len());
        parts.push(summary);
        shapes.push(shape);
    }

    for (entry, summary) in palette_parts.iter().zip(parts.iter_mut()) {
        let id = entry["id"].as_str().ok_or("part id must be a string")?;
        let color = bake_color(entry).ok_or(format!("{id} has no display or produced colour"))?;
        let shape_of = |part: &str| part_index.get(part).and_then(|&index| shapes.get(index));
        let path = summary["path"]
            .as_str()
            .ok_or(format!("part summary {id} needs a path"))?;
        let sites = part_sites(&mut extractor, &mut extractions, path);
        let cells = part_cells(&mut baker, shape_of, &format!("{id}.dat"), color, &sites)?;
        if !cells.is_null() {
            summary["cells"] = cells;
        }
    }

    let rail_texts = rail_head_texts(&geometry)?;
    let rails = rail_heads(&rail_texts)?;
    let mut compiler = compiler;
    if let Some(entry) = compiler.as_object_mut() {
        entry.insert(
            "vehicles".into(),
            json!({
                "railHeads": rail_texts
                    .iter()
                    .map(|rail| json!({ "railPart": rail.rail_part, "inner": rail.inner, "outer": rail.outer, "tightestCurveLdu": rail.tightest_curve }))
                    .collect::<Vec<_>>(),
            }),
        );
    }
    let ldconfig_colours = library
        .source(LDCONFIG)
        .map(parse_ldconfig)
        .unwrap_or_default();
    if ldconfig_colours.is_empty() {
        return Err("LDConfig.ldr is missing or has no !COLOUR lines".into());
    }

    let errata = read_errata(&args.omr_errata)?;
    let mut models = Vec::new();
    for entry in palette["models"].as_array().cloned().unwrap_or_default() {
        let name = entry["name"]
            .as_str()
            .ok_or("model name must be a string")?;
        let file = entry["file"]
            .as_str()
            .ok_or("model file must be a string")?;
        let (root, options) = match entry["origin"].as_str() {
            Some("omr") => (
                &args.omr,
                BakeOptions {
                    omr_authoring_identification: true,
                    ..BakeOptions::default()
                },
            ),
            Some("generated") => (
                &args.fixtures,
                BakeOptions {
                    omr_authoring_identification: entry["identifyAuthored"] == json!(true),
                    ..BakeOptions::default()
                },
            ),
            other => return Err(format!("{file}: unknown model origin {other:?}")),
        };
        let path = root.join(file);
        let source = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let pinned = PinnedModel {
            name,
            file,
            sha256: entry["sha256"].as_str().unwrap_or_default(),
        };
        let (text, applied_errata) =
            apply_omr_errata(&errata, pinned, &String::from_utf8_lossy(&source))
                .map_err(|e| format!("{name}: {e}"))?;
        let parsed_model = ModelSource::read(&text, Some(brick_compile_cli::flexible_donors()));
        let baked = parsed_model
            .bake(options.clone())
            .map_err(|e| format!("{file}: {e}"))?;
        let paths = brick_ldraw::model::path_sources(&text, brick_compile_cli::flexible_donors());
        let acknowledged = acknowledged_not_drawn(&entry, file)?;
        let mut not_drawn: Vec<Value> = Vec::new();
        let mut used: HashSet<String> = HashSet::new();
        for loose in &baked.loose_geometry {
            let Some(reason) = acknowledged.get(&loose.section) else {
                return Err(format!(
                    "{file}: model section {} has {} triangles and {} quads outside any part",
                    loose.section, loose.triangles, loose.quads
                ));
            };
            used.insert(loose.section.clone());
            not_drawn.push(json!({ "section": loose.section, "kind": "looseGeometry", "triangles": loose.triangles, "quads": loose.quads, "reason": reason }));
        }
        let mut inline_parts: Vec<Value> = Vec::new();
        let sections = mpd_sections(&text);
        for part in &baked.inline_parts {
            if let Some(reason) = acknowledged.get(&part.inline) {
                used.insert(part.inline.clone());
                let mut colors: BTreeMap<u32, usize> = BTreeMap::new();
                for instance in &baked.instances {
                    if instance.inline.as_deref() == Some(part.inline.as_str()) {
                        *colors.entry(instance.color).or_default() += 1;
                    }
                }
                let instances: usize = colors.values().sum();
                let colors: Vec<Value> = colors
                    .into_iter()
                    .map(|(color, count)| json!({ "color": color, "instances": count }))
                    .collect();
                not_drawn.push(json!({ "section": part.inline, "kind": "customPart", "instances": instances, "colors": colors, "reason": reason }));
                continue;
            }
            if paths.contains_key(&part.inline) {
                continue;
            }
            let comparison = compare_inline_part(&library, &sections, &part.inline, &part.official)
                .map_err(|e| format!("{file}: {}: {e:?}", part.inline))?;
            if !comparison.equivalent() {
                return Err(format!(
                    "{file}: inline part {} differs from official {} (colours {:?} against {:?}, surface within weld {}, farthest measured point {:.4} LDU)",
                    part.inline,
                    part.official,
                    comparison.inline_colors,
                    comparison.official_colors,
                    comparison.surface_within_weld,
                    comparison.max_measured_distance
                ));
            }
            inline_parts.push(json!({ "inline": part.inline, "official": part.official, "maxMeasuredDistanceLdu": comparison.max_measured_distance }));
        }
        if let Some(stale) = acknowledged.keys().find(|section| !used.contains(*section)) {
            return Err(format!(
                "{file}: palette notDrawn lists {stale}, which the model does not drop"
            ));
        }
        let undrawn = UndrawnSections::new(acknowledged.keys());
        let is_drawn = |instance: &ModelInstance| undrawn.draws(instance.inline.as_deref());
        let drawn: Vec<ModelInstance> = baked
            .instances
            .iter()
            .filter(|instance| is_drawn(instance))
            .cloned()
            .collect();
        let mut next_drawn = 0;
        let drawn_index: Vec<Option<usize>> = baked
            .instances
            .iter()
            .map(|instance| {
                is_drawn(instance).then(|| {
                    next_drawn += 1;
                    next_drawn - 1
                })
            })
            .collect();
        let mut model_parts: Vec<Value> = Vec::new();
        let mut model_part_index: HashMap<usize, usize> = HashMap::new();
        let mut instance_parts = Vec::with_capacity(drawn.len());
        let mut instance_global_parts = Vec::with_capacity(drawn.len());
        let mut instance_colors = Vec::with_capacity(drawn.len());
        let mut instance_matrices = Vec::with_capacity(drawn.len() * 12);
        let mut part_transforms = Vec::with_capacity(drawn.len() * 12);
        let mut of_part = Vec::with_capacity(drawn.len());
        for instance in &drawn {
            let index = match part_index.get(&instance.part) {
                Some(&index) => index,
                None => {
                    let Compiled {
                        summary,
                        shape,
                        part,
                        ..
                    } = compile_entry(
                        &library,
                        PartRef {
                            namespace: LDRAW_NAMESPACE,
                            reference: &instance.part,
                        },
                        &json!("model"),
                        &part_options,
                        &args.out,
                        &mut credits,
                        &mut diagnostics,
                    )
                    .map_err(|e| format!("{file}: {e}"))?;
                    let shape =
                        with_lattice_receptors(&mut extractor, &mut extractions, &summary, shape)?;
                    pier_courses.note(&mut extractor, &mut extractions, &summary, &part)?;
                    let mut summary = summary;
                    if let Some(source) = instance
                        .inline
                        .as_ref()
                        .and_then(|inline| paths.get(inline))
                    {
                        summary["flexibleHeader"] = json!(source);
                    }
                    part_index.insert(instance.part.clone(), parts.len());
                    parts.push(summary);
                    shapes.push(shape);
                    parts.len() - 1
                }
            };
            let local = *model_part_index.entry(index).or_insert_with(|| {
                model_parts.push(parts[index]["id"].clone());
                model_parts.len() - 1
            });
            instance_parts.push(local);
            instance_global_parts.push(index);
            instance_colors.push(instance.color);
            of_part.push(submodel_index(instance.submodel));
        }
        let mut faces_of_part: HashMap<usize, Vec<PartFace>> = HashMap::new();
        let mut sites_of_part: HashMap<usize, Vec<ConnectorSite>> = HashMap::new();
        for &index in &instance_global_parts {
            if faces_of_part.contains_key(&index) {
                continue;
            }
            let path = parts[index]["path"]
                .as_str()
                .ok_or_else(|| format!("part summary {} needs a path", parts[index]))?;
            let faces = published_faces(extraction(&mut extractor, &mut extractions, path))
                .iter()
                .filter_map(|published| PartFace::of(&published.face))
                .collect();
            faces_of_part.insert(index, faces);
            sites_of_part.insert(index, part_sites(&mut extractor, &mut extractions, path));
        }
        let drawn_faces: Vec<&[PartFace]> = instance_global_parts
            .iter()
            .map(|index| faces_of_part[index].as_slice())
            .collect();
        let drawn_shapes: Vec<&LatticeShape> = instance_global_parts
            .iter()
            .map(|&index| &shapes[index])
            .collect();
        let drawn_mask: Vec<bool> = baked.instances.iter().map(is_drawn).collect();
        let kept = keep_authored_joints(&parsed_model, &options, &drawn_mask, &drawn_faces)
            .map_err(|e| format!("{file}: {e}"))?;
        let baked = if kept == KeptJoints::default() {
            baked
        } else {
            parsed_model
                .bake(kept.options(&options))
                .map_err(|e| format!("{file}: {e}"))?
        };
        let drawn: Vec<ModelInstance> = baked
            .instances
            .iter()
            .filter(|instance| is_drawn(instance))
            .cloned()
            .collect();
        let seated = if baked.framed_by_origin {
            baker.framed_by_origin(&drawn, &drawn_shapes)
        } else {
            baker.seated(&drawn, &drawn_shapes)
        }
        .map_err(|e| format!("{file}: {e}"))?;
        let lattice = match seated.seating.lattice {
            Ok(lattice) => Some(lattice),
            Err(LatticeError::NoIntegerPhase) => None,
            Err(error) => return Err(format!("{file}: {}", BakeError::Lattice(error))),
        };
        let drawn = seated.instances.into_owned();
        let seat_offset = lattice
            .as_ref()
            .map_or([0.0, 0.0], |lattice| lattice.seat_offset);
        for instance in &drawn {
            instance_matrices.extend(instance.matrix.m.map(|v| v as f32));
            part_transforms.extend(instance.matrix.m);
        }
        let (vehicles, vehicle_issue): (Vec<Vehicle>, Option<String>) =
            match baker.reported_vehicles(&drawn, &drawn_faces, &rails) {
                Ok((detected, issue)) => (detected, issue),
                Err(VehiclesError::Detection(refusal)) => {
                    eprintln!("brick-compile: {file}: its vehicles are refused: {refusal}");
                    (Vec::new(), Some(refusal.to_string()))
                }
                Err(error) => Err(format!("{file}: {error}"))?,
            };
        let total_studs = baker
            .stud_total(&drawn, &drawn_shapes)
            .map_err(|e| format!("{file}: {e}"))?;
        let cached = args
            .cover_cache
            .as_ref()
            .map(|dir| dir.join(format!("{}.json", stem(name))));
        let reuse = match (&cached, args.lod) {
            (Some(path), Lod::Low | Lod::Far) if path.exists() => Some(
                serde_json::from_slice::<Value>(&fs::read(path).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?,
            ),
            _ => None,
        };
        let (cover_file, cover_manifest) = match reuse {
            Some(cached) => (cached["file"].clone(), cached["summary"].clone()),
            None => {
                let cover = baker
                    .cover(&drawn, &drawn_shapes, lattice.as_ref(), CoverShard::WHOLE)
                    .map_err(|e| format!("{file}: {e}"))?;
                let pair = (cover_json(&cover), cover_summary(&cover));
                if let (Some(path), Lod::Standard) = (&cached, args.lod) {
                    fs::create_dir_all(path.parent().unwrap_or(&args.out))
                        .map_err(|e| e.to_string())?;
                    fs::write(
                        path,
                        serde_json::to_vec(&json!({ "file": pair.0, "summary": pair.1 }))
                            .map_err(|e| e.to_string())?,
                    )
                    .map_err(|e| e.to_string())?;
                }
                pair
            }
        };
        let drawn_sites: Vec<&[ConnectorSite]> = instance_global_parts
            .iter()
            .map(|index| sites_of_part[index].as_slice())
            .collect();
        let mut cover_file = cover_file;
        cover_file["cells"] = with_unseatable(
            cover_file["cells"].take(),
            &unseatable(&drawn, &drawn_sites),
        );
        let cover_file = match args.lod {
            Lod::Standard => cover_file,
            Lod::Low | Lod::Far => without_part_cells(cover_file),
        };
        if cover_file["studs"].as_u64() != Some(total_studs as u64) {
            return Err(format!(
                "{file}: the stud cover lists {} studs but the model has {total_studs}",
                cover_file["studs"]
            ));
        }
        let lattice_json = match &lattice {
            Some(lattice) => {
                let mut value = json!({
                    "phase": lattice.phase,
                    "phaseLayerY": lattice.phase_layer_y,
                    "phaseLayerStuds": lattice.phase_layer_votes,
                    "phaseLayerAgreeing": lattice.phase_layer_agreeing,
                    "aabb": { "min": lattice.aabb_min, "max": lattice.aabb_max },
                });
                if lattice.framed {
                    value["framed"] = json!(true);
                }
                if lattice.seat_offset != [0.0, 0.0] {
                    value["seatOffset"] = json!(lattice.seat_offset);
                }
                value
            }
            None => Value::Null,
        };
        let model_file = format!("model-{}.json", stem(name));
        let sections: Vec<Value> = baked
            .sections
            .iter()
            .map(|h| json!({ "name": h.name, "title": h.title, "author": h.author, "license": h.license, "ldrawOrg": h.ldraw_org }))
            .collect();
        let mut model = json!({
            "name": name,
            "file": file,
            "source": entry["source"],
            "retrieved": entry["retrieved"],
            "sha256": entry["sha256"],
            "sections": sections,
            "inlinePartsResolvedToOfficial": inline_parts,
            "parts": model_parts,
            "lattice": lattice_json,
            "cover": cover_file,
            "instances": { "part": instance_parts, "color": instance_colors, "matrix": instance_matrices },
            "partTransforms": part_transforms,
            "offGridInstances": brick_compile::layout_frames::off_grid_instances(
                &drawn.iter().map(|instance| instance.matrix.m).collect::<Vec<_>>(),
            ),
            "submodels": {
                "parent": baked.submodel_parents(),
                "matrices": seated_submodel_matrices(baked.submodel_matrices(), seat_offset),
                "ofPart": of_part,
                "names": baked.submodel_names(),
            },
            "vehicles": vehicles,
        });
        if !not_drawn.is_empty() {
            model["notDrawn"] = json!(not_drawn);
        }
        if !baked.lsynth.labels.is_empty() {
            let mut drawn_at = 0usize;
            let mut elements: Vec<Vec<usize>> = vec![Vec::new(); baked.lsynth.labels.len()];
            for (index, element) in baked.lsynth.instance_element.iter().enumerate() {
                if !drawn_mask.get(index).copied().unwrap_or(false) {
                    continue;
                }
                if let Ok(element) = usize::try_from(*element) {
                    elements[element].push(drawn_at);
                }
                drawn_at += 1;
            }
            model["lsynth"] = json!(baked
                .lsynth
                .labels
                .iter()
                .enumerate()
                .map(|(element, label)| json!({
                    "label": label,
                    "color": baked.lsynth.colors[element],
                    "unverified": baked.lsynth.unverified[element],
                    "provenance": baked.lsynth.provenance[element],
                    "instances": elements[element],
                }))
                .collect::<Vec<_>>());
        }
        let whole_instances = if not_drawn
            .iter()
            .any(|section| section["kind"] == "customPart")
        {
            let whole = translated(&baked.instances, seat_offset);
            let custom: BTreeSet<String> = whole
                .iter()
                .filter(|instance| !is_drawn(instance))
                .filter_map(|instance| instance.inline.clone())
                .collect();
            let names: Vec<String> = custom.iter().cloned().collect();
            let mut at = Vec::new();
            let mut part = Vec::new();
            let mut color = Vec::new();
            let mut matrix = Vec::new();
            let mut transform = Vec::new();
            let mut submodel = Vec::new();
            for (index, instance) in whole.iter().enumerate() {
                if is_drawn(instance) {
                    continue;
                }
                let inline = instance.inline.as_deref().unwrap_or_default();
                at.push(index);
                part.push(names.iter().position(|name| name == inline).unwrap_or(0));
                color.push(instance.color);
                matrix.extend(instance.matrix.m.map(|v| v as f32));
                transform.extend(instance.matrix.m);
                submodel.push(submodel_index(instance.submodel));
            }
            let overlay = undrawn_overlay(
                &library,
                &text,
                &whole,
                &is_drawn,
                &part_options.unofficial_allowlist,
            );
            let mut overlay_baker = ModelBaker::new(
                &overlay.library,
                stud_primitives.clone(),
                overlay.allowlist,
                ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig)),
                table_depth,
            )
            .map_err(|e| format!("{file}: {e}"))?;
            let whole = overlay.instances;
            let mut overlay_extractor = ConnectorExtractor::new(
                ShadowSnaps::new(&overlay.library, &shadow).patched(ShadowPatches {
                    files: &patch_files,
                    verified: &verified,
                    copies: &copies,
                }),
                PrimitiveConnectors::new(
                    &overlay.library,
                    PrimitiveTable::from_json(&primitive_table)?,
                ),
                InferredFeatures::new(&overlay.library, section_vocabulary.clone(), probe_part)?,
            );
            let mut overlay_extractions: HashMap<String, Extraction> = HashMap::new();
            let mut whole_shapes = Vec::with_capacity(whole.len());
            for (instance, drawn) in whole.iter().zip(&drawn_index) {
                let shape = match drawn {
                    Some(index) => drawn_shapes[*index].clone(),
                    None => overlay_baker
                        .lattice_shape(&instance.part)
                        .map_err(|e| format!("{file}: {e}"))?
                        .with_receptors(lattice_receptors(extraction(
                            &mut overlay_extractor,
                            &mut overlay_extractions,
                            &format!("parts/{}", instance.part),
                        ))),
                };
                whole_shapes.push(shape);
            }
            let drawn: Vec<&LatticeShape> = whole_shapes.iter().collect();
            let whole_cover = overlay_baker
                .cover(&whole, &drawn, lattice.as_ref(), CoverShard::WHOLE)
                .map_err(|e| format!("{file}: {e}"))?;
            let mut whole_lattice = lattice_json.clone();
            if let Some(lattice) = &lattice {
                let mut min = lattice.aabb_min;
                let mut max = lattice.aabb_max;
                for instance in whole.iter().filter(|instance| !is_drawn(instance)) {
                    let shape = overlay_baker
                        .lattice_shape(&instance.part)
                        .map_err(|e| format!("{file}: {e}"))?;
                    for corner in 0..8 {
                        let local = [
                            shape.bounds[corner & 1][0],
                            shape.bounds[(corner >> 1) & 1][1],
                            shape.bounds[(corner >> 2) & 1][2],
                        ];
                        let m = instance.matrix.m;
                        for axis in 0..3 {
                            let value = m[axis * 4] * local[0]
                                + m[axis * 4 + 1] * local[1]
                                + m[axis * 4 + 2] * local[2]
                                + m[axis * 4 + 3];
                            min[axis] = min[axis].min(value);
                            max[axis] = max[axis].max(value);
                        }
                    }
                }
                whole_lattice["aabb"] = json!({ "min": min, "max": max });
            }
            let mut rest = Vec::new();
            for name in &names {
                let reference = whole
                    .iter()
                    .find(|instance| instance.inline.as_deref() == Some(name.as_str()))
                    .map(|instance| instance.part.clone())
                    .ok_or_else(|| format!("{file}: its undrawn part {name} has no instance"))?;
                let compiled = overlay_baker
                    .standard_part(&reference)
                    .map_err(|e| format!("{file}: {e}"))?;
                let [min, max] = compiled.mesh.bounds().ok_or_else(|| {
                    format!("{file}: its undrawn part {name} has no mesh to rest the model on")
                })?;
                rest.push(json!({
                    "bounds": { "min": min, "max": max },
                    "studs": compiled
                        .studs
                        .iter()
                        .flat_map(|stud| stud.matrix.m)
                        .collect::<Vec<_>>(),
                }));
            }
            model["undrawnSource"] = json!(std::str::from_utf8(&source).map_err(|e| format!(
                "{file}: its text can't be carried for its undrawn parts: {e}"
            ))?);
            model["undrawn"] = json!({
                "sections": undrawn_section_texts(&text, &custom),
                "names": names,
                "at": at,
                "part": part,
                "color": color,
                "matrix": matrix,
                "transform": transform,
                "submodel": submodel,
                "rest": rest,
                "lattice": whole_lattice,
                "cover": cover_json(&whole_cover),
            });
            overlay_baker
                .glyph(&whole, &baked.file_colours)
                .map(Some)
                .map_err(|e| format!("{file}: {e}"))?
        } else {
            None
        };
        if let Some(issue) = vehicle_issue {
            model["vehicleIssue"] = json!(issue);
        }
        if let Some(authored) = &baked.authored_identification {
            let published = |line: usize| match whole_instances {
                Some(_) => Some(line),
                None => drawn_index[line],
            };
            model["authoredIdentification"] =
                authored_identification_json(&authored.columns(published));
        }
        fs::write(
            args.out.join(&model_file),
            serde_json::to_string(&model).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let authors = distinct(baked.sections.iter().map(|h| h.author.as_str()));
        let licenses = distinct(baked.sections.iter().filter_map(|h| h.license.as_deref()));
        let mut manifest_entry = json!({
            "name": name,
            "file": model_file,
            "origin": entry["origin"],
            "set": entry["set"],
            "source": entry["source"],
            "authors": authors,
            "licenses": licenses,
            "sections": sections,
            "inlinePartsResolvedToOfficial": inline_parts,
            "instances": drawn.len(),
            "lattice": lattice_json,
            "vehicles": vehicles.len(),
            "sha256": entry["sha256"],
            "cover": cover_manifest,
            "glyph": glyph_file(
                &args.out,
                format!("model-{}.glyph", stem(name)),
                match whole_instances {
                    Some(glyph) => Ok(glyph),
                    None => baker.glyph(&drawn, &baked.file_colours),
                },
            )?,
        });
        if !not_drawn.is_empty() {
            manifest_entry["notDrawn"] = json!(not_drawn);
        }
        if !applied_errata.is_empty() {
            manifest_entry["errata"] = errata_json(&applied_errata);
        }
        if args.lod == Lod::Far {
            let model_ldraw = json!({
                "file": file,
                "name": name,
                "source": entry["source"],
                "authors": authors,
                "licenses": licenses,
                "sections": sections,
            });
            manifest_entry["farMesh"] = far_mesh(
                &mut baker,
                &args.out,
                name,
                &drawn,
                lattice.as_ref(),
                &model_ldraw,
                &mut credits,
            )
            .map_err(|e| format!("{file}: {e}"))?
            .unwrap_or(Value::Null);
        }
        models.push(manifest_entry);
    }

    let mut third_party_options = part_options.clone();
    third_party_options
        .unofficial_allowlist
        .extend(third_party.files.iter().cloned());
    let mut third_party_baker = ModelBaker::new(
        &library,
        stud_primitives.clone(),
        third_party_options.unofficial_allowlist.clone(),
        ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig)),
        table_depth,
    )
    .map_err(|e| e.to_string())?;
    for part in &third_party.parts {
        let reference = format!("{}.dat", part.name);
        let Compiled {
            mut summary,
            shape,
            dominant_color,
            part: compiled,
        } = compile_entry(
            &library,
            PartRef {
                namespace: &part.namespace,
                reference: &reference,
            },
            &json!(TRACK_ROLE),
            &third_party_options,
            &args.out,
            &mut credits,
            &mut diagnostics,
        )?;
        summary["thirdParty"] = json!({ "source": part.source, "vendor": part.vendor });
        if let Some(color) = dominant_color {
            summary["displayColor"] = json!({
                "ldraw": color,
                "source": format!("{reference} by {}: the colour most of its faces are drawn in", part.vendor),
            });
        }
        summary["glyph"] = glyph_file(
            &args.out,
            format!("{}-{}.glyph", part.namespace, stem(&reference)),
            third_party_baker.part_glyph(&reference),
        )?;
        let shape = with_lattice_receptors(&mut extractor, &mut extractions, &summary, shape)?;
        pier_courses.note(&mut extractor, &mut extractions, &summary, &compiled)?;
        let color = bake_color(&summary).ok_or(format!("{reference} has no display colour"))?;
        let path = summary["path"]
            .as_str()
            .ok_or(format!("part summary {reference} needs a path"))?;
        let sites = part_sites(&mut extractor, &mut extractions, path);
        let cells = part_cells(
            &mut third_party_baker,
            |_| Some(&shape),
            &reference,
            color,
            &sites,
        )?;
        if !cells.is_null() {
            summary["cells"] = cells;
        }
        parts.push(summary);
    }
    let joining = joining_parts(
        &library,
        &read_json(&args.joining_parts)?,
        &parts,
        &mut credits,
    )?;
    let recorded: Vec<Value> = parts.iter().chain(&joining.unbundled).cloned().collect();
    let indexes = connector_records(&mut extractor, &mut extractions, &recorded, &args.out)?;
    let connectivity_source = &palette["connectivitySource"];
    let connectivity_index = json!({
        "package": "connectivity",
        "licenses": [CONNECTIVITY_LICENSE],
        "attribution": [
            format!(
                "LDCad Shadow Library by {SHADOW_AUTHORS}, github.com/{} at {}, {CONNECTIVITY_LICENSE}",
                connectivity_source["repo"].as_str().unwrap_or_default(),
                connectivity_source["commit"].as_str().unwrap_or_default(),
            ),
            PATCH_ATTRIBUTION,
        ],
        "source": connectivity_source,
        "parts": indexes.connectivity,
    });
    let connector_index = json!({
        "package": "connectors",
        "licenses": indexes.connector_licenses,
        "attribution": [],
        "source": palette["source"],
        "parts": indexes.connectors,
    });
    let rolling_diagnostics = json!({
        "stepsPerLdu": brick_math::units::SIXTEENTHS_PER_LDU,
        "parts": diagnostics,
    });
    for (file, index) in [
        (CONNECTIVITY_INDEX_FILE, &connectivity_index),
        (CONNECTOR_INDEX_FILE, &connector_index),
        (ROLLING_DIAGNOSTICS_FILE, &rolling_diagnostics),
    ] {
        let text = serde_json::to_string(index).map_err(|e| e.to_string())?;
        fs::write(args.out.join(file), text).map_err(|e| format!("{file}: {e}"))?;
    }

    if let Some(path) = &args.library_files {
        let listing = read_json(path)?;
        let texts = listing["texts"]
            .as_object()
            .ok_or_else(|| format!("{} has no library file texts", path.display()))?;
        for (file, text) in texts {
            let text = text
                .as_str()
                .ok_or_else(|| format!("{}: {file} is not text", path.display()))?;
            credits
                .entry(file.clone())
                .or_insert_with(|| credit(file, &parse_ldraw(text).header));
        }
    }
    let ldconfig_header = parse_ldraw(&ldconfig).header;
    credits.insert(
        LDCONFIG.to_string(),
        credit(&ldconfig_header.name, &ldconfig_header),
    );
    let colors = ldconfig_colors_json(&ldconfig)?;

    let manifest = json!({
        "unit": "LDU",
        "upAxis": "+Y",
        "lod": match args.lod { Lod::Standard => "standard", Lod::Low => "low", Lod::Far => "far" },
        "source": palette["source"],
        "parts": parts,
        "models": models,
        "studPrimitives": primitives,
        "colors": colors,
        "credits": credits.into_values().collect::<Vec<_>>(),
        "modified": modified_note(args.lod),
        "disclaimer": DISCLAIMER,
        "compiler": compiler,
        "connectors": { "file": CONNECTOR_INDEX_FILE },
        "connectivity": { "file": CONNECTIVITY_INDEX_FILE },
        "joiningParts": joining.ids,
        "rollingDiagnostics": { "file": ROLLING_DIAGNOSTICS_FILE },
        "pierCourses": pier_courses.json(),
    });
    let text = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    fs::write(args.out.join("manifest.json"), text + "\n").map_err(|e| e.to_string())?;
    Ok(())
}

fn main() -> ExitCode {
    let result = parse_args().and_then(|args| match &args.visibility_cache {
        Some(directory) if args.lod == Lod::Far => {
            let cache = Rc::new(FileVisibilityCache::new(directory.clone()));
            let result = with_visibility_cache(cache.clone(), || run(&args));
            if result.is_ok() {
                cache.prune();
            }
            result
        }
        Some(_) | None => run(&args),
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("brick-compile: {message}");
            ExitCode::FAILURE
        }
    }
}
