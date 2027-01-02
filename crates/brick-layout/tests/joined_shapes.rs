use std::cell::RefCell;
use std::rc::Rc;

use brick_connect::{FaceSection, SnapShape, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld, WantedShape};
use brick_layout::check::{CheckOp, CheckQuery, CheckWorlds, Checked, Checker, WalkExempt};
use brick_layout::slanted_solids::SlantedPart;
use brick_layout::solid_contact::{Matrix, PartSolid, SolidTable, Triangle, PROBE_RAYS};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::stud_clearance::StudSolids;
use brick_layout::technic_fit::{TechnicSet, NO_TECHNIC_ITEM};
use brick_layout::units::{SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::walk::{Aim, Budget, Step, WalkWindow, Walker};
use brick_layout::{
    Gender, LatticePose, LayoutPlugins, PartKey, Probes, Proposals, QuarterTurn, RestFaces, World,
};
use brick_plugin::Registry;

type Cuboid = [f64; 6];

const SOCKET: u64 = 0;
const LAMP: u64 = 1;
const WIDE_LAMP: u64 = 2;
const SOCKET_OWNER: i32 = 7;
const POS_Y: u8 = 2;
const NEG_Y: u8 = 3;
const STUD: u16 = 0;
const TUBE: u16 = 1;
const CORNERS: [usize; 36] = [
    0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5, 0, 2, 3, 0, 3, 1, 4, 5,
    7, 4, 7, 6,
];
const STUD_BOX: Cuboid = [6.0, 8.0, 6.0, 14.0, 12.0, 14.0];
const SOCKET_PRONGS: [Cuboid; 6] = [
    [0.0, 0.0, 0.0, 20.0, 8.0, 20.0],
    STUD_BOX,
    [0.0, 8.0, 0.0, 3.0, 20.0, 3.0],
    [17.0, 8.0, 0.0, 20.0, 20.0, 3.0],
    [0.0, 8.0, 17.0, 3.0, 20.0, 20.0],
    [17.0, 8.0, 17.0, 20.0, 20.0, 20.0],
];
const TURNED_UPRIGHT: Matrix = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn cuboid([x0, y0, z0, x1, y1, z1]: Cuboid) -> Vec<Triangle> {
    let corner = |at: usize| {
        [
            if at & 1 == 0 { x0 } else { x1 },
            if at & 2 == 0 { y0 } else { y1 },
            if at & 4 == 0 { z0 } else { z1 },
        ]
    };
    CORNERS
        .as_chunks::<3>()
        .0
        .iter()
        .map(|face| {
            let mut triangle = [0.0; 9];
            for (k, &at) in face.iter().enumerate() {
                triangle[k * 3..k * 3 + 3].copy_from_slice(&corner(at));
            }
            triangle
        })
        .collect()
}

fn bounds(cuboids: &[Cuboid]) -> Cuboid {
    let mut all = cuboids[0];
    for cuboid in cuboids {
        for k in 0..3 {
            all[k] = all[k].min(cuboid[k]);
            all[k + 3] = all[k + 3].max(cuboid[k + 3]);
        }
    }
    all
}

fn solid(cuboids: &[Cuboid]) -> PartSolid {
    let triangles: Vec<Triangle> = cuboids.iter().copied().flat_map(cuboid).collect();
    PartSolid {
        bounds: bounds(cuboids),
        body_triangles: triangles.len(),
        triangles,
        stud_frames: Vec::new(),
        stud_primitive: Vec::new(),
    }
}

fn lamp_as_wide_as(half: f64) -> Vec<Cuboid> {
    let across = |half: f64, bottom, top| {
        [
            10.0 - half,
            bottom,
            10.0 - half,
            10.0 + half,
            top,
            10.0 + half,
        ]
    };
    vec![across(half, 0.0, 12.0)]
}

fn shapes() -> [SnapShape; 2] {
    let shape = |caps| {
        let section = FaceSection {
            code: ROUND,
            size: 6.0,
            length: 4.0,
        };
        SnapShape::new(caps, false, None, &[section]).unwrap()
    };
    [shape(CAP_ROOT), shape(CAP_FAR)]
}

struct Bench {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    world: World,
    plugins: LayoutPlugins,
    proposals: Proposals,
    probes: Probes,
    shapes: [SnapShape; 2],
    solids: Rc<RefCell<SolidTable>>,
}

impl Bench {
    fn new() -> Self {
        let mut bench = Self {
            solver: ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]),
            bodies: BodyWorld::default(),
            rests: RestFaces::default(),
            world: World::default(),
            plugins: LayoutPlugins::new(Registry::default().seal().unwrap()),
            proposals: Proposals::default(),
            probes: Probes::default(),
            shapes: shapes(),
            solids: Rc::new(RefCell::new(SolidTable::new(PROBE_RAYS, Vec::new()))),
        };
        bench.bodies.name_item(0, &[]);
        bench.bodies.share_solids(bench.solids.clone());
        bench.load(SOCKET, &SOCKET_PRONGS, 8, POS_Y, STUD);
        bench.load(LAMP, &lamp_as_wide_as(6.0), 0, NEG_Y, TUBE);
        bench.load(WIDE_LAMP, &lamp_as_wide_as(9.0), 0, NEG_Y, TUBE);
        let at = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        let placed = Placed {
            owner: SOCKET_OWNER,
            part: PartKey(SOCKET),
            pose: at,
        };
        bench.solver.insert(placed).unwrap();
        bench
            .bodies
            .add(SOCKET_OWNER, SOCKET, volume_pose(at), 0)
            .unwrap();
        bench
    }

    fn load(&mut self, key: u64, cuboids: &[Cuboid], height: i32, axis: u8, shape: u16) {
        let sixteenths = bounds(cuboids).map(|along| along as i32 * SIXTEENTHS_PER_LDU);
        let [x0, y0, z0, x1, y1, z1] = sixteenths;
        let volumes = LocalVolumes {
            cell_x: vec![0],
            cell_z: vec![0],
            bottom_ldu: vec![y0 / SIXTEENTHS_PER_LDU],
            top_ldu: vec![y1 / SIXTEENTHS_PER_LDU],
            parts_at: vec![0],
            parts: Rc::new(CellParts {
                start: vec![0, 1],
                instance: vec![0],
                cell_box: vec![[x0, z0, x1, z1]],
                height_box: vec![[y0, y1]],
                ..CellParts::default()
            }),
            turn: 0,
            sixteenths_up: 0,
        };
        self.bodies.load_volumes(key, volumes).unwrap();
        let body = Body {
            volumes: key,
            boxes: vec![sixteenths],
            technic: TechnicSet {
                item_of_instance: vec![NO_TECHNIC_ITEM],
                feature_start: vec![0],
                ..TechnicSet::default()
            },
            studs: StudSolids {
                line_start: vec![0],
                ..StudSolids::default()
            },
            ..Body::default()
        };
        self.bodies.load_body(key, body).unwrap();
        self.rests.load(PartKey(key), &[], &[]).unwrap();
        let middle = STUD_SIXTEENTHS / 2;
        let connector = SolverConnector {
            origin: [middle, height * SIXTEENTHS_PER_LDU, middle],
            axis,
            gender: [Gender::Male, Gender::Female][usize::from(shape)],
            source: 1,
            status: 0,
            instance: 0,
            shape,
        };
        self.solver
            .load(PartKey(key), &[connector], &[0, 1], false, &self.shapes)
            .unwrap();
    }

    fn supply(&mut self, key: u64, cuboids: &[Cuboid]) {
        self.solids.borrow_mut().load(key as usize, solid(cuboids));
        let part = SlantedPart {
            part: key as u32,
            matrix: TURNED_UPRIGHT,
        };
        self.bodies.load_slanted_parts(key, vec![part]).unwrap();
    }

    fn supply_all(&mut self) {
        self.supply(SOCKET, &SOCKET_PRONGS);
        self.supply(LAMP, &lamp_as_wide_as(6.0));
        self.supply(WIDE_LAMP, &lamp_as_wide_as(9.0));
    }

    fn wanted(&mut self) -> Vec<WantedShape> {
        self.bodies.drain_wanted_shapes().collect()
    }

    fn worlds(&mut self) -> CheckWorlds<'_> {
        CheckWorlds {
            solver: &mut self.solver,
            bodies: &mut self.bodies,
            rests: &mut self.rests,
            world: &self.world,
            plugins: &self.plugins,
            proposals: &mut self.proposals,
            probes: &mut self.probes,
            shapes: &self.shapes,
        }
    }

    fn snaps(&mut self, walker: &mut Walker, key: u64) -> Option<LatticePose> {
        let aim = Aim {
            solver: 0,
            solver_part: PartKey(key),
            body: key,
            rest_part: PartKey(key),
            window: WalkWindow {
                pose: LatticePose::new(0, 0, 2, QuarterTurn::R0),
                cells: 1,
                plates: 3,
                turns: 1,
                first_turn: 0,
                radius: 30.0,
            },
            table_y_plates: 0,
            moving: None,
            revision: 0,
            pins: None,
        };
        let mut checker = Checker::default();
        walker.aim(&mut self.worlds(), &mut checker, aim).unwrap();
        loop {
            let advanced = walker
                .advance(&mut self.worlds(), &mut checker, &mut Budget(None))
                .unwrap();
            if advanced.step == Step::Settled {
                return advanced.chosen.map(|chosen| chosen.pose);
            }
        }
    }

    fn checked(&mut self, key: u64, x: i32, y_plates: i32) -> Checked {
        Checker::default()
            .check(
                &mut self.worlds(),
                &query(key, x, y_plates),
                CheckOp::Cursor { support: false },
            )
            .unwrap()
    }

    fn blockers(&mut self, key: u64) -> Vec<i32> {
        let mut checker = Checker::default();
        let blockers = checker
            .blockers(&mut self.worlds(), &query(key, 0, 1))
            .unwrap();
        blockers.found.iter().map(|hit| hit.owner).collect()
    }

    fn walked_blocked(&mut self, key: u64, exempt: WalkExempt) -> bool {
        Checker::default()
            .check(
                &mut self.worlds(),
                &query(key, 0, 1),
                CheckOp::Walk { exempt },
            )
            .unwrap()
            .blocked
    }

    fn accepts(&mut self, key: u64, x: i32, y_plates: i32) -> (u32, bool) {
        let checked = self.checked(key, x, y_plates);
        (checked.votes, checked.accepted)
    }
}

