use brick_layout::LatticePose;
use brick_math::zeta16::{Pose16, Zeta16, COEFFICIENTS};
use brick_track::network::piece_end;
use brick_track::{
    EndPose, EndRef, HeldEnd, HeldTrack, Mate, Member, NetworkError, NetworkProbes, PieceEnd,
    TrackNetwork, Window,
};

use crate::state::{State, BAD_POSE};

pub const MEMBER_TWICE: i32 = -90;
pub const UNKNOWN_MEMBER: i32 = -91;
pub const BAD_NETWORK_STAGING: i32 = -92;
pub const NOTHING_HELD: i32 = -93;

pub(crate) const POSE_WORDS: usize = COEFFICIENTS + 1;
const PIECE_END_WORDS: usize = POSE_WORDS + 1;
const HELD_END_WORDS: usize = POSE_WORDS + 2;

pub struct Network {
    pub(crate) index: TrackNetwork,
    held: Option<HeldTrack>,
    held_ends: Vec<HeldEnd>,
    poses: Vec<LatticePose>,
    mates: Vec<Mate>,
    ends: Vec<EndRef>,
    piece_ends: Vec<EndPose>,
    pub(crate) probes: NetworkProbes,
}

impl Default for Network {
    fn default() -> Self {
        Network {
            index: TrackNetwork::new(),
            held: None,
            held_ends: Vec::new(),
            poses: Vec::new(),
            mates: Vec::new(),
            ends: Vec::new(),
            piece_ends: Vec::new(),
            probes: NetworkProbes::default(),
        }
    }
}

fn signed(word: u32) -> i32 {
    i32::from_ne_bytes(word.to_ne_bytes())
}

fn unsigned(value: i32) -> u32 {
    u32::from_ne_bytes(value.to_ne_bytes())
}

fn pose_of(words: &[u32]) -> Option<Pose16> {
    let block = words.get(..POSE_WORDS)?;
    let position: Zeta16 = std::array::from_fn(|k| i64::from(signed(block[k])));
    Some(Pose16::new(
        position,
        i64::from(signed(block[COEFFICIENTS])),
    ))
}

fn piece_ends_of(words: &[u32]) -> Option<(Pose16, Pose16, Vec<PieceEnd>)> {
    let owner = pose_of(words)?;
    let piece = pose_of(words.get(POSE_WORDS..)?)?;
    let count = *words.get(2 * POSE_WORDS)? as usize;
    let mut at = 2 * POSE_WORDS + 1;
    if count > (words.len() - at) / PIECE_END_WORDS {
        return None;
    }
    let mut ends = Vec::with_capacity(count);
    for _ in 0..count {
        let block = words.get(at..at + PIECE_END_WORDS)?;
        ends.push(PieceEnd {
            pose: pose_of(block)?,
            rise_plates: signed(block[POSE_WORDS]),
        });
        at += PIECE_END_WORDS;
    }
    Some((owner, piece, ends))
}

fn held_ends_into(words: &[u32], ends: &mut Vec<HeldEnd>) -> Option<()> {
    let count = *words.first()? as usize;
    let mut at = 1;
    if count > (words.len() - at) / HELD_END_WORDS {
        return None;
    }
    ends.clear();
    for _ in 0..count {
        let block = words.get(at..at + HELD_END_WORDS)?;
        ends.push(HeldEnd {
            pose: pose_of(block)?,
            y_plates: signed(block[POSE_WORDS]),
            instance: block[POSE_WORDS + 1],
        });
        at += HELD_END_WORDS;
    }
    Some(())
}

fn network_refusal(error: NetworkError) -> i32 {
    match error {
        NetworkError::MemberTwice(_) => MEMBER_TWICE,
        NetworkError::UnknownMember(_) => UNKNOWN_MEMBER,
    }
}

pub struct Insert {
    pub owner: u32,
    pub piece: u32,
    pub instance: u32,
    pub frame: u32,
    pub y_plates: i32,
    pub words: usize,
}

impl State {
    pub fn network_clear(&mut self) {
        self.network.index.clear();
        self.network.held = None;
    }

    pub fn network_insert(&mut self, insert: Insert) -> i32 {
        let Some((owner, piece, ends)) = self.words.get(..insert.words).and_then(piece_ends_of)
        else {
            return BAD_NETWORK_STAGING;
        };
        let network = &mut self.network;
        network.piece_ends.clear();
        network.piece_ends.extend(
            ends.iter()
                .map(|end| piece_end(&owner, &piece, end, insert.y_plates, insert.frame)),
        );
        match network.index.insert(
            Member {
                owner: insert.owner,
                piece: insert.piece,
            },
            insert.instance,
            &network.piece_ends,
        ) {
            Ok(()) => 0,
            Err(error) => network_refusal(error),
        }
    }

