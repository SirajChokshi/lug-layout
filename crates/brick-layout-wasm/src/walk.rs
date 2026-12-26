use brick_layout::check::{CheckWorlds, Checked, HeldPins, PluginMate};
use brick_layout::walk::{Advanced, Aim, Budget, Pauses, Step, WalkError, WalkWindow, Walker};
use brick_layout::{LatticePose, Layout, PlacementId, Region};

use crate::check::{footing_code, moving_of, refusal};
use crate::state::{lattice_pose, part_key, State};

pub const UNKNOWN_SEARCH: i32 = -170;
pub const UNKNOWN_SEARCH_SOLVER: i32 = -171;
pub const UNKNOWN_SEARCH_BODIES: i32 = -172;
pub const UNKNOWN_SEARCH_RESTS: i32 = -173;
pub const BAD_SEARCH_WINDOW: i32 = -174;
pub const BAD_SEARCH_STAGING: i32 = -175;
pub const SEARCH_IDLE: i32 = -176;
pub const SEARCH_MEMO_FULL: i32 = -177;
pub const SEARCH_ANSWER_WORDS: i32 = 21;

const AIM_WORDS: usize = 37;
const MATE_WORDS: usize = 3;
const POSE_WORDS: usize = 4;
const AT_WORDS: usize = 6;
const HAS_PINS: u32 = 1;
const SETTLED: u32 = 0;
const RUNNING: u32 = 1;
const WHOLE_WALK: u32 = u32::MAX;
const ASK_THE_HOST: u32 = u32::MAX - 1;
const NO_POSE: LatticePose = LatticePose::new(0, 0, 0, brick_layout::QuarterTurn::R0);

struct HostPauses;

impl Pauses for HostPauses {
    fn cut(&mut self) -> bool {
        host_pauses()
    }
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
#[allow(unsafe_code)]
fn host_pauses() -> bool {
    #[link(wasm_import_module = "brr")]
    extern "C" {
        fn pause() -> u32;
    }
    unsafe { pause() != 0 }
}

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
fn host_pauses() -> bool {
    false
}

struct Walking {
    walker: Walker,
    solver: u32,
    bodies: u32,
    rests: u32,
}

#[derive(Default)]
pub struct Walkers {
    walkers: Vec<Option<Box<Walking>>>,
}

fn walk_refusal(out: &mut Vec<u32>, error: WalkError) -> i32 {
    match error {
        WalkError::Check(error) => refusal(out, error),
        WalkError::Window => BAD_SEARCH_WINDOW,
        WalkError::Idle => SEARCH_IDLE,
        WalkError::MemoFull => SEARCH_MEMO_FULL,
    }
}

fn mates_of(words: &[u32]) -> impl Iterator<Item = PluginMate> + '_ {
    words
        .as_chunks::<MATE_WORDS>()
        .0
        .iter()
        .map(|&[held_instance, owner, instance]| PluginMate {
            held_instance,
            owner,
            instance,
        })
}

fn pose_of(&[x, z, y_plates, rot]: &[u32; POSE_WORDS]) -> Option<LatticePose> {
    lattice_pose(x as i32, z as i32, y_plates as i32, rot)
}

fn answer(
    out: &mut Vec<u32>,
    step: Step,
    walked: u32,
    chosen: Option<&Checked>,
    pose: LatticePose,
) {
    out.clear();
    out.push(match step {
        Step::Settled => SETTLED,
        Step::Running => RUNNING,
    });
    out.push(walked);
    let Some(checked) = chosen else {
        out.resize(SEARCH_ANSWER_WORDS as usize, 0);
        return;
    };
    let hit = checked.hit;
    out.extend([
        1,
        pose.x as u32,
        pose.z as u32,
        pose.y_plates as u32,
        u32::from(pose.turn.index()),
        checked.votes,
        footing_code(checked.footing),
        checked.footed_by as u32,
        u32::from(checked.accepted),
        u32::from(checked.blocked),
    ]);
    out.extend(
        [
            hit.owner,
            hit.instance,
            hit.bottom_sixteenths,
            hit.top_sixteenths,
            hit.cell_x,
            hit.cell_z,
            hit.candidate_instance,
            hit.candidate_bottom_sixteenths,
            hit.candidate_top_sixteenths,
        ]
        .map(|value| value as u32),
    );
}

