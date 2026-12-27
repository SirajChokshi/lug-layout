#[path = "../../brick-layout/tests/random/mod.rs"]
mod random;

use std::collections::BTreeSet;

use brick_roads::{CellVolumes, Footprint, LiftVerdict, RefillTile, RoadWorld};
use random::Random;

const SCENES: u64 = 2000;
const STUD: i64 = 20;
const HALF: i64 = STUD / 2;
const HELD: u64 = 9;
const REACH: i64 = 3;

type Spots = BTreeSet<(i64, i64)>;

fn turned(x: i64, z: i64, rot: u32) -> (i64, i64) {
    match rot {
        0 => (x, z),
        1 => (z, -x),
        2 => (-x, -z),
        _ => (-z, x),
    }
}

fn cells_of(volumes: &CellVolumes) -> Vec<(i64, i64, i32, i32)> {
    (0..volumes.cell_x.len())
        .map(|at| {
            let (x, z) = (volumes.cell_x[at], volumes.cell_z[at]);
            let (x, z) = (i64::from(x) * STUD + HALF, i64::from(z) * STUD + HALF);
            (x, z, volumes.bottom_ldu[at], volumes.top_ldu[at])
        })
        .filter(|(_, _, bottom, top)| top > bottom)
        .collect()
}

fn lowest_of(volumes: &CellVolumes) -> Option<i32> {
    cells_of(volumes).iter().map(|cell| cell.2).min()
}

fn stands_on(volumes: &CellVolumes, at: &Footprint, keep: impl Fn(i32) -> bool) -> Spots {
    cells_of(volumes)
        .iter()
        .filter(|cell| keep(cell.2))
        .map(|&(x, z, ..)| {
            let (x, z) = turned(x, z, at.rot);
            (i64::from(at.x) + x, i64::from(at.z) + z)
        })
        .collect()
}

fn moved(spots: &Spots, (dx, dz): (i64, i64)) -> Spots {
    spots
        .iter()
        .map(|(x, z)| (x + dx * STUD, z + dz * STUD))
        .collect()
}

fn any_volumes(random: &mut Random, whole: bool) -> CellVolumes {
    let mut volumes = CellVolumes::default();
    let (wide, deep) = (random.among(&[1, 2, 2, 3, 3]), random.among(&[1, 2, 2, 3]));
    let (from_x, from_z) = (random.among(&[0, -1, -2, 3]), random.among(&[0, -2]));
    let tops = random.among(&[8, 8, 8, 8, 24]);
    let holes = if whole { 0 } else { random.among(&[0, 6, 3]) };
    for x in 0..wide {
        for z in 0..deep {
            let odd = holes > 0 && random.below(holes) == 0;
            let change = random.below(4);
            if odd && change == 0 {
                continue;
            }
            volumes.cell_x.push(from_x + x);
            volumes.cell_z.push(from_z + z);
            let raised = odd && change == 1;
            volumes.bottom_ldu.push(if raised { 8 } else { 0 });
            let empty = odd && change == 2;
            volumes.top_ldu.push(match () {
                () if empty => 0,
                () if raised => 24,
                () => tops,
            });
        }
    }
    volumes
}

fn steps_of(random: &mut Random) -> Vec<(i64, i64)> {
    let mut steps: Vec<(i64, i64)> = (-REACH..=REACH)
        .flat_map(|dx| (-REACH..=REACH).map(move |dz| (dx, dz)))
        .collect();
    steps.sort_by_key(|(dx, dz)| dx * dx + dz * dz);
    steps.truncate(1 + random.below(steps.len()));
    steps
}

fn sides_of(volumes: &CellVolumes) -> Option<(i64, i64)> {
    let cells = cells_of(volumes);
    let span = |along: Vec<i64>| Some((along.iter().max()? - along.iter().min()?) / STUD + 1);
    Some((
        span(cells.iter().map(|cell| cell.0).collect())?,
        span(cells.iter().map(|cell| cell.1).collect())?,
    ))
}

fn flat_rectangle(volumes: &CellVolumes) -> Option<(i32, i32)> {
    let cells = cells_of(volumes);
    let layer = cells.first().map(|cell| (cell.2, cell.3))?;
    let (wide, deep) = sides_of(volumes)?;
    let whole = wide * deep == cells.len() as i64;
    (whole && cells.iter().all(|cell| (cell.2, cell.3) == layer)).then_some(layer)
}

fn fills(open: &Spots, sizes: &BTreeSet<(i64, i64)>) -> bool {
    let Some(&(x, z)) = open.first() else {
        return true;
    };
    sizes.iter().any(|&(wide, deep)| {
        let tile: Spots = (0..wide)
            .flat_map(|dx| (0..deep).map(move |dz| (x + dx * STUD, z + dz * STUD)))
            .collect();
        tile.is_subset(open) && fills(&(open - &tile), sizes)
    })
}

fn sizes_of(plates: &[&CellVolumes], layer: (i32, i32)) -> BTreeSet<(i64, i64)> {
    plates
        .iter()
        .filter(|plate| flat_rectangle(plate) == Some(layer))
        .filter_map(|plate| sides_of(plate))
        .flat_map(|(wide, deep)| [(wide, deep), (deep, wide)])
        .collect()
}

