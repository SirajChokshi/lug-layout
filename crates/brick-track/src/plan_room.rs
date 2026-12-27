use std::cmp::Ordering;

use crate::plan_track::{
    laid_findings, Exact, ExactFrame, LaidPiece, Outline, PlanRegion, Rect, OFF_TABLES,
    OVERHANGS_TABLES,
};

mod slide;

use slide::Track;

pub const ROOM_UNPLANNED: u32 = 0;
pub const ROOM_FITS: u32 = 1;
pub const ROOM_OFF_HERE: u32 = 2;
pub const ROOM_TURNED: u32 = 3;
pub const ROOM_TOO_BIG: u32 = 4;

const OFF: u32 = OVERHANGS_TABLES | OFF_TABLES;
const QUARTER_TURNS: usize = 4;

#[derive(Clone)]
struct Box2 {
    min_x: Exact,
    min_z: Exact,
    max_x: Exact,
    max_z: Exact,
}

struct Table {
    surface: Box2,
    grown: Box2,
    group: usize,
}

fn le(a: &Exact, b: &Exact) -> bool {
    a.compare(b) != Ordering::Greater
}

fn lt(a: &Exact, b: &Exact) -> bool {
    a.compare(b) == Ordering::Less
}

fn min(a: &Exact, b: &Exact) -> Exact {
    if le(a, b) {
        a.clone()
    } else {
        b.clone()
    }
}

fn max(a: &Exact, b: &Exact) -> Exact {
    if le(a, b) {
        b.clone()
    } else {
        a.clone()
    }
}

fn zero() -> Exact {
    Exact::whole(0.into())
}

impl Box2 {
    fn of(frame: &ExactFrame, rect: Rect, by: f64) -> Box2 {
        let grow = frame.length(by.max(0.0));
        Box2 {
            min_x: frame.length(rect.min_x).sub(&grow),
            min_z: frame.length(rect.min_z).sub(&grow),
            max_x: frame.length(rect.max_x).add(&grow),
            max_z: frame.length(rect.max_z).add(&grow),
        }
    }

    fn touching(&self, other: &Box2) -> bool {
        le(&self.min_x, &other.max_x)
            && le(&other.min_x, &self.max_x)
            && le(&self.min_z, &other.max_z)
            && le(&other.min_z, &self.max_z)
    }

    fn overlap(&self, other: &Box2) -> Exact {
        let wide = min(&self.max_x, &other.max_x).sub(&max(&self.min_x, &other.min_x));
        let deep = min(&self.max_z, &other.max_z).sub(&max(&self.min_z, &other.min_z));
        if wide.sign() == Ordering::Greater && deep.sign() == Ordering::Greater {
            wide.mul(&deep)
        } else {
            zero()
        }
    }

    fn apart(&self, other: &Box2) -> Exact {
        let dx = max(
            &max(&other.min_x.sub(&self.max_x), &self.min_x.sub(&other.max_x)),
            &zero(),
        );
        let dz = max(
            &max(&other.min_z.sub(&self.max_z), &self.min_z.sub(&other.max_z)),
            &zero(),
        );
        dx.mul(&dx).add(&dz.mul(&dz))
    }

    fn contains(&self, inner: &Box2) -> bool {
        le(&self.min_x, &inner.min_x)
            && le(&inner.max_x, &self.max_x)
            && le(&self.min_z, &inner.min_z)
            && le(&inner.max_z, &self.max_z)
    }

    fn quarter_turned(&self) -> Box2 {
        Box2 {
            min_x: self.max_z.neg(),
            min_z: self.min_x.clone(),
            max_x: self.min_z.neg(),
            max_z: self.max_x.clone(),
        }
    }

    fn union(&self, other: &Box2) -> Box2 {
        Box2 {
            min_x: min(&self.min_x, &other.min_x),
            min_z: min(&self.min_z, &other.min_z),
            max_x: max(&self.max_x, &other.max_x),
            max_z: max(&self.max_z, &other.max_z),
        }
    }
}

