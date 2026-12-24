use brick_layout::check::{
    CheckError, CheckOp, CheckQuery, CheckWorlds, Checked, Footing, HeldPins, PluginMate,
};
use brick_layout::{Layout, PlacementId, Region};

use crate::state::{lattice_pose, part_key, State};

pub const UNKNOWN_CHECK_SOLVER: i32 = -150;
pub const UNKNOWN_CHECK_BODIES: i32 = -151;
pub const UNKNOWN_CHECK_RESTS: i32 = -152;
pub const BAD_CHECK_POSE: i32 = -153;
pub const BAD_CHECK_STAGING: i32 = -154;
pub const BAD_CHECK_OP: i32 = -155;
pub const UNKNOWN_CHECK_CONNECTOR: i32 = -156;
pub const CHECK_ANSWER_WORDS: i32 = 14;

const CURSOR: u32 = 0;
const VERDICT: u32 = 1;
const OVERLAP: u32 = 2;
const TABLE_SEAM: u32 = 3;
const QUERY_WORDS: usize = 27;
const MATE_WORDS: usize = 3;
const HAS_PINS: u32 = 1;

fn op_of(op: u32) -> Option<CheckOp> {
    Some(match op {
        CURSOR => CheckOp::Cursor { support: false },
        VERDICT => CheckOp::Verdict,
        OVERLAP => CheckOp::Overlap,
        _ => return None,
    })
}

pub(crate) fn footing_code(footing: Footing) -> u32 {
    match footing {
        Footing::Mated => 0,
        Footing::Table => 1,
        Footing::Loose => 2,
        Footing::Tips => 3,
        Footing::BelowTable => 4,
        Footing::Nothing => 5,
    }
}

fn answer(out: &mut Vec<u32>, checked: &Checked) -> i32 {
    let hit = checked.hit;
    out.clear();
    out.extend([
        checked.votes,
        u32::from(checked.accepted),
        u32::from(checked.blocked),
        footing_code(checked.footing),
        checked.footed_by as u32,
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
    CHECK_ANSWER_WORDS
}

pub(crate) fn moving_of(word: u32) -> Option<i32> {
    let moving = word as i32;
    (moving >= 0).then_some(moving)
}

pub(crate) fn refusal(out: &mut Vec<u32>, error: CheckError) -> i32 {
    match error {
        CheckError::Solver(error) => crate::solver::report(out, error),
        CheckError::Body(error) => crate::volumes::report(out, error),
        CheckError::Rest(error) => crate::rest::code(error),
        CheckError::World(error) => State::world_refusal(error),
        CheckError::UnknownConnector { connector, .. } => {
            out.clear();
            out.push(connector);
            UNKNOWN_CHECK_CONNECTOR
        }
    }
}

impl State {
    pub fn check(&mut self, op: u32, mates: usize) -> i32 {
        if op == TABLE_SEAM {
            return match brick_layout::table_seam::staged_rects_cross_seam(&self.floats, mates) {
                Some(crosses) => i32::from(crosses),
                None => BAD_CHECK_STAGING,
            };
        }
        let Some(op) = op_of(op) else {
            return BAD_CHECK_OP;
        };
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
            check_mates: plugin_mates,
            ..
        } = self;
        let Some(staged) = mates
            .checked_mul(MATE_WORDS)
            .and_then(|words| words.checked_add(QUERY_WORDS))
            .and_then(|end| words.get(..end))
        else {
            return BAD_CHECK_STAGING;
        };
        let (query, mates) = staged.split_at(QUERY_WORDS);
        let &[solver, solver_low, solver_high, bodies, body_low, body_high, rests, rest_low, rest_high, x, z, y_plates, rot, table, moving, plugin_votes, pins, pin_placement, pin_low, pin_high, min_x, min_y, min_z, max_x, max_y, max_z, _] =
            query
        else {
            return BAD_CHECK_STAGING;
        };
        let Some(pose) = lattice_pose(x as i32, z as i32, y_plates as i32, rot) else {
            return BAD_CHECK_POSE;
        };
        plugin_mates.clear();
        plugin_mates.extend(mates.as_chunks::<MATE_WORDS>().0.iter().map(
            |&[held_instance, owner, instance]| PluginMate {
                held_instance,
                owner,
                instance,
            },
        ));
        let query = CheckQuery {
            solver_part: part_key(solver_low, solver_high),
            body: u64::from(body_high) << 32 | u64::from(body_low),
            rest_part: part_key(rest_low, rest_high),
            pose,
            table_y_plates: table as i32,
            moving: moving_of(moving),
            plugin_votes,
            plugin_mates: plugin_mates.as_slice(),
            pins: (pins == HAS_PINS).then(|| HeldPins {
                placement: PlacementId(pin_placement),
                part: part_key(pin_low, pin_high),
                near: Region {
                    min: [min_x, min_y, min_z].map(|word| word as i32),
                    max: [max_x, max_y, max_z].map(|word| word as i32),
                },
            }),
        };
        let Some(solver) = solvers.get(solver) else {
            return UNKNOWN_CHECK_SOLVER;
        };
        let Some(bodies) = volumes.world_mut(bodies) else {
            return UNKNOWN_CHECK_BODIES;
        };
        let Some(rests) = rest_indexes.index_mut(rests) else {
            return UNKNOWN_CHECK_RESTS;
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
        match checker.check(&mut worlds, &query, op) {
            Ok(checked) => answer(out, &checked),
            Err(error) => refusal(out, error),
        }
    }
}
