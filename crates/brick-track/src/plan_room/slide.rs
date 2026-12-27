use std::cell::OnceCell;
use std::cmp::Ordering;

use brick_math::trig::planar_length;

use super::{le, lt, max, min, Box2};
use crate::plan_track::{Exact, ExactPoint, ExactSegment};

const MOST_CORNERS: usize = 6;
const LEAST_SIDE: f64 = 1.0 / (1 << 20) as f64;
const ROUNDING: f64 = 1.0 / (1u64 << 48) as f64;
const AXIS_ERROR: f64 = 4.0;
const SLANT_ERROR: f64 = 16.0;

type Range = [f64; 2];
type Near = [Range; 2];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Meets {
    Never,
    Always,
    Partly,
}

#[derive(Clone, Copy)]
struct Pair {
    segment: usize,
    notch: usize,
}

struct Slab {
    normal: [f64; 2],
    range: Range,
    error: f64,
}

struct Notch {
    area: Box2,
    near: [f64; 4],
}

#[derive(Clone, Copy)]
enum Edge {
    Range { axis: usize, far: bool },
    Slab { pair: Pair, slab: usize, far: bool },
}

struct Line {
    a: Exact,
    b: Exact,
    c: Exact,
}

struct Corner {
    x: Exact,
    z: Exact,
    by: Exact,
}

struct Bundle {
    normal: [f64; 2],
    offset: f64,
    slack: f64,
    edges: Vec<Edge>,
}

fn middle([low, high]: Range) -> f64 {
    low + (high - low) / 2.0
}

fn over([low, high]: Range, by: f64) -> Range {
    if by < 0.0 {
        [high * by, low * by]
    } else {
        [low * by, high * by]
    }
}

impl Slab {
    fn meets(&self, area: &Near) -> Meets {
        let [low, high] = self.over(area);
        if high <= self.range[0] - self.error || low >= self.range[1] + self.error {
            Meets::Never
        } else if low > self.range[0] + self.error && high < self.range[1] - self.error {
            Meets::Always
        } else {
            Meets::Partly
        }
    }

    fn over(&self, area: &Near) -> Range {
        let across = over(area[0], self.normal[0]);
        let along = over(area[1], self.normal[1]);
        [across[0] + along[0], across[1] + along[1]]
    }

    fn edge_crosses(&self, far: bool, area: &Near) -> bool {
        let [low, high] = self.over(area);
        let at = self.range[usize::from(far)];
        low <= at + self.error && high >= at - self.error
    }
}

pub(super) struct Track<'a> {
    segments: &'a [ExactSegment],
    ends: Vec<[[f64; 2]; 2]>,
    slanted: Vec<bool>,
    error: f64,
    reach: f64,
    pub(super) bounds: Box2,
}

fn bounds_of(points: &[(&ExactPoint, Near)]) -> Option<Box2> {
    let least = |axis: usize, read: fn(&ExactPoint) -> Exact| {
        let reached = points
            .iter()
            .map(|(_, near)| near[axis][1])
            .fold(f64::INFINITY, f64::min);
        points
            .iter()
            .filter(|(_, near)| near[axis][0].partial_cmp(&reached) != Some(Ordering::Greater))
            .map(|(point, _)| read(point))
            .reduce(|a, b| min(&a, &b))
    };
    let greatest = |axis: usize, read: fn(&ExactPoint) -> Exact| {
        let reached = points
            .iter()
            .map(|(_, near)| near[axis][0])
            .fold(f64::NEG_INFINITY, f64::max);
        points
            .iter()
            .filter(|(_, near)| near[axis][1].partial_cmp(&reached) != Some(Ordering::Less))
            .map(|(point, _)| read(point))
            .reduce(|a, b| max(&a, &b))
    };
    Some(Box2 {
        min_x: least(0, Exact::real)?,
        min_z: least(1, Exact::imaginary)?,
        max_x: greatest(0, Exact::real)?,
        max_z: greatest(1, Exact::imaginary)?,
    })
}

