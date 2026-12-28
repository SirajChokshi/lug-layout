mod common;

use std::cell::RefCell;
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::Path;

use brick_compile::compile::{stud_primitives_from_table, RollingMode};
use brick_compile::inline::compare_inline_part;
use brick_compile::{compile_part, CompileError, CompileOptions};
use brick_extract::technic::{Line, Pin, TechnicPart};
use brick_extract::TechnicPrimitives;
use brick_ldraw::flatten::{FlattenError, INHERIT_COLOR, MAX_LINES, MAX_TRIANGLES};
use brick_ldraw::malformed::{Malformation, MalformedGeometry};
use brick_ldraw::model::mpd_sections;
use brick_ldraw::{Library, Lod};
use brick_math::trig::{atan2, planar_length};
use brick_math::units::SIXTEENTHS_PER_LDU;
use common::{fixture_library, MemoryLibrary};

fn memory(files: &[(&str, &str)]) -> MemoryLibrary {
    MemoryLibrary(
        files
            .iter()
            .map(|(path, source)| (path.to_string(), source.to_string()))
            .collect(),
    )
}

const CA: &str = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
const NON_CA: &str = "0 !LICENSE Not redistributable : see NonCAreadme.txt";

#[test]
fn compiles_a_closure_whatever_licence_its_files_name_or_without_one() {
    let part =
        format!("0 Part\n{CA}\n0 BFC CERTIFY CCW\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\sub.dat\n");
    for license_line in [NON_CA, "0 Author: someone"] {
        let sub = format!("0 Sub\n{license_line}\n3 16 0 0 0 1 0 0 0 0 1\n");
        let library = memory(&[("parts/part.dat", &part), ("parts/s/sub.dat", &sub)]);
        assert!(compile_part(&library, "part.dat", &CompileOptions::default()).is_ok());
    }
}

fn first_triangle_normal_y(part: &str) -> f32 {
    let face = "0 Face\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n0 BFC CERTIFY CCW\n3 16 0 0 0 0 0 1 1 0 0\n";
    let library = memory(&[("parts/part.dat", part), ("parts/face.dat", face)]);
    let compiled =
        compile_part(&library, "part.dat", &CompileOptions::default()).expect("compiles");
    compiled.mesh.normals[1]
}

#[test]
fn unofficial_gate_rejects_unofficial_files_unless_allowlisted() {
    let part =
        format!("0 Part\n{CA}\n0 BFC CERTIFY CCW\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\sub.dat\n");
    let sub = format!("0 Sub\n0 !LDRAW_ORG Unofficial_Subpart\n{CA}\n3 16 0 0 0 1 0 0 0 0 1\n");
    let library = memory(&[("parts/part.dat", &part), ("parts/s/sub.dat", &sub)]);

    let rejected = compile_part(&library, "part.dat", &CompileOptions::default());
    assert_eq!(
        rejected.err(),
        Some(CompileError::Unofficial {
            path: "parts/s/sub.dat".into(),
            ldraw_org: "Unofficial_Subpart".into(),
        })
    );

    let allowlisted = CompileOptions {
        unofficial_allowlist: vec!["parts/s/sub.dat".into()],
        ..CompileOptions::default()
    };
    assert!(compile_part(&library, "part.dat", &allowlisted).is_ok());
}

const UNIT_BOX: &str = "0 Box
0 BFC CERTIFY CCW
4 16 -1 -1 -1 1 -1 -1 1 -1 1 -1 -1 1
4 16 -1 1 1 1 1 1 1 1 -1 -1 1 -1
4 16 -1 -1 1 1 -1 1 1 1 1 -1 1 1
4 16 1 -1 -1 -1 -1 -1 -1 1 -1 1 1 -1
4 16 1 -1 1 1 -1 -1 1 1 -1 1 1 1
4 16 -1 -1 -1 -1 -1 1 -1 1 1 -1 1 -1
";

const TRANS_CLEAR: u32 = 47;

