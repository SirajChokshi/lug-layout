mod common;

use std::fs;
use std::path::Path;

use brick_compile::bake::ModelBaker;
use brick_compile::compile::{compile_stud_meshes, stud_primitives_from_table};
use brick_compile::{compile_part, CompileOptions};
use brick_glyph::{Glyph, GlyphBaker, GlyphInstance, StudMeshes};
use brick_ldraw::colors::{parse_ldconfig, ColourTable};
use brick_ldraw::model::bake_model;
use brick_ldraw::Library;
use brick_math::affine::Affine;
use common::{fixture_library, MemoryLibrary};

const FULL: u8 = 16;
const SAMPLES_PER_PIXEL_SIDE: i64 = 4;
const PIXELS_PER_STUD: i64 = 8;
const MAIN_COLOUR: u32 = 16;
const RED: u32 = 4;
const YELLOW: u32 = 14;
const TRANS_CLEAR: u32 = 47;
const LIGHT_BLUISH_GREY: u32 = 71;
const DARK_BLUISH_GREY: u32 = 72;
const TRANS_CLEAR_OVER_RED: u32 = 0x02D8_7E7E;
const GLOW_IN_DARK_OVER_RED: u32 = 0x02DE_F5A9;
const TRANS_GREEN_OVER_RED: u32 = 0x026B_3C21;

fn repository_file(path: &str) -> Vec<u8> {
    fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(path),
    )
    .expect("the repository file is readable")
}

fn stud_primitives() -> Vec<String> {
    let table: serde_json::Value = serde_json::from_slice(&repository_file(
        "tools/asset-pipeline/primitive-connectors.json",
    ))
    .expect("the primitive table is JSON");
    stud_primitives_from_table(&table).expect("the table lists studs")
}

fn colours() -> ColourTable {
    let ldconfig =
        String::from_utf8(repository_file(".cache/ldraw/LDConfig.ldr")).expect("LDConfig is UTF-8");
    ColourTable::from_ldconfig(&parse_ldconfig(&ldconfig))
}

