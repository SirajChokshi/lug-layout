use std::collections::{BTreeSet, HashMap, HashSet};

use brick_math::identify::identifies;
use brick_math::units::STUD_LDU;

use super::outline::{turn, Outline, Point, Rect};
use super::Height;

const STUD: f64 = STUD_LDU as f64;
const HALF: f64 = STUD / 2.0;

struct Reader<'a> {
    data: &'a [f64],
    at: usize,
}

impl Reader<'_> {
    fn num(&mut self) -> Option<f64> {
        let value = *self.data.get(self.at)?;
        self.at += 1;
        value.is_finite().then_some(value)
    }

    fn count(&mut self) -> Option<usize> {
        let value = self.num()?;
        (value >= 0.0 && value.fract() == 0.0 && value <= self.data.len() as f64)
            .then_some(value as usize)
    }

    fn rot(&mut self) -> Option<usize> {
        let value = self.count()?;
        (value < 4).then_some(value)
    }

    fn outline(&mut self) -> Option<Outline> {
        let rings = self.count()?;
        let mut out = Vec::with_capacity(rings);
        for _ in 0..rings {
            let points = self.count()?;
            let mut ring = Vec::with_capacity(points);
            for _ in 0..points {
                ring.push([self.num()?, self.num()?]);
            }
            out.push(ring);
        }
        Some(Outline::new(out))
    }
}

struct Ramp {
    underside: Height,
    high: Height,
    rise: Point,
    footprint: Rect,
    anti_studs: Vec<Point>,
    outline: Outline,
}

struct Track {
    bed: Height,
    rail_top: Option<Height>,
    outline: Outline,
}

struct Cell {
    road: usize,
    top: Height,
    rect: Rect,
}

#[derive(Clone)]
struct Candidate {
    ramp: usize,
    x: f64,
    y: Height,
    z: f64,
    rot: usize,
    rect: Rect,
    rise: Point,
    high: f64,
    covered: usize,
}

struct Placed {
    ramp: usize,
    x: f64,
    y: Height,
    z: f64,
    rot: Option<usize>,
}

struct Input {
    ramps: Vec<Ramp>,
    tracks: Vec<Track>,
    cells: Vec<Cell>,
    placed: Vec<Placed>,
    studs: HashSet<(i64, i64, Height)>,
}

fn same(a: f64, b: f64) -> bool {
    Height::of(a) == Height::of(b)
}

fn cell_key(p: Point) -> (i64, i64) {
    (
        ((p[0] + HALF) / STUD).floor() as i64,
        ((p[1] + HALF) / STUD).floor() as i64,
    )
}

