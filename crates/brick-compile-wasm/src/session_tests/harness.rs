use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use brick_compile::compile::stud_primitives_from_table;
use serde_json::{json, Map, Value};

use crate::session::Session;
use crate::wire;

const HEADER_LENGTH_BYTES: usize = wire::frame::HEADER_LENGTH_BYTES;
const MAX_ROUNDS: usize = 64;
const BODY_RANGE_KEYS: [&str; 3] = ["glb", "record", "glyph"];

pub fn repository_file(relative: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(relative)
}

pub fn repository_json(relative: &str) -> Value {
    let path = repository_file(relative);
    serde_json::from_slice(&fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display())))
        .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

pub fn stud_primitives() -> Vec<String> {
    stud_primitives_from_table(&repository_json(
        "tools/asset-pipeline/primitive-connectors.json",
    ))
    .expect("the primitive table names stud primitives")
}

pub fn table_depth() -> f64 {
    repository_json("docs/verified-facts/geometry.json")["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("geometry facts record the table plane depth")
}

pub fn compile_request(parts: &[&str]) -> Value {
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

pub fn bake_request() -> Value {
    json!({
        "op": "bake",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "colors": [],
        "tableDepthLdu": table_depth(),
        "vehicles": null,
        "shard": null,
    })
}

pub fn files_under(root: &str) -> HashMap<String, PathBuf> {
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
            files.insert(key, path);
        }
    }
    files
}

fn pinned_library() -> &'static HashMap<String, PathBuf> {
    static INDEX: OnceLock<HashMap<String, PathBuf>> = OnceLock::new();
    INDEX.get_or_init(|| files_under(".cache/ldraw"))
}

pub struct Face {
    pub origin: [i32; 3],
    pub direction: u8,
    pub gender: u8,
    pub caps: u8,
    pub slide: u8,
    pub group: String,
    pub sections: Vec<(u8, f64, f64)>,
    pub piece: u16,
}

pub fn words(values: &[u32]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect()
}

pub fn face_segments(instance_parts: &[u32], parts: &[Vec<Face>]) -> Vec<(&'static str, Vec<u8>)> {
    let mut part_starts = vec![0];
    let mut section_starts = vec![0];
    let mut sixteenths: Vec<u8> = Vec::new();
    let (mut directions, mut genders, mut caps, mut slides) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut groups: Vec<&str> = Vec::new();
    let (mut codes, mut sizes, mut lengths) = (Vec::new(), Vec::new(), Vec::new());
    let mut pieces: Vec<u8> = Vec::new();
    for part in parts {
        for face in part {
            sixteenths.extend(face.origin.iter().flat_map(|value| value.to_le_bytes()));
            directions.push(face.direction);
            genders.push(face.gender);
            caps.push(face.caps);
            slides.push(face.slide);
            groups.push(face.group.as_str());
            pieces.extend(face.piece.to_le_bytes());
            for &(code, size, length) in &face.sections {
                codes.push(code);
                sizes.extend(size.to_le_bytes());
                lengths.extend(length.to_le_bytes());
            }
            section_starts.push(u32::try_from(codes.len()).expect("few sections"));
        }
        part_starts.push(u32::try_from(directions.len()).expect("few faces"));
    }
    vec![
        (wire::face_segment::INSTANCE_PARTS, words(instance_parts)),
        (wire::face_segment::PART_STARTS, words(&part_starts)),
        (wire::face_segment::SIXTEENTHS, sixteenths),
        (wire::face_segment::DIRECTIONS, directions),
        (wire::face_segment::GENDERS, genders),
        (wire::face_segment::CAPS, caps),
        (wire::face_segment::SLIDES, slides),
        (
            wire::face_segment::GROUPS,
            serde_json::to_vec(&groups).expect("groups encode"),
        ),
        (wire::face_segment::SECTION_STARTS, words(&section_starts)),
        (wire::face_segment::SECTION_CODES, codes),
        (wire::face_segment::SECTION_SIZES, sizes),
        (wire::face_segment::SECTION_LENGTHS, lengths),
        (wire::face_segment::PIECES, pieces),
    ]
}

pub fn framed(header: &[u8], payload: &[u8]) -> Vec<u8> {
    let length = u32::try_from(header.len()).expect("a header shorter than 4 GiB");
    [&length.to_le_bytes(), header, payload].concat()
}

