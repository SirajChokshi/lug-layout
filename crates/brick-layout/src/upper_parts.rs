use brick_math::units::{BRICK_LDU, PLATE_LDU, STUD_LDU};

const BRICK: f64 = BRICK_LDU as f64;
const PLATE: f64 = PLATE_LDU as f64;
const STUD: f64 = STUD_LDU as f64;
const GRID_LIMIT: usize = 48;
const MIN_GAP: f64 = BRICK + PLATE;
const MAX_GAP_WEIGHT: f64 = 5.0 * BRICK;
const LEVEL_BAND: f64 = BRICK + PLATE;
const EPS: f64 = 0.001;

#[derive(Clone, Copy, Debug)]
pub struct Part {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub node: usize,
}

#[derive(Clone, Copy, Debug)]
struct Bounds {
    min: [f64; 3],
    max: [f64; 3],
}

impl Bounds {
    fn empty() -> Self {
        Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
        }
    }

    fn add(&mut self, other: Bounds) {
        for k in 0..3 {
            self.min[k] = self.min[k].min(other.min[k]);
            self.max[k] = self.max[k].max(other.max[k]);
        }
    }

    fn area(self) -> f64 {
        (self.max[0] - self.min[0]).max(0.0) * (self.max[2] - self.min[2]).max(0.0)
    }
}

struct Grid {
    bounds: Bounds,
    nx: usize,
    nz: usize,
    dx: f64,
    dz: f64,
}

impl Grid {
    fn new(bounds: Bounds) -> Self {
        let w = bounds.max[0] - bounds.min[0];
        let d = bounds.max[2] - bounds.min[2];
        let nx = ((w / STUD).ceil().max(1.0) as usize).min(GRID_LIMIT);
        let nz = ((d / STUD).ceil().max(1.0) as usize).min(GRID_LIMIT);
        Self {
            bounds,
            nx,
            nz,
            dx: if w > 0.0 { w / nx as f64 } else { 1.0 },
            dz: if d > 0.0 { d / nz as f64 } else { 1.0 },
        }
    }

    fn axis(&self, part: &Part, k: usize, n: usize, step: f64) -> (usize, usize) {
        let first = ((part.min[k] - self.bounds.min[k]) / step - 0.5 - 1e-8)
            .ceil()
            .max(0.0) as usize;
        let last = ((part.max[k] - self.bounds.min[k]) / step - 0.5 + 1e-8).floor();
        if last < 0.0 || first > (last as usize).min(n - 1) {
            let center = (part.min[k] + part.max[k]) / 2.0;
            let at = (((center - self.bounds.min[k]) / step).floor().max(0.0) as usize).min(n - 1);
            return (at, at);
        }
        (first, (last as usize).min(n - 1))
    }

    fn cells(&self, part: &Part, mut visit: impl FnMut(usize)) {
        let (x0, x1) = self.axis(part, 0, self.nx, self.dx);
        let (z0, z1) = self.axis(part, 2, self.nz, self.dz);
        for z in z0..=z1 {
            for x in x0..=x1 {
                visit(z * self.nx + x);
            }
        }
    }
}

fn find(parent: &mut [usize], mut x: usize) -> usize {
    while parent[x] != x {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    x
}

#[derive(Clone, Copy)]
enum Unit {
    Part(usize),
    Node(usize),
}

struct Tree<'a> {
    parts: &'a [Part],
    loose: &'a [bool],
    own: Vec<Vec<usize>>,
    children: Vec<Vec<usize>>,
    members: Vec<Vec<usize>>,
    bounds: Vec<Bounds>,
    hidden: Vec<bool>,
    whole: Bounds,
}

