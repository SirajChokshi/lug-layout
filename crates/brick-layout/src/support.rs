use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use crate::ids::PlacementId;
use crate::rest::RestFaces;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SupportVerdict {
    Held = 0,
    NotHeld = 1,
    HeldByUnheld = 2,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Anchor {
    #[default]
    None,
    Standing,
    Assumed,
}

impl From<bool> for Anchor {
    fn from(standing: bool) -> Self {
        if standing {
            Anchor::Standing
        } else {
            Anchor::None
        }
    }
}

#[derive(Clone, Debug)]
pub struct LooseNode<'a> {
    pub node: u32,
    pub holders: Cow<'a, [u32]>,
}

#[derive(Default)]
struct Node {
    anchor: Anchor,
    holders: Vec<u32>,
    stands_on: Vec<u32>,
    verdict: Option<SupportVerdict>,
}

impl Node {
    fn supporters(&self) -> impl Iterator<Item = &u32> {
        self.holders.iter().chain(&self.stands_on)
    }
}

#[derive(Default)]
pub struct SupportChains {
    nodes: HashMap<u32, Node>,
    holdees: HashMap<u32, Vec<u32>>,
    standers: HashMap<u32, Vec<u32>>,
    touched: Vec<u32>,
    reach: HashSet<u32>,
    held: HashSet<u32>,
    pending: Vec<u32>,
}

impl SupportChains {
    pub fn set(&mut self, node: u32, anchor: impl Into<Anchor>, holders: &[u32]) {
        self.set_standing_on(node, anchor, holders, &[]);
    }

    pub fn set_standing_on(
        &mut self,
        node: u32,
        anchor: impl Into<Anchor>,
        holders: &[u32],
        stands_on: &[u32],
    ) {
        let anchor = anchor.into();
        let record = self.nodes.entry(node).or_default();
        if record.verdict.is_some()
            && record.anchor == anchor
            && same_links(node, &record.holders, holders)
            && same_links(node, &record.stands_on, stands_on)
        {
            return;
        }
        record.anchor = anchor;
        relink(&mut self.holdees, node, &mut record.holders, holders);
        relink(&mut self.standers, node, &mut record.stands_on, stands_on);
        self.touched.push(node);
    }

    pub fn remove(&mut self, node: u32) {
        let Some(record) = self.nodes.remove(&node) else {
            return;
        };
        for holder in record.holders {
            drop_holdee(&mut self.holdees, holder, node);
        }
        for under in record.stands_on {
            drop_holdee(&mut self.standers, under, node);
        }
        for links in [&self.holdees, &self.standers] {
            self.touched.extend(links.get(&node).into_iter().flatten());
        }
    }

    pub fn clear(&mut self) {
        self.nodes.clear();
        self.holdees.clear();
        self.standers.clear();
        self.touched.clear();
    }

    pub fn holdees(&self, node: u32) -> &[u32] {
        self.holdees.get(&node).map_or(&[], Vec::as_slice)
    }

