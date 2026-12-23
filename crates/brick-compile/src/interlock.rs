use std::cmp::Ordering;

use crate::end_faces::FaceEnd;
use crate::end_rails::{end_face_bands, residual_limit};
use crate::rail_scan::Interval;
use brick_ldraw::exact_tree::{apply, FlatPolygon, PlacementTree};
use brick_math::exact::{Exact, ExactRational};

const X_AXIS: usize = 0;
const Y_AXIS: usize = 1;
const Z_AXIS: usize = 2;
const AXES: usize = 3;
const ROW_STRIDE: usize = 3;

pub type FacePoint = (ExactRational, ExactRational);
pub type FaceTriangle = [FacePoint; 3];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FaceRefusal {
    NotAxisAligned,
    Measured,
}

impl FaceRefusal {
    pub fn reason(&self) -> &'static str {
        match self {
            FaceRefusal::NotAxisAligned => {
                "its end face doesn't lie across a horizontal axis of the sub-file that holds it"
            }
            FaceRefusal::Measured => {
                "its ends are measured from the mesh, so they have no exact end-face region"
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct EndShape {
    pub holder: String,
    pub face: Result<Vec<FaceTriangle>, FaceRefusal>,
    pub bands: Vec<Interval>,
}

#[derive(Clone, Debug)]
pub struct FaceShape {
    pub ends: Vec<(usize, usize)>,
    pub holders: Vec<String>,
    pub area: ExactRational,
    pub mirror_difference: ExactRational,
}

#[derive(Clone, Debug)]
pub struct InterlockClasses {
    pub class_of: Vec<usize>,
    pub shapes: Vec<FaceShape>,
    pub faces: Vec<Vec<FaceTriangle>>,
    pub differences: Vec<(usize, usize, ExactRational)>,
}

#[derive(Clone, Debug)]
pub struct PublishedEnd {
    pub system: String,
    pub face: usize,
    pub bands: Vec<Interval>,
}

fn column(matrix: &[Exact; 12], axis: usize) -> [ExactRational; AXES] {
    std::array::from_fn(|row| ExactRational::from_exact(&matrix[row * ROW_STRIDE + axis]))
}

fn in_holder(tree: &PlacementTree, polygon: usize, holder: usize) -> Vec<[ExactRational; AXES]> {
    let polygon = &tree.polygons[polygon];
    polygon
        .local
        .iter()
        .map(|vertex| {
            let mut point = vertex.clone();
            let mut node = polygon.node;
            while node != holder {
                point = apply(&tree.nodes[node].local, &point);
                node = tree.nodes[node]
                    .parent
                    .expect("a face polygon lies below its holder");
            }
            point.map(|coordinate| ExactRational::from_exact(&coordinate))
        })
        .collect()
}

fn horizontal(axis: &[ExactRational; AXES]) -> bool {
    axis[Y_AXIS] == ExactRational::integer(0)
}

fn vertical(axis: &[ExactRational; AXES]) -> bool {
    axis[X_AXIS] == ExactRational::integer(0) && axis[Z_AXIS] == ExactRational::integer(0)
}

fn face_region(tree: &PlacementTree, end: &FaceEnd) -> Result<Vec<FaceTriangle>, FaceRefusal> {
    let world = &tree.nodes[end.holder].world;
    let locals: Vec<Vec<[ExactRational; AXES]>> = end
        .polygons
        .iter()
        .map(|polygon| in_holder(tree, *polygon, end.holder))
        .collect();
    let constant = |axis: usize| {
        let mut values = locals.iter().flatten().map(|vertex| &vertex[axis]);
        let first = values.next();
        values.all(|value| Some(value) == first)
    };
    let (normal_axis, lateral) = if constant(X_AXIS) {
        (X_AXIS, Z_AXIS)
    } else if constant(Z_AXIS) {
        (Z_AXIS, X_AXIS)
    } else {
        return Err(FaceRefusal::NotAxisAligned);
    };
    let lateral_axis = column(world, lateral);
    let aligned = horizontal(&column(world, normal_axis))
        && horizontal(&lateral_axis)
        && vertical(&column(world, Y_AXIS));
    if !aligned {
        return Err(FaceRefusal::NotAxisAligned);
    }
    let left = (end.outward_normal.z.neg(), end.outward_normal.x.clone());
    let facing = lateral_axis[X_AXIS]
        .mul(&left.0)
        .add(&lateral_axis[Z_AXIS].mul(&left.1))
        .sign();
    let across = |vertex: &[ExactRational; AXES]| match facing {
        Ordering::Less => vertex[lateral].neg(),
        _ => vertex[lateral].clone(),
    };
    let all: Vec<ExactRational> = locals.iter().flatten().map(&across).collect();
    let low = least(&all);
    let high = greatest(&all);
    let centre = low
        .add(&high)
        .mul(&ExactRational::ratio(1, 2).expect("a half is a ratio"));
    let mut triangles = Vec::new();
    for (polygon, local) in end.polygons.iter().zip(&locals) {
        let points: Vec<FacePoint> = local
            .iter()
            .zip(&tree.polygons[*polygon].vertices)
            .map(|(vertex, placed)| {
                (
                    across(vertex).sub(&centre),
                    ExactRational::from_exact(&placed[Y_AXIS]),
                )
            })
            .collect();
        for k in 1..points.len().saturating_sub(1) {
            triangles.push([points[0].clone(), points[k].clone(), points[k + 1].clone()]);
        }
    }
    Ok(triangles)
}

pub fn end_shape(tree: &PlacementTree, flat: &[FlatPolygon], end: &FaceEnd) -> EndShape {
    let line = end.line();
    EndShape {
        holder: tree.nodes[end.holder].file.clone(),
        face: face_region(tree, end),
        bands: end_face_bands(flat, &line),
    }
}

fn least(values: &[ExactRational]) -> ExactRational {
    values
        .iter()
        .min_by(|a, b| a.compare(b))
        .cloned()
        .unwrap_or_else(|| ExactRational::integer(0))
}

fn greatest(values: &[ExactRational]) -> ExactRational {
    values
        .iter()
        .max_by(|a, b| a.compare(b))
        .cloned()
        .unwrap_or_else(|| ExactRational::integer(0))
}

type Edge = (FacePoint, FacePoint);

fn edges(triangles: &[FaceTriangle]) -> Vec<Edge> {
    triangles
        .iter()
        .flat_map(|[a, b, c]| {
            [
                (a.clone(), b.clone()),
                (b.clone(), c.clone()),
                (c.clone(), a.clone()),
            ]
        })
        .collect()
}

fn crossing(first: &Edge, second: &Edge) -> Option<ExactRational> {
    let ((ax, ay), (bx, by)) = first;
    let ((cx, cy), (dx, dy)) = second;
    let along = (bx.sub(ax), by.sub(ay));
    let other = (dx.sub(cx), dy.sub(cy));
    let denominator = along.0.mul(&other.1).sub(&along.1.mul(&other.0));
    let share = cx
        .sub(ax)
        .mul(&other.1)
        .sub(&cy.sub(ay).mul(&other.0))
        .div(&denominator)?;
    let inside = share.sign() != Ordering::Less
        && share.compare(&ExactRational::integer(1)) != Ordering::Greater;
    inside.then(|| ax.add(&share.mul(&along.0)))
}

fn section(
    triangles: &[FaceTriangle],
    across: &ExactRational,
) -> Vec<(ExactRational, ExactRational)> {
    let mut spans: Vec<(ExactRational, ExactRational)> = triangles
        .iter()
        .filter_map(|[a, b, c]| {
            let heights: Vec<ExactRational> = [(a, b), (b, c), (c, a)]
                .into_iter()
                .filter_map(|(p, q)| {
                    let (from, to) = if p.0.compare(&q.0) == Ordering::Greater {
                        (q, p)
                    } else {
                        (p, q)
                    };
                    let spans_across = from.0.compare(across) != Ordering::Greater
                        && to.0.compare(across) != Ordering::Less
                        && from.0 != to.0;
                    spans_across.then(|| {
                        let share = across
                            .sub(&from.0)
                            .div(&to.0.sub(&from.0))
                            .expect("a sloped edge has a length");
                        from.1.add(&share.mul(&to.1.sub(&from.1)))
                    })
                })
                .collect();
            let (low, high) = (least(&heights), greatest(&heights));
            (heights.len() >= 2 && low != high).then_some((low, high))
        })
        .collect();
    spans.sort_by(|a, b| a.0.compare(&b.0));
    let mut merged: Vec<(ExactRational, ExactRational)> = Vec::new();
    for (low, high) in spans {
        match merged.last_mut() {
            Some(last) if low.compare(&last.1) != Ordering::Greater => {
                if high.compare(&last.1) == Ordering::Greater {
                    last.1 = high;
                }
            }
            _ => merged.push((low, high)),
        }
    }
    merged
}

fn covered_length(spans: &[(ExactRational, ExactRational)]) -> ExactRational {
    spans
        .iter()
        .fold(ExactRational::integer(0), |sum, (low, high)| {
            sum.add(&high.sub(low))
        })
}

fn differing_length(
    first: &[(ExactRational, ExactRational)],
    second: &[(ExactRational, ExactRational)],
) -> ExactRational {
    let mut breaks: Vec<ExactRational> = first
        .iter()
        .chain(second)
        .flat_map(|(low, high)| [low.clone(), high.clone()])
        .collect();
    breaks.sort_by(|a, b| a.compare(b));
    breaks.dedup();
    let inside = |spans: &[(ExactRational, ExactRational)], at: &ExactRational| {
        spans.iter().any(|(low, high)| {
            low.compare(at) == Ordering::Less && high.compare(at) == Ordering::Greater
        })
    };
    breaks
        .windows(2)
        .fold(ExactRational::integer(0), |sum, pair| {
            let middle = pair[0]
                .add(&pair[1])
                .mul(&ExactRational::ratio(1, 2).expect("a half is a ratio"));
            if inside(first, &middle) == inside(second, &middle) {
                sum
            } else {
                sum.add(&pair[1].sub(&pair[0]))
            }
        })
}

fn slab_breaks(first: &[FaceTriangle], second: &[FaceTriangle]) -> Vec<ExactRational> {
    let all_edges: Vec<Edge> = edges(first).into_iter().chain(edges(second)).collect();
    let mut breaks: Vec<ExactRational> = first
        .iter()
        .chain(second)
        .flat_map(|triangle| {
            triangle
                .iter()
                .map(|point| point.0.clone())
                .collect::<Vec<_>>()
        })
        .collect();
    for (i, edge) in all_edges.iter().enumerate() {
        breaks.extend(
            all_edges[i + 1..]
                .iter()
                .filter_map(|other| crossing(edge, other)),
        );
    }
    breaks.sort_by(|a, b| a.compare(b));
    breaks.dedup();
    breaks
}

fn integrate(
    first: &[FaceTriangle],
    second: &[FaceTriangle],
    length_at: impl Fn(&ExactRational) -> ExactRational,
) -> ExactRational {
    let third = ExactRational::ratio(1, 3).expect("a third is a ratio");
    let two_thirds = ExactRational::ratio(2, 3).expect("two thirds is a ratio");
    slab_breaks(first, second)
        .windows(2)
        .fold(ExactRational::integer(0), |sum, pair| {
            let width = pair[1].sub(&pair[0]);
            let near = length_at(&pair[0].add(&width.mul(&third)));
            let far = length_at(&pair[0].add(&width.mul(&two_thirds)));
            sum.add(
                &width
                    .mul(&near.add(&far))
                    .mul(&ExactRational::ratio(1, 2).expect("a half is a ratio")),
            )
        })
}

pub fn region_difference(first: &[FaceTriangle], second: &[FaceTriangle]) -> ExactRational {
    integrate(first, second, |across| {
        differing_length(&section(first, across), &section(second, across))
    })
}

pub fn region_area(triangles: &[FaceTriangle]) -> ExactRational {
    integrate(triangles, &[], |across| {
        covered_length(&section(triangles, across))
    })
}

pub fn mirrored(triangles: &[FaceTriangle]) -> Vec<FaceTriangle> {
    triangles
        .iter()
        .map(|triangle| {
            triangle
                .clone()
                .map(|(across, height)| (across.neg(), height))
        })
        .collect()
}

pub fn bands_identify(first: &[Interval], second: &[Interval]) -> bool {
    let limit = residual_limit();
    let within = |a: &ExactRational, b: &ExactRational| {
        let gap = a.sub(b);
        let gap = if gap.sign() == Ordering::Less {
            gap.neg()
        } else {
            gap
        };
        gap.compare(&limit) != Ordering::Greater
    };
    first.len() == second.len()
        && first
            .iter()
            .zip(second)
            .all(|(a, b)| within(&a.from, &b.from) && within(&a.to, &b.to))
}

fn root(parents: &mut [usize], mut at: usize) -> usize {
    while parents[at] != at {
        parents[at] = parents[parents[at]];
        at = parents[at];
    }
    at
}

pub fn interlock_classes(pieces: &[Vec<EndShape>]) -> InterlockClasses {
    let mut shapes: Vec<FaceShape> = Vec::new();
    let mut representatives: Vec<&[FaceTriangle]> = Vec::new();
    let mut shape_of: Vec<Vec<Option<usize>>> = Vec::new();
    for (piece, ends) in pieces.iter().enumerate() {
        let mut row = Vec::new();
        for (end, shape) in ends.iter().enumerate() {
            let Ok(face) = &shape.face else {
                row.push(None);
                continue;
            };
            let known = representatives.iter().position(|representative| {
                region_difference(representative, face) == ExactRational::integer(0)
            });
            let index = known.unwrap_or_else(|| {
                representatives.push(face);
                shapes.push(FaceShape {
                    ends: Vec::new(),
                    holders: Vec::new(),
                    area: region_area(face),
                    mirror_difference: region_difference(face, &mirrored(face)),
                });
                shapes.len() - 1
            });
            shapes[index].ends.push((piece, end));
            if !shapes[index].holders.contains(&shape.holder) {
                shapes[index].holders.push(shape.holder.clone());
            }
            row.push(Some(index));
        }
        shape_of.push(row);
    }
    let mut parents: Vec<usize> = (0..pieces.len()).collect();
    let ends: Vec<(usize, usize)> = pieces
        .iter()
        .enumerate()
        .flat_map(|(piece, ends)| (0..ends.len()).map(move |end| (piece, end)))
        .collect();
    for (i, &(piece, end)) in ends.iter().enumerate() {
        for &(other_piece, other_end) in &ends[i + 1..] {
            let same_face = shape_of[piece][end].is_some()
                && shape_of[piece][end] == shape_of[other_piece][other_end];
            if same_face
                && bands_identify(
                    &pieces[piece][end].bands,
                    &pieces[other_piece][other_end].bands,
                )
            {
                let (a, b) = (root(&mut parents, piece), root(&mut parents, other_piece));
                parents[a.max(b)] = a.min(b);
            }
        }
    }
    let roots: Vec<usize> = (0..pieces.len())
        .map(|piece| root(&mut parents, piece))
        .collect();
    let mut firsts: Vec<usize> = Vec::new();
    let class_of = roots
        .iter()
        .map(|root| {
            firsts
                .iter()
                .position(|first| first == root)
                .unwrap_or_else(|| {
                    firsts.push(*root);
                    firsts.len() - 1
                })
        })
        .collect();
    let differences = (0..representatives.len())
        .flat_map(|i| (i + 1..representatives.len()).map(move |j| (i, j)))
        .map(|(i, j)| {
            (
                i,
                j,
                region_difference(representatives[i], representatives[j]),
            )
        })
        .collect();
    InterlockClasses {
        class_of,
        shapes,
        faces: representatives.iter().map(|face| face.to_vec()).collect(),
        differences,
    }
}

pub fn published_ends(
    pieces: &[Vec<EndShape>],
    classes: &InterlockClasses,
    systems: &[String],
) -> Vec<PublishedEnd> {
    let mut published: Vec<PublishedEnd> = Vec::new();
    for (index, shape) in classes.shapes.iter().enumerate() {
        for &(piece, end) in &shape.ends {
            let system = systems[classes.class_of[piece]].clone();
            let bands = pieces[piece][end].bands.clone();
            let known = published
                .iter()
                .any(|other| other.system == system && other.face == index && other.bands == bands);
            if !known {
                published.push(PublishedEnd {
                    system,
                    face: index,
                    bands,
                });
            }
        }
    }
    published
}

pub fn interlocking_system(
    ends: &[EndShape],
    faces: &[Vec<FaceTriangle>],
    published: &[PublishedEnd],
) -> Option<String> {
    ends.iter().find_map(|shape| {
        let face = shape.face.as_ref().ok()?;
        faces
            .iter()
            .enumerate()
            .filter(|(_, published_face)| {
                region_difference(face, published_face) == ExactRational::integer(0)
            })
            .find_map(|(index, _)| {
                published
                    .iter()
                    .find(|end| end.face == index && bands_identify(&shape.bands, &end.bands))
                    .map(|end| end.system.clone())
            })
    })
}