fn advanced_answer(out: &mut Vec<u32>, advanced: &Advanced) {
    let Some(chosen) = advanced.chosen else {
        answer(out, advanced.step, advanced.walked, None, NO_POSE);
        return;
    };
    let checked = Checked {
        votes: chosen.votes,
        accepted: true,
        blocked: false,
        footing: chosen.footing,
        footed_by: chosen.footed_by,
        support: brick_layout::check::Support::Hangs,
        joints: 0,
        hit: brick_layout::volume::OverlapHit::default(),
    };
    answer(
        out,
        advanced.step,
        advanced.walked,
        Some(&checked),
        chosen.pose,
    );
}

fn stage(
    walker: &mut Walker,
    cursor: (u32, &[u32]),
    staged: &[u32],
    counts: [usize; 3],
) -> Option<()> {
    let [held, turned, entries] = counts;
    let plugin = &mut walker.plugin;
    plugin.clear();
    plugin.cursor(cursor.0, mates_of(cursor.1));
    let (held_words, rest) = staged.split_at_checked(held.checked_mul(POSE_WORDS)?)?;
    let (turned_words, mut rest) = rest.split_at_checked(turned.checked_mul(POSE_WORDS)?)?;
    for (words, turned) in [(held_words, false), (turned_words, true)] {
        for pose in words.as_chunks::<POSE_WORDS>().0 {
            plugin.propose(turned, pose_of(pose)?);
        }
    }
    for _ in 0..entries {
        let (head, after) = rest.split_at_checked(AT_WORDS)?;
        let &[x, z, y_plates, rot, votes, mates] = head.as_array::<AT_WORDS>()?;
        let (mate_words, after) =
            after.split_at_checked((mates as usize).checked_mul(MATE_WORDS)?)?;
        plugin.at(
            pose_of(&[x, z, y_plates, rot])?,
            votes,
            mates_of(mate_words),
        );
        rest = after;
    }
    rest.is_empty().then_some(())
}

impl State {
    pub fn search_new(&mut self) -> i32 {
        let walkers = &mut self.walkers.walkers;
        let walking = Box::new(Walking {
            walker: Walker::default(),
            solver: 0,
            bodies: 0,
            rests: 0,
        });
        if let Some(free) = walkers.iter().position(Option::is_none) {
            walkers[free] = Some(walking);
            return free as i32;
        }
        walkers.push(Some(walking));
        walkers.len() as i32 - 1
    }

    pub fn search_drop(&mut self, handle: u32) {
        if let Some(walking) = self.walkers.walkers.get_mut(handle as usize) {
            *walking = None;
        }
    }

