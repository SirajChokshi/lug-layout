use std::collections::{HashSet, VecDeque};

use crate::ldraw::{header_of, normalize_reference, subfile_reference, Header};
use crate::model::{declares_model, split_sections, PART_FILE_EXTENSION};

const LIGHT_BLUISH_GREY: u32 = 71;
const IDENTITY_AT_ORIGIN: &str = "0 0 0 1 0 0 0 1 0 0 0 1";
const DRAWING_LINE_KINDS: [&str; 5] = ["1", "2", "3", "4", "5"];
const SURFACE_LINE_KINDS: [&str; 2] = ["3", "4"];

pub struct ChosenFile {
    pub name: String,
    pub text: String,
    pub part: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct AssembledFile {
    pub from: usize,
    pub text: Option<String>,
}

struct Section {
    name: String,
    body: String,
}

struct PartFile<'a> {
    from: usize,
    file: &'a ChosenFile,
    name: String,
    foldered_name: Option<String>,
    body: String,
    inner: Vec<Section>,
}

struct Embedded {
    text: String,
    used: HashSet<usize>,
}

fn sections(text: &str) -> Vec<Section> {
    let split = split_sections(text);
    split
        .names
        .into_iter()
        .zip(split.bodies)
        .map(|(name, body)| Section { name, body })
        .collect()
}

fn sections_from_main(text: &str) -> Vec<Section> {
    let mut all = sections(text);
    if matches!(all.as_slice(), [first, _, ..] if first.name.is_empty() && !draws(&first.body)) {
        all.remove(0);
    }
    all
}

fn has_line_of(text: &str, kinds: &[&str]) -> bool {
    text.lines().any(|line| {
        line.split_whitespace()
            .next()
            .is_some_and(|kind| kinds.contains(&kind))
    })
}

fn is_model(main: &Section) -> bool {
    declares_model(&header_of(&main.body)).unwrap_or_else(|| {
        !main.name.is_empty()
            && !main.name.ends_with(PART_FILE_EXTENSION)
            && !has_line_of(&main.body, &SURFACE_LINE_KINDS)
    })
}

fn foldered_name(header: &Header, file_name: &str) -> Option<String> {
    let stated = part_name(&header.name);
    let folder = stated.strip_suffix(file_name)?;
    folder.ends_with('/').then_some(stated)
}

