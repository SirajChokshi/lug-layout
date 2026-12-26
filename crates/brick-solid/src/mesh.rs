use std::collections::{BTreeMap, HashMap, HashSet};

use brick_ldraw::flatten::Triangle;
use brick_math::affine::Vec3;

pub const WELD_EPSILON_LDU: f64 = 0.05;
const MIN_SMOOTHING_COSINE: f64 = 0.5;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Mesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub groups: Vec<ColorGroup>,
    pub file_order: Vec<u32>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ColorGroup {
    pub color: u32,
    pub indices: Vec<u32>,
}

impl Mesh {
    pub fn vertex_count(&self) -> usize {
        self.positions.len() / 3
    }

    pub fn triangle_count(&self) -> usize {
        self.groups.iter().map(|g| g.indices.len() / 3).sum()
    }

    pub fn faces_in_file_order(&self) -> Vec<(u32, [u32; 3], u32)> {
        let corners = self.groups.iter().flat_map(|group| {
            let triangles = group.indices.as_chunks::<3>().0;
            triangles.iter().map(|&corners| (group.color, corners))
        });
        let mut faces: Vec<(u32, [u32; 3], u32)> = corners
            .zip(&self.file_order)
            .map(|((color, corners), &order)| (color, corners, order))
            .collect();
        faces.sort_by_key(|&(_, _, order)| order);
        faces
    }

    pub fn bounds(&self) -> Option<[[f32; 3]; 2]> {
        if self.positions.is_empty() {
            return None;
        }
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for vertex in self.positions.as_chunks::<3>().0 {
            for axis in 0..3 {
                min[axis] = min[axis].min(vertex[axis]);
                max[axis] = max[axis].max(vertex[axis]);
            }
        }
        Some([min, max])
    }
}

type WeldKey = (i64, i64, i64);
type EdgeIncidence = (usize, usize, usize);

fn weld_key(p: Vec3) -> WeldKey {
    (
        (p[0] / WELD_EPSILON_LDU).round() as i64,
        (p[1] / WELD_EPSILON_LDU).round() as i64,
        (p[2] / WELD_EPSILON_LDU).round() as i64,
    )
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(v: Vec3) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn edge_key(a: u32, b: u32) -> (u32, u32) {
    if a < b {
        (a, b)
    } else {
        (b, a)
    }
}

struct DisjointSet {
    parent: Vec<usize>,
}

impl DisjointSet {
    fn new(size: usize) -> Self {
        DisjointSet {
            parent: (0..size).collect(),
        }
    }

    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }

    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[ra] = rb;
        }
    }
}

fn neighbours_round<'f>(
    edge: Vec3,
    unit: &[Vec3],
    faces: &'f mut [EdgeIncidence],
) -> impl Iterator<Item = [EdgeIncidence; 2]> + use<'f> {
    let first = unit[faces[0].0];
    let quarter = cross(edge, first);
    let scale = length(quarter);
    let turn = |face: usize| {
        let x = dot(unit[face], first);
        let y = dot(unit[face], quarter) / scale;
        let across = x / (x.abs() + y.abs());
        if y < 0.0 {
            2.0 + across
        } else {
            -across
        }
    };
    faces.sort_by(|a, b| turn(a.0).total_cmp(&turn(b.0)));
    let wrap = (faces.len() > 2).then(|| [faces[faces.len() - 1], faces[0]]);
    faces.windows(2).map(|pair| [pair[0], pair[1]]).chain(wrap)
}

struct Welded {
    positions: Vec<Vec3>,
    triangles: Vec<([u32; 3], u32)>,
    sources: Vec<u32>,
    face_normals: Vec<Vec3>,
}

fn weld(triangles: &[Triangle]) -> (Welded, HashMap<WeldKey, u32>) {
    let mut lookup: HashMap<WeldKey, u32> = HashMap::new();
    let mut positions: Vec<Vec3> = Vec::new();
    let mut welded = Vec::new();
    let mut sources = Vec::new();
    let mut face_normals = Vec::new();
    let mut index_of = |p: Vec3, positions: &mut Vec<Vec3>| -> u32 {
        *lookup.entry(weld_key(p)).or_insert_with(|| {
            positions.push(p);
            (positions.len() - 1) as u32
        })
    };
    for (source, triangle) in (0u32..).zip(triangles) {
        let windings: &[[usize; 3]] = if triangle.double_sided {
            &[[0, 1, 2], [0, 2, 1]]
        } else {
            &[[0, 1, 2]]
        };
        for order in windings {
            let corners = order.map(|i| index_of(triangle.points[i], &mut positions));
            if corners[0] == corners[1] || corners[1] == corners[2] || corners[0] == corners[2] {
                continue;
            }
            let [a, b, c] = corners.map(|i| positions[i as usize]);
            let normal = cross(sub(b, a), sub(c, a));
            if length(normal) == 0.0 {
                continue;
            }
            welded.push((corners, triangle.color));
            sources.push(source);
            face_normals.push(normal);
        }
    }
    (
        Welded {
            positions,
            triangles: welded,
            sources,
            face_normals,
        },
        lookup,
    )
}