fn far_triangles_of_a_box_inside_a_box_coloured(outer: u32) -> usize {
    const FRAME: u32 = 15;
    let part = format!(
        "0 Part\n0 BFC CERTIFY CCW\n1 {FRAME} 0 0 0 5 0 0 0 5 0 0 0 5 box.dat\n1 {outer} 0 0 0 9 0 0 0 9 0 0 0 9 box.dat\n"
    );
    let library = memory(&[("parts/part.dat", &part), ("p/box.dat", UNIT_BOX)]);
    let options = CompileOptions {
        lod: Lod::Far,
        see_through: HashSet::from([TRANS_CLEAR]),
        ..CompileOptions::default()
    };
    compile_part(&library, "part.dat", &options)
        .expect("compiles")
        .mesh
        .groups
        .iter()
        .filter(|group| group.color == FRAME)
        .map(|group| group.indices.len() / 3)
        .sum()
}

#[test]
fn a_far_mesh_keeps_the_solid_faces_behind_its_own_glass_and_drops_those_behind_its_solid_ones() {
    const RED: u32 = 4;
    assert_eq!(
        [TRANS_CLEAR, RED].map(far_triangles_of_a_box_inside_a_box_coloured),
        [10, 0]
    );
}

struct AskedLibrary {
    files: MemoryLibrary,
    missing_asked: RefCell<BTreeSet<String>>,
}

impl Library for AskedLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        let found = self.files.source(path);
        if found.is_none() {
            self.missing_asked.borrow_mut().insert(path.to_string());
        }
        found
    }
}

#[test]
fn one_compile_pass_asks_for_every_missing_file_in_the_closure_and_reports_the_first() {
    let part = format!(
        "0 Part\n{CA}\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\present.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\gone-a.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\gone-b.dat\n"
    );
    let present = format!("0 Present\n{CA}\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 deep-gone.dat\n");
    let library = AskedLibrary {
        files: memory(&[("parts/part.dat", &part), ("parts/s/present.dat", &present)]),
        missing_asked: RefCell::new(BTreeSet::new()),
    };

    let result = compile_part(&library, "part.dat", &CompileOptions::default());

    assert_eq!(
        result.err(),
        Some(CompileError::Flatten(FlattenError::Unresolved {
            reference: "deep-gone.dat".into(),
            from: "parts/s/present.dat".into(),
        }))
    );
    let asked = library.missing_asked.borrow();
    for reference in ["s/gone-a.dat", "s/gone-b.dat", "deep-gone.dat"] {
        assert!(
            asked.contains(&format!("parts/{reference}")),
            "{reference} was not asked for in the same pass: {asked:?}"
        );
    }
}

#[test]
fn a_part_the_library_lacks_is_named_alone_and_a_missing_sub_file_with_the_file_that_needs_it() {
    let part = format!("0 Part\n{CA}\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\gone.dat\n");
    let library = memory(&[("parts/part.dat", &part)]);
    let message = |reference: &str| {
        compile_part(&library, reference, &CompileOptions::default())
            .err()
            .map(|error| error.to_string())
    };

    assert_eq!(
        message("3005.dat").as_deref(),
        Some("unresolved reference 3005.dat")
    );
    assert_eq!(
        message("part.dat").as_deref(),
        Some("unresolved reference s/gone.dat in parts/part.dat")
    );
}

fn doubling_part(levels: usize, leaf: &str) -> MemoryLibrary {
    let file = |body: &str| format!("0 Part\n{CA}\n{body}");
    let mut files: Vec<(String, String)> = (0..levels)
        .map(|level| {
            let next = format!("1 16 0 0 0 1 0 0 0 1 0 0 0 1 level{}.dat\n", level + 1);
            (format!("parts/level{level}.dat"), file(&next.repeat(2)))
        })
        .collect();
    files.push((format!("parts/level{levels}.dat"), file(leaf)));
    MemoryLibrary(files.into_iter().collect())
}