impl<'a> Track<'a> {
    pub(super) fn of(segments: &'a [ExactSegment]) -> Option<Track<'a>> {
        let points: Vec<(&ExactPoint, Near)> = segments
            .iter()
            .flatten()
            .map(|point| (point, point.near()))
            .collect();
        let bounds = bounds_of(&points)?;
        let reach = points
            .iter()
            .flat_map(|(_, near)| near.iter().flatten())
            .fold(0.0, |most: f64, value| most.max(value.abs()));
        let error = points
            .iter()
            .flat_map(|(_, near)| near)
            .fold(0.0, |most: f64, [low, high]| most.max(high - low));
        let ends = points
            .as_chunks::<2>()
            .0
            .iter()
            .map(|[from, to]| [from.1.map(middle), to.1.map(middle)])
            .collect();
        let slanted = segments
            .iter()
            .zip(points.as_chunks::<2>().0)
            .map(|([a, b], [(_, from), (_, to)])| {
                let apart =
                    |axis: usize| from[axis][1] < to[axis][0] || to[axis][1] < from[axis][0];
                (apart(0) || !a.real().same(&b.real()))
                    && (apart(1) || !a.imaginary().same(&b.imaginary()))
            })
            .collect();
        Some(Track {
            segments,
            ends,
            slanted,
            error,
            reach,
            bounds,
        })
    }

    pub(super) fn slides_onto(&self, tables: &[Box2], reach: &Box2) -> bool {
        let low = [
            reach.min_x.sub(&self.bounds.min_x),
            reach.min_z.sub(&self.bounds.min_z),
        ];
        let high = [
            reach.max_x.sub(&self.bounds.max_x),
            reach.max_z.sub(&self.bounds.max_z),
        ];
        if lt(&high[0], &low[0]) || lt(&high[1], &low[1]) {
            return false;
        }
        let notches = notches_of(tables, reach);
        let near_low = [low[0].near()[0], low[1].near()[0]];
        let near_high = [high[0].near()[0], high[1].near()[0]];
        let farthest = notches
            .iter()
            .flat_map(|notch| notch.near)
            .chain(near_low.into_iter().flatten())
            .chain(near_high.into_iter().flatten())
            .fold(self.reach, |most: f64, value| most.max(value.abs()))
            * 4.0;
        Slides {
            track: self,
            notches,
            area: [
                [near_low[0][0], near_high[0][1]],
                [near_low[1][0], near_high[1][1]],
            ],
            low,
            high,
            error: self.error + farthest * ROUNDING,
            farthest,
        }
        .any()
    }
}

fn places(mut values: Vec<Exact>) -> Vec<Exact> {
    values.sort_by(Exact::compare);
    values.dedup_by(|a, b| a.same(b));
    values
}

fn place(values: &[Exact], value: &Exact) -> usize {
    values.partition_point(|known| lt(known, value))
}

fn notches_of(tables: &[Box2], reach: &Box2) -> Vec<Notch> {
    let margin = reach
        .max_x
        .sub(&reach.min_x)
        .add(&reach.max_z.sub(&reach.min_z))
        .add(&Exact::whole(1.into()));
    let mut xs = vec![reach.min_x.sub(&margin), reach.max_x.add(&margin)];
    let mut zs = vec![reach.min_z.sub(&margin), reach.max_z.add(&margin)];
    for table in tables {
        xs.extend([table.min_x.clone(), table.max_x.clone()]);
        zs.extend([table.min_z.clone(), table.max_z.clone()]);
    }
    let xs = places(xs);
    let zs = places(zs);
    let (wide, deep) = (xs.len() - 1, zs.len() - 1);
    let mut covered = vec![false; wide * deep];
    for table in tables {
        for x in place(&xs, &table.min_x)..place(&xs, &table.max_x) {
            for z in place(&zs, &table.min_z)..place(&zs, &table.max_z) {
                covered[x * deep + z] = true;
            }
        }
    }
    let mut notches = Vec::new();
    for from in 0..wide {
        let mut open = vec![true; deep];
        for to in from..wide {
            for (z, free) in open.iter_mut().enumerate() {
                *free &= !covered[to * deep + z];
            }
            let mut z = 0;
            while z < deep {
                if !open[z] {
                    z += 1;
                    continue;
                }
                let first = z;
                while z < deep && open[z] {
                    z += 1;
                }
                let rows = first..z;
                let ends_at = |x: usize| rows.clone().any(|row| covered[x * deep + row]);
                let whole = (from == 0 || ends_at(from - 1)) && (to + 1 == wide || ends_at(to + 1));
                let rim = to == 0 || from + 1 == wide || z == 1 || first + 1 == deep;
                if whole && !rim {
                    let area = Box2 {
                        min_x: xs[from].clone(),
                        min_z: zs[first].clone(),
                        max_x: xs[to + 1].clone(),
                        max_z: zs[z].clone(),
                    };
                    let near = [&area.min_x, &area.min_z, &area.max_x, &area.max_z]
                        .map(|side| middle(side.near()[0]));
                    notches.push(Notch { area, near });
                }
            }
        }
    }
    notches
}

struct Slides<'a> {
    track: &'a Track<'a>,
    notches: Vec<Notch>,
    area: Near,
    low: [Exact; 2],
    high: [Exact; 2],
    error: f64,
    farthest: f64,
}

