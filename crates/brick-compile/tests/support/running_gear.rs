use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::bake::ModelBaker;
use brick_compile::bake::VehiclesError;
use brick_compile::compile::stud_primitives_from_table;
use brick_compile::kept_joints::keep_authored_joints;
use brick_compile::vehicle::{part_bounds, PartFace, RailHeadBand, Vehicle};
use brick_extract::{
    published_faces, verified_patch_paths, ConnectorExtractor, InferredFeatures,
    PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::colors::ColourTable;
use brick_ldraw::model::{
    bake_model, bake_model_with, BakeOptions, BakedModel, ModelInstance, ModelSource,
};
use brick_ldraw::Library;
use serde_json::Value;

use crate::library_archive::{references, search_paths, Archive};

pub struct Files(HashMap<String, String>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn files_under(root: &Path) -> Files {
    let mut files = HashMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).expect(
            "pinned inputs are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`",
        ) {
            let path = entry.expect("readable entry").path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let key = path
                .strip_prefix(root)
                .expect("under root")
                .to_string_lossy()
                .replace('\\', "/")
                .to_lowercase();
            let bytes = fs::read(&path).expect("readable file");
            files.insert(key, String::from_utf8_lossy(&bytes).into_owned());
        }
    }
    Files(files)
}

fn json(path: &str) -> Value {
    serde_json::from_slice(&fs::read(repo(path)).expect("readable repo file")).expect("JSON")
}

fn measured_rails() -> Vec<RailHeadBand> {
    json("docs/verified-facts/geometry.json")["rails"]
        .as_array()
        .expect("geometry facts list the rails")
        .iter()
        .map(|rail| {
            let part = rail["part"].as_str().expect("a rail part");
            let head = rail["railHeads"]
                .as_array()
                .expect("rail heads")
                .iter()
                .find(|head| !head["from"].as_str().unwrap_or("-").starts_with('-'))
                .expect("a rail head on the positive side");
            RailHeadBand::from_decimals(
                &format!("ldraw:{part}"),
                head["from"].as_str().expect("a decimal"),
                head["to"].as_str().expect("a decimal"),
            )
            .and_then(|band| band.with_tightest_curve(rail["tightestCurveLdu"].as_f64()))
            .expect("the rail head reads")
        })
        .collect()
}

fn section_names(text: &str) -> HashSet<String> {
    text.lines()
        .filter_map(|line| line.strip_prefix("0 FILE "))
        .map(|name| name.trim().replace('\\', "/").to_lowercase())
        .collect()
}

fn library_references(text: &str) -> Vec<String> {
    let sections = section_names(text);
    references(text)
        .into_iter()
        .filter(|name| !sections.contains(name))
        .collect()
}

fn needs_missing(files: &HashMap<String, String>, missing: &HashSet<String>, name: &str) -> bool {
    let mut stack = vec![name.to_string()];
    let mut seen = HashSet::new();
    while let Some(name) = stack.pop() {
        if missing.contains(&name) {
            return true;
        }
        if seen.insert(name.clone()) {
            if let Some(text) = search_paths(&name).iter().find_map(|path| files.get(path)) {
                stack.extend(references(text));
            }
        }
    }
    false
}

pub struct ArchiveParts {
    library: HashMap<String, String>,
    shadow: HashMap<String, String>,
    missing: HashSet<String>,
}

impl ArchiveParts {
    pub fn for_models<'t>(texts: impl IntoIterator<Item = &'t str>) -> ArchiveParts {
        let pinned = Pipeline::new();
        let names: Vec<String> = texts.into_iter().flat_map(library_references).collect();
        let mut library = pinned.library.0.clone();
        let missing = Archive::pinned("ldraw-library").add_closure(&mut library, &names);
        library.retain(|path, _| !pinned.library.0.contains_key(path));
        let added: Vec<String> = library
            .keys()
            .filter_map(|path| {
                path.strip_prefix("parts/")
                    .or_else(|| path.strip_prefix("p/"))
                    .map(str::to_string)
            })
            .collect();
        let mut shadow = pinned.shadow.0.clone();
        Archive::pinned("ldcad-shadow-library").add_closure(&mut shadow, &added);
        shadow.retain(|path, _| !pinned.shadow.0.contains_key(path));
        ArchiveParts {
            library,
            shadow,
            missing: missing.into_iter().collect(),
        }
    }
}

