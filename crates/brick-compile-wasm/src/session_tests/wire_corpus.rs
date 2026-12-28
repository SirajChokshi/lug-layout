use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;

use brick_compile::bake::ModelBaker;
use brick_compile::vehicle::PartFace;
use brick_connect::{constants, Gender};
use brick_extract::{
    published_faces, verified_patch_paths, ConnectorExtractor, InferredFeatures,
    PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::colors::{parse_ldconfig, ColourTable};
use brick_ldraw::model::{bake_model, bake_model_with, BakeOptions, Carry, UndrawnSections};
use brick_ldraw::Library;
use brick_math::trig::{cos, sin};
use brick_math::units;
use brick_math::zeta16::{
    attach_pose16, connector_pose, step_radians, to_studs, Pose16, Zeta16, ORDER,
};
use serde_json::{json, Value};

use super::harness::{
    face_segments, repository_file, stud_primitives, table_depth, Compiler, Face, Records, Reply,
};
use super::host_interface;
use crate::wire;

const CORPUS: &str = "packages/test-fixtures/compiler-wire";
const PROTOCOL_PIN: &str = "protocol.json";
const HOST_PIN: &str = "host.json";
const PROTOCOL_SOURCE: &str = "protocol.version in crates/brick-compile-wasm/constants.json";
const REWRITE: &str = "pnpm wire-corpus";
const LIBRARY_KEY: &str = "compiler-wire-corpus";
const RECORDS_KEY: &str = "compiler-wire-corpus-records";
const PRINT_WIDTH: usize = 100;
const INDENT: usize = 2;
const GLB_JSON_CHUNK_AT: usize = 12;
const GLB_CHUNK_HEADER_BYTES: usize = 8;
const CORPUS_COLOR_CODES: [u32; 2] = [36, 47];
const LDCONFIG: &str = ".cache/ldraw/LDConfig.ldr";
const OPAQUE_BUNDLE_INPUTS: [&str; 4] = [
    "request.request.connectors.primitives",
    "request.request.connectors.sectionVocabulary",
    "request.request.connectors.shadowPatchManifest",
    "request.request.query.interlock",
];
const KEYED_BY_DATA: [&str; 1] = ["reply.bricklinkIds"];

const OFFICIAL: &str = "0 !LDRAW_ORG Part UPDATE 2026-01
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
0 BFC CERTIFY CCW
";
const UNOFFICIAL: &str = "0 !LDRAW_ORG Unofficial_Part
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
0 BFC CERTIFY CCW
";

const MY_WAGONS: &str =
    include_str!("../../../../packages/import/test-data/my-container-and-tank-wagons.ldr");
const SYNTHETIC_YARD: &[u8] =
    include_bytes!("../../../../packages/test-fixtures/bluebrick/synthetic-yard.bbm");

fn json_file(path: &str) -> Value {
    let bytes = fs::read(repository_file(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn corpus_colors() -> Value {
    let path = repository_file(LDCONFIG);
    let ldconfig = fs::read_to_string(&path).unwrap_or_else(|e| panic!("{LDCONFIG}: {e}"));
    let table = ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig));
    CORPUS_COLOR_CODES
        .iter()
        .map(|&code| {
            let value = table
                .value(code)
                .unwrap_or_else(|| panic!("{LDCONFIG} defines colour {code}"));
            json!({ "code": code, "rgb": value.hex(), "alpha": value.alpha })
        })
        .collect()
}

fn part(name: &str, header: &str, body: &str) -> String {
    format!(
        "0 Compiler wire corpus {name}\n0 Name: {name}\n0 Author: Brick Railroad\n{header}{body}"
    )
}

#[derive(Default)]
struct Files(HashMap<String, String>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

impl Files {
    fn under(root: &str, namespace: &str) -> Files {
        let root = repository_file(root);
        let mut files = HashMap::new();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(&dir).unwrap_or_else(|e| {
                panic!(
                    "{}: {e}; run `pnpm --filter @brr/asset-pipeline restore-ldraw`",
                    dir.display()
                )
            }) {
                let path = entry.expect("a readable entry").path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let key = path
                    .strip_prefix(&root)
                    .expect("under its root")
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_lowercase();
                let bytes = fs::read(&path).expect("a readable file");
                files.insert(
                    format!("{namespace}{key}"),
                    String::from_utf8_lossy(&bytes).into_owned(),
                );
            }
        }
        Files(files)
    }

    fn with(mut self, path: &str, text: &str) -> Files {
        self.0.insert(path.to_string(), text.to_string());
        self
    }

    fn within(&self, namespace: &str) -> Files {
        Files(
            self.0
                .iter()
                .filter_map(|(path, text)| {
                    path.strip_prefix(namespace)
                        .map(|path| (path.to_string(), text.clone()))
                })
                .collect(),
        )
    }
}

struct Inputs {
    served: Files,
    library: Files,
    table: Value,
    vocabulary: Value,
    probe: String,
    manifest: Value,
    rails: Vec<Value>,
    table_depth: f64,
    track_catalog: Value,
}

impl Inputs {
    fn load() -> Inputs {
        let geometry = json_file("docs/verified-facts/geometry.json");
        let vocabulary = json_file("tools/asset-pipeline/section-vocabulary.json");
        let rails = geometry["rails"]
            .as_array()
            .expect("the geometry facts list the rails")
            .iter()
            .map(|rail| {
                let head = rail["railHeads"]
                    .as_array()
                    .expect("a rail lists its heads")
                    .iter()
                    .find(|head| !head["from"].as_str().unwrap_or("-").starts_with('-'))
                    .expect("a rail head beside the centre on the + side");
                json!({
                    "railPart": format!("ldraw:{}", rail["part"].as_str().expect("a rail part")),
                    "inner": head["from"],
                    "outer": head["to"],
                    "tightestCurveLdu": rail["tightestCurveLdu"],
                })
            })
            .collect();
        let mut served = custom_parts();
        served
            .0
            .extend(Files::under(".cache/ldcad-shadow-bundle", wire::namespace::SHADOW).0);
        served.0.extend(
            Files::under(
                "tools/asset-pipeline/shadow-patches",
                wire::namespace::SHADOW_PATCH,
            )
            .0,
        );
        let mut library = Files::under(".cache/ldraw", "");
        library.0.extend(
            served
                .0
                .iter()
                .map(|(path, text)| (path.clone(), text.clone())),
        );
        Inputs {
            served,
            library,
            table: json_file("tools/asset-pipeline/primitive-connectors.json"),
            vocabulary: json!({ "sizes": vocabulary["sizes"], "lengths": vocabulary["lengths"] }),
            probe: json_file("tools/asset-pipeline/inferred-connectors.json")["cavityProbe"]
                .as_str()
                .expect("a cavity probe")
                .to_string(),
            manifest: json_file("tools/asset-pipeline/shadow-patches/manifest.json"),
            rails,
            table_depth: table_depth(),
            track_catalog: json_file("docs/verified-facts/track-catalog.json"),
        }
    }

    fn compiler(&self) -> Compiler {
        self.served
            .0
            .iter()
            .fold(Compiler::new(LIBRARY_KEY), |compiler, (path, text)| {
                compiler.with_file(path, text)
            })
    }

    fn connectors(&self, infer: &[&str]) -> Value {
        json!({
            "primitives": self.table,
            "sectionVocabulary": self.vocabulary,
            "cavityProbe": self.probe,
            "axleProbe": json_file("tools/asset-pipeline/inferred-connectors.json")["axleProbe"],
            "infer": infer,
            "shadowPatchManifest": self.manifest,
        })
    }

    fn vehicles(&self) -> Value {
        json!({ "railHeads": self.rails })
    }
}

fn custom_parts() -> Files {
    let wide = "4 16 0 0 0 50000 0 0 50000 0 20 0 0 20\n";
    let square = "4 16 0 0 0 231700 0 0 231700 0 231700 0 0 231700\n";
    Files::default()
        .with(
            "parts/corpus-wide.dat",
            &part("corpus-wide.dat", OFFICIAL, wide),
        )
        .with(
            "parts/corpus-missing.dat",
            &part(
                "corpus-missing.dat",
                OFFICIAL,
                "1 16 0 0 0 1 0 0 0 1 0 0 0 1 corpus-nowhere.dat\n",
            ),
        )
        .with(
            "parts/corpus-unofficial.dat",
            &part(
                "corpus-unofficial.dat",
                UNOFFICIAL,
                "3 16 0 0 0 20 0 0 0 0 20\n",
            ),
        )
        .with(
            "parts/corpus-malformed.dat",
            &part("corpus-malformed.dat", OFFICIAL, "3 16 0 0 0 20 0\n"),
        )
        .with(
            "parts/corpus-square.dat",
            &part("corpus-square.dat", OFFICIAL, square),
        )
        .with(
            "parts/corpus-loop.dat",
            &part(
                "corpus-loop.dat",
                OFFICIAL,
                "1 16 0 0 0 1 0 0 0 1 0 0 0 1 corpus-loop.dat\n",
            ),
        )
        .with(
            "parts/corpus-wheel.dat",
            &part(
                "corpus-wheel.dat",
                OFFICIAL,
                "1 16 0 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat\n1 16 6 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat\n",
            ),
        )
        .with(
            "parts/corpus-axle.dat",
            &part(
                "corpus-axle.dat",
                OFFICIAL,
                "1 16 -44 0 0 0 88 0 2.5 0 0 0 0 2.5 4-4cyli.dat\n",
            ),
        )
        .with(
            "parts/corpus-wheelset.dat",
            &part(
                "corpus-wheelset.dat",
                OFFICIAL,
                "1 16 52 0 0 -1 0 0 0 1 0 0 0 -1 corpus-wheel.dat\n1 16 -52 0 0 1 0 0 0 1 0 0 0 1 corpus-wheel.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 corpus-axle.dat\n",
            ),
        )
}

fn glb_extras(glb: &[u8]) -> Value {
    let length = u32::from_le_bytes(
        glb[GLB_JSON_CHUNK_AT..GLB_JSON_CHUNK_AT + 4]
            .try_into()
            .expect("a GLB chunk length"),
    );
    let start = GLB_JSON_CHUNK_AT + GLB_CHUNK_HEADER_BYTES;
    let end = start + usize::try_from(length).expect("a chunk length");
    let document: Value = serde_json::from_slice(&glb[start..end]).expect("a GLB JSON chunk");
    document["extras"].clone()
}

fn face(published: &PartFace) -> Face {
    Face {
        origin: published.origin,
        direction: published.direction,
        gender: match published.gender {
            Gender::Male => constants::gender::MALE,
            Gender::Female => constants::gender::FEMALE,
        },
        caps: published.caps,
        slide: u8::from(published.slide),
        group: published.group.clone().unwrap_or_default(),
        sections: published
            .sections
            .iter()
            .map(|section| (section.code, section.size, section.length))
            .collect(),
        piece: published.piece,
    }
}

struct ModelFaces {
    instance_parts: Vec<u32>,
    parts: Vec<Vec<Face>>,
}

impl ModelFaces {
    fn of(inputs: &Inputs, model: &str) -> ModelFaces {
        let instances = bake_model(model).expect("the model reads").instances;
        let shadow = inputs.library.within(wire::namespace::SHADOW);
        let patches = inputs.library.within(wire::namespace::SHADOW_PATCH);
        let verified = verified_patch_paths(&inputs.manifest);
        let mut extractor = ConnectorExtractor::new(
            ShadowSnaps::new(&inputs.library, &shadow).patched(ShadowPatches {
                files: &patches,
                verified: &verified,
                copies: &[],
            }),
            PrimitiveConnectors::new(
                &inputs.library,
                PrimitiveTable::from_json(&inputs.table).expect("the primitive table reads"),
            ),
            InferredFeatures::new(
                &inputs.library,
                SectionVocabulary::from_json(&inputs.vocabulary).expect("the vocabulary reads"),
                &inputs.probe,
            )
            .and_then(|features| {
                features
                    .with_axle_config(&json_file("tools/asset-pipeline/inferred-connectors.json"))
            })
            .expect("the cavity probe measures"),
        );
        let mut baker = ModelBaker::new(
            &inputs.library,
            stud_primitives(),
            Vec::new(),
            ColourTable::default(),
            inputs.table_depth,
        )
        .expect("the stud primitives compile");
        let mut parts: Vec<Vec<Face>> = Vec::new();
        let mut part_of: HashMap<String, u32> = HashMap::new();
        let mut instance_parts = Vec::with_capacity(instances.len());
        for instance in &instances {
            let next = u32::try_from(parts.len()).expect("few parts");
            let at = *part_of.entry(instance.part.clone()).or_insert(next);
            if at == next {
                let path = baker
                    .standard_part(&instance.part)
                    .unwrap_or_else(|e| panic!("{} compiles: {e}", instance.part))
                    .path
                    .clone();
                parts.push(
                    published_faces(&extractor.extract(&path))
                        .iter()
                        .filter_map(|published| PartFace::of(&published.face))
                        .map(|published| face(&published))
                        .collect(),
                );
            }
            instance_parts.push(at);
        }
        ModelFaces {
            instance_parts,
            parts,
        }
    }

    fn segments(&self) -> Vec<(&'static str, Vec<u8>)> {
        face_segments(&self.instance_parts, &self.parts)
    }
}

fn model_segments(model: &str) -> Vec<(&'static str, Vec<u8>)> {
    let instances = bake_model(model).expect("the model reads").instances.len();
    vec![
        (wire::segment::SOURCE, model.as_bytes().to_vec()),
        (wire::segment::DRAWN, vec![1; instances]),
    ]
}

fn with_faces(model: &str, faces: &ModelFaces) -> Vec<(&'static str, Vec<u8>)> {
    let mut segments = model_segments(model);
    segments.extend(faces.segments());
    segments
}

fn studio_archive(entries: &[(&str, &str)], flags: u16) -> Vec<u8> {
    const STORED: u16 = 0;
    const VERSION: [u8; 2] = [20, 0];
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, text) in entries {
        let offset = u32::try_from(out.len()).expect("an offset");
        let size = u32::try_from(text.len()).expect("a size");
        let name_length = u16::try_from(name.len()).expect("a name length");
        out.extend(0x0403_4b50u32.to_le_bytes());
        out.extend(VERSION);
        out.extend(flags.to_le_bytes());
        out.extend(STORED.to_le_bytes());
        out.extend([0; 8]);
        out.extend(size.to_le_bytes());
        out.extend(size.to_le_bytes());
        out.extend(name_length.to_le_bytes());
        out.extend([0, 0]);
        out.extend(name.as_bytes());
        out.extend(text.as_bytes());
        central.extend(0x0201_4b50u32.to_le_bytes());
        central.extend(VERSION);
        central.extend(VERSION);
        central.extend(flags.to_le_bytes());
        central.extend(STORED.to_le_bytes());
        central.extend([0; 8]);
        central.extend(size.to_le_bytes());
        central.extend(size.to_le_bytes());
        central.extend(name_length.to_le_bytes());
        central.extend([0; 12]);
        central.extend(offset.to_le_bytes());
        central.extend(name.as_bytes());
    }
    let directory_offset = u32::try_from(out.len()).expect("an offset");
    let count = u16::try_from(entries.len()).expect("an entry count");
    let directory_size = u32::try_from(central.len()).expect("a directory size");
    out.extend(central);
    out.extend(0x0605_4b50u32.to_le_bytes());
    out.extend([0; 4]);
    out.extend(count.to_le_bytes());
    out.extend(count.to_le_bytes());
    out.extend(directory_size.to_le_bytes());
    out.extend(directory_offset.to_le_bytes());
    out.extend([0, 0]);
    out
}

fn greatest_common_divisor(a: i128, b: i128) -> i128 {
    if b == 0 {
        a.abs()
    } else {
        greatest_common_divisor(b, a % b)
    }
}

fn rational(decimal: &str) -> Value {
    let (whole, fraction) = decimal.split_once('.').unwrap_or((decimal, ""));
    let digits = format!("{whole}{fraction}");
    let numerator: i128 = digits.parse().expect("a decimal");
    let denominator = 10i128.pow(u32::try_from(fraction.len()).expect("few digits"));
    let divisor = greatest_common_divisor(numerator, denominator);
    json!({
        "numerator": (numerator / divisor).to_string(),
        "denominator": (denominator / divisor).to_string(),
    })
}

fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn wire_fields(value: &Value, path: &str, scope: &str, out: &mut BTreeSet<String>) {
    if OPAQUE_BUNDLE_INPUTS.contains(&path) {
        out.insert(format!("{scope} {path}: bundle data"));
        return;
    }
    out.insert(format!("{scope} {path}: {}", kind(value)));
    match value {
        Value::Array(items) => {
            for item in items {
                wire_fields(item, &format!("{path}[]"), scope, out);
            }
        }
        Value::Object(entries) if KEYED_BY_DATA.contains(&path) => {
            for item in entries.values() {
                wire_fields(item, &format!("{path}{{key}}"), scope, out);
            }
        }
        Value::Object(entries) => {
            for (key, item) in entries {
                wire_fields(item, &format!("{path}.{key}"), scope, out);
            }
        }
        _ => {}
    }
}

#[derive(Default)]
struct Corpus {
    exchanges: BTreeMap<String, String>,
    fields: BTreeSet<String>,
}

impl Corpus {
    fn record(&mut self, name: &str, compiler: &Compiler, reply: &Reply) {
        let mut header = reply.header.clone();
        if let Some(phases) = header.get_mut("phases").and_then(Value::as_object_mut) {
            for timing in phases.values_mut() {
                *timing = json!(0.0);
            }
        }
        let request = &compiler.last_envelope["request"];
        let op = request["op"].as_str().expect("every request names its op");
        let scope = request["query"]["op"]
            .as_str()
            .map_or_else(|| op.to_string(), |query| format!("{op} {query}"));
        let status = header["status"].as_str().expect("every reply has a status");
        wire_fields(&compiler.last_envelope, "request", &scope, &mut self.fields);
        wire_fields(
            &header,
            "reply",
            &format!("{scope} {status}"),
            &mut self.fields,
        );
        let exchange = json!({ "request": compiler.last_envelope, "reply": header });
        let file = format!("{name}.json");
        assert!(
            self.exchanges
                .insert(file.clone(), text(&exchange))
                .is_none(),
            "the corpus names {file} twice"
        );
    }

    fn pin(&self) -> Value {
        json!({ "protocol": wire::protocol::VERSION, "fields": self.fields })
    }

    fn files(&self) -> BTreeMap<String, String> {
        let mut files = self.exchanges.clone();
        files.insert(PROTOCOL_PIN.to_string(), text(&self.pin()));
        files
    }
}

fn text(value: &Value) -> String {
    let mut out = String::new();
    printed(value, 0, 0, &mut out);
    out.push('\n');
    out
}

fn printed(value: &Value, indent: usize, lead: usize, out: &mut String) {
    let flat = serde_json::to_string(value).expect("JSON prints");
    let fits = indent + lead + flat.len() <= PRINT_WIDTH;
    match value {
        Value::Array(items) if !items.is_empty() && !fits => {
            out.push_str("[\n");
            for (at, item) in items.iter().enumerate() {
                out.push_str(&" ".repeat(indent + INDENT));
                printed(item, indent + INDENT, 0, out);
                out.push_str(if at + 1 < items.len() { ",\n" } else { "\n" });
            }
            out.push_str(&" ".repeat(indent));
            out.push(']');
        }
        Value::Object(entries) if !entries.is_empty() && !fits => {
            out.push_str("{\n");
            for (at, (key, item)) in entries.iter().enumerate() {
                let key = serde_json::to_string(key).expect("a key prints");
                out.push_str(&" ".repeat(indent + INDENT));
                out.push_str(&key);
                out.push_str(": ");
                printed(item, indent + INDENT, key.len() + 2, out);
                out.push_str(if at + 1 < entries.len() { ",\n" } else { "\n" });
            }
            out.push_str(&" ".repeat(indent));
            out.push('}');
        }
        _ => out.push_str(&flat),
    }
}

fn read_model(corpus: &mut Corpus, inputs: &Inputs) {
    let source = "0 FILE corpus.mpd
0 Compiler wire corpus model
0 Name: corpus.mpd
0 Author: Brick Railroad
0 !COLOUR Corpus_Teal CODE 500 VALUE #20A0A0 EDGE #333333
0 !COLOUR Corpus_Chrome CODE 501 VALUE #E0E0E0 EDGE #333333 CHROME
0 !COLOUR Corpus_Glitter CODE 502 VALUE #DF6695 EDGE #9A2A66 ALPHA 128 LUMINANCE 5 MATERIAL GLITTER VALUE #923978 FRACTION 0.17 VFRACTION 0.2 SIZE 1
0 !COLOUR Corpus_Sparkle CODE 503 VALUE #1E1E1E EDGE #595959 MATERIAL GLITTER VALUE #FFFFFF ALPHA 200 LUMINANCE 3 FRACTION 0.3 VFRACTION 0.1 MINSIZE 1 MAXSIZE 2
0 !COLOUR Corpus_Speckle CODE 504 VALUE #3F3F3F EDGE #595959 MATERIAL SPECKLE VALUE #595959 ALPHA 255 LUMINANCE 2 FRACTION 0.4 SIZE 1
0 !COLOUR Corpus_Granite CODE 505 VALUE #6D6E5C EDGE #333333 MATERIAL SPECKLE VALUE #A0A0A0 FRACTION 0.2 MINSIZE 1 MAXSIZE 3
0 !COLOUR Corpus_Velvet CODE 506 VALUE #6C0B4A EDGE #333333 MATERIAL FABRIC VELVET
0 !COLOUR Corpus_Shimmer CODE 507 VALUE #A0A0C0 EDGE #333333 MATERIAL SHIMMER FRACTION 0.5
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat
1 500 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat
1 501 0 -72 0 1 0 0 0 1 0 0 0 1 3001.dat
1 502 0 -96 0 1 0 0 0 1 0 0 0 1 3001.dat
1 503 0 -120 0 1 0 0 0 1 0 0 0 1 3001.dat
1 504 0 -144 0 1 0 0 0 1 0 0 0 1 3001.dat
1 505 0 -168 0 1 0 0 0 1 0 0 0 1 3001.dat
1 506 0 -192 0 1 0 0 0 1 0 0 0 1 3001.dat
1 507 0 -216 0 1 0 0 0 1 0 0 0 1 3001.dat
1 1 40.0003 -48 -20.25 0 0 1 0 1 0 -1 0 0 corpus-sub.ldr
1 14 0 0 0 0.7071 0 0.7071 0 1 0 -0.7071 0 0.7071 3024.dat
1 16 706.146652 0 0.02 1 0 0 0 1 0 0 0 1 74746.dat
3 16 0 0 0 20 0 0 0 0 20
0 SYNTH BEGIN HOSE_FLEXIBLE_8.5L 0
0 SYNTH SYNTHESIZED BEGIN
1 0 0 -8 40 1 0 0 0 1 0 0 0 1 3024.dat
0 SYNTH SYNTHESIZED END
0 SYNTH END
0 FILE corpus-sub.ldr
0 Corpus submodel
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat
0 FILE 3024.dat
0 Plate 1 x 1, drawn inline
0 Name: 3024.dat
3 16 -10 0 -10 10 0 -10 10 0 10
";
    let mut compiler = inputs.compiler();
    let read = compiler.call(
        &json!({
            "op": "readModel",
            "omrAuthoringIdentification": true,
            "authoredPoseParts": ["74746"],
            "keptAuthored": {
                "line": [1],
                "lineKind": ["placement"],
                "axis": [2],
                "carried": { "part": [2], "via": [2], "onto": [1] },
            },
        }),
        &[(wire::segment::SOURCE, source.as_bytes().to_vec())],
        None,
    );
    assert_eq!(read.status(), "read", "{}", read.header);
    corpus.record("read-model", &compiler, &read);
    flexible_paths(corpus, inputs);
    let refused = compiler.call(&json!({ "op": "readModel" }), &[], None);
    assert_eq!(refused.status(), "error", "{}", refused.header);
    corpus.record("read-model-error", &compiler, &refused);
    refused_model(
        corpus,
        &mut compiler,
        "read-model-loop",
        "0 FILE left.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 right.ldr\n0 FILE right.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 left.ldr\n",
    );
    refused_model(
        corpus,
        &mut compiler,
        "read-model-damaged",
        "0 my part\n1 16 0 0 0 1 0 0 0 1 0 0 0 1\n",
    );
}

const FLEXIBLE_MODEL: &str = "0 FILE corpus-yard.ldr
0 Corpus yard with LDCad paths
1 0 0 0 0 1 0 0 0 1 0 0 0 1 corpus-hose.ldr
1 0 0 0 80 1 0 0 0 1 0 0 0 1 corpus-cable.ldr
0 FILE corpus-hose.ldr
0 Corpus hose
0 !LDCAD CONTENT [type=path] [addFallBack=default] [looped=false]
0 !LDCAD PATH_POINT [type=bezier] [posOri=0 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=25] [nextCPDist=40] [cirR=20] [cirDir=xyCW] [prevYRoll=0] [nextYRoll=0]
0 !LDCAD PATH_POINT [type=bezier] [posOri=120 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=40] [nextCPDist=25] [cirR=20] [cirDir=xyCW] [prevYRoll=0] [nextYRoll=0]
0 !LDCAD PATH_SKIN [donCol=16] [donOri=1 0 0 0 1 0 0 0 1] [donPart=ldcRigid3mmHoseSeg.dat] [donYSize=400%] [donCen=absCen] [donCenYOfs=0] [donFinScale=fitDon2Seg] [donPlace=deform] [donYAlign=0] [donInline=false] [segSize=100%] [segSizeTol=5%] [segsCnt=0] [segsGrp=0] [segsMaxMerge=10] [segsMrgAng=0] [segsMrgRollAng=0] [segsEdgeDelKind=keepFirstLeft]
0 FILE corpus-cable.ldr
0 Corpus cable drawn by its builder
0 !LDCAD CONTENT [type=path] [addFallBack=default] [looped=false]
0 !LDCAD PATH_POINT [type=bezier] [posOri=0 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=25] [nextCPDist=40] [cirR=20] [cirDir=xyCW] [prevYRoll=0] [nextYRoll=0]
0 !LDCAD PATH_POINT [type=bezier] [posOri=120 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=40] [nextCPDist=25] [cirR=20] [cirDir=xyCW] [prevYRoll=0] [nextYRoll=0]
0 !LDCAD PATH_SKIN [donCol=16] [donOri=1 0 0 0 1 0 0 0 1] [donPart=ldcTechFlexSysCableSeg.dat] [donYSize=400%] [donCen=absCen] [donCenYOfs=0] [donFinScale=fitDon2Seg] [donPlace=deform] [donYAlign=0] [donInline=false] [segSize=100%] [segSizeTol=5%] [segsCnt=0] [segsGrp=0] [segsMaxMerge=10] [segsMrgAng=0] [segsMrgRollAng=0] [segsEdgeDelKind=keepFirstLeft]
0 !LDCAD GENERATED [generator=LDCad 1.6c]
4 16 0 -2 -2 0 -2 2 120 -2 2 120 -2 -2
";

fn flexible_paths(corpus: &mut Corpus, inputs: &Inputs) {
    let donors = json_file("crates/brick-compile-cli/flexible-donors.json");
    let hose = FLEXIBLE_MODEL
        .split_once("0 FILE corpus-hose.ldr\n")
        .and_then(|(_, rest)| rest.split_once("0 FILE corpus-cable.ldr\n"))
        .map(|(hose, _)| hose)
        .expect("the corpus hose section");
    let mut compiler = inputs
        .compiler()
        .with_file("parts/corpus-hose.ldr", hose)
        .with_flexible_donors(donors);
    let read = compiler.call(
        &json!({ "op": "readModel" }),
        &[(wire::segment::SOURCE, FLEXIBLE_MODEL.as_bytes().to_vec())],
        None,
    );
    assert_eq!(read.status(), "read", "{}", read.header);
    let lsynth = read.header["lsynth"]
        .as_array()
        .expect("the read model lists its lsynth elements");
    assert_eq!(lsynth.len(), 2, "{}", read.header);
    assert_eq!(lsynth[0]["unverified"], true, "{}", read.header);
    corpus.record("read-model-flexible-donors", &compiler, &read);
    let compiled = compiler.served(
        &json!({
            "op": "compile",
            "lod": "standard",
            "studPrimitives": stud_primitives(),
            "unofficialAllowlist": ["parts/corpus-hose.ldr"],
            "connectors": inputs.connectors(&[]),
            "parts": ["corpus-hose.ldr"],
            "inlineChecks": [],
            "records": true,
        }),
        &[(wire::segment::SOURCE, FLEXIBLE_MODEL.as_bytes().to_vec())],
        None,
    );
    assert_eq!(compiled.status(), "compiled", "{}", compiled.header);
    assert_eq!(
        compiled.header["parts"][0]["status"], "compiled",
        "{}",
        compiled.header
    );
    corpus.record("compile-flexible-donors", &compiler, &compiled);
}

fn refused_model(corpus: &mut Corpus, compiler: &mut Compiler, name: &str, source: &str) {
    let refused = compiler.call(
        &json!({ "op": "readModel" }),
        &[(wire::segment::SOURCE, source.as_bytes().to_vec())],
        None,
    );
    assert_eq!(refused.status(), "error", "{}", refused.header);
    corpus.record(name, compiler, &refused);
}

fn read_studio(corpus: &mut Corpus, inputs: &Inputs) {
    let studio_model = "0 FILE m.io\n11 15 3 False 0 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 3001.dat\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 my-custom.dat\n";
    let archive = studio_archive(
        &[
            ("modelv2.ldr", studio_model),
            ("model2.ldr", "0 FILE 3001.dat\n0 BL_Item_No 3001\n"),
            (
                "CustomParts/my-custom.dat",
                "0 My custom part\n3 16 0 0 0 20 0 0 0 0 20\n",
            ),
        ],
        0,
    );
    let read_studio = json!({ "op": "readStudio" });
    let mut compiler = inputs.compiler();
    let read = compiler.call(&read_studio, &[(wire::segment::IO, archive)], None);
    assert_eq!(read.status(), "read", "{}", read.header);
    corpus.record("read-studio", &compiler, &read);
    let encrypted = studio_archive(&[("model.ldr", "0 x\n")], 1);
    let refused = compiler.call(&read_studio, &[(wire::segment::IO, encrypted)], None);
    assert_eq!(refused.status(), "rejected", "{}", refused.header);
    corpus.record("read-studio-rejected", &compiler, &refused);
}

fn assemble_part_files(corpus: &mut Corpus, inputs: &Inputs) {
    let mut compiler = inputs.compiler();
    let assembled = compiler.call(
        &json!({
            "op": "assemblePartFiles",
            "files": [
                { "name": "hut.ldr", "text": "1 4 0 0 0 1 0 0 0 1 0 0 0 1 my-custom.dat\n", "part": false },
                { "name": "plain.ldr", "text": "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n", "part": false },
                { "name": "my-custom.dat", "text": "0 My custom part\n3 16 0 0 0 20 0 0 0 0 20\n", "part": true },
            ],
        }),
        &[],
        None,
    );
    assert_eq!(assembled.status(), "assembled", "{}", assembled.header);
    corpus.record("assemble-part-files", &compiler, &assembled);
}

fn write_layout(corpus: &mut Corpus, inputs: &Inputs) {
    let zero = ["0", "0", "0", "0", "0", "0", "0", "0"];
    let layout = json!({
        "name": "yard.ldr",
        "title": "Yard",
        "notes": ["Exported from Brick Railroad."],
        "groups": [{
            "name": "Ground.ldr",
            "notes": [],
            "placements": [
                {
                    "color": 4,
                    "target": { "kind": "part", "path": "parts/3001.dat" },
                    "pose": { "kind": "lattice", "x": 0, "z": 0, "yPlates": 0, "turn": 0, "shift": [0, 0, 0] },
                },
                {
                    "color": 16,
                    "target": { "kind": "model", "key": "mine" },
                    "pose": { "kind": "lattice", "x": 100, "z": 40, "yPlates": 3, "turn": 1, "shift": [0, 24, 0] },
                },
                {
                    "color": 16,
                    "target": { "kind": "model", "key": "drawn" },
                    "pose": { "kind": "lattice", "x": 200, "z": 0, "yPlates": 0, "turn": 2, "shift": [0, 0, 0] },
                },
                {
                    "color": 8,
                    "target": { "kind": "part", "path": "parts/74746.dat" },
                    "pose": {
                        "kind": "field",
                        "pose": { "position": ["20", "1", "0", "0", "3", "0", "0", "0"], "heading": 1 },
                        "frame": [0, 0],
                        "frameHalfSteps": 0,
                        "y": 8,
                        "shear": {
                            "low": { "position": zero, "heading": 0 },
                            "high": { "position": ["16", "0", "0", "0", "0", "0", "0", "0"], "heading": 0 },
                            "risePlates": 1,
                        },
                    },
                },
            ],
        }],
        "models": [
            {
                "kind": "original",
                "key": "mine",
                "name": "my-yard.ldr",
                "text": "0 My yard\n0 Name: my-yard.ldr\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat\n",
            },
            {
                "kind": "drawn",
                "key": "drawn",
                "name": "drawn.ldr",
                "notes": ["Modified from LDraw."],
                "parts": [
                    {
                        "color": 1,
                        "reference": "parts/3023.dat",
                        "matrix": [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
                    },
                    {
                        "color": 150994944,
                        "reference": "ldraw:s-3001s01",
                        "matrix": [1, 0, 0, 0, 0, 1, 0, 24, 0, 0, 1, 0],
                    },
                    {
                        "color": 33688074,
                        "reference": "parts/3023.dat",
                        "matrix": [1, 0, 0, 0, 0, 1, 0, 48, 0, 0, 1, 0],
                    },
                ],
                "source": null,
                "inline": [],
            },
        ],
        "colours": [{
            "code": 150994944,
            "name": "My Glass",
            "rgb": [64, 160, 224],
            "alpha": 96,
            "edge": [32, 48, 64],
            "finish": null,
            "luminance": null,
            "material": null,
        }],
    });
    let mut compiler = inputs.compiler();
    let written = compiler.call(
        &json!({ "op": "writeLayout" }),
        &[(wire::segment::SOURCE, layout.to_string().into_bytes())],
        None,
    );
    assert_eq!(written.status(), "written", "{}", written.header);
    corpus.record("write-layout", &compiler, &written);
    let refused = compiler.call(
        &json!({ "op": "writeLayout" }),
        &[(wire::segment::SOURCE, b"{}".to_vec())],
        None,
    );
    assert_eq!(refused.status(), "error", "{}", refused.header);
    corpus.record("write-layout-error", &compiler, &refused);
    let yard = [
        "0 FILE yard.ldr",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 Upper.ldr",
        "1 16 47.5 -24 20 1 0 0 0 1 0 0 0 1 post.ldr",
        "0 STEP",
        "1 16 127.5 8 0 1 0 0 0 1 0 0 0 1 post.ldr",
        "0 STEP",
        "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
        "0 FILE Upper.ldr",
        "0 !BRR FRAME ORIGIN",
        "1 16 100 0 -40 0 0 -1 0 1 0 1 0 0 my-frame.ldr",
        "0 FILE my-frame.ldr",
        "0 !BRR FRAME ORIGIN",
        "1 2 0.25 0 0.2 1 0 0 0 1 0 0 0 1 3001.dat",
        "0 FILE post.ldr",
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat",
        "",
    ]
    .join("\n");
    let split = compiler.call(
        &json!({ "op": "layoutParts", "fileName": "yard.ldr" }),
        &[(wire::segment::SOURCE, yard.into_bytes())],
        None,
    );
    assert_eq!(split.status(), "split", "{}", split.header);
    corpus.record("layout-parts", &compiler, &split);
    let refused = compiler.call(
        &json!({ "op": "layoutParts", "fileName": "loop.ldr" }),
        &[(
            wire::segment::SOURCE,
            b"0 FILE loop.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 loop.ldr\n".to_vec(),
        )],
        None,
    );
    assert_eq!(refused.status(), "error", "{}", refused.header);
    corpus.record("layout-parts-error", &compiler, &refused);
}

const BLUEBRICK_BLACK: &str = "<IsKnownColor>true</IsKnownColor><Name>Black</Name>";

fn bluebrick_brick(id: u64, group: u64, links: &[(u64, Option<u64>)]) -> String {
    let connections: String = links
        .iter()
        .map(|(id, linked)| {
            let linked = linked.map(|id| id.to_string()).unwrap_or_default();
            format!("<Connexion id=\"{id}\"><LinkedTo>{linked}</LinkedTo></Connexion>")
        })
        .collect();
    format!(
        "<Brick id=\"{id}\"><DisplayArea><X>0</X><Y>0</Y><Width>1</Width><Height>1</Height></DisplayArea>\
         <MyGroup>{group}</MyGroup><PartNumber>3001.4</PartNumber><Orientation>0</Orientation>\
         <ActiveConnectionPointIndex>0</ActiveConnectionPointIndex><Altitude>0</Altitude>\
         <Connexions count=\"{}\">{connections}</Connexions></Brick>",
        links.len()
    )
}

fn bluebrick_group(id: u64, parent: Option<u64>) -> String {
    let parent = parent.map(|id| id.to_string()).unwrap_or_default();
    format!("<Group id=\"{id}\"><PartNumber /><MyGroup>{parent}</MyGroup></Group>")
}

fn bluebrick_with_broken_references() -> String {
    let hull = format!(
        "<HullProperties isVisible=\"false\"><hullColor>{BLUEBRICK_BLACK}</hullColor><hullThickness>1</hullThickness></HullProperties>"
    );
    let bricks = [
        bluebrick_brick(10, 50, &[(100, Some(101)), (102, Some(999))]),
        bluebrick_brick(11, 51, &[(101, Some(100)), (103, Some(100))]),
        bluebrick_brick(12, 52, &[(104, Some(105)), (105, Some(104))]),
        bluebrick_brick(13, 53, &[(105, None), (106, Some(106))]),
    ]
    .concat();
    let groups = [
        bluebrick_group(50, Some(51)),
        bluebrick_group(51, Some(50)),
        bluebrick_group(52, None),
        bluebrick_group(52, Some(50)),
    ]
    .concat();
    let track = format!(
        "<Layer type=\"brick\" id=\"1\"><Name>b</Name><Visible>true</Visible><Transparency>100</Transparency>{hull}\
         <DisplayBrickElevation>false</DisplayBrickElevation><Bricks>{bricks}</Bricks><Groups>{groups}</Groups></Layer>"
    );
    let measures = format!(
        "<Layer type=\"ruler\" id=\"2\"><Name>r</Name><Visible>true</Visible><Transparency>100</Transparency>{hull}\
         <RulerItems><CircularRuler><DisplayArea><X>0</X><Y>0</Y><Width>2</Width><Height>2</Height></DisplayArea><MyGroup />\
         <Color>{BLUEBRICK_BLACK}</Color><LineThickness>1</LineThickness><DisplayDistance>true</DisplayDistance><DisplayUnit>true</DisplayUnit>\
         <GuidelineColor>{BLUEBRICK_BLACK}</GuidelineColor><GuidelineThickness>1</GuidelineThickness><GuidelineDashPattern />\
         <Unit>1</Unit><MeasureFont><FontFamily>Arial</FontFamily><Size>8</Size><Style>Regular</Style></MeasureFont>\
         <MeasureFontColor>{BLUEBRICK_BLACK}</MeasureFontColor><Center><X>1</X><Y>1</Y></Center><Radius>1</Radius>\
         <AttachedBrick>77</AttachedBrick></CircularRuler></RulerItems><Groups /></Layer>"
    );
    format!(
        "<?xml version=\"1.0\"?><Map><Version>9</Version><Author>a</Author><LUG>l</LUG><Event>e</Event>\
         <Date><Day>1</Day><Month>2</Month><Year>2003</Year></Date><Comment>c</Comment>\
         <Layers><Layer type=\"flex\" id=\"9\" />{track}{measures}</Layers></Map>"
    )
}

fn read_bluebrick(corpus: &mut Corpus, inputs: &Inputs) {
    let read_bluebrick = json!({ "op": "readBlueBrick" });
    let mut compiler = inputs.compiler();
    let read = compiler.call(
        &read_bluebrick,
        &[(wire::segment::BBM, SYNTHETIC_YARD.to_vec())],
        None,
    );
    assert_eq!(read.status(), "read", "{}", read.header);
    corpus.record("read-bluebrick", &compiler, &read);
    let broken = compiler.call(
        &read_bluebrick,
        &[(
            wire::segment::BBM,
            bluebrick_with_broken_references().into_bytes(),
        )],
        None,
    );
    assert!(broken.header["map"]["issues"]
        .as_array()
        .is_some_and(|issues| !issues.is_empty()));
    corpus.record("read-bluebrick-issues", &compiler, &broken);
    let refused = compiler.call(
        &read_bluebrick,
        &[(wire::segment::BBM, b"<NotABlueBrickMap/>".to_vec())],
        None,
    );
    assert_eq!(refused.status(), "rejected", "{}", refused.header);
    corpus.record("read-bluebrick-rejected", &compiler, &refused);
}

const RELAY_TRACK: [&str; 2] = ["ldraw:74746", "ldraw:74747"];
const RELAY_STRAIGHT: usize = 0;
const RELAY_CURVE: usize = 1;
const RELAY_STUD_LDU: f64 = units::STUD_LDU as f64;
const RELAY_DEGREES_PER_STEP: f64 = 360.0 / ORDER as f64;
const RELAY_LAYER_ID: u64 = 9000;
const RELAY_FIRST_CONNECTION_ID: u64 = 1000;
const RELAY_PLATE_PLAN: [f64; 4] = [-320.0, -320.0, 320.0, 320.0];
const RELAY_PLATE_STUDS: [f64; 2] = [32.0, 32.0];
const RELAY_TRACK_STUDS: [f64; 2] = [2.0, 2.0];

type RelayEnd = (usize, usize);

struct RelayPiece {
    connectors: Vec<Pose16>,
    record: Value,
}

struct RelayBrick {
    part: &'static str,
    centre: [f64; 2],
    size: [f64; 2],
    orientation: String,
    altitude: &'static str,
}

fn relay_piece(catalog: &Value, id: &str) -> RelayPiece {
    let piece = catalog["pieces"]
        .as_array()
        .and_then(|pieces| pieces.iter().find(|piece| piece["id"] == id))
        .unwrap_or_else(|| panic!("{id} is in the track catalog"));
    let records: Vec<Value> = piece["connectors"]
        .as_array()
        .expect("the piece's connectors")
        .iter()
        .map(|connector| json!({ "coefficients": connector["coefficients"], "heading": connector["heading"] }))
        .collect();
    let connectors: Vec<Pose16> = records
        .iter()
        .map(|record| {
            let position: Zeta16 = std::array::from_fn(|k| {
                record["coefficients"][k]
                    .as_str()
                    .and_then(|text| text.parse().ok())
                    .expect("an integer coefficient")
            });
            Pose16::new(position, record["heading"].as_i64().expect("a heading"))
        })
        .collect();
    let frame = [
        piece["partFrame"]["xLdu"].as_f64().expect("xLdu"),
        piece["partFrame"]["zLdu"].as_f64().expect("zLdu"),
    ];
    let hull: Vec<f64> = connectors
        .iter()
        .flat_map(|connector| {
            let at = to_studs(&connector.position);
            [
                at.x * RELAY_STUD_LDU - frame[0],
                at.z * RELAY_STUD_LDU - frame[1],
            ]
        })
        .collect();
    RelayPiece {
        connectors,
        record: json!({ "connectors": records, "hull": hull, "frame": frame }),
    }
}

fn relay_laid(pieces: &[RelayPiece], sequence: &[usize]) -> Vec<Pose16> {
    let mut poses: Vec<Pose16> = Vec::new();
    for (i, &piece) in sequence.iter().enumerate() {
        let pose = match poses.last() {
            None => Pose16::IDENTITY,
            Some(previous) => {
                let end = connector_pose(previous, &pieces[sequence[i - 1]].connectors[1]);
                attach_pose16(&pieces[piece].connectors[0], &end)
            }
        };
        poses.push(pose);
    }
    poses
}

fn relay_track(piece: &RelayPiece, pose: &Pose16, offset: [f64; 2]) -> RelayBrick {
    let turn = pose.heading as f64 * step_radians();
    let (cos, sin) = (cos(turn), sin(turn));
    let ends: Vec<[f64; 2]> = piece
        .connectors
        .iter()
        .map(|connector| {
            let at = to_studs(&connector.position);
            [cos * at.x - sin * at.z, sin * at.x + cos * at.z]
        })
        .collect();
    let middle = |axis: usize| {
        let low = ends
            .iter()
            .map(|end| end[axis])
            .fold(f64::INFINITY, f64::min);
        let high = ends
            .iter()
            .map(|end| end[axis])
            .fold(f64::NEG_INFINITY, f64::max);
        (low + high) / 2.0
    };
    let origin = to_studs(&pose.position);
    RelayBrick {
        part: "track",
        centre: [
            origin.x + middle(0) + offset[0],
            origin.z + middle(1) + offset[1],
        ],
        size: RELAY_TRACK_STUDS,
        orientation: (pose.heading as f64 * RELAY_DEGREES_PER_STEP).to_string(),
        altitude: "0",
    }
}

fn relay_plate(centre: [f64; 2], orientation: &str, altitude: &'static str) -> RelayBrick {
    RelayBrick {
        part: "plate",
        centre,
        size: RELAY_PLATE_STUDS,
        orientation: orientation.to_string(),
        altitude,
    }
}

fn relay_connection(brick: usize, end: usize) -> u64 {
    RELAY_FIRST_CONNECTION_ID + 2 * brick as u64 + end as u64
}

fn relay_map(bricks: &[RelayBrick], links: &[(RelayEnd, RelayEnd)]) -> Vec<u8> {
    let linked = |end: RelayEnd| {
        links.iter().find_map(|&(a, b)| {
            if a == end {
                Some(relay_connection(b.0, b.1))
            } else if b == end {
                Some(relay_connection(a.0, a.1))
            } else {
                None
            }
        })
    };
    let xml: String = bricks
        .iter()
        .enumerate()
        .map(|(i, brick)| {
            let ends = links
                .iter()
                .flat_map(|&(a, b)| [a, b])
                .filter(|&(owner, _)| owner == i)
                .map(|(_, end)| end + 1)
                .max()
                .unwrap_or(0);
            let connections: String = (0..ends)
                .map(|end| {
                    let to = linked((i, end)).map(|id| id.to_string()).unwrap_or_default();
                    format!(
                        "<Connexion id=\"{}\"><LinkedTo>{to}</LinkedTo></Connexion>",
                        relay_connection(i, end)
                    )
                })
                .collect();
            format!(
                "<Brick id=\"{}\"><DisplayArea><X>{:.4}</X><Y>{:.4}</Y><Width>{}</Width><Height>{}</Height></DisplayArea>\
                 <MyGroup /><PartNumber>{}</PartNumber><Orientation>{}</Orientation>\
                 <ActiveConnectionPointIndex>0</ActiveConnectionPointIndex><Altitude>{}</Altitude>\
                 <Connexions count=\"{ends}\">{connections}</Connexions></Brick>",
                i + 1,
                brick.centre[0] - brick.size[0] / 2.0,
                brick.centre[1] - brick.size[1] / 2.0,
                brick.size[0],
                brick.size[1],
                brick.part,
                brick.orientation,
                brick.altitude,
            )
        })
        .collect();
    format!(
        "<?xml version=\"1.0\"?><Map><Version>9</Version><Author>a</Author><LUG>l</LUG><Event>e</Event>\
         <Date><Day>1</Day><Month>2</Month><Year>2003</Year></Date><Comment>c</Comment><Layers>\
         <Layer type=\"brick\" id=\"{RELAY_LAYER_ID}\"><Name>b</Name><Visible>true</Visible><Transparency>100</Transparency>\
         <HullProperties isVisible=\"false\"><hullColor>{BLUEBRICK_BLACK}</hullColor><hullThickness>1</hullThickness></HullProperties>\
         <DisplayBrickElevation>false</DisplayBrickElevation><Bricks>{xml}</Bricks><Groups /></Layer></Layers></Map>"
    )
    .into_bytes()
}

fn relay_track_target(brick: usize, piece: usize) -> Value {
    json!({ "kind": "track", "layer": 0, "brick": brick, "piece": piece })
}

fn relay_part_target(brick: usize) -> Value {
    json!({ "kind": "part", "layer": 0, "brick": brick, "part": 0 })
}

fn relay_issue_kinds(reply: &Reply) -> BTreeSet<String> {
    reply.header["relay"]["issues"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|issue| issue["kind"].as_str().map(str::to_string))
        .collect()
}

fn relay_bluebrick(corpus: &mut Corpus, inputs: &Inputs) {
    let catalog = json_file("docs/verified-facts/track-catalog.json");
    let pieces: Vec<RelayPiece> = RELAY_TRACK
        .iter()
        .map(|id| relay_piece(&catalog, id))
        .collect();
    let records: Vec<Value> = pieces.iter().map(|piece| piece.record.clone()).collect();
    let straight = &pieces[RELAY_STRAIGHT];
    let mut compiler = inputs.compiler();

    let joined = relay_laid(&pieces, &[RELAY_STRAIGHT, RELAY_STRAIGHT]);
    let across = connector_pose(&Pose16::IDENTITY, &straight.connectors[1]);
    let across = Pose16::new(across.position, ORDER / 4);
    let stacked = |orientation: &str| RelayBrick {
        orientation: orientation.to_string(),
        ..relay_track(straight, &Pose16::IDENTITY, [40.3456, 7.891])
    };
    let bricks = [
        relay_track(straight, &joined[0], [5.5, 5.5]),
        relay_track(straight, &joined[1], [5.5, 5.5]),
        stacked("0"),
        stacked("7.3"),
        relay_track(straight, &Pose16::IDENTITY, [0.0, 60.0]),
        relay_track(straight, &across, [0.3, 60.2]),
        relay_plate([26.3, 11.4], "90", "0"),
        relay_plate([40.0, 40.0], "45", "0"),
        relay_plate([-16.0, 16.0], "-180", "24"),
    ];
    let links = [((0, 1), (1, 0)), ((2, 1), (3, 0)), ((4, 1), (5, 0))];
    let targets: Vec<Value> = (0..6)
        .map(|brick| relay_track_target(brick, RELAY_STRAIGHT))
        .chain((6..9).map(relay_part_target))
        .collect();
    let query =
        json!({ "targets": targets, "pieces": records, "parts": [{ "plan": RELAY_PLATE_PLAN }] });
    let relayed = compiler.call(
        &json!({ "op": "relayBlueBrick", "query": query }),
        &[(wire::segment::BBM, relay_map(&bricks, &links))],
        None,
    );
    assert_eq!(relayed.status(), "relayed", "{}", relayed.header);
    assert_eq!(
        relay_issue_kinds(&relayed),
        ["altitude", "ambiguous", "notQuarterTurn", "unpaired"]
            .map(str::to_string)
            .into(),
        "{}",
        relayed.header
    );
    assert!(relayed.header["relay"]["components"]
        .as_array()
        .is_some_and(|components| components
            .iter()
            .any(|component| component["pieces"].as_array().is_some_and(|p| p.len() == 2))));
    assert!(relayed.header["relay"]["parts"]
        .as_array()
        .is_some_and(|parts| parts.len() == 2));
    corpus.record("relay-bluebrick", &compiler, &relayed);

    let open_loop = [
        [RELAY_CURVE; 8].as_slice(),
        &[RELAY_STRAIGHT; 2],
        &[RELAY_CURVE; 8],
        &[RELAY_STRAIGHT],
    ]
    .concat();
    let poses = relay_laid(&pieces, &open_loop);
    let bricks: Vec<RelayBrick> = poses
        .iter()
        .zip(&open_loop)
        .map(|(pose, &piece)| relay_track(&pieces[piece], pose, [5.5, 5.5]))
        .collect();
    let mut links: Vec<(RelayEnd, RelayEnd)> =
        (1..open_loop.len()).map(|i| ((i - 1, 1), (i, 0))).collect();
    links.push(((open_loop.len() - 1, 1), (0, 0)));
    let targets: Vec<Value> = open_loop
        .iter()
        .enumerate()
        .map(|(brick, &piece)| relay_track_target(brick, piece))
        .collect();
    let query = json!({ "targets": targets, "pieces": records, "parts": [] });
    let not_closing = compiler.call(
        &json!({ "op": "relayBlueBrick", "query": query }),
        &[(wire::segment::BBM, relay_map(&bricks, &links))],
        None,
    );
    assert_eq!(not_closing.status(), "relayed", "{}", not_closing.header);
    assert_eq!(
        relay_issue_kinds(&not_closing),
        ["notClosing".to_string()].into(),
        "{}",
        not_closing.header
    );
    corpus.record("relay-bluebrick-not-closing", &compiler, &not_closing);

    let refused = compiler.call(
        &json!({ "op": "relayBlueBrick", "query": { "targets": [], "pieces": [], "parts": [] } }),
        &[(wire::segment::BBM, b"<NotABlueBrickMap/>".to_vec())],
        None,
    );
    assert_eq!(refused.status(), "rejected", "{}", refused.header);
    corpus.record("relay-bluebrick-rejected", &compiler, &refused);

    let shed = "0 FILE shed.ldr\n1 16 0.5 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
    let frame = |parts: u32, shift: [f64; 3]| json!({ "parts": parts, "shift": shift });
    let layout = compiler.call(
        &json!({
            "op": "layoutFrames",
            "pieces": [
                {
                    "name": "base.ldr",
                    "text": "0 FILE base.ldr\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat\n",
                    "moved": [0.0, 0.0, 0.0],
                    "plain": frame(3, [0.0, 8.0, 0.0]),
                    "plainOffLattice": false,
                    "framed": null,
                },
                {
                    "name": "shed.ldr",
                    "text": shed,
                    "moved": [40.0, 24.0, 0.0],
                    "plain": frame(1, [39.5, 32.0, 0.0]),
                    "plainOffLattice": false,
                    "framed": { "frame": frame(1, [40.0, 32.0, 0.0]), "offset": [0.0, 0.0, 0.0] },
                },
                {
                    "name": "post.ldr",
                    "text": shed,
                    "moved": [0.0, 0.0, 0.0],
                    "plain": null,
                    "plainOffLattice": true,
                    "framed": null,
                },
                {
                    "name": "lamp.ldr",
                    "text": "0 FILE brr-frame-1a-4_0_0.ldr\n0 lamp.ldr, 0.25 0 0 LDU from its own origin\n0 Name: brr-frame-1a-4_0_0.ldr\n0 !BRR FRAME ORIGIN\n1 16 0.25 0 0 1 0 0 0 1 0 0 0 1 lamp.ldr\n0 FILE lamp.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
                    "moved": [0.0, 0.0, 0.0],
                    "plain": frame(1, [0.0, 8.0, 0.0]),
                    "plainOffLattice": false,
                    "framed": null,
                },
                {
                    "name": "sign.ldr",
                    "text": "0 FILE sign.ldr\n",
                    "moved": [0.0, 0.0, 0.0],
                    "plain": null,
                    "plainOffLattice": false,
                    "framed": null,
                },
            ],
        }),
        &[],
        None,
    );
    assert_eq!(layout.status(), "framed", "{}", layout.header);
    corpus.record("layout-frames", &compiler, &layout);
}

const INLINE_MODEL: &str = "0 FILE corpus-inline.mpd
0 Compiler wire corpus inline parts
0 Name: corpus-inline.mpd
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat
1 4 20 0 0 1 0 0 0 1 0 0 0 1 corpus-ghost.dat
0 FILE 3024.dat
0 Plate 1 x 1, drawn inline
0 Name: 3024.dat
3 16 -10 0 -10 10 0 -10 10 0 10
0 FILE corpus-ghost.dat
0 A part drawn inline that the library does not have
0 Name: corpus-ghost.dat
3 16 -10 0 -10 10 0 -10 10 0 10
0 FILE corpus-unofficial.dat
0 An inline copy of a part the library holds only unofficially
0 Name: corpus-unofficial.dat
3 16 0 0 0 20 0 0 0 0 20
0 FILE corpus-malformed.dat
0 An inline copy of a part the library holds malformed
0 Name: corpus-malformed.dat
3 16 0 0 0 20 0 0 0 0 20
";

fn compile(corpus: &mut Corpus, inputs: &Inputs) -> BTreeMap<String, Vec<u8>> {
    let request = json!({
        "op": "compile",
        "lod": "standard",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "connectors": inputs.connectors(&["3001.dat"]),
        "parts": [
            "3001.dat",
            "corpus-wide.dat",
            "corpus-missing.dat",
            "corpus-unofficial.dat",
            "corpus-malformed.dat",
            "corpus-square.dat",
            "corpus-loop.dat",
        ],
        "inlineChecks": [
            { "inline": "3024.dat", "official": "3024.dat" },
            { "inline": "corpus-ghost.dat", "official": "corpus-ghost.dat" },
            { "inline": "corpus-unofficial.dat", "official": "corpus-unofficial.dat" },
            { "inline": "corpus-malformed.dat", "official": "corpus-malformed.dat" },
        ],
        "records": true,
        "glyphs": { "colors": corpus_colors() },
    });
    let segments = [(wire::segment::SOURCE, INLINE_MODEL.as_bytes().to_vec())];
    let mut compiler = inputs.compiler();
    let needing = compiler.call(&request, &segments, None);
    assert_eq!(
        needing.header["parts"][0]["status"], "need",
        "{}",
        needing.header
    );
    corpus.record("compile-need", &compiler, &needing);
    compiler.supply(&needing);
    let supplied = compiler.call(&request, &segments, None);
    corpus.record("compile-need-supplied", &compiler, &supplied);
    let compiled = compiler.served(&request, &segments, None);
    assert_eq!(compiled.status(), "compiled", "{}", compiled.header);
    corpus.record("compile", &compiler, &compiled);
    compiled.header["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|outcome| outcome["record"].is_array())
        .map(|outcome| {
            (
                outcome["reference"]
                    .as_str()
                    .expect("a reference")
                    .to_string(),
                compiled.range(&outcome["record"]).to_vec(),
            )
        })
        .collect()
}

fn records(shelved: &BTreeMap<String, Vec<u8>>) -> Records<'_> {
    Records {
        key: RECORDS_KEY,
        files: shelved
            .iter()
            .map(|(reference, bytes)| (reference.as_str(), bytes.as_slice()))
            .collect(),
        references: shelved.keys().map(String::as_str).collect(),
    }
}

fn bake_request(inputs: &Inputs, vehicles: bool) -> Value {
    json!({
        "op": "bake",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "colors": corpus_colors(),
        "tableDepthLdu": inputs.table_depth,
        "vehicles": if vehicles { inputs.vehicles() } else { Value::Null },
    })
}

const BAKE_MODEL: &str = "0 Compiler wire corpus bake
0 Name: corpus-bake.ldr
0 Author: Brick Railroad
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat
1 1 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat
1 14 10 -56 -10 1 0 0 0 1 0 0 0 1 3024.dat
";

fn bake(corpus: &mut Corpus, inputs: &Inputs, shelved: &BTreeMap<String, Vec<u8>>) {
    let faces = ModelFaces::of(inputs, BAKE_MODEL);
    let segments = with_faces(BAKE_MODEL, &faces);
    let offered = records(shelved);

    let needs = json!({
        "op": "bakeNeeds",
        "studPrimitives": stud_primitives(),
        "vehicles": inputs.vehicles(),
    });
    let mut compiler = inputs.compiler();
    let needing = compiler.call(&needs, &segments, Some(&offered));
    assert_eq!(needing.status(), "need", "{}", needing.header);
    corpus.record("bake-needs-need", &compiler, &needing);
    let complete = compiler.served(&needs, &segments, Some(&offered));
    assert_eq!(complete.status(), "complete", "{}", complete.header);
    corpus.record("bake-needs-complete", &compiler, &complete);

    let wagon = A_WAGON_ON_ONE_BOGIE;
    let wagon_parts: BTreeSet<&str> = wagon
        .lines()
        .filter(|line| line.starts_with("1 "))
        .filter_map(|line| line.split_whitespace().last())
        .collect();
    let compiled = inputs.compiler().served(
        &json!({
            "op": "compile",
            "lod": "standard",
            "studPrimitives": stud_primitives(),
            "unofficialAllowlist": [],
            "connectors": inputs.connectors(&[]),
            "parts": wagon_parts,
            "inlineChecks": [],
            "records": true,
        }),
        &[(wire::segment::SOURCE, Vec::new())],
        None,
    );
    let wagon_records: BTreeMap<String, Vec<u8>> = compiled.header["parts"]
        .as_array()
        .expect("compiled wagon parts")
        .iter()
        .map(|outcome| {
            (
                outcome["reference"]
                    .as_str()
                    .expect("a reference")
                    .to_string(),
                compiled.range(&outcome["record"]).to_vec(),
            )
        })
        .collect();
    let wagon_offered = records(&wagon_records);
    let wagon_segments = with_faces(wagon, &ModelFaces::of(inputs, wagon));
    let mut wagon_compiler = inputs.compiler();
    let mut wagon_needs = wagon_compiler.call(&needs, &wagon_segments, Some(&wagon_offered));
    for _ in 0..super::harness::MAX_ROUNDS {
        if wagon_needs.header.get("optional").is_some() || !wagon_compiler.supply(&wagon_needs) {
            break;
        }
        wagon_needs = wagon_compiler.call(&needs, &wagon_segments, Some(&wagon_offered));
    }
    assert!(
        wagon_needs.header.get("optional").is_some(),
        "{}",
        wagon_needs.header
    );
    corpus.record("bake-needs-optional", &wagon_compiler, &wagon_needs);

    let mut baking = bake_request(inputs, false);
    baking["keepParts"] = json!(true);
    baking["omrAuthoringIdentification"] = json!(true);
    baking["authoredPoseParts"] = json!(["74746"]);
    baking["glyph"] = json!(true);
    baking["freeConnectors"] = json!([{
        "part": 0,
        "male": true,
        "origin": [0.0, 0.0, 0.0],
        "axis": [0.0, 0.9659258262890683, 0.25881904510252074],
        "caps": 1,
        "slide": false,
        "group": "peg",
        "sections": [{ "code": 0, "size": 2.0, "length": 6.0 }],
    }]);
    let mut compiler = inputs.compiler();
    let needing = compiler.call(&baking, &segments, Some(&offered));
    assert_eq!(needing.status(), "need", "{}", needing.header);
    corpus.record("bake-need", &compiler, &needing);
    let baked = compiler.served(&baking, &segments, Some(&offered));
    assert_eq!(baked.status(), "baked", "{}", baked.header);
    corpus.record("bake", &compiler, &baked);

    let framed_model = format!(
        "0 FILE brr-frame-2b-8_0_0.ldr\n0 corpus.ldr, 0.5 0 0 LDU from its own origin\n0 Name: brr-frame-2b-8_0_0.ldr\n0 !BRR FRAME ORIGIN\n1 16 0.5 0 0 1 0 0 0 1 0 0 0 1 corpus.ldr\n0 FILE corpus.ldr\n{BAKE_MODEL}"
    );
    let framed_faces = ModelFaces::of(inputs, &framed_model);
    let framed = inputs.compiler().served(
        &bake_request(inputs, false),
        &with_faces(&framed_model, &framed_faces),
        Some(&offered),
    );
    assert_eq!(framed.status(), "baked", "{}", framed.header);
    corpus.record("bake-origin-frame", &compiler, &framed);

    let mut visibility = bake_request(inputs, false);
    visibility["shard"] = json!({ "from": 0, "to": 1, "of": 2, "visibilityOnly": true });
    let shard = compiler.served(&visibility, &model_segments(BAKE_MODEL), None);
    assert_eq!(shard.status(), "baked", "{}", shard.header);
    corpus.record("bake-visibility-shard", &compiler, &shard);

    let mut seated = bake_request(inputs, false);
    seated["shard"] = json!({ "from": 0, "to": 1, "of": 2, "visibilityOnly": true });
    seated["seatOffset"] = json!([-0.25, 0.0]);
    let seated_shard = compiler.served(&seated, &model_segments(A_PLATE_A_QUARTER_LDU_OFF), None);
    assert_eq!(seated_shard.status(), "baked", "{}", seated_shard.header);
    corpus.record("bake-visibility-shard-seated", &compiler, &seated_shard);

    let mut split = ModelFaces::of(inputs, BAKE_MODEL);
    split.instance_parts[1] = split.instance_parts[2];
    let refused = compiler.served(
        &bake_request(inputs, false),
        &with_faces(BAKE_MODEL, &split),
        None,
    );
    assert_eq!(refused.status(), "failed", "{}", refused.header);
    corpus.record("bake-failed", &compiler, &refused);
}

const JUMPER_ROW_BESIDE_A_LOCKING_HINGE: &str =
    "0 Custom row of jumpers beside a locking hinge plate whose anti-studs share their frame
1 4 -70 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 50 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 90 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 7 10 0 -60 1 0 0 0 1 0 0 0 1 44568.dat
";

const PLATES_HALF_A_STUD_APART: &str = "0 Custom pair of 1 x 1 plates half a stud apart
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat
1 4 30 0 0 1 0 0 0 1 0 0 0 1 3024.dat
";

const A_PLATE_A_QUARTER_LDU_OFF: &str = "0 Custom 1 x 1 plate a quarter LDU off whole LDU
1 4 0.25 0 0 1 0 0 0 1 0 0 0 1 3024.dat
";

const A_PART_TOO_WIDE_FOR_A_GLYPH: &str = "0 Custom part wider than a plan glyph holds
1 4 0 0 0 1 0 0 0 1 0 0 0 1 corpus-wide.dat
";

const A_WAGON_ON_ONE_BOGIE: &str = "0 Custom wagon on one bogie and a pair of fixed wheels
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -200 -71 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -80 -71 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
";

const MY_WALL_ON_OPEN_STUDS: &str =
    "0 Custom 1 x 6 x 5 wall turned half round, capped with a 1 x 6 plate, standing on its open studs' anti-studs
1 4 0 0 0 -1 0 0 0 1 0 0 0 -1 3754.dat
1 15 0 -8 0 -1 0 0 0 1 0 0 0 -1 3666.dat
";

fn bake_outcome(corpus: &mut Corpus, inputs: &Inputs, name: &str, model: &str, vehicles: bool) {
    let mut request = bake_request(inputs, vehicles);
    request["glyph"] = json!(true);
    let mut compiler = inputs.compiler();
    let baked = compiler.served(
        &request,
        &with_faces(model, &ModelFaces::of(inputs, model)),
        None,
    );
    assert_eq!(baked.status(), "baked", "{}", baked.header);
    corpus.record(name, &compiler, &baked);
}

fn bake_outcomes(corpus: &mut Corpus, inputs: &Inputs) {
    bake_outcome(corpus, inputs, "bake-vehicles", MY_WAGONS, true);
    bake_outcome(
        corpus,
        inputs,
        "bake-vehicle-issue",
        A_WAGON_ON_ONE_BOGIE,
        true,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-saved-vehicles",
        "0 Custom wagon with offset wheelsets and a spare wheelset
1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat
1 0 140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -140 -63 0 1 0 0 0 1 0 0 0 1 4092a.dat
1 0 -200 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 -80 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
1 0 2000 -55 0 0 0 1 0 1 0 -1 0 0 2878c01.dat
",
        true,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-seat-refused",
        JUMPER_ROW_BESIDE_A_LOCKING_HINGE,
        false,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-lattice-issue",
        PLATES_HALF_A_STUD_APART,
        false,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-seated",
        A_PLATE_A_QUARTER_LDU_OFF,
        false,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-unenclosed",
        MY_WALL_ON_OPEN_STUDS,
        false,
    );
    bake_outcome(
        corpus,
        inputs,
        "bake-glyph-issue",
        A_PART_TOO_WIDE_FOR_A_GLYPH,
        false,
    );
}

fn corpus_wheelset_surfaces(inputs: &Inputs) -> Value {
    let mut compiler = inputs.compiler();
    let compiled = compiler.served(
        &json!({
            "op": "compile",
            "lod": "standard",
            "studPrimitives": stud_primitives(),
            "unofficialAllowlist": [],
            "connectors": inputs.connectors(&[]),
            "parts": ["corpus-wheelset.dat"],
            "inlineChecks": [],
        }),
        &[(wire::segment::SOURCE, Vec::new())],
        None,
    );
    let outcome = &compiled.header["parts"][0];
    assert_eq!(outcome["status"], "compiled", "{}", compiled.header);
    glb_extras(compiled.range(&outcome["glb"]))["rolling"]["surfaces"].clone()
}

fn wheelset_rides(corpus: &mut Corpus, inputs: &Inputs) {
    let surfaces = corpus_wheelset_surfaces(inputs);
    let heads: Vec<Value> = inputs
        .rails
        .iter()
        .take(1)
        .map(|rail| {
            json!({ "bands": [{
                "inner": rational(rail["inner"].as_str().expect("a decimal")),
                "outer": rational(rail["outer"].as_str().expect("a decimal")),
            }] })
        })
        .collect();
    let mut compiler = inputs.compiler();
    let rides = compiler.call(
        &json!({ "op": "wheelsetRides", "surfaces": surfaces, "heads": heads }),
        &[],
        None,
    );
    assert_eq!(rides.status(), "rides", "{}", rides.header);
    corpus.record("wheelset-rides", &compiler, &rides);
    let mut rounded = surfaces.clone();
    let tread = rounded
        .as_array()
        .expect("the corpus wheelset has surfaces")
        .iter()
        .filter_map(|surface| surface["radii"][0].as_i64())
        .max()
        .expect("the corpus wheelset has a flange");
    for surface in rounded.as_array_mut().expect("surfaces") {
        let radius = surface["radii"][0].as_i64().expect("a grid radius");
        if radius < tread && radius > tread / 2 {
            let square = json!({ "root": { "numerator": (radius * radius + 1).to_string(), "denominator": "1" } });
            surface["radii"] = json!([square.clone(), square]);
        }
    }
    let mut compiler = inputs.compiler();
    let rides = compiler.call(
        &json!({ "op": "wheelsetRides", "surfaces": rounded, "heads": heads }),
        &[],
        None,
    );
    assert_eq!(rides.status(), "rides", "{}", rides.header);
    corpus.record("wheelset-rides-rounded", &compiler, &rides);
}

fn track_geometry(corpus: &mut Corpus, inputs: &Inputs) {
    let request = json!({
        "op": "trackGeometry",
        "query": { "op": "ends", "parts": ["53401"] },
    });
    let mut compiler = inputs.compiler();
    let needing = compiler.call(&request, &[], None);
    assert_eq!(needing.status(), "need", "{}", needing.header);
    corpus.record("track-geometry-need", &compiler, &needing);
    let geometry = compiler.served(&request, &[], None);
    assert_eq!(geometry.status(), "geometry", "{}", geometry.header);
    corpus.record("track-geometry", &compiler, &geometry);
}

const RECORDED_MODEL_NAME: &str = "corpus-recorded.mpd";

const RECORDED_MODEL: &str = "0 FILE corpus-recorded.mpd
0 Compiler wire corpus recorded identification
0 Name: corpus-recorded.mpd
0 Author: Brick Railroad
1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 corpus-recorded-sub.ldr
1 4 3.13 -24 0.185 1 0 0 0 1 0 0 0 1 3001.dat
0 FILE corpus-recorded-sub.ldr
0 Corpus recorded submodel
1 1 10.02 -24.03 4.1 1 0 0 0 1 0 0 0 1 3001.dat
";

const RECORDED_ROW_COLUMNS: [&str; 5] = ["line", "lineKind", "axis", "printed", "identified"];

const THE_SUBMODEL_BRICK_ALONE: [u8; 2] = [1, 0];

fn recorded_identification(authored: &Value) -> Value {
    let rows = &authored["rows"];
    let mut recorded = serde_json::Map::new();
    recorded.insert("model".to_string(), json!(RECORDED_MODEL_NAME));
    for column in RECORDED_ROW_COLUMNS {
        recorded.insert(column.to_string(), rows[column].clone());
    }
    recorded.insert("carried".to_string(), authored["carried"].clone());
    recorded.insert("undrawnSections".to_string(), json!([]));
    Value::Object(recorded)
}

fn recorded_pieces(corpus: &mut Corpus, inputs: &Inputs) {
    let source = RECORDED_MODEL.as_bytes().to_vec();
    let mut compiler = inputs.compiler();
    let authored = compiler.call(
        &json!({
            "op": "readModel",
            "omrAuthoringIdentification": true,
            "keptAuthored": {
                "line": [0],
                "lineKind": ["instance"],
                "axis": [2],
                "carried": { "part": [1], "via": [1], "onto": [0] },
            },
        }),
        &[(wire::segment::SOURCE, source.clone())],
        None,
    );
    assert_eq!(authored.status(), "read", "{}", authored.header);
    corpus.record("read-model-authored", &compiler, &authored);
    let recorded = recorded_identification(&authored.header["authoredIdentification"]);
    let identified = recorded["identified"].as_array();
    assert!(
        identified.is_some_and(|identified| identified.iter().any(Value::is_object)),
        "the authoring walk identifies a line of {RECORDED_MODEL_NAME}: {}",
        authored.header
    );
    assert!(
        identified.is_some_and(|identified| identified.iter().any(Value::is_null)),
        "the authoring walk keeps a coordinate of {RECORDED_MODEL_NAME} as authored: {}",
        authored.header
    );
    assert!(
        recorded["carried"]["part"]
            .as_array()
            .is_some_and(|parts| !parts.is_empty()),
        "the authoring walk carries a part of {RECORDED_MODEL_NAME}: {}",
        authored.header
    );

    let read = compiler.call(
        &json!({ "op": "readModel", "recordedIdentification": recorded }),
        &[(wire::segment::SOURCE, source)],
        None,
    );
    assert_eq!(read.status(), "read", "{}", read.header);
    corpus.record("read-model-recorded", &compiler, &read);

    let faces = ModelFaces::of(inputs, RECORDED_MODEL);
    let mut segments = with_faces(RECORDED_MODEL, &faces);
    segments.push((wire::segment::PIECE, THE_SUBMODEL_BRICK_ALONE.to_vec()));
    let mut baking = bake_request(inputs, false);
    baking["recordedIdentification"] = recorded;
    let mut compiler = inputs.compiler();
    let baked = compiler.served(&baking, &segments, None);
    assert_eq!(baked.status(), "baked", "{}", baked.header);
    corpus.record("bake-piece-recorded", &compiler, &baked);
}

const RECORDED_UNDRAWN_NAME: &str = "corpus-recorded-undrawn.mpd";

const RECORDED_UNDRAWN_SECTION: &str = "corpus-recorded-hose.ldr";

const RECORDED_UNDRAWN_BRICKS: &str = "1 4 3.13 -24 0.185 1 0 0 0 1 0 0 0 1 3001.dat
1 1 3.14 -48 0.185 1 0 0 0 1 0 0 0 1 3001.dat
";

const THE_HOSE_UNDRAWN: [u8; 3] = [0, 1, 1];

const TRANSFORM_FLOATS: usize = 12;

const FLOAT_BYTES: usize = 8;

fn recorded_undrawn_model() -> String {
    format!(
        "0 FILE {RECORDED_UNDRAWN_NAME}
0 Compiler wire corpus recorded identification past an undrawn section
0 Name: {RECORDED_UNDRAWN_NAME}
0 Author: Brick Railroad
1 16 10.02 0 -7.05 1 0 0 0 1 0 0 0 1 {RECORDED_UNDRAWN_SECTION}
{RECORDED_UNDRAWN_BRICKS}0 FILE {RECORDED_UNDRAWN_SECTION}
0 Corpus recorded hose
4 16 0 0 0 10 0 0 10 0 10 0 0 10
"
    )
}

fn instance_transforms(reply: &Reply) -> Vec<[f64; TRANSFORM_FLOATS]> {
    let floats: Vec<f64> = reply
        .range(&reply.header["blobs"][wire::blob::INSTANCE_TRANSFORM])
        .as_chunks::<FLOAT_BYTES>()
        .0
        .iter()
        .map(|bytes| f64::from_le_bytes(*bytes))
        .collect();
    floats.as_chunks::<TRANSFORM_FLOATS>().0.to_vec()
}

fn the_second_brick_carried_onto_the_first() -> Carry {
    Carry {
        parts: vec![2],
        via: 2,
        onto: 1,
    }
}

fn published_through_the_drawn_index(model: &str, carry: Carry, undrawn: &str) -> Value {
    let baked = bake_model_with(
        model,
        BakeOptions {
            omr_authoring_identification: true,
            carried: vec![carry],
            ..BakeOptions::default()
        },
    )
    .expect("the authoring walk bakes");
    let undrawn_sections = UndrawnSections::new([undrawn]);
    let mut drawn = 0;
    let drawn_index: Vec<Option<usize>> = baked
        .instances
        .iter()
        .map(|instance| {
            undrawn_sections.draws(instance.inline.as_deref()).then(|| {
                drawn += 1;
                drawn - 1
            })
        })
        .collect();
    let columns = baked
        .authored_identification
        .as_ref()
        .expect("the authoring walk records provenance")
        .columns(|line| drawn_index[line]);
    let identified: Vec<Value> = columns
        .identified
        .iter()
        .map(|value| {
            value.as_ref().map_or(
                Value::Null,
                |value| json!({ "numerator": value.numerator, "denominator": value.denominator }),
            )
        })
        .collect();
    json!({
        "model": RECORDED_UNDRAWN_NAME,
        "line": columns.line,
        "lineKind": columns.line_kind,
        "axis": columns.axis,
        "printed": columns.printed,
        "identified": identified,
        "carried": {
            "part": columns.carried_part,
            "via": columns.carried_via,
            "onto": columns.carried_onto,
        },
        "undrawnSections": [undrawn],
    })
}

fn recorded_past_undrawn(corpus: &mut Corpus, inputs: &Inputs) {
    let model = recorded_undrawn_model();
    let carry = the_second_brick_carried_onto_the_first();
    let source = model.as_bytes().to_vec();
    let mut compiler = inputs.compiler();
    let authored = compiler.call(
        &json!({
            "op": "readModel",
            "omrAuthoringIdentification": true,
            "keptAuthored": {
                "line": [],
                "lineKind": [],
                "axis": [],
                "carried": {
                    "part": carry.parts,
                    "via": [carry.via],
                    "onto": [carry.onto],
                },
            },
        }),
        &[(wire::segment::SOURCE, source.clone())],
        None,
    );
    assert_eq!(authored.status(), "read", "{}", authored.header);
    let recorded =
        published_through_the_drawn_index(&model, carry.clone(), RECORDED_UNDRAWN_SECTION);
    assert!(
        recorded["undrawnSections"]
            .as_array()
            .is_some_and(|sections| !sections.is_empty()),
        "the record names {RECORDED_UNDRAWN_SECTION} as undrawn: {recorded}"
    );
    assert!(
        recorded["carried"]["part"]
            .as_array()
            .is_some_and(|parts| !parts.is_empty()),
        "the record carries a part past {RECORDED_UNDRAWN_SECTION}: {recorded}"
    );
    let walk_lines = &authored.header["authoredIdentification"]["rows"]["line"];
    assert!(
        recorded["lineKind"]
            .as_array()
            .is_some_and(|kinds| kinds.iter().any(|kind| kind == "instance"))
            && recorded["line"] != *walk_lines,
        "the record numbers instance rows past {RECORDED_UNDRAWN_SECTION} among the drawn instances: {recorded}"
    );

    let read = compiler.call(
        &json!({ "op": "readModel", "recordedIdentification": recorded }),
        &[(wire::segment::SOURCE, source)],
        None,
    );
    assert_eq!(read.status(), "read", "{}", read.header);
    let identified = instance_transforms(&authored);
    let replayed = instance_transforms(&read);
    for (instance, &is_drawn) in THE_HOSE_UNDRAWN.iter().enumerate() {
        if is_drawn != 0 {
            assert_eq!(
                replayed[instance], identified[instance],
                "{RECORDED_UNDRAWN_NAME}'s drawn instance {instance} replays to where the authoring walk identified it"
            );
        }
    }
    for &part in &carry.parts {
        assert_eq!(
            replayed[part], identified[part],
            "{RECORDED_UNDRAWN_NAME}'s carried instance {part}, past {RECORDED_UNDRAWN_SECTION}, replays to where the authoring walk carried it"
        );
    }
    corpus.record("read-model-recorded-undrawn", &compiler, &read);

    let faces = ModelFaces::of(inputs, RECORDED_UNDRAWN_BRICKS);
    let mut segments = vec![
        (wire::segment::SOURCE, model.as_bytes().to_vec()),
        (wire::segment::DRAWN, THE_HOSE_UNDRAWN.to_vec()),
    ];
    segments.extend(faces.segments());
    let mut baking = bake_request(inputs, false);
    baking["recordedIdentification"] = recorded;
    let mut compiler = inputs.compiler();
    let baked = compiler.served(&baking, &segments, None);
    assert_eq!(baked.status(), "baked", "{}", baked.header);
    corpus.record("bake-recorded-undrawn", &compiler, &baked);
}

const OFFICIAL_STRAIGHT: &str = "parts/53401.dat";
const OFFICIAL_9V_STRAIGHT: &str = "parts/74746.dat";
const LDRAW_PART: &str = "ldraw:";
const VENDOR_TRACK: &str = ".cache/third-party/fxbricks";
const VENDOR_CURVE: &str = "FxTrackR56";
const VENDOR_CURVE_FILES: &str = "r56";
const MY_SIDING: &str = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 53401.dat
1 16 320 0 0 1 0 0 0 1 0 0 0 1 53401.dat
";
const MY_TEE: &str = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat
1 16 320 0 0 1 0 0 0 1 0 0 0 1 my-straight.dat
1 16 160 0 160 0 0 1 0 1 0 -1 0 0 my-straight.dat
";
const MY_MISSING: &str = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-nowhere.dat\n";
const RECOLOURED_RAILS: [(&str, &str); 2] = [
    ("1 494 0 0 -50.5 ", "1 72 0 0 -50.5 "),
    ("1 494 0 0 50.5 ", "1 16 0 0 50.5 "),
];
const USERS_TRACK: [&str; 8] = [
    "my-straight",
    "my-9v-straight",
    "my-two-colour-straight",
    "my-siding",
    "my-tee",
    "my-missing",
    "my-loose-legacy-rail",
    VENDOR_CURVE,
];

fn shape_lines(source: &str) -> String {
    source
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && (!line.starts_with('0') || line.starts_with("0 BFC")))
        .map(|line| format!("{line}\n"))
        .collect()
}

fn with_rails_recoloured(lines: String) -> String {
    RECOLOURED_RAILS
        .iter()
        .fold(lines, |lines, (rail, recoloured)| {
            assert!(
                lines.contains(rail),
                "the official 9V straight places {rail}"
            );
            lines.replace(rail, recoloured)
        })
}

fn users_own_track(inputs: &Inputs) -> Files {
    let official = |path: &str| {
        inputs
            .library
            .source(path)
            .unwrap_or_else(|| panic!("the pinned library holds {path}"))
    };
    let mut files = Files::default()
        .with(
            "parts/my-straight.dat",
            &part(
                "my-straight.dat",
                "",
                &shape_lines(official(OFFICIAL_STRAIGHT)),
            ),
        )
        .with(
            "parts/my-9v-straight.dat",
            &part(
                "my-9v-straight.dat",
                "",
                &shape_lines(official(OFFICIAL_9V_STRAIGHT)),
            ),
        )
        .with(
            "parts/my-two-colour-straight.dat",
            &part(
                "my-two-colour-straight.dat",
                "",
                &with_rails_recoloured(shape_lines(official(OFFICIAL_9V_STRAIGHT))),
            ),
        )
        .with("parts/my-siding.dat", &part("my-siding.dat", "", MY_SIDING))
        .with("parts/my-tee.dat", &part("my-tee.dat", "", MY_TEE))
        .with(
            "parts/my-missing.dat",
            &part("my-missing.dat", "", MY_MISSING),
        )
        .with(
            "parts/my-loose-legacy-rail.dat",
            &part(
                "my-loose-legacy-rail.dat",
                "",
                &shape_lines(official("parts/3229b.dat")),
            ),
        );
    files.0.extend(
        Files::under(VENDOR_TRACK, "")
            .0
            .into_iter()
            .filter(|(path, _)| path.contains(VENDOR_CURVE_FILES)),
    );
    files
}

fn catalog_parts(inputs: &Inputs) -> Vec<&str> {
    let mut parts: Vec<&str> = Vec::new();
    for piece in inputs.track_catalog["pieces"]
        .as_array()
        .expect("the track catalog lists its pieces")
    {
        let library_part = piece["part"]
            .as_str()
            .and_then(|part| part.strip_prefix(LDRAW_PART));
        if let Some(part) = library_part.filter(|part| !parts.contains(part)) {
            parts.push(part);
        }
    }
    parts
}

fn negated(decimal: &str) -> String {
    decimal
        .strip_prefix('-')
        .map_or_else(|| format!("-{decimal}"), str::to_string)
}

fn import_rails(inputs: &Inputs) -> Vec<Value> {
    inputs
        .rails
        .iter()
        .map(|rail| {
            let [inner, outer] = ["inner", "outer"]
                .map(|side| rail[side].as_str().expect("a rail head side is a decimal"));
            json!({
                "part": rail["railPart"],
                "heads": [[negated(outer), negated(inner)], [inner, outer]],
            })
        })
        .collect()
}

fn import_pieces(corpus: &mut Corpus, inputs: &Inputs) {
    let request = json!({
        "op": "trackGeometry",
        "query": {
            "op": "import-pieces",
            "parts": USERS_TRACK,
            "catalogParts": catalog_parts(inputs),
            "contactColors": inputs.track_catalog["contactColors"],
            "rails": import_rails(inputs),
            "wheelsets": [{ "surfaces": corpus_wheelset_surfaces(inputs), "wheelset": 0 }],
            "interlock": inputs.track_catalog["interlock"],
        },
    });
    let mut compiler = users_own_track(inputs)
        .0
        .iter()
        .fold(inputs.compiler(), |compiler, (path, text)| {
            compiler.with_file(path, text)
        });
    let geometry = compiler.served(&request, &[], None);
    assert_eq!(geometry.status(), "geometry", "{}", geometry.header);
    corpus.record("track-geometry-import-pieces", &compiler, &geometry);
    let mut pairing = request.clone();
    pairing["query"]["parts"] = json!(["brr-model-track-1"]);
    pairing["query"]["catalogCarriers"] = json!(inputs.track_catalog["pieces"]
        .as_array()
        .expect("the track catalog lists its pieces")
        .iter()
        .filter_map(|piece| {
            let part = piece["part"].as_str()?.strip_prefix(LDRAW_PART)?;
            let mut carrier = json!({
                "part": part,
                "kind": piece["kind"],
                "radiusStuds": piece["size"]["radiusStuds"],
                "turnSteps": piece["size"]["turnSteps"],
                "straightStuds": piece["size"]["straightStuds"],
                "railColors": piece["connectors"]
                    .as_array()?
                    .iter()
                    .map(|connector| connector["railColor"].clone())
                    .collect::<Vec<_>>(),
            });
            if piece["railJoint"].as_bool() == Some(true) {
                carrier["railJoint"] = json!(true);
            }
            Some(carrier)
        })
        .collect::<Vec<_>>());
    let mut compiler = compiler.with_file(
        "parts/brr-model-track-1.dat",
        "0 Imported instances\n1 16 120 0 -40 0 0 1 0 1 0 -1 0 0 3230b.dat\n1 16 220 0 -40 0 0 1 0 1 0 -1 0 0 3229b.dat\n",
    );
    let geometry = compiler.served(&pairing, &[], None);
    assert_eq!(geometry.status(), "geometry", "{}", geometry.header);
    corpus.record(
        "track-geometry-import-pieces-loose-rails",
        &compiler,
        &geometry,
    );
}

fn pier_courses(corpus: &mut Corpus, inputs: &Inputs) {
    let brick = inputs
        .library
        .source("parts/3001.dat")
        .expect("the pinned library holds 3001.dat");
    let request = |parts: Value, known: Value| {
        json!({
            "op": "trackGeometry",
            "query": {
                "op": "pier-courses",
                "parts": parts,
                "known": known,
                "studPrimitives": stud_primitives(),
                "unofficialAllowlist": ["my-brick.dat"],
                "connectors": inputs.connectors(&["my-brick.dat"]),
            },
        })
    };
    let mut compiler = inputs.compiler().with_file(
        "parts/my-brick.dat",
        &part("my-brick.dat", "", &shape_lines(brick)),
    );
    compiler.hold_parts(&["parts/my-brick.dat", "parts/3001.dat", "parts/3068a.dat"]);
    let bundled = compiler.served(
        &request(
            json!([
                {"id": "ldraw:3001", "reference": "3001.dat"},
                {"id": "ldraw:3068a", "reference": "3068a.dat"},
            ]),
            json!({"courses": [], "caps": []}),
        ),
        &[],
        None,
    );
    assert_eq!(bundled.status(), "geometry", "{}", bundled.header);
    let measured = &bundled.header["result"];
    let request = request(
        json!([
            {"id": "custom:my-brick", "reference": "my-brick.dat"},
            {"id": "ldraw:missing-brick", "reference": "missing-brick.dat"},
            {
                "id": "ldraw:screened-pin",
                "reference": "screened-pin.dat",
                "screen": {
                    "unreadable": false,
                    "faces": [{
                        "gender": 0,
                        "origin": [0, 0, 0],
                        "direction": 0,
                        "caps": 0,
                        "slide": false,
                        "group": null,
                        "sections": [[0, 8.0, 20.0]],
                    }],
                },
            },
        ]),
        json!({"courses": measured["courses"], "caps": measured["caps"]}),
    );
    let geometry = compiler.served(&request, &[], None);
    assert_eq!(geometry.status(), "geometry", "{}", geometry.header);
    corpus.record("track-geometry-pier-courses", &compiler, &geometry);
}

fn generated() -> Corpus {
    let inputs = Inputs::load();
    let mut corpus = Corpus::default();
    read_model(&mut corpus, &inputs);
    read_studio(&mut corpus, &inputs);
    assemble_part_files(&mut corpus, &inputs);
    write_layout(&mut corpus, &inputs);
    read_bluebrick(&mut corpus, &inputs);
    relay_bluebrick(&mut corpus, &inputs);
    let shelved = compile(&mut corpus, &inputs);
    bake(&mut corpus, &inputs, &shelved);
    bake_outcomes(&mut corpus, &inputs);
    recorded_pieces(&mut corpus, &inputs);
    recorded_past_undrawn(&mut corpus, &inputs);
    wheelset_rides(&mut corpus, &inputs);
    track_geometry(&mut corpus, &inputs);
    import_pieces(&mut corpus, &inputs);
    pier_courses(&mut corpus, &inputs);
    corpus
}

fn committed() -> BTreeMap<String, String> {
    let dir = repository_file(CORPUS);
    let Ok(entries) = fs::read_dir(&dir) else {
        return BTreeMap::new();
    };
    entries
        .map(|entry| entry.expect("a readable entry").path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
                && path.file_name().is_some_and(|name| name != HOST_PIN)
        })
        .map(|path| {
            let name = path
                .file_name()
                .expect("a file name")
                .to_string_lossy()
                .into_owned();
            (name, fs::read_to_string(&path).expect("a readable golden"))
        })
        .collect()
}

