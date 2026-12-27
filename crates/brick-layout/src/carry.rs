use rustc_hash::{FxHashMap, FxHashSet};

use crate::bodies::BodyWorld;
use crate::edit_checks::{EditChecks, EditError, EditWorlds};
use crate::units::{SIXTEENTHS_PER_LDU, STUD_LDU};

const AREA_EPSILON: f64 = 1e-6;
const TABLE_TOP: i32 = 0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CarryItem {
    Model(i32),
    Layer(usize),
    Free,
}

#[derive(Clone, Debug, Default)]
pub struct CarryLayer {
    pub connector_owner: Option<i32>,
    pub rings: Vec<Vec<f64>>,
    pub undersides: Vec<f64>,
    pub tops: Vec<f64>,
}

fn clip(points: &[[f64; 2]], axis: usize, limit: f64, keep_above: bool) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(points.len() + 2);
    let inside = |p: [f64; 2]| {
        if keep_above {
            p[axis] >= limit
        } else {
            p[axis] <= limit
        }
    };
    for i in 0..points.len() {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        if inside(a) {
            out.push(a);
        }
        if inside(a) != inside(b) {
            let t = (limit - a[axis]) / (b[axis] - a[axis]);
            out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
        }
    }
    out
}

pub fn ring_meets_rect(ring: &[f64], rect: [f64; 4]) -> bool {
    if ring.len() < 6 {
        return false;
    }
    let mut points: Vec<[f64; 2]> = ring
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| [p[0], p[1]])
        .collect();
    points = clip(&points, 0, rect[0], true);
    points = clip(&points, 0, rect[2], false);
    points = clip(&points, 1, rect[1], true);
    points = clip(&points, 1, rect[3], false);
    let mut area = 0.0;
    for i in 0..points.len() {
        let a = points[i];
        let b = points[(i + 1) % points.len()];
        area += (a[0] - rect[0]) * (b[1] - rect[1]) - (b[0] - rect[0]) * (a[1] - rect[1]);
    }
    area.abs() > AREA_EPSILON
}

fn matches(heights: &[f64], height: f64) -> bool {
    heights.iter().any(|&h| (h - height).abs() < 1e-6)
}

fn layer_contacts(worlds: &EditWorlds<'_>, layer: &CarryLayer) -> (Vec<i32>, Vec<i32>) {
    let mut under = Vec::new();
    let mut above = Vec::new();
    let unit = f64::from(SIXTEENTHS_PER_LDU);
    let stud = f64::from(STUD_LDU);
    for ring in &layer.rings {
        if ring.len() < 6 || ring.iter().any(|v| !v.is_finite()) {
            continue;
        }
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for p in ring.as_chunks::<2>().0.iter() {
            bounds[0] = bounds[0].min(p[0]);
            bounds[1] = bounds[1].min(p[1]);
            bounds[2] = bounds[2].max(p[0]);
            bounds[3] = bounds[3].max(p[1]);
        }
        let x0 = (bounds[0] / stud).floor() as i32;
        let x1 = ((bounds[2] / stud).ceil() as i32).saturating_sub(1);
        let z0 = (bounds[1] / stud).floor() as i32;
        let z1 = ((bounds[3] / stud).ceil() as i32).saturating_sub(1);
        for x in x0..=x1 {
            for z in z0..=z1 {
                worlds
                    .bodies
                    .volumes
                    .index
                    .cell_boxes_at(x, z, |owner, cell| {
                        if cell.top <= cell.bottom {
                            return;
                        }
                        let below = matches(&layer.undersides, f64::from(cell.top) / unit);
                        let over = matches(&layer.tops, f64::from(cell.bottom) / unit);
                        if !below && !over {
                            return;
                        }
                        let rect = cell.plan.map(|v| f64::from(v) / unit);
                        if !ring_meets_rect(ring, rect) {
                            return;
                        }
                        if below && !under.contains(&owner) {
                            under.push(owner);
                        }
                        if over && !above.contains(&owner) {
                            above.push(owner);
                        }
                    });
            }
        }
    }
    (under, above)
}

#[derive(Default)]
struct Resting {
    under: FxHashMap<i32, Vec<i32>>,
}

