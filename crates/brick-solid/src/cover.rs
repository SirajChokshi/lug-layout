mod below;
mod instance_tree;
mod part_cells;
mod ray;
mod reservation;
mod round_facets;
mod stud_field;
mod triangle_tree;

use std::thread;

use rustc_hash::{FxHashMap, FxHashSet};

use self::below::{certifiable_faces, coordinates_bounded, BelowCertifier, BelowStud};
use self::instance_tree::InstanceTree;
use self::part_cells::{part_cells, PartCellGrid};
pub use self::part_cells::{
    PartCells, BOX_BOTTOM, BOX_TOP, BOX_X0, BOX_X1, BOX_Z0, BOX_Z1, PART_BOX_INTS,
};
use self::ray::{dot, sub, unit, Bounds, Ray, HIT_EPSILON};
use self::reservation::{axis_span, cell_span, plates_fit, CellColumns};
pub use self::reservation::{
    part_cover_fits, AxisSpan, CellsCause, CellsTooLarge, ModelTooLarge, MAX_COLUMN_PLATES,
};
use self::round_facets::RoundFacets;
pub use self::stud_field::{inscribed_radius, StudField};
use self::triangle_tree::{TriangleHit, TriangleTree};
use crate::mesh::{Mesh, WELD_EPSILON_LDU};
use crate::stud_fit::{ReceptorSeats, StudShape};
use brick_geom::clip::{clip_to_box, polygon_area};
use brick_ldraw::colors::is_translucent_file_colour;
use brick_ldraw::flatten::INHERIT_COLOR;
use brick_ldraw::round::PlacedRound;
use brick_math::affine::{Affine, Vec3};
use brick_math::identify::sixteenth;
use brick_math::trig::sincos;
use brick_math::units;

const STUD_LDU: f64 = units::STUD_LDU as f64;
const PLATE_LDU: f64 = units::PLATE_LDU as f64;
pub const EMPTY_COLUMN: i32 = -1;
const HALF_STUD_LDU: f64 = STUD_LDU / 2.0;
const UPRIGHT_COSINE: f64 = 1.0 - 1e-9;
const BROAD_CELL_LDU: f64 = 2.0 * STUD_LDU;
const AZIMUTH_RAYS: usize = 16;
const BELOW_AZIMUTH_RAYS: usize = 64;
const ENCLOSURE_ELEVATIONS_DEGREES: [f64; 3] = [0.0, 30.0, 60.0];
const BELOW_ELEVATION_STEP_DEGREES: f64 = 2.5;
const BELOW_ELEVATION_STEPS: usize = 36;
const BELOW_HEIGHT_STEPS: usize = 8;
const BELOW_START_OUTSIDE: f64 = 1.001;
const BELOW_REACH_LDU: f64 = 3.0 * STUD_LDU;
const RIM_PROBE_FRACTION: f64 = 0.9;
const TREE_WALK_TRIANGLES: usize = 64;
const CANDIDATES_PER_DEAL: usize = 32;
const CLIPPED_HEIGHT_ROUNDING_LDU: f64 = 1e-6;
const ENCLOSURE_BLOCKERS_KEPT: usize = 32;
const UP: Vec3 = [0.0, 1.0, 0.0];
const ZENITH_SLOT: usize = 0;
const AXIS_PROBE: usize = 0;
const DOWN: Vec3 = [0.0, -1.0, 0.0];

#[derive(Clone, Copy)]
enum Material {
    Opaque,
    Clear,
    Inherited,
}

impl Material {
    fn counts(self, inherited_opaque: bool) -> bool {
        match self {
            Material::Opaque => true,
            Material::Clear => false,
            Material::Inherited => inherited_opaque,
        }
    }
}

pub struct Opacity {
    transparent: FxHashSet<u32>,
}

impl Opacity {
    pub fn new(transparent: impl IntoIterator<Item = u32>) -> Self {
        Opacity {
            transparent: transparent.into_iter().collect(),
        }
    }

    fn opaque(&self, color: u32) -> bool {
        !self.transparent.contains(&color) && !is_translucent_file_colour(color)
    }

    fn material(&self, code: u32) -> Material {
        if code == INHERIT_COLOR {
            Material::Inherited
        } else if self.opaque(code) {
            Material::Opaque
        } else {
            Material::Clear
        }
    }
}

pub struct PartSolid {
    triangles: Vec<[Vec3; 3]>,
    tree_colors: Vec<u32>,
    tree_points: Vec<[Vec3; 3]>,
    certifiable: Vec<bool>,
    tree: TriangleTree,
    rounds: RoundFacets,
    min: Vec3,
    max: Vec3,
}

fn mesh_triangles(mesh: &Mesh) -> (Vec<[Vec3; 3]>, Vec<u32>) {
    let point = |index: u32| {
        let k = index as usize * 3;
        [
            f64::from(mesh.positions[k]),
            f64::from(mesh.positions[k + 1]),
            f64::from(mesh.positions[k + 2]),
        ]
    };
    let mut triangles = Vec::new();
    let mut colors = Vec::new();
    for group in &mesh.groups {
        for t in group.indices.as_chunks::<3>().0 {
            triangles.push([point(t[0]), point(t[1]), point(t[2])]);
            colors.push(group.color);
        }
    }
    (triangles, colors)
}

pub fn tree_order(mesh: &Mesh) -> Vec<usize> {
    TriangleTree::build(&mesh_triangles(mesh).0).1
}

fn is_permutation(order: &[usize], count: usize) -> bool {
    let mut seen = vec![false; count];
    order.len() == count
        && order
            .iter()
            .all(|&t| t < count && !std::mem::replace(&mut seen[t], true))
}

impl PartSolid {
    pub fn from_mesh(mesh: &Mesh) -> Self {
        let (triangles, colors) = mesh_triangles(mesh);
        let (tree, order) = TriangleTree::build(&triangles);
        PartSolid::assemble(mesh, triangles, &colors, tree, &order)
    }

    pub fn from_ordered(mesh: &Mesh, tree_order: &[usize], rounds: &[PlacedRound]) -> Option<Self> {
        let (triangles, colors) = mesh_triangles(mesh);
        if !is_permutation(tree_order, triangles.len()) {
            return None;
        }
        let tree = TriangleTree::from_order(&triangles, tree_order);
        Some(PartSolid::assemble(mesh, triangles, &colors, tree, tree_order).with_rounds(rounds))
    }

    pub fn with_rounds(self, rounds: &[PlacedRound]) -> Self {
        PartSolid {
            rounds: RoundFacets::new(rounds),
            ..self
        }
    }

    fn round_reading(
        &self,
        facet: usize,
        to_world: &Affine,
        world: &[Vec3; 3],
        axis: [f64; 2],
    ) -> Option<f64> {
        self.rounds
            .reading(&self.tree_points[facet], to_world, world, axis)
    }

    pub fn same_bits(&self, other: &PartSolid) -> bool {
        let points = |list: &[[Vec3; 3]]| -> Vec<u64> {
            list.iter()
                .flatten()
                .flatten()
                .map(|v| v.to_bits())
                .collect()
        };
        points(&self.triangles) == points(&other.triangles)
            && points(&self.tree_points) == points(&other.tree_points)
            && self.tree_colors == other.tree_colors
            && self.certifiable == other.certifiable
            && self.min.map(f64::to_bits) == other.min.map(f64::to_bits)
            && self.max.map(f64::to_bits) == other.max.map(f64::to_bits)
            && self.tree.same_bits(&other.tree)
            && self.rounds.same_bits(&other.rounds)
    }

    fn assemble(
        mesh: &Mesh,
        triangles: Vec<[Vec3; 3]>,
        colors: &[u32],
        tree: TriangleTree,
        order: &[usize],
    ) -> Self {
        let [min, max] = mesh
            .bounds()
            .unwrap_or([[0.0; 3]; 2])
            .map(|corner| corner.map(f64::from));
        let tree_points: Vec<[Vec3; 3]> = order.iter().map(|&t| triangles[t]).collect();
        PartSolid {
            tree_colors: order.iter().map(|&t| colors[t]).collect(),
            certifiable: certifiable_faces(&tree_points, &tree),
            tree_points,
            triangles,
            tree,
            rounds: RoundFacets::default(),
            min,
            max,
        }
    }

    fn materials(&self, opacity: &Opacity) -> Vec<Material> {
        self.tree_colors
            .iter()
            .map(|&code| opacity.material(code))
            .collect()
    }

    pub fn bounds(&self) -> [Vec3; 2] {
        [self.min, self.max]
    }

