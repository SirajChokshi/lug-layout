use std::cmp::Ordering;
use std::ops::{Range, RangeInclusive};

pub const SAMPLE_STEP: i64 = 10;
pub const MAX_SIDE: i64 = 1 << 20;
pub const MAX_HEIGHT: i64 = 1 << 24;
pub const TILE_SIDE: usize = 256;
pub const WORD_BITS: usize = u64::BITS as usize;
pub const TILE_WORDS: usize = TILE_SIDE / WORD_BITS;

const HALF_STEP: i64 = SAMPLE_STEP / 2;
const _: () = assert!(HALF_STEP * 2 == SAMPLE_STEP);
const _: () = assert!(TILE_WORDS * WORD_BITS == TILE_SIDE);
const _: () = assert!(MAX_HEIGHT.ilog2() + u32::BITS < u64::BITS - 1);

const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;

type Point = [i64; 3];
type RowBits = [u64; TILE_WORDS];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Triangle {
    pub corners: [Point; 3],
    pub clear: bool,
}

fn sample_centre(index: i64) -> i64 {
    index * SAMPLE_STEP + HALF_STEP
}

#[derive(Clone, Copy)]
struct SampleRect {
    x: [i64; 2],
    z: [i64; 2],
}

impl SampleRect {
    fn under([a, b, c]: &[Point; 3], within: &SampleRect) -> Option<SampleRect> {
        let along = |axis: usize, [first, last]: [i64; 2]| {
            let low = a[axis].min(b[axis]).min(c[axis]) + HALF_STEP - 1;
            let high = a[axis].max(b[axis]).max(c[axis]) + HALF_STEP;
            let [low, high] = [low, high].map(|edge| i64::from(edge as u32 / SAMPLE_STEP as u32));
            [low.max(first), (high - 1).min(last)]
        };
        let rect = SampleRect {
            x: along(X, within.x),
            z: along(Z, within.z),
        };
        (rect.x[0] <= rect.x[1] && rect.z[0] <= rect.z[1]).then_some(rect)
    }
}

#[derive(Clone, Copy)]
struct Crossing {
    sample: i64,
    rest: i64,
    step: i64,
    step_rest: i64,
    divisor: i64,
}

impl Crossing {
    fn fixed(sample: i64) -> Self {
        Crossing {
            sample,
            rest: 0,
            step: 0,
            step_rest: 0,
            divisor: 1,
        }
    }

    fn of(low: &Point, high: &Point, row: i64, enters: bool) -> Self {
        let depth = high[Z] - low[Z];
        let lean = high[X] - low[X];
        let divisor = depth * SAMPLE_STEP;
        let past = if enters { divisor - 1 } else { 0 };
        let from = depth * (low[X] - HALF_STEP) + lean * (sample_centre(row) - low[Z]) + past;
        let step = lean * SAMPLE_STEP;
        Crossing {
            sample: from.div_euclid(divisor),
            rest: from.rem_euclid(divisor),
            step: step.div_euclid(divisor),
            step_rest: step.rem_euclid(divisor),
            divisor,
        }
    }

    fn next_row(&mut self) -> i64 {
        let sample = self.sample;
        let rest = self.rest + self.step_rest;
        let carry = i64::from(rest >= self.divisor);
        self.rest = rest - (self.divisor & -carry);
        self.sample = sample + self.step + carry;
        sample
    }
}

struct Sides {
    columns: [i64; 2],
    enters: [Crossing; 2],
    leaves: [Crossing; 2],
}

impl Sides {
    fn of([a, b, c]: &[Point; 3], columns: [i64; 2], row: i64) -> Self {
        let mut enters = [Crossing::fixed(columns[0]); 2];
        let mut leaves = [Crossing::fixed(columns[1]); 2];
        let (mut entering, mut leaving) = (enters.iter_mut(), leaves.iter_mut());
        for (from, to) in [(a, b), (b, c), (c, a)] {
            let (side, low, high) = match from[Z].cmp(&to[Z]) {
                Ordering::Less => (&mut entering, from, to),
                Ordering::Greater => (&mut leaving, to, from),
                Ordering::Equal => continue,
            };
            if let Some(crossing) = side.next() {
                *crossing = Crossing::of(low, high, row, from[Z] < to[Z]);
            }
        }
        Sides {
            columns,
            enters,
            leaves,
        }
    }

