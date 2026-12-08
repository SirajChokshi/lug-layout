use crate::element::Element;
use crate::real::{Point, Real};

const SEARCH_STEPS: u32 = 96;
const FIRST_BRACKET: f64 = 4e-15;
const LAST_BRACKET: f64 = 1e-6;
const BRACKET_GROWTH: f64 = 4.0;
const BACK_STEPS: u32 = 48;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ahead {
    Found { lo: f64, hi: f64 },
    Beyond,
    Within { lo: f64 },
    Unsure,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Excess {
    Value(Real),
    Beyond,
    Unsure,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Fast {
    Line {
        x: f64,
        z: f64,
        dx: f64,
        dz: f64,
    },
    Arc {
        cx: f64,
        cz: f64,
        sx: f64,
        sz: f64,
        turn: f64,
        end: f64,
    },
}

impl Fast {
    fn of(element: &Element) -> Fast {
        match *element {
            Element::Line { from, to } => {
                let [x, z] = from.mid();
                let [tx, tz] = to.mid();
                Fast::Line {
                    x,
                    z,
                    dx: tx - x,
                    dz: tz - z,
                }
            }
            Element::Arc {
                centre,
                start,
                turn,
                half_turn_tangent,
                ..
            } => {
                let [cx, cz] = centre.mid();
                let [sx, sz] = start.mid();
                Fast::Arc {
                    cx,
                    cz,
                    sx,
                    sz,
                    turn,
                    end: half_turn_tangent.mid(),
                }
            }
        }
    }

    fn point(&self, v: f64) -> [f64; 2] {
        match *self {
            Fast::Line { x, z, dx, dz } => [x + v * dx, z + v * dz],
            Fast::Arc {
                cx,
                cz,
                sx,
                sz,
                turn,
                end,
            } => {
                let u = v * end;
                let u2 = u * u;
                let cos = (1.0 - u2) / (1.0 + u2);
                let sin = turn * 2.0 * u / (1.0 + u2);
                [cx + cos * sx - sin * sz, cz + cos * sz + sin * sx]
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Path {
    elements: Vec<Element>,
    fast: Vec<Fast>,
}

pub fn excess(point: Point, from: Point, chord: f64) -> Real {
    point
        .minus(from)
        .norm_squared()
        .minus(Real::exact(chord).square())
}

pub fn fast_excess(point: [f64; 2], from: [f64; 2], chord: f64) -> f64 {
    let dx = point[0] - from[0];
    let dz = point[1] - from[1];
    dx * dx + dz * dz - chord * chord
}

#[derive(Clone, Copy)]
enum Found {
    Root(f64),
    Beyond,
    BeyondFrom,
    BeyondAfter(f64),
    Lost,
}

impl Path {
    pub fn new(elements: Vec<Element>) -> Path {
        let fast = elements.iter().map(Fast::of).collect();
        Path { elements, fast }
    }

    pub fn elements(&self) -> &[Element] {
        &self.elements
    }

    pub fn end(&self) -> f64 {
        self.elements.len() as f64
    }

    fn locate(&self, s: f64) -> (usize, f64) {
        let last = self.elements.len().saturating_sub(1);
        let clamped = s.clamp(0.0, self.end());
        let index = (clamped.floor() as usize).min(last);
        (index, clamped - index as f64)
    }

    pub fn point(&self, s: f64) -> Point {
        let (index, v) = self.locate(s);
        self.elements[index].point(v)
    }

    pub fn fast_point(&self, s: f64) -> [f64; 2] {
        let (index, v) = self.locate(s);
        self.fast[index].point(v)
    }

    pub fn tangent(&self, s: f64) -> Point {
        let (index, v) = self.locate(s);
        self.elements[index].tangent(v)
    }

    pub fn piece(&self, s0: f64, s1: f64) -> Point {
        let (first, v0) = self.locate(s0);
        let (last, v1) = self.locate(s1);
        if first == last {
            return self.elements[first].piece(v0, v1);
        }
        let mut hull = self.elements[first].piece(v0, 1.0);
        for element in &self.elements[first + 1..last] {
            hull = hull.hull(element.piece(0.0, 1.0));
        }
        hull.hull(self.elements[last].piece(0.0, v1))
    }

    fn search<E>(&self, from: f64, estimate: &mut E) -> Found
    where
        E: FnMut(f64) -> Option<f64>,
    {
        let end = self.end();
        let mut low = from;
        let Some(mut low_value) = estimate(from) else {
            return Found::BeyondFrom;
        };
        if low_value >= 0.0 {
            return Found::Lost;
        }
        let mut high = None;
        let mut probe = from.floor() + 1.0;
        while probe <= end {
            match estimate(probe) {
                Some(value) if value < 0.0 => {
                    low = probe;
                    low_value = value;
                }
                found => {
                    high = Some((probe, found));
                    break;
                }
            }
            probe += 1.0;
        }
        let Some((mut high_at, mut high_value)) = high else {
            return Found::Beyond;
        };
        let mut lowered = false;
        let mut raised = false;
        for _ in 0..SEARCH_STEPS {
            let gap = high_at - low;
            if gap <= f64::EPSILON * high_at.abs().max(1.0) {
                break;
            }
            let middle = match high_value {
                Some(value) if value > low_value => {
                    let secant = low + gap * (-low_value) / (value - low_value);
                    if secant > low && secant < high_at {
                        secant
                    } else {
                        low + gap / 2.0
                    }
                }
                _ => low + gap / 2.0,
            };
            match estimate(middle) {
                Some(value) if value < 0.0 => {
                    low = middle;
                    low_value = value;
                    if lowered {
                        if let Some(v) = high_value.as_mut() {
                            *v /= 2.0;
                        }
                    }
                    lowered = true;
                    raised = false;
                }
                Some(value) => {
                    high_at = middle;
                    high_value = Some(value);
                    if raised {
                        low_value /= 2.0;
                    }
                    raised = true;
                    lowered = false;
                    if value == 0.0 {
                        break;
                    }
                }
                None => {
                    high_at = middle;
                    high_value = None;
                    lowered = false;
                    raised = false;
                }
            }
        }
        match high_value {
            Some(_) => Found::Root(high_at),
            None => Found::BeyondAfter(low),
        }
    }

    pub fn solve<E, C>(&self, from: f64, mut estimate: E, mut certify: C) -> Ahead
    where
        E: FnMut(f64) -> Option<f64>,
        C: FnMut(f64) -> Excess,
    {
        let end = self.end();
        let hint = match self.search(from, &mut estimate) {
            Found::Root(root) => root,
            Found::Lost => from,
            Found::Beyond => {
                if matches!(certify(end), Excess::Value(v) if v.certainly_negative()) {
                    return Ahead::Beyond;
                }
                end
            }
            Found::BeyondFrom => {
                if certify(from) == Excess::Beyond {
                    return Ahead::Beyond;
                }
                from
            }
            Found::BeyondAfter(last) => last,
        };
        let mut lowest_below: Option<f64> = None;
        let mut width = FIRST_BRACKET * hint.abs().max(1.0);
        while width <= LAST_BRACKET {
            let lo = (hint - width).max(from);
            let hi = (hint + width).min(end);
            if matches!(certify(lo), Excess::Value(v) if v.certainly_negative()) {
                lowest_below = Some(lowest_below.map_or(lo, |known| known.max(lo)));
                if matches!(certify(hi), Excess::Value(v) if v.certainly_positive()) {
                    return Ahead::Found { lo, hi };
                }
            }
            width *= BRACKET_GROWTH;
        }
        if let Some(lo) = lowest_below {
            return Ahead::Within { lo };
        }
        let mut back = hint;
        for _ in 0..BACK_STEPS {
            back = from + (back - from) / 2.0;
            if matches!(certify(back), Excess::Value(v) if v.certainly_negative()) {
                return Ahead::Within { lo: back };
            }
        }
        if matches!(certify(from), Excess::Value(v) if v.certainly_negative()) {
            Ahead::Within { lo: from }
        } else {
            Ahead::Unsure
        }
    }

    pub fn fast_solve<E>(&self, from: f64, mut estimate: E) -> Option<f64>
    where
        E: FnMut(f64) -> Option<f64>,
    {
        match self.search(from, &mut estimate) {
            Found::Root(root) => Some(root),
            _ => None,
        }
    }

    pub fn fast_ahead(&self, from_point: [f64; 2], from: f64, chord: f64) -> Option<f64> {
        self.fast_solve(from, |s| {
            Some(fast_excess(self.fast_point(s), from_point, chord))
        })
    }

    pub fn ahead(&self, from_point: Point, from: f64, chord: f64) -> Ahead {
        let centre = from_point.mid();
        self.solve(
            from,
            |s| Some(fast_excess(self.fast_point(s), centre, chord)),
            |s| Excess::Value(excess(self.point(s), from_point, chord)),
        )
    }

    pub fn arc_length(&self) -> f64 {
        self.elements.iter().map(element_length).sum()
    }
}

pub fn element_length(element: &Element) -> f64 {
    match *element {
        Element::Line { from, to } => {
            let [ax, az] = from.mid();
            let [bx, bz] = to.mid();
            ((bx - ax) * (bx - ax) + (bz - az) * (bz - az)).sqrt()
        }
        Element::Arc {
            radius,
            half_turn_tangent,
            ..
        } => 2.0 * radius.mid() * libm::atan(half_turn_tangent.mid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STRAIGHT: f64 = 320.0;
    const R40: f64 = 800.0;

    fn straight_then_curve() -> Path {
        let line = Element::line(Point::exact(0.0, 0.0), Point::exact(STRAIGHT, 0.0));
        let arc = Element::arc(
            Point::exact(STRAIGHT, 0.0),
            Point::exact(1.0, 0.0),
            Point::exact(STRAIGHT + R40, R40),
        )
        .unwrap();
        Path::new(vec![line, arc])
    }

    #[test]
    fn a_point_a_chord_ahead_on_a_straight_is_bracketed_exactly_where_it_lies() {
        let path = straight_then_curve();
        let Ahead::Found { lo, hi } = path.ahead(path.point(0.0), 0.0, 100.0) else {
            panic!("expected a bracket");
        };
        assert!(lo <= 100.0 / STRAIGHT && 100.0 / STRAIGHT <= hi);
        assert!(hi - lo < 1e-9);
    }

    #[test]
    fn a_chord_reaching_into_the_curve_lands_on_the_circle_at_that_distance() {
        let path = straight_then_curve();
        let start = path.point(0.5);
        let Ahead::Found { lo, hi } = path.ahead(start, 0.5, 400.0) else {
            panic!("expected a bracket");
        };
        assert!(lo > 1.0);
        let landed = path.piece(lo, hi);
        let distance = landed.minus(start).norm_squared();
        assert!(distance.lo() <= 160_000.0 && 160_000.0 <= distance.hi());
        let radial = landed.minus(Point::exact(STRAIGHT, R40)).norm_squared();
        assert!(radial.lo() <= R40 * R40 + 1e-3 && R40 * R40 - 1e-3 <= radial.hi());
    }

    #[test]
    fn a_chord_longer_than_the_rest_of_the_path_is_beyond_it() {
        let path = straight_then_curve();
        assert_eq!(path.ahead(path.point(0.0), 0.0, 5_000.0), Ahead::Beyond);
    }

    #[test]
    fn the_fast_path_follows_the_exact_one() {
        let path = straight_then_curve();
        for step in 0..=20 {
            let s = f64::from(step) / 10.0;
            let exact = path.point(s);
            let [x, z] = path.fast_point(s);
            assert!((exact.x.mid() - x).abs() < 1e-9 && (exact.z.mid() - z).abs() < 1e-9);
        }
    }

    #[test]
    fn element_lengths_follow_the_geometry() {
        let path = straight_then_curve();
        let quarter = core::f64::consts::FRAC_PI_2 * R40;
        assert!((path.arc_length() - (STRAIGHT + quarter)).abs() < 1e-9);
    }
}
