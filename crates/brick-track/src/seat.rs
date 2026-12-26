use brick_layout::LatticePose;
use brick_math::zeta16::{compose_pose16, normalize_heading, rotate, Pose16, HALF_TURN, ZERO};

use crate::network::{HeldEnd, HeldTrack, TrackNetwork, WidePose, Window, NO_INSTANCE};

pub const STUD_SIXTEENTHS: i64 = 320;
const PLATE_SIXTEENTHS: i64 = 128;
const REAL_AXIS: usize = 0;
const QUARTER_AXIS: usize = 4;

#[derive(Debug, Clone, PartialEq)]
pub struct RecordedPiece {
    pub at: [i32; 3],
    pub heading: i64,
    pub frame: [i32; 2],
    pub connectors: Vec<Pose16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SeatOffset {
    pub x: i32,
    pub z: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrackSeat {
    pub offset: SeatOffset,
    pub pose: LatticePose,
    pub joins: u32,
}

#[derive(Debug, Clone)]
struct PlacedPiece {
    remainder: (i64, i64),
    plates: i32,
    ends: Vec<WidePose>,
}

fn split(sixteenth: i64) -> (i64, i64) {
    let cell = sixteenth.div_euclid(STUD_SIXTEENTHS);
    (cell, sixteenth.rem_euclid(STUD_SIXTEENTHS))
}

fn place(piece: &RecordedPiece) -> Option<PlacedPiece> {
    let underside = i64::from(piece.at[1]);
    if underside % PLATE_SIXTEENTHS != 0 {
        return None;
    }
    let plates = i32::try_from(underside / PLATE_SIXTEENTHS).ok()?;
    let mut frame = ZERO;
    frame[REAL_AXIS] = i64::from(piece.frame[0]);
    frame[QUARTER_AXIS] = i64::from(piece.frame[1]);
    let turned = rotate(&frame, piece.heading);
    if turned
        .iter()
        .enumerate()
        .any(|(k, c)| k != REAL_AXIS && k != QUARTER_AXIS && *c != 0)
    {
        return None;
    }
    let (cell_x, rest_x) = split(i64::from(piece.at[0]) - turned[REAL_AXIS]);
    let (cell_z, rest_z) = split(i64::from(piece.at[2]) - turned[QUARTER_AXIS]);
    let mut position = ZERO;
    position[REAL_AXIS] = cell_x;
    position[QUARTER_AXIS] = cell_z;
    let field = Pose16::new(position, piece.heading);
    let ends = piece
        .connectors
        .iter()
        .map(|connector| WidePose::of(&compose_pose16(&field, connector)))
        .collect();
    Some(PlacedPiece {
        remainder: (rest_x, rest_z),
        plates,
        ends,
    })
}

fn nearest_zero(remainder: i64) -> i32 {
    let seat = (STUD_SIXTEENTHS - remainder) % STUD_SIXTEENTHS;
    let seat = if seat > STUD_SIXTEENTHS / 2 {
        seat - STUD_SIXTEENTHS
    } else {
        seat
    };
    seat as i32
}

fn meet_inside(pieces: &[PlacedPiece], p: usize, e: usize) -> bool {
    let piece = &pieces[p];
    let own = piece.ends[e];
    let facing = normalize_heading(own.heading + HALF_TURN);
    pieces.iter().enumerate().any(|(q, other)| {
        q != p
            && other.plates == piece.plates
            && other.remainder == piece.remainder
            && other
                .ends
                .iter()
                .any(|end| end.position == own.position && normalize_heading(end.heading) == facing)
    })
}

pub struct ModelSeats {
    candidates: Vec<(SeatOffset, HeldTrack)>,
}

impl ModelSeats {
    pub fn of(pieces: &[RecordedPiece]) -> ModelSeats {
        let placed: Vec<PlacedPiece> = pieces.iter().filter_map(place).collect();
        let mut remainders: Vec<(i64, i64)> = Vec::new();
        for piece in &placed {
            if piece.remainder != (0, 0) && !remainders.contains(&piece.remainder) {
                remainders.push(piece.remainder);
            }
        }
        let candidates = remainders
            .into_iter()
            .filter_map(|remainder| {
                let mut held = Vec::new();
                for (p, piece) in placed.iter().enumerate() {
                    if piece.remainder != remainder {
                        continue;
                    }
                    for (e, end) in piece.ends.iter().enumerate() {
                        if meet_inside(&placed, p, e) {
                            continue;
                        }
                        held.push(HeldEnd {
                            pose: *end,
                            y_plates: piece.plates,
                            instance: NO_INSTANCE,
                        });
                    }
                }
                (!held.is_empty()).then(|| {
                    (
                        SeatOffset {
                            x: nearest_zero(remainder.0),
                            z: nearest_zero(remainder.1),
                        },
                        HeldTrack::new(&held),
                    )
                })
            })
            .collect();
        ModelSeats { candidates }
    }

    pub fn is_empty(&self) -> bool {
        self.candidates.is_empty()
    }

    pub fn offsets(&self) -> impl Iterator<Item = SeatOffset> + '_ {
        self.candidates.iter().map(|(offset, _)| *offset)
    }

    pub fn seat(&self, network: &TrackNetwork, window: Window) -> Option<TrackSeat> {
        let mut best: Option<TrackSeat> = None;
        let mut poses = Vec::new();
        let mut probes = crate::network::NetworkProbes::default();
        for (offset, held) in &self.candidates {
            poses.clear();
            network.propose(held, window, None, &mut poses, &mut probes);
            for pose in &poses {
                let joins = network.count(held, *pose, None);
                if joins == 0 {
                    continue;
                }
                let better = match best {
                    None => true,
                    Some(b) => {
                        joins > b.joins
                            || (joins == b.joins
                                && distance(*pose, window.pose) < distance(b.pose, window.pose))
                    }
                };
                if better {
                    best = Some(TrackSeat {
                        offset: *offset,
                        pose: *pose,
                        joins,
                    });
                }
            }
        }
        best
    }
}

fn distance(a: LatticePose, b: LatticePose) -> i64 {
    let dx = i64::from(a.x) - i64::from(b.x);
    let dz = i64::from(a.z) - i64::from(b.z);
    dx * dx + dz * dz
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::{EndPose, Member, WORLD_FRAME};
    use brick_layout::QuarterTurn;

    fn connector(x: i64, heading: i64) -> Pose16 {
        let mut position = ZERO;
        position[REAL_AXIS] = x;
        Pose16::new(position, heading)
    }

    fn straight_at(x_ldu: f64, z_ldu: f64) -> RecordedPiece {
        RecordedPiece {
            at: [(x_ldu * 16.0) as i32, 0, (z_ldu * 16.0) as i32],
            heading: 0,
            frame: [0, 0],
            connectors: vec![connector(-8, 8), connector(8, 0)],
        }
    }

    fn laid_west_of_origin() -> TrackNetwork {
        let mut network = TrackNetwork::new();
        let end = |x: i64, heading: i64| EndPose {
            pose: WidePose::of(&connector(x, heading)),
            y_plates: 0,
            frame: WORLD_FRAME,
        };
        network
            .insert(
                Member { owner: 1, piece: 0 },
                0,
                &[end(-32, 8), end(-16, 0)],
            )
            .unwrap();
        network
    }

    fn window() -> Window {
        Window {
            pose: LatticePose::new(0, 0, 0, QuarterTurn::R0),
            turns: 1,
            cells: 3,
        }
    }

    #[test]
    fn a_module_track_off_the_stud_grid_is_seated_by_its_exact_offset() {
        for (x, z, seat) in [
            (10.0, 0.0, (-160, 0)),
            (0.0, -4.0, (0, 64)),
            (7.5, 2.5, (-120, -40)),
        ] as [(f64, f64, (i32, i32)); 3]
        {
            let seats = ModelSeats::of(&[straight_at(-160.0 + x, z), straight_at(160.0 + x, z)]);
            let lone = ModelSeats::of(&[straight_at(-160.0 + x, z)]);
            assert_eq!(
                lone.seat(&laid_west_of_origin(), window()),
                seats.seat(&laid_west_of_origin(), window())
            );
            let found = seats.seat(&laid_west_of_origin(), window()).unwrap();
            let stud = STUD_SIXTEENTHS as i32;
            assert_eq!(found.offset.x.rem_euclid(stud), seat.0.rem_euclid(stud));
            assert_eq!(found.offset.z.rem_euclid(stud), seat.1.rem_euclid(stud));
            assert_eq!(found.joins, 1);
        }
    }

    #[test]
    fn a_module_track_on_the_stud_grid_needs_no_seat() {
        let seats = ModelSeats::of(&[straight_at(-160.0, 0.0), straight_at(160.0, 0.0)]);
        assert!(seats.is_empty());
        assert_eq!(seats.seat(&laid_west_of_origin(), window()), None);
    }

    #[test]
    fn no_open_layout_end_in_reach_offers_no_seat() {
        let seats = ModelSeats::of(&[straight_at(-150.0, 0.0), straight_at(170.0, 0.0)]);
        let far = Window {
            pose: LatticePose::new(4000, 4000, 0, QuarterTurn::R0),
            ..window()
        };
        assert_eq!(seats.seat(&laid_west_of_origin(), far), None);
        assert_eq!(seats.seat(&TrackNetwork::new(), window()), None);
    }
}
