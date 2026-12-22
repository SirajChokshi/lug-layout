use crate::closed_sides::{sides_closed, SixteenthBox, Triangle};
use brick_connect::constants::axis;
use brick_connect::{FaceSection, Gender, Mate, MatingFace, SnapShape};
use brick_extract::PartRecords;
use brick_ldraw::flatten::StudReference;
use brick_math::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_solid::mesh::Mesh;
use brick_solid::part_facts::{Admission, FactsLedger, FactsPart, PartFacts};
use brick_solid::top_surface::{TopCell, TopSurface};
use serde_json::{json, Value};

const STUD: i64 = STUD_LDU as i64 * SIXTEENTHS_PER_LDU as i64;
const HALF_STUD: i64 = STUD / 2;
const PLATE: i64 = PLATE_LDU as i64 * SIXTEENTHS_PER_LDU as i64;
const STACKED: i32 = 0;
const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;
const STUD_X_UP: usize = 1;
const STUD_Y_UP: usize = 5;
const STUD_Z_UP: usize = 9;
const STUD_X: usize = 3;
const STUD_Y: usize = 7;
const STUD_Z: usize = 11;

#[derive(Clone, Debug, PartialEq)]
pub struct PierCourse {
    pub plates: i64,
    pub columns: usize,
    pub rows: usize,
    pub centre: [i64; 2],
    pub top: i64,
    pub bottom: i64,
    studs: Vec<SnapShape>,
    holes: Vec<SnapShape>,
}

impl PierCourse {
    pub fn stacks_on(&self, lower: &PierCourse) -> bool {
        lower.studs.iter().all(|stud| {
            self.holes
                .iter()
                .all(|hole| Mate::new(stud, hole).offsets().contains(STACKED))
        })
    }

    fn walls(&self) -> SixteenthBox {
        let half_width = self.columns as i64 * HALF_STUD;
        let half_depth = self.rows as i64 * HALF_STUD;
        SixteenthBox {
            min: [
                self.centre[0] - half_width,
                self.bottom,
                self.centre[1] - half_depth,
            ],
            max: [
                self.centre[0] + half_width,
                self.top,
                self.centre[1] + half_depth,
            ],
        }
    }
}

struct Face {
    gender: Gender,
    at: Option<([i64; 3], u8)>,
    shape: SnapShape,
}

impl Face {
    fn of(face: &MatingFace) -> Option<Face> {
        Some(Face {
            gender: face.gender,
            at: face
                .sixteenths
                .zip(face.direction)
                .map(|(at, axis)| (at.map(i64::from), axis)),
            shape: SnapShape::of_face(face).ok()?,
        })
    }

    fn facing(&self, gender: Gender, axis: u8) -> Option<[i64; 3]> {
        match self.at {
            Some((at, along)) if self.gender == gender && along == axis => Some(at),
            _ => None,
        }
    }
}

struct Grid {
    columns: usize,
    rows: usize,
    min: [i64; 2],
    max: [i64; 2],
}

fn sorted_unique(values: impl Iterator<Item = i64>) -> Vec<i64> {
    let mut sorted: Vec<i64> = values.collect();
    sorted.sort_unstable();
    sorted.dedup();
    sorted
}

fn even_pitch(values: &[i64]) -> bool {
    values.windows(2).all(|pair| pair[1] - pair[0] == STUD)
}

impl Grid {
    fn of(cells: &[[i64; 2]]) -> Option<Grid> {
        let xs = sorted_unique(cells.iter().map(|cell| cell[0]));
        let zs = sorted_unique(cells.iter().map(|cell| cell[1]));
        let mut distinct = cells.to_vec();
        distinct.sort_unstable();
        distinct.dedup();
        if distinct.len() != cells.len() || cells.len() != xs.len() * zs.len() {
            return None;
        }
        if !even_pitch(&xs) || !even_pitch(&zs) {
            return None;
        }
        Some(Grid {
            columns: xs.len(),
            rows: zs.len(),
            min: [xs.first()? - HALF_STUD, zs.first()? - HALF_STUD],
            max: [xs.last()? + HALF_STUD, zs.last()? + HALF_STUD],
        })
    }

