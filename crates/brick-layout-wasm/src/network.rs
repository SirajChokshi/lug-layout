use brick_layout::LatticePose;
use brick_math::zeta16::{Pose16, Zeta16, COEFFICIENTS};
use lug_engine::track::network::{piece_end, Position, WidePose};
use lug_engine::track::{
    EndPose, EndRef, HeldEnd, HeldTrack, Mate, Member, ModelSeats, NetworkError, NetworkProbes,
    PieceEnd, RecordedPiece, TrackNetwork, Window, NO_INSTANCE,
};

use crate::state::{lattice_pose, State, BAD_POSE};
use crate::STATE;

pub const MEMBER_TWICE: i32 = -90;
pub const UNKNOWN_MEMBER: i32 = -91;
pub const BAD_NETWORK_STAGING: i32 = -92;
pub const NOTHING_HELD: i32 = -93;

const COEFFICIENT_WORDS: usize = 2;
pub(crate) const POSITION_WORDS: usize = COEFFICIENT_WORDS * COEFFICIENTS;
pub(crate) const POSE_WORDS: usize = POSITION_WORDS + 1;
const PIECE_END_WORDS: usize = POSE_WORDS + 1;
const HELD_END_WORDS: usize = POSE_WORDS + 2;
const AMONG_END_WORDS: usize = POSE_WORDS + 2;
const NOT_JOINED: u32 = u32::MAX;
const AMONG_OWNER: u32 = 0;

const SEAT_PIECE_WORDS: usize = 7;
const SEAT_OUT_WORDS: usize = 7;

fn recorded_pieces(words: &[u32]) -> Option<Vec<RecordedPiece>> {
    let count = *words.first()? as usize;
    let mut at = 1;
    let mut pieces = Vec::with_capacity(count.min(words.len()));
    for _ in 0..count {
        let head = words.get(at..at + SEAT_PIECE_WORDS)?;
        at += SEAT_PIECE_WORDS;
        let ends = head[6] as usize;
        let mut connectors = Vec::with_capacity(ends.min(words.len()));
        for _ in 0..ends {
            connectors.push(pose_of(words.get(at..)?)?);
            at += POSE_WORDS;
        }
        pieces.push(RecordedPiece {
            at: [signed(head[0]), signed(head[1]), signed(head[2])],
            heading: i64::from(signed(head[3])),
            frame: [signed(head[4]), signed(head[5])],
            connectors,
        });
    }
    Some(pieces)
}

pub struct Network {
    seats: ModelSeats,
    pub(crate) index: TrackNetwork,
    pub(crate) held: Option<HeldTrack>,
    held_ends: Vec<HeldEnd>,
    owned: std::collections::HashMap<u32, HeldTrack>,
    generation: u32,
    poses: Vec<LatticePose>,
    mates: Vec<Mate>,
    ends: Vec<EndRef>,
    piece_ends: Vec<EndPose>,
    among: TrackNetwork,
    pub(crate) probes: NetworkProbes,
}

impl Network {
    pub(crate) fn generation(&self) -> u32 {
        self.generation
    }

    pub(crate) fn own_ends(&mut self, owner: u32, words: &[u32]) -> Option<()> {
        held_ends_into(words, &mut self.held_ends)?;
        self.owned.insert(owner, HeldTrack::new(&self.held_ends));
        Some(())
    }
}

pub(crate) const fn held_end_words() -> usize {
    HELD_END_WORDS
}

impl brick_layout::edit_checks::Joints for Network {
    fn has_ends(&self, owner: i32) -> bool {
        self.owned
            .get(&unsigned(owner))
            .is_some_and(|held| !held.is_empty())
    }

    fn partners(&mut self, owner: i32, pose: LatticePose, out: &mut Vec<i32>) {
        out.clear();
        let Some(held) = self.owned.get(&unsigned(owner)) else {
            return;
        };
        self.index
            .mates(held, pose, Some(unsigned(owner)), &mut self.mates);
        out.extend(self.mates.iter().map(|mate| signed(mate.owner)));
    }
}

