use std::collections::BTreeSet;

use brick_ldraw::ldraw::Line;
use brick_ldraw::library::{resolve_reference, Library, Lod};
use brick_math::affine::{Affine, Vec3};

const UNITS_PER_LDU: f64 = 1_000_000.0;
const LDRAW_Y: usize = 1;
const MAX_DEPTH: usize = 64;
const MIN_POLYGON_POINTS: usize = 3;
const ROW_B: usize = 1;
const ROW_E: usize = 5;
const ROW_H: usize = 9;
const TRANSLATION_Y: usize = 7;

#[derive(Clone, Debug, PartialEq)]
pub struct StudSurface {
    pub y_ldu: f64,
    pub polygons: Vec<Vec<Vec3>>,
}

fn rounded_half_up(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

fn height_units(y_up_ldu: f64) -> f64 {
    rounded_half_up(y_up_ldu * UNITS_PER_LDU)
}

fn upward_stud_base(world: &Affine) -> Option<f64> {
    let m = &world.m;
    (m[ROW_B] == 0.0 && m[ROW_H] == 0.0 && m[ROW_E] > 0.0).then(|| -m[TRANSLATION_Y] + 0.0)
}

fn height_above(vertex: &Vec3, surface_ldu: f64) -> f64 {
    -vertex[LDRAW_Y] - surface_ldu
}

fn side_of(vertex: &Vec3, surface: f64) -> f64 {
    let difference = height_units(-vertex[LDRAW_Y]) - surface;
    if difference > 0.0 {
        1.0
    } else if difference < 0.0 {
        -1.0
    } else {
        0.0
    }
}

fn part_above(vertices: &[Vec3], surface_ldu: f64) -> Vec<Vec3> {
    let surface = height_units(surface_ldu);
    let side: Vec<f64> = vertices.iter().map(|v| side_of(v, surface)).collect();
    if !side.iter().any(|&s| s > 0.0) {
        return Vec::new();
    }
    let mut kept = Vec::new();
    let count = vertices.len();
    for k in 0..count {
        let p = &vertices[k];
        let q = &vertices[(k + 1) % count];
        let sp = side[k];
        let sq = side[(k + 1) % count];
        if sp >= 0.0 {
            kept.push(*p);
        }
        if sp * sq >= 0.0 {
            continue;
        }
        let hp = height_above(p, surface_ldu);
        let hq = height_above(q, surface_ldu);
        let t = hp / (hp - hq);
        kept.push([
            p[0] + t * (q[0] - p[0]),
            -surface_ldu + 0.0,
            p[2] + t * (q[2] - p[2]),
        ]);
    }
    kept
}

struct Walk<'a, L: Library> {
    library: &'a L,
    stud_files: BTreeSet<String>,
    bases: Vec<f64>,
    polygons: Vec<Vec<Vec3>>,
    missing: BTreeSet<String>,
}

impl<L: Library> Walk<'_, L> {
    fn visit(&mut self, reference: &str, world: &Affine, depth: usize) {
        let Some(path) = resolve_reference(self.library, Lod::Standard, reference) else {
            self.missing.insert(reference.to_string());
            return;
        };
        let Some(file) = self.library.parsed(&path) else {
            self.missing.insert(reference.to_string());
            return;
        };
        if depth > MAX_DEPTH {
            return;
        }
        for line in &file.lines {
            match line {
                Line::Triangle { points, .. } => {
                    self.polygons
                        .push(points.iter().map(|p| world.apply(*p)).collect());
                }
                Line::Quad { points, .. } => {
                    self.polygons
                        .push(points.iter().map(|p| world.apply(*p)).collect());
                }
                Line::Subfile {
                    matrix, reference, ..
                } => {
                    let placed = world.then(matrix);
                    let resolved = resolve_reference(self.library, Lod::Standard, reference);
                    if resolved.is_some_and(|path| self.stud_files.contains(&path)) {
                        if let Some(base) = upward_stud_base(&placed) {
                            self.bases.push(base);
                        }
                    } else {
                        self.visit(reference, &placed, depth + 1);
                    }
                }
                _ => {}
            }
        }
    }
}

pub fn stud_surface<L: Library>(
    library: &L,
    file: &str,
    stud_primitives: &[String],
) -> Result<Option<StudSurface>, String> {
    let stud_files = stud_primitives
        .iter()
        .filter_map(|name| resolve_reference(library, Lod::Standard, name))
        .collect();
    let mut walk = Walk {
        library,
        stud_files,
        bases: Vec::new(),
        polygons: Vec::new(),
        missing: BTreeSet::new(),
    };
    walk.visit(&file.to_lowercase(), &Affine::IDENTITY, 0);
    if !walk.missing.is_empty() {
        let missing: Vec<&str> = walk.missing.iter().map(String::as_str).collect();
        return Err(format!(
            "{file} needs files the library lacks: {}",
            missing.join(", ")
        ));
    }
    let Some(&first) = walk.bases.first() else {
        return Ok(None);
    };
    let lowest = walk.bases.iter().fold(first, |low, &base| {
        if height_units(base) < height_units(low) {
            base
        } else {
            low
        }
    });
    let y_ldu = height_units(lowest) / UNITS_PER_LDU;
    let polygons = walk
        .polygons
        .iter()
        .map(|vertices| part_above(vertices, y_ldu))
        .filter(|kept| kept.len() >= MIN_POLYGON_POINTS)
        .collect();
    Ok(Some(StudSurface { y_ldu, polygons }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    struct Files(HashMap<String, String>);

    impl Library for Files {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    fn library() -> Files {
        Files(HashMap::from([
            (
                "parts/sleeper.dat".to_string(),
                [
                    "4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10",
                    "4 16 -10 -4 -2 10 -4 -2 10 8 -2 -10 8 -2",
                    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat",
                    "1 16 0 2 0 1 0 0 0 -1 0 0 0 1 stud.dat",
                ]
                .join("\n"),
            ),
            (
                "p/stud.dat".to_string(),
                "4 16 -6 -4 -6 6 -4 -6 6 -4 6 -6 -4 6".to_string(),
            ),
        ]))
    }

    #[test]
    fn takes_the_plane_upward_studs_stand_on_and_clips_what_rises_above_it_leaving_studs_out() {
        let surface = stud_surface(&library(), "sleeper.dat", &["stud.dat".to_string()])
            .expect("the part resolves")
            .expect("it has an upward stud");

        assert_eq!(surface.y_ldu, 0.0);
        assert_eq!(
            surface.polygons,
            vec![vec![
                [-10.0, -4.0, -2.0],
                [10.0, -4.0, -2.0],
                [10.0, 0.0, -2.0],
                [-10.0, 0.0, -2.0],
            ]]
        );
    }

    #[test]
    fn reports_a_part_with_no_upward_stud_as_having_no_surface_and_names_missing_files() {
        let files = library();
        assert_eq!(stud_surface(&files, "sleeper.dat", &[]), Ok(None));
        assert_eq!(
            stud_surface(&files, "absent.dat", &["stud.dat".to_string()]),
            Err("absent.dat needs files the library lacks: absent.dat".to_string())
        );
    }
}
