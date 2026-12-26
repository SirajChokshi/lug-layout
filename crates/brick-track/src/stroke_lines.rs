use brick_math::units::STUD_LDU;

use crate::polygon::{contains, outline_box, plane_hypot};

const STEP_LDU: f64 = STUD_LDU as f64;
const CURVE_REACH_PIECES: f64 = 3.0;
const SLIP_PIECES: f64 = 0.25;
const LEAVE: u8 = 0;
const JOIN: u8 = 1;

type Point = [f64; 2];

struct Reader<'a> {
    values: &'a [f64],
}

impl<'a> Reader<'a> {
    fn next(&mut self) -> Option<f64> {
        let (&first, rest) = self.values.split_first()?;
        self.values = rest;
        Some(first)
    }

    fn count(&mut self) -> Option<usize> {
        let value = self.next()?;
        if value < 0.0 || value.fract() != 0.0 || value > self.values.len() as f64 {
            return None;
        }
        Some(value as usize)
    }

    fn take(&mut self, count: usize) -> Option<&'a [f64]> {
        let taken = self.values.get(..count)?;
        self.values = self.values.get(count..)?;
        Some(taken)
    }

    fn point(&mut self) -> Option<Point> {
        Some([self.next()?, self.next()?])
    }

    fn list(&mut self, width: usize) -> Option<&'a [f64]> {
        let count = self.count()?;
        self.take(count.checked_mul(width)?)
    }
}

struct Piece<'a> {
    curved: bool,
    reachable: bool,
    bounds: [f64; 4],
    frame: Point,
    pose: Point,
    outline: &'a [f64],
    routes: &'a [f64],
    neighbours: Vec<usize>,
}

#[derive(Clone, Copy)]
struct Met {
    placement: usize,
    arc: f64,
    side: Option<Point>,
    last: usize,
}

struct Query<'a> {
    mode: u8,
    start: usize,
    from: f64,
    blocked_arc: f64,
    max_length: f64,
    frame: Point,
    stroke: &'a [f64],
    pieces: Vec<Piece<'a>>,
}

fn index(value: f64, count: usize) -> Option<usize> {
    (value >= 0.0 && value.fract() == 0.0 && value < count as f64).then_some(value as usize)
}

impl<'a> Query<'a> {
    fn read(input: &'a [f64]) -> Option<Self> {
        let mut r = Reader { values: input };
        let mode = match r.next()? {
            0.0 => LEAVE,
            1.0 => JOIN,
            _ => return None,
        };
        let start = r.next()?;
        let from = r.next()?;
        let blocked_arc = r.next()?;
        let max_length = r.next()?;
        let frame = r.point()?;
        let stroke = r.list(3)?;
        if stroke.is_empty() {
            return None;
        }
        let count = r.count()?;
        let mut pieces = Vec::with_capacity(count);
        for _ in 0..count {
            let curved = r.next()? != 0.0;
            let reachable = r.next()? != 0.0;
            let laid = r.next()? != 0.0;
            let bounds = [r.next()?, r.next()?, r.next()?, r.next()?];
            let piece_frame = r.point()?;
            let pose = r.point()?;
            let outline = r.list(2)?;
            let routes = r.list(4)?;
            let neighbours = r
                .list(1)?
                .iter()
                .map(|&n| index(n, count))
                .collect::<Option<Vec<_>>>()?;
            pieces.push(Piece {
                curved,
                reachable,
                bounds: if laid { bounds } else { outline_box(outline) },
                frame: piece_frame,
                pose,
                outline,
                routes,
                neighbours,
            });
        }
        if !r.values.is_empty() {
            return None;
        }
        Some(Self {
            mode,
            start: index(start, count)?,
            from,
            blocked_arc,
            max_length,
            frame,
            stroke,
            pieces,
        })
    }

    fn length(&self) -> f64 {
        self.stroke[self.stroke.len() - 1]
    }

