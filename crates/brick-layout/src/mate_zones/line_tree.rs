use super::{holds_the_line, Engagement, PosedParts, AXES};
use crate::technic_fit::BOX_INTS;

const LEAF: usize = 8;
pub(super) const INDEXED_PARTS: usize = 32;
pub(super) const INDEXED_QUERIES: usize = 16;

#[derive(Debug)]
struct Branch {
    bounds: [f64; BOX_INTS],
    from: usize,
    to: usize,
    after: usize,
}

#[derive(Debug, Default)]
pub(super) struct LineTree {
    pub(super) partner: i32,
    pub(super) built: bool,
    boxes: Vec<[f64; BOX_INTS]>,
    order: Vec<usize>,
    branches: Vec<Branch>,
}

impl LineTree {
    pub(super) fn build(&mut self, parts: PosedParts<'_>) {
        self.built = true;
        self.boxes.clear();
        self.boxes
            .extend((0..parts.boxes.len()).map(|at| parts.posed_box(at as i32)));
        self.order.clear();
        self.order.extend(0..self.boxes.len());
        self.branches.clear();
        if !self.boxes.is_empty() {
            self.split(0, self.boxes.len());
        }
    }

    fn split(&mut self, from: usize, to: usize) {
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for &at in &self.order[from..to] {
            let b = &self.boxes[at];
            for k in 0..AXES {
                bounds[k] = bounds[k].min(b[k]).min(b[AXES + k]);
                bounds[AXES + k] = bounds[AXES + k].max(b[k]).max(b[AXES + k]);
            }
        }
        let at = self.branches.len();
        self.branches.push(Branch {
            bounds,
            from,
            to,
            after: at + 1,
        });
        if to - from <= LEAF {
            return;
        }
        let mut axis = 0;
        for k in 1..AXES {
            if bounds[AXES + k] - bounds[k] > bounds[AXES + axis] - bounds[axis] {
                axis = k;
            }
        }
        let half = (to - from) / 2;
        let boxes = &self.boxes;
        self.order[from..to].select_nth_unstable_by(half, |&a, &b| {
            (boxes[a][axis] + boxes[a][AXES + axis])
                .total_cmp(&(boxes[b][axis] + boxes[b][AXES + axis]))
        });
        self.split(from, from + half);
        self.split(from + half, to);
        self.branches[at].after = self.branches.len();
    }

    pub(super) fn find(&self, engaged: &Engagement, out: &mut Vec<usize>) {
        out.clear();
        let mut at = 0;
        while let Some(branch) = self.branches.get(at) {
            if !holds_the_line(&branch.bounds, engaged) {
                at = branch.after;
                continue;
            }
            at += 1;
            if branch.after == at {
                for &part in &self.order[branch.from..branch.to] {
                    if holds_the_line(&self.boxes[part], engaged) {
                        out.push(part);
                    }
                }
            }
        }
        brick_math::sort(out);
    }
}
