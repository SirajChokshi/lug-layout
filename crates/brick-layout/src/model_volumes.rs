use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_math::zeta16::js_round;

pub const EMPTY_COLUMN: i32 = -1;
pub const BOX_FLOATS: usize = 6;
pub const NO_PARTS: i32 = -1;

const STUD: f64 = STUD_LDU as f64;
const PER_LDU: f64 = SIXTEENTHS_PER_LDU as f64;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Columns {
    pub cell_x0: i32,
    pub cell_z0: i32,
    pub width: usize,
    pub depth: usize,
    pub bottom: Vec<i32>,
    pub top: Vec<i32>,
    pub slabs: Vec<f64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct CellPartsWords {
    pub start: Vec<u32>,
    pub instance: Vec<u32>,
    pub cell_box: Vec<u32>,
    pub height_box: Vec<u32>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct FlatTops {
    pub min_x: f64,
    pub min_z: f64,
    pub columns: usize,
    pub flat: Vec<u8>,
    pub stud: Vec<i32>,
    pub top: Vec<i32>,
    pub no_stud: i32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelVolumes {
    pub min_cell_x: i32,
    pub min_cell_z: i32,
    pub max_cell_x: i32,
    pub max_cell_z: i32,
    pub cells: Vec<[i32; 5]>,
    pub parts: CellPartsWords,
    pub flats: Option<FlatTops>,
    pub grid: Vec<i32>,
}

pub fn to_int32(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }
    let truncated = value.trunc();
    if truncated.abs() < 9_007_199_254_740_992.0 {
        truncated as i64 as i32
    } else {
        let wrapped = truncated % 4_294_967_296.0;
        (wrapped as i64) as i32
    }
}

pub fn identified_sixteenths(ldu: f64) -> Option<f64> {
    let sixteenths = js_round(ldu * PER_LDU);
    let residual = (ldu * PER_LDU - sixteenths).abs() / PER_LDU;
    (residual <= IDENTIFY_ACCEPTED_LDU).then_some(sixteenths)
}

pub fn low_sixteenths(ldu: f64) -> f64 {
    identified_sixteenths(ldu).unwrap_or_else(|| (ldu * PER_LDU).floor())
}

pub fn high_sixteenths(ldu: f64) -> f64 {
    identified_sixteenths(ldu).unwrap_or_else(|| (ldu * PER_LDU).ceil())
}

pub fn part_boxes(measured: &[f64]) -> Vec<i32> {
    measured
        .as_chunks::<BOX_FLOATS>()
        .0
        .iter()
        .flat_map(|b| {
            (0..BOX_FLOATS).map(move |k| {
                let sixteenths = if k < 3 {
                    low_sixteenths(b[k])
                } else {
                    high_sixteenths(b[k])
                };
                to_int32(sixteenths)
            })
        })
        .collect()
}

fn slab_bottoms(columns: &Columns) -> Vec<f64> {
    let (width, depth) = (columns.width as f64, columns.depth as f64);
    let mut bottoms: Vec<f64> = vec![0.0; columns.width * columns.depth];
    for b in columns.slabs.as_chunks::<BOX_FLOATS>().0 {
        let i0 = (b[0] / STUD).floor() - f64::from(columns.cell_x0);
        let i1 = ((b[3] / STUD).ceil() - f64::from(columns.cell_x0)).min(width);
        let j0 = (b[2] / STUD).floor() - f64::from(columns.cell_z0);
        let j1 = ((b[5] / STUD).ceil() - f64::from(columns.cell_z0)).min(depth);
        let (i0, j0) = (i0.max(0.0), j0.max(0.0));
        let mut j = j0;
        while j < j1 {
            let mut i = i0;
            while i < i1 {
                let c = (j * width + i) as usize;
                bottoms[c] = bottoms[c].min(b[1]);
                i += 1.0;
            }
            j += 1.0;
        }
    }
    bottoms
}

impl ModelVolumes {
    pub fn of(columns: &Columns, parts: CellPartsWords, flats: Option<FlatTops>) -> Self {
        let slabs = slab_bottoms(columns);
        let mut cells = Vec::new();
        let mut grid = vec![NO_PARTS; columns.width * columns.depth];
        for j in 0..columns.depth {
            for i in 0..columns.width {
                let c = j * columns.width + i;
                let top = columns.top.get(c).copied().unwrap_or(EMPTY_COLUMN);
                if top == EMPTY_COLUMN {
                    continue;
                }
                let bottom = columns.bottom.get(c).copied().unwrap_or(0) * PLATE_LDU;
                let bottom = if bottom == 0 {
                    to_int32(slabs[c].floor())
                } else {
                    bottom
                };
                grid[c] = cells.len() as i32;
                cells.push([
                    columns.cell_x0 + i as i32,
                    columns.cell_z0 + j as i32,
                    bottom,
                    top * PLATE_LDU,
                    c as i32,
                ]);
            }
        }
        ModelVolumes {
            min_cell_x: columns.cell_x0,
            min_cell_z: columns.cell_z0,
            max_cell_x: columns.cell_x0 + columns.width as i32 - 1,
            max_cell_z: columns.cell_z0 + columns.depth as i32 - 1,
            cells,
            parts,
            flats,
            grid,
        }
    }

    pub fn cell_at(&self, cell_x: i32, cell_z: i32) -> i32 {
        let width = self.max_cell_x - self.min_cell_x + 1;
        let (i, j) = (cell_x - self.min_cell_x, cell_z - self.min_cell_z);
        if i < 0 || j < 0 || i >= width || cell_z > self.max_cell_z {
            return NO_PARTS;
        }
        self.grid
            .get((j * width + i) as usize)
            .copied()
            .unwrap_or(NO_PARTS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns() -> Columns {
        Columns {
            cell_x0: -1,
            cell_z0: 2,
            width: 2,
            depth: 2,
            bottom: vec![0, 1, 0, 0],
            top: vec![3, 2, EMPTY_COLUMN, 1],
            slabs: vec![-20.0, -5.5, 40.0, 0.0, 0.0, 60.0],
        }
    }

    #[test]
    fn keeps_only_filled_columns_and_lowers_a_ground_column_to_its_slab() {
        let volumes = ModelVolumes::of(&columns(), CellPartsWords::default(), None);
        assert_eq!(
            volumes.cells,
            vec![[-1, 2, -6, 24, 0], [0, 2, 8, 16, 1], [0, 3, 0, 8, 3]]
        );
        assert_eq!(volumes.grid, vec![0, 1, NO_PARTS, 2]);
        assert_eq!(
            (
                volumes.min_cell_x,
                volumes.min_cell_z,
                volumes.max_cell_x,
                volumes.max_cell_z
            ),
            (-1, 2, 0, 3)
        );
        assert_eq!(volumes.cell_at(0, 3), 2);
        assert_eq!(volumes.cell_at(-1, 3), NO_PARTS);
        assert_eq!(volumes.cell_at(1, 2), NO_PARTS);
    }

    #[test]
    fn rounds_part_boxes_outward_to_sixteenths_unless_they_identify() {
        let boxes = part_boxes(&[0.0, 1.0 / 16.0, -0.01, 10.0, 0.5, 2.01]);
        assert_eq!(boxes, vec![0, 1, -1, 160, 8, 33]);
        assert_eq!(to_int32(f64::NAN), 0);
        assert_eq!(to_int32(-3.9), -3);
    }
}
