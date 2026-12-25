use brick_layout::solid_contact::{
    Bounds, Matrix, PartSolid, SolidTable, StudSolid, Triangle, PROBE_RAYS, TRIANGLE_FLOATS,
};

type Point = [f64; 3];

const IDENTITY: Matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const QUARTER_TURN: Matrix = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0];
const MIRROR_X: Matrix = [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const BOTTOM: [usize; 4] = [0, 1, 5, 4];
const FACES: [[usize; 4]; 6] = [
    BOTTOM,
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
];
const CUBE_LO: Point = [-10.0, -10.0, -10.0];
const CUBE_HI: Point = [10.0, 10.0, 10.0];
const STUD_LO: Point = [-6.0, 0.0, -6.0];
const STUD_HI: Point = [6.0, 4.0, 6.0];

fn eighth_turn() -> Matrix {
    let half = std::f64::consts::FRAC_1_SQRT_2;
    [
        half, 0.0, half, 0.0, 0.0, 1.0, 0.0, 0.0, -half, 0.0, half, 0.0,
    ]
}

fn frame(rows: &Matrix, at: Point) -> Matrix {
    let mut m = *rows;
    m[3] = at[0];
    m[7] = at[1];
    m[11] = at[2];
    m
}

fn shell(lo: Point, hi: Point, open_bottom: bool) -> Vec<Triangle> {
    let corner = |index: usize| -> Point {
        [
            if index & 1 == 0 { lo[0] } else { hi[0] },
            if index & 2 == 0 { lo[1] } else { hi[1] },
            if index & 4 == 0 { lo[2] } else { hi[2] },
        ]
    };
    FACES
        .iter()
        .filter(|face| !open_bottom || **face != BOTTOM)
        .flat_map(|&[a, b, c, d]| [[a, b, c], [a, c, d]])
        .map(|corners| {
            let mut triangle = [0.0; TRIANGLE_FLOATS];
            for (k, &index) in corners.iter().enumerate() {
                triangle[k * 3..k * 3 + 3].copy_from_slice(&corner(index));
            }
            triangle
        })
        .collect()
}

fn bounds(lo: Point, hi: Point) -> Bounds {
    [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]]
}

fn solid(lo: Point, hi: Point, cavity: Option<(Point, Point)>) -> PartSolid {
    let mut triangles = shell(lo, hi, false);
    if let Some((cavity_lo, cavity_hi)) = cavity {
        triangles.extend(shell(cavity_lo, cavity_hi, false));
    }
    PartSolid {
        bounds: bounds(lo, hi),
        body_triangles: triangles.len(),
        triangles,
        stud_frames: Vec::new(),
        stud_primitive: Vec::new(),
    }
}

fn cube() -> PartSolid {
    solid(CUBE_LO, CUBE_HI, None)
}

fn studded_plate() -> PartSolid {
    let mut triangles = shell([-10.0, -8.0, -10.0], [10.0, 0.0, 10.0], false);
    let body_triangles = triangles.len();
    triangles.extend(shell(STUD_LO, STUD_HI, true));
    PartSolid {
        bounds: [-10.0, -8.0, -10.0, 10.0, 4.0, 10.0],
        triangles,
        body_triangles,
        stud_frames: vec![IDENTITY],
        stud_primitive: vec![0],
    }
}

fn table_of(solids: Vec<PartSolid>) -> SolidTable {
    let stud = StudSolid {
        bounds: bounds(STUD_LO, STUD_HI),
        triangles: shell(STUD_LO, STUD_HI, true),
    };
    let mut table = SolidTable::new(PROBE_RAYS, vec![stud]);
    for (part, solid) in solids.into_iter().enumerate() {
        table.load(part, solid);
    }
    table
}

fn cross(table: &mut SolidTable, a: usize, at: &Matrix, b: usize, bt: &Matrix) -> bool {
    let there = table.cross(a, at, b, bt).expect("both parts are loaded");
    let back = table.cross(b, bt, a, at).expect("both parts are loaded");
    assert_eq!(there, back, "the verdict depends on which solid is first");
    there
}

#[test]
fn cubes_cross_only_where_their_insides_meet_along_every_axis_and_in_every_frame() {
    let offsets = [
        (-30.0, false),
        (-20.0, false),
        (-19.5, true),
        (0.0, true),
        (7.0, true),
        (20.0, false),
    ];
    let home: Point = [40.0, -16.0, 8.0];
    let mut table = table_of(vec![cube(), cube()]);
    for (offset, crosses) in offsets {
        for rows in [IDENTITY, QUARTER_TURN, MIRROR_X] {
            for axis in 0..3 {
                let mut shifted = home;
                shifted[axis] += offset;
                let found = cross(
                    &mut table,
                    0,
                    &frame(&rows, home),
                    1,
                    &frame(&rows, shifted),
                );
                assert_eq!(found, crosses, "offset {offset} on axis {axis} in {rows:?}");
            }
        }
    }
}

