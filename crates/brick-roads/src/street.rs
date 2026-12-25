use std::cmp::Reverse;

use crate::network::Side;
use crate::surface::{RoadSurface, SIDES, SIDE_DX, SIDE_DZ, STUD};

const STRONGEST_SHARE: u32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StreetSide {
    pub side: Side,
    pub line: i64,
    pub from: i64,
    pub to: i64,
    pub top: i64,
    pub cells: u32,
}

impl RoadSurface {
    pub fn street_sides(&self) -> Vec<StreetSide> {
        let Some(ground) = self.lowest_road_top else {
            return Vec::new();
        };
        let walks: Vec<StreetSide> = (0..SIDES)
            .map(|side| self.walkway_reaching(side, ground))
            .collect();
        let leading: Vec<StreetSide> = walks
            .iter()
            .enumerate()
            .filter(|(side, walk)| walk.cells > walks[side ^ 1].cells)
            .map(|(_, walk)| *walk)
            .collect();
        let strongest = leading.iter().map(|walk| walk.cells).max().unwrap_or(0);
        let mut sides: Vec<StreetSide> = leading
            .into_iter()
            .filter(|walk| walk.cells * STRONGEST_SHARE >= strongest)
            .collect();
        sides.sort_by_key(|walk| Reverse(walk.cells));
        sides
    }

    fn on_outline(&self, column: usize, row: usize, step_column: i64, step_row: i64) -> bool {
        let beyond_column = column as i64 + step_column;
        let beyond_row = row as i64 + step_row;
        if beyond_column < 0 || beyond_row < 0 {
            return true;
        }
        let (beyond_column, beyond_row) = (beyond_column as usize, beyond_row as usize);
        beyond_column >= self.columns
            || beyond_row >= self.rows
            || self.occupied[beyond_row * self.columns + beyond_column] == 0
    }