    fn next_row(&mut self) -> [i64; 2] {
        let [a, b] = self.enters.each_mut().map(Crossing::next_row);
        let [c, d] = self.leaves.each_mut().map(Crossing::next_row);
        [a.max(b).max(self.columns[0]), c.min(d).min(self.columns[1])]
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

    fn narrow_scaled_height(&self, x: i64, z: i64) -> i64 {
        self.anchor[Y]
            .wrapping_mul(self.normal[Y])
            .wrapping_sub(self.normal[X].wrapping_mul(x - self.anchor[X]))
            .wrapping_sub(self.normal[Z].wrapping_mul(z - self.anchor[Z]))
    }

    fn whole_height(&self, x: i64, z: i64, tallest: i64) -> i64 {
        let scale = self.normal[Y];
        if bits(tallest) + bits(scale) < i64::BITS {
            self.narrow_scaled_height(x, z).div_euclid(scale)
        } else {
            self.scaled_height(x, z).div_euclid(i128::from(scale)) as i64
        }
    }
}

fn bits(value: i64) -> u32 {
    i64::BITS - value.leading_zeros()
}

struct Heights {
    tallest: i64,
    plane: Plane,
    held: Plane,
    held_face: u32,
    narrow: bool,
}

impl Heights {
    fn new(tallest: i64, face: u32, corners: &[Point; 3]) -> Self {
        let mut heights = Heights {
            tallest,
            plane: Plane::through(corners),
            held: Plane::through(corners),
            held_face: face,
            narrow: false,
        };
        heights.narrow = heights.fits_narrow();
        heights
    }

    fn fits_narrow(&self) -> bool {
        bits(self.tallest) + bits(self.plane.normal[Y]) + bits(self.held.normal[Y]) < i64::BITS
    }

    fn against(&mut self, held: u32, corners: &[Point; 3], [x, z]: [i64; 2]) -> Ordering {
        if held != self.held_face {
            self.held = Plane::through(corners);
            self.held_face = held;
            self.narrow = self.fits_narrow();
        }
        let (plane, held) = (&self.plane, &self.held);
        if self.narrow {
            (plane.narrow_scaled_height(x, z) * held.normal[Y])
                .cmp(&(held.narrow_scaled_height(x, z) * plane.normal[Y]))
        } else {
            (plane.scaled_height(x, z) * i128::from(held.normal[Y]))
                .cmp(&(held.scaled_height(x, z) * i128::from(plane.normal[Y])))
        }
    }
}

fn words(columns: &RangeInclusive<usize>) -> RangeInclusive<usize> {
    columns.start() / WORD_BITS..=columns.end() / WORD_BITS
}

fn span_bits(word: usize, columns: &RangeInclusive<usize>) -> u64 {
    let start = word * WORD_BITS;
    let low = u64::MAX << columns.start().saturating_sub(start);
    let high = u64::MAX >> (WORD_BITS - 1).saturating_sub(columns.end() - start);
    low & high
}

fn covers(row: &RowBits, columns: &RangeInclusive<usize>) -> bool {
    words(columns).all(|word| span_bits(word, columns) & !row[word] == 0)
}

pub fn runs(mut bits: u64) -> impl Iterator<Item = Range<usize>> {
    std::iter::from_fn(move || {
        if bits == 0 {
            return None;
        }
        let start = bits.trailing_zeros() as usize;
        let end = start + (!(bits >> start)).trailing_zeros() as usize;
        bits &= u64::MAX.checked_shl(end as u32).unwrap_or(0);
        Some(start..end)
    })
}

struct Layer {
    filled: Vec<RowBits>,
    settled: Vec<RowBits>,
    face: Vec<u32>,
}

impl Layer {
    fn new() -> Self {
        Layer {
            filled: vec![[0; TILE_WORDS]; TILE_SIDE],
            settled: vec![[0; TILE_WORDS]; TILE_SIDE],
            face: vec![0; TILE_SIDE * TILE_SIDE],
        }
    }

    fn reset(&mut self) {
        self.filled.fill([0; TILE_WORDS]);
        self.settled.fill([0; TILE_WORDS]);
    }
}

fn is_level([a, b, c]: &[Point; 3]) -> bool {
    a[Y] == b[Y] && b[Y] == c[Y]
}

fn drawing_order([a, b, c]: &[Point; 3], face: u32) -> u64 {
    let peak = a[Y].max(b[Y]).max(c[Y]);
    ((MAX_HEIGHT - peak) as u64) << u32::BITS | u64::from(face)
}

pub struct Tile<'a, T> {
    triangles: &'a [T],
    tallest: i64,
    rect: SampleRect,
    opaque: Layer,
    clear: Layer,
}

