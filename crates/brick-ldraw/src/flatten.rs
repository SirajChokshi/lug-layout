use std::collections::{HashMap, HashSet, VecDeque};
use std::ops::Range;
use std::rc::Rc;

use crate::ldraw::{self, ExactNumbers, LdrawFile, Line, Winding};
use crate::library::{resolve_reference, Library, Lod};
use crate::malformed::{non_finite, record, unplaceable, Malformation, MalformedGeometry};
use crate::pieces::PieceMap;
use crate::round::{unit_round, UnitShape};
use crate::swaps::{Closed, Swaps};
use brick_connect::NO_PIECE;
use brick_math::affine::{Affine, Vec3};
use brick_math::exact::{Decimal, ExactAffine, ExactVec3};

pub const INHERIT_COLOR: u32 = 16;
const MAX_DEPTH: usize = 64;
pub const MAX_TRIANGLES: usize = 2_000_000;
pub const MAX_LINES: usize = 4_000_000;

#[derive(Clone, Debug, PartialEq)]
pub struct Triangle {
    pub color: u32,
    pub points: [Vec3; 3],
    pub double_sided: bool,
    pub unclipped: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct StudReference {
    pub primitive: String,
    pub color: u32,
    pub matrix: Affine,
    pub file_order: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoundReference {
    pub shape: UnitShape,
    pub matrix: Affine,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VisitedFile {
    pub path: String,
    pub header: ldraw::Header,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ReferenceSpan {
    pub reference: String,
    pub path: String,
    pub matrix: Affine,
    pub triangles: Range<usize>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PieceSpan {
    pub piece: u16,
    pub path: String,
    pub matrix: Affine,
    pub triangles: Range<usize>,
}

#[derive(Clone, Debug)]
pub struct ExactTriangle {
    frame: Rc<ExactAffine>,
    file: Rc<LdrawFile>,
    line: u32,
    corners: [u8; 3],
}

impl ExactTriangle {
    pub fn points(&self) -> [ExactVec3; 3] {
        self.local_points().map(|point| self.frame.apply(point))
    }

    fn local_points(&self) -> [&[Decimal; 3]; 3] {
        let ExactNumbers::Points(points) = &self.file.exact[self.line as usize] else {
            unreachable!("an exact triangle names a line that printed its points");
        };
        self.corners.map(|corner| &points[usize::from(corner)])
    }
}

impl PartialEq for ExactTriangle {
    fn eq(&self, other: &Self) -> bool {
        self.local_points() == other.local_points() && Rc::ptr_eq(&self.frame, &other.frame)
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Flattened {
    pub triangles: Vec<Triangle>,
    pub exact: Vec<Option<ExactTriangle>>,
    pub hard_edges: Vec<[Vec3; 2]>,
    pub studs: Vec<StudReference>,
    pub exact_stud_origins: Vec<Option<ExactVec3>>,
    pub rounds: Vec<RoundReference>,
    pub files: Vec<VisitedFile>,
    pub spans: Vec<ReferenceSpan>,
    pub pieces: Vec<PieceSpan>,
}

impl Flattened {
    pub fn triangle_pieces(&self) -> Vec<u16> {
        let mut out = vec![NO_PIECE; self.triangles.len()];
        for span in &self.pieces {
            out[span.triangles.clone()].fill(span.piece);
        }
        out
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FlattenError {
    Unresolved { reference: String, from: String },
    TooDeep { path: String },
    TooManyShapes { path: String },
}

pub struct Flattener<'a, L: Library> {
    library: &'a L,
    lod: Lod,
    stud_primitives: &'a [String],
    records_span: Option<&'a dyn Fn(&str) -> bool>,
    pieces: Option<&'a PieceMap>,
    exact: bool,
    exact_studs: bool,
    parsed: HashMap<String, Rc<LdrawFile>>,
    units: HashMap<String, Option<UnitShape>>,
    first_unresolved: Option<FlattenError>,
    root: String,
    malformed: Vec<MalformedGeometry>,
    keeps_closed: bool,
    swaps: Swaps,
    visited: HashSet<String>,
}

#[derive(Clone, Copy, Default)]
struct Expansion {
    triangles: usize,
    lines: usize,
}

impl Expansion {
    fn add(&mut self, other: Expansion) {
        self.triangles = self.triangles.saturating_add(other.triangles);
        self.lines = self.lines.saturating_add(other.lines);
    }
}

#[derive(Default)]
struct ClosedExpansion {
    counted: HashMap<(String, bool, bool), Expansion>,
    active: HashSet<String>,
    varying: HashSet<Vec<u32>>,
    trail: Vec<u32>,
}

struct Frame {
    matrix: Affine,
    color: u32,
    flipped: bool,
    culling: bool,
    unclipped: bool,
    depth: usize,
    trail: Vec<u32>,
    exact: Exactness,
    lod: Lod,
    in_swap: bool,
}

struct Resolved {
    path: String,
    lod: Lod,
    swap: bool,
}

#[derive(Clone)]
enum Exactness {
    Off,
    Unavailable,
    Matrix(Rc<ExactAffine>),
}

impl<'a, L: Library> Flattener<'a, L> {
    pub fn new(library: &'a L, lod: Lod, stud_primitives: &'a [String]) -> Self {
        Flattener {
            library,
            lod,
            stud_primitives,
            records_span: None,
            pieces: None,
            exact: false,
            exact_studs: false,
            parsed: HashMap::new(),
            units: HashMap::new(),
            first_unresolved: None,
            root: String::new(),
            malformed: Vec::new(),
            keeps_closed: false,
            swaps: Swaps::default(),
            visited: HashSet::new(),
        }
    }

    pub fn keeping_closed(mut self) -> Self {
        self.keeps_closed = true;
        self
    }

    pub fn recording_spans(mut self, records_span: &'a dyn Fn(&str) -> bool) -> Self {
        self.records_span = Some(records_span);
        self
    }

    pub fn numbering_pieces(mut self, pieces: &'a PieceMap) -> Self {
        self.pieces = Some(pieces);
        self
    }

    pub fn exact_geometry(mut self) -> Self {
        self.exact = true;
        self.parsed.clear();
        self
    }

    pub fn exact_geometry_and_stud_origins(mut self) -> Self {
        self.exact_studs = true;
        self.exact_geometry()
    }

    pub fn malformed(&self) -> &[MalformedGeometry] {
        &self.malformed
    }

    pub fn resolve(&self, reference: &str) -> Option<String> {
        resolve_reference(self.library, self.lod, reference)
    }

    fn load(&mut self, path: &str, out: &mut Flattened) -> Option<Rc<LdrawFile>> {
        let file = self.parse(path)?;
        if !self.visited.contains(path) {
            self.visited.insert(path.to_string());
            out.files.push(VisitedFile {
                path: path.to_string(),
                header: file.header.clone(),
            });
        }
        Some(file)
    }

    fn parse(&mut self, path: &str) -> Option<Rc<LdrawFile>> {
        if let Some(file) = self.parsed.get(path) {
            return Some(Rc::clone(file));
        }
        let file = if self.exact {
            self.library.parsed_exact(path)?
        } else {
            self.library.parsed(path)?
        };
        self.parsed.insert(path.to_string(), Rc::clone(&file));
        Some(file)
    }

    pub fn closure(&mut self, reference: &str) -> Vec<String> {
        let mut queue: VecDeque<String> = self.resolve(reference).into_iter().collect();
        let mut seen: HashSet<String> = queue.iter().cloned().collect();
        let mut files = Vec::new();
        while let Some(path) = queue.pop_front() {
            let Some(file) = self.parse(&path) else {
                continue;
            };
            for line in &file.lines {
                let Line::Subfile { reference, .. } = line else {
                    continue;
                };
                if self.is_stud(reference) {
                    continue;
                }
                if let Some(child) = self.resolve(reference) {
                    if seen.insert(child.clone()) {
                        queue.push_back(child);
                    }
                }
            }
            files.push(path);
        }
        files
    }

    pub fn flatten(&mut self, path: &str) -> Result<Flattened, FlattenError> {
        if !self.keeps_closed || self.lod == Lod::Standard {
            return self.flatten_once(path);
        }
        self.swaps = Swaps::refusing_all();
        let standard = self.flatten_once(path)?;
        let closed = Closed::of(&standard.triangles, self.swaps.found());
        self.swaps = Swaps::default();
        loop {
            let mut lower = self.flatten_once(path)?;
            let opening = closed.opened_by(&lower.triangles, self.swaps.found());
            if !self.swaps.refuse(opening) {
                lower.hard_edges.extend(standard.hard_edges);
                return Ok(lower);
            }
        }
    }

    fn flatten_once(&mut self, path: &str) -> Result<Flattened, FlattenError> {
        self.swaps.restart();
        self.visited.clear();
        self.first_unresolved = None;
        self.root = path.to_string();
        self.malformed.clear();
        let mut out = Flattened::default();
        let frame = Frame {
            matrix: Affine::IDENTITY,
            color: INHERIT_COLOR,
            flipped: false,
            culling: true,
            unclipped: false,
            depth: 0,
            trail: Vec::new(),
            exact: if self.exact {
                Exactness::Matrix(Rc::new(ExactAffine::identity()))
            } else {
                Exactness::Off
            },
            lod: self.lod,
            in_swap: false,
        };
        let file = self
            .load(path, &mut out)
            .ok_or_else(|| FlattenError::Unresolved {
                reference: path.to_string(),
                from: String::new(),
            })?;
        let expanded = if self.keeps_closed && self.lod != Lod::Standard {
            let mut count = ClosedExpansion {
                varying: self.swaps.varying(),
                ..ClosedExpansion::default()
            };
            self.expansion_closed(path, &file, 0, self.lod, false, &mut count, &mut out)
        } else {
            self.expansion(path, &file, 0, &mut HashMap::new(), &mut out)
        };
        let walked = expanded.and_then(|expanded| {
            if expanded.triangles > MAX_TRIANGLES || expanded.lines > MAX_LINES {
                return Err(FlattenError::TooManyShapes {
                    path: path.to_string(),
                });
            }
            self.walk(path, &file, &frame, &mut out)
        });
        match (self.first_unresolved.take(), walked) {
            (Some(error), _) | (None, Err(error)) => Err(error),
            (None, Ok(())) => Ok(out),
        }
    }

    fn expansion(
        &mut self,
        path: &str,
        file: &LdrawFile,
        depth: usize,
        counted: &mut HashMap<String, Option<Expansion>>,
        out: &mut Flattened,
    ) -> Result<Expansion, FlattenError> {
        if let Some(Some(known)) = counted.get(path) {
            return Ok(*known);
        }
        if depth > MAX_DEPTH || counted.insert(path.to_string(), None).is_some() {
            return Err(FlattenError::TooDeep {
                path: path.to_string(),
            });
        }
        let mut total = Expansion::default();
        for line in &file.lines {
            total.add(Expansion {
                triangles: triangles_drawn(line),
                lines: 1,
            });
            let Line::Subfile { reference, .. } = line else {
                continue;
            };
            if self.is_stud(reference) {
                continue;
            }
            if let Some((child_path, child)) = self.child(reference, path, out) {
                total.add(self.expansion(&child_path, &child, depth + 1, counted, out)?);
            }
        }
        counted.insert(path.to_string(), Some(total));
        Ok(total)
    }

    fn expansion_closed(
        &mut self,
        path: &str,
        file: &LdrawFile,
        depth: usize,
        lod: Lod,
        in_swap: bool,
        count: &mut ClosedExpansion,
        out: &mut Flattened,
    ) -> Result<Expansion, FlattenError> {
        let key = (path.to_string(), lod == Lod::Standard, in_swap);
        let cacheable = in_swap || !count.varying.contains(&count.trail);
        if cacheable {
            if let Some(known) = count.counted.get(&key) {
                return Ok(*known);
            }
        }
        if depth > MAX_DEPTH || !count.active.insert(path.to_string()) {
            return Err(FlattenError::TooDeep {
                path: path.to_string(),
            });
        }
        let mut total = Expansion::default();
        let mut ordinal = 0;
        for line in &file.lines {
            total.add(Expansion {
                triangles: triangles_drawn(line),
                lines: 1,
            });
            let Line::Subfile { reference, .. } = line else {
                continue;
            };
            count.trail.push(ordinal);
            ordinal += 1;
            if !self.is_stud(reference) {
                let resolved = self.resolve_at(reference, lod, in_swap, &count.trail);
                let child = resolved.and_then(|resolved| {
                    self.load(&resolved.path, out)
                        .map(|child| (resolved, child))
                });
                match child {
                    Some((resolved, child)) => {
                        total.add(self.expansion_closed(
                            &resolved.path,
                            &child,
                            depth + 1,
                            resolved.lod,
                            in_swap || resolved.swap,
                            count,
                            out,
                        )?);
                    }
                    None => self.unresolved(reference, path),
                }
            }
            count.trail.pop();
        }
        count.active.remove(path);
        if cacheable {
            count.counted.insert(key, total);
        }
        Ok(total)
    }

    fn child(
        &mut self,
        reference: &str,
        from: &str,
        out: &mut Flattened,
    ) -> Option<(String, Rc<LdrawFile>)> {
        let found = self
            .resolve(reference)
            .and_then(|path| self.load(&path, out).map(|file| (path, file)));
        if found.is_none() {
            self.unresolved(reference, from);
        }
        found
    }

    fn resolve_child(&self, reference: &str, frame: &Frame, trail: &[u32]) -> Option<Resolved> {
        self.resolve_at(reference, frame.lod, frame.in_swap, trail)
    }

    fn resolve_at(
        &self,
        reference: &str,
        lod: Lod,
        in_swap: bool,
        trail: &[u32],
    ) -> Option<Resolved> {
        let path = resolve_reference(self.library, lod, reference)?;
        let standard = (self.keeps_closed && !in_swap && lod != Lod::Standard)
            .then(|| resolve_reference(self.library, Lod::Standard, reference))
            .flatten()
            .filter(|standard| *standard != path);
        Some(match standard {
            Some(path) if !self.swaps.takes(trail) => Resolved {
                path,
                lod: Lod::Standard,
                swap: true,
            },
            standard => Resolved {
                path,
                lod,
                swap: standard.is_some(),
            },
        })
    }

    fn unresolved(&mut self, reference: &str, from: &str) {
        self.first_unresolved
            .get_or_insert_with(|| FlattenError::Unresolved {
                reference: reference.to_string(),
                from: from.to_string(),
            });
    }

    fn unit_shape(&mut self, path: &str, file: &LdrawFile) -> Option<UnitShape> {
        *self
            .units
            .entry(path.to_string())
            .or_insert_with(|| unit_round(file).map(|unit| unit.shape))
    }

    fn is_stud(&self, reference: &str) -> bool {
        self.stud_primitives.iter().any(|stud| stud == reference)
    }

    fn check_line(&mut self, path: &str, local: &[f64], placed: &[f64]) {
        if non_finite(local) {
            record(&mut self.malformed, path, Malformation::NonFinite);
        } else if let Some(malformation) = unplaceable(placed) {
            record(&mut self.malformed, &self.root, malformation);
        }
    }

    fn walk(
        &mut self,
        path: &str,
        file: &Rc<LdrawFile>,
        frame: &Frame,
        out: &mut Flattened,
    ) -> Result<(), FlattenError> {
        if frame.depth > MAX_DEPTH {
            return Err(FlattenError::TooDeep {
                path: path.to_string(),
            });
        }
        if !file.unparsed.is_empty() {
            record(&mut self.malformed, path, Malformation::Unparsed);
        }
        let mut certified = false;
        let mut winding = Winding::Ccw;
        let mut clipping = true;
        let mut invert_next = false;
        let mut ordinal: u32 = 0;
        for (index, line) in file.lines.iter().enumerate() {
            let exact = file.exact.get(index).unwrap_or(&ExactNumbers::Unavailable);
            match line {
                Line::Certify(w) => {
                    certified = true;
                    winding = *w;
                }
                Line::NoCertify => certified = false,
                Line::SetWinding(w) => winding = *w,
                Line::SetClipping {
                    clips,
                    winding: turned,
                } => {
                    clipping = *clips;
                    winding = turned.unwrap_or(winding);
                }
                Line::InvertNext => invert_next = true,
                Line::Subfile {
                    color,
                    matrix,
                    reference,
                    ..
                } => {
                    let child_color = resolve_color(*color, frame.color);
                    let child_matrix = frame.matrix.then(matrix);
                    let inverted = invert_next;
                    invert_next = false;
                    let mut child_trail = frame.trail.clone();
                    child_trail.push(ordinal);
                    ordinal += 1;
                    self.check_line(path, &matrix.m, &child_matrix.m);
                    if self.is_stud(reference) {
                        out.studs.push(StudReference {
                            primitive: reference.clone(),
                            color: child_color,
                            matrix: child_matrix,
                            file_order: out.triangles.len() as u32,
                        });
                        if self.exact_studs {
                            out.exact_stud_origins.push(match (&frame.exact, exact) {
                                (Exactness::Matrix(parent), ExactNumbers::Matrix(numbers)) => Some(
                                    parent.then(&ExactAffine::from_ldraw(numbers)).translation(),
                                ),
                                _ => None,
                            });
                        }
                        continue;
                    }
                    let Some(Resolved {
                        path: child_path,
                        lod: child_lod,
                        swap,
                    }) = self.resolve_child(reference, frame, &child_trail)
                    else {
                        self.unresolved(reference, path);
                        continue;
                    };
                    let Some(child) = self.load(&child_path, out) else {
                        self.unresolved(reference, path);
                        continue;
                    };
                    if let Some(shape) = self.unit_shape(&child_path, &child) {
                        out.rounds.push(RoundReference {
                            shape,
                            matrix: child_matrix,
                        });
                    }
                    let child_frame = Frame {
                        matrix: child_matrix,
                        color: child_color,
                        flipped: frame.flipped ^ (matrix.determinant() < 0.0) ^ inverted,
                        culling: frame.culling && certified,
                        unclipped: frame.unclipped || !clipping,
                        depth: frame.depth + 1,
                        trail: child_trail,
                        exact: match (&frame.exact, exact) {
                            (Exactness::Off, _) => Exactness::Off,
                            (Exactness::Matrix(parent), ExactNumbers::Matrix(numbers)) => {
                                Exactness::Matrix(Rc::new(
                                    parent.then(&ExactAffine::from_ldraw(numbers)),
                                ))
                            }
                            _ => Exactness::Unavailable,
                        },
                        lod: child_lod,
                        in_swap: frame.in_swap || swap,
                    };
                    let first = out.triangles.len();
                    self.walk(&child_path, &child, &child_frame, out)?;
                    if swap {
                        self.swaps
                            .record(&child_frame.trail, first..out.triangles.len());
                    }
                    if let Some(piece) = self
                        .pieces
                        .and_then(|pieces| pieces.numbered(&child_frame.trail))
                    {
                        out.pieces.push(PieceSpan {
                            piece,
                            path: child_path.clone(),
                            matrix: child_frame.matrix,
                            triangles: first..out.triangles.len(),
                        });
                    }
                    if self.records_span.is_some_and(|records| records(reference)) {
                        out.spans.push(ReferenceSpan {
                            reference: reference.clone(),
                            path: child_path,
                            matrix: child_matrix,
                            triangles: first..out.triangles.len(),
                        });
                    }
                }
                Line::Edge { points } => {
                    let edge = points.map(|point| frame.matrix.apply(point));
                    self.check_line(path, points.as_flattened(), edge.as_flattened());
                    out.hard_edges.push(edge);
                }
                Line::Triangle { color, points } => {
                    let placed = points.map(|point| frame.matrix.apply(point));
                    self.check_line(path, points.as_flattened(), placed.as_flattened());
                    let facing = Facing {
                        culling: frame.culling && certified,
                        unclipped: frame.unclipped || !clipping,
                        winding,
                    };
                    let exact = ExactLine {
                        file,
                        index,
                        corners: [0, 1, 2],
                    };
                    emit(out, frame, *color, facing, *points, exact);
                }
                Line::Quad { color, points } => {
                    let placed = points.map(|point| frame.matrix.apply(point));
                    self.check_line(path, points.as_flattened(), placed.as_flattened());
                    let facing = Facing {
                        culling: frame.culling && certified,
                        unclipped: frame.unclipped || !clipping,
                        winding,
                    };
                    emit(
                        out,
                        frame,
                        *color,
                        facing,
                        [points[0], points[1], points[2]],
                        ExactLine {
                            file,
                            index,
                            corners: [0, 1, 2],
                        },
                    );
                    emit(
                        out,
                        frame,
                        *color,
                        facing,
                        [points[0], points[2], points[3]],
                        ExactLine {
                            file,
                            index,
                            corners: [0, 2, 3],
                        },
                    );
                }
            }
        }
        Ok(())
    }
}

fn triangles_drawn(line: &Line) -> usize {
    match line {
        Line::Triangle { .. } => 1,
        Line::Quad { .. } => 2,
        _ => 0,
    }
}

fn resolve_color(color: u32, inherited: u32) -> u32 {
    if color == INHERIT_COLOR {
        inherited
    } else {
        color
    }
}

struct ExactLine<'f> {
    file: &'f Rc<LdrawFile>,
    index: usize,
    corners: [u8; 3],
}

impl ExactLine<'_> {
    fn triangle(self, frame: &Rc<ExactAffine>, clockwise: bool) -> Option<ExactTriangle> {
        let ExactNumbers::Points(points) = self.file.exact.get(self.index)? else {
            return None;
        };
        let [a, b, c] = self.corners;
        if usize::from(a.max(b).max(c)) >= points.len() {
            return None;
        }
        Some(ExactTriangle {
            frame: Rc::clone(frame),
            file: Rc::clone(self.file),
            line: u32::try_from(self.index).ok()?,
            corners: if clockwise { [a, c, b] } else { [a, b, c] },
        })
    }
}

#[derive(Clone, Copy)]
struct Facing {
    culling: bool,
    unclipped: bool,
    winding: Winding,
}

fn emit(
    out: &mut Flattened,
    frame: &Frame,
    color: u32,
    facing: Facing,
    points: [Vec3; 3],
    exact: ExactLine,
) {
    let transformed = [
        frame.matrix.apply(points[0]),
        frame.matrix.apply(points[1]),
        frame.matrix.apply(points[2]),
    ];
    let clockwise = (facing.winding == Winding::Cw) ^ frame.flipped;
    let ordered = if clockwise {
        [transformed[0], transformed[2], transformed[1]]
    } else {
        transformed
    };
    out.triangles.push(Triangle {
        color: resolve_color(color, frame.color),
        points: ordered,
        double_sided: !facing.culling,
        unclipped: facing.unclipped,
    });
    match &frame.exact {
        Exactness::Off => {}
        Exactness::Unavailable => out.exact.push(None),
        Exactness::Matrix(matrix) => out.exact.push(exact.triangle(matrix, clockwise)),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{Flattened, Flattener};
    use crate::library::{Library, Lod};

    struct Files(HashMap<&'static str, String>);

    impl Library for Files {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    fn face(color: u32, y: u32) -> String {
        format!("3 {color} 0 {y} 0 0 {y} 1 1 {y} 0\n")
    }

    fn placed(color: u32, y: u32, reference: &str) -> String {
        format!("1 {color} 0 {y} 0 1 0 0 0 1 0 0 0 1 {reference}\n")
    }

    #[test]
    fn noclip_leaves_faces_and_subfiles_unclipped_until_clip_and_keeps_their_winding_trusted() {
        let certified = "0 BFC CERTIFY CCW\n";
        let clipping_child = format!("{certified}0 BFC CLIP\n{}", face(16, 0));
        let unclipping_child = format!("{certified}0 BFC NOCLIP\n{}", face(16, 0));
        let part = [
            certified.to_string(),
            face(1, 0),
            "0 BFC NOCLIP\n".to_string(),
            face(2, 1),
            placed(3, 2, "clipping.dat"),
            face(4, 3),
            "0 BFC CLIP\n".to_string(),
            face(5, 4),
            placed(6, 5, "clipping.dat"),
            placed(7, 6, "unclipping.dat"),
            face(8, 7),
        ]
        .concat();
        let files = Files(HashMap::from([
            ("parts/part.dat", part),
            ("parts/clipping.dat", clipping_child),
            ("parts/unclipping.dat", unclipping_child),
        ]));
        let flattened = Flattener::new(&files, Lod::Standard, &[])
            .flatten("parts/part.dat")
            .expect("flattens");
        let unclipped: Vec<(u32, bool)> = flattened
            .triangles
            .iter()
            .map(|triangle| (triangle.color, triangle.unclipped))
            .collect();
        assert_eq!(
            unclipped,
            [
                (1, false),
                (2, true),
                (3, true),
                (4, true),
                (5, false),
                (6, false),
                (7, true),
                (8, false),
            ]
        );
        assert!(flattened
            .triangles
            .iter()
            .all(|triangle| !triangle.double_sided));
    }

    const WALL: &str = "4 16 0 0 0 10 0 10 10 10 10 0 10 0\n4 16 10 0 10 20 0 0 20 10 0 10 10 10\n";
    const LOW_WALL: &str = "4 16 0 0 0 20 0 0 20 10 0 0 10 0\n";
    const RIM: &str = "2 24 0 0 0 10 0 10\n2 24 10 0 10 20 0 0\n";
    const LOW_RIM: &str = "2 24 0 0 0 20 0 0\n";
    const FLOOR: &str = "3 16 0 0 0 10 0 10 10 0 -10\n3 16 10 0 10 20 0 0 10 0 -10\n";

    fn walled(own_geometry: &str) -> Files {
        let part = [
            placed(16, 0, "wall.dat"),
            placed(16, 0, "rim.dat"),
            own_geometry.to_string(),
        ]
        .concat();
        Files(HashMap::from([
            ("parts/part.dat", part),
            ("p/wall.dat", WALL.to_string()),
            ("p/8/wall.dat", LOW_WALL.to_string()),
            ("p/rim.dat", RIM.to_string()),
            ("p/8/rim.dat", LOW_RIM.to_string()),
        ]))
    }

    fn flattened(mut flattener: Flattener<'_, Files>) -> Flattened {
        flattener.flatten("parts/part.dat").expect("flattens")
    }

    #[test]
    fn a_lower_detail_primitive_is_kept_only_where_it_opens_no_edge_the_standard_one_closes() {
        let standard = |files| flattened(Flattener::new(files, Lod::Standard, &[])).triangles;
        let low = |files| flattened(Flattener::new(files, Lod::Low, &[])).triangles;
        let closed =
            |files| flattened(Flattener::new(files, Lod::Low, &[]).keeping_closed()).triangles;

        let free = walled("");
        assert_eq!(standard(&free).len(), 4);
        assert_eq!(closed(&free), low(&free));
        assert_eq!(closed(&free).len(), 2);

        let floored = walled(FLOOR);
        assert_eq!(low(&floored).len(), 4);
        assert_eq!(closed(&floored), standard(&floored));
    }

    #[test]
    fn every_flatten_lists_the_files_its_geometry_comes_from_with_the_part_first() {
        let visited = |flattened: Flattened| -> Vec<String> {
            flattened.files.into_iter().map(|file| file.path).collect()
        };
        let floored = walled(FLOOR);
        let mut closed = Flattener::new(&floored, Lod::Low, &[]).keeping_closed();
        let listed = ["parts/part.dat", "p/wall.dat", "p/8/rim.dat"];
        for _ in 0..2 {
            let flattened = closed.flatten("parts/part.dat").expect("flattens");
            assert_eq!(visited(flattened), listed);
        }
        let free = walled("");
        assert_eq!(
            visited(flattened(
                Flattener::new(&free, Lod::Low, &[]).keeping_closed()
            )),
            ["parts/part.dat", "p/8/wall.dat", "p/8/rim.dat"]
        );
    }

    #[test]
    fn keeping_closed_keeps_every_standard_crease_beside_the_lower_detail_ones() {
        let floored = walled(FLOOR);
        let standard = flattened(Flattener::new(&floored, Lod::Standard, &[])).hard_edges;
        let low = flattened(Flattener::new(&floored, Lod::Low, &[])).hard_edges;
        let closed = flattened(Flattener::new(&floored, Lod::Low, &[]).keeping_closed()).hard_edges;
        assert_eq!(standard.len(), 2);
        assert_eq!(low.len(), 1);
        for crease in standard.iter().chain(&low) {
            assert!(closed.contains(crease), "{crease:?}");
        }
    }

    struct ExactFiles;

    impl Library for ExactFiles {
        fn source(&self, path: &str) -> Option<&str> {
            match path {
                "parts/root.dat" => Some(
                    "0 Root\n1 16 10 0 0 1 0 0 0 1 0 0 0 1 child.dat\n1 16 100 0 0 -1 0 0 0 1 0 0 0 1 child.dat\n",
                ),
                "parts/child.dat" => Some(
                    "0 Child\n3 16 1 0 0 2 0 0 3 0 1\n4 16 4 0 0 5 0 0 6 0 1 7 0 1\n",
                ),
                _ => None,
            }
        }
    }

    #[test]
    fn exact_triangles_and_quads_keep_their_coordinates_after_the_flattener_is_dropped() {
        let flattened = Flattener::new(&ExactFiles, Lod::Standard, &[])
            .exact_geometry()
            .flatten("parts/root.dat")
            .unwrap();
        let xs: Vec<Vec<String>> = flattened
            .exact
            .iter()
            .map(|triangle| {
                triangle
                    .as_ref()
                    .unwrap()
                    .points()
                    .iter()
                    .map(|point| point[0].canonical())
                    .collect()
            })
            .collect();
        assert_eq!(
            xs,
            [
                ["11", "12", "13"],
                ["14", "15", "16"],
                ["14", "16", "17"],
                ["99", "97", "98"],
                ["96", "94", "95"],
                ["96", "93", "94"],
            ]
        );
        assert!(std::mem::size_of::<Option<super::ExactTriangle>>() <= 32);
    }
}
