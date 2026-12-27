mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;

use brick_compile::bake::{BakeError, LatticeShape, ModelBaker, RecordShelf};
use brick_compile::compile::{rolling_mode_from_studs, stud_primitives_from_table};
use brick_compile::record::{BakeRecord, RecordError};
use brick_compile::vehicle::{part_bounds, PartFace, RailHeadBand};
use brick_compile::{compile_part, CompileOptions};
use brick_extract::{
    published_faces, verified_patch_paths, ConnectorExtractor, InferredFeatures,
    PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::colors::ColourTable;
use brick_ldraw::model::{bake_model_with, BakeOptions};
use brick_ldraw::Lod;
use brick_solid::cover::{tree_order, CoverShard, PartSolid};
use serde_json::Value;
use std::collections::BTreeSet;

const PART_FOLDER: &str = "parts/";
const PART_EXTENSION: &str = ".dat";
const MIN_RECORDED_PARTS: usize = 100;

fn geometry_facts() -> Value {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/verified-facts/geometry.json");
    serde_json::from_slice(&fs::read(path).expect("geometry facts are readable"))
        .expect("geometry facts are JSON")
}

fn table_depth() -> f64 {
    geometry_facts()["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("geometry facts record the table plane depth")
}

fn measured_rails() -> Vec<RailHeadBand> {
    geometry_facts()["rails"]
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
            .expect("the rail head reads")
        })
        .collect()
}

fn palette_list(palette: &Value, key: &str) -> Vec<String> {
    palette[key]
        .as_array()
        .expect("palette list")
        .iter()
        .map(|value| value.as_str().expect("palette string").to_string())
        .collect()
}

fn table_studs() -> Vec<String> {
    let table: Value = serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../tools/asset-pipeline/primitive-connectors.json"),
        )
        .expect("the primitive table is readable"),
    )
    .expect("the primitive table is JSON");
    stud_primitives_from_table(&table).expect("the table names stud primitives")
}

fn bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|value| value.to_bits()).collect()
}

#[test]
fn every_fixture_part_decodes_to_its_compiled_mesh_studs_bounds_and_the_same_solid() {
    let library = common::fixture_library();
    let palette: Value = serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/asset-pipeline/palette.json"),
        )
        .expect("palette"),
    )
    .expect("palette json");
    let options = CompileOptions {
        lod: Lod::Standard,
        stud_primitives: table_studs(),
        unofficial_allowlist: palette_list(&palette, "unofficialAllowlist"),
        ..CompileOptions::default()
    };
    let mut parts: Vec<&str> = library
        .0
        .keys()
        .filter_map(|path| path.strip_prefix(PART_FOLDER))
        .filter(|name| !name.contains('/') && name.ends_with(PART_EXTENSION))
        .collect();
    parts.sort_unstable();
    let mut recorded = 0;
    for reference in parts {
        let Ok(compiled) = compile_part(&library, reference, &options) else {
            continue;
        };
        let bounds = part_bounds(&library, reference).expect("bounds of a compiled part");
        let bytes = BakeRecord::of(&compiled, bounds).encode().expect("encode");
        let decoded = BakeRecord::decode(&bytes).expect("decode");
        assert_eq!(
            bits(&decoded.mesh.positions),
            bits(&compiled.mesh.positions),
            "{reference}"
        );
        assert_eq!(decoded.mesh.groups, compiled.mesh.groups, "{reference}");
        assert_eq!(decoded.studs.len(), compiled.studs.len(), "{reference}");
        for (kept, stud) in decoded.studs.iter().zip(&compiled.studs) {
            assert_eq!(kept.primitive, stud.primitive, "{reference}");
            assert_eq!(kept.color, stud.color, "{reference}");
            assert_eq!(
                kept.matrix.m.map(f64::to_bits),
                stud.matrix.m.map(f64::to_bits),
                "{reference}"
            );
        }
        assert_eq!(
            decoded.whole_bounds.map(|corner| corner.map(f64::to_bits)),
            bounds.map(|corner| corner.map(f64::to_bits)),
            "{reference}"
        );
        assert_eq!(
            decoded.tree_order,
            tree_order(&compiled.mesh),
            "{reference}"
        );
        assert_eq!(decoded.rounds, compiled.rounds, "{reference}");
        let rebuilt = decoded.part_solid().expect("a decoded record rebuilds");
        assert!(
            rebuilt.same_bits(&PartSolid::from_mesh(&compiled.mesh).with_rounds(&compiled.rounds)),
            "{reference}"
        );
        assert_eq!(decoded.encode().expect("re-encode"), bytes, "{reference}");
        recorded += 1;
    }
    assert!(
        recorded >= MIN_RECORDED_PARTS,
        "only {recorded} fixture parts compiled"
    );
}

#[test]
fn a_record_carrying_another_order_is_refused_or_rebuilds_a_different_solid() {
    let library = common::fixture_library();
    let compiled = compile_part(&library, "3001.dat", &CompileOptions::default()).expect("3001");
    let bounds = part_bounds(&library, "3001.dat").expect("bounds");
    let record = BakeRecord::of(&compiled, bounds);
    let built = PartSolid::from_mesh(&compiled.mesh).with_rounds(&compiled.rounds);
    let mut duplicated = record.clone();
    duplicated.tree_order[1] = duplicated.tree_order[0];
    assert!(matches!(duplicated.part_solid(), Err(RecordError::Order)));
    let mut short = record.clone();
    short.tree_order.pop();
    assert!(matches!(short.part_solid(), Err(RecordError::Order)));
    let mut identity = record.clone();
    identity.tree_order = (0..record.tree_order.len()).collect();
    assert_ne!(identity.tree_order, record.tree_order);
    let other = identity.part_solid().expect("a permutation rebuilds");
    assert!(!other.same_bits(&built));
    assert!(record.part_solid().expect("own order").same_bits(&built));
}

