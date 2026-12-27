use std::cmp::Ordering;
use std::collections::BTreeSet;

use crate::outline::{trace, SampleMask};
use crate::{
    resolve_color, Glyph, GlyphError, MAX_COLORS, MAX_PIXELS, MAX_SIDE_PIXELS, PIXELS_PER_STUD,
    SAMPLES_PER_PIXEL_SIDE,
};
use brick_ldraw::colors::{is_translucent_file_colour, ColourTable};
use brick_ldraw::flatten::INHERIT_COLOR;
use brick_math::affine::Affine;
use brick_math::units::{SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_solid::mesh::Mesh;

const SIXTEENTHS: i64 = SIXTEENTHS_PER_LDU as i64;
const STUD_SIXTEENTHS: i64 = STUD_LDU as i64 * SIXTEENTHS;
const PIXEL_SIXTEENTHS: i64 = STUD_SIXTEENTHS / PIXELS_PER_STUD as i64;
const SAMPLES: i64 = SAMPLES_PER_PIXEL_SIDE as i64;
const SAMPLE_SIXTEENTHS: i64 = PIXEL_SIXTEENTHS / SAMPLES;
const SAMPLE_CENTRE_SIXTEENTHS: i64 = SAMPLE_SIXTEENTHS / 2;
const _: () = assert!(PIXEL_SIXTEENTHS * PIXELS_PER_STUD as i64 == STUD_SIXTEENTHS);
const _: () = assert!(SAMPLE_SIXTEENTHS * SAMPLES == PIXEL_SIXTEENTHS);
const _: () = assert!(SAMPLE_CENTRE_SIXTEENTHS * 2 == SAMPLE_SIXTEENTHS);
const MAX_COORDINATE_SIXTEENTHS: f64 = (1u64 << 36) as f64;
const MAX_HEIGHT_SPAN_SIXTEENTHS: i64 = 1 << 24;
const TILE_SAMPLES: i64 = 256;
const _: () = assert!(TILE_SAMPLES % SAMPLES == 0);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Layer {
    Opaque = 0,
    Clear = 1,
}

type Point = [i64; 3];
const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;

struct PlanTriangle {
    key: u64,
    corners: [Point; 3],
    color: u32,
    layer: Layer,
}

pub(super) struct PlanTriangles<'a> {
    colours: &'a ColourTable,
    triangles: Vec<PlanTriangle>,
    reach: Option<[Point; 2]>,
}

fn sixteenths(value: f64) -> Result<i64, GlyphError> {
    let scaled = (value * SIXTEENTHS_PER_LDU as f64).round();
    if scaled.is_finite() && scaled.abs() <= MAX_COORDINATE_SIXTEENTHS {
        Ok(scaled as i64)
    } else {
        Err(GlyphError::Unplaceable)
    }
}

fn faces_up([a, b, c]: &[Point; 3]) -> bool {
    let u = [i128::from(b[X] - a[X]), i128::from(b[Z] - a[Z])];
    let v = [i128::from(c[X] - a[X]), i128::from(c[Z] - a[Z])];
    u[1] * v[0] - u[0] * v[1] > 0
}

impl<'a> PlanTriangles<'a> {
    pub(super) fn new(colours: &'a ColourTable) -> Self {
        PlanTriangles {
            colours,
            triangles: Vec::new(),
            reach: None,
        }
    }

