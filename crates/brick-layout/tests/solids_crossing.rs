mod random;

use std::collections::BTreeMap;

use brick_layout::solid_contact::{
    Matrix, PartSolid, SolidTable, StudSolid, Triangle, PROBE_RAYS, TRIANGLE_FLOATS,
};
use random::Random;

type Point = [i64; 3];
type Block = [i64; 6];
type Rows = [[i64; 3]; 3];

const SCENES: u64 = 1_300;
const UP: usize = 1;
const STUD: Block = [-6, 0, -6, 6, 4, 6];
const TUBE: Block = [-4, 0, -4, 4, 6, 4];
const NOISE: f64 = 1e-13;
const TURNS: [Rows; 4] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
    [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
];
const TIPS: [Rows; 3] = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    [[1, 0, 0], [0, -1, 0], [0, 0, -1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
];

#[derive(Clone, Debug)]
struct Shape {
    ticks: [Vec<i64>; 3],
    filled: Vec<bool>,
    studs: Vec<(Point, usize)>,
    wedges: Vec<([usize; 3], usize, [bool; 2])>,
}

#[derive(Clone, Debug)]
struct Piece {
    corners: Vec<Point>,
    edges: Vec<Point>,
    faces: Vec<Point>,
}

#[derive(Clone, Copy, Debug)]
struct Pose {
    rows: Rows,
    over: i64,
    at: Point,
}

fn times(a: Rows, b: Rows) -> Rows {
    [0, 1, 2].map(|r| [0, 1, 2].map(|c| (0..3).map(|k| a[r][k] * b[k][c]).sum()))
}

impl Shape {
    fn rod(random: &mut Random) -> Self {
        Self {
            ticks: [0; 3].map(|_| vec![0, random.among(&[1, 1, 2, 4, 20])]),
            filled: vec![true],
            studs: Vec::new(),
            wedges: Vec::new(),
        }
    }

    fn any(random: &mut Random) -> Self {
        let most = random.among(&[2, 5, 5, 9]);
        let ticks = [0, 1, 2].map(|axis| {
            let steps: &[i64] = if axis == UP {
                &[1, 4, 8, 8, 16]
            } else {
                &[2, 4, 6, 10, 20, 20]
            };
            let mut at = -random.among(&[0, 10, 20]);
            let mut ticks = vec![at];
            for _ in 0..1 + random.below(most) {
                at += random.among(steps);
                ticks.push(at);
            }
            ticks
        });
        let mut shape = Self {
            filled: vec![false; ticks.iter().map(|t| t.len() - 1).product()],
            studs: Vec::new(),
            wedges: Vec::new(),
            ticks,
        };
        for _ in 0..1 + random.below(3) {
            shape.fill(random, true);
        }
        for _ in 0..random.below(4) {
            shape.fill(random, false);
        }
        if shape.filled.iter().all(|filled| !filled) {
            shape.filled[0] = true;
        }
        for _ in 0..random.below(5) {
            let cell = shape.sizes().map(|size| random.below(size));
            if !shape.filled[shape.slot(cell)] {
                let slot = shape.slot(cell);
                shape.filled[slot] = true;
                let flips = [0; 2].map(|_| random.below(2) == 0);
                shape.wedges.push((cell, random.below(3), flips));
            }
        }
        for &(cell, ..) in &shape.wedges {
            let slot = shape.slot(cell);
            shape.filled[slot] = false;
        }
        if random.below(2) == 0 {
            shape.stand_studs(random);
        }
        shape
    }

    fn sizes(&self) -> [usize; 3] {
        [0, 1, 2].map(|k| self.ticks[k].len() - 1)
    }

    fn slot(&self, cell: [usize; 3]) -> usize {
        let [wide, tall, _] = self.sizes();
        cell[0] + wide * (cell[1] + tall * cell[2])
    }

    fn holds(&self, cell: [i64; 3]) -> bool {
        let sizes = self.sizes();
        (0..3).all(|k| (0..sizes[k] as i64).contains(&cell[k]))
            && self.filled[self.slot(cell.map(|c| c as usize))]
    }

    fn cells(&self) -> impl Iterator<Item = [usize; 3]> {
        let [wide, tall, deep] = self.sizes();
        (0..deep).flat_map(move |z| (0..tall).flat_map(move |y| (0..wide).map(move |x| [x, y, z])))
    }

    fn fill(&mut self, random: &mut Random, with: bool) {
        let spans = self.sizes().map(|size| {
            let (a, b) = (random.below(size), random.below(size));
            a.min(b)..=a.max(b)
        });
        for cell in self.cells().collect::<Vec<_>>() {
            if (0..3).all(|k| spans[k].contains(&cell[k])) {
                let slot = self.slot(cell);
                self.filled[slot] = with;
            }
        }
    }

    fn stand_studs(&mut self, random: &mut Random) {
        let top = *self.ticks[UP].last().unwrap();
        self.ticks[UP].push(top + 4);
        let sizes = self.sizes();
        let mut filled = vec![true; sizes.iter().product()];
        for cell in self.cells() {
            if cell[UP] + 1 < sizes[UP] {
                let below = cell[0] + sizes[0] * (cell[1] + (sizes[1] - 1) * cell[2]);
                filled[self.slot(cell)] = self.filled[below];
            }
        }
        self.filled = filled;
        let ends = [0, 2].map(|k| (self.ticks[k][0], *self.ticks[k].last().unwrap()));
        for _ in 0..1 + random.below(3) {
            let kind = random.below(2);
            let reach = [STUD, TUBE][kind][3];
            if ends.iter().any(|(lo, hi)| hi - lo < 2 * reach) {
                continue;
            }
            let [x, z] = ends.map(|(lo, hi)| {
                lo + reach + random.below((hi - lo - 2 * reach) as usize + 1) as i64
            });
            self.studs.push(([x, top + 4, z], kind));
        }
    }

    fn block(&self, cell: [usize; 3]) -> Block {
        let [lo, hi] = [0, 1].map(|end| [0, 1, 2].map(|k| self.ticks[k][cell[k] + end]));
        [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]
    }

    fn wedged(&self) -> impl Iterator<Item = Piece> + '_ {
        self.wedges
            .iter()
            .map(|&(cell, along, flips)| Piece::wedge(self.block(cell), along, flips))
    }

    fn pieces(&self) -> Vec<Piece> {
        let body = self
            .cells()
            .filter(|&cell| self.filled[self.slot(cell)])
            .map(|cell| self.block(cell));
        let studs = self.studs.iter().map(|&(at, kind)| {
            let stud = [STUD, TUBE][kind];
            [0, 1, 2, 3, 4, 5].map(|k| stud[k] + at[k % 3])
        });
        let blocks = body.chain(studs).map(Piece::block);
        blocks.chain(self.wedged()).collect()
    }

    fn solid(&self, random: &mut Random) -> PartSolid {
        let mut triangles = Vec::new();
        let sizes = self.sizes();
        let widened = random.below(3) > 0;
        for (axis, way) in [0, 1, 2]
            .into_iter()
            .flat_map(|axis| [(axis, 0), (axis, 1)])
        {
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            let bare = |cell: [usize; 3]| {
                let mut beside = cell.map(|c| c as i64);
                beside[axis] += [-1, 1][way];
                self.holds(cell.map(|c| c as i64)) && !self.holds(beside)
            };
            for layer in 0..sizes[axis] {
                for row in 0..sizes[v] {
                    let cell_at = |k: usize| {
                        let mut cell = [0; 3];
                        (cell[axis], cell[u], cell[v]) = (layer, k, row);
                        cell
                    };
                    let mut from = 0;
                    while from < sizes[u] {
                        if !bare(cell_at(from)) {
                            from += 1;
                            continue;
                        }
                        let mut to = from + 1;
                        while widened && to < sizes[u] && bare(cell_at(to)) {
                            to += 1;
                        }
                        let corner = |along: usize, across: usize| {
                            let mut at = [0.0; 3];
                            at[axis] = self.ticks[axis][layer + way] as f64;
                            at[u] = self.ticks[u][along] as f64;
                            at[v] = self.ticks[v][row + across] as f64;
                            at
                        };
                        let mut ring = [
                            corner(from, 0),
                            corner(to, 0),
                            corner(to, 1),
                            corner(from, 1),
                        ];
                        if way == 0 {
                            ring.reverse();
                        }
                        ring.rotate_left(random.below(4));
                        triangles.extend(halves(ring));
                        from = to;
                    }
                }
            }
        }
        triangles.extend(self.wedged().flat_map(|wedge| wedge.wedge_faces()));
        let body_triangles = triangles.len();
        let mut frames = Vec::new();
        for &(at, kind) in &self.studs {
            let [x, y, z] = at.map(|k| k as f64);
            frames.push([1.0, 0.0, 0.0, -x, 0.0, 1.0, 0.0, -y, 0.0, 0.0, 1.0, -z]);
            triangles.extend(cap([STUD, TUBE][kind], at));
        }
        let mut bounds = [f64::INFINITY; 6];
        bounds[3..].fill(f64::NEG_INFINITY);
        for corner in self.pieces().iter().flat_map(|piece| &piece.corners) {
            for k in 0..3 {
                bounds[k] = bounds[k].min(corner[k] as f64);
                bounds[k + 3] = bounds[k + 3].max(corner[k] as f64);
            }
        }
        PartSolid {
            bounds,
            triangles,
            body_triangles,
            stud_frames: frames,
            stud_primitive: self.studs.iter().map(|&(_, kind)| kind as u32).collect(),
        }
    }
}

