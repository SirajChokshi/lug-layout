use brick_connect::{FaceSection, Gender, SnapShape};
use brick_layout::check::{
    CheckError, CheckOp, CheckQuery, CheckWorlds, Checked, Footing, HeldPins, PluginMate,
};
use brick_layout::unseatable::{ShapedConnector, UnseatableCheck};
use brick_layout::volume::VolumePose;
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
const UNSEATABLE: u32 = 3;
const WARM_UNSEATABLE: u32 = 4;
const UNWARM_UNSEATABLE: u32 = 5;
const COPY_UNSEATABLE: u32 = 6;
const UNCOPY_UNSEATABLE: u32 = 7;
const SHAPE_BUCKETS: u64 = 0xff;
const UNSEATABLE_HEADER: usize = 7;
const UNSEATABLE_PLACED: usize = 7;
const UNSEATABLE_FLOATS: usize = 11;
const NO_OWNER: u32 = u32::MAX;
const TABLE_SEAM: u32 = 8;
const BOUNDS_MEET_SEAM: u32 = 9;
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

fn shift_of(floats: &[f64], from: &mut usize) -> Option<[f64; 3]> {
    let shift = <[f64; 3]>::try_from(floats.get(*from..from.checked_add(3)?)?).ok()?;
    *from += 3;
    Some(shift)
}

#[derive(Default)]
pub(crate) struct UnseatableStaging {
    check: UnseatableCheck,
    keys: Vec<f64>,
    key_starts: Vec<usize>,
    buckets: std::collections::HashMap<u64, Vec<usize>>,
    sections: Vec<FaceSection>,
    warmed: std::collections::HashMap<usize, Warmed>,
    copies: std::collections::HashMap<usize, usize>,
}

#[derive(Clone, Copy)]
struct Warmed {
    connectors: usize,
    floats: usize,
}

fn key_hash(key: &[f64]) -> u64 {
    key.iter().fold(0xcbf2_9ce4_8422_2325, |hash, value| {
        (hash ^ value.to_bits()).wrapping_mul(0x0000_0100_0000_01b3)
    }) & SHAPE_BUCKETS
}

impl UnseatableStaging {
    fn intern(&mut self, key: &[f64]) -> Option<usize> {
        let hash = key_hash(key);
        let found = self.buckets.get(&hash).and_then(|bucket| {
            bucket.iter().copied().find(|&k| {
                let end = self
                    .key_starts
                    .get(k + 1)
                    .copied()
                    .unwrap_or(self.keys.len());
                self.keys[self.key_starts[k]..end] == *key
            })
        });
        if found.is_some() {
            return found;
        }
        self.sections.clear();
        self.sections
            .extend(key[4..].as_chunks::<3>().0.iter().map(|s| FaceSection {
                code: s[0] as u8,
                size: s[1],
                length: s[2],
            }));
        let group = (key[2] != 0.0).then(|| (key[2] as i64).to_string());
        let shape = SnapShape::new(
            key[0] as u8,
            key[1] != 0.0,
            group.as_deref(),
            &self.sections,
        )
        .ok()?;
        self.buckets
            .entry(hash)
            .or_default()
            .push(self.key_starts.len());
        self.key_starts.push(self.keys.len());
        self.keys.extend_from_slice(key);
        Some(self.check.add_shape(shape))
    }

    fn stage(
        &mut self,
        floats: &[f64],
        from: &mut usize,
        count: usize,
        pose: VolumePose,
        shift: [f64; 3],
    ) -> Option<()> {
        for _ in 0..count {
            let head = floats.get(*from..from.checked_add(UNSEATABLE_FLOATS)?)?;
            let section_count = usize::try_from(head[10] as i64).ok()?;
            let end = (*from + UNSEATABLE_FLOATS).checked_add(section_count.checked_mul(3)?)?;
            let key = floats.get(*from + 7..end)?;
            let connector = ShapedConnector {
                gender: if head[0] != 0.0 {
                    Gender::Male
                } else {
                    Gender::Female
                },
                origin: [head[1], head[2], head[3]],
                axis: [head[4], head[5], head[6]],
                shape: 0,
            };
            let shape = self.intern(key)?;
            self.check
                .push(ShapedConnector { shape, ..connector }, pose, shift);
            *from = end;
        }
        Some(())
    }
}

fn unseatable_pose(words: &[u32]) -> Option<VolumePose> {
    crate::volumes::volume_pose(words[0] as i32, words[1] as i32, words[2] as i32, words[3])
}

impl State {
    fn reserve_unseatable(&mut self) {
        let staging = &mut self.unseatable_staging;
        let mut connectors = 0;
        let mut floats = 3;
        let mut models = 1;
        for warmed in staging.warmed.values() {
            connectors += warmed.connectors;
            floats += warmed.floats;
            models += 1;
        }
        for model in staging.copies.values() {
            if let Some(warmed) = staging.warmed.get(model) {
                connectors += warmed.connectors;
                floats += warmed.floats;
                models += 1;
            }
        }
        staging.check.reserve(connectors, models);
        let words = UNSEATABLE_HEADER + models * UNSEATABLE_PLACED;
        if self.floats.len() < floats {
            self.floats.resize(floats, 0.0);
        }
        if self.words.len() < words {
            self.words.resize(words, 0);
        }
    }

