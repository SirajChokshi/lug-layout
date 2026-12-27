use std::rc::Rc;

use brick_connect::{FaceSection, Mate, SnapShape, AXLE, CAP_FAR, CAP_ROOT, ROUND};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::solver::{ConnectionSolver, Placed, SolverConnector};
use brick_layout::units::{PLATE_SIXTEENTHS, SIXTEENTHS_PER_LDU, STUD_SIXTEENTHS};
use brick_layout::volume::{CellParts, LocalVolumes};
use brick_layout::{Block, FlatTop, Gender, LatticePose, PartKey, QuarterTurn, RestFaces};

use crate::random::Random;

pub const FULL: i32 = STUD_SIXTEENTHS;
pub const HALF: i32 = STUD_SIXTEENTHS / 2;
const RISE: i32 = 4 * SIXTEENTHS_PER_LDU;
pub const HOLE_HEIGHT: i32 = 6 * SIXTEENTHS_PER_LDU;

pub const POS_X: u8 = 0;
pub const NEG_X: u8 = 1;
pub const POS_Y: u8 = 2;
pub const NEG_Y: u8 = 3;

pub const STUD: u16 = 0;
pub const TUBE: u16 = 1;
pub const PIN: u16 = 2;
pub const HOLE: u16 = 3;
const LOW_STUD: u16 = 4;
const AXLE_STUD: u16 = 5;

pub struct Part {
    pub cells: Vec<PartCell>,
    pub connectors: Vec<SolverConnector>,
    pub ends: Vec<[i32; 2]>,
}

pub struct PartCell {
    pub cell: [i32; 2],
    pub boxes: Vec<[i32; 6]>,
    pub flat_top: Option<i32>,
}

#[derive(Clone, Copy)]
pub struct Face {
    pub at: [i32; 3],
    pub along: [i32; 3],
    pub gender: Gender,
    pub shape: u16,
}

pub fn shapes() -> [SnapShape; 6] {
    let shape = |caps, slide, code, length| {
        let section = FaceSection {
            code,
            size: 6.0,
            length,
        };
        SnapShape::new(caps, slide, None, &[section]).unwrap()
    };
    [
        shape(CAP_ROOT, false, ROUND, 4.0),
        shape(CAP_FAR, false, ROUND, 4.0),
        shape(0, true, ROUND, 20.0),
        shape(0, true, ROUND, 20.0),
        shape(CAP_ROOT, false, ROUND, 2.0),
        shape(CAP_ROOT, false, AXLE, 4.0),
    ]
}

pub fn round_rise(shape: u16) -> Option<i32> {
    match shape {
        STUD => Some(RISE),
        LOW_STUD => Some(RISE / 2),
        PIN => Some(20 * SIXTEENTHS_PER_LDU),
        _ => None,
    }
}

pub fn connector(origin: [i32; 3], axis: u8, shape: u16) -> SolverConnector {
    SolverConnector {
        origin,
        axis,
        gender: if matches!(shape, TUBE | HOLE) {
            Gender::Female
        } else {
            Gender::Male
        },
        source: 1,
        status: 0,
        instance: 0,
        shape,
    }
}

