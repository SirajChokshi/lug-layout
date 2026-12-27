use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::rc::Rc;

use brick_compile_cli::DirectoryLibrary;
use brick_ldraw::ldraw::LdrawFile;
use brick_ldraw::Library;
use serde_json::{json, Value};

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

pub fn sha256(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut compress = |block: &[u8]| {
        let mut w = [0u32; 64];
        for (i, word) in block.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *x = x.wrapping_add(y);
        }
    };
    let (chunks, rest) = data.as_chunks::<64>();
    for block in chunks {
        compress(block);
    }
    let mut tail = [0u8; 128];
    tail[..rest.len()].copy_from_slice(rest);
    tail[rest.len()] = 0x80;
    let len = if rest.len() < 56 { 64 } else { 128 };
    tail[len - 8..len].copy_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in tail[..len].as_chunks::<64>().0 {
        compress(block);
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[derive(Default)]
struct Trace {
    ids: HashMap<String, usize>,
    paths: Vec<String>,
    hashes: Vec<Option<Value>>,
    marks: Vec<usize>,
    generation: usize,
    current: Vec<usize>,
}

pub struct TrackedLibrary<'a> {
    inner: &'a DirectoryLibrary,
    trace: Option<RefCell<Trace>>,
    parsed: RefCell<HashMap<String, Rc<LdrawFile>>>,
    parsed_lines: std::cell::Cell<usize>,
}

const PARSED_LINE_LIMIT: usize = 200_000;

impl<'a> TrackedLibrary<'a> {
    pub fn new(inner: &'a DirectoryLibrary, tracking: bool) -> Self {
        Self {
            inner,
            trace: tracking.then(|| RefCell::new(Trace::default())),
            parsed: RefCell::new(HashMap::new()),
            parsed_lines: std::cell::Cell::new(0),
        }
    }

    pub fn take_reads(&self) -> Vec<String> {
        let Some(trace) = &self.trace else {
            return Vec::new();
        };
        let mut trace = trace.borrow_mut();
        trace.generation += 1;
        let current = std::mem::take(&mut trace.current);
        let mut paths: Vec<String> = current
            .into_iter()
            .map(|id| trace.paths[id].clone())
            .collect();
        paths.sort();
        paths
    }

    pub fn source_digest(&self, path: &str) -> Value {
        let Some(trace) = &self.trace else {
            return Value::Null;
        };
        let mut trace = trace.borrow_mut();
        let id = intern(&mut trace, path);
        if let Some(hash) = &trace.hashes[id] {
            return hash.clone();
        }
        let hash = self
            .inner
            .source(path)
            .map_or(Value::Null, |text| Value::String(sha256(text.as_bytes())));
        trace.hashes[id] = Some(hash.clone());
        hash
    }
}

fn intern(trace: &mut Trace, path: &str) -> usize {
    if let Some(&id) = trace.ids.get(path) {
        return id;
    }
    let id = trace.paths.len();
    trace.ids.insert(path.to_owned(), id);
    trace.paths.push(path.to_owned());
    trace.hashes.push(None);
    trace.marks.push(0);
    id
}

impl Library for TrackedLibrary<'_> {
    fn source(&self, path: &str) -> Option<&str> {
        if let Some(trace) = &self.trace {
            let mut trace = trace.borrow_mut();
            let id = intern(&mut trace, path);
            let generation = trace.generation + 1;
            if trace.marks[id] != generation {
                trace.marks[id] = generation;
                trace.current.push(id);
            }
        }
        self.inner.source(path)
    }

    fn parsed(&self, path: &str) -> Option<Rc<LdrawFile>> {
        if let Some(file) = self.parsed.borrow().get(path) {
            if self.trace.is_some() {
                self.source(path);
            }
            return Some(Rc::clone(file));
        }
        let file = self.inner.parsed(path)?;
        if self.trace.is_some() {
            self.source(path);
        }
        let lines = file.lines.len() + 1;
        if self.parsed_lines.get() + lines > PARSED_LINE_LIMIT {
            self.parsed.borrow_mut().clear();
            self.parsed_lines.set(0);
        }
        if lines <= PARSED_LINE_LIMIT {
            self.parsed
                .borrow_mut()
                .insert(path.to_owned(), Rc::clone(&file));
            self.parsed_lines.set(self.parsed_lines.get() + lines);
        }
        Some(file)
    }
}

pub const OUTPUT_FIELDS: [&str; 3] = ["record", "glb", "glyph"];

pub struct Previous {
    pub key: String,
    pub root: PathBuf,
    sources: Vec<(String, Value)>,
    pub global: BTreeMap<String, Value>,
    pub parts: serde_json::Map<String, Value>,
}

pub fn read_manifest(path: &Path) -> Option<Value> {
    let bytes = fs::read(path).ok()?;
    let split = bytes.iter().position(|&b| b == b'\n')?;
    let (checksum, body) = (&bytes[..split], &bytes[split + 1..]);
    if checksum != sha256(body).as_bytes() {
        return None;
    }
    serde_json::from_slice(body).ok()
}

