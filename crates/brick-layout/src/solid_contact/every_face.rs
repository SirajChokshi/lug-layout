#[path = "../../tests/random/mod.rs"]
mod random;

use brick_math::trig::{cos, sin};
use brick_math::vec3::{cross, norm, sub};
use random::Random;

use super::*;

const MESHES: u64 = 400;
const ASKED: usize = 200;
const TURNS: [f64; 5] = [0.0, 0.0, 1.0, 0.3, 1e-9];
const OFFSETS: [f64; 5] = [0.0, 0.0, 1e-12, 1e-6, -4.0];

fn on_grid(random: &mut Random) -> Point {
    [0; AXES].map(|_| random.below(25) as f64 * 4.0 - 48.0)
}

fn slab(from: Point, to: Point) -> Vec<Triangle> {
    let corner = |at: usize| [0, 1, 2].map(|k| if at >> k & 1 == 1 { to[k] } else { from[k] });
    let faces = [
        [0, 1, 3, 2],
        [4, 6, 7, 5],
        [0, 4, 5, 1],
        [2, 3, 7, 6],
        [0, 2, 6, 4],
        [1, 5, 7, 3],
    ];
    let halves = faces
        .iter()
        .flat_map(|&[a, b, c, d]| [[a, b, c], [a, c, d]]);
    let made = halves.map(|corners| corners.map(corner));
    made.map(|[a, b, c]| [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])
        .collect()
}

fn mesh(random: &mut Random) -> Vec<Triangle> {
    let mut mesh = Vec::new();
    let most = random.among(&[1, 3, 12]);
    let level = random.among(&[None, Some(8.0)]);
    for _ in 0..1 + random.below(most) {
        let [x, y, z] = on_grid(random);
        let from = [x, level.unwrap_or(y), z];
        let size = [0; AXES].map(|_| random.among(&[0.0, 1e-9, 1e-3, 1.0, 8.0, 20.0, 40.0]));
        mesh.extend(slab(from, [0, 1, 2].map(|k| from[k] + size[k])));
    }
    for _ in 0..random.below(most) {
        let [a, b, c] = [0; 3].map(|_| on_grid(random));
        mesh.push([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]]);
    }
    let [lean, tilt] = [0; 2].map(|_| turned(random.among(&TURNS), [0.0; AXES]));
    let tilted = |triangle: &Triangle| {
        let mut leaning = placed(&lean, triangle);
        for corner in leaning.as_chunks_mut::<AXES>().0 {
            corner.rotate_left(1);
        }
        placed(&tilt, &leaning)
    };
    mesh.iter().map(tilted).collect()
}

fn turned(angle: f64, at: Point) -> Matrix {
    let (sine, cosine) = (sin(angle), cos(angle));
    [
        cosine, 0.0, sine, at[0], 0.0, 1.0, 0.0, at[1], -sine, 0.0, cosine, at[2],
    ]
}

fn placed(pose: &Matrix, triangle: &Triangle) -> Triangle {
    let mut placed = *triangle;
    for corner in placed.as_chunks_mut::<AXES>().0 {
        *corner = transform_point(pose, corner[0], corner[1], corner[2]);
    }
    placed
}

fn loaded(triangles: Vec<Triangle>) -> Loaded {
    let boxes: Vec<Bounds> = triangles.iter().map(triangle_bounds).collect();
    let solid = PartSolid {
        bounds: enclosing(&boxes),
        body_triangles: triangles.len(),
        triangles,
        stud_frames: Vec::new(),
        stud_primitive: Vec::new(),
    };
    Loaded::new(solid, &[], first_ray(&PROBE_RAYS))
}

fn upright(triangle: &Triangle) -> Point {
    let [a, b, c] = [0, 1, 2].map(|v| [0, 1, 2].map(|k| triangle[v * AXES + k]));
    cross(sub(b, a), sub(c, a))
}