#[test]
fn a_part_whose_sub_files_multiply_past_what_a_part_may_draw_is_refused_before_it_is_expanded() {
    let quads = "4 16 0 0 0 20 0 0 20 0 20 0 0 20\n".repeat(16);
    let compiled = |levels: usize, leaf: &str| {
        compile_part(
            &doubling_part(levels, leaf),
            "level0.dat",
            &CompileOptions::default(),
        )
        .map(|part| part.flattened_files.len())
        .map_err(|error| error.to_string())
    };
    let refused = Err(format!(
        "parts/level0.dat draws more than {MAX_TRIANGLES} triangles or {MAX_LINES} lines once its sub-files are expanded"
    ));

    assert_eq!(compiled(4, &quads), Ok(5));
    assert_eq!(compiled(21, ""), refused);
    assert_eq!(compiled(16, &quads), refused);
    assert_eq!(compiled(60, &quads), refused);
}

#[test]
fn bfc_keeps_the_front_face_under_mirroring_and_flips_it_on_invertnext() {
    let header = format!("0 Part\n{CA}\n0 BFC CERTIFY CCW\n");
    let plain = format!("{header}1 16 0 0 0 1 0 0 0 1 0 0 0 1 face.dat\n");
    let mirrored = format!("{header}1 16 0 0 0 -1 0 0 0 1 0 0 0 1 face.dat\n");
    let inverted = format!("{header}0 BFC INVERTNEXT\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 face.dat\n");
    let both = format!("{header}0 BFC INVERTNEXT\n1 16 0 0 0 -1 0 0 0 1 0 0 0 1 face.dat\n");

    let reference = first_triangle_normal_y(&plain);
    assert!(reference.abs() > 0.99);
    assert_eq!(first_triangle_normal_y(&mirrored), reference);
    assert_eq!(first_triangle_normal_y(&inverted), -reference);
    assert_eq!(first_triangle_normal_y(&both), -reference);
}

fn faces_up_and_down_by_colour(part: &str) -> Vec<(u32, usize, usize)> {
    let library = memory(&[("parts/part.dat", part)]);
    let mesh = compile_part(&library, "part.dat", &CompileOptions::default())
        .expect("compiles")
        .mesh;
    mesh.groups
        .iter()
        .map(|group| {
            let up = |corners: &&[u32; 3]| mesh.normals[corners[0] as usize * 3 + 1] > 0.0;
            let faces = group.indices.as_chunks::<3>().0;
            let facing_up = faces.iter().filter(up).count();
            (group.color, facing_up, faces.len() - facing_up)
        })
        .collect()
}

#[test]
fn a_face_after_noclip_is_drawn_from_both_sides_and_one_after_clip_from_its_front_only() {
    let face = |color: u32, y: u32| format!("3 {color} 0 {y} 0 0 {y} 1 1 {y} 0\n");
    let part = [
        format!("0 Part\n{CA}\n0 BFC CERTIFY CCW\n"),
        face(1, 0),
        "0 BFC NOCLIP\n".to_string(),
        face(2, 1),
        "0 BFC CLIP\n".to_string(),
        face(4, 2),
    ]
    .concat();
    let [before, unclipped, after] = faces_up_and_down_by_colour(&part)[..] else {
        panic!("one group per colour");
    };
    assert_eq!(unclipped, (2, 1, 1));
    assert_eq!((before.0, before.1 + before.2), (1, 1));
    assert_eq!((after.0, after.1, after.2), (4, before.1, before.2));
}