fn corners_of(triangle: &Triangle) -> [Point; 3] {
    [0, 1, 2].map(|v| [0, 1, 2].map(|k| triangle[3 * v + k] as i64))
}

fn torn(solid: &PartSolid, random: &mut Random) -> PartSolid {
    let (body, studs) = solid.triangles.split_at(solid.body_triangles);
    let [a, b, c] = corners_of(&body[random.below(body.len())]);
    let [ab, ac] = [b, c].map(|p| [0, 1, 2].map(|k| p[k] - a[k]));
    let line = across(ab, ac);
    let left = body.iter().filter(|other| {
        let off = |p: Point| dot(line, p) != dot(line, a);
        corners_of(other).into_iter().any(off)
    });
    let mut triangles: Vec<Triangle> = left.copied().collect();
    let body_triangles = triangles.len();
    triangles.extend_from_slice(studs);
    PartSolid {
        bounds: solid.bounds,
        triangles,
        body_triangles,
        stud_frames: solid.stud_frames.clone(),
        stud_primitive: solid.stud_primitive.clone(),
    }
}

fn halves([a, b, c, d]: [[f64; 3]; 4]) -> [Triangle; 2] {
    [[a, b, c], [a, c, d]].map(|corners| {
        let mut triangle = [0.0; TRIANGLE_FLOATS];
        for (at, corner) in corners.iter().enumerate() {
            triangle[3 * at..3 * at + 3].copy_from_slice(corner);
        }
        triangle
    })
}