fn query(key: u64, x: i32, y_plates: i32) -> CheckQuery<'static> {
    CheckQuery {
        solver_part: PartKey(key),
        body: key,
        rest_part: PartKey(key),
        pose: LatticePose::new(x, 0, y_plates, QuarterTurn::R0),
        table_y_plates: 0,
        moving: None,
        plugin_votes: 0,
        plugin_mates: &[],
        pins: None,
    }
}

fn volume_pose(pose: LatticePose) -> VolumePose {
    VolumePose {
        x: pose.x,
        z: pose.z,
        y_plates: pose.y_plates,
        rot: pose.turn.index(),
    }
}

#[test]
fn a_mated_part_nested_inside_its_partner_s_box_is_refused_until_both_shapes_are_known() {
    let mut bench = Bench::new();
    let of = |body| WantedShape { body, instance: 0 };

    assert_eq!(bench.accepts(LAMP, 0, 1), (1, false));
    assert_eq!(bench.wanted(), [of(LAMP), of(SOCKET)]);
    assert_eq!(bench.accepts(LAMP, 0, 1), (1, false));
    assert_eq!(bench.wanted(), []);

    bench.supply(LAMP, &lamp_as_wide_as(6.0));
    assert_eq!(bench.accepts(LAMP, 0, 1), (1, false));
    bench.supply(SOCKET, &SOCKET_PRONGS);
    assert_eq!(bench.accepts(LAMP, 0, 1), (1, true));
}