#[test]
fn cubes_meeting_only_at_an_edge_or_a_corner_are_clear() {
    let mut table = table_of(vec![cube(), cube()]);
    let at = frame(&IDENTITY, [0.0, 0.0, 0.0]);
    assert!(!cross(
        &mut table,
        0,
        &at,
        1,
        &frame(&IDENTITY, [20.0, 20.0, 0.0])
    ));
    assert!(!cross(
        &mut table,
        0,
        &at,
        1,
        &frame(&IDENTITY, [20.0, 20.0, 20.0])
    ));
}

#[test]
fn a_solid_held_wholly_inside_another_at_an_eighth_turn_crosses_it() {
    let small = solid([-2.0, -2.0, -2.0], [2.0, 2.0, 2.0], None);
    let mut table = table_of(vec![cube(), small]);
    assert!(cross(
        &mut table,
        0,
        &frame(&IDENTITY, [0.0, 0.0, 0.0]),
        1,
        &frame(&eighth_turn(), [3.0, -1.0, 2.0]),
    ));
}

#[test]
fn a_slab_laid_flush_beside_another_of_its_height_crosses_it_only_where_they_overlap() {
    let slab = || solid([-20.0, 0.0, -10.0], [20.0, 8.0, 10.0], None);
    let mut table = table_of(vec![slab(), slab()]);
    let at = frame(&IDENTITY, [0.0, 0.0, 0.0]);
    assert!(cross(
        &mut table,
        0,
        &at,
        1,
        &frame(&IDENTITY, [30.0, 0.0, 0.0])
    ));
    assert!(!cross(
        &mut table,
        0,
        &at,
        1,
        &frame(&IDENTITY, [40.0, 0.0, 0.0])
    ));
}

#[test]
fn a_solid_inside_anothers_hollow_is_clear_until_it_reaches_into_the_wall() {
    let hollow = solid(
        [-20.0, -20.0, -20.0],
        [20.0, 20.0, 20.0],
        Some(([-16.0, -16.0, -16.0], [16.0, 16.0, 16.0])),
    );
    let small = solid([-4.0, -4.0, -4.0], [4.0, 4.0, 4.0], None);
    let mut table = table_of(vec![hollow, small]);
    let at = frame(&IDENTITY, [0.0, 0.0, 0.0]);
    let verdicts =
        [5.0, 12.0, 13.0].map(|x| cross(&mut table, 0, &at, 1, &frame(&IDENTITY, [x, 0.0, 0.0])));
    assert_eq!(verdicts, [false, false, true]);
}

fn turned_inside_out(mut triangles: Vec<Triangle>) -> Vec<Triangle> {
    for triangle in &mut triangles {
        let [ax, ay, az, bx, by, bz, cx, cy, cz] = *triangle;
        *triangle = [ax, ay, az, cx, cy, cz, bx, by, bz];
    }
    triangles
}

fn cup_with_no_rim() -> PartSolid {
    let mut triangles = shell([-20.0, 20.0, -20.0], [20.0, -20.0, 20.0], true);
    triangles.extend(turned_inside_out(shell(
        [-16.0, 20.0, -16.0],
        [16.0, -16.0, 16.0],
        true,
    )));
    PartSolid {
        bounds: bounds([-20.0, -20.0, -20.0], [20.0, 20.0, 20.0]),
        body_triangles: triangles.len(),
        triangles,
        stud_frames: Vec::new(),
        stud_primitive: Vec::new(),
    }
}

#[test]
fn a_solid_in_the_hollow_of_a_part_whose_surface_has_gaps_is_clear_though_a_probe_ray_leaves_through_a_gap(
) {
    const MID_RIM: Point = [18.0, 20.0, 0.0];
    let along_the_ray = |far: f64| {
        let mut at = MID_RIM;
        for (axis, value) in at.iter_mut().enumerate() {
            *value -= far * PROBE_RAYS[axis];
        }
        at
    };
    let tiny = solid([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], None);
    let mut table = table_of(vec![cup_with_no_rim(), tiny]);
    let at = frame(&IDENTITY, [0.0, 0.0, 0.0]);
    let verdicts = [along_the_ray(10.0), [18.0, 0.0, 0.0]]
        .map(|place| cross(&mut table, 0, &at, 1, &frame(&IDENTITY, place)));
    assert_eq!(verdicts, [false, true]);
}

#[test]
fn what_sits_in_a_stud_or_in_the_plate_under_it_crosses_and_what_rests_on_its_top_or_beside_it_is_clear(
) {
    let tiny = solid([-1.0, -1.0, -1.0], [1.0, 1.0, 1.0], None);
    let mut table = table_of(vec![studded_plate(), tiny]);
    let at = frame(&IDENTITY, [0.0, 0.0, 0.0]);
    let verdicts = [
        [0.0, 2.0, 0.0],
        [0.0, 5.0, 0.0],
        [8.0, 1.0, 8.0],
        [0.0, -4.0, 0.0],
    ]
    .map(|place| cross(&mut table, 0, &at, 1, &frame(&IDENTITY, place)));
    assert_eq!(verdicts, [true, false, false, true]);
}
