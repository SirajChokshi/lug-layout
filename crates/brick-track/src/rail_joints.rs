use brick_ldraw::exact_tree::{is_stud_primitive, FloatMatrix, PlacementTree};
use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::trig::{atan2, cos, planar_length, sin};
use brick_math::units::STUD_LDU;
use brick_math::zeta16::{find_representation, to_studs};

const STEP: f64 = std::f64::consts::PI / 8.0;
const ROOT: usize = 0;
const Y_AXIS: usize = 4;
const FLAT: f64 = 1e-9;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailProfile {
    pub inner: f64,
    pub outer: f64,
}

#[derive(Clone, Debug, Default)]
pub struct RailBands {
    pub profiles: Vec<RailProfile>,
    pub subplacements: crate::subplacements::SubplacementMode,
}

impl RailBands {
    fn spacing(&self) -> Option<(f64, f64)> {
        let least = self
            .profiles
            .iter()
            .map(|p| 2.0 * p.inner)
            .reduce(f64::min)?;
        let most = self
            .profiles
            .iter()
            .map(|p| 2.0 * p.outer)
            .reduce(f64::max)?;
        Some((least, most))
    }

    fn head_width(&self) -> f64 {
        self.profiles
            .iter()
            .map(|p| p.outer - p.inner)
            .fold(0.0, f64::max)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plan {
    pub x: f64,
    pub z: f64,
}

impl Plan {
    fn of(x: f64, z: f64) -> Plan {
        Plan { x, z }
    }

    fn plus(self, other: Plan) -> Plan {
        Plan::of(self.x + other.x, self.z + other.z)
    }

    fn minus(self, other: Plan) -> Plan {
        Plan::of(self.x - other.x, self.z - other.z)
    }

    fn times(self, factor: f64) -> Plan {
        Plan::of(self.x * factor, self.z * factor)
    }

    fn dot(self, other: Plan) -> f64 {
        self.x * other.x + self.z * other.z
    }

    fn cross(self, other: Plan) -> f64 {
        self.x * other.z - self.z * other.x
    }

    fn length(self) -> f64 {
        planar_length(self.x, self.z)
    }

    fn unit(self) -> Plan {
        self.times(1.0 / self.length())
    }

    fn turned(self, radians: f64) -> Plan {
        let (sine, cosine) = (sin(radians), cos(radians));
        Plan::of(
            self.x * cosine - self.z * sine,
            self.x * sine + self.z * cosine,
        )
    }
}

#[derive(Clone, Debug)]
pub struct RailJoint {
    pub at: Plan,
    pub outward: Plan,
    pub residual: f64,
    pub heading_residual: f64,
    pub face: [Plan; 2],
}

#[derive(Clone, Debug)]
pub struct RailCurve {
    pub centre: Plan,
    pub radius_studs: i64,
    pub turn: i64,
    pub entry: RailJoint,
    pub exit: RailJoint,
    pub rail_top_y: f64,
    pub heads: [[f64; 2]; 2],
    pub rail_colors: [Option<u32>; 2],
}

struct Vertex {
    at: Plan,
    y: f64,
    bound: f64,
}

struct Face {
    at: Plan,
    along: Plan,
    vertices: Vec<Vertex>,
    bound: f64,
    top: f64,
}

struct Rail {
    middle: Plan,
    vertices: Vec<Vertex>,
    faces: Vec<Face>,
    top: f64,
    color: Option<u32>,
}

fn components(tree: &PlacementTree) -> Vec<Option<usize>> {
    let mut studded = vec![false; tree.nodes.len()];
    for (index, node) in tree.nodes.iter().enumerate() {
        if !is_stud_primitive(&node.file) || node.float_world[Y_AXIS] >= 0.0 {
            continue;
        }
        let mut at = Some(index);
        while let Some(current) = at {
            if studded[current] {
                break;
            }
            studded[current] = true;
            at = tree.nodes[current].parent;
        }
    }
    let mut siblings = vec![0usize; tree.nodes.len()];
    for (index, node) in tree.nodes.iter().enumerate() {
        if let Some(parent) = node.parent {
            if studded[index] {
                siblings[parent] += 1;
            }
        }
    }
    (0..tree.nodes.len())
        .map(|start| {
            let mut node = start;
            if is_stud_primitive(&tree.nodes[node].file) {
                if let Some(parent) = tree.nodes[node].parent {
                    if parent != ROOT {
                        node = parent;
                    }
                }
            }
            loop {
                let parent = tree.nodes[node].parent?;
                if siblings[parent] >= 2 || parent == ROOT {
                    return (tree.nodes[node].depth > 0).then_some(node);
                }
                node = parent;
            }
        })
        .collect()
}

fn plan_bound(
    world: &FloatMatrix,
    units: [f64; 3],
    matrix_units: &[f64; 12],
    local: [f64; 3],
) -> f64 {
    let spread = |row: usize| {
        (0..3)
            .map(|k| {
                world[row * 3 + k].abs() * units[k] + matrix_units[row * 3 + k] * local[k].abs()
            })
            .sum::<f64>()
            + matrix_units[9 + row]
    };
    (spread(0).max(spread(2)) / 2.0).max(IDENTIFY_ACCEPTED_LDU)
}

fn node_bound(tree: &PlacementTree, node: usize) -> [f64; 12] {
    let mut total = [0.0; 12];
    let mut at = Some(node);
    while let Some(index) = at {
        let current = &tree.nodes[index];
        for (sum, unit) in total.iter_mut().zip(current.local_units) {
            *sum += unit;
        }
        at = current.parent;
    }
    total
}

fn vertex(tree: &PlacementTree, polygon: usize, index: usize, units: &[f64; 12]) -> Vertex {
    let face = &tree.polygons[polygon];
    let world = &tree.nodes[face.node].float_world;
    let local = &face.local[index];
    let lx = local[0].to_f64();
    let ly = local[1].to_f64();
    let lz = local[2].to_f64();
    let point = [
        world[0] * lx + world[1] * ly + world[2] * lz + world[9],
        world[3] * lx + world[4] * ly + world[5] * lz + world[10],
        world[6] * lx + world[7] * ly + world[8] * lz + world[11],
    ];
    Vertex {
        at: Plan::of(point[0], point[2]),
        y: point[1],
        bound: plan_bound(world, face.local_units[index], units, [lx, ly, lz]),
    }
}

fn vertical(vertices: &[Vertex]) -> Option<(Plan, Plan)> {
    let first = vertices.first()?.at;
    let low = vertices.iter().map(|v| v.y).fold(f64::INFINITY, f64::min);
    let high = vertices
        .iter()
        .map(|v| v.y)
        .fold(f64::NEG_INFINITY, f64::max);
    if high - low <= FLAT {
        return None;
    }
    let far = vertices
        .iter()
        .map(|v| v.at)
        .max_by(|a, b| a.minus(first).length().total_cmp(&b.minus(first).length()))?;
    let span = far.minus(first);
    if span.length() <= FLAT {
        return None;
    }
    let along = span.unit();
    let bound = vertices.iter().map(|v| v.bound).fold(0.0, f64::max);
    vertices
        .iter()
        .all(|v| v.at.minus(first).cross(along).abs() <= bound + FLAT)
        .then_some((first, along))
}

fn rail(tree: &PlacementTree, polygons: &[usize], middle: Plan) -> Option<Rail> {
    let mut vertices = Vec::new();
    let mut faces = Vec::new();
    let mut colors: Vec<(f64, Option<u32>)> = Vec::new();
    for &index in polygons {
        let polygon = &tree.polygons[index];
        let units = node_bound(tree, polygon.node);
        let points: Vec<Vertex> = (0..polygon.local.len())
            .map(|k| vertex(tree, index, k, &units))
            .collect();
        let top = points.iter().map(|v| v.y).fold(f64::INFINITY, f64::min);
        colors.push((top, polygon.color));
        if let Some((at, along)) = vertical(&points) {
            let bound = points.iter().map(|v| v.bound).fold(0.0, f64::max);
            faces.push(Face {
                at,
                along,
                vertices: points
                    .iter()
                    .map(|v| Vertex {
                        at: v.at,
                        y: v.y,
                        bound: v.bound,
                    })
                    .collect(),
                bound,
                top,
            });
        }
        vertices.extend(points);
    }
    let top = vertices.iter().map(|v| v.y).fold(f64::INFINITY, f64::min);
    if !top.is_finite() {
        return None;
    }
    let color = colors
        .iter()
        .filter(|(y, _)| *y <= top + FLAT)
        .map(|(_, color)| *color)
        .next()
        .flatten();
    Some(Rail {
        middle,
        vertices,
        faces,
        top,
        color,
    })
}

fn underside_connectors(tree: &PlacementTree) -> Vec<(usize, Plan, f64)> {
    let owners = components(tree);
    tree.nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| is_stud_primitive(&node.file) && node.float_world[Y_AXIS] < 0.0)
        .filter_map(|(index, node)| {
            let owner = owners[index]?;
            let world = &node.float_world;
            Some((owner, Plan::of(world[9], world[11]), world[10]))
        })
        .collect()
}

fn stud_height(tree: &PlacementTree) -> f64 {
    let mut height = 0.0f64;
    for polygon in &tree.polygons {
        let node = &tree.nodes[polygon.node];
        if !is_stud_primitive(&node.file) {
            continue;
        }
        let ys = polygon.local.iter().map(|local| local[1].to_f64());
        let low = ys.clone().fold(f64::INFINITY, f64::min);
        let high = ys.fold(f64::NEG_INFINITY, f64::max);
        if high > low {
            height = height.max((high - low) * node.float_world[Y_AXIS].abs());
        }
    }
    height
}

fn rail_carriers(tree: &PlacementTree) -> Vec<(usize, Plan)> {
    let connectors = underside_connectors(tree);
    let highest = connectors.iter().map(|c| c.2).fold(f64::INFINITY, f64::min);
    let level = highest + stud_height(tree);
    let mut owners: Vec<usize> = connectors
        .iter()
        .filter(|c| c.2 <= level)
        .map(|c| c.0)
        .collect();
    owners.sort_unstable();
    owners.dedup();
    let mut middles: Vec<(usize, Plan)> = Vec::new();
    for owner in owners {
        let own: Vec<Plan> = connectors
            .iter()
            .filter(|c| c.0 == owner && c.2 <= level)
            .map(|c| c.1)
            .collect();
        let centroid = own
            .iter()
            .fold(Plan::of(0.0, 0.0), |sum, p| sum.plus(*p))
            .times(1.0 / own.len() as f64);
        middles.push((owner, centroid));
    }
    middles
}

fn rails(tree: &PlacementTree, bands: &RailBands) -> Option<[Rail; 2]> {
    let middles = rail_carriers(tree);
    let (least, most) = bands.spacing()?;
    let mut best: Option<(f64, usize, usize)> = None;
    for (i, a) in middles.iter().enumerate() {
        for b in &middles[i + 1..] {
            let gap = a.1.minus(b.1).length();
            if gap > least && gap < most && best.is_none_or(|known| gap > known.0) {
                best = Some((gap, a.0, b.0));
            }
        }
    }
    let (_, a, b) = best?;
    let middle = |owner: usize| middles.iter().find(|m| m.0 == owner).map(|m| m.1);
    let owners = components(tree);
    let mut owned_a = Vec::new();
    let mut owned_b = Vec::new();
    for (index, polygon) in tree.polygons.iter().enumerate() {
        match owners[polygon.node] {
            Some(owner) if owner == a => owned_a.push(index),
            Some(owner) if owner == b => owned_b.push(index),
            _ => {}
        }
    }
    let pair = [
        rail(tree, &owned_a, middle(a)?)?,
        rail(tree, &owned_b, middle(b)?)?,
    ];
    Some(pair)
}

struct Bisector {
    middle: Plan,
    inward: Plan,
    tangent: Plan,
}

fn span_along(rail: &Rail, origin: Plan, axis: Plan) -> f64 {
    let along: Vec<f64> = rail
        .vertices
        .iter()
        .map(|v| v.at.minus(origin).dot(axis))
        .collect();
    along.iter().copied().fold(f64::NEG_INFINITY, f64::max)
        - along.iter().copied().fold(f64::INFINITY, f64::min)
}

fn bisector(pair: &mut [Rail; 2]) -> Option<Bisector> {
    let middle = pair[0].middle.plus(pair[1].middle).times(0.5);
    let across = pair[0].middle.minus(pair[1].middle).unit();
    let tangent = Plan::of(across.z, -across.x);
    let spans = [
        span_along(&pair[0], middle, tangent),
        span_along(&pair[1], middle, tangent),
    ];
    if (spans[0] - spans[1]).abs() <= IDENTIFY_ACCEPTED_LDU {
        let centre = end_centre(&pair[0], middle, tangent)?;
        let inward = centre.minus(middle).unit();
        if pair[1].middle.minus(centre).length() < pair[0].middle.minus(centre).length() {
            pair.swap(0, 1);
        }
        return Some(Bisector {
            middle,
            inward,
            tangent: Plan::of(inward.z, -inward.x),
        });
    }
    if spans[1] < spans[0] {
        pair.swap(0, 1);
    }
    let inward = pair[0].middle.minus(middle).unit();
    Some(Bisector {
        middle,
        inward,
        tangent: Plan::of(inward.z, -inward.x),
    })
}

fn end_centre(rail: &Rail, middle: Plan, tangent: Plan) -> Option<Plan> {
    let across = Plan::of(tangent.z, -tangent.x);
    let end = |side: f64| {
        let outward = tangent.times(side);
        rail.faces
            .iter()
            .filter(|face| {
                face.top <= rail.top + FLAT
                    && face.along.dot(outward).abs() <= face.along.dot(across).abs()
            })
            .max_by(|a, b| {
                a.at.minus(middle)
                    .dot(outward)
                    .total_cmp(&b.at.minus(middle).dot(outward))
            })
    };
    let (one, two) = (end(-1.0)?, end(1.0)?);
    let denominator = one.along.cross(two.along);
    if denominator.abs() <= FLAT {
        return None;
    }
    let t = two.at.minus(one.at).cross(two.along) / denominator;
    Some(one.at.plus(one.along.times(t)))
}

fn head_depth(rail: &Rail, bisector: &Bisector, width: f64) -> f64 {
    rail.faces
        .iter()
        .filter(|face| {
            face.at.minus(bisector.middle).dot(bisector.tangent).abs() <= width
                && face.along.dot(bisector.tangent).abs() >= face.along.dot(bisector.inward).abs()
        })
        .map(|face| face.top - rail.top)
        .filter(|step| *step > FLAT)
        .fold(f64::INFINITY, f64::min)
}

fn terminal<'a>(
    rail: &'a Rail,
    bisector: &Bisector,
    side: f64,
    width: f64,
    depth: f64,
) -> Option<&'a Face> {
    let outward = bisector.tangent.times(side);
    rail.faces
        .iter()
        .filter(|face| {
            let reach = face.at.minus(bisector.middle).dot(outward);
            if reach <= width || face.top > rail.top + depth {
                return false;
            }
            if face.along.dot(outward).abs() > face.along.dot(bisector.inward).abs() {
                return false;
            }
            let normal = Plan::of(face.along.z, -face.along.x);
            let normal = if normal.dot(outward) < 0.0 {
                normal.times(-1.0)
            } else {
                normal
            };
            let beyond = rail
                .vertices
                .iter()
                .map(|v| v.at.minus(face.at).dot(normal) - v.bound)
                .fold(f64::NEG_INFINITY, f64::max);
            beyond <= face.bound
        })
        .max_by(|a, b| {
            let ra = a.at.minus(bisector.middle).dot(outward);
            let rb = b.at.minus(bisector.middle).dot(outward);
            (ra - a.bound).total_cmp(&(rb - b.bound))
        })
}

