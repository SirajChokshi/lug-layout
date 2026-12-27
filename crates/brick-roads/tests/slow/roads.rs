use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use super::{Cell, House, Kind, Plate, Rect, HALF, LDU, STEPS, STUD};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Status {
    Joined,
    Mismatched,
    Plain,
}

#[derive(Clone, Copy, Debug)]
pub struct Pair {
    pub x: i64,
    pub z: i64,
    pub side: usize,
    pub line: i64,
    pub along: i64,
    pub partner: usize,
    pub own: Cell,
    pub other: Cell,
    pub status: Status,
}

fn seam_of(x: i64, z: i64, side: usize) -> (i64, i64) {
    let (dx, dz) = STEPS[side];
    if dx != 0 {
        (x + dx / 2, z)
    } else {
        (z + dz / 2, x)
    }
}

fn near<'a>(own: &Plate, others: &'a [Plate]) -> impl Iterator<Item = (usize, &'a Plate)> {
    let extent = own.extent();
    let near = move |(_, other): &(usize, &Plate)| other.extent().touches(&extent);
    others.iter().enumerate().filter(near)
}

pub fn pairs(own: &Plate, others: &[Plate]) -> Vec<Pair> {
    let beside: Vec<(usize, &Plate)> = near(own, others).collect();
    let mut pairs = Vec::new();
    for (x, z, cell) in own.cells().filter(|(_, _, cell)| cell.top.is_some()) {
        for (side, (dx, dz)) in STEPS.into_iter().enumerate() {
            if own.top_at(x + dx, z + dz) == cell.top {
                continue;
            }
            let (line, along) = seam_of(x, z, side);
            for &(partner, plate) in &beside {
                let Some(other) = plate.at(x + dx, z + dz) else {
                    continue;
                };
                if other.top != cell.top || plate.top_at(x, z) == cell.top {
                    continue;
                }
                pairs.push(Pair {
                    x,
                    z,
                    side,
                    line,
                    along,
                    partner,
                    own: cell,
                    other,
                    status: Status::Plain,
                });
            }
        }
    }
    let judged: Vec<Status> = pairs.iter().map(|pair| judge(pair, &pairs)).collect();
    for (pair, status) in pairs.iter_mut().zip(judged) {
        pair.status = status;
    }
    pairs
}

