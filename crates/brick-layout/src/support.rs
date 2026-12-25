use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum SupportVerdict {
    Held = 0,
    NotHeld = 1,
    HeldByUnheld = 2,
}

#[derive(Default)]
struct Node {
    anchored: bool,
    holders: Vec<u32>,
    verdict: Option<SupportVerdict>,
}

#[derive(Default)]
pub struct SupportChains {
    nodes: HashMap<u32, Node>,
    holdees: HashMap<u32, Vec<u32>>,
    touched: Vec<u32>,
    reach: HashSet<u32>,
    held: HashSet<u32>,
    pending: Vec<u32>,
}

impl SupportChains {
    pub fn set(&mut self, node: u32, anchored: bool, holders: &[u32]) {
        let record = self.nodes.entry(node).or_default();
        if record.verdict.is_some()
            && record.anchored == anchored
            && holders
                .iter()
                .all(|h| *h == node || record.holders.contains(h))
            && record.holders.iter().all(|h| holders.contains(h))
        {
            return;
        }
        for holder in std::mem::take(&mut record.holders) {
            drop_holdee(&mut self.holdees, holder, node);
        }
        record.anchored = anchored;
        for &holder in holders {
            if holder == node || record.holders.contains(&holder) {
                continue;
            }
            record.holders.push(holder);
            self.holdees.entry(holder).or_default().push(node);
        }
        self.touched.push(node);
    }

    pub fn remove(&mut self, node: u32) {
        let Some(record) = self.nodes.remove(&node) else {
            return;
        };
        for holder in record.holders {
            drop_holdee(&mut self.holdees, holder, node);
        }
        self.touched
            .extend(self.holdees.get(&node).into_iter().flatten());
    }

    pub fn clear(&mut self) {
        self.nodes.clear();
        self.holdees.clear();
        self.touched.clear();
    }

    pub fn holdees(&self, node: u32) -> &[u32] {
        self.holdees.get(&node).map_or(&[], Vec::as_slice)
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
            self.pending
                .extend(self.holdees.get(&node).into_iter().flatten());
        }
        for &node in &self.reach {
            let record = &self.nodes[&node];
            let rooted = record.anchored
                || record.holders.iter().any(|holder| {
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
            for &holdee in self.holdees.get(&node).into_iter().flatten() {
                if self.reach.contains(&holdee) && self.held.insert(holdee) {
                    self.pending.push(holdee);
                }
            }
        }
        for &node in &self.reach {
            let Some(record) = self.nodes.get_mut(&node) else {
                continue;
            };
            let support = if self.held.contains(&node) {
                SupportVerdict::Held
            } else if record.holders.is_empty() {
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
    use super::{SupportChains, SupportVerdict};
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
    fn settling_only_what_a_batch_of_edits_reaches_gives_the_verdicts_of_a_full_walk() {
        let mut chains = SupportChains::default();
        let mut model: HashMap<u32, (bool, Vec<u32>)> = HashMap::new();
        let mut kept: HashMap<u32, SupportVerdict> = HashMap::new();
        let mut seed: u32 = 12345;
        let mut next = |bound: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (seed >> 16) % bound
        };
        for _ in 0..4000 {
            if next(100) == 0 {
                chains.clear();
                model.clear();
                kept.clear();
            }
            for _ in 0..1 + next(4) {
                let node = next(40);
                if next(5) == 0 {
                    chains.remove(node);
                    model.remove(&node);
                    kept.remove(&node);
                } else {
                    let anchored = next(6) == 0;
                    let holders: Vec<u32> = (0..next(3)).map(|_| next(40)).collect();
                    chains.set(node, anchored, &holders);
                    let mut unique: Vec<u32> = Vec::new();
                    for h in holders {
                        if h != node && !unique.contains(&h) {
                            unique.push(h);
                        }
                    }
                    model.insert(node, (anchored, unique));
                }
            }
            let before = kept.clone();
            let mut told = HashSet::new();
            for (node, verdict) in settled(&mut chains) {
                assert!(told.insert(node), "{node} is told twice");
                assert_ne!(before.get(&node), Some(&verdict), "{node} did not change");
                kept.insert(node, verdict);
            }
            assert_eq!(kept, full(&model));
            for node in 0..40 {
                let mut holdees = chains.holdees(node).to_vec();
                holdees.sort_unstable();
                let mut standing: Vec<u32> = model
                    .iter()
                    .filter(|(_, (_, holders))| holders.contains(&node))
                    .map(|(&holdee, _)| holdee)
                    .collect();
                standing.sort_unstable();
                assert_eq!(holdees, standing);
            }
        }
    }
}
