use std::iter::successors;
use std::ops::Range;

use brick_math::zeta16::{compose_pose16, normalize_heading, Pose16};
use rustc_hash::FxHashMap;

use crate::plan_track::{
    laid_findings, posed_points, posed_studs, LaidPiece, Outline, PlanRegion, Rect, OFF_TABLES,
    OVERHANGS_TABLES,
};

pub use crate::plan_track::on_one_table;

pub const ROOM_UNPLANNED: u32 = 0;
pub const ROOM_FITS: u32 = 1;
pub const ROOM_OFF_HERE: u32 = 2;
pub const ROOM_TURNED: u32 = 3;
pub const ROOM_TOO_BIG: u32 = 4;

const OFF: u32 = OVERHANGS_TABLES | OFF_TABLES;
const QUARTER_TURNS: usize = 4;
const TOUCH_LDU: f64 = 1e-6;
const GRAIN_LDU: f64 = 0.125;
const SIZE_STEPS_PER_LDU: f64 = 1024.0;

type Side = [[f64; 2]; 2];
type Gap = [f64; 2];

struct Table {
    surface: Rect,
    grown: Rect,
    group: usize,
}

fn grown(rect: Rect, by: f64) -> Rect {
    let by = by.max(0.0);
    Rect {
        min_x: rect.min_x - by,
        min_z: rect.min_z - by,
        max_x: rect.max_x + by,
        max_z: rect.max_z + by,
    }
}

fn touching(a: &Rect, b: &Rect) -> bool {
    a.min_x <= b.max_x && b.min_x <= a.max_x && a.min_z <= b.max_z && b.min_z <= a.max_z
}

fn union(a: Rect, b: Rect) -> Rect {
    Rect {
        min_x: a.min_x.min(b.min_x),
        min_z: a.min_z.min(b.min_z),
        max_x: a.max_x.max(b.max_x),
        max_z: a.max_z.max(b.max_z),
    }
}

fn overlap(a: &Rect, b: &Rect) -> f64 {
    let wide = a.max_x.min(b.max_x) - a.min_x.max(b.min_x);
    let deep = a.max_z.min(b.max_z) - a.min_z.max(b.min_z);
    wide.max(0.0) * deep.max(0.0)
}

fn apart(a: &Rect, b: &Rect) -> f64 {
    let dx = (b.min_x - a.max_x).max(a.min_x - b.max_x).max(0.0);
    let dz = (b.min_z - a.max_z).max(a.min_z - b.max_z).max(0.0);
    dx * dx + dz * dz
}

fn tables_of(regions: &[PlanRegion]) -> Vec<Table> {
    let mut tables: Vec<Table> = regions
        .iter()
        .flat_map(|region| {
            region
                .tables
                .iter()
                .filter(|table| table.finite())
                .map(move |&surface| Table {
                    surface,
                    grown: grown(surface, region.overhang_ldu),
                    group: usize::MAX,
                })
        })
        .collect();
    let mut groups = 0;
    for start in 0..tables.len() {
        if tables[start].group != usize::MAX {
            continue;
        }
        tables[start].group = groups;
        let mut queue = vec![start];
        let mut at = 0;
        while at < queue.len() {
            let from = tables[queue[at]].surface;
            at += 1;
            for (other, table) in tables.iter_mut().enumerate() {
                if table.group == usize::MAX && touching(&from, &table.surface) {
                    table.group = groups;
                    queue.push(other);
                }
            }
        }
        groups += 1;
    }
    tables
}

fn bounds_of(sides: &[Side]) -> Option<Rect> {
    sides
        .iter()
        .flatten()
        .map(|&[x, z]| Rect {
            min_x: x,
            min_z: z,
            max_x: x,
            max_z: z,
        })
        .reduce(union)
}

fn stepped(value: f64) -> f64 {
    (value * SIZE_STEPS_PER_LDU).round() / SIZE_STEPS_PER_LDU
}

fn chosen_group(tables: &[Table], track: &Rect) -> Option<usize> {
    let groups = tables.iter().map(|table| table.group + 1).max()?;
    let mut areas = vec![0.0; groups];
    for table in tables {
        areas[table.group] += overlap(&table.surface, track);
    }
    let mut best = None;
    let mut most = 0.0;
    for (group, &area) in areas.iter().enumerate() {
        if area > most {
            most = area;
            best = Some(group);
        }
    }
    best.or_else(|| {
        tables
            .iter()
            .min_by(|a, b| apart(&a.surface, track).total_cmp(&apart(&b.surface, track)))
            .map(|table| table.group)
    })
}