fn read(data: &[f64]) -> Option<Input> {
    let mut r = Reader { data, at: 0 };
    let mut ramps = Vec::new();
    for _ in 0..r.count()? {
        let underside = Height::of(r.num()?);
        let high = Height::of(r.num()?);
        let axis = r.count()?;
        let toward = r.num()?;
        let rise = match axis {
            0 => [toward, 0.0],
            1 => [0.0, toward],
            _ => return None,
        };
        let footprint = Rect {
            min_x: r.num()?,
            min_z: r.num()?,
            max_x: r.num()?,
            max_z: r.num()?,
        };
        let mut anti_studs = Vec::new();
        for _ in 0..r.count()? {
            anti_studs.push([r.num()?, r.num()?]);
        }
        ramps.push(Ramp {
            underside,
            high,
            rise,
            footprint,
            anti_studs,
            outline: r.outline()?,
        });
    }
    let mut tracks = Vec::new();
    for _ in 0..r.count()? {
        let bed = Height::of(r.num()?);
        let measured = r.num()? == 1.0;
        let top = Height::of(r.num()?);
        tracks.push(Track {
            bed,
            rail_top: measured.then_some(top),
            outline: r.outline()?,
        });
    }
    let mut cells = Vec::new();
    for road in 0..r.count()? {
        let x = r.num()?;
        let z = r.num()?;
        let y = Height::of(r.num()?);
        let rot = r.rot()?;
        let min_x = r.num()?;
        let min_z = r.num()?;
        let columns = r.count()?;
        let rows = r.count()?;
        for row in 0..rows {
            for column in 0..columns {
                let top = r.num()?;
                let kind = r.num()?;
                if kind == 1.0 && top != f64::from(crate::surface::NO_TOP) {
                    let local = [
                        min_x + column as f64 * STUD + HALF,
                        min_z + row as f64 * STUD + HALF,
                    ];
                    let p = turn(rot, local);
                    let top = if top.fract() == 0.0 && top.abs() < 9_007_199_254_740_992.0 {
                        y.add(Height::Lattice(top as i64))
                    } else {
                        y.add(Height::of(
                            top / f64::from(brick_math::units::SIXTEENTHS_PER_LDU),
                        ))
                    };
                    cells.push(Cell {
                        road,
                        top,
                        rect: Rect {
                            min_x: x + p[0] - HALF,
                            min_z: z + p[1] - HALF,
                            max_x: x + p[0] + HALF,
                            max_z: z + p[1] + HALF,
                        },
                    });
                }
            }
        }
    }
    let mut placed = Vec::new();
    for _ in 0..r.count()? {
        let ramp = r.count()?;
        if ramp >= ramps.len() {
            return None;
        }
        let mx = r.num()?;
        let my = r.num()?;
        let mz = r.num()?;
        let model_rot = r.num()?;
        let mut m = [0.0; 12];
        for value in &mut m {
            *value = r.num()?;
        }
        let rot = if (0.0..4.0).contains(&model_rot) && model_rot.fract() == 0.0 {
            Some(model_rot as usize)
        } else {
            None
        };
        let origin = turn(rot.unwrap_or(0), [m[3], m[11]]);
        let axis_x = turn(rot.unwrap_or(0), [m[0], m[8]]);
        let axis_y = turn(rot.unwrap_or(0), [m[1], m[9]]);
        let axis_z = turn(rot.unwrap_or(0), [m[2], m[10]]);
        let upright = same(m[4], 0.0)
            && same(m[5], 1.0)
            && same(m[6], 0.0)
            && same(axis_y[0], 0.0)
            && same(axis_y[1], 0.0);
        let found = (0..4).find(|candidate| {
            let x = turn(*candidate, [1.0, 0.0]);
            let z = turn(*candidate, [0.0, 1.0]);
            same(x[0], axis_x[0])
                && same(x[1], axis_x[1])
                && same(z[0], axis_z[0])
                && same(z[1], axis_z[1])
        });
        placed.push(Placed {
            ramp,
            x: mx + origin[0],
            y: Height::of(my + m[7]),
            z: mz + origin[1],
            rot: if upright && rot.is_some() {
                found
            } else {
                None
            },
        });
    }
    let mut studs = HashSet::new();
    for _ in 0..r.count()? {
        let mx = r.num()?;
        let my = r.num()?;
        let mz = r.num()?;
        let rot = r.rot()?;
        for _ in 0..r.count()? {
            let x = r.num()?;
            let z = r.num()?;
            let y = r.num()?;
            let p = turn(rot, [x * STUD + HALF, z * STUD + HALF]);
            studs.insert((
                ((mx + p[0]) / STUD).floor() as i64,
                ((mz + p[1]) / STUD).floor() as i64,
                Height::of(my + y),
            ));
        }
    }
    (r.at == data.len()).then_some(Input {
        ramps,
        tracks,
        cells,
        placed,
        studs,
    })
}

struct Index {
    buckets: HashMap<(i64, i64), Vec<usize>>,
}

impl Index {
    fn new(cells: &[Cell]) -> Self {
        let mut buckets: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
        for (i, cell) in cells.iter().enumerate() {
            buckets
                .entry(cell_key([cell.rect.min_x + HALF, cell.rect.min_z + HALF]))
                .or_default()
                .push(i);
        }
        Self { buckets }
    }

    fn near(&self, rect: Rect) -> Vec<usize> {
        let mut out = Vec::new();
        let from_x = ((rect.min_x - STUD) / STUD).floor() as i64;
        let to_x = ((rect.max_x + STUD) / STUD).floor() as i64;
        let from_z = ((rect.min_z - STUD) / STUD).floor() as i64;
        let to_z = ((rect.max_z + STUD) / STUD).floor() as i64;
        for x in from_x..=to_x {
            for z in from_z..=to_z {
                if let Some(bucket) = self.buckets.get(&(x, z)) {
                    out.extend(bucket);
                }
            }
        }
        out.sort_unstable();
        out
    }
}

