use std::cmp::Ordering;

use crate::plan_track::{
    laid_findings, Exact, ExactFrame, ExactPoint, ExactSegment, LaidPiece, Outline, PlanRegion,
    Rect, OFF_TABLES, OVERHANGS_TABLES,
};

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

#[derive(Clone)]
struct Line {
    a: Exact,
    b: Exact,
    c: Exact,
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

fn one() -> Exact {
    Exact::whole(1.into())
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

    fn holds(&self, x: &Exact, z: &Exact) -> bool {
        le(&self.min_x, x) && le(x, &self.max_x) && le(&self.min_z, z) && le(z, &self.max_z)
    }

    fn corners(&self) -> [(Exact, Exact); 4] {
        [
            (self.min_x.clone(), self.min_z.clone()),
            (self.min_x.clone(), self.max_z.clone()),
            (self.max_x.clone(), self.min_z.clone()),
            (self.max_x.clone(), self.max_z.clone()),
        ]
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

fn bounds_of(segments: &[ExactSegment]) -> Option<Box2> {
    let mut bound: Option<Box2> = None;
    for segment in segments {
        for point in segment {
            let x = point.real();
            let z = point.imaginary();
            bound = Some(match bound {
                None => Box2 {
                    min_x: x.clone(),
                    min_z: z.clone(),
                    max_x: x,
                    max_z: z,
                },
                Some(all) => Box2 {
                    min_x: min(&all.min_x, &x),
                    min_z: min(&all.min_z, &z),
                    max_x: max(&all.max_x, &x),
                    max_z: max(&all.max_z, &z),
                },
            });
        }
    }
    bound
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

fn inside(tables: &[Box2], x: &Exact, z: &Exact) -> bool {
    tables.iter().any(|table| table.holds(x, z))
}

fn sorted(values: &mut Vec<Exact>) {
    values.sort_by(Exact::compare);
    values.dedup_by(|a, b| a.same(b));
}

fn segment_inside(tables: &[Box2], [a, b]: &ExactSegment, dx: &Exact, dz: &Exact) -> bool {
    let ax = a.real().add(dx);
    let az = a.imaginary().add(dz);
    let ex = b.real().sub(&a.real());
    let ez = b.imaginary().sub(&a.imaginary());
    let bx = ax.add(&ex);
    let bz = az.add(&ez);
    if !inside(tables, &ax, &az) || !inside(tables, &bx, &bz) {
        return false;
    }
    let mut cuts = vec![zero(), one()];
    let mut cut = |t: Exact| {
        if lt(&zero(), &t) && lt(&t, &one()) {
            cuts.push(t);
        }
    };
    for table in tables {
        if !ex.is_zero() {
            cut(table.min_x.sub(&ax).div(&ex));
            cut(table.max_x.sub(&ax).div(&ex));
        }
        if !ez.is_zero() {
            cut(table.min_z.sub(&az).div(&ez));
            cut(table.max_z.sub(&az).div(&ez));
        }
    }
    sorted(&mut cuts);
    cuts.windows(2).all(|pair| {
        let t = pair[0].add(&pair[1]).half();
        inside(tables, &ax.add(&ex.mul(&t)), &az.add(&ez.mul(&t)))
    })
}

fn reflex_corners(tables: &[Box2]) -> Vec<(Exact, Exact)> {
    let mut corners: Vec<(Exact, Exact)> = Vec::new();
    let xs: Vec<Exact> = tables
        .iter()
        .flat_map(|t| [t.min_x.clone(), t.max_x.clone()])
        .collect();
    let zs: Vec<Exact> = tables
        .iter()
        .flat_map(|t| [t.min_z.clone(), t.max_z.clone()])
        .collect();
    for table in tables {
        for (x, z) in table.corners() {
            let left = xs.iter().filter(|v| lt(v, &x)).max_by(|a, b| a.compare(b));
            let right = xs.iter().filter(|v| lt(&x, v)).min_by(|a, b| a.compare(b));
            let below = zs.iter().filter(|v| lt(v, &z)).max_by(|a, b| a.compare(b));
            let above = zs.iter().filter(|v| lt(&z, v)).min_by(|a, b| a.compare(b));
            let (Some(left), Some(right), Some(below), Some(above)) = (left, right, below, above)
            else {
                continue;
            };
            let sides = [left.add(&x).half(), right.add(&x).half()];
            let ends = [below.add(&z).half(), above.add(&z).half()];
            let around = sides
                .iter()
                .flat_map(|sx| ends.iter().map(move |sz| (sx, sz)))
                .filter(|(sx, sz)| inside(tables, sx, sz))
                .count();
            if around == 3 && !corners.iter().any(|(cx, cz)| cx.same(&x) && cz.same(&z)) {
                corners.push((x, z));
            }
        }
    }
    corners
}

fn kept(values: &mut Vec<Exact>, lo: &Exact, hi: &Exact) {
    values.retain(|value| le(lo, value) && le(value, hi));
    sorted(values);
}

struct Search<'a> {
    segments: &'a [ExactSegment],
    tables: &'a [Box2],
}

impl Search<'_> {
    fn fits_at(&self, dx: &Exact, dz: &Exact) -> bool {
        self.segments
            .iter()
            .all(|segment| segment_inside(self.tables, segment, dx, dz))
    }

    fn box_fits(&self, track: &Box2) -> bool {
        let boxed = [
            [
                Exact::plane(&track.min_x, &track.min_z),
                Exact::plane(&track.max_x, &track.min_z),
            ],
            [
                Exact::plane(&track.max_x, &track.min_z),
                Exact::plane(&track.max_x, &track.max_z),
            ],
            [
                Exact::plane(&track.max_x, &track.max_z),
                Exact::plane(&track.min_x, &track.max_z),
            ],
            [
                Exact::plane(&track.min_x, &track.max_z),
                Exact::plane(&track.min_x, &track.min_z),
            ],
        ];
        self.tables.iter().any(|across| {
            self.tables.iter().any(|down| {
                let dx = across.min_x.sub(&track.min_x);
                let dz = down.min_z.sub(&track.min_z);
                boxed
                    .iter()
                    .all(|side| segment_inside(self.tables, side, &dx, &dz))
            })
        })
    }

    fn fits_somewhere(&self, track: &Box2, span: &Box2) -> bool {
        let wide = track.max_x.sub(&track.min_x);
        let deep = track.max_z.sub(&track.min_z);
        if lt(&span.max_x.sub(&span.min_x), &wide) || lt(&span.max_z.sub(&span.min_z), &deep) {
            return false;
        }
        if self.box_fits(track) {
            return true;
        }
        let low_x = span.min_x.sub(&track.min_x);
        let low_z = span.min_z.sub(&track.min_z);
        let high_x = span.max_x.sub(&track.max_x);
        let high_z = span.max_z.sub(&track.max_z);
        let mut xs = vec![low_x.clone(), high_x.clone()];
        let mut zs = vec![low_z.clone(), high_z.clone()];
        let mut lines_x: Vec<Exact> = self
            .tables
            .iter()
            .flat_map(|t| [t.min_x.clone(), t.max_x.clone()])
            .collect();
        let mut lines_z: Vec<Exact> = self
            .tables
            .iter()
            .flat_map(|t| [t.min_z.clone(), t.max_z.clone()])
            .collect();
        sorted(&mut lines_x);
        sorted(&mut lines_z);
        let mut vertices: Vec<(Exact, Exact)> = Vec::new();
        for point in self.segments.iter().flatten() {
            let (x, z) = (point.real(), point.imaginary());
            if !vertices.iter().any(|(vx, vz)| vx.same(&x) && vz.same(&z)) {
                vertices.push((x, z));
            }
        }
        for (vx, vz) in &vertices {
            for line in &lines_x {
                xs.push(line.sub(vx));
            }
            for line in &lines_z {
                zs.push(line.sub(vz));
            }
        }
        let corners = reflex_corners(self.tables);
        let mut slanted: Vec<Line> = Vec::new();
        for [a, b] in self.segments {
            let ex = b.real().sub(&a.real());
            let ez = b.imaginary().sub(&a.imaginary());
            if ex.is_zero() || ez.is_zero() {
                continue;
            }
            for (cx, cz) in &corners {
                let line = Line {
                    a: ez.clone(),
                    b: ex.neg(),
                    c: ez
                        .mul(&cx.sub(&a.real()))
                        .sub(&ex.mul(&cz.sub(&a.imaginary()))),
                };
                let known = slanted.iter().any(|other| {
                    line.a.mul(&other.b).sub(&other.a.mul(&line.b)).is_zero()
                        && line.a.mul(&other.c).sub(&other.a.mul(&line.c)).is_zero()
                });
                if !known {
                    slanted.push(line);
                }
            }
        }
        for (i, one_line) in slanted.iter().enumerate() {
            for z in &zs {
                xs.push(one_line.c.sub(&one_line.b.mul(z)).div(&one_line.a));
            }
            for other in &slanted[i + 1..] {
                let det = one_line.a.mul(&other.b).sub(&other.a.mul(&one_line.b));
                if !det.is_zero() {
                    xs.push(
                        one_line
                            .c
                            .mul(&other.b)
                            .sub(&other.c.mul(&one_line.b))
                            .div(&det),
                    );
                }
            }
        }
        kept(&mut xs, &low_x, &high_x);
        kept(&mut zs, &low_z, &high_z);
        let mut columns = Vec::with_capacity(xs.len() * 2);
        for pair in xs.windows(2) {
            columns.push(pair[0].clone());
            columns.push(pair[0].add(&pair[1]).half());
        }
        columns.push(high_x);
        for x in &columns {
            let mut rows = zs.clone();
            for line in &slanted {
                let z = line.c.sub(&line.a.mul(x)).div(&line.b);
                if le(&low_z, &z) && le(&z, &high_z) {
                    rows.push(z);
                }
            }
            sorted(&mut rows);
            for (index, z) in rows.iter().enumerate() {
                if self.fits_at(x, z) {
                    return true;
                }
                if index > 0 && self.fits_at(x, &rows[index - 1].add(z).half()) {
                    return true;
                }
            }
        }
        false
    }
}

fn turned(segments: &[ExactSegment], quarters: usize) -> Vec<ExactSegment> {
    segments
        .iter()
        .map(|segment| {
            segment.clone().map(|point| {
                let mut point: ExactPoint = point;
                for _ in 0..quarters % QUARTER_TURNS {
                    point = point.quarter_turn();
                }
                point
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
    let Some(track) = bounds_of(&segments) else {
        out.extend([ROOM_UNPLANNED, 0]);
        for _ in 0..4 {
            push_float(&mut out, 0.0);
        }
        out.push(branching);
        return Some(out);
    };
    let wide = frame.ldu(&track.max_x.sub(&track.min_x));
    let deep = frame.ldu(&track.max_z.sub(&track.min_z));
    let Some(group) = chosen_group(&tables, &track) else {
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
        let shape = turned(&segments, quarters);
        let bound = bounds_of(&shape).unwrap_or_else(|| track.clone());
        Search {
            segments: &shape,
            tables: &grown,
        }
        .fits_somewhere(&bound, &reach)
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
            let held = tables.iter().any(|table| {
                segments.iter().all(|segment| {
                    segment_inside(std::slice::from_ref(table), segment, &zero(), &zero())
                })
            });
            Some(u32::from(tables.is_empty() || held))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan_track::OutlineEdge;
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
                let bound = bounds_of(&segments).expect("an outline has edges");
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