fn reshaped_under_one_protocol(committed: &BTreeMap<String, String>, corpus: &Corpus) -> String {
    let Some(pin) = committed.get(PROTOCOL_PIN) else {
        return String::new();
    };
    let pin: Value = serde_json::from_str(pin).expect("the protocol pin is JSON");
    if pin["protocol"] != json!(wire::protocol::VERSION) {
        return String::new();
    }
    let pinned: BTreeSet<String> = pin["fields"]
        .as_array()
        .expect("the protocol pin lists the wire's fields")
        .iter()
        .map(|field| field.as_str().expect("a field").to_string())
        .collect();
    let added: Vec<&String> = corpus.fields.difference(&pinned).collect();
    let removed: Vec<&String> = pinned.difference(&corpus.fields).collect();
    if added.is_empty() && removed.is_empty() {
        String::new()
    } else {
        format!("added {added:?}, removed {removed:?}")
    }
}

fn refuse_a_reshape_without_a_new_protocol(committed: &BTreeMap<String, String>, corpus: &Corpus) {
    let reshaped = reshaped_under_one_protocol(committed, corpus);
    assert!(
        reshaped.is_empty(),
        "the wire's shape changed ({reshaped}), but the compiler protocol is still {}; bump {PROTOCOL_SOURCE}, then run `{REWRITE}`",
        wire::protocol::VERSION
    );
}