fn cap(block: Block, at: Point) -> Vec<Triangle> {
    let corner = |x: usize, y: usize, z: usize| {
        [
            block[3 * x] + at[0],
            block[1 + 3 * y] + at[1],
            block[2 + 3 * z] + at[2],
        ]
        .map(|k| k as f64)
    };
    [
        [
            corner(0, 1, 0),
            corner(0, 1, 1),
            corner(1, 1, 1),
            corner(1, 1, 0),
        ],
        [
            corner(0, 0, 0),
            corner(0, 0, 1),
            corner(0, 1, 1),
            corner(0, 1, 0),
        ],
        [
            corner(1, 0, 0),
            corner(1, 1, 0),
            corner(1, 1, 1),
            corner(1, 0, 1),
        ],
        [
            corner(0, 0, 0),
            corner(0, 1, 0),
            corner(1, 1, 0),
            corner(1, 0, 0),
        ],
        [
            corner(0, 0, 1),
            corner(1, 0, 1),
            corner(1, 1, 1),
            corner(0, 1, 1),
        ],
    ]
    .into_iter()
    .flat_map(halves)
    .collect()
}

impl Pose {
    fn any(random: &mut Random, leans: bool) -> Self {
        let mut rows = random.among(&TURNS);
        let mut over = 1;
        if random.below(3) == 0 {
            rows = times(random.among(&TIPS), rows);
        }
        if leans {
            let (lean, by) = random.among(&[
                ([[4, 0, 3], [0, 5, 0], [-3, 0, 4]], 5),
                ([[24, 0, -7], [0, 25, 0], [7, 0, 24]], 25),
                ([[25, 0, 0], [0, 24, -7], [0, 7, 24]], 25),
                ([[2, -1, 2], [2, 2, -1], [-1, 2, 2]], 3),
            ]);
            rows = times(lean, rows);
            over = by;
        }
        let at = [20, 8, 20].map(|step| {
            let fine = random.among(&[step, step, 1]);
            fine * (random.below(3) as i64 - 1)
        });
        Self { rows, over, at }
    }

