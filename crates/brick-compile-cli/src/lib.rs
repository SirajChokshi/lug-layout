use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::OnceLock;

use brick_extract::SectionVocabulary;
pub use brick_extract::{patch_path, verified_patch_paths};
use brick_ldraw::ldcad_path::{DonorPiece, FlexibleDonor, FlexibleDonors};
use brick_ldraw::ldraw::{parse_exact, LdrawFile};
use brick_ldraw::library::Library;
use brick_math::affine::Affine;

pub mod errata;
pub mod layout_inputs;
pub mod ldconfig;
pub mod rails;
pub mod shipped;

pub struct Flags(HashMap<String, String>);

impl Flags {
    pub fn read() -> Result<Self, String> {
        let mut values = HashMap::new();
        let mut raw = std::env::args().skip(1);
        while let Some(flag) = raw.next() {
            let value = raw.next().ok_or(format!("missing value for {flag}"))?;
            values.insert(flag, value);
        }
        Ok(Flags(values))
    }

    pub fn optional(&self, flag: &str) -> Option<&str> {
        self.0.get(flag).map(String::as_str)
    }

    pub fn path(&self, flag: &str) -> Result<PathBuf, String> {
        self.optional(flag)
            .map(PathBuf::from)
            .ok_or(format!("missing {flag}"))
    }

    pub fn shard(&self) -> Result<(usize, usize), String> {
        let Some(spec) = self.optional("--shard") else {
            return Ok((0, 1));
        };
        let (k, n) = spec
            .split_once('/')
            .ok_or(format!("--shard {spec} is not k/n"))?;
        let k: usize = k.parse().map_err(|e| format!("--shard {spec}: {e}"))?;
        let n: usize = n.parse().map_err(|e| format!("--shard {spec}: {e}"))?;
        if n == 0 || k >= n {
            return Err(format!("--shard {spec} needs 0 <= k < n"));
        }
        Ok((k, n))
    }
}

const COMMENTED_SNAP: &str = "0 //!LDCAD SNAP_";
const LIVE_SNAP: &str = "0 !LDCAD SNAP_";

const PARSED_SOURCE_BUDGET_BYTES: usize = 16 << 20;

#[derive(Default)]
struct ParsedFiles {
    files: HashMap<String, Rc<LdrawFile>>,
    source_bytes: usize,
}

impl ParsedFiles {
    fn keep(&mut self, path: &str, source: &str, file: &Rc<LdrawFile>) {
        if self.source_bytes + source.len() > PARSED_SOURCE_BUDGET_BYTES {
            self.files.clear();
            self.source_bytes = 0;
        }
        self.source_bytes += source.len();
        self.files.insert(path.to_string(), Rc::clone(file));
    }
}

pub struct LazyLibrary {
    root: PathBuf,
    revive_commented_snaps: bool,
    loaded: RefCell<HashMap<String, Option<&'static str>>>,
    parsed: RefCell<ParsedFiles>,
}

impl LazyLibrary {
    pub fn new(root: PathBuf) -> Self {
        LazyLibrary {
            root,
            revive_commented_snaps: false,
            loaded: RefCell::new(HashMap::new()),
            parsed: RefCell::default(),
        }
    }

    pub fn reviving_commented_snaps(root: PathBuf) -> Self {
        LazyLibrary {
            revive_commented_snaps: true,
            ..LazyLibrary::new(root)
        }
    }
}

impl Library for LazyLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(found) = self.loaded.borrow().get(path) {
            return *found;
        }
        let found: Option<&'static str> = fs::read(self.root.join(path)).ok().map(|bytes| {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let text = if self.revive_commented_snaps {
                text.replace(COMMENTED_SNAP, LIVE_SNAP)
            } else {
                text
            };
            &*Box::leak(text.into_boxed_str())
        });
        self.loaded.borrow_mut().insert(path.to_string(), found);
        found
    }

    fn parsed(&self, path: &str) -> Option<Rc<LdrawFile>> {
        self.parsed_exact(path)
    }

    fn parsed_exact(&self, path: &str) -> Option<Rc<LdrawFile>> {
        if let Some(file) = self.parsed.borrow().files.get(path) {
            return Some(Rc::clone(file));
        }
        let source = self.source(path)?;
        let file = Rc::new(parse_exact(source));
        self.parsed.borrow_mut().keep(path, source, &file);
        Some(file)
    }
}

fn leaked_text(path: &Path) -> Option<&'static str> {
    let bytes = fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    Some(Box::leak(text.into_boxed_str()))
}

const SEARCH_FOLDERS: [&str; 2] = ["parts", "p"];

pub struct IndexedLibrary {
    index: HashMap<String, PathBuf>,
    loaded: RefCell<HashMap<PathBuf, Option<&'static str>>>,
}

fn index_folder(base: &Path, folder: &str, at: &Path, index: &mut HashMap<String, PathBuf>) {
    let Ok(entries) = fs::read_dir(at) else {
        return;
    };
    let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            index_folder(base, folder, &path, index);
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if !kind.is_file() || !name.ends_with(PART_EXTENSION) {
            continue;
        }
        let Ok(relative) = path.strip_prefix(base) else {
            continue;
        };
        let relative = relative
            .components()
            .map(|part| part.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let key = format!(
            "{folder}/{}",
            brick_ldraw::ldraw::normalize_reference(&relative)
        );
        index.entry(key).or_insert(path);
    }
}