    pub(super) fn add(
        &mut self,
        mesh: &Mesh,
        matrix: &Affine,
        inherited: u32,
        key: impl Fn(u32) -> u64,
    ) -> Result<(), GlyphError> {
        let points = mesh
            .positions
            .as_chunks::<3>()
            .0
            .iter()
            .map(|p| {
                let placed = matrix.apply([f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]);
                Ok([
                    sixteenths(placed[X])?,
                    sixteenths(placed[Y])?,
                    sixteenths(placed[Z])?,
                ])
            })
            .collect::<Result<Vec<Point>, GlyphError>>()?;
        let mirrored = matrix.determinant() < 0.0;
        for (color, corners, order) in mesh.faces_in_file_order() {
            let color = resolve_color(color, inherited);
            let layer = if self.colours.translucent(color) || is_translucent_file_colour(color) {
                Layer::Clear
            } else {
                Layer::Opaque
            };
            let mut corners = corners.map(|index| points[index as usize]);
            if mirrored {
                corners.swap(1, 2);
            }
            if faces_up(&corners) {
                let [min, max] = self.reach.get_or_insert([corners[0]; 2]);
                for corner in &corners {
                    *min = std::array::from_fn(|axis| min[axis].min(corner[axis]));
                    *max = std::array::from_fn(|axis| max[axis].max(corner[axis]));
                }
                self.triangles.push(PlanTriangle {
                    key: key(order),
                    corners,
                    color,
                    layer,
                });
            }
        }
        if self.reach.is_some_and(|reach| Extent::of(&reach).is_err()) {
            self.triangles = Vec::new();
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct SampleRect {
    x0: i64,
    z0: i64,
    x1: i64,
    z1: i64,
}

impl SampleRect {
    fn within(&self, other: &SampleRect) -> Option<SampleRect> {
        let rect = SampleRect {
            x0: self.x0.max(other.x0),
            z0: self.z0.max(other.z0),
            x1: self.x1.min(other.x1),
            z1: self.z1.min(other.z1),
        };
        (rect.x0 <= rect.x1 && rect.z0 <= rect.z1).then_some(rect)
    }
}

fn ceil_div(value: i64, divisor: i64) -> i64 {
    -(-value).div_euclid(divisor)
}

fn sample_centre(index: i64) -> i64 {
    index * SAMPLE_SIXTEENTHS + SAMPLE_CENTRE_SIXTEENTHS
}

fn sample_span(corners: &[Point; 3]) -> SampleRect {
    let low = |axis: usize| corners.iter().map(|p| p[axis]).min().unwrap_or_default();
    let high = |axis: usize| corners.iter().map(|p| p[axis]).max().unwrap_or_default();
    let first = |axis: usize| ceil_div(low(axis) - SAMPLE_CENTRE_SIXTEENTHS, SAMPLE_SIXTEENTHS);
    let last = |axis: usize| (high(axis) - SAMPLE_CENTRE_SIXTEENTHS).div_euclid(SAMPLE_SIXTEENTHS);
    SampleRect {
        x0: first(X),
        z0: first(Z),
        x1: last(X),
        z1: last(Z),
    }
}

struct Extent {
    origin_pixels: [i64; 2],
    width: i64,
    depth: i64,
    floor: i64,
}

impl Extent {
    fn of([min, max]: &[Point; 2]) -> Result<Self, GlyphError> {
        let first = [X, Z].map(|axis| min[axis].div_euclid(PIXEL_SIXTEENTHS));
        let width = (max[X].div_euclid(PIXEL_SIXTEENTHS) - first[0] + 1) as u64;
        let depth = (max[Z].div_euclid(PIXEL_SIXTEENTHS) - first[1] + 1) as u64;
        let side = u64::from(MAX_SIDE_PIXELS);
        if width > side || depth > side || width * depth > MAX_PIXELS {
            return Err(GlyphError::TooLarge { width, depth });
        }
        let height = max[Y] - min[Y];
        if height > MAX_HEIGHT_SPAN_SIXTEENTHS {
            return Err(GlyphError::TooTall { sixteenths: height });
        }
        Ok(Extent {
            origin_pixels: first,
            width: width as i64,
            depth: depth as i64,
            floor: min[Y],
        })
    }

    fn localize(&self, point: &mut Point) {
        point[X] -= self.origin_pixels[0] * PIXEL_SIXTEENTHS;
        point[Y] -= self.floor;
        point[Z] -= self.origin_pixels[1] * PIXEL_SIXTEENTHS;
    }

    fn samples(&self) -> SampleRect {
        SampleRect {
            x0: 0,
            z0: 0,
            x1: self.width * SAMPLES - 1,
            z1: self.depth * SAMPLES - 1,
        }
    }
}

struct Edge {
    from: [i64; 2],
    step: [i64; 2],
}

impl Edge {
    fn at(&self, x: i64, z: i64) -> i64 {
        self.step[1] * (x - self.from[0]) - self.step[0] * (z - self.from[1])
    }
}

struct Plane {
    anchor: Point,
    normal: [i64; 3],
}

impl Plane {
    fn through([a, b, c]: &[Point; 3]) -> Self {
        let u = [b[X] - a[X], b[Y] - a[Y], b[Z] - a[Z]];
        let v = [c[X] - a[X], c[Y] - a[Y], c[Z] - a[Z]];
        Plane {
            anchor: *a,
            normal: [
                u[Y] * v[Z] - u[Z] * v[Y],
                u[Z] * v[X] - u[X] * v[Z],
                u[X] * v[Y] - u[Y] * v[X],
            ],
        }
    }

    fn scaled_height(&self, x: i64, z: i64) -> i128 {
        i128::from(self.anchor[Y]) * i128::from(self.normal[Y])
            - i128::from(self.normal[X]) * i128::from(x - self.anchor[X])
            - i128::from(self.normal[Z]) * i128::from(z - self.anchor[Z])
    }
}

struct Top {
    filled: Vec<bool>,
    height: Vec<i128>,
    scale: Vec<i64>,
    color: Vec<u32>,
    face: Vec<u32>,
}

impl Top {
    fn new(samples: usize) -> Self {
        Top {
            filled: vec![false; samples],
            height: vec![0; samples],
            scale: vec![1; samples],
            color: vec![0; samples],
            face: vec![0; samples],
        }
    }

    fn above(&self, at: usize, other: &Top) -> bool {
        self.height[at] * i128::from(other.scale[at])
            > other.height[at] * i128::from(self.scale[at])
    }

    fn offer(&mut self, at: usize, height: i128, scale: i64, color: u32, face: u32) {
        if self.filled[at]
            && height * i128::from(self.scale[at]) <= self.height[at] * i128::from(scale)
        {
            return;
        }
        self.filled[at] = true;
        self.height[at] = height;
        self.scale[at] = scale;
        self.color[at] = color;
        self.face[at] = face;
    }

    fn seen(&self, at: usize, layer: Layer) -> Seen {
        Seen {
            layer,
            color: self.color[at],
            face: self.face[at],
            height: whole_sixteenths(self.height[at], self.scale[at]),
        }
    }
}

struct Seen {
    layer: Layer,
    color: u32,
    face: u32,
    height: i64,
}

fn whole_sixteenths(height: i128, scale: i64) -> i64 {
    match i64::try_from(height) {
        Ok(height) => height.div_euclid(scale),
        Err(_) => height.div_euclid(i128::from(scale)) as i64,
    }
}

struct Tile {
    rect: SampleRect,
    opaque: Top,
    clear: Top,
}

impl Tile {
    fn new() -> Self {
        let samples = (TILE_SAMPLES * TILE_SAMPLES) as usize;
        Tile {
            rect: SampleRect {
                x0: 0,
                z0: 0,
                x1: -1,
                z1: -1,
            },
            opaque: Top::new(samples),
            clear: Top::new(samples),
        }
    }

    fn reset(&mut self, rect: SampleRect) {
        self.rect = rect;
        self.opaque.filled.fill(false);
        self.clear.filled.fill(false);
    }

    fn index(rect: &SampleRect, x: i64, z: i64) -> usize {
        ((x - rect.x0) + TILE_SAMPLES * (z - rect.z0)) as usize
    }

    fn draw(&mut self, triangle: &PlanTriangle, face: u32) {
        let Some(span) = sample_span(&triangle.corners).within(&self.rect) else {
            return;
        };
        let [a, b, c] = triangle.corners;
        let plane = Plane::through(&triangle.corners);
        let edges = [(a, b), (b, c), (c, a)].map(|(p, q)| Edge {
            from: [p[X], p[Z]],
            step: [q[X] - p[X], q[Z] - p[Z]],
        });
        let steps = edges
            .each_ref()
            .map(|edge| edge.step[1] * SAMPLE_SIXTEENTHS);
        let rect = self.rect;
        let top = match triangle.layer {
            Layer::Opaque => &mut self.opaque,
            Layer::Clear => &mut self.clear,
        };
        for sz in span.z0..=span.z1 {
            let cz = sample_centre(sz);
            let (mut low, mut high) = (span.x0, span.x1);
            for (edge, step) in edges.iter().zip(steps) {
                let weight = edge.at(sample_centre(span.x0), cz);
                if step > 0 {
                    low = low.max(span.x0 - weight.div_euclid(step));
                } else if step < 0 {
                    high = high.min(span.x0 + weight.div_euclid(-step));
                } else if weight < 0 {
                    high = low - 1;
                }
            }
            for sx in low..=high {
                top.offer(
                    Tile::index(&rect, sx, sz),
                    plane.scaled_height(sample_centre(sx), cz),
                    plane.normal[Y],
                    triangle.color,
                    face,
                );
            }
        }
    }

    fn sample(&self, x: i64, z: i64, colours: &ColourTable) -> Option<Seen> {
        let at = Tile::index(&self.rect, x, z);
        match (self.opaque.filled[at], self.clear.filled[at]) {
            (true, true) if self.clear.above(at, &self.opaque) => Some(Seen {
                color: clear_over_opaque(self.clear.color[at], self.opaque.color[at], colours),
                ..self.clear.seen(at, Layer::Opaque)
            }),
            (true, _) => Some(self.opaque.seen(at, Layer::Opaque)),
            (false, true) => Some(self.clear.seen(at, Layer::Clear)),
            (false, false) => None,
        }
    }
}

fn clear_over_opaque(clear: u32, opaque: u32, colours: &ColourTable) -> u32 {
    if clear == INHERIT_COLOR || opaque == INHERIT_COLOR {
        return opaque;
    }
    match (colours.value(clear), colours.value(opaque)) {
        (Some(top), Some(below)) => top.over(below),
        _ => opaque,
    }
}

struct Shade {
    layer: Layer,
    color: u32,
    count: u32,
    face: u32,
    height: i64,
}

impl Shade {
    fn shows_before(&self, other: &Shade) -> Ordering {
        (self.layer as u8)
            .cmp(&(other.layer as u8))
            .then(other.count.cmp(&self.count))
            .then(self.face.cmp(&other.face))
    }
}

#[derive(Default)]
struct Tally {
    shades: Vec<Shade>,
}

impl Tally {
    fn add(&mut self, seen: &Seen) {
        match self
            .shades
            .iter_mut()
            .find(|held| held.color == seen.color && held.layer == seen.layer)
        {
            Some(held) => {
                held.count += 1;
                held.face = held.face.min(seen.face);
                held.height = held.height.max(seen.height);
            }
            None => self.shades.push(Shade {
                layer: seen.layer,
                color: seen.color,
                count: 1,
                face: seen.face,
                height: seen.height,
            }),
        }
    }

    fn pixel(&self) -> Option<Pixel> {
        let first = self.shades.iter().min_by(|a, b| a.shows_before(b))?;
        let second = self
            .shades
            .iter()
            .filter(|shade| shade.color != first.color)
            .min_by(|a, b| a.shows_before(b));
        let covered: u32 = self.shades.iter().map(|shade| shade.count).sum();
        let share = second.map_or(0, |second| {
            let both = first.count + second.count;
            (covered * second.count + both / 2) / both
        });
        Some(Pixel {
            coverage: covered as u8,
            color: first.color,
            blend: second.map_or(first.color, |second| second.color),
            share: share as u8,
            height: first.height,
        })
    }
}

#[derive(Clone, Copy, Default)]
struct Pixel {
    coverage: u8,
    color: u32,
    blend: u32,
    share: u8,
    height: i64,
}

struct Pixels {
    width: i64,
    depth: i64,
    pixels: Vec<Pixel>,
}

impl Pixels {
    fn new(width: i64, depth: i64) -> Self {
        Pixels {
            width,
            depth,
            pixels: vec![Pixel::default(); (width * depth) as usize],
        }
    }

    fn resolve(&mut self, tile: &Tile, mask: &mut SampleMask, colours: &ColourTable) {
        let rect = &tile.rect;
        let mut tally = Tally::default();
        for pz in rect.z0 / SAMPLES..=rect.z1 / SAMPLES {
            for px in rect.x0 / SAMPLES..=rect.x1 / SAMPLES {
                tally.shades.clear();
                for sz in pz * SAMPLES..(pz + 1) * SAMPLES {
                    for sx in px * SAMPLES..(px + 1) * SAMPLES {
                        if let Some(seen) = tile.sample(sx, sz, colours) {
                            tally.add(&seen);
                            mask.set(sx as usize, sz as usize);
                        }
                    }
                }
                if let Some(pixel) = tally.pixel() {
                    self.pixels[(px + self.width * pz) as usize] = pixel;
                }
            }
        }
    }

    fn covered_bounds(&self) -> Option<SampleRect> {
        let mut bounds: Option<SampleRect> = None;
        for z in 0..self.depth {
            for x in 0..self.width {
                if self.pixels[(x + self.width * z) as usize].coverage == 0 {
                    continue;
                }
                let held = bounds.get_or_insert(SampleRect {
                    x0: x,
                    z0: z,
                    x1: x,
                    z1: z,
                });
                held.x0 = held.x0.min(x);
                held.x1 = held.x1.max(x);
                held.z1 = held.z1.max(z);
            }
        }
        bounds
    }
}

pub(super) fn rasterize(plan: PlanTriangles) -> Result<Glyph, GlyphError> {
    let colours = plan.colours;
    let Some(extent) = plan.reach.as_ref().map(Extent::of).transpose()? else {
        return Ok(Glyph::empty());
    };
    let mut triangles = plan.triangles;
    brick_math::sort_by_key(&mut triangles, |triangle| triangle.key);
    let samples = extent.samples();
    let tiles_wide = ceil_div(samples.x1 + 1, TILE_SAMPLES);
    let tiles_deep = ceil_div(samples.z1 + 1, TILE_SAMPLES);
    let mut bins: Vec<Vec<u32>> = vec![Vec::new(); (tiles_wide * tiles_deep) as usize];
    for (index, triangle) in triangles.iter_mut().enumerate() {
        for corner in &mut triangle.corners {
            extent.localize(corner);
        }
        let Some(span) = sample_span(&triangle.corners).within(&samples) else {
            continue;
        };
        for tz in span.z0 / TILE_SAMPLES..=span.z1 / TILE_SAMPLES {
            for tx in span.x0 / TILE_SAMPLES..=span.x1 / TILE_SAMPLES {
                bins[(tx + tiles_wide * tz) as usize].push(index as u32);
            }
        }
    }
    let mut mask = SampleMask::new((samples.x1 + 1) as usize, (samples.z1 + 1) as usize);
    let mut pixels = Pixels::new(extent.width, extent.depth);
    let mut tile = Tile::new();
    for tz in 0..tiles_deep {
        for tx in 0..tiles_wide {
            let bin = &bins[(tx + tiles_wide * tz) as usize];
            if bin.is_empty() {
                continue;
            }
            tile.reset(SampleRect {
                x0: tx * TILE_SAMPLES,
                z0: tz * TILE_SAMPLES,
                x1: ((tx + 1) * TILE_SAMPLES - 1).min(samples.x1),
                z1: ((tz + 1) * TILE_SAMPLES - 1).min(samples.z1),
            });
            for &index in bin {
                tile.draw(&triangles[index as usize], index);
            }
            pixels.resolve(&tile, &mut mask, colours);
        }
    }
    match pixels.covered_bounds() {
        Some(crop) => cropped(&extent, &pixels, &crop, &mask),
        None => Ok(Glyph::empty()),
    }
}

fn cropped(
    extent: &Extent,
    pixels: &Pixels,
    crop: &SampleRect,
    mask: &SampleMask,
) -> Result<Glyph, GlyphError> {
    let width = crop.x1 - crop.x0 + 1;
    let depth = crop.z1 - crop.z0 + 1;
    let shown: Vec<Pixel> = (crop.z0..=crop.z1)
        .flat_map(|z| (crop.x0..=crop.x1).map(move |x| (x + pixels.width * z) as usize))
        .map(|at| pixels.pixels[at])
        .collect();
    let covered = || shown.iter().filter(|pixel| pixel.coverage > 0);
    let palette: Vec<u32> = covered()
        .flat_map(|pixel| [pixel.color, pixel.blend])
        .collect::<BTreeSet<u32>>()
        .into_iter()
        .collect();
    if palette.len() > MAX_COLORS {
        return Err(GlyphError::TooManyColors {
            colors: palette.len(),
        });
    }
    let index_of = |coverage: u8, color: u32| match (coverage, palette.binary_search(&color)) {
        (0, _) | (_, Err(_)) => 0,
        (_, Ok(index)) => index as u16,
    };
    let height_ldu = |height: i64| (extent.floor + height).div_euclid(SIXTEENTHS);
    let top = covered()
        .map(|pixel| height_ldu(pixel.height))
        .max()
        .unwrap_or_default();
    let mut drop = 0;
    let drops = shown
        .iter()
        .map(|pixel| {
            if pixel.coverage > 0 {
                drop = u16::try_from(top - height_ldu(pixel.height)).unwrap_or(u16::MAX);
            }
            drop
        })
        .collect();
    let origin_x =
        i32::try_from(extent.origin_pixels[0] + crop.x0).map_err(|_| GlyphError::Unplaceable)?;
    let origin_z =
        i32::try_from(extent.origin_pixels[1] + crop.z0).map_err(|_| GlyphError::Unplaceable)?;
    Ok(Glyph {
        origin: [origin_x, origin_z],
        width: width as u32,
        depth: depth as u32,
        top: i32::try_from(top).map_err(|_| GlyphError::Unplaceable)?,
        coverage: shown.iter().map(|pixel| pixel.coverage).collect(),
        color_index: shown
            .iter()
            .map(|pixel| index_of(pixel.coverage, pixel.color))
            .collect(),
        blend_index: shown
            .iter()
            .map(|pixel| match pixel.share {
                0 => 0,
                _ => index_of(pixel.coverage, pixel.blend),
            })
            .collect(),
        blend_share: shown.iter().map(|pixel| pixel.share).collect(),
        drops,
        colors: palette,
        outline: trace(
            mask,
            (crop.x0 * SAMPLES) as usize..((crop.x1 + 1) * SAMPLES) as usize,
            (crop.z0 * SAMPLES) as usize..((crop.z1 + 1) * SAMPLES) as usize,
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_solid::mesh::ColorGroup;

    #[test]
    fn a_plan_already_past_what_a_glyph_holds_keeps_no_triangles_and_still_reports_its_whole_span()
    {
        let seen_from_both_sides = Mesh {
            positions: vec![0.0, 0.0, 0.0, 20.0, 0.0, 0.0, 0.0, 0.0, 20.0],
            normals: Vec::new(),
            groups: vec![ColorGroup {
                color: 4,
                indices: vec![0, 1, 2, 0, 2, 1],
            }],
            file_order: vec![0, 1],
        };
        let colours = ColourTable::default();
        let mut plan = PlanTriangles::new(&colours);
        let beyond_a_side = MAX_SIDE_PIXELS / PIXELS_PER_STUD + 1;
        let kept: Vec<usize> = [0, 1, beyond_a_side, beyond_a_side + 1]
            .iter()
            .map(|&studs| {
                let x = f64::from(studs) * f64::from(STUD_LDU);
                let matrix = Affine {
                    m: [1.0, 0.0, 0.0, x, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
                };
                plan.add(&seen_from_both_sides, &matrix, INHERIT_COLOR, u64::from)
                    .expect("the corner is placeable");
                plan.triangles.len()
            })
            .collect();
        assert_eq!(kept, [1, 2, 0, 0]);
        assert_eq!(
            rasterize(plan).err(),
            Some(GlyphError::TooLarge {
                width: u64::from((beyond_a_side + 2) * PIXELS_PER_STUD + 1),
                depth: u64::from(PIXELS_PER_STUD + 1),
            })
        );
    }
}