fn root(parents: &mut [usize], mut i: usize) -> usize {
    while parents[i] != i {
        parents[i] = parents[parents[i]];
        i = parents[i];
    }
    i
}

fn shares_edge(a: Rect, b: Rect) -> bool {
    let x = a.max_x.min(b.max_x) - a.min_x.max(b.min_x);
    let z = a.max_z.min(b.max_z) - a.min_z.max(b.min_z);
    (x > 0.0 && z >= 0.0) || (z > 0.0 && x >= 0.0)
}

struct Crossing {
    tracks: Vec<usize>,
    cells: Vec<usize>,
}

fn crossings(input: &Input, index: &Index) -> Vec<Crossing> {
    let mut covered: HashMap<usize, Vec<usize>> = HashMap::new();
    for (t, track) in input.tracks.iter().enumerate() {
        for c in index.near(track.outline.bounds) {
            let cell = &input.cells[c];
            if cell.top == track.bed
                && cell.rect.overlaps(track.outline.bounds)
                && track.outline.overlaps(&cell.rect.outline())
            {
                covered.entry(c).or_default().push(t);
            }
        }
    }
    let mut parents: Vec<usize> = (0..input.cells.len()).collect();
    let mut members: Vec<usize> = covered.keys().copied().collect();
    members.sort_unstable();
    for &c in &members {
        let cell = &input.cells[c];
        for n in index.near(cell.rect) {
            let other = &input.cells[n];
            if covered.contains_key(&n)
                && other.top == cell.top
                && shares_edge(cell.rect, other.rect)
            {
                let a = root(&mut parents, c);
                let b = root(&mut parents, n);
                if a != b {
                    parents[a.max(b)] = a.min(b);
                }
            }
        }
    }
    let mut groups: Vec<Crossing> = Vec::new();
    let mut by_root = HashMap::new();
    for c in members {
        let r = root(&mut parents, c);
        let g = *by_root.entry(r).or_insert_with(|| {
            groups.push(Crossing {
                tracks: Vec::new(),
                cells: Vec::new(),
            });
            groups.len() - 1
        });
        groups[g].cells.push(c);
        for &t in &covered[&c] {
            if !groups[g].tracks.contains(&t) {
                groups[g].tracks.push(t);
            }
        }
    }
    for group in &mut groups {
        group.tracks.sort_unstable();
    }
    groups
}

fn phase(offset: f64) -> f64 {
    (HALF - offset).rem_euclid(STUD)
}

fn candidates(input: &Input, crossing: &Crossing, roadway: &[usize]) -> Vec<Candidate> {
    let mut out: Vec<Candidate> = Vec::new();
    for &t in &crossing.tracks {
        let track = &input.tracks[t];
        for (ri, ramp) in input.ramps.iter().enumerate() {
            if track.rail_top != Some(ramp.high) {
                continue;
            }
            let Some(&first_stud) = ramp.anti_studs.first() else {
                continue;
            };
            for rot in 0..4 {
                let rise = turn(rot, ramp.rise);
                let box_ = ramp.footprint.turned(rot);
                let stud = turn(rot, first_stud);
                let phases = [phase(stud[0]), phase(stud[1])];
                for (a, b) in track.outline.edges() {
                    for axis in 0..2 {
                        if a[axis] != b[axis] || a[axis].fract() != 0.0 {
                            continue;
                        }
                        let along = 1 - axis;
                        let forward = if b[along] > a[along] { 1.0 } else { -1.0 };
                        let inside = if axis == 0 { -forward } else { forward };
                        if rise[axis] != inside || rise[along] != 0.0 {
                            continue;
                        }
                        let bounds_min = [box_.min_x, box_.min_z];
                        let bounds_max = [box_.max_x, box_.max_z];
                        let high_rel = if inside > 0.0 {
                            bounds_max[axis]
                        } else {
                            bounds_min[axis]
                        };
                        let fixed = a[axis] - high_rel;
                        if fixed.fract() != 0.0 || (fixed - phases[axis]).rem_euclid(STUD) != 0.0 {
                            continue;
                        }
                        let from = a[along].min(b[along]);
                        let to = a[along].max(b[along]);
                        let mut moving = ((from - bounds_max[along] - phases[along]) / STUD).ceil()
                            * STUD
                            + phases[along];
                        while moving + bounds_min[along] < to {
                            let (x, z) = if axis == 0 {
                                (fixed, moving)
                            } else {
                                (moving, fixed)
                            };
                            moving += STUD;
                            if out.iter().any(|c| {
                                c.ramp == ri
                                    && c.x == x
                                    && c.z == z
                                    && c.rot == rot
                                    && c.y == track.bed.sub(ramp.underside)
                            }) {
                                continue;
                            }
                            let rect = box_.shifted(x, z);
                            let covered = roadway
                                .iter()
                                .filter(|&&c| input.cells[c].rect.overlaps(rect))
                                .count();
                            if covered == 0 {
                                continue;
                            }
                            let high = fixed + high_rel;
                            let lo = moving - STUD + bounds_min[along];
                            let hi = moving - STUD + bounds_max[along];
                            let runs_along = track.outline.edges().any(|(p, q)| {
                                p[axis] == high
                                    && q[axis] == high
                                    && p[along].min(q[along]) < hi
                                    && lo < p[along].max(q[along])
                            });
                            if !runs_along {
                                continue;
                            }
                            let outline = ramp.outline.placed(x, z, rot);
                            if input
                                .tracks
                                .iter()
                                .any(|other| other.outline.overlaps(&outline))
                            {
                                continue;
                            }
                            out.push(Candidate {
                                ramp: ri,
                                x,
                                y: track.bed.sub(ramp.underside),
                                z,
                                rot,
                                rect,
                                rise,
                                high,
                                covered,
                            });
                        }
                    }
                }
            }
        }
    }
    out.sort_by_key(|c| std::cmp::Reverse(c.covered));
    out
}

