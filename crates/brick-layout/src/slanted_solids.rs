use crate::mate_zones::SlantedJoint;
use crate::solid_contact::{Engagement, Matrix, SolidTable};
use crate::units::PLATE_LDU;
use crate::volume::VolumePose;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlantedPart {
    pub part: u32,
    pub matrix: Matrix,
}

fn lattice(pose: VolumePose) -> Matrix {
    let (c, s) = match pose.rot % 4 {
        0 => (1.0, 0.0),
        1 => (0.0, 1.0),
        2 => (-1.0, 0.0),
        _ => (0.0, -1.0),
    };
    [
        c,
        0.0,
        s,
        f64::from(pose.x),
        0.0,
        1.0,
        0.0,
        f64::from(pose.y_plates * PLATE_LDU),
        -s,
        0.0,
        c,
        f64::from(pose.z),
    ]
}

fn compose(outer: &Matrix, inner: &Matrix) -> Matrix {
    let mut out = [0.0; 12];
    for r in 0..3 {
        for c in 0..4 {
            let mut v = if c == 3 { outer[r * 4 + 3] } else { 0.0 };
            for k in 0..3 {
                v += outer[r * 4 + k] * inner[k * 4 + c];
            }
            out[r * 4 + c] = v;
        }
    }
    out
}

pub fn world_matrix(pose: VolumePose, part: &SlantedPart) -> Matrix {
    compose(&lattice(pose), &part.matrix)
}

pub fn pair_clear(
    solids: &mut SolidTable,
    held: &SlantedPart,
    held_pose: VolumePose,
    placed: &SlantedPart,
    placed_pose: VolumePose,
    engaged: Option<&SlantedJoint>,
) -> bool {
    let a = world_matrix(held_pose, held);
    let b = world_matrix(placed_pose, placed);
    let placed_lattice = lattice(placed_pose);
    let waiver = engaged.map(|joint| Engagement {
        at: [0, 1, 2].map(|r| {
            placed_lattice[r * 4] * joint.placed_local[0]
                + placed_lattice[r * 4 + 1] * joint.placed_local[1]
                + placed_lattice[r * 4 + 2] * joint.placed_local[2]
                + placed_lattice[r * 4 + 3]
        }),
        axis: joint.axis,
        radius: joint.radius,
        reach: joint.reach,
        held_male: joint.held_gender == 0,
    });
    if !solids.bounds_meet(held.part as usize, &a, placed.part as usize, &b) {
        return solids.holds(held.part as usize) && solids.holds(placed.part as usize);
    }
    solids.cross_waiving(
        held.part as usize,
        &a,
        placed.part as usize,
        &b,
        waiver.as_ref(),
    ) == Some(false)
}

pub struct SolidSide {
    pub parts: std::rc::Rc<Vec<SlantedPart>>,
    pub pose: VolumePose,
}

pub struct SolidScene {
    pub solids: std::rc::Rc<std::cell::RefCell<SolidTable>>,
    pub held: SolidSide,
    pub placed: Vec<(i32, SolidSide)>,
    pub engaged: Vec<(i32, i32, i32, SlantedJoint)>,
    pub known: std::collections::HashMap<(i32, i32, i32), bool>,
}

impl std::fmt::Debug for SolidScene {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SolidScene")
    }
}

impl SolidScene {
    pub fn clear(&mut self, owner: i32, own: i32, theirs: i32) -> bool {
        let key = (owner, own, theirs);
        if let Some(&known) = self.known.get(&key) {
            return known;
        }
        let clear = self.measure(owner, own, theirs);
        self.known.insert(key, clear);
        clear
    }

    fn measure(&self, owner: i32, own: i32, theirs: i32) -> bool {
        let Some(a) = usize::try_from(own)
            .ok()
            .and_then(|i| self.held.parts.get(i))
        else {
            return false;
        };
        let Some((_, side)) = self.placed.iter().find(|(o, _)| *o == owner) else {
            return false;
        };
        let Some(b) = usize::try_from(theirs).ok().and_then(|j| side.parts.get(j)) else {
            return false;
        };
        let engaged = self
            .engaged
            .iter()
            .find(|&&(o, i, j, _)| o == owner && i == own && j == theirs)
            .map(|(_, _, _, joint)| joint);
        pair_clear(
            &mut self.solids.borrow_mut(),
            a,
            self.held.pose,
            b,
            side.pose,
            engaged,
        )
    }
}
