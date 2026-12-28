use std::ops::Range;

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

impl Face {
    fn ends_at_corner_of(&self, outline: [i32; 4], end: i32) -> bool {
        let side = SIDES[self.side];
        let along = side.along();
        side.outward(outline) == self.plane && (end == outline[along] || end == outline[along + 2])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlushPose {
    pub dx: i32,
    pub dz: i32,
    corners: u32,
    corner_to_corner: bool,
    reach: i64,
    contact: i64,
}

impl FlushPose {
    fn order(&self) -> (bool, i64, u32, i64, i32, i32) {
        (
            self.corners == 0 && !self.corner_to_corner,
            self.reach,
            u32::MAX - self.corners,
            -self.contact,
            self.dx,
            self.dz,
        )
    }
}

const NO_OUTLINE: [i32; 4] = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];

fn widened(outline: [i32; 4], plan: [i32; 4]) -> [i32; 4] {
    [
        outline[0].min(plan[0]),
        outline[1].min(plan[1]),
        outline[2].max(plan[2]),
        outline[3].max(plan[3]),
    ]
}

fn overlaps(a0: i32, a1: i32, b0: i32, b1: i32) -> bool {
    a0.max(b0) < a1.min(b1)
}

#[derive(Default)]
pub struct SideFlush {
    held: Vec<((i32, i32), Footing)>,
    placed: Vec<((i32, i32, i32), Footing)>,
    placed_outlines: FxHashMap<i32, [i32; 4]>,
    covers: Vec<(i32, i32)>,
    held_faces: Vec<Face>,
    placed_faces: Vec<Face>,
    planes: FxHashMap<(usize, i32), (u32, u32)>,
    held_boxes: Vec<CellBox>,
    placed_boxes: Vec<(i32, i32, i32, CellBox)>,
    corner_runs: Vec<(u32, u32)>,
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
        let held_outline = self
            .held
            .iter()
            .fold(NO_OUTLINE, |outline, (_, f)| widened(outline, f.plan));
        for dx in -reach..=reach {
            for dz in -reach..=reach {
                let (x, z) = (dx * STUD_LDU, dz * STUD_LDU);
                let distance = i64::from(x) * i64::from(x) + i64::from(z) * i64::from(z);
                if distance as f64 > radius_squared {
                    continue;
                }
                let (corners, corner_to_corner, contact) =
                    self.contact_at(held_outline, dx * STUD_SIXTEENTHS, dz * STUD_SIXTEENTHS);
                if contact > 0 || corner_to_corner {
                    self.ranked.push(FlushPose {
                        dx: x,
                        dz: z,
                        corners,
                        corner_to_corner,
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
            held.cell_boxes(c, |_| {
                if let Some(&b) = boxes.next().filter(|b| b.bottom == lowest) {
                    self.held.push((key, footing(b)));
                }
            });
        }
        self.held.sort_unstable_by_key(|(key, _)| *key);
    }

    fn gather_placed(&mut self, index: &VolumeIndex, exemptions: &Exemptions, margin: i32) {
        self.placed.clear();
        self.placed_outlines.clear();
        self.placed_boxes.clear();
        let (mut x0, mut z0, mut x1, mut z1) = (i32::MAX, i32::MAX, i32::MIN, i32::MIN);
        let mut held_bottom = i32::MAX;
        let mut held_top = i32::MIN;
        for &((x, z), footing) in &self.held {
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
        for &(owner, x, z, b) in &self.placed_boxes {
            let Some(low) = index.lowest_of(owner) else {
                continue;
            };
            if b.bottom != low || !overlaps(b.bottom, b.top, held_bottom, held_top) {
                continue;
            }
            self.placed.push(((owner, x, z), footing(b)));
            let outline = self.placed_outlines.entry(owner).or_insert(NO_OUTLINE);
            *outline = widened(*outline, b.plan);
        }
        self.placed.sort_unstable_by_key(|(key, _)| *key);
    }

    fn find_faces(&mut self) {
        self.held_faces.clear();
        self.placed_faces.clear();
        for (at, &((x, z), footing)) in self.held.iter().enumerate() {
            let same = group(&self.held, (x, z));
            for (s, side) in SIDES.iter().enumerate() {
                let (sx, sz) = side.step();
                let around = Around {
                    same: same.clone(),
                    at: at - same.start,
                    next: group(&self.held, (x + sx, z + sz)),
                };
                exposed(
                    (0, s),
                    footing,
                    &self.held,
                    around,
                    &mut self.covers,
                    &mut self.held_faces,
                );
            }
        }
        for (at, &((owner, x, z), footing)) in self.placed.iter().enumerate() {
            let same = group(&self.placed, (owner, x, z));
            for (s, side) in SIDES.iter().enumerate() {
                let (sx, sz) = side.step();
                let around = Around {
                    same: same.clone(),
                    at: at - same.start,
                    next: group(&self.placed, (owner, x + sx, z + sz)),
                };
                exposed(
                    (owner, s),
                    footing,
                    &self.placed,
                    around,
                    &mut self.covers,
                    &mut self.placed_faces,
                );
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

    fn contact_at(&mut self, held_outline: [i32; 4], dx: i32, dz: i32) -> (u32, bool, i64) {
        self.corner_runs.clear();
        let mut corner_to_corner = false;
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
                if seam < 0 || !overlaps(held.bottom, held.top, placed.bottom, placed.top) {
                    continue;
                }
                if seam == 0 {
                    let (held_end, placed_end) = if held.to + along == placed.from {
                        (held.to, placed.from)
                    } else {
                        (held.from, placed.to)
                    };
                    corner_to_corner |= held.ends_at_corner_of(held_outline, held_end)
                        && placed
                            .ends_at_corner_of(self.placed_outlines[&placed.owner], placed_end);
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
        (self.corner_runs.len() as u32, corner_to_corner, contact)
    }
}

fn footing(b: CellBox) -> Footing {
    Footing {
        plan: b.plan,
        bottom: b.bottom,
        top: b.top,
    }
}

fn hides(side: Side, footing: Footing, other: Footing) -> bool {
    side.inward(other.plan) <= side.outward(footing.plan)
        && side.outward(other.plan) > side.outward(footing.plan)
        && overlaps(footing.bottom, footing.top, other.bottom, other.top)
}

fn group<K: Ord + Copy>(footings: &[(K, Footing)], key: K) -> Range<usize> {
    let start = footings.partition_point(|(k, _)| *k < key);
    let end = start + footings[start..].partition_point(|(k, _)| *k == key);
    start..end
}

struct Around {
    same: Range<usize>,
    at: usize,
    next: Range<usize>,
}

fn exposed<K>(
    (owner, s): (i32, usize),
    footing: Footing,
    footings: &[(K, Footing)],
    around: Around,
    covers: &mut Vec<(i32, i32)>,
    faces: &mut Vec<Face>,
) {
    let Around { same, at, next } = around;
    let side = SIDES[s];
    let along = side.along();
    let (from, to) = (footing.plan[along], footing.plan[along + 2]);
    covers.clear();
    let others = footings[same.clone()]
        .iter()
        .enumerate()
        .filter(|(k, _)| *k != at)
        .map(|(_, (_, o))| *o)
        .chain(footings[next].iter().map(|(_, o)| *o));
    for other in others {
        if !hides(side, footing, other) {
            continue;
        }
        let (c0, c1) = (other.plan[along].max(from), other.plan[along + 2].min(to));
        if c0 < c1 {
            covers.push((c0, c1));
        }
    }
    covers.sort_unstable();
    let mut open = from;
    let mut push = |from: i32, to: i32| {
        if from < to {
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
    };
    for &(c0, c1) in covers.iter() {
        push(open, c0);
        open = open.max(c1);
    }
    push(open, to);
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
        let mut sorted = all.to_vec();
        sorted.sort_by_key(|c| (c.0, c.1));
        let mut cells: Vec<(i32, i32, i32, i32, u32)> = Vec::new();
        for (k, c) in sorted.iter().enumerate() {
            match cells.last_mut() {
                Some(last) if (last.0, last.1) == (c.0, c.1) => {
                    last.2 = last.2.min(c.3[0] / 16);
                    last.3 = last.3.max(c.3[1] / 16);
                }
                _ => cells.push((c.0, c.1, c.3[0] / 16, c.3[1] / 16, k as u32)),
            }
        }
        let mut start: Vec<u32> = cells.iter().map(|c| c.4).collect();
        start.push(sorted.len() as u32);
        LocalVolumes {
            cell_x: cells.iter().map(|c| c.0).collect(),
            cell_z: cells.iter().map(|c| c.1).collect(),
            bottom_ldu: cells.iter().map(|c| c.2).collect(),
            top_ldu: cells.iter().map(|c| c.3).collect(),
            parts_at: (0..cells.len() as i32).collect(),
            parts: Rc::new(CellParts {
                start,
                instance: (0..sorted.len() as i32).collect(),
                cell_box: sorted.iter().map(|c| c.2).collect(),
                height_box: sorted.iter().map(|c| c.3).collect(),
                surfaces: Rc::default(),
                owners: Rc::from([]),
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
    fn a_slab_brought_near_a_placed_ones_corner_meets_it_corner_to_corner() {
        for cursor in [(120, 80), (140, 100), (100, 100), (120, 120), (80, 80)] {
            let poses = ranked(slab(&rect(8, 8), None), slab(&rect(6, 4), None), cursor);
            assert_eq!(poses.first(), Some(&(120, 80)), "from {cursor:?}");
        }
    }

    #[test]
    fn a_slab_as_near_to_lying_beside_as_to_meeting_a_corner_lies_beside() {
        let poses = ranked(slab(&rect(2, 2), None), slab(&rect(2, 2), None), (40, 20));
        assert_eq!(poses[..2], [(40, 0), (40, 40)]);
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
        let third = STUD_SIXTEENTHS / 4;
        let full = [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS];
        let placed = volumes(&[
            (0, 0, full, [0, 64]),
            (1, 0, [0, 0, STUD_SIXTEENTHS, third], [0, 64]),
        ]);
        let held = volumes(&[(
            0,
            0,
            [0, STUD_SIXTEENTHS - third, STUD_SIXTEENTHS, STUD_SIXTEENTHS],
            [0, 64],
        )]);
        let poses = ranked(held, placed, (40, 0));
        assert_eq!(poses.first(), Some(&(20, 0)));
    }

    #[test]
    fn an_overhang_whose_foot_lies_far_away_is_no_flush_edge() {
        let full = [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS];
        let mut cantilever = vec![(0, 0, full, [0, 128])];
        cantilever.extend((0..14).map(|x| (x, 0, full, [128, 256])));
        let held = volumes(&[(0, 0, full, [0, 384])]);
        assert!(ranked(held, volumes(&cantilever), (300, 0)).is_empty());
    }

    #[test]
    fn a_gap_between_two_parts_in_one_cell_is_no_flush_edge() {
        let placed = volumes(&[
            (0, 0, [0, 0, STUD_SIXTEENTHS, 80], [0, 64]),
            (0, 0, [0, 240, STUD_SIXTEENTHS, STUD_SIXTEENTHS], [0, 64]),
        ]);
        let held = volumes(&[(0, 0, [0, 80, STUD_SIXTEENTHS, 160], [0, 64])]);
        let poses = ranked(held, placed, (40, 0));
        assert!(!poses.contains(&(20, 0)), "{poses:?}");
        assert_eq!(poses, vec![(0, 0)]);
    }

    #[test]
    fn nothing_is_flush_beyond_the_reach() {
        assert!(ranked(slab(&rect(4, 4), None), slab(&rect(6, 4), None), (220, 0)).is_empty());
    }
}