    fn walkway_reaching(&self, side: u8, ground: i64) -> StreetSide {
        let step_column = i64::from(SIDE_DX[usize::from(side)]);
        let step_row = i64::from(SIDE_DZ[usize::from(side)]);
        let across_x = step_column != 0;
        let toward_min = step_column + step_row < 0;
        let mut cells = 0;
        let mut outer: Option<i64> = None;
        let mut from = i64::MAX;
        let mut to = i64::MIN;
        for row in 0..self.rows {
            for column in 0..self.columns {
                let cell = row * self.columns + column;
                if self.road[cell] != 1
                    || self.cell_top(cell) != ground
                    || !self.on_outline(column, row, step_column, step_row)
                {
                    continue;
                }
                cells += 1;
                let (across, along) = if across_x {
                    (column as i64, row as i64)
                } else {
                    (row as i64, column as i64)
                };
                let edge = if toward_min { across } else { across + 1 };
                outer = Some(outer.map_or(edge, |known| {
                    if toward_min {
                        known.min(edge)
                    } else {
                        known.max(edge)
                    }
                }));
                from = from.min(along);
                to = to.max(along + 1);
            }
        }
        let (across_origin, along_origin) = if across_x {
            (self.min_x, self.min_z)
        } else {
            (self.min_z, self.min_x)
        };
        let side = Side::of(side);
        match outer {
            Some(outer) => StreetSide {
                side,
                line: across_origin + outer * STUD,
                from: along_origin + from * STUD,
                to: along_origin + to * STUD,
                top: ground,
                cells,
            },
            None => StreetSide {
                side,
                line: 0,
                from: 0,
                to: 0,
                top: ground,
                cells: 0,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::{SurfaceCells, NO_STUD, NO_TOP};

    const SIXTEENTHS: i32 = 16;
    const PLATE: i32 = 8;
    const WALL: i32 = 96;
    const ROOF: i32 = 240;

    fn surface_of(map: &[&str]) -> RoadSurface {
        let rows = map.len();
        let columns = map[0].len();
        let count = rows * columns;
        let mut cells = SurfaceCells {
            top: vec![NO_TOP; count],
            stud: vec![NO_STUD; count],
            road: vec![0; count],
            occupied: vec![0; count],
        };
        for (row, line) in map.iter().enumerate() {
            for (column, kind) in line.bytes().enumerate() {
                let at = row * columns + column;
                if kind == b' ' {
                    continue;
                }
                cells.occupied[at] = 1;
                match kind {
                    b'.' => {
                        cells.top[at] = 0;
                        cells.stud[at] = 0;
                    }
                    b's' => {
                        cells.top[at] = PLATE * SIXTEENTHS;
                        cells.road[at] = 1;
                    }
                    b'w' => cells.top[at] = WALL * SIXTEENTHS,
                    _ => {
                        cells.top[at] = ROOF * SIXTEENTHS;
                        cells.road[at] = 1;
                    }
                }
            }
        }
        let min_x = -(columns as i32) * STUD as i32 / 2;
        let min_z = -(rows as i32) * STUD as i32 / 2;
        RoadSurface::new(0, min_x, min_z, columns, rows, cells).expect("a whole surface")
    }

    fn sides_of(map: &[&str]) -> Vec<Side> {
        surface_of(map)
            .street_sides()
            .iter()
            .map(|street| street.side)
            .collect()
    }

    fn quarter_turned(map: &[String]) -> Vec<String> {
        let columns = map[0].len();
        (0..columns)
            .map(|column| {
                map.iter()
                    .rev()
                    .map(|line| line.as_bytes()[column] as char)
                    .collect()
            })
            .collect()
    }

    fn turned(side: Side) -> Side {
        match side {
            Side::MinX => Side::MinZ,
            Side::MinZ => Side::MaxX,
            Side::MaxX => Side::MaxZ,
            Side::MaxZ => Side::MinX,
        }
    }

    fn sorted(mut sides: Vec<Side>) -> Vec<Side> {
        sides.sort_by_key(|side| *side as u8);
        sides
    }

    const SHOP: [&str; 7] = [
        "wwwwwwww", "wrrrrrrw", "wrrrrrrw", "wwwwwwww", "........", "ssssssss", "ssssssss",
    ];

    #[test]
    fn is_the_side_a_sidewalk_runs_along_with_its_outer_edge_extent_and_height() {
        assert_eq!(
            surface_of(&SHOP).street_sides(),
            vec![StreetSide {
                side: Side::MaxZ,
                line: 70,
                from: -80,
                to: 80,
                top: i64::from(PLATE * SIXTEENTHS),
                cells: 8,
            }]
        );
    }

    #[test]
    fn ignores_a_flat_roof_that_reaches_the_outline_above_the_walkway() {
        assert_eq!(
            sides_of(&["rrrrww", "rrrrww", "rrrrww", "......", "ssssss"]),
            vec![Side::MaxZ]
        );
    }

    #[test]
    fn gives_a_corner_building_both_sides_its_sidewalk_turns_along() {
        assert_eq!(
            sides_of(&["www.s", "www.s", "www.s", "....s", "sssss"]),
            vec![Side::MaxX, Side::MaxZ]
        );
    }

    #[test]
    fn gives_none_to_a_walkway_reaching_opposite_sides_alike_like_a_road_plate() {
        assert_eq!(sides_of(&["ssss", "....", "....", "ssss"]), vec![]);
        assert_eq!(sides_of(&["ssss", "ssss", "ssss", "ssss"]), vec![]);
    }

    #[test]
    fn gives_none_to_a_model_with_no_flat_walkway() {
        assert_eq!(sides_of(&["....", "....", "wwww"]), vec![]);
    }

    #[test]
    fn leaves_out_a_side_the_walkway_touches_only_in_passing_beside_a_far_longer_sidewalk() {
        assert_eq!(
            sides_of(&["s.......", "........", "........", "ssssssss"]),
            vec![Side::MaxZ]
        );
    }

    #[test]
    fn counts_walkway_cells_only_where_nothing_of_the_model_stands_beyond_them() {
        assert_eq!(
            sides_of(&["........", "ssssssss", "  ...   "]),
            vec![Side::MaxZ]
        );
        assert_eq!(sides_of(&["........", "ssssssss", "........"]), vec![]);
    }

    #[test]
    fn reads_the_walkway_from_the_lowest_road_top_that_stands_whatever_a_cell_with_no_top_is_flagged(
    ) {
        let whole = surface_of(&["........", "ssssssss", "  ...   "]);
        let mut road = whole.road.clone();
        let gap = whole.top.iter().position(|&top| top == NO_TOP).unwrap();
        road[gap] = 1;
        let flagged = RoadSurface::new(
            0,
            whole.min_x as i32,
            whole.min_z as i32,
            whole.columns,
            whole.rows,
            SurfaceCells {
                top: whole.top.clone(),
                stud: whole.stud.clone(),
                road,
                occupied: whole.occupied.clone(),
            },
        )
        .unwrap();
        assert_eq!(flagged.lowest_road_top, Some(i64::from(PLATE * SIXTEENTHS)));
        assert_eq!(flagged.stamps[0].lowest_road_top, flagged.lowest_road_top);
        assert_eq!(flagged.street_sides(), whole.street_sides());
        assert_eq!(whole.street_sides().len(), 1);
    }

    #[test]
    fn turns_with_the_model_a_quarter_turned_model_has_its_street_sides_a_quarter_turned() {
        let mut seed: u64 = 0x5eed;
        let mut random = move |below: usize| {
            seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
            (seed as usize) % below
        };
        let kinds = *b".swr ";
        for _ in 0..200 {
            let columns = 2 + random(7);
            let rows = 2 + random(7);
            let map: Vec<String> = (0..rows)
                .map(|_| {
                    (0..columns)
                        .map(|_| kinds[random(kinds.len())] as char)
                        .collect()
                })
                .collect();
            let plain: Vec<&str> = map.iter().map(String::as_str).collect();
            let turned_map = quarter_turned(&map);
            let turned_plain: Vec<&str> = turned_map.iter().map(String::as_str).collect();
            assert_eq!(
                sorted(sides_of(&turned_plain)),
                sorted(sides_of(&plain).into_iter().map(turned).collect()),
                "{map:?}"
            );
        }
    }
}
