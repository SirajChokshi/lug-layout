use std::cell::RefCell;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use brick_connect::Source;
use brick_extract::{
    verified_patch_paths, ConnectorExtractor, GeometryCopies, InferredFeatures,
    PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::Library;
use serde_json::Value;

const PATCH_MANIFEST: &str = "manifest.json";
const USAGE: &str = "usage: part_connectors <LDraw library> <LDCad shadow library> <shadow patches> <primitive table .json> <section vocabulary .json> <cavity probe part> <part>...";

struct Directory {
    root: PathBuf,
    loaded: RefCell<HashMap<String, Option<&'static str>>>,
}

impl Directory {
    fn new(root: &str) -> Directory {
        Directory {
            root: PathBuf::from(root),
            loaded: RefCell::default(),
        }
    }
}

impl Library for Directory {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(found) = self.loaded.borrow().get(path) {
            return *found;
        }
        let found = fs::read_to_string(self.root.join(path))
            .ok()
            .map(|text| &*Box::leak(text.into_boxed_str()));
        self.loaded.borrow_mut().insert(path.to_string(), found);
        found
    }
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

fn run(args: &[String]) -> Result<(), String> {
    let [ldraw, shadow, patches, primitives, vocabulary, probe, parts @ ..] = args else {
        return Err(USAGE.to_string());
    };
    let library = Directory::new(ldraw);
    let shadow = Directory::new(shadow);
    let patch_files = Directory::new(patches);
    let mut patch_manifest = read_json(&Path::new(patches).join(PATCH_MANIFEST))?;
    patch_manifest["shadowGeometry"] = read_json(&Path::new(patches).join("shadow-geometry.json"))?;
    let verified = verified_patch_paths(&patch_manifest);
    let copies = GeometryCopies::of_manifest(&patch_manifest);
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&library, &shadow).patched(ShadowPatches {
            files: &patch_files,
            verified: &verified,
            copies: &copies,
        }),
        PrimitiveConnectors::new(
            &library,
            PrimitiveTable::from_json(&read_json(Path::new(primitives))?)?,
        ),
        InferredFeatures::new(
            &library,
            SectionVocabulary::from_json(&read_json(Path::new(vocabulary))?)?,
            probe,
        )?,
    );
    for part in parts {
        let path = format!("parts/{part}");
        let extraction = extractor.extract(&path);
        let count = |source: Source| {
            extraction
                .connectors
                .iter()
                .filter(|connector| connector.source == source)
                .count()
        };
        println!(
            "{part}: {} shadow, {} patch, {} primitive, {} inferred, {} withheld faces, {} issues",
            count(Source::Shadow),
            count(Source::Patch),
            count(Source::Primitive),
            count(Source::Inferred),
            extraction.withheld.len(),
            extraction.issues.len()
        );
    }
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
