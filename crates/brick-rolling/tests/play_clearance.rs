use brick_layout::solid_contact::{Bounds, Matrix, PartSolid, SolidTable, Triangle, PROBE_RAYS};
use brick_rolling::gear::VEHICLE_POSE_FLOATS;
use brick_rolling::play_clearance::{Obstacles, PlayClearance};

const STILL: Matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const CORNERS: [[usize; 3]; 12] = [
    [0, 2, 1],
    [1, 2, 3],
    [4, 5, 6],
    [5, 7, 6],
    [0, 1, 4],
    [1, 5, 4],
    [2, 6, 3],
    [3, 6, 7],
    [0, 4, 2],
    [2, 4, 6],
    [1, 3, 5],
    [3, 7, 5],
];
const CAR: Bounds = [-60.0, 20.0, -30.0, 60.0, 90.0, 30.0];
const ARCHWAY: [Bounds; 3] = [
    [200.0, 0.0, -60.0, 240.0, 100.0, -36.0],
    [200.0, 0.0, 36.0, 240.0, 100.0, 60.0],
    [200.0, 100.0, -60.0, 240.0, 120.0, 60.0],
];
const CLEAR: i32 = -1;
const TRAVEL_LDU: f64 = 520.0;
const NARROWEST_LDU: f64 = 1.0;

fn cuboid(bounds: &Bounds) -> impl Iterator<Item = Triangle> + '_ {
    CORNERS.iter().map(|corners| {
        let mut triangle = [0.0; 9];
        for (v, corner) in corners.iter().enumerate() {
            for axis in 0..3 {
                triangle[v * 3 + axis] = bounds[axis + 3 * (corner >> axis & 1)];
            }
        }
        triangle
    })
}

fn part(boxes: &[Bounds]) -> (PartSolid, Bounds) {
    let triangles: Vec<Triangle> = boxes.iter().flat_map(cuboid).collect();
    let mut bounds = boxes[0];
    for each in boxes {
        for axis in 0..3 {
            bounds[axis] = bounds[axis].min(each[axis]);
            bounds[3 + axis] = bounds[3 + axis].max(each[3 + axis]);
        }
    }
    let solid = PartSolid {
        bounds,
        body_triangles: triangles.len(),
        triangles,
        stud_frames: Vec::new(),
        stud_primitive: Vec::new(),
    };
    (solid, bounds)
}

fn clearance(car: &[Bounds], model: &[Bounds]) -> PlayClearance {
    let mut solids = SolidTable::new(PROBE_RAYS, Vec::new());
    let (car, car_box) = part(car);
    let (model, model_box) = part(model);
    solids.load(0, car);
    solids.load(1, model);
    PlayClearance::new(
        Obstacles {
            solids,
            model_matrices: vec![STILL],
            model_boxes: vec![model_box],
            model_solid: vec![1],
            model_owner: vec![0],
            vehicle_part_start: vec![0, 1],
            vehicle_local: vec![STILL],
            vehicle_solid: vec![0],
            vehicle_rigid: vec![2],
            vehicle_lift: vec![0.0],
            solid_boxes: vec![car_box, model_box],
        },
        f64::INFINITY,
    )
}

fn posed(x: f64, z: f64, yaw: f64) -> [f64; VEHICLE_POSE_FLOATS] {
    let mut poses = [0.0; VEHICLE_POSE_FLOATS];
    poses[6] = x;
    poses[7] = z;
    poses[8] = yaw;
    poses
}

fn stops_at(
    clearance: &mut PlayClearance,
    pose: impl Fn(f64) -> [f64; VEHICLE_POSE_FLOATS],
) -> f64 {
    let mut along = 0.0;
    while along < TRAVEL_LDU {
        if clearance.first_owner_met(&pose(along), 0, 1) != CLEAR {
            return along;
        }
        along += clearance.safe_travel(&pose(along), 0, 1);
    }
    f64::INFINITY
}

#[test]
fn a_car_measured_on_its_way_through_an_archway_is_answered_as_one_that_has_just_come_there() {
    let mut answers = [0, 0];
    for z in [0.0, 4.0, 5.9, 6.1, 9.0] {
        for bend in [0.0, 0.0004, -0.0011] {
            let mut on_its_way = clearance(&[CAR], &ARCHWAY);
            for step in 0..1_040 {
                let along = f64::from(step) / 2.0;
                let pose = posed(along, z, bend * (along - 220.0));
                let met = on_its_way.first_owner_met(&pose, 0, 1);
                let fresh = clearance(&[CAR], &ARCHWAY).first_owner_met(&pose, 0, 1);
                assert_eq!(met, fresh, "at {along}, {z} aside, bending by {bend}");
                answers[usize::from(met == CLEAR)] += 1;
            }
        }
    }
    assert!(answers.iter().all(|&count| count > 100), "{answers:?}");
}

#[test]
fn a_car_moved_as_far_as_is_safe_each_time_meets_what_stands_in_its_way_within_the_narrowest_step()
{
    for (z, stop) in [(0.0, f64::INFINITY), (5.0, f64::INFINITY), (7.0, 140.0)] {
        let mut through = clearance(&[CAR], &ARCHWAY);
        let at = stops_at(&mut through, |along| posed(along, z, 0.0));
        assert!(
            at == stop || (stop..=stop + NARROWEST_LDU).contains(&at),
            "{z} aside stops at {at}, not {stop}"
        );
    }
}

#[test]
fn a_car_running_through_an_archway_with_room_to_spare_is_moved_in_long_steps() {
    let low = [-60.0, 20.0, -16.0, 60.0, 80.0, 16.0];
    let mut through = clearance(&[low], &ARCHWAY);
    let mut along = 0.0;
    let mut steps = 0;
    while along < TRAVEL_LDU {
        let pose = posed(along, 0.0, 0.0);
        assert_eq!(through.first_owner_met(&pose, 0, 1), CLEAR);
        along += through.safe_travel(&pose, 0, 1);
        steps += 1;
    }
    assert!(steps < 80, "{steps} steps");
}
