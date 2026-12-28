use std::path::Path;

use brick_compile_cli::layout_inputs::part_faces;
use brick_connect::{Gender, MatingFace, SnapShape};
use brick_layout::slanted::{model_connector, open_connectors, slanted_seat, SlantedConnector};

const BAR: &str = "63965.dat";
const CLIP: &str = "60897.dat";
const UPRIGHT: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
const TILTED: [f64; 12] = [0.8, 0.6, 0.0, 0.0, -0.6, 0.8, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

#[test]
fn a_tilted_clip_holding_a_bar_anywhere_along_it_offers_no_seat_for_another_bar() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let faces = part_faces(&root, [BAR, CLIP]).expect("the bar and the clip are read");
    let jaws = |face: &&MatingFace| face.gender == Gender::Female && face.origin[2] == 20.0;
    let bar: Vec<&MatingFace> = faces[BAR].iter().collect();
    let clip: Vec<&MatingFace> = faces[CLIP].iter().filter(jaws).collect();
    let shapes: Vec<SnapShape> = bar
        .iter()
        .chain(&clip)
        .map(|face| SnapShape::of_face(face).expect("a snap shape"))
        .collect();
    let connectors = |matrix: &[f64; 12], down: f64, clipped: bool| -> Vec<SlantedConnector> {
        let (part, back, first) = if clipped {
            (&clip, 20.0, bar.len())
        } else {
            (&bar, 0.0, 0)
        };
        part.iter()
            .zip(first..)
            .map(|(face, shape)| {
                let [x, y, z] = face.origin;
                let gender = u8::from(face.gender == Gender::Female);
                let at = [x, y + down, z - back];
                model_connector(matrix, at, face.axis, shape as u32, gender, clipped.into())
            })
            .collect()
    };
    let hand = connectors(&UPRIGHT, 0.0, false);
    for down in [30.0, 50.0, 70.0, 90.0] {
        let jaws = connectors(&TILTED, down, true);
        let [x, y, z] = jaws[0].origin;
        let ray = [x, y, z + 200.0, 0.0, 0.0, -1.0];
        let seats = |model: Vec<SlantedConnector>| {
            let open = open_connectors(model, &shapes);
            slanted_seat(&hand, 0, &open, &ray, 5.0, &shapes).is_some()
        };
        let filled = [connectors(&TILTED, 0.0, false), jaws.clone()].concat();
        assert_eq!(
            (seats(jaws), seats(filled)),
            (true, false),
            "the clip {down} LDU down the bar"
        );
    }
}