pub fn any_part(random: &mut Random) -> Part {
    if random.below(8) == 0 {
        return any_peg(random);
    }
    let long = random.below(8) == 0;
    let (from_x, from_z) = (random.among(&[-1, 0]), random.among(&[-1, 0]));
    let wide = random.among(if long { &[34] } else { &[1, 2, 2, 3] });
    let deep = random.among(if long { &[1] } else { &[1, 1, 2] });
    let bottom = random.among(&[0, 0, 0, 0, 0, RISE, -RISE, -RISE, RISE / 2]);
    let top = random.among(&[1, 1, 3]) * PLATE_SIXTEENTHS;
    let middle = bottom + (top - bottom) / 2;
    let [studded, hollow] = [0; 2].map(|_| random.among(&[0, 1, 5, 5, 6, 6]));
    let holed = random.below(3) == 0;
    let last_side = random.among(&[HOLE, HOLE, PIN]);
    let (mut cells, mut connectors) = (Vec::new(), Vec::new());
    for x in from_x..from_x + wide {
        let bare = long && (from_x + 2..from_x + wide - 2).contains(&x);
        for z in from_z..from_z + deep {
            let [at_x, at_z] = [x, z].map(|along| along * FULL + HALF);
            let [stud_x, tube_x] = [0; 2].map(|_| at_x - random.among(&[0, 0, 0, 0, 0, HALF]));
            let upright = !bare && random.below(6) < studded;
            if upright {
                let roots: &[i32] = match random.below(8) {
                    0 => &[middle],
                    1 => &[middle, top],
                    _ => &[top],
                };
                for &root in roots {
                    let shape = random.among(&[STUD, STUD, STUD, LOW_STUD, AXLE_STUD]);
                    connectors.push(connector([stud_x, root, at_z], POS_Y, shape));
                }
            }
            if !bare && random.below(6) < hollow {
                let entrances: &[i32] = match random.below(6) {
                    0 => &[middle - 1],
                    1 => &[middle],
                    2 => &[middle, bottom],
                    _ => &[bottom],
                };
                for &entrance in entrances {
                    connectors.push(connector([tube_x, entrance, at_z], NEG_Y, TUBE));
                }
            }
            if holed && !bare {
                let last = x + 1 == from_x + wide;
                let far = if last { last_side } else { HOLE };
                connectors.push(connector([at_x - HALF, HOLE_HEIGHT, at_z], NEG_X, HOLE));
                connectors.push(connector([at_x + HALF, HOLE_HEIGHT, at_z], POS_X, far));
            }
            let boxes = match random.below(8) {
                0 => vec![
                    [0, 0, 100, FULL, bottom, middle],
                    [220, 0, FULL, FULL, bottom, middle],
                    [0, 0, FULL, FULL, middle, top],
                ],
                1 => vec![[0, 100, FULL, 220, bottom, top]],
                2 => vec![],
                _ => vec![[0, 0, FULL, FULL, bottom, top]],
            };
            cells.push(PartCell {
                cell: [x, z],
                boxes,
                flat_top: (!upright && random.below(6) > 0).then_some(top),
            });
        }
    }
    let ends = match random.below(6) {
        0 => vec![[from_x * FULL, 0], [(from_x + wide) * FULL, 0]],
        _ => vec![],
    };
    Part {
        cells,
        connectors,
        ends,
    }
}

fn any_peg(random: &mut Random) -> Part {
    let collar = [FULL, HOLE_HEIGHT, HALF];
    let foot = [FULL, 0, random.among(&[0, HALF])];
    Part {
        cells: vec![PartCell {
            cell: [0, 0],
            boxes: vec![[0, 60, FULL, 260, 0, 2 * HOLE_HEIGHT]],
            flat_top: None,
        }],
        connectors: match random.below(4) {
            0 => vec![connector(foot, POS_Y, PIN)],
            1 => vec![connector(foot, NEG_Y, HOLE)],
            _ => vec![connector(collar, POS_X, PIN), connector(collar, NEG_X, PIN)],
        },
        ends: vec![],
    }
}

fn spun(turn: QuarterTurn, point: [i32; 2]) -> [i32; 2] {
    (0..turn.index()).fold(point, |[x, z], _| [z, -x])
}

pub fn posed(pose: LatticePose, local: [i32; 2]) -> [i32; 2] {
    let [x, z] = spun(pose.turn, local);
    [
        x + pose.x * SIXTEENTHS_PER_LDU,
        z + pose.z * SIXTEENTHS_PER_LDU,
    ]
}

pub fn faces(part: &Part, pose: LatticePose) -> Vec<Face> {
    let faces = part.connectors.iter().map(|c| {
        let [x, z] = posed(pose, [c.origin[0], c.origin[2]]);
        let along = if c.axis.is_multiple_of(2) { 1 } else { -1 };
        let [along_x, along_z] = spun(pose.turn, [if c.axis < POS_Y { along } else { 0 }, 0]);
        let along_y = if c.axis < POS_Y { 0 } else { along };
        Face {
            at: [x, c.origin[1] + pose.y_plates * PLATE_SIXTEENTHS, z],
            along: [along_x, along_y, along_z],
            gender: c.gender,
            shape: c.shape,
        }
    });
    faces.collect()
}

fn volumes_of(part: &Part) -> LocalVolumes {
    let count = part.cells.len();
    let boxes: Vec<[i32; 6]> = part.cells.iter().flat_map(|c| c.boxes.clone()).collect();
    let ends_at = part.cells.iter().scan(0, |at, cell| {
        *at += cell.boxes.len() as u32;
        Some(*at)
    });
    LocalVolumes {
        cell_x: part.cells.iter().map(|c| c.cell[0]).collect(),
        cell_z: part.cells.iter().map(|c| c.cell[1]).collect(),
        bottom_ldu: vec![0; count],
        top_ldu: part
            .cells
            .iter()
            .map(|c| i32::from(!c.boxes.is_empty()))
            .collect(),
        parts_at: (0..count as i32).collect(),
        parts: Rc::new(CellParts {
            start: std::iter::once(0).chain(ends_at).collect(),
            instance: vec![0; boxes.len()],
            cell_box: boxes.iter().map(|b| [b[0], b[1], b[2], b[3]]).collect(),
            height_box: boxes.iter().map(|b| [b[4], b[5]]).collect(),
            ..CellParts::default()
        }),
        turn: 0,
        sixteenths_up: 0,
    }
}