fn seated(input: &Input, c: &Candidate) -> bool {
    let ramp = &input.ramps[c.ramp];
    let bed = c.y.add(ramp.underside);
    ramp.anti_studs.iter().any(|p| {
        let q = turn(c.rot, *p);
        input.studs.contains(&(
            ((c.x + q[0]) / STUD).floor() as i64,
            ((c.z + q[1]) / STUD).floor() as i64,
            bed,
        ))
    })
}

fn choose(input: &Input, candidates: &[Candidate], require_studs: bool) -> Vec<usize> {
    let mut best = Vec::new();
    let mut best_covered = 0;
    for ramp in 0..input.ramps.len() {
        let mut chosen: Vec<usize> = Vec::new();
        let mut covered = 0;
        for (i, c) in candidates.iter().enumerate() {
            if c.ramp != ramp
                || chosen.iter().any(|&j| candidates[j].rect.overlaps(c.rect))
                || (require_studs && !seated(input, c))
            {
                continue;
            }
            chosen.push(i);
            covered += c.covered;
        }
        if covered > best_covered {
            best = chosen;
            best_covered = covered;
        }
    }
    best
}

fn required(input: &Input, candidates: &[Candidate], roadway: &[usize]) -> Vec<usize> {
    let mut required = choose(input, candidates, true);
    let all = choose(input, candidates, false);
    if required.is_empty() {
        return all;
    }
    for i in all {
        let c = &candidates[i];
        let along = if c.rise[0] != 0.0 { 1 } else { 0 };
        for j in std::iter::once(i).chain(0..candidates.len()) {
            let other = &candidates[j];
            if other.ramp != c.ramp || !same_side(input, c, other) {
                continue;
            }
            let chosen: Vec<&Candidate> = required.iter().map(|&k| &candidates[k]).collect();
            let gaps = uncovered(input, c, roadway, &chosen);
            if gaps.is_empty() {
                break;
            }
            let (l, h) = span(other.rect, along);
            if gaps.iter().any(|&(a, b)| l < b && a < h)
                && !chosen.iter().any(|p| p.rect.overlaps(other.rect))
            {
                required.push(j);
            }
        }
    }
    required
}

fn span(rect: Rect, along: usize) -> (f64, f64) {
    if along == 0 {
        (rect.min_x, rect.max_x)
    } else {
        (rect.min_z, rect.max_z)
    }
}

fn same_side(input: &Input, a: &Candidate, b: &Candidate) -> bool {
    a.rise == b.rise
        && same(a.high, b.high)
        && a.y.add(input.ramps[a.ramp].underside) == b.y.add(input.ramps[b.ramp].underside)
}

