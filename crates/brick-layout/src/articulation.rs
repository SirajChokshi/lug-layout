use std::collections::{BTreeMap, BTreeSet};

use brick_connect::constants::gender;

use crate::model_connectors::{ModelTable, TableInstances, TableParts, TRANSFORM_FLOATS};

const PER_LDU: f64 = 16.0;

type Hinges = BTreeMap<(usize, i64, i64), (BTreeSet<usize>, [f64; 3])>;

#[derive(Debug, Clone, PartialEq)]
pub struct Articulation {
    pub rotation: [i32; 9],
    pub pivot: [f64; 3],
    pub moved: Vec<u32>,
}

#[derive(Debug, Clone, Copy)]
struct Connector {
    at: [f64; 3],
    axis: [i32; 3],
    female: bool,
    open: bool,
}

fn unit(code: i8) -> Option<[f64; 3]> {
    if !(0..=5).contains(&code) {
        return None;
    }
    let mut v = [0.0; 3];
    v[usize::try_from(code / 2).ok()?] = if code % 2 == 0 { 1.0 } else { -1.0 };
    Some(v)
}

fn connector(
    parts: &TableParts<'_>,
    instances: &TableInstances<'_>,
    instance: usize,
    index: usize,
) -> Option<Connector> {
    let part = *instances.part.get(instance)? as usize;
    let start = *parts.starts.get(part)? as usize;
    let end = *parts.starts.get(part + 1)? as usize;
    if start + index >= end {
        return None;
    }
    let face = parts.faces.get(start + index)?;
    let m = instances
        .matrices
        .get(instance * TRANSFORM_FLOATS..(instance + 1) * TRANSFORM_FLOATS)?;
    let (origin, direction) = match unit(face.axis) {
        Some(direction) => (face.origin.map(|v| f64::from(v) / PER_LDU), direction),
        None => (face.free_origin, face.free_axis),
    };
    let mut at = [0.0; 3];
    let mut axis = [0; 3];
    let mut exact = true;
    for r in 0..3 {
        at[r] = m[r * 4] * origin[0]
            + m[r * 4 + 1] * origin[1]
            + m[r * 4 + 2] * origin[2]
            + m[r * 4 + 3];
        let d = m[r * 4] * direction[0] + m[r * 4 + 1] * direction[1] + m[r * 4 + 2] * direction[2];
        if (d - d.round()).abs() > 1e-6 {
            exact = false;
        }
        axis[r] = d.round() as i32;
    }
    if !exact {
        axis = [0; 3];
    }
    Some(Connector {
        at,
        axis,
        female: face.gender == gender::FEMALE,
        open: false,
    })
}

fn rotate(rotation: &[i32; 9], v: [i32; 3]) -> [i32; 3] {
    [0, 1, 2].map(|r| (0..3).map(|c| rotation[r * 3 + c] * v[c]).sum())
}

fn rotation_down(hinge: usize, side: [i32; 3]) -> [i32; 9] {
    let mut rotation = [0; 9];
    for c in 0..3 {
        let column = if c == hinge {
            [0, 1, 2].map(|r| i32::from(r == c))
        } else if c == 1 {
            side
        } else {
            [0, -side[c], 0]
        };
        for r in 0..3 {
            rotation[r * 3 + c] = column[r];
        }
    }
    rotation
}

fn component(
    start: usize,
    edges: &[Vec<(usize, usize)>],
    cut: &BTreeSet<usize>,
    seen: &mut [bool],
) -> Vec<usize> {
    let mut out = vec![start];
    seen[start] = true;
    let mut next = 0;
    while next < out.len() {
        let at = out[next];
        next += 1;
        for &(other, edge) in &edges[at] {
            if !cut.contains(&edge) && !seen[other] {
                seen[other] = true;
                out.push(other);
            }
        }
    }
    out
}

fn shape<'a>(
    parts: &TableParts<'_>,
    instances: &TableInstances<'_>,
    shapes: &'a [brick_connect::SnapShape],
    instance: u32,
    index: u32,
) -> Option<&'a brick_connect::SnapShape> {
    let part = *instances.part.get(instance as usize)? as usize;
    let start = *parts.starts.get(part)? as usize;
    let end = *parts.starts.get(part + 1)? as usize;
    let at = start + index as usize;
    if at >= end {
        return None;
    }
    shapes.get(parts.faces.get(at)?.shape as usize)
}