impl Resting {
    fn under(&mut self, bodies: &BodyWorld, owner: i32) -> &[i32] {
        self.under
            .entry(owner)
            .or_insert_with(|| bodies.resting_under(owner))
    }

    fn holding_up(&mut self, bodies: &BodyWorld, owner: i32) -> Vec<i32> {
        let under = self.under(bodies, owner).to_vec();
        let stands_on: Vec<i32> = under
            .iter()
            .copied()
            .filter(|&holder| !self.under(bodies, holder).contains(&owner))
            .collect();
        let raised = bodies.volumes.index.lowest_of(owner) > Some(0);
        if stands_on.is_empty() && raised {
            under
        } else {
            stands_on
        }
    }
}

pub fn carried(
    checks: &mut EditChecks,
    worlds: &mut EditWorlds<'_>,
    candidates: &[CarryItem],
    layers: &[CarryLayer],
) -> Result<Vec<u32>, EditError> {
    let mut holders: FxHashMap<CarryItem, Vec<CarryItem>> = FxHashMap::default();
    let moving: FxHashSet<CarryItem> = candidates.iter().copied().collect();
    let mut resting = Resting::default();

    for &candidate in candidates {
        if let CarryItem::Model(owner) = candidate {
            if worlds.bodies.holds(owner) {
                let found = resting.holding_up(worlds.bodies, owner);
                holders
                    .entry(candidate)
                    .or_default()
                    .extend(found.into_iter().map(CarryItem::Model));
            }
        }
    }

    let mut connector_layers: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
    let mut supported_layers: Vec<Vec<i32>> = Vec::with_capacity(layers.len());
    for (index, layer) in layers.iter().enumerate() {
        let (under, above) = layer_contacts(worlds, layer);
        for &owner in &under {
            holders
                .entry(CarryItem::Layer(index))
                .or_default()
                .push(CarryItem::Model(owner));
        }
        for owner in above {
            holders
                .entry(CarryItem::Model(owner))
                .or_default()
                .push(CarryItem::Layer(index));
        }
        if let Some(owner) = layer.connector_owner {
            connector_layers.entry(owner).or_default().push(index);
        }
        supported_layers.push(under);
    }

    let mut mates: FxHashMap<CarryItem, Vec<(CarryItem, bool)>> = FxHashMap::default();
    for &candidate in candidates {
        let CarryItem::Model(owner) = candidate else {
            continue;
        };
        let placed = worlds.solver.placed_at(owner);
        let Some(at) = placed.filter(|_| worlds.bodies.holds(owner)) else {
            continue;
        };
        let mut partners: Vec<(i32, bool)> = Vec::new();
        worlds.solver.mating(at.part, at.pose, |partner, holding| {
            partners.push((partner, holding));
        })?;
        let lain_on = checks.stud_top_holders(worlds, owner);
        let under = holders.entry(candidate).or_default();
        under.extend(
            lain_on
                .iter()
                .filter(|&&holder| worlds.bodies.holds(holder))
                .map(|&holder| CarryItem::Model(holder)),
        );
        for &(partner, holding) in &partners {
            if worlds.bodies.holds(partner) {
                let joined = (CarryItem::Model(partner), holding);
                mates.entry(candidate).or_default().push(joined);
            }
        }
        for holder in partners.iter().map(|(partner, _)| partner).chain(lain_on) {
            under.extend(
                connector_layers
                    .get(holder)
                    .into_iter()
                    .flatten()
                    .filter(|&&index| !supported_layers[index].contains(&owner))
                    .map(|&index| CarryItem::Layer(index)),
            );
        }
    }

    let grounded = |item: &CarryItem| match *item {
        CarryItem::Model(owner) => {
            let lowest = worlds.bodies.volumes.index.lowest_of(owner);
            lowest.is_none_or(|bottom| bottom <= TABLE_TOP)
        }
        CarryItem::Layer(_) | CarryItem::Free => true,
    };
    let mut resting: FxHashMap<CarryItem, Vec<CarryItem>> = FxHashMap::default();
    let mut held: FxHashMap<CarryItem, Vec<CarryItem>> = FxHashMap::default();
    let mut stays: FxHashSet<CarryItem> = FxHashSet::default();
    let mut left = Vec::new();
    for &candidate in candidates {
        let under = holders.get(&candidate).into_iter().flatten();
        for &holder in under.filter(|&&holder| holder != candidate) {
            resting.entry(holder).or_default().push(candidate);
            held.entry(holder).or_default().push(candidate);
            if !moving.contains(&holder) {
                left.push(candidate);
            }
        }
        for &(partner, holding) in mates.get(&candidate).into_iter().flatten() {
            if holding {
                held.entry(partner).or_default().push(candidate);
            }
        }
    }
    loop {
        spread(left, &resting, &mut stays);
        let mut goes = stays.clone();
        let from = candidates.iter().filter(|item| !stays.contains(item));
        spread(from.copied().filter(grounded).collect(), &held, &mut goes);
        left = candidates
            .iter()
            .copied()
            .filter(|candidate| {
                let mut joined = mates.get(candidate).into_iter().flatten();
                !goes.contains(candidate)
                    && joined
                        .any(|(partner, _)| !moving.contains(partner) || stays.contains(partner))
            })
            .collect();
        if left.is_empty() {
            break;
        }
    }
    Ok(candidates
        .iter()
        .map(|candidate| u32::from(!stays.contains(candidate)))
        .collect())
}

