use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::lattice::ModelLattice;
use crate::mesh::{ColorGroup, Mesh, WELD_EPSILON_LDU};
use brick_geom::clip::{clip_to_box, polygon_area};
use brick_ldraw::colors::is_translucent_file_colour;
use brick_ldraw::flatten::INHERIT_COLOR;
use brick_math::affine::{Affine, Vec3};
use brick_math::units::{PLATE_LDU, STUD_LDU};

pub const CELL_LDU: [i64; 3] = [STUD_LDU as i64, PLATE_LDU as i64, STUD_LDU as i64];
pub const CELL_MARGIN_LDU: f64 = 2.0 * WELD_EPSILON_LDU;
pub const VOXEL_NOTE: &str = "model far meshes voxelize the standard-detail body triangles (studs excluded) of every drawn part onto 20 x 8 x 20 LDU cells on the model's stud lattice, colour each cell by the largest clipped area of the faces it lies behind, downward ones only where it has no other, and greedy-mesh the cell faces that are exposed or sit behind a see-through cell into one primitive per colour";
const STUD_CENTRE_TO_CELL_EDGE_LDU: i64 = STUD_LDU as i64 / 2;
const EMPTY: u32 = u32::MAX;
const AREA_TIE_LDU2: f64 = 1e-6;
const LEVEL_NORMAL: f64 = 1e-6;

pub struct VoxelPart<'a> {
    pub mesh: &'a Mesh,
    pub color: u32,
    pub matrix: &'a Affine,
}

#[derive(Clone, Debug, PartialEq)]
pub enum VoxelError {
    NoLattice,
    FractionalPhaseLayer(f64),
    Empty,
}

impl std::fmt::Display for VoxelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VoxelError::NoLattice => write!(f, "model has no lattice"),
            VoxelError::FractionalPhaseLayer(y) => {
                write!(f, "phase layer at y = {y} is not on a whole LDU")
            }
            VoxelError::Empty => write!(f, "model has no body triangles to voxelize"),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct VoxelGrid {
    pub origin: [i64; 3],
    pub dims: [usize; 3],
    pub cells: Vec<u32>,
    pub colors: Vec<u32>,
    pub see_through: BTreeSet<u32>,
}

impl VoxelGrid {
    pub fn count(&self) -> usize {
        self.cells.len()
    }

    fn dense(&self) -> Vec<u32> {
        let mut dense = vec![EMPTY; self.dims[0] * self.dims[1] * self.dims[2]];
        for (&cell, &color) in self.cells.iter().zip(&self.colors) {
            dense[cell as usize] = color;
        }
        dense
    }
}

type CellKey = (i64, i64, i64);
type CellAreas = HashMap<CellKey, BTreeMap<u32, f64>>;

pub fn grid_phase(lattice: &ModelLattice) -> Result<[i64; 3], VoxelError> {
    let layer = lattice.phase_layer_y;
    if layer.fract() != 0.0 {
        return Err(VoxelError::FractionalPhaseLayer(layer));
    }
    Ok([
        (i64::from(lattice.phase[0]) - STUD_CENTRE_TO_CELL_EDGE_LDU).rem_euclid(CELL_LDU[0]),
        (layer as i64).rem_euclid(CELL_LDU[1]),
        (i64::from(lattice.phase[1]) - STUD_CENTRE_TO_CELL_EDGE_LDU).rem_euclid(CELL_LDU[2]),
    ])
}

fn area_inside_cell(triangle: &[Vec3; 3], low: Vec3, high: Vec3) -> f64 {
    polygon_area(&clip_to_box(triangle, low, high))
}

fn cell_range(min: f64, max: f64, phase: i64, size: i64) -> (i64, i64) {
    let size = size as f64;
    let phase = phase as f64;
    (
        ((min - phase - CELL_MARGIN_LDU) / size).floor() as i64,
        ((max - phase + CELL_MARGIN_LDU) / size).floor() as i64,
    )
}

