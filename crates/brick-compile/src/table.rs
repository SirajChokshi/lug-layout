use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

use crate::lattice::{downward, LatticeReceptor};
use brick_geom::homogeneous::{clip_against, Homogeneous};
use brick_ldraw::flatten::{Flattened, StudReference};
use brick_math::exact::{Exact, ExactVec3};
use brick_math::identify::{decimal_sixteenths, sixteenths};
use brick_math::units;

const PLATE_LDU: u32 = units::PLATE_LDU as u32;

#[derive(Clone, Debug, PartialEq)]
pub enum TableFooting {
    NoUprightStuds,
    StandsOnReceptors,
    OnPlateLattice,
    PartlyFlat { phase: Exact },
    TableOnly { phase: Exact },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InexactFooting {
    StudOrigin,
    Triangle,
    NoTriangles,
    BeyondExactRange,
}

impl fmt::Display for InexactFooting {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            InexactFooting::StudOrigin => write!(f, "an upright stud has no exact origin"),
            InexactFooting::Triangle => write!(f, "a face has no exact corners"),
            InexactFooting::NoTriangles => write!(f, "the part draws no faces"),
            InexactFooting::BeyondExactRange => {
                write!(f, "the underside is beyond the exact identification range")
            }
        }
    }
}

type Plan = [Exact; 2];

fn upright(stud: &StudReference) -> bool {
    let m = &stud.matrix.m;
    m[1] == 0.0 && m[9] == 0.0 && m[5] > 0.0
}

fn whole(value: &Exact) -> bool {
    value.rem_euclid(1).is_zero()
}

fn lowest_upright_stud_layer(flattened: &Flattened) -> Result<Option<Exact>, InexactFooting> {
    let mut lowest: Option<Exact> = None;
    for (index, stud) in flattened.studs.iter().enumerate() {
        if !upright(stud) {
            continue;
        }
        let [x, y, z] = flattened
            .exact_stud_origins
            .get(index)
            .cloned()
            .flatten()
            .ok_or(InexactFooting::StudOrigin)?;
        if !whole(&x) || !whole(&z) {
            continue;
        }
        let height = y.neg();
        lowest = Some(match lowest {
            Some(layer) if layer.compare(&height) != Ordering::Greater => layer,
            _ => height,
        });
    }
    Ok(lowest)
}

fn exact_corners(flattened: &Flattened) -> Result<Vec<[ExactVec3; 3]>, InexactFooting> {
    if flattened.triangles.is_empty() {
        return Err(InexactFooting::NoTriangles);
    }
    if flattened.exact.len() != flattened.triangles.len() {
        return Err(InexactFooting::Triangle);
    }
    flattened
        .exact
        .iter()
        .map(|triangle| {
            triangle
                .as_ref()
                .map(|triangle| triangle.points())
                .ok_or(InexactFooting::Triangle)
        })
        .collect()
}

fn greatest<'a>(values: impl Iterator<Item = &'a Exact>) -> Option<&'a Exact> {
    values.max_by(|a, b| a.compare(b))
}

fn least<'a>(values: impl Iterator<Item = &'a Exact>) -> Option<&'a Exact> {
    values.min_by(|a, b| a.compare(b))
}

fn identified_sixteenths(value: &Exact) -> Result<Option<i64>, InexactFooting> {
    let (units, places) = value
        .small_decimal()
        .ok_or(InexactFooting::BeyondExactRange)?;
    decimal_sixteenths(units, places).map_err(|_| InexactFooting::BeyondExactRange)
}

fn stands_on_receptors(receptors: &[LatticeReceptor], underside: Option<i64>) -> bool {
    underside.is_some()
        && receptors.iter().any(|receptor| {
            downward(receptor.pose.axis) && sixteenths(receptor.pose.origin[1]) == underside
        })
}

fn cross(a: &Plan, b: &Plan, c: &Plan) -> Exact {
    b[0].sub(&a[0])
        .mul(&c[1].sub(&a[1]))
        .sub(&b[1].sub(&a[1]).mul(&c[0].sub(&a[0])))
}

fn beside(a: &Plan, b: &Plan, point: &Homogeneous) -> Exact {
    let along_x = b[0].sub(&a[0]);
    let along_z = b[1].sub(&a[1]);
    along_x
        .mul(&point.point[2].sub(&a[1].mul(&point.weight)))
        .sub(&along_z.mul(&point.point[0].sub(&a[0].mul(&point.weight))))
}

fn has_area(polygon: &[Homogeneous]) -> bool {
    let Some(first) = polygon.first() else {
        return false;
    };
    let from_first = |point: &Homogeneous| -> Plan {
        [
            point.point[0]
                .mul(&first.weight)
                .sub(&first.point[0].mul(&point.weight)),
            point.point[2]
                .mul(&first.weight)
                .sub(&first.point[2].mul(&point.weight)),
        ]
    };
    let origin = [Exact::zero(), Exact::zero()];
    polygon
        .windows(2)
        .skip(1)
        .any(|pair| !cross(&origin, &from_first(&pair[0]), &from_first(&pair[1])).is_zero())
}

