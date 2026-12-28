use std::rc::Rc;

use rustc_hash::FxHashMap;

use crate::clearance::{Clearance, ClearanceError, Placed, NO_OBSTACLE};
use crate::polygon::{edge_normals, outline_box, Polygon, REPRESENTATION_LDU};

pub const BLOCKED: f64 = 0.0;
pub const JOINED: f64 = 1.0;
pub const STUD: f64 = 2.0;
pub const STUD_BLOCKED: f64 = 3.0;
pub const PIECE_BLOCKED: f64 = 4.0;
pub const END: f64 = -1.0;

const SIXTEENTHS_PER_LDU: f64 = 16.0;
const NO_SHAPE: f64 = -1.0;
const BOX_FLOATS: usize = 6;
const EXACT_NONE: f64 = 0.0;
const EXACT_BODY: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum HeldModelsError {
    Staging,
    UnknownClearance,
    UnknownModel,
    Clearance(ClearanceError),
}

impl From<ClearanceError> for HeldModelsError {
    fn from(error: ClearanceError) -> Self {
        Self::Clearance(error)
    }
}

struct Input<'a> {
    floats: &'a [f64],
    at: usize,
}

impl<'a> Input<'a> {
    fn new(floats: &'a [f64]) -> Self {
        Self { floats, at: 0 }
    }

    fn next(&mut self) -> Result<f64, HeldModelsError> {
        let value = *self.floats.get(self.at).ok_or(HeldModelsError::Staging)?;
        self.at += 1;
        Ok(value)
    }

    fn count(&mut self) -> Result<usize, HeldModelsError> {
        let value = self.next()?;
        if value < 0.0 || value > self.floats.len() as f64 || value.fract() != 0.0 {
            return Err(HeldModelsError::Staging);
        }
        Ok(value as usize)
    }

    fn take(&mut self, count: usize) -> Result<&'a [f64], HeldModelsError> {
        let end = self.at.checked_add(count).ok_or(HeldModelsError::Staging)?;
        let taken = self
            .floats
            .get(self.at..end)
            .ok_or(HeldModelsError::Staging)?;
        self.at = end;
        Ok(taken)
    }

    fn ids(&mut self, into: &mut Vec<i32>) -> Result<(), HeldModelsError> {
        let count = self.count()?;
        into.clear();
        into.extend(self.take(count)?.iter().map(|&id| id as i32));
        Ok(())
    }

    fn list(&mut self, each: usize) -> Result<&'a [f64], HeldModelsError> {
        let count = self.count()?;
        self.take(count.checked_mul(each).ok_or(HeldModelsError::Staging)?)
    }
}

struct Turn {
    x: f64,
    z: f64,
    cos: f64,
    sin: f64,
}

impl Turn {
    fn read(input: &mut Input<'_>) -> Result<Self, HeldModelsError> {
        let &[x, z, cos, sin] = input.take(4)? else {
            return Err(HeldModelsError::Staging);
        };
        Ok(Self { x, z, cos, sin })
    }

    fn place(&self, x: f64, z: f64) -> [f64; 2] {
        [
            self.x + self.cos * x - self.sin * z,
            self.z + self.sin * x + self.cos * z,
        ]
    }
}

struct Section {
    square: bool,
    size: f64,
    from: f64,
    to: f64,
}

struct PieceStud {
    x: f64,
    z: f64,
    shaped: bool,
    sections: Vec<Section>,
}

struct Piece {
    body: Vec<Vec<f64>>,
    raised: Vec<Vec<f64>>,
    studs: Vec<PieceStud>,
}

struct Laid {
    piece: Option<Rc<Piece>>,
    outline: Turn,
    frame: [f64; 2],
    part: Turn,
    exact: bool,
    surface: f64,
}

impl Laid {
    fn rings(&self, raised: bool) -> Vec<Vec<f64>> {
        let Some(piece) = &self.piece else {
            return Vec::new();
        };
        let rings = if raised { &piece.raised } else { &piece.body };
        rings
            .iter()
            .map(|ring| {
                let mut placed = Vec::with_capacity(ring.len());
                for &[x, z] in ring.as_chunks::<2>().0 {
                    let [x, z] = self.outline.place(x, z);
                    placed.extend([x + self.frame[0], z + self.frame[1]]);
                }
                placed
            })
            .collect()
    }
}