#[test]
fn a_lower_level_keeps_a_standard_primitive_where_the_low_one_would_open_the_part() {
    let wall = format!(
        "0 Wall\n{CA}\n4 16 0 0 0 10 0 10 10 10 10 0 10 0\n4 16 10 0 10 20 0 0 20 10 0 10 10 10\n"
    );
    let low_wall = format!("0 Wall\n{CA}\n4 16 0 0 0 20 0 0 20 10 0 0 10 0\n");
    let free = format!("0 Part\n{CA}\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 wall.dat\n");
    let floored = format!("{free}3 16 0 0 0 10 0 10 10 0 -10\n3 16 10 0 10 20 0 0 10 0 -10\n");
    let library = memory(&[
        ("parts/free.dat", &free),
        ("parts/floored.dat", &floored),
        ("p/wall.dat", &wall),
        ("p/8/wall.dat", &low_wall),
    ]);
    let faces = |part: &str, lod: Lod| {
        let options = CompileOptions {
            lod,
            ..CompileOptions::default()
        };
        let compiled = compile_part(&library, part, &options).expect("compiles");
        compiled.mesh.triangle_count()
    };
    assert!(faces("free.dat", Lod::Low) < faces("free.dat", Lod::Standard));
    assert_eq!(
        faces("floored.dat", Lod::Low),
        faces("floored.dat", Lod::Standard)
    );
}

fn table_studs() -> Vec<String> {
    let table: serde_json::Value = serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../tools/asset-pipeline/primitive-connectors.json"),
        )
        .expect("the primitive table is readable"),
    )
    .expect("the primitive table is JSON");
    stud_primitives_from_table(&table).expect("the table names stud primitives")
}

#[test]
fn a_custom_part_carries_its_hollow_and_truncated_studs_as_studs_at_their_poses() {
    let mut library = fixture_library();
    library.0.insert(
        "parts/custom-round-plate.dat".to_string(),
        format!(
            "0 Custom Round Plate\n{CA}\n0 BFC CERTIFY CCW\n\
             4 16 -10 0 -10 10 0 -10 10 0 10 -10 0 10\n\
             1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud2a.dat\n\
             1 16 20 -8 0 0 -1 0 1 0 0 0 0 1 stud9.dat\n\
             1 16 0 0 20 -1 0 0 0 1 0 0 0 -1 stud10.dat\n\
             1 16 0 -24 -20 1 0 0 0 1 0 0 0 1 stud15.dat\n"
        ),
    );
    let options = CompileOptions {
        stud_primitives: table_studs(),
        ..CompileOptions::default()
    };
    let part = compile_part(&library, "custom-round-plate.dat", &options).expect("compiles");
    let mut studs: Vec<(String, [f64; 12])> = part
        .studs
        .iter()
        .map(|stud| (stud.primitive.clone(), stud.matrix.m))
        .collect();
    studs.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        studs,
        vec![
            (
                "stud10.dat".to_string(),
                [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, -1.0, -20.0]
            ),
            (
                "stud15.dat".to_string(),
                [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 24.0, 0.0, 0.0, 1.0, 20.0]
            ),
            (
                "stud2a.dat".to_string(),
                [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]
            ),
            (
                "stud9.dat".to_string(),
                [0.0, 1.0, 0.0, 20.0, -1.0, 0.0, 0.0, 8.0, 0.0, 0.0, 1.0, 0.0]
            ),
        ]
    );
    assert_eq!(
        part.mesh.bounds(),
        Some([[-10.0, 0.0, -10.0], [10.0, 0.0, 10.0]])
    );
}

const STUD_ENVELOPE: [[f32; 3]; 2] = [[-6.0, 0.0, -6.0], [6.0, 4.0, 6.0]];

#[test]
fn every_table_stud_draws_the_stud_envelope_in_the_inherited_colour() {
    let library = fixture_library();
    for lod in [Lod::Standard, Lod::Low] {
        let options = CompileOptions {
            lod,
            ..CompileOptions::default()
        };
        for name in table_studs() {
            let compiled =
                compile_part(&library, &name, &options).expect("a stud primitive compiles");
            let colours: Vec<u32> = compiled
                .mesh
                .groups
                .iter()
                .map(|group| group.color)
                .collect();
            assert_eq!(
                compiled.mesh.bounds(),
                Some(STUD_ENVELOPE),
                "{name} at {lod:?}"
            );
            assert_eq!(colours, vec![INHERIT_COLOR], "{name} at {lod:?}");
        }
    }
}