    fn reached(self, shape: &Shape, random: &mut Random) -> Point {
        let within = [0, 1, 2].map(|k| {
            let (lo, hi) = (shape.ticks[k][0], *shape.ticks[k].last().unwrap());
            lo + random.below((hi - lo + 5) as usize) as i64
        });
        [0, 1, 2].map(|r| {
            let along: i64 = (0..3).map(|c| self.rows[r][c] * within[c]).sum();
            self.at[r] + along.div_euclid(self.over)
        })
    }

    fn moved(self, by: Point) -> Self {
        Self {
            at: [0, 1, 2].map(|k| self.at[k] + by[k]),
            ..self
        }
    }

    fn matrix(self) -> Matrix {
        let mut m = [0.0; 12];
        for r in 0..3 {
            for c in 0..3 {
                m[4 * r + c] = self.rows[r][c] as f64 / self.over as f64;
            }
            m[4 * r + 3] = self.at[r] as f64;
        }
        m
    }

    fn turned(self, way: Point) -> Point {
        [0, 1, 2].map(|r| (0..3).map(|c| self.rows[r][c] * way[c]).sum())
    }

    fn piece(self, piece: &Piece, scale: i64) -> Piece {
        let by = scale / self.over;
        let corner = |&at: &Point| {
            let turned = self.turned(at);
            [0, 1, 2].map(|k| scale * self.at[k] + by * turned[k])
        };
        let turned = |ways: &[Point]| ways.iter().map(|&way| self.turned(way)).collect();
        Piece {
            corners: piece.corners.iter().map(corner).collect(),
            edges: turned(&piece.edges),
            faces: turned(&piece.faces),
        }
    }
}

fn dot(a: Point, b: Point) -> i128 {
    (0..3).map(|k| i128::from(a[k]) * i128::from(b[k])).sum()
}

