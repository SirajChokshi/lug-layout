#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;
mod slow;

use std::cmp::Reverse;
use std::collections::BTreeMap;
use std::rc::Rc;

use brick_roads::{
    CellStatus, Heights, PlacedPose, Pose, RoadReport, RoadWorld, Side, TopBox, LIVE_VIEW,
    NAMED_PARTNERS,
};
use random::Random;
use slow::{Aim, Cell, Edge, EdgeCell, House, Kind, Met, Plate, Rect, HALF, LDU, STUD};

const SCENES: u64 = 350;
const EDITS: usize = 16;
const QUESTIONS: usize = 2;
const LOOSE: [usize; 2] = [0, 2];
const QUARTER: i64 = HALF / 2;
const TOPS: [i64; 3] = [8 * LDU, 16 * LDU, 12 * LDU];

fn any_cell(random: &mut Random, road: bool) -> Option<Cell> {
    let top = TOPS[0];
    let (stud, road) = if road {
        (
            random.among(&[None, None, None, None, Some(top - 4 * LDU)]),
            true,
        )
    } else {
        (
            random.among(&[Some(top), Some(top), Some(top), None]),
            false,
        )
    };
    let cell = Cell {
        top: Some(top),
        stud,
        road,
    };
    Some(cell)
}

fn any_kind(random: &mut Random, id: u32) -> Kind {
    let (columns, rows) = match random.below(12) {
        0 => (random.among(&[34, 40]), random.among(&[1, 2])),
        1 => (random.among(&[9, 13]), random.among(&[8, 10])),
        _ => (
            random.among(&[1, 2, 2, 3, 4]),
            random.among(&[1, 2, 3, 3, 5]),
        ),
    };
    let min = (
        random.among(&[0, -(columns / 2), -columns, 1]) * STUD,
        random.among(&[0, -(rows / 2)]) * STUD,
    );
    let mut lane = vec![true; rows as usize];
    let banded = random.below(3) > 0;
    if banded {
        let from = random.below(rows as usize);
        let wide = 1 + random.below(rows as usize - from);
        for (row, road) in lane.iter_mut().enumerate() {
            *road = (from..from + wide).contains(&row);
        }
    }
    let rough = random.among(&[0, 0, 0, 6, 3]);
    let raised = random.among(&TOPS);
    let mut cells: Vec<_> = (0..rows * columns)
        .map(|at| {
            let row = (at / columns) as usize;
            let cell = any_cell(random, lane[row]);
            let plain = cell.map(|cell| Cell {
                stud: if cell.road { None } else { cell.top },
                ..cell
            });
            if rough == 0 {
                return plain;
            }
            if random.below(rough) > 0 {
                return cell;
            }
            match random.below(5) {
                0 | 1 => None,
                2 => Some(Cell {
                    top: None,
                    stud: None,
                    road: false,
                }),
                3 => cell.map(|cell| Cell {
                    top: Some(raised),
                    stud: cell.stud.map(|_| raised),
                    road: cell.road && random.below(2) == 0,
                }),
                _ => any_cell(random, !lane[row]),
            }
        })
        .collect();
    cells[0] = cells[0].or(any_cell(random, true));
    Kind::new(id, min, columns, rows, cells)
}

fn any_boxes(random: &mut Random) -> Vec<TopBox> {
    (0..1 + random.below(3))
        .map(|_| {
            let mut span = || {
                let from =
                    random.among(&[-3, -2, -1, 0, 1]) * STUD + random.among(&[0, 0, 0, HALF]);
                (from, from + random.among(&[1, 2, 2, 4]) * HALF)
            };
            let ((min_x, max_x), (min_z, max_z)) = (span(), span());
            TopBox {
                min_x: min_x as f64,
                min_z: min_z as f64,
                max_x: max_x as f64,
                max_z: max_z as f64,
                rest_top: random.among(&[8.0, 8.0, 16.0, 24.0, 12.0]),
            }
        })
        .collect()
}

#[derive(Clone)]
struct View {
    handle: u32,
    plates: Vec<Plate>,
}

