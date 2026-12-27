#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::cmp::Reverse;

use brick_roads::{RoadSurface, Side, StagedParts, CELL_FLAT, CELL_NONE, CELL_POCKET};
use brick_roads::{NO_STUD, NO_TOP};
use random::Random;

const MODELS: u64 = 4000;
const STUD: i64 = 20;
const HALF: i64 = STUD / 2;
const LDU: f64 = 16.0;
const SUNK: f64 = 4.0;
const OFF: f64 = 0.03;
const UPRIGHT: [[f64; 2]; 8] = [
    [1.0, 0.0],
    [0.0, 1.0],
    [-1.0, 0.0],
    [0.0, -1.0],
    [-1.0, 0.0],
    [0.0, -1.0],
    [1.0, 0.0],
    [0.0, 1.0],
];
const FIRST_MIRRORED: usize = 4;

#[derive(Debug)]
struct Part {
    wide: i64,
    deep: i64,
    tall: f64,
    codes: Option<Vec<u8>>,
    studs: Vec<[f64; 3]>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stands {
    Upright,
    Askew,
    Tipped,
}

#[derive(Debug)]
struct Brick {
    part: usize,
    stands: Stands,
    x_axis: [f64; 2],
    z_axis: [f64; 2],
    at: [f64; 3],
}

#[derive(Debug, PartialEq)]
struct Spot {
    top: i32,
    stud: i32,
    road: u8,
    occupied: u8,
}

fn any_part(random: &mut Random) -> Part {
    let (wide, deep) = (random.among(&[1, 2, 2, 4]), random.among(&[1, 2, 3]));
    let tall = random.among(&[8.0, 8.0, 8.0, 24.0]);
    let usual = random.below(4);
    let mut codes = Vec::new();
    let mut studs = Vec::new();
    for row in 0..deep {
        for column in 0..wide {
            let x = ((column * 2 + 1 - wide) * HALF) as f64;
            let z = ((row * 2 + 1 - deep) * HALF) as f64;
            let look = if random.below(4) > 0 {
                usual
            } else {
                random.below(6)
            };
            codes.push(match look {
                0 | 1 => CELL_FLAT,
                3 | 4 => CELL_POCKET,
                _ => CELL_NONE,
            });
            match look {
                2 => studs.push([x, tall, z]),
                3 => studs.push([x, tall - SUNK, z]),
                _ => {}
            }
            if random.below(16) == 0 {
                let aside = random.among(&[10.0, -10.0, 5.0]);
                studs.push([x + aside, tall, z + random.among(&[0.0, 0.0, 10.0])]);
            }
            if random.below(60) == 0 {
                studs.push([x + OFF, tall, z]);
            }
        }
    }
    Part {
        wide,
        deep,
        tall,
        codes: (random.below(8) > 0).then_some(codes),
        studs,
    }
}

impl Brick {
    fn plan(&self, x: f64, z: f64) -> (f64, f64) {
        (
            self.at[0] + self.x_axis[0] * x + self.z_axis[0] * z,
            self.at[2] + self.x_axis[1] * x + self.z_axis[1] * z,
        )
    }

    fn corners(&self, part: &Part) -> [(f64, f64); 2] {
        let (x, z) = ((part.wide * HALF) as f64, (part.deep * HALF) as f64);
        let corners = [(-x, -z), (x, -z), (-x, z), (x, z)].map(|(x, z)| self.plan(x, z));
        let of = |pick: fn(f64, f64) -> f64| {
            corners
                .into_iter()
                .reduce(|a, b| (pick(a.0, b.0), pick(a.1, b.1)))
                .expect("four corners")
        };
        [of(f64::min), of(f64::max)]
    }

    fn over(&self, part: &Part, x: f64, z: f64) -> bool {
        let [min, max] = self.corners(part);
        min.0 <= x && x <= max.0 && min.1 <= z && z <= max.1
    }

    fn top(&self, part: &Part) -> f64 {
        self.at[1] + part.tall
    }