fn spread(
    mut from: Vec<CarryItem>,
    along: &FxHashMap<CarryItem, Vec<CarryItem>>,
    reached: &mut FxHashSet<CarryItem>,
) {
    while let Some(item) = from.pop() {
        if reached.insert(item) {
            from.extend(along.get(&item).into_iter().flatten());
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct LayerInput {
    pub connector_owner: Option<i32>,
    pub rings: Vec<Vec<f64>>,
    pub bottom: f64,
    pub surface: f64,
    pub top: f64,
    pub level: f64,
}

pub trait CarryLayers {
    fn layer(&self, input: LayerInput) -> CarryLayer;
}

pub type PlanRect = [f64; 4];

pub struct TableSubject {
    pub anchor: [f64; 2],
    pub footing: Vec<PlanRect>,
    pub fallback: Option<PlanRect>,
    pub covered_tables: Vec<usize>,
}

pub fn tables_holding(
    tables: &[PlanRect],
    overhang_ldu: f64,
    subjects: &[TableSubject],
    carrying: bool,
) -> Vec<u32> {
    let mut out = Vec::new();
    for subject in subjects {
        let [x, z] = subject.anchor;
        let mut standing: Vec<PlanRect> = subject
            .footing
            .iter()
            .map(|r| [x + r[0], z + r[1], x + r[2], z + r[3]])
            .collect();
        if carrying && standing.is_empty() {
            standing.extend(subject.fallback);
        }
        let meets =
            |r: &PlanRect, t: &PlanRect| r[0] < t[2] && t[0] < r[2] && r[1] < t[3] && t[1] < r[3];
        let mut touched: Vec<(usize, Vec<PlanRect>)> = Vec::new();
        for (index, table) in tables.iter().enumerate() {
            let on: Vec<_> = standing
                .iter()
                .copied()
                .filter(|r| meets(r, table))
                .collect();
            if !on.is_empty() || subject.covered_tables.contains(&index) {
                touched.push((index, on));
            }
        }
        let alone: Vec<usize> = touched
            .iter()
            .map(|&(index, _)| index)
            .filter(|&index| {
                touched.iter().all(|(other, on)| {
                    index == *other
                        || carrying
                            && !subject.covered_tables.contains(other)
                            && barely_past(tables[index], tables[*other], on, overhang_ldu)
                })
            })
            .collect();
        if let [index] = alone[..] {
            out.extend([1, index as u32]);
        } else {
            out.push(touched.len() as u32);
            out.extend(touched.iter().map(|&(index, _)| index as u32));
        }
    }
    out
}

fn barely_past(beside: PlanRect, table: PlanRect, standing: &[PlanRect], slack: f64) -> bool {
    let mut deepest = f64::NEG_INFINITY;
    for d in 0..2 {
        let after = beside[d + 2] <= table[d];
        if after || table[d + 2] <= beside[d] {
            for r in standing {
                deepest = deepest.max(if after {
                    r[d + 2] - table[d]
                } else {
                    table[d + 2] - r[d]
                });
            }
        }
    }
    deepest > f64::NEG_INFINITY && deepest <= slack
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;
    use crate::bodies::Body;
    use crate::stud_clearance::StudSolids;
    use crate::technic_fit::{TechnicSet, NO_TECHNIC_ITEM};
    use crate::volume::{CellParts, LocalVolumes, VolumePose};

    const CELL_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
    const SLOTTED: &[(i32, &[[i32; 2]])] = &[(0, &[[0, 24], [32, 56]])];
    const ON_THE_SEAM: i32 = 1;
    const PINNED: i32 = 2;
    const BESIDE: i32 = 3;

    fn stand(bodies: &mut BodyWorld, owner: i32, columns: &[(i32, &[[i32; 2]])]) {
        let key = owner as u64;
        let mut start = vec![0];
        for (_, parts) in columns {
            start.push(start[start.len() - 1] + parts.len() as u32);
        }
        let heights: Vec<[i32; 2]> = columns
            .iter()
            .flat_map(|(_, parts)| {
                parts
                    .iter()
                    .map(|part| part.map(|v| v * SIXTEENTHS_PER_LDU))
            })
            .collect();
        let volumes = LocalVolumes {
            cell_x: columns.iter().map(|&(x, _)| x).collect(),
            cell_z: vec![0; columns.len()],
            bottom_ldu: columns.iter().map(|(_, parts)| parts[0][0]).collect(),
            top_ldu: columns
                .iter()
                .map(|(_, parts)| parts[parts.len() - 1][1])
                .collect(),
            parts_at: (0..columns.len() as i32).collect(),
            parts: Rc::new(CellParts {
                start,
                instance: vec![0; heights.len()],
                cell_box: vec![[0, 0, CELL_SIXTEENTHS, CELL_SIXTEENTHS]; heights.len()],
                height_box: heights,
                surfaces: Rc::default(),
                owners: Rc::from([]),
            }),
            turn: 0,
            sixteenths_up: 0,
        };
        bodies.load_volumes(key, volumes).unwrap();
        let body = Body {
            volumes: key,
            technic: TechnicSet {
                item_of_instance: vec![NO_TECHNIC_ITEM],
                feature_start: vec![0],
                ..TechnicSet::default()
            },
            studs: StudSolids {
                line_start: vec![0],
                ..StudSolids::default()
            },
            ..Body::default()
        };
        bodies.load_body(key, body).unwrap();
        let pose = VolumePose {
            x: 0,
            z: 0,
            y_plates: 0,
            rot: 0,
        };
        bodies.name_item(0, &[]);
        bodies.add(owner, key, pose, 0).unwrap();
    }

    fn holding_up(bodies: &BodyWorld, owner: i32) -> Vec<i32> {
        let mut found = Resting::default().holding_up(bodies, owner);
        found.sort_unstable();
        found
    }

    #[test]
    fn a_sign_held_only_by_the_slot_it_is_pinned_in_hangs_from_that_building() {
        let mut bodies = BodyWorld::default();
        stand(&mut bodies, ON_THE_SEAM, SLOTTED);
        stand(&mut bodies, PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
        assert_eq!(holding_up(&bodies, PINNED), [ON_THE_SEAM]);
        assert_eq!(holding_up(&bodies, ON_THE_SEAM), [] as [i32; 0]);
    }

    #[test]
    fn a_module_that_stands_on_the_table_or_on_another_is_not_held_up_by_the_one_pinned_beside_it()
    {
        let mut bodies = BodyWorld::default();
        stand(&mut bodies, ON_THE_SEAM, SLOTTED);
        stand(&mut bodies, PINNED, &[(0, &[[24, 32]]), (-1, &[[0, 32]])]);
        assert_eq!(holding_up(&bodies, PINNED), [] as [i32; 0]);

        let mut bodies = BodyWorld::default();
        stand(&mut bodies, ON_THE_SEAM, SLOTTED);
        stand(&mut bodies, PINNED, &[(0, &[[24, 32]]), (-1, &[[24, 32]])]);
        stand(&mut bodies, BESIDE, &[(-1, &[[0, 24]])]);
        assert_eq!(holding_up(&bodies, PINNED), [BESIDE]);
    }
}
