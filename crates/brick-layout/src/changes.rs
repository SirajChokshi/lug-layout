use std::cmp::Ordering;

use brick_math::zeta16::{direction, normalize_heading, to_studs, Zeta16};

use crate::turn::QuarterTurn;
use crate::units::STUD_LDU;

pub const QUARTER_STEPS: i64 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Change {
    Added,
    Removed,
    Moved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Footing {
    pub origin_ldu: Zeta16,
    pub heading: i64,
    pub y_plates: i32,
    pub rise_plates: i32,
    pub along_ldu: i32,
    pub seat: u32,
}

pub const SEAT_BACKWARD: u32 = 1;

impl Footing {
    pub fn on_lattice(x: i32, z: i32, turn: QuarterTurn, y_plates: i32) -> Self {
        let mut origin_ldu = [0; 8];
        origin_ldu[0] = i64::from(x);
        origin_ldu[4] = i64::from(z);
        Self {
            origin_ldu,
            heading: normalize_heading(-QUARTER_STEPS * i64::from(turn.index())),
            y_plates,
            rise_plates: 0,
            along_ldu: 0,
            seat: 0,
        }
    }

    pub fn in_field(studs: Zeta16, heading: i64, y_plates: i32, rise_plates: i32) -> Option<Self> {
        let stud = i64::from(STUD_LDU);
        let mut origin_ldu = [0; 8];
        for (slot, coefficient) in origin_ldu.iter_mut().zip(studs) {
            *slot = coefficient.checked_mul(stud)?;
        }
        Some(Self {
            origin_ldu,
            heading: normalize_heading(heading),
            y_plates,
            rise_plates,
            along_ldu: 0,
            seat: 0,
        })
    }

    fn origin(&self) -> (f64, f64) {
        let at = to_studs(&self.origin_ldu);
        (at.x, at.z)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Footprint {
    pub item: u32,
    pub footing: Footing,
    pub rings: Vec<Vec<[f64; 2]>>,
    pub placed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Segment {
    pub change: Change,
    pub from: [f64; 2],
    pub to: [f64; 2],
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Changes {
    pub added: u32,
    pub removed: u32,
    pub moved: u32,
    pub segments: Vec<Segment>,
}

struct Posed<'a> {
    footprint: &'a Footprint,
    rings: Vec<Vec<[f64; 2]>>,
    centre: [f64; 2],
}

impl Posed<'_> {
    fn identity(&self) -> (u32, Footing) {
        (self.footprint.item, self.footprint.footing)
    }
}

fn pose(footprint: &Footprint) -> Posed<'_> {
    let (mut ox, mut oz) = footprint.footing.origin();
    let along = direction(footprint.footing.heading);
    let aside = direction(footprint.footing.heading + QUARTER_STEPS);
    let sign = if footprint.footing.seat & SEAT_BACKWARD != 0 {
        -1.0
    } else {
        1.0
    };
    let shift = sign * f64::from(footprint.footing.along_ldu);
    ox += shift * along.x;
    oz += shift * along.z;
    if footprint.placed {
        let rings = footprint.rings.clone();
        return Posed {
            footprint,
            centre: centre_of(&rings).unwrap_or([ox, oz]),
            rings,
        };
    }
    let rings: Vec<Vec<[f64; 2]>> = footprint
        .rings
        .iter()
        .map(|ring| {
            ring.iter()
                .map(|&[lx, lz]| {
                    [
                        ox + lx * along.x + lz * aside.x,
                        oz + lx * along.z + lz * aside.z,
                    ]
                })
                .collect()
        })
        .collect();
    let centre = centre_of(&rings).unwrap_or([ox, oz]);
    Posed {
        footprint,
        rings,
        centre,
    }
}

fn centre_of(rings: &[Vec<[f64; 2]>]) -> Option<[f64; 2]> {
    let mut points = rings.iter().flatten();
    let &[x, z] = points.next()?;
    let (mut low, mut high) = ([x, z], [x, z]);
    for &[x, z] in points {
        low = [low[0].min(x), low[1].min(z)];
        high = [high[0].max(x), high[1].max(z)];
    }
    Some([(low[0] + high[0]) / 2.0, (low[1] + high[1]) / 2.0])
}

fn outline(posed: &Posed<'_>, change: Change, out: &mut Vec<Segment>) {
    for ring in &posed.rings {
        if ring.len() < 2 {
            continue;
        }
        for (i, &from) in ring.iter().enumerate() {
            let to = ring[(i + 1) % ring.len()];
            out.push(Segment { change, from, to });
        }
    }
}

fn leftovers<'p, 'a>(
    before: &'p [Posed<'a>],
    after: &'p [Posed<'a>],
) -> (Vec<&'p Posed<'a>>, Vec<&'p Posed<'a>>) {
    let mut old: Vec<&Posed<'a>> = before.iter().collect();
    let mut new: Vec<&Posed<'a>> = after.iter().collect();
    old.sort_by_key(|posed| posed.identity());
    new.sort_by_key(|posed| posed.identity());
    let mut removed = Vec::new();
    let mut added = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < old.len() && j < new.len() {
        match old[i].identity().cmp(&new[j].identity()) {
            Ordering::Equal => {
                i += 1;
                j += 1;
            }
            Ordering::Less => {
                removed.push(old[i]);
                i += 1;
            }
            Ordering::Greater => {
                added.push(new[j]);
                j += 1;
            }
        }
    }
    removed.extend_from_slice(&old[i..]);
    added.extend_from_slice(&new[j..]);
    (removed, added)
}