fn uncovered(
    input: &Input,
    c: &Candidate,
    roadway: &[usize],
    built: &[&Candidate],
) -> Vec<(f64, f64)> {
    let along = if c.rise[0] != 0.0 { 1 } else { 0 };
    let (lo, hi) = span(c.rect, along);
    let mut gaps = Vec::new();
    for &i in roadway {
        let cell = input.cells[i].rect;
        if !cell.overlaps(c.rect) {
            continue;
        }
        let (a, b) = span(cell, along);
        let mut pieces = vec![(a.max(lo), b.min(hi))];
        for p in built {
            if !same_side(input, c, p) {
                continue;
            }
            let (pl, ph) = span(p.rect, along);
            let mut next = Vec::new();
            for (l, h) in pieces {
                if ph <= l || pl >= h {
                    next.push((l, h));
                } else {
                    if l < pl {
                        next.push((l, pl));
                    }
                    if ph < h {
                        next.push((ph, h));
                    }
                }
            }
            pieces = next;
        }
        gaps.extend(pieces.into_iter().filter(|(l, h)| !identifies(h - l)));
    }
    gaps
}

fn is_built(c: &Candidate, p: &Placed) -> bool {
    p.ramp == c.ramp && p.rot == Some(c.rot) && same(p.x, c.x) && p.y == c.y && same(p.z, c.z)
}

fn push_piece(out: &mut Vec<f64>, c: &Candidate) {
    out.extend([
        0.0,
        c.ramp as f64,
        (c.rect.min_x + c.rect.max_x) / 2.0,
        (c.rect.min_z + c.rect.max_z) / 2.0,
        c.rise[0],
        c.rise[1],
    ]);
}

pub fn check(data: &[f64]) -> Option<Vec<f64>> {
    let input = read(data)?;
    let index = Index::new(&input.cells);
    let found = crossings(&input, &index);
    let mut reports: Vec<Report> = Vec::new();
    for crossing in found {
        let bed = input.cells[crossing.cells[0]].top;
        let roads: BTreeSet<usize> = crossing
            .cells
            .iter()
            .map(|&c| input.cells[c].road)
            .collect();
        let roadway: Vec<usize> = input
            .cells
            .iter()
            .enumerate()
            .filter(|(_, c)| c.top == bed && roads.contains(&c.road))
            .map(|(i, _)| i)
            .collect();
        let candidates = candidates(&input, &crossing, &roadway);
        let built: Vec<&Candidate> = candidates
            .iter()
            .filter(|c| input.placed.iter().any(|p| is_built(c, p)))
            .collect();
        let required = required(&input, &candidates, &roadway);
        let mut missing: Vec<Missing> = Vec::new();
        let mut reported: Vec<Rect> = Vec::new();
        for i in required {
            let c = &candidates[i];
            let gaps = uncovered(&input, c, &roadway, &built);
            if gaps.is_empty() {
                continue;
            }
            let free = |other: &Candidate| {
                !built.iter().any(|p| p.rect.overlaps(other.rect))
                    && !reported.iter().any(|r| r.overlaps(other.rect))
            };
            let along = if c.rise[0] != 0.0 { 1 } else { 0 };
            let fills = |other: &Candidate| {
                let (l, h) = span(other.rect, along);
                gaps.iter().any(|&(a, b)| l < b && a < h)
            };
            let replacement = if free(c) {
                Some(c)
            } else {
                candidates
                    .iter()
                    .find(|other| same_side(&input, c, other) && free(other) && fills(other))
                    .or(Some(c))
            };
            if let Some(piece) = replacement {
                reported.push(piece.rect);
                let mut data = Vec::new();
                push_piece(&mut data, piece);
                missing.push(Missing {
                    data,
                    height: Some(piece.y),
                });
            }
        }
        let n = crossing.cells.len() as f64;
        let cx = crossing
            .cells
            .iter()
            .map(|&c| input.cells[c].rect.min_x + HALF)
            .sum::<f64>()
            / n;
        let cz = crossing
            .cells
            .iter()
            .map(|&c| input.cells[c].rect.min_z + HALF)
            .sum::<f64>()
            / n;
        if candidates.is_empty() {
            missing.push(Missing {
                data: vec![1.0, -1.0, cx, cz, 0.0, 0.0],
                height: None,
            });
        }
        let mut unique = Vec::new();
        for piece in missing {
            let previous = reports.iter().enumerate().find_map(|(r, report)| {
                report
                    .missing
                    .iter()
                    .position(|other| other.same_ramp(&piece))
                    .map(|m| (r, m))
            });
            let Some((r, m)) = previous else {
                unique.push(piece);
                continue;
            };
            if crossing
                .tracks
                .iter()
                .all(|t| reports[r].tracks.contains(t))
            {
                continue;
            }
            if reports[r].missing.len() == 1 {
                reports[r].add_tracks(&crossing.tracks);
                continue;
            }
            let mut shared = reports[r].remove(m);
            shared.add_tracks(&crossing.tracks);
            reports.push(shared);
        }
        reports.push(Report {
            tracks: crossing.tracks,
            x: cx,
            z: cz,
            built: built.len(),
            missing: unique,
        });
    }
    let mut out = vec![reports.len() as f64];
    for report in reports {
        out.push(report.tracks.len() as f64);
        out.extend(report.tracks.iter().map(|&t| t as f64));
        out.extend([
            report.x,
            report.z,
            report.built as f64,
            report.missing.len() as f64,
        ]);
        for piece in report.missing {
            out.extend(piece.data);
        }
    }
    Some(out)
}