#[test]
fn brick_2x4_studs_are_split_out_onto_the_stud_lattice_above_the_body() {
    let library = fixture_library();
    let options = CompileOptions {
        stud_primitives: vec!["stud.dat".to_string()],
        ..CompileOptions::default()
    };
    let brick = compile_part(&library, "3001.dat", &options).expect("3001 compiles");

    let [min, max] = brick.mesh.bounds().expect("non-empty body");
    assert_eq!((min[1], max[1]), (-24.0, 0.0));

    let mut positions: Vec<(i64, i64, i64)> = brick
        .studs
        .iter()
        .map(|s| {
            (
                s.matrix.m[3] as i64,
                s.matrix.m[7] as i64,
                s.matrix.m[11] as i64,
            )
        })
        .collect();
    positions.sort();
    let mut expected: Vec<(i64, i64, i64)> = [-30, -10, 10, 30]
        .iter()
        .flat_map(|&x| [-10, 10].map(|z| (x, 0, z)))
        .collect();
    expected.sort();
    assert_eq!(positions, expected);
    assert!(brick.studs.iter().all(|s| s.primitive == "stud.dat"));
}

fn table_technic_options() -> CompileOptions {
    let table: serde_json::Value = serde_json::from_slice(
        &fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../tools/asset-pipeline/primitive-connectors.json"),
        )
        .expect("the primitive table is readable"),
    )
    .expect("the primitive table is JSON");
    CompileOptions {
        stud_primitives: vec!["stud.dat".to_string(), "stud2.dat".to_string()],
        technic: TechnicPrimitives::from_table(&table).expect("the table names Technic primitives"),
        ..CompileOptions::default()
    }
}

fn technic_of(library: &MemoryLibrary, part: &str) -> Option<TechnicPart> {
    compile_part(library, part, &table_technic_options())
        .expect("part compiles")
        .technic
}

const COUNTERBORE: i32 = 8 * SIXTEENTHS_PER_LDU;
const BORE: i32 = 6 * SIXTEENTHS_PER_LDU;

fn technic_brick_hole() -> Vec<i32> {
    let mut radii = vec![COUNTERBORE; 2];
    radii.extend([BORE; 16]);
    radii.extend([COUNTERBORE; 2]);
    radii
}

#[test]
fn a_technic_brick_hole_is_read_from_its_peg_hole_ends_and_bore_through_the_brick_width() {
    let library = fixture_library();
    let one_by_two = technic_of(&library, "3700.dat").expect("3700 has Technic data");
    let one_by_four = technic_of(&library, "3701.dat").expect("3701 has Technic data");

    let holes = |part: &TechnicPart| -> Vec<(Line, i32, Vec<i32>)> {
        let mut found: Vec<_> = part
            .holes
            .iter()
            .map(|hole| (hole.line, hole.profile.from, hole.profile.radii.clone()))
            .collect();
        found.sort_by_key(|(line, _, _)| line.at);
        found
    };
    let across = |x: i32| {
        (
            Line {
                axis: 2,
                at: [x, -10],
            },
            -10,
            technic_brick_hole(),
        )
    };
    assert_eq!(holes(&one_by_two), vec![across(0)]);
    assert_eq!(
        holes(&one_by_four),
        vec![across(-20), across(0), across(20)]
    );
    assert!(one_by_two.shaft.is_none());
    assert_eq!(technic_of(&library, "3001.dat"), None);
}

#[test]
fn a_bore_that_something_crosses_or_a_capped_hole_is_not_a_technic_hole() {
    let mut library = fixture_library();
    let brick = library.0["parts/3700.dat"].clone();
    let crossed = format!("{brick}4 16 -2 10 -2 2 10 -2 2 10 2 -2 10 2\n");
    let capped = format!("{brick}4 16 -20 0 12 20 0 12 20 24 12 -20 24 12\n");
    library.0.insert("parts/crossed.dat".into(), crossed);
    library.0.insert("parts/capped.dat".into(), capped);

    assert_eq!(technic_of(&library, "crossed.dat"), None);
    assert_eq!(technic_of(&library, "capped.dat"), None);
}