struct Layer {
    clearance: u32,
    bottom: f64,
    top: f64,
    exact: bool,
    raised: bool,
    placements: Vec<i32>,
    rings: Vec<Option<Vec<Vec<f64>>>>,
    skipped: Vec<bool>,
    open: bool,
}

struct Stud {
    placement: i32,
    x: f64,
    z: f64,
    shaped: bool,
    square: bool,
    size: f64,
}

struct StudLayer {
    clearance: Clearance,
    bottom: f64,
    top: f64,
    studs: Vec<Stud>,
    skipped: Vec<bool>,
    open: bool,
}

struct Band {
    layers: Vec<Layer>,
    studs: Vec<StudLayer>,
}

#[derive(Default)]
pub struct HeldModels {
    pieces: FxHashMap<u32, Rc<Piece>>,
    laid: Vec<Laid>,
    bands: Vec<Band>,
    models: FxHashMap<u32, Vec<f64>>,
    moving: Vec<i32>,
    joined: Vec<i32>,
    stud_joined: Vec<i32>,
    posed: Vec<[f64; BOX_FLOATS]>,
    hits: Vec<i32>,
    piece_joined: Vec<i32>,
    piece_skipped: Vec<i32>,
    normals: Vec<f64>,
}

fn rect_meets_section(rect: &[f64; 4], stud: &Stud) -> bool {
    let reach = stud.size - REPRESENTATION_LDU;
    if reach.is_nan() || reach <= 0.0 {
        return false;
    }
    let [min_x, min_z, max_x, max_z] = *rect;
    if stud.square {
        return min_x < stud.x + reach
            && stud.x - reach < max_x
            && min_z < stud.z + reach
            && stud.z - reach < max_z;
    }
    let dx = (min_x - stud.x).max(0.0).max(stud.x - max_x);
    let dz = (min_z - stud.z).max(0.0).max(stud.z - max_z);
    dx * dx + dz * dz < reach * reach
}

fn segment_meets_rect(a: [f64; 2], b: [f64; 2], rect: &[f64; 4]) -> bool {
    let (dx, dz) = (b[0] - a[0], b[1] - a[1]);
    let bounds = [
        (-dx, a[0] - rect[0]),
        (dx, rect[2] - a[0]),
        (-dz, a[1] - rect[1]),
        (dz, rect[3] - a[1]),
    ];
    let (mut start, mut end) = (0.0, 1.0);
    for (p, q) in bounds {
        if p == 0.0 {
            if q < 0.0 {
                return false;
            }
            continue;
        }
        let t = q / p;
        if p < 0.0 {
            if t > start {
                start = t;
            }
        } else if t < end {
            end = t;
        }
        if start > end {
            return false;
        }
    }
    true
}

fn rect_meets_rings(rect: &[f64; 4], rings: &[Vec<f64>]) -> bool {
    let shrunk = [
        rect[0] + REPRESENTATION_LDU,
        rect[1] + REPRESENTATION_LDU,
        rect[2] - REPRESENTATION_LDU,
        rect[3] - REPRESENTATION_LDU,
    ];
    if !(shrunk[0] < shrunk[2] && shrunk[1] < shrunk[3]) {
        return false;
    }
    for ring in rings {
        let points = ring.as_chunks::<2>().0;
        for (i, &a) in points.iter().enumerate() {
            if segment_meets_rect(a, points[(i + 1) % points.len()], &shrunk) {
                return true;
            }
        }
    }
    let x = (shrunk[0] + shrunk[2]) / 2.0;
    let z = (shrunk[1] + shrunk[3]) / 2.0;
    let mut inside = false;
    for ring in rings {
        let points = ring.as_chunks::<2>().0;
        let Some(&last) = points.last() else {
            continue;
        };
        let mut j = last;
        for &i in points {
            if (i[1] > z) != (j[1] > z) && x < ((j[0] - i[0]) * (z - i[1])) / (j[1] - i[1]) + i[0] {
                inside = !inside;
            }
            j = i;
        }
    }
    inside
}