struct Missing {
    data: Vec<f64>,
    height: Option<Height>,
}

impl Missing {
    fn same_ramp(&self, other: &Self) -> bool {
        self.height.is_some()
            && self.height == other.height
            && self.data[1] == other.data[1]
            && same(self.data[2], other.data[2])
            && same(self.data[3], other.data[3])
            && self.data[4] == other.data[4]
            && self.data[5] == other.data[5]
    }
}

struct Report {
    tracks: Vec<usize>,
    x: f64,
    z: f64,
    built: usize,
    missing: Vec<Missing>,
}

impl Report {
    fn add_tracks(&mut self, tracks: &[usize]) {
        self.tracks.extend_from_slice(tracks);
        self.tracks.sort_unstable();
        self.tracks.dedup();
    }

    fn remove(&mut self, at: usize) -> Report {
        Report {
            tracks: self.tracks.clone(),
            x: self.x,
            z: self.z,
            built: 0,
            missing: vec![self.missing.remove(at)],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy)]
    struct RampAt {
        x: f64,
        y: f64,
        z: f64,
        rot: usize,
    }

    fn input(ramps: &[RampAt], track_height: f64) -> Vec<f64> {
        let mut d = vec![1.0, -24.0, 24.0, 1.0, -1.0, -80.0, -60.0, 80.0, 60.0];
        d.extend([2.0, -70.0, -30.0, 70.0, 30.0]);
        d.extend([1.0, 4.0, -80.0, -60.0, 80.0, -60.0, 80.0, 60.0, -80.0, 60.0]);
        d.extend([1.0, track_height, 1.0, 24.0]);
        d.extend([
            1.0, 4.0, -320.0, -80.0, 320.0, -80.0, 320.0, 80.0, -320.0, 80.0,
        ]);
        d.extend([1.0, 0.0, 0.0, 0.0, 0.0, -160.0, -240.0, 16.0, 24.0]);
        for _ in 0..16 * 24 {
            d.extend([0.0, 1.0]);
        }
        d.push(ramps.len() as f64);
        for r in ramps {
            let x = turn(r.rot, [1.0, 0.0]);
            let z = turn(r.rot, [0.0, 1.0]);
            d.extend([0.0, r.x, r.y, r.z, 0.0]);
            d.extend([
                x[0], 0.0, z[0], 0.0, 0.0, 1.0, 0.0, 0.0, x[1], 0.0, z[1], 0.0,
            ]);
        }
        d.push(1.0);
        d.extend([0.0, 0.0, 0.0, 0.0, 16.0 * 24.0]);
        for row in 0..24 {
            for column in 0..16 {
                d.extend([f64::from(column - 8), f64::from(row - 12), 0.0]);
            }
        }
        d
    }

    fn result(data: &[f64]) -> (usize, usize, usize) {
        let out = check(data).unwrap();
        let crossings = out[0] as usize;
        if crossings == 0 {
            return (0, 0, 0);
        }
        let tracks = out[1] as usize;
        let at = 2 + tracks + 2;
        (crossings, out[at] as usize, out[at + 1] as usize)
    }

