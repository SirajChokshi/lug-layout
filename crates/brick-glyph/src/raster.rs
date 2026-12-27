use std::array::from_fn;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::ops::{Range, RangeInclusive};
use std::rc::Rc;

use crate::outline::{trace, SampleMask};
use crate::{
    resolve_color, Glyph, GlyphError, MAX_COLORS, MAX_PIXELS, MAX_SIDE_PIXELS, PIXELS_PER_STUD,
    SAMPLES_PER_PIXEL_SIDE,
};
use brick_geom::top_view::{
    runs, view_from_above, Tile, Triangle, MAX_HEIGHT, MAX_SIDE, SAMPLE_STEP, TILE_SIDE,
    TILE_WORDS, WORD_BITS,
};
use brick_ldraw::colors::{is_translucent_file_colour, ColourTable};
use brick_ldraw::flatten::INHERIT_COLOR;
use brick_math::affine::Affine;
use brick_math::units::{SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_solid::mesh::Mesh;
use rustc_hash::FxHashMap;

const SIXTEENTHS: i64 = SIXTEENTHS_PER_LDU as i64;
const STUD_SIXTEENTHS: i64 = STUD_LDU as i64 * SIXTEENTHS;
const PIXEL_SIXTEENTHS: i64 = STUD_SIXTEENTHS / PIXELS_PER_STUD as i64;
const PIXEL_SAMPLES: usize = SAMPLES_PER_PIXEL_SIDE as usize;
const PIXEL_BITS: u64 = (1 << PIXEL_SAMPLES) - 1;
const _: () = assert!(PIXEL_SIXTEENTHS * PIXELS_PER_STUD as i64 == STUD_SIXTEENTHS);
const _: () = assert!(SAMPLE_STEP * PIXEL_SAMPLES as i64 == PIXEL_SIXTEENTHS);
const _: () = assert!(MAX_SIDE_PIXELS as i64 * PIXEL_SIXTEENTHS <= MAX_SIDE);
const _: () = assert!(WORD_BITS.is_multiple_of(PIXEL_SAMPLES));
const PAST_PLACEABLE_LDU: f64 = ((1u64 << 36) as f64 + 0.5) / SIXTEENTHS_PER_LDU as f64;
const ALMOST_HALF: f64 = 0.5_f64.next_down();

type Point = [i64; 3];
const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;

struct PlanTriangle {
    key: u64,
    placed: Triangle,
    color: u32,
}

impl AsRef<Triangle> for PlanTriangle {
    fn as_ref(&self) -> &Triangle {
        &self.placed
    }
}

pub(super) struct PlanTriangles<'a> {
    colours: &'a ColourTable,
    faces: FxHashMap<*const Mesh, Rc<Vec<Face>>>,
    triangles: Vec<PlanTriangle>,
    reach: Option<[Point; 2]>,
}

fn whole_sixteenths(value: f64) -> i64 {
    let scaled = value * SIXTEENTHS_PER_LDU as f64;
    (scaled + ALMOST_HALF.copysign(scaled)) as i64
}

fn faces_up([a, b, c]: &[Point; 3]) -> bool {
    let sides = [b[X] - a[X], b[Z] - a[Z], c[X] - a[X], c[Z] - a[Z]];
    match sides.map(i32::try_from) {
        [Ok(ux), Ok(uz), Ok(vx), Ok(vz)] => {
            i64::from(uz) * i64::from(vx) > i64::from(ux) * i64::from(vz)
        }
        _ => {
            let [ux, uz, vx, vz] = sides.map(i128::from);
            uz * vx > ux * vz
        }
    }
}

type Face = (u32, [u32; 3], u32);

pub(super) struct PlacedMesh {
    faces: Rc<Vec<Face>>,
    points: Vec<Point>,
    inherited: u32,
    mirrored: bool,
}

impl PlacedMesh {
    pub(super) fn faces(&self) -> usize {
        self.faces.len()
    }

    pub(super) fn faces_before(&self, file_order: u32) -> usize {
        self.faces
            .partition_point(|&(_, _, order)| order < file_order)
    }
}

