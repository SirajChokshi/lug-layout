use brick_layout::carry::{CarryItem, CarryLayer, CarryLayers, LayerInput};
#[cfg(not(feature = "track"))]
use brick_layout::edit_checks::NoJoints;
use brick_layout::edit_checks::{EditChecks, EditError, EditWorlds, Joints};

use crate::state::State;
use crate::STATE;

pub const BAD_EDITS_STAGING: i32 = -160;
pub const UNKNOWN_EDITS_SOLVER: i32 = -161;
pub const UNKNOWN_EDITS_RESTS: i32 = -162;
pub const UNKNOWN_EDITS_BODIES: i32 = -163;
pub const BAD_EDITS_OP: i32 = -164;
pub const UNKNOWN_EDITS_PLACEMENT: i32 = -165;

const STRAND: u32 = 0;
const SUPPORT: u32 = 1;
const KEEPS: u32 = 2;
const HOLDERS: u32 = 3;
const PARTNERS: u32 = 4;
const CARRY: u32 = 5;
const HEADER_WORDS: usize = 4;

#[derive(Default)]
pub struct Edits {
    checks: EditChecks,
    ids: Vec<i32>,
    asked: Vec<(i32, bool)>,
    answer: Vec<i32>,
    words: Vec<u32>,
    holders: Vec<u32>,
}

struct Cursor<'a> {
    words: &'a [u32],
    at: usize,
}

impl Cursor<'_> {
    fn next(&mut self) -> Option<u32> {
        let word = *self.words.get(self.at)?;
        self.at += 1;
        Some(word)
    }

    fn take(&mut self, count: usize) -> Option<&[u32]> {
        let end = self.at.checked_add(count)?;
        let taken = self.words.get(self.at..end)?;
        self.at = end;
        Some(taken)
    }

    fn ids(&mut self, out: &mut Vec<i32>) -> Option<()> {
        let count = self.next()? as usize;
        out.clear();
        out.extend(self.take(count)?.iter().map(|&word| word as i32));
        Some(())
    }
}

fn carry_input(
    cursor: &mut Cursor<'_>,
    plugin: Option<&dyn CarryLayers>,
) -> Option<(Vec<CarryItem>, Vec<CarryLayer>)> {
    fn float(cursor: &mut Cursor<'_>) -> Option<f64> {
        let low = cursor.next()?;
        let high = cursor.next()?;
        Some(f64::from_bits(u64::from(low) | (u64::from(high) << 32)))
    }

    let layer_count = cursor.next()? as usize;
    let mut layers = Vec::new();
    for _ in 0..layer_count {
        let has_owner = cursor.next()?;
        let owner = cursor.next()? as i32;
        let connector_owner = match has_owner {
            0 => None,
            1 => Some(owner),
            _ => return None,
        };
        let bottom = float(cursor)?;
        let surface = float(cursor)?;
        let top = float(cursor)?;
        let level = float(cursor)?;
        let ring_count = cursor.next()? as usize;
        let mut rings = Vec::new();
        for _ in 0..ring_count {
            let points = cursor.next()? as usize;
            let words = points.checked_mul(4)?;
            if words > cursor.words.len().saturating_sub(cursor.at) {
                return None;
            }
            let mut ring = Vec::with_capacity(points * 2);
            for _ in 0..points * 2 {
                ring.push(float(cursor)?);
            }
            rings.push(ring);
        }
        layers.push(plugin?.layer(LayerInput {
            connector_owner,
            rings,
            bottom,
            surface,
            top,
            level,
        }));
    }
    let count = cursor.next()? as usize;
    let mut candidates = Vec::new();
    for _ in 0..count {
        let kind = cursor.next()?;
        let id = cursor.next()?;
        candidates.push(match kind {
            0 => CarryItem::Model(id as i32),
            1 if (id as usize) < layers.len() => CarryItem::Layer(id as usize),
            2 => CarryItem::Free,
            _ => return None,
        });
    }
    (cursor.at == cursor.words.len()).then_some((candidates, layers))
}

fn refusal(out: &mut Vec<u32>, error: EditError) -> i32 {
    match error {
        EditError::Solver(error) => crate::solver::report(out, error),
        EditError::Rest(error) => crate::rest::code(error),
        EditError::UnknownPlacement(_) => UNKNOWN_EDITS_PLACEMENT,
    }
}

