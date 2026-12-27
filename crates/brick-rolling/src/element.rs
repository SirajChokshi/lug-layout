use crate::real::{Point, Real};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Element {
    Line {
        from: Point,
        to: Point,
    },
    Arc {
        centre: Point,
        start: Point,
        radius: Real,
        turn: f64,
        half_turn_tangent: Real,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ElementError {
    Degenerate,
    UnsureSide,
    TooLong,
}

fn arc_point(centre: Point, start: Point, turn: f64, u: Real) -> Point {
    let u2 = u.square();
    let cos_numerator = Real::ONE.minus(u2);
    let sin_numerator = u.scale(2.0 * turn);
    let denominator = Real::ONE.plus(u2);
    let rotated = start
        .scale(cos_numerator)
        .plus(start.perp().scale(sin_numerator));
    centre.plus(rotated.scale(Real::ONE.over(denominator)))
}

fn arc_tangent(start: Point, turn: f64, u: Real) -> Point {
    let u2 = u.square();
    start
        .perp()
        .scale(Real::ONE.minus(u2).scale(turn))
        .minus(start.scale(u.scale(2.0)))
}

impl Element {
    pub fn line(from: Point, to: Point) -> Element {
        Element::Line { from, to }
    }

    pub fn arc(from: Point, heading: Point, to: Point) -> Result<Element, ElementError> {
        let chord = to.minus(from);
        let normal = heading.perp();
        let side = chord.dot(normal);
        let turn = match side.sign() {
            Some(core::cmp::Ordering::Greater) => 1.0,
            Some(core::cmp::Ordering::Less) => -1.0,
            Some(core::cmp::Ordering::Equal) => return Err(ElementError::Degenerate),
            None => return Err(ElementError::UnsureSide),
        };
        let offset = chord.norm_squared().over(side.scale(2.0));
        let centre = from.plus(normal.scale(offset));
        let start = from.minus(centre);
        let radius = start.norm_squared().sqrt();
        let end = to.minus(centre);
        let along = start.dot(end).plus(radius.square());
        if !along.certainly_positive() {
            return Err(ElementError::TooLong);
        }
        let half_turn_tangent = start.cross(end).scale(turn).over(along);
        Ok(Element::Arc {
            centre,
            start,
            radius,
            turn,
            half_turn_tangent,
        })
    }

    pub fn radius(&self) -> Option<Real> {
        match self {
            Element::Line { .. } => None,
            Element::Arc { radius, .. } => Some(*radius),
        }
    }

    pub fn point(&self, v: f64) -> Point {
        self.point_over(Real::exact(v))
    }

    fn point_over(&self, v: Real) -> Point {
        match *self {
            Element::Line { from, to } => from.plus(to.minus(from).scale(v)),
            Element::Arc {
                centre,
                start,
                turn,
                half_turn_tangent,
                ..
            } => arc_point(centre, start, turn, v.times(half_turn_tangent)),
        }
    }

    pub fn tangent(&self, v: f64) -> Point {
        match *self {
            Element::Line { from, to } => to.minus(from),
            Element::Arc {
                start,
                turn,
                half_turn_tangent,
                ..
            } => arc_tangent(start, turn, Real::exact(v).times(half_turn_tangent)),
        }
    }

    pub fn piece(&self, v0: f64, v1: f64) -> Point {
        match *self {
            Element::Line { .. } => self.point_over(Real::between(v0, v1)),
            Element::Arc { radius, .. } => {
                let a = self.point(v0);
                let b = self.point(v1);
                let half_chord = b.minus(a).norm_squared().scale(0.25);
                let sagitta = radius.minus(radius.square().minus(half_chord).sqrt());
                let reach = Real::between(-sagitta.hi().max(0.0), sagitta.hi().max(0.0));
                let hull = a.hull(b);
                Point {
                    x: hull.x.plus(reach),
                    z: hull.z.plus(reach),
                }
            }
        }
    }

    pub fn end(&self) -> Point {
        self.point(1.0)
    }

    pub fn reversed(&self) -> Element {
        match *self {
            Element::Line { from, to } => Element::line(to, from),
            Element::Arc {
                centre,
                radius,
                turn,
                half_turn_tangent,
                ..
            } => Element::Arc {
                centre,
                start: self.end().minus(centre),
                radius,
                turn: -turn,
                half_turn_tangent,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const R40: f64 = 800.0;

    fn inside(range: Real, value: f64) -> bool {
        range.lo() <= value && value <= range.hi()
    }

    fn quarter_arc() -> Element {
        Element::arc(
            Point::exact(0.0, 0.0),
            Point::exact(1.0, 0.0),
            Point::exact(R40, R40),
        )
        .unwrap()
    }

    #[test]
    fn an_arc_from_a_tangent_and_an_end_has_its_exact_centre_and_radius() {
        let Element::Arc {
            centre,
            radius,
            turn,
            ..
        } = quarter_arc()
        else {
            panic!("expected an arc");
        };
        assert_eq!(centre, Point::exact(0.0, R40));
        assert_eq!(radius, Real::exact(R40));
        assert_eq!(turn, 1.0);
    }

    #[test]
    fn an_arc_passes_through_both_ends_and_turns_towards_its_centre() {
        let arc = quarter_arc();
        assert_eq!(arc.point(0.0), Point::exact(0.0, 0.0));
        let end = arc.end();
        assert!(inside(end.x, R40) && inside(end.z, R40));
        let middle = arc.point(0.5);
        let from_centre = middle.minus(Point::exact(0.0, R40));
        assert!(inside(from_centre.norm_squared(), R40 * R40));
        let tangent = arc.tangent(0.0);
        assert!(tangent.x.certainly_positive());
        assert_eq!(tangent.z, Real::ZERO);
    }

    #[test]
    fn an_arc_run_backwards_keeps_its_circle_and_swaps_its_ends() {
        let arc = Element::arc(
            Point::exact(0.0, 0.0),
            Point::exact(1.0, 0.0),
            Point::exact(480.0, 160.0),
        )
        .unwrap();
        let back = arc.reversed();
        assert_eq!(back.radius(), arc.radius());
        let narrow = |x: Real, z: Real, value: [f64; 2]| {
            inside(x, value[0]) && inside(z, value[1]) && x.width().max(z.width()) < 1e-9
        };
        let (start, end) = (back.point(0.0), back.end());
        assert!(narrow(start.x, start.z, [480.0, 160.0]), "{start:?}");
        assert!(narrow(end.x, end.z, [0.0, 0.0]), "{end:?}");
        assert!(back.tangent(1.0).x.certainly_negative());
    }

    #[test]
    fn a_right_hand_arc_turns_the_other_way() {
        let arc = Element::arc(
            Point::exact(0.0, 0.0),
            Point::exact(1.0, 0.0),
            Point::exact(R40, -R40),
        )
        .unwrap();
        let Element::Arc { turn, centre, .. } = arc else {
            panic!("expected an arc");
        };
        assert_eq!(turn, -1.0);
        assert_eq!(centre, Point::exact(0.0, -R40));
        assert!(arc.point(0.5).z.certainly_negative());
    }

    #[test]
    fn a_piece_of_an_arc_lies_inside_its_enclosure() {
        let arc = quarter_arc();
        let piece = arc.piece(0.25, 0.5);
        for step in 0..=64 {
            let v = 0.25 + 0.25 * f64::from(step) / 64.0;
            let point = arc.point(v);
            assert!(piece.x.lo() <= point.x.lo() && point.x.hi() <= piece.x.hi());
            assert!(piece.z.lo() <= point.z.lo() && point.z.hi() <= piece.z.hi());
        }
        assert!(piece.x.width() < 330.0 && piece.z.width() < 330.0);
    }

    #[test]
    fn a_point_on_the_tangent_line_is_not_an_arc() {
        assert_eq!(
            Element::arc(
                Point::exact(0.0, 0.0),
                Point::exact(1.0, 0.0),
                Point::exact(320.0, 0.0)
            ),
            Err(ElementError::Degenerate)
        );
    }
}
