use brick_glyph::{Glyph, GlyphBaker, StudMeshes};
use brick_ldraw::colors::{ColourTable, ColourValue};
use brick_solid::mesh::{ColorGroup, Mesh};

const SIXTEENTHS_PER_LDU: i64 = 16;
const DEEPEST_DROP: i64 = u16::MAX as i64;
const SAMPLE: i64 = 10;
const PIXEL_SAMPLES: i64 = 4;
const WHITE: u32 = 15;
const RED: u32 = 4;
const BLUE: u32 = 1;
const GLASS: u32 = 47;
const PLACED: u32 = 16;
const COLOURS: [u32; 5] = [WHITE, RED, BLUE, PLACED, GLASS];

type Corner = [i64; 3];

struct Face {
    corners: [Corner; 3],
    color: u32,
}

struct Draws(u64);

impl Draws {
    fn below(&mut self, count: i64) -> i64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) as i64 % count
    }

    fn face(&mut self, reach: i64, tall: i64, beside: Option<&Face>) -> Face {
        let size = [reach, reach / 4, reach / 16][self.below(3) as usize];
        let start = [self.below(reach), self.below(reach)];
        let on_sample_centres = self.below(2) == 0;
        let level = (self.below(2) == 0).then(|| self.below(4) * tall / 4);
        let mut corner = || {
            let [x, z] = start.map(|start| {
                let at = start + self.below(size);
                match on_sample_centres {
                    true => at / SAMPLE * SAMPLE + SAMPLE / 2,
                    false => at,
                }
            });
            [x, level.unwrap_or_else(|| self.below(tall)), z]
        };
        let mut corners = [corner(), corner(), corner()];
        if let Some(beside) = beside {
            corners[0] = beside.corners[0];
            corners[1] = beside.corners[2];
        }
        if turn(&corners[0], &corners[1], &corners[2]) < 0 {
            corners.swap(1, 2);
        }
        let color = COLOURS[self.below(COLOURS.len() as i64) as usize];
        Face { corners, color }
    }

    fn scene(&mut self, faces: usize, reach: i64, tall: i64) -> Vec<Face> {
        let mut scene: Vec<Face> = Vec::new();
        while scene.len() < faces {
            let beside = (self.below(3) == 0).then(|| scene.last()).flatten();
            let face = self.face(reach, tall, beside);
            let [a, b, c] = &face.corners;
            if turn(a, b, c) > 0 {
                scene.push(face);
            }
        }
        scene
    }
}

fn turn(a: &Corner, b: &Corner, c: &Corner) -> i128 {
    let from_a = |p: &Corner, axis: usize| i128::from(p[axis] - a[axis]);
    from_a(b, 2) * from_a(c, 0) - from_a(b, 0) * from_a(c, 2)
}

fn mesh(scene: &[Face]) -> Mesh {
    let of_colour = |color: u32| {
        (0u32..)
            .zip(scene)
            .filter(move |(_, face)| face.color == color)
            .map(|(order, _)| order)
    };
    let corners = scene.iter().flat_map(|face| face.corners).flatten();
    Mesh {
        positions: corners
            .map(|at| at as f32 / SIXTEENTHS_PER_LDU as f32)
            .collect(),
        normals: Vec::new(),
        groups: COLOURS
            .iter()
            .map(|&color| ColorGroup {
                color,
                indices: of_colour(color)
                    .flat_map(|order| 3 * order..3 * order + 3)
                    .collect(),
            })
            .collect(),
        file_order: COLOURS.into_iter().flat_map(of_colour).collect(),
    }
}

fn colours() -> ColourTable {
    let value = |rgb: [u8; 3], alpha: u8| ColourValue { rgb, alpha };
    ColourTable::new([
        (WHITE, value([255, 255, 255], 255)),
        (RED, value([200, 20, 10], 255)),
        (BLUE, value([0, 80, 190], 255)),
        (GLASS, value([250, 250, 250], 128)),
    ])
}

fn bake(scene: &[Face], colours: &ColourTable) -> Glyph {
    let studs = StudMeshes::compile(&[], |_| Err(())).expect("no studs to compile");
    GlyphBaker::new(&studs, colours)
        .part(&mesh(scene), &[])
        .expect("the glyph bakes")
}

