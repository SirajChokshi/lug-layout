use std::cmp::Ordering;
use std::collections::HashMap;

use crate::rail_scan::{
    crosses_scan, level_scans_from_top, merged_intervals, scan_line_along, top_rail_pair, Interval,
    ScanLine,
};
use brick_ldraw::exact_tree::{
    apply, compose, exact_identity, flat_polygons_of, plan_point, rational_to_f64, ExactMatrix,
    ExactPoint, FlatPolygon, PlacementTree, PlanPoint, TreeError, TreeLibrary,
};
use brick_ldraw::library::Library;
use brick_math::exact::{Exact, ExactRational};
use brick_math::trig::atan2;
use brick_math::units;

const STUD_LDU: i64 = units::STUD_LDU as i64;
const PAIR_HEADS: usize = 2;
const TRANSLATION: usize = 9;
const X_ROW: usize = 0;
const Z_ROW: usize = 2;
const CELL_ROW: i64 = 1 << 20;
const PROVENANCE: &str = "end face in";
const UNROUNDED_TOLERANCE_LDU: f64 = 1e-6;
const SIDES: [i64; 2] = [1, -1];

#[derive(Clone, Debug)]
pub struct FaceEnd {
    pub provenance: String,
    pub x: f64,
    pub z: f64,
    pub outward: f64,
    pub tolerance_ldu: f64,
    pub face: [PlanPoint; 2],
    pub outward_normal: PlanPoint,
    pub holder: usize,
    pub polygons: Vec<usize>,
}

#[derive(Clone, Debug)]
struct FaceVertex {
    polygon: usize,
    vertex: usize,
    point: PlanPoint,
    across: ExactRational,
}

#[derive(Clone, Debug)]
struct PolygonInPlane {
    polygon: usize,
    least: FaceVertex,
    greatest: FaceVertex,
    lowest: Exact,
    highest: Exact,
}

#[derive(Clone, Debug)]
struct Plane {
    direction: String,
    normal: PlanPoint,
    offset: ExactRational,
    polygons: Vec<PolygonInPlane>,
}

#[derive(Clone, Debug)]
struct Face {
    plane: usize,
    polygons: Vec<PolygonInPlane>,
    least: FaceVertex,
    greatest: FaceVertex,
    lowest: Exact,
    highest: Exact,
}

struct Candidate {
    face: Face,
    side: i64,
    along: ExactRational,
}

struct RailPair {
    top_y: Exact,
    line: ScanLine,
    heads: [Interval; 2],
}

#[derive(Clone)]
struct Chain {
    matrix: ExactMatrix,
    bounds: [f64; 12],
}

struct LocalVertex {
    point: ExactPoint,
    bounds: [f64; 3],
}

#[derive(Clone, Copy)]
struct Box2 {
    min_x: f64,
    max_x: f64,
    min_z: f64,
    max_z: f64,
}

#[derive(PartialEq, Eq)]
enum Verdict {
    End,
    AcrossPairs,
    None,
}

fn rational(value: i64) -> ExactRational {
    ExactRational::integer(value)
}

fn absolute(value: &ExactRational) -> ExactRational {
    if value.sign() == Ordering::Less {
        value.neg()
    } else {
        value.clone()
    }
}

fn float(value: &ExactRational) -> f64 {
    rational_to_f64(value)
}

fn plan_cross(a: &ExactPoint, b: &ExactPoint, c: &ExactPoint) -> Exact {
    b[0].sub(&a[0])
        .mul(&c[2].sub(&a[2]))
        .sub(&b[2].sub(&a[2]).mul(&c[0].sub(&a[0])))
}

fn same_plan_point(a: &ExactPoint, b: &ExactPoint) -> bool {
    a[0].compare(&b[0]) == Ordering::Equal && a[2].compare(&b[2]) == Ordering::Equal
}

fn vertical_line(vertices: &[ExactPoint]) -> Option<(&ExactPoint, &ExactPoint)> {
    let first = vertices.first()?;
    let second = vertices
        .iter()
        .skip(1)
        .find(|vertex| !same_plan_point(first, vertex))?;
    let in_line = vertices
        .iter()
        .all(|vertex| plan_cross(first, second, vertex).is_zero());
    let level = vertices
        .iter()
        .all(|vertex| vertex[1].compare(&first[1]) == Ordering::Equal);
    (in_line && !level).then_some((first, second))
}

fn across(normal: &PlanPoint, point: &PlanPoint) -> ExactRational {
    normal.x.mul(&point.z).sub(&normal.z.mul(&point.x))
}