impl<'a> PlanTriangles<'a> {
    pub(super) fn new(colours: &'a ColourTable) -> Self {
        PlanTriangles {
            colours,
            faces: FxHashMap::default(),
            triangles: Vec::new(),
            reach: None,
        }
    }

    pub(super) fn place(
        &mut self,
        mesh: &'a Mesh,
        matrix: &Affine,
        inherited: u32,
    ) -> Result<PlacedMesh, GlyphError> {
        let mut placeable = true;
        let points = (mesh.positions.as_chunks::<3>().0.iter())
            .map(|point| {
                let placed = matrix.apply(point.map(f64::from));
                placeable &= placed.iter().all(|at| at.abs() < PAST_PLACEABLE_LDU);
                placed.map(whole_sixteenths)
            })
            .collect();
        if !placeable {
            return Err(GlyphError::Unplaceable);
        }
        let faces = self
            .faces
            .entry(mesh)
            .or_insert_with(|| Rc::new(mesh.faces_in_file_order()));
        Ok(PlacedMesh {
            faces: Rc::clone(faces),
            points,
            inherited,
            mirrored: matrix.determinant() < 0.0,
        })
    }

    pub(super) fn add(&mut self, mesh: &PlacedMesh, faces: Range<usize>, key: impl Fn(u32) -> u64) {
        let colours = self.colours;
        let shade = |color: u32| {
            let color = resolve_color(color, mesh.inherited);
            let clear = colours.translucent(color) || is_translucent_file_colour(color);
            (color, clear)
        };
        for same in mesh.faces[faces].chunk_by(|a, b| a.0 == b.0) {
            let (color, clear) = shade(same[0].0);
            for &(_, corners, order) in same {
                let mut corners = corners.map(|index| mesh.points[index as usize]);
                if mesh.mirrored {
                    corners.swap(1, 2);
                }
                if faces_up(&corners) {
                    let [min, max] = self.reach.get_or_insert([corners[0]; 2]);
                    for corner in &corners {
                        *min = from_fn(|axis| min[axis].min(corner[axis]));
                        *max = from_fn(|axis| max[axis].max(corner[axis]));
                    }
                    self.triangles.push(PlanTriangle {
                        key: key(order),
                        placed: Triangle { corners, clear },
                        color,
                    });
                }
            }
        }
        if self.reach.is_some_and(|reach| Extent::of(&reach).is_err()) {
            self.triangles = Vec::new();
        }
    }
}

struct Extent {
    origin_pixels: [i64; 2],
    width: usize,
    depth: usize,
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
        if height > MAX_HEIGHT {
            return Err(GlyphError::TooTall { sixteenths: height });
        }
        Ok(Extent {
            origin_pixels: first,
            width: width as usize,
            depth: depth as usize,
            floor: min[Y],
        })
    }

    fn localize(&self, point: &mut Point) {
        point[X] -= self.origin_pixels[0] * PIXEL_SIXTEENTHS;
        point[Y] -= self.floor;
        point[Z] -= self.origin_pixels[1] * PIXEL_SIXTEENTHS;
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
    clear: bool,
    color: u32,
    count: u32,
    face: u32,
}

impl Shade {
    fn shows_before(&self, other: &Shade) -> Ordering {
        (self.clear.cmp(&other.clear))
            .then(other.count.cmp(&self.count))
            .then(self.face.cmp(&other.face))
    }
}

struct Seen {
    shade: usize,
    face: u32,
    row: usize,
    columns: Range<usize>,
}

struct Pixel {
    coverage: u8,
    color: u32,
    blend: u32,
    share: u8,
    height: i64,
}

struct PixelView<'a> {
    triangles: &'a [PlanTriangle],
    colours: &'a ColourTable,
    shades: Vec<Shade>,
    seen: Vec<Seen>,
}

