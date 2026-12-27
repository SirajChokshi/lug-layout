use brick_layout::model_connectors::{Transform, NO_PART, TRANSFORM_FLOATS};
use brick_layout::model_studs::{
    build_studs, ModelConnector, ModelConnectors, ModelInput, ModelStuds, PartConnector,
    PartConnectors, PartStud, StudBox, AXIS_FREE,
};
use brick_layout::model_volumes::{
    part_boxes, CellPartsWords, Columns, FlatTops, ModelVolumes, BOX_FLOATS,
};

use crate::lattice::BAD_STAGING;
use crate::state::State;

pub const MODEL_UNKNOWN: i32 = -187;
pub const MODEL_UNKNOWN_SHAPE: i32 = -188;
pub const MODEL_BAD_OP: i32 = -189;

const OP_PART: u32 = 0;
const OP_PRIMITIVES: u32 = 1;
const OP_KEEP_CONNECTORS: u32 = 2;
const OP_VOLUMES: u32 = 3;
const OP_STUDS: u32 = 4;
const OP_BOXES: u32 = 5;
const OP_MATE: u32 = 12;
const OP_OUT_LEN: u32 = 15;
const OP_CLEAR: u32 = 17;
const OP_ARTICULATION: u32 = 18;
const OP_MATE_SHAPES: u32 = 14;
#[cfg(feature = "track")]
const OP_TRACK_CATALOG: u32 = 9;
#[cfg(feature = "track")]
const OP_TRACK: u32 = 10;

const HAS_CONNECTORS: u32 = 1;
const HAS_STUDS: u32 = 2;
const CONNECTOR_WORDS: usize = 7;
const FREE_FLOATS: usize = 6;
const KEPT_CONNECTOR_WORDS: usize = 8;

#[derive(Default)]
struct KeptPart {
    connectors: PartConnectors,
    has_connectors: bool,
    studs: Option<Vec<PartStud>>,
}

#[derive(Default)]
pub struct Models {
    parts: Vec<KeptPart>,
    primitives: Vec<StudBox>,
    mate_out: Vec<u32>,
    table: Option<TableKeep>,
    mate_shapes: Vec<brick_connect::SnapShape>,
    unmodelled: Vec<bool>,
    #[cfg(feature = "track")]
    pub(crate) track_catalog: Vec<lug_engine::track::model_ends::CatalogPiece>,
}

struct TableKeep {
    connectors: ModelConnectors,
    input: ModelInput,
    articulation: ArticulationState,
}

enum ArticulationState {
    Pending(Box<ArticulationInput>),
    Computed(Vec<u32>),
}

struct ArticulationInput {
    table: brick_layout::model_connectors::ModelTable,
    faces: Vec<brick_layout::model_connectors::TableFace>,
    starts: Vec<u32>,
    part: Vec<u32>,
    shapes: Vec<brick_connect::SnapShape>,
}

impl Models {
    pub(crate) fn ray_mating(&self) -> (&[brick_connect::SnapShape], &[bool]) {
        (&self.mate_shapes, &self.unmodelled)
    }

    pub(crate) fn remember_table(
        &mut self,
        table: brick_layout::model_connectors::ModelTable,
        faces: Vec<brick_layout::model_connectors::TableFace>,
        starts: &[u32],
        part: &[u32],
        matrices: &[f64],
        shapes: Vec<brick_connect::SnapShape>,
    ) {
        let connectors = table
            .exposed
            .iter()
            .map(|row| {
                let owner = part.get(row.instance as usize).copied().unwrap_or(NO_PART);
                let face = starts
                    .get(owner as usize)
                    .and_then(|&start| faces.get(start as usize + row.connector as usize));
                ModelConnector {
                    shape: face.map_or(0, |f| f.shape as u16),
                    gender: face.map_or(0, |f| f.gender),
                    source: 0,
                    status: 0,
                    origin: row.origin,
                    axis: row.axis,
                    instance: row.instance,
                    connector: row.connector,
                }
            })
            .collect();
        self.parts.resize_with(
            self.parts.len().max(starts.len().saturating_sub(1)),
            KeptPart::default,
        );
        for (index, pair) in starts.windows(2).enumerate() {
            let (from, to) = (pair[0] as usize, pair[1] as usize);
            let slot = &mut self.parts[index];
            slot.has_connectors = to > from;
            slot.connectors = PartConnectors {
                connectors: faces
                    .get(from..to)
                    .unwrap_or(&[])
                    .iter()
                    .map(|face| PartConnector {
                        gender: face.gender,
                        axis: face.axis,
                        sixteenths: face.origin,
                    })
                    .collect(),
            };
        }
        self.table = Some(TableKeep {
            connectors: ModelConnectors {
                connectors,
                instance_start: table.instance_start.clone(),
            },
            input: ModelInput {
                part: part
                    .iter()
                    .map(|&p| {
                        let at = p as usize;
                        match (starts.get(at), starts.get(at + 1)) {
                            (Some(from), Some(to)) if to > from => p,
                            _ => NO_PART,
                        }
                    })
                    .collect(),
                matrices: matrices.as_chunks::<TRANSFORM_FLOATS>().0.to_vec(),
            },
            articulation: if part.len() >= 2 && !table.mates.is_empty() {
                ArticulationState::Pending(Box::new(ArticulationInput {
                    table,
                    faces,
                    starts: starts.to_vec(),
                    part: part.to_vec(),
                    shapes,
                }))
            } else {
                ArticulationState::Computed(Vec::new())
            },
        });
    }