fn lines(values: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut lines: Vec<f64> = values.chain([f64::NEG_INFINITY, f64::INFINITY]).collect();
    lines.sort_by(f64::total_cmp);
    lines.dedup();
    lines
}

fn gaps_between(tables: &[Rect], span: &Rect) -> Vec<Rect> {
    let xs = lines(tables.iter().flat_map(|t| [t.min_x, t.max_x]));
    let zs = lines(tables.iter().flat_map(|t| [t.min_z, t.max_z]));
    let columns = xs.len() - 1;
    let rows = zs.len() - 1;
    let bare: Vec<bool> = (0..columns * rows)
        .map(|cell| {
            let (x, z) = (cell / rows, cell % rows);
            !tables.iter().any(|t| {
                t.min_x <= xs[x] && xs[x + 1] <= t.max_x && t.min_z <= zs[z] && zs[z + 1] <= t.max_z
            })
        })
        .collect();
    let bare_across =
        |column: usize, from: usize, to: usize| (from..to).all(|row| bare[column * rows + row]);
    let mut gaps = Vec::new();
    for first in 0..columns {
        let mut open = vec![true; rows];
        for last in first..columns {
            for (row, open) in open.iter_mut().enumerate() {
                *open &= bare[last * rows + row];
            }
            let mut row = 0;
            while row < rows {
                let from = row;
                while row < rows && open[row] {
                    row += 1;
                }
                let widest = from < row
                    && (first == 0 || !bare_across(first - 1, from, row))
                    && (last + 1 == columns || !bare_across(last + 1, from, row));
                let gap = Rect {
                    min_x: xs[first],
                    min_z: zs[from],
                    max_x: xs[last + 1],
                    max_z: zs[row.min(rows)],
                };
                if widest && gap.overlaps(span) {
                    gaps.push(gap);
                }
                row += 1;
            }
        }
    }
    gaps
}

fn spans([low, high]: Gap) -> bool {
    low <= high + TOUCH_LDU
}

fn holds([low, high]: Gap, at: f64) -> bool {
    low <= at + TOUCH_LDU && at <= high + TOUCH_LDU
}

fn without(open: &mut Vec<Gap>, from: f64, to: f64) {
    if from >= to {
        return;
    }
    let mut at = 0;
    while at < open.len() {
        let [low, high] = open[at];
        if to <= low || high <= from {
            at += 1;
            continue;
        }
        match (low <= from, to <= high) {
            (true, true) => {
                open[at] = [low, from];
                open.insert(at + 1, [to, high]);
                at += 2;
            }
            (true, false) => {
                open[at] = [low, from];
                at += 1;
            }
            (false, true) => {
                open[at] = [to, high];
                at += 1;
            }
            (false, false) => {
                open.swap_remove(at);
            }
        }
    }
}

fn swapped(rect: &Rect) -> Rect {
    Rect {
        min_x: rect.min_z,
        min_z: rect.min_x,
        max_x: rect.max_z,
        max_z: rect.max_x,
    }
}

struct Ground {
    gaps: Vec<Rect>,
    reach: Rect,
    surfaces: Vec<Rect>,
}

impl Ground {
    fn swapped(&self) -> Ground {
        Ground {
            gaps: self.gaps.iter().map(swapped).collect(),
            reach: swapped(&self.reach),
            surfaces: self.surfaces.iter().map(swapped).collect(),
        }
    }

    fn edges_facing(&self, facing: usize) -> impl Iterator<Item = f64> + '_ {
        self.surfaces.iter().map(move |table| match facing {
            0 => table.max_x,
            1 => table.max_z,
            2 => table.min_x,
            _ => table.min_z,
        })
    }
}

struct OpenEnd {
    at: [f64; 2],
    facing: usize,
    sides: Range<usize>,
}

impl OpenEnd {
    fn cut(&self, side: Side) -> Option<Side> {
        let axis = self.facing % 2;
        let past = side.map(|point| {
            let gone = point[axis] - self.at[axis];
            if self.facing < 2 {
                gone
            } else {
                -gone
            }
        });
        let [a, b] = side;
        let share = past[0] / (past[0] - past[1]);
        let crossing = [0, 1].map(|k| a[k] + (b[k] - a[k]) * share);
        match past.map(|gone| gone > 0.0) {
            [true, true] => None,
            [true, false] => Some([crossing, b]),
            [false, true] => Some([a, crossing]),
            [false, false] => Some(side),
        }
    }
}

struct Run {
    sides: Vec<Side>,
    ends: Vec<OpenEnd>,
}

