use brick_layout::carry::{tables_holding, PlanRect, TableSubject};

const UNIT: i32 = 10;

type Rect = [i32; 4];

fn ldu(rect: Rect) -> PlanRect {
    rect.map(|edge| f64::from(edge * UNIT))
}

fn standing(footing: &[Rect]) -> TableSubject {
    TableSubject {
        anchor: [0.0, 0.0],
        footing: footing.iter().map(|&rect| ldu(rect)).collect(),
        fallback: None,
        covered_tables: Vec::new(),
    }
}

#[test]
fn a_building_along_the_outer_edge_goes_with_a_table_as_one_in_the_middle_does() {
    let tables = [[0, 0, 128, 128], [128, 0, 256, 128]].map(ldu);
    let held = |footing: &[Rect]| tables_holding(&tables, 40.0, &[standing(footing)], true);
    let edge = [0, 4];
    let middle = [60, 64];
    for [from, to] in [edge, middle] {
        assert_eq!(held(&[[118, from, 130, to]]), [1, 0]);
        assert_eq!(held(&[[126, from, 138, to]]), [1, 1]);
        let wing = [[116, from, 124, to + 12], [116, from, 140, to]];
        assert_eq!(held(&wing), [2, 0, 1]);
    }
}