#[derive(Clone, Copy)]
struct Seen {
    face: usize,
    height: i128,
    scale: i128,
}

impl Seen {
    fn above(&self, other: &Seen) -> bool {
        self.height * other.scale > other.height * self.scale
    }
}

fn highest(scene: &[Face], x: i64, z: i64, glass: bool) -> Option<Seen> {
    let mut highest: Option<Seen> = None;
    let faces = scene.iter().enumerate();
    for (face, Face { corners, .. }) in faces.filter(|(_, face)| (face.color == GLASS) == glass) {
        let [a, b, c] = corners;
        let sample = [x, 0, z];
        let weights = [
            turn(b, c, &sample),
            turn(c, a, &sample),
            turn(a, b, &sample),
        ];
        if weights.iter().any(|&weight| weight < 0) {
            continue;
        }
        let seen = Seen {
            face,
            height: (0..3).map(|k| weights[k] * i128::from(corners[k][1])).sum(),
            scale: weights.iter().sum(),
        };
        if highest.is_none_or(|held| seen.above(&held)) {
            highest = Some(seen);
        }
    }
    highest
}

#[derive(Clone, Copy)]
struct Sample {
    opaque: bool,
    color: u32,
    face: usize,
    height: i64,
}

fn shown(scene: &[Face], colours: &ColourTable, x: i64, z: i64) -> Option<Sample> {
    let opaque = highest(scene, x, z, false);
    let glass = highest(scene, x, z, true);
    let sample = |opaque: bool, color: u32, seen: Seen| Sample {
        opaque,
        color,
        face: seen.face,
        height: seen.height.div_euclid(seen.scale) as i64,
    };
    match (opaque, glass) {
        (Some(below), Some(above)) if above.above(&below) => {
            let under = scene[below.face].color;
            let value = |color: u32| colours.value(color).expect("the colour is listed");
            let blend = match under {
                PLACED => PLACED,
                _ => value(GLASS).over(value(under)),
            };
            Some(sample(true, blend, above))
        }
        (Some(below), _) => Some(sample(true, scene[below.face].color, below)),
        (None, above) => above.map(|above| sample(false, GLASS, above)),
    }
}

#[derive(Debug, PartialEq)]
struct Pixel {
    coverage: u8,
    color: u32,
    blend: Option<(u32, u8)>,
    height: i64,
}

fn pixel(samples: &[Sample]) -> Option<Pixel> {
    let mut groups: Vec<Vec<Sample>> = Vec::new();
    for sample in samples {
        let same = |held: &&mut Vec<Sample>| {
            (held[0].opaque, held[0].color) == (sample.opaque, sample.color)
        };
        match groups.iter_mut().find(same) {
            Some(group) => group.push(*sample),
            None => groups.push(vec![*sample]),
        }
    }
    groups.sort_by_key(|group| {
        let first = group.iter().map(|sample| sample.face).min();
        (!group[0].opaque, std::cmp::Reverse(group.len()), first)
    });
    let most = groups.first()?;
    let next = groups.iter().find(|group| group[0].color != most[0].color);
    let blend = next.map(|next| {
        let both = most.len() + next.len();
        let share = (2 * samples.len() * next.len() + both) / (2 * both);
        (next[0].color, share as u8)
    });
    Some(Pixel {
        coverage: samples.len() as u8,
        color: most[0].color,
        blend: blend.filter(|&(_, share)| share > 0),
        height: most
            .iter()
            .map(|sample| sample.height)
            .max()?
            .div_euclid(SIXTEENTHS_PER_LDU),
    })
}

fn drawn(glyph: &Glyph, at: usize) -> Option<Pixel> {
    let color = |index: u16| glyph.colors[usize::from(index)];
    let share = glyph.blend_share[at];
    (glyph.coverage[at] > 0).then(|| Pixel {
        coverage: glyph.coverage[at],
        color: color(glyph.color_index[at]),
        blend: (share > 0).then(|| (color(glyph.blend_index[at]), share)),
        height: i64::from(glyph.top) - i64::from(glyph.drops[at]),
    })
}