pub struct Pipeline {
    library: Files,
    shadow: Files,
    patches: Files,
    verified: HashSet<String>,
    table: Value,
    vocabulary: SectionVocabulary,
    probe: String,
    table_depth: f64,
    rails: Vec<RailHeadBand>,
    faces_by_part: RefCell<HashMap<String, Option<Vec<PartFace>>>>,
}

impl Pipeline {
    pub fn new() -> Pipeline {
        let inferred = json("tools/asset-pipeline/inferred-connectors.json");
        Pipeline {
            library: files_under(&repo(".cache/ldraw")),
            shadow: files_under(&repo(".cache/ldcad-shadow-bundle")),
            patches: files_under(&repo("tools/asset-pipeline/shadow-patches")),
            verified: verified_patch_paths(&json(
                "tools/asset-pipeline/shadow-patches/manifest.json",
            )),
            table: json("tools/asset-pipeline/primitive-connectors.json"),
            vocabulary: SectionVocabulary::from_json(&json(
                "tools/asset-pipeline/section-vocabulary.json",
            ))
            .expect("the section vocabulary reads"),
            probe: inferred["cavityProbe"]
                .as_str()
                .expect("a cavity probe")
                .to_string(),
            table_depth: json("docs/verified-facts/geometry.json")["tablePlane"]
                ["depthBelowTopLdu"]
                .as_f64()
                .expect("the table plane depth"),
            rails: measured_rails(),
            faces_by_part: RefCell::default(),
        }
    }

    pub fn with_archive_parts(mut self, parts: &ArchiveParts) -> Pipeline {
        for (path, text) in &parts.library {
            self.library
                .0
                .entry(path.clone())
                .or_insert_with(|| text.clone());
        }
        for (path, text) in &parts.shadow {
            self.shadow
                .0
                .entry(path.clone())
                .or_insert_with(|| text.clone());
        }
        self
    }

    pub fn without_missing(&self, text: &str, parts: &ArchiveParts) -> (String, Vec<String>) {
        let mut skipped = Vec::new();
        let kept: Vec<&str> = text
            .lines()
            .filter(|line| match references(line).first() {
                Some(name) if needs_missing(&self.library.0, &parts.missing, name) => {
                    skipped.push(name.clone());
                    false
                }
                _ => true,
            })
            .collect();
        skipped.sort();
        skipped.dedup();
        (kept.join("\n"), skipped)
    }

    pub fn with_part(mut self, path: &str, text: &str) -> Pipeline {
        self.library.0.insert(path.to_string(), text.to_string());
        self.faces_by_part.get_mut().clear();
        self.shadow.0.insert(path.to_string(), text.to_string());
        self
    }

    fn stud_primitives(&self) -> Vec<String> {
        stud_primitives_from_table(&self.table).expect("stud primitives")
    }

    pub fn faces(&self, instances: &[ModelInstance]) -> Vec<Vec<PartFace>> {
        self.drawn_faces(instances)
            .into_iter()
            .zip(instances)
            .map(|(faces, instance)| {
                faces.unwrap_or_else(|| {
                    panic!("{} compiles against the pinned library", instance.part)
                })
            })
            .collect()
    }

    pub fn drawn_faces(&self, instances: &[ModelInstance]) -> Vec<Option<Vec<PartFace>>> {
        let mut extractor = ConnectorExtractor::new(
            ShadowSnaps::new(&self.library, &self.shadow).patched(ShadowPatches {
                files: &self.patches,
                verified: &self.verified,
                copies: &[],
            }),
            PrimitiveConnectors::new(
                &self.library,
                PrimitiveTable::from_json(&self.table).expect("the primitive table reads"),
            ),
            InferredFeatures::new(&self.library, self.vocabulary.clone(), &self.probe)
                .expect("the cavity probe measures"),
        );
        let mut baker = self.baker();
        let mut by_part = self.faces_by_part.borrow_mut();
        instances
            .iter()
            .map(|instance| {
                by_part
                    .entry(instance.part.clone())
                    .or_insert_with(|| {
                        let path = baker.standard_part(&instance.part).ok()?.path.clone();
                        Some(
                            published_faces(&extractor.extract(&path))
                                .iter()
                                .filter_map(|published| PartFace::of(&published.face))
                                .collect(),
                        )
                    })
                    .clone()
            })
            .collect()
    }

