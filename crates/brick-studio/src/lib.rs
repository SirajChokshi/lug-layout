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
pub const TOO_LARGE: Code = Code::new(STUDIO, "too-large");
pub const RESAVE: Code = Code::new(STUDIO, "resave");
pub const IMPORT_AS_LDRAW: Code = Code::new(STUDIO, "import-as-ldraw");

const ZIP_LOCAL_HEADER: &[u8] = b"PK\x03\x04";

pub const MODEL_ENTRIES: [&str; 2] = ["modelv2.ldr", "model.ldr"];
const METADATA_ENTRY: &str = "model2.ldr";
const INFO_ENTRY: &str = ".info";
const MAX_INFO_BYTES: usize = 1 << 20;
const MAX_MODEL_LINES: usize = 1 << 25;
const MAX_MODEL_LINE_BYTES: usize = 1 << 24;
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
    TooLong,
}

impl StudioError {
    pub fn reason(&self) -> Reason {
        match self {
            StudioError::NotZip(ZipError::TooLarge { .. }) | StudioError::TooLong => {
                Reason::new(TOO_LARGE)
            }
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
            StudioError::TooLong => write!(
                f,
                "the .io file's model and custom parts are too long to hand to the importer"
            ),
        }
    }
}

fn text(archive: &ZipArchive, name: &str) -> Result<String, ZipError> {
    let mut text = archive.read_text(name)?;
    if text.starts_with(BYTE_ORDER_MARK) {
        text.remove(0);
    }
    Ok(text)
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
    let mut out = String::with_capacity(source.len() + 1);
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
        if files.contains_key(&name) {
            continue;
        }
        let text = text(archive, &entry.name).map_err(StudioError::NotZip)?;
        files.insert(name.clone(), CustomFile { name, text });
    }
    Ok(files.into_values().collect())
}

fn studio_version(archive: &ZipArchive) -> Option<String> {
    if archive.entry(INFO_ENTRY)?.unpacked_size() > MAX_INFO_BYTES {
        return None;
    }
    let info: Value = serde_json::from_str(&text(archive, INFO_ENTRY).ok()?).ok()?;
    info["version"].as_str().map(str::to_string)
}

