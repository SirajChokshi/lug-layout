use std::rc::Rc;

use brick_connect::{FaceSection, SnapShape, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::carry::{carried, tables_holding, CarryItem, TableSubject};
use brick_layout::edit_checks::{EditChecks, EditWorlds, NoJoints};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::units::{sixteenths, STUD_LDU, STUD_SIXTEENTHS};
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::{Gender, LatticePose, PartKey, QuarterTurn, RestFaces};

type Column<'a> = (i32, &'a [[i32; 2]]);

const SLOTTED: &[Column] = &[(0, &[[0, 24], [32, 56]])];
const ON_THE_SEAM: i32 = 1;
const PINNED: i32 = 2;
const BESIDE: i32 = 3;

const PIN: u16 = 0;
const STUD: u16 = 1;

fn shapes() -> [SnapShape; 2] {
    let shape = |caps, slide, length| {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    [shape(0, true, 20.0), shape(CAP_ROOT, false, 4.0)]
}

fn connector(origin: [i32; 3], axis: u8, gender: Gender, shape: u16) -> SolverConnector {
    SolverConnector {
        origin: origin.map(sixteenths),
        axis,
        gender,
        source: 1,
        status: 0,
        instance: 0,
        shape,
    }
}

fn hole() -> SolverConnector {
    connector([STUD_LDU, 6, 10], 0, Gender::Female, PIN)
}

fn pin() -> SolverConnector {
    connector([0, 6, 10], 1, Gender::Male, PIN)
}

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
    checks: EditChecks,
    shapes: [SnapShape; 2],
}

impl Scene {
    fn new() -> Self {
        let mut bodies = BodyWorld::default();
        bodies.name_item(0, &[]);
        Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies,
            rests: RestFaces::default(),
            checks: EditChecks::default(),
            shapes: shapes(),
        }
    }

    fn stand(&mut self, owner: i32, columns: &[Column]) {
        self.place(owner, 0, columns, &[]);
    }

    fn place(&mut self, owner: i32, x: i32, columns: &[Column], connectors: &[SolverConnector]) {
        let key = owner as u64;
        let part = PartKey(key);
        let instances = [0, connectors.len() as u32];
        self.solver
            .load(part, connectors, &instances, false, &self.shapes)
            .unwrap();
        let pose = LatticePose::new(x, 0, 0, QuarterTurn::R0);
        self.solver.insert(Placed { owner, part, pose }).unwrap();
        self.bodies.load_volumes(key, columns_of(columns)).unwrap();
        let mut body = Body {
            volumes: key,
            ..Body::default()
        };
        body.technic.feature_start = vec![0];
        body.studs.line_start = vec![0];
        self.bodies.load_body(key, body).unwrap();
        let pose = VolumePose {
            x,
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
            shapes: &self.shapes,
        };
        carried(&mut self.checks, &mut worlds, &candidates, &[]).unwrap()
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
    scene.place(
        ON_THE_SEAM,
        0,
        SLOTTED,
        &[connector([0, 6, 10], 1, Gender::Female, PIN)],
    );
    scene.place(
        PINNED,
        0,
        &[(0, &[[24, 32]]), (-1, &[[0, 32]])],
        &[connector([0, 6, 10], 0, Gender::Male, PIN)],
    );
    assert_eq!(scene.carried(&[PINNED]), [1]);

    let mut scene = Scene::new();
    scene.stand(ON_THE_SEAM, SLOTTED);
    scene.stand(PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
    scene.stand(BESIDE, &[(-1, &[[0, 24]])]);
    assert_eq!(scene.carried(&[PINNED, BESIDE]), [1, 1]);
    assert_eq!(scene.carried(&[PINNED, ON_THE_SEAM]), [0, 1]);
}

#[test]
fn a_window_that_stays_keeps_its_glass_and_a_building_on_the_table_lets_go_of_its_neighbour() {
    let [base, window, glass, building, neighbour] = [10, 11, 12, 13, 14];
    let mut scene = Scene::new();
    scene.place(base, 0, &[(0, &[[-8, 0]])], &[]);
    scene.place(window, 0, &[(0, &[[0, 20]])], &[hole()]);
    scene.place(glass, STUD_LDU, &[(0, &[[10, 20]])], &[pin()]);
    scene.place(building, 10 * STUD_LDU, &[(0, &[[0, 20]])], &[hole()]);
    scene.place(neighbour, 11 * STUD_LDU, &[(0, &[[10, 20]])], &[pin()]);
    assert_eq!(scene.carried(&[window, glass, building]), [0, 0, 1]);
    assert_eq!(scene.carried(&[base, window, glass]), [1, 1, 1]);
}

#[test]
fn a_pinned_model_lying_on_studs_goes_with_what_it_lies_on() {
    let mut scene = Scene::new();
    scene.stand(ON_THE_SEAM, SLOTTED);
    scene.stand(PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
    scene.place(
        BESIDE,
        -STUD_LDU,
        &[(0, &[[0, 20]])],
        &[connector([10, 20, 10], 2, Gender::Male, STUD)],
    );
    assert_eq!(scene.carried(&[PINNED, BESIDE]), [1, 1]);
    assert_eq!(scene.carried(&[PINNED, ON_THE_SEAM]), [0, 1]);
}

fn standing(footing: &[[f64; 4]]) -> TableSubject {
    TableSubject {
        anchor: [0.0, 0.0],
        footing: footing.to_vec(),
        fallback: None,
        covered_tables: Vec::new(),
    }
}

#[test]
fn a_building_along_the_outer_edge_goes_with_a_table_as_one_in_the_middle_does() {
    let tables = [[0.0, 0.0, 1280.0, 1280.0], [1280.0, 0.0, 2560.0, 1280.0]];
    let held = |footing: &[[f64; 4]]| tables_holding(&tables, 40.0, &[standing(footing)], true);
    for (from, to) in [(0.0, 40.0), (600.0, 640.0)] {
        assert_eq!(held(&[[1180.0, from, 1300.0, to]]), [1, 0]);
        assert_eq!(held(&[[1260.0, from, 1380.0, to]]), [1, 1]);
        assert_eq!(held(&[[1260.0, from, 1300.0, to]]), [2, 0, 1]);
        let wing = [
            [1160.0, from, 1240.0, to + 120.0],
            [1160.0, from, 1400.0, to],
        ];
        assert_eq!(held(&wing), [2, 0, 1]);
    }
}

#[test]
fn a_building_along_a_seam_stays_behind_a_third_table_its_end_stands_on() {
    let tables = [
        [0.0, 0.0, 1280.0, 1280.0],
        [1280.0, 0.0, 2560.0, 1280.0],
        [0.0, 1280.0, 2560.0, 2560.0],
    ];
    let along_the_seam = standing(&[[1240.0, 800.0, 1320.0, 1340.0]]);
    assert_eq!(
        tables_holding(&tables, 40.0, &[along_the_seam], true),
        [3, 0, 1, 2]
    );
}