fn table_depth() -> f64 {
    let geometry: serde_json::Value =
        serde_json::from_slice(&repository_file("docs/verified-facts/geometry.json"))
            .expect("the verified geometry is JSON");
    geometry["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("the table plane has a depth")
}

fn pixel(glyph: &Glyph, column: u32, row: u32) -> (u8, u32) {
    let at = (column + glyph.width * row) as usize;
    (
        glyph.coverage[at],
        glyph.colors[glyph.color_index[at] as usize],
    )
}

fn blend(glyph: &Glyph, column: u32, row: u32) -> (u8, u32) {
    let at = (column + glyph.width * row) as usize;
    (
        glyph.blend_share[at],
        glyph.colors[glyph.blend_index[at] as usize],
    )
}

fn height(glyph: &Glyph, column: u32, row: u32) -> i32 {
    glyph.top - i32::from(glyph.drops[(column + glyph.width * row) as usize])
}

fn covered_samples(glyph: &Glyph) -> u64 {
    glyph.coverage.iter().map(|&count| u64::from(count)).sum()
}

struct Glyphs<L: Library> {
    library: L,
    studs: StudMeshes,
    colours: ColourTable,
    options: CompileOptions,
}

impl<L: Library> Glyphs<L> {
    fn new(library: L) -> Self {
        let options = CompileOptions {
            stud_primitives: stud_primitives(),
            ..CompileOptions::default()
        };
        let studs = compile_stud_meshes(&library, &options.stud_primitives, &[])
            .expect("the stud primitives compile");
        Glyphs {
            library,
            studs,
            colours: colours(),
            options,
        }
    }

    fn placed(&self, part: &str, matrix: &Affine, color: u32) -> Glyph {
        let compiled = compile_part(&self.library, part, &self.options).expect("the part compiles");
        GlyphBaker::new(&self.studs, &self.colours)
            .model(&[GlyphInstance {
                mesh: &compiled.mesh,
                studs: &compiled.studs,
                color,
                matrix,
            }])
            .expect("the glyph bakes")
    }

    fn part(&self, part: &str) -> Glyph {
        let compiled = compile_part(&self.library, part, &self.options).expect("the part compiles");
        GlyphBaker::new(&self.studs, &self.colours)
            .part(&compiled.mesh, &compiled.studs)
            .expect("the glyph bakes")
    }

    fn model(&self, source: &str) -> Glyph {
        let model = bake_model(source).expect("the model reads");
        let mut baker = ModelBaker::new(
            &self.library,
            self.options.stud_primitives.clone(),
            Vec::new(),
            self.colours.clone(),
            table_depth(),
        )
        .expect("the baker starts");
        baker
            .glyph(&model.instances, &model.file_colours)
            .expect("the model glyph bakes")
    }
}

fn starts_along_x(vertices: &[[u16; 2]], at: usize) -> bool {
    vertices[at][1] == vertices[(at + 1) % vertices.len()][1]
}

fn canonical(mut loops: Vec<Vec<[u16; 2]>>) -> Vec<Vec<[u16; 2]>> {
    for vertices in &mut loops {
        let start = (0..vertices.len())
            .filter(|&at| starts_along_x(vertices, at))
            .min_by_key(|&at| {
                let next = vertices[(at + 1) % vertices.len()];
                (vertices[at][1], vertices[at][0], next[0])
            })
            .expect("a loop has a step along x");
        vertices.rotate_left(start);
    }
    loops.sort_by_key(|vertices| (vertices[0][1], vertices[0][0], vertices[1][0]));
    loops
}

fn quarter_turned(glyph: &Glyph, shift_studs: [i32; 2]) -> Glyph {
    let (width, depth) = (glyph.depth, glyph.width);
    let from: Vec<usize> = (0..depth)
        .flat_map(|row| {
            (0..width).map(move |column| {
                (glyph.width - 1 - row) as usize + glyph.width as usize * column as usize
            })
        })
        .collect();
    let mut drop = 0;
    let drops = from
        .iter()
        .map(|&at| {
            if glyph.coverage[at] > 0 {
                drop = glyph.drops[at];
            }
            drop
        })
        .collect();
    let wide = glyph.width as i64 * SAMPLES_PER_PIXEL_SIDE;
    let outline = glyph
        .outline
        .iter()
        .map(|vertices| {
            vertices
                .iter()
                .map(|&[u, v]| [v, (wide - i64::from(u)) as u16])
                .collect()
        })
        .collect();
    let shift = shift_studs.map(|studs| studs * PIXELS_PER_STUD as i32);
    Glyph {
        origin: [
            glyph.origin[1] + shift[0],
            -(glyph.origin[0] + glyph.width as i32) + shift[1],
        ],
        width,
        depth,
        top: glyph.top,
        colors: glyph.colors.clone(),
        coverage: from.iter().map(|&at| glyph.coverage[at]).collect(),
        color_index: from.iter().map(|&at| glyph.color_index[at]).collect(),
        blend_index: from.iter().map(|&at| glyph.blend_index[at]).collect(),
        blend_share: from.iter().map(|&at| glyph.blend_share[at]).collect(),
        drops,
        outline: canonical(outline),
    }
}

#[test]
fn a_brick_covers_exactly_its_plan_and_its_outline_is_one_rectangle() {
    let glyphs = Glyphs::new(fixture_library());
    let brick = glyphs.part("3001.dat");
    assert_eq!(brick.origin, [-16, -8]);
    assert_eq!((brick.width, brick.depth), (32, 16));
    assert_eq!(brick.colors, [MAIN_COLOUR]);
    assert!(brick.coverage.iter().all(|&count| count == FULL));
    assert_eq!(brick.outline, [vec![[0, 0], [128, 0], [128, 64], [0, 64]]]);
}

#[test]
fn a_stud_on_the_side_of_a_brick_shows_past_its_body() {
    let glyph = Glyphs::new(fixture_library()).part("87087.dat");
    assert_eq!(glyph.origin, [-4, -4]);
    assert_eq!((glyph.width, glyph.depth), (8, 10));
    assert_eq!(
        glyph.outline,
        [vec![
            [0, 0],
            [32, 0],
            [32, 32],
            [26, 32],
            [26, 38],
            [6, 38],
            [6, 32],
            [0, 32]
        ]]
    );
}

#[test]
fn a_quarter_turn_and_a_whole_stud_move_turn_and_move_the_glyph() {
    let glyphs = Glyphs::new(fixture_library());
    let turned_and_moved = Affine {
        m: [
            0.0, 0.0, 1.0, 60.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -20.0,
        ],
    };
    for part in [
        "3001.dat",
        "3040b.dat",
        "3062b.dat",
        "87087.dat",
        "53401.dat",
        "74746.dat",
        "44336p01.dat",
    ] {
        let glyph = glyphs.part(part);
        let placed = glyphs.placed(part, &turned_and_moved, MAIN_COLOUR);
        assert_eq!(placed, quarter_turned(&glyph, [3, -1]), "{part}");
    }
}

#[test]
fn a_part_placed_by_a_mirrored_matrix_shows_its_top_like_a_plain_one() {
    let glyphs = Glyphs::new(fixture_library());
    for part in ["3001.dat", "3040b.dat", "87087.dat"] {
        assert_eq!(
            glyphs.model(&format!("1 4 0 0 0 -1 0 0 0 1 0 0 0 1 {part}\n")),
            glyphs.model(&format!("1 4 0 0 0 1 0 0 0 1 0 0 0 1 {part}\n")),
            "{part}"
        );
    }
}

#[test]
fn a_model_glyph_is_its_parts_glyphs_whatever_order_its_lines_come_in() {
    let glyphs = Glyphs::new(fixture_library());
    assert_eq!(
        glyphs.model("1 16 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat\n"),
        glyphs.part("3811.dat")
    );
    let pile = String::from_utf8(repository_file("packages/import/test-data/custom-pile.ldr"))
        .expect("the custom pile is UTF-8");
    let (header, lines): (Vec<&str>, Vec<&str>) =
        pile.lines().partition(|line| !line.starts_with("1 "));
    let reversed: Vec<&str> = header.iter().chain(lines.iter().rev()).copied().collect();
    let glyph = glyphs.model(&pile);
    assert!(glyph.width > 0 && glyph.colors.len() > 1);
    assert_eq!(glyphs.model(&reversed.join("\n")), glyph);
}

#[test]
fn the_highest_opaque_face_colours_a_pixel_a_clear_face_above_it_blends_over_it_and_clear_over_nothing_shows_as_itself(
) {
    let glyphs = Glyphs::new(fixture_library());
    let glyph = glyphs.model(
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat\n\
         1 14 -30 -8 10 1 0 0 0 1 0 0 0 1 3024.dat\n\
         1 47 40 -8 0 1 0 0 0 1 0 0 0 1 3020.dat\n",
    );
    assert_eq!(glyph.origin, [-16, -8]);
    assert_eq!((glyph.width, glyph.depth), (48, 16));
    for row in 0..glyph.depth {
        for column in 0..glyph.width {
            let expected = match (column, row) {
                (0..8, 0..8) => YELLOW,
                (0..16, _) => RED,
                (16..32, _) => TRANS_CLEAR_OVER_RED,
                _ => TRANS_CLEAR,
            };
            assert_eq!(
                pixel(&glyph, column, row),
                (FULL, expected),
                "pixel {column}, {row}"
            );
        }
    }
}

#[test]
fn a_nearly_opaque_glow_part_above_an_opaque_face_blends_by_its_own_alpha_and_a_clear_part_below_one_doesnt_show(
) {
    let glyphs = Glyphs::new(fixture_library());
    let glyph = glyphs.model(
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat\n\
         1 21 30 -8 -10 1 0 0 0 1 0 0 0 1 3024.dat\n\
         1 47 -30 8 10 1 0 0 0 1 0 0 0 1 3024.dat\n",
    );
    assert_eq!(glyph.origin, [-16, -8]);
    assert_eq!((glyph.width, glyph.depth), (32, 16));
    for row in 0..glyph.depth {
        for column in 0..glyph.width {
            let expected = match (column, row) {
                (24..32, 8..16) => GLOW_IN_DARK_OVER_RED,
                _ => RED,
            };
            assert_eq!(
                pixel(&glyph, column, row),
                (FULL, expected),
                "pixel {column}, {row}"
            );
        }
    }
}

fn assert_one_plate_over_red(glyph: &Glyph, over_red: u32) {
    assert_eq!(glyph.origin, [-16, -8]);
    assert_eq!((glyph.width, glyph.depth), (32, 16));
    for row in 0..glyph.depth {
        for column in 0..glyph.width {
            let expected = match (column, row) {
                (24..32, 8..16) => over_red,
                _ => RED,
            };
            assert_eq!(
                pixel(glyph, column, row),
                (FULL, expected),
                "pixel {column}, {row}"
            );
        }
    }
}

#[test]
fn a_nearly_opaque_colour_the_users_own_file_defines_blends_over_the_opaque_face_beneath_it_by_its_own_alpha(
) {
    let glyph = Glyphs::new(fixture_library()).model(
        "0 !COLOUR My_Glow CODE 600 VALUE #E0FFB0 EDGE #B8FF4D ALPHA 245\n\
         1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat\n\
         1 600 30 -8 -10 1 0 0 0 1 0 0 0 1 3024.dat\n",
    );
    assert_one_plate_over_red(&glyph, GLOW_IN_DARK_OVER_RED);
}

#[test]
fn a_trans_green_the_users_own_file_defines_at_half_alpha_blends_over_the_opaque_face_beneath_it() {
    let glyph = Glyphs::new(fixture_library()).model(
        "0 !COLOUR My_Trans_Green CODE 601 VALUE #237841 EDGE #174F2B ALPHA 128\n\
         1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat\n\
         1 601 30 -8 -10 1 0 0 0 1 0 0 0 1 3024.dat\n",
    );
    assert_one_plate_over_red(&glyph, TRANS_GREEN_OVER_RED);
}

fn shown_colours(glyph: &Glyph, inherited: u32) -> Vec<Option<u32>> {
    glyph
        .coverage
        .iter()
        .zip(&glyph.color_index)
        .map(|(&coverage, &index)| {
            (coverage > 0).then(|| match glyph.colors[index as usize] {
                MAIN_COLOUR => inherited,
                color => color,
            })
        })
        .collect()
}

#[test]
fn a_printed_road_plates_glyph_coloured_once_placed_shows_the_same_pixels_as_one_baked_in_that_colour(
) {
    let glyphs = Glyphs::new(fixture_library());
    for part in [
        "44336p01.dat",
        "44336p02.dat",
        "44336p03.dat",
        "44336p04.dat",
        "44341p01.dat",
        "44341p02.dat",
        "44342p01.dat",
        "44342p02.dat",
        "44343p01.dat",
        "44343p02.dat",
        "44343p03.dat",
    ] {
        let palette = glyphs.part(part);
        for color in [DARK_BLUISH_GREY, LIGHT_BLUISH_GREY] {
            let placed = glyphs.placed(part, &Affine::IDENTITY, color);
            assert_eq!(
                (
                    placed.origin,
                    &placed.coverage,
                    shown_colours(&placed, color)
                ),
                (
                    palette.origin,
                    &palette.coverage,
                    shown_colours(&palette, color)
                ),
                "{part} in {color}"
            );
        }
    }
}

fn with_custom_part(name: &str, text: &str) -> MemoryLibrary {
    let MemoryLibrary(mut files) = fixture_library();
    files.insert(name.to_string(), text.to_string());
    MemoryLibrary(files)
}

#[test]
fn a_custom_part_from_the_users_file_shows_its_own_faces_sample_by_sample() {
    let library = with_custom_part(
        "my-slab.dat",
        "0 My slab and wedge\n\
         0 Name: my-slab.dat\n\
         0 Author: Brick Railroad tests\n\
         4 16 0 0 0 50 0 0 50 0 15 0 0 15\n\
         3 16 0 0 20 20 0 20 0 0 40\n",
    );
    let glyph = Glyphs::new(library).part("my-slab.dat");
    let slab_samples = 80 * 24;
    let wedge_samples = (1..=32).sum::<u64>();
    assert_eq!(covered_samples(&glyph), slab_samples + wedge_samples);
    assert_eq!(glyph.origin, [0, -16]);
    assert_eq!((glyph.width, glyph.depth), (20, 16));
    for row in 10..16 {
        for column in 0..20 {
            assert_eq!(pixel(&glyph, column, row), (FULL, MAIN_COLOUR));
        }
    }
    assert_eq!(glyph.outline.len(), 2);
    assert_eq!(glyph.outline[1], [[0, 40], [80, 40], [80, 64], [0, 64]]);
}

fn users_part_of_two_rects(name: &str, lines: [&str; 2]) -> Glyph {
    let text = format!(
        "0 My two rects\n0 Name: {name}\n0 Author: Brick Railroad tests\n{}\n{}\n",
        lines[0], lines[1]
    );
    Glyphs::new(with_custom_part(name, &text)).part(name)
}

#[test]
fn where_two_coplanar_faces_of_a_users_part_overlap_the_one_that_comes_first_in_the_file_shows_whatever_its_colour_code(
) {
    let dark_from_0_to_50 = "1 72 25 0 7.5 25 0 0 0 1 0 0 0 7.5 rect.dat";
    let light_from_25_to_75 = "1 71 50 0 7.5 25 0 0 0 1 0 0 0 7.5 rect.dat";
    for (lines, first) in [
        ([dark_from_0_to_50, light_from_25_to_75], DARK_BLUISH_GREY),
        ([light_from_25_to_75, dark_from_0_to_50], LIGHT_BLUISH_GREY),
    ] {
        let glyph = users_part_of_two_rects("my-overlap.dat", lines);
        assert_eq!((glyph.width, glyph.depth), (30, 6));
        for row in 0..glyph.depth {
            for column in 0..glyph.width {
                let expected = match column {
                    0..10 => DARK_BLUISH_GREY,
                    10..20 => first,
                    _ => LIGHT_BLUISH_GREY,
                };
                assert_eq!(
                    pixel(&glyph, column, row),
                    (FULL, expected),
                    "pixel {column}, {row} with {first} first"
                );
            }
        }
    }
}

#[test]
fn a_pixel_whose_two_colours_cover_equally_many_samples_takes_the_one_that_comes_first_in_the_users_file_and_blends_in_the_other(
) {
    let dark_left_half = "1 72 0.625 0 1.25 0.625 0 0 0 1 0 0 0 1.25 rect.dat";
    let light_right_half = "1 71 1.875 0 1.25 0.625 0 0 0 1 0 0 0 1.25 rect.dat";
    for (lines, first, second) in [
        (
            [dark_left_half, light_right_half],
            DARK_BLUISH_GREY,
            LIGHT_BLUISH_GREY,
        ),
        (
            [light_right_half, dark_left_half],
            LIGHT_BLUISH_GREY,
            DARK_BLUISH_GREY,
        ),
    ] {
        let glyph = users_part_of_two_rects("my-split-pixel.dat", lines);
        assert_eq!((glyph.width, glyph.depth), (1, 1));
        assert_eq!(covered_samples(&glyph), 16);
        assert_eq!(pixel(&glyph, 0, 0), (FULL, first), "{first} first");
        assert_eq!(blend(&glyph, 0, 0), (FULL / 2, second), "{first} first");
    }
}

#[test]
fn a_third_colour_in_a_pixel_leaves_its_samples_to_the_two_that_show_most() {
    let library = with_custom_part(
        "my-stripes.dat",
        "0 My stripes\n\
         0 Name: my-stripes.dat\n\
         0 Author: Brick Railroad tests\n\
         1 72 0.625 0 1.25 0.625 0 0 0 1 0 0 0 1.25 rect.dat\n\
         1 71 1.5625 0 1.25 0.3125 0 0 0 1 0 0 0 1.25 rect.dat\n\
         1 14 2.1875 0 1.25 0.3125 0 0 0 1 0 0 0 1.25 rect.dat\n",
    );
    let glyph = Glyphs::new(library).part("my-stripes.dat");
    assert_eq!(pixel(&glyph, 0, 0), (FULL, DARK_BLUISH_GREY));
    assert_eq!(blend(&glyph, 0, 0), (5, LIGHT_BLUISH_GREY));
    assert_eq!(glyph.colors, [LIGHT_BLUISH_GREY, DARK_BLUISH_GREY]);
}

#[test]
fn each_pixel_knows_how_high_what_it_shows_stands() {
    let glyph = Glyphs::new(fixture_library()).model(
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3020.dat\n\
         1 14 -30 -8 10 1 0 0 0 1 0 0 0 1 3024.dat\n",
    );
    let (plate, stud) = (8, 4);
    assert_eq!(glyph.top, plate + stud);
    assert_eq!(height(&glyph, 0, 0), plate);
    assert_eq!(height(&glyph, 4, 4), plate + stud);
    assert_eq!(height(&glyph, 8, 0), 0);
    assert_eq!(height(&glyph, 12, 4), stud);
}

#[test]
fn a_pixel_nothing_covers_holds_the_height_of_the_one_before_it() {
    let library = with_custom_part(
        "my-steps.dat",
        "0 My steps\n\
         0 Name: my-steps.dat\n\
         0 Author: Brick Railroad tests\n\
         1 16 2.5 -40 2.5 2.5 0 0 0 1 0 0 0 2.5 rect.dat\n\
         1 16 12.5 -10.5 2.5 2.5 0 0 0 1 0 0 0 2.5 rect.dat\n",
    );
    let glyph = Glyphs::new(library).part("my-steps.dat");
    assert_eq!((glyph.width, glyph.depth, glyph.top), (6, 2, 40));
    assert_eq!(glyph.drops[..6], [0, 0, 0, 0, 30, 30]);
    assert_eq!(glyph.coverage[..6], [FULL, FULL, 0, 0, FULL, FULL]);
}

#[test]
fn squares_that_touch_only_at_a_corner_keep_separate_outlines() {
    let library = with_custom_part(
        "my-checker.dat",
        "0 My checker\n\
         0 Name: my-checker.dat\n\
         0 Author: Brick Railroad tests\n\
         4 16 0 0 0 20 0 0 20 0 20 0 0 20\n\
         4 16 20 0 20 40 0 20 40 0 40 20 0 40\n",
    );
    let glyph = Glyphs::new(library).part("my-checker.dat");
    assert_eq!(glyph.origin, [0, -16]);
    assert_eq!(
        glyph.outline,
        [
            vec![[32, 0], [64, 0], [64, 32], [32, 32]],
            vec![[0, 32], [32, 32], [32, 64], [0, 64]]
        ]
    );
}

#[test]
fn a_part_whose_faces_are_all_seen_edge_on_from_above_has_an_empty_glyph() {
    let library = with_custom_part(
        "my-fence.dat",
        "0 My fence\n\
         0 Name: my-fence.dat\n\
         0 Author: Brick Railroad tests\n\
         1 16 0 0 0 10 0 0 0 24 0 0 0 10 4-4cyli.dat\n\
         4 16 -30 0 0 30 0 0 30 -24 0 -30 -24 0\n",
    );
    assert_eq!(Glyphs::new(library).part("my-fence.dat"), Glyph::empty());
}
