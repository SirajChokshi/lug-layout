use rustc_hash::{FxHashMap, FxHashSet};

use crate::ids::PartKey;

const KEPT_MODELS: usize = 64;
const KEPT_CONNECTORS: usize = 1 << 16;

pub(crate) trait Counted {
    fn connectors(&self) -> usize;
}

pub(crate) struct ModelCache<T> {
    built: FxHashMap<PartKey, T>,
    sizes: FxHashMap<PartKey, usize>,
    order: Vec<PartKey>,
    connectors: usize,
    pinned: FxHashSet<PartKey>,
}

impl<T> Default for ModelCache<T> {
    fn default() -> Self {
        Self {
            built: FxHashMap::default(),
            sizes: FxHashMap::default(),
            order: Vec::new(),
            connectors: 0,
            pinned: FxHashSet::default(),
        }
    }
}

impl<T: Counted> ModelCache<T> {
    pub(crate) fn get(&self, part: PartKey) -> Option<&T> {
        self.built.get(&part)
    }

    pub(crate) fn touch(&mut self, part: PartKey) -> bool {
        if !self.sizes.contains_key(&part) {
            return false;
        }
        if let Some(at) = self.order.iter().position(|&kept| kept == part) {
            self.order.remove(at);
            self.order.push(part);
        }
        true
    }

    pub(crate) fn checkout(&mut self, part: PartKey) -> Option<T> {
        self.built.remove(&part)
    }

    pub(crate) fn checkin(&mut self, part: PartKey, entry: T) {
        if self.sizes.contains_key(&part) {
            self.built.insert(part, entry);
        }
    }

    pub(crate) fn take(&mut self, part: PartKey) -> Option<T> {
        let size = self.sizes.remove(&part)?;
        self.connectors -= size;
        self.order.retain(|&kept| kept != part);
        self.built.remove(&part)
    }

    pub(crate) fn keep(&mut self, part: PartKey, entry: T) {
        self.take(part);
        let size = entry.connectors();
        self.connectors += size;
        self.sizes.insert(part, size);
        self.built.insert(part, entry);
        self.order.push(part);
        let mut at = 0;
        while (self.connectors > KEPT_CONNECTORS || self.order.len() > KEPT_MODELS)
            && at < self.order.len()
        {
            let oldest = self.order[at];
            if oldest == part || self.pinned.contains(&oldest) {
                at += 1;
                continue;
            }
            self.order.remove(at);
            if let Some(size) = self.sizes.remove(&oldest) {
                self.connectors -= size;
            }
            self.built.remove(&oldest);
        }
    }

    pub(crate) fn pin(&mut self, parts: &[PartKey]) {
        self.pinned = parts.iter().copied().collect();
    }

    pub(crate) fn forget(&mut self, part: PartKey) {
        self.take(part);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Weighs(usize);

    impl Counted for Weighs {
        fn connectors(&self) -> usize {
            self.0
        }
    }

    fn kept(cache: &ModelCache<Weighs>) -> Vec<u64> {
        cache.order.iter().map(|part| part.0).collect()
    }

    #[test]
    fn a_pinned_group_past_the_bounds_stays_whole_and_the_part_kept_beside_it_too() {
        let mut cache = ModelCache::<Weighs>::default();
        let share = KEPT_CONNECTORS / 4;
        let group: Vec<PartKey> = (1..=6).map(PartKey).collect();
        cache.pin(&group);
        for &part in &group {
            cache.keep(part, Weighs(share));
        }
        assert_eq!(kept(&cache), vec![1, 2, 3, 4, 5, 6]);
        cache.keep(PartKey(7), Weighs(share));
        assert_eq!(kept(&cache), vec![1, 2, 3, 4, 5, 6, 7]);
        cache.pin(&[]);
        cache.keep(PartKey(8), Weighs(share));
        assert_eq!(kept(&cache), vec![5, 6, 7, 8]);
        assert!(cache.connectors <= KEPT_CONNECTORS);
    }

    #[test]
    fn without_pins_the_oldest_part_goes_first_and_the_part_just_kept_never_does() {
        let mut cache = ModelCache::<Weighs>::default();
        cache.keep(PartKey(1), Weighs(KEPT_CONNECTORS / 2));
        cache.keep(PartKey(2), Weighs(KEPT_CONNECTORS / 2));
        cache.touch(PartKey(1));
        cache.keep(PartKey(3), Weighs(KEPT_CONNECTORS / 2));
        assert_eq!(kept(&cache), vec![1, 3]);
        cache.keep(PartKey(4), Weighs(KEPT_CONNECTORS * 2));
        assert_eq!(kept(&cache), vec![4]);
    }

    #[test]
    fn keeping_a_part_again_replaces_it_and_counts_it_once() {
        let mut cache = ModelCache::<Weighs>::default();
        cache.keep(PartKey(1), Weighs(10));
        cache.keep(PartKey(2), Weighs(20));
        cache.keep(PartKey(1), Weighs(30));
        assert_eq!(kept(&cache), vec![2, 1]);
        assert_eq!(cache.connectors, 50);
        assert_eq!(cache.take(PartKey(2)).map(|entry| entry.0), Some(20));
        assert_eq!(cache.connectors, 30);
    }

    #[test]
    fn a_checked_out_part_still_counts_and_comes_back_unless_it_was_evicted_meanwhile() {
        let mut cache = ModelCache::<Weighs>::default();
        cache.keep(PartKey(1), Weighs(KEPT_CONNECTORS / 2));
        let out = cache.checkout(PartKey(1)).unwrap();
        cache.keep(PartKey(2), Weighs(KEPT_CONNECTORS / 4));
        assert_eq!(kept(&cache), vec![1, 2]);
        cache.checkin(PartKey(1), out);
        assert_eq!(
            cache.get(PartKey(1)).map(|entry| entry.0),
            Some(KEPT_CONNECTORS / 2)
        );
        let out = cache.checkout(PartKey(1)).unwrap();
        cache.keep(PartKey(3), Weighs(KEPT_CONNECTORS / 2));
        assert_eq!(kept(&cache), vec![2, 3]);
        cache.checkin(PartKey(1), out);
        assert!(cache.get(PartKey(1)).is_none());
        assert!(!cache.touch(PartKey(1)));
    }
}
