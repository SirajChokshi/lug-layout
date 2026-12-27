use std::collections::BTreeSet;
use std::fs;

use serde_json::{json, Value};

use super::harness::{repository_file, stud_primitives, Compiler, Reply};

const CUSTOM_PART: &str = "my-wall.dat";
const MISSING_SUBPART: &str = "my-wall-trim.dat";

fn compile(parts: &[&str]) -> Value {
    json!({
        "op": "compile",
        "lod": "standard",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "connectors": {
            "primitives": null,
            "sectionVocabulary": { "sizes": [], "lengths": [] },
            "cavityProbe": "stud.dat",
            "infer": [],
            "shadowPatchManifest": null,
        },
        "parts": parts,
        "inlineChecks": [],
    })
}

fn source() -> Vec<(&'static str, Vec<u8>)> {
    vec![("source", Vec::new())]
}

fn outcome(reply: &Reply) -> &Value {
    assert_eq!(reply.status(), "compiled", "{}", reply.header);
    &reply.header["parts"][0]
}

#[test]
fn a_compile_asks_only_for_files_it_lacks_and_never_again_for_one_sent_or_reported_absent() {
    let custom = format!(
        "0 My wall\n0 Name: {CUSTOM_PART}\n0 Author: A builder\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 16 0 -24 0 1 0 0 0 1 0 0 0 1 {MISSING_SUBPART}\n"
    );
    let mut compiler = Compiler::new("pinned").with_file(&format!("parts/{CUSTOM_PART}"), &custom);

    let reply = compiler.served(&compile(&[CUSTOM_PART]), &source(), None);

    let failed = outcome(&reply);
    assert_eq!(failed["status"], "failed", "{failed}");
    assert_eq!(failed["kind"], "unresolved", "{failed}");
    assert_eq!(failed["missing"], MISSING_SUBPART, "{failed}");
    assert!(compiler.requested.len() > 1, "{:?}", compiler.requested);
    let mut seen = BTreeSet::new();
    for path in compiler.requested.iter().flatten() {
        assert!(
            seen.insert(path),
            "{path} was asked for twice: {:?}",
            compiler.requested
        );
    }
    assert!(
        seen.iter().any(|path| path.ends_with(MISSING_SUBPART)),
        "{seen:?}"
    );
}

#[test]
fn files_sent_under_a_key_serve_later_calls_until_a_new_key_drops_them() {
    let mut compiler = Compiler::new("first");
    let first = compiler.served(&compile(&["3001.dat"]), &source(), None);
    let compiled = outcome(&first);
    assert_eq!(compiled["status"], "compiled", "{compiled}");
    assert_eq!(&first.range(&compiled["glb"])[..4], b"glTF");
    let first_round = compiler.requested[0].clone();

    let again = compiler.call(&compile(&["3001.dat"]), &source(), None);
    assert_eq!(outcome(&again)["status"], "compiled", "{}", again.header);
    assert_eq!(
        again.range(&outcome(&again)["glb"]),
        first.range(&compiled["glb"])
    );

    compiler.switch_library("second");
    let rekeyed = compiler.call(&compile(&["3001.dat"]), &source(), None);
    let need = outcome(&rekeyed);
    assert_eq!(need["status"], "need", "{need}");
    assert_eq!(need["paths"], json!(first_round));
}

fn pipeline_json(name: &str) -> Value {
    let path = repository_file("tools/asset-pipeline").join(name);
    let bytes = fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn a_part_wanting_connectors_asks_for_its_shadow_files_along_with_its_library_files() {
    let mut request = compile(&[CUSTOM_PART]);
    request["connectors"]["primitives"] = pipeline_json("primitive-connectors.json");
    let vocabulary = pipeline_json("section-vocabulary.json");
    request["connectors"]["sectionVocabulary"] =
        json!({ "sizes": vocabulary["sizes"], "lengths": vocabulary["lengths"] });
    request["connectors"]["shadowPatchManifest"] = json!({ "patches": [] });
    request["connectors"]["cavityProbe"] = json!("p/stud.dat");
    request["connectors"]["infer"] = json!([CUSTOM_PART]);
    let custom = format!(
        "0 My wall\n0 Name: {CUSTOM_PART}\n0 Author: A builder\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"
    );
    let mut compiler = Compiler::new("pinned").with_file(&format!("parts/{CUSTOM_PART}"), &custom);

    let reply = compiler.served(&request, &source(), None);

    let compiled = outcome(&reply);
    assert_eq!(compiled["status"], "compiled", "{compiled}");
    assert!(!compiled["connectors"].is_null(), "{compiled}");
    let round_of = |path: &str| {
        compiler
            .requested
            .iter()
            .position(|round| round.iter().any(|asked| asked == path))
            .unwrap_or_else(|| panic!("{path} was never asked for: {:?}", compiler.requested))
    };
    assert_eq!(
        round_of("shadow:parts/3001.dat"),
        round_of("parts/s/3001s01.dat")
    );
}