fn without(piece: Vec<Homogeneous>, triangle: &[Plan; 3]) -> Vec<Vec<Homogeneous>> {
    let mut outside = Vec::new();
    let mut inside = piece;
    for k in 0..3 {
        let (a, b) = (&triangle[k], &triangle[(k + 1) % 3]);
        let beyond = clip_against(inside.clone(), |point| beside(a, b, point).neg());
        if has_area(&beyond) {
            outside.push(beyond);
        }
        inside = clip_against(inside, |point| beside(a, b, point));
        if !has_area(&inside) {
            break;
        }
    }
    outside
}

fn counterclockwise(triangle: [Plan; 3]) -> Option<[Plan; 3]> {
    let [a, b, c] = triangle;
    match cross(&a, &b, &c).sign() {
        Ordering::Greater => Some([a, b, c]),
        Ordering::Less => Some([a, c, b]),
        Ordering::Equal => None,
    }
}

struct PlanBox {
    min: Plan,
    max: Plan,
}

impl PlanBox {
    fn of(triangle: &[Plan; 3]) -> PlanBox {
        let along = |axis: usize| {
            let values = || triangle.iter().map(|point| &point[axis]);
            (
                least(values()).cloned().unwrap_or_else(Exact::zero),
                greatest(values()).cloned().unwrap_or_else(Exact::zero),
            )
        };
        let ((min_x, max_x), (min_z, max_z)) = (along(0), along(1));
        PlanBox {
            min: [min_x, min_z],
            max: [max_x, max_z],
        }
    }

    fn overlaps(&self, other: &PlanBox) -> bool {
        (0..2).all(|axis| {
            self.min[axis].compare(&other.max[axis]) == Ordering::Less
                && other.min[axis].compare(&self.max[axis]) == Ordering::Less
        })
    }
}

fn plan_of(triangle: &[ExactVec3; 3]) -> [Plan; 3] {
    triangle.clone().map(|[x, _, z]| [x, z])
}

fn contains(face: &[Plan; 3], point: &Plan) -> bool {
    (0..3).all(|k| cross(&face[k], &face[(k + 1) % 3], point).sign() != Ordering::Less)
}

fn covered_by(triangle: [Plan; 3], faces: &[([Plan; 3], PlanBox)]) -> bool {
    let reach = PlanBox::of(&triangle);
    let mut uncovered = vec![triangle
        .iter()
        .map(|[x, z]| Homogeneous::of([x.clone(), Exact::zero(), z.clone()]))
        .collect::<Vec<_>>()];
    for (face, bounds) in faces {
        if !bounds.overlaps(&reach) {
            continue;
        }
        uncovered = uncovered
            .into_iter()
            .flat_map(|piece| without(piece, face))
            .collect();
        if uncovered.is_empty() {
            return true;
        }
    }
    uncovered.is_empty()
}

fn underside_covers_plan(corners: &[[ExactVec3; 3]], underside: &Exact) -> bool {
    let on_underside = |triangle: &&[ExactVec3; 3]| triangle.iter().all(|p| p[1] == *underside);
    let faces: Vec<([Plan; 3], PlanBox)> = corners
        .iter()
        .filter(on_underside)
        .filter_map(|triangle| counterclockwise(plan_of(triangle)))
        .map(|face| {
            let bounds = PlanBox::of(&face);
            (face, bounds)
        })
        .collect();
    let every_corner_on_a_face = corners.iter().flatten().all(|[x, _, z]| {
        let point = [x.clone(), z.clone()];
        faces.iter().any(|(face, _)| contains(face, &point))
    });
    every_corner_on_a_face
        && corners
            .iter()
            .filter(|triangle| !on_underside(triangle))
            .filter_map(|triangle| counterclockwise(plan_of(triangle)))
            .all(|triangle| covered_by(triangle, &faces))
}

