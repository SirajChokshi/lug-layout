use brick_math::units::SIXTEENTHS_PER_LDU;
use rustc_hash::FxHashMap;

use crate::mate_zones::posed_box;
use crate::stud_clearance::StudSolids;
use crate::units::STUD_LDU;
use crate::volume::{turn_cos, turn_sin, LocalVolumes, PosedCells, VolumePose};

pub type PartBox = [f64; 6];

const PER_LDU: f64 = SIXTEENTHS_PER_LDU as f64;
const AXES: usize = 3;
const Y: usize = 1;
const TOP: usize = Y + AXES;
const JOINED_ALONG: [usize; AXES] = [0, 2, Y];

type ColumnBox = [i32; 2 * AXES];

fn join(boxes: &mut Vec<ColumnBox>, along: usize) {
    let across = |b: &ColumnBox| {
        let mut key = *b;
        (key[along], key[along + AXES]) = (0, 0);
        key
    };
    boxes.sort_unstable_by_key(|b| (across(b), b[along]));
    boxes.dedup_by(|next, kept| {
        let joins = across(next) == across(kept) && next[along] <= kept[along + AXES];
        if joins {
            kept[along + AXES] = kept[along + AXES].max(next[along + AXES]);
        }
        joins
    });
}

fn reach(boxes: &[ColumnBox]) -> ColumnBox {
    boxes[1..].iter().fold(boxes[0], |mut reach, b| {
        for axis in 0..AXES {
            reach[axis] = reach[axis].min(b[axis]);
            reach[axis + AXES] = reach[axis + AXES].max(b[axis + AXES]);
        }
        reach
    })
}

fn joined<'a>(
    own: &'a mut Vec<ColumnBox>,
    whole: &'a PartBox,
    offset_ldu: [f64; AXES],
    stud_reach_ldu: f64,
) -> impl Iterator<Item = PartBox> + 'a {
    for along in JOINED_ALONG {
        join(own, along);
    }
    let outer = reach(own);
    own.iter().map(move |b| {
        std::array::from_fn(|face| {
            let at = f64::from(b[face]) / PER_LDU + offset_ldu[face % AXES];
            if b[face] == outer[face] {
                whole[face]
            } else if face == TOP {
                whole[face].min(at + stud_reach_ldu)
            } else {
                at
            }
        })
    })
}

