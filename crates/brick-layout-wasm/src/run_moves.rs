use brick_geom::cover::{Cover, Rect as CoverRect};
use brick_layout::table_seam::rects_cross_seam;
use lug_engine::track::plan_track::{
    blocked, laid_run_moves, Axis, LaidPiece, Outline, PlanRegion, Rect, RunMoves, Standing,
};

struct Footing<'a> {
    floats: &'a [f64],
    rects: Vec<CoverRect>,
    off_now: bool,
}

fn table_cover(tables: &[Rect]) -> Cover {
    let covers = tables.iter().map(|table| CoverRect {
        min_x: table.min_x,
        min_z: table.min_z,
        max_x: table.max_x,
        max_z: table.max_z,
    });
    Cover::new(covers.collect())
}

fn footings<'a>(
    region: &PlanRegion,
    sizes: &[u32],
    mut floats: &'a [f64],
) -> Option<(Vec<Footing<'a>>, &'a [f64])> {
    let mut tables = table_cover(&region.tables);
    let mut out = Vec::with_capacity(sizes.len());
    for &rects in sizes {
        let (own, rest) = floats.split_at_checked((rects as usize).checked_mul(4)?)?;
        floats = rest;
        let rects: Vec<CoverRect> = own
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&[min_x, min_z, max_x, max_z]| CoverRect {
                min_x,
                min_z,
                max_x,
                max_z,
            })
            .collect();
        let off_now = tables.overhangs(&rects, region.overhang_ldu);
        out.push(Footing {
            floats: own,
            rects,
            off_now,
        });
    }
    Some((out, floats))
}

