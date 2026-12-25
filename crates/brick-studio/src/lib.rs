#![doc = include_str!("../README.md")]

pub mod zip;

use std::collections::BTreeMap;

use brick_outcome::{Code, Reason, Remedy, COPY_AGAIN};
use brick_plugin::PluginId;
use serde_json::Value;

use crate::zip::{ZipArchive, ZipError};
use brick_ldraw::ldraw::{self, normalize_reference, Line};

pub const STUDIO: PluginId = PluginId::new("brick-studio");
pub const EMPTY: Code = Code::new(STUDIO, "empty");
pub const INCOMPLETE: Code = Code::new(STUDIO, "incomplete");
pub const LDRAW_TEXT: Code = Code::new(STUDIO, "ldraw-text");
pub const NOT_STUDIO: Code = Code::new(STUDIO, "not-studio");
pub const DAMAGED: Code = Code::new(STUDIO, "damaged");
pub const UNSUPPORTED_ZIP: Code = Code::new(STUDIO, "unsupported-zip");
pub const ENCRYPTED: Code = Code::new(STUDIO, "encrypted");
pub const NO_MODEL: Code = Code::new(STUDIO, "no-model");
pub const RESAVE: Code = Code::new(STUDIO, "resave");
pub const IMPORT_AS_LDRAW: Code = Code::new(STUDIO, "import-as-ldraw");

const ZIP_LOCAL_HEADER: &[u8] = b"PK\x03\x04";

pub const MODEL_ENTRIES: [&str; 2] = ["modelv2.ldr", "model.ldr"];
const METADATA_ENTRY: &str = "model2.ldr";
const INFO_ENTRY: &str = ".info";
const CUSTOM_PARTS_DIRECTORY: &str = "customparts/";
const CUSTOM_LIBRARY_DIRECTORIES: [&str; 2] = ["parts/", "p/"];
const PART_FILE_EXTENSION: &str = ".dat";
const STUDIO_PART_LINE: &str = "11";
const STUDIO_ONLY_FIELDS: usize = 3;
const STUDIO_PART_MIN_TOKENS: usize = 18;
const BYTE_ORDER_MARK: char = '\u{feff}';
const FILE_META: &str = "0 FILE ";
const BRICKLINK_ITEM_META: &str = "BL_Item_No";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StudioArchive {
    pub entry: String,
    pub ldraw: String,
    pub studio_version: Option<String>,
    pub converted_lines: usize,
    pub unconverted_lines: Vec<usize>,
    pub bricklink_ids: BTreeMap<String, String>,
    pub custom_parts: Vec<String>,
    pub custom_files: Vec<CustomFile>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CustomFile {
    pub name: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StudioError {
    Empty,
    Incomplete,
    LdrawText,
    NotZip(ZipError),
    Encrypted,
    NoModel { entries: Vec<String> },
}

impl StudioError {
    pub fn reason(&self) -> Reason {
        match self {
            StudioError::Empty => Reason::new(EMPTY).remedied(Remedy::new(COPY_AGAIN)),
            StudioError::Incomplete => Reason::new(INCOMPLETE).remedied(Remedy::new(COPY_AGAIN)),
            StudioError::LdrawText => {
                Reason::new(LDRAW_TEXT).remedied(Remedy::new(IMPORT_AS_LDRAW))
            }
            StudioError::NotZip(ZipError::NotZip) => Reason::new(NOT_STUDIO),
            StudioError::NotZip(ZipError::Zip64 | ZipError::UnsupportedMethod { .. }) => {
                Reason::new(UNSUPPORTED_ZIP).remedied(Remedy::new(RESAVE))
            }
            StudioError::NotZip(_) => Reason::new(DAMAGED).remedied(Remedy::new(COPY_AGAIN)),
            StudioError::Encrypted => Reason::new(ENCRYPTED).remedied(Remedy::new(RESAVE)),
            StudioError::NoModel { .. } => Reason::new(NO_MODEL).remedied(Remedy::new(RESAVE)),
        }
    }

    fn unreadable(bytes: &[u8], error: ZipError) -> StudioError {
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return StudioError::Empty;
        }
        if error == ZipError::Zip64 {
            return StudioError::NotZip(error);
        }
        if error == ZipError::Truncated || bytes.starts_with(ZIP_LOCAL_HEADER) {
            return StudioError::Incomplete;
        }
        if error == ZipError::NotZip && is_ldraw_text(bytes) {
            return StudioError::LdrawText;
        }
        StudioError::NotZip(error)
    }
}

fn is_ldraw_text(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok_and(|source| {
        ldraw::parse(source).lines.iter().any(|line| {
            matches!(
                line,
                Line::Subfile { .. } | Line::Triangle { .. } | Line::Quad { .. }
            )
        })
    })
}

impl std::fmt::Display for StudioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StudioError::Empty => write!(f, "the .io file is empty"),
            StudioError::Incomplete => write!(f, "the .io file's ZIP archive is incomplete"),
            StudioError::LdrawText => write!(f, "the file is LDraw text, not a Studio .io archive"),
            StudioError::NotZip(error) => write!(f, "not a readable Studio .io file: {error}"),
            StudioError::Encrypted => write!(
                f,
                "this .io file is an encrypted archive written by an older Studio; open it in a current Studio, save it again, and import the new file"
            ),
            StudioError::NoModel { entries } => write!(
                f,
                "the .io file has no {} (entries: {})",
                MODEL_ENTRIES.join(" or "),
                entries.join(", ")
            ),
        }
    }
}

