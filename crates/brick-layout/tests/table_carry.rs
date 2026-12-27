mod random;

use std::collections::BTreeMap;

use brick_layout::carry::{tables_holding, PlanRect, TableSubject};
use random::Random;

const WORLDS: u64 = 4_000;
const SUBJECTS: usize = 8;
const UNIT: i32 = 10;
const SLACKS: [i32; 6] = [0, 5, 10, 20, 25, 40];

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

fn lists(answer: &[u32]) -> Vec<Vec<u32>> {
    let mut read = answer.iter().copied();
    let mut out = Vec::new();
    while let Some(count) = read.next() {
        out.push(read.by_ref().take(count as usize).collect());
    }
    out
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

#[test]
fn a_building_along_a_seam_stays_behind_a_third_table_its_end_stands_on() {
    let tables = [[0, 0, 128, 128], [128, 0, 256, 128], [0, 128, 256, 256]].map(ldu);
    let along_the_seam = standing(&[[124, 80, 132, 134]]);
    assert_eq!(
        tables_holding(&tables, 40.0, &[along_the_seam], true),
        [3, 0, 1, 2]
    );
}

fn cut(random: &mut Random, rect: Rect, out: &mut Vec<Rect>) {
    let along = random.below(2);
    let [from, to] = [rect[along], rect[along + 2]];
    if to - from < 4 || random.below(4) == 0 {
        if random.below(8) > 0 {
            out.push(rect);
        }
        return;
    }
    let at = from + 1 + random.below((to - from - 1) as usize) as i32;
    let [mut first, mut second] = [rect; 2];
    first[along + 2] = at;
    second[along] = at;
    cut(random, first, out);
    cut(random, second, out);
}

fn any_rect(random: &mut Random, near: [i32; 2], reach: usize) -> Rect {
    let [x, z] = near.map(|v| v + random.below(reach) as i32 - 2);
    let [wide, deep] = [0; 2].map(|_: i32| 1 + random.below(reach) as i32);
    [x, z, x + wide, z + deep]
}

fn cells(rect: Rect) -> impl Iterator<Item = [i32; 2]> {
    (rect[0]..rect[2]).flat_map(move |x| (rect[1]..rect[3]).map(move |z| [x, z]))
}

fn steps_past(beside: Rect, table: Rect, cell: [i32; 2]) -> Option<i32> {
    let apart = (0..2)
        .filter(|&d| (beside[d]..beside[d + 2]).all(|at| !(table[d]..table[d + 2]).contains(&at)));
    apart
        .map(|d| {
            let walked: Vec<i32> = if beside[d] < table[d] {
                (table[d]..=cell[d]).collect()
            } else {
                (cell[d]..table[d + 2]).collect()
            };
            walked.len() as i32
        })
        .max()
}

#[test]
fn a_dragged_table_takes_what_stands_on_no_other_table() {
    let mut seen: BTreeMap<&str, usize> = BTreeMap::new();
    for seed in 0..WORLDS {
        let mut random = Random(seed);
        let mut tables = Vec::new();
        let size = [0; 2].map(|_: i32| 6 + random.below(14) as i32);
        cut(&mut random, [0, 0, size[0], size[1]], &mut tables);
        if random.below(3) == 0 {
            for table in &mut tables {
                if random.below(3) == 0 && table[2] - table[0] > 2 {
                    table[2] -= 1;
                }
            }
        }
        let slack = random.among(&SLACKS);
        let carrying = random.below(5) > 0;
        let mut subjects = Vec::new();
        let mut wanted = Vec::new();
        for _ in 0..SUBJECTS {
            let near = size.map(|s| random.below(s as usize) as i32);
            let anchor = [0; 2].map(|_: i32| random.below(40) as i32 - 20);
            let reach = random.among(&[4, 7, 12]);
            let footing: Vec<Rect> = (0..random.below(4))
                .map(|_| any_rect(&mut random, near, reach))
                .collect();
            let fallback = (random.below(4) > 0).then(|| any_rect(&mut random, near, reach));
            let covered: Vec<usize> = (0..tables.len())
                .filter(|_| random.below(12) == 0)
                .collect();

            let mut stood_on = footing.clone();
            if carrying && footing.is_empty() {
                stood_on.extend(fallback);
            }
            let on = |table: Rect| -> Vec<[i32; 2]> {
                let meets =
                    |rect: &&Rect| cells(**rect).any(|cell| cells(table).any(|c| c == cell));
                stood_on
                    .iter()
                    .filter(meets)
                    .copied()
                    .flat_map(cells)
                    .collect()
            };
            let touched: Vec<usize> = (0..tables.len())
                .filter(|index| covered.contains(index) || !on(tables[*index]).is_empty())
                .collect();
            let takes_it_all = |index: usize| {
                let farthest = |other: usize| {
                    let past = on(tables[other])
                        .into_iter()
                        .map(|cell| steps_past(tables[index], tables[other], cell));
                    past.max().flatten()
                };
                touched.iter().all(|&other| {
                    other == index
                        || !covered.contains(&other)
                            && farthest(other).is_some_and(|steps| steps * UNIT <= slack)
                })
            };
            let takers = touched.iter().filter(|&&index| takes_it_all(index));
            let takers: Vec<usize> = takers.copied().collect();
            let held = match takers[..] {
                [only] if carrying => vec![only],
                _ => touched.clone(),
            };
            for (what, met) in [
                ("stands on nothing", held.is_empty()),
                ("one table", held.len() == 1 && touched.len() == 1),
                (
                    "reaches a little past",
                    held.len() < touched.len() && covered.is_empty(),
                ),
                ("crosses", held.len() > 1),
                ("barely on each", takers.len() > 1),
                ("box alone", footing.is_empty() && !held.is_empty()),
            ] {
                *seen.entry(what).or_default() += usize::from(met && carrying);
            }
            wanted.push(held.iter().map(|&index| index as u32).collect::<Vec<_>>());
            subjects.push(TableSubject {
                anchor: anchor.map(|v| f64::from(v * UNIT)),
                footing: footing
                    .iter()
                    .map(|r| {
                        ldu([
                            r[0] - anchor[0],
                            r[1] - anchor[1],
                            r[2] - anchor[0],
                            r[3] - anchor[1],
                        ])
                    })
                    .collect(),
                fallback: fallback.map(ldu),
                covered_tables: covered,
            });
        }
        let on: Vec<PlanRect> = tables.iter().copied().map(ldu).collect();
        let answer = lists(&tables_holding(&on, f64::from(slack), &subjects, carrying));
        assert_eq!(
            answer, wanted,
            "world {seed}, tables {tables:?}, slack {slack}"
        );
    }
    assert!(seen.values().all(|&count| count > 300), "{seen:?}");
}
