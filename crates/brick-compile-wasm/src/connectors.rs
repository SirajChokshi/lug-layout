#![forbid(unsafe_code)]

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

pub struct ConnectorInference<'r> {
    infer: HashSet<&'r str>,
    primitives: Option<&'r Value>,
    vocabulary: SectionVocabulary,
    cavity_probe: &'r str,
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
            vocabulary: SectionVocabulary::from_json(&inputs.section_vocabulary)?,
            cavity_probe: &inputs.cavity_probe,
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

    fn with_extractor<L: Library, R>(
        &self,
        library: &L,
        verified: &HashSet<String>,
        read: impl FnOnce(&mut ConnectorExtractor<'_, L, Namespaced<'_, L>>) -> R,
    ) -> Result<R, String> {
        let primitives = self
            .primitives
            .ok_or("inferring connectors needs the primitive table")?;
        let shadow = Namespaced {
            library,
            namespace: SHADOW_NAMESPACE,
        };
        let patches = Namespaced {
            library,
            namespace: SHADOW_PATCH_NAMESPACE,
        };
        let mut extractor = ConnectorExtractor::new(
            ShadowSnaps::new(library, &shadow).patched(ShadowPatches {
                files: &patches,
                verified,
                copies: &self.copies,
            }),
            PrimitiveConnectors::new(library, PrimitiveTable::from_json(primitives)?),
            InferredFeatures::new(library, self.vocabulary.clone(), self.cavity_probe)?,
        );
        Ok(read(&mut extractor))
    }

    #[cfg(feature = "plugins")]
    pub fn parts<L: Library>(
        &self,
        library: &L,
        paths: &[&str],
    ) -> Result<Vec<PartRecords>, String> {
        let verified = self.verified_patches.clone().unwrap_or_default();
        self.with_extractor(library, &verified, |extractor| {
            paths
                .iter()
                .map(|path| PartRecords::of(&extractor.extract(path)))
                .collect()
        })
    }

    pub fn record<L: Library>(
        &self,
        library: &L,
        reference: &str,
        path: &str,
        license: &str,
    ) -> Result<InferredRecords, String> {
        let verified = self
            .verified_patches
            .as_ref()
            .ok_or("inferring connectors needs the shadow patch manifest")?;
        let records = self.with_extractor(library, verified, |extractor| {
            PartRecords::of(&extractor.extract(path))
        })?;
        Ok(InferredRecords {
            connectivity: published(reference, CONNECTIVITY_LICENSE, &records.connectivity),
            connectors: published(reference, license, &records.connectors),
        })
    }
}
