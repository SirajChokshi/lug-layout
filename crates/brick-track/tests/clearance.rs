#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use brick_track::polygon::{edge_normals, outline_box, Polygon};
use brick_track::{Clearance, ClearanceTail, Placed, NO_OBSTACLE};
use random::Random;

const SCENES: u64 = 250;
const STEPS: usize = 24;
const LDU: f64 = 10.0;
const TOO_FAR: f64 = 4e9;

type Point = [i128; 2];
type Ratio = [i128; 3];
type Shape = Vec<Point>;

#[derive(Default)]
struct Kept {
    clearance: Clearance,
    standing: Vec<Shape>,
    tail: ClearanceTail,
    detached: Vec<Shape>,
}

fn side([ax, az]: Point, [bx, bz]: Point, [x, z, w]: Ratio) -> i128 {
    (bx - ax) * (z - az * w) - (bz - az) * (x - ax * w)
}

fn edges(shape: &Shape) -> impl Iterator<Item = (Point, Point)> + '_ {
    let next = shape.iter().cycle().skip(1);
    shape.iter().copied().zip(next.copied())
}

fn holds(shape: &Shape, at: Ratio) -> bool {
    let sides = edges(shape).map(|(a, b)| side(a, b, at).signum());
    let (mut left, mut right) = (false, false);
    sides.for_each(|side| (left, right) = (left || side > 0, right || side < 0));
    !(left && right)
}

fn crossing((a, b): (Point, Point), (c, d): (Point, Point)) -> Option<Ratio> {
    let along = |[px, pz]: Point, [qx, qz]: Point| [pz - qz, qx - px, qx * pz - px * qz];
    let ([a, b, c], [d, e, f]) = (along(a, b), along(c, d));
    let w = a * e - b * d;
    let sign = w.signum();
    (w != 0).then_some([(c * e - b * f) * sign, (a * f - c * d) * sign, w.abs()])
}

fn shared(a: &Shape, b: &Shape) -> Option<Vec<Ratio>> {
    let own = a.iter().chain(b).map(|&[x, z]| [x, z, 1]);
    let crossings =
        edges(a).flat_map(|edge| edges(b).filter_map(move |other| crossing(edge, other)));
    let both = own.chain(crossings);
    let corners: Vec<Ratio> = both.filter(|&at| holds(a, at) && holds(b, at)).collect();
    let [x, z, w] = *corners.first()?;
    let flat = |&[px, pz, pw]: &Ratio, &[qx, qz, qw]: &Ratio| {
        x * (pz * qw - pw * qz) - z * (px * qw - pw * qx) + w * (px * qz - pz * qx) == 0
    };
    let wide = corners.iter().any(|p| corners.iter().any(|q| !flat(p, q)));
    wide.then_some(corners)
}

fn moved(shape: &Shape, [dx, dz]: Point) -> Shape {
    shape.iter().map(|[x, z]| [x + dx, z + dz]).collect()
}

fn ldu(shape: &Shape) -> Vec<f64> {
    shape.iter().flatten().map(|&at| at as f64 * LDU).collect()
}

fn any_point(random: &mut Random, reach: usize) -> Point {
    [0; 2].map(|_| random.below(2 * reach + 1) as i128 - reach as i128)
}

fn any_shape(random: &mut Random) -> Shape {
    let size = random.among(&[4, 16, 24, 40, 80]);
    let at = [0; 2].map(|_| 8 * (random.below(17) as i128 - 8));
    let mut points: Vec<Point> = if random.below(3) == 0 {
        let [w, h] = [0; 2].map(|_| 1 + random.below(size) as i128);
        vec![[0, 0], [w, 0], [w, h], [0, h]]
    } else {
        (0..3 + random.below(5))
            .map(|_| any_point(random, size / 2))
            .collect()
    };
    points.sort_unstable();
    let mut hull = Shape::new();
    for turn in [false, true] {
        let floor = hull.len() + 1;
        let order: Vec<Point> = if turn {
            points.iter().rev().copied().collect()
        } else {
            points.clone()
        };
        for [x, z] in order {
            while hull.len() > floor
                && side(hull[hull.len() - 2], hull[hull.len() - 1], [x, z, 1]) <= 0
            {
                hull.pop();
            }
            hull.push([x, z]);
        }
        hull.pop();
    }
    if hull.len() < 3 {
        return any_shape(random);
    }
    if random.below(3) == 0 {
        hull.insert(1, hull[random.below(2)]);
    }
    if random.below(2) == 0 {
        hull.reverse();
    }
    moved(&hull, at)
}

