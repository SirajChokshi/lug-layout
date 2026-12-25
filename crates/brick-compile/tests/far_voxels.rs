mod common;

use std::fs;
use std::path::Path;

use brick_compile::bake::{FarVoxels, ModelBaker};
use brick_ldraw::colors::ColourTable;
use brick_ldraw::model::ModelInstance;
use brick_math::affine::Affine;
use brick_solid::voxel::VoxelError;
use common::fixture_library;

const BRICK_2X4: &str = "3001.dat";
const RED: u32 = 4;
const THIRD_LDU: f64 = 1.0 / 3.0;
const BRICK_2X4_CELLS: [usize; 3] = [4, 3, 2];

fn table_depth() -> f64 {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/verified-facts/geometry.json");
    let geometry: serde_json::Value =
        serde_json::from_slice(&fs::read(path).expect("geometry facts are readable"))
            .expect("geometry facts are JSON");
    geometry["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("geometry facts record the table plane depth")
}

fn far_voxels_of_a_brick_raised_by(height: f64) -> FarVoxels {
    let library = fixture_library();
    let mut baker = ModelBaker::new(
        &library,
        vec!["stud.dat".to_string()],
        Vec::new(),
        ColourTable::default(),
        table_depth(),
    )
    .expect("the stud primitive compiles");
    let brick = ModelInstance {
        part: BRICK_2X4.to_string(),
        inline: None,
        color: RED,
        matrix: Affine {
            m: [
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, height, 0.0, 0.0, 1.0, 0.0,
            ],
        },
        submodel: None,
    };
    let drawn = [brick];
    let shape = baker.lattice_shape(BRICK_2X4).expect("the brick compiles");
    let lattice = baker
        .lattice(&drawn, &[&shape])
        .expect("the brick has one stud phase");
    baker
        .voxels(&drawn, lattice.as_ref())
        .expect("the far bake runs")
}

#[test]
fn a_model_whose_phase_layer_is_off_a_whole_ldu_gets_no_far_mesh_and_says_why() {
    match far_voxels_of_a_brick_raised_by(THIRD_LDU) {
        FarVoxels::Omitted(reason @ VoxelError::FractionalPhaseLayer(layer_y)) => {
            assert_ne!(layer_y.fract(), 0.0);
            assert_eq!(
                reason.to_string(),
                format!("phase layer at y = {layer_y} is not on a whole LDU")
            );
        }
        other => panic!("a fractional phase layer omits the far mesh, but got {other:?}"),
    }
}

#[test]
fn a_model_whose_phase_layer_is_on_a_whole_ldu_keeps_its_voxel_far_mesh() {
    match far_voxels_of_a_brick_raised_by(0.0) {
        FarVoxels::Grid(grid) => {
            assert_eq!(grid.dims, BRICK_2X4_CELLS);
            assert_eq!(grid.count(), BRICK_2X4_CELLS.iter().product::<usize>());
            assert!(grid.colors.iter().all(|&color| color == RED));
        }
        other => panic!("a brick on a whole-LDU phase layer keeps its far mesh, but got {other:?}"),
    }
}

const BLUE: u32 = 1;
const TRANS_CLEAR: u32 = 47;
const BRICK_HEIGHT_LDU: f64 = 24.0;
const COLOURS: &str = "0 !COLOUR Blue CODE 1 VALUE #0055BF EDGE #333333
0 !COLOUR Red CODE 4 VALUE #C91A09 EDGE #333333
0 !COLOUR Trans_Clear CODE 47 VALUE #FCFCFC EDGE #C3C3C3 ALPHA 128
";

fn brick(color: u32, y: f64) -> ModelInstance {
    ModelInstance {
        part: BRICK_2X4.to_string(),
        inline: None,
        color,
        matrix: Affine {
            m: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, y, 0.0, 0.0, 1.0, 0.0],
        },
        submodel: None,
    }
}

fn red_far_triangles_under_a_brick_coloured(upper: u32) -> usize {
    let library = fixture_library();
    let mut baker = ModelBaker::new(
        &library,
        vec!["stud.dat".to_string()],
        Vec::new(),
        ColourTable::from_ldconfig(&brick_ldraw::colors::parse_ldconfig(COLOURS)),
        table_depth(),
    )
    .expect("the stud primitive compiles");
    let drawn = [brick(RED, 0.0), brick(upper, -BRICK_HEIGHT_LDU)];
    let shape = baker.lattice_shape(BRICK_2X4).expect("the brick compiles");
    let lattice = baker
        .lattice(&drawn, &[&shape, &shape])
        .expect("the bricks share one stud phase");
    let FarVoxels::Grid(grid) = baker
        .voxels(&drawn, lattice.as_ref())
        .expect("the far bake runs")
    else {
        panic!("two stacked bricks keep their far mesh");
    };
    brick_solid::voxel::greedy_mesh(&grid)
        .groups
        .iter()
        .filter(|group| group.color == RED)
        .map(|group| group.indices.len() / 3)
        .sum()
}

#[test]
fn a_brick_under_a_see_through_one_keeps_the_top_face_an_opaque_one_would_hide() {
    let under_glass = red_far_triangles_under_a_brick_coloured(TRANS_CLEAR);
    let under_blue = red_far_triangles_under_a_brick_coloured(BLUE);
    assert!(
        under_glass > under_blue,
        "{under_glass} red triangles under glass, {under_blue} under blue"
    );
}