fn enclosed(glyph: &Glyph) -> Vec<bool> {
    let wide = glyph.width as usize * PIXEL_SAMPLES as usize;
    let deep = glyph.depth as usize * PIXEL_SAMPLES as usize;
    let mut inside = vec![false; wide * deep];
    for vertices in &glyph.outline {
        for (k, &[x, from]) in vertices.iter().enumerate() {
            let [_, to] = vertices[(k + 1) % vertices.len()];
            for z in usize::from(from.min(to))..usize::from(from.max(to)) {
                for sample in &mut inside[z * wide + usize::from(x)..(z + 1) * wide] {
                    *sample = !*sample;
                }
            }
        }
    }
    inside
}

fn assert_shows(glyph: &Glyph, scene: &[Face], colours: &ColourTable, reach: i64) {
    let inside = enclosed(glyph);
    let [x0, z0] = glyph.origin.map(i64::from);
    let [width, depth] = [glyph.width, glyph.depth].map(i64::from);
    let mut tallest = i64::MIN;
    let mut shown_at: Vec<[i64; 2]> = Vec::new();
    let pixels = 0..2 * reach / (SAMPLE * PIXEL_SAMPLES) + 1;
    for (px, pz) in pixels
        .clone()
        .flat_map(|pz| pixels.clone().map(move |px| (px, pz)))
    {
        let within = (x0..x0 + width).contains(&px) && (z0..z0 + depth).contains(&pz);
        let mut covered = Vec::new();
        for (j, i) in (0..PIXEL_SAMPLES).flat_map(|j| (0..PIXEL_SAMPLES).map(move |i| (j, i))) {
            let [x, z] = [px * PIXEL_SAMPLES + i, pz * PIXEL_SAMPLES + j];
            let [centre_x, centre_z] = [x, z].map(|sample| sample * SAMPLE + SAMPLE / 2);
            let seen = shown(scene, colours, centre_x, centre_z);
            let at = (x - x0 * PIXEL_SAMPLES) + width * PIXEL_SAMPLES * (z - z0 * PIXEL_SAMPLES);
            assert_eq!(
                within && inside[at as usize],
                seen.is_some(),
                "sample {x}, {z}"
            );
            covered.extend(seen);
        }
        if !covered.is_empty() {
            shown_at.push([px, pz]);
        }
        if within {
            let at = ((px - x0) + width * (pz - z0)) as usize;
            let mut expected = pixel(&covered);
            if let Some(pixel) = &mut expected {
                tallest = tallest.max(pixel.height);
                pixel.height = pixel.height.max(i64::from(glyph.top) - DEEPEST_DROP);
            }
            assert_eq!(drawn(glyph, at), expected, "pixel {px}, {pz}");
        }
    }
    assert_eq!(i64::from(glyph.top), tallest);
    let reached = |axis: usize| {
        let along = || shown_at.iter().map(|pixel| pixel[axis]);
        along().min().zip(along().max())
    };
    assert_eq!(reached(0), Some((x0, x0 + width - 1)));
    assert_eq!(reached(1), Some((z0, z0 + depth - 1)));
}

#[test]
fn every_pixel_shows_the_colours_and_height_of_the_highest_faces_over_its_samples() {
    let colours = colours();
    let mut draws = Draws(1);
    let small = (24, 30, 500, 200);
    let across_tiles = (4, 24, 3000, 3000);
    let past_64_bit_heights = (2, 9, 9000, 1 << 21);
    for (scenes, faces, reach, tall) in [small, across_tiles, past_64_bit_heights] {
        for _ in 0..scenes {
            let scene = draws.scene(faces, reach, tall);
            assert_shows(&bake(&scene, &colours), &scene, &colours, reach);
        }
    }
}

#[test]
fn of_two_colours_that_tie_in_samples_and_file_order_the_first_one_seen_shows() {
    let face = |color: u32, height: i64, edge: i64, tip: i64| {
        let mut corners = [[edge, height, 0], [tip, height, 440], [edge, height, 880]];
        if turn(&corners[0], &corners[1], &corners[2]) < 0 {
            corners.swap(1, 2);
        }
        Face { corners, color }
    };
    let glass_over_both = face(GLASS, 100, 430, 0);
    let left = face(RED, 10, 420, 0);
    let right = face(PLACED, 0, 420, 880);
    let scene = [glass_over_both, left, right];
    let colours = colours();
    assert_shows(&bake(&scene, &colours), &scene, &colours, 480);
}