#[test]
fn a_search_offers_the_nested_seat_as_soon_as_the_shapes_arrive_and_never_one_that_cuts() {
    let mut bench = Bench::new();
    let seat = Some(LatticePose::new(0, 0, 1, QuarterTurn::R0));
    let mut walker = Walker::default();

    assert_ne!(bench.snaps(&mut walker, LAMP), seat);
    bench.supply_all();
    assert_eq!(bench.snaps(&mut walker, LAMP), seat);
    assert_ne!(bench.snaps(&mut walker, WIDE_LAMP), seat);
    assert_eq!(bench.accepts(WIDE_LAMP, 0, 1), (1, false));
}

#[test]
fn the_blockers_and_the_search_s_overlap_checks_ask_for_shapes_and_follow_them() {
    let of = |body| WantedShape { body, instance: 0 };
    let mut bench = Bench::new();
    assert_eq!(bench.blockers(LAMP), [SOCKET_OWNER]);
    assert_eq!(bench.wanted(), [of(LAMP), of(SOCKET)]);
    for exempt in [WalkExempt::Studded, WalkExempt::Joined] {
        let mut bench = Bench::new();
        assert!(bench.walked_blocked(LAMP, exempt));
        assert_eq!(bench.wanted(), [of(LAMP), of(SOCKET)]);
    }
    bench.supply_all();
    assert_eq!(bench.blockers(LAMP), []);
    assert_eq!(bench.blockers(WIDE_LAMP), [SOCKET_OWNER]);
    for exempt in [WalkExempt::Studded, WalkExempt::Joined] {
        assert!(!bench.walked_blocked(LAMP, exempt));
        assert!(bench.walked_blocked(WIDE_LAMP, exempt));
    }
}
