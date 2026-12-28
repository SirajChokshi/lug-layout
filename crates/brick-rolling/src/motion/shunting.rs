use super::*;
use crate::gear::{turned_geometry, vehicle_length, GEOMETRY_FIELDS};
use crate::riding::REPRESENTATION_GUARD_LDU;

const EPS: f64 = REPRESENTATION_GUARD_LDU;
const COUPLER: i32 = 1;

#[derive(Clone)]
struct Line {
    edge: i32,
    offset: f64,
    edges: Vec<i32>,
}

struct LineOwner<'a> {
    track: &'a Track,
    line: &'a Line,
}

impl LineOwner<'_> {
    fn at(&self, distance: f64) -> (usize, f64) {
        let mut edge = self.line.edge as usize;
        let mut offset = self.line.offset - distance;
        let mut i = 0;
        while offset < 0.0 && i + 1 < self.line.edges.len() {
            i += 1;
            edge = self.line.edges[i] as usize;
            offset += self.track.edge_length[edge];
        }
        (edge, offset.max(0.0))
    }
}

impl TrailOwner for LineOwner<'_> {
    fn point_behind(&self, _trail: &Trail, distance: f64) -> [f64; 2] {
        let (edge, s) = self.at(distance);
        self.track.point(edge, s)
    }

    fn lift_behind(&self, _trail: &Trail, distance: f64) -> f64 {
        let (edge, s) = self.at(distance);
        self.track.lift(edge, s)
    }

    fn edge_behind(&self, _trail: &Trail, distance: f64) -> i32 {
        self.at(distance).0 as i32
    }
}

struct Plan {
    line: Line,
    vehicles: Vec<(usize, bool)>,
    reversed: bool,
    speeds: [f64; 3],
}

#[derive(Clone, Copy)]
struct Join {
    front: usize,
    rear: usize,
    front_turned: bool,
    rear_turned: bool,
}

impl Railway {
    pub fn set_couplers(&mut self, ends: Vec<[i32; 2]>) {
        self.coupler_ends = ends;
    }

    pub fn trail_edges(&self, t: usize) -> Vec<i32> {
        let train = self.trains[t];
        if !train.active {
            return Vec::new();
        }
        (0..train.trail.count)
            .map(|i| train.trail.back(&self.path, i))
            .collect()
    }

    pub fn active(&self, t: usize) -> bool {
        self.trains.get(t).is_some_and(|train| train.active)
    }

    fn standing(&self, t: usize) -> bool {
        self.trains.get(t).is_some_and(|train| {
            train.active
                && train.speed == 0.0
                && train.derail_speed == 0.0
                && train.offset <= self.track.edge_length[train.edge as usize]
        })
    }

    fn length_of(&self, edge: i32) -> f64 {
        self.track.edge_length[edge as usize]
    }

    fn connects(&self, from: i32, to: i32) -> bool {
        let start = self.track.successor_start[from as usize] as usize;
        let end = self.track.successor_start[from as usize + 1] as usize;
        self.track.successors[start..end].contains(&to)
    }

    fn walk_back(&self, line: &Line, distance: f64) -> Option<(usize, f64)> {
        let mut remaining = distance - line.offset;
        if remaining <= 0.0 {
            return Some((0, -remaining));
        }
        for (i, &edge) in line.edges.iter().enumerate().skip(1) {
            remaining -= self.length_of(edge);
            if remaining <= EPS {
                return Some((i, (-remaining).max(0.0)));
            }
        }
        None
    }

    fn turned_line(&self, line: &Line, length: f64) -> Option<Line> {
        let (i, offset) = self.walk_back(line, length)?;
        let edges: Vec<i32> = line.edges[..=i]
            .iter()
            .rev()
            .map(|&edge| self.track.reverse_edge[edge as usize])
            .collect();
        let edge = edges[0];
        Some(Line {
            edge,
            offset: self.length_of(line.edges[i]) - offset,
            edges,
        })
    }

    fn line(&mut self, t: usize) -> Option<Line> {
        self.sync_in(t);
        self.pose_train(t, false, false);
        self.sync_out(t);
        let train = self.trains[t];
        let line = Line {
            edge: train.edge,
            offset: train.offset,
            edges: (0..train.trail.count)
                .map(|i| train.trail.back(&self.path, i))
                .collect(),
        };
        if train.reversed {
            self.turned_line(&line, train.body_length)
        } else {
            Some(line)
        }
    }

    fn behind(&self, line: &Line, distance: f64) -> Option<Line> {
        let (i, offset) = self.walk_back(line, distance)?;
        Some(Line {
            edge: line.edges[i],
            offset,
            edges: line.edges[i..].to_vec(),
        })
    }