    pub fn points(&self, matrix: Affine) -> impl Iterator<Item = Vec3> + '_ {
        self.triangles
            .iter()
            .flatten()
            .map(move |p| matrix.apply(*p))
    }

    pub fn faces_within(&self, matrix: &Affine, within: [Vec3; 2], out: &mut Vec<[Vec3; 3]>) {
        let meets = |bounds: [Vec3; 2]| crate::contact::boxes_meet(&bounds, &within);
        self.tree.walk(|bounds, leaf| {
            if !meets(corner_box(matrix, bounds.min, bounds.max)) {
                return false;
            }
            if let Some(range) = leaf {
                for points in &self.tree_points[range] {
                    let placed = points.map(|point| matrix.apply(point));
                    if meets(crate::pose::enclose(placed.into_iter())) {
                        out.push(placed);
                    }
                }
            }
            true
        });
    }

    pub fn lowest_y(&self, matrix: &Affine) -> f64 {
        self.points(*matrix)
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min)
    }

    pub fn has_surface_within(&self, matrix: &Affine, [low, high]: [Vec3; 2]) -> bool {
        let meets = |[min, max]: [Vec3; 2]| {
            (0..3).all(|axis| min[axis] <= high[axis] && max[axis] >= low[axis])
        };
        let mut found = false;
        self.tree.walk(|bounds, leaf| {
            if found || !meets(corner_box(matrix, bounds.min, bounds.max)) {
                return false;
            }
            if let Some(range) = leaf {
                found = self.tree_points[range].iter().any(|points| {
                    let placed = points.map(|point| matrix.apply(point));
                    polygon_area(&clip_to_box(&placed, low, high)) > 0.0
                });
            }
            true
        });
        found
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoverKind {
    AntiStud,
    Flat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Enclosure {
    kind: CoverKind,
    closed_above: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Seat {
    kind: CoverKind,
    enclosed: bool,
    instance: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AboveTheAxis {
    Closed,
    OpenNarrowerThanTheStud,
}

fn azimuth(k: usize) -> f64 {
    std::f64::consts::TAU * k as f64 / AZIMUTH_RAYS as f64
}

fn below_azimuth(k: usize) -> f64 {
    std::f64::consts::TAU * k as f64 / BELOW_AZIMUTH_RAYS as f64
}

fn enclosure_directions() -> Vec<Vec3> {
    let mut directions = vec![UP];
    for elevation in ENCLOSURE_ELEVATIONS_DEGREES {
        let (rise, run) = sincos(elevation.to_radians());
        for k in 0..AZIMUTH_RAYS {
            let (sin, cos) = sincos(azimuth(k));
            directions.push([run * cos, rise, run * sin]);
        }
    }
    directions
}

#[derive(Clone, Copy)]
struct StudFrame {
    base: Vec3,
    up: Vec3,
    across: Vec3,
    along: Vec3,
}

impl StudFrame {
    fn of(matrix: &Affine) -> Self {
        StudFrame {
            base: translation(matrix),
            up: up_of(matrix),
            across: unit([matrix.m[0], matrix.m[4], matrix.m[8]]),
            along: unit([matrix.m[2], matrix.m[6], matrix.m[10]]),
        }
    }

    fn upright_at(base: Vec3) -> Self {
        StudFrame {
            base,
            up: UP,
            across: [1.0, 0.0, 0.0],
            along: [0.0, 0.0, 1.0],
        }
    }

    fn at(&self, height: f64, side: Vec3, offset: f64) -> Vec3 {
        [0, 1, 2].map(|axis| self.base[axis] + self.up[axis] * height + side[axis] * offset)
    }

    fn radial(&self, k: usize) -> Vec3 {
        let (sin, cos) = sincos(below_azimuth(k));
        [0, 1, 2].map(|axis| self.across[axis] * cos + self.along[axis] * sin)
    }

    fn probes(&self, shape: StudShape) -> [Vec3; 5] {
        let rim = shape.radius * RIM_PROBE_FRACTION;
        let middle = shape.height / 2.0;
        [
            self.at(middle, self.across, 0.0),
            self.at(middle, self.across, rim),
            self.at(middle, self.across, -rim),
            self.at(middle, self.along, rim),
            self.at(middle, self.along, -rim),
        ]
    }

    fn radials(&self) -> Vec<Vec3> {
        let mut radials: Vec<Vec3> = (0..BELOW_AZIMUTH_RAYS).map(|k| self.radial(k)).collect();
        for k in 0..BELOW_AZIMUTH_RAYS {
            let (sin, cos) = sincos(below_azimuth(k));
            let lattice = [cos, 0.0, sin];
            let rise = dot(lattice, self.up);
            let flat = [0, 1, 2].map(|axis| lattice[axis] - self.up[axis] * rise);
            if dot(flat, flat) < HIT_EPSILON {
                continue;
            }
            let flat = unit(flat);
            if radials.iter().all(|r| dot(*r, flat) < UPRIGHT_COSINE) {
                radials.push(flat);
            }
        }
        radials
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CoverShard {
    pub from: usize,
    pub to: usize,
    pub of: usize,
}

impl CoverShard {
    pub const WHOLE: CoverShard = CoverShard {
        from: 0,
        to: 1,
        of: 1,
    };

    fn takes(&self, candidate: usize) -> bool {
        let slot = (candidate / CANDIDATES_PER_DEAL) % self.of;
        (self.from..self.to).contains(&slot)
    }

    pub fn takes_none(&self) -> bool {
        self.from == self.to
    }
}

pub struct CoverInstance<'a> {
    pub matrix: &'a Affine,
    pub color: u32,
    pub part: usize,
    pub studs: &'a [Affine],
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelCells {
    pub origin: [f64; 2],
    pub width: usize,
    pub depth: usize,
    pub bottom_y: f64,
    pub footprint: Vec<usize>,
    pub flat: Vec<usize>,
    pub unenclosed: Vec<usize>,
    pub column_bottom: Vec<i32>,
    pub column_top: Vec<i32>,
    pub footing: InstanceFooting,
    pub part_cells: PartCells,
    pub field_studs: Option<[u32; 2]>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InstanceFooting {
    pub instance: Vec<usize>,
    pub cell: Vec<usize>,
}

fn resting_studs(width: usize, resting: [&[usize]; 3]) -> Option<[u32; 2]> {
    let width = width.max(1);
    let cells = || resting.iter().flat_map(|cells| cells.iter().copied());
    let span = |axis: fn(usize, usize) -> usize| -> Option<u32> {
        let coordinates = || cells().map(|cell| axis(cell, width));
        u32::try_from(coordinates().max()? - coordinates().min()? + 1).ok()
    };
    Some([
        span(|cell, width| cell % width)?,
        span(|cell, width| cell / width)?,
    ])
}

impl ModelCells {
    pub fn height_plates(&self) -> i32 {
        self.column_top
            .iter()
            .copied()
            .max()
            .unwrap_or(EMPTY_COLUMN)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelCover {
    pub visible: Vec<bool>,
    pub open_below: usize,
    pub cells: Option<ModelCells>,
}

impl ModelCover {
    pub fn covered_count(&self) -> usize {
        self.visible.iter().filter(|v| !**v).count()
    }

    pub fn visible_bits(&self) -> Vec<u32> {
        let mut words = vec![0u32; self.visible.len().div_ceil(32)];
        for (i, visible) in self.visible.iter().enumerate() {
            if *visible {
                words[i / 32] |= 1 << (i % 32);
            }
        }
        words
    }
}

fn translation(matrix: &Affine) -> Vec3 {
    [matrix.m[3], matrix.m[7], matrix.m[11]]
}

fn rotation_bits(matrix: &Affine) -> [u64; 9] {
    [0, 1, 2, 4, 5, 6, 8, 9, 10].map(|k| matrix.m[k].to_bits())
}

fn up_of(matrix: &Affine) -> Vec3 {
    unit([matrix.m[1], matrix.m[5], matrix.m[9]])
}

fn inverse(matrix: &Affine) -> Option<Affine> {
    let m = &matrix.m;
    let determinant = matrix.determinant();
    if determinant.abs() < f64::EPSILON {
        return None;
    }
    let r = |a: usize, b: usize, c: usize, d: usize| (m[a] * m[b] - m[c] * m[d]) / determinant;
    let linear = [
        r(5, 10, 6, 9),
        r(2, 9, 1, 10),
        r(1, 6, 2, 5),
        r(6, 8, 4, 10),
        r(0, 10, 2, 8),
        r(2, 4, 0, 6),
        r(4, 9, 5, 8),
        r(1, 8, 0, 9),
        r(0, 5, 1, 4),
    ];
    let t = translation(matrix);
    let mut out = [0.0; 12];
    for row in 0..3 {
        let [a, b, c] = [linear[row * 3], linear[row * 3 + 1], linear[row * 3 + 2]];
        out[row * 4] = a;
        out[row * 4 + 1] = b;
        out[row * 4 + 2] = c;
        out[row * 4 + 3] = -(a * t[0] + b * t[1] + c * t[2]);
    }
    Some(Affine { m: out })
}

fn world_box(instance: &CoverInstance, solid: &PartSolid) -> [Vec3; 2] {
    corner_box(instance.matrix, solid.min, solid.max)
}

fn corner_box(matrix: &Affine, min: Vec3, max: Vec3) -> [Vec3; 2] {
    let mut bounds = Bounds::EMPTY;
    for i in 0..8 {
        let pick = |bit: usize, axis: usize| {
            if i & bit == 0 {
                min[axis]
            } else {
                max[axis]
            }
        };
        bounds = bounds.grow(matrix.apply([pick(1, 0), pick(2, 1), pick(4, 2)]));
    }
    [bounds.min, bounds.max]
}

type ProbeKey = (usize, bool, [u64; 3]);

fn broad_cell(v: f64) -> i64 {
    (v / BROAD_CELL_LDU).floor() as i64
}

#[derive(Clone, Copy)]
struct CellRange {
    lo: [i64; 3],
    hi: [i64; 3],
}

impl CellRange {
    fn welded(min: Vec3, max: Vec3) -> Self {
        CellRange {
            lo: min.map(|v| broad_cell(v - WELD_EPSILON_LDU)),
            hi: max.map(|v| broad_cell(v + WELD_EPSILON_LDU)),
        }
    }

    fn spanned(a: Vec3, b: Vec3) -> Self {
        CellRange {
            lo: [0, 1, 2].map(|axis| broad_cell(a[axis].min(b[axis]))),
            hi: [0, 1, 2].map(|axis| broad_cell(a[axis].max(b[axis]))),
        }
    }

    fn shares_cell(&self, other: &CellRange) -> bool {
        (0..3).all(|axis| self.lo[axis].max(other.lo[axis]) <= self.hi[axis].min(other.hi[axis]))
    }
}

struct Segment {
    ray: Ray,
    end: Vec3,
    cells: CellRange,
}

impl Segment {
    fn new(origin: Vec3, direction: Vec3, reach: f64) -> Self {
        let end = [0, 1, 2].map(|axis| origin[axis] + direction[axis] * reach);
        Segment {
            ray: Ray {
                origin,
                direction,
                reach,
            },
            end,
            cells: CellRange::spanned(origin, end),
        }
    }
}

struct Placed {
    part: usize,
    bounds: Bounds,
    inverse: Affine,
    translation: Vec3,
    rotation: [u64; 9],
    up: Vec3,
    cells: CellRange,
    inherited_opaque: bool,
    blocks: bool,
}

impl Placed {
    fn local(&self, segment: &Segment) -> Option<Ray> {
        self.local_between(self.inverse.apply(segment.ray.origin), segment.end)
    }

    fn local_between(&self, origin: Vec3, end: Vec3) -> Option<Ray> {
        let span = sub(self.inverse.apply(end), origin);
        let length = dot(span, span).sqrt();
        if length == 0.0 {
            return None;
        }
        Some(Ray {
            origin,
            direction: span.map(|v| v / length),
            reach: length,
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Blocker {
    instance: usize,
    hit: TriangleHit,
}

struct ModelSolids<'a> {
    solids: &'a [PartSolid],
    materials: Vec<Vec<Material>>,
    placed: Vec<Option<Placed>>,
    index: InstanceTree,
    anchors: FxHashMap<[i64; 3], Vec<usize>>,
    coordinates_bounded: bool,
}

impl<'a> ModelSolids<'a> {
    fn new(
        instances: &[CoverInstance],
        boxes: &[[Vec3; 2]],
        solids: &'a [PartSolid],
        opacity: &Opacity,
    ) -> Self {
        let mut materials: Vec<Vec<Material>> = solids.iter().map(|_| Vec::new()).collect();
        for instance in instances {
            if materials[instance.part].is_empty() {
                materials[instance.part] = solids[instance.part].materials(opacity);
            }
        }
        let mut members = Vec::new();
        let mut anchors: FxHashMap<[i64; 3], Vec<usize>> = FxHashMap::default();
        let placed = instances
            .iter()
            .zip(boxes)
            .enumerate()
            .map(|(i, (instance, &[min, max]))| {
                let inverse = inverse(instance.matrix)?;
                let inherited_opaque = opacity.opaque(instance.color);
                members.push((i, Bounds { min, max }.padded(WELD_EPSILON_LDU)));
                let translation = translation(instance.matrix);
                anchors
                    .entry(translation.map(broad_cell))
                    .or_default()
                    .push(i);
                Some(Placed {
                    part: instance.part,
                    bounds: Bounds { min, max }.padded(WELD_EPSILON_LDU),
                    inverse,
                    translation,
                    rotation: rotation_bits(instance.matrix),
                    up: up_of(instance.matrix),
                    cells: CellRange::welded(min, max),
                    inherited_opaque,
                    blocks: materials[instance.part]
                        .iter()
                        .any(|material| material.counts(inherited_opaque)),
                })
            })
            .collect();
        ModelSolids {
            solids,
            materials,
            placed,
            index: InstanceTree::build(members),
            anchors,
            coordinates_bounded: coordinates_bounded(boxes),
        }
    }

    fn counts<'s>(&'s self, placed: &'s Placed) -> impl Fn(usize) -> bool + 's {
        let materials = &self.materials[placed.part];
        move |triangle| materials[triangle].counts(placed.inherited_opaque)
    }

    fn has_clear_faces(&self) -> bool {
        self.placed.iter().flatten().any(|placed| {
            let counts = self.counts(placed);
            (0..self.materials[placed.part].len()).any(|triangle| !counts(triangle))
        })
    }

    fn tree(&self, placed: &Placed) -> &TriangleTree {
        &self.solids[placed.part].tree
    }

    fn first_blocker(&self, instance: usize, segment: &Segment) -> Option<Blocker> {
        let placed = self.placed[instance].as_ref()?;
        if !placed.blocks || !placed.cells.shares_cell(&segment.cells) {
            return None;
        }
        let local = placed.local(segment)?;
        let hit = self.tree(placed).first_hit(&local, self.counts(placed))?;
        Some(Blocker { instance, hit })
    }

    fn blocked_by(&self, blocker: Blocker, segment: &Segment) -> Option<Blocker> {
        let placed = self.placed[blocker.instance].as_ref()?;
        placed.bounds.entry(&segment.ray)?;
        if !placed.blocks || !placed.cells.shares_cell(&segment.cells) {
            return None;
        }
        let local = placed.local(segment)?;
        let tree = self.tree(placed);
        if tree.confirms(&local, blocker.hit, self.counts(placed)) {
            return Some(blocker);
        }
        let hit = tree.first_hit(&local, self.counts(placed))?;
        Some(Blocker {
            instance: blocker.instance,
            hit,
        })
    }

    fn search(&self, segment: &Segment) -> Option<Blocker> {
        let mut found = None;
        self.index.any_along(&segment.ray, |instance| {
            found = self.first_blocker(instance, segment);
            found.is_some()
        });
        found
    }
}

type RememberedHit = (usize, bool, TriangleHit);

#[derive(Clone, Copy, PartialEq, Eq)]
enum CoverSight {
    Visual,
    Physical,
}

struct Coverers<'a, 'b> {
    model: &'b ModelSolids<'a>,
    receptors: Option<&'b ReceptorSeats>,
    sight: CoverSight,
    stud: StudShape,
    directions: Vec<Vec3>,
    enclosed: FxHashMap<ProbeKey, Option<Enclosure>>,
    nearby: Vec<usize>,
    blockers: Vec<RememberedHit>,
    last_hit_along: Vec<Option<RememberedHit>>,
}

impl<'a, 'b> Coverers<'a, 'b> {
    fn new(model: &'b ModelSolids<'a>, stud: StudShape) -> Self {
        let directions = enclosure_directions();
        Coverers {
            model,
            receptors: None,
            sight: CoverSight::Visual,
            stud,
            last_hit_along: vec![None; directions.len() + 1],
            directions,
            enclosed: FxHashMap::default(),
            nearby: Vec::new(),
            blockers: Vec::new(),
        }
    }
}

impl<'a, 'b> Coverers<'a, 'b> {
    fn physically_enclosing(
        model: &'b ModelSolids<'a>,
        receptors: Option<&'b ReceptorSeats>,
        stud: StudShape,
    ) -> Self {
        let mut coverers = Coverers::new(model, stud);
        coverers.receptors = receptors;
        coverers.sight = CoverSight::Physical;
        coverers
    }

    fn enclosure(&mut self, placed: &Placed, probe: Vec3) -> Option<Enclosure> {
        let around = (ZENITH_SLOT + 1..self.directions.len()).all(|k| {
            let direction = self.directions[k];
            self.hits(placed, probe, direction, k)
        });
        if !around {
            return None;
        }
        let closed_above = self.hits(placed, probe, UP, ZENITH_SLOT);
        let kind = if self.hits(placed, probe, DOWN, self.directions.len()) {
            CoverKind::Flat
        } else {
            CoverKind::AntiStud
        };
        Some(Enclosure { kind, closed_above })
    }

    fn probe(&mut self, placed: &Placed, local: Vec3) -> Option<Enclosure> {
        let key = (
            placed.part,
            placed.inherited_opaque,
            local.map(f64::to_bits),
        );
        if let Some(known) = self.enclosed.get(&key) {
            return *known;
        }
        let found = self.enclosure(placed, local);
        if self.enclosed.try_reserve(1).is_ok() {
            self.enclosed.insert(key, found);
        }
        found
    }

    fn hits(&mut self, placed: &Placed, origin: Vec3, direction: Vec3, slot: usize) -> bool {
        let tree = self.model.tree(placed);
        let visual = self.model.counts(placed);
        let physical = self.sight == CoverSight::Physical;
        let counts = |triangle: usize| physical || visual(triangle);
        let ray = Ray {
            origin,
            direction,
            reach: f64::INFINITY,
        };
        let solid = (placed.part, placed.inherited_opaque);
        let confirmed = |&(part, opaque, hit): &RememberedHit| {
            (part, opaque) == solid && tree.confirms(&ray, hit, counts)
        };
        if self.last_hit_along[slot].as_ref().is_some_and(confirmed) {
            return true;
        }
        if let Some(index) = self.blockers.iter().position(confirmed) {
            self.last_hit_along[slot] = Some(self.blockers[index]);
            self.blockers[..=index].rotate_right(1);
            return true;
        }
        let Some(hit) = tree.first_hit(&ray, counts) else {
            return false;
        };
        let remembered = (placed.part, placed.inherited_opaque, hit);
        self.last_hit_along[slot] = Some(remembered);
        self.blockers.insert(0, remembered);
        self.blockers.truncate(ENCLOSURE_BLOCKERS_KEPT);
        true
    }

    fn cover_by(
        &mut self,
        instance: usize,
        stud: &StudFrame,
        probes: &[Vec3; 5],
        above: AboveTheAxis,
    ) -> Option<Enclosure> {
        let model = self.model;
        let placed = model.placed[instance].as_ref()?;
        if dot(stud.up, placed.up) < UPRIGHT_COSINE {
            return None;
        }
        let solid = &model.solids[placed.part];
        let local_base = placed.inverse.apply(stud.base);
        if (local_base[1] - solid.min[1]).abs() > WELD_EPSILON_LDU {
            return None;
        }
        let mut centre = None;
        for (k, probe) in probes.iter().enumerate() {
            let enclosure = self.probe(placed, placed.inverse.apply(*probe))?;
            let on_the_axis = k == AXIS_PROBE;
            let may_open = on_the_axis && above == AboveTheAxis::OpenNarrowerThanTheStud;
            if !enclosure.closed_above && !may_open {
                return None;
            }
            if on_the_axis {
                centre = Some(enclosure);
            }
        }
        centre
    }

    fn covers(&mut self, stud: StudFrame, owner: Option<usize>) -> Option<(CoverKind, usize)> {
        let probes = stud.probes(self.stud);
        let mut nearby = std::mem::take(&mut self.nearby);
        self.model.index.containing(stud.base, &mut nearby);
        let found = nearby.iter().filter(|&&i| Some(i) != owner).find_map(|&i| {
            self.cover_by(i, &stud, &probes, AboveTheAxis::Closed)
                .map(|centre| (centre.kind, i))
        });
        self.nearby = nearby;
        found
    }

    fn seats(&mut self, stud: StudFrame, seated: &mut Vec<Seat>) {
        seated.clear();
        let probes = stud.probes(self.stud);
        let mut nearby = std::mem::take(&mut self.nearby);
        self.model.index.containing(stud.base, &mut nearby);
        for &i in &nearby {
            if let Some(centre) =
                self.cover_by(i, &stud, &probes, AboveTheAxis::OpenNarrowerThanTheStud)
            {
                seated.push(Seat {
                    kind: centre.kind,
                    enclosed: centre.closed_above,
                    instance: i,
                });
            }
        }
        self.nearby = nearby;
        for instance in self
            .receptors
            .into_iter()
            .flat_map(|receptors| receptors.holding(stud.base))
        {
            if !seated.iter().any(|seat| seat.instance == instance) {
                seated.push(Seat {
                    kind: CoverKind::AntiStud,
                    enclosed: false,
                    instance,
                });
            }
        }
    }
}

fn cell_range(min: f64, max: f64, phase: f64) -> (i64, i64) {
    let first = ((min - phase + HALF_STUD_LDU) / STUD_LDU).floor() as i64;
    let last = ((max - phase + HALF_STUD_LDU) / STUD_LDU).ceil() as i64 - 1;
    (first, last.max(first))
}

fn overlapping_cells(lo: f64, hi: f64, edge: f64, count: usize) -> (usize, usize) {
    let first = ((lo + WELD_EPSILON_LDU - edge) / STUD_LDU).floor().max(0.0) as usize;
    let end = (((hi - WELD_EPSILON_LDU - edge) / STUD_LDU).ceil().max(0.0) as usize).min(count);
    (first.min(end), end)
}

fn closed_below_all(model: &ModelSolids, candidates: &[BelowStud], shape: StudShape) -> Vec<bool> {
    if candidates.is_empty() {
        return Vec::new();
    }
    let workers = thread::available_parallelism().map_or(1, |n| n.get());
    if workers == 1 {
        let mut below = BelowCertifier::new(model, shape);
        return candidates.iter().map(|stud| below.closed(stud)).collect();
    }
    let chunk = candidates.len().div_ceil(workers);
    let mut closed = vec![false; candidates.len()];
    thread::scope(|scope| {
        for (slice, out) in candidates.chunks(chunk).zip(closed.chunks_mut(chunk)) {
            scope.spawn(move || {
                let mut below = BelowCertifier::new(model, shape);
                for (stud, result) in slice.iter().zip(out.iter_mut()) {
                    *result = below.closed(stud);
                }
            });
        }
    });
    closed
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CellLattice {
    pub phase: [u32; 2],
    pub layer_y: f64,
    pub framed: bool,
    pub base_studs: Option<[u32; 2]>,
    pub seats_at_underside: bool,
    pub own_floor: bool,
}

impl CellLattice {
    pub fn phased(phase: [u32; 2], layer_y: f64) -> Self {
        CellLattice {
            phase,
            layer_y,
            framed: false,
            base_studs: None,
            seats_at_underside: false,
            own_floor: false,
        }
    }
}

fn column_floor_y(underside_y: f64, lattice: CellLattice, table_depth: f64) -> f64 {
    if lattice.framed && !lattice.own_floor {
        let underside = sixteenth(underside_y).unwrap_or(underside_y);
        return (underside / PLATE_LDU).floor() * PLATE_LDU + 0.0;
    }
    let on_table = underside_y + table_depth;
    if !lattice.seats_at_underside && (lattice.layer_y - on_table).rem_euclid(PLATE_LDU) == 0.0 {
        on_table
    } else {
        underside_y
    }
}

fn cover_candidates(
    instances: &[CoverInstance],
    coverers: &mut Coverers,
) -> (Vec<bool>, Vec<(usize, BelowStud)>) {
    let mut visible = Vec::new();
    let mut candidates = Vec::new();
    for (owner, instance) in instances.iter().enumerate() {
        for stud_matrix in instance.studs {
            let world = instance.matrix.then(stud_matrix);
            let frame = StudFrame::of(&world);
            if let Some((_, coverer)) = coverers.covers(frame, Some(owner)) {
                candidates.push((
                    visible.len(),
                    BelowStud {
                        frame,
                        rotation: rotation_bits(&world),
                        owner,
                        coverer,
                    },
                ));
            }
            visible.push(true);
        }
    }
    (visible, candidates)
}

#[derive(Clone, Copy)]
pub struct CoverModel<'a, 'b> {
    pub instances: &'b [CoverInstance<'a>],
    pub solids: &'b [PartSolid],
    pub opacity: &'b Opacity,
    pub stud: StudShape,
    pub receptors: Option<&'b ReceptorSeats>,
}

#[derive(Default)]
pub struct ProbeCache {
    enclosed: FxHashMap<ProbeKey, Option<Enclosure>>,
}

pub fn model_cover(
    instances: &[CoverInstance],
    solids: &[PartSolid],
    opacity: &Opacity,
    lattice: Option<CellLattice>,
    stud: StudShape,
    shard: CoverShard,
    table_depth: f64,
) -> Result<ModelCover, ModelTooLarge> {
    let model = CoverModel {
        instances,
        solids,
        opacity,
        stud,
        receptors: None,
    };
    model_cover_with(
        &model,
        lattice,
        shard,
        table_depth,
        &mut ProbeCache::default(),
    )
}

pub fn model_underside(model: &CoverModel) -> f64 {
    model
        .instances
        .iter()
        .map(|instance| model.solids[instance.part].lowest_y(instance.matrix))
        .fold(f64::INFINITY, f64::min)
}

pub fn model_cover_with(
    model: &CoverModel,
    lattice: Option<CellLattice>,
    shard: CoverShard,
    table_depth: f64,
    probes: &mut ProbeCache,
) -> Result<ModelCover, ModelTooLarge> {
    model_cover_resting_on(model, lattice, None, shard, table_depth, probes)
}

pub fn model_cover_resting_on(
    model: &CoverModel,
    lattice: Option<CellLattice>,
    underside: Option<f64>,
    shard: CoverShard,
    table_depth: f64,
    probes: &mut ProbeCache,
) -> Result<ModelCover, ModelTooLarge> {
    let underside_y = underside.unwrap_or_else(|| model_underside(model));
    let CoverModel {
        instances,
        solids,
        opacity,
        stud,
        receptors,
    } = *model;
    let boxes: Vec<[Vec3; 2]> = instances
        .iter()
        .map(|instance| world_box(instance, &solids[instance.part]))
        .collect();
    let mut aabb = Bounds::EMPTY;
    for [min, max] in &boxes {
        aabb = aabb.grow(*min).grow(*max);
    }
    for root in receptors
        .into_iter()
        .flat_map(|receptors| receptors.roots_at(underside_y))
    {
        aabb = aabb.grow(root);
    }
    let model = ModelSolids::new(instances, &boxes, solids, opacity);
    let mut coverers = Coverers::new(&model, stud);
    coverers.receptors = receptors;
    coverers.enclosed = std::mem::take(&mut probes.enclosed);

    let (mut visible, candidates) = if shard.takes_none() {
        let studs = instances.iter().map(|instance| instance.studs.len()).sum();
        (vec![true; studs], Vec::new())
    } else {
        cover_candidates(instances, &mut coverers)
    };
    let (indices, candidates): (Vec<usize>, Vec<BelowStud>) = candidates
        .into_iter()
        .enumerate()
        .filter(|(candidate, _)| shard.takes(*candidate))
        .map(|(_, taken)| taken)
        .unzip();
    let closed = closed_below_all(&model, &candidates, stud);
    let mut open_below = 0;
    for (&index, closed) in indices.iter().zip(closed) {
        if closed {
            visible[index] = false;
        } else {
            open_below += 1;
        }
    }
    let cells = lattice
        .map(|lattice| {
            let floor_y = column_floor_y(underside_y, lattice, table_depth);
            if !plates_fit(floor_y.min(aabb.min[1]), aabb.max[1]) {
                return Err(ModelTooLarge::Plates {
                    y: axis_span(&boxes, 1),
                });
            }
            let mut physical = model
                .has_clear_faces()
                .then(|| Coverers::physically_enclosing(&model, receptors, stud));
            model_cells(
                instances,
                &boxes,
                solids,
                physical.as_mut().unwrap_or(&mut coverers),
                aabb,
                [underside_y, floor_y, stud.height],
                lattice,
            )
            .map_err(|cells| ModelTooLarge::Cells {
                cells,
                x: axis_span(&boxes, 0),
                z: axis_span(&boxes, 2),
            })
        })
        .transpose();
    probes.enclosed = std::mem::take(&mut coverers.enclosed);
    let cells = cells?;
    Ok(ModelCover {
        visible,
        open_below,
        cells,
    })
}

struct ColumnReach {
    origin: [f64; 2],
    width: usize,
    depth: usize,
    lowest: Vec<f64>,
    highest: Vec<f64>,
    bounded: bool,
}

impl ColumnReach {
    fn new(
        origin: [f64; 2],
        [width, depth]: [usize; 2],
        bounded: bool,
        [mut lowest, mut highest]: [Vec<f64>; 2],
    ) -> Self {
        lowest.resize(width * depth, f64::INFINITY);
        highest.resize(width * depth, f64::NEG_INFINITY);
        ColumnReach {
            origin,
            width,
            depth,
            lowest,
            highest,
            bounded,
        }
    }

    fn brackets(&self, cell: usize, low: f64, high: f64) -> bool {
        self.bounded
            && self.lowest[cell] + CLIPPED_HEIGHT_ROUNDING_LDU <= low
            && high <= self.highest[cell] - CLIPPED_HEIGHT_ROUNDING_LDU
    }

    fn holds_level(&self, cell: usize, y: f64) -> bool {
        self.lowest[cell] <= y && y <= self.highest[cell]
    }

    fn brackets_box(&self, [min, max]: [Vec3; 2]) -> bool {
        let (x0, x1) = overlapping_cells(
            min[0] - CLIPPED_HEIGHT_ROUNDING_LDU,
            max[0] + CLIPPED_HEIGHT_ROUNDING_LDU,
            self.origin[0],
            self.width,
        );
        let (z0, z1) = overlapping_cells(
            min[2] - CLIPPED_HEIGHT_ROUNDING_LDU,
            max[2] + CLIPPED_HEIGHT_ROUNDING_LDU,
            self.origin[1],
            self.depth,
        );
        (z0..z1).all(|j| (x0..x1).all(|i| self.brackets(j * self.width + i, min[1], max[1])))
    }

    fn add_solid(&mut self, solid: &PartSolid, faces: &Faces, matrix: &Affine) {
        let add_unless_face = |reach: &mut Self, t: usize| {
            if !faces.marked[t] {
                reach.add(&solid.tree_points[t].map(|p| matrix.apply(p)));
            }
        };
        for &face in &faces.first {
            self.add(&solid.tree_points[face].map(|p| matrix.apply(p)));
        }
        if solid.tree_points.len() < TREE_WALK_TRIANGLES {
            for t in 0..solid.tree_points.len() {
                add_unless_face(self, t);
            }
            return;
        }
        solid.tree.walk(|bounds, leaf| match leaf {
            Some(range) => {
                for t in range {
                    add_unless_face(self, t);
                }
                false
            }
            None => !self.brackets_box(corner_box(matrix, bounds.min, bounds.max)),
        });
    }

    fn add(&mut self, triangle: &[Vec3; 3]) {
        let span = |axis: usize| {
            triangle
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| {
                    (lo.min(p[axis]), hi.max(p[axis]))
                })
        };
        let ((lo_x, hi_x), (lo_y, hi_y), (lo_z, hi_z)) = (span(0), span(1), span(2));
        let (x0, x1) = overlapping_cells(lo_x, hi_x, self.origin[0], self.width);
        let (z0, z1) = overlapping_cells(lo_z, hi_z, self.origin[1], self.depth);
        let level = lo_y == hi_y;
        for j in z0..z1 {
            for i in x0..x1 {
                let cell = j * self.width + i;
                if self.brackets(cell, lo_y, hi_y) || (level && self.holds_level(cell, lo_y)) {
                    continue;
                }
                let edge_x = self.origin[0] + STUD_LDU * i as f64;
                let edge_z = self.origin[1] + STUD_LDU * j as f64;
                let inside = clip_to_box(
                    triangle,
                    [
                        edge_x + WELD_EPSILON_LDU,
                        f64::NEG_INFINITY,
                        edge_z + WELD_EPSILON_LDU,
                    ],
                    [
                        edge_x + STUD_LDU - WELD_EPSILON_LDU,
                        f64::INFINITY,
                        edge_z + STUD_LDU - WELD_EPSILON_LDU,
                    ],
                );
                if polygon_area(&inside) <= 0.0 {
                    continue;
                }
                let (points, len) = inside;
                for point in &points[..len] {
                    self.lowest[cell] = self.lowest[cell].min(point[1]);
                    self.highest[cell] = self.highest[cell].max(point[1]);
                }
            }
        }
    }
}

struct Faces {
    first: Vec<usize>,
    marked: Vec<bool>,
}

fn extreme_faces(solid: &PartSolid) -> Faces {
    fn heights(t: &[Vec3; 3]) -> impl Iterator<Item = f64> + '_ {
        t.iter().map(|p| p[1])
    }
    let points = &solid.tree_points;
    let low = points
        .iter()
        .flat_map(heights)
        .fold(f64::INFINITY, f64::min);
    let high = points
        .iter()
        .flat_map(heights)
        .fold(f64::NEG_INFINITY, f64::max);
    let marked: Vec<bool> = points
        .iter()
        .map(|t| heights(t).all(|y| y == low) || heights(t).all(|y| y == high))
        .collect();
    Faces {
        first: (0..points.len()).filter(|&t| marked[t]).collect(),
        marked,
    }
}

fn extremes_first(boxes: &[[Vec3; 2]]) -> Vec<usize> {
    let mut lowest_first: Vec<usize> = (0..boxes.len()).collect();
    brick_math::sort_by(&mut lowest_first, |&a, &b| {
        boxes[a][0][1].total_cmp(&boxes[b][0][1])
    });
    let mut highest_first = lowest_first.clone();
    brick_math::sort_by(&mut highest_first, |&a, &b| {
        boxes[b][1][1].total_cmp(&boxes[a][1][1])
    });
    let mut taken = vec![false; boxes.len()];
    let mut order = Vec::with_capacity(boxes.len());
    for (&low, &high) in lowest_first.iter().zip(&highest_first) {
        for index in [low, high] {
            if !std::mem::replace(&mut taken[index], true) {
                order.push(index);
            }
        }
    }
    order
}

fn model_cells(
    instances: &[CoverInstance],
    boxes: &[[Vec3; 2]],
    solids: &[PartSolid],
    coverers: &mut Coverers,
    aabb: Bounds,
    [underside_y, bottom_y, stud_rise]: [f64; 3],
    lattice: CellLattice,
) -> Result<ModelCells, CellsTooLarge> {
    let [phase_x, phase_z] = lattice.phase.map(f64::from);
    let (first_x, last_x) = cell_range(aabb.min[0], aabb.max[0], phase_x);
    let (first_z, last_z) = cell_range(aabb.min[2], aabb.max[2], phase_z);
    let CellColumns {
        width,
        depth,
        count,
        lowest,
        highest,
        mut bottom,
        mut top,
        mut footprint,
        mut flat,
    } = CellColumns::reserve(cell_span((first_x, last_x)), cell_span((first_z, last_z)))?;
    let origin = [
        phase_x - HALF_STUD_LDU + STUD_LDU * first_x as f64,
        phase_z - HALF_STUD_LDU + STUD_LDU * first_z as f64,
    ];
    let centre = |axis: usize, i: usize| origin[axis] + HALF_STUD_LDU + STUD_LDU * i as f64;

    let mut seated = Vec::new();
    let mut seats = Vec::new();
    let mut unenclosed = Vec::new();
    for j in 0..depth {
        for i in 0..width {
            let cell = j * width + i;
            let base = [centre(0, i), underside_y, centre(1, j)];
            coverers.seats(StudFrame::upright_at(base), &mut seated);
            if let Some(first) = seated.first() {
                footprint.push(cell);
                if first.kind == CoverKind::Flat {
                    flat.push(cell);
                }
                if seated.iter().all(|seat| !seat.enclosed) {
                    unenclosed.try_reserve(1).map_err(|_| CellsTooLarge {
                        width: width as i128,
                        depth: depth as i128,
                        cause: CellsCause::MemoryUnavailable,
                    })?;
                    unenclosed.push(cell);
                }
            }
            seats.extend(seated.iter().map(|seat| (seat.instance, cell)));
        }
    }
    brick_math::sort(&mut seats);
    seats.dedup();
    let footing = InstanceFooting {
        instance: seats.iter().map(|&(instance, _)| instance).collect(),
        cell: seats.iter().map(|&(_, cell)| cell).collect(),
    };

    let mut reach = ColumnReach::new(
        origin,
        [width, depth],
        coverers.model.coordinates_bounded,
        [lowest, highest],
    );
    let mut faces: Vec<Option<Faces>> = solids.iter().map(|_| None).collect();
    for index in extremes_first(boxes) {
        if reach.brackets_box(boxes[index]) {
            continue;
        }
        let instance = &instances[index];
        let solid = &solids[instance.part];
        let faces = faces[instance.part].get_or_insert_with(|| extreme_faces(solid));
        reach.add_solid(solid, faces, instance.matrix);
    }
    bottom.resize(count, EMPTY_COLUMN);
    top.resize(count, EMPTY_COLUMN);
    for (cell, (&lowest, &highest)) in reach.lowest.iter().zip(&reach.highest).enumerate() {
        if lowest > highest {
            continue;
        }
        bottom[cell] = bottom_plates(lowest, bottom_y);
        top[cell] = ((highest - bottom_y) / PLATE_LDU - WELD_SLACK_PLATES).ceil() as i32;
    }

    let part_cells = part_cells(
        instances,
        solids,
        &PartCellGrid {
            origin,
            width,
            depth,
            bottom_y,
            stud_rise,
        },
    );
    let field_studs = resting_studs(width, [&footprint, &flat, &unenclosed])
        .map(|resting| lattice.base_studs.unwrap_or(resting));
    Ok(ModelCells {
        origin,
        width,
        depth,
        bottom_y,
        footprint,
        flat,
        unenclosed,
        column_bottom: bottom,
        column_top: top,
        footing,
        part_cells,
        field_studs,
    })
}

const WELD_SLACK_PLATES: f64 = WELD_EPSILON_LDU / PLATE_LDU;

fn bottom_plates(y: f64, bottom_y: f64) -> i32 {
    (((y - bottom_y) / PLATE_LDU + WELD_SLACK_PLATES).floor() as i32).max(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh;
    use brick_geom::clip::{clip_to_box, polygon_area};
    use brick_ldraw::colors::TRANSLUCENT_FILE_COLOURS;
    use brick_ldraw::flatten::Triangle;

    const STUD: StudShape = StudShape {
        height: 4.0,
        radius: 6.0,
        inscribed_radius: 6.0,
    };
    const OPAQUE: u32 = 4;
    const TRANS_CLEAR: u32 = 47;
    const TABLE_DEPTH: f64 = 4.0;
    const PHASE: [u32; 2] = [10, 10];

    fn quad(out: &mut Vec<Triangle>, [a, b, c, d]: [Vec3; 4]) {
        for points in [[a, b, c], [a, c, d]] {
            out.push(Triangle {
                color: INHERIT_COLOR,
                points,
                double_sided: true,
                unclipped: false,
            });
        }
    }

    fn solid(min: Vec3, max: Vec3, walls_along_z: bool, floor: bool, ceiling: f64) -> PartSolid {
        PartSolid::from_mesh(&mesh::build(
            &box_triangles(min, max, walls_along_z, floor, ceiling),
            &[],
        ))
    }

    fn box_triangles(
        min: Vec3,
        max: Vec3,
        walls_along_z: bool,
        floor: bool,
        ceiling: f64,
    ) -> Vec<Triangle> {
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        let mut t = Vec::new();
        quad(
            &mut t,
            [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
        );
        quad(
            &mut t,
            [
                [x0, ceiling, z0],
                [x1, ceiling, z0],
                [x1, ceiling, z1],
                [x0, ceiling, z1],
            ],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
        );
        quad(
            &mut t,
            [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        );
        if walls_along_z {
            quad(
                &mut t,
                [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
            );
            quad(
                &mut t,
                [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
            );
        }
        if floor {
            quad(
                &mut t,
                [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
            );
        }
        t
    }

    #[test]
    fn same_bits_tells_a_solid_with_another_tree_apart() {
        let part = tessellated([0.0; 3], [40.0, 24.0, 20.0], 3);
        let mut retreed = tessellated([0.0; 3], [40.0, 24.0, 20.0], 3);
        assert!(retreed.same_bits(&part));
        let shifted: Vec<[Vec3; 3]> = part
            .tree_points
            .iter()
            .map(|t| t.map(|p| [p[0] + 1.0, p[1], p[2]]))
            .collect();
        retreed.tree = TriangleTree::build(&shifted).0;
        assert!(!retreed.same_bits(&part));
    }

    fn tessellated(min: Vec3, max: Vec3, divisions: usize) -> PartSolid {
        let [x0, y0, z0] = min;
        let [x1, y1, z1] = max;
        let step = |lo: f64, hi: f64, k: usize| lo + (hi - lo) * k as f64 / divisions as f64;
        let mut t = Vec::new();
        for a in 0..divisions {
            for b in 0..divisions {
                let (xa, xb) = (step(x0, x1, a), step(x0, x1, a + 1));
                let (za, zb) = (step(z0, z1, b), step(z0, z1, b + 1));
                for y in [y0, y1] {
                    quad(&mut t, [[xa, y, za], [xb, y, za], [xb, y, zb], [xa, y, zb]]);
                }
                let xm = (xa + xb) / 2.0;
                let zm = (za + zb) / 2.0;
                quad(
                    &mut t,
                    [
                        [xa, y0, zm],
                        [xb, y0, zm],
                        [xb, y1 - 3.0, zm],
                        [xa, y0 + 1.0, zm],
                    ],
                );
                quad(
                    &mut t,
                    [
                        [xm, y0 + 2.0, za],
                        [xm, y0 + 2.0, zb],
                        [xm, y1 - 2.0, zb],
                        [xm, y1 - 2.0, za],
                    ],
                );
            }
        }
        quad(
            &mut t,
            [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]],
        );
        quad(
            &mut t,
            [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        );
        quad(
            &mut t,
            [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
        );
        quad(
            &mut t,
            [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
        );
        PartSolid::from_mesh(&mesh::build(&t, &[]))
    }

    fn at(x: f64, y: f64, z: f64) -> Affine {
        Affine {
            m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, z],
        }
    }

    fn cover_of(
        solids: &[PartSolid],
        parts: &[(usize, u32, Affine)],
        studs: &[Affine],
        lattice: Option<CellLattice>,
    ) -> ModelCover {
        let instances: Vec<CoverInstance> = parts
            .iter()
            .enumerate()
            .map(|(i, (part, color, matrix))| CoverInstance {
                matrix,
                color: *color,
                part: *part,
                studs: if i == 0 { studs } else { &[] },
            })
            .collect();
        model_cover(
            &instances,
            solids,
            &Opacity::new([TRANS_CLEAR]),
            lattice,
            STUD,
            CoverShard::WHOLE,
            TABLE_DEPTH,
        )
        .expect("a test model's stud cover is allocated")
    }

    const COLUMN_SCENES: u64 = 12;
    const PIECES_PER_COLUMN_SCENE: u64 = 40;
    const COLUMN_SCENE_STUDS: u64 = 5;

    struct Draws(u64);

    impl Draws {
        fn below(&mut self, count: u64) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 33) % count
        }

        fn unit(&mut self) -> f64 {
            self.below(1 << 30) as f64 / f64::from(1u32 << 30)
        }
    }

    fn placed_piece(draws: &mut Draws) -> Affine {
        let x = 20.0 * draws.below(COLUMN_SCENE_STUDS) as f64;
        let z = 20.0 * draws.below(COLUMN_SCENE_STUDS) as f64;
        let y = -8.0 * draws.below(8) as f64;
        match draws.below(4) {
            0 => at(
                x + draws.unit() * 7.0,
                y - draws.unit() * 5.0,
                z + draws.unit() * 7.0,
            ),
            1 => Affine {
                m: [0.0, 0.0, 1.0, x, 0.0, 1.0, 0.0, y, -1.0, 0.0, 0.0, z],
            },
            2 => {
                let (sin, cos) = sincos(draws.unit() * 0.6);
                Affine {
                    m: [1.0, 0.0, 0.0, x, 0.0, cos, -sin, y, 0.0, sin, cos, z],
                }
            }
            _ => at(x, y, z),
        }
    }

    fn columns_clipping_every_triangle(
        solids: &[PartSolid],
        parts: &[(usize, u32, Affine)],
        cells: &ModelCells,
    ) -> (Vec<f64>, Vec<f64>) {
        let count = cells.width * cells.depth;
        let (mut lowest, mut highest) =
            (vec![f64::INFINITY; count], vec![f64::NEG_INFINITY; count]);
        for (part, _, matrix) in parts {
            for points in &solids[*part].triangles {
                let triangle = points.map(|p| matrix.apply(p));
                for cell in 0..count {
                    let edge_x = cells.origin[0] + STUD_LDU * (cell % cells.width) as f64;
                    let edge_z = cells.origin[1] + STUD_LDU * (cell / cells.width) as f64;
                    let inside = clip_to_box(
                        &triangle,
                        [
                            edge_x + WELD_EPSILON_LDU,
                            f64::NEG_INFINITY,
                            edge_z + WELD_EPSILON_LDU,
                        ],
                        [
                            edge_x + STUD_LDU - WELD_EPSILON_LDU,
                            f64::INFINITY,
                            edge_z + STUD_LDU - WELD_EPSILON_LDU,
                        ],
                    );
                    if polygon_area(&inside) <= 0.0 {
                        continue;
                    }
                    for point in &inside.0[..inside.1] {
                        lowest[cell] = lowest[cell].min(point[1]);
                        highest[cell] = highest[cell].max(point[1]);
                    }
                }
            }
        }
        (lowest, highest)
    }

    const PROBED_PIECES: u64 = 24;
    const PROBES_PER_PIECE: u64 = 40;
    const EXTRA_DIRECTIONS: u64 = 16;

    fn tilted_piece(draws: &mut Draws) -> Affine {
        let q = [0, 1, 2, 3].map(|_| draws.unit() * 2.0 - 1.0);
        let norm = q.iter().map(|v| v * v).sum::<f64>().sqrt();
        let [w, x, y, z] = q.map(|v| v / norm);
        Affine {
            m: [
                1.0 - 2.0 * (y * y + z * z),
                2.0 * (x * y - w * z),
                2.0 * (x * z + w * y),
                draws.unit() * 100.0,
                2.0 * (x * y + w * z),
                1.0 - 2.0 * (x * x + z * z),
                2.0 * (y * z - w * x),
                draws.unit() * 100.0,
                2.0 * (x * z - w * y),
                2.0 * (y * z + w * x),
                1.0 - 2.0 * (x * x + y * y),
                draws.unit() * 100.0,
            ],
        }
    }

    #[test]
    fn remembered_enclosure_blockers_answer_as_walking_the_part_tree() {
        let solids = [
            solid([-20.0, 0.0, -20.0], [20.0, 24.0, 20.0], true, false, 4.0),
            solid([-20.0, 0.0, -40.0], [20.0, 8.0, 40.0], false, true, 4.0),
            solid([-10.0, 0.0, -10.0], [10.0, 24.0, 10.0], false, false, 12.0),
        ];
        let mut draws = Draws(11);
        let (mut hits, mut misses) = (0, 0);
        let parts: Vec<(usize, u32, Affine)> = (0..PROBED_PIECES)
            .map(|_| {
                let color = if draws.below(4) == 0 {
                    TRANS_CLEAR
                } else {
                    OPAQUE
                };
                (draws.below(3) as usize, color, tilted_piece(&mut draws))
            })
            .collect();
        let instances: Vec<CoverInstance> = parts
            .iter()
            .map(|(part, color, matrix)| CoverInstance {
                matrix,
                color: *color,
                part: *part,
                studs: &[],
            })
            .collect();
        let boxes: Vec<[Vec3; 2]> = instances
            .iter()
            .map(|instance| world_box(instance, &solids[instance.part]))
            .collect();
        let opacity = Opacity::new([TRANS_CLEAR]);
        let model = ModelSolids::new(&instances, &boxes, &solids, &opacity);
        let mut coverers = Coverers::new(&model, STUD);
        for placed in model.placed.iter().flatten() {
            let tree = model.tree(placed);
            let counts = model.counts(placed);
            for _ in 0..PROBES_PER_PIECE {
                let probe = [0, 1, 2].map(|axis| {
                    let [min, max] = [solids[placed.part].min[axis], solids[placed.part].max[axis]];
                    min + (max - min) * (draws.unit() * 1.2 - 0.1)
                });
                let random = (0..EXTRA_DIRECTIONS)
                    .map(|_| unit([0, 1, 2].map(|_| draws.unit() * 2.0 - 1.0)));
                let directions: Vec<Vec3> = enclosure_directions()
                    .into_iter()
                    .chain([DOWN])
                    .chain(random)
                    .collect();
                for direction in directions {
                    let ray = Ray {
                        origin: probe,
                        direction,
                        reach: f64::INFINITY,
                    };
                    let walked = tree.first_hit(&ray, &counts).is_some();
                    let slot = draws.below(coverers.last_hit_along.len() as u64) as usize;
                    assert_eq!(coverers.hits(placed, probe, direction, slot), walked);
                    if walked {
                        hits += 1;
                    } else {
                        misses += 1;
                    }
                }
            }
        }
        assert!(hits > 1000 && misses > 1000, "{hits} hits, {misses} misses");
    }

    #[test]
    fn two_probes_closer_than_a_thousandth_keep_their_own_enclosures() {
        let solids = [solid(
            [-20.0, 0.0, -20.0],
            [20.0, 24.0, 20.0],
            true,
            false,
            4.0,
        )];
        let instances = [CoverInstance {
            matrix: &Affine::IDENTITY,
            color: OPAQUE,
            part: 0,
            studs: &[],
        }];
        let boxes = [world_box(&instances[0], &solids[0])];
        let opacity = Opacity::new([TRANS_CLEAR]);
        let model = ModelSolids::new(&instances, &boxes, &solids, &opacity);
        let placed = model.placed[0].as_ref().expect("an invertible placement");
        let fresh = || Coverers::new(&model, STUD);
        let inside_wall = [20.0 - 4e-4, 2.0, 0.0];
        let outside_wall = [20.0 + 4e-4, 2.0, 0.0];
        let alone = [inside_wall, outside_wall].map(|probe| fresh().enclosure(placed, probe));
        assert_eq!(
            alone,
            [
                Some(Enclosure {
                    kind: CoverKind::AntiStud,
                    closed_above: true
                }),
                None
            ]
        );
        for order in [[0, 1], [1, 0]] {
            let mut coverers = fresh();
            for index in order {
                let probe = [inside_wall, outside_wall][index];
                assert_eq!(
                    coverers.probe(placed, probe),
                    alone[index],
                    "probe {probe:?}"
                );
            }
        }
    }

    #[test]
    fn every_column_matches_clipping_every_triangle_into_every_cell() {
        let solids = [
            solid([-20.0, 0.0, -20.0], [20.0, 24.0, 20.0], true, false, 4.0),
            solid([-20.0, 0.0, -40.0], [20.0, 8.0, 40.0], true, true, 4.0),
            solid([-10.0, 0.0, -10.0], [10.0, 24.0, 10.0], false, true, 12.0),
            tessellated([-40.0, 0.0, -40.0], [40.0, 8.0, 40.0], 4),
        ];
        let walked = solids.len() - 1;
        assert!(solids[walked].tree_points.len() >= TREE_WALK_TRIANGLES);
        let walls = [[-40.0, 2.0, -40.0], [40.0, 6.0, 40.0]];
        let mut draws = Draws(7);
        let mut inside_known_heights = 0;
        let mut walls_inside_known_heights = 0;
        for _ in 0..COLUMN_SCENES {
            let parts: Vec<(usize, u32, Affine)> = (0..PIECES_PER_COLUMN_SCENE)
                .map(|_| {
                    let part = draws.below(solids.len() as u64) as usize;
                    (part, OPAQUE, placed_piece(&mut draws))
                })
                .collect();
            let cells = cover_of(&solids, &parts, &[], Some(CellLattice::phased([0, 0], 0.0)))
                .cells
                .expect("a phase gives cells");
            let (lowest, highest) = columns_clipping_every_triangle(&solids, &parts, &cells);
            let plates = |y: f64| (y - cells.bottom_y) / PLATE_LDU;
            let slack = WELD_EPSILON_LDU / PLATE_LDU;
            for cell in 0..cells.width * cells.depth {
                let (bottom, top) = if lowest[cell] > highest[cell] {
                    (EMPTY_COLUMN, EMPTY_COLUMN)
                } else {
                    (
                        ((plates(lowest[cell]) + slack).floor() as i32).max(0),
                        (plates(highest[cell]) - slack).ceil() as i32,
                    )
                };
                assert_eq!(
                    (cells.column_bottom[cell], cells.column_top[cell]),
                    (bottom, top),
                    "cell {cell}"
                );
            }
            let inside = |[min, max]: [Vec3; 2]| {
                let (x0, x1) = overlapping_cells(min[0], max[0], cells.origin[0], cells.width);
                let (z0, z1) = overlapping_cells(min[2], max[2], cells.origin[1], cells.depth);
                (z0..z1).all(|j| {
                    (x0..x1).all(|i| {
                        let cell = j * cells.width + i;
                        lowest[cell] + CLIPPED_HEIGHT_ROUNDING_LDU <= min[1]
                            && max[1] <= highest[cell] - CLIPPED_HEIGHT_ROUNDING_LDU
                    })
                })
            };
            for (part, _, matrix) in &parts {
                let instance = CoverInstance {
                    matrix,
                    color: OPAQUE,
                    part: *part,
                    studs: &[],
                };
                inside_known_heights += usize::from(inside(world_box(&instance, &solids[*part])));
                if *part == walked {
                    walls_inside_known_heights +=
                        usize::from(inside(corner_box(matrix, walls[0], walls[1])));
                }
            }
        }
        assert!(
            inside_known_heights > 20,
            "{inside_known_heights} pieces lie strictly inside their columns' heights"
        );
        assert!(
            walls_inside_known_heights > 20,
            "{walls_inside_known_heights} tessellated pieces have walls strictly inside their columns' heights"
        );
    }

    struct ClippedExtent {
        low: Vec3,
        high: Vec3,
        cut_low: [bool; 3],
        cut_high: [bool; 3],
    }

    fn clipped_extent(
        solid: &PartSolid,
        matrix: &Affine,
        cells: &ModelCells,
        cell: usize,
    ) -> Option<ClippedExtent> {
        let edge_x = cells.origin[0] + STUD_LDU * (cell % cells.width) as f64;
        let edge_z = cells.origin[1] + STUD_LDU * (cell / cells.width) as f64;
        let clip_low = [
            edge_x + WELD_EPSILON_LDU,
            f64::NEG_INFINITY,
            edge_z + WELD_EPSILON_LDU,
        ];
        let clip_high = [
            edge_x + STUD_LDU - WELD_EPSILON_LDU,
            f64::INFINITY,
            edge_z + STUD_LDU - WELD_EPSILON_LDU,
        ];
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        let mut cut_low = [false; 3];
        let mut cut_high = [false; 3];
        for points in &solid.triangles {
            let triangle = points.map(|p| matrix.apply(p));
            let inside = clip_to_box(&triangle, clip_low, clip_high);
            if polygon_area(&inside) <= 0.0 {
                continue;
            }
            for axis in 0..3 {
                cut_low[axis] |= triangle.iter().any(|p| p[axis] < clip_low[axis]);
                cut_high[axis] |= triangle.iter().any(|p| p[axis] > clip_high[axis]);
            }
            for point in &inside.0[..inside.1] {
                for axis in 0..3 {
                    low[axis] = low[axis].min(point[axis]);
                    high[axis] = high[axis].max(point[axis]);
                }
            }
        }
        if low[0] > high[0] {
            return None;
        }
        let local = |v: Vec3| [v[0] - edge_x, v[1] - cells.bottom_y, v[2] - edge_z];
        Some(ClippedExtent {
            low: local(low),
            high: local(high),
            cut_low,
            cut_high,
        })
    }

    #[test]
    fn every_part_cell_box_bounds_its_part_in_its_cell_pulled_in_by_the_weld_only_at_its_own_faces()
    {
        let solids = [
            solid([-20.0, 0.0, -20.0], [20.0, 24.0, 20.0], true, false, 4.0),
            solid([-20.0, 0.0, -40.0], [20.0, 8.0, 40.0], true, true, 4.0),
            solid([-10.0, 0.0, -10.0], [10.0, 24.0, 10.0], false, true, 12.0),
            tessellated([-40.0, 0.0, -40.0], [40.0, 8.0, 40.0], 4),
        ];
        let sixteenth = 1.0 / f64::from(brick_math::units::SIXTEENTHS_PER_LDU);
        let float_slack = 1e-9;
        let axes = [
            (BOX_X0, BOX_X1, 0),
            (BOX_Z0, BOX_Z1, 2),
            (BOX_BOTTOM, BOX_TOP, 1),
        ];
        let mut draws = Draws(11);
        let mut checked = 0;
        for _ in 0..COLUMN_SCENES {
            let parts: Vec<(usize, u32, Affine)> = (0..PIECES_PER_COLUMN_SCENE)
                .map(|_| {
                    let part = draws.below(solids.len() as u64) as usize;
                    (part, OPAQUE, placed_piece(&mut draws))
                })
                .collect();
            let cells = cover_of(&solids, &parts, &[], Some(CellLattice::phased([0, 0], 0.0)))
                .cells
                .expect("a phase gives cells");
            let boxes = &cells.part_cells;
            let keys: Vec<(u32, u32)> = boxes
                .cell
                .iter()
                .copied()
                .zip(boxes.instance.iter().copied())
                .collect();
            assert!(keys.windows(2).all(|pair| pair[0] <= pair[1]));
            let mut unions: Vec<((u32, u32), [i32; PART_BOX_INTS])> = Vec::new();
            for (k, &key) in keys.iter().enumerate() {
                let part_box = &boxes.boxes[k * PART_BOX_INTS..(k + 1) * PART_BOX_INTS];
                match unions.last_mut() {
                    Some((last, union)) if *last == key => {
                        assert!(
                            part_box[BOX_BOTTOM] >= union[BOX_TOP],
                            "a part's boxes in cell {} rise in order without overlapping",
                            key.0
                        );
                        for at in [BOX_X0, BOX_Z0, BOX_BOTTOM] {
                            union[at] = union[at].min(part_box[at]);
                        }
                        for at in [BOX_X1, BOX_Z1, BOX_TOP] {
                            union[at] = union[at].max(part_box[at]);
                        }
                    }
                    _ => unions.push((key, part_box.try_into().expect("a box is six ints"))),
                }
            }
            let mut found = 0;
            for (instance, (part, _, matrix)) in parts.iter().enumerate() {
                for cell in 0..cells.width * cells.depth {
                    let entry =
                        unions.binary_search_by_key(&(cell as u32, instance as u32), |u| u.0);
                    let Some(extent) = clipped_extent(&solids[*part], matrix, &cells, cell) else {
                        assert!(
                            entry.is_err(),
                            "instance {instance} has a box in empty cell {cell}"
                        );
                        continue;
                    };
                    let thick = axes.iter().all(|&(_, _, axis)| {
                        let pulled = |cut: bool| if cut { 0.0 } else { WELD_EPSILON_LDU };
                        extent.high[axis] - extent.low[axis]
                            > pulled(extent.cut_low[axis])
                                + pulled(extent.cut_high[axis])
                                + 2.0 * sixteenth
                    });
                    let Ok(k) = entry else {
                        assert!(!thick, "instance {instance} lost its box in cell {cell}");
                        continue;
                    };
                    found += 1;
                    let part_box = &unions[k].1;
                    for &(low_at, high_at, axis) in &axes {
                        let low = f64::from(part_box[low_at]) * sixteenth;
                        let high = f64::from(part_box[high_at]) * sixteenth;
                        let low_holds = if extent.cut_low[axis] {
                            low == 0.0
                        } else {
                            let pulled = extent.low[axis] + WELD_EPSILON_LDU;
                            low <= pulled + float_slack && low > pulled - sixteenth - float_slack
                        };
                        let high_holds = if extent.cut_high[axis] {
                            high == STUD_LDU
                        } else {
                            let pulled = extent.high[axis] - WELD_EPSILON_LDU;
                            high >= pulled - float_slack && high < pulled + sixteenth + float_slack
                        };
                        assert!(
                            low_holds && high_holds,
                            "instance {instance} cell {cell} axis {axis}: box {low}..{high} against the mesh {}..{}",
                            extent.low[axis],
                            extent.high[axis],
                        );
                    }
                    checked += 1;
                }
            }
            assert_eq!(found, unions.len());
        }
        assert!(checked > 1000, "{checked} boxes checked");
    }

    #[test]
    fn a_part_whose_plan_changes_with_height_is_boxed_plate_by_plate_so_an_arm_hanging_below_its_body_leaves_the_floor_beside_it_clear(
    ) {
        let mut triangles = box_triangles([0.0, 16.0, 0.0], [20.0, 40.0, 20.0], true, true, 40.0);
        triangles.extend(box_triangles(
            [16.0, 4.0, 0.0],
            [20.0, 20.0, 4.0],
            true,
            true,
            20.0,
        ));
        let body_over_arm = PartSolid::from_mesh(&mesh::build(&triangles, &[]));
        let brick = solid([0.0, 0.0, 0.0], [20.0, 24.0, 20.0], true, true, 28.0);
        let boxes_of = |solid: PartSolid| {
            let cells = cover_of(
                &[solid],
                &[(0, OPAQUE, Affine::IDENTITY)],
                &[],
                Some(CellLattice::phased(PHASE, 0.0)),
            )
            .cells
            .expect("a phase gives cells");
            let cell = cells
                .part_cells
                .cell
                .first()
                .copied()
                .expect("the part has a box");
            assert!(cells.part_cells.cell.iter().all(|&c| c == cell));
            let sixteenths = |at: usize| f64::from(cells.part_cells.boxes[at]) / 16.0;
            (0..cells.part_cells.len())
                .map(|k| {
                    let at = k * PART_BOX_INTS;
                    [
                        sixteenths(at + BOX_X0),
                        sixteenths(at + BOX_X1),
                        sixteenths(at + BOX_BOTTOM) + cells.bottom_y,
                        sixteenths(at + BOX_TOP) + cells.bottom_y,
                    ]
                })
                .collect::<Vec<_>>()
        };
        let pulled = WELD_EPSILON_LDU;
        let sixteenth = 1.0 / 16.0;
        let arm_then_body = boxes_of(body_over_arm);
        assert_eq!(arm_then_body.len(), 2, "{arm_then_body:?}");
        let [arm, body] = [arm_then_body[0], arm_then_body[1]];
        assert!(
            arm[0] >= 16.0 + pulled - sixteenth && arm[1] <= 20.0,
            "{arm:?}"
        );
        assert!(arm[2] <= 4.0 + pulled && arm[3] == 16.0, "{arm:?}");
        assert!(body[0] <= pulled && body[2] == 16.0, "{body:?}");
        assert_eq!(boxes_of(brick).len(), 1);
        let mut hollow = box_triangles([0.0, 0.0, 0.0], [20.0, 24.0, 20.0], true, true, 24.0);
        hollow.extend(box_triangles(
            [4.0, 0.0, 4.0],
            [16.0, 20.0, 16.0],
            true,
            false,
            20.0,
        ));
        let hollow_brick = PartSolid::from_mesh(&mesh::build(&hollow, &[]));
        assert_eq!(
            boxes_of(hollow_brick).len(),
            1,
            "walls on the cell edges bound it"
        );
    }

    fn facing_outward(min: Vec3, max: Vec3) -> Vec<Triangle> {
        let centre = [0, 1, 2].map(|axis| (min[axis] + max[axis]) / 2.0);
        let mut faces = box_triangles(min, max, true, true, max[1]).split_off(2);
        for face in &mut faces {
            let [a, b, c] = face.points;
            let [u, v] = [b, c].map(|p| [0, 1, 2].map(|axis| p[axis] - a[axis]));
            let normal = [
                u[1] * v[2] - u[2] * v[1],
                u[2] * v[0] - u[0] * v[2],
                u[0] * v[1] - u[1] * v[0],
            ];
            let outward: f64 = (0..3).map(|k| normal[k] * (a[k] - centre[k])).sum();
            if outward < 0.0 {
                face.points.swap(1, 2);
            }
            face.double_sided = false;
        }
        faces
    }

    #[test]
    fn the_opening_of_a_users_own_portal_on_whole_plates_and_studs_stays_clear_and_a_block_of_that_size_stays_solid(
    ) {
        let portal = || {
            let mut faces = facing_outward([0.0, 0.0, 0.0], [60.0, 8.0, 20.0]);
            faces.extend(facing_outward([0.0, 112.0, 0.0], [60.0, 120.0, 20.0]));
            faces.extend(facing_outward([0.0, 8.0, 0.0], [5.0, 112.0, 20.0]));
            faces.extend(facing_outward([55.0, 8.0, 0.0], [60.0, 112.0, 20.0]));
            faces
        };
        let block = || facing_outward([0.0, 0.0, 0.0], [60.0, 120.0, 20.0]);
        let two_sided = |mut faces: Vec<Triangle>| {
            faces.iter_mut().for_each(|face| face.double_sided = true);
            faces
        };
        let mirrored = Affine {
            m: [-1.0, 0.0, 0.0, 60.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        let middle = |faces: Vec<Triangle>, at: Affine| {
            let cells = cover_of(
                &[PartSolid::from_mesh(&mesh::build(&faces, &[]))],
                &[(0, OPAQUE, at)],
                &[],
                Some(CellLattice::phased(PHASE, 0.0)),
            )
            .cells
            .expect("a phase gives cells");
            let column = ((30.0 - cells.origin[0]) / STUD_LDU).floor() as usize;
            let row = ((HALF_STUD_LDU - cells.origin[1]) / STUD_LDU).floor() as usize;
            let cell = (row * cells.width + column) as u32;
            let boxes = &cells.part_cells;
            (0..boxes.len())
                .filter(|&k| boxes.cell[k] == cell)
                .map(|k| {
                    let at = k * PART_BOX_INTS;
                    [BOX_BOTTOM, BOX_TOP].map(|end| boxes.boxes[at + end] / 16)
                })
                .collect::<Vec<_>>()
        };
        for at in [Affine::IDENTITY, mirrored] {
            assert_eq!(middle(portal(), at), [[0, 8], [112, 120]]);
            assert_eq!(middle(block(), at), [[0, 120]]);
        }
        assert_eq!(
            middle(two_sided(portal()), Affine::IDENTITY),
            [[0, 120]],
            "faces whose facing cannot be read don't open a part"
        );
    }

    #[test]
    fn a_part_reaching_no_further_than_the_weld_into_a_cell_or_thinner_than_the_weld_in_it_has_no_box_there(
    ) {
        let has_box_in_next_cell = |min: Vec3, max: Vec3| {
            let solids = [solid(min, max, true, true, max[1])];
            let parts = [(0, OPAQUE, Affine::IDENTITY)];
            let cells = cover_of(&solids, &parts, &[], Some(CellLattice::phased(PHASE, 0.0)))
                .cells
                .expect("a phase gives cells");
            let column = ((STUD_LDU + 1.0 - cells.origin[0]) / STUD_LDU).floor() as usize;
            let row = ((HALF_STUD_LDU - cells.origin[1]) / STUD_LDU).floor() as usize;
            assert!(column < cells.width && row < cells.depth);
            cells
                .part_cells
                .cell
                .contains(&((row * cells.width + column) as u32))
        };
        let reaching =
            |into: f64| has_box_in_next_cell([0.0, 0.0, 0.0], [STUD_LDU + into, 24.0, STUD_LDU]);
        let slab = |thick: f64| {
            has_box_in_next_cell(
                [STUD_LDU + 8.0, 0.0, 0.0],
                [STUD_LDU + 8.0 + thick, 24.0, STUD_LDU],
            )
        };
        assert_eq!(
            [reaching(0.03), reaching(0.08), reaching(0.2)],
            [false, true, true]
        );
        assert_eq!([slab(0.03), slab(0.2)], [false, true]);
    }

    #[test]
    fn a_box_within_rounding_of_an_unknown_cell_or_height_is_never_skipped() {
        let mut reach = ColumnReach::new([0.0, 0.0], [2, 1], true, [Vec::new(), Vec::new()]);
        reach.lowest[0] = 0.0;
        reach.highest[0] = 10.0;
        let next_square = STUD_LDU + WELD_EPSILON_LDU;
        let short_of_next = |gap: f64| {
            [
                [WELD_EPSILON_LDU + 1.0, 2.0, WELD_EPSILON_LDU + 1.0],
                [next_square - gap, 8.0, STUD_LDU - WELD_EPSILON_LDU - 1.0],
            ]
        };
        assert!(reach.brackets_box(short_of_next(10.0 * CLIPPED_HEIGHT_ROUNDING_LDU)));
        assert!(!reach.brackets_box(short_of_next(CLIPPED_HEIGHT_ROUNDING_LDU / 2.0)));
        let mut touching = short_of_next(10.0 * CLIPPED_HEIGHT_ROUNDING_LDU);
        touching[1][1] = reach.highest[0];
        assert!(!reach.brackets_box(touching));
    }

    #[test]
    fn a_stud_is_covered_only_when_one_opaque_part_encloses_it_and_it_is_closed_below() {
        let solids = [
            solid([-200.0, -16.0, -40.0], [0.0, -8.0, 40.0], true, true, -8.0),
            solid([-60.0, -8.0, -20.0], [-20.0, 0.0, 20.0], true, false, -4.0),
            solid([-20.0, -8.0, -20.0], [20.0, 0.0, 20.0], true, false, -4.0),
            solid(
                [-140.0, -8.0, -20.0],
                [-100.0, 0.0, 20.0],
                false,
                false,
                -4.0,
            ),
        ];
        let studs = [
            at(-50.0, -8.0, -10.0),
            at(-50.0, -16.0, -10.0),
            at(-23.0, -8.0, 10.0),
            at(-130.0, -8.0, 10.0),
            at(-10.0, -8.0, -10.0),
        ];
        let identity = Affine::IDENTITY;
        let parts = [
            (0, OPAQUE, identity),
            (1, OPAQUE, identity),
            (2, OPAQUE, identity),
            (3, OPAQUE, identity),
        ];
        assert_eq!(
            cover_of(&solids, &parts, &studs, None).visible,
            [false, true, true, true, true],
            "covered, one plate lower, rim outside the wall, open-sided arch, overhang open below"
        );
        let glass = [(0, OPAQUE, identity), (1, TRANS_CLEAR, identity)];
        assert_eq!(
            cover_of(&solids, &glass, &studs[..1], None).visible,
            [true],
            "a translucent part covers nothing"
        );
        let file_glass = [
            (0, OPAQUE, identity),
            (1, TRANSLUCENT_FILE_COLOURS.start, identity),
        ];
        assert_eq!(
            cover_of(&solids, &file_glass, &studs[..1], None).visible,
            [true],
            "a part in a translucent colour its file defines covers nothing"
        );
    }

    fn hollow_with_an_opening_above(half_opening: f64) -> PartSolid {
        let (wall, bottom, ceiling, top) = (10.0, -24.0, -20.0, 20.0);
        let h = half_opening;
        let mut t = Vec::new();
        for x in [-wall, wall] {
            quad(
                &mut t,
                [
                    [x, bottom, -wall],
                    [x, top, -wall],
                    [x, top, wall],
                    [x, bottom, wall],
                ],
            );
        }
        for z in [-wall, wall] {
            quad(
                &mut t,
                [
                    [-wall, bottom, z],
                    [wall, bottom, z],
                    [wall, top, z],
                    [-wall, top, z],
                ],
            );
        }
        for y in [ceiling, top] {
            quad(
                &mut t,
                [
                    [-wall, y, -wall],
                    [wall, y, -wall],
                    [wall, y, -h],
                    [-wall, y, -h],
                ],
            );
            quad(
                &mut t,
                [
                    [-wall, y, h],
                    [wall, y, h],
                    [wall, y, wall],
                    [-wall, y, wall],
                ],
            );
            quad(
                &mut t,
                [[-wall, y, -h], [-h, y, -h], [-h, y, h], [-wall, y, h]],
            );
            quad(&mut t, [[h, y, -h], [wall, y, -h], [wall, y, h], [h, y, h]]);
        }
        for x in [-h, h] {
            quad(
                &mut t,
                [[x, ceiling, -h], [x, top, -h], [x, top, h], [x, ceiling, h]],
            );
        }
        for z in [-h, h] {
            quad(
                &mut t,
                [[-h, ceiling, z], [h, ceiling, z], [h, top, z], [-h, top, z]],
            );
        }
        PartSolid::from_mesh(&mesh::build(&t, &[]))
    }

    #[test]
    fn a_hollow_underside_seats_a_stud_through_an_opening_narrower_than_the_stud_which_still_shows_it(
    ) {
        let identity = Affine::IDENTITY;
        let alone = [(0, OPAQUE, identity)];
        let seated = |half_opening: f64| {
            let cells = cover_of(
                &[hollow_with_an_opening_above(half_opening)],
                &alone,
                &[],
                Some(CellLattice::phased([0, 0], 0.0)),
            )
            .cells
            .expect("a phase gives cells");
            (cells.footprint, cells.unenclosed)
        };
        assert_eq!(seated(0.0), (vec![0], vec![]), "closed above");
        assert_eq!(
            seated(4.0),
            (vec![0], vec![0]),
            "an opening narrower than the rim probes, like an open stud's hole, seats the stud but leaves the cell unenclosed"
        );
        assert_eq!(
            seated(8.0),
            (vec![], vec![]),
            "an opening the rim probes see out of frees the stud"
        );

        let plate = || {
            solid(
                [-10.0, -32.0, -10.0],
                [10.0, -24.0, 10.0],
                true,
                true,
                -24.0,
            )
        };
        let on_a_plate = [(0, OPAQUE, identity), (1, OPAQUE, identity)];
        let stud = [at(0.0, -24.0, 0.0)];
        let visible = |half_opening: f64| {
            let solids = [plate(), hollow_with_an_opening_above(half_opening)];
            cover_of(&solids, &on_a_plate, &stud, None).visible
        };
        assert_eq!(visible(0.0), [false], "hidden under a closed cavity");
        assert_eq!(visible(4.0), [true], "shows through the open stud's hole");
    }

    #[test]
    fn footprint_cells_tell_hollow_undersides_from_solid_bottoms() {
        let solids = [
            solid([-20.0, -8.0, -20.0], [20.0, 0.0, 20.0], true, false, -4.0),
            solid([20.0, -8.0, -20.0], [60.0, -4.0, 20.0], true, true, -4.0),
        ];
        let identity = Affine::IDENTITY;
        let parts = [(0, OPAQUE, identity), (1, OPAQUE, identity)];
        let cells = cover_of(&solids, &parts, &[], Some(CellLattice::phased(PHASE, 0.0)))
            .cells
            .expect("a phase gives cells");
        assert_eq!([cells.width, cells.depth], [4, 2]);
        assert_eq!(cells.footprint, [0, 1, 2, 3, 4, 5, 6, 7]);
        assert_eq!(cells.flat, [2, 3, 6, 7]);
        assert_eq!(cells.column_top, [1, 1, 1, 1, 1, 1, 1, 1]);
    }

    #[test]
    fn parts_taller_than_the_plate_columns_count_are_refused_naming_the_parts_at_both_ends() {
        let solids = [solid(
            [-20.0, -8.0, -20.0],
            [20.0, 0.0, 20.0],
            true,
            true,
            -4.0,
        )];
        let refused = |upper: Affine| {
            let instances = [&Affine::IDENTITY, &upper].map(|matrix| CoverInstance {
                matrix,
                color: OPAQUE,
                part: 0,
                studs: &[],
            });
            model_cover(
                &instances,
                &solids,
                &Opacity::new([TRANS_CLEAR]),
                Some(CellLattice::phased(PHASE, 0.0)),
                STUD,
                CoverShard::WHOLE,
                TABLE_DEPTH,
            )
            .map(|cover| cover.cells.map(|cells| cells.column_top))
        };
        let above = PLATE_LDU * (f64::from(MAX_COLUMN_PLATES) + 1.0);
        assert_eq!(
            refused(at(0.0, above, 0.0)),
            Err(ModelTooLarge::Plates {
                y: AxisSpan {
                    from: 0,
                    to: 1,
                    ldu: above + 8.0,
                },
            })
        );
        let sheared = Affine {
            m: [1.0, 0.0, 0.0, 0.0, 1e40, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        };
        assert_eq!(
            refused(sheared),
            Err(ModelTooLarge::Plates {
                y: AxisSpan {
                    from: 1,
                    to: 1,
                    ldu: 4e41 + 8.0,
                },
            })
        );
    }

    #[test]
    fn clear_parts_rest_on_the_same_footprint_as_opaque_ones_of_the_same_shape() {
        let solids = [
            solid([-20.0, -16.0, -20.0], [20.0, -8.0, 20.0], true, true, -8.0),
            solid([-20.0, -8.0, -20.0], [20.0, 0.0, 20.0], true, false, -4.0),
            solid([20.0, -8.0, -20.0], [60.0, -4.0, 20.0], true, true, -4.0),
        ];
        let identity = Affine::IDENTITY;
        let stud = [at(0.0, -8.0, 0.0)];
        let cover = |bottom: u32, hollow: u32, slab: u32| {
            let parts = [
                (0, bottom, identity),
                (1, hollow, identity),
                (2, slab, identity),
            ];
            cover_of(
                &solids,
                &parts,
                &stud,
                Some(CellLattice::phased(PHASE, 0.0)),
            )
        };
        let opaque = cover(OPAQUE, OPAQUE, OPAQUE);
        let opaque_cells = opaque.cells.clone().expect("a phase gives cells");
        assert!(!opaque_cells.footprint.is_empty() && !opaque_cells.footing.cell.is_empty());
        assert_eq!(opaque.visible, [false], "hidden under an opaque part");
        for [bottom, hollow, slab] in [
            [TRANS_CLEAR, TRANS_CLEAR, TRANS_CLEAR],
            [OPAQUE, TRANS_CLEAR, OPAQUE],
            [TRANS_CLEAR, OPAQUE, TRANS_CLEAR],
            [
                TRANSLUCENT_FILE_COLOURS.start,
                OPAQUE,
                TRANSLUCENT_FILE_COLOURS.start,
            ],
        ] {
            let clear = cover(bottom, hollow, slab);
            assert_eq!(
                clear.cells.as_ref(),
                Some(&opaque_cells),
                "{bottom} {hollow} {slab}"
            );
        }
        assert_eq!(
            cover(TRANS_CLEAR, TRANS_CLEAR, TRANS_CLEAR).visible,
            [true],
            "a clear part still shows the stud beneath it"
        );
    }

    #[test]
    fn a_model_whose_studs_sit_the_table_depth_above_its_underside_stands_on_the_table_plane() {
        let solids = [
            solid([-40.0, -4.0, -20.0], [40.0, 0.0, 20.0], true, true, -4.0),
            solid([-40.0, 0.0, -20.0], [0.0, 24.0, 20.0], true, true, 0.0),
            solid([-40.0, -8.0, -20.0], [40.0, 0.0, 20.0], true, true, -8.0),
        ];
        let identity = Affine::IDENTITY;
        let floor_and_tops = |base: usize, stud_layer_y: f64| {
            let parts = [(base, OPAQUE, identity), (1, OPAQUE, identity)];
            let cells = cover_of(
                &solids,
                &parts,
                &[],
                Some(CellLattice::phased(PHASE, stud_layer_y)),
            )
            .cells
            .expect("a phase gives cells");
            (cells.bottom_y, cells.column_top, cells.flat)
        };
        let all_cells: Vec<usize> = (0..8).collect();
        assert_eq!(
            floor_and_tops(0, 0.0),
            (0.0, vec![3, 3, 0, 0, 3, 3, 0, 0], all_cells.clone()),
            "studs 4 LDU above the underside: the underside meets the table and columns start at the stud plane, while the footprint is still probed at the underside"
        );
        assert_eq!(
            floor_and_tops(0, 24.0).0,
            0.0,
            "studs a whole number of plates above that plane put the model on the table too"
        );
        assert_eq!(
            floor_and_tops(2, 0.0),
            (-8.0, vec![4, 4, 1, 1, 4, 4, 1, 1], all_cells),
            "studs a whole plate above the underside: the underside stays on the plate lattice"
        );
        let parts = [(0, OPAQUE, identity), (1, OPAQUE, identity)];
        let seated = CellLattice {
            seats_at_underside: true,
            ..CellLattice::phased(PHASE, 0.0)
        };
        let cells = cover_of(&solids, &parts, &[], Some(seated))
            .cells
            .expect("a phase gives cells");
        assert_eq!(
            cells.bottom_y, -4.0,
            "a model that seats on studs by a receptor at its underside puts that underside on the plate lattice, wherever its own studs sit"
        );
    }

    #[test]
    fn off_the_table_plane_the_rest_plane_is_the_lowest_transformed_vertex_of_any_part() {
        let solids = [solid(
            [-20.0, -8.0, -20.0],
            [20.0, 0.0, 20.0],
            true,
            true,
            -8.0,
        )];
        let (sin, cos) = sincos(30.0_f64.to_radians());
        let tilted = Affine {
            m: [
                1.0, 0.0, 0.0, 100.0, 0.0, cos, -sin, -10.0, 0.0, sin, cos, 0.0,
            ],
        };
        let parts = [(0, OPAQUE, Affine::IDENTITY), (0, OPAQUE, tilted)];
        let cells = cover_of(&solids, &parts, &[], Some(CellLattice::phased(PHASE, 0.0)))
            .cells
            .expect("a phase gives cells");
        let lowest = -10.0 - 8.0 * cos - 20.0 * sin;
        assert!((cells.bottom_y - lowest).abs() < 1e-9, "{}", cells.bottom_y);
    }

    fn closed_below_testing_every_instance(model: &ModelSolids, stud: StudFrame) -> bool {
        stud.radials().into_iter().all(|radial| {
            (0..BELOW_HEIGHT_STEPS).all(|level| {
                let fraction = (level as f64 + 0.5) / BELOW_HEIGHT_STEPS as f64;
                let origin = stud.at(
                    STUD.height * fraction,
                    radial,
                    STUD.radius * BELOW_START_OUTSIDE,
                );
                (1..=BELOW_ELEVATION_STEPS).all(|step| {
                    let (rise, run) =
                        sincos((-BELOW_ELEVATION_STEP_DEGREES * step as f64).to_radians());
                    let direction = [0, 1, 2].map(|axis| radial[axis] * run + stud.up[axis] * rise);
                    let segment = Segment::new(origin, direction, BELOW_REACH_LDU);
                    (0..model.placed.len())
                        .any(|instance| model.first_blocker(instance, &segment).is_some())
                })
            })
        })
    }

    #[test]
    fn the_certifier_closes_exactly_the_studs_casting_through_every_instance_closes() {
        let solids = [
            solid(
                [-120.0, -16.0, -120.0],
                [120.0, -8.0, 120.0],
                true,
                true,
                -8.0,
            ),
            solid([-20.0, -8.0, -20.0], [20.0, 0.0, 20.0], true, false, -4.0),
            solid([-40.0, -8.0, -20.0], [40.0, 0.0, 20.0], true, false, -4.0),
        ];
        let slab_studs: Vec<Affine> = (0..12)
            .flat_map(|i| (0..12).map(move |j| (i, j)))
            .map(|(i, j)| {
                at(
                    -110.0 + 20.0 * f64::from(i),
                    -8.0,
                    -110.0 + 20.0 * f64::from(j),
                )
            })
            .collect();
        let brick_studs = [-10.0, 10.0].map(|x| [-10.0, 10.0].map(|z| at(x, 0.0, z)));
        let brick_studs = brick_studs.as_flattened();
        let quarter_turn = Affine {
            m: [
                0.0, 0.0, 1.0, -20.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 40.0,
            ],
        };
        let placements = [
            (0, OPAQUE, Affine::IDENTITY, slab_studs.as_slice()),
            (1, OPAQUE, at(-60.0, 0.0, -60.0), brick_studs),
            (1, TRANS_CLEAR, at(-20.0, 0.0, -60.0), brick_studs),
            (1, OPAQUE, at(120.0, 0.0, 0.0), brick_studs),
            (2, OPAQUE, quarter_turn, &[]),
            (1, OPAQUE, at(-60.0, 8.0, -60.0), &[]),
            (1, OPAQUE, at(-40.0, 8.0, -60.0), &[]),
        ];
        let instances: Vec<CoverInstance> = placements
            .iter()
            .map(|(part, color, matrix, studs)| CoverInstance {
                matrix,
                color: *color,
                part: *part,
                studs,
            })
            .collect();
        let boxes: Vec<[Vec3; 2]> = instances
            .iter()
            .map(|instance| world_box(instance, &solids[instance.part]))
            .collect();
        let opacity = Opacity::new([TRANS_CLEAR]);
        let model = ModelSolids::new(&instances, &boxes, &solids, &opacity);
        let mut coverers = Coverers::new(&model, STUD);
        let mut certifier = BelowCertifier::new(&model, STUD);
        let mut decided = [0, 0];
        for (owner, instance) in instances.iter().enumerate() {
            for stud in instance.studs {
                let world = instance.matrix.then(stud);
                let frame = StudFrame::of(&world);
                let Some((_, coverer)) = coverers.covers(frame, Some(owner)) else {
                    continue;
                };
                let below = BelowStud {
                    frame,
                    rotation: rotation_bits(&world),
                    owner,
                    coverer,
                };
                let closed = closed_below_testing_every_instance(&model, frame);
                assert_eq!(certifier.closed(&below), closed, "stud at {:?}", frame.base);
                decided[usize::from(closed)] += 1;
            }
        }
        assert!(
            decided[0] > 0 && decided[1] > 0,
            "the model has both open and closed covered studs: {decided:?}"
        );
    }
}
