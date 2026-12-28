use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use num_bigint::BigInt;

use crate::flatten::INHERIT_COLOR;
use crate::ldraw::parse_color;
use crate::library::Library;
use brick_math::exact::{Decimal, Exact, ExactRational};

pub type ExactPoint = [Exact; 3];
pub type ExactMatrix = [Exact; 12];
pub type FloatMatrix = [f64; 12];

const SUBFILE_NUMBERS: usize = 12;
const SUBFILE_HEADER_TOKENS: usize = SUBFILE_NUMBERS + 1;
const SEARCH_FOLDERS: [&str; 2] = ["parts", "p"];
const STUD_PREFIX: &str = "stud";
const PART_EXTENSION: &str = ".dat";
const FLOAT_IDENTITY: FloatMatrix = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];
const TOP_EDGE_VERTICES: usize = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TreeError {
    Missing(String),
    Malformed(String),
}

impl std::fmt::Display for TreeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TreeError::Missing(file) => write!(f, "{file} is not in the library"),
            TreeError::Malformed(reason) => write!(f, "{reason}"),
        }
    }
}

#[derive(Clone, Debug)]
pub struct PlacementNode {
    pub file: String,
    pub color: Option<u32>,
    pub parent: Option<usize>,
    pub depth: usize,
    pub local: ExactMatrix,
    pub local_units: [f64; 12],
    pub world: ExactMatrix,
    pub float_world: FloatMatrix,
}

#[derive(Clone, Debug)]
pub struct TreePolygon {
    pub node: usize,
    pub color: Option<u32>,
    pub local: Vec<ExactPoint>,
    pub local_units: Vec<[f64; 3]>,
    pub vertices: Vec<ExactPoint>,
}

#[derive(Clone, Debug, Default)]
pub struct PlacementTree {
    pub nodes: Vec<PlacementNode>,
    pub polygons: Vec<TreePolygon>,
}

impl PlacementTree {
    pub fn reposes(&self, other: &PlacementTree) -> bool {
        let placed = self.nodes.iter().zip(&other.nodes).skip(1);
        self.nodes.len() > 1
            && self.nodes.len() == other.nodes.len()
            && self.polygons.len() == other.polygons.len()
            && placed
                .clone()
                .all(|(own, theirs)| own.file == theirs.file && own.parent == theirs.parent)
            && placed.clone().any(|(own, theirs)| {
                own.local
                    .iter()
                    .zip(&theirs.local)
                    .any(|(a, b)| a.compare(b) != Ordering::Equal)
            })
    }
}

#[derive(Clone, Debug)]
pub struct PlanPoint {
    pub x: ExactRational,
    pub z: ExactRational,
}

#[derive(Clone, Debug)]
pub struct FlatPolygon {
    pub y: Exact,
    pub color: Option<u32>,
    pub outline: Vec<PlanPoint>,
    pub sloped: bool,
    pub node: usize,
}

#[derive(Clone, Debug)]
enum TreeLine {
    Polygon {
        color: Option<u32>,
        local: Vec<ExactPoint>,
        units: Vec<[f64; 3]>,
    },
    Subfile(Box<SubfileLine>),
}

#[derive(Clone, Debug)]
struct SubfileLine {
    color: Option<u32>,
    reference: String,
    local: ExactMatrix,
    units: [f64; 12],
    float: FloatMatrix,
}

pub fn normalized_reference(reference: &str) -> String {
    reference.trim().replace('\\', "/").to_lowercase()
}