    fn baker(&self) -> ModelBaker<'_, Files> {
        ModelBaker::new(
            &self.library,
            self.stud_primitives(),
            Vec::new(),
            ColourTable::default(),
            self.table_depth,
        )
        .expect("the stud primitives compile")
    }

    pub fn vehicles(&self, text: &str) -> Result<Vec<Vehicle>, VehiclesError> {
        self.vehicles_of(&bake_model(text).expect("the model reads").instances)
    }

    pub fn identified_vehicles(&self, text: &str) -> Result<Vec<Vehicle>, VehiclesError> {
        self.vehicles_of(&self.identified_model(text).instances)
    }

    pub fn identified_model(&self, text: &str) -> BakedModel {
        let identified = BakeOptions {
            omr_authoring_identification: true,
            ..BakeOptions::default()
        };
        let authored = bake_model(text).expect("the model reads");
        let faces = self.drawn_faces(&authored.instances);
        let mask: Vec<bool> = faces.iter().map(Option::is_some).collect();
        let drawn: Vec<&[PartFace]> = faces.iter().flatten().map(Vec::as_slice).collect();
        let kept = keep_authored_joints(&ModelSource::read(text, None), &identified, &mask, &drawn)
            .expect("the authored joints are kept");
        bake_model_with(text, kept.options(&identified)).expect("the model reads")
    }

    pub fn add_inline_parts(&mut self, text: &str) {
        let mut sections: Vec<(String, String)> = Vec::new();
        for line in text.lines() {
            if let Some(name) = line.strip_prefix("0 FILE ") {
                sections.push((name.trim().to_lowercase(), String::new()));
            } else if let Some((_, body)) = sections.last_mut() {
                body.push_str(line);
                body.push('\n');
            }
        }
        let official_of = |name: &str| match name.split_once(" - ") {
            Some((_, part)) => part.to_string(),
            None => name.to_string(),
        };
        let inline: Vec<(String, String)> = sections
            .into_iter()
            .skip(1)
            .filter(|(name, _)| name.ends_with(".dat") || name.ends_with(".ldr"))
            .collect();
        for (name, body) in &inline {
            let mut rewritten = String::new();
            for line in body.lines() {
                let mut out = line.to_string();
                for (other, _) in &inline {
                    if out.to_lowercase().ends_with(other.as_str()) {
                        let keep = out.len() - other.len();
                        out = format!("{}{}", &out[..keep], official_of(other));
                        break;
                    }
                }
                rewritten.push_str(&out);
                rewritten.push('\n');
            }
            for path in [official_of(name), name.clone()] {
                let path = format!("parts/{}", path.replace('\\', "/"));
                self.library
                    .0
                    .entry(path)
                    .or_insert_with(|| rewritten.clone());
            }
        }
    }

    fn vehicles_of(&self, instances: &[ModelInstance]) -> Result<Vec<Vehicle>, VehiclesError> {
        let faces = self.faces(instances);
        let drawn: Vec<&[PartFace]> = faces.iter().map(Vec::as_slice).collect();
        self.baker().vehicles(instances, &drawn, &self.rails)
    }

    pub fn saved_vehicles(&self, text: &str) -> Option<(Vec<Vehicle>, Option<String>)> {
        let instances = &bake_model(text).expect("the model reads").instances;
        let faces = self.faces(instances);
        let drawn: Vec<&[PartFace]> = faces.iter().map(Vec::as_slice).collect();
        let mut saved = None;
        let result = self
            .baker()
            .read_running(instances, &drawn, &self.rails, Some(&mut saved));
        if let Err(VehiclesError::Surfaces(error)) = result {
            panic!("the model's surfaces are read: {error:?}");
        }
        saved
    }

    pub fn reported(&self, text: &str) -> (Vec<Vehicle>, Option<String>) {
        let instances = &self.identified_model(text).instances;
        let faces = self.faces(instances);
        let drawn: Vec<&[PartFace]> = faces.iter().map(Vec::as_slice).collect();
        self.baker()
            .reported_vehicles(instances, &drawn, &self.rails)
            .unwrap_or_else(|e| panic!("the model is read: {e:?}"))
    }

    pub fn part_bounds(&self, part: &str) -> [[f64; 3]; 2] {
        part_bounds(&self.library, part).unwrap_or_else(|e| panic!("{part} has bounds: {e:?}"))
    }
}
