use rustc_hash::FxHashMap;

use crate::units::{STUD_LDU, STUD_SIXTEENTHS};
use crate::volume::{CellBox, Exemptions, PosedCells, VolumeIndex};

const SIDES: [Side; 4] = [
    Side { axis: 0, sign: 1 },
    Side { axis: 0, sign: -1 },
    Side { axis: 1, sign: 1 },
    Side { axis: 1, sign: -1 },
];
const SCAN_MARGIN_CELLS: i32 = 2;

#[derive(Debug, Clone, Copy)]
struct Side {
    axis: usize,
    sign: i32,
}

impl Side {
    fn along(self) -> usize {
        1 - self.axis
    }

    fn outward(self, plan: [i32; 4]) -> i32 {
        if self.sign > 0 {
            plan[self.axis + 2]
        } else {
            -plan[self.axis]
        }
    }

    fn inward(self, plan: [i32; 4]) -> i32 {
        if self.sign > 0 {
            plan[self.axis]
        } else {
            -plan[self.axis + 2]
        }
    }

    fn step(self) -> (i32, i32) {
        if self.axis == 0 {
            (self.sign, 0)
        } else {
            (0, self.sign)
        }
    }

    fn opposite(self) -> usize {
        match (self.axis, self.sign) {
            (0, 1) => 1,
            (0, _) => 0,
            (_, 1) => 3,
            _ => 2,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Footing {
    plan: [i32; 4],
    bottom: i32,
    top: i32,
}

#[derive(Debug, Clone, Copy)]
struct Face {
    owner: i32,
    side: usize,
    plane: i32,
    from: i32,
    to: i32,
    bottom: i32,
    top: i32,
    run_from: i32,
    run_to: i32,
    run: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlushPose {
    pub dx: i32,
    pub dz: i32,
    corners: u32,
    reach: i64,
    contact: i64,
}

impl FlushPose {
    fn order(&self) -> (bool, i64, u32, i64, i32, i32) {
        (
            self.corners == 0,
            self.reach,
            u32::MAX - self.corners,
            -self.contact,
            self.dx,
            self.dz,
        )
    }
}

fn overlaps(a0: i32, a1: i32, b0: i32, b1: i32) -> bool {
    a0.max(b0) < a1.min(b1)
}

#[derive(Default)]
pub struct SideFlush {
    held: FxHashMap<(i32, i32), Footing>,
    placed: FxHashMap<(i32, i32, i32), Footing>,
    held_faces: Vec<Face>,
    placed_faces: Vec<Face>,
    planes: FxHashMap<(usize, i32), (u32, u32)>,
    held_boxes: Vec<CellBox>,
    placed_boxes: Vec<(i32, i32, i32, CellBox)>,
    corner_runs: Vec<(u32, u32)>,
    owner_lowest: FxHashMap<i32, i32>,
    pub ranked: Vec<FlushPose>,
}

impl SideFlush {
    pub fn rank(
        &mut self,
        index: &VolumeIndex,
        held: &PosedCells,
        exemptions: &Exemptions,
        reach: i32,
        radius_squared: f64,
    ) {
        self.ranked.clear();
        self.gather_held(held);
        if self.held.is_empty() {
            return;
        }
        self.gather_placed(index, exemptions, reach + SCAN_MARGIN_CELLS);
        if self.placed.is_empty() {
            return;
        }
        self.find_faces();
        self.index_planes();
        for dx in -reach..=reach {
            for dz in -reach..=reach {
                let (x, z) = (dx * STUD_LDU, dz * STUD_LDU);
                let distance = i64::from(x) * i64::from(x) + i64::from(z) * i64::from(z);
                if distance as f64 > radius_squared {
                    continue;
                }
                let (corners, contact) =
                    self.contact_at(dx * STUD_SIXTEENTHS, dz * STUD_SIXTEENTHS);
                if contact > 0 {
                    self.ranked.push(FlushPose {
                        dx: x,
                        dz: z,
                        corners,
                        reach: distance,
                        contact,
                    });
                }
            }
        }
        self.ranked.sort_unstable_by_key(FlushPose::order);
    }

    fn gather_held(&mut self, held: &PosedCells) {
        self.held.clear();
        self.held_boxes.clear();
        let mut lowest = i32::MAX;
        for c in occupied(held) {
            held.cell_boxes(c, |b| {
                lowest = lowest.min(b.bottom);
                self.held_boxes.push(b);
            });
        }
        let mut boxes = self.held_boxes.iter();
        for c in occupied(held) {
            let key = (held.cell_x[c], held.cell_z[c]);
            let mut footing: Option<Footing> = None;
            held.cell_boxes(c, |_| {
                if let Some(&b) = boxes.next().filter(|b| b.bottom == lowest) {
                    footing = Some(merged(footing, b));
                }
            });
            if let Some(footing) = footing {
                match self.held.get_mut(&key) {
                    Some(kept) => *kept = union(*kept, footing),
                    None => {
                        self.held.insert(key, footing);
                    }
                }
            }
        }
    }

    fn gather_placed(&mut self, index: &VolumeIndex, exemptions: &Exemptions, margin: i32) {
        self.placed.clear();
        self.placed_boxes.clear();
        let (mut x0, mut z0, mut x1, mut z1) = (i32::MAX, i32::MAX, i32::MIN, i32::MIN);
        let mut held_bottom = i32::MAX;
        let mut held_top = i32::MIN;
        for (&(x, z), footing) in &self.held {
            x0 = x0.min(x);
            z0 = z0.min(z);
            x1 = x1.max(x);
            z1 = z1.max(z);
            held_bottom = held_bottom.min(footing.bottom);
            held_top = held_top.max(footing.top);
        }
        for x in x0 - margin..=x1 + margin {
            for z in z0 - margin..=z1 + margin {
                index.cell_boxes_at(x, z, |owner, b| {
                    if !exemptions.bystands(owner) {
                        self.placed_boxes.push((owner, x, z, b));
                    }
                });
            }
        }
        let owner_lowest = &mut self.owner_lowest;
        owner_lowest.clear();
        for &(owner, _, _, b) in &self.placed_boxes {
            owner_lowest
                .entry(owner)
                .and_modify(|o| *o = (*o).min(b.bottom))
                .or_insert(b.bottom);
        }
        for &(owner, x, z, b) in &self.placed_boxes {
            let Some(&low) = owner_lowest.get(&owner) else {
                continue;
            };
            if b.bottom != low || !overlaps(b.bottom, b.top, held_bottom, held_top) {
                continue;
            }
            self.placed
                .entry((owner, x, z))
                .and_modify(|kept| *kept = merged(Some(*kept), b))
                .or_insert(merged(None, b));
        }
    }

    fn find_faces(&mut self) {
        self.held_faces.clear();
        self.placed_faces.clear();
        for (&(x, z), &footing) in &self.held {
            for (s, side) in SIDES.iter().enumerate() {
                let (sx, sz) = side.step();
                let next = self.held.get(&(x + sx, z + sz));
                exposed(0, s, footing, next.copied(), &mut self.held_faces);
            }
        }
        for (&(owner, x, z), &footing) in &self.placed {
            for (s, side) in SIDES.iter().enumerate() {
                let (sx, sz) = side.step();
                let next = self.placed.get(&(owner, x + sx, z + sz));
                exposed(owner, s, footing, next.copied(), &mut self.placed_faces);
            }
        }
        join_runs(&mut self.held_faces);
        join_runs(&mut self.placed_faces);
    }

    fn index_planes(&mut self) {
        self.planes.clear();
        let mut start = 0;
        while start < self.placed_faces.len() {
            let first = self.placed_faces[start];
            let mut end = start + 1;
            while end < self.placed_faces.len()
                && self.placed_faces[end].side == first.side
                && self.placed_faces[end].plane == first.plane
            {
                end += 1;
            }
            self.planes
                .insert((first.side, first.plane), (start as u32, end as u32));
            start = end;
        }
    }

    fn contact_at(&mut self, dx: i32, dz: i32) -> (u32, i64) {
        self.corner_runs.clear();
        let mut contact = 0;
        for held in &self.held_faces {
            let side = SIDES[held.side];
            let (across, along) = if side.axis == 0 { (dx, dz) } else { (dz, dx) };
            let plane = held.plane + across * side.sign;
            let Some(&(from, to)) = self.planes.get(&(side.opposite(), -plane)) else {
                continue;
            };
            for placed in &self.placed_faces[from as usize..to as usize] {
                let seam = (held.to + along).min(placed.to) - (held.from + along).max(placed.from);
                if seam <= 0 || !overlaps(held.bottom, held.top, placed.bottom, placed.top) {
                    continue;
                }
                contact += i64::from(seam);
                let aligned = held.run_from + along == placed.run_from
                    || held.run_to + along == placed.run_to;
                let pair = (held.run, placed.run);
                if aligned && !self.corner_runs.contains(&pair) {
                    self.corner_runs.push(pair);
                }
            }
        }
        (self.corner_runs.len() as u32, contact)
    }
}

fn merged(kept: Option<Footing>, b: CellBox) -> Footing {
    match kept {
        None => Footing {
            plan: b.plan,
            bottom: b.bottom,
            top: b.top,
        },
        Some(k) => Footing {
            plan: [
                k.plan[0].min(b.plan[0]),
                k.plan[1].min(b.plan[1]),
                k.plan[2].max(b.plan[2]),
                k.plan[3].max(b.plan[3]),
            ],
            bottom: k.bottom.min(b.bottom),
            top: k.top.max(b.top),
        },
    }
}

fn union(k: Footing, f: Footing) -> Footing {
    merged(
        Some(k),
        CellBox {
            plan: f.plan,
            bottom: f.bottom,
            top: f.top,
        },
    )
}

fn exposed(owner: i32, s: usize, footing: Footing, next: Option<Footing>, faces: &mut Vec<Face>) {
    let side = SIDES[s];
    let along = side.along();
    let (from, to) = (footing.plan[along], footing.plan[along + 2]);
    let (cover_from, cover_to) = match next {
        Some(next)
            if side.inward(next.plan) <= side.outward(footing.plan)
                && overlaps(footing.bottom, footing.top, next.bottom, next.top) =>
        {
            (next.plan[along].max(from), next.plan[along + 2].min(to))
        }
        _ => (to, to),
    };
    let open = if cover_from < cover_to {
        [(from, cover_from), (cover_to, to)]
    } else {
        [(from, to), (to, to)]
    };
    for (from, to) in open.into_iter().filter(|(from, to)| from < to) {
        faces.push(Face {
            owner,
            side: s,
            plane: side.outward(footing.plan),
            from,
            to,
            bottom: footing.bottom,
            top: footing.top,
            run_from: 0,
            run_to: 0,
            run: 0,
        });
    }
}

fn join_runs(faces: &mut [Face]) {
    faces.sort_unstable_by_key(|f| (f.side, f.plane, f.owner, f.from, f.to));
    let mut run = 0;
    let mut start = 0;
    while start < faces.len() {
        let mut end = start + 1;
        let mut to = faces[start].to;
        while end < faces.len() {
            let (first, next) = (faces[start], faces[end]);
            if next.side != first.side
                || next.plane != first.plane
                || next.owner != first.owner
                || next.from > to
            {
                break;
            }
            to = to.max(next.to);
            end += 1;
        }
        let from = faces[start].from;
        for f in &mut faces[start..end] {
            f.run_from = from;
            f.run_to = to;
            f.run = run;
        }
        run += 1;
        start = end;
    }
}

fn occupied(held: &PosedCells) -> impl Iterator<Item = usize> + '_ {
    (0..held.count()).filter(|&c| held.top_ldu[c] > held.bottom_ldu[c])
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;
    use crate::volume::{CellParts, LocalVolumes, VolumePose, VolumeWorld};

    fn slab(cells: &[(i32, i32)], pin_cell: Option<(i32, i32)>) -> LocalVolumes {
        let mut all: Vec<(i32, i32, [i32; 4], [i32; 2])> = cells
            .iter()
            .map(|&(x, z)| (x, z, [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS], [0, 64]))
            .collect();
        if let Some((x, z)) = pin_cell {
            all.push((x, z, [0, 120, STUD_SIXTEENTHS, 200], [160, 320]));
        }
        volumes(&all)
    }

    fn volumes(all: &[(i32, i32, [i32; 4], [i32; 2])]) -> LocalVolumes {
        let n = all.len();
        LocalVolumes {
            cell_x: all.iter().map(|c| c.0).collect(),
            cell_z: all.iter().map(|c| c.1).collect(),
            bottom_ldu: all.iter().map(|c| c.3[0] / 16).collect(),
            top_ldu: all.iter().map(|c| c.3[1] / 16).collect(),
            parts_at: (0..n as i32).collect(),
            parts: Rc::new(CellParts {
                start: (0..=n as u32).collect(),
                instance: (0..n as i32).collect(),
                cell_box: all.iter().map(|c| c.2).collect(),
                height_box: all.iter().map(|c| c.3).collect(),
            }),
            turn: 0,
            sixteenths_up: 0,
        }
    }

    fn rect(w: i32, d: i32) -> Vec<(i32, i32)> {
        (0..w).flat_map(|x| (0..d).map(move |z| (x, z))).collect()
    }

    fn ranked(held: LocalVolumes, placed: LocalVolumes, cursor: (i32, i32)) -> Vec<(i32, i32)> {
        let mut world = VolumeWorld::default();
        world.load(1, placed).unwrap();
        world.load(2, held).unwrap();
        let origin = VolumePose {
            x: 0,
            z: 0,
            y_plates: 0,
            rot: 0,
        };
        world.add(5, 1, origin).unwrap();
        let mut posed = PosedCells::default();
        posed.place(
            world.volumes(2).unwrap(),
            VolumePose {
                x: cursor.0,
                z: cursor.1,
                ..origin
            },
        );
        let mut sides = SideFlush::default();
        sides.rank(&world.index, &posed, &Exemptions::default(), 3, 3600.0);
        sides
            .ranked
            .iter()
            .map(|f| (cursor.0 + f.dx, cursor.1 + f.dz))
            .collect()
    }

    #[test]
    fn a_held_slab_near_a_placed_one_ranks_edge_flush_and_end_aligned_first() {
        let poses = ranked(slab(&rect(4, 4), None), slab(&rect(6, 4), None), (140, 20));
        assert_eq!(poses.first(), Some(&(120, 0)));
    }

    #[test]
    fn a_staggered_slab_far_from_either_end_stays_flush_where_it_is() {
        let poses = ranked(
            slab(&rect(2, 2), None),
            slab(&rect(6, 12), None),
            (140, 120),
        );
        assert_eq!(poses.first(), Some(&(120, 120)));
    }

    #[test]
    fn a_pin_standing_past_a_slabs_edge_doesnt_move_the_flush_edge() {
        let poses = ranked(
            slab(&rect(4, 4), None),
            slab(&rect(6, 4), Some((6, 1))),
            (140, 0),
        );
        assert_eq!(poses.first(), Some(&(120, 0)));
    }

    #[test]
    fn an_l_shaped_slab_snaps_into_its_notch() {
        let mut l = rect(6, 2);
        l.extend((0..2).flat_map(|x| (2..6).map(move |z| (x, z))));
        let poses = ranked(slab(&rect(4, 4), None), slab(&l, None), (60, 60));
        assert_eq!(poses.first(), Some(&(40, 40)));
    }

    #[test]
    fn a_side_partly_covered_by_the_next_cell_keeps_its_open_edge() {
        let half = STUD_SIXTEENTHS / 2;
        let full = [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS];
        let placed = volumes(&[
            (0, 0, full, [0, 64]),
            (1, 0, [0, 0, STUD_SIXTEENTHS, half], [0, 64]),
        ]);
        let held = volumes(&[(0, 0, [0, half, STUD_SIXTEENTHS, STUD_SIXTEENTHS], [0, 64])]);
        let poses = ranked(held, placed, (40, 0));
        assert_eq!(poses.first(), Some(&(20, 0)));
    }

    #[test]
    fn nothing_is_flush_beyond_the_reach() {
        assert!(ranked(slab(&rect(4, 4), None), slab(&rect(6, 4), None), (220, 0)).is_empty());
    }
}