impl Tree<'_> {
    fn bounds_of(&self, ids: &[usize]) -> Bounds {
        let mut b = Bounds::empty();
        for &i in ids {
            let p = self.parts[i];
            b.add(Bounds {
                min: p.min,
                max: p.max,
            });
        }
        b
    }

    fn midpoint(&self, ids: &[usize]) -> Option<f64> {
        let b = self.bounds_of(ids);
        if ids.len() < 2 || b.max[1] - b.min[1] < 2.0 * PLATE {
            return None;
        }
        let mid = (b.min[1] + b.max[1]) / 2.0;
        ids.iter()
            .map(|&i| self.parts[i].min[1])
            .filter(|&y| y > b.min[1] + PLATE)
            .min_by(|a, b| (a - mid).abs().total_cmp(&(b - mid).abs()))
    }

    fn cut(&self, ids: &[usize], fallback: bool) -> Option<f64> {
        let b = self.bounds_of(ids);
        let height = b.max[1] - b.min[1];
        if ids.len() < 2 || height < 2.0 * PLATE {
            return None;
        }
        let grid = Grid::new(b);
        let mut cells: Vec<Vec<usize>> = vec![Vec::new(); grid.nx * grid.nz];
        for &i in ids {
            grid.cells(&self.parts[i], |c| cells[c].push(i));
        }
        let mut occupied = 0usize;
        let mut covers: Vec<(f64, f64)> = Vec::new();
        for cell in &mut cells {
            if cell.is_empty() {
                continue;
            }
            occupied += 1;
            cell.sort_by(|&a, &c| self.parts[a].min[1].total_cmp(&self.parts[c].min[1]));
            let mut top = self.parts[cell[0]].max[1];
            for &i in &cell[1..] {
                let p = self.parts[i];
                let gap = p.min[1] - top;
                if gap >= MIN_GAP {
                    covers.push((p.min[1], gap.min(MAX_GAP_WEIGHT)));
                }
                top = top.max(p.max[1]);
            }
        }
        covers.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut scores: Vec<(f64, f64)> = Vec::new();
        let mut end = 0;
        let mut sum = 0.0;
        for start in 0..covers.len() {
            let y = covers[start].0;
            if start > 0 {
                sum -= covers[start - 1].1;
            }
            if end < start {
                end = start;
                sum = 0.0;
            }
            while end < covers.len() && covers[end].0 <= y + LEVEL_BAND {
                sum += covers[end].1;
                end += 1;
            }
            if scores.last().is_none_or(|last| last.0 != y) {
                scores.push((y, sum));
            }
        }
        let strongest = scores.iter().map(|s| s.1).fold(0.0, f64::max);
        let threshold = (strongest * 0.5).max(occupied as f64 * MIN_GAP * 0.05);
        let significant: Vec<(f64, f64)> = scores
            .into_iter()
            .filter(|&(y, s)| s >= threshold && y >= b.min[1] + BRICK.max(height * 0.2))
            .collect();
        if let Some(&(first, _)) = significant.first() {
            let mut best = significant[0];
            for &s in &significant {
                if s.0 > first + LEVEL_BAND {
                    break;
                }
                if s.1 > best.1 {
                    best = s;
                }
            }
            return Some(best.0);
        }
        if fallback {
            self.midpoint(ids)
        } else {
            None
        }
    }

    fn apply_part(&mut self, part: usize, cut: f64) {
        if self.parts[part].min[1] >= cut - EPS {
            self.hidden[part] = true;
        }
    }

    fn apply(&mut self, node: usize, cut: f64, scope: Bounds, root: bool) {
        if self.members[node].is_empty() {
            return;
        }
        let b = self.bounds[node];
        if b.min[1] >= cut - EPS {
            for k in 0..self.members[node].len() {
                self.hidden[self.members[node][k]] = true;
            }
            return;
        }
        if b.max[1] <= cut {
            return;
        }
        if !root && !self.loose[node] {
            let small = b.area() < scope.area() * 0.25;
            if small && b.max[1] - cut <= (2.0 * BRICK).max(cut - b.min[1]) {
                return;
            }
            let above = self.members[node]
                .iter()
                .filter(|&&i| self.parts[i].min[1] >= cut - EPS)
                .count();
            if above * 5 >= self.members[node].len() * 4 && b.min[1] >= cut - BRICK {
                for k in 0..self.members[node].len() {
                    self.hidden[self.members[node][k]] = true;
                }
                return;
            }
        }
        for k in 0..self.own[node].len() {
            self.apply_part(self.own[node][k], cut);
        }
        for k in 0..self.children[node].len() {
            self.apply(self.children[node][k], cut, scope, false);
        }
    }

    fn process(&mut self, node: usize) {
        if self.members[node].len() < 2 {
            return;
        }
        let mut units: Vec<Unit> = self.own[node].iter().map(|&i| Unit::Part(i)).collect();
        units.extend(
            self.children[node]
                .iter()
                .filter(|&&c| !self.members[c].is_empty())
                .map(|&c| Unit::Node(c)),
        );
        if let [Unit::Node(only)] = units.as_slice() {
            self.process(*only);
            return;
        }
        let scope = self.bounds[node];
        let grid = Grid::new(scope);
        let mut parent: Vec<usize> = (0..units.len()).collect();
        let mut owner: Vec<Option<usize>> = vec![None; grid.nx * grid.nz];
        for (u, unit) in units.iter().enumerate() {
            let ids: &[usize] = match *unit {
                Unit::Part(ref i) => std::slice::from_ref(i),
                Unit::Node(n) => &self.members[n],
            };
            for &i in ids {
                grid.cells(&self.parts[i], |c| {
                    if let Some(previous) = owner[c] {
                        let a = find(&mut parent, previous);
                        let b = find(&mut parent, u);
                        if a != b {
                            parent[a] = b;
                        }
                    } else {
                        owner[c] = Some(u);
                    }
                });
            }
        }
        let mut groups: Vec<Vec<usize>> = Vec::new();
        let mut group_of: Vec<Option<usize>> = vec![None; units.len()];
        for u in 0..units.len() {
            let r = find(&mut parent, u);
            let g = match group_of[r] {
                Some(g) => g,
                None => {
                    groups.push(Vec::new());
                    group_of[r] = Some(groups.len() - 1);
                    groups.len() - 1
                }
            };
            groups[g].push(u);
        }
        if groups.len() == 1 {
            let ids = self.members[node].clone();
            if let Some(cut) = self.cut(&ids, true) {
                self.apply(node, cut, scope, true);
            }
            return;
        }
        for group in groups {
            let mut ids = Vec::new();
            for &u in &group {
                match units[u] {
                    Unit::Part(i) => ids.push(i),
                    Unit::Node(n) => ids.extend_from_slice(&self.members[n]),
                }
            }
            if ids.len() < 2 {
                continue;
            }
            let b = self.bounds_of(&ids);
            let small = b.area() < self.whole.area() * 0.25;
            let Some(cut) = self.cut(&ids, !small) else {
                continue;
            };
            let single = group.len() == 1;
            for u in group {
                match units[u] {
                    Unit::Part(i) => self.apply_part(i, cut),
                    Unit::Node(n) => self.apply(n, cut, b, single),
                }
            }
        }
    }
}

