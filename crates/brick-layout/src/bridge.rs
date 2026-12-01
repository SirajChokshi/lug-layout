use crate::face::Face;
use crate::ids::{ConnectorId, PartKey, PlacementId};
use crate::orientation::Orientation;
use crate::placed::{PlacedConnectors, PlacedFace, Region};
use crate::plugin::LayoutPlugin;
use crate::pose::LatticePose;
use crate::probes::Probes;
use crate::shapes::ShapeSet;
use crate::turn::QuarterTurn;
use crate::units::{PLATE_SIXTEENTHS, STUD_LDU, STUD_SIXTEENTHS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PartFrame {
    pub orientation: Orientation,
    pub offset: [i32; 3],
}

pub type Join = (PlacementId, ConnectorId);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Completion {
    pub part: PartKey,
    pub pose: LatticePose,
    pub frame: PartFrame,
    pub joins: [Join; 2],
    pub rank: [i32; 4],
}

impl Completion {
    pub fn at(
        part: PartKey,
        origin: [i32; 3],
        orientation: Orientation,
        joins: [Join; 2],
        rank: [i32; 4],
    ) -> Self {
        let [x, y, z] = origin;
        Self {
            part,
            pose: LatticePose::new(
                x.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
                z.div_euclid(STUD_SIXTEENTHS) * STUD_LDU,
                y.div_euclid(PLATE_SIXTEENTHS),
                QuarterTurn::R0,
            ),
            frame: PartFrame {
                orientation,
                offset: [
                    x.rem_euclid(STUD_SIXTEENTHS),
                    y.rem_euclid(PLATE_SIXTEENTHS),
                    z.rem_euclid(STUD_SIXTEENTHS),
                ],
            },
            joins,
            rank,
        }
    }

    pub fn origin(&self) -> [i32; 3] {
        let (x, y, z) = self.pose.origin_sixteenths();
        [
            x + self.frame.offset[0],
            y + self.frame.offset[1],
            z + self.frame.offset[2],
        ]
    }

    fn order(&self) -> ([i32; 4], PartKey, LatticePose, PartFrame, [Join; 2]) {
        (self.rank, self.part, self.pose, self.frame, self.joins)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct UnmetJoin {
    pub joins: [Join; 2],
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Proposals {
    pub completions: Vec<Completion>,
    pub unmet: Vec<UnmetJoin>,
}

impl Proposals {
    pub fn clear(&mut self) {
        self.completions.clear();
        self.unmet.clear();
    }

    pub fn settle(&mut self) {
        self.completions.sort_by_key(Completion::order);
        self.completions
            .dedup_by_key(|completion| completion.order());
        self.unmet.sort();
        self.unmet.dedup();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Clear,
    Blocked,
    Unchecked,
}

pub trait Collide {
    fn collides(&self, part: PartKey, pose: LatticePose, frame: PartFrame) -> Verdict;
}

pub trait Support {
    fn supports(&self, part: PartKey, pose: LatticePose, frame: PartFrame) -> Verdict;
}

pub struct Unchecked;

impl Collide for Unchecked {
    fn collides(&self, _part: PartKey, _pose: LatticePose, _frame: PartFrame) -> Verdict {
        Verdict::Unchecked
    }
}

impl Support for Unchecked {
    fn supports(&self, _part: PartKey, _pose: LatticePose, _frame: PartFrame) -> Verdict {
        Verdict::Unchecked
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HeldView<'a> {
    pub placement: PlacementId,
    pub part: PartKey,
    pub faces: &'a [Face],
    pub pose: LatticePose,
}

impl HeldView<'_> {
    pub fn posed(&self) -> impl Iterator<Item = PlacedFace> + '_ {
        self.faces
            .iter()
            .map(|face| PlacedFace::posed(self.placement, self.pose, face))
    }
}

pub struct WorldView<'a> {
    pub connectors: &'a PlacedConnectors,
    pub shapes: &'a ShapeSet,
    pub held: Option<HeldView<'a>>,
    pub collide: &'a dyn Collide,
    pub support: &'a dyn Support,
}

pub trait Bridge: LayoutPlugin {
    fn propose(
        &self,
        world: &WorldView<'_>,
        near: Region,
        out: &mut Proposals,
        probes: &mut Probes,
    );

    fn count(&self, world: &WorldView<'_>, near: Region, probes: &mut Probes) -> u32 {
        let mut out = Proposals::default();
        self.propose(world, near, &mut out, probes);
        u32::try_from(out.completions.len()).unwrap_or(u32::MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_every_origin_by_exactly_one_upright_stud_pose_and_an_offset_inside_its_cell() {
        let joins = [
            (PlacementId(1), ConnectorId(2)),
            (PlacementId(3), ConnectorId(4)),
        ];
        for x in (-700..700).step_by(7) {
            for y in (-300..300).step_by(11) {
                for z in [-641, -320, -1, 0, 159, 320, 959] {
                    let completion =
                        Completion::at(PartKey(5), [x, y, z], Orientation::IDENTITY, joins, [0; 4]);
                    assert_eq!(completion.origin(), [x, y, z]);
                    assert_eq!(completion.pose.turn, QuarterTurn::R0);
                    assert_eq!(completion.pose.x % STUD_LDU, 0);
                    assert_eq!(completion.pose.z % STUD_LDU, 0);
                    let [ox, oy, oz] = completion.frame.offset;
                    assert!(
                        (0..STUD_SIXTEENTHS).contains(&ox) && (0..STUD_SIXTEENTHS).contains(&oz)
                    );
                    assert!((0..PLATE_SIXTEENTHS).contains(&oy));
                }
            }
        }
    }

    #[test]
    fn orders_completions_by_rank_then_part_pose_and_frame_and_drops_repeats() {
        let joins = [
            (PlacementId(1), ConnectorId(2)),
            (PlacementId(3), ConnectorId(4)),
        ];
        let at = |part, x, rank| {
            Completion::at(PartKey(part), [x, 0, 0], Orientation::IDENTITY, joins, rank)
        };
        let mut proposals = Proposals {
            completions: vec![
                at(2, 0, [1, 0, 0, 0]),
                at(1, 320, [0, 5, 0, 0]),
                at(1, 0, [0, 5, 0, 0]),
                at(1, 0, [0, 5, 0, 0]),
            ],
            unmet: vec![UnmetJoin { joins }, UnmetJoin { joins }],
        };
        proposals.settle();
        assert_eq!(
            proposals.completions,
            [
                at(1, 0, [0, 5, 0, 0]),
                at(1, 320, [0, 5, 0, 0]),
                at(2, 0, [1, 0, 0, 0])
            ]
        );
        assert_eq!(proposals.unmet.len(), 1);
    }
}