    fn joined(&mut self, join: Join, front: &Line, front_length: f64, rear: &Line) -> Option<Line> {
        let mut candidates: Vec<(Line, f64)> = Vec::new();
        let mut start = front.offset;
        for i in 0..front.edges.len() {
            let edge = front.edges[i];
            if i > 0 {
                start += self.length_of(edge);
            }
            if edge == rear.edge {
                let distance = start - rear.offset;
                if distance > 0.0 {
                    let mut edges = front.edges[..=i].to_vec();
                    edges.extend_from_slice(&rear.edges[1..]);
                    candidates.push((
                        Line {
                            edge: front.edge,
                            offset: front.offset,
                            edges,
                        },
                        distance,
                    ));
                }
            }
        }
        if let Some(&last) = front.edges.last() {
            if self.connects(rear.edge, last) {
                let mut edges = front.edges.clone();
                edges.extend_from_slice(&rear.edges);
                candidates.push((
                    Line {
                        edge: front.edge,
                        offset: front.offset,
                        edges,
                    },
                    start + self.length_of(rear.edge) - rear.offset,
                ));
            }
        }

        let f = self.trains[join.front];
        let r = self.trains[join.rear];
        let mut geometry: Vec<[f64; GEOMETRY_FIELDS]> = (0..f.vehicle_count)
            .map(|k| {
                let v = if join.front_turned {
                    f.vehicle_start + f.vehicle_count - 1 - k
                } else {
                    f.vehicle_start + k
                };
                let g = self.geometry[v];
                if join.front_turned {
                    turned_geometry(&g)
                } else {
                    g
                }
            })
            .collect();
        let next = if join.rear_turned {
            turned_geometry(&self.geometry[r.vehicle_start + r.vehicle_count - 1])
        } else {
            self.geometry[r.vehicle_start]
        };
        geometry.push(next);

        candidates.sort_by(|a, b| {
            (a.1 - front_length)
                .abs()
                .total_cmp(&(b.1 - front_length).abs())
        });
        for (line, distance) in candidates {
            let expected = self.poser.distance_to_vehicle(
                &LineOwner {
                    track: &self.track,
                    line: &line,
                },
                &f.trail,
                &geometry,
                0,
                f.vehicle_count,
            );
            if (distance - expected).abs() <= EPS || (distance - front_length).abs() <= EPS {
                return Some(line);
            }
        }
        None
    }

    fn end_coupler(&self, t: usize, rear: bool) -> i32 {
        let train = self.trains[t];
        let v = if rear {
            train.vehicle_start + train.vehicle_count - 1
        } else {
            train.vehicle_start
        };
        self.coupler_ends
            .get(v)
            .map_or(0, |ends| ends[usize::from(rear)])
    }

    fn oriented(&mut self, t: usize, turned: bool) -> Option<(Line, f64)> {
        let line = self.line(t)?;
        let length = self.trains[t].body_length;
        if turned {
            Some((self.turned_line(&line, length)?, length))
        } else {
            Some((line, length))
        }
    }

    fn find_join(&mut self, t: usize, other: usize) -> Option<(Join, Line)> {
        if t == other || !self.standing(t) || !self.standing(other) {
            return None;
        }
        for other_ahead in [false, true] {
            for turned in [false, true] {
                let (front, rear, front_turned, rear_turned) = if other_ahead {
                    (other, t, turned, false)
                } else {
                    (t, other, false, turned)
                };
                if self.end_coupler(front, !front_turned) != COUPLER
                    || self.end_coupler(rear, rear_turned) != COUPLER
                {
                    continue;
                }
                let Some((front_line, front_length)) = self.oriented(front, front_turned) else {
                    continue;
                };
                let Some((rear_line, _)) = self.oriented(rear, rear_turned) else {
                    continue;
                };
                let join = Join {
                    front,
                    rear,
                    front_turned,
                    rear_turned,
                };
                if let Some(line) = self.joined(join, &front_line, front_length, &rear_line) {
                    return Some((join, line));
                }
            }
        }
        None
    }

    pub fn coupling(&mut self, t: usize) -> Option<(usize, bool, bool)> {
        self.sync_all_in();
        if !self.standing(t) {
            return None;
        }
        for other in 0..self.trains.len() {
            if let Some((join, _)) = self.find_join(t, other) {
                let turned = if join.front == other {
                    join.front_turned
                } else {
                    join.rear_turned
                };
                return Some((other, join.front == other, turned));
            }
        }
        None
    }

