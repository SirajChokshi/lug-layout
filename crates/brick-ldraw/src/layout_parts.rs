use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};

use brick_math::affine::Vec3;
use brick_math::units::{PLATE_LDU, STUD_LDU};
use brick_math::vec3::sub;

use crate::export::{carries_frame_origin, draws_line, file_meta_name, lift_layout_frames};
use crate::ldcad_path::placed_part;
use crate::ldraw::{normalize_file_name, PrintedDecimal};
use crate::model::InlinePart;

const LINE_END: &str = "\n";
const SUBFILE: &str = "1";
const META: &str = "0";
const POSITION_TOKEN: usize = 2;
const REFERENCE_TOKEN: usize = 14;
const STEP_METAS: [&str; 2] = ["STEP", "ROTSTEP"];
const EXCHANGE_META: &str = "BUFEXCHG";
const END_OF_FILE_META: &str = "NOFILE";
const CELL_LDU: [i32; 3] = [STUD_LDU, PLATE_LDU, STUD_LDU];
const UNMOVED: Vec3 = [0.0; 3];

#[derive(Clone, Debug, PartialEq)]
pub struct LayoutPart {
    pub name: String,
    pub text: usize,
    pub line: Option<String>,
    pub moved: Vec3,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LayoutParts {
    pub texts: Vec<String>,
    pub parts: Vec<LayoutPart>,
}

struct Section<'a> {
    name: Option<String>,
    lines: Vec<&'a str>,
}

struct Copy<'a> {
    line: &'a str,
    name: String,
    section: usize,
    metas_before: usize,
    settled_metas_before: usize,
}

#[derive(Clone, Copy)]
struct FirstCopy {
    text: usize,
    cell: Vec3,
}

fn meta_word(line: &str) -> Option<&str> {
    let mut tokens = line.split_whitespace();
    (tokens.next() == Some(META))
        .then(|| tokens.next())
        .flatten()
}

fn is_meta(line: &str, word: &str) -> bool {
    meta_word(line).is_some_and(|found| found.eq_ignore_ascii_case(word))
}

fn only_paces_the_build(line: &str) -> bool {
    match meta_word(line) {
        Some(word) => STEP_METAS
            .iter()
            .any(|step| word.eq_ignore_ascii_case(step)),
        None => matches!(line.trim(), "" | META),
    }
}

fn subfile_name(line: &str) -> Option<String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    (tokens.first() == Some(&SUBFILE) && tokens.len() > REFERENCE_TOKEN)
        .then(|| tokens[REFERENCE_TOKEN..].join(" "))
}

fn sections_of(text: &str) -> Vec<Section<'_>> {
    let mut sections: Vec<Section> = Vec::new();
    let mut ended = false;
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let name = file_meta_name(line).map(|name| normalize_file_name(&name));
        ended &= name.is_none();
        if name.is_some() || sections.is_empty() {
            sections.push(Section {
                name,
                lines: Vec::new(),
            });
        }
        if let Some(section) = sections.last_mut() {
            section.lines.push(if ended { "" } else { line });
        }
        ended |= is_meta(line, END_OF_FILE_META);
    }
    sections
}

fn in_first_cell(token: &str, cell: i32) -> Option<(String, f64)> {
    let printed = PrintedDecimal::parse(token)?;
    let per_ldu = 10i128.checked_pow(printed.scale)?;
    let kept = printed
        .units
        .rem_euclid(per_ldu.checked_mul(i128::from(cell))?);
    let moved = i32::try_from((printed.units - kept) / per_ldu).ok()?;
    let text = if printed.scale == 0 {
        kept.to_string()
    } else {
        format!(
            "{}.{:0digits$}",
            kept / per_ldu,
            kept % per_ldu,
            digits = printed.scale as usize
        )
    };
    Some((text, f64::from(moved)))
}

fn line_in_first_cell(line: &str) -> Option<(String, Vec3)> {
    let mut tokens: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
    let numbers = tokens.get(POSITION_TOKEN..REFERENCE_TOKEN)?;
    if !numbers
        .iter()
        .all(|token| token.parse::<f64>().is_ok_and(f64::is_finite))
    {
        return None;
    }
    let mut moved = UNMOVED;
    for (axis, cell) in CELL_LDU.into_iter().enumerate() {
        let token = tokens.get_mut(POSITION_TOKEN + axis)?;
        (*token, moved[axis]) = in_first_cell(token, cell)?;
    }
    let [x, y, z] = moved;
    Some((tokens.join(" "), [x, 0.0 - y, 0.0 - z]))
}