    fn holds(&self, [x, z]: [i64; 2]) -> bool {
        x > self.min[0] && x < self.max[0] && z > self.min[1] && z < self.max[1]
    }

    fn cells(&self) -> Vec<[i64; 2]> {
        (0..self.columns as i64)
            .flat_map(|column| {
                (0..self.rows as i64).map(move |row| {
                    [
                        self.min[0] + HALF_STUD + column * STUD,
                        self.min[1] + HALF_STUD + row * STUD,
                    ]
                })
            })
            .collect()
    }
}

fn scaled(ldu: f32) -> f64 {
    f64::from(ldu) * f64::from(SIXTEENTHS_PER_LDU)
}

fn bounds_are_grid(mesh: &Mesh, grid: &Grid, top: i64, bottom: i64) -> bool {
    let Some([min, max]) = mesh.bounds() else {
        return false;
    };
    [
        (min[X], grid.min[0]),
        (max[X], grid.max[0]),
        (min[Z], grid.min[1]),
        (max[Z], grid.max[1]),
        (max[Y], top),
        (min[Y], bottom),
    ]
    .into_iter()
    .all(|(ldu, sixteenths)| scaled(ldu) == sixteenths as f64)
}

fn plan(at: [i64; 3]) -> [i64; 2] {
    [at[X], at[Z]]
}

fn vertical(axis: u8) -> bool {
    axis == axis::POS_Y || axis == axis::NEG_Y
}

fn distinct_shapes<'f>(faces: impl Iterator<Item = &'f Face>) -> Vec<SnapShape> {
    let mut shapes: Vec<SnapShape> = Vec::new();
    for face in faces {
        if !shapes.contains(&face.shape) {
            shapes.push(face.shape.clone());
        }
    }
    shapes
}

fn as_f32_sixteenths(value: f64) -> f64 {
    f64::from(value as f32) * f64::from(SIXTEENTHS_PER_LDU)
}

fn studs_fill_top(grid: &Grid, top: i64, studs: &[StudReference]) -> bool {
    let wanted = grid.cells();
    let found: Vec<[f64; 2]> = upright_studs_at(top, studs).collect();
    let on_grid = |cell: &[f64; 2]| {
        wanted
            .iter()
            .any(|[x, z]| cell[0] == *x as f64 && cell[1] == *z as f64)
    };
    let distinct = found
        .iter()
        .enumerate()
        .all(|(i, cell)| !found[..i].contains(cell));
    found.len() == wanted.len() && distinct && found.iter().all(on_grid)
}

fn triangles(mesh: &Mesh) -> Vec<Triangle> {
    let vertex = |index: u32| {
        let at = index as usize * 3;
        [
            mesh.positions[at + X],
            mesh.positions[at + Y],
            mesh.positions[at + Z],
        ]
    };
    mesh.groups
        .iter()
        .flat_map(|group| group.indices.as_chunks::<3>().0)
        .map(|&[a, b, c]| [vertex(a), vertex(b), vertex(c)])
        .collect()
}

fn readable_faces(records: &PartRecords) -> Option<Vec<Face>> {
    if !records.connectivity.unreadable.is_empty() || !records.connectors.unreadable.is_empty() {
        return None;
    }
    records
        .connectivity
        .faces
        .iter()
        .chain(&records.connectors.faces)
        .map(Face::of)
        .collect()
}

fn level(faces: &[Face], gender: Gender, axis: u8, y: i64) -> Vec<(usize, [i64; 2])> {
    faces
        .iter()
        .enumerate()
        .filter_map(|(index, face)| {
            face.facing(gender, axis)
                .filter(|at| at[Y] == y)
                .map(|at| (index, plan(at)))
        })
        .collect()
}

fn plain(faces: &[Face], mating: &[usize], grid: &Grid, bottom: i64, reach: f64) -> bool {
    faces.iter().enumerate().all(|(index, face)| {
        mating.contains(&index)
            || face.at.is_some_and(|(at, axis)| {
                vertical(axis) && grid.holds(plan(at)) && at[Y] >= bottom && at[Y] as f64 <= reach
            })
    })
}