#[derive(Default)]
pub struct Frame {
    segments: Map<String, Value>,
    payload: Vec<u8>,
    library: Option<Value>,
    records: Option<Value>,
    flexible_donors: Option<Value>,
}

impl Frame {
    fn add(&mut self, bytes: &[u8]) -> Value {
        let range = json!([self.payload.len(), bytes.len()]);
        self.payload.extend_from_slice(bytes);
        range
    }

    pub fn segment(mut self, name: &str, bytes: &[u8]) -> Self {
        let range = self.add(bytes);
        self.segments.insert(name.to_string(), range);
        self
    }

    pub fn segments(self, segments: &[(&str, Vec<u8>)]) -> Self {
        segments
            .iter()
            .fold(self, |frame, (name, bytes)| frame.segment(name, bytes))
    }

    pub fn library(mut self, key: &str, files: &[(&str, &[u8])], absent: &[&str]) -> Self {
        let files: Vec<Value> = files
            .iter()
            .map(|(path, bytes)| json!({ "path": path, "bytes": self.add(bytes) }))
            .collect();
        self.library = Some(json!({ "key": key, "files": files, "absent": absent }));
        self
    }

    pub fn records(mut self, key: &str, files: &[(&str, &[u8])], references: &[&str]) -> Self {
        let files: Vec<Value> = files
            .iter()
            .map(|(reference, bytes)| json!({ "reference": reference, "bytes": self.add(bytes) }))
            .collect();
        self.records = Some(json!({ "key": key, "files": files, "references": references }));
        self
    }

    pub fn envelope(&self, request: &Value) -> Value {
        let mut envelope = json!({ "request": request, "segments": self.segments });
        if let Some(library) = &self.library {
            envelope["library"] = library.clone();
        }
        if let Some(records) = &self.records {
            envelope["records"] = records.clone();
        }
        if let Some(donors) = &self.flexible_donors {
            envelope["flexibleDonors"] = donors.clone();
        }
        envelope
    }

    pub fn encode(&self, request: &Value) -> Vec<u8> {
        framed(
            &serde_json::to_vec(&self.envelope(request)).expect("an encodable envelope"),
            &self.payload,
        )
    }
}

pub struct Reply {
    pub header: Value,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn parse(bytes: &[u8]) -> Reply {
        let prefix: [u8; HEADER_LENGTH_BYTES] = bytes
            .get(..HEADER_LENGTH_BYTES)
            .and_then(|prefix| prefix.try_into().ok())
            .expect("every reply starts with its header length");
        let header_end = HEADER_LENGTH_BYTES
            + usize::try_from(u32::from_le_bytes(prefix)).expect("a header length that fits");
        let header = serde_json::from_slice(
            bytes
                .get(HEADER_LENGTH_BYTES..header_end)
                .expect("the reply holds its whole header"),
        )
        .expect("every reply header is JSON");
        let reply = Reply {
            header,
            body: bytes[header_end..].to_vec(),
        };
        reply.check_ranges(&reply.header);
        reply
    }

    fn check_ranges(&self, value: &Value) {
        let Some(object) = value.as_object() else {
            if let Some(items) = value.as_array() {
                items.iter().for_each(|item| self.check_ranges(item));
            }
            return;
        };
        for (key, field) in object {
            if key == "blobs" {
                for range in field
                    .as_object()
                    .expect("blobs map names to ranges")
                    .values()
                {
                    self.range(range);
                }
            } else if BODY_RANGE_KEYS.contains(&key.as_str()) && field.is_array() {
                self.range(field);
            } else {
                self.check_ranges(field);
            }
        }
    }

    pub fn range(&self, range: &Value) -> &[u8] {
        let [offset, length] = [0, 1].map(|at| {
            range[at]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .expect("a range is two counts")
        });
        self.body
            .get(offset..offset + length)
            .unwrap_or_else(|| panic!("range {range} runs past the {}-byte body", self.body.len()))
    }

    pub fn status(&self) -> &str {
        self.header["status"]
            .as_str()
            .expect("every reply has a status")
    }

    pub fn message(&self) -> &str {
        self.header["message"].as_str().unwrap_or_default()
    }

    pub fn count(&self, field: &str) -> u64 {
        self.header[field]
            .as_u64()
            .unwrap_or_else(|| panic!("{field} is a count in {}", self.header))
    }