    fn unseatable_ledger(&mut self, op: u32, token: usize) -> i32 {
        match op {
            UNWARM_UNSEATABLE => {
                self.unseatable_staging.warmed.remove(&token);
            }
            COPY_UNSEATABLE => {
                let Some(&model) = self.words.first() else {
                    return BAD_CHECK_STAGING;
                };
                self.unseatable_staging.copies.insert(token, model as usize);
            }
            UNCOPY_UNSEATABLE => {
                self.unseatable_staging.copies.remove(&token);
            }
            _ => return BAD_CHECK_OP,
        }
        self.reserve_unseatable();
        1
    }

    fn unseatable(&mut self, warm: Option<usize>) -> i32 {
        let Some(header) = self.words.get(..UNSEATABLE_HEADER) else {
            return BAD_CHECK_STAGING;
        };
        let Some(held_pose) = unseatable_pose(header) else {
            return BAD_CHECK_POSE;
        };
        let placed_count = header[6] as usize;
        let Some(placed_words) = placed_count
            .checked_mul(UNSEATABLE_PLACED)
            .and_then(|n| n.checked_add(UNSEATABLE_HEADER))
            .and_then(|end| self.words.get(UNSEATABLE_HEADER..end))
        else {
            return BAD_CHECK_STAGING;
        };
        let staging = &mut self.unseatable_staging;
        staging.check.clear();
        let mut at = 0;
        let mut model = |owner: u32, pose: VolumePose, connectors: usize, sites: usize| {
            let Some(shift) = shift_of(&self.floats, &mut at) else {
                return BAD_CHECK_STAGING;
            };
            staging.check.begin_model(owner);
            if staging
                .stage(&self.floats, &mut at, connectors, pose, [0.0; 3])
                .is_none()
            {
                return BAD_CHECK_STAGING;
            }
            staging.check.connectors_done();
            if staging
                .stage(&self.floats, &mut at, sites, pose, shift)
                .is_none()
            {
                return BAD_CHECK_STAGING;
            }
            staging.check.sites_done();
            1
        };
        let held = model(0, held_pose, header[4] as usize, header[5] as usize);
        if held != 1 {
            return held;
        }
        for words in placed_words.as_chunks::<UNSEATABLE_PLACED>().0 {
            let Some(pose) = unseatable_pose(words) else {
                return BAD_CHECK_POSE;
            };
            let placed = model(words[4], pose, words[5] as usize, words[6] as usize);
            if placed != 1 {
                return placed;
            }
        }
        if let Some(token) = warm {
            staging.warmed.insert(
                token,
                Warmed {
                    connectors: header[4] as usize + header[5] as usize,
                    floats: at,
                },
            );
            self.reserve_unseatable();
        }
        let owner = self.unseatable_staging.check.owner();
        self.out.clear();
        self.out.reserve(CHECK_ANSWER_WORDS as usize);
        self.out.push(owner.unwrap_or(NO_OWNER));
        1
    }

    pub fn check(&mut self, op: u32, mates: usize) -> i32 {
        if op == UNSEATABLE || op == WARM_UNSEATABLE {
            return self.unseatable((op == WARM_UNSEATABLE).then_some(mates));
        }
        if matches!(op, UNWARM_UNSEATABLE | COPY_UNSEATABLE | UNCOPY_UNSEATABLE) {
            return self.unseatable_ledger(op, mates);
        }
        if op == BOUNDS_MEET_SEAM {
            return match brick_layout::table_seam::staged_bounds_meet_seam(&self.floats, mates) {
                Some(meets) => i32::from(meets),
                None => BAD_CHECK_STAGING,
            };
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn connector(male: bool, size: f64, axis: [f64; 3]) -> [f64; 14] {
        [
            f64::from(u8::from(male)),
            0.0,
            0.0,
            0.0,
            axis[0],
            axis[1],
            axis[2],
            0.0,
            0.0,
            0.0,
            1.0,
            f64::from(brick_connect::ROUND),
            size,
            8.0,
        ]
    }

    fn owner_of(held: [f64; 14], site: [f64; 14]) -> u32 {
        let mut state = State::new(None);
        state.words = vec![0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 9, 0, 1];
        state.floats = vec![0.0; 3];
        state.floats.extend_from_slice(&held);
        state.floats.extend_from_slice(&[0.0; 3]);
        state.floats.extend_from_slice(&site);
        assert_eq!(state.check(UNSEATABLE, 0), 1);
        state.out[0]
    }

    #[test]
    fn distinct_shapes_sharing_a_hash_bucket_stay_distinct() {
        let narrow = connector(false, 1.0, [0.0, 1.0, 0.0]);
        let wide = connector(
            true,
            2.0,
            [0.258_819_045_102_520_74, -0.965_925_826_289_068_3, 0.0],
        );
        assert_eq!(key_hash(&narrow[7..]), key_hash(&wide[7..]));
        assert_ne!(narrow[7..], wide[7..]);

        let same = connector(
            true,
            1.0,
            [0.258_819_045_102_520_74, -0.965_925_826_289_068_3, 0.0],
        );
        assert_eq!(owner_of(narrow, same), 9);
        assert_eq!(owner_of(narrow, wide), NO_OWNER);
    }
}