    pub fn supported_by(&self, node: u32) -> impl Iterator<Item = u32> + '_ {
        [&self.holdees, &self.standers]
            .into_iter()
            .filter_map(move |links| links.get(&node))
            .flatten()
            .copied()
    }

    pub fn settle(&mut self, out: &mut Vec<u32>) {
        out.clear();
        self.reach.clear();
        self.held.clear();
        self.pending.clear();
        self.pending.append(&mut self.touched);
        while let Some(node) = self.pending.pop() {
            if !self.nodes.contains_key(&node) || !self.reach.insert(node) {
                continue;
            }
            for links in [&self.holdees, &self.standers] {
                self.pending.extend(links.get(&node).into_iter().flatten());
            }
        }
        for &node in &self.reach {
            let record = &self.nodes[&node];
            let rooted = record.anchor != Anchor::None
                || record.supporters().any(|holder| {
                    !self.reach.contains(holder)
                        && self
                            .nodes
                            .get(holder)
                            .is_none_or(|outside| outside.verdict == Some(SupportVerdict::Held))
                });
            if rooted && self.held.insert(node) {
                self.pending.push(node);
            }
        }
        while let Some(node) = self.pending.pop() {
            for links in [&self.holdees, &self.standers] {
                for &holdee in links.get(&node).into_iter().flatten() {
                    if self.reach.contains(&holdee) && self.held.insert(holdee) {
                        self.pending.push(holdee);
                    }
                }
            }
        }
        for &node in &self.reach {
            let Some(record) = self.nodes.get_mut(&node) else {
                continue;
            };
            let support = if self.held.contains(&node) {
                SupportVerdict::Held
            } else if record.supporters().next().is_none() {
                SupportVerdict::NotHeld
            } else {
                SupportVerdict::HeldByUnheld
            };
            if record.verdict == Some(support) {
                continue;
            }
            record.verdict = Some(support);
            out.push(node);
            out.push(support as u32);
        }
    }

    pub fn riders(
        &self,
        moving: &[u32],
        staying: &[u32],
        loose: &[LooseNode<'_>],
        rests: &mut RestFaces,
        out: &mut Vec<u32>,
    ) {
        out.clear();
        let moving: HashSet<u32> = moving.iter().copied().collect();
        let staying: HashSet<u32> = staying.iter().copied().collect();
        let mut loose_holders: HashMap<u32, &[u32]> = HashMap::new();
        let mut loose_held: HashMap<u32, Vec<u32>> = HashMap::new();
        for entry in loose {
            loose_holders.insert(entry.node, entry.holders.as_ref());
            for &holder in entry.holders.iter() {
                loose_held.entry(holder).or_default().push(entry.node);
            }
        }
        let holdees = |node: u32| {
            self.holdees(node)
                .iter()
                .chain(loose_held.get(&node).into_iter().flatten())
                .copied()
        };
        let holders = |node: u32| match loose_holders.get(&node) {
            Some(&holders) => holders,
            None => self
                .nodes
                .get(&node)
                .map_or(&[][..], |record| record.holders.as_slice()),
        };
        let movable = |node: u32| {
            !moving.contains(&node)
                && !staying.contains(&node)
                && (loose_holders.contains_key(&node)
                    || self
                        .nodes
                        .get(&node)
                        .is_some_and(|record| record.anchor != Anchor::Standing))
        };
        let mut riding: HashSet<u32> = HashSet::new();
        let mut pending: Vec<u32> = moving.iter().copied().collect();
        let mut resting: Vec<PlacementId> = Vec::new();
        while let Some(node) = pending.pop() {
            rests.resting_on(PlacementId(node), &mut resting);
            for above in holdees(node).chain(resting.iter().map(|placement| placement.0)) {
                if movable(above) && riding.insert(above) {
                    pending.push(above);
                }
            }
        }
        let mut held: Vec<u32> = riding
            .iter()
            .copied()
            .filter(|&node| {
                holders(node)
                    .iter()
                    .any(|holder| !moving.contains(holder) && !riding.contains(holder))
            })
            .collect();
        for node in &held {
            riding.remove(node);
        }
        loop {
            while let Some(node) = held.pop() {
                for above in holdees(node) {
                    if riding.remove(&above) {
                        held.push(above);
                    }
                }
            }
            held.extend(riding.iter().copied().filter(|&node| {
                rests.rests_among(PlacementId(node), |owner| {
                    !moving.contains(&owner.0) && !riding.contains(&owner.0)
                })
            }));
            if held.is_empty() {
                break;
            }
            for node in &held {
                riding.remove(node);
            }
        }
        out.extend(riding);
        out.sort_unstable();
    }
}

fn same_links(node: u32, kept: &[u32], asked: &[u32]) -> bool {
    asked.iter().all(|h| *h == node || kept.contains(h)) && kept.iter().all(|h| asked.contains(h))
}

fn relink(links: &mut HashMap<u32, Vec<u32>>, node: u32, kept: &mut Vec<u32>, asked: &[u32]) {
    for holder in std::mem::take(kept) {
        drop_holdee(links, holder, node);
    }
    for &holder in asked {
        if holder == node || kept.contains(&holder) {
            continue;
        }
        kept.push(holder);
        links.entry(holder).or_default().push(node);
    }
}