fn centre_on(bisector: &Bisector, face: &Face) -> Option<f64> {
    let denominator = bisector.inward.cross(face.along);
    if denominator.abs() <= FLAT {
        return None;
    }
    Some(face.at.minus(bisector.middle).cross(face.along) / denominator)
}

fn end_head(rail: &Rail, centre: Plan, radius: f64, bisector: &Bisector) -> Option<[f64; 2]> {
    let top: Vec<&Vertex> = rail
        .vertices
        .iter()
        .filter(|v| v.y <= rail.top + FLAT)
        .collect();
    let reach = |v: &Vertex| v.at.minus(bisector.middle).dot(bisector.tangent).abs();
    let nearest = top.iter().map(|v| reach(v)).fold(f64::INFINITY, f64::min);
    let across: Vec<f64> = top
        .iter()
        .filter(|v| reach(v) <= nearest + v.bound)
        .map(|v| radius - v.at.minus(centre).length())
        .collect();
    if across.is_empty() {
        return None;
    }
    Some([
        across.iter().copied().fold(f64::INFINITY, f64::min),
        across.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    ])
}

fn identified(at: Plan) -> Option<Plan> {
    let stud = f64::from(STUD_LDU);
    let found = find_representation(at.x / stud, at.z / stud, IDENTIFY_ACCEPTED_LDU / stud)?;
    let exact = to_studs(&found.coefficients);
    let exact = Plan::of(exact.x * stud, exact.z * stud);
    ((exact.x - at.x).abs() <= IDENTIFY_ACCEPTED_LDU
        && (exact.z - at.z).abs() <= IDENTIFY_ACCEPTED_LDU)
        .then_some(exact)
}

