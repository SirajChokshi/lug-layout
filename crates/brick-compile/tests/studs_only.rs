use std::collections::HashMap;
use std::fs;
use std::path::Path;

use std::sync::Arc;

use brick_compile::bake::{LatticeShape, ModelBaker, RecordShelf};
use brick_compile::record::BakeRecord;
use brick_ldraw::colors::ColourTable;
use brick_ldraw::model::ModelInstance;
use brick_ldraw::Library;
use brick_math::affine::Affine;
use brick_solid::cover::CoverShard;

struct Files(HashMap<String, String>);

impl Library for Files {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

fn library() -> Files {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw");
    let mut files = HashMap::new();
    for path in [
        "p/stud.dat",
        "p/4-4cyli.dat",
        "p/4-4disc.dat",
        "p/4-4edge.dat",
    ] {
        files.insert(
            path.to_string(),
            fs::read_to_string(root.join(path)).expect("pinned LDraw primitive is restored"),
        );
    }
    let studs = |x: i32, y: i32, z: i32| {
        let mut text = String::from("0 Loose studs\n");
        for (dx, dz) in [(-10, -10), (10, -10), (-10, 10), (10, 10)] {
            text.push_str(&format!(
                "1 16 {} {} {} 1 0 0 0 1 0 0 0 1 stud.dat\n",
                x + dx,
                y,
                z + dz
            ));
        }
        text
    };
    files.insert("parts/centred.dat".into(), studs(0, 0, 0));
    files.insert("parts/offset.dat".into(), studs(100, -40, -60));
    files.insert(
        "parts/side.dat".into(),
        "0 Side stud\n1 16 100 -40 -60 0 -1 0 1 0 0 0 0 1 stud.dat\n".into(),
    );
    files.insert(
        "parts/mirrored.dat".into(),
        "0 Mirrored stud\n1 16 100 -40 -60 -1 0 0 0 1 0 0 0 1 stud.dat\n".into(),
    );
    files.insert(
        "parts/guide.dat".into(),
        "0 Guide\n2 24 -20 0 0 20 0 0\n".into(),
    );
    files.insert(
        "parts/tile.dat".into(),
        "0 Tile\n4 16 -20 0 -20 20 0 -20 20 0 20 -20 0 20\n".into(),
    );
    files.insert(
        "parts/tiled-studs.dat".into(),
        format!(
            "0 Tiled studs\n4 16 -20 0 -20 20 0 -20 20 0 20 -20 0 20\n{}",
            studs(0, 0, 0)
        ),
    );
    Files(files)
}

fn instance(part: &str, at: [f64; 3]) -> ModelInstance {
    let mut matrix = Affine::IDENTITY;
    matrix.m[3] = at[0];
    matrix.m[7] = at[1];
    matrix.m[11] = at[2];
    ModelInstance {
        part: part.into(),
        inline: None,
        color: 2,
        matrix,
        submodel: None,
    }
}

fn baker<'a>(library: &'a Files) -> ModelBaker<'a, Files> {
    ModelBaker::new(
        library,
        vec!["stud.dat".into()],
        Vec::new(),
        ColourTable::default(),
        4.0,
    )
    .expect("stud primitive compiles")
}

#[test]
fn studs_only_parts_take_their_bounds_and_cover_from_their_studs() {
    let library = library();
    let mut baker = baker(&library);
    let cases = [
        ("centred.dat", [[-16.0, 0.0, -16.0], [16.0, 4.0, 16.0]], 4),
        ("offset.dat", [[84.0, 40.0, 44.0], [116.0, 44.0, 76.0]], 4),
        ("side.dat", [[100.0, 34.0, 54.0], [104.0, 46.0, 66.0]], 1),
        ("mirrored.dat", [[94.0, 40.0, 54.0], [106.0, 44.0, 66.0]], 1),
    ];
    for (part, bounds, count) in cases {
        let drawn = [instance(part, [0.0; 3])];
        let shape = baker.lattice_shape(part).unwrap();
        assert_eq!(shape.bounds, bounds, "{part}");
        let compiled = baker.standard_part(part).unwrap();
        assert_eq!(
            compiled.extras()["bounds"],
            serde_json::json!({ "min": bounds[0].map(|v| v as f32), "max": bounds[1].map(|v| v as f32) }),
            "{part}"
        );
        assert_eq!(LatticeShape::of(compiled).bounds, bounds, "{part}");
        let seated = baker.seated(&drawn, &[&shape]).unwrap();
        let lattice = seated.seating.lattice.as_ref().unwrap();
        assert_eq!([lattice.aabb_min, lattice.aabb_max], bounds, "{part}");
        let cover = baker
            .cover(
                &seated.instances,
                &[&shape],
                Some(lattice),
                CoverShard::WHOLE,
            )
            .unwrap();
        assert_eq!(cover.visible, vec![true; count], "{part}");
        let cells = cover.cells.expect("the model has a lattice");
        assert!(cells.bottom_y.is_finite(), "{part}");
        assert!(
            cells
                .column_bottom
                .iter()
                .zip(&cells.column_top)
                .any(|(&bottom, &top)| bottom >= 0 && top > bottom),
            "{part}: {:?}",
            cells.column_top
        );
        if part != "side.dat" {
            assert_eq!(cells.bottom_y, bounds[0][1], "{part}");
            assert_eq!(cells.footprint.len(), count, "{part}");
            assert_eq!(cells.width * cells.depth, count, "{part}");
        }
    }

    let compiled = baker.standard_part("offset.dat").unwrap();
    let shelf: RecordShelf = HashMap::from([(
        "offset.dat".to_string(),
        Arc::new(BakeRecord::of(
            compiled,
            [[84.0, 40.0, 44.0], [116.0, 44.0, 76.0]],
        )),
    )]);
    let mut recorded = self::baker(&library).with_records(&shelf);
    assert_eq!(
        recorded.lattice_shape("offset.dat").unwrap().bounds,
        [[84.0, 40.0, 44.0], [116.0, 44.0, 76.0]]
    );
    assert_eq!(
        recorded
            .underside(&[instance("offset.dat", [0.0; 3])])
            .unwrap(),
        40.0
    );

    for (part, bounds) in [
        ("tile.dat", [[-20.0, 0.0, -20.0], [20.0, 0.0, 20.0]]),
        ("tiled-studs.dat", [[-20.0, 0.0, -20.0], [20.0, 0.0, 20.0]]),
        ("guide.dat", [[0.0; 3]; 2]),
    ] {
        assert_eq!(baker.lattice_shape(part).unwrap().bounds, bounds, "{part}");
    }
    assert_eq!(
        baker.underside(&[instance("guide.dat", [0.0; 3])]).unwrap(),
        f64::INFINITY
    );
}