impl Run {
    fn swapped(&self) -> Run {
        Run {
            sides: self
                .sides
                .iter()
                .map(|side| side.map(|[x, z]| [z, x]))
                .collect(),
            ends: self
                .ends
                .iter()
                .map(|end| OpenEnd {
                    at: [end.at[1], end.at[0]],
                    facing: end.facing ^ 1,
                    sides: end.sides.clone(),
                })
                .collect(),
        }
    }

    fn quarter_turned(&self) -> Run {
        let turn = |[x, z]: [f64; 2]| [-z, x];
        Run {
            sides: self.sides.iter().map(|side| side.map(turn)).collect(),
            ends: self
                .ends
                .iter()
                .map(|end| OpenEnd {
                    at: turn(end.at),
                    facing: (end.facing + 1) % QUARTER_TURNS,
                    sides: end.sides.clone(),
                })
                .collect(),
        }
    }

    fn clear_of_gaps(&self, ground: &Ground, from: f64, to: f64, within: &[Gap]) -> Vec<Gap> {
        let mut open = within.to_vec();
        for gap in &ground.gaps {
            let low = gap.min_x - from + TOUCH_LDU;
            let high = gap.max_x - to - TOUCH_LDU;
            if low >= high {
                continue;
            }
            for &[a, b] in &self.sides {
                let [[ax, az], [bx, bz]] = if a[0] <= b[0] { [a, b] } else { [b, a] };
                if bx <= low || high <= ax {
                    continue;
                }
                let at = |x: f64| az + (bz - az) * ((x - ax) / (bx - ax));
                let start = if ax < low { at(low) } else { az };
                let end = if high < bx { at(high) } else { bz };
                without(
                    &mut open,
                    gap.min_z - start.max(end) + TOUCH_LDU,
                    gap.max_z - start.min(end) - TOUCH_LDU,
                );
                if open.is_empty() {
                    return open;
                }
            }
        }
        open
    }

    fn fits_between(&self, ground: &Ground, from: f64, to: f64, within: &[Gap]) -> bool {
        let open = self.clear_of_gaps(ground, from, to, within);
        if open.is_empty() {
            return false;
        }
        if to - from <= GRAIN_LDU {
            return true;
        }
        let middle = (from + to) / 2.0;
        !self.clear_of_gaps(ground, middle, middle, &open).is_empty()
            || self.fits_between(ground, from, middle, &open)
            || self.fits_between(ground, middle, to, &open)
    }

    fn moves_within(&self, reach: &Rect) -> Option<[Gap; 2]> {
        let bound = bounds_of(&self.sides)?;
        Some([
            [reach.min_x - bound.min_x, reach.max_x - bound.max_x],
            [reach.min_z - bound.min_z, reach.max_z - bound.max_z],
        ])
    }

    fn fits_inside(&self, ground: &Ground) -> bool {
        self.moves_within(&ground.reach)
            .is_some_and(|[across, down]| {
                let [low, high] = across;
                spans(across)
                    && spans(down)
                    && ([low, high]
                        .iter()
                        .any(|&x| !self.clear_of_gaps(ground, x, x, &[down]).is_empty())
                        || self.fits_between(ground, low, high, &[down]))
            })
    }

    fn flush_moves(&self, ground: &Ground, axis: usize) -> Vec<f64> {
        let mut moves: Vec<f64> = self
            .ends
            .iter()
            .filter(|end| end.facing % 2 == axis)
            .flat_map(|end| {
                ground
                    .edges_facing(end.facing)
                    .map(move |edge| edge - end.at[axis])
            })
            .collect();
        moves.sort_by(f64::total_cmp);
        moves.dedup();
        moves.retain(|&by| {
            let mut flush = [None; 2];
            flush[axis] = Some(by);
            self.cut_flush(ground, flush)
                .moves_within(&ground.reach)
                .is_some_and(|within| holds(within[axis], by))
        });
        moves
    }

    fn cut_flush(&self, ground: &Ground, moves: [Option<f64>; 2]) -> Run {
        let flush: Vec<&OpenEnd> = self
            .ends
            .iter()
            .filter(|end| {
                let axis = end.facing % 2;
                moves[axis].is_some_and(|by| {
                    ground
                        .edges_facing(end.facing)
                        .any(|edge| (end.at[axis] + by - edge).abs() <= TOUCH_LDU)
                })
            })
            .collect();
        Run {
            sides: self
                .sides
                .iter()
                .enumerate()
                .filter_map(|(index, &side)| {
                    flush
                        .iter()
                        .filter(|end| end.sides.contains(&index))
                        .try_fold(side, |side, end| end.cut(side))
                })
                .collect(),
            ends: Vec::new(),
        }
    }