fn several_rail_pairs<L: brick_ldraw::Library>(
    trees: &mut brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    tree: &PlacementTree,
    bands: &RailBands,
) -> bool {
    let mut known: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
    let mut pairs = 0;
    for node in tree.nodes.iter().skip(1) {
        if node.parent != Some(ROOT) {
            continue;
        }
        let curve = *known
            .entry(node.file.clone())
            .or_insert_with(|| rail_curve_of(trees, &node.file, bands).is_some());
        if curve {
            pairs += 1;
            if pairs > 1 {
                return true;
            }
        }
    }
    false
}

pub fn rail_curve(tree: &PlacementTree, bands: &RailBands) -> Option<RailCurve> {
    if tree.nodes.is_empty() || tree.nodes[ROOT].depth != 0 {
        return None;
    }
    let mut pair = rails(tree, bands)?;
    let bisector = bisector(&mut pair)?;
    let width = bands.head_width();
    let mut faces: Vec<(f64, &Face)> = Vec::new();
    for rail in &pair {
        let depth = head_depth(rail, &bisector, width);
        for side in [-1.0, 1.0] {
            faces.push((side, terminal(rail, &bisector, side, width, depth)?));
        }
    }
    let inner = &pair[0];
    let depth = head_depth(inner, &bisector, width);
    let entry_face = terminal(inner, &bisector, -1.0, width, depth)?;
    let exit_face = terminal(inner, &bisector, 1.0, width, depth)?;
    let measured_centre = bisector
        .middle
        .plus(bisector.inward.times(centre_on(&bisector, entry_face)?));
    let exit_centre = bisector
        .middle
        .plus(bisector.inward.times(centre_on(&bisector, exit_face)?));
    if (measured_centre.x - exit_centre.x).abs() > IDENTIFY_ACCEPTED_LDU
        || (measured_centre.z - exit_centre.z).abs() > IDENTIFY_ACCEPTED_LDU
    {
        return None;
    }
    let centre = identified(measured_centre)?;
    let stud = f64::from(STUD_LDU);
    let measured_radius = measured_centre.minus(bisector.middle).dot(bisector.inward);
    let radius_studs = (measured_radius / stud).round() as i64;
    if radius_studs <= 0 {
        return None;
    }
    let radius = radius_studs as f64 * stud;
    if (measured_radius - radius).abs() > IDENTIFY_ACCEPTED_LDU {
        return None;
    }
    let measured_end = |face: &Face| {
        let toward = face.at.minus(measured_centre);
        let radial = face.along.times(toward.dot(face.along).signum());
        measured_centre.plus(radial.times(measured_radius))
    };
    let joint = |face: &Face, side: f64| -> Option<RailJoint> {
        let measured = measured_end(face);
        let radial = bisector.inward.times(-1.0).turned(side * STEP / 2.0);
        let at = centre.plus(radial.times(radius));
        if (at.x - measured.x).abs() > IDENTIFY_ACCEPTED_LDU
            || (at.z - measured.z).abs() > IDENTIFY_ACCEPTED_LDU
        {
            return None;
        }
        let radial = at.minus(centre);
        if (radial.length() - radius).abs() > IDENTIFY_ACCEPTED_LDU {
            return None;
        }
        let outward = radial.unit().turned(side * std::f64::consts::FRAC_PI_2);
        let across = Plan::of(-outward.z, outward.x);
        let reach: Vec<f64> = faces
            .iter()
            .filter(|(on, _)| *on == side)
            .flat_map(|(_, end)| end.vertices.iter())
            .map(|v| v.at.minus(at).dot(across))
            .collect();
        let low = reach.iter().copied().fold(f64::INFINITY, f64::min);
        let high = reach.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if !low.is_finite() {
            return None;
        }
        let measured_outward = face
            .along
            .times(face.at.minus(measured_centre).dot(face.along).signum());
        let measured_outward = Plan::of(measured_outward.z, -measured_outward.x);
        let measured_outward = if measured_outward.dot(outward) < 0.0 {
            measured_outward.times(-1.0)
        } else {
            measured_outward
        };
        Some(RailJoint {
            at,
            outward,
            residual: (at.x - measured.x).abs().max((at.z - measured.z).abs()),
            heading_residual: atan2(
                outward.cross(measured_outward),
                outward.dot(measured_outward),
            )
            .abs(),
            face: [at.plus(across.times(low)), at.plus(across.times(high))],
        })
    };
    let mut ends = [joint(entry_face, -1.0)?, joint(exit_face, 1.0)?];
    for side in [-1.0, 1.0] {
        let end = if side < 0.0 { ends[0].at } else { ends[1].at };
        let radial = end.minus(centre).unit();
        let on_joint = faces.iter().any(|(at, face)| {
            *at == side
                && face.vertices.iter().all(|v| {
                    let off = v.at.minus(centre).cross(radial).abs();
                    off <= IDENTIFY_ACCEPTED_LDU
                })
        });
        if !on_joint {
            return None;
        }
    }
    if ends[1].at.x < ends[0].at.x || (ends[1].at.x == ends[0].at.x && ends[1].at.z < ends[0].at.z)
    {
        ends.swap(0, 1);
    }
    let entry_inward = ends[0].outward.times(-1.0);
    let exit_travel = ends[1].outward;
    let swing = atan2(
        entry_inward.cross(exit_travel),
        entry_inward.dot(exit_travel),
    );
    let turn = (swing / STEP).round() as i64;
    if turn.abs() != 1 {
        return None;
    }
    let swung = entry_inward.turned(turn as f64 * STEP);
    let drift = swung.minus(exit_travel).times(radius);
    if drift.x.abs() > IDENTIFY_ACCEPTED_LDU || drift.z.abs() > IDENTIFY_ACCEPTED_LDU {
        return None;
    }
    let head_a = end_head(&pair[0], centre, radius, &bisector)?;
    let head_b = end_head(&pair[1], centre, radius, &bisector)?;
    Some(RailCurve {
        centre,
        radius_studs,
        turn,
        entry: ends[0].clone(),
        exit: ends[1].clone(),
        rail_top_y: pair[0].top.min(pair[1].top),
        heads: [head_a, head_b],
        rail_colors: [pair[0].color, pair[1].color],
    })
}