fn rational_key(value: &ExactRational) -> String {
    format!("{}/{}", value.numerator(), value.denominator())
}

fn lesser_vertex(a: FaceVertex, b: &FaceVertex) -> FaceVertex {
    if b.across.compare(&a.across) == Ordering::Less {
        b.clone()
    } else {
        a
    }
}

fn greater_vertex(a: FaceVertex, b: &FaceVertex) -> FaceVertex {
    if b.across.compare(&a.across) == Ordering::Greater {
        b.clone()
    } else {
        a
    }
}

fn lower(a: Exact, b: &Exact) -> Exact {
    if b.compare(&a) == Ordering::Greater {
        b.clone()
    } else {
        a
    }
}

fn higher(a: Exact, b: &Exact) -> Exact {
    if b.compare(&a) == Ordering::Less {
        b.clone()
    } else {
        a
    }
}

fn vertical_planes(tree: &PlacementTree) -> Vec<Plane> {
    let mut planes: Vec<Plane> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    for (index, polygon) in tree.polygons.iter().enumerate() {
        let Some((from, to)) = vertical_line(&polygon.vertices) else {
            continue;
        };
        let (from, to) = (plan_point(from), plan_point(to));
        let a = from.z.sub(&to.z);
        let b = to.x.sub(&from.x);
        let scale = if absolute(&a).compare(&absolute(&b)) != Ordering::Less {
            a.clone()
        } else {
            b.clone()
        };
        let normal = PlanPoint {
            x: a.div(&scale).expect("a vertical line has a nonzero scale"),
            z: b.div(&scale).expect("a vertical line has a nonzero scale"),
        };
        let offset = normal.x.mul(&from.x).add(&normal.z.mul(&from.z));
        let vertices: Vec<FaceVertex> = polygon
            .vertices
            .iter()
            .enumerate()
            .map(|(at, vertex)| {
                let point = plan_point(vertex);
                FaceVertex {
                    polygon: index,
                    vertex: at,
                    across: across(&normal, &point),
                    point,
                }
            })
            .collect();
        let Some((first, rest)) = vertices.split_first() else {
            continue;
        };
        let ys = polygon.vertices.iter().map(|vertex| &vertex[1]);
        let in_plane = PolygonInPlane {
            polygon: index,
            least: rest.iter().fold(first.clone(), lesser_vertex),
            greatest: rest.iter().fold(first.clone(), greater_vertex),
            lowest: ys
                .clone()
                .skip(1)
                .fold(polygon.vertices[0][1].clone(), lower),
            highest: ys.skip(1).fold(polygon.vertices[0][1].clone(), higher),
        };
        let direction = format!("{} {}", rational_key(&normal.x), rational_key(&normal.z));
        let key = format!("{direction} {}", rational_key(&offset));
        match by_key.get(&key) {
            Some(&at) => planes[at].polygons.push(in_plane),
            None => {
                by_key.insert(key, planes.len());
                planes.push(Plane {
                    direction,
                    normal,
                    offset,
                    polygons: vec![in_plane],
                });
            }
        }
    }
    planes
}

fn face_of(plane: usize, polygons: Vec<PolygonInPlane>) -> Option<Face> {
    let (first, rest) = polygons.split_first()?;
    let least = rest
        .iter()
        .map(|polygon| &polygon.least)
        .fold(first.least.clone(), lesser_vertex);
    let greatest = rest
        .iter()
        .map(|polygon| &polygon.greatest)
        .fold(first.greatest.clone(), greater_vertex);
    let lowest = rest
        .iter()
        .map(|polygon| &polygon.lowest)
        .fold(first.lowest.clone(), lower);
    let highest = rest
        .iter()
        .map(|polygon| &polygon.highest)
        .fold(first.highest.clone(), higher);
    Some(Face {
        plane,
        polygons,
        least,
        greatest,
        lowest,
        highest,
    })
}

fn box_of(points: &[PlanPoint]) -> Box2 {
    let xs: Vec<f64> = points.iter().map(|point| float(&point.x)).collect();
    let zs: Vec<f64> = points.iter().map(|point| float(&point.z)).collect();
    Box2 {
        min_x: xs.iter().copied().fold(f64::INFINITY, f64::min),
        max_x: xs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        min_z: zs.iter().copied().fold(f64::INFINITY, f64::min),
        max_z: zs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    }
}