    pub(crate) fn release(&mut self) {
        self.parts = Vec::new();
        self.primitives = Vec::new();
        self.table = None;
        #[cfg(feature = "track")]
        {
            self.track_catalog = Vec::new();
        }
    }
}

pub(crate) struct Words<'a> {
    words: &'a [u32],
    at: usize,
}

impl<'a> Words<'a> {
    pub(crate) fn new(words: &'a [u32]) -> Self {
        Words { words, at: 0 }
    }

    pub(crate) fn next(&mut self) -> Option<u32> {
        let word = *self.words.get(self.at)?;
        self.at += 1;
        Some(word)
    }

    pub(crate) fn count(&mut self) -> Option<usize> {
        self.next().map(|w| w as usize)
    }

    pub(crate) fn signed(&mut self) -> Option<i32> {
        self.next().map(|w| w as i32)
    }

    pub(crate) fn take(&mut self, count: usize) -> Option<&'a [u32]> {
        let end = self.at.checked_add(count)?;
        let taken = self.words.get(self.at..end)?;
        self.at = end;
        Some(taken)
    }
}

fn encoded_articulation(input: &ArticulationInput, matrices: &[f64]) -> Vec<u32> {
    let parts = brick_layout::model_connectors::TableParts {
        faces: &input.faces,
        starts: &input.starts,
    };
    let instances = brick_layout::model_connectors::TableInstances {
        part: &input.part,
        matrices,
        submodels: None,
    };
    let mut out = Vec::new();
    if let Some(found) =
        brick_layout::articulation::articulation(&input.table, &parts, &instances, &input.shapes)
    {
        for i in found.moved {
            let start = i as usize * brick_layout::model_connectors::TRANSFORM_FLOATS;
            let Some(m) = matrices.get(start..start + 12) else {
                return Vec::new();
            };
            out.push(i);
            for r in 0..3 {
                for c in 0..4 {
                    let mut value: f64 = (0..3)
                        .map(|k| {
                            let coordinate = if c == 3 {
                                m[k * 4 + c] - found.pivot[k]
                            } else {
                                m[k * 4 + c]
                            };
                            f64::from(found.rotation[r * 3 + k]) * coordinate
                        })
                        .sum();
                    if c == 3 {
                        value += found.pivot[r];
                    }
                    float_words(value, &mut out);
                }
            }
        }
    }
    out
}

pub(crate) fn float_words(value: f64, out: &mut Vec<u32>) {
    let bits = value.to_bits();
    out.push(bits as u32);
    out.push((bits >> 32) as u32);
}

pub(crate) fn transforms(floats: &[f64], count: usize) -> Option<Vec<Transform>> {
    floats
        .get(..count.checked_mul(TRANSFORM_FLOATS)?)
        .map(|f| f.as_chunks::<TRANSFORM_FLOATS>().0.to_vec())
}