fn text(bytes: &[u8]) -> String {
    let decoded = String::from_utf8_lossy(bytes);
    decoded
        .strip_prefix(BYTE_ORDER_MARK)
        .unwrap_or(&decoded)
        .to_string()
}

pub fn standard_line(line: &str) -> Option<String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.first() != Some(&STUDIO_PART_LINE) || tokens.len() < STUDIO_PART_MIN_TOKENS {
        return None;
    }
    let mut out = vec!["1", tokens[1]];
    out.extend(&tokens[2 + STUDIO_ONLY_FIELDS..]);
    Some(out.join(" "))
}

fn to_standard_ldraw(source: &str) -> (String, usize, Vec<usize>) {
    let mut out = String::with_capacity(source.len());
    let mut converted = 0;
    let mut unconverted = Vec::new();
    for (index, line) in source.lines().enumerate() {
        match standard_line(line) {
            Some(standard) => {
                converted += 1;
                out.push_str(&standard);
            }
            None => {
                if line.split_whitespace().next() == Some(STUDIO_PART_LINE) {
                    unconverted.push(index + 1);
                }
                out.push_str(line);
            }
        }
        out.push('\n');
    }
    (out, converted, unconverted)
}

fn bricklink_ids(metadata: &str) -> BTreeMap<String, String> {
    let mut ids = BTreeMap::new();
    let mut section: Option<String> = None;
    for line in metadata.lines() {
        if let Some(name) = line.strip_prefix(FILE_META) {
            section = Some(normalize_reference(name));
            continue;
        }
        let mut tokens = line.split_whitespace();
        if tokens.next() != Some("0") || tokens.next() != Some(BRICKLINK_ITEM_META) {
            continue;
        }
        if let (Some(name), Some(id)) = (&section, tokens.next()) {
            ids.insert(name.clone(), id.to_lowercase());
        }
    }
    ids
}

fn custom_parts(archive: &ZipArchive) -> Vec<String> {
    let mut parts: Vec<String> = archive
        .entries()
        .iter()
        .filter_map(|entry| {
            let name = entry.name.to_lowercase();
            let file = name.strip_prefix(CUSTOM_PARTS_DIRECTORY)?;
            (!file.contains('/') && file.ends_with(PART_FILE_EXTENSION)).then(|| file.to_string())
        })
        .collect();
    parts.sort();
    parts
}

fn custom_reference(entry_name: &str) -> Option<String> {
    let name = entry_name.to_lowercase();
    let file = name.strip_prefix(CUSTOM_PARTS_DIRECTORY)?;
    if !file.ends_with(PART_FILE_EXTENSION) {
        return None;
    }
    let reference = CUSTOM_LIBRARY_DIRECTORIES
        .iter()
        .find_map(|directory| file.strip_prefix(directory))
        .unwrap_or(file);
    Some(normalize_reference(reference))
}

fn custom_files(archive: &ZipArchive) -> Result<Vec<CustomFile>, StudioError> {
    let mut files: BTreeMap<String, CustomFile> = BTreeMap::new();
    for entry in archive.entries() {
        let Some(name) = custom_reference(&entry.name) else {
            continue;
        };
        let text = text(&archive.read(&entry.name).map_err(StudioError::NotZip)?);
        files
            .entry(name.clone())
            .or_insert(CustomFile { name, text });
    }
    Ok(files.into_values().collect())
}