fn boxes_meet(a: &Box2, b: &Box2) -> bool {
    a.min_x <= b.max_x && b.min_x <= a.max_x && a.min_z <= b.max_z && b.min_z <= a.max_z
}

fn cell_of(value: f64) -> i64 {
    let cell = (value / 20.0).floor();
    if cell.is_finite() {
        cell as i64
    } else {
        0
    }
}

fn cells(area: &Box2) -> Vec<i64> {
    let mut keys = Vec::new();
    for x in cell_of(area.min_x)..=cell_of(area.max_x) {
        for z in cell_of(area.min_z)..=cell_of(area.max_z) {
            keys.push(x * CELL_ROW + z);
        }
    }
    keys
}

struct FlatIndex {
    polygons: Vec<FlatPolygon>,
    boxes: Vec<Box2>,
    cells: HashMap<i64, Vec<usize>>,
}

impl FlatIndex {
    fn new(polygons: Vec<FlatPolygon>) -> FlatIndex {
        let boxes: Vec<Box2> = polygons
            .iter()
            .map(|polygon| box_of(&polygon.outline))
            .collect();
        let mut cells: HashMap<i64, Vec<usize>> = HashMap::new();
        for (index, area) in boxes.iter().enumerate() {
            for key in self::cells(area) {
                cells.entry(key).or_default().push(index);
            }
        }
        FlatIndex {
            polygons,
            boxes,
            cells,
        }
    }

    fn near(&self, line: &ScanLine) -> Vec<&FlatPolygon> {
        let ends: Vec<PlanPoint> = [&line.face_span.from, &line.face_span.to]
            .iter()
            .map(|offset| PlanPoint {
                x: line.centre.x.add(&line.normal.x.mul(offset)),
                z: line.centre.z.add(&line.normal.z.mul(offset)),
            })
            .collect();
        let segment = box_of(&ends);
        let mut found: Vec<usize> = Vec::new();
        for key in cells(&segment) {
            for &index in self.cells.get(&key).map(Vec::as_slice).unwrap_or(&[]) {
                if boxes_meet(&self.boxes[index], &segment) {
                    found.push(index);
                }
            }
        }
        found.sort_unstable();
        found.dedup();
        found
            .into_iter()
            .map(|index| &self.polygons[index])
            .collect()
    }
}

struct RailScan {
    pair: Option<RailPair>,
    top_heads: usize,
}

fn rail_scan(index: &FlatIndex, line: ScanLine) -> RailScan {
    let levels = level_scans_from_top(&index.near(&line), &line);
    let top_heads = levels
        .first()
        .map_or(0, |level| merged_intervals(&level.intervals).len());
    let pair = top_rail_pair(&levels).map(|pair| RailPair {
        top_y: pair.top_y,
        heads: pair.heads,
        line,
    });
    RailScan { pair, top_heads }
}

fn nothing_rises_across(index: &FlatIndex, line: &ScanLine, lowest: &Exact) -> bool {
    !index
        .near(line)
        .iter()
        .any(|polygon| polygon.y.compare(lowest) == Ordering::Less && crosses_scan(polygon, line))
}

fn overlaps(a: &Interval, b: &Interval) -> bool {
    a.from.compare(&b.to) == Ordering::Less && b.from.compare(&a.to) == Ordering::Less
}

fn midpoint(a: &PlanPoint, b: &PlanPoint) -> PlanPoint {
    let two = rational(2);
    PlanPoint {
        x: a.x.add(&b.x).div(&two).expect("two is not zero"),
        z: a.z.add(&b.z).div(&two).expect("two is not zero"),
    }
}

fn scaled(point: &PlanPoint, factor: &ExactRational) -> PlanPoint {
    PlanPoint {
        x: point.x.mul(factor),
        z: point.z.mul(factor),
    }
}

fn shifted(point: &PlanPoint, by: &PlanPoint) -> PlanPoint {
    PlanPoint {
        x: point.x.add(&by.x),
        z: point.z.add(&by.z),
    }
}

fn scan_from(face: &Face, origin: &PlanPoint, direction: &PlanPoint) -> ScanLine {
    scan_line_along(
        origin,
        direction,
        &[face.least.point.clone(), face.greatest.point.clone()],
    )
}

