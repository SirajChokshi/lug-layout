use std::collections::HashMap;

use crate::flatten::INHERIT_COLOR;
use crate::ldraw::{self, SynthMark};

pub const NO_ELEMENT: i32 = -1;
const BEGIN: &str = "BEGIN";
const END: &str = "END";
const SYNTHESIZED: &str = "SYNTHESIZED";
pub const LONGEST_LABEL: usize = 200;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LsynthGroups {
    pub labels: Vec<String>,
    pub colors: Vec<u32>,
    pub unverified: Vec<bool>,
    pub provenance: Vec<Vec<String>>,
    pub instance_element: Vec<i32>,
}

pub(crate) fn label(text: &str) -> String {
    match text.char_indices().nth(LONGEST_LABEL) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

struct SynthBlock<'a> {
    kind: &'a str,
    color: Option<&'a str>,
    begin: usize,
    end: usize,
    regions: Vec<(usize, usize)>,
}

impl SynthBlock<'_> {
    fn holds(&self, at: usize) -> bool {
        self.begin <= at && at < self.end
    }

    fn synthesized(&self, at: usize) -> bool {
        let next = self.regions.partition_point(|&(_, to)| to <= at);
        self.regions.get(next).is_some_and(|&(from, _)| from <= at)
    }

    fn color(&self, inherited: u32, segment: u32) -> u32 {
        match self.color.and_then(ldraw::parse_color) {
            None => segment,
            Some(INHERIT_COLOR) => inherited,
            Some(color) => color,
        }
    }
}

fn synth_blocks(marks: &[SynthMark]) -> Vec<SynthBlock<'_>> {
    let mut blocks = Vec::new();
    let mut open: Option<(&str, Option<&str>, usize)> = None;
    let mut regions = Vec::new();
    let mut region_start = None;
    for mark in marks {
        let word = |index: usize| mark.words.get(index).map(|w| w.to_ascii_uppercase());
        match (word(0).as_deref(), word(1).as_deref()) {
            (Some(BEGIN), _) => {
                open = Some((
                    mark.words.get(1).map_or("", String::as_str),
                    mark.words.get(2).map(String::as_str),
                    mark.at,
                ));
                regions.clear();
                region_start = None;
            }
            (Some(SYNTHESIZED), Some(BEGIN)) if open.is_some() => region_start = Some(mark.at),
            (Some(SYNTHESIZED), Some(END)) => {
                if let Some(start) = region_start.take() {
                    regions.push((start, mark.at));
                }
            }
            (Some(END), _) => {
                if let Some((kind, color, begin)) = open.take() {
                    if region_start.is_none() {
                        blocks.push(SynthBlock {
                            kind,
                            color,
                            begin,
                            end: mark.at,
                            regions: std::mem::take(&mut regions),
                        });
                    }
                }
            }
            _ => {}
        }
    }
    blocks
}

#[derive(Default)]
pub(crate) struct LsynthWalk {
    labels: Vec<String>,
    colors: Vec<u32>,
    unverified: Vec<bool>,
    provenance: Vec<Vec<String>>,
    uses: Vec<Vec<(String, usize)>>,
    instance_element: Vec<i32>,
    use_places: HashMap<usize, HashMap<String, usize>>,
}

impl LsynthWalk {
    fn element(&mut self, title: &str, color: u32) -> usize {
        self.labels.push(label(title));
        self.colors.push(color);
        self.unverified.push(false);
        self.provenance.push(Vec::new());
        self.uses.push(Vec::new());
        self.labels.len() - 1
    }

    fn assign(&mut self, element: usize, reference: &str) {
        self.instance_element
            .push(i32::try_from(element).unwrap_or(NO_ELEMENT));
        if !self.labels[element].is_empty() {
            return;
        }
        let uses = &mut self.uses[element];
        let places = self.use_places.entry(element).or_default();
        match places.get(reference) {
            Some(&place) => uses[place].1 += 1,
            None => {
                places.insert(reference.to_string(), uses.len());
                uses.push((reference.to_string(), 1));
            }
        }
    }

    pub(crate) fn skip(&mut self) {
        self.instance_element.push(NO_ELEMENT);
    }

    pub(crate) fn path_element(
        &mut self,
        label: &str,
        color: u32,
        reference: &str,
        unverified: bool,
        provenance: &[String],
    ) {
        let element = self.element(label, color);
        self.unverified[element] = unverified;
        self.provenance[element] = provenance.to_vec();
        self.assign(element, reference);
    }

    pub(crate) fn unbuilt_path(&mut self, title: &str, color: u32, notice: &str) {
        let element = self.element(title, color);
        self.provenance[element].push(label(notice));
    }

    pub(crate) fn finish(self, description: impl Fn(&str) -> Option<String>) -> LsynthGroups {
        let labels = self
            .labels
            .iter()
            .zip(&self.uses)
            .map(|(label, uses)| {
                if !label.is_empty() {
                    return label.clone();
                }
                let mut most: Option<&(String, usize)> = None;
                for used in uses {
                    if most.is_none_or(|(_, count)| used.1 > *count) {
                        most = Some(used);
                    }
                }
                most.and_then(|(name, _)| description(name))
                    .unwrap_or_default()
            })
            .collect();
        LsynthGroups {
            labels,
            colors: self.colors,
            unverified: self.unverified,
            provenance: self.provenance,
            instance_element: self.instance_element,
        }
    }
}

pub(crate) struct SectionSynth<'a> {
    blocks: Vec<SynthBlock<'a>>,
    block_elements: HashMap<usize, usize>,
    run: Option<usize>,
}

pub(crate) struct SynthInstance<'a> {
    pub at: usize,
    pub reference: &'a str,
    pub lsynth_part: bool,
    pub inherited: u32,
    pub color: u32,
}

impl<'a> SectionSynth<'a> {
    pub(crate) fn new(marks: &'a [SynthMark]) -> Self {
        SectionSynth {
            blocks: synth_blocks(marks),
            block_elements: HashMap::new(),
            run: None,
        }
    }

    pub(crate) fn end_run(&mut self) {
        self.run = None;
    }

    pub(crate) fn classify(&mut self, walk: &mut LsynthWalk, instance: &SynthInstance) {
        let SynthInstance {
            at,
            reference,
            lsynth_part,
            inherited,
            color,
        } = *instance;
        let next = self.blocks.partition_point(|block| block.end <= at);
        let block = self
            .blocks
            .get(next)
            .is_some_and(|block| block.holds(at))
            .then_some(next);
        match block {
            Some(index) if lsynth_part || self.blocks[index].synthesized(at) => {
                let element = match self.block_elements.get(&index) {
                    Some(&element) => element,
                    None => {
                        let block = &self.blocks[index];
                        let element = walk.element(block.kind, block.color(inherited, color));
                        self.block_elements.insert(index, element);
                        element
                    }
                };
                walk.assign(element, reference);
                self.run = None;
            }
            _ if !lsynth_part => {
                walk.skip();
                self.run = None;
            }
            _ => {
                let element = match self.run {
                    Some(element) => element,
                    None => {
                        let element = walk.element("", color);
                        self.run = Some(element);
                        element
                    }
                };
                walk.assign(element, reference);
            }
        }
    }
}
