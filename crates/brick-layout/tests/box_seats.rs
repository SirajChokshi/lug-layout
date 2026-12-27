use brick_connect::{FaceSection, SnapShape, BOX};
use brick_layout::mate_zones::{Engagement, MateRow, MateZones, PosedParts};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::technic_fit::TechnicSet;
use brick_layout::volume::VolumePose;
use brick_layout::{Gender, LatticePose, PartKey, QuarterTurn};

const WINDOW_GROUP: &str = "myCoachWindow";
const FACING_OUT: u8 = 0;
const FACING_IN: u8 = 1;
const UNROLLED: f64 = 0.0;
const DOOR_WITH_ITS_GLASS: PartKey = PartKey(1);
const DOOR_WITHOUT_GLASS: PartKey = PartKey(2);
const LOOSE_GLASS: PartKey = PartKey(3);
const REACH_LDU: f64 = 10.0;

fn window_box() -> SnapShape {
    let section = FaceSection {
        code: BOX,
        size: UNROLLED,
        length: 0.0,
    };
    SnapShape::new(0, false, Some(WINDOW_GROUP), &[section]).unwrap()
}

fn window_box_face(gender: Gender, axis: u8) -> SolverConnector {
    SolverConnector {
        origin: [0, 0, 0],
        axis,
        gender,
        source: 0,
        status: 0,
        instance: 0,
        shape: 0,
    }
}

fn seat_for_loose_glass(door: PartKey, door_faces: &[SolverConnector]) -> bool {
    let shapes = [window_box()];
    let mut solver = ConnectionSolver::new(&[FamilyKind::Sparse]);
    let one_instance = [0, door_faces.len() as u32];
    solver
        .load(door, door_faces, &one_instance, false, &shapes)
        .unwrap();
    let glass = [window_box_face(Gender::Male, FACING_IN)];
    solver
        .load(LOOSE_GLASS, &glass, &[0, 1], false, &shapes)
        .unwrap();
    solver
        .insert(Placed {
            owner: 1,
            part: door,
            pose: LatticePose {
                x: 0,
                z: 0,
                y_plates: 0,
                turn: QuarterTurn::R0,
            },
        })
        .unwrap();
    let from_above = [0.0, 100.0, 0.0, 0.0, -1.0, 0.0];
    solver
        .box_seat(LOOSE_GLASS, 0, from_above, REACH_LDU, None)
        .unwrap()
        .is_some()
}

#[test]
fn a_composite_door_whose_own_glass_fills_its_window_box_offers_no_seat_to_another_glass() {
    let empty_door = [window_box_face(Gender::Female, FACING_OUT)];
    assert!(seat_for_loose_glass(DOOR_WITHOUT_GLASS, &empty_door));

    let door_with_its_glass = [
        window_box_face(Gender::Female, FACING_OUT),
        window_box_face(Gender::Male, FACING_IN),
    ];
    assert!(!seat_for_loose_glass(
        DOOR_WITH_ITS_GLASS,
        &door_with_its_glass
    ));
}

const CUPBOARD_92410_PART_BOX: [i32; 6] = [-640, 0, -320, 320, 768, 320];
const CUPBOARD_92410_LOWER_DRAWER_SLOT: [i32; 3] = [-160, 240, 32];
const DRAWER_4536_PART_BOX: [i32; 6] = [-416, 96, -256, 416, 384, 384];
const DRAWER_4536_BOX_CONNECTOR: [i32; 3] = [0, 208, 32];
const CUPBOARD_OWNER: i32 = 1;
const ALONG_Y: usize = 1;
const STUD_COLUMNS_THE_SEATED_DRAWER_FILLS: [[i32; 2]; 6] =
    [[-2, -1], [-2, 0], [-1, -1], [-1, 0], [0, -1], [0, 0]];
const AT_ORIGIN: VolumePose = VolumePose {
    x: 0,
    z: 0,
    y_plates: 0,
    rot: 0,
};

fn drawer_seated_in_the_lower_slot() -> [i32; 6] {
    let offset: [i32; 3] =
        std::array::from_fn(|a| CUPBOARD_92410_LOWER_DRAWER_SLOT[a] - DRAWER_4536_BOX_CONNECTOR[a]);
    std::array::from_fn(|k| DRAWER_4536_PART_BOX[k] + offset[k % 3])
}

#[test]
fn a_drawer_seated_half_a_stud_into_a_cupboard_is_excused_in_every_stud_column_it_fills_measured_from_cupboard_92410_and_drawer_4536(
) {
    let [u, y, v] = CUPBOARD_92410_LOWER_DRAWER_SLOT.map(f64::from);
    let drawer_box = MateRow {
        partner: CUPBOARD_OWNER,
        instance: 0,
        partner_instance: 0,
        joint: 0,
        male: true,
        engaged: Some(Engagement {
            along: ALONG_Y,
            u,
            v,
            from: y,
            to: y,
            radius: 0.0,
            whole_parts: true,
        }),
        whole: false,
        slanted: None,
    };
    let no_technic = TechnicSet::default();
    let drawer = [drawer_seated_in_the_lower_slot()];
    let cupboard = [CUPBOARD_92410_PART_BOX];
    let held = PosedParts {
        boxes: &drawer,
        technic: &no_technic,
        pose: AT_ORIGIN,
    };
    let placed = PosedParts {
        boxes: &cupboard,
        technic: &no_technic,
        pose: AT_ORIGIN,
    };
    let mut zones = MateZones::default();
    zones.collect(&[drawer_box], 1, held, |owner| {
        (owner == CUPBOARD_OWNER).then_some(placed)
    });

    let uncovered: Vec<[i32; 2]> = STUD_COLUMNS_THE_SEATED_DRAWER_FILLS
        .into_iter()
        .filter(|&[x, z]| !zones.covers(CUPBOARD_OWNER, x, z))
        .collect();
    assert_eq!(uncovered, Vec::<[i32; 2]>::new());
}