#[test]
fn an_axle_fits_the_bore_along_its_whole_length_while_friction_pin_halves_need_their_declared_seat()
{
    let library = fixture_library();
    let axle = technic_of(&library, "3705.dat")
        .and_then(|part| part.shaft)
        .expect("3705 is a shaft");
    let pin = technic_of(&library, "2780.dat")
        .and_then(|part| part.shaft)
        .expect("2780 is a shaft");

    assert_eq!(
        axle.line,
        Line {
            axis: 0,
            at: [0, 0]
        }
    );
    assert_eq!(axle.components.len(), 1);
    let body = &axle.components[0];
    assert_eq!(
        (body.pin, body.profile.from, body.profile.radii.len()),
        (None, -40, 80)
    );
    assert!(body.profile.radii.iter().all(|&r| r <= BORE));

    let mut halves: Vec<_> = pin
        .components
        .iter()
        .map(|c| (c.pin, c.profile.from, c.profile.radii.len()))
        .collect();
    halves.sort_by_key(|(_, from, _)| *from);
    assert_eq!(
        halves,
        vec![
            (
                Some(Pin {
                    origin: 0,
                    direction: -1
                }),
                -20,
                20
            ),
            (
                Some(Pin {
                    origin: 0,
                    direction: 1
                }),
                0,
                20
            ),
        ]
    );
    let inward = pin
        .components
        .iter()
        .find(|c| c.pin.is_some_and(|p| p.direction == 1))
        .expect("the +x half");
    assert_eq!(inward.profile.radii[..2], [COUNTERBORE, COUNTERBORE]);
    assert!(inward.profile.radii[2..].iter().any(|&r| r > BORE));
}

#[test]
fn circular_primitives_have_16_48_and_8_segments_on_the_unit_circle() {
    let library = fixture_library();
    for (primitive, segments) in [
        ("4-4cyli.dat", 16),
        ("48/4-4cyli.dat", 48),
        ("8/4-4cyli.dat", 8),
    ] {
        let compiled = compile_part(&library, primitive, &CompileOptions::default())
            .expect("the primitive compiles");
        let mut angles: Vec<i64> = Vec::new();
        for vertex in compiled.mesh.positions.as_chunks::<3>().0 {
            let [x, _, z] = vertex.map(f64::from);
            assert!(
                (planar_length(x, z) - 1.0).abs() < 1e-4,
                "{primitive} vertex off the unit circle"
            );
            angles
                .push((atan2(z, x).to_degrees().rem_euclid(360.0) * 100.0).round() as i64 % 36_000);
        }
        angles.sort_unstable();
        angles.dedup();
        assert_eq!(angles.len(), segments, "{primitive}");
    }
}

#[test]
fn a_resolved_part_is_refused_when_its_rolling_surfaces_need_a_missing_stud_ring() {
    let part = format!("0 Part\n{CA}\n0 BFC CERTIFY CCW\n3 16 0 0 0 1 0 0 0 0 1\n");
    let library = memory(&[("parts/part.dat", &part)]);
    let missing_ring = CompileOptions {
        rolling_mode: RollingMode::NoStudRing,
        ..CompileOptions::default()
    };

    let refused = compile_part(&library, "part.dat", &missing_ring);
    assert_eq!(refused.err(), Some(CompileError::NoStudRing));

    let skipped = compile_part(&library, "part.dat", &CompileOptions::default())
        .expect("compiles when rolling surfaces are not read");
    assert_eq!(skipped.rolling, None);

    let absent = compile_part(&library, "absent.dat", &missing_ring);
    assert_eq!(
        absent.err(),
        Some(CompileError::Flatten(FlattenError::Unresolved {
            reference: "absent.dat".into(),
            from: String::new(),
        }))
    );
}

fn part_with(line: &str) -> String {
    format!("0 Hostile Custom Part\n{CA}\n0 BFC CERTIFY CCW\n3 16 0 0 0 20 0 0 0 0 20\n{line}\n")
}

fn found(file: &str, malformation: Malformation) -> CompileError {
    CompileError::Malformed {
        findings: vec![MalformedGeometry {
            file: file.to_string(),
            malformation,
        }],
    }
}