fn clearance_of(
    clearances: &[Option<Clearance>],
    handle: u32,
) -> Result<&Clearance, HeldModelsError> {
    clearances
        .get(handle as usize)
        .and_then(Option::as_ref)
        .ok_or(HeldModelsError::UnknownClearance)
}

fn read_rings(input: &mut Input<'_>) -> Result<Vec<Vec<f64>>, HeldModelsError> {
    let count = input.count()?;
    let mut rings = Vec::with_capacity(count);
    for _ in 0..count {
        rings.push(input.list(2)?.to_vec());
    }
    Ok(rings)
}

fn read_piece(input: &mut Input<'_>, square_code: f64) -> Result<Piece, HeldModelsError> {
    let body = read_rings(input)?;
    let raised = read_rings(input)?;
    let count = input.count()?;
    let mut studs = Vec::with_capacity(count);
    for _ in 0..count {
        let x = input.next()?;
        let z = input.next()?;
        let shaped = input.next()? != NO_SHAPE;
        let sections = input
            .list(4)?
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[code, size, from, to]| Section {
                square: code == square_code,
                size,
                from,
                to,
            })
            .collect();
        studs.push(PieceStud {
            x,
            z,
            shaped,
            sections,
        });
    }
    Ok(Piece {
        body,
        raised,
        studs,
    })
}

fn read_layer(input: &mut Input<'_>) -> Result<Layer, HeldModelsError> {
    let clearance = input.next()? as u32;
    let bottom = input.next()?;
    let top = input.next()?;
    let exact = input.next()?;
    let mut placements = Vec::new();
    input.ids(&mut placements)?;
    let rings = if exact == EXACT_NONE {
        Vec::new()
    } else {
        vec![None; placements.len()]
    };
    Ok(Layer {
        clearance,
        bottom,
        top,
        exact: exact != EXACT_NONE,
        raised: exact != EXACT_BODY,
        placements,
        rings,
        skipped: Vec::new(),
        open: true,
    })
}

fn whole(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
}

fn read_studs(input: &mut Input<'_>, laid: &[Laid]) -> Result<StudLayer, HeldModelsError> {
    let bottom = input.next()?;
    let top = input.next()?;
    let mut clearance = Clearance::default();
    let mut studs = Vec::new();
    for &placement in input.list(1)? {
        let placement = placement as i32;
        let at = laid
            .get(placement as usize)
            .ok_or(HeldModelsError::Staging)?;
        let piece = at.piece.as_ref().ok_or(HeldModelsError::Staging)?;
        for stud in &piece.studs {
            let [x16, z16] = at.part.place(stud.x, stud.z);
            let (x, z) = (x16 / SIXTEENTHS_PER_LDU, z16 / SIXTEENTHS_PER_LDU);
            for section in &stud.sections {
                if at.surface + section.from != bottom || at.surface + section.to != top {
                    continue;
                }
                let size = section.size;
                clearance.add(&[
                    x - size,
                    z - size,
                    x + size,
                    z - size,
                    x + size,
                    z + size,
                    x - size,
                    z + size,
                ])?;
                studs.push(Stud {
                    placement,
                    x,
                    z,
                    shaped: stud.shaped && at.exact && whole(x16) && whole(z16),
                    square: section.square,
                    size,
                });
            }
        }
    }
    Ok(StudLayer {
        clearance,
        bottom,
        top,
        studs,
        skipped: Vec::new(),
        open: true,
    })
}

struct Rect {
    points: [f64; 8],
    normals: Vec<f64>,
    bounds: [f64; 4],
    raw: [f64; 4],
}

impl Rect {
    fn new() -> Self {
        Self {
            points: [0.0; 8],
            normals: Vec::with_capacity(8),
            bounds: [0.0; 4],
            raw: [0.0; 4],
        }
    }

    fn set(&mut self, posed: &[f64; BOX_FLOATS]) {
        let (min_x, min_z, max_x, max_z) = (posed[0], posed[2], posed[3], posed[5]);
        self.points = [min_x, min_z, max_x, min_z, max_x, max_z, min_x, max_z];
        self.raw = [min_x, min_z, max_x, max_z];
        self.bounds = outline_box(&self.points);
        self.normals.clear();
        edge_normals(&self.points, &mut self.normals);
    }