fn covers_midline(face: &Face, normal: &PlanPoint, rails: &RailPair) -> bool {
    let [near, far] = &rails.heads;
    let offset = near
        .from
        .add(&near.to)
        .add(&far.from.add(&far.to))
        .div(&rational(4))
        .expect("four is not zero");
    let at = across(
        normal,
        &PlanPoint {
            x: rails.line.centre.x.add(&rails.line.normal.x.mul(&offset)),
            z: rails.line.centre.z.add(&rails.line.normal.z.mul(&offset)),
        },
    );
    face.polygons.iter().any(|polygon| {
        polygon.least.across.compare(&at) == Ordering::Less
            && at.compare(&polygon.greatest.across) == Ordering::Less
    })
}

fn strictly_inside(rails: &RailPair) -> bool {
    let [near, far] = &rails.heads;
    near.from.compare(&rails.line.face_span.from) == Ordering::Greater
        && far.to.compare(&rails.line.face_span.to) == Ordering::Less
}

fn outward_of(normal: &PlanPoint, side: i64) -> PlanPoint {
    scaled(normal, &rational(side))
}

fn verdict_of(index: &FlatIndex, planes: &[Plane], face: &Face, side: i64) -> Verdict {
    let normal = &planes[face.plane].normal;
    let outward = outward_of(normal, side);
    let inward = scaled(&outward, &rational(-1));
    let centre = midpoint(&face.least.point, &face.greatest.point);
    if !nothing_rises_across(index, &scan_from(face, &centre, &outward), &face.lowest) {
        return Verdict::None;
    }
    let RailScan { pair, top_heads } = rail_scan(index, scan_from(face, &centre, &inward));
    let Some(rails) = pair else {
        return if top_heads > PAIR_HEADS {
            Verdict::AcrossPairs
        } else {
            Verdict::None
        };
    };
    if rails.top_y.compare(&face.highest) == Ordering::Greater {
        return Verdict::None;
    }
    if !strictly_inside(&rails) || !covers_midline(face, normal, &rails) {
        return Verdict::None;
    }
    let deeper_start = shifted(&centre, &scaled(&inward, &rational(STUD_LDU)));
    let Some(deeper) = rail_scan(index, scan_from(face, &deeper_start, &inward)).pair else {
        return Verdict::None;
    };
    if deeper.top_y.compare(&rails.top_y) != Ordering::Equal {
        return Verdict::None;
    }
    let continues = rails
        .heads
        .iter()
        .zip(&deeper.heads)
        .all(|(head, continued)| overlaps(head, continued));
    if continues {
        Verdict::End
    } else {
        Verdict::None
    }
}

fn parent(tree: &PlacementTree, node: usize) -> usize {
    tree.nodes[node].parent.unwrap_or(node)
}

fn common_ancestor(tree: &PlacementTree, first: usize, second: usize) -> usize {
    let (mut a, mut b) = (first, second);
    while tree.nodes[a].depth > tree.nodes[b].depth {
        a = parent(tree, a);
    }
    while tree.nodes[b].depth > tree.nodes[a].depth {
        b = parent(tree, b);
    }
    while a != b {
        a = parent(tree, a);
        b = parent(tree, b);
    }
    a
}

fn holder_of(tree: &PlacementTree, face: &Face) -> usize {
    face.polygons
        .iter()
        .map(|polygon| tree.polygons[polygon.polygon].node)
        .reduce(|a, b| common_ancestor(tree, a, b))
        .unwrap_or(0)
}

fn child_toward(tree: &PlacementTree, ancestor: usize, node: usize) -> usize {
    let mut at = node;
    while at != ancestor && parent(tree, at) != ancestor {
        at = parent(tree, at);
    }
    at
}

fn split_at_holder(tree: &PlacementTree, face: &Face) -> Vec<Face> {
    let holder = holder_of(tree, face);
    let mut order: Vec<usize> = Vec::new();
    let mut groups: HashMap<usize, Vec<PolygonInPlane>> = HashMap::new();
    for polygon in &face.polygons {
        let child = child_toward(tree, holder, tree.polygons[polygon.polygon].node);
        if !groups.contains_key(&child) {
            order.push(child);
        }
        groups.entry(child).or_default().push(polygon.clone());
    }
    if order.len() < 2 {
        return Vec::new();
    }
    order
        .into_iter()
        .filter_map(|child| face_of(face.plane, groups.remove(&child).unwrap_or_default()))
        .collect()
}

fn end_faces_within(
    tree: &PlacementTree,
    index: &FlatIndex,
    planes: &[Plane],
    face: Face,
    side: i64,
) -> Vec<Face> {
    match verdict_of(index, planes, &face, side) {
        Verdict::End => vec![face],
        Verdict::None => Vec::new(),
        Verdict::AcrossPairs => split_at_holder(tree, &face)
            .into_iter()
            .flat_map(|part| end_faces_within(tree, index, planes, part, side))
            .collect(),
    }
}