    fn point_at(&self, arc: f64) -> Point {
        let points = self.stroke.as_chunks::<3>().0;
        if points.len() == 1 {
            return [points[0][0], points[0][1]];
        }
        let clamped = arc.max(0.0).min(self.length());
        let mut lo = 0;
        let mut hi = points.len() - 1;
        while hi - lo > 1 {
            let mid = (lo + hi) / 2;
            if points[mid][2] <= clamped {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let a = points[lo];
        let b = points[lo + 1];
        let span = b[2] - a[2];
        let t = if span > 0.0 {
            (clamped - a[2]) / span
        } else {
            0.0
        };
        [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
    }

    fn under(&self, near: usize, [x, z]: Point) -> Option<usize> {
        let x = x + self.frame[0];
        let z = z + self.frame[1];
        self.pieces[near]
            .neighbours
            .iter()
            .copied()
            .find(|&p| contains(self.pieces[p].outline, x, z))
    }

    fn beside(&self, near: usize, [x, z]: Point) -> usize {
        let x = x + self.frame[0];
        let z = z + self.frame[1];
        let mut nearest = near;
        let mut nearest_ldu = f64::INFINITY;
        for &p in &self.pieces[near].neighbours {
            let [min_x, min_z, max_x, max_z] = self.pieces[p].bounds;
            let dx = (min_x - x).max(0.0).max(x - max_x);
            let dz = (min_z - z).max(0.0).max(z - max_z);
            let distance = plane_hypot(dx, dz);
            if distance >= nearest_ldu {
                continue;
            }
            nearest = p;
            nearest_ldu = distance;
        }
        nearest
    }

    fn nearest_on(&self, placement: usize, [x, z]: Point) -> Point {
        let piece = &self.pieces[placement];
        let x = x + self.frame[0] - piece.frame[0];
        let z = z + self.frame[1] - piece.frame[1];
        let mut nearest = piece.pose;
        let mut nearest_ldu = f64::INFINITY;
        for &[sx, sz, ex, ez] in piece.routes.as_chunks::<4>().0 {
            let dx = ex - sx;
            let dz = ez - sz;
            let length_squared = dx * dx + dz * dz;
            if length_squared == 0.0 {
                continue;
            }
            let along = ((x - sx) * dx + (z - sz) * dz) / length_squared;
            let at = along.max(0.0).min(1.0);
            let on = [sx + at * dx, sz + at * dz];
            let distance = plane_hypot(x - on[0], z - on[1]);
            if distance >= nearest_ldu {
                continue;
            }
            nearest = on;
            nearest_ldu = distance;
        }
        [
            nearest[0] + piece.frame[0] - self.frame[0],
            nearest[1] + piece.frame[1] - self.frame[1],
        ]
    }

    fn side_of(&self, line: usize, beside: usize, point: Point) -> Point {
        if line == beside {
            return point;
        }
        let on = self.nearest_on(line, point);
        let from = self.nearest_on(beside, point);
        [on[0] + point[0] - from[0], on[1] + point[1] - from[1]]
    }

    fn samples(&self, from: f64) -> impl Iterator<Item = f64> {
        let length = self.length();
        let count = ((length - from) / STEP_LDU).ceil();
        let mut i = 0.0;
        std::iter::from_fn(move || {
            if i > count || count.is_nan() {
                return None;
            }
            let arc = length.min(from + i * STEP_LDU);
            i += 1.0;
            Some(arc)
        })
    }

    fn leave(&self) -> Option<Met> {
        let mut last: Option<usize> = None;
        let mut straight: Option<usize> = None;
        let mut straight_arc = 0.0;
        let mut left: Option<Met> = None;
        for arc in self.samples(0.0) {
            let point = self.point_at(arc);
            let Some(under) = self.under(last.unwrap_or(self.start), point) else {
                if let Some(found) = left {
                    if arc - found.arc > self.max_length * SLIP_PIECES {
                        return Some(found);
                    }
                    continue;
                }
                let previous = last?;
                if !self.pieces[previous].reachable {
                    return None;
                }
                let reached = arc - straight_arc <= CURVE_REACH_PIECES * self.max_length;
                let placement = if reached {
                    straight.unwrap_or(previous)
                } else {
                    previous
                };
                left = Some(Met {
                    placement,
                    arc,
                    side: Some(self.side_of(placement, previous, point)),
                    last: previous,
                });
                continue;
            };
            if last.is_none() && !self.pieces[under].reachable {
                return None;
            }
            last = Some(under);
            if left.is_some() {
                straight = None;
            }
            left = None;
            if self.pieces[under].curved {
                continue;
            }
            straight = Some(under);
            straight_arc = arc;
        }
        left
    }

    fn join(&self) -> Option<Met> {
        let mut near = self.start;
        let mut from = self.from.max(self.blocked_arc - self.max_length);
        while from > self.from {
            if self.under(self.start, self.point_at(from)).is_none() {
                break;
            }
            from = self.from.max(from - STEP_LDU);
        }
        let mut off: Option<Point> = None;
        let mut joined: Option<Met> = None;
        let mut on_arc = 0.0;
        for arc in self.samples(from) {
            let point = self.point_at(arc);
            let Some(under) = self.under(near, point) else {
                if joined.is_some() {
                    if arc == self.length() || arc - on_arc > self.max_length * SLIP_PIECES {
                        return None;
                    }
                    continue;
                }
                near = self.beside(near, point);
                off = Some(point);
                continue;
            };
            let side = off?;
            match joined.as_mut() {
                None => {
                    joined = Some(Met {
                        placement: under,
                        arc,
                        side: Some(side),
                        last: under,
                    });
                }
                Some(found) => {
                    if self.pieces[found.placement].curved
                        && !self.pieces[under].curved
                        && arc - found.arc <= CURVE_REACH_PIECES * self.max_length
                    {
                        found.side = Some(self.side_of(under, found.placement, side));
                        found.placement = under;
                    }
                }
            }
            near = under;
            on_arc = arc;
        }
        joined
    }

    fn end(&self) -> Option<Met> {
        let length = self.length();
        let placement = self.under(self.start, self.point_at(length))?;
        let count = (length / STEP_LDU).ceil();
        let mut i = 0.0;
        let mut side = None;
        while i <= count {
            let point = self.point_at((length - i * STEP_LDU).max(0.0));
            if self.under(placement, point).is_none() {
                side = Some(point);
                break;
            }
            i += 1.0;
        }
        Some(Met {
            placement,
            arc: length,
            side,
            last: placement,
        })
    }
}

pub fn find(input: &[f64]) -> Option<Vec<f64>> {
    let query = Query::read(input)?;
    let found = match query.mode {
        LEAVE => query.leave(),
        _ => query.join().or_else(|| query.end()),
    };
    Some(match found {
        None => Vec::new(),
        Some(met) => {
            let side = met.side.unwrap_or([0.0, 0.0]);
            vec![
                met.placement as f64,
                met.arc,
                f64::from(u8::from(met.side.is_some())),
                side[0],
                side[1],
                met.last as f64,
            ]
        }
    })
}