    fn placed(&self) -> Placed<'_> {
        Placed {
            outline: Polygon {
                points: &self.points,
                normals: &self.normals,
            },
            bounds: &self.bounds,
            x: 0.0,
            z: 0.0,
        }
    }
}

fn spans(posed: &[f64; BOX_FLOATS], bottom: f64, top: f64) -> bool {
    !(posed[1] >= top || posed[4] <= bottom)
}

fn event(out: &mut Vec<f64>, kind: f64, at: usize, id: i32) {
    out.extend([kind, at as f64, f64::from(id)]);
}

impl HeldModels {
    pub fn set_piece(&mut self, floats: &[f64], square_code: f64) -> Result<(), HeldModelsError> {
        let mut input = Input::new(floats);
        let id = input.next()? as u32;
        let piece = read_piece(&mut input, square_code)?;
        self.pieces.insert(id, Rc::new(piece));
        Ok(())
    }

    pub fn set_scene(&mut self, floats: &[f64]) -> Result<(), HeldModelsError> {
        let mut input = Input::new(floats);
        let count = input.count()?;
        let mut laid = Vec::with_capacity(count);
        for _ in 0..count {
            let piece = input.next()?;
            let piece = if piece < 0.0 {
                None
            } else {
                Some(Rc::clone(
                    self.pieces
                        .get(&(piece as u32))
                        .ok_or(HeldModelsError::UnknownModel)?,
                ))
            };
            let outline = Turn::read(&mut input)?;
            let frame = [input.next()?, input.next()?];
            let part = Turn::read(&mut input)?;
            let exact = input.next()? != 0.0;
            let surface = input.next()?;
            laid.push(Laid {
                piece,
                outline,
                frame,
                part,
                exact,
                surface,
            });
        }
        let count = input.count()?;
        let mut bands = Vec::with_capacity(count);
        for _ in 0..count {
            let layer_count = input.count()?;
            let mut layers = Vec::with_capacity(layer_count);
            for _ in 0..layer_count {
                layers.push(read_layer(&mut input)?);
            }
            let stud_count = input.count()?;
            let mut studs = Vec::with_capacity(stud_count);
            for _ in 0..stud_count {
                studs.push(read_studs(&mut input, &laid)?);
            }
            bands.push(Band { layers, studs });
        }
        self.laid = laid;
        self.bands = bands;
        Ok(())
    }

    pub fn set_model(&mut self, floats: &[f64]) -> Result<(), HeldModelsError> {
        let mut input = Input::new(floats);
        let id = input.next()? as u32;
        let boxes = input.list(BOX_FLOATS)?.to_vec();
        self.models.insert(id, boxes);
        Ok(())
    }

    pub fn clear(&mut self) {
        self.pieces.clear();
        self.laid.clear();
        self.bands.clear();
        self.models.clear();
    }

