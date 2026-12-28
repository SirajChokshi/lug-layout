use std::rc::Rc;

use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::carry::{carried, CarryItem};
use brick_layout::edit_checks::{EditWorlds, NoJoints};
use brick_layout::solver::{ConnectionSolver, FamilyKind};
use brick_layout::units::{sixteenths, STUD_SIXTEENTHS};
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::RestFaces;

type Column<'a> = (i32, &'a [[i32; 2]]);

const SLOTTED: &[Column] = &[(0, &[[0, 24], [32, 56]])];
const ON_THE_SEAM: i32 = 1;
const PINNED: i32 = 2;
const BESIDE: i32 = 3;

fn columns_of(columns: &[Column]) -> LocalVolumes {
    let mut start = vec![0];
    for (_, parts) in columns {
        start.push(start[start.len() - 1] + parts.len() as u32);
    }
    let heights: Vec<[i32; 2]> = columns
        .iter()
        .flat_map(|(_, parts)| parts.iter().map(|part| part.map(sixteenths)))
        .collect();
    LocalVolumes {
        cell_x: columns.iter().map(|&(x, _)| x).collect(),
        cell_z: vec![0; columns.len()],
        bottom_ldu: columns.iter().map(|(_, parts)| parts[0][0]).collect(),
        top_ldu: columns
            .iter()
            .map(|(_, parts)| parts[parts.len() - 1][1])
            .collect(),
        parts_at: (0..columns.len() as i32).collect(),
        parts: Rc::new(CellParts {
            start,
            instance: vec![0; heights.len()],
            cell_box: vec![[0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS]; heights.len()],
            height_box: heights,
            ..CellParts::default()
        }),
        turn: 0,
        sixteenths_up: 0,
    }
}

struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
}

impl Scene {
    fn new() -> Self {
        let mut bodies = BodyWorld::default();
        bodies.name_item(0, &[]);
        Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies,
            rests: RestFaces::default(),
        }
    }

    fn stand(&mut self, owner: i32, columns: &[Column]) {
        let key = owner as u64;
        self.bodies.load_volumes(key, columns_of(columns)).unwrap();
        let mut body = Body {
            volumes: key,
            ..Body::default()
        };
        body.technic.feature_start = vec![0];
        body.studs.line_start = vec![0];
        self.bodies.load_body(key, body).unwrap();
        let pose = VolumePose {
            x: 0,
            z: 0,
            y_plates: 0,
            rot: 0,
        };
        self.bodies.add(owner, key, pose, 0).unwrap();
    }

    fn carried(&mut self, owners: &[i32]) -> Vec<u32> {
        let candidates: Vec<CarryItem> = owners.iter().copied().map(CarryItem::Model).collect();
        let mut worlds = EditWorlds {
            solver: &mut self.solver,
            rests: &mut self.rests,
            bodies: &self.bodies,
            joints: &mut NoJoints,
            shapes: &[],
        };
        carried(&mut worlds, &candidates, &[]).unwrap()
    }
}

#[test]
fn a_sign_held_only_by_the_slot_it_is_pinned_in_hangs_from_that_building() {
    let mut scene = Scene::new();
    scene.stand(ON_THE_SEAM, SLOTTED);
    scene.stand(PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
    assert_eq!(scene.carried(&[PINNED]), [0]);
    assert_eq!(scene.carried(&[ON_THE_SEAM]), [1]);
}

#[test]
fn a_module_that_stands_on_the_table_or_on_another_is_not_held_up_by_the_one_pinned_beside_it() {
    let mut scene = Scene::new();
    scene.stand(ON_THE_SEAM, SLOTTED);
    scene.stand(PINNED, &[(0, &[[24, 32]]), (-1, &[[0, 32]])]);
    assert_eq!(scene.carried(&[PINNED]), [1]);

    let mut scene = Scene::new();
    scene.stand(ON_THE_SEAM, SLOTTED);
    scene.stand(PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
    scene.stand(BESIDE, &[(-1, &[[0, 24]])]);
    assert_eq!(scene.carried(&[PINNED, BESIDE]), [1, 1]);
    assert_eq!(scene.carried(&[PINNED, ON_THE_SEAM]), [0, 1]);
}
