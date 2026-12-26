use std::sync::atomic::{AtomicU64, Ordering};

use rustc_hash::FxHashMap;

use super::connectors::StudConnectors;
use crate::turn::QuarterTurn;
use crate::units::{stud_phase, STUD_SIXTEENTHS};

const WORD_SHIFT: i32 = 6;
const WORD_MASK: i32 = 63;
const STUD_CENTRE_SIXTEENTHS: i32 = STUD_SIXTEENTHS / 2;

static NEXT_KEY: AtomicU64 = AtomicU64::new(1);

pub fn partner_phase(phase: i32) -> i32 {
    stud_phase(STUD_CENTRE_SIXTEENTHS - phase)
}

pub fn centred_cell(turned16: i32) -> i32 {
    (turned16 + partner_phase(stud_phase(turned16)) - STUD_CENTRE_SIXTEENTHS) / STUD_SIXTEENTHS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Group {
    pub class: u32,
    pub axis_sign: i32,
    pub y: i32,
    pub min_x: i32,
    pub min_z: i32,
    pub rows: i32,
    pub words: i32,
    pub raster_offset: u32,
    pub members: (u32, u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Member {
    pub connector: u32,
    pub cell_x: i32,
    pub cell_z: i32,
    pub provenance: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StudPhases {
    key: u64,
    connectors: usize,
    turn_phases: [u32; 5],
    phase_key: Vec<i32>,
    phase_groups: Vec<u32>,
    phase_members: Vec<u32>,
    groups: Vec<Group>,
    members: Vec<Member>,
    raster: Vec<u64>,
}

type GroupKey = (u8, i32, u32, i32, i32);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Entry {
    turn: u8,
    key: i32,
    class: u32,
    axis_sign: i32,
    y: i32,
    cell_x: i32,
    cell_z: i32,
    connector: u32,
    provenance: u8,
}

impl StudPhases {
    pub fn build(connectors: &StudConnectors, classes: &[u32]) -> Self {
        let mut entries = Vec::new();
        for turn in QuarterTurn::ALL {
            for (i, ((origin, axis, provenance), &class)) in
                connectors.iter().zip(classes).enumerate()
            {
                let Some(axis) = axis else {
                    continue;
                };
                let axis_sign = axis.vertical_sign();
                if axis_sign == 0 {
                    continue;
                }
                let [x, y, z] = origin;
                let (tx, tz) = turn.rotate(x, z);
                entries.push(Entry {
                    turn: turn.index(),
                    key: stud_phase(tx) * STUD_SIXTEENTHS + stud_phase(tz),
                    class,
                    axis_sign,
                    y,
                    cell_x: centred_cell(tx),
                    cell_z: centred_cell(tz),
                    connector: i as u32,
                    provenance,
                });
            }
        }
        let entries = grouped(&entries);
        let mut phases = StudPhases {
            key: NEXT_KEY.fetch_add(1, Ordering::Relaxed),
            connectors: connectors.len(),
            turn_phases: [0; 5],
            phase_key: Vec::new(),
            phase_groups: Vec::new(),
            phase_members: Vec::new(),
            groups: Vec::new(),
            members: Vec::with_capacity(entries.len()),
            raster: Vec::new(),
        };
        let mut bounds: Vec<(i32, i32, i32, i32)> = Vec::new();
        for (k, entry) in entries.iter().enumerate() {
            let previous = k.checked_sub(1).map(|p| &entries[p]);
            let new_phase = previous.is_none_or(|p| p.turn != entry.turn || p.key != entry.key);
            let new_group = new_phase
                || previous.is_some_and(|p| {
                    p.class != entry.class || p.axis_sign != entry.axis_sign || p.y != entry.y
                });
            if new_phase {
                phases.phase_key.push(entry.key);
                phases.phase_groups.push(phases.groups.len() as u32);
                phases.phase_members.push(k as u32);
                let phase_count = phases.phase_key.len() as u32;
                for t in usize::from(entry.turn) + 1..phases.turn_phases.len() {
                    phases.turn_phases[t] = phase_count;
                }
            }
            if new_group {
                phases.groups.push(Group {
                    class: entry.class,
                    axis_sign: entry.axis_sign,
                    y: entry.y,
                    min_x: 0,
                    min_z: 0,
                    rows: 0,
                    words: 0,
                    raster_offset: 0,
                    members: (k as u32, k as u32),
                });
                bounds.push((entry.cell_x, entry.cell_z, entry.cell_x, entry.cell_z));
            }
            let g = phases.groups.len() - 1;
            phases.groups[g].members.1 = k as u32 + 1;
            let b = &mut bounds[g];
            *b = (
                b.0.min(entry.cell_x),
                b.1.min(entry.cell_z),
                b.2.max(entry.cell_x),
                b.3.max(entry.cell_z),
            );
            phases.members.push(Member {
                connector: entry.connector,
                cell_x: entry.cell_x,
                cell_z: entry.cell_z,
                provenance: entry.provenance,
            });
        }
        phases.phase_groups.push(phases.groups.len() as u32);
        phases.phase_members.push(phases.members.len() as u32);
        phases.rasterize(&bounds);
        phases
    }

    fn rasterize(&mut self, bounds: &[(i32, i32, i32, i32)]) {
        let mut words = 0u32;
        for (group, &(min_x, min_z, max_x, max_z)) in self.groups.iter_mut().zip(bounds) {
            group.min_x = min_x;
            group.min_z = min_z;
            group.rows = max_z - min_z + 1;
            group.words = ((max_x - min_x) >> WORD_SHIFT) + 1;
            group.raster_offset = words;
            words += (group.rows * group.words) as u32;
        }
        self.raster = vec![0; words as usize];
        for group in &self.groups {
            for member in &self.members[group.members.0 as usize..group.members.1 as usize] {
                let bx = member.cell_x - group.min_x;
                let bz = member.cell_z - group.min_z;
                let word = group.raster_offset as i32 + bz * group.words + (bx >> WORD_SHIFT);
                self.raster[word as usize] |= 1u64 << (bx & WORD_MASK);
            }
        }
    }

    pub fn key(&self) -> u64 {
        self.key
    }

    pub fn connectors(&self) -> usize {
        self.connectors
    }

    pub fn phase_at(&self, turn: QuarterTurn, phase_x: i32, phase_z: i32) -> Option<usize> {
        let key = partner_phase(phase_x) * STUD_SIXTEENTHS + partner_phase(phase_z);
        let t = usize::from(turn.index());
        let range = self.turn_phases[t] as usize..self.turn_phases[t + 1] as usize;
        let keys = &self.phase_key[range.clone()];
        keys.binary_search(&key).ok().map(|at| range.start + at)
    }

    pub fn groups_of(&self, phase: usize) -> std::ops::Range<usize> {
        self.phase_groups[phase] as usize..self.phase_groups[phase + 1] as usize
    }

    pub fn group(&self, group: usize) -> &Group {
        &self.groups[group]
    }

    pub fn members_of(&self, group: &Group) -> &[Member] {
        &self.members[group.members.0 as usize..group.members.1 as usize]
    }

    pub fn raster(&self, group: &Group) -> &[u64] {
        let start = group.raster_offset as usize;
        &self.raster[start..start + (group.rows * group.words) as usize]
    }
}

impl Entry {
    fn group(&self) -> GroupKey {
        (self.turn, self.key, self.class, self.axis_sign, self.y)
    }
}

fn grouped(by_turn_and_connector: &[Entry]) -> Vec<Entry> {
    let mut known: FxHashMap<GroupKey, usize> = FxHashMap::default();
    let mut groups: Vec<(GroupKey, usize)> = Vec::new();
    let mut last = None;
    let group_of: Vec<usize> = by_turn_and_connector
        .iter()
        .map(|entry| {
            let key = entry.group();
            let group = match last {
                Some((same, group)) if same == key => group,
                _ => *known.entry(key).or_insert_with(|| {
                    groups.push((key, 0));
                    groups.len() - 1
                }),
            };
            last = Some((key, group));
            groups[group].1 += 1;
            group
        })
        .collect();
    let mut order: Vec<usize> = (0..groups.len()).collect();
    brick_math::sort_by_key(&mut order, |&group| groups[group].0);
    let mut next = vec![0; groups.len()];
    let mut from = 0;
    for group in order {
        next[group] = from;
        from += groups[group].1;
    }
    let mut sorted = by_turn_and_connector.to_vec();
    for (entry, group) in by_turn_and_connector.iter().zip(group_of) {
        sorted[next[group]] = *entry;
        next[group] += 1;
    }
    sorted
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_studs_in_the_order_a_full_sort_gives() {
        let mut seed = 12345u32;
        let mut next = |bound: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (seed >> 16) % bound
        };
        for count in [0, 1, 7, 90, 600] {
            let mut entries = Vec::new();
            for turn in QuarterTurn::ALL {
                for connector in 0..count {
                    entries.push(Entry {
                        turn: turn.index(),
                        key: next(3) as i32 * STUD_SIXTEENTHS,
                        class: next(3),
                        axis_sign: if next(2) == 0 { -1 } else { 1 },
                        y: next(4) as i32 * -32,
                        cell_x: next(50) as i32 - 25,
                        cell_z: next(50) as i32 - 25,
                        connector,
                        provenance: next(3) as u8,
                    });
                }
            }
            let grouped = grouped(&entries);
            entries.sort_by_key(|e| (e.group(), e.connector));
            assert_eq!(grouped, entries);
        }
    }
}
