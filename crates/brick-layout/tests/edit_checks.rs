use std::rc::Rc;

use brick_connect::{FaceSection, SnapShape, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::edit_checks::{EditChecks, EditWorlds, NoJoints};
use brick_layout::rest::RestFaces;
use brick_layout::slanted::SlantedConnector;
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::stud_clearance::StudSolids;
use brick_layout::technic_fit::TechnicSet;
use brick_layout::turn::QuarterTurn;
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::{Gender, LatticePose, PartKey, PlacementId};

const MY_PEG_STAND: i32 = 1;
const MY_BRICK_STACK: i32 = 2;
const MY_LEANING_FLAG: i32 = 3;
const MY_WINDSCREEN: i32 = 4;
const STUD: u16 = 0;
const TUBE: u16 = 1;
const STUD_CENTRE: i32 = 160;

fn shapes() -> Vec<SnapShape> {
    let section = FaceSection {
        code: ROUND,
        size: 6.0,
        length: 4.0,
    };
    [CAP_ROOT, CAP_FAR]
        .map(|caps| SnapShape::new(caps, false, None, &[section]).unwrap())
        .to_vec()
}

fn one_stud_column(top_ldu: i32) -> LocalVolumes {
    LocalVolumes {
        cell_x: vec![0],
        cell_z: vec![0],
        bottom_ldu: vec![0],
        top_ldu: vec![top_ldu],
        parts_at: vec![0],
        parts: Rc::new(CellParts {
            start: vec![0, 1],
            instance: vec![0],
            cell_box: vec![[0, 0, 320, 320]],
            height_box: vec![[0, 16 * top_ldu]],
            ..CellParts::default()
        }),
        turn: 0,
        sixteenths_up: 0,
    }
}

fn upright(gender: Gender, height_ldu: i32) -> SolverConnector {
    let (axis, shape) = match gender {
        Gender::Male => (2, STUD),
        Gender::Female => (3, TUBE),
    };
    SolverConnector {
        origin: [STUD_CENTRE, 16 * height_ldu, STUD_CENTRE],
        axis,
        gender,
        source: 1,
        status: 0,
        instance: 0,
        shape,
    }
}

fn tilted(gender: Gender, origin: [f64; 3]) -> SlantedConnector {
    let (toward, code, shape) = match gender {
        Gender::Male => (1.0, 0, STUD),
        Gender::Female => (-1.0, 1, TUBE),
    };
    SlantedConnector {
        origin,
        axis: [0.6 * toward, 0.8 * toward, 0.0],
        shape: u32::from(shape),
        gender: code,
        instance: 0,
        owner: 0,
        slanted: true,
    }
}

struct Table {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    shapes: Vec<SnapShape>,
}

impl Table {
    fn new() -> Self {
        let mut bodies = BodyWorld::default();
        bodies.name_item(0, &[]);
        Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies,
            rests: RestFaces::default(),
            shapes: shapes(),
        }
    }

    fn place(
        &mut self,
        owner: i32,
        (x, y_plates): (i32, i32),
        volumes: LocalVolumes,
        upright: &[SolverConnector],
        tilted: Vec<SlantedConnector>,
    ) {
        let part = PartKey(owner as u64);
        let pose = LatticePose::new(x, 0, y_plates, QuarterTurn::R0);
        let connectors = [0, upright.len() as u32];
        self.solver
            .load(part, upright, &connectors, false, &self.shapes)
            .unwrap();
        self.solver.insert(Placed { owner, part, pose }).unwrap();
        self.bodies.load_volumes(part.0, volumes).unwrap();
        let body = Body {
            volumes: part.0,
            technic: TechnicSet {
                feature_start: vec![0],
                ..TechnicSet::default()
            },
            studs: StudSolids {
                line_start: vec![0],
                ..StudSolids::default()
            },
            ..Body::default()
        };
        self.bodies.load_body(part.0, body).unwrap();
        self.bodies
            .load_slanted(part.0, tilted, &self.shapes)
            .unwrap();
        let at = VolumePose {
            x,
            z: 0,
            y_plates,
            rot: 0,
        };
        self.bodies.add(owner, part.0, at, 0).unwrap();
        self.rests.load(part, &[], &[]).unwrap();
        self.rests
            .insert(PlacementId(owner as u32), part, pose)
            .unwrap();
    }

    fn worlds<'a>(&'a mut self, joints: &'a mut NoJoints) -> EditWorlds<'a> {
        EditWorlds {
            solver: &mut self.solver,
            rests: &mut self.rests,
            bodies: &self.bodies,
            joints,
            shapes: &self.shapes,
        }
    }

    fn floating_without(&mut self, removed: &[i32]) -> Vec<i32> {
        let mut floating = Vec::new();
        EditChecks::default()
            .strand(&mut self.worlds(&mut NoJoints), removed, &mut floating)
            .unwrap();
        floating
    }

    fn joined_to(&mut self, owner: i32) -> Vec<i32> {
        let mut partners = Vec::new();
        EditChecks::default()
            .partners(&mut self.worlds(&mut NoJoints), &[owner], &mut partners)
            .unwrap();
        partners.sort_unstable();
        partners
    }
}

