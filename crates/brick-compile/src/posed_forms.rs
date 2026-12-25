use std::cmp::Ordering;

use brick_ldraw::exact_tree::PlacementTree;
use brick_math::exact::ExactRational;
use serde_json::{json, Value};

use crate::track_piece::BuiltPiece;

pub type Covered = [ExactRational; 2];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Form {
    pub others: Vec<usize>,
    pub sets: usize,
}

fn covers_better(own: &Covered, other: &Covered) -> bool {
    let sides = [own[0].compare(&other[0]), own[1].compare(&other[1])];
    !sides.contains(&Ordering::Less) && sides.contains(&Ordering::Greater)
}

fn covered_best(covered: &[Vec<Covered>], group: &[usize], form: usize) -> Vec<usize> {
    (0..covered[form].len())
        .filter(|&route| {
            group.iter().all(|&other| {
                other == form
                    || covered[other]
                        .get(route)
                        .is_some_and(|theirs| covers_better(&covered[form][route], theirs))
            })
        })
        .collect()
}

fn set_route(covered: &[Vec<Covered>], group: &[usize], form: usize) -> Option<usize> {
    let own = covered_best(covered, group, form);
    if !own.is_empty() {
        return (own.len() == 1).then(|| own[0]);
    }
    let mut taken = Vec::new();
    for &other in group.iter().filter(|&&other| other != form) {
        let best = covered_best(covered, group, other);
        if best.is_empty() {
            return None;
        }
        taken.extend(best);
    }
    let mut left = (0..covered[form].len()).filter(|route| !taken.contains(route));
    let route = left.next()?;
    left.next().is_none().then_some(route)
}

pub fn posed_forms<S: PartialEq>(
    shapes: &[S],
    covered: &[Vec<Covered>],
    reposed: &[Vec<usize>],
) -> Vec<Option<Form>> {
    (0..shapes.len())
        .map(|piece| {
            let others: Vec<usize> = reposed[piece]
                .iter()
                .copied()
                .filter(|&other| shapes[other] == shapes[piece])
                .collect();
            if others.is_empty() {
                return None;
            }
            let group: Vec<usize> = std::iter::once(piece)
                .chain(others.iter().copied())
                .collect();
            let sets = group
                .iter()
                .map(|&form| set_route(covered, &group, form))
                .collect::<Option<Vec<usize>>>()?;
            let distinct = (1..sets.len()).all(|form| !sets[..form].contains(&sets[form]));
            distinct.then(|| Form {
                others,
                sets: sets[0],
            })
        })
        .collect()
}

pub fn note_forms(noted: &mut [Value], pieces: &[BuiltPiece], trees: &[&PlacementTree]) {
    let shapes: Vec<_> = pieces
        .iter()
        .map(|piece| {
            let ends: Vec<_> = piece
                .connectors
                .iter()
                .map(|end| (end.coefficients, end.heading))
                .collect();
            let routes: Vec<_> = piece
                .routes
                .iter()
                .map(|route| (route.from, route.to))
                .collect();
            (ends, routes)
        })
        .collect();
    let covered: Vec<Vec<Covered>> = pieces
        .iter()
        .map(|piece| {
            piece
                .routes
                .iter()
                .map(|route| route.path.rail_coverage.clone())
                .collect()
        })
        .collect();
    let reposed: Vec<Vec<usize>> = trees
        .iter()
        .map(|own| {
            (0..trees.len())
                .filter(|&other| own.reposes(trees[other]))
                .collect()
        })
        .collect();
    let forms = posed_forms(&shapes, &covered, &reposed);
    for (piece, form) in noted.iter_mut().zip(forms) {
        piece["form"] = form.map_or(Value::Null, |form| {
            let others: Vec<&str> = form
                .others
                .iter()
                .map(|&other| pieces[other].part.as_str())
                .collect();
            json!({ "others": others, "setRoute": form.sets })
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLES: i64 = 40;

    fn of_forty(left: i64, right: i64) -> Covered {
        [left, right].map(|on| ExactRational::ratio(on, SAMPLES).expect("forty samples"))
    }

    fn pair(first: [Covered; 2], second: [Covered; 2]) -> Vec<Option<Form>> {
        posed_forms(
            &["my-points", "my-points"],
            &[first.to_vec(), second.to_vec()],
            &[vec![1], vec![0]],
        )
    }

    fn sets(forms: &[Option<Form>]) -> Vec<Option<usize>> {
        forms
            .iter()
            .map(|form| form.as_ref().map(|form| form.sets))
            .collect()
    }

    #[test]
    fn one_tongue_sets_the_route_it_covers_better_and_its_other_position_the_route_left() {
        let forms = pair(
            [of_forty(36, 38), of_forty(40, 30)],
            [of_forty(36, 38), of_forty(40, 35)],
        );
        assert_eq!(sets(&forms), [Some(0), Some(1)]);
        assert_eq!(
            forms[0].as_ref().map(|form| form.others.clone()),
            Some(vec![1])
        );
    }

    #[test]
    fn two_blades_set_the_route_each_position_covers_better() {
        let forms = pair(
            [of_forty(40, 38), of_forty(40, 30)],
            [of_forty(40, 32), of_forty(40, 36)],
        );
        assert_eq!(sets(&forms), [Some(0), Some(1)]);
    }

    #[test]
    fn positions_that_cover_every_route_alike_or_one_route_better_on_one_side_only_set_none() {
        let alike = [of_forty(36, 38), of_forty(40, 35)];
        assert_eq!(sets(&pair(alike.clone(), alike)), [None, None]);
        let traded = pair(
            [of_forty(36, 38), of_forty(40, 30)],
            [of_forty(36, 38), of_forty(38, 35)],
        );
        assert_eq!(sets(&traded), [None, None]);
    }

    #[test]
    fn a_position_that_covers_two_routes_better_sets_none() {
        let forms = pair(
            [of_forty(40, 40), of_forty(40, 40)],
            [of_forty(36, 38), of_forty(40, 35)],
        );
        assert_eq!(sets(&forms), [None, None]);
    }

    #[test]
    fn a_piece_of_another_shape_is_no_position_of_this_one() {
        let forms = posed_forms(
            &["my-points", "my-long-points"],
            &[
                vec![of_forty(36, 38), of_forty(40, 30)],
                vec![of_forty(36, 38), of_forty(40, 35)],
            ],
            &[vec![1], vec![0]],
        );
        assert_eq!(sets(&forms), [None, None]);
    }

    #[test]
    fn three_positions_of_a_three_way_set_a_route_each() {
        let rest = of_forty(30, 30);
        let lined = of_forty(40, 40);
        let covered: Vec<Vec<Covered>> = (0..3)
            .map(|set| {
                (0..3)
                    .map(|route| {
                        if route == set {
                            lined.clone()
                        } else {
                            rest.clone()
                        }
                    })
                    .collect()
            })
            .collect();
        let forms = posed_forms(
            &["my-three-way"; 3],
            &covered,
            &[vec![1, 2], vec![0, 2], vec![0, 1]],
        );
        assert_eq!(sets(&forms), [Some(0), Some(1), Some(2)]);
    }
}