fn read_part(words: &[u32], floats: &[f64]) -> Option<KeptPart> {
    let mut w = Words::new(words);
    let flags = w.next()?;
    let count = w.count()?;
    let stud_count = w.count()?;
    let rows = w.take(count.checked_mul(CONNECTOR_WORDS)?)?;
    let mut connectors = Vec::with_capacity(count);
    for row in rows.as_chunks::<CONNECTOR_WORDS>().0 {
        let axis = i8::try_from(row[2] as i32)
            .ok()
            .filter(|&a| (AXIS_FREE..=5).contains(&a))?;
        connectors.push(PartConnector {
            gender: (row[1] & 0xff) as u8,
            axis,
            sixteenths: [row[4] as i32, row[5] as i32, row[6] as i32],
        });
    }
    let studs = if flags & HAS_STUDS != 0 {
        let primitives = w.take(stud_count)?;
        let matrices = transforms(floats.get(count * FREE_FLOATS..)?, stud_count)?;
        Some(
            primitives
                .iter()
                .zip(matrices)
                .map(|(&primitive, matrix)| PartStud { primitive, matrix })
                .collect(),
        )
    } else {
        None
    };
    Some(KeptPart {
        connectors: PartConnectors { connectors },
        has_connectors: flags & HAS_CONNECTORS != 0,
        studs,
    })
}

fn read_input(w: &mut Words<'_>, floats: &[f64], parts: &[KeptPart]) -> Option<ModelInput> {
    let instances = w.count()?;
    let slots = w.take(instances)?;
    let mut part = Vec::with_capacity(instances);
    for &slot in slots {
        if slot == NO_PART {
            part.push(NO_PART);
            continue;
        }
        part.push(match parts.get(slot as usize) {
            Some(known) if !known.has_connectors => NO_PART,
            _ => slot,
        });
    }
    Some(ModelInput {
        part,
        matrices: transforms(floats, instances)?,
    })
}

fn read_connectors(w: &mut Words<'_>, instances: usize) -> Option<ModelConnectors> {
    let count = w.count()?;
    let rows = w.take(count.checked_mul(KEPT_CONNECTOR_WORDS)?)?;
    let mut connectors = Vec::with_capacity(count);
    for row in rows.as_chunks::<KEPT_CONNECTOR_WORDS>().0 {
        connectors.push(ModelConnector {
            origin: [row[0] as i32, row[1] as i32, row[2] as i32],
            axis: row[3] as i32 as i8,
            gender: (row[4] & 0xff) as u8,
            source: ((row[4] >> 8) & 0xff) as u8,
            status: ((row[4] >> 16) & 0xff) as u8,
            instance: row[5],
            shape: u16::try_from(row[6]).ok()?,
            connector: row[7],
        });
    }
    let instance_start = w.take(instances + 1)?.to_vec();
    Some(ModelConnectors {
        connectors,
        instance_start,
    })
}

fn read_volumes(words: &[u32], floats: &[f64]) -> Option<ModelVolumes> {
    let mut w = Words::new(words);
    let cell_x0 = w.signed()?;
    let cell_z0 = w.signed()?;
    let width = w.count()?;
    let depth = w.count()?;
    let cells = width.checked_mul(depth)?;
    let slab_count = w.count()?;
    let bottom = w.take(cells)?.iter().map(|&v| v as i32).collect();
    let top = w.take(cells)?.iter().map(|&v| v as i32).collect();
    let groups = w.count()?;
    let entries = w.count()?;
    let parts = CellPartsWords {
        start: w.take(groups.checked_add(1)?)?.to_vec(),
        instance: w.take(entries)?.to_vec(),
        cell_box: w.take(entries.checked_mul(4)?)?.to_vec(),
        height_box: w.take(entries.checked_mul(2)?)?.to_vec(),
    };
    let has_flats = w.next()? != 0;
    let slabs = floats.get(..slab_count.checked_mul(BOX_FLOATS)?)?.to_vec();
    let flats = if has_flats {
        let columns = w.count()?;
        let no_stud = w.signed()?;
        let count = w.count()?;
        let origin = floats.get(slabs.len()..slabs.len() + 2)?;
        let flat = w.take(count)?.iter().map(|&v| v as u8).collect();
        let stud = w.take(count)?.iter().map(|&v| v as i32).collect();
        let top = w.take(count)?.iter().map(|&v| v as i32).collect();
        if columns == 0 && count > 0 {
            return None;
        }
        Some(FlatTops {
            min_x: origin[0],
            min_z: origin[1],
            columns,
            flat,
            stud,
            top,
            no_stud,
        })
    } else {
        None
    };
    Some(ModelVolumes::of(
        &Columns {
            cell_x0,
            cell_z0,
            width,
            depth,
            bottom,
            top,
            slabs,
        },
        parts,
        flats,
    ))
}