fn upright_studs_at(top: i64, studs: &[StudReference]) -> impl Iterator<Item = [f64; 2]> + '_ {
    studs.iter().filter_map(move |stud| {
        let m = &stud.matrix.m;
        let upright = m[STUD_X_UP] == 0.0 && m[STUD_Z_UP] == 0.0 && m[STUD_Y_UP] > 0.0;
        (upright && as_f32_sixteenths(m[STUD_Y]) == top as f64)
            .then(|| [as_f32_sixteenths(m[STUD_X]), as_f32_sixteenths(m[STUD_Z])])
    })
}

fn at_cell_centre(sixteenths: i64, edge: f64) -> bool {
    (sixteenths as f64 - edge - HALF_STUD as f64) % STUD as f64 == 0.0
}

fn flat_over_grid(surface: &TopSurface, grid: &Grid, top: i64) -> bool {
    surface.top == top
        && surface.origin == grid.min
        && surface.columns == grid.columns
        && surface.rows == grid.rows
        && surface.cells.iter().all(|&cell| cell == TopCell::Flat)
}

pub fn pier_cap(
    records: &PartRecords,
    mesh: &Mesh,
    studs: &[StudReference],
    surface: Option<&TopSurface>,
) -> Option<PierCourse> {
    let faces = readable_faces(records)?;
    let surface = surface?;
    if faces
        .iter()
        .any(|face| face.facing(Gender::Male, axis::POS_Y).is_some())
    {
        return None;
    }
    let bottom = faces
        .iter()
        .filter_map(|face| face.facing(Gender::Female, axis::NEG_Y))
        .map(|at| at[Y])
        .min()?;
    let [min, max] = mesh.bounds()?;
    let top_sixteenths = scaled(max[Y]);
    if top_sixteenths.fract() != 0.0 {
        return None;
    }
    let top = top_sixteenths as i64;
    let height = top - bottom;
    if height <= 0 || height % PLATE != 0 {
        return None;
    }
    let (edge_x, edge_z) = (scaled(min[X]), scaled(min[Z]));
    let hole_faces: Vec<(usize, [i64; 2])> = level(&faces, Gender::Female, axis::NEG_Y, bottom)
        .into_iter()
        .filter(|&(_, [x, z])| at_cell_centre(x, edge_x) && at_cell_centre(z, edge_z))
        .collect();
    let cells: Vec<[i64; 2]> = hole_faces.iter().map(|&(_, cell)| cell).collect();
    let grid = Grid::of(&cells)?;
    if !bounds_are_grid(mesh, &grid, top, bottom) || !flat_over_grid(surface, &grid, top) {
        return None;
    }
    let holes: Vec<usize> = hole_faces.iter().map(|&(hole, _)| hole).collect();
    if !plain(&faces, &holes, &grid, bottom, top as f64) {
        return None;
    }
    let cap = PierCourse {
        plates: height / PLATE,
        columns: grid.columns,
        rows: grid.rows,
        centre: [
            (grid.min[0] + grid.max[0]) / 2,
            (grid.min[1] + grid.max[1]) / 2,
        ],
        top,
        bottom,
        studs: Vec::new(),
        holes: distinct_shapes(holes.iter().map(|&hole| &faces[hole])),
    };
    (upright_studs_at(top, studs).next().is_none() && sides_closed(&triangles(mesh), &cap.walls()))
        .then_some(cap)
}

struct CourseLevel {
    faces: Vec<Face>,
    top: i64,
    bottom: i64,
    grid: Grid,
    stud_faces: Vec<(usize, [i64; 2])>,
    seats: Vec<usize>,
}

