use crate::colors::{parse_colour_definition, Colour};
use crate::malformed::non_finite;
use brick_math::affine::{Affine, Vec3};
use brick_math::exact::Decimal;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Winding {
    Ccw,
    Cw,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Line {
    Certify(Winding),
    NoCertify,
    SetWinding(Winding),
    SetClipping {
        clips: bool,
        winding: Option<Winding>,
    },
    InvertNext,
    Subfile {
        color: u32,
        matrix: Affine,
        printed_translation: [Option<PrintedDecimal>; 3],
        reference: String,
    },
    Edge {
        points: [Vec3; 2],
    },
    Triangle {
        color: u32,
        points: [Vec3; 3],
    },
    Quad {
        color: u32,
        points: [Vec3; 4],
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct PrintedDecimal {
    pub units: i128,
    pub scale: u32,
}

impl PrintedDecimal {
    pub fn parse(token: &str) -> Option<PrintedDecimal> {
        let (negative, unsigned) = match token.as_bytes().first()? {
            b'-' => (true, &token[1..]),
            b'+' => (false, &token[1..]),
            _ => (false, token),
        };
        let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
        if whole.is_empty() && fraction.is_empty() {
            return None;
        }
        let mut units: i128 = 0;
        for digit in whole.bytes().chain(fraction.bytes()) {
            if !digit.is_ascii_digit() {
                return None;
            }
            units = units
                .checked_mul(10)?
                .checked_add(i128::from(digit - b'0'))?;
        }
        Some(PrintedDecimal {
            units: if negative { -units } else { units },
            scale: u32::try_from(fraction.len()).ok()?,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Header {
    pub title: String,
    pub name: String,
    pub author: String,
    pub license: Option<String>,
    pub ldraw_org: Option<String>,
}

const COMMENT_MARK: &str = "//";
const META_MARK: char = '!';
const META_KEYWORDS: [&str; 17] = [
    "Name:", "Author:", "BFC", "FILE", "NOFILE", "STEP", "CLEAR", "PAUSE", "PRINT", "WRITE",
    "SAVE", "ROTSTEP", "BUFEXCHG", "GHOST", "MLCAD", "LPUB", "SYNTH",
];

fn names_title(words: &[&str]) -> bool {
    words.first().is_some_and(|word| {
        !word.starts_with(META_MARK)
            && !word.starts_with(COMMENT_MARK)
            && !META_KEYWORDS.contains(word)
    })
}

pub fn title_of(source: &str) -> String {
    for raw in source.lines() {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        let Some((kind, rest)) = tokens.split_first() else {
            continue;
        };
        if *kind != "0" {
            break;
        }
        if names_title(rest) {
            return rest.join(" ");
        }
    }
    String::new()
}

pub fn header_of(source: &str) -> Header {
    let mut header = Header {
        title: title_of(source),
        ..Header::default()
    };
    for raw in source.lines() {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        let Some((kind, rest)) = tokens.split_first() else {
            continue;
        };
        if *kind != "0" {
            break;
        }
        parse_meta(rest, &mut header);
    }
    header
}

fn file_name_of(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

impl Header {
    pub fn shown_title(&self, file: &str) -> String {
        if !self.title.is_empty() {
            self.title.clone()
        } else if !self.name.is_empty() {
            self.name.clone()
        } else {
            file_name_of(file).to_string()
        }
    }

    pub fn with_shown_title(&self, file: &str) -> Header {
        Header {
            title: self.shown_title(file),
            ..self.clone()
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ExactNumbers {
    Unavailable,
    Matrix(Box<[Decimal; 12]>),
    Points(Vec<[Decimal; 3]>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SynthMark {
    pub at: usize,
    pub words: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LsynthMeta {
    pub keyword: bool,
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LdrawFile {
    pub header: Header,
    pub lines: Vec<Line>,
    pub source_lines: Vec<usize>,
    pub exact: Vec<ExactNumbers>,
    pub unparsed: Vec<usize>,
    pub foreign: usize,
    pub synth: Vec<SynthMark>,
    pub lsynth: LsynthMeta,
}

pub fn normalize_reference(reference: &str) -> String {
    reference.trim().replace('\\', "/").to_lowercase()
}

const PARTS_DIRECTORY: &str = "parts/";

pub fn normalize_file_name(name: &str) -> String {
    let name = normalize_reference(name);
    match name.strip_prefix(PARTS_DIRECTORY) {
        Some(in_parts) if !in_parts.is_empty() => in_parts.to_string(),
        _ => name,
    }
}

pub(crate) fn parse_color(token: &str) -> Option<u32> {
    match token
        .strip_prefix("0x")
        .or_else(|| token.strip_prefix("0X"))
    {
        Some(hex) => u32::from_str_radix(hex, 16).ok(),
        None => token.parse().ok(),
    }
}

fn parse_numbers<const N: usize>(tokens: &[&str]) -> Option<[f64; N]> {
    if tokens.len() < N {
        return None;
    }
    let mut out = [0.0; N];
    for (slot, token) in out.iter_mut().zip(tokens) {
        *slot = token.parse().ok()?;
    }
    Some(out)
}

fn exact_numbers<const N: usize>(tokens: &[&str]) -> Option<[Decimal; N]> {
    let tokens = tokens.get(..N)?;
    let parsed: Vec<Decimal> = tokens
        .iter()
        .map(|t| Decimal::parse(t))
        .collect::<Option<_>>()?;
    parsed.try_into().ok()
}

fn exact_line(kind: &str, rest: &[&str]) -> ExactNumbers {
    let numbers = rest.get(1..).unwrap_or_default();
    let found = match kind {
        "1" => exact_numbers::<SUBFILE_NUMBER_COUNT>(numbers)
            .map(|n| ExactNumbers::Matrix(Box::new(n))),
        "3" => exact_numbers::<9>(numbers).map(|n| {
            ExactNumbers::Points(
                n.chunks(3)
                    .map(|p| [p[0].clone(), p[1].clone(), p[2].clone()])
                    .collect(),
            )
        }),
        "4" => exact_numbers::<12>(numbers).map(|n| {
            ExactNumbers::Points(
                n.chunks(3)
                    .map(|p| [p[0].clone(), p[1].clone(), p[2].clone()])
                    .collect(),
            )
        }),
        _ => None,
    };
    found.unwrap_or(ExactNumbers::Unavailable)
}

fn points<const N: usize>(numbers: &[f64]) -> [Vec3; N] {
    let mut out = [[0.0; 3]; N];
    for (index, point) in out.iter_mut().enumerate() {
        *point = [
            numbers[index * 3],
            numbers[index * 3 + 1],
            numbers[index * 3 + 2],
        ];
    }
    out
}

fn winding_word(word: &str) -> Option<Winding> {
    match word {
        "CW" => Some(Winding::Cw),
        "CCW" => Some(Winding::Ccw),
        _ => None,
    }
}

fn clipping_word(word: &str) -> Option<bool> {
    match word {
        "CLIP" => Some(true),
        "NOCLIP" => Some(false),
        _ => None,
    }
}

fn parse_bfc(words: &[&str]) -> Option<Line> {
    let words: Vec<String> = words.iter().map(|word| word.to_ascii_uppercase()).collect();
    let first = words.first()?.as_str();
    let second = words.get(1).map(String::as_str);
    match first {
        "CERTIFY" => Some(Line::Certify(
            second.and_then(winding_word).unwrap_or(Winding::Ccw),
        )),
        "NOCERTIFY" => Some(Line::NoCertify),
        "INVERTNEXT" => Some(Line::InvertNext),
        _ => match (winding_word(first), clipping_word(first)) {
            (Some(winding), _) => Some(match second.and_then(clipping_word) {
                Some(clips) => Line::SetClipping {
                    clips,
                    winding: Some(winding),
                },
                None => Line::SetWinding(winding),
            }),
            (None, Some(clips)) => Some(Line::SetClipping {
                clips,
                winding: second.and_then(winding_word),
            }),
            (None, None) => None,
        },
    }
}

fn parse_meta(tokens: &[&str], header: &mut Header) -> Option<Line> {
    match tokens.first().copied() {
        Some("BFC") => parse_bfc(&tokens[1..]),
        Some("Name:") => {
            header.name = tokens[1..].join(" ");
            None
        }
        Some("Author:") => {
            header.author = tokens[1..].join(" ");
            None
        }
        Some("!LICENSE") => {
            header.license = Some(tokens[1..].join(" "));
            None
        }
        Some("!LDRAW_ORG") => {
            header.ldraw_org = Some(tokens[1..].join(" "));
            None
        }
        _ => None,
    }
}

const SUBFILE_NUMBER_COUNT: usize = 12;
const GEOMETRY_KINDS: [&str; 4] = ["1", "2", "3", "4"];
const LINE_KINDS: [&str; 6] = ["0", "1", "2", "3", "4", "5"];
const LSYNTH: &str = "lsynth";
const SYNTH_META: &str = "SYNTH";
const KEYWORDS_META: &str = "!KEYWORDS";
const SYNTH_PART_PREFIX: char = '~';
const QUOTE: char = '"';

fn has_lsynth_word(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    lower.match_indices(LSYNTH).any(|(at, _)| {
        let letter = |index: Option<usize>| {
            index
                .and_then(|i| bytes.get(i))
                .is_some_and(u8::is_ascii_lowercase)
        };
        !letter(at.checked_sub(1)) && !letter(Some(at + LSYNTH.len()))
    })
}

fn first_quoted(text: &str) -> Option<&str> {
    let mut rest = text;
    while let Some(open) = rest.find(QUOTE) {
        let after = &rest[open + QUOTE.len_utf8()..];
        let close = after.find(QUOTE)?;
        if close > 0 {
            return Some(&after[..close]);
        }
        rest = after;
    }
    None
}

fn without_lsynth_prefix(text: &str) -> Option<&str> {
    let uncommented = text
        .strip_prefix(COMMENT_MARK)
        .map_or(text, str::trim_start);
    let named = uncommented
        .strip_prefix(SYNTH_PART_PREFIX)
        .unwrap_or(uncommented);
    let rest = named
        .get(..LSYNTH.len())
        .filter(|word| word.eq_ignore_ascii_case(LSYNTH))
        .map(|_| &named[LSYNTH.len()..])?;
    let described = rest.trim_start();
    (described.len() < rest.len()).then_some(described)
}

fn lsynth_description(text: &str) -> String {
    first_quoted(text)
        .or_else(|| without_lsynth_prefix(text))
        .unwrap_or(text)
        .to_string()
}

fn note_lsynth(rest: &[&str], meta: &mut LsynthMeta) {
    let Some((first, words)) = rest.split_first() else {
        return;
    };
    if first.eq_ignore_ascii_case(KEYWORDS_META)
        && !words.is_empty()
        && has_lsynth_word(&words.join(" "))
    {
        meta.keyword = true;
    }
    if meta.description.is_none() && !first.starts_with(META_MARK) {
        let text = rest.join(" ");
        if has_lsynth_word(&text) {
            meta.description = Some(lsynth_description(&text));
        }
    }
}

fn synth_words(rest: &[&str]) -> Option<Vec<String>> {
    let (first, words) = rest.split_first()?;
    first
        .eq_ignore_ascii_case(SYNTH_META)
        .then(|| words.iter().map(|word| word.to_string()).collect())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reading {
    Part,
    ExactPart,
    Model,
}

pub fn parse(source: &str) -> LdrawFile {
    parse_lines(source, Reading::Part)
}

pub fn parse_exact(source: &str) -> LdrawFile {
    parse_lines(source, Reading::ExactPart)
}

pub fn parse_model(source: &str) -> LdrawFile {
    parse_lines(source, Reading::Model)
}

fn parse_lines(source: &str, reading: Reading) -> LdrawFile {
    let mut header = Header {
        title: title_of(source),
        ..Header::default()
    };
    let mut lines = Vec::new();
    let mut source_lines = Vec::new();
    let mut exact = Vec::new();
    let mut unparsed = Vec::new();
    let mut foreign = 0;
    let mut synth = Vec::new();
    let mut lsynth = LsynthMeta::default();
    for (index, raw) in source.lines().enumerate() {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        let Some((kind, rest)) = tokens.split_first() else {
            continue;
        };
        if *kind == "0" {
            note_lsynth(rest, &mut lsynth);
            if let Some(words) = synth_words(rest) {
                synth.push(SynthMark {
                    at: lines.len(),
                    words,
                });
            }
        }
        let parsed = match *kind {
            "0" => parse_meta(rest, &mut header),
            "1" if reading == Reading::Model => parse_placed(rest),
            "1" => parse_subfile(rest),
            "2" => parse_numbers::<6>(rest.get(1..).unwrap_or_default()).map(|n| Line::Edge {
                points: points::<2>(&n),
            }),
            "3" => rest.first().and_then(|c| parse_color(c)).and_then(|color| {
                parse_numbers::<9>(&rest[1..]).map(|n| Line::Triangle {
                    color,
                    points: points::<3>(&n),
                })
            }),
            "4" => rest.first().and_then(|c| parse_color(c)).and_then(|color| {
                parse_numbers::<12>(&rest[1..]).map(|n| Line::Quad {
                    color,
                    points: points::<4>(&n),
                })
            }),
            _ => None,
        };
        match parsed {
            Some(line) => {
                if reading == Reading::ExactPart {
                    exact.push(exact_line(kind, rest));
                }
                lines.push(line);
                source_lines.push(index);
            }
            None if GEOMETRY_KINDS.contains(kind) => unparsed.push(index),
            None if !LINE_KINDS.contains(kind) => foreign += 1,
            None => {}
        }
    }
    LdrawFile {
        header,
        lines,
        source_lines,
        exact,
        unparsed,
        foreign,
        synth,
        lsynth,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ColourDefinition {
    pub subfiles_before: usize,
    pub colour: Colour,
}

pub fn colour_definitions(source: &str) -> Vec<ColourDefinition> {
    let mut subfiles = 0;
    let mut definitions = Vec::new();
    for raw in source.lines() {
        let tokens: Vec<&str> = raw.split_whitespace().collect();
        match tokens.split_first() {
            Some((&"1", rest)) if parse_placed(rest).is_some() => subfiles += 1,
            Some((&"0", _)) => {
                if let Some(colour) = parse_colour_definition(raw) {
                    definitions.push(ColourDefinition {
                        subfiles_before: subfiles,
                        colour,
                    });
                }
            }
            _ => {}
        }
    }
    definitions
}

pub(crate) fn subfile_reference(line: &str) -> Option<String> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let (kind, rest) = tokens.split_first()?;
    let reference = rest.get(1 + SUBFILE_NUMBER_COUNT..)?.join(" ");
    (*kind == "1" && !reference.is_empty()).then(|| normalize_reference(&reference))
}

pub(crate) fn parsed_subfile_reference(line: &str) -> Option<String> {
    let mut tokens = line.split_whitespace();
    if tokens.next()? != "1" {
        return None;
    }
    parse_color(tokens.next()?)?;
    for _ in 0..SUBFILE_NUMBER_COUNT {
        tokens.next()?.parse::<f64>().ok()?;
    }
    let first = tokens.next()?;
    let Some(second) = tokens.next() else {
        return Some(normalize_file_name(first));
    };
    let mut reference = String::with_capacity(line.len());
    reference.push_str(first);
    reference.push(' ');
    reference.push_str(second);
    for token in tokens {
        reference.push(' ');
        reference.push_str(token);
    }
    Some(normalize_file_name(&reference))
}

fn parse_subfile(rest: &[&str]) -> Option<Line> {
    let color = parse_color(rest.first()?)?;
    let numbers = parse_numbers::<SUBFILE_NUMBER_COUNT>(&rest[1..])?;
    let reference = rest.get(1 + SUBFILE_NUMBER_COUNT..)?.join(" ");
    if reference.is_empty() {
        return None;
    }
    let mut rotation = [0.0; 9];
    rotation.copy_from_slice(&numbers[3..]);
    Some(Line::Subfile {
        color,
        matrix: Affine::from_ldraw([numbers[0], numbers[1], numbers[2]], rotation),
        printed_translation: [rest[1], rest[2], rest[3]].map(PrintedDecimal::parse),
        reference: normalize_file_name(&reference),
    })
}

const SUBFILE_COLOR_TOKEN: usize = 1;
const SUBFILE_REFERENCE_TOKEN: usize = 1 + 1 + SUBFILE_NUMBER_COUNT;

fn parse_placed(rest: &[&str]) -> Option<Line> {
    parse_subfile(rest)
        .filter(|line| matches!(line, Line::Subfile { matrix, .. } if !non_finite(&matrix.m)))
}

fn token_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut start = None;
    for (at, character) in text.char_indices() {
        match (character.is_whitespace(), start) {
            (true, Some(from)) => {
                spans.push((from, at));
                start = None;
            }
            (false, None) => start = Some(at),
            _ => {}
        }
    }
    if let Some(from) = start {
        spans.push((from, text.len()));
    }
    spans
}

fn subfile_spans(text: &str) -> Option<Vec<(usize, usize)>> {
    let spans = token_spans(text);
    let &(kind_start, kind_end) = spans.first()?;
    (&text[kind_start..kind_end] == "1" && spans.len() > SUBFILE_REFERENCE_TOKEN).then_some(spans)
}

pub fn recolored_subfile_line(text: &str, color: u32) -> Option<String> {
    let spans = subfile_spans(text)?;
    let (color_start, color_end) = spans[SUBFILE_COLOR_TOKEN];
    let end = spans.last()?.1;
    Some(format!(
        "{}{color}{}",
        &text[..color_start],
        &text[color_end..end]
    ))
}

pub fn rereferenced_subfile_line(text: &str, reference: &str) -> Option<String> {
    let spans = subfile_spans(text)?;
    let (reference_start, _) = spans[SUBFILE_REFERENCE_TOKEN];
    Some(format!("{}{reference}", &text[..reference_start]))
}

#[cfg(test)]
mod tests {
    use super::{
        parse, recolored_subfile_line, rereferenced_subfile_line, Line, PrintedDecimal, Winding,
    };

    fn translation_of(line: &str) -> ([Option<PrintedDecimal>; 3], [f64; 3]) {
        match parse(line).lines.as_slice() {
            [Line::Subfile {
                printed_translation,
                matrix,
                ..
            }] => (
                *printed_translation,
                [matrix.m[3], matrix.m[7], matrix.m[11]],
            ),
            other => panic!("expected one subfile line, got {other:?}"),
        }
    }

    #[test]
    fn a_clipping_statement_turns_clipping_on_or_off_and_may_set_the_winding_with_it() {
        let clipping = |clips, winding| Line::SetClipping { clips, winding };
        let cases = [
            ("0 BFC NOCLIP", clipping(false, None)),
            ("0 BFC CLIP", clipping(true, None)),
            ("0 BFC CLIP CW", clipping(true, Some(Winding::Cw))),
            ("0 BFC CLIP CCW", clipping(true, Some(Winding::Ccw))),
            ("0 BFC CW CLIP", clipping(true, Some(Winding::Cw))),
            ("0 BFC CCW NOCLIP", clipping(false, Some(Winding::Ccw))),
            ("0 BFC noclip", clipping(false, None)),
            ("0 BFC CW", Line::SetWinding(Winding::Cw)),
            ("0 BFC CCW", Line::SetWinding(Winding::Ccw)),
        ];
        for (line, expected) in cases {
            assert_eq!(parse(line).lines, [expected], "{line}");
        }
    }

    #[test]
    fn a_subfile_line_changes_only_its_colour_or_its_reference_and_keeps_its_own_spacing() {
        let line = " 1  41 -10 -24.5 0 1 0 0 0 1 0 0 0 1   my part.dat  ";
        assert_eq!(
            recolored_subfile_line(line, 43).as_deref(),
            Some(" 1  43 -10 -24.5 0 1 0 0 0 1 0 0 0 1   my part.dat")
        );
        assert_eq!(
            rereferenced_subfile_line(line, "3001.dat").as_deref(),
            Some(" 1  41 -10 -24.5 0 1 0 0 0 1 0 0 0 1   3001.dat")
        );
        for other in [
            "0 FILE main.ldr",
            "1 4 0 0 0 1 0 0 0 1 0 0 0 1",
            "3 4 0 0 0 1 0 0 0 1 0",
        ] {
            assert_eq!(recolored_subfile_line(other, 43), None, "{other}");
            assert_eq!(
                rereferenced_subfile_line(other, "3001.dat"),
                None,
                "{other}"
            );
        }
    }

    #[test]
    fn a_subfile_line_keeps_each_printed_translation_decimal_exactly() {
        let cases = [
            (
                "1 16 -12.345 0.063 20 1 0 0 0 1 0 0 0 1 3001.dat",
                [Some((-12_345, 3)), Some((63, 3)), Some((20, 0))],
            ),
            (
                "1 16 10.50 +5. .5 1 0 0 0 1 0 0 0 1 3001.dat",
                [Some((1_050, 2)), Some((5, 0)), Some((5, 1))],
            ),
            (
                "1 16 -0.000 182.7 1e-3 1 0 0 0 1 0 0 0 1 3001.dat",
                [Some((0, 3)), Some((1_827, 1)), None],
            ),
        ];
        for (line, expected) in cases {
            let (printed, translation) = translation_of(line);
            let expected = expected
                .map(|decimal| decimal.map(|(units, scale)| PrintedDecimal { units, scale }));
            assert_eq!(printed, expected, "{line}");
            for (decimal, value) in printed.iter().zip(translation) {
                if let Some(decimal) = decimal {
                    let exact = format!("{}e-{}", decimal.units, decimal.scale).parse::<f64>();
                    assert_eq!(exact, Ok(value), "{line}");
                }
            }
        }
    }
}