    fn code_over(&self, part: &Part, x: f64, z: f64) -> u8 {
        let Some(codes) = part
            .codes
            .as_ref()
            .filter(|_| self.stands == Stands::Upright)
        else {
            return CELL_NONE;
        };
        let centre = |across: i64, wide: i64| ((across * 2 + 1 - wide) * HALF) as f64;
        (0..part.deep)
            .flat_map(|row| (0..part.wide).map(move |column| (column, row)))
            .position(|(column, row)| {
                self.plan(centre(column, part.wide), centre(row, part.deep)) == (x, z)
            })
            .map_or(CELL_NONE, |at| codes[at])
    }

    fn studs(&self, part: &Part) -> Vec<(f64, f64, f64)> {
        let up = part.studs.iter().filter(|_| self.stands != Stands::Tipped);
        up.map(|&[x, y, z]| {
            let (world_x, world_z) = self.plan(x, z);
            (world_x, self.at[1] + y, world_z)
        })
        .collect()
    }
}

fn any_brick(random: &mut Random, parts: &[Part], span: (i64, i64)) -> Brick {
    let part = random.below(parts.len());
    let Part { wide, deep, .. } = parts[part];
    let turn = random.below(UPRIGHT.len());
    let across = turn.is_multiple_of(2);
    let (wide, deep) = if across { (wide, deep) } else { (deep, wide) };
    let mut corner = |cells: i64, size: i64| {
        let slip = random.among(&[0, 0, 0, 0, 0, 0, HALF]);
        (random.below(cells as usize + 1) as i64 - 1) * STUD + slip + size * HALF
    };
    let at = [
        corner(span.0, wide) as f64,
        0.0,
        corner(span.1, deep) as f64,
    ];
    let x_axis = UPRIGHT[turn];
    let away = if turn < FIRST_MIRRORED { 1.0 } else { -1.0 };
    let z_axis = [-x_axis[1] * away, x_axis[0] * away];
    let y = random.among(&[0.0, 0.0, 0.0, 8.0, 16.0, 4.0]);
    let y = if random.below(20) == 0 { y + OFF } else { y };
    let mut brick = Brick {
        part,
        stands: Stands::Upright,
        x_axis,
        z_axis,
        at: [at[0], y, at[2]],
    };
    match random.below(24) {
        0 => brick.stands = Stands::Tipped,
        1 => {
            brick.stands = Stands::Askew;
            (brick.x_axis, brick.z_axis) = ([0.6, 0.8], [-0.8, 0.6]);
        }
        _ => {}
    }
    brick
}

fn identified(ldu: f64) -> Option<i32> {
    let sixteenths = ldu * LDU;
    let whole = sixteenths.round();
    ((sixteenths - whole).abs() < 0.008).then_some(whole as i32)
}

fn spot_at(parts: &[Part], bricks: &[Brick], x: f64, z: f64) -> (Spot, bool) {
    let over: Vec<(&Brick, &Part)> = bricks
        .iter()
        .map(|brick| (brick, &parts[brick.part]))
        .filter(|(brick, part)| brick.over(part, x, z))
        .collect();
    let mut spot = Spot {
        top: NO_TOP,
        stud: NO_STUD,
        road: 0,
        occupied: u8::from(!over.is_empty()),
    };
    let high = over
        .iter()
        .map(|(brick, part)| brick.top(part))
        .fold(f64::NEG_INFINITY, f64::max);
    let Some(top) = identified(high).filter(|_| high.is_finite()) else {
        return (spot, false);
    };
    spot.top = top;
    let reaching: Vec<_> = over
        .iter()
        .filter(|(brick, part)| brick.top(part) == high)
        .collect();
    let flat = reaching
        .iter()
        .any(|(brick, part)| brick.code_over(part, x, z) == CELL_FLAT);
    let mut recessed = None;
    if let [(brick, part)] = reaching[..] {
        let others = over
            .iter()
            .filter(|(other, _)| !std::ptr::eq(*other, *brick));
        let sunk_under = others
            .map(|(other, part)| other.top(part))
            .fold(f64::NEG_INFINITY, f64::max);
        recessed = brick
            .studs(part)
            .into_iter()
            .filter(|&(sx, y, sz)| (sx, sz) == (x, z) && y < high && y >= sunk_under)
            .filter(|_| brick.code_over(part, x, z) == CELL_POCKET)
            .map(|(_, y, _)| y)
            .reduce(f64::max);
    }
    let standing: Vec<(f64, f64)> = bricks
        .iter()
        .flat_map(|brick| brick.studs(&parts[brick.part]))
        .filter(|&(_, y, _)| (y - high).abs() < 0.0005)
        .map(|(sx, _, sz)| (sx - x, sz - z))
        .filter(|&(dx, dz)| {
            let clear = [dx, dz].map(|away| identified(away).is_some()) == [true; 2];
            let reach = STUD as f64 + if clear { 0.0 } else { 0.0005 };
            dx.abs() < reach && dz.abs() < reach
        })
        .collect();
    if !standing.is_empty() {
        if standing.contains(&(0.0, 0.0)) {
            spot.stud = top;
        }
        let unclear = recessed.is_some() && spot.stud == NO_STUD;
        return (spot, unclear);
    }
    if flat {
        spot.road = 1;
    } else if let Some(base) = recessed {
        spot.road = 1;
        spot.stud = identified(base).expect("a stud at a sixteenth");
    }
    (spot, false)
}

fn road_alone(parts: &[Part], part: usize) -> bool {
    let alone = [Brick {
        part,
        stands: Stands::Upright,
        x_axis: UPRIGHT[0],
        z_axis: [0.0, 1.0],
        at: [0.0; 3],
    }];
    let along = |cells: i64| (0..cells).map(move |at| ((at * 2 + 1 - cells) * HALF) as f64);
    along(parts[part].wide)
        .any(|x| along(parts[part].deep).any(|z| spot_at(parts, &alone, x, z).0.road == 1))
}

fn staged(parts: &[Part], bricks: &[Brick], min: (i64, i64), span: (i64, i64)) -> StagedParts {
    let mut floats = vec![min.0 as f64, min.1 as f64, span.0 as f64, span.1 as f64];
    let mut words = vec![bricks.len() as u32, parts.len() as u32];
    let row = |[a, b]: [f64; 2], axis: usize| [a, b][axis];
    for brick in bricks {
        let part = &parts[brick.part];
        words.push(brick.part as u32);
        for axis in [0, 1] {
            let across = [row(brick.x_axis, axis), row(brick.z_axis, axis)];
            let at = brick.at[axis * 2];
            floats.extend([across[0], 0.0, across[1], at]);
            if axis == 0 {
                let up = if brick.stands == Stands::Tipped {
                    -1.0
                } else {
                    1.0
                };
                floats.extend([0.0, up, 0.0, brick.at[1]]);
            }
        }
        let [low, high] = brick.corners(part);
        floats.extend([low.0, low.1, high.0, high.1, brick.top(part)]);
    }
    let mut codes = Vec::new();
    for part in parts {
        let corner = [-part.wide * HALF, -part.deep * HALF].map(|ldu| ldu as f64);
        words.extend([
            u32::from(part.codes.is_some()),
            (part.tall * LDU) as u32,
            (corner[0] * LDU) as i32 as u32,
            (corner[1] * LDU) as i32 as u32,
            part.wide as u32,
            part.deep as u32,
            part.studs.len() as u32,
        ]);
        codes.extend(part.codes.iter().flatten().map(|&code| u32::from(code)));
        for &[x, y, z] in &part.studs {
            floats.extend([1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z]);
        }
        floats.extend([corner[0], corner[1], -corner[0], -corner[1], part.tall]);
    }
    words.extend(codes);
    StagedParts::read(&floats, &words).expect("a whole model")
}

type Street = (Side, i64, i64, i64, i64, u32);

fn streets(spots: &[(i64, i64, Spot)]) -> Vec<Street> {
    let roads = || spots.iter().filter(|(_, _, spot)| spot.road == 1);
    let ground = roads().map(|(_, _, spot)| spot.top).min();
    let reaching = |(dx, dz): (i64, i64)| -> Vec<(i64, i64)> {
        roads()
            .filter(|(x, z, spot)| {
                let beyond = (x + dx * STUD, z + dz * STUD);
                let built = spots
                    .iter()
                    .any(|(x, z, spot)| (*x, *z) == beyond && spot.occupied == 1);
                Some(spot.top) == ground && !built
            })
            .map(|(x, z, _)| (*x, *z))
            .collect()
    };
    let sides = [
        (Side::MinX, (-1, 0)),
        (Side::MaxX, (1, 0)),
        (Side::MinZ, (0, -1)),
        (Side::MaxZ, (0, 1)),
    ];
    let counts = sides.map(|(_, way)| reaching(way).len());
    let ahead = |side: usize| counts[side] > counts[side ^ 1];
    let strongest = (0..4)
        .filter(|&side| ahead(side))
        .map(|side| counts[side])
        .max();
    let mut streets: Vec<Street> = (0..4)
        .filter(|&side| ahead(side) && Some(2 * counts[side]) >= strongest)
        .map(|side| {
            let (name, (dx, dz)) = sides[side];
            let cells = reaching((dx, dz));
            let out = cells.iter().map(|(x, z)| x * dx + z * dz + HALF).max();
            let along = |(x, z): &(i64, i64)| if dx == 0 { *x } else { *z };
            (
                name,
                out.expect("a walkway cell") * (dx + dz),
                cells.iter().map(along).min().expect("a walkway cell") - HALF,
                cells.iter().map(along).max().expect("a walkway cell") + HALF,
                i64::from(ground.expect("a walkway")),
                cells.len() as u32,
            )
        })
        .collect();
    streets.sort_by_key(|street| Reverse(street.5));
    streets
}

#[test]
fn reads_each_cell_of_any_pile_of_parts_and_its_street_sides_as_looking_down_on_it_does() {
    for seed in 0..MODELS {
        let mut random = Random(seed);
        let parts: Vec<Part> = (0..3).map(|_| any_part(&mut random)).collect();
        let span = (1 + random.below(6) as i64, 1 + random.below(5) as i64);
        let bricks: Vec<Brick> = (0..1 + random.below(7))
            .map(|_| any_brick(&mut random, &parts, span))
            .collect();
        let read = staged(&parts, &bricks, (0, 0), span)
            .surface()
            .expect("known parts");
        let mut road = false;
        let mut spots = Vec::new();
        for row in 0..span.1 {
            for column in 0..span.0 {
                let (x, z) = (column * STUD + HALF, row * STUD + HALF);
                let (spot, unclear) = spot_at(&parts, &bricks, x as f64, z as f64);
                road |= spot.road == 1;
                if let Some(cells) = &read.cells {
                    let at = (row * span.0 + column) as usize;
                    let read = Spot {
                        top: cells.top[at],
                        stud: if unclear { NO_STUD } else { cells.stud[at] },
                        road: cells.road[at],
                        occupied: cells.occupied[at],
                    };
                    assert_eq!(
                        read, spot,
                        "{x}, {z} of {bricks:?} from {parts:?} at {seed}"
                    );
                }
                spots.push((x, z, spot));
            }
        }
        assert_eq!(read.cells.is_some(), road, "{bricks:?} from {parts:?}");
        let askew = bricks.iter().filter(|brick| brick.stands == Stands::Askew);
        let skipped = askew.filter(|brick| road_alone(&parts, brick.part)).count();
        assert_eq!(read.skipped_parts, skipped, "{bricks:?} from {parts:?}");
        let Some(cells) = read.cells else {
            continue;
        };
        let (columns, rows) = (span.0 as usize, span.1 as usize);
        let surface = RoadSurface::new(0, 0, 0, columns, rows, cells).expect("a whole surface");
        let found: Vec<Street> = surface
            .street_sides()
            .iter()
            .map(|s| (s.side, s.line, s.from, s.to, s.top, s.cells))
            .collect();
        assert_eq!(found, streets(&spots), "{spots:?}");
    }
}