fn course_level(records: &PartRecords) -> Option<CourseLevel> {
    let faces = readable_faces(records)?;
    let top = faces
        .iter()
        .filter_map(|face| face.facing(Gender::Male, axis::POS_Y))
        .map(|at| at[Y])
        .max()?;
    let bottom = faces
        .iter()
        .filter_map(|face| face.facing(Gender::Female, axis::NEG_Y))
        .map(|at| at[Y])
        .min()?;
    let height = top - bottom;
    if height <= 0 || height % PLATE != 0 {
        return None;
    }
    let stud_faces = level(&faces, Gender::Male, axis::POS_Y, top);
    let hole_faces = level(&faces, Gender::Female, axis::NEG_Y, bottom);
    let cells: Vec<[i64; 2]> = stud_faces.iter().map(|&(_, cell)| cell).collect();
    let grid = Grid::of(&cells)?;
    let seats = stud_faces
        .iter()
        .map(|&(stud, cell)| {
            hole_faces
                .iter()
                .find(|&&(hole, under)| {
                    under == cell
                        && Mate::new(&faces[stud].shape, &faces[hole].shape)
                            .offsets()
                            .contains(STACKED)
                })
                .map(|&(hole, _)| hole)
        })
        .collect::<Option<Vec<usize>>>()?;
    let reach = stud_faces.iter().fold(top as f64, |reach, &(stud, _)| {
        reach.max(top as f64 + faces[stud].shape.length() * f64::from(SIXTEENTHS_PER_LDU))
    });
    let mating: Vec<usize> = stud_faces
        .iter()
        .chain(&hole_faces)
        .map(|&(index, _)| index)
        .collect();
    plain(&faces, &mating, &grid, bottom, reach).then_some(CourseLevel {
        faces,
        top,
        bottom,
        grid,
        stud_faces,
        seats,
    })
}

fn cap_level(records: &PartRecords) -> bool {
    readable_faces(records).is_some_and(|faces| {
        faces.iter().all(|face| {
            face.facing(Gender::Male, axis::POS_Y).is_none()
                && face.at.is_some_and(|(_, along)| vertical(along))
        }) && faces
            .iter()
            .any(|face| face.facing(Gender::Female, axis::NEG_Y).is_some())
    })
}

pub fn pier_course(
    records: &PartRecords,
    mesh: &Mesh,
    studs: &[StudReference],
) -> Option<PierCourse> {
    let CourseLevel {
        faces,
        top,
        bottom,
        grid,
        stud_faces,
        seats,
        ..
    } = course_level(records)?;
    if !bounds_are_grid(mesh, &grid, top, bottom) {
        return None;
    }
    let height = top - bottom;
    let course = PierCourse {
        plates: height / PLATE,
        columns: grid.columns,
        rows: grid.rows,
        centre: [
            (grid.min[0] + grid.max[0]) / 2,
            (grid.min[1] + grid.max[1]) / 2,
        ],
        top,
        bottom,
        studs: distinct_shapes(stud_faces.iter().map(|&(stud, _)| &faces[stud])),
        holes: distinct_shapes(seats.iter().map(|&hole| &faces[hole])),
    };
    (studs_fill_top(&grid, top, studs) && sides_closed(&triangles(mesh), &course.walls()))
        .then_some(course)
}

pub const PIER_COURSES_OP: &str = "pier-courses";

pub struct PierFacts;

impl brick_plugin::Described for PierFacts {
    fn descriptor(&self) -> brick_plugin::Descriptor {
        crate::DESCRIPTOR
    }
}

type Measured = (String, PierCourse);

fn course_json((part, course): &Measured) -> Value {
    json!({
        "part": part,
        "plates": course.plates,
        "columns": course.columns,
        "rows": course.rows,
        "centreX": course.centre[0],
        "centreZ": course.centre[1],
        "topSixteenths": course.top,
        "bottomSixteenths": course.bottom,
        "mating": {
            "studs": course.studs.iter().map(shape_json).collect::<Vec<_>>(),
            "holes": course.holes.iter().map(shape_json).collect::<Vec<_>>(),
        },
    })
}

fn shape_json(shape: &SnapShape) -> Value {
    json!({
        "caps": shape.caps(),
        "slide": shape.slides(),
        "group": shape.group(),
        "sections": shape
            .sections()
            .map(|section| [f64::from(section.code), section.size, section.length])
            .collect::<Vec<_>>(),
    })
}

