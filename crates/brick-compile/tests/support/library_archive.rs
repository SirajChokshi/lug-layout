use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{sink, Read};
use std::path::{Path, PathBuf};

use miniz_oxide::inflate::stream::{inflate, InflateState};
use miniz_oxide::{DataFormat, MZFlush, MZStatus};

const TAR_BLOCK: usize = 512;
const GZIP_MAGIC: [u8; 3] = [0x1f, 0x8b, 8];
const GZIP_HEADER_LEN: usize = 10;
const GZIP_HEADER_CRC: u8 = 2;
const GZIP_EXTRA: u8 = 4;
const GZIP_NAME: u8 = 8;
const GZIP_COMMENT: u8 = 16;
const INFLATE_CHUNK: usize = 1 << 20;

struct Gunzip {
    compressed: Vec<u8>,
    at: usize,
    state: Box<InflateState>,
    out: Vec<u8>,
    start: usize,
    end: usize,
    done: bool,
}

impl Gunzip {
    fn open(path: &Path) -> Gunzip {
        let compressed = fs::read(path).unwrap_or_else(|e| {
            panic!(
                "{} is a pinned input; run `pnpm --filter @brr/asset-pipeline restore-ldraw`: {e}",
                path.display()
            )
        });
        let at = gzip_body_start(&compressed);
        Gunzip {
            compressed,
            at,
            state: InflateState::new_boxed(DataFormat::Raw),
            out: vec![0; INFLATE_CHUNK],
            start: 0,
            end: 0,
            done: false,
        }
    }
}

fn gzip_body_start(bytes: &[u8]) -> usize {
    assert!(bytes.starts_with(&GZIP_MAGIC), "a gzip stream");
    let flags = bytes[3];
    let mut at = GZIP_HEADER_LEN;
    if flags & GZIP_EXTRA != 0 {
        at += 2 + usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    }
    for field in [GZIP_NAME, GZIP_COMMENT] {
        if flags & field != 0 {
            at += bytes[at..]
                .iter()
                .position(|byte| *byte == 0)
                .expect("a terminated field")
                + 1;
        }
    }
    if flags & GZIP_HEADER_CRC != 0 {
        at += 2;
    }
    at
}

impl Read for Gunzip {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        while self.start == self.end && !self.done {
            let result = inflate(
                &mut self.state,
                &self.compressed[self.at..],
                &mut self.out,
                MZFlush::None,
            );
            self.at += result.bytes_consumed;
            self.start = 0;
            self.end = result.bytes_written;
            match result.status {
                Ok(MZStatus::StreamEnd) => self.done = true,
                Ok(_) => {}
                Err(error) => return Err(std::io::Error::other(format!("{error:?}"))),
            }
            if result.bytes_consumed == 0 && result.bytes_written == 0 {
                self.done = true;
            }
        }
        let count = buffer.len().min(self.end - self.start);
        buffer[..count].copy_from_slice(&self.out[self.start..self.start + count]);
        self.start += count;
        Ok(count)
    }
}