fn write_volumes(out: &mut Vec<u32>, volumes: &ModelVolumes) {
    out.extend_from_slice(&[
        volumes.min_cell_x as u32,
        volumes.min_cell_z as u32,
        volumes.max_cell_x as u32,
        volumes.max_cell_z as u32,
        volumes.cells.len() as u32,
    ]);
    for cell in &volumes.cells {
        out.extend(cell.map(|v| v as u32));
    }
    out.extend(volumes.grid.iter().map(|&g| g as u32));
}

fn write_studs(out: &mut Vec<u32>, studs: &ModelStuds) {
    out.extend_from_slice(&[studs.studs.len() as u32, studs.line_connector.len() as u32]);
    for s in &studs.studs {
        out.push(s.instance as u32);
        out.extend(s.solid.map(|v| v as u32));
        out.push(s.axis as i32 as u32);
    }
    out.extend_from_slice(&studs.line_start);
    out.extend_from_slice(&studs.line_connector);
}

impl State {
    fn part_tables(&self) -> Vec<PartConnectors> {
        self.models
            .parts
            .iter()
            .map(|p| p.connectors.clone())
            .collect()
    }

    pub fn model(&mut self, op: u32, a: u32, b: u32, c: u32) -> i32 {
        match op {
            OP_PART => self.model_part(a),
            OP_PRIMITIVES => match self.floats.get(..(a as usize).saturating_mul(BOX_FLOATS)) {
                Some(boxes) => {
                    self.models.primitives = boxes.as_chunks::<BOX_FLOATS>().0.to_vec();
                    0
                }
                None => BAD_STAGING,
            },
            OP_KEEP_CONNECTORS => self.keep_connectors(),
            OP_VOLUMES => match read_volumes(&self.words, &self.floats) {
                Some(volumes) => {
                    self.out.clear();
                    write_volumes(&mut self.out, &volumes);
                    0
                }
                None => BAD_STAGING,
            },
            OP_STUDS => self.model_studs(),
            OP_BOXES => {
                let Some(measured) = self.floats.get(..(a as usize).saturating_mul(BOX_FLOATS))
                else {
                    return BAD_STAGING;
                };
                self.out.clear();
                self.out
                    .extend(part_boxes(measured).into_iter().map(|v| v as u32));
                a as i32
            }
            OP_OUT_LEN => self.out.len() as i32,
            OP_CLEAR => {
                self.models.release();
                self.out = Vec::new();
                self.words = Vec::new();
                self.floats = Vec::new();
                0
            }
            OP_ARTICULATION => {
                self.out.clear();
                if let Some(table) = &mut self.models.table {
                    if let ArticulationState::Pending(input) = &table.articulation {
                        table.articulation = ArticulationState::Computed(encoded_articulation(
                            input,
                            table.input.matrices.as_flattened(),
                        ));
                    }
                    if let ArticulationState::Computed(encoded) = &table.articulation {
                        self.out.extend_from_slice(encoded);
                    }
                }
                0
            }
            OP_MATE => self.model_mate(a, b, c as i32),
            OP_MATE_SHAPES => self.model_mate_shapes(a as usize, b as usize, c as usize),
            #[cfg(feature = "track")]
            OP_TRACK_CATALOG => self.model_track_catalog(),
            #[cfg(feature = "track")]
            OP_TRACK => self.model_track(),
            _ => MODEL_BAD_OP,
        }
    }

    fn model_mate_shapes(&mut self, shapes: usize, sections: usize, group_units: usize) -> i32 {
        let staged = crate::faces::StagedShapes {
            words: &self.words,
            floats: &self.floats,
            shapes,
            sections,
            group_units,
        };
        let Ok(read) = crate::faces::read_shapes(&staged) else {
            return BAD_STAGING;
        };
        let flags_at = shapes * crate::faces::SHAPE_WORDS + sections + group_units;
        let Some(flags) = self.words.get(flags_at..flags_at + shapes) else {
            return BAD_STAGING;
        };
        self.models
            .unmodelled
            .extend(flags.iter().map(|&flag| flag != 0));
        self.models.mate_shapes.extend(read);
        self.models.mate_shapes.len() as i32
    }