impl IndexedLibrary {
    pub fn new(roots: &[PathBuf]) -> Self {
        let mut index = HashMap::new();
        for root in roots {
            for folder in SEARCH_FOLDERS {
                let base = root.join(folder);
                if base.is_dir() {
                    index_folder(&base, folder, &base, &mut index);
                }
            }
        }
        IndexedLibrary {
            index,
            loaded: RefCell::new(HashMap::new()),
        }
    }
}

impl Library for IndexedLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        let file = self.index.get(path)?;
        if let Some(found) = self.loaded.borrow().get(file) {
            return *found;
        }
        let found = leaked_text(file);
        self.loaded.borrow_mut().insert(file.clone(), found);
        found
    }
}

pub fn shadow_texts(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("dat"))
            {
                if let Ok(bytes) = fs::read(&path) {
                    out.push(String::from_utf8_lossy(&bytes).into_owned());
                }
            }
        }
    }
    out
}

pub const PART_FOLDER: &str = "parts";
pub const PART_EXTENSION: &str = ".dat";

pub struct DirectoryLibrary {
    files: HashMap<String, PathBuf>,
    read: RefCell<HashMap<String, Option<&'static str>>>,
}

impl DirectoryLibrary {
    pub fn new(root: &Path) -> Result<Self, String> {
        let mut files = HashMap::new();
        let mut folders = vec![root.to_path_buf()];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))? {
                let path = entry.map_err(|e| e.to_string())?.path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                let key = path
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_lowercase();
                files.entry(key).or_insert(path);
            }
        }
        Ok(DirectoryLibrary {
            files,
            read: RefCell::new(HashMap::new()),
        })
    }
}

impl Library for DirectoryLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(&text) = self.read.borrow().get(path) {
            return text;
        }
        let text = self.files.get(path).and_then(|file| leaked_text(file));
        self.read.borrow_mut().insert(path.to_string(), text);
        text
    }
}

pub fn library_parts(library: &DirectoryLibrary) -> Vec<String> {
    let prefix = format!("{PART_FOLDER}/");
    let mut parts: Vec<String> = library
        .files
        .keys()
        .filter_map(|path| path.strip_prefix(&prefix))
        .filter(|name| !name.contains('/') && name.ends_with(PART_EXTENSION))
        .map(str::to_string)
        .collect();
    parts.sort();
    parts
}

pub fn strings(palette: &serde_json::Value, key: &str) -> Result<Vec<String>, String> {
    palette[key]
        .as_array()
        .ok_or(format!("palette.{key} must be an array"))?
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_string)
                .ok_or(format!("palette.{key} holds a non-string"))
        })
        .collect()
}

pub fn read_json(path: &Path) -> Result<serde_json::Value, String> {
    let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn read_section_vocabulary(path: &Path) -> Result<SectionVocabulary, String> {
    SectionVocabulary::from_json(&read_json(path)?).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn stem(reference: &str) -> String {
    reference.trim_end_matches(".dat").replace('/', "-")
}

const FLEXIBLE_DONORS: &str = include_str!("../flexible-donors.json");
const MALFORMED_DONOR: &str = "flexible-donors.json donor is malformed";
const VERIFIED: &str = "verified";

pub fn flexible_donors() -> &'static FlexibleDonors {
    static TABLE: OnceLock<FlexibleDonors> = OnceLock::new();
    TABLE.get_or_init(|| read_flexible_donors(FLEXIBLE_DONORS))
}

fn read_flexible_donors(text: &str) -> FlexibleDonors {
    let table: serde_json::Value =
        serde_json::from_str(text).expect("flexible-donors.json is JSON");
    let strings = |key: &str| -> Vec<String> {
        table[key]
            .as_array()
            .expect("flexible-donors.json lists names")
            .iter()
            .map(|v| {
                v.as_str()
                    .expect("flexible-donors.json names are strings")
                    .to_string()
            })
            .collect()
    };
    let matrix = |value: &serde_json::Value| -> [f64; 12] {
        value
            .as_array()
            .expect(MALFORMED_DONOR)
            .iter()
            .map(|v| v.as_f64().expect(MALFORMED_DONOR))
            .collect::<Vec<_>>()
            .try_into()
            .expect(MALFORMED_DONOR)
    };
    let donors = table["donors"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| {
            let donor_y = entry["donorY"].as_array().expect(MALFORMED_DONOR);
            FlexibleDonor {
                donor: entry["donor"].as_str().expect(MALFORMED_DONOR).to_string(),
                pieces: entry["pieces"]
                    .as_array()
                    .expect(MALFORMED_DONOR)
                    .iter()
                    .map(|piece| DonorPiece {
                        part: piece["part"].as_str().expect(MALFORMED_DONOR).to_string(),
                        placement: Affine {
                            m: matrix(&piece["placement"]),
                        },
                        inverted: piece["inverted"].as_bool().expect(MALFORMED_DONOR),
                    })
                    .collect(),
                donor_from: donor_y
                    .first()
                    .and_then(|v| v.as_f64())
                    .expect(MALFORMED_DONOR),
                donor_to: donor_y
                    .get(1)
                    .and_then(|v| v.as_f64())
                    .expect(MALFORMED_DONOR),
                provenance: entry["provenance"]
                    .as_str()
                    .expect(MALFORMED_DONOR)
                    .to_string(),
                unverified: entry["status"].as_str() != Some(VERIFIED),
            }
        })
        .collect();
    FlexibleDonors {
        donors,
        fallback_primitives: strings("fallbackPrimitives"),
        private_donor_prefixes: strings("privateDonorPrefixes"),
    }
}