fn tar_text(field: &[u8]) -> String {
    let end = field
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

fn tar_size(header: &[u8; TAR_BLOCK]) -> usize {
    let digits = tar_text(&header[124..136]);
    usize::from_str_radix(digits.trim(), 8).expect("an octal tar size")
}

fn tar_name(header: &[u8; TAR_BLOCK]) -> String {
    let name = tar_text(&header[0..100]);
    let prefix = tar_text(&header[345..500]);
    if prefix.is_empty() {
        name
    } else {
        format!("{prefix}/{name}")
    }
}

fn pax_path(records: &[u8]) -> Option<String> {
    String::from_utf8_lossy(records).lines().find_map(|record| {
        record
            .split_once(" path=")
            .map(|(_, path)| path.to_string())
    })
}

fn each_archive_file(archive: &Path, mut visit: impl FnMut(&str, Option<String>) -> bool) {
    let mut reader = Gunzip::open(archive);
    let mut header = [0u8; TAR_BLOCK];
    let mut long_name: Option<String> = None;
    while reader.read_exact(&mut header).is_ok() && header.iter().any(|byte| *byte != 0) {
        let size = tar_size(&header);
        let padded = size.div_ceil(TAR_BLOCK) * TAR_BLOCK;
        let kind = header[156];
        let name = long_name.take().unwrap_or_else(|| tar_name(&header));
        let regular = kind == b'0' || kind == 0;
        if kind == b'x' || (regular && visit(&name, None)) {
            let mut body = vec![0; padded];
            reader.read_exact(&mut body).expect("a whole tar member");
            body.truncate(size);
            if kind == b'x' {
                long_name = pax_path(&body);
            } else {
                visit(&name, Some(String::from_utf8_lossy(&body).into_owned()));
            }
        } else {
            let skipped = std::io::copy(&mut (&mut reader).take(padded as u64), &mut sink())
                .expect("a skippable tar member");
            assert_eq!(skipped, padded as u64, "{name} is whole");
        }
    }
}

pub fn references(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            (fields.first() == Some(&"1") && fields.len() >= 15)
                .then(|| fields[14..].join(" ").replace('\\', "/").to_lowercase())
        })
        .collect()
}

pub fn search_paths(name: &str) -> [String; 2] {
    [format!("parts/{name}"), format!("p/{name}")]
}

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

pub struct Archive {
    file: PathBuf,
    root: String,
}

impl Archive {
    pub fn pinned(catalog: &str) -> Archive {
        let lock: serde_json::Value = serde_json::from_slice(
            &fs::read(repo("tools/asset-pipeline/ldraw.lock.json")).expect("the LDraw lock reads"),
        )
        .expect("the LDraw lock parses");
        let pinned = &lock["catalog"][catalog];
        let file = pinned["files"]
            .as_object()
            .and_then(|files| files.keys().next())
            .unwrap_or_else(|| panic!("the lock pins the {catalog} archive"));
        let root = pinned["source"]["root"].as_str().unwrap_or_default();
        Archive {
            file: repo(".cache/catalog").join(catalog).join(file),
            root: if root.is_empty() {
                String::new()
            } else {
                format!("{root}/")
            },
        }
    }

    fn each_file(&self, mut visit: impl FnMut(&str, Option<String>) -> bool) {
        each_archive_file(&self.file, |member, text| {
            match member
                .split_once('/')
                .and_then(|(_, inside)| inside.strip_prefix(self.root.as_str()))
            {
                Some(path) => visit(&path.to_lowercase(), text),
                None => false,
            }
        });
    }

    pub fn add_closure(
        &self,
        files: &mut HashMap<String, String>,
        parts: &[String],
    ) -> Vec<String> {
        let mut names: Vec<String> = parts.iter().map(|part| part.to_lowercase()).collect();
        loop {
            let mut seen: HashSet<String> = HashSet::new();
            let mut unresolved = Vec::new();
            while let Some(name) = names.pop() {
                if !seen.insert(name.clone()) {
                    continue;
                }
                match search_paths(&name).iter().find_map(|path| files.get(path)) {
                    Some(text) => names.extend(references(text)),
                    None => unresolved.push(name),
                }
            }
            if unresolved.is_empty() {
                return unresolved;
            }
            let mut wanted: HashSet<String> = unresolved
                .iter()
                .flat_map(|name| search_paths(name))
                .collect();
            let mut fetched = 0;
            self.each_file(|path, text| match text {
                None => wanted.contains(path) && !files.contains_key(path),
                Some(text) => {
                    for name in references(&text) {
                        wanted.extend(search_paths(&name));
                    }
                    files.insert(path.to_string(), text);
                    fetched += 1;
                    true
                }
            });
            if fetched == 0 {
                unresolved.sort();
                return unresolved;
            }
            names = unresolved;
            names.extend(seen);
        }
    }
}