    fn model_mate(&mut self, male: u32, female: u32, offset: i32) -> i32 {
        let separate = !self.models.mate_shapes.is_empty();
        let shapes = if separate {
            &self.models.mate_shapes
        } else {
            self.shapes.all()
        };
        let (Some(m), Some(f)) = (shapes.get(male as usize), shapes.get(female as usize)) else {
            return MODEL_UNKNOWN_SHAPE;
        };
        let unmodelled = separate
            && (self.models.unmodelled[male as usize] || self.models.unmodelled[female as usize]);
        let kin = m.twin_profile().family == f.twin_profile().family;
        let mate = brick_connect::Mate::new(m, f);
        let ranges = mate.offsets();
        let per = f64::from(brick_math::units::SIXTEENTHS_PER_LDU);
        let span = [
            f64::from(offset).max(0.0),
            (m.length() * per).min(f64::from(offset) + f.length() * per),
            m.widest_male().max(f.widest_female()) * per,
            m.widest_male(),
            f.widest_female(),
            m.length() * per,
            f.length() * per,
        ];
        let (spins, free) = mate.freedom(offset);
        let out = &mut self.models.mate_out;
        out.clear();
        out.reserve(256);
        let engaged = if unmodelled || !kin {
            &[]
        } else {
            ranges.ranges()
        };
        out.push(engaged.len() as u32);
        for &[from, to] in engaged {
            out.extend_from_slice(&[from as u32, to as u32]);
        }
        for value in span {
            float_words(value, out);
        }
        out.extend_from_slice(&[u32::from(spins), u32::from(free)]);
        out.as_mut_ptr() as usize as u32 as i32
    }

    fn model_part(&mut self, slot: u32) -> i32 {
        let Some(part) = read_part(&self.words, &self.floats) else {
            return BAD_STAGING;
        };
        let slot = slot as usize;
        if self.models.parts.len() <= slot {
            self.models.parts.resize_with(slot + 1, KeptPart::default);
        }
        self.models.parts[slot] = part;
        0
    }

    fn keep_connectors(&mut self) -> i32 {
        let mut w = Words::new(&self.words);
        let Some(input) = read_input(&mut w, &self.floats, &self.models.parts) else {
            return BAD_STAGING;
        };
        let Some(connectors) = read_connectors(&mut w, input.part.len()) else {
            return BAD_STAGING;
        };
        self.models.table = Some(TableKeep {
            connectors,
            input,
            articulation: ArticulationState::Computed(Vec::new()),
        });
        0
    }

