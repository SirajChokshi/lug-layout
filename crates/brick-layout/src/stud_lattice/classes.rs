use std::ops::Range;

use brick_connect::{Mate, SnapShape};
use rustc_hash::FxHashMap;

use crate::face::Gender;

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

    pub fn ranges_of(&self, pair: usize) -> Range<usize> {
        self.pair_range_start[pair] as usize..self.pair_range_start[pair + 1] as usize
    }

    pub fn range_low(&self, range: usize) -> i32 {
        self.range_low[range]
    }

    pub fn range_high(&self, range: usize) -> i32 {
        self.range_high[range]
    }

    pub fn reach(&self, pair: usize) -> (i32, i32) {
        let ranges = self.ranges_of(pair);
        (
            self.range_low[ranges.start],
            self.range_high[ranges.end - 1],
        )
    }

    pub fn first_range_reaching(&self, pair: usize, offset: i32) -> usize {
        let ranges = self.ranges_of(pair);
        ranges.start + self.range_high[ranges.clone()].partition_point(|&reach| reach < offset)
    }

    pub fn engages(&self, pair: usize, offset: i32) -> bool {
        let ranges = self.pair_range_start[pair] as usize..self.pair_range_start[pair + 1] as usize;
        let high = &self.range_high[ranges.clone()];
        let r = ranges.start + high.partition_point(|&reach| reach < offset);
        r < ranges.end && self.range_low[r] <= offset
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnknownShape {
    pub shape: u32,
    pub shapes: u32,
}

#[derive(Clone, Copy)]
struct Engaged {
    partner: u32,
    ranges: (u32, u32),
}

#[derive(Default)]
pub struct MateClasses {
    shapes: Vec<SnapShape>,
    members: Vec<(u32, Gender)>,
    ids: FxHashMap<(u32, Gender), u32>,
    partners: Vec<Vec<Engaged>>,
    ranges: Vec<[i32; 2]>,
    reach: i32,
}

impl MateClasses {
    pub fn add_shape(&mut self, shape: SnapShape) -> u32 {
        self.shapes.push(shape);
        (self.shapes.len() - 1) as u32
    }

    pub fn shapes(&self) -> usize {
        self.shapes.len()
    }

    pub fn class_of(&mut self, shape: u32, gender: Gender) -> Result<u32, UnknownShape> {
        if shape as usize >= self.shapes.len() {
            return Err(UnknownShape {
                shape,
                shapes: self.shapes.len() as u32,
            });
        }
        let next = self.members.len() as u32;
        let class = *self.ids.entry((shape, gender)).or_insert(next);
        if class == next {
            self.members.push((shape, gender));
        }
        Ok(class)
    }

    pub fn member(&self, class: u32) -> Option<(u32, Gender)> {
        self.members.get(class as usize).copied()
    }

    pub fn reach(&self) -> i32 {
        self.reach
    }

    pub fn refresh(&mut self) -> Option<MateClassTable> {
        let built = self.partners.len();
        if built == self.members.len() {
            return None;
        }
        for own in built..self.members.len() {
            self.partners.push(Vec::new());
            for other in 0..own {
                let start = self.ranges.len() as u32;
                self.engage(own, other);
                let ranges = (start, self.ranges.len() as u32);
                if ranges.0 == ranges.1 {
                    continue;
                }
                self.partners[other].push(Engaged {
                    partner: own as u32,
                    ranges,
                });
                self.partners[own].push(Engaged {
                    partner: other as u32,
                    ranges,
                });
            }
        }
        Some(self.flattened())
    }

    fn engage(&mut self, own: usize, other: usize) {
        let (male, female) = match (self.members[own], self.members[other]) {
            ((male, Gender::Male), (female, Gender::Female))
            | ((female, Gender::Female), (male, Gender::Male)) => (male, female),
            _ => return,
        };
        let shape = |at: u32| &self.shapes[at as usize];
        let offsets = Mate::new(shape(male), shape(female)).offsets();
        self.ranges.extend_from_slice(offsets.ranges());
    }

    fn flattened(&mut self) -> MateClassTable {
        let mut table = MateClassTable {
            pair_start: Vec::with_capacity(self.partners.len() + 1),
            pair_range_start: vec![0],
            ..MateClassTable::default()
        };
        let mut reach = 0;
        for partners in &self.partners {
            table.pair_start.push(table.pair_class.len() as u32);
            for engaged in partners {
                table.pair_class.push(engaged.partner);
                let (start, end) = engaged.ranges;
                for &[low, high] in &self.ranges[start as usize..end as usize] {
                    table.range_low.push(low);
                    table.range_high.push(high);
                    reach = reach.max(low.abs()).max(high.abs());
                }
                table.pair_range_start.push(table.range_low.len() as u32);
            }
        }
        table.pair_start.push(table.pair_class.len() as u32);
        self.reach = reach;
        table
    }
}