fn judged(
    footings: &[Footing<'_>],
    slack: f64,
    order: &mut [usize],
    moved: &PlanRegion,
) -> Standing {
    let crosses_seam = moved.seams.iter().any(|seam| {
        let axis = f64::from(u8::from(seam.along == Axis::Z));
        let edge = [axis, seam.line, seam.from, seam.to];
        footings
            .iter()
            .any(|footing| rects_cross_seam(&edge, slack, footing.floats))
    });
    let mut tables = table_cover(&moved.tables);
    let off_tables = blocked(order, |k| {
        !footings[k].off_now && tables.overhangs(&footings[k].rects, moved.overhang_ldu)
    });
    Standing {
        crosses_seam,
        off_tables,
    }
}

pub fn run_moves(
    region: &PlanRegion,
    outlines: &[Outline],
    pieces: &[LaidPiece],
    words: &[u32],
    floats: &[f64],
) -> Option<Vec<u32>> {
    let (&[along, nearest_only], sizes) = words.split_first_chunk::<2>()?;
    let along = match along {
        0 => Axis::X,
        1 => Axis::Z,
        _ => return None,
    };
    let (&slack, floats) = floats.split_first()?;
    let (footings, moves) = footings(region, sizes, floats)?;
    let asked = RunMoves {
        along,
        nearest_only: nearest_only != 0,
        moves,
    };
    let mut order: Vec<usize> = (0..footings.len()).collect();
    let judge = |moved: &PlanRegion| judged(&footings, slack, &mut order, moved);
    laid_run_moves(region, outlines, pieces, asked, judge)
        .map(|found| found.into_iter().map(|finding| finding as u32).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lug_engine::track::plan_track::{Edge, MoveFinding};

    const FITS: u32 = MoveFinding::Fits as u32;
    const CROSSES: u32 = MoveFinding::CrossesSeam as u32;
    const OFF: u32 = MoveFinding::OffTables as u32;
    const ALONG_Z: u32 = 1;

    fn table(min_x: f64, max_x: f64) -> Rect {
        Rect {
            min_x,
            min_z: 0.0,
            max_x,
            max_z: 640.0,
        }
    }

    fn two_tables() -> PlanRegion {
        PlanRegion {
            room: table(-1.0e6, 1.0e6),
            walls: Vec::new(),
            tables: vec![table(0.0, 640.0), table(640.0, 1280.0)],
            obstacles: Vec::new(),
            seams: vec![Edge {
                along: Axis::Z,
                line: 640.0,
                from: 0.0,
                to: 640.0,
            }],
            overhang_ldu: 0.0,
            reach: None,
        }
    }

    fn module(min_x: f64) -> [f64; 4] {
        [min_x, 160.0, min_x + 320.0, 480.0]
    }

    fn asked(footings: &[&[[f64; 4]]], moves: &[f64]) -> Vec<u32> {
        let mut words = vec![ALONG_Z, 0];
        words.extend(footings.iter().map(|rects| rects.len() as u32));
        let mut floats = vec![0.0];
        floats.extend(footings.iter().flat_map(|rects| rects.as_flattened()));
        floats.extend(moves);
        run_moves(&two_tables(), &[], &[], &words, &floats).unwrap()
    }

    #[test]
    fn modules_joined_across_a_seam_are_each_judged_by_their_own_footing() {
        let left = [module(300.0)];
        let right = [module(660.0)];
        let moves = [20.0, -20.0, 40.0, -40.0];
        assert_eq!(
            asked(&[&left, &right], &moves),
            [FITS, FITS, CROSSES, CROSSES]
        );
        assert_eq!(asked(&[&[left[0], right[0]]], &moves), [CROSSES; 4]);
    }

    #[test]
    fn a_module_already_off_the_tables_leaves_the_others_held_to_them() {
        let off = [module(-100.0)];
        let on = [module(900.0)];
        let moves = [20.0, 60.0, 80.0];
        assert_eq!(asked(&[&off], &moves), [FITS, FITS, FITS]);
        assert_eq!(asked(&[&off, &on], &moves), [FITS, FITS, OFF]);
        assert_eq!(asked(&[&on, &off], &moves), [FITS, FITS, OFF]);
    }

    #[test]
    fn a_list_of_footings_fits_where_each_does_alone_and_says_when_one_would_hang_off() {
        let moves: Vec<f64> = (-40..=40).map(|studs| f64::from(studs) * 20.0).collect();
        let mut seen = [0; 4];
        let mut hang_off = 0;
        for step in 0..200 {
            let modules: Vec<[[f64; 4]; 2]> = (0..1 + step % 4)
                .map(|k| {
                    let at = f64::from((step * 7 + k * 23) % 60 - 6) * 20.0;
                    [module(at), module(at + f64::from(step % 3) * 160.0)]
                })
                .collect();
            let list: Vec<&[[f64; 4]]> = modules.iter().map(|rects| rects.as_slice()).collect();
            let found = asked(&list, &moves);
            let mut off_alone = [false; 2];
            for (&by, &finding) in moves.iter().zip(&found) {
                let alone: Vec<u32> = list.iter().map(|rects| asked(&[rects], &[by])[0]).collect();
                let all_fit = alone.iter().all(|&one| one == FITS);
                assert_eq!(finding == FITS, by != 0.0 && all_fit);
                let clear = !alone.contains(&CROSSES);
                off_alone[usize::from(by > 0.0)] |= clear && alone.contains(&OFF);
                seen[finding as usize] += 1;
            }
            for (side, off) in off_alone.into_iter().enumerate() {
                let says_off = moves
                    .iter()
                    .zip(&found)
                    .any(|(&by, &finding)| usize::from(by > 0.0) == side && finding == OFF);
                assert_eq!(says_off, off);
                hang_off += usize::from(off);
            }
        }
        assert!(seen.iter().all(|&count| count > 100), "{seen:?}");
        assert!((50..350).contains(&hang_off), "{hang_off}");
    }

    #[test]
    fn a_footing_longer_than_what_was_staged_is_refused() {
        let region = two_tables();
        assert_eq!(run_moves(&region, &[], &[], &[1, 0, 2], &[0.0; 5]), None);
        assert_eq!(run_moves(&region, &[], &[], &[1, 0], &[]), None);
        assert_eq!(run_moves(&region, &[], &[], &[2, 0], &[0.0]), None);
    }
}
