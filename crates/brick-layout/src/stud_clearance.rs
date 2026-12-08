use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::axis::Axis;
use crate::mate_zones::posed_box;
use crate::stud_lattice::MateClassTable;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use crate::volume::{CellParts, LocalVolumes, VolumePose};

pub const SOLID_INTS: usize = 6;
const AXES: usize = 3;
const CELL_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
const TURNS: u8 = 4;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StudSolids {
    pub instance: Vec<i32>,
    pub solid: Vec<[i32; SOLID_INTS]>,
    pub axis: Vec<Option<Axis>>,
    pub line_start: Vec<u32>,
    pub line_connector: Vec<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StudError {
    BadStuds,
    BadLines,
}

impl StudSolids {
    pub fn check(&self, connectors: usize) -> Result<(), StudError> {
        let studs = self.instance.len();
        if self.solid.len() != studs || self.axis.len() != studs {
            return Err(StudError::BadStuds);
        }
        let lines_fit = self.line_start.len() == studs + 1
            && self.line_start.windows(2).all(|w| w[0] <= w[1])
            && self
                .line_start
                .last()
                .is_some_and(|&last| last as usize == self.line_connector.len())
            && self
                .line_connector
                .iter()
                .all(|&k| (k as usize) < connectors);
        if lines_fit {
            Ok(())
        } else {
            Err(StudError::BadLines)
        }
    }

    pub fn len(&self) -> usize {
        self.instance.len()
    }

    pub fn is_empty(&self) -> bool {
        self.instance.is_empty()
    }

    pub fn reach_cells(&self) -> LocalVolumes {
        let mut reach = ReachCells::default();
        for (stud, solid) in self.solid.iter().enumerate() {
            reach.cover(solid, stud as i32);
        }
        reach.frozen()
    }

    fn lines(&self, stud: usize) -> std::ops::Range<usize> {
        self.line_start[stud] as usize..self.line_start[stud + 1] as usize
    }
}

struct Member {
    stud: i32,
    cell_box: [i32; 4],
    height_box: [i32; 2],
}

#[derive(Default)]
struct ReachCells {
    cell_x: Vec<i32>,
    cell_z: Vec<i32>,
    bottom: Vec<i32>,
    top: Vec<i32>,
    members: Vec<Vec<Member>>,
    entry_of_cell: FxHashMap<(i32, i32), usize>,
}

fn ceil_div(value: i32, by: i32) -> i32 {
    -(-value).div_euclid(by)
}

impl ReachCells {
    fn cover(&mut self, solid: &[i32; SOLID_INTS], stud: i32) {
        let [x0, bottom, z0, x1, top, z1] = *solid;
        let lo = bottom.div_euclid(SIXTEENTHS_PER_LDU);
        let hi = ceil_div(top, SIXTEENTHS_PER_LDU);
        for z in z0.div_euclid(CELL_SIXTEENTHS)..ceil_div(z1, CELL_SIXTEENTHS) {
            for x in x0.div_euclid(CELL_SIXTEENTHS)..ceil_div(x1, CELL_SIXTEENTHS) {
                let entry = self.entry(x, z, lo, hi);
                self.bottom[entry] = self.bottom[entry].min(lo);
                self.top[entry] = self.top[entry].max(hi);
                self.members[entry].push(Member {
                    stud,
                    cell_box: [
                        (x0 - x * CELL_SIXTEENTHS).max(0),
                        (z0 - z * CELL_SIXTEENTHS).max(0),
                        (x1 - x * CELL_SIXTEENTHS).min(CELL_SIXTEENTHS),
                        (z1 - z * CELL_SIXTEENTHS).min(CELL_SIXTEENTHS),
                    ],
                    height_box: [bottom, top],
                });
            }
        }
    }

    fn entry(&mut self, x: i32, z: i32, lo: i32, hi: i32) -> usize {
        if let Some(&known) = self.entry_of_cell.get(&(x, z)) {
            return known;
        }
        let entry = self.members.len();
        self.entry_of_cell.insert((x, z), entry);
        self.cell_x.push(x);
        self.cell_z.push(z);
        self.bottom.push(lo);
        self.top.push(hi);
        self.members.push(Vec::new());
        entry
    }

    fn frozen(self) -> LocalVolumes {
        let entries = self.members.len();
        let mut parts = CellParts {
            start: Vec::with_capacity(entries + 1),
            ..CellParts::default()
        };
        parts.start.push(0);
        for members in &self.members {
            for member in members {
                parts.instance.push(member.stud);
                parts.cell_box.push(member.cell_box);
                parts.height_box.push(member.height_box);
            }
            parts.start.push(parts.instance.len() as u32);
        }
        LocalVolumes {
            cell_x: self.cell_x,
            cell_z: self.cell_z,
            bottom_ldu: self.bottom,
            top_ldu: self.top,
            parts_at: (0..entries as i32).collect(),
            parts: Rc::new(parts),
            turn: 0,
            sixteenths_up: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BodyConnector {
    pub origin: [i32; AXES],
    pub axis: Option<Axis>,
    pub male: bool,
    pub class: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct LineKey {
    dimension: u8,
    u: i32,
    v: i32,
    along: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BodyConnectors {
    connectors: Vec<BodyConnector>,
    lines: Vec<(LineKey, u32)>,
}

fn dimension(axis: Axis) -> usize {
    usize::from(axis.code() >> 1)
}

fn sign(axis: Axis) -> i32 {
    if axis.code() & 1 == 0 {
        1
    } else {
        -1
    }
}

fn across_u(dimension: usize) -> usize {
    (dimension + 1) % AXES
}

fn across_v(dimension: usize) -> usize {
    (dimension + 2) % AXES
}

fn quarter_turn(rot: u8) -> QuarterTurn {
    QuarterTurn::from_index(rot % TURNS).unwrap_or(QuarterTurn::R0)
}

impl BodyConnectors {
    pub fn new(connectors: Vec<BodyConnector>) -> Self {
        let mut lines: Vec<(LineKey, u32)> = connectors
            .iter()
            .enumerate()
            .filter_map(|(k, connector)| {
                let axis = connector.axis?;
                let d = dimension(axis);
                Some((
                    LineKey {
                        dimension: d as u8,
                        u: connector.origin[across_u(d)],
                        v: connector.origin[across_v(d)],
                        along: connector.origin[d],
                    },
                    k as u32,
                ))
            })
            .collect();
        lines.sort();
        Self { connectors, lines }
    }

    pub fn len(&self) -> usize {
        self.connectors.len()
    }

    pub fn is_empty(&self) -> bool {
        self.connectors.is_empty()
    }

    fn on_line(&self, dimension: usize, u: i32, v: i32) -> &[(LineKey, u32)] {
        let key = (dimension as u8, u, v);
        let first = self
            .lines
            .partition_point(|(line, _)| (line.dimension, line.u, line.v) < key);
        let end = first
            + self.lines[first..]
                .partition_point(|(line, _)| (line.dimension, line.u, line.v) == key);
        &self.lines[first..end]
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PosedStuds<'a> {
    pub studs: &'a StudSolids,
    pub connectors: &'a BodyConnectors,
    pub pose: VolumePose,
}

fn overlaps_along(a: &[i32; SOLID_INTS], b: &[i32; SOLID_INTS], k: usize) -> bool {
    a[k].max(b[k]) < a[AXES + k].min(b[AXES + k])
}

fn gap_to(centre: i64, lo: i64, hi: i64) -> i64 {
    (lo - centre).max(0).max(centre - hi)
}

pub fn solid_meets(
    solid: &[i32; SOLID_INTS],
    axis: Option<Axis>,
    region: &[i32; SOLID_INTS],
) -> bool {
    let Some(axis) = axis else {
        return (0..AXES).all(|k| overlaps_along(solid, region, k));
    };
    let along = dimension(axis);
    if !overlaps_along(solid, region, along) {
        return false;
    }
    let doubled = |k: usize| {
        let (lo, hi) = (i64::from(solid[k]), i64::from(solid[AXES + k]));
        let radius = hi - lo;
        let gap = gap_to(
            lo + hi,
            2 * i64::from(region[k]),
            2 * i64::from(region[AXES + k]),
        );
        (radius, gap)
    };
    let (radius_u, gap_u) = doubled(across_u(along));
    let (radius_v, gap_v) = doubled(across_v(along));
    if gap_u >= radius_u || gap_v >= radius_v {
        return false;
    }
    let (ru, rv) = (i128::from(radius_u), i128::from(radius_v));
    let (gu, gv) = (i128::from(gap_u), i128::from(gap_v));
    gu * gu * rv * rv + gv * gv * ru * ru < ru * ru * rv * rv
}

fn origin_in(origin: [i32; AXES], from: VolumePose, to: VolumePose) -> [i32; AXES] {
    let [x, y, z] = origin;
    let (from_turn, to_turn) = (quarter_turn(from.rot), quarter_turn(to.rot));
    let (world_x, world_z) = from_turn.rotate(x, z);
    let world_x = world_x + (from.x - to.x) * SIXTEENTHS_PER_LDU;
    let world_z = world_z + (from.z - to.z) * SIXTEENTHS_PER_LDU;
    let (turned_x, turned_z) = to_turn.inverse().rotate(world_x, world_z);
    [
        turned_x,
        y + (from.y_plates - to.y_plates) * PLATE_LDU * SIXTEENTHS_PER_LDU,
        turned_z,
    ]
}

fn engages_at(
    own: &BodyConnector,
    axis: Axis,
    along: i32,
    other: &BodyConnector,
    other_along: i32,
    classes: &MateClassTable,
) -> bool {
    if other.male == own.male || other.axis != Some(axis.opposite()) {
        return false;
    }
    let (male, female, offset) = if own.male {
        (own.class, other.class, (other_along - along) * sign(axis))
    } else {
        (
            other.class,
            own.class,
            (along - other_along) * sign(axis.opposite()),
        )
    };
    classes
        .pairs_of(male)
        .find(|&pair| classes.partner(pair) == female)
        .is_some_and(|pair| classes.engages(pair, offset))
}

fn engages_on_line(
    own: PosedStuds<'_>,
    stud: usize,
    other: PosedStuds<'_>,
    classes: &MateClassTable,
) -> bool {
    let (own_turn, other_turn) = (quarter_turn(own.pose.rot), quarter_turn(other.pose.rot));
    own.studs.lines(stud).any(|l| {
        let connector = &own.connectors.connectors[own.studs.line_connector[l] as usize];
        let Some(axis) = connector.axis else {
            return false;
        };
        let axis = axis.turned(own_turn).turned(other_turn.inverse());
        let turned = origin_in(connector.origin, own.pose, other.pose);
        let d = dimension(axis);
        let along = turned[d];
        other
            .connectors
            .on_line(d, turned[across_u(d)], turned[across_v(d)])
            .iter()
            .any(|&(line, c)| {
                engages_at(
                    connector,
                    axis,
                    along,
                    &other.connectors.connectors[c as usize],
                    line.along,
                    classes,
                )
            })
    })
}

pub fn clear_or_mated(
    own: PosedStuds<'_>,
    stud: usize,
    other: PosedStuds<'_>,
    region: &[i32; SOLID_INTS],
    classes: &MateClassTable,
) -> bool {
    let solid = posed_box(own.studs.solid[stud], own.pose);
    let axis = own.studs.axis[stud].map(|axis| axis.turned(quarter_turn(own.pose.rot)));
    if !solid_meets(&solid, axis, region) {
        return true;
    }
    engages_on_line(own, stud, other, classes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LDU: i32 = SIXTEENTHS_PER_LDU;

    #[test]
    fn a_stud_meets_a_region_only_where_its_round_section_reaches_into_it() {
        let stud = [-6 * LDU, 0, -6 * LDU, 6 * LDU, 4 * LDU, 6 * LDU];
        let up = Some(Axis::PosY);
        let around = |x0: i32, z0: i32, x1: i32, z1: i32| [x0, 0, z0, x1, 4 * LDU, z1];
        assert!(solid_meets(&stud, up, &around(-LDU, -LDU, LDU, LDU)));
        assert!(!solid_meets(
            &stud,
            up,
            &around(5 * LDU, 5 * LDU, 10 * LDU, 10 * LDU)
        ));
        assert!(solid_meets(
            &stud,
            None,
            &around(5 * LDU, 5 * LDU, 10 * LDU, 10 * LDU)
        ));
        assert!(solid_meets(
            &stud,
            up,
            &around(5 * LDU, -LDU, 10 * LDU, LDU)
        ));
        assert!(!solid_meets(
            &stud,
            up,
            &[-LDU, 4 * LDU, -LDU, LDU, 8 * LDU, LDU]
        ));
    }

    #[test]
    fn reach_cells_cover_each_cell_a_stud_reaches_with_its_box_cut_to_the_cell() {
        let studs = StudSolids {
            instance: vec![3],
            solid: vec![[14 * LDU, 24 * LDU, 4 * LDU, 26 * LDU, 28 * LDU, 16 * LDU]],
            axis: vec![Some(Axis::PosY)],
            line_start: vec![0, 0],
            line_connector: vec![],
        };
        let cells = studs.reach_cells();
        assert_eq!((cells.cell_x, cells.cell_z), (vec![0, 1], vec![0, 0]));
        assert_eq!(
            (cells.bottom_ldu, cells.top_ldu),
            (vec![24, 24], vec![28, 28])
        );
        assert_eq!(
            cells.parts.cell_box,
            vec![
                [14 * LDU, 4 * LDU, 20 * LDU, 16 * LDU],
                [0, 4 * LDU, 6 * LDU, 16 * LDU]
            ]
        );
        assert_eq!(cells.parts.instance, vec![0, 0]);
    }

    #[test]
    fn a_connector_s_origin_in_another_frame_undoes_that_frame_s_turn_and_offset() {
        let from = VolumePose {
            x: 40,
            z: -20,
            y_plates: 3,
            rot: 1,
        };
        let to = VolumePose {
            x: -20,
            z: 60,
            y_plates: 1,
            rot: 3,
        };
        let origin = [5 * LDU, 8 * LDU, -7 * LDU];
        let turned = origin_in(origin, from, to);
        let back = origin_in(turned, to, from);
        assert_eq!(back, origin);
        let (wx, wz) = quarter_turn(from.rot).rotate(origin[0], origin[2]);
        let (tx, tz) = quarter_turn(to.rot).rotate(turned[0], turned[2]);
        assert_eq!(
            (tx + to.x * LDU, tz + to.z * LDU),
            (wx + from.x * LDU, wz + from.z * LDU)
        );
    }
}