fn part_name(name: &str) -> String {
    normalize_reference(&name.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn draws(text: &str) -> bool {
    has_line_of(text, &DRAWING_LINE_KINDS)
}

fn references(text: &str) -> impl Iterator<Item = String> + '_ {
    text.lines().filter_map(subfile_reference)
}

fn section(name: &str, body: &str) -> String {
    format!("0 FILE {name}\n{}\n", body.trim_end_matches(['\r', '\n']))
}

impl<'a> PartFile<'a> {
    fn read(from: usize, file: &'a ChosenFile) -> Option<Self> {
        if !file.part || !draws(&file.text) {
            return None;
        }
        let mut all = sections_from_main(&file.text).into_iter();
        let main = all.next().filter(|main| !is_model(main))?;
        let name = part_name(&file.name);
        Some(PartFile {
            from,
            file,
            foldered_name: foldered_name(&header_of(&main.body), &name),
            name,
            body: main.body,
            inner: all.collect(),
        })
    }

    fn model_name(&self) -> String {
        let name = &self.file.name;
        format!(
            "{}.ldr",
            name.rsplit_once('.')
                .map_or(name.as_str(), |(stem, _)| stem)
        )
    }
}

fn part_named<'a>(parts: &'a [PartFile<'a>], reference: &str) -> Option<&'a PartFile<'a>> {
    parts
        .iter()
        .find(|part| part.foldered_name.as_deref().unwrap_or(&part.name) == reference)
        .or_else(|| parts.iter().find(|part| part.name == reference))
}

fn with_parts(model: &str, text: &str, placed: Option<&PartFile>, parts: &[PartFile]) -> Embedded {
    let own = sections(text);
    let has_sections = own.iter().any(|section| !section.name.is_empty());
    let mut defined: HashSet<String> = own.into_iter().map(|section| section.name).collect();
    let mut added = String::new();
    let mut used = HashSet::new();
    let mut pending: VecDeque<String> = references(text).collect();
    while let Some(reference) = pending.pop_front() {
        if defined.contains(&reference) {
            continue;
        }
        let Some(part) = placed
            .filter(|part| part.name == reference)
            .or_else(|| part_named(parts, &reference))
        else {
            continue;
        };
        added.push_str(&section(&reference, &part.body));
        defined.insert(reference);
        used.insert(part.from);
        pending.extend(references(&part.file.text));
        for inner in &part.inner {
            if defined.insert(inner.name.clone()) {
                added.push_str(&section(&inner.name, &inner.body));
            }
        }
    }
    let text = if added.is_empty() {
        text.to_string()
    } else if has_sections {
        format!("{}\n{added}", text.trim_end_matches(['\r', '\n']))
    } else {
        format!("{}{added}", section(model, text))
    };
    Embedded { text, used }
}

fn one_part_model(part: &PartFile, parts: &[PartFile]) -> Embedded {
    let model = part.model_name();
    let header = header_of(&part.body);
    let title = if header.title.is_empty() {
        &model
    } else {
        &header.title
    };
    let author = if header.author.is_empty() {
        String::new()
    } else {
        format!("0 Author: {}\n", header.author)
    };
    let placed = format!(
        "0 {title}\n0 Name: {model}\n{author}1 {LIGHT_BLUISH_GREY} {IDENTITY_AT_ORIGIN} {}\n",
        part.name
    );
    with_parts(&model, &placed, Some(part), parts)
}

fn models_of_unused(parts: &[PartFile], used: &HashSet<usize>) -> Vec<AssembledFile> {
    let models: Vec<(usize, Embedded)> = parts
        .iter()
        .filter(|part| !used.contains(&part.from))
        .map(|part| (part.from, one_part_model(part, parts)))
        .collect();
    let used_by_another = |from: usize| {
        models
            .iter()
            .any(|(other, embedded)| *other != from && embedded.used.contains(&from))
    };
    let (inside, outermost): (Vec<_>, Vec<_>) =
        models.iter().partition(|(from, _)| used_by_another(*from));
    let mut covered: HashSet<usize> = HashSet::new();
    let mut kept = Vec::new();
    for (from, embedded) in outermost.into_iter().chain(inside) {
        if covered.contains(from) {
            continue;
        }
        covered.extend(&embedded.used);
        kept.push(AssembledFile {
            from: *from,
            text: Some(embedded.text.clone()),
        });
    }
    kept
}

pub fn assemble_part_files(files: &[ChosenFile]) -> Vec<AssembledFile> {
    let parts: Vec<PartFile> = files
        .iter()
        .enumerate()
        .filter_map(|(from, file)| PartFile::read(from, file))
        .collect();
    let part_indices: HashSet<usize> = parts.iter().map(|part| part.from).collect();
    let mut used = HashSet::new();
    let mut assembled = Vec::new();
    for (from, file) in files.iter().enumerate() {
        if part_indices.contains(&from) {
            continue;
        }
        let embedded = with_parts(&file.name, &file.text, None, &parts);
        used.extend(&embedded.used);
        let text = (!embedded.used.is_empty()).then_some(embedded.text);
        assembled.push(AssembledFile { from, text });
    }
    assembled.extend(models_of_unused(&parts, &used));
    assembled.sort_by_key(|file| file.from);
    assembled
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLACED: &str = "0 0 0 1 0 0 0 1 0 0 0 1";

    fn file(name: &str, text: String) -> ChosenFile {
        ChosenFile {
            name: name.to_string(),
            text,
            part: name.ends_with(".dat"),
        }
    }

    fn names(assembled: &AssembledFile) -> Vec<String> {
        let text = assembled.text.as_deref().unwrap_or_default();
        sections(text).into_iter().map(|s| s.name).collect()
    }

    #[test]
    fn a_chosen_part_goes_into_each_model_that_names_it_and_not_into_one_that_defines_it() {
        let own = format!("0 FILE own.ldr\n1 1 {PLACED} printed.dat\n0 FILE printed.dat\n0 Mine\n");
        let files = [
            file(
                "hut.ldr",
                format!("1 1 {PLACED} Printed.DAT\r\n1 1 {PLACED} printed.dat\r\n"),
            ),
            file("own.mpd", own),
            file(
                "printed.dat",
                format!("0 Printed\n1 16 {PLACED} box5.dat\n"),
            ),
        ];
        let assembled = assemble_part_files(&files);
        assert_eq!(assembled.len(), 2);
        assert_eq!(names(&assembled[0]), ["hut.ldr", "printed.dat"]);
        assert_eq!(
            assembled[1],
            AssembledFile {
                from: 1,
                text: None
            }
        );
    }

    #[test]
    fn a_part_no_model_names_becomes_a_model_with_the_parts_it_is_built_from() {
        let files = [
            file(
                "half.dat",
                format!("0 Half\n0 Name: s\\half.dat\n1 16 {PLACED} stud.dat\n"),
            ),
            file(
                "My Tower.dat",
                format!("0 Tower\n0 Name: x.dat\n0 Author: Builder\n1 16 {PLACED} s\\half.dat\n"),
            ),
        ];
        let assembled = assemble_part_files(&files);
        assert_eq!(assembled.len(), 1);
        assert_eq!(assembled[0].from, 1);
        assert_eq!(
            names(&assembled[0]),
            ["my tower.ldr", "my tower.dat", "s/half.dat"]
        );
        let text = assembled[0].text.as_deref().unwrap_or_default();
        assert!(
            text.contains("0 Tower\n0 Name: My Tower.ldr\n0 Author: Builder\n"),
            "{text}"
        );
    }

    #[test]
    fn parts_naming_each_other_stay_reachable_and_a_file_that_draws_nothing_passes_through() {
        let files = [
            file("a.dat", format!("1 16 {PLACED} b.dat\n")),
            file("b.dat", format!("1 16 {PLACED} a.dat\n")),
            file("notes.dat", "solid ascii stl\n".to_string()),
        ];
        let assembled = assemble_part_files(&files);
        assert_eq!(assembled.len(), 2);
        assert_eq!(names(&assembled[0]), ["a.ldr", "a.dat", "b.dat"]);
        assert_eq!(
            assembled[1],
            AssembledFile {
                from: 2,
                text: None
            }
        );
    }

    #[test]
    fn a_chosen_part_keeps_its_own_shape_when_another_file_shares_its_name_or_it_opens_with_a_comment(
    ) {
        let files = [
            file("Hut.dat", "0 First\n3 16 first\n".to_string()),
            file(
                "hut.dat",
                "0 // saved twice\n0 FILE hut.dat\n0 Second\n3 16 second\n".to_string(),
            ),
        ]
        .map(|file| ChosenFile { part: true, ..file });
        let bodies: Vec<String> = assemble_part_files(&files)
            .into_iter()
            .flat_map(|model| sections(&model.text.unwrap_or_default()))
            .filter(|section| section.name == "hut.dat")
            .map(|section| section.body)
            .collect();
        assert_eq!(bodies, ["0 First\n3 16 first\n", "0 Second\n3 16 second\n"]);
    }

    #[test]
    fn a_part_copied_with_the_old_name_in_its_header_never_replaces_the_part_a_model_places() {
        let files = [
            file("hut.ldr", format!("1 1 {PLACED} 3001.dat\n")),
            file(
                "my brick.dat",
                "0 Mine\n0 Name: 3001.dat\n3 16 mine\n".to_string(),
            ),
        ];
        let assembled = assemble_part_files(&files);
        assert_eq!(assembled[0].text, None);
        assert_eq!(names(&assembled[1]), ["my brick.ldr", "my brick.dat"]);
    }

    #[test]
    fn a_model_saved_as_a_dat_stays_a_model() {
        let files = [
            file(
                "train.dat",
                format!("0 FILE main.ldr\n1 1 {PLACED} train.dat\n0 FILE train.dat\n3 16 a\n"),
            ),
            file(
                "yard.dat",
                format!("0 Yard\n0 !LDRAW_ORG Model\n1 1 {PLACED} shed.dat\n"),
            ),
            file("shed.dat", "0 Shed\n3 16 a\n".to_string()),
        ];
        let assembled = assemble_part_files(&files);
        assert_eq!(assembled.len(), 2);
        assert_eq!(assembled[0].text, None);
        assert_eq!(names(&assembled[1]), ["yard.dat", "shed.dat"]);
    }
}