pub fn upper_parts(
    parents: &[Option<usize>],
    loose: &[bool],
    parts: &[Part],
    scope: usize,
) -> Option<Vec<bool>> {
    let n = parents.len();
    if n == 0 || loose.len() != n || scope >= n || parents[0].is_some() {
        return None;
    }
    let mut children = vec![Vec::new(); n];
    for (i, parent) in parents.iter().enumerate().skip(1) {
        let p = (*parent)?;
        if p >= i {
            return None;
        }
        children[p].push(i);
    }
    let mut own = vec![Vec::new(); n];
    for (i, p) in parts.iter().enumerate() {
        if p.node >= n
            || (0..3).any(|k| !p.min[k].is_finite() || !p.max[k].is_finite() || p.min[k] > p.max[k])
        {
            return None;
        }
        own[p.node].push(i);
    }
    let mut members = own.clone();
    let mut bounds: Vec<Bounds> = (0..n)
        .map(|node| {
            let mut b = Bounds::empty();
            for &i in &own[node] {
                b.add(Bounds {
                    min: parts[i].min,
                    max: parts[i].max,
                });
            }
            b
        })
        .collect();
    for node in (1..n).rev() {
        let p = parents[node]?;
        let child = members[node].clone();
        members[p].extend(child);
        let b = bounds[node];
        bounds[p].add(b);
    }
    let whole = bounds[scope];
    let mut tree = Tree {
        parts,
        loose,
        own,
        children,
        members,
        bounds,
        hidden: vec![false; parts.len()],
        whole,
    };
    tree.process(scope);
    let ids = tree.members[scope].clone();
    if !ids.iter().any(|&i| tree.hidden[i]) {
        if let Some(cut) = tree.cut(&ids, true) {
            for &i in &ids {
                tree.apply_part(i, cut);
            }
        }
    }
    if !ids.is_empty() && ids.iter().all(|&i| tree.hidden[i]) {
        for &i in &ids {
            tree.hidden[i] = false;
        }
    }
    Some(tree.hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(min: [f64; 3], max: [f64; 3], node: usize) -> Part {
        Part { min, max, node }
    }

    fn house() -> Vec<Part> {
        vec![
            part([0.0, 0.0, 0.0], [160.0, 8.0, 160.0], 1),
            part([0.0, 8.0, 0.0], [20.0, 128.0, 160.0], 1),
            part([140.0, 8.0, 0.0], [160.0, 128.0, 160.0], 1),
            part([60.0, 8.0, 60.0], [100.0, 80.0, 100.0], 3),
            part([60.0, 80.0, 60.0], [100.0, 136.0, 100.0], 3),
            part([0.0, 128.0, 0.0], [160.0, 136.0, 160.0], 2),
            part([20.0, 136.0, 20.0], [40.0, 200.0, 40.0], 2),
        ]
    }

    #[test]
    fn hides_the_upper_assembly_and_keeps_interior_assemblies_whole() {
        let parents = [None, Some(0), Some(0), Some(0)];
        let loose = [false; 4];
        let hidden = upper_parts(&parents, &loose, &house(), 0).unwrap();
        assert_eq!(hidden, [false, false, false, false, false, true, true]);
    }

    #[test]
    fn finds_upper_parts_in_a_flat_assembly() {
        let mut parts = house();
        for p in &mut parts {
            p.node = 0;
        }
        let hidden = upper_parts(&[None], &[false], &parts, 0).unwrap();
        assert_eq!(hidden, [false, false, false, false, false, true, true]);
    }

    #[test]
    fn limits_hiding_to_the_selected_assembly() {
        let mut parts = house();
        let offset = parts.len();
        for mut p in house() {
            p.min[0] += 400.0;
            p.max[0] += 400.0;
            p.node += 4;
            parts.push(p);
        }
        let parents = [
            None,
            Some(0),
            Some(0),
            Some(0),
            Some(0),
            Some(4),
            Some(4),
            Some(4),
        ];
        parts.iter_mut().skip(offset).for_each(|p| {
            if p.node == 4 {
                p.node = 5;
            }
        });
        let hidden = upper_parts(&parents, &[false; 8], &parts, 4).unwrap();
        assert!(hidden[..offset].iter().all(|h| !h));
        assert!(hidden[offset + 5] && hidden[offset + 6]);
    }

    #[test]
    fn leaves_single_and_flat_models_unchanged() {
        let flat = vec![
            part([0.0, 0.0, 0.0], [80.0, 8.0, 80.0], 0),
            part([80.0, 0.0, 0.0], [160.0, 8.0, 80.0], 0),
        ];
        assert_eq!(
            upper_parts(&[None], &[false], &flat, 0).unwrap(),
            [false, false]
        );
        assert_eq!(
            upper_parts(&[None], &[false], &flat[..1], 0).unwrap(),
            [false]
        );
        assert!(upper_parts(&[None, Some(1)], &[false; 2], &flat, 0).is_none());
    }
}
