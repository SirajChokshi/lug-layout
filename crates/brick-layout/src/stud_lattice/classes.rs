use std::ops::Range;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MateClassTable {
    pair_start: Vec<u32>,
    pair_class: Vec<u32>,
    pair_range_start: Vec<u32>,
    range_low: Vec<i32>,
    range_high: Vec<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClassTableError {
    Truncated,
    Unordered,
}

impl MateClassTable {
    pub fn new(
        pair_start: Vec<u32>,
        pair_class: Vec<u32>,
        pair_range_start: Vec<u32>,
        range_low: Vec<i32>,
        range_high: Vec<i32>,
    ) -> Result<Self, ClassTableError> {
        let pairs = pair_class.len();
        let ranges = range_low.len();
        let fits = !pair_start.is_empty()
            && pair_start
                .last()
                .is_some_and(|&last| last as usize == pairs)
            && pair_range_start.len() == pairs + 1
            && pair_range_start
                .last()
                .is_some_and(|&last| last as usize == ranges)
            && range_high.len() == ranges;
        if !fits {
            return Err(ClassTableError::Truncated);
        }
        let ordered = pair_start.windows(2).all(|w| w[0] <= w[1])
            && pair_range_start.windows(2).all(|w| w[0] < w[1])
            && range_low
                .iter()
                .zip(&range_high)
                .all(|(low, high)| low <= high);
        if !ordered {
            return Err(ClassTableError::Unordered);
        }
        Ok(Self {
            pair_start,
            pair_class,
            pair_range_start,
            range_low,
            range_high,
        })
    }

    pub fn classes(&self) -> u32 {
        self.pair_start.len().saturating_sub(1) as u32
    }

    pub fn pairs_of(&self, class: u32) -> Range<usize> {
        let at = class as usize;
        match (self.pair_start.get(at), self.pair_start.get(at + 1)) {
            (Some(&start), Some(&end)) => start as usize..end as usize,
            _ => 0..0,
        }
    }

    pub fn partner(&self, pair: usize) -> u32 {
        self.pair_class[pair]
    }

    pub fn travel(&self, pair: usize, axis_sign: i32) -> (i32, i32) {
        let first = self.range_low[self.pair_range_start[pair] as usize] * axis_sign;
        let last = self.range_high[self.pair_range_start[pair + 1] as usize - 1] * axis_sign;
        (first.min(last), first.max(last))
    }

    pub fn engages(&self, pair: usize, offset: i32) -> bool {
        let ranges = self.pair_range_start[pair] as usize..self.pair_range_start[pair + 1] as usize;
        let high = &self.range_high[ranges.clone()];
        let r = ranges.start + high.partition_point(|&reach| reach < offset);
        r < ranges.end && self.range_low[r] <= offset
    }
}