fn shape_of(value: &Value) -> Option<SnapShape> {
    let caps = u8::try_from(value["caps"].as_u64()?).ok()?;
    let slide = value["slide"].as_bool()?;
    let group = match &value["group"] {
        Value::Null => None,
        group => Some(group.as_str()?),
    };
    let sections = value["sections"]
        .as_array()?
        .iter()
        .map(|section| {
            let [code, size, length] = section.as_array()?.as_slice() else {
                return None;
            };
            let code = code.as_f64()?;
            if code.fract() != 0.0 || !(0.0..=f64::from(u8::MAX)).contains(&code) {
                return None;
            }
            Some(FaceSection {
                code: code as u8,
                size: size.as_f64()?,
                length: length.as_f64()?,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    SnapShape::new(caps, slide, group, &sections).ok()
}

fn shapes_of(value: &Value) -> Option<Vec<SnapShape>> {
    value.as_array()?.iter().map(shape_of).collect()
}

fn known_course(value: &Value) -> Option<Measured> {
    let integer = |key: &str| value[key].as_i64();
    Some((
        value["part"].as_str()?.to_string(),
        PierCourse {
            plates: integer("plates")?,
            columns: usize::try_from(integer("columns")?).ok()?,
            rows: usize::try_from(integer("rows")?).ok()?,
            centre: [integer("centreX")?, integer("centreZ")?],
            top: integer("topSixteenths")?,
            bottom: integer("bottomSixteenths")?,
            studs: shapes_of(&value["mating"]["studs"])?,
            holes: shapes_of(&value["mating"]["holes"])?,
        },
    ))
}

fn known_list(known: &Value, key: &str) -> Result<Vec<Measured>, String> {
    if known.is_null() {
        return Ok(Vec::new());
    }
    known[key]
        .as_array()
        .and_then(|list| list.iter().map(known_course).collect())
        .ok_or_else(|| format!("known pier {key} need their mating shapes"))
}

fn stacked_pairs(lower: &[Measured], upper: &[Measured]) -> Vec<[usize; 2]> {
    (0..lower.len())
        .flat_map(|l| {
            (0..upper.len())
                .filter(move |&u| upper[u].1.stacks_on(&lower[l].1))
                .map(move |u| [l, u])
        })
        .collect()
}

struct PierLedger {
    courses: Vec<Measured>,
    caps: Vec<Measured>,
}

impl FactsLedger for PierLedger {
    fn admits(&self, records: &PartRecords) -> Admission {
        if course_level(records).is_some() {
            Admission::Mesh
        } else if cap_level(records) {
            Admission::TopSurface
        } else {
            Admission::Refused
        }
    }

    fn note(&mut self, part: FactsPart<'_>) {
        if let Some(course) = pier_course(&part.records, part.mesh, part.studs) {
            self.courses.push((part.id.to_string(), course));
        } else if let Some(cap) = pier_cap(&part.records, part.mesh, part.studs, part.top_surface) {
            self.caps.push((part.id.to_string(), cap));
        }
    }

    fn finish(self: Box<Self>) -> Value {
        let PierLedger {
            mut courses,
            mut caps,
        } = *self;
        courses.sort_by(|(a, _), (b, _)| a.cmp(b));
        caps.sort_by(|(a, _), (b, _)| a.cmp(b));
        json!({
            "courses": courses.iter().map(course_json).collect::<Vec<_>>(),
            "stacks": stacked_pairs(&courses, &courses),
            "caps": caps.iter().map(course_json).collect::<Vec<_>>(),
            "capStacks": stacked_pairs(&courses, &caps),
        })
    }
}

impl PartFacts for PierFacts {
    fn op(&self) -> &'static str {
        PIER_COURSES_OP
    }

    fn ledger(&self, known: &Value) -> Result<Box<dyn FactsLedger>, String> {
        Ok(Box::new(PierLedger {
            courses: known_list(known, "courses")?,
            caps: known_list(known, "caps")?,
        }))
    }

    fn remember(&self, known: &Value, measured: &Value) -> Value {
        let merged = |key: &str| {
            let mut seen = std::collections::HashSet::new();
            [known, measured]
                .into_iter()
                .filter_map(|source| source[key].as_array())
                .flatten()
                .filter(|course| {
                    course["part"]
                        .as_str()
                        .is_some_and(|part| seen.insert(part.to_string()))
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        json!({ "courses": merged("courses"), "caps": merged("caps") })
    }
}