pub fn build(triangles: &[Triangle], hard_edges: &[[Vec3; 2]]) -> Mesh {
    let (welded, lookup) = weld(triangles);
    let hard: HashSet<(u32, u32)> = hard_edges
        .iter()
        .filter_map(|[a, b]| {
            let ia = lookup.get(&weld_key(*a))?;
            let ib = lookup.get(&weld_key(*b))?;
            Some(edge_key(*ia, *ib))
        })
        .collect();

    let mut incidences: HashMap<(u32, u32), Vec<EdgeIncidence>> = HashMap::new();
    for (face, (corners, _)) in welded.triangles.iter().enumerate() {
        for edge in 0..3 {
            let a = edge;
            let b = (edge + 1) % 3;
            incidences
                .entry(edge_key(corners[a], corners[b]))
                .or_default()
                .push((face, a, b));
        }
    }

    let unit: Vec<Vec3> = welded
        .face_normals
        .iter()
        .map(|n| {
            let l = length(*n);
            [n[0] / l, n[1] / l, n[2] / l]
        })
        .collect();

    let mut sets = DisjointSet::new(welded.triangles.len() * 3);
    for (key, faces) in &mut incidences {
        if hard.contains(key) {
            continue;
        }
        let [from, to] = [key.0, key.1].map(|end| welded.positions[end as usize]);
        for [(fa, aa, ab), (fb, ba, bb)] in neighbours_round(sub(to, from), &unit, faces) {
            if dot(unit[fa], unit[fb]) < MIN_SMOOTHING_COSINE {
                continue;
            }
            let corners_a = welded.triangles[fa].0;
            let corners_b = welded.triangles[fb].0;
            for (ca, va) in [(aa, corners_a[aa]), (ab, corners_a[ab])] {
                let cb = if corners_b[ba] == va { ba } else { bb };
                sets.union(fa * 3 + ca, fb * 3 + cb);
            }
        }
    }

    let mut accumulated: HashMap<usize, Vec3> = HashMap::new();
    for (face, normal) in welded.face_normals.iter().enumerate() {
        for corner in 0..3 {
            let root = sets.find(face * 3 + corner);
            let sum = accumulated.entry(root).or_insert([0.0; 3]);
            sum[0] += normal[0];
            sum[1] += normal[1];
            sum[2] += normal[2];
        }
    }

    let mut mesh = Mesh::default();
    let mut vertex_of: HashMap<(u32, usize), u32> = HashMap::new();
    let mut groups: BTreeMap<u32, (Vec<u32>, Vec<u32>)> = BTreeMap::new();
    for (face, (corners, color)) in welded.triangles.iter().enumerate() {
        let (group, order) = groups.entry(*color).or_default();
        order.push(welded.sources[face]);
        for (corner, &position_index) in corners.iter().enumerate() {
            let root = sets.find(face * 3 + corner);
            let index = *vertex_of.entry((position_index, root)).or_insert_with(|| {
                let p = welded.positions[position_index as usize];
                let n = accumulated[&root];
                let l = length(n);
                mesh.positions
                    .extend([p[0] as f32, p[1] as f32, p[2] as f32]);
                mesh.normals
                    .extend([(n[0] / l) as f32, (n[1] / l) as f32, (n[2] / l) as f32]);
                (mesh.positions.len() / 3 - 1) as u32
            });
            group.push(index);
        }
    }
    for (color, (indices, order)) in groups {
        mesh.groups.push(ColorGroup { color, indices });
        mesh.file_order.extend(order);
    }
    mesh
}

#[cfg(test)]
mod tests {
    use super::{dot, neighbours_round, DisjointSet, MIN_SMOOTHING_COSINE};
    use brick_math::affine::Vec3;
    use brick_math::trig::{cos, sin};

    const TURNS_DEGREES: [f64; 9] = [0.0, 0.0, 200.0, 45.0, 350.0, 90.0, 200.0, 290.0, 130.0];

    fn normals() -> Vec<Vec3> {
        TURNS_DEGREES
            .map(f64::to_radians)
            .map(|turn| [cos(turn), sin(turn), 0.0])
            .to_vec()
    }

    fn smoothed(faces: usize, unit: &[Vec3], pairs: &[[usize; 2]]) -> Vec<Vec<usize>> {
        let mut sets = DisjointSet::new(faces);
        for &[a, b] in pairs {
            if dot(unit[a], unit[b]) >= MIN_SMOOTHING_COSINE {
                sets.union(a, b);
            }
        }
        let mut groups: Vec<Vec<usize>> = Vec::new();
        for face in 0..faces {
            let root = sets.find(face);
            match groups.iter_mut().find(|group| sets.find(group[0]) == root) {
                Some(group) => group.push(face),
                None => groups.push(vec![face]),
            }
        }
        groups
    }

    #[test]
    fn faces_round_an_edge_smooth_as_every_pair_would_from_one_comparison_each() {
        let unit = normals();
        for count in 2..=unit.len() {
            let mut faces: Vec<_> = (0..count).map(|face| (face, 0, 1)).collect();
            let neighbours = neighbours_round([0.0, 0.0, 8.0], &unit, &mut faces)
                .map(|pair| pair.map(|(face, _, _)| face))
                .collect::<Vec<_>>();
            let every_pair: Vec<[usize; 2]> = (0..count)
                .flat_map(|a| (a + 1..count).map(move |b| [a, b]))
                .collect();
            assert!(neighbours.len() <= count);
            assert_eq!(
                smoothed(count, &unit, &neighbours),
                smoothed(count, &unit, &every_pair),
                "{count} faces"
            );
        }
    }
}