    fn model_studs(&mut self) -> i32 {
        let Some(table) = self.models.table.as_ref() else {
            return MODEL_UNKNOWN;
        };
        let mut input = table.input.clone();
        for slot in &mut input.part {
            if !self
                .models
                .parts
                .get(*slot as usize)
                .is_some_and(|part| part.has_connectors)
            {
                *slot = NO_PART;
            }
        }
        let instances = input.part.len();
        let Some(slots) = self.words.get(..instances) else {
            return BAD_STAGING;
        };
        let stud_slots = slots.to_vec();
        let parts = self.part_tables();
        let studs: Vec<Option<Vec<PartStud>>> =
            self.models.parts.iter().map(|p| p.studs.clone()).collect();
        let built = build_studs(
            &parts,
            &studs,
            &self.models.primitives,
            &input,
            &stud_slots,
            &table.connectors.connectors,
        );
        self.out.clear();
        write_studs(&mut self.out, &built);
        self.models.release();
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> State {
        State::from_plugins(None)
    }

    #[test]
    fn builds_volumes_without_keeping_them() {
        let mut state = state();
        state.words = vec![0, 0, 1, 1, 0, 0, 3, 0, 0, 0, 0];
        state.floats = vec![0.0];
        assert_eq!(state.model(OP_VOLUMES, 0, 0, 0), 0);
        assert_eq!(state.out, vec![0, 0, 0, 0, 1, 0, 0, 0, 24, 0, 0]);
        assert!(state.models.table.is_none());
    }

    fn staged_table(state: &mut State) {
        state.floats = vec![-6.0, 0.0, -6.0, 6.0, 4.0, 6.0];
        assert_eq!(state.model(OP_PRIMITIVES, 1, 0, 0), 0);
        state.words = vec![HAS_CONNECTORS | HAS_STUDS, 1, 1, 0, 0, 2, 0, 0, 0, 0, 0];
        state.floats = vec![0.0; 6];
        state
            .floats
            .extend([1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        assert_eq!(state.model(OP_PART, 0, 0, 0), 0);
        state.words = vec![1, 0, 1, 320, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        state.floats = vec![0.0, 1.0, 0.0, 20.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        assert_eq!(state.model(OP_KEEP_CONNECTORS, 0, 0, 0), 0);
    }

    #[test]
    fn builds_studs_from_the_staged_table_and_releases_it() {
        let mut state = state();
        staged_table(&mut state);
        state.words = vec![0];
        assert_eq!(state.model(OP_STUDS, 0, 0, 0), 0);
        assert_eq!(state.out[0], 1);
        assert!(state.models.table.is_none());
        assert!(state.models.parts.is_empty());
        assert!(state.models.primitives.is_empty());
        assert_eq!(state.model(OP_STUDS, 0, 0, 0), MODEL_UNKNOWN);
    }

    #[test]
    fn releases_the_staged_model_when_the_module_is_cleared() {
        let mut state = state();
        staged_table(&mut state);
        assert!(state.models.table.is_some());
        assert!(!state.models.parts.is_empty());
        assert!(!state.models.primitives.is_empty());
        assert_eq!(state.model(OP_CLEAR, 0, 0, 0), 0);
        assert!(state.models.table.is_none());
        assert!(state.models.parts.is_empty());
        assert!(state.models.primitives.is_empty());
        assert!(state.words.is_empty() && state.floats.is_empty() && state.out.is_empty());
        assert_eq!(state.model(OP_STUDS, 0, 0, 0), MODEL_UNKNOWN);
    }

    #[test]
    fn refuses_a_mating_section_code_past_the_vocabulary() {
        let mut state = state();
        let past = brick_connect::constants::section::ALL
            .iter()
            .copied()
            .map(u32::from)
            .max()
            .map_or(0, |last| last + 1);
        state.words = vec![1, 0, 1, 0, past, 0];
        state.floats = vec![6.0, 4.0];
        assert_eq!(state.model(OP_MATE_SHAPES, 1, 1, 0), BAD_STAGING);
        assert!(state.models.mate_shapes.is_empty());
        state.words = vec![1, 0, 1, 0, 0, 1];
        assert_eq!(state.model(OP_MATE_SHAPES, 1, 1, 0), 1);
        assert_eq!(state.models.unmodelled, vec![true]);
    }

    #[test]
    fn an_unmodelled_mating_shape_never_mates() {
        let mut state = state();
        state.words = vec![1, 0, 1, 0, 2, 0, 1, 0, 0, 0, 0, 0];
        state.floats = vec![6.0, 4.0, 6.0, 4.0];
        assert_eq!(state.model(OP_MATE_SHAPES, 2, 2, 0), 2);
        state.model(OP_MATE, 0, 1, 0);
        assert_eq!(state.models.mate_out[0], 1);
        let mut state = State::from_plugins(None);
        state.words = vec![1, 0, 1, 0, 2, 0, 1, 0, 0, 0, 1, 0];
        state.floats = vec![6.0, 4.0, 6.0, 4.0];
        assert_eq!(state.model(OP_MATE_SHAPES, 2, 2, 0), 2);
        state.model(OP_MATE, 0, 1, 0);
        assert_eq!(state.models.mate_out[0], 0);
    }

    #[test]
    fn a_group_only_ball_mates_only_a_socket_of_its_own_size() {
        let sphere = u32::from(brick_connect::constants::section::SPHERE);
        let group: Vec<u32> = "ball".encode_utf16().map(u32::from).collect();
        let units = group.len() as u32;
        let mate = |socket: f64| {
            let mut state = state();
            state.words = vec![8, 0, 1, units, 8, 0, 1, units, sphere, sphere];
            state.words.extend(group.iter().chain(&group));
            state.words.extend([0, 0]);
            state.floats = vec![4.0, 0.0, socket, 0.0];
            assert_eq!(state.model(OP_MATE_SHAPES, 2, 2, 2 * units), 2);
            state.model(OP_MATE, 0, 1, 0);
            state.models.mate_out[0]
        };
        assert_eq!([mate(4.0), mate(6.0)], [1, 0]);
    }
}