fn accumulate_triangle(triangle: &[Vec3; 3], color: u32, phase: [i64; 3], areas: &mut CellAreas) {
    let mut ranges = [(0, 0); 3];
    for (axis, range) in ranges.iter_mut().enumerate() {
        let lo = triangle
            .iter()
            .map(|p| p[axis])
            .fold(f64::INFINITY, f64::min);
        let hi = triangle
            .iter()
            .map(|p| p[axis])
            .fold(f64::NEG_INFINITY, f64::max);
        *range = cell_range(lo, hi, phase[axis], CELL_LDU[axis]);
    }
    for i in ranges[0].0..=ranges[0].1 {
        for j in ranges[1].0..=ranges[1].1 {
            for k in ranges[2].0..=ranges[2].1 {
                let index = [i, j, k];
                let mut low = [0.0; 3];
                let mut high = [0.0; 3];
                for axis in 0..3 {
                    let edge = (phase[axis] + index[axis] * CELL_LDU[axis]) as f64;
                    low[axis] = edge + CELL_MARGIN_LDU;
                    high[axis] = edge + CELL_LDU[axis] as f64 - CELL_MARGIN_LDU;
                }
                let area = area_inside_cell(triangle, low, high);
                if area > 0.0 {
                    *areas
                        .entry((i, j, k))
                        .or_default()
                        .entry(color)
                        .or_default() += area;
                }
            }
        }
    }
}

fn is_see_through(color: u32, translucent: &HashSet<u32>) -> bool {
    translucent.contains(&color) || is_translucent_file_colour(color)
}

fn moved_behind_its_face(triangle: &[Vec3; 3], mirrored: bool) -> Option<[Vec3; 3]> {
    let [a, b, c] = *triangle;
    let edge = |to: Vec3| [0, 1, 2].map(|axis| to[axis] - a[axis]);
    let (u, v) = (edge(b), edge(c));
    let cross = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ];
    let length = cross.iter().map(|value| value * value).sum::<f64>().sqrt();
    if length == 0.0 {
        return None;
    }
    let outward = cross.map(|value| value / if mirrored { -length } else { length });
    if outward[1] < -LEVEL_NORMAL {
        return None;
    }
    Some(
        triangle
            .map(|point| [0, 1, 2].map(|axis| point[axis] - outward[axis] * 2.0 * CELL_MARGIN_LDU)),
    )
}

fn largest_area(areas: &BTreeMap<u32, f64>, drawn_as: impl Fn(u32) -> bool) -> Option<u32> {
    let mut best: Option<(u32, f64)> = None;
    for (&color, &area) in areas {
        if drawn_as(color) && best.is_none_or(|(_, top)| area > top + AREA_TIE_LDU2) {
            best = Some((color, area));
        }
    }
    best.map(|(color, _)| color)
}

fn cell_color(
    seen: Option<&BTreeMap<u32, f64>>,
    all: &BTreeMap<u32, f64>,
    translucent: &HashSet<u32>,
) -> u32 {
    let from_seen_first = |see_through: bool| {
        seen.into_iter().chain([all]).find_map(|areas| {
            largest_area(areas, |color| {
                is_see_through(color, translucent) == see_through
            })
        })
    };
    from_seen_first(false)
        .or_else(|| from_seen_first(true))
        .unwrap_or(INHERIT_COLOR)
}