fn committed_host() -> Option<String> {
    fs::read_to_string(repository_file(CORPUS).join(HOST_PIN)).ok()
}

fn refuse_a_new_host_interface_without_a_new_protocol(host: &Value) {
    let Some(pin) = committed_host() else {
        return;
    };
    let pin: Value = serde_json::from_str(&pin).expect("the host pin is JSON");
    if pin["protocol"] != json!(wire::protocol::VERSION) {
        return;
    }
    let changes = host_interface::changes(&pin, host);
    assert!(
        changes.is_empty(),
        "the compiler module's host interface changed ({}), but the compiler protocol is still {}; bump {PROTOCOL_SOURCE}, then run `{REWRITE}`",
        changes.join("; "),
        wire::protocol::VERSION
    );
}

#[test]
fn the_committed_compiler_wire_corpus_is_what_the_compiler_says() {
    let corpus = generated();
    let committed = committed();
    refuse_a_reshape_without_a_new_protocol(&committed, &corpus);
    let files = corpus.files();
    let drifted: Vec<&String> = files
        .iter()
        .filter(|(name, text)| committed.get(*name) != Some(text))
        .map(|(name, _)| name)
        .chain(committed.keys().filter(|name| !files.contains_key(*name)))
        .collect();
    assert!(
        drifted.is_empty(),
        "{CORPUS} has drifted from the compiler in {drifted:?}; run `{REWRITE}` and commit the result with the change"
    );
}