fn studio_version(archive: &ZipArchive) -> Option<String> {
    let info: Value = serde_json::from_str(&text(&archive.read(INFO_ENTRY).ok()?)).ok()?;
    info["version"].as_str().map(str::to_string)
}

pub fn read_io(bytes: &[u8]) -> Result<StudioArchive, StudioError> {
    let archive =
        ZipArchive::parse(bytes).map_err(|error| StudioError::unreadable(bytes, error))?;
    if archive.entries().iter().any(|entry| entry.encrypted) {
        return Err(StudioError::Encrypted);
    }
    let entry = MODEL_ENTRIES
        .iter()
        .find_map(|name| archive.entry(name))
        .ok_or_else(|| StudioError::NoModel {
            entries: archive.entries().iter().map(|e| e.name.clone()).collect(),
        })?;
    let source = text(&archive.read(&entry.name).map_err(StudioError::NotZip)?);
    let (ldraw, converted_lines, unconverted_lines) = to_standard_ldraw(&source);
    let metadata = archive
        .read(METADATA_ENTRY)
        .map(|bytes| text(&bytes))
        .unwrap_or_default();
    Ok(StudioArchive {
        entry: entry.name.clone(),
        ldraw,
        studio_version: studio_version(&archive),
        converted_lines,
        unconverted_lines,
        bricklink_ids: bricklink_ids(&metadata),
        custom_parts: custom_parts(&archive),
        custom_files: custom_files(&archive)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use miniz_oxide::deflate::compress_to_vec;

    const ENCRYPTED_FLAG: u16 = 1;
    const DEFLATED: u16 = 8;

    fn archive(files: &[(&str, &str)], flags: u16) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, body) in files {
            let data = compress_to_vec(body.as_bytes(), 6);
            let offset = u32::try_from(out.len()).unwrap();
            let sizes = [data.len(), body.len()].map(|n| u32::try_from(n).unwrap());
            let name_length = u16::try_from(name.len()).unwrap();
            out.extend(0x0403_4b50u32.to_le_bytes());
            out.extend([20, 0]);
            out.extend(flags.to_le_bytes());
            out.extend(DEFLATED.to_le_bytes());
            out.extend([0; 8]);
            out.extend(sizes[0].to_le_bytes());
            out.extend(sizes[1].to_le_bytes());
            out.extend(name_length.to_le_bytes());
            out.extend([0, 0]);
            out.extend(name.as_bytes());
            out.extend(&data);
            central.extend(0x0201_4b50u32.to_le_bytes());
            central.extend([20, 0, 20, 0]);
            central.extend(flags.to_le_bytes());
            central.extend(DEFLATED.to_le_bytes());
            central.extend([0; 8]);
            central.extend(sizes[0].to_le_bytes());
            central.extend(sizes[1].to_le_bytes());
            central.extend(name_length.to_le_bytes());
            central.extend([0; 12]);
            central.extend(offset.to_le_bytes());
            central.extend(name.as_bytes());
        }
        let directory_offset = u32::try_from(out.len()).unwrap();
        let count = u16::try_from(files.len()).unwrap();
        let directory_size = u32::try_from(central.len()).unwrap();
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

    const MODELV2: &str = "\u{feff}0 FILE m.io\n11 15 3 False 0 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 60219.dat\n11 4 9 True 0 1 2 3 1 0 0 0 1 0 0 0 1 Left Wing\n";
    const MODEL2: &str = "0 FILE 4079b.dat\n0 Name:  4079b\n0 BL_Item_No 4079b\n0 FILE 3001.dat\n0 BL_Item_No 3001\n";

    #[test]
    fn studio_part_lines_become_standard_lines_with_studio_fields_dropped() {
        let read = read_io(&archive(
            &[("modelv2.ldr", MODELV2), ("model2.ldr", MODEL2)],
            0,
        ))
        .unwrap();
        assert_eq!(read.entry, "modelv2.ldr");
        assert_eq!(
            read.ldraw,
            "0 FILE m.io\n1 15 -597.7588 -94.99998 -262.0742 0 0 -1 0 1 0 1 0 0 60219.dat\n1 4 1 2 3 1 0 0 0 1 0 0 0 1 Left Wing\n"
        );
        assert_eq!(read.converted_lines, 2);
        assert_eq!(
            read.bricklink_ids.get("4079b.dat").map(String::as_str),
            Some("4079b")
        );
    }

    #[test]
    fn falls_back_to_model_ldr_and_lists_custom_parts() {
        let read = read_io(&archive(
            &[
                ("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 legleft.dat\n"),
                ("CustomParts/legLeft.dat", "0 custom\n"),
                ("CustomParts/s/legs01.dat", "0 sub\n"),
                ("CustomParts/connectivity/legleft.conn", "x"),
            ],
            0,
        ))
        .unwrap();
        assert_eq!(read.entry, "model.ldr");
        assert_eq!(read.converted_lines, 0);
        assert_eq!(read.custom_parts, vec!["legleft.dat".to_string()]);
        assert_eq!(
            read.custom_files,
            vec![
                CustomFile {
                    name: "legleft.dat".to_string(),
                    text: "0 custom\n".to_string()
                },
                CustomFile {
                    name: "s/legs01.dat".to_string(),
                    text: "0 sub\n".to_string()
                },
            ]
        );
    }

    #[test]
    fn encrypted_archives_are_rejected_before_any_entry_is_read() {
        let error = read_io(&archive(&[("model.ldr", "0 x\n")], ENCRYPTED_FLAG)).unwrap_err();
        assert_eq!(error, StudioError::Encrypted);
        assert!(error.to_string().contains("save it again"));
    }

    #[test]
    fn archives_without_a_model_entry_name_what_they_hold() {
        let error = read_io(&archive(&[("thumbnail.png", "png")], 0)).unwrap_err();
        assert_eq!(
            error,
            StudioError::NoModel {
                entries: vec!["thumbnail.png".to_string()]
            }
        );
        assert!(matches!(
            read_io(b"0 FILE plain.ldr\n"),
            Err(StudioError::NotZip(ZipError::NotZip))
        ));
    }

    #[test]
    fn a_damaged_entry_asks_for_a_new_copy_and_an_archive_without_a_model_asks_for_a_resave() {
        let mut damaged = archive(
            &[("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n")],
            0,
        );
        let first_data_byte = 30 + "model.ldr".len();
        damaged[first_data_byte] = 0xff;
        let without_model = archive(&[("thumbnail.png", "png")], 0);
        assert_eq!(
            [damaged, without_model].map(|bytes| read_io(&bytes).unwrap_err().reason()),
            [
                Reason::new(DAMAGED).remedied(Remedy::new(COPY_AGAIN)),
                Reason::new(NO_MODEL).remedied(Remedy::new(RESAVE)),
            ]
        );
    }

    #[test]
    fn a_whole_archive_in_a_zip_form_we_do_not_read_asks_for_a_resave() {
        let whole = archive(
            &[("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n")],
            0,
        );
        let mut zip64 = whole.clone();
        let directory_offset = zip64.len() - 6;
        zip64[directory_offset..directory_offset + 4].fill(0xff);
        let mut unknown_method = whole;
        let directory = unknown_method
            .windows(4)
            .position(|bytes| bytes == 0x0201_4b50u32.to_le_bytes())
            .unwrap();
        unknown_method[directory + 10] = 93;
        assert_eq!(
            [zip64, unknown_method].map(|bytes| read_io(&bytes).unwrap_err().reason()),
            [
                Reason::new(UNSUPPORTED_ZIP).remedied(Remedy::new(RESAVE)),
                Reason::new(UNSUPPORTED_ZIP).remedied(Remedy::new(RESAVE)),
            ]
        );
    }

    #[test]
    fn unreadable_files_say_whether_they_are_empty_cut_short_ldraw_text_or_something_else() {
        let whole = archive(
            &[("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n")],
            0,
        );
        let cut = &whole[..whole.len() / 2];
        let errors = [
            &b""[..],
            b"  \n",
            cut,
            b"0 FILE main.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
            b"Milk 2L\nEggs\n",
        ]
        .map(|bytes| read_io(bytes).unwrap_err().reason().code().to_string());
        assert_eq!(
            errors,
            [
                "brick-studio:empty",
                "brick-studio:empty",
                "brick-studio:incomplete",
                "brick-studio:ldraw-text",
                "brick-studio:not-studio",
            ]
        );
    }
}
