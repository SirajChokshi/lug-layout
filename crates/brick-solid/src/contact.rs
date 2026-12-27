use crate::coaxial::Assembly;
use crate::cover::PartSolid;
use crate::pose::{component, enclose, enclosing, overlap_along, plan_overlap_area, shared_box};
use brick_math::affine::{Affine, Vec3};
use brick_math::vec3::{cross, dot, lerp, sub};

type Face = [Vec3; 3];

fn normal(face: &Face) -> Vec3 {
    cross(sub(face[1], face[0]), sub(face[2], face[0]))
}

fn projection(n: Vec3) -> [usize; 2] {
    let a = n.map(f64::abs);
    if a[0] >= a[1] && a[0] >= a[2] {
        [1, 2]
    } else if a[1] >= a[2] {
        [0, 2]
    } else {
        [0, 1]
    }
}

fn orient(a: Vec3, b: Vec3, c: Vec3, [x, y]: [usize; 2]) -> f64 {
    (b[x] - a[x]) * (c[y] - a[y]) - (b[y] - a[y]) * (c[x] - a[x])
}

fn inside(p: Vec3, face: &Face, axes: [usize; 2]) -> bool {
    let d = [0, 1, 2].map(|k| orient(face[k], face[(k + 1) % 3], p, axes));
    !(d.iter().any(|&v| v < 0.0) && d.iter().any(|&v| v > 0.0))
}

fn segment_face(p: Vec3, q: Vec3, face: &Face, n: Vec3, out: &mut Vec<Vec3>) {
    let dp = dot(sub(p, face[0]), n);
    let dq = dot(sub(q, face[0]), n);
    if (dp > 0.0 && dq > 0.0) || (dp < 0.0 && dq < 0.0) {
        return;
    }
    let axes = projection(n);
    if dp == 0.0 && dq == 0.0 {
        for end in [p, q] {
            if inside(end, face, axes) {
                out.push(end);
            }
        }
        let [x, y] = axes;
        let d = sub(q, p);
        for k in 0..3 {
            let r = face[k];
            let e = sub(face[(k + 1) % 3], r);
            let denominator = d[x] * e[y] - d[y] * e[x];
            if denominator != 0.0 {
                let w = sub(r, p);
                let t = (w[x] * e[y] - w[y] * e[x]) / denominator;
                let u = (w[x] * d[y] - w[y] * d[x]) / denominator;
                if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
                    out.push(lerp(p, q, t));
                }
            }
        }
        return;
    }
    let point = if dp == 0.0 {
        p
    } else if dq == 0.0 {
        q
    } else {
        lerp(p, q, dp / (dp - dq))
    };
    if inside(point, face, axes) {
        out.push(point);
    }
}

pub fn boxes_meet(a: &[Vec3; 2], b: &[Vec3; 2]) -> bool {
    (0..3).all(|axis| a[0][axis] <= b[1][axis] && b[0][axis] <= a[1][axis])
}

fn face_contacts(a: &Face, b: &Face, out: &mut Vec<Vec3>) {
    out.clear();
    let na = normal(a);
    let nb = normal(b);
    if na == [0.0; 3] || nb == [0.0; 3] {
        return;
    }
    for k in 0..3 {
        segment_face(a[k], a[(k + 1) % 3], b, nb, out);
        segment_face(b[k], b[(k + 1) % 3], a, na, out);
    }
}

fn supports(lower: &[Face], upper: &[Face], axle_height: f64) -> bool {
    let upper: Vec<(Face, [Vec3; 2])> = upper
        .iter()
        .filter(|face| face.iter().any(|p| p[1] >= axle_height))
        .map(|&face| (face, enclose(face.into_iter())))
        .collect();
    let mut contacts = Vec::new();
    for face in lower {
        let bounds = enclose(face.iter().copied());
        if bounds[1][1] < axle_height {
            continue;
        }
        for (other, other_bounds) in &upper {
            if !boxes_meet(&bounds, other_bounds) {
                continue;
            }
            face_contacts(face, other, &mut contacts);
            if contacts.iter().any(|p| p[1] > axle_height) {
                let lower_normal = normal(face);
                let upper_normal = normal(other);
                if lower_normal[1] != 0.0 || upper_normal[1] != 0.0 {
                    return true;
                }
            }
        }
    }
    false
}

pub struct PartSurface<'s> {
    pub body: &'s PartSolid,
    pub studs: Vec<(&'s PartSolid, &'s Affine)>,
}

impl PartSurface<'_> {
    pub fn points(&self, matrix: Affine) -> impl Iterator<Item = Vec3> + '_ {
        let studs = self.studs.iter();
        self.body
            .points(matrix)
            .chain(studs.flat_map(move |(stud, at)| stud.points(matrix.then(at))))
    }

    pub fn faces_within(&self, matrix: &Affine, within: [Vec3; 2]) -> Vec<[Vec3; 3]> {
        let mut out = Vec::new();
        self.body.faces_within(matrix, within, &mut out);
        for (stud, at) in &self.studs {
            stud.faces_within(&matrix.then(at), within, &mut out);
        }
        out
    }

    pub fn within(&self, matrix: &Affine, within: [Vec3; 2]) -> bool {
        self.body.has_surface_within(matrix, within)
            || self
                .studs
                .iter()
                .any(|(stud, at)| stud.has_surface_within(&matrix.then(at), within))
    }
}