pub fn is_stud_primitive(reference: &str) -> bool {
    let Some(rest) = reference
        .strip_prefix(STUD_PREFIX)
        .and_then(|rest| rest.strip_suffix(PART_EXTENSION))
    else {
        return false;
    };
    let digits = rest.strip_suffix('a').unwrap_or(rest);
    digits.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn printed_unit(token: &str) -> f64 {
    let Some(dot) = token.find('.') else {
        return 0.0;
    };
    let value: f64 = token.parse().unwrap_or(f64::NAN);
    if value == value.trunc() {
        return 0.0;
    }
    let digits = token.len() - dot - 1;
    format!("1e-{digits}").parse().unwrap_or(f64::NAN)
}

fn exact_token(token: &str) -> Result<Exact, TreeError> {
    Decimal::parse(token)
        .map(|decimal| decimal.exact())
        .ok_or_else(|| TreeError::Malformed(format!("{token} is not a decimal literal")))
}

fn float_token(token: &str) -> f64 {
    token.parse().unwrap_or(f64::NAN)
}

fn tokens_of(line: &str) -> Vec<&str> {
    line.split_whitespace().collect()
}

fn polygon_line(rest: &[&str], count: usize) -> Result<TreeLine, TreeError> {
    let numbers = rest.get(1..1 + count * 3).ok_or_else(|| {
        TreeError::Malformed(format!("a polygon line needs {} numbers", count * 3))
    })?;
    let mut local = Vec::with_capacity(count);
    let mut units = Vec::with_capacity(count);
    for vertex in numbers.chunks(3) {
        local.push([
            exact_token(vertex[0])?,
            exact_token(vertex[1])?,
            exact_token(vertex[2])?,
        ]);
        units.push([
            printed_unit(vertex[0]),
            printed_unit(vertex[1]),
            printed_unit(vertex[2]),
        ]);
    }
    Ok(TreeLine::Polygon {
        color: rest.first().and_then(|token| parse_color(token)),
        local,
        units,
    })
}

fn subfile_line(rest: &[&str]) -> Result<TreeLine, TreeError> {
    let numbers = &rest[1..SUBFILE_HEADER_TOKENS];
    let exact: Vec<Exact> = numbers
        .iter()
        .map(|token| exact_token(token))
        .collect::<Result<_, _>>()?;
    let reorder = |k: usize| if k < 9 { k + 3 } else { k - 9 };
    let local: ExactMatrix = std::array::from_fn(|k| exact[reorder(k)].clone());
    let units: [f64; 12] = std::array::from_fn(|k| printed_unit(numbers[reorder(k)]));
    let float: FloatMatrix = std::array::from_fn(|k| float_token(numbers[reorder(k)]));
    Ok(TreeLine::Subfile(Box::new(SubfileLine {
        color: rest.first().and_then(|token| parse_color(token)),
        reference: normalized_reference(&rest[SUBFILE_HEADER_TOKENS..].join(" ")),
        local,
        units,
        float,
    })))
}

fn tree_lines(source: &str) -> Result<Vec<TreeLine>, TreeError> {
    let mut lines = Vec::new();
    for raw in source.split('\n') {
        let tokens = tokens_of(raw.strip_suffix('\r').unwrap_or(raw));
        let Some((&kind, rest)) = tokens.split_first() else {
            continue;
        };
        match kind {
            "1" if rest.len() > SUBFILE_HEADER_TOKENS => lines.push(subfile_line(rest)?),
            "3" => lines.push(polygon_line(rest, 3)?),
            "4" => lines.push(polygon_line(rest, 4)?),
            _ => {}
        }
    }
    Ok(lines)
}

pub struct TreeLibrary<'a, L: Library> {
    library: &'a L,
    parsed: HashMap<String, Option<Rc<Vec<TreeLine>>>>,
}

impl<'a, L: Library> TreeLibrary<'a, L> {
    pub fn new(library: &'a L) -> TreeLibrary<'a, L> {
        TreeLibrary {
            library,
            parsed: HashMap::new(),
        }
    }

    pub fn source(&self, reference: &str) -> Option<&'a str> {
        SEARCH_FOLDERS
            .iter()
            .map(|folder| format!("{folder}/{reference}"))
            .chain(std::iter::once(reference.to_string()))
            .find_map(|path| self.library.source(&path))
    }

    fn lines(&mut self, reference: &str) -> Result<Rc<Vec<TreeLine>>, TreeError> {
        if let Some(known) = self.parsed.get(reference) {
            return known
                .clone()
                .ok_or_else(|| TreeError::Missing(reference.to_string()));
        }
        let parsed = match self.source(reference) {
            Some(source) => Some(Rc::new(tree_lines(source)?)),
            None => None,
        };
        self.parsed.insert(reference.to_string(), parsed.clone());
        parsed.ok_or_else(|| TreeError::Missing(reference.to_string()))
    }

    pub fn reach(&mut self, part: &str, skip_studs: bool) {
        let mut pending = vec![format!("{part}{PART_EXTENSION}").to_lowercase()];
        let mut seen = HashSet::new();
        while let Some(file) = pending.pop() {
            if !seen.insert(file.clone()) {
                continue;
            }
            let Ok(lines) = self.lines(&file) else {
                continue;
            };
            for line in lines.iter() {
                if let TreeLine::Subfile(subfile) = line {
                    if !(skip_studs && is_stud_primitive(&subfile.reference)) {
                        pending.push(subfile.reference.clone());
                    }
                }
            }
        }
    }

    pub fn placement_tree(
        &mut self,
        part: &str,
        skip_studs: bool,
    ) -> Result<PlacementTree, TreeError> {
        let mut tree = PlacementTree::default();
        tree.nodes.push(PlacementNode {
            file: format!("{part}{PART_EXTENSION}").to_lowercase(),
            color: Some(INHERIT_COLOR),
            parent: None,
            depth: 0,
            local: exact_identity(),
            local_units: [0.0; 12],
            world: exact_identity(),
            float_world: FLOAT_IDENTITY,
        });
        self.visit(&mut tree, 0, skip_studs)?;
        Ok(tree)
    }