    fn picks(&self, t: usize, turned: bool) -> Vec<(usize, bool)> {
        let train = self.trains[t];
        let mut picks: Vec<(usize, bool)> = (train.vehicle_start
            ..train.vehicle_start + train.vehicle_count)
            .map(|v| (v, turned))
            .collect();
        if turned {
            picks.reverse();
        }
        picks
    }

    pub fn couple(&mut self, t: usize, other: usize) -> bool {
        self.sync_all_in();
        let Some((join, line)) = self.find_join(t, other) else {
            return false;
        };
        let mut vehicles = self.picks(join.front, join.front_turned);
        vehicles.extend(self.picks(join.rear, join.rear_turned));
        let a = self.trains[t];
        let b = self.trains[other];
        let plan = Plan {
            line,
            vehicles,
            reversed: a.reversed,
            speeds: [
                a.max_speed.min(b.max_speed),
                a.acceleration.min(b.acceleration),
                a.braking.min(b.braking),
            ],
        };
        let mut plans = self.current_plans();
        plans[t] = Some(plan);
        plans[other] = None;
        self.apply_plans(plans, &[t, other]);
        true
    }

    pub fn uncouple(&mut self, t: usize, cut: usize, keep_rear: bool) -> Option<usize> {
        self.sync_all_in();
        if !self.standing(t) {
            return None;
        }
        let train = self.trains[t];
        if cut == 0 || cut >= train.vehicle_count {
            return None;
        }
        let before = train.vehicle_start + cut - 1;
        let after = before + 1;
        if self.coupler_ends.get(before).map(|e| e[1]) != Some(COUPLER)
            || self.coupler_ends.get(after).map(|e| e[0]) != Some(COUPLER)
        {
            return None;
        }
        let line = self.line(t)?;
        let distance = self.poser.distance_to_vehicle(
            &LineOwner {
                track: &self.track,
                line: &line,
            },
            &train.trail,
            &self.geometry,
            train.vehicle_start,
            cut,
        );
        let rear_line = self.behind(&line, distance)?;
        let picks = self.picks(t, false);
        let speeds = [train.max_speed, train.acceleration, train.braking];
        let front = Plan {
            line,
            vehicles: picks[..cut].to_vec(),
            reversed: train.reversed,
            speeds,
        };
        let rear = Plan {
            line: rear_line,
            vehicles: picks[cut..].to_vec(),
            reversed: train.reversed,
            speeds,
        };
        let mut plans = self.current_plans();
        let added = match plans.iter().position(Option::is_none) {
            Some(slot) => slot,
            None => {
                plans.push(None);
                plans.len() - 1
            }
        };
        if keep_rear {
            plans[t] = Some(rear);
            plans[added] = Some(front);
        } else {
            plans[t] = Some(front);
            plans[added] = Some(rear);
        }
        self.apply_plans(plans, &[t, added]);
        Some(added)
    }

    fn current_plans(&mut self) -> Vec<Option<Plan>> {
        (0..self.trains.len())
            .map(|t| {
                if !self.trains[t].active {
                    return None;
                }
                let train = self.trains[t];
                Some(Plan {
                    line: Line {
                        edge: train.edge,
                        offset: train.offset,
                        edges: Vec::new(),
                    },
                    vehicles: self.picks(t, false),
                    reversed: train.reversed,
                    speeds: [train.max_speed, train.acceleration, train.braking],
                })
            })
            .collect()
    }