struct Groups {
    parent: Vec<usize>,
    wheeled: Vec<bool>,
    bodied: Vec<bool>,
}

impl Groups {
    fn root(&mut self, mut i: usize) -> usize {
        while self.parent[i] != i {
            self.parent[i] = self.parent[self.parent[i]];
            i = self.parent[i];
        }
        i
    }

    fn join(&mut self, a: usize, b: usize) {
        let a = self.root(a);
        let b = self.root(b);
        if a != b {
            self.parent[b] = a;
            self.wheeled[a] |= self.wheeled[b];
            self.bodied[a] |= self.bodied[b];
        }
    }
}

pub struct Seating<'a> {
    pub surfaces: &'a [&'a PartSurface<'a>],
    pub matrices: Vec<&'a Affine>,
    pub bounds: &'a [[Vec3; 2]],
    pub axles: Vec<Option<f64>>,
    pub excluded: &'a [usize],
}

impl Seating<'_> {
    fn carries(&self, wheel: usize, body: usize, axle: f64) -> bool {
        let a = &self.bounds[wheel];
        let b = &self.bounds[body];
        if !boxes_meet(a, b) || b[1][1] <= axle || a[1][1] <= axle {
            return false;
        }
        let mut within = shared_box(a, b);
        within[0][1] = within[0][1].max(axle);
        let lower = self.surfaces[wheel].faces_within(self.matrices[wheel], within);
        if lower.is_empty() {
            return false;
        }
        let upper = self.surfaces[body].faces_within(self.matrices[body], within);
        supports(&lower, &upper, axle)
    }

    pub fn link(
        &self,
        neighbours: &mut [Vec<usize>],
        assemblies: &[Option<Assembly>],
        mut misses: impl FnMut(usize, usize) -> bool,
    ) -> Vec<(usize, usize)> {
        let n = neighbours.len();
        let mut groups = Groups {
            parent: (0..n).collect(),
            wheeled: self.axles.iter().map(Option::is_some).collect(),
            bodied: self.axles.iter().map(Option::is_none).collect(),
        };
        for (a, adjacent) in neighbours.iter().enumerate() {
            for &b in adjacent {
                groups.join(a, b);
            }
        }
        let mut candidates: Vec<Vec<(usize, usize)>> = Vec::new();
        let mut seated = Vec::new();
        for i in 0..n {
            let Some(axle) = self.axles[i] else {
                continue;
            };
            let members: Vec<usize> = match &assemblies[i] {
                Some(assembly) if assembly.owner != i => continue,
                Some(assembly) => assembly.members.iter().map(|m| m.instance).collect(),
                None => vec![i],
            };
            let group = groups.root(i);
            if groups.bodied[group] {
                continue;
            }
            let mut found = Vec::new();
            for &wheel in &members {
                for body in 0..n {
                    if self.axles[body].is_none()
                        && !self.excluded.contains(&body)
                        && self.carries(wheel, body, axle)
                    {
                        found.push((wheel, body));
                    }
                }
            }
            let mut checked: Vec<(usize, bool)> = Vec::new();
            found.retain(|&(_, body)| {
                let body_group = groups.root(body);
                if let Some(&(_, allowed)) = checked.iter().find(|(g, _)| *g == body_group) {
                    return allowed;
                }
                let allowed = !(0..n).any(|other| {
                    groups.root(other) == body_group
                        && members.iter().any(|&wheel| {
                            boxes_meet(&self.bounds[wheel], &self.bounds[other])
                                && misses(wheel, other)
                        })
                });
                checked.push((body_group, allowed));
                allowed
            });
            if !found.is_empty() {
                if assemblies[i].is_some() {
                    for pair in members.windows(2) {
                        seated.push((pair[0], pair[1]));
                    }
                }
                candidates.push(found);
            }
        }
        for pass in 0..2 {
            for found in &candidates {
                let mut roots: Vec<usize> = found.iter().map(|&(_, b)| groups.root(b)).collect();
                brick_math::sort(&mut roots);
                roots.dedup();
                if pass == 0 && roots.len() > 1 {
                    continue;
                }
                for &(wheel, body) in found {
                    let a = groups.root(wheel);
                    let b = groups.root(body);
                    let separate_cars = a != b
                        && groups.wheeled[a]
                        && groups.bodied[a]
                        && groups.wheeled[b]
                        && groups.bodied[b];
                    if !separate_cars && !seated.contains(&(wheel, body)) {
                        groups.join(a, b);
                        neighbours[wheel].push(body);
                        neighbours[body].push(wheel);
                        seated.push((wheel, body));
                    }
                }
            }
        }
        seated
    }
}