fn across(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

impl Piece {
    fn wedge(block: Block, along: usize, flips: [bool; 2]) -> Self {
        let (u, v) = ((along + 1) % 3, (along + 2) % 3);
        let [near_u, near_v] = flips.map(usize::from);
        let ring = [(near_u, near_v), (1 - near_u, near_v), (near_u, 1 - near_v)];
        let corners: Vec<Point> = [0, 1]
            .into_iter()
            .flat_map(|end| ring.map(|(at_u, at_v)| (end, at_u, at_v)))
            .map(|(end, at_u, at_v)| {
                let mut at = [0; 3];
                for (k, far) in [(along, end), (u, at_u), (v, at_v)] {
                    at[k] = block[k + 3 * far];
                }
                at
            })
            .collect();
        let slope = [0, 1, 2].map(|k| corners[2][k] - corners[1][k]);
        let mut edges = TURNS[0].to_vec();
        let mut faces = edges.clone();
        faces.push(across(edges[along], slope));
        edges.push(slope);
        Self {
            corners,
            edges,
            faces,
        }
    }

    fn block(block: Block) -> Self {
        let corner = |at: usize| [0, 1, 2].map(|k| block[k + 3 * (at >> k & 1)]);
        Self {
            corners: (0..8).map(corner).collect(),
            edges: TURNS[0].to_vec(),
            faces: TURNS[0].to_vec(),
        }
    }

    fn wedge_faces(&self) -> Vec<Triangle> {
        let at = |k: usize| self.corners[k].map(|k| k as f64);
        let mut faces = vec![
            [at(0), at(2), at(1)].as_flattened().try_into().unwrap(),
            [at(3), at(4), at(5)].as_flattened().try_into().unwrap(),
        ];
        for (one, next) in [(0, 1), (1, 2), (2, 0)] {
            faces.extend(halves([at(one), at(next), at(next + 3), at(one + 3)]));
        }
        faces.into_iter().map(|face| self.outward(face)).collect()
    }

    fn outward(&self, face: Triangle) -> Triangle {
        let [ax, ay, az, bx, by, bz, cx, cy, cz] = face;
        let [a, b, c] = corners_of(&face);
        let [ab, ac] = [b, c].map(|p| [0, 1, 2].map(|k| p[k] - a[k]));
        let line = across(ab, ac);
        if self.corners.iter().any(|&p| dot(line, p) > dot(line, a)) {
            [ax, ay, az, cx, cy, cz, bx, by, bz]
        } else {
            face
        }
    }

    fn span(&self, line: Point) -> (i128, i128) {
        self.corners
            .iter()
            .map(|&corner| dot(line, corner))
            .fold((i128::MAX, i128::MIN), |(lo, hi), at| {
                (lo.min(at), hi.max(at))
            })
    }

    fn slack(&self, other: &Self, line: Point) -> f64 {
        let ((lo, hi), (from, to)) = (self.span(line), other.span(line));
        (hi - from).min(to - lo) as f64 / (dot(line, line) as f64).sqrt()
    }

    fn depth(&self, other: &Self) -> f64 {
        let slack = |line: Point| self.slack(other, line);
        let boxed = TURNS[0]
            .into_iter()
            .map(slack)
            .fold(f64::INFINITY, f64::min);
        if boxed <= 0.0 {
            return boxed;
        }
        let edges = self
            .edges
            .iter()
            .flat_map(|&one| other.edges.iter().map(move |&next| across(one, next)));
        let faces = self.faces.iter().chain(&other.faces).copied();
        faces
            .chain(edges)
            .filter(|line| *line != [0; 3])
            .map(slack)
            .fold(boxed, f64::min)
    }
}

fn deepest(a: &[Piece], at: Pose, b: &[Piece], bt: Pose) -> f64 {
    let scale = at.over * bt.over;
    let posed = |pieces: &[Piece], pose: Pose| -> Vec<Piece> {
        pieces
            .iter()
            .map(|piece| pose.piece(piece, scale))
            .collect()
    };
    let (ones, others) = (posed(a, at), posed(b, bt));
    ones.iter()
        .flat_map(|one| others.iter().map(move |other| one.depth(other)))
        .fold(f64::NEG_INFINITY, f64::max)
        / scale as f64
}

fn corners(triangle: &Triangle) -> [[f64; 3]; 2] {
    let along = |k: usize| [triangle[k], triangle[k + 3], triangle[k + 6]];
    [
        [0, 1, 2].map(|k| along(k).into_iter().fold(f64::INFINITY, f64::min)),
        [0, 1, 2].map(|k| along(k).into_iter().fold(f64::NEG_INFINITY, f64::max)),
    ]
}

fn boxes_apart(a: &[Triangle], at: Pose, b: &[Triangle], bt: Pose, reach: f64) -> f64 {
    let back = |p: [f64; 3]| {
        let out = [0, 1, 2].map(|r| {
            (0..3).map(|c| bt.rows[r][c] as f64 * p[c]).sum::<f64>() / bt.over as f64
                + (bt.at[r] - at.at[r]) as f64
        });
        [0, 1, 2]
            .map(|c| (0..3).map(|r| at.rows[r][c] as f64 * out[r]).sum::<f64>() / at.over as f64)
    };
    let posed: Vec<[[f64; 3]; 2]> = b
        .iter()
        .map(|triangle| {
            let ends = corners(triangle);
            let mut hull = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
            for corner in 0..8 {
                let at = back([0, 1, 2].map(|k| ends[corner >> k & 1][k]));
                for k in 0..3 {
                    hull[0][k] = hull[0][k].min(at[k]);
                    hull[1][k] = hull[1][k].max(at[k]);
                }
            }
            hull
        })
        .collect();
    let mut nearest = reach;
    for own in a.iter().map(corners) {
        for other in &posed {
            let apart = (0..3)
                .map(|k| {
                    (other[0][k] - own[1][k])
                        .max(own[0][k] - other[1][k])
                        .max(0.0)
                })
                .map(|gap| gap * gap)
                .sum::<f64>()
                .sqrt();
            nearest = nearest.min(apart);
        }
    }
    nearest
}

fn primitives() -> Vec<StudSolid> {
    [STUD, TUBE]
        .map(|block| StudSolid {
            bounds: block.map(|k| k as f64),
            triangles: cap(block, [0; 3]),
        })
        .into()
}

#[test]
fn two_solids_cross_where_any_block_of_one_reaches_into_any_block_of_the_other() {
    let mut table = SolidTable::new(PROBE_RAYS, primitives());
    let mut seen = BTreeMap::new();
    let mut count = |what, times: bool| *seen.entry(what).or_insert(0) += usize::from(times);
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let mut shapes: Vec<Shape> = (0..3).map(|_| Shape::any(&mut random)).collect();
        shapes.push(Shape::rod(&mut random));
        let pieces: Vec<_> = shapes.iter().map(Shape::pieces).collect();
        let mut meshes = Vec::new();
        for (part, shape) in shapes.iter().enumerate() {
            let solid = shape.solid(&mut random);
            meshes.push(solid.triangles.clone());
            table.load(part + shapes.len(), torn(&solid, &mut random));
            table.load(part, solid);
        }
        for _ in 0..40 {
            let [a, b] = [0; 2].map(|_| random.below(shapes.len()));
            let leans = random.below(3) == 0;
            let both = leans && random.below(4) == 0;
            let at = Pose::any(&mut random, both);
            let mut bt = Pose::any(&mut random, leans);
            if b == shapes.len() - 1 {
                bt.at = at.reached(&shapes[a], &mut random);
            }
            let deep = deepest(&pieces[a], at, &pieces[b], bt);
            let leaning = (at.over, bt.over) != (1, 1);
            let sloped = [a, b].iter().all(|&k| !shapes[k].wedges.is_empty());
            count("leaning", leaning);
            count("touching aslant", deep == 0.0 && (leaning || sloped));
            count("crossing", deep > 0.0);
            count("within", deep > 0.0 && b == shapes.len() - 1);
            let torn = random.below(4) == 0;
            let c = if torn { a + shapes.len() } else { a };
            if torn && deep >= 0.0 {
                continue;
            }
            count("torn", torn);
            for (by, noise) in [([0; 3], 0.0), ([60, -16, 1000], NOISE)] {
                let [m, n] = [at, bt].map(|pose| {
                    let exact = pose.moved(by).matrix();
                    exact.map(|v| v + noise * (random.below(3) as f64 - 1.0))
                });
                let told = format!(
                    "scene {seed}: {:?} {at:?} and {:?} {bt:?}",
                    shapes[a], shapes[b]
                );
                assert_eq!(
                    table.cross(c, &m, b, &n),
                    Some(deep > 0.0),
                    "{deep} {torn} {told}"
                );
                assert_eq!(
                    table.cross(b, &n, c, &m),
                    Some(deep > 0.0),
                    "{deep} {torn} back {told}"
                );
            }
        }
        for _ in 0..4 {
            let [a, b] = [0; 2].map(|_| random.below(shapes.len()));
            let leans = random.below(3) == 0;
            let at = Pose::any(&mut random, leans);
            let far = [0; 3].map(|_| random.among(&[0, 0, 30, -60]));
            let bt = Pose::any(&mut random, leans).moved(far);
            let reach = random.among(&[5.0, 40.0, 1000.0]);
            let slow = boxes_apart(&meshes[a], at, &meshes[b], bt, reach);
            let fast = table.gap(a, &at.matrix(), b, &bt.matrix(), reach);
            count("apart", slow > 0.0 && slow < reach);
            assert!(
                (slow - fast).abs() < 1e-6,
                "scene {seed}: {fast} for {slow}"
            );
        }
    }
    assert!(seen.values().all(|&times| times > 200), "{seen:?}");
}
