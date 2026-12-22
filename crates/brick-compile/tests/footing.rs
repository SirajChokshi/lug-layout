mod common;

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use brick_compile::bake::{LatticeShape, ModelBaker};
use brick_ldraw::colors::ColourTable;
use brick_ldraw::model::bake_model;
use brick_solid::cover::{CoverShard, ModelCells, EMPTY_COLUMN};
use common::fixture_library;

const NEAR_STRAIGHT: usize = 0;
const FAR_STRAIGHT: usize = 1;
const WALL_AT_THE_FAR_END: usize = 2;
const BRICK_ON_THE_TABLE: usize = 3;
const BRICK_ON_A_BRICK: usize = 4;

const RUN_AND_WALL: &str = "0 Custom run with a wall at its far end
0 Name: custom-run-and-wall.ldr
0 Author: lug-layout tests
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat
1 16 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat
1 4 490 -16 50 1 0 0 0 1 0 0 0 1 3005.dat
1 4 580 -16 0 1 0 0 0 1 0 0 0 1 3001.dat
1 4 580 -40 0 1 0 0 0 1 0 0 0 1 3001.dat
";

const BASEPLATE: usize = 0;
const BASEPLATE_HALF_LDU: f64 = 320.0;
const BASEPLATE_CELLS: usize = 32 * 32;

const SIGNAL_BOX_MODULE: &str = "0 My signal box module
0 Name: my-signal-box-module.ldr
0 Author: Brick Railroad builder pass
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat
1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat
1 16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat
1 71 310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat
1 71 310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat
1 71 -310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat
1 71 -310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat
1 0 320 -14 -200 1 0 0 0 1 0 0 0 1 2780.dat
1 0 320 -14 200 1 0 0 0 1 0 0 0 1 2780.dat
1 4 0 -24 -180 1 0 0 0 1 0 0 0 1 3001.dat
1 4 0 -48 -180 1 0 0 0 1 0 0 0 1 3001.dat
1 72 0 -56 -180 1 0 0 0 1 0 0 0 1 3020.dat
1 14 30 -64 -190 1 0 0 0 1 0 0 0 1 3024.dat
";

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

fn baked_cells(source: &str) -> ModelCells {
    let library = fixture_library();
    let model = bake_model(source).expect("the model bakes");
    let mut baker = ModelBaker::new(
        &library,
        vec!["stud.dat".to_string(), "stud2.dat".to_string()],
        Vec::new(),
        ColourTable::default(),
        table_depth(),
    )
    .expect("the baker measures the stud");
    let shapes: Vec<LatticeShape> = model
        .instances
        .iter()
        .map(|instance| baker.lattice_shape(&instance.part).expect("part compiles"))
        .collect();
    let drawn: Vec<&LatticeShape> = shapes.iter().collect();
    let lattice = baker
        .lattice(&model.instances, &drawn)
        .expect("one lattice phase");
    baker
        .cover(
            &model.instances,
            &drawn,
            lattice.as_ref(),
            CoverShard::WHOLE,
        )
        .expect("the cover fits")
        .cells
        .expect("a lattice gives cells")
}

fn cell_at(cells: &ModelCells, x: f64, z: f64) -> usize {
    let i = ((x - cells.origin[0]) / 20.0) as usize;
    let j = ((z - cells.origin[1]) / 20.0) as usize;
    j * cells.width + i
}

fn footing_of(cells: &ModelCells, instance: usize) -> Vec<usize> {
    cells
        .footing
        .instance
        .iter()
        .zip(&cells.footing.cell)
        .filter(|(&of, _)| of == instance)
        .map(|(_, &cell)| cell)
        .collect()
}

fn columns_of(cells: &ModelCells, footing: &[usize]) -> BTreeSet<usize> {
    footing.iter().map(|cell| cell % cells.width).collect()
}

#[test]
fn a_part_stands_only_in_the_cells_where_its_own_underside_seats_on_a_stud_at_the_model_underside()
{
    let cells = baked_cells(RUN_AND_WALL);

    let wall = cell_at(&cells, 490.0, -50.0);
    assert_eq!(footing_of(&cells, WALL_AT_THE_FAR_END), [wall]);
    assert!(
        !footing_of(&cells, FAR_STRAIGHT).contains(&wall),
        "the far straight's joiner reaches past its end at x = 480 into the wall's cell but seats on no stud there"
    );
    let brick: Vec<usize> = [-10.0, 10.0]
        .into_iter()
        .flat_map(|z| [550.0, 570.0, 590.0, 610.0].map(|x| cell_at(&cells, x, z)))
        .collect();
    assert_eq!(footing_of(&cells, BRICK_ON_THE_TABLE), brick);
    assert!(footing_of(&cells, BRICK_ON_A_BRICK).is_empty());

    let joint = cell_at(&cells, 170.0, 0.0) % cells.width;
    let near = columns_of(&cells, &footing_of(&cells, NEAR_STRAIGHT));
    let far = columns_of(&cells, &footing_of(&cells, FAR_STRAIGHT));
    assert!(near.iter().all(|&column| column < joint) && !near.is_empty());
    assert!(far.iter().all(|&column| column >= joint) && !far.is_empty());
}

#[test]
fn a_module_on_its_own_baseplate_stands_on_the_baseplate_alone_so_pins_past_its_edge_stand_on_nothing(
) {
    let cells = baked_cells(SIGNAL_BOX_MODULE);

    let standing: BTreeSet<usize> = cells.footing.instance.iter().copied().collect();
    assert_eq!(standing, BTreeSet::from([BASEPLATE]));
    let baseplate = footing_of(&cells, BASEPLATE);
    assert_eq!(baseplate.len(), BASEPLATE_CELLS);
    let inside = |cell: &usize| {
        let x = cells.origin[0] + 20.0 * (cell % cells.width) as f64 + 10.0;
        let z = cells.origin[1] + 20.0 * (cell / cells.width) as f64 + 10.0;
        x.abs() < BASEPLATE_HALF_LDU && z.abs() < BASEPLATE_HALF_LDU
    };
    assert!(baseplate.iter().all(inside));
    assert!(
        cells
            .column_top
            .iter()
            .enumerate()
            .any(|(cell, &top)| top != EMPTY_COLUMN && !inside(&cell)),
        "the pins at x = 320 reach past the baseplate's edge"
    );
}

#[test]
fn the_instances_footing_cells_together_are_the_footprint_cells() {
    let cells = baked_cells(RUN_AND_WALL);
    let footprint: BTreeSet<usize> = cells.footprint.iter().copied().collect();
    let united: BTreeSet<usize> = cells.footing.cell.iter().copied().collect();
    assert_eq!(united, footprint);

    let pairs: Vec<(usize, usize)> = cells
        .footing
        .instance
        .iter()
        .copied()
        .zip(cells.footing.cell.iter().copied())
        .collect();
    assert!(
        pairs.windows(2).all(|pair| pair[0] < pair[1]),
        "listed once each, by instance and then by cell"
    );
}