impl<T: AsRef<Triangle>> Tile<'_, T> {
    pub fn origin(&self) -> [usize; 2] {
        [self.rect.x[0], self.rect.z[0]].map(|start| start as usize)
    }

    pub fn opaque(&self, row: usize, word: usize) -> (u64, &[u32]) {
        Self::held(&self.opaque, row, word)
    }

    pub fn clear(&self, row: usize, word: usize) -> (u64, &[u32]) {
        Self::held(&self.clear, row, word)
    }

    fn held(layer: &Layer, row: usize, word: usize) -> (u64, &[u32]) {
        let start = row * TILE_SIDE + word * WORD_BITS;
        (
            layer.filled[row][word],
            &layer.face[start..start + WORD_BITS],
        )
    }

    pub fn clear_is_above(&self, row: usize, column: usize) -> bool {
        let at = row * TILE_SIDE + column;
        let [clear, opaque] = [self.clear.face[at], self.opaque.face[at]];
        let corners = |face: u32| &self.triangles[face as usize].as_ref().corners;
        Heights::new(self.tallest, clear, corners(clear))
            .against(opaque, corners(opaque), self.sample(row, column))
            .is_gt()
    }

    pub fn highest_along(&self, face: u32, row: usize, columns: Range<usize>) -> i64 {
        let corners = &self.triangles[face as usize].as_ref().corners;
        if is_level(corners) {
            return corners[0][Y];
        }
        let plane = Plane::through(corners);
        let highest = if plane.normal[X] > 0 {
            columns.start
        } else {
            columns.end - 1
        };
        let [x, z] = self.sample(row, highest);
        plane.whole_height(x, z, self.tallest)
    }

    fn sample(&self, row: usize, column: usize) -> [i64; 2] {
        [
            sample_centre(self.rect.x[0] + column as i64),
            sample_centre(self.rect.z[0] + row as i64),
        ]
    }

    fn draw(&mut self, face: u32) {
        let triangles = self.triangles;
        let corners = |face: u32| &triangles[face as usize].as_ref().corners;
        let Triangle {
            corners: placed,
            clear,
        } = triangles[face as usize].as_ref();
        let rect = self.rect;
        let Some(span) = SampleRect::under(placed, &rect) else {
            return;
        };
        let (layer, mut beneath) = match clear {
            false => (&mut self.opaque, Some(&mut self.clear)),
            true => (&mut self.clear, None),
        };
        let in_tile =
            |[first, last]: [i64; 2]| (first - rect.x[0]) as usize..=(last - rect.x[0]) as usize;
        let columns = in_tile(span.x);
        let Some(first_row) = (span.z[0]..=span.z[1])
            .find(|z| !covers(&layer.settled[(z - rect.z[0]) as usize], &columns))
        else {
            return;
        };
        let level = is_level(placed);
        let mut sides = Sides::of(placed, span.x, first_row);
        let mut heights: Option<Heights> = None;
        for z in first_row..=span.z[1] {
            let crossed = sides.next_row();
            if crossed[0] > crossed[1] {
                continue;
            }
            let columns = in_tile(crossed);
            let row = (z - rect.z[0]) as usize;
            let (filled, settled) = (&mut layer.filled[row], &mut layer.settled[row]);
            let faces = &mut layer.face[row * TILE_SIDE..(row + 1) * TILE_SIDE];
            for word in words(&columns) {
                let shown = span_bits(word, &columns) & !settled[word];
                if shown == 0 {
                    continue;
                }
                let held = shown & filled[word];
                filled[word] |= shown;
                if level {
                    settled[word] |= shown;
                    if let Some(clear) = &mut beneath {
                        clear.settled[row][word] |= shown;
                    }
                }
                let start = word * WORD_BITS;
                for run in runs(shown & !held) {
                    faces[start + run.start..start + run.end].fill(face);
                }
                for column in runs(held).flatten().map(|bit| start + bit) {
                    let rival = faces[column];
                    let sample = [rect.x[0] + column as i64, z].map(sample_centre);
                    let above = heights
                        .get_or_insert_with(|| Heights::new(self.tallest, face, placed))
                        .against(rival, corners(rival), sample);
                    if above.then(rival.cmp(&face)).is_gt() {
                        faces[column] = face;
                    }
                }
            }
        }
    }
}

pub fn view_from_above<T: AsRef<Triangle>>(
    triangles: &[T],
    [width, depth]: [usize; 2],
    mut see: impl FnMut(&Tile<T>),
) {
    let [wide, deep] = [width, depth].map(|side| side.div_ceil(TILE_SIDE));
    let whole = SampleRect {
        x: [0, width as i64 - 1],
        z: [0, depth as i64 - 1],
    };
    let mut tallest = 0;
    let mut bins: Vec<Vec<u32>> = vec![Vec::new(); wide * deep];
    for (face, triangle) in triangles.iter().enumerate() {
        let corners = &triangle.as_ref().corners;
        tallest = corners
            .iter()
            .fold(tallest, |held, corner| held.max(corner[Y]));
        let Some(span) = SampleRect::under(corners, &whole) else {
            continue;
        };
        let tiles =
            |[first, last]: [i64; 2]| first as usize / TILE_SIDE..=last as usize / TILE_SIDE;
        for tz in tiles(span.z) {
            for tx in tiles(span.x) {
                bins[tx + wide * tz].push(face as u32);
            }
        }
    }
    let mut tile = Tile {
        triangles,
        tallest,
        rect: whole,
        opaque: Layer::new(),
        clear: Layer::new(),
    };
    let mut order: Vec<u64> = Vec::new();
    for (at, faces) in bins
        .iter()
        .enumerate()
        .filter(|(_, faces)| !faces.is_empty())
    {
        let along = |tile: usize, side: usize| {
            let start = tile * TILE_SIDE;
            [start as i64, (start + TILE_SIDE).min(side) as i64 - 1]
        };
        tile.rect = SampleRect {
            x: along(at % wide, width),
            z: along(at / wide, depth),
        };
        tile.opaque.reset();
        tile.clear.reset();
        order.clear();
        order.extend(
            faces
                .iter()
                .map(|&face| drawing_order(&triangles[face as usize].as_ref().corners, face)),
        );
        order.sort_unstable();
        for &place in &order {
            tile.draw(place as u32);
        }
        see(&tile);
    }
}