    fn visit(
        &mut self,
        tree: &mut PlacementTree,
        index: usize,
        skip_studs: bool,
    ) -> Result<(), TreeError> {
        let file = tree.nodes[index].file.clone();
        let lines = self.lines(&file)?;
        for line in lines.iter() {
            match line {
                TreeLine::Polygon {
                    color,
                    local,
                    units,
                } => {
                    let node = &tree.nodes[index];
                    let vertices = local
                        .iter()
                        .map(|vertex| apply(&node.world, vertex))
                        .collect();
                    tree.polygons.push(TreePolygon {
                        node: index,
                        color: resolved_color(*color, node.color),
                        local: local.clone(),
                        local_units: units.clone(),
                        vertices,
                    });
                }
                TreeLine::Subfile(subfile) => {
                    let SubfileLine {
                        color,
                        reference,
                        local,
                        units,
                        float,
                    } = subfile.as_ref();
                    if skip_studs && is_stud_primitive(reference) {
                        continue;
                    }
                    let parent = &tree.nodes[index];
                    let node = PlacementNode {
                        file: reference.clone(),
                        color: resolved_color(*color, parent.color),
                        parent: Some(index),
                        depth: parent.depth + 1,
                        local: local.clone(),
                        local_units: *units,
                        world: compose(&parent.world, local),
                        float_world: compose_floats(&parent.float_world, float),
                    };
                    tree.nodes.push(node);
                    let child = tree.nodes.len() - 1;
                    self.visit(tree, child, skip_studs)?;
                }
            }
        }
        Ok(())
    }

    pub fn flat_polygons(&mut self, part: &str) -> Result<Vec<FlatPolygon>, TreeError> {
        Ok(flat_polygons_of(&self.placement_tree(part, true)?))
    }
}

fn resolved_color(color: Option<u32>, inherited: Option<u32>) -> Option<u32> {
    if color == Some(INHERIT_COLOR) {
        inherited
    } else {
        color
    }
}

pub fn exact_identity() -> ExactMatrix {
    std::array::from_fn(|k| Exact::integer(i64::from(k == 0 || k == 4 || k == 8)))
}

fn dot3(a: &Exact, x: &Exact, b: &Exact, y: &Exact, c: &Exact, z: &Exact) -> Exact {
    a.mul(x).add(&b.mul(y)).add(&c.mul(z))
}

pub fn apply(matrix: &ExactMatrix, point: &ExactPoint) -> ExactPoint {
    let [px, py, pz] = point;
    std::array::from_fn(|row| {
        dot3(
            &matrix[row * 3],
            px,
            &matrix[row * 3 + 1],
            py,
            &matrix[row * 3 + 2],
            pz,
        )
        .add(&matrix[9 + row])
    })
}

pub fn compose(outer: &ExactMatrix, inner: &ExactMatrix) -> ExactMatrix {
    let translation = apply(
        outer,
        &[inner[9].clone(), inner[10].clone(), inner[11].clone()],
    );
    std::array::from_fn(|k| {
        if k >= 9 {
            return translation[k - 9].clone();
        }
        let (row, column) = (k / 3, k % 3);
        dot3(
            &outer[row * 3],
            &inner[column],
            &outer[row * 3 + 1],
            &inner[column + 3],
            &outer[row * 3 + 2],
            &inner[column + 6],
        )
    })
}

pub fn compose_floats(outer: &FloatMatrix, inner: &FloatMatrix) -> FloatMatrix {
    let [a, b, c, d, e, f, g, h, i, x, y, z] = *outer;
    let [p, q, r, s, t, u, v, w, k, tx, ty, tz] = *inner;
    [
        a * p + b * s + c * v,
        a * q + b * t + c * w,
        a * r + b * u + c * k,
        d * p + e * s + f * v,
        d * q + e * t + f * w,
        d * r + e * u + f * k,
        g * p + h * s + i * v,
        g * q + h * t + i * w,
        g * r + h * u + i * k,
        a * tx + b * ty + c * tz + x,
        d * tx + e * ty + f * tz + y,
        g * tx + h * ty + i * tz + z,
    ]
}

pub fn plan_point(point: &ExactPoint) -> PlanPoint {
    PlanPoint {
        x: ExactRational::from_exact(&point[0]),
        z: ExactRational::from_exact(&point[2]),
    }
}

fn plan_turn(a: &PlanPoint, b: &PlanPoint, c: &PlanPoint) -> ExactRational {
    b.x.sub(&a.x)
        .mul(&c.z.sub(&a.z))
        .sub(&b.z.sub(&a.z).mul(&c.x.sub(&a.x)))
}

