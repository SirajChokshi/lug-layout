use brick_layout::solver::SeamJoins;
#[cfg(feature = "track")]
use brick_layout::units::STUD_LDU;
#[cfg(feature = "track")]
use brick_layout::LatticePose;
#[cfg(feature = "track")]
use lug_engine::track::{EndGap, MissSource, SeamEnd};

use crate::solver::{report, Aim, UNKNOWN};
use crate::state::{State, BAD_POSE};

pub const SEAM_WORDS: usize = 8;
const OWNER: usize = 0;
const MET: usize = 1;
const PLACES: usize = 2;
#[cfg(feature = "track")]
const JOINED: usize = 3;
#[cfg(feature = "track")]
const MISSED: usize = 4;
#[cfg(feature = "track")]
const ALONG: usize = 5;
#[cfg(feature = "track")]
const ASIDE: usize = 6;
#[cfg(feature = "track")]
const PLATES: usize = 7;
#[cfg(feature = "track")]
const PINNED_MISS: u32 = 1 << 31;
#[cfg(feature = "track")]
const MISSED_COUNT: u32 = !PINNED_MISS;

#[derive(Default)]
pub struct Seam {
    joins: Vec<SeamJoins>,
    #[cfg(feature = "track")]
    ends: Vec<SeamEnd>,
    #[cfg(feature = "track")]
    pinned: Vec<u32>,
    #[cfg(feature = "track")]
    nearest: Vec<EndGap>,
    rows: Vec<[u32; SEAM_WORDS]>,
}

impl Seam {
    #[cfg(feature = "track")]
    fn row_of(&mut self, owner: u32) -> usize {
        match self.rows.iter().position(|row| row[OWNER] == owner) {
            Some(at) => at,
            None => {
                let mut row = [0; SEAM_WORDS];
                row[OWNER] = owner;
                self.rows.push(row);
                self.rows.len() - 1
            }
        }
    }
}

impl State {
    pub fn solver_seam(
        &mut self,
        handle: u32,
        aim: Aim,
        except: Option<u32>,
        held_track: bool,
    ) -> i32 {
        let Some(pose) = aim.pose else {
            return BAD_POSE;
        };
        let Some(solver) = self.solvers.get(handle) else {
            return UNKNOWN;
        };
        let seam = &mut self.seam;
        let held_owner = except.map(|owner| owner as i32);
        if let Err(error) = solver.seam(aim.part, pose, held_owner, &mut seam.joins) {
            return report(&mut self.out, error);
        }
        seam.rows.clear();
        for joins in &seam.joins {
            let mut row = [0; SEAM_WORDS];
            row[OWNER] = joins.owner as u32;
            row[MET] = joins.met;
            row[PLACES] = joins.places;
            seam.rows.push(row);
        }
        #[cfg(feature = "track")]
        if held_track {
            self.seam_track(pose, except);
        }
        #[cfg(not(feature = "track"))]
        let _ = held_track;
        let seam = &mut self.seam;
        seam.rows.sort_unstable_by_key(|row| row[OWNER]);
        self.out.clear();
        for row in &seam.rows {
            self.out.extend_from_slice(row);
        }
        i32::try_from(seam.rows.len()).unwrap_or(i32::MAX)
    }

    #[cfg(feature = "track")]
    fn seam_track(&mut self, pose: LatticePose, except: Option<u32>) {
        let Some(held) = self.network.held.as_ref() else {
            return;
        };
        let seam = &mut self.seam;
        seam.pinned.clear();
        seam.pinned.extend(
            seam.joins
                .iter()
                .filter(|joins| joins.met > 0)
                .map(|joins| joins.owner as u32),
        );
        self.network
            .index
            .seam(held, pose, except, &seam.pinned, &mut seam.ends);
        seam.nearest.clear();
        for k in 0..seam.ends.len() {
            let SeamEnd {
                owner, gap, source, ..
            } = seam.ends[k];
            let at = seam.row_of(owner);
            seam.nearest.resize(seam.rows.len(), EndGap::default());
            let row = &mut seam.rows[at];
            let Some(gap) = gap else {
                row[JOINED] += 1;
                continue;
            };
            let missed = (row[MISSED] & MISSED_COUNT) + 1;
            row[MISSED] = (row[MISSED] & PINNED_MISS) | missed;
            if missed == 1 || gap.nearer_than(seam.nearest[at]) {
                seam.nearest[at] = gap;
                row[MISSED] = match source {
                    MissSource::Near => missed,
                    MissSource::Pinned => missed | PINNED_MISS,
                };
                row[ALONG] = ldu(gap.along);
                row[ASIDE] = ldu(gap.aside);
                row[PLATES] = gap.plates as u32;
            }
        }
    }
}

#[cfg(feature = "track")]
fn ldu(studs: i64) -> u32 {
    (studs * i64::from(STUD_LDU)) as u32
}