pub(crate) struct Segment {
    pub(crate) curve: RailCurve,
    pub(crate) world: FloatMatrix,
    pub(crate) node: usize,
}

fn placed_at(world: &FloatMatrix, at: Plan) -> Plan {
    Plan::of(
        world[0] * at.x + world[2] * at.z + world[9],
        world[6] * at.x + world[8] * at.z + world[11],
    )
}

fn placed_way(world: &FloatMatrix, way: Plan) -> Plan {
    Plan::of(
        world[0] * way.x + world[2] * way.z,
        world[6] * way.x + world[8] * way.z,
    )
}

fn level_world(world: &FloatMatrix) -> bool {
    world[1].abs() <= FLAT
        && world[3].abs() <= FLAT
        && world[5].abs() <= FLAT
        && world[7].abs() <= FLAT
        && (world[4] - 1.0).abs() <= FLAT
}

fn meet(a: Plan, b: Plan, bound: f64) -> bool {
    (a.x - b.x).abs() <= bound && (a.z - b.z).abs() <= bound
}

fn settle_subplacements<L: brick_ldraw::Library>(
    trees: &brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    tree: &PlacementTree,
    bands: &RailBands,
    segments: &mut [Segment],
) {
    let official = trees.source(&tree.nodes[ROOT].file).is_some_and(|source| {
        crate::subplacements::official(brick_ldraw::ldraw::header_of(source).ldraw_org.as_deref())
    });
    crate::subplacements::identify_chain(tree, &bands.subplacements, segments, official);
}