pub fn voxelize(
    parts: &[VoxelPart],
    lattice: &ModelLattice,
    translucent: &HashSet<u32>,
) -> Result<VoxelGrid, VoxelError> {
    let phase = grid_phase(lattice)?;
    let mut areas = CellAreas::new();
    let mut seen_areas = CellAreas::new();
    for part in parts {
        let mirrored = part.matrix.determinant() < 0.0;
        let positions = part.mesh.positions.as_chunks::<3>().0;
        for group in &part.mesh.groups {
            let color = if group.color == INHERIT_COLOR {
                part.color
            } else {
                group.color
            };
            for corners in group.indices.as_chunks::<3>().0 {
                let triangle = corners.map(|index| {
                    let p = positions[index as usize];
                    part.matrix
                        .apply([f64::from(p[0]), f64::from(p[1]), f64::from(p[2])])
                });
                accumulate_triangle(&triangle, color, phase, &mut areas);
                if let Some(behind) = moved_behind_its_face(&triangle, mirrored) {
                    accumulate_triangle(&behind, color, phase, &mut seen_areas);
                }
            }
        }
    }
    if areas.is_empty() {
        return Err(VoxelError::Empty);
    }
    let mut min = [i64::MAX; 3];
    let mut max = [i64::MIN; 3];
    for &(i, j, k) in areas.keys() {
        for (axis, value) in [i, j, k].into_iter().enumerate() {
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    let dims = [0, 1, 2].map(|axis| (max[axis] - min[axis] + 1) as usize);
    let mut cells: Vec<(u32, u32)> = areas
        .iter()
        .map(|(&(i, j, k), all)| {
            let x = (i - min[0]) as usize;
            let y = (j - min[1]) as usize;
            let z = (k - min[2]) as usize;
            let linear = x + dims[0] * (y + dims[1] * z);
            let seen = seen_areas.get(&(i, j, k));
            (linear as u32, cell_color(seen, all, translucent))
        })
        .collect();
    brick_math::sort(&mut cells);
    Ok(VoxelGrid {
        origin: [0, 1, 2].map(|axis| phase[axis] + min[axis] * CELL_LDU[axis]),
        dims,
        cells: cells.iter().map(|&(cell, _)| cell).collect(),
        colors: cells.iter().map(|&(_, color)| color).collect(),
        see_through: cells
            .iter()
            .map(|&(_, color)| color)
            .filter(|&color| is_see_through(color, translucent))
            .collect(),
    })
}

struct FaceBuilder<'a> {
    grid: &'a VoxelGrid,
    positions: Vec<f32>,
    normals: Vec<f32>,
    groups: BTreeMap<u32, Vec<u32>>,
}

impl FaceBuilder<'_> {
    fn corner(&self, axis: usize, plane: usize, u: usize, v: usize, a: usize, b: usize) -> Vec3 {
        let mut cell = [0usize; 3];
        cell[axis] = plane;
        cell[u] = a;
        cell[v] = b;
        [0, 1, 2].map(|k| (self.grid.origin[k] + cell[k] as i64 * CELL_LDU[k]) as f64)
    }

    fn quad(&mut self, axis: usize, positive: bool, plane: usize, rect: [usize; 4], color: u32) {
        let u = (axis + 1) % 3;
        let v = (axis + 2) % 3;
        let [a0, b0, a1, b1] = rect;
        let mut corners = [
            self.corner(axis, plane, u, v, a0, b0),
            self.corner(axis, plane, u, v, a1, b0),
            self.corner(axis, plane, u, v, a1, b1),
            self.corner(axis, plane, u, v, a0, b1),
        ];
        if !positive {
            corners.reverse();
        }
        let mut normal = [0.0f32; 3];
        normal[axis] = if positive { 1.0 } else { -1.0 };
        let first = (self.positions.len() / 3) as u32;
        for corner in corners {
            self.positions.extend(corner.map(|value| value as f32));
            self.normals.extend(normal);
        }
        self.groups.entry(color).or_default().extend([
            first,
            first + 1,
            first + 2,
            first,
            first + 2,
            first + 3,
        ]);
    }
}