fn span_of(face: &Face) -> Interval {
    Interval {
        from: face.least.across.clone(),
        to: face.greatest.across.clone(),
    }
}

fn outermost_per_side(planes: &[Plane], candidates: Vec<Candidate>) -> Vec<Candidate> {
    let mut order: Vec<String> = Vec::new();
    let mut sides: HashMap<String, Vec<Candidate>> = HashMap::new();
    for candidate in candidates {
        let key = format!(
            "{} {}",
            planes[candidate.face.plane].direction, candidate.side
        );
        if !sides.contains_key(&key) {
            order.push(key.clone());
        }
        sides.entry(key).or_default().push(candidate);
    }
    let mut kept_all = Vec::new();
    for key in order {
        let mut side = sides.remove(&key).unwrap_or_default();
        side.sort_by(|a, b| b.along.compare(&a.along));
        let mut kept: Vec<Candidate> = Vec::new();
        for candidate in side {
            let span = span_of(&candidate.face);
            if !kept
                .iter()
                .any(|outer| overlaps(&span, &span_of(&outer.face)))
            {
                kept.push(candidate);
            }
        }
        kept_all.extend(kept);
    }
    kept_all
}

fn path_below(tree: &PlacementTree, ancestor: usize, node: usize) -> Vec<usize> {
    let mut path = Vec::new();
    let mut at = node;
    while at != ancestor {
        path.push(at);
        at = parent(tree, at);
    }
    path.reverse();
    path
}

fn magnitude(value: &Exact) -> f64 {
    float(&ExactRational::from_exact(value)).abs()
}

fn product_bound(
    matrix: &ExactMatrix,
    matrix_bounds: &[f64; 12],
    row: usize,
    vector: &dyn Fn(usize) -> Exact,
    vector_bound: &dyn Fn(usize) -> f64,
) -> f64 {
    (0..3).fold(0.0, |sum, k| {
        let at = row * 3 + k;
        sum + magnitude(&matrix[at]) * vector_bound(k)
            + matrix_bounds[at] * (magnitude(&vector(k)) + vector_bound(k))
    })
}

fn compose_bounds(outer: &Chain, inner: &ExactMatrix, inner_bounds: &[f64; 12]) -> [f64; 12] {
    std::array::from_fn(|k| {
        if k < TRANSLATION {
            let (row, column) = (k / 3, k % 3);
            product_bound(
                &outer.matrix,
                &outer.bounds,
                row,
                &|j| inner[j * 3 + column].clone(),
                &|j| inner_bounds[j * 3 + column],
            )
        } else {
            let row = k - TRANSLATION;
            outer.bounds[TRANSLATION + row]
                + product_bound(
                    &outer.matrix,
                    &outer.bounds,
                    row,
                    &|j| inner[TRANSLATION + j].clone(),
                    &|j| inner_bounds[TRANSLATION + j],
                )
        }
    })
}

fn chain_to(tree: &PlacementTree, path: &[usize]) -> Chain {
    path.iter().fold(
        Chain {
            matrix: exact_identity(),
            bounds: [0.0; 12],
        },
        |chain, &at| {
            let node = &tree.nodes[at];
            Chain {
                bounds: compose_bounds(&chain, &node.local, &node.local_units),
                matrix: compose(&chain.matrix, &node.local),
            }
        },
    )
}

fn local_vertex(tree: &PlacementTree, holder: usize, vertex: &FaceVertex) -> LocalVertex {
    let polygon = &tree.polygons[vertex.polygon];
    let point = &polygon.local[vertex.vertex];
    let units = polygon.local_units[vertex.vertex];
    let chain = chain_to(tree, &path_below(tree, holder, polygon.node));
    LocalVertex {
        point: apply(&chain.matrix, point),
        bounds: std::array::from_fn(|row| {
            chain.bounds[TRANSLATION + row]
                + product_bound(
                    &chain.matrix,
                    &chain.bounds,
                    row,
                    &|k| point[k].clone(),
                    &|k| units[k],
                )
        }),
    }
}