pub fn articulation(
    table: &ModelTable,
    parts: &TableParts<'_>,
    instances: &TableInstances<'_>,
    shapes: &[brick_connect::SnapShape],
) -> Option<Articulation> {
    let n = instances.part.len();
    if n < 2 {
        return None;
    }
    let mut hinges: Hinges = BTreeMap::new();
    for (index, mate) in table.mates.iter().enumerate() {
        if mate.male_instance == mate.female_instance {
            continue;
        }
        let Some(c) = connector(
            parts,
            instances,
            mate.male_instance as usize,
            mate.male_connector as usize,
        ) else {
            continue;
        };
        let (Some(male), Some(female)) = (
            shape(
                parts,
                instances,
                shapes,
                mate.male_instance,
                mate.male_connector,
            ),
            shape(
                parts,
                instances,
                shapes,
                mate.female_instance,
                mate.female_connector,
            ),
        ) else {
            continue;
        };
        let spins = brick_connect::Mate::new(male, female)
            .freedom(mate.offset)
            .0;
        if !spins && !(male.sphere() && female.sphere()) {
            continue;
        }
        let hinge = if c.axis[0] != 0 {
            0
        } else if c.axis[2] != 0 {
            2
        } else {
            continue;
        };
        let other = 2 - hinge;
        let key = (
            hinge,
            (c.at[1] * PER_LDU).round() as i64,
            (c.at[other] * PER_LDU).round() as i64,
        );
        hinges
            .entry(key)
            .or_insert_with(|| (BTreeSet::new(), c.at))
            .0
            .insert(index);
    }
    if hinges.is_empty() {
        return None;
    }

    let open: BTreeSet<(u32, u32)> = table
        .exposed
        .iter()
        .map(|e| (e.instance, e.connector))
        .collect();
    let mut connectors: Vec<Vec<Connector>> = vec![Vec::new(); n];
    for (instance, out) in connectors.iter_mut().enumerate() {
        let part = instances.part[instance] as usize;
        let (Some(&start), Some(&end)) = (parts.starts.get(part), parts.starts.get(part + 1))
        else {
            continue;
        };
        for index in 0..end.saturating_sub(start) as usize {
            if let Some(mut c) = connector(parts, instances, instance, index) {
                c.open = open.contains(&(instance as u32, index as u32));
                out.push(c);
            }
        }
    }

    let mut edges = vec![Vec::new(); n];
    for (index, mate) in table.mates.iter().enumerate() {
        let (a, b) = (mate.male_instance as usize, mate.female_instance as usize);
        if a < n && b < n && a != b {
            edges[a].push((b, index));
            edges[b].push((a, index));
        }
    }

    let mut best: Option<(usize, Articulation)> = None;
    for ((hinge, _, _), (cut, pivot)) in hinges {
        let mut seen = vec![false; n];
        let mut above_cache: Vec<Option<bool>> = vec![None; n];
        let mut component_of = vec![usize::MAX; n];
        let mut choices: BTreeMap<[i32; 3], (Vec<u32>, [i32; 9])> = BTreeMap::new();
        for &edge in &cut {
            let mate = table.mates[edge];
            for start in [mate.male_instance as usize, mate.female_instance as usize] {
                if start >= n || seen[start] {
                    continue;
                }
                let group = component(start, &edges, &cut, &mut seen);
                for &i in &group {
                    component_of[i] = start;
                }
                let own: Vec<&Connector> =
                    group.iter().flat_map(|&i| connectors[i].iter()).collect();
                let above = own.iter().filter(|c| c.at[1] > pivot[1]).count();
                let lower = own.iter().filter(|c| c.at[1] < pivot[1]).count();
                if lower <= above {
                    continue;
                }
                let foot = own
                    .iter()
                    .any(|c| c.open && c.female && c.axis == [0, -1, 0] && c.at[1] < pivot[1]);
                if !foot {
                    continue;
                }
                let mut rest_above = false;
                'neighbors: for &i in &group {
                    for &(other, edge) in &edges[i] {
                        if !cut.contains(&edge) || component_of[other] == start {
                            continue;
                        }
                        if above_cache[other].is_none() {
                            let mut visited = vec![false; n];
                            let rest = component(other, &edges, &cut, &mut visited);
                            let above = rest
                                .iter()
                                .any(|&j| connectors[j].iter().any(|c| c.at[1] > pivot[1]));
                            for j in rest {
                                above_cache[j] = Some(above);
                            }
                        }
                        if above_cache[other] == Some(true) {
                            rest_above = true;
                            break 'neighbors;
                        }
                    }
                }
                if !rest_above {
                    continue;
                }
                let mut sides: BTreeMap<[i32; 3], usize> = BTreeMap::new();
                for c in &own {
                    if c.open
                        && c.female
                        && c.axis[1] == 0
                        && c.axis[hinge] == 0
                        && c.axis[2 - hinge] != 0
                        && c.at[1] < pivot[1]
                    {
                        *sides.entry(c.axis).or_default() += 1;
                    }
                }
                let Some((&side, _)) = sides.iter().max_by_key(|(_, count)| **count) else {
                    continue;
                };
                let rotation = rotation_down(hinge, side);
                let entry = choices
                    .entry(side)
                    .or_insert_with(|| (Vec::new(), rotation));
                entry.0.extend(group.iter().map(|&i| i as u32));
            }
        }
        for (_, (mut moved, rotation)) in choices {
            moved.sort_unstable();
            moved.dedup();
            if moved.is_empty() || moved.len() >= n {
                continue;
            }
            let sockets = moved
                .iter()
                .flat_map(|&i| connectors[i as usize].iter())
                .filter(|c| c.open && c.female && rotate(&rotation, c.axis) == [0, -1, 0])
                .count();
            let candidate = Articulation {
                rotation,
                pivot,
                moved,
            };
            let better = match &best {
                None => true,
                Some((count, current)) => {
                    sockets > *count || (sockets == *count && candidate.pivot[1] < current.pivot[1])
                }
            };
            if better {
                best = Some((sockets, candidate));
            }
        }
    }
    best.map(|(_, articulation)| articulation)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_connectors::{Exposed, InternalMate, TableFace};

    #[test]
    fn hinged_legs_turn_their_back_sockets_down() {
        let faces = vec![
            TableFace {
                shape: 0,
                gender: 0,
                axis: 2,
                origin: [160, 0, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 0,
                axis: 2,
                origin: [-160, 0, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 0,
                axis: 1,
                origin: [-32, -192, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 0,
                axis: 0,
                origin: [32, -192, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 0,
                origin: [-32, 0, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 3,
                origin: [-160, -448, 16],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 5,
                origin: [-160, -288, -144],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 5,
                origin: [-160, 32, -144],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 1,
                origin: [32, 0, 0],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 3,
                origin: [160, -448, 16],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 5,
                origin: [160, -288, -144],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
            TableFace {
                shape: 0,
                gender: 1,
                axis: 5,
                origin: [160, 32, -144],
                free_origin: [0.0; 3],
                free_axis: [0.0; 3],
                piece: 0,
            },
        ];
        let starts = [0, 4, 8, 12];
        let matrices: Vec<f64> = vec![
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 40.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0,
            1.0, 0.0, 28.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 28.0, 0.0, 0.0,
            1.0, 0.0,
        ];
        let parts = TableParts {
            faces: &faces,
            starts: &starts,
        };
        let instances = TableInstances {
            part: &[0, 1, 2],
            matrices: &matrices,
            submodels: None,
        };
        let mut table = ModelTable::default();
        for (male, female) in [(2, 1), (3, 2)] {
            table.mates.push(InternalMate {
                male_instance: 0,
                female_instance: female,
                male_connector: male,
                female_connector: 0,
                pass: 0,
                axis: 0,
                offset: 0,
            });
        }
        for i in 0..3u32 {
            for c in 0..starts[i as usize + 1] - starts[i as usize] {
                if (i == 0 && c >= 2) || (i > 0 && c == 0) {
                    continue;
                }
                table.exposed.push(Exposed {
                    instance: i,
                    connector: c,
                    axis: 0,
                    origin: [0; 3],
                });
            }
        }
        let shapes = |code| {
            vec![brick_connect::SnapShape::new(
                0,
                false,
                None,
                &[brick_connect::FaceSection {
                    code,
                    size: 4.0,
                    length: 4.0,
                }],
            )
            .unwrap()]
        };
        let found = articulation(&table, &parts, &instances, &shapes(brick_connect::ROUND))
            .expect("the legs can bend");
        assert_eq!(found.moved, vec![1, 2]);
        assert_eq!([found.pivot[1], found.pivot[2]], [28.0, 0.0]);
        assert_eq!(rotate(&found.rotation, [0, 0, -1]), [0, -1, 0]);
        assert_eq!(rotate(&found.rotation, [0, -1, 0]), [0, 0, 1]);
        for fixed in [
            brick_connect::AXLE,
            brick_connect::SQUARE,
            brick_connect::BOX,
        ] {
            assert_eq!(
                articulation(&table, &parts, &instances, &shapes(fixed)),
                None
            );
        }
    }
}
