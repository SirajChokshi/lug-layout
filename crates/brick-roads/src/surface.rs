use brick_math::units::STUD_LDU;

pub const NO_TOP: i32 = -0x4000_0000;
pub const NO_STUD: i32 = -0x4000_0000;

pub(crate) const STUD: i64 = STUD_LDU as i64;
const WORD_BITS: usize = 64;
pub(crate) const HALF_STUD: i64 = STUD / 2;
pub(crate) const SIDES: u8 = 4;
pub(crate) const SIDE_DX: [i32; 4] = [-1, 1, 0, 0];
pub(crate) const SIDE_DZ: [i32; 4] = [0, 0, -1, 1];
pub(crate) const SIDE_LINE_OFFSET: [i32; 4] = [0, 1, 0, 1];
const QUARTER_TURN_COS: [i64; 4] = [1, 0, -1, 0];
const QUARTER_TURN_SIN: [i64; 4] = [0, 1, 0, -1];
pub(crate) const QUARTER_TURNS: u8 = 4;

pub(crate) fn cos_of(rot: u8) -> i64 {
    QUARTER_TURN_COS[usize::from(rot % QUARTER_TURNS)]
}

pub(crate) fn sin_of(rot: u8) -> i64 {
    QUARTER_TURN_SIN[usize::from(rot % QUARTER_TURNS)]
}

pub(crate) fn across_x(side: u8) -> bool {
    side < 2
}