impl Default for Network {
    fn default() -> Self {
        Network {
            seats: ModelSeats::of(&[]),
            index: TrackNetwork::new(),
            held: None,
            held_ends: Vec::new(),
            owned: std::collections::HashMap::new(),
            generation: 0,
            poses: Vec::new(),
            mates: Vec::new(),
            ends: Vec::new(),
            piece_ends: Vec::new(),
            among: TrackNetwork::new(),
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

fn coefficient(low: u32, high: u32) -> i64 {
    i64::from_ne_bytes((u64::from(high) << 32 | u64::from(low)).to_ne_bytes())
}

fn zeta_of(words: &[u32]) -> Option<Zeta16> {
    let block = words.get(..POSITION_WORDS)?;
    Some(std::array::from_fn(|k| {
        coefficient(
            block[COEFFICIENT_WORDS * k],
            block[COEFFICIENT_WORDS * k + 1],
        )
    }))
}

pub(crate) fn position_of(words: &[u32]) -> Option<Position> {
    Some(zeta_of(words)?.map(i128::from))
}

pub(crate) fn pose_of(words: &[u32]) -> Option<Pose16> {
    let heading = *words.get(POSITION_WORDS)?;
    Some(Pose16::new(zeta_of(words)?, i64::from(signed(heading))))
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
            pose: WidePose::of(&pose_of(block)?),
            y_plates: signed(block[POSE_WORDS]),
            instance: block[POSE_WORDS + 1],
        });
        at += HELD_END_WORDS;
    }
    Some(())
}