fn has_too_much_to_split(model: &str) -> bool {
    model.lines().count() > MAX_MODEL_LINES
        || model.lines().any(|line| line.len() > MAX_MODEL_LINE_BYTES)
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
    let source = text(&archive, &entry.name).map_err(StudioError::NotZip)?;
    if has_too_much_to_split(&source) {
        return Err(StudioError::TooLong);
    }
    let (ldraw, converted_lines, unconverted_lines) = to_standard_ldraw(&source);
    drop(source);
    let custom_files = custom_files(&archive)?;
    let metadata = text(&archive, METADATA_ENTRY).unwrap_or_default();
    Ok(StudioArchive {
        entry: entry.name.clone(),
        ldraw,
        studio_version: studio_version(&archive),
        converted_lines,
        unconverted_lines,
        bricklink_ids: bricklink_ids(&metadata),
        custom_parts: custom_parts(&archive),
        custom_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zip::MAX_UNPACKED_BYTES;
    use miniz_oxide::deflate::compress_to_vec;

    const ENCRYPTED_FLAG: u16 = 1;
    const DEFLATED: u16 = 8;
    const DIRECTORY_ENTRY: u32 = 0x0201_4b50;
    const UNPACKED_SIZE_IN_DIRECTORY_ENTRY: usize = 24;

    fn say_entry_unpacks_to(archive: &mut [u8], entry: usize, size: usize) {
        let at = archive
            .windows(4)
            .enumerate()
            .filter(|(_, bytes)| *bytes == DIRECTORY_ENTRY.to_le_bytes())
            .nth(entry)
            .map(|(at, _)| at + UNPACKED_SIZE_IN_DIRECTORY_ENTRY)
            .unwrap();
        archive[at..at + 4].copy_from_slice(&u32::try_from(size).unwrap().to_le_bytes());
    }

    fn archive<B: AsRef<[u8]>>(files: &[(&str, B)], flags: u16) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, body) in files {
            let body = body.as_ref();
            let data = compress_to_vec(body, 6);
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
    fn an_archive_that_says_it_unpacks_to_more_than_the_reader_takes_is_refused_before_unpacking() {
        const MODEL: &str = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";
        let mut one_entry = archive(&[("model.ldr", MODEL)], 0);
        say_entry_unpacks_to(&mut one_entry, 0, MAX_UNPACKED_BYTES + 1);
        let mut together = archive(
            &[
                ("model.ldr", MODEL),
                ("CustomParts/a.dat", "0 a\n"),
                ("CustomParts/b.dat", "0 b\n"),
            ],
            0,
        );
        say_entry_unpacks_to(&mut together, 1, MAX_UNPACKED_BYTES / 2);
        say_entry_unpacks_to(&mut together, 2, MAX_UNPACKED_BYTES / 2);
        let errors = [one_entry, together].map(|bytes| read_io(&bytes).unwrap_err());
        assert_eq!(
            errors.clone().map(|error| error.reason()),
            [Reason::new(TOO_LARGE), Reason::new(TOO_LARGE)]
        );
        assert_eq!(
            errors.map(|error| error.to_string()),
            [
                "not a readable Studio .io file: model.ldr: the archive unpacks to more than 512 MiB",
                "not a readable Studio .io file: CustomParts/b.dat: the archive unpacks to more than 512 MiB",
            ]
        );
    }

    #[test]
    fn bricklink_ids_too_large_to_unpack_are_left_out_and_the_model_still_reads() {
        let mut huge_metadata = archive(&[("model.ldr", "0 x\n"), ("model2.ldr", MODEL2)], 0);
        say_entry_unpacks_to(&mut huge_metadata, 1, MAX_UNPACKED_BYTES);
        let read = read_io(&huge_metadata).unwrap();
        assert_eq!(read.ldraw, "0 x\n");
        assert!(read.bricklink_ids.is_empty());
    }

    #[test]
    fn a_custom_part_the_archive_lists_again_is_unpacked_once() {
        let mut listed_twice = archive(
            &[
                ("model.ldr", "0 x\n"),
                ("CustomParts/a.dat", "0 first\n"),
                ("CustomParts/A.DAT", "0 second\n"),
            ],
            0,
        );
        say_entry_unpacks_to(&mut listed_twice, 1, MAX_UNPACKED_BYTES / 2);
        assert_eq!(
            read_io(&listed_twice).unwrap().custom_files,
            vec![CustomFile {
                name: "a.dat".to_string(),
                text: "0 first\n".to_string()
            }]
        );
    }

    #[test]
    fn a_byte_that_is_not_utf_8_counts_as_the_three_it_is_read_as() {
        let mut nearly_full = archive(
            &[
                ("model.ldr", &b"0 x\n"[..]),
                ("CustomParts/a.dat", &[0xff; 3]),
            ],
            0,
        );
        say_entry_unpacks_to(&mut nearly_full, 0, MAX_UNPACKED_BYTES - 9);
        assert_eq!(
            read_io(&nearly_full).unwrap().custom_files[0].text,
            "\u{fffd}\u{fffd}\u{fffd}"
        );
        say_entry_unpacks_to(&mut nearly_full, 0, MAX_UNPACKED_BYTES - 8);
        assert_eq!(
            read_io(&nearly_full).unwrap_err().reason(),
            Reason::new(TOO_LARGE)
        );
    }

    #[test]
    fn a_studio_version_too_large_to_be_one_is_left_out_and_the_model_still_reads() {
        let mut info = archive(
            &[
                ("model.ldr", "0 x\n"),
                (".info", "{\"version\":\"2.1.6_4\",\"total_parts\":3}"),
            ],
            0,
        );
        let versions = [MAX_INFO_BYTES, MAX_INFO_BYTES + 1].map(|size| {
            say_entry_unpacks_to(&mut info, 1, size);
            read_io(&info).unwrap().studio_version
        });
        assert_eq!(versions, [Some("2.1.6_4".to_string()), None]);
    }

    #[test]
    fn a_model_with_more_lines_or_a_longer_line_than_the_importer_can_split_is_refused() {
        let reasons = [
            "\n".repeat(MAX_MODEL_LINES + 1),
            "a".repeat(MAX_MODEL_LINE_BYTES + 1),
        ]
        .map(|model| {
            read_io(&archive(&[("model.ldr", model)], 0))
                .unwrap_err()
                .reason()
        });
        assert_eq!(reasons, [Reason::new(TOO_LARGE), Reason::new(TOO_LARGE)]);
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
