use brick_layout::model_connectors::{
    model_table, ModelTable, Submodels, TableError, TableFace, TableInstances, TableParts,
    TRANSFORM_FLOATS,
};

use crate::faces::{read_shapes, StagedShapes, SECTION_FLOATS, SHAPE_WORDS};
use crate::state::State;
use crate::STATE;

pub const BAD_TABLE_STAGING: i32 = -180;
pub const TABLE_REFUSED: i32 = -181;
const FACE_WORDS: usize = 7;
const FACE_FLOATS: usize = 6;
const DIMENSIONS: usize = 3;

pub struct TableCounts {
    pub shapes: usize,
    pub sections: usize,
    pub group_units: usize,
    pub parts: usize,
    pub faces: usize,
    pub instances: usize,
    pub submodels: usize,
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_model_table(
    shapes: u32,
    sections: u32,
    group_units: u32,
    parts: u32,
    faces: u32,
    instances: u32,
    submodels: u32,
) -> i32 {
    let counts = TableCounts {
        shapes: shapes as usize,
        sections: sections as usize,
        group_units: group_units as usize,
        parts: parts as usize,
        faces: faces as usize,
        instances: instances as usize,
        submodels: submodels as usize,
    };
    STATE.with_borrow_mut(|state| state.model_table(&counts))
}

struct Cursor<'a, T> {
    items: &'a [T],
    at: usize,
}

impl<'a, T> Cursor<'a, T> {
    fn take(&mut self, count: usize) -> Option<&'a [T]> {
        let end = self.at.checked_add(count)?;
        let taken = self.items.get(self.at..end)?;
        self.at = end;
        Some(taken)
    }
}

fn vector(floats: &[f64]) -> [f64; DIMENSIONS] {
    [floats[0], floats[1], floats[2]]
}

fn table_face(words: &[u32], floats: &[f64]) -> Option<TableFace> {
    let &[shape, gender, axis, x, y, z, piece] = words else {
        return None;
    };
    Some(TableFace {
        shape,
        gender: u8::try_from(gender).ok()?,
        axis: i8::try_from(axis as i32).ok()?,
        origin: [x as i32, y as i32, z as i32],
        free_origin: vector(floats),
        free_axis: vector(&floats[DIMENSIONS..]),
        piece: u16::try_from(piece).ok()?,
    })
}

const fn refusal_detail(error: TableError) -> u32 {
    match error {
        TableError::Matrices => 1,
        TableError::PartStarts => 2,
        TableError::Face { .. } => 3,
        TableError::Part { .. } => 4,
        TableError::Parent { .. } => 5,
        TableError::Owner { .. } => 6,
    }
}

fn signed(words: &[u32]) -> Vec<i32> {
    words.iter().map(|&word| word as i32).collect()
}

fn write_table(out: &mut Vec<u32>, table: &ModelTable) {
    out.clear();
    out.extend([
        table.exposed.len() as u32,
        table.clips.len() as u32,
        table.mates.len() as u32,
        table.off_lattice,
        table.without_connectors,
    ]);
    for row in &table.exposed {
        let [x, y, z] = row.origin;
        out.extend([
            row.instance,
            row.connector,
            row.axis as u32,
            x as u32,
            y as u32,
            z as u32,
        ]);
    }
    out.extend(&table.instance_start);
    for clip in &table.clips {
        out.extend([
            clip.row,
            clip.from as u32,
            clip.to as u32,
            u32::from(clip.closes),
        ]);
    }
    for mate in &table.mates {
        out.extend([
            mate.male_instance,
            mate.female_instance,
            mate.male_connector,
            mate.female_connector,
            u32::from(mate.pass),
            mate.axis as u32,
            mate.offset as u32,
        ]);
    }
}

impl State {
    pub fn model_table(&mut self, counts: &TableCounts) -> i32 {
        let staged_shapes = StagedShapes {
            words: &self.words,
            floats: &self.floats,
            shapes: counts.shapes,
            sections: counts.sections,
            group_units: counts.group_units,
        };
        let shapes = match read_shapes(&staged_shapes) {
            Ok(shapes) => shapes,
            Err(error) => {
                self.detail = error.code();
                return BAD_TABLE_STAGING;
            }
        };
        let mut words = Cursor {
            items: &self.words,
            at: counts.shapes * SHAPE_WORDS + counts.sections + counts.group_units,
        };
        let mut floats = Cursor {
            items: &self.floats,
            at: counts.sections * SECTION_FLOATS,
        };
        let nested = counts.submodels > 0;
        let staged = (|| {
            let starts = words.take(counts.parts + 1)?;
            let face_words = words.take(counts.faces * FACE_WORDS)?;
            let face_floats = floats.take(counts.faces * FACE_FLOATS)?;
            let faces = face_words
                .as_chunks::<FACE_WORDS>()
                .0
                .iter()
                .zip(face_floats.as_chunks::<FACE_FLOATS>().0)
                .map(|(words, floats)| table_face(words, floats))
                .collect::<Option<Vec<_>>>()?;
            let part = words.take(counts.instances)?;
            let parent = signed(words.take(counts.submodels)?);
            let of_part = signed(words.take(if nested { counts.instances } else { 0 })?);
            let matrices = floats.take(counts.instances * TRANSFORM_FLOATS)?;
            let submodel_matrices = floats.take(counts.submodels * TRANSFORM_FLOATS)?;
            Some((
                starts,
                faces,
                part,
                parent,
                of_part,
                matrices,
                submodel_matrices,
            ))
        })();
        let Some((starts, faces, part, parent, of_part, matrices, submodel_matrices)) = staged
        else {
            self.detail = 0;
            return BAD_TABLE_STAGING;
        };
        let parts = TableParts {
            faces: &faces,
            starts,
        };
        let instances = TableInstances {
            part,
            matrices,
            submodels: nested.then_some(Submodels {
                parent: &parent,
                matrices: submodel_matrices,
                of_part: &of_part,
            }),
        };
        match model_table(&shapes, &parts, &instances) {
            Ok(table) => {
                write_table(&mut self.out, &table);
                let exposed = table.exposed.len() as i32;
                self.models
                    .remember_table(table, faces, starts, part, matrices, shapes);
                exposed
            }
            Err(error) => {
                self.detail = refusal_detail(error);
                TABLE_REFUSED
            }
        }
    }
}