pub fn closes_road_edge(
    top: i64,
    beside_top: i64,
    beside_stud: i64,
    beside_occupied: bool,
) -> bool {
    beside_occupied
        && (beside_top == i64::from(NO_TOP)
            || beside_top > top
            || beside_stud == i64::from(NO_STUD))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PoseError {
    Height,
    Rotation,
    Lattice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OpenRun {
    pub across_x: bool,
    pub outward: i64,
    pub line: i64,
    pub from: i64,
    pub to: i64,
}

pub struct RoadSurface {
    pub(crate) min_x: i64,
    pub(crate) min_z: i64,
    pub(crate) columns: usize,
    pub(crate) rows: usize,
    pub(crate) top: Vec<i32>,
    pub(crate) stud: Vec<i32>,
    pub(crate) road: Vec<u8>,
    pub(crate) occupied: Vec<u8>,
    pub(crate) stamps: [Stamp; 4],
    pub(crate) present_cells: usize,
    pub(crate) lowest_road_top: Option<i64>,
    pub(crate) open_runs: Vec<OpenRun>,
    pub(crate) patches: Vec<crate::contact::RoadPatch>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct SurfaceCells {
    pub top: Vec<i32>,
    pub stud: Vec<i32>,
    pub road: Vec<u8>,
    pub occupied: Vec<u8>,
}

impl RoadSurface {
    pub fn new(
        id: u32,
        min_x: i32,
        min_z: i32,
        columns: usize,
        rows: usize,
        cells: SurfaceCells,
    ) -> Option<RoadSurface> {
        let count = columns.checked_mul(rows)?;
        let SurfaceCells {
            top,
            stud,
            road,
            occupied,
        } = cells;
        if top.len() != count || stud.len() != count || road.len() != count {
            return None;
        }
        if occupied.len() != count {
            return None;
        }
        let mut surface = RoadSurface {
            min_x: i64::from(min_x),
            min_z: i64::from(min_z),
            columns,
            rows,
            top,
            stud,
            road,
            occupied,
            stamps: Default::default(),
            present_cells: 0,
            lowest_road_top: None,
            open_runs: Vec::new(),
            patches: Vec::new(),
        };
        surface.present_cells = surface.top.iter().filter(|&&top| top != NO_TOP).count();
        surface.lowest_road_top = surface
            .road
            .iter()
            .zip(&surface.top)
            .filter(|(&road, _)| road != 0)
            .map(|(_, &top)| i64::from(top))
            .min();
        surface.open_runs = surface.local_open_runs();
        for turn in 0..QUARTER_TURNS {
            surface.stamps[usize::from(turn)] =
                Stamp::new(&surface, id * 4 + u32::from(turn), turn);
        }
        Some(surface)
    }

    pub fn set_patches(&mut self, patches: Vec<crate::contact::RoadPatch>) {
        self.patches = patches;
    }

    pub fn reach_ldu(&self) -> usize {
        let side = self
            .min_x
            .unsigned_abs()
            .max(self.min_z.unsigned_abs())
            .saturating_add((self.columns.max(self.rows) as u64).saturating_mul(STUD as u64));
        usize::try_from(side.saturating_mul(3)).unwrap_or(usize::MAX)
    }

    pub(crate) fn stamp(&self, rot: u8) -> &Stamp {
        &self.stamps[usize::from(rot % QUARTER_TURNS)]
    }

    pub(crate) fn cell_top(&self, cell: usize) -> i64 {
        i64::from(self.top[cell])
    }

    fn nothing_meets_at(&self, column: i64, row: i64, top: i64) -> bool {
        if column < 0 || row < 0 || column >= self.columns as i64 || row >= self.rows as i64 {
            return true;
        }
        let beside = row as usize * self.columns + column as usize;
        let beside_top = self.cell_top(beside);
        if beside_top == top {
            return false;
        }
        !closes_road_edge(
            top,
            beside_top,
            i64::from(self.stud[beside]),
            self.occupied[beside] != 0,
        )
    }

    fn open_face(&self, column: usize, row: usize, step_column: i64, step_row: i64) -> bool {
        if column >= self.columns || row >= self.rows {
            return false;
        }
        let cell = row * self.columns + column;
        if self.road[cell] != 1 {
            return false;
        }
        self.nothing_meets_at(
            column as i64 + step_column,
            row as i64 + step_row,
            self.cell_top(cell),
        )
    }

    fn local_open_runs(&self) -> Vec<OpenRun> {
        let mut runs = Vec::new();
        for outward in [-1i64, 1] {
            let beyond = i64::from(outward > 0);
            for column in 0..self.columns {
                let mut start = None;
                for row in 0..=self.rows {
                    let open = self.open_face(column, row, outward, 0);
                    if open && start.is_none() {
                        start = Some(row);
                    }
                    let Some(first) = start else { continue };
                    if open {
                        continue;
                    }
                    runs.push(OpenRun {
                        across_x: true,
                        outward,
                        line: self.min_x + (column as i64 + beyond) * STUD,
                        from: self.min_z + first as i64 * STUD,
                        to: self.min_z + row as i64 * STUD,
                    });
                    start = None;
                }
            }
            for row in 0..self.rows {
                let mut start = None;
                for column in 0..=self.columns {
                    let open = self.open_face(column, row, 0, outward);
                    if open && start.is_none() {
                        start = Some(column);
                    }
                    let Some(first) = start else { continue };
                    if open {
                        continue;
                    }
                    runs.push(OpenRun {
                        across_x: false,
                        outward,
                        line: self.min_z + (row as i64 + beyond) * STUD,
                        from: self.min_x + first as i64 * STUD,
                        to: self.min_x + column as i64 * STUD,
                    });
                    start = None;
                }
            }
        }
        runs
    }
}

#[derive(Clone, Copy)]
struct StampCell {
    column: i64,
    row: i64,
    top: i64,
    present: bool,
    occupied: bool,
    stud: i64,
    road: u8,
}

struct SeamEdge {
    cell: u32,
    side: u8,
    line: i64,
    along: i64,
    closed: bool,
}

#[derive(Default)]
pub(crate) struct Stamp {
    pub id: u32,
    pub anchor_x: i64,
    pub anchor_z: i64,
    pub width: i64,
    pub depth: i64,
    pub column: Vec<i32>,
    pub row: Vec<i32>,
    pub top: Vec<i64>,
    pub present: Vec<bool>,
    pub present_words: Vec<u64>,
    pub covered: Vec<bool>,
    pub stud: Vec<i64>,
    pub road: Vec<u8>,
    pub levels: Vec<i64>,
    pub lowest_road_top: Option<i64>,
    pub seam_cell: Vec<u32>,
    pub seam_side: Vec<u8>,
    pub seam_closed: Vec<bool>,
    pub seam_line_end: Vec<u32>,
}

impl Stamp {
    fn new(surface: &RoadSurface, id: u32, turn: u8) -> Stamp {
        let cos = cos_of(turn);
        let sin = sin_of(turn);
        let count = surface.columns * surface.rows;
        let mut corners = Vec::with_capacity(count);
        for row in 0..surface.rows {
            for column in 0..surface.columns {
                let local_x = surface.min_x + column as i64 * STUD + HALF_STUD;
                let local_z = surface.min_z + row as i64 * STUD + HALF_STUD;
                corners.push((
                    cos * local_x + sin * local_z - HALF_STUD,
                    -sin * local_x + cos * local_z - HALF_STUD,
                ));
            }
        }
        let anchor_x = corners.iter().map(|corner| corner.0).min().unwrap_or(0);
        let anchor_z = corners.iter().map(|corner| corner.1).min().unwrap_or(0);
        let mut cells: Vec<StampCell> = corners
            .iter()
            .enumerate()
            .map(|(index, &(corner_x, corner_z))| {
                let top = surface.cell_top(index);
                StampCell {
                    column: (corner_x - anchor_x) / STUD,
                    row: (corner_z - anchor_z) / STUD,
                    top,
                    present: top != i64::from(NO_TOP),
                    occupied: surface.occupied[index] != 0,
                    stud: i64::from(surface.stud[index]),
                    road: surface.road[index],
                }
            })
            .collect();
        brick_math::sort_by_key(&mut cells, |cell| (cell.row, cell.column));
        let even = turn.is_multiple_of(2);
        let width = if even { surface.columns } else { surface.rows } as i64;
        let depth = if even { surface.rows } else { surface.columns } as i64;
        let mut levels: Vec<i64> = Vec::new();
        for cell in cells.iter().filter(|cell| cell.present) {
            if !levels.contains(&cell.top) {
                levels.push(cell.top);
            }
        }
        let lowest_road_top = cells
            .iter()
            .filter(|cell| cell.present && cell.road != 0)
            .map(|cell| cell.top)
            .min();
        let edges = seam_edges(&cells, width, depth);
        let mut seam_line_end = Vec::new();
        for (e, edge) in edges.iter().enumerate() {
            let same_line = edges.get(e + 1).is_some_and(|next| {
                across_x(next.side) == across_x(edge.side) && next.line == edge.line
            });
            if !same_line {
                seam_line_end.push(e as u32 + 1);
            }
        }
        let mut present_words = vec![0u64; cells.len().div_ceil(WORD_BITS) + 1];
        for (index, cell) in cells.iter().enumerate() {
            if cell.present {
                present_words[index / WORD_BITS] |= 1 << (index % WORD_BITS);
            }
        }
        Stamp {
            id,
            anchor_x,
            anchor_z,
            width,
            depth,
            present_words,
            column: cells.iter().map(|cell| cell.column as i32).collect(),
            row: cells.iter().map(|cell| cell.row as i32).collect(),
            top: cells.iter().map(|cell| cell.top).collect(),
            present: cells.iter().map(|cell| cell.present).collect(),
            covered: cells
                .iter()
                .map(|cell| cell.present || cell.occupied)
                .collect(),
            stud: cells.iter().map(|cell| cell.stud).collect(),
            road: cells.iter().map(|cell| cell.road).collect(),
            levels,
            lowest_road_top,
            seam_cell: edges.iter().map(|edge| edge.cell).collect(),
            seam_side: edges.iter().map(|edge| edge.side).collect(),
            seam_closed: edges.iter().map(|edge| edge.closed).collect(),
            seam_line_end,
        }
    }

    pub fn cells(&self) -> usize {
        self.column.len()
    }

    pub fn present_run(&self, from: usize) -> u32 {
        let word = from / WORD_BITS;
        let shift = from % WORD_BITS;
        let low = self.present_words[word] >> shift;
        let high = if shift == 0 {
            0
        } else {
            self.present_words[word + 1] << (WORD_BITS - shift)
        };
        (low | high) as u32
    }

    pub fn owns_cell(&self, column: i64, row: i64) -> bool {
        let inside = column >= 0 && column < self.width && row >= 0 && row < self.depth;
        inside && self.covered[(row * self.width + column) as usize]
    }
}

fn seam_edges(cells: &[StampCell], width: i64, depth: i64) -> Vec<SeamEdge> {
    let at = |column: i64, row: i64| -> Option<&StampCell> {
        let inside = column >= 0 && column < width && row >= 0 && row < depth;
        if inside {
            cells.get((row * width + column) as usize)
        } else {
            None
        }
    };
    let mut edges = Vec::new();
    for (c, cell) in cells.iter().enumerate() {
        if !cell.present {
            continue;
        }
        for side in 0..SIDES {
            let s = usize::from(side);
            let beside = at(
                cell.column + i64::from(SIDE_DX[s]),
                cell.row + i64::from(SIDE_DZ[s]),
            );
            if beside.is_some_and(|beside| beside.present && beside.top == cell.top) {
                continue;
            }
            let across = across_x(side);
            edges.push(SeamEdge {
                cell: c as u32,
                side,
                line: if across { cell.column } else { cell.row } + i64::from(SIDE_LINE_OFFSET[s]),
                along: if across { cell.row } else { cell.column },
                closed: beside.is_some_and(|beside| {
                    closes_road_edge(cell.top, beside.top, beside.stud, beside.occupied)
                }),
            });
        }
    }
    brick_math::sort_by_key(&mut edges, |edge| {
        (!across_x(edge.side), edge.line, edge.along)
    });
    edges
}