impl Previous {
    pub fn load(manifest: &Path, root: &Path, key: &str) -> Self {
        let mut previous = Self {
            key: key.to_owned(),
            root: root.to_owned(),
            sources: Vec::new(),
            global: BTreeMap::new(),
            parts: serde_json::Map::new(),
        };
        let Some(mut value) = read_manifest(manifest) else {
            return previous;
        };
        if value["key"].as_str() != Some(key) {
            return previous;
        }
        let Some(sources) = value["sources"].as_array() else {
            return previous;
        };
        for source in sources {
            let (Some(path), Some(hash)) = (source[0].as_str(), source.get(1)) else {
                return previous;
            };
            previous.sources.push((path.to_owned(), hash.clone()));
        }
        let Some(global) = value["global"].as_array() else {
            return previous;
        };
        for id in global {
            let Some((path, hash)) = id.as_u64().and_then(|i| previous.sources.get(i as usize))
            else {
                return previous;
            };
            previous.global.insert(path.clone(), hash.clone());
        }
        if let Value::Object(parts) = value["parts"].take() {
            previous.parts = parts;
        }
        previous
    }

    pub fn global_matches(&self, library: &TrackedLibrary<'_>, global: &[String]) -> bool {
        self.global.len() == global.len()
            && global
                .iter()
                .all(|path| self.global.get(path) == Some(&library.source_digest(path)))
    }

    pub fn reuse(
        &self,
        library: &TrackedLibrary<'_>,
        reference: &str,
        stem: &str,
        out: &Path,
    ) -> Option<CachedPart> {
        let cached = self.parts.get(reference)?;
        let mut deps = Vec::new();
        for id in cached["deps"].as_array()? {
            let (path, hash) = self.sources.get(id.as_u64()? as usize)?;
            if &library.source_digest(path) != hash {
                return None;
            }
            deps.push(path.clone());
        }
        let entry = cached["entry"].clone();
        if entry["part"].as_str()? != reference || entry["id"].as_str()? != format!("ldraw:{stem}")
        {
            return None;
        }
        let outputs = cached["outputs"].as_array()?;
        let mut restored: Vec<PathBuf> = Vec::new();
        let mut recorded = Vec::new();
        let result = (|| {
            let mut expected = HashSet::new();
            for field in OUTPUT_FIELDS {
                if let Some(file) = entry.get(field) {
                    let file = file.as_str()?;
                    let wanted = match field {
                        "record" => format!("records/{stem}.bin"),
                        "glb" => format!("standard/{stem}.glb"),
                        _ => format!("glyphs/{stem}.glyph"),
                    };
                    if file != wanted {
                        return None;
                    }
                    expected.insert(field);
                }
            }
            if entry.get("failed").is_none()
                && (!expected.contains("record") || !expected.contains("glb"))
            {
                return None;
            }
            for output in outputs {
                let field = output[0].as_str()?;
                let stored = output[1].as_str()?;
                let hash = output[2].as_str()?;
                if !expected.remove(field) || !safe_relative(stored) {
                    return None;
                }
                let source = self.root.join(stored);
                let bytes = fs::read(&source).ok()?;
                if sha256(&bytes) != hash {
                    return None;
                }
                let destination = out.join(entry[field].as_str()?);
                if fs::hard_link(&source, &destination).is_err() {
                    fs::write(&destination, &bytes).ok()?;
                }
                restored.push(destination);
                recorded.push(output.clone());
            }
            expected.is_empty().then_some(())
        })();
        if result.is_none() {
            for path in restored {
                let _ = fs::remove_file(path);
            }
            return None;
        }
        Some(CachedPart {
            entry,
            deps,
            outputs: recorded,
        })
    }
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

pub struct CachedPart {
    pub entry: Value,
    pub deps: Vec<String>,
    pub outputs: Vec<Value>,
}

pub fn record_outputs(entry: &Value, out: &Path) -> Result<Vec<Value>, String> {
    let mut outputs = Vec::new();
    for field in OUTPUT_FIELDS {
        if let Some(file) = entry.get(field).and_then(Value::as_str) {
            let bytes = fs::read(out.join(file)).map_err(|e| format!("{file}: {e}"))?;
            let hash = sha256(&bytes);
            let dot = file.rfind('.').unwrap_or(file.len());
            let stored = format!("{}.{}{}", &file[..dot], &hash[..16], &file[dot..]);
            outputs.push(json!([field, stored, hash]));
        }
    }
    Ok(outputs)
}

pub fn write_manifest(
    path: &Path,
    key: &str,
    source_hashes: &BTreeMap<String, Value>,
    global: &[String],
    parts: Vec<(String, CachedPart)>,
) -> Result<(), String> {
    let mut ids: HashMap<String, usize> = HashMap::new();
    let mut sources: Vec<Value> = Vec::new();
    let mut intern_source = |path: &str| -> usize {
        if let Some(&id) = ids.get(path) {
            return id;
        }
        let id = sources.len();
        ids.insert(path.to_owned(), id);
        sources.push(json!([path, source_hashes[path]]));
        id
    };
    let global: Vec<usize> = global.iter().map(|p| intern_source(p)).collect();
    let mut entries = serde_json::Map::new();
    for (reference, part) in parts {
        let deps: Vec<usize> = part.deps.iter().map(|p| intern_source(p)).collect();
        entries.insert(
            reference,
            json!({
                "deps": deps,
                "entry": part.entry,
                "outputs": part.outputs,
            }),
        );
    }
    let body = serde_json::to_vec(&json!({
        "key": key,
        "sources": sources,
        "global": global,
        "parts": entries,
    }))
    .map_err(|e| e.to_string())?;
    let mut bytes = sha256(&body).into_bytes();
    bytes.push(b'\n');
    bytes.extend(body);
    fs::write(path, bytes).map_err(|e| format!("{}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_standard_vectors() {
        assert_eq!(
            sha256(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256(&[b'a'; 1000]),
            "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"
        );
    }
}