pub fn table_footing(
    flattened: &Flattened,
    receptors: &[LatticeReceptor],
) -> Result<TableFooting, InexactFooting> {
    let Some(stud_layer) = lowest_upright_stud_layer(flattened)? else {
        return Ok(TableFooting::NoUprightStuds);
    };
    let corners = exact_corners(flattened)?;
    let underside_ldraw = greatest(corners.iter().flatten().map(|point| &point[1]))
        .ok_or(InexactFooting::NoTriangles)?
        .clone();
    let underside = underside_ldraw.neg();
    if stands_on_receptors(receptors, identified_sixteenths(&underside)?) {
        return Ok(TableFooting::StandsOnReceptors);
    }
    let phase = stud_layer.sub(&underside).rem_euclid(PLATE_LDU);
    if phase.is_zero() {
        return Ok(TableFooting::OnPlateLattice);
    }
    Ok(if underside_covers_plan(&corners, &underside_ldraw) {
        TableFooting::TableOnly { phase }
    } else {
        TableFooting::PartlyFlat { phase }
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct TableDepth {
    pub depth: Exact,
    pub parts: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TableDepthError {
    NoTableOnlyPart,
    Disagree(Vec<(String, Exact)>),
}

impl fmt::Display for TableDepthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TableDepthError::NoTableOnlyPart => write!(
                f,
                "no part stands only on the table: none has upright studs off the plate lattice above an underside that carries no receptor and covers the plan of every face it draws"
            ),
            TableDepthError::Disagree(parts) => {
                let mut by_phase: BTreeMap<String, Vec<&str>> = BTreeMap::new();
                for (part, phase) in parts {
                    by_phase
                        .entry(phase.canonical())
                        .or_default()
                        .push(part.as_str());
                }
                let groups: Vec<String> = by_phase
                    .iter()
                    .map(|(phase, parts)| format!("h = {phase} LDU: {}", parts.join(", ")))
                    .collect();
                write!(
                    f,
                    "the parts that stand only on the table disagree on h, their stud layer above their underside modulo one plate; {}",
                    groups.join("; ")
                )
            }
        }
    }
}

pub fn table_depth<'a>(
    footings: impl IntoIterator<Item = (&'a str, &'a TableFooting)>,
) -> Result<TableDepth, TableDepthError> {
    let counted: Vec<(String, Exact)> = footings
        .into_iter()
        .filter_map(|(part, footing)| match footing {
            TableFooting::TableOnly { phase } => Some((part.to_string(), phase.clone())),
            _ => None,
        })
        .collect();
    let Some((_, depth)) = counted.first() else {
        return Err(TableDepthError::NoTableOnlyPart);
    };
    if counted.iter().any(|(_, phase)| phase != depth) {
        return Err(TableDepthError::Disagree(counted));
    }
    Ok(TableDepth {
        depth: depth.clone(),
        parts: counted.iter().map(|(part, _)| part.clone()).collect(),
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    use crate::lattice::AxisPose;
    use brick_connect::{FaceSection, SnapShape, CAP_FAR, ROUND};
    use brick_ldraw::flatten::Flattener;
    use brick_ldraw::library::Library;
    use brick_ldraw::Lod;

    struct Files(HashMap<String, String>);

    impl Library for Files {
        fn source(&self, path: &str) -> Option<&str> {
            self.0.get(path).map(String::as_str)
        }
    }

    const STUDS_ON_TOP: &str = "1 16 -10 0 -10 1 0 0 0 1 0 0 0 1 stud.dat
1 16 10 0 -10 1 0 0 0 1 0 0 0 1 stud.dat
1 16 -10 0 10 1 0 0 0 1 0 0 0 1 stud.dat
1 16 10 0 10 1 0 0 0 1 0 0 0 1 stud.dat
";

    const SQUARE_TOP: &str = "4 16 -20 0 -20 20 0 -20 20 0 20 -20 0 20\n";

    fn chamfered(y: &str) -> String {
        format!(
            "4 16 -20 {y} -20 20 {y} -20 20 {y} 16 -20 {y} 16
4 16 -20 {y} 16 16 {y} 16 16 {y} 20 -20 {y} 20
3 16 16 {y} 16 20 {y} 16 16 {y} 20
"
        )
    }

    fn sheet_with_top(top: &str, thickness: &str, underside: &str, studs: &str) -> String {
        format!(
            "0 Custom 2 x 2 sheet
{top}4 16 -20 0 -20 -20 {thickness} -20 20 {thickness} -20 20 0 -20
{underside}{studs}"
        )
    }

    fn sheet(thickness: &str, underside: &str, studs: &str) -> String {
        sheet_with_top(SQUARE_TOP, thickness, underside, studs)
    }

    fn footing(text: &str, receptors: &[LatticeReceptor]) -> TableFooting {
        let library = Files(HashMap::from([(
            "parts/sheet.dat".to_string(),
            text.to_string(),
        )]));
        let studs = ["stud.dat".to_string()];
        let flattened = Flattener::new(&library, Lod::Standard, &studs)
            .exact_geometry_and_stud_origins()
            .flatten("parts/sheet.dat")
            .expect("the sheet flattens");
        table_footing(&flattened, receptors).expect("the sheet is exact")
    }

    fn phase(value: i64) -> Exact {
        Exact::integer(value)
    }

    #[test]
    fn a_part_stands_only_on_the_table_where_its_underside_faces_cover_its_whole_plan_exactly() {
        let one_face = "4 16 -20 4 -20 -20 4 20 20 4 20 20 4 -20\n";
        let two_faces = "4 16 -20 4 -20 -20 4 20 0 4 20 0 4 -20
4 16 0 4 -20 0 4 20 20 4 20 20 4 -20
";
        let overlapping = "4 16 -20 4 -20 -20 4 20 5 4 20 5 4 -20
4 16 -5 4 -20 -5 4 20 20 4 20 20 4 -20
";
        let gap = "4 16 -20 4 -20 -20 4 20 -1 4 20 -1 4 -20
4 16 1 4 -20 1 4 20 20 4 20 20 4 -20
";
        let full_area_with_a_gap = "4 16 -20 4 -20 -20 4 20 0 4 20 0 4 -20
4 16 -2 4 -20 -2 4 0 20 4 0 20 4 -20
4 16 0 4 2 0 4 20 20 4 20 20 4 2
";
        let thousandth_short = "4 16 -20 4 -20 -20 4 20 19.999 4 20 19.999 4 -20\n";
        let table_only = TableFooting::TableOnly { phase: phase(4) };
        let partly = TableFooting::PartlyFlat { phase: phase(4) };
        for (name, underside, expected) in [
            ("one face", one_face, &table_only),
            ("two faces meeting edge to edge", two_faces, &table_only),
            ("two overlapping faces", overlapping, &table_only),
            ("two faces with a strip between", gap, &partly),
            (
                "faces whose areas sum to the plan but leave a gap",
                full_area_with_a_gap,
                &partly,
            ),
            (
                "a face a thousandth of an LDU short",
                thousandth_short,
                &partly,
            ),
        ] {
            assert_eq!(
                &footing(&sheet("4", underside, STUDS_ON_TOP), &[]),
                expected,
                "{name}"
            );
        }
        assert_eq!(
            footing(
                &sheet_with_top(&chamfered("0"), "4", &chamfered("4"), STUDS_ON_TOP),
                &[]
            ),
            table_only,
            "a cut corner on top and underside alike leaves the whole plan covered"
        );
        assert_eq!(
            footing(
                &sheet_with_top(SQUARE_TOP, "4", &chamfered("4"), STUDS_ON_TOP),
                &[]
            ),
            partly,
            "a cut corner under a square top leaves that corner of the plan uncovered"
        );
    }

    #[test]
    fn studs_a_whole_number_of_plates_up_receptors_at_the_underside_and_studs_not_upright_keep_a_part_off_the_table_count(
    ) {
        let plate_underside = "4 16 -20 8 -20 -20 8 20 20 8 20 20 8 -20\n";
        let half_plate_underside = "4 16 -20 4 -20 -20 4 20 20 4 20 20 4 -20\n";
        let receptor_below = [LatticeReceptor {
            pose: AxisPose {
                origin: [10.0, -4.0, 10.0],
                axis: [0.0, -1.0, 0.0],
            },
            shape: SnapShape::new(
                CAP_FAR,
                false,
                None,
                &[FaceSection {
                    code: ROUND,
                    size: 6.0,
                    length: 4.0,
                }],
            )
            .expect("a round receptor reads"),
        }];
        let sideways = "1 16 20 -2 0 0 1 0 -1 0 0 0 0 1 stud.dat\n";
        assert_eq!(
            footing(&sheet("8", plate_underside, STUDS_ON_TOP), &[]),
            TableFooting::OnPlateLattice
        );
        assert_eq!(
            footing(
                &sheet("4", half_plate_underside, STUDS_ON_TOP),
                &receptor_below
            ),
            TableFooting::StandsOnReceptors
        );
        assert_eq!(
            footing(&sheet("4", half_plate_underside, sideways), &[]),
            TableFooting::NoUprightStuds
        );
    }

    #[test]
    fn the_table_depth_is_the_one_h_every_table_only_part_shares_and_any_disagreement_names_them() {
        let four = TableFooting::TableOnly { phase: phase(4) };
        let six = TableFooting::TableOnly { phase: phase(6) };
        let partly = TableFooting::PartlyFlat { phase: phase(2) };
        let lattice = TableFooting::OnPlateLattice;
        assert_eq!(
            table_depth([("a", &four), ("b", &partly), ("c", &lattice), ("d", &four)]),
            Ok(TableDepth {
                depth: phase(4),
                parts: vec!["a".to_string(), "d".to_string()],
            })
        );
        let refused =
            table_depth([("a", &four), ("b", &six), ("c", &four)]).expect_err("the parts disagree");
        assert_eq!(
            refused.to_string(),
            "the parts that stand only on the table disagree on h, their stud layer above their underside modulo one plate; h = 4 LDU: a, c; h = 6 LDU: b"
        );
        assert_eq!(
            table_depth([("b", &partly), ("c", &lattice)]),
            Err(TableDepthError::NoTableOnlyPart)
        );
    }
}