#[test]
fn finds_the_nearest_face_along_a_line_that_trying_every_face_finds() {
    let mut hits = 0;
    for seed in 0..MESHES {
        let mut random = Random(seed);
        let part = loaded(mesh(&mut random));
        let triangles = &part.solid.triangles;
        let [x0, y0, z0, x1, y1, z1] = part.solid.bounds;
        let across = norm([x1 - x0, y1 - y0, z1 - z0]);
        for _ in 0..ASKED {
            let t = random.below(triangles.len());
            let from = centroid(&triangles[t]);
            let lean = random.among(&[0.0, 0.0, 1e-15, 1e-9, 1e-5, 3e-4]);
            let along = upright(&triangles[random.below(triangles.len())]);
            let along = along.map(|part| part + lean * random.among(&[-1.0, 0.5, 1.0]));
            let every = triangles.iter().enumerate();
            let expected = nearest_hit(every, t, f64::INFINITY, from, along);
            let found = part.nearest_along(t, from, along);
            let outside = |hit: f64| hit * norm(along) / 2.0 > across;
            let both_outside = outside(expected) && outside(found);
            hits += usize::from(expected.is_finite());
            assert!(
                found.to_bits() == expected.to_bits() || both_outside,
                "mesh {seed} face {t} along {along:?}: {found} for {expected}"
            );
        }
    }
    assert!(hits > 10_000, "the lines hit {hits} times");
}

#[test]
fn crosses_the_faces_that_comparing_every_pair_crosses() {
    let mut crossed = 0;
    for seed in 0..MESHES * 20 {
        let mut random = Random(seed);
        let a = loaded(mesh(&mut random));
        let offset = random.among(&OFFSETS);
        let at = on_grid(&mut random).map(|part| part + offset);
        let pose = turned(random.among(&TURNS), at);
        let b = mesh(&mut random);
        let moved: Vec<Triangle> = b.iter().map(|triangle| placed(&pose, triangle)).collect();
        let boxes: Vec<Bounds> = moved.iter().map(triangle_bounds).collect();
        let blocks: Vec<Bounds> = boxes.chunks(BLOCK).map(enclosing).collect();
        let kept: Vec<usize> = (0..a.solid.triangles.len())
            .step_by(1 + random.below(3))
            .collect();
        let expected = kept.iter().any(|&t| {
            let p = &a.solid.triangles[t];
            let meets = |q| triangle_bounds_meet(p, q) && triangles_cross(p, q);
            moved.iter().any(meets)
        });
        crossed += u64::from(expected);
        assert_eq!(
            faces_cross(
                &a.solid.triangles,
                &a.prepared().triangle_boxes,
                &kept,
                &moved,
                &boxes,
                &blocks,
                None
            ),
            expected,
            "seed {seed}"
        );
    }
    assert!(
        (500..MESHES * 20 - 500).contains(&crossed),
        "{crossed} cross"
    );
}

#[test]
fn finds_every_stud_of_a_plate_that_holds_many() {
    let standing = slab([-6.0, 0.0, -6.0], [6.0, 4.0, 6.0]);
    let stud = StudSolid {
        bounds: [-6.0, 0.0, -6.0, 6.0, 4.0, 6.0],
        triangles: standing.clone(),
    };
    let first = first_ray(&PROBE_RAYS);
    let primitive = Primitive {
        first_ray: standing.iter().map(|t| ray_terms(t, &first)).collect(),
        solid: stud,
    };
    let spots: Vec<Point> = (0..77)
        .map(|at| [f64::from(at % 11) * 20.0, 8.0, f64::from(at / 11) * 20.0])
        .collect();
    let plate = PartSolid {
        bounds: [-10.0, 0.0, -10.0, 210.0, 12.0, 130.0],
        triangles: slab([-10.0, 0.0, -10.0], [210.0, 8.0, 130.0]),
        body_triangles: 12,
        stud_frames: spots
            .iter()
            .map(|&at| turned(0.0, at.map(|part| -part)))
            .collect(),
        stud_primitive: vec![0; spots.len()],
    };
    let primitives = [primitive];
    let plate = Loaded::new(plate, &primitives, first);
    let shared = Shared {
        rays: &PROBE_RAYS,
        primitives: &primitives,
    };
    for [x, y, z] in spots {
        assert_eq!(
            place_in(&shared, &plate, [x + 1.0, y + 2.0, z - 3.0]),
            INSIDE
        );
        assert_eq!(
            place_in(&shared, &plate, [x + 1.0, y + 4.0, z - 3.0]),
            ON_SURFACE
        );
        assert_eq!(
            place_in(&shared, &plate, [x + 9.0, y + 2.0, z - 3.0]),
            OUTSIDE
        );
    }
}
