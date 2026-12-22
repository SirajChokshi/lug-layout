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
}

#[derive(Default)]
pub struct SupportChains {
    nodes: HashMap<u32, Node>,
    holdees: HashMap<u32, Vec<u32>>,
    touched: Vec<u32>,
    joined: HashSet<u32>,
    held: HashSet<u32>,
    pending: Vec<u32>,
}

impl SupportChains {
    pub fn set(&mut self, node: u32, anchored: bool, holders: &[u32]) {
        let record = self.nodes.entry(node).or_default();
        for holder in record.holders.drain(..) {
            if let Some(held) = self.holdees.get_mut(&holder) {
                held.retain(|&n| n != node);
            }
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
            if let Some(held) = self.holdees.get_mut(&holder) {
                held.retain(|&n| n != node);
            }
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
        self.joined.clear();
        self.held.clear();
        self.pending.clear();
        self.pending.append(&mut self.touched);
        while let Some(node) = self.pending.pop() {
            let Some(record) = self.nodes.get(&node) else {
                continue;
            };
            if !self.joined.insert(node) {
                continue;
            }
            self.pending.extend(&record.holders);
            self.pending
                .extend(self.holdees.get(&node).into_iter().flatten());
        }
        for &node in &self.joined {
            let record = &self.nodes[&node];
            let rooted =
                record.anchored || record.holders.iter().any(|h| !self.nodes.contains_key(h));
            if rooted && self.held.insert(node) {
                self.pending.push(node);
            }
        }
        while let Some(node) = self.pending.pop() {
            for &holdee in self.holdees.get(&node).into_iter().flatten() {
                if self.joined.contains(&holdee) && self.held.insert(holdee) {
                    self.pending.push(holdee);
                }
            }
        }
        for &node in &self.joined {
            let support = if self.held.contains(&node) {
                SupportVerdict::Held
            } else if self.nodes[&node].holders.is_empty() {
                SupportVerdict::NotHeld
            } else {
                SupportVerdict::HeldByUnheld
            };
            out.push(node);
            out.push(support as u32);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{SupportChains, SupportVerdict};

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
        assert_eq!(
            settled(&mut chains),
            [(2, SupportVerdict::Held), (3, SupportVerdict::Held)]
        );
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
}
