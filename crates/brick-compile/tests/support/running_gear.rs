#[path = "../common/mod.rs"]
mod common;
#[path = "head_band.rs"]
mod head_band;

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
use brick_ldraw::model::{bake_model, bake_model_with, BakeOptions, BakedModel, ModelInstance};
use common::{fixture_library, library_at, restored_library, MemoryLibrary};
use head_band::head_band;
use serde_json::Value;

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn json(path: &str) -> Value {
    serde_json::from_slice(&fs::read(repo(path)).expect("readable repo file")).expect("JSON")
}

pub struct Pipeline {
    library: MemoryLibrary,
    shadow: MemoryLibrary,
    patches: MemoryLibrary,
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
        let geometry = json("docs/verified-facts/geometry.json");
        Pipeline {
            library: fixture_library(),
            shadow: restored_library("ldcad-shadow-bundle"),
            patches: library_at(&repo("tools/asset-pipeline/shadow-patches")),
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
            table_depth: geometry["tablePlane"]["depthBelowTopLdu"]
                .as_f64()
                .expect("the table plane depth"),
            rails: geometry["rails"]
                .as_array()
                .expect("geometry facts list the rails")
                .iter()
                .map(|rail| {
                    head_band(rail)
                        .with_tightest_curve(rail["tightestCurveLdu"].as_f64())
                        .expect("the rail's tightest curve reads")
                })
                .collect(),
            faces_by_part: RefCell::default(),
        }
    }

    pub fn with_part(mut self, path: &str, text: &str) -> Pipeline {
        self.library.0.insert(path.to_string(), text.to_string());
        self.faces_by_part.get_mut().clear();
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

    fn baker(&self) -> ModelBaker<'_, MemoryLibrary> {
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
        let kept = keep_authored_joints(text, &identified, &mask, &drawn)
            .expect("the authored joints are kept");
        bake_model_with(text, kept.options(&identified)).expect("the model reads")
    }

    fn vehicles_of(&self, instances: &[ModelInstance]) -> Result<Vec<Vehicle>, VehiclesError> {
        let faces = self.faces(instances);
        let drawn: Vec<&[PartFace]> = faces.iter().map(Vec::as_slice).collect();
        self.baker().vehicles(instances, &drawn, &self.rails)
    }

    pub fn part_bounds(&self, part: &str) -> [[f64; 3]; 2] {
        part_bounds(&self.library, part).unwrap_or_else(|e| panic!("{part} has bounds: {e:?}"))
    }
}