#[derive(Clone, Copy, Debug)]
pub struct PartColumn {
    pub cell: [i32; 2],
    pub plan: [i32; 4],
    pub height: [i32; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct ColumnFrame {
    pub turn: u8,
    pub offset_ldu: [f64; AXES],
    pub stud_reach_ldu: f64,
}

pub fn turned_columns(
    columns: impl Iterator<Item = PartColumn>,
    whole: &PartBox,
    frame: &ColumnFrame,
) -> Vec<PartBox> {
    let (cos, sin) = (turn_cos(frame.turn), turn_sin(frame.turn));
    let mut own: Vec<ColumnBox> = columns
        .map(|column| {
            let [x0, z0, x1, z1] = std::array::from_fn(|corner| {
                column.cell[corner % 2] * STUD_LDU * SIXTEENTHS_PER_LDU + column.plan[corner]
            });
            let along = [cos * x0 + sin * z0, cos * x1 + sin * z1];
            let across = [cos * z0 - sin * x0, cos * z1 - sin * x1];
            [
                along[0].min(along[1]),
                column.height[0],
                across[0].min(across[1]),
                along[0].max(along[1]),
                column.height[1],
                across[0].max(across[1]),
            ]
        })
        .collect();
    if own.is_empty() {
        return Vec::new();
    }
    joined(&mut own, whole, frame.offset_ldu, frame.stud_reach_ldu).collect()
}

pub(crate) fn column_boxes(
    volumes: &LocalVolumes,
    studs: &StudSolids,
    pose: VolumePose,
    parts: &[(i32, PartBox)],
    stud_reach_ldu: f64,
) -> Option<Vec<PartBox>> {
    if pose.x % STUD_LDU != 0 || pose.z % STUD_LDU != 0 {
        return None;
    }
    let mut cells = PosedCells::default();
    cells.place(volumes, pose);
    let mut columns: FxHashMap<i32, Vec<ColumnBox>> = parts
        .iter()
        .map(|&(instance, _)| (instance, Vec::new()))
        .collect();
    for cell in 0..cells.count() {
        cells.part_boxes(cell, |instance, b| {
            if let Some(own) = columns.get_mut(&instance) {
                own.push([b.plan[0], b.bottom, b.plan[1], b.plan[2], b.top, b.plan[3]]);
            }
        });
    }
    let groups = &volumes.parts;
    let mut kept = vec![false; groups.start.len().saturating_sub(1)];
    for &group in &volumes.parts_at {
        if let Some(kept) = usize::try_from(group).ok().and_then(|g| kept.get_mut(g)) {
            *kept = true;
        }
    }
    for (group, kept) in kept.into_iter().enumerate() {
        if kept {
            continue;
        }
        for &instance in &groups.instance[groups.range(group as i32)] {
            if let Some(own) = columns.get_mut(&instance) {
                own.clear();
            }
        }
    }
    if columns.values().all(Vec::is_empty) {
        return None;
    }
    let mut out = Vec::new();
    for (instance, whole) in parts {
        let Some(own) = columns.get_mut(instance).filter(|own| !own.is_empty()) else {
            out.push(*whole);
            continue;
        };
        out.extend(joined(own, whole, [0.0; AXES], stud_reach_ldu));
    }
    let standing = studs.instance.iter().zip(&studs.solid);
    out.extend(
        standing
            .filter(|(instance, _)| columns.contains_key(instance))
            .map(|(_, &solid)| posed_box(solid, pose).map(|face| f64::from(face) / PER_LDU)),
    );
    Some(out)
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;
    use crate::axis::Axis;
    use crate::volume::CellParts;

    const CELL: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
    const STUD_REACH: f64 = 4.0;

    fn row(heights_ldu: &[[i32; 2]]) -> LocalVolumes {
        let cells = heights_ldu.len();
        LocalVolumes {
            cell_x: (0..cells as i32).collect(),
            cell_z: vec![0; cells],
            bottom_ldu: heights_ldu.iter().map(|h| h[0]).collect(),
            top_ldu: heights_ldu.iter().map(|h| h[1]).collect(),
            parts_at: (0..cells as i32).collect(),
            parts: Rc::new(CellParts {
                start: (0..=cells as u32).collect(),
                instance: vec![3; cells],
                cell_box: vec![[0, 0, CELL, CELL]; cells],
                height_box: heights_ldu
                    .iter()
                    .map(|h| h.map(|ldu| ldu * SIXTEENTHS_PER_LDU))
                    .collect(),
                ..CellParts::default()
            }),
            turn: 0,
            sixteenths_up: 0,
        }
    }

    fn at(x: i32, rot: u8) -> VolumePose {
        VolumePose {
            x,
            z: 0,
            y_plates: 1,
            rot,
        }
    }

    #[test]
    fn an_arch_stays_open_between_its_feet_and_reaches_its_whole_box_outside() {
        let arch = row(&[[0, 48], [24, 48], [24, 48], [0, 48]]);
        let whole = [-100.0, 8.0, -20.0, -20.0, 60.0, 0.0];
        assert_eq!(
            column_boxes(
                &arch,
                &StudSolids::default(),
                at(-20, 2),
                &[(3, whole)],
                STUD_REACH
            ),
            Some(vec![
                [-100.0, 8.0, -20.0, -80.0, 60.0, 0.0],
                [-80.0, 32.0, -20.0, -40.0, 60.0, 0.0],
                [-40.0, 8.0, -20.0, -20.0, 60.0, 0.0],
            ])
        );
    }

    #[test]
    fn a_low_step_leaves_room_for_its_studs_and_never_for_more_than_the_whole_part() {
        let steps = row(&[[0, 24], [0, 48], [0, 50]]);
        let whole = [0.0, 8.0, 0.0, 60.0, 59.0, 20.0];
        let tops: Vec<f64> = column_boxes(
            &steps,
            &StudSolids::default(),
            at(0, 0),
            &[(3, whole)],
            STUD_REACH,
        )
        .unwrap()
        .iter()
        .map(|b| b[TOP])
        .collect();
        assert_eq!(tops, vec![36.0, 59.0, 59.0]);
    }

    #[test]
    fn a_sideways_stud_is_in_the_way_beside_the_part_that_carries_it() {
        let brick = row(&[[0, 24]]);
        let ldu = |v: i32| v * SIXTEENTHS_PER_LDU;
        let side = StudSolids {
            instance: vec![3, 4],
            solid: vec![[20, 6, 4, 24, 18, 16].map(ldu); 2],
            axis: vec![Some(Axis::PosX); 2],
            line_start: vec![0; 3],
            line_connector: Vec::new(),
        };
        let whole = [0.0, 8.0, -24.0, 20.0, 32.0, 0.0];
        assert_eq!(
            column_boxes(&brick, &side, at(0, 1), &[(3, whole)], STUD_REACH),
            Some(vec![whole, [4.0, 14.0, -24.0, 16.0, 26.0, -20.0]])
        );
    }

    #[test]
    fn a_wheelset_turned_into_its_train_stays_open_between_its_wheels() {
        let wheel = |cell: i32, bottom: i32| PartColumn {
            cell: [0, cell],
            plan: [0, 0, CELL, CELL],
            height: [bottom, 40].map(|ldu| ldu * SIXTEENTHS_PER_LDU),
        };
        let frame = ColumnFrame {
            turn: 1,
            offset_ldu: [5.0, -8.0, 0.5],
            stud_reach_ldu: STUD_REACH,
        };
        let whole = [4.5, -8.0, -20.0, 65.5, 32.0, 1.0];
        assert_eq!(
            turned_columns(
                [wheel(0, 0), wheel(1, 16), wheel(2, 0)].into_iter(),
                &whole,
                &frame
            ),
            vec![
                [4.5, -8.0, -20.0, 25.0, 32.0, 1.0],
                [25.0, 8.0, -20.0, 45.0, 32.0, 1.0],
                [45.0, -8.0, -20.0, 65.5, 32.0, 1.0],
            ]
        );
        assert!(turned_columns(std::iter::empty(), &whole, &frame).is_empty());
    }

    #[test]
    fn a_part_with_a_column_missing_from_its_model_keeps_its_whole_box() {
        let mut hanging = row(&[[0, 24], [-16, -8], [0, 24], [0, 24]]);
        let parts = Rc::make_mut(&mut hanging.parts);
        parts.instance[3] = 4;
        hanging.cell_x.remove(1);
        hanging.cell_z.remove(1);
        hanging.bottom_ldu.remove(1);
        hanging.top_ldu.remove(1);
        hanging.parts_at.remove(1);
        let whole = [0.0, -8.0, 0.0, 60.0, 32.0, 20.0];
        let beside = [60.0, 8.0, 0.0, 80.0, 32.0, 20.0];
        assert_eq!(
            column_boxes(
                &hanging,
                &StudSolids::default(),
                at(0, 0),
                &[(3, whole), (4, beside)],
                STUD_REACH
            ),
            Some(vec![whole, beside])
        );
    }

    #[test]
    fn a_part_without_columns_keeps_its_whole_box_and_a_model_off_the_studs_is_not_split() {
        let brick = row(&[[0, 24]]);
        let whole = [0.0, 8.0, 0.0, 20.0, 36.0, 20.0];
        assert_eq!(
            column_boxes(
                &brick,
                &StudSolids::default(),
                at(0, 0),
                &[(9, whole), (3, whole)],
                STUD_REACH
            ),
            Some(vec![whole, whole])
        );
        assert_eq!(
            column_boxes(
                &brick,
                &StudSolids::default(),
                at(0, 0),
                &[(9, whole)],
                STUD_REACH
            ),
            None
        );
        assert_eq!(
            column_boxes(
                &brick,
                &StudSolids::default(),
                at(10, 0),
                &[(3, whole)],
                STUD_REACH
            ),
            None
        );
    }
}
