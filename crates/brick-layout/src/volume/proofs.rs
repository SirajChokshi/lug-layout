use super::*;

const CELL_REACH: i32 = 1 << 24;
const LDU_REACH: i32 = 1 << 26;

fn within(limit: i32) -> i32 {
    let value: i32 = kani::any();
    kani::assume((-limit..=limit).contains(&value));
    value
}

fn any_volume_pose() -> VolumePose {
    let rot: u8 = kani::any();
    kani::assume(rot < TURNS);
    VolumePose {
        x: within(LDU_REACH),
        z: within(LDU_REACH),
        y_plates: 0,
        rot,
    }
}

fn any_cell_box() -> [i32; 4] {
    std::array::from_fn(|_| within(CELL_SIXTEENTHS))
}

#[kani::proof]
fn a_posed_cell_reads_back_as_the_cell_it_came_from() {
    let pose = any_volume_pose();
    let (x, z) = (within(CELL_REACH), within(CELL_REACH));
    let (world_x, world_z) = posed_cell(x, z, pose);
    assert!(unposed_cell(world_x, world_z, pose) == (x, z));
}

#[kani::proof]
fn a_posed_cell_holds_the_turned_centre_of_the_first_cell() {
    let pose = any_volume_pose();
    let (cos, sin) = turning(pose);
    let (cell_x, cell_z) = posed_cell(0, 0, pose);
    let centre_x = (cos + sin) * HALF_STUD_LDU + pose.x;
    let centre_z = (cos - sin) * HALF_STUD_LDU + pose.z;
    assert!((0..STUD_LDU).contains(&(centre_x - cell_x * STUD_LDU)));
    assert!((0..STUD_LDU).contains(&(centre_z - cell_z * STUD_LDU)));
}

#[kani::proof]
fn every_cell_has_one_bucket_inside_its_chunk() {
    let (x, z): (i32, i32) = kani::any();
    assert!(bucket_of(x, z) < BUCKETS);
    let (next_x, next_z): (i32, i32) = kani::any();
    let same = |a: i32, b: i32| a.div_euclid(BUCKET_CELLS) == b.div_euclid(BUCKET_CELLS);
    let shared = chunk_of_cell(x) == chunk_of_cell(next_x)
        && chunk_of_cell(z) == chunk_of_cell(next_z)
        && bucket_of(x, z) == bucket_of(next_x, next_z);
    assert!(shared == (same(x, next_x) && same(z, next_z)));
}

#[kani::proof]
fn turning_two_boxes_together_never_changes_whether_they_overlap() {
    let (a, b) = (any_cell_box(), any_cell_box());
    kani::assume(a[0] <= a[2] && a[1] <= a[3] && b[0] <= b[2] && b[1] <= b[3]);
    let turn: u8 = kani::any();
    kani::assume(turn < TURNS);
    let turned = across_overlap(turned_cell_box(a, turn), turned_cell_box(b, turn));
    assert!(turned == across_overlap(a, b));
    assert!(across_overlap(a, b) == across_overlap(b, a));
}