struct Sections<'a> {
    list: &'a [Section<'a>],
    main: usize,
    named: HashMap<&'a str, usize>,
}

impl<'a> Sections<'a> {
    fn of(list: &'a [Section<'a>]) -> Option<Self> {
        let main = list.iter().position(|section| {
            section.name.is_some() || section.lines.iter().any(|l| draws_line(l))
        })?;
        let named = list
            .iter()
            .enumerate()
            .filter_map(|(at, section)| Some((section.name.as_deref()?, at)))
            .collect();
        Some(Sections { list, main, named })
    }

    fn referenced(&self, line: &str) -> Option<usize> {
        let reference = normalize_file_name(&subfile_name(line)?);
        self.named.get(reference.as_str()).copied()
    }

    fn used(&self, line: &str) -> Option<usize> {
        match placed_part(line) {
            Some(part) => self
                .named
                .get(normalize_file_name(&line[part]).as_str())
                .copied(),
            None => self.referenced(line),
        }
    }

    fn with_reached(&self, lines: &[&str]) -> String {
        let mut reached = vec![false; self.list.len()];
        let mut pending: Vec<&[&str]> = vec![lines];
        while let Some(lines) = pending.pop() {
            for at in lines.iter().filter_map(|line| self.used(line)) {
                if !std::mem::replace(&mut reached[at], true) {
                    pending.push(&self.list[at].lines);
                }
            }
        }
        reached[self.main] = false;
        let mut out = lines.to_vec();
        for (section, _) in self
            .list
            .iter()
            .zip(reached)
            .filter(|(_, reached)| *reached)
        {
            out.extend(&section.lines);
        }
        out.join(LINE_END)
    }
}

