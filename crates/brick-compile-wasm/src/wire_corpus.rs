use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_compile::bake::ModelBaker;
use brick_compile::compile::stud_primitives_from_table;
use brick_compile::connect::{
    published_faces, verified_patch_paths, ConnectorExtractor, Gender, InferredFeatures,
    PrimitiveConnectors, PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_compile::model::bake_model;
use brick_compile::vehicle::PartFace;
use brick_compile::{wire, Library};
use serde_json::{json, Map, Value};

use crate::session::Session;

const CORPUS: &str = "packages/test-fixtures/compiler-wire";
const REWRITE: &str = "pnpm wire-corpus";
const LIBRARY_KEY: &str = "compiler-wire-corpus";
const RECORDS_KEY: &str = "compiler-wire-corpus-records";
const MAX_ROUNDS: usize = 64;
const PRINT_WIDTH: usize = 100;
const INDENT: usize = 2;
const GLB_JSON_CHUNK_AT: usize = 12;
const GLB_CHUNK_HEADER_BYTES: usize = 8;
const TRANSLUCENT_COLORS: [u32; 2] = [36, 47];

const OFFICIAL: &str = "0 !LDRAW_ORG Part UPDATE 2026-01
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
0 BFC CERTIFY CCW
";
const UNOFFICIAL: &str = "0 !LDRAW_ORG Unofficial_Part
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
0 BFC CERTIFY CCW
";

const MY_WAGONS: &str =
    include_str!("../../../packages/import/test-data/my-container-and-tank-wagons.ldr");
const SYNTHETIC_YARD: &[u8] =
    include_bytes!("../../../packages/test-fixtures/bluebrick/synthetic-yard.bbm");

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn json_file(path: &str) -> Value {
    let bytes = fs::read(repo(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{path}: {e}"))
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
        let root = repo(root);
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

    fn joined(mut self, other: Files) -> Files {
        self.0.extend(other.0);
        self
    }
}

struct Inputs {
    library: Files,
    table: Value,
    vocabulary: Value,
    probe: String,
    manifest: Value,
    rails: Vec<Value>,
    table_depth: f64,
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
                })
            })
            .collect();
        Inputs {
            library: Files::under(".cache/ldraw", "")
                .joined(Files::under(
                    ".cache/ldcad-shadow-bundle",
                    wire::namespace::SHADOW,
                ))
                .joined(Files::under(
                    "tools/asset-pipeline/shadow-patches",
                    wire::namespace::SHADOW_PATCH,
                ))
                .joined(custom_parts()),
            table: json_file("tools/asset-pipeline/primitive-connectors.json"),
            vocabulary: json!({ "sizes": vocabulary["sizes"], "lengths": vocabulary["lengths"] }),
            probe: json_file("tools/asset-pipeline/inferred-connectors.json")["cavityProbe"]
                .as_str()
                .expect("a cavity probe")
                .to_string(),
            manifest: json_file("tools/asset-pipeline/shadow-patches/manifest.json"),
            rails,
            table_depth: geometry["tablePlane"]["depthBelowTopLdu"]
                .as_f64()
                .expect("the table plane depth"),
        }
    }

    fn stud_primitives(&self) -> Vec<String> {
        stud_primitives_from_table(&self.table).expect("the stud primitives read")
    }

    fn connectors(&self, infer: &[&str]) -> Value {
        json!({
            "primitives": self.table,
            "sectionVocabulary": self.vocabulary,
            "cavityProbe": self.probe,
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

#[derive(Default)]
struct Payload {
    bytes: Vec<u8>,
}

impl Payload {
    fn add(&mut self, bytes: &[u8]) -> Value {
        let range = json!([self.bytes.len(), bytes.len()]);
        self.bytes.extend_from_slice(bytes);
        range
    }
}

fn framed(header: &Value, payload: &[u8]) -> Vec<u8> {
    let header = serde_json::to_vec(header).expect("a request header encodes");
    let length = u32::try_from(header.len()).expect("a header length fits a u32");
    let mut out =
        Vec::with_capacity(wire::frame::HEADER_LENGTH_BYTES + header.len() + payload.len());
    out.extend(length.to_le_bytes());
    out.extend(header);
    out.extend(payload);
    out
}

fn unframed(reply: &[u8]) -> (Value, Vec<u8>) {
    let (length, rest) = reply.split_at(wire::frame::HEADER_LENGTH_BYTES);
    let length = u32::from_le_bytes(length.try_into().expect("a length prefix"));
    let (header, body) = rest.split_at(usize::try_from(length).expect("a header length"));
    (
        serde_json::from_slice(header).expect("a JSON reply header"),
        body.to_vec(),
    )
}

struct Request {
    op: Value,
    segments: Vec<(&'static str, Vec<u8>)>,
    records: Option<BTreeMap<String, Vec<u8>>>,
}

impl Request {
    fn op(op: Value) -> Request {
        Request {
            op,
            segments: Vec::new(),
            records: None,
        }
    }

    fn segment(mut self, name: &'static str, bytes: &[u8]) -> Request {
        self.segments.push((name, bytes.to_vec()));
        self
    }

    fn faces(mut self, faces: &FaceSegments) -> Request {
        self.segments.extend(faces.segments());
        self
    }

    fn records(mut self, records: &BTreeMap<String, Vec<u8>>) -> Request {
        self.records = Some(records.clone());
        self
    }
}

struct Exchange {
    request: Value,
    reply: Value,
    body: Vec<u8>,
}

struct Client<'i> {
    session: Session,
    library: &'i Files,
    sent: HashSet<String>,
}

impl<'i> Client<'i> {
    fn new(library: &'i Files) -> Client<'i> {
        Client {
            session: Session::default(),
            library,
            sent: HashSet::new(),
        }
    }

    fn call(&mut self, request: &Request, paths: &BTreeSet<String>) -> Exchange {
        let mut payload = Payload::default();
        let mut segments = Map::new();
        for (name, bytes) in &request.segments {
            segments.insert((*name).to_string(), payload.add(bytes));
        }
        let mut header = json!({ "request": request.op, "segments": segments });
        if !paths.is_empty() {
            let mut files = Vec::new();
            let mut absent = Vec::new();
            for path in paths
                .iter()
                .filter(|path| self.sent.insert((*path).clone()))
            {
                match self.library.source(path) {
                    Some(text) => {
                        files.push(json!({ "path": path, "bytes": payload.add(text.as_bytes()) }))
                    }
                    None => absent.push(path.clone()),
                }
            }
            header["library"] = json!({ "key": LIBRARY_KEY, "files": files, "absent": absent });
        }
        if let Some(records) = &request.records {
            let files: Vec<Value> = records
                .iter()
                .map(|(reference, bytes)| json!({ "reference": reference, "bytes": payload.add(bytes) }))
                .collect();
            header["records"] = json!({
                "key": RECORDS_KEY,
                "files": files,
                "references": records.keys().collect::<Vec<_>>(),
            });
        }
        let (reply, body) = unframed(&self.session.handle(&framed(&header, &payload.bytes)));
        Exchange {
            request: header,
            reply,
            body,
        }
    }

    fn first(&mut self, request: &Request) -> Exchange {
        self.call(request, &BTreeSet::new())
    }

    fn settled(&mut self, request: &Request) -> Exchange {
        let mut exchange = self.first(request);
        for _ in 0..MAX_ROUNDS {
            let paths = needed(&exchange.reply);
            if paths.is_empty() {
                return exchange;
            }
            exchange = self.call(request, &paths);
        }
        panic!("the closure still grows after {MAX_ROUNDS} rounds");
    }
}

fn needed(reply: &Value) -> BTreeSet<String> {
    let paths_of = |value: &Value| -> Vec<String> {
        value["paths"]
            .as_array()
            .map(|paths| {
                paths
                    .iter()
                    .filter_map(|p| p.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut paths: BTreeSet<String> = paths_of(reply).into_iter().collect();
    for list in ["parts", "inline"] {
        for outcome in reply[list].as_array().into_iter().flatten() {
            paths.extend(paths_of(outcome));
        }
    }
    paths
}

fn range_of(value: &Value) -> (usize, usize) {
    let at = |k: usize| {
        value[k]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .expect("a byte range")
    };
    (at(0), at(1))
}

fn bytes_at(body: &[u8], range: &Value) -> Vec<u8> {
    let (offset, length) = range_of(range);
    body[offset..offset + length].to_vec()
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

#[derive(Default)]
struct FaceSegments {
    instance_parts: Vec<u32>,
    part_starts: Vec<u32>,
    sixteenths: Vec<i32>,
    directions: Vec<u8>,
    genders: Vec<u8>,
    caps: Vec<u8>,
    slides: Vec<u8>,
    groups: Vec<String>,
    section_starts: Vec<u32>,
    section_codes: Vec<u8>,
    section_sizes: Vec<f64>,
    section_lengths: Vec<f64>,
}

fn le<T: Copy, const N: usize>(values: &[T], bytes: fn(T) -> [u8; N]) -> Vec<u8> {
    values.iter().flat_map(|&value| bytes(value)).collect()
}

fn index(count: usize) -> u32 {
    u32::try_from(count).expect("an index fits a u32")
}

impl FaceSegments {
    fn of(instance_parts: Vec<u32>, parts: &[Vec<PartFace>]) -> FaceSegments {
        let mut segments = FaceSegments {
            instance_parts,
            part_starts: vec![0],
            section_starts: vec![0],
            ..FaceSegments::default()
        };
        for faces in parts {
            for face in faces {
                segments.sixteenths.extend(face.origin);
                segments.directions.push(face.direction);
                segments.genders.push(match face.gender {
                    Gender::Male => wire::gender::MALE,
                    Gender::Female => wire::gender::FEMALE,
                });
                segments.caps.push(face.caps);
                segments.slides.push(u8::from(face.slide));
                segments.groups.push(face.group.clone().unwrap_or_default());
                for section in &face.sections {
                    segments.section_codes.push(section.code);
                    segments.section_sizes.push(section.size);
                    segments.section_lengths.push(section.length);
                }
                segments
                    .section_starts
                    .push(index(segments.section_codes.len()));
            }
            segments.part_starts.push(index(segments.directions.len()));
        }
        segments
    }

    fn segments(&self) -> Vec<(&'static str, Vec<u8>)> {
        vec![
            (
                wire::face_segment::INSTANCE_PARTS,
                le(&self.instance_parts, u32::to_le_bytes),
            ),
            (
                wire::face_segment::PART_STARTS,
                le(&self.part_starts, u32::to_le_bytes),
            ),
            (
                wire::face_segment::SIXTEENTHS,
                le(&self.sixteenths, i32::to_le_bytes),
            ),
            (wire::face_segment::DIRECTIONS, self.directions.clone()),
            (wire::face_segment::GENDERS, self.genders.clone()),
            (wire::face_segment::CAPS, self.caps.clone()),
            (wire::face_segment::SLIDES, self.slides.clone()),
            (
                wire::face_segment::GROUPS,
                serde_json::to_vec(&self.groups).expect("face groups encode"),
            ),
            (
                wire::face_segment::SECTION_STARTS,
                le(&self.section_starts, u32::to_le_bytes),
            ),
            (
                wire::face_segment::SECTION_CODES,
                self.section_codes.clone(),
            ),
            (
                wire::face_segment::SECTION_SIZES,
                le(&self.section_sizes, f64::to_le_bytes),
            ),
            (
                wire::face_segment::SECTION_LENGTHS,
                le(&self.section_lengths, f64::to_le_bytes),
            ),
        ]
    }
}

fn faces_of_model(inputs: &Inputs, model: &str) -> FaceSegments {
    let instances = bake_model(model).expect("the model reads").instances;
    let shadow = Files(
        inputs
            .library
            .0
            .iter()
            .filter_map(|(path, text)| {
                path.strip_prefix(wire::namespace::SHADOW)
                    .map(|path| (path.to_string(), text.clone()))
            })
            .collect(),
    );
    let patches = Files(
        inputs
            .library
            .0
            .iter()
            .filter_map(|(path, text)| {
                path.strip_prefix(wire::namespace::SHADOW_PATCH)
                    .map(|path| (path.to_string(), text.clone()))
            })
            .collect(),
    );
    let verified = verified_patch_paths(&inputs.manifest);
    let mut extractor = ConnectorExtractor::new(
        ShadowSnaps::new(&inputs.library, &shadow).patched(ShadowPatches {
            files: &patches,
            verified: &verified,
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
        .expect("the cavity probe measures"),
    );
    let mut baker = ModelBaker::new(
        &inputs.library,
        inputs.stud_primitives(),
        Vec::new(),
        HashSet::new(),
        inputs.table_depth,
    )
    .expect("the stud primitives compile");
    let mut parts: Vec<Vec<PartFace>> = Vec::new();
    let mut part_of: HashMap<String, u32> = HashMap::new();
    let mut instance_parts = Vec::with_capacity(instances.len());
    for instance in &instances {
        let next = index(parts.len());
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
                    .collect(),
            );
        }
        instance_parts.push(at);
    }
    FaceSegments::of(instance_parts, &parts)
}

fn drawn(model: &str) -> Vec<u8> {
    vec![1; bake_model(model).expect("the model reads").instances.len()]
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

#[derive(Default)]
struct Corpus(BTreeMap<String, String>);

impl Corpus {
    fn record(&mut self, name: &str, exchange: &Exchange) {
        let mut reply = exchange.reply.clone();
        if let Some(phases) = reply.get_mut("phases").and_then(Value::as_object_mut) {
            for timing in phases.values_mut() {
                *timing = json!(0.0);
            }
        }
        let golden = json!({ "request": exchange.request, "reply": reply });
        let mut text = String::new();
        printed(&golden, 0, 0, &mut text);
        text.push('\n');
        let file = format!("{name}.json");
        assert!(
            self.0.insert(file.clone(), text).is_none(),
            "the corpus names {file} twice"
        );
    }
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

fn status(exchange: &Exchange) -> &str {
    exchange.reply["status"].as_str().unwrap_or_default()
}

fn read_model(corpus: &mut Corpus, inputs: &Inputs) {
    let source = "0 FILE corpus.mpd
0 Compiler wire corpus model
0 Name: corpus.mpd
0 Author: Brick Railroad
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat
1 1 40.0003 -48 -20.25 0 0 1 0 1 0 -1 0 0 corpus-sub.ldr
1 14 0 0 0 0.7071 0 0.7071 0 1 0 -0.7071 0 0.7071 3024.dat
3 16 0 0 0 20 0 0 0 0 20
0 FILE corpus-sub.ldr
0 Corpus submodel
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3024.dat
0 FILE 3024.dat
0 Plate 1 x 1, drawn inline
0 Name: 3024.dat
3 16 -10 0 -10 10 0 -10 10 0 10
";
    let mut client = Client::new(&inputs.library);
    let read = client.first(
        &Request::op(json!({ "op": "readModel", "omrAuthoringIdentification": true }))
            .segment(wire::segment::SOURCE, source.as_bytes()),
    );
    assert_eq!(status(&read), "read", "{}", read.reply);
    corpus.record("read-model", &read);
    let refused = client.first(&Request::op(json!({ "op": "readModel" })));
    assert_eq!(status(&refused), "error", "{}", refused.reply);
    corpus.record("read-model-error", &refused);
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
    let mut client = Client::new(&inputs.library);
    let read = client
        .first(&Request::op(json!({ "op": "readStudio" })).segment(wire::segment::IO, &archive));
    assert_eq!(status(&read), "read", "{}", read.reply);
    corpus.record("read-studio", &read);
    let encrypted = studio_archive(&[("model.ldr", "0 x\n")], 1);
    let refused = client
        .first(&Request::op(json!({ "op": "readStudio" })).segment(wire::segment::IO, &encrypted));
    assert_eq!(status(&refused), "rejected", "{}", refused.reply);
    corpus.record("read-studio-rejected", &refused);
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
    let mut client = Client::new(&inputs.library);
    let read = client.first(
        &Request::op(json!({ "op": "readBlueBrick" })).segment(wire::segment::BBM, SYNTHETIC_YARD),
    );
    assert_eq!(status(&read), "read", "{}", read.reply);
    corpus.record("read-bluebrick", &read);
    let broken = client.first(&Request::op(json!({ "op": "readBlueBrick" })).segment(
        wire::segment::BBM,
        bluebrick_with_broken_references().as_bytes(),
    ));
    assert!(broken.reply["map"]["issues"]
        .as_array()
        .is_some_and(|issues| !issues.is_empty()));
    corpus.record("read-bluebrick-issues", &broken);
    let refused = client.first(
        &Request::op(json!({ "op": "readBlueBrick" }))
            .segment(wire::segment::BBM, b"<NotABlueBrickMap/>"),
    );
    assert_eq!(status(&refused), "rejected", "{}", refused.reply);
    corpus.record("read-bluebrick-rejected", &refused);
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
    let request = Request::op(json!({
        "op": "compile",
        "lod": "standard",
        "studPrimitives": inputs.stud_primitives(),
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
        "glyphs": { "translucentColors": TRANSLUCENT_COLORS },
    }))
    .segment(wire::segment::SOURCE, INLINE_MODEL.as_bytes());
    let mut client = Client::new(&inputs.library);
    let needing = client.first(&request);
    assert!(!needed(&needing.reply).is_empty(), "{}", needing.reply);
    corpus.record("compile-need", &needing);
    let compiled = client.settled(&request);
    assert_eq!(status(&compiled), "compiled", "{}", compiled.reply);
    corpus.record("compile", &compiled);
    compiled.reply["parts"]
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
                bytes_at(&compiled.body, &outcome["record"]),
            )
        })
        .collect()
}

const BAKE_MODEL: &str = "0 Compiler wire corpus bake
0 Name: corpus-bake.ldr
0 Author: Brick Railroad
1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat
1 1 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat
1 14 10 -56 -10 1 0 0 0 1 0 0 0 1 3024.dat
";

fn bake(corpus: &mut Corpus, inputs: &Inputs, records: &BTreeMap<String, Vec<u8>>) {
    let faces = faces_of_model(inputs, BAKE_MODEL);
    let mask = drawn(BAKE_MODEL);
    let needs = Request::op(json!({
        "op": "bakeNeeds",
        "studPrimitives": inputs.stud_primitives(),
        "vehicles": inputs.vehicles(),
    }))
    .segment(wire::segment::SOURCE, BAKE_MODEL.as_bytes())
    .segment(wire::segment::DRAWN, &mask)
    .faces(&faces)
    .records(records);
    let mut client = Client::new(&inputs.library);
    let needing = client.first(&needs);
    assert_eq!(status(&needing), "need", "{}", needing.reply);
    corpus.record("bake-needs-need", &needing);
    let complete = client.settled(&needs);
    assert_eq!(status(&complete), "complete", "{}", complete.reply);
    corpus.record("bake-needs-complete", &complete);

    let baking = Request::op(json!({
        "op": "bake",
        "studPrimitives": inputs.stud_primitives(),
        "unofficialAllowlist": [],
        "translucentColors": TRANSLUCENT_COLORS,
        "tableDepthLdu": inputs.table_depth,
        "vehicles": null,
        "keepParts": true,
        "omrAuthoringIdentification": true,
        "glyph": true,
    }))
    .segment(wire::segment::SOURCE, BAKE_MODEL.as_bytes())
    .segment(wire::segment::DRAWN, &mask)
    .faces(&faces)
    .records(records);
    let mut client = Client::new(&inputs.library);
    let needing = client.first(&baking);
    assert_eq!(status(&needing), "need", "{}", needing.reply);
    corpus.record("bake-need", &needing);
    let baked = client.settled(&baking);
    assert_eq!(status(&baked), "baked", "{}", baked.reply);
    corpus.record("bake", &baked);

    let visibility = Request::op(json!({
        "op": "bake",
        "studPrimitives": inputs.stud_primitives(),
        "unofficialAllowlist": [],
        "translucentColors": TRANSLUCENT_COLORS,
        "tableDepthLdu": inputs.table_depth,
        "vehicles": null,
        "shard": { "from": 0, "to": 1, "of": 2, "visibilityOnly": true },
    }))
    .segment(wire::segment::SOURCE, BAKE_MODEL.as_bytes())
    .segment(wire::segment::DRAWN, &mask);
    let shard = client.settled(&visibility);
    assert_eq!(status(&shard), "baked", "{}", shard.reply);
    corpus.record("bake-visibility-shard", &shard);

    let mut split = faces_of_model(inputs, BAKE_MODEL);
    split.instance_parts[1] = split.instance_parts[2];
    let refused = client.settled(
        &Request::op(json!({
            "op": "bake",
            "studPrimitives": inputs.stud_primitives(),
            "unofficialAllowlist": [],
            "translucentColors": TRANSLUCENT_COLORS,
            "tableDepthLdu": inputs.table_depth,
            "vehicles": null,
        }))
        .segment(wire::segment::SOURCE, BAKE_MODEL.as_bytes())
        .segment(wire::segment::DRAWN, &mask)
        .faces(&split),
    );
    assert_eq!(status(&refused), "failed", "{}", refused.reply);
    corpus.record("bake-failed", &refused);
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

fn baked_with_faces(inputs: &Inputs, model: &str, vehicles: bool) -> Exchange {
    let request = Request::op(json!({
        "op": "bake",
        "studPrimitives": inputs.stud_primitives(),
        "unofficialAllowlist": [],
        "translucentColors": TRANSLUCENT_COLORS,
        "tableDepthLdu": inputs.table_depth,
        "vehicles": if vehicles { inputs.vehicles() } else { Value::Null },
        "glyph": true,
    }))
    .segment(wire::segment::SOURCE, model.as_bytes())
    .segment(wire::segment::DRAWN, &drawn(model))
    .faces(&faces_of_model(inputs, model));
    let baked = Client::new(&inputs.library).settled(&request);
    assert_eq!(status(&baked), "baked", "{}", baked.reply);
    baked
}

fn bake_outcomes(corpus: &mut Corpus, inputs: &Inputs) {
    let vehicles = baked_with_faces(inputs, MY_WAGONS, true);
    assert!(vehicles.reply["vehicles"]
        .as_array()
        .is_some_and(|v| !v.is_empty()));
    corpus.record("bake-vehicles", &vehicles);
    let unsupported = baked_with_faces(inputs, A_WAGON_ON_ONE_BOGIE, true);
    assert!(
        unsupported.reply["vehicleIssue"].is_string(),
        "{}",
        unsupported.reply
    );
    corpus.record("bake-vehicle-issue", &unsupported);
    let refused = baked_with_faces(inputs, JUMPER_ROW_BESIDE_A_LOCKING_HINGE, false);
    assert!(
        refused.reply["seatRefusals"].is_array(),
        "{}",
        refused.reply
    );
    corpus.record("bake-seat-refused", &refused);
    let tied = baked_with_faces(inputs, PLATES_HALF_A_STUD_APART, false);
    assert!(tied.reply["latticeIssue"].is_string(), "{}", tied.reply);
    corpus.record("bake-lattice-issue", &tied);
    let wide = baked_with_faces(inputs, A_PART_TOO_WIDE_FOR_A_GLYPH, false);
    assert!(wide.reply["glyphIssue"].is_string(), "{}", wide.reply);
    corpus.record("bake-glyph-issue", &wide);
}

fn wheelset_rides(corpus: &mut Corpus, inputs: &Inputs) {
    let compiled = Client::new(&inputs.library).settled(
        &Request::op(json!({
            "op": "compile",
            "lod": "standard",
            "studPrimitives": inputs.stud_primitives(),
            "unofficialAllowlist": [],
            "connectors": inputs.connectors(&[]),
            "parts": ["corpus-wheelset.dat"],
            "inlineChecks": [],
        }))
        .segment(wire::segment::SOURCE, b""),
    );
    let outcome = &compiled.reply["parts"][0];
    assert_eq!(outcome["status"], "compiled", "{}", compiled.reply);
    let extras = glb_extras(&bytes_at(&compiled.body, &outcome["glb"]));
    let surfaces = extras["rolling"]["surfaces"].clone();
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
    let rides = Client::new(&inputs.library).first(&Request::op(json!({
        "op": "wheelsetRides",
        "surfaces": surfaces,
        "heads": heads,
    })));
    assert_eq!(status(&rides), "rides", "{}", rides.reply);
    corpus.record("wheelset-rides", &rides);
}

fn track_geometry(corpus: &mut Corpus, inputs: &Inputs) {
    let request = Request::op(json!({
        "op": "trackGeometry",
        "query": { "op": "ends", "parts": ["53401"] },
    }));
    let mut client = Client::new(&inputs.library);
    let needing = client.first(&request);
    assert_eq!(status(&needing), "need", "{}", needing.reply);
    corpus.record("track-geometry-need", &needing);
    let geometry = client.settled(&request);
    assert_eq!(status(&geometry), "geometry", "{}", geometry.reply);
    corpus.record("track-geometry", &geometry);
}

fn generated() -> Corpus {
    let inputs = Inputs::load();
    let mut corpus = Corpus::default();
    read_model(&mut corpus, &inputs);
    read_studio(&mut corpus, &inputs);
    read_bluebrick(&mut corpus, &inputs);
    let records = compile(&mut corpus, &inputs);
    bake(&mut corpus, &inputs, &records);
    bake_outcomes(&mut corpus, &inputs);
    wheelset_rides(&mut corpus, &inputs);
    track_geometry(&mut corpus, &inputs);
    corpus
}

fn committed() -> BTreeMap<String, String> {
    let dir = repo(CORPUS);
    let Ok(entries) = fs::read_dir(&dir) else {
        return BTreeMap::new();
    };
    entries
        .map(|entry| entry.expect("a readable entry").path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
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

#[test]
fn the_committed_compiler_wire_corpus_is_what_the_compiler_says() {
    let corpus = generated().0;
    let committed = committed();
    let drifted: Vec<&String> = corpus
        .iter()
        .filter(|(name, text)| committed.get(*name) != Some(text))
        .map(|(name, _)| name)
        .chain(committed.keys().filter(|name| !corpus.contains_key(*name)))
        .collect();
    assert!(
        drifted.is_empty(),
        "{CORPUS} has drifted from the compiler in {drifted:?}; run `{REWRITE}` and commit the result with the wire change"
    );
}

#[test]
#[ignore = "rewrites packages/test-fixtures/compiler-wire; run it with `pnpm wire-corpus`"]
fn rewrite_the_compiler_wire_corpus() {
    let corpus = generated().0;
    let dir = repo(CORPUS);
    fs::create_dir_all(&dir).expect("the corpus directory");
    for name in committed()
        .keys()
        .filter(|name| !corpus.contains_key(*name))
    {
        fs::remove_file(dir.join(name)).expect("a stale golden is removable");
    }
    for (name, text) in &corpus {
        fs::write(dir.join(name), text).expect("a golden is writable");
    }
}
