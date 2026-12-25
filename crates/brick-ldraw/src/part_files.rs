use std::collections::{HashSet, VecDeque};

use crate::ldraw::{header_of, normalize_reference, subfile_reference};
use crate::model::split_sections;

const LIGHT_BLUISH_GREY: u32 = 71;
const IDENTITY_AT_ORIGIN: &str = "0 0 0 1 0 0 0 1 0 0 0 1";
const DRAWING_LINE_KINDS: [&str; 5] = ["1", "2", "3", "4", "5"];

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
    stated_name: Option<String>,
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

fn part_name(name: &str) -> String {
    normalize_reference(&name.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn draws(text: &str) -> bool {
    text.lines().any(|line| {
        line.split_whitespace()
            .next()
            .is_some_and(|kind| DRAWING_LINE_KINDS.contains(&kind))
    })
}

fn references(text: &str) -> impl Iterator<Item = String> + '_ {
    text.lines().filter_map(subfile_reference)
}

fn section(name: &str, body: &str) -> String {
    format!("0 FILE {name}\n{}\n", body.trim_end_matches(['\r', '\n']))
}

impl<'a> PartFile<'a> {
    fn read(from: usize, file: &'a ChosenFile) -> Self {
        let mut all = sections(&file.text).into_iter();
        let body = all.next().map(|main| main.body).unwrap_or_default();
        let stated = part_name(&header_of(&body).name);
        PartFile {
            from,
            file,
            name: part_name(&file.name),
            stated_name: (!stated.is_empty()).then_some(stated),
            body,
            inner: all.collect(),
        }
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
        .find(|part| part.name == reference)
        .or_else(|| {
            parts
                .iter()
                .find(|part| part.stated_name.as_deref() == Some(reference))
        })
}

fn with_parts(model: &str, text: &str, parts: &[PartFile]) -> Embedded {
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
        let Some(part) = part_named(parts, &reference) else {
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
    with_parts(&model, &placed, parts)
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
        .filter(|(_, file)| file.part && draws(&file.text))
        .map(|(from, file)| PartFile::read(from, file))
        .collect();
    let part_indices: HashSet<usize> = parts.iter().map(|part| part.from).collect();
    let mut used = HashSet::new();
    let mut assembled = Vec::new();
    for (from, file) in files.iter().enumerate() {
        if part_indices.contains(&from) {
            continue;
        }
        let embedded = (!file.part).then(|| with_parts(&file.name, &file.text, &parts));
        let text = embedded.and_then(|embedded| {
            used.extend(&embedded.used);
            (!embedded.used.is_empty()).then_some(embedded.text)
        });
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
}