pub fn layout_parts(
    file_name: &str,
    text: &str,
    inline_parts: &[InlinePart],
) -> Result<LayoutParts, String> {
    let list = sections_of(text);
    let Some(sections) = Sections::of(&list) else {
        return Ok(LayoutParts::default());
    };
    let inline: HashSet<&str> = inline_parts
        .iter()
        .map(|part| part.inline.as_str())
        .collect();
    let mut metas: Vec<&str> = Vec::new();
    let mut loose: Vec<&str> = Vec::new();
    let mut copies: Vec<Copy> = Vec::new();
    let mut settled = 0;
    let mut drawn = 0;
    for &line in &list[sections.main].lines {
        if draws_line(line) {
            drawn += 1;
            let submodel = subfile_name(line).and_then(|name| {
                let section = sections.referenced(line)?;
                let inline = inline.contains(list[section].name.as_deref()?);
                (!inline).then_some((name, section))
            });
            match submodel {
                Some((name, section)) => copies.push(Copy {
                    line,
                    name,
                    section,
                    metas_before: metas.len(),
                    settled_metas_before: settled,
                }),
                None => loose.push(line),
            }
        } else if !is_meta(line, EXCHANGE_META) {
            metas.push(line);
            loose.push(line);
            if drawn == 0 || !only_paces_the_build(line) {
                settled = metas.len();
            }
        }
    }
    let mut out = LayoutParts::default();
    if copies.len() < drawn {
        out.texts
            .push(lift_layout_frames(&sections.with_reached(&loose))?);
        out.parts.push(LayoutPart {
            name: file_name.to_owned(),
            text: 0,
            line: None,
            moved: UNMOVED,
        });
    }
    let framed: Vec<bool> = list
        .iter()
        .map(|section| carries_frame_origin(&section.lines))
        .collect();
    let mut known: HashMap<(usize, String), FirstCopy> = HashMap::new();
    for copy in copies {
        let framed = framed[sections.main] || framed[copy.section];
        let in_cell = if framed {
            None
        } else {
            line_in_first_cell(copy.line)
        };
        let (key, cell) = match in_cell {
            Some((line, cell)) => ((copy.settled_metas_before, line), cell),
            None => ((copy.metas_before, copy.line.to_owned()), UNMOVED),
        };
        let first = match known.entry(key) {
            Entry::Occupied(known) => *known.get(),
            Entry::Vacant(unknown) => {
                let (before, after) = metas.split_at(copy.metas_before);
                let text = sections.with_reached(&[before, &[copy.line], after].concat());
                out.texts.push(if framed {
                    lift_layout_frames(&text)?
                } else {
                    text
                });
                *unknown.insert(FirstCopy {
                    text: out.texts.len() - 1,
                    cell,
                })
            }
        };
        out.parts.push(LayoutPart {
            name: copy.name,
            text: first.text,
            line: Some(copy.line.to_owned()),
            moved: sub(cell, first.cell),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TREE: &str = "0 FILE tree.ldr\n0 Tree\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
    const LEVEL: &str = "1 0 0 0 1 0 0 0 1";

    fn split(main: &[&str], sections: &[&str]) -> LayoutParts {
        let text = [&["0 FILE yard.ldr"], main, sections].concat().join("\n");
        layout_parts("yard.ldr", &text, &[]).expect("splits")
    }

    fn copy(position: &str) -> String {
        format!("1 16 {position} {LEVEL} tree.ldr")
    }

    fn drawn(text: &str) -> Vec<&str> {
        text.lines().filter(|line| draws_line(line)).collect()
    }

    fn shares(parts: &LayoutParts) -> Vec<usize> {
        parts.parts.iter().map(|part| part.text).collect()
    }

    #[test]
    fn copies_on_the_same_part_of_a_stud_share_one_text() {
        let lines = [
            copy("60 0 0"),
            copy("100 -24 -60"),
            copy("-20 8 7980"),
            copy("50 0 0"),
            copy("-90 -80 20"),
            copy("50.0 0 0"),
            copy("50 -4 0"),
        ];
        let layout = split(&lines.each_ref().map(String::as_str), &[TREE]);
        assert_eq!(shares(&layout), [0, 0, 0, 1, 1, 2, 3]);
        assert_eq!(
            layout
                .parts
                .iter()
                .map(|part| part.moved)
                .collect::<Vec<_>>(),
            [
                UNMOVED,
                [40.0, 24.0, 60.0],
                [-80.0, -8.0, -7980.0],
                UNMOVED,
                [-140.0, 80.0, -20.0],
                UNMOVED,
                UNMOVED,
            ]
        );
        assert_eq!(
            layout
                .texts
                .iter()
                .map(|text| drawn(text)[0])
                .collect::<Vec<_>>(),
            [&lines[0], &lines[3], &lines[5], &lines[6],]
        );
        assert_eq!(
            layout
                .parts
                .iter()
                .map(|part| part.line.clone())
                .collect::<Vec<_>>(),
            lines.map(Some)
        );
        assert!(layout.texts.iter().all(|text| text.ends_with(TREE)));
    }

    #[test]
    fn a_copy_of_another_colour_turn_or_name_has_its_own_text() {
        let layout = split(
            &[
                "1 16 0 0 0 1 0 0 0 1 0 0 0 1 tree.ldr",
                "1 4 20 0 0 1 0 0 0 1 0 0 0 1 tree.ldr",
                "1 16 40 0 0 0 0 -1 0 1 0 1 0 0 tree.ldr",
                "1 16 60 0 0 -1 0 0 0 1 0 0 0 1 tree.ldr",
                "1 16 80 0 0 1 0 0 0 1 0 0 0 1 bush.ldr",
                "1  16  100  0  0  1 0 0 0 1 0 0 0 1  tree.ldr",
            ],
            &[
                TREE,
                "0 FILE bush.ldr\n1 2 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat",
            ],
        );
        assert_eq!(shares(&layout), [0, 1, 2, 3, 4, 0]);
        assert_eq!(layout.parts[4].name, "bush.ldr");
        assert!(!layout.texts[4].contains("tree.ldr"));
    }

    #[test]
    fn build_steps_between_copies_do_not_tell_them_apart_but_other_lines_do() {
        let [first, second, third, fourth] = ["0 0 0", "20 0 0", "40 0 0", "60 0 0"].map(copy);
        let layout = split(
            &[
                "0 Yard",
                "0 STEP",
                &first,
                "0 STEP",
                "0 BUFEXCHG A STORE",
                &second,
                "0 ROTSTEP 0 90 0 ABS",
                "",
                &third,
                "0 !COLOUR Own CODE 990 VALUE #112233 EDGE #000000",
                &fourth,
                "0 STEP",
            ],
            &[TREE],
        );
        assert_eq!(shares(&layout), [0, 0, 0, 1]);
        assert!(!layout.texts[0].contains("BUFEXCHG"));
        let before = |text: &str| -> Vec<String> {
            text.lines()
                .take_while(|line| !draws_line(line))
                .map(str::to_owned)
                .collect()
        };
        assert_eq!(
            before(&layout.texts[0]),
            ["0 FILE yard.ldr", "0 Yard", "0 STEP"]
        );
        assert_eq!(
            before(&layout.texts[1]).last().map(String::as_str),
            Some("0 !COLOUR Own CODE 990 VALUE #112233 EDGE #000000")
        );
    }

    #[test]
    fn a_position_that_cannot_be_split_keeps_its_line() {
        for position in ["1e1000 0 0", "9999999999999 0 0", "two 0 0"] {
            let line = copy(position);
            let layout = split(&[&line], &[TREE]);
            assert_eq!(layout.parts[0].moved, UNMOVED);
            assert_eq!(drawn(&layout.texts[0])[0], line);
        }
    }

    #[test]
    fn a_framed_model_keeps_its_place_in_its_text() {
        let framed = "0 FILE tree.ldr\n0 !BRR FRAME ORIGIN\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
        let [first, second] = ["40 0 0", "80 0 0"].map(copy);
        let layout = split(&[&first, &second], &[framed]);
        assert_eq!(shares(&layout), [0, 1]);
        assert!(layout.parts.iter().all(|part| part.moved == UNMOVED));
    }

    #[test]
    fn a_hose_takes_the_parts_its_path_is_drawn_with() {
        let pump = format!("0 FILE pump.ldr\n1 16 0 0 0 {LEVEL} hose.ldr");
        let hose = format!(
            "0 FILE hose.ldr\n0 !LDCAD CONTENT [type=path] [looped=false]\n0 !LDCAD PATH_POINT [type=normal] [posOri=0 0 0 {LEVEL}]\n0 !LDCAD PATH_POINT [type=normal] [posOri=0 60 0 {LEVEL}]\n0 !LDCAD PATH_SKIN [donPart=My segment.dat]\n0 !LDCAD PATH_CAP [group=end] [posOri=0 60 0 {LEVEL}] [part = My end.dat]"
        );
        let segment = "0 FILE My segment.dat\n4 16 -4 0 0 4 0 0 4 20 0 -4 20 0";
        let end = "0 FILE My end.dat\n4 16 -4 0 -4 4 0 -4 4 0 4 -4 0 4";
        let placed = format!("1 16 0 0 0 {LEVEL} pump.ldr");
        let layout = split(&[&placed], &[&pump, &hose, segment, end, TREE]);
        assert_eq!(
            layout.texts,
            [["0 FILE yard.ldr", &placed, &pump, &hose, segment, end].join("\n")]
        );
    }

    #[test]
    fn parts_outside_every_sub_model_are_one_part_named_after_the_file() {
        let [first, second] = ["0 0 0", "20 0 0"].map(copy);
        let own = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 own.dat";
        let layout = layout_parts(
            "yard.ldr",
            &[
                "0 FILE yard.ldr",
                &first,
                "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
                &second,
                own,
                TREE,
                "0 FILE own.dat\n4 16 0 0 0 1 0 0 1 0 1 0 0 1",
                "0 NOFILE",
                "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
            ]
            .join("\n"),
            &[InlinePart {
                inline: "own.dat".to_owned(),
                official: "own.dat".to_owned(),
            }],
        )
        .expect("splits");
        assert_eq!(shares(&layout), [0, 1, 1]);
        assert_eq!(
            (layout.parts[0].name.as_str(), &layout.parts[0].line),
            ("yard.ldr", &None)
        );
        assert_eq!(
            drawn(&layout.texts[0]),
            [
                "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
                own,
                "4 16 0 0 0 1 0 0 1 0 1 0 0 1"
            ]
        );
        assert!(!layout.texts.concat().contains("3003.dat"));
    }
}