fn chained<L: brick_ldraw::Library>(
    trees: &mut brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    tree: &PlacementTree,
    bands: &RailBands,
) -> Option<RailCurve> {
    let mut segments = Vec::new();
    let mut known: std::collections::HashMap<String, Option<RailCurve>> =
        std::collections::HashMap::new();
    for (index, node) in tree.nodes.iter().enumerate().skip(1) {
        if node.parent != Some(ROOT) || !level_world(&node.float_world) {
            continue;
        }
        let curve = known
            .entry(node.file.clone())
            .or_insert_with(|| rail_curve_of(trees, &node.file, bands))
            .clone();
        if let Some(curve) = curve {
            segments.push(Segment {
                curve,
                world: node.float_world,
                node: index,
            });
        }
    }
    if segments.len() < 2 {
        return None;
    }
    settle_subplacements(trees, tree, bands, &mut segments);
    let ends = |segment: &Segment| {
        [
            placed_at(&segment.world, segment.curve.entry.at),
            placed_at(&segment.world, segment.curve.exit.at),
        ]
    };
    let mut links: Vec<Vec<(usize, usize, usize)>> = vec![Vec::new(); segments.len()];
    for i in 0..segments.len() {
        for j in i + 1..segments.len() {
            for (ei, a) in ends(&segments[i]).into_iter().enumerate() {
                for (ej, b) in ends(&segments[j]).into_iter().enumerate() {
                    if meet(a, b, IDENTIFY_ACCEPTED_LDU) {
                        links[i].push((j, ei, ej));
                        links[j].push((i, ej, ei));
                    }
                }
            }
        }
    }
    if links.iter().any(|link| link.len() > 2) {
        return None;
    }
    let start = links.iter().position(|link| link.len() == 1)?;
    let mut order = vec![(start, 1 - links[start][0].1)];
    let mut previous = usize::MAX;
    let mut current = start;
    let mut leaving = links[start][0].1;
    while let Some(&(next, _, arrives)) = links[current].iter().find(|link| link.0 != previous) {
        if order.iter().any(|&(seen, _)| seen == next) {
            return None;
        }
        order.push((next, arrives));
        previous = current;
        current = next;
        leaving = 1 - arrives;
    }
    if order.len() != segments.len() {
        return None;
    }
    let first = &segments[order[0].0];
    let radius_studs = first.curve.radius_studs;
    if segments
        .iter()
        .any(|segment| segment.curve.radius_studs != radius_studs)
    {
        return None;
    }
    let centre = identified(placed_at(&first.world, first.curve.centre))?;
    let joint_of = |segment: &Segment, end: usize| {
        if end == 0 {
            segment.curve.entry.clone()
        } else {
            segment.curve.exit.clone()
        }
    };
    let outer_start = joint_of(first, order[0].1);
    let measured_start = placed_at(&first.world, outer_start.at);
    let start_at = identified(measured_start)?;
    let mut turn = 0i64;
    let mut heading = placed_way(&first.world, outer_start.outward).times(-1.0);
    for &(index, arrives) in &order {
        let segment = &segments[index];
        let arrive = joint_of(segment, arrives);
        let leave = joint_of(segment, 1 - arrives);
        let into = placed_way(&segment.world, arrive.outward).times(-1.0);
        let out = placed_way(&segment.world, leave.outward);
        let swing = atan2(into.cross(out), into.dot(out));
        turn += (swing / STEP).round() as i64;
        heading = out;
    }
    let last = &segments[order[order.len() - 1].0];
    let outer_end = joint_of(last, leaving);
    let measured_end = placed_at(&last.world, outer_end.at);
    let start_radial = start_at.minus(centre);
    let end_radial = start_radial.turned(turn as f64 * STEP);
    let end_at = centre.plus(end_radial);
    if !meet(end_at, measured_end, IDENTIFY_ACCEPTED_LDU) {
        crate::subplacements::refuse_far_end(&tree.nodes[ROOT].file, end_at, measured_end);
        return None;
    }
    let inward = start_radial.unit().turned(std::f64::consts::FRAC_PI_2);
    let inward = if inward.dot(placed_way(&first.world, outer_start.outward).times(-1.0)) < 0.0 {
        inward.times(-1.0)
    } else {
        inward
    };
    let end_outward = end_radial.unit().turned(if turn > 0 {
        std::f64::consts::FRAC_PI_2
    } else {
        -std::f64::consts::FRAC_PI_2
    });
    let end_outward = if end_outward.dot(heading) < 0.0 {
        end_outward.times(-1.0)
    } else {
        end_outward
    };
    let carry = |joint: &RailJoint, segment: &Segment, at: Plan, outward: Plan, measured: Plan| {
        let face = joint.face.map(|corner| {
            let offset = placed_at(&segment.world, corner).minus(measured);
            at.plus(offset)
        });
        RailJoint {
            at,
            outward,
            residual: joint.residual,
            heading_residual: joint.heading_residual,
            face,
        }
    };
    let mut entry = carry(
        &outer_start,
        first,
        start_at,
        inward.times(-1.0),
        measured_start,
    );
    let mut exit = carry(&outer_end, last, end_at, end_outward, measured_end);
    if exit.at.x < entry.at.x || (exit.at.x == entry.at.x && exit.at.z < entry.at.z) {
        std::mem::swap(&mut entry, &mut exit);
        turn = -turn;
    }
    Some(RailCurve {
        centre,
        radius_studs,
        turn,
        entry,
        exit,
        rail_top_y: first.curve.rail_top_y,
        heads: first.curve.heads,
        rail_colors: first.curve.rail_colors,
    })
}