impl PixelView<'_> {
    fn color(&self, face: u32) -> u32 {
        self.triangles[face as usize].color
    }

    fn add(&mut self, clear: bool, color: u32, face: u32, row: usize, columns: Range<usize>) {
        let count = columns.len() as u32;
        let same = |held: &Shade| held.color == color && held.clear == clear;
        let shade = match self.shades.iter().position(same) {
            Some(shade) => {
                let held = &mut self.shades[shade];
                held.count += count;
                held.face = held.face.min(face);
                shade
            }
            None => {
                self.shades.push(Shade {
                    clear,
                    color,
                    count,
                    face,
                });
                self.shades.len() - 1
            }
        };
        self.seen.push(Seen {
            shade,
            face,
            row,
            columns,
        });
    }

    fn add_faces(&mut self, clear: bool, held: u64, faces: &[u32], row: usize, start: usize) {
        for run in runs(held) {
            let mut from = start + run.start;
            for same in faces[run].chunk_by(|a, b| a == b) {
                let to = from + same.len();
                self.add(clear, self.color(same[0]), same[0], row, from..to);
                from = to;
            }
        }
    }

    fn look(&mut self, tile: &Tile<PlanTriangle>, top: usize, word: usize, pixel: u64) {
        self.shades.clear();
        self.seen.clear();
        let start = word * WORD_BITS;
        for row in top..top + PIXEL_SAMPLES {
            let (opaque, opaque_faces) = tile.opaque(row, word);
            let (clear, clear_faces) = tile.clear(row, word);
            let [opaque, clear] = [opaque & pixel, clear & pixel];
            if opaque == 0 || clear == 0 {
                self.add_faces(false, opaque, opaque_faces, row, start);
                self.add_faces(true, clear, clear_faces, row, start);
                continue;
            }
            for bit in runs(opaque | clear).flatten() {
                let [below, above] = [opaque_faces[bit], clear_faces[bit]];
                let holds = |held: u64| held & (1 << bit) != 0;
                let column = start + bit;
                let columns = column..column + 1;
                if !holds(opaque) {
                    self.add(true, self.color(above), above, row, columns);
                } else if holds(clear) && tile.clear_is_above(row, column) {
                    let blend =
                        clear_over_opaque(self.color(above), self.color(below), self.colours);
                    self.add(false, blend, above, row, columns);
                } else {
                    self.add(false, self.color(below), below, row, columns);
                }
            }
        }
    }

    fn pixel(&self, tile: &Tile<PlanTriangle>) -> Option<Pixel> {
        let ranked = || self.shades.iter().enumerate();
        let (shown, first) = ranked().min_by(|(_, a), (_, b)| a.shows_before(b))?;
        let second = ranked()
            .map(|(_, shade)| shade)
            .filter(|shade| shade.color != first.color)
            .min_by(|a, b| a.shows_before(b));
        let covered: u32 = self.shades.iter().map(|shade| shade.count).sum();
        let share = second.map_or(0, |second| {
            let both = first.count + second.count;
            (covered * second.count + both / 2) / both
        });
        let height = self
            .seen
            .iter()
            .filter(|seen| seen.shade == shown)
            .map(|seen| tile.highest_along(seen.face, seen.row, seen.columns.clone()))
            .max()?;
        Some(Pixel {
            coverage: covered as u8,
            color: first.color,
            blend: second.map_or(first.color, |second| second.color),
            share: share as u8,
            height,
        })
    }
}

#[derive(Default)]
struct Palette {
    places: BTreeMap<u32, usize>,
    last: Option<(u32, usize)>,
}

impl Palette {
    fn place(&mut self, color: u32) -> usize {
        match self.last {
            Some((held, place)) if held == color => place,
            _ => {
                let next = self.places.len();
                let place = *self.places.entry(color).or_insert(next);
                self.last = Some((color, place));
                place
            }
        }
    }

    fn ranks(&self) -> Vec<u16> {
        let mut ranks = vec![0; self.places.len()];
        for (rank, &place) in self.places.values().enumerate() {
            ranks[place] = rank as u16;
        }
        ranks
    }
}

struct Pixels {
    width: usize,
    coverage: Vec<u8>,
    color: Vec<u16>,
    blend: Vec<u16>,
    share: Vec<u8>,
    height: Vec<i32>,
    palette: Palette,
    covered: Option<[RangeInclusive<usize>; 2]>,
}