    fn fits_flush(&self, ground: &Ground) -> bool {
        let down = self.flush_moves(ground, 1);
        self.flush_moves(ground, 0).iter().any(|&x| {
            let clear = |z: Option<f64>| {
                let run = self.cut_flush(ground, [Some(x), z]);
                run.moves_within(&ground.reach).is_some_and(|[_, within]| {
                    let within = z.map_or(within, |z| [z, z]);
                    spans(within) && !run.clear_of_gaps(ground, x, x, &[within]).is_empty()
                })
            };
            clear(None) || down.iter().any(|&z| clear(Some(z)))
        })
    }

    fn fits(&self, ground: &Ground) -> bool {
        self.fits_inside(ground)
            || self.fits_flush(ground)
            || self.swapped().fits_flush(&ground.swapped())
    }
}

fn open_ends(outlines: &[Outline], pieces: &[LaidPiece], sides: &[Range<usize>]) -> Vec<OpenEnd> {
    let ends: Vec<(usize, Pose16)> = pieces
        .iter()
        .enumerate()
        .flat_map(|(index, piece)| {
            outlines[piece.outline]
                .ends
                .iter()
                .map(move |end| (index, compose_pose16(&piece.pose, end)))
        })
        .collect();
    let joint = |index: usize, end: &Pose16| {
        (
            end.position,
            pieces[index].offset_ldu.map(|ldu| (ldu + 0.0).to_bits()),
        )
    };
    let mut joints: FxHashMap<([i64; 8], [u64; 2]), usize> = FxHashMap::default();
    for (index, end) in &ends {
        *joints.entry(joint(*index, end)).or_default() += 1;
    }
    ends.iter()
        .filter_map(|&(index, end)| {
            let heading = usize::try_from(normalize_heading(end.heading)).ok()?;
            let facing = heading / QUARTER_TURNS;
            let at = posed_studs(&end);
            let ahead = |other: &Pose16| {
                let past = posed_studs(other)[facing % 2] - at[facing % 2];
                (if facing < 2 { past } else { -past }) > -TOUCH_LDU
            };
            let mirrored = if facing.is_multiple_of(2) { 1 } else { -1 };
            let on_grid =
                (1..4).all(|turn| end.position[turn] == mirrored * end.position[8 - turn]);
            let leads = ends
                .iter()
                .filter(|(other, _)| *other == index)
                .filter(|(_, other)| ahead(other))
                .count()
                == 1;
            let open = heading % QUARTER_TURNS == 0 && joints[&joint(index, &end)] == 1;
            let [dx, dz] = pieces[index].offset_ldu;
            (open && on_grid && leads).then(|| OpenEnd {
                at: [at[0] + dx, at[1] + dz],
                facing,
                sides: sides[index].clone(),
            })
        })
        .collect()
}

fn push_float(out: &mut Vec<u32>, value: f64) {
    let bits = value.to_bits();
    out.push(bits as u32);
    out.push((bits >> 32) as u32);
}

