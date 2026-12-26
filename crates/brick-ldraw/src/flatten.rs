use std::collections::{HashMap, HashSet, VecDeque};
use std::ops::Range;
use std::rc::Rc;

use crate::ldraw::{self, ExactNumbers, LdrawFile, Line, Winding};
use crate::library::{resolve_reference, Library, Lod};
use crate::malformed::{non_finite, record, unplaceable, Malformation, MalformedGeometry};
use crate::pieces::PieceMap;
use crate::round::{unit_round, UnitShape};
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

struct Frame {
    matrix: Affine,
    color: u32,
    flipped: bool,
    culling: bool,
    depth: usize,
    trail: Vec<u32>,
    exact: Exactness,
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
        }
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
        if let Some(file) = self.parsed.get(path) {
            return Some(Rc::clone(file));
        }
        let file = self.parse(path)?;
        out.files.push(VisitedFile {
            path: path.to_string(),
            header: file.header.clone(),
        });
        Some(file)
    }

    fn parse(&mut self, path: &str) -> Option<Rc<LdrawFile>> {
        if let Some(file) = self.parsed.get(path) {
            return Some(Rc::clone(file));
        }
        let file = if self.exact {
            Rc::new(ldraw::parse_exact(self.library.source(path)?))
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
        self.first_unresolved = None;
        self.root = path.to_string();
        self.malformed.clear();
        let mut out = Flattened::default();
        let frame = Frame {
            matrix: Affine::IDENTITY,
            color: INHERIT_COLOR,
            flipped: false,
            culling: true,
            depth: 0,
            trail: Vec::new(),
            exact: if self.exact {
                Exactness::Matrix(Rc::new(ExactAffine::identity()))
            } else {
                Exactness::Off
            },
        };
        let file = self
            .load(path, &mut out)
            .ok_or_else(|| FlattenError::Unresolved {
                reference: path.to_string(),
                from: String::new(),
            })?;
        let walked = self
            .expansion(path, &file, 0, &mut HashMap::new(), &mut out)
            .and_then(|expanded| {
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
                    let Some((child_path, child)) = self.child(reference, path, out) else {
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
                    };
                    let first = out.triangles.len();
                    self.walk(&child_path, &child, &child_frame, out)?;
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
                    let culling = frame.culling && certified;
                    let exact = ExactLine {
                        file,
                        index,
                        corners: [0, 1, 2],
                    };
                    emit(out, frame, *color, culling, winding, *points, exact);
                }
                Line::Quad { color, points } => {
                    let placed = points.map(|point| frame.matrix.apply(point));
                    self.check_line(path, points.as_flattened(), placed.as_flattened());
                    let culling = frame.culling && certified;
                    emit(
                        out,
                        frame,
                        *color,
                        culling,
                        winding,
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
                        culling,
                        winding,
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

fn emit(
    out: &mut Flattened,
    frame: &Frame,
    color: u32,
    culling: bool,
    winding: Winding,
    points: [Vec3; 3],
    exact: ExactLine,
) {
    let transformed = [
        frame.matrix.apply(points[0]),
        frame.matrix.apply(points[1]),
        frame.matrix.apply(points[2]),
    ];
    let clockwise = (winding == Winding::Cw) ^ frame.flipped;
    let ordered = if clockwise {
        [transformed[0], transformed[2], transformed[1]]
    } else {
        transformed
    };
    out.triangles.push(Triangle {
        color: resolve_color(color, frame.color),
        points: ordered,
        double_sided: !culling,
    });
    match &frame.exact {
        Exactness::Off => {}
        Exactness::Unavailable => out.exact.push(None),
        Exactness::Matrix(matrix) => out.exact.push(exact.triangle(matrix, clockwise)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Files;

    impl Library for Files {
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
        let flattened = Flattener::new(&Files, Lod::Standard, &[])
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
        assert!(std::mem::size_of::<Option<ExactTriangle>>() <= 32);
    }
}