fn drawn_faces(
    library: &common::MemoryLibrary,
    drawn: &[brick_ldraw::model::ModelInstance],
) -> Vec<Vec<PartFace>> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let json = |path: &str| -> Value {
        serde_json::from_slice(&fs::read(root.join(path)).expect("readable repo file"))
            .expect("JSON")
    };
    let shadow = common::library_at(&root.join(".cache/ldcad-shadow-bundle"));
    let patches = common::library_at(&root.join("tools/asset-pipeline/shadow-patches"));
    let verified = verified_patch_paths(&json("tools/asset-pipeline/shadow-patches/manifest.json"));
    let table = json("tools/asset-pipeline/primitive-connectors.json");
    let inferred = json("tools/asset-pipeline/inferred-connectors.json");
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(library, &shadow).patched(ShadowPatches {
            files: &patches,
            verified: &verified,
            copies: &[],
        }),
        PrimitiveConnectors::new(
            library,
            PrimitiveTable::from_json(&table).expect("the primitive table reads"),
        ),
        InferredFeatures::new(
            library,
            SectionVocabulary::from_json(&json("tools/asset-pipeline/section-vocabulary.json"))
                .expect("the section vocabulary reads"),
            inferred["cavityProbe"].as_str().expect("a cavity probe"),
        )
        .expect("the cavity probe measures"),
    );
    drawn
        .iter()
        .map(|instance| {
            published_faces(&extractor.extract(&format!("parts/{}", instance.part)))
                .iter()
                .filter_map(|published| PartFace::of(&published.face))
                .collect()
        })
        .collect()
}

const RECORDED_TRAIN: &str = "10013-1.mpd";

fn palette() -> Value {
    serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/asset-pipeline/palette.json"),
        )
        .expect("palette"),
    )
    .expect("palette json")
}

#[test]
fn a_model_baked_from_records_equals_the_model_baked_from_compiled_parts() {
    let library = common::fixture_library();
    let palette = palette();
    let stud_primitives = table_studs();
    let allowlist = palette_list(&palette, "unofficialAllowlist");
    let rails = measured_rails();
    let source = fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../.cache/omr")
            .join(RECORDED_TRAIN),
    )
    .expect("the pinned OMR train is restored");
    let options = CompileOptions {
        lod: Lod::Standard,
        stud_primitives: stud_primitives.clone(),
        unofficial_allowlist: allowlist.clone(),
        rolling_mode: rolling_mode_from_studs(&library, &stud_primitives),
        ..CompileOptions::default()
    };
    let mut shelf = RecordShelf::new();
    let identified = BakeOptions {
        omr_authoring_identification: true,
        ..BakeOptions::default()
    };
    let source = bake_model_with(&source, identified).expect("model");
    let parts: BTreeSet<String> = source
        .instances
        .iter()
        .map(|instance| instance.part.clone())
        .collect();
    for reference in &parts {
        let Ok(compiled) = compile_part(&library, reference, &options) else {
            continue;
        };
        let bounds = part_bounds(&library, reference).expect("bounds");
        let bytes = BakeRecord::of(&compiled, bounds).encode().expect("encode");
        shelf.insert(
            reference.clone(),
            Arc::new(BakeRecord::decode(&bytes).expect("decode")),
        );
    }
    let drawn: Vec<_> = source
        .instances
        .into_iter()
        .filter(|instance| shelf.contains_key(&instance.part))
        .collect();
    let faces = drawn_faces(&library, &drawn);
    let faces: Vec<&[PartFace]> = faces.iter().map(Vec::as_slice).collect();
    let bake = |records: Option<&RecordShelf>| {
        let baker = ModelBaker::new(
            &library,
            stud_primitives.clone(),
            allowlist.clone(),
            ColourTable::default(),
            table_depth(),
        )
        .expect("baker");
        let mut baker = match records {
            Some(shelf) => baker.with_records(shelf),
            None => baker,
        };
        let shapes: Vec<LatticeShape> = drawn
            .iter()
            .map(|instance| baker.lattice_shape(&instance.part).expect("shape"))
            .collect();
        let lattice = baker
            .lattice(&drawn, &shapes.iter().collect::<Vec<_>>())
            .expect("lattice");
        let cover = baker
            .cover(
                &drawn,
                &shapes.iter().collect::<Vec<_>>(),
                lattice.as_ref(),
                CoverShard::WHOLE,
            )
            .expect("cover");
        let vehicles = baker.vehicles(&drawn, &faces, &rails).expect("vehicles");
        let refused = drawn.iter().all(|instance| {
            matches!(
                baker.standard_part(&instance.part),
                Err(BakeError::Recorded { .. })
            )
        });
        (lattice, cover, vehicles, refused)
    };
    let compiled = bake(None);
    let recorded = bake(Some(&shelf));
    assert!(
        !drawn.is_empty() && !compiled.2.is_empty(),
        "the train bakes with a vehicle"
    );
    assert!(
        !compiled.3 && recorded.3,
        "only the recorded bake took every part from a record"
    );
    assert_eq!(recorded.0, compiled.0, "lattice");
    assert_eq!(recorded.1, compiled.1, "cover");
    assert_eq!(recorded.2, compiled.2, "vehicles");
}