pub fn laid_room(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
    turnable: bool,
) -> Option<Vec<u32>> {
    let mut out = laid_findings(regions, outlines, pieces)?;
    let tables = tables_of(regions);
    let mut sides: Vec<Side> = Vec::new();
    let mut ranges = Vec::with_capacity(pieces.len());
    let mut off = false;
    let mut branching = false;
    for (piece, found) in pieces.iter().zip(&out) {
        let outline = outlines.get(piece.outline)?;
        branching |= outline.ends.len() > 2;
        let from = sides.len();
        if outline.coherent() && !outline.edges.is_empty() {
            off |= found & OFF != 0
                || !tables
                    .iter()
                    .any(|table| table.grown.overlaps(&piece.bounds));
            let points = posed_points(outline, piece);
            sides.extend(
                outline
                    .edges
                    .iter()
                    .map(|edge| [points[edge.from], points[edge.to]]),
            );
        }
        ranges.push(from..sides.len());
    }
    let track = bounds_of(&sides);
    let group = track.and_then(|track| chosen_group(&tables, &track));
    let joined = || tables.iter().filter(|table| Some(table.group) == group);
    let span = joined().map(|table| table.surface).reduce(union);
    let fit = match joined().map(|table| table.grown).reduce(union) {
        None => ROOM_UNPLANNED,
        Some(_) if !off => ROOM_FITS,
        Some(reach) => {
            let grown: Vec<Rect> = joined().map(|table| table.grown).collect();
            let ground = Ground {
                gaps: gaps_between(&grown, &reach),
                reach,
                surfaces: joined().map(|table| table.surface).collect(),
            };
            let run = Run {
                ends: open_ends(outlines, pieces, &ranges),
                sides,
            };
            let turns = if turnable { QUARTER_TURNS } else { 1 };
            let fitting = successors(Some(run), |run| Some(run.quarter_turned()))
                .take(turns)
                .position(|run| run.fits(&ground));
            match fitting {
                Some(0) => ROOM_OFF_HERE,
                Some(_) => ROOM_TURNED,
                None => ROOM_TOO_BIG,
            }
        }
    };
    out.extend([fit, u32::try_from(joined().count()).ok()?]);
    for area in [track, span] {
        push_float(
            &mut out,
            area.map_or(0.0, |area| stepped(area.max_x - area.min_x)),
        );
        push_float(
            &mut out,
            area.map_or(0.0, |area| stepped(area.max_z - area.min_z)),
        );
    }
    out.push(u32::from(branching));
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_track::{OutlineEdge, ON_STUD_GRID};

    const UNIT: i64 = 1 << 10;

    fn rect(min_x: f64, min_z: f64, max_x: f64, max_z: f64) -> Rect {
        Rect {
            min_x,
            min_z,
            max_x,
            max_z,
        }
    }

    fn region(tables: Vec<Rect>) -> PlanRegion {
        PlanRegion {
            room: rect(-1e6, -1e6, 1e6, 1e6),
            walls: Vec::new(),
            tables,
            obstacles: Vec::new(),
            seams: Vec::new(),
            overhang_ldu: 0.0,
            reach: None,
        }
    }

    fn polygon(points: &[[i64; 2]]) -> Outline {
        Outline {
            units_per_ldu: UNIT,
            points: points.iter().map(|&[x, z]| [x * UNIT, z * UNIT]).collect(),
            edges: (0..points.len())
                .map(|i| OutlineEdge {
                    from: i,
                    to: (i + 1) % points.len(),
                    weight: 1,
                })
                .collect(),
            ends: Vec::new(),
        }
    }

    fn posed(outline: &Outline, pose: Pose16) -> LaidPiece {
        let unbounded = LaidPiece {
            outline: 0,
            pose,
            offset_ldu: ON_STUD_GRID,
            bounds: rect(0.0, 0.0, 0.0, 0.0),
        };
        let points: Vec<Side> = posed_points(outline, &unbounded)
            .iter()
            .map(|&point| [point, point])
            .collect();
        LaidPiece {
            bounds: bounds_of(&points).expect("an outline has points"),
            ..unbounded
        }
    }

    fn piece(outline: &Outline, x: i64, z: i64) -> LaidPiece {
        posed(outline, Pose16::new([x, 0, 0, 0, z, 0, 0, 0], 0))
    }

    fn float(words: &[u32], at: usize) -> f64 {
        f64::from_bits(u64::from(words[at]) | (u64::from(words[at + 1]) << 32))
    }

    fn verdict(words: &[u32], pieces: usize) -> (u32, u32, [f64; 4]) {
        let at = pieces;
        (
            words[at],
            words[at + 1],
            [
                float(words, at + 2),
                float(words, at + 4),
                float(words, at + 6),
                float(words, at + 8),
            ],
        )
    }

    fn slab(wide: i64, deep: i64) -> Outline {
        polygon(&[[0, 0], [wide, 0], [wide, deep], [0, deep]])
    }

    fn room(tables: &[PlanRegion], outline: &Outline, at: [i64; 2], turnable: bool) -> Vec<u32> {
        laid_room(
            tables,
            std::slice::from_ref(outline),
            &[piece(outline, at[0], at[1])],
            turnable,
        )
        .unwrap()
    }

    #[test]
    fn a_track_outline_reads_fits_off_here_turned_or_too_big_against_joined_tables() {
        let tables = vec![region(vec![
            rect(0.0, 0.0, 1280.0, 1920.0),
            rect(1280.0, 0.0, 2560.0, 1920.0),
        ])];
        let outline = slab(2400, 1760);
        assert_eq!(
            verdict(&room(&tables, &outline, [5, 5], true), 1),
            (ROOM_FITS, 2, [2400.0, 1760.0, 2560.0, 1920.0])
        );
        assert_eq!(
            verdict(&room(&tables, &outline, [20, 5], true), 1).0,
            ROOM_OFF_HERE
        );

        let tall = slab(1800, 2400);
        assert_eq!(
            verdict(&room(&tables, &tall, [0, 0], true), 1).0,
            ROOM_TURNED
        );
        assert_eq!(
            verdict(&room(&tables, &tall, [0, 0], false), 1).0,
            ROOM_TOO_BIG
        );

        let huge = slab(5000, 3000);
        assert_eq!(
            verdict(&room(&tables, &huge, [-5, -5], true), 1).0,
            ROOM_TOO_BIG
        );
    }

    #[test]
    fn an_outline_whose_box_overhangs_a_corner_still_fits_by_its_own_edges() {
        let tables = vec![region(vec![
            rect(0.0, 0.0, 1280.0, 640.0),
            rect(0.0, 640.0, 640.0, 1280.0),
        ])];
        let elbow = polygon(&[
            [0, 0],
            [1280, 0],
            [1280, 640],
            [640, 640],
            [640, 1280],
            [0, 1280],
        ]);
        assert_eq!(
            verdict(&room(&tables, &elbow, [3, 2], false), 1).0,
            ROOM_OFF_HERE
        );
    }

    #[test]
    fn a_slanted_outline_is_found_where_it_slips_past_a_table_corner() {
        let tables = vec![region(vec![
            rect(0.0, 0.0, 1000.0, 1000.0),
            rect(1000.0, 0.0, 1400.0, 500.0),
        ])];
        let wedge = polygon(&[
            [0, 0],
            [1400, 0],
            [1400, 100],
            [1000, 500],
            [1000, 1000],
            [0, 1000],
        ]);
        assert_eq!(
            verdict(&room(&tables, &wedge, [-10, 0], false), 1).0,
            ROOM_OFF_HERE
        );
    }

    #[test]
    fn separate_tables_are_judged_alone_and_no_tables_reads_unplanned() {
        let tables = vec![region(vec![
            rect(0.0, 0.0, 640.0, 640.0),
            rect(2000.0, 0.0, 4560.0, 1920.0),
        ])];
        let outline = slab(1280, 320);
        assert_eq!(
            verdict(&room(&tables, &outline, [0, 0], true), 1),
            (ROOM_TOO_BIG, 1, [1280.0, 320.0, 640.0, 640.0])
        );
        assert_eq!(
            verdict(&room(&[], &outline, [0, 0], true), 1),
            (ROOM_UNPLANNED, 0, [1280.0, 320.0, 0.0, 0.0])
        );
    }

    #[test]
    fn an_outline_is_on_one_table_only_when_one_table_holds_all_of_it() {
        let tables = vec![region(vec![
            rect(0.0, 0.0, 640.0, 640.0),
            rect(640.0, 0.0, 1280.0, 640.0),
        ])];
        let outline = slab(320, 320);
        let pieces = [piece(&outline, 2, 2), piece(&outline, 28, 2)];
        assert_eq!(
            on_one_table(&tables, std::slice::from_ref(&outline), &pieces),
            Some(vec![1, 0])
        );
        assert_eq!(
            on_one_table(&[], std::slice::from_ref(&outline), &pieces),
            Some(vec![1, 1])
        );
    }

    const STUD: f64 = 20.0;
    const CURVE_RADIUS_LDU: f64 = 800.0;
    const HALF_WIDTH_LDU: f64 = 80.0;
    const TONGUE_LDU: f64 = 10.0;

    fn ring(points: Vec<[i64; 2]>, ends: Vec<Pose16>) -> Outline {
        let count = points.len();
        Outline {
            units_per_ldu: UNIT,
            points,
            edges: (0..count)
                .map(|i| OutlineEdge {
                    from: i,
                    to: (i + 1) % count,
                    weight: 1,
                })
                .collect(),
            ends,
        }
    }

    fn straight_with_tongues() -> Outline {
        let to = |x: i64, z: i64| [x * UNIT, z * UNIT];
        ring(
            vec![
                to(0, -80),
                to(320, -80),
                to(320, 20),
                to(330, 20),
                to(330, 40),
                to(320, 40),
                to(320, 80),
                to(0, 80),
                to(0, -20),
                to(-10, -20),
                to(-10, -40),
                to(0, -40),
            ],
            vec![
                Pose16::new([0; 8], 8),
                Pose16::new([16, 0, 0, 0, 0, 0, 0, 0], 0),
            ],
        )
    }

    fn curve_with_sleepers() -> Outline {
        let sleepers = 80;
        let rim = |radius: f64, step: i32| {
            let angle = std::f64::consts::PI / 8.0 * f64::from(step) / f64::from(sleepers);
            let bump = f64::from(step % 2);
            [
                (radius + bump) * libm::sin(angle),
                CURVE_RADIUS_LDU - (radius + bump) * libm::cos(angle),
            ]
            .map(|value| (value * UNIT as f64).round() as i64)
        };
        let outer = (0..=sleepers).map(|step| rim(CURVE_RADIUS_LDU + HALF_WIDTH_LDU, step));
        let inner = (0..=sleepers)
            .rev()
            .map(|step| rim(CURVE_RADIUS_LDU - HALF_WIDTH_LDU, step));
        ring(
            outer.chain(inner).collect(),
            vec![
                Pose16::new([0; 8], 8),
                Pose16::new([0, 0, 0, 0, 40, -40, 0, 0], 1),
            ],
        )
    }

    fn laid(outlines: &[Outline], kinds: &[usize], start: Pose16) -> Vec<LaidPiece> {
        let mut pose = start;
        kinds
            .iter()
            .map(|&kind| {
                let piece = LaidPiece {
                    outline: kind,
                    ..posed(&outlines[kind], pose)
                };
                pose = compose_pose16(&pose, &outlines[kind].ends[1]);
                piece
            })
            .collect()
    }

    fn at_studs(x: i64, z: i64, heading: i64) -> Pose16 {
        Pose16::new([x, 0, 0, 0, z, 0, 0, 0], heading)
    }

    fn studs_of(tables: &[[i64; 4]]) -> PlanRegion {
        let ldu = |studs: i64| studs as f64 * STUD;
        region(
            tables
                .iter()
                .map(|&[min_x, min_z, max_x, max_z]| {
                    rect(ldu(min_x), ldu(min_z), ldu(max_x), ldu(max_z))
                })
                .collect(),
        )
    }

    fn fit(region: &PlanRegion, outlines: &[Outline], pieces: &[LaidPiece]) -> u32 {
        laid_room(std::slice::from_ref(region), outlines, pieces, false).unwrap()[pieces.len()]
    }

    #[test]
    fn a_slanted_run_that_must_cross_the_pit_between_two_table_legs_is_too_big_for_them() {
        let outlines = [slab(320, 160)];
        let pieces: Vec<LaidPiece> = (0..6)
            .map(|k| {
                posed(
                    &outlines[0],
                    Pose16::new([8, 0, 0, 0, 64, 0, 0, -16 * k], 15),
                )
            })
            .collect();
        let legs = studs_of(&[[0, 0, 100, 24], [0, 24, 40, 72], [64, 24, 100, 72]]);
        assert_eq!(fit(&legs, &outlines, &pieces), ROOM_TOO_BIG);
        let filled = studs_of(&[[0, 0, 100, 24], [0, 24, 100, 72]]);
        assert_eq!(fit(&filled, &outlines, &pieces), ROOM_FITS);
    }

    #[test]
    fn a_long_curving_run_of_real_outlines_is_judged_on_corner_tables() {
        let outlines = [straight_with_tongues(), curve_with_sleepers()];
        let corner = studs_of(&[[0, 0, 128, 48], [0, 48, 48, 128]]);
        let quarter = laid(&outlines, &[0, 1, 1, 1, 1, 0], at_studs(-10, 60, 12));
        assert_eq!(fit(&corner, &outlines, &quarter), ROOM_OFF_HERE);
        let circle = laid(&outlines, &[1; 16], at_studs(30, 10, 0));
        assert_eq!(fit(&corner, &outlines, &circle), ROOM_TOO_BIG);
    }

    #[test]
    fn a_circle_fits_past_a_cut_corner_and_around_a_pit_but_a_line_never_crosses_the_pit() {
        let outlines = [straight_with_tongues(), curve_with_sleepers()];
        let circle = |x: i64, z: i64| laid(&outlines, &[1; 16], at_studs(x, z, 0));
        let cut_corner = studs_of(&[[0, 0, 96, 84], [0, 84, 84, 96]]);
        assert_eq!(fit(&cut_corner, &outlines, &circle(50, 8)), ROOM_FITS);
        assert_eq!(fit(&cut_corner, &outlines, &circle(58, 14)), ROOM_OFF_HERE);
        let around_pit = studs_of(&[
            [0, 0, 100, 26],
            [0, 74, 100, 100],
            [0, 26, 26, 74],
            [74, 26, 100, 74],
        ]);
        assert_eq!(fit(&around_pit, &outlines, &circle(50, 10)), ROOM_FITS);
        assert_eq!(fit(&around_pit, &outlines, &circle(53, 6)), ROOM_OFF_HERE);
        let mut crossed = circle(50, 10);
        crossed.extend(laid(&outlines, &[0; 5], at_studs(10, 50, 0)));
        assert_eq!(fit(&around_pit, &outlines, &crossed), ROOM_TOO_BIG);
    }

    #[test]
    fn a_run_held_clear_of_the_tables_is_judged_as_if_it_were_over_them() {
        let outlines = [curve_with_sleepers()];
        let drawn = |tables: &[[i64; 4]]| PlanRegion {
            room: rect(-100.0, -100.0, 2100.0, 2100.0),
            ..studs_of(tables)
        };
        for away in [40, 90, 400] {
            let circle = laid(&outlines, &[0; 16], at_studs(away, 4, 0));
            let small = drawn(&[[0, 0, 80, 80]]);
            assert_eq!(fit(&small, &outlines, &circle), ROOM_TOO_BIG, "{away}");
            let wide = drawn(&[[0, 0, 100, 96]]);
            assert_eq!(fit(&wide, &outlines, &circle), ROOM_OFF_HERE, "{away}");
        }
    }

    #[test]
    fn a_run_as_long_as_its_table_fits_it_with_its_end_tongues_past_the_edges() {
        let outlines = [straight_with_tongues()];
        let table = studs_of(&[[0, 0, 128, 40]]);
        let run = |x: i64, pieces: usize| laid(&outlines, &vec![0; pieces], at_studs(x, 20, 0));
        assert_eq!(fit(&table, &outlines, &run(0, 8)), ROOM_FITS);
        for off in [-5, 3, 300] {
            assert_eq!(fit(&table, &outlines, &run(off, 8)), ROOM_OFF_HERE);
            assert_eq!(fit(&table, &outlines, &run(off, 9)), ROOM_TOO_BIG);
        }
        let upright = laid(&outlines, &[0; 8], at_studs(20, 3, 4));
        let deep = studs_of(&[[0, 0, 40, 128]]);
        assert_eq!(fit(&deep, &outlines, &upright), ROOM_OFF_HERE);
    }

    #[test]
    fn an_end_tongue_hangs_past_an_edge_only_where_whole_moves_can_bring_the_end_to_it() {
        let outlines = [straight_with_tongues(), curve_with_sleepers()];
        let bent = laid(&outlines, &[1, 0], at_studs(5, 20, 15));
        assert_eq!(normalize_heading(bent[1].pose.heading), 0);
        let bound = bent.iter().map(|piece| piece.bounds).reduce(union).unwrap();
        let wide = bound.max_x - bound.min_x;
        let table = |wide: f64| region(vec![rect(0.0, 0.0, wide, 1000.0)]);
        assert_eq!(fit(&table(wide + 1.0), &outlines, &bent), ROOM_OFF_HERE);
        assert_eq!(fit(&table(wide - 5.0), &outlines, &bent), ROOM_TOO_BIG);
    }

    #[test]
    fn a_run_called_too_big_lies_on_the_tables_from_no_stud_it_could_start_at() {
        let outlines = [straight_with_tongues(), curve_with_sleepers()];
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        let mut below = |limit: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            i64::try_from((seed >> 11) % limit).unwrap()
        };
        let mut judged = [0; 5];
        for case in 0..120 {
            let [a, b, c] = [8, 8, 8].map(|least| least + 4 * below(12));
            let [d, e] = [8, 8].map(|least| least + 4 * below(12));
            let wide = a + b + c;
            let tables = match case % 4 {
                0 => vec![[0, 0, wide, d]],
                1 => vec![[0, 0, wide, d], [0, d, a, d + e]],
                2 => vec![[0, 0, wide, d], [0, d, a, d + e], [a + b, d, wide, d + e]],
                _ => vec![[0, 0, a + b, d], [a, d, wide, d + e]],
            };
            let ground = studs_of(&tables);
            let kinds: Vec<usize> = (0..1 + below(4))
                .map(|_| usize::from(below(3) == 0))
                .collect();
            let heading = below(16);
            let judgement = fit(
                &ground,
                &outlines,
                &laid(&outlines, &kinds, at_studs(-9, -9, heading)),
            );
            judged[judgement as usize] += 1;
            if judgement != ROOM_TOO_BIG {
                continue;
            }
            let bound = laid(&outlines, &kinds, at_studs(0, 0, heading))
                .iter()
                .map(|piece| piece.bounds)
                .reduce(union)
                .unwrap();
            let starts = |low: f64, high: f64, end: f64| {
                let first = ((-low - TONGUE_LDU) / STUD).ceil() as i64;
                let last = ((end * STUD - high + TONGUE_LDU) / STUD).floor() as i64;
                first..=last
            };
            for x in starts(bound.min_x, bound.max_x, wide as f64) {
                for z in starts(bound.min_z, bound.max_z, (d + e) as f64) {
                    let pieces = laid(&outlines, &kinds, at_studs(x, z, heading));
                    let found =
                        laid_findings(std::slice::from_ref(&ground), &outlines, &pieces).unwrap();
                    assert!(
                        found.iter().any(|word| word & OFF != 0),
                        "{kinds:?} at heading {heading} lies on {tables:?} from {x}, {z}"
                    );
                }
            }
        }
        assert!(
            judged[ROOM_OFF_HERE as usize] > 30 && judged[ROOM_TOO_BIG as usize] > 30,
            "{judged:?}"
        );
    }
}