impl Pixels {
    fn new(width: usize, depth: usize) -> Self {
        let pixels = width * depth;
        Pixels {
            width,
            coverage: vec![0; pixels],
            color: vec![0; pixels],
            blend: vec![0; pixels],
            share: vec![0; pixels],
            height: vec![0; pixels],
            palette: Palette::default(),
            covered: None,
        }
    }

    fn set(&mut self, at: usize, pixel: &Pixel) {
        self.coverage[at] = pixel.coverage;
        self.color[at] = self.palette.place(pixel.color) as u16;
        self.blend[at] = self.palette.place(pixel.blend) as u16;
        self.share[at] = pixel.share;
        self.height[at] = pixel.height as i32;
    }

    fn include(&mut self, columns: RangeInclusive<usize>, row: usize) {
        let [x, z] = self.covered.take().unwrap_or([columns.clone(), row..=row]);
        self.covered = Some([
            *x.start().min(columns.start())..=*x.end().max(columns.end()),
            *z.start().min(&row)..=*z.end().max(&row),
        ]);
    }

    fn resolve(&mut self, tile: &Tile<PlanTriangle>, view: &mut PixelView, mask: &mut SampleMask) {
        let [left, back] = tile.origin();
        for top in (0..TILE_SIDE).step_by(PIXEL_SAMPLES) {
            for word in 0..TILE_WORDS {
                let rows: [u64; PIXEL_SAMPLES] =
                    from_fn(|row| tile.opaque(top + row, word).0 | tile.clear(top + row, word).0);
                let shown = rows.iter().fold(0, |all, row| all | row);
                if shown == 0 {
                    continue;
                }
                let [x, z] = [left + word * WORD_BITS, back + top];
                for (row, &bits) in rows.iter().enumerate() {
                    mask.cover(x, z + row, bits);
                }
                let first = (x + shown.trailing_zeros() as usize) / PIXEL_SAMPLES;
                let last = (x + shown.ilog2() as usize) / PIXEL_SAMPLES;
                self.include(first..=last, z / PIXEL_SAMPLES);
                for column in first..=last {
                    let pixel = PIXEL_BITS << (column * PIXEL_SAMPLES - x);
                    if shown & pixel == 0 {
                        continue;
                    }
                    view.look(tile, top, word, pixel);
                    if let Some(pixel) = view.pixel(tile) {
                        self.set(column + self.width * (z / PIXEL_SAMPLES), &pixel);
                    }
                }
            }
        }
    }
}

fn cropped<T: Copy>(
    mut values: Vec<T>,
    stride: usize,
    [x, z]: &[RangeInclusive<usize>; 2],
) -> Vec<T> {
    let width = x.end() - x.start() + 1;
    let mut kept = 0;
    for row in z.clone() {
        let from = row * stride + x.start();
        values.copy_within(from..from + width, kept);
        kept += width;
    }
    values.truncate(kept);
    values
}

pub(super) fn rasterize(plan: PlanTriangles) -> Result<Glyph, GlyphError> {
    let Some(extent) = plan.reach.as_ref().map(Extent::of).transpose()? else {
        return Ok(Glyph::empty());
    };
    let mut triangles = plan.triangles;
    brick_math::sort_by_key(&mut triangles, |triangle| triangle.key);
    for triangle in &mut triangles {
        for corner in &mut triangle.placed.corners {
            extent.localize(corner);
        }
    }
    let samples = [extent.width, extent.depth].map(|side| side * PIXEL_SAMPLES);
    let mut mask = SampleMask::new(samples[0], samples[1]);
    let mut pixels = Pixels::new(extent.width, extent.depth);
    let mut view = PixelView {
        triangles: &triangles,
        colours: plan.colours,
        shades: Vec::new(),
        seen: Vec::new(),
    };
    view_from_above(&triangles, samples, |tile| {
        pixels.resolve(tile, &mut view, &mut mask);
    });
    match pixels.covered.take() {
        Some(covered) => glyph(&extent, pixels, &covered, &mask),
        None => Ok(Glyph::empty()),
    }
}