pub fn touching_groups(
    parts: &[&PartSurface],
    matrices: &[&Affine],
    bounds: &[[Vec3; 2]],
    neighbours: &[Vec<usize>],
    members: &[usize],
    seated: &[(usize, usize)],
) -> Vec<Vec<usize>> {
    let surface_within = |i: usize, within: [Vec3; 2]| parts[i].within(matrices[i], within);
    let mut touching = vec![Vec::new(); matrices.len()];
    for &i in members {
        for &j in neighbours[i].iter().filter(|&&j| j > i) {
            let within = shared_box(&bounds[i], &bounds[j]);
            if seated.contains(&(i, j))
                || seated.contains(&(j, i))
                || (surface_within(i, within) && surface_within(j, within))
            {
                touching[i].push(j);
                touching[j].push(i);
            }
        }
    }
    let mut seen = vec![true; matrices.len()];
    let mut groups = Vec::new();
    for &seed in members {
        if !seen[seed] {
            groups.push(component(seed, &touching, |_| true, &mut seen));
        }
    }
    groups
}

pub fn components(neighbours: &[Vec<usize>], mut seen: Vec<bool>) -> Vec<Vec<usize>> {
    let mut groups = Vec::new();
    for seed in 0..neighbours.len() {
        if !seen[seed] {
            groups.push(component(seed, neighbours, |_| true, &mut seen));
        }
    }
    groups
}

pub fn geometry_members(
    neighbours: &[Vec<usize>],
    bounds: &[[Vec3; 2]],
    measured: impl Fn(usize) -> bool,
    attachments: &[usize],
) -> Vec<usize> {
    let groups = components(neighbours, vec![false; neighbours.len()]);
    let mut owner = vec![0; neighbours.len()];
    for (index, group) in groups.iter().enumerate() {
        for &i in group {
            owner[i] = index;
        }
    }
    groups
        .into_iter()
        .enumerate()
        .filter(|(index, group)| {
            group.iter().any(|&i| measured(i))
                || (group.iter().any(|i| attachments.contains(i))
                    && group.iter().any(|&i| {
                        (0..bounds.len())
                            .any(|j| owner[j] != *index && boxes_meet(&bounds[i], &bounds[j]))
                    }))
        })
        .flat_map(|(_, group)| group)
        .filter(|&i| measured(i) || attachments.contains(&i))
        .collect()
}

pub fn link_assemblies(neighbours: &mut [Vec<usize>], assemblies: &[Option<Assembly>]) {
    for assembly in assemblies.iter().flatten() {
        for pair in assembly.members.windows(2) {
            neighbours[pair[0].instance].push(pair[1].instance);
            neighbours[pair[1].instance].push(pair[0].instance);
        }
    }
}

const CONTACT_OVERLAP_LDU: f64 = 2.0;

fn rests_on(part: &[Vec3; 2], under: &[Vec3; 2]) -> bool {
    part[0][1] == under[1][1]
        && [0, 2]
            .iter()
            .all(|&axis| overlap_along(part, under, axis) > CONTACT_OVERLAP_LDU)
}

pub fn take_resting(
    carriers: &mut [Vec<usize>],
    loose: &mut Vec<Vec<usize>>,
    bounds: &[[Vec3; 2]],
) {
    loop {
        let before = loose.len();
        loose.retain(|group| {
            let carrier = carriers
                .iter()
                .enumerate()
                .filter(|(_, members)| {
                    group
                        .iter()
                        .any(|&part| members.iter().any(|&m| rests_on(&bounds[part], &bounds[m])))
                })
                .map(|(v, members)| {
                    let area =
                        plan_overlap_area(&enclosing(group, bounds), &enclosing(members, bounds));
                    (v, area)
                })
                .reduce(|best, next| if next.1 > best.1 { next } else { best });
            match carrier {
                Some((v, _)) => {
                    carriers[v].extend(group);
                    false
                }
                None => true,
            }
        });
        if loose.len() == before {
            return;
        }
    }
}

pub fn attach_loose_parts(
    parts: &[&PartSurface],
    matrices: &[&Affine],
    bounds: &[[Vec3; 2]],
    loose: &[usize],
    neighbours: &mut [Vec<usize>],
    seated: &mut Vec<(usize, usize)>,
    rolling: impl Fn(usize) -> bool,
) {
    let n = matrices.len();
    for &part in loose {
        loop {
            let group = component(part, neighbours, |_| true, &mut vec![false; n]);
            if group.iter().any(|&i| rolling(i)) {
                break;
            }
            let carrier = (0..n)
                .filter(|body| !loose.contains(body) && !rolling(*body) && !group.contains(body))
                .find_map(|body| {
                    group
                        .iter()
                        .copied()
                        .find(|&member| {
                            let within = shared_box(&bounds[member], &bounds[body]);
                            boxes_meet(&bounds[member], &bounds[body])
                                && parts[member].within(matrices[member], within)
                                && parts[body].within(matrices[body], within)
                        })
                        .map(|member| (member, body))
                });
            let Some((member, body)) = carrier else {
                break;
            };
            neighbours[member].push(body);
            neighbours[body].push(member);
            seated.push((member, body));
        }
    }
}