fn placed_row(matrix: &[f64; 12], row: usize, direction: &[ExactRational; 3]) -> f64 {
    let largest = direction
        .iter()
        .map(absolute)
        .reduce(|a, b| {
            if b.compare(&a) == Ordering::Greater {
                b
            } else {
                a
            }
        })
        .unwrap_or_else(|| rational(1));
    let terms: Vec<f64> = (0..3)
        .filter(|&k| direction[k].sign() != Ordering::Equal)
        .map(|k| {
            matrix[row * 3 + k]
                * float(
                    &direction[k]
                        .div(&largest)
                        .expect("a nonzero direction has a nonzero largest component"),
                )
        })
        .collect();
    match terms.split_first() {
        Some((first, rest)) => rest.iter().fold(*first, |sum, term| sum + term),
        None => 0.0,
    }
}

fn tolerance_of(tree: &PlacementTree, holder: usize, face: &Face) -> f64 {
    let least = local_vertex(tree, holder, &face.least);
    let greatest = local_vertex(tree, holder, &face.greatest);
    let local: [f64; 3] = std::array::from_fn(|k| {
        float(
            &ExactRational::from_exact(&least.point[k])
                .add(&ExactRational::from_exact(&greatest.point[k]))
                .div(&rational(2))
                .expect("two is not zero"),
        )
    });
    let local_bounds: [f64; 3] =
        std::array::from_fn(|k| (least.bounds[k] + greatest.bounds[k]) / 2.0);
    let world = chain_to(tree, &path_below(tree, 0, holder));
    let along = |row: usize| {
        world.bounds[TRANSLATION + row]
            + (0..3).fold(0.0, |sum, k| {
                let at = row * 3 + k;
                sum + magnitude(&world.matrix[at]) * local_bounds[k]
                    + world.bounds[at] * (local[k].abs() + local_bounds[k])
            })
    };
    along(X_ROW).max(along(Z_ROW)).max(UNROUNDED_TOLERANCE_LDU)
}

fn end_of(tree: &PlacementTree, planes: &[Plane], candidate: &Candidate) -> FaceEnd {
    let face = &candidate.face;
    let holder = holder_of(tree, face);
    let node = &tree.nodes[holder];
    let outward = outward_of(&planes[face.plane].normal, candidate.side);
    let entry = |at: usize| ExactRational::from_exact(&node.world[at]);
    let local_normal: [ExactRational; 3] = std::array::from_fn(|k| {
        entry(X_ROW * 3 + k)
            .mul(&outward.x)
            .add(&entry(Z_ROW * 3 + k).mul(&outward.z))
    });
    let centre = midpoint(&face.least.point, &face.greatest.point);
    FaceEnd {
        provenance: format!("{PROVENANCE} {}", node.file),
        x: float(&centre.x),
        z: float(&centre.z),
        outward: atan2(
            placed_row(&node.float_world, Z_ROW, &local_normal),
            placed_row(&node.float_world, X_ROW, &local_normal),
        ),
        tolerance_ldu: tolerance_of(tree, holder, face),
        face: [face.least.point.clone(), face.greatest.point.clone()],
        outward_normal: outward,
        holder,
        polygons: face
            .polygons
            .iter()
            .map(|polygon| polygon.polygon)
            .collect(),
    }
}

pub fn end_faces_of(tree: &PlacementTree) -> Vec<FaceEnd> {
    let index = FlatIndex::new(flat_polygons_of(tree));
    let planes = vertical_planes(tree);
    let mut candidates = Vec::new();
    for (at, plane) in planes.iter().enumerate() {
        let Some(whole) = face_of(at, plane.polygons.clone()) else {
            continue;
        };
        for side in SIDES {
            for face in end_faces_within(tree, &index, &planes, whole.clone(), side) {
                let along = if side == 1 {
                    plane.offset.clone()
                } else {
                    plane.offset.neg()
                };
                candidates.push(Candidate { face, side, along });
            }
        }
    }
    let mut ends: Vec<FaceEnd> = outermost_per_side(&planes, candidates)
        .iter()
        .map(|candidate| end_of(tree, &planes, candidate))
        .collect();
    ends.sort_by(|p, q| {
        let dx = p.x - q.x;
        if dx != 0.0 {
            dx.partial_cmp(&0.0).unwrap_or(Ordering::Equal)
        } else {
            (p.z - q.z).partial_cmp(&0.0).unwrap_or(Ordering::Equal)
        }
    });
    ends
}

pub fn find_end_faces<L: Library>(
    library: &mut TreeLibrary<'_, L>,
    part: &str,
) -> Result<Vec<FaceEnd>, TreeError> {
    Ok(end_faces_of(&library.placement_tree(part, true)?))
}
