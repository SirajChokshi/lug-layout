use std::cmp::Ordering;
use std::collections::HashMap;

use crate::end_rails::{midpoint_of, residual_limit, EndFaceLine};
use crate::rail_scan::{
    crosses_scan, greater, lesser, level_scans_from_top, merged_intervals, running_rails,
    scan_intervals, scan_line_along, top_rail_pair, Interval, LevelScan, ScanLine,
};
use brick_ldraw::exact_tree::{
    apply, compose, exact_identity, plan_point, rational_to_f64, top_polygons_of, ExactMatrix,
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
const REACH_PER_EXTENT: f64 = 3.0;

#[derive(Clone, Debug)]
pub struct FaceEnd {
    pub provenance: String,
    pub x: f64,
    pub z: f64,
    pub outward: f64,
    pub tolerance_ldu: f64,
    pub face: [PlanPoint; 2],
    pub span: [PlanPoint; 2],
    pub rail_ends: Vec<[PlanPoint; 2]>,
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
    floor_y: Exact,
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

    fn reach(&self) -> ExactRational {
        let farthest = self
            .boxes
            .iter()
            .flat_map(|area| [area.min_x, area.max_x, area.min_z, area.max_z])
            .map(f64::abs)
            .fold(0.0, f64::max);
        let whole = (farthest * REACH_PER_EXTENT).ceil();
        rational(if whole.is_finite() { whole as i64 } else { 0 } + STUD_LDU)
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
        brick_math::sort(&mut found);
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
    levels: Vec<LevelScan>,
}

fn rail_scan(index: &FlatIndex, line: ScanLine) -> RailScan {
    let levels = level_scans_from_top(&index.near(&line), &line);
    let top_heads = levels
        .first()
        .map_or(0, |level| merged_intervals(&level.intervals).len());
    let floor = (1..=levels.len())
        .find(|&length| {
            merged_intervals(
                &levels[..length]
                    .iter()
                    .flat_map(|level| level.intervals.iter().cloned())
                    .collect::<Vec<_>>(),
            )
            .len()
                == PAIR_HEADS
        })
        .map(|length| levels[length - 1].y.clone());
    let pair = top_rail_pair(&levels)
        .zip(floor)
        .map(|(pair, floor_y)| RailPair {
            top_y: pair.top_y,
            floor_y,
            heads: pair.heads,
            line,
        });
    RailScan {
        pair,
        top_heads,
        levels,
    }
}

fn point_at(line: &ScanLine, offset: &ExactRational) -> PlanPoint {
    shifted(&line.centre, &scaled(&line.normal, offset))
}

fn across_range(normal: &PlanPoint, line: &ScanLine, head: &Interval) -> Interval {
    let from = across(normal, &point_at(line, &head.from));
    let to = across(normal, &point_at(line, &head.to));
    Interval {
        from: lesser(&from, &to),
        to: greater(&from, &to),
    }
}

fn level_below_head(levels: &[LevelScan], rails: &RailPair, head: &Interval) -> Option<Exact> {
    levels
        .iter()
        .filter(|level| level.y.compare(&rails.top_y) == Ordering::Greater)
        .find(|level| level.intervals.iter().any(|part| overlaps(part, head)))
        .map(|level| level.y.clone())
}

fn holds_rail_ends(
    face: &Face,
    normal: &PlanPoint,
    rails: &RailPair,
    levels: &[LevelScan],
) -> bool {
    rails.heads.iter().all(|head| {
        let span = across_range(normal, &rails.line, head);
        let below = level_below_head(levels, rails, head);
        face.polygons.iter().any(|polygon| {
            polygon.least.across.compare(&span.from) != Ordering::Greater
                && span.to.compare(&polygon.greatest.across) != Ordering::Greater
                && below
                    .as_ref()
                    .is_none_or(|below| polygon.highest.compare(below) == Ordering::Less)
        })
    })
}

fn rails_reach_face(index: &FlatIndex, face: &Face, outward: &PlanPoint, rails: &RailPair) -> bool {
    let centre = midpoint(&face.least.point, &face.greatest.point);
    let inward = scaled(outward, &rational(-1));
    let start = shifted(&centre, &scaled(outward, &rational(STUD_LDU)));
    let line = scan_from(face, &start, &inward);
    let levels = level_scans_from_top(&index.near(&line), &line);
    rails.heads.iter().all(|head| {
        levels.iter().any(|level| {
            level.y.compare(&rails.floor_y) != Ordering::Greater
                && level.intervals.iter().any(|part| overlaps(part, head))
        })
    })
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
    let RailScan {
        pair,
        top_heads,
        levels,
    } = rail_scan(index, scan_from(face, &centre, &inward));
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
    if !strictly_inside(&rails) && top_heads > PAIR_HEADS {
        return Verdict::AcrossPairs;
    }
    if !strictly_inside(&rails)
        || !(covers_midline(face, normal, &rails) || holds_rail_ends(face, normal, &rails, &levels))
        || !rails_reach_face(index, face, &outward, &rails)
    {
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

#[derive(PartialEq, Eq)]
enum Part {
    Section,
    RailEnd,
    Other,
}

fn own_rails(index: &FlatIndex, planes: &[Plane], face: &Face, side: i64) -> RailScan {
    let inward = scaled(&outward_of(&planes[face.plane].normal, side), &rational(-1));
    let centre = midpoint(&face.least.point, &face.greatest.point);
    rail_scan(index, scan_from(face, &centre, &inward))
}

fn part_kind(index: &FlatIndex, planes: &[Plane], part: &Face, side: i64) -> Part {
    let scan = own_rails(index, planes, part, side);
    if verdict_of(index, planes, part, side) == Verdict::End {
        let normal = &planes[part.plane].normal;
        return if scan
            .pair
            .as_ref()
            .is_some_and(|rails| covers_midline(part, normal, rails))
        {
            Part::Section
        } else {
            Part::Other
        };
    }
    if scan.top_heads == 1 {
        Part::RailEnd
    } else {
        Part::Other
    }
}

fn end_section(
    tree: &PlacementTree,
    index: &FlatIndex,
    planes: &[Plane],
    face: Face,
    side: i64,
) -> Face {
    let parts = split_at_holder(tree, &face);
    let kinds: Vec<Part> = parts
        .iter()
        .map(|part| part_kind(index, planes, part, side))
        .collect();
    let sections = kinds.iter().filter(|kind| **kind == Part::Section).count();
    let rail_ends = kinds.iter().filter(|kind| **kind == Part::RailEnd).count();
    if sections != 1 || sections + rail_ends != parts.len() {
        return face;
    }
    parts
        .into_iter()
        .zip(kinds)
        .find(|(_, kind)| *kind == Part::Section)
        .map_or(face, |(part, _)| part)
}

fn end_faces_within(
    tree: &PlacementTree,
    index: &FlatIndex,
    planes: &[Plane],
    face: Face,
    side: i64,
) -> Vec<Face> {
    match verdict_of(index, planes, &face, side) {
        Verdict::End => vec![end_section(tree, index, planes, face, side)],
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
        brick_math::sort_by(&mut side, |a, b| b.along.compare(&a.along));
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

fn rail_body(levels: &[LevelScan], head: &Interval) -> Option<Interval> {
    let all: Vec<Interval> = levels
        .iter()
        .flat_map(|level| level.intervals.iter().cloned())
        .collect();
    merged_intervals(&all).into_iter().find(|body| {
        body.from.compare(&head.to) != Ordering::Greater
            && head.from.compare(&body.to) != Ordering::Greater
    })
}

struct Running {
    line: ScanLine,
    across_part: ScanLine,
    heads: [Interval; 2],
    levels: Vec<LevelScan>,
    span: [PlanPoint; 2],
}

fn running_of(
    tree: &PlacementTree,
    index: &FlatIndex,
    planes: &[Plane],
    candidate: &Candidate,
) -> Option<Running> {
    let face = &candidate.face;
    let extremes = [face.least.point.clone(), face.greatest.point.clone()];
    let RailScan { pair, levels, .. } = own_rails(index, planes, face, candidate.side);
    let own = pair?;
    let unwidened = |levels: Vec<LevelScan>| Running {
        line: own.line.clone(),
        across_part: own.line.clone(),
        heads: own.heads.clone(),
        levels,
        span: extremes.clone(),
    };
    let reach = index.reach();
    let across_part = [
        point_at(&own.line, &reach),
        point_at(&own.line, &reach.neg()),
    ];
    let inward = scaled(
        &outward_of(&planes[face.plane].normal, candidate.side),
        &rational(-1),
    );
    let centre = midpoint(&face.least.point, &face.greatest.point);
    let wide = scan_line_along(&centre, &inward, &across_part);
    let wide_levels = level_scans_from_top(&index.near(&wide), &wide);
    let Some(running) = running_rails(&wide_levels) else {
        return Some(unwidened(levels));
    };
    let [near, far] = &running.heads;
    let [own_near, own_far] = &own.heads;
    let beside = near.to.compare(&own_near.from) == Ordering::Less
        && far.from.compare(&own_far.to) == Ordering::Greater;
    let bodies = (rail_body(&wide_levels, near), rail_body(&wide_levels, far));
    let (true, Some(near_body), Some(far_body)) = (beside, bodies.0, bodies.1) else {
        return Some(unwidened(levels));
    };
    let low = lesser(&own.line.face_span.from, &near_body.from);
    let high = greater(&own.line.face_span.to, &far_body.to);
    let widened = Running {
        span: [point_at(&own.line, &low), point_at(&own.line, &high)],
        line: own.line.clone(),
        across_part: wide,
        heads: running.heads,
        levels: wide_levels,
    };
    if rail_ends_of(tree, index, &planes[face.plane], &widened).is_empty() {
        return Some(unwidened(levels));
    }
    Some(widened)
}

fn level_beneath(levels: &[LevelScan], head: &Interval) -> Option<Exact> {
    let mut touching = levels
        .iter()
        .filter(|level| level.intervals.iter().any(|part| overlaps(part, head)));
    touching.next()?;
    touching.next().map(|level| level.y.clone())
}

fn within_residual(plane: &Plane, point: &ExactPoint) -> bool {
    let at = plan_point(point);
    let off = absolute(
        &plane
            .normal
            .x
            .mul(&at.x)
            .add(&plane.normal.z.mul(&at.z))
            .sub(&plane.offset),
    );
    let scale = absolute(&plane.normal.x).add(&absolute(&plane.normal.z));
    off.compare(&residual_limit().mul(&scale)) != Ordering::Greater
}

struct LyingFace {
    least: PlanPoint,
    most: PlanPoint,
    extent: Interval,
    top: Exact,
}

fn lying_face(plane: &Plane, vertices: &[ExactPoint]) -> Option<LyingFace> {
    let points: Vec<PlanPoint> = vertices.iter().map(plan_point).collect();
    let by_across = |point: &&PlanPoint| across(&plane.normal, point);
    let least = points
        .iter()
        .min_by(|a, b| by_across(a).compare(&by_across(b)))?
        .clone();
    let most = points
        .iter()
        .max_by(|a, b| by_across(a).compare(&by_across(b)))?
        .clone();
    let (first, rest) = vertices.split_first()?;
    let top = rest
        .iter()
        .map(|vertex| &vertex[1])
        .fold(first[1].clone(), higher);
    Some(LyingFace {
        extent: Interval {
            from: across(&plane.normal, &least),
            to: across(&plane.normal, &most),
        },
        least,
        most,
        top,
    })
}

fn holds(tree: &PlacementTree, ancestor: usize, node: usize) -> bool {
    let mut at = node;
    loop {
        if at == ancestor {
            return true;
        }
        match tree.nodes[at].parent {
            Some(up) => at = up,
            None => return false,
        }
    }
}

fn head_nodes(index: &FlatIndex, running: &Running, head: &Interval) -> Vec<usize> {
    let Some(level) = running
        .levels
        .iter()
        .find(|level| level.intervals.iter().any(|part| overlaps(part, head)))
    else {
        return Vec::new();
    };
    index
        .near(&running.across_part)
        .into_iter()
        .filter(|polygon| polygon.y.compare(&level.y) == Ordering::Equal)
        .filter(|polygon| {
            scan_intervals(&polygon.outline, &running.across_part)
                .is_some_and(|part| overlaps(&part, head))
        })
        .map(|polygon| polygon.node)
        .collect()
}

fn rail_ends_of(
    tree: &PlacementTree,
    index: &FlatIndex,
    plane: &Plane,
    running: &Running,
) -> Vec<[PlanPoint; 2]> {
    let spans: Vec<Interval> = running
        .heads
        .iter()
        .map(|head| across_range(&plane.normal, &running.line, head))
        .collect();
    let lying: Vec<(usize, LyingFace)> = tree
        .polygons
        .iter()
        .filter(|polygon| vertical_line(&polygon.vertices).is_some())
        .filter(|polygon| {
            polygon
                .vertices
                .iter()
                .all(|vertex| within_residual(plane, vertex))
        })
        .filter_map(|polygon| Some((polygon.node, lying_face(plane, &polygon.vertices)?)))
        .filter(|(_, face)| {
            spans
                .iter()
                .filter(|span| overlaps(&face.extent, span))
                .count()
                == 1
        })
        .collect();
    let nodes: Vec<Vec<usize>> = running
        .heads
        .iter()
        .map(|head| head_nodes(index, running, head))
        .collect();
    running
        .heads
        .iter()
        .zip(&spans)
        .enumerate()
        .filter_map(|(at, (head, span))| {
            let beneath = level_beneath(&running.levels, head)?;
            let others: Vec<usize> = nodes
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != at)
                .flat_map(|(_, list)| list.iter().copied())
                .collect();
            lying
                .iter()
                .filter(|(node, face)| {
                    face.top.compare(&beneath) == Ordering::Less
                        && overlaps(&face.extent, span)
                        && nodes[at].iter().any(|&own| {
                            let shared = common_ancestor(tree, own, *node);
                            !others.iter().any(|&other| holds(tree, shared, other))
                        })
                })
                .min_by(|a, b| a.1.top.compare(&b.1.top))
                .map(|(_, face)| [face.least.clone(), face.most.clone()])
        })
        .collect()
}

fn end_of(
    index: &FlatIndex,
    tree: &PlacementTree,
    planes: &[Plane],
    candidate: &Candidate,
) -> FaceEnd {
    let face = &candidate.face;
    let running = running_of(tree, index, planes, candidate);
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
        span: running.as_ref().map_or_else(
            || [face.least.point.clone(), face.greatest.point.clone()],
            |running| running.span.clone(),
        ),
        rail_ends: running
            .as_ref()
            .map(|running| rail_ends_of(tree, index, &planes[face.plane], running))
            .unwrap_or_default(),
        outward_normal: outward,
        holder,
        polygons: face
            .polygons
            .iter()
            .map(|polygon| polygon.polygon)
            .collect(),
    }
}

impl FaceEnd {
    pub fn line(&self) -> EndFaceLine {
        EndFaceLine {
            centre: midpoint_of(&self.face),
            outward: self.outward,
            extremes: self.span.clone(),
            rail_ends: self.rail_ends.clone(),
        }
    }
}

pub fn end_faces_of(tree: &PlacementTree) -> Vec<FaceEnd> {
    let index = FlatIndex::new(top_polygons_of(tree));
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
        .map(|candidate| end_of(&index, tree, &planes, candidate))
        .collect();
    brick_math::sort_by(&mut ends, |p, q| {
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
