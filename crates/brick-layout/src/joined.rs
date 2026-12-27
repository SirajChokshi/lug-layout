#[derive(Clone, Copy, Debug, PartialEq)]
pub struct JoinedItem {
    pub placement: Option<i32>,
    pub bounds: [f64; 6],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JoinedStep {
    Evaluate { item: usize, without: Option<usize> },
    Done,
}

#[derive(Default)]
pub struct JoinedComponents {
    items: Vec<JoinedItem>,
    parent: Vec<usize>,
    mates: Vec<u32>,
    partners: Vec<Option<Vec<i32>>>,
    initial: usize,
    carrier: usize,
    touching: Vec<usize>,
    next: usize,
    waiting: Option<JoinedStep>,
}

fn touch(a: &[f64; 6], b: &[f64; 6]) -> bool {
    a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] && a[2] <= b[5] && b[2] <= a[5]
}

impl JoinedComponents {
    pub fn new(items: Vec<JoinedItem>) -> Self {
        let count = items.len();
        Self {
            items,
            parent: (0..count).collect(),
            mates: vec![0; count],
            partners: vec![None; count],
            ..Self::default()
        }
    }

    fn root(&self, mut at: usize) -> usize {
        while self.parent[at] != at {
            at = self.parent[at];
        }
        at
    }

    fn join(&mut self, item: usize, carrier: usize) {
        let item = self.root(item);
        let carrier = self.root(carrier);
        self.parent[item] = carrier;
    }

    fn touches(&self, a: usize, b: usize) -> bool {
        a != b && touch(&self.items[a].bounds, &self.items[b].bounds)
    }

    pub fn step(&mut self, count: u32, partners: Option<&[i32]>) -> JoinedStep {
        match self.waiting.take() {
            Some(JoinedStep::Evaluate {
                item,
                without: None,
            }) => {
                self.mates[item] = count;
                self.partners[item] = partners.map(|partners| {
                    let mut partners = partners.to_vec();
                    partners.sort_unstable();
                    partners.dedup();
                    partners
                });
                self.initial = item + 1;
            }
            Some(JoinedStep::Evaluate {
                item,
                without: Some(carrier),
            }) => {
                if count < self.mates[item] {
                    self.join(item, carrier);
                }
                self.next += 1;
            }
            Some(JoinedStep::Done) | None => {}
        }
        let step = self.advance();
        self.waiting = Some(step);
        step
    }

    fn advance(&mut self) -> JoinedStep {
        let count = self.items.len();
        while self.initial < count {
            let item = self.initial;
            if self.items[item].placement.is_some()
                && (0..count)
                    .any(|other| self.items[other].placement.is_some() && self.touches(item, other))
            {
                return JoinedStep::Evaluate {
                    item,
                    without: None,
                };
            }
            self.initial += 1;
        }
        loop {
            while self.next < self.touching.len() {
                let item = self.touching[self.next];
                let carrier = self.carrier;
                if let (Some(partners), Some(placement)) =
                    (&self.partners[item], self.items[carrier].placement)
                {
                    if partners.binary_search(&placement).is_ok() {
                        self.join(item, carrier);
                    }
                    self.next += 1;
                    continue;
                }
                return JoinedStep::Evaluate {
                    item,
                    without: Some(carrier),
                };
            }
            if !self.touching.is_empty() {
                self.touching.clear();
                self.next = 0;
                self.carrier += 1;
            }
            if self.carrier >= count {
                return JoinedStep::Done;
            }
            let carrier = self.carrier;
            if self.items[carrier].placement.is_some() {
                for item in 0..count {
                    if self.mates[item] > 0
                        && self.root(item) != self.root(carrier)
                        && self.touches(item, carrier)
                    {
                        self.touching.push(item);
                    }
                }
            }
            if self.touching.is_empty() {
                self.carrier += 1;
            }
        }
    }

    pub fn components(&self) -> Vec<u32> {
        (0..self.items.len())
            .map(|item| self.root(item) as u32)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(placement: Option<i32>, x: f64) -> JoinedItem {
        JoinedItem {
            placement,
            bounds: [x, 0.0, 0.0, x + 1.0, 1.0, 1.0],
        }
    }

    #[test]
    fn partners_and_recounted_mates_give_the_same_components() {
        let items = vec![
            item(Some(10), 0.0),
            item(Some(11), 1.0),
            item(Some(12), 2.0),
            item(Some(13), 10.0),
            item(None, 0.0),
        ];
        let links = [vec![11], vec![10, 12], vec![11], vec![], vec![]];
        let run = |direct: bool| {
            let mut joined = JoinedComponents::new(items.clone());
            let mut answer = (0, None);
            loop {
                let partners: Option<Vec<i32>> = answer.1.take();
                match joined.step(answer.0, partners.as_deref()) {
                    JoinedStep::Done => return joined.components(),
                    JoinedStep::Evaluate { item, without } => {
                        let remaining: Vec<i32> = links[item]
                            .iter()
                            .copied()
                            .filter(|&p| without.is_none_or(|w| items[w].placement != Some(p)))
                            .collect();
                        answer = (
                            remaining.len() as u32,
                            (direct && without.is_none()).then_some(remaining),
                        );
                    }
                }
            }
        };
        assert_eq!(run(true), vec![0, 0, 0, 3, 4]);
        assert_eq!(run(false), vec![0, 0, 0, 3, 4]);
    }
}