impl Slides<'_> {
    fn slab(&self, pair: Pair, slab: usize) -> Slab {
        let [[ax, az], [bx, bz]] = self.track.ends[pair.segment];
        let [min_x, min_z, max_x, max_z] = self.notches[pair.notch].near;
        match slab {
            0 => Slab {
                normal: [1.0, 0.0],
                range: [min_x - ax.max(bx), max_x - ax.min(bx)],
                error: self.error * AXIS_ERROR,
            },
            1 => Slab {
                normal: [0.0, 1.0],
                range: [min_z - az.max(bz), max_z - az.min(bz)],
                error: self.error * AXIS_ERROR,
            },
            _ => {
                let normal = [bz - az, ax - bx];
                let across = over([min_x - ax, max_x - ax], normal[0]);
                let along = over([min_z - az, max_z - az], normal[1]);
                Slab {
                    normal,
                    range: [across[0] + along[0], across[1] + along[1]],
                    error: self.error
                        * SLANT_ERROR
                        * (self.farthest + normal[0].abs() + normal[1].abs()),
                }
            }
        }
    }

    fn slabs(&self, pair: Pair) -> impl Iterator<Item = Slab> + '_ {
        (0..2 + usize::from(self.track.slanted[pair.segment]))
            .map(move |slab| self.slab(pair, slab))
    }

    fn meets(&self, pair: Pair, area: &Near) -> Meets {
        let mut found = Meets::Always;
        for slab in self.slabs(pair) {
            match slab.meets(area) {
                Meets::Never => return Meets::Never,
                Meets::Partly => found = Meets::Partly,
                Meets::Always => {}
            }
        }
        found
    }

    fn line(&self, edge: Edge) -> Line {
        let whole = |value: i64| Exact::whole(value.into());
        match edge {
            Edge::Range { axis, far } => Line {
                a: whole(i64::from(axis == 0)),
                b: whole(i64::from(axis == 1)),
                c: if far {
                    &self.high[axis]
                } else {
                    &self.low[axis]
                }
                .clone(),
            },
            Edge::Slab { pair, slab, far } => {
                let [a, b] = &self.track.segments[pair.segment];
                let area = &self.notches[pair.notch].area;
                let [ax, az] = [a.real(), a.imaginary()];
                let [bx, bz] = [b.real(), b.imaginary()];
                let side = |low: &Exact, high: &Exact, from: &Exact, to: &Exact| {
                    if far {
                        high.sub(&min(from, to))
                    } else {
                        low.sub(&max(from, to))
                    }
                };
                match slab {
                    0 => Line {
                        a: whole(1),
                        b: whole(0),
                        c: side(&area.min_x, &area.max_x, &ax, &bx),
                    },
                    1 => Line {
                        a: whole(0),
                        b: whole(1),
                        c: side(&area.min_z, &area.max_z, &az, &bz),
                    },
                    _ => {
                        let normal = [bz.sub(&az), ax.sub(&bx)];
                        let farthest = |by: &Exact, low: &Exact, high: &Exact| {
                            let rising = by.sign() == Ordering::Greater;
                            by.mul(if rising == far { high } else { low })
                        };
                        let across =
                            farthest(&normal[0], &area.min_x.sub(&ax), &area.max_x.sub(&ax));
                        let along =
                            farthest(&normal[1], &area.min_z.sub(&az), &area.max_z.sub(&az));
                        let [a, b] = normal;
                        Line {
                            a,
                            b,
                            c: across.add(&along),
                        }
                    }
                }
            }
        }
    }

    fn enters(&self, pair: Pair, at: &Corner) -> bool {
        (0..2 + usize::from(self.track.slanted[pair.segment])).all(|slab| {
            let [low, high] = [false, true].map(|far| {
                let line = self.line(Edge::Slab { pair, slab, far });
                let reached = match slab {
                    0 => at.x.clone(),
                    1 => at.z.clone(),
                    _ => line.a.mul(&at.x).add(&line.b.mul(&at.z)),
                };
                reached.compare(&line.c.mul(&at.by))
            });
            low == Ordering::Greater && high == Ordering::Less
        })
    }

    fn clear_at(&self, pairs: impl IntoIterator<Item = Pair>, at: &Corner, near: &Near) -> bool {
        pairs.into_iter().all(|pair| match self.meets(pair, near) {
            Meets::Never => true,
            Meets::Always => false,
            Meets::Partly => !self.enters(pair, at),
        })
    }

    fn pairs(&self) -> impl Iterator<Item = Pair> + '_ {
        (0..self.notches.len()).flat_map(|notch| {
            (0..self.track.segments.len()).map(move |segment| Pair { segment, notch })
        })
    }

    fn crossed(&self, area: &Near, pairs: &[Pair], most: usize) -> Option<Vec<Bundle>> {
        let mut bundles: Vec<Bundle> = Vec::new();
        let mut corners = 0;
        let mut add = |bundle: Bundle| {
            if let Some(known) = bundles
                .iter_mut()
                .find(|known| known.alike(&bundle, self.farthest))
            {
                known.edges.extend(bundle.edges);
            } else {
                corners += bundles
                    .iter()
                    .filter(|known| known.may_cross(&bundle, area, self.farthest))
                    .count();
                bundles.push(bundle);
            }
            corners <= most
        };
        for (axis, far) in [(0, false), (0, true), (1, false), (1, true)] {
            let at = middle(if far { &self.high } else { &self.low }[axis].near()[0]);
            let error = self.error * AXIS_ERROR;
            if area[axis][0] <= at + error && area[axis][1] >= at - error {
                let mut normal = [0.0; 2];
                normal[axis] = 1.0;
                if !add(Bundle {
                    normal,
                    offset: at,
                    slack: error / self.farthest,
                    edges: vec![Edge::Range { axis, far }],
                }) {
                    return None;
                }
            }
        }
        for &pair in pairs {
            for (slab, sides) in self.slabs(pair).enumerate() {
                let length = planar_length(sides.normal[0], sides.normal[1]);
                for far in [false, true] {
                    if sides.edge_crosses(far, area)
                        && !add(Bundle {
                            normal: sides.normal.map(|n| n / length),
                            offset: sides.range[usize::from(far)] / length,
                            slack: sides.error / length / self.farthest,
                            edges: vec![Edge::Slab { pair, slab, far }],
                        })
                    {
                        return None;
                    }
                }
            }
        }
        Some(bundles)
    }

    fn lines(&self, bundle: &Bundle) -> Vec<Line> {
        let mut lines: Vec<Line> = Vec::new();
        for &edge in &bundle.edges {
            let line = self.line(edge);
            if !lines.iter().any(|known| known.same(&line)) {
                lines.push(line);
            }
        }
        lines
    }

    fn corner_clear(&self, area: &Near, bundles: &[Bundle], pairs: &[Pair]) -> bool {
        let known: Vec<OnceCell<Vec<Line>>> = bundles.iter().map(|_| OnceCell::new()).collect();
        let lines = |at: usize| known[at].get_or_init(|| self.lines(&bundles[at]));
        let clear = |one: &Line, other: &Line| {
            one.crossing(other)
                .is_some_and(|at| self.clear_within(area, pairs, &at))
        };
        bundles.iter().enumerate().any(|(at, bundle)| {
            (bundle.turns()
                && lines(at)
                    .iter()
                    .enumerate()
                    .any(|(first, one)| lines(at)[..first].iter().any(|other| clear(one, other))))
                || bundles[..at].iter().enumerate().any(|(other, earlier)| {
                    bundle.may_cross(earlier, area, self.farthest)
                        && lines(at)
                            .iter()
                            .any(|one| lines(other).iter().any(|other| clear(one, other)))
                })
        })
    }

    fn clear_within(&self, area: &Near, pairs: &[Pair], at: &Corner) -> bool {
        let near = at.near();
        (0..2).all(|axis| near[axis][0] <= area[axis][1] && near[axis][1] >= area[axis][0])
            && [&at.x, &at.z].into_iter().enumerate().all(|(axis, value)| {
                le(&self.low[axis].mul(&at.by), value) && le(value, &self.high[axis].mul(&at.by))
            })
            && self.clear_at(pairs.iter().copied(), at, &near)
            && self.clear_at(self.pairs(), at, &near)
    }

    fn any(&self) -> bool {
        let least = self.farthest * LEAST_SIDE;
        let mut waiting: Vec<(Near, Vec<Pair>)> = vec![(self.area, self.pairs().collect())];
        while let Some((area, pairs)) = waiting.pop() {
            let mut partly = Vec::new();
            let blocked = pairs.into_iter().any(|pair| match self.meets(pair, &area) {
                Meets::Never => false,
                Meets::Always => true,
                Meets::Partly => {
                    partly.push(pair);
                    false
                }
            });
            if blocked {
                continue;
            }
            if partly.is_empty() {
                return true;
            }
            let sides = area.map(|[low, high]| high - low);
            let axis = usize::from(sides[1] > sides[0]);
            let most = if sides[axis] > least {
                MOST_CORNERS
            } else {
                usize::MAX
            };
            match self.crossed(&area, &partly, most) {
                Some(bundles) => {
                    if self.corner_clear(&area, &bundles, &partly) {
                        return true;
                    }
                }
                None => {
                    let cut = middle(area[axis]);
                    let mut halves = [area, area];
                    halves[0][axis][0] = cut;
                    halves[1][axis][1] = cut;
                    let [far, near] = halves;
                    waiting.push((far, partly.clone()));
                    waiting.push((near, partly));
                }
            }
        }
        false
    }
}