fn glyph(
    extent: &Extent,
    pixels: Pixels,
    covered: &[RangeInclusive<usize>; 2],
    mask: &SampleMask,
) -> Result<Glyph, GlyphError> {
    let colors: Vec<u32> = pixels.palette.places.keys().copied().collect();
    if colors.len() > MAX_COLORS {
        return Err(GlyphError::TooManyColors {
            colors: colors.len(),
        });
    }
    let ranks = pixels.palette.ranks();
    let coverage = cropped(pixels.coverage, pixels.width, covered);
    let placed = |places: Vec<u16>| {
        cropped(places, pixels.width, covered)
            .iter()
            .zip(&coverage)
            .map(|(&place, &held)| {
                if held > 0 {
                    ranks[usize::from(place)]
                } else {
                    0
                }
            })
            .collect()
    };
    let height_ldu = |height: i32| (extent.floor + i64::from(height)).div_euclid(SIXTEENTHS);
    let heights = cropped(pixels.height, pixels.width, covered);
    let shown = || coverage.iter().zip(&heights);
    let top = shown()
        .filter(|(&coverage, _)| coverage > 0)
        .map(|(_, &height)| height_ldu(height))
        .max()
        .unwrap_or_default();
    let mut drop = 0;
    let drops = shown()
        .map(|(&coverage, &height)| {
            if coverage > 0 {
                drop = u16::try_from(top - height_ldu(height)).unwrap_or(u16::MAX);
            }
            drop
        })
        .collect();
    let [x, z] = covered;
    let origin = |axis: usize, first: &usize| {
        i32::try_from(extent.origin_pixels[axis] + *first as i64)
            .map_err(|_| GlyphError::Unplaceable)
    };
    Ok(Glyph {
        origin: [origin(0, x.start())?, origin(1, z.start())?],
        width: (x.end() - x.start() + 1) as u32,
        depth: (z.end() - z.start() + 1) as u32,
        top: i32::try_from(top).map_err(|_| GlyphError::Unplaceable)?,
        colors,
        color_index: placed(pixels.color),
        blend_index: placed(pixels.blend),
        blend_share: cropped(pixels.share, pixels.width, covered),
        coverage,
        drops,
        outline: trace(mask, [x, z].map(|pixels| pixels.start() * PIXEL_SAMPLES)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_solid::mesh::ColorGroup;

    #[test]
    fn a_corner_goes_to_its_nearest_sixteenth_and_halves_go_away_from_zero() {
        let below_a_half = 0.5_f64.next_down();
        let sixteenths = [0.0, below_a_half, 0.5, 1.5, 2.5, 7.49, 4_194_303.5];
        for value in sixteenths.into_iter().flat_map(|value| [value, -value]) {
            let ldu = value / SIXTEENTHS as f64;
            assert_eq!(whole_sixteenths(ldu), value.round() as i64, "{value}");
        }
    }

    #[test]
    fn a_corner_past_what_a_glyph_places_is_refused() {
        let corner = Mesh {
            positions: vec![0.0; 3],
            ..Mesh::default()
        };
        let colours = ColourTable::default();
        let placed_at = |z: f64| {
            let mut matrix = Affine::IDENTITY;
            matrix.m[11] = z;
            let placed = PlanTriangles::new(&colours).place(&corner, &matrix, INHERIT_COLOR);
            placed.map(|mesh| mesh.points[0][Z]).ok()
        };
        let farthest = PAST_PLACEABLE_LDU.next_down();
        assert_eq!(placed_at(farthest), Some(1 << 36));
        for refused in [PAST_PLACEABLE_LDU, f64::INFINITY, f64::NAN] {
            assert_eq!(placed_at(refused), None);
            assert_eq!(placed_at(-refused), None);
        }
    }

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
                let placed = plan
                    .place(&seen_from_both_sides, &matrix, INHERIT_COLOR)
                    .expect("the corner is placeable");
                plan.add(&placed, 0..placed.faces(), u64::from);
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
