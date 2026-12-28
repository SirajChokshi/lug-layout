#![forbid(unsafe_code)]

use std::cell::OnceCell;
use std::collections::HashSet;

use brick_extract::{
    record_json, verified_patch_paths, ConnectorExtractor, GeometryCopy, InferredFeatures,
    PartRecords, PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches,
    ShadowSnaps, TierRecord, CONNECTIVITY_LICENSE,
};
use brick_ldraw::Library;
use serde_json::Value;

use crate::reply::InferredRecords;
use crate::request::ConnectorInputs;
use crate::wire;

const SHADOW_NAMESPACE: &str = wire::namespace::SHADOW;
const SHADOW_PATCH_NAMESPACE: &str = wire::namespace::SHADOW_PATCH;

struct Namespaced<'l, L: Library> {
    library: &'l L,
    namespace: &'static str,
}

impl<L: Library> Library for Namespaced<'_, L> {
    fn source(&self, path: &str) -> Option<&str> {
        self.library.source(&format!("{}{path}", self.namespace))
    }
}

pub struct InferenceFiles<'l, L: Library> {
    library: &'l L,
    shadow: Namespaced<'l, L>,
    patches: Namespaced<'l, L>,
}

impl<'l, L: Library> InferenceFiles<'l, L> {
    pub fn of(library: &'l L) -> Self {
        InferenceFiles {
            library,
            shadow: Namespaced {
                library,
                namespace: SHADOW_NAMESPACE,
            },
            patches: Namespaced {
                library,
                namespace: SHADOW_PATCH_NAMESPACE,
            },
        }
    }
}

pub struct PartInference<'a, L: Library> {
    extractor: ConnectorExtractor<'a, L, Namespaced<'a, L>>,
}

impl<L: Library> PartInference<'_, L> {
    pub fn reach(&mut self, path: &str) {
        self.extractor.reach(path);
    }

    pub fn record(&mut self, reference: &str, path: &str, license: &str) -> InferredRecords {
        let records = PartRecords::of(&self.extractor.extract(path));
        InferredRecords {
            connectivity: published(reference, CONNECTIVITY_LICENSE, &records.connectivity),
            connectors: published(reference, license, &records.connectors),
        }
    }
}

pub struct ConnectorInference<'r> {
    infer: HashSet<&'r str>,
    primitives: Option<&'r Value>,
    parsed_primitives: OnceCell<Result<PrimitiveTable, String>>,
    vocabulary: SectionVocabulary,
    cavity_probe: &'r str,
    axle_probe: Option<&'r str>,
    verified_patches: Option<HashSet<String>>,
    copies: Vec<GeometryCopy>,
}

fn published(part: &str, license: &str, record: &TierRecord) -> Option<Value> {
    (!record.is_empty()).then(|| record_json(part, license, record))
}

impl<'r> ConnectorInference<'r> {
    pub fn new(inputs: &'r ConnectorInputs) -> Result<Self, String> {
        Ok(ConnectorInference {
            infer: inputs.infer.iter().map(String::as_str).collect(),
            primitives: inputs.primitives.as_ref(),
            parsed_primitives: OnceCell::new(),
            vocabulary: SectionVocabulary::from_json(&inputs.section_vocabulary)?,
            cavity_probe: &inputs.cavity_probe,
            axle_probe: inputs.axle_probe.as_deref(),
            verified_patches: inputs
                .shadow_patch_manifest
                .as_ref()
                .map(verified_patch_paths),
            copies: inputs
                .shadow_patch_manifest
                .as_ref()
                .map(GeometryCopy::of_manifest)
                .unwrap_or_default(),
        })
    }

    pub fn wants(&self, reference: &str) -> bool {
        self.infer.contains(reference)
    }

    pub fn over<'a, L: Library>(
        &'a self,
        files: &'a InferenceFiles<'a, L>,
    ) -> Result<PartInference<'a, L>, String> {
        let verified = self
            .verified_patches
            .as_ref()
            .ok_or("inferring connectors needs the shadow patch manifest")?;
        self.extractor(files, verified)
    }

    fn extractor<'a, L: Library>(
        &'a self,
        files: &'a InferenceFiles<'a, L>,
        verified: &'a HashSet<String>,
    ) -> Result<PartInference<'a, L>, String> {
        let primitives = self
            .primitives
            .ok_or("inferring connectors needs the primitive table")?;
        let primitives = self
            .parsed_primitives
            .get_or_init(|| PrimitiveTable::from_json(primitives))
            .as_ref()
            .map_err(Clone::clone)?;
        let library = files.library;
        let mut inferred =
            InferredFeatures::new(library, self.vocabulary.clone(), self.cavity_probe)?;
        if let Some(axle) = self.axle_probe {
            inferred = inferred.with_axle_section(axle);
        }
        Ok(PartInference {
            extractor: ConnectorExtractor::new(
                ShadowSnaps::new(library, &files.shadow).patched(ShadowPatches {
                    files: &files.patches,
                    verified,
                    copies: &self.copies,
                }),
                PrimitiveConnectors::new(library, primitives.clone()),
                inferred,
            ),
        })
    }

    #[cfg(feature = "plugins")]
    pub fn parts<L: Library>(
        &self,
        library: &L,
        paths: &[&str],
    ) -> Result<Vec<PartRecords>, String> {
        let empty = HashSet::new();
        let verified = self.verified_patches.as_ref().unwrap_or(&empty);
        let files = InferenceFiles::of(library);
        let mut inference = self.extractor(&files, verified)?;
        Ok(paths
            .iter()
            .map(|path| PartRecords::of(&inference.extractor.extract(path)))
            .collect())
    }
}