struct Scene<'a> {
    seed: u64,
    world: &'a mut RoadWorld,
    kinds: Vec<Rc<Kind>>,
    houses_made: Vec<Rc<Vec<TopBox>>>,
    plates: Vec<Plate>,
    houses: Vec<House>,
    views: Vec<View>,
    held: Option<Plate>,
    corner: (i64, i64),
    loose: usize,
    gone: Vec<i32>,
    next: i32,
}

fn placed_pose(house: &House) -> PlacedPose {
    let Rect { min, max } = house.bounds();
    PlacedPose {
        x: house.x as i32,
        z: house.z as i32,
        y_plates: house.y_plates as i32,
        rot: house.rot,
        min_x: min.0 as f64,
        max_x: max.0 as f64,
        min_z: min.1 as f64,
        max_z: max.1 as f64,
    }
}

fn pose_of(plate: &Plate) -> Pose {
    Pose {
        x: plate.x as i32,
        z: plate.z as i32,
        y_ldu: plate.y as i32,
        rot: plate.rot,
    }
}

fn edges_of(report: &RoadReport) -> Vec<EdgeCell> {
    let mut edges = Vec::new();
    for segment in &report.segments {
        let side = match segment.side {
            Side::MinX => 0,
            Side::MaxX => 1,
            Side::MinZ => 2,
            Side::MaxZ => 3,
        };
        let edge = match segment.status {
            CellStatus::Joined => Edge::Joined,
            CellStatus::Open => Edge::Open,
            CellStatus::Flush => Edge::Flush,
            CellStatus::Mismatch => Edge::Mismatch,
        };
        assert_eq!((segment.to - segment.from) % STUD, 0);
        let mut along = segment.from + HALF;
        while along < segment.to {
            edges.push((
                segment.placement,
                side,
                segment.line,
                along,
                segment.top_sixteenths,
                edge,
            ));
            along += STUD;
        }
    }
    edges.sort_unstable();
    edges
}

