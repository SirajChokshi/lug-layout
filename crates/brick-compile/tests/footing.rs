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

const HALF_STUD_LDU: f64 = 10.0;

struct Framed {
    cells: ModelCells,
    seats_on_its_own: bool,
    underside: f64,
}

fn framed_cells(source: &str) -> Framed {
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
    let own = baker
        .lattice(&model.instances, &drawn)
        .expect("one lattice phase")
        .is_some_and(|lattice| !lattice.framed);
    let underside = baker
        .underside(&model.instances)
        .expect("the underside is measured");
    let framed = baker
        .framed_by_origin(&model.instances, &drawn)
        .expect("the framed model seats");
    let lattice = framed
        .seating
        .lattice
        .as_ref()
        .expect("an origin frame gives a lattice");
    let cells = baker
        .cover(&framed.instances, &drawn, Some(lattice), CoverShard::WHOLE)
        .expect("the cover fits")
        .cells
        .expect("a lattice gives cells");
    Framed {
        cells,
        seats_on_its_own: own,
        underside,
    }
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

#[test]
fn a_users_bush_and_bush_base_keep_their_surfaces_and_the_base_bakes_its_seat() {
    let baked = |name: &str| {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/test-fixtures/user-files")
            .join(name);
        baked_cells(&fs::read_to_string(path).expect("the user's file is readable"))
    };
    for name in ["my-bush.ldr", "my-old-bush.ldr"] {
        let cells = baked(name);
        assert!(cells
            .part_cells
            .surface_meshes
            .instance_mesh
            .iter()
            .all(|&mesh| mesh != u32::MAX));
    }
    let bed = baked("my-bush-bed.ldr").part_cells;
    assert_eq!(bed.surface_meshes.instance_mesh[0], u32::MAX);
    assert_ne!(bed.surface_meshes.instance_mesh[1], u32::MAX);
    assert_eq!(bed.surface_meshes.instance_matrix.len(), 12);
    let seats: Vec<i32> = bed
        .aims
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| pair[1])
        .collect();
    assert!(!seats.is_empty());
    assert!(seats.iter().all(|&aim| aim == 640));
}

#[test]
fn an_ordinary_slope_and_a_round_plate_stay_box_only() {
    let source = "0 My slope and round plate
0 Name: my-slope-and-round-plate.ldr
0 Author: lug-layout tests
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3039.dat
1 4 60 0 0 1 0 0 0 1 0 0 0 1 6141.dat
1 4 100 0 0 1 0 0 0 1 0 0 0 1 54200.dat
";
    let cells = baked_cells(source).part_cells;
    assert_eq!(cells.surface_meshes.instance_mesh, vec![u32::MAX; 3]);
    assert!(cells.surface_meshes.instance_matrix.is_empty());
    assert!(cells.surface_meshes.meshes.is_empty());
    assert!(cells.aims.is_empty());
}

#[test]
fn only_the_bush_of_a_users_mixed_file_carries_a_surface() {
    let source = "0 My mixed yard
0 Name: my-mixed-yard.ldr
0 Author: lug-layout tests
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3039.dat
1 288 80 0 0 1 0 0 0 1 0 0 0 1 6065.dat
1 4 200 0 0 1 0 0 0 1 0 0 0 1 6141.dat
1 4 260 0 0 1 0 0 0 1 0 0 0 1 4589.dat
";
    let cells = baked_cells(source).part_cells;
    let meshed: Vec<bool> = cells
        .surface_meshes
        .instance_mesh
        .iter()
        .map(|&mesh| mesh != u32::MAX)
        .collect();
    assert_eq!(meshed, vec![false, true, false, false]);
    assert_eq!(cells.surface_meshes.instance_matrix.len(), 12);
}

fn shifted_half_a_stud(source: &str) -> String {
    source
        .lines()
        .map(|line| {
            let mut words: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
            if words.first().map(String::as_str) == Some("1") {
                let x: f64 = words[2].parse().expect("a placement's x is a number");
                words[2] = (x + HALF_STUD_LDU).to_string();
            }
            words.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n"
}

#[test]
fn an_origin_framed_module_that_seats_on_its_own_keeps_its_own_floor() {
    let own = baked_cells(SIGNAL_BOX_MODULE);
    let Framed {
        cells: framed,
        seats_on_its_own,
        ..
    } = framed_cells(&shifted_half_a_stud(SIGNAL_BOX_MODULE));

    assert!(seats_on_its_own);
    assert_eq!(framed.bottom_y, own.bottom_y);
    let standing = |cells: &ModelCells| {
        cells
            .footing
            .instance
            .iter()
            .copied()
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(standing(&own).len(), 1);
    assert_eq!(standing(&framed), standing(&own));
    let lowest = |cells: &ModelCells| {
        cells
            .column_bottom
            .iter()
            .copied()
            .filter(|&bottom| bottom != EMPTY_COLUMN)
            .min()
    };
    assert_eq!(lowest(&framed), lowest(&own));
}

const BETWEEN_WHOLE_PLATES_LDU: f64 = 5.0;

fn lowered(source: &str, ldu: f64) -> String {
    source
        .lines()
        .map(|line| {
            let mut words: Vec<String> = line.split_whitespace().map(str::to_owned).collect();
            if words.first().map(String::as_str) == Some("1") {
                let y: f64 = words[3].parse().expect("a placement's y is a number");
                words[3] = (y + ldu).to_string();
            }
            words.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n"
}

#[test]
fn an_origin_framed_module_set_between_whole_plates_keeps_its_offset_above_the_plate_below() {
    let framed = framed_cells(&lowered(
        &shifted_half_a_stud(SIGNAL_BOX_MODULE),
        BETWEEN_WHOLE_PLATES_LDU,
    ));

    assert!(framed.seats_on_its_own);
    let plate_below = (framed.underside / PLATE_LDU).floor() * PLATE_LDU;
    assert_ne!(framed.underside, plate_below);
    let lowest = framed
        .cells
        .column_bottom
        .iter()
        .copied()
        .filter(|&bottom| bottom != EMPTY_COLUMN)
        .min()
        .expect("the module covers a column");
    assert_eq!(
        framed.cells.bottom_y + f64::from(lowest) * PLATE_LDU,
        plate_below
    );
}

const AXLE: &str = "0 My axle
0 Name: my-axle.ldr
0 Author: lug-layout tests
0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt
1 0 10 -3 0 1 0 0 0 1 0 0 0 1 3705.dat
";
const PLATE_LDU: f64 = 8.0;

#[test]
fn an_origin_framed_part_with_no_studs_or_receptors_rounds_its_floor_down_to_whole_plates() {
    let framed = framed_cells(AXLE);

    assert!(!framed.seats_on_its_own);
    assert_ne!(framed.underside.rem_euclid(PLATE_LDU), 0.0);
    let plate_below = (framed.underside / PLATE_LDU).floor() * PLATE_LDU;
    let lowest = framed
        .cells
        .column_bottom
        .iter()
        .copied()
        .filter(|&bottom| bottom != EMPTY_COLUMN)
        .min()
        .expect("the axle covers a column");
    assert_eq!(
        framed.cells.bottom_y + f64::from(lowest) * PLATE_LDU,
        plate_below
    );
}