pub fn greedy_mesh(grid: &VoxelGrid) -> Mesh {
    let dense = grid.dense();
    let dims = grid.dims;
    let at = |cell: [isize; 3]| -> u32 {
        if (0..3).any(|k| cell[k] < 0 || cell[k] as usize >= dims[k]) {
            return EMPTY;
        }
        dense[cell[0] as usize + dims[0] * (cell[1] as usize + dims[1] * cell[2] as usize)]
    };
    let mut builder = FaceBuilder {
        grid,
        positions: Vec::new(),
        normals: Vec::new(),
        groups: BTreeMap::new(),
    };
    for axis in 0..3 {
        let u = (axis + 1) % 3;
        let v = (axis + 2) % 3;
        for positive in [false, true] {
            let step: isize = if positive { 1 } else { -1 };
            for slice in 0..dims[axis] {
                let mut mask = vec![EMPTY; dims[u] * dims[v]];
                for b in 0..dims[v] {
                    for a in 0..dims[u] {
                        let mut cell = [0isize; 3];
                        cell[axis] = slice as isize;
                        cell[u] = a as isize;
                        cell[v] = b as isize;
                        let color = at(cell);
                        if color == EMPTY {
                            continue;
                        }
                        cell[axis] += step;
                        let beside = at(cell);
                        let shows_through = grid.see_through.contains(&beside)
                            && !grid.see_through.contains(&color);
                        if beside == EMPTY || shows_through {
                            mask[a + dims[u] * b] = color;
                        }
                    }
                }
                let plane = if positive { slice + 1 } else { slice };
                for b in 0..dims[v] {
                    let mut a = 0;
                    while a < dims[u] {
                        let color = mask[a + dims[u] * b];
                        if color == EMPTY {
                            a += 1;
                            continue;
                        }
                        let mut width = 1;
                        while a + width < dims[u] && mask[a + width + dims[u] * b] == color {
                            width += 1;
                        }
                        let mut height = 1;
                        'grow: while b + height < dims[v] {
                            for da in 0..width {
                                if mask[a + da + dims[u] * (b + height)] != color {
                                    break 'grow;
                                }
                            }
                            height += 1;
                        }
                        for db in 0..height {
                            for da in 0..width {
                                mask[a + da + dims[u] * (b + db)] = EMPTY;
                            }
                        }
                        builder.quad(axis, positive, plane, [a, b, a + width, b + height], color);
                        a += width;
                    }
                }
            }
        }
    }
    let groups: Vec<ColorGroup> = builder
        .groups
        .into_iter()
        .map(|(color, indices)| ColorGroup { color, indices })
        .collect();
    let triangles: usize = groups.iter().map(|group| group.indices.len() / 3).sum();
    Mesh {
        positions: builder.positions,
        normals: builder.normals,
        groups,
        file_order: (0u32..).take(triangles).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_box(mesh: &mut Mesh, min: Vec3, max: Vec3) {
        let first = (mesh.positions.len() / 3) as u32;
        for i in 0..8 {
            let corner = [
                if i & 1 == 0 { min[0] } else { max[0] },
                if i & 2 == 0 { min[1] } else { max[1] },
                if i & 4 == 0 { min[2] } else { max[2] },
            ];
            mesh.positions.extend(corner.map(|v| v as f32));
            mesh.normals.extend([0.0, 1.0, 0.0]);
        }
        let faces = [
            [0, 1, 3, 2],
            [4, 6, 7, 5],
            [0, 4, 5, 1],
            [2, 3, 7, 6],
            [0, 2, 6, 4],
            [1, 5, 7, 3],
        ];
        for [a, b, c, d] in faces {
            mesh.groups[0]
                .indices
                .extend([a, c, b, a, d, c].map(|k| first + k));
        }
    }

    #[test]
    fn a_hollow_one_by_one_brick_fills_its_three_plate_cells_and_no_neighbour() {
        let mut mesh = Mesh {
            groups: vec![ColorGroup {
                color: INHERIT_COLOR,
                indices: Vec::new(),
            }],
            ..Mesh::default()
        };
        push_box(&mut mesh, [-10.0, -24.0, -10.0], [10.0, 0.0, 10.0]);
        push_box(&mut mesh, [-6.0, -24.0, -6.0], [6.0, -4.0, 6.0]);
        let at = Affine {
            m: [
                1.0, 0.0, 0.0, 40.0, 0.0, 1.0, 0.0, 24.0, 0.0, 0.0, 1.0, -20.0,
            ],
        };
        let part = VoxelPart {
            mesh: &mesh,
            color: 4,
            matrix: &at,
        };
        let lattice = ModelLattice {
            phase: [0, 0],
            phase_layer_y: 24.0,
            phase_layer_votes: 1,
            phase_layer_agreeing: 1,
            aabb_min: [30.0, 0.0, -30.0],
            aabb_max: [50.0, 24.0, -10.0],
            framed: false,
            seat_offset: [0.0, 0.0],
            base_studs: None,
            seats_at_underside: false,
        };
        let grid = voxelize(&[part], &lattice, &HashSet::new()).expect("voxelizes");
        assert_eq!(grid.origin, [30, 0, -30]);
        assert_eq!(grid.dims, [1, 3, 1]);
        assert_eq!(grid.colors, [4, 4, 4]);
        assert_eq!(greedy_mesh(&grid).triangle_count(), 12);
    }

    const FLAT_LATTICE: ModelLattice = ModelLattice {
        phase: [0, 0],
        phase_layer_y: 0.0,
        phase_layer_votes: 1,
        phase_layer_agreeing: 1,
        aabb_min: [-10.0, -4.0, -10.0],
        aabb_max: [10.0, 0.0, 10.0],
        framed: false,
        seat_offset: [0.0, 0.0],
        base_studs: None,
        seats_at_underside: false,
    };

    fn plate_with_a_printed_top(print: u32) -> Mesh {
        let mut mesh = Mesh {
            groups: [INHERIT_COLOR, print]
                .map(|color| ColorGroup {
                    color,
                    indices: Vec::new(),
                })
                .into(),
            ..Mesh::default()
        };
        push_box(&mut mesh, FLAT_LATTICE.aabb_min, FLAT_LATTICE.aabb_max);
        let top = 6 * 3..6 * 4;
        mesh.groups[1].indices = mesh.groups[0].indices.drain(top).collect();
        mesh
    }

    #[test]
    fn a_plate_whose_top_lies_on_a_cell_plane_takes_the_colour_of_its_print_mirrored_or_not() {
        const GREEN: u32 = 2;
        const DARK_GREY: u32 = 8;
        let mesh = plate_with_a_printed_top(DARK_GREY);
        let mirrored = Affine {
            m: [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        let colors = [Affine::IDENTITY, mirrored].map(|matrix| {
            let part = VoxelPart {
                mesh: &mesh,
                color: GREEN,
                matrix: &matrix,
            };
            voxelize(&[part], &FLAT_LATTICE, &HashSet::new())
                .expect("voxelizes")
                .colors
        });
        assert_eq!(colors, [[DARK_GREY], [DARK_GREY]]);
    }

    #[test]
    fn a_face_behind_a_see_through_cell_is_drawn_and_the_see_through_cell_draws_none_toward_it() {
        const RED: u32 = 4;
        const CLEAR: u32 = 47;
        let triangles = |see_through: &[u32]| {
            let mesh = greedy_mesh(&VoxelGrid {
                origin: [0, 0, 0],
                dims: [2, 1, 1],
                cells: vec![0, 1],
                colors: vec![RED, CLEAR],
                see_through: see_through.iter().copied().collect(),
            });
            [RED, CLEAR].map(|color| {
                mesh.groups
                    .iter()
                    .filter(|group| group.color == color)
                    .map(|group| group.indices.len() / 3)
                    .sum::<usize>()
            })
        };
        assert_eq!(triangles(&[]), [10, 10]);
        assert_eq!(triangles(&[CLEAR]), [12, 10]);
        assert_eq!(triangles(&[RED, CLEAR]), [10, 10]);
    }
}