fn judge(pair: &Pair, pairs: &[Pair]) -> Status {
    let seam: Vec<&Pair> = pairs
        .iter()
        .filter(|other| {
            other.partner == pair.partner
                && other.side / 2 == pair.side / 2
                && other.line == pair.line
        })
        .collect();
    let meets = |along: i64| seam.iter().any(|other| other.along == along);
    let (mut from, mut to) = (pair.along, pair.along);
    while meets(from - STUD) {
        from -= STUD;
    }
    while meets(to + STUD) {
        to += STUD;
    }
    let run = || {
        seam.iter()
            .filter(|other| (from..=to).contains(&other.along))
    };
    if !run().any(|other| other.own.road) || !run().any(|other| other.other.road) {
        Status::Plain
    } else if pair.own.road == pair.other.road && pair.own.stud == pair.other.stud {
        Status::Joined
    } else {
        Status::Mismatched
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Fit {
    pub met: u32,
    pub equal: u32,
    pub joined: u32,
    pub joined_road: u32,
    pub mismatched: u32,
    pub overlapping: u32,
}

pub fn fit(own: &Plate, others: &[Plate]) -> Fit {
    let mut fit = Fit::default();
    for pair in pairs(own, others) {
        fit.met += 1;
        fit.equal +=
            u32::from(pair.own.road == pair.other.road && pair.own.stud == pair.other.stud);
        fit.joined += u32::from(pair.status == Status::Joined);
        fit.joined_road += u32::from(pair.status == Status::Joined && pair.own.road);
        fit.mismatched += u32::from(pair.status == Status::Mismatched);
    }
    fit.overlapping = own
        .cells()
        .filter(|&(x, z, cell)| {
            cell.top.is_some() && others.iter().any(|other| other.top_at(x, z) == cell.top)
        })
        .count() as u32;
    fit
}

pub fn road_on_road(own: &Plate, others: &[Plate]) -> u32 {
    let beside: Vec<&Plate> = near(own, others).map(|(_, other)| other).collect();
    own.cells()
        .filter(|&(x, z, cell)| {
            cell.road
                && beside
                    .iter()
                    .flat_map(|other| other.cells())
                    .any(|(ox, oz, other)| {
                        other.road
                            && other.top == cell.top
                            && (ox - x).abs() < STUD
                            && (oz - z).abs() < STUD
                    })
        })
        .count() as u32
}

fn highest(found: impl Iterator<Item = (i32, f64)>) -> Option<(i32, f64, bool)> {
    let mut highest: Option<(i32, f64, bool)> = None;
    for (id, top) in found {
        highest = Some(match highest {
            Some((by, best, _)) if best == top => (by, best, true),
            Some(best) if best.1 > top => best,
            _ => (id, top, false),
        });
    }
    highest
}

fn house_beside(houses: &[House], from: (i64, i64), to: (i64, i64)) -> Option<(i32, f64, bool)> {
    highest(
        houses
            .iter()
            .filter(|house| !house.road)
            .filter_map(|house| {
                let top = house.top_over(to.0, to.1)?;
                house
                    .top_over(from.0, from.1)
                    .is_none()
                    .then_some((house.id, top))
            }),
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Edge {
    Joined,
    Open,
    Flush,
    Mismatch,
}

pub type EdgeCell = (i32, usize, i64, i64, i64, Edge);

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub counts: [u32; 4],
    pub held: Vec<Option<[u32; 2]>>,
    pub overlaps: Vec<(i32, i32)>,
    pub edges: Vec<EdgeCell>,
}

fn place_of(plate: &Plate) -> (i64, i64, i64, u8) {
    let Rect { min, .. } = plate.extent();
    (min.0, min.1, plate.y, plate.rot)
}

pub fn report(plates: &[Plate], houses: &[House]) -> Report {
    let mut report = Report::default();
    for (rank, own) in plates.iter().enumerate() {
        let others: Vec<Plate> = plates
            .iter()
            .enumerate()
            .filter(|&(other, _)| other != rank)
            .map(|(_, plate)| plate.clone())
            .collect();
        let mut held = Some([0; 2]);
        let mut edges = Vec::new();
        let pairs = pairs(own, &others);
        for pair in &pairs {
            let edge = match pair.status {
                Status::Joined => Edge::Joined,
                Status::Mismatched => Edge::Mismatch,
                Status::Plain if pair.own.road => Edge::Flush,
                Status::Plain => continue,
            };
            edges.push((pair.side, pair.line, pair.along, pair.own.top, edge));
            if edge == Edge::Flush {
                continue;
            }
            let ours = place_of(own).cmp(&place_of(&others[pair.partner]));
            if ours.is_eq() {
                held = None;
            }
            if let Some(held) = &mut held {
                held[usize::from(edge == Edge::Mismatch)] +=
                    u32::from(edge == Edge::Mismatch || ours.is_lt());
            }
        }
        for (x, z, cell) in own.cells().filter(|(_, _, cell)| cell.road) {
            for (side, (dx, dz)) in STEPS.into_iter().enumerate() {
                let beside = (x + dx, z + dz);
                let met = pairs
                    .iter()
                    .any(|pair| pair.side == side && (pair.x, pair.z) == (x, z));
                if met || own.top_at(beside.0, beside.1) == cell.top {
                    continue;
                }
                let edge = match own.at(beside.0, beside.1) {
                    Some(own) if own.top.is_none() || own.top > cell.top => continue,
                    Some(Cell { stud: None, .. }) => continue,
                    Some(_) => Edge::Open,
                    None => {
                        let road = others.iter().any(|other| {
                            other.top_at(beside.0, beside.1).is_some()
                                && other.top_at(x, z).is_none()
                        });
                        if road || house_beside(houses, (x, z), beside).is_some() {
                            Edge::Flush
                        } else {
                            Edge::Open
                        }
                    }
                };
                let (line, along) = seam_of(x, z, side);
                edges.push((side, line, along, cell.top, edge));
            }
        }
        for (side, line, along, top, edge) in edges {
            report.counts[edge as usize] += 1;
            let top = top.expect("an edge of a cell with a top");
            report.edges.push((own.id, side, line, along, top, edge));
        }
        report.held.push(held);
        for other in &plates[rank + 1..] {
            if own
                .cells()
                .any(|(x, z, cell)| cell.top.is_some() && other.top_at(x, z) == cell.top)
            {
                report
                    .overlaps
                    .push((own.id.min(other.id), own.id.max(other.id)));
            }
        }
    }
    report.counts[0] /= 2;
    report.counts[3] /= 2;
    report.edges.sort_unstable();
    report.edges.dedup();
    report.overlaps.sort_unstable();
    report
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Met {
    pub continues: u32,
    pub level: u32,
    pub mismatched: u32,
    pub ends: u32,
    pub steps: Vec<f64>,
}

struct Contact {
    x: i64,
    z: i64,
    side: usize,
    partner: usize,
    own: Cell,
    other: Cell,
}

fn stops(road: &Cell, lowest: Option<i64>, against: &Cell) -> bool {
    road.road && road.top == lowest && (against.top >= road.top || against.stud.is_none())
}

fn goes_on(own: &Plate, other: &Plate, pairs: &[Pair], at: &Contact, top: Option<i64>) -> bool {
    let (dx, dz) = STEPS[at.side];
    let carried = |plate: &Plate, x: i64, z: i64| {
        plate
            .at(x, z)
            .is_some_and(|cell| cell.road && cell.top == top)
    };
    let carries = |x: i64, z: i64| carried(own, x, z) || carried(other, x + dx, z + dz);
    let continues = |x: i64, z: i64| {
        pairs.iter().any(|pair| {
            (pair.x, pair.z, pair.side, pair.partner) == (x, z, at.side, at.partner)
                && pair.own.top == top
                && pair.own.road
                && pair.other.road
        })
    };
    [-1, 1].into_iter().any(|way| {
        let (sx, sz) = (way * dz.abs(), way * dx.abs());
        let (mut x, mut z) = (at.x, at.z);
        while carries(x, z) {
            if continues(x, z) {
                return true;
            }
            (x, z) = (x + sx, z + sz);
        }
        false
    })
}

pub fn meeting(own: &Plate, others: &[Plate], houses: &[House]) -> (BTreeMap<i32, Met>, bool) {
    let mut met: BTreeMap<i32, Met> = BTreeMap::new();
    let mut tied = false;
    let pairs = pairs(own, others);
    let mut contacts = Vec::new();
    for pair in &pairs {
        let row = met.entry(others[pair.partner].id).or_default();
        match pair.status {
            Status::Joined if pair.own.road => row.continues += 1,
            Status::Joined => row.level += 1,
            Status::Mismatched => row.mismatched += 1,
            Status::Plain => contacts.push(Contact {
                x: pair.x,
                z: pair.z,
                side: pair.side,
                partner: pair.partner,
                own: pair.own,
                other: pair.other,
            }),
        }
    }
    for (x, z, cell) in own.cells().filter(|(_, _, cell)| cell.top.is_some()) {
        for (side, (dx, dz)) in STEPS.into_iter().enumerate() {
            let (to_x, to_z) = (x + dx, z + dz);
            let level = |plate: &Plate| plate.top_at(to_x, to_z) == cell.top;
            if own.at(to_x, to_z).is_some() || others.iter().any(level) {
                continue;
            }
            let beside = highest(others.iter().enumerate().filter_map(|(at, plate)| {
                let top = plate.top_at(to_x, to_z)?;
                plate
                    .top_at(x, z)
                    .is_none()
                    .then_some((at as i32, top as f64))
            }));
            if let Some((partner, _, shared)) = beside {
                tied |= shared;
                let partner = partner as usize;
                met.entry(others[partner].id).or_default();
                contacts.push(Contact {
                    x,
                    z,
                    side,
                    partner,
                    own: cell,
                    other: others[partner].at(to_x, to_z).expect("a cell beside"),
                });
                continue;
            }
            let Some((house, top, shared)) = house_beside(houses, (x, z), (to_x, to_z)) else {
                continue;
            };
            tied |= shared;
            let row = met.entry(house).or_default();
            let own_top = cell.top.expect("a top") as f64;
            let rise = top * LDU as f64 - own_top;
            let taller = houses
                .iter()
                .filter(|other| other.id == house)
                .flat_map(House::stands)
                .any(|(_, high)| high > top);
            let walkway = cell.road && cell.top == own.lowest_road();
            if walkway && (rise > 0.0 || rise == 0.0 && taller) {
                row.ends += 1;
            } else if rise == 0.0 {
                row.level += 1;
            } else {
                row.steps.push(rise);
            }
        }
    }
    for contact in &contacts {
        let other = &others[contact.partner];
        let dead = |road: &Cell, lowest: Option<i64>, against: &Cell| {
            stops(road, lowest, against) && !goes_on(own, other, &pairs, contact, road.top)
        };
        let ends = dead(&contact.own, own.lowest_road(), &contact.other)
            || dead(&contact.other, other.lowest_road(), &contact.own);
        let rise = contact.other.top.unwrap_or(0) - contact.own.top.unwrap_or(0);
        let row = met.entry(other.id).or_default();
        if ends {
            row.ends += 1;
        } else if rise == 0 {
            row.level += 1;
        } else {
            row.steps.push(rise as f64);
        }
    }
    (met, tied)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Snap {
    pub x: i64,
    pub z: i64,
    pub turn: u32,
    pub rot: u8,
    pub fit: Fit,
    pub squared: i64,
}

#[derive(Clone, Copy, Debug)]
pub struct Aim {
    pub preferred: u8,
    pub direction: i64,
    pub turns: u32,
    pub cursor: (i64, i64),
}

fn flush_sides(ghost: &Rect, placed: &Rect) -> [bool; 2] {
    let aligned = |a: i64, b: i64| (a - b).rem_euclid(STUD) == 0;
    let shares = |a: (i64, i64), b: (i64, i64)| {
        aligned(a.1, b.0) && a.1.min(b.1) - a.0.max(b.0) > 0 && a.1 - b.0 >= STUD
    };
    let across = |a: (i64, i64), b: (i64, i64)| a.0 == b.1 || a.1 == b.0;
    let (gx, gz) = ((ghost.min.0, ghost.max.0), (ghost.min.1, ghost.max.1));
    let (px, pz) = ((placed.min.0, placed.max.0), (placed.min.1, placed.max.1));
    [
        across(gx, px) && shares(gz, pz),
        across(gz, pz) && shares(gx, px),
    ]
}

fn on_open_run(ghost: &Rect, plate: &Plate) -> bool {
    plate
        .cells()
        .filter(|(_, _, cell)| cell.road)
        .any(|(x, z, cell)| {
            STEPS.into_iter().any(|(dx, dz)| {
                let open = match plate.at(x + dx, z + dz) {
                    None => true,
                    Some(own) => own.top < cell.top && own.top.is_some() && own.stud.is_some(),
                };
                let faces = match (dx.signum(), dz.signum()) {
                    (1, _) => ghost.min.0 == x + HALF,
                    (-1, _) => ghost.max.0 == x - HALF,
                    (_, 1) => ghost.min.1 == z + HALF,
                    _ => ghost.max.1 == z - HALF,
                };
                let (low, high, along) = if dx != 0 {
                    (ghost.min.1, ghost.max.1, z)
                } else {
                    (ghost.min.0, ghost.max.0, x)
                };
                let reaches = low <= along - HALF
                    && along + HALF <= high
                    && (along - HALF - low).rem_euclid(STUD) == 0;
                open && faces && reaches
            })
        })
}

fn poses_over(ghost: &Rect, plates: &[Plate], (cx, cz): (i64, i64)) -> BTreeSet<(i64, i64)> {
    let along = |low: i64, high: i64, at: i64, beside: i64| {
        let first = at - high + (beside - at + high).rem_euclid(STUD);
        (first..=at - low).step_by(STUD as usize)
    };
    let over = |plate: &Plate| {
        let across = along(ghost.min.0, ghost.max.0, cx, plate.x);
        let down = along(ghost.min.1, ghost.max.1, cz, plate.z);
        across.flat_map(move |x| down.clone().map(move |z| (x, z)))
    };
    plates.iter().flat_map(over).collect()
}

pub fn snaps(
    kind: &Rc<Kind>,
    plates: &[Plate],
    aim: Aim,
    height: impl Fn(i64, i64) -> i64,
) -> Vec<Snap> {
    let mut found = Vec::new();
    let (cx, cz) = aim.cursor;
    for turn in 0..aim.turns {
        let rot = (i64::from(aim.preferred) + aim.direction * i64::from(turn)).rem_euclid(4) as u8;
        let mut held = Plate {
            id: -1,
            x: 0,
            z: 0,
            y: 0,
            rot,
            kind: Rc::clone(kind),
        };
        for (x, z) in poses_over(&held.extent(), plates, aim.cursor) {
            (held.x, held.z) = (x, z);
            let extent = held.extent();
            let mut offered = false;
            let mut keeps = false;
            for (_, plate) in near(&held, plates) {
                let [beside_x, beside_z] = flush_sides(&extent, &plate.extent());
                offered |= beside_x || beside_z || on_open_run(&extent, plate);
                keeps |= beside_x && z == cz || beside_z && x == cx;
            }
            if !offered {
                continue;
            }
            held.y = height(x, z);
            let fit = fit(&held, plates);
            let clean = fit.mismatched == 0 && fit.overlapping == 0;
            let contact = keeps && fit.met > 0 && fit.equal == fit.met;
            if clean && (fit.joined > 0 || contact) && road_on_road(&held, plates) == 0 {
                found.push(Snap {
                    x,
                    z,
                    turn,
                    rot,
                    fit,
                    squared: (x - cx).pow(2) + (z - cz).pow(2),
                });
            }
        }
    }
    found
}