fn drop_holdee(holdees: &mut HashMap<u32, Vec<u32>>, holder: u32, node: u32) {
    if let Some(held) = holdees.get_mut(&holder) {
        held.retain(|&n| n != node);
        if held.is_empty() {
            holdees.remove(&holder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Anchor, LooseNode, SupportChains, SupportVerdict};
    use crate::rest::{Block, FlatTop, RestFaces};
    use crate::units::{PLATE_SIXTEENTHS, STUD_SIXTEENTHS};
    use crate::{LatticePose, PartKey, PlacementId, QuarterTurn};
    use std::borrow::Cow;
    use std::collections::{HashMap, HashSet};

    fn settled(chains: &mut SupportChains) -> Vec<(u32, SupportVerdict)> {
        let mut out = Vec::new();
        chains.settle(&mut out);
        let mut pairs: Vec<(u32, SupportVerdict)> = out
            .chunks(2)
            .map(|pair| {
                let support = match pair[1] {
                    0 => SupportVerdict::Held,
                    1 => SupportVerdict::NotHeld,
                    _ => SupportVerdict::HeldByUnheld,
                };
                (pair[0], support)
            })
            .collect();
        pairs.sort_by_key(|&(node, _)| node);
        pairs
    }

    #[test]
    fn a_pair_holding_each_other_with_nothing_under_it_is_held_by_unheld_until_one_stands() {
        let mut chains = SupportChains::default();
        chains.set(1, false, &[2]);
        chains.set(2, false, &[1]);
        assert_eq!(
            settled(&mut chains),
            [
                (1, SupportVerdict::HeldByUnheld),
                (2, SupportVerdict::HeldByUnheld)
            ]
        );
        chains.set(1, true, &[]);
        assert_eq!(
            settled(&mut chains),
            [(1, SupportVerdict::Held), (2, SupportVerdict::Held)]
        );
    }

    #[test]
    fn a_stack_on_a_model_nothing_holds_is_held_by_unheld_and_its_base_not_held() {
        let mut chains = SupportChains::default();
        chains.set(1, false, &[]);
        chains.set(2, false, &[1]);
        chains.set(3, false, &[2]);
        assert_eq!(
            settled(&mut chains),
            [
                (1, SupportVerdict::NotHeld),
                (2, SupportVerdict::HeldByUnheld),
                (3, SupportVerdict::HeldByUnheld)
            ]
        );
    }

    #[test]
    fn removing_the_model_that_reaches_the_table_leaves_its_holders_to_be_read_again() {
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, false, &[1]);
        chains.set(3, false, &[2]);
        assert_eq!(
            settled(&mut chains),
            [
                (1, SupportVerdict::Held),
                (2, SupportVerdict::Held),
                (3, SupportVerdict::Held)
            ]
        );
        chains.remove(1);
        assert_eq!(settled(&mut chains), []);
        chains.set(2, false, &[]);
        assert_eq!(
            settled(&mut chains),
            [
                (2, SupportVerdict::NotHeld),
                (3, SupportVerdict::HeldByUnheld)
            ]
        );
        assert_eq!(chains.holdees(2), [3]);
    }

    #[test]
    fn placing_one_model_on_a_baseplate_holding_many_settles_only_that_model() {
        let mut chains = SupportChains::default();
        chains.set(0, true, &[]);
        for model in 1..=1000 {
            chains.set(model, false, &[0]);
        }
        assert_eq!(settled(&mut chains).len(), 1001);
        chains.set(1001, false, &[0]);
        assert_eq!(settled(&mut chains), [(1001, SupportVerdict::Held)]);
    }

    #[test]
    fn rewriting_a_baseplate_unchanged_does_not_walk_what_it_holds() {
        let mut chains = SupportChains::default();
        chains.set(0, true, &[]);
        for model in 1..=1000 {
            chains.set(model, false, &[0]);
        }
        settled(&mut chains);
        chains.set(0, true, &[]);
        chains.set(1001, false, &[0]);
        let mut out = Vec::new();
        chains.settle(&mut out);
        assert_eq!(chains.reach.len(), 1);
        assert_eq!(out, [1001, SupportVerdict::Held as u32]);
    }

    fn full(nodes: &HashMap<u32, (bool, Vec<u32>)>) -> HashMap<u32, SupportVerdict> {
        let mut held: HashSet<u32> = HashSet::new();
        loop {
            let before = held.len();
            for (&node, (anchored, holders)) in nodes {
                if *anchored
                    || holders
                        .iter()
                        .any(|h| !nodes.contains_key(h) || held.contains(h))
                {
                    held.insert(node);
                }
            }
            if held.len() == before {
                break;
            }
        }
        nodes
            .iter()
            .map(|(&node, (_, holders))| {
                let verdict = if held.contains(&node) {
                    SupportVerdict::Held
                } else if holders.is_empty() {
                    SupportVerdict::NotHeld
                } else {
                    SupportVerdict::HeldByUnheld
                };
                (node, verdict)
            })
            .collect()
    }

    #[test]
    fn settling_only_what_an_edit_reaches_gives_the_verdicts_of_a_full_walk() {
        let mut chains = SupportChains::default();
        let mut model: HashMap<u32, (bool, Vec<u32>)> = HashMap::new();
        let mut kept: HashMap<u32, SupportVerdict> = HashMap::new();
        let mut seed: u32 = 12345;
        let mut next = |bound: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (seed >> 16) % bound
        };
        for _ in 0..4000 {
            let node = next(40);
            if next(5) == 0 {
                chains.remove(node);
                model.remove(&node);
                kept.remove(&node);
            } else {
                let anchored = next(6) == 0;
                let holders: Vec<u32> = (0..next(3)).map(|_| next(40)).collect();
                let (clipped, stood_on) = holders.split_at(next(3) as usize % (holders.len() + 1));
                chains.set_standing_on(node, anchored, clipped, stood_on);
                let mut unique: Vec<u32> = Vec::new();
                for h in holders {
                    if h != node && !unique.contains(&h) {
                        unique.push(h);
                    }
                }
                model.insert(node, (anchored, unique));
            }
            let mut out = Vec::new();
            chains.settle(&mut out);
            for pair in out.chunks(2) {
                let verdict = match pair[1] {
                    0 => SupportVerdict::Held,
                    1 => SupportVerdict::NotHeld,
                    _ => SupportVerdict::HeldByUnheld,
                };
                kept.insert(pair[0], verdict);
            }
            assert_eq!(kept, full(&model));
        }
    }

    fn riders(
        chains: &SupportChains,
        rests: &mut RestFaces,
        moving: &[u32],
        staying: &[u32],
        loose: &[LooseNode<'_>],
    ) -> Vec<u32> {
        let mut out = Vec::new();
        chains.riders(moving, staying, loose, rests, &mut out);
        out
    }

    #[test]
    fn what_only_the_moving_model_holds_rides_with_everything_standing_on_it() {
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, true, &[]);
        chains.set(3, false, &[1]);
        chains.set(4, false, &[3, 5]);
        chains.set(5, false, &[4]);
        chains.set(6, false, &[1, 2]);
        chains.set(7, false, &[6]);
        chains.set(8, true, &[]);
        let rests = &mut RestFaces::default();
        assert_eq!(riders(&chains, rests, &[1], &[], &[]), [3, 4, 5]);
        assert_eq!(riders(&chains, rests, &[1, 2], &[], &[]), [3, 4, 5, 6, 7]);
        assert_eq!(riders(&chains, rests, &[3], &[], &[]), [4, 5]);
        assert_eq!(riders(&chains, rests, &[8], &[], &[]), []);
    }

    #[test]
    fn what_stands_on_a_model_that_must_stay_stays_with_it() {
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, false, &[1]);
        chains.set(3, false, &[2]);
        chains.set(4, false, &[1]);
        let rests = &mut RestFaces::default();
        assert_eq!(riders(&chains, rests, &[1], &[2], &[]), [4]);
    }

    #[test]
    fn a_loose_piece_rides_with_its_holders_and_takes_what_stands_on_it() {
        const PIECE: u32 = u32::MAX - 4;
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, true, &[]);
        chains.set(3, Anchor::Assumed, &[PIECE]);
        let rests = &mut RestFaces::default();
        let on = |holders: &'static [u32]| LooseNode {
            node: PIECE,
            holders: Cow::Borrowed(holders),
        };
        assert_eq!(riders(&chains, rests, &[1], &[], &[on(&[1])]), [3, PIECE]);
        assert_eq!(riders(&chains, rests, &[1], &[], &[on(&[1, 2])]), []);
    }

    #[test]
    fn a_model_resting_on_flat_tops_rides_unless_another_top_still_carries_it() {
        const TILE: PartKey = PartKey(1);
        const BEAM: PartKey = PartKey(2);
        const PLANK: PartKey = PartKey(3);
        let mut rests = RestFaces::default();
        let block = |cell_x| Block {
            cell_x,
            cell_z: 0,
            across: [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS],
            bottom: 0,
            top: PLATE_SIXTEENTHS,
        };
        let top = |cell_x| FlatTop {
            cell_x,
            cell_z: 0,
            top: PLATE_SIXTEENTHS,
        };
        rests
            .load(TILE, &[top(0), top(1)], &[block(0), block(1)])
            .unwrap();
        rests.load(BEAM, &[], &[block(0), block(1)]).unwrap();
        let at = |x: i32, y_plates: i32| LatticePose {
            x: x * STUD_SIXTEENTHS / 16,
            y_plates,
            z: 0,
            turn: QuarterTurn::from_index(0).unwrap(),
        };
        rests.insert(PlacementId(1), TILE, at(0, 0)).unwrap();
        rests.insert(PlacementId(2), TILE, at(2, 0)).unwrap();
        rests.insert(PlacementId(3), BEAM, at(0, 1)).unwrap();
        rests.insert(PlacementId(4), BEAM, at(1, 2)).unwrap();
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, true, &[]);
        chains.set(3, false, &[]);
        chains.set(4, false, &[]);
        assert_eq!(riders(&chains, &mut rests, &[1], &[], &[]), [3]);
        rests.remove(PlacementId(3)).unwrap();
        rests.insert(PlacementId(3), BEAM, at(1, 1)).unwrap();
        assert_eq!(riders(&chains, &mut rests, &[1], &[], &[]), []);
        assert_eq!(riders(&chains, &mut rests, &[1, 2], &[], &[]), [3]);

        rests
            .load(PLANK, &[], &[block(0), block(1), block(2)])
            .unwrap();
        rests.insert(PlacementId(5), PLANK, at(0, 1)).unwrap();
        chains.set_standing_on(5, false, &[], &[1, 2]);
        assert_eq!(riders(&chains, &mut rests, &[1], &[], &[]), [5]);
        assert_eq!(riders(&chains, &mut rests, &[2], &[], &[]), []);
    }

    #[test]
    fn a_model_standing_on_a_flat_top_is_held_while_that_top_is() {
        let mut chains = SupportChains::default();
        chains.set(1, true, &[]);
        chains.set(2, false, &[]);
        chains.set_standing_on(3, false, &[], &[1]);
        chains.set_standing_on(4, false, &[], &[2]);
        assert_eq!(
            settled(&mut chains),
            [
                (1, SupportVerdict::Held),
                (2, SupportVerdict::NotHeld),
                (3, SupportVerdict::Held),
                (4, SupportVerdict::HeldByUnheld)
            ]
        );
        assert_eq!(chains.supported_by(1).collect::<Vec<_>>(), [3]);
        chains.set(1, false, &[]);
        assert_eq!(
            settled(&mut chains),
            [
                (1, SupportVerdict::NotHeld),
                (3, SupportVerdict::HeldByUnheld)
            ]
        );
    }
}