    pub fn network_remove(&mut self, owner: u32, piece: u32) -> i32 {
        match self.network.index.remove(Member { owner, piece }) {
            Ok(()) => 0,
            Err(error) => network_refusal(error),
        }
    }

    pub fn network_remove_owner(&mut self, owner: u32) -> i32 {
        i32::try_from(self.network.index.remove_owner(owner)).unwrap_or(i32::MAX)
    }

    pub fn network_hold(&mut self, words: usize) -> i32 {
        let network = &mut self.network;
        let staged = self.words.get(..words);
        if staged
            .and_then(|staged| held_ends_into(staged, &mut network.held_ends))
            .is_none()
        {
            return BAD_NETWORK_STAGING;
        }
        let held = network.held.get_or_insert_with(HeldTrack::default);
        held.hold(&network.held_ends);
        i32::try_from(held.len()).unwrap_or(i32::MAX)
    }

    pub fn network_propose(
        &mut self,
        pose: Option<LatticePose>,
        turns: u32,
        cells: i32,
        except: Option<u32>,
    ) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let Ok(turns) = u8::try_from(turns.min(4)) else {
            return BAD_POSE;
        };
        let network = &mut self.network;
        let Some(held) = network.held.as_ref() else {
            return NOTHING_HELD;
        };
        network.poses.clear();
        network.index.propose(
            held,
            Window { pose, turns, cells },
            except,
            &mut network.poses,
            &mut network.probes,
        );
        self.out.clear();
        for at in &network.poses {
            self.out.extend_from_slice(&[
                unsigned(at.x),
                unsigned(at.z),
                unsigned(at.y_plates),
                u32::from(at.turn.index()),
            ]);
        }
        i32::try_from(network.poses.len()).unwrap_or(i32::MAX)
    }

    pub fn network_count(&self, pose: Option<LatticePose>, except: Option<u32>) -> i32 {
        let (Some(pose), Some(held)) = (pose, self.network.held.as_ref()) else {
            return if pose.is_none() {
                BAD_POSE
            } else {
                NOTHING_HELD
            };
        };
        i32::try_from(self.network.index.count(held, pose, except)).unwrap_or(i32::MAX)
    }

    pub fn network_mates(&mut self, pose: Option<LatticePose>, except: Option<u32>) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        let network = &mut self.network;
        let Some(held) = network.held.as_ref() else {
            return NOTHING_HELD;
        };
        network.index.mates(held, pose, except, &mut network.mates);
        self.out.clear();
        for mate in &network.mates {
            self.out.extend_from_slice(&[
                mate.held_end,
                mate.owner,
                mate.held_instance,
                mate.instance,
            ]);
        }
        i32::try_from(network.mates.len()).unwrap_or(i32::MAX)
    }

    pub fn network_joins_part(
        &self,
        pose: Option<LatticePose>,
        except: Option<u32>,
        instance: u32,
        partner: u32,
        partner_instance: u32,
    ) -> i32 {
        let (Some(pose), Some(held)) = (pose, self.network.held.as_ref()) else {
            return if pose.is_none() {
                BAD_POSE
            } else {
                NOTHING_HELD
            };
        };
        i32::from(self.network.index.joins_part(
            held,
            pose,
            except,
            instance,
            partner,
            partner_instance,
        ))
    }

    pub fn network_open_ends(&mut self) -> i32 {
        let network = &mut self.network;
        network.index.open_ends(&mut network.ends);
        self.out.clear();
        for end in &network.ends {
            self.out
                .extend_from_slice(&[end.member.owner, end.member.piece, end.end]);
        }
        i32::try_from(network.ends.len()).unwrap_or(i32::MAX)
    }

    pub fn network_partner(&mut self, owner: u32, piece: u32, end: u32) -> i32 {
        self.out.clear();
        match self.network.index.partner(Member { owner, piece }, end) {
            Some(at) => {
                self.out
                    .extend_from_slice(&[at.member.owner, at.member.piece, at.end]);
                1
            }
            None => 0,
        }
    }

    pub fn network_point(&mut self, owner: u32, piece: u32, end: u32) -> i32 {
        let network = &mut self.network;
        network
            .index
            .point_holders(Member { owner, piece }, end, &mut network.ends);
        self.out.clear();
        for at in &network.ends {
            self.out
                .extend_from_slice(&[at.member.owner, at.member.piece, at.end]);
        }
        i32::try_from(network.ends.len()).unwrap_or(i32::MAX)
    }

    pub fn network_joins(&self) -> i32 {
        i32::try_from(self.network.index.joins()).unwrap_or(i32::MAX)
    }

    pub fn network_members(&self) -> i32 {
        i32::try_from(self.network.index.member_count()).unwrap_or(i32::MAX)
    }
}

pub fn except_owner(owner: u32, has: u32) -> Option<u32> {
    (has != 0).then_some(owner)
}