fn flag_leaning_in_the_peg_stand() -> Table {
    let mut table = Table::new();
    table.place(
        MY_PEG_STAND,
        (0, 0),
        one_stud_column(24),
        &[upright(Gender::Male, 24)],
        vec![tilted(Gender::Male, [40.0, 24.0, 10.0])],
    );
    table.place(
        MY_LEANING_FLAG,
        (60, 9),
        one_stud_column(24),
        &[upright(Gender::Female, 0)],
        vec![tilted(Gender::Female, [-20.0, -48.0, 10.0])],
    );
    table
}

#[test]
fn a_flag_only_a_tilted_peg_holds_would_float_without_the_peg_s_stand() {
    let mut table = flag_leaning_in_the_peg_stand();
    assert_eq!(table.floating_without(&[MY_PEG_STAND]), [MY_LEANING_FLAG]);
    assert_eq!(table.joined_to(MY_LEANING_FLAG), [MY_PEG_STAND]);
}

#[test]
fn a_flag_on_a_brick_stack_and_a_tilted_peg_floats_only_without_both() {
    let mut table = flag_leaning_in_the_peg_stand();
    table.place(
        MY_BRICK_STACK,
        (60, 0),
        one_stud_column(72),
        &[upright(Gender::Male, 72)],
        Vec::new(),
    );
    assert_eq!(table.floating_without(&[MY_BRICK_STACK]), [0; 0]);
    assert_eq!(table.floating_without(&[MY_PEG_STAND]), [0; 0]);
    assert_eq!(
        table.floating_without(&[MY_PEG_STAND, MY_BRICK_STACK]),
        [MY_LEANING_FLAG]
    );
    assert_eq!(
        table.joined_to(MY_LEANING_FLAG),
        [MY_PEG_STAND, MY_BRICK_STACK]
    );
}

#[test]
fn a_windscreen_with_its_own_stud_in_its_own_tube_is_held_only_by_the_brick_under_it() {
    let mut table = Table::new();
    table.place(
        MY_BRICK_STACK,
        (0, 0),
        one_stud_column(24),
        &[upright(Gender::Male, 24)],
        Vec::new(),
    );
    table.place(
        MY_WINDSCREEN,
        (0, 3),
        one_stud_column(24),
        &[upright(Gender::Female, 0), upright(Gender::Male, 0)],
        Vec::new(),
    );
    assert_eq!(table.floating_without(&[MY_BRICK_STACK]), [MY_WINDSCREEN]);
    let (mut holders, mut connections) = (Vec::new(), 0);
    EditChecks::default()
        .holders(
            &mut table.worlds(&mut NoJoints),
            MY_WINDSCREEN,
            &mut holders,
            &mut connections,
        )
        .unwrap();
    assert_eq!(holders, [MY_BRICK_STACK as u32]);
    assert_eq!(connections, 1);
}
