use brick_geom::outline::{outline, without_degenerate_points, PlanPoint};
use brick_ldraw::exact_tree::{PlacementTree, TreeLibrary};
use brick_ldraw::library::Library;
use brick_math::exact::Exact;
use brick_math::identify::identifies;
use brick_math::trig::{cos, sin};
use brick_math::zeta16::{js_round, step_radians};
use serde_json::{json, Value};

const UNITS_PER_LDU: f64 = 1_000_000.0;

fn units(ldu: &Exact) -> i64 {
    js_round(ldu.to_f64() * UNITS_PER_LDU) as i64
}

fn plan_outline(tree: &PlacementTree) -> Option<Vec<Vec<PlanPoint>>> {
    let faces: Vec<Vec<PlanPoint>> = tree
        .polygons
        .iter()
        .map(|polygon| {
            let plan = |[x, _, z]: &[Exact; 3]| [units(x), units(&z.neg())];
            polygon.vertices.iter().map(plan).collect()
        })
        .collect();
    outline(&faces)
}

fn whole(ldu: f64) -> Option<f64> {
    let nearest = js_round(ldu);
    identifies(ldu - nearest).then_some(nearest)
}

fn in_piece_frame(rings: Vec<Vec<PlanPoint>>, frame: &Value) -> Option<Vec<Vec<PlanPoint>>> {
    let measured = |name: &str| frame[name].as_f64();
    let (x, z) = (measured("xLdu")?, measured("zLdu")?);
    let half_steps = measured("headingHalfSteps")?;
    let (x, z) = match (half_steps == 0.0, whole(x), whole(z)) {
        (true, Some(x), Some(z)) => (x, z),
        _ => (x, z),
    };
    let turn = half_steps * step_radians() / 2.0;
    let (cosine, sine) = (cos(turn), sin(turn));
    let placed = |[px, pz]: PlanPoint| {
        let (px, pz) = (px as f64, pz as f64);
        [
            js_round(x * UNITS_PER_LDU + cosine * px - sine * pz) as i64,
            js_round(z * UNITS_PER_LDU + sine * px + cosine * pz) as i64,
        ]
    };
    let framed: Vec<Vec<PlanPoint>> = rings
        .into_iter()
        .filter_map(|ring| without_degenerate_points(ring.into_iter().map(placed).collect()))
        .collect();
    (!framed.is_empty()).then_some(framed)
}

fn ridden(row: &Value) -> bool {
    row["gate"].as_array().is_some_and(|ends| {
        ends.iter()
            .filter_map(|end| end["riders"].as_array())
            .any(|riders| !riders.is_empty())
    })
}

pub fn outline_pieces<L: Library>(trees: &mut TreeLibrary<'_, L>, rows: &mut [Value]) {
    for row in rows {
        if !row["piece"].is_object() || !ridden(row) {
            continue;
        }
        let rings = row["part"]
            .as_str()
            .and_then(|part| trees.placement_tree(part, false).ok())
            .and_then(|tree| plan_outline(&tree))
            .and_then(|rings| in_piece_frame(rings, &row["piece"]["partFrame"]));
        if let Some(rings) = rings {
            row["piece"]["outline"] = json!(rings);
        }
    }
}
