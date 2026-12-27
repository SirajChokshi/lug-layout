#[allow(dead_code)]
mod random;
#[allow(dead_code)]
mod random_parts;

use brick_connect::SnapShape;
use brick_layout::bodies::BodyWorld;
use brick_layout::carry::{carried, CarryItem};
use brick_layout::edit_checks::{EditChecks, EditWorlds, Joints};
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::units::{PLATE_SIXTEENTHS, STUD_LDU};
use brick_layout::volume::VolumePose;
use brick_layout::{LatticePose, PartKey, QuarterTurn, RestFaces};
use random_parts::{
    connector, load, rests_of, shapes, Part, PartCell, FULL, HALF, HOLE, HOLE_HEIGHT, NEG_X, PIN,
    POS_X,
};

const ORIGIN: LatticePose = LatticePose {
    x: 0,
    y_plates: 0,
    z: 0,
    turn: QuarterTurn::R0,
};

struct NoRails;

impl Joints for NoRails {
    fn has_ends(&self, _owner: i32) -> bool {
        false
    }

    fn partners(&mut self, _owner: i32, _pose: LatticePose, _out: &mut Vec<i32>) {}
}

struct Scene {
    solver: ConnectionSolver,
    bodies: BodyWorld,
    rests: RestFaces,
    checks: EditChecks,
    shapes: [SnapShape; 6],
}

impl Scene {
    fn of(parts: Vec<Part>) -> Self {
        let mut solver = ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]);
        let mut bodies = BodyWorld::default();
        bodies.name_item(0, &[1]);
        load(&parts, &mut solver, &mut bodies);
        Self {
            solver,
            bodies,
            rests: rests_of(&parts),
            checks: EditChecks::default(),
            shapes: shapes(),
        }
    }

    fn stand(&mut self, placed: Placed) {
        let Placed { owner, part, pose } = placed;
        let at = VolumePose {
            x: pose.x,
            z: pose.z,
            y_plates: pose.y_plates,
            rot: pose.turn.index(),
        };
        self.solver.insert(placed).unwrap();
        self.bodies.add(owner, part.0, at, 0).unwrap();
    }

    fn carried(&mut self, candidates: &[CarryItem]) -> Vec<u32> {
        let mut worlds = EditWorlds {
            solver: &mut self.solver,
            rests: &mut self.rests,
            bodies: &self.bodies,
            joints: &mut NoRails,
            shapes: &self.shapes,
        };
        carried(&mut self.checks, &mut worlds, candidates, &[]).unwrap()
    }
}

fn block(low: i32, high: i32, sides: Vec<SolverConnector>) -> Part {
    let cell = PartCell {
        cell: [0, 0],
        boxes: vec![[0, 0, FULL, FULL, low, high]],
        flat_top: None,
    };
    Part {
        cells: vec![cell],
        connectors: sides,
        ends: vec![],
    }
}

#[test]
fn a_window_that_stays_keeps_its_glass_and_a_building_on_the_table_lets_go_of_its_neighbour() {
    let middle = |x| [x, HOLE_HEIGHT, HALF];
    let base = block(-PLATE_SIXTEENTHS, 0, vec![]);
    let window = block(0, FULL, vec![connector(middle(FULL), POS_X, HOLE)]);
    let glass = block(HALF, FULL, vec![connector(middle(0), NEG_X, PIN)]);
    let mut scene = Scene::of(vec![base, window, glass]);
    let [stays, window, glass, building, neighbours_pin] = [0, 1, 2, 3, 4];
    for (owner, part, x) in [
        (stays, 0, 0),
        (window, 1, 0),
        (glass, 2, STUD_LDU),
        (building, 1, 10 * STUD_LDU),
        (neighbours_pin, 2, 11 * STUD_LDU),
    ] {
        let pose = LatticePose { x, ..ORIGIN };
        let part = PartKey(part);
        scene.stand(Placed { owner, part, pose });
    }
    let moved = |scene: &mut Scene, owners: &[i32]| {
        let items: Vec<CarryItem> = owners
            .iter()
            .map(|&owner| CarryItem::Model(owner))
            .collect();
        scene.carried(&items)
    };
    assert_eq!(moved(&mut scene, &[window, glass, building]), [0, 0, 1]);
    assert_eq!(moved(&mut scene, &[stays, window, glass]), [1, 1, 1]);
}