impl Kept {
    fn change(&mut self, random: &mut Random) {
        let few = self.standing.len() - random.below(5).min(self.standing.len());
        match random.below(8) {
            0 => {
                self.clearance.truncate(few);
                self.standing.truncate(few);
            }
            1 => {
                self.clearance.detach_tail(few, &mut self.tail);
                self.detached = self.standing.split_off(few);
            }
            2 => {
                self.clearance.attach_tail(few, &self.tail).unwrap();
                self.standing.truncate(few);
                self.standing.extend_from_slice(&self.detached);
            }
            3 => {
                let shape = ldu(&any_shape(random));
                self.clearance
                    .add_shifted(&shape, TOO_FAR, 0.0)
                    .unwrap_err();
            }
            _ => {
                for _ in 0..1 + random.below(6) {
                    let (shape, by) = (any_shape(random), any_point(random, 20));
                    let [x, z] = by.map(|at| at as f64 * LDU);
                    let added = self.clearance.add_shifted(&ldu(&shape), x, z);
                    assert_eq!(added, Ok(self.standing.len()));
                    self.standing.push(moved(&shape, by));
                }
            }
        }
        assert_eq!(self.clearance.count(), self.standing.len());
    }

    fn some_ids(&self, random: &mut Random, piece: &Shape, count: usize) -> Vec<i32> {
        let mut ids: Vec<i32> = (0..)
            .zip(&self.standing)
            .filter_map(|(id, other)| shared(piece, other).map(|_| id))
            .collect();
        ids.extend([NO_OBSTACLE, self.standing.len() as i32]);
        (0..count).map(|_| random.among(&ids)).collect()
    }

    fn blocker(&self, piece: &Shape, joins: &[Option<&Shape>], passed: &[i32]) -> i32 {
        let blocks = |(id, other): &(i32, &Shape)| {
            !passed.contains(id)
                && shared(piece, other).is_some_and(|corners| {
                    let mut joins = joins.iter().flatten();
                    !joins.any(|join| corners.iter().all(|&at| holds(join, at)))
                })
        };
        (0..)
            .zip(&self.standing)
            .find(blocks)
            .map_or(NO_OBSTACLE, |(id, _)| id)
    }
}

#[test]
fn outlines_that_came_and_went_block_as_the_ones_left_do_in_whole_numbers() {
    let (mut hit, mut clear, mut inside, mut covered) = (0, 0, 0, 0);
    for seed in 0..SCENES {
        let random = &mut Random(seed);
        let (mut solids, mut tops) = (Kept::default(), Kept::default());
        for _ in 0..STEPS {
            solids.change(random);
            tops.change(random);
            let (piece, by) = (any_shape(random), any_point(random, 40));
            let points = ldu(&piece);
            let mut normals = Vec::new();
            edge_normals(&points, &mut normals);
            let placed = Placed {
                outline: Polygon {
                    points: &points,
                    normals: &normals,
                },
                bounds: &outline_box(&points),
                x: by[0] as f64 * LDU,
                z: by[1] as f64 * LDU,
            };
            let piece = moved(&piece, by);
            let joined = solids.some_ids(random, &piece, 2);
            let skips = random.below(4);
            let skipped = solids.some_ids(random, &piece, skips);
            let join = |&id: &i32| solids.standing.get(usize::try_from(id).ok()?);
            let joins: Vec<Option<&Shape>> = joined.iter().map(join).collect();

            let passed = [joined.as_slice(), &skipped].concat();
            let blocker = solids.blocker(&piece, &joins, &passed);
            let found = solids.clearance.blocker_except(placed, &joined, &skipped);
            assert_eq!(found, Ok(blocker), "scene {seed}");
            inside += usize::from(blocker != solids.blocker(&piece, &[], &passed));
            *if blocker == NO_OBSTACLE {
                &mut clear
            } else {
                &mut hit
            } += 1;

            let pair = [joined[0], joined[1]];
            let found = tops
                .clearance
                .blocker_beside_joins(placed, &solids.clearance, pair);
            assert_eq!(found, Ok(tops.blocker(&piece, &joins, &[])), "scene {seed}");

            let corners = solids.standing.iter().flatten().copied();
            let points: Vec<Point> = corners.chain([any_point(random, 80)]).collect();
            let [x, z] = [0, 1].map(|axis| random.among(&points)[axis]);
            let over = |(id, shape): (i32, &Shape)| holds(shape, [x, z, 1]).then_some(id);
            let over: Vec<i32> = (0..).zip(&solids.standing).filter_map(over).collect();
            let mut found = Vec::new();
            let at = [x, z].map(|at| at as f64 * LDU);
            solids.clearance.covering(at[0], at[1], &mut found).unwrap();
            assert_eq!(found, over, "scene {seed}");
            covered += usize::from(!over.is_empty());
        }
    }
    assert!(
        hit > 1_000 && clear > 1_000 && inside > 100 && covered > 1_000,
        "{hit} {clear} {inside} {covered}"
    );
}