impl Bundle {
    fn turns(&self) -> bool {
        self.edges.len() > 1
            && self
                .edges
                .iter()
                .any(|edge| matches!(edge, Edge::Slab { slab: 2, .. }))
    }

    fn against(&self, other: &Bundle, facing: f64) -> ([f64; 2], f64) {
        (
            [0, 1].map(|axis| self.normal[axis] - facing * other.normal[axis]),
            self.offset - facing * other.offset,
        )
    }

    fn alike(&self, other: &Bundle, farthest: f64) -> bool {
        let slack = self.slack + other.slack;
        [1.0, -1.0].into_iter().any(|facing| {
            let (normal, offset) = self.against(other, facing);
            normal.iter().all(|n| n.abs() <= slack) && offset.abs() <= slack * farthest
        })
    }

    fn may_cross(&self, other: &Bundle, area: &Near, farthest: f64) -> bool {
        let slack = (self.slack + other.slack) * farthest * AXIS_ERROR;
        [1.0, -1.0].into_iter().all(|facing| {
            let (normal, offset) = self.against(other, facing);
            let across = over(area[0], normal[0]);
            let along = over(area[1], normal[1]);
            across[0] + along[0] <= offset + slack && across[1] + along[1] >= offset - slack
        })
    }
}

impl Line {
    fn same(&self, other: &Line) -> bool {
        self.a.mul(&other.b).same(&other.a.mul(&self.b))
            && self.a.mul(&other.c).same(&other.a.mul(&self.c))
            && self.b.mul(&other.c).same(&other.b.mul(&self.c))
    }

