use crate::compile::CompiledPart;
use brick_ldraw::flatten::StudReference;
use brick_math::identify::{
    identifies, sixteenths, IDENTIFY_LDU, IDENTIFY_REPRESENTATION_GUARD_LDU,
};
use brick_math::units::SIXTEENTHS_PER_LDU;
use brick_math::units::STUD_LDU;
use brick_solid::top_surface::{TopCell, TopSurface};

const CELL: i64 = STUD_LDU as i64 * SIXTEENTHS_PER_LDU as i64;
const HALF_CELL: i64 = CELL / 2;
const IDENTIFIED_SIXTEENTHS: f64 =
    (IDENTIFY_LDU + IDENTIFY_REPRESENTATION_GUARD_LDU) * SIXTEENTHS_PER_LDU as f64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    NotRoad,
    Flat,
    Pocket,
}

fn upright(stud: &StudReference) -> bool {
    let m = &stud.matrix.m;
    let (x, y, z) = (m[1], m[5], m[9]);
    let length = (x * x + y * y + z * z).sqrt();
    length != 0.0
        && identifies(x / length)
        && identifies(y / length - 1.0)
        && identifies(z / length)
}

struct Cells<'a> {
    surface: &'a TopSurface,
    top: i64,
    kind: Vec<Kind>,
    sunk: Vec<bool>,
}

impl Cells<'_> {
    fn near(&self, x: f64, z: f64, reach: f64) -> Vec<(usize, f64, f64)> {
        let cell = CELL as f64;
        let [origin_x, origin_z] = self.surface.origin.map(|v| v as f64);
        let near_column = ((x - origin_x) / cell).floor() as i64;
        let near_row = ((z - origin_z) / cell).floor() as i64;
        let mut found = Vec::new();
        for row in (near_row - 1).max(0)..=(near_row + 1).min(self.surface.rows as i64 - 1) {
            for column in
                (near_column - 1).max(0)..=(near_column + 1).min(self.surface.columns as i64 - 1)
            {
                let dx = x - (origin_x + (column * CELL + HALF_CELL) as f64);
                let dz = z - (origin_z + (row * CELL + HALF_CELL) as f64);
                if dx.abs() < reach && dz.abs() < reach {
                    found.push((
                        row as usize * self.surface.columns + column as usize,
                        dx,
                        dz,
                    ));
                }
            }
        }
        found
    }

    fn place_stud(&mut self, x: i64, y: i64, z: i64) {
        for (cell, dx, dz) in self.near(x as f64, z as f64, CELL as f64) {
            if y == self.top {
                self.kind[cell] = Kind::NotRoad;
            } else if dx == 0.0 && dz == 0.0 && y < self.top && self.kind[cell] == Kind::Pocket {
                self.sunk[cell] = true;
            }
        }
    }

    fn block_around(&mut self, x: f64, y: f64, z: f64) {
        let at_top = match sixteenths(y) {
            Some(height) => height == self.top,
            None => {
                (y * SIXTEENTHS_PER_LDU as f64 - self.top as f64).abs() <= IDENTIFIED_SIXTEENTHS
            }
        };
        if !at_top {
            return;
        }
        let per_ldu = SIXTEENTHS_PER_LDU as f64;
        for (cell, _, _) in self.near(
            x * per_ldu,
            z * per_ldu,
            CELL as f64 + IDENTIFIED_SIXTEENTHS,
        ) {
            self.kind[cell] = Kind::NotRoad;
        }
    }
}

pub fn road_cells(surface: &TopSurface, top: i64, studs: &[StudReference]) -> usize {
    if surface.top != top {
        return 0;
    }
    let mut cells = Cells {
        surface,
        top,
        kind: surface
            .cells
            .iter()
            .map(|cell| match cell {
                TopCell::Flat => Kind::Flat,
                TopCell::Pocket => Kind::Pocket,
                TopCell::Open | TopCell::Undecided => Kind::NotRoad,
            })
            .collect(),
        sunk: vec![false; surface.cells.len()],
    };
    for stud in studs.iter().filter(|stud| upright(stud)) {
        let m = &stud.matrix.m;
        match (sixteenths(m[3]), sixteenths(m[7]), sixteenths(m[11])) {
            (Some(x), Some(y), Some(z)) => cells.place_stud(x, y, z),
            _ => cells.block_around(m[3], m[7], m[11]),
        }
    }
    cells
        .kind
        .iter()
        .zip(&cells.sunk)
        .filter(|(kind, sunk)| **kind == Kind::Flat || (**kind == Kind::Pocket && **sunk))
        .count()
}

pub fn lone_part_road_cells(part: &CompiledPart) -> usize {
    let (Some(surface), Some([_, highest])) = (&part.top_surface, part.mesh.bounds()) else {
        return 0;
    };
    sixteenths(f64::from(highest[1])).map_or(0, |top| road_cells(surface, top, &part.studs))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::compile::{compile_part, CompileOptions, RollingMode};
    use brick_extract::technic::TechnicPrimitives;
    use brick_ldraw::library::{Library, Lod};

    struct Files(HashMap<String, String>);

    impl Library for Files {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    fn plate(studs: &str) -> String {
        format!(
            "0 Custom 2 x 2 plate
4 16 -20 0 -20 20 0 -20 20 0 20 -20 0 20
4 16 -20 8 20 20 8 20 20 8 -20 -20 8 -20
4 16 -20 0 -20 -20 8 -20 20 8 -20 20 0 -20
4 16 20 0 20 20 8 20 -20 8 20 -20 0 20
4 16 -20 0 20 -20 8 20 -20 8 -20 -20 0 -20
4 16 20 0 -20 20 8 -20 20 8 20 20 0 20
{studs}"
        )
    }

    fn road_cells_of(text: &str) -> usize {
        let library = Files(HashMap::from([(
            "parts/user-made-plate.dat".to_string(),
            text.to_string(),
        )]));
        let options = CompileOptions {
            lod: Lod::Standard,
            stud_primitives: vec!["stud.dat".to_string()],
            unofficial_allowlist: Vec::new(),
            technic: TechnicPrimitives::default(),
            rolling_mode: RollingMode::Skip,
        };
        let part =
            compile_part(&library, "user-made-plate.dat", &options).expect("the plate compiles");
        lone_part_road_cells(&part)
    }

    const LEFT_STUDS: &str = "1 16 -10 0 -10 1 0 0 0 1 0 0 0 1 stud.dat
1 16 -10 0 10 1 0 0 0 1 0 0 0 1 stud.dat
";
    const RIGHT_STUDS: &str = "1 16 10 0 -10 1 0 0 0 1 0 0 0 1 stud.dat
1 16 10 0 10 1 0 0 0 1 0 0 0 1 stud.dat
";

    #[test]
    fn a_flat_top_cell_with_no_stud_on_it_is_road_and_a_studded_cell_is_not() {
        let road_plate = plate(LEFT_STUDS);
        let plain_plate = plate(&format!("{LEFT_STUDS}{RIGHT_STUDS}"));
        let sideways_studs = plate(
            "1 16 -20 -10 -10 0 1 0 -1 0 0 0 0 1 stud.dat
1 16 -20 -10 10 0 1 0 -1 0 0 0 0 1 stud.dat
",
        );
        assert_eq!(
            [&road_plate, &plain_plate, &sideways_studs].map(|text| road_cells_of(text)),
            [2, 0, 4]
        );
    }
}