    pub fn check(
        &mut self,
        clearances: &[Option<Clearance>],
        floats: &[f64],
        out: &mut Vec<f64>,
    ) -> Result<(), HeldModelsError> {
        out.clear();
        let mut input = Input::new(floats);
        input.ids(&mut self.moving)?;
        for band in &mut self.bands {
            for layer in &mut band.layers {
                layer.skipped.clear();
                layer
                    .skipped
                    .extend(layer.placements.iter().map(|p| self.moving.contains(p)));
                layer.open = layer.skipped.iter().any(|&skipped| !skipped);
            }
            for layer in &mut band.studs {
                layer.skipped.clear();
                layer.skipped.extend(
                    layer
                        .studs
                        .iter()
                        .map(|stud| self.moving.contains(&stud.placement)),
                );
                layer.open = layer.skipped.iter().any(|&skipped| !skipped);
            }
        }
        let mut rect = Rect::new();
        let members = input.count()?;
        for _ in 0..members {
            let model = input.next()?;
            if model >= 0.0 {
                let boxes = self
                    .models
                    .get(&(model as u32))
                    .ok_or(HeldModelsError::UnknownModel)?;
                let &[x, z, y, cos, sin] = input.take(5)? else {
                    return Err(HeldModelsError::Staging);
                };
                self.posed.clear();
                for &[lo_x, lo_y, lo_z, hi_x, hi_y, hi_z] in boxes.as_chunks::<BOX_FLOATS>().0 {
                    let ax = x + cos * lo_x + sin * lo_z;
                    let az = z - sin * lo_x + cos * lo_z;
                    let bx = x + cos * hi_x + sin * hi_z;
                    let bz = z - sin * hi_x + cos * hi_z;
                    self.posed.push([
                        ax.min(bx),
                        y + lo_y,
                        az.min(bz),
                        ax.max(bx),
                        y + hi_y,
                        az.max(bz),
                    ]);
                }
                input.ids(&mut self.joined)?;
                input.ids(&mut self.stud_joined)?;
                let blocked = self.walk(clearances, &mut rect, out)?;
                let pieces = input.count()?;
                let mut done = blocked;
                for piece in 0..pieces {
                    let clearance = input.next()? as u32;
                    let outline = input.list(2)?;
                    input.ids(&mut self.piece_joined)?;
                    input.ids(&mut self.piece_skipped)?;
                    if done {
                        continue;
                    }
                    let field = clearance_of(clearances, clearance)?;
                    if field.count() == 0 {
                        continue;
                    }
                    let bounds = outline_box(outline);
                    self.normals.clear();
                    edge_normals(outline, &mut self.normals);
                    let placed = Placed {
                        outline: Polygon {
                            points: outline,
                            normals: &self.normals,
                        },
                        bounds: &bounds,
                        x: 0.0,
                        z: 0.0,
                    };
                    let hit =
                        field.blocker_except(placed, &self.piece_joined, &self.piece_skipped)?;
                    if hit != NO_OBSTACLE {
                        event(out, PIECE_BLOCKED, piece, hit);
                        done = true;
                    }
                }
            }
            out.push(END);
        }
        Ok(())
    }

    fn walk(
        &mut self,
        clearances: &[Option<Clearance>],
        rect: &mut Rect,
        out: &mut Vec<f64>,
    ) -> Result<bool, HeldModelsError> {
        let mut layer_at = 0;
        let mut stud_at = 0;
        for band in &mut self.bands {
            for layer in &mut band.layers {
                let at = layer_at;
                layer_at += 1;
                if !layer.open {
                    continue;
                }
                let field = clearance_of(clearances, layer.clearance)?;
                for posed in &self.posed {
                    if !spans(posed, layer.bottom, layer.top) {
                        continue;
                    }
                    rect.set(posed);
                    field.overlaps_into(rect.placed(), &mut self.hits)?;
                    for &hit in &self.hits {
                        let id = hit as usize;
                        let Some(&placement) = layer.placements.get(id) else {
                            break;
                        };
                        if layer.skipped[id] {
                            continue;
                        }
                        if layer.exact {
                            let raised = layer.raised;
                            let rings = layer.rings[id].get_or_insert_with(|| {
                                self.laid
                                    .get(placement as usize)
                                    .map_or_else(Vec::new, |laid| laid.rings(raised))
                            });
                            if !rect_meets_rings(&rect.raw, rings) {
                                continue;
                            }
                        }
                        if self.joined.contains(&placement) {
                            event(out, JOINED, at, hit);
                            continue;
                        }
                        event(out, BLOCKED, at, hit);
                        return Ok(true);
                    }
                }
            }
            for layer in &band.studs {
                let at = stud_at;
                stud_at += 1;
                if !layer.open {
                    continue;
                }
                for posed in &self.posed {
                    if !spans(posed, layer.bottom, layer.top) {
                        continue;
                    }
                    rect.set(posed);
                    layer
                        .clearance
                        .overlaps_into(rect.placed(), &mut self.hits)?;
                    for &hit in &self.hits {
                        let id = hit as usize;
                        let Some(stud) = layer.studs.get(id) else {
                            break;
                        };
                        if layer.skipped[id]
                            || self.stud_joined.contains(&stud.placement)
                            || !rect_meets_section(&rect.raw, stud)
                        {
                            continue;
                        }
                        if stud.shaped {
                            event(out, STUD, at, hit);
                            continue;
                        }
                        event(out, STUD_BLOCKED, at, hit);
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }
}