impl Scene<'_> {
    fn spot(&self, random: &mut Random) -> (i64, i64) {
        let mut along = |corner: i64| {
            let phase = if self.loose > 0 && random.below(self.loose) == 0 {
                random.among(&[HALF, HALF, QUARTER])
            } else {
                0
            };
            corner + (random.below(13) as i64 - 6) * STUD + phase
        };
        (along(self.corner.0), along(self.corner.1))
    }

    fn any_plate(&self, random: &mut Random, id: i32) -> Plate {
        let (x, z) = self.spot(random);
        Plate {
            id,
            x,
            z,
            y: random.among(&[0, 0, 0, 0, 8, 8, 4]),
            rot: random.below(4) as u8,
            kind: Rc::clone(&self.kinds[random.below(self.kinds.len())]),
        }
    }

    fn fresh_id(&mut self, random: &mut Random) -> i32 {
        if !self.gone.is_empty() && random.below(2) == 0 {
            return self.gone.swap_remove(random.below(self.gone.len()));
        }
        self.next += 1;
        self.next
    }

    fn stand(&mut self, house: House) {
        self.world
            .place(house.id, house.body, &placed_pose(&house))
            .unwrap();
        self.houses.push(house);
    }

    fn lay(&mut self, plate: Plate) {
        self.world
            .network_add(plate.id, &plate.kind.surface, &pose_of(&plate))
            .unwrap();
        self.stand(House {
            id: plate.id,
            x: plate.x,
            z: plate.z,
            y_plates: plate.y.div_euclid(8),
            rot: plate.rot,
            road: true,
            body: plate.kind.id,
            boxes: Rc::new(plate.kind.boxes()),
        });
        self.plates.push(plate);
    }

    fn touch(&mut self, house: &House) {
        let Rect { min, max } = house.bounds();
        let last = |ldu: i64| -(-ldu).div_euclid(STUD) - 1;
        self.world.network_touch(
            min.0.div_euclid(STUD) as i32,
            min.1.div_euclid(STUD) as i32,
            last(max.0) as i32,
            last(max.1) as i32,
        );
    }

    fn edit(&mut self, random: &mut Random) {
        match random.below(12) {
            0..5 => {
                let id = self.fresh_id(random);
                let plate = self.any_plate(random, id);
                self.lay(plate);
            }
            5 | 6 if !self.plates.is_empty() => {
                let plate = self.plates.remove(random.below(self.plates.len()));
                self.world.network_remove(plate.id).unwrap();
                assert!(self.world.unplace(plate.id));
                self.houses.retain(|house| house.id != plate.id);
                self.gone.push(plate.id);
                if random.below(3) == 0 {
                    self.gone.pop();
                    self.lay(plate);
                }
            }
            7 | 8 => {
                let (x, z) = self.spot(random);
                let made = random.below(self.houses_made.len());
                let house = House {
                    id: self.fresh_id(random),
                    x,
                    z,
                    y_plates: random.among(&[0, 0, 1]),
                    rot: random.below(4) as u8,
                    road: false,
                    body: made as u64,
                    boxes: Rc::clone(&self.houses_made[made]),
                };
                self.touch(&house);
                self.stand(house);
            }
            9 | 10 => {
                let buildings: Vec<usize> = (0..self.houses.len())
                    .filter(|&at| !self.houses[at].road)
                    .collect();
                if !buildings.is_empty() {
                    let house = self.houses.remove(random.among(&buildings));
                    assert!(self.world.unplace(house.id));
                    self.touch(&house);
                    self.gone.push(house.id);
                }
            }
            _ if random.below(3) == 0 => {
                self.world.network_clear();
                if random.below(3) == 0 {
                    for plate in self.plates.drain(..) {
                        assert!(self.world.unplace(plate.id));
                        self.houses.retain(|house| house.id != plate.id);
                        self.gone.push(plate.id);
                    }
                }
                for plate in &self.plates {
                    self.world
                        .network_add(plate.id, &plate.kind.surface, &pose_of(plate))
                        .unwrap();
                }
            }
            _ => {}
        }
    }

    fn look(&mut self, random: &mut Random) {
        if self.views.len() == 3 {
            let view = self.views.swap_remove(random.below(3));
            self.world.view_drop(view.handle);
        }
        let mut exempt: Vec<i32> = self.plates.iter().map(|plate| plate.id).collect();
        exempt.retain(|_| random.below(3) == 0);
        let carry = random.among(&[0.0, 100.0, 1280.0]);
        self.views.push(View {
            handle: self.world.view_new(&exempt, carry),
            plates: self
                .plates
                .iter()
                .filter(|plate| !exempt.contains(&plate.id))
                .cloned()
                .collect(),
        });
    }

    fn told(&self) -> String {
        let houses: Vec<&House> = self.houses.iter().filter(|house| !house.road).collect();
        format!("seed {}\n{:?}\n{houses:#?}", self.seed, self.plates)
    }

    fn compare_report(&mut self) {
        let report = self.world.network_report();
        let slow = slow::report(&self.plates, &self.houses);
        let edges = edges_of(&report);
        if edges != slow.edges {
            let extra: Vec<_> = edges.iter().filter(|e| !slow.edges.contains(e)).collect();
            let missing: Vec<_> = slow.edges.iter().filter(|e| !edges.contains(e)).collect();
            panic!("edges {extra:?} should be {missing:?} in {}", self.told());
        }
        assert_eq!(
            report.overlaps,
            slow.overlaps,
            "overlaps in {}",
            self.told()
        );
        let counts = [
            report.joined_cells,
            report.open_cells,
            report.flush_cells,
            report.mismatched_cells,
        ];
        assert_eq!(counts, slow.counts, "counts in {}", self.told());
        for (held, slow) in report.placement_cells.iter().zip(&slow.held) {
            assert!(
                slow.is_none_or(|slow| slow == *held),
                "cells {held:?} for {slow:?} in {}",
                self.told()
            );
        }
        for segment in &report.segments {
            let plate = self
                .plates
                .iter()
                .find(|plate| plate.id == segment.placement);
            let plate = plate.expect("a placed plate");
            let Rect { min, max } = plate.extent();
            let outer = match segment.side {
                Side::MinX => min.0,
                Side::MaxX => max.0,
                Side::MinZ => min.1,
                Side::MaxZ => max.1,
            };
            let ends = segment.line == outer && Some(segment.top_sixteenths) == plate.lowest_road();
            assert_eq!(self.world.ends_road(segment), ends, "{segment:?}");
        }
        let mut fresh = RoadWorld::new();
        for plate in &self.plates {
            let pose = pose_of(plate);
            fresh
                .network_add(plate.id, &plate.kind.surface, &pose)
                .unwrap();
        }
        for house in self.houses.iter().filter(|house| !house.road) {
            fresh.body(house.body, house.boxes.to_vec(), false).unwrap();
            fresh
                .place(house.id, house.body, &placed_pose(house))
                .unwrap();
        }
        assert_eq!(report, fresh.network_report(), "fresh {}", self.told());
    }

    fn ask(&mut self, random: &mut Random) {
        let picked = random.below(self.views.len() + 1);
        let (view, plates) = match self.views.get(picked) {
            Some(view) => (view.handle, view.plates.clone()),
            None => (LIVE_VIEW, self.plates.clone()),
        };
        let before = self.held.take().filter(|_| random.below(2) == 0);
        let mut held = before.unwrap_or_else(|| self.any_plate(random, -1));
        let surface = Rc::clone(&held.kind.surface);
        let (cx, cz) = self.spot(random);
        let cursor = (cx.div_euclid(STUD) * STUD, cz.div_euclid(STUD) * STUD);
        let aim = Aim {
            preferred: random.below(4) as u8,
            direction: random.among(&[1, -1]),
            turns: random.among(&[1, 1, 4]),
            cursor,
        };
        let fixed = random.below(3) == 0;
        let heights = if fixed {
            Heights::Fixed {
                y_ldu: held.y as i32,
            }
        } else {
            Heights::Resting { table_plates: 0 }
        };
        let mut found: Vec<_> = self
            .world
            .snaps(
                view,
                &surface,
                u32::from(aim.preferred),
                aim.direction,
                cursor.0 as i32,
                cursor.1 as i32,
                aim.turns,
                heights,
            )
            .unwrap()
            .to_vec();
        let expected = slow::snaps(&held.kind, &plates, aim, |x, z| {
            if fixed {
                held.y
            } else {
                8 * slow::resting(&self.houses, x, z, 0)
            }
        });
        let told = |only: &str| {
            let plates: Vec<_> = plates.iter().collect();
            format!(
                "{only} for {held:?} at {aim:?} among {plates:?} in {}",
                self.told()
            )
        };
        let mut ranks = Vec::new();
        for snap in &found {
            let at = (i64::from(snap.x), i64::from(snap.z), snap.rot);
            let slow = expected
                .iter()
                .find(|slow| (slow.x, slow.z, slow.rot) == at);
            let fit = slow.map(|slow| (slow.fit.met, slow.fit.joined, slow.fit.joined_road));
            let found = (snap.met_cells, snap.joined_cells, snap.joined_road_cells);
            assert_eq!(fit, Some(found), "{}", told("only fast"));
            ranks.push((
                Reverse(snap.joined_road_cells),
                slow.map(|slow| slow.squared),
            ));
        }
        assert_eq!(
            found.len(),
            expected.len(),
            "{expected:?} {}",
            told("only slow")
        );
        assert!(ranks.is_sorted(), "{found:?}");
        if !found.is_empty() && random.below(2) == 0 {
            let snap = found.swap_remove(random.below(found.len()));
            (held.x, held.z, held.rot) = (i64::from(snap.x), i64::from(snap.z), snap.rot);
            if !fixed {
                held.y = 8 * slow::resting(&self.houses, held.x, held.z, 0);
            }
        }
        let pose = pose_of(&held);
        let fit = self.world.fit(view, &surface, &pose).unwrap();
        let expected = slow::fit(&held, &plates);
        let fit = slow::Fit {
            met: fit.met_cells,
            equal: fit.equal_cells,
            joined: fit.joined_cells,
            joined_road: fit.joined_road_cells,
            mismatched: fit.mismatched_cells,
            overlapping: fit.overlapping_cells,
        };
        assert_eq!(fit, expected, "{held:?} among {plates:?}");
        let enough = random.among(&[1, 3, u32::MAX]);
        let overlap = self.world.overlap(view, &surface, &pose, enough).unwrap();
        let expected = slow::road_on_road(&held, &plates);
        assert_eq!(
            overlap,
            expected.min(enough),
            "overlap of {held:?} among {plates:?}"
        );
        self.compare_meeting(view, &held, &plates);
        self.held = Some(held);
        let (x, z) = self.spot(random);
        assert_eq!(
            i64::from(self.world.resting_y_plates(x as i32, z as i32, 0)),
            slow::resting(&self.houses, x, z, 0),
            "resting at {x}, {z} in {}",
            self.told()
        );
    }

    fn compare_meeting(&mut self, view: u32, held: &Plate, plates: &[Plate]) {
        let told = self.told();
        let (expected, tied) = slow::meeting(held, plates, &self.houses);
        let meeting = self
            .world
            .describe(view, &held.kind.surface, &pose_of(held), true)
            .unwrap();
        if tied || expected.len() > NAMED_PARTNERS {
            return;
        }
        let mut found = BTreeMap::new();
        for row in 0..meeting.rows {
            let slow = expected.get(&meeting.partner[row]);
            let even = |steps: &[f64]| steps.iter().all(|rise| *rise == steps[0]);
            let steps = slow.map_or(&[][..], |met| &met.steps);
            let stepped = meeting.stepped[row] as usize;
            let rise = f64::from(meeting.step_sixteenths[row]);
            let same = stepped == steps.len()
                && (stepped == 0
                    || meeting.uneven_steps[row] != even(steps) && steps.contains(&rise));
            let met = Met {
                continues: meeting.continues[row],
                level: meeting.level[row],
                mismatched: meeting.mismatched[row],
                ends: meeting.ends[row],
                steps: if same { steps.to_vec() } else { vec![f64::NAN] },
            };
            found.insert(meeting.partner[row], met);
        }
        assert_eq!(found, expected, "{held:?} among {plates:?} in {told}");
    }
}

