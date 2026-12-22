use brick_ldraw::ldcad_path::{FlexibleDonor, FlexibleDonors};
use brick_ldraw::model::{bake_model_with, BakeOptions, BakedModel, ModelInstance};
use brick_math::affine::Affine;

const MY_HOSE_YARD: &str = include_str!("../../../packages/import/test-data/my-hose-yard.mpd");

fn donor(donor: &str, part: &str, placement: [f64; 12]) -> FlexibleDonor {
    FlexibleDonor {
        donor: donor.into(),
        part: part.into(),
        placement: Affine { m: placement },
        donor_from: 0.0,
        donor_to: 1.0,
    }
}

const SAME: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn donors() -> FlexibleDonors {
    FlexibleDonors {
        donors: vec![
            donor("ldcrigid3mmhosecap.dat", "u9053.dat", SAME),
            donor("ldcrigid3mmhoseseg.dat", "77.dat", SAME),
            donor("ldctechflexsyscableseg.dat", "343.dat", SAME),
            donor(
                "ldcrubberbandsqseg.dat",
                "box4o8a.dat",
                [2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0],
            ),
        ],
        fallback_primitives: vec!["4-4cyli.dat".into(), "box4o8a.dat".into()],
        private_donor_prefixes: vec!["ldc".into()],
    }
}

fn bake(text: &str, donors: &FlexibleDonors) -> BakedModel {
    bake_model_with(
        text,
        BakeOptions {
            flexible_donors: Some(donors),
            ..BakeOptions::default()
        },
    )
    .expect("the model reads")
}

fn held_by<'a>(model: &'a BakedModel, submodel: &str) -> Vec<&'a ModelInstance> {
    model
        .instances
        .iter()
        .filter(|instance| {
            instance
                .submodel
                .is_some_and(|at| model.submodels[at].name == submodel)
        })
        .collect()
}

fn ends(instance: &ModelInstance) -> ([f64; 3], [f64; 3]) {
    let m = instance.matrix;
    (
        m.apply([0.0, 0.0, 0.0]),
        m.apply(Affine::LDRAW_TO_Y_UP.apply([0.0, 1.0, 0.0])),
    )
}

fn gap(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn chained(instances: &[&ModelInstance]) -> bool {
    instances.windows(2).all(|pair| {
        let (a0, a1) = ends(pair[0]);
        let (b0, b1) = ends(pair[1]);
        [gap(a0, b0), gap(a0, b1), gap(a1, b0), gap(a1, b1)]
            .into_iter()
            .fold(f64::INFINITY, f64::min)
            < 1e-6
    })
}

#[test]
fn ldcad_paths_without_placed_sections_are_rebuilt_end_to_end_from_their_family_sections() {
    let model = bake(MY_HOSE_YARD, &donors());

    let hose = held_by(&model, "my-curved-hose.ldr");
    let parts: Vec<&str> = hose.iter().map(|i| i.part.as_str()).collect();
    assert_eq!(parts.first(), Some(&"u9053.dat"));
    assert_eq!(parts.last(), Some(&"u9053.dat"));
    assert!(parts[1..parts.len() - 1].iter().all(|p| *p == "77.dat"));
    assert!(hose.iter().all(|i| i.color == 0));
    assert!(chained(&hose));

    let start = ends(hose[0]);
    let finish = ends(hose[hose.len() - 1]);
    let hose_start = [-100.0, 60.0, 60.0];
    assert!(gap(start.0, hose_start).min(gap(start.1, hose_start)) < 1e-6);
    assert!(gap(finish.0, [100.0, 60.0, 60.0]) < 1e-6 || gap(finish.1, [100.0, 60.0, 60.0]) < 1e-6);

    let cable = held_by(&model, "my-cable.ldr");
    assert!(cable.len() > 1);
    assert!(cable.iter().all(|i| i.part == "343.dat" && i.color == 0));
    assert!(chained(&cable));
    assert!(model.loose_geometry.is_empty());

    let band = held_by(&model, "my-band.ldr");
    assert!(band.len() > 2);
    assert!(band.iter().all(|i| i.part == "box4o8a.dat"));
    assert!(chained(&band));
    let (first, last) = (ends(band[0]), ends(band[band.len() - 1]));
    assert!(
        [
            gap(first.0, last.0),
            gap(first.0, last.1),
            gap(first.1, last.0),
            gap(first.1, last.1)
        ]
        .into_iter()
        .fold(f64::INFINITY, f64::min)
            < 1e-6
    );
}

#[test]
fn an_ldcad_path_whose_sections_are_already_placed_keeps_them() {
    let placed = MY_HOSE_YARD
        .replace("donPlace=deform", "donPlace=refsStat")
        .replace(
            "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n4 16 0 -2 -2 0 -2 2 200 -2 2 200 -2 -2\n4 16 0 2 -2 0 2 2 200 2 2 200 2 -2\n",
            "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n1 16 0 0 0 0 200 0 1 0 0 0 0 1 343.dat\n",
        );
    let model = bake(&placed, &donors());
    let cable = held_by(&model, "my-cable.ldr");
    assert_eq!(cable.len(), 1);
}