    #[test]
    fn reports_each_missing_or_misplaced_crossing_ramp() {
        let all = [
            RampAt {
                x: -80.0,
                y: 24.0,
                z: 140.0,
                rot: 0,
            },
            RampAt {
                x: 80.0,
                y: 24.0,
                z: 140.0,
                rot: 0,
            },
            RampAt {
                x: -80.0,
                y: 24.0,
                z: -140.0,
                rot: 2,
            },
            RampAt {
                x: 80.0,
                y: 24.0,
                z: -140.0,
                rot: 2,
            },
        ];
        assert_eq!(result(&input(&[], 0.0)), (1, 0, 4));
        assert_eq!(result(&input(&all[..3], 0.0)), (1, 3, 1));
        assert_eq!(result(&input(&all, 0.0)), (1, 4, 0));

        let mut wrong = all;
        wrong[3].rot = 0;
        assert_eq!(result(&input(&wrong, 0.0)), (1, 3, 1));

        let mut floating = all;
        floating[3].y += 8.0;
        assert_eq!(result(&input(&floating, 0.0)), (1, 3, 1));

        assert_eq!(result(&input(&[], 48.0)), (0, 0, 0));
    }

    #[test]
    fn requires_ramps_on_every_side_when_studs_support_only_one_side() {
        let mut data = input(&[], 0.0);
        let studs = 16 * 24;
        let start = data.len() - studs * 3;
        data.truncate(start);
        data[start - 1] = (16 * 12) as f64;
        for row in 0..12 {
            for column in 0..16 {
                data.extend([f64::from(column - 8), f64::from(row - 12), 0.0]);
            }
        }
        assert_eq!(result(&data), (1, 0, 4));

        let upper = [
            RampAt {
                x: -80.0,
                y: 24.0,
                z: 140.0,
                rot: 0,
            },
            RampAt {
                x: 80.0,
                y: 24.0,
                z: 140.0,
                rot: 0,
            },
        ];
        let mut partial = input(&upper, 0.0);
        let start = partial.len() - studs * 3;
        partial.truncate(start);
        partial[start - 1] = (16 * 12) as f64;
        for row in 0..12 {
            for column in 0..16 {
                partial.extend([f64::from(column - 8), f64::from(row - 12), 0.0]);
            }
        }
        assert_eq!(result(&partial), (1, 2, 2));

        let mut nearby_height = input(&[], 0.000_000_1);
        assert_eq!(result(&nearby_height), (1, 0, 4));
        nearby_height = input(&[], 0.0625);
        assert_eq!(result(&nearby_height), (0, 0, 0));
    }

    #[test]
    fn distinguishes_overlapping_and_touching_outlines() {
        let rect = |x0, z0, x1, z1| {
            Rect {
                min_x: x0,
                min_z: z0,
                max_x: x1,
                max_z: z1,
            }
            .outline()
        };
        let a = rect(0.0, 0.0, 100.0, 20.0);
        let diagonal = Outline::new(vec![vec![
            [-80.0, -50.0],
            [180.0, 70.0],
            [180.0, 90.0],
            [-80.0, -30.0],
        ]]);
        assert!(a.overlaps(&diagonal));
        assert!(diagonal.overlaps(&a));
        assert!(a.overlaps(&a));
        assert!(a.overlaps(&rect(90.0, -30.0, 110.0, 50.0)));
        assert!(!a.overlaps(&rect(100.0, 0.0, 120.0, 20.0)));
        assert!(!a.overlaps(&rect(100.0, 20.0, 120.0, 40.0)));
        assert!(!a.overlaps(&rect(120.0, 0.0, 140.0, 20.0)));
    }

