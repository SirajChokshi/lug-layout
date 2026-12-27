use brick_geom::outline::{outline, PlanPoint};
use brick_math::trig::{cos, sin};

fn quad([x0, z0]: PlanPoint, [x1, z1]: PlanPoint) -> Vec<PlanPoint> {
    vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
}

fn from_its_lowest_corner(mut ring: Vec<PlanPoint>) -> Vec<PlanPoint> {
    let lowest = (0..ring.len())
        .min_by_key(|&at| ring[at])
        .expect("a ring has corners");
    ring.rotate_left(lowest);
    ring
}

fn rings(polygons: &[Vec<PlanPoint>]) -> Vec<Vec<PlanPoint>> {
    let mut rings: Vec<Vec<PlanPoint>> = outline(polygons)
        .expect("the corners are in range")
        .into_iter()
        .map(from_its_lowest_corner)
        .collect();
    rings.sort();
    rings
}

#[test]
fn a_slanted_strip_keeps_its_own_four_corners_however_its_faces_are_cut_and_repeated() {
    let strip = vec![[0, 0], [30, 40], [22, 46], [-8, 6]];
    let cut = [
        vec![[0, 0], [15, 20], [7, 26], [-8, 6]],
        vec![[7, 26], [22, 46], [30, 40], [15, 20]],
        vec![[0, 0], [30, 40], [-8, 6]],
    ];
    let outlined = vec![vec![[-8, 6], [0, 0], [30, 40], [22, 46]]];
    assert_eq!(rings(&[strip]), outlined);
    assert_eq!(rings(&cut), outlined);
}

#[test]
fn faces_that_cross_are_outlined_through_their_crossings_to_the_nearest_unit() {
    let crossing = [vec![[0, 0], [8, 0], [8, 8]], vec![[2, 5], [2, -5], [9, -5]]];
    assert_eq!(
        rings(&crossing),
        [vec![
            [0, 0],
            [2, 0],
            [2, -5],
            [9, -5],
            [6, 0],
            [8, 0],
            [8, 8],
            [3, 3],
            [2, 5],
            [2, 2],
        ]]
    );
}

#[test]
fn a_hole_is_a_ring_of_its_own_that_runs_the_other_way() {
    let frame = [
        quad([0, 0], [30, 10]),
        quad([0, 20], [30, 30]),
        quad([0, 5], [10, 25]),
        quad([20, 5], [30, 25]),
    ];
    assert_eq!(
        rings(&frame),
        [
            vec![[0, 0], [30, 0], [30, 30], [0, 30]],
            vec![[10, 10], [10, 20], [20, 20], [20, 10]],
        ]
    );
}

#[test]
fn faces_that_touch_at_one_corner_are_outlined_apart() {
    let touching = [quad([0, 0], [10, 10]), quad([10, 10], [20, 20])];
    assert_eq!(
        rings(&touching),
        [
            vec![[0, 0], [10, 0], [10, 10], [0, 10]],
            vec![[10, 10], [20, 10], [20, 20], [10, 20]],
        ]
    );
}

#[test]
fn a_face_far_from_the_origin_is_outlined_exactly_and_one_out_of_range_is_refused() {
    let far = 1 << 40;
    let corner = far - 1_000_003;
    let crossing = [
        vec![[-far, -far], [far, corner], [-far, far]],
        vec![[-far, far], [-corner, -far], [corner, -far]],
    ];
    assert_eq!(
        rings(&crossing),
        [vec![
            [-far, -far],
            [-corner, -corner - 1],
            [-corner, -far],
            [corner, -far],
            [0, -500_002],
            [far, corner],
            [-far, far],
        ]]
    );
    assert_eq!(outline(&[quad([0, 0], [far + 1, 1])]), None);
}

fn curved_slab(across: i64, along: i64) -> Vec<Vec<PlanPoint>> {
    let point = |i: i64, j: i64| {
        let turn = i as f64 / across as f64 * std::f64::consts::FRAC_PI_2;
        let radius = 7.6e8 + 8e7 * j as f64 / along as f64;
        [radius * sin(turn), radius * cos(turn)].map(|value| value.round() as i64)
    };
    (0..across)
        .flat_map(|i| (0..along).map(move |j| (i, j)))
        .flat_map(|(i, j)| {
            let [a, b] = [point(i, j), point(i + 1, j)];
            let [c, d] = [point(i + 1, j + 1), point(i, j + 1)];
            [vec![a, b, c], vec![a, c, d]]
        })
        .collect()
}

#[test]
fn a_part_of_many_small_faces_keeps_only_the_corners_on_its_rim() {
    let (across, along) = (200, 60);
    let outlined = rings(&curved_slab(across, along));
    assert_eq!(
        outlined.iter().map(Vec::len).collect::<Vec<_>>(),
        [2 * (across as usize + 1)]
    );
}

fn crossed_strips(count: i64) -> Vec<Vec<PlanPoint>> {
    let length = 30 * count;
    (0..count)
        .map(|k| 30 * k)
        .flat_map(|at| {
            [
                quad([at, -10], [at + 10, length]),
                quad([-10, at], [length, at + 10]),
            ]
        })
        .collect()
}

#[test]
fn faces_that_cross_each_other_too_often_to_work_through_are_refused() {
    let woven = outline(&crossed_strips(20)).expect("few enough crossings");
    assert_eq!(woven.len(), 1 + 19 * 19);
    assert_eq!(outline(&crossed_strips(800)), None);
}