pub fn compare(before: &[Footprint], after: &[Footprint]) -> Changes {
    let before: Vec<Posed<'_>> = before.iter().map(pose).collect();
    let after: Vec<Posed<'_>> = after.iter().map(pose).collect();
    let (removed, added) = leftovers(&before, &after);
    let mut removed_moved = vec![false; removed.len()];
    let mut added_moved = vec![false; added.len()];
    let mut moves = Vec::new();
    let (mut r, mut a) = (0, 0);
    while r < removed.len() && a < added.len() {
        let (gone, came) = (removed[r].footprint.item, added[a].footprint.item);
        let gone_run = removed[r..]
            .iter()
            .take_while(|posed| posed.footprint.item == gone)
            .count();
        let came_run = added[a..]
            .iter()
            .take_while(|posed| posed.footprint.item == came)
            .count();
        match gone.cmp(&came) {
            Ordering::Less => r += gone_run,
            Ordering::Greater => a += came_run,
            Ordering::Equal => {
                if gone_run == 1 && came_run == 1 {
                    removed_moved[r] = true;
                    added_moved[a] = true;
                    moves.push((r, a));
                }
                r += gone_run;
                a += came_run;
            }
        }
    }
    let mut changes = Changes::default();
    for (a, to) in added.iter().enumerate() {
        if !added_moved[a] {
            changes.added += 1;
            outline(to, Change::Added, &mut changes.segments);
        }
    }
    for (r, from) in removed.iter().enumerate() {
        if !removed_moved[r] {
            changes.removed += 1;
            outline(from, Change::Removed, &mut changes.segments);
        }
    }
    for (r, a) in moves {
        changes.moved += 1;
        let (from, to) = (removed[r], added[a]);
        outline(to, Change::Moved, &mut changes.segments);
        if from.centre != to.centre {
            changes.segments.push(Segment {
                change: Change::Moved,
                from: from.centre,
                to: to.centre,
            });
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    const STUD: f64 = STUD_LDU as f64;

    fn brick(item: u32, x: i32, z: i32, turn: QuarterTurn) -> Footprint {
        Footprint {
            item,
            footing: Footing::on_lattice(x, z, turn, 0),
            placed: false,
            rings: vec![vec![
                [-STUD, -2.0 * STUD],
                [STUD, -2.0 * STUD],
                [STUD, 2.0 * STUD],
                [-STUD, 2.0 * STUD],
            ]],
        }
    }

    fn piece(item: u32, studs: [i64; 2], heading: i64) -> Footprint {
        let mut position = [0; 8];
        position[0] = studs[0];
        position[4] = studs[1];
        Footprint {
            item,
            footing: Footing::in_field(position, heading, 0, 0).unwrap(),
            placed: false,
            rings: vec![vec![
                [-3.0 * STUD, 0.0],
                [3.0 * STUD, 0.0],
                [3.0 * STUD, 16.0 * STUD],
                [-3.0 * STUD, 16.0 * STUD],
            ]],
        }
    }

    fn counts(changes: &Changes) -> [u32; 3] {
        [changes.added, changes.removed, changes.moved]
    }

    fn of(changes: &Changes, change: Change) -> Vec<Segment> {
        changes
            .segments
            .iter()
            .filter(|segment| segment.change == change)
            .copied()
            .collect()
    }

    #[test]
    fn the_same_items_in_another_order_are_no_change() {
        let before = [
            brick(1, 0, 0, QuarterTurn::R0),
            piece(2, [0, 8], 0),
            brick(1, 40, 0, QuarterTurn::R90),
        ];
        let after = [before[2].clone(), before[0].clone(), before[1].clone()];
        assert_eq!(compare(&before, &after), Changes::default());
    }

    #[test]
    fn a_moved_brick_is_outlined_where_it_stands_with_a_line_from_where_it_stood() {
        let before = [brick(1, 0, 0, QuarterTurn::R0)];
        let after = [
            brick(1, 120, 0, QuarterTurn::R90),
            brick(3, 0, 400, QuarterTurn::R0),
        ];
        let changes = compare(&before, &after);
        assert_eq!(counts(&changes), [1, 0, 1]);
        let moved = of(&changes, Change::Moved);
        assert_eq!(moved.len(), 5);
        let xs: Vec<f64> = moved[..4].iter().map(|segment| segment.from[0]).collect();
        assert_eq!(xs, [80.0, 80.0, 160.0, 160.0]);
        assert_eq!(moved[4].from, [0.0, 0.0]);
        assert_eq!(moved[4].to, [120.0, 0.0]);
        let added = of(&changes, Change::Added);
        assert_eq!(added[0].from, [-STUD, 400.0 - 2.0 * STUD]);
    }

    #[test]
    fn a_field_piece_is_drawn_turned_by_its_heading() {
        let before = [piece(7, [4, 0], 4)];
        let changes = compare(&before, &[]);
        assert_eq!(counts(&changes), [0, 1, 0]);
        let removed = of(&changes, Change::Removed);
        assert_eq!(removed.len(), 4);
        let corners: Vec<[f64; 2]> = removed.iter().map(|segment| segment.from).collect();
        let rounded: Vec<[i64; 2]> = corners
            .iter()
            .map(|&[x, z]| [x.round() as i64, z.round() as i64])
            .collect();
        assert_eq!(
            rounded,
            [[80, -60], [80, 60], [80 - 320, 60], [80 - 320, -60],]
        );
    }

    #[test]
    fn two_like_items_removed_and_two_added_stay_removed_and_added() {
        let before = [
            brick(1, 0, 0, QuarterTurn::R0),
            brick(1, 1000, 0, QuarterTurn::R0),
        ];
        let after = [
            brick(1, 1020, 0, QuarterTurn::R0),
            brick(1, 20, 0, QuarterTurn::R0),
        ];
        let changes = compare(&before, &after);
        assert_eq!(counts(&changes), [2, 2, 0]);
        assert!(of(&changes, Change::Moved).is_empty());
    }
}