fn same_part_of_a_stud(a: &Footprint, b: &Footprint) -> bool {
    let apart = |a: i32, b: i32| (i64::from(a) - i64::from(b)).rem_euclid(STUD);
    (apart(a.x, b.x), apart(a.z, b.z)) == (0, 0)
}

struct Scene {
    volumes: Vec<CellVolumes>,
    held: Footprint,
    placed: Vec<Footprint>,
    steps: Vec<(i64, i64)>,
}

impl Scene {
    fn of(&self, at: &Footprint) -> &CellVolumes {
        &self.volumes[at.cells as usize]
    }

    fn verdict(&self, placed: &Footprint, step: (i64, i64)) -> LiftVerdict {
        let held = self.of(&self.held);
        let lowest = lowest_of(held);
        let base = stands_on(held, &self.held, |bottom| Some(bottom) == lowest);
        let base = moved(&base, step);
        let spots = stands_on(self.of(placed), placed, |_| true);
        match spots.intersection(&base).count() {
            0 => LiftVerdict::Apart,
            under if under == spots.len() => LiftVerdict::Covered,
            _ => LiftVerdict::Exposed,
        }
    }

    fn holes_at(&self, step: (i64, i64)) -> Option<Vec<(Spots, (i32, i32))>> {
        let held = stands_on(self.of(&self.held), &self.held, |_| true);
        let held = moved(&held, step);
        self.placed
            .iter()
            .map(|placed| {
                let layer = flat_rectangle(self.of(placed))?;
                let spots = stands_on(self.of(placed), placed, |_| true);
                let open = &spots - &held;
                let apart = !same_part_of_a_stud(placed, &self.held);
                (!apart && open.len() < spots.len()).then_some((open, layer))
            })
            .collect()
    }

    fn check_tiles(&self, plates: &[u64], step: (i64, i64), tiles: &[RefillTile]) {
        let mut tiles = tiles.iter();
        for (mut open, layer) in self.holes_at(step).expect("holes the held model reaches") {
            while !open.is_empty() {
                let tile = tiles.next().expect("a plate for every open stud");
                let at = Footprint {
                    cells: plates[tile.plate],
                    x: tile.x,
                    z: tile.z,
                    rot: tile.rot,
                };
                assert_eq!(flat_rectangle(self.of(&at)), Some(layer));
                let spots = stands_on(self.of(&at), &at, |_| true);
                assert!(spots.is_subset(&open), "{tile:?} in {open:?}");
                open = &open - &spots;
            }
        }
        assert!(tiles.next().is_none());
    }
}

#[test]
fn lifts_and_lays_plates_under_a_held_model_as_comparing_every_stud_it_stands_on_does() {
    let mut world = RoadWorld::new();
    for seed in 0..SCENES {
        let mut random = Random(seed);
        let volumes: Vec<CellVolumes> = (0..=HELD)
            .map(|at| {
                let whole = at < HELD && random.below(6) > 0;
                any_volumes(&mut random, whole)
            })
            .collect();
        for (key, volumes) in volumes.iter().enumerate() {
            world.cells(key as u64, volumes.clone()).unwrap();
        }
        let off = (random.among(&[0, 10, -5]), random.among(&[0, 10, 7]));
        let mut any_at = |cells: u64, stray: bool| {
            let mut along = |off: i32| {
                let stray = if stray { random.among(&[0, 10]) } else { 0 };
                (random.below(5) as i32 - 2) * STUD as i32 + off + stray
            };
            Footprint {
                cells,
                x: along(off.0),
                z: along(off.1),
                rot: random.below(4) as u32,
            }
        };
        let held = any_at(HELD, false);
        let stray = seed % 8 == 0;
        let placed = (0..1 + seed % 3).map(|at| any_at(at, stray)).collect();
        let steps = steps_of(&mut random);
        let scene = Scene {
            volumes,
            held,
            placed,
            steps,
        };
        if !stray {
            let mut verdicts = Vec::new();
            world
                .lift_cover(&scene.held, &scene.placed, &scene.steps, &mut verdicts)
                .unwrap();
            let mut verdicts = verdicts.into_iter();
            for &step in &scene.steps {
                for placed in &scene.placed {
                    let verdict = scene.verdict(placed, step);
                    assert_eq!(verdicts.next(), Some(verdict), "{step:?} at {seed}");
                }
            }
        }
        let plates: Vec<u64> = (3..4 + random.below(6) as u64).collect();
        let kinds: Vec<&CellVolumes> = plates
            .iter()
            .map(|&key| &scene.volumes[key as usize])
            .collect();
        let first = scene.steps.iter().position(|&step| {
            scene.holes_at(step).is_some_and(|holes| {
                holes
                    .iter()
                    .all(|(open, layer)| fills(open, &sizes_of(&kinds, *layer)))
            })
        });
        let found = world
            .lift_refill(&scene.held, &scene.placed, &plates, &scene.steps)
            .unwrap();
        assert_eq!(found.map(|(step, _)| step), first, "at {seed}");
        if let Some((step, tiles)) = found {
            scene.check_tiles(&plates, scene.steps[step], tiles);
        }
    }
}