pub fn rail_straight(tree: &PlacementTree, bands: &RailBands) -> Option<RailCurve> {
    if tree.nodes.is_empty() || tree.nodes[ROOT].depth != 0 {
        return None;
    }
    let pair = rails(tree, bands)?;
    let middle = pair[0].middle.plus(pair[1].middle).times(0.5);
    let across = pair[0].middle.minus(pair[1].middle).unit();
    let tangent = Plan::of(across.z, -across.x);
    let spans = [
        span_along(&pair[0], middle, tangent),
        span_along(&pair[1], middle, tangent),
    ];
    if (spans[0] - spans[1]).abs() > IDENTIFY_ACCEPTED_LDU {
        return None;
    }
    let bisector = Bisector {
        middle,
        inward: across,
        tangent,
    };
    let width = bands.head_width();
    let end_of = |side: f64| -> Option<RailJoint> {
        let outward = tangent.times(side);
        let mut ends = Vec::new();
        for rail in &pair {
            let depth = head_depth(rail, &bisector, width);
            ends.push(terminal(rail, &bisector, side, width, depth)?);
        }
        let (one, two) = (ends[0], ends[1]);
        let centre = |face: &Face| {
            let n = face.vertices.len() as f64;
            face.vertices
                .iter()
                .fold(Plan::of(0.0, 0.0), |sum, v| sum.plus(v.at))
                .times(1.0 / n)
        };
        let (a, b) = (centre(one), centre(two));
        let measured = a.plus(b).times(0.5);
        let measured = measured.plus(across.times(middle.minus(measured).dot(across)));
        let at = identified(measured)?;
        let reach: Vec<f64> = [one, two]
            .iter()
            .flat_map(|end| end.vertices.iter())
            .map(|v| v.at.minus(at).dot(across))
            .collect();
        let low = reach.iter().copied().fold(f64::INFINITY, f64::min);
        let high = reach.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if !low.is_finite() {
            return None;
        }
        let on_joint = [one, two].iter().all(|face| {
            face.vertices
                .iter()
                .all(|v| v.at.minus(at).dot(outward).abs() <= IDENTIFY_ACCEPTED_LDU + v.bound)
        });
        if !on_joint {
            return None;
        }
        let measured_outward = Plan::of(one.along.z, -one.along.x);
        let measured_outward = if measured_outward.dot(outward) < 0.0 {
            measured_outward.times(-1.0)
        } else {
            measured_outward
        };
        Some(RailJoint {
            at,
            outward,
            residual: (at.x - measured.x).abs().max((at.z - measured.z).abs()),
            heading_residual: atan2(
                outward.cross(measured_outward),
                outward.dot(measured_outward),
            )
            .abs(),
            face: [at.plus(across.times(low)), at.plus(across.times(high))],
        })
    };
    let mut ends = [end_of(-1.0)?, end_of(1.0)?];
    if ends[1].at.x < ends[0].at.x || (ends[1].at.x == ends[0].at.x && ends[1].at.z < ends[0].at.z)
    {
        ends.swap(0, 1);
    }
    let length = ends[1].at.minus(ends[0].at);
    let stud = f64::from(STUD_LDU);
    let studs = (length.length() / stud).round() as i64;
    if studs <= 0 {
        return None;
    }
    let along = length.unit();
    let exact = ends[0].at.plus(along.times(studs as f64 * stud));
    if (exact.x - ends[1].at.x).abs() > 2.0 * IDENTIFY_ACCEPTED_LDU
        || (exact.z - ends[1].at.z).abs() > 2.0 * IDENTIFY_ACCEPTED_LDU
    {
        return None;
    }
    ends[1].at = exact;
    if along.cross(ends[0].outward.times(-1.0)).abs() * length.length() > IDENTIFY_ACCEPTED_LDU {
        return None;
    }
    let head = |rail: &Rail| -> Option<[f64; 2]> {
        let top: Vec<&Vertex> = rail
            .vertices
            .iter()
            .filter(|v| v.y <= rail.top + FLAT)
            .collect();
        let reach = |v: &Vertex| v.at.minus(middle).dot(tangent).abs();
        let nearest = top.iter().map(|v| reach(v)).fold(f64::INFINITY, f64::min);
        let across_head: Vec<f64> = top
            .iter()
            .filter(|v| reach(v) <= nearest + v.bound)
            .map(|v| v.at.minus(middle).dot(across))
            .collect();
        if across_head.is_empty() {
            return None;
        }
        Some([
            across_head.iter().copied().fold(f64::INFINITY, f64::min),
            across_head
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max),
        ])
    };
    let heads = [head(&pair[0])?, head(&pair[1])?];
    Some(RailCurve {
        centre: middle,
        radius_studs: 0,
        turn: 0,
        entry: ends[0].clone(),
        exit: ends[1].clone(),
        rail_top_y: pair[0].top.min(pair[1].top),
        heads,
        rail_colors: [pair[0].color, pair[1].color],
    })
}