    fn apply_plans(&mut self, plans: Vec<Option<Plan>>, changed: &[usize]) {
        let reverse_after: Vec<usize> = changed
            .iter()
            .copied()
            .filter(|&t| {
                plans
                    .get(t)
                    .and_then(Option::as_ref)
                    .is_some_and(|p| p.reversed)
            })
            .collect();
        let old_trains = self.trains.clone();
        let old_path = std::mem::take(&mut self.path);
        let old_axles = std::mem::take(&mut self.axles);
        let old_geometry = std::mem::take(&mut self.geometry);
        let old_couplers = std::mem::take(&mut self.coupler_ends);
        let old_order = if self.vehicle_order.is_empty() {
            (0..old_axles.len())
                .flat_map(|v| [v as i32, 0, 0])
                .collect::<Vec<_>>()
        } else {
            std::mem::take(&mut self.vehicle_order)
        };

        let mut local_axles = vec![[0.0; AXLES_PER_VEHICLE]; old_axles.len()];
        for train in old_trains.iter().filter(|train| train.active) {
            let mut start = 0.0;
            for v in train.vehicle_start..train.vehicle_start + train.vehicle_count {
                local_axles[v] = old_axles[v].map(|axle| axle - start);
                start += vehicle_length(&old_geometry[v]);
            }
        }

        let template = old_trains[0];
        let mut order = Vec::with_capacity(old_axles.len());
        self.trains.clear();
        self.vehicle_order.clear();

        for (t, plan) in plans.into_iter().enumerate() {
            let Some(plan) = plan else {
                let mut train = old_trains.get(t).copied().unwrap_or(template);
                train.active = false;
                train.vehicle_start = self.axles.len();
                train.vehicle_count = 0;
                train.speed = 0.0;
                train.derail_speed = 0.0;
                train.throttle = 0.0;
                train.turn_pending = false;
                train.blocked_by = NOT_BLOCKED;
                train.body_length = 0.0;
                train.trail = Trail {
                    first: self.path.len(),
                    capacity: 1,
                    top: 0,
                    count: 1,
                    edge: train.edge,
                    offset: train.offset,
                };
                self.path.push(train.edge);
                self.trains.push(train);
                continue;
            };

            let first = self.axles.len();
            let mut length = 0.0;
            for &(v, turned) in &plan.vehicles {
                let len = vehicle_length(&old_geometry[v]);
                let (geometry, axles, ends) = if turned {
                    let a = local_axles[v];
                    let e = old_couplers.get(v).copied().unwrap_or([0, 0]);
                    (
                        turned_geometry(&old_geometry[v]),
                        [len - a[3], len - a[2], len - a[1], len - a[0]],
                        [e[1], e[0]],
                    )
                } else {
                    (
                        old_geometry[v],
                        local_axles[v],
                        old_couplers.get(v).copied().unwrap_or([0, 0]),
                    )
                };
                self.geometry.push(geometry);
                self.axles.push(axles.map(|axle| axle + length));
                self.coupler_ends.push(ends);
                self.vehicle_order.push(old_order[v * 3]);
                self.vehicle_order
                    .push(old_order[v * 3 + 1] ^ i32::from(turned));
                self.vehicle_order.push(t as i32);
                order.push((v, turned));
                length += len;
            }

            let mut train = old_trains.get(t).copied().unwrap_or(template);
            train.vehicle_start = first;
            train.vehicle_count = plan.vehicles.len();
            train.coupled_length = length;
            train.active = true;

            if changed.contains(&t) {
                let crossed = self.edges_spanning(plan.speeds[0] * SIM_TICK_SECONDS);
                let count = plan.line.edges.len();
                let capacity = count.max(self.edges_spanning(length)) + crossed;
                let trail = Trail {
                    first: self.path.len(),
                    capacity,
                    top: count - 1,
                    count,
                    edge: plan.line.edge,
                    offset: plan.line.offset,
                };
                self.path.extend(plan.line.edges.iter().rev());
                self.path.resize(trail.first + capacity, 0);
                self.turned_path
                    .resize(self.turned_path.len().max(capacity), 0);
                self.upcoming.reserve(crossed);
                train.trail = trail;
                train.edge = plan.line.edge;
                train.offset = plan.line.offset;
                train.reversed = false;
                train.speed = 0.0;
                train.derail_speed = 0.0;
                train.throttle = 0.0;
                train.turn_pending = false;
                train.turn_speed = 0.0;
                train.blocked_by = NOT_BLOCKED;
                train.max_speed = plan.speeds[0];
                train.acceleration = plan.speeds[1];
                train.braking = plan.speeds[2];
                train.solved_tick = NOT_SOLVED;
            } else {
                let old = train.trail;
                train.trail.first = self.path.len();
                self.path
                    .extend_from_slice(&old_path[old.first..old.first + old.capacity]);
                train.solved_tick = NOT_SOLVED;
            }
            self.trains.push(train);
        }

        if let Some(clearance) = self.clearance.as_mut() {
            clearance.regroup(&order);
        }

        let count = self.trains.len();
        if self.train_limits.len() < count {
            self.train_limits.resize(count, -1.0);
        }
        for &t in changed {
            self.train_limits[t] = -1.0;
        }
        if count > self.train_capacity {
            self.train_capacity = count;
            let s = &mut self.state;
            s.train_edge.resize(count, 0);
            s.train_offset.resize(count, 0.0);
            s.train_speed.resize(count, 0.0);
            s.train_throttle.resize(count, 0.0);
            s.train_body_length.resize(count, 0.0);
            s.train_braking.resize(count, 0.0);
            s.train_derail_speed.resize(count, 0.0);
            s.train_blocked_by.resize(count, 0);
        }

        for t in 0..count {
            self.sync_out(t);
        }
        for &t in changed {
            if self.trains[t].active {
                self.pose_train(t, false, false);
                self.sync_out(t);
            }
        }
        for &t in &reverse_after {
            self.reverse(t);
            self.pose_train(t, false, false);
            self.sync_out(t);
        }
    }
}