#[test]
#[ignore = "reads the built compiler modules; run it with `pnpm wire-corpus:check`, which builds them first"]
fn the_committed_compiler_host_interface_is_what_the_built_modules_declare() {
    let host = host_interface::built(wire::protocol::VERSION);
    refuse_a_new_host_interface_without_a_new_protocol(&host);
    assert!(
        committed_host() == Some(text(&host)),
        "{CORPUS}/{HOST_PIN} is not what the built compiler modules declare; run `{REWRITE}` and commit the result with the change"
    );
}

#[test]
#[ignore = "rewrites packages/test-fixtures/compiler-wire; run it with `pnpm wire-corpus`"]
fn rewrite_the_compiler_wire_corpus() {
    let corpus = generated();
    let committed = committed();
    refuse_a_reshape_without_a_new_protocol(&committed, &corpus);
    let host = host_interface::built(wire::protocol::VERSION);
    refuse_a_new_host_interface_without_a_new_protocol(&host);
    let files = corpus.files();
    let dir = repository_file(CORPUS);
    fs::create_dir_all(&dir).expect("the corpus directory");
    for name in committed.keys().filter(|name| !files.contains_key(*name)) {
        fs::remove_file(dir.join(name)).expect("a stale golden is removable");
    }
    for (name, text) in &files {
        fs::write(dir.join(name), text).expect("a golden is writable");
    }
    fs::write(dir.join(HOST_PIN), text(&host)).expect("the host pin is writable");
}