pub fn rail_straight_of<L: brick_ldraw::Library>(
    trees: &mut brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    part: &str,
    bands: &RailBands,
) -> Option<RailCurve> {
    let part = part.strip_suffix(".dat").unwrap_or(part);
    let tree = trees.placement_tree(part, false).ok()?;
    rail_straight(&tree, bands)
}

pub fn loose_rail_of<L: brick_ldraw::Library>(
    trees: &mut brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    part: &str,
    bands: &RailBands,
) -> bool {
    let part = part.strip_suffix(".dat").unwrap_or(part);
    let Ok(tree) = trees.placement_tree(part, false) else {
        return false;
    };
    let connectors = underside_connectors(&tree);
    let Some(first) = connectors.first() else {
        return false;
    };
    let owner = |connector: &(usize, Plan, f64)| {
        if tree.nodes[connector.0].parent == Some(ROOT)
            && is_stud_primitive(&tree.nodes[connector.0].file)
        {
            ROOT
        } else {
            connector.0
        }
    };
    let upward = tree
        .nodes
        .iter()
        .any(|node| is_stud_primitive(&node.file) && node.float_world[Y_AXIS] > 0.0);
    !upward
        && connectors
            .iter()
            .all(|connector| owner(connector) == owner(first))
        && carries_one_head(&tree, &connectors, bands)
}