    fn patches(gap: i32, height: f64) -> Vec<f64> {
        let mut d = vec![
            1.0,
            -24.0,
            24.0 + height,
            1.0,
            -1.0,
            -80.0,
            -60.0,
            80.0,
            60.0,
        ];
        d.extend([2.0, -70.0, -30.0, 70.0, 30.0]);
        d.extend([1.0, 4.0, -80.0, -60.0, 80.0, -60.0, 80.0, 60.0, -80.0, 60.0]);
        d.extend([1.0, height, 1.0, 24.0 + height]);
        d.extend([
            1.0, 4.0, -640.0, -80.0, 640.0, -80.0, 640.0, 80.0, -640.0, 80.0,
        ]);
        d.extend([1.0, 0.0, 0.0, height, 0.0, -640.0, -240.0, 64.0, 24.0]);
        for _ in 0..24 {
            for column in 0..64 {
                let road = column < 16 || (column >= 16 + gap && column < 32 + gap);
                d.extend([0.0, if road { 1.0 } else { 0.0 }]);
            }
        }
        d.extend([0.0, 0.0]);
        d
    }

    fn pieces(data: &[f64]) -> Vec<Vec<f64>> {
        let out = check(data).unwrap();
        let mut at = 1;
        let mut result = Vec::new();
        for _ in 0..out[0] as usize {
            let tracks = out[at] as usize;
            at += 1 + tracks + 3;
            let missing = out[at] as usize;
            at += 1;
            for _ in 0..missing {
                result.push(out[at..at + 6].to_vec());
                at += 6;
            }
        }
        result
    }

    #[test]
    fn reports_each_missing_ramp_once_across_separate_road_patches() {
        for gap in [1, 4, 16] {
            let data = patches(gap, 0.0);
            let out = check(&data).unwrap();
            assert_eq!(out[0], 2.0);
            let mut actual: Vec<(i64, i64, i64)> = pieces(&data)
                .iter()
                .map(|p| (p[2] as i64, p[3] as i64, p[5] as i64))
                .collect();
            actual.sort_unstable();
            let second = i64::from(-640 + (16 + gap) * 20);
            let mut expected = Vec::new();
            for x in [-560_i64, -400, second + 80, second + 240] {
                expected.push((x, -140, 1));
                expected.push((x, 140, -1));
            }
            expected.sort_unstable();
            assert_eq!(actual, expected);
        }
        assert_eq!(pieces(&patches(0, 0.0)).len(), 8);
    }

    #[test]
    fn keeps_missing_ramps_at_different_heights_and_directions() {
        let lower = patches(4, 0.0);
        let upper = patches(4, 48.0);
        let ramp_end = 1 + 9 + 4 + 2 + 8;
        let track_len = 3 + 2 + 8;
        let road_len = 8 + 64 * 24 * 2;
        let lower_track = &lower[ramp_end + 1..ramp_end + 1 + track_len];
        let mut upper_track = upper[ramp_end + 1..ramp_end + 1 + track_len].to_vec();
        upper_track[2] = 24.0;
        let lower_road = &lower[ramp_end + 2 + track_len..ramp_end + 2 + track_len + road_len];
        let upper_road = &upper[ramp_end + 2 + track_len..ramp_end + 2 + track_len + road_len];

        let mut d = vec![1.0];
        d.extend_from_slice(&lower[1..ramp_end]);
        d.push(2.0);
        d.extend_from_slice(lower_track);
        d.extend_from_slice(&upper_track);
        d.push(2.0);
        d.extend_from_slice(lower_road);
        d.extend_from_slice(upper_road);
        d.extend([0.0, 0.0]);

        let found = pieces(&d);
        assert_eq!(found.len(), 16);
        assert!(found.iter().all(|p| p[1] == 0.0));
        assert_eq!(found.iter().filter(|p| **p == found[0]).count(), 2);
        assert_eq!(found.iter().filter(|p| p[5] == 1.0).count(), 8);
        assert_eq!(found.iter().filter(|p| p[5] == -1.0).count(), 8);
    }

    #[test]
    fn reports_a_ramp_once_when_separate_crossings_share_a_connected_road() {
        let mut d = patches(4, 0.0);
        let ramp_end = 1 + 9 + 4 + 2 + 8;
        let track_len = 3 + 2 + 8;
        let cells = ramp_end + 2 + track_len + 8;
        for row in 0..2 {
            for column in 16..20 {
                d[cells + (row * 64 + column) * 2 + 1] = 1.0;
            }
        }
        let found = pieces(&d);
        assert_eq!(check(&d).unwrap()[0], 2.0);
        assert_eq!(found.len(), 8);
        for (i, piece) in found.iter().enumerate() {
            assert!(!found[..i].contains(piece));
        }
    }
}