fn among_ends_into(words: &[u32], ends: &mut Vec<EndPose>) -> Option<()> {
    let count = *words.first()? as usize;
    let mut at = 1;
    if count > (words.len() - at) / AMONG_END_WORDS {
        return None;
    }
    ends.clear();
    for _ in 0..count {
        let block = words.get(at..at + AMONG_END_WORDS)?;
        ends.push(EndPose {
            pose: WidePose::of(&pose_of(block)?),
            y_plates: signed(block[POSE_WORDS]),
            frame: block[POSE_WORDS + 1],
        });
        at += AMONG_END_WORDS;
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
    pub x: i32,
    pub z: i32,
    pub rot: u32,
    pub owned: bool,
}

impl State {
    pub fn network_clear(&mut self) {
        self.network.index.clear();
        self.network.held = None;
        self.network.owned.clear();
        self.network.generation = self.network.generation.wrapping_add(1);
    }

    pub fn network_insert(&mut self, insert: Insert) -> i32 {
        let Some((mut owner, piece, ends)) = self.words.get(..insert.words).and_then(piece_ends_of)
        else {
            return BAD_NETWORK_STAGING;
        };
        if insert.owned {
            let Some(turn) = brick_layout::QuarterTurn::from_index(insert.rot as u8) else {
                return BAD_NETWORK_STAGING;
            };
            let Some(frame) = lug_engine::track::network::lattice_frame(LatticePose::new(
                insert.x,
                insert.z,
                insert.y_plates,
                turn,
            )) else {
                return BAD_NETWORK_STAGING;
            };
            owner = frame;
        }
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

    pub fn network_seat_model(&mut self, words: usize) -> i32 {
        let Some(pieces) = self.words.get(..words).and_then(recorded_pieces) else {
            return BAD_NETWORK_STAGING;
        };
        self.network.seats = ModelSeats::of(&pieces);
        self.out.clear();
        for offset in self.network.seats.offsets() {
            self.out
                .extend_from_slice(&[unsigned(offset.x), unsigned(offset.z)]);
        }
        i32::try_from(self.out.len() / 2).unwrap_or(i32::MAX)
    }

    pub fn network_seat(&mut self, pose: Option<LatticePose>, cells: i32) -> i32 {
        let Some(pose) = pose else {
            return BAD_POSE;
        };
        self.out.clear();
        let network = &self.network;
        let window = Window {
            pose,
            turns: 1,
            cells: cells.max(0),
        };
        match network.seats.seat(&network.index, window) {
            Some(seat) => {
                self.out.extend_from_slice(&[
                    unsigned(seat.offset.x),
                    unsigned(seat.offset.z),
                    seat.joins,
                    unsigned(seat.pose.x),
                    unsigned(seat.pose.z),
                    unsigned(seat.pose.y_plates),
                    u32::from(seat.pose.turn.index()),
                ]);
                debug_assert_eq!(self.out.len(), SEAT_OUT_WORDS);
                1
            }
            None => 0,
        }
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

    pub fn network_among(&mut self, words: usize) -> i32 {
        let network = &mut self.network;
        if self
            .words
            .get(..words)
            .and_then(|staged| among_ends_into(staged, &mut network.piece_ends))
            .is_none()
        {
            return BAD_NETWORK_STAGING;
        }
        network.among.clear();
        for (piece, end) in (0u32..).zip(&network.piece_ends) {
            let member = Member {
                owner: AMONG_OWNER,
                piece,
            };
            if let Err(error) = network
                .among
                .insert(member, NO_INSTANCE, std::slice::from_ref(end))
            {
                return network_refusal(error);
            }
        }
        self.out.clear();
        for (piece, _) in (0u32..).zip(&network.piece_ends) {
            let member = Member {
                owner: AMONG_OWNER,
                piece,
            };
            let partner = network
                .among
                .partner(member, 0)
                .map_or(NOT_JOINED, |at| at.member.piece);
            network.among.point_holders(member, 0, &mut network.ends);
            let point = network
                .ends
                .iter()
                .map(|at| at.member.piece)
                .min()
                .unwrap_or(piece);
            self.out.extend_from_slice(&[partner, point]);
        }
        i32::try_from(network.piece_ends.len()).unwrap_or(i32::MAX)
    }
}

pub fn except_owner(owner: u32, has: u32) -> Option<u32> {
    (has != 0).then_some(owner)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_seat_model(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.network_seat_model(words))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_seat(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    cells: i32,
) -> i32 {
    STATE.with_borrow_mut(|state| state.network_seat(lattice_pose(x, z, y_plates, turn), cells))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_clear() {
    STATE.with_borrow_mut(State::network_clear);
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_insert(
    owner: u32,
    piece: u32,
    instance: u32,
    frame: u32,
    y_plates: i32,
    words: usize,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_insert(Insert {
            owner,
            piece,
            instance,
            frame,
            y_plates,
            words,
            x: 0,
            z: 0,
            rot: 0,
            owned: false,
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_insert_owned(
    owner: u32,
    piece: u32,
    instance: u32,
    frame: u32,
    y_plates: i32,
    words: usize,
    x: i32,
    z: i32,
    rot: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_insert(Insert {
            owner,
            piece,
            instance,
            frame,
            y_plates,
            x,
            z,
            rot,
            owned: true,
            words,
        })
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_remove(owner: u32, piece: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_remove(owner, piece))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_remove_owner(owner: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_remove_owner(owner))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_hold(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.network_hold(words))
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_network_propose(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    turns: u32,
    cells: i32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_propose(
            lattice_pose(x, z, y_plates, turn),
            turns,
            cells,
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_count(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow(|state| {
        state.network_count(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_mates(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
) -> i32 {
    STATE.with_borrow_mut(|state| {
        state.network_mates(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
        )
    })
}

#[allow(unsafe_code, clippy::too_many_arguments)]
#[no_mangle]
pub extern "C" fn brr_layout_network_joins_part(
    x: i32,
    z: i32,
    y_plates: i32,
    turn: u32,
    except: u32,
    has_except: u32,
    instance: u32,
    partner: u32,
    partner_instance: u32,
) -> i32 {
    STATE.with_borrow(|state| {
        state.network_joins_part(
            lattice_pose(x, z, y_plates, turn),
            except_owner(except, has_except),
            instance,
            partner,
            partner_instance,
        )
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_open_ends() -> i32 {
    STATE.with_borrow_mut(State::network_open_ends)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_partner(owner: u32, piece: u32, end: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_partner(owner, piece, end))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_point(owner: u32, piece: u32, end: u32) -> i32 {
    STATE.with_borrow_mut(|state| state.network_point(owner, piece, end))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_joins() -> i32 {
    STATE.with_borrow(State::network_joins)
}
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_members() -> i32 {
    STATE.with_borrow(State::network_members)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn brr_layout_network_among(words: usize) -> i32 {
    STATE.with_borrow_mut(|state| state.network_among(words))
}

#[cfg(test)]
mod tests {
    use super::*;

    const STRAIGHT_HALF_STUDS: i64 = 8;
    const HALF_TURN: i64 = 8;
    const WIDE: i64 = 1 << 40;

    fn pose_words(position: [i64; COEFFICIENTS], heading: i64) -> Vec<u32> {
        let mut words: Vec<u32> = position
            .iter()
            .flat_map(|&c| {
                let bits = u64::from_ne_bytes(c.to_ne_bytes());
                [bits as u32, (bits >> 32) as u32]
            })
            .collect();
        words.push(u32::from_ne_bytes(
            i32::try_from(heading).unwrap().to_ne_bytes(),
        ));
        words
    }

    fn along(x: i64) -> [i64; COEFFICIENTS] {
        [x, 0, 0, 0, 0, 0, 0, 0]
    }

    fn straight_at(x: i64) -> Vec<u32> {
        let mut words = pose_words(along(0), 0);
        words.extend(pose_words(along(x), 0));
        words.push(2);
        for (end, heading) in [(-STRAIGHT_HALF_STUDS, HALF_TURN), (STRAIGHT_HALF_STUDS, 0)] {
            words.extend(pose_words(along(end), heading));
            words.push(0);
        }
        words
    }

    fn staged(state: &mut State, words: &[u32]) -> usize {
        state.words(words.len());
        state.words[..words.len()].copy_from_slice(words);
        words.len()
    }

    fn insert(state: &mut State, piece: u32, words: &[u32]) -> i32 {
        let words = staged(state, words);
        state.network_insert(Insert {
            owner: 1,
            piece,
            instance: 0,
            frame: 0,
            y_plates: 0,
            words,
            x: 0,
            z: 0,
            rot: 0,
            owned: false,
        })
    }

    #[test]
    fn joins_straights_staged_with_coefficients_past_32_bits_and_leaves_their_far_ends_open() {
        let mut state = State::new(None);
        state.network_clear();

        assert_eq!(insert(&mut state, 0, &straight_at(WIDE)), 0);
        assert_eq!(
            insert(&mut state, 1, &straight_at(WIDE + 2 * STRAIGHT_HALF_STUDS)),
            0
        );
        assert_eq!(state.network_joins(), 1);
        assert_eq!(state.network_open_ends(), 2);
        assert_eq!(state.network_partner(1, 0, 1), 1);
        assert_eq!(state.out, [1, 1, 0]);
    }

    #[test]
    fn answers_each_staged_end_its_partner_and_the_first_end_at_its_point_by_the_one_join_rule() {
        let mut state = State::new(None);
        let mut words = vec![5];
        for (x, heading) in [
            (WIDE, 0),
            (WIDE, HALF_TURN),
            (WIDE, HALF_TURN),
            (-WIDE, 0),
            (-WIDE, HALF_TURN),
        ] {
            words.extend(pose_words(along(x), heading));
            words.extend([0, 0]);
        }
        let staged = staged(&mut state, &words);

        assert_eq!(state.network_among(staged), 5);
        assert_eq!(
            state.out,
            [NOT_JOINED, 0, NOT_JOINED, 0, NOT_JOINED, 0, 4, 3, 3, 3]
        );
        assert_eq!(state.network_among(staged - 1), BAD_NETWORK_STAGING);
    }
}