fn carries_one_head(
    tree: &PlacementTree,
    connectors: &[(usize, Plan, f64)],
    bands: &RailBands,
) -> bool {
    let body: Vec<&brick_ldraw::exact_tree::TreePolygon> = tree
        .polygons
        .iter()
        .filter(|polygon| !is_stud_primitive(&tree.nodes[polygon.node].file))
        .collect();
    let top = body
        .iter()
        .flat_map(|polygon| polygon.vertices.iter().map(|vertex| vertex[1].to_f64()))
        .fold(f64::INFINITY, f64::min);
    if !top.is_finite() || top.abs() > IDENTIFY_ACCEPTED_LDU {
        return false;
    }
    if connectors.iter().any(|connector| {
        let depth = connector.2 - top;
        depth <= 0.0 || depth > f64::from(brick_math::units::BRICK_LDU) + IDENTIFY_ACCEPTED_LDU
    }) {
        return false;
    }
    let mut head: Vec<Plan> = Vec::new();
    let mut edges: Vec<(Plan, Plan)> = Vec::new();
    for polygon in &body {
        let count = polygon.vertices.len();
        for index in 0..count {
            let a = &polygon.vertices[index];
            let b = &polygon.vertices[(index + 1) % count];
            let near = |v: &brick_ldraw::exact_tree::ExactPoint| v[1].to_f64() - top <= 1.0;
            if !near(a) {
                continue;
            }
            let pa = Plan::of(a[0].to_f64(), a[2].to_f64());
            head.push(pa);
            let pb = Plan::of(b[0].to_f64(), b[2].to_f64());
            let edge = pb.minus(pa);
            if near(b) && edge.length() > FLAT {
                edges.push((pa.plus(pb).times(0.5), edge));
            }
        }
    }
    if edges.is_empty() {
        return false;
    }
    let width_of = |axis: Plan, origin: Plan| {
        let values = head.iter().map(|at| at.minus(origin).dot(axis));
        let low = values.clone().fold(f64::INFINITY, f64::min);
        let high = values.fold(f64::NEG_INFINITY, f64::max);
        let mid = (low + high) / 2.0;
        let off = connectors
            .iter()
            .map(|c| (c.1.minus(origin).dot(axis) - mid).abs())
            .fold(0.0, f64::max);
        (high - low, off)
    };
    let origin = edges[0].0;
    let straight = edges
        .iter()
        .map(|(_, edge)| {
            let along = edge.unit();
            width_of(Plan::of(-along.z, along.x), origin)
        })
        .min_by(|a, b| a.0.total_cmp(&b.0));
    let mut measures: Vec<(f64, f64)> = straight.into_iter().collect();
    let step = (edges.len() / 16).max(1);
    let samples: Vec<(Plan, Plan)> = edges.iter().copied().step_by(step).collect();
    let mut curved: Option<(f64, f64)> = None;
    for (index, (a, ea)) in samples.iter().enumerate() {
        for (b, eb) in &samples[index + 1..] {
            let na = Plan::of(-ea.z, ea.x);
            let nb = Plan::of(-eb.z, eb.x);
            let d = na.cross(nb);
            if d.abs() <= 0.05 * na.length() * nb.length() {
                continue;
            }
            let centre = a.plus(na.times(b.minus(*a).cross(nb) / d));
            let radii = head.iter().map(|at| at.minus(centre).length());
            let low = radii.clone().fold(f64::INFINITY, f64::min);
            let high = radii.fold(f64::NEG_INFINITY, f64::max);
            let mid = (low + high) / 2.0;
            let off = connectors
                .iter()
                .map(|c| (c.1.minus(centre).length() - mid).abs())
                .fold(0.0, f64::max);
            if curved.is_none_or(|(width, _)| high - low < width) {
                curved = Some((high - low, off));
            }
        }
    }
    measures.extend(curved);
    measures.iter().any(|(width, off)| {
        *width > FLAT
            && *off <= *width / 2.0
            && bands
                .profiles
                .iter()
                .any(|profile| (*width - (profile.outer - profile.inner)).abs() <= 1.0)
    })
}

pub fn rail_curve_of<L: brick_ldraw::Library>(
    trees: &mut brick_ldraw::exact_tree::TreeLibrary<'_, L>,
    part: &str,
    bands: &RailBands,
) -> Option<RailCurve> {
    let part = part.strip_suffix(".dat").unwrap_or(part);
    let tree = trees.placement_tree(part, false).ok()?;
    crate::subplacements::take_refusal(&tree.nodes[ROOT].file);
    let several = several_rail_pairs(trees, &tree, bands);
    if !several {
        if let Some(curve) = rail_curve(&tree, bands) {
            return Some(curve);
        }
    }
    let found = chained(trees, &tree, bands);
    if found.is_none() && several {
        crate::subplacements::refuse_chain(&tree.nodes[ROOT].file);
    }
    found
}