fn play(seed: u64, world: &mut RoadWorld) {
    let mut random = Random(seed);
    let kinds: Vec<Rc<Kind>> = (0..4)
        .map(|at| Rc::new(any_kind(&mut random, 4 * seed as u32 + at)))
        .collect();
    let houses_made: Vec<Rc<Vec<TopBox>>> =
        (0..3).map(|_| Rc::new(any_boxes(&mut random))).collect();
    for kind in &kinds {
        world.body(kind.id, kind.boxes(), true).unwrap();
    }
    for (at, boxes) in houses_made.iter().enumerate() {
        world.body(at as u64, boxes.to_vec(), false).unwrap();
    }
    let corner = (
        random.among(&[0, 640, -640, 1280, -1900]),
        random.among(&[0, 640, -640, -1280, 300]),
    );
    let mut scene = Scene {
        seed,
        world,
        kinds,
        houses_made,
        plates: Vec::new(),
        houses: Vec::new(),
        views: Vec::new(),
        held: None,
        corner,
        loose: random.among(&LOOSE),
        gone: Vec::new(),
        next: 0,
    };
    for _ in 0..3 {
        let id = scene.fresh_id(&mut random);
        let plate = scene.any_plate(&mut random, id);
        scene.lay(plate);
    }
    for _ in 0..EDITS {
        scene.edit(&mut random);
        if random.below(4) == 0 {
            scene.look(&mut random);
        }
        scene.compare_report();
        for _ in 0..QUESTIONS {
            scene.ask(&mut random);
        }
    }
    let Scene { views, .. } = scene;
    for view in views {
        world.view_drop(view.handle);
    }
    world.network_clear();
    world.unplace_all();
}

#[test]
fn a_road_world_kept_through_every_edit_answers_as_reading_every_cell_of_every_plate_does() {
    let mut world = RoadWorld::new();
    for seed in 0..SCENES {
        play(seed, &mut world);
    }
}