fn tables_of(frame: &ExactFrame, regions: &[PlanRegion]) -> Vec<Table> {
    let mut tables: Vec<Table> = regions
        .iter()
        .flat_map(|region| {
            region.tables.iter().map(move |&surface| Table {
                surface: Box2::of(frame, surface, 0.0),
                grown: Box2::of(frame, surface, region.overhang_ldu),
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
            let from = tables[queue[at]].surface.clone();
            at += 1;
            for (other, table) in tables.iter_mut().enumerate() {
                if table.group == usize::MAX && from.touching(&table.surface) {
                    table.group = groups;
                    queue.push(other);
                }
            }
        }
        groups += 1;
    }
    tables
}

fn chosen_group(tables: &[Table], track: &Box2) -> Option<usize> {
    let groups = tables.iter().map(|table| table.group + 1).max()?;
    let mut areas = vec![zero(); groups];
    for table in tables {
        areas[table.group] = areas[table.group].add(&table.surface.overlap(track));
    }
    let mut best = None;
    let mut most = zero();
    for (group, area) in areas.iter().enumerate() {
        if lt(&most, area) {
            most = area.clone();
            best = Some(group);
        }
    }
    best.or_else(|| {
        tables
            .iter()
            .min_by(|a, b| a.surface.apart(track).compare(&b.surface.apart(track)))
            .map(|table| table.group)
    })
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
    let frame = ExactFrame::of(regions, outlines, pieces);
    let mut segments = Vec::new();
    for piece in pieces {
        let outline = outlines.get(piece.outline)?;
        frame.segments(outline, &piece.pose, &mut segments);
    }
    let tables = tables_of(&frame, regions);
    let branching = u32::from(pieces.iter().any(|piece| {
        outlines
            .get(piece.outline)
            .is_some_and(|o| o.ends.len() > 2)
    }));
    let Some(shape) = Track::of(&segments) else {
        out.extend([ROOM_UNPLANNED, 0]);
        for _ in 0..4 {
            push_float(&mut out, 0.0);
        }
        out.push(branching);
        return Some(out);
    };
    let track = &shape.bounds;
    let wide = frame.ldu(&track.max_x.sub(&track.min_x));
    let deep = frame.ldu(&track.max_z.sub(&track.min_z));
    let Some(group) = chosen_group(&tables, track) else {
        out.extend([ROOM_UNPLANNED, 0]);
        push_float(&mut out, wide);
        push_float(&mut out, deep);
        push_float(&mut out, 0.0);
        push_float(&mut out, 0.0);
        out.push(branching);
        return Some(out);
    };
    let mut span: Option<Box2> = None;
    let mut reach: Option<Box2> = None;
    let mut count = 0u32;
    let mut grown = Vec::new();
    for table in tables.iter().filter(|table| table.group == group) {
        count += 1;
        span = Some(match span {
            None => table.surface.clone(),
            Some(all) => all.union(&table.surface),
        });
        reach = Some(match reach {
            None => table.grown.clone(),
            Some(all) => all.union(&table.grown),
        });
        grown.push(table.grown.clone());
    }
    let span = span.unwrap_or_else(|| track.clone());
    let reach = reach.unwrap_or_else(|| span.clone());
    let off = out.iter().any(|&found| found & OFF != 0);
    let fits_turned = |quarters: usize| {
        let turned =
            |area: &Box2| (0..quarters).fold(area.clone(), |area, _| area.quarter_turned());
        shape.slides_onto(
            &grown.iter().map(turned).collect::<Vec<_>>(),
            &turned(&reach),
        )
    };
    let fit = if !off {
        ROOM_FITS
    } else if fits_turned(0) {
        ROOM_OFF_HERE
    } else if turnable && (1..QUARTER_TURNS).any(fits_turned) {
        ROOM_TURNED
    } else {
        ROOM_TOO_BIG
    };
    out.extend([fit, count]);
    push_float(&mut out, wide);
    push_float(&mut out, deep);
    push_float(&mut out, frame.ldu(&span.max_x.sub(&span.min_x)));
    push_float(&mut out, frame.ldu(&span.max_z.sub(&span.min_z)));
    out.push(branching);
    Some(out)
}

pub fn on_one_table(
    regions: &[PlanRegion],
    outlines: &[Outline],
    pieces: &[LaidPiece],
) -> Option<Vec<u32>> {
    let frame = ExactFrame::of(regions, outlines, pieces);
    let tables: Vec<Box2> = regions
        .iter()
        .flat_map(|region| region.tables.iter())
        .map(|&table| Box2::of(&frame, table, 0.0))
        .collect();
    pieces
        .iter()
        .map(|piece| {
            let outline = outlines.get(piece.outline)?;
            let mut segments = Vec::new();
            frame.segments(outline, &piece.pose, &mut segments);
            let held = tables.is_empty()
                || Track::of(&segments)
                    .is_none_or(|track| tables.iter().any(|table| table.contains(&track.bounds)));
            Some(u32::from(held))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_track::OutlineEdge;
    use brick_math::trig::{cos, sin};
    use brick_math::zeta16::Pose16;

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

    fn piece(outline: &Outline, x: i64, z: i64) -> LaidPiece {
        let pose = Pose16::new([x, 0, 0, 0, z, 0, 0, 0], 0);
        let mut segments = Vec::new();
        ExactFrame::of(&[], std::slice::from_ref(outline), &[]).segments(
            outline,
            &pose,
            &mut segments,
        );
        LaidPiece {
            outline: 0,
            pose,
            bounds: {
                let frame = ExactFrame::of(&[], std::slice::from_ref(outline), &[]);
                let bound = Track::of(&segments).expect("an outline has edges").bounds;
                rect(
                    frame.ldu(&bound.min_x),
                    frame.ldu(&bound.min_z),
                    frame.ldu(&bound.max_x),
                    frame.ldu(&bound.max_z),
                )
            },
        }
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
    fn a_round_track_fits_past_a_cut_corner_but_not_onto_an_elbow_of_tables() {
        let round: Vec<[i64; 2]> = (0..512)
            .map(|k| {
                let turn = f64::from(k) * std::f64::consts::TAU / 512.0;
                [cos(turn), sin(turn)].map(|along| (along * 900.0).round() as i64)
            })
            .collect();
        let round = polygon(&round);
        let cut_corner = vec![region(vec![
            rect(0.0, 0.0, 1920.0, 1680.0),
            rect(0.0, 1680.0, 1680.0, 1920.0),
        ])];
        assert_eq!(
            verdict(&room(&cut_corner, &round, [10, 10], true), 1).0,
            ROOM_OFF_HERE
        );
        let elbow = vec![region(vec![
            rect(0.0, 0.0, 1920.0, 960.0),
            rect(0.0, 960.0, 960.0, 1920.0),
        ])];
        assert_eq!(
            verdict(&room(&elbow, &round, [48, 48], true), 1).0,
            ROOM_TOO_BIG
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
}