pub fn rests_of(parts: &[Part]) -> RestFaces {
    let mut rests = RestFaces::default();
    for (key, part) in (0..).map(PartKey).zip(parts) {
        let (mut tops, mut blocks) = (Vec::new(), Vec::new());
        for part_cell in &part.cells {
            let [cell_x, cell_z] = part_cell.cell;
            tops.extend(part_cell.flat_top.map(|top| FlatTop {
                cell_x,
                cell_z,
                top,
            }));
            blocks.extend(part_cell.boxes.iter().map(|b| Block {
                cell_x,
                cell_z,
                across: [b[0], b[1], b[2], b[3]],
                bottom: b[4],
                top: b[5],
            }));
        }
        rests.load(key, &tops, &blocks).unwrap();
    }
    rests
}

pub fn load(parts: &[Part], solver: &mut ConnectionSolver, bodies: &mut BodyWorld) {
    for (key, part) in (0..).zip(parts) {
        let (connectors, instances) = (&part.connectors, [0, part.connectors.len() as u32]);
        solver
            .load(PartKey(key), connectors, &instances, false, &shapes())
            .unwrap();
        bodies.load_volumes(key, volumes_of(part)).unwrap();
        let mut body = Body {
            volumes: key,
            ..Body::default()
        };
        body.technic.feature_start = vec![0];
        body.studs.line_start = vec![0];
        bodies.load_body(key, body).unwrap();
    }
}

pub fn part_of(parts: &[Part], placed: Placed) -> &Part {
    &parts[placed.part.0 as usize]
}

pub fn mates(
    parts: &[Part],
    shapes: &[SnapShape],
    held: Placed,
    others: &[Placed],
) -> Vec<(i32, bool)> {
    let meet = |own: &Face, theirs: &Face| {
        let apart = [0, 1, 2].map(|d| theirs.at[d] - own.at[d]);
        let offset: i32 = (0..3).map(|d| apart[d] * own.along[d]).sum();
        let [male, female] = match own.gender {
            Gender::Male => [own, theirs],
            _ => [theirs, own],
        }
        .map(|face| &shapes[usize::from(face.shape)]);
        own.gender != theirs.gender
            && theirs.along == own.along.map(|step| -step)
            && apart == own.along.map(|step| step * offset)
            && Mate::new(male, female).offsets().contains(offset)
    };
    let own = faces(part_of(parts, held), held.pose);
    let mut mates = Vec::new();
    for other in others {
        for theirs in faces(part_of(parts, *other), other.pose) {
            let meeting = own.iter().filter(|own| meet(own, &theirs));
            mates.extend(meeting.map(|own| (other.owner, own.along[1] <= 0)));
        }
    }
    mates
}

pub fn lies_on_studs(parts: &[Part], held: Placed, under: Placed) -> bool {
    let upward = faces(part_of(parts, under), under.pose);
    let upward = upward.iter().filter(|face| face.along[1] == 1);
    let studs: Vec<[i32; 3]> = upward
        .filter_map(|face| {
            let [x, y, z] = face.at;
            Some([x, y + round_rise(face.shape)?, z])
        })
        .collect();
    let part = part_of(parts, held);
    part.cells.iter().any(|PartCell { cell, boxes, .. }| {
        let corner = cell.map(|along| along * FULL);
        let lowest = |b: &&[i32; 6]| boxes.iter().all(|other| b[4] <= other[4]);
        let hollow = part.connectors.iter().any(|c| {
            c.axis == NEG_Y
                && (0..FULL).contains(&(c.origin[0] - corner[0]))
                && (0..FULL).contains(&(c.origin[2] - corner[1]))
                && boxes.iter().filter(lowest).any(|b| c.origin[1] < b[5])
        });
        let mut undersides = boxes.iter().filter(lowest);
        !hollow
            && undersides.any(|&[x0, z0, x1, z1, bottom, _]| {
                let a = posed(held.pose, [corner[0] + x0, corner[1] + z0]);
                let b = posed(held.pose, [corner[0] + x1, corner[1] + z1]);
                let bottom = held.pose.y_plates * PLATE_SIXTEENTHS + bottom;
                studs.iter().any(|&[x, top, z]| {
                    top == bottom && (x - a[0]) * (x - b[0]) <= 0 && (z - a[1]) * (z - b[1]) <= 0
                })
            })
    })
}