    fn needed(&self) -> Vec<String> {
        let paths = |value: &Value| -> Vec<String> {
            value["paths"]
                .as_array()
                .map(|paths| {
                    paths
                        .iter()
                        .map(|path| path.as_str().expect("a path").to_string())
                        .collect()
                })
                .unwrap_or_default()
        };
        match self.status() {
            "need" => paths(&self.header),
            "compiled" => ["parts", "inline"]
                .iter()
                .flat_map(|list| self.header[list].as_array().cloned().unwrap_or_default())
                .filter(|outcome| outcome["status"] == "need")
                .flat_map(|outcome| paths(&outcome))
                .collect(),
            _ => Vec::new(),
        }
    }
}

pub struct Records<'a> {
    pub key: &'a str,
    pub files: Vec<(&'a str, &'a [u8])>,
    pub references: Vec<&'a str>,
}

pub struct Compiler {
    session: Session,
    key: String,
    custom: HashMap<String, String>,
    held: Vec<(String, Vec<u8>)>,
    absent: BTreeSet<String>,
    sent_files: usize,
    sent_absent: BTreeSet<String>,
    pub requested: Vec<Vec<String>>,
    pub last_envelope: Value,
    flexible_donors: Option<Value>,
}

impl Compiler {
    pub fn new(key: &str) -> Self {
        Compiler {
            session: Session::default(),
            key: key.to_string(),
            custom: HashMap::new(),
            held: Vec::new(),
            absent: BTreeSet::new(),
            sent_files: 0,
            sent_absent: BTreeSet::new(),
            requested: Vec::new(),
            last_envelope: Value::Null,
            flexible_donors: None,
        }
    }

    pub fn with_flexible_donors(mut self, donors: Value) -> Self {
        self.flexible_donors = Some(donors);
        self
    }

    pub fn with_file(mut self, path: &str, text: &str) -> Self {
        self.custom.insert(path.to_string(), text.to_string());
        self
    }

    pub fn rekey(&mut self, key: &str) {
        key.clone_into(&mut self.key);
        self.sent_files = 0;
        self.sent_absent.clear();
    }

    pub fn switch_library(&mut self, key: &str) {
        self.rekey(key);
        self.held.clear();
        self.absent.clear();
    }

    fn hold(&mut self, paths: &[String]) {
        for path in paths {
            if let Some(text) = self.custom.get(path) {
                self.held.push((path.clone(), text.clone().into_bytes()));
            } else if let Some(file) = pinned_library().get(path) {
                let bytes = fs::read(file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
                self.held.push((path.clone(), bytes));
            } else {
                self.absent.insert(path.clone());
            }
        }
    }

    pub fn call(
        &mut self,
        request: &Value,
        segments: &[(&str, Vec<u8>)],
        records: Option<&Records>,
    ) -> Reply {
        let unsent_absent: Vec<&str> = self
            .absent
            .difference(&self.sent_absent)
            .map(String::as_str)
            .collect();
        let unsent_files: Vec<(&str, &[u8])> = self.held[self.sent_files..]
            .iter()
            .map(|(path, bytes)| (path.as_str(), bytes.as_slice()))
            .collect();
        let mut frame =
            Frame::default()
                .segments(segments)
                .library(&self.key, &unsent_files, &unsent_absent);
        if let Some(records) = records {
            frame = frame.records(records.key, &records.files, &records.references);
        }
        frame.flexible_donors.clone_from(&self.flexible_donors);
        self.last_envelope = frame.envelope(request);
        let reply = Reply::parse(&self.session.handle(&frame.encode(request)));
        self.sent_files = self.held.len();
        self.sent_absent.clone_from(&self.absent);
        reply
    }

    pub fn served(
        &mut self,
        request: &Value,
        segments: &[(&str, Vec<u8>)],
        records: Option<&Records>,
    ) -> Reply {
        for _ in 0..MAX_ROUNDS {
            let reply = self.call(request, segments, records);
            let needed = reply.needed();
            if needed.is_empty() {
                return reply;
            }
            self.hold(&needed);
            self.requested.push(needed);
        }
        panic!("the compiler still needed files after {MAX_ROUNDS} rounds");
    }
}

pub fn refused(reply: &Reply, case: &str, expected: &str) {
    assert_eq!(reply.status(), "error", "{case}: {}", reply.header);
    assert!(
        reply.message().contains(expected),
        "{case}: {}",
        reply.message()
    );
}
