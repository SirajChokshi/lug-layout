use rustc_hash::FxHashSet;

use brick_connect::{SnapShape, ROUND};

use crate::axis::Axis;
use crate::face::Gender;
use crate::pose::LatticePose;
use crate::solver::SolverConnector;
use crate::units::{SIXTEENTHS_PER_LDU, STUD_LDU};
use crate::volume::LocalVolumes;

const CELL: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StudTop {
    x: i32,
    z: i32,
    top: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Underside {
    x0: i32,
    z0: i32,
    x1: i32,
    z1: i32,
    bottom: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StudSurface {
    studs: Vec<StudTop>,
    receptors: Vec<[i32; 3]>,
}

fn stud_rise(shape: &SnapShape) -> Option<i32> {
    let first = shape.sections().next()?;
    if first.code != ROUND {
        return None;
    }
    i32::try_from(brick_math::identify::sixteenths(shape.length())?)
        .ok()
        .filter(|&rise| rise > 0)
}

impl StudSurface {
    pub fn of(connectors: &[SolverConnector], shapes: &[SnapShape]) -> Self {
        let mut surface = Self::default();
        for c in connectors {
            match (c.gender, Axis::from_code(c.axis)) {
                (Gender::Male, Some(Axis::PosY)) => {
                    let Some(rise) = shapes.get(usize::from(c.shape)).and_then(stud_rise) else {
                        continue;
                    };
                    if let Some(top) = c.origin[1].checked_add(rise) {
                        surface.studs.push(StudTop {
                            x: c.origin[0],
                            z: c.origin[2],
                            top,
                        });
                    }
                }
                (Gender::Female, Some(Axis::NegY)) => surface.receptors.push(c.origin),
                _ => {}
            }
        }
        surface
            .studs
            .sort_unstable_by_key(|stud| cell_of(stud.x, stud.z));
        surface
            .receptors
            .sort_unstable_by_key(|&[x, _, z]| (x.div_euclid(CELL), z.div_euclid(CELL)));
        surface
    }

    pub fn stud_count(&self) -> usize {
        self.studs.len()
    }

    fn studs_in(&self, cell: (i32, i32)) -> &[StudTop] {
        let from = self
            .studs
            .partition_point(|stud| cell_of(stud.x, stud.z) < cell);
        let len = self.studs[from..]
            .iter()
            .take_while(|stud| cell_of(stud.x, stud.z) == cell)
            .count();
        &self.studs[from..from + len]
    }

    fn holds_face(&self, pose: LatticePose, face: &Underside) -> bool {
        let Some((ox, oy, oz)) = pose.origin_sixteenths() else {
            return false;
        };
        let (cos, sin) = (pose.turn.cos(), pose.turn.sin());
        let back = |x: i32, z: i32| {
            let (dx, dz) = (x - ox, z - oz);
            (cos * dx - sin * dz, sin * dx + cos * dz)
        };
        let (ax, az) = back(face.x0, face.z0);
        let (bx, bz) = back(face.x1, face.z1);
        let (low_x, low_z) = cell_of(ax.min(bx), az.min(bz));
        let (high_x, high_z) = cell_of(ax.max(bx), az.max(bz));
        (low_x..=high_x).any(|cx| {
            (low_z..=high_z).any(|cz| {
                self.studs_in((cx, cz)).iter().any(|stud| {
                    if stud.top.checked_add(oy) != Some(face.bottom) {
                        return false;
                    }
                    let (x, z) = pose.turn.rotate(stud.x, stud.z);
                    let (x, z) = (x + ox, z + oz);
                    face.x0 <= x && x <= face.x1 && face.z0 <= z && z <= face.z1
                })
            })
        })
    }

    fn receptor_in(&self, ox: i32, oz: i32, up_to: i32) -> bool {
        let key = (ox.div_euclid(CELL), oz.div_euclid(CELL));
        let at = self
            .receptors
            .partition_point(|&[x, _, z]| (x.div_euclid(CELL), z.div_euclid(CELL)) < key);
        self.receptors[at..]
            .iter()
            .take_while(|&&[x, _, z]| (x.div_euclid(CELL), z.div_euclid(CELL)) == key)
            .any(|&[_, y, _]| y <= up_to)
    }
}

fn cell_of(x: i32, z: i32) -> (i32, i32) {
    (x.div_euclid(CELL), z.div_euclid(CELL))
}

pub trait StudWorld {
    fn owners_over(&self, low: [i32; 2], high: [i32; 2], out: &mut Vec<i32>);
    fn surface_of(&self, owner: i32) -> Option<(&StudSurface, LatticePose)>;
}

#[derive(Debug, Default)]
pub struct StudRest {
    faces: Vec<Underside>,
    owners: Vec<i32>,
    seen: FxHashSet<i32>,
}

impl StudRest {
    fn gather_faces(&mut self, surface: &StudSurface, volumes: &LocalVolumes, pose: LatticePose) {
        self.faces.clear();
        let up = volumes.sixteenths_up;
        let parts = &volumes.parts;
        for cell in 0..volumes.count() {
            let Ok(group) = usize::try_from(volumes.parts_at[cell]) else {
                continue;
            };
            let (Some(&from), Some(&to)) = (parts.start.get(group), parts.start.get(group + 1))
            else {
                continue;
            };
            let range = from as usize..to as usize;
            let Some(bottom) = range.clone().map(|p| parts.height_box[p][0]).min() else {
                continue;
            };
            let ox = volumes.cell_x[cell] * CELL;
            let oz = volumes.cell_z[cell] * CELL;
            let lowest_top = range
                .clone()
                .filter(|&p| parts.height_box[p][0] == bottom)
                .map(|p| parts.height_box[p][1])
                .max()
                .unwrap_or(bottom);
            if surface.receptor_in(ox, oz, lowest_top + up - 1) {
                continue;
            }
            for p in range {
                let [x0, z0, x1, z1] = parts.cell_box[p];
                if parts.height_box[p][0] != bottom || x1 <= x0 || z1 <= z0 {
                    continue;
                }
                let (Some((ax, world_bottom, az)), Some((bx, _, bz))) = (
                    pose.place((ox + x0, bottom + up, oz + z0)),
                    pose.place((ox + x1, bottom + up, oz + z1)),
                ) else {
                    continue;
                };
                self.faces.push(Underside {
                    x0: ax.min(bx),
                    z0: az.min(bz),
                    x1: ax.max(bx),
                    z1: az.max(bz),
                    bottom: world_bottom,
                });
            }
        }
    }

    pub fn holders(
        &mut self,
        world: &dyn StudWorld,
        owner: i32,
        held: (&StudSurface, &LocalVolumes, LatticePose),
        out: &mut Vec<i32>,
    ) {
        out.clear();
        self.seen.clear();
        self.owners.clear();
        let (surface, volumes, pose) = held;
        self.gather_faces(surface, volumes, pose);
        let Some(first) = self.faces.first() else {
            return;
        };
        let bounds = self.faces.iter().fold(*first, |b, f| Underside {
            x0: b.x0.min(f.x0),
            z0: b.z0.min(f.z0),
            x1: b.x1.max(f.x1),
            z1: b.z1.max(f.z1),
            bottom: 0,
        });
        world.owners_over(
            [bounds.x0, bounds.z0],
            [bounds.x1, bounds.z1],
            &mut self.owners,
        );
        for &other in &self.owners {
            if other == owner {
                continue;
            }
            let Some((theirs, their_pose)) = world.surface_of(other) else {
                continue;
            };
            if self
                .faces
                .iter()
                .any(|face| theirs.holds_face(their_pose, face))
                && self.seen.insert(other)
            {
                out.push(other);
            }
        }
        out.sort_unstable();
    }
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use brick_connect::FaceSection;

    use super::*;
    use crate::turn::QuarterTurn;
    use crate::units::PLATE_SIXTEENTHS;
    use crate::volume::CellParts;

    const RISE: i32 = 64;

    fn shapes() -> Vec<SnapShape> {
        let section = |code, length| FaceSection {
            code,
            size: 6.0,
            length,
        };
        vec![
            SnapShape::new(0, false, None, &[section(ROUND, 4.0)]).unwrap(),
            SnapShape::new(0, false, None, &[section(ROUND, 2.0)]).unwrap(),
        ]
    }

    fn slab(cells: i32, bottom: i32) -> LocalVolumes {
        let mut volumes = LocalVolumes {
            cell_x: Vec::new(),
            cell_z: Vec::new(),
            bottom_ldu: Vec::new(),
            top_ldu: Vec::new(),
            parts_at: Vec::new(),
            parts: Rc::new(CellParts::default()),
            turn: 0,
            sixteenths_up: 0,
        };
        let mut parts = CellParts {
            start: vec![0],
            ..CellParts::default()
        };
        for z in 0..cells {
            for x in 0..cells {
                volumes.cell_x.push(x);
                volumes.cell_z.push(z);
                volumes.bottom_ldu.push(0);
                volumes.top_ldu.push(0);
                volumes.parts_at.push(parts.start.len() as i32 - 1);
                parts.instance.push(0);
                parts.cell_box.push([0, 0, CELL, CELL]);
                parts.height_box.push([bottom, bottom + PLATE_SIXTEENTHS]);
                parts.start.push(parts.instance.len() as u32);
            }
        }
        volumes.parts = Rc::new(parts);
        volumes
    }

    fn connector(origin: [i32; 3], axis: Axis, gender: Gender, shape: u16) -> SolverConnector {
        SolverConnector {
            origin,
            axis: axis.code(),
            gender,
            source: 1,
            status: 0,
            instance: 0,
            shape,
        }
    }

    fn deck(cells: i32, shape: u16) -> StudSurface {
        let mut all = Vec::new();
        for z in 0..cells {
            for x in 0..cells {
                all.push(connector(
                    [x * CELL + CELL / 2, 0, z * CELL + CELL / 2],
                    Axis::PosY,
                    Gender::Male,
                    shape,
                ));
            }
        }
        StudSurface::of(&all, &shapes())
    }

    struct OneDeck<'a>(Option<(&'a StudSurface, LatticePose)>);

    impl StudWorld for OneDeck<'_> {
        fn owners_over(&self, _low: [i32; 2], _high: [i32; 2], out: &mut Vec<i32>) {
            if self.0.is_some() {
                out.push(7);
            }
        }

        fn surface_of(&self, _owner: i32) -> Option<(&StudSurface, LatticePose)> {
            self.0
        }
    }

    fn holders(
        lid: &StudSurface,
        lid_bottom: i32,
        x: i32,
        plates: i32,
        deck: &StudSurface,
    ) -> Vec<i32> {
        let mut out = Vec::new();
        let level = LatticePose::new(0, 0, 0, QuarterTurn::R0);
        let above = LatticePose::new(x, 0, plates, QuarterTurn::R0);
        let world = OneDeck(Some((deck, level)));
        StudRest::default().holders(&world, 8, (lid, &slab(1, lid_bottom), above), &mut out);
        out
    }

    #[test]
    fn each_stud_rises_by_its_own_snap_length() {
        let flat = StudSurface::default();
        assert_eq!(holders(&flat, -RISE, 0, 1, &deck(4, 0)), vec![7]);
        assert_eq!(holders(&flat, -RISE, 0, 1, &deck(4, 1)), vec![]);
        assert_eq!(holders(&flat, RISE / 2, 0, 0, &deck(4, 1)), vec![7]);
    }

    #[test]
    fn a_flat_underside_lies_on_stud_tops_off_the_grid_on_both_sides() {
        let flat = StudSurface::default();
        let edge = 3 * STUD_LDU;
        let deck = deck(4, 0);
        assert_eq!(holders(&flat, -RISE, edge + 10, 1, &deck), vec![7]);
        assert_eq!(holders(&flat, -RISE, -10, 1, &deck), vec![7]);
        assert_eq!(holders(&flat, -RISE, edge + 11, 1, &deck), vec![]);
        assert_eq!(holders(&flat, -RISE, -11, 1, &deck), vec![]);
        assert_eq!(holders(&flat, -RISE, 0, 2, &deck), vec![]);
    }

    #[test]
    fn an_anti_stud_at_the_underside_is_no_flat_underside() {
        let lid = StudSurface::of(
            &[connector(
                [CELL / 2, -RISE, CELL / 2],
                Axis::NegY,
                Gender::Female,
                0,
            )],
            &shapes(),
        );
        assert_eq!(lid.stud_count(), 0);
        assert_eq!(holders(&lid, -RISE, 0, 1, &deck(4, 0)), vec![]);
    }

    #[test]
    fn a_recessed_anti_stud_is_no_flat_underside() {
        let lid = StudSurface::of(
            &[connector(
                [CELL / 2, -RISE + PLATE_SIXTEENTHS / 2, CELL / 2],
                Axis::NegY,
                Gender::Female,
                0,
            )],
            &shapes(),
        );
        assert_eq!(holders(&lid, -RISE, 0, 1, &deck(4, 0)), vec![]);
    }

    #[test]
    fn a_removed_deck_holds_nothing() {
        let mut out = Vec::new();
        let above = LatticePose::new(0, 0, 1, QuarterTurn::R0);
        StudRest::default().holders(
            &OneDeck(None),
            8,
            (&StudSurface::default(), &slab(1, -RISE), above),
            &mut out,
        );
        assert!(out.is_empty());
    }

    #[test]
    fn a_turned_deck_holds_a_lid_on_its_stud_tops() {
        let deck = deck(2, 0);
        let turned = LatticePose::new(0, 0, 0, QuarterTurn::R90);
        let world = OneDeck(Some((&deck, turned)));
        let mut out = Vec::new();
        let above = LatticePose::new(0, -20, 1, QuarterTurn::R0);
        StudRest::default().holders(
            &world,
            8,
            (&StudSurface::default(), &slab(1, -RISE), above),
            &mut out,
        );
        assert_eq!(out, vec![7]);
    }
}
