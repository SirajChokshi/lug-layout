use std::collections::{HashMap, HashSet};

use crate::lattice::{downward, AxisPose, LatticeInstance, LatticeReceptor};
use brick_connect::{FaceSection, Mate, ShapeError, SnapShape, CAP_ROOT, ROUND};
use brick_math::affine::Vec3;
use brick_math::identify::sixteenths;
use brick_math::units::SIXTEENTHS_PER_LDU;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StudShape {
    pub height: f64,
    pub radius: f64,
    pub inscribed_radius: f64,
}

const SEATED_OFFSET_SIXTEENTHS: i32 = 0;
const ROOTED_ON_THE_FLOOR: u8 = CAP_ROOT;
const FIXED: bool = false;
const UNGROUPED: Option<&str> = None;

fn root_of(stud_root: Vec3) -> Option<[i64; 3]> {
    match stud_root.map(sixteenths) {
        [Some(x), Some(y), Some(z)] => Some([x, y, z]),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct StudFit {
    stud: SnapShape,
}

impl StudFit {
    pub fn measured(stud: &StudShape) -> Result<StudFit, ShapeError> {
        let section = FaceSection {
            code: ROUND,
            size: stud.radius,
            length: stud.height,
        };
        let stud = SnapShape::new(ROOTED_ON_THE_FLOOR, FIXED, UNGROUPED, &[section])?;
        Ok(StudFit { stud })
    }

    pub fn admits(&self, receptor: &SnapShape) -> bool {
        Mate::new(&self.stud, receptor)
            .offsets()
            .contains(SEATED_OFFSET_SIXTEENTHS)
    }

    pub fn seated(&self, receptors: &[LatticeReceptor]) -> Vec<AxisPose> {
        receptors
            .iter()
            .filter(|receptor| self.admits(&receptor.shape))
            .map(|receptor| receptor.pose)
            .collect()
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ReceptorSeats {
    seats: HashSet<(usize, [i64; 3])>,
    holders: HashMap<[i64; 3], Vec<usize>>,
    roots: HashSet<[i64; 3]>,
    takes_studs: bool,
}

impl ReceptorSeats {
    pub fn of(instances: &[LatticeInstance]) -> ReceptorSeats {
        let taken: Vec<(usize, Vec3)> = instances
            .iter()
            .enumerate()
            .flat_map(|(index, instance)| {
                instance
                    .receptors
                    .iter()
                    .filter(|receptor| downward(instance.matrix.rotate(receptor.axis)))
                    .map(move |receptor| (index, instance.matrix.apply(receptor.origin)))
            })
            .collect();
        let seats = taken
            .iter()
            .filter_map(|&(index, at)| {
                let [x, y, z] = at.map(sixteenths);
                Some((index, [x?, y?, z?]))
            })
            .collect::<HashSet<_>>();
        let roots = seats.iter().map(|&(_, root)| root).collect();
        let mut holders: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
        for &(index, root) in &seats {
            holders.entry(root).or_default().push(index);
        }
        for held in holders.values_mut() {
            held.sort_unstable();
        }
        ReceptorSeats {
            seats,
            holders,
            roots,
            takes_studs: !taken.is_empty(),
        }
    }

    pub fn holding(&self, stud_root: Vec3) -> impl Iterator<Item = usize> + '_ {
        root_of(stud_root)
            .and_then(|root| self.holders.get(&root))
            .into_iter()
            .flatten()
            .copied()
    }

    pub fn roots_at(&self, y: f64) -> impl Iterator<Item = Vec3> + '_ {
        let level = sixteenths(y);
        self.holders
            .keys()
            .filter(move |root| Some(root[1]) == level)
            .map(|root| root.map(|step| step as f64 / f64::from(SIXTEENTHS_PER_LDU)))
    }

    pub fn takes_studs(&self) -> bool {
        self.takes_studs
    }

    pub fn taken(&self, stud_root: Vec3) -> bool {
        match stud_root.map(sixteenths) {
            [Some(x), Some(y), Some(z)] => self.roots.contains(&[x, y, z]),
            _ => false,
        }
    }

    pub fn seats(&self, instance: usize, stud_root: Vec3) -> bool {
        match stud_root.map(sixteenths) {
            [Some(x), Some(y), Some(z)] => self.seats.contains(&(instance, [x, y, z])),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::CAP_FAR;

    fn measured(radius: f64, height: f64) -> StudFit {
        StudFit::measured(&StudShape {
            height,
            radius,
            inscribed_radius: radius,
        })
        .expect("a measured stud reads")
    }

    fn blind_cavity(radius: f64, depth: f64) -> SnapShape {
        let section = FaceSection {
            code: ROUND,
            size: radius,
            length: depth,
        };
        SnapShape::new(CAP_FAR, false, None, &[section]).expect("a cavity reads")
    }

    #[test]
    fn the_measured_stud_seats_in_a_cavity_of_its_radius_at_least_as_deep_as_it_is_tall() {
        assert!(measured(6.0, 4.0).admits(&blind_cavity(6.0, 4.0)));
        assert!(measured(6.0, 4.0).admits(&blind_cavity(6.0, 20.0)));
        assert!(!measured(6.0, 5.0).admits(&blind_cavity(6.0, 4.0)));
        assert!(!measured(4.0, 4.0).admits(&blind_cavity(6.0, 4.0)));
        assert!(!measured(8.0, 4.0).admits(&blind_cavity(6.0, 4.0)));
    }
}