fn covers_plan_area(outline: &[PlanPoint]) -> bool {
    let Some((first, rest)) = outline.split_first() else {
        return false;
    };
    rest.iter().any(|b| {
        rest.iter()
            .any(|c| plan_turn(first, b, c).sign() != Ordering::Equal)
    })
}

fn highest_level(vertices: &[ExactPoint]) -> Option<Exact> {
    let (first, rest) = vertices.split_first()?;
    Some(rest.iter().fold(first[1].clone(), |highest, vertex| {
        if vertex[1].compare(&highest) == Ordering::Less {
            vertex[1].clone()
        } else {
            highest
        }
    }))
}

fn is_level(vertices: &[ExactPoint]) -> bool {
    vertices.first().is_some_and(|first| {
        vertices
            .iter()
            .all(|vertex| vertex[1].compare(&first[1]) == Ordering::Equal)
    })
}

pub fn flat_polygons_of(tree: &PlacementTree) -> Vec<FlatPolygon> {
    tree.polygons
        .iter()
        .filter(|polygon| is_level(&polygon.vertices))
        .map(|polygon| FlatPolygon {
            y: polygon.vertices[0][1].clone(),
            color: polygon.color,
            outline: polygon.vertices.iter().map(plan_point).collect(),
            sloped: false,
            node: polygon.node,
        })
        .collect()
}

pub fn top_polygons_of(tree: &PlacementTree) -> Vec<FlatPolygon> {
    tree.polygons
        .iter()
        .filter_map(|polygon| {
            let outline: Vec<PlanPoint> = polygon.vertices.iter().map(plan_point).collect();
            let y = highest_level(&polygon.vertices)?;
            let along_top = polygon
                .vertices
                .iter()
                .filter(|vertex| vertex[1].compare(&y) == Ordering::Equal)
                .count();
            let level = is_level(&polygon.vertices);
            if !level && (along_top < TOP_EDGE_VERTICES || !covers_plan_area(&outline)) {
                return None;
            }
            Some(FlatPolygon {
                y,
                outline,
                color: polygon.color,
                sloped: !level,
                node: polygon.node,
            })
        })
        .collect()
}

const SIGNIFICAND_BITS: u64 = 53;
const GUARD_BITS: u64 = 2;
const LEAST_EXPONENT: i64 = -1074;

pub fn rational_to_f64(value: &ExactRational) -> f64 {
    let numerator = value.numerator();
    let zero = BigInt::from(0u32);
    if *numerator == zero {
        return 0.0;
    }
    let magnitude = numerator.magnitude().clone();
    let denominator = value.denominator().magnitude().clone();
    let bits = |big: &num_bigint::BigUint| i64::try_from(big.bits()).unwrap_or(i64::MAX);
    let shift = bits(&magnitude)
        - bits(&denominator)
        - i64::try_from(SIGNIFICAND_BITS + GUARD_BITS).unwrap_or(0);
    let scaled_numerator = if shift < 0 {
        &magnitude << shift.unsigned_abs()
    } else {
        magnitude
    };
    let scaled_denominator = if shift > 0 {
        &denominator << shift.unsigned_abs()
    } else {
        denominator
    };
    let quotient = &scaled_numerator / &scaled_denominator;
    let inexact = &scaled_numerator % &scaled_denominator != num_bigint::BigUint::from(0u32);
    let quotient_bits = bits(&quotient);
    let significand_bits = i64::try_from(SIGNIFICAND_BITS).unwrap_or(0);
    let dropped = (quotient_bits - significand_bits)
        .max(LEAST_EXPONENT - shift)
        .max(0);
    let dropped_bits = dropped.unsigned_abs();
    let kept = &quotient >> dropped_bits;
    let remainder = &quotient - (&kept << dropped_bits);
    let one = num_bigint::BigUint::from(1u32);
    let half = if dropped == 0 {
        num_bigint::BigUint::from(0u32)
    } else {
        &one << (dropped_bits - 1)
    };
    let odd = &kept & &one == one;
    let rounds_up = dropped > 0 && (remainder > half || (remainder == half && (inexact || odd)));
    let significand = if rounds_up { kept + one } else { kept };
    let significand_float: f64 = significand.to_string().parse().unwrap_or(f64::NAN);
    let result = significand_float * power_of_two(shift + dropped);
    if *numerator < zero {
        -result
    } else {
        result
    }
}

fn power_of_two(exponent: i64) -> f64 {
    let mut result = 1.0;
    let mut remaining = exponent;
    while remaining > 0 {
        let step = remaining.min(1000);
        result *= f64::from_bits((u64::try_from(1023 + step).unwrap_or(0)) << 52);
        remaining -= step;
    }
    while remaining < 0 {
        let step = (-remaining).min(1000);
        result *= f64::from_bits((u64::try_from(1023 - step).unwrap_or(0)) << 52);
        remaining += step;
    }
    result
}