impl State {
    pub fn edits(&mut self, op: u32, length: usize) -> i32 {
        let State {
            words,
            solvers,
            rests,
            volumes,
            support,
            edits,
            out,
            shapes,
            layout,
            #[cfg(feature = "track")]
            network,
            ..
        } = self;
        let Some(staged) = words.get(..length) else {
            return BAD_EDITS_STAGING;
        };
        let Some(&[solver, rest, bodies, registrations]) = staged.get(..HEADER_WORDS) else {
            return BAD_EDITS_STAGING;
        };
        let mut cursor = Cursor {
            words: staged,
            at: HEADER_WORDS,
        };
        #[cfg(feature = "track")]
        {
            for _ in 0..registrations {
                let Some(owner) = cursor.next() else {
                    return BAD_EDITS_STAGING;
                };
                let start = cursor.at;
                let Some(count) = cursor.next() else {
                    return BAD_EDITS_STAGING;
                };
                let Some(span) = (count as usize).checked_mul(crate::network::held_end_words())
                else {
                    return BAD_EDITS_STAGING;
                };
                if cursor.take(span).is_none() {
                    return BAD_EDITS_STAGING;
                }
                let Some(block) = staged.get(start..cursor.at) else {
                    return BAD_EDITS_STAGING;
                };
                if network.own_ends(owner, block).is_none() {
                    return BAD_EDITS_STAGING;
                }
            }
        }
        #[cfg(not(feature = "track"))]
        if registrations != 0 {
            return BAD_EDITS_STAGING;
        }
        let Some(solver) = solvers.get(solver) else {
            return UNKNOWN_EDITS_SOLVER;
        };
        let Some(rests) = rests.index_mut(rest) else {
            return UNKNOWN_EDITS_RESTS;
        };
        let Some(bodies) = volumes.world_mut(bodies) else {
            return UNKNOWN_EDITS_BODIES;
        };
        #[cfg(not(feature = "track"))]
        let mut none = NoJoints;
        #[cfg(feature = "track")]
        let generation = network.generation();
        #[cfg(not(feature = "track"))]
        let generation = 0;
        #[cfg(feature = "track")]
        let joints: &mut dyn Joints = network;
        #[cfg(not(feature = "track"))]
        let joints: &mut dyn Joints = &mut none;
        let mut worlds = EditWorlds {
            solver,
            rests,
            bodies,
            joints,
            shapes: shapes.all(),
        };
        out.clear();
        out.push(generation);
        let Edits {
            checks,
            ids,
            asked,
            answer,
            words: counts,
            holders,
        } = edits;
        let result = match op {
            STRAND => {
                if cursor.ids(ids).is_none() {
                    return BAD_EDITS_STAGING;
                }
                checks.strand(&mut worlds, ids, answer).map(|()| {
                    out.extend(answer.iter().map(|&owner| owner as u32));
                })
            }
            SUPPORT => {
                let Some(count) = cursor.next() else {
                    return BAD_EDITS_STAGING;
                };
                asked.clear();
                for _ in 0..count {
                    let (Some(owner), Some(anchored)) = (cursor.next(), cursor.next()) else {
                        return BAD_EDITS_STAGING;
                    };
                    asked.push((owner as i32, anchored != 0));
                }
                checks
                    .support(&mut worlds, support, asked, counts)
                    .map(|()| {
                        out.extend_from_slice(counts);
                    })
            }
            KEEPS => {
                let Some(count) = cursor.next() else {
                    return BAD_EDITS_STAGING;
                };
                for _ in 0..count {
                    let (Some(owner), Some(dx), Some(dz)) =
                        (cursor.next(), cursor.next(), cursor.next())
                    else {
                        return BAD_EDITS_STAGING;
                    };
                    match checks.keeps(&mut worlds, owner as i32, dx as i32, dz as i32) {
                        Ok(kept) => out.push(u32::from(kept)),
                        Err(error) => return refusal(out, error),
                    }
                }
                Ok(())
            }
            HOLDERS => {
                let Some(owner) = cursor.next() else {
                    return BAD_EDITS_STAGING;
                };
                let mut connections = 0;
                checks
                    .holders(&mut worlds, owner as i32, holders, &mut connections)
                    .map(|_| {
                        out.push(connections);
                        out.extend_from_slice(holders);
                    })
            }
            PARTNERS => {
                if cursor.ids(ids).is_none() {
                    return BAD_EDITS_STAGING;
                }
                checks.partners(&mut worlds, ids, answer).map(|()| {
                    out.extend(answer.iter().map(|&owner| owner as u32));
                })
            }
            CARRY => {
                let plugin = layout.as_ref().and_then(|layout| {
                    layout
                        .plugins()
                        .iter()
                        .find_map(|(_, plugin)| plugin.carry_layers())
                });
                let Some((candidates, layers)) = carry_input(&mut cursor, plugin) else {
                    return BAD_EDITS_STAGING;
                };
                brick_layout::carry::carried(checks, &mut worlds, &candidates, &layers).map(
                    |answer| {
                        out.extend(answer);
                    },
                )
            }
            _ => return BAD_EDITS_OP,
        };
        match result {
            Ok(()) => i32::try_from(out.len()).unwrap_or(i32::MAX),
            Err(error) => refusal(out, error),
        }
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_edits(op: u32, length: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.edits(op, length))
}