    fn crossing(&self, other: &Line) -> Option<Corner> {
        let by = self.a.mul(&other.b).sub(&other.a.mul(&self.b));
        let x = self.c.mul(&other.b).sub(&other.c.mul(&self.b));
        let z = self.a.mul(&other.c).sub(&other.a.mul(&self.c));
        match by.sign() {
            Ordering::Equal => None,
            Ordering::Greater => Some(Corner { x, z, by }),
            Ordering::Less => Some(Corner {
                x: x.neg(),
                z: z.neg(),
                by: by.neg(),
            }),
        }
    }
}

impl Corner {
    fn near(&self) -> Near {
        let [least, most] = self.by.near()[0];
        [&self.x, &self.z].map(|value| {
            if least <= 0.0 {
                return [f64::NEG_INFINITY, f64::INFINITY];
            }
            let [low, high] = value.near()[0];
            [
                (low / least).min(low / most),
                (high / least).max(high / most),
            ]
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn whole(value: i64) -> Exact {
        Exact::whole(value.into())
    }

    fn point([x, z]: [i64; 2]) -> ExactPoint {
        Exact::plane(&whole(x), &whole(z))
    }

    fn table([min_x, min_z, max_x, max_z]: [i64; 4]) -> Box2 {
        Box2 {
            min_x: whole(min_x),
            min_z: whole(min_z),
            max_x: whole(max_x),
            max_z: whole(max_z),
        }
    }

    fn slides(lines: &[[[i64; 2]; 2]], tables: &[[i64; 4]]) -> bool {
        let segments: Vec<ExactSegment> = lines.iter().map(|line| line.map(point)).collect();
        let tables: Vec<Box2> = tables.iter().copied().map(table).collect();
        let reach = tables
            .iter()
            .skip(1)
            .fold(tables[0].clone(), |all, table| all.union(table));
        Track::of(&segments)
            .expect("the lines have ends")
            .slides_onto(&tables, &reach)
    }

    fn lies_on(lines: &[[[i64; 2]; 2]], tables: &[[i64; 4]], halves: [i64; 2]) -> bool {
        lines.iter().all(|[from, to]| {
            let along = [to[0] - from[0], to[1] - from[1]];
            let steps = along[0].abs().max(along[1].abs());
            (0..2 * steps).all(|step| {
                let [x, z] = [0, 1].map(|axis| {
                    4 * from[axis] + 2 * halves[axis] + (2 * step + 1) * along[axis].signum()
                });
                tables.iter().any(|&[min_x, min_z, max_x, max_z]| {
                    (4 * min_x..=4 * max_x).contains(&x) && (4 * min_z..=4 * max_z).contains(&z)
                })
            })
        })
    }

    #[test]
    fn lines_slide_onto_tables_exactly_when_some_half_step_puts_all_of_them_there() {
        let mut state = 7u64;
        let mut draw = |from: i64, to: i64| {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            from + ((state >> 33) as i64) % (to - from + 1)
        };
        let mut found = [0; 2];
        for _ in 0..600 {
            let mut at = [0, 0];
            let lines: Vec<[[i64; 2]; 2]> = (0..draw(3, 9))
                .map(|_| {
                    let turn = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]]
                        [draw(0, 6) as usize];
                    let from = at;
                    let far = draw(1, 5);
                    at = [at[0] + turn[0] * far, at[1] + turn[1] * far];
                    [from, at]
                })
                .collect();
            let tables: Vec<[i64; 4]> = (0..draw(2, 5))
                .map(|_| {
                    let [x, z] = [draw(0, 9), draw(0, 9)];
                    [x, z, x + draw(2, 9), z + draw(2, 9)]
                })
                .collect();
            let anywhere =
                (-100..=100).any(|x| (-100..=100).any(|z| lies_on(&lines, &tables, [x, z])));
            assert_eq!(slides(&lines, &tables), anywhere, "{lines:?} on {tables:?}");
            found[usize::from(anywhere)] += 1;
        }
        assert!(found.iter().all(|&times| times > 100), "{found:?}");
    }

    #[test]
    fn a_loop_goes_around_a_pit_between_tables_but_a_line_never_crosses_it() {
        let ring = [
            [0, 0, 100, 20],
            [0, 80, 100, 100],
            [0, 20, 20, 80],
            [80, 20, 100, 80],
        ];
        let around = [
            [[0, 0], [80, 0]],
            [[80, 0], [80, 80]],
            [[80, 80], [0, 80]],
            [[0, 80], [0, 0]],
        ];
        assert!(slides(&around, &ring));
        let mut across = around.to_vec();
        across.push([[40, 0], [40, 80]]);
        assert!(!slides(&across, &ring));
    }
}