    pub fn search_aim(&mut self, handle: u32, length: usize) -> i32 {
        let State {
            words,
            solvers,
            volumes,
            rests: rest_indexes,
            layout,
            world,
            proposals,
            probes,
            shapes,
            checker,
            out,
            walkers,
            ..
        } = self;
        let Some(walking) = walkers
            .walkers
            .get_mut(handle as usize)
            .and_then(Option::as_deref_mut)
        else {
            return UNKNOWN_SEARCH;
        };
        let Some((header, staged)) = words
            .get(..length)
            .and_then(|staged| staged.split_at_checked(AIM_WORDS))
        else {
            return BAD_SEARCH_STAGING;
        };
        let Some(
            &[solver, solver_low, solver_high, bodies, body_low, body_high, rests, rest_low, rest_high, x, z, y_plates, rot, cells, plates, turns, first_turn, table, moving, revision, cursor_votes, pins, pin_placement, pin_low, pin_high, min_x, min_y, min_z, max_x, max_y, max_z, cursor_mates, held, turned, entries, radius_low, radius_high],
        ) = header.as_array::<AIM_WORDS>()
        else {
            return BAD_SEARCH_STAGING;
        };
        let Some((cursor_words, staged)) = (cursor_mates as usize)
            .checked_mul(MATE_WORDS)
            .and_then(|end| staged.split_at_checked(end))
        else {
            return BAD_SEARCH_STAGING;
        };
        let counts = [held, turned, entries].map(|count| count as usize);
        if stage(
            &mut walking.walker,
            (cursor_votes, cursor_words),
            staged,
            counts,
        )
        .is_none()
        {
            return BAD_SEARCH_STAGING;
        }
        let Some(pose) = lattice_pose(x as i32, z as i32, y_plates as i32, rot) else {
            return BAD_SEARCH_WINDOW;
        };
        let (Ok(turns), Ok(first_turn)) = (u8::try_from(turns), u8::try_from(first_turn)) else {
            return BAD_SEARCH_WINDOW;
        };
        let aim = Aim {
            solver,
            solver_part: part_key(solver_low, solver_high),
            body: u64::from(body_high) << 32 | u64::from(body_low),
            rest_part: part_key(rest_low, rest_high),
            window: WalkWindow {
                pose,
                cells: cells as i32,
                plates: plates as i32,
                turns,
                first_turn,
                radius: f64::from_bits(u64::from(radius_high) << 32 | u64::from(radius_low)),
            },
            table_y_plates: table as i32,
            moving: moving_of(moving),
            revision,
            pins: (pins == HAS_PINS).then(|| HeldPins {
                placement: PlacementId(pin_placement),
                part: part_key(pin_low, pin_high),
                near: Region {
                    min: [min_x, min_y, min_z].map(|word| word as i32),
                    max: [max_x, max_y, max_z].map(|word| word as i32),
                },
            }),
        };
        walking.solver = solver;
        walking.bodies = bodies;
        walking.rests = rests;
        let Some(solver) = solvers.get(solver) else {
            return UNKNOWN_SEARCH_SOLVER;
        };
        let Some(bodies) = volumes.world_mut(bodies) else {
            return UNKNOWN_SEARCH_BODIES;
        };
        let Some(rests) = rest_indexes.index_mut(rests) else {
            return UNKNOWN_SEARCH_RESTS;
        };
        let Some(plugins) = layout.as_ref().map(Layout::plugins) else {
            return crate::state::REGISTRY_BROKEN;
        };
        let mut worlds = CheckWorlds {
            solver,
            bodies,
            rests,
            world,
            plugins,
            proposals,
            probes,
            shapes: shapes.all(),
        };
        match walking.walker.aim(&mut worlds, checker, aim) {
            Ok(aimed) => {
                answer(out, aimed.step, 1, Some(&aimed.checked), pose);
                SEARCH_ANSWER_WORDS
            }
            Err(error) => walk_refusal(out, error),
        }
    }

    pub fn search_advance(&mut self, handle: u32, budget: u32) -> i32 {
        let State {
            solvers,
            volumes,
            rests: rest_indexes,
            layout,
            world,
            proposals,
            probes,
            shapes,
            checker,
            out,
            walkers,
            ..
        } = self;
        let Some(walking) = walkers
            .walkers
            .get_mut(handle as usize)
            .and_then(Option::as_deref_mut)
        else {
            return UNKNOWN_SEARCH;
        };
        let Some(solver) = solvers.get(walking.solver) else {
            return UNKNOWN_SEARCH_SOLVER;
        };
        let Some(bodies) = volumes.world_mut(walking.bodies) else {
            return UNKNOWN_SEARCH_BODIES;
        };
        let Some(rests) = rest_indexes.index_mut(walking.rests) else {
            return UNKNOWN_SEARCH_RESTS;
        };
        let Some(plugins) = layout.as_ref().map(Layout::plugins) else {
            return crate::state::REGISTRY_BROKEN;
        };
        let mut worlds = CheckWorlds {
            solver,
            bodies,
            rests,
            world,
            plugins,
            proposals,
            probes,
            shapes: shapes.all(),
        };
        let advanced = match budget {
            ASK_THE_HOST => walking
                .walker
                .advance(&mut worlds, checker, &mut HostPauses),
            WHOLE_WALK => walking
                .walker
                .advance(&mut worlds, checker, &mut Budget(None)),
            pauses => walking
                .walker
                .advance(&mut worlds, checker, &mut Budget(Some(pauses))),
        };
        match advanced {
            Ok(advanced) => {
                advanced_answer(out, &advanced);
                SEARCH_ANSWER_WORDS
            }
            Err(error) => walk_refusal(out, error),
        }
    }
}