#[test]
fn a_part_with_malformed_geometry_is_refused_with_its_findings() {
    let far = format!("0 Far Plate\n{CA}\n0 BFC CERTIFY CCW\n3 16 0 0 0 20 0 0 0 0 20\n");
    let library = memory(&[
        (
            "parts/well-formed.dat",
            &part_with("3 16 0 0 0 1 0 0 0 0 1"),
        ),
        (
            "parts/non-finite.dat",
            &part_with("3 16 0 0 0 1e400 0 0 0 0 1"),
        ),
        ("parts/unparsed.dat", &part_with("3 16 0 0 0 abc 0 0 0 0 1")),
        (
            "parts/sliver.dat",
            &part_with("3 16 0 0 0 40000000000000000 0 0 0 0 1"),
        ),
        (
            "parts/placed-far.dat",
            &part_with("1 16 3000000000000 0 0 1 0 0 0 1 0 0 0 1 s/far.dat"),
        ),
        ("parts/s/far.dat", &far),
        (
            "parts/placed-far-empty.dat",
            &part_with("1 16 3000000000000 0 0 1 0 0 0 1 0 0 0 1 s/empty.dat"),
        ),
        (
            "parts/s/empty.dat",
            &format!("0 Empty\n{CA}\n0 BFC CERTIFY CCW\n"),
        ),
    ]);
    let options = CompileOptions::default();

    assert!(compile_part(&library, "well-formed.dat", &options).is_ok());
    for (part, refusal) in [
        (
            "non-finite.dat",
            found("parts/non-finite.dat", Malformation::NonFinite),
        ),
        (
            "unparsed.dat",
            found("parts/unparsed.dat", Malformation::Unparsed),
        ),
        (
            "sliver.dat",
            found("parts/sliver.dat", Malformation::Unresolvable),
        ),
        (
            "placed-far.dat",
            found("parts/placed-far.dat", Malformation::Unresolvable),
        ),
        (
            "placed-far-empty.dat",
            found("parts/placed-far-empty.dat", Malformation::Unresolvable),
        ),
    ] {
        assert_eq!(
            compile_part(&library, part, &options).err(),
            Some(refusal),
            "{part}"
        );
    }
}

#[test]
fn an_inline_copy_or_its_official_part_with_malformed_geometry_is_refused() {
    let official = format!("0 Plate\n{CA}\n0 BFC CERTIFY CCW\n3 16 0 0 0 20 0 0 0 0 20\n");
    let model = |line: &str| {
        format!(
            "0 FILE main.ldr\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 copy.dat\n0 FILE copy.dat\n{}",
            part_with(line)
        )
    };
    let well_formed = model("3 16 0 0 0 1 0 0 0 0 1");
    let unparsed = model("3 16 0 0 0 abc 0 0 0 0 1");
    let sliver = model("3 16 0 0 0 40000000000000000 0 0 0 0 1");
    let library = memory(&[
        ("parts/plate.dat", &official),
        (
            "parts/hostile-plate.dat",
            &part_with("3 16 0 0 0 abc 0 0 0 0 1"),
        ),
    ]);

    assert!(compare_inline_part(
        &library,
        &mpd_sections(&well_formed),
        "copy.dat",
        "plate.dat"
    )
    .is_ok());
    assert_eq!(
        compare_inline_part(&library, &mpd_sections(&unparsed), "copy.dat", "plate.dat").err(),
        Some(found("copy.dat", Malformation::Unparsed))
    );
    assert_eq!(
        compare_inline_part(&library, &mpd_sections(&sliver), "copy.dat", "plate.dat").err(),
        Some(found("copy.dat", Malformation::Unresolvable))
    );
    assert_eq!(
        compare_inline_part(
            &library,
            &mpd_sections(&well_formed),
            "copy.dat",
            "hostile-plate.dat"
        )
        .err(),
        Some(found("parts/hostile-plate.dat", Malformation::Unparsed))
    );
}
